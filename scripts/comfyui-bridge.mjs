/**
 * 本地 ComfyUI 几何硬控桥接模块：
 * - 严格限定仅连接本机回环地址（localhost / 127.0.0.1），杜绝 SSRF；
 * - 探测本机 Checkpoint / UNet / Depth & Normal ControlNet / IP-Adapter 就绪状态；
 * - 自动组装 SDXL Depth+Normal 双控、Flux Depth 或自定义占位符工作流 JSON 并驱动推理与中止。
 */

const ALLOWED_LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);
const MAX_UPLOAD_IMAGE_BYTES = 64 * 1024 * 1024;

export class ComfyError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/**
 * 校验并规范化本机 ComfyUI 服务地址，仅放行 http(s)://127.0.0.1:* 或 localhost:*。
 * @param {string} [raw]
 * @returns {string}
 */
export function normalizeComfyUrl(raw = 'http://127.0.0.1:8188') {
  const input = String(raw || 'http://127.0.0.1:8188').trim();
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw new ComfyError('ComfyUI 服务地址格式无效，例如 http://127.0.0.1:8188。', 400);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new ComfyError('ComfyUI 地址仅支持 HTTP(S) 协议。', 400);
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new ComfyError('ComfyUI 地址不能包含认证信息、查询串或片段。', 400);
  }
  if (!ALLOWED_LOCAL_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new ComfyError('出于安全限制，ComfyUI 桥接仅允许连接本机 127.0.0.1 或 localhost 地址。', 403);
  }
  parsed.pathname = parsed.pathname.replace(/\/+$/, '');
  return parsed.toString().replace(/\/+$/, '');
}

function detectImageMime(bytes) {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return { mime: 'image/png', ext: 'png' };
  }
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    return { mime: 'image/webp', ext: 'webp' };
  }
  throw new ComfyError('图片数据格式不受支持，仅支持 PNG、JPEG 或 WebP。', 400);
}

function decodeImageDataUrl(dataUrl, label = '图片') {
  const match = typeof dataUrl === 'string' && dataUrl.match(/^data:image\/(?:png|jpeg|jpg|webp);base64,([\s\S]+)$/i);
  if (!match) throw new ComfyError(`${label}必须是 PNG、JPEG 或 WebP Base64 DataURL。`, 400);
  const bytes = Buffer.from(match[1], 'base64');
  if (!bytes.length || bytes.length > MAX_UPLOAD_IMAGE_BYTES) {
    throw new ComfyError(`${label}大小无效或超过 64 MB 限制。`, 413);
  }
  const { mime, ext } = detectImageMime(bytes);
  return { bytes, mime, ext };
}

function extractInputChoices(nodeDef, key) {
  const list = nodeDef?.input?.required?.[key]?.[0];
  return Array.isArray(list) ? list.filter(x => typeof x === 'string' && x.length > 0) : [];
}

/**
 * 探测本机 ComfyUI 在线状态、可用基础模型、Depth/Normal ControlNet 与 IP-Adapter 节点。
 * @param {string} [rawUrl='http://127.0.0.1:8188']
 * @param {object} [options]
 * @returns {Promise<object>}
 */
export async function probeComfyUI(rawUrl = 'http://127.0.0.1:8188', { fetchImpl = fetch, timeoutMs = 4000 } = {}) {
  const baseUrl = normalizeComfyUrl(rawUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const resp = await fetchImpl(`${baseUrl}/object_info`, { method: 'GET', redirect: 'manual', signal: controller.signal });
    if (!resp.ok) {
      return {
        connected: false,
        ready: false,
        baseUrl,
        reason: `ComfyUI 返回异常状态 HTTP ${resp.status}`,
        checkpoints: [],
        unets: [],
        clips: [],
        vaes: [],
        controlnets: [],
        depthControlNet: '',
        normalControlNet: '',
        hasIpAdapter: false,
        hasFluxDepth: false,
        recommendedPreset: 'sdxl-dual-cn',
        missingTips: ['请确认本机 ComfyUI 正在运行且可访问 /object_info。'],
      };
    }
    const info = await resp.json();
    const checkpoints = extractInputChoices(info?.CheckpointLoaderSimple, 'ckpt_name');
    const unets = extractInputChoices(info?.UNETLoader, 'unet_name');
    const clips = extractInputChoices(info?.DualCLIPLoader, 'clip_name1');
    const vaes = extractInputChoices(info?.VAELoader, 'vae_name');
    const controlnets = extractInputChoices(info?.ControlNetLoader, 'control_net_name');

    const depthControlNet =
      controlnets.find(n => /depth/i.test(n)) ||
      controlnets.find(n => /union|promax/i.test(n)) ||
      '';
    const normalControlNet =
      controlnets.find(n => /normal/i.test(n)) ||
      controlnets.find(n => /union|promax/i.test(n)) ||
      '';
    const hasIpAdapter = Boolean(info?.IPAdapterUnifiedLoader || info?.IPAdapterApply);
    const hasFluxDepthNode = Boolean(info?.InstructPixToPixConditioning);
    const fluxDepthUnet = unets.find(n => /depth/i.test(n)) || '';
    const hasFluxDepth = hasFluxDepthNode && (Boolean(fluxDepthUnet) || checkpoints.some(n => /depth/i.test(n)));
    const hasSdxlControl = Boolean(checkpoints.length && (depthControlNet || normalControlNet));

    const missingTips = [];
    if (!checkpoints.length && !unets.length) {
      missingTips.push('未检测到 Checkpoint 或 Flux UNet 权重。');
    }
    if (!depthControlNet && !hasFluxDepth) {
      missingTips.push('未检测到 Depth ControlNet 或 Flux Depth 模型，建议放入 models/controlnet/。');
    }
    if (!normalControlNet && !hasFluxDepth) {
      missingTips.push('未检测到 Normal ControlNet，将退化为单 Depth 几何约束。');
    }
    if (!hasIpAdapter) {
      missingTips.push('未安装 ComfyUI_IPAdapter_plus，参考图将通过提示词与底色引导（可选装）。');
    }

    const recommendedPreset = hasFluxDepth ? 'flux-depth' : 'sdxl-dual-cn';
    return {
      connected: true,
      ready: hasFluxDepth || hasSdxlControl,
      baseUrl,
      checkpoints,
      unets,
      clips,
      vaes,
      controlnets,
      depthControlNet,
      normalControlNet,
      fluxDepthUnet,
      hasIpAdapter,
      hasFluxDepth,
      recommendedPreset,
      missingTips,
    };
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    return {
      connected: false,
      ready: false,
      baseUrl,
      reason: isTimeout
        ? `连接本机 ComfyUI 超时（>${Math.round(timeoutMs / 1000)}s），请确认服务已在 ${baseUrl} 启动。`
        : `未检测到本地 ComfyUI 服务（${baseUrl}）：${err?.message || '连接被拒绝'}`,
      checkpoints: [],
      unets: [],
      clips: [],
      vaes: [],
      controlnets: [],
      depthControlNet: '',
      normalControlNet: '',
      hasIpAdapter: false,
      hasFluxDepth: false,
      recommendedPreset: 'sdxl-dual-cn',
      missingTips: [`请先在本机启动 ComfyUI（监听 ${baseUrl}），或选择「自定义工作流 JSON」。`],
    };
  } finally {
    clearTimeout(timer);
  }
}

function replaceTemplatePlaceholders(node, replacements) {
  if (typeof node === 'string') {
    if (Object.prototype.hasOwnProperty.call(replacements, node) && typeof replacements[node] === 'number') {
      return replacements[node];
    }
    let out = node;
    for (const [token, val] of Object.entries(replacements)) {
      if (out.includes(token)) {
        out = out.split(token).join(String(val ?? ''));
      }
    }
    return out;
  }
  if (Array.isArray(node)) {
    return node.map(item => replaceTemplatePlaceholders(item, replacements));
  }
  if (node && typeof node === 'object') {
    const res = {};
    for (const [k, v] of Object.entries(node)) {
      res[k] = replaceTemplatePlaceholders(v, replacements);
    }
    return res;
  }
  return node;
}

/**
 * 纯函数：根据选定预设与几何引导文件名构建合法的 ComfyUI API Prompt 工作流 JSON。
 * @param {object} [options]
 * @returns {Record<string, any>}
 */
export function buildComfyWorkflow(options = {}) {
  const {
    preset = 'sdxl-dual-cn',
    prompt = 'clean unlit albedo skin and material texture, flat matte lighting, crisp details',
    negativePrompt = 'baked shadows, specular highlight, watermark, text, blurry, double face, deformed anatomy',
    checkpoint = '',
    unet = '',
    clip1 = 'clip_l.safetensors',
    clip2 = 't5xxl_fp8_e4m3fn.safetensors',
    vae = 'ae.safetensors',
    depthControlNet = '',
    normalControlNet = '',
    baseImage = 'yingwen_base.png',
    depthImage = 'yingwen_depth.png',
    normalImage = 'yingwen_normal.png',
    maskImage = '',
    referenceImage = '',
    denoise = 0.78,
    depthStrength = 0.85,
    normalStrength = 0.75,
    refWeight = 0.65,
    steps = 24,
    cfg = 5.5,
    seed = Math.floor(Math.random() * 1e9) + 1,
    hasIpAdapter = false,
    customWorkflowJson = '',
  } = options;

  const safeDenoise = Math.max(0.05, Math.min(1.0, Number(denoise) || 0.78));
  const safeDepthStrength = Math.max(0, Math.min(2.0, Number(depthStrength) ?? 0.85));
  const safeNormalStrength = Math.max(0, Math.min(2.0, Number(normalStrength) ?? 0.75));
  const safeRefWeight = Math.max(0, Math.min(1.5, Number(refWeight) ?? 0.65));
  const safeSteps = Math.max(1, Math.min(80, Math.round(Number(steps) || 24)));
  const safeCfg = Math.max(1, Math.min(20, Number(cfg) || 5.5));
  const safeSeed = Math.max(1, Math.round(Number(seed) || 1));

  if (preset === 'custom-template') {
    let parsed;
    try {
      parsed = typeof customWorkflowJson === 'string' ? JSON.parse(customWorkflowJson) : structuredClone(customWorkflowJson);
    } catch {
      throw new ComfyError('自定义工作流 JSON 格式无效，请粘贴 ComfyUI「Save (API Format)」导出的 JSON。', 400);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ComfyError('自定义工作流必须是包含节点映射的 JSON 对象。', 400);
    }
    return replaceTemplatePlaceholders(parsed, {
      '{{BASE_IMAGE}}': baseImage,
      '{{DEPTH_IMAGE}}': depthImage,
      '{{NORMAL_IMAGE}}': normalImage,
      '{{MASK_IMAGE}}': maskImage || baseImage,
      '{{REF_IMAGE}}': referenceImage || baseImage,
      '{{PROMPT}}': prompt,
      '{{NEGATIVE_PROMPT}}': negativePrompt,
      '{{DENOISE}}': safeDenoise,
      '{{DEPTH_STRENGTH}}': safeDepthStrength,
      '{{NORMAL_STRENGTH}}': safeNormalStrength,
      '{{STEPS}}': safeSteps,
      '{{CFG}}': safeCfg,
      '{{SEED}}': safeSeed,
    });
  }

  if (preset === 'flux-depth') {
    return {
      '1': {
        class_type: 'UNETLoader',
        inputs: {
          unet_name: unet || 'flux1-depth-dev.safetensors',
          weight_dtype: 'default',
        },
      },
      '2': {
        class_type: 'DualCLIPLoader',
        inputs: {
          clip_name1: clip1,
          clip_name2: clip2,
          type: 'flux',
        },
      },
      '3': {
        class_type: 'VAELoader',
        inputs: { vae_name: vae },
      },
      '4': {
        class_type: 'CLIPTextEncode',
        inputs: {
          text: prompt,
          clip: ['2', 0],
        },
      },
      '5': {
        class_type: 'CLIPTextEncode',
        inputs: {
          text: '',
          clip: ['2', 0],
        },
      },
      '6': {
        class_type: 'FluxGuidance',
        inputs: {
          conditioning: ['4', 0],
          guidance: 10.0,
        },
      },
      '7': {
        class_type: 'LoadImage',
        inputs: { image: depthImage },
      },
      '8': {
        class_type: 'LoadImage',
        inputs: { image: baseImage },
      },
      '9': {
        class_type: 'VAEEncode',
        inputs: {
          pixels: ['8', 0],
          vae: ['3', 0],
        },
      },
      '10': {
        class_type: 'InstructPixToPixConditioning',
        inputs: {
          positive: ['6', 0],
          negative: ['5', 0],
          vae: ['3', 0],
          pixels: ['7', 0],
        },
      },
      '11': {
        class_type: 'KSampler',
        inputs: {
          seed: safeSeed,
          steps: safeSteps,
          cfg: 1.0,
          sampler_name: 'euler',
          scheduler: 'simple',
          denoise: safeDenoise,
          model: ['1', 0],
          positive: ['10', 0],
          negative: ['10', 1],
          latent_image: safeDenoise < 0.99 ? ['9', 0] : ['10', 2],
        },
      },
      '12': {
        class_type: 'VAEDecode',
        inputs: {
          samples: ['11', 0],
          vae: ['3', 0],
        },
      },
      '13': {
        class_type: 'SaveImage',
        inputs: {
          filename_prefix: 'yingwen_flux_depth',
          images: ['12', 0],
        },
      },
    };
  }

  // 默认 sdxl-dual-cn：Checkpoint + Depth/Normal 双 ControlNet + 可选 IP-Adapter
  const graph = {
    '1': {
      class_type: 'CheckpointLoaderSimple',
      inputs: {
        ckpt_name: checkpoint || 'sd_xl_base_1.0.safetensors',
      },
    },
    '2': {
      class_type: 'CLIPTextEncode',
      inputs: {
        text: prompt,
        clip: ['1', 1],
      },
    },
    '3': {
      class_type: 'CLIPTextEncode',
      inputs: {
        text: negativePrompt,
        clip: ['1', 1],
      },
    },
    '4': {
      class_type: 'LoadImage',
      inputs: { image: baseImage },
    },
    '5': {
      class_type: 'VAEEncode',
      inputs: {
        pixels: ['4', 0],
        vae: ['1', 2],
      },
    },
  };

  let posRef = ['2', 0];
  let negRef = ['3', 0];
  let modelRef = ['1', 0];

  if (depthControlNet && safeDepthStrength > 0) {
    graph['6'] = { class_type: 'LoadImage', inputs: { image: depthImage } };
    graph['7'] = { class_type: 'ControlNetLoader', inputs: { control_net_name: depthControlNet } };
    graph['8'] = {
      class_type: 'ControlNetApplyAdvanced',
      inputs: {
        positive: posRef,
        negative: negRef,
        control_net: ['7', 0],
        image: ['6', 0],
        strength: safeDepthStrength,
        start_percent: 0.0,
        end_percent: 0.95,
      },
    };
    posRef = ['8', 0];
    negRef = ['8', 1];
  }

  if (normalControlNet && safeNormalStrength > 0) {
    graph['9'] = { class_type: 'LoadImage', inputs: { image: normalImage } };
    graph['10'] = { class_type: 'ControlNetLoader', inputs: { control_net_name: normalControlNet } };
    graph['11'] = {
      class_type: 'ControlNetApplyAdvanced',
      inputs: {
        positive: posRef,
        negative: negRef,
        control_net: ['10', 0],
        image: ['9', 0],
        strength: safeNormalStrength,
        start_percent: 0.0,
        end_percent: 0.90,
      },
    };
    posRef = ['11', 0];
    negRef = ['11', 1];
  }

  if (hasIpAdapter && referenceImage && safeRefWeight > 0) {
    graph['12'] = { class_type: 'LoadImage', inputs: { image: referenceImage } };
    graph['13'] = {
      class_type: 'IPAdapterUnifiedLoader',
      inputs: {
        model: modelRef,
        preset: 'PLUS (high strength)',
      },
    };
    graph['14'] = {
      class_type: 'IPAdapterApply',
      inputs: {
        model: ['13', 0],
        ipadapter: ['13', 1],
        image: ['12', 0],
        weight: safeRefWeight,
        weight_type: 'style and composition',
        start_at: 0.0,
        end_at: 1.0,
        embeds_scaling: 'V only',
      },
    };
    modelRef = ['14', 0];
  }

  graph['15'] = {
    class_type: 'KSampler',
    inputs: {
      seed: safeSeed,
      steps: safeSteps,
      cfg: safeCfg,
      sampler_name: 'dpmpp_2m',
      scheduler: 'karras',
      denoise: safeDenoise,
      model: modelRef,
      positive: posRef,
      negative: negRef,
      latent_image: ['5', 0],
    },
  };
  graph['16'] = {
    class_type: 'VAEDecode',
    inputs: {
      samples: ['15', 0],
      vae: ['1', 2],
    },
  };
  graph['17'] = {
    class_type: 'SaveImage',
    inputs: {
      filename_prefix: 'yingwen_cn_align',
      images: ['16', 0],
    },
  };

  return graph;
}

async function uploadImageToComfy(baseUrl, dataUrl, filename, label, { fetchImpl, signal }) {
  const { bytes, mime, ext } = decodeImageDataUrl(dataUrl, label);
  const safeName = filename.endsWith(`.${ext}`) ? filename : `${filename}.${ext}`;
  const form = new FormData();
  form.append('image', new Blob([bytes], { type: mime }), safeName);
  form.append('overwrite', 'true');
  const resp = await fetchImpl(`${baseUrl}/upload/image`, {
    method: 'POST',
    body: form,
    redirect: 'manual',
    signal,
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    throw new ComfyError(`上传 ${label} 至 ComfyUI 失败（HTTP ${resp.status}）：${txt.slice(0, 200)}`, 502);
  }
  const json = await resp.json();
  return json?.name || safeName;
}

function findFirstOutputImage(historyEntry) {
  const outputs = historyEntry?.outputs;
  if (!outputs || typeof outputs !== 'object') return null;
  for (const nodeOut of Object.values(outputs)) {
    const first = Array.isArray(nodeOut?.images) ? nodeOut.images[0] : null;
    if (first?.filename) return first;
  }
  return null;
}

/**
 * 端到端执行本机 ComfyUI 几何硬控生图：上传基准/深度/法线/参考图 → 提交工作流 → 轮询结果 → 取回 PNG。
 * @param {object} params
 * @returns {Promise<{ image: string, promptId: string, preset: string, workflow: object, timing: { totalMs: number } }>}
 */
export async function runComfyGeneration({
  baseUrl: rawUrl = 'http://127.0.0.1:8188',
  baseImage,
  depthImage = '',
  normalImage = '',
  maskImage = '',
  referenceImage = '',
  workflowOptions = {},
  fetchImpl = fetch,
  timeoutMs = 180000,
  pollIntervalMs = 600,
  signal,
} = {}) {
  const baseUrl = normalizeComfyUrl(rawUrl);
  if (!baseImage) throw new ComfyError('缺少视口基准图。', 400);

  const started = Date.now();
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  timer.unref?.();
  const onExternalAbort = () => controller.abort();
  signal?.addEventListener('abort', onExternalAbort, { once: true });

  const stamp = Date.now().toString(36);
  try {
    const uploadedBase = await uploadImageToComfy(baseUrl, baseImage, `yw_base_${stamp}.png`, '视口基准图', { fetchImpl, signal: controller.signal });
    const uploadedDepth = depthImage
      ? await uploadImageToComfy(baseUrl, depthImage, `yw_depth_${stamp}.png`, '线性深度图', { fetchImpl, signal: controller.signal })
      : '';
    const uploadedNormal = normalImage
      ? await uploadImageToComfy(baseUrl, normalImage, `yw_normal_${stamp}.png`, '视角法线图', { fetchImpl, signal: controller.signal })
      : '';
    const uploadedMask = maskImage
      ? await uploadImageToComfy(baseUrl, maskImage, `yw_mask_${stamp}.png`, '轮廓遮罩', { fetchImpl, signal: controller.signal })
      : '';
    const uploadedRef = referenceImage
      ? await uploadImageToComfy(baseUrl, referenceImage, `yw_ref_${stamp}.png`, '主参考图', { fetchImpl, signal: controller.signal })
      : '';

    const workflow = buildComfyWorkflow({
      ...workflowOptions,
      baseImage: uploadedBase,
      depthImage: uploadedDepth || uploadedBase,
      normalImage: uploadedNormal || uploadedBase,
      maskImage: uploadedMask || '',
      referenceImage: uploadedRef || '',
    });

    const promptResp = await fetchImpl(`${baseUrl}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: workflow }),
      redirect: 'manual',
      signal: controller.signal,
    });
    if (!promptResp.ok) {
      const errText = await promptResp.text().catch(() => '');
      throw new ComfyError(`提交 ComfyUI 任务失败（HTTP ${promptResp.status}）：${errText.slice(0, 300)}`, 502);
    }
    const promptData = await promptResp.json();
    const promptId = promptData?.prompt_id;
    if (!promptId) throw new ComfyError('ComfyUI 未返回有效 prompt_id。', 502);

    let outputImageInfo = null;
    while (!outputImageInfo) {
      if (controller.signal.aborted) {
        throw new Error('aborted');
      }
      await new Promise(resolve => setTimeout(resolve, pollIntervalMs));
      if (controller.signal.aborted) {
        throw new Error('aborted');
      }
      const histResp = await fetchImpl(`${baseUrl}/history/${encodeURIComponent(promptId)}`, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
      });
      if (histResp.ok) {
        const histJson = await histResp.json();
        const entry = histJson?.[promptId];
        if (entry) {
          if (entry.status?.status_str === 'error') {
            throw new ComfyError('ComfyUI 工作流执行失败，请检查 ComfyUI 控制台日志与模型路径。', 502);
          }
          outputImageInfo = findFirstOutputImage(entry);
        }
      }
    }

    const q = new URLSearchParams({
      filename: outputImageInfo.filename,
      subfolder: outputImageInfo.subfolder || '',
      type: outputImageInfo.type || 'output',
    });
    const viewResp = await fetchImpl(`${baseUrl}/view?${q.toString()}`, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
    });
    if (!viewResp.ok) {
      throw new ComfyError(`读取 ComfyUI 输出图像失败（HTTP ${viewResp.status}）。`, 502);
    }
    const bytes = Buffer.from(await viewResp.arrayBuffer());
    const { mime } = detectImageMime(bytes);
    return {
      image: `data:${mime};base64,${bytes.toString('base64')}`,
      promptId,
      preset: workflowOptions.preset || 'sdxl-dual-cn',
      workflow,
      timing: { totalMs: Date.now() - started },
    };
  } catch (err) {
    if (controller.signal.aborted) {
      // 通知本机 ComfyUI 立即中断当前排队/推理任务，释放显存
      fetchImpl(`${baseUrl}/interrupt`, { method: 'POST', redirect: 'manual' }).catch(() => {});
      if (timedOut) {
        throw new ComfyError(`ComfyUI 生图超时（${Math.round(timeoutMs / 1000)} 秒）。`, 504);
      }
      throw new ComfyError('已取消 ComfyUI 生成。', 499);
    }
    if (err instanceof ComfyError) throw err;
    throw new ComfyError(`本地 ComfyUI 生成异常：${err?.message || '未知错误'}`, 502);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}
