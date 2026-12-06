"""MetaHuman 转换后秒级独立贴图修复 CLI 入口（无需重跑拓扑迁移，直接从无损底图重修并更新 GLB）。"""

from __future__ import annotations

import argparse
import json
import os
import sys
import traceback

_ENGINE_DIR = os.path.dirname(os.path.abspath(__file__))
_SCRIPTS_DIR = os.path.dirname(_ENGINE_DIR)
if _SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, _SCRIPTS_DIR)

from metahuman_engine.glb_io import write_metahuman_glb
from metahuman_engine.texture_repair import backup_raw_maps, repair_metahuman_textures


def parse_args(argv=None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="对已完成 MetaHuman 拓扑转换的结果目录执行全通道贴图后处理修复。")
    parser.add_argument("--job-dir", required=True, help="转换输出目录（含 MetaHuman_Head_Conform.obj 与贴图）")
    parser.add_argument("--options-json", default="{}", help="修复参数 JSON 字符串或配置文件路径")
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    out_dir = os.path.abspath(args.job_dir)
    raw_dir = os.path.join(out_dir, "_work", "raw_maps")

    try:
        opts = {}
        raw_arg = str(args.options_json or "").strip()
        if raw_arg:
            if os.path.isfile(raw_arg):
                with open(raw_arg, "r", encoding="utf-8") as f:
                    opts = json.load(f)
            else:
                opts = json.loads(raw_arg)

        # 向下兼容：若之前未曾备份过原始贴图，先把当前贴图备份到 raw_maps
        backup_raw_maps(out_dir, raw_dir)

        report = repair_metahuman_textures(raw_dir=raw_dir, out_dir=out_dir, options=opts)

        # 重新打包带最新修复贴图的 Workbench GLB（若开启 flattenNormal 则不写入 normalTexture，仅用平滑顶点法线）
        conform_obj = os.path.join(out_dir, "MetaHuman_Head_Conform.obj")
        out_glb = os.path.join(out_dir, "MetaHuman_Head_Workbench.glb")
        flatten_normal = bool(report.get("options", {}).get("flattenNormal"))
        glb_info = write_metahuman_glb(
            out_glb_path=out_glb,
            conform_obj_path=conform_obj,
            base_color_png=os.path.join(out_dir, "BaseColor.png"),
            normal_gl_png=None if flatten_normal else os.path.join(out_dir, "Normal_GL.png"),
            orm_png=os.path.join(out_dir, "ORM.png"),
        )

        manifest_path = os.path.join(out_dir, "manifest.json")
        manifest = {}
        if os.path.isfile(manifest_path):
            with open(manifest_path, "r", encoding="utf-8") as mf:
                manifest = json.load(mf)
        manifest["repair"] = {k: v for k, v in report.items() if k != "files"}
        manifest["glb"] = glb_info
        with open(manifest_path, "w", encoding="utf-8") as mf:
            json.dump(manifest, mf, ensure_ascii=False, indent=2)

        print(json.dumps({"ok": True, "repair": manifest["repair"], "glb": glb_info}, ensure_ascii=False), flush=True)
        return 0
    except Exception as exc:
        err = {"ok": False, "error": str(exc), "trace": traceback.format_exc(limit=4)}
        print(f"ERROR_JSON:{json.dumps(err, ensure_ascii=False)}", file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
