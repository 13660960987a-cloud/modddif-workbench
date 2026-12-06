"""Houdini 20.5 MetaHuman 拓扑与贴图自动转换引擎 CLI 入口。"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import traceback

# 将父级 scripts 目录加入模块查找路径，保证在任意工作目录运行 hython 均能正确导入
_ENGINE_DIR = os.path.dirname(os.path.abspath(__file__))
_SCRIPTS_DIR = os.path.dirname(_ENGINE_DIR)
if _SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, _SCRIPTS_DIR)

from metahuman_engine.auto_align_landmarks import prepare_target_and_landmarks
from metahuman_engine.glb_io import write_metahuman_glb
from metahuman_engine.houdini_transfer import load_mesh_via_houdini, run_houdini_topotransfer
from metahuman_engine.template_data import find_template_obj
from metahuman_engine.texture_baker import bake_metahuman_textures
from metahuman_engine.texture_repair import backup_raw_maps, normalize_repair_options, repair_metahuman_textures


def emit_progress(step: str, percent: int, message: str) -> None:
    """向标准输出打印结构化进度行，供 Node 桥接进程实时解析。"""
    payload = {"step": step, "percent": int(percent), "message": message}
    print(f"PROGRESS_JSON:{json.dumps(payload, ensure_ascii=False)}", flush=True)


def parse_args(argv=None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="将 Tripo3D / 扫描头模自动转换为 UE5 MetaHuman 严格拓扑与 4K PBR 贴图。")
    parser.add_argument("--input", required=True, help="输入头模路径 (.glb / .obj / .fbx)")
    parser.add_argument("--out-dir", required=True, help="输出目录")
    parser.add_argument("--template", default=None, help="可选：自定义官方 mean.obj 路径")
    parser.add_argument("--resolution", type=int, default=2048, choices=[1024, 2048, 4096], help="重烘贴图分辨率")
    parser.add_argument("--yaw-deg", type=float, default=None, help="可选：绕 Y 轴正面朝向角（缺省自动检测）")
    parser.add_argument("--separate-eyes-protect", default="1", help="启用眼球/眼窝保护 (1/0)")
    parser.add_argument("--smooth-brows", type=float, default=0.35, help="眉弓与上眼睑预平滑强度 (0.0~1.0)")
    parser.add_argument("--snap-strength", type=float, default=0.92, help="面部自由皮肤贴合强度 (0.0~1.0)")
    parser.add_argument("--iterations", type=int, default=16, help="TopoTransfer 求解迭代次数 (8~28)")
    parser.add_argument("--save-hip", default="1", help="是否同时保存可编辑 .hip 工程 (1/0)")
    parser.add_argument("--landmarks-json", default=None, help="可选：覆盖或微调的 3D 地标 JSON 路径")
    parser.add_argument("--repair-json", default="{}", help="转换后贴图修复参数 JSON")
    return parser.parse_args(argv)


def _as_bool(v) -> bool:
    return str(v).strip().lower() in ("1", "true", "yes", "on")


def main(argv=None) -> int:
    args = parse_args(argv)
    t_start = time.time()
    out_dir = os.path.abspath(args.out_dir)
    work_dir = os.path.join(out_dir, "_work")
    os.makedirs(out_dir, exist_ok=True)
    os.makedirs(work_dir, exist_ok=True)

    try:
        emit_progress("init", 5, "正在定位官方 MetaHuman 标准模板…")
        template_obj = find_template_obj(args.template)

        custom_lm = None
        if args.landmarks_json and os.path.isfile(args.landmarks_json):
            with open(args.landmarks_json, "r", encoding="utf-8") as lf:
                custom_lm = json.load(lf)

        emit_progress("clean_align", 18, "正在清洗眼球/睫毛/碎片、自动校准正面与提取 45 个五官地标…")
        prep = prepare_target_and_landmarks(
            input_path=os.path.abspath(args.input),
            work_dir=work_dir,
            yaw_deg=args.yaw_deg,
            separate_eyes_protect=_as_bool(args.separate_eyes_protect),
            smooth_brows=float(args.smooth_brows),
            custom_landmarks=custom_lm,
            houdini_load_mesh_fn=load_mesh_via_houdini,
        )

        emit_progress("topotransfer", 45, "正在 Houdini 20.5 中执行 MetaHuman 拓扑迁移与严格点序对齐…")
        transfer = run_houdini_topotransfer(
            template_obj_path=template_obj,
            prep=prep,
            out_dir=out_dir,
            snap_strength=float(args.snap_strength),
            iterations=int(args.iterations),
            save_hip=_as_bool(args.save_hip),
        )

        emit_progress("bake_textures", 72, f"正在 VEX 多线程重烘焙 {args.resolution}×{args.resolution} 全套 PBR 贴图与眼窝去黑边修补…")
        bake = bake_metahuman_textures(
            conform_obj_path=transfer["conform_obj"],
            prep=prep,
            hop_arr=transfer["hop_arr"],
            rigid_arr=transfer["rigid_arr"],
            out_dir=out_dir,
            resolution=int(args.resolution),
        )

        # 先无损备份未修复原图到 _work/raw_maps，支持后续非破坏性反复调整贴图修复参数
        raw_maps_dir = os.path.join(work_dir, "raw_maps")
        backup_raw_maps(out_dir, raw_maps_dir)

        repair_opts_raw = {}
        if getattr(args, "repair_json", None):
            try:
                repair_opts_raw = json.loads(args.repair_json)
            except Exception:
                repair_opts_raw = {}
        repair_opts = normalize_repair_options(repair_opts_raw)
        if repair_opts["enabled"]:
            emit_progress("repair_textures", 85, "正在执行 MetaHuman 贴图后处理修复（颈根无缝 / 眼睑净化 / 眉唇修整）…")
            repair_report = repair_metahuman_textures(raw_dir=raw_maps_dir, out_dir=out_dir, options=repair_opts)
        else:
            repair_report = {
                "enabled": False,
                "elapsedSec": 0.0,
                "appliedSteps": [],
                "browSymDirectionUsed": None,
                "negZNormalPixels": bake["negZNormalPixels"],
                "options": repair_opts,
            }

        emit_progress("pack_glb", 93, "正在打包可直接载入映纹工坊的 MetaHuman GLB 模型…")
        out_glb = os.path.join(out_dir, "MetaHuman_Head_Workbench.glb")
        glb_info = write_metahuman_glb(
            out_glb_path=out_glb,
            conform_obj_path=transfer["conform_obj"],
            base_color_png=os.path.join(out_dir, "BaseColor.png"),
            normal_gl_png=os.path.join(out_dir, "Normal_GL.png"),
            orm_png=os.path.join(out_dir, "ORM.png"),
        )

        elapsed = round(time.time() - t_start, 2)
        manifest = {
            "ok": True,
            "elapsedSec": elapsed,
            "inputFile": os.path.basename(args.input),
            "templateObj": template_obj,
            "yawDegUsed": prep["yaw_deg_used"],
            "scaleToCm": round(prep["scale_to_cm"], 3),
            "solidEyesMode": prep["solid_eyes_mode"],
            "cleaning": prep["stats"],
            "topology": transfer["topology_check"],
            "fitMetrics": transfer["fit_metrics"],
            "textures": {
                "resolution": bake["resolution"],
                "validUvPixels": bake["validUvPixels"],
                "repairedBlindPixels": bake["repairedBlindPixels"],
                "negZNormalPixels": repair_report.get("negZNormalPixels", bake["negZNormalPixels"]),
            },
            "repair": {k: v for k, v in repair_report.items() if k != "files"},
            "glb": glb_info,
            "artifacts": {
                "workbenchGlb": "MetaHuman_Head_Workbench.glb",
                "conformObj": "MetaHuman_Head_Conform.obj",
                "conformFbx": "MetaHuman_Head_Conform.fbx" if transfer["conform_fbx"] else None,
                "hipFile": "MetaHuman_TopoTransfer.hip" if transfer["hip_file"] else None,
                "baseColor": "BaseColor.png",
                "normalGL": "Normal_GL.png",
                "normalDX": "Normal_DX.png",
                "orm": "ORM.png",
                "roughness": "Roughness.png",
                "metallic": "Metallic.png",
            },
        }
        manifest_path = os.path.join(out_dir, "manifest.json")
        with open(manifest_path, "w", encoding="utf-8") as mf:
            json.dump(manifest, mf, ensure_ascii=False, indent=2)

        emit_progress("done", 100, f"转换完成（用时 {elapsed}s）：严格对齐 24,049 点 MetaHuman 拓扑！")
        return 0
    except Exception as exc:
        err_payload = {
            "ok": False,
            "error": str(exc),
            "trace": traceback.format_exc(limit=4),
        }
        print(f"ERROR_JSON:{json.dumps(err_payload, ensure_ascii=False)}", file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
