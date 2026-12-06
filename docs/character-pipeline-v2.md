# 映纹工坊 v2.0：一体化角色全链路生产工作流方案

本方案将《无相傩》主角高精度 4K PBR 精修、MetaHuman 拓扑转换、头身自动组装、Rigify IK + UE5 Manny 游戏骨绑定（含裙摆/腰佩骨骼链）、Shader WPO 头发微飘数据编码及 UE5 IK 重定向导出一揽子整合进 **「映纹工坊」（modddif-workbench）**。

---

## 一、 核心设计原则

1. **IK 重定向优先于手写 FK**：游戏导出骨架严格采用 UE5 Manny 标准层级与命名（`root` / `pelvis` / `spine_01..05` / `neck_01..02` / `head` / `clavicle_*` / `upperarm_*` / `lowerarm_*` / `hand_*` / 五指链 / `thigh_*` / `calf_*` / `foot_*` / `ball_*`），并由导出的 `ue5_setup_ik_retarget.py` 自动构建 UE5 `IKRigDefinition` 与 `IKRetargeter`，实现第三方/小白人动画一键 IK 重定向驱动，而非死板的 FK 对位。
2. **头发物理走顶点着色器 WPO，零骨骼开销**：发丝与发束不绑定骨骼，也不烘焙帧动画；通过写入第二套 UV（`UVWind`: `U`=根至梢振幅权重，`V`=发丝相位）与顶点色（`WindData`: `R`=发区幅值，`G`=背向防穿额比例），进 UE5 后挂载 `M_Hair_WPO` 材质即刻在任何动作及跑动速度下自然微飘。
3. **身体/裙摆/挂件分区可逆装配**：先做 180 cm 统一身高归一化与接缝焊接映射（`rig_weld_id`），在焊接拓扑上计算平滑权重确保接缝不变形裂开，同时保留外观网格与独立 4K 贴图通道；裙摆与垂带挂件自动生成可控骨骼链（`skirt_*` / `sash_*` / `prop_*`），支持手摆及物理动力学叠加。
4. **4K 贴图全链路防重影精修**：合入唐刀刀鞘 4K 精修验证通过的 `weight^8` 双频段抗重影融合、细长件分段斜 45°+2× 特写相机阵、基于覆盖率与法线正对度的坏视角自动门禁、及按材质分区（皮肤/织物/金属/漆木/玉石）校准 ORM 粗糙度与金属度防油光保护。

---

## 二、 五阶段流水线总览

```text
[1] 生成与多视角 4K 贴图精修 (前端/ComfyUI + texture-engine.js weight^8 + 坏视角门禁)
       │
       ▼
[2] 头模 → MetaHuman 标准拓扑转换 (metahuman-bridge.mjs + Houdini 20.5 拓扑迁移 + 4K 纹理重烘焙)
       │
       ▼
[3] 头身/头发/道具 180 cm 自动组装 (character-rig-bridge.mjs + character_pipeline/cli.py)
       │  ├─ 脚底落零 (Z=0)、面向 -Y、接缝焊接代理拓扑 rig_weld_id + 壳连通标记 rig_shell
       ▼
[4] 自动绑骨 + 裙摆/挂件链 + Shader 头发风吹数据
       │  ├─ UE5 Manny 命名游戏骨 SK_Character + Rigify IK 控制骨 + skirt_*/prop_*/sleeve_*
       │  └─ Mesh 头发写入 UVWind (UV1) + WindData (VertexColor) 供 UE5 WPO 着色器驱动
       ▼
[5] UE5 IK-Ready 一键交付包
          ├─ SK_Character_UE5.fbx (REST 态 180cm 骨骼网格体 + 完整 UV/VertexColor/法线切线)
          ├─ 4K BaseColor / ORM / DirectX Normal 贴图集
          └─ ue5_setup_ik_retarget.py (UE5 编辑器一键生成 M_Hair_WPO、3S 皮肤材质、IK_Rig 与 IKRetargeter)
```

---

## 三、 本次落地模块清单

| 模块路径 | 职责 |
| :--- | :--- |
| `src/texture-engine.js` | 升级支持 `power=8` 抗重影反投、新增 `evaluateViewProjectionQuality` 坏视角门禁及 `ORM_MATERIAL_PRESETS` 材质保护 |
| `src/camera-pose.js` | 新增 `SLENDER_SEGMENT_PRESETS`（细长件分段 + 斜 45° + 2× 特写预设相机阵） |
| `scripts/character-rig-bridge.mjs` | 本地 Blender / Houdini / UE5 环境探测与角色全链路异步任务管理器（含白名单产物下载与参数校验） |
| `scripts/character_pipeline/cli.py` | Blender 无头角色流水线引擎：180cm 组装、骨骼拟合与 Manny 命名游戏骨架、裙摆链、`UVWind`/`WindData` WPO 编码及 UE5 IK 脚本生成 |
| `api-server.mjs` | 暴露 `/api/character/status`、`/api/character/jobs` 异步调度与文件下载路由 |
| `src/character-pipeline-panel.js` | 工作台「角色全链路（装配·绑骨·UE5 IK）」向导面板（选头模/身体/头发、参数开关、实时进度、产物一键下载） |
| `tests/character-pipeline.test.mjs` | 自动化单元测试覆盖算法预设、任务队列状态机、输入校验、产物白名单与 UE5 IK 生成脚本校验 |
