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
 * 自动抠除与边缘连通的纯色/灰色背景，保留并柔化模型主体边缘。
 * @param {string} imageUrl 待抠图图片 URL
 * @param {object} options
 * @param {string} [options.maskUrl] 视角截图轮廓 PNG（alpha > 0 为模型）
 * @param {number} [options.tolerance] 与背景色的单通道容差（0–255）
 * @param {number} [options.protect] 向内保护比例（相对图像宽度）
 * @returns {Promise<{url:string,width:number,height:number,removed:number,background:number[]}>}
 */
export async function matteImage(imageUrl, { maskUrl = null, tolerance = 22, protect = 0.012 } = {}) {
  const maybeYield = createYielder();
  const image = await loadImage(imageUrl);
  const w = image.naturalWidth, h = image.naturalHeight, n = w * h;
  const { canvas, ctx, data } = pixelsOf(image, w, h), d = data.data;
  try {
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

    const isBackground = i => {
      const p = i * 4;
      return Math.abs(d[p] - bg[0]) <= tolerance && Math.abs(d[p + 1] - bg[1]) <= tolerance && Math.abs(d[p + 2] - bg[2]) <= tolerance && !(core && core[i]);
    };
    const removed = new Uint8Array(n), queue = new Int32Array(n);
    let head = 0, tail = 0;
    const push = i => { if (!removed[i] && isBackground(i)) { removed[i] = 1; queue[tail++] = i; } };
    for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
    // 把手、镂空等不接触外框的内部孔洞，从轮廓外区域补充种子点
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
    return { url, width: w, height: h, removed: removedCount / n, background: bg };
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
