---
name: yingwen-character-studio
description: >-
  在映纹工坊（Yingwen Workbench）或搭配 Blender 5.2 / Houdini 20.5 / UE 5.9 / Tripo 执行电影级 3D
  角色、武器道具与文创周边全链路制作时使用：包括多视角 4K PBR 与细长件防重影精修、MetaHuman 拓扑与真实毛孔/剑眉/睫毛/上眼睑精修、Manny
  游戏骨与长袍/挂件/武器防穿插高阶绑定、发片转 Groom 真发丝与 UE 5.9 Burley 3S / 琉璃眼 / 1/3 发丝光泽 Lookdev
  无头出图、泡泡玛特风 Q 版手办 Tripo H3.5 3D 打印预检、以及高审美 300 DPI 文创印刷直出与物理全息实拍。
---

# 映纹工坊 · 电影级角色、手办与文创全链路工坊技能

本技能沉淀了一套从 **3D 资产 4K PBR 贴图精修 → MetaHuman 面部骨相与微表面 → UE5 防穿插高阶绑定 → Groom 真发丝与 UE 5.9 电影级 Lookdev → Q 版潮玩手办 3D 打印 → 高审美文创印刷与全息实拍** 的端到端实战标准，让接入映纹工坊的 AI Agent（如 Claude Code、OpenAI Codex、Google Antigravity 等）按同一套工程纪律协同复现稳定成品。

---

## 一、 接手前必做探测协议

开始任何任务前，先探测本机映纹工坊与本地 DCC 工具链状态，禁止凭记忆猜测端口或功能：

1. **确认映纹工坊本地服务入口**：
   - 开发模式默认在 `http://127.0.0.1:8787`（前端 `http://127.0.0.1:5173`）；桌面打包版动态占用 `http://127.0.0.1:17860` ~ `17879`。
   - 先请求：
     - `GET /api/health`（健康检查）
     - `GET /api/automation` 与 `GET /api/automation/guide`（接口发现与 AI 接手约束）
     - `GET /api/character/status`、`GET /api/metahuman/status`（探测 Blender / Houdini / UE5 就绪状态）
     - `GET /api/skills`（确认本 Skill 与各分册实时路径）
2. **若通过浏览器接管工作台页面**：
   - 同源上下文内仅使用 `window.__workbenchAuto`（禁用开发调试对象 `window.__workbench`）：先调 `capabilities()` 与 `status()`。
   - **任务互斥**：`status().busy === true` 或 `task !== null` 时严禁发起任何生成、AO、UV 细化或导出请求。
3. **付费请求与密钥安全铁律**：
   - API Key 仅由本机后端读取（例如 `~/Downloads/.env` 或工坊配置），严禁写入脚本日志、报告、Git、网页或打印到终端。
   - 任何消费型生图（`generate-six` / `uv-refine`）或 Tripo 建模请求：先输出可读执行计划并确认授权；严禁自动重试付费失败请求，超时先查 `task_id` 状态。

---

## 二、 四条全局工程铁律

1. **视觉闭环与零假定**：
   - 坐标轴 `front` 不等于角色正脸，脚本退出码 `0` 也不等于视觉合格。
   - 每次投射、精修、绑定变形、UE 5.9 渲染、3D 打印测厚与平面排版出图后，**必须亲自打开成片图片逐帧目检**（或在工坊走 `capture-evidence` + `review-evaluate` 9 分门槛）。
2. **保护原始定稿与可逆版本链**：
   - 永远以只读方式读取用户已定稿的高模/贴图/绑定文件，所有精修与导出写到新版本工作档或独立输出目录；局部返修前保留上一版本以便对比回滚。
3. **分清“工坊一键流水线”与“LLM 脚本精编”边界**：
   - **工坊内置通道**：`window.__workbenchAuto`（6 面/斜 45° 补投、3D+2D UV 点岛、真 4K 法线、`ORM` 分区）、`/api/metahuman/convert` 与 `/api/character/jobs`（一键 180cm 组装、基础 Manny 骨、基础 WPO 与 IK 重定向包）适合标准起步与常规资产。
   - **LLM 脚本深造**：当要求达到电影特写或极限动作零穿模级（如三维表面毛孔高度场、绕眼球旋转修眼睑、接缝焊接权重 `rig_weld_id`、长袍/挂件碰撞动力学、外包络握刀、发片转数万根 `Groom Curves`、UE 5.9 `Burley 3S` + 10 灯影棚、`Tripo H3.5` 打印修补或 `300 DPI` Chrome 印刷与 Blender 物理全息渲染）时，由 LLM 读取对应分册直接编写并迭代无头脚本。
4. **先修结构与对齐，再做高频纹理与灯光**：
   - 严禁指望直接把纹理升到 8K、拉高锐化或重抽整张图来掩盖轮廓错位、骨骼穿插、掠射角拉丝或拓扑缺陷。

---

## 三、 六大模块渐进式路由表

仅在当前任务涉及对应阶段时按需读取相应 `references/*.md` 分册，切勿在启动时无差别全量加载：

| 阶段 | 适用任务场景 | 按需加载分册 |
| :--- | :--- | :--- |
| **1. 4K PBR 贴图精修** | 映纹工坊多视角投射、免 API 透明 PNG 接力、双法线防拉丝、细长件分段/斜视/2×特写 `weight^8` 抗重影、3D+2D UV 分屏点岛、`ORM` 分区与 9 分验收 | [references/01-workbench-texture-4k.md](./references/01-workbench-texture-4k.md) |
| **2. 面部拓扑与毛发皮质** | Houdini `MetaHuman` 转换、三维表面 4K 毛孔/皮纹/微雀斑高度场、3D 实体剑眉睫毛、绕眼球旋转修眼睑、手调脸型配件跟随 (`conform`)、布料 1mm 细缝缝合与 FBX 规范导出 | [references/02-face-skin-brows-lids.md](./references/02-face-skin-brows-lids.md) |
| **3. 绑定动力学与防穿插** | `rig_weld_id` 接缝权重、双层 `RIG/SK_Hero` Manny 骨架、`IK_Stretch` 防压短、长袍 16×6 骨链与挂件碰撞动力学、手腕/肘袖去拉扯、腰带挡光内衬、外包络握持求解、零骨 `WPO` 头发微飘 | [references/03-rigging-cloth-props-hair.md](./references/03-rigging-cloth-props-hair.md) |
| **4. Groom 真发与 UE 5.9 Lookdev** | 发片转 `12-CV` 真发丝、`Houdini` Ogawa `.abc`、UE 5.9 `Burley 3S` 柔肤、双层清漆琉璃眼、1/3 发丝光泽回调 (`Roughness 0.39~0.47, Specular 0.30, Backlit 0.10`)、`RBF` 锁定、10 灯影棚与无头 4K 出图 | [references/04-groom-and-ue59-lookdev.md](./references/04-groom-and-ue59-lookdev.md) |
| **5. Q 版手办与 3D 打印** | 泡泡玛特风 2~2.5 头身方案选型、三视图生成、`Tripo H3.5`（500 万面）建模与 `--resume`、Blender 5.2 `QUATERNION` 摆正、温和清壳流形修复、BVH+KDTree 双面测厚热力图、`100/120mm` `.stl` 与 4K 棚拍 | [references/05-chibi-3dprint-pipeline.md](./references/05-chibi-3dprint-pipeline.md) |
| **6. 高审美文创与全息实拍** | 博物馆级减法排版法则、常态与多面具觉醒流光边界、HTML5 + 矢量 SVG + Chrome Headless 直出 `300 DPI` 无乱码印刷原图、Blender 5.2 Cycles 低饱和 `B_SPLINE` 斜光柱物理全息 4K 实拍 | [references/06-merch-print-hologram.md](./references/06-merch-print-hologram.md) |

---

## 四、 本机多端同步工具

如需把本 Skill 同步注册到本机 **Claude Code**（`~/.claude/skills`）、**OpenAI Codex**（`~/.codex/skills`）与 **Google Antigravity**（`~/.gemini/config/skills`），可执行附带同步脚本：

```bash
node skills/yingwen-character-studio/scripts/sync_skill_to_agents.mjs [--dry-run] [--copy] [--force]
```

如调用方为无法访问本机 `127.0.0.1` 端口的纯云端/网页大模型，可从映纹工坊请求或导出合并单页版本：

```text
GET /api/skills/yingwen-character-studio?bundle=1
```
