[**← Back to Main README**](../README.md) | [简体中文说明](../README.zh-CN.md) | [X Launch Kit](SOCIAL_LAUNCH_X.md)

# Yingwen Workbench `v1.8.1` — Complete English Step-by-Step Tutorial

This guide walks you through upgrading any UV-mapped `GLB / OBJ / FBX` asset (e.g., from `Tripo3D`, `Meshy`, or 3D scans) into crisp **4096×4096 PBR textures** via multi-view camera projection, grazing-angle protection, and local normal refinement — ready for **Unreal Engine 5**, **Blender**, and **Unity URP**.

---

## 0. Installation & Language Setup

1. **Download Prebuilt Release (`v1.8.1`)**:
   - macOS Apple Silicon (M1–M4): `YingwenWorkbench-mac-arm64.zip` → unzip → **Right-click** `.app` → **Open** (required once on unsigned macOS builds).
   - macOS Intel: `YingwenWorkbench-mac-x64.zip` → same right-click open.
   - Windows 10/11: `YingwenWorkbench-win-x64.zip` → unzip → run `Start-Yingwen-Workbench.bat` (click *More info → Run anyway* if SmartScreen prompts).
2. **Switch Interface Language**:
   - Yingwen Workbench auto-detects your browser language or `?lang=` query parameter (`?lang=en`, `?lang=ja`, `?lang=ko`, `?lang=zh-CN`).
   - You can also switch between **English**, **简体中文**, **日本語**, and **한국어** anytime in the top bar without losing your canvas state.

![Four Supported Languages in Yingwen Workbench](images/20-multilang-showcase.png)

---

## 1. Import a UV Model & Inspect Topology

1. Drag and drop your `.glb`, `.obj`, or `.fbx` file directly into the center 3D viewport (up to `500 MB`).
   - *Requirement*: The model must contain non-overlapping UVs. Overlapping/mirrored UVs share texture space across symmetric parts.
2. Inspect the live mesh stats overlay in the top-left corner of the viewport (`Tris`, `Verts`, `Meshes`) and press **`W`** (or click **Wireframe**) to verify edge flow and UV seams without affecting renders or AI captures.
3. Rotate the model until the true front faces the camera, then click **Set as Front**. For multi-mesh assemblies, use **+ Kitbash** or toggle visibility/texture-lock per sub-mesh.

![Wireframe Overlay & Live Mesh Stats](images/15-wireframe-stats.png)

---

## 2. Generate 4K Base Color (Zero-API Web Relay or Direct API)

### Option A: Zero-API Web Relay (Use Your Existing ChatGPT / Gemini Subscription)

1. Upload up to **8 reference images** in the left panel and click a thumbnail to mark **`★ #1 Primary Ref`**. Label each angle (`Front`, `Back`, `Left`, `Right`, `Detail`, `Material`).
2. Turn the model to any view you want to repaint and click **Zero-API Relay**.
3. In the relay dialog:
   - **Image 1 (Required Base View)** is automatically rendered at **`1536×1536`** with a true transparent background (`RGBA`) and unlit shading.
   - Copy **Image 1 → Image 2 (Primary Ref) → secondary refs** and click **Copy Prompt** (enforces exact silhouette preservation and transparent cutouts inside eye sockets or mouths).
4. Paste into `ChatGPT` / `Gemini` web, generate the PNG, download it to keep full alpha (or right-click Copy Image), and press **`Cmd/Ctrl + V`** back inside the Yingwen dialog.
5. Yingwen automatically preserves native transparency and runs sub-pixel silhouette alignment (verified `79% → 95%` IoU on a 10.5K-triangle Nuo mask) before baking `4096×4096` UV in `~0.3s`.

![Zero-API Web Relay Asset Cards](images/11-web-relay-modal.png)

![Auto Silhouette Alignment 79% to 95% IoU & Transparent PNG Detection](images/12-mask-auto-align.png)

### Option B: Direct API Mode (6 Ortho / `+ Front 45°` / `8 Orbit` + Closeup)

1. Click **API Settings** (top right) and enter your OpenAI-compatible `Base URL` and `API Key` (stored locally on your machine only).
2. Expand **Select Multi-View Angles (incl. 45° Anti-Stretch)** and pick `6 Ortho`, `+ Front 45°`, or `8 Orbit` depending on geometry complexity, then click **Generate 6 Views**.
3. Rotate to high-detail regions (face, relief carvings, weapon inscriptions), check **Closeup Crop**, zoom until the target fills the frame, and click **Generate Current View**. Projection edges automatically feather cleanly.

### Preventing Grazing-Angle Smearing on Steep Grooves (`v1.8.1`)

When projecting a 2D image onto curved reliefs or brow/forehead crevices, single head-on projections naturally smear where surfaces slope steeply away from the camera:

1. Above **Project & Bake to UV**, pick a **Grazing Angle Guard** level:
   - **`Strict 60°`**: blocks all surfaces steeper than `60°` (checked against both smooth vertex normals and per-fragment geometric face normals). Recommended for sculpted masks & deep reliefs when paired with diagonal fill views.
   - **`Standard 68°`** *(default)*: balanced guard for everyday assets.
   - **`Relaxed 80°`**: legacy wide projection for quick single-view rough fills.
2. Under **Model & Orientation**, click **`Front-L 45°`** or **`Front-R 45°`** for instant three-quarter oblique views in Zero-API Relay mode. Overlapping angles blend with `facing^6` dominance so the sharpest head-on view owns each groove.
3. Press **`U` (Unlit)** and drag **Light Angle** to verify both pure albedo and side grazing relighting show zero ghost seams.

![4-Way Macro Cycles Comparison on Forehead Crevices](images/22-grazing-brow-closeup-4way.png)

![3x3 Cycles Proof: Grazing Guard, Diagonal 45° Fill, Pure Unlit Albedo & Side Relight](images/21-grazing-guard-diag45-compare.png)

---

## 3. Synthesize True 4K Sharp Normals (`Sculpt / Cloth / Metal`)

AI-generated meshes often ship with blurry normals or miss relief crispness entirely:

1. Switch the top channel bar to **Normal** (shortcut `2`).
2. In the right **Layers** / **Project** panel, choose a material-matched preset:
   - **`Sculpt`**: balanced detail for stone carvings, wooden masks, and leather;
   - **`Skin / Cloth`**: suppresses harsh micro-noise while preserving subtle weave/folds;
   - **`Metal / Armor`**: tight specular edges, crisp engraving, and brushed pitting;
   - **`Deep Relief`**: strong broad curvature for reliefs and heavy embossing.
3. Click **Generate Current View Normal** (or **Synth 4K Full-Model Normal from Albedo**):
   - Yingwen computes normals natively at **`4096×4096`** and uses color-aligned edge gating so flat multi-colored paint boundaries don't create false embossed ridges.
4. Drag the **Live Normal Tuning** sliders (*Strength*, *Fine Detail*, *Medium Sculpt*, *Broad Relief*, *Chroma Edge Suppress*, *Noise Floor*) while inspecting real-time 1K relighting in the viewport; release any slider to trigger an exact **4K bake**.
5. **Tangent Hemisphere Guarantee**: Exported OpenGL and DirectX normal maps are sanitized so `B < 128` invalid negative-Z vectors equal strictly **`0`**.

![Three-Stage Comparison from Raw Tripo 4K to True 4K Normal in Cycles](images/16-cycles-3stage-hero-en.png)

---

## 4. Separate Flat Prints from Embroidery with 3D + 2D UV Split Masking

Color-to-normal synthesis raises relief wherever high-contrast patterns appear — including **flat printed robe patterns** that shouldn't look embossed, right next to **raised embroidery, braided belts, pouches, or metal buckles**.

Instead of relying solely on a 3D viewport brush (which can accidentally clip overlapping pouches or belts behind or beside the surface):

1. Open the **Layers** tab and select your 4K Normal layer.
2. Click **3D + 2D UV Split Editor (Rec.)**.
3. The center workspace splits into **Live 3D Preview (Left)** and **2D UV Texture Mask Editor (Right)** with optional BaseColor / Normal backdrop and UV wireframe overlay:
   - **Pick UV Island (Default)**: Hover any UV chart to preview its island ID and `%` UV area (`UV Island #1 · 10.7% · Click to flatten`). Click to flatten that entire UV island back to the smooth base normal — with zero collateral clipping on neighboring pouches or vertical belts (`0.0%` touched in verification).
   - **2D Brush**: Switch to 2D Brush (with live `Size / Hardness / Flow` sliders, `Space + Drag` / `RMB` pan, mouse-wheel zoom) to paint partial masks or restore crisp relief on specific trim lines.
   - Click a second time in **Restore Relief** mode (or press **Undo**) anytime to revert.

![3D + 2D UV Split Editor in English UI](images/18-uv-split-mask-en.png)

![Cycles Comparison Showing Zero Belt/Pouch Clipping with UV Split Masking](images/19-cycles-uv-mask-compare.png)

---

## 5. Material Zones, Shape Shading, AO & Roughness/Metalness Brushes

Open the **PBR** tab (or press `4` / `5` for Roughness / Metalness view):

- **Split Material Zones**: Automatically clusters your BaseColor into metallic/dielectric zones (Gold, Bronze, Silver, Dark Iron, Wood/Leather, Cloth, Non-Metal). Hover any zone row to highlight it on the 3D mesh, pick presets, or adjust `Metal` and `Rough`.
- **Bake AO (`4096×4096`)**: Computes multi-directional ambient occlusion into the `ORM` `R` channel without darkening BaseColor albedo.
- **3D PBR Brushes (`4` / `5`)**: Paint wear, gloss, and oxidized metal directly onto 3D surfaces with `Jitter` and `Graininess`. Hold **`Space`** + drag to orbit mid-stroke; `[` / `]` changes size; `X` flips Brush/Eraser.
- **Shape Shading**: Adds subtle cavity darkening and edge highlighting driven directly by mesh curvature.

---

## 6. Local Snapshot History & Engine Export (UE5 / Blender / Unity)

1. **IndexedDB Project History**: Click **History** in the top bar at any time to save named snapshots (up to 10 slots per browser with deduplicated shared blobs per model).

![Local History Snapshots Dialog](images/14-history-archive.png)

2. **Click Export Maps** (top right) and select your target engine files:
   - **Unreal Engine 5**:
     - Choose **DirectX Normal PNG** (automatically flips Green `-Y` for UE5). Ensure *Flip Green Channel* is **unchecked** in UE5 Texture Editor if already exported as DirectX; if exporting **OpenGL**, check *Flip Green Channel*.
     - Export **ORM PNG** (`R=AO, G=Roughness, B=Metalness`) and **uncheck `sRGB`** in UE5 texture settings.
   - **Blender (`Principled BSDF`)**:
     - Use **BaseColor PNG** (`sRGB`), **OpenGL Normal PNG** (`Non-Color`), and separate **Roughness / Metalness PNG** (`Non-Color`).
   - **Unity URP Lit**:
     - Use **Unity MetallicSmoothness PNG** (`Metallic Map`, Source = `Metallic Alpha`) + **Unity AO PNG** (`Occlusion Map`) + **OpenGL Normal PNG**.
   - **GLB Interchange**: Exports a single `.glb` embedding all finalized 4K textures cleanly.
