import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWebRelayItems, buildWebRelayPrompt } from '../src/web-relay.js';

test('buildWebRelayItems 按图1无光视角基准 + 图2主参考 + 其余辅助参考编号输出，支持透明底视角标识', () => {
  const items = buildWebRelayItems({
    viewportImage: 'data:image/png;base64,viewport',
    transparentViewport: true,
    references: [
      { id: 'r1', name: '正面设定.png', role: 'front', dataUrl: 'data:image/png;base64,ref1' },
      { id: 'r2', name: '细节纹样.png', role: 'detail', dataUrl: 'data:image/png;base64,ref2' },
    ],
    roleMap: { front: '正面', detail: '细节', auto: '通用' },
  });

  assert.equal(items.length, 3);
  assert.equal(items[0].index, 1);
  assert.equal(items[0].kind, 'viewport');
  assert.match(items[0].badge, /图 1/);
  assert.match(items[0].title, /透明底无光视角图/);
  assert.equal(items[0].isPrimary, false);

  assert.equal(items[1].index, 2);
  assert.equal(items[1].kind, 'reference');
  assert.equal(items[1].isPrimary, true);
  assert.match(items[1].badge, /★ 图 2 · 主参考/);
  assert.match(items[1].title, /正面设定\.png（正面）/);

  assert.equal(items[2].index, 3);
  assert.equal(items[2].kind, 'reference');
  assert.equal(items[2].isPrimary, false);
  assert.match(items[2].badge, /图 3 · 辅助参考/);
});

test('buildWebRelayPrompt 生成网页端上传顺序说明、主参考优先级与透明底 PNG 单图输出约束', () => {
  const refs = [{ role: 'front' }, { role: 'detail' }];
  const colorPrompt = buildWebRelayPrompt({
    channel: 'color',
    extra: '暗金刺绣',
    references: refs,
    primaryIndex: 0,
  });
  assert.match(colorPrompt, /Attach images in this exact order/);
  assert.match(colorPrompt, /Image 1: The transparent-background PNG 3D model viewport render/);
  assert.match(colorPrompt, /Image 2: PRIMARY front reference/);
  assert.match(colorPrompt, /Image 3: Secondary detail reference/);
  assert.match(colorPrompt, /Prioritize Image 2/);
  assert.match(colorPrompt, /暗金刺绣/);
  assert.match(colorPrompt, /TRUE TRANSPARENT BACKGROUND/);
  assert.match(colorPrompt, /cutouts\/holes/);

  const onlyPrompt = buildWebRelayPrompt({
    channel: 'color',
    references: [{ role: 'auto' }],
    refOnlyActive: true,
  });
  assert.match(onlyPrompt, /Image 2: The PRIMARY appearance reference/);

  const normalCloseupPrompt = buildWebRelayPrompt({
    channel: 'normal',
    closeup: true,
    references: [{ role: 'material' }],
  });
  assert.match(normalCloseupPrompt, /CAMERA\/VIEW-SPACE normal image/);
  assert.match(normalCloseupPrompt, /CLOSE-UP/);
  assert.match(normalCloseupPrompt, /RGB\(128,128,255\)/);

  const normalHeightPrompt = buildWebRelayPrompt({
    channel: 'normal',
    normalMode: 'height',
    references: [{ role: 'front' }],
  });
  assert.match(normalHeightPrompt, /GRAYSCALE HEIGHT \/ BUMP RELIEF MAP/);
  assert.match(normalHeightPrompt, /COLOR-TO-RELIEF REGISTRATION/);
  assert.match(normalHeightPrompt, /Pure white \(#FFFFFF\) represents raised carvings/);
  assert.match(normalHeightPrompt, /ignore flat paint color differences/);
  assert.match(normalHeightPrompt, /TRUE TRANSPARENT BACKGROUND/);

  const emissivePrompt = buildWebRelayPrompt({
    channel: 'emissive',
    references: [{ role: 'auto' }],
  });
  assert.match(emissivePrompt, /#000000/);

  // 已上色贴图 → AI 语义高度图接力模式：仅发图 1 且提示词不含不存在的 Image 2
  const fromColorItems = buildWebRelayItems({
    viewportImage: 'data:image/png;base64,coloredView',
    transparentViewport: true,
    references: [],
    fromColorMap: true,
  });
  assert.equal(fromColorItems.length, 1);
  assert.equal(fromColorItems[0].badge, '图 1 · 已上色颜色基准');
  assert.match(fromColorItems[0].title, /已上色透明底颜色视图/);

  const fromColorPrompt = buildWebRelayPrompt({
    channel: 'normal',
    normalMode: 'height',
    references: [],
    fromColorMap: true,
  });
  assert.match(fromColorPrompt, /COLOR-MAP-TO-HEIGHT CONVERTER/);
  assert.match(fromColorPrompt, /STRICT PIGMENT SEPARATION/);
  assert.doesNotMatch(fromColorPrompt, /\bImage 2\b/);
});
