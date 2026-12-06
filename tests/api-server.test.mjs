import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createProxyServer} from '../api-server.mjs';

const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
const image = `data:image/png;base64,${b64}`;
const origin = 'http://127.0.0.1:5173';
const defaults = {baseUrl: 'https://example.test/v1', apiKey: 'test-secret', model: 'my-image-model', prompt: '红色丝绸', size: '4096x4096'};
async function withServer(fetchImpl, action, options = {}) {
  const server = createProxyServer({fetchImpl, ...options});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {await action(`http://127.0.0.1:${server.address().port}`);}
  finally {await new Promise(resolve => server.close(resolve));}
}
function post(url, body, headers = {}) {
  return fetch(`${url}/api/generate`, {method: 'POST', headers: {'Content-Type': 'application/json', Origin: origin, ...headers}, body: JSON.stringify({...defaults, ...body})});
}

test('generation forwards exact requested 4K size and returns image data', async () => {
  let calls = 0;
  await withServer(async (url, init) => {
    calls++;
    assert.equal(url.href, 'https://example.test/v1/images/generations');
    assert.equal(init.headers.Authorization, 'Bearer test-secret');
    assert.equal(init.redirect, 'manual');
    assert.deepEqual(JSON.parse(init.body), {model: 'my-image-model', prompt: '红色丝绸', size: '4096x4096', n: 1});
    return Response.json({data: [{b64_json: b64, revised_prompt: '重写描述'}]});
  }, async url => {
    const response = await post(url, {});
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const json = await response.json();
    assert.equal(typeof json.timing.totalMs, 'number');
    delete json.timing;
    assert.deepEqual(json, {image, revisedPrompt: '重写描述', requestedSize: '4096x4096', mode: 'generations'});
    assert.equal(calls, 1);
  });
});

test('edit request uses multipart images and preserves prompt', async () => {
  await withServer(async (url, init) => {
    assert.equal(url.pathname, '/v1/images/edits');
    assert.ok(init.body instanceof FormData);
    assert.equal(init.headers['Content-Type'], undefined);
    assert.equal(init.body.get('prompt'), '红色丝绸');
    assert.equal(init.body.get('size'), '4096x4096');
    assert.equal(init.body.getAll('image[]').length, 2);
    assert.equal(init.body.getAll('image[]')[0].type, 'image/png');
    assert.equal(init.body.get('mask').type, 'image/png');
    return Response.json({data: [{b64_json: b64}]});
  }, async url => {
    const response = await post(url, {mode: 'edits', image, reference: image, mask: image});
    assert.equal(response.status, 200);
  });
});

test('root API URLs do not introduce duplicate path separators', async () => {
  await withServer(async (url) => {
    assert.equal(url.href, 'https://example.test/images/generations');
    return Response.json({data: [{b64_json: b64}]});
  }, async url => {
    const response = await post(url, {baseUrl: 'https://example.test/'});
    assert.equal(response.status, 200);
  });
});

test('returned URL download never receives API Authorization header', async () => {
  let calls = 0;
  await withServer(async (url, init) => {
    if (++calls === 1) return Response.json({data: [{url: 'https://images.example.test/output.png'}]});
    assert.equal(url.href, 'https://images.example.test/output.png');
    assert.equal(init.headers.Authorization, undefined);
    assert.equal(init.redirect, 'manual');
    return new Response(Buffer.from(b64, 'base64'), {headers: {'Content-Type': 'image/png'}});
  }, async url => {
    const response = await post(url, {});
    assert.equal(response.status, 200);
    assert.equal((await response.json()).image, image);
    assert.equal(calls, 2);
  });
});

test('foreign web origins are denied before upstream access', async () => {
  await withServer(async () => {throw Error('must not call upstream');}, async url => {
    const response = await post(url, {}, {Origin: 'https://evil.example'});
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('access-control-allow-origin'), null);
    const result = await response.json();
    assert.match(result.error, /无权/);
  });
});

test('API errors hide secret keys and never silently downscale 4K request', async () => {
  let calls = 0;
  await withServer(async () => {
    calls++;
    return Response.json({error: {message: 'size unsupported; key=test-secret'}}, {status: 400});
  }, async url => {
    const response = await post(url, {});
    const result = await response.json();
    assert.equal(response.status, 502);
    assert.match(result.error, /size unsupported/);
    assert.doesNotMatch(result.error, /test-secret/);
    assert.equal(calls, 1);
  });
});

test('API and image redirects are not followed', async () => {
  await withServer(async () => new Response(null, {status: 302, headers: {Location: 'https://other.example'}}), async url => {
    const response = await post(url, {});
    assert.equal(response.status, 502);
    assert.match((await response.json()).error, /重定向/);
  });
});

test('invalid image protocols, uploads and misleading reference mode fail clearly', async () => {
  await withServer(async () => Response.json({data: [{url: 'file:///etc/passwd'}]}), async url => {
    let response = await post(url, {});
    assert.equal(response.status, 502);
    assert.match((await response.json()).error, /协议/);
    response = await post(url, {image});
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /图生图/);
    response = await post(url, {mode: 'edits', image: 'data:image/png;base64,xxx'});
    assert.notEqual(response.status, 200);
  });
});

test('upstream timeout returns a Chinese actionable error', async () => {
  await withServer(async (_url, {signal}) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))), async url => {
    const response = await post(url, {});
    assert.equal(response.status, 504);
    assert.match((await response.json()).error, /超时/);
  }, {timeoutMs: 25});
});

test('server config exposes no secret and only forwards to configured destination', async () => {
  const configLoader=()=>({configured:true,baseUrl:'https://example.test/v1',apiKey:'server-private-key',model:'image-model',source:'下载目录 .env'});
  let calls=0;
  await withServer(async (url,init)=>{calls++;assert.equal(url.origin,'https://example.test');assert.equal(init.headers.Authorization,'Bearer server-private-key');return Response.json({data:[{b64_json:b64}]});},async url=>{
    const config=await (await fetch(url+'/api/config')).json();assert.equal(config.configured,true);assert.ok(!JSON.stringify(config).includes('private-key'));assert.equal(config.apiKey,undefined);
    let r=await post(url,{useServerConfig:true});assert.equal(r.status,200);
    r=await post(url,{useServerConfig:true,baseUrl:'https://evil.example/v1'});assert.equal(r.status,403);assert.equal(calls,1);
    r=await post(url,{useServerConfig:true},{Origin:''});assert.equal(r.status,403);
  },{configLoader});
});

test('model discovery returns image model identifiers without credentials',async()=>{
  const configLoader=()=>({configured:true,baseUrl:'https://example.test/v1',apiKey:'private',model:''});
  await withServer(async(url,init)=>{assert.equal(url.pathname,'/v1/models');assert.equal(init.headers.Authorization,'Bearer private');return Response.json({data:[{id:'gpt-image-1'},{id:'chat-model'},{id:'gemini-image'},{id:'doubao-seedream-5-0-260128'}]});},async url=>{
    const r=await fetch(url+'/api/models');assert.deepEqual(await r.json(),{models:['gpt-image-1','gemini-image','doubao-seedream-5-0-260128']});
  },{configLoader});
});

test('gateway timing and retry headers are reported; no imageConfig is invented', async () => {
  await withServer(async (url, init) => {
    assert.equal(init.body.get('imageConfig'), null);
    return new Response(JSON.stringify({data: [{b64_json: b64}]}), {headers: {'content-type': 'application/json', 'x-litellm-response-duration-ms': '1234.5', 'x-litellm-attempted-retries': '0'}});
  }, async url => {
    const r = await post(url, {mode: 'edits', image, model: 'gemini-3-pro-image-preview', baseUrl: 'https://api.example.com/v1'});
    const j = await r.json();
    assert.equal(r.status, 200);
    assert.equal(j.timing.upstreamMs, 1235);
    assert.equal(j.timing.retries, 0);
  });
});

test('closing the browser request aborts the upstream generation exactly once', async () => {
  let calls = 0, upstreamAborted;
  const aborted = new Promise(resolve => { upstreamAborted = resolve; });
  await withServer(async (url, init) => {
    calls++;
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => { upstreamAborted(); reject(new Error('aborted')); }));
  }, async url => {
    const controller = new AbortController();
    const pending = fetch(`${url}/api/generate`, {method: 'POST', headers: {'Content-Type': 'application/json', Origin: origin}, body: JSON.stringify(defaults), signal: controller.signal}).catch(e => e);
    await new Promise(r => setTimeout(r, 80));
    controller.abort();
    await pending;
    await Promise.race([aborted, new Promise((_, reject) => setTimeout(() => reject(new Error('upstream not aborted')), 2000))]);
    assert.equal(calls, 1);
  });
});

test('saving a key from the page stores it server-side and never echoes it back', async () => {
  let saved = null, store = null;
  const options = {saveConfig: v => { saved = v; store = v; }, clearConfig: () => { store = null; },
    configLoader: () => store ? {configured: true, baseUrl: store.baseUrl, apiKey: store.apiKey, model: '', source: '本机已保存'} : {configured: false}};
  await withServer(async () => { throw new Error('no upstream'); }, async url => {
    const r = await fetch(`${url}/api/config`, {method: 'POST', headers: {'Content-Type': 'application/json', Origin: origin}, body: JSON.stringify({baseUrl: 'https://example.test/v1/', apiKey: 'colleague-secret'})});
    const text = await r.text();
    assert.equal(r.status, 200);
    assert.equal(saved.apiKey, 'colleague-secret');
    assert.equal(saved.baseUrl, 'https://example.test/v1');
    assert.doesNotMatch(text, /colleague-secret/);
    const c = await (await fetch(`${url}/api/config`)).text();
    assert.doesNotMatch(c, /colleague-secret/);
    const del = await fetch(`${url}/api/config`, {method: 'DELETE', headers: {Origin: origin}});
    assert.equal(del.status, 200); assert.equal(store, null);
  }, options);
});

test('a foreign page cannot overwrite or clear the saved key', async () => {
  let saved = false;
  await withServer(async () => { throw new Error('no upstream'); }, async url => {
    const r = await fetch(`${url}/api/config`, {method: 'POST', headers: {'Content-Type': 'application/json', Origin: 'https://evil.example'}, body: JSON.stringify({baseUrl: 'https://evil.example/v1', apiKey: 'x'})});
    assert.equal(r.status, 403);
    const n = await fetch(`${url}/api/config`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({baseUrl: 'https://evil.example/v1', apiKey: 'x'})});
    assert.equal(n.status, 403);
    assert.equal(saved, false);
  }, {saveConfig: () => { saved = true; }, clearConfig: () => { saved = true; }});
});

test('static root serves the app and refuses paths outside it', async () => {
  const {mkdtempSync, writeFileSync} = await import('node:fs');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'wb-static-'));
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>映纹工坊</title>');
  await withServer(async () => { throw new Error('no upstream'); }, async url => {
    const r = await fetch(`${url}/`); assert.equal(r.status, 200); assert.match(await r.text(), /映纹工坊/);
    const esc = await fetch(`${url}/..%2f..%2fetc%2fpasswd`); assert.notEqual(esc.status, 200);
    const api = await fetch(`${url}/api/health`); assert.equal(api.status, 200);
  }, {staticRoot: root});
});

test('multi-reference edit packs all references and rejects >8 or generations mode', async () => {
  let callIndex = 0;
  await withServer(async (url, init) => {
    callIndex++;
    assert.equal(url.pathname, '/v1/images/edits');
    assert.ok(init.body instanceof FormData);
    const all = init.body.getAll('image[]');
    if (callIndex === 1) {
      assert.equal(all.length, 4);
      assert.equal(all[0].name, 'viewport.png');
      assert.equal(all[1].name, 'reference-1.png');
      assert.equal(all[3].name, 'reference-3.png');
    } else {
      assert.equal(all.length, 2);
      assert.equal(all[1].name, 'reference.png');
    }
    return Response.json({data: [{b64_json: b64}]});
  }, async url => {
    const okRes = await post(url, {mode: 'edits', image, references: [image, image, image]});
    assert.equal(okRes.status, 200);

    const compatRes = await post(url, {mode: 'edits', image, reference: image, references: []});
    assert.equal(compatRes.status, 200);

    const tooMany = await post(url, {mode: 'edits', image, references: Array(9).fill(image)});
    assert.equal(tooMany.status, 400);
    assert.match((await tooMany.json()).error, /最多支持 8 张/);

    const genErr = await post(url, {mode: 'generations', references: [image, image]});
    assert.equal(genErr.status, 400);
    assert.match((await genErr.json()).error, /图生图/);
  });
});

test('input_fidelity forwards on edits and automatically retries once if upstream 400 rejects it', async () => {
  let seen = [];
  await withServer(async (_url, init) => {
    const val = init.body.get('input_fidelity');
    seen.push(val);
    if (seen.length === 2) {
      return Response.json({error: {message: 'Unknown parameter: input_fidelity'}}, {status: 400});
    }
    return Response.json({data: [{b64_json: b64}]});
  }, async url => {
    const okRes = await post(url, {mode: 'edits', image, reference: image, input_fidelity: 'high'});
    assert.equal(okRes.status, 200);
    assert.equal((await okRes.json()).fidelityFallback, undefined);

    const fbRes = await post(url, {mode: 'edits', image, reference: image, input_fidelity: 'high'});
    assert.equal(fbRes.status, 200);
    assert.equal((await fbRes.json()).fidelityFallback, true);
    assert.deepEqual(seen, ['high', 'high', null]);

    const badVal = await post(url, {mode: 'edits', image, input_fidelity: 'ultra'});
    assert.equal(badVal.status, 400);
    assert.match((await badVal.json()).error, /input_fidelity/);
  });
});

test('comfyui status, workflow and generate endpoints work and enforce same-origin on mutations', async () => {
  await withServer(async (url, init) => {
    const u = String(url);
    if (u.endsWith('/object_info')) {
      return Response.json({
        CheckpointLoaderSimple: {input: {required: {ckpt_name: [['sdxl.safetensors']]}}},
        ControlNetLoader: {input: {required: {control_net_name: [['depth_cn.safetensors', 'normal_cn.safetensors']]}}},
      });
    }
    if (u.endsWith('/upload/image')) return Response.json({name: 'up.png'});
    if (u.endsWith('/prompt')) return Response.json({prompt_id: 'pid-api-1'});
    if (u.includes('/history/pid-api-1')) {
      return Response.json({'pid-api-1': {status: {status_str: 'success'}, outputs: {'17': {images: [{filename: 'r.png', subfolder: '', type: 'output'}]}}}});
    }
    if (u.includes('/view?')) return new Response(Buffer.from(b64, 'base64'), {status: 200, headers: {'Content-Type': 'image/png'}});
    throw new Error(`unexpected ${u} ${init?.method}`);
  }, async url => {
    const st = await (await fetch(`${url}/api/comfyui/status?url=${encodeURIComponent('http://127.0.0.1:8188')}`)).json();
    assert.equal(st.connected, true);
    assert.equal(st.depthControlNet, 'depth_cn.safetensors');

    const badOrigin = await fetch(`${url}/api/comfyui/workflow`, {method: 'POST', headers: {'Content-Type': 'application/json', Origin: 'https://evil.example'}, body: JSON.stringify({})});
    assert.equal(badOrigin.status, 403);

    const wfRes = await fetch(`${url}/api/comfyui/workflow`, {method: 'POST', headers: {'Content-Type': 'application/json', Origin: origin}, body: JSON.stringify({preset: 'sdxl-dual-cn', checkpoint: 'sdxl.safetensors', depthControlNet: 'depth_cn.safetensors'})});
    assert.equal(wfRes.status, 200);
    const wfJson = await wfRes.json();
    assert.equal(wfJson.workflow['1'].inputs.ckpt_name, 'sdxl.safetensors');

    const genRes = await fetch(`${url}/api/comfyui/generate`, {method: 'POST', headers: {'Content-Type': 'application/json', Origin: origin}, body: JSON.stringify({baseUrl: 'http://127.0.0.1:8188', baseImage: image, depthImage: image, normalImage: image, workflowOptions: {preset: 'sdxl-dual-cn'}})});
    assert.equal(genRes.status, 200);
    const genJson = await genRes.json();
    assert.equal(genJson.promptId, 'pid-api-1');
    assert.ok(genJson.image.startsWith('data:image/png;base64,'));
  });
});
