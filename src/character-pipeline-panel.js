/**
 * 映纹工坊 v2.0 —— 角色全链路（贴图精修 · MetaHuman · 组装绑骨 · UE5 IK 重定向）向导面板。
 */

import { t } from './i18n.js';

/**
 * 挂载角色全链路工坊弹窗交互事件。
 * @param {object} deps
 * @param {Function} deps.getMainModelSource 读取工作台当前模型 Blob
 * @param {Function} deps.getMetaHumanJobId 获取最近完成的 MetaHuman 转换任务编号
 * @param {Function} deps.toast 浮窗提示
 * @param {Function} deps.download 下载助手
 */
export function mountCharacterPipelinePanel({ getMainModelSource, getMetaHumanJobId, toast, download }) {
  const $ = s => document.querySelector(s);
  const modal = $('#charPipeModal');
  if (!modal) return { refreshStatus: () => {} };

  let headFile = null;
  let bodyFile = null;
  let hairFile = null;
  let activeJobId = null;
  let completedJobId = null;
  let pollTimer = null;
  let envReady = false;

  const setEnvBar = (ok, text) => {
    const bar = $('#charEnvBar');
    if (!bar) return;
    bar.textContent = text;
    bar.classList.toggle('ready', !!ok);
    bar.classList.toggle('error', !ok);
  };

  const syncPartLabels = () => {
    const main = getMainModelSource?.();
    const headEl = $('#charHeadSourceName');
    const bodyEl = $('#charBodySourceName');
    const hairEl = $('#charHairSourceName');
    if (headEl) {
      if (headFile) {
        headEl.setAttribute('data-no-i18n', '1');
        headEl.textContent = headFile.name;
      } else if (main?.sourceBlob && $('#charUseMainAsHead')?.checked) {
        headEl.setAttribute('data-no-i18n', '1');
        headEl.textContent = `${main.fileName} (${t('使用工作台当前模型')})`;
      } else {
        headEl.removeAttribute('data-no-i18n');
        headEl.textContent = t('未选择头模（可勾选上方使用当前工作台模型或点击选择）');
      }
    }
    if (bodyEl) {
      if (bodyFile) {
        bodyEl.setAttribute('data-no-i18n', '1');
        bodyEl.textContent = bodyFile.name;
      } else {
        bodyEl.removeAttribute('data-no-i18n');
        bodyEl.textContent = t('未选择身体模型（支持 GLB / OBJ / FBX）');
      }
    }
    if (hairEl) {
      if (hairFile) {
        hairEl.setAttribute('data-no-i18n', '1');
        hairEl.textContent = hairFile.name;
      } else {
        hairEl.removeAttribute('data-no-i18n');
        hairEl.textContent = t('可选：头发模型（不加骨骼 · 写入 UVWind WPO 微飘）');
      }
    }
  };

  const refreshEnvStatus = async () => {
    try {
      const res = await fetch('/api/character/status');
      const data = await res.json();
      envReady = !!data.ready;
      if (data.ready) {
        const parts = [`Blender ${data.blenderVersion || ''} ${t('已就绪')}`];
        parts.push(data.houdiniReady ? `Houdini ${data.houdiniVersion || ''} ${t('已就绪')}` : t('Houdini 未配置'));
        parts.push(data.ue5Ready ? `UE ${data.ue5Version || ''} ${t('已就绪')}` : t('UE5 未配置'));
        setEnvBar(true, parts.join(' · '));
      } else {
        setEnvBar(false, t(data.reason || 'Blender 角色全链路环境未就绪。'));
      }
      if (!activeJobId && $('#charStartBtn')) $('#charStartBtn').disabled = !envReady;
    } catch {
      envReady = false;
      setEnvBar(false, t('无法连接本地角色流水线服务，请确认后台服务正在运行。'));
      if (!activeJobId && $('#charStartBtn')) $('#charStartBtn').disabled = true;
    }
  };

  const stopPolling = () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const applyJobState = job => {
    if (!job) return;
    if ($('#charProgressBox')) $('#charProgressBox').hidden = false;
    if ($('#charProgressMsg')) {
      $('#charProgressMsg').setAttribute('data-no-i18n', '1');
      $('#charProgressMsg').textContent = job.message || '';
    }
    if ($('#charProgressPct')) $('#charProgressPct').textContent = `${Math.round(job.percent || 0)}%`;
    if ($('#charProgressFill')) $('#charProgressFill').style.width = `${Math.round(job.percent || 0)}%`;

    if (job.status === 'done') {
      stopPolling();
      activeJobId = null;
      completedJobId = job.jobId;
      if ($('#charCancelBtn')) $('#charCancelBtn').hidden = true;
      if ($('#charStartBtn')) {
        $('#charStartBtn').disabled = !envReady;
        $('#charStartBtn').textContent = t('重新执行角色全链路');
      }
      if ($('#charResultBox')) $('#charResultBox').hidden = false;
      const m = job.manifest || {};
      if ($('#charResultMeta')) {
        $('#charResultMeta').setAttribute('data-no-i18n', '1');
        $('#charResultMeta').textContent = `${m.characterName || 'Hero'} · ${m.targetHeightCm || 180} cm · ${m.boneCount || 0} ${t('根骨骼')} (${m.skeletonConvention || 'UE5_Manny_IK_Ready'}) · ${t('耗时')} ${m.elapsedSec ?? '?'}s`;
      }
      const hasFile = name => Array.isArray(job.files) && job.files.some(f => f.name === name);
      if ($('#charDlFbx')) $('#charDlFbx').disabled = !hasFile('SK_Character_UE5.fbx');
      if ($('#charDlBlend')) $('#charDlBlend').disabled = !hasFile('Character_Rigged.blend');
      if ($('#charDlUePy')) $('#charDlUePy').disabled = !hasFile('ue5_setup_ik_retarget.py');
      toast('角色装配、绑骨与 UE5 IK 重定向导出完成！');
    } else if (job.status === 'error' || job.status === 'cancelled') {
      stopPolling();
      activeJobId = null;
      if ($('#charCancelBtn')) $('#charCancelBtn').hidden = true;
      if ($('#charStartBtn')) $('#charStartBtn').disabled = !envReady;
      toast(job.error || job.message || '角色流水线执行中断。', job.status === 'error');
    }
  };

  const pollJob = async jobId => {
    try {
      const res = await fetch(`/api/character/jobs/${encodeURIComponent(jobId)}`);
      if (!res.ok) return;
      const data = await res.json();
      if (data.job) applyJobState(data.job);
    } catch {}
  };

  $('#charPipeEntryBtn')?.addEventListener('click', () => {
    syncPartLabels();
    refreshEnvStatus();
    modal.classList.add('open');
  });
  $('#closeCharPipeModal')?.addEventListener('click', () => modal.classList.remove('open'));
  $('#charUseMainAsHead')?.addEventListener('change', syncPartLabels);
  $('#charHeadPickBtn')?.addEventListener('click', () => $('#charHeadInput')?.click());
  $('#charBodyPickBtn')?.addEventListener('click', () => $('#charBodyInput')?.click());
  $('#charHairPickBtn')?.addEventListener('click', () => $('#charHairInput')?.click());
  $('#charHeadInput')?.addEventListener('change', e => { headFile = e.target.files?.[0] || null; e.target.value = ''; syncPartLabels(); });
  $('#charBodyInput')?.addEventListener('change', e => { bodyFile = e.target.files?.[0] || null; e.target.value = ''; syncPartLabels(); });
  $('#charHairInput')?.addEventListener('change', e => { hairFile = e.target.files?.[0] || null; e.target.value = ''; syncPartLabels(); });

  $('#charStartBtn')?.addEventListener('click', async () => {
    if (!envReady) return toast('Blender 角色绑定环境未就绪。', true);
    const main = getMainModelSource?.();
    const resolvedHead = headFile || ($('#charUseMainAsHead')?.checked && main?.sourceBlob ? new File([main.sourceBlob], main.fileName || 'head.glb') : null);
    if (!resolvedHead && !bodyFile) {
      return toast('请至少选择身体模型或提供当前工作台头模。', true);
    }

    const form = new FormData();
    if (resolvedHead) form.append('head', resolvedHead);
    if (bodyFile) form.append('body', bodyFile);
    if (hairFile) form.append('hair', hairFile);
    form.append('options', JSON.stringify({
      characterName: ($('#charNameInput')?.value || '').trim() || 'Hero_Character',
      targetHeightCm: Number($('#charHeightInput')?.value) || 180,
      antiGhostRefine: !!$('#charAntiGhostOpt')?.checked,
      buildSkirtBones: !!$('#charSkirtBonesOpt')?.checked,
      buildPropBones: !!$('#charPropBonesOpt')?.checked,
      encodeHairWpo: !!$('#charHairWpoOpt')?.checked,
      ue5IkMode: true,
      metaHumanJobId: getMetaHumanJobId?.() || null,
    }));

    try {
      $('#charStartBtn').disabled = true;
      if ($('#charResultBox')) $('#charResultBox').hidden = true;
      const res = await fetch('/api/character/jobs', { method: 'POST', body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '启动角色全链路流水线失败。');
      activeJobId = data.job.jobId;
      if ($('#charCancelBtn')) $('#charCancelBtn').hidden = false;
      applyJobState(data.job);
      stopPolling();
      pollTimer = setInterval(() => activeJobId && pollJob(activeJobId), 800);
    } catch (err) {
      $('#charStartBtn').disabled = !envReady;
      toast(err.message || '启动角色全链路流水线失败。', true);
    }
  });

  $('#charCancelBtn')?.addEventListener('click', async () => {
    if (!activeJobId) return;
    try {
      const res = await fetch(`/api/character/jobs/${encodeURIComponent(activeJobId)}/cancel`, { method: 'POST' });
      const data = await res.json();
      if (data.job) applyJobState(data.job);
    } catch {}
  });

  for (const [btnId, fileName] of [
    ['charDlFbx', 'SK_Character_UE5.fbx'],
    ['charDlBlend', 'Character_Rigged.blend'],
    ['charDlUePy', 'ue5_setup_ik_retarget.py'],
  ]) {
    $(`#${btnId}`)?.addEventListener('click', () => {
      if (!completedJobId) return;
      download(`/api/character/jobs/${encodeURIComponent(completedJobId)}/file/${encodeURIComponent(fileName)}`, fileName);
    });
  }

  return { refreshStatus: refreshEnvStatus };
}
