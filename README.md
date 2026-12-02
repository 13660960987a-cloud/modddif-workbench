**English** | [简体中文](README.zh-CN.md) | [Full English Tutorial](docs/TUTORIAL_EN.md) | [X Launch Kit](docs/SOCIAL_LAUNCH_X.md)

# Yingwen Workbench (映纹工坊) — Local Multi-View Projection & 4K PBR Texture Repair Studio

An open-source, zero-lock-in local workstation for **multi-view texture projection, dual-normal grazing protection, and true 4K PBR repair** on any UV-mapped 3D model (`Tripo3D`, `Meshy`, `Rodin`, or raw scans).

Designed as a fast, lightweight open-source counterpart to **camera-projection workflows (like Mari / ZBrush ZapLink)** tailored specifically for fixing blurry AI textures, baked-in shadows, and flat normal maps: **Multi-View / Zero-API Web Relay Albedo → Dual-Normal Grazing Guard & Diagonal 45° Fill → Native 4096×4096 Multi-Frequency Normal Synthesis → 3D + 2D UV Split-View Masking → UE5 / Blender / Unity Export**.

![3-Stage Cycles Comparison: Tripo P2 Raw 4K vs Yingwen 4K Albedo vs Yingwen True 4K Normal](docs/images/16-cycles-3stage-hero-en.png)

---

## What's New in `v1.8.1` — Dual-Normal Grazing Guard & Diagonal 45° Views

Naive single-view 2D projection smears across steep brow grooves and forehead ridges where triangle normals graze the camera (`dot(N, V)` small). **`v1.8.1`** fixes steep-slope stretching cleanly:

- **Dual-Normal Grazing Gate (`Strict 60°` / `Standard 68°` / `Relaxed 80°`)**: Checks both interpolated vertex normals and per-fragment geometric face normals (`cross(dFdx(P), dFdy(P))`) so smooth vertex normals cannot sneak steep creases past the cutoff (`2,820,538` UV texels — `16.81%` of the Nuo mask — safely guarded on `Strict 60°`).
- **`+4` Horizontal Diagonal 45° Views (`Front-L/R 45°`, `Back-L/R 45°`) & `a^6` Fusion**: One-click quick-view switching for Zero-API oblique fills or `6 Ortho / + Front 45° / 8 Orbit` multi-view batches, combined with a steeper `facing^6` weight (`>20:1` dominance over oblique views).
- **Verified in Cycles Macro, Pure Unlit Albedo & Side Grazing Relight**: Proves zero smearing across forehead crevices and consistent specular response even under extreme side relighting.

![4-Way Macro Cycles Comparison on Black-Horn Mask Brow & Forehead Crevices](docs/images/22-grazing-brow-closeup-4way.png)

![3x3 Cycles Proof: Grazing Guard, Diagonal 45° Fill, Pure Unlit Albedo & Side Relight](docs/images/21-grazing-guard-diag45-compare.png)

### Core Capabilities Since `v1.8.0`

- **4-Language UI (Zero Reload Switch)**: Native support for **`English (en)`**, **`简体中文 (zh-CN)`**, **`日本語 (ja)`**, and **`한국어 (ko)`** — auto-detected from `?lang=`, `localStorage`, or browser locale.
- **True 4K Native Sharp Normal Synthesis + Hemisphere Sanitizer**: Computes multi-frequency tangent normals directly at **`4096×4096`** (`Sculpt / Skin / Metal / Deep Relief`), strips flat-paint false borders, and guarantees **`0` invalid `B < 128` pixels**.
- **3D + 2D UV Split-View Masking (Zero Clipping)**: Click UV islands or brush in 2D while inspecting live 3D relighting — flatten printed cloth without clipping adjacent leather belts, pouches, or bronze buckles.
- **Zero-API Web Relay**: No API key required — export a `1536×1536` unlit transparent view + prompt to ChatGPT / Gemini web, paste the RGBA PNG back (`Cmd/Ctrl+V`), auto-align silhouettes (**`79% → 95%` IoU**), and bake 4K UV in `0.3s`.
- **DirectX (`UE5 -Y`) & OpenGL (`Blender/Unity +Y`) Export + Local Snapshots**: Ready-to-drop ORM/URP maps plus up to 10 deduplicated local IndexedDB history slots.

---

## How It Works & Known Boundaries

Yingwen Workbench is an **engineering-first multi-view 2D projection & signal-based PBR refinement studio**, not an end-to-end native 3D high-poly sculptor:

- **What it excels at**: Upgrading existing UV-mapped AI meshes (`Tripo3D`, `Meshy`, `Rodin`) from blurry low-res textures to crisp 4K Albedo, clean material zone ORM masks, 4K ray-traced AO, and multi-frequency tangent normals in minutes.
- **Why Unlit, Diagonal 45° & Grazing Guard matter**: Single head-on projection cannot conjure occluded side geometry details on its own and leaves baked-in shadows unless delighted. For deep relief crevices, pair **`Strict 60°` / `Standard 68°`** with **`Front-L/R 45°`** oblique fills, then verify in **Unlit (`U`)** and rotating **Light Angle** before export.
- **UV limitation**: Models with overlapping or mirrored UVs share texels across symmetric parts and cannot be painted independently without re-unwrapping first.

---

## Precision 3D + 2D UV Split-View Masking (Zero Clipping)

3D brush strokes alone can accidentally pierce through to overlapping leather belts or waist pouches when trying to erase over-embossed skirt patterns. With the **3D + 2D UV Split Editor**, topological UV islands are automatically segmented with a `2px` seam dilation margin:

- Clicking **2 skirt UV islands** (`10.7%` and `10.3%` UV area) flattened flat cloth patterns (`84.5%` / `81.3%` mask diff) back to base smoothness;
- Adjacent **waist pouch (`0.0%`)**, **vertical belt strips (`0.0%`)**, and **bronze coin buckle (`0.0%`)** kept full 4K relief untouched.

![3D + 2D UV Split-View Editor in Yingwen Workbench](docs/images/18-uv-split-mask-en.png)

![Blender Cycles Comparison: Full 4K Normal vs Old 3D-Only Erase vs New 3D+2D UV Split Mask](docs/images/19-cycles-uv-mask-compare.png)

---

## Real Production Benchmark (`Tripo P2 Raw 4K` vs `Yingwen 4K`)

Measured inside **Blender Cycles (same camera, same 4096×4096 resolution)** across 7 production assets from the *Formless Nuo* dark-fantasy asset pipeline:

![3-Stage Cycles Comparison on Bronze Waist Bell (Raw 4K vs Albedo vs True 4K Normal)](docs/images/17-cycles-3stage-bell-en.png)

| Asset Case | SmartUV Quad Topology | Edge Sharpness (`Raw 4K → Yingwen 4K`) | Verified Alignment & Physical PBR Gains |
|---|---|---:|---|
| **Case 01 · Hero Body** | `27,798` verts / `21,407` quads (`70.28%`) | **`2.25×`** (`0.00940 → 0.02113`) | Warm skin hands preserved at `0.000000` error, collar inlay `408,615 px` merged, `4.61%` metalness |
| **Case 02 · Black-Horn Nuo Mask** | `5,322` verts / `4,638` quads (`77.94%`) | **`2.12×`** (`0.00698 → 0.01480`) | Cleaned `107,311 px` surface dust; `98.623%` hand-fix region locked; Web Relay IoU `79% → 95%` |
| **Case 07 · Nuo Mask Token** | `26,397` verts / `21,880` quads (`70.99%`) | **`1.64×`** (`0.01266 → 0.02080`) | Crisp seal script carved on back, `3.64%` copper beads, packed into shared 4K Atlas with Case 06 |
| **Case 03 · Silver-Horn Nuo Mask** | `5,294` verts / `4,528` quads (`75.32%`) | **`1.45×`** (`0.01686 → 0.02445`) | `dx=-1~1, dy=-1~1`, `IoU 0.985–0.994`; separated `22.74%` hammered silver vs cold aged wood |
| **Case 04 · Dark-Seal Nuo Mask** | `5,269` verts / `4,624` quads (`80.46%`) | **`1.29×`** (`0.02086 → 0.02697`) | `dx=0~2, dy=0~1`, `IoU 0.987–0.995`; eliminated gray wash & back-face bleed |
| **Case 06 · Bronze Waist Bell** | `28,211` verts / `20,762` quads (`71.68%`) | Noise-cleaned (`dx=0, dy=0`) | `IoU 0.982–0.987`; split `59.13%` bronze vs verdigris patina & hemp rope in ORM |
| **Case 08 · Ancient Bronze Ding** | `27,703` verts / `22,374` quads (`73.39%`) | Artifact & stretch repair | Eliminated large white ear-seam blotch & inner wall UV stretch (`IoU 0.9625–0.9930`) |

> Across all **7 exported `4096×4096` normal maps**: `69.55%–97.64%` effective relief coverage, **`0` invalid `B < 128` tangent pixels** (`B_min = 137–138`).

---

## Built-In 4-Language Interface

Switch seamlessly between **English**, **Japanese (日本語)**, **Korean (한국어)**, and **Simplified Chinese (简体中文)** at any time:

![4-Language Workbench Showcase: EN / JA / KO / zh-CN](docs/images/20-multilang-showcase.png)

---

## Download & Install (`v1.8.1` Prebuilt Releases)

Download the standalone archive for your OS from [**GitHub Releases (`v1.8.1`)**](https://github.com/13660960987a-cloud/modddif-workbench/releases/tag/v1.8.1) — bundles its own local Node runtime with **zero external dependencies**:

| Platform | Package | How to Launch |
|---|---|---|
| macOS (Apple Silicon M1–M4) | `YingwenWorkbench-mac-arm64.zip` | Unzip → **Right-click** `.app` → **Open** → **Open** |
| macOS (Intel) | `YingwenWorkbench-mac-x64.zip` | Same as above |
| Windows 10 / 11 (x64) | `YingwenWorkbench-win-x64.zip` | Unzip → Double-click `Start-Yingwen-Workbench.bat` |

- **Language URL override**: Launch with `http://127.0.0.1:PORT/?lang=en` (or pick your language in the top bar; persisted in `localStorage`).
- **Auto-shutdown & local privacy**: The server quits ~3 minutes after closing the browser tab. Optional API keys live strictly on your machine (`~/Library/Application Support/YingwenWorkbench/api.env` on macOS, `%APPDATA%\YingwenWorkbench\api.env` on Windows) and are never exposed to web origins.

---

## Quick Start (4 Steps)

1. **Import Model & Inspect Topology**: Drag & drop any UV-mapped `GLB / OBJ / FBX` (up to `500 MB`). Check live triangle/vertex counts, press `W` to toggle wireframe overlay, and rotate + click **Set as Front**.
2. **Generate 4K Albedo (Zero-API or API)**:
   - *Zero-API Web Relay*: Upload up to 8 reference images (star `#1 Primary Ref`), click **Zero-API Relay**, copy Image 1 (`1536×1536` unlit transparent view) + prompt to ChatGPT/Gemini web, then `Cmd/Ctrl+V` the transparent PNG back for `IoU` auto-alignment & 4K bake.
   - *API Mode*: Click **Generate 6 Views** or single-view touch-up / **Closeup Crop** using any OpenAI-compatible image endpoint.
3. **Synthesize True 4K Sharp Normals & Mask Locally**: Switch top channel to **Normal**, run color-aligned synthesis (`Sculpt / Cloth / Metal / Relief`), tune sliders live, then open **3D + 2D UV Split Editor** to click flat fabric UV islands and keep embroidery/metal razor-sharp.
4. **Material Zones, AO & Engine Export**: Auto-cluster material zones, bake 4K ray-traced AO into ORM, optionally paint roughness/metalness with 3D brushes, and click **Export Maps** (`DirectX` or `OpenGL` Normal, `ORM`, `Unity URP`, `Emissive`, `GLB`).

> Read the complete step-by-step illustrated guide in [**docs/TUTORIAL_EN.md**](docs/TUTORIAL_EN.md).

---

## Engine Export Reference & Shortcuts

| Export Output | Engine / Use Case | Channel Convention | Key | Action |
|---|---|---|---|---|
| `BaseColor PNG` | All engines | sRGB Color | `G` / `P` | Generate 6 Views / Project to UV |
| `Normal PNG (OpenGL)` | Blender / Unity / Godot | `+X, +Y, +Z` | `1` / `2` / `3` | Color / Normal / Emissive |
| `Normal PNG (DirectX)` | **Unreal Engine 5** | **`+X, -Y, +Z` (G-flipped)** | `4` / `5` | Roughness / Metalness 3D Brush |
| `ORM PNG` | Unreal Engine 5 | `R=AO, G=Rough, B=Metal` (Linear) | `W` / `B` / `U` | Wireframe / Compare / Unlit |
| `Unity URP PNG` | Unity URP Lit | MetallicSmoothness + AO | `[` `]` / `X` | Brush Size / Brush vs Eraser |
| `GLB` | Interchange | Embedded 4K maps + NormalScale | `⌘Z` / `F` / `E` | Undo / Reset Camera / Export |

---

## Developer Setup & Automation Bridge

```sh
npm install
npm run dev                # Starts frontend (127.0.0.1:5173) + local proxy (:8787)
npm test                   # Runs all 73 unit tests (no API quota spent)
npm run build              # Builds production bundle to dist/
node scripts/package.mjs   # Builds Mac arm64 / Mac x64 / Windows x64 archives to packages/
```

- Automation API (`window.__workbenchAuto` and `GET /api/automation/guide`): see [docs/AI_HANDOFF.md](docs/AI_HANDOFF.md), [docs/TRIPO_AI_POLICY.md](docs/TRIPO_AI_POLICY.md), and [README_API.md](README_API.md).
- For social announcements & visual assets ready to post on X (Twitter), see [docs/SOCIAL_LAUNCH_X.md](docs/SOCIAL_LAUNCH_X.md).
