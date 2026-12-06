"""MetaHuman 官方模板拓扑常量、严格顶点序 OBJ 写出与结构解析工具。"""

from __future__ import annotations

import glob
import os
from typing import Dict, List, Optional, Sequence, Tuple
import numpy as np

EXPECTED_POINT_COUNT = 24049
EXPECTED_PRIM_COUNT = 24002
EXPECTED_VERTEX_COUNT = 96008

DEFAULT_TEMPLATE_PATHS = [
    "/Applications/UE5/UE_5.9/Engine/Plugins/MetaHuman/MetaHumanAnimator/Content/MeshFitting/Template/mean.obj",
]

# 模板默认左右眼窝与颈部防护基准（厘米单位，Y 向上，正面朝 +Z）
TEMPLATE_EYE_CENTER_R = (-3.099291, 149.323531, 8.205218)
TEMPLATE_EYE_CENTER_L = (3.097485, 149.319318, 8.212397)
TEMPLATE_EYE_RADIUS = 1.375273
TEMPLATE_NECK_GUARD_Y = 128.2078

# 精确眼窝内袋顶点 ID -> 拓扑跳数（hop 1..9），用于刚性保护与眼睑贴图修补
EYE_POCKET_HOP: Dict[int, int] = {
    833: 2, 834: 2, 835: 2, 836: 2, 904: 2, 906: 2, 907: 2, 910: 2, 913: 2,
    918: 2, 919: 2, 920: 2, 921: 2, 922: 2, 932: 2, 933: 2, 934: 2, 937: 2,
    939: 2, 951: 2, 952: 2, 955: 2, 991: 2, 992: 2, 994: 2, 995: 2, 1006: 2,
    1007: 2, 1017: 2, 1018: 4, 1019: 4, 1020: 2, 1425: 4, 1426: 4, 1427: 4,
    1428: 4, 1429: 4, 1430: 4, 1431: 4, 1432: 4, 1433: 6, 1434: 6, 1435: 4,
    1504: 4, 1505: 6, 1567: 6, 1568: 6, 1569: 8, 1570: 8, 1571: 8, 1572: 6,
    1636: 4, 1637: 6, 1638: 4, 1639: 4, 1640: 4, 1641: 4, 1642: 4, 1643: 4,
    1644: 6, 1645: 4, 1646: 4, 1647: 4, 1648: 6, 1649: 6, 1650: 6, 1651: 6,
    3904: 2, 3905: 2, 3906: 2, 3907: 2, 3975: 2, 3977: 2, 3978: 2, 3981: 2,
    3984: 2, 3989: 2, 3990: 2, 3991: 2, 3992: 2, 3993: 2, 4003: 2, 4004: 2,
    4005: 2, 4008: 2, 4010: 2, 4022: 2, 4023: 2, 4026: 2, 4062: 2, 4063: 2,
    4065: 2, 4066: 2, 4077: 2, 4078: 2, 4088: 2, 4089: 4, 4090: 4, 4091: 2,
    4496: 4, 4497: 4, 4498: 4, 4499: 4, 4500: 4, 4501: 4, 4502: 4, 4503: 4,
    4504: 6, 4505: 6, 4506: 4, 4575: 4, 4576: 6, 4638: 6, 4639: 6, 4640: 8,
    4641: 8, 4642: 8, 4643: 6, 4707: 4, 4708: 6, 4709: 4, 4710: 4, 4711: 4,
    4712: 4, 4713: 4, 4714: 4, 4715: 6, 4716: 4, 4717: 4, 4718: 4, 4719: 6,
    4720: 6, 4721: 6, 4722: 6, 7590: 2, 7591: 1, 7592: 1, 7593: 2, 7594: 1,
    7596: 1, 7695: 1, 7697: 1, 7698: 2, 7699: 1, 7701: 1, 7702: 2, 7706: 1,
    7708: 2, 7714: 2, 7715: 1, 7716: 1, 7717: 1, 7718: 2, 7719: 1, 7720: 1,
    7721: 2, 7738: 2, 7739: 1, 7740: 1, 7741: 1, 7743: 2, 7746: 2, 7747: 1,
    7749: 1, 7750: 2, 7773: 1, 7774: 2, 7775: 1, 7777: 1, 7778: 2, 7834: 2,
    7835: 1, 7836: 1, 7837: 1, 7838: 2, 7840: 2, 7842: 1, 7860: 2, 7861: 1,
    7862: 2, 7864: 1, 7890: 2, 7891: 1, 7892: 4, 7893: 3, 7894: 3, 7895: 2,
    7898: 1, 7899: 2, 8640: 3, 8641: 4, 8642: 3, 8643: 3, 8644: 4, 8645: 4,
    8646: 3, 8647: 4, 8648: 4, 8649: 3, 8650: 3, 8651: 4, 8652: 4, 8653: 3,
    8654: 3, 8655: 4, 8656: 5, 8657: 6, 8658: 5, 8659: 4, 8660: 3, 8697: 2,
    8703: 2, 8761: 2, 8764: 2, 8768: 2, 8878: 3, 8879: 5, 8880: 5, 8881: 7,
    8992: 5, 8993: 5, 8994: 6, 8995: 7, 8996: 7, 8997: 8, 8998: 9, 8999: 7,
    9000: 7, 9114: 2, 9122: 2, 9132: 2, 9134: 5, 9135: 5, 9136: 4, 9137: 4,
    9138: 4, 9139: 5, 9140: 4, 9141: 3, 9142: 3, 9143: 3, 9144: 3, 9145: 5,
    9146: 5, 9147: 5, 9148: 6, 9149: 4, 9150: 4, 9151: 6, 9152: 5, 9153: 3,
    9154: 3, 9155: 4, 9156: 3, 9157: 3, 9158: 3, 9159: 3, 9160: 3, 9161: 6,
    9162: 4, 9163: 5, 9164: 4, 9165: 5, 9166: 6, 9167: 4, 9168: 7, 9169: 7,
    9170: 7, 9171: 5, 9172: 5, 9173: 6, 9174: 5, 9175: 6, 9176: 5, 9177: 5,
    9178: 7, 9179: 6, 9180: 6, 9181: 3, 10818: 3, 10819: 3, 10820: 3, 10821: 3,
    13569: 1, 13570: 1, 13571: 2, 13572: 1, 13574: 1, 13575: 2, 13674: 2,
    13675: 1, 13677: 1, 13678: 2, 13679: 1, 13681: 1, 13685: 2, 13687: 1,
    13693: 1, 13694: 1, 13695: 2, 13696: 1, 13697: 2, 13698: 1, 13699: 2,
    13700: 1, 13717: 1, 13718: 1, 13719: 2, 13720: 2, 13722: 1, 13726: 1,
    13727: 2, 13728: 2, 13729: 1, 13752: 2, 13753: 1, 13754: 2, 13755: 1,
    13757: 1, 13813: 1, 13814: 1, 13815: 2, 13817: 2, 13818: 1, 13819: 1,
    13821: 2, 13839: 1, 13840: 2, 13841: 1, 13843: 2, 13869: 1, 13870: 2,
    13871: 3, 13872: 3, 13873: 4, 13875: 2, 13877: 2, 13878: 1, 14619: 4,
    14620: 3, 14621: 4, 14622: 3, 14623: 3, 14624: 4, 14625: 4, 14626: 3,
    14627: 3, 14628: 4, 14629: 4, 14630: 3, 14631: 3, 14632: 4, 14633: 4,
    14634: 3, 14635: 5, 14636: 6, 14637: 5, 14638: 3, 14639: 4, 14676: 2,
    14682: 2, 14740: 2, 14743: 2, 14747: 2, 14857: 5, 14858: 3, 14859: 7,
    14860: 5, 14971: 6, 14972: 5, 14973: 5, 14974: 8, 14975: 7, 14976: 7,
    14977: 7, 14978: 7, 14979: 9, 15094: 2, 15101: 2, 15112: 2, 15114: 4,
    15115: 4, 15116: 5, 15117: 5, 15118: 4, 15119: 5, 15120: 4, 15121: 3,
    15122: 3, 15123: 3, 15124: 3, 15125: 5, 15126: 5, 15127: 4, 15128: 6,
    15129: 5, 15130: 5, 15131: 6, 15132: 4, 15133: 4, 15134: 3, 15135: 3,
    15136: 3, 15137: 3, 15138: 3, 15139: 3, 15140: 3, 15141: 5, 15142: 4,
    15143: 6, 15144: 5, 15145: 4, 15146: 6, 15147: 4, 15148: 7, 15149: 7,
    15150: 7, 15151: 5, 15152: 5, 15153: 5, 15154: 6, 15155: 5, 15156: 6,
    15157: 5, 15158: 6, 15159: 7, 15160: 6, 15161: 3, 16827: 3, 16828: 3,
    16829: 3, 16830: 3, 18716: 1, 18717: 1, 18753: 1, 18754: 1, 18756: 1,
    18759: 1, 18760: 1, 18761: 1, 18768: 1, 18769: 1, 18771: 1, 18772: 1,
    18784: 1, 18785: 1, 18806: 1, 18807: 1, 18808: 1, 18816: 1, 18817: 1,
    18834: 1, 18835: 3, 18836: 1, 18840: 1, 19179: 3, 19180: 3, 19181: 3,
    19182: 3, 19183: 3, 19184: 3, 19185: 3, 19186: 3, 19187: 5, 19188: 3,
    19211: 1, 19216: 1, 19258: 1, 19261: 1, 19264: 1, 19320: 4, 19321: 6,
    19372: 5, 19373: 7, 19374: 8, 19428: 1, 19434: 1, 19446: 1, 19449: 5,
    19450: 5, 19451: 3, 19452: 3, 19453: 3, 19454: 6, 19455: 5, 19456: 5,
    19457: 3, 19458: 3, 19459: 3, 19460: 3, 19461: 3, 19462: 5, 19463: 5,
    19464: 5, 19465: 5, 19466: 7, 19467: 8, 19468: 7, 19469: 5, 19470: 5,
    19471: 5, 19472: 5, 19473: 7, 19474: 7, 19475: 5, 19476: 5, 19477: 4,
    20328: 3, 20329: 3, 20330: 3, 20331: 3, 20332: 3, 20333: 3, 20334: 3,
    20335: 3, 21729: 1, 21730: 1, 21766: 1, 21767: 1, 21769: 1, 21772: 1,
    21773: 1, 21774: 1, 21781: 1, 21782: 1, 21784: 1, 21785: 1, 21797: 1,
    21798: 1, 21819: 1, 21820: 1, 21821: 1, 21829: 1, 21830: 1, 21847: 1,
    21848: 3, 21849: 1, 21853: 1, 22192: 3, 22193: 3, 22194: 3, 22195: 3,
    22196: 3, 22197: 3, 22198: 3, 22199: 3, 22200: 5, 22201: 3, 22224: 1,
    22229: 1, 22271: 1, 22274: 1, 22277: 1, 22333: 4, 22334: 6, 22385: 5,
    22386: 7, 22387: 8, 22441: 1, 22447: 1, 22459: 1, 22462: 5, 22463: 5,
    22464: 3, 22465: 3, 22466: 3, 22467: 6, 22468: 5, 22469: 5, 22470: 3,
    22471: 3, 22472: 3, 22473: 3, 22474: 3, 22475: 5, 22476: 5, 22477: 5,
    22478: 5, 22479: 7, 22480: 8, 22481: 7, 22482: 5, 22483: 5, 22484: 5,
    22485: 5, 22486: 7, 22487: 7, 22488: 5, 22489: 5, 22490: 4, 23341: 3,
    23342: 3, 23343: 3, 23344: 3, 23345: 3, 23346: 3, 23347: 3, 23348: 3,
}

# MetaHuman 标准模板 45 个面部地标（厘米，+Y 向上，+Z 为正面）
TEMPLATE_LANDMARKS_45: List[Tuple[str, Tuple[float, float, float]]] = [
    ("eye_inner_r", (-1.633104, 148.874496, 9.208830)),
    ("eye_outer_r", (-4.205853, 149.138947, 8.673216)),
    ("eye_up1_r", (-1.889085, 149.108765, 9.138520)),
    ("eye_lo1_r", (-2.021294, 148.852463, 9.182162)),
    ("eye_up2_r", (-2.630347, 149.549698, 9.477654)),
    ("eye_lo2_r", (-2.825441, 148.745316, 9.415399)),
    ("eye_up3_r", (-3.633440, 149.519028, 9.350767)),
    ("eye_lo3_r", (-3.780834, 148.855453, 9.142835)),
    ("eye_inner_l", (1.633104, 148.874496, 9.208830)),
    ("eye_outer_l", (4.205853, 149.138947, 8.673216)),
    ("eye_up1_l", (1.889085, 149.108765, 9.138520)),
    ("eye_lo1_l", (2.021294, 148.852463, 9.182162)),
    ("eye_up2_l", (2.630347, 149.549698, 9.477654)),
    ("eye_lo2_l", (2.825441, 148.745316, 9.415399)),
    ("eye_up3_l", (3.633440, 149.519028, 9.350767)),
    ("eye_lo3_l", (3.780834, 148.855453, 9.142835)),
    ("nose_bridge", (0.000000, 149.203247, 10.619258)),
    ("nose_mid", (0.000000, 147.425018, 11.725337)),
    ("nose_tip", (0.000000, 145.764343, 12.638340)),
    ("subnasale", (0.000000, 144.323730, 11.167381)),
    ("nostril_r", (-1.472655, 145.045746, 11.040996)),
    ("nostril_l", (1.472655, 145.045746, 11.040996)),
    ("lip_upper_m", (0.000000, 143.071411, 11.505842)),
    ("lip_lower_m", (0.000000, 141.447678, 11.161961)),
    ("lip_up_mid_r", (-1.884433, 142.643661, 10.617351)),
    ("lip_up_mid_l", (1.884433, 142.643661, 10.617351)),
    ("lip_lo_mid_r", (-1.744793, 141.745209, 10.488216)),
    ("lip_lo_mid_l", (1.744793, 141.745209, 10.488216)),
    ("mouth_corner_r", (-2.359034, 142.215759, 9.723577)),
    ("mouth_corner_l", (2.359034, 142.215759, 9.723577)),
    ("mentolabial", (0.000000, 140.024323, 10.517708)),
    ("chin_bottom", (0.000000, 138.309769, 9.740353)),
    ("brow_inner_r", (-1.230348, 150.926376, 10.619054)),
    ("brow_mid_r", (-3.994845, 151.171631, 9.677105)),
    ("brow_outer_r", (-5.433905, 150.129837, 8.214427)),
    ("brow_inner_l", (1.230348, 150.926376, 10.619054)),
    ("brow_mid_l", (3.994845, 151.171631, 9.677105)),
    ("brow_outer_l", (5.433905, 150.129837, 8.214427)),
    ("head_top", (0.000000, 159.652771, 0.077700)),
    ("ear_top_l", (6.696880, 155.478180, -0.474036)),
    ("ear_outer_l", (8.821891, 148.806854, -0.881376)),
    ("ear_lobule_l", (7.387897, 144.281204, 0.712136)),
    ("ear_top_r", (-6.696880, 155.478180, -0.474036)),
    ("ear_outer_r", (-8.821891, 148.806854, -0.881376)),
    ("ear_lobule_r", (-7.387897, 144.281204, 0.712136)),
]


def find_template_obj(explicit_path: Optional[str] = None) -> str:
    """按优先级定位本机官方 MetaHuman `mean.obj` 模板文件。"""
    candidates: List[str] = []
    if explicit_path:
        candidates.append(explicit_path)
    env_path = os.environ.get("METAHUMAN_TEMPLATE_OBJ", "").strip()
    if env_path:
        candidates.append(env_path)
    candidates.extend(DEFAULT_TEMPLATE_PATHS)
    candidates.extend(
        sorted(
            glob.glob("/Applications/UE5/UE_5.*/Engine/Plugins/MetaHuman/MetaHumanAnimator/Content/MeshFitting/Template/mean.obj"),
            reverse=True,
        )
    )
    candidates.extend(
        sorted(
            glob.glob("/Users/Shared/Epic Games/UE_5.*/Engine/Plugins/MetaHuman/MetaHumanAnimator/Content/MeshFitting/Template/mean.obj"),
            reverse=True,
        )
    )
    for path in candidates:
        if path and os.path.isfile(path):
            return path
    raise FileNotFoundError(
        "未找到官方 MetaHuman `mean.obj` 模板，请安装 UE5 MetaHuman 插件或设置环境变量 METAHUMAN_TEMPLATE_OBJ。"
    )


def parse_template_obj_structure(obj_path: str) -> dict:
    """解析 MetaHuman `mean.obj` 的顶点、UV 坐标及四边面索引结构（0-based）。"""
    positions: List[Tuple[float, float, float]] = []
    uvs: List[Tuple[float, float]] = []
    face_v: List[Tuple[int, int, int, int]] = []
    face_vt: List[Tuple[int, int, int, int]] = []
    face_vn: List[Tuple[int, int, int, int]] = []

    with open(obj_path, "r", encoding="utf-8") as f:
        for line in f:
            s = line.strip()
            if not s:
                continue
            if s.startswith("v "):
                parts = s.split()
                positions.append((float(parts[1]), float(parts[2]), float(parts[3])))
            elif s.startswith("vt "):
                parts = s.split()
                uvs.append((float(parts[1]), float(parts[2])))
            elif s.startswith("f "):
                toks = s.split()[1:]
                if len(toks) != 4:
                    raise ValueError(f"模板存在非四边面（顶点数={len(toks)}），与 MetaHuman 标准不符。")
                fv, fvt, fvn = [], [], []
                for tok in toks:
                    p = tok.split("/")
                    fv.append(int(p[0]) - 1)
                    fvt.append(int(p[1]) - 1 if len(p) > 1 and p[1] else int(p[0]) - 1)
                    fvn.append(int(p[2]) - 1 if len(p) > 2 and p[2] else -1)
                face_v.append((fv[0], fv[1], fv[2], fv[3]))
                face_vt.append((fvt[0], fvt[1], fvt[2], fvt[3]))
                face_vn.append((fvn[0], fvn[1], fvn[2], fvn[3]))

    return {
        "positions": np.asarray(positions, dtype=np.float32),
        "uvs": np.asarray(uvs, dtype=np.float32),
        "face_v": np.asarray(face_v, dtype=np.int32),
        "face_vt": np.asarray(face_vt, dtype=np.int32),
        "face_vn": np.asarray(face_vn, dtype=np.int32),
    }


def compute_smooth_point_normals(positions: np.ndarray, face_v: np.ndarray) -> np.ndarray:
    """基于四边面几何精确计算每个顶点的平滑单位法线。"""
    p0 = positions[face_v[:, 0]]
    p1 = positions[face_v[:, 1]]
    p2 = positions[face_v[:, 2]]
    p3 = positions[face_v[:, 3]]
    fn = np.cross(p2 - p0, p3 - p1)
    n_accum = np.zeros_like(positions, dtype=np.float64)
    for k in range(4):
        np.add.at(n_accum, face_v[:, k], fn)
    lens = np.linalg.norm(n_accum, axis=1, keepdims=True)
    lens = np.maximum(lens, 1e-12)
    return (n_accum / lens).astype(np.float32)


def write_strict_conform_obj(
    template_obj_path: str,
    new_positions: Sequence[Sequence[float]],
    out_obj_path: str,
    new_vertex_normals: Optional[Sequence[Sequence[float]]] = None,
) -> dict:
    """按官方 `mean.obj` 逐行结构严格替换顶点 `v`（及对应 `vn`），保证 UE5 MetaHuman Conform 100% 顶点序合规。"""
    pos_arr = np.asarray(new_positions, dtype=np.float64)
    if pos_arr.shape != (EXPECTED_POINT_COUNT, 3):
        raise ValueError(
            f"顶点数不合规：期望 ({EXPECTED_POINT_COUNT}, 3)，实际 {pos_arr.shape}，拒绝写出 Conform OBJ。"
        )
    if not np.all(np.isfinite(pos_arr)):
        raise ValueError("转换后的顶点坐标包含 NaN 或 Inf，拒绝写出 Conform OBJ。")

    tpl_data = parse_template_obj_structure(template_obj_path)
    if len(tpl_data["positions"]) != EXPECTED_POINT_COUNT or len(tpl_data["face_v"]) != EXPECTED_PRIM_COUNT:
        raise ValueError("官方模板文件拓扑行数与预期 MetaHuman 规格不一致。")

    # 若未显式传入 96,008 条面顶点法线，则按拓扑自动计算平滑法线并映射回每一条 vn 行
    vn_arr: Optional[np.ndarray] = None
    if new_vertex_normals is not None:
        cand = np.asarray(new_vertex_normals, dtype=np.float64)
        if cand.shape == (EXPECTED_VERTEX_COUNT, 3) and np.all(np.isfinite(cand)):
            vn_arr = cand
        elif cand.shape == (EXPECTED_POINT_COUNT, 3) and np.all(np.isfinite(cand)):
            # 按面顶点顺序展开为 96,008 条
            flat_v = tpl_data["face_v"].reshape(-1)
            vn_arr = cand[flat_v]
    if vn_arr is None:
        pt_n = compute_smooth_point_normals(pos_arr.astype(np.float32), tpl_data["face_v"])
        flat_v = tpl_data["face_v"].reshape(-1)
        vn_arr = pt_n[flat_v].astype(np.float64)

    os.makedirs(os.path.dirname(os.path.abspath(out_obj_path)), exist_ok=True)
    v_idx = 0
    vn_idx = 0
    f_count = 0

    with open(template_obj_path, "r", encoding="utf-8") as fin, open(out_obj_path, "w", encoding="utf-8") as fout:
        for line in fin:
            if line.startswith("v "):
                x, y, z = pos_arr[v_idx]
                fout.write(f"v {x:.6f} {y:.6f} {z:.6f}\n")
                v_idx += 1
            elif line.startswith("vn "):
                if vn_idx < len(vn_arr):
                    nx, ny, nz = vn_arr[vn_idx]
                    fout.write(f"vn {nx:.6f} {ny:.6f} {nz:.6f}\n")
                else:
                    fout.write(line)
                vn_idx += 1
            else:
                if line.startswith("f "):
                    f_count += 1
                fout.write(line)

    if v_idx != EXPECTED_POINT_COUNT or f_count != EXPECTED_PRIM_COUNT:
        raise RuntimeError(f"写出 Conform OBJ 校验失败：v={v_idx}, f={f_count}")

    return {
        "pointCount": v_idx,
        "primCount": f_count,
        "vertexNormalCount": vn_idx,
        "strictTopologyMatch": True,
    }


def _fit_similarity_umeyama(src: np.ndarray, dst: np.ndarray) -> Tuple[float, np.ndarray, np.ndarray]:
    """用 Umeyama SVD 求解最优局部相似变换 (scale, R, t)，将 src 刚性+等比对齐至 dst。"""
    sc = src.mean(axis=0)
    dc = dst.mean(axis=0)
    s0 = src - sc
    d0 = dst - dc
    cov = s0.T @ d0
    u_mat, s_vals, vt_mat = np.linalg.svd(cov)
    rot = vt_mat.T @ u_mat.T
    if np.linalg.det(rot) < 0:
        vt_mat[-1] *= -1.0
        rot = vt_mat.T @ u_mat.T
    scale = float(s_vals.sum() / max(float((s0 ** 2).sum()), 1e-12))
    trans = dc - scale * (sc @ rot.T)
    return scale, rot, trans


def relax_eye_pocket_geometry(
    positions: np.ndarray,
    template_positions: np.ndarray,
    face_v: np.ndarray,
    eye_pocket_hop: Optional[Dict[int, int]] = None,
    inner_iters: int = 80,
    rim_iters: int = 3,
) -> Tuple[np.ndarray, dict]:
    """基于官方模板局部相似对齐与位移场调和松弛，修复左右眼窝/内眼角塌陷与折刺并严格保留 24,049 顶点序。"""
    hops = eye_pocket_hop if eye_pocket_hop is not None else EYE_POCKET_HOP
    pos = np.asarray(positions, dtype=np.float64).copy()
    tpl = np.asarray(template_positions, dtype=np.float64)
    fv = np.asarray(face_v, dtype=np.int32)
    if pos.shape != tpl.shape or pos.ndim != 2 or pos.shape[1] != 3:
        raise ValueError(f"positions 形状必须匹配 template_positions {tpl.shape}，实际 {pos.shape}")

    n_pts = len(pos)
    adj: List[set] = [set() for _ in range(n_pts)]
    for quad in fv:
        k = len(quad)
        for j in range(k):
            a, b = int(quad[j]), int(quad[(j + 1) % k])
            adj[a].add(b)
            adj[b].add(a)
    adj_arr = [np.fromiter(s, dtype=np.int32) for s in adj]

    eye_pts = sorted(i for i in hops.keys() if 0 <= i < n_pts)
    eye_set_all = set(eye_pts)
    relaxed = pos.copy()
    rim_max_move_cm = 0.0
    pocket_max_move_cm = 0.0

    for side_sign in (-1, 1):
        side_pocket = [i for i in eye_pts if (tpl[i, 0] < 0.0 if side_sign < 0 else tpl[i, 0] >= 0.0)]
        if not side_pocket:
            continue
        side_pocket_set = set(side_pocket)
        ring0_set = set()
        for i in side_pocket:
            for nb in adj[i]:
                if nb not in eye_set_all:
                    ring0_set.add(nb)
        ring1_set = set(ring0_set)
        for i in list(ring0_set):
            for nb in adj[i]:
                if nb not in eye_set_all:
                    ring1_set.add(nb)
        anchor_idx = sorted(ring1_set)
        if len(anchor_idx) < 4:
            continue

        scale, rot, trans = _fit_similarity_umeyama(tpl[anchor_idx], pos[anchor_idx])
        tpl_aligned = (scale * (tpl @ rot.T)) + trans
        # 全网格初始化偏移场，避免边界零值对内部拉普拉斯均值造成拉扯
        delta = pos - tpl_aligned

        for _ in range(max(0, int(inner_iters))):
            next_d = delta.copy()
            for i in side_pocket:
                nbs = adj_arr[i]
                if len(nbs):
                    next_d[i] = delta[nbs].mean(axis=0)
            delta = next_d

        ring0_list = sorted(ring0_set)
        for _ in range(max(0, int(rim_iters))):
            next_d = delta.copy()
            for i in ring0_list:
                nbs = adj_arr[i]
                if len(nbs):
                    next_d[i] = delta[i] * 0.70 + delta[nbs].mean(axis=0) * 0.30
            delta = next_d
            next_d2 = delta.copy()
            for i in side_pocket:
                nbs = adj_arr[i]
                if len(nbs):
                    next_d2[i] = delta[nbs].mean(axis=0)
            delta = next_d2

        for i in side_pocket:
            new_p = tpl_aligned[i] + delta[i]
            pocket_max_move_cm = max(pocket_max_move_cm, float(np.linalg.norm(new_p - pos[i])))
            relaxed[i] = new_p
        for i in ring0_list:
            new_p = tpl_aligned[i] + delta[i]
            rim_max_move_cm = max(rim_max_move_cm, float(np.linalg.norm(new_p - pos[i])))
            relaxed[i] = new_p

    stats = {
        "eyePocketCount": len(eye_pts),
        "rimMaxMoveMm": round(rim_max_move_cm * 10.0, 3),
        "pocketMaxMoveMm": round(pocket_max_move_cm * 10.0, 3),
    }
    return relaxed.astype(np.float32), stats
