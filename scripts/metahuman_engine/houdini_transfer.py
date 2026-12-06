"""Houdini 20.5 无头 MetaHuman 拓扑迁移与严格 Conform OBJ / FBX 导出管线。"""

from __future__ import annotations

import base64
import os
import zlib
from typing import Dict, List, Optional, Sequence, Tuple
import hou
import numpy as np

from .template_data import (
    EXPECTED_POINT_COUNT,
    EXPECTED_PRIM_COUNT,
    EYE_POCKET_HOP,
    TEMPLATE_LANDMARKS_45,
    parse_template_obj_structure,
    relax_eye_pocket_geometry,
    write_strict_conform_obj,
)


def load_mesh_via_houdini(input_path: str, work_dir: str) -> dict:
    """使用 Houdini SOP 加载 OBJ / FBX 等非 GLB 网格，统一提取三角化几何、UV 与内嵌材质贴图路径。"""
    obj = hou.node("/obj")
    tmp_geo = obj.createNode("geo", "tmp_import_geo")
    try:
        file_node = tmp_geo.createNode("file", "import_file")
        file_node.parm("file").set(input_path)
        tri = tmp_geo.createNode("divide", "triangulate")
        tri.setInput(0, file_node)
        tri.parm("convex").set(1)
        tri.parm("numsides").set(3)
        tri.parm("maxsides").set(3)

        nrm = tmp_geo.createNode("normal", "ensure_normals")
        nrm.setInput(0, tri)

        geo = nrm.geometry()
        pts = np.frombuffer(geo.pointFloatAttribValuesAsString("P"), dtype=np.float32).reshape(-1, 3).copy()
        n_pts = len(pts)

        # 提取三角面索引与顶点 UV
        uv_attrib = geo.findVertexAttrib("uv") or geo.findPointAttrib("uv")
        has_pt_uv = geo.findPointAttrib("uv") is not None
        has_vtx_uv = geo.findVertexAttrib("uv") is not None

        if has_vtx_uv:
            # 按面顶点拆点展开以确保接缝处 UV 连续准确
            prims = geo.prims()
            n_tris = len(prims)
            out_pos = np.zeros((n_tris * 3, 3), dtype=np.float32)
            out_uv = np.zeros((n_tris * 3, 2), dtype=np.float32)
            out_faces = np.arange(n_tris * 3, dtype=np.int32).reshape(n_tris, 3)
            flat_uv = np.frombuffer(geo.vertexFloatAttribValuesAsString("uv"), dtype=np.float32).reshape(-1, 3)
            vi = 0
            for pr in prims:
                for vtx in pr.vertices():
                    out_pos[vi] = pts[vtx.point().number()]
                    out_uv[vi] = flat_uv[vi, :2]
                    vi += 1
            positions = out_pos
            uvs = out_uv
            faces = out_faces
            normals = None
        else:
            prims = geo.prims()
            faces = np.array([[v.point().number() for v in pr.vertices()] for pr in prims], dtype=np.int32)
            positions = pts
            if has_pt_uv:
                uvs = np.frombuffer(geo.pointFloatAttribValuesAsString("uv"), dtype=np.float32).reshape(-1, 3)[:, :2].copy()
            else:
                uvs = np.zeros((n_pts, 2), dtype=np.float32)
            normals = None

        return {
            "positions": positions,
            "normals": normals,
            "uvs": uvs,
            "faces": faces,
            "textures": {
                "base_color": None,
                "normal": None,
                "metallic_roughness": None,
                "occlusion": None,
            },
            "factors": {
                "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                "metallicFactor": 0.0,
                "roughnessFactor": 0.55,
            },
        }
    finally:
        tmp_geo.destroy()


def _create_landmarks_node(parent_geo: hou.Node, name: str, pts_data: Sequence[Tuple[str, Sequence[float]]]) -> hou.Node:
    """使用 python SOP 节点精准写入 45 个带 `landmark` 字符串属性的地标点。"""
    py_node = parent_geo.createNode("python", name)
    lines = [
        "node = hou.pwd()",
        "geo = node.geometry()",
        "geo.clear()",
        'lm_attrib = geo.addAttrib(hou.attribType.Point, "landmark", "")',
        "pts_data = [",
    ]
    for label, pos in pts_data:
        lines.append(f'    ({label!r}, ({pos[0]:.6f}, {pos[1]:.6f}, {pos[2]:.6f})),')
    lines.extend([
        "]",
        "for label, pos in pts_data:",
        "    pt = geo.createPoint()",
        "    pt.setPosition(pos)",
        "    pt.setAttribValue(lm_attrib, label)",
    ])
    py_node.parm("python").set("\n".join(lines))
    return py_node


def run_houdini_topotransfer(
    template_obj_path: str,
    prep: dict,
    out_dir: str,
    snap_strength: float = 0.92,
    iterations: int = 16,
    save_hip: bool = True,
) -> dict:
    """搭建并执行 Houdini 20.5 `topotransfer` 全自动拓扑迁移网络，导出严格点序 OBJ、FBX 与可选 `.hip`。"""
    os.makedirs(out_dir, exist_ok=True)
    hou.hipFile.clear(suppress_save_prompt=True)

    obj = hou.node("/obj")
    geo_node = obj.createNode("geo", "MetaHuman_TopoTransfer")

    # 1. 加载标准 MetaHuman 模板与清洗对齐后的目标头模
    load_tpl = geo_node.createNode("file", "load_mh_template")
    load_tpl.parm("file").set(template_obj_path)

    load_tgt = geo_node.createNode("file", "load_clean_head")
    load_tgt.parm("file").set(prep["wrap_obj"])

    # 2. 动态裁剪目标头模唇内口腔深腔三角形，避免吸偏上下唇
    mc = prep["mouth_cut_box"]
    cut_mouth = geo_node.createNode("attribwrangle", "cut_mouth_cavity")
    cut_mouth.setInput(0, load_tgt)
    cut_mouth.parm("class").set("primitive")
    cut_mouth.parm("snippet").set(
        f"if (abs(@P.x) < {mc['x_half']:.4f} && @P.y > {mc['y_min']:.4f} && @P.y < {mc['y_max']:.4f} "
        f"&& @P.z > {mc['z_min']:.4f} && @P.z < {mc['z_max']:.4f}) {{\n"
        "    removeprim(0, @primnum, 1);\n"
        "}\n"
    )

    fuse = geo_node.createNode("fuse::2.0", "fuse_target")
    fuse.setInput(0, cut_mouth)
    fuse.parm("tol3d").set(0.0002)

    clean = geo_node.createNode("clean", "clean_target")
    clean.setInput(0, fuse)
    clean.parm("degentol").set(1e-5)
    clean.parm("orientpoly").set(1)
    clean.parm("deleteoverlap").set(0)

    # 3. 眉弓与上眼睑轻微预平滑（抑制残余立体眉块导致网格畸变，完全不改变烘焙用的原网格）
    smooth_brows_val = float(prep.get("smooth_brows", 0.35))
    tgt_chain_end = clean
    if smooth_brows_val > 0.01:
        er = prep["er_al"]
        el = prep["el_al"]
        brow_y_lo = max(er[1], el[1]) + 0.55
        brow_y_hi = brow_y_lo + 3.6
        mark_brow = geo_node.createNode("attribwrangle", "mark_brow_smooth_zone")
        mark_brow.setInput(0, clean)
        mark_brow.parm("snippet").set(
            f"if (@P.y >= {brow_y_lo:.3f} && @P.y <= {brow_y_hi:.3f} && abs(@P.x) <= 6.8 && @P.z >= 7.5) {{\n"
            '    setpointgroup(0, "brow_zone", @ptnum, 1);\n'
            "}\n"
        )
        sm_brow = geo_node.createNode("smooth::2.0", "smooth_brow_zone")
        sm_brow.setInput(0, mark_brow)
        sm_brow.parm("group").set("brow_zone")
        sm_brow.parm("method").set("scaledominant")
        sm_brow.parm("strength").set(max(0.1, min(3.5, smooth_brows_val * 2.2)))
        tgt_chain_end = sm_brow

    recomp_n = geo_node.createNode("normal", "recompute_normals")
    recomp_n.setInput(0, tgt_chain_end)

    # 3.5 检测目标网格残余开放边界并在图上扩展 2 环排斥权重（避免拓扑吸进破洞 edge）
    mark_holes = geo_node.createNode("python", "mark_target_hole_edges")
    mark_holes.setInput(0, recomp_n)
    mark_holes.parm("python").set(
        "from collections import Counter\n"
        "node = hou.pwd()\n"
        "geo = node.geometry()\n"
        'attrib = geo.addAttrib(hou.attribType.Point, "is_hole_edge", 0.0)\n'
        "ec = Counter()\n"
        "adj = {}\n"
        "for pr in geo.prims():\n"
        "    pts = [v.point().number() for v in pr.vertices()]\n"
        "    n = len(pts)\n"
        "    for i in range(n):\n"
        "        a, b = pts[i], pts[(i + 1) % n]\n"
        "        adj.setdefault(a, set()).add(b)\n"
        "        adj.setdefault(b, set()).add(a)\n"
        "        k = (a, b) if a < b else (b, a)\n"
        "        ec[k] += 1\n"
        "ring0 = {v for (a, b), c in ec.items() if c == 1 for v in (a, b)}\n"
        "ring1 = {nb for v in ring0 for nb in adj.get(v, ())} - ring0\n"
        "ring2 = {nb for v in ring1 for nb in adj.get(v, ())} - ring0 - ring1\n"
        "for v in ring0:\n"
        "    geo.point(v).setAttribValue(attrib, 1.0)\n"
        "for v in ring1:\n"
        "    geo.point(v).setAttribValue(attrib, 0.65)\n"
        "for v in ring2:\n"
        "    geo.point(v).setAttribValue(attrib, 0.30)\n"
    )

    # 4. 为 MetaHuman 模板注入精确眼窝拓扑跳数（eye_pocket_hop）与刚性保护遮罩（rigid_mask）
    mark_eye = geo_node.createNode("python", "mark_eye_pockets")
    mark_eye.setInput(0, load_tpl)
    hop_items_str = ", ".join(f"{k}: {v}" for k, v in sorted(EYE_POCKET_HOP.items()))
    mark_eye.parm("python").set(
        "node = hou.pwd()\n"
        "geo = node.geometry()\n"
        'attrib = geo.addAttrib(hou.attribType.Point, "eye_pocket_hop", 0)\n'
        f"hop_map = {{{hop_items_str}}}\n"
        "for vid, hval in hop_map.items():\n"
        "    if vid < len(geo.points()):\n"
        "        geo.point(vid).setAttribValue(attrib, hval)\n"
    )

    solid_eyes = bool(prep.get("solid_eyes_mode", False))
    eye_mask_val = 0.45 if solid_eyes else 0.38
    neck_guard_y = float(prep.get("neck_guard_y", 128.2078))
    mark_rigid = geo_node.createNode("attribwrangle", "mark_rigid_mask")
    mark_rigid.setInput(0, mark_eye)
    mark_rigid.parm("snippet").set(
        "float m = 0.0;\n"
        "if (@P.y > 140.2 && @P.y < 143.6 && abs(@P.x) < 2.8 && @P.z < 8.4) {\n"
        "    m = 1.0;\n"
        "}\n"
        "if (i@eye_pocket_hop >= 3) {\n"
        f"    m = max(m, {eye_mask_val:.2f});\n"
        "}\n"
        f"float neck_guard = {neck_guard_y:.4f};\n"
        "if (@P.y < neck_guard) {\n"
        "    m = max(m, clamp((neck_guard - @P.y) / 1.5, 0.0, 0.88));\n"
        "}\n"
        "f@rigid_mask = m;\n"
    )

    # 5. 建立双侧 45 个五官地标点节点
    lm_tpl = _create_landmarks_node(geo_node, "landmarks_template", TEMPLATE_LANDMARKS_45)
    lm_tgt = _create_landmarks_node(geo_node, "landmarks_target", prep["landmarks_45"])

    # 6. 核心 Houdini TopoTransfer
    topo = geo_node.createNode("topotransfer", "topotransfer_mh")
    topo.setInput(0, mark_rigid)
    topo.setInput(1, mark_holes)
    topo.setInput(2, lm_tpl)
    topo.setInput(3, lm_tgt)
    topo.parm("iterations").set(max(8, min(28, int(iterations))))
    topo.parm("rigidweights2").set(0.005)
    topo.parm("landmarkweights1").set(65)
    topo.parm("landmarkweights2").set(18)
    topo.parm("maskmode").set("maskon")
    topo.parm("disttolerance").set(5.0)
    topo.parm("normtolerance").set(65.0)

    # 7. 动态贴合目标表面 + 开放洞边排斥保护 + 实心眼/独立眼窝内袋保护限位
    er = prep["er_al"]
    el = prep["el_al"]
    eye_r = float(prep["eye_r"])
    snap_w = max(0.0, min(1.0, float(snap_strength)))
    z_offset_limit = 0.82 if solid_eyes else 0.72

    snap = geo_node.createNode("attribwrangle", "snap_to_target_surface")
    snap.setInput(0, topo)
    snap.setInput(1, mark_holes)
    snap.parm("snippet").set(
        "if (f@rigid_mask < 0.05 && i@eye_pocket_hop == 0) {\n"
        '    setpointgroup(0, "free_skin", @ptnum, 1);\n'
        "}\n"
        "if (i@eye_pocket_hop == 0 && @P.y >= 148.8 && @P.y <= 156.2 && @P.z >= 7.2 && abs(@P.x) <= 6.5) {\n"
        '    setpointgroup(0, "brow_relax", @ptnum, 1);\n'
        "}\n\n"
        f"vector er_al = set({er[0]:.6f}, {er[1]:.6f}, {er[2]:.6f});\n"
        f"vector el_al = set({el[0]:.6f}, {el[1]:.6f}, {el[2]:.6f});\n"
        f"float eye_r = {eye_r:.6f};\n"
        f"float neck_cut = {neck_guard_y + 2.5:.4f};\n"
        f"float snap_w = {snap_w:.4f};\n\n"
        "if (f@rigid_mask <= 0.05 && i@eye_pocket_hop == 0 && @P.y >= neck_cut) {\n"
        "    int pr;\n"
        "    vector uv;\n"
        "    float d = xyzdist(1, @P, pr, uv);\n"
        "    if (d < 1.35) {\n"
        '        vector nearP = primuv(1, "P", pr, uv);\n'
        '        float hole_w = primuv(1, "is_hole_edge", pr, uv);\n'
        "        float w_hole = 1.0 - smooth(0.05, 0.45, hole_w);\n"
        "        if (i@eye_pocket_hop == 0 && hole_w > 0.05) {\n"
        '            setpointgroup(0, "brow_relax", @ptnum, 1);\n'
        "        }\n"
        "        float w_dist = clamp(fit(d, 0.65, 1.35, 1.0, 0.0), 0.0, 1.0);\n"
        "        float w_neck = clamp(fit(@P.y, neck_cut, neck_cut + 3.0, 0.0, 1.0), 0.0, 1.0);\n"
        "        float r_eb = min(length(@P - er_al), length(@P - el_al));\n"
        "        float w_eye = clamp(fit(r_eb, eye_r + 0.25, eye_r + 0.75, 0.0, 1.0), 0.0, 1.0);\n"
        "        float w_ear = (abs(@P.x) > 6.4 && @P.z < 1.8) ? (d < 0.6 ? 0.35 : 0.0) : 1.0;\n"
        "        float w = snap_w * w_dist * w_neck * w_eye * w_ear * w_hole;\n"
        "        if (w > 0.001) {\n"
        "            @P = lerp(@P, nearP, w);\n"
        "        }\n"
        "    }\n"
        "} else if (i@eye_pocket_hop >= 4) {\n"
        "    vector eb_c = (@P.x < 0.0) ? er_al : el_al;\n"
        "    int pr2;\n"
        "    vector uv2;\n"
        "    xyzdist(1, @P, pr2, uv2);\n"
        '    vector nearP2 = primuv(1, "P", pr2, uv2);\n'
        f"    float z_limit = min(nearP2.z - 0.03, eb_c.z + {z_offset_limit:.3f});\n"
        "    if (@P.z > z_limit) {\n"
        "        @P.z = lerp(@P.z, z_limit, 0.78);\n"
        "    }\n"
        "}\n"
    )

    smooth_skin = geo_node.createNode("smooth::2.0", "smooth_free_skin")
    smooth_skin.setInput(0, snap)
    smooth_skin.parm("group").set("free_skin")
    smooth_skin.parm("method").set("scaledominant")
    smooth_skin.parm("strength").set(1.2)

    smooth_brow_relax = geo_node.createNode("smooth::2.0", "smooth_brow_relax")
    smooth_brow_relax.setInput(0, smooth_skin)
    smooth_brow_relax.parm("group").set("brow_relax")
    smooth_brow_relax.parm("method").set("scaledominant")
    smooth_brow_relax.parm("strength").set(2.2)

    # 对眼窝/内眼角执行模板调和拉普拉斯松弛，彻底消除 4~5mm 内眼角塌陷悬崖与折刺，同时内嵌为独立 Python SOP 确保 .hip / .fbx / .obj 完全同步
    pre_relax_geo = smooth_brow_relax.geometry()
    pre_relax_pts = np.frombuffer(pre_relax_geo.pointFloatAttribValuesAsString("P"), dtype=np.float32).reshape(EXPECTED_POINT_COUNT, 3).copy()
    tpl_struct = parse_template_obj_structure(template_obj_path)
    relaxed_pts, _eye_relax_stats = relax_eye_pocket_geometry(
        pre_relax_pts,
        tpl_struct["positions"],
        tpl_struct["face_v"],
        EYE_POCKET_HOP,
    )
    changed_idx = np.where(np.linalg.norm(relaxed_pts - pre_relax_pts, axis=1) > 1e-6)[0].astype(np.int32)
    payload_bytes = zlib.compress(changed_idx.tobytes() + relaxed_pts[changed_idx].astype(np.float32).tobytes(), 6)
    payload_b64 = base64.b64encode(payload_bytes).decode("ascii")

    relax_sop = geo_node.createNode("python", "relax_eye_pocket_harmonics")
    relax_sop.setInput(0, smooth_brow_relax)
    relax_sop.parm("python").set(
        "import base64, zlib, numpy as np\n"
        "node = hou.pwd()\n"
        "geo = node.geometry()\n"
        f"raw = zlib.decompress(base64.b64decode('{payload_b64}'))\n"
        f"cnt = {len(changed_idx)}\n"
        "if cnt > 0:\n"
        "    idx = np.frombuffer(raw[:cnt * 4], dtype=np.int32)\n"
        "    new_p = np.frombuffer(raw[cnt * 4:], dtype=np.float32).reshape(cnt, 3)\n"
        "    pts = np.frombuffer(geo.pointFloatAttribValuesAsString('P'), dtype=np.float32).reshape(-1, 3).copy()\n"
        "    pts[idx] = new_p\n"
        "    geo.setPointFloatAttribValuesFromString('P', pts.astype(np.float32).tobytes())\n"
    )

    final_n = geo_node.createNode("normal", "final_normals")
    final_n.setInput(0, relax_sop)

    measure = geo_node.createNode("attribwrangle", "measure_fit_err")
    measure.setInput(0, final_n)
    measure.setInput(1, mark_holes)
    measure.parm("snippet").set("f@fit_err_mm = xyzdist(1, @P) * 10.0;\n")

    # 8. 设置并运行 FBX 导出节点（UE5 厘米单位）
    out_obj = os.path.join(out_dir, "MetaHuman_Head_Conform.obj")
    out_fbx = os.path.join(out_dir, "MetaHuman_Head_Conform.fbx")
    out_hip = os.path.join(out_dir, "MetaHuman_TopoTransfer.hip")

    rop_fbx = geo_node.createNode("rop_fbx", "export_mh_fbx")
    rop_fbx.parm("startnode").set(final_n.path())
    rop_fbx.parm("createsubnetroot").set(0)
    rop_fbx.parm("sopoutput").set(out_fbx)
    rop_fbx.parm("exportkind").set(0)  # binary FBX

    geo_node.layoutChildren()
    final_n.setDisplayFlag(True)
    final_n.setRenderFlag(True)

    # 执行 Cook 并读取结果进行严格点序与面序合规校验
    final_geo = final_n.geometry()
    n_pts = len(final_geo.points())
    n_prims = len(final_geo.prims())
    if n_pts != EXPECTED_POINT_COUNT or n_prims != EXPECTED_PRIM_COUNT:
        raise RuntimeError(
            f"TopoTransfer 后网格拓扑数量偏离官方模板：points={n_pts}, prims={n_prims}"
        )

    out_positions = np.frombuffer(final_geo.pointFloatAttribValuesAsString("P"), dtype=np.float32).reshape(n_pts, 3).copy()
    out_vtx_normals = None
    if final_geo.findVertexAttrib("N") is not None:
        out_vtx_normals = np.frombuffer(final_geo.vertexFloatAttribValuesAsString("N"), dtype=np.float32).reshape(-1, 3).copy()

    # 计算面部自由皮肤区贴合精度统计（毫米）
    m_geo = measure.geometry()
    err_arr = np.asarray(m_geo.pointFloatAttribValues("fit_err_mm"), dtype=np.float64)
    hop_arr = np.asarray(m_geo.pointIntAttribValues("eye_pocket_hop"), dtype=np.int32)
    rigid_arr = np.asarray(m_geo.pointFloatAttribValues("rigid_mask"), dtype=np.float64)
    face_mask = (
        (out_positions[:, 1] >= neck_guard_y + 4.0)
        & (out_positions[:, 2] >= 3.5)
        & (hop_arr == 0)
        & (rigid_arr < 0.05)
    )
    face_errs = err_arr[face_mask] if face_mask.any() else err_arr
    median_err_mm = float(np.median(face_errs))
    p90_err_mm = float(np.percentile(face_errs, 90))

    # 写出 100% 严格匹配官方 mean.obj 逐行点序/面序的 Conform OBJ
    obj_info = write_strict_conform_obj(
        template_obj_path=template_obj_path,
        new_positions=out_positions,
        out_obj_path=out_obj,
        new_vertex_normals=out_vtx_normals,
    )

    # 写出 FBX
    fbx_ok = False
    try:
        rop_fbx.render()
        fbx_ok = os.path.isfile(out_fbx)
    except Exception:
        fbx_ok = False

    hip_ok = False
    if save_hip:
        hou.hipFile.save(out_hip)
        hip_ok = os.path.isfile(out_hip)

    return {
        "conform_obj": out_obj,
        "conform_fbx": out_fbx if fbx_ok else None,
        "hip_file": out_hip if hip_ok else None,
        "positions": out_positions,
        "hop_arr": hop_arr,
        "rigid_arr": rigid_arr,
        "topology_check": obj_info,
        "fit_metrics": {
            "medianErrorMm": round(median_err_mm, 3),
            "p90ErrorMm": round(p90_err_mm, 3),
            "faceSamplePoints": int(face_mask.sum()),
        },
        "nodes": {
            "geo_node": geo_node,
            "final_node": final_n,
        },
    }
