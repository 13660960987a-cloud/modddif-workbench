// 去除图片模型从灰色视角截图复制的背景，避免投射时把底色带到模型边缘。
//
// 背景定义：与图像边缘连通且颜色接近边缘中位色的像素；
// 来自视角截图的模型轮廓（向内收缩）会被保护，防止模型内部的灰色/银色表面被误抠。

const loadImage = url => new Promise((resolve, reject) => {
  const image = new Image();
  image.onload = () => resolve(image);
  image.onerror = () => reject(new Error('无法读取图片，抠图失败。'));
  image.src = url;
});

/** 超过单帧时间片（14ms）时主动让出主线程，避免 4K 像素计算冻结界面与取消按钮。 */
function createYielder(budgetMs = 14) {
  let last = performance.now();
  return async () => {
    if (performance.now() - last >= budgetMs) {
      await new Promise(resolve => setTimeout(resolve, 0));
      last = performance.now();
    }
  };
}

function pixelsOf(image, width, height) {
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error(`浏览器无法创建 ${width}×${height} 画布（内存不足），抠图失败。`);
  ctx.drawImage(image, 0, 0, width, height);
  return { canvas, ctx, data: ctx.getImageData(0, 0, width, height) };
}

/** 释放临时画布占用的像素缓冲区，防止连续处理 4K 贴图时显存/内存累积。 */
function releaseCanvas(canvas) {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

/** 计算外圈像素的 RGB 中位色，抵抗主体贴边时的偏色。 */
function borderColor(d, w, h, ring) {
  const r = [], g = [], b = [];
  const take = i => { r.push(d[i]); g.push(d[i + 1]); b.push(d[i + 2]); };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (x >= ring && x < w - ring && y >= ring && y < h - ring) { x = w - ring - 1; continue; }
    if ((x + y) % 3 === 0) take((y * w + x) * 4);
  }
  const mid = a => a.sort((p, q) => p - q)[a.length >> 1];
  return [mid(r), mid(g), mid(b)];
}

/**
 * 检测图片外圈是否本身已具备透明通道（如直接生成的真透明底 PNG）。
 * @param {Uint8ClampedArray|Uint8Array} d RGBA 像素数组
 * @param {number} w 图像宽度
 * @param {number} h 图像高度
 * @returns {boolean}
 */
export function detectNativeTransparency(d, w, h) {
  const ring = Math.max(2, Math.min(Math.floor(Math.min(w, h) / 3) || 1, Math.max(4, Math.round(w / 256))));
  let total = 0, transparent = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x >= ring && x < w - ring && y >= ring && y < h - ring) {
        x = w - ring - 1;
        continue;
      }
      if ((x + y) % 2 === 0) {
        total++;
        if (d[(y * w + x) * 4 + 3] < 128) transparent++;
      }
    }
  }
  return total > 0 && transparent / total >= 0.6;
}

/** 可分离方形腐蚀（最小值滤波），用于向内收缩受保护的模型轮廓。 */
async function erode(mask, w, h, radius, maybeYield) {
  if (radius <= 0) return mask;
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let run = 0;
    const row = y * w;
    for (let x = 0; x < w; x++) { run = mask[row + x] ? run + 1 : 0; tmp[row + x] = run; }
    if ((y & 255) === 0) await maybeYield();
  }
  const horiz = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const right = Math.min(w - 1, x + radius);
      horiz[row + x] = x - radius >= 0 && tmp[row + right] >= right - (x - radius) + 1 ? 1 : 0;
    }
    if ((y & 255) === 0) await maybeYield();
  }
  for (let x = 0; x < w; x++) {
    let run = 0;
    for (let y = 0; y < h; y++) { run = horiz[y * w + x] ? run + 1 : 0; tmp[y * w + x] = run; }
    if ((x & 255) === 0) await maybeYield();
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      const bottom = Math.min(h - 1, y + radius);
      out[y * w + x] = y - radius >= 0 && tmp[bottom * w + x] >= bottom - (y - radius) + 1 ? 1 : 0;
    }
    if ((x & 255) === 0) await maybeYield();
  }
  return out;
}

/** 两次盒式模糊，将硬边保留遮罩柔化为平滑透明边缘。 */
async function feather(mask, w, h, radius, maybeYield) {
  let src = Float32Array.from(mask), dst = new Float32Array(w * h);
  const blur = async (from, to, horizontal) => {
    const n = horizontal ? w : h, lines = horizontal ? h : w, span = 2 * radius + 1;
    for (let l = 0; l < lines; l++) {
      const at = i => horizontal ? l * w + i : i * w + l;
      let sum = 0;
      for (let i = -radius; i <= radius; i++) sum += from[at(Math.min(n - 1, Math.max(0, i)))];
      for (let i = 0; i < n; i++) {
        to[at(i)] = sum / span;
        sum += from[at(Math.min(n - 1, i + radius + 1))] - from[at(Math.max(0, i - radius))];
      }
      if ((l & 127) === 0) await maybeYield();
    }
  };
  for (let pass = 0; pass < 2; pass++) {
    await blur(src, dst, true);
    await blur(dst, src, false);
  }
  return src;
}

/**
 * 双线性采样低频亮度图并按 Alpha 归一化，消除最近邻采样带来的块状格纹以及透明边缘的亮晕（halo）。
 * @param {Uint8ClampedArray} sd 模糊后的低分辨率 RGBA 数据
 * @param {number} size 低分辨率边长（正方形）
 * @param {number} fx 归一化横坐标 [0, size - 1]
 * @param {number} fy 归一化纵坐标 [0, size - 1]
 * @param {number} fallback 无有效像素覆盖时的回退亮度
 * @returns {number}
 */
export function sampleBilinearLuminance(sd, size, fx, fy, fallback) {
  const x0 = Math.max(0, Math.min(size - 1, Math.floor(fx)));
  const y0 = Math.max(0, Math.min(size - 1, Math.floor(fy)));
  const x1 = Math.min(size - 1, x0 + 1);
  const y1 = Math.min(size - 1, y0 + 1);
  const tx = Math.max(0, Math.min(1, fx - x0));
  const ty = Math.max(0, Math.min(1, fy - y0));

  const w00 = (1 - tx) * (1 - ty);
  const w10 = tx * (1 - ty);
  const w01 = (1 - tx) * ty;
  const w11 = tx * ty;

  const p00 = (y0 * size + x0) * 4;
  const p10 = (y0 * size + x1) * 4;
  const p01 = (y1 * size + x0) * 4;
  const p11 = (y1 * size + x1) * 4;

  // Canvas 2D blur 在预乘 Alpha 空间进行，将采样到的亮度除以对应 Alpha 即可还原真实前景色亮度
  const a = (sd[p00 + 3] * w00 + sd[p10 + 3] * w10 + sd[p01 + 3] * w01 + sd[p11 + 3] * w11) / 255;
  if (a < 0.05) return fallback;

  const r = sd[p00] * w00 + sd[p10] * w10 + sd[p01] * w01 + sd[p11] * w11;
  const g = sd[p00 + 1] * w00 + sd[p10 + 1] * w10 + sd[p01 + 1] * w01 + sd[p11 + 1] * w11;
  const b = sd[p00 + 2] * w00 + sd[p10 + 2] * w10 + sd[p01 + 2] * w01 + sd[p11 + 2] * w11;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / a;
  return lum > 1 ? lum : fallback;
}

/**
 * 自动识别原生透明 PNG 或抠除与边缘/孔洞连通的纯色背景，保留并柔化模型主体边缘。
 * 针对不透明灰底回图，若纯平背景色从孔洞/外缘渗入轮廓保护区，允许仅在极平坦无纹理区域穿透清除。
 * @param {string} imageUrl 待抠图图片 URL
 * @param {object} options
 * @param {string} [options.maskUrl] 视角截图轮廓 PNG（alpha > 0 为模型）
 * @param {number} [options.tolerance] 与背景色的单通道容差（0–255）
 * @param {number} [options.protect] 向内保护比例（相对图像宽度）
 * @returns {Promise<{url:string,width:number,height:number,removed:number,background:number[]|null,nativeAlpha:boolean}>}
 */
export async function matteImage(imageUrl, { maskUrl = null, tolerance = 22, protect = 0.012 } = {}) {
  const maybeYield = createYielder();
  const image = await loadImage(imageUrl);
  const w = image.naturalWidth, h = image.naturalHeight, n = w * h;
  const { canvas, ctx, data } = pixelsOf(image, w, h), d = data.data;
  try {
    // 分支 A：原生透明背景 PNG 直接无损保留自带 Alpha，避免 RGB(0,0,0) 被误当成背景或被保护区回填黑块
    if (detectNativeTransparency(d, w, h)) {
      let transparentCount = 0;
      for (let i = 0; i < n; i++) {
        const aIdx = i * 4 + 3;
        if (d[aIdx] <= 8) d[aIdx] = 0;
        if (d[aIdx] < 128) transparentCount++;
        if ((i & 262143) === 0) await maybeYield();
      }
      ctx.putImageData(data, 0, 0);
      const url = canvas.toDataURL('image/png');
      return { url, width: w, height: h, removed: transparentCount / n, background: null, nativeAlpha: true };
    }

    // 分支 B：不透明纯色/灰底图，使用受保护轮廓 + 孔洞纯平穿透 BFS 抠底
    const bg = borderColor(d, w, h, Math.max(4, Math.round(w / 256)));

    let core = null, inside = null;
    if (maskUrl) {
      const mask = await loadImage(maskUrl);
      const maskBuf = pixelsOf(mask, w, h);
      const md = maskBuf.data.data;
      inside = new Uint8Array(n);
      for (let i = 0; i < n; i++) inside[i] = md[i * 4 + 3] > 127 ? 1 : 0;
      releaseCanvas(maskBuf.canvas);
      core = await erode(inside, w, h, Math.max(2, Math.round(w * protect)), maybeYield);
    }

    const coreTol = Math.max(8, Math.round(tolerance * 0.55));
    const isFlatBackground = i => {
      const p = i * 4;
      const r = d[p], g = d[p + 1], b = d[p + 2];
      if (Math.abs(r - bg[0]) > coreTol || Math.abs(g - bg[1]) > coreTol || Math.abs(b - bg[2]) > coreTol) {
        return false;
      }
      const x = i % w, y = (i - x) / w;
      const diffAt = q => Math.max(Math.abs(d[q] - r), Math.abs(d[q + 1] - g), Math.abs(d[q + 2] - b));
      if (x > 0 && diffAt((i - 1) * 4) > 8) return false;
      if (x < w - 1 && diffAt((i + 1) * 4) > 8) return false;
      if (y > 0 && diffAt((i - w) * 4) > 8) return false;
      if (y < h - 1 && diffAt((i + w) * 4) > 8) return false;
      return true;
    };

    const isBackground = i => {
      const p = i * 4;
      if (core && core[i]) return isFlatBackground(i);
      return Math.abs(d[p] - bg[0]) <= tolerance && Math.abs(d[p + 1] - bg[1]) <= tolerance && Math.abs(d[p + 2] - bg[2]) <= tolerance;
    };
    const removed = new Uint8Array(n), queue = new Int32Array(n);
    let head = 0, tail = 0;
    const push = i => { if (!removed[i] && isBackground(i)) { removed[i] = 1; queue[tail++] = i; } };
    for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
    // 把手、眼洞等不接触外框的内部孔洞，从轮廓外区域补充种子点
    if (inside) for (let i = 0; i < n; i++) if (!inside[i]) push(i);
    let steps = 0;
    while (head < tail) {
      const i = queue[head++], x = i % w;
      if (x > 0) push(i - 1);
      if (x < w - 1) push(i + 1);
      if (i >= w) push(i - w);
      if (i < n - w) push(i + w);
      if ((++steps & 131071) === 0) await maybeYield();
    }

    const keep = new Uint8Array(n);
    let removedCount = 0;
    for (let i = 0; i < n; i++) { keep[i] = removed[i] ? 0 : 1; removedCount += removed[i]; }
    const alpha = await feather(keep, w, h, Math.max(1, Math.round(w / 1024)), maybeYield);
    for (let i = 0; i < n; i++) {
      // 羽化只柔化保留区域的边缘，绝不把已抠除的背景重新带回来
      const a = keep[i] ? alpha[i] : 0;
      d[i * 4 + 3] = Math.round(a * 255);
    }
    ctx.putImageData(data, 0, 0);
    const url = canvas.toDataURL('image/png');
    return { url, width: w, height: h, removed: removedCount / n, background: bg, nativeAlpha: false };
  } finally {
    releaseCanvas(canvas);
  }
}

function maskBounds(mask, size) {
  let minX = size, maxX = -1, minY = size, maxY = -1;
  for (let y = 0; y < size; y++) {
    const row = y * size;
    for (let x = 0; x < size; x++) {
      if (!mask[row + x]) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return {
    minX, maxX, minY, maxY,
    w: maxX >= minX ? maxX - minX + 1 : 0,
    h: maxY >= minY ? maxY - minY + 1 : 0,
    cx: (minX + maxX) * 0.5,
    cy: (minY + maxY) * 0.5,
  };
}

/**
 * 计算将任意宽高比图像等比居中（contain）放入 targetSize × targetSize 正方形画布的绘制矩形，
 * 避免对非 1:1 回图直接拉伸采样或叠图造成的脸部压扁畸变。
 * @param {number} srcW 源图宽度
 * @param {number} srcH 源图高度
 * @param {number} targetSize 目标正方形边长
 * @returns {{dx:number,dy:number,dw:number,dh:number}}
 */
export function computeContainSquareRect(srcW, srcH, targetSize) {
  const sw = Math.max(1, Number(srcW) || 1);
  const sh = Math.max(1, Number(srcH) || 1);
  const ts = Math.max(1, Number(targetSize) || 1);
  const scale = Math.min(ts / sw, ts / sh);
  const dw = sw * scale;
  const dh = sh * scale;
  return {
    dx: (ts - dw) * 0.5,
    dy: (ts - dh) * 0.5,
    dw,
    dh,
  };
}

/**
 * 基于轮廓 IoU（含外缘及眼洞等内部孔洞）估计生成图相对 3D 锁定视角掩膜的最优缩放、平移与小角度旋转纠偏。
 * 支持跨投影缩放（如满屏正交透明 PNG 自动缩放到工作台透视视口比例，范围 0.35–2.50）以及 ±8° 歪斜纠偏。
 * @param {Uint8Array} srcMask 源图二值掩膜（长度 size*size）
 * @param {Uint8Array} dstMask 3D 视角二值掩膜（长度 size*size）
 * @param {number} size 采样正方形边长
 * @returns {{applied:boolean,sx:number,sy:number,tx:number,ty:number,rotDeg:number,beforeIoU:number,afterIoU:number,reason?:string}}
 */
export function estimateSilhouetteAlignment(srcMask, dstMask, size) {
  const skipped = { applied: false, sx: 1, sy: 1, tx: 0, ty: 0, rotDeg: 0, beforeIoU: 0, afterIoU: 0, reason: 'skipped' };
  const total = size * size;
  if (!total || srcMask?.length !== total || dstMask?.length !== total) return skipped;

  let edgeFg = 0;
  for (let x = 0; x < size; x++) {
    if (dstMask[x]) edgeFg++;
    if (dstMask[(size - 1) * size + x]) edgeFg++;
  }
  for (let y = 0; y < size; y++) {
    if (dstMask[y * size]) edgeFg++;
    if (dstMask[y * size + size - 1]) edgeFg++;
  }
  if (edgeFg / (4 * size) > 0.35) return skipped;

  let srcCount = 0, dstCount = 0;
  for (let i = 0; i < total; i++) {
    if (srcMask[i]) srcCount++;
    if (dstMask[i]) dstCount++;
  }
  const srcShare = srcCount / total, dstShare = dstCount / total;
  if (srcShare < 0.01 || dstShare < 0.01 || srcShare > 0.92 || dstShare > 0.92) return skipped;

  const scoreIoU = (sx, sy, tx, ty, rotDeg = 0) => {
    const invX = 1 / sx, invY = 1 / sy, half = size * 0.5;
    const txPx = tx * size, tyPx = ty * size;
    let inter = 0, union = 0;

    if (Math.abs(rotDeg) < 1e-4) {
      for (let y = 0; y < size; y++) {
        const syIdx = Math.round((y + 0.5 - half - tyPx) * invY + half - 0.5);
        const dRow = y * size;
        const sRow = (syIdx >= 0 && syIdx < size) ? syIdx * size : -1;
        for (let x = 0; x < size; x++) {
          const dVal = dstMask[dRow + x] ? 1 : 0;
          let sVal = 0;
          if (sRow >= 0) {
            const sxIdx = Math.round((x + 0.5 - half - txPx) * invX + half - 0.5);
            if (sxIdx >= 0 && sxIdx < size && srcMask[sRow + sxIdx]) sVal = 1;
          }
          if (dVal | sVal) {
            union++;
            if (dVal & sVal) inter++;
          }
        }
      }
      return union ? inter / union : 0;
    }

    // 逆变换顺序：先减去平移、逆旋转，再逆缩放到源画布坐标，与 Canvas transform (translate → rotate → scale) 严格一致
    const rad = (rotDeg * Math.PI) / 180;
    const cosA = Math.cos(rad);
    const sinA = Math.sin(rad);
    for (let y = 0; y < size; y++) {
      const dy = y + 0.5 - half - tyPx;
      const dRow = y * size;
      for (let x = 0; x < size; x++) {
        const dx = x + 0.5 - half - txPx;
        const rx = dx * cosA + dy * sinA;
        const ry = -dx * sinA + dy * cosA;
        const sxIdx = Math.round(rx * invX + half - 0.5);
        const syIdx = Math.round(ry * invY + half - 0.5);
        const dVal = dstMask[dRow + x] ? 1 : 0;
        const sVal = (sxIdx >= 0 && sxIdx < size && syIdx >= 0 && syIdx < size && srcMask[syIdx * size + sxIdx]) ? 1 : 0;
        if (dVal | sVal) {
          union++;
          if (dVal & sVal) inter++;
        }
      }
    }
    return union ? inter / union : 0;
  };

  const identityIoU = scoreIoU(1, 1, 0, 0, 0);
  const sb = maskBounds(srcMask, size), db = maskBounds(dstMask, size);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const MIN_S = 0.35, MAX_S = 2.50, MAX_T = 0.35, MAX_ROT = 8;
  const centerShift = (sx, sy) => [
    ((db.cx / size - 0.5) - (sb.cx / size - 0.5) * sx),
    ((db.cy / size - 0.5) - (sb.cy / size - 0.5) * sy),
  ];

  const candidates = [{ sx: 1, sy: 1, tx: 0, ty: 0 }];
  if (sb.w > 0 && sb.h > 0 && db.w > 0 && db.h > 0) {
    const isoScale = clamp(Math.sqrt((db.w / sb.w) * (db.h / sb.h)), MIN_S, MAX_S);
    const [txIso, tyIso] = centerShift(isoScale, isoScale);
    candidates.push({ sx: isoScale, sy: isoScale, tx: txIso, ty: tyIso });

    const sxBox = clamp(db.w / sb.w, MIN_S, MAX_S);
    const syBox = clamp(clamp(db.h / sb.h, sxBox * 0.92, sxBox * 1.08), MIN_S, MAX_S);
    const [txBox, tyBox] = centerShift(sxBox, syBox);
    candidates.push({ sx: sxBox, sy: syBox, tx: txBox, ty: tyBox });
  }

  let best = candidates[0], bestIoU = identityIoU;
  for (const cand of candidates) {
    if (Math.abs(cand.tx) > MAX_T || Math.abs(cand.ty) > MAX_T) continue;
    const sc = scoreIoU(cand.sx, cand.sy, cand.tx, cand.ty, 0);
    if (sc > bestIoU) {
      best = { ...cand };
      bestIoU = sc;
    }
  }

  let { sx, sy, tx, ty } = best;
  let rotDeg = 0;

  const refineScaleShift = (steps) => {
    for (const [ds, dt] of steps) {
      for (let iter = 0; iter < 12; iter++) {
        let improved = false;
        const dirs = [
          [ds, ds, 0, 0], [-ds, -ds, 0, 0],
          [ds, 0, 0, 0], [-ds, 0, 0, 0],
          [0, ds, 0, 0], [0, -ds, 0, 0],
          [0, 0, dt, 0], [0, 0, -dt, 0],
          [0, 0, 0, dt], [0, 0, 0, -dt],
        ];
        for (const [dSx, dSy, dTx, dTy] of dirs) {
          const nsx = sx + dSx, nsy = sy + dSy, ntx = tx + dTx, nty = ty + dTy;
          if (nsx < MIN_S || nsx > MAX_S || nsy < MIN_S || nsy > MAX_S) continue;
          if (nsy / nsx < 0.90 || nsy / nsx > 1.11) continue;
          if (Math.abs(ntx) > MAX_T || Math.abs(nty) > MAX_T) continue;
          const sc = scoreIoU(nsx, nsy, ntx, nty, rotDeg);
          if (sc > bestIoU + 1e-5) {
            sx = nsx; sy = nsy; tx = ntx; ty = nty; bestIoU = sc;
            improved = true;
          }
        }
        if (!improved) break;
      }
    }
  };

  // 第 1 阶段：快速无旋转缩放/平移收敛
  refineScaleShift([[0.03, 0.03], [0.01, 0.01], [0.004, 0.004]]);

  // 第 2 阶段：小角度旋转纠偏（±8° 内逐步细化）并联合微调偏移/缩放
  for (const dr of [2.0, 0.8, 0.3]) {
    for (let iter = 0; iter < 5; iter++) {
      let improved = false;
      for (const nRot of [rotDeg - dr, rotDeg + dr]) {
        if (Math.abs(nRot) > MAX_ROT) continue;
        const sc = scoreIoU(sx, sy, tx, ty, nRot);
        if (sc > bestIoU + 1e-4) {
          rotDeg = nRot;
          bestIoU = sc;
          improved = true;
        }
      }
      if (!improved) break;
    }
  }
  if (Math.abs(rotDeg) > 1e-4) {
    refineScaleShift([[0.006, 0.006], [0.002, 0.002]]);
  }

  const gain = bestIoU - identityIoU;
  const delta = Math.max(Math.abs(sx - 1), Math.abs(sy - 1), Math.abs(tx), Math.abs(ty), Math.abs(rotDeg) / 45);
  if (bestIoU >= 0.70 && (gain >= 0.012 || (gain >= 0.006 && delta >= 0.015))) {
    return {
      applied: true,
      sx,
      sy,
      tx,
      ty,
      rotDeg: Number(rotDeg.toFixed(2)),
      beforeIoU: identityIoU,
      afterIoU: bestIoU,
    };
  }
  return { applied: false, sx: 1, sy: 1, tx: 0, ty: 0, rotDeg: 0, beforeIoU: identityIoU, afterIoU: identityIoU };
}

/**
 * 将已抠底/透明 PNG 图像等比居中归一化到 1:1 正方形并按 3D 视角轮廓掩膜做亚像素级缩放、平移与旋转纠偏。
 * @param {string} imageUrl 含透明通道的 PNG DataURL
 * @param {string} maskUrl 3D 锁定视角轮廓 PNG DataURL
 * @param {object} [options]
 * @param {number} [options.sampleSize] 轮廓采样分辨率
 * @returns {Promise<{url:string,applied:boolean,normalizedSquare:boolean,sx:number,sy:number,tx:number,ty:number,rotDeg:number,beforeIoU:number,afterIoU:number,reason?:string}>}
 */
export async function alignImageToMask(imageUrl, maskUrl, { sampleSize = 128 } = {}) {
  if (!imageUrl || !maskUrl) {
    return { url: imageUrl, applied: false, normalizedSquare: false, sx: 1, sy: 1, tx: 0, ty: 0, rotDeg: 0, beforeIoU: 0, afterIoU: 0 };
  }
  const [image, mask] = await Promise.all([loadImage(imageUrl), loadImage(maskUrl)]);
  const w = image.naturalWidth || image.width;
  const h = image.naturalHeight || image.height;
  const isNonSquare = Math.abs(w / Math.max(1, h) - 1) > 0.01;

  // 非 1:1 源图必须先等比居中放入正方形采样缓冲区，绝不直接压扁拉伸
  const sampleCanvas = Object.assign(document.createElement('canvas'), { width: sampleSize, height: sampleSize });
  const dstBuf = pixelsOf(mask, sampleSize, sampleSize);
  let fit;
  try {
    const sctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
    if (!sctx) throw new Error('无法创建采样画布上下文。');
    const rect = computeContainSquareRect(w, h, sampleSize);
    sctx.clearRect(0, 0, sampleSize, sampleSize);
    sctx.drawImage(image, rect.dx, rect.dy, rect.dw, rect.dh);
    const sd = sctx.getImageData(0, 0, sampleSize, sampleSize).data;

    const n = sampleSize * sampleSize;
    const srcMask = new Uint8Array(n), dstMask = new Uint8Array(n);
    const dd = dstBuf.data.data;
    for (let i = 0; i < n; i++) {
      srcMask[i] = sd[i * 4 + 3] > 127 ? 1 : 0;
      dstMask[i] = dd[i * 4 + 3] > 127 ? 1 : 0;
    }
    fit = estimateSilhouetteAlignment(srcMask, dstMask, sampleSize);
  } finally {
    releaseCanvas(sampleCanvas);
    releaseCanvas(dstBuf.canvas);
  }

  if (!fit.applied && !isNonSquare) {
    return { url: imageUrl, normalizedSquare: false, ...fit };
  }

  const outSize = Math.max(w, h);
  const canvas = Object.assign(document.createElement('canvas'), { width: outSize, height: outSize });
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return { url: imageUrl, normalizedSquare: false, ...fit, applied: false };
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    const outRect = computeContainSquareRect(w, h, outSize);
    if (fit.applied) {
      ctx.translate(outSize * 0.5 + fit.tx * outSize, outSize * 0.5 + fit.ty * outSize);
      if (Math.abs(fit.rotDeg) > 1e-4) ctx.rotate((fit.rotDeg * Math.PI) / 180);
      ctx.scale(fit.sx, fit.sy);
      ctx.drawImage(image, outRect.dx - outSize * 0.5, outRect.dy - outSize * 0.5, outRect.dw, outRect.dh);
    } else {
      ctx.drawImage(image, outRect.dx, outRect.dy, outRect.dw, outRect.dh);
    }
    return { url: canvas.toDataURL('image/png'), normalizedSquare: isNonSquare, ...fit };
  } finally {
    releaseCanvas(canvas);
  }
}

/**
 * 去除图片模型画进固有色中的高光和阴影：平滑均衡大尺度明暗、软压高光、提亮死黑，同时保留纹理细节。
 * 仅处理 alpha > 0 的有效像素。
 */
export async function delightImage(imageUrl, { strength = 0.6 } = {}) {
  const maybeYield = createYielder();
  const image = await loadImage(imageUrl);
  const w = image.naturalWidth, h = image.naturalHeight, n = w * h;
  const { canvas, ctx, data } = pixelsOf(image, w, h), d = data.data;
  const S = 128;
  const small = Object.assign(document.createElement('canvas'), { width: S, height: S });
  try {
    const sx = small.getContext('2d', { willReadFrequently: true });
    sx.filter = 'blur(6px)';
    sx.drawImage(canvas, 0, 0, S, S);
    const sd = sx.getImageData(0, 0, S, S).data;

    let sum = 0, cnt = 0;
    for (let i = 0; i < n; i++) {
      const p = i * 4;
      if (d[p + 3] > 0) { sum += 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2]; cnt++; }
    }
    const mean = cnt ? sum / cnt : 128, knee = 205;
    const scaleX = (S - 1) / Math.max(1, w - 1);
    const scaleY = (S - 1) / Math.max(1, h - 1);
    for (let y = 0; y < h; y++) {
      const fy = y * scaleY;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const p = (row + x) * 4;
        if (!d[p + 3]) continue;
        const r = d[p], g = d[p + 1], b = d[p + 2], L = 0.299 * r + 0.587 * g + 0.114 * b || 1;
        const local = sampleBilinearLuminance(sd, S, x * scaleX, fy, mean);
        // 拉平大尺度光影，随后柔和压缩过曝高光并提亮死黑区域
        let target = L * Math.pow(mean / local, strength * 0.6);
        if (target > knee) target = knee + (target - knee) * (1 - strength * 0.75);
        if (target < 28) target = target + (28 - target) * strength * 0.6;
        const k = Math.max(0, Math.min(3, target / L));
        d[p] = Math.min(255, r * k);
        d[p + 1] = Math.min(255, g * k);
        d[p + 2] = Math.min(255, b * k);
      }
      if ((y & 127) === 0) await maybeYield();
    }
    ctx.putImageData(data, 0, 0);
    const url = canvas.toDataURL('image/png');
    return { url };
  } finally {
    releaseCanvas(canvas);
    releaseCanvas(small);
  }
}

/**
 * 过滤 AI 自发光贴图：仅保留高亮发光像素（按最高通道平滑阈值，保留高饱和红/蓝光），
 * 并统计模型轮廓内暗像素占比，用于识别模型是否错误生成了普通彩色图。
 */
export async function emissiveFilter(imageUrl, { maskUrl = null, low = 0.14, high = 0.34 } = {}) {
  const maybeYield = createYielder();
  const image = await loadImage(imageUrl);
  const w = image.naturalWidth, h = image.naturalHeight, n = w * h;
  const { canvas, ctx, data } = pixelsOf(image, w, h), d = data.data;
  try {
    let inside = null;
    if (maskUrl) {
      const mask = await loadImage(maskUrl);
      const maskBuf = pixelsOf(mask, w, h);
      const md = maskBuf.data.data;
      inside = new Uint8Array(n);
      for (let i = 0; i < n; i++) inside[i] = md[i * 4 + 3] > 127 ? 1 : 0;
      releaseCanvas(maskBuf.canvas);
    }
    let total = 0, dark = 0;
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const v = Math.max(d[p], d[p + 1], d[p + 2]) / 255;
      if (!inside || inside[i]) { total++; if (v < low) dark++; }
      const t = Math.min(1, Math.max(0, (v - low) / (high - low))), k = t * t * (3 - 2 * t);
      d[p] *= k; d[p + 1] *= k; d[p + 2] *= k;
      if ((i & 262143) === 0) await maybeYield();
    }
    ctx.putImageData(data, 0, 0);
    const url = canvas.toDataURL('image/png');
    return { url, darkShare: total ? dark / total : 1 };
  } finally {
    releaseCanvas(canvas);
  }
}
