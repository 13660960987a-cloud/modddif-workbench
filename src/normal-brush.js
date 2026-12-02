/**
 * 3D 视口纯法线雕刻笔刷与 Alpha 印章引擎：
 * 直接在 3D 视口模型表面绘制或盖章（凸起 / 凹刻），抬笔后局部合成规范切线空间法线并 RNM 叠回原法线，
 * 全程不修改颜色贴图。
 */

import { synthesizeMultiFreqNormalPixels } from './normal-detail.js';

export const NORMAL_BRUSH_PRESETS = [
  { id: 'soft', label: '圆雕', isStamp: false, defaultMode: 'raise', spacing: 0.18 },
  { id: 'crack', label: '裂纹', isStamp: false, defaultMode: 'carve', spacing: 0.42 },
  { id: 'wood', label: '木纹', isStamp: false, defaultMode: 'carve', spacing: 0.25 },
  { id: 'pores', label: '沙眼', isStamp: false, defaultMode: 'carve', spacing: 0.38 },
  { id: 'chip', label: '掉漆', isStamp: false, defaultMode: 'carve', spacing: 0.45 },
  { id: 'ornament', label: '回纹章', isStamp: true, defaultMode: 'raise', spacing: 1.0 },
];

const STAMP_RES = 96;

/**
 * 确定性伪随机数生成器，保证每次生成的程序化印章结构稳定且同一笔内随机旋转。
 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 生成内置程序化浮雕印章样本（返回 96×96 的相对高度偏移 delta [-1..1] 与覆盖权重 cov [0..1]）。
 * @param {string} presetId 预设标识
 * @param {number} [seed=1] 随机种子
 * @param {number} [hardness=0.45] 边缘软硬程度 [0..1]
 * @returns {{ size: number, delta: Float32Array, cov: Float32Array }}
 */
export function buildProceduralStamp(presetId = 'soft', seed = 1, hardness = 0.45) {
  const S = STAMP_RES;
  const delta = new Float32Array(S * S);
  const cov = new Float32Array(S * S);
  const rand = mulberry32(seed);
  const c = (S - 1) / 2;
  const maxR = S * 0.46;
  const hard = Math.max(0.05, Math.min(0.95, hardness));

  // 通用径向软边遮罩，保证外圈平稳落到 0 不出现正方形硬框
  const radialFade = rNorm => {
    if (rNorm >= 1) return 0;
    if (rNorm <= hard) return 1;
    const t = (rNorm - hard) / Math.max(1e-4, 1 - hard);
    return 0.5 * (1 + Math.cos(Math.PI * t));
  };

  if (presetId === 'soft') {
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const rn = Math.hypot(x - c, y - c) / maxR;
        if (rn >= 1) continue;
        const w = 0.5 * (1 + Math.cos(Math.PI * rn));
        const idx = y * S + x;
        delta[idx] = w;
        cov[idx] = radialFade(rn);
      }
    }
    return { size: S, delta, cov };
  }

  if (presetId === 'crack') {
    // 锯齿状主裂隙 + 分叉微裂纹，中心深凹、边缘微凸唇缘
    const offA = (rand() - 0.5) * 8;
    const offB = (rand() - 0.5) * 8;
    for (let y = 0; y < S; y++) {
      const yn = (y - c) / maxR;
      const spine = Math.sin(yn * 5.2 + offA) * 5.5 + Math.sin(yn * 13 + offB) * 2.1;
      for (let x = 0; x < S; x++) {
        const rn = Math.hypot(x - c, y - c) / maxR;
        if (rn >= 1) continue;
        const dx = Math.abs(x - (c + spine));
        const falloff = radialFade(rn);
        const core = Math.exp(-(dx * dx) / 7.5);
        const lip = Math.exp(-((dx - 4.2) ** 2) / 6.0) * 0.25;
        const idx = y * S + x;
        delta[idx] = (core - lip) * falloff;
        cov[idx] = Math.min(1, (core + lip * 1.4) * falloff);
      }
    }
    return { size: S, delta, cov };
  }

  if (presetId === 'wood') {
    const phase = rand() * Math.PI * 2;
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const rn = Math.hypot(x - c, y - c) / maxR;
        if (rn >= 1) continue;
        const warp = Math.sin((y - c) * 0.14 + phase) * 3.5;
        const grain = 0.5 + 0.5 * Math.sin((x - c + warp) * 0.65);
        const micro = 0.5 + 0.5 * Math.sin((x - c) * 1.7 + warp * 0.8);
        const fade = radialFade(rn);
        const idx = y * S + x;
        delta[idx] = (grain * 0.72 + micro * 0.28) * fade;
        cov[idx] = fade;
      }
    }
    return { size: S, delta, cov };
  }

  if (presetId === 'pores') {
    const pits = Array.from({ length: 24 }, () => ({
      px: c + (rand() - 0.5) * maxR * 1.45,
      py: c + (rand() - 0.5) * maxR * 1.45,
      pr: 2.2 + rand() * 4.4,
      amp: 0.45 + rand() * 0.55,
    }));
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const rn = Math.hypot(x - c, y - c) / maxR;
        if (rn >= 1) continue;
        let v = 0;
        for (const p of pits) {
          const d = Math.hypot(x - p.px, y - p.py);
          if (d < p.pr) v = Math.max(v, p.amp * (1 - (d / p.pr) ** 2));
        }
        const fade = radialFade(rn);
        const idx = y * S + x;
        delta[idx] = v * fade;
        cov[idx] = Math.min(1, v * 1.2) * fade;
      }
    }
    return { size: S, delta, cov };
  }

  if (presetId === 'chip') {
    // 剥落漆皮碎块：带锐利阶梯断裂边缘的不规则多角区域
    const angles = 7;
    const radii = Array.from({ length: angles }, () => 0.48 + rand() * 0.38);
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const dx = x - c, dy = y - c;
        const rn = Math.hypot(dx, dy) / maxR;
        if (rn >= 1) continue;
        const a = (Math.atan2(dy, dx) + Math.PI) / (2 * Math.PI) * angles;
        const i0 = Math.floor(a) % angles;
        const i1 = (i0 + 1) % angles;
        const f = a - Math.floor(a);
        const polyR = radii[i0] * (1 - f) + radii[i1] * f;
        const edge = Math.max(0, Math.min(1, (polyR - rn) * 9.0));
        const fade = radialFade(rn);
        const idx = y * S + x;
        delta[idx] = edge * fade;
        cov[idx] = Math.min(1, edge * 1.25) * fade;
      }
    }
    return { size: S, delta, cov };
  }

  // ornament：中式几何回纹浮雕印章
  const can = Object.assign(document.createElement('canvas'), { width: S, height: S });
  const cx = can.getContext('2d');
  cx.fillStyle = '#000';
  cx.fillRect(0, 0, S, S);
  cx.strokeStyle = '#fff';
  cx.lineCap = 'square';
  cx.lineJoin = 'miter';
  cx.lineWidth = 6;
  // 外回纹边框与内卷几何线
  cx.strokeRect(16, 16, S - 32, S - 32);
  cx.beginPath();
  cx.moveTo(28, 28); cx.lineTo(S - 28, 28); cx.lineTo(S - 28, S - 28); cx.lineTo(36, S - 28);
  cx.lineTo(36, 38); cx.lineTo(S - 38, 38); cx.lineTo(S - 38, S - 38); cx.lineTo(46, S - 38);
  cx.stroke();
  const pxData = cx.getImageData(0, 0, S, S).data;
  can.width = can.height = 0;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const idx = y * S + x;
      const rn = Math.max(Math.abs(x - c), Math.abs(y - c)) / maxR;
      const fade = rn >= 1 ? 0 : 1;
      const lum = pxData[idx * 4] / 255;
      delta[idx] = lum * fade;
      cov[idx] = Math.min(1, lum * 1.15) * fade;
    }
  }
  return { size: S, delta, cov };
}

/**
 * 将用户上传的自定义 Alpha / 灰度印章 DataURL 采样转为标准笔刷印章样本。
 */
async function loadCustomStampFromUrl(dataUrl) {
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('无法读取自定义印章图片。'));
    el.src = dataUrl;
  });
  const S = STAMP_RES;
  const c = Object.assign(document.createElement('canvas'), { width: S, height: S });
  try {
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, S, S);
    const scale = Math.min((S * 0.9) / Math.max(1, img.naturalWidth), (S * 0.9) / Math.max(1, img.naturalHeight));
    const dw = img.naturalWidth * scale;
    const dh = img.naturalHeight * scale;
    ctx.drawImage(img, (S - dw) / 2, (S - dh) / 2, dw, dh);
    const data = ctx.getImageData(0, 0, S, S).data;
    const delta = new Float32Array(S * S);
    const cov = new Float32Array(S * S);
    const half = (S - 1) / 2;
    let hasAlpha = false;
    for (let p = 3; p < data.length; p += 4) {
      if (data[p] < 250) { hasAlpha = true; break; }
    }
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const i = y * S + x, p = i * 4;
        const rn = Math.hypot(x - half, y - half) / (S * 0.48);
        const edgeFade = rn >= 1 ? 0 : (rn > 0.85 ? (1 - rn) / 0.15 : 1);
        const lum = (0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2]) / 255;
        const alpha = hasAlpha ? data[p + 3] / 255 : lum;
        delta[i] = lum * alpha * edgeFade;
        cov[i] = Math.min(1, alpha) * edgeFade;
      }
    }
    return { size: S, delta, cov };
  } finally {
    c.width = c.height = 0;
  }
}

/**
 * 创建 3D 视口纯法线雕刻笔刷控制器。
 * @param {object} options
 * @param {HTMLElement} options.host `.viewport` 容器元素
 * @param {(payload: { image: string, aspect: number, label: string }) => Promise<void>} options.onStroke 抬笔完成时回调
 * @param {() => void} [options.onChange] 参数或激活态变更时同步 UI 回调
 * @param {(on: boolean) => void} [options.setOrbit] 切换视口轨道旋转权限
 */
export function createNormalBrush({ host, onStroke, onChange = () => {}, setOrbit = () => {} }) {
  const view = Object.assign(document.createElement('canvas'), { className: 'orm-brush-canvas normal-brush-canvas' });
  const cursor = Object.assign(document.createElement('div'), { className: 'brush-cursor normal-brush-cursor' });
  cursor.hidden = true;
  host.append(view, cursor);

  const st = {
    enabled: false,
    mode: 'raise',       // 'raise' 凸起 | 'carve' 凹刻
    preset: 'crack',     // NORMAL_BRUSH_PRESETS id 或 'custom'
    customName: '',
    strength: 2.2,
    size: 84,
    hardness: 0.45,
    angle: 0,
    painting: false,
    last: null,
    orbitHeld: false,
  };

  let customStamp = null;
  let strokeDelta = null;
  let strokeCov = null;
  let bounds = null;
  let w = 1, h = 1, seed = 1;

  function resize() {
    const r = host.getBoundingClientRect();
    w = view.width = Math.max(1, Math.round(r.width));
    h = view.height = Math.max(1, Math.round(r.height));
  }
  new ResizeObserver(resize).observe(host);
  resize();

  const local = e => {
    const r = host.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  function currentPresetMeta() {
    if (st.preset === 'custom' && customStamp) {
      return { id: 'custom', label: st.customName || '自定义印章', isStamp: true, spacing: 1.0 };
    }
    return NORMAL_BRUSH_PRESETS.find(p => p.id === st.preset) || NORMAL_BRUSH_PRESETS[0];
  }

  function stampAt(pt, stamp, rotRad) {
    if (!strokeDelta || !strokeCov) return;
    const rad = st.size * 0.5;
    const minX = Math.max(0, Math.floor(pt.x - rad - 1));
    const maxX = Math.min(w - 1, Math.ceil(pt.x + rad + 1));
    const minY = Math.max(0, Math.floor(pt.y - rad - 1));
    const maxY = Math.min(h - 1, Math.ceil(pt.y + rad + 1));
    if (minX > maxX || minY > maxY) return;

    bounds.minX = Math.min(bounds.minX, minX);
    bounds.minY = Math.min(bounds.minY, minY);
    bounds.maxX = Math.max(bounds.maxX, maxX);
    bounds.maxY = Math.max(bounds.maxY, maxY);

    const cosA = Math.cos(rotRad), sinA = Math.sin(rotRad);
    const S = stamp.size;
    const halfS = (S - 1) * 0.5;
    const sign = st.mode === 'carve' ? -1 : 1;

    for (let y = minY; y <= maxY; y++) {
      const dy = (y - pt.y) / rad;
      const row = y * w;
      for (let x = minX; x <= maxX; x++) {
        const dx = (x - pt.x) / rad;
        const u = dx * cosA + dy * sinA;
        const v = -dx * sinA + dy * cosA;
        const sx = u * halfS + halfS;
        const sy = v * halfS + halfS;
        if (sx < 0 || sx >= S - 1 || sy < 0 || sy >= S - 1) continue;

        const ix = Math.floor(sx), iy = Math.floor(sy);
        const fx = sx - ix, fy = sy - iy;
        const p00 = iy * S + ix, p10 = p00 + 1, p01 = p00 + S, p11 = p01 + 1;
        const dVal = (stamp.delta[p00] * (1 - fx) + stamp.delta[p10] * fx) * (1 - fy) +
                     (stamp.delta[p01] * (1 - fx) + stamp.delta[p11] * fx) * fy;
        const cVal = (stamp.cov[p00] * (1 - fx) + stamp.cov[p10] * fx) * (1 - fy) +
                     (stamp.cov[p01] * (1 - fx) + stamp.cov[p11] * fx) * fy;
        if (cVal <= 0.01) continue;

        const idx = row + x;
        const signed = sign * dVal;
        if (Math.abs(signed) > Math.abs(strokeDelta[idx])) {
          strokeDelta[idx] = signed;
        }
        strokeCov[idx] = Math.max(strokeCov[idx], cVal);
      }
    }
  }

  function drawPreview() {
    const ctx = view.getContext('2d');
    ctx.clearRect(0, 0, w, h);
    if (!strokeCov || !bounds || bounds.maxX < bounds.minX) return;
    const bw = bounds.maxX - bounds.minX + 1;
    const bh = bounds.maxY - bounds.minY + 1;
    const imgData = ctx.createImageData(bw, bh);
    const out = imgData.data;
    for (let y = 0; y < bh; y++) {
      const sy = bounds.minY + y;
      for (let x = 0; x < bw; x++) {
        const sIdx = sy * w + (bounds.minX + x);
        const a = strokeCov[sIdx];
        if (a <= 0.01) continue;
        const p = (y * bw + x) * 4;
        const d = strokeDelta[sIdx];
        if (d >= 0) {
          out[p] = 104; out[p + 1] = 242; out[p + 2] = 200;
        } else {
          out[p] = 242; out[p + 1] = 136; out[p + 2] = 98;
        }
        out[p + 3] = Math.round(Math.min(0.72, a * 0.72) * 255);
      }
    }
    ctx.putImageData(imgData, bounds.minX, bounds.minY);
  }

  function buildNormalStrokeDataUrl() {
    if (!strokeDelta || !strokeCov || !bounds || bounds.maxX < bounds.minX) return null;
    const pad = 20;
    const x0 = Math.max(0, bounds.minX - pad);
    const y0 = Math.max(0, bounds.minY - pad);
    const x1 = Math.min(w - 1, bounds.maxX + pad);
    const y1 = Math.min(h - 1, bounds.maxY + pad);
    const bw = x1 - x0 + 1;
    const bh = y1 - y0 + 1;
    if (bw < 4 || bh < 4) return null;

    // 构造中灰平底局部高度图（避免掩膜裁边破坏软边斜坡），求导后再赋精准笔刷覆盖 Alpha
    const rgba = new Uint8ClampedArray(bw * bh * 4);
    let anyActive = false;
    for (let y = 0; y < bh; y++) {
      const sy = y0 + y;
      for (let x = 0; x < bw; x++) {
        const sIdx = sy * w + (x0 + x);
        const p = (y * bw + x) * 4;
        const d = strokeDelta[sIdx];
        const hv = Math.max(0, Math.min(255, Math.round(128 + d * 127)));
        rgba[p] = rgba[p + 1] = rgba[p + 2] = hv;
        rgba[p + 3] = 255;
        if (strokeCov[sIdx] > 0.02) anyActive = true;
      }
    }
    if (!anyActive) return null;

    const norm = synthesizeMultiFreqNormalPixels(rgba, bw, bh, {
      strength: st.strength,
      fine: 1.0,
      medium: 1.0,
      broad: 0.75,
      invert: false,
      flipY: false,
    });
    for (let y = 0; y < bh; y++) {
      const sy = y0 + y;
      for (let x = 0; x < bw; x++) {
        const sIdx = sy * w + (x0 + x);
        const p = (y * bw + x) * 4;
        norm.data[p + 3] = Math.round(Math.min(1, strokeCov[sIdx]) * 255);
      }
    }

    const full = Object.assign(document.createElement('canvas'), { width: w, height: h });
    const patch = Object.assign(document.createElement('canvas'), { width: bw, height: bh });
    try {
      patch.getContext('2d').putImageData(new ImageData(norm.data, bw, bh), 0, 0);
      full.getContext('2d').drawImage(patch, x0, y0);
      return full.toDataURL('image/png');
    } finally {
      patch.width = patch.height = full.width = full.height = 0;
    }
  }

  function cursorAt(e) {
    const p = local(e);
    cursor.style.width = cursor.style.height = st.size + 'px';
    cursor.style.left = (p.x - st.size / 2) + 'px';
    cursor.style.top = (p.y - st.size / 2) + 'px';
    cursor.dataset.mode = st.mode === 'carve' ? 'erase' : 'paint';
  }

  let activeStamp = null;
  let lastStampPt = null;

  view.addEventListener('pointerdown', e => {
    if (!st.enabled || st.orbitHeld || e.button !== 0) return;
    e.preventDefault();
    view.setPointerCapture(e.pointerId);
    strokeDelta = new Float32Array(w * h);
    strokeCov = new Float32Array(w * h);
    bounds = { minX: w, minY: h, maxX: -1, maxY: -1 };
    const meta = currentPresetMeta();
    activeStamp = (st.preset === 'custom' && customStamp)
      ? customStamp
      : buildProceduralStamp(meta.id, seed++, st.hardness);
    st.painting = true;
    const p = local(e);
    const rotRad = (st.angle * Math.PI) / 180;
    stampAt(p, activeStamp, rotRad);
    lastStampPt = p;
    st.last = p;
    drawPreview();
  });

  view.addEventListener('pointermove', e => {
    cursorAt(e);
    if (!st.painting || !activeStamp) return;
    const meta = currentPresetMeta();
    const p = local(e);
    if (meta.isStamp) {
      st.last = p;
      return;
    }
    const stepPx = Math.max(4, st.size * (meta.spacing || 0.25));
    const dx = p.x - lastStampPt.x;
    const dy = p.y - lastStampPt.y;
    const dist = Math.hypot(dx, dy);
    if (dist >= stepPx) {
      const steps = Math.floor(dist / stepPx);
      const baseRot = (st.angle * Math.PI) / 180;
      const moveAngle = Math.atan2(dy, dx);
      for (let i = 1; i <= steps; i++) {
        const t = (i * stepPx) / dist;
        const pt = { x: lastStampPt.x + dx * t, y: lastStampPt.y + dy * t };
        const rot = meta.id === 'crack' || meta.id === 'wood' ? baseRot + moveAngle - Math.PI * 0.5 : baseRot;
        stampAt(pt, activeStamp, rot);
        lastStampPt = pt;
      }
      drawPreview();
    }
    st.last = p;
  });

  const end = async () => {
    if (!st.painting) return;
    st.painting = false;
    const meta = currentPresetMeta();
    const img = buildNormalStrokeDataUrl();
    strokeDelta = null;
    strokeCov = null;
    bounds = null;
    activeStamp = null;
    view.getContext('2d').clearRect(0, 0, w, h);
    if (img) {
      view.classList.add('busy');
      try {
        const modeText = st.mode === 'carve' ? '凹刻' : '凸起';
        await onStroke({ image: img, aspect: w / h, label: `${meta.label}·${modeText}` });
      } finally {
        view.classList.remove('busy');
      }
    }
    onChange();
  };

  view.addEventListener('pointerup', end);
  view.addEventListener('pointercancel', end);
  view.addEventListener('pointerenter', () => { cursor.hidden = !st.enabled; });
  view.addEventListener('pointerleave', () => { cursor.hidden = true; });

  const onKeyDown = e => {
    if (!st.enabled || e.target.closest?.('input,textarea,select')) return;
    if (e.code === 'Space') { st.orbitHeld = true; view.classList.add('orbit'); setOrbit(true); e.preventDefault(); }
    else if (e.key === '[') { st.size = Math.max(12, Math.round(st.size * 0.8)); onChange(); e.preventDefault(); }
    else if (e.key === ']') { st.size = Math.min(480, Math.round(st.size * 1.25)); onChange(); e.preventDefault(); }
    else if (e.key.toLowerCase() === 'x') { st.mode = st.mode === 'raise' ? 'carve' : 'raise'; onChange(); e.preventDefault(); }
  };
  const onKeyUp = e => {
    if (!st.enabled || e.target.closest?.('input,textarea,select')) return;
    if (e.code === 'Space') { st.orbitHeld = false; view.classList.remove('orbit'); setOrbit(false); e.preventDefault(); }
  };
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);

  return {
    get state() { return { ...st, hasCustom: !!customStamp }; },
    set(patch) { Object.assign(st, patch); onChange(); },
    async setCustomAlpha(dataUrl, name = '自定义印章') {
      customStamp = await loadCustomStampFromUrl(dataUrl);
      st.preset = 'custom';
      st.customName = name;
      onChange();
    },
    setEnabled(on) {
      st.enabled = !!on;
      st.orbitHeld = false;
      view.classList.toggle('active', st.enabled);
      view.classList.remove('orbit');
      cursor.hidden = !st.enabled;
      setOrbit(!st.enabled);
      onChange();
    },
    destroy() {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      view.remove();
      cursor.remove();
    },
  };
}
