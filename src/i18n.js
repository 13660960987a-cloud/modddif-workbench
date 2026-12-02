/**
 * 映纹工坊多语言国际化引擎（支持 简体中文 / English / 日本語 / 한국어）：
 * 优先按 URL `?lang=` → 本地存储 `yingwen.lang` → 浏览器系统语言检测，
 * 并通过双缓存 WeakMap + MutationObserver 无损追踪全部动态 DOM 与属性切换。
 */

import { I18N_EXACT, I18N_PATTERNS, I18N_GLOSSARY } from './i18n-dict.js';

export const SUPPORTED_LANGS = ['zh-CN', 'en', 'ja', 'ko'];
export const LANG_LABELS = {
  'zh-CN': '简体中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
};

const STORAGE_KEY = 'yingwen.lang';
const TRACKED_ATTRS = ['title', 'placeholder', 'aria-label'];
const CJK_RE = /[\u4e00-\u9fff]/;

const rawNodeText = new WeakMap();
const lastAppliedNodeText = new WeakMap();
const rawAttrMap = new WeakMap();
const lastAppliedAttrMap = new WeakMap();

let currentLang = 'zh-CN';
let rootNode = null;
let selectNode = null;
let observer = null;
let applying = false;
const changeListeners = new Set();

/**
 * 将任意语言标签规范化到受支持的 4 语言代码之一。
 * @param {string} raw
 * @returns {'zh-CN'|'en'|'ja'|'ko'|null}
 */
export function normalizeLang(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return null;
  if (s === 'zh' || s.startsWith('zh-') || s.startsWith('zh_')) return 'zh-CN';
  if (s === 'en' || s.startsWith('en-') || s.startsWith('en_')) return 'en';
  if (s === 'ja' || s.startsWith('ja-') || s.startsWith('ja_')) return 'ja';
  if (s === 'ko' || s.startsWith('ko-') || s.startsWith('ko_')) return 'ko';
  return null;
}

/**
 * 按优先级自动检测初始语言：URL `?lang=` > 本地存储 > 系统语言 > 默认简体中文。
 * @param {object} [options]
 * @returns {'zh-CN'|'en'|'ja'|'ko'}
 */
export function detectPreferredLang({ search = '', storageLang = '', navigatorLang = '' } = {}) {
  try {
    const q = new URLSearchParams(search || '').get('lang');
    const qLang = normalizeLang(q);
    if (qLang) return qLang;
  } catch {
    // 忽略格式异常的查询串
  }
  const sLang = normalizeLang(storageLang);
  if (sLang) return sLang;
  const nLang = normalizeLang(navigatorLang);
  if (nLang) return nLang;
  return 'zh-CN';
}

/**
 * 将中文 UI 文本按目标语言精准翻译（保留前后空白与文件名，无命中时采用温和术语兜底）。
 * @param {string} text
 * @param {string} [lang]
 * @returns {string}
 */
export function translateText(text, lang = currentLang) {
  const str = String(text ?? '');
  if (!str || lang === 'zh-CN' || !CJK_RE.test(str)) return str;

  const m = str.match(/^(\s*)([\s\S]*?)(\s*)$/);
  const pre = m?.[1] || '';
  const core = m?.[2] || '';
  const post = m?.[3] || '';
  if (!core || !CJK_RE.test(core)) return str;

  const exact = I18N_EXACT[lang]?.[core];
  if (exact) return `${pre}${exact}${post}`;

  const patterns = I18N_PATTERNS[lang] || [];
  for (let i = 0; i < patterns.length; i++) {
    const [re, repl] = patterns[i];
    if (re.test(core)) {
      const next = core.replace(re, repl);
      return `${pre}${next}${post}`;
    }
  }

  // 文件名类纯标识不做词汇碎片替换，避免破坏用户本地文件名可读性
  if (/\.(?:glb|gltf|obj|fbx|png|jpg|jpeg|webp|json|env)$/i.test(core) && !/[：:\s]/.test(core)) {
    return str;
  }

  let out = core;
  const glossary = I18N_GLOSSARY[lang] || [];
  for (let i = 0; i < glossary.length; i++) {
    const [k, v] = glossary[i];
    if (out.includes(k)) {
      out = out.split(k).join(v);
    }
  }
  return `${pre}${out}${post}`;
}

/** 当前活动语言下的简捷翻译函数。 */
export const t = text => translateText(text, currentLang);

/** 获取当前活动语言代码。 */
export const getLang = () => currentLang;

function isIgnoredElement(el) {
  if (!el || el.nodeType !== 1) return false;
  if (el.closest?.('[data-no-i18n]')) return true;
  const tag = el.tagName;
  return tag === 'SCRIPT' || tag === 'STYLE' || tag === 'CANVAS';
}

function syncTextNode(node, lang) {
  const parent = node.parentElement;
  if (!parent || isIgnoredElement(parent)) return;
  if (parent.tagName === 'TEXTAREA') return;

  const cur = node.nodeValue ?? '';
  const lastWritten = lastAppliedNodeText.get(node);
  let source;
  if (lastWritten !== undefined && cur === lastWritten) {
    source = rawNodeText.get(node) ?? cur;
  } else {
    source = cur;
    rawNodeText.set(node, source);
  }
  if (!CJK_RE.test(source)) return;

  const target = lang === 'zh-CN' ? source : translateText(source, lang);
  lastAppliedNodeText.set(node, target);
  if (cur !== target) {
    node.nodeValue = target;
  }
}

function syncElementAttrs(el, lang) {
  if (!el || el.nodeType !== 1 || isIgnoredElement(el)) return;
  let rMap = rawAttrMap.get(el);
  if (!rMap) {
    rMap = {};
    rawAttrMap.set(el, rMap);
  }
  let lMap = lastAppliedAttrMap.get(el);
  if (!lMap) {
    lMap = {};
    lastAppliedAttrMap.set(el, lMap);
  }
  for (const attr of TRACKED_ATTRS) {
    if (!el.hasAttribute(attr)) continue;
    const cur = el.getAttribute(attr) ?? '';
    let source;
    if (lMap[attr] !== undefined && cur === lMap[attr]) {
      source = rMap[attr] ?? cur;
    } else {
      source = cur;
      rMap[attr] = source;
    }
    if (!CJK_RE.test(source)) continue;
    const target = lang === 'zh-CN' ? source : translateText(source, lang);
    lMap[attr] = target;
    if (cur !== target) {
      el.setAttribute(attr, target);
    }
  }
}

/**
 * 递归对指定 DOM 子树应用当前语言（或切回简体中文源文本）。
 * @param {Node} root
 * @param {string} [lang]
 */
export function applyI18nToTree(root, lang = currentLang) {
  if (!root || typeof document === 'undefined') return;
  const prevApplying = applying;
  applying = true;
  try {
    if (root.nodeType === 1) {
      syncElementAttrs(root, lang);
    } else if (root.nodeType === 3) {
      syncTextNode(root, lang);
      return;
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.nodeType === 1) {
        syncElementAttrs(node, lang);
      } else if (node.nodeType === 3) {
        syncTextNode(node, lang);
      }
    }
  } finally {
    applying = prevApplying;
  }
}

/**
 * 切换全局界面语言，自动持久化至 localStorage 并无损重译全页。
 * @param {string} next
 * @returns {'zh-CN'|'en'|'ja'|'ko'}
 */
export function setLang(next) {
  const normalized = normalizeLang(next) || 'zh-CN';
  currentLang = normalized;
  try {
    localStorage?.setItem(STORAGE_KEY, normalized);
  } catch {
    // 忽略无存储权限环境
  }
  if (typeof document !== 'undefined') {
    document.documentElement.lang = normalized;
    document.title = translateText('映纹工坊 · 3D 贴图工作台', normalized);
  }
  if (selectNode && selectNode.value !== normalized) {
    selectNode.value = normalized;
  }
  if (rootNode) {
    applyI18nToTree(rootNode, normalized);
  }
  for (const fn of changeListeners) {
    try {
      fn(normalized);
    } catch {
      // 避免单个监听异常阻塞其他同步
    }
  }
  return normalized;
}

/**
 * 初始化全局国际化监听，绑定顶栏选择器并挂载轻量 MutationObserver 捕获动态文案。
 * @param {object} [options]
 */
export function initI18n({ root = null, selectEl = null, onChange = null } = {}) {
  const search = typeof location !== 'undefined' ? location.search : '';
  let storageLang = '';
  try {
    storageLang = localStorage?.getItem(STORAGE_KEY) || '';
  } catch {
    storageLang = '';
  }
  const navigatorLang = typeof navigator !== 'undefined' ? (navigator.language || navigator.languages?.[0] || '') : '';

  rootNode = root || (typeof document !== 'undefined' ? document.body : null);
  selectNode = selectEl || null;
  if (typeof onChange === 'function') changeListeners.add(onChange);

  const initial = detectPreferredLang({ search, storageLang, navigatorLang });
  setLang(initial);

  if (selectNode) {
    selectNode.value = initial;
    selectNode.onchange = e => setLang(e.target.value);
  }

  observer?.disconnect();
  if (rootNode && typeof MutationObserver !== 'undefined') {
    observer = new MutationObserver(records => {
      if (applying || currentLang === 'zh-CN') return;
      applying = true;
      try {
        for (const rec of records) {
          if (rec.type === 'characterData') {
            syncTextNode(rec.target, currentLang);
          } else if (rec.type === 'attributes') {
            syncElementAttrs(rec.target, currentLang);
          } else if (rec.type === 'childList') {
            for (const added of rec.addedNodes) {
              applyI18nToTree(added, currentLang);
            }
          }
        }
      } finally {
        applying = false;
      }
    });
    observer.observe(rootNode, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: TRACKED_ATTRS,
    });
  }
  return initial;
}
