import { buildGenerationPrompt } from './generation-prompts.js';
import { buildOpenAIEditMaskDataUrl } from './geometry-guides.js';

const STORAGE_URL_KEY = 'yingwen.comfyUrl';
const DEFAULT_COMFY_URL = 'http://127.0.0.1:8188';

/**
 * 挂载「本地 ComfyUI（Depth + Normal 几何硬控）」前端控制面板，并与主工作台视角锁定、自动抠底及 UV 投射流水线打通。
 */
export function mountComfyUiPanel({
  state,
  callScene,
  runTask,
  toast,
  status,
  loadSource,
  autoMatte,
  prepareNormal,
  resolveRefsForView,
  updateOverlay,
  syncLock,
  showTab,
  t = x => x,
}) {
  const $ = s => document.querySelector(s);
  const urlInput = $('#comfyUrlInput');
  const probeBtn = $('#comfyProbeBtn');
  const statusBar = $('#comfyStatusBar');
  const presetSelect = $('#comfyPresetSelect');
  const ckptSelect = $('#comfyCheckpoint');
  const depthCnSelect = $('#comfyDepthCn');
  const normalCnSelect = $('#comfyNormalCn');
  const depthField = $('#comfyDepthField');
  const normalField = $('#comfyNormalField');
  const ckptField = $('#comfyCheckpointField');
  const customField = $('#comfyCustomField');
  const importTplBtn = $('#comfyImportTemplateBtn');
  const templateInput = $('#comfyTemplateInput');
  const templateInfo = $('#comfyTemplateInfo');
  const generateBtn = $('#comfyGenerateBtn');
  const generateLabel = $('#comfyGenerateLabel');
  const cancelBtn = $('#comfyCancelBtn');
  const exportBtn = $('#comfyExportWorkflowBtn');

  if (!urlInput || !probeBtn || !presetSelect || !generateBtn) return null;

  const comfyState = {
    url: (() => {
      try {
        return localStorage.getItem(STORAGE_URL_KEY) || DEFAULT_COMFY_URL;
      } catch {
        return DEFAULT_COMFY_URL;
      }
    })(),
    probe: null,
    customWorkflowJson: '',
    customTemplateName: '',
    abort: null,
    timer: null,
  };
  urlInput.value = comfyState.url;

  const saveUrl = raw => {
    const val = (raw || '').trim() || DEFAULT_COMFY_URL;
    comfyState.url = val;
    urlInput.value = val;
    try {
      localStorage.setItem(STORAGE_URL_KEY, val);
    } catch {}
    return val;
  };

  urlInput.addEventListener('change', () => saveUrl(urlInput.value));

  const syncPresetVisibility = () => {
    const preset = presetSelect.value;
    if (ckptField) ckptField.hidden = preset === 'custom-template';
    if (depthField) depthField.hidden = preset === 'custom-template';
    if (normalField) normalField.hidden = preset !== 'sdxl-dual-cn';
    if (customField) customField.hidden = preset !== 'custom-template';
  };
  presetSelect.addEventListener('change', syncPresetVisibility);
  syncPresetVisibility();

  for (const [id, outId, fmt] of [
    ['comfyDenoise', 'comfyDenoiseOut', v => Number(v).toFixed(2)],
    ['comfyDepthStr', 'comfyDepthStrOut', v => Number(v).toFixed(2)],
    ['comfyNormalStr', 'comfyNormalStrOut', v => Number(v).toFixed(2)],
    ['comfySteps', 'comfyStepsOut', v => `${Math.round(Number(v))}`],
  ]) {
    const el = $(`#${id}`);
    const out = $(`#${outId}`);
    if (el && out) {
      out.textContent = fmt(el.value);
      el.addEventListener('input', () => {
        out.textContent = fmt(el.value);
      });
    }
  }

  const fillSelect = (selectEl, items, preferred, fallbackLabel) => {
    if (!selectEl) return;
    const prev = selectEl.value;
    const list = Array.isArray(items) && items.length ? items : [];
    if (!list.length) {
      selectEl.innerHTML = `<option value="">${fallbackLabel}</option>`;
      return;
    }
    selectEl.innerHTML = list.map(name => `<option value="${name.replace(/"/g, '&quot;')}">${name}</option>`).join('');
    if (prev && list.includes(prev)) {
      selectEl.value = prev;
    } else if (preferred && list.includes(preferred)) {
      selectEl.value = preferred;
    }
  };

  const applyProbeResult = info => {
    comfyState.probe = info;
    if (statusBar) {
      statusBar.classList.toggle('connected', !!info?.connected);
      statusBar.classList.toggle('offline', !info?.connected);
      if (info?.connected) {
        const ckptCount = (info.checkpoints?.length || 0) + (info.unets?.length || 0);
        const cnCount = info.controlnets?.length || 0;
        statusBar.textContent = `${t('已连接本机 ComfyUI')} · ${ckptCount} ${t('底模')} / ${cnCount} ControlNet`;
      } else {
        statusBar.textContent = t('未检测到本地 ComfyUI（可先导出工作流 JSON）');
      }
    }
    if (info?.connected) {
      const models = [...(info.checkpoints || []), ...(info.unets || [])];
      fillSelect(ckptSelect, models, models[0] || '', t('（请检查 ComfyUI 模型目录）'));
      fillSelect(depthCnSelect, info.controlnets || [], info.depthControlNet, t('（未检测到深度 ControlNet）'));
      fillSelect(normalCnSelect, info.controlnets || [], info.normalControlNet, t('（未检测到法线 ControlNet）'));
    }
  };

  const probe = async ({ silent = false } = {}) => {
    const baseUrl = saveUrl(urlInput.value);
    if (statusBar) {
      statusBar.classList.remove('connected', 'offline');
      statusBar.textContent = t('正在检测本地 ComfyUI 连接…');
    }
    try {
      const resp = await fetch(`/api/comfyui/status?url=${encodeURIComponent(baseUrl)}`);
      const info = await resp.json();
      applyProbeResult(info);
      if (!silent) {
        toast(info.connected ? t('已连接本机 ComfyUI，模型与 ControlNet 列表已同步。') : (info.reason || t('未检测到本地 ComfyUI 服务。')), !info.connected);
      }
      return info;
    } catch (err) {
      const offlineInfo = { connected: false, reason: err?.message || '检测失败' };
      applyProbeResult(offlineInfo);
      if (!silent) toast(t('未检测到本地 ComfyUI，可检查端口或先导出工作流 JSON。'), true);
      return offlineInfo;
    }
  };

  probeBtn.addEventListener('click', () => probe({ silent: false }));

  if (importTplBtn && templateInput) {
    importTplBtn.addEventListener('click', () => templateInput.click());
    templateInput.addEventListener('change', async e => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error(t('自定义工作流 JSON 必须是有效的 ComfyUI API 对象。'));
        }
        comfyState.customWorkflowJson = text;
        comfyState.customTemplateName = file.name;
        if (templateInfo) {
          templateInfo.textContent = `${t('已导入模板：')}${file.name}`;
        }
        toast(`${t('已导入自定义 ComfyUI 工作流：')}${file.name}`);
      } catch (err) {
        toast(err.message || t('无法解析工作流 JSON 文件。'), true);
      }
    });
  }

  const collectWorkflowOptions = ({ promptText = '' } = {}) => {
    const preset = presetSelect.value || 'sdxl-dual-cn';
    const selectedModel = ckptSelect?.value || '';
    const extraPrompt = promptText || $('#promptInput')?.value?.trim() || '';
    return {
      preset,
      prompt: extraPrompt || 'clean unlit matte base-color albedo texture, high-resolution skin micro-detail, no shadows, no specular',
      checkpoint: preset === 'sdxl-dual-cn' ? (selectedModel || 'sd_xl_base_1.0.safetensors') : (selectedModel || 'sd_xl_base_1.0.safetensors'),
      unet: preset === 'flux-depth' ? (selectedModel || 'flux1-depth-dev.safetensors') : '',
      depthControlNet: depthCnSelect?.value || 'controlnet-depth-sdxl-1.0.safetensors',
      normalControlNet: normalCnSelect?.value || 'controlnet-normal-sdxl.safetensors',
      denoise: Number($('#comfyDenoise')?.value || 0.78),
      depthStrength: Number($('#comfyDepthStr')?.value || 0.9),
      normalStrength: Number($('#comfyNormalStr')?.value || 0.75),
      steps: Number($('#comfySteps')?.value || 24),
      hasIpAdapter: Boolean(comfyState.probe?.hasIpAdapter),
      customWorkflowJson: preset === 'custom-template' ? comfyState.customWorkflowJson : '',
    };
  };

  if (exportBtn) {
    exportBtn.addEventListener('click', async () => {
      const preset = presetSelect.value || 'sdxl-dual-cn';
      if (preset === 'custom-template' && !comfyState.customWorkflowJson) {
        toast(t('请先导入自定义 ComfyUI 工作流 JSON 模板，或切换为内置预设后再导出。'), true);
        return;
      }
      try {
        const resp = await fetch('/api/comfyui/workflow', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(collectWorkflowOptions()),
        });
        const data = await resp.json();
        if (!resp.ok || !data.workflow) {
          throw new Error(data.error || t('导出 ComfyUI 工作流失败。'));
        }
        const blob = new Blob([JSON.stringify(data.workflow, null, 2)], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `映纹-ComfyUI-${preset}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 15000);
        toast(`${t('已导出 ComfyUI API 工作流 JSON：')}映纹-ComfyUI-${preset}.json`);
      } catch (err) {
        toast(err.message || t('导出 ComfyUI 工作流失败。'), true);
      }
    });
  }

  if (cancelBtn) {
    cancelBtn.addEventListener('click', () => comfyState.abort?.abort());
  }

  generateBtn.addEventListener('click', () => {
    if (state.busy) return;
    if (!state.modelLoaded) {
      toast(t('请先导入模型。'), true);
      return;
    }
    const preset = presetSelect.value || 'sdxl-dual-cn';
    if (preset === 'custom-template' && !comfyState.customWorkflowJson) {
      toast(t('请先导入自定义 ComfyUI 工作流 JSON 文件。'), true);
      return;
    }
    const baseUrl = saveUrl(urlInput.value);
    const closeup = !!$('#closeupToggle')?.checked;
    const requestedChannel = state.channel;
    const fromColorMap = requestedChannel === 'normal' && state.normalMode === 'height' && !!$('#normalFromColorOnly')?.checked;
    const extraPrompt = $('#promptInput')?.value?.trim() || '';

    runTask(t('正在抓拍 3D 深度/法线引导图并提交本地 ComfyUI…'), async () => {
      let projectionSnapshot = null;
      const useGuideShading = requestedChannel === 'color' && !fromColorMap;
      callScene('unlockView');
      projectionSnapshot = await callScene('captureForGeneration', {
        guideShading: useGuideShading,
        tightOrtho: !closeup,
        includeGeoGuides: true,
      });
      if (closeup) projectionSnapshot.edgeFeather = 0.12;
      callScene('lockView', projectionSnapshot);
      syncLock();

      const cameraPose = projectionSnapshot?.cameraPose || null;
      const activeRefs = !fromColorMap ? resolveRefsForView(cameraPose?.nearestView || '') : [];
      const compiledPrompt = buildGenerationPrompt({
        channel: requestedChannel,
        normalMode: state.normalMode,
        extra: extraPrompt,
        view: '',
        cameraPose,
        guideShading: useGuideShading,
        closeup,
        references: activeRefs,
        primaryIndex: 0,
        fromColorMap,
        tightOrtho: !closeup,
        hasDepthGuide: Boolean(projectionSnapshot?.depthMap),
        hasNormalGuide: Boolean(projectionSnapshot?.normalMap),
      });

      const maskImage = projectionSnapshot?.mask
        ? await buildOpenAIEditMaskDataUrl(projectionSnapshot.mask, { size: 1024, dilatePx: 2 })
        : '';

      const controller = new AbortController();
      comfyState.abort = controller;
      const started = performance.now();
      cancelBtn.hidden = false;
      const tick = () => {
        const sec = ((performance.now() - started) / 1000).toFixed(0);
        if (generateLabel) generateLabel.textContent = `${t('ComfyUI 推理中')} ${sec}s…`;
        status(`${t('正在运行本地 ComfyUI 几何硬控')} · ${sec}s`);
      };
      tick();
      comfyState.timer = setInterval(tick, 250);

      try {
        const resp = await fetch('/api/comfyui/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            baseUrl,
            baseImage: projectionSnapshot.image,
            depthImage: projectionSnapshot.depthMap || projectionSnapshot.image,
            normalImage: projectionSnapshot.normalMap || projectionSnapshot.image,
            maskImage,
            referenceImage: activeRefs[0]?.dataUrl || '',
            workflowOptions: collectWorkflowOptions({ promptText: compiledPrompt }),
          }),
        });
        const result = await resp.json();
        if (!resp.ok || !result.image) {
          throw new Error(result.error || `${t('本地 ComfyUI 生成失败')} (${resp.status})`);
        }
        if (state.channel !== requestedChannel) {
          throw new Error(t('生成期间切换了通道，结果已丢弃。'));
        }
        const generation = {
          model: `ComfyUI (${preset})`,
          requestedSize: `${projectionSnapshot.size}×${projectionSnapshot.size}`,
          timing: { ...(result.timing || {}), totalMs: Math.round(performance.now() - started) },
        };
        const matted = requestedChannel === 'normal'
          ? await prepareNormal(result.image, projectionSnapshot, { closeup })
          : await autoMatte(result.image, projectionSnapshot, requestedChannel, { closeup });
        Object.assign(generation, {
          matte: matted.matte,
          align: matted.align,
          original: matted.original,
          normalDetail: !!matted.detail,
          alignedHeightUrl: matted.alignedHeightUrl || null,
          heightMaskUrl: matted.heightMaskUrl || null,
          isHeightMap: !!matted.isHeightMap,
        });
        const seq = ++state.projSeq;
        const shotName = `ComfyUI ${preset} #${seq}`;
        await loadSource(matted.image, shotName, projectionSnapshot, generation);
        for (const id of ['offsetX', 'offsetY', 'rotation']) {
          const s = $(`#${id}Slider`);
          if (s) s.value = 0;
        }
        if ($('#scaleSlider')) $('#scaleSlider').value = 100;
        for (const [k, v] of [['scale', '100%'], ['offsetX', '0%'], ['offsetY', '0%'], ['rotation', '0°']]) {
          const out = $(`#${k}Value`);
          if (out) out.textContent = v;
        }
        updateOverlay();
        if (state.channel === 'normal' && projectionSnapshot) {
          if ($('#normalSpace')) $('#normalSpace').value = matted.space || 'view';
          if (matted.isHeightMap && $('#normalBlend')) $('#normalBlend').checked = true;
        }
        showTab('project');
        toast(`${t('本地 ComfyUI 已完成几何硬控出图')} (${(generation.timing.totalMs / 1000).toFixed(1)}s)${t('，确认对齐后点击「投射并烘焙到 UV」。')}`);
      } catch (err) {
        if (!state.source?.projectionSnapshot || state.source.projectionSnapshot !== projectionSnapshot) {
          callScene('unlockView');
          syncLock();
        }
        throw err;
      } finally {
        clearInterval(comfyState.timer);
        comfyState.abort = null;
        cancelBtn.hidden = true;
        if (generateLabel) generateLabel.textContent = t('本地 ComfyUI 几何硬控生成');
      }
    });
  });

  // 初始化时静默探测一次（不弹窗打扰）
  probe({ silent: true });

  return { probe };
}
