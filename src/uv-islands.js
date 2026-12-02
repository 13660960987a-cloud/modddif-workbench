/**
 * 2D UV 岛解析与蒙版像素计算模块（纯函数、无 DOM 依赖）：
 * 按材质组统计共享 UV 顶点的连通三角形作为独立 UV 岛并执行 2px 安全扩张，
 * 供 2D UV 分屏编辑器进行单岛精准擦除/恢复及 2D 画笔柔和涂刷。
 */

/**
 * 基于网格 UV 拓扑（仅按 UV 坐标连通，绝不按 3D 顶点合并）构建 UV 岛索引图。
 * @param {object} geometry Three.js BufferGeometry 或同构几何数据
 * @param {number} [materialIndex=0] 目标材质索引
 * @param {number} [size=1024] 光栅化蒙版尺寸
 * @returns {{ size: number, map: Int32Array, islands: Array<{ id: number, pixelCount: number, triCount: number, bbox: [number, number, number, number], cx: number, cy: number }> }}
 */
export function buildUvIslandMap(geometry, materialIndex = 0, size = 1024) {
  const S = Math.max(8, Math.round(Number(size) || 1024));
  const map = new Int32Array(S * S);
  map.fill(-1);

  const uvAttr = geometry?.attributes?.uv;
  if (!uvAttr || !uvAttr.count) {
    return { size: S, map, islands: [] };
  }

  const indexAttr = geometry.index || null;
  const vertCount = indexAttr ? indexAttr.count : uvAttr.count;
  const groups = Array.isArray(geometry.groups) && geometry.groups.length
    ? geometry.groups.filter(g => g.materialIndex === materialIndex)
    : [{ start: 0, count: vertCount }];

  const triStarts = [];
  for (const gr of groups) {
    const start = Math.max(0, gr.start | 0);
    const end = Math.min(vertCount, start + (gr.count | 0));
    for (let t = start; t + 2 < end; t += 3) {
      triStarts.push(t);
    }
  }

  const triCount = triStarts.length;
  if (!triCount) {
    return { size: S, map, islands: [] };
  }

  // 路径压缩并查集：仅以量化 UV 坐标共享作为连通条件，保证不同零件 UV 岛严格分离
  const parent = new Int32Array(triCount);
  for (let i = 0; i < triCount; i++) parent[i] = i;

  const find = x => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const uvVertOwner = new Map();
  const triUV = new Float32Array(triCount * 6);

  for (let ti = 0; ti < triCount; ti++) {
    const t = triStarts[ti];
    for (let k = 0; k < 3; k++) {
      const vIdx = indexAttr ? indexAttr.getX(t + k) : (t + k);
      const u = uvAttr.getX(vIdx);
      const v = uvAttr.getY(vIdx);
      triUV[ti * 6 + k * 2] = u;
      triUV[ti * 6 + k * 2 + 1] = v;
      const key = `${Math.round(u * 10000)}:${Math.round(v * 10000)}`;
      const owner = uvVertOwner.get(key);
      if (owner === undefined) {
        uvVertOwner.set(key, ti);
      } else {
        union(owner, ti);
      }
    }
  }

  // 第一遍：按 canonical UV 空间 (px = u * S, py = (1 - v) * S) 光栅化各三角形并写入原始岛 ID
  const rootTriCount = new Map();
  for (let ti = 0; ti < triCount; ti++) {
    const root = find(ti);
    rootTriCount.set(root, (rootTriCount.get(root) || 0) + 1);

    const base = ti * 6;
    const x0 = triUV[base] * S;
    const y0 = (1 - triUV[base + 1]) * S;
    const x1 = triUV[base + 2] * S;
    const y1 = (1 - triUV[base + 3]) * S;
    const x2 = triUV[base + 4] * S;
    const y2 = (1 - triUV[base + 5]) * S;

    const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    const maxX = Math.min(S - 1, Math.ceil(Math.max(x0, x1, x2)));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    const maxY = Math.min(S - 1, Math.ceil(Math.max(y0, y1, y2)));
    if (maxX < minX || maxY < minY) continue;

    const area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
    if (Math.abs(area) < 1e-6) {
      // 极细退化三角形在质心处保底落点，避免丢岛
      const cx = Math.max(0, Math.min(S - 1, Math.floor((x0 + x1 + x2) / 3)));
      const cy = Math.max(0, Math.min(S - 1, Math.floor((y0 + y1 + y2) / 3)));
      if (map[cy * S + cx] < 0) map[cy * S + cx] = root;
      continue;
    }

    const sign = area > 0 ? 1 : -1;
    let filled = 0;
    for (let y = minY; y <= maxY; y++) {
      const py = y + 0.5;
      const row = y * S;
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        const w0 = ((x1 - x0) * (py - y0) - (y1 - y0) * (px - x0)) * sign;
        if (w0 < -1e-4) continue;
        const w1 = ((x2 - x1) * (py - y1) - (y2 - y1) * (px - x1)) * sign;
        if (w1 < -1e-4) continue;
        const w2 = ((x0 - x2) * (py - y2) - (y0 - y2) * (px - x2)) * sign;
        if (w2 < -1e-4) continue;
        map[row + x] = root;
        filled += 1;
      }
    }
    if (!filled) {
      const cx = Math.max(0, Math.min(S - 1, Math.floor((x0 + x1 + x2) / 3)));
      const cy = Math.max(0, Math.min(S - 1, Math.floor((y0 + y1 + y2) / 3)));
      if (map[cy * S + cx] < 0) map[cy * S + cx] = root;
    }
  }

  // 统计各原始岛的像素与边界并按 pixelCount 降序重新编号为 0..K-1
  const statsMap = new Map();
  for (let y = 0; y < S; y++) {
    const row = y * S;
    for (let x = 0; x < S; x++) {
      const rawId = map[row + x];
      if (rawId < 0) continue;
      let st = statsMap.get(rawId);
      if (!st) {
        st = { rawId, pixelCount: 0, minX: x, minY: y, maxX: x, maxY: y, sumX: 0, sumY: 0 };
        statsMap.set(rawId, st);
      }
      st.pixelCount += 1;
      if (x < st.minX) st.minX = x;
      if (x > st.maxX) st.maxX = x;
      if (y < st.minY) st.minY = y;
      if (y > st.maxY) st.maxY = y;
      st.sumX += x;
      st.sumY += y;
    }
  }

  const ordered = [...statsMap.values()].sort((a, b) => b.pixelCount - a.pixelCount || a.rawId - b.rawId);
  const remap = new Map();
  const islands = ordered.map((st, idx) => {
    remap.set(st.rawId, idx);
    return {
      id: idx,
      pixelCount: st.pixelCount,
      triCount: rootTriCount.get(st.rawId) || 1,
      bbox: [st.minX, st.minY, st.maxX, st.maxY],
      cx: Math.round(st.sumX / st.pixelCount),
      cy: Math.round(st.sumY / st.pixelCount),
    };
  });

  for (let i = 0; i < map.length; i++) {
    if (map[i] >= 0) map[i] = remap.get(map[i]) ?? -1;
  }

  // 对空白 UV 缝隙执行 2 轮 4 邻域背景扩张，绝不覆盖其他有效岛
  if (islands.length > 0) {
    let cur = map;
    let next = new Int32Array(cur);
    for (let pass = 0; pass < 2; pass++) {
      for (let y = 0; y < S; y++) {
        const row = y * S;
        for (let x = 0; x < S; x++) {
          const idx = row + x;
          if (cur[idx] >= 0) continue;
          let fill = -1;
          if (x > 0 && cur[idx - 1] >= 0) fill = cur[idx - 1];
          else if (x + 1 < S && cur[idx + 1] >= 0) fill = cur[idx + 1];
          else if (y > 0 && cur[idx - S] >= 0) fill = cur[idx - S];
          else if (y + 1 < S && cur[idx + S] >= 0) fill = cur[idx + S];
          if (fill >= 0) next[idx] = fill;
        }
      }
      if (pass === 0) {
        cur.set(next);
      } else {
        map.set(next);
      }
    }
  }

  return { size: S, map, islands };
}

/**
 * 仅对指定 UV 岛内的蒙版像素执行整体擦除（alpha=0）或恢复（alpha=255）。
 * @param {Uint8ClampedArray|Uint8Array} maskRgba 目标蒙版 RGBA 数组
 * @param {Int32Array} islandMap 与蒙版等尺寸的 UV 岛索引图
 * @param {number} islandId 目标 UV 岛编号
 * @param {'erase'|'paint'} [mode='erase'] 擦除抹平或恢复立体
 * @returns {number} 实际变更的像素数量
 */
export function applyUvIslandMask(maskRgba, islandMap, islandId, mode = 'erase') {
  if (!maskRgba || !islandMap || islandId == null || islandId < 0) return 0;
  const targetA = mode === 'erase' ? 0 : 255;
  const len = Math.min(islandMap.length, Math.floor(maskRgba.length / 4));
  let changed = 0;
  for (let i = 0; i < len; i++) {
    if (islandMap[i] !== islandId) continue;
    const q = i * 4;
    const prevA = maskRgba[q + 3];
    maskRgba[q] = 255;
    maskRgba[q + 1] = 255;
    maskRgba[q + 2] = 255;
    if (prevA !== targetA) {
      maskRgba[q + 3] = targetA;
      changed += 1;
    }
  }
  return changed;
}

/**
 * 在 2D UV 蒙版中沿控制点路径均匀插值绘制柔边笔触。
 * 通过单笔取最大覆盖强度（max falloff）避免同一路径反复叠加造成边缘结块生硬。
 * @param {Uint8ClampedArray|Uint8Array} maskRgba 蒙版 RGBA 数组
 * @param {number} size 画布边长（像素）
 * @param {Array<{ x: number, y: number }>} points 笔画点列表（canonical 像素坐标 0..size）
 * @param {object} [options]
 * @param {number} [options.radius=24] 笔刷半径（像素）
 * @param {number} [options.hardness=0.35] 笔刷硬度（0~1）
 * @param {number} [options.flow=0.85] 笔刷力度/不透明度（0~1）
 * @param {'erase'|'paint'} [options.mode='erase'] 擦除或恢复模式
 * @returns {number} 实际发生变化的像素数量
 */
export function drawUvBrushMaskStroke(
  maskRgba,
  size,
  points,
  { radius = 24, hardness = 0.35, flow = 0.85, mode = 'erase' } = {}
) {
  const S = Math.max(1, Math.round(Number(size) || 1));
  if (!maskRgba || !Array.isArray(points) || !points.length) return 0;

  const r = Math.max(1, Number(radius) || 1);
  const h = Math.max(0, Math.min(0.98, Number(hardness) || 0));
  const fl = Math.max(0.02, Math.min(1, Number(flow) || 0.85));
  const step = Math.max(1, r / 4);

  // 先求出整笔轨迹沿线的外接框，局部缓冲记录最大覆盖权重，兼顾 O(笔画面积) 性能与顺滑边缘
  const stamps = [];
  let minX = S;
  let minY = S;
  let maxX = -1;
  let maxY = -1;

  const pushStamp = (x, y) => {
    stamps.push([x, y]);
    const x0 = Math.max(0, Math.floor(x - r));
    const y0 = Math.max(0, Math.floor(y - r));
    const x1 = Math.min(S - 1, Math.ceil(x + r));
    const y1 = Math.min(S - 1, Math.ceil(y + r));
    if (x0 < minX) minX = x0;
    if (y0 < minY) minY = y0;
    if (x1 > maxX) maxX = x1;
    if (y1 > maxY) maxY = y1;
  };

  pushStamp(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.max(1, Math.ceil(dist / step));
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      pushStamp(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
    }
  }

  if (maxX < minX || maxY < minY) return 0;
  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  const coverage = new Float32Array(bw * bh);
  const rSq = r * r;

  for (let si = 0; si < stamps.length; si++) {
    const [sx, sy] = stamps[si];
    const x0 = Math.max(minX, Math.floor(sx - r));
    const y0 = Math.max(minY, Math.floor(sy - r));
    const x1 = Math.min(maxX, Math.ceil(sx + r));
    const y1 = Math.min(maxY, Math.ceil(sy + r));
    for (let y = y0; y <= y1; y++) {
      const dy = y - sy;
      const dySq = dy * dy;
      const cRow = (y - minY) * bw;
      for (let x = x0; x <= x1; x++) {
        const dx = x - sx;
        const dSq = dx * dx + dySq;
        if (dSq > rSq) continue;
        const normD = Math.sqrt(dSq) / r;
        let falloff = 1;
        if (normD > h) {
          const u = (normD - h) / (1 - h);
          falloff = 0.5 * (1 + Math.cos(Math.PI * u));
        }
        const ci = cRow + (x - minX);
        if (falloff > coverage[ci]) coverage[ci] = falloff;
      }
    }
  }

  let touched = 0;
  for (let y = minY; y <= maxY; y++) {
    const row = y * S;
    const cRow = (y - minY) * bw;
    for (let x = minX; x <= maxX; x++) {
      const f = coverage[cRow + (x - minX)];
      if (f <= 0) continue;
      const sa = Math.min(1, f * fl);
      const q = (row + x) * 4;
      const prevA = maskRgba[q + 3];
      const nextA = mode === 'erase'
        ? Math.round(prevA * (1 - sa))
        : Math.round(prevA + sa * (255 - prevA));
      maskRgba[q] = 255;
      maskRgba[q + 1] = 255;
      maskRgba[q + 2] = 255;
      if (nextA !== prevA) {
        maskRgba[q + 3] = nextA;
        touched += 1;
      }
    }
  }
  return touched;
}
