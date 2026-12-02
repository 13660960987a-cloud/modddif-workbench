/**
 * 2D UV 贴图蒙版精修编辑器组件：
 * 与左侧 3D 视口联动，提供滚轮缩放、空格/右键拖拽平移、点选 UV 岛整块擦除/恢复（含悬停高亮预览）
 * 以及 2D 柔边画笔涂刷，所有更改实时映射并同步至 3D 模型表面。
 */

import { drawUvBrushMaskStroke } from './uv-islands.js';
import { t } from './i18n.js';

export function createUvMaskEditor({
  pane,
  canvas,
  tipEl = null,
  onApplyIsland = async () => {},
  onPaintStroke = async () => {},
  onStateChange = () => {},
}) {
  const st = {
    zoom: 1,
    panX: 0,
    panY: 0,
    tool: 'island',      // 'island' | 'brush'
    mode: 'erase',       // 'erase' | 'paint'
    base: 'color',       // 'color' | 'normal'
    showWire: true,
    size: 44,            // 屏幕直径（px）
    hardness: 0.35,
    flow: 0.9,
    hoverIsland: -1,
    cursorX: -1,
    cursorY: -1,
    cursorOnCanvas: false,
    painting: false,
    panning: false,
    spaceHeld: false,
  };

  let ctxData = null;
  let maskOverlayCanvas = null;
  let hoverOverlayCanvas = null;
  let hoverBuiltKey = '';
  let draftMaskCanvas = null;
  let draftOverlayCanvas = null;
  let strokePoints = [];
  let panStart = null;
  let resizeObserver = null;
  let destroyed = false;

  const createCanvas = size => Object.assign(document.createElement('canvas'), { width: size, height: size });

  function getLayout() {
    const rect = canvas.getBoundingClientRect();
    const vw = Math.max(1, rect.width);
    const vh = Math.max(1, rect.height);
    const baseDrawSize = Math.max(48, Math.min(vw, vh) - 24);
    const drawSize = baseDrawSize * st.zoom;
    const originX = (vw - drawSize) / 2 + st.panX;
    const originY = (vh - drawSize) / 2 + st.panY;
    return { rect, vw, vh, baseDrawSize, drawSize, originX, originY };
  }

  function clientToUv(clientX, clientY) {
    const layout = getLayout();
    const lx = clientX - layout.rect.left;
    const ly = clientY - layout.rect.top;
    const u = (lx - layout.originX) / layout.drawSize;
    const v = (ly - layout.originY) / layout.drawSize;
    const inside = u >= 0 && u <= 1 && v >= 0 && v <= 1;
    const S = ctxData?.islandData?.size || ctxData?.maskCanvas?.width || 1024;
    const cx = Math.max(0, Math.min(S - 1, Math.floor(u * S)));
    const cy = Math.max(0, Math.min(S - 1, Math.floor((ctxData?.uvDown ? (1 - v) : v) * S)));
    const islandId = (inside && ctxData?.islandData?.map)
      ? ctxData.islandData.map[cy * S + cx]
      : -1;
    return { lx, ly, u, v, inside, cx, cy, islandId, layout };
  }

  /** 将 alpha 蒙版图渲染为易于辨识的半透明珊瑚红遮罩缓冲（红罩 = 已抹平退回原法线）。 */
  function buildRedOverlay(sourceMaskCanvas, targetCanvas = null) {
    if (!sourceMaskCanvas) return null;
    const S = sourceMaskCanvas.width;
    const out = targetCanvas && targetCanvas.width === S ? targetCanvas : createCanvas(S);
    const sctx = sourceMaskCanvas.getContext('2d', { willReadFrequently: true });
    const src = sctx.getImageData(0, 0, S, S).data;
    const octx = out.getContext('2d');
    const dstImg = octx.createImageData(S, S);
    const dst = dstImg.data;
    for (let p = 0; p < src.length; p += 4) {
      const a = src[p + 3];
      if (a >= 254) continue;
      dst[p] = 242;
      dst[p + 1] = 88;
      dst[p + 2] = 68;
      dst[p + 3] = Math.round(((255 - a) / 255) * 155);
    }
    octx.putImageData(dstImg, 0, 0);
    return out;
  }

  function ensureHoverOverlay() {
    if (st.tool !== 'island' || st.hoverIsland < 0 || !ctxData?.islandData?.map) {
      hoverBuiltKey = '';
      return;
    }
    const key = `${ctxData.activeKey}:${st.hoverIsland}:${st.mode}`;
    if (key === hoverBuiltKey && hoverOverlayCanvas) return;
    const S = ctxData.islandData.size;
    if (!hoverOverlayCanvas || hoverOverlayCanvas.width !== S) {
      hoverOverlayCanvas = createCanvas(S);
    }
    const hctx = hoverOverlayCanvas.getContext('2d');
    const img = hctx.createImageData(S, S);
    const d = img.data;
    const map = ctxData.islandData.map;
    const targetId = st.hoverIsland;
    const isErase = st.mode === 'erase';
    const cr = isErase ? 245 : 53;
    const cg = isErase ? 116 : 208;
    const cb = isErase ? 84 : 186;
    for (let i = 0; i < map.length; i++) {
      if (map[i] !== targetId) continue;
      const q = i * 4;
      d[q] = cr;
      d[q + 1] = cg;
      d[q + 2] = cb;
      d[q + 3] = 118;
    }
    hctx.putImageData(img, 0, 0);
    hoverBuiltKey = key;
  }

  function updateTip() {
    if (!tipEl) return;
    if (!ctxData) {
      tipEl.hidden = true;
      return;
    }
    if (st.tool === 'island' && st.hoverIsland >= 0 && ctxData.islandData?.islands) {
      const isl = ctxData.islandData.islands[st.hoverIsland];
      const total = ctxData.islandData.size * ctxData.islandData.size;
      const pct = isl ? ((isl.pixelCount / total) * 100).toFixed(1) : '0.0';
      const actionText = st.mode === 'erase' ? '点击擦除抹平' : '点击恢复立体';
      tipEl.textContent = t(`UV 岛 #${st.hoverIsland + 1} · 面积 ${pct}% · ${actionText}`);
      tipEl.hidden = false;
      return;
    }
    if (Math.abs(st.zoom - 1) > 0.03) {
      tipEl.textContent = t(`缩放 ${Math.round(st.zoom * 100)}%`);
      tipEl.hidden = false;
      return;
    }
    tipEl.hidden = true;
  }

  function render() {
    if (destroyed || pane.hidden) return;
    const { vw, vh, drawSize, originX, originY } = getLayout();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.max(1, Math.round(vw * dpr));
    const ph = Math.max(1, Math.round(vh * dpr));
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#090a0c';
    ctx.fillRect(0, 0, vw, vh);

    if (!ctxData) {
      ctx.fillStyle = '#7c8488';
      ctx.font = '12px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(t('请先在右侧选择一个法线图层'), vw / 2, vh / 2);
      return;
    }

    // UV 底图正方形棋盘背景
    ctx.save();
    ctx.beginPath();
    ctx.rect(originX, originY, drawSize, drawSize);
    ctx.clip();

    const cell = 14;
    ctx.fillStyle = '#141619';
    ctx.fillRect(originX, originY, drawSize, drawSize);
    ctx.fillStyle = '#1a1d21';
    const xStart = Math.floor(originX / cell) * cell;
    const yStart = Math.floor(originY / cell) * cell;
    for (let y = yStart; y < originY + drawSize; y += cell) {
      for (let x = xStart; x < originX + drawSize; x += cell) {
        if (((Math.round(x / cell) + Math.round(y / cell)) & 1) === 0) {
          ctx.fillRect(x, y, cell, cell);
        }
      }
    }

    ctx.save();
    ctx.translate(originX, originY);
    if (ctxData.uvDown) {
      ctx.translate(0, drawSize);
      ctx.scale(1, -1);
    }

    const baseCanvas = st.base === 'normal' ? ctxData.normalCanvas : ctxData.colorCanvas;
    if (baseCanvas) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(baseCanvas, 0, 0, drawSize, drawSize);
    }

    const overlay = st.painting && draftOverlayCanvas ? draftOverlayCanvas : maskOverlayCanvas;
    if (overlay) {
      ctx.drawImage(overlay, 0, 0, drawSize, drawSize);
    }

    if (st.showWire && ctxData.wireframeCanvas) {
      ctx.drawImage(ctxData.wireframeCanvas, 0, 0, drawSize, drawSize);
    }

    if (st.tool === 'island' && st.hoverIsland >= 0) {
      ensureHoverOverlay();
      if (hoverOverlayCanvas) {
        ctx.drawImage(hoverOverlayCanvas, 0, 0, drawSize, drawSize);
      }
    }
    ctx.restore();
    ctx.restore();

    // UV 框外边界描边
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = 1;
    ctx.strokeRect(originX + 0.5, originY + 0.5, drawSize - 1, drawSize - 1);

    // 2D 画笔光标预览
    if (st.tool === 'brush' && st.cursorOnCanvas && !st.panning && !st.spaceHeld && st.cursorX >= 0) {
      const r = st.size / 2;
      ctx.save();
      ctx.beginPath();
      ctx.arc(st.cursorX, st.cursorY, r, 0, Math.PI * 2);
      ctx.strokeStyle = st.mode === 'erase' ? 'rgba(245, 116, 84, 0.92)' : 'rgba(53, 208, 186, 0.92)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(st.cursorX, st.cursorY, Math.max(1, r * st.hardness), 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.38)';
      ctx.lineWidth = 1;
      ctx.setLineDash([]);
      ctx.stroke();
      ctx.restore();
    }

    updateTip();
  }

  function applyDraftBrushSegment(pts) {
    if (!draftMaskCanvas || !pts.length || !ctxData) return;
    const S = draftMaskCanvas.width;
    const { drawSize } = getLayout();
    const radius = Math.max(2, ((st.size / 2) / drawSize) * S);
    const canonicalPts = pts.map(p => ({
      x: Math.max(0, Math.min(S, p.u * S)),
      y: Math.max(0, Math.min(S, (ctxData.uvDown ? (1 - p.v) : p.v) * S)),
    }));
    const mctx = draftMaskCanvas.getContext('2d', { willReadFrequently: true });
    const img = mctx.getImageData(0, 0, S, S);
    drawUvBrushMaskStroke(img.data, S, canonicalPts, {
      radius,
      hardness: st.hardness,
      flow: st.flow,
      mode: st.mode,
    });
    mctx.putImageData(img, 0, 0);
    draftOverlayCanvas = buildRedOverlay(draftMaskCanvas, draftOverlayCanvas);
  }

  function updateCursorStyle() {
    if (st.panning || st.spaceHeld) {
      canvas.style.cursor = 'grabbing';
    } else if (st.tool === 'brush') {
      canvas.style.cursor = 'none';
    } else {
      canvas.style.cursor = st.hoverIsland >= 0 ? 'pointer' : 'crosshair';
    }
  }

  canvas.addEventListener('contextmenu', e => e.preventDefault());

  canvas.addEventListener('wheel', e => {
    if (!ctxData) return;
    e.preventDefault();
    const { rect, vw, vh, baseDrawSize } = getLayout();
    const lx = e.clientX - rect.left;
    const ly = e.clientY - rect.top;
    const prevZoom = st.zoom;
    const factor = Math.exp(-e.deltaY * 0.0018);
    const nextZoom = Math.max(0.85, Math.min(12, prevZoom * factor));
    if (Math.abs(nextZoom - prevZoom) < 1e-4) return;

    const prevSize = baseDrawSize * prevZoom;
    const nextSize = baseDrawSize * nextZoom;
    const u = (lx - ((vw - prevSize) / 2 + st.panX)) / prevSize;
    const v = (ly - ((vh - prevSize) / 2 + st.panY)) / prevSize;

    st.zoom = nextZoom;
    st.panX = lx - (vw - nextSize) / 2 - u * nextSize;
    st.panY = ly - (vh - nextSize) / 2 - v * nextSize;
    render();
    onStateChange({ ...st });
  }, { passive: false });

  canvas.addEventListener('pointerdown', e => {
    if (!ctxData) return;
    if (e.button === 1 || e.button === 2 || (e.button === 0 && st.spaceHeld)) {
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      st.panning = true;
      panStart = { x: e.clientX, y: e.clientY, panX: st.panX, panY: st.panY };
      updateCursorStyle();
      render();
      return;
    }
    if (e.button !== 0) return;

    const hit = clientToUv(e.clientX, e.clientY);
    if (st.tool === 'island') {
      if (hit.inside && hit.islandId >= 0) {
        onApplyIsland({
          layerId: ctxData.layerId,
          recordKey: ctxData.activeKey,
          islandId: hit.islandId,
          mode: st.mode,
        });
      }
      return;
    }

    if (st.tool === 'brush') {
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      st.painting = true;
      st.cursorX = hit.lx;
      st.cursorY = hit.ly;
      st.cursorOnCanvas = true;
      strokePoints = [{ u: hit.u, v: hit.v }];

      if (ctxData.maskCanvas) {
        const S = ctxData.maskCanvas.width;
        if (!draftMaskCanvas || draftMaskCanvas.width !== S) draftMaskCanvas = createCanvas(S);
        const dctx = draftMaskCanvas.getContext('2d');
        dctx.clearRect(0, 0, S, S);
        dctx.drawImage(ctxData.maskCanvas, 0, 0);
        applyDraftBrushSegment([strokePoints[0]]);
      }
      render();
    }
  });

  canvas.addEventListener('pointermove', e => {
    const hit = clientToUv(e.clientX, e.clientY);
    st.cursorX = hit.lx;
    st.cursorY = hit.ly;
    st.cursorOnCanvas = true;

    if (st.panning && panStart) {
      st.panX = panStart.panX + (e.clientX - panStart.x);
      st.panY = panStart.panY + (e.clientY - panStart.y);
      render();
      return;
    }

    if (st.painting && st.tool === 'brush') {
      const prev = strokePoints[strokePoints.length - 1];
      const next = { u: hit.u, v: hit.v };
      strokePoints.push(next);
      if (prev) applyDraftBrushSegment([prev, next]);
      render();
      return;
    }

    const nextHover = st.tool === 'island' ? hit.islandId : -1;
    if (nextHover !== st.hoverIsland) {
      st.hoverIsland = nextHover;
      updateCursorStyle();
      render();
    } else if (st.tool === 'brush') {
      render();
    }
  });

  const endPointer = async () => {
    if (st.panning) {
      st.panning = false;
      panStart = null;
      updateCursorStyle();
      render();
      return;
    }
    if (st.painting) {
      st.painting = false;
      const pts = strokePoints;
      strokePoints = [];
      const { drawSize } = getLayout();
      const radiusNorm = (st.size / 2) / Math.max(1, drawSize);
      draftOverlayCanvas = null;
      if (pts.length && ctxData) {
        await onPaintStroke({
          layerId: ctxData.layerId,
          recordKey: ctxData.activeKey,
          points: pts,
          radiusNorm,
          hardness: st.hardness,
          flow: st.flow,
          mode: st.mode,
        });
      }
      render();
    }
  };

  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('pointerleave', () => {
    st.cursorOnCanvas = false;
    if (!st.painting && st.hoverIsland !== -1) {
      st.hoverIsland = -1;
      updateCursorStyle();
    }
    render();
  });

  const onKeyDown = e => {
    if (pane.hidden || e.target?.closest?.('input,textarea,select')) return;
    if (e.code === 'Space') {
      st.spaceHeld = true;
      updateCursorStyle();
      render();
      e.preventDefault();
    } else if (e.key === '[' && st.tool === 'brush') {
      st.size = Math.max(8, Math.round(st.size * 0.8));
      onStateChange({ ...st });
      render();
      e.preventDefault();
    } else if (e.key === ']' && st.tool === 'brush') {
      st.size = Math.min(200, Math.round(st.size * 1.25));
      onStateChange({ ...st });
      render();
      e.preventDefault();
    } else if (e.key.toLowerCase() === 'x') {
      st.mode = st.mode === 'erase' ? 'paint' : 'erase';
      hoverBuiltKey = '';
      onStateChange({ ...st });
      render();
      e.preventDefault();
    }
  };
  const onKeyUp = e => {
    if (e.code === 'Space' && st.spaceHeld) {
      st.spaceHeld = false;
      updateCursorStyle();
      render();
    }
  };
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);

  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => render());
    resizeObserver.observe(pane);
  }

  return {
    setContext(nextData) {
      ctxData = nextData;
      hoverBuiltKey = '';
      maskOverlayCanvas = nextData?.maskCanvas ? buildRedOverlay(nextData.maskCanvas, maskOverlayCanvas) : null;
      updateCursorStyle();
      render();
    },
    set(patch = {}) {
      Object.assign(st, patch);
      if ('mode' in patch || 'tool' in patch) hoverBuiltKey = '';
      updateCursorStyle();
      onStateChange({ ...st });
      render();
    },
    resetView() {
      st.zoom = 1;
      st.panX = 0;
      st.panY = 0;
      onStateChange({ ...st });
      render();
    },
    getState() {
      return { ...st };
    },
    render,
    destroy() {
      destroyed = true;
      resizeObserver?.disconnect();
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    },
  };
}
