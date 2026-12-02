// Image models do not paint physically valid view-space normals (measured: a front-facing chest
// came back tilted ~60°). Their fine relief is still useful, so keep only the high-frequency part:
// detail = image − blur(image), encoded as a tangent-style normal around +Z. Projected in "tangent"
// mode it perturbs the mesh's real normal instead of replacing it.

const loadImage = url => new Promise((resolve, reject) => {
  const image = new Image();
  image.onload = () => resolve(image);
  image.onerror = () => reject(new Error('无法读取法线图片。'));
  image.src = url;
});

function createYielder(budgetMs = 14) {
  let last = performance.now();
  return async () => {
    if (performance.now() - last >= budgetMs) {
      await new Promise(resolve => setTimeout(resolve, 0));
      last = performance.now();
    }
  };
}

async function boxBlur(src, w, h, radius, maybeYield) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h), span = 2 * radius + 1;
  for (let y = 0; y < h; y++) {
    let sum = 0; const row = y * w;
    for (let i = -radius; i <= radius; i++) sum += src[row + Math.min(w - 1, Math.max(0, i))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / span;
      sum += src[row + Math.min(w - 1, x + radius + 1)] - src[row + Math.max(0, x - radius)];
    }
    if ((y & 127) === 0) await maybeYield();
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let i = -radius; i <= radius; i++) sum += tmp[Math.min(h - 1, Math.max(0, i)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / span;
      sum += tmp[Math.min(h - 1, y + radius + 1) * w + x] - tmp[Math.max(0, y - radius) * w + x];
    }
    if ((x & 127) === 0) await maybeYield();
  }
  return out;
}
const blur = async (src, w, h, r, maybeYield) => boxBlur(await boxBlur(src, w, h, r, maybeYield), w, h, r, maybeYield);

/**
 * 提取 AI 法线图中的高频细节凹凸，转换为切线空间细节法线叠加到模型原法线上。
 * @param {string} imageUrl 与视角对齐的 AI 法线图
 * @param {object} options
 * @param {string} [options.maskUrl] 视角截图轮廓（alpha > 0 为模型），轮廓外置透明
 * @param {number} [options.radius] 细节尺度（相对图像宽度）
 * @param {number} [options.strength] 细节斜率倍增系数
 * @param {number} [options.workSize] 处理分辨率上限
 */
export async function detailNormal(imageUrl, { maskUrl = null, radius = 0.006, strength = 2.2, workSize = 4096 } = {}) {
  const maybeYield = createYielder();
  const image = await loadImage(imageUrl);
  const w = Math.min(workSize, image.naturalWidth), h = Math.round(w * image.naturalHeight / image.naturalWidth), n = w * h;
  const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('浏览器无法创建法线画布（内存不足）。');
    ctx.drawImage(image, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h), d = data.data;

    let inside = null;
    if (maskUrl) {
      const mask = await loadImage(maskUrl), mc = Object.assign(document.createElement('canvas'), { width: w, height: h }), mx = mc.getContext('2d');
      mx.drawImage(mask, 0, 0, w, h); const md = mx.getImageData(0, 0, w, h).data;
      inside = new Uint8Array(n); for (let i = 0; i < n; i++) inside[i] = md[i * 4 + 3] > 127 ? 1 : 0;
      mc.width = mc.height = 0;
    }
    const lum = new Float32Array(n), red = new Float32Array(n), green = new Float32Array(n);
    for (let i = 0, p = 0; i < n; i++, p += 4) { red[i] = d[p]; green[i] = d[p + 1]; lum[i] = .299 * d[p] + .587 * d[p + 1] + .114 * d[p + 2]; }
    const r = Math.max(2, Math.round(w * radius));
    const lb = await blur(lum, w, h, r, maybeYield);
    const rb = await blur(red, w, h, r, maybeYield);
    const gb = await blur(green, w, h, r, maybeYield);
    const hp = new Float32Array(n);
    for (let i = 0; i < n; i++) hp[i] = lum[i] - lb[i];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x, p = i * 4;
        if (inside && !inside[i]) { d[p] = 128; d[p + 1] = 128; d[p + 2] = 255; d[p + 3] = 0; continue; }
        const gx = (hp[y * w + Math.min(w - 1, x + 1)] - hp[y * w + Math.max(0, x - 1)]) / 255;
        const gy = (hp[Math.max(0, y - 1) * w + x] - hp[Math.min(h - 1, y + 1) * w + x]) / 255;
        const nx = (-gx * 6 + (red[i] - rb[i]) / 127.5) * strength;
        const ny = (-gy * 6 + (green[i] - gb[i]) / 127.5) * strength;
        const len = Math.hypot(nx, ny, 1);
        d[p] = Math.round((nx / len + 1) * 127.5); d[p + 1] = Math.round((ny / len + 1) * 127.5); d[p + 2] = Math.round((1 / len + 1) * 127.5); d[p + 3] = 255;
      }
      if ((y & 127) === 0) await maybeYield();
    }
    ctx.putImageData(data, 0, 0);
    const url = canvas.toDataURL('image/png');
    return { url, width: w, height: h };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

/**
 * 掩膜归一化可分离盒式滤波（单次 O(W*H) 滑动窗）：
 * 仅统计有效前景掩膜内的高度均值，消除模型外轮廓与眼眶镂空边界的黑边光晕。
 * @param {Float32Array} values 高度值数组 [0, 1]
 * @param {Uint8Array} mask 有效前景掩膜 (1=有效, 0=透明背景)
 * @param {number} w 宽度
 * @param {number} h 高度
 * @param {number} radius 滤波半径
 * @param {{ tmpV?: Float32Array, tmpC?: Float32Array, out?: Float32Array }} [scratch] 复用缓存避免重复分配
 * @returns {Float32Array}
 */
function maskedBoxBlurOnce(values, mask, w, h, radius, scratch = {}) {
  const n = w * h;
  const r = Math.max(1, Math.min(Math.floor(radius), Math.max(w, h)));
  const tmpV = scratch.tmpV && scratch.tmpV.length === n ? scratch.tmpV : new Float32Array(n);
  const tmpC = scratch.tmpC && scratch.tmpC.length === n ? scratch.tmpC : new Float32Array(n);
  const out = scratch.out && scratch.out.length === n ? scratch.out : new Float32Array(n);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sumV = 0;
    let sumC = 0;
    for (let i = 0; i <= Math.min(w - 1, r); i++) {
      const m = mask[row + i];
      if (m) {
        sumV += values[row + i];
        sumC += 1;
      }
    }
    for (let x = 0; x < w; x++) {
      const addIdx = x + r;
      const subIdx = x - r - 1;
      if (x > 0) {
        if (addIdx < w && mask[row + addIdx]) {
          sumV += values[row + addIdx];
          sumC += 1;
        }
        if (subIdx >= 0 && mask[row + subIdx]) {
          sumV -= values[row + subIdx];
          sumC -= 1;
        }
      }
      tmpV[row + x] = sumV;
      tmpC[row + x] = sumC;
    }
  }

  for (let x = 0; x < w; x++) {
    let sumV = 0;
    let sumC = 0;
    for (let i = 0; i <= Math.min(h - 1, r); i++) {
      const idx = i * w + x;
      sumV += tmpV[idx];
      sumC += tmpC[idx];
    }
    for (let y = 0; y < h; y++) {
      const idx = y * w + x;
      if (y > 0) {
        const addY = y + r;
        const subY = y - r - 1;
        if (addY < h) {
          const aIdx = addY * w + x;
          sumV += tmpV[aIdx];
          sumC += tmpC[aIdx];
        }
        if (subY >= 0) {
          const sIdx = subY * w + x;
          sumV -= tmpV[sIdx];
          sumC -= tmpC[sIdx];
        }
      }
      out[idx] = mask[idx] && sumC > 0 ? sumV / sumC : 0;
    }
  }
  return out;
}

/**
 * 执行两遍掩膜归一化盒式滤波逼近高斯平滑，消除高频方格感与边缘台阶伪影。
 */
function maskedSmoothHeight(values, mask, w, h, radius, scratchA, scratchB) {
  const pass1 = maskedBoxBlurOnce(values, mask, w, h, radius, scratchA);
  return maskedBoxBlurOnce(pass1, mask, w, h, radius, scratchB);
}

/**
 * 多尺度色法对齐法线跨材质预设（用于同步烘焙、全模型 UV 提取及图层实时微调）。
 */
export const NORMAL_DETAIL_PRESETS = Object.freeze({
  sculpt: Object.freeze({
    id: 'sculpt',
    label: '通用雕刻',
    strength: 2.6,
    fine: 1.35,
    medium: 0.72,
    broad: 0.22,
    chromaSuppress: 0.72,
    noiseFloor: 0.0035,
    autoContrast: 0.75,
    invert: false,
  }),
  skin: Object.freeze({
    id: 'skin',
    label: '皮肤/布料',
    strength: 1.9,
    fine: 1.05,
    medium: 0.55,
    broad: 0.15,
    chromaSuppress: 0.90,
    noiseFloor: 0.006,
    autoContrast: 0.55,
    invert: false,
  }),
  metal: Object.freeze({
    id: 'metal',
    label: '金属/盔甲',
    strength: 2.8,
    fine: 1.50,
    medium: 0.65,
    broad: 0.18,
    chromaSuppress: 0.85,
    noiseFloor: 0.0035,
    autoContrast: 0.80,
    invert: false,
  }),
  relief: Object.freeze({
    id: 'relief',
    label: '深浮雕',
    strength: 3.4,
    fine: 1.20,
    medium: 1.15,
    broad: 0.50,
    chromaSuppress: 0.65,
    noiseFloor: 0.0035,
    autoContrast: 0.85,
    invert: false,
  }),
});

/**
 * 原地翻转切线空间法线绿色通道（OpenGL ↔ DirectX 互转），仅修改 G 通道而不影响 R/B/A。
 * @param {Uint8ClampedArray|Uint8Array} rgba
 * @returns {Uint8ClampedArray|Uint8Array}
 */
export function flipNormalGreenPixels(rgba) {
  for (let p = 1; p < rgba.length; p += 4) {
    rgba[p] = 255 - rgba[p];
  }
  return rgba;
}

/**
 * 连续软死区抑制：消除高频微噪点变为砂纸质感，同时平滑保留超出阈值的真实细纹与刻痕。
 */
function applySoftDeadzone(field, inside, floor) {
  if (!floor || floor <= 0) return;
  for (let i = 0; i < field.length; i++) {
    if (!inside[i]) continue;
    const v = field[i];
    const a = Math.abs(v);
    if (a <= floor) {
      field[i] = 0;
    } else {
      field[i] = v > 0 ? a - floor : -(a - floor);
    }
  }
}

/**
 * 计算前景掩膜与三尺度无过冲高斯金字塔高度图（h0=原图高度, b1=精细平滑, b2=宏观平滑），
 * 消除 DoG 频带相减造成的球体边缘反向振铃凹沟与平缓曲面塌陷。
 */
function buildMaskedPyramid(rgba, width, height, { maskAlpha = null } = {}) {
  const n = width * height;
  if (!rgba || rgba.length < n * 4) {
    throw new Error('高度图像素数据尺寸不匹配。');
  }

  let hasNativeAlpha = false;
  for (let i = 0, p = 3; i < n; i++, p += 4) {
    if (rgba[p] < 250) {
      hasNativeAlpha = true;
      break;
    }
  }

  const inside = new Uint8Array(n);
  const h0 = new Float32Array(n);
  let activePixels = 0;

  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const srcVisible = !hasNativeAlpha || rgba[p + 3] > 127;
    const maskVisible = !maskAlpha || maskAlpha[i] > 127;
    if (srcVisible && maskVisible) {
      inside[i] = 1;
      activePixels += 1;
      h0[i] = (0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2]) / 255;
    }
  }

  const minDim = Math.max(8, Math.min(width, height));
  const r1 = Math.max(1, Math.min(6, Math.round(minDim * 0.0014)));
  const r2 = Math.max(r1 + 2, Math.min(28, Math.round(minDim * 0.007)));

  const pass1Buf = new Float32Array(n);
  const scratchTmp = { tmpV: new Float32Array(n), tmpC: new Float32Array(n) };
  const b1 = maskedSmoothHeight(h0, inside, width, height, r1, { ...scratchTmp, out: pass1Buf }, { ...scratchTmp, out: new Float32Array(n) });
  const b2 = maskedSmoothHeight(b1, inside, width, height, r2, { ...scratchTmp, out: pass1Buf }, { ...scratchTmp, out: new Float32Array(n) });

  return { h0, b1, b2, inside, hasNativeAlpha, activePixels, r1, r2 };
}

/**
 * 掩膜边界夹紧 3×3 Scharr 梯度采样辅助函数：越出前景掩膜时回退到中心值避免轮廓伪影。
 */
function sampleMaskedField(arr, inside, idx, centerVal) {
  return inside[idx] ? arr[idx] : centerVal;
}

/**
 * 对单层高度场做掩膜夹紧宽核 3×3 Scharr 求导，并乘以可选逐像素色度抑制权重累加到 (outGx, outGy)。
 * 每个尺度的高度梯度与同尺度色度梯度共享完全相同的采样坐标，彻底杜绝彩绘色块内框假边。
 */
function accumulateScaleScharr(
  field,
  inside,
  width,
  height,
  step,
  weight,
  stepScalePower,
  outGx,
  outGy,
  { rg = null, yb = null, extraSuppress = null, suppressGain = 0, spreadCompensation = 1 } = {}
) {
  if (!weight || Math.abs(weight) < 1e-6) return;
  const s = Math.max(1, Math.round(step));
  const factor = (0.45 * weight) / (16 * Math.pow(s, stepScalePower));
  const hasChroma = Boolean(rg && yb && suppressGain > 0);
  const compFactor = spreadCompensation / 16;

  for (let y = 0; y < height; y++) {
    const yPrev = Math.max(0, y - s);
    const yNext = Math.min(height - 1, y + s);
    const row = y * width;
    const rowPrev = yPrev * width;
    const rowNext = yNext * width;

    for (let x = 0; x < width; x++) {
      const c = row + x;
      if (!inside[c]) continue;
      const center = field[c];
      const xPrev = Math.max(0, x - s);
      const xNext = Math.min(width - 1, x + s);

      const tlIdx = rowPrev + xPrev, tcIdx = rowPrev + x, trIdx = rowPrev + xNext;
      const mlIdx = row + xPrev, mrIdx = row + xNext;
      const blIdx = rowNext + xPrev, bcIdx = rowNext + x, brIdx = rowNext + xNext;

      const tl = sampleMaskedField(field, inside, tlIdx, center);
      const tc = sampleMaskedField(field, inside, tcIdx, center);
      const tr = sampleMaskedField(field, inside, trIdx, center);
      const ml = sampleMaskedField(field, inside, mlIdx, center);
      const mr = sampleMaskedField(field, inside, mrIdx, center);
      const bl = sampleMaskedField(field, inside, blIdx, center);
      const bc = sampleMaskedField(field, inside, bcIdx, center);
      const br = sampleMaskedField(field, inside, brIdx, center);

      let dx = (3 * tr + 10 * mr + 3 * br - 3 * tl - 10 * ml - 3 * bl) * factor;
      let dy = (3 * bl + 10 * bc + 3 * br - 3 * tl - 10 * tc - 3 * tr) * factor;

      if (hasChroma) {
        const rC = rg[c], yC = yb[c];
        const drx = (3 * sampleMaskedField(rg, inside, trIdx, rC) + 10 * sampleMaskedField(rg, inside, mrIdx, rC) + 3 * sampleMaskedField(rg, inside, brIdx, rC)
                   - 3 * sampleMaskedField(rg, inside, tlIdx, rC) - 10 * sampleMaskedField(rg, inside, mlIdx, rC) - 3 * sampleMaskedField(rg, inside, blIdx, rC)) * compFactor;
        const dry = (3 * sampleMaskedField(rg, inside, blIdx, rC) + 10 * sampleMaskedField(rg, inside, bcIdx, rC) + 3 * sampleMaskedField(rg, inside, brIdx, rC)
                   - 3 * sampleMaskedField(rg, inside, tlIdx, rC) - 10 * sampleMaskedField(rg, inside, tcIdx, rC) - 3 * sampleMaskedField(rg, inside, trIdx, rC)) * compFactor;
        const dyx = (3 * sampleMaskedField(yb, inside, trIdx, yC) + 10 * sampleMaskedField(yb, inside, mrIdx, yC) + 3 * sampleMaskedField(yb, inside, brIdx, yC)
                   - 3 * sampleMaskedField(yb, inside, tlIdx, yC) - 10 * sampleMaskedField(yb, inside, mlIdx, yC) - 3 * sampleMaskedField(yb, inside, blIdx, yC)) * compFactor;
        const dyy = (3 * sampleMaskedField(yb, inside, blIdx, yC) + 10 * sampleMaskedField(yb, inside, bcIdx, yC) + 3 * sampleMaskedField(yb, inside, brIdx, yC)
                   - 3 * sampleMaskedField(yb, inside, tlIdx, yC) - 10 * sampleMaskedField(yb, inside, tcIdx, yC) - 3 * sampleMaskedField(yb, inside, trIdx, yC)) * compFactor;

        let chromaGrad = Math.hypot(drx, dry, dyx, dyy);
        if (extraSuppress) {
          chromaGrad = Math.max(chromaGrad, extraSuppress[c]);
        }
        const excess = Math.max(0, chromaGrad - 0.028);
        const term = suppressGain * excess;
        const t2 = term * term;
        const w = 1 / (1 + t2 * (1 + 0.6 * t2));
        dx *= w;
        dy *= w;
      }

      outGx[c] += dx;
      outGy[c] += dy;
    }
  }
}

/**
 * 在给定步长上预计算某层色度场的归一化梯度强度图（用于精细层兼顾平滑漏边兜底）。
 */
function buildChromaGradEnvelope(rg, yb, inside, width, height, step, spreadCompensation) {
  const n = width * height;
  const out = new Float32Array(n);
  const s = Math.max(1, Math.round(step));
  const compFactor = spreadCompensation / 16;

  for (let y = 0; y < height; y++) {
    const yPrev = Math.max(0, y - s);
    const yNext = Math.min(height - 1, y + s);
    const row = y * width;
    const rowPrev = yPrev * width;
    const rowNext = yNext * width;
    for (let x = 0; x < width; x++) {
      const c = row + x;
      if (!inside[c]) continue;
      const xPrev = Math.max(0, x - s);
      const xNext = Math.min(width - 1, x + s);
      const tlIdx = rowPrev + xPrev, tcIdx = rowPrev + x, trIdx = rowPrev + xNext;
      const mlIdx = row + xPrev, mrIdx = row + xNext;
      const blIdx = rowNext + xPrev, bcIdx = rowNext + x, brIdx = rowNext + xNext;

      const rC = rg[c], yC = yb[c];
      const drx = (3 * sampleMaskedField(rg, inside, trIdx, rC) + 10 * sampleMaskedField(rg, inside, mrIdx, rC) + 3 * sampleMaskedField(rg, inside, brIdx, rC)
                 - 3 * sampleMaskedField(rg, inside, tlIdx, rC) - 10 * sampleMaskedField(rg, inside, mlIdx, rC) - 3 * sampleMaskedField(rg, inside, blIdx, rC)) * compFactor;
      const dry = (3 * sampleMaskedField(rg, inside, blIdx, rC) + 10 * sampleMaskedField(rg, inside, bcIdx, rC) + 3 * sampleMaskedField(rg, inside, brIdx, rC)
                 - 3 * sampleMaskedField(rg, inside, tlIdx, rC) - 10 * sampleMaskedField(rg, inside, tcIdx, rC) - 3 * sampleMaskedField(rg, inside, trIdx, rC)) * compFactor;
      const dyx = (3 * sampleMaskedField(yb, inside, trIdx, yC) + 10 * sampleMaskedField(yb, inside, mrIdx, yC) + 3 * sampleMaskedField(yb, inside, brIdx, yC)
                 - 3 * sampleMaskedField(yb, inside, tlIdx, yC) - 10 * sampleMaskedField(yb, inside, mlIdx, yC) - 3 * sampleMaskedField(yb, inside, blIdx, yC)) * compFactor;
      const dyy = (3 * sampleMaskedField(yb, inside, blIdx, yC) + 10 * sampleMaskedField(yb, inside, bcIdx, yC) + 3 * sampleMaskedField(yb, inside, brIdx, yC)
                 - 3 * sampleMaskedField(yb, inside, tlIdx, yC) - 10 * sampleMaskedField(yb, inside, tcIdx, yC) - 3 * sampleMaskedField(yb, inside, trIdx, yC)) * compFactor;
      out[c] = Math.hypot(drx, dry, dyx, dyy);
    }
  }
  return out;
}

/**
 * 将三尺度高斯金字塔融合求导、执行可选同尺度色度抑制与有特征区域 RMS 自适应标定并编码为切线空间法线 RGBA。
 */
function synthesizePyramidToNormals(
  pyramid,
  rgba,
  width,
  height,
  { strength = 2.6, fine = 1.0, medium = 0.95, broad = 0.35, noiseFloor = 0, autoContrast = 0, invert = false, flipY = false, chroma = null }
) {
  const n = width * height;
  const { h0, b1, b2, inside, hasNativeAlpha, activePixels, r1, r2 } = pyramid;

  // 仅对高频残差 (h0 - b1) 施加底噪软死区并直接单遍重构降噪后的精细高度，减少 4K 内存占用
  let h0Clean = h0;
  if (noiseFloor > 0) {
    h0Clean = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      if (!inside[i]) continue;
      const v = h0[i] - b1[i];
      const a = Math.abs(v);
      h0Clean[i] = a <= noiseFloor ? b1[i] : b1[i] + (v > 0 ? a - noiseFloor : -(a - noiseFloor));
    }
  }

  const gx = new Float32Array(n);
  const gy = new Float32Array(n);
  const sign = invert ? -1 : 1;

  const s1 = 1;
  const s2 = Math.max(2, Math.min(6, Math.round(r1 * 1.0 + 1)));
  const s3 = Math.max(4, Math.min(16, Math.round(r2 * 0.55)));

  const suppressGain = chroma?.suppressGain || 0;
  const comp1 = Math.max(1, (2 * r1) / s2);
  const comp2 = Math.max(1, (2 * r2) / s3);

  const env1 = chroma && suppressGain > 0 ? buildChromaGradEnvelope(chroma.rg1, chroma.yb1, inside, width, height, s2, comp1) : null;
  const env2 = chroma && suppressGain > 0 ? buildChromaGradEnvelope(chroma.rg2, chroma.yb2, inside, width, height, s3, comp2) : null;

  // 各尺度高度图与对应尺度的色度平滑场一一匹配求导抑制，消灭彩绘色块周围所有漏边与内框
  accumulateScaleScharr(h0Clean, inside, width, height, s1, (Number(fine) || 0) * sign, 0, gx, gy, chroma ? {
    rg: chroma.rg0,
    yb: chroma.yb0,
    extraSuppress: env1,
    suppressGain,
    spreadCompensation: 1,
  } : {});

  accumulateScaleScharr(b1, inside, width, height, s2, (Number(medium) || 0) * sign, 0.56, gx, gy, chroma ? {
    rg: chroma.rg1,
    yb: chroma.yb1,
    extraSuppress: env2,
    suppressGain,
    spreadCompensation: comp1,
  } : {});

  accumulateScaleScharr(b2, inside, width, height, s3, (Number(broad) || 0) * sign, 0.58, gx, gy, chroma ? {
    rg: chroma.rg2,
    yb: chroma.yb2,
    suppressGain,
    spreadCompensation: comp2,
  } : {});

  const minDim = Math.max(8, Math.min(width, height));
  const gradFloor = noiseFloor > 0 ? noiseFloor * 0.65 * Math.min(1, 512 / minDim) : 0;
  let sumFeatSq = 0;
  let featCount = 0;

  for (let i = 0; i < n; i++) {
    if (!inside[i]) continue;
    const gLen = Math.hypot(gx[i], gy[i]);
    if (gradFloor > 0) {
      if (gLen <= gradFloor) {
        gx[i] = 0;
        gy[i] = 0;
        continue;
      }
      const shrink = (gLen - gradFloor) / gLen;
      gx[i] *= shrink;
      gy[i] *= shrink;
    }
    const m2 = gx[i] * gx[i] + gy[i] * gy[i];
    if (m2 > 1e-8) {
      sumFeatSq += m2;
      featCount += 1;
    }
  }

  // 仅统计有效起伏像素的 RMS，使暗甲/浅肤低对比纹理获得饱满凹凸且不被大片平坦区过度放大噪点
  let adaptiveScale = 1;
  const ac = Math.max(0, Math.min(1.5, Number(autoContrast) || 0));
  if (ac > 0 && featCount >= Math.max(8, Math.round(activePixels * 0.0015))) {
    const rms = Math.sqrt(sumFeatSq / featCount);
    const trust = Math.min(1, Math.max(0, (rms - 0.002) / 0.005));
    if (trust > 0) {
      const normFactor = Math.max(0.55, Math.min(2.6, 0.055 / Math.max(rms, 0.015)));
      adaptiveScale = 1 + ac * trust * (normFactor - 1);
    }
  }

  const out = new Uint8ClampedArray(n * 4);
  const gain = Math.max(0.05, Number(strength) || 0) * 11 * adaptiveScale;

  for (let i = 0, p = 0; i < n; i++, p += 4) {
    if (!inside[i]) {
      out[p] = 128;
      out[p + 1] = 128;
      out[p + 2] = 255;
      out[p + 3] = 0;
      continue;
    }
    const nx = -gx[i] * gain;
    const ny = (flipY ? -gy[i] : gy[i]) * gain;
    const len = Math.hypot(nx, ny, 1) || 1;
    out[p] = Math.round((nx / len * 0.5 + 0.5) * 255);
    out[p + 1] = Math.round((ny / len * 0.5 + 0.5) * 255);
    out[p + 2] = Math.round((1 / len * 0.5 + 0.5) * 255);
    out[p + 3] = hasNativeAlpha ? rgba[p + 3] : 255;
  }

  return { data: out, width, height, activePixels };
}

/**
 * 将灰度浮雕高度图合成为多尺度切线空间法线 RGBA 像素（纯计算无 DOM 依赖）。
 * 采用高斯金字塔直接梯度与掩膜夹紧抑制外轮廓假边缘，无振铃凹沟，供 RNM 叠加到模型原有法线。
 */
export function synthesizeMultiFreqNormalPixels(
  rgba,
  width,
  height,
  { maskAlpha = null, strength = 2.4, fine = 1.0, medium = 0.85, broad = 0.25, noiseFloor = 0, autoContrast = 0, invert = false, flipY = false } = {}
) {
  const pyramid = buildMaskedPyramid(rgba, width, height, { maskAlpha });
  return synthesizePyramidToNormals(pyramid, rgba, width, height, {
    strength,
    fine,
    medium,
    broad,
    noiseFloor,
    autoContrast,
    invert,
    flipY,
  });
}

/**
 * 基于对齐后的颜色贴图同步合成“色法同源、零错位”的匹配切线空间法线（纯计算无 DOM 依赖）。
 * 通过与高度金字塔完全同半径平滑的拮抗色度通道 rg/yb 做同尺度边界抑制，彻底消灭纯彩绘色块边与内框假边，保留同色裂纹与各材质真实凹凸。
 * @param {Uint8ClampedArray} rgba 颜色图 RGBA 像素数据
 * @param {number} width 图像宽度
 * @param {number} height 图像高度
 * @param {object} [options]
 * @param {Uint8Array|Uint8ClampedArray|null} [options.maskAlpha] 可选 3D 轮廓掩膜 Alpha
 * @param {number} [options.strength=2.6] 总法线凹凸强度
 * @param {number} [options.fine=1.0] 高频微肌理权重
 * @param {number} [options.medium=0.95] 中频凹凸权重
 * @param {number} [options.broad=0.35] 低频结构起伏权重
 * @param {number} [options.chromaSuppress=0.72] 彩绘色块边界抑制强度 [0..1.5]
 * @param {number} [options.noiseFloor=0.005] 高频微噪软死区阈值
 * @param {number} [options.autoContrast=0.75] 有特征区域 RMS 自适应对比标定权重 [0..1.5]
 * @param {boolean} [options.invert=false] 是否反转凹凸方向
 * @param {boolean} [options.flipY=false] 是否转为 DirectX 绿色通道方向
 * @returns {{ data: Uint8ClampedArray, width: number, height: number, activePixels: number }}
 */
export function synthesizeColorAlignedNormalPixels(
  rgba,
  width,
  height,
  {
    maskAlpha = null,
    strength = NORMAL_DETAIL_PRESETS.sculpt.strength,
    fine = NORMAL_DETAIL_PRESETS.sculpt.fine,
    medium = NORMAL_DETAIL_PRESETS.sculpt.medium,
    broad = NORMAL_DETAIL_PRESETS.sculpt.broad,
    chromaSuppress = NORMAL_DETAIL_PRESETS.sculpt.chromaSuppress,
    noiseFloor = NORMAL_DETAIL_PRESETS.sculpt.noiseFloor,
    autoContrast = NORMAL_DETAIL_PRESETS.sculpt.autoContrast,
    invert = false,
    flipY = false,
  } = {}
) {
  const pyramid = buildMaskedPyramid(rgba, width, height, { maskAlpha });
  const { inside, r1, r2 } = pyramid;
  const n = width * height;
  const suppressVal = Math.max(0, Number(chromaSuppress) || 0);
  let chroma = null;

  if (suppressVal > 0) {
    // 拮抗色度通道 rg/yb：对所有中性灰（R=G=B）及同色相明暗变化恒定为 0，仅响应材质色相跳变
    const rg0 = new Float32Array(n);
    const yb0 = new Float32Array(n);
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      if (!inside[i]) continue;
      const sum = rgba[p] + rgba[p + 1] + rgba[p + 2] + 24;
      rg0[i] = (rgba[p] - rgba[p + 1]) / sum;
      yb0[i] = (0.5 * (rgba[p] + rgba[p + 1]) - rgba[p + 2]) / sum;
    }

    const pass1Buf = new Float32Array(n);
    const scratchTmp = { tmpV: new Float32Array(n), tmpC: new Float32Array(n) };
    const rg1 = maskedSmoothHeight(rg0, inside, width, height, r1, { ...scratchTmp, out: pass1Buf }, { ...scratchTmp, out: new Float32Array(n) });
    const yb1 = maskedSmoothHeight(yb0, inside, width, height, r1, { ...scratchTmp, out: pass1Buf }, { ...scratchTmp, out: new Float32Array(n) });
    const rg2 = maskedSmoothHeight(rg1, inside, width, height, r2, { ...scratchTmp, out: pass1Buf }, { ...scratchTmp, out: new Float32Array(n) });
    const yb2 = maskedSmoothHeight(yb1, inside, width, height, r2, { ...scratchTmp, out: pass1Buf }, { ...scratchTmp, out: new Float32Array(n) });

    chroma = {
      rg0,
      yb0,
      rg1,
      yb1,
      rg2,
      yb2,
      suppressGain: suppressVal * 16,
    };
  }

  return synthesizePyramidToNormals(pyramid, rgba, width, height, {
    strength,
    fine,
    medium,
    broad,
    noiseFloor,
    autoContrast,
    invert,
    flipY,
    chroma,
  });
}

/**
 * 读取图片（及可选 3D 轮廓掩膜）并执行像素回调的通用浏览器异步封装，避免高度图与颜色图转法线代码重复。
 */
async function convertUrlWithMask(imageUrl, maskUrl, workSize, pixelTransform) {
  const image = await loadImage(imageUrl);
  const srcW = image.naturalWidth || image.width || 1;
  const srcH = image.naturalHeight || image.height || 1;
  const w = Math.min(workSize, srcW);
  const h = Math.max(1, Math.round(w * srcH / srcW));
  const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });

  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('浏览器无法创建法线转换画布（内存不足）。');
    ctx.drawImage(image, 0, 0, w, h);
    const imgData = ctx.getImageData(0, 0, w, h);

    let maskAlpha = null;
    if (maskUrl) {
      const maskImg = await loadImage(maskUrl);
      const mc = Object.assign(document.createElement('canvas'), { width: w, height: h });
      try {
        const mx = mc.getContext('2d', { willReadFrequently: true });
        mx.drawImage(maskImg, 0, 0, w, h);
        const md = mx.getImageData(0, 0, w, h).data;
        maskAlpha = new Uint8Array(w * h);
        for (let i = 0, p = 3; i < maskAlpha.length; i++, p += 4) {
          maskAlpha[i] = md[p];
        }
      } finally {
        mc.width = mc.height = 0;
      }
    }

    const result = pixelTransform(imgData.data, w, h, maskAlpha);
    ctx.putImageData(new ImageData(result.data, w, h), 0, 0);
    return {
      url: canvas.toDataURL('image/png'),
      width: w,
      height: h,
      activePixels: result.activePixels,
    };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

/**
 * 浏览器端将灰度高度图转换为多频切线空间法线 PNG DataURL。
 * 支持自动读取可选 3D 透明掩膜并在 2048px 上限内毫秒级实时重算，供预览滑块与 UV 投射共用。
 */
export async function heightMapToMultiFreqNormal(
  imageUrl,
  { maskUrl = null, strength = 2.4, fine = 1.0, medium = 0.85, broad = 0.25, noiseFloor = 0.002, autoContrast = 0.45, invert = false, flipY = false, workSize = 2048 } = {}
) {
  return convertUrlWithMask(imageUrl, maskUrl, workSize, (rgba, w, h, maskAlpha) =>
    synthesizeMultiFreqNormalPixels(rgba, w, h, { maskAlpha, strength, fine, medium, broad, noiseFloor, autoContrast, invert, flipY })
  );
}

/**
 * 浏览器端由对齐后的颜色贴图同步生成带色度边抑制的匹配多频切线法线 PNG DataURL。
 * 与颜色图同源同像素网格，可随颜色同步投射并用 RNM 无损叠回模型原有雕刻法线。
 */
export async function colorToAlignedMultiFreqNormal(
  imageUrl,
  {
    maskUrl = null,
    strength = NORMAL_DETAIL_PRESETS.sculpt.strength,
    fine = NORMAL_DETAIL_PRESETS.sculpt.fine,
    medium = NORMAL_DETAIL_PRESETS.sculpt.medium,
    broad = NORMAL_DETAIL_PRESETS.sculpt.broad,
    chromaSuppress = NORMAL_DETAIL_PRESETS.sculpt.chromaSuppress,
    noiseFloor = NORMAL_DETAIL_PRESETS.sculpt.noiseFloor,
    autoContrast = NORMAL_DETAIL_PRESETS.sculpt.autoContrast,
    invert = false,
    flipY = false,
    workSize = 4096,
  } = {}
) {
  return convertUrlWithMask(imageUrl, maskUrl, workSize, (rgba, w, h, maskAlpha) =>
    synthesizeColorAlignedNormalPixels(rgba, w, h, {
      maskAlpha,
      strength,
      fine,
      medium,
      broad,
      chromaSuppress,
      noiseFloor,
      autoContrast,
      invert,
      flipY,
    })
  );
}

/**
 * 浏览器端直接基于全模型颜色 UV 画布生成带色度边抑制的多尺度切线法线画布。
 * 精烘阶段支持真 4096×4096 原生直算，也可在微调预览阶段传入 1024px 提速。
 * @param {HTMLCanvasElement} sourceCanvas 颜色 UV 画布
 * @param {object} [options]
 * @returns {HTMLCanvasElement}
 */
export function colorCanvasToAlignedNormalCanvas(
  sourceCanvas,
  {
    size = sourceCanvas?.width || 4096,
    workSize = 4096,
    fillNeutralPadding = false,
    strength = NORMAL_DETAIL_PRESETS.sculpt.strength,
    fine = NORMAL_DETAIL_PRESETS.sculpt.fine,
    medium = NORMAL_DETAIL_PRESETS.sculpt.medium,
    broad = NORMAL_DETAIL_PRESETS.sculpt.broad,
    chromaSuppress = NORMAL_DETAIL_PRESETS.sculpt.chromaSuppress,
    noiseFloor = NORMAL_DETAIL_PRESETS.sculpt.noiseFloor,
    autoContrast = NORMAL_DETAIL_PRESETS.sculpt.autoContrast,
    invert = false,
    flipY = false,
  } = {}
) {
  const srcW = sourceCanvas?.width || size;
  const srcH = sourceCanvas?.height || size;
  const w = Math.max(8, Math.min(workSize, srcW));
  const h = Math.max(8, Math.round(w * srcH / srcW));

  const work = Object.assign(document.createElement('canvas'), { width: w, height: h });
  const out = Object.assign(document.createElement('canvas'), { width: size, height: size });
  try {
    const wctx = work.getContext('2d', { willReadFrequently: true });
    wctx.drawImage(sourceCanvas, 0, 0, w, h);
    const imgData = wctx.getImageData(0, 0, w, h);
    const result = synthesizeColorAlignedNormalPixels(imgData.data, w, h, {
      strength,
      fine,
      medium,
      broad,
      chromaSuppress,
      noiseFloor,
      autoContrast,
      invert,
      flipY,
    });
    wctx.putImageData(new ImageData(result.data, w, h), 0, 0);

    const octx = out.getContext('2d');
    if (fillNeutralPadding) {
      octx.fillStyle = 'rgb(128,128,255)';
      octx.fillRect(0, 0, size, size);
    }
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = 'high';
    octx.drawImage(work, 0, 0, size, size);
    return out;
  } finally {
    work.width = work.height = 0;
  }
}

/**
 * 对切线空间法线 RGBA 像素做正半球合法化兜底：
 * 仅修复模型原图自带的 B < 128（负 Z 背向）异常像素并重建为单位正半球向量，合法像素保持原值不变。
 * @param {Uint8ClampedArray|Uint8Array} data RGBA 像素数组
 * @returns {number} 被修复的异常像素数量
 */
export function sanitizeTangentNormalPixels(data) {
  let fixed = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 2] >= 128) continue;
    let nx = data[i] / 127.5 - 1;
    let ny = data[i + 1] / 127.5 - 1;
    const r2 = nx * nx + ny * ny;
    if (r2 > 0.99) {
      const s = Math.sqrt(0.99 / r2);
      nx *= s;
      ny *= s;
    }
    const nz = Math.sqrt(Math.max(0.01, 1 - nx * nx - ny * ny));
    data[i] = Math.round((nx + 1) * 127.5);
    data[i + 1] = Math.round((ny + 1) * 127.5);
    data[i + 2] = Math.max(128, Math.round((nz + 1) * 127.5));
    data[i + 3] = 255;
    fixed += 1;
  }
  return fixed;
}
