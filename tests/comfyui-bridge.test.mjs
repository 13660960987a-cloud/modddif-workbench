import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ComfyError,
  normalizeComfyUrl,
  probeComfyUI,
  buildComfyWorkflow,
  runComfyGeneration,
} from '../scripts/comfyui-bridge.mjs';

const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PNG_BYTES = Buffer.from(PNG_1X1.split(',')[1], 'base64');

test('normalizeComfyUrl 仅放行本机 loopback 地址并拦截外网', () => {
  assert.equal(normalizeComfyUrl(), 'http://127.0.0.1:8188');
  assert.equal(normalizeComfyUrl('http://localhost:8189/'), 'http://localhost:8189');
  assert.throws(() => normalizeComfyUrl('https://evil.example.com:8188'), ComfyError);
  assert.throws(() => normalizeComfyUrl('http://192.168.1.20:8188'), ComfyError);
  assert.throws(() => normalizeComfyUrl('ftp://127.0.0.1:8188'), ComfyError);
});

test('probeComfyUI 在线时提取底模与 ControlNet 列表，离线时优雅降级不抛错', async () => {
  const onlineRes = await probeComfyUI('http://127.0.0.1:8188', {
    fetchImpl: async url => {
      if (String(url).endsWith('/object_info')) {
        return Response.json({
          CheckpointLoaderSimple: { input: { required: { ckpt_name: [['sd_xl_base_1.0.safetensors', 'juggernautXL.safetensors']] } } },
          ControlNetLoader: { input: { required: { control_net_name: [['controlnet-depth-sdxl.safetensors', 'controlnet-normalbae-sdxl.safetensors']] } } },
          UNETLoader: { input: { required: { unet_name: [['flux1-depth-dev.safetensors']] } } },
          CLIPLoader: { input: { required: { clip_name: [['t5xxl_fp8_e4m3fn.safetensors', 'clip_l.safetensors']] } } },
          VAELoader: { input: { required: { vae_name: [['ae.safetensors']] } } },
          IPAdapterUnifiedLoader: { input: {} },
          InstructPixToPixConditioning: { input: {} },
        });
      }
      return new Response('{}', { status: 404 });
    },
  });
  assert.equal(onlineRes.connected, true);
  assert.equal(onlineRes.ready, true);
  assert.equal(onlineRes.checkpoints.length, 2);
  assert.equal(onlineRes.depthControlNet, 'controlnet-depth-sdxl.safetensors');
  assert.equal(onlineRes.normalControlNet, 'controlnet-normalbae-sdxl.safetensors');
  assert.equal(onlineRes.hasIpAdapter, true);
  assert.equal(onlineRes.hasFluxDepth, true);

  const offlineRes = await probeComfyUI('http://127.0.0.1:8188', {
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED');
    },
  });
  assert.equal(offlineRes.connected, false);
  assert.equal(offlineRes.ready, false);
  assert.match(offlineRes.reason, /未检测到本地 ComfyUI/);
  assert.deepEqual(offlineRes.checkpoints, []);
});

test('buildComfyWorkflow 支持 sdxl-dual-cn、flux-depth 与 custom-template 占位符注入', () => {
  const sdxl = buildComfyWorkflow({
    preset: 'sdxl-dual-cn',
    checkpoint: 'my_sdxl.safetensors',
    depthControlNet: 'depth_cn.safetensors',
    normalControlNet: 'normal_cn.safetensors',
    baseImage: 'b.png',
    depthImage: 'd.png',
    normalImage: 'n.png',
    depthStrength: 0.92,
    normalStrength: 0.77,
    denoise: 0.72,
    steps: 28,
    seed: 12345,
  });
  assert.equal(sdxl['1'].inputs.ckpt_name, 'my_sdxl.safetensors');
  assert.equal(sdxl['6'].inputs.image, 'd.png');
  assert.equal(sdxl['8'].inputs.strength, 0.92);
  assert.equal(sdxl['9'].inputs.image, 'n.png');
  assert.equal(sdxl['11'].inputs.strength, 0.77);
  assert.equal(sdxl['15'].inputs.denoise, 0.72);
  assert.equal(sdxl['15'].inputs.steps, 28);
  assert.equal(sdxl['15'].inputs.seed, 12345);

  const flux = buildComfyWorkflow({
    preset: 'flux-depth',
    unet: 'flux1-depth-dev.safetensors',
    baseImage: 'b2.png',
    depthImage: 'd2.png',
    steps: 20,
    denoise: 0.85,
  });
  assert.equal(flux['1'].class_type, 'UNETLoader');
  assert.equal(flux['1'].inputs.unet_name, 'flux1-depth-dev.safetensors');
  assert.equal(flux['7'].inputs.image, 'd2.png');
  assert.equal(flux['11'].inputs.steps, 20);

  const custom = buildComfyWorkflow({
    preset: 'custom-template',
    baseImage: 'u_base.png',
    depthImage: 'u_depth.png',
    normalImage: 'u_normal.png',
    maskImage: 'u_mask.png',
    referenceImage: 'u_ref.png',
    prompt: 'albedo face skin',
    steps: 16,
    customWorkflowJson: JSON.stringify({
      '10': { class_type: 'LoadImage', inputs: { image: '{{BASE_IMAGE}}' } },
      '11': { class_type: 'LoadImage', inputs: { image: '{{DEPTH_IMAGE}}' } },
      '12': { class_type: 'LoadImage', inputs: { image: '{{NORMAL_IMAGE}}' } },
      '13': { class_type: 'LoadImage', inputs: { image: '{{MASK_IMAGE}}' } },
      '14': { class_type: 'LoadImage', inputs: { image: '{{REF_IMAGE}}' } },
      '15': { class_type: 'CLIPTextEncode', inputs: { text: '{{PROMPT}}' } },
      '16': { class_type: 'KSampler', inputs: { steps: '{{STEPS}}' } },
    }),
  });
  assert.equal(custom['10'].inputs.image, 'u_base.png');
  assert.equal(custom['11'].inputs.image, 'u_depth.png');
  assert.equal(custom['12'].inputs.image, 'u_normal.png');
  assert.equal(custom['13'].inputs.image, 'u_mask.png');
  assert.equal(custom['14'].inputs.image, 'u_ref.png');
  assert.equal(custom['15'].inputs.text, 'albedo face skin');
  assert.equal(custom['16'].inputs.steps, 16);
});

test('runComfyGeneration 完成上传 -> 提交 -> 轮询 -> 取回整套闭环，并支持 AbortSignal 触发 interrupt', async () => {
  const uploaded = [];
  let historyChecks = 0;
  let interrupted = false;

  const res = await runComfyGeneration({
    baseUrl: 'http://127.0.0.1:8188',
    baseImage: PNG_1X1,
    depthImage: PNG_1X1,
    normalImage: PNG_1X1,
    referenceImage: PNG_1X1,
    workflowOptions: { preset: 'sdxl-dual-cn', depthControlNet: 'depth.safetensors', normalControlNet: 'normal.safetensors' },
    pollIntervalMs: 5,
    fetchImpl: async (url, init = {}) => {
      const s = String(url);
      if (s.endsWith('/upload/image')) {
        const file = init.body.get('image');
        uploaded.push(file.name);
        return Response.json({ name: `uploaded_${file.name}` });
      }
      if (s.endsWith('/prompt')) {
        const body = JSON.parse(init.body);
        assert.match(body.prompt['4'].inputs.image, /^uploaded_yw_base_/);
        assert.match(body.prompt['6'].inputs.image, /^uploaded_yw_depth_/);
        assert.match(body.prompt['9'].inputs.image, /^uploaded_yw_normal_/);
        return Response.json({ prompt_id: 'pid-999' });
      }
      if (s.includes('/history/pid-999')) {
        historyChecks++;
        if (historyChecks < 2) return Response.json({});
        return Response.json({
          'pid-999': {
            status: { status_str: 'success' },
            outputs: {
              '14': { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] },
            },
          },
        });
      }
      if (s.includes('/view?')) {
        return new Response(PNG_BYTES, { status: 200, headers: { 'Content-Type': 'image/png' } });
      }
      throw new Error(`unexpected url ${s}`);
    },
  });

  assert.equal(uploaded.length, 4);
  assert.equal(res.promptId, 'pid-999');
  assert.ok(res.image.startsWith('data:image/png;base64,'));
  assert.equal(historyChecks, 2);

  // AbortSignal 取消时自动调用 /interrupt 并抛出 499 错误
  const ac = new AbortController();
  const pending = runComfyGeneration({
    baseUrl: 'http://127.0.0.1:8188',
    baseImage: PNG_1X1,
    pollIntervalMs: 10,
    signal: ac.signal,
    fetchImpl: async url => {
      const s = String(url);
      if (s.endsWith('/upload/image')) return Response.json({ name: 'u.png' });
      if (s.endsWith('/prompt')) return Response.json({ prompt_id: 'pid-abort' });
      if (s.includes('/history/')) return Response.json({});
      if (s.endsWith('/interrupt')) {
        interrupted = true;
        return Response.json({ ok: true });
      }
      throw new Error(`unexpected ${s}`);
    },
  });
  setTimeout(() => ac.abort(), 25);
  await assert.rejects(pending, err => err instanceof ComfyError && err.status === 499);
  await new Promise(r => setTimeout(r, 15));
  assert.equal(interrupted, true);
});
