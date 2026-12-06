/**
 * 生图源头几何引导工具：
 * 1. 计算相机空间下的紧裁切正交视锥（Tight Off-Center Ortho Frustum）与精确深度归一化范围；
 * 2. 生成严格符合 OpenAI `/images/edits` 语义的轮廓编辑遮罩（前景 alpha=0 可重绘，外围 alpha=255 锁定）。
 */

/**
 * 根据相机局部空间中的模型顶点/包围盒坐标计算紧裁切正交视锥与前景深度区间。
 * @param {Array<[number, number, number]>|Array<{x:number,y:number,z:number}>} camSpacePoints 相机空间采样点（Three.js 相机朝向 -Z）
 * @param {object} [options]
 * @param {number} [options.padding=1.06] XY 半宽安全留白倍率
 * @param {number} [options.minHalf=0.05] 最小半宽下限
 * @param {number} [options.depthPadRatio=0.08] 预留深度微调系数
 * @returns {{ left:number, right:number, top:number, bottom:number, near:number, far:number, depthNear:number, depthFar:number, half:number, cx:number, cy:number }}
 */
export function computeTightOrthoFrustum(camSpacePoints, { padding = 1.06, minHalf = 0.05, depthPadRatio = 0.08 } = {}) {
  const pts = Array.isArray(camSpacePoints) ? camSpacePoints : [];
  if (!pts.length) {
    return { left: -1, right: 1, top: 1, bottom: -1, near: 0.1, far: 10, depthNear: 0.5, depthFar: 3.0, half: 1, cx: 0, cy: 0 };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minDepth = Infinity;
  let maxDepth = -Infinity;

  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const x = Array.isArray(p) ? Number(p[0]) : Number(p?.x);
    const y = Array.isArray(p) ? Number(p[1]) : Number(p?.y);
    const z = Array.isArray(p) ? Number(p[2]) : Number(p?.z);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    const d = -z;
    if (d < minDepth) minDepth = d;
    if (d > maxDepth) maxDepth = d;
  }

  if (!Number.isFinite(minX)) {
    return { left: -1, right: 1, top: 1, bottom: -1, near: 0.1, far: 10, depthNear: 0.5, depthFar: 3.0, half: 1, cx: 0, cy: 0 };
  }

  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const spanHalfX = (maxX - minX) * 0.5;
  const spanHalfY = (maxY - minY) * 0.5;
  const half = Math.max(minHalf, Math.max(spanHalfX, spanHalfY) * padding);

  const depthNear = Math.max(0.01, minDepth);
  const depthFar = Math.max(depthNear + 0.05, maxDepth);
  const depthSpan = Math.max(0.05, depthFar - depthNear);
  const padDepth = depthSpan * Math.max(0, Number(depthPadRatio) || 0);
  const near = Math.max(0.01, depthNear - Math.max(depthSpan * 0.5, padDepth));
  const far = depthFar + Math.max(0.5, depthSpan * 2);

  return {
    left: cx - half,
    right: cx + half,
    top: cy + half,
    bottom: cy - half,
    near,
    far,
    depthNear,
    depthFar,
    half,
    cx,
    cy,
  };
}

/**
 * 由透明底视口渲染图的 RGBA 像素生成 OpenAI `/images/edits` 规范遮罩像素：
 * - 前景（模型主体及 dilatePx 安全外扩区）写入 alpha = 0（允许重绘上色）；
 * - 背景区域写入中性灰 (119, 119, 119, 255)（锁死背景不被改动）。
 * @param {Uint8ClampedArray|Uint8Array} rgba 输入透明底图像像素
 * @param {number} width 宽度
 * @param {number} height 高度
 * @param {object} [options]
 * @param {number} [options.alphaThreshold=20] 前景 Alpha 阈值
 * @param {number} [options.dilatePx=2] 轮廓安全外扩像素半径
 * @returns {Uint8ClampedArray}
 */
export function buildOpenAIEditMaskPixels(rgba, width, height, { alphaThreshold = 20, dilatePx = 2 } = {}) {
  const total = width * height;
  const out = new Uint8ClampedArray(total * 4);
  if (!rgba || rgba.length < total * 4 || width <= 0 || height <= 0) return out;

  const fg = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    if (rgba[i * 4 + 3] > alphaThreshold) fg[i] = 1;
  }

  const dilated = new Uint8Array(fg);
  const r = Math.max(0, Math.round(dilatePx));
  if (r > 0) {
    const r2 = r * r;
    const offsets = [];
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx === 0 && dy === 0) continue;
        if (dx * dx + dy * dy <= r2) offsets.push([dx, dy]);
      }
    }
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const idx = row + x;
        if (!fg[idx]) continue;
        // 仅由接触背景的边界像素向外扩散，避免对内部实心区做冗余循环
        const isBoundary =
          x === 0 || x + 1 === width || y === 0 || y + 1 === height ||
          !fg[idx - 1] || !fg[idx + 1] || !fg[idx - width] || !fg[idx + width];
        if (!isBoundary) continue;
        for (let k = 0; k < offsets.length; k++) {
          const nx = x + offsets[k][0];
          const ny = y + offsets[k][1];
          if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
            dilated[ny * width + nx] = 1;
          }
        }
      }
    }
  }

  for (let i = 0, p = 0; i < total; i++, p += 4) {
    if (dilated[i]) {
      out[p] = 0;
      out[p + 1] = 0;
      out[p + 2] = 0;
      out[p + 3] = 0;
    } else {
      out[p] = 119;
      out[p + 1] = 119;
      out[p + 2] = 119;
      out[p + 3] = 255;
    }
  }
  return out;
}

/**
 * 浏览器环境：读取透明底视口截图 DataURL，生成 OpenAI `/images/edits` 轮廓锁定遮罩 PNG DataURL。
 * @param {string} transparentPngUrl 透明底模型视角图 URL
 * @param {object} [options]
 * @param {number} [options.size=1024] 输出遮罩边长
 * @param {number} [options.dilatePx=2] 前景安全外扩像素
 * @returns {Promise<string|null>}
 */
export async function buildOpenAIEditMaskDataUrl(transparentPngUrl, { size = 1024, dilatePx = 2 } = {}) {
  if (!transparentPngUrl || typeof document === 'undefined') return null;
  const img = new Image();
  img.src = transparentPngUrl;
  await img.decode();
  const side = Math.max(64, Math.round(Number(size) || 1024));
  const canvas = Object.assign(document.createElement('canvas'), { width: side, height: side });
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.clearRect(0, 0, side, side);
    ctx.drawImage(img, 0, 0, side, side);
    const imgData = ctx.getImageData(0, 0, side, side);
    const maskPixels = buildOpenAIEditMaskPixels(imgData.data, side, side, { alphaThreshold: 20, dilatePx });
    ctx.putImageData(new ImageData(maskPixels, side, side), 0, 0);
    return canvas.toDataURL('image/png');
  } finally {
    canvas.width = canvas.height = 0;
  }
}
