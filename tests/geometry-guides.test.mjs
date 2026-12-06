import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeTightOrthoFrustum,
  buildOpenAIEditMaskPixels,
} from '../src/geometry-guides.js';

test('computeTightOrthoFrustum 正确计算紧裁切偏心正交视锥与前景线性深度范围', () => {
  // 模拟一个偏右下方、Z 范围 [-2.8, -1.4]（深度 1.4 ~ 2.8）的人头包围盒顶点
  const pts = [
    [0.1, -0.2, -1.4],
    [0.5, -0.2, -1.4],
    [0.1, 0.4, -2.8],
    [0.5, 0.4, -2.8],
  ];
  const f = computeTightOrthoFrustum(pts, { padding: 1.06 });

  // 中心应在 cx = 0.3, cy = 0.1
  assert.ok(Math.abs(f.cx - 0.3) < 1e-6);
  assert.ok(Math.abs(f.cy - 0.1) < 1e-6);

  // halfX = 0.2, halfY = 0.3 -> max = 0.3 * 1.06 = 0.318
  assert.ok(Math.abs(f.half - 0.318) < 1e-6);
  assert.ok(Math.abs(f.left - (0.3 - 0.318)) < 1e-6);
  assert.ok(Math.abs(f.right - (0.3 + 0.318)) < 1e-6);
  assert.ok(Math.abs(f.bottom - (0.1 - 0.318)) < 1e-6);
  assert.ok(Math.abs(f.top - (0.1 + 0.318)) < 1e-6);

  // 深度应精确对应 [-z] 范围 [1.4, 2.8]
  assert.ok(Math.abs(f.depthNear - 1.4) < 1e-6);
  assert.ok(Math.abs(f.depthFar - 2.8) < 1e-6);
  assert.ok(f.near < f.depthNear && f.near >= 0.01);
  assert.ok(f.far > f.depthFar);
});

test('buildOpenAIEditMaskPixels 严格写入前景 alpha=0 可重绘区并外扩轮廓保护锯齿、背景写入 alpha=255', () => {
  const w = 16;
  const h = 16;
  const rgba = new Uint8ClampedArray(w * h * 4);

  // 在中心 [6..9] × [6..9] 放置实心前景主体
  for (let y = 6; y <= 9; y++) {
    for (let x = 6; x <= 9; x++) {
      const p = (y * w + x) * 4;
      rgba[p] = 220;
      rgba[p + 1] = 190;
      rgba[p + 2] = 175;
      rgba[p + 3] = 255;
    }
  }

  const mask = buildOpenAIEditMaskPixels(rgba, w, h, { alphaThreshold: 20, dilatePx: 2 });

  // 主体中心必须为 alpha = 0（OpenAI edits 语义：允许重绘）
  const centerIdx = (7 * w + 7) * 4;
  assert.equal(mask[centerIdx + 3], 0);

  // 紧邻主体的 2px 安全外扩像素（例如 x=4, y=7）也必须为 alpha = 0
  const dilateIdx = (7 * w + 4) * 4;
  assert.equal(mask[dilateIdx + 3], 0);

  // 远离主体的外围背景（例如 (0,0) 与 (15,15)）必须锁死为中性灰且 alpha = 255
  for (const [bx, by] of [[0, 0], [15, 0], [0, 15], [15, 15]]) {
    const bp = (by * w + bx) * 4;
    assert.equal(mask[bp], 119);
    assert.equal(mask[bp + 1], 119);
    assert.equal(mask[bp + 2], 119);
    assert.equal(mask[bp + 3], 255);
  }
});
