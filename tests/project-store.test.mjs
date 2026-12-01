import test from 'node:test';
import assert from 'node:assert/strict';
import { createProjectStore, extractReferencedBlobKeys } from '../src/project-store.js';

/**
 * 构造可检验调用次数的内存存储 Mock，用于验证增量去重、跨快照共享与全局孤儿清理。
 */
function createMemoryStorage() {
  const meta = new Map();
  const blobs = new Map();
  const stats = { putBlobCalls: [], deleteBlobCalls: [], clearCalls: 0 };

  return {
    meta,
    blobs,
    stats,
    async getMeta(key) {
      const v = meta.get(key);
      return v ? structuredClone(v) : undefined;
    },
    async putMeta(key, val) {
      meta.set(key, structuredClone(val));
    },
    async deleteMeta(key) {
      meta.delete(key);
    },
    async getBlob(key) {
      return blobs.get(key);
    },
    async putBlob(key, blob) {
      stats.putBlobCalls.push(key);
      blobs.set(key, blob);
    },
    async deleteBlob(key) {
      stats.deleteBlobCalls.push(key);
      blobs.delete(key);
    },
    async listBlobKeys() {
      return [...blobs.keys()];
    },
    async clearAll() {
      stats.clearCalls += 1;
      meta.clear();
      blobs.clear();
    },
  };
}

test('extractReferencedBlobKeys 完整收集模型、部件、缩略图、辅助贴图、参考图、图层与待投射图键', () => {
  const keys = extractReferencedBlobKeys({
    thumbBlobKey: 'thumb:p1:1',
    model: {
      blobKey: 'model:main',
      parts: [{ blobKey: 'part:head' }, { mirroredFromId: 'p1' }],
      auxBlobs: [{ recordIdx: 0, aoBlobKey: 'aux:ao:0', ormBaseBlobKey: 'aux:orm:0' }],
    },
    references: [{ id: 'r1', blobKey: 'ref:1' }, { id: 'r2', blobKey: 'ref:2' }],
    layers: [
      { id: 'l1', sourceBlobKey: 'layer-src:1', entries: [{ recordIdx: 0, blobKey: 'layer:1:0' }] },
      { id: 'l2', entries: [{ recordIdx: 0, blobKey: 'layer:2:0' }, { recordIdx: 1, blobKey: 'layer:2:1' }] },
    ],
    pendingSources: {
      color: { blobKey: 'pending:color' },
      normal: null,
    },
  });

  assert.deepEqual(
    [...keys].sort(),
    [
      'aux:ao:0',
      'aux:orm:0',
      'layer-src:1',
      'layer:1:0',
      'layer:2:0',
      'layer:2:1',
      'model:main',
      'part:head',
      'pending:color',
      'ref:1',
      'ref:2',
      'thumb:p1:1',
    ],
  );
});

test('createProjectStore 支持增量去重写入、孤儿 Blob 自动清理、恢复加载与清空草稿', async () => {
  const storage = createMemoryStorage();
  const statuses = [];
  const store = createProjectStore({ storage, onStatusChange: s => statuses.push(s.state) });

  let encodedLayer1 = 0;
  const meta1 = {
    savedAt: '19:01',
    model: { name: 'P2', blobKey: 'model:1', parts: [], auxBlobs: [] },
    references: [{ id: 'r1', blobKey: 'ref:1' }],
    layers: [{ id: 'l1', entries: [{ recordIdx: 0, blobKey: 'layer:1:0' }] }],
    pendingSources: {},
  };
  const providers1 = new Map([
    ['model:1', new Blob(['glb-main'])],
    ['ref:1', async () => new Blob(['ref-1'])],
    ['layer:1:0', async () => { encodedLayer1 += 1; return new Blob(['layer-1']); }],
  ]);

  await store.saveSnapshot({ meta: meta1, blobProviders: providers1 });
  assert.deepEqual(storage.stats.putBlobCalls.sort(), ['layer:1:0', 'model:1', 'ref:1']);
  assert.equal(encodedLayer1, 1);

  // 第二次保存同一项目仅新增 layer:2:0，已有模型、参考图与 layer:1:0 不应重复编码和写入
  const meta2 = {
    savedAt: '19:02',
    model: { name: 'P2', blobKey: 'model:1', parts: [], auxBlobs: [] },
    references: [{ id: 'r1', blobKey: 'ref:1' }],
    layers: [
      { id: 'l1', entries: [{ recordIdx: 0, blobKey: 'layer:1:0' }] },
      { id: 'l2', entries: [{ recordIdx: 0, blobKey: 'layer:2:0' }] },
    ],
    pendingSources: {},
  };
  const providers2 = new Map([
    ['model:1', new Blob(['glb-main'])],
    ['ref:1', async () => new Blob(['ref-1'])],
    ['layer:1:0', async () => { encodedLayer1 += 1; return new Blob(['layer-1']); }],
    ['layer:2:0', async () => new Blob(['layer-2'])],
  ]);

  storage.stats.putBlobCalls = [];
  await store.saveSnapshot({ meta: meta2, blobProviders: providers2 });
  assert.deepEqual(storage.stats.putBlobCalls, ['layer:2:0']);
  assert.equal(encodedLayer1, 1);

  // 删除 layer:1:0 并保存后，孤儿 Blob 应被自动回收
  const meta3 = {
    savedAt: '19:03',
    model: { name: 'P2', blobKey: 'model:1', parts: [], auxBlobs: [] },
    references: [{ id: 'r1', blobKey: 'ref:1' }],
    layers: [{ id: 'l2', entries: [{ recordIdx: 0, blobKey: 'layer:2:0' }] }],
    pendingSources: {},
  };
  await store.saveSnapshot({ meta: meta3, blobProviders: providers2 });
  assert.deepEqual(storage.stats.deleteBlobCalls, ['layer:1:0']);
  assert.equal(storage.blobs.has('layer:1:0'), false);

  // 模拟页面刷新：创建新的 Store 实例加载快照并继续增量写入
  const reloadedStore = createProjectStore({ storage });
  const loaded = await reloadedStore.loadSnapshot();
  assert.equal(loaded.meta.savedAt, '19:03');
  assert.deepEqual([...loaded.blobs.keys()].sort(), ['layer:2:0', 'model:1', 'ref:1']);

  storage.stats.putBlobCalls = [];
  await reloadedStore.saveSnapshot({ meta: meta3, blobProviders: providers2 });
  assert.deepEqual(storage.stats.putBlobCalls, []);

  // 清空草稿
  await reloadedStore.clearSnapshot();
  assert.equal(storage.stats.clearCalls, 1);
  assert.equal(await reloadedStore.loadSnapshot(), null);
  assert.ok(statuses.includes('saving'));
  assert.ok(statuses.includes('saved'));
});

test('createProjectStore 支持至少 5~10 条多历史项目存储、共享资源引用回收、改名与旧版迁移', async () => {
  const storage = createMemoryStorage();
  const store = createProjectStore({ storage, maxHistory: 6 });

  // 连续保存 7 条不同记录（验证上限淘汰最旧 1 条，保留最新 6 条 > 5 条）
  for (let i = 1; i <= 7; i++) {
    const id = `proj-${i}`;
    // proj-1..proj-4 共享 shared-model，同时每条各自拥有 unique-blob
    const sharedModelKey = i <= 4 ? 'model:shared' : `model:${i}`;
    await store.saveSnapshot({
      id,
      title: `角色方案 ${i}`,
      kind: i % 2 === 0 ? 'snapshot' : 'auto',
      makeActive: i === 7,
      meta: {
        updatedAt: 1000 + i,
        savedAt: `11-30 22:0${i}`,
        thumbBlobKey: `thumb:${i}`,
        ui: { prompt: `风格描述 ${i}` },
        model: { name: `角色${i}`, blobKey: sharedModelKey, parts: [], auxBlobs: [] },
        references: [],
        layers: [{ id: `layer-${i}`, entries: [{ recordIdx: 0, blobKey: `layer-uniq:${i}` }] }],
        pendingSources: {},
      },
      blobProviders: new Map([
        ['thumb:' + i, new Blob([`thumb-${i}`])],
        [sharedModelKey, new Blob([`mdl-${sharedModelKey}`])],
        [`layer-uniq:${i}`, new Blob([`layer-${i}`])],
      ]),
    });
  }

  const list = await store.listHistory();
  assert.equal(list.items.length, 6);
  assert.equal(list.activeId, 'proj-7');
  assert.equal(list.items[0].id, 'proj-7');
  assert.equal(list.items[5].id, 'proj-2');
  assert.ok(list.items[0].thumbBlob instanceof Blob);

  // proj-1 被淘汰，它的独有 Blob 应已被回收；但共享模型仍被 proj-2..4 使用，不能被删
  assert.equal(storage.blobs.has('layer-uniq:1'), false);
  assert.equal(storage.blobs.has('thumb:1'), false);
  assert.equal(storage.blobs.has('model:shared'), true);

  // 翻看并回档较早的第 3 条历史方案
  const loaded3 = await store.loadSnapshot('proj-3');
  assert.equal(loaded3.meta.ui.prompt, '风格描述 3');
  assert.equal(loaded3.blobs.get('model:shared') instanceof Blob, true);

  // 重命名
  const renamed = await store.renameHistory('proj-3', '林初雪-定稿版');
  assert.equal(renamed.title, '林初雪-定稿版');
  const listAfterRename = await store.listHistory();
  assert.equal(listAfterRename.activeId, 'proj-3');
  assert.equal(listAfterRename.items.find(x => x.id === 'proj-3')?.title, '林初雪-定稿版');

  // 删除 proj-2 和 proj-3，proj-4 还在使用 model:shared
  await store.deleteHistory('proj-2');
  await store.deleteHistory('proj-3');
  assert.equal(storage.blobs.has('layer-uniq:3'), false);
  assert.equal(storage.blobs.has('model:shared'), true);

  // 再删掉 proj-4 后，model:shared 不再被任何历史使用，应当自动回收
  await store.deleteHistory('proj-4');
  assert.equal(storage.blobs.has('model:shared'), false);

  // 测试旧版 single-meta ('current') 自动无缝迁移为多历史首条
  const legacyStorage = createMemoryStorage();
  await legacyStorage.putMeta('current', {
    savedAt: '19:10',
    model: { name: 'LegacyModel', blobKey: 'model:legacy', parts: [], auxBlobs: [] },
    references: [],
    layers: [],
    pendingSources: {},
  });
  await legacyStorage.putBlob('model:legacy', new Blob(['legacy-glb']));
  const migratedStore = createProjectStore({ storage: legacyStorage });
  const migratedList = await migratedStore.listHistory();
  assert.equal(migratedList.items.length, 1);
  assert.equal(migratedList.items[0].title, 'LegacyModel');
  const migratedLoaded = await migratedStore.loadSnapshot();
  assert.equal(migratedLoaded.meta.model.name, 'LegacyModel');
  assert.equal(migratedLoaded.blobs.has('model:legacy'), true);
});
