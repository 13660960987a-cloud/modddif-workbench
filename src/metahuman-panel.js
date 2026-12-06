/**
 * 映纹工坊 ↔ Houdini MetaHuman 拓扑转换前端交互面板。
 * 支持自动读取工作台主模型（含已校准正面朝向）或上传新模型，流式提交给本机 Houdini 引擎并一键回载精修 4K 贴图。
 */

import { t } from './i18n.js';

/**
 * 挂载 MetaHuman 拓扑转换面板事件并绑定工作台主流程回调。
 * @param {object} deps
 * @param {Function} deps.getMainModelSource 读取当前场景主模型源文件及朝向角
 * @param {Function} deps.onLoadConvertedGlb 将转换完成的 MetaHuman GLB 载入工作台
 * @param {Function} deps.onApplyRepairMaps 将修复后贴图作为可撤销图层同步写入工作台
 * @param {Function} deps.toast 提示浮窗
 * @param {Function} deps.download 下载方法
 */
export function mountMetaHumanPanel({ getMainModelSource, onLoadConvertedGlb, onApplyRepairMaps, toast, download }) {
  const $ = s => document.querySelector(s);

  const modal = $('#mhModal');
  if (!modal) return { getActiveJobId: () => null, clearActiveJob: () => {} };

  let customFile = null;
  let activeJobId = null;
  let completedJobId = null;
  let pollTimer = null;
  let envReady = false;
  let repairBusy = false;

  /** 读取面板中的 MetaHuman 贴图修复参数。 */
  const collectRepairOptions = () => ({
    enabled: true,
    fixNeckSeam: !!$('#mhRepNeck')?.checked,
    cleanEyeMargin: !!$('#mhRepEye')?.checked,
    browMode: $('#mhRepBrowMode')?.value || 'symmetry',
    cleanMouthSeam: !!$('#mhRepMouth')?.checked,
    harmonizeBackSeam: !!$('#mhRepSeam')?.checked,
    evenSkinTone: Math.max(0, Math.min(1, (Number($('#mhRepEvenSkin')?.value) || 0) / 100)),
  });

  /** 将服务端返回的修复摘要回显到界面控件与状态徽章。 */
  const syncRepairControls = repair => {
    const opts = repair?.options || repair;
    if (opts && typeof opts === 'object') {
      if ($('#mhRepNeck') && opts.fixNeckSeam !== undefined) $('#mhRepNeck').checked = !!opts.fixNeckSeam;
      if ($('#mhRepEye') && opts.cleanEyeMargin !== undefined) $('#mhRepEye').checked = !!opts.cleanEyeMargin;
      if ($('#mhRepMouth') && opts.cleanMouthSeam !== undefined) $('#mhRepMouth').checked = !!opts.cleanMouthSeam;
      if ($('#mhRepSeam') && opts.harmonizeBackSeam !== undefined) $('#mhRepSeam').checked = !!opts.harmonizeBackSeam;
      if ($('#mhRepBrowMode') && opts.browMode) $('#mhRepBrowMode').value = opts.browMode;
      if ($('#mhRepEvenSkin') && opts.evenSkinTone !== undefined) {
        const pct = Math.round(Math.max(0, Math.min(1, Number(opts.evenSkinTone) || 0)) * 100);
        $('#mhRepEvenSkin').value = String(pct);
        if ($('#mhRepEvenSkinOut')) $('#mhRepEvenSkinOut').textContent = `${pct}%`;
      }
    }
    const badge = $('#mhRepairBadge');
    if (badge) {
      if (repair?.elapsedSec != null) {
        badge.setAttribute('data-no-i18n', '1');
        badge.textContent = `${t('已修')} · ${repair.elapsedSec}s`;
      } else {
        badge.removeAttribute('data-no-i18n');
        badge.textContent = t('转换后自动执行');
      }
    }
  };

  const setEnvText = (ok, text) => {
    const bar = $('#mhEnvBar');
    if (!bar) return;
    bar.textContent = text;
    bar.classList.toggle('ready', !!ok);
    bar.classList.toggle('error', !ok);
  };

  const syncSourceDisplay = () => {
    const nameEl = $('#mhSourceName');
    const autoYaw = $('#mhYawAuto');
    if (!nameEl) return;
    if (customFile) {
      nameEl.setAttribute('data-no-i18n', '1');
      nameEl.textContent = customFile.name;
      if (autoYaw) autoYaw.disabled = false;
      return;
    }
    const main = getMainModelSource?.();
    if (main?.sourceBlob) {
      nameEl.setAttribute('data-no-i18n', '1');
      nameEl.textContent = `${main.fileName} (${Math.round(main.yawDeg || 0)}°)`;
      if (autoYaw) autoYaw.disabled = false;
      return;
    }
    nameEl.removeAttribute('data-no-i18n');
    nameEl.textContent = t('请先导入模型或点击右侧选择文件（支持 GLB / OBJ / FBX）');
  };

  const refreshEnvStatus = async () => {
    try {
      const res = await fetch('/api/metahuman/status');
      const data = await res.json();
      envReady = !!data.ready;
      if (data.ready) {
        setEnvText(true, t(`Houdini ${data.houdiniVersion || '20.5'} 已就绪 · 已定位 MetaHuman 标准模板`));
      } else {
        setEnvText(false, t(data.reason || 'Houdini MetaHuman 转换环境未就绪。'));
      }
      if (!activeJobId) $('#mhStartBtn').disabled = !envReady;
    } catch {
      envReady = false;
      setEnvText(false, t('无法连接本地 Houdini 转换服务，请确认后台服务正在运行。'));
      if (!activeJobId) $('#mhStartBtn').disabled = true;
    }
  };

  const stopPolling = () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const renderProgress = (pct, msg) => {
    $('#mhProgressBox').hidden = false;
    const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
    $('#mhProgressPct').textContent = `${Math.round(clamped)}%`;
    $('#mhProgressFill').style.width = `${clamped}%`;
    $('#mhProgressMsg').textContent = t(msg || '处理中…');
  };

  const renderResult = job => {
    const manifest = job?.manifest;
    if (!manifest) return;
    completedJobId = job.jobId;
    $('#mhResultBox').hidden = false;
    $('#mhLoadWorkbenchBtn').hidden = false;
    if ($('#mhRepairActions')) $('#mhRepairActions').hidden = false;
    if ($('#exportMhSection')) $('#exportMhSection').hidden = false;
    syncRepairControls(manifest.repair || null);

    const pts = manifest.topology?.pointCount ?? 24049;
    const prims = manifest.topology?.primCount ?? 24002;
    $('#mhResultBadge').textContent = `${pts.toLocaleString()} / ${prims.toLocaleString()}`;

    const fitMed = manifest.fitMetrics?.medianErrorMm ?? '-';
    const texRes = manifest.textures?.resolution ?? 2048;
    const cleanList = manifest.cleaning?.detachedSummary?.join('；') || '';
    const eyeMode = manifest.solidEyesMode ? t('实心眼窝防外翻保护') : t('已自动剥离独立眼球并防护眼睑');
    const repairText = manifest.repair?.elapsedSec != null ? ` · ${t('贴图已修复')} (${manifest.repair.elapsedSec}s)` : '';
    $('#mhResultMeta').textContent = `${t('贴合中位误差')} ${fitMed} mm · ${texRes}×${texRes} · ${eyeMode}${cleanList ? ` · ${cleanList}` : ''}${repairText}`;

    const hasFile = fName => (job.files || []).some(f => f.name === fName);
    $('#mhDlFbx').disabled = !hasFile('MetaHuman_Head_Conform.fbx');
    $('#mhDlHip').disabled = !hasFile('MetaHuman_TopoTransfer.hip');
    if ($('#exportMhFbx')) $('#exportMhFbx').disabled = !hasFile('MetaHuman_Head_Conform.fbx');
    if ($('#exportMhHip')) $('#exportMhHip').disabled = !hasFile('MetaHuman_TopoTransfer.hip');
  };

  const pollJob = jobId => {
    stopPolling();
    const tick = async () => {
      try {
        const res = await fetch(`/api/metahuman/jobs/${encodeURIComponent(jobId)}`);
        if (!res.ok) throw new Error('查询转换进度失败。');
        const { job } = await res.json();
        renderProgress(job.percent, job.message);
        if (job.status === 'done') {
          stopPolling();
          activeJobId = null;
          $('#mhCancelBtn').hidden = true;
          $('#mhStartBtn').disabled = !envReady;
          $('#mhStartBtn').hidden = false;
          renderResult(job);
          toast('MetaHuman 拓扑与贴图转换完成！可一键载入工作台精修 4K 贴图。');
        } else if (job.status === 'error' || job.status === 'cancelled') {
          stopPolling();
          activeJobId = null;
          $('#mhCancelBtn').hidden = true;
          $('#mhStartBtn').disabled = !envReady;
          $('#mhStartBtn').hidden = false;
          if (job.status === 'error') toast(job.error || '拓扑转换失败。', true);
          else toast('已取消 MetaHuman 拓扑转换。');
        }
      } catch (err) {
        stopPolling();
        activeJobId = null;
        $('#mhCancelBtn').hidden = true;
        $('#mhStartBtn').disabled = !envReady;
        toast(err.message || '查询转换状态失败。', true);
      }
    };
    tick();
    pollTimer = setInterval(tick, 1200);
  };

  const openModal = () => {
    modal.classList.add('open');
    syncSourceDisplay();
    refreshEnvStatus();
  };

  $('#mhTopoBtn')?.addEventListener('click', openModal);
  $('#closeMhModal')?.addEventListener('click', () => modal.classList.remove('open'));

  $('#mhPickFileBtn')?.addEventListener('click', () => $('#mhFileInput')?.click());
  $('#mhFileInput')?.addEventListener('change', e => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (!/\.(glb|obj|fbx)$/i.test(f.name)) {
      toast('仅支持 .glb / .obj / .fbx 头模文件。', true);
      return;
    }
    customFile = f;
    syncSourceDisplay();
  });

  $('#mhBrowSmooth')?.addEventListener('input', e => {
    $('#mhBrowSmoothOut').textContent = `${e.target.value}%`;
  });
  $('#mhSnapStrength')?.addEventListener('input', e => {
    $('#mhSnapStrengthOut').textContent = `${e.target.value}%`;
  });
  $('#mhRepEvenSkin')?.addEventListener('input', e => {
    $('#mhRepEvenSkinOut').textContent = `${e.target.value}%`;
  });

  $('#exportMhRepairBtn')?.addEventListener('click', () => {
    $('#exportModal')?.classList.remove('open');
    openModal();
    if ($('#mhRepairBox')) {
      $('#mhRepairBox').open = true;
      $('#mhRepairBox').scrollIntoView?.({ block: 'nearest' });
    }
  });

  $('#mhStartBtn')?.addEventListener('click', async () => {
    if (activeJobId) return;
    if (!envReady) {
      await refreshEnvStatus();
      if (!envReady) return toast('本机 Houdini 或 MetaHuman 模板未就绪。', true);
    }

    let uploadBlob = customFile;
    let fileName = customFile?.name || '';
    let inheritedYaw = null;

    if (!uploadBlob) {
      const main = getMainModelSource?.();
      if (!main?.sourceBlob) {
        return toast('请先在工作台导入头模，或点击「选择本地模型…」选取文件。', true);
      }
      uploadBlob = main.sourceBlob;
      fileName = main.fileName || 'head.glb';
      inheritedYaw = main.yawDeg;
    }

    const useAutoYaw = !!$('#mhYawAuto')?.checked;
    const options = {
      resolution: Number($('#mhResolution')?.value) || 2048,
      iterations: Number($('#mhIterations')?.value) || 16,
      separateEyesProtect: !!$('#mhEyeProtect')?.checked,
      smoothBrows: (Number($('#mhBrowSmooth')?.value) || 0) / 100,
      snapStrength: (Number($('#mhSnapStrength')?.value) || 92) / 100,
      saveHip: !!$('#mhSaveHip')?.checked,
      repair: collectRepairOptions(),
    };
    if (!useAutoYaw && Number.isFinite(inheritedYaw)) {
      options.yawDeg = inheritedYaw;
    }

    $('#mhResultBox').hidden = true;
    $('#mhLoadWorkbenchBtn').hidden = true;
    if ($('#mhRepairActions')) $('#mhRepairActions').hidden = true;
    $('#mhStartBtn').disabled = true;
    $('#mhCancelBtn').hidden = false;
    renderProgress(2, '正在上传头模至本地 Houdini 引擎…');

    try {
      const res = await fetch('/api/metahuman/convert', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-File-Name': encodeURIComponent(fileName),
          'X-Options': encodeURIComponent(JSON.stringify(options)),
        },
        body: uploadBlob,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '提交 MetaHuman 转换失败。');
      activeJobId = data.job.jobId;
      pollJob(activeJobId);
    } catch (err) {
      $('#mhStartBtn').disabled = !envReady;
      $('#mhCancelBtn').hidden = true;
      $('#mhProgressBox').hidden = true;
      toast(err.message || '提交 MetaHuman 转换失败。', true);
    }
  });

  $('#mhCancelBtn')?.addEventListener('click', async () => {
    if (!activeJobId) return;
    try {
      await fetch(`/api/metahuman/jobs/${encodeURIComponent(activeJobId)}/cancel`, { method: 'POST' });
    } catch {}
    stopPolling();
    activeJobId = null;
    $('#mhCancelBtn').hidden = true;
    $('#mhStartBtn').disabled = !envReady;
    toast('已取消 MetaHuman 拓扑转换。');
  });

  $('#mhRunRepairBtn')?.addEventListener('click', async () => {
    if (!completedJobId) return toast('请先完成一次 MetaHuman 拓扑转换。', true);
    if (repairBusy) return;
    repairBusy = true;
    const btn = $('#mhRunRepairBtn');
    const applyBtn = $('#mhApplyRepairLayerBtn');
    if (btn) btn.disabled = true;
    if (applyBtn) applyBtn.disabled = true;
    try {
      const res = await fetch(`/api/metahuman/jobs/${encodeURIComponent(completedJobId)}/repair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(collectRepairOptions()),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'MetaHuman 贴图重修失败。');
      renderResult(data.job);
      toast('MetaHuman 贴图重修完成！可下载或同步到工作台图层对比。');
    } catch (err) {
      toast(err.message || 'MetaHuman 贴图重修失败。', true);
    } finally {
      repairBusy = false;
      if (btn) btn.disabled = false;
      if (applyBtn) applyBtn.disabled = false;
    }
  });

  $('#mhApplyRepairLayerBtn')?.addEventListener('click', async () => {
    if (!completedJobId) return toast('请先完成一次 MetaHuman 拓扑转换。', true);
    if (!getMainModelSource?.()) {
      return toast('请先点击「载入工作台精修 4K 贴图」加载模型后再同步图层。', true);
    }
    const bust = Date.now();
    const baseColorUrl = `/api/metahuman/jobs/${encodeURIComponent(completedJobId)}/file/BaseColor.png?inline=1&t=${bust}`;
    const normalGlUrl = `/api/metahuman/jobs/${encodeURIComponent(completedJobId)}/file/Normal_GL.png?inline=1&t=${bust}`;
    try {
      modal.classList.remove('open');
      await onApplyRepairMaps?.({ jobId: completedJobId, baseColorUrl, normalGlUrl });
    } catch (err) {
      toast(err.message || '同步修后贴图到工作台失败。', true);
    }
  });

  $('#mhLoadWorkbenchBtn')?.addEventListener('click', async () => {
    if (!completedJobId) return;
    try {
      const url = `/api/metahuman/jobs/${encodeURIComponent(completedJobId)}/file/MetaHuman_Head_Workbench.glb?inline=1&t=${Date.now()}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error('拉取 MetaHuman 模型失败。');
      const blob = await res.blob();
      const baseName = (customFile?.name || getMainModelSource?.()?.fileName || 'Head').replace(/\.[^.]+$/, '');
      const file = new File([blob], `${baseName}_MetaHuman.glb`, { type: 'model/gltf-binary' });
      modal.classList.remove('open');
      await onLoadConvertedGlb?.(file, completedJobId);
    } catch (err) {
      toast(err.message || '载入转换结果失败。', true);
    }
  });

  const bindDownload = (sel, fileName) => {
    $(sel)?.addEventListener('click', () => {
      if (!completedJobId) return toast('请先完成一次 MetaHuman 拓扑转换。', true);
      download(`/api/metahuman/jobs/${encodeURIComponent(completedJobId)}/file/${encodeURIComponent(fileName)}`, fileName);
    });
  };

  bindDownload('#mhDlObj', 'MetaHuman_Head_Conform.obj');
  bindDownload('#mhDlFbx', 'MetaHuman_Head_Conform.fbx');
  bindDownload('#mhDlBaseColor', 'BaseColor.png');
  bindDownload('#mhDlNormalDx', 'Normal_DX.png');
  bindDownload('#mhDlOrm', 'ORM.png');
  bindDownload('#mhDlHip', 'MetaHuman_TopoTransfer.hip');
  bindDownload('#exportMhObj', 'MetaHuman_Head_Conform.obj');
  bindDownload('#exportMhFbx', 'MetaHuman_Head_Conform.fbx');
  bindDownload('#exportMhHip', 'MetaHuman_TopoTransfer.hip');

  return {
    getActiveJobId: () => completedJobId,
    setActiveJobId: id => {
      completedJobId = id || null;
      if ($('#exportMhSection')) $('#exportMhSection').hidden = !completedJobId;
      if ($('#mhRepairActions')) $('#mhRepairActions').hidden = !completedJobId;
    },
    clearActiveJob: () => {
      completedJobId = null;
      customFile = null;
      syncRepairControls(null);
      if ($('#exportMhSection')) $('#exportMhSection').hidden = true;
      if ($('#mhRepairActions')) $('#mhRepairActions').hidden = true;
      if ($('#mhResultBox')) $('#mhResultBox').hidden = true;
      if ($('#mhLoadWorkbenchBtn')) $('#mhLoadWorkbenchBtn').hidden = true;
    },
  };
}
