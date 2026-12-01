import test from 'node:test';
import assert from 'node:assert/strict';
import { sampleBilinearLuminance, detectNativeTransparency, estimateSilhouetteAlignment } from '../src/matting.js';
import { createSessionGuard } from '../src/session-guard.js';
import { buildWorkbenchHTML } from '../src/workbench-template.js';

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
});

import { alignViewColors } from '../src/texture-engine.js';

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


import { formatMeshStats } from '../src/mesh-stats.js';

test('formatMeshStats 准确格式化单网格与多部件隐藏场景的面数与顶点数', () => {
  assert.equal(formatMeshStats(null), '');
  assert.equal(formatMeshStats({ meshes: 0, faces: 0 }), '');

  const single = formatMeshStats({ meshes: 1, visibleMeshes: 1, faces: 48210, visibleFaces: 48210, vertices: 24512, visibleVertices: 24512 });
  assert.equal(single, '三角面 48,210 · 顶点 24,512 · 1 网格');

  const partial = formatMeshStats({ meshes: 3, visibleMeshes: 2, faces: 60000, visibleFaces: 40000, vertices: 30000, visibleVertices: 20000 });
  assert.equal(partial, '三角面 40,000 · 顶点 20,000 · 网格 2/3');
});
