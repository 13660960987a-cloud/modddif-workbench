import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { createMcpHandler, MCP_TOOLS } from '../scripts/mcp-server.mjs';
import { registerMcpToAgents } from '../scripts/register-mcp.mjs';

const MCP_CLI = fileURLToPath(new URL('../scripts/mcp-server.mjs', import.meta.url));
const REGISTER_CLI = fileURLToPath(new URL('../scripts/register-mcp.mjs', import.meta.url));

function spawnMcpClient(extraEnv = {}) {
  const child = spawn(process.execPath, [MCP_CLI], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ...extraEnv },
  });
  let buf = '';
  const pending = new Map();
  let stderr = '';

  child.stderr.on('data', d => {
    stderr += String(d);
  });

  child.stdout.on('data', chunk => {
    buf += String(chunk);
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      const s = line.trim();
      if (!s) continue;
      const msg = JSON.parse(s);
      if (msg.id != null && pending.has(msg.id)) {
        const { resolve } = pending.get(msg.id);
        pending.delete(msg.id);
        resolve(msg);
      }
    }
  });

  let seq = 0;
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`MCP 请求超时: ${method}; stderr=${stderr}`));
    }, 8000);
    pending.set(id, {
      resolve: msg => {
        clearTimeout(timer);
        resolve(msg);
      },
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });

  const notify = (method, params = {}) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  };

  const close = () => new Promise(resolve => {
    child.once('close', () => resolve({ stderr }));
    child.stdin.end();
    setTimeout(() => { try { child.kill('SIGTERM'); } catch {} }, 1000);
  });

  return { request, notify, close };
}

test('子进程真实 stdio MCP 协议：initialize / Skill 读取 / Resources / Prompts / 工具调用与密钥脱敏', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'yw-mcp-env-'));
  const fakeEnv = join(tmp, 'test.env');
  writeFileSync(fakeEnv, 'LUMINA_BASE_URL=https://example.test/v1\nLUMINA_API_KEY=SUPER_SECRET_KEY_NEVER_LEAK\nLUMINA_IMAGE_MODEL=gpt-image-2\n');

  const client = spawnMcpClient({ WORKBENCH_ENV_FILE: fakeEnv });
  try {
    const init = await client.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'unit-test', version: '1.0' },
    });
    assert.equal(init.result.serverInfo.name, 'yingwen-workbench');
    assert.match(init.result.instructions, /yingwen-character-studio/);
    client.notify('notifications/initialized');

    const toolsResp = await client.request('tools/list');
    assert.equal(toolsResp.result.tools.length, MCP_TOOLS.length);
    assert.equal(toolsResp.result.tools.length, 11);
    for (const expected of [
      'yingwen_list_skills',
      'yingwen_read_skill',
      'yingwen_status',
      'yingwen_ensure_workbench',
      'yingwen_metahuman_convert',
      'yingwen_metahuman_job',
      'yingwen_metahuman_repair',
      'yingwen_character_pipeline',
      'yingwen_character_job',
      'yingwen_comfyui_status',
      'yingwen_comfyui_workflow',
    ]) {
      assert.ok(toolsResp.result.tools.some(t => t.name === expected), `缺少 MCP 工具: ${expected}`);
    }

    const resList = await client.request('resources/list');
    assert.ok(resList.result.resources.some(r => r.uri === 'yingwen://skills/yingwen-character-studio'));
    assert.ok(resList.result.resources.some(r => r.uri === 'yingwen://skills/yingwen-character-studio/bundle'));
    assert.ok(resList.result.resources.some(r => r.uri === 'yingwen://skills/yingwen-character-studio/references/04-groom-and-ue59-lookdev.md'));

    const resRead = await client.request('resources/read', {
      uri: 'yingwen://skills/yingwen-character-studio/references/04-groom-and-ue59-lookdev.md',
    });
    assert.match(resRead.result.contents[0].text, /Burley 3S/);

    const pList = await client.request('prompts/list');
    assert.ok(pList.result.prompts.some(p => p.name === 'yingwen_full_pipeline'));
    const pGet = await client.request('prompts/get', {
      name: 'yingwen_full_pipeline',
      arguments: { stage: 'ue59', assetPath: '/tmp/hero.fbx' },
    });
    assert.match(pGet.result.messages[0].content.text, /yingwen-character-studio/);

    const listSkillsCall = await client.request('tools/call', { name: 'yingwen_list_skills', arguments: {} });
    const listData = JSON.parse(listSkillsCall.result.content[0].text);
    assert.ok(listData.skills.some(s => s.id === 'yingwen-character-studio'));

    const readRefCall = await client.request('tools/call', {
      name: 'yingwen_read_skill',
      arguments: { reference: '06-merch-print-hologram.md' },
    });
    assert.match(readRefCall.result.content[0].text, /300 DPI/);

    const readBundleCall = await client.request('tools/call', {
      name: 'yingwen_read_skill',
      arguments: { bundle: true },
    });
    assert.match(readBundleCall.result.content[0].text, /MODULE: references\/01-workbench-texture-4k\.md/);
    assert.match(readBundleCall.result.content[0].text, /MODULE: references\/06-merch-print-hologram\.md/);

    const statusCall = await client.request('tools/call', { name: 'yingwen_status', arguments: {} });
    const statusText = statusCall.result.content[0].text;
    assert.doesNotMatch(statusText, /SUPER_SECRET_KEY_NEVER_LEAK/, 'yingwen_status 绝不可泄漏 API 密钥');
    const statusObj = JSON.parse(statusText);
    assert.equal(statusObj.imageApiConfig.configured, true);
    assert.equal(statusObj.imageApiConfig.baseUrl, 'https://example.test/v1');

    const wfCall = await client.request('tools/call', {
      name: 'yingwen_comfyui_workflow',
      arguments: { preset: 'sdxl-dual-cn', checkpoint: 'sdxl.safetensors', steps: 20 },
    });
    const wfObj = JSON.parse(wfCall.result.content[0].text);
    assert.equal(wfObj.workflow['1'].inputs.ckpt_name, 'sdxl.safetensors');

    const badPathCall = await client.request('tools/call', {
      name: 'yingwen_metahuman_convert',
      arguments: { inputPath: join(tmp, 'missing_head.glb') },
    });
    assert.equal(badPathCall.result.isError, true);
  } finally {
    await client.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('createMcpHandler 内存调度：传入本地模型路径执行 MetaHuman 与角色绑定并附带产物绝对路径', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'yw-mcp-jobs-'));
  const headPath = join(tmp, 'head.glb');
  const bodyPath = join(tmp, 'body.glb');
  writeFileSync(headPath, 'glTF');
  writeFileSync(bodyPath, 'glTF');

  const mhOut = join(tmp, 'mh_out');
  const charOut = join(tmp, 'char_out');
  mkdirSync(mhOut, { recursive: true });
  mkdirSync(charOut, { recursive: true });
  writeFileSync(join(mhOut, 'MetaHuman_Head_Workbench.glb'), 'glTF');
  writeFileSync(join(charOut, 'SK_Character_UE5.fbx'), 'FBX');

  const fakeMh = {
    getStatus: () => ({ ready: true, houdiniVersion: '20.5.487', templateFound: true }),
    allocateJobDirs: () => ({ jobId: 'mh-mock-1', jobDir: tmp, outDir: mhOut }),
    startJob: () => ({ jobId: 'mh-mock-1', status: 'running', percent: 5, files: [] }),
    getJob: id => id === 'mh-mock-1' ? ({ jobId: id, status: 'done', percent: 100, files: [{ name: 'MetaHuman_Head_Workbench.glb', bytes: 4 }] }) : null,
    repairJob: async id => ({ jobId: id, status: 'done', percent: 100, files: [{ name: 'MetaHuman_Head_Workbench.glb', bytes: 4 }] }),
    cancelJob: id => ({ jobId: id, status: 'cancelled', files: [] }),
    resolveJobFile: (id, f) => ({ path: join(mhOut, f) }),
  };

  const fakeChar = {
    getStatus: () => ({ ready: true, blenderVersion: '5.2.3' }),
    allocateJobDirs: () => ({ jobId: 'char-mock-1', jobDir: tmp, outDir: charOut }),
    startJob: () => ({ jobId: 'char-mock-1', status: 'running', percent: 10, files: [] }),
    getJob: id => id === 'char-mock-1' ? ({ jobId: id, status: 'done', percent: 100, files: [{ name: 'SK_Character_UE5.fbx', bytes: 3 }] }) : null,
    cancelJob: id => ({ jobId: id, status: 'cancelled', files: [] }),
    resolveJobFile: (id, f) => ({ path: join(charOut, f) }),
  };

  try {
    const handler = createMcpHandler({
      metaHumanManager: fakeMh,
      characterManager: fakeChar,
      fetchImpl: async () => { throw new Error('offline'); },
    });

    const mhStart = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'yingwen_metahuman_convert', arguments: { inputPath: headPath, resolution: 4096 } },
    });
    const mhStartData = JSON.parse(mhStart.result.content[0].text);
    assert.equal(mhStartData.job.jobId, 'mh-mock-1');
    assert.equal(mhStartData.outDir, mhOut);

    const mhPoll = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'yingwen_metahuman_job', arguments: { jobId: 'mh-mock-1' } },
    });
    const mhPollData = JSON.parse(mhPoll.result.content[0].text);
    assert.equal(mhPollData.job.files[0].path, join(mhOut, 'MetaHuman_Head_Workbench.glb'));

    const chStart = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'yingwen_character_pipeline', arguments: { headPath, bodyPath, characterName: 'Hero_Test' } },
    });
    assert.equal(JSON.parse(chStart.result.content[0].text).job.jobId, 'char-mock-1');

    const chPoll = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'yingwen_character_job', arguments: { jobId: 'char-mock-1' } },
    });
    const chPollData = JSON.parse(chPoll.result.content[0].text);
    assert.equal(chPollData.job.files[0].path, join(charOut, 'SK_Character_UE5.fbx'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('register-mcp.mjs 无损安全注册三端 MCP（保原配置、TOML 校验、幂等跳过与 dry-run）', () => {
  const fakeHome = mkdtempSync(join(tmpdir(), 'yw-mcp-reg-'));
  try {
    mkdirSync(join(fakeHome, '.codex'), { recursive: true });
    mkdirSync(join(fakeHome, '.gemini', 'config'), { recursive: true });

    writeFileSync(join(fakeHome, '.claude.json'), JSON.stringify({
      userID: 'keep-me',
      mcpServers: {
        unityMCP: { type: 'http', url: 'http://127.0.0.1:8080/mcp' },
      },
    }, null, 2));

    writeFileSync(join(fakeHome, '.codex', 'config.toml'), [
      'model = "gpt-5.4"',
      '',
      '[mcp_servers.unrealMCP]',
      'url = "http://127.0.0.1:8000/mcp"',
      '',
      '[projects."/tmp/demo"]',
      'trust_level = "trusted"',
      '',
    ].join('\n'));

    writeFileSync(join(fakeHome, '.gemini', 'config', 'mcp_config.json'), JSON.stringify({
      mcpServers: {
        unreal: { serverUrl: 'http://127.0.0.1:8000/mcp', headers: { Authorization: 'keep-secret' } },
      },
    }, null, 2));

    const dryOut = execFileSync(process.execPath, [REGISTER_CLI, '--dry-run', '--home', fakeHome], { encoding: 'utf8' });
    assert.match(dryOut, /Claude Code/);
    assert.match(dryOut, /OpenAI Codex/);
    assert.match(dryOut, /Google Antigravity/);
    assert.doesNotMatch(readFileSync(join(fakeHome, '.codex', 'config.toml'), 'utf8'), /yingwen-workbench/);

    const r1 = registerMcpToAgents({ homeDir: fakeHome });
    for (const item of r1.results) {
      assert.equal(item.status, 'synced');
    }

    const claudeDoc = JSON.parse(readFileSync(join(fakeHome, '.claude.json'), 'utf8'));
    assert.equal(claudeDoc.userID, 'keep-me');
    assert.equal(claudeDoc.mcpServers.unityMCP.url, 'http://127.0.0.1:8080/mcp');
    assert.equal(claudeDoc.mcpServers['yingwen-workbench'].type, 'stdio');

    const gemDoc = JSON.parse(readFileSync(join(fakeHome, '.gemini', 'config', 'mcp_config.json'), 'utf8'));
    assert.equal(gemDoc.mcpServers.unreal.headers.Authorization, 'keep-secret');
    assert.ok(gemDoc.mcpServers['yingwen-workbench'].command);

    const r2 = registerMcpToAgents({ homeDir: fakeHome });
    for (const item of r2.results) {
      assert.equal(item.status, 'unchanged');
    }
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
  }
});
