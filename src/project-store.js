/**
 * 工作台本地持久化存储（IndexedDB）：
 * 负责将模型、拼装部件、参考图、4K 图层画布与待投射进度以二进制 Blob 形式增量暂存，
 * 支持保存最近多条历史项目与版本快照（默认最多 10 条），并通过全局引用计数回收孤儿缓存。
 */

const LEGACY_META_KEY = 'current';
const HISTORY_INDEX_KEY = 'history:index';
const HISTORY_ACTIVE_KEY = 'history:active';
const entryMetaKey = id => `entry:${id}`;

const createId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `p-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

function formatSavedTime(date = new Date()) {
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${m}-${d} ${hh}:${mm}`;
}

/**
 * 从项目元数据中提取当前仍然被引用的全部二进制 Blob 键集合，用于恢复加载与全局孤儿回收。
 * @param {object|null|undefined} meta 项目元数据快照
 * @returns {Set<string>} 被引用的 blobKey 集合
 */
export function extractReferencedBlobKeys(meta) {
  const keys = new Set();
  if (!meta || typeof meta !== 'object') return keys;

  if (meta.thumbBlobKey) keys.add(meta.thumbBlobKey);
  if (meta.model?.blobKey) keys.add(meta.model.blobKey);
  for (const part of meta.model?.parts || []) {
    if (part?.blobKey) keys.add(part.blobKey);
  }
  for (const aux of meta.model?.auxBlobs || []) {
    if (aux?.aoBlobKey) keys.add(aux.aoBlobKey);
    if (aux?.ormBaseBlobKey) keys.add(aux.ormBaseBlobKey);
  }
  for (const ref of meta.references || []) {
    if (ref?.blobKey) keys.add(ref.blobKey);
  }
  for (const layer of meta.layers || []) {
    if (layer?.sourceBlobKey) keys.add(layer.sourceBlobKey);
    for (const entry of layer?.entries || []) {
      if (entry?.blobKey) keys.add(entry.blobKey);
    }
    for (const entry of layer?.maskEntries || []) {
      if (entry?.blobKey) keys.add(entry.blobKey);
    }
  }
  if (meta.pendingSources && typeof meta.pendingSources === 'object') {
    for (const pending of Object.values(meta.pendingSources)) {
      if (pending?.blobKey) keys.add(pending.blobKey);
    }
  }
  return keys;
}

function summarizeEntry(meta) {
  return {
    id: meta.id,
    title: meta.title || meta.model?.name || '未命名草稿',
    kind: meta.kind || 'auto',
    savedAt: meta.savedAt || formatSavedTime(),
    updatedAt: Number(meta.updatedAt) || Date.now(),
    modelName: meta.model?.name || null,
    modelFileName: meta.model?.fileName || null,
    partCount: meta.model?.parts?.length || 0,
    layerCount: meta.layers?.length || 0,
    referenceCount: meta.references?.length || 0,
    prompt: String(meta.ui?.prompt || '').slice(0, 80),
    thumbBlobKey: meta.thumbBlobKey || null,
    dirty: !!meta.dirty,
  };
}

/**
 * 将画布编码为 PNG Blob，用于脱离 DOM 内存持久化保存。
 * @param {HTMLCanvasElement} canvas
 * @returns {Promise<Blob>}
 */
export function canvasToPngBlob(canvas) {
  return new Promise((resolve, reject) => {
    if (!canvas || typeof canvas.toBlob !== 'function') {
      reject(new Error('无法读取无效画布内容。'));
      return;
    }
    canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error('画布 PNG 编码失败。'));
    }, 'image/png');
  });
}

/**
 * 将 Base64 DataURL 转为二进制 Blob，避免把兆字节 Base64 字符串直接塞进元数据对象。
 * @param {string} dataUrl
 * @returns {Blob|null}
 */
export function dataUrlToBlob(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) return null;
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return null;
  const header = dataUrl.slice(5, comma);
  const body = dataUrl.slice(comma + 1);
  const mime = header.split(';')[0] || 'application/octet-stream';
  const isBase64 = /;base64$/i.test(header);
  if (!isBase64) {
    return new Blob([decodeURIComponent(body)], { type: mime });
  }
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

/**
 * 将二进制 Blob 还原为 DataURL，供参考图缩略图与待投射贴图复用。
 * @param {Blob} blob
 * @returns {Promise<string>}
 */
export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    if (!blob) {
      reject(new Error('无效的二进制图片数据。'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取缓存图片失败。'));
    reader.readAsDataURL(blob);
  });
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB 请求失败。'));
  });
}

function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB 事务失败。'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB 事务已中止。'));
  });
}

/**
 * 创建底层 IndexedDB 键值存储适配器（包含 meta 与 blobs 两个仓库）。
 * @param {string} [dbName]
 */
export function createIndexedDBStorage(dbName = 'yingwen-workbench-db') {
  let dbPromise = null;

  const openDB = () => {
    if (dbPromise) return dbPromise;
    if (typeof indexedDB === 'undefined') {
      return Promise.reject(new Error('当前环境不支持 IndexedDB。'));
    }
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
        if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs');
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => { db.close(); dbPromise = null; };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        reject(req.error || new Error('无法打开本地草稿数据库。'));
      };
    });
    return dbPromise;
  };

  const withStore = async (storeName, mode, fn) => {
    const db = await openDB();
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const result = await fn(store);
    if (mode !== 'readonly') await transactionDone(tx);
    return result;
  };

  return {
    getMeta(key) {
      return withStore('meta', 'readonly', store => requestToPromise(store.get(key)));
    },
    putMeta(key, value) {
      return withStore('meta', 'readwrite', store => requestToPromise(store.put(value, key)));
    },
    deleteMeta(key) {
      return withStore('meta', 'readwrite', store => requestToPromise(store.delete(key)));
    },
    getBlob(key) {
      return withStore('blobs', 'readonly', store => requestToPromise(store.get(key)));
    },
    putBlob(key, blob) {
      return withStore('blobs', 'readwrite', store => requestToPromise(store.put(blob, key)));
    },
    deleteBlob(key) {
      return withStore('blobs', 'readwrite', store => requestToPromise(store.delete(key)));
    },
    listBlobKeys() {
      return withStore('blobs', 'readonly', store => requestToPromise(store.getAllKeys()));
    },
    async clearAll() {
      const db = await openDB();
      const tx = db.transaction(['meta', 'blobs'], 'readwrite');
      tx.objectStore('meta').clear();
      tx.objectStore('blobs').clear();
      await transactionDone(tx);
    },
  };
}

/**
 * 创建带增量去重、多历史存档（默认最近 10 条）、合并防重入队列与全局孤儿回收的项目管理器。
 * @param {object} [options]
 * @param {object} [options.storage] 可选自定义存储适配器（单测可注入内存 mock）
 * @param {number} [options.maxHistory=10] 最大保留的历史存档/快照数量
 * @param {(status: { state: 'saving'|'saved'|'deleted'|'cleared'|'error', id?: string, savedAt?: string|null, count?: number, error?: string }) => void} [options.onStatusChange]
 */
export function createProjectStore({ storage = null, maxHistory = 10, onStatusChange = () => {} } = {}) {
  let cachedStorage = storage;
  const getStorage = () => {
    if (!cachedStorage) cachedStorage = createIndexedDBStorage();
    return cachedStorage;
  };

  const limit = Math.max(1, Number(maxHistory) || 10);
  // 已确定在仓库里的二进制键；同一模型/参考图/图层帧在多版本之间直接共享且不重复写入
  const writtenKeys = new Set();
  let runningPromise = null;
  let queuedPayload = null;
  let queuedResolvers = [];

  async function migrateLegacyIfNeeded(store) {
    const existingIndex = await store.getMeta(HISTORY_INDEX_KEY);
    if (Array.isArray(existingIndex) && existingIndex.length > 0) return existingIndex;

    const legacy = await store.getMeta(LEGACY_META_KEY);
    if (!legacy || typeof legacy !== 'object') {
      return Array.isArray(existingIndex) ? existingIndex : [];
    }

    const id = legacy.id || `legacy-${Date.now()}`;
    const migrated = {
      ...legacy,
      id,
      title: legacy.title || legacy.model?.name || (legacy.references?.length ? `参考图项目 · ${legacy.references.length} 张` : '历史草稿'),
      kind: legacy.kind || 'auto',
      savedAt: legacy.savedAt || formatSavedTime(),
      updatedAt: Number(legacy.updatedAt) || Date.now(),
    };
    const index = [summarizeEntry(migrated)];
    await store.putMeta(entryMetaKey(id), migrated);
    await store.putMeta(HISTORY_INDEX_KEY, index);
    await store.putMeta(HISTORY_ACTIVE_KEY, id);
    await store.deleteMeta(LEGACY_META_KEY);
    return index;
  }

  /**
   * 遍历全部现存历史条目的引用并集，仅清理没有任何历史记录使用的孤儿 Blob。
   */
  async function gcOrphanBlobs(store, indexList) {
    const globalReferenced = new Set();
    for (const item of indexList || []) {
      if (item?.thumbBlobKey) globalReferenced.add(item.thumbBlobKey);
      const entryMeta = await store.getMeta(entryMetaKey(item.id));
      for (const k of extractReferencedBlobKeys(entryMeta)) {
        globalReferenced.add(k);
      }
    }
    const allKeys = await store.listBlobKeys();
    for (const existingKey of allKeys || []) {
      if (!globalReferenced.has(existingKey)) {
        await store.deleteBlob(existingKey);
        writtenKeys.delete(existingKey);
      }
    }
    return globalReferenced;
  }

  async function writeOnce({ id: rawId, title, kind = 'auto', makeActive = true, meta, blobProviders = new Map() }) {
    const store = getStorage();
    onStatusChange({ state: 'saving' });

    const index = await migrateLegacyIfNeeded(store);
    const prevActiveId = await store.getMeta(HISTORY_ACTIVE_KEY);
    const id = rawId || prevActiveId || createId();

    const now = Date.now();
    const entryMeta = {
      ...meta,
      id,
      title: title || meta.title || meta.model?.name || (meta.references?.length ? `参考图项目 · ${meta.references.length} 张` : '未命名草稿'),
      kind,
      savedAt: meta.savedAt || formatSavedTime(new Date(now)),
      updatedAt: Number(meta.updatedAt) || now,
    };

    const referenced = extractReferencedBlobKeys(entryMeta);
    // 仅写入新增或尚不在 writtenKeys 里的 Blob
    for (const key of referenced) {
      if (writtenKeys.has(key)) continue;
      const provider = blobProviders.get(key);
      if (!provider) continue;
      const blob = typeof provider === 'function' ? await provider() : provider;
      if (blob) {
        await store.putBlob(key, blob);
        writtenKeys.add(key);
      }
    }

    await store.putMeta(entryMetaKey(id), entryMeta);

    const summary = summarizeEntry(entryMeta);
    const filtered = index.filter(item => item.id !== id);
    filtered.unshift(summary);
    filtered.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

    const nextActiveId = (makeActive || !prevActiveId) ? id : prevActiveId;
    // 若超出上限，优先淘汰最旧的非当前活跃记录，确保当前正在编辑的草稿永远安全
    while (filtered.length > limit) {
      let evictIdx = filtered.length - 1;
      if (filtered[evictIdx]?.id === nextActiveId && filtered.length > 1) {
        evictIdx = filtered.length - 2;
      }
      const [evicted] = filtered.splice(evictIdx, 1);
      if (evicted?.id) {
        await store.deleteMeta(entryMetaKey(evicted.id));
      }
    }

    await store.putMeta(HISTORY_INDEX_KEY, filtered);
    if (nextActiveId) await store.putMeta(HISTORY_ACTIVE_KEY, nextActiveId);

    await gcOrphanBlobs(store, filtered);

    onStatusChange({ state: 'saved', id, savedAt: entryMeta.savedAt, count: filtered.length });
    return { id, savedAt: entryMeta.savedAt, count: filtered.length, blobCount: referenced.size };
  }

  async function drainQueue() {
    while (queuedPayload) {
      const payload = queuedPayload;
      const resolvers = queuedResolvers;
      queuedPayload = null;
      queuedResolvers = [];
      try {
        const result = await writeOnce(payload);
        resolvers.forEach(r => r.resolve(result));
      } catch (error) {
        onStatusChange({ state: 'error', error: error?.message || '暂存失败' });
        resolvers.forEach(r => r.reject(error));
      }
    }
    runningPromise = null;
  }

  async function waitPendingWrites() {
    if (runningPromise) {
      try { await runningPromise; } catch { /* 忽略并发写入中的旧异常 */ }
    }
  }

  return {
    /**
     * 增量保存项目快照；按 id 写入 history 条目，并发高频自动保存合并为最新一次。
     * @param {{ id?: string, title?: string, kind?: 'auto'|'snapshot', makeActive?: boolean, meta: object, blobProviders?: Map<string, Blob|(() => Promise<Blob|null>)> }} payload
     */
    saveSnapshot(payload) {
      // 独立手动快照不与防抖自动保存互相等效覆盖：如果已排队不同 id 的写入，等待其结束后再写入
      if (runningPromise && queuedPayload && queuedPayload.id && payload?.id && queuedPayload.id !== payload.id) {
        return runningPromise.catch(() => {}).then(() => this.saveSnapshot(payload));
      }
      return new Promise((resolve, reject) => {
        queuedPayload = payload;
        queuedResolvers.push({ resolve, reject });
        if (!runningPromise) {
          runningPromise = drainQueue();
        }
      });
    },

    /**
     * 列出全部已保存的历史项目与版本快照（含缩略图 Blob），按时间倒序排列。
     * @returns {Promise<{ activeId: string|null, maxHistory: number, items: Array<object> }>}
     */
    async listHistory() {
      const store = getStorage();
      const index = await migrateLegacyIfNeeded(store);
      const activeId = (await store.getMeta(HISTORY_ACTIVE_KEY)) || index[0]?.id || null;
      const items = await Promise.all(index.map(async item => {
        const thumbBlob = item.thumbBlobKey ? await store.getBlob(item.thumbBlobKey) : null;
        return { ...item, thumbBlob: thumbBlob || null };
      }));
      return { activeId, maxHistory: limit, items };
    },

    /**
     * 读取指定历史存档（默认加载当前激活项目或最新一条）并预热去重集合。
     * @param {string|null} [targetId=null]
     * @returns {Promise<{ id: string, meta: object, blobs: Map<string, Blob> } | null>}
     */
    async loadSnapshot(targetId = null) {
      const store = getStorage();
      const index = await migrateLegacyIfNeeded(store);
      if (!index.length) return null;

      const resolvedId = targetId || (await store.getMeta(HISTORY_ACTIVE_KEY)) || index[0]?.id;
      let meta = resolvedId ? await store.getMeta(entryMetaKey(resolvedId)) : null;
      let finalId = resolvedId;
      if (!meta && !targetId && index[0]?.id) {
        finalId = index[0].id;
        meta = await store.getMeta(entryMetaKey(finalId));
      }
      if (!meta || typeof meta !== 'object') return null;

      if (targetId) {
        await store.putMeta(HISTORY_ACTIVE_KEY, finalId);
      }

      const referenced = extractReferencedBlobKeys(meta);
      const blobs = new Map();
      await Promise.all([...referenced].map(async key => {
        const blob = await store.getBlob(key);
        if (blob) {
          blobs.set(key, blob);
          writtenKeys.add(key);
        }
      }));
      return { id: finalId, meta, blobs };
    },

    /**
     * 重命名指定历史存档条目的标题。
     * @param {string} id
     * @param {string} newTitle
     */
    async renameHistory(id, newTitle) {
      await waitPendingWrites();
      const title = String(newTitle || '').trim();
      if (!title) throw new Error('存档名称不能为空。');
      const store = getStorage();
      const index = await migrateLegacyIfNeeded(store);
      const nextIndex = index.map(item => (item.id === id ? { ...item, title } : item));
      const entry = await store.getMeta(entryMetaKey(id));
      if (!entry) throw new Error('找不到该历史存档。');
      await store.putMeta(entryMetaKey(id), { ...entry, title });
      await store.putMeta(HISTORY_INDEX_KEY, nextIndex);
      return nextIndex.find(item => item.id === id);
    },

    /**
     * 删除指定历史存档条目并执行全局孤儿 Blob 垃圾回收（保留其他存档共享的资源）。
     * @param {string} id
     */
    async deleteHistory(id) {
      await waitPendingWrites();
      const store = getStorage();
      const index = await migrateLegacyIfNeeded(store);
      const nextIndex = index.filter(item => item.id !== id);
      await store.deleteMeta(entryMetaKey(id));
      await store.putMeta(HISTORY_INDEX_KEY, nextIndex);

      let activeId = await store.getMeta(HISTORY_ACTIVE_KEY);
      if (activeId === id) {
        activeId = nextIndex[0]?.id || null;
        if (activeId) await store.putMeta(HISTORY_ACTIVE_KEY, activeId);
        else await store.deleteMeta(HISTORY_ACTIVE_KEY);
      }

      await gcOrphanBlobs(store, nextIndex);
      onStatusChange({ state: nextIndex.length ? 'deleted' : 'cleared', id, count: nextIndex.length });
      return { activeId, count: nextIndex.length };
    },

    /**
     * 清空全部本地暂存历史与二进制缓存。
     */
    async clearSnapshot() {
      queuedPayload = null;
      const pending = queuedResolvers.splice(0);
      pending.forEach(r => r.resolve(null));
      await waitPendingWrites();
      const store = getStorage();
      await store.clearAll();
      writtenKeys.clear();
      onStatusChange({ state: 'cleared', count: 0 });
    },
  };
}
