/**
 * 映纹工坊 · 跨平台 AI Skill 接入弹窗（Claude Code / Codex / Antigravity / 云端网页 LLM）。
 * 读取服务端 GET /api/skills 注册表，提供一键复制接入指令、多端同步命令、单页 Bundle 下载与分册查阅。
 */

import { t } from './i18n.js';
import { copyTextToClipboard } from './web-relay.js';

/**
 * 挂载 AI Skill 接入弹窗交互逻辑。
 * @param {object} deps
 * @param {Function} deps.toast 浮窗提示
 * @param {Function} deps.download 文件下载助手
 */
export function mountSkillPanel({ toast, download }) {
  const $ = s => document.querySelector(s);
  const modal = $('#skillModal');
  if (!modal) return { refreshSkills: async () => null };

  let activeSkill = null;
  let activeRefMarkdown = '';

  const setStatus = (ok, text) => {
    const bar = $('#skillEnvBar');
    if (!bar) return;
    bar.textContent = text;
    bar.classList.toggle('ready', !!ok);
    bar.classList.toggle('error', !ok);
  };

  const buildAgentInstructionPrompt = skill => {
    const origin = window.location.origin;
    const skillId = skill?.id || 'yingwen-character-studio';
    const localDir = skill?.dirPath || '<repo>/skills/yingwen-character-studio';
    return [
      `请优先调用已接入的 \`yingwen-workbench\` MCP 工具（如 \`yingwen_read_skill\`、\`yingwen_status\`、\`yingwen_metahuman_convert\`、\`yingwen_character_pipeline\`）直接读取 Skill 与驱动本地管线，无需手动经网页上传。`,
      `若当前会话未启用 MCP，请先加载 Skill \`$${skillId}\`（本地权威目录：${localDir}；或读取 ${origin}/api/skills/${skillId} 与 ${origin}/api/skills/${skillId}?bundle=1）。`,
      `如涉及 3D 视口多视角投射或 UV 点岛操作，可先调用 \`yingwen_ensure_workbench\`（当前网页地址：${origin}），再通过浏览器在同源页调用 \`window.__workbenchAuto\` 并遵循视觉闭环验收。`,
    ].join('\n');
  };

  const renderReferences = skill => {
    const box = $('#skillRefList');
    if (!box) return;
    box.innerHTML = '';
    const refs = Array.isArray(skill?.references) ? skill.references : [];
    for (const ref of refs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'secondary-button skill-ref-item';
      btn.setAttribute('data-no-i18n', '1');
      const kb = Math.max(1, Math.round((Number(ref.bytes) || 0) / 1024));
      btn.innerHTML = `<span class="skill-ref-title">${escapeHtml(ref.title || ref.file)}</span><small class="skill-ref-meta">${escapeHtml(ref.file)} · ${kb} KB</small>`;
      btn.addEventListener('click', () => loadReferenceDetail(skill.id, ref));
      box.appendChild(btn);
    }
  };

  const loadReferenceDetail = async (skillId, ref) => {
    const pre = $('#skillPreviewBox');
    const wrap = $('#skillPreviewWrap');
    const titleEl = $('#skillPreviewTitle');
    if (!pre || !wrap) return;
    try {
      const res = await fetch(ref.endpoint);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const md = await res.text();
      activeRefMarkdown = md;
      if (titleEl) {
        titleEl.setAttribute('data-no-i18n', '1');
        titleEl.textContent = `${ref.file} · ${ref.title || ''}`;
      }
      pre.textContent = md;
      wrap.hidden = false;
    } catch (err) {
      toast(`${t('读取参考手册失败：')}${err.message}`, true);
    }
  };

  const refreshSkills = async () => {
    try {
      const res = await fetch('/api/skills');
      const data = await res.json();
      const first = Array.isArray(data.skills) ? data.skills[0] : null;
      if (!first) {
        setStatus(false, t('未发现已注册的内置 AI Skill。'));
        return null;
      }
      activeSkill = first;
      const refCount = first.references?.length || 0;
      setStatus(true, `${first.id} · ${refCount} ${t('份实战参考手册已就绪')}`);
      const pathEl = $('#skillLocalPath');
      if (pathEl) {
        pathEl.setAttribute('data-no-i18n', '1');
        pathEl.textContent = first.dirPath || '';
      }
      const apiEl = $('#skillEndpointUrl');
      if (apiEl) {
        apiEl.setAttribute('data-no-i18n', '1');
        apiEl.textContent = `${window.location.origin}${first.endpoint}`;
      }
      renderReferences(first);
      return first;
    } catch {
      setStatus(false, t('无法连接映纹工坊 Skill 服务，请确认后台服务正在运行。'));
      return null;
    }
  };

  $('#aiSkillBtn')?.addEventListener('click', () => {
    refreshSkills();
    modal.classList.add('open');
  });
  $('#closeSkillModal')?.addEventListener('click', () => modal.classList.remove('open'));

  $('#skillCopyPromptBtn')?.addEventListener('click', async () => {
    const promptText = buildAgentInstructionPrompt(activeSkill);
    const ok = await copyTextToClipboard(promptText);
    toast(ok ? '已复制 AI 接入指令，可直接发送给 Claude / Codex / Antigravity。' : '复制失败，请手动复制页面地址。', !ok);
  });

  $('#skillCopySyncBtn')?.addEventListener('click', async () => {
    const scriptPath = activeSkill?.syncScriptPath || 'skills/yingwen-character-studio/scripts/sync_skill_to_agents.mjs';
    const mcpRegPath = activeSkill?.registerMcpPath || 'scripts/register-mcp.mjs';
    const cmd = `node "${scriptPath}" && node "${mcpRegPath}"`;
    const ok = await copyTextToClipboard(cmd);
    toast(ok ? '已复制三端同步命令，在终端运行即可注册到 Claude / Codex / Antigravity。' : '复制失败。', !ok);
  });

  $('#skillDownloadBundleBtn')?.addEventListener('click', () => {
    const skillId = activeSkill?.id || 'yingwen-character-studio';
    const url = `/api/skills/${encodeURIComponent(skillId)}?bundle=1&download=1`;
    if (typeof download === 'function') {
      download(url, `${skillId}-bundle.md`);
    } else {
      window.open(url, '_blank', 'noopener');
    }
    toast('已触发完整单页 Skill (.md) 下载，可直接投喂给网页端大模型。');
  });

  $('#skillCopyPreviewBtn')?.addEventListener('click', async () => {
    if (!activeRefMarkdown) return;
    const ok = await copyTextToClipboard(activeRefMarkdown);
    toast(ok ? '已复制当前分册 Markdown 内容。' : '复制失败。', !ok);
  });

  return { refreshSkills };
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
