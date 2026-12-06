import http from 'node:http';
import { readServerConfig, saveUserConfig, clearUserConfig } from './env-config.mjs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createReadStream, createWriteStream } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join, normalize, extname, sep, dirname, basename } from 'node:path';
import { createMetaHumanManager } from './scripts/metahuman-bridge.mjs';
import { createCharacterPipelineManager } from './scripts/character-rig-bridge.mjs';
import { createSkillRegistry, SKILL_NAME_RE, REF_FILE_RE } from './scripts/skill-registry.mjs';
import { normalizeComfyUrl, probeComfyUI, buildComfyWorkflow, runComfyGeneration, ComfyError } from './scripts/comfyui-bridge.mjs';

const MAX_REQUEST = 160 * 1024 * 1024;
const MAX_MODEL_UPLOAD = 320 * 1024 * 1024;
const MAX_IMAGE = 64 * 1024 * 1024;
const MAX_REFERENCES = 8;
const DEFAULT_ORIGINS = [5173, 5174, 4173, 8787, 17860].flatMap(port => ['localhost', '127.0.0.1'].map(host => `http://${host}:${port}`));
class ApiError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

async function readLimited(stream, limit, label) {
  const declared = Number(stream.headers?.get?.('content-length') ?? stream.headers?.['content-length'] ?? 0);
  if (declared > limit) throw new ApiError(`${label}过大，请使用较小的图片。`, 413);
  const chunks = [];
  let count = 0;
  for await (const chunk of stream.body || stream) {
    count += chunk.length;
    if (count > limit) throw new ApiError(`${label}过大，请使用较小的图片。`, 413);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function imageType(bytes) {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  throw new ApiError('接口返回的内容不是有效的 PNG、JPEG 或 WebP 图片。', 502);
}

function decodeBase64(value, label = '图片') {
  if (typeof value !== 'string' || !value.length || value.length > Math.ceil(MAX_IMAGE / 3) * 4 || !/^[A-Za-z0-9+/\r\n]*={0,2}$/.test(value)) {
    throw new ApiError(`${label}的 Base64 数据无效或超过 64 MB。`);
  }
  const bytes = Buffer.from(value, 'base64');
  if (!bytes.length || bytes.length > MAX_IMAGE) throw new ApiError(`${label}过大或为空。`, 413);
  return {bytes, type: imageType(bytes)};
}

function decodeDataUrl(value, label) {
  const match = typeof value === 'string' && value.match(/^data:image\/(?:png|jpeg|jpg|webp);base64,([\s\S]+)$/i);
  if (!match) throw new ApiError(`${label}必须是 PNG、JPEG 或 WebP 图片。`);
  return decodeBase64(match[1], label);
}

/**
 * 解析多张或单张参考图片列表，并向后兼容旧版 reference 字段。
 */
function extractReferences(body) {
  if (body.references != null) {
    if (!Array.isArray(body.references)) throw new ApiError('参考图片列表格式不正确。');
    if (body.references.length > MAX_REFERENCES) throw new ApiError(`参考图片最多支持 ${MAX_REFERENCES} 张。`);
    if (body.references.length > 0 || !body.reference) {
      return body.references.map((item, idx) => {
        const raw = typeof item === 'string' ? item : item?.image;
        return decodeDataUrl(raw, `第 ${idx + 1} 张参考图片`);
      });
    }
  }
  if (body.reference) return [decodeDataUrl(body.reference, '参考图片')];
  return [];
}

function normalizeBaseUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new ApiError('请填写完整的 API 地址，例如 https://你的服务/v1。'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new ApiError('API 地址仅支持 HTTP(S)，请去掉地址中的账号、查询参数和片段。');
  }
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/images\/(?:generations|edits)$/, '');
  return url;
}

function redact(message, apiKey) {
  let result = String(message);
  if (apiKey) result = result.split(apiKey).join('[密钥已隐藏]');
  return result.replace(/Bearer\s+[^\s"']+/gi, 'Bearer [已隐藏]').slice(0, 1200);
}

async function generate(body, {fetchImpl, timeoutMs, signal}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError('请求数据格式不正确。');
  const {baseUrl, apiKey = '', model, prompt, mode = 'generations'} = body;
  let size = body.size ?? '1024x1024';
  // GPT Image 系列不支持 4096x4096，若收到 4K 尺寸自动安全回落为 1024x1024
  if (typeof model === 'string' && /^gpt-image/i.test(model.trim()) && size === '4096x4096') {
    size = '1024x1024';
  }
  if (typeof apiKey !== 'string' || apiKey.length > 4096 || /[\r\n]/.test(apiKey)) throw new ApiError('API 密钥格式不正确。');
  if (typeof model !== 'string' || !model.trim() || model.length > 200) throw new ApiError('请填写模型名称。');
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 32000) throw new ApiError('请填写生成描述（最多 32000 字符）。');
  if (!['generations', 'edits'].includes(mode)) throw new ApiError('不支持的生成模式。');
  if (typeof size !== 'string' || !(size === 'auto' || /^\d{2,5}x\d{2,5}$/.test(size))) throw new ApiError('图片尺寸格式应为 4096x4096。');
  const base = normalizeBaseUrl(baseUrl);
  const endpoint = new URL(base);
  endpoint.pathname = endpoint.pathname.replace(/\/+$/, '') + `/images/${mode}`;
  const headers = apiKey ? {Authorization: `Bearer ${apiKey}`} : {};
  const params = {model: model.trim(), prompt: prompt.trim(), size, n: 1};
  // Measured 2026-11-02: Some OpenAI-compatible LiteLLM proxies drop imageConfig (drop_params) and Gemini routes
  // return 1024×1024 regardless, so no unverified extra parameters are sent.
  for (const key of ['quality', 'background', 'output_format', 'response_format']) {
    if (body[key] != null) {
      if (typeof body[key] !== 'string' || body[key].length > 64) throw new ApiError(`参数 ${key} 格式不正确。`);
      params[key] = body[key];
    }
  }
  if (body.input_fidelity != null) {
    if (!['high', 'low'].includes(body.input_fidelity)) throw new ApiError('参数 input_fidelity 仅支持 high 或 low。');
    params.input_fidelity = body.input_fidelity;
  }
  let editInputs = null;
  if (mode === 'edits') {
    const refs = extractReferences(body);
    const hasPrimary = Boolean(body.image);
    const primary = hasPrimary ? decodeDataUrl(body.image, '编辑用图片') : (refs[0] || decodeDataUrl(undefined, '编辑用图片'));
    const extraRefs = hasPrimary ? refs : refs.slice(1);
    let mask = null;
    if (body.mask) {
      mask = decodeDataUrl(body.mask, '遮罩图片');
      if (mask.type !== 'image/png') throw new ApiError('编辑遮罩必须是 PNG 图片。');
    }
    editInputs = {primary, extraRefs, mask};
  } else {
    const hasRefs = Array.isArray(body.references) ? body.references.length > 0 : Boolean(body.references);
    if (body.image || body.reference || hasRefs || body.mask) throw new ApiError('文生图模式不发送参考图片；使用参考图片请切换到图生图模式。');
    headers['Content-Type'] = 'application/json';
  }
  const buildPayload = currentParams => {
    if (mode !== 'edits') return JSON.stringify(currentParams);
    const form = new FormData();
    Object.entries(currentParams).forEach(([key, value]) => form.append(key, typeof value === 'object' ? JSON.stringify(value) : String(value)));
    const {primary, extraRefs, mask} = editInputs;
    const extension = primary.type.split('/')[1];
    const field = extraRefs.length > 0 ? 'image[]' : 'image';
    form.append(field, new Blob([primary.bytes], {type: primary.type}), `viewport.${extension}`);
    extraRefs.forEach((ref, idx) => {
      const refExt = ref.type.split('/')[1];
      const fileName = extraRefs.length === 1 ? `reference.${refExt}` : `reference-${idx + 1}.${refExt}`;
      form.append(field, new Blob([ref.bytes], {type: ref.type}), fileName);
    });
    if (mask) form.append('mask', new Blob([mask.bytes], {type: mask.type}), 'mask.png');
    return form;
  };
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  timer.unref?.();
  const cancel = () => controller.abort();
  signal?.addEventListener('abort', cancel, {once: true});
  const started = Date.now();
  try {
    let currentParams = {...params};
    let fidelityFallback = false;
    let upstream;
    let result;
    for (let attempt = 0; attempt < 2; attempt++) {
      upstream = await fetchImpl(endpoint, {method: 'POST', headers, body: buildPayload(currentParams), redirect: 'manual', signal: controller.signal});
      if (upstream.status >= 300 && upstream.status < 400) throw new ApiError('API 返回了重定向；请把 API 地址改成服务商提供的最终地址。', 502);
      const raw = await readLimited(upstream, MAX_REQUEST, 'API 返回内容');
      try { result = JSON.parse(raw.toString('utf8')); } catch {
        throw new ApiError(`API 返回了非 JSON 内容（HTTP ${upstream.status}）。请检查 API 地址和图片接口路径。`, 502);
      }
      if (!upstream.ok || result.error) {
        const rawErr = result.error?.message || result.message || result.error || '服务商没有提供错误详情';
        // 部分 OpenAI 兼容代理网关尚未透传 input_fidelity，遇到 400 明确报该参数不支持时自动剥离重发 1 次。
        if (attempt === 0 && upstream.status === 400 && currentParams.input_fidelity && /input_fidelity/i.test(String(rawErr))) {
          const {input_fidelity: _drop, ...fallbackParams} = currentParams;
          currentParams = fallbackParams;
          fidelityFallback = true;
          continue;
        }
        const details = redact(rawErr, apiKey);
        throw new ApiError(`图片接口失败（HTTP ${upstream.status}）：${details}`, upstream.status === 429 ? 429 : 502);
      }
      break;
    }
    const item = result.data?.[0];
    let image;
    if (item?.b64_json) {
      image = decodeBase64(item.b64_json, 'API 返回图片');
    } else if (item?.url) {
      let imageUrl;
      try { imageUrl = new URL(item.url); } catch { throw new ApiError('接口返回的图片地址无效。', 502); }
      if (!['http:', 'https:'].includes(imageUrl.protocol) || imageUrl.username || imageUrl.password) throw new ApiError('接口返回的图片地址协议不受支持。', 502);
      // Deliberately do not forward the user's Authorization header to returned image URLs.
      const download = await fetchImpl(imageUrl, {redirect: 'manual', signal: controller.signal, headers: {Accept: 'image/png,image/jpeg,image/webp'}});
      if (download.status >= 300 && download.status < 400) throw new ApiError('返回的图片地址需要重定向，请让服务商返回图片 Base64 或直接下载地址。', 502);
      if (!download.ok) throw new ApiError(`下载生成图片失败（HTTP ${download.status}）。`, 502);
      const bytes = await readLimited(download, MAX_IMAGE, '生成图片');
      image = {bytes, type: imageType(bytes)};
    } else throw new ApiError('接口响应中没有 data[0].b64_json 或 data[0].url 图片。', 502);
    const upstreamHeader = upstream.headers?.get?.('x-litellm-response-duration-ms');
    const upstreamMs = upstreamHeader ? Number(upstreamHeader) : NaN;
    const retries = upstream.headers?.get?.('x-litellm-attempted-retries');
    return {image: `data:${image.type};base64,${image.bytes.toString('base64')}`, revisedPrompt: typeof item.revised_prompt === 'string' ? item.revised_prompt : undefined, requestedSize: size, mode,
      ...(fidelityFallback ? {fidelityFallback: true} : {}),
      timing: {totalMs: Date.now() - started, ...(Number.isFinite(upstreamMs) ? {upstreamMs: Math.round(upstreamMs)} : {}), ...(retries != null ? {retries: Number(retries)} : {})}};
  } catch (error) {
    if (timedOut) throw new ApiError(`图片生成超时（${Math.round(timeoutMs / 1000)} 秒）。请稍后重试。`, 504);
    if (controller.signal.aborted) throw new ApiError('生成已取消。', 499);
    if (error instanceof ApiError) throw error;
    throw new ApiError(`无法连接图片接口：${redact(error.message, apiKey)}。请检查地址和网络。`, 502);
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', cancel); }
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };

// Serves the built page from `root` (the installer's app folder) so one process is the whole app.
async function serveStatic(root, request, response) {
  const path = decodeURIComponent(new URL(request.url, 'http://x').pathname);
  const file = normalize(join(root, path === '/' ? 'index.html' : path));
  if (file !== root && !file.startsWith(root + sep)) { response.writeHead(403); return response.end(); }
  try {
    const info = await stat(file); if (!info.isFile()) throw new Error();
    response.writeHead(200, { 'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    response.end(await readFile(file));
  } catch { response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); response.end('未找到'); }
}

async function streamBodyToFile(stream, destPath, limit) {
  const declared = Number(stream.headers?.['content-length'] ?? 0);
  if (declared > limit) throw new ApiError('上传模型超过 320 MB 限制。', 413);
  let total = 0;
  await new Promise((resolve, reject) => {
    const out = createWriteStream(destPath);
    let settled = false;
    const fail = err => {
      if (settled) return;
      settled = true;
      try { out.destroy(); } catch {}
      reject(err);
    };
    out.on('error', err => fail(new ApiError(`写入上传模型失败：${err.message}`, 500)));
    out.on('finish', () => {
      if (!settled) { settled = true; resolve(); }
    });
    stream.on('data', chunk => {
      total += chunk.length;
      if (total > limit) {
        fail(new ApiError('上传模型超过 320 MB 限制。', 413));
        try { stream.destroy(); } catch {}
        return;
      }
      if (!out.write(chunk)) stream.pause();
    });
    out.on('drain', () => { try { stream.resume(); } catch {} });
    stream.on('end', () => out.end());
    stream.on('error', err => fail(new ApiError(`接收上传模型中断：${err.message}`, 400)));
  });
  if (total === 0) throw new ApiError('上传模型文件为空。', 400);
  return total;
}

export function createProxyServer({allowedOrigins = DEFAULT_ORIGINS, timeoutMs = 240000, fetchImpl = fetch, configLoader = readServerConfig, staticRoot = null, saveConfig = saveUserConfig, clearConfig = clearUserConfig, metaHumanManager = null, characterManager = null, skillRegistry = null} = {}) {
  const origins = new Set(allowedOrigins);
  let mhManager = metaHumanManager;
  const getMhManager = () => {
    if (!mhManager) mhManager = createMetaHumanManager();
    return mhManager;
  };
  let charManager = characterManager;
  const getCharManager = () => {
    if (!charManager) charManager = createCharacterPipelineManager();
    return charManager;
  };
  let skRegistry = skillRegistry;
  const getSkillRegistry = () => {
    if (!skRegistry) skRegistry = createSkillRegistry();
    return skRegistry;
  };
  const server = http.createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    const send = (status, data) => {
      if (response.writableEnded || response.destroyed) return;
      response.writeHead(status, {'Content-Type': 'application/json; charset=utf-8'});
      response.end(JSON.stringify(data));
    };
    try {
      const reqUrl = new URL(request.url, 'http://127.0.0.1');
      const pathname = reqUrl.pathname;
      if (staticRoot && !pathname.startsWith('/api/') && (request.method === 'GET' || request.method === 'HEAD')) {
        response.removeHeader('Cache-Control'); return serveStatic(staticRoot, request, response);
      }
      const host = request.headers.host || '';
      if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(host)) throw new ApiError('代理仅允许本机地址访问。', 403);
      const origin = request.headers.origin;
      if (origin && !origins.has(origin)) throw new ApiError('当前网页无权访问本地图片代理。', 403);
      if (request.headers['sec-fetch-site'] === 'cross-site') throw new ApiError('禁止跨站点访问本地图片代理。', 403);
      if (origin) {
        response.setHeader('Access-Control-Allow-Origin', origin);
        response.setHeader('Vary', 'Origin');
      }
      if (request.method === 'OPTIONS') {
        if (!origin) throw new ApiError('缺少请求来源。', 403);
        response.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
        response.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Workbench-Client, X-File-Name, X-Options');
        response.writeHead(204);
        return response.end();
      }
      if (pathname === '/api/metahuman/status' && request.method === 'GET') {
        return send(200, getMhManager().getStatus());
      }
      if (pathname === '/api/metahuman/convert' && request.method === 'POST') {
        if (!origin || !origins.has(origin)) throw new ApiError('只能在映纹工坊页面内发起 MetaHuman 拓扑转换。', 403);
        const rawName = decodeURIComponent(String(request.headers['x-file-name'] || 'head.glb'));
        const safeName = basename(rawName).replace(/[^\w.\-\u4e00-\u9fff]+/g, '_') || 'head.glb';
        const ext = extname(safeName).toLowerCase();
        if (!['.glb', '.obj', '.fbx'].includes(ext)) {
          throw new ApiError('MetaHuman 拓扑转换仅支持 .glb / .obj / .fbx 模型文件。', 400);
        }
        let opts = {};
        if (request.headers['x-options']) {
          try { opts = JSON.parse(decodeURIComponent(String(request.headers['x-options']))); }
          catch { throw new ApiError('转换参数格式无效。', 400); }
        }
        const manager = getMhManager();
        const env = manager.getStatus();
        if (!env.ready) throw new ApiError(env.reason || 'Houdini MetaHuman 转换环境未就绪。', 503);
        const dirs = manager.allocateJobDirs();
        const inputPath = join(dirs.jobDir, `input${ext}`);
        await streamBodyToFile(request, inputPath, MAX_MODEL_UPLOAD);
        const job = manager.startJob({ ...dirs, inputPath, originalName: safeName, options: opts });
        return send(202, { job });
      }
      const mhJobMatch = pathname.match(/^\/api\/metahuman\/jobs\/([A-Za-z0-9_-]{6,64})(?:\/(cancel|repair|file\/([^/]+)))?$/);
      if (mhJobMatch) {
        const [, jobId, subAction, fileParam] = mhJobMatch;
        const manager = getMhManager();
        if (!subAction && request.method === 'GET') {
          const job = manager.getJob(jobId);
          if (!job) throw new ApiError('转换任务不存在。', 404);
          return send(200, { job });
        }
        if (subAction === 'cancel' && request.method === 'POST') {
          if (!origin || !origins.has(origin)) throw new ApiError('只能在工作台页面中取消转换任务。', 403);
          const job = manager.cancelJob(jobId);
          if (!job) throw new ApiError('转换任务不存在。', 404);
          return send(200, { job });
        }
        if (subAction === 'repair' && request.method === 'POST') {
          if (!origin || !origins.has(origin)) throw new ApiError('只能在工作台页面中执行贴图修复。', 403);
          let body = {};
          const rawBody = await readLimited(request, 32 * 1024, '修复参数');
          if (rawBody.length > 0) {
            try { body = JSON.parse(rawBody.toString('utf8')); }
            catch { throw new ApiError('修复参数 JSON 格式无效。', 400); }
          }
          const job = await manager.repairJob(jobId, body);
          return send(200, { job });
        }
        if (fileParam != null && request.method === 'GET') {
          const resolved = manager.resolveJobFile(jobId, decodeURIComponent(fileParam));
          if (resolved.error) throw new ApiError(resolved.error, resolved.status || 400);
          const headers = { 'Content-Type': resolved.mime };
          if (reqUrl.searchParams.get('inline') !== '1') {
            headers['Content-Disposition'] = `attachment; filename="${resolved.fileName}"`;
          }
          response.writeHead(200, headers);
          createReadStream(resolved.path).pipe(response);
          return;
        }
      }
      if (pathname === '/api/character/status' && request.method === 'GET') {
        return send(200, getCharManager().getStatus());
      }
      if (pathname === '/api/character/jobs' && request.method === 'POST') {
        if (!origin || !origins.has(origin)) throw new ApiError('只能在映纹工坊页面内启动角色全链路流水线。', 403);
        const manager = getCharManager();
        const env = manager.getStatus();
        if (!env.ready) throw new ApiError(env.reason || 'Blender 角色全链路环境未就绪。', 503);
        const rawBuf = await readLimited(request, MAX_MODEL_UPLOAD, '角色模型数据');
        const ctype = String(request.headers['content-type'] || '');
        const dirs = manager.allocateJobDirs();
        let headPath = null, bodyPath = null, hairPath = null, opts = {};
        if (/^multipart\/form-data/i.test(ctype)) {
          const form = await new Response(rawBuf, { headers: { 'content-type': ctype } }).formData();
          const optRaw = form.get('options');
          if (typeof optRaw === 'string' && optRaw.trim()) {
            try { opts = JSON.parse(optRaw); } catch { throw new ApiError('角色流水线参数 JSON 格式无效。', 400); }
          }
          const saveFormFile = async (field, prefix) => {
            const f = form.get(field);
            if (!f || typeof f === 'string') return null;
            const ext = extname(basename(f.name || `${prefix}.glb`)).toLowerCase() || '.glb';
            if (!['.glb', '.obj', '.fbx'].includes(ext)) throw new ApiError(`部件 ${field} 仅支持 .glb / .obj / .fbx 格式。`, 400);
            const dest = join(dirs.jobDir, `${prefix}${ext}`);
            await writeFile(dest, Buffer.from(await f.arrayBuffer()));
            return dest;
          };
          headPath = await saveFormFile('head', 'head');
          bodyPath = await saveFormFile('body', 'body');
          hairPath = await saveFormFile('hair', 'hair');
        } else {
          let body;
          try { body = JSON.parse(rawBuf.toString('utf8')); } catch { throw new ApiError('请求必须使用 multipart/form-data 或有效 JSON。', 400); }
          opts = body.options && typeof body.options === 'object' ? body.options : {};
          const saveBase64Model = async (item, prefix) => {
            if (!item?.base64) return null;
            const ext = extname(basename(item.name || `${prefix}.glb`)).toLowerCase() || '.glb';
            if (!['.glb', '.obj', '.fbx'].includes(ext)) throw new ApiError(`部件 ${prefix} 仅支持 .glb / .obj / .fbx 格式。`, 400);
            const dest = join(dirs.jobDir, `${prefix}${ext}`);
            await writeFile(dest, Buffer.from(String(item.base64), 'base64'));
            return dest;
          };
          headPath = await saveBase64Model(body.head, 'head');
          bodyPath = await saveBase64Model(body.body, 'body');
          hairPath = await saveBase64Model(body.hair, 'hair');
        }
        const job = manager.startJob({ ...dirs, headPath, bodyPath, hairPath, options: opts });
        return send(202, { job });
      }
      const charJobMatch = pathname.match(/^\/api\/character\/jobs\/([A-Za-z0-9_-]{6,64})(?:\/(cancel|file\/([^/]+)))?$/);
      if (charJobMatch) {
        const [, jobId, subAction, fileParam] = charJobMatch;
        const manager = getCharManager();
        if (!subAction && request.method === 'GET') {
          const job = manager.getJob(jobId);
          if (!job) throw new ApiError('角色流水线任务不存在。', 404);
          return send(200, { job });
        }
        if (subAction === 'cancel' && request.method === 'POST') {
          if (!origin || !origins.has(origin)) throw new ApiError('只能在工作台页面中取消角色任务。', 403);
          const job = manager.cancelJob(jobId);
          if (!job) throw new ApiError('角色流水线任务不存在。', 404);
          return send(200, { job });
        }
        if (fileParam != null && request.method === 'GET') {
          const resolved = manager.resolveJobFile(jobId, decodeURIComponent(fileParam));
          if (resolved.error) throw new ApiError(resolved.error, resolved.status || 400);
          const headers = { 'Content-Type': resolved.mime };
          if (reqUrl.searchParams.get('inline') !== '1') {
            headers['Content-Disposition'] = `attachment; filename="${resolved.fileName}"`;
          }
          response.writeHead(200, headers);
          createReadStream(resolved.path).pipe(response);
          return;
        }
      }
      if (pathname === '/api/comfyui/status' && request.method === 'GET') {
        const rawComfyUrl = reqUrl.searchParams.get('url') || undefined;
        return send(200, await probeComfyUI(rawComfyUrl, {fetchImpl}));
      }
      if (pathname === '/api/comfyui/workflow' && request.method === 'POST') {
        if (!origin || !origins.has(origin)) throw new ApiError('只能在映纹工坊页面内导出 ComfyUI 工作流。', 403);
        if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) throw new ApiError('请求必须使用 JSON 格式。', 415);
        let body = {};
        const rawBody = await readLimited(request, 2 * 1024 * 1024, '工作流参数');
        if (rawBody.length > 0) {
          try { body = JSON.parse(rawBody.toString('utf8')); }
          catch { throw new ApiError('工作流参数 JSON 格式无效。'); }
        }
        return send(200, {workflow: buildComfyWorkflow(body)});
      }
      if (pathname === '/api/comfyui/generate' && request.method === 'POST') {
        if (!origin || !origins.has(origin)) throw new ApiError('只能在映纹工坊页面内调用本地 ComfyUI 生成。', 403);
        if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) throw new ApiError('请求必须使用 JSON 格式。', 415);
        const rawBody = await readLimited(request, MAX_REQUEST, 'ComfyUI 请求');
        let body;
        try { body = JSON.parse(rawBody.toString('utf8')); } catch { throw new ApiError('ComfyUI 请求 JSON 格式无效。'); }
        const clientGone = new AbortController();
        response.on('close', () => { if (!response.writableEnded) clientGone.abort(); });
        const result = await runComfyGeneration({...body, fetchImpl, timeoutMs, signal: clientGone.signal});
        return send(200, result);
      }
      if (request.url === '/api/models' && request.method === 'GET') {
        const config = configLoader();
        if (!config.configured) throw new ApiError('请先配置下载目录 .env 中的图片接口。');
        const endpoint = normalizeBaseUrl(config.baseUrl); endpoint.pathname += '/models';
        const response = await fetchImpl(endpoint, {headers:{Authorization:`Bearer ${config.apiKey}`},redirect:'manual',signal:AbortSignal.timeout(25000)});
        if (!response.ok) throw new ApiError(`无法读取模型列表（HTTP ${response.status}）。可以手动输入模型名称。`,502);
        const raw = await readLimited(response, 2 * 1024 * 1024, '模型列表');
        let result; try {result=JSON.parse(raw.toString('utf8'));}catch {throw new ApiError('模型列表不是 JSON。',502);}
        const models=(result.data||[]).map(item=>item.id).filter(id=>typeof id==='string'&&/image|banana|flux|dall|seedream|wan2|midjourney|kontext/i.test(id));
        return send(200,{models});
      }
      if (request.url === '/api/config'  && request.method === 'GET') {
        const config = configLoader();
        return send(200, {configured:!!config.configured,baseUrl:config.baseUrl,model:config.model,source:config.source});
      }
      // Saving or clearing a key changes state on disk: only the workbench page itself may do it.
      if (request.url === '/api/config' && (request.method === 'POST' || request.method === 'DELETE')) {
        if (!origin || !origins.has(origin)) throw new ApiError('只能在工作台页面里修改密钥。', 403);
        if (request.method === 'DELETE') { clearConfig(); return send(200, {ok: true}); }
        if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) throw new ApiError('请求必须使用 JSON 格式。', 415);
        let body; try { body = JSON.parse((await readLimited(request, 16 * 1024, '配置')).toString('utf8')); } catch (e) { if (e instanceof ApiError) throw e; throw new ApiError('配置格式无效。'); }
        const base = normalizeBaseUrl(String(body.baseUrl || ''));
        try { saveConfig({baseUrl: base.href.replace(/\/$/, ''), apiKey: String(body.apiKey || '').trim()}); } catch (e) { throw new ApiError(e.message); }
        const config = configLoader();
        return send(200, {configured: !!config.configured, baseUrl: config.baseUrl, source: config.source});
      }
      if (request.url === '/api/health' && request.method === 'GET') return send(200, {ok: true, service: '本地图片代理'});
      // ── Automation API: lets other programs (AI agents, scripts, Blender add-ons) drive the workbench ──
      if (request.url === '/api/automation/guide' && request.method === 'GET') {
        // AI agents read this first to learn how to drive the workbench.
        const { GUIDE } = await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), 'src', 'ai-guide.js')).href);
        response.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
        return response.end(GUIDE);
      }
      if (request.url === '/api/automation' && request.method === 'GET') {
        return send(200, {
          service: '映纹工坊 自动化接口',
          version: '2.0.0',
          endpoints: {
            'GET /api/health': '服务状态',
            'GET /api/config': '接口配置（不含密钥）',
            'POST /api/config': '保存 API 密钥到本机',
            'GET /api/models': '可用的图片模型列表',
            'POST /api/generate': '调用图片模型生成（edits / generations）',
            'GET /api/automation': '浏览器自动化方法说明（不是 HTTP 控制端点）',
            'GET /api/automation/guide': 'AI 使用与验收指南',
            'GET /api/comfyui/status': '探测本机 ComfyUI 服务、可用底模与 ControlNet/CLIP 列表',
            'POST /api/comfyui/workflow': '按指定预设、模型与权重参数生成可下载的 ComfyUI API JSON 工作流',
            'POST /api/comfyui/generate': '提交基准视角 + Depth/Normal 几何硬控图到本地 ComfyUI 生成并自动轮询返回结果',
            'GET /api/metahuman/status': '检测本机 Houdini 与 MetaHuman 模板状态',
            'POST /api/metahuman/convert': '流式上传头模并启动 Houdini MetaHuman 拓扑与贴图转换任务',
            'GET /api/metahuman/jobs/:jobId': '查询 MetaHuman 转换任务进度与报告',
            'POST /api/metahuman/jobs/:jobId/cancel': '取消运行中的 MetaHuman 转换任务',
            'POST /api/metahuman/jobs/:jobId/repair': '对已完成的 MetaHuman 贴图执行秒级后处理修复',
            'GET /api/metahuman/jobs/:jobId/file/:name': '下载转换生成的 OBJ/FBX/GLB/贴图或 HIP 文件',
            'GET /api/character/status': '检测本机 Blender / Houdini / UE5 角色全链路环境就绪状态',
            'POST /api/character/jobs': '上传头/身/发部件并启动 180cm 组装、UE5 Manny 绑骨、头发 WPO 编码与 UE5 IK 重定向导出任务',
            'GET /api/character/jobs/:jobId': '查询角色全链路任务进度与生成报告',
            'POST /api/character/jobs/:jobId/cancel': '取消运行中的角色全链路任务',
            'GET /api/character/jobs/:jobId/file/:name': '下载生成的 SK_Character_UE5.fbx、.blend 或 ue5_setup_ik_retarget.py',
            'GET /api/skills': '列出映纹工坊内置 AI Skill 与分册参考手册元数据',
            'GET /api/skills/:name': '读取指定 Skill 主路由（?format=json 返回结构化数据；?bundle=1 返回单页完整 Markdown；?download=1 下载附件）',
            'GET /api/skills/:name/references/:file': '按需读取指定阶段的高密度实战参考手册 Markdown',
          },
          note: '自动化方法仅在已打开的同源浏览器页面中通过 window.__workbenchAuto 调用；这里没有未实现的 HTTP 控制端点。页面必须打开且已导入模型。',
        });
      }
      if (pathname === '/api/skills' && request.method === 'GET') {
        return send(200, {
          service: '映纹工坊 AI Skill 注册表',
          skills: getSkillRegistry().listSkills(),
        });
      }
      if (pathname.startsWith('/api/skills/')) {
        if (request.method !== 'GET') throw new ApiError('Skill 接口仅支持 GET 请求。', 405);
        const skillMatch = pathname.match(/^\/api\/skills\/([^/]+)(?:\/(references)\/([^/]+))?$/);
        if (!skillMatch) throw new ApiError('Skill 请求路径或文件名无效。', 400);
        let skillName;
        try {
          skillName = decodeURIComponent(skillMatch[1]);
        } catch {
          throw new ApiError('Skill 名称编码无效。', 400);
        }
        if (!SKILL_NAME_RE.test(skillName)) throw new ApiError('Skill 名称格式无效。', 400);

        const reg = getSkillRegistry();
        if (skillMatch[2] === 'references') {
          let fileName;
          try {
            fileName = decodeURIComponent(skillMatch[3]);
          } catch {
            throw new ApiError('参考手册文件名编码无效。', 400);
          }
          if (!REF_FILE_RE.test(fileName)) throw new ApiError('参考手册文件名无效。', 400);
          const ref = reg.getSkillReference(skillName, fileName);
          if (!ref) throw new ApiError('未找到指定 Skill 参考手册。', 404);
          response.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
          return response.end(ref.markdown);
        }

        const skill = reg.getSkill(skillName);
        if (!skill) throw new ApiError('未找到指定 Skill。', 404);
        const fmt = reqUrl.searchParams.get('format');
        const bundle = reqUrl.searchParams.get('bundle');
        const dl = reqUrl.searchParams.get('download');
        if (fmt === 'json') {
          return send(200, { skill });
        }
        if (bundle === '1' || bundle === 'true') {
          const md = reg.getSkillBundle(skillName, { baseUrl: `http://${host}` });
          const headers = { 'Content-Type': 'text/markdown; charset=utf-8' };
          if (dl === '1' || dl === 'true') {
            headers['Content-Disposition'] = `attachment; filename="${skill.id}-bundle.md"`;
          }
          response.writeHead(200, headers);
          return response.end(md);
        }
        response.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
        return response.end(skill.skillMarkdown);
      }
      if (request.url !== '/api/generate') return send(404, {error: '接口不存在。'});
      if (request.method !== 'POST') return send(405, {error: '请使用 POST 请求。'});
      if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) throw new ApiError('请求必须使用 JSON 格式。', 415);
      const raw = await readLimited(request, MAX_REQUEST, '请求图片');
      let body;
      try { body = JSON.parse(raw.toString('utf8')); } catch { throw new ApiError('请求 JSON 格式无效。'); }
      if (body.useServerConfig) {
        if (!origin || !origins.has(origin)) throw new ApiError('本地密钥调用需要工作台页面的来源验证。', 403);
        const config = configLoader();
        if (!config.configured) throw new ApiError('本机配置文件中没有可用的 API 配置。');
        if (body.baseUrl && normalizeBaseUrl(body.baseUrl).href !== normalizeBaseUrl(config.baseUrl).href) throw new ApiError('本地密钥只能发送到 .env 配置的服务地址。', 403);
        body = {...body, baseUrl:config.baseUrl, apiKey:config.apiKey, model:body.model || config.model};
      }
      // A cancelled browser request closes the socket; abort upstream so no unseen generation keeps running here.
      const clientGone = new AbortController();
      response.on('close', () => { if (!response.writableEnded) clientGone.abort(); });
      const result = await generate(body, {fetchImpl, timeoutMs, signal: clientGone.signal});
      send(200, result);
    } catch (error) { send(error.status || 500, {error: (error instanceof ApiError || error instanceof ComfyError) ? error.message : '本地代理处理失败，请重试。'}); }
  });
  server.requestTimeout = timeoutMs + 30000;
  server.headersTimeout = 10000;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.WORKBENCH_API_PORT || 8787);
  const allowedOrigins = process.env.WORKBENCH_ALLOWED_ORIGINS ? process.env.WORKBENCH_ALLOWED_ORIGINS.split(',').map(value => value.trim()).filter(Boolean) : DEFAULT_ORIGINS;
  const staticRoot = process.env.WORKBENCH_STATIC_ROOT ? normalize(process.env.WORKBENCH_STATIC_ROOT) : null;
  const server = createProxyServer({allowedOrigins, staticRoot});
  server.on('error', error => { console.error(`本地图片代理启动失败：${error.code || '未知错误'}`); process.exitCode = 1; });
  server.listen(port, '127.0.0.1', () => console.log(`本地图片代理已启动：http://127.0.0.1:${port}`));
}
