/**
 * 映纹工坊内置 AI Skill 注册表与服务端检索模块。
 * 扫描仓库 skills 子目录下的 SKILL.md 与 references/*.md，向本地/局域接入的各类 LLM Agent
 *（Claude Code / OpenAI Codex / Google Antigravity / 浏览器 LLM）提供标准化只读发现与单页 Bundle 导出。
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_SKILLS_ROOT = resolve(HERE, '..', 'skills');

export const SKILL_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const REF_FILE_RE = /^[A-Za-z0-9._-]+\.md$/;

/**
 * 解析 SKILL.md 顶部的简化 YAML frontmatter（无第三方依赖，兼容折叠块 >- 与 |）。
 * @param {string} markdown
 */
export function parseSkillFrontmatter(markdown) {
  const src = String(markdown || '');
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!m) return { meta: {}, body: src };

  const lines = m[1].split(/\r?\n/);
  const meta = {};
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) {
      i++;
      continue;
    }
    const key = kv[1];
    let val = kv[2].trim();
    if (val === '>-' || val === '>' || val === '|-' || val === '|') {
      const folded = val.startsWith('>');
      const block = [];
      i++;
      while (i < lines.length && (/^\s+/.test(lines[i]) || lines[i].trim() === '')) {
        block.push(lines[i].replace(/^\s+/, ''));
        i++;
      }
      meta[key] = folded
        ? block.map(s => s.trim()).filter(Boolean).join(' ')
        : block.join('\n').trim();
      continue;
    }
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    meta[key] = val;
    i++;
  }
  const body = src.slice(m[0].length);
  return { meta, body };
}

/**
 * 从 Markdown 文档中提取首个一级标题（# 标题）。
 * @param {string} markdown
 * @param {string} fallback
 */
export function extractMarkdownTitle(markdown, fallback = '') {
  const m = String(markdown || '').match(/^\s*#\s+(.+?)\s*$/m);
  return m ? m[1].trim() : fallback;
}

/**
 * 创建映纹工坊 AI Skill 注册表实例。
 * @param {object} [opts]
 * @param {string} [opts.skillsRoot]
 */
export function createSkillRegistry({ skillsRoot = DEFAULT_SKILLS_ROOT } = {}) {
  const root = resolve(skillsRoot);

  const resolveSafeSkillDir = skillName => {
    if (!SKILL_NAME_RE.test(String(skillName || ''))) return null;
    const skillDir = normalize(resolve(root, skillName));
    if (skillDir !== root && !skillDir.startsWith(root + sep)) return null;
    const skillMdPath = join(skillDir, 'SKILL.md');
    if (!existsSync(skillMdPath)) return null;
    try {
      if (!statSync(skillMdPath).isFile()) return null;
    } catch {
      return null;
    }
    return { skillDir, skillMdPath };
  };

  const readReferencesMeta = skillName => {
    const safe = resolveSafeSkillDir(skillName);
    if (!safe) return [];
    const refsDir = join(safe.skillDir, 'references');
    if (!existsSync(refsDir)) return [];
    let files;
    try {
      files = readdirSync(refsDir).filter(f => REF_FILE_RE.test(f)).sort();
    } catch {
      return [];
    }
    const items = [];
    for (const file of files) {
      const fullPath = normalize(resolve(refsDir, file));
      if (!fullPath.startsWith(refsDir + sep)) continue;
      try {
        const st = statSync(fullPath);
        if (!st.isFile()) continue;
        const md = readFileSync(fullPath, 'utf8');
        items.push({
          file,
          title: extractMarkdownTitle(md, file.replace(/\.md$/i, '')),
          bytes: st.size,
          endpoint: `/api/skills/${encodeURIComponent(skillName)}/references/${encodeURIComponent(file)}`,
        });
      } catch {}
    }
    return items;
  };

  const buildSkillMeta = (skillName, safe, skillMarkdown) => {
    const { meta } = parseSkillFrontmatter(skillMarkdown);
    const syncScript = join(safe.skillDir, 'scripts', 'sync_skill_to_agents.mjs');
    const repoRoot = resolve(root, '..');
    const mcpScript = join(repoRoot, 'scripts', 'mcp-server.mjs');
    const registerMcp = join(repoRoot, 'scripts', 'register-mcp.mjs');
    return {
      name: meta.name || skillName,
      id: skillName,
      description: meta.description || '',
      dirPath: safe.skillDir,
      skillFile: safe.skillMdPath,
      syncScriptPath: existsSync(syncScript) ? syncScript : null,
      mcpScriptPath: existsSync(mcpScript) ? mcpScript : null,
      registerMcpPath: existsSync(registerMcp) ? registerMcp : null,
      endpoint: `/api/skills/${encodeURIComponent(skillName)}`,
      bundleEndpoint: `/api/skills/${encodeURIComponent(skillName)}?bundle=1`,
      jsonEndpoint: `/api/skills/${encodeURIComponent(skillName)}?format=json`,
      references: readReferencesMeta(skillName),
    };
  };

  /**
   * 扫描并返回全部已注册 Skill 清单。
   */
  const listSkills = () => {
    if (!existsSync(root)) return [];
    let entries = [];
    try {
      entries = readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory());
    } catch {
      return [];
    }
    const list = [];
    for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const safe = resolveSafeSkillDir(ent.name);
      if (!safe) continue;
      const skillMarkdown = readFileSync(safe.skillMdPath, 'utf8');
      list.push(buildSkillMeta(ent.name, safe, skillMarkdown));
    }
    return list;
  };

  /**
   * 读取单个 Skill 详情与完整 SKILL.md。
   * @param {string} skillName
   */
  const getSkill = skillName => {
    const safe = resolveSafeSkillDir(skillName);
    if (!safe) return null;
    const skillMarkdown = readFileSync(safe.skillMdPath, 'utf8');
    return {
      ...buildSkillMeta(skillName, safe, skillMarkdown),
      skillMarkdown,
    };
  };

  /**
   * 严格安全读取指定 Skill 下某篇参考手册。
   * @param {string} skillName
   * @param {string} fileName
   */
  const getSkillReference = (skillName, fileName) => {
    const safe = resolveSafeSkillDir(skillName);
    if (!safe) return null;
    if (!REF_FILE_RE.test(String(fileName || ''))) return null;
    const refsDir = normalize(resolve(safe.skillDir, 'references'));
    const fullPath = normalize(resolve(refsDir, fileName));
    if (!fullPath.startsWith(refsDir + sep) || !existsSync(fullPath)) return null;
    try {
      if (!statSync(fullPath).isFile()) return null;
      const markdown = readFileSync(fullPath, 'utf8');
      return {
        file: fileName,
        title: extractMarkdownTitle(markdown, fileName.replace(/\.md$/i, '')),
        path: fullPath,
        markdown,
      };
    } catch {
      return null;
    }
  };

  /**
   * 将 SKILL.md 与全量 references/*.md 拼装为单页完整 Bundle，便于网页/云端大模型一次性读取或下载。
   * @param {string} skillName
   * @param {object} [opts]
   * @param {string} [opts.baseUrl]
   */
  const getSkillBundle = (skillName, { baseUrl = '' } = {}) => {
    const skill = getSkill(skillName);
    if (!skill) return null;
    const headerLines = [
      `<!-- 映纹工坊 Agent Skill 单页完整包：${skill.id} -->`,
      baseUrl ? `<!-- 映纹工坊服务基地址：${baseUrl} -->` : '',
      `<!-- 本地 Skill 目录：${skill.dirPath} -->`,
      '',
    ].filter(Boolean);

    const sections = [headerLines.join('\n'), skill.skillMarkdown.trim()];
    for (const refMeta of skill.references) {
      const ref = getSkillReference(skillName, refMeta.file);
      if (!ref) continue;
      sections.push(`\n\n---\n\n<!-- MODULE: references/${ref.file} -->\n\n${ref.markdown.trim()}`);
    }
    return sections.join('\n') + '\n';
  };

  return {
    skillsRoot: root,
    listSkills,
    getSkill,
    getSkillReference,
    getSkillBundle,
  };
}
