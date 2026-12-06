#!/usr/bin/env node
/**
 * 将映纹工坊内置 MCP Server（yingwen-workbench）安全、幂等地注册到本机主流 AI 平台：
 * 1. Claude Code: <home>/.claude.json -> mcpServers[name] = { type: 'stdio', command, args }
 * 2. OpenAI Codex: <home>/.codex/config.toml -> [mcp_servers.<name>]
 * 3. Google Antigravity: <home>/.gemini/config/mcp_config.json -> mcpServers[name] = { command, args }
 *
 * 严格保留现有配置文件中的所有其他 MCP 服务、项目记录与私有字段，写盘前校验 JSON 与 TOML 合法性。
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_SERVER_NAME = 'yingwen-workbench';
export const DEFAULT_SERVER_SCRIPT = resolve(HERE, 'mcp-server.mjs');

/**
 * 解析命令行参数。
 * @param {string[]} argv
 */
export function parseArgs(argv = []) {
  const args = {
    dryRun: argv.includes('--dry-run'),
    json: argv.includes('--json'),
    homeDir: os.homedir(),
    serverName: DEFAULT_SERVER_NAME,
    nodeBin: process.execPath,
    serverScript: DEFAULT_SERVER_SCRIPT,
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--home' && argv[i + 1]) args.homeDir = resolve(argv[++i]);
    if (argv[i] === '--server-name' && argv[i + 1]) args.serverName = String(argv[++i]).trim();
    if (argv[i] === '--node-bin' && argv[i + 1]) args.nodeBin = resolve(argv[++i]);
    if (argv[i] === '--server-script' && argv[i + 1]) args.serverScript = resolve(argv[++i]);
  }
  return args;
}

function tomlQuote(str) {
  return JSON.stringify(String(str));
}

function validateTomlWithPython(tomlText) {
  try {
    execFileSync(
      'python3',
      ['-c', 'import sys, tomllib; tomllib.loads(sys.stdin.read())'],
      { input: tomlText, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
    );
  } catch (err) {
    if (err?.code === 'ENOENT') return;
    const msg = err?.stderr ? String(err.stderr).trim() : err?.message;
    throw new Error(`TOML 语法校验未通过，已拒绝写入 config.toml：${msg}`);
  }
}

function mergeJsonMcpServer({ configPath, entry, serverName, dryRun }) {
  let doc = {};
  if (existsSync(configPath)) {
    const raw = readFileSync(configPath, 'utf8');
    try {
      doc = JSON.parse(raw);
    } catch (err) {
      throw new Error(`配置文件 JSON 解析失败 (${configPath})：${err.message}`);
    }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
      throw new Error(`配置文件根结构不是 JSON 对象：${configPath}`);
    }
  }

  if (doc.mcpServers != null && (typeof doc.mcpServers !== 'object' || Array.isArray(doc.mcpServers))) {
    throw new Error(`配置文件 mcpServers 字段类型异常：${configPath}`);
  }

  const prev = doc.mcpServers?.[serverName];
  if (prev && JSON.stringify(prev) === JSON.stringify(entry)) {
    return { status: 'unchanged', path: configPath };
  }

  const next = {
    ...doc,
    mcpServers: {
      ...(doc.mcpServers || {}),
      [serverName]: entry,
    },
  };
  const serialized = JSON.stringify(next, null, 2) + '\n';
  JSON.parse(serialized);

  if (dryRun) {
    return { status: 'planned', path: configPath };
  }

  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, serialized, 'utf8');
  return { status: 'synced', path: configPath };
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function mergeCodexTomlMcp({ configPath, serverName, nodeBin, serverScript, dryRun }) {
  const existing = existsSync(configPath) ? readFileSync(configPath, 'utf8') : '';
  if (existing.trim()) {
    validateTomlWithPython(existing);
  }

  const headerLine = `[mcp_servers.${/^[A-Za-z0-9_-]+$/.test(serverName) ? serverName : tomlQuote(serverName)}]`;
  const cmdLine = `command = ${tomlQuote(nodeBin)}`;
  const argsLine = `args = [${tomlQuote(serverScript)}]`;
  const blockText = `${headerLine}\n${cmdLine}\n${argsLine}\n`;

  const lines = existing ? existing.split(/\r?\n/) : [];
  const secRe = new RegExp(`^\\[mcp_servers\\.(?:${escapeRegExp(serverName)}|"${escapeRegExp(serverName)}")\\]\\s*(?:#.*)?$`);

  let secStart = -1;
  let secEnd = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (secStart === -1) {
      if (secRe.test(trimmed)) secStart = i;
    } else if (/^\[[^\]]+\]/.test(trimmed)) {
      secEnd = i;
      break;
    }
  }

  let updated;
  if (secStart !== -1) {
    const secSlice = lines.slice(secStart + 1, secEnd);
    let hasCmd = false;
    let hasArgs = false;
    const nextSlice = secSlice.map(line => {
      if (/^\s*command\s*=/.test(line)) {
        hasCmd = true;
        return cmdLine;
      }
      if (/^\s*args\s*=/.test(line)) {
        hasArgs = true;
        return argsLine;
      }
      return line;
    });
    if (!hasCmd) nextSlice.unshift(cmdLine);
    if (!hasArgs) nextSlice.splice(1, 0, argsLine);

    const newLines = [
      ...lines.slice(0, secStart),
      lines[secStart],
      ...nextSlice,
      ...lines.slice(secEnd),
    ];
    updated = newLines.join('\n').replace(/\n*$/, '\n');
  } else {
    const base = existing.trimEnd();
    updated = base ? `${base}\n\n${blockText}` : blockText;
  }

  validateTomlWithPython(updated);
  if (existing === updated) {
    return { status: 'unchanged', path: configPath };
  }
  if (dryRun) {
    return { status: 'planned', path: configPath };
  }
  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, updated, 'utf8');
  return { status: 'synced', path: configPath };
}

/**
 * 将映纹工坊 MCP Server 安全注册至 Claude Code、OpenAI Codex 与 Google Antigravity。
 * @param {object} [opts]
 */
export function registerMcpToAgents(opts = {}) {
  const homeDir = resolve(opts.homeDir || os.homedir());
  const serverName = String(opts.serverName || DEFAULT_SERVER_NAME).trim();
  const nodeBin = resolve(opts.nodeBin || process.execPath);
  const serverScript = resolve(opts.serverScript || DEFAULT_SERVER_SCRIPT);
  const dryRun = !!opts.dryRun;

  if (!/^[A-Za-z0-9_-]{2,64}$/.test(serverName)) {
    throw new Error(`MCP 服务名称格式无效：${serverName}`);
  }
  if (!existsSync(serverScript)) {
    throw new Error(`找不到 MCP Server 入口脚本：${serverScript}`);
  }

  const results = [];

  const claudeRes = mergeJsonMcpServer({
    configPath: join(homeDir, '.claude.json'),
    entry: { type: 'stdio', command: nodeBin, args: [serverScript] },
    serverName,
    dryRun,
  });
  results.push({ agent: 'claude-code', label: 'Claude Code', ...claudeRes });

  const codexRes = mergeCodexTomlMcp({
    configPath: join(homeDir, '.codex', 'config.toml'),
    serverName,
    nodeBin,
    serverScript,
    dryRun,
  });
  results.push({ agent: 'codex', label: 'OpenAI Codex', ...codexRes });

  const agyRes = mergeJsonMcpServer({
    configPath: join(homeDir, '.gemini', 'config', 'mcp_config.json'),
    entry: { command: nodeBin, args: [serverScript] },
    serverName,
    dryRun,
  });
  results.push({ agent: 'antigravity', label: 'Google Antigravity', ...agyRes });

  return { serverName, nodeBin, serverScript, dryRun, results };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const args = parseArgs(process.argv.slice(2));
  const summary = registerMcpToAgents(args);
  if (args.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`MCP Server [${summary.serverName}]: ${summary.serverScript}${summary.dryRun ? ' [DRY-RUN]' : ''}`);
    for (const r of summary.results) {
      console.log(`- [${r.label}] ${r.status}: ${r.path}`);
    }
  }
}
