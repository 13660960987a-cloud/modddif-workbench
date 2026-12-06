# 映纹工坊（Yingwen Workbench / modddif-workbench）项目开发与 AI 接手规范

本仓库内置了电影级角色/道具全链路 Skill 与本地标准 MCP Server，方便 Claude Code、OpenAI Codex、Google Antigravity 直接代表用户完成全流程制作。

## 1. AI Skill 与按需读取
- 权威主入口：[skills/yingwen-character-studio/SKILL.md](skills/yingwen-character-studio/SKILL.md)
- 按任务阶段渐进式读取对应分册，不要一次性冗余加载全部文件：
  - `skills/yingwen-character-studio/references/01-workbench-texture-4k.md`（映纹工坊 4K PBR 与细长件 `weight^8` 抗重影精修）
  - `skills/yingwen-character-studio/references/02-face-skin-brows-lids.md`（MetaHuman 拓扑、4K 高度场毛孔/剑眉/睫毛/眼睑精修与 180cm 导出）
  - `skills/yingwen-character-studio/references/03-rigging-cloth-props-hair.md`（接缝焊接权重、Manny IK 骨架、长袍/挂件/握刀动力学与 `UVWind` WPO）
  - `skills/yingwen-character-studio/references/04-groom-and-ue59-lookdev.md`（发片转 Groom 真发丝、Houdini `.abc`、UE 5.9 `Burley 3S` / 琉璃眼 / 1/3 光泽 / RBF 稳态无头出图）
  - `skills/yingwen-character-studio/references/05-chibi-3dprint-pipeline.md`（Q 版手办 Tripo `H3.5` 建模、Blender 5.2 打印预检与 `.stl`）
  - `skills/yingwen-character-studio/references/06-merch-print-hologram.md`（高审美文创 `300 DPI` Chrome 印刷原图与 Blender 物理全息实拍）

## 2. 内置 MCP Server 直调（推荐优先使用）
- MCP 入口：`scripts/mcp-server.mjs`（可通过 `npm run register-mcp` 注册到 Claude Code / Codex / Antigravity）。
- 可直接传入本地 `.glb/.obj/.fbx` 路径调用：
  - `yingwen_read_skill` / `yingwen_status` / `yingwen_ensure_workbench`
  - `yingwen_metahuman_convert` / `yingwen_metahuman_job` / `yingwen_metahuman_repair`
  - `yingwen_character_pipeline` / `yingwen_character_job`
  - `yingwen_comfyui_status` / `yingwen_comfyui_workflow`
- 若需用网页端 WebGL 3D 视口做多视角投射、免 API 接力或 3D+2D UV 分屏点岛，请先调用 `yingwen_ensure_workbench`，再用浏览器工具在同源页面调用 `window.__workbenchAuto`。

## 3. 工程纪律与验证基线
- **语言与注释**：始终使用清晰专业的简体中文，保留官方产品名、代码保留字与标准缩写；新增代码附简体中文 Docstring 与核心行内注释。
- **密钥与安全红线**：绝不打印、上传或提交 `~/Downloads/.env` 或 `api.env` 密钥；严禁并发重复提交付费生成接口。
- **视觉闭环**：任何渲染/贴图/打印检查图导出后，必须实际打开图像核验后再报告通过。
- **修改代码必跑全量检查**：修改前后均需保证 `npm test`（含 4 语言 `i18n.test.mjs` 全静态文案零汉字残留断言）与 `npm run build` 全部通过。
