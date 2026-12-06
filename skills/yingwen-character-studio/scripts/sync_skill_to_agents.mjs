#!/usr/bin/env node
/**
 * 将映纹工坊内置 Skill 同步注册到本机主流 Agent 平台目录：
 * - Claude Code (~/.claude/skills/<skill>)
 * - OpenAI Codex (~/.codex/skills/<skill>)
 * - Google Antigravity (~/.gemini/config/skills/<skill>)
 *
 * 默认使用符号链接以保持与映纹工坊仓库单一权威源实时同步；
 * 可传入 --dry-run 预览计划、--copy 执行物理复制、--force 替换同名软链或目录。
 */

import { existsSync, lstatSync, mkdirSync, readlinkSync, rmSync, symlinkSync, cpSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_SOURCE_DIR = resolve(HERE, '..');
export const DEFAULT_SKILL_NAME = 'yingwen-character-studio';

/**
 * 解析命令行参数。
 * @param {string[]} argv
 */
export function parseArgs(argv = []) {
  const args = {
    dryRun: argv.includes('--dry-run'),
    copy: argv.includes('--copy'),
    force: argv.includes('--force'),
    json: argv.includes('--json'),
    skillName: DEFAULT_SKILL_NAME,
    sourceDir: DEFAULT_SOURCE_DIR,
    homeDir: os.homedir(),
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--source' && argv[i + 1]) args.sourceDir = resolve(argv[++i]);
    if (argv[i] === '--name' && argv[i + 1]) args.skillName = String(argv[++i]);
    if (argv[i] === '--home' && argv[i + 1]) args.homeDir = resolve(argv[++i]);
  }
  return args;
}

/**
 * 返回三大主流 Agent 平台的标准 Skill 目标目录列表。
 * @param {object} opts
 * @param {string} opts.homeDir
 * @param {string} opts.skillName
 */
export function resolveAgentTargets({ homeDir = os.homedir(), skillName = DEFAULT_SKILL_NAME } = {}) {
  return [
    { agent: 'claude-code', label: 'Claude Code', root: join(homeDir, '.claude', 'skills'), dest: join(homeDir, '.claude', 'skills', skillName) },
    { agent: 'codex', label: 'OpenAI Codex', root: join(homeDir, '.codex', 'skills'), dest: join(homeDir, '.codex', 'skills', skillName) },
    { agent: 'antigravity', label: 'Google Antigravity', root: join(homeDir, '.gemini', 'config', 'skills'), dest: join(homeDir, '.gemini', 'config', 'skills', skillName) },
  ];
}

/**
 * 执行或预演多平台 Skill 同步。
 * @param {object} [opts]
 */
export function syncSkillToAgents(opts = {}) {
  const sourceDir = resolve(opts.sourceDir || DEFAULT_SOURCE_DIR);
  const skillMd = join(sourceDir, 'SKILL.md');
  if (!existsSync(skillMd)) {
    throw new Error(`源 Skill 缺少 SKILL.md：${skillMd}`);
  }

  const targets = resolveAgentTargets({
    homeDir: opts.homeDir || os.homedir(),
    skillName: opts.skillName || DEFAULT_SKILL_NAME,
  });

  const results = [];
  for (const t of targets) {
    const mode = opts.copy ? 'copy' : 'symlink';
    let exists = false;
    let isSymlink = false;
    let currentLink = null;
    try {
      const st = lstatSync(t.dest);
      exists = true;
      isSymlink = st.isSymbolicLink();
      if (isSymlink) currentLink = readlinkSync(t.dest);
    } catch {
      exists = false;
    }

    if (exists && !opts.copy && isSymlink && resolve(dirname(t.dest), currentLink) === sourceDir) {
      results.push({ ...t, mode, status: 'unchanged', action: '已指向同一权威源，跳过' });
      continue;
    }

    if (exists && !opts.force) {
      results.push({ ...t, mode, status: 'skipped-conflict', action: '目标已存在且未传 --force，已保护跳过' });
      continue;
    }

    if (opts.dryRun) {
      results.push({ ...t, mode, status: 'planned', action: exists ? `将替换 (${mode})` : `将安装 (${mode})` });
      continue;
    }

    mkdirSync(t.root, { recursive: true });
    if (exists) rmSync(t.dest, { recursive: true, force: true });
    if (opts.copy) {
      cpSync(sourceDir, t.dest, { recursive: true });
    } else {
      symlinkSync(sourceDir, t.dest, 'dir');
    }
    results.push({ ...t, mode, status: 'synced', action: exists ? `已更新 (${mode})` : `已注册 (${mode})` });
  }

  return { sourceDir, dryRun: !!opts.dryRun, results };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const args = parseArgs(process.argv.slice(2));
  const summary = syncSkillToAgents(args);
  if (args.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`权威源: ${summary.sourceDir}${summary.dryRun ? ' [DRY-RUN 预演]' : ''}`);
    for (const r of summary.results) {
      console.log(`- [${r.label}] ${r.status}: ${r.dest} (${r.action})`);
    }
  }
}
