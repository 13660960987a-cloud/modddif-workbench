/**
 * 映纹工坊 ↔ Houdini 20.5 MetaHuman 拓扑转换引擎本地桥接管理器。
 * 负责探测本机 Houdini/UE5 模板环境、异步调度无头 hython 任务、跟踪实时进度与白名单安全下载。
 */

import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, normalize, resolve, sep, extname } from 'node:path';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = fileURLToPath(new URL('./', import.meta.url));
const DEFAULT_ENGINE_CLI = join(SCRIPT_DIR, 'metahuman_engine', 'cli.py');
const DEFAULT_REPAIR_CLI = join(SCRIPT_DIR, 'metahuman_engine', 'repair_cli.py');
const DEFAULT_JOBS_ROOT = join(os.tmpdir(), 'yingwen-metahuman-jobs');

export const ALLOWED_ARTIFACT_FILES = new Set([
  'MetaHuman_Head_Workbench.glb',
  'MetaHuman_Head_Conform.obj',
  'MetaHuman_Head_Conform.fbx',
  'MetaHuman_TopoTransfer.hip',
  'BaseColor.png',
  'Normal_GL.png',
  'Normal_DX.png',
  'ORM.png',
  'Roughness.png',
  'Metallic.png',
  'manifest.json',
]);

const ARTIFACT_MIME = {
  '.glb': 'model/gltf-binary',
  '.obj': 'text/plain; charset=utf-8',
  '.fbx': 'application/octet-stream',
  '.hip': 'application/octet-stream',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

const JOB_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;

/**
 * 探测本机 Houdini hython 可执行文件与版本号。
 */
export function findHythonBinary() {
  const candidates = [];
  if (process.env.HOUDINI_HYTHON) candidates.push(process.env.HOUDINI_HYTHON);
  candidates.push('/Applications/Houdini/Current/Frameworks/Houdini.framework/Versions/Current/Resources/bin/hython');

  try {
    const houdiniDir = '/Applications/Houdini';
    if (existsSync(houdiniDir)) {
      const dirs = readdirSync(houdiniDir)
        .filter(d => /^Houdini\d+\.\d+/.test(d))
        .sort()
        .reverse();
      for (const d of dirs) {
        candidates.push(join(houdiniDir, d, 'Frameworks/Houdini.framework/Versions/Current/Resources/bin/hython'));
      }
    }
  } catch {}

  for (const p of candidates) {
    if (p && existsSync(p)) {
      let version = '20.5';
      try {
        const m = p.match(/Houdini(\d+\.\d+\.\d+)/);
        if (m) version = m[1];
        else {
          const linkTarget = execFileSync('readlink', ['-f', p], { encoding: 'utf8', timeout: 2000 }).trim();
          const vm = linkTarget.match(/Houdini(\d+\.\d+\.\d+)/);
          if (vm) version = vm[1];
        }
      } catch {}
      return { path: p, version };
    }
  }
  return null;
}

/**
 * 探测本机 UE5 MetaHuman Animator 官方标准 `mean.obj` 拓扑模板。
 */
export function findMetaHumanTemplate() {
  const candidates = [];
  if (process.env.METAHUMAN_TEMPLATE_OBJ) candidates.push(process.env.METAHUMAN_TEMPLATE_OBJ);
  candidates.push('/Applications/UE5/UE_5.9/Engine/Plugins/MetaHuman/MetaHumanAnimator/Content/MeshFitting/Template/mean.obj');

  for (const root of ['/Applications/UE5', '/Users/Shared/Epic Games']) {
    try {
      if (!existsSync(root)) continue;
      const dirs = readdirSync(root).filter(d => /^UE_5\./.test(d)).sort().reverse();
      for (const d of dirs) {
        candidates.push(join(root, d, 'Engine/Plugins/MetaHuman/MetaHumanAnimator/Content/MeshFitting/Template/mean.obj'));
      }
    } catch {}
  }

  for (const p of candidates) {
    if (p && existsSync(p)) return p;
  }
  return null;
}

/**
 * 综合检查 Houdini 与官方模板就绪状态。
 */
export function detectHoudiniEnvironment({ hythonPath = null, templatePath = null } = {}) {
  const hythonInfo = hythonPath
    ? (existsSync(hythonPath) ? { path: hythonPath, version: '20.5' } : null)
    : findHythonBinary();
  const tpl = templatePath
    ? (existsSync(templatePath) ? templatePath : null)
    : findMetaHumanTemplate();

  const hythonReady = Boolean(hythonInfo);
  const templateReady = Boolean(tpl);
  const ready = hythonReady && templateReady;

  let reason = '';
  if (!hythonReady) reason = '未检测到本机 SideFX Houdini 20.5（hython）。';
  else if (!templateReady) reason = '未检测到 UE5 MetaHuman 官方模板 mean.obj（可设置环境变量 METAHUMAN_TEMPLATE_OBJ）。';

  return {
    ready,
    hythonReady,
    houdiniVersion: hythonInfo?.version || null,
    hythonPath: hythonInfo?.path || null,
    templateReady,
    templatePath: tpl,
    reason,
  };
}

function clampNumber(val, min, max, fallback) {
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
    originalName: job.originalName,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    error: job.error || null,
    manifest: job.manifest || null,
    files: job.files || [],
  };
}

/**
 * 创建并管理 MetaHuman 异步转换任务池。
 */
export function createMetaHumanManager({
  jobsRoot = DEFAULT_JOBS_ROOT,
  cliPath = DEFAULT_ENGINE_CLI,
  repairCliPath = DEFAULT_REPAIR_CLI,
  hythonPath = null,
  templatePath = null,
  spawnImpl = spawn,
} = {}) {
  mkdirSync(jobsRoot, { recursive: true });
  const jobs = new Map();

  const getStatus = () => detectHoudiniEnvironment({ hythonPath, templatePath });

  const allocateJobDirs = () => {
    const jobId = `mh-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
    const jobDir = join(jobsRoot, jobId);
    const outDir = join(jobDir, 'out');
    mkdirSync(outDir, { recursive: true });
    return { jobId, jobDir, outDir };
  };

  const startJob = ({ jobId: presetJobId, jobDir: presetJobDir, outDir: presetOutDir, inputPath, originalName, options = {} }) => {
    const env = getStatus();
    if (!env.ready) {
      const err = new Error(env.reason || 'Houdini MetaHuman 转换环境未就绪。');
      err.status = 503;
      throw err;
    }

    for (const j of jobs.values()) {
      if (j.status === 'running') {
        const err = new Error('当前已有 MetaHuman 拓扑转换任务正在运行，请等待完成或先取消。');
        err.status = 409;
        throw err;
      }
    }

    const allocated = (presetJobId && presetJobDir && presetOutDir)
      ? { jobId: presetJobId, jobDir: presetJobDir, outDir: presetOutDir }
      : allocateJobDirs();

    const resolution = [1024, 2048, 4096].includes(Number(options.resolution)) ? Number(options.resolution) : 2048;
    const separateEyesProtect = options.separateEyesProtect !== false;
    const smoothBrows = clampNumber(options.smoothBrows, 0, 1, 0.35);
    const snapStrength = clampNumber(options.snapStrength, 0, 1, 0.92);
    const iterations = Math.round(clampNumber(options.iterations, 8, 28, 16));
    const saveHip = options.saveHip !== false;
    const hasYaw = options.yawDeg != null && options.yawDeg !== '' && Number.isFinite(Number(options.yawDeg));

    const cliArgs = [
      cliPath,
      '--input', inputPath,
      '--out-dir', allocated.outDir,
      '--template', env.templatePath,
      '--resolution', String(resolution),
      '--separate-eyes-protect', separateEyesProtect ? '1' : '0',
      '--smooth-brows', String(smoothBrows),
      '--snap-strength', String(snapStrength),
      '--iterations', String(iterations),
      '--save-hip', saveHip ? '1' : '0',
    ];
    if (hasYaw) {
      cliArgs.push('--yaw-deg', String(Number(options.yawDeg)));
    }
    if (options.repair && typeof options.repair === 'object') {
      cliArgs.push('--repair-json', JSON.stringify(options.repair));
    }

    const job = {
      jobId: allocated.jobId,
      jobDir: allocated.jobDir,
      outDir: allocated.outDir,
      originalName: String(originalName || 'head.glb'),
      status: 'running',
      step: 'init',
      percent: 2,
      message: '已提交至 Houdini 20.5 拓扑引擎…',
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

    const child = spawnImpl(env.hythonPath, cliArgs, {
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
      job.error = `无法启动 Houdini 进程：${err.message}`;
      job.updatedAt = Date.now();
      job.child = null;
    });

    child.on('close', code => {
      job.child = null;
      job.updatedAt = Date.now();
      if (job.status === 'cancelled') return;

      if (code === 0) {
        try {
          const manifestPath = join(job.outDir, 'manifest.json');
          if (existsSync(manifestPath)) {
            const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
            job.manifest = manifest;
            const list = [];
            for (const fName of ALLOWED_ARTIFACT_FILES) {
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
            job.message = `转换完成（用时 ${manifest.elapsedSec ?? '?'}s）`;
            return;
          }
        } catch (err) {
          job.status = 'error';
          job.error = `读取转换报告失败：${err.message}`;
          return;
        }
      }

      // 尝试从 stderr 提取结构化 ERROR_JSON
      let parsedErr = '';
      for (const line of job.stderrBuf.split(/\r?\n/)) {
        if (line.trim().startsWith('ERROR_JSON:')) {
          try {
            const eObj = JSON.parse(line.trim().slice('ERROR_JSON:'.length));
            parsedErr = eObj.error || '';
          } catch {}
        }
      }
      job.status = 'error';
      job.error = parsedErr || `Houdini 转换进程异常退出（退出码 ${code}）。`;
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
      job.message = '用户已取消转换。';
      job.updatedAt = Date.now();
      try { job.child?.kill('SIGTERM'); } catch {}
    }
    return sanitizeJobView(job);
  };

  const resolveJobFile = (jobId, rawFileName) => {
    if (!JOB_ID_RE.test(String(jobId || ''))) return { error: '任务编号无效。', status: 400 };
    const job = jobs.get(jobId);
    if (!job) return { error: '转换任务不存在或已过期。', status: 404 };
    const fileName = String(rawFileName || '');
    if (!ALLOWED_ARTIFACT_FILES.has(fileName)) {
      return { error: '不允许访问该文件路径。', status: 403 };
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

  const repairJob = async (jobId, repairOptions = {}) => {
    if (!JOB_ID_RE.test(String(jobId || ''))) {
      const err = new Error('任务编号无效。');
      err.status = 400;
      throw err;
    }
    const job = jobs.get(jobId);
    if (!job) {
      const err = new Error('转换任务不存在或已过期。');
      err.status = 404;
      throw err;
    }
    if (job.status === 'running') {
      const err = new Error('请等待拓扑转换完成后再执行贴图修复。');
      err.status = 409;
      throw err;
    }
    if (job.status !== 'done') {
      const err = new Error('当前任务未成功完成，无法执行贴图修复。');
      err.status = 400;
      throw err;
    }
    if (job._repairing) {
      const err = new Error('当前任务正在执行贴图修复，请稍候。');
      err.status = 409;
      throw err;
    }
    const env = getStatus();
    if (!env.ready) {
      const err = new Error(env.reason || 'Houdini 贴图修复环境未就绪。');
      err.status = 503;
      throw err;
    }

    job._repairing = true;
    try {
      const cleanOpts = {
        enabled: repairOptions.enabled !== false,
        fixNeckSeam: repairOptions.fixNeckSeam !== false,
        cleanEyeMargin: repairOptions.cleanEyeMargin !== false,
        browMode: ['keep', 'symmetry', 'remove'].includes(repairOptions.browMode) ? repairOptions.browMode : 'symmetry',
        browSymDirection: ['auto', 'l2r', 'r2l'].includes(repairOptions.browSymDirection) ? repairOptions.browSymDirection : 'auto',
        cleanMouthSeam: repairOptions.cleanMouthSeam !== false,
        harmonizeBackSeam: repairOptions.harmonizeBackSeam !== false,
        evenSkinTone: clampNumber(repairOptions.evenSkinTone, 0, 1, 0.25),
      };

      const args = [
        repairCliPath,
        '--job-dir', job.outDir,
        '--options-json', JSON.stringify(cleanOpts),
      ];

      await new Promise((resolve, reject) => {
        let stderr = '';
        const child = spawnImpl(env.hythonPath, args, {
          cwd: job.jobDir,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, PYTHONUNBUFFERED: '1' },
        });
        const timer = setTimeout(() => {
          try { child.kill('SIGTERM'); } catch {}
          const err = new Error('贴图修复执行超时。');
          err.status = 504;
          reject(err);
        }, 90000);
        timer.unref?.();

        child.stderr?.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-4000); });
        child.on('error', err => { clearTimeout(timer); reject(err); });
        child.on('close', code => {
          clearTimeout(timer);
          if (code === 0) return resolve();
          let msg = `贴图修复进程异常退出（退出码 ${code}）。`;
          for (const line of stderr.split(/\r?\n/)) {
            if (line.trim().startsWith('ERROR_JSON:')) {
              try { msg = JSON.parse(line.trim().slice('ERROR_JSON:'.length)).error || msg; } catch {}
            }
          }
          const err = new Error(msg);
          err.status = 500;
          reject(err);
        });
      });

      const manifestPath = join(job.outDir, 'manifest.json');
      if (existsSync(manifestPath)) {
        job.manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      }
      const list = [];
      for (const fName of ALLOWED_ARTIFACT_FILES) {
        const fp = join(job.outDir, fName);
        if (existsSync(fp)) {
          const st = statSync(fp);
          if (st.isFile()) list.push({ name: fName, bytes: st.size });
        }
      }
      job.files = list;
      job.updatedAt = Date.now();
      return sanitizeJobView(job);
    } finally {
      job._repairing = false;
    }
  };

  return {
    getStatus,
    allocateJobDirs,
    startJob,
    getJob,
    cancelJob,
    repairJob,
    resolveJobFile,
  };
}
