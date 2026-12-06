import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWorkbenchHTML } from '../src/workbench-template.js';
import {
  SUPPORTED_LANGS,
  normalizeLang,
  detectPreferredLang,
  translateText,
} from '../src/i18n.js';

const CJK_RE = /[\u4e00-\u9fff]/;

test('detectPreferredLang 按 ?lang= > localStorage > navigator > zh-CN 优先级检测语言', () => {
  assert.deepEqual(SUPPORTED_LANGS, ['zh-CN', 'en', 'ja', 'ko']);
  assert.equal(normalizeLang('en-US'), 'en');
  assert.equal(normalizeLang('JA-jp'), 'ja');
  assert.equal(normalizeLang('ko-KR'), 'ko');
  assert.equal(normalizeLang('zh-Hans'), 'zh-CN');
  assert.equal(normalizeLang('fr-FR'), null);

  assert.equal(
    detectPreferredLang({ search: '?lang=ja', storageLang: 'en', navigatorLang: 'ko-KR' }),
    'ja',
  );
  assert.equal(
    detectPreferredLang({ search: '', storageLang: 'ko', navigatorLang: 'en-US' }),
    'ko',
  );
  assert.equal(
    detectPreferredLang({ search: '', storageLang: '', navigatorLang: 'en-GB' }),
    'en',
  );
  assert.equal(
    detectPreferredLang({ search: '', storageLang: '', navigatorLang: 'fr-FR' }),
    'zh-CN',
  );
});

test('核心动态模板在 EN / JA / KO 下精准翻译且不破坏本地文件名', () => {
  const cases = [
    '三角面 51,867 · 顶点 34,916 · 1 网格',
    '三角面 40,000 · 顶点 20,000 · 网格 2/3',
    'UV 岛 #1 · 面积 10.7% · 点击擦除抹平',
    'UV 岛 #2 · 面积 10.3% · 点击恢复立体',
    '缩放 240%',
    '黑铁 34%',
    '灰铁 33%',
    '木 / 皮革 20%',
    '铜 13%',
    '取消勾选即可抹平「灰铁」区域的法线（占 33%）',
    '全模型对齐法线 · 通用雕刻',
    '基础颜色 · 100%',
    '未导出 · 已暂存 12:30:10',
    '已导出 1 张 4096 × 4096 DirectX 法线（已翻转绿通道 · UE5 直用）。',
    '已切换图 1 为「纯雕塑素模 · 正交无畸变」。',
    '通道：基础颜色 · 正交无畸变 · 1536×1536 视角已锁定',
  ];

  for (const src of cases) {
    assert.equal(translateText(src, 'zh-CN'), src);
    for (const lang of ['en', 'ja', 'ko']) {
      const tr = translateText(src, lang);
      assert.notEqual(tr, src, `[${lang}] 期望翻译变化: ${src}`);
      if (lang === 'en' || lang === 'ko') {
        assert.ok(!CJK_RE.test(tr), `[${lang}] 不应残留汉字: ${src} -> ${tr}`);
      }
    }
  }

  // 用户模型文件名不被误拆词篡改
  assert.equal(translateText('主角_法线模型.glb', 'en'), '主角_法线模型.glb');
  assert.equal(translateText('  法线  ', 'en'), '  Normal  ');
});

test('buildWorkbenchHTML 全静态界面文案在 EN / JA / KO 下 100% 翻译覆盖且零中文残留', () => {
  const html = buildWorkbenchHTML().replace(/<script[\s\S]*?<\/script>/g, '');
  const segments = new Set();
  for (const m of html.matchAll(/>([^<>]+)</g)) {
    const s = m[1].trim();
    if (CJK_RE.test(s) && s !== '简体中文' && s !== '日本語') segments.add(s);
  }
  for (const m of html.matchAll(/(?:title|placeholder|aria-label|alt)="([^"]*[\u4e00-\u9fff][^"]*)"/g)) {
    const s = m[1].trim();
    if (s && s !== '界面语言 / Language') segments.add(s);
  }

  assert.ok(segments.size > 400, `期望提取 > 400 条界面文案，实际 ${segments.size}`);

  for (const lang of ['en', 'ko']) {
    const leftovers = [];
    for (const seg of segments) {
      const tr = translateText(seg, lang);
      if (CJK_RE.test(tr)) leftovers.push(`${seg} -> ${tr}`);
    }
    assert.deepEqual(leftovers, [], `[${lang}] 存在未翻译中文残留`);
  }

  // 日语允许部分天然共用汉字词（如 左肩/左腕/右手/流量/凸起/凹刻/凸/凹/上下/左右/水平位置/垂直位置/深度倍率），其余须命中翻译
  const allowedJaSame = new Set([
    '左肩', '左腕', '右手', '上下 Y', '左右 X', '流量', '凸起', '凹刻', '凸/凹',
    '水平位置', '垂直位置', '深度倍率', '左右', '上下',
  ]);
  const jaMissing = [];
  for (const seg of segments) {
    if (allowedJaSame.has(seg)) continue;
    if (translateText(seg, 'ja') === seg) jaMissing.push(seg);
  }
  assert.deepEqual(jaMissing, [], '[ja] 存在未翻译项');
});
