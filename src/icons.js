/**
 * 工作台内联 SVG 图标集（24×24 线框风格）。
 */
export const ICONS = {
  cube: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z"/><path d="m4.3 7.7 7.7 4.5 7.7-4.5M12 12.2V21"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8" cy="9" r="1.5"/><path d="m4 17 5-5 3.5 3.5 2.5-2.5L20 18"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/>',
  wand: '<path d="m15 4 5 5M13 6l5 5M4 20 16 8M3 3l1 3 3 1-3 1-1 3-1-3-3-1 3-1 1-3Z"/>',
  settings: '<path d="M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4Z"/><path d="m19.4 15 .1.1 1.5 1.1-1.8 3-1.7-.7a8.2 8.2 0 0 1-1.9 1.1l-.3 1.8h-3.5l-.3-1.8a8.2 8.2 0 0 1-1.9-1.1l-1.7.7-1.8-3 1.5-1.1.1-.1a8.1 8.1 0 0 1 0-2l-.1-.1-1.5-1.1 1.8-3 1.7.7a8.2 8.2 0 0 1 1.9-1.1l.3-1.8h3.5l.3 1.8a8.2 8.2 0 0 1 1.9 1.1l1.7-.7 1.8 3-1.5 1.1-.1.1a8.1 8.1 0 0 1 0 2Z"/>',
  eye: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/>',
  eyeOff: '<path d="m3 3 18 18M10.6 6.2A10.8 10.8 0 0 1 12 6c6.5 0 10 6 10 6a18 18 0 0 1-3.1 3.7M6.2 6.8C3.5 8.5 2 12 2 12s3.5 6 10 6c1.5 0 2.8-.3 4-.8"/>',
  upload: '<path d="M12 15V3m0 0L7.5 7.5M12 3l4.5 4.5M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
  download: '<path d="M12 3v12m0 0 4.5-4.5M12 15 7.5 10.5M4 19v1h16v-1"/>',
  share: '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="m8.2 10.8 7.5-4.5M8.2 13.2l7.5 4.5"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.7 9a2.5 2.5 0 1 1 4.2 1.8c-1.1.8-1.9 1.3-1.9 2.7M12 17h.01"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  more: '<circle cx="5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1" fill="currentColor" stroke="none"/>',
  undo: '<path d="M9 7 4 12l5 5M4 12h10a6 6 0 0 1 6 6"/>',
  redo: '<path d="m15 7 5 5-5 5M20 12H10a6 6 0 0 0-6 6"/>',
  close: '<path d="m5 5 14 14M19 5 5 19"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  rotate: '<path d="M20 11a8 8 0 0 0-14.8-3.9L3 10m0 0V5m0 5h5M4 13a8 8 0 0 0 14.8 3.9L21 14m0 0v5m0-5h-5"/>',
  compare: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  unlock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.6-1.6"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
  save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z"/><path d="M17 21v-8H7v8M7 3v5h8"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  clipboard: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4.5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v1H9v-1Z"/>',
  wireframe: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15 4v16M3 9.5h18M3 14.5h18"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  panelLeft: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  panelRight: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
  grid: '<rect x="3" y="3" width="7.5" height="7.5" rx="1.8"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.8"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.8"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.8"/>',
  sparkles: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z"/><path d="M19 3l.7 1.8L21.5 5.5l-1.8.7L19 8l-.7-1.8-1.8-.7 1.8-.7L19 3Z"/>',
  maximize: '<path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/>',
  sunMoon: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"/>',
};

/**
 * 渲染工作台高定精密几何品牌徽标 SVG（单色等轴立方线框 + 中心工业群青坐标点）。
 * @returns {string}
 */
export function brandLogoSVG() {
  return `<svg width="26" height="26" viewBox="0 0 26 26" fill="none" aria-hidden="true">
    <rect x="0.75" y="0.75" width="24.5" height="24.5" rx="6" fill="currentColor" fill-opacity="0.04" stroke="currentColor" stroke-opacity="0.2" stroke-width="1"/>
    <path d="M13 5.4 19.6 9.2v7.6L13 20.6 6.4 16.8V9.2L13 5.4Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/>
    <path d="M6.7 9.4 13 13l6.3-3.6M13 13v7.3" stroke="currentColor" stroke-opacity="0.72" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="13" cy="9.2" r="1.45" fill="var(--accent-cobalt, #1D4ED8)"/>
  </svg>`;
}

/**
 * 渲染指定名称的内联 SVG 图标字符串。
 * @param {string} name 图标名称
 * @param {number} [size=17] 宽高像素
 * @returns {string}
 */
export function icon(name, size = 17) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ICONS.cube}</svg>`;
}
