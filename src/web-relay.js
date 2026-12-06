/**
 * 免 API 网页接力工具模块：
 * 负责编排无光基准视角图、主/辅参考图与严格对齐提示词的网页端接力清单，
 * 并封装跨浏览器的图片/文本剪贴板读写辅助函数。
 */

import { buildGenerationPrompt } from './generation-prompts.js';

/**
 * 构建网页端接力素材列表：第 1 张固定为 1536×1536 无光基准视角图，第 2 张起按主参考优先顺序排列。
 * @param {object} [options]
 * @param {string} [options.viewportImage] 视角基准图 DataURL
 * @param {boolean} [options.transparentViewport] 是否使用透明底 PNG 视角基准图
 * @param {Array<{ id?: string, name?: string, role?: string, dataUrl: string }>} [options.references] 已按主参考排序的参考图列表
 * @param {Record<string, string>} [options.roleMap] 角色中文名称映射表
 * @returns {Array<{ index: number, kind: 'viewport'|'reference', badge: string, title: string, roleLabel: string, dataUrl: string, fileName: string, isPrimary: boolean }>}
 */
export function buildWebRelayItems({ viewportImage = '', transparentViewport = false, stripTexture = false, tightOrtho = false, depthImage = '', normalImage = '', references = [], roleMap = {}, fromColorMap = false } = {}) {
  const items = [];
  if (viewportImage) {
    const orthoTag = tightOrtho ? ' · 正交紧裁切' : '';
    items.push({
      index: 1,
      kind: 'viewport',
      badge: fromColorMap ? '图 1 · 已上色颜色基准' : '图 1 · 必发视角基准',
      title: fromColorMap
        ? `已上色透明底颜色视图${orthoTag} (1536×1536 PNG)`
        : (transparentViewport
          ? (stripTexture ? `纯雕塑透明底视角图${orthoTag} (1536×1536 PNG)` : `透明底无光视角图${orthoTag} (1536×1536 PNG)`)
          : `无光基准视角图${orthoTag} (1536×1536)`),
      roleLabel: fromColorMap ? '待转高度图颜色视角' : '待上色模型视角',
      dataUrl: viewportImage,
      fileName: fromColorMap ? '映纹-图1-颜色视角基准.png' : '映纹-图1-视角基准.png',
      isPrimary: false,
    });
  }

  if (depthImage) {
    const idx = items.length + 1;
    items.push({
      index: idx,
      kind: 'guide',
      badge: `图 ${idx} · 几何锁 Depth`,
      title: '线性深度图 · 轮廓与五官定位 (Depth)',
      roleLabel: '几何深度锁',
      dataUrl: depthImage,
      fileName: `映纹-图${idx}-几何锁Depth.png`,
      isPrimary: false,
    });
  }

  if (normalImage) {
    const idx = items.length + 1;
    items.push({
      index: idx,
      kind: 'guide',
      badge: `图 ${idx} · 几何锁 Normal`,
      title: '视角法线图 · 立体朝向硬约束 (Normal)',
      roleLabel: '几何法线锁',
      dataUrl: normalImage,
      fileName: `映纹-图${idx}-几何锁Normal.png`,
      isPrimary: false,
    });
  }

  (references || []).forEach((ref, idx) => {
    if (!ref?.dataUrl) return;
    const roleLabel = roleMap[ref.role] || '通用';
    const isPrimary = idx === 0;
    const imageNo = items.length + 1;
    items.push({
      index: imageNo,
      kind: 'reference',
      badge: isPrimary ? `★ 图 ${imageNo} · 主参考` : `图 ${imageNo} · 辅助参考`,
      title: `${ref.name || `参考图 ${idx + 1}`}（${roleLabel}）`,
      roleLabel,
      dataUrl: ref.dataUrl,
      fileName: `映纹-图${imageNo}-${isPrimary ? '主参考' : '辅助参考'}.png`,
      isPrimary,
    });
  });

  return items;
}

/**
 * 构建适合直接粘贴到 ChatGPT / Gemini 网页端的完整对齐提示词。
 * 明确标注每张上传图的编号职责，颜色通道强约束输出真透明底 PNG，并兼容法线、自发光及几何深度/法线锁图。
 * @param {object} [options]
 * @returns {string}
 */
export function buildWebRelayPrompt({
  channel = 'color',
  normalMode = 'normal',
  extra = '',
  view = '',
  closeup = false,
  references = [],
  primaryIndex = 0,
  refOnlyActive = false,
  fromColorMap = false,
  cameraPose = null,
  guideShading = false,
  stripTexture = false,
  tightOrtho = false,
  hasDepthGuide = false,
  hasNormalGuide = false,
} = {}) {
  const depthIndex = hasDepthGuide ? 2 : -1;
  const normalIndex = hasNormalGuide ? (hasDepthGuide ? 3 : 2) : -1;
  const refStartIndex = 2 + (hasDepthGuide ? 1 : 0) + (hasNormalGuide ? 1 : 0);
  const basePrompt = buildGenerationPrompt({
    channel,
    normalMode,
    extra,
    view,
    closeup,
    references,
    primaryIndex,
    fromColorMap,
    cameraPose,
    guideShading,
    stripTexture,
    transparentBackground: channel === 'color',
    tightOrtho,
    hasDepthGuide,
    hasNormalGuide,
    depthIndex: depthIndex > 0 ? depthIndex : 2,
    normalIndex: normalIndex > 0 ? normalIndex : 3,
    refStartIndex,
  });
  const orthoClause = tightOrtho ? ' tight-cropped orthographic' : '';
  const headerLines = ['[Web Image Generation Relay — Attach images in this exact order]'];
  if (channel === 'normal' && normalMode === 'height' && fromColorMap) {
    headerLines.push(`- Image 1: The transparent-background, already-textured${orthoClause} BASE-COLOR 3D model viewport render to semantically convert into a pixel-aligned grayscale relief height map (STRICT GEOMETRY, SCALE, POSITION & SILHOUETTE LOCK).`);
  } else if (channel === 'normal' && normalMode === 'height') {
    headerLines.push(`- Image 1: The transparent-background PNG${orthoClause} 3D model viewport render to convert into a grayscale relief height map (STRICT GEOMETRY, SCALE, POSITION & SILHOUETTE LOCK).`);
  } else if (channel === 'normal') {
    headerLines.push(`- Image 1: The${orthoClause} 3D model viewport render to convert into a view-space normal map (STRICT GEOMETRY & SILHOUETTE LOCK).`);
  } else if (channel === 'emissive') {
    headerLines.push(`- Image 1: The${orthoClause} 3D model viewport render to generate an emission mask for (STRICT GEOMETRY & SILHOUETTE LOCK).`);
  } else {
    headerLines.push(`- Image 1: The transparent-background PNG${orthoClause} 3D model viewport render to repaint (STRICT GEOMETRY, SCALE, POSITION & SILHOUETTE LOCK).`);
  }

  if (hasDepthGuide) {
    headerLines.push(`- Image ${depthIndex}: Linear DEPTH control map of Image 1 (white = nearest relief, black = distant/background; lock exact 3D contours, nose projection, eye depth & silhouette).`);
  }
  if (hasNormalGuide) {
    headerLines.push(`- Image ${normalIndex}: View-space NORMAL control map of Image 1 (RGB surface orientation; lock exact brow, eyelid, nostril, lip & cheek surface angles).`);
  }

  if (references.length === 1) {
    headerLines.push(`- Image ${refStartIndex}: The PRIMARY appearance reference.`);
  } else if (references.length > 1) {
    const pIdx = (primaryIndex >= 0 && primaryIndex < references.length) ? primaryIndex : 0;
    references.forEach((r, i) => {
      const roleDesc = r?.role && r.role !== 'auto' ? `${r.role} reference` : 'appearance reference';
      headerLines.push(`- Image ${i + refStartIndex}: ${i === pIdx ? 'PRIMARY ' : 'Secondary '}${roleDesc}.`);
    });
    if (refOnlyActive) {
      headerLines.push('(Only the selected primary reference is attached for this request.)');
    }
  }

  let footer;
  if (channel === 'normal' && normalMode === 'height') {
    footer = "WEB RELAY OUTPUT RULE: Output a single 1:1 square grayscale PNG image with a TRUE TRANSPARENT BACKGROUND (alpha = 0 outside the model silhouette AND inside any cutouts/holes such as eye sockets or mouth openings). Do NOT draw a grey/white backdrop or fake checkerboard pattern. Inside the silhouette encode pure grayscale surface relief ONLY (white=raised carving, mid-grey=neutral, black=recessed groove; ignore flat paint color differences), matching Image 1's exact framing, scale, position and silhouette, with no color, text, borders or multi-view collage.";
  } else if (channel === 'normal') {
    footer = "WEB RELAY OUTPUT RULE: Output a single 1:1 square PNG image matching Image 1's exact framing, silhouette and flat neutral background RGB(128,128,255) outside the model, with no text, borders, captions or multi-view collage.";
  } else if (channel === 'emissive') {
    footer = "WEB RELAY OUTPUT RULE: Output a single 1:1 square PNG image matching Image 1's exact framing, silhouette and pure black background (#000000) outside glowing areas, with no text, borders, captions or multi-view collage.";
  } else {
    footer = "WEB RELAY OUTPUT RULE: Output a single 1:1 square PNG image with a TRUE TRANSPARENT BACKGROUND (alpha = 0 outside the model silhouette AND inside any cutouts/holes such as eye sockets or mouth openings). Do NOT render a grey/white backdrop or fake checkerboard pattern. Match Image 1's exact framing, scale, position and silhouette, with no text, borders, captions or multi-view collage.";
  }
  return `${headerLines.join('\n')}\n\n${basePrompt}\n${footer}`;
}

/**
 * 将任意格式图片 DataURL 统一转码为 PNG Blob（满足浏览器剪贴板 ClipboardItem 仅接受 image/png 的限制）。
 * @param {string} dataUrl
 * @returns {Promise<Blob>}
 */
export async function dataUrlToPngBlob(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') {
    throw new Error('无效的图片数据。');
  }
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('图片解码失败，无法转换格式。'));
    el.src = dataUrl;
  });
  const w = img.naturalWidth || img.width || 1;
  const h = img.naturalHeight || img.height || 1;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.width = canvas.height = 0;
    throw new Error('无法创建画布上下文转换图片。');
  }
  ctx.drawImage(img, 0, 0, w, h);
  try {
    const blob = await new Promise(resolve => canvas.toBlob(b => resolve(b), 'image/png'));
    if (!blob) throw new Error('PNG 编码失败。');
    return blob;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

/**
 * 将图片写入系统剪贴板，供用户直接 Ctrl/Cmd + V 粘贴到网页端。
 * @param {string} dataUrl
 */
export async function copyImageDataUrlToClipboard(dataUrl) {
  if (!navigator?.clipboard?.write || typeof ClipboardItem === 'undefined') {
    throw new Error('当前浏览器不支持直接写入剪贴板图片。');
  }
  try {
    const pngBlob = await dataUrlToPngBlob(dataUrl);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
  } catch {
    // 兼容 Safari 严格的用户手势窗口，尝试以 Promise 形式创建 ClipboardItem
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': dataUrlToPngBlob(dataUrl) })]);
  }
}

/**
 * 将文本写入系统剪贴板（带隐藏 textarea 降级，兼容非 HTTPS 或老版本内核）。
 * @param {string} text
 */
export async function copyTextToClipboard(text) {
  const value = String(text ?? '');
  if (navigator?.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {
      // 回退 execCommand
    }
  }
  const area = document.createElement('textarea');
  area.value = value;
  area.setAttribute('readonly', '');
  area.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0';
  document.body.append(area);
  area.select();
  const ok = document.execCommand?.('copy');
  area.remove();
  if (!ok) throw new Error('浏览器禁止写入剪贴板，请手动全选复制。');
}

/**
 * 从 paste 事件提取首张剪贴板图片文件或 Blob。
 * @param {ClipboardEvent} event
 * @returns {File|Blob|null}
 */
export function readImageFileFromClipboardEvent(event) {
  const items = event?.clipboardData?.items || [];
  for (const item of items) {
    if (item?.kind === 'file' && item.type?.startsWith('image/')) {
      const file = item.getAsFile?.();
      if (file) return file;
    }
  }
  const files = event?.clipboardData?.files || [];
  for (const file of files) {
    if (file?.type?.startsWith('image/')) return file;
  }
  return null;
}

/**
 * 主动读取系统剪贴板里的最新图片 Blob。
 * @returns {Promise<Blob>}
 */
export async function readImageBlobFromSystemClipboard() {
  if (!navigator?.clipboard?.read) {
    throw new Error('当前浏览器不支持按钮读取剪贴板，请直接按 Cmd/Ctrl + V 粘贴或拖入图片。');
  }
  const items = await navigator.clipboard.read();
  for (const item of items || []) {
    const imgType = item?.types?.find(t => t.startsWith('image/'));
    if (imgType) {
      return item.getType(imgType);
    }
  }
  throw new Error('剪贴板里没有检测到图片，请先在 ChatGPT / Gemini 对生成图点「复制图片」。');
}
