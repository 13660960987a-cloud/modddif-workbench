import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_ANTI_GHOST_POWER,
  ORM_MATERIAL_PRESETS,
  evaluateViewProjectionQuality,
  accumulateView,
} from '../src/texture-engine.js';
import { SLENDER_SEGMENT_PRESETS } from '../src/camera-pose.js';
import { createCharacterPipelineManager } from '../scripts/character-rig-bridge.mjs';
import { createProxyServer } from '../api-server.mjs';

const ORIGIN = 'http://127.0.0.1:5173';
const CLI_PATH = fileURLToPath(new URL('../scripts/character_pipeline/cli.py', import.meta.url));

function createFakeBlenderSpawn({ exitCode = 0, autoFinish = true } = {}) {
  const spawned = [];
  const spawnImpl = (cmd, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.killed = false;
    child.kill = () => {
      child.killed = true;
      child.emit('close', null);
    };

    const outDirIdx = args.indexOf('--out-dir');
    const outDir = outDirIdx >= 0 ? args[outDirIdx + 1] : null;
    spawned.push({ cmd, args, child, outDir });

    if (autoFinish) {
      setTimeout(() => {
        if (child.killed) return;
        child.stdout.emit('data', 'PROGRESS_JSON:{"step":"rig","percent":68,"message":"正在生成 UE5 Manny 游戏骨骼与裙摆骨链…"}\n');
        if (exitCode === 0 && outDir) {
          writeFileSync(join(outDir, 'SK_Character_UE5.fbx'), Buffer.from('Kaydara FBX mock'));
          writeFileSync(join(outDir, 'Character_Rigged.blend'), Buffer.from('BLENDER-v502 mock'));
          writeFileSync(join(outDir, 'ue5_setup_ik_retarget.py'), '# mock UE5 IK retarget script\n');
          writeFileSync(join(outDir, 'pipeline_manifest.json'), JSON.stringify({
            characterName: 'Hero_Test',
            targetHeightCm: 180.0,
            boneCount: 237,
            skeletonConvention: 'UE5_Manny_IK_Ready',
            buildSkirtBones: true,
            buildPropBones: true,
            encodeHairWpo: true,
            elapsedSec: 0.42,
          }));
        }
        child.emit('close', exitCode);
      }, 25);
    }
    return child;
  };
  return { spawnImpl, spawned };
}

async function withCharServer(manager, action) {
  const server = createProxyServer({ characterManager: manager });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await action(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('贴图引擎 v2.0：weight^8 抗重影加权、坏视角门禁、ORM 分区保护与细长体预设', () => {
  assert.equal(DEFAULT_ANTI_GHOST_POWER, 8);

  // 1. 校验 5 类 PBR ORM 材质预设物理边界
  assert.deepEqual(Object.keys(ORM_MATERIAL_PRESETS), ['skin', 'cloth', 'bronze', 'lacquer', 'blade']);
  for (const preset of Object.values(ORM_MATERIAL_PRESETS)) {
    assert.ok(preset.roughnessRange[0] < preset.roughnessRange[1]);
    assert.ok(preset.metallicRange[0] <= preset.metallicRange[1]);
    assert.ok(preset.aoRange[0] >= 0 && preset.aoRange[1] <= 1);
  }
  assert.equal(ORM_MATERIAL_PRESETS.skin.metallicRange[1], 0.0);
  assert.ok(ORM_MATERIAL_PRESETS.cloth.roughnessRange[0] >= 0.65);

  // 2. 坏视角质量门禁
  const good = evaluateViewProjectionQuality({ coverageRatio: 0.35, meanFacing: 0.72, colorDelta: 12 });
  assert.equal(good.accepted, true);
  assert.equal(good.reasons.length, 0);
  assert.ok(good.score >= 50);

  const lowCov = evaluateViewProjectionQuality({ coverageRatio: 0.03, meanFacing: 0.85, colorDelta: 5 });
  assert.equal(lowCov.accepted, false);
  assert.ok(lowCov.reasons.some(r => r.includes('覆盖率')));

  const grazing = evaluateViewProjectionQuality({ coverageRatio: 0.40, meanFacing: 0.25, colorDelta: 8 });
  assert.equal(grazing.accepted, false);
  assert.ok(grazing.reasons.some(r => r.includes('正对度')));

  const badDelta = evaluateViewProjectionQuality({ coverageRatio: 0.40, meanFacing: 0.80, colorDelta: 80 });
  assert.equal(badDelta.accepted, false);
  assert.ok(badDelta.reasons.some(r => r.includes('色差')));

  // 3. antiGhost / power=8 相比 power=6 更强烈压制低正对斜视角叠影
  const runAccum = opts => {
    const acc = { color: new Float32Array(4), weight: new Float32Array(1) };
    // 主视角正对 (alpha=255 -> 1.0)
    accumulateView(acc, new Uint8Array([200, 40, 20, 255]), opts);
    // 斜视角伪影 (alpha=102 -> 0.4)
    accumulateView(acc, new Uint8Array([0, 40, 255, 102]), opts);
    return acc;
  };
  const accP6 = runAccum({ power: 6, antiGhost: false });
  const accP8 = runAccum({ power: 6, antiGhost: true }); // antiGhost 应强制升至 DEFAULT_ANTI_GHOST_POWER=8
  assert.ok(accP8.color[0] > accP6.color[0], 'power=8 应比 power=6 更保留主视角颜色');
  assert.ok(accP8.color[2] < accP6.color[2], 'power=8 应比 power=6 更强抑制斜角蓝色鬼影');

  // 4. 细长器物多视角分段相机预设
  assert.equal(SLENDER_SEGMENT_PRESETS.bladeFull.power, 8);
  assert.equal(SLENDER_SEGMENT_PRESETS.bladeFull.views.length, 8);
  assert.equal(SLENDER_SEGMENT_PRESETS.hiltAndChapeCloseup.power, 8);
  assert.equal(SLENDER_SEGMENT_PRESETS.hiltAndChapeCloseup.views.length, 6);
});

test('角色全链路 API 路由：状态检测、上传校验、进度轮询、白名单下载与安全拦截', async () => {
  const workRoot = mkdtempSync(join(tmpdir(), 'char-bridge-test-'));
  const fakeBlender = join(workRoot, 'blender');
  writeFileSync(fakeBlender, '#!/bin/sh\n');

  const { spawnImpl, spawned } = createFakeBlenderSpawn();
  const manager = createCharacterPipelineManager({
    jobsRoot: join(workRoot, 'jobs'),
    cliPath: CLI_PATH,
    blenderPath: fakeBlender,
    spawnImpl,
  });

  try {
    await withCharServer(manager, async baseUrl => {
      // 1. 状态与自动化端点文档
      const stRes = await fetch(`${baseUrl}/api/character/status`);
      assert.equal(stRes.status, 200);
      const stJson = await stRes.json();
      assert.equal(stJson.ready, true);
      assert.equal(stJson.blenderReady, true);

      const autoRes = await fetch(`${baseUrl}/api/automation`);
      assert.equal(autoRes.status, 200);
      const autoJson = await autoRes.json();
      assert.ok(autoJson.endpoints['POST /api/character/jobs']);
      assert.ok(autoJson.endpoints['GET /api/character/jobs/:jobId/file/:name']);

      // 2. 跨站与无 Origin 请求拦截 (403)
      const evilRes = await fetch(`${baseUrl}/api/character/jobs`, {
        method: 'POST',
        headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: { name: 'body.glb', base64: Buffer.from('abc').toString('base64') } }),
      });
      assert.equal(evilRes.status, 403);

      const noOriginRes = await fetch(`${baseUrl}/api/character/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: { name: 'body.glb', base64: Buffer.from('abc').toString('base64') } }),
      });
      assert.equal(noOriginRes.status, 403);

      // 3. 非法格式拒绝 (400)
      const badExtRes = await fetch(`${baseUrl}/api/character/jobs`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: { name: 'body.txt', base64: Buffer.from('abc').toString('base64') } }),
      });
      assert.equal(badExtRes.status, 400);

      // 4. 合法 multipart FormData 上传提交（含头/身/发与选项）
      const form = new FormData();
      form.append('head', new Blob(['glTF-head'], { type: 'application/octet-stream' }), 'head.glb');
      form.append('body', new Blob(['glTF-body'], { type: 'application/octet-stream' }), 'body.glb');
      form.append('hair', new Blob(['glTF-hair'], { type: 'application/octet-stream' }), 'hair.glb');
      form.append('options', JSON.stringify({
        characterName: 'Hero_Test',
        targetHeightCm: 180,
        buildSkirtBones: true,
        buildPropBones: true,
        encodeHairWpo: true,
      }));

      const jobRes = await fetch(`${baseUrl}/api/character/jobs`, {
        method: 'POST',
        headers: { Origin: ORIGIN },
        body: form,
      });
      assert.equal(jobRes.status, 202);
      const { job } = await jobRes.json();
      assert.ok(job.jobId.startsWith('char-'));
      assert.equal(spawned.length, 1);
      assert.ok(spawned[0].args.includes('--head'));
      assert.ok(spawned[0].args.includes('--body'));
      assert.ok(spawned[0].args.includes('--hair'));

      // 5. 轮询直到 done
      let polled;
      for (let i = 0; i < 20; i++) {
        await new Promise(r => setTimeout(r, 25));
        const jr = await fetch(`${baseUrl}/api/character/jobs/${job.jobId}`);
        assert.equal(jr.status, 200);
        polled = (await jr.json()).job;
        if (polled.status === 'done') break;
      }
      assert.equal(polled.status, 'done');
      assert.equal(polled.manifest.boneCount, 237);
      assert.equal(polled.manifest.skeletonConvention, 'UE5_Manny_IK_Ready');

      // 6. 白名单产物下载与路径穿越拦截
      const fbxRes = await fetch(`${baseUrl}/api/character/jobs/${job.jobId}/file/SK_Character_UE5.fbx`);
      assert.equal(fbxRes.status, 200);
      assert.equal(await fbxRes.text(), 'Kaydara FBX mock');

      const pyRes = await fetch(`${baseUrl}/api/character/jobs/${job.jobId}/file/ue5_setup_ik_retarget.py`);
      assert.equal(pyRes.status, 200);

      const travRes = await fetch(`${baseUrl}/api/character/jobs/${job.jobId}/file/..%2f..%2fetc%2fpasswd`);
      assert.equal(travRes.status, 403);
      const secretRes = await fetch(`${baseUrl}/api/character/jobs/${job.jobId}/file/secret.py`);
      assert.equal(secretRes.status, 403);
    });
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  }
});

test('角色全链路任务并发冲突拦截 (409) 与取消信号传递', async () => {
  const workRoot = mkdtempSync(join(tmpdir(), 'char-cancel-test-'));
  const fakeBlender = join(workRoot, 'blender');
  writeFileSync(fakeBlender, '#!/bin/sh\n');

  const { spawnImpl, spawned } = createFakeBlenderSpawn({ autoFinish: false });
  const manager = createCharacterPipelineManager({
    jobsRoot: join(workRoot, 'jobs'),
    cliPath: CLI_PATH,
    blenderPath: fakeBlender,
    spawnImpl,
  });

  try {
    await withCharServer(manager, async baseUrl => {
      const r1 = await fetch(`${baseUrl}/api/character/jobs`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: { name: 'hero.glb', base64: Buffer.from('glTF').toString('base64') } }),
      });
      assert.equal(r1.status, 202);
      const { job } = await r1.json();

      // 运行中并发提交应拦截返回 409
      const rConflict = await fetch(`${baseUrl}/api/character/jobs`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: { name: 'hero2.glb', base64: Buffer.from('glTF').toString('base64') } }),
      });
      assert.equal(rConflict.status, 409);

      // 取消任务应杀死子进程
      const rCancel = await fetch(`${baseUrl}/api/character/jobs/${job.jobId}/cancel`, {
        method: 'POST',
        headers: { Origin: ORIGIN },
      });
      assert.equal(rCancel.status, 200);
      assert.equal((await rCancel.json()).job.status, 'cancelled');
      assert.equal(spawned[0].child.killed, true);
    });
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  }
});

test('Python CLI --help 与生成的 UE5 IK 重定向脚本语法及关键内容校验', () => {
  const helpOut = execFileSync('python3', [CLI_PATH, '--help'], { encoding: 'utf8' });
  assert.ok(helpOut.includes('--out-dir'));
  assert.ok(helpOut.includes('--head'));
  assert.ok(helpOut.includes('--body'));
  assert.ok(helpOut.includes('--hair'));

  const tmpDir = mkdtempSync(join(tmpdir(), 'char-cli-py-'));
  const outPy = join(tmpDir, 'ue5_setup_ik_retarget.py');
  try {
    execFileSync('python3', [
      '-c',
      `import importlib.util, sys; spec = importlib.util.spec_from_file_location('ccli', sys.argv[1]); mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod); open(sys.argv[2], 'w', encoding='utf-8').write(mod.generate_ue5_ik_retarget_script('WuXiangNuo', {'strengthM': 0.05, 'gustHz': 0.35, 'flutterHz': 1.3}, True))`,
      CLI_PATH,
      outPy,
    ], { encoding: 'utf8' });

    execFileSync('python3', ['-m', 'py_compile', outPy], { encoding: 'utf8' });
    const src = readFileSync(outPy, 'utf8');
    assert.ok(src.includes('IKRigDefinition'));
    assert.ok(src.includes('IKRetargeter'));
    assert.ok(src.includes('MP_WORLD_POSITION_OFFSET'));
    assert.ok(src.includes('UVWind'));
    assert.ok(src.includes('WindData'));
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
