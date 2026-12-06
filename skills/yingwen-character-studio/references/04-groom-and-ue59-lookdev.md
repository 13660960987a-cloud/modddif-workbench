# 模块 4：发片转 Groom 真发丝、Houdini Alembic 与 UE 5.9 电影级 Lookdev 无头出图

本手册将早期低精度发片无缝升级为数万根真实 `Curves / HairStrands` 发丝，并提供一套在 **UE 5.9（含 macOS `METAL_SM6`）** 中经实机 4K 验证通过的 `Burley 3S` 皮肤、双层清漆琉璃眼、**1/3 柔和发丝光泽**、防穿模 `RBF` 绑定、10 灯商业暗黑影棚及自动化出图配方。

---

## 1. 发片无损转真发丝（Curves → Houdini Ogawa `.abc`）

1. **Blender 参数化采样（`convert_hair_cards_to_groom.py`）**：
   - 仅提取发片材质槽（自动拆出青铜发冠/硬质头饰作为独立刚体网，旧发片转存隐藏备份集合不删除）；
   - 读取发片 `UVMap`（`U` 为根→梢）与 `T_Hero_Hair_RGBA` Alpha 阈值，使用矢量化三角形重心映射反推出约 50,000+ 根 **`12-CV` 原生 `Curves`**（如 5 分区实测共 `51,503` 根 / `618,036` 控制点：刘海 / 左鬓 / 右鬓 / 颅顶 / 高马尾）；
   - 按各分区的密度、半径、截面膨胀与 `Clump` 聚簇收敛后，对刘海/双鬓执行 **Head + FaceMask `BVHTree` 防穿脸与防挡眼安全推离**，按 `bone-tail` 逆矩阵稳固绑定至 `SK_Hero.head`。
2. **Houdini `hython` 标准 Alembic 导出（`export_groom_alembic_houdini.py`）**：
   - 将点坐标 `× 100.0`（米 → 厘米）、半径 `× 200.0`（转直径 `width`）、写出 Point 属性 `width` 及 Primitive 属性 `groom_group_id`、`groom_root_uv`；
   - 使用 `/out/alembic` ROP 以 **`ogawa` 格式**单帧导出 `.abc`（如 `Groom_Hero_Hair.abc` `10.22 MB`），验证体积与点数断言。
3. **UE 5.9 导入映射关键**：
   - 通过 `AlembicHairImporter` 导入，注意与 Blender FBX 朝向匹配时的坐标系对齐（如 `scale=(1, -1, 1)`、`width=0.01 cm`），并生成绑定骨架的 `GroomBindingAsset`。

---

## 2. UE 5.9 电影级皮肤、琉璃眼与 1/3 光泽 Groom 黄金配方

### A. 柔和真皮 Burley 3S（根治默认红斑蜡像感）
- 切勿使用旧版 `MSM_SUBSURFACE`，也不要直接沿用默认极端散射半径。
- 使用 `MSM_SUBSURFACE_PROFILE` 并覆写新建 `SubsurfaceProfile`（`SP_HeroSkin_3S`）：
  - `enable_mean_free_path = True`
  - **`mean_free_path_color = LinearColor(0.85, 0.48, 0.34, 1.0)`**（柔和真皮暖调，防止鼻唇/耳廓发血红噪斑）
  - **`mean_free_path_distance = 0.45` cm**
- 材质粗糙度接入 `ORM.G` 做乘法缩放 + 偏置（如 `Roughness = clamp(ORM.G * 0.72 + 0.24, ...)`），既保玉瓷微雾又不失高光过渡。

### B. 双层清漆琉璃眼四件套（防死黑 & 防泛白）
1. **`M_Hero_Eye_AO_Shell`**：`BLEND_TRANSLUCENT` + **`MSM_UNLIT`**，采样眼窝 AO 遮罩贴图压深上下睑缘与内外眼角立体阴影（`Opacity` 受 `Power(0.68) * 0.94` 钳制至 `<= 0.95`），中心瞳孔保持完全透亮；
2. **`M_Hero_Eye_Iris`**：**`MSM_CLEAR_COAT`**（`ClearCoat = 1.0`, `ClearCoatRoughness = 0.008`, `Roughness = 0.12`, `Specular = 0.72`）营造水润角膜双层清漆高光；`BaseColor` 混合主虹膜纹理与放射琥珀纹；`Emissive` 通过判断 UE UV 纵坐标下半弧（`V > 0.50`）乘以琥珀折射偏色 `(1.85, 1.15, 0.55)`，营造自然灵动的下虹膜月牙流光，同时微提亮防背光死黑；
3. **`M_Hero_Eye_Caruncle`**：内眦泪阜半透明压暗（乘法系数 `0.50`, `Roughness = 0.14`）去假塑料红；
4. **`M_Hero_Eye_Tearline`**：高镜面下睑泪线水膜（`Roughness = 0.01`, `Specular = 1.0`, `Opacity` 钳制至 `0.34`）。

### C. Groom 发丝 1/3 柔和丝绸光泽 + 防背面过曝白块
直接把 `Roughness` 压得很低（`< 0.25`）且强轮廓光直射后脑时，`HairStrands` 强烈的 R-lobe 反射会把后脑与马尾打成一片泛白高光块；反之若完全消光（`Roughness > 0.65`）又会变得干枯发涩。**经用户验收定稿的 1/3 光泽稳态配方如下**：

- **着色器（`M_Hero_GroomHair`）**：
  - `shading_model = MSM_HAIR`，开启 `used_with_hair_strands = True`；
  - 接入 `MaterialExpressionHairAttributes` 的 `"U"`（根→梢渐变 `Power(0.45)` 线性插值）与 `"Seed"`（每根发丝随机明暗变化）：
    - 保持线性 BaseColor **`G > B`**（如根 `(0.014, 0.009, 0.007)` → 中梢 `(0.050, 0.032, 0.021)`，深栗乌黑带极微暖棕），严防低饱和线性色 `B > G` 引发紫调偏色；
    - **`Roughness = 0.39 + 0.08 * Seed`**（落于 `0.39 ~ 0.47` 柔和丝绸区间）
    - **`Specular = 0.30`**
    - **`MP_METALLIC`（UE5 毛发 Scatter 引脚）= `0.15`**
    - **`MP_CUSTOM_DATA0`（UE5 毛发 Backlit 引脚）= `0.10`**
- **背面轮廓光防泛白柔光箱矩阵（配合 `specular_scale` 解耦高光）**：
  - 切忌用窄条高亮轮廓光直接正切贴射后脑；应将左右轮廓矩形灯**外移拉远并放大灯面、显著降低 `specular_scale = 0.35`**：
    - `RimL_SilverCyanEdge`：冷青 `85×220` 柔光箱、`950 cd`、`specular_scale = 0.35`
    - `RimR_WarmBladeEdge`：暖铜 `85×210` 柔光箱、`820 cd`、`specular_scale = 0.35`
    - `HairHalo_Top`：暖白聚光顶灯（内角 `16°` / 外角 `34°`）、`780 cd`
  - 配合琥珀伦勃朗主光（`Key_DramaticRembrandt`, `2100 cd`）+ 冷蓝弱辅光（`Fill_CoolSubtle`, `340 cd`）+ 一主一次极小高镜面聚光眼神光（`Eyelight_CatchMain/Sub`, `specular_scale = 10~12`）+ 背景渐晕光 + 手动锁死曝光 `PostProcessVolume`（防暗场提灰）。
  - **阴影铁律**：除纯背景渐晕灯外，**所有照向人物的灯光一律 `cast_shadows = True`**，根除光线穿透头模导致鼻孔、耳洞和嘴角出现穿模白边。

---

## 3. Groom 防飞丝锁稳 & UE 5.9 实测避坑铁律（macOS `METAL_SM6`）

1. **带镜像/无 Guides Groom 锁定纯 RBF 绑骨**：
   - 若 Groom 从 Blender 导入使用了轴镜像（如 `scale=(1,-1,1)`）或未带高密 Simulation Guides，启用 Niagara GPU 物理极易引发发丝炸毛、飞出头皮。
   - **稳态做法**：将 `GroomComponent` 关闭物理仿真（`set_physics_asset(None)`、`set_enable_simulation(False)`），并将 Groom 资产所有 `physics_groups` 的 `solver_settings` **锁定纯 RBF 骨骼变形（`G0..G4:RBF_LOCKED`）**，仅在组件上保留柔和 `local_simulation`（绑定 `head`、`linear=0.08, angular=0.10`）；必须在动画大转头帧（如第 90 帧）抓拍特写验证零穿模与零炸丝。
2. **命令行启动方式**：
   - 必须用 `-ExecCmds="py /abs/path.py" -NoSplash -Unattended -NOSOUND`（严禁 `-run=pythonscript`，否则会触发 `PipInstall` 阻塞卡死）。
3. **清旧关卡防重影叠模**：
   - 重跑关卡脚本前先在配置暂空 `EditorStartupMap` 并 `rm -f` 旧 `.umap`，生成完毕保存后硬断言世界内自定义 Actor 总数，杜绝两次生成叠加成重影角色。
4. **严格发丝宽度缩放乘积**：
   - UE 渲染发宽等于 `hair_width × ActorScale`。如果存在百倍厘米缩放（`~100×`），`hair_width` 必须设至 `0.00013 cm` 左右，切不可直接写 `0.015` 变成“粗香肠”。
5. **16:9 防拉伸出图 + DoF 归零**：
   - 截图与编辑器默认 16:9 比例不一致会导致 `HairStrands` 拉伸重影；一律出 **16:9 原生分辨率（`3840×2160` 4K 或 `2560×1440`）**，若要竖构图可在后台按主体质心无损裁切。
   - 务必执行控制台命令：`r.DepthOfFieldQuality 0`（消除浅景深与透明发冠叠加的红雾重影）、`r.SSS.HalfRes 0`、`r.SSS.SampleSet 2`、`r.SSS.Quality 1`、`r.TextureStreaming 0`、`r.Streaming.FullyLoadUsedTextures 1`、`r.MotionBlurQuality 0`。
6. **贴图锁高精度 + 状态机等收敛**：
   - 全 4K 贴图导入后锁定 `never_stream = True` 及正确压缩（BaseColor `sRGB=True, TC_BC7`；Normal `sRGB=False, TC_NORMALMAP`；ORM `sRGB=False, TC_MASKS`）。
   - 用 `register_slate_post_tick_callback` 状态机等待着色器编译、Lumen 预热与动作帧收敛后再按序 `TakeHighResScreenshot`，同时记录不同渲染 Profile（无 Groom / 游戏推荐 MSAA4 / Cinema 全 HWRT / 性能优化）帧率与毫秒数到 `*_metrics.json`。
