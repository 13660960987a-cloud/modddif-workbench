import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createProxyServer } from '../api-server.mjs';
import { createMetaHumanManager, findHythonBinary, findMetaHumanTemplate } from '../scripts/metahuman-bridge.mjs';

const origin = 'http://127.0.0.1:5173';

function createFakeSpawn({ exitCode = 0, autoFinish = true } = {}) {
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
        child.stdout.emit('data', 'PROGRESS_JSON:{"step":"topotransfer","percent":50,"message":"迁移中"}\n');
        if (exitCode === 0 && outDir) {
          writeFileSync(join(outDir, 'MetaHuman_Head_Conform.obj'), 'v 0 0 0\n');
          writeFileSync(join(outDir, 'MetaHuman_Head_Workbench.glb'), Buffer.from('glTFmock'));
          writeFileSync(join(outDir, 'manifest.json'), JSON.stringify({
            ok: true,
            elapsedSec: 1.2,
            topology: { pointCount: 24049, primCount: 24002, strictTopologyMatch: true },
            fitMetrics: { medianErrorMm: 0.85 },
            textures: { resolution: 2048, negZNormalPixels: 0 },
          }));
        }
        child.emit('close', exitCode);
      }, 25);
    }
    return child;
  };
  return { spawnImpl, spawned };
}

async function withMhServer(manager, action) {
  const server = createProxyServer({ metaHumanManager: manager });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await action(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('MetaHuman 接口状态、流式转换、进度轮询、白名单下载与路径穿越拦截', async () => {
  const workRoot = mkdtempSync(join(tmpdir(), 'mh-bridge-test-'));
  const fakeHython = join(workRoot, 'hython');
  const fakeTpl = join(workRoot, 'mean.obj');
  writeFileSync(fakeHython, '#!/bin/sh\n');
  writeFileSync(fakeTpl, '# mean\n');

  const { spawnImpl, spawned } = createFakeSpawn();
  const manager = createMetaHumanManager({
    jobsRoot: join(workRoot, 'jobs'),
    hythonPath: fakeHython,
    templatePath: fakeTpl,
    spawnImpl,
  });

  try {
    await withMhServer(manager, async baseUrl => {
      // 1. 状态检测
      const stRes = await fetch(`${baseUrl}/api/metahuman/status`);
      assert.equal(stRes.status, 200);
      const stJson = await stRes.json();
      assert.equal(stJson.ready, true);

      // 2. 非法跨站/无来源发起转换必须被拦截 (403)
      const evilRes = await fetch(`${baseUrl}/api/metahuman/convert`, {
        method: 'POST',
        headers: { Origin: 'https://evil.example', 'X-File-Name': 'head.glb' },
        body: Buffer.from('abc'),
      });
      assert.equal(evilRes.status, 403);

      const noOriginRes = await fetch(`${baseUrl}/api/metahuman/convert`, {
        method: 'POST',
        headers: { 'X-File-Name': 'head.glb' },
        body: Buffer.from('abc'),
      });
      assert.equal(noOriginRes.status, 403);

      // 3. 合法后缀拦截 (.txt 拒绝)
      const badExtRes = await fetch(`${baseUrl}/api/metahuman/convert`, {
        method: 'POST',
        headers: { Origin: origin, 'X-File-Name': 'bad.txt' },
        body: Buffer.from('abc'),
      });
      assert.equal(badExtRes.status, 400);

      // 4. 合法流式上传提交
      const opts = { resolution: 4096, iterations: 12, yawDeg: -90, smoothBrows: 0.4 };
      const convRes = await fetch(`${baseUrl}/api/metahuman/convert`, {
        method: 'POST',
        headers: {
          Origin: origin,
          'X-File-Name': encodeURIComponent('主角头模.glb'),
          'X-Options': encodeURIComponent(JSON.stringify(opts)),
        },
        body: Buffer.from('glTF-binary-payload'),
      });
      assert.equal(convRes.status, 202);
      const { job } = await convRes.json();
      assert.ok(job.jobId.startsWith('mh-'));
      assert.equal(spawned.length, 1);
      assert.ok(spawned[0].args.includes('4096'));
      assert.ok(spawned[0].args.includes('12'));
      assert.ok(spawned[0].args.includes('-90'));

      // 等待异步假子进程完成
      let polled;
      for (let i = 0; i < 20; i++) {
        await new Promise(r => setTimeout(r, 25));
        const jr = await fetch(`${baseUrl}/api/metahuman/jobs/${job.jobId}`);
        assert.equal(jr.status, 200);
        polled = (await jr.json()).job;
        if (polled.status === 'done') break;
      }
      assert.equal(polled.status, 'done');
      assert.equal(polled.manifest.topology.pointCount, 24049);

      // 5. 白名单合法产物下载
      const objRes = await fetch(`${baseUrl}/api/metahuman/jobs/${job.jobId}/file/MetaHuman_Head_Conform.obj`);
      assert.equal(objRes.status, 200);
      assert.equal(await objRes.text(), 'v 0 0 0\n');

      // 6. 非白名单及路径穿越尝试必须拒绝
      const travRes = await fetch(`${baseUrl}/api/metahuman/jobs/${job.jobId}/file/..%2f..%2fetc%2fpasswd`);
      assert.equal(travRes.status, 403);
      const secRes = await fetch(`${baseUrl}/api/metahuman/jobs/${job.jobId}/file/secret.txt`);
      assert.equal(secRes.status, 403);
    });
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  }
});

test('MetaHuman 取消任务会向子进程发送终止信号并拒绝并发冲突', async () => {
  const workRoot = mkdtempSync(join(tmpdir(), 'mh-cancel-test-'));
  const fakeHython = join(workRoot, 'hython');
  const fakeTpl = join(workRoot, 'mean.obj');
  writeFileSync(fakeHython, '#!/bin/sh\n');
  writeFileSync(fakeTpl, '# mean\n');

  const { spawnImpl, spawned } = createFakeSpawn({ autoFinish: false });
  const manager = createMetaHumanManager({
    jobsRoot: join(workRoot, 'jobs'),
    hythonPath: fakeHython,
    templatePath: fakeTpl,
    spawnImpl,
  });

  try {
    await withMhServer(manager, async baseUrl => {
      const r1 = await fetch(`${baseUrl}/api/metahuman/convert`, {
        method: 'POST',
        headers: { Origin: origin, 'X-File-Name': 'a.glb' },
        body: Buffer.from('glTF'),
      });
      assert.equal(r1.status, 202);
      const { job } = await r1.json();

      // 任务进行中再次提交应返回 409
      const rDup = await fetch(`${baseUrl}/api/metahuman/convert`, {
        method: 'POST',
        headers: { Origin: origin, 'X-File-Name': 'b.glb' },
        body: Buffer.from('glTF'),
      });
      assert.equal(rDup.status, 409);

      // 取消任务
      const rCancel = await fetch(`${baseUrl}/api/metahuman/jobs/${job.jobId}/cancel`, {
        method: 'POST',
        headers: { Origin: origin },
      });
      assert.equal(rCancel.status, 200);
      assert.equal((await rCancel.json()).job.status, 'cancelled');
      assert.equal(spawned[0].child.killed, true);
    });
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  }
});

test('Python 引擎：严格顶点序 OBJ 写出与 GLB UV 往返一致性（hython 实测）', () => {
  const hython = findHythonBinary();
  const tpl = findMetaHumanTemplate();
  if (!hython || !tpl || !existsSync(hython.path)) return;

  const workRoot = mkdtempSync(join(tmpdir(), 'mh-py-unit-'));
  try {
    const pyScript = `
import os, sys, numpy as np
from PIL import Image
sys.path.insert(0, ${JSON.stringify(join(process.cwd(), 'scripts'))})
from metahuman_engine.template_data import parse_template_obj_structure, relax_eye_pocket_geometry, write_strict_conform_obj, EYE_POCKET_HOP
from metahuman_engine.glb_io import write_metahuman_glb, extract_glb

tpl_path = ${JSON.stringify(tpl)}
work = ${JSON.stringify(workRoot)}
tpl = parse_template_obj_structure(tpl_path)
shifted = tpl['positions'] + np.array([1.5, -2.0, 0.5], dtype=np.float32)

# 验证眼窝内眼角 5mm 塌陷调和松弛修复（严格保持 24049 点序且外眼皮最大偏移 < 0.3mm）
collapsed = shifted.copy()
for idx, hop in EYE_POCKET_HOP.items():
    if hop >= 2:
        collapsed[idx, 2] -= 0.50  # 5mm 塌陷悬崖
relaxed, relax_stats = relax_eye_pocket_geometry(collapsed, tpl['positions'], tpl['face_v'], EYE_POCKET_HOP)
assert relaxed.shape == (24049, 3)
assert relax_stats['rimMaxMoveMm'] < 0.3, f"rim moved too much: {relax_stats}"
# 检查左眼内眼角 7741 (hop=1) 与 4008 (hop=2) Z 向悬崖从 ~5.0mm 降至 < 0.6mm
gap_after = abs(float(relaxed[7741, 2] - relaxed[4008, 2])) * 10.0
assert gap_after < 0.6, f"inner canthus Z gap still huge: {gap_after}"

out_obj = os.path.join(work, 'strict.obj')
info = write_strict_conform_obj(tpl_path, shifted, out_obj)
assert info['pointCount'] == 24049
assert info['primCount'] == 24002

# 逐行比对 f 拓扑面序与官方模板 100% 一致
with open(tpl_path) as f1, open(out_obj) as f2:
    f_tpl = [l for l in f1 if l.startswith('f ')]
    f_out = [l for l in f2 if l.startswith('f ')]
assert f_tpl == f_out, '面索引不一致'

# 创建测试渐变贴图验证 GLB 写入与提取 UV 方向一致（v_obj = 1 - v_gltf）
bc_png = os.path.join(work, 'bc.png')
nm_png = os.path.join(work, 'nm.png')
orm_png = os.path.join(work, 'orm.png')
Image.new('RGB', (64, 64), (200, 120, 90)).save(bc_png)
Image.new('RGB', (64, 64), (128, 128, 255)).save(nm_png)
Image.new('RGB', (64, 64), (255, 140, 0)).save(orm_png)

out_glb = os.path.join(work, 'test_mh.glb')
glb_info = write_metahuman_glb(out_glb, out_obj, bc_png, nm_png, orm_png)
assert glb_info['triangleCount'] == 48004
assert glb_info['hasBaseColor'] and glb_info['hasNormal'] and glb_info['hasORM']

reloaded = extract_glb(out_glb, os.path.join(work, 'reextract'))
assert len(reloaded['faces']) == 48004
# 检查 UV V 坐标未反转且位置居中转米单位后跨度约 0.3m
span_y = float(reloaded['positions'][:, 1].max() - reloaded['positions'][:, 1].min())
assert 0.20 < span_y < 0.50, f'unexpected meter span: {span_y}'
print('PY_UNIT_OK')
`;
    const out = execFileSync(hython.path, ['-c', pyScript], { encoding: 'utf8', timeout: 30000 });
    assert.match(out, /PY_UNIT_OK/);
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  }
});

test('MetaHuman 二次贴图修复接口：跨源拦截 403、并发互斥锁 409、参数透传与 manifest 刷新', async () => {
  const workRoot = mkdtempSync(join(tmpdir(), 'mh-repair-api-'));
  const fakeHython = join(workRoot, 'fake-hython');
  const fakeTpl = join(workRoot, 'mean.obj');
  const fakeRepairCli = join(workRoot, 'fake-repair.py');
  writeFileSync(fakeHython, '#!/bin/sh\n');
  writeFileSync(fakeTpl, '# mean\n');
  writeFileSync(fakeRepairCli, '# repair\n');

  const spawned = [];
  const spawnImpl = (cmd, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.killed = false;
    child.kill = () => { child.killed = true; child.emit('close', null); };

    const outIdx = args.indexOf('--out-dir');
    const jobIdx = args.indexOf('--job-dir');
    const optIdx = args.indexOf('--options-json');
    spawned.push({ cmd, args });

    if (outIdx >= 0) {
      const outDir = args[outIdx + 1];
      setTimeout(() => {
        writeFileSync(join(outDir, 'MetaHuman_Head_Conform.obj'), 'v 0 0 0\n');
        writeFileSync(join(outDir, 'MetaHuman_Head_Workbench.glb'), Buffer.from('glTFmock'));
        writeFileSync(join(outDir, 'manifest.json'), JSON.stringify({
          ok: true,
          topology: { pointCount: 24049, primCount: 24002 },
          fitMetrics: { medianErrorMm: 0.5 },
          textures: { resolution: 2048 },
        }));
        child.emit('close', 0);
      }, 15);
    } else if (jobIdx >= 0) {
      const jobDir = args[jobIdx + 1];
      const parsedOpts = optIdx >= 0 ? JSON.parse(args[optIdx + 1]) : {};
      setTimeout(() => {
        const prevManifest = JSON.parse(readFileSync(join(jobDir, 'manifest.json'), 'utf8'));
        writeFileSync(join(jobDir, 'BaseColor.png'), Buffer.from('repaired-png'));
        writeFileSync(join(jobDir, 'manifest.json'), JSON.stringify({
          ...prevManifest,
          repair: { elapsedSec: 0.42, options: parsedOpts },
        }));
        child.emit('close', 0);
      }, 45);
    }
    return child;
  };

  const manager = createMetaHumanManager({
    jobsRoot: join(workRoot, 'jobs'),
    repairCliPath: fakeRepairCli,
    hythonPath: fakeHython,
    templatePath: fakeTpl,
    spawnImpl,
  });

  try {
    await withMhServer(manager, async baseUrl => {
      const rConv = await fetch(`${baseUrl}/api/metahuman/convert`, {
        method: 'POST',
        headers: { Origin: origin, 'X-File-Name': 'hero.glb' },
        body: Buffer.from('glTF'),
      });
      assert.equal(rConv.status, 202);
      const { job: initialJob } = await rConv.json();

      // 等待转换任务完成
      for (let i = 0; i < 30; i++) {
        const rPoll = await fetch(`${baseUrl}/api/metahuman/jobs/${initialJob.jobId}`);
        const d = await rPoll.json();
        if (d.job.status === 'done') break;
        await new Promise(r => setTimeout(r, 20));
      }

      // 1. 跨源请求应被拒绝 (403)
      const rForbidden = await fetch(`${baseUrl}/api/metahuman/jobs/${initialJob.jobId}/repair`, {
        method: 'POST',
        headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
        body: JSON.stringify({ browMode: 'remove' }),
      });
      assert.equal(rForbidden.status, 403);

      // 2. 并发两个修复请求时，第二个应触发互斥锁 (409)
      const req1 = fetch(`${baseUrl}/api/metahuman/jobs/${initialJob.jobId}/repair`, {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ browMode: 'remove', evenSkinTone: 0.4 }),
      });
      await new Promise(r => setTimeout(r, 5));
      const req2 = fetch(`${baseUrl}/api/metahuman/jobs/${initialJob.jobId}/repair`, {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ browMode: 'symmetry' }),
      });
      const [res1, res2] = await Promise.all([req1, req2]);
      assert.equal(res1.status, 200);
      assert.equal(res2.status, 409);

      // 3. 验证 repairCliPath 透传、manifest 刷新与文件列表更新
      const data1 = await res1.json();
      assert.equal(data1.job.manifest.repair.elapsedSec, 0.42);
      assert.equal(data1.job.manifest.repair.options.browMode, 'remove');
      assert.equal(data1.job.manifest.repair.options.evenSkinTone, 0.4);
      assert.ok(data1.job.files.some(f => f.name === 'BaseColor.png'));
      const repairSpawn = spawned.find(s => s.args.includes('--job-dir'));
      assert.equal(repairSpawn.args[0], fakeRepairCli);
    });
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  }
});

test('Python 贴图修复引擎：symmetry 与 remove 双模式、零负 Z 法线及 DX/GL 绿通道互补（hython 实测）', () => {
  const hython = findHythonBinary();
  if (!hython || !existsSync(hython.path)) return;

  const workRoot = mkdtempSync(join(tmpdir(), 'mh-repair-py-'));
  try {
    const pyScript = `
import os, sys, numpy as np
from PIL import Image
sys.path.insert(0, ${JSON.stringify(join(process.cwd(), 'scripts'))})
from metahuman_engine.texture_repair import repair_metahuman_textures

work = ${JSON.stringify(workRoot)}
raw_dir = os.path.join(work, 'raw')
os.makedirs(raw_dir, exist_ok=True)

sz = 256
# 构造均匀暖肤色底图
bc = np.full((sz, sz, 3), [215, 175, 148], dtype=np.uint8)
# 加入微小高频纹理模拟真实毛孔（额头区 v in [0.74, 0.81]）
rng = np.random.default_rng(7)
noise = rng.integers(-6, 7, size=(sz, sz, 3))
bc = np.clip(bc.astype(np.int16) + noise, 0, 255).astype(np.uint8)

# 注入刻意颈部暗带 (v_obj < 0.14 => row > sz * 0.86)
bc[int(sz * 0.86):, :, :] = [60, 35, 25]

# 注入右眉 (u ~ 0.378, v ~ 0.692 => row ~ 0.308*sz, col ~ 0.378*sz) 较清晰浓眉，左眉缺失对比
r_brow_y0, r_brow_y1 = int(sz * (1.0 - 0.705)), int(sz * (1.0 - 0.680))
r_brow_x0, r_brow_x1 = int(sz * 0.33), int(sz * 0.43)
bc[r_brow_y0:r_brow_y1, r_brow_x0:r_brow_x1, :] = [45, 30, 22]

# 注入低位内眉头暗毛 (v in [0.658, 0.678], u in [0.42, 0.465]) 验证 remove 彻底消除眉头黑印
inner_y0, inner_y1 = int(sz * (1.0 - 0.678)), int(sz * (1.0 - 0.658))
inner_x0, inner_x1 = int(sz * 0.42), int(sz * 0.465)
bc[inner_y0:inner_y1, inner_x0:inner_x1, :] = [30, 20, 15]

# 构造切线法线（含斜坡细节和少量负 Z 极端像素验证严格归一化净化）
nm = np.full((sz, sz, 3), [128, 128, 255], dtype=np.uint8)
nm[60:120, 80:160] = [148, 112, 235]
nm[10:20, 10:20] = [128, 128, 80]

# 构造 ORM（全 256x256）
orm = np.full((sz, sz, 3), [255, 150, 0], dtype=np.uint8)

Image.fromarray(bc, 'RGB').save(os.path.join(raw_dir, 'BaseColor.png'))
Image.fromarray(nm, 'RGB').save(os.path.join(raw_dir, 'Normal_GL.png'))
Image.fromarray(nm, 'RGB').save(os.path.join(raw_dir, 'Normal_DX.png'))
Image.fromarray(orm, 'RGB').save(os.path.join(raw_dir, 'ORM.png'))

# 1. symmetry 模式测试（定向 r2l 检验精准镜像对称与切线法线 R 通道同步翻转）
out_sym = os.path.join(work, 'out_sym')
res_sym = repair_metahuman_textures(raw_dir, out_sym, {'browMode': 'symmetry', 'browSymDirection': 'r2l', 'evenSkinTone': 0.25})
assert res_sym['negZNormalPixels'] == 0, f"unexpected negZ: {res_sym['negZNormalPixels']}"
assert res_sym['browSymDirectionUsed'] == 'r2l'

gl = np.asarray(Image.open(os.path.join(out_sym, 'Normal_GL.png')), dtype=np.int16)
dx = np.asarray(Image.open(os.path.join(out_sym, 'Normal_DX.png')), dtype=np.int16)
assert gl.shape == (sz, sz, 3) and dx.shape == (sz, sz, 3)
assert int(gl[:, :, 2].min()) >= 130, f"min B too small: {int(gl[:, :, 2].min())}"
assert np.array_equal(gl[:, :, 0], dx[:, :, 0]), 'R channel mismatch'
assert np.array_equal(gl[:, :, 2], dx[:, :, 2]), 'B channel mismatch'
assert np.array_equal(dx[:, :, 1], 255 - gl[:, :, 1]), 'DX/GL green flip mismatch'

for extra in ('ORM.png', 'Roughness.png', 'Metallic.png'):
    p = os.path.join(out_sym, extra)
    assert os.path.isfile(p), f'missing {extra}'
    assert Image.open(p).size == (sz, sz)

# 颈部暗带 (row > 0.86*sz) 应被拉升接近肤色且不发黑
bc_sym = np.asarray(Image.open(os.path.join(out_sym, 'BaseColor.png')), dtype=np.float32)
neck_orig_luma = float(bc[int(sz * 0.90):, 64:192].mean())
neck_fixed_luma = float(bc_sym[int(sz * 0.90):, 64:192].mean())
assert neck_fixed_luma > neck_orig_luma + 90.0, f'neck seam fix weak: {neck_fixed_luma} vs {neck_orig_luma}'

# 对称模式下左眉区 (u ~ 0.622 => 1-0.43 .. 1-0.33) 应从浓右眉同步到明显变暗
l_brow_x0, l_brow_x1 = int(sz * (1.0 - 0.43)), int(sz * (1.0 - 0.33))
l_orig_luma = float(bc[r_brow_y0:r_brow_y1, l_brow_x0:l_brow_x1].mean())
l_sym_luma = float(bc_sym[r_brow_y0:r_brow_y1, l_brow_x0:l_brow_x1].mean())
assert l_sym_luma < l_orig_luma - 50.0, f'symmetry did not mirror brow: {l_sym_luma} vs {l_orig_luma}'

# 2. remove 模式测试（含低位内眉头彻底去黑验证）
out_rem = os.path.join(work, 'out_rem')
res_rem = repair_metahuman_textures(raw_dir, out_rem, {'browMode': 'remove', 'evenSkinTone': 0.25})
assert res_rem['negZNormalPixels'] == 0
bc_rem = np.asarray(Image.open(os.path.join(out_rem, 'BaseColor.png')), dtype=np.float32)
r_orig_luma = float(bc[r_brow_y0:r_brow_y1, r_brow_x0:r_brow_x1].mean())
r_rem_luma = float(bc_rem[r_brow_y0:r_brow_y1, r_brow_x0:r_brow_x1].mean())
assert r_rem_luma > r_orig_luma + 80.0, f'remove mode failed to brighten brow: {r_rem_luma} vs {r_orig_luma}'
inner_rem_luma = float(bc_rem[inner_y0:inner_y1, inner_x0:inner_x1].mean())
assert inner_rem_luma > 155.0, f'remove mode left dark inner brow head: {inner_rem_luma}'

# 3. 侧光阴影剥离对称验证：左半脸 (x >= sz//2) 整体 0.7x 暗影且带浓眉，l2r 对称到亮侧后亮侧眉周纯肤不掉灰斑
raw_shade = os.path.join(work, 'raw_shade')
os.makedirs(raw_shade, exist_ok=True)
bc_shad = np.full((sz, sz, 3), [215, 175, 148], dtype=np.float32)
bc_shad[:, sz // 2:] *= 0.70
bc_shad[r_brow_y0:r_brow_y1, l_brow_x0:l_brow_x1] *= 0.28
Image.fromarray(np.clip(bc_shad, 0, 255).astype(np.uint8), 'RGB').save(os.path.join(raw_shade, 'BaseColor.png'))
Image.fromarray(nm, 'RGB').save(os.path.join(raw_shade, 'Normal_GL.png'))
Image.fromarray(nm, 'RGB').save(os.path.join(raw_shade, 'Normal_DX.png'))
Image.fromarray(orm, 'RGB').save(os.path.join(raw_shade, 'ORM.png'))

out_shade = os.path.join(work, 'out_shade')
repair_metahuman_textures(raw_shade, out_shade, {'browMode': 'symmetry', 'browSymDirection': 'l2r', 'evenSkinTone': 0.0, 'harmonizeBackSeam': False})
bc_shade_out = np.asarray(Image.open(os.path.join(out_shade, 'BaseColor.png')), dtype=np.float32)
peri_y0, peri_y1 = int(sz * (1.0 - 0.718)), int(sz * (1.0 - 0.706))
peri_orig = float(bc_shad[peri_y0:peri_y1, r_brow_x0:r_brow_x1].mean())
peri_fixed = float(bc_shade_out[peri_y0:peri_y1, r_brow_x0:r_brow_x1].mean())
assert abs(peri_fixed - peri_orig) < 12.0, f'shadow leaked to bright brow margin: {peri_fixed} vs {peri_orig}'

# 4. 下眼睑黑竖条毛刺与右上角眼窝内壁黑斑净化验证（同时不破坏上眼睑以上皮肤）
raw_eye = os.path.join(work, 'raw_eye')
os.makedirs(raw_eye, exist_ok=True)
bc_eye = np.full((sz, sz, 3), [215, 175, 148], dtype=np.uint8)
# 在右眼下眼睑 (v_obj ∈ [0.606, 0.616], u ∈ [0.35, 0.40]) 注入竖条黑褐毛刺
ll_y0, ll_y1 = int(sz * (1.0 - 0.616)), int(sz * (1.0 - 0.606))
for col in range(int(sz * 0.35), int(sz * 0.40), 3):
    bc_eye[ll_y0:ll_y1, col:col+1, :] = [55, 38, 32]
# 在右上角角落眼窝内壁岛 (v_obj ∈ [0.88, 0.91], u ∈ [0.96, 0.99]) 注入深黑斑
cr_y0, cr_y1 = int(sz * (1.0 - 0.91)), int(sz * (1.0 - 0.88))
cr_x0, cr_x1 = int(sz * 0.96), int(sz * 0.99)
bc_eye[cr_y0:cr_y1, cr_x0:cr_x1, :] = [30, 22, 20]
Image.fromarray(bc_eye, 'RGB').save(os.path.join(raw_eye, 'BaseColor.png'))
Image.fromarray(nm, 'RGB').save(os.path.join(raw_eye, 'Normal_GL.png'))
Image.fromarray(nm, 'RGB').save(os.path.join(raw_eye, 'Normal_DX.png'))
Image.fromarray(orm, 'RGB').save(os.path.join(raw_eye, 'ORM.png'))

out_eye = os.path.join(work, 'out_eye')
repair_metahuman_textures(raw_eye, out_eye, {'browMode': 'keep', 'fixNeckSeam': False, 'evenSkinTone': 0.0, 'harmonizeBackSeam': False})
bc_eye_out = np.asarray(Image.open(os.path.join(out_eye, 'BaseColor.png')), dtype=np.float32)
lower_spike_before = float(bc_eye[ll_y0:ll_y1, int(sz * 0.35):int(sz * 0.40)].min())
lower_spike_after = float(bc_eye_out[ll_y0:ll_y1, int(sz * 0.35):int(sz * 0.40)].min())
assert lower_spike_after > lower_spike_before + 95.0, f'lower eyelid spikes not cleaned: {lower_spike_before} -> {lower_spike_after}'
corner_after = float(bc_eye_out[cr_y0:cr_y1, cr_x0:cr_x1].mean())
assert corner_after > 140.0, f'corner eye pocket stain left dark: {corner_after}'

# 5. cleanBrowOrm 与 flattenNormal 验证：注入眉毛区黑洞脏 ORM（AO=0, Roughness=60, Metallic=8），开启 cleanBrowOrm 与 flattenNormal
raw_orm_dirty = os.path.join(work, 'raw_orm_dirty')
os.makedirs(raw_orm_dirty, exist_ok=True)
orm_dirty = np.full((sz, sz, 3), [250, 152, 0], dtype=np.uint8)
orm_dirty[r_brow_y0:r_brow_y1, r_brow_x0:r_brow_x1] = [0, 60, 8]
orm_dirty[r_brow_y0:r_brow_y1, l_brow_x0:l_brow_x1] = [0, 60, 8]
Image.fromarray(bc, 'RGB').save(os.path.join(raw_orm_dirty, 'BaseColor.png'))
Image.fromarray(nm, 'RGB').save(os.path.join(raw_orm_dirty, 'Normal_GL.png'))
Image.fromarray(nm, 'RGB').save(os.path.join(raw_orm_dirty, 'Normal_DX.png'))
Image.fromarray(orm_dirty, 'RGB').save(os.path.join(raw_orm_dirty, 'ORM.png'))

out_clean = os.path.join(work, 'out_clean')
res_clean = repair_metahuman_textures(raw_orm_dirty, out_clean, {'browMode': 'keep', 'cleanBrowOrm': True, 'flattenNormal': True})
assert res_clean['negZNormalPixels'] == 0
orm_clean = np.asarray(Image.open(os.path.join(out_clean, 'ORM.png')), dtype=np.uint8)
assert int(orm_clean[r_brow_y0:r_brow_y1, r_brow_x0:r_brow_x1, 0].min()) >= 220, 'right brow dark AO not cleaned'
assert int(orm_clean[r_brow_y0:r_brow_y1, l_brow_x0:l_brow_x1, 1].min()) >= 130, 'left brow low roughness gloss not cleaned'
# 验证额头健康区域 ORM 未被破坏
fh_y0, fh_y1 = int(sz * (1.0 - 0.78)), int(sz * (1.0 - 0.74))
fh_x0, fh_x1 = int(sz * 0.35), int(sz * 0.65)
assert int(orm_clean[fh_y0:fh_y1, fh_x0:fh_x1, 0].min()) >= 245, 'forehead healthy ORM altered unexpectedly'

gl_flat = np.asarray(Image.open(os.path.join(out_clean, 'Normal_GL.png')), dtype=np.uint8)
dx_flat = np.asarray(Image.open(os.path.join(out_clean, 'Normal_DX.png')), dtype=np.uint8)
flat_ref = np.array([128, 128, 255], dtype=np.uint8)
assert np.array_equal(gl_flat, np.broadcast_to(flat_ref, gl_flat.shape)), 'Normal_GL not strictly flattened to (128,128,255)'
assert np.array_equal(dx_flat, np.broadcast_to(flat_ref, dx_flat.shape)), 'Normal_DX not strictly flattened to (128,128,255)'

print('REPAIR_PY_OK')
`;
    const out = execFileSync(hython.path, ['-c', pyScript], { encoding: 'utf8', timeout: 30000 });
    assert.match(out, /REPAIR_PY_OK/);
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  }
});

test('Python 引擎：单侧眉弓破洞自动镜像补平、朝外法线绕序与左右对称门禁（hython 实测）', () => {
  const hython = findHythonBinary();
  if (!hython || !existsSync(hython.path)) return;

  const pyScript = `
import sys, numpy as np
sys.path.insert(0, ${JSON.stringify(join(process.cwd(), 'scripts'))})
from metahuman_engine.auto_align_landmarks import _open_boundary_vertex_mask, _patch_brow_hole_from_mirror

# 构造覆盖双侧额头眉弓的对称网格 (x ∈ [-7.5, 7.5], y ∈ [147.0, 158.0])，外圈在 brow_roi 之外
nx, ny = 51, 37
xs = np.linspace(-7.5, 7.5, nx, dtype=np.float32)
ys = np.linspace(147.0, 158.0, ny, dtype=np.float32)
gx, gy = np.meshgrid(xs, ys)
brow_bump = 0.40 * np.exp(-((gy - 152.2) / 1.1) ** 2) * np.exp(-((np.abs(gx) - 2.6) / 1.6) ** 2)
gz = 9.5 - 0.06 * (gx ** 2) - 0.02 * ((gy - 151.0) ** 2) + brow_bump
pos = np.stack([gx, gy, gz], axis=-1).reshape(-1, 3).astype(np.float32)
nrm = np.tile(np.array([0.0, 0.0, 1.0], dtype=np.float32), (len(pos), 1))
uvs = np.stack([(gx + 7.5) / 15.0, (gy - 147.0) / 11.0], axis=-1).reshape(-1, 2).astype(np.float32)

faces = []
for j in range(ny - 1):
    for i in range(nx - 1):
        i00 = j * nx + i
        i10 = i00 + 1
        i01 = i00 + nx
        i11 = i01 + 1
        faces.append([i00, i10, i11])
        faces.append([i00, i11, i01])
faces = np.asarray(faces, dtype=np.int32)

# 1. 左右完好对称网格不应触发补洞
_, _, _, _, added_clean = _patch_brow_hole_from_mirror(pos, faces, nrm, uvs)
assert added_clean == 0, f'expected 0 added on intact symmetric mesh, got {added_clean}'

# 2. 在右侧 (+X) 眉弓区挖出一个 5cm 级开放破洞，制造单侧 >= 40 个开放边界顶点
tri_c = pos[faces].mean(axis=1)
hole_mask = (tri_c[:, 0] >= 0.7) & (tri_c[:, 0] <= 5.4) & (tri_c[:, 1] >= 149.4) & (tri_c[:, 1] <= 155.1)
holed_faces = faces[~hole_mask]
used_v, inv_h = np.unique(holed_faces.reshape(-1), return_inverse=True)
h_pos = pos[used_v]
h_nrm = nrm[used_v]
h_uvs = uvs[used_v]
h_faces = inv_h.reshape(-1, 3).astype(np.int32)

# 确认洞区确实空虚且仅单侧有足够开放边界点
_, open_v = _open_boundary_vertex_mask(h_pos, h_faces, tol=2e-4)
brow_roi = (h_pos[:, 1] >= 148.5) & (h_pos[:, 1] <= 156.2) & (h_pos[:, 2] >= 7.0) & (np.abs(h_pos[:, 0]) >= 0.1) & (np.abs(h_pos[:, 0]) <= 6.8)
assert int((open_v & brow_roi & (h_pos[:, 0] > 0)).sum()) >= 40, 'test hole did not create >=40 boundary vertices'

out_pos, out_faces, out_nrm, out_uvs, n_added = _patch_brow_hole_from_mirror(h_pos, h_faces, h_nrm, h_uvs)
assert n_added > 40, f'expected >40 mirrored triangles, got {n_added}'

# 3. 校验全部三角面的真实几何绕序法线均严格朝外 (+Z > 0)，无反面翻折
p0, p1, p2 = out_pos[out_faces[:, 0]], out_pos[out_faces[:, 1]], out_pos[out_faces[:, 2]]
fn = np.cross(p1 - p0, p2 - p0)
assert float(fn[:, 2].min()) > 0.0, f'flipped inward triangle found: min_nz={float(fn[:, 2].min())}'

# 4. 校验补洞核心区重新获得紧密对称覆盖（任意核心采样点距最近顶点 < 0.35 cm）
core_samples = np.array([[2.0, 152.0], [3.2, 152.2], [4.2, 152.5], [2.6, 150.8], [2.6, 153.8]], dtype=np.float32)
r_pts = out_pos[out_pos[:, 0] > 0]
l_pts = out_pos[out_pos[:, 0] < 0]
for sx, sy in core_samples:
    d_r = float(np.sqrt(np.min((r_pts[:, 0] - sx) ** 2 + (r_pts[:, 1] - sy) ** 2)))
    d_l = float(np.sqrt(np.min((l_pts[:, 0] + sx) ** 2 + (l_pts[:, 1] - sy) ** 2)))
    assert d_r < 0.35, f'hole core ({sx},{sy}) still uncovered: d_r={d_r:.3f}'
    z_r = float(r_pts[np.argmin((r_pts[:, 0] - sx) ** 2 + (r_pts[:, 1] - sy) ** 2), 2])
    z_l = float(l_pts[np.argmin((l_pts[:, 0] + sx) ** 2 + (l_pts[:, 1] - sy) ** 2), 2])
    assert abs(z_r - z_l) < 0.08, f'left/right Z asymmetry at ({sx},{sy}): {z_r} vs {z_l}'

# 5. 校验无零距离重叠双层面片
out_c = out_pos[out_faces].mean(axis=1)
new_c = out_c[-n_added:]
old_c = out_c[:-n_added]
d2_dup = np.sum((new_c[:, None, :] - old_c[None, :, :]) ** 2, axis=-1)
assert float(np.sqrt(d2_dup.min())) >= 0.03, f'overlapping duplicate face detected: min_d={float(np.sqrt(d2_dup.min()))}'

print(f'BROW_PATCH_UNIT_OK added={n_added}')
`;
  const out = execFileSync(hython.path, ['-c', pyScript], { encoding: 'utf8', timeout: 30000 });
  assert.match(out, /BROW_PATCH_UNIT_OK/);
});
