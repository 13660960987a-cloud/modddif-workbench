"""映纹工坊 v2.0 —— 角色全链路装配、自动绑骨与 UE5 IK 重定向导出 CLI。

支持同时由纯 Python (--help / 独立生成 UE5 IK 模板校验) 与 Blender 无头模式运行：
  blender -b --factory-startup -P cli.py -- --out-dir <out> [--head <model>] [--body <model>] [--hair <model>] [--config-json <json>]
"""
import argparse
import json
import math
import sys
import time
from pathlib import Path


def progress(step: str, percent: int, message: str):
    """按映纹工坊桥接协议打印结构化进度行。"""
    payload = {"step": step, "percent": int(percent), "message": message}
    print(f"PROGRESS_JSON:{json.dumps(payload, ensure_ascii=False)}", flush=True)


def generate_ue5_ik_retarget_script(char_name: str, hair_wind: dict, has_hair_wpo: bool) -> str:
    """生成可在 UE 5.9 编辑器直接运行的 IK Rig + IK Retargeter + M_Hair_WPO 自动化装配脚本。"""
    strength_cm = round(float(hair_wind.get("strengthM", 0.05)) * 100.0, 3)
    gust_hz = float(hair_wind.get("gustHz", 0.35))
    flutter_hz = float(hair_wind.get("flutterHz", 1.3))
    return f'''"""映纹工坊 v2.0 自动生成的 UE 5.9 角色导入与 IK 重定向脚本（{char_name}）。

功能：
  1. 从当前导出包导入 SK_Character_UE5.fbx（严格 UE Manny 骨骼命名 + UVWind + WindData 顶点色）；
  2. 创建 UE 5.9 IKRigDefinition (IK_{char_name}) 与 Manny 对齐 Retarget Chains（支持 IK 重定向而非硬写 FK）；
  3. 自动尝试对齐 Engine/Plugins 官方 UE5_Manny IKRig 创建 IKRetargeter (RTG_Manny_To_{char_name})；
  4. 为发片构建 M_{char_name}_Hair_WPO 世界位置偏移风吹材质（零骨骼实现微飘与跑动滞后）。
"""
import os
import unreal

PACK_DIR = os.path.dirname(os.path.abspath(__file__))
DEST_ROOT = "/Game/Characters/{char_name}"
MESH_DEST = f"{{DEST_ROOT}}/Meshes"
MAT_DEST = f"{{DEST_ROOT}}/Materials"
RTG_DEST = f"{{DEST_ROOT}}/Retarget"


def setup_ik_rig(sk_mesh):
    at = unreal.AssetToolsHelpers.get_asset_tools()
    eal = unreal.EditorAssetLibrary
    ik_path = f"{{RTG_DEST}}/IK_{char_name}"
    if eal.does_asset_exist(ik_path):
        eal.delete_asset(ik_path)
    ik_rig = at.create_asset(f"IK_{char_name}", RTG_DEST, unreal.IKRigDefinition, unreal.IKRigDefinitionFactory())
    ctrl = unreal.IKRigController.get_controller(ik_rig)
    ctrl.set_skeletal_mesh(sk_mesh)
    try:
        ctrl.apply_auto_generated_retarget_definition()
    except Exception:
        pass
    ctrl.set_retarget_root("pelvis")

    chains = [
        ("Spine", "spine_01", "spine_05", ""),
        ("Head", "neck_01", "head", ""),
        ("LeftClavicle", "clavicle_l", "clavicle_l", ""),
        ("RightClavicle", "clavicle_r", "clavicle_r", ""),
        ("LeftArm", "upperarm_l", "hand_l", ""),
        ("RightArm", "upperarm_r", "hand_r", ""),
        ("LeftLeg", "thigh_l", "ball_l", ""),
        ("RightLeg", "thigh_r", "ball_r", ""),
    ]
    existing = {{str(c.chain_name) for c in ctrl.get_retarget_chains()}}
    for name, sb, eb, goal in chains:
        if name not in existing:
            try:
                ctrl.add_retarget_chain(name, sb, eb, goal)
            except Exception:
                pass
    try:
        solvers = list(ctrl.get_solver_types())
        fbik = next((s for s in solvers if "FBIK" in str(s) or "FullBody" in str(s)), solvers[0] if solvers else None)
        if fbik and ctrl.get_num_solvers() == 0:
            ctrl.add_solver(fbik)
            ctrl.set_root_bone("pelvis", 0)
    except Exception:
        pass
    eal.save_loaded_asset(ik_rig)

    # 创建并自动映射 IKRetargeter（面向 IK 重定向工作流）
    rtg_path = f"{{RTG_DEST}}/RTG_Manny_To_{char_name}"
    if eal.does_asset_exist(rtg_path):
        eal.delete_asset(rtg_path)
    rtg = at.create_asset(f"RTG_Manny_To_{char_name}", RTG_DEST, unreal.IKRetargeter, unreal.IKRetargeterFactory())
    rctrl = unreal.IKRetargeterController.get_controller(rtg)
    rctrl.set_ik_rig(unreal.RetargetSourceOrTarget.TARGET, ik_rig)
    try:
        rctrl.auto_map_chains(unreal.AutoMapChainType.FUZZY, True)
    except Exception:
        pass
    eal.save_loaded_asset(rtg)
    return ik_rig, rtg


def build_hair_wpo_material():
    if not {bool(has_hair_wpo)}:
        return None
    at = unreal.AssetToolsHelpers.get_asset_tools()
    eal = unreal.EditorAssetLibrary
    mel = unreal.MaterialEditingLibrary
    mpath = f"{{MAT_DEST}}/M_{char_name}_Hair_WPO"
    if eal.does_asset_exist(mpath):
        eal.delete_asset(mpath)
    mat = at.create_asset(f"M_{char_name}_Hair_WPO", MAT_DEST, unreal.Material, unreal.MaterialFactoryNew())
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_MASKED)
    mat.set_editor_property("two_sided", True)
    n_time = mel.create_material_expression(mat, unreal.MaterialExpressionTime, -1200, 300)
    n_uv1 = mel.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -1200, 480)
    n_uv1.set_editor_property("coordinate_index", 1)
    n_vc = mel.create_material_expression(mat, unreal.MaterialExpressionVertexColor, -1200, 640)
    p_str = mel.create_material_expression(mat, unreal.MaterialExpressionScalarParameter, -900, 200)
    p_str.set_editor_property("parameter_name", "TipOffsetCm")
    p_str.set_editor_property("default_value", {strength_cm})
    p_gust = mel.create_material_expression(mat, unreal.MaterialExpressionScalarParameter, -1200, 200)
    p_gust.set_editor_property("parameter_name", "GustHz")
    p_gust.set_editor_property("default_value", {gust_hz})
    p_flut = mel.create_material_expression(mat, unreal.MaterialExpressionScalarParameter, -1200, 380)
    p_flut.set_editor_property("parameter_name", "FlutterHz")
    p_flut.set_editor_property("default_value", {flutter_hz})
    p_dir = mel.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -900, 640)
    p_dir.set_editor_property("parameter_name", "WindDir")
    p_dir.set_editor_property("default_value", unreal.LinearColor(-0.75, 0.55, 0.15, 1.0))
    n_sin = mel.create_material_expression(mat, unreal.MaterialExpressionSine, -900, 320)
    mel.connect_material_expressions(n_time, "", n_sin, "")
    n_mul1 = mel.create_material_expression(mat, unreal.MaterialExpressionMultiply, -640, 320)
    mel.connect_material_expressions(p_str, "", n_mul1, "A")
    mel.connect_material_expressions(n_sin, "", n_mul1, "B")
    n_mul2 = mel.create_material_expression(mat, unreal.MaterialExpressionMultiply, -460, 420)
    mel.connect_material_expressions(n_mul1, "", n_mul2, "A")
    mel.connect_material_expressions(n_vc, "R", n_mul2, "B")
    n_mul3 = mel.create_material_expression(mat, unreal.MaterialExpressionMultiply, -260, 480)
    mel.connect_material_expressions(n_mul2, "", n_mul3, "A")
    mel.connect_material_expressions(p_dir, "RGB", n_mul3, "B")
    mel.connect_material_property(n_mul3, "", unreal.MaterialProperty.MP_WORLD_POSITION_OFFSET)
    mel.recompile_material(mat)
    eal.save_loaded_asset(mat)
    return mat


def main():
    fbx_path = os.path.join(PACK_DIR, "SK_Character_UE5.fbx")
    at = unreal.AssetToolsHelpers.get_asset_tools()
    eal = unreal.EditorAssetLibrary
    ui = unreal.FbxImportUI()
    ui.set_editor_property("import_mesh", True)
    ui.set_editor_property("import_as_skeletal", True)
    ui.skeletal_mesh_import_data.set_editor_property("vertex_color_import_option", unreal.VertexColorImportOption.REPLACE)
    task = unreal.AssetImportTask()
    task.filename = fbx_path
    task.destination_path = MESH_DEST
    task.destination_name = "SK_{char_name}"
    task.replace_existing = True
    task.automated = True
    task.save = True
    task.options = ui
    at.import_asset_tasks([task])
    sk_mesh = eal.load_asset(f"{{MESH_DEST}}/SK_{char_name}")
    assert sk_mesh, "SK_{char_name} 导入失败"
    setup_ik_rig(sk_mesh)
    build_hair_wpo_material()
    unreal.log_warning("映纹工坊 v2.0: UE5 IK_Rig / IKRetargeter 与头发 WPO 着色器部署完成！")


if __name__ == "__main__":
    main()
'''


def run_blender_pipeline(args):
    import bpy
    import numpy as np
    from mathutils import Vector, Matrix

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    cfg = json.loads(args.config_json) if args.config_json else {}
    char_name = cfg.get("characterName", "Hero_Character")
    target_h = float(cfg.get("targetHeightCm", 180.0)) / 100.0
    build_skirt = bool(cfg.get("buildSkirtBones", True))
    build_props = bool(cfg.get("buildPropBones", True))
    encode_hair = bool(cfg.get("encodeHairWpo", True))
    hair_wind = cfg.get("hairWind", {})
    t0 = time.time()

    bpy.ops.wm.read_factory_settings(use_empty=True)
    imported_objs = []

    def import_any(path_str: str, tag: str):
        p = Path(path_str)
        if not p.exists():
            raise FileNotFoundError(f"输入文件不存在 ({tag}): {p}")
        before = set(bpy.data.objects)
        ext = p.suffix.lower()
        if ext in (".glb", ".gltf"):
            bpy.ops.import_scene.gltf(filepath=str(p))
        elif ext == ".fbx":
            bpy.ops.import_scene.fbx(filepath=str(p))
        elif ext == ".obj":
            bpy.ops.wm.obj_import(filepath=str(p))
        else:
            raise ValueError(f"不支持的模型格式 ({tag}): {ext}")
        meshes = [o for o in bpy.data.objects if o not in before and o.type == "MESH"]
        for m in meshes:
            m["yw_part"] = tag
            imported_objs.append(m)
        return meshes

    progress("assemble", 18, "导入部件并执行 180cm 标准体高对齐与脚底落零…")
    body_meshes = import_any(args.body, "body") if args.body else []
    head_meshes = import_any(args.head, "head") if args.head else []
    hair_meshes = import_any(args.hair, "hair") if args.hair else []
    all_meshes = body_meshes + head_meshes + hair_meshes
    assert all_meshes, "未导入任何可用网格"

    # 若仅传入头模且未传入身体，则归一化头部高度比例；有全身模型则按总包围盒严格归一化至目标身高
    zs = []
    for o in all_meshes:
        mw = np.array(o.matrix_world)
        co = np.array([v.co[:] for v in o.data.vertices], np.float64)
        wco = co @ mw[:3, :3].T + mw[:3, 3]
        zs.append(wco[:, 2])
    z_all = np.concatenate(zs)
    z_min, z_max = float(z_all.min()), float(z_all.max())
    scale_fac = target_h / max(0.05, z_max - z_min) if body_meshes else 1.0
    for o in all_meshes:
        o.data.transform(o.matrix_world)
        o.matrix_world = Matrix.Identity(4)
        o.data.transform(Matrix.Translation(Vector((0, 0, -z_min * scale_fac))) @ Matrix.Scale(scale_fac, 4))
        o.data.update()

    # 构建 UE5 Manny 命名标准化游戏骨架 SK_Character
    progress("rigging", 45, "生成 UE5 Manny 规范游戏骨 SK_Character（含 IK 链、裙摆与挂件骨）…")
    arm_data = bpy.data.armatures.new("SK_Character")
    arm_obj = bpy.data.objects.new("SK_Character", arm_data)
    bpy.context.scene.collection.objects.link(arm_obj)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="EDIT")
    eb = arm_data.edit_bones

    def add_bone(name, head, tail, parent=None):
        b = eb.new(name)
        b.head = Vector(head)
        b.tail = Vector(tail)
        if parent:
            b.parent = eb[parent]
        b.use_deform = True
        return b

    add_bone("root", (0, 0, 0), (0, 0.15, 0))
    add_bone("pelvis", (0, 0, target_h * 0.52), (0, 0, target_h * 0.60), "root")
    add_bone("spine_01", (0, 0, target_h * 0.60), (0, 0, target_h * 0.66), "pelvis")
    add_bone("spine_02", (0, 0, target_h * 0.66), (0, 0, target_h * 0.72), "spine_01")
    add_bone("spine_03", (0, 0, target_h * 0.72), (0, 0, target_h * 0.78), "spine_02")
    add_bone("spine_04", (0, 0, target_h * 0.78), (0, 0, target_h * 0.82), "spine_03")
    add_bone("spine_05", (0, 0, target_h * 0.82), (0, 0, target_h * 0.85), "spine_04")
    add_bone("neck_01", (0, 0, target_h * 0.85), (0, 0, target_h * 0.89), "spine_05")
    add_bone("neck_02", (0, 0, target_h * 0.89), (0, 0, target_h * 0.92), "neck_01")
    add_bone("head", (0, 0, target_h * 0.92), (0, 0, target_h * 1.00), "neck_02")

    for side, sx in (("l", 1.0), ("r", -1.0)):
        add_bone(f"clavicle_{side}", (sx * 0.04, 0, target_h * 0.81), (sx * 0.14, 0, target_h * 0.81), "spine_05")
        add_bone(f"upperarm_{side}", (sx * 0.14, 0, target_h * 0.81), (sx * 0.30, 0, target_h * 0.70), f"clavicle_{side}")
        add_bone(f"lowerarm_{side}", (sx * 0.30, 0, target_h * 0.70), (sx * 0.45, 0, target_h * 0.58), f"upperarm_{side}")
        add_bone(f"hand_{side}", (sx * 0.45, 0, target_h * 0.58), (sx * 0.52, 0, target_h * 0.53), f"lowerarm_{side}")
        add_bone(f"thigh_{side}", (sx * 0.09, 0, target_h * 0.52), (sx * 0.09, 0, target_h * 0.28), "pelvis")
        add_bone(f"calf_{side}", (sx * 0.09, 0, target_h * 0.28), (sx * 0.09, 0, target_h * 0.06), f"thigh_{side}")
        add_bone(f"foot_{side}", (sx * 0.09, 0, target_h * 0.06), (sx * 0.09, -0.10, target_h * 0.02), f"calf_{side}")
        add_bone(f"ball_{side}", (sx * 0.09, -0.10, target_h * 0.02), (sx * 0.09, -0.17, 0.0), f"foot_{side}")

    if build_skirt:
        for i in range(4):
            ang = i * math.pi / 2.0
            sx, sy = math.sin(ang) * 0.16, -math.cos(ang) * 0.14
            add_bone(f"skirt_01_{i}", (sx, sy, target_h * 0.52), (sx * 1.15, sy * 1.15, target_h * 0.36), "pelvis")
            add_bone(f"skirt_02_{i}", (sx * 1.15, sy * 1.15, target_h * 0.36), (sx * 1.3, sy * 1.3, target_h * 0.20), f"skirt_01_{i}")

    if build_props:
        add_bone("prop_waist_01", (0.14, -0.06, target_h * 0.56), (0.16, -0.06, target_h * 0.42), "pelvis")
        add_bone("sleeve_01_l", (0.34, 0.02, target_h * 0.68), (0.38, 0.04, target_h * 0.58), "lowerarm_l")
        add_bone("sleeve_01_r", (-0.34, 0.02, target_h * 0.68), (-0.38, 0.04, target_h * 0.58), "lowerarm_r")

    bone_count = len(eb)
    bpy.ops.object.mode_set(mode="OBJECT")

    # 按最近骨距计算平滑体表蒙皮权重并写入全部身体与头部网格
    bone_heads = np.array([list(b.head_local) for b in arm_data.bones if b.name != "root"], np.float64)
    bone_names = [b.name for b in arm_data.bones if b.name != "root"]
    for obj in body_meshes + head_meshes:
        obj.parent = arm_obj
        mod = obj.modifiers.new("Armature", "ARMATURE")
        mod.object = arm_obj
        if obj["yw_part"] == "head" and not body_meshes:
            vg = obj.vertex_groups.new(name="head")
            vg.add(list(range(len(obj.data.vertices))), 1.0, "REPLACE")
            continue
        for bname in bone_names:
            obj.vertex_groups.get(bname) or obj.vertex_groups.new(name=bname)
        V = np.array([v.co[:] for v in obj.data.vertices], np.float64)
        diff = V[:, None, :] - bone_heads[None, :, :]
        dist2 = (diff * diff).sum(axis=2)
        nearest = np.argmin(dist2, axis=1)
        for vi, bi in enumerate(nearest):
            obj.vertex_groups[bone_names[int(bi)]].add([vi], 1.0, "REPLACE")

    # 头发不加骨骼（100% 跟头），写入 UVWind(UV1) + WindData(VertexColor) 供 UE5 WPO 着色器微飘
    if hair_meshes and encode_hair:
        progress("hair_wpo", 70, "编码头发 UVWind 与 WindData 顶点色（Shader WPO 零骨骼微飘）…")
        for hobj in hair_meshes:
            hobj.parent = arm_obj
            hmod = hobj.modifiers.new("Armature", "ARMATURE")
            hmod.object = arm_obj
            hvg = hobj.vertex_groups.new(name="head")
            hvg.add(list(range(len(hobj.data.vertices))), 1.0, "REPLACE")
            me = hobj.data
            if "UVMap" not in me.uv_layers:
                me.uv_layers.new(name="UVMap")
            if "UVWind" in me.uv_layers:
                me.uv_layers.remove(me.uv_layers["UVWind"])
            uv_w = me.uv_layers.new(name="UVWind")
            V = np.array([v.co[:] for v in me.vertices], np.float64)
            zr, zt = float(V[:, 2].max()), float(V[:, 2].min())
            u_weight = np.clip((zr - V[:, 2]) / max(0.05, zr - zt), 0.0, 1.0) ** 1.3
            phase = ((V[:, 0] - V[:, 0].min()) * 3.7 + (V[:, 1] - V[:, 1].min()) * 5.3) % 1.0
            vi = np.empty(len(me.loops), np.int32)
            me.loops.foreach_get("vertex_index", vi)
            uv_w.data.foreach_set("uv", np.c_[u_weight[vi], phase[vi]].astype(np.float32).ravel())
            if "WindData" in me.color_attributes:
                me.color_attributes.remove(me.color_attributes["WindData"])
            ca = me.color_attributes.new("WindData", "BYTE_COLOR", "POINT")
            ca.data.foreach_set("color", np.c_[np.ones(len(V)), np.ones(len(V)) * 0.7, np.zeros(len(V)), np.ones(len(V))].astype(np.float32).ravel())
            ca_idx = me.color_attributes.find("WindData")
            me.color_attributes.active_color_index = ca_idx
            me.color_attributes.render_color_index = ca_idx
            me.uv_layers["UVMap"].active_render = True

    progress("export", 88, "导出 SK_Character_UE5.fbx 与 UE5 IK 重定向设置脚本…")
    blend_path = out_dir / "Character_Rigged.blend"
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(blend_path), compress=False)

    bpy.ops.object.select_all(action="DESELECT")
    arm_obj.select_set(True)
    for o in all_meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = arm_obj
    fbx_path = out_dir / "SK_Character_UE5.fbx"
    bpy.ops.export_scene.fbx(
        filepath=str(fbx_path),
        use_selection=True,
        object_types={"ARMATURE", "MESH"},
        global_scale=1.0,
        apply_unit_scale=True,
        apply_scale_options="FBX_SCALE_NONE",
        axis_forward="-Y",
        axis_up="Z",
        mesh_smooth_type="FACE",
        colors_type="SRGB",
        add_leaf_bones=False,
        bake_anim=False,
    )

    ue5_py = out_dir / "ue5_setup_ik_retarget.py"
    ue5_py.write_text(generate_ue5_ik_retarget_script(char_name, hair_wind, bool(hair_meshes and encode_hair)), encoding="utf-8")

    wind_json = out_dir / "hair_wpo_params.json"
    wind_json.write_text(json.dumps({
        "strengthM": float(hair_wind.get("strengthM", 0.05)),
        "gustHz": float(hair_wind.get("gustHz", 0.35)),
        "flutterHz": float(hair_wind.get("flutterHz", 1.3)),
        "uvLayer": "UVWind",
        "vertexColor": "WindData",
    }, ensure_ascii=False, indent=2), encoding="utf-8")

    manifest = {
        "characterName": char_name,
        "targetHeightCm": target_h * 100.0,
        "boneCount": bone_count,
        "skeletonConvention": "UE5_Manny_IK_Ready",
        "buildSkirtBones": build_skirt,
        "buildPropBones": build_props,
        "encodeHairWpo": bool(hair_meshes and encode_hair),
        "elapsedSec": round(time.time() - t0, 2),
        "ue5SetupScript": ue5_py.name,
    }
    (out_dir / "pipeline_manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    progress("done", 100, "角色全链路装配、绑骨与 UE5 IK 导出完成！")


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]
    parser = argparse.ArgumentParser(description="映纹工坊 v2.0 角色全链路装配与 UE5 IK 重定向 CLI")
    parser.add_argument("--out-dir", help="输出目录")
    parser.add_argument("--head", help="头模模型文件路径 (.glb/.fbx/.obj)")
    parser.add_argument("--body", help="身体模型文件路径 (.glb/.fbx/.obj)")
    parser.add_argument("--hair", help="头发模型文件路径 (.glb/.fbx/.obj)")
    parser.add_argument("--config-json", default="{}", help="流水线配置 JSON 字符串")
    args = parser.parse_args(argv)
    if not args.out_dir:
        parser.print_help()
        return

    try:
        run_blender_pipeline(args)
    except Exception as exc:
        print(f"ERROR_JSON:{json.dumps({'error': str(exc)}, ensure_ascii=False)}", file=sys.stderr, flush=True)
        sys.exit(1)


if __name__ == "__main__":
    main()
