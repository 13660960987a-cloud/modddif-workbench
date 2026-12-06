import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, lstatSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { createProxyServer } from '../api-server.mjs';
import { createSkillRegistry } from '../scripts/skill-registry.mjs';
import { syncSkillToAgents } from '../skills/yingwen-character-studio/scripts/sync_skill_to_agents.mjs';

const SYNC_CLI = fileURLToPath(
  new URL('../skills/yingwen-character-studio/scripts/sync_skill_to_agents.mjs', import.meta.url),
);

async function withServer(action) {
  const server = createProxyServer({ fetchImpl: async () => { throw new Error('no upstream'); } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await action(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('createSkillRegistry 完整识别 yingwen-character-studio 与 6 篇分册手册', () => {
  const reg = createSkillRegistry();
  const list = reg.listSkills();
  assert.ok(list.length >= 1);
  const skill = list.find(s => s.id === 'yingwen-character-studio');
  assert.ok(skill, '缺少 yingwen-character-studio');
  assert.equal(skill.name, 'yingwen-character-studio');
  assert.match(skill.description, /映纹工坊/);
  assert.equal(skill.references.length, 6);
  assert.deepEqual(
    skill.references.map(r => r.file),
    [
      '01-workbench-texture-4k.md',
      '02-face-skin-brows-lids.md',
      '03-rigging-cloth-props-hair.md',
      '04-groom-and-ue59-lookdev.md',
      '05-chibi-3dprint-pipeline.md',
      '06-merch-print-hologram.md',
    ],
  );
  assert.equal(reg.getSkill('nonexistent-skill'), null);
  assert.equal(reg.getSkillReference('yingwen-character-studio', '../../package.json'), null);
});

test('HTTP /api/skills 接口支持发现、JSON、单页 Bundle 下载、按需分册及越权防护', async () => {
  await withServer(async url => {
    const listRes = await fetch(`${url}/api/skills`);
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(listJson.service, '映纹工坊 AI Skill 注册表');
    const studio = listJson.skills.find(s => s.id === 'yingwen-character-studio');
    assert.ok(studio);
    assert.equal(studio.references.length, 6);

    const mdRes = await fetch(`${url}/api/skills/yingwen-character-studio`);
    assert.equal(mdRes.status, 200);
    assert.match(mdRes.headers.get('content-type') || '', /text\/markdown/);
    const mdText = await mdRes.text();
    assert.match(mdText, /name:\s*yingwen-character-studio/);

    const jsonRes = await fetch(`${url}/api/skills/yingwen-character-studio?format=json`);
    assert.equal(jsonRes.status, 200);
    const jsonData = await jsonRes.json();
    assert.equal(jsonData.skill.id, 'yingwen-character-studio');
    assert.equal(jsonData.skill.references.length, 6);

    const bundleRes = await fetch(`${url}/api/skills/yingwen-character-studio?bundle=1&download=1`);
    assert.equal(bundleRes.status, 200);
    assert.match(bundleRes.headers.get('content-disposition') || '', /yingwen-character-studio-bundle\.md/);
    const bundleText = await bundleRes.text();
    for (let i = 1; i <= 6; i++) {
      assert.match(bundleText, new RegExp(`MODULE: references/0${i}-`));
    }
    assert.ok(bundleText.includes(url), 'Bundle 应标注当前访问的服务基地址');

    const refRes = await fetch(`${url}/api/skills/yingwen-character-studio/references/04-groom-and-ue59-lookdev.md`);
    assert.equal(refRes.status, 200);
    const refText = await refRes.text();
    assert.match(refText, /Burley 3S/);
    assert.match(refText, /0\.39/);
    assert.match(refText, /RBF/);

    // 路径穿越、非法名称与未知文档安全拦截
    const trav1 = await fetch(`${url}/api/skills/yingwen-character-studio/references/..%2f..%2fpackage.json`);
    assert.ok(trav1.status === 400 || trav1.status === 404);
    const trav2 = await fetch(`${url}/api/skills/..%2fpackage.json`);
    assert.ok(trav2.status === 400 || trav2.status === 404);
    const missingRef = await fetch(`${url}/api/skills/yingwen-character-studio/references/99-unknown.md`);
    assert.equal(missingRef.status, 404);
    const missingSkill = await fetch(`${url}/api/skills/does-not-exist`);
    assert.equal(missingSkill.status, 404);
    const methodErr = await fetch(`${url}/api/skills/yingwen-character-studio`, { method: 'POST' });
    assert.equal(methodErr.status, 405);

    // 自动化发现与引导页关联
    const autoJson = await (await fetch(`${url}/api/automation`)).json();
    assert.ok(autoJson.endpoints['GET /api/skills']);
    assert.ok(autoJson.endpoints['GET /api/skills/:name']);
    assert.ok(autoJson.endpoints['GET /api/skills/:name/references/:file']);
    const guideText = await (await fetch(`${url}/api/automation/guide`)).text();
    assert.match(guideText, /\/api\/skills\/yingwen-character-studio/);
  });
});

test('sync_skill_to_agents.mjs --dry-run 与临时目录真实符号链接幂等同步验证', () => {
  const fakeHome = mkdtempSync(join(tmpdir(), 'yw-skill-sync-'));
  try {
    const out = execFileSync(process.execPath, [SYNC_CLI, '--dry-run', '--home', fakeHome], { encoding: 'utf8' });
    assert.match(out, /Claude Code/);
    assert.match(out, /OpenAI Codex/);
    assert.match(out, /Google Antigravity/);
    assert.match(out, /planned/);

    const first = syncSkillToAgents({ homeDir: fakeHome });
    assert.equal(first.results.length, 3);
    for (const r of first.results) {
      assert.equal(r.status, 'synced');
      assert.ok(lstatSync(r.dest).isSymbolicLink());
      const content = readFileSync(join(r.dest, 'SKILL.md'), 'utf8');
      assert.match(content, /yingwen-character-studio/);
    }

    const second = syncSkillToAgents({ homeDir: fakeHome });
    for (const r of second.results) {
      assert.equal(r.status, 'unchanged');
    }
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
  }
});
