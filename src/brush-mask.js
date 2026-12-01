// 局部涂选投射蒙版：在锁定生成预览之上涂抹选择要烘焙的区域。
// 内部 mask 使用黑白灰度记录（白色=投射，黑色=保留原样），确保与烘焙导出 100% 像素对齐。

/**
 * 将灰度蒙版像素渲染为清晰的双色遮罩与选区边界描边，供视口叠加与单测复用。
 * @param {Uint8ClampedArray|Uint8Array} maskData 蒙版 RGBA 数据（读取 R 通道 0..255）
 * @param {Uint8ClampedArray|Uint8Array} outData 输出视图叠加层 RGBA 数据
 * @param {number} width 画布宽度
 * @param {number} height 画布高度
 */
export function renderMaskOverlayPixels(maskData, outData, width, height) {
  const row = width * 4;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * row + x * 4;
      const m = maskData[p];
      const v = m / 255;
      const inv = 1 - v;

      // 未涂选区域：明显的半透明暗红遮罩 (220, 48, 48, 0.46) 表示“保持原样”
      // 已涂选区域：清透青绿荧光高亮 (74, 240, 178, 0.24) 表示“待投射留印”
      let r = Math.round(220 * inv + 74 * v);
      let g = Math.round(48 * inv + 240 * v);
      let b = Math.round(48 * inv + 178 * v);
      let a = Math.round(117 * inv + 61 * v);

      // 选区外边界亮青色描边，形成清晰的涂选轮廓线
      if (m >= 128) {
        const isEdge =
          (x > 0 && maskData[p - 4] < 128) ||
          (x + 1 < width && maskData[p + 4] < 128) ||
          (y > 0 && maskData[p - row] < 128) ||
          (y + 1 < height && maskData[p + row] < 128);
        if (isEdge) {
          r = 110;
          g = 255;
          b = 200;
          a = 242;
        }
      }

      outData[p] = r;
      outData[p + 1] = g;
      outData[p + 2] = b;
      outData[p + 3] = a;
    }
  }
}

export function createBrushMask({ overlay, image, onChange = () => {} }) {
  const W = 1024, H = 1024;
  const PW = 256, PH = 256;
  const mask = Object.assign(document.createElement('canvas'), { width: W, height: H });
  const mctx = mask.getContext('2d');
  const view = Object.assign(document.createElement('canvas'), { className: 'brush-canvas' });
  const cursor = Object.assign(document.createElement('div'), { className: 'brush-cursor', hidden: true });
  overlay.append(view, cursor);

  // 复用离屏缓存，避免每次鼠标移动分配大画布引起内存抖动
  const previewMask = Object.assign(document.createElement('canvas'), { width: PW, height: PH });
  const pmCtx = previewMask.getContext('2d', { willReadFrequently: true });
  const previewOut = Object.assign(document.createElement('canvas'), { width: PW, height: PH });
  const poCtx = previewOut.getContext('2d');
  const previewOutImg = poCtx.createImageData(PW, PH);
  const statCanvas = Object.assign(document.createElement('canvas'), { width: 64, height: 64 });
  const statCtx = statCanvas.getContext('2d', { willReadFrequently: true });

  const state = { enabled: false, mode: 'paint', size: 60, hardness: .6, painting: false, last: null, dirty: false };
  const history = [];
  let rafId = 0;

  function scheduleRedraw() {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      redraw();
    });
  }

  function reset(fill) { mctx.globalCompositeOperation = 'source-over'; mctx.fillStyle = fill ? '#fff' : '#000'; mctx.fillRect(0, 0, W, H); state.dirty = !fill; redraw(); onChange(); }
  reset(false); state.dirty = false;

  // 叠加层使用 object-fit: contain，指针与蒙版统一映射到图片真实显示区域
  function imageRect() {
    const r = overlay.getBoundingClientRect(), iw = image.naturalWidth || 1, ih = image.naturalHeight || 1;
    const s = Math.min(r.width / iw, r.height / ih), w = iw * s, h = ih * s;
    return { left: r.left + (r.width - w) / 2, top: r.top + (r.height - h) / 2, width: w, height: h, scale: s };
  }
  function toMask(e) {
    const r = imageRect();
    const rw = Math.max(r.width, 1e-4), rh = Math.max(r.height, 1e-4);
    return { x: (e.clientX - r.left) / rw * W, y: (e.clientY - r.top) / rh * H, r };
  }
  function maskRadius() {
    const ir = imageRect();
    const scale = Math.max(ir.scale, 1e-4);
    return Math.max(1, state.size / 2 / scale * (W / (image.naturalWidth || W)));
  }
  function redraw() {
    const r = overlay.getBoundingClientRect();
    const nextW = Math.max(1, Math.round(r.width)), nextH = Math.max(1, Math.round(r.height));
    // 仅在尺寸真正变化时重置画布属性，避免每次重绘触发 GPU 纹理重分配卡顿
    if (view.width !== nextW || view.height !== nextH) {
      view.width = nextW;
      view.height = nextH;
    }
    const v = view.getContext('2d'); v.clearRect(0, 0, view.width, view.height);
    if (!state.enabled && !state.dirty) return;
    const ir = imageRect();
    if (ir.width <= 0 || ir.height <= 0) return;

    // 关键修复：从 mask 红通道直接合成红(未涂)/青绿(已涂)+亮青边界，不再误用 destination-out 读取全 255 Alpha
    pmCtx.clearRect(0, 0, PW, PH);
    pmCtx.drawImage(mask, 0, 0, PW, PH);
    const md = pmCtx.getImageData(0, 0, PW, PH).data;
    renderMaskOverlayPixels(md, previewOutImg.data, PW, PH);
    poCtx.putImageData(previewOutImg, 0, 0);
    v.imageSmoothingEnabled = true;
    v.drawImage(previewOut, ir.left - r.left, ir.top - r.top, ir.width, ir.height);
  }
  function stamp(p) {
    const radius = maskRadius();
    const g = mctx.createRadialGradient(p.x, p.y, radius * state.hardness, p.x, p.y, radius);
    const c = state.mode === 'paint' ? '255,255,255' : '0,0,0';
    g.addColorStop(0, `rgba(${c},1)`); g.addColorStop(1, `rgba(${c},0)`);
    mctx.globalCompositeOperation = 'source-over'; mctx.fillStyle = g; mctx.beginPath(); mctx.arc(p.x, p.y, radius, 0, Math.PI * 2); mctx.fill();
  }
  function line(a, b) {
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    const step = Math.max(1, maskRadius() * 0.25);
    const n = Math.max(1, Math.ceil(d / step));
    for (let i = 1; i <= n; i++) stamp({ x: a.x + (b.x - a.x) * i / n, y: a.y + (b.y - a.y) * i / n });
  }
  function moveCursor(e) { const r = overlay.getBoundingClientRect(); cursor.style.width = cursor.style.height = state.size + 'px'; cursor.style.left = (e.clientX - r.left - state.size / 2) + 'px'; cursor.style.top = (e.clientY - r.top - state.size / 2) + 'px'; cursor.dataset.mode = state.mode; }

  view.addEventListener('pointerdown', e => {
    if (!state.enabled || e.button !== 0) return;
    e.preventDefault(); view.setPointerCapture(e.pointerId);
    history.push(mctx.getImageData(0, 0, W, H)); if (history.length > 15) history.shift();
    state.painting = true; state.dirty = true; const p = toMask(e); stamp(p); state.last = p; redraw();
  });
  view.addEventListener('pointermove', e => { moveCursor(e); if (!state.painting) return; const p = toMask(e); line(state.last, p); state.last = p; scheduleRedraw(); });
  const end = () => { if (state.painting) { state.painting = false; redraw(); onChange(); } };
  view.addEventListener('pointerup', end); view.addEventListener('pointercancel', end);
  view.addEventListener('pointerleave', () => { cursor.hidden = true; end(); });
  view.addEventListener('pointerenter', () => { cursor.hidden = !state.enabled; });
  // [ 和 ] 调整笔刷大小；X 切换画笔/橡皮
  const onKeyDown = e => {
    if (!state.enabled || e.target.closest?.('input,textarea,select')) return;
    if (e.key === '[') { state.size = Math.max(6, state.size * .8); onChange(); }
    else if (e.key === ']') { state.size = Math.min(600, state.size * 1.25); onChange(); }
    else if (e.key.toLowerCase() === 'x') { state.mode = state.mode === 'paint' ? 'erase' : 'paint'; onChange(); }
    else return;
    e.preventDefault(); e.stopPropagation(); cursor.style.width = cursor.style.height = state.size + 'px'; cursor.dataset.mode = state.mode;
  };
  window.addEventListener('keydown', onKeyDown, true);
  const ro = new ResizeObserver(scheduleRedraw);
  ro.observe(overlay);

  return {
    get state() { return { ...state }; },
    setEnabled(on) { state.enabled = on; view.classList.toggle('active', on); cursor.hidden = !on; redraw(); onChange(); },
    setMode(m) { state.mode = m; cursor.dataset.mode = m; onChange(); },
    setSize(px) { state.size = px; onChange(); },
    setHardness(h) { state.hardness = h; },
    fillAll() { history.push(mctx.getImageData(0, 0, W, H)); reset(true); },
    clear() { history.push(mctx.getImageData(0, 0, W, H)); reset(false); },
    invert() { history.push(mctx.getImageData(0, 0, W, H)); const d = mctx.getImageData(0, 0, W, H); for (let i = 0; i < d.data.length; i += 4) { const v = 255 - d.data[i]; d.data[i] = d.data[i + 1] = d.data[i + 2] = v; } mctx.putImageData(d, 0, 0); state.dirty = true; redraw(); onChange(); },
    undo() { const d = history.pop(); if (!d) return false; mctx.putImageData(d, 0, 0); redraw(); onChange(); return true; },
    /** 待投射区域占比 (0–1)。 */
    coverage() {
      statCtx.clearRect(0, 0, 64, 64);
      statCtx.drawImage(mask, 0, 0, 64, 64);
      const p = statCtx.getImageData(0, 0, 64, 64).data;
      let t = 0;
      for (let i = 0; i < p.length; i += 4) t += p[i];
      return t / (64 * 64 * 255);
    },
    isActive() { return state.dirty; },
    /** 将蒙版亮度写入待投射图片 Alpha 通道（保持原图分辨率像素级对齐）。 */
    async apply(url) {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('无法读取待投射图片。')); i.src = url; });
      const c = Object.assign(document.createElement('canvas'), { width: img.naturalWidth, height: img.naturalHeight }), x = c.getContext('2d');
      x.drawImage(img, 0, 0); x.globalCompositeOperation = 'destination-in';
      const a = Object.assign(document.createElement('canvas'), { width: W, height: H }), ax = a.getContext('2d'), md = mctx.getImageData(0, 0, W, H);
      for (let i = 0; i < md.data.length; i += 4) { md.data[i + 3] = md.data[i]; md.data[i] = md.data[i + 1] = md.data[i + 2] = 255; }
      ax.putImageData(md, 0, 0); x.drawImage(a, 0, 0, c.width, c.height);
      const out = c.toDataURL('image/png'); c.width = c.height = a.width = a.height = 0; return out;
    },
    destroy() {
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      history.length = 0;
      window.removeEventListener('keydown', onKeyDown, true);
      ro.disconnect();
      view.remove(); cursor.remove();
      mask.width = mask.height = previewMask.width = previewMask.height = previewOut.width = previewOut.height = statCanvas.width = statCanvas.height = 0;
    },
  };
}
