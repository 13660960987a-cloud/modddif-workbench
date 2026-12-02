/**
 * 3D 视口法线局部蒙版画笔：
 * 直接在 3D 模型表面擦除（抹平平面衣纹印花）或恢复（只刷出要立体的刺绣与金属件），
 * 抬笔生成屏幕空间纯白 Alpha 遮罩图，由场景引擎以非破坏性方式投影写入选中法线图层的蒙版。
 */
export function createLayerMaskBrush({ host, onStroke, onChange = () => {}, setOrbit = () => {} }) {
  const view = Object.assign(document.createElement('canvas'), { className: 'orm-brush-canvas' });
  const cursor = Object.assign(document.createElement('div'), { className: 'brush-cursor' });
  cursor.hidden = true;
  host.append(view, cursor);

  const st = {
    enabled: false,
    mode: 'erase',
    size: 72,
    hardness: 0.35,
    flow: 0.85,
    painting: false,
    last: null,
    orbitHeld: false,
  };
  let stroke = null, sctx = null, w = 1, h = 1;

  const resize = () => {
    const r = host.getBoundingClientRect();
    w = view.width = Math.max(1, Math.round(r.width));
    h = view.height = Math.max(1, Math.round(r.height));
  };
  new ResizeObserver(resize).observe(host);
  resize();

  const local = e => {
    const r = host.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  function stamp(p) {
    const r = st.size / 2;
    const g = sctx.createRadialGradient(p.x, p.y, r * st.hardness, p.x, p.y, r);
    g.addColorStop(0, `rgba(255,255,255,${st.flow})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    sctx.fillStyle = g;
    sctx.beginPath();
    sctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    sctx.fill();
  }

  function line(a, b) {
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.max(1, Math.ceil(d / Math.max(1, st.size / 6)));
    for (let i = 1; i <= n; i++) {
      stamp({ x: a.x + (b.x - a.x) * i / n, y: a.y + (b.y - a.y) * i / n });
    }
  }

  function preview() {
    const v = view.getContext('2d');
    v.clearRect(0, 0, w, h);
    if (!stroke) return;
    v.globalAlpha = 0.55;
    v.drawImage(stroke, 0, 0);
    v.globalCompositeOperation = 'source-in';
    v.fillStyle = st.mode === 'erase' ? '#f08a7a' : '#35d0ba';
    v.fillRect(0, 0, w, h);
    v.globalCompositeOperation = 'source-over';
    v.globalAlpha = 1;
  }

  /** 将当前笔触导出为纯白 Alpha 遮罩 PNG DataURL。 */
  function buildImage() {
    const sd = sctx.getImageData(0, 0, w, h).data;
    const out = Object.assign(document.createElement('canvas'), { width: w, height: h });
    const ox = out.getContext('2d');
    const od = ox.createImageData(w, h);
    const o = od.data;
    let any = 0;
    for (let q = 0; q < o.length; q += 4) {
      const a = sd[q + 3];
      if (!a) continue;
      o[q] = o[q + 1] = o[q + 2] = 255;
      o[q + 3] = a;
      any++;
    }
    ox.putImageData(od, 0, 0);
    const url = any ? out.toDataURL('image/png') : null;
    out.width = out.height = 0;
    return url;
  }

  function cursorAt(e) {
    const p = local(e);
    cursor.style.width = cursor.style.height = st.size + 'px';
    cursor.style.left = (p.x - st.size / 2) + 'px';
    cursor.style.top = (p.y - st.size / 2) + 'px';
    cursor.dataset.mode = st.mode;
  }

  view.addEventListener('pointerdown', e => {
    if (!st.enabled || st.orbitHeld || e.button !== 0) return;
    e.preventDefault();
    view.setPointerCapture(e.pointerId);
    stroke = Object.assign(document.createElement('canvas'), { width: w, height: h });
    sctx = stroke.getContext('2d');
    st.painting = true;
    const p = local(e);
    stamp(p);
    st.last = p;
    preview();
  });

  view.addEventListener('pointermove', e => {
    cursorAt(e);
    if (!st.painting) return;
    const p = local(e);
    line(st.last, p);
    st.last = p;
    preview();
  });

  const end = async () => {
    if (!st.painting) return;
    st.painting = false;
    const img = buildImage();
    const mode = st.mode;
    stroke = null;
    sctx = null;
    if (img) {
      view.classList.add('busy');
      try {
        await onStroke({ image: img, mode, aspect: w / h });
      } finally {
        view.classList.remove('busy');
      }
    }
    preview();
    onChange();
  };
  view.addEventListener('pointerup', end);
  view.addEventListener('pointercancel', end);
  view.addEventListener('pointerenter', () => { cursor.hidden = !st.enabled; });
  view.addEventListener('pointerleave', () => { cursor.hidden = true; });

  const key = (e, down) => {
    if (!st.enabled || e.target.closest?.('input,textarea,select')) return;
    if (e.code === 'Space') {
      st.orbitHeld = down;
      view.classList.toggle('orbit', down);
      setOrbit(down);
      e.preventDefault();
    } else if (down && e.key === '[') {
      st.size = Math.max(10, st.size * 0.8);
      onChange();
      e.preventDefault();
    } else if (down && e.key === ']') {
      st.size = Math.min(320, st.size * 1.25);
      onChange();
      e.preventDefault();
    } else if (down && e.key.toLowerCase() === 'x') {
      st.mode = st.mode === 'erase' ? 'paint' : 'erase';
      onChange();
      e.preventDefault();
    }
  };
  window.addEventListener('keydown', e => key(e, true), true);
  window.addEventListener('keyup', e => key(e, false), true);

  return {
    get state() { return { ...st }; },
    set(patch) { Object.assign(st, patch); onChange(); },
    setEnabled(on) {
      st.enabled = on;
      view.classList.toggle('active', on);
      cursor.hidden = true;
      setOrbit(!on);
      onChange();
    },
    destroy() { view.remove(); cursor.remove(); },
  };
}
