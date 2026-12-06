[English](README.md) | **简体中文** | [Full English Tutorial](docs/TUTORIAL_EN.md) | [X Launch Kit](docs/SOCIAL_LAUNCH_X.md)

# 映纹工坊（Yingwen Workbench）· 多视角投影与 4K PBR 贴图精修工作台

面向带 UV 的 3D 模型（`Tripo3D`、`Meshy`、`Rodin` 或三维扫描）的开源本地 **多视角投影 + 4K PBR 贴图/法线精修工作台**（定位为轻量本地化 Mari / ZapLink 工作流）。通过 **多视角 / 免 API 网页接力重绘 BaseColor → 双法线掠射角防拉丝门控与斜 45° 补投 → 原生 `4096×4096` 色法对齐多频法线合成 → 3D + 2D UV 分屏点岛蒙版 → PBR 分材质 / AO / UE5 & Unity & Blender 一键导出**，帮独立开发者与美术在几分钟内把 AI 模糊贴图修到可进引擎的 4K 规格。

![三阶段实测对比：Tripo 原生 4K → 映纹 4K BaseColor → 映纹真 4K 法线](docs/images/16-cycles-3stage-hero-en.png)

> **v2.0.0 最新升级（角色全链路 UE5 IK + 跨平台 AI Skill + 内置 MCP Server）**：
> - **角色全链路装配 · UE5 IK**：打通头/身/发 180 cm 归一化组装、UE5 Manny 游戏骨架与裙摆/挂件链、`weight^8` 抗重影与 5 类 `ORM` 物理区间防护、零骨骼头发 `UVWind` + `WindData` WPO 微飘编码，以及自动生成 `IK_Rig` / `IKRetargeter` 与 `M_Hair_WPO` 脚本（详见 [docs/character-pipeline-v2.md](docs/character-pipeline-v2.md)）。
> - **跨平台 AI Skill（`yingwen-character-studio`）**：将 4K PBR、MetaHuman 面部高度场、防穿模绑定、Groom & UE 5.9 Lookdev、Tripo `H3.5` 手办打印预检与 `300 DPI` 文创全息打包为渐进式披露 Skill，支持 `GET /api/skills` 与前端顶栏 **`AI Skill`** 一键导出。
> - **内置零依赖 MCP Server（`yingwen-workbench`）**：运行 `npm run register-mcp` 即可同步接入 `Claude Code` / `OpenAI Codex` / `Google Antigravity`，让 AI 在任意目录自动读 Skill 并直传本地模型路径驱动流水线。

> **v1.8.1 更新要点（双法线防拉丝 + 斜 45° 补投）**：
> - **双法线掠射角防拉丝保护（`严格 60° / 标准 68° / 宽松 80°`）**：结合平滑顶点法线与逐片元真实三角形几何面法线（`cross(dFdx(P), dFdy(P))`），严防单正视角强投在额头深槽、眉弓侧壁产生斜纹拉丝（黑角面具 `严格 60°` 实测拦截 `2,820,538 px / 16.81% UV` 陡坡区）。
> - **新增 4 个水平斜 45° 补投视角 + `a^6` 主导融合**：支持 `正视 / 前左45° / 前右45°` 一键切镜补投及 `6 正面 / + 前斜 45° / 8 面环绕` 多视角合批，`facing^6` 权重让正对陡坡的 45° 视角以 `>20:1` 优势接管，在 **纯 Unlit Albedo** 与 **极端侧光重照** 下均无接缝拉丝。
>
> ![黑角面具额头眉弓绿圈处 Cycles 四格对比](docs/images/22-grazing-brow-closeup-4way.png)
>
> ![Cycles 九宫格实证：防拉丝保护 + 斜45°补投 + Unlit 纯颜色 + 极端侧光重照](docs/images/21-grazing-guard-diag45-compare.png)

> **v1.8.0 核心特性一览**：
> 1. **四语言原生支持**：内置 **`简体中文 / English / 日本語 / 한국어`** 顶栏一键无刷新切换，并支持 `?lang=en` / 浏览器语言自动识别。
> 2. **真 4K 原生直算法线 + 正半球合规兜底**：放开 `4096×4096` 全分辨率多频法线提取与实时预览微调（支持 `Sculpt / Cloth / Metal / Relief` 预设），自动剔除彩绘色块假边与底图负 Z (`B<128`) 异常像素，一键导出 **OpenGL (`+Y` Blender/Unity)** 与 **DirectX (`-Y` UE5)** 法线。
> 3. **3D + 2D UV 双视口分屏点岛精修**：左侧 3D 实时看光影，右侧 2D UV 贴图鼠标悬停识别 UV 岛，点选即可瞬间抹平纯平面布料印花同时 **0% 误伤** 相邻皮腰带、布袋子与铜扣浮雕，并支持 2D/3D 柔边画笔精修。
> 4. **免 API 网页接力 & 本地多快照**：无需配置任何 API 密钥，可直接用 `ChatGPT` / `Gemini` 网页会员出透明底 PNG 并自动对齐轮廓（IoU 实测 `79% → 95%`）烘焙到 4K UV；IndexedDB 自动保存多达 10 条同模型共享存储的历史版本快照。

---

## 原理说明与已知边界（实事求是）

- **工具定位**：映纹工坊主打的是**多视角 2D 相机投影对齐 + 信号驱动多频法线提取与 PBR 分区精修**，并非从零做原生 3D 高模雕刻/重建。
- **使用建议**：单一正视图不可能凭空生成侧壁深槽几何信息；遇到面具、雕像等陡峭深槽时，推荐开启 **`严格 60°` / `标准 68°` 防拉丝保护**并配合 **`前左45° / 前右45°`** 补投，投射后按 `U` 切到「纯颜色」并拖动「灯光方向」旋转主光检查，避免残余光照穿帮。
- **UV 限制**：存在重叠或镜像 UV 的模型无法分开独立绘制。

---

## 新特性一览（v1.8.0 实测证据）

### 1. 3D + 2D UV 分屏点岛蒙版：区分「平面印花」与「立体刺绣 / 金属」

以前在单 3D 视口里用画笔擦除裙摆衣纹，笔刷投影容易穿透擦掉贴近身体的前垂腰带与侧腰布袋子；v1.8.0 新增的 **「3D + 2D UV 分屏精修」** 按 UV 拓扑自动聚出独立 UV 岛（带 2px 缝隙安全扩张）：点选裙摆两块 UV 岛（占 UV 面积 `10.7%` 与 `10.3%`）抹平布面印花凹凸后，**裙摆实现 `84.5% / 81.3%` 平滑还原，而腰间布袋、铜钱腰扣与前垂刺绣腰带保持 `0.0%` 零误伤**：

![3D + 2D UV 分屏精修界面（点选裙摆 UV 岛实时抹平）](docs/images/18-uv-split-mask-en.png)

![Cycles 同机位对比：全量法线 vs 旧版 3D 误伤腰带 vs 新版 UV 分屏零误伤](docs/images/19-cycles-uv-mask-compare.png)

### 2. Tripo3D P2 原生 4K vs 映纹工坊精修：7 组核心资产同分辨率量化实测

基于《无相傩》真实游戏项目资产在 **Blender Cycles 同机位、同 4096×4096 分辨率**下的对照实测（非放大伪锐化）：

![青铜腰铃三阶段 Cycles 对比（Tripo 原生 4K → 映纹 4K BaseColor → 映纹真 4K 法线）](docs/images/17-cycles-3stage-bell-en.png)

| 资产案例 | SmartUV 拓扑规格 | 梯度锐度提升 (`原生4K → 映纹4K`) | 对齐精度 / 物理材质核心改善 |
|---|---|---:|---|
| **Case 01 · 主角身体** | `27,798` 顶 / `21,407` 四边面 (`70.28%`) | **`2.25×`** (`0.00940 → 0.02113`) | 双手暖肤 `0.000000` 零偏差保护、消除肩甲黑斑、胸领 `408,615 px` 精修合入 |
| **Case 02 · 攻击黑角面具** | `5,322` 顶 / `4,638` 四边面 (`77.94%`) | **`2.12×`** (`0.00698 → 0.01480`) | 清灰 `107,311 px`，保留 `98.623%` 手修区零误差；网页接力透明 PNG `79% → 95%` IoU 对齐 |
| **Case 07 · 傩面令牌** | `26,397` 顶 / `21,880` 四边面 (`70.99%`) | **`1.64×`** (`0.01266 → 0.02080`) | 清除背面网纹、竖排篆书可辨；铜珠金属 `3.64%` 分离；与青铜铃铛共用 4K UV 合批 |
| **Case 03 · 速度银角面具** | `5,294` 顶 / `4,528` 四边面 (`75.32%`) | **`1.45×`** (`0.01686 → 0.02445`) | `dx=-1~1, dy=-1~1`，`IoU 0.985–0.994`；乌银 `22.74%` 金属度精准分区 |
| **Case 04 · 法术暗印面具** | `5,269` 顶 / `4,624` 四边面 (`80.46%`) | **`1.29×`** (`0.02086 → 0.02697`) | `dx=0~2, dy=0~1`，`IoU 0.987–0.995`；消除灰雾与背面穿帮 |
| **Case 06 · 青铜腰铃** | `28,211` 顶 / `20,762` 四边面 (`71.68%`) | 去噪净化 (`dx=0, dy=0`) | `IoU 0.982–0.987`；精铜 `59.13%` / 铜绿 / 麻绳三元 `ORM` 精准分区 |
| **Case 08 · 青铜巨鼎** | `27,703` 顶 / `22,374` 四边面 (`73.39%`) | 去穿帮与拉伸修复 | 修复右耳背面大白斑穿帮与鼎内壁拉伸，重建苍翠铜锈与焦黑内膛 |

> 全系列 **7 组 `4096×4096` 导出法线**：有效凹凸覆盖率 `69.55%–97.64%`，`B < 128` 负 Z 非法像素严格为 **`0`**（`B_min = 137–138`）。

### 3. 四语言界面一键切换（简中 / EN / 日本語 / 한국어）

![四语言工作台界面总览：EN / JA / KO / 简体中文](docs/images/20-multilang-showcase.png)

---

## 实测案例：傩戏黑角面具（零 API + 透明 PNG + 自动轮廓对齐）

全程**不填任何 API 密钥**，仅用 `ChatGPT` 网页会员对 `10,589` 三角面 FBX 面具完成单视角接力重绘与 4K 烘焙：

| 流程环节 | 实测效果与关键数据 |
|---|---|
| **① 模型与网格检查** | 导入 FBX 实时显示三角面与顶点数；按 `W` 可随时叠看半透明橙色拓扑线框 |
| **② 免 API 接力素材** | 自动锁定视角并输出 `1536×1536` 真透明底无光视角图（图 1）与防穿帮提示词 |
| **③ 网页出图** | `ChatGPT` 直接生成 `1254 × 1254` 真 `RGBA` 透明底 PNG（眼窝与张口镂空均透明） |
| **④ 自动配准与烘焙** | 拖回后自动无损保留 `66%` 透明通道，轮廓 **IoU 从 `79%` 拉齐到 `95%`**，**`0.3 秒` 烘焙 `4096×4096` UV** |

![免 API 网页接力卡片](docs/images/11-web-relay-modal.png)

![回传透明 PNG 与自动轮廓对齐 79%→95%](docs/images/12-mask-auto-align.png)

![眼眶与眉骨近景细节（零灰边残留）](docs/images/13b-mask-eyes-closeup.png)

![拓扑网格叠加与实时面数](docs/images/15-wireframe-stats.png)

---

## 下载安装（开箱即用，零依赖）

到右侧 [Releases (v1.8.1)](https://github.com/13660960987a-cloud/modddif-workbench/releases/tag/v1.8.1) 下载对应系统安装包，内置独立运行时，**无需预先安装 Node.js 或 Python**：

| 系统平台 | 安装包名称 | 打开方式 |
|---|---|---|
| Mac（Apple M1/M2/M3/M4） | `YingwenWorkbench-mac-arm64.zip` | 解压后**右键** `.app` →「打开」→ 再点「打开」 |
| Mac（Intel 芯片） | `YingwenWorkbench-mac-x64.zip` | 同上 |
| Windows 10 / 11 (x64) | `YingwenWorkbench-win-x64.zip` | 解压后双击 `Start-Yingwen-Workbench.bat` |

- **海外 / 多语言入口**：打开网页后可直接点击右上角语言下拉菜单在 **`简体中文 / English / 日本語 / 한국어`** 间无损切换，或直接访问 `?lang=en` / `?lang=ja` / `?lang=ko`。
- **退出方式**：关闭浏览器标签页后，后台服务约 3 分钟自动退出（Windows 也可直接关闭黑色控制台窗口）。
- **密钥隐私**：如启用 API 模式，密钥仅保存在本机（Mac：`~/Library/Application Support/YingwenWorkbench/api.env`，Windows：`%APPDATA%\YingwenWorkbench\api.env`），绝不上传任何第三方或写入工程文件。

---

## 核心功能速览

1. **① 模型与拓扑**：支持拖入最大 `500 MB` 的 `GLB / OBJ / FBX`，左上角实时统计三角面、顶点数与网格数；`W` 键切换线框叠加；支持多部件拼装、单独隐藏与锁图。
2. **② 多参考图与生图（API / 免 API 双轨）**：
   - 最多传 8 张参考图，随时点击缩略图指定「`★ #1 主参考`」，切换「主看此图 / 仅看此图」；
   - 可选 API 一键 6 面生成 / 单视角补图 / 局部放大特写，或底部的 **「免 API 接力」** 生成 `1536×1536` 无光透明视角图交给 `ChatGPT` / `Gemini` 网页生成后 `Cmd/Ctrl+V` 贴回。
3. **③ 真 4K 细节法线提取与微调**：
   - 顶部切到 **「法线」**，支持从现有高精 BaseColor 无中生有提取、或对原生模糊法线做 **RNM 细节叠加锐化**；
   - 提供 `通用雕刻 / 皮肤布料 / 金属盔甲 / 深浮雕` 一键预设与高/中/低频实时滑块（拖动 1K 实时预览，松手自动烘焙真 `4096×4096` 并保障 `B<128 = 0`）。
4. **④ 3D + 2D UV 局部蒙版**：在法线图层面板点击 **「3D + 2D UV 分屏精修（推荐）」**，即可在 2D UV 上一键点岛抹平平面布纹，或切换柔边画笔、材质分区白名单精细分离印花与刺绣/金属。
5. **⑤ PBR 分材质 / AO / 形状明暗 / 画笔**：自动按颜色聚类分成银、金、铜、木革、布料等材质并实时高亮；内置 4K 射线 AO 烘焙（仅写进 ORM）、粗糙度/金属度 3D 表面画笔与 `按模型形状加明暗`。
6. **⑥ 历史快照与引擎导出**：顶部 **「历史存档」** 支持 IndexedDB 本地 10 份增量去重快照；支持导出 UE5 直用 **DirectX 法线（自动翻转绿通道）+ ORM PNG**、Blender / Unity URP（OpenGL 法线 + MetallicSmoothness + AO）以及内嵌全套贴图的 `GLB`。

> 更多英文图文步进教程请见 [docs/TUTORIAL_EN.md](docs/TUTORIAL_EN.md)，X 平台中英日三语发帖配图套件见 [docs/SOCIAL_LAUNCH_X.md](docs/SOCIAL_LAUNCH_X.md)。

---

## 快捷键与引擎导出对照

| 快捷键 | 功能 | 导出文件 | 目标引擎 / 说明 |
|---|---|---|---|
| `G` / `P` | 一键 6 面 / 投射到 UV | `BaseColor PNG` | 全部（sRGB） |
| `1` / `2` / `3` | 颜色 / 法线 / 自发光 | `Normal PNG (OpenGL)` | Blender / Unity / Godot (`+Y`) |
| `4` / `5` | 粗糙度 / 金属度画笔 | `Normal PNG (DirectX)` | **Unreal Engine 5 (`-Y` 自动翻绿)** |
| `W` / `B` / `U` | 拓扑网格 / 对比原图 / 纯颜色 | `ORM PNG` | UE5 (`R=AO, G=Roughness, B=Metal`, 关闭 sRGB) |
| `[` `]` / `X` | 调画笔大小 / 画笔橡皮切换 | `Unity URP PNG` | Unity MetallicSmoothness + Occlusion |
| `⌘Z` / `F` / `E` | 撤销 / 重置视角 / 导出 | `GLB` | 带全部贴图与双面法线规范导出 |

---

## 本地开发与 AI 自动化接口

```sh
npm install
npm run dev                # 前端 http://127.0.0.1:5173 ，本地代理 :8787
npm test                   # 运行全部 107 项单元测试
npm run build              # Vite 生产构建到 dist/
node scripts/package.mjs   # 打包 Mac arm64 / Mac x64 / Windows x64 安装包到 packages/
```

- 自动化发现协议与 `window.__workbenchAuto` 调用说明详见 [docs/AI_HANDOFF.md](docs/AI_HANDOFF.md)、[docs/TRIPO_AI_POLICY.md](docs/TRIPO_AI_POLICY.md) 与 [README_API.md](README_API.md)。
- **内置跨平台 AI Skill 与标准 MCP Server（`yingwen-workbench`）**：运行 `node skills/yingwen-character-studio/scripts/sync_skill_to_agents.mjs && npm run register-mcp`（或点击顶栏 **`AI Skill`** 按钮），即可将全链路 Skill 与标准 MCP Server（`scripts/mcp-server.mjs`）接入 `Claude Code` / `OpenAI Codex` / `Google Antigravity`，让 AI 在任意目录免开网页直接读 Skill 并传本地模型路径驱动 MetaHuman / 绑骨 / ComfyUI 管线；也可访问 `GET /api/skills/yingwen-character-studio?bundle=1` 下载单页投喂网页端大模型。
- 本地开发者可通过 `.env`（受 `.gitignore` 与打包脚本严格排除）或软件「接口设置」管理私有接口配置，严禁向公网暴露本机代理。

![本地历史存档与版本快照](docs/images/14-history-archive.png)

![批量任务与安全文件替换](docs/images/09-batch-tasks.png)
