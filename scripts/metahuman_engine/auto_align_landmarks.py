"""Tripo / 扫描头模自动清洗、独立眼球与粘连眉睫处理、朝向校准与 45 点地标检测。"""

from __future__ import annotations

import math
import os
from typing import Dict, List, Optional, Sequence, Tuple
import numpy as np
from PIL import Image

from .glb_io import extract_glb, write_obj_mesh
from .template_data import TEMPLATE_LANDMARKS_45


def _template_landmark_dict() -> Dict[str, np.ndarray]:
    return {k: np.array(v, dtype=np.float64) for k, v in TEMPLATE_LANDMARKS_45}


def _weld_vertices(positions: np.ndarray, tol: float = 1e-4) -> Tuple[np.ndarray, np.ndarray]:
    """按空间容差焊接重复顶点（解决 UV 拆缝导致连通块断开问题），返回 (unique_pos, inverse_map)。"""
    span = float(np.max(positions.max(axis=0) - positions.min(axis=0))) or 1.0
    step = max(1e-6, span * tol)
    q = np.round(positions / step).astype(np.int64)
    _, first_idx, inv = np.unique(q, axis=0, return_index=True, return_inverse=True)
    return positions[first_idx], inv.astype(np.int32)


def _connected_components(n_verts: int, faces_welded: np.ndarray) -> np.ndarray:
    """使用路径压缩并查集计算焊接顶点的连通分量根 ID。"""
    parent = np.arange(n_verts, dtype=np.int32)

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = int(parent[x])
        return int(x)

    for a, b, c in faces_welded:
        ra, rb, rc = find(int(a)), find(int(b)), find(int(c))
        if ra != rb:
            parent[rb] = ra
        if ra != rc:
            parent[rc] = ra

    return np.array([find(i) for i in range(n_verts)], dtype=np.int32)


def clean_and_segment_mesh(
    positions: np.ndarray,
    faces: np.ndarray,
    normals: Optional[np.ndarray] = None,
    uvs: Optional[np.ndarray] = None,
    separate_eyes_protect: bool = True,
) -> dict:
    """分析连通分量：保留最大头壳，识别并剥离独立眼球对、睫毛、牙齿、悬浮眉片与噪点碎片。"""
    u_pos, inv = _weld_vertices(positions, tol=2e-4)
    faces_w = inv[faces]
    roots = _connected_components(len(u_pos), faces_w)
    uniq_roots, counts = np.unique(roots, return_counts=True)
    order = np.argsort(-counts)
    main_root = int(uniq_roots[order[0]])

    main_pts = u_pos[roots == main_root]
    main_bmin = main_pts.min(axis=0)
    main_bmax = main_pts.max(axis=0)
    main_span = main_bmax - main_bmin
    main_diag = float(np.linalg.norm(main_span)) or 1.0
    main_center = 0.5 * (main_bmin + main_bmax)

    # 扫描次要连通块属性，筛选潜在的独立眼球候选
    candidates = []
    stats = {
        "totalComponents": int(len(uniq_roots)),
        "mainVertices": int(counts[order[0]]),
        "removedComponents": int(len(uniq_roots) - 1),
        "separateEyesDetected": False,
        "detachedSummary": [],
    }

    for r_idx in order[1:]:
        r_id = int(uniq_roots[r_idx])
        cnt = int(counts[r_idx])
        c_pts = u_pos[roots == r_id]
        bmin = c_pts.min(axis=0)
        bmax = c_pts.max(axis=0)
        size = bmax - bmin
        max_dim = float(size.max())
        min_dim = float(max(size.min(), 1e-6))
        center = 0.5 * (bmin + bmax)
        # 独立眼球通常顶点数 >= 80，包围盒接近球体（长短轴比 < 2.2），尺寸占主壳对角线 4%~22%
        aspect = max_dim / min_dim
        rel = max_dim / main_diag
        is_ball_like = cnt >= 80 and aspect <= 2.35 and 0.04 <= rel <= 0.24
        candidates.append({
            "root": r_id,
            "verts": cnt,
            "center": center,
            "size": size,
            "radius": 0.5 * float(np.mean(size)),
            "is_ball": is_ball_like,
        })

    # 在球状次要连通块中寻找左右对称成对的独立眼球（检查对称轴为 X 或 Z）
    detected_eyes: List[Tuple[np.ndarray, float]] = []
    ball_cands = [c for c in candidates if c["is_ball"] and c["center"][1] > main_center[1] - 0.1 * main_span[1]]
    best_pair_score = 1e9
    best_pair = None
    best_sym_axis = None

    for i in range(len(ball_cands)):
        for j in range(i + 1, len(ball_cands)):
            c1, c2 = ball_cands[i], ball_cands[j]
            size_diff = float(np.linalg.norm(c1["size"] - c2["size"]) / max(c1["radius"], 1e-5))
            if size_diff > 0.35:
                continue
            for sym_axis in (0, 2):
                other_h = 2 if sym_axis == 0 else 0
                y_diff = abs(float(c1["center"][1] - c2["center"][1])) / main_diag
                h_diff = abs(float(c1["center"][other_h] - c2["center"][other_h])) / main_diag
                sym_sum = abs(float(c1["center"][sym_axis] + c2["center"][sym_axis] - 2.0 * main_center[sym_axis])) / main_diag
                sep = abs(float(c1["center"][sym_axis] - c2["center"][sym_axis])) / main_diag
                if y_diff < 0.03 and h_diff < 0.04 and sym_sum < 0.06 and 0.06 < sep < 0.35:
                    score = y_diff + h_diff + sym_sum + 0.1 * size_diff
                    if score < best_pair_score:
                        best_pair_score = score
                        best_pair = (c1, c2)
                        best_sym_axis = sym_axis

    if best_pair is not None and separate_eyes_protect:
        stats["separateEyesDetected"] = True
        stats["eyeSymAxis"] = "X" if best_sym_axis == 0 else "Z"
        detected_eyes = [
            (best_pair[0]["center"].copy(), float(best_pair[0]["radius"])),
            (best_pair[1]["center"].copy(), float(best_pair[1]["radius"])),
        ]

    # 筛选仅属于主头壳的三角形并重新压缩顶点索引（保留原始 positions/uvs/normals 对主三角形的对应关系）
    face_roots = roots[faces_w[:, 0]]
    main_face_mask = face_roots == main_root
    kept_faces = faces[main_face_mask]
    used_verts, compact_inv = np.unique(kept_faces.reshape(-1), return_inverse=True)
    clean_faces = compact_inv.reshape(-1, 3).astype(np.int32)
    clean_pos = positions[used_verts].astype(np.float32)
    clean_nrm = normals[used_verts].astype(np.float32) if normals is not None else None
    clean_uv = uvs[used_verts].astype(np.float32) if uvs is not None else None

    if stats["removedComponents"] > 0:
        eye_note = "（含 2 颗独立眼球）" if stats["separateEyesDetected"] else ""
        stats["detachedSummary"].append(
            f"已剥离 {stats['removedComponents']} 个次要连通块{eye_note}，保留主头壳 {len(clean_faces)} 面"
        )

    return {
        "positions": clean_pos,
        "normals": clean_nrm,
        "uvs": clean_uv,
        "faces": clean_faces,
        "eye_centers_raw": detected_eyes,
        "stats": stats,
    }


def _rot_y_matrix(deg: float) -> np.ndarray:
    rad = math.radians(deg)
    c, s = math.cos(rad), math.sin(rad)
    return np.array([[c, 0.0, s], [0.0, 1.0, 0.0], [-s, 0.0, c]], dtype=np.float64)


def _estimate_head_neck_cutoff(pts: np.ndarray) -> Optional[float]:
    """当输入模型含较长胸像或底座时，检测最窄颈部高度，避免肩部拉歪对齐。"""
    y_min, y_max = float(pts[:, 1].min()), float(pts[:, 1].max())
    total_h = y_max - y_min
    if total_h < 1e-5:
        return None
    # 上半段代表典型头颅宽度
    upper = pts[pts[:, 1] > y_max - 0.45 * total_h]
    if len(upper) < 30:
        return None
    head_w = float(np.percentile(upper[:, 0], 98) - np.percentile(upper[:, 0], 2))
    head_d = float(np.percentile(upper[:, 2], 98) - np.percentile(upper[:, 2], 2))
    head_ref = max(head_w, head_d)
    if total_h <= head_ref * 1.48:
        return None

    # 从头顶下方 0.85*head_ref 到 1.8*head_ref 搜索最小横截面半径，定位颈部最细处
    search_top = y_max - 0.85 * head_ref
    search_bot = max(y_min + 0.05 * total_h, y_max - 1.95 * head_ref)
    if search_top <= search_bot:
        return None
    ys = np.linspace(search_bot, search_top, 24)
    min_width = 1e9
    neck_y = search_bot
    band = 0.05 * head_ref
    for y0 in ys:
        sl = pts[np.abs(pts[:, 1] - y0) <= band]
        if len(sl) < 12:
            continue
        w = float(np.percentile(sl[:, 0], 97) - np.percentile(sl[:, 0], 3))
        d = float(np.percentile(sl[:, 2], 97) - np.percentile(sl[:, 2], 3))
        diam = 0.5 * (w + d)
        if diam < min_width:
            min_width = diam
            neck_y = float(y0)

    # 保留至颈根以下一小段，以便 MetaHuman 颈圈顺利包裹
    cutoff = neck_y - 0.32 * head_ref
    if cutoff > y_min + 0.08 * total_h:
        return float(cutoff)
    return None


def _symmetry_error_for_yaw(pts: np.ndarray, yaw_deg: float) -> float:
    """计算绕 Y 轴旋转 yaw_deg 后（假设 X=0 为左右对称面）的镜像对称误差。"""
    rot = _rot_y_matrix(yaw_deg)
    r = pts @ rot.T
    # 采样头部上 65% 点云（避开颈肩底座不对称）
    y_max = float(r[:, 1].max())
    y_min = float(r[:, 1].min())
    head_pts = r[r[:, 1] > y_max - 0.65 * (y_max - y_min)]
    if len(head_pts) < 100:
        head_pts = r
    cx = float(np.median(head_pts[:, 0]))
    hp = head_pts - np.array([cx, 0.0, 0.0])

    # 在 Z-Y 网格上比较左右两半的轮廓与表面对称性（极快且无需 scipy）
    z_min, z_max = float(hp[:, 2].min()), float(hp[:, 2].max())
    y_lo, y_hi = float(hp[:, 1].min()), float(hp[:, 1].max())
    ny, nz = 18, 18
    yi = np.clip(((hp[:, 1] - y_lo) / max(y_hi - y_lo, 1e-6) * (ny - 1)).astype(np.int32), 0, ny - 1)
    zi = np.clip(((hp[:, 2] - z_min) / max(z_max - z_min, 1e-6) * (nz - 1)).astype(np.int32), 0, nz - 1)
    cell = yi * nz + zi

    left_max = np.full(ny * nz, np.nan)
    right_max = np.full(ny * nz, np.nan)
    pos_x = hp[:, 0]
    m_pos = pos_x >= 0
    m_neg = pos_x < 0
    if not m_pos.any() or not m_neg.any():
        return 1e9

    # 分桶取最大 |x| 轮廓（矢量实现）
    for idx_v, ax in zip(cell[m_pos], pos_x[m_pos]):
        if np.isnan(left_max[idx_v]) or ax > left_max[idx_v]:
            left_max[idx_v] = ax
    for idx_v, ax in zip(cell[m_neg], -pos_x[m_neg]):
        if np.isnan(right_max[idx_v]) or ax > right_max[idx_v]:
            right_max[idx_v] = ax

    valid = (~np.isnan(left_max)) & (~np.isnan(right_max))
    if int(valid.sum()) < 20:
        return 1e9
    return float(np.mean(np.abs(left_max[valid] - right_max[valid])))


def _front_score_for_yaw(pts: np.ndarray, yaw_deg: float, eye_centers_raw: List[Tuple[np.ndarray, float]]) -> float:
    """给定候选正面朝向角 yaw_deg（正面朝 +Z），综合评价其为真实正脸的置信度。"""
    rot = _rot_y_matrix(yaw_deg)
    r = pts @ rot.T
    head_y_max = float(r[:, 1].max())
    head_w = float(np.percentile(r[:, 0], 98) - np.percentile(r[:, 0], 2)) or 1.0
    head_pts = r[r[:, 1] >= head_y_max - 1.35 * head_w]
    if len(head_pts) < 100:
        head_pts = r

    # 判据 1（最高权重）：若存在对称独立眼球，眼球必然位于面心 +Z 前方
    if len(eye_centers_raw) == 2:
        ec = np.array([e[0] for e in eye_centers_raw], dtype=np.float64) @ rot.T
        eye_z = float(ec[:, 2].mean())
        head_cz = float(np.median(head_pts[:, 2]))
        if eye_z > head_cz:
            return 1000.0 + (eye_z - head_cz) / head_w
        return -1000.0 + (eye_z - head_cz) / head_w

    # 判据 2：鼻梁中轴区在面中高度的前凸度与凹凸方差
    cx = float(np.median(head_pts[:, 0]))
    cz = float(np.median(head_pts[:, 2]))
    front = head_pts[head_pts[:, 2] > cz]
    if len(front) < 50:
        return -500.0
    mid = front[np.abs(front[:, 0] - cx) < 0.08 * head_w]
    if len(mid) < 12:
        return -500.0
    # 鼻尖在头顶向下 [0.42*W, 0.88*W] 之间，通常明显前突于前后均线
    nose_band = mid[(mid[:, 1] < head_y_max - 0.38 * head_w) & (mid[:, 1] > head_y_max - 0.92 * head_w)]
    forehead_band = mid[(mid[:, 1] >= head_y_max - 0.35 * head_w) & (mid[:, 1] <= head_y_max - 0.14 * head_w)]
    if len(nose_band) < 5 or len(forehead_band) < 3:
        return -100.0
    nose_protrusion = (float(np.percentile(nose_band[:, 2], 96)) - float(np.median(forehead_band[:, 2]))) / head_w
    # 后脑勺平缓且无小曲率鼻翼唇沟细节
    face_roughness = float(np.std(front[:, 2])) / head_w
    return nose_protrusion * 10.0 + face_roughness


def detect_best_yaw_deg(
    positions: np.ndarray,
    eye_centers_raw: List[Tuple[np.ndarray, float]],
    explicit_yaw_deg: Optional[float] = None,
) -> float:
    """确定将模型正面转向 +Z 所需绕 Y 轴旋转的角度（度）。"""
    if explicit_yaw_deg is not None and math.isfinite(float(explicit_yaw_deg)):
        return float(explicit_yaw_deg)

    # 均匀下采样加速朝向检测
    step = max(1, len(positions) // 4500)
    pts = positions[::step].astype(np.float64)

    # 优先判据：若已检出对称独立眼球对，用两眼中心水平向量解析求得精确偏航角（误差 < 0.05°）
    if len(eye_centers_raw) == 2:
        c1, c2 = np.asarray(eye_centers_raw[0][0], dtype=np.float64), np.asarray(eye_centers_raw[1][0], dtype=np.float64)
        dv = c2 - c1
        horiz_len = math.hypot(dv[0], dv[2])
        if horiz_len > 1e-6:
            # 绕 Y 轴旋转 yaw 使 dv 的 Z 分量为 0：-sin(yaw)*dx + cos(yaw)*dz = 0 -> tan(yaw) = dz / dx
            yaw_cand = math.degrees(math.atan2(dv[2], dv[0]))
            s1 = _front_score_for_yaw(pts, yaw_cand, eye_centers_raw)
            s2 = _front_score_for_yaw(pts, yaw_cand + 180.0, eye_centers_raw)
            chosen = yaw_cand if s1 >= s2 else (yaw_cand + 180.0)
            while chosen > 180.0:
                chosen -= 360.0
            while chosen <= -180.0:
                chosen += 360.0
            return float(round(chosen, 3))

    # 无独立眼球时：基于对称面粗扫 + 精细镜像对齐
    best_yaw = 0.0
    best_sym = 1e9
    for deg in range(0, 180, 5):
        err = _symmetry_error_for_yaw(pts, float(deg))
        if err < best_sym:
            best_sym = err
            best_yaw = float(deg)

    # 用中轴点云直接最近镜像误差精调 ±6°（步长 0.5°）
    coarse = best_yaw
    head_y_max = float(pts[:, 1].max())
    head_y_min = float(pts[:, 1].min())
    face_sub = pts[pts[:, 1] > head_y_max - 0.65 * (head_y_max - head_y_min)]
    if len(face_sub) > 1200:
        face_sub = face_sub[:: max(1, len(face_sub) // 900)]
    best_fine = 1e9
    for step_i in range(-12, 13):
        cand = coarse + step_i * 0.5
        rot = _rot_y_matrix(cand)
        r = face_sub @ rot.T
        cx = float(np.median(r[:, 0]))
        rc = r - np.array([cx, 0.0, 0.0])
        mir = rc.copy()
        mir[:, 0] = -mir[:, 0]
        # 计算点云与镜像点云的平均最近距离
        d2 = np.sum((rc[:, None, :] - mir[None, :, :]) ** 2, axis=2)
        err = float(np.mean(np.sqrt(np.min(d2, axis=1))))
        if err < best_fine:
            best_fine = err
            best_yaw = cand

    # 比较 best_yaw 与 best_yaw + 180°，确定哪面是正面 +Z
    s1 = _front_score_for_yaw(pts, best_yaw, eye_centers_raw)
    s2 = _front_score_for_yaw(pts, best_yaw + 180.0, eye_centers_raw)
    chosen = best_yaw if s1 >= s2 else (best_yaw + 180.0)
    while chosen > 180.0:
        chosen -= 360.0
    while chosen <= -180.0:
        chosen += 360.0
    return float(round(chosen, 3))


def _fit_umeyama_similarity(src_pts: np.ndarray, dst_pts: np.ndarray, allow_rotation: bool = True) -> Tuple[float, np.ndarray, np.ndarray]:
    """求解最优相似变换 s * R @ x + t ≈ dst（限制偏航/滚转奇异偏移）。"""
    assert src_pts.shape == dst_pts.shape and len(src_pts) >= 3
    mu_s = src_pts.mean(axis=0)
    mu_d = dst_pts.mean(axis=0)
    sc = src_pts - mu_s
    dc = dst_pts - mu_d
    var_s = float(np.mean(np.sum(sc * sc, axis=1))) or 1e-9

    if allow_rotation:
        cov = (dc.T @ sc) / len(src_pts)
        U, D, Vt = np.linalg.svd(cov)
        S = np.eye(3, dtype=np.float64)
        if np.linalg.det(U) * np.linalg.det(Vt) < 0:
            S[2, 2] = -1.0
        R = U @ S @ Vt
        scale = float(np.trace(np.diag(D) @ S)) / var_s
        # 若检测到过大非俯仰旋转（异常歪斜 > 30°），仅保留绕 X 轴的合理抬头/低头俯仰角
        if abs(R[0, 1]) > 0.35 or abs(R[0, 2]) > 0.35 or R[1, 1] < 0.7 or R[2, 2] < 0.7:
            pitch = math.atan2(R[2, 1], R[1, 1])
            pitch = max(-math.radians(24.0), min(math.radians(24.0), pitch))
            cp, sp = math.cos(pitch), math.sin(pitch)
            R = np.array([[1.0, 0.0, 0.0], [0.0, cp, -sp], [0.0, sp, cp]], dtype=np.float64)
            scale = float(np.sqrt(float(np.mean(np.sum(dc * dc, axis=1))) / var_s))
    else:
        R = np.eye(3, dtype=np.float64)
        scale = float(np.sqrt(float(np.mean(np.sum(dc * dc, axis=1))) / var_s))

    t = mu_d - scale * (R @ mu_s)
    return float(scale), R, t


def _sample_uv_colors(
    uvs: Optional[np.ndarray],
    base_color_path: Optional[str],
) -> Optional[np.ndarray]:
    """为目标网格顶点采样 sRGB 亮度与 RGB 颜色（用于眼珠/眉/唇辅助识别）。"""
    if uvs is None or not base_color_path or not os.path.isfile(base_color_path):
        return None
    im = Image.open(base_color_path).convert("RGB")
    # 降采样至 1024 以极速采样顶点颜色
    max_side = 1024
    if max(im.size) > max_side:
        im = im.resize((max_side, max_side), Image.BILINEAR)
    arr = np.asarray(im, dtype=np.float32) / 255.0
    h, w = arr.shape[:2]
    # uvs 已经是 OBJ 约定 (v=1 顶部)，转成图像行 (y=0 顶部)
    u_px = np.clip((uvs[:, 0] % 1.0) * (w - 1), 0, w - 1).astype(np.int32)
    v_px = np.clip((1.0 - (uvs[:, 1] % 1.0)) * (h - 1), 0, h - 1).astype(np.int32)
    return arr[v_px, u_px]


def _extract_midline_anchors(pts: np.ndarray) -> dict:
    """在近似对齐到模板朝向（正面 +Z）的点云上提取核心中轴与头宽解剖锚点。"""
    y_max = float(pts[:, 1].min()) if False else float(pts[:, 1].max())
    y_min = float(pts[:, 1].min())
    upper = pts[pts[:, 1] >= y_max - 0.55 * (y_max - y_min)]
    w_x = float(np.percentile(upper[:, 0], 98) - np.percentile(upper[:, 0], 2)) or 1.0
    # 头部高度与宽度标准解剖比例约为 1.38 : 1
    head_h_est = min(y_max - y_min, w_x * 1.40)
    head_top_p = pts[pts[:, 1] >= y_max - 0.03 * head_h_est]
    head_top = np.array([
        float(np.median(head_top_p[:, 0])),
        y_max,
        float(np.median(head_top_p[:, 2])),
    ], dtype=np.float64)

    # 颅宽左右耳前缘锚点（位于眼耳带 y ≈ y_max - 0.50 * head_h_est）
    ear_band = pts[
        (pts[:, 1] >= y_max - 0.62 * head_h_est)
        & (pts[:, 1] <= y_max - 0.36 * head_h_est)
    ]
    if len(ear_band) >= 20:
        ear_l = ear_band[int(np.argmax(ear_band[:, 0]))].copy()
        ear_r = ear_band[int(np.argmin(ear_band[:, 0]))].copy()
    else:
        ear_l = np.array([0.5 * w_x, y_max - 0.5 * head_h_est, 0.0], dtype=np.float64)
        ear_r = np.array([-0.5 * w_x, y_max - 0.5 * head_h_est, 0.0], dtype=np.float64)

    # 前中轴带（|x| < 0.065 * w_x 且处于头前缘）
    cz = float(np.median(pts[pts[:, 1] >= y_max - head_h_est][:, 2]))
    mid = pts[
        (np.abs(pts[:, 0]) <= 0.065 * w_x)
        & (pts[:, 2] >= cz - 0.05 * w_x)
        & (pts[:, 1] >= y_max - 1.15 * head_h_est)
    ]

    # 按高度切分 64 个槽位生成包络剖面 z(y)
    bins = np.linspace(y_max - 1.12 * head_h_est, y_max - 0.05 * head_h_est, 65)
    prof_y, prof_z = [], []
    for k in range(len(bins) - 1):
        sl = mid[(mid[:, 1] >= bins[k]) & (mid[:, 1] < bins[k + 1])]
        if len(sl) > 0:
            prof_y.append(0.5 * (bins[k] + bins[k + 1]))
            prof_z.append(float(np.percentile(sl[:, 2], 95)))
    py = np.array(prof_y, dtype=np.float64)
    pz = np.array(prof_z, dtype=np.float64)
    if len(pz) >= 5:
        pz = np.convolve(np.pad(pz, 1, mode="edge"), [0.25, 0.5, 0.25], mode="valid")

    # 在头顶向下 [0.45*head_h_est, 0.74*head_h_est] 寻找鼻尖（最大前凸）
    nose_mask = (py <= y_max - 0.45 * head_h_est) & (py >= y_max - 0.74 * head_h_est)
    if nose_mask.any():
        ni = int(np.where(nose_mask)[0][np.argmax(pz[nose_mask])])
    else:
        ni = int(np.argmax(pz))
    nose_tip = np.array([0.0, float(py[ni]), float(pz[ni])], dtype=np.float64)

    # 鼻根（鼻梁凹点）：位于鼻尖上方 0.09~0.24 * head_h_est 处局部最小 Z
    br_mask = (py >= nose_tip[1] + 0.09 * head_h_est) & (py <= nose_tip[1] + 0.24 * head_h_est)
    if br_mask.any():
        bi = int(np.where(br_mask)[0][np.argmin(pz[br_mask])])
        nose_bridge = np.array([0.0, float(py[bi]), float(pz[bi])], dtype=np.float64)
    else:
        nose_bridge = nose_tip + np.array([0.0, 0.16 * head_h_est, -0.10 * w_x])

    # 鼻下点（人中上端）：鼻尖下方 0.04~0.12 * head_h_est 内收点
    sub_mask = (py <= nose_tip[1] - 0.035 * head_h_est) & (py >= nose_tip[1] - 0.12 * head_h_est)
    if sub_mask.any():
        si = int(np.where(sub_mask)[0][np.argmin(pz[sub_mask])])
        subnasale = np.array([0.0, float(py[si]), float(pz[si])], dtype=np.float64)
    else:
        subnasale = nose_tip + np.array([0.0, -0.07 * head_h_est, -0.08 * w_x])

    # 下巴底缘：位于鼻下点下方 [0.24*head_h_est, 0.40*head_h_est] 的底前沿拐点（即颏下转折点）
    chin_band = mid[
        (mid[:, 1] <= subnasale[1] - 0.22 * head_h_est)
        & (mid[:, 1] >= subnasale[1] - 0.42 * head_h_est)
    ]
    if len(chin_band) >= 5:
        # 寻找既靠前又尽量靠下的下巴底缘（先筛出局部最下缘附近的靠前点）
        y_chin_bot = float(np.percentile(chin_band[:, 1], 18))
        near_bot = chin_band[chin_band[:, 1] <= y_chin_bot + 0.06 * head_h_est]
        ci = int(np.argmax(near_bot[:, 2]))
        chin_bottom = np.array([0.0, float(near_bot[ci, 1]), float(near_bot[ci, 2])], dtype=np.float64)
    else:
        chin_bottom = nose_tip + np.array([0.0, -0.35 * head_h_est, -0.14 * w_x])

    return {
        "head_top": head_top,
        "nose_tip": nose_tip,
        "nose_bridge": nose_bridge,
        "subnasale": subnasale,
        "chin_bottom": chin_bottom,
        "ear_outer_l": ear_l,
        "ear_outer_r": ear_r,
        "head_h_est": float(head_h_est),
        "head_w_est": float(w_x),
    }


def _open_boundary_vertex_mask(positions: np.ndarray, faces: np.ndarray, tol: float = 2e-4) -> Tuple[np.ndarray, np.ndarray]:
    """基于焊接顶点统计单边开放边界（解决 UV 拆缝造成的伪开放边），返回 (inverse_map, open_vert_mask)。"""
    _, inv = _weld_vertices(positions, tol=tol)
    fw = inv[faces.astype(np.int32)]
    edges = np.concatenate([fw[:, [0, 1]], fw[:, [1, 2]], fw[:, [2, 0]]], axis=0)
    edges_sorted = np.sort(edges, axis=1)
    edge_keys = edges_sorted[:, 0].astype(np.int64) * 10000000 + edges_sorted[:, 1].astype(np.int64)
    _, idx_first, counts = np.unique(edge_keys, return_index=True, return_counts=True)
    open_edges = edges_sorted[idx_first[counts == 1]]
    if len(open_edges) == 0:
        return inv, np.zeros(len(positions), dtype=bool)
    open_w_mask = np.zeros(int(inv.max()) + 1, dtype=bool)
    open_w_mask[open_edges.reshape(-1)] = True
    return inv, open_w_mask[inv]


def _strip_single_sided_brow_flaps(
    positions: np.ndarray,
    faces: np.ndarray,
    normals: Optional[np.ndarray],
    uvs: Optional[np.ndarray],
    tpl_dict: Dict[str, np.ndarray],
) -> Tuple[np.ndarray, np.ndarray, Optional[np.ndarray], Optional[np.ndarray], int]:
    """检测并移除在眉弓区一侧粘连于皮肤表层的开放薄片（防止左右眉骨包裹不对称）。"""
    inv, open_vert_mask = _open_boundary_vertex_mask(positions, faces, tol=2e-4)
    if not open_vert_mask.any():
        return positions, faces, normals, uvs, 0
    fw = inv[faces.astype(np.int32)]

    # 严格限制在正面眉弓窄区（y ∈ [149.8, 154.5], |x| ∈ [0.6, 6.8], z > 7.8），绝不碰耳边、脖子或眼眶下缘
    brow_roi = (
        (positions[:, 1] >= 149.8)
        & (positions[:, 1] <= 154.5)
        & (np.abs(positions[:, 0]) >= 0.6)
        & (np.abs(positions[:, 0]) <= 6.8)
        & (positions[:, 2] >= 7.8)
    )
    seed_verts = np.where(open_vert_mask & brow_roi)[0]
    if len(seed_verts) < 12:
        return positions, faces, normals, uvs, 0

    # 对每个候选顶点对比镜像对称侧主表面 Z 深度，且判断局部高密度毛片特征
    brow_pts = positions[brow_roi]
    # 计算每个点对称侧 (-x, y, z) 邻近表面 Z 值及该局部是否处于高密度区
    protruding = np.zeros(len(positions), dtype=bool)
    brow_indices = np.where(brow_roi)[0]
    for vi in brow_indices:
        p = positions[vi]
        near = brow_pts[(np.abs(brow_pts[:, 0] + p[0]) < 0.65) & (np.abs(brow_pts[:, 1] - p[1]) < 0.65)]
        near_same = brow_pts[(np.abs(brow_pts[:, 0] - p[0]) < 0.65) & (np.abs(brow_pts[:, 1] - p[1]) < 0.65)]
        if len(near) > 0:
            mir_z = float(np.percentile(near[:, 2], 70))
            dz = p[2] - mir_z
            density_ratio = len(near_same) / max(1, len(near))
            # 要么明显前凸 (> 1.2mm)，要么处于密集毛片聚集区 (>=2.4倍点密度) 且不凹于额头
            if dz > 0.12 or (density_ratio >= 2.4 and dz > -0.04):
                protruding[vi] = True

    seeds_prot = np.where(open_vert_mask & brow_roi & protruding)[0]
    if len(seeds_prot) < 8:
        return positions, faces, normals, uvs, 0

    # 从外突开放边顶点出发沿焊接邻接做 BFS（仅在眉弓非对称致密/外突子片内扩展，不误伤光滑额头）
    w_prot = np.zeros(int(inv.max()) + 1, dtype=bool)
    w_prot[inv[protruding]] = True
    adj_w: Dict[int, List[int]] = {}
    for a, b, c in fw:
        for u, v in ((int(a), int(b)), (int(b), int(c)), (int(c), int(a))):
            if w_prot[u] and w_prot[v]:
                adj_w.setdefault(u, []).append(v)
                adj_w.setdefault(v, []).append(u)

    vis_w = set(int(inv[s]) for s in seeds_prot)
    queue = list(vis_w)
    while queue:
        cur = queue.pop()
        for nb in adj_w.get(cur, ()):
            if nb not in vis_w:
                vis_w.add(nb)
                queue.append(nb)

    if len(vis_w) < 10:
        return positions, faces, normals, uvs, 0

    flap_vert_mask = np.isin(inv, list(vis_w))
    drop_faces = np.any(flap_vert_mask[faces], axis=1) & np.all(brow_roi[faces], axis=1)
    n_drop = int(drop_faces.sum())
    if n_drop == 0 or n_drop > len(faces) * 0.16:
        return positions, faces, normals, uvs, 0

    kept_f = faces[~drop_faces]
    used_v, inv_out = np.unique(kept_f.reshape(-1), return_inverse=True)
    return (
        positions[used_v],
        inv_out.reshape(-1, 3).astype(np.int32),
        normals[used_v] if normals is not None else None,
        uvs[used_v] if uvs is not None else None,
        n_drop,
    )


def _patch_brow_hole_from_mirror(
    positions: np.ndarray,
    faces: np.ndarray,
    normals: Optional[np.ndarray],
    uvs: Optional[np.ndarray],
) -> Tuple[np.ndarray, np.ndarray, Optional[np.ndarray], Optional[np.ndarray], int]:
    """检测单侧眉弓剥片留下的开放破洞，并将对侧完好眉弓曲面镜像补平（仅用于包裹拓扑，防洞边拉伸）。"""
    _, open_vert_mask = _open_boundary_vertex_mask(positions, faces, tol=2e-4)
    if not open_vert_mask.any():
        return positions, faces, normals, uvs, 0

    brow_roi = (
        (positions[:, 1] >= 148.5)
        & (positions[:, 1] <= 156.2)
        & (positions[:, 2] >= 7.0)
        & (np.abs(positions[:, 0]) >= 0.1)
        & (np.abs(positions[:, 0]) <= 6.8)
    )
    n_neg = int((open_vert_mask & brow_roi & (positions[:, 0] < 0)).sum())
    n_pos = int((open_vert_mask & brow_roi & (positions[:, 0] > 0)).sum())
    if max(n_neg, n_pos) < 40 or max(n_neg, n_pos) < 1.5 * max(1, min(n_neg, n_pos)):
        return positions, faces, normals, uvs, 0

    hole_sign = 1.0 if n_pos >= n_neg else -1.0
    good_sign = -hole_sign

    # 提取完好侧眉弓光滑曲面三角面片
    p0, p1, p2 = positions[faces[:, 0]], positions[faces[:, 1]], positions[faces[:, 2]]
    good_tri_mask = (
        (p0[:, 0] * good_sign >= -0.25)
        & (p1[:, 0] * good_sign >= -0.25)
        & (p2[:, 0] * good_sign >= -0.25)
        & (p0[:, 1] >= 148.6)
        & (p1[:, 1] >= 148.6)
        & (p2[:, 1] >= 148.6)
        & (p0[:, 1] <= 156.8)
        & (p1[:, 1] <= 156.8)
        & (p2[:, 1] <= 156.8)
        & (p0[:, 2] >= 7.2)
        & (p1[:, 2] >= 7.2)
        & (p2[:, 2] >= 7.2)
    )
    if not good_tri_mask.any():
        return positions, faces, normals, uvs, 0

    # 计算双侧额头上方锚带 Z 深度差，实现亚毫米顺滑对齐
    band = (
        (positions[:, 1] >= 154.6)
        & (positions[:, 1] <= 156.5)
        & (np.abs(positions[:, 0]) >= 0.8)
        & (np.abs(positions[:, 0]) <= 5.5)
        & (positions[:, 2] >= 7.5)
    )
    b_good = band & (positions[:, 0] * good_sign > 0)
    b_hole = band & (positions[:, 0] * hole_sign > 0)
    dz_align = 0.0
    if b_good.any() and b_hole.any():
        dz_align = float(np.clip(np.median(positions[b_hole, 2]) - np.median(positions[b_good, 2]), -0.4, 0.4))

    # 清理破洞侧原零散碎片与紧邻洞口残刺面，防止拓扑吸扯残留折角
    in_hole_box = (
        (p0[:, 0] * hole_sign >= 0.25) & (p0[:, 0] * hole_sign <= 6.2)
        & (p1[:, 0] * hole_sign >= 0.25) & (p1[:, 0] * hole_sign <= 6.2)
        & (p2[:, 0] * hole_sign >= 0.25) & (p2[:, 0] * hole_sign <= 6.2)
        & (p0[:, 1] >= 149.2) & (p0[:, 1] <= 155.6)
        & (p1[:, 1] >= 149.2) & (p1[:, 1] <= 155.6)
        & (p2[:, 1] >= 149.2) & (p2[:, 1] <= 155.6)
        & (p0[:, 2] >= 7.4) & (p1[:, 2] >= 7.4) & (p2[:, 2] >= 7.4)
    )
    tri_c = (p0 + p1 + p2) / 3.0
    open_tri = np.any(open_vert_mask[faces], axis=1)
    hole_spur = (
        open_tri
        & (tri_c[:, 0] * hole_sign >= 0.10)
        & (tri_c[:, 0] * hole_sign <= 6.3)
        & (tri_c[:, 1] >= 148.8)
        & (tri_c[:, 1] <= 155.8)
        & (tri_c[:, 2] >= 7.1)
    )
    kept_faces = faces[~(in_hole_box | hole_spur)]

    # 构造镜像面片并按已有保留网格做 < 0.05 cm 去重过滤（避免边缘双层重面）
    good_faces = faces[good_tri_mask]
    g_verts, g_inv = np.unique(good_faces.reshape(-1), return_inverse=True)
    mir_pos = positions[g_verts].copy()
    mir_pos[:, 0] = -mir_pos[:, 0]
    mir_pos[:, 2] += dz_align
    mir_nrm = normals[g_verts].copy() if normals is not None else None
    if mir_nrm is not None:
        mir_nrm[:, 0] = -mir_nrm[:, 0]
    mir_uv = uvs[g_verts].copy() if uvs is not None else None
    mir_tris_local = g_inv.reshape(-1, 3)[:, ::-1].astype(np.int32)  # 反转绕序维持朝外法线

    mir_centers = mir_pos[mir_tris_local].mean(axis=1)
    exist_used = np.unique(kept_faces.reshape(-1))
    exist_pts = positions[exist_used]
    roi_exist = exist_pts[
        (exist_pts[:, 0] * hole_sign >= -0.6)
        & (exist_pts[:, 0] * hole_sign <= 7.2)
        & (exist_pts[:, 1] >= 147.8)
        & (exist_pts[:, 1] <= 157.6)
        & (exist_pts[:, 2] >= 6.5)
    ]
    if len(roi_exist) > 0:
        d_sq = np.sum((mir_centers[:, None, :] - roi_exist[None, :, :]) ** 2, axis=-1)
        min_dist = np.sqrt(d_sq.min(axis=1))
        keep_mir = min_dist >= 0.05
        mir_tris_local = mir_tris_local[keep_mir]

    n_added = int(len(mir_tris_local))
    if n_added == 0:
        return positions, faces, normals, uvs, 0

    m_used, m_inv = np.unique(mir_tris_local.reshape(-1), return_inverse=True)
    base_idx = len(positions)
    out_pos = np.concatenate([positions, mir_pos[m_used]], axis=0)
    out_faces = np.concatenate([kept_faces, m_inv.reshape(-1, 3).astype(np.int32) + base_idx], axis=0)
    out_nrm = np.concatenate([normals, mir_nrm[m_used]], axis=0) if (normals is not None and mir_nrm is not None) else normals
    out_uvs = np.concatenate([uvs, mir_uv[m_used]], axis=0) if (uvs is not None and mir_uv is not None) else uvs

    # 紧凑重索引消除孤立顶点
    final_v, final_inv = np.unique(out_faces.reshape(-1), return_inverse=True)
    return (
        out_pos[final_v],
        final_inv.reshape(-1, 3).astype(np.int32),
        out_nrm[final_v] if out_nrm is not None else None,
        out_uvs[final_v] if out_uvs is not None else None,
        n_added,
    )


def _snap_to_local_surface(
    anchor: np.ndarray,
    pts: np.ndarray,
    radius: float,
    prefer_front: bool = True,
    min_z: Optional[float] = None,
) -> np.ndarray:
    """在局部球域内找到最贴合目标表面的点（支持最小 Z 深度保护，防止吸入口腔/鼻腔内壁）。"""
    pool = pts[pts[:, 2] >= min_z] if (min_z is not None and (pts[:, 2] >= min_z).any()) else pts
    d2 = np.sum((pool - anchor[None, :]) ** 2, axis=1)
    mask = d2 <= (radius * radius)
    if not mask.any():
        idx = int(np.argmin(d2))
        return pool[idx].copy()
    sub = pool[mask]
    sub_d2 = d2[mask]
    if prefer_front:
        score = sub_d2 - 0.14 * radius * np.maximum(0.0, sub[:, 2] - anchor[2])
        return sub[int(np.argmin(score))].copy()
    return sub[int(np.argmin(sub_d2))].copy()


def _detect_eye_centers_from_mesh_and_color(
    pts: np.ndarray,
    vcols: Optional[np.ndarray],
    tpl_dict: Dict[str, np.ndarray],
) -> Tuple[np.ndarray, np.ndarray, float]:
    """当无独立眼球时，融合 3D 眼窝凹陷与 BaseColor 暗度特征定位双眼中心。"""
    centers = []
    for side in ("r", "l"):
        sign = -1.0 if side == "r" else 1.0
        tpl_in = tpl_dict[f"eye_inner_{side}"]
        tpl_out = tpl_dict[f"eye_outer_{side}"]
        guess = 0.5 * (tpl_in + tpl_out)
        roi = (
            (pts[:, 0] * sign >= 1.3)
            & (pts[:, 0] * sign <= 4.9)
            & (pts[:, 1] >= guess[1] - 2.0)
            & (pts[:, 1] <= guess[1] + 2.0)
            & (pts[:, 2] >= guess[2] - 2.5)
        )
        sub = pts[roi]
        if len(sub) < 20:
            centers.append(np.array([sign * 3.1, 149.3, 8.2], dtype=np.float64))
            continue

        weights = np.exp(-((sub[:, 0] - guess[0]) ** 2 + (sub[:, 1] - guess[1]) ** 2) / (1.8 ** 2))
        if vcols is not None:
            sc = vcols[roi]
            luma = 0.299 * sc[:, 0] + 0.587 * sc[:, 1] + 0.114 * sc[:, 2]
            dark_w = np.clip((np.percentile(luma, 75) - luma) * 3.5, 0.05, 1.5)
            weights = weights * dark_w
        w_sum = float(weights.sum()) or 1.0
        cx = float(np.sum(sub[:, 0] * weights) / w_sum)
        cy = float(np.sum(sub[:, 1] * weights) / w_sum)
        cz = float(np.percentile(sub[:, 2], 70)) - 1.1
        centers.append(np.array([cx, cy, cz], dtype=np.float64))

    return centers[0], centers[1], 1.38


def _outer_midline_profile(pts: np.ndarray, y_lo: float, y_hi: float, bins: int = 48) -> Tuple[np.ndarray, np.ndarray]:
    """沿面部正中提取外表面包络曲线 z(y)，自动过滤张口口腔内壁。"""
    mid = pts[(np.abs(pts[:, 0]) <= 0.65) & (pts[:, 1] >= y_lo) & (pts[:, 1] <= y_hi) & (pts[:, 2] >= 7.8)]
    if len(mid) < 10:
        return np.array([]), np.array([])
    edges = np.linspace(y_lo, y_hi, bins + 1)
    ys, zs = [], []
    for k in range(bins):
        sl = mid[(mid[:, 1] >= edges[k]) & (mid[:, 1] < edges[k + 1])]
        if len(sl) > 0:
            # 取每片前缘第 92 分位，自然免疫口腔内部深腔点（深腔 z 在后方 5~7cm）
            ys.append(0.5 * (edges[k] + edges[k + 1]))
            zs.append(float(np.percentile(sl[:, 2], 92)))
    return np.array(ys, dtype=np.float64), np.array(zs, dtype=np.float64)


def _detect_45_landmarks_aligned(
    pts: np.ndarray,
    vcols: Optional[np.ndarray],
    eye_centers_aligned: Optional[List[Tuple[np.ndarray, float]]],
    tpl_dict: Dict[str, np.ndarray],
    custom_landmarks: Optional[Dict[str, Sequence[float]]] = None,
) -> Tuple[List[Tuple[str, Tuple[float, float, float]]], np.ndarray, np.ndarray, float]:
    """在已经粗配准到 MetaHuman 厘米空间的目标表面上提取全部 45 个高精度地标。"""
    if eye_centers_aligned and len(eye_centers_aligned) == 2:
        e_sorted = sorted(eye_centers_aligned, key=lambda x: x[0][0])
        er_al = np.asarray(e_sorted[0][0], dtype=np.float64)
        el_al = np.asarray(e_sorted[1][0], dtype=np.float64)
        eye_r = float(0.5 * (e_sorted[0][1] + e_sorted[1][1]))
        eye_r = max(1.05, min(1.85, eye_r))
    else:
        er_al, el_al, eye_r = _detect_eye_centers_from_mesh_and_color(pts, vcols, tpl_dict)

    # 在前脸外表面提取中轴剖面（过滤 z < 8.5 的口腔内部深腔）
    py, pz = _outer_midline_profile(pts, 136.5, 152.0, bins=56)
    outer_pts = pts[pts[:, 2] >= 8.2]
    if len(outer_pts) < 100:
        outer_pts = pts

    # 1. 鼻尖：在 y ∈ [143.8, 149.2] 寻找前表面最凸点
    n_mask = (py >= 143.8) & (py <= 149.2)
    if n_mask.any():
        ni = int(np.where(n_mask)[0][np.argmax(pz[n_mask])])
        nose_tip_p = _snap_to_local_surface(np.array([0.0, py[ni], pz[ni]]), outer_pts, radius=0.9, min_z=10.2)
    else:
        nose_tip_p = _snap_to_local_surface(tpl_dict["nose_tip"], outer_pts, radius=1.5, min_z=10.2)

    # 2. 鼻根（鼻梁凹陷点）：在鼻尖上方 [2.0, 4.4] cm 外表面局部最凹点
    br_mask = (py >= nose_tip_p[1] + 2.0) & (py <= nose_tip_p[1] + 4.4)
    if br_mask.any():
        bi = int(np.where(br_mask)[0][np.argmin(pz[br_mask])])
        nose_bridge_p = _snap_to_local_surface(np.array([0.0, py[bi], pz[bi]]), outer_pts, radius=0.9, min_z=9.2)
    else:
        nose_bridge_p = _snap_to_local_surface(tpl_dict["nose_bridge"], outer_pts, radius=1.3, min_z=9.2)
    nose_mid_p = _snap_to_local_surface(0.5 * (nose_bridge_p + nose_tip_p), outer_pts, radius=1.0, min_z=9.8)

    # 3. 鼻下点（人中上端）：外包络在鼻尖下方 [0.9, 2.2] cm 的局部内收点（min_z=9.6 绝不陷入口腔）
    sub_mask = (py <= nose_tip_p[1] - 0.9) & (py >= nose_tip_p[1] - 2.2)
    if sub_mask.any():
        si = int(np.where(sub_mask)[0][np.argmin(pz[sub_mask])])
        subnasale_p = _snap_to_local_surface(np.array([0.0, py[si], pz[si]]), outer_pts, radius=0.9, min_z=9.6)
    else:
        subnasale_p = _snap_to_local_surface(tpl_dict["subnasale"], outer_pts, radius=1.2, min_z=9.6)

    # 4. 鼻翼两侧
    nostril_y = 0.35 * nose_tip_p[1] + 0.65 * subnasale_p[1]
    nostril_r_p = _snap_to_local_surface(np.array([-1.48, nostril_y, subnasale_p[2] + 0.05]), outer_pts, radius=1.0, min_z=9.5)
    nostril_l_p = _snap_to_local_surface(np.array([1.48, nostril_y, subnasale_p[2] + 0.05]), outer_pts, radius=1.0, min_z=9.5)

    # 5. 上下唇峰：结合红唇区域（若有贴图）或外表面鼻下点下方 [0.9, 3.6] cm 的两峰
    lip_mask = (py <= subnasale_p[1] - 0.7) & (py >= subnasale_p[1] - 3.8)
    if lip_mask.any():
        ly = py[lip_mask]
        lz = pz[lip_mask]
        mid_y_lip = 0.5 * (ly.min() + ly.max())
        up_m = ly >= mid_y_lip
        lo_m = ly < mid_y_lip
        up_y = float(ly[up_m][np.argmax(lz[up_m])]) if up_m.any() else float(subnasale_p[1] - 1.2)
        lo_y = float(ly[lo_m][np.argmax(lz[lo_m])]) if lo_m.any() else float(subnasale_p[1] - 2.8)
        lip_upper_p = _snap_to_local_surface(np.array([0.0, up_y, float(lz.max())]), outer_pts, radius=0.9, min_z=9.6)
        lip_lower_p = _snap_to_local_surface(np.array([0.0, lo_y, float(lz.max())]), outer_pts, radius=0.9, min_z=9.4)
    else:
        lip_upper_p = _snap_to_local_surface(tpl_dict["lip_upper_m"], outer_pts, radius=1.2, min_z=9.6)
        lip_lower_p = _snap_to_local_surface(tpl_dict["lip_lower_m"], outer_pts, radius=1.2, min_z=9.4)

    lip_mid_y = 0.5 * (lip_upper_p[1] + lip_lower_p[1])
    lip_mid_z = 0.5 * (lip_upper_p[2] + lip_lower_p[2])
    mouth_corner_r_p = _snap_to_local_surface(np.array([-2.32, lip_mid_y, lip_mid_z - 1.25]), outer_pts, radius=1.0, min_z=8.4)
    mouth_corner_l_p = _snap_to_local_surface(np.array([2.32, lip_mid_y, lip_mid_z - 1.25]), outer_pts, radius=1.0, min_z=8.4)
    lip_up_mid_r_p = _snap_to_local_surface(0.5 * (lip_upper_p + mouth_corner_r_p) + np.array([0.0, 0.12, 0.18]), outer_pts, radius=0.9, min_z=9.0)
    lip_up_mid_l_p = _snap_to_local_surface(0.5 * (lip_upper_p + mouth_corner_l_p) + np.array([0.0, 0.12, 0.18]), outer_pts, radius=0.9, min_z=9.0)
    lip_lo_mid_r_p = _snap_to_local_surface(0.5 * (lip_lower_p + mouth_corner_r_p) + np.array([0.0, -0.08, 0.18]), outer_pts, radius=0.9, min_z=8.9)
    lip_lo_mid_l_p = _snap_to_local_surface(0.5 * (lip_lower_p + mouth_corner_l_p) + np.array([0.0, -0.08, 0.18]), outer_pts, radius=0.9, min_z=8.9)

    # 6. 颏唇沟与下巴底沿
    mento_m = (py <= lip_lower_p[1] - 0.6) & (py >= lip_lower_p[1] - 2.0)
    if mento_m.any():
        mi = int(np.where(mento_m)[0][np.argmin(pz[mento_m])])
        mentolabial_p = _snap_to_local_surface(np.array([0.0, py[mi], pz[mi]]), outer_pts, radius=1.0, min_z=8.8)
    else:
        mentolabial_p = _snap_to_local_surface(tpl_dict["mentolabial"], outer_pts, radius=1.3, min_z=8.8)

    chin_m = (py <= mentolabial_p[1] - 0.8) & (py >= mentolabial_p[1] - 2.8)
    if chin_m.any():
        cy_arr = py[chin_m]
        cz_arr = pz[chin_m]
        # 下巴前下沿取靠前且偏下的折点
        score_ch = cz_arr - 0.35 * (cy_arr - cy_arr.min())
        ci = int(np.argmax(score_ch))
        chin_bottom_p = _snap_to_local_surface(np.array([0.0, cy_arr[ci], cz_arr[ci]]), outer_pts, radius=1.1, min_z=8.2)
    else:
        chin_bottom_p = _snap_to_local_surface(tpl_dict["chin_bottom"], outer_pts, radius=1.5, min_z=8.2)

    detected: Dict[str, np.ndarray] = {
        "nose_bridge": nose_bridge_p,
        "nose_mid": nose_mid_p,
        "nose_tip": nose_tip_p,
        "subnasale": subnasale_p,
        "nostril_r": nostril_r_p,
        "nostril_l": nostril_l_p,
        "lip_upper_m": lip_upper_p,
        "lip_lower_m": lip_lower_p,
        "lip_up_mid_r": lip_up_mid_r_p,
        "lip_up_mid_l": lip_up_mid_l_p,
        "lip_lo_mid_r": lip_lo_mid_r_p,
        "lip_lo_mid_l": lip_lo_mid_l_p,
        "mouth_corner_r": mouth_corner_r_p,
        "mouth_corner_l": mouth_corner_l_p,
        "mentolabial": mentolabial_p,
        "chin_bottom": chin_bottom_p,
    }

    # 7. 眼部 16 点
    shift_r = er_al - np.array([-3.10, 149.32, 8.21])
    shift_l = el_al - np.array([3.10, 149.32, 8.21])
    eye_labels = [
        "eye_inner", "eye_outer", "eye_up1", "eye_lo1",
        "eye_up2", "eye_lo2", "eye_up3", "eye_lo3",
    ]
    for side, shift, ec in (("r", shift_r, er_al), ("l", shift_l, el_al)):
        for lbl in eye_labels:
            key = f"{lbl}_{side}"
            guess = tpl_dict[key] + shift
            min_eye_z = ec[2] + 0.45 * eye_r
            detected[key] = _snap_to_local_surface(guess, pts, radius=1.15, prefer_front=True, min_z=min_eye_z)

    # 8. 眉弓 6 点
    for side, shift in (("r", shift_r), ("l", shift_l)):
        for part in ("brow_inner", "brow_mid", "brow_outer"):
            key = f"{part}_{side}"
            guess = tpl_dict[key] + np.array([shift[0] * 0.7, shift[1] * 0.8, 0.0])
            detected[key] = _snap_to_local_surface(guess, outer_pts, radius=1.5, prefer_front=True, min_z=8.0)

    # 9. 头顶与双耳 7 点（头顶从模板头顶附近 Z 搜索，避免歪斜滑移）
    detected["head_top"] = _snap_to_local_surface(
        np.array([0.0, float(pts[:, 1].max()), tpl_dict["head_top"][2]]),
        pts[pts[:, 1] >= float(pts[:, 1].max()) - 1.2],
        radius=1.6,
        prefer_front=False,
    )

    for key in ("ear_top_l", "ear_outer_l", "ear_lobule_l", "ear_top_r", "ear_outer_r", "ear_lobule_r"):
        detected[key] = _snap_to_local_surface(tpl_dict[key], pts, radius=2.4, prefer_front=False)

    # 最后对所有非头顶/耳地标加偏移安全保护（距模板不超 2.5cm），并融合用户自定义微调坐标
    for name, tp in TEMPLATE_LANDMARKS_45:
        if np.linalg.norm(detected[name] - np.array(tp)) > 2.6:
            detected[name] = _snap_to_local_surface(np.array(tp, dtype=np.float64), outer_pts, radius=1.8, min_z=None)

    if custom_landmarks:
        for k, v in custom_landmarks.items():
            if k in detected and len(v) == 3:
                detected[k] = _snap_to_local_surface(np.asarray(v, dtype=np.float64), pts, radius=1.5)

    ordered = [(name, (float(detected[name][0]), float(detected[name][1]), float(detected[name][2]))) for name, _ in TEMPLATE_LANDMARKS_45]
    return ordered, er_al, el_al, float(eye_r)


def prepare_target_and_landmarks(
    input_path: str,
    work_dir: str,
    yaw_deg: Optional[float] = None,
    separate_eyes_protect: bool = True,
    smooth_brows: float = 0.35,
    custom_landmarks: Optional[Dict[str, Sequence[float]]] = None,
    houdini_load_mesh_fn=None,
) -> dict:
    """加载输入头模 -> 连通块与眼球/眉片清洗 -> 刚性配准至 MetaHuman 厘米空间 -> 提取 45 地标并写出对齐 OBJ。"""
    os.makedirs(work_dir, exist_ok=True)
    ext = os.path.splitext(input_path)[1].lower()

    if ext == ".glb":
        raw = extract_glb(input_path, work_dir)
    elif houdini_load_mesh_fn is not None:
        raw = houdini_load_mesh_fn(input_path, work_dir)
    else:
        raise ValueError(f"不支持的模型格式：{ext}（请传入 .glb / .obj / .fbx）。")

    seg = clean_and_segment_mesh(
        raw["positions"],
        raw["faces"],
        normals=raw["normals"],
        uvs=raw["uvs"],
        separate_eyes_protect=separate_eyes_protect,
    )

    pos = seg["positions"].astype(np.float64)
    nrm = seg["normals"].astype(np.float64) if seg["normals"] is not None else None
    uvs = seg["uvs"]
    faces = seg["faces"]
    eye_raw = seg["eye_centers_raw"]

    # 步骤 A：识别或应用正面朝向角 yaw_deg（绕 Y 轴转向 +Z）
    used_yaw = detect_best_yaw_deg(pos, eye_raw, explicit_yaw_deg=yaw_deg)
    rot_yaw = _rot_y_matrix(used_yaw)
    pos_y = pos @ rot_yaw.T
    nrm_y = (nrm @ rot_yaw.T) if nrm is not None else None
    eye_y = [(c @ rot_yaw.T, r) for c, r in eye_raw]

    # 步骤 B：若含较长胸像底座，自动裁剪颈根以下部分（仅对对齐分析与包裹目标，贴图采样也保持足够覆盖）
    cutoff_y = _estimate_head_neck_cutoff(pos_y)
    if cutoff_y is not None:
        keep_f = np.any(pos_y[faces][:, :, 1] >= cutoff_y, axis=1)
        if int(keep_f.sum()) > 500:
            kf = faces[keep_f]
            uv_idx, inv = np.unique(kf.reshape(-1), return_inverse=True)
            pos_y = pos_y[uv_idx]
            if nrm_y is not None:
                nrm_y = nrm_y[uv_idx]
            if uvs is not None:
                uvs = uvs[uv_idx]
            faces = inv.reshape(-1, 3).astype(np.int32)
            seg["stats"]["detachedSummary"].append("已自动识别并裁剪头模颈底以下底座")

    # 步骤 C：基于中轴解剖指纹（+ 独立眼球）求取向模板空间的最优相似变换
    tpl_dict = _template_landmark_dict()
    mid_anchors = _extract_midline_anchors(pos_y)

    src_anchor_list = [
        mid_anchors["head_top"],
        mid_anchors["nose_bridge"],
        mid_anchors["nose_tip"],
        mid_anchors["subnasale"],
        mid_anchors["chin_bottom"],
        mid_anchors["ear_outer_l"],
        mid_anchors["ear_outer_r"],
    ]
    dst_anchor_list = [
        tpl_dict["head_top"],
        tpl_dict["nose_bridge"],
        tpl_dict["nose_tip"],
        tpl_dict["subnasale"],
        tpl_dict["chin_bottom"],
        tpl_dict["ear_outer_l"],
        tpl_dict["ear_outer_r"],
    ]

    if len(eye_y) == 2:
        ey_sorted = sorted(eye_y, key=lambda x: x[0][0])
        er_y = ey_sorted[0][0]
        el_y = ey_sorted[1][0]
        src_anchor_list.extend([er_y, el_y])
        dst_anchor_list.extend([
            np.array([-3.10, 149.32, 8.21], dtype=np.float64),
            np.array([3.10, 149.32, 8.21], dtype=np.float64),
        ])

    scale, rot_umeyama, trans = _fit_umeyama_similarity(
        np.array(src_anchor_list, dtype=np.float64),
        np.array(dst_anchor_list, dtype=np.float64),
        allow_rotation=True,
    )

    pos_aligned = (pos_y @ rot_umeyama.T) * scale + trans[None, :]
    nrm_aligned = (nrm_y @ rot_umeyama.T) if nrm_y is not None else None
    if nrm_aligned is not None:
        nl = np.maximum(np.linalg.norm(nrm_aligned, axis=1, keepdims=True), 1e-12)
        nrm_aligned = nrm_aligned / nl

    eye_aligned = [((c @ rot_umeyama.T) * scale + trans, float(r * scale)) for c, r in eye_y]

    # 步骤 D：针对包裹网格，清洗单侧粘连开放眉/睫薄片，并将对侧完好眉弓镜像补平破洞
    pos_wrap, faces_wrap, nrm_wrap, uvs_wrap, dropped_brow = _strip_single_sided_brow_flaps(
        pos_aligned, faces, nrm_aligned, uvs, tpl_dict
    )
    if dropped_brow > 0:
        seg["stats"]["detachedSummary"].append(f"已清洗眉弓区 {dropped_brow} 个单侧外悬开放眉片面")

    pos_wrap, faces_wrap, nrm_wrap, uvs_wrap, patched_brow = _patch_brow_hole_from_mirror(
        pos_wrap, faces_wrap, nrm_wrap, uvs_wrap
    )
    if patched_brow > 0:
        seg["stats"]["detachedSummary"].append(f"已镜像补平单侧眉弓破洞 {patched_brow} 个三角面（消除洞边拉伸）")

    wrap_src_obj = os.path.join(work_dir, "target_aligned_for_wrap.obj")
    write_obj_mesh(wrap_src_obj, pos_wrap.astype(np.float32), faces_wrap, uvs=uvs_wrap, normals=nrm_wrap.astype(np.float32) if nrm_wrap is not None else None)

    # 步骤 E：提取顶点贴图颜色并求取全套 45 地标
    vcols = _sample_uv_colors(uvs_wrap, raw["textures"].get("base_color"))
    landmarks_45, er_al, el_al, eye_r = _detect_45_landmarks_aligned(
        pos_wrap, vcols, eye_aligned, tpl_dict, custom_landmarks=custom_landmarks
    )

    # 动态计算颈部安全保护高度与目标口腔内部裁剪盒
    target_min_y = float(pos_wrap[:, 1].min())
    neck_guard_y = max(127.8, min(133.5, target_min_y + 1.8))

    lm_map = {k: v for k, v in landmarks_45}
    mouth_cut_box = {
        "x_half": max(2.2, abs(lm_map["mouth_corner_l"][0] - lm_map["mouth_corner_r"][0]) * 0.55),
        "y_min": min(lm_map["lip_lower_m"][1], lm_map["mouth_corner_l"][1]) - 0.35,
        "y_max": max(lm_map["lip_upper_m"][1], lm_map["mouth_corner_l"][1]) + 0.35,
        "z_max": min(lm_map["lip_upper_m"][2], lm_map["lip_lower_m"][2]) - 1.15,
        "z_min": min(lm_map["mouth_corner_l"][2], lm_map["mouth_corner_r"][2]) - 4.5,
    }

    # 步骤 F：写出高保真贴图烘焙源网格（剔除口腔深腔黑壁及眉弓区背面翻面/侧切毛片，消除下巴黑点与眉毛撕裂缝）
    tri_p0 = pos_aligned[faces[:, 0]]
    tri_p1 = pos_aligned[faces[:, 1]]
    tri_p2 = pos_aligned[faces[:, 2]]
    tri_n = np.cross(tri_p1 - tri_p0, tri_p2 - tri_p0)
    tri_len = np.maximum(np.linalg.norm(tri_n, axis=1, keepdims=True), 1e-9)
    tri_n_unit = tri_n / tri_len
    tri_c = (tri_p0 + tri_p1 + tri_p2) / 3.0

    in_brow_band = (tri_c[:, 1] >= 149.6) & (tri_c[:, 1] <= 154.6) & (np.abs(tri_c[:, 0]) <= 7.0) & (tri_c[:, 2] >= 7.5)
    backface_brow = in_brow_band & (tri_n_unit[:, 2] < 0.25)
    in_mouth_cav = (
        (np.abs(tri_c[:, 0]) < mouth_cut_box["x_half"])
        & (tri_c[:, 1] > mouth_cut_box["y_min"])
        & (tri_c[:, 1] < mouth_cut_box["y_max"])
        & (tri_c[:, 2] > mouth_cut_box["z_min"])
        & (tri_c[:, 2] < mouth_cut_box["z_max"])
    )
    drop_bake = backface_brow | in_mouth_cav
    bake_src_obj = os.path.join(work_dir, "target_aligned_for_bake.obj")
    if drop_bake.any():
        f_bc = faces[~drop_bake]
        uv_bc_idx, inv_bc = np.unique(f_bc.reshape(-1), return_inverse=True)
        write_obj_mesh(
            bake_src_obj,
            pos_aligned[uv_bc_idx].astype(np.float32),
            inv_bc.reshape(-1, 3).astype(np.int32),
            uvs=uvs[uv_bc_idx] if uvs is not None else None,
            normals=nrm_aligned[uv_bc_idx].astype(np.float32) if nrm_aligned is not None else None,
        )
    else:
        write_obj_mesh(bake_src_obj, pos_aligned.astype(np.float32), faces, uvs=uvs, normals=nrm_aligned.astype(np.float32) if nrm_aligned is not None else None)

    return {
        "wrap_obj": wrap_src_obj,
        "bake_obj": bake_src_obj,
        "textures": raw["textures"],
        "factors": raw["factors"],
        "yaw_deg_used": used_yaw,
        "scale_to_cm": float(scale),
        "landmarks_45": landmarks_45,
        "er_al": [float(x) for x in er_al],
        "el_al": [float(x) for x in el_al],
        "eye_r": float(eye_r),
        "neck_guard_y": float(neck_guard_y),
        "mouth_cut_box": mouth_cut_box,
        "solid_eyes_mode": not seg["stats"]["separateEyesDetected"],
        "smooth_brows": float(smooth_brows),
        "stats": seg["stats"],
    }
