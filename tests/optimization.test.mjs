import test from 'node:test';
import assert from 'node:assert/strict';
import { sampleBilinearLuminance, detectNativeTransparency, estimateSilhouetteAlignment, computeContainSquareRect } from '../src/matting.js';
import { createSessionGuard } from '../src/session-guard.js';
import { buildWorkbenchHTML } from '../src/workbench-template.js';
import { extractReferencedBlobKeys } from '../src/project-store.js';

test('sampleBilinearLuminance 平滑插值且消除透明边缘暗边污染', () => {
  // 2×2 测试图：(0,0)=纯白不透明，(1,0)=黑色不透明，(0,1)=纯白半透明(预乘)，(1,1)=全透明
  const sd = new Uint8ClampedArray([
    255, 255, 255, 255,   0,   0,   0, 255,
    128, 128, 128, 128,   0,   0,   0,   0,
  ]);
  // 中心点 (0.5, 0) 位于纯白和纯黑正中，应平滑插值到 ~127.5
  const mid = sampleBilinearLuminance(sd, 2, 0.5, 0, 100);
  assert.ok(Math.abs(mid - 127.5) < 1, `期望约 127.5，实际 ${mid}`);

  // 半透明前景边缘 (0, 1)：预乘 RGB=128, Alpha=128，归一化后应还原为真实前景亮度 ~255，而非 128
  const edge = sampleBilinearLuminance(sd, 2, 0, 1, 100);
  assert.ok(edge > 250 && edge <= 255.1, `期望边缘归一化亮度接近 255，实际 ${edge}`);

  // 全透明背景 (1, 1)：Alpha < 0.05，应安全回退到 fallback
  const empty = sampleBilinearLuminance(sd, 2, 1, 1, 137);
  assert.equal(empty, 137);
});

test('createSessionGuard 准确追踪未导出改动与离开前拦截', () => {
  let busy = false;
  const states = [];
  const guard = createSessionGuard({
    isBusy: () => busy,
    onChange: s => states.push(s),
  });

  assert.equal(guard.shouldConfirmLeave(), false);

  guard.markDirty();
  assert.equal(guard.shouldConfirmLeave(), true);
  assert.equal(guard.getState().count, 1);

  guard.markExported(new Date('2026-11-24T14:05:00'));
  assert.equal(guard.shouldConfirmLeave(), false);
  assert.equal(guard.getState().exportedAt, '14:05');

  busy = true;
  assert.equal(guard.shouldConfirmLeave(), true);
  busy = false;

  // 验证 beforeunload 绑定与解绑
  let listener = null;
  const fakeWin = {
    addEventListener(type, fn) { if (type === 'beforeunload') listener = fn; },
    removeEventListener(type, fn) { if (type === 'beforeunload' && listener === fn) listener = null; },
  };
  const detach = guard.attach(fakeWin);
  assert.equal(typeof listener, 'function');

  let prevented = false;
  guard.markDirty();
  const ev = { preventDefault() { prevented = true; }, returnValue: undefined };
  listener(ev);
  assert.equal(prevented, true);
  assert.equal(ev.returnValue, '');

  detach();
  assert.equal(listener, null);
  assert.ok(states.length >= 3);
});

test('buildWorkbenchHTML 包含新增原图对比、保存状态与调优默认值', () => {
  const html = buildWorkbenchHTML();
  assert.ok(html.includes('id="compareBtn"'));
  assert.ok(html.includes('id="compareBanner"'));
  assert.ok(html.includes('id="wireframeBtn"'));
  assert.ok(html.includes('id="meshStatsBadge"'));
  assert.ok(html.includes('id="saveBadge"'));
  assert.ok(html.includes('id="clearDraftBtn"'));
  assert.ok(html.includes('id="historyBtn"'));
  assert.ok(html.includes('id="historyCount"'));
  assert.ok(html.includes('id="historyModal"'));
  assert.ok(html.includes('id="historyList"'));
  assert.ok(html.includes('id="saveSnapshotBtn"'));
  assert.ok(html.includes('id="newBlankProjectBtn"'));
  assert.ok(html.includes('id="webRelayBtn"'));
  assert.ok(html.includes('id="webRelayModal"'));
  assert.ok(html.includes('id="relayAssetList"'));
  assert.ok(html.includes('id="relayCopyPromptBtn"'));
  assert.ok(html.includes('id="relayPromptText"'));
  assert.ok(html.includes('id="relayDropZone"'));
  assert.ok(html.includes('id="relayReadClipboardBtn"'));
  assert.ok(html.includes('id="bannerRelay"'));
  assert.ok(html.includes('id="shortcutBtn"'));
  assert.ok(html.includes('id="aoStrength" type="range" min="0" max="250" value="60"'));
  assert.ok(html.includes('id="shadeCavity" type="range" min="0" max="100" value="55"'));
  assert.ok(html.includes('id="appendModelBtn"'));
  assert.ok(html.includes('id="assemblyBox"'));
  assert.ok(html.includes('id="asmScale"'));
  assert.ok(html.includes('id="asmSnapTop"'));
  assert.ok(html.includes('id="refInput" type="file" accept="image/*" multiple'));
  assert.ok(html.includes('id="refCount"'));
  assert.ok(html.includes('id="refActiveBar"'));
  assert.ok(html.includes('id="refActiveLabel"'));
  assert.ok(html.includes('id="refModeAll"'));
  assert.ok(html.includes('id="refModeOnly"'));
  assert.ok(html.includes('id="imageLightbox"'));
  assert.ok(html.includes('id="normalModeHeight"'));
  assert.ok(html.includes('id="normalModeRgb"'));
  assert.ok(html.includes('id="heightStrength"'));
  assert.ok(html.includes('id="heightFine"'));
  assert.ok(html.includes('id="heightMedium"'));
  assert.ok(html.includes('id="heightBroad"'));
  assert.ok(html.includes('id="heightInvert"'));
  assert.ok(html.includes('id="relayNormalModeBar"'));
  assert.ok(html.includes('id="syncNormalOnProject"'));
  assert.ok(!html.includes('id="syncNormalOnProject" checked'));
  assert.ok(html.includes('id="syncNormalBody"'));
  assert.ok(html.includes('id="syncNormalPresets"'));
  assert.ok(html.includes('id="relayColorModeBar"'));
  assert.ok(html.includes('id="relayGuideTexBtn"'));
  assert.ok(html.includes('id="relayGuideClayBtn"'));
  assert.ok(html.includes('id="relayProjPerspBtn"'));
  assert.ok(html.includes('id="relayProjOrthoBtn"'));
  assert.ok(!html.includes('id="pinWarpBox"'));
  assert.ok(html.includes('id="genEngineSeg"'));
  assert.ok(html.includes('id="comfyPanel"'));
  assert.ok(html.includes('id="tightOrthoToggle"'));
  assert.ok(html.includes('id="strictEditLockToggle"'));
  assert.ok(html.includes('id="relayTightOrthoToggle"'));
  assert.ok(html.includes('id="relayGeoGuidesToggle"'));
  assert.ok(html.includes('id="syncNormalStrength"'));
  assert.ok(html.includes('id="jumpNormalAdjustBtn"'));
  assert.ok(html.includes('id="aiColorToNormalBtn"'));
  assert.ok(html.includes('id="normalFromColorOnly"'));
  assert.ok(html.includes('id="uvNormalPresets"'));
  assert.ok(html.includes('id="uvNormalBlend"'));
  assert.ok(html.includes('id="layerNormalInspector"'));
  assert.ok(html.includes('id="lnGain"'));
  assert.ok(html.includes('id="lnInvertXY"'));
  assert.ok(html.includes('id="lnPresets"'));
  assert.ok(html.includes('id="lnStrength"'));
  assert.ok(html.includes('id="lnFine"'));
  assert.ok(html.includes('id="lnMedium"'));
  assert.ok(html.includes('id="lnBroad"'));
  assert.ok(html.includes('id="lnChroma"'));
  assert.ok(html.includes('id="lnNoise"'));
  assert.ok(html.includes('id="exportNormalFormatBar"'));
  assert.ok(html.includes('id="normalBrushToggle"'));
  assert.ok(html.includes('id="normalBrushPanel"'));
  assert.ok(html.includes('id="nbPresets"'));
  assert.ok(html.includes('id="nbAlphaBtn"'));
  assert.ok(html.indexOf('id="generateBtn"') < html.indexOf('id="refPreview"'));
  assert.ok(html.indexOf('id="generateBtn"') < html.indexOf('id="modelInput"'));
  assert.ok(html.indexOf('id="refPreview"') < html.indexOf('id="modelInput"'));
});

import { alignViewColors, accumulateView, computeGrazingWeight, GRAZING_GUARD_PRESETS } from '../src/texture-engine.js';

test('alignViewColors 基于 UV 重叠区域拉齐新视角亮度与色温', () => {
  const n = 1000;
  const acc = { color: new Uint8ClampedArray(n * 4), weight: new Float32Array(n) };
  const pixels = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    // 基准视角：暖铜色 (120, 100, 80)
    acc.color[p] = 120; acc.color[p + 1] = 100; acc.color[p + 2] = 80; acc.color[p + 3] = 255;
    acc.weight[i] = 1.0;
    // 新视角（如过亮偏冷顶视图）：(150, 140, 120)
    pixels[p] = 150; pixels[p + 1] = 140; pixels[p + 2] = 120; pixels[p + 3] = 255;
  }
  const gain = alignViewColors(acc, pixels, { minOverlap: 100 });
  assert.ok(gain[0] < 0.9 && gain[2] < 0.8, `期望压暗冷色增益，实际 ${gain}`);
  assert.ok(Math.abs(pixels[0] - 120) < 10, `期望红通道接近 120，实际 ${pixels[0]}`);
  assert.ok(Math.abs(pixels[2] - 80) < 15, `期望蓝通道明显拉回暖色，实际 ${pixels[2]}`);
});

import { renderMaskOverlayPixels } from '../src/brush-mask.js';

test('renderMaskOverlayPixels 在全不透明灰度蒙版下清晰区分未涂红罩、已涂青绿留印与亮青边界', () => {
  const W = 5, H = 5;
  const maskData = new Uint8ClampedArray(W * H * 4);
  const outData = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4;
      const painted = x >= 1 && x <= 3 && y >= 1 && y <= 3;
      const v = painted ? 255 : 0;
      maskData[p] = v; maskData[p + 1] = v; maskData[p + 2] = v;
      maskData[p + 3] = 255; // 模拟不透明画布，旧 destination-out 会把整张擦成 Alpha=0
    }
  }
  renderMaskOverlayPixels(maskData, outData, W, H);

  // 未涂外圈 (0,0)：红色半透明遮罩
  assert.ok(outData[0] > 180 && outData[1] < 80 && outData[3] > 80, `未涂区域应呈红色半透明遮罩，实际 [${outData[0]},${outData[1]},${outData[2]},${outData[3]}]`);

  // 已涂中心 (2,2)：清透青绿荧光高亮
  const c = (2 * W + 2) * 4;
  assert.ok(outData[c + 1] > 180 && outData[c + 3] > 40, `已涂内部应呈青绿高亮印记，实际 [${outData[c]},${outData[c + 1]},${outData[c + 2]},${outData[c + 3]}]`);

  // 交界内边 (1,1)：高对比度亮青轮廓线
  const e = (1 * W + 1) * 4;
  assert.ok(outData[e + 1] > 220 && outData[e + 3] > 200, `选区边界应呈现高可见亮青轮廓线，实际 [${outData[e]},${outData[e + 1]},${outData[e + 2]},${outData[e + 3]}]`);
});

test('detectNativeTransparency 准确区分原生透明 PNG 与不透明灰底图', () => {
  const W = 24, H = 24;
  const transparentBorder = new Uint8ClampedArray(W * H * 4);
  const opaqueGrey = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4;
      const inCore = x >= 6 && x < 18 && y >= 6 && y < 18;
      transparentBorder[p] = 40; transparentBorder[p + 1] = 35; transparentBorder[p + 2] = 32;
      transparentBorder[p + 3] = inCore ? 255 : 0;

      opaqueGrey[p] = 119; opaqueGrey[p + 1] = 119; opaqueGrey[p + 2] = 119;
      opaqueGrey[p + 3] = 255;
    }
  }
  assert.equal(detectNativeTransparency(transparentBorder, W, H), true);
  assert.equal(detectNativeTransparency(opaqueGrey, W, H), false);
});

test('estimateSilhouetteAlignment 精准对齐带双孔面具轮廓的缩放与上下漂移，且安全跳过局部特写', () => {
  const S = 128;
  const dstMask = new Uint8Array(S * S);
  const srcMask = new Uint8Array(S * S);

  const isMaskSolid = (nx, ny) => {
    // 椭圆面具外框：center=(0.5, 0.51), rx=0.26, ry=0.36
    const ex = (nx - 0.5) / 0.26;
    const ey = (ny - 0.51) / 0.36;
    if (ex * ex + ey * ey > 1) return 0;
    // 左右对称眼洞
    const lEye = ((nx - 0.38) / 0.055) ** 2 + ((ny - 0.50) / 0.042) ** 2;
    const rEye = ((nx - 0.62) / 0.055) ** 2 + ((ny - 0.50) / 0.042) ** 2;
    if (lEye <= 1 || rEye <= 1) return 0;
    return 1;
  };

  for (let y = 0; y < S; y++) {
    const ny = (y + 0.5) / S;
    for (let x = 0; x < S; x++) {
      const nx = (x + 0.5) / S;
      dstMask[y * S + x] = isMaskSolid(nx, ny);
      // 模拟 ChatGPT 回图相对基准图整体放大 1.09 倍、往上偏移 0.035
      const sxNorm = (nx - 0.5) / 1.09 + 0.5;
      const syNorm = (ny - 0.5 + 0.035) / 1.09 + 0.5;
      srcMask[y * S + x] = isMaskSolid(sxNorm, syNorm);
    }
  }

  const fit = estimateSilhouetteAlignment(srcMask, dstMask, S);
  assert.equal(fit.applied, true);
  assert.ok(fit.afterIoU > 0.94, `期望配准后 IoU > 0.94，实际 ${fit.afterIoU}`);
  assert.ok(fit.afterIoU > fit.beforeIoU + 0.12, `期望 IoU 显著提升，实际 ${fit.beforeIoU} -> ${fit.afterIoU}`);
  assert.ok(fit.sx > 0.88 && fit.sx < 0.95 && fit.ty > 0.025 && fit.ty < 0.045, `期望逆缩放≈0.917、下移≈+0.035，实际 sx=${fit.sx}, ty=${fit.ty}`);

  // 局部特写掩膜（四边都被前景填满）必须安全跳过，不做误缩放
  const closeupMask = new Uint8Array(S * S).fill(1);
  const closeupFit = estimateSilhouetteAlignment(closeupMask, closeupMask, S);
  assert.equal(closeupFit.applied, false);
});

test('computeContainSquareRect 正确保持非 1:1 图像纵横比并居中嵌入正方形', () => {
  const portrait = computeContainSquareRect(1024, 1536, 128);
  assert.equal(portrait.dh, 128);
  assert.ok(Math.abs(portrait.dw - 128 * (1024 / 1536)) < 1e-6);
  assert.ok(Math.abs(portrait.dx - (128 - portrait.dw) * 0.5) < 1e-6);
  assert.equal(portrait.dy, 0);

  const landscape = computeContainSquareRect(1920, 1080, 1024);
  assert.equal(landscape.dw, 1024);
  assert.ok(Math.abs(landscape.dh - 1024 * (1080 / 1920)) < 1e-6);
  assert.equal(landscape.dx, 0);
  assert.ok(Math.abs(landscape.dy - (1024 - landscape.dh) * 0.5) < 1e-6);
});

test('estimateSilhouetteAlignment 支持跨投影大比例差 (0.55×) 与小角度歪斜 (+5°) 自动纠偏', () => {
  const S = 128;
  const isMaskSolid = (nx, ny) => {
    const ex = (nx - 0.5) / 0.24;
    const ey = (ny - 0.5) / 0.34;
    if (ex * ex + ey * ey > 1) return 0;
    const lEye = ((nx - 0.39) / 0.05) ** 2 + ((ny - 0.45) / 0.038) ** 2;
    const rEye = ((nx - 0.61) / 0.05) ** 2 + ((ny - 0.45) / 0.038) ** 2;
    if (lEye <= 1 || rEye <= 1) return 0;
    return 1;
  };

  // 1) 大比例差：满屏正交图 (src 比 dst 大 1/0.55 倍) 对齐工作台透视小视口 (dst)
  const dstBig = new Uint8Array(S * S);
  const srcBig = new Uint8Array(S * S);
  for (let y = 0; y < S; y++) {
    const ny = (y + 0.5) / S;
    for (let x = 0; x < S; x++) {
      const nx = (x + 0.5) / S;
      dstBig[y * S + x] = isMaskSolid((nx - 0.5) / 0.55 + 0.5, (ny - 0.5) / 0.55 + 0.5);
      srcBig[y * S + x] = isMaskSolid(nx, ny);
    }
  }
  const bigFit = estimateSilhouetteAlignment(srcBig, dstBig, S);
  assert.equal(bigFit.applied, true);
  assert.ok(bigFit.afterIoU > 0.92, `期望大比例差配准后 IoU > 0.92，实际 ${bigFit.afterIoU}`);
  assert.ok(bigFit.sx > 0.50 && bigFit.sx < 0.60, `期望缩放接近 0.55，实际 sx=${bigFit.sx}`);

  // 2) 小角度歪斜 (+5°) + 中心位移纠偏（测试非对称头肩轮廓，确保旋转角度可被清晰分辨）
  const isAsymHead = (nx, ny) => {
    const ex = (nx - 0.5) / 0.22;
    const ey = (ny - 0.42) / 0.30;
    const head = ex * ex + ey * ey <= 1;
    const neck = Math.abs(nx - 0.5) < 0.11 && ny >= 0.62 && ny <= 0.86;
    if (!head && !neck) return 0;
    const lEye = ((nx - 0.41) / 0.045) ** 2 + ((ny - 0.40) / 0.035) ** 2;
    const rEye = ((nx - 0.59) / 0.045) ** 2 + ((ny - 0.40) / 0.035) ** 2;
    return (lEye <= 1 || rEye <= 1) ? 0 : 1;
  };
  const dstRot = new Uint8Array(S * S);
  const srcRot = new Uint8Array(S * S);
  const rad = (5 * Math.PI) / 180;
  const c = Math.cos(rad), s = Math.sin(rad);
  for (let y = 0; y < S; y++) {
    const ny = (y + 0.5) / S;
    for (let x = 0; x < S; x++) {
      const nx = (x + 0.5) / S;
      dstRot[y * S + x] = isAsymHead(nx, ny);
      // 模拟源图相对目标顺时针歪了 +5° 且向右下偏 (0.025, -0.02)
      const dx = nx - 0.525, dy = ny - 0.48;
      const rx = dx * c + dy * s + 0.5;
      const ry = -dx * s + dy * c + 0.5;
      srcRot[y * S + x] = isAsymHead(rx, ry);
    }
  }
  const rotFit = estimateSilhouetteAlignment(srcRot, dstRot, S);
  assert.equal(rotFit.applied, true);
  assert.ok(rotFit.afterIoU > 0.93, `期望旋转纠偏后 IoU > 0.93，实际 ${rotFit.afterIoU}`);
  assert.ok(Math.abs(rotFit.rotDeg - (-5)) <= 1.2, `期望逆旋转约 -5°，实际 rotDeg=${rotFit.rotDeg}`);
});


import { formatMeshStats } from '../src/mesh-stats.js';

test('formatMeshStats 准确格式化单网格与多部件隐藏场景的面数与顶点数', () => {
  assert.equal(formatMeshStats(null), '');
  assert.equal(formatMeshStats({ meshes: 0, faces: 0 }), '');

  const single = formatMeshStats({ meshes: 1, visibleMeshes: 1, faces: 48210, visibleFaces: 48210, vertices: 24512, visibleVertices: 24512 });
  assert.equal(single, '三角面 48,210 · 顶点 24,512 · 1 网格');

  const partial = formatMeshStats({ meshes: 3, visibleMeshes: 2, faces: 60000, visibleFaces: 40000, vertices: 30000, visibleVertices: 20000 });
  assert.equal(partial, '三角面 40,000 · 顶点 20,000 · 网格 2/3');
});

import {
  synthesizeMultiFreqNormalPixels,
  synthesizeColorAlignedNormalPixels,
  NORMAL_DETAIL_PRESETS,
  flipNormalGreenPixels,
  sanitizeTangentNormalPixels,
} from '../src/normal-detail.js';
import { buildUvIslandMap, applyUvIslandMask, drawUvBrushMaskStroke } from '../src/uv-islands.js';

test('synthesizeMultiFreqNormalPixels 正确生成 OpenGL 切线空间多频法线并抑制透明轮廓假边', () => {
  const S = 128;
  const rgba = new Uint8ClampedArray(S * S * 4);
  const flatMask = new Uint8ClampedArray(S * S * 4);
  const cx = 64, cy = 64;

  // 1) 纯平高亮带透明外框和内部孔洞，验证轮廓处零假台阶；
  // 2) 带中心光滑凸包（直径 24），验证四象限切线空间方向与凹凸反转。
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const p = (y * S + x) * 4;
      const inFrame = x >= 16 && x < 112 && y >= 16 && y < 112;
      const inHole = Math.hypot(x - 36, y - 36) < 6;
      if (!inFrame || inHole) {
        rgba[p] = 0; rgba[p + 1] = 0; rgba[p + 2] = 0; rgba[p + 3] = 0;
        flatMask[p] = 0; flatMask[p + 1] = 0; flatMask[p + 2] = 0; flatMask[p + 3] = 0;
        continue;
      }
      flatMask[p] = 210; flatMask[p + 1] = 210; flatMask[p + 2] = 210; flatMask[p + 3] = 255;

      const d = Math.hypot(x - cx, y - cy);
      const bump = d < 12 ? 128 + 115 * Math.cos((d / 12) * (Math.PI / 2)) : 128;
      const val = Math.round(bump);
      rgba[p] = val; rgba[p + 1] = val; rgba[p + 2] = val; rgba[p + 3] = 255;
    }
  }

  // 验证轮廓边界与孔洞边缘在纯高度一致时零假台阶偏移
  const flatRes = synthesizeMultiFreqNormalPixels(flatMask, S, S, { strength: 3.0 });
  const flatEdge = [(16 + 24 * S) * 4, (43 + 36 * S) * 4];
  for (const fp of flatEdge) {
    assert.ok(
      Math.abs(flatRes.data[fp] - 128) <= 1 && Math.abs(flatRes.data[fp + 1] - 128) <= 1,
      `透明轮廓/孔洞边缘平地不应出现假边法线，实际 [${flatRes.data[fp]},${flatRes.data[fp + 1]},${flatRes.data[fp + 2]}]`
    );
  }

  const res = synthesizeMultiFreqNormalPixels(rgba, S, S, { strength: 2.5, fine: 1.0, medium: 0.9, broad: 0.3 });
  assert.equal(res.width, S);
  assert.equal(res.height, S);
  assert.ok(res.activePixels > 6000);

  const px = (x, y) => {
    const p = (y * S + x) * 4;
    return [res.data[p], res.data[p + 1], res.data[p + 2], res.data[p + 3]];
  };

  // 透明外圈与内部孔洞必须保持中性法线背景值且 Alpha=0
  assert.deepEqual(px(4, 4), [128, 128, 255, 0]);
  assert.deepEqual(px(36, 36), [128, 128, 255, 0]);

  // 远离凸包的轮廓边界像素 (17, 64) 必须接近纯中性 (128,128,255)
  const edgeFlat = px(17, 64);
  assert.ok(Math.abs(edgeFlat[0] - 128) <= 2 && Math.abs(edgeFlat[1] - 128) <= 2, `外轮廓远端平地应无假凹凸，实际 ${edgeFlat}`);

  // 光滑凸包四象限切线空间方向（OpenGL: 右R>128, 左R<128, 上G>128, 下G<128）
  const rightSlope = px(70, 64);
  const leftSlope = px(58, 64);
  const topSlope = px(64, 58);
  const bottomSlope = px(64, 70);
  assert.ok(rightSlope[0] > 155, `右斜坡应朝右 R>155，实际 ${rightSlope}`);
  assert.ok(leftSlope[0] < 100, `左斜坡应朝左 R<100，实际 ${leftSlope}`);
  assert.ok(topSlope[1] > 155, `上斜坡应朝上 G>155，实际 ${topSlope}`);
  assert.ok(bottomSlope[1] < 100, `下斜坡应朝下 G<100，实际 ${bottomSlope}`);

  // invert=true 应完全翻转凹凸方向
  const invRes = synthesizeMultiFreqNormalPixels(rgba, S, S, { strength: 2.5, fine: 1.0, medium: 0.9, broad: 0.3, invert: true });
  const rp = (70 + 64 * S) * 4;
  const tp = (64 + 58 * S) * 4;
  assert.ok(invRes.data[rp] < 100 && invRes.data[tp + 1] < 100, `反转凹凸后方向应颠倒，实际 [${invRes.data[rp]},${invRes.data[tp + 1]}]`);
});

test('synthesizeColorAlignedNormalPixels 保留同色裂纹凹凸并大幅抑制纯彩绘色块假边且孔洞零光晕', () => {
  const S = 128;
  const rgba = new Uint8ClampedArray(S * S * 4);

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const p = (y * S + x) * 4;
      const inFrame = x >= 16 && x < 112 && y >= 16 && y < 112;
      const inHole = Math.hypot(x - 32, y - 32) < 5;
      if (!inFrame || inHole) {
        rgba[p] = 0; rgba[p + 1] = 0; rgba[p + 2] = 0; rgba[p + 3] = 0;
        continue;
      }

      // 上半部：平坦红色 (195,50,45) 与绿色 (40,145,45) 彩绘撞色边界（x=64 跳变）
      if (y >= 20 && y < 56) {
        if (x < 64) {
          rgba[p] = 195; rgba[p + 1] = 50; rgba[p + 2] = 45; rgba[p + 3] = 255;
        } else {
          rgba[p] = 40; rgba[p + 1] = 145; rgba[p + 2] = 45; rgba[p + 3] = 255;
        }
        continue;
      }

      // 下半部：同色灰石底 (160,160,160) 中央在 x=64 处嵌入一条暗灰裂纹 (65,65,65)
      if (y >= 72 && y < 106 && Math.abs(x - 64) <= 2) {
        rgba[p] = 65; rgba[p + 1] = 65; rgba[p + 2] = 65; rgba[p + 3] = 255;
        continue;
      }

      rgba[p] = 160; rgba[p + 1] = 160; rgba[p + 2] = 160; rgba[p + 3] = 255;
    }
  }

  const noSuppress = synthesizeColorAlignedNormalPixels(rgba, S, S, {
    strength: 2.5,
    chromaSuppress: 0,
  });
  const suppressed = synthesizeColorAlignedNormalPixels(rgba, S, S, {
    strength: 2.5,
    chromaSuppress: 0.85,
  });

  assert.equal(suppressed.width, S);
  assert.equal(suppressed.height, S);
  assert.ok(suppressed.activePixels > 6000);

  const px = (res, x, y) => {
    const p = (y * S + x) * 4;
    return [res.data[p], res.data[p + 1], res.data[p + 2], res.data[p + 3]];
  };

  // 1) 透明外圈与孔洞中心必须输出零光晕中性法线 [128,128,255,0]
  assert.deepEqual(px(suppressed, 4, 4), [128, 128, 255, 0]);
  assert.deepEqual(px(suppressed, 32, 32), [128, 128, 255, 0]);

  // 2) 同色暗灰裂纹斜坡凹凸应完整保留（保留率 > 90%）
  let maxCrackNoSuppress = 0;
  let maxCrackSuppressed = 0;
  for (let x = 60; x <= 68; x++) {
    maxCrackNoSuppress = Math.max(maxCrackNoSuppress, Math.abs(px(noSuppress, x, 88)[0] - 128));
    maxCrackSuppressed = Math.max(maxCrackSuppressed, Math.abs(px(suppressed, x, 88)[0] - 128));
  }
  assert.ok(maxCrackNoSuppress > 20, `未抑制时裂纹应有明显法线斜坡，实际 ${maxCrackNoSuppress}`);
  assert.ok(
    maxCrackSuppressed > maxCrackNoSuppress * 0.9,
    `色度边抑制后同色裂纹保留率应 >90%：抑制后=${maxCrackSuppressed} vs 无抑制=${maxCrackNoSuppress}`
  );

  // 3) 红绿彩绘色块边界的假凹凸斜坡应被大幅抑制（< 无抑制的 35%）
  let maxPaintNoSuppress = 0;
  let maxPaintSuppressed = 0;
  for (let x = 61; x <= 67; x++) {
    maxPaintNoSuppress = Math.max(maxPaintNoSuppress, Math.abs(px(noSuppress, x, 38)[0] - 128));
    maxPaintSuppressed = Math.max(maxPaintSuppressed, Math.abs(px(suppressed, x, 38)[0] - 128));
  }
  assert.ok(maxPaintNoSuppress > 8, `未开启色度抑制时彩绘撞色边界应产生一定斜坡，实际 ${maxPaintNoSuppress}`);
  assert.ok(
    maxPaintSuppressed < maxPaintNoSuppress * 0.35,
    `开启色度抑制后红绿撞色边界假凹凸应 <35%：抑制后=${maxPaintSuppressed} vs 无抑制=${maxPaintNoSuppress}`
  );
});

test('NORMAL_DETAIL_PRESETS 与跨材质 RMS 自适应、底噪过滤、宽核斜坡及 DirectX 绿通道翻转验证', () => {
  // 1) 四套预设完整性检查
  for (const key of ['sculpt', 'skin', 'metal', 'relief']) {
    const p = NORMAL_DETAIL_PRESETS[key];
    assert.ok(p && p.id === key && p.strength > 0 && p.chromaSuppress > 0, `预设 ${key} 字段不完整`);
  }

  // 2) 极低对比暗铁细痕（底 38，裂纹 32）与浅肤毛孔（底 220，毛孔 213）在 autoContrast 下均有清晰凹凸
  const S = 128;
  const makeLowContrast = (base, dip) => {
    const buf = new Uint8ClampedArray(S * S * 4);
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const p = (y * S + x) * 4;
        const v = (x >= 62 && x <= 66 && y >= 24 && y < 104) ? dip : base;
        buf[p] = v; buf[p + 1] = v; buf[p + 2] = v; buf[p + 3] = 255;
      }
    }
    return buf;
  };
  const darkIron = makeLowContrast(38, 32);
  const darkNoAc = synthesizeColorAlignedNormalPixels(darkIron, S, S, { strength: 2.6, autoContrast: 0, noiseFloor: 0 });
  const darkAc = synthesizeColorAlignedNormalPixels(darkIron, S, S, { strength: 2.6, autoContrast: 0.75, noiseFloor: 0 });
  const peakSlope = res => {
    let m = 0;
    for (let x = 58; x <= 70; x++) m = Math.max(m, Math.abs(res.data[(64 * S + x) * 4] - 128));
    return m;
  };
  assert.ok(peakSlope(darkAc) > peakSlope(darkNoAc) * 1.3 && peakSlope(darkAc) >= 30, `暗铁裂纹应被 RMS 自适应明显增强：ac=${peakSlope(darkAc)}, noAc=${peakSlope(darkNoAc)}`);

  const paleSkin = makeLowContrast(220, 213);
  const skinAc = synthesizeColorAlignedNormalPixels(paleSkin, S, S, { ...NORMAL_DETAIL_PRESETS.skin });
  assert.ok(peakSlope(skinAc) >= 20, `浅肤细纹应清晰可见：实际 ${peakSlope(skinAc)}`);

  // 3) ±1 微弱颗粒底噪在 skin 默认 noiseFloor=0.006 下应被干净过滤
  const noisyFlat = new Uint8ClampedArray(S * S * 4);
  for (let i = 0, p = 0; i < S * S; i++, p += 4) {
    const v = 128 + ((i * 17 + (i % 7)) % 3) - 1;
    noisyFlat[p] = v; noisyFlat[p + 1] = v; noisyFlat[p + 2] = v; noisyFlat[p + 3] = 255;
  }
  const denoised = synthesizeColorAlignedNormalPixels(noisyFlat, S, S, { strength: 2.8, noiseFloor: 0.006, autoContrast: 0.8 });
  let maxNoiseDev = 0;
  for (let p = 0; p < denoised.data.length; p += 4) {
    maxNoiseDev = Math.max(maxNoiseDev, Math.abs(denoised.data[p] - 128), Math.abs(denoised.data[p + 1] - 128));
  }
  assert.ok(maxNoiseDev <= 2, `微弱颗粒底噪应被 noiseFloor 过滤为平地，实际最大偏离 ${maxNoiseDev}`);

  // 4) 16px 宽中频平滑浮雕坡：宽核求导应在坡体中段保持扎实梯度
  const rampRgba = new Uint8ClampedArray(S * S * 4);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const p = (y * S + x) * 4;
      const t = Math.max(0, Math.min(1, (x - 48) / 16));
      const v = Math.round(90 + 110 * (1 - Math.cos(Math.PI * t)) * 0.5);
      rampRgba[p] = v; rampRgba[p + 1] = v; rampRgba[p + 2] = v; rampRgba[p + 3] = 255;
    }
  }
  const rampNorm = synthesizeColorAlignedNormalPixels(rampRgba, S, S, { ...NORMAL_DETAIL_PRESETS.relief });
  assert.ok(Math.abs(rampNorm.data[(64 * S + 56) * 4] - 128) >= 20, `16px 宽浮雕坡应有扎实斜率，实际 R=${rampNorm.data[(64 * S + 56) * 4]}`);

  // 5) flipNormalGreenPixels 仅翻转绿色通道
  const sample = new Uint8ClampedArray([180, 200, 240, 255, 60, 40, 250, 128]);
  flipNormalGreenPixels(sample);
  assert.deepEqual([...sample], [180, 55, 240, 255, 60, 215, 250, 128]);
});

test('零彩绘内框与零振铃光滑半球验证', () => {
  const S = 128;
  const rgba = new Uint8ClampedArray(S * S * 4);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const p = (y * S + x) * 4;
      let r = 128, g = 128, b = 128;
      // 上半部平坦红绿撞色矩形（外底 128 灰）
      if (y >= 16 && y <= 50 && x >= 22 && x < 64) {
        r = 195; g = 55; b = 50;
      } else if (y >= 16 && y <= 50 && x >= 64 && x <= 106) {
        r = 45; g = 145; b = 50;
      } else {
        // 下半部光滑大白半球 (cx=64, cy=90, radius=18)
        const d = Math.hypot(x - 64, y - 90);
        if (d < 18) {
          const v = Math.round(128 + 115 * Math.cos((d / 18) * (Math.PI / 2)));
          r = v; g = v; b = v;
        }
      }
      rgba[p] = r; rgba[p + 1] = g; rgba[p + 2] = b; rgba[p + 3] = 255;
    }
  }

  const res = synthesizeColorAlignedNormalPixels(rgba, S, S, { ...NORMAL_DETAIL_PRESETS.sculpt });
  const px = (x, y) => {
    const p = (y * S + x) * 4;
    return [res.data[p], res.data[p + 1], res.data[p + 2]];
  };

  // 1) 红绿平坦矩形内侧 0~22px、外沿及中央交界必须全区平坦（零虚假内框）
  let maxPaintDev = 0;
  for (let y = 14; y <= 52; y++) {
    for (let x = 20; x <= 108; x++) {
      const [nr, ng] = px(x, y);
      maxPaintDev = Math.max(maxPaintDev, Math.abs(nr - 128), Math.abs(ng - 128));
    }
  }
  assert.ok(maxPaintDev <= 10, `平坦彩绘矩形从边到内应无任何假边内框，实际最大偏离 ${maxPaintDev}`);

  // 2) 下半部白半球四象限斜坡饱和正确，且半径外圈 2~6px 无 DoG 反向凹槽振铃
  assert.ok(px(53, 90)[0] < 110, `左坡应朝左 R<110，实际 ${px(53, 90)}`);
  assert.ok(px(75, 90)[0] > 145, `右坡应朝右 R>145，实际 ${px(75, 90)}`);
  assert.ok(px(64, 79)[1] > 145, `上坡应朝上 G>145，实际 ${px(64, 79)}`);
  assert.ok(px(64, 101)[1] < 110, `下坡应朝下 G<110，实际 ${px(64, 101)}`);
  for (const x of [84, 86, 88]) {
    const rightRing = px(x, 90);
    assert.ok(rightRing[0] >= 124, `凸包右外圈 x=${x} 不应出现反向振铃凹沟 R<124，实际 ${rightRing}`);
  }
});

test('紧致高频核锐度与零 B<128 及 skin 预设稳定性验证', () => {
  const S = 256;
  const rgba = new Uint8ClampedArray(S * S * 4);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const p = (y * S + x) * 4;
      // 细窄 2px 雕刻纹路 + 锐利台阶 + 中性灰底
      let v = 128;
      if (x >= 126 && x <= 128 && y >= 40 && y <= 216) v = 190;
      else if (Math.abs(y - 128) <= 1 && x >= 40 && x <= 216) v = 76;
      rgba[p] = v; rgba[p + 1] = v; rgba[p + 2] = v; rgba[p + 3] = 255;
    }
  }
  const sharp = synthesizeColorAlignedNormalPixels(rgba, S, S, { ...NORMAL_DETAIL_PRESETS.sculpt });
  const soft = synthesizeColorAlignedNormalPixels(rgba, S, S, { strength: 2.6, fine: 0.5, medium: 1.1, broad: 0.5, chromaSuppress: 0.72, noiseFloor: 0.005 });
  const measureRatio = res => {
    let d1Sum = 0, d4Sum = 0, negZ = 0;
    for (let y = 40; y <= 216; y++) {
      for (let x = 40; x <= 212; x++) {
        const p = (y * S + x) * 4;
        if (res.data[p + 2] < 128) negZ++;
        d1Sum += Math.abs(res.data[p] - res.data[p + 4]);
        d4Sum += Math.abs(res.data[p] - res.data[p + 16]);
      }
    }
    return { ratio: d1Sum / Math.max(1e-6, d4Sum), negZ };
  };
  const sharpStat = measureRatio(sharp);
  const softStat = measureRatio(soft);
  assert.equal(sharpStat.negZ, 0, '不允许出现背向法线 B < 128');
  assert.ok(sharpStat.ratio > softStat.ratio && sharpStat.ratio >= 0.32, `细刻线 1px/4px 高频锐度比应显著高于偏糊配置：sharp=${sharpStat.ratio.toFixed(3)}, soft=${softStat.ratio.toFixed(3)}`);
  // 确认未改动 skin 预设
  assert.equal(NORMAL_DETAIL_PRESETS.skin.strength, 1.9);
  assert.equal(NORMAL_DETAIL_PRESETS.skin.fine, 1.05);
  assert.equal(NORMAL_DETAIL_PRESETS.skin.medium, 0.55);
  assert.equal(NORMAL_DETAIL_PRESETS.skin.broad, 0.15);
  assert.equal(NORMAL_DETAIL_PRESETS.skin.noiseFloor, 0.006);
});

test('extractReferencedBlobKeys 完整收集法线局部蒙版 maskEntries 键', () => {
  const keys = extractReferencedBlobKeys({
    model: { blobKey: 'model:main' },
    layers: [
      {
        id: 'l-normal-1',
        entries: [{ recordIdx: 0, blobKey: 'layer:l-normal-1:0' }],
        maskEntries: [
          { recordIdx: 0, blobKey: 'layer-mask:l-normal-1:0' },
          { recordIdx: 1, blobKey: 'layer-mask:l-normal-1:1' },
        ],
      },
    ],
  });
  assert.ok(keys.has('layer:l-normal-1:0'));
  assert.ok(keys.has('layer-mask:l-normal-1:0'));
  assert.ok(keys.has('layer-mask:l-normal-1:1'));
});

test('sanitizeTangentNormalPixels 修复负 Z 非法像素并保持合法像素不变', () => {
  const px = new Uint8ClampedArray([
    128, 128, 255, 255,   // 正常中性法线
    210,  40, 114, 255,   // 异常负 Z（B < 128）像素
    160,  96, 251, 255,   // 正常斜坡法线
  ]);
  const fixed = sanitizeTangentNormalPixels(px);
  assert.equal(fixed, 1);
  // 合法像素原封不动
  assert.deepEqual([...px.slice(0, 4)], [128, 128, 255, 255]);
  assert.deepEqual([...px.slice(8, 12)], [160, 96, 251, 255]);
  // 异常像素重建到单位正半球且 B >= 128
  assert.ok(px[6] >= 128 && px[6] <= 255, `期望修复后 B>=128，实际 ${px[6]}`);
  const nx = px[4] / 127.5 - 1;
  const ny = px[5] / 127.5 - 1;
  const nz = px[6] / 127.5 - 1;
  const len = Math.hypot(nx, ny, nz);
  assert.ok(Math.abs(len - 1) < 0.03, `期望重建为单位向量，实际长度 ${len}`);
  assert.equal(px[7], 255);
});

test('buildUvIslandMap 将分离的 UV 三角形聚为独立 UV 岛并执行 2px 安全扩张', () => {
  const S = 64;
  // 2 个共享边/完全分离的 UV 三角形：大岛在左上 (0.1..0.45, canonical y 0.1..0.45 -> uv y 0.55..0.9)，小岛在右下
  const uvs = [
    0.1, 0.9,  0.45, 0.9,  0.1, 0.55,   // 大三角形 (像素面积约 (0.35*64)^2 / 2)
    0.65, 0.35, 0.85, 0.35, 0.65, 0.15, // 小三角形 (与大岛相距甚远)
  ];
  const mockGeometry = {
    attributes: {
      uv: {
        count: uvs.length / 2,
        getX: i => uvs[i * 2],
        getY: i => uvs[i * 2 + 1],
      },
    },
    groups: [],
  };
  const { size, map, islands } = buildUvIslandMap(mockGeometry, 0, S);
  assert.equal(size, S);
  assert.equal(islands.length, 2, `期望分出 2 个独立 UV 岛，实际 ${islands.length}`);
  assert.ok(islands[0].pixelCount > islands[1].pixelCount, '应按像素面积降序编号');

  // 大岛内部质心与外 1px 扩张像素均归属岛 0
  const insideIdx = islands[0].cy * S + islands[0].cx;
  assert.equal(map[insideIdx], 0);
  // minX = round(0.1*64) = 6，检查 1px 外扩缝隙 (minX - 1, cy) 也被扩张填充为 0
  const padX = Math.max(0, islands[0].bbox[0] - 1);
  assert.equal(map[islands[0].cy * S + padX], 0);
  // 小岛质心归属岛 1，不会被扩张侵占
  assert.equal(map[islands[1].cy * S + islands[1].cx], 1);
  // 中心远端空白区仍是 -1
  assert.equal(map[Math.floor(S / 2) * S + Math.floor(S / 2)], -1);
});

test('applyUvIslandMask 与 drawUvBrushMaskStroke 精准控制单岛与局部画笔蒙版', () => {
  const S = 32;
  const uvs = [
    0.05, 0.95,  0.40, 0.95,  0.05, 0.60, // 岛 0 (大)
    0.65, 0.35,  0.90, 0.35,  0.65, 0.10, // 岛 1 (小)
  ];
  const mockGeometry = {
    attributes: {
      uv: {
        count: uvs.length / 2,
        getX: i => uvs[i * 2],
        getY: i => uvs[i * 2 + 1],
      },
    },
    groups: [],
  };
  const { map, islands } = buildUvIslandMap(mockGeometry, 0, S);
  const rgba = new Uint8ClampedArray(S * S * 4).fill(255);

  const changed = applyUvIslandMask(rgba, map, 0, 'erase');
  assert.ok(changed > 0);
  // 岛 0 质心已擦除为 alpha=0，岛 1 质心完整保留 alpha=255
  const c0 = (islands[0].cy * S + islands[0].cx) * 4;
  const c1 = (islands[1].cy * S + islands[1].cx) * 4;
  assert.equal(rgba[c0 + 3], 0);
  assert.equal(rgba[c1 + 3], 255);

  // 用 2D 画笔恢复岛 0 中心一点区域
  const touched = drawUvBrushMaskStroke(rgba, S, [{ x: islands[0].cx, y: islands[0].cy }], {
    radius: 3,
    hardness: 0.9,
    flow: 1,
    mode: 'paint',
  });
  assert.ok(touched > 0);
  assert.equal(rgba[c0 + 3], 255);
  assert.equal(rgba[c1 + 3], 255);
});

test('computeGrazingWeight 双法线防拉丝门控与 accumulateView a^6 主导加权', () => {
  // 1. 掠射角（facing=0.20）低于标准阈值 0.36，直接截断为 0
  assert.equal(computeGrazingWeight(0.20, 0.20), 0);

  // 2. 顶点平滑法线偏高（facing=0.65）但真实几何面陡峭（geoFacing=0.22），须被双法线门控拦停为 0
  assert.equal(computeGrazingWeight(0.65, 0.22), 0);
  assert.equal(computeGrazingWeight(0.65, -0.22), 0);

  // 3. 正对表面（facing=0.90, geoFacing=0.88）获得满分权重 1
  assert.equal(computeGrazingWeight(0.90, 0.88), 1);

  // 4. 校验严格/标准/宽松档位严格递增放宽
  assert.ok(GRAZING_GUARD_PRESETS.strict.fade[0] > GRAZING_GUARD_PRESETS.standard.fade[0]);
  assert.ok(GRAZING_GUARD_PRESETS.standard.fade[0] > GRAZING_GUARD_PRESETS.relaxed.fade[0]);

  // 5. accumulateView 采用 a^6 融合，使正对斜 45° 视角相对倾斜正视图以 >20:1 压倒性胜出
  const acc = { color: new Uint8ClampedArray(4), weight: new Float32Array(1) };
  const obliqueFront = new Uint8ClampedArray([255, 0, 0, Math.round(0.52 * 255)]);
  const headOnDiag45 = new Uint8ClampedArray([0, 255, 0, Math.round(0.88 * 255)]);
  accumulateView(acc, obliqueFront);
  const wFront = acc.weight[0];
  accumulateView(acc, headOnDiag45);
  const wDiag = acc.weight[0] - wFront;
  assert.ok(wDiag / wFront > 20, `期望 a^6 主导比 > 20，实际 ${(wDiag / wFront).toFixed(2)}`);
  assert.ok(acc.color[1] > 240 && acc.color[0] < 15, `期望斜 45° 正对视角颜色占绝对主导，实际 RGB=(${acc.color[0]},${acc.color[1]},${acc.color[2]})`);
});
