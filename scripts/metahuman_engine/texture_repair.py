"""MetaHuman 转换后全通道贴图后处理修复引擎（BaseColor + Normal_GL/DX + ORM）。

针对 Tripo / 扫描头模转换到官方 MetaHuman 标准 UV 后的常见瑕疵提供秒级无损修复：
1. fixNeckSeam：消除颈根/锁骨深棕断层线与左右肩侧暗块；
2. cleanEyeMargin：净化眼窝内袋与上眼睑内缘残留黑瞳孔/灰边；
3. browMode：支持保持原眉 (keep)、左右眉对称精修 (symmetry) 与一键去眉保留毛孔适配 UE5 Groom (remove)；
4. cleanMouthSeam：平滑嘴角与唇缝锯齿及法线折刺；
5. harmonizeBackSeam：消除后脑 u=0 与 u=1 左右 UV 接缝色差；
6. evenSkinTone：保留毛孔与五官妆容前提下均衡大尺度光照死影。
"""

from __future__ import annotations

import os
import shutil
import time
from typing import Dict, List, Optional, Tuple
import numpy as np
from PIL import Image

from .texture_baker import _inpaint_and_dilate_rgb, _upsample_bilinear_2x

DEFAULT_REPAIR_OPTIONS: Dict[str, object] = {
    "enabled": True,
    "fixNeckSeam": True,
    "cleanEyeMargin": True,
    "browMode": "symmetry",      # "keep" | "symmetry" | "remove"
    "browSymDirection": "auto",  # "auto" | "l2r" | "r2l"
    "cleanBrowOrm": True,
    "cleanMouthSeam": True,
    "harmonizeBackSeam": True,
    "evenSkinTone": 0.25,
    "flattenNormal": False,
}

RAW_MAP_FILES = (
    "BaseColor.png",
    "Normal_GL.png",
    "Normal_DX.png",
    "ORM.png",
    "Roughness.png",
    "Metallic.png",
)


def normalize_repair_options(raw: Optional[dict] = None) -> dict:
    """规范化并钳制修复参数，保证前端或 CLI 缺省传入时行为稳定。"""
    src = raw if isinstance(raw, dict) else {}
    brow_mode = str(src.get("browMode", DEFAULT_REPAIR_OPTIONS["browMode"])).strip().lower()
    if brow_mode not in ("keep", "symmetry", "remove"):
        brow_mode = "symmetry"
    sym_dir = str(src.get("browSymDirection", DEFAULT_REPAIR_OPTIONS["browSymDirection"])).strip().lower()
    if sym_dir not in ("auto", "l2r", "r2l"):
        sym_dir = "auto"
    try:
        even_val = float(src.get("evenSkinTone", DEFAULT_REPAIR_OPTIONS["evenSkinTone"]))
    except (TypeError, ValueError):
        even_val = 0.25
    even_val = max(0.0, min(1.0, even_val))

    return {
        "enabled": bool(src.get("enabled", True)),
        "fixNeckSeam": bool(src.get("fixNeckSeam", True)),
        "cleanEyeMargin": bool(src.get("cleanEyeMargin", True)),
        "browMode": brow_mode,
        "browSymDirection": sym_dir,
        "cleanBrowOrm": bool(src.get("cleanBrowOrm", True)),
        "cleanMouthSeam": bool(src.get("cleanMouthSeam", True)),
        "harmonizeBackSeam": bool(src.get("harmonizeBackSeam", True)),
        "evenSkinTone": even_val,
        "flattenNormal": bool(src.get("flattenNormal", False)),
    }


def _box_blur(img: np.ndarray, radius: int, passes: int = 2) -> np.ndarray:
    """纯 NumPy 极速分离盒式模糊（支持 H×W×C 或 H×W），边缘自动复制不黑边。"""
    if radius <= 0:
        return img
    arr = img.astype(np.float32, copy=True)
    squeeze = arr.ndim == 2
    if squeeze:
        arr = arr[:, :, None]
    h, w, c = arr.shape
    k = 2 * radius + 1
    inv_k = 1.0 / k

    for _ in range(passes):
        # 水平方向滑窗均值
        pad_x = np.pad(arr, ((0, 0), (radius, radius), (0, 0)), mode="edge")
        cs_x = np.cumsum(np.pad(pad_x, ((0, 0), (1, 0), (0, 0)), mode="constant"), axis=1)
        arr = (cs_x[:, k:, :] - cs_x[:, :-k, :]) * inv_k
        # 垂直方向滑窗均值
        pad_y = np.pad(arr, ((radius, radius), (0, 0), (0, 0)), mode="edge")
        cs_y = np.cumsum(np.pad(pad_y, ((1, 0), (0, 0), (0, 0)), mode="constant"), axis=0)
        arr = (cs_y[k:, :, :] - cs_y[:-k, :, :]) * inv_k

    return arr[:, :, 0] if squeeze else arr


def _lowfreq_pyramid(img: np.ndarray, levels: int = 5) -> np.ndarray:
    """通过下采样-双线性升采样提取大尺度低频场（用于肤色光照均衡与高频纹理分离）。"""
    cur = img.astype(np.float32)
    sizes = [(cur.shape[0], cur.shape[1])]
    for _ in range(levels):
        ch, cw = cur.shape[:2]
        if min(ch, cw) <= 16:
            break
        if ch % 2 == 1:
            cur = np.concatenate([cur, cur[-1:]], axis=0)
        if cw % 2 == 1:
            cur = np.concatenate([cur, cur[:, -1:]], axis=1)
        cur = 0.25 * (cur[0::2, 0::2] + cur[0::2, 1::2] + cur[1::2, 0::2] + cur[1::2, 1::2])
        sizes.append((cur.shape[0], cur.shape[1]))

    rec = cur
    for th, tw in reversed(sizes[:-1]):
        rec = _upsample_bilinear_2x(rec, th, tw)
    return rec[: img.shape[0], : img.shape[1]]


def _uv_grids(h: int, w: int) -> Tuple[np.ndarray, np.ndarray]:
    """生成图像对应的 (u, v_obj) 标准化网格（v_obj=1 为顶部第 0 行，v_obj=0 为底部）。"""
    u = np.linspace(0.0, 1.0, w, dtype=np.float32)[None, :]
    v = np.linspace(1.0, 0.0, h, dtype=np.float32)[:, None]
    return u, v


def _soft_ellipse(u: np.ndarray, v: np.ndarray, cu: float, cv: float, ru: float, rv: float, inner: float = 0.65) -> np.ndarray:
    """生成平滑 cos 羽化椭圆掩码（值域 0.0~1.0）。"""
    d = np.sqrt(((u - cu) / max(ru, 1e-5)) ** 2 + ((v - cv) / max(rv, 1e-5)) ** 2)
    t = np.clip((d - inner) / max(1.0 - inner, 1e-5), 0.0, 1.0)
    return (0.5 * (1.0 + np.cos(np.pi * t))).astype(np.float32)


def _fix_neck_seam(
    bc: np.ndarray,
    nm_gl: np.ndarray,
    orm: np.ndarray,
    u: np.ndarray,
    v: np.ndarray,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """消除颈根/锁骨深色断层与左右肩侧阴影方块，同时抚平底边法线折叠与黑绿 ORM。"""
    h, w = bc.shape[:2]
    # 1. 采样健康下颈皮肤参考带（避开两侧最外 18% 肩角与下方断层）
    ref_v_mask = (v[:, 0] >= 0.19) & (v[:, 0] <= 0.28)
    ref_u_mask = (u[0, :] >= 0.22) & (u[0, :] <= 0.78)
    ref_patch = bc[ref_v_mask][:, ref_u_mask]
    # 使用中位健康下颈色作为兜底并提取水平方向柔和肤色曲线
    global_neck_rgb = np.median(ref_patch.reshape(-1, 3), axis=0).astype(np.float32)

    col_profile = np.median(bc[ref_v_mask], axis=0)  # (W, 3)
    col_profile[:, :] = col_profile
    # 外侧 u<0.22 与 u>0.78 渐变向正中颈色拉齐，避免抓到左右肩阴影方块
    u_vec = u[0, :]
    side_blend = np.clip((np.abs(u_vec - 0.5) - 0.22) / 0.18, 0.0, 1.0)[:, None]
    col_profile = col_profile * (1.0 - side_blend) + global_neck_rgb[None, :] * side_blend
    col_profile = _box_blur(col_profile[None, :, :], radius=max(8, w // 40), passes=2)[0]

    # 从健康下颈提取微弱真实皮肤纹理高频残差并镜像平铺到修补带
    ref_band = bc[ref_v_mask]
    ref_blur = _box_blur(ref_band, radius=max(6, w // 128), passes=2)
    ref_hf = np.clip(ref_band - ref_blur, -0.04, 0.04)
    tile_h = ref_hf.shape[0]
    y_idx = np.arange(h)
    # 用反射索引保证纵向衔接无跳变
    mirror_idx = np.abs((y_idx % (2 * tile_h)) - tile_h)
    mirror_idx = np.clip(mirror_idx, 0, tile_h - 1)
    neck_hf = ref_hf[mirror_idx] * 0.45

    target_neck_bc = np.clip(col_profile[None, :, :] + neck_hf, 0.0, 1.0)

    # 2. 构建颈底 & 侧肩修复权重掩码（严格限制 v <= 0.42 侧边与 v <= 0.22 底缘，绝不碰下巴 v >= 0.25）
    # 底部强修复带：v <= 0.145 全覆盖，0.145 -> 0.195 平滑衰减
    bottom_w = np.clip((0.195 - v) / 0.050, 0.0, 1.0)
    bottom_w = 0.5 - 0.5 * np.cos(np.pi * bottom_w)

    # 底部局部断层自适应检测：在 v ∈ [0.12, 0.23] 范围内如果比健康颈色明显发暗或偏红棕（色差大），提前平滑接入
    diff_bottom = np.linalg.norm(bc - col_profile[None, :, :], axis=-1)
    luma_bc = 0.299 * bc[:, :, 0] + 0.587 * bc[:, :, 1] + 0.114 * bc[:, :, 2]
    luma_ref = 0.299 * col_profile[:, 0] + 0.587 * col_profile[:, 1] + 0.114 * col_profile[:, 2]
    dark_anom = (v <= 0.225) & (v >= 0.12) & ((luma_ref[None, :] - luma_bc > 0.045) | (diff_bottom > 0.075))
    # 两侧肩部暗块与垂直边框印（u <= 0.14 或 u >= 0.86，v <= 0.46）：在耳朵以下整片柔和消除
    side_dark = (v <= 0.460) & ((u <= 0.140) | (u >= 0.860)) & ((luma_ref[None, :] - luma_bc > 0.020) | (diff_bottom > 0.040))

    # 仅在颈部以下切片（v <= 0.49）运行局部模糊加速
    neck_rows = np.where(v[:, 0] <= 0.49)[0]
    ny0 = int(neck_rows.min()) if len(neck_rows) else 0
    extra_sub = _box_blur((dark_anom | side_dark)[ny0:].astype(np.float32), radius=max(8, w // 100), passes=2)
    extra_mask = np.zeros((h, w), dtype=np.float32)
    extra_mask[ny0:] = extra_sub
    # 限制 extra_mask 绝不向上溢出超过 v=0.235（正中下巴）或 v=0.475（外侧肩边）
    safe_ceil = np.where((u <= 0.15) | (u >= 0.85), np.clip((0.475 - v) / 0.04, 0.0, 1.0), np.clip((0.235 - v) / 0.03, 0.0, 1.0))
    total_w = np.maximum(bottom_w, extra_mask * safe_ceil)
    total_w = np.clip(total_w, 0.0, 1.0)[:, :, None]

    bc_out = bc * (1.0 - total_w) + target_neck_bc * total_w

    # 3. 同步修正颈底与侧肩的法线折痕 & ORM 黑绿带
    flat_n = np.array([0.5, 0.5, 1.0], dtype=np.float32)[None, None, :]
    nm_out = nm_gl * (1.0 - total_w * 0.92) + flat_n * (total_w * 0.92)

    ref_orm = np.median(orm[ref_v_mask][:, ref_u_mask].reshape(-1, 3), axis=0).astype(np.float32)
    ref_orm[0] = max(ref_orm[0], 0.92)  # AO 保持通透
    orm_out = orm * (1.0 - total_w) + ref_orm[None, None, :] * total_w
    return bc_out, nm_out, orm_out


def _clean_eye_margin(
    bc: np.ndarray,
    nm_gl: np.ndarray,
    orm: np.ndarray,
    u: np.ndarray,
    v: np.ndarray,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """清理 MetaHuman 眼裂最内缘、下眼睑黑竖条毛刺、内眼角暗斑与角落眼窝内壁 UV 岛，同时保留上眼线及暖棕眼影。"""
    h, w = bc.shape[:2]
    bc_out = bc.copy()
    nm_out = nm_gl.copy()
    orm_out = orm.copy()
    flat_n = np.array([0.5, 0.5, 1.0], dtype=np.float32)

    # 仅切片眼睛所在水平带 (v ∈ [0.555, 0.680]) 计算，加速 8 倍
    eye_rows = np.where((v[:, 0] >= 0.555) & (v[:, 0] <= 0.680))[0]
    ey0, ey1 = int(eye_rows.min()), int(eye_rows.max()) + 1
    u_sub = u
    v_sub = v[ey0:ey1]
    bc_sub = bc_out[ey0:ey1]
    nm_sub = nm_out[ey0:ey1]
    orm_sub = orm_out[ey0:ey1]

    for cu in (0.378, 0.622):
        cv = 0.618
        inner_core = _soft_ellipse(u_sub, v_sub, cu, cv, ru=0.046, rv=0.0095, inner=0.35)
        outer_mask = _soft_ellipse(u_sub, v_sub, cu, cv, ru=0.056, rv=0.014, inner=0.40)

        ring = (_soft_ellipse(u_sub, v_sub, cu, cv - 0.009, ru=0.078, rv=0.028, inner=0.72) > 0.2) & (outer_mask < 0.15) & (v_sub < 0.642)
        if ring.any():
            eye_skin = np.percentile(bc[ey0:ey1][ring], 68, axis=0).astype(np.float32)
        else:
            eye_skin = np.array([0.82, 0.68, 0.62], dtype=np.float32)

        low_ref_mask = (_soft_ellipse(u_sub, v_sub, cu, 0.592, ru=0.055, rv=0.012, inner=0.65) > 0.2) & (v_sub < 0.601)
        if low_ref_mask.any():
            lower_skin = np.percentile(bc[ey0:ey1][low_ref_mask], 55, axis=0).astype(np.float32)
        else:
            lower_skin = eye_skin

        luma = 0.299 * bc_sub[:, :, 0] + 0.587 * bc_sub[:, :, 1] + 0.114 * bc_sub[:, :, 2]
        skin_luma = float(0.299 * eye_skin[0] + 0.587 * eye_skin[1] + 0.114 * eye_skin[2])
        lower_luma = float(0.299 * lower_skin[0] + 0.587 * lower_skin[1] + 0.114 * lower_skin[2])
        chroma = np.max(bc_sub, axis=2) - np.min(bc_sub, axis=2)

        # A. 上眼睑碎裂拉丝脏斑净化（通过低色度 + 局部拉普拉斯碎裂度区分于 2K 暖棕眼影）
        lid_mask = (
            _soft_ellipse(u_sub, v_sub, cu, 0.638, ru=0.068, rv=0.020, inner=0.55)
            * np.clip((0.656 - v_sub) / 0.008, 0.0, 1.0)
            * np.clip((v_sub - 0.620) / 0.006, 0.0, 1.0)
        )
        lid_frag = np.abs(bc_sub - _box_blur(bc_sub, radius=max(3, w // 400), passes=1)).max(axis=2)
        artifact_gate = np.clip((0.225 - chroma) / 0.045, 0.0, 1.0) * np.clip(
            np.maximum((skin_luma - luma - 0.06) / 0.22, np.abs(luma - skin_luma) * 1.8) + lid_frag * 3.2,
            0.0,
            1.0,
        )
        lid_w = np.clip(_box_blur(lid_mask * artifact_gate, radius=max(3, w // 320), passes=1), 0.0, 1.0)

        # B. 下眼睑缘黑竖条、锯齿睫毛刺与内缘黑带检测（精确锁定 v ∈ [0.600, 0.619]，严守上眼睫毛边界）
        lower_band = (
            _soft_ellipse(u_sub, v_sub, cu, 0.610, ru=0.062, rv=0.015, inner=0.68)
            * np.clip((0.6205 - v_sub) / 0.0025, 0.0, 1.0)
            * np.clip((v_sub - 0.599) / 0.004, 0.0, 1.0)
        )
        local_med_luma = _box_blur(luma, radius=max(6, w // 140), passes=1)
        spike_dark = np.clip((local_med_luma - luma - 0.022) / 0.070, 0.0, 1.0)
        rel_skin_dark = np.clip((lower_luma - luma - 0.145) / 0.140, 0.0, 1.0) * np.clip((0.28 - chroma) / 0.12, 0.0, 1.0)
        raw_lower_hit = lower_band * np.maximum(spike_dark, rel_skin_dark)
        lower_dilated = (_box_blur((raw_lower_hit > 0.22).astype(np.float32), radius=max(1, w // 640), passes=1) > 0.06).astype(np.float32) * lower_band
        lower_core = np.maximum(raw_lower_hit, lower_dilated)
        lower_w = np.clip(np.maximum(lower_core, _box_blur(lower_core, radius=max(2, w // 420), passes=1)), 0.0, 1.0)

        # C. 内眼角（泪阜）暗斑检测（仅抓取真正发黑发灰的角窝脏点，保留自然淡粉泪阜阴影）
        canthus_u = 0.419 if cu < 0.5 else 0.581
        canthus_mask = _soft_ellipse(u_sub, v_sub, canthus_u, cv, ru=0.019, rv=0.011, inner=0.45)
        canthus_dark = np.clip((lower_luma - luma - 0.16) / 0.16, 0.0, 1.0) * np.clip((0.24 - chroma) / 0.10, 0.0, 1.0)
        raw_canthus = canthus_mask * canthus_dark
        canthus_dil = (_box_blur((raw_canthus > 0.25).astype(np.float32), radius=max(1, w // 640), passes=1) > 0.06).astype(np.float32) * canthus_mask
        canthus_core = np.maximum(raw_canthus, canthus_dil)
        canthus_w = np.clip(np.maximum(canthus_core, _box_blur(canthus_core, radius=max(2, w // 420), passes=1)), 0.0, 1.0)

        # 基于健康邻域肤色场进行 Pull-Push 金字塔无痕修补，保留卧蚕渐变与肤色立体过渡（彻底消除平涂色块边界）
        patch_w = np.clip(np.maximum.reduce([lid_w, lower_w, canthus_w]), 0.0, 1.0)
        dirty_mask = patch_w > 0.18
        if dirty_mask.any():
            c0 = max(0, int(round((cu - 0.12) * w)))
            c1 = min(w, int(round((cu + 0.12) * w)))
            dm_loc = dirty_mask[:, c0:c1]
            # 排除眼裂核心极暗区避免黑瞳色渗透到修补肤色场
            good_loc = (~dm_loc) & (inner_core[:, c0:c1] < 0.15) & (luma[:, c0:c1] > (lower_luma * 0.68))
            if not good_loc.any():
                good_loc = ~dm_loc
            inpainted_loc = _inpaint_and_dilate_rgb(
                bc_sub[:, c0:c1],
                good_mask=good_loc,
                repair_mask=dm_loc,
                uv_dilate_passes=2,
                repair_passes=16,
            )
            inpainted_soft = _box_blur(inpainted_loc, radius=max(1, w // 700), passes=1)
            pw_loc = patch_w[:, c0:c1, None]
            bc_sub[:, c0:c1] = bc_sub[:, c0:c1] * (1.0 - pw_loc) + inpainted_soft * pw_loc

        # D. 眼裂最深内芯温暖化：消除拆眼残留的泛青灰条与黑瞳边，同时保留高饱和眼影与清晰眼线
        luma_after = 0.299 * bc_sub[:, :, 0] + 0.587 * bc_sub[:, :, 1] + 0.114 * bc_sub[:, :, 2]
        chroma_after = np.max(bc_sub, axis=2) - np.min(bc_sub, axis=2)
        neutral_dark = np.clip((skin_luma - luma_after - 0.26) / 0.22, 0.0, 1.0) * np.clip((0.18 - chroma_after) / 0.10, 0.0, 1.0)
        core_gate = np.clip((0.21 - chroma_after) / 0.06, 0.0, 1.0) * np.clip((skin_luma - luma_after - 0.04) / 0.22, 0.0, 1.0)

        clean_w_2d = np.maximum(inner_core * 0.72 * core_gate, outer_mask * neutral_dark * 0.45)
        clean_w = np.clip(_box_blur(clean_w_2d, radius=max(2, w // 512), passes=1), 0.0, 1.0)[:, :, None]

        warm_inner_col = eye_skin[None, None, :] * np.array([0.98, 0.93, 0.91], dtype=np.float32)[None, None, :]
        bc_sub = bc_sub * (1.0 - clean_w) + warm_inner_col * clean_w

        total_eye_w = np.clip(np.maximum(patch_w[:, :, None], clean_w), 0.0, 1.0)
        nm_w = np.clip(
            np.maximum.reduce([inner_core * 0.78 + outer_mask * 0.18, lid_w * 0.65, lower_w * 0.85, canthus_w * 0.90]),
            0.0,
            1.0,
        )[:, :, None]
        nm_sub = nm_sub * (1.0 - nm_w) + flat_n[None, None, :] * nm_w

        orm_ref = np.median(orm[ey0:ey1][ring], axis=0) if ring.any() else np.array([0.92, 0.48, 0.0], dtype=np.float32)
        orm_ref[0] = max(orm_ref[0], 0.82)
        orm_sub = orm_sub * (1.0 - total_eye_w * 0.75) + orm_ref[None, None, :] * (total_eye_w * 0.75)

    bc_out[ey0:ey1] = bc_sub
    nm_out[ey0:ey1] = nm_sub
    orm_out[ey0:ey1] = orm_sub

    # E. 左右上角独立眼窝内壁 UV 岛全面无痕净化 (u<=0.060 或 u>=0.940, v_obj∈[0.850, 0.955])
    # 优先采样顶部邻域头皮/额顶区肤色，避免用脸颊橘调填入顶角产生明显矩形色块
    top_scalp_rows = np.where((v[:, 0] >= 0.85) & (v[:, 0] <= 0.95))[0]
    top_scalp_cols = np.where(((u[0, :] >= 0.12) & (u[0, :] <= 0.28)) | ((u[0, :] >= 0.72) & (u[0, :] <= 0.88)))[0]
    if len(top_scalp_rows) and len(top_scalp_cols):
        pocket_skin = np.median(bc_out[np.ix_(top_scalp_rows, top_scalp_cols)].reshape(-1, 3), axis=0).astype(np.float32)
    else:
        cheek_rows = np.where((v[:, 0] >= 0.48) & (v[:, 0] <= 0.56))[0]
        cheek_cols = np.where((u[0, :] >= 0.34) & (u[0, :] <= 0.66))[0]
        if len(cheek_rows) and len(cheek_cols):
            cheek_skin = np.median(bc_out[np.ix_(cheek_rows, cheek_cols)].reshape(-1, 3), axis=0).astype(np.float32)
        else:
            cheek_skin = np.array([0.82, 0.67, 0.61], dtype=np.float32)
        pocket_skin = cheek_skin * np.array([0.97, 0.94, 0.92], dtype=np.float32)

    corner_rows = np.where(v[:, 0] >= 0.840)[0]
    if len(corner_rows):
        cr0, cr1 = int(corner_rows.min()), int(corner_rows.max()) + 1
        v_cr = v[cr0:cr1]
        v_gate = np.clip((v_cr - 0.842) / 0.024, 0.0, 1.0) * np.clip((0.960 - v_cr) / 0.022, 0.0, 1.0)
        left_u_gate = np.clip((0.068 - u) / 0.024, 0.0, 1.0)
        right_u_gate = np.clip((u - 0.932) / 0.024, 0.0, 1.0)
        corner_mask = np.maximum(left_u_gate, right_u_gate) * v_gate

        bc_cr = bc_out[cr0:cr1]
        cw = np.clip(_box_blur(corner_mask, radius=max(4, w // 220), passes=2), 0.0, 1.0)[:, :, None]
        bc_out[cr0:cr1] = bc_cr * (1.0 - cw) + pocket_skin[None, None, :] * cw
        nm_out[cr0:cr1] = nm_out[cr0:cr1] * (1.0 - cw * 0.96) + flat_n[None, None, :] * (cw * 0.96)
        pocket_orm = np.array([0.94, 0.60, 0.0], dtype=np.float32)[None, None, :]
        orm_out[cr0:cr1] = orm_out[cr0:cr1] * (1.0 - cw * 0.92) + pocket_orm * (cw * 0.92)

    return bc_out, nm_out, orm_out


def _brow_region_masks(u: np.ndarray, v: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    """返回官方 MetaHuman UV 下精确的 (右眉 u<0.5, 左眉 u>0.5) 弧形羽化掩码，严守鼻梁中线与上眼皮。"""
    r_mask = _soft_ellipse(u, v, cu=0.392, cv=0.686, ru=0.118, rv=0.036, inner=0.72)
    l_mask = _soft_ellipse(u, v, cu=0.608, cv=0.686, ru=0.118, rv=0.036, inner=0.72)
    eye_guard = np.clip((v - 0.648) / 0.010, 0.0, 1.0)
    r_mid_guard = np.clip((0.488 - u) / 0.014, 0.0, 1.0)
    l_mid_guard = np.clip((u - 0.512) / 0.014, 0.0, 1.0)
    return (r_mask * eye_guard * r_mid_guard).astype(np.float32), (l_mask * eye_guard * l_mid_guard).astype(np.float32)


def _fix_brows(
    bc: np.ndarray,
    nm_gl: np.ndarray,
    orm: np.ndarray,
    u: np.ndarray,
    v: np.ndarray,
    mode: str,
    sym_dir: str = "auto",
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, str]:
    """按选定模式修复眉毛：`symmetry` 光照剥离左右对称精修，`remove` 一键净眉并保留毛孔细节（局部 ROI 极速）。"""
    if mode == "keep":
        return bc, nm_gl, orm, "keep"

    h, w = bc.shape[:2]
    r_mask, l_mask = _brow_region_masks(u, v)

    # 仅切片眉额工作带 (v ∈ [0.625, 0.785])，避免 4K 全图拉普拉斯与无谓像素运算
    y_rows = np.where((v[:, 0] >= 0.625) & (v[:, 0] <= 0.785))[0]
    y0, y1 = int(y_rows.min()), int(y_rows.max()) + 1
    hs = y1 - y0
    v_sub = v[y0:y1]
    bc_sub = bc[y0:y1]
    r_sub = r_mask[y0:y1]
    l_sub = l_mask[y0:y1]

    # 在局部工作带内估算无眉纯净皮肤基底 skin_bg（remove 与 symmetry 共享此无污染基底）
    luma_sub = 0.299 * bc_sub[:, :, 0] + 0.587 * bc_sub[:, :, 1] + 0.114 * bc_sub[:, :, 2]
    local_ref = _box_blur(luma_sub, radius=max(12, w // 96), passes=2)
    rel_sub = luma_sub / np.maximum(local_ref, 0.08)
    combined_sub = np.clip(r_sub + l_sub, 0.0, 1.0)

    brow_core = (combined_sub > 0.22) | ((combined_sub > 0.04) & (rel_sub < 0.94))
    dil_r = max(3, w // 320)
    repair_mask = (_box_blur(brow_core.astype(np.float32), radius=dil_r, passes=1) > 0.05) & (v_sub >= 0.646)
    good_mask = (~repair_mask) & (v_sub >= 0.646)
    if not good_mask.any():
        good_mask = ~repair_mask

    # 分半（u < 0.5 与 u >= 0.5）独立构造 Pull-Push 金字塔，避免侧面阴影在金字塔粗层跨中线相互渗染
    half_w = w // 2
    skin_bg_r = _inpaint_and_dilate_rgb(
        bc_sub[:, :half_w], good_mask=good_mask[:, :half_w], repair_mask=repair_mask[:, :half_w], uv_dilate_passes=3, repair_passes=28
    )
    skin_bg_l = _inpaint_and_dilate_rgb(
        bc_sub[:, half_w:], good_mask=good_mask[:, half_w:], repair_mask=repair_mask[:, half_w:], uv_dilate_passes=3, repair_passes=28
    )
    skin_bg = np.concatenate([skin_bg_r, skin_bg_l], axis=1)

    bc_out = bc.copy()
    nm_out = nm_gl.copy()
    orm_out = orm.copy()

    if mode == "remove":
        blend_w = np.clip(_box_blur(repair_mask.astype(np.float32), radius=max(4, w // 256), passes=2), 0.0, 1.0) * np.clip((v_sub - 0.644) / 0.010, 0.0, 1.0)
        fh_rows = (v_sub[:, 0] >= 0.725) & (v_sub[:, 0] <= 0.780)
        if fh_rows.any():
            fh_patch = bc_sub[fh_rows]
            fh_hf = fh_patch - _box_blur(fh_patch, radius=max(4, w // 256), passes=2)
            th = fh_hf.shape[0]
            y_idx = np.arange(hs)
            m_idx = np.clip(np.abs((y_idx % (2 * th)) - th), 0, th - 1)
            bc_clean = np.clip(skin_bg + fh_hf[m_idx] * 0.85 * blend_w[:, :, None], 0.0, 1.0)
        else:
            bc_clean = skin_bg

        w3 = blend_w[:, :, None]
        bc_out[y0:y1] = bc_sub * (1.0 - w3) + bc_clean * w3

        flat_n = np.array([0.5, 0.5, 1.0], dtype=np.float32)[None, None, :]
        nm_out[y0:y1] = nm_gl[y0:y1] * (1.0 - w3 * 0.92) + flat_n * (w3 * 0.92)
        fh_mask_orm = (u[0, :] > 0.30) & (u[0, :] < 0.70)
        if fh_rows.any() and fh_mask_orm.any():
            fh_orm = np.median(orm[y0:y1][fh_rows][:, fh_mask_orm].reshape(-1, 3), axis=0)
        else:
            fh_orm = np.array([0.96, 0.50, 0.0], dtype=np.float32)
        fh_orm[0] = max(fh_orm[0], 0.95)
        orm_out[y0:y1] = orm[y0:y1] * (1.0 - w3) + fh_orm[None, None, :] * w3
        return bc_out, nm_out, orm_out, "removed"

    # mode == "symmetry"：剥离两侧光照阴影后的纯净色素倍率镜像对称
    ratio_sub = np.clip(bc_sub / np.maximum(skin_bg, 0.08), 0.05, 1.15)
    half_w = w // 2
    x_pad = max(16, int(0.24 * w))
    xl0, xl1 = max(0, half_w - x_pad), half_w
    span = xl1 - xl0
    xr0, xr1 = half_w, half_w + span

    if sym_dir == "auto":
        def brow_ratio_score(patch: np.ndarray, m_patch: np.ndarray) -> float:
            ratio_luma = 0.299 * patch[:, :, 0] + 0.587 * patch[:, :, 1] + 0.114 * patch[:, :, 2]
            lap = np.abs(4.0 * ratio_luma[1:-1, 1:-1] - ratio_luma[:-2, 1:-1] - ratio_luma[2:, 1:-1] - ratio_luma[1:-1, :-2] - ratio_luma[1:-1, 2:])
            core = m_patch[1:-1, 1:-1] > 0.45
            if not core.any():
                return 0.0
            strength = float(np.mean(np.clip(1.0 - ratio_luma[1:-1, 1:-1][core], 0.0, 1.0)))
            lap_var = float(np.mean(lap[core] ** 2))
            return lap_var / max(strength, 0.04)

        score_r = brow_ratio_score(ratio_sub[:, xl0:xl1], r_sub[:, xl0:xl1])
        score_l = brow_ratio_score(ratio_sub[:, xr0:xr1][:, ::-1], l_sub[:, xr0:xr1][:, ::-1])
        chosen_dir = "r2l" if score_r <= score_l else "l2r"
    else:
        chosen_dir = sym_dir

    if chosen_dir == "r2l":
        dst_s, src_s, dst_mask = slice(xr0, xr1), slice(xl0, xl1), l_sub[:, xr0:xr1]
    else:
        dst_s, src_s, dst_mask = slice(xl0, xl1), slice(xr0, xr1), r_sub[:, xl0:xl1]

    w_dst = (dst_mask * 0.94)[:, :, None]
    rebuilt = np.clip(skin_bg[:, dst_s] * ratio_sub[:, src_s][:, ::-1], 0.0, 1.0)
    bc_out[y0:y1, dst_s] = bc_sub[:, dst_s] * (1.0 - w_dst) + rebuilt * w_dst

    src_nm_mir = nm_gl[y0:y1, src_s][:, ::-1].copy()
    src_nm_mir[:, :, 0] = 1.0 - src_nm_mir[:, :, 0]  # 切线法线 X 通道必须同步镜像取反
    nm_out[y0:y1, dst_s] = nm_gl[y0:y1, dst_s] * (1.0 - w_dst) + src_nm_mir * w_dst
    orm_out[y0:y1, dst_s] = orm[y0:y1, dst_s] * (1.0 - w_dst) + orm[y0:y1, src_s][:, ::-1] * w_dst

    return bc_out, nm_out, orm_out, chosen_dir


def _clean_brow_orm(
    orm: np.ndarray,
    u: np.ndarray,
    v: np.ndarray,
) -> np.ndarray:
    """净化眉毛区域异常黑洞 AO（R < 0.84）与低粗糙度油光（G < 0.46），防止 3D 视口里眉毛发黑反光像塑料贴片。"""
    h, w = orm.shape[:2]
    y_rows = np.where((v[:, 0] >= 0.635) & (v[:, 0] <= 0.785))[0]
    if not len(y_rows):
        return orm
    y0, y1 = int(y_rows.min()), int(y_rows.max()) + 1
    v_sub = v[y0:y1]
    orm_sub = orm[y0:y1]

    # 采样额头健康区作为 ORM 基线
    fh_rows = (v_sub[:, 0] >= 0.730) & (v_sub[:, 0] <= 0.780)
    fh_cols = (u[0, :] >= 0.300) & (u[0, :] <= 0.700)
    if fh_rows.any() and fh_cols.any():
        ref = np.median(orm_sub[fh_rows][:, fh_cols].reshape(-1, 3), axis=0).astype(np.float32)
    else:
        ref = np.array([0.95, 0.58, 0.0], dtype=np.float32)
    ref_orm = np.array([max(float(ref[0]), 0.94), max(float(ref[1]), 0.56), 0.0], dtype=np.float32)

    r_brow, l_brow = _brow_region_masks(u, v)
    brow_zone = np.clip(r_brow[y0:y1] + l_brow[y0:y1], 0.0, 1.0)
    brow_gate = np.clip(brow_zone * 3.0, 0.0, 1.0)

    ao_anom = np.clip((0.88 - orm_sub[:, :, 0]) / 0.12, 0.0, 1.0)
    r_anom = np.clip((0.48 - orm_sub[:, :, 1]) / 0.10, 0.0, 1.0)
    m_anom = np.clip((orm_sub[:, :, 2] - 0.02) / 0.05, 0.0, 1.0)
    raw_anom = (brow_zone > 0.04).astype(np.float32) * np.maximum.reduce([ao_anom, r_anom, m_anom])
    hard_core = ((brow_zone > 0.12) & ((orm_sub[:, :, 0] < 0.84) | (orm_sub[:, :, 1] < 0.46))).astype(np.float32)
    anom_core = np.maximum(raw_anom, hard_core)
    soft_w = _box_blur(anom_core, radius=max(3, w // 300), passes=2)
    clean_w = np.clip(np.maximum(anom_core, soft_w) * brow_gate, 0.0, 1.0)[:, :, None]

    orm_out = orm.copy()
    orm_out[y0:y1] = orm_sub * (1.0 - clean_w) + ref_orm[None, None, :] * clean_w
    return orm_out


def _clean_mouth_seam(
    bc: np.ndarray,
    nm_gl: np.ndarray,
    u: np.ndarray,
    v: np.ndarray,
) -> Tuple[np.ndarray, np.ndarray]:
    """清理嘴角外缘与唇缝锯齿及高反差法线折刺，同时完全保留饱满红唇饱和度（局部切片计算提速 80×）。"""
    h, w = bc.shape[:2]
    bc_out = bc.copy()
    nm_out = nm_gl.copy()

    # 仅切片嘴部矩形区 (u ∈ [0.36, 0.64], v ∈ [0.37, 0.46])
    mr = np.where((v[:, 0] >= 0.37) & (v[:, 0] <= 0.46))[0]
    mc = np.where((u[0, :] >= 0.36) & (u[0, :] <= 0.64))[0]
    y0, y1 = int(mr.min()), int(mr.max()) + 1
    x0, x1 = int(mc.min()), int(mc.max()) + 1

    u_sub = u[:, x0:x1]
    v_sub = v[y0:y1, :]
    bc_sub = bc_out[y0:y1, x0:x1]
    nm_sub = nm_out[y0:y1, x0:x1]

    corner_l = _soft_ellipse(u_sub, v_sub, cu=0.586, cv=0.415, ru=0.024, rv=0.022, inner=0.35)
    corner_r = _soft_ellipse(u_sub, v_sub, cu=0.414, cv=0.415, ru=0.024, rv=0.022, inner=0.35)
    lip_seam = _soft_ellipse(u_sub, v_sub, cu=0.500, cv=0.416, ru=0.075, rv=0.010, inner=0.40)

    bc_smooth = _box_blur(bc_sub, radius=max(3, w // 384), passes=2)
    nm_smooth = _box_blur(nm_sub, radius=max(4, w // 256), passes=2)

    cw = np.clip(corner_l + corner_r, 0.0, 1.0)[:, :, None] * 0.72
    bc_sub = bc_sub * (1.0 - cw) + bc_smooth * cw

    seam_w = lip_seam[:, :, None] * 0.35
    bc_sub = bc_sub * (1.0 - seam_w) + bc_smooth * seam_w

    # 压除唇缝中线发白土黄横杠 (v ≈ 0.414)，保留健康上下红唇并自然压润
    lip_sample_mask = (((v_sub >= 0.402) & (v_sub <= 0.408)) | ((v_sub >= 0.420) & (v_sub <= 0.426))) & (u_sub >= 0.45) & (u_sub <= 0.55)
    if lip_sample_mask.any():
        lip_ref = np.median(bc_sub[lip_sample_mask], axis=0).astype(np.float32) * 0.86
        lip_ref_luma = float(0.299 * lip_ref[0] + 0.587 * lip_ref[1] + 0.114 * lip_ref[2])
        seam_luma = 0.299 * bc_sub[:, :, 0] + 0.587 * bc_sub[:, :, 1] + 0.114 * bc_sub[:, :, 2]
        seam_bar = _soft_ellipse(u_sub, v_sub, cu=0.500, cv=0.414, ru=0.082, rv=0.0085, inner=0.45)
        seam_anom = np.clip((seam_luma - lip_ref_luma - 0.03) / 0.12, 0.0, 1.0)
        bar_w = np.clip(_box_blur(seam_bar * seam_anom, radius=max(2, w // 512), passes=1), 0.0, 1.0)[:, :, None]
        bc_sub = bc_sub * (1.0 - bar_w) + lip_ref[None, None, :] * bar_w

    flat_n = np.array([0.5, 0.5, 1.0], dtype=np.float32)[None, None, :]
    nm_w = np.clip(corner_l + corner_r + lip_seam * 0.75, 0.0, 1.0)[:, :, None] * 0.65
    nm_sub = nm_sub * (1.0 - nm_w) + (0.6 * nm_smooth + 0.4 * flat_n) * nm_w

    bc_out[y0:y1, x0:x1] = bc_sub
    nm_out[y0:y1, x0:x1] = nm_sub
    return bc_out, nm_out


def _clean_top_corners(
    bc: np.ndarray,
    nm_gl: np.ndarray,
    u: np.ndarray,
    v: np.ndarray,
) -> Tuple[np.ndarray, np.ndarray]:
    """消除 UV 左上/右上顶角（v > 0.90, u < 0.14 | u > 0.86）的深棕烂斑并平滑融回洁净头皮色。"""
    h, w = bc.shape[:2]
    top_rows = np.where(v[:, 0] >= 0.89)[0]
    if not len(top_rows):
        return bc, nm_gl
    ty0, ty1 = int(top_rows.min()), int(top_rows.max()) + 1

    u_top = u[ty0:ty1]
    v_top = v[ty0:ty1]
    bc_top = bc[ty0:ty1].copy()
    nm_top = nm_gl[ty0:ty1].copy()

    ref_mask = (u_top >= 0.25) & (u_top <= 0.75) & (v_top >= 0.91) & (v_top <= 0.98)
    scalp_ref = np.median(bc_top[ref_mask], axis=0).astype(np.float32) if ref_mask.any() else np.array([0.82, 0.70, 0.64], dtype=np.float32)
    scalp_luma = float(0.299 * scalp_ref[0] + 0.587 * scalp_ref[1] + 0.114 * scalp_ref[2])
    luma_top = 0.299 * bc_top[:, :, 0] + 0.587 * bc_top[:, :, 1] + 0.114 * bc_top[:, :, 2]

    corner_zone = (v_top >= 0.90) & ((u_top <= 0.14) | (u_top >= 0.86))
    corner_anom = corner_zone & ((luma_top < scalp_luma - 0.06) | ((v_top >= 0.925) & ((u_top <= 0.12) | (u_top >= 0.88))))
    cw = np.clip(_box_blur(corner_anom.astype(np.float32), radius=max(6, w // 128), passes=2), 0.0, 1.0)
    cw *= np.clip((v_top - 0.895) / 0.025, 0.0, 1.0)
    cw3 = cw[:, :, None]

    bc_out = bc.copy()
    nm_out = nm_gl.copy()
    bc_out[ty0:ty1] = bc_top * (1.0 - cw3) + scalp_ref[None, None, :] * cw3
    flat_n = np.array([0.5, 0.5, 1.0], dtype=np.float32)[None, None, :]
    nm_out[ty0:ty1] = nm_top * (1.0 - cw3 * 0.90) + flat_n * (cw3 * 0.90)
    return bc_out, nm_out


def _harmonize_back_seam(bc: np.ndarray, u: np.ndarray, v: np.ndarray) -> np.ndarray:
    """消除后脑勺左右 UV 拼缝（u=0 与 u=1）的颜色明暗断层。"""
    h, w = bc.shape[:2]
    band_px = max(4, int(0.020 * w))
    spread_px = max(16, int(0.095 * w))

    # 仅在有效头皮/后脑皮肤区间计算跨缝偏差（避开耳后极顶洞及颈底）
    v_valid = np.clip((v[:, 0] - 0.16) / 0.06, 0.0, 1.0) * np.clip((0.86 - v[:, 0]) / 0.06, 0.0, 1.0)
    left_edge = np.median(bc[:, :band_px], axis=1)        # (H, 3)
    right_edge = np.median(bc[:, w - band_px :], axis=1)  # (H, 3)
    mid_target = 0.5 * (left_edge + right_edge)

    delta_l = _box_blur((mid_target - left_edge)[:, None, :], radius=max(8, h // 96), passes=2)[:, 0, :]
    delta_r = _box_blur((mid_target - right_edge)[:, None, :], radius=max(8, h // 96), passes=2)[:, 0, :]

    x = np.arange(w, dtype=np.float32)
    w_l = np.clip(1.0 - x / spread_px, 0.0, 1.0)
    w_l = (0.5 - 0.5 * np.cos(np.pi * w_l))[None, :, None]
    w_r = np.clip(1.0 - (w - 1 - x) / spread_px, 0.0, 1.0)
    w_r = (0.5 - 0.5 * np.cos(np.pi * w_r))[None, :, None]

    vg = v_valid[:, None, None]
    out = bc + delta_l[:, None, :] * w_l * vg + delta_r[:, None, :] * w_r * vg
    return np.clip(out, 0.0, 1.0)


def _even_skin_tone(bc: np.ndarray, u: np.ndarray, v: np.ndarray, strength: float) -> np.ndarray:
    """在保护五官特征（眉/眼/唇/鼻孔/耳道）的前提下，柔和大尺度光照死影。"""
    if strength <= 1e-4:
        return bc

    # 安全保护五官特征：眉弓、双眼、口唇、鼻孔、左右耳道
    r_brow, l_brow = _brow_region_masks(u, v)
    eye_r = _soft_ellipse(u, v, 0.372, 0.622, 0.080, 0.032, inner=0.5)
    eye_l = _soft_ellipse(u, v, 0.628, 0.622, 0.080, 0.032, inner=0.5)
    mouth = _soft_ellipse(u, v, 0.500, 0.418, 0.110, 0.052, inner=0.55)
    nose_holes = _soft_ellipse(u, v, 0.500, 0.495, 0.068, 0.030, inner=0.45)
    ear_r = _soft_ellipse(u, v, 0.125, 0.580, 0.065, 0.105, inner=0.50)
    ear_l = _soft_ellipse(u, v, 0.875, 0.580, 0.065, 0.105, inner=0.50)
    top_corners = (v > 0.86) & ((u < 0.13) | (u > 0.87))

    feature_protect = np.clip(
        r_brow + l_brow + eye_r + eye_l + mouth + nose_holes + ear_r + ear_l + top_corners.astype(np.float32),
        0.0,
        1.0,
    )
    skin_allow = (1.0 - feature_protect)[:, :, None]

    # 采样面颊/额头健康基准肤色
    cheek_mask = ((v[:, 0] >= 0.46) & (v[:, 0] <= 0.62))[:, None] & (((u[0, :] >= 0.24) & (u[0, :] <= 0.36)) | ((u[0, :] >= 0.64) & (u[0, :] <= 0.76)))[None, :]
    ref_skin = np.median(bc[cheek_mask], axis=0).astype(np.float32) if cheek_mask.any() else np.median(bc.reshape(-1, 3), axis=0)

    low_freq = _lowfreq_pyramid(bc, levels=6)
    high_freq = bc - low_freq

    # 柔和拉平低频光照场，无损保留高频毛孔与皮肤纹理
    blend = float(max(0.0, min(1.0, strength))) * 0.72 * skin_allow
    even_low = low_freq * (1.0 - blend) + ref_skin[None, None, :] * blend
    return np.clip(even_low + high_freq, 0.0, 1.0)


def _enforce_valid_normal_maps(nm_gl_f: np.ndarray) -> Tuple[np.ndarray, np.ndarray, int]:
    """重新归一化切线法线，强制正半球 B >= 130（零负 Z），并生成严格互补 DirectX 法线。"""
    vec = nm_gl_f * 2.0 - 1.0
    vec[:, :, 2] = np.maximum(vec[:, :, 2], 0.10)
    ln = np.maximum(np.linalg.norm(vec, axis=-1, keepdims=True), 1e-8)
    gl_norm = np.clip((vec / ln) * 0.5 + 0.5, 0.0, 1.0)
    gl_u8 = np.clip(gl_norm * 255.0 + 0.5, 0, 255).astype(np.uint8)
    gl_u8[:, :, 2] = np.maximum(gl_u8[:, :, 2], 130)

    dx_u8 = gl_u8.copy()
    dx_u8[:, :, 1] = 255 - gl_u8[:, :, 1]
    neg_z = int((gl_u8[:, :, 2] < 128).sum())
    return gl_u8, dx_u8, neg_z


def backup_raw_maps(out_dir: str, raw_dir: str) -> str:
    """将尚未执行后处理修复的原始烘焙贴图无损备份到 raw_maps 目录，支持反复秒级非破坏性重修。"""
    os.makedirs(raw_dir, exist_ok=True)
    for fname in RAW_MAP_FILES:
        src = os.path.join(out_dir, fname)
        dst = os.path.join(raw_dir, fname)
        if os.path.isfile(src) and not os.path.isfile(dst):
            shutil.copy2(src, dst)
    return raw_dir


def repair_metahuman_textures(
    raw_dir: str,
    out_dir: str,
    options: Optional[dict] = None,
) -> dict:
    """从原始贴图目录读取 BaseColor / Normal_GL / ORM 执行全通道修复，并覆写到最终输出目录。"""
    t0 = time.time()
    opts = normalize_repair_options(options)
    os.makedirs(out_dir, exist_ok=True)

    bc_src = os.path.join(raw_dir, "BaseColor.png")
    nm_src = os.path.join(raw_dir, "Normal_GL.png")
    orm_src = os.path.join(raw_dir, "ORM.png")

    if not os.path.isfile(bc_src) or not os.path.isfile(nm_src) or not os.path.isfile(orm_src):
        raise FileNotFoundError(f"缺少待修复的原始 MetaHuman 贴图（期望目录：{raw_dir}）。")

    if not opts["enabled"]:
        for fname in RAW_MAP_FILES:
            sp = os.path.join(raw_dir, fname)
            dp = os.path.join(out_dir, fname)
            if os.path.isfile(sp) and os.path.abspath(sp) != os.path.abspath(dp):
                shutil.copy2(sp, dp)
        return {
            "enabled": False,
            "elapsedSec": round(time.time() - t0, 2),
            "appliedSteps": [],
            "browSymDirectionUsed": None,
            "negZNormalPixels": 0,
            "options": opts,
        }

    bc = np.asarray(Image.open(bc_src).convert("RGB"), dtype=np.float32) / 255.0
    nm_gl = np.asarray(Image.open(nm_src).convert("RGB"), dtype=np.float32) / 255.0
    orm = np.asarray(Image.open(orm_src).convert("RGB"), dtype=np.float32) / 255.0

    h, w = bc.shape[:2]
    u, v = _uv_grids(h, w)
    applied: List[str] = []
    sym_used: Optional[str] = None

    if opts["fixNeckSeam"]:
        bc, nm_gl, orm = _fix_neck_seam(bc, nm_gl, orm, u, v)
        bc, nm_gl = _clean_top_corners(bc, nm_gl, u, v)
        applied.append("fixNeckSeam")

    if opts["cleanEyeMargin"]:
        bc, nm_gl, orm = _clean_eye_margin(bc, nm_gl, orm, u, v)
        applied.append("cleanEyeMargin")

    if opts["browMode"] != "keep":
        bc, nm_gl, orm, sym_used = _fix_brows(
            bc, nm_gl, orm, u, v, mode=opts["browMode"], sym_dir=opts["browSymDirection"]
        )
        applied.append(f"brow:{opts['browMode']}")

    if opts["cleanBrowOrm"]:
        orm = _clean_brow_orm(orm, u, v)
        applied.append("cleanBrowOrm")

    if opts["cleanMouthSeam"]:
        bc, nm_gl = _clean_mouth_seam(bc, nm_gl, u, v)
        applied.append("cleanMouthSeam")

    if opts["harmonizeBackSeam"]:
        bc = _harmonize_back_seam(bc, u, v)
        applied.append("harmonizeBackSeam")

    if opts["evenSkinTone"] > 1e-4:
        bc = _even_skin_tone(bc, u, v, strength=float(opts["evenSkinTone"]))
        applied.append("evenSkinTone")

    # 写出全套修复后贴图（若启用 flattenNormal 则置平为严格中性法线，否则强制检查零负 Z 与 DX/GL 绿通道互补）
    bc_u8 = np.clip(bc * 255.0 + 0.5, 0, 255).astype(np.uint8)
    if opts["flattenNormal"]:
        nm_gl_u8 = np.empty((h, w, 3), dtype=np.uint8)
        nm_gl_u8[:, :] = (128, 128, 255)
        nm_dx_u8 = nm_gl_u8.copy()
        neg_z = 0
        applied.append("flattenNormal")
    else:
        nm_gl_u8, nm_dx_u8, neg_z = _enforce_valid_normal_maps(nm_gl)
    orm_u8 = np.clip(orm * 255.0 + 0.5, 0, 255).astype(np.uint8)

    out_bc = os.path.join(out_dir, "BaseColor.png")
    out_gl = os.path.join(out_dir, "Normal_GL.png")
    out_dx = os.path.join(out_dir, "Normal_DX.png")
    out_orm = os.path.join(out_dir, "ORM.png")
    out_rough = os.path.join(out_dir, "Roughness.png")
    out_metal = os.path.join(out_dir, "Metallic.png")

    Image.fromarray(bc_u8, mode="RGB").save(out_bc, format="PNG", compress_level=3)
    Image.fromarray(nm_gl_u8, mode="RGB").save(out_gl, format="PNG", compress_level=3)
    Image.fromarray(nm_dx_u8, mode="RGB").save(out_dx, format="PNG", compress_level=3)
    Image.fromarray(orm_u8, mode="RGB").save(out_orm, format="PNG", compress_level=3)
    Image.fromarray(orm_u8[:, :, 1], mode="L").save(out_rough, format="PNG", compress_level=3)
    Image.fromarray(orm_u8[:, :, 2], mode="L").save(out_metal, format="PNG", compress_level=3)

    elapsed = round(time.time() - t0, 2)
    return {
        "enabled": True,
        "resolution": int(w),
        "elapsedSec": elapsed,
        "appliedSteps": applied,
        "browSymDirectionUsed": sym_used,
        "negZNormalPixels": neg_z,
        "options": opts,
        "files": {
            "baseColor": out_bc,
            "normalGL": out_gl,
            "normalDX": out_dx,
            "orm": out_orm,
            "roughness": out_rough,
            "metallic": out_metal,
        },
    }
