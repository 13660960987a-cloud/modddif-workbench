"""GLB 2.0 极速解析与无损重构写入模块（不依赖外部三方库，兼容 hython Python 3.11）。"""

from __future__ import annotations

import io
import json
import os
import struct
from typing import Dict, List, Optional, Tuple
import numpy as np
from PIL import Image

from .template_data import compute_smooth_point_normals, parse_template_obj_structure

_COMP_DTYPES = {
    5120: np.int8,
    5121: np.uint8,
    5122: np.int16,
    5123: np.uint16,
    5125: np.uint32,
    5126: np.float32,
}
_TYPE_DIMS = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def _quat_to_mat4(q: Sequence[float], t: Sequence[float], s: Sequence[float]) -> np.ndarray:
    """将 glTF 节点 TRS（四元数 xyzw、平移、缩放）转为 4×4 齐次矩阵。"""
    x, y, z, w = float(q[0]), float(q[1]), float(q[2]), float(q[3])
    n = np.sqrt(x * x + y * y + z * z + w * w) or 1.0
    x, y, z, w = x / n, y / n, z / n, w / n
    xx, yy, zz = x * x, y * y, z * z
    xy, xz, yz = x * y, x * z, y * z
    wx, wy, wz = w * x, w * y, w * z
    r = np.array(
        [
            [1 - 2 * (yy + zz), 2 * (xy - wz), 2 * (xz + wy)],
            [2 * (xy + wz), 1 - 2 * (xx + zz), 2 * (yz - wx)],
            [2 * (xz - wy), 2 * (yz + wx), 1 - 2 * (xx + yy)],
        ],
        dtype=np.float64,
    )
    m = np.eye(4, dtype=np.float64)
    m[:3, :3] = r * np.asarray(s, dtype=np.float64)[None, :]
    m[:3, 3] = np.asarray(t, dtype=np.float64)
    return m


def _node_local_matrix(node: dict) -> np.ndarray:
    if "matrix" in node:
        return np.asarray(node["matrix"], dtype=np.float64).reshape(4, 4).T
    t = node.get("translation", [0.0, 0.0, 0.0])
    r = node.get("rotation", [0.0, 0.0, 0.0, 1.0])
    s = node.get("scale", [1.0, 1.0, 1.0])
    return _quat_to_mat4(r, t, s)


def _read_accessor(gltf: dict, bin_data: bytes, acc_idx: int) -> np.ndarray:
    """按 byteStride 与 componentType 安全解包 glTF Accessor 数据。"""
    acc = gltf["accessors"][acc_idx]
    bv = gltf["bufferViews"][acc["bufferView"]]
    comp_dtype = np.dtype(_COMP_DTYPES[acc["componentType"]])
    dims = _TYPE_DIMS[acc["type"]]
    count = int(acc["count"])
    bv_offset = int(bv.get("byteOffset", 0))
    acc_offset = int(acc.get("byteOffset", 0))
    elem_bytes = comp_dtype.itemsize * dims
    stride = int(bv.get("byteStride") or elem_bytes)
    start = bv_offset + acc_offset

    if stride == elem_bytes:
        arr = np.frombuffer(bin_data, dtype=comp_dtype, count=count * dims, offset=start)
        arr = arr.reshape(count, dims) if dims > 1 else arr.copy()
    else:
        raw = np.frombuffer(bin_data, dtype=np.uint8, count=count * stride, offset=start)
        strided = raw.reshape(count, stride)[:, :elem_bytes]
        arr = np.frombuffer(strided.tobytes(), dtype=comp_dtype).reshape(count, dims) if dims > 1 else np.frombuffer(strided.tobytes(), dtype=comp_dtype)
    return arr.copy()


def _extract_image_bytes(gltf: dict, bin_data: bytes, img_index: int) -> Optional[bytes]:
    img = gltf.get("images", [])[img_index]
    if "bufferView" in img:
        bv = gltf["bufferViews"][img["bufferView"]]
        off = int(bv.get("byteOffset", 0))
        length = int(bv["byteLength"])
        return bin_data[off : off + length]
    return None


def extract_glb(glb_path: str, work_dir: str) -> dict:
    """解析 Tripo/标准 GLB 文件，输出世界空间几何（含 OBJ 约定 UV `v_obj = 1 - v_gltf`）与内嵌 PBR 贴图文件。"""
    os.makedirs(work_dir, exist_ok=True)
    with open(glb_path, "rb") as f:
        header = f.read(12)
        if len(header) < 12:
            raise ValueError("GLB 文件头不完整。")
        magic, version, _total_len = struct.unpack("<4sII", header)
        if magic != b"glTF" or version != 2:
            raise ValueError(f"仅支持 glTF 2.0 二进制 GLB（收到 magic={magic!r}, version={version}）。")
        c0_len, c0_type = struct.unpack("<II", f.read(8))
        if c0_type != 0x4E4F534A:
            raise ValueError("GLB 缺少 JSON Chunk。")
        gltf = json.loads(f.read(c0_len).decode("utf-8"))
        bin_data = b""
        while True:
            ch = f.read(8)
            if len(ch) < 8:
                break
            clen, ctype = struct.unpack("<II", ch)
            payload = f.read(clen)
            if ctype == 0x004E4942:
                bin_data = payload
                break

    # 遍历场景树收集每个 Mesh 实例的世界变换矩阵
    mesh_transforms: List[Tuple[int, np.ndarray]] = []
    nodes = gltf.get("nodes", [])
    scenes = gltf.get("scenes", [])
    root_nodes = scenes[gltf.get("scene", 0)].get("nodes", []) if scenes else list(range(len(nodes)))

    def walk(node_idx: int, parent_mat: np.ndarray) -> None:
        node = nodes[node_idx]
        cur_mat = parent_mat @ _node_local_matrix(node)
        if "mesh" in node:
            mesh_transforms.append((int(node["mesh"]), cur_mat))
        for ch in node.get("children", []):
            walk(int(ch), cur_mat)

    for rn in root_nodes:
        walk(int(rn), np.eye(4, dtype=np.float64))
    if not mesh_transforms:
        for mi in range(len(gltf.get("meshes", []))):
            mesh_transforms.append((mi, np.eye(4, dtype=np.float64)))

    all_pos: List[np.ndarray] = []
    all_nrm: List[np.ndarray] = []
    all_uv: List[np.ndarray] = []
    all_faces: List[np.ndarray] = []
    v_offset = 0
    chosen_mat_idx: Optional[int] = None

    for mesh_idx, mat4 in mesh_transforms:
        mesh = gltf["meshes"][mesh_idx]
        norm_mat = np.linalg.inv(mat4[:3, :3]).T
        for prim in mesh.get("primitives", []):
            mode = int(prim.get("mode", 4))
            if mode != 4:
                continue
            attrs = prim.get("attributes", {})
            if "POSITION" not in attrs:
                continue
            if chosen_mat_idx is None and "material" in prim:
                chosen_mat_idx = int(prim["material"])
            pos = _read_accessor(gltf, bin_data, int(attrs["POSITION"])).astype(np.float64)
            pos_w = (pos @ mat4[:3, :3].T) + mat4[:3, 3][None, :]
            n_v = len(pos_w)

            if "NORMAL" in attrs:
                nrm = _read_accessor(gltf, bin_data, int(attrs["NORMAL"])).astype(np.float64)
                nrm_w = nrm @ norm_mat.T
                nl = np.maximum(np.linalg.norm(nrm_w, axis=1, keepdims=True), 1e-12)
                nrm_w = nrm_w / nl
            else:
                nrm_w = np.zeros_like(pos_w)

            if "TEXCOORD_0" in attrs:
                uv = _read_accessor(gltf, bin_data, int(attrs["TEXCOORD_0"])).astype(np.float32)
                if uv.dtype != np.float32:
                    uv = uv.astype(np.float32)
                # 统一转到 OBJ/Houdini 向上 V 空间：v_obj = 1 - v_gltf
                uv_obj = np.stack([uv[:, 0], 1.0 - uv[:, 1]], axis=1).astype(np.float32)
            else:
                uv_obj = np.zeros((n_v, 2), dtype=np.float32)

            if "indices" in prim:
                idx = _read_accessor(gltf, bin_data, int(prim["indices"])).astype(np.int32).reshape(-1, 3)
            else:
                idx = np.arange(n_v - (n_v % 3), dtype=np.int32).reshape(-1, 3)

            all_pos.append(pos_w.astype(np.float32))
            all_nrm.append(nrm_w.astype(np.float32))
            all_uv.append(uv_obj)
            all_faces.append(idx + v_offset)
            v_offset += n_v

    if not all_pos:
        raise ValueError("GLB 模型中未找到可用的三角网格图元。")

    positions = np.concatenate(all_pos, axis=0)
    normals = np.concatenate(all_nrm, axis=0)
    uvs = np.concatenate(all_uv, axis=0)
    faces = np.concatenate(all_faces, axis=0)

    # 提取主材质的内嵌贴图并统一输出为 PNG 路径
    textures_meta: Dict[str, Optional[str]] = {
        "base_color": None,
        "normal": None,
        "metallic_roughness": None,
        "occlusion": None,
    }
    factors = {
        "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
        "metallicFactor": 0.0,
        "roughnessFactor": 0.55,
    }

    materials = gltf.get("materials", [])
    textures = gltf.get("textures", [])
    if materials:
        mat = materials[chosen_mat_idx if chosen_mat_idx is not None else 0]
        pbr = mat.get("pbrMetallicRoughness", {})
        if "baseColorFactor" in pbr:
            factors["baseColorFactor"] = [float(x) for x in pbr["baseColorFactor"]]
        if "metallicFactor" in pbr:
            factors["metallicFactor"] = float(pbr["metallicFactor"])
        if "roughnessFactor" in pbr:
            factors["roughnessFactor"] = float(pbr["roughnessFactor"])

        def save_tex_slot(tex_ref: Optional[dict], out_name: str) -> Optional[str]:
            if not tex_ref or "index" not in tex_ref:
                return None
            tex_obj = textures[int(tex_ref["index"])]
            src_idx = tex_obj.get("source")
            if src_idx is None:
                return None
            raw = _extract_image_bytes(gltf, bin_data, int(src_idx))
            if not raw:
                return None
            out_p = os.path.join(work_dir, out_name)
            im = Image.open(io.BytesIO(raw)).convert("RGBA")
            im.save(out_p, format="PNG")
            return out_p

        textures_meta["base_color"] = save_tex_slot(pbr.get("baseColorTexture"), "src_basecolor.png")
        textures_meta["normal"] = save_tex_slot(mat.get("normalTexture"), "src_normal.png")
        textures_meta["metallic_roughness"] = save_tex_slot(pbr.get("metallicRoughnessTexture"), "src_orm.png")
        textures_meta["occlusion"] = save_tex_slot(mat.get("occlusionTexture"), "src_ao.png")

    return {
        "positions": positions,
        "normals": normals,
        "uvs": uvs,
        "faces": faces,
        "textures": textures_meta,
        "factors": factors,
    }


def write_obj_mesh(
    out_obj_path: str,
    positions: np.ndarray,
    faces: np.ndarray,
    uvs: Optional[np.ndarray] = None,
    normals: Optional[np.ndarray] = None,
) -> None:
    """将三角网格写为标准 OBJ 文件（用于快速导入 Houdini SOP）。"""
    os.makedirs(os.path.dirname(os.path.abspath(out_obj_path)), exist_ok=True)
    has_uv = uvs is not None and len(uvs) == len(positions)
    has_n = normals is not None and len(normals) == len(positions)
    with open(out_obj_path, "w", encoding="utf-8") as f:
        for p in positions:
            f.write(f"v {p[0]:.6f} {p[1]:.6f} {p[2]:.6f}\n")
        if has_uv:
            for uv in uvs:
                f.write(f"vt {uv[0]:.6f} {uv[1]:.6f}\n")
        if has_n:
            for n in normals:
                f.write(f"vn {n[0]:.6f} {n[1]:.6f} {n[2]:.6f}\n")
        for a, b, c in faces:
            ia, ib, ic = int(a) + 1, int(b) + 1, int(c) + 1
            if has_uv and has_n:
                f.write(f"f {ia}/{ia}/{ia} {ib}/{ib}/{ib} {ic}/{ic}/{ic}\n")
            elif has_uv:
                f.write(f"f {ia}/{ia} {ib}/{ib} {ic}/{ic}\n")
            elif has_n:
                f.write(f"f {ia}//{ia} {ib}//{ib} {ic}//{ic}\n")
            else:
                f.write(f"f {ia} {ib} {ic}\n")


def _pad4(buf: bytes) -> bytes:
    rem = len(buf) % 4
    return buf if rem == 0 else buf + b"\x00" * (4 - rem)


def write_metahuman_glb(
    out_glb_path: str,
    conform_obj_path: str,
    base_color_png: Optional[str] = None,
    normal_gl_png: Optional[str] = None,
    orm_png: Optional[str] = None,
    scale_to_meters: float = 0.01,
) -> dict:
    """将严格拓扑 MetaHuman OBJ 与重烘 PBR 贴图打包为映纹工坊直用 GLB 2.0（米为单位、底部居中、v_gltf = 1 - v_obj）。"""
    parsed = parse_template_obj_structure(conform_obj_path)
    pos_cm = parsed["positions"].astype(np.float64)
    uv_obj = parsed["uvs"].astype(np.float32)
    face_v = parsed["face_v"]
    face_vt = parsed["face_vt"]

    # 转换到米单位并居中到底部归零附近（方便 Three.js 视口展示，不影响 Conform OBJ 的厘米世界坐标）
    pos_m = pos_cm * float(scale_to_meters)
    cx = 0.5 * (pos_m[:, 0].min() + pos_m[:, 0].max())
    cz = 0.5 * (pos_m[:, 2].min() + pos_m[:, 2].max())
    y_min = pos_m[:, 1].min()
    pos_m = pos_m - np.array([cx, y_min, cz], dtype=np.float64)

    pt_normals = compute_smooth_point_normals(pos_m.astype(np.float32), face_v)

    # 按 (v_idx, vt_idx) 唯一拆点以完整保留 MetaHuman UV 接缝，避免跨接缝拉伸
    corner_v = face_v.reshape(-1)
    corner_vt = face_vt.reshape(-1)
    keys = corner_v.astype(np.int64) * 100000 + corner_vt.astype(np.int64)
    uniq_keys, first_occ, inv = np.unique(keys, return_index=True, return_inverse=True)

    uv_gltf = np.stack([uv_obj[:, 0], 1.0 - uv_obj[:, 1]], axis=1).astype(np.float32)
    out_pos = pos_m[corner_v[first_occ]].astype(np.float32)
    out_nrm = pt_normals[corner_v[first_occ]].astype(np.float32)
    out_uv = uv_gltf[corner_vt[first_occ]].astype(np.float32)

    quads = inv.reshape(-1, 4).astype(np.uint32)
    tri_a = quads[:, [0, 1, 2]]
    tri_b = quads[:, [0, 2, 3]]
    tri_idx = np.concatenate([tri_a, tri_b], axis=0).reshape(-1).astype(np.uint32)

    bin_chunks: List[bytes] = []
    buffer_views: List[dict] = []
    accessors: List[dict] = []
    byte_cursor = 0

    def add_bv(raw: bytes, target: Optional[int] = None) -> int:
        nonlocal byte_cursor
        aligned = _pad4(raw)
        bv = {"buffer": 0, "byteOffset": byte_cursor, "byteLength": len(raw)}
        if target is not None:
            bv["target"] = target
        buffer_views.append(bv)
        bin_chunks.append(aligned)
        byte_cursor += len(aligned)
        return len(buffer_views) - 1

    bv_pos = add_bv(out_pos.tobytes(), 34962)
    bv_nrm = add_bv(out_nrm.tobytes(), 34962)
    bv_uv = add_bv(out_uv.tobytes(), 34962)
    bv_idx = add_bv(tri_idx.tobytes(), 34963)

    acc_pos = len(accessors)
    accessors.append({
        "bufferView": bv_pos,
        "componentType": 5126,
        "count": int(len(out_pos)),
        "type": "VEC3",
        "min": [float(x) for x in out_pos.min(axis=0)],
        "max": [float(x) for x in out_pos.max(axis=0)],
    })
    acc_nrm = len(accessors)
    accessors.append({
        "bufferView": bv_nrm,
        "componentType": 5126,
        "count": int(len(out_nrm)),
        "type": "VEC3",
    })
    acc_uv = len(accessors)
    accessors.append({
        "bufferView": bv_uv,
        "componentType": 5126,
        "count": int(len(out_uv)),
        "type": "VEC2",
    })
    acc_idx = len(accessors)
    accessors.append({
        "bufferView": bv_idx,
        "componentType": 5125,
        "count": int(len(tri_idx)),
        "type": "SCALAR",
    })

    images: List[dict] = []
    textures: List[dict] = []

    def add_png_texture(png_path: Optional[str]) -> Optional[int]:
        if not png_path or not os.path.isfile(png_path):
            return None
        with open(png_path, "rb") as pf:
            raw_png = pf.read()
        bv_img = add_bv(raw_png)
        img_i = len(images)
        images.append({"bufferView": bv_img, "mimeType": "image/png"})
        tex_i = len(textures)
        textures.append({"sampler": 0, "source": img_i})
        return tex_i

    bc_tex = add_png_texture(base_color_png)
    nm_tex = add_png_texture(normal_gl_png)
    orm_tex = add_png_texture(orm_png)

    pbr_mat: dict = {
        "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
        "metallicFactor": 0.0,
        "roughnessFactor": 0.45 if orm_tex is None else 1.0,
    }
    if bc_tex is not None:
        pbr_mat["baseColorTexture"] = {"index": bc_tex}
    if orm_tex is not None:
        pbr_mat["metallicRoughnessTexture"] = {"index": orm_tex}

    material: dict = {
        "name": "MetaHuman_Head_Skin",
        "pbrMetallicRoughness": pbr_mat,
        "doubleSided": False,
    }
    if nm_tex is not None:
        material["normalTexture"] = {"index": nm_tex}
    if orm_tex is not None:
        material["occlusionTexture"] = {"index": orm_tex, "strength": 1.0}

    bin_blob = b"".join(bin_chunks)
    gltf = {
        "asset": {"version": "2.0", "generator": "YingwenWorkbench-MetaHuman-Houdini"},
        "scene": 0,
        "scenes": [{"name": "Scene", "nodes": [0]}],
        "nodes": [{"name": "MetaHuman_Head_Conform", "mesh": 0}],
        "meshes": [
            {
                "name": "MetaHuman_Head_Conform",
                "primitives": [
                    {
                        "attributes": {
                            "POSITION": acc_pos,
                            "NORMAL": acc_nrm,
                            "TEXCOORD_0": acc_uv,
                        },
                        "indices": acc_idx,
                        "material": 0,
                        "mode": 4,
                    }
                ],
            }
        ],
        "materials": [material],
        "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}] if textures else [],
        "textures": textures,
        "images": images,
        "buffers": [{"byteLength": len(bin_blob)}],
        "bufferViews": buffer_views,
        "accessors": accessors,
    }

    json_bytes = json.dumps(gltf, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    while len(json_bytes) % 4 != 0:
        json_bytes += b" "

    total_length = 12 + 8 + len(json_bytes) + 8 + len(bin_blob)
    os.makedirs(os.path.dirname(os.path.abspath(out_glb_path)), exist_ok=True)
    with open(out_glb_path, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, total_length))
        f.write(struct.pack("<II", len(json_bytes), 0x4E4F534A))
        f.write(json_bytes)
        f.write(struct.pack("<II", len(bin_blob), 0x004E4942))
        f.write(bin_blob)

    return {
        "vertexCount": int(len(out_pos)),
        "triangleCount": int(len(tri_idx) // 3),
        "hasBaseColor": bc_tex is not None,
        "hasNormal": nm_tex is not None,
        "hasORM": orm_tex is not None,
    }
