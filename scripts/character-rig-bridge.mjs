/**
 * 映纹工坊 ↔ Blender / UE5 一体化角色全链路装配、自动绑骨与 IK 重定向桥接管理器。
 * 负责探测本机 Blender / Houdini MetaHuman / UE 5.x 工具链状态，异步调度角色全链路流水线任务并提供白名单产物下载。
 */

import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, readdirSync } from 'node:fs';
import { join, normalize, resolve, sep, extname } from 'node:path';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { detectHoudiniEnvironment } from './metahuman-bridge.mjs';

const SCRIPT_DIR = fileURLToPath(new URL('./', import.meta.url));
const DEFAULT_PIPELINE_CLI = join(SCRIPT_DIR, 'character_pipeline', 'cli.py');
const DEFAULT_JOBS_ROOT = join(os.tmpdir(), 'yingwen-character-jobs');

export const ALLOWED_CHARACTER_ARTIFACTS = new Set([
  'SK_Character_UE5.fbx',
  'Character_Rigged.blend',
  'ue5_setup_ik_retarget.py',
  'pipeline_manifest.json',
  'hair_wpo_params.json',
]);

const ARTIFACT_MIME = {
  '.fbx': 'application/octet-stream',
  '.blend': 'application/octet-stream',
  '.py': 'text/x-python; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

const JOB_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;

/**
 * 探测本机 Blender 可执行文件及版本号。
 */
export function findBlenderBinary() {
  const candidates = [];
  if (process.env.BLENDER_BIN) candidates.push(process.env.BLENDER_BIN);
  candidates.push('/Applications/Blender.app/Contents/MacOS/Blender');
  try {
    const whichPath = execFileSync('which', ['blender'], { encoding: 'utf8', timeout: 1500 }).trim();
    if (whichPath) candidates.push(whichPath);
  } catch {}

  for (const p of candidates) {
    if (p && existsSync(p)) {
      let version = 'Blender';
      try {
        const ver = execFileSync(p, ['--version'], { encoding: 'utf8', timeout: 3000 }).trim();
        const m = ver.match(/Blender\s+(\d+\.\d+(?:\.\d+)?)/i);
        if (m) version = m[1];
      } catch {}
      return { path: p, version };
    }
  }
  return null;
}

/**
 * 探测本机 Unreal Engine 5.x 安装路径与版本号。
 */
export function findUE5Binary() {
  const candidates = [];
  if (process.env.UE5_EDITOR_BIN) candidates.push(process.env.UE5_EDITOR_BIN);
  for (const root of ['/Applications/UE5', '/Users/Shared/Epic Games']) {
    try {
      if (!existsSync(root)) continue;
      const dirs = readdirSync(root).filter(d => /^UE_5\./.test(d)).sort().reverse();
      for (const d of dirs) {
        candidates.push({
          version: d.replace(/^UE_/, ''),
          path: join(root, d, 'Engine/Binaries/Mac/UnrealEditor.app/Contents/MacOS/UnrealEditor'),
        });
      }
    } catch {}
  }

  for (const item of candidates) {
    const p = typeof item === 'string' ? item : item.path;
    if (p && existsSync(p)) {
      const m = p.match(/UE_(\d+\.\d+)/);
      return {
        path: p,
        version: typeof item === 'object' && item.version ? item.version : (m ? m[1] : '5.x'),
      };
    }
  }
  return null;
}

/**
 * 综合探测角色全链路所需的 Blender、Houdini MetaHuman 及 UE5 工具链状态。
 */
export function detectCharacterPipelineEnvironment({
  blenderPath = null,
  ue5Path = null,
  hythonPath = null,
  templatePath = null,
} = {}) {
  const blenderInfo = blenderPath
    ? (existsSync(blenderPath) ? { path: blenderPath, version: 'Custom' } : null)
    : findBlenderBinary();
  const ue5Info = ue5Path
    ? (existsSync(ue5Path) ? { path: ue5Path, version: '5.x' } : null)
    : findUE5Binary();
  const mhEnv = detectHoudiniEnvironment({ hythonPath, templatePath });

  const blenderReady = Boolean(blenderInfo);
  const ue5Ready = Boolean(ue5Info);
  const houdiniReady = Boolean(mhEnv.ready);
  const ready = blenderReady;

  let reason = '';
  if (!blenderReady) {
    reason = '未检测到本机 Blender（建议 Blender 4.2+/5.2，可设置环境变量 BLENDER_BIN）。';
  }

  return {
    ready,
    blenderReady,
    blenderVersion: blenderInfo?.version || null,
    blenderPath: blenderInfo?.path || null,
    houdiniReady,
    houdiniVersion: mhEnv.houdiniVersion,
    ue5Ready,
    ue5Version: ue5Info?.version || null,
    ue5Path: ue5Info?.path || null,
    reason,
  };
}

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeJobView(job) {
  return {
    jobId: job.jobId,
    status: job.status,
    step: job.step,
    percent: job.percent,
    message: job.message,
    characterName: job.characterName,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    error: job.error || null,
    manifest: job.manifest || null,
    files: job.files || [],
  };
}

/**
 * 创建并管理映纹工坊 v2.0 角色一体化流水线异步任务池。
 */
export function createCharacterPipelineManager({
  jobsRoot = DEFAULT_JOBS_ROOT,
  cliPath = DEFAULT_PIPELINE_CLI,
  blenderPath = null,
  ue5Path = null,
  hythonPath = null,
  templatePath = null,
  spawnImpl = spawn,
} = {}) {
  mkdirSync(jobsRoot, { recursive: true });
  const jobs = new Map();

  const getStatus = () => detectCharacterPipelineEnvironment({ blenderPath, ue5Path, hythonPath, templatePath });

  const allocateJobDirs = () => {
    const jobId = `char-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
    const jobDir = join(jobsRoot, jobId);
    const outDir = join(jobDir, 'out');
    mkdirSync(outDir, { recursive: true });
    return { jobId, jobDir, outDir };
  };

  /**
   * 启动一条端到端角色装配、绑骨与 UE5 IK 重定向导出任务。
   */
  const startJob = ({
    jobId: presetJobId,
    jobDir: presetJobDir,
    outDir: presetOutDir,
    headPath = null,
    bodyPath = null,
    hairPath = null,
    options = {},
  } = {}) => {
    const env = getStatus();
    if (!env.ready) {
      const err = new Error(env.reason || '本机 Blender 绑定环境未就绪。');
      err.status = 503;
      throw err;
    }
    if (!headPath && !bodyPath) {
      const err = new Error('请至少提供头模或身体模型后再启动角色流水线。');
      err.status = 400;
      throw err;
    }

    for (const j of jobs.values()) {
      if (j.status === 'running') {
        const err = new Error('当前已有角色全链路装配绑骨任务正在执行，请等待完成或先取消。');
        err.status = 409;
        throw err;
      }
    }

    const allocated = (presetJobId && presetJobDir && presetOutDir)
      ? { jobId: presetJobId, jobDir: presetJobDir, outDir: presetOutDir }
      : allocateJobDirs();

    const safeName = String(options.characterName || 'Hero_Character')
      .replace(/[^\w\-\u4e00-\u9fff]+/g, '_')
      .slice(0, 48) || 'Hero_Character';
    const targetHeightCm = clampNum(options.targetHeightCm, 120, 220, 180);
    const buildSkirtBones = options.buildSkirtBones !== false;
    const buildPropBones = options.buildPropBones !== false;
    const encodeHairWpo = options.encodeHairWpo !== false;
    const antiGhostRefine = options.antiGhostRefine !== false;
    const convertHeadMetaHuman = Boolean(options.convertHeadMetaHuman);
    const ue5IkMode = options.ue5IkMode !== false;

    const jobConfig = {
      characterName: safeName,
      targetHeightCm,
      buildSkirtBones,
      buildPropBones,
      encodeHairWpo,
      antiGhostRefine,
      convertHeadMetaHuman,
      ue5IkMode,
      hairWind: {
        strengthM: clampNum(options.hairStrengthM, 0.01, 0.12, 0.05),
        gustHz: clampNum(options.hairGustHz, 0.1, 2.0, 0.35),
        flutterHz: clampNum(options.hairFlutterHz, 0.2, 4.0, 1.3),
      },
    };

    const cliArgs = [
      '-b',
      '--factory-startup',
      '-P', cliPath,
      '--',
      '--out-dir', allocated.outDir,
      '--config-json', JSON.stringify(jobConfig),
    ];
    if (headPath) cliArgs.push('--head', headPath);
    if (bodyPath) cliArgs.push('--body', bodyPath);
    if (hairPath) cliArgs.push('--hair', hairPath);

    const job = {
      jobId: allocated.jobId,
      jobDir: allocated.jobDir,
      outDir: allocated.outDir,
      characterName: safeName,
      status: 'running',
      step: 'init',
      percent: 4,
      message: '已提交至 Blender / UE5 IK 一体化角色引擎…',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      error: null,
      manifest: null,
      files: [],
      child: null,
      stdoutBuf: '',
      stderrBuf: '',
    };
    jobs.set(job.jobId, job);

    const child = spawnImpl(env.blenderPath, cliArgs, {
      cwd: allocated.jobDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
    });
    job.child = child;

    child.stdout?.on('data', chunk => {
      job.stdoutBuf += String(chunk);
      const lines = job.stdoutBuf.split(/\r?\n/);
      job.stdoutBuf = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('PROGRESS_JSON:')) continue;
        try {
          const p = JSON.parse(trimmed.slice('PROGRESS_JSON:'.length));
          if (p.step) job.step = String(p.step);
          if (typeof p.percent === 'number') job.percent = Math.max(0, Math.min(100, p.percent));
          if (p.message) job.message = String(p.message);
          job.updatedAt = Date.now();
        } catch {}
      }
    });

    child.stderr?.on('data', chunk => {
      job.stderrBuf = (job.stderrBuf + String(chunk)).slice(-8000);
    });

    child.on('error', err => {
      if (job.status !== 'running') return;
      job.status = 'error';
      job.error = `无法启动 Blender 角色引擎：${err.message}`;
      job.updatedAt = Date.now();
      job.child = null;
    });

    child.on('close', code => {
      job.child = null;
      job.updatedAt = Date.now();
      if (job.status === 'cancelled') return;

      if (code === 0) {
        try {
          const manifestPath = join(job.outDir, 'pipeline_manifest.json');
          if (existsSync(manifestPath)) {
            const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
            job.manifest = manifest;
            const list = [];
            for (const fName of ALLOWED_CHARACTER_ARTIFACTS) {
              const fp = join(job.outDir, fName);
              if (existsSync(fp)) {
                const st = statSync(fp);
                if (st.isFile()) list.push({ name: fName, bytes: st.size });
              }
            }
            job.files = list;
            job.status = 'done';
            job.step = 'done';
            job.percent = 100;
            job.message = `角色装配、绑骨与 UE5 IK 重定向包已生成（${manifest.boneCount || '?'} 骨）`;
            return;
          }
        } catch (err) {
          job.status = 'error';
          job.error = `读取角色流水线报告失败：${err.message}`;
          return;
        }
      }

      let parsedErr = '';
      for (const line of job.stderrBuf.split(/\r?\n/)) {
        if (line.trim().startsWith('ERROR_JSON:')) {
          try { parsedErr = JSON.parse(line.trim().slice('ERROR_JSON:'.length)).error || ''; } catch {}
        }
      }
      job.status = 'error';
      job.error = parsedErr || `角色全链路进程异常退出（退出码 ${code}）。`;
    });

    return sanitizeJobView(job);
  };

  const getJob = jobId => {
    if (!JOB_ID_RE.test(String(jobId || ''))) return null;
    const job = jobs.get(jobId);
    return job ? sanitizeJobView(job) : null;
  };

  const cancelJob = jobId => {
    if (!JOB_ID_RE.test(String(jobId || ''))) return null;
    const job = jobs.get(jobId);
    if (!job) return null;
    if (job.status === 'running') {
      job.status = 'cancelled';
      job.message = '用户已取消角色流水线任务。';
      job.updatedAt = Date.now();
      try { job.child?.kill('SIGTERM'); } catch {}
    }
    return sanitizeJobView(job);
  };

  const resolveJobFile = (jobId, rawFileName) => {
    if (!JOB_ID_RE.test(String(jobId || ''))) return { error: '任务编号无效。', status: 400 };
    const job = jobs.get(jobId);
    if (!job) return { error: '角色流水线任务不存在或已过期。', status: 404 };
    const fileName = String(rawFileName || '');
    if (!ALLOWED_CHARACTER_ARTIFACTS.has(fileName)) {
      return { error: '不允许下载该路径的文件。', status: 403 };
    }
    const base = resolve(job.outDir);
    const full = normalize(resolve(base, fileName));
    if (!full.startsWith(base + sep) || !existsSync(full)) {
      return { error: '产物文件尚未生成或不存在。', status: 404 };
    }
    return {
      path: full,
      fileName,
      mime: ARTIFACT_MIME[extname(fileName).toLowerCase()] || 'application/octet-stream',
    };
  };

  return {
    getStatus,
    allocateJobDirs,
    startJob,
    getJob,
    cancelJob,
    resolveJobFile,
  };
}
