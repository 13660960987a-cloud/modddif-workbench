# 模块 5：Q 版潮玩手办建模（Tripo H3.5）、3D 打印预检与 4K 棚拍

本手册将游戏写实角色衍生为可物理 3D 打印（光固化 SLA/LCD 及桌面潮玩级别）的 **Q 版盲盒/典藏手办**，涵盖多方案选型、三视图生成、**Tripo API `H3.5` 最高面数调用**、**Blender 5.2 流形与双面射线测厚预检**、`100mm/120mm` `.stl` 导出及 4K 商业棚拍渲染。

---

## 1. Q 版盲盒设计选型与一致三视图规范

1. **头身比与多方案探索**：
   - 参照泡泡玛特（Pop Mart）高端潮玩标准，采用 **`2.0 ~ 2.5` 头身比**：保留头部面容辨识度与手办可爱体态，将复杂武器、面具与发冠做适度 Q 版厚实化，避免极细丝、镂空悬垂漂浮片（提高打印通过率）。
   - 先出 3–4 套视觉差异明显但造型语言忠于主角色的概念方案供拍板：例如经典潮流款、高艺术漆金绘本风（如 Hirono 质感）、圆润 Q 萌桌面款、以及“金缮朱砂”典藏隐藏款。
   - **严格去冗余一致性检查**：核对动作姿势、主武器/面具样式、发冠纹样、以及**禁止擅自添加原角色没有的多余腰间刀鞘或杂物**。
2. **用于 3D 重建的标准正交三视图**：
   - 选定最终概念稿后，以此稿为强参考单独生成严密对齐的 **`0°` 正视（`front`）** 与 **`180°` 正背视（`back`）**（保持对称干净背景、零透视畸变、手部/武器/底座闭合落地），与 3/4 主视图拼接留档后用于多视图 3D 生成。
   - *接口容错经验*：调用图像生成接口若并发触发 `503 MODEL_CAPACITY_EXHAUSTED`，立即改为 **`25~30 秒` 退避冷却 + 严格单路串行**，勿死循环狂刷。

---

## 2. Tripo OpenAPI v3 模型版本与面数实测上限

不要轻易听信过时版本参数或盲目让用户切网页中台；本地配置 `TRIPO_API_KEY` 后可直调 `https://openapi.tripo3d.com/v3`：

| 引擎代号 | 官方 API `model_version` 值 | `geometry_quality` | 实测最大 `face_limit` | 参考消耗与输出体量 |
| :--- | :--- | :--- | :--- | :--- |
| **Tripo H3.1** | `v3.1-20260211` | `detailed` | `2,000,000`（传 3M/5M 返回 HTTP 400 不扣费） | ~60 credits，~66 MB GLB |
| **Tripo H3.5（打印首选）** | **`v3.5-20261108`** | **`detailed`** | **`5,000,000`**（实测一次性受理产出 `~473.4 万` 面） | ~65 credits，~145 MB GLB |

**安全执行纪律**：
- 参数探测时若要求锁定 `H3.5` 精度，设置严格尝试序列（先 `5,000,000` 再视响应提示处理），**绝不静默降级回退到旧版 v3.1**；
- 创建任务前查询余额并展示预估成本；拿到 `task_id` 立刻持久化写入 `*_Tripo生成记录.json`，支持 `--resume` 断点轮询恢复，**断网超时绝不盲目重复 POST 提交二次扣费**；
- 下载模型文件 URL 时严禁附带 `Authorization` Bearer Header。

---

## 3. Blender 5.2 打印修复、测厚热力图与 `.stl` 导出（含 5 大关键避坑）

参考实现见毕设工程 `Scripts/blender_chibi_v4_print_render.py`，按以下经过实机验证的无损流水线执行：

### 关键避坑清单
1. **`read_factory_settings()` 后必须重取 `scene` 引用**：重置工厂设置后此前持有的 `scene` 变量即失效（再访问必报 `ReferenceError: StructRNA of type Scene has been removed`），必须重新获取 `scene = bpy.context.scene` 再开启 Cycles `METAL_GPU`。
2. **glTF 四元数陷阱导致旋转无效**：Tripo 多视图 GLB 导入 Blender 5.2 后角色正脸默认常朝 **`+X`** 且物体默认 `rotation_mode = 'QUATERNION'`；若直接设置 `obj.rotation_euler` 会被完全忽略！**必须直接对网格执行空间矩阵变换**：
   ```python
   master.data.transform(Matrix.Rotation(math.radians(-90.0), 4, "Z"))
   master.data.update()
   ```
   随后在 X/Y 居中并将底面精准贴地 **`Z = 0.0 mm`**，按目标高度（如 `100.0 mm`）缩放（场景设 `unit_settings.system = 'METRIC'`, `scale_length = 0.001`，让 1 Blender 单位 = 1 mm）。
3. **切忌对原生封闭高模做激进删面修复**：
   - 若对原生已封闭的 470 万面高模粗暴执行 `dissolve_degenerate` + 删除非流形面 + 全局 `recalc_face_normals`，反而会破坏局部闭合造成壳体法线反指（实测会令射线双向未命中率 `no_hit_pct` 飙升至 `27.36%`）！
   - **正确温和流程**：保留双副本（`RenderMaster` 原汁保留 Tripo PBR 纹理；`PrintClean` 执行打印准备）→ 对 `PrintClean` 执行温和 `bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.015)` → 遍历连通分量（仅剔除顶点数 `< 200` 且非主壳体的漂浮微小噪点碎屑）→ 仅当确实存在开放边界边（`boundary_edges`）时才局部 `holes_fill` → 保持原顺滑法线结构；实测可达 **`components = 1` 与 `no_hit_pct = 0.0%`**。
4. **`bmesh` 切片与 `KDTree` 百万面加速热力图**：
   - Blender 5.2 中 `bm.verts[::step]` 报错 `slice steps not supported`，必须先转为序列 **`bm.verts[:][::step]`**；
   - 沿表面采样点（如 `20,000+` 点）向负法线方向用 `BVHTree.ray_cast` 测穿出对侧壁厚；将全网格全部 `~236 万` 顶点按最近采样点批量写顶点色热力图时，借助 **`mathutils.kdtree.KDTree`** 索引 2 万采样点，耗时可由分钟级压至数秒；
   - 着色标准（以 10cm 尺度为准）：`< 0.6 mm` **红色**（脆断高危区）、`0.6 ~ 1.0 mm` **橙黄**（偏薄区）、`>= 1.0 mm` **绿色**（安全可印区）；良好可印标准一般满足 **`>= 1.0 mm` 占比 > 90%** 且 `< 0.6 mm` 占比 `< 3%`（实测 V4 `H3.5` 达到 `96.76% >= 1.0 mm`，`< 0.6 mm` 仅 `1.36%`）。
5. **STL 导出与 16:9 相机距精算**：
   - Blender 5.2 统一使用 **`bpy.ops.wm.stl_export(filepath=..., export_selected_objects=True, ascii_format=False)`** 分别导出 `100 mm` 与 `120 mm` 二进制 `.stl`，并重新导入或检查包围盒验证 `Z` 跨度严格对齐；
   - 16:9 长画幅（`3840×2160`）水平传感器宽度 `36 mm` 时垂直等效高度仅为 **`20.25 mm`**，计算棚拍全貌相机距离务必按垂直 `20.25 mm` + 上下留白系数（实测全貌 ~`575 mm`、特写 ~`345 mm`）推算，避免头顶高马尾/发冠切边出框；
   - 必出 5 张验收图：`六视图检查.png`、`素模白模预览.png`（光固化灰模）、`薄壁检查_10cm.png`（带热力图与量化统计 JSON）、`棚拍主视觉_4K.png`、`细节特写_4K.png`。
