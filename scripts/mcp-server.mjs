#!/usr/bin/env node
/**
 * 映纹工坊（Yingwen Workbench）内置零依赖标准 MCP Server（stdio 传输）。
 * 让 Claude Code、OpenAI Codex、Google Antigravity 等大模型在任意目录直接：
 * 1. 读取内置 `yingwen-character-studio` Skill 及 6 大实战分册（Tools & Resources）；
 * 2. 探测本机 Blender / Houdini / UE5 / ComfyUI / API 配置状态（严禁泄漏密钥）；
 * 3. 直接传入本地模型路径异步驱动 Houdini MetaHuman 转换、贴图修复与 Blender UE5 Manny 绑骨导出；
 * 4. 按需一键拉起同源映纹网页以配合浏览器调用 window.__workbenchAuto 做 3D 视口多视角 4K 投射与 UV 点岛。
 *
 * 严格约束：stdout 仅用于 JSON-RPC 2.0 协议帧输出；所有诊断输出一律走 stderr。
 */

import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readServerConfig } from '../env-config.mjs';
import { createSkillRegistry } from './skill-registry.mjs';
import { createMetaHumanManager } from './metahuman-bridge.mjs';
import { createCharacterPipelineManager, detectCharacterPipelineEnvironment } from './character-rig-bridge.mjs';
import { probeComfyUI, buildComfyWorkflow } from './comfyui-bridge.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(SCRIPT_DIR, '..');
export const SERVER_INFO = { name: 'yingwen-workbench', version: '2.0.0' };
const MODEL_EXTS = new Set(['.glb', '.obj', '.fbx']);

const SERVER_INSTRUCTIONS = [
  '你是正在操作「映纹工坊（Yingwen Workbench）」的 AI 工程师。',
  '1. 执行任何 3D 贴图精修、MetaHuman 拓扑与面部微表面、高阶骨骼动力学、Groom & UE 5.9 Lookdev、Q 版手办打印或 300 DPI 文创与全息工作前，请先调用 `yingwen_read_skill` 读取 `yingwen-character-studio` 主路由或对应分册 `references/01~06*.md`。',
  '2. 本地重资产转换与绑骨优先直接调用 `yingwen_metahuman_convert` / `yingwen_character_pipeline` 传入本地文件路径，无需经浏览器上传；结束后用 `yingwen_metahuman_job` / `yingwen_character_job` 获取本地产物绝对路径。',
  '3. 若需使用 WebGL 3D 视口多视角投射、免 API 网页接力或 3D+2D UV 分屏点岛，请先调用 `yingwen_ensure_workbench` 确认或拉起本地服务，再经浏览器在同源页调用 `window.__workbenchAuto`。',
  '4. 严守视觉闭环铁律：必须实际打开或 inspect 渲染图/贴图/截图确认质量，禁止未经看图核验即宣称完成，禁止泄漏或打印任何 API Key，禁止并发重复提交付费生图/建模请求。',
].join('\n');

export const MCP_TOOLS = [
  {
    name: 'yingwen_list_skills',
    description: '列出映纹工坊内置 AI Skill、本地权威目录及全部可按需读取的实战分册手册列表。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'yingwen_read_skill',
    description: '读取内置 Skill（默认 yingwen-character-studio）：可读取主路由 SKILL.md、指定分册 references/<file> 或合并单页 Bundle。',
    inputSchema: {
      type: 'object',
      properties: {
        skillName: { type: 'string', description: 'Skill 名称，默认 yingwen-character-studio' },
        reference: { type: 'string', description: '分册文件名（如 04-groom-and-ue59-lookdev.md），省略则返回主入口 SKILL.md' },
        bundle: { type: 'boolean', description: '为 true 时返回 SKILL.md + 全部 6 篇分册的单页完整版' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'yingwen_status',
    description: '聚合探测本机 Blender、Houdini + MetaHuman 模板、UE5、图片 API 配置（脱敏，绝不泄漏密钥）、已启动的映纹工坊端口及可选 ComfyUI 状态。',
    inputSchema: {
      type: 'object',
      properties: {
        checkComfy: { type: 'boolean', description: '是否同时探测本机 ComfyUI 连接状态' },
        comfyUrl: { type: 'string', description: '本机 ComfyUI 地址，默认 http://127.0.0.1:8188' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'yingwen_ensure_workbench',
    description: '探测映纹工坊本地网页是否已在运行；如未运行且 dist/ 已构建，则在后台启动同源网页服务并返回可访问 URL 与 window.__workbenchAuto 接手指引。',
    inputSchema: {
      type: 'object',
      properties: {
        startIfStopped: { type: 'boolean', description: '未检测到运行中服务时是否自动启动本地静态+API 服务，默认 true' },
        port: { type: 'number', description: '自定义启动端口（如 8787 或 17860），默认自动探测并在 8787 启动' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'yingwen_metahuman_convert',
    description: '直接读取本机头模文件路径（.glb / .obj / .fbx），异步启动 Houdini 20.5 MetaHuman 严格拓扑转换与 4K PBR 重烘焙任务。',
    inputSchema: {
      type: 'object',
      required: ['inputPath'],
      properties: {
        inputPath: { type: 'string', description: '本机头模绝对路径（.glb / .obj / .fbx）' },
        resolution: { type: 'number', enum: [1024, 2048, 4096], description: '重烘焙贴图分辨率，默认 2048' },
        separateEyesProtect: { type: 'boolean', description: '是否开启眼球/眼窝保护，默认 true' },
        smoothBrows: { type: 'number', description: '眉弓与上眼睑预平滑强度 0..1，默认 0.35' },
        snapStrength: { type: 'number', description: '自由皮肤贴合强度 0..1，默认 0.92' },
        iterations: { type: 'number', description: 'TopoTransfer 迭代次数 8..28，默认 16' },
        saveHip: { type: 'boolean', description: '是否保存可编辑 .hip 工程，默认 true' },
        yawDeg: { type: 'number', description: '可选绕 Y 轴正面角（度）' },
        repair: { type: 'object', description: '可选转换后贴图自动修复参数' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'yingwen_metahuman_job',
    description: '查询 MetaHuman 拓扑转换任务实时进度，或取消正在运行的任务；完成后返回带本地绝对路径的全部产出文件。',
    inputSchema: {
      type: 'object',
      required: ['jobId'],
      properties: {
        jobId: { type: 'string', description: '由 yingwen_metahuman_convert 返回的 jobId' },
        action: { type: 'string', enum: ['status', 'cancel'], description: '默认 status；传 cancel 可终止任务' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'yingwen_metahuman_repair',
    description: '对已完成的 MetaHuman 转换任务执行秒级贴图后处理修复（颈缝、眼眶清边、眉型对称/去眉、唇缝与肤色匀化）。',
    inputSchema: {
      type: 'object',
      required: ['jobId'],
      properties: {
        jobId: { type: 'string', description: '已完成状态的 MetaHuman jobId' },
        fixNeckSeam: { type: 'boolean' },
        cleanEyeMargin: { type: 'boolean' },
        browMode: { type: 'string', enum: ['keep', 'symmetry', 'remove'] },
        browSymDirection: { type: 'string', enum: ['auto', 'l2r', 'r2l'] },
        cleanMouthSeam: { type: 'boolean' },
        harmonizeBackSeam: { type: 'boolean' },
        evenSkinTone: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'yingwen_character_pipeline',
    description: '直接传入头模/身体/头发本机模型路径，启动 Blender 180cm 组装、UE5 Manny 骨骼绑定、裙摆链、头发 UVWind WPO 编码与 UE5 IK 重定向剧本导出。',
    inputSchema: {
      type: 'object',
      properties: {
        headPath: { type: 'string', description: '可选：本机头模路径（.glb / .obj / .fbx）' },
        bodyPath: { type: 'string', description: '可选：本机身体/服装路径（.glb / .obj / .fbx）' },
        hairPath: { type: 'string', description: '可选：本机头发模型路径（.glb / .obj / .fbx）' },
        characterName: { type: 'string', description: 'UE5 英文资产名，默认 Hero_Character' },
        targetHeightCm: { type: 'number', description: '目标归一化身高（cm，120..220），默认 180' },
        buildSkirtBones: { type: 'boolean', description: '是否生成裙摆骨骼链，默认 true' },
        buildPropBones: { type: 'boolean', description: '是否生成腰佩/挂件/袖口辅骨，默认 true' },
        encodeHairWpo: { type: 'boolean', description: '是否编码零骨骼头发 UVWind + WindData WPO 数据，默认 true' },
        antiGhostRefine: { type: 'boolean', description: '是否记录 weight^8 抗重影规范标记，默认 true' },
        ue5IkMode: { type: 'boolean', description: '是否生成 UE5 IK_Rig / IKRetargeter / M_Hair_WPO 一键脚本，默认 true' },
        hairStrengthM: { type: 'number', description: 'WPO 摆幅米值 0.01..0.12，默认 0.05' },
        hairGustHz: { type: 'number', description: 'WPO 阵风频率 Hz，默认 0.35' },
        hairFlutterHz: { type: 'number', description: 'WPO 颤动频率 Hz，默认 1.3' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'yingwen_character_job',
    description: '查询或取消角色全链路装配与 UE5 IK 导出任务，完成后返回 SK_Character_UE5.fbx、.blend 与 ue5_setup_ik_retarget.py 本地绝对路径。',
    inputSchema: {
      type: 'object',
      required: ['jobId'],
      properties: {
        jobId: { type: 'string', description: '由 yingwen_character_pipeline 返回的 jobId' },
        action: { type: 'string', enum: ['status', 'cancel'], description: '默认 status；传 cancel 可终止任务' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'yingwen_comfyui_status',
    description: '探测本机 ComfyUI 服务连通性、可用底模、UNET 与 Depth / Normal ControlNet 列表。',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '本机 ComfyUI 地址，默认 http://127.0.0.1:8188' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'yingwen_comfyui_workflow',
    description: '生成可直接提交或导出的 ComfyUI 几何硬控（Depth + Normal）标准 API JSON 工作流。',
    inputSchema: {
      type: 'object',
      properties: {
        preset: { type: 'string', enum: ['sdxl-dual-cn', 'flux-depth', 'custom-template'] },
        checkpoint: { type: 'string' },
        depthControlNet: { type: 'string' },
        normalControlNet: { type: 'string' },
        denoise: { type: 'number' },
        depthStrength: { type: 'number' },
        normalStrength: { type: 'number' },
        steps: { type: 'number' },
        prompt: { type: 'string' },
        negativePrompt: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
];

function validateModelFile(rawPath, label) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new Error(`${label}路径不能为空。`);
  }
  const absPath = resolve(rawPath.trim());
  if (!existsSync(absPath)) {
    throw new Error(`${label}文件不存在：${absPath}`);
  }
  const st = statSync(absPath);
  if (!st.isFile()) {
    throw new Error(`${label}不是普通文件：${absPath}`);
  }
  const ext = extname(absPath).toLowerCase();
  if (!MODEL_EXTS.has(ext)) {
    throw new Error(`${label}仅支持 .glb / .obj / .fbx 格式：${absPath}`);
  }
  return absPath;
}

async function probeWorkbenchServers(fetchImpl = fetch) {
  const candidates = [
    { kind: 'dev-ui', url: 'http://127.0.0.1:5173', healthUrl: 'http://127.0.0.1:5173/api/health' },
    { kind: 'api-server', url: 'http://127.0.0.1:8787', healthUrl: 'http://127.0.0.1:8787/api/health' },
  ];
  for (let p = 17860; p <= 17863; p++) {
    candidates.push({ kind: 'packaged-or-managed', url: `http://127.0.0.1:${p}`, healthUrl: `http://127.0.0.1:${p}/api/health` });
  }
  const active = [];
  await Promise.all(
    candidates.map(async c => {
      try {
        const res = await fetchImpl(c.healthUrl, { method: 'GET', signal: AbortSignal.timeout(600) });
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          active.push({ ...c, ok: true, service: data.service || '映纹工坊' });
        }
      } catch {}
    }),
  );
  return active;
}

function jsonToolResult(payload, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

function textToolResult(text) {
  return {
    content: [{ type: 'text', text: String(text || '') }],
  };
}

/**
 * 创建不绑定 stdio 流的纯函数型 MCP JSON-RPC 2.0 处理器，便于直接集成或单元测试。
 * @param {object} [deps]
 */
export function createMcpHandler({
  repoRoot = REPO_ROOT,
  skillRegistry = createSkillRegistry({ skillsRoot: join(repoRoot, 'skills') }),
  metaHumanManager = createMetaHumanManager(),
  characterManager = createCharacterPipelineManager(),
  configLoader = readServerConfig,
  fetchImpl = fetch,
  spawnImpl = spawn,
  comfyProbe = probeComfyUI,
  comfyWorkflow = buildComfyWorkflow,
} = {}) {
  const mhOutDirs = new Map();
  const charOutDirs = new Map();

  const attachJobFilePaths = (job, outDirMap, resolver) => {
    if (!job || !Array.isArray(job.files)) return job;
    const outDir = outDirMap.get(job.jobId) || '';
    return {
      ...job,
      ...(outDir ? { outDir } : {}),
      files: job.files.map(f => {
        let absPath = outDir ? join(outDir, f.name) : null;
        if (!absPath && typeof resolver === 'function') {
          const resolved = resolver(job.jobId, f.name);
          if (resolved?.path) absPath = resolved.path;
        }
        return { ...f, ...(absPath ? { path: absPath } : {}) };
      }),
    };
  };

  const callTool = async (name, rawArgs = {}) => {
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};

    if (name === 'yingwen_list_skills') {
      return jsonToolResult({
        skills: skillRegistry.listSkills(),
      });
    }

    if (name === 'yingwen_read_skill') {
      const skillName = String(args.skillName || 'yingwen-character-studio');
      if (args.reference) {
        const ref = skillRegistry.getSkillReference(skillName, String(args.reference));
        if (!ref) return jsonToolResult({ error: `未找到分册参考手册：${args.reference}` }, true);
        return textToolResult(ref.markdown);
      }
      if (args.bundle) {
        const md = skillRegistry.getSkillBundle(skillName);
        if (!md) return jsonToolResult({ error: `未找到 Skill：${skillName}` }, true);
        return textToolResult(md);
      }
      const skill = skillRegistry.getSkill(skillName);
      if (!skill) return jsonToolResult({ error: `未找到 Skill：${skillName}` }, true);
      return textToolResult(skill.skillMarkdown);
    }

    if (name === 'yingwen_status') {
      const dcc = detectCharacterPipelineEnvironment();
      const mh = metaHumanManager.getStatus();
      const cfg = configLoader();
      const safeApiCfg = {
        configured: !!cfg.configured,
        baseUrl: cfg.baseUrl || null,
        model: cfg.model || null,
        source: cfg.source || null,
      };
      const runningWorkbench = await probeWorkbenchServers(fetchImpl);
      const comfy = args.checkComfy
        ? await comfyProbe(args.comfyUrl || 'http://127.0.0.1:8188', { fetchImpl })
        : null;
      return jsonToolResult({
        repoRoot,
        toolchain: {
          blenderReady: dcc.blenderReady,
          blenderVersion: dcc.blenderVersion,
          houdiniReady: mh.ready,
          houdiniVersion: mh.houdiniVersion,
          templateFound: mh.templateFound,
          ue5Ready: dcc.ue5Ready,
          ue5Version: dcc.ue5Version,
        },
        imageApiConfig: safeApiCfg,
        runningWorkbench,
        ...(comfy ? { comfyui: comfy } : {}),
        skills: skillRegistry.listSkills().map(s => ({ id: s.id, references: s.references.map(r => r.file) })),
      });
    }

    if (name === 'yingwen_ensure_workbench') {
      const active = await probeWorkbenchServers(fetchImpl);
      if (active.length > 0) {
        return jsonToolResult({
          running: true,
          started: false,
          services: active,
          autoInterface: 'window.__workbenchAuto',
          note: '映纹工坊已在运行。使用浏览器访问上述地址即可触发 window.__workbenchAuto 进行视口拍照、6 面投射与 UV 点岛蒙版。',
        });
      }
      if (args.startIfStopped === false) {
        return jsonToolResult({ running: false, started: false, services: [] });
      }
      const distDir = join(repoRoot, 'dist');
      const apiServerPath = join(repoRoot, 'api-server.mjs');
      if (!existsSync(join(distDir, 'index.html'))) {
        return jsonToolResult(
          {
            running: false,
            started: false,
            error: `未找到已构建前端 (${join(distDir, 'index.html')})。请先在 ${repoRoot} 执行 \`npm run build\` 或直接执行 \`npm run dev\`。`,
          },
          true,
        );
      }
      const targetPort = Number.isInteger(args.port) && args.port >= 1024 && args.port <= 65535 ? args.port : 8787;
      const origin = `http://127.0.0.1:${targetPort}`;
      const child = spawnImpl(process.execPath, [apiServerPath], {
        cwd: repoRoot,
        detached: true,
        stdio: 'ignore',
        env: {
          ...process.env,
          WORKBENCH_API_PORT: String(targetPort),
          WORKBENCH_STATIC_ROOT: distDir,
          WORKBENCH_ALLOWED_ORIGINS: `${origin},http://localhost:${targetPort}`,
        },
      });
      child.unref?.();

      let ready = false;
      for (let i = 0; i < 15; i++) {
        await new Promise(r => setTimeout(r, 200));
        try {
          const r = await fetchImpl(`${origin}/api/health`, { signal: AbortSignal.timeout(400) });
          if (r.ok) {
            ready = true;
            break;
          }
        } catch {}
      }
      return jsonToolResult(
        {
          running: ready,
          started: ready,
          pid: child.pid || null,
          url: origin,
          autoInterface: 'window.__workbenchAuto',
          note: ready
            ? '已在后台启动独立同源映纹工坊服务（含静态网页 + API），可立即在浏览器打开该地址使用。'
            : '已尝试启动进程但尚未就绪，请检查端口占用或直接运行 npm run dev。',
        },
        !ready,
      );
    }

    if (name === 'yingwen_metahuman_convert') {
      const inputPath = validateModelFile(args.inputPath, '头模');
      const dirs = metaHumanManager.allocateJobDirs();
      mhOutDirs.set(dirs.jobId, dirs.outDir);
      const options = { ...args };
      delete options.inputPath;
      const job = metaHumanManager.startJob({
        ...dirs,
        inputPath,
        originalName: basename(inputPath),
        options,
      });
      return jsonToolResult({
        job: attachJobFilePaths(job, mhOutDirs, metaHumanManager.resolveJobFile),
        outDir: dirs.outDir,
        next: '请轮询 yingwen_metahuman_job 直到 status=done，再读取输出图像或加载到 Blender/UE5。',
      });
    }

    if (name === 'yingwen_metahuman_job') {
      const jobId = String(args.jobId || '');
      const action = args.action || 'status';
      const job = action === 'cancel' ? metaHumanManager.cancelJob(jobId) : metaHumanManager.getJob(jobId);
      if (!job) return jsonToolResult({ error: `MetaHuman 任务不存在：${jobId}` }, true);
      return jsonToolResult({ job: attachJobFilePaths(job, mhOutDirs, metaHumanManager.resolveJobFile) });
    }

    if (name === 'yingwen_metahuman_repair') {
      const jobId = String(args.jobId || '');
      const repairOpts = { ...args };
      delete repairOpts.jobId;
      const job = await metaHumanManager.repairJob(jobId, repairOpts);
      return jsonToolResult({ job: attachJobFilePaths(job, mhOutDirs, metaHumanManager.resolveJobFile) });
    }

    if (name === 'yingwen_character_pipeline') {
      const headPath = args.headPath ? validateModelFile(args.headPath, '头模') : null;
      const bodyPath = args.bodyPath ? validateModelFile(args.bodyPath, '身体模型') : null;
      const hairPath = args.hairPath ? validateModelFile(args.hairPath, '头发模型') : null;
      if (!headPath && !bodyPath) {
        throw new Error('请至少提供 headPath 或 bodyPath 之一。');
      }
      const dirs = characterManager.allocateJobDirs();
      charOutDirs.set(dirs.jobId, dirs.outDir);
      const options = { ...args };
      delete options.headPath;
      delete options.bodyPath;
      delete options.hairPath;
      const job = characterManager.startJob({
        ...dirs,
        headPath,
        bodyPath,
        hairPath,
        options,
      });
      return jsonToolResult({
        job: attachJobFilePaths(job, charOutDirs, characterManager.resolveJobFile),
        outDir: dirs.outDir,
        next: '请轮询 yingwen_character_job 直到 status=done。',
      });
    }

    if (name === 'yingwen_character_job') {
      const jobId = String(args.jobId || '');
      const action = args.action || 'status';
      const job = action === 'cancel' ? characterManager.cancelJob(jobId) : characterManager.getJob(jobId);
      if (!job) return jsonToolResult({ error: `角色全链路任务不存在：${jobId}` }, true);
      return jsonToolResult({ job: attachJobFilePaths(job, charOutDirs, characterManager.resolveJobFile) });
    }

    if (name === 'yingwen_comfyui_status') {
      const status = await comfyProbe(args.url || 'http://127.0.0.1:8188', { fetchImpl });
      return jsonToolResult(status);
    }

    if (name === 'yingwen_comfyui_workflow') {
      const workflow = comfyWorkflow(args);
      return jsonToolResult({ workflow });
    }

    throw Object.assign(new Error(`未知 MCP 工具：${name}`), { rpcCode: -32601 });
  };

  const listResources = () => {
    const resources = [];
    for (const sk of skillRegistry.listSkills()) {
      resources.push({
        uri: `yingwen://skills/${sk.id}`,
        name: `${sk.id} (主路由)`,
        description: sk.description,
        mimeType: 'text/markdown',
      });
      resources.push({
        uri: `yingwen://skills/${sk.id}/bundle`,
        name: `${sk.id} (完整单页版)`,
        description: '包含 SKILL.md 与全部 6 篇分册的完整合并文档',
        mimeType: 'text/markdown',
      });
      for (const ref of sk.references) {
        resources.push({
          uri: `yingwen://skills/${sk.id}/references/${ref.file}`,
          name: `${sk.id} / ${ref.title}`,
          description: `分册参考手册：${ref.file}`,
          mimeType: 'text/markdown',
        });
      }
    }
    return resources;
  };

  const readResource = uri => {
    const raw = String(uri || '');
    const mBundle = raw.match(/^yingwen:\/\/skills\/([^/]+)\/bundle$/);
    if (mBundle) {
      const text = skillRegistry.getSkillBundle(mBundle[1]);
      if (!text) return null;
      return [{ uri: raw, mimeType: 'text/markdown', text }];
    }
    const mRef = raw.match(/^yingwen:\/\/skills\/([^/]+)\/references\/([^/]+)$/);
    if (mRef) {
      const ref = skillRegistry.getSkillReference(mRef[1], mRef[2]);
      if (!ref) return null;
      return [{ uri: raw, mimeType: 'text/markdown', text: ref.markdown }];
    }
    const mMain = raw.match(/^yingwen:\/\/skills\/([^/]+)$/);
    if (mMain) {
      const sk = skillRegistry.getSkill(mMain[1]);
      if (!sk) return null;
      return [{ uri: raw, mimeType: 'text/markdown', text: sk.skillMarkdown }];
    }
    return null;
  };

  const getPrompt = (name, args = {}) => {
    if (name !== 'yingwen_full_pipeline') return null;
    const stage = String(args.stage || 'all');
    const assetPath = String(args.assetPath || '<待传入模型或资产路径>');
    return {
      description: '以映纹工坊与 yingwen-character-studio 标准执行全链路角色/道具/文创生产',
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              `请先通过 MCP 工具 \`yingwen_status\` 与 \`yingwen_read_skill\`（阶段=${stage}）读取最新 \`yingwen-character-studio\` 规范。`,
              `目标资产：${assetPath}`,
              `要求：遵循渐进式披露按需加载对应分册，优先用本 MCP 工具直接驱动本地 Houdini / Blender / 映纹服务；每步完成后必须查看成片并定量验收，不泄漏密钥，不盲目重试付费接口。`,
            ].join('\n'),
          },
        },
      ],
    };
  };

  /**
   * 处理单条 JSON-RPC 2.0 消息；通知类消息返回 null。
   * @param {object} msg
   */
  const handleMessage = async msg => {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      if (msg && msg.id !== undefined) {
        return { jsonrpc: '2.0', id: msg.id, error: { code: -32600, message: '无效的 JSON-RPC 2.0 请求。' } };
      }
      return null;
    }

    const hasId = Object.hasOwn(msg, 'id') && msg.id !== undefined && msg.id !== null;
    const method = msg.method;
    const params = msg.params || {};

    if (!hasId) {
      // notifications/* 等无需响应的通知
      return null;
    }

    try {
      let result;
      if (method === 'initialize') {
        const reqVer = typeof params.protocolVersion === 'string' && params.protocolVersion.trim()
          ? params.protocolVersion.trim()
          : '2024-11-05';
        result = {
          protocolVersion: reqVer,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
            prompts: { listChanged: false },
          },
          serverInfo: SERVER_INFO,
          instructions: SERVER_INSTRUCTIONS,
        };
      } else if (method === 'ping') {
        result = {};
      } else if (method === 'tools/list') {
        result = { tools: MCP_TOOLS };
      } else if (method === 'tools/call') {
        try {
          result = await callTool(params.name, params.arguments || {});
        } catch (err) {
          if (err?.rpcCode === -32601) throw err;
          result = jsonToolResult({ error: err?.message || '工具执行失败。' }, true);
        }
      } else if (method === 'resources/list') {
        result = { resources: listResources() };
      } else if (method === 'resources/read') {
        const contents = readResource(params.uri);
        if (!contents) {
          return { jsonrpc: '2.0', id: msg.id, error: { code: -32002, message: `资源不存在：${params.uri}` } };
        }
        result = { contents };
      } else if (method === 'prompts/list') {
        result = {
          prompts: [
            {
              name: 'yingwen_full_pipeline',
              description: '读取 yingwen-character-studio Skill 并以映纹工坊标准执行角色/道具/手办/文创流水线',
              arguments: [
                { name: 'stage', description: '目标阶段：texture/face/rig/ue59/chibi/merch/all', required: false },
                { name: 'assetPath', description: '输入资产本地路径', required: false },
              ],
            },
          ],
        };
      } else if (method === 'prompts/get') {
        const promptObj = getPrompt(params.name, params.arguments || {});
        if (!promptObj) {
          return { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: `Prompt 不存在：${params.name}` } };
        }
        result = promptObj;
      } else {
        return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `未知方法：${method}` } };
      }
      return { jsonrpc: '2.0', id: msg.id, result };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: err?.rpcCode || -32603, message: err?.message || 'MCP 内部错误。' },
      };
    }
  };

  return { handleMessage };
}

/**
 * 启动标准 stdio 传输循环（自适应 NDJSON 与 Content-Length 双向帧）。
 */
export function startStdioServer(deps = {}) {
  // 防止任何下游模块误打印 console.log 污染 JSON-RPC stdout 通道
  console.log = (...a) => console.error(...a);
  const handler = createMcpHandler(deps);

  let buf = Buffer.alloc(0);
  let frameStyle = 'ndjson';
  let chain = Promise.resolve();

  const sendResponse = obj => {
    if (!obj) return;
    const json = JSON.stringify(obj);
    if (frameStyle === 'lsp') {
      const payload = Buffer.from(json, 'utf8');
      process.stdout.write(`Content-Length: ${payload.length}\r\n\r\n`);
      process.stdout.write(payload);
    } else {
      process.stdout.write(json + '\n');
    }
  };

  const dispatchMessage = rawText => {
    const trimmed = rawText.trim();
    if (!trimmed) return;
    chain = chain.then(async () => {
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        return;
      }
      const resp = await handler.handleMessage(msg);
      sendResponse(resp);
    }).catch(err => {
      process.stderr.write(`[yingwen-mcp] 处理消息失败: ${err?.stack || err}\n`);
    });
  };

  process.stdin.on('data', chunk => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length > 0) {
      const preview = buf.subarray(0, 64).toString('utf8');
      if (/^Content-Length:/i.test(preview.trimStart())) {
        frameStyle = 'lsp';
        const sepIdx = buf.indexOf('\r\n\r\n');
        const altIdx = sepIdx === -1 ? buf.indexOf('\n\n') : -1;
        const headerEnd = sepIdx !== -1 ? sepIdx : altIdx;
        const delimLen = sepIdx !== -1 ? 4 : 2;
        if (headerEnd === -1) break;
        const headerText = buf.subarray(0, headerEnd).toString('utf8');
        const mLen = headerText.match(/Content-Length:\s*(\d+)/i);
        if (!mLen) {
          buf = buf.subarray(headerEnd + delimLen);
          continue;
        }
        const len = Number(mLen[1]);
        const bodyStart = headerEnd + delimLen;
        if (buf.length < bodyStart + len) break;
        const body = buf.subarray(bodyStart, bodyStart + len).toString('utf8');
        buf = buf.subarray(bodyStart + len);
        dispatchMessage(body);
      } else {
        const nl = buf.indexOf('\n');
        if (nl === -1) break;
        const line = buf.subarray(0, nl).toString('utf8');
        buf = buf.subarray(nl + 1);
        dispatchMessage(line);
      }
    }
  });

  process.stdin.resume();
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  startStdioServer();
}
