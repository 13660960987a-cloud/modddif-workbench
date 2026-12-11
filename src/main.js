import './style.css';
import { createScene } from './scene.js';
import { buildGenerationPrompt, buildUvRefinePrompt } from './generation-prompts.js';
import { selectReferencesForView } from './camera-pose.js';
import { matteImage, alignImageToMask, delightImage, emissiveFilter } from './matting.js';
import { detailNormal, heightMapToMultiFreqNormal, colorToAlignedMultiFreqNormal, NORMAL_DETAIL_PRESETS } from './normal-detail.js';
import { GRAZING_GUARD_PRESETS } from './texture-engine.js';
import { createBrushMask } from './brush-mask.js';
import { createOrmBrush } from './orm-brush.js';
import { createNormalBrush, NORMAL_BRUSH_PRESETS } from './normal-brush.js';
import { createLayerMaskBrush } from './layer-mask-brush.js';
import { createUvMaskEditor } from './uv-mask-editor.js';
import { mountMetaHumanPanel } from './metahuman-panel.js';
import { mountCharacterPipelinePanel } from './character-pipeline-panel.js';
import { mountSkillPanel } from './skill-panel.js';
import { mountQualityPanel } from './quality-panel.js';
import { mountBatchPanel } from './batch-panel.js';
import { buildOpenAIEditMaskDataUrl } from './geometry-guides.js';
import { mountComfyUiPanel } from './comfyui-panel.js';

import { icon as I } from './icons.js';
import { formatMeshStats } from './mesh-stats.js';
import { buildWorkbenchHTML } from './workbench-template.js';
import { initI18n, t } from './i18n.js';
import { createSessionGuard } from './session-guard.js';
import { createProjectStore, canvasToPngBlob, dataUrlToBlob, blobToDataUrl } from './project-store.js';
import {
  buildWebRelayItems,
  buildWebRelayPrompt,
  copyImageDataUrlToClipboard,
  copyTextToClipboard,
  readImageFileFromClipboardEvent,
  readImageBlobFromSystemClipboard,
} from './web-relay.js';

const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const readExportNormalFmt=()=>{try{return localStorage.getItem('yingwen.exportNormalFormat')==='directx'?'directx':'opengl';}catch{return 'opengl';}};
const state={modelLoaded:false,abort:null,timer:null,genEngine:'cloud',relayTightOrtho:true,relayIncludeGeoGuides:false,channel:'color',mode:'edits',normalMode:'height',normalFromColorOnly:true,syncNormalPreset:'sculpt',syncNormalLayerId:null,uvNormalPreset:'sculpt',grazingGuard:'standard',exportNormalFormat:readExportNormalFmt(),relayStripTexture:false,heightSynth:{strength:2.4,fine:100,medium:85,broad:25,invert:false},size:4096,projSeq:0,source:null,sources:{color:null,normal:null,emissive:null},webRelay:null,reference:null,references:[],activeRefId:null,refOnlyActive:false,selected:null,busy:false,useServerConfig:false,serverConfig:null,api:{baseUrl:'https://api.openai.com/v1',model:'gpt-image-2',apiKey:''}};
try{const previous=JSON.parse(localStorage.getItem('modddif-api')||'null');if(previous){state.api.baseUrl=previous.baseUrl||previous.base||state.api.baseUrl;state.api.model=previous.model||state.api.model;}localStorage.removeItem('modddif-api');const saved=JSON.parse(localStorage.getItem('texture-workbench-config')||'{}');state.api.baseUrl=saved.baseUrl||state.api.baseUrl;state.api.model=saved.model||state.api.model;}catch{}
document.title='映纹工坊 · 3D 贴图工作台';
$('#app').innerHTML=buildWorkbenchHTML();
initI18n({root:document.body,selectEl:$('#langSelect'),onChange:()=>{try{uvMaskEditor?.render?.();}catch{}try{if(scene?.getZones?.())renderZones();}catch{}try{if(lastToastRaw&&$('#bottomStatus'))$('#bottomStatus').textContent=t(lastToastRaw);}catch{}}});
state.size=Number($('#resolutionSelect')?.value)||4096;
$('#canvasSize').textContent=`${state.size} × ${state.size}`;

const draftState={savedAt:null,saving:false,restoring:false,hasDraft:false,historyCount:0};
let bootPending=true, draftTimer=null;
let currentProjectId=null, currentProjectTitle='';
let historyObjectUrls=[];
const restoredPartKeys=new Map();
const auxCanvasKeys=new WeakMap();
const getCanvasPersistKey=(canvas,prefix)=>{
  if(!canvas)return null;
  let key=auxCanvasKeys.get(canvas);
  if(!key){key=`${prefix}:${crypto.randomUUID()}`;auxCanvasKeys.set(canvas,key);}
  return key;
};

function updateHistoryBadge(count=draftState.historyCount){
  draftState.historyCount=Math.max(0,Number(count)||0);
  const badge=$('#historyCount');
  if(!badge)return;
  badge.textContent=String(draftState.historyCount);
  badge.hidden=draftState.historyCount===0;
}

function updateSaveBadge(storeEvt=null){
  if(storeEvt?.state==='saving')draftState.saving=true;
  else if(storeEvt?.state==='saved'){
    draftState.saving=false;draftState.hasDraft=true;
    draftState.savedAt=storeEvt.savedAt||formatArchiveTime();
    if(typeof storeEvt.count==='number')updateHistoryBadge(storeEvt.count);
  }else if(storeEvt?.state==='deleted'){
    draftState.saving=false;
    if(typeof storeEvt.count==='number'){
      updateHistoryBadge(storeEvt.count);
      draftState.hasDraft=storeEvt.count>0;
      if(!storeEvt.count)draftState.savedAt=null;
    }
  }else if(storeEvt?.state==='cleared'){
    draftState.saving=false;draftState.hasDraft=false;draftState.savedAt=null;
    updateHistoryBadge(0);
  }else if(storeEvt?.state==='error')draftState.saving=false;

  const badge=$('#saveBadge'), text=$('#saveBadgeText'), clearBtn=$('#clearDraftBtn');
  if(clearBtn)clearBtn.hidden=!draftState.hasDraft;
  if(!badge||!text)return;
  const sg=sessionGuard.getState();
  if(!state.modelLoaded&&!sg.dirty&&!draftState.hasDraft&&!draftState.saving){badge.hidden=true;return;}
  badge.hidden=false;
  badge.classList.toggle('saving',!!draftState.saving);
  badge.classList.toggle('dirty',!draftState.saving&&sg.dirty);
  badge.classList.toggle('saved',!draftState.saving&&!sg.dirty&&(!!sg.exportedAt||!!draftState.hasDraft));
  if(draftState.saving)text.textContent='暂存中…';
  else if(sg.dirty)text.textContent=draftState.savedAt?`未导出 · 已暂存 ${draftState.savedAt}`:'未导出改动';
  else if(sg.exportedAt)text.textContent=draftState.savedAt?`已导出 ${sg.exportedAt} · 已暂存`:`已导出 ${sg.exportedAt}`;
  else if(draftState.savedAt)text.textContent=`已暂存 ${draftState.savedAt}`;
  else text.textContent='已就绪';
}

const sessionGuard=createSessionGuard({
  isBusy:()=>state.busy,
  onChange:()=>updateSaveBadge()
});
sessionGuard.attach();
const projectStore=createProjectStore({maxHistory:10,onStatusChange:updateSaveBadge});

function formatArchiveTime(date=new Date()){
  const m=String(date.getMonth()+1).padStart(2,'0');
  const d=String(date.getDate()).padStart(2,'0');
  const hh=String(date.getHours()).padStart(2,'0');
  const mm=String(date.getMinutes()).padStart(2,'0');
  return `${m}-${d} ${hh}:${mm}`;
}

const hasWorkspaceContent=()=>state.modelLoaded||state.references.length>0||Object.values(state.sources).some(Boolean)||Boolean($('#promptInput')?.value?.trim());

function resolveProjectTitle(explicitTitle=''){
  if(explicitTitle&&explicitTitle.trim())return explicitTitle.trim();
  if(currentProjectTitle&&currentProjectTitle.trim())return currentProjectTitle.trim();
  const modelName=scene?.getModelInfo?.()?.name;
  if(state.modelLoaded&&modelName&&modelName!=='演示角色'&&modelName!=='未导入模型')return modelName;
  if(state.references.length)return `参考图项目 · ${state.references.length} 张`;
  const prompt=($('#promptInput')?.value||'').trim();
  if(prompt)return prompt.slice(0,18)+(prompt.length>18?'…':'');
  return '未命名草稿';
}

/**
 * 抓取当前项目轻量化预览缩略图（优先视口 3D 模型截图，其次主参考图或待投射图）。
 */
async function captureProjectThumbnail(){
  try{
    let srcUrl=null;
    if(state.modelLoaded&&scene?.capture)srcUrl=scene.capture();
    else if(state.references.length)srcUrl=getActiveReference()?.dataUrl||null;
    else if(state.source?.url)srcUrl=state.source.url;
    if(!srcUrl)return null;
    const img=new Image();img.src=srcUrl;await img.decode();
    const maxW=240, maxH=240;
    const sw=img.naturalWidth||1, sh=img.naturalHeight||1;
    const scale=Math.min(1,maxW/sw,maxH/sh);
    const w=Math.max(1,Math.round(sw*scale)), h=Math.max(1,Math.round(sh*scale));
    const c=document.createElement('canvas');c.width=w;c.height=h;
    const ctx=c.getContext('2d');
    ctx.fillStyle='#14171a';ctx.fillRect(0,0,w,h);
    ctx.drawImage(img,0,0,w,h);
    const blob=await new Promise(res=>c.toBlob(b=>res(b),'image/jpeg',0.78));
    c.width=c.height=0;
    return blob;
  }catch{return null;}
}

/**
 * 构造可落盘到 IndexedDB 的完整快照载荷与惰性二进制提供器集合。
 */
function buildDraftPayload({id,title='',kind='auto',now=new Date()}){
  const promptText=$('#promptInput')?.value||'';
  const sessionData=scene?.getSessionData?.()||{model:null,layers:[]};
  const blobProviders=new Map();
  let modelMeta=null;

  if(sessionData.model){
    const partsMeta=[];
    let mainBlobKey=null, mainFileName=null;
    for(const p of sessionData.model.parts){
      let blobKey=null;
      if(p.sourceBlob){
        blobKey=restoredPartKeys.get(p.id)||(p.isMain?`model:${p.id}`:`part:${p.id}`);
        blobProviders.set(blobKey,p.sourceBlob);
      }
      if(p.isMain){mainBlobKey=blobKey;mainFileName=p.fileName;}
      const {sourceBlob:_,...restPart}=p;
      partsMeta.push({...restPart,blobKey});
    }
    const auxBlobs=[];
    for(const aux of sessionData.model.auxRecords||[]){
      const item={recordIdx:aux.recordIdx,aoBlobKey:null,ormBaseBlobKey:null};
      if(aux.aoCanvas){
        item.aoBlobKey=getCanvasPersistKey(aux.aoCanvas,`aux-ao-${aux.recordIdx}`);
        blobProviders.set(item.aoBlobKey,()=>canvasToPngBlob(aux.aoCanvas));
      }
      if(aux.ormBase){
        item.ormBaseBlobKey=getCanvasPersistKey(aux.ormBase,`aux-orm-${aux.recordIdx}`);
        blobProviders.set(item.ormBaseBlobKey,()=>aux.ormBase instanceof Blob?aux.ormBase:canvasToPngBlob(aux.ormBase));
      }
      if(item.aoBlobKey||item.ormBaseBlobKey)auxBlobs.push(item);
    }
    const {parts:_p,auxRecords:_a,...restModel}=sessionData.model;
    modelMeta={...restModel,blobKey:mainBlobKey,fileName:mainFileName,parts:partsMeta,auxBlobs};
  }

  const referencesMeta=state.references.map(r=>{
    const blobKey=r.blobKey||`ref:${r.id}`;
    r.blobKey=blobKey;
    blobProviders.set(blobKey,()=>dataUrlToBlob(r.dataUrl));
    return {id:r.id,name:r.name,role:r.role,blobKey};
  });

  const layersMeta=(sessionData.layers||[]).map(l=>{
    let sourceBlobKey=null;
    if(l.sourceUrl){
      sourceBlobKey=`layer-src:${l.id}`;
      blobProviders.set(sourceBlobKey,()=>dataUrlToBlob(l.sourceUrl));
    }
    const entriesMeta=(l.entries||[]).map(e=>{
      const blobKey=`layer:${l.id}:${e.recordIdx}`;
      blobProviders.set(blobKey,()=>canvasToPngBlob(e.canvas));
      return {recordIdx:e.recordIdx,width:e.width,height:e.height,blobKey};
    });
    const maskEntriesMeta=(l.maskEntries||[]).map(e=>{
      const blobKey=`layer-mask:${l.id}:${e.recordIdx}`;
      blobProviders.set(blobKey,()=>canvasToPngBlob(e.canvas));
      return {recordIdx:e.recordIdx,width:e.width,height:e.height,blobKey};
    });
    return {id:l.id,name:l.name,channel:l.channel,visible:l.visible,opacity:l.opacity,blend:l.blend,normalGain:l.normalGain??1,invertXY:!!l.invertXY,isSculptLayer:!!l.isSculptLayer,maskZoneSelection:Array.isArray(l.maskZoneSelection)?[...l.maskZoneSelection]:null,hasSource:!!sourceBlobKey,sourceBlobKey,entries:entriesMeta,maskEntries:maskEntriesMeta};
  });

  const pendingMeta={};
  for(const [ch,src] of Object.entries(state.sources)){
    if(!src?.url)continue;
    const blobKey=src.blobKey||`pending:${ch}:${crypto.randomUUID()}`;
    src.blobKey=blobKey;
    blobProviders.set(blobKey,()=>dataUrlToBlob(src.url));
    pendingMeta[ch]={
      name:src.name,
      width:src.width,
      height:src.height,
      generation:src.generation||null,
      snapshot:src.projectionSnapshot?scene.serializeSnapshot?.(src.projectionSnapshot):null,
      blobKey,
    };
  }

  const hasVisual=state.modelLoaded||state.references.length>0||Boolean(state.source?.url);
  const thumbBlobKey=hasVisual?`thumb:${id}:${now.getTime()}`:null;
  if(thumbBlobKey)blobProviders.set(thumbBlobKey,()=>captureProjectThumbnail());

  const resolvedTitle=resolveProjectTitle(title);
  const meta={
    version:2,
    id,
    title:resolvedTitle,
    kind,
    savedAt:formatArchiveTime(now),
    updatedAt:now.getTime(),
    dirty:sessionGuard.getState().dirty,
    thumbBlobKey,
    ui:{
      size:state.size,
      channel:state.channel,
      mode:state.mode,
      normalMode:state.normalMode,
      normalFromColorOnly:!!state.normalFromColorOnly,
      syncNormalPreset:state.syncNormalPreset,
      uvNormalPreset:state.uvNormalPreset,
      heightSynth:{...state.heightSynth},
      prompt:promptText,
      apiSize:$('#apiSize')?.value||'1024x1024',
      closeup:!!$('#closeupToggle')?.checked,
    },
    model:modelMeta,
    references:referencesMeta,
    activeRefId:state.activeRefId,
    refOnlyActive:!!state.refOnlyActive,
    layers:layersMeta,
    pendingSources:pendingMeta,
  };
  return {id,title:resolvedTitle,kind,meta,blobProviders};
}

async function saveDraftNow(){
  if(draftState.restoring||bootPending)return null;
  const hasData=hasWorkspaceContent();
  if(!hasData&&!draftState.hasDraft)return null;
  if(!currentProjectId)currentProjectId=crypto.randomUUID();
  const payload=buildDraftPayload({id:currentProjectId,title:currentProjectTitle,kind:'auto'});
  try{
    return await projectStore.saveSnapshot({...payload,makeActive:true});
  }catch(e){
    if(e?.name==='QuotaExceededError')toast('浏览器本地存储空间已满，请先导出或打开「历史存档」删除旧条目。',true);
    else console.warn('[project-store] 自动暂存失败:',e);
    return null;
  }
}

function scheduleDraftSave(delay=700){
  if(draftState.restoring||bootPending)return;
  clearTimeout(draftTimer);
  draftTimer=setTimeout(()=>{draftTimer=null;saveDraftNow();},delay);
}

function revokeHistoryUrls(){
  while(historyObjectUrls.length){
    try{URL.revokeObjectURL(historyObjectUrls.pop());}catch{}
  }
}

function closeHistoryModal(){
  $('#historyModal')?.classList.remove('open');
  revokeHistoryUrls();
}

function resetWorkspaceUI(){
  restoredPartKeys.clear();
  state.modelLoaded=false;
  state.multi=null;
  state.webRelay=null;
  $('#webRelayModal')?.classList.remove('open');
  renderFaceGrid();
  state.sources={color:null,normal:null,emissive:null};
  discardSource({skipSave:true});
  scene.clearModel?.();
  setCompare(false);
  setWireframe(false);
  updateMeshStats();
  sessionGuard.reset();
  state.references=[];
  state.activeRefId=null;
  state.refOnlyActive=false;
  renderReferences();
  if($('#promptInput'))$('#promptInput').value='';
  if($('#apiSize'))$('#apiSize').value='1024x1024';
  if($('#closeupToggle')){$('#closeupToggle').checked=false;$('#closeupNote').hidden=true;}
  $('#orientBox').hidden=true;
  $('#assemblyBox').hidden=true;
  $('#partsBox').hidden=true;
  $('#projectName').removeAttribute('data-no-i18n');
  $('#projectName').textContent='未导入模型';
  $('#modelLabel').removeAttribute('data-no-i18n');
  $('#modelLabel').textContent='导入你的模型';
  state.selected=null;
  refreshLayers();
  renderZones();
  syncHero();
  updateButtons();
  syncLock();
}

async function renderHistoryModal(){
  revokeHistoryUrls();
  const listEl=$('#historyList'), summaryEl=$('#historySummary');
  if(!listEl)return;
  const {activeId,maxHistory,items}=await projectStore.listHistory();
  updateHistoryBadge(items.length);
  const activeKey=currentProjectId||activeId;
  if(summaryEl)summaryEl.textContent=`已保存 ${items.length} / ${maxHistory} 条（同模型共享存储）`;
  if(!items.length){
    listEl.innerHTML='<div class="history-empty">还没有保存过任何历史项目或快照。<br>上传参考图、导入模型或修改提示词后会自动存入历史，也可点击上方「存为新快照」。</div>';
    return;
  }
  listEl.innerHTML=items.map(item=>{
    const isCurrent=item.id===activeKey;
    const isSnapshot=item.kind==='snapshot';
    let thumbHtml=I(item.modelName?'cube':'image',22);
    if(item.thumbBlob){
      const url=URL.createObjectURL(item.thumbBlob);
      historyObjectUrls.push(url);
      thumbHtml=`<img src="${url}" alt="${escapeHTML(item.title)}">`;
    }
    const metaParts=[
      item.savedAt,
      item.modelName?`模型：${item.modelName}`:'无 3D 模型',
      `${item.layerCount} 图层`,
      `${item.referenceCount} 参考图`,
    ];
    return `<div class="history-card${isCurrent?' current':''}" data-history-id="${escapeHTML(item.id)}">
      <div class="history-thumb">${thumbHtml}</div>
      <div class="history-info">
        <div class="history-title-row">
          <span class="history-title" title="${escapeHTML(item.title)}">${escapeHTML(item.title)}</span>
          <div class="history-badges">
            ${isCurrent?'<span class="history-badge active">当前</span>':''}
            ${isSnapshot?'<span class="history-badge snapshot">快照</span>':''}
          </div>
        </div>
        <div class="history-meta">${metaParts.map(t=>`<span>${escapeHTML(t)}</span>`).join('')}</div>
        ${item.prompt?`<div class="history-prompt" title="${escapeHTML(item.prompt)}">要求：${escapeHTML(item.prompt)}</div>`:''}
      </div>
      <div class="history-actions">
        <button type="button" class="primary" data-hist-load="${escapeHTML(item.id)}">${isCurrent?'重新加载':'打开回档'}</button>
        <button type="button" data-hist-rename="${escapeHTML(item.id)}" title="重命名存档">改名</button>
        <button type="button" class="danger" data-hist-del="${escapeHTML(item.id)}" title="删除这条存档">删除</button>
      </div>
    </div>`;
  }).join('');

  $$('[data-hist-load]').forEach(btn=>btn.onclick=async()=>{
    const id=btn.dataset.histLoad;
    if(id!==currentProjectId&&hasWorkspaceContent()){
      clearTimeout(draftTimer);draftTimer=null;
      await saveDraftNow();
    }
    const loaded=await projectStore.loadSnapshot(id);
    if(!loaded)return toast('该历史存档已不存在。',true);
    await runTask('正在加载历史存档…',async()=>{
      await applyLoadedSnapshot(loaded);
      closeHistoryModal();
      toast(`已切换到存档「${loaded.meta.title||'未命名'}」。`);
    });
  });

  $$('[data-hist-rename]').forEach(btn=>btn.onclick=async()=>{
    const id=btn.dataset.histRename;
    const item=items.find(x=>x.id===id);
    const next=prompt('请输入新的存档名称：',item?.title||'');
    if(!next||!next.trim()||next.trim()===item?.title)return;
    await projectStore.renameHistory(id,next.trim());
    if(id===currentProjectId)currentProjectTitle=next.trim();
    await renderHistoryModal();
    toast(`已重命名为「${next.trim()}」。`);
  });

  $$('[data-hist-del]').forEach(btn=>btn.onclick=async()=>{
    const id=btn.dataset.histDel;
    const item=items.find(x=>x.id===id);
    if(!confirm(t(`删除历史存档「${item?.title||'未命名'}」？\n（仅删除该记录，同模型其他快照会保留）`)))return;
    const res=await projectStore.deleteHistory(id);
    if(id===currentProjectId){currentProjectId=null;currentProjectTitle='';}
    updateHistoryBadge(res.count);
    await renderHistoryModal();
    toast('已删除该条历史存档。');
  });
}

$('#saveBadge').onclick=async()=>{
  clearTimeout(draftTimer);draftTimer=null;
  const res=await saveDraftNow();
  if(res)toast('当前进度已暂存到本地浏览器，刷新不会丢失。');
  else toast('当前工作区暂无可暂存的改动。');
};
$('#clearDraftBtn').onclick=async()=>{
  if(!confirm(t('确定清空浏览器本地保存的全部历史存档与草稿，并重置工作区吗？此操作无法撤销。')))return;
  clearTimeout(draftTimer);draftTimer=null;
  try{sessionStorage.removeItem('yingwen-restore-guard');}catch{}
  await projectStore.clearSnapshot();
  location.reload();
};
$('#historyBtn').onclick=async()=>{
  if(hasWorkspaceContent()&&!draftState.restoring){
    clearTimeout(draftTimer);draftTimer=null;
    await saveDraftNow();
  }
  $('#historyModal').classList.add('open');
  await renderHistoryModal();
};
$('#closeHistory').onclick=closeHistoryModal;
$('#historyModal').onclick=e=>{if(e.target===$('#historyModal'))closeHistoryModal();};
$('#saveSnapshotBtn').onclick=async()=>{
  if(!hasWorkspaceContent())return toast('当前工作区为空，请先导入模型、上传参考图或填写要求。',true);
  clearTimeout(draftTimer);draftTimer=null;
  const now=new Date();
  const base=resolveProjectTitle(currentProjectTitle);
  const stamp=`${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}:${String(now.getSeconds()).padStart(2,'0')}`;
  const title=`${base} · 快照 ${stamp}`;
  const snapId=crypto.randomUUID();
  const payload=buildDraftPayload({id:snapId,title,kind:'snapshot',now});
  await projectStore.saveSnapshot({...payload,makeActive:false});
  await renderHistoryModal();
  toast(`已存为新快照「${title}」，可随时点击回档。`);
};
$('#newBlankProjectBtn').onclick=async()=>{
  clearTimeout(draftTimer);draftTimer=null;
  if(hasWorkspaceContent())await saveDraftNow();
  draftState.restoring=true;
  leaveNormalBrush?.();
  leaveNormalMaskBrush?.();
  try{
    resetWorkspaceUI();
    currentProjectId=crypto.randomUUID();
    currentProjectTitle='';
    closeHistoryModal();
    toast('已新建空白工作区，之前的项目已保留在历史存档中。');
  }finally{draftState.restoring=false;}
};

$('#shortcutBtn').onclick=()=>$('#shortcutHelp').toggleAttribute('hidden');
let toastTimer, lastToastRaw='';
function toast(message,error=false){clearTimeout(toastTimer);lastToastRaw=String(message);const msg=t(lastToastRaw);$('#toastText').textContent=msg;$('#toast').classList.toggle('error',error);$('#toast').classList.add('show');$('#bottomStatus').textContent=msg;toastTimer=setTimeout(()=>$('#toast').classList.remove('show'),4500);}
function status(message){$('#sceneStatus').textContent=message;if(message!=='实时 3D 预览')$('#bottomStatus').textContent=message;}
const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let scene;
let uvMaskEditor=null, uvMaskSplitOpen=false, uvMaskRecordKey=null;
scene=createScene($('#viewport'),toast,()=>{refreshLayers();if(!draftState.restoring&&!bootPending)scheduleDraftSave(800);});
if(import.meta.env.DEV)window.__workbench={scene,state};
// Automation bridge: lets AI agents and scripts drive the workbench programmatically.
import('./automation.js').then(m=>m.startAutomation({scene,state,callScene,loadSource,toast,buildGenerationPrompt,buildUvRefinePrompt,currentModel,autoMatte,prepareNormal})).catch(e=>toast(`自动化接口初始化失败：${e.message}`,true));
const DIRTY_SCENE_METHODS=new Set(['project','applyUV','projectViews','generateNormal','overlayMicroNormal','paintNormal','clearNormalPaint','paintLayerMask','fillLayerMask','invertLayerMask','undoLayerMask','applyZonesToLayerMask','applyUvIslandToLayerMask','paintLayerMask2D','reprojectNormalLayer','rebuildUvNormalLayer','bakeShapeShade','applyUvRefine','bakeAOMap','computeZones','transferHires','smoothNormals','deleteLayer','setLayer']);
const EXPORT_SCENE_METHODS=new Set(['exportTexture','exportGLB']);
async function callScene(method,...args){if(typeof scene[method]!=='function')throw new Error('该操作尚未就绪，请稍后重试。');const res=await scene[method](...args);if(DIRTY_SCENE_METHODS.has(method)){sessionGuard.markDirty();scheduleDraftSave(500);}if(EXPORT_SCENE_METHODS.has(method)){sessionGuard.markExported();scheduleDraftSave(400);}return res;}
async function runTask(label,fn){if(state.busy)return;state.busy=true;status(label);$$('.generate-btn').forEach(b=>b.disabled=true);try{const result=await fn();refreshLayers();return result}catch(error){if(error.name==='AbortError')toast('已取消生成，视角已恢复可操作。');else toast(error.message||'操作失败，请重试。',true)}finally{state.busy=false;updateButtons();syncLock();status('实时 3D 预览');}}
function syncNormalToggleUI(){
  const on=!!$('#syncNormalOnProject')?.checked;
  if($('#syncNormalBody'))$('#syncNormalBody').hidden=!on;
}
function updateButtons(){if(typeof syncBrushUI==='function'&&$('#brushBox'))$('#brushBox').hidden=!state.source;if($('#syncNormalRow'))$('#syncNormalRow').hidden=!state.source||state.channel!=='color';syncNormalToggleUI();const uvMap=!!state.source&&!state.source.projectionSnapshot&&state.uvMatch>.7;$('#replaceUVBtn').classList.toggle('generate-btn',uvMap);$('#replaceUVBtn').classList.toggle('secondary-button',!uvMap);const box=$('.fine-tune');if(uvMap&&$('#replaceUVBtn').parentElement!==box.parentElement)box.before($('#replaceUVBtn'));else if(!uvMap&&$('#replaceUVBtn').parentElement!==box)box.append($('#replaceUVBtn'));$('#projectBtn').classList.toggle('secondary-generate',uvMap);$('#opacitySlider').disabled=!(scene?.getLayers?.()||[]).length;for(const id of ['projectBtn','replaceUVBtn','downloadSource'])$(`#${id}`).disabled=!state.source||state.busy;$('#projectBtn').title=state.source?'':'先生成或上传一张图片';$$('.generate-btn:not(#projectBtn)').forEach(b=>b.disabled=state.busy);$('#discardBtn').hidden=!state.source;$('#projectEmpty').hidden=!!state.source;$('#projectBtn').hidden=!state.source;$('#bannerProject').disabled=$('#unlockView').disabled=state.busy;
  if($('#discardBtn'))$('#discardBtn').textContent=state.source?.projected?'清空待投图片':'放弃这张结果';
  const hasSyncLayer=!!state.syncNormalLayerId&&(scene?.getLayers?.()||[]).some(l=>l.id===state.syncNormalLayerId);
  if($('#syncNormalQuick'))$('#syncNormalQuick').hidden=!(state.source?.projected&&state.channel==='color');
  if($('#jumpNormalAdjustBtn'))$('#jumpNormalAdjustBtn').hidden=!hasSyncLayer;
  if(typeof syncBrushUI==='function')syncBrushUI();
}
function applyServerConfig(c){state.serverConfig=c?.configured?c:null;state.useServerConfig=!!state.serverConfig;if(state.serverConfig){state.api.baseUrl=c.baseUrl;$('#apiBase').value=c.baseUrl;}
  const apiStatusText=state.serverConfig?`接口已连接 · ${c.source==='下载目录 .env'?'开发者配置':'本机已保存'}`:'未连接接口 · 点右上角「接口设置」';
  $('#apiStatus').textContent=state.serverConfig?'接口已连接':'未接 API';
  $('#apiStatus').title=apiStatusText;
  $('#apiState').textContent=state.serverConfig?`已连接：${c.baseUrl}（${c.source}）。要换密钥，直接填新的再保存。`:'还没有保存密钥。填一次即可，之后打开软件会自动连接。';
  $('#clearApi').hidden=!state.serverConfig||c.source==='下载目录 .env';}
function openAPI(){$('#apiKey').value='';$('#apiModal').classList.add('open');setTimeout(()=>$('#apiKey').focus(),50);}
function readDataURL(file){return new Promise((resolve,reject)=>{if(!file?.type.startsWith('image/'))return reject(Error('请选择 PNG、JPG 或 WebP 图片。'));if(file.size>500*1024*1024)return reject(Error('图片超过 500 MB，请先压缩。'));const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error('图片读取失败。'));reader.readAsDataURL(file);});}
async function loadSource(url,name='生成图片',projectionSnapshot=null,generation=null,{skipSave=false,silent=false,blobKey=null}={}){state.uvMatch=projectionSnapshot?0:await (scene.uvMatchScore?.(url,name)||0);const image=new Image();image.src=url;await image.decode();state.source={url,rawUrl:url,name,projectionSnapshot,generation,projected:false,width:image.naturalWidth,height:image.naturalHeight,blobKey:blobKey||`pending:${state.channel}:${crypto.randomUUID()}`};state.sources[state.channel]=state.source;await callScene('setTexture',url,{channel:state.channel,name});if(!skipSave)state.syncNormalLayerId=null;const sp=$('#sourcePreview');sp.classList.add('has-image');sp.innerHTML='<img alt="待投射贴图"><span class="preview-zoom-tip">点击看全图</span>';sp.querySelector('img').src=url;$('#overlayImage').src=url;resetBrush();$('#sourceMeta').textContent=`${name}${projectionSnapshot?' · 已锁定生成视角':''}`;$('#downloadSource').disabled=false;if(projectionSnapshot)callScene('lockView',projectionSnapshot);syncLock();$('#projectionOverlay').classList.add('visible');$('#overlayToggle').classList.add('active');updateOverlay();updateSizeFacts();updateButtons();if(!generation&&!silent)toast(state.uvMatch>.7?`这张图和模型 UV 吻合（${Math.round(state.uvMatch*100)}%），已把「直接替换」设为主按钮。`:'图片已加载，转到对应角度后投射。');if(!skipSave)scheduleDraftSave(500);}
// Three independent numbers: what we asked for, what the provider really returned, what the UV bake will be.
function updateSizeFacts(){const src=state.source;$('#sizeFacts').hidden=!src;if(!src)return;const g=src.generation;$('#factRequested').textContent=g?.requestedSize||'—（上传图片）';const native=g?.requestedSize&&/^\d+x\d+$/.test(g.requestedSize)&&g.requestedSize!==`${src.width}x${src.height}`;$('#factActual').textContent=`${src.width} × ${src.height}${native?' · 与请求不符':''}`;$('#factActual').classList.toggle('warn',!!native);const bake=state.size;$('#factBake').textContent=`${bake} × ${bake}${src.width<bake?` · 由 ${src.width}px 图片投射，非原生细节`:''}`;if(g?.matte)$('#factActual').textContent+=g.matte.nativeAlpha?` · 透明 PNG (${(g.matte.removed*100).toFixed(0)}% 透明)`:` · 已抠底 ${(g.matte.removed*100).toFixed(0)}%`;if(g?.align?.applied)$('#factActual').textContent+=` · 自动对齐 ${Math.round(g.align.beforeIoU*100)}%→${Math.round(g.align.afterIoU*100)}%`;$('#factTime').textContent=g?.timing?`${(g.timing.totalMs/1000).toFixed(1)} 秒${g.timing.upstreamMs?`（服务商 ${(g.timing.upstreamMs/1000).toFixed(1)} 秒）`:''}${g.timing.retries?` · 重试 ${g.timing.retries} 次`:''}`:'—';}
function syncLock(){
  const locked=!!scene?.isViewLocked?.();
  const waitingRelay=!!(state.webRelay&&!state.webRelay.applied&&locked);
  $('#lockBanner').hidden=!locked;
  $('#lockBannerText').textContent=waitingRelay?'🔒 接力视角已锁定（等待粘贴回图）':'🔒 生成视角已锁定';
  $('#bannerRelay').hidden=!waitingRelay;
  $('#bannerProject').hidden=waitingRelay;
  $('#fitBtn').disabled=locked;
  $$('[data-projection]').forEach(b=>b.disabled=locked);
  $('#zoomIn').disabled=$('#zoomOut').disabled=locked;
}
function updateFrame(){const f=scene?.getFrameRect?.();if(!f)return;Object.assign($('#generationFrame').style,{left:f.x+'px',top:f.y+'px',width:f.size+'px',height:f.size+'px'});Object.assign($('#projectionOverlay').style,{inset:'auto',left:f.x+'px',top:f.y+'px',width:f.size+'px',height:f.size+'px'});}
function updateMemoryNote(){const e=scene?.memoryEstimate?.(state.size);$('#memoryNote').textContent=e&&state.size>=8192?`· 每张约 ${e.perCanvasMB} MB，烘焙峰值约 ${e.bakePeakMB} MB`:'';}
// ── Brush mask ──
let brush=null;
function resetBrush(){brush?.destroy();brush=null;$('#brushToggle').checked=false;$('#brushTools').hidden=true;$('#projectionOverlay').classList.remove('brushing');syncBrushUI();}
function ensureBrush(){if(!brush)brush=createBrushMask({overlay:$('#projectionOverlay'),image:$('#overlayImage'),onChange:syncBrushUI});return brush;}
function syncBrushUI(){$('#brushBox').hidden=!state.source;const st=brush?.state;
  if(st){$('#brushPaint').classList.toggle('active',st.mode==='paint');$('#brushErase').classList.toggle('active',st.mode==='erase');$('#brushSize').value=Math.round(st.size);$('#brushSizeValue').textContent=Math.round(st.size);}
  $('#brushCover').textContent=brush&&brush.isActive()?`投射 ${Math.round(brush.coverage()*100)}%`:'';
  const projected=!!state.source?.projected;
  const actionLabel=brush&&brush.isActive()?(projected?'重新投射涂选的部分':'投射涂选的部分'):(projected?'重新投射当前图':'投射并烘焙到 UV');
  $('#projectBtn').lastChild.textContent=actionLabel;
}
function updateOverlay(){$('#overlayImage').style.opacity=Number($('#overlayOpacitySlider').value)/100;const scale=Number($('#scaleSlider').value)/100,x=Number($('#offsetXSlider').value),y=Number($('#offsetYSlider').value),angle=Number($('#rotationSlider').value);$('#projectionOverlay').style.transform=`translate(${x}%,${-y}%)`;$('#overlayImage').style.transform=`scale(${scale}) rotate(${-angle}deg)`;}
function refreshLayers(){if(typeof scene?.getLayers!=='function')return;const layers=scene.getLayers()||[];if(!layers.some(l=>l.id===state.selected))state.selected=layers.at(-1)?.id??null;$('#layerCount').textContent=layers.length;$('#layerList').innerHTML=layers.length?layers.slice().reverse().map(l=>`<div class="layer-item ${l.id===state.selected?'selected':''}" data-layer="${escapeHTML(l.id)}"><button class="layer-eye" data-eye="${escapeHTML(l.id)}" title="切换图层显隐">${I(l.visible===false?'eyeOff':'eye',15)}</button><button type="button" class="layer-thumb ${l.thumbnail?'has-image':''}" data-layer-preview="${escapeHTML(l.id)}" title="点击放大查看映射内容">${l.thumbnail?`<img src="${l.thumbnail}" alt="${escapeHTML(l.name||'贴图图层')}">`:I(l.channel==='normal'?'layers':l.channel==='emissive'?'wand':'image',16)}</button><div class="layer-copy"><strong>${escapeHTML(l.name||'贴图图层')}</strong><span>${l.channel==='normal'?'法线':l.channel==='emissive'?'自发光':'基础颜色'} · ${Math.round((l.opacity??1)*100)}%</span></div></div>`).join(''):'<div class="empty-layers">投射或替换贴图后，图层会出现在这里。</div>';$$('[data-layer]').forEach(el=>{const layer=layers.find(l=>String(l.id)===el.dataset.layer);el.onclick=e=>{if(e.target.closest('[data-eye],[data-layer-preview]'))return;state.selected=layer.id;refreshLayers()};el.querySelector('[data-eye]').onclick=async()=>{await callScene('setLayer',layer.id,{visible:layer.visible===false});refreshLayers()};el.querySelector('[data-layer-preview]').onclick=()=>{const preview=scene.getLayerPreview?.(layer.id,{size:1024});if(!preview)return;const chText=layer.channel==='normal'?'法线':layer.channel==='emissive'?'自发光':'基础颜色';openLightbox({kicker:`图层映射预览 · ${chText}`,title:preview.name,src:preview.sourceUrl,uvSrc:preview.uvUrl,defaultTab:'uv',meta:preview.hasSource?'可点击右上角切换对比「投射源图」与「UV 映射结果」':'当前显示该图层全部材质合并后的 UV 映射结果'});};});const selected=layers.find(l=>l.id===state.selected);$('#opacitySlider').disabled=!selected;$('#opacitySlider').value=Math.round((selected?.opacity??1)*100);$('#opacityValue').textContent=$('#opacitySlider').value+'%';$('#deleteLayer').disabled=!selected;if(typeof syncLayerNormalInspector==='function')syncLayerNormalInspector();if(typeof syncAllRangeFills==='function')syncAllRangeFills();}
function activateWithin(selector,button){$$(selector).forEach(b=>b.classList.toggle('active',b===button));}
$$('[data-channel]').forEach(button=>button.onclick=async()=>{if(state.busy)return;const prev=state.channel;state.channel=button.dataset.channel;activateWithin('[data-channel]',button);$('.app-shell')?.setAttribute('data-channel',state.channel);
  state.webRelay=null;$('#webRelayModal')?.classList.remove('open');
  leaveNormalBrush();
  leaveNormalMaskBrush?.();
  if(state.channel!=='normal')closeUvMaskSplit();
  if(state.channel==='roughness'||state.channel==='metalness'){enterOrmMode(state.channel);return;}if(prev==='roughness'||prev==='metalness')leaveOrmMode();callScene('unlockView');syncLock();$('#generateLabel').textContent=state.channel==='normal'?'生成当前视角法线':state.channel==='emissive'?'生成当前视角自发光':'生成当前视角贴图';$('#channelLabel').textContent=state.channel==='normal'?'法线贴图':state.channel==='emissive'?'自发光':'基础颜色';$('#emissiveRow').hidden=state.channel!=='emissive';$('#normalSection').hidden=state.channel!=='normal';$('#normalSpaceRow').hidden=state.channel!=='normal';if(state.channel==='normal')syncNormalModeUI({rerenderRelay:false});$('#projectionHint').textContent=state.channel==='normal'?'局部高度/法线 PNG 可按当前视角投射，支持画笔涂选并用 RNM 叠回原法线。已有 UV 法线可直接替换。':'只烘焙当前视角可见表面。转动模型后可继续投射。';const savedSource=state.sources[state.channel];state.source=savedSource;if(savedSource){await loadSource(savedSource.url,savedSource.name,savedSource.projectionSnapshot,savedSource.generation,{skipSave:true,silent:true,blobKey:savedSource.blobKey});}else{$('#sourcePreview').classList.remove('has-image');$('#sourcePreview').innerHTML='<button id="sourceEmptyAgain" type="button">上传 PNG / JPG</button>';$('#sourceEmptyAgain').onclick=()=>$('#textureInput').click();$('#sourceMeta').textContent='此通道尚未加载图片';$('#projectionOverlay').classList.remove('visible');$('#overlayToggle').classList.remove('active');}updateButtons();scheduleDraftSave(400);});
$$('[data-generation]').forEach(button=>button.onclick=()=>{state.mode=button.dataset.generation;activateWithin('[data-generation]',button);$('#generationHint').hidden=state.mode==='edits';$('#generationHint').textContent='不使用模型视角，只按补充要求生成；结果通常无法对齐模型。';scheduleDraftSave(400);});
$('#resolutionSelect').onchange=e=>{const size=Number(e.target.value),limits=scene.getGpuLimits?.(),max=limits&&Math.min(limits.maxTextureSize,limits.maxRenderbufferSize,limits.maxViewport);if(max&&size>max){e.target.value=String(state.size);return toast(`当前显卡最大支持 ${max}×${max}，不能使用 ${size}。`,true);}state.size=size;$('#canvasSize').textContent=`${state.size} × ${state.size}`;updateMemoryNote();updateSizeFacts();if(size>=8192)toast('已切换到 8K UV。生成图片仍是服务商返回的实际尺寸，8K 只提高烘焙和导出精度。');scheduleDraftSave(400);};
$('#apiSettings').onclick=openAPI;$('#closeApi').onclick=()=>$('#apiModal').classList.remove('open');$('#saveApi').onclick=async()=>{const baseUrl=$('#apiBase').value.trim(),apiKey=$('#apiKey').value.trim();try{const url=new URL(baseUrl);if(!['http:','https:'].includes(url.protocol))throw Error();}catch{return toast('请填写完整的 http 或 https 接口地址。',true)}
  if(!apiKey)return toast('请粘贴 API 密钥。',true);$('#saveApi').disabled=true;
  try{const r=await fetch('/api/config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({baseUrl,apiKey})});const j=await r.json();if(!r.ok)throw Error(j.error||'保存失败');$('#apiKey').value='';applyServerConfig(j);$('#apiModal').classList.remove('open');await refreshModels();toast('密钥已保存到本机，已连接接口。');}
  catch(e){toast(e.message,true);}finally{$('#saveApi').disabled=false;}};
$('#clearApi').onclick=async()=>{if(!confirm(t('清除这台电脑上保存的密钥？')))return;await fetch('/api/config',{method:'DELETE'});applyServerConfig({configured:false});toast('已清除本机保存的密钥。');};
$('#clearPrompt').onclick=()=>{$('#promptInput').value='';$('#promptInput').focus();scheduleDraftSave(400);};
$('#promptInput').addEventListener('input',()=>scheduleDraftSave(900));
$('#apiSize').addEventListener('change',()=>scheduleDraftSave(400));
// ── 多参考图管理与通用图片高清灯箱 ────────────────────────────────────────────
const MAX_REFERENCES=8;
const REF_ROLES=[['auto','通用'],['front','正面'],['back','背面'],['left','左侧'],['right','右侧'],['detail','细节'],['material','材质']];
const REF_ROLE_MAP=Object.fromEntries(REF_ROLES);
function guessRefRole(name=''){
  const n=String(name).toLowerCase();
  if(/back|rear|后|背/.test(n))return 'back';
  if(/front|face|正/.test(n))return 'front';
  if(/left|左/.test(n))return 'left';
  if(/right|右/.test(n))return 'right';
  if(/detail|close|macro|细节|特写|局部/.test(n))return 'detail';
  if(/mat|tex|fabric|armor|材质|纹理|花纹/.test(n))return 'material';
  return 'auto';
}
const hasReferences=()=>state.references.length>0||Boolean(state.reference);
function getReferences(){
  return state.references.length?state.references:(state.reference?[{id:'__single',name:'参考图',dataUrl:state.reference,role:'auto'}]:[]);
}
/**
 * 获取当前选中的主参考图对象，若未选中或已移除则回退到第一张。
 */
function getActiveReference(){
  const refs=getReferences();
  if(!refs.length)return null;
  return refs.find(r=>r.id===state.activeRefId)||refs[0];
}
/**
 * 根据「主看此图 / 仅看此图」模式与六面视角，决定实际发送给模型的参考图列表（下标 0 为主参考）。
 */
function resolveRefsForView(view=''){
  return selectReferencesForView(getReferences(),{activeRefId:state.activeRefId,refOnlyActive:state.refOnlyActive,view});
}
function buildRefRequest(refs){
  return refs?.length?{reference:refs[0].dataUrl,references:refs.map(r=>r.dataUrl)}:{};
}
const lightboxState={sourceUrl:null,uvUrl:null};
function setLightboxView(mode){
  const src=mode==='uv'&&lightboxState.uvUrl?lightboxState.uvUrl:(lightboxState.sourceUrl||lightboxState.uvUrl||'');
  $('#lightboxImg').src=src;
  $$('[data-lb-view]').forEach(b=>b.classList.toggle('active',b.dataset.lbView===mode));
}
function openLightbox({kicker='图片预览',title='图片详情',src=null,uvSrc=null,defaultTab='source',meta=''}={}){
  lightboxState.sourceUrl=src||null;
  lightboxState.uvUrl=uvSrc||null;
  $('#lightboxKicker').textContent=kicker;
  $('#lightboxTitle').textContent=title;
  $('#lightboxMeta').textContent=meta;
  const both=Boolean(lightboxState.sourceUrl&&lightboxState.uvUrl);
  $('#lightboxTabs').hidden=!both;
  const initial=both?(defaultTab==='uv'?'uv':'source'):(lightboxState.uvUrl&&!lightboxState.sourceUrl?'uv':'source');
  setLightboxView(initial);
  $('#imageLightbox').classList.add('open');
}
$$('[data-lb-view]').forEach(b=>b.onclick=()=>setLightboxView(b.dataset.lbView));
$('#closeLightbox').onclick=()=>$('#imageLightbox').classList.remove('open');

function syncPrimaryReference(){
  const active=getActiveReference();
  state.activeRefId=active&&active.id!=='__single'?active.id:null;
  state.reference=active?.dataUrl||null;
}
function renderReferences(){
  syncPrimaryReference();
  const list=state.references, count=list.length;
  $('#refCount').textContent=`${count}/${MAX_REFERENCES}`;
  $('#refDrop').hidden=count>0;
  $('#refPreview').hidden=count===0;
  $('#refActiveBar').hidden=count===0;
  $('#refAddBtn').hidden=count===0||count>=MAX_REFERENCES;
  $('#refClearBtn').hidden=count===0;
  if(!count){$('#refPreview').innerHTML='';return;}
  const active=getActiveReference()||list[0];
  const activeIdx=Math.max(0,list.findIndex(r=>r.id===active.id));
  const activeRoleLabel=REF_ROLE_MAP[active.role]||'通用';
  $('#refActiveLabel').textContent=`#${activeIdx+1} ${activeRoleLabel}`;
  $('#refModeAll').classList.toggle('active',!state.refOnlyActive);
  $('#refModeOnly').classList.toggle('active',state.refOnlyActive);
  const refHintText=state.refOnlyActive
    ?`仅看此图：当前仅发送 #${activeIdx+1}（${activeRoleLabel}）给 AI，其余暂不发送`
    :(count>1?`主看此图：以 #${activeIdx+1}（${activeRoleLabel}）为主，同时综合其余 ${count-1} 张`:'点选缩略图切换主参考（悬浮右下角放大全图）');
  $('#refActiveHint').textContent=refHintText;
  $('#refActiveHint').title=refHintText;
  const cards=list.map((item,idx)=>{
    const isActive=item.id===active.id;
    return `<div class="ref-card${isActive?' active':''}" data-ref-id="${escapeHTML(item.id)}"><div class="ref-thumb" data-ref-select="${escapeHTML(item.id)}" title="点击设为当前主参考图"><img src="${item.dataUrl}" alt="${escapeHTML(item.name||`参考图 ${idx+1}`)}"><span class="ref-idx">${isActive?`★${idx+1}`:`#${idx+1}`}</span><button type="button" class="ref-del" data-ref-del="${escapeHTML(item.id)}" title="移除这张参考图">×</button><button type="button" class="ref-zoom" data-ref-zoom="${escapeHTML(item.id)}" title="放大查看全图">放大</button></div><select class="ref-role" data-ref-role="${escapeHTML(item.id)}" aria-label="第 ${idx+1} 张参考图用途">${REF_ROLES.map(([val,label])=>`<option value="${val}" ${item.role===val?'selected':''}>${label}</option>`).join('')}</select></div>`;
  }).join('');
  $('#refPreview').innerHTML=cards;
  $$('[data-ref-select]').forEach(el=>el.onclick=e=>{
    if(e.target.closest('[data-ref-del],[data-ref-zoom]'))return;
    state.activeRefId=el.dataset.refSelect;
    renderReferences();
  });
  $$('[data-ref-zoom]').forEach(btn=>btn.onclick=e=>{
    e.stopPropagation();
    const idx=state.references.findIndex(x=>x.id===btn.dataset.refZoom);
    const item=state.references[idx];if(!item)return;
    openLightbox({kicker:`参考图片 #${idx+1}${item.id===state.activeRefId?' · 当前主参考':''}`,title:item.name||`参考图片 ${idx+1}`,src:item.dataUrl,meta:`用途标注：${REF_ROLE_MAP[item.role]||'通用'}`});
  });
  $$('[data-ref-del]').forEach(btn=>btn.onclick=e=>{
    e.stopPropagation();
    state.references=state.references.filter(x=>x.id!==btn.dataset.refDel);
    renderReferences();
  });
  $$('[data-ref-role]').forEach(sel=>sel.onchange=()=>{
    const item=state.references.find(x=>x.id===sel.dataset.refRole);
    if(item){item.role=sel.value;if(item.id===state.activeRefId)renderReferences();else scheduleDraftSave(400);}
  });
  if(!draftState.restoring&&!bootPending)scheduleDraftSave(400);
}
async function addReferenceFiles(fileList){
  const files=[...(fileList||[])].filter(f=>f?.type?.startsWith('image/'));
  if(!files.length)throw Error('请选择 PNG、JPG 或 WebP 图片。');
  const space=MAX_REFERENCES-state.references.length;
  if(space<=0){toast(`参考图片最多支持 ${MAX_REFERENCES} 张，请先移除不需要的参考图。`,true);return 0;}
  const picked=files.slice(0,space);
  const loaded=await Promise.all(picked.map(async f=>({id:crypto.randomUUID(),name:f.name,role:guessRefRole(f.name),dataUrl:await readDataURL(f)})));
  state.references.push(...loaded);
  if(!state.activeRefId&&loaded[0])state.activeRefId=loaded[0].id;
  renderReferences();
  if(files.length>space)toast(`参考图片最多支持 ${MAX_REFERENCES} 张，已添加前 ${space} 张。`,true);
  return loaded.length;
}
renderReferences();
$('#refDrop').onclick=()=>$('#refInput').click();
$('#refAddBtn').onclick=()=>$('#refInput').click();
$('#refClearBtn').onclick=()=>{state.references=[];state.activeRefId=null;renderReferences();};
$('#refModeAll').onclick=()=>{state.refOnlyActive=false;renderReferences();};
$('#refModeOnly').onclick=()=>{state.refOnlyActive=true;renderReferences();};
$('#refInput').onchange=async e=>{try{if(e.target.files?.length)await addReferenceFiles(e.target.files);}catch(error){toast(error.message,true);}finally{e.target.value='';}};
for(const zone of [$('#refDrop'),$('#refPreview')]){
  zone.ondragover=e=>{if([...(e.dataTransfer?.items||[])].some(i=>i.kind==='file')){e.preventDefault();zone.classList.add('dragging');}};
  zone.ondragleave=e=>{if(e.target===zone||!zone.contains(e.relatedTarget))zone.classList.remove('dragging');};
  zone.ondrop=async e=>{e.preventDefault();zone.classList.remove('dragging');try{if(e.dataTransfer?.files?.length)await addReferenceFiles(e.dataTransfer.files);}catch(err){toast(err.message,true);}};
}

function loadUploadedTextureFile(file){
  if(!file)return;
  runTask('正在加载图片…',async()=>{
    const dataUrl=await readDataURL(file);
    if(state.channel==='normal'&&state.normalMode==='height'&&!(await looksLikeTangentNormalUrl(dataUrl))){
      const snap=scene?.isViewLocked?.()?(state.webRelay?.snapshot||state.source?.projectionSnapshot||null):null;
      const matted=await prepareHeightNormal(dataUrl,snap,{closeup:!!$('#closeupToggle')?.checked});
      const generation={
        model:`本地高度图（${file.name}）`,
        requestedSize:'—（上传高度图）',
        timing:null,
        matte:matted.matte,
        align:matted.align,
        original:matted.original,
        alignedHeightUrl:matted.alignedHeightUrl,
        heightMaskUrl:matted.heightMaskUrl,
        isHeightMap:true,
        normalDetail:true,
      };
      await loadSource(matted.image,`${file.name} · 多频法线`,snap,generation);
      $('#normalSpace').value='tangent';
      $('#normalBlend').checked=true;
      toast('已将上传高度图合成为切线空间多频法线，可调节右侧滑块实时微调或用画笔局部投射。');
      return;
    }
    await loadSource(dataUrl,file.name);
  });
}
$('#uploadTexture').onclick=()=>$('#textureInput').click();$('#sourceEmpty').onclick=()=>$('#textureInput').click();$('#textureInput').onchange=e=>{const file=e.target.files?.[0];e.target.value='';loadUploadedTextureFile(file);};
$('#sourcePreview').onclick=e=>{if(state.source?.url&&!e.target.closest('button'))openLightbox({kicker:'待投射图片 · 完整视图',title:state.source.name,src:state.source.url,meta:`实际分辨率：${state.source.width} × ${state.source.height} px`});};
$('#sourcePreview').ondragover=e=>{e.preventDefault();e.currentTarget.classList.add('dragging');};$('#sourcePreview').ondragleave=e=>{const box=e.currentTarget;if(e.target===box||!box.contains(e.relatedTarget))box.classList.remove('dragging');};$('#sourcePreview').ondrop=e=>{e.preventDefault();e.currentTarget.classList.remove('dragging');loadUploadedTextureFile(e.dataTransfer.files[0]);};
async function loadModelFileToWorkspace(file, { mhJobId = null, successMessage = '模型已导入。' } = {}) {
  clearTimeout(draftTimer);draftTimer=null;
  if(state.modelLoaded&&hasWorkspaceContent())await saveDraftNow();
  if(await callScene('loadFile',file)!==false){
    currentProjectId=crypto.randomUUID();
    currentProjectTitle=file.name.replace(/\.[^.]+$/,'');
    restoredPartKeys.clear();state.sources={color:null,normal:null,emissive:null};leaveNormalBrush();leaveNormalMaskBrush?.();discardSource({skipSave:true});
    state.modelLoaded=true;state.multi=null;renderFaceGrid();setCompare(false);setWireframe(false);updateMeshStats();sessionGuard.reset();
    $('#orientBox').hidden=false;renderAssembly();$('#projectName').setAttribute('data-no-i18n','1');$('#projectName').textContent=currentProjectTitle;$('#modelLabel').setAttribute('data-no-i18n','1');$('#modelLabel').textContent=file.name;state.selected=null;
    if(mhJobId)mhPanel?.setActiveJobId?.(mhJobId);
    else mhPanel?.clearActiveJob?.();
    toast(successMessage);scheduleDraftSave(250);
  }
}
$('#modelInput').onchange=e=>{if(state.busy)return;const file=e.target.files?.[0];if(!file)return;if(file.size>500*1024*1024)return toast('模型超过 500 MB，请先简化后再导入。',true);runTask('正在导入模型…',()=>loadModelFileToWorkspace(file));};
$('#rotLeftBtn').onclick=()=>{try{scene.rotateModelY(-90);toast('模型已逆时针旋转 90°。');scheduleDraftSave(400);}catch(e){toast(e.message,true);}};
$('#rotRightBtn').onclick=()=>{try{scene.rotateModelY(90);toast('模型已顺时针旋转 90°。');scheduleDraftSave(400);}catch(e){toast(e.message,true);}};
$('#setFrontBtn').onclick=()=>{try{scene.setCurrentAsFront();toast('已将当前视角设为模型正面。');scheduleDraftSave(400);}catch(e){toast(e.message,true);}};
$$('#orientDiagRow [data-quick-view]').forEach(btn=>btn.onclick=()=>{
  try{
    needModel();
    callScene('unlockView');syncLock();
    const v=btn.dataset.quickView;
    scene.viewFrom(v);
    const label=v==='front'?'正视':(FACE_NAMES[v]||v);
    toast(`已切到「${label}」视角，可补图或做斜 45° 免 API 接力。`);
  }catch(e){toast(e.message,true);}
});
$$('#grazingGuardPills [data-grazing-guard]').forEach(btn=>btn.onclick=()=>{
  const id=btn.dataset.grazingGuard;
  if(!GRAZING_GUARD_PRESETS[id])return;
  state.grazingGuard=id;
  $$('#grazingGuardPills [data-grazing-guard]').forEach(b=>b.classList.toggle('active',b.dataset.grazingGuard===id));
});
// ── 分件拼装：追加部件、实时调比例/位置/朝向与贴顶对齐 ──
let selectedAssemblyId=null;
function syncAssemblySliders(){
  const parts=(scene.getAssemblyParts?.()||[]).filter(p=>!p.isMain);
  const cur=parts.find(p=>p.id===selectedAssemblyId)||parts.at(-1)||null;
  selectedAssemblyId=cur?.id||null;
  $('#assemblyBox').hidden=!cur;
  if(!cur)return;
  $('#assemblySelect').value=cur.id;
  $('#asmScale').value=Math.round(cur.scale*100);$('#asmScaleOut').textContent=`${Math.round(cur.scale*100)}%`;
  $('#asmScaleZ').value=Math.round((cur.scaleZ??1)*100);$('#asmScaleZOut').textContent=`${Math.round((cur.scaleZ??1)*100)}%`;
  $('#asmY').value=Math.round(cur.y*100);$('#asmYOut').textContent=cur.y.toFixed(2);
  $('#asmX').value=Math.round(cur.x*100);$('#asmXOut').textContent=cur.x.toFixed(2);
  $('#asmZ').value=Math.round(cur.z*100);$('#asmZOut').textContent=cur.z.toFixed(2);
  $('#asmRot').value=Math.round(cur.rotY);$('#asmRotOut').textContent=`${Math.round(cur.rotY)}°`;
  $('#asmRotX').value=Math.round(cur.rotX??0);$('#asmRotXOut').textContent=`${Math.round(cur.rotX??0)}°`;
  $('#asmRotZ').value=Math.round(cur.rotZ??0);$('#asmRotZOut').textContent=`${Math.round(cur.rotZ??0)}°`;
  $('#asmTrim').value=Math.round((cur.trimBottom??0)*100);$('#asmTrimOut').textContent=`${Math.round((cur.trimBottom??0)*100)}%`;
}
function renderAssembly(){
  const parts=(scene.getAssemblyParts?.()||[]).filter(p=>!p.isMain);
  $('#assemblySelect').innerHTML=parts.map(p=>`<option value="${escapeHTML(p.id)}">${escapeHTML(p.name)}</option>`).join('');
  syncAssemblySliders();
}
$('#appendModelBtn').onclick=()=>state.modelLoaded?$('#appendModelInput').click():toast('请先导入主模型。',true);
$('#appendModelInput').onchange=e=>{const f=e.target.files?.[0];e.target.value='';if(!f||state.busy)return;runTask('正在追加拼装部件…',async()=>{const id=await callScene('appendFile',f);if(id){selectedAssemblyId=typeof id==='string'?id:null;renderAssembly();renderParts();updateMeshStats();sessionGuard.markDirty();scheduleDraftSave(300);}});};
$('#assemblySelect').onchange=e=>{selectedAssemblyId=e.target.value;syncAssemblySliders();};
const bindAsm=(sel,key,scale,fmt)=>$(sel).oninput=e=>{if(!selectedAssemblyId)return;const v=Number(e.target.value)/scale;scene.setAssemblyTransform(selectedAssemblyId,{[key]:v});$(sel+'Out').textContent=fmt(v);sessionGuard.markDirty();scheduleDraftSave(800);};
bindAsm('#asmScale','scale',100,v=>`${Math.round(v*100)}%`);
bindAsm('#asmScaleZ','scaleZ',100,v=>`${Math.round(v*100)}%`);
bindAsm('#asmY','y',100,v=>v.toFixed(2));
bindAsm('#asmX','x',100,v=>v.toFixed(2));
bindAsm('#asmZ','z',100,v=>v.toFixed(2));
bindAsm('#asmRot','rotY',1,v=>`${Math.round(v)}°`);
bindAsm('#asmRotX','rotX',1,v=>`${Math.round(v)}°`);
bindAsm('#asmRotZ','rotZ',1,v=>`${Math.round(v)}°`);
bindAsm('#asmTrim','trimBottom',100,v=>`${Math.round(v*100)}%`);
$$('#asmSockets [data-socket]').forEach(btn=>btn.onclick=()=>{if(!selectedAssemblyId)return;scene.snapAssemblyToSocket(selectedAssemblyId,btn.dataset.socket);syncAssemblySliders();sessionGuard.markDirty();scheduleDraftSave(400);});
$('#asmSnapTop').onclick=()=>{if(!selectedAssemblyId)return;scene.snapAssemblyToTop(selectedAssemblyId);syncAssemblySliders();sessionGuard.markDirty();scheduleDraftSave(400);toast('已贴齐主模型顶部，可继续微调比例和位置。');};
$('#asmMirror').onclick=()=>{if(!selectedAssemblyId)return;try{const id=scene.mirrorAssemblyPart(selectedAssemblyId);if(id){selectedAssemblyId=id;renderAssembly();renderParts();sessionGuard.markDirty();scheduleDraftSave(400);}}catch(e){toast(e.message,true);}};
$('#asmResetPos').onclick=()=>{if(!selectedAssemblyId)return;scene.setAssemblyTransform(selectedAssemblyId,{scale:1,scaleZ:1,trimBottom:0,x:0,y:1.35,z:0,rotX:0,rotY:0,rotZ:0});syncAssemblySliders();sessionGuard.markDirty();scheduleDraftSave(400);};
$('#assemblyRemove').onclick=()=>{if(!selectedAssemblyId||!confirm(t('移除当前选中的拼装部件？')))return;scene.removeAssemblyPart(selectedAssemblyId);selectedAssemblyId=null;renderAssembly();renderParts();updateMeshStats();sessionGuard.markDirty();scheduleDraftSave(400);toast('已移除该拼装部件。');};
const isFromColorHeight=(channel=state.channel)=>channel==='normal'&&state.normalMode==='height'&&!!$('#normalFromColorOnly')?.checked;
const setGenEngine=engine=>{
  const next=engine==='comfy'?'comfy':'cloud';
  state.genEngine=next;
  $$('#genEngineSeg [data-gen-engine]').forEach(b=>b.classList.toggle('active',b.dataset.genEngine===next));
  if($('#cloudGenWrap'))$('#cloudGenWrap').hidden=next==='comfy';
  if($('#comfyPanel'))$('#comfyPanel').hidden=next!=='comfy';
};
$$('#genEngineSeg [data-gen-engine]').forEach(btn=>btn.onclick=()=>setGenEngine(btn.dataset.genEngine));
$('#generateBtn').onclick=()=>{if(state.busy)return;if(!state.modelLoaded)return toast('请先导入模型。',true);if(!state.useServerConfig){openAPI();return toast('请先在「接口设置」里保存你的 API 密钥。');}const extra=$('#promptInput').value.trim();if(state.mode==='edits'&&state.channel==='color'&&!hasReferences())return toast('请先上传至少一张参考图片。',true);if(state.mode==='generations'&&!extra)return toast('纯文字生成需要填写补充要求。',true);state.webRelay=null;$('#webRelayModal')?.classList.remove('open');const closeup=$('#closeupToggle').checked,fromColorMap=isFromColorHeight(state.channel),tightOrtho=!closeup&&!!$('#tightOrthoToggle')?.checked,strictEditLock=!!$('#strictEditLockToggle')?.checked;runTask('正在调用图片 API…',async()=>{const requestedChannel=state.channel;const body={...state.api,model:$('#modelSelect').value==='__custom'?$('#customModel').value.trim():$('#modelSelect').value,useServerConfig:state.useServerConfig,prompt:extra,size:$('#apiSize').value.trim()||'auto',mode:state.mode};if(!body.model)throw Error('请先选择或输入图片模型。');let projectionSnapshot=null;
  // 先同步冻结并抓拍视角，再依据真实相机姿态计算角度锁与主参考顺序，彻底消除视角与提示词脱节。
  if(state.mode==='edits'){const useGuideShading=requestedChannel==='color'&&!fromColorMap;callScene('unlockView');projectionSnapshot=await callScene('captureForGeneration',{guideShading:useGuideShading,tightOrtho});if(closeup)projectionSnapshot.edgeFeather=.12;callScene('lockView',projectionSnapshot);syncLock();const cameraPose=projectionSnapshot?.cameraPose||null;const activeRefs=!fromColorMap?resolveRefsForView(cameraPose?.nearestView||''):[];body.prompt=buildGenerationPrompt({channel:requestedChannel,normalMode:state.normalMode,extra,view:'',cameraPose,guideShading:useGuideShading,closeup,tightOrtho,references:activeRefs,primaryIndex:0,fromColorMap});body.image=(requestedChannel==='normal'&&state.normalMode==='height'&&projectionSnapshot.mask)?projectionSnapshot.mask:projectionSnapshot.image;if(strictEditLock&&!(requestedChannel==='normal'&&state.normalMode==='height')&&projectionSnapshot.mask){const maskDataUrl=await buildOpenAIEditMaskDataUrl(projectionSnapshot.mask,{size:1024,dilatePx:2});if(maskDataUrl)body.mask=maskDataUrl;}if(strictEditLock&&/gpt-image/i.test(body.model))body.input_fidelity='high';Object.assign(body,buildRefRequest(activeRefs));}
  const controller=new AbortController();state.abort=controller;const started=performance.now();$('#cancelGenerate').hidden=false;
  const tickTimer=()=>{const sec=(performance.now()-started)/1000;$('#generateLabel').textContent=`生成中 ${sec.toFixed(0)} 秒…`;status(`正在调用 ${body.model} · ${sec.toFixed(0)} 秒`);};tickTimer();state.timer=setInterval(tickTimer,250);
  try{const response=await fetch('/api/generate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:controller.signal});const result=await response.json();if(!response.ok)throw Error(result.error?.message||result.error||`接口请求失败（${response.status}）`);if(!result.image)throw Error('接口没有返回可用图片。');
    const generation={model:body.model,requestedSize:result.requestedSize||body.size,timing:{...(result.timing||{}),totalMs:Math.round(performance.now()-started)}};
    if(state.channel!==requestedChannel)throw Error('生成期间切换了通道，结果已丢弃。');
    const matted=requestedChannel==='normal'?await prepareNormal(result.image,projectionSnapshot,{closeup}):await autoMatte(result.image,projectionSnapshot,requestedChannel,{closeup});
    Object.assign(generation,{matte:matted.matte,align:matted.align,original:matted.original,normalDetail:!!matted.detail,alignedHeightUrl:matted.alignedHeightUrl||null,heightMaskUrl:matted.heightMaskUrl||null,isHeightMap:!!matted.isHeightMap});
    const seq=++state.projSeq;
    const shotName=closeup?`局部细节 #${seq}`:(requestedChannel==='normal'?(matted.isHeightMap?`高度多频法线 #${seq}`:`当前视角法线 #${seq}`):requestedChannel==='emissive'?`当前视角自发光 #${seq}`:`当前视角颜色 #${seq}`);
    await loadSource(matted.image,shotName,projectionSnapshot,generation);for(const id of ['offsetX','offsetY','rotation'])$(`#${id}Slider`).value=0;$('#scaleSlider').value=100;for(const [k,v] of [['scale','100%'],['offsetX','0%'],['offsetY','0%'],['rotation','0°']])$(`#${k}Value`).textContent=v;updateOverlay();if(state.channel==='normal'&&projectionSnapshot){$('#normalSpace').value=matted.space||'view';if(matted.isHeightMap)$('#normalBlend').checked=true;}
    const w=state.source.width;toast(`${body.model} 用时 ${(generation.timing.totalMs/1000).toFixed(1)} 秒，实际 ${w}×${state.source.height}${generation.requestedSize!==`${w}x${state.source.height}`&&/x/.test(generation.requestedSize)?`（请求 ${generation.requestedSize}）`:''}。视角已锁定，确认对齐后点击投射。`,generation.requestedSize!==`${w}x${state.source.height}`&&/x/.test(generation.requestedSize));
  }catch(error){if(!state.source?.projectionSnapshot||state.source.projectionSnapshot!==projectionSnapshot)callScene('unlockView');throw error;}
  finally{clearInterval(state.timer);state.abort=null;$('#cancelGenerate').hidden=true;$('#generateLabel').textContent=state.channel==='normal'?'生成当前视角法线':state.channel==='emissive'?'生成当前视角自发光':'生成当前视角贴图';}});};
$('#closeupToggle').onchange=e=>{$('#closeupNote').hidden=!e.target.checked;$('#generateLabel').textContent=e.target.checked?'生成局部细节':(state.channel==='normal'?'生成当前视角法线':state.channel==='emissive'?'生成当前视角自发光':'生成当前视角贴图');scheduleDraftSave(400);};
$('#cancelGenerate').onclick=()=>state.abort?.abort();
function discardSource({skipSave=false}={}){state.webRelay=null;$('#webRelayModal')?.classList.remove('open');callScene('unlockView');state.source=null;state.sources[state.channel]=null;resetBrush();$('#sourcePreview').classList.remove('has-image');$('#sourcePreview').innerHTML='<button id="sourceEmptyAgain" type="button">上传 PNG / JPG</button>';$('#sourceEmptyAgain').onclick=()=>$('#textureInput').click();$('#sourceMeta').textContent='尚未加载图片';$('#downloadSource').disabled=true;$('#projectionOverlay').classList.remove('visible');$('#overlayToggle').classList.remove('active');syncLock();updateSizeFacts();updateButtons();if(!skipSave&&!draftState.restoring)scheduleDraftSave(400);}
$('#unlockView').onclick=$('#discardBtn').onclick=()=>{if(state.busy)return;if(state.webRelay&&!state.webRelay.applied&&!state.source){clearWebRelay({unlock:true});toast('已放弃网页接力，视角已解锁。');return;}if(state.source?.generation&&!confirm(t('放弃这张生成结果？放弃后需要重新生成。')))return;discardSource();toast('已放弃，视角可以自由转动了。');};
$('#bannerProject').onclick=()=>$('#projectBtn').click();

// ── 免 API 网页接力（单视角复制基准图/主参考/提示词 → ChatGPT / Gemini 生图 → 粘贴抠底投射） ──
function clearWebRelay({unlock=false}={}){
  state.webRelay=null;
  $('#webRelayModal')?.classList.remove('open');
  if(unlock)callScene('unlockView');
  syncLock();
}

function refreshWebRelayData(){
  const relay=state.webRelay;
  if(!relay||relay.applied)return;
  const fromColorMap=isFromColorHeight(relay.channel);
  const pose=relay.snapshot?.cameraPose||null;
  const guideShading=Boolean(relay.snapshot?.guideShading);
  const stripTexture=Boolean(relay.snapshot?.stripTexture);
  const tightOrtho=Boolean(relay.snapshot?.tightOrtho);
  const depthImage=relay.includeGeoGuides?(relay.snapshot?.depthMap||''):'';
  const normalImage=relay.includeGeoGuides?(relay.snapshot?.normalMap||''):'';
  const activeRefs=fromColorMap?[]:resolveRefsForView(pose?.nearestView||'');
  const extra=$('#promptInput')?.value?.trim()||'';
  const closeup=!!$('#closeupToggle')?.checked;
  const isHeightRelay=relay.channel==='normal'&&state.normalMode==='height';
  const useTransparent=(relay.channel==='color'||isHeightRelay)&&!!relay.snapshot?.mask;
  relay.normalMode=state.normalMode;
  relay.fromColorMap=fromColorMap;
  relay.references=activeRefs;
  relay.refOnlyActive=!fromColorMap&&!!state.refOnlyActive;
  relay.extra=extra;
  relay.closeup=closeup;
  relay.items=buildWebRelayItems({
    viewportImage:useTransparent?relay.snapshot.mask:relay.snapshot.image,
    transparentViewport:useTransparent,
    stripTexture,
    tightOrtho,
    depthImage,
    normalImage,
    references:activeRefs,
    roleMap:REF_ROLE_MAP,
    fromColorMap,
  });
  relay.prompt=buildWebRelayPrompt({
    channel:relay.channel,
    normalMode:state.normalMode,
    extra,
    closeup,
    references:activeRefs,
    primaryIndex:0,
    refOnlyActive:!fromColorMap&&!!state.refOnlyActive,
    fromColorMap,
    cameraPose:pose,
    guideShading,
    stripTexture,
    tightOrtho,
    hasDepthGuide:Boolean(depthImage),
    hasNormalGuide:Boolean(normalImage),
  });
}

function renderWebRelayModal(){
  const relay=state.webRelay;
  if(!relay)return;
  refreshWebRelayData();
  const isNormal=relay.channel==='normal';
  const isHeight=isNormal&&state.normalMode==='height';
  const relayBar=$('#relayNormalModeBar');
  if(relayBar){
    relayBar.hidden=!isNormal;
    $('#relayNormalHeightBtn')?.classList.toggle('active',isHeight);
    $('#relayNormalRgbBtn')?.classList.toggle('active',!isHeight);
  }
  const colorBar=$('#relayColorModeBar');
  if(colorBar){
    colorBar.hidden=relay.channel!=='color';
    const isClay=Boolean(relay.snapshot?.stripTexture);
    const isOrtho=Boolean(relay.snapshot?.camera?.isOrthographicCamera);
    const isTightOrtho=Boolean(relay.snapshot?.tightOrtho);
    $('#relayGuideTexBtn')?.classList.toggle('active',!isClay);
    $('#relayGuideClayBtn')?.classList.toggle('active',isClay);
    $('#relayProjPerspBtn')?.classList.toggle('active',!isOrtho);
    $('#relayProjOrthoBtn')?.classList.toggle('active',isOrtho);
    if($('#relayTightOrthoToggle')){
      $('#relayTightOrthoToggle').checked=isTightOrtho&&!relay.closeup;
      $('#relayTightOrthoToggle').disabled=Boolean(relay.closeup);
    }
    if($('#relayGeoGuidesToggle')){
      $('#relayGeoGuidesToggle').checked=Boolean(relay.includeGeoGuides);
    }
  }
  const chName=isNormal?(isHeight?'法线 · 黑白高度图':'法线 · RGB法线'):relay.channel==='emissive'?'自发光':'基础颜色';
  const projLabel=relay.snapshot?.tightOrtho?'正交紧裁切':(relay.snapshot?.camera?.isOrthographicCamera?'正交无畸变':'透视');
  $('#relayStatusMeta').textContent=`通道：${chName} · ${projLabel}${relay.closeup?' · 局部放大':''} · 1536×1536 视角已锁定`;
  const postHint=$('#relayPostHint');
  if(postHint){
    postHint.textContent=isHeight
      ?'回图后会自动识别原生透明 PNG，按 3D 轮廓对齐并合成为切线空间多频法线；可在右侧调各频段强弱或用画笔仅刷雕刻区，投射时自动 RNM 叠回原法线。'
      :'回图后会自动识别原生透明 PNG（不破坏模型暗部与孔洞），并自动与 3D 锁定轮廓精对齐后再去光影。';
  }
  const activeRef=relay.references?.[0]||null;
  if(relay.fromColorMap){
    $('#relayRefNotice').textContent='已启用「基于当前已上色贴图生成」：仅发送图 1 已上色透明底视角图转语义高度图，不发送概念参考图防止带偏。';
  }else if(activeRef){
    const roleText=REF_ROLE_MAP[activeRef.role]||'通用';
    $('#relayRefNotice').textContent=relay.refOnlyActive
      ?`仅看此图模式：当前只发送主参考「${activeRef.name||'参考图'}（${roleText}）」`
      :`已选中「${activeRef.name||'参考图'}（${roleText}）」作为主参考（共 ${relay.references.length} 张参考图）`;
  }else{
    $('#relayRefNotice').textContent='当前未上传参考图（可直接使用基准图 + 提示词，或收起弹窗先传参考图）';
  }

  $('#relayAssetList').innerHTML=relay.items.map(item=>`
    <div class="relay-asset-card ${item.kind}${item.isPrimary?' primary':''}">
      <span class="relay-asset-badge">${escapeHTML(item.badge)}</span>
      <div class="relay-asset-thumb"><img src="${item.dataUrl}" alt="${escapeHTML(item.title)}"></div>
      <div class="relay-asset-title" title="${escapeHTML(item.title)}">${escapeHTML(item.title)}</div>
      <div class="relay-asset-actions">
        <button type="button" class="primary" data-relay-copy="${item.index}" title="复制图片到剪贴板，去网页端直接 Ctrl/Cmd+V 粘贴">复制图片</button>
        <button type="button" data-relay-dl="${item.index}" title="保存为本地 PNG 文件">下载</button>
      </div>
    </div>`).join('');

  $$('[data-relay-copy]').forEach(btn=>btn.onclick=async()=>{
    const item=relay.items.find(x=>x.index===Number(btn.dataset.relayCopy));
    if(!item)return;
    try{
      await copyImageDataUrlToClipboard(item.dataUrl);
      btn.textContent='✓ 已复制';
      setTimeout(()=>{if(document.body.contains(btn))btn.textContent='复制图片';},1500);
      toast(`已复制「${item.badge}」，切到 ChatGPT / Gemini 直接粘贴即可。`);
    }catch{
      download(item.dataUrl,item.fileName);
      toast(`浏览器禁止直接写入剪贴板图片，已为你下载「${item.fileName}」。`);
    }
  });
  $$('[data-relay-dl]').forEach(btn=>btn.onclick=()=>{
    const item=relay.items.find(x=>x.index===Number(btn.dataset.relayDl));
    if(item)download(item.dataUrl,item.fileName);
  });

  $('#relayPromptText').value=relay.prompt;
  const copyBtn=$('#relayCopyPromptBtn');
  if(copyBtn)copyBtn.querySelector('span').textContent='一键复制提示词';
}

function openWebRelayModal(){
  if(!state.webRelay)return;
  renderWebRelayModal();
  $('#webRelayModal').classList.add('open');
}

async function recaptureWebRelaySnapshot({ stripTexture, projection, tightOrtho, includeGeoGuides } = {}){
  const relay=state.webRelay;
  if(!relay||relay.applied||state.busy)return;
  const curClay=Boolean(relay.snapshot?.stripTexture);
  const nextClay=stripTexture!==undefined?Boolean(stripTexture):curClay;
  const curProj=relay.snapshot?.camera?.isOrthographicCamera?'Orthographic':'Perspective';
  const curTight=Boolean(relay.snapshot?.tightOrtho);
  let nextTight=tightOrtho!==undefined?Boolean(tightOrtho):curTight;
  let nextProj=projection||curProj;
  if(projection==='Perspective'&&tightOrtho===undefined)nextTight=false;
  if(nextTight)nextProj='Orthographic';
  if(relay.closeup)nextTight=false;
  const curGeo=Boolean(relay.includeGeoGuides);
  const nextGeo=includeGeoGuides!==undefined?Boolean(includeGeoGuides):curGeo;
  const needGeoCap=nextGeo&&(!relay.snapshot?.depthMap||!relay.snapshot?.normalMap);
  if(nextClay===curClay&&nextProj===curProj&&nextTight===curTight&&!needGeoCap){
    if(nextGeo!==curGeo){
      relay.includeGeoGuides=nextGeo;
      renderWebRelayModal();
      toast(nextGeo?'已附加 Depth + Normal 几何锁图。':'已隐藏 Depth + Normal 几何锁图。');
    }
    return;
  }
  await runTask('正在重抓接力视角基准…',async()=>{
    state.relayStripTexture=nextClay;
    state.relayTightOrtho=nextTight;
    state.relayIncludeGeoGuides=nextGeo;
    callScene('unlockView');
    if(!nextTight&&nextProj!==scene.getProjection?.()){
      await callScene('setProjection',nextProj);
      const projBtn=$(`[data-projection="${nextProj}"]`);
      if(projBtn)activateWithin('[data-projection]',projBtn);
    }
    const snapshot=await callScene('captureForGeneration',{
      guideShading:relay.channel==='color',
      stripTexture:relay.channel==='color'&&nextClay,
      tightOrtho:nextTight,
      includeGeoGuides:nextGeo,
    });
    if(relay.closeup)snapshot.edgeFeather=.12;
    callScene('lockView',snapshot);
    relay.snapshot=snapshot;
    relay.includeGeoGuides=nextGeo;
    syncLock();
    renderWebRelayModal();
    toast(`已切换图 1 为「${nextClay?'纯雕塑素模':'含当前贴图'} · ${nextTight?'正交紧裁切':(nextProj==='Orthographic'?'正交无畸变':'透视')}」。`);
  });
}

async function startWebRelay(){
  if(state.busy)return;
  if(!state.modelLoaded)return toast('请先导入模型。',true);
  if(state.channel==='roughness'||state.channel==='metalness'){
    return toast('网页接力支持颜色、法线和自发光通道，请先切换顶部通道。',true);
  }
  if(state.webRelay&&!state.webRelay.applied&&scene?.isViewLocked?.()){
    openWebRelayModal();
    return;
  }
  await runTask('正在抓取并锁定当前 3D 视角…',async()=>{
    callScene('unlockView');
    const closeup=!!$('#closeupToggle')?.checked;
    const tightOrtho=!closeup&&Boolean(state.relayTightOrtho);
    const includeGeoGuides=Boolean(state.relayIncludeGeoGuides);
    const stripTexture=Boolean(state.relayStripTexture&&state.channel==='color');
    const snapshot=await callScene('captureForGeneration',{guideShading:state.channel==='color',stripTexture,tightOrtho,includeGeoGuides});
    if(closeup)snapshot.edgeFeather=.12;
    callScene('lockView',snapshot);
    state.webRelay={
      channel:state.channel,
      closeup,
      includeGeoGuides,
      snapshot,
      applied:false,
      items:[],
      prompt:'',
    };
    syncLock();
    openWebRelayModal();
    toast('当前视角已锁定！请按卡片顺序复制图片与提示词到 ChatGPT / Gemini，生完图直接按 Cmd/Ctrl + V 粘贴回来。');
  });
}

async function applyWebRelayImage(dataUrl,fileName='网页接力回图'){
  const relay=state.webRelay;
  if(!relay?.snapshot)return toast('接力视角尚未锁定，请先点击「免 API 接力：准备当前视角素材」。',true);
  await runTask('正在按锁定视角自动抠底与去光照…',async()=>{
    const rawImg=new Image();rawImg.src=dataUrl;await rawImg.decode();
    const aspectDiff=Math.abs(rawImg.naturalWidth/Math.max(1,rawImg.naturalHeight)-1);
    const requestedChannel=relay.channel;
    if(state.channel!==requestedChannel)throw Error('接力期间切换了通道，请重新发起网页接力。');
    const matted=requestedChannel==='normal'
      ?await prepareNormal(dataUrl,relay.snapshot,{closeup:!!relay.closeup})
      :await autoMatte(dataUrl,relay.snapshot,requestedChannel,{closeup:!!relay.closeup});
    const generation={
      model:`网页接力（${fileName}）`,
      requestedSize:`${relay.snapshot.size}×${relay.snapshot.size}`,
      timing:null,
      matte:matted.matte,
      align:matted.align,
      original:matted.original,
      alignedHeightUrl:matted.alignedHeightUrl||null,
      heightMaskUrl:matted.heightMaskUrl||null,
      isHeightMap:!!matted.isHeightMap,
      normalDetail:!!matted.detail,
    };
    const seq=++state.projSeq;
    const shotName=relay.closeup
      ?`接力局部细节 #${seq}`
      :(requestedChannel==='normal'?(matted.isHeightMap?`接力高度法线 #${seq}`:`接力视角法线 #${seq}`):requestedChannel==='emissive'?`接力视角自发光 #${seq}`:`接力视角颜色 #${seq}`);
    relay.applied=true;
    $('#webRelayModal').classList.remove('open');
    await loadSource(matted.image,shotName,relay.snapshot,generation);
    for(const id of ['offsetX','offsetY','rotation'])$(`#${id}Slider`).value=0;
    $('#scaleSlider').value=100;
    for(const [k,v] of [['scale','100%'],['offsetX','0%'],['offsetY','0%'],['rotation','0°']])$(`#${k}Value`).textContent=v;
    updateOverlay();
    if(requestedChannel==='normal'){
      $('#normalSpace').value=matted.space||'view';
      if(matted.isHeightMap)$('#normalBlend').checked=true;
    }
    showTab('project');
    const w=state.source.width, h=state.source.height;
    const isUnnormalizedNonSquare=aspectDiff>0.08&&!matted.align?.normalizedSquare;
    const ratioWarn=aspectDiff>0.08
      ?(matted.align?.normalizedSquare?'（原非 1:1 回图已等比居中归一化为正方形，可直接在右侧微调后投射）':'（回图非 1:1，可在右侧精细对齐调缩放偏移后再投射）')
      :'';
    const matteNote=matted.matte?(matted.matte.nativeAlpha?` · 透明 PNG (${(matted.matte.removed*100).toFixed(0)}% 透明)`:` · 已抠底 ${(matted.matte.removed*100).toFixed(0)}%`):'';
    const rotNote=matted.align?.applied&&Math.abs(matted.align.rotDeg||0)>=0.4?`（旋 ${matted.align.rotDeg>0?'+':''}${matted.align.rotDeg.toFixed(1)}°）`:'';
    const alignNote=matted.align?.applied?` · 自动轮廓对齐 ${Math.round(matted.align.beforeIoU*100)}%→${Math.round(matted.align.afterIoU*100)}%${rotNote}`:'';
    const heightNote=matted.isHeightMap?'（已转多频切线法线，可用右侧滑块实时微调）':'';
    toast(`已载入网页接力回图 ${w}×${h}${matteNote}${alignNote}${heightNote}。确认对齐后点「投射并烘焙到 UV」，或开启只投射一部分画笔。${ratioWarn}`,isUnnormalizedNonSquare);
  });
}

$('#webRelayBtn').onclick=startWebRelay;
$('#bannerRelay').onclick=openWebRelayModal;
$('#closeWebRelay').onclick=()=>$('#webRelayModal').classList.remove('open');
$('#relayMinimizeBtn').onclick=()=>$('#webRelayModal').classList.remove('open');
if($('#relayGuideTexBtn'))$('#relayGuideTexBtn').onclick=()=>recaptureWebRelaySnapshot({stripTexture:false});
if($('#relayGuideClayBtn'))$('#relayGuideClayBtn').onclick=()=>recaptureWebRelaySnapshot({stripTexture:true});
if($('#relayProjPerspBtn'))$('#relayProjPerspBtn').onclick=()=>{state.relayTightOrtho=false;recaptureWebRelaySnapshot({projection:'Perspective',tightOrtho:false});};
if($('#relayProjOrthoBtn'))$('#relayProjOrthoBtn').onclick=()=>recaptureWebRelaySnapshot({projection:'Orthographic'});
if($('#relayTightOrthoToggle'))$('#relayTightOrthoToggle').onchange=e=>{state.relayTightOrtho=!!e.target.checked;recaptureWebRelaySnapshot({tightOrtho:state.relayTightOrtho,projection:state.relayTightOrtho?'Orthographic':undefined});};
if($('#relayGeoGuidesToggle'))$('#relayGeoGuidesToggle').onchange=e=>{state.relayIncludeGeoGuides=!!e.target.checked;recaptureWebRelaySnapshot({includeGeoGuides:state.relayIncludeGeoGuides});};
$('#relayCancelLockBtn').onclick=()=>{
  clearWebRelay({unlock:true});
  toast('已取消网页接力，视角已解锁。');
};
$('#relayCopyPromptBtn').onclick=async()=>{
  const text=$('#relayPromptText')?.value||'';
  if(!text)return;
  try{
    await copyTextToClipboard(text);
    const span=$('#relayCopyPromptBtn span');
    if(span){
      span.textContent='✓ 已复制';
      setTimeout(()=>{if(document.body.contains(span))span.textContent='一键复制提示词';},1500);
    }
    toast('完整对齐提示词已复制到剪贴板！');
  }catch(err){
    $('#relayPromptText')?.select();
    toast(err.message||'请手动按 Cmd/Ctrl + C 复制上方文本框内容。',true);
  }
};
$('#relayReadClipboardBtn').onclick=async()=>{
  if(state.busy)return;
  try{
    const blob=await readImageBlobFromSystemClipboard();
    const dataUrl=await readDataURL(blob);
    await applyWebRelayImage(dataUrl,'剪贴板回图');
  }catch(err){
    toast(err.message||'读取剪贴板失败，请直接在网页接力窗口按 Cmd/Ctrl + V 粘贴图片。',true);
  }
};
$('#relayPickFileBtn').onclick=()=>$('#relayFileInput').click();
$('#relayFileInput').onchange=async e=>{
  const file=e.target.files?.[0];
  e.target.value='';
  if(!file||state.busy)return;
  try{await applyWebRelayImage(await readDataURL(file),file.name);}catch(err){toast(err.message,true);}
};
const relayZone=$('#relayDropZone');
relayZone.ondragover=e=>{if([...(e.dataTransfer?.items||[])].some(i=>i.kind==='file')){e.preventDefault();relayZone.classList.add('dragging');}};
relayZone.ondragleave=e=>{if(e.target===relayZone||!relayZone.contains(e.relatedTarget))relayZone.classList.remove('dragging');};
relayZone.ondrop=async e=>{
  e.preventDefault();relayZone.classList.remove('dragging');
  const file=[...(e.dataTransfer?.files||[])].find(f=>f?.type?.startsWith('image/'));
  if(!file)return toast('请拖入 PNG、JPG 或 WebP 图片。',true);
  if(!state.busy){try{await applyWebRelayImage(await readDataURL(file),file.name);}catch(err){toast(err.message,true);}}
};
window.addEventListener('paste',async e=>{
  if(state.busy||!state.webRelay||state.webRelay.applied)return;
  const target=e.target;
  const inEditable=target?.closest?.('input,textarea,select,[contenteditable="true"]');
  if(inEditable&&target.id!=='relayPromptText')return;
  const file=readImageFileFromClipboardEvent(e);
  if(!file)return;
  e.preventDefault();
  try{await applyWebRelayImage(await readDataURL(file),file.name||'剪贴板接力图');}catch(err){toast(err.message||'粘贴图片处理失败。',true);}
});

// One line that always says what to do next, so the panel order never has to be guessed.
function updateStepHint(){const hint=$('#stepHint');let text='';if(state.busy)text='';else if(!state.modelLoaded)text='① 先在左侧导入带 UV 的 GLB / OBJ';else if(state.webRelay&&!state.webRelay.applied&&scene?.isViewLocked?.())text='📋 接力视角已锁定：去 ChatGPT / Gemini 生图后直接按 Cmd/Ctrl + V 粘贴回来';else if(scene?.isViewLocked?.())text='';else if(state.source&&!state.source.projected)text='③ 已有待投射图片：点右侧「投射并烘焙到 UV」，或点「放弃」';else if(state.multi&&Object.values(state.multi.views).some(v=>v.status==='done'))text='转动检查；哪一面不满意，就在左侧六面格子里点 ↻ 重新生成';else if(state.source?.projected||(scene?.getLayers?.()||[]).length>0)text='';else if(state.mode==='edits'&&!hasReferences()&&state.channel==='color')text='② 上传至少一张参考图片（可多角度多图）';else text=state.multi?`要补某个角度：转过去，点「生成当前视角${state.channel==='normal'?'法线':'贴图'}」`:`② 点左侧「一键生成 6 面并投射」`;hint.textContent=text;hint.hidden=!text;}
setInterval(updateStepHint,400);
$('#projectBtn').onclick=()=>($('.fine-tune').open=false)||runTask(`正在烘焙 ${state.size}×${state.size} UV 贴图…`,async()=>{const t0=performance.now();
  // A painted mask restricts the bake to the brushed area; unpainted texels keep what is already there.
  const isHeightMode=state.channel==='normal'&&state.normalMode==='height';
  const masked=brush&&brush.isActive();
  const syncNormal=state.channel==='color'&&!!$('#syncNormalOnProject')?.checked;
  const sourceName=state.source?.name||'贴图', sourceUrl=state.source?.rawUrl||state.source?.url;
  const snap=state.source?.projectionSnapshot||null;
  const projTransform={scale:Number($('#scaleSlider').value)/100,offsetX:Number($('#offsetXSlider').value)/100,offsetY:Number($('#offsetYSlider').value)/100,rotation:Number($('#rotationSlider').value)};
  let bakedUrl=sourceUrl;
  let dirtyPendingTex=false;
  try{
    if(masked){if(brush.coverage()<.002)throw Error('还没有涂选任何区域：用画笔在视口里涂上要投射的地方。');bakedUrl=await brush.apply(bakedUrl);}
    if(masked){await callScene('setTexture',bakedUrl,{channel:state.channel,name:`${sourceName} · 涂选`});dirtyPendingTex=true;}
    const heightRecipe=isHeightMode&&state.source?.generation?.alignedHeightUrl
      ?{kind:'projected-height',sourceUrl:state.source.generation.alignedHeightUrl,maskUrl:state.source.generation.heightMaskUrl||null,snapshot:snap,transform:{...projTransform},size:state.size,params:currentHeightOptions()}
      :null;
    const grazingFade=(GRAZING_GUARD_PRESETS[state.grazingGuard]||GRAZING_GUARD_PRESETS.standard).fade;
    await callScene('project',{projectionSnapshot:snap,size:state.size,channel:state.channel,...projTransform,normalSpace:isHeightMode?'tangent':$('#normalSpace').value,normalBlend:isHeightMode?true:$('#normalBlend').checked,flipY:isHeightMode?false:$('#normalFlip').checked,fade:grazingFade,geoNormalGuard:true,normalRecipe:heightRecipe});
    let syncedNormalLayerId=null;
    if(syncNormal&&bakedUrl){
      status('正在同步生成颜色对齐多频法线…');
      const preset=NORMAL_DETAIL_PRESETS[state.syncNormalPreset]||NORMAL_DETAIL_PRESETS.sculpt;
      const alignedParams={...preset,preset:preset.id,strength:Number($('#syncNormalStrength')?.value)||preset.strength};
      const aligned=await colorToAlignedMultiFreqNormal(bakedUrl,{maskUrl:snap?.mask||null,workSize:Math.min(4096,state.size),...alignedParams});
      await callScene('setTexture',aligned.url,{channel:'normal',name:`${sourceName} · 对齐法线`});
      dirtyPendingTex=true;
      syncedNormalLayerId=await callScene('project',{projectionSnapshot:snap,size:state.size,channel:'normal',...projTransform,normalSpace:'tangent',normalBlend:true,flipY:false,fade:grazingFade,geoNormalGuard:true,normalRecipe:{kind:'projected-color',preset:preset.id,sourceUrl:bakedUrl,maskUrl:snap?.mask||null,snapshot:snap,transform:{...projTransform},size:state.size,params:alignedParams}});
    }
    state.syncNormalLayerId=syncedNormalLayerId;
  }finally{
    if(dirtyPendingTex&&sourceUrl){
      try{await callScene('setTexture',sourceUrl,{channel:state.channel,name:sourceName});}catch{}
    }
  }
  callScene('unlockView');syncLock();if(state.source){state.source.projectionSnapshot=null;state.source.projected=true;}$('#sourceMeta').textContent=`${sourceName} · 已投射${masked?'（涂选部分）':''}${syncNormal?' · 含对齐法线':''}`;resetBrush();$('#projectionOverlay').classList.remove('visible');$('#overlayToggle').classList.remove('active');updateStepHint();updateButtons();scheduleDraftSave(400);toast(syncNormal?`已同步烘焙 ${state.size}×${state.size} 颜色 + 像素对齐细节法线（可在「微调对齐法线深浅 →」无损调深浅），用时 ${((performance.now()-t0)/1000).toFixed(1)} 秒。`:`已烘焙 ${state.size}×${state.size}，用时 ${((performance.now()-t0)/1000).toFixed(1)} 秒。视角已解锁，可转动检查。`);});
$('#replaceUVBtn').onclick=()=>{if(state.channel==='normal'&&$('#normalSpace').value==='view')return toast('相机空间法线需要投射转换，请使用“投射并烘焙到 UV”。',true);return runTask('正在替换 UV 贴图…',async()=>{await callScene('applyUV',{channel:state.channel,size:state.size,flipY:$('#normalFlip').checked});discardSource();$('#projectionOverlay').classList.remove('visible');$('#overlayToggle').classList.remove('active');toast(state.channel==='normal'?'法线贴图已替换。':'基础颜色贴图已替换。');});};
for(const [slider,output,suffix] of [['overlayOpacity','overlayOpacity','%'],['scale','scale','%'],['offsetX','offsetX','%'],['offsetY','offsetY','%'],['rotation','rotation','°']])$(`#${slider}Slider`).oninput=e=>{$(`#${output}Value`).textContent=e.target.value+suffix;updateOverlay();};
$('#overlayToggle').onclick=()=>{if(!state.source)return toast('请先上传或生成一张图片。');const visible=$('#projectionOverlay').classList.toggle('visible');$('#overlayToggle').classList.toggle('active',visible);};
function updateMeshStats(){const badge=$('#meshStatsBadge');if(!badge)return;const text=state.modelLoaded?formatMeshStats(scene?.getModelInfo?.()):'';badge.textContent=text;badge.hidden=!text;}
function setCompare(on){const active=!!on&&state.modelLoaded;scene.setCompareOriginal?.(active);$('#compareBtn')?.classList.toggle('active',active);if($('#compareBanner'))$('#compareBanner').hidden=!active;}
$('#compareBtn').onclick=()=>{if(!state.modelLoaded)return toast('请先导入模型。');setCompare(!scene.isCompareOriginal?.());};
function setWireframe(on){const active=!!on&&state.modelLoaded;scene.setWireframeOverlay?.(active);$('#wireframeBtn')?.classList.toggle('active',active);}
$('#wireframeBtn').onclick=()=>{if(!state.modelLoaded)return toast('请先导入模型。');setWireframe(!scene.isWireframeOverlay?.());};
$('#normalStrength').oninput=e=>$('#normalStrengthValue').textContent=Number(e.target.value).toFixed(1);$('#normalGenerateBtn').onclick=()=>runTask('正在由当前颜色提取色法对齐法线…',async()=>{needModel();const preset=NORMAL_DETAIL_PRESETS[state.uvNormalPreset]||NORMAL_DETAIL_PRESETS.sculpt;const strength=Number($('#normalStrength').value)||preset.strength;const id=await callScene('generateNormal',{size:state.size,params:{...preset,preset:preset.id,strength},strength,blend:!!$('#uvNormalBlend')?.checked,flipY:!!$('#normalFlip')?.checked});if(id){state.selected=id;refreshLayers();showTab('layers');}});
$$('[data-render]').forEach(button=>button.onclick=()=>{activateWithin('[data-render]',button);callScene('setRender',button.dataset.render).catch(e=>toast(e.message,true));});$$('[data-projection]').forEach(button=>button.onclick=()=>{activateWithin('[data-projection]',button);callScene('setProjection',button.dataset.projection).catch(e=>toast(e.message,true));});$$('[data-env]').forEach(button=>button.onclick=()=>{activateWithin('[data-env]',button);$('#viewport').className=`viewport env-${button.dataset.env}`;callScene('setEnv',button.dataset.env).catch(e=>toast(e.message,true));});
$('#fitBtn').onclick=()=>callScene('fitView').catch(e=>toast(e.message,true));$('#zoomIn').onclick=()=>callScene('zoom',.85);$('#zoomOut').onclick=()=>callScene('zoom',1.15);$('#undoBtn').onclick=()=>runTask('正在撤销…',()=>callScene('undo'));$('#redoBtn').onclick=()=>runTask('正在重做…',()=>callScene('redo'));
$('#opacitySlider').oninput=e=>{$('#opacityValue').textContent=e.target.value+'%';};$('#opacitySlider').onchange=async e=>{if(state.selected!==null)await callScene('setLayer',state.selected,{opacity:Number(e.target.value)/100});refreshLayers();};$('#deleteLayer').onclick=()=>runTask('正在删除图层…',()=>callScene('deleteLayer',state.selected));
$('#exportBtn').onclick=()=>$('#exportModal').classList.add('open');$('#closeExport').onclick=()=>$('#exportModal').classList.remove('open');$('#exportColor').onclick=()=>$('#exportModal').classList.remove('open')||runTask('正在导出颜色贴图…',()=>callScene('exportTexture',{channel:'color',size:state.size}));$('#exportNormal').onclick=()=>$('#exportModal').classList.remove('open')||runTask('正在导出法线贴图…',()=>callScene('exportTexture',{channel:'normal',size:state.size,normalFormat:state.exportNormalFormat}));$('#exportModel').onclick=()=>$('#exportModal').classList.remove('open')||runTask('正在导出模型…',()=>callScene('exportGLB'));$('#exportPreview').onclick=()=>$('#exportModal').classList.remove('open')||runTask('正在导出预览…',async()=>download(await callScene('capture'),'三维预览.png'));
function download(url,name){const a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();}
const mhPanel=mountMetaHumanPanel({
  getMainModelSource:()=>scene.getMainModelSource?.()||null,
  onLoadConvertedGlb:(file,jobId)=>runTask('正在载入 MetaHuman 拓扑头模…',()=>loadModelFileToWorkspace(file,{mhJobId:jobId,successMessage:'已载入严格 MetaHuman 拓扑头模，可直接继续精修 4K 贴图或点右上角导出。'})),
  onApplyRepairMaps:({baseColorUrl,normalGlUrl})=>runTask('正在将修复后贴图同步至工作台图层…',async()=>{
    await callScene('applyMetaHumanRepairMaps',{baseColorUrl,normalGlUrl});
    refreshLayers();
    updateButtons();
    sessionGuard.markDirty();
    scheduleDraftSave(400);
  }),
  toast,
  download,
});
mountCharacterPipelinePanel({
  getMainModelSource:()=>scene.getMainModelSource?.()||null,
  getMetaHumanJobId:()=>mhPanel.getActiveJobId?.()||null,
  toast,
  download,
});
mountSkillPanel({ toast, download });
$('#downloadSource').onclick=()=>{if(state.source)download(state.source.url,'原始图片.png');};
$$('.modal-backdrop').forEach(modal=>modal.onclick=e=>{if(e.target===modal)modal.classList.remove('open');});window.addEventListener('keydown',e=>{if(e.key==='Escape')$$('.modal-backdrop').forEach(m=>m.classList.remove('open'));if((e.metaKey||e.ctrlKey)&&e.key==='Enter'){e.preventDefault();$('#generateBtn').click();}});
// 原生透明 PNG 直接保留 Alpha 并按 3D 视角轮廓自动配准；不透明纯色背景自动抠底后配准，消除眼眶灰条与尺寸漂移。
async function autoMatte(image,snapshot,channel,{closeup=false}={}){if(channel==='normal')return {image,matte:null,align:null};
  const t=performance.now();let url=image,matte=null,align=null;
  if($('#matteToggle').checked&&snapshot?.mask){const r=await matteImage(image,{maskUrl:snapshot.mask,tolerance:Number($('#matteTolerance').value)});url=r.url;matte={removed:r.removed,ms:0,background:r.background,nativeAlpha:!!r.nativeAlpha};}
  if(channel==='color'&&!closeup&&snapshot?.mask){align=await alignImageToMask(url,snapshot.mask);if(align.applied)url=align.url;}
  // Glow is meant to be bright: delighting would treat it as a highlight and dim it.
  if($('#delightToggle').checked&&channel!=='emissive')url=(await delightImage(url,{strength:Number($('#delightStrength').value)/100})).url;
  if(channel==='emissive'){const f=await emissiveFilter(url,{maskUrl:snapshot?.mask});if(f.darkShare<.6)throw Error(`AI 没有按发光图生成（画成了普通颜色，模型上只有 ${Math.round(f.darkShare*100)}% 是黑的），这一面已跳过，可点 ↻ 重试`);url=f.url;}
  if(matte)matte.ms=Math.round(performance.now()-t);
  return {image:url,original:image,matte,align};}
// 从 state 与滑块读取多频切线法线合成参数
function currentHeightOptions(){
  const hs=state.heightSynth;
  return {strength:Number(hs.strength)||2.4,fine:(Number(hs.fine)||0)/100,medium:(Number(hs.medium)||0)/100,broad:(Number(hs.broad)||0)/100,invert:!!hs.invert,flipY:false};
}
// 同步“黑白高度图 → 多频法线”与“RGB 法线”两种模式在右侧面板与网页接力弹窗中的显隐及表单默认状态
function syncNormalModeUI({rerenderRelay=true}={}){
  const isHeight=state.normalMode==='height';
  $('#normalModeHeight')?.classList.toggle('active',isHeight);
  $('#normalModeRgb')?.classList.toggle('active',!isHeight);
  $('#relayNormalHeightBtn')?.classList.toggle('active',isHeight);
  $('#relayNormalRgbBtn')?.classList.toggle('active',!isHeight);
  if($('#heightSynthBox'))$('#heightSynthBox').hidden=!isHeight;
  if($('#normalRgbOptions'))$('#normalRgbOptions').hidden=isHeight;
  if($('#heightStrength')){$('#heightStrength').value=String(state.heightSynth.strength);$('#heightStrengthVal').textContent=Number(state.heightSynth.strength).toFixed(1);}
  if($('#heightFine')){$('#heightFine').value=String(state.heightSynth.fine);$('#heightFineVal').textContent=`${Math.round(state.heightSynth.fine)}%`;}
  if($('#heightMedium')){$('#heightMedium').value=String(state.heightSynth.medium);$('#heightMediumVal').textContent=`${Math.round(state.heightSynth.medium)}%`;}
  if($('#heightBroad')){$('#heightBroad').value=String(state.heightSynth.broad);$('#heightBroadVal').textContent=`${Math.round(state.heightSynth.broad)}%`;}
  if($('#heightInvert'))$('#heightInvert').checked=!!state.heightSynth.invert;
  if($('#normalFromColorOnly'))$('#normalFromColorOnly').checked=!!state.normalFromColorOnly;
  if(isHeight){
    if($('#normalSpace'))$('#normalSpace').value='tangent';
    if($('#normalBlend'))$('#normalBlend').checked=true;
  }
  if(rerenderRelay&&state.webRelay&&!state.webRelay.applied&&state.webRelay.channel==='normal'){
    renderWebRelayModal();
  }
}
// 检测手动上传的图片是否本身已是蓝紫色切线/相机法线图，避免二次转换破坏现成法线
async function looksLikeTangentNormalUrl(dataUrl){
  const img=new Image();img.src=dataUrl;await img.decode();
  const c=document.createElement('canvas');c.width=c.height=64;
  try{
    const ctx=c.getContext('2d',{willReadFrequently:true});
    ctx.drawImage(img,0,0,64,64);
    const d=ctx.getImageData(0,0,64,64).data;
    let blueDominant=0,total=0;
    for(let p=0;p<d.length;p+=4){
      if(d[p+3]<128)continue;
      total++;
      if(d[p+2]>180&&(d[p+2]-(d[p]+d[p+1])*0.5)>45)blueDominant++;
    }
    return total>0&&(blueDominant/total)>0.65;
  }finally{c.width=c.height=0;}
}
// 灰度高度图接力/生成后处理：先透明保留或抠底 + 3D 轮廓对齐，再合成多频切线空间法线
async function prepareHeightNormal(image,snapshot,{closeup=false}={}){
  const t=performance.now();let url=image,matte=null,align=null;
  if($('#matteToggle').checked&&snapshot?.mask){
    const r=await matteImage(image,{maskUrl:snapshot.mask,tolerance:Number($('#matteTolerance').value)});
    url=r.url;matte={removed:r.removed,ms:0,background:r.background,nativeAlpha:!!r.nativeAlpha};
  }
  if(!closeup&&snapshot?.mask){
    align=await alignImageToMask(url,snapshot.mask);
    if(align.applied)url=align.url;
  }
  const synth=await heightMapToMultiFreqNormal(url,{maskUrl:snapshot?.mask||null,...currentHeightOptions()});
  if(matte)matte.ms=Math.round(performance.now()-t);
  return {image:synth.url,original:image,alignedHeightUrl:url,heightMaskUrl:snapshot?.mask||null,matte,align,space:'tangent',detail:true,isHeightMap:true};
}
// AI normal images: 高度图模式转为多频切线法线，RGB 模式按详情叠加或相机空间直通
async function prepareNormal(image,snapshot,opts={}){
  if(state.normalMode==='height')return prepareHeightNormal(image,snapshot,opts);
  if(!$('#normalDetailOnly').checked)return {image,space:'view',detail:false};
  const r=await detailNormal(image,{maskUrl:snapshot?.mask});return {image:r.url,original:image,space:'tangent',detail:true};
}
let heightSynthSeq=0, heightSynthTimer=null;
// 滑动右侧多频参数时在不破坏画笔涂选的情况下实时重算待投射切线法线
async function resynthesizeActiveHeightNormal(){
  const src=state.source;
  if(state.busy||state.channel!=='normal'||state.normalMode!=='height'||!src?.generation?.alignedHeightUrl)return;
  const seq=++heightSynthSeq;
  try{
    const synth=await heightMapToMultiFreqNormal(src.generation.alignedHeightUrl,{maskUrl:src.generation.heightMaskUrl||null,...currentHeightOptions()});
    if(seq!==heightSynthSeq||state.source!==src||state.channel!=='normal')return;
    src.url=synth.url;src.width=synth.width;src.height=synth.height;
    const img=$('#sourcePreview img');if(img)img.src=synth.url;
    if($('#overlayImage'))$('#overlayImage').src=synth.url;
    await callScene('setTexture',synth.url,{channel:'normal',name:src.name});
    updateOverlay();updateSizeFacts();scheduleDraftSave(500);
  }catch(e){toast(e.message||'重算多频法线失败。',true);}
}
function scheduleHeightResynth(immediate=false){
  clearTimeout(heightSynthTimer);
  if(immediate){resynthesizeActiveHeightNormal();return;}
  heightSynthTimer=setTimeout(()=>resynthesizeActiveHeightNormal(),120);
}
$$('[data-normal-mode]').forEach(btn=>btn.onclick=()=>{
  const next=btn.dataset.normalMode==='normal'?'normal':'height';
  if(state.normalMode===next)return;
  state.normalMode=next;
  syncNormalModeUI({rerenderRelay:true});
  scheduleDraftSave(400);
});
for(const [id,key,outId,fmt] of [['heightStrength','strength','heightStrengthVal',v=>Number(v).toFixed(1)],['heightFine','fine','heightFineVal',v=>`${Math.round(v)}%`],['heightMedium','medium','heightMediumVal',v=>`${Math.round(v)}%`],['heightBroad','broad','heightBroadVal',v=>`${Math.round(v)}%`]]){
  const el=$(`#${id}`);
  if(el)el.oninput=e=>{const n=Number(e.target.value);state.heightSynth[key]=n;if($(`#${outId}`))$(`#${outId}`).textContent=fmt(n);scheduleHeightResynth(false);};
}
if($('#heightInvert'))$('#heightInvert').onchange=e=>{state.heightSynth.invert=!!e.target.checked;scheduleHeightResynth(true);};
syncNormalModeUI({rerenderRelay:false});
$('#matteTolerance').oninput=e=>$('#matteToleranceValue').textContent=e.target.value;
// ── Six-view automatic texturing ─────────────────────────────────────────────
const FACE_NAMES={front:'前',back:'后',left:'左',right:'右',top:'上',bottom:'下',front_left:'前左45°',front_right:'前右45°',back_left:'后左45°',back_right:'后右45°',inner_left:'右腿内侧',inner_right:'左腿内侧'};
const DEFAULT_SIX_FACES=new Set(['front','back','left','right','top','bottom']);
const FACE_PRESET_SETS={
  six:['front','back','left','right','top','bottom'],
  frontDiag:['front','front_left','front_right','back','left','right','top','bottom'],
  around8:['front','front_left','front_right','left','right','back_left','back_right','back'],
};
$('#facePicks').innerHTML=Object.entries(FACE_NAMES).filter(([k])=>!k.startsWith('inner_')).map(([k,n])=>`<label><input type="checkbox" value="${k}" ${DEFAULT_SIX_FACES.has(k)?'checked':''}>${n}</label>`).join('');
$$('#facePresets [data-face-preset]').forEach(btn=>btn.onclick=()=>{
  const set=new Set(FACE_PRESET_SETS[btn.dataset.facePreset]||FACE_PRESET_SETS.six);
  $$('#facePicks input[type="checkbox"]').forEach(cb=>{cb.checked=set.has(cb.value);});
});
const currentModel=()=>$('#modelSelect').value==='__custom'?$('#customModel').value.trim():$('#modelSelect').value;
function checkCanGenerate(){if(!state.modelLoaded)throw Error('请先导入模型。');if(!state.useServerConfig){openAPI();throw Error('请先在「接口设置」里保存你的 API 密钥。');}if(state.channel==='color'&&!hasReferences())throw Error('请先上传至少一张参考图片。');if(!currentModel())throw Error('请先选择或输入图片模型。');}
function renderFaceGrid(){const m=state.multi;$('#faceGrid').innerHTML=m?Object.entries(m.views).map(([f,v])=>{const label=v.status==='done'?`${v.width}px · ${(v.ms/1000).toFixed(0)} 秒`:v.status==='running'?`生成中 ${((performance.now()-v.started)/1000).toFixed(0)} 秒`:v.status==='error'?`失败：${v.error||''}`:v.status==='cancelled'?'已取消':'等待';return `<div class="face-cell ${v.status}${v.include?'':' excluded'}" title="${FACE_NAMES[f]} · ${escapeHTML(label)}"><img alt="${FACE_NAMES[f]}面" src="${v.image||v.snapshot.image}"><span class="face-tag">${FACE_NAMES[f]}</span><div class="face-actions"><label title="合并时使用这一面"><input type="checkbox" data-include="${f}" ${v.include?'checked':''} ${v.status==='done'?'':'disabled'}></label><button data-regen="${f}" title="重新生成这一面">↻</button><button data-look="${f}" title="转到这一面检查">◎</button></div></div>`}).join(''):'';
  $('#sixMerge').hidden=!m||!Object.values(m.views).some(v=>v.status==='done');
  $$('[data-include]').forEach(el=>el.onchange=()=>{state.multi.views[el.dataset.include].include=el.checked;renderFaceGrid();});
  $$('[data-regen]').forEach(el=>el.onclick=()=>regenerateFace(el.dataset.regen));
  $$('[data-look]').forEach(el=>el.onclick=()=>{try{scene.viewFrom(el.dataset.look)}catch(e){toast(e.message,true)}});}
async function generateFace(face,signal){const m=state.multi,v=m.views[face];Object.assign(v,{status:'running',started:performance.now(),error:''});renderFaceGrid();
  const useFromColor=isFromColorHeight(m.channel);
  const viewName=face.replace('inner_',''),faceRefs=useFromColor?[]:resolveRefsForView(viewName);
  const faceImg=(m.channel==='normal'&&state.normalMode==='height'&&v.snapshot.mask)?v.snapshot.mask:v.snapshot.image;
  const cameraPose=v.snapshot?.cameraPose||null;
  const guideShading=Boolean(v.snapshot?.guideShading);
  const tightOrtho=true;
  const strictEditLock=!!$('#strictEditLockToggle')?.checked;
  const body={...state.api,model:m.model,useServerConfig:state.useServerConfig,prompt:buildGenerationPrompt({channel:m.channel,normalMode:state.normalMode,extra:$('#promptInput').value.trim(),view:viewName,cut:face.startsWith('inner_'),references:faceRefs,primaryIndex:0,fromColorMap:useFromColor,cameraPose,guideShading,tightOrtho}),size:$('#apiSize').value.trim()||'auto',mode:'edits',image:faceImg,...buildRefRequest(faceRefs)};
  if(strictEditLock&&!(m.channel==='normal'&&state.normalMode==='height')&&v.snapshot?.mask){const maskDataUrl=await buildOpenAIEditMaskDataUrl(v.snapshot.mask,{size:1024,dilatePx:2});if(maskDataUrl)body.mask=maskDataUrl;}
  if(strictEditLock&&/gpt-image/i.test(m.model))body.input_fidelity='high';
  try{const r=await fetch('/api/generate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});const j=await r.json();if(!r.ok)throw Error(j.error?.message||j.error||`接口请求失败（${r.status}）`);if(!j.image)throw Error('接口没有返回可用图片。');
    const img=new Image();img.src=j.image;await img.decode();const matted=m.channel==='normal'?await prepareNormal(j.image,v.snapshot):await autoMatte(j.image,v.snapshot,m.channel);v.space=matted.space||'view';Object.assign(v,{status:'done',image:matted.image,original:matted.original,matte:matted.matte,width:img.naturalWidth,height:img.naturalHeight,ms:performance.now()-v.started,include:true});
  }catch(e){Object.assign(v,{status:e.name==='AbortError'?'cancelled':'error',error:e.message});}
  renderFaceGrid();}
async function mergeFaces(){const m=state.multi,views=Object.values(m.views).filter(v=>v.status==='done'&&v.include);if(!views.length)throw Error('没有勾选可用的视角。');
  const t=performance.now();m.layerId=await callScene('projectViews',{views:views.map(v=>({image:v.image,snapshot:v.snapshot,normalSpace:v.space})),size:state.size,channel:m.channel,normalSpace:'view',normalBlend:m.channel==='normal'&&$('#normalBlend').checked,replaceId:m.layerId,fillOnly:!!m.fillOnly,name:m.label?`${m.label}${m.channel==='normal'?'·法线':''}`:m.channel==='normal'?'六面法线':m.channel==='emissive'?'六面自发光':'六面颜色'});
  return {count:views.length,bakeMs:performance.now()-t};}
function startSixTimer(controller){state.abort=controller;$('#sixCancel').hidden=false;const t0=performance.now();const tick=()=>{const m=state.multi,vs=Object.values(m.views),done=vs.filter(v=>v.status==='done').length,running=vs.filter(v=>v.status==='running').length;const doneMs=vs.filter(v=>v.status==='done').map(v=>v.ms),avg=doneMs.length?doneMs.reduce((x,y)=>x+y,0)/doneMs.length:50000,left=Math.max(0,Math.ceil((vs.length-done)/3)*avg-(performance.now()-t0)%avg),elapsed=((performance.now()-t0)/1000).toFixed(0);$('#sixLabel').textContent=running?`6面 ${done}/${vs.length} · ${elapsed}s`:'合并投射…';status(running?`6面生成中 ${done}/${vs.length} · 已用 ${elapsed} 秒 · 约剩 ${Math.max(5,Math.round(left/1000))} 秒`:'正在合并投射…');renderFaceGrid();};tick();state.timer=setInterval(tick,500);return t0;}
function stopSixTimer(){clearInterval(state.timer);state.abort=null;$('#sixCancel').hidden=true;$('#sixLabel').textContent='一键生成 6 面';}
$('#sixBtn').onclick=()=>{if(state.busy)return;try{checkCanGenerate();}catch(e){return toast(e.message,true);}const faces=$$('#facePicks input:checked').map(el=>el.value);if(!faces.length)return toast('请至少勾选一个视角。',true);
  runTask('正在截取六面视角…',async()=>{callScene('unlockView');syncLock();const snaps=await callScene('captureFaces',faces,{guideShading:state.channel==='color'});
    state.multi={channel:state.channel,model:currentModel(),layerId:null,fillOnly:false,label:'',views:Object.fromEntries(snaps.map(sn=>[sn.face,{snapshot:sn,status:'waiting',include:true}]))};
    const controller=new AbortController(),t0=startSixTimer(controller);
    // Three at a time: six simultaneous requests were measured to stall together at the provider.
    try{const queue=[...faces];await Promise.all(Array.from({length:Math.min(3,queue.length)},async()=>{while(queue.length&&!controller.signal.aborted)await generateFace(queue.shift(),controller.signal);}));
      for(const f of queue)Object.assign(state.multi.views[f],{status:'cancelled'});
      const vs=Object.values(state.multi.views),failed=vs.filter(v=>v.status!=='done');
      if(controller.signal.aborted&&!vs.some(v=>v.status==='done'))throw Object.assign(Error('已取消'),{name:'AbortError'});
      if(failed.length===vs.length)throw Error(`所有视角都没有生成成功：${failed[0].error}`);
      const sizes=[...new Set(vs.filter(v=>v.status==='done').map(v=>`${v.width}×${v.height}`))].join('、');
      const r=await mergeFaces();
      toast(`六面完成：${r.count} 面已合并烘焙到 ${state.size}×${state.size}（实际生成 ${sizes}），总用时 ${((performance.now()-t0)/1000).toFixed(0)} 秒。${failed.length?`有 ${failed.length} 面失败，可点 ↻ 单独重试。`:'转动检查，不满意的面点 ↻ 重新生成。'}`,!!failed.length);
    }finally{stopSixTimer();renderFaceGrid();}});};
function regenerateFace(face){if(state.busy||!state.multi)return;try{checkCanGenerate();}catch(e){return toast(e.message,true);}
  runTask(`正在重新生成「${FACE_NAMES[face]}」面…`,async()=>{const controller=new AbortController();startSixTimer(controller);
    try{await generateFace(face,controller.signal);const v=state.multi.views[face];if(v.status!=='done')throw Error(v.status==='cancelled'?'已取消。':`「${FACE_NAMES[face]}」面生成失败：${v.error}`);const r=await mergeFaces();toast(`「${FACE_NAMES[face]}」面已更新，${r.count} 面重新合并。`);}finally{stopSixTimer();renderFaceGrid();}});}
$('#sixCancel').onclick=()=>state.abort?.abort();
$('#sixMerge').onclick=()=>runTask('正在合并投射…',async()=>{const r=await mergeFaces();toast(`已按勾选的 ${r.count} 面重新合并，用时 ${(r.bakeMs/1000).toFixed(1)} 秒。`);});
// ── Section cut & parts ──────────────────────────────────────────────────────
const CUT_KEEP_NAMES={x:['右侧','左侧'],z:['前侧','后侧'],y:['上侧','下侧']};
function syncCut(){const c=scene.getCut?.();$$('#cutAxis [data-cut]').forEach(b=>b.classList.toggle('active',(b.dataset.cut||'')===(c?.axis||'')));$('#cutKeepRow').hidden=$('#cutOffsetRow').hidden=!c;if(c){const [pos,neg]=CUT_KEEP_NAMES[c.axis];const btns=$$('#cutKeep [data-keep]');btns[0].textContent=`保留${pos}`;btns[1].textContent=`保留${neg}`;btns.forEach(b=>b.classList.toggle('active',Number(b.dataset.keep)===c.keep));$('#cutOffset').value=Math.round(c.offset*100);$('#cutOffsetValue').textContent=`${Math.round(c.offset*100)}%`;}}
function changeCut(patch){try{const c=scene.getCut?.();if(patch===null)scene.setCut(null);else scene.setCut({axis:'x',keep:1,offset:0,...c,...patch});syncCut();}catch(e){toast(e.message,true);}}
$$('#cutAxis [data-cut]').forEach(b=>b.onclick=()=>changeCut(b.dataset.cut?{axis:b.dataset.cut}:null));
$$('#cutKeep [data-keep]').forEach(b=>b.onclick=()=>changeCut({keep:Number(b.dataset.keep)}));
$('#cutOffset').oninput=e=>changeCut({offset:Number(e.target.value)/100});
function updateCutUI(){const d=scene?.getModelShape?.();$('#innerFillBtn').hidden=!(d&&d.humanoid);}
function renderParts(){updateCutUI();const parts=scene.getParts?.()||[];$('#partsBox').hidden=parts.length<2;$('#partCount').textContent=parts.length;$('#partsList').innerHTML=parts.map(p=>`<div class="part-row${p.visible?'':' off'}${p.locked?' locked':''}"><button data-part-eye="${p.id}" title="${p.visible?'隐藏':'显示'}" aria-label="${p.visible?'隐藏':'显示'} ${escapeHTML(p.name)}">${I(p.visible?'eye':'eyeOff',14)}</button><span title="${escapeHTML(p.name)}">${escapeHTML(p.name)}${p.uv?'':' · 无UV'}</span><button data-part-lock="${p.id}" class="part-lock${p.locked?' on':''}" title="${p.locked?'已锁定贴图（显示但不被投射覆盖），点此解锁':'锁定贴图：保持显示对齐，但投射和 UV 细化不覆盖此部件'}">${I(p.locked?'lock':'unlock',13)}</button><button class="quiet-text" data-part-solo="${p.id}">只看</button></div>`).join('');
  $$('[data-part-eye]').forEach(b=>b.onclick=()=>{try{const p=parts.find(x=>x.id===b.dataset.partEye);scene.setPartVisible(p.id,!p.visible);renderParts();}catch(e){toast(e.message,true);}});
  $$('[data-part-lock]').forEach(b=>b.onclick=()=>{try{const p=parts.find(x=>x.id===b.dataset.partLock);scene.setPartLocked(p.id,!p.locked);renderParts();toast(!p.locked?`已锁定「${p.name}」贴图：显示对齐但不会被覆盖。`:`已解锁「${p.name}」贴图。`);}catch(e){toast(e.message,true);}});
  $$('[data-part-solo]').forEach(b=>b.onclick=()=>{try{scene.soloPart(b.dataset.partSolo);renderParts();}catch(e){toast(e.message,true);}});}
$('#showAllParts').onclick=()=>{try{scene.showAllParts();renderParts();}catch(e){toast(e.message,true);}};
$('#viewport').addEventListener('workbench-change',()=>{renderParts();syncCut();updateMeshStats();});
// Inner-leg fill: cut each half away in turn, generate the exposed side, and only fill texels earlier layers left empty.
$('#innerFillBtn').onclick=()=>{if(state.busy)return;try{checkCanGenerate();}catch(e){return toast(e.message,true);}
  runTask('正在切半截取内侧…',async()=>{callScene('unlockView');syncLock();const before=scene.getCut();const snaps=[];
    try{for(const [keep,face] of [[1,'left'],[-1,'right']]){scene.setCut({axis:'x',keep,offset:0});const [sn]=await callScene('captureFaces',[face]);snaps.push({...sn,face:`inner_${face}`});}}
    finally{scene.setCut(before);syncCut();}
    state.multi={channel:state.channel,model:currentModel(),layerId:null,fillOnly:true,label:'内侧补色',views:Object.fromEntries(snaps.map(sn=>[sn.face,{snapshot:sn,status:'waiting',include:true}]))};
    const controller=new AbortController(),t0=startSixTimer(controller);
    try{await Promise.all(snaps.map(sn=>generateFace(sn.face,controller.signal)));const vs=Object.values(state.multi.views);if(!vs.some(v=>v.status==='done'))throw Error(vs[0].status==='cancelled'?'已取消。':`内侧生成失败：${vs[0].error}`);
      const r=await mergeFaces();toast(`腿内侧已补色：${r.count} 个切半视角，只填充之前没贴到的地方，用时 ${((performance.now()-t0)/1000).toFixed(0)} 秒。`);}
    finally{stopSixTimer();renderFaceGrid();}});};
// ── PBR: hi-res transfer, soft edges, AO, material zones ───────────────────
$('#hiresBtn').onclick=()=>state.modelLoaded?$('#hiresInput').click():toast('请先导入模型。',true);
$('#hiresInput').onchange=e=>{const f=e.target.files?.[0];e.target.value='';if(!f)return;runTask('正在转烘焙原件高清贴图…',()=>callScene('transferHires',f,{size:Math.max(4096,state.size)}));};
$('#smoothBtn').onclick=()=>runTask('正在软化边…',async()=>{needModel();return callScene('smoothNormals');});
$('#aoBtn').onclick=()=>runTask('正在烘焙 AO…',()=>{needModel();return callScene('bakeAOMap',{size:Math.max(4096,state.size)});});
$('#microNormalBtn').onclick=()=>runTask('正在提取并叠加微表面法线…',()=>{needModel();return callScene('overlayMicroNormal',{size:state.size});});
const needModel=()=>{if(!state.modelLoaded)throw Error('请先导入模型。');};
$('#zoneBtn').onclick=()=>runTask('正在按颜色分材质…',async()=>{needModel();await callScene('computeZones',{count:6});renderZones();});
$('#wear').oninput=e=>{$('#wearValue').textContent=e.target.value+'%';scene.setORMOptions({wear:Number(e.target.value)/100});};
$('#zoneStrength').oninput=e=>{$('#zoneStrengthValue').textContent=e.target.value+'%';scene.setORMOptions({zoneStrength:Number(e.target.value)/100});};
$('#aoStrength').oninput=e=>{$('#aoStrengthValue').textContent=e.target.value+'%';scene.setORMOptions({aoStrength:Number(e.target.value)/100});};
const ZONE_PRESETS={'钢 / 银':[1,.32],'抛光金':[1,.22],'旧铜':[.85,.5],'黑铁':[.8,.6],'木':[0,.75],'皮革':[0,.6],'布料':[0,.9],'宝石 / 漆':[0,.2]};
function renderZones(){const z=scene.getZones?.();$('#zoneDetails').hidden=!z;$('#zoneCount').textContent=z?`${z.length} 种`:'';const seen={};
  $('#zoneList').innerHTML=z?z.map(v=>{seen[v.label]=(seen[v.label]||0)+1;const name=z.filter(x=>x.label===v.label).length>1?`${v.label} ${seen[v.label]}`:v.label;
    return `<div class="zone-row"><span class="zone-swatch" style="background:${v.color}" title="占模型 ${Math.round(v.share*100)}%"><small>${Math.round(v.share*100)}%</small></span><div class="zone-head"><input class="zone-name" data-zone-name="${v.index}" value="${escapeHTML(t(name))}" aria-label="材质名称"><select class="zone-preset" data-zone-preset="${v.index}" aria-label="材质预设"><option value="">预设…</option>${Object.keys(ZONE_PRESETS).map(k=>`<option value="${escapeHTML(k)}">${escapeHTML(k)}</option>`).join('')}</select></div><label>金属<input type="range" min="0" max="100" value="${Math.round(v.metal*100)}" data-zone-metal="${v.index}"><output>${v.metal.toFixed(2)}</output></label><label>粗糙<input type="range" min="0" max="100" value="${Math.round(v.rough*100)}" data-zone-rough="${v.index}"><output>${v.rough.toFixed(2)}</output></label></div>`;}).join(''):'';
  const bind=(sel,key)=>$$(sel).forEach(el=>{el.oninput=()=>{el.nextElementSibling.textContent=(el.value/100).toFixed(2);scene.setZone(Number(el.dataset[key]),{[key==='zoneMetal'?'metal':'rough']:el.value/100});};});
  bind('[data-zone-metal]','zoneMetal');bind('[data-zone-rough]','zoneRough');
  $$('[data-zone-preset]').forEach(el=>el.onchange=()=>{const v=ZONE_PRESETS[el.value];if(!v)return;scene.setZone(Number(el.dataset.zonePreset),{metal:v[0],rough:v[1],label:el.value});renderZones();});
  $$('[data-zone-name]').forEach(el=>el.onchange=()=>scene.setZone(Number(el.dataset.zoneName),{label:el.value}));
  $$('.zone-row').forEach((row,k)=>{const on=()=>{scene.highlightZone(k);row.classList.add('active');},off=()=>{scene.highlightZone(null);row.classList.remove('active');};row.onmouseenter=on;row.onmouseleave=off;row.onfocusin=on;row.onfocusout=off;});}
$('#exportUnity').onclick=()=>$('#exportModal').classList.remove('open')||runTask('正在导出 Unity 贴图…',async()=>{const size=Math.max(4096,state.size);await callScene('exportTexture',{channel:'unityMS',size});await callScene('exportTexture',{channel:'unityAO',size});toast('已导出 MetallicSmoothness 和 AO：拖进 URP Lit 的 Metallic Map 与 Occlusion Map，Source 选 Metallic Alpha。');});
$('#exportEmissive').onclick=()=>$('#exportModal').classList.remove('open')||runTask('正在导出自发光贴图…',()=>{if(!scene.hasEmissive())throw Error('还没有自发光图层：顶部切到「自发光」，生成后再导出。');return callScene('exportTexture',{channel:'emissive',size:state.size});});
$('#emissiveStrength').oninput=e=>{const v=Number(e.target.value)/10;$('#emissiveValue').textContent=v.toFixed(1);scene.setEmissiveStrength(v);};
$('#exportRough').onclick=()=>$('#exportModal').classList.remove('open')||runTask('正在导出粗糙度和金属度…',async()=>{const size=Math.max(4096,state.size);await callScene('exportTexture',{channel:'roughness',size});await callScene('exportTexture',{channel:'metalness',size});});
$('#exportORM').onclick=()=>$('#exportModal').classList.remove('open')||runTask('正在导出 ORM…',()=>callScene('exportTexture',{channel:'orm',size:Math.max(4096,state.size)}));
// Keeps the packaged app alive while this tab is open (it quits ~3 min after the last tab closes).
fetch('/api/health').catch(()=>{});setInterval(()=>fetch('/api/health').catch(()=>{}),20000);
// Viewport lighting controls
const setLit=unlit=>{scene.setLight({unlit});$('#litBtn').classList.toggle('active',!unlit);$('#unlitBtn').classList.toggle('active',unlit);$$('.light-slider input').forEach(i=>i.disabled=unlit);};
$('#litBtn').onclick=()=>setLit(false);$('#unlitBtn').onclick=()=>setLit(true);
$('#lightAngle').oninput=e=>scene.setLight({angle:Number(e.target.value)});
$('#lightIntensity').oninput=e=>scene.setLight({intensity:Number(e.target.value)/100});
// Empty state: big import target + drag a model straight onto the viewport.
const syncHero=()=>{$('#emptyHero').hidden=!!state.modelLoaded;};
$('#heroImport').onclick=()=>$('#modelInput').click();
const vp=$('#viewport');
vp.addEventListener('dragover',e=>{if([...e.dataTransfer.items].some(i=>i.kind==='file')){e.preventDefault();vp.classList.add('drop-target');}});
vp.addEventListener('dragleave',e=>{if(e.target===vp||!vp.contains(e.relatedTarget))vp.classList.remove('drop-target');});
vp.addEventListener('drop',async e=>{e.preventDefault();vp.classList.remove('drop-target');const files=[...(e.dataTransfer.files||[])];if(!files.length)return;
  const f=files[0];
  if(/\.(glb|obj|fbx)$/i.test(f.name)){const dt=new DataTransfer();dt.items.add(f);$('#modelInput').files=dt.files;$('#modelInput').dispatchEvent(new Event('change'));}
  else if(files.some(x=>x.type.startsWith('image/'))){
    const imgs=files.filter(x=>x.type.startsWith('image/'));
    if(state.modelLoaded){try{const added=await addReferenceFiles(imgs);if(added>0)toast(`已添加 ${added} 张参考图（当前共 ${state.references.length} 张）。`);}catch(err){toast(err.message,true);}}
    else{const dt=new DataTransfer();dt.items.add(imgs[0]);$('#textureInput').files=dt.files;$('#textureInput').dispatchEvent(new Event('change'));toast('尚未导入模型，图片已放到「待投射图片」。');}
  }
  else toast('请拖入 GLB / OBJ / FBX 模型或图片。',true);});
setInterval(syncHero,500);syncHero();
// 键盘快捷键（输入框聚焦时忽略）
document.addEventListener('keydown',e=>{
  if(e.target.closest('input,textarea,select'))return;
  const k=e.key.toLowerCase();
  if((e.metaKey||e.ctrlKey)&&!e.altKey){
    if(k==='z'){e.preventDefault();(e.shiftKey?$('#redoBtn'):$('#undoBtn'))?.click();return;}
    if(k==='y'){e.preventDefault();$('#redoBtn')?.click();return;}
    return;
  }
  if(e.altKey)return;
  const click=sel=>{const b=$(sel);if(b&&!b.disabled&&!b.hidden){b.click();e.preventDefault();}};
  if(k==='4')click('[data-channel="roughness"]');else if(k==='5')click('[data-channel="metalness"]');else if(k==='1')click('[data-channel="color"]');else if(k==='2')click('[data-channel="normal"]');else if(k==='3')click('[data-channel="emissive"]');
  else if(k==='b')click('#compareBtn');else if(k==='w')click('#wireframeBtn');else if(k==='g')click('#sixBtn');else if(k==='p')click('#projectBtn');else if(k==='f')click('#fitBtn');
  else if(k==='u')click(state.lightUnlit?'#litBtn':'#unlitBtn');else if(k==='e')click('#exportBtn');else if(k==='?')$('#shortcutHelp').toggleAttribute('hidden');
});
$('#unlitBtn').addEventListener('click',()=>state.lightUnlit=true);$('#litBtn').addEventListener('click',()=>state.lightUnlit=false);
// 右侧检查器标签页：按任务分栏渲染并搭配图标，同时联动左轨工作站、专注看模、深浅主题与实时滑块进度。
const RP_TABS=[['project','投射','wand'],['layers','图层','layers'],['material','材质','cube'],['tools','工具','settings']];
(()=>{const rp=$('.right-panel');const map=[['.right-panel > .panel-section:not(.normal-section):not(.layers-section):not(.pbr-section):not(.cut-section):not(.viewport-settings)','project'],['.normal-section','project'],['.layers-section','layers'],['.pbr-section','material'],['.cut-section','tools'],['.viewport-settings','tools']];
  for(const [sel,tab] of map)$$(sel).forEach(el=>el.dataset.tab=tab);
  // 工具栏下的切面与视口面板默认展开，减少二次点击。
  $$('.cut-details,.view-details').forEach(d=>d.open=true);
  const bar=document.createElement('div');bar.className='rp-tabs';bar.setAttribute('role','tablist');
  bar.innerHTML=RP_TABS.map(([k,t,ic])=>`<button role="tab" data-rptab="${k}">${I(ic,13)}<span>${t}</span><span class="rp-badge" id="rpBadge-${k}"></span></button>`).join('');
  rp.prepend(bar);})();
/** 更新全站范围滑块的已填充渐变百分比变量（--fill）。 */
const syncRangeFill=el=>{if(!el||el.type!=='range')return;const min=Number(el.min||0),max=Number(el.max||100),val=Number(el.value||0);const pct=max>min?Math.max(0,Math.min(100,((val-min)/(max-min))*100)):0;el.style.setProperty('--fill',`${pct.toFixed(1)}%`);};
const syncAllRangeFills=()=>$$('input[type="range"]').forEach(syncRangeFill);
document.addEventListener('input',e=>{if(e.target?.type==='range')syncRangeFill(e.target);});
document.addEventListener('change',e=>{if(e.target?.type==='range')syncRangeFill(e.target);});
function showTab(k){state.rpTab=k;$('.right-panel').dataset.active=k;$$('[data-rptab]').forEach(b=>{const on=b.dataset.rptab===k;b.classList.toggle('active',on);b.setAttribute('aria-selected',on);});syncAllRangeFills();}
$$('[data-rptab]').forEach(b=>b.onclick=()=>showTab(b.dataset.rptab));
showTab('project');
/** 同步顶栏面板折叠与专注看模的视觉高亮及无障碍状态。 */
const syncShellControlStates=()=>{const shell=$('.app-shell');if(!shell)return;
  const lc=shell.classList.contains('left-collapsed'),rc=shell.classList.contains('right-collapsed'),zen=lc&&rc;
  const tl=$('#toggleLeftPanel'),tr=$('#toggleRightPanel'),zb=$('#zenModeBtn');
  if(tl){tl.classList.toggle('active',lc);tl.setAttribute('aria-pressed',String(lc));}
  if(tr){tr.classList.toggle('active',rc);tr.setAttribute('aria-pressed',String(rc));}
  if(zb){zb.classList.toggle('active',zen);zb.setAttribute('aria-pressed',String(zen));}
};
const bindPanelToggle=(btnId,shellCls)=>{const btn=$(btnId),shell=$('.app-shell');if(!btn||!shell)return;
  btn.addEventListener('click',()=>{shell.classList.toggle(shellCls);syncShellControlStates();});};
bindPanelToggle('#toggleLeftPanel','left-collapsed');
bindPanelToggle('#toggleRightPanel','right-collapsed');
/** 收放顶部「更多工具」下拉菜单，点击动作项后自动闭合。 */
const setMoreMenuOpen=open=>{const pop=$('#moreMenuPopover'),btn=$('#moreMenuBtn');if(!pop||!btn)return;
  pop.hidden=!open;btn.classList.toggle('active',open);btn.setAttribute('aria-expanded',String(open));
};
$('#moreMenuBtn')?.addEventListener('click',e=>{e.stopPropagation();const pop=$('#moreMenuPopover');if(pop)setMoreMenuOpen(pop.hidden);});
$('#moreMenuPopover')?.addEventListener('click',e=>{if(e.target.closest('.more-menu-lang, select'))return;setMoreMenuOpen(false);});
document.addEventListener('click',e=>{if(!e.target.closest?.('#moreMenuWrap'))setMoreMenuOpen(false);});
document.addEventListener('keydown',e=>{if(e.key==='Escape')setMoreMenuOpen(false);});
$('#zenModeBtn')?.addEventListener('click',()=>{const shell=$('.app-shell');if(!shell)return;
  const shouldZen=!(shell.classList.contains('left-collapsed')&&shell.classList.contains('right-collapsed'));
  shell.classList.toggle('left-collapsed',shouldZen);shell.classList.toggle('right-collapsed',shouldZen);
  syncShellControlStates();
});
/** 初始化并绑定方案 C「石膏画廊」浅色默认 /「暗室工坊」深色切换。 */
const applyUiTheme=theme=>{const next=theme==='obsidian'?'obsidian':'daylight';document.documentElement.dataset.theme=next;
  try{localStorage.setItem('yingwen.uiTheme.v3',next);}catch{}
  $('#themeToggleBtn')?.classList.toggle('active',next==='obsidian');
};
applyUiTheme((()=>{try{return localStorage.getItem('yingwen.uiTheme.v3')||'daylight';}catch{return 'daylight';}})());
$('#themeToggleBtn')?.addEventListener('click',()=>{const cur=document.documentElement.dataset.theme==='obsidian'?'obsidian':'daylight';
  const next=cur==='obsidian'?'daylight':'obsidian';applyUiTheme(next);
  toast(next==='obsidian'?'已切换为「暗室工坊」深色主题':'已切换为「石膏画廊」浅色主题');
});
$('.app-shell')?.setAttribute('data-channel',state.channel||'color');
syncAllRangeFills();
// 美术验收面板使用当前场景取证，不触发 AI 请求。
mountQualityPanel({scene, state, toast});
mountBatchPanel({toast});
mountComfyUiPanel({scene, state, callScene, runTask, toast, status, loadSource, autoMatte, prepareNormal, resolveRefsForView, updateOverlay, syncLock, showTab, t});
setInterval(()=>{const n=(scene.getLayers?.()||[]).length;$('#rpBadge-layers').textContent=n||'';$('#rpBadge-project').textContent=state.source?'•':'';},500);
const _loadSource=loadSource;loadSource=async(...a)=>{const r=await _loadSource(...a);showTab('project');return r;};
$('#zoneBtn').addEventListener('click',()=>setTimeout(()=>{if(scene.getZones?.())showTab('material');},600));
$('#brushToggle').onchange=e=>{const on=e.target.checked,b=ensureBrush();if(on){leaveNormalBrush();leaveNormalMaskBrush?.();}b.setEnabled(on);$('#brushTools').hidden=!on;$('#projectionOverlay').classList.toggle('brushing',on);
  // Painting needs the overlay visible and a clear view of the generated image.
  if(on){$('#projectionOverlay').classList.add('visible');$('#overlayToggle').classList.add('active');if(Number($('#overlayOpacitySlider').value)<60){$('#overlayOpacitySlider').value=100;updateOverlay();}}};
$('#brushPaint').onclick=()=>ensureBrush().setMode('paint');$('#brushErase').onclick=()=>ensureBrush().setMode('erase');
$('#brushSize').oninput=e=>{ensureBrush().setSize(Number(e.target.value));$('#brushSizeValue').textContent=e.target.value;};
$('#brushHard').oninput=e=>ensureBrush().setHardness(Number(e.target.value)/100);
$('#brushAll').onclick=()=>ensureBrush().fillAll();$('#brushNone').onclick=()=>ensureBrush().clear();$('#brushInvert').onclick=()=>ensureBrush().invert();$('#brushUndo').onclick=()=>ensureBrush().undo();
if($('#syncNormalOnProject'))$('#syncNormalOnProject').onchange=()=>{syncNormalToggleUI();scheduleDraftSave(400);};
syncNormalToggleUI();
$('#uvRefineBtn').onclick=()=>{if(state.busy)return;try{checkCanGenerate();}catch(e){return toast(e.message,true);}
  const channel=state.channel==='normal'?'normal':'color';
  runTask(channel==='normal'?'正在细化 UV 法线…':'正在细化 UV 颜色贴图…',async()=>{const t0=performance.now();const sources=scene.getUvSources({channel,size:2048});const results=[];
    const timer=setInterval(()=>status(`UV 细化中 · ${((performance.now()-t0)/1000).toFixed(0)} 秒`),500);
    try{const refineRefs=resolveRefsForView();for(const s of sources){const body={...state.api,model:currentModel(),useServerConfig:state.useServerConfig,prompt:buildUvRefinePrompt({extra:$('#promptInput').value.trim(),references:refineRefs,primaryIndex:0}),size:$('#apiSize').value.trim()||'1024x1024',mode:'edits',image:s.image,...buildRefRequest(refineRefs)};
      // The gateway sometimes answers 502/503 for a moment; retry twice before giving up.
      let j=null;for(let attempt=0;attempt<3;attempt++){const r=await fetch('/api/generate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});j=await r.json();
        if(r.ok)break;if((r.status===502||r.status===503)&&attempt<2){status(`服务商暂时繁忙，${attempt+1} 秒后重试…`);await new Promise(q=>setTimeout(q,3000*(attempt+1)));continue;}
        throw Error(j.error?.message||j.error||`接口请求失败（${r.status}）`);}
      results.push({key:s.key,image:j.image});}}
    finally{clearInterval(timer);}
    await callScene('applyUvRefine',{results,channel,size:state.size});showTab('layers');});};
$('#shadeBtn').onclick=()=>runTask('正在按模型形状计算明暗…',async()=>{needModel();await callScene('bakeShapeShade',{size:state.size});$('#shadeSliders').hidden=false;});
let shadeTimer;const shadeSlide=(id,key,out)=>$(id).oninput=e=>{$(out).textContent=e.target.value+'%';clearTimeout(shadeTimer);shadeTimer=setTimeout(()=>scene.setShadeOptions({[key]:Number(e.target.value)/100}),120);};
shadeSlide('#shadeCavity','cavity','#shadeCavityValue');shadeSlide('#shadeEdge','edge','#shadeEdgeValue');
$('#shadeOn').onchange=e=>scene.setShadeOptions({on:e.target.checked});
// ── Roughness / metalness brush ──
const ORM_PRESETS={roughness:[['镜面',.05],['抛光',.2],['光滑',.35],['半哑',.55],['哑光',.75],['粗糙',.95]],metalness:[['非金属',0],['氧化',.35],['旧金属',.75],['金属',1]]};
let ormBrush=null,ormPrevRender='MAT';
function ormSync(){const st=ormBrush?.state;if(!st)return;$('#ormPaint').classList.toggle('active',st.mode==='paint');$('#ormErase').classList.toggle('active',st.mode==='erase');
  $('#ormValue').value=Math.round(st.value*100);$('#ormValueOut').textContent=st.value.toFixed(2);$('#ormSize').value=Math.round(st.size);$('#ormSizeOut').textContent=Math.round(st.size);}
function enterOrmMode(target){if(!state.modelLoaded){toast('请先导入模型。',true);return;}
  leaveNormalBrush();leaveNormalMaskBrush?.();
  callScene('unlockView');syncLock();state.ormTarget=target;
  if(!ormBrush)ormBrush=createOrmBrush({host:$('#viewport'),setOrbit:on=>scene.setOrbit(on),onChange:ormSync,
    onStroke:async({image,mode,aspect})=>{try{await scene.paintORM({image,mode,aspect,target:state.ormTarget});sessionGuard.markDirty();}catch(e){toast(e.message,true);}}});
  const cur=scene.getRenderMode?.();if(cur!=='ROU'&&cur!=='MET')ormPrevRender=cur||'MAT';
  scene.setRender(target==='roughness'?'ROU':'MET');
  $('#ormTitle').textContent=target==='roughness'?'粗糙度画笔（白 = 粗糙）':'金属度画笔（白 = 金属）';
  if(target==='metalness'&&ormBrush.state.value<.5)ormBrush.set({value:1});if(target==='roughness'&&ormBrush.state.value>.9)ormBrush.set({value:.25});
  $('#ormSwatches').innerHTML=ORM_PRESETS[target].map(([n,v])=>`<button class="orm-swatch" data-v="${v}" style="--v:${Math.round(v*255)}">${n}<small>${v}</small></button>`).join('');
  $$('.orm-swatch').forEach(b=>b.onclick=()=>ormBrush.set({value:Number(b.dataset.v),mode:'paint'}));
  $('#ormPanel').hidden=false;ormBrush.setEnabled(true);ormSync();
  toast(target==='roughness'?'粗糙度模式：在模型上刷，白色越粗糙。按住空格可旋转视角。':'金属度模式：在模型上刷，白色是金属。按住空格可旋转视角。');}
function leaveOrmMode(){ormBrush?.setEnabled(false);$('#ormPanel').hidden=true;scene.setRender(ormPrevRender);}
$('#ormPaint').onclick=()=>ormBrush?.set({mode:'paint'});$('#ormErase').onclick=()=>ormBrush?.set({mode:'erase'});
const ormSlide=(id,out,key,f,fmt)=>$(id).oninput=e=>{const v=f(Number(e.target.value));ormBrush?.set({[key]:v});$(out).textContent=fmt(v);};
ormSlide('#ormValue','#ormValueOut','value',v=>v/100,v=>v.toFixed(2));ormSlide('#ormSize','#ormSizeOut','size',v=>v,v=>Math.round(v));
ormSlide('#ormHard','#ormHardOut','hardness',v=>v/100,v=>Math.round(v*100)+'%');ormSlide('#ormFlow','#ormFlowOut','flow',v=>v/100,v=>Math.round(v*100)+'%');
ormSlide('#ormScatter','#ormScatterOut','scatter',v=>v/100,v=>Math.round(v*100)+'%');ormSlide('#ormJitter','#ormJitterOut','jitter',v=>v/100,v=>v.toFixed(2));
$('#ormUndo').onclick=()=>{if(!scene.undoORMPaint())toast('没有可以撤销的笔刷。');};
$('#ormClear').onclick=()=>{if(confirm(t(`清除所有${state.ormTarget==='roughness'?'粗糙度':'金属度'}笔刷？`)))scene.clearORMPaint(state.ormTarget);};

// ── 3D 纯法线雕刻笔刷与 Alpha 印章（只改法线、不改颜色） ────────────────────────
let normalBrush=null;
let normalMaskBrush=null, normalMaskLayerId=null, zoneFilterExpanded=false;
function syncNormalBrushUI(){
  const st=normalBrush?.state;
  const active=!!st?.enabled;
  $('#normalBrushToggle')?.classList.toggle('active',active);
  if($('#normalBrushToggle'))$('#normalBrushToggle').textContent=active?'退出 3D 法线雕刻笔刷':'开启 3D 法线雕刻笔刷 / 印章';
  if($('#normalBrushPanel'))$('#normalBrushPanel').hidden=!active;
  if(!st)return;
  $('#nbRaise')?.classList.toggle('active',st.mode==='raise');
  $('#nbCarve')?.classList.toggle('active',st.mode==='carve');
  $$('#nbPresets [data-nb-preset]').forEach(b=>b.classList.toggle('active',b.dataset.nbPreset===st.preset));
  if($('#nbStrength')){$('#nbStrength').value=String(st.strength);$('#nbStrengthOut').textContent=Number(st.strength).toFixed(1);}
  if($('#nbSize')){$('#nbSize').value=String(Math.round(st.size));$('#nbSizeOut').textContent=String(Math.round(st.size));}
  if($('#nbHard')){$('#nbHard').value=String(Math.round(st.hardness*100));$('#nbHardOut').textContent=`${Math.round(st.hardness*100)}%`;}
  if($('#nbAngle')){$('#nbAngle').value=String(Math.round(st.angle));$('#nbAngleOut').textContent=`${Math.round(st.angle)}°`;}
  if($('#nbAlphaBtn'))$('#nbAlphaBtn').textContent=st.preset==='custom'&&st.customName?`✓ 印章：${st.customName}`:'上传自定义 Alpha 印章';
}
function leaveNormalBrush(){
  if(!normalBrush?.state?.enabled)return;
  normalBrush.setEnabled(false);
  syncNormalBrushUI();
}
function enterNormalBrush(){
  if(!state.modelLoaded)return toast('请先导入模型。',true);
  if(brush?.isActive())resetBrush();
  leaveNormalMaskBrush?.();
  clearWebRelay({unlock:true});
  callScene('unlockView');syncLock();
  if(!normalBrush){
    normalBrush=createNormalBrush({
      host:$('#viewport'),
      setOrbit:on=>scene.setOrbit(on),
      onChange:syncNormalBrushUI,
      onStroke:async({image,aspect,label})=>{
        await callScene('paintNormal',{image,aspect,size:state.size,label});
        refreshLayers();
      },
    });
  }
  normalBrush.setEnabled(true);
  syncNormalBrushUI();
  toast('已开启 3D 法线雕刻：直接在模型上画裂纹或盖印章（只改法线不改颜色），按住空格可转动视角。');
}
if($('#nbPresets')){
  $('#nbPresets').innerHTML=NORMAL_BRUSH_PRESETS.map(p=>`<button type="button" data-nb-preset="${p.id}" title="${p.isStamp?'单次点击盖章':'在模型上涂刷绘制'}">${p.label}</button>`).join('');
  $$('#nbPresets [data-nb-preset]').forEach(btn=>btn.onclick=()=>{
    const meta=NORMAL_BRUSH_PRESETS.find(x=>x.id===btn.dataset.nbPreset);
    normalBrush?.set({preset:btn.dataset.nbPreset,mode:meta?.defaultMode||'raise'});
  });
}
if($('#normalBrushToggle'))$('#normalBrushToggle').onclick=()=>normalBrush?.state?.enabled?leaveNormalBrush():enterNormalBrush();
if($('#nbClose'))$('#nbClose').onclick=leaveNormalBrush;
if($('#nbRaise'))$('#nbRaise').onclick=()=>normalBrush?.set({mode:'raise'});
if($('#nbCarve'))$('#nbCarve').onclick=()=>normalBrush?.set({mode:'carve'});
const bindNbSlide=(id,outId,key,mapVal,fmt)=>$(id)&&($(id).oninput=e=>{const v=mapVal(Number(e.target.value));normalBrush?.set({[key]:v});if($(outId))$(outId).textContent=fmt(v);});
bindNbSlide('#nbStrength','#nbStrengthOut','strength',v=>v,v=>v.toFixed(1));
bindNbSlide('#nbSize','#nbSizeOut','size',v=>v,v=>String(Math.round(v)));
bindNbSlide('#nbHard','#nbHardOut','hardness',v=>v/100,v=>`${Math.round(v*100)}%`);
bindNbSlide('#nbAngle','#nbAngleOut','angle',v=>v,v=>`${Math.round(v)}°`);
if($('#nbAlphaBtn'))$('#nbAlphaBtn').onclick=()=>$('#nbAlphaInput')?.click();
if($('#nbAlphaInput'))$('#nbAlphaInput').onchange=async e=>{
  const f=e.target.files?.[0];e.target.value='';
  if(!f)return;
  try{
    if(!normalBrush)enterNormalBrush();
    await normalBrush.setCustomAlpha(await readDataURL(f),f.name.replace(/\.[^.]+$/,''));
    toast(`已载入自定义法线印章「${f.name}」，点击模型表面即可盖章。`);
  }catch(err){toast(err.message,true);}
};
if($('#nbUndo'))$('#nbUndo').onclick=()=>runTask('正在撤销雕刻…',()=>callScene('undo'));
if($('#nbClear'))$('#nbClear').onclick=()=>{if(confirm(t('清除全部 3D 法线雕刻笔触？')))runTask('正在清除雕刻…',()=>callScene('clearNormalPaint'));};
if($('#syncNormalStrength'))$('#syncNormalStrength').oninput=e=>{if($('#syncNormalStrengthVal'))$('#syncNormalStrengthVal').textContent=Number(e.target.value).toFixed(1);};

// ── 跨材质预设切换、AI 颜色转高度快捷入口 & 导出格式切换 ──────────────────────────
const applyPresetButtons=(sel,attr,activeId)=>$$(sel).forEach(b=>b.classList.toggle('active',b.dataset[attr]===activeId));
const syncExportNormalUI=()=>{
  const fmt=state.exportNormalFormat==='directx'?'directx':'opengl';
  $$('#exportNormalFormatBar [data-export-normal-fmt]').forEach(b=>b.classList.toggle('active',b.dataset.exportNormalFmt===fmt));
  if($('#exportNormalDesc'))$('#exportNormalDesc').textContent=fmt==='directx'
    ?'DirectX (−Y 翻转绿通道 · UE5 / 3ds Max 直用)'
    :'OpenGL (+Y 向上 · Blender / Unity 直用)';
};
syncExportNormalUI();
$$('#exportNormalFormatBar [data-export-normal-fmt]').forEach(btn=>btn.onclick=()=>{
  state.exportNormalFormat=btn.dataset.exportNormalFmt==='directx'?'directx':'opengl';
  try{localStorage.setItem('yingwen.exportNormalFormat',state.exportNormalFormat);}catch{}
  syncExportNormalUI();
});

$$('#syncNormalPresets [data-sn-preset]').forEach(btn=>btn.onclick=()=>{
  const id=btn.dataset.snPreset;
  const preset=NORMAL_DETAIL_PRESETS[id];
  if(!preset)return;
  state.syncNormalPreset=id;
  applyPresetButtons('#syncNormalPresets [data-sn-preset]','snPreset',id);
  if($('#syncNormalStrength'))$('#syncNormalStrength').value=String(preset.strength);
  if($('#syncNormalStrengthVal'))$('#syncNormalStrengthVal').textContent=preset.strength.toFixed(1);
  scheduleDraftSave(400);
});

$$('#uvNormalPresets [data-uv-preset]').forEach(btn=>btn.onclick=()=>{
  const id=btn.dataset.uvPreset;
  const preset=NORMAL_DETAIL_PRESETS[id];
  if(!preset)return;
  state.uvNormalPreset=id;
  applyPresetButtons('#uvNormalPresets [data-uv-preset]','uvPreset',id);
  if($('#normalStrength'))$('#normalStrength').value=String(preset.strength);
  if($('#normalStrengthValue'))$('#normalStrengthValue').textContent=preset.strength.toFixed(1);
  scheduleDraftSave(400);
});

if($('#normalFromColorOnly'))$('#normalFromColorOnly').onchange=e=>{
  state.normalFromColorOnly=!!e.target.checked;
  if(state.webRelay&&!state.webRelay.applied&&state.webRelay.channel==='normal'){
    renderWebRelayModal();
  }
  scheduleDraftSave(400);
};

if($('#jumpNormalAdjustBtn'))$('#jumpNormalAdjustBtn').onclick=()=>{
  const layers=scene?.getLayers?.()||[];
  const target=layers.find(l=>l.id===state.syncNormalLayerId)||[...layers].reverse().find(l=>l.channel==='normal');
  if(!target)return toast('请先投射生成法线图层。',true);
  state.selected=target.id;
  refreshLayers();
  showTab('layers');
  $('#layerNormalInspector')?.scrollIntoView?.({behavior:'smooth',block:'nearest'});
};

if($('#aiColorToNormalBtn'))$('#aiColorToNormalBtn').onclick=async()=>{
  if(!state.modelLoaded)return toast('请先导入模型。',true);
  state.normalMode='height';
  state.normalFromColorOnly=true;
  if($('#normalFromColorOnly'))$('#normalFromColorOnly').checked=true;
  const normalTab=$('[data-channel="normal"]');
  if(normalTab)await normalTab.onclick();
  syncNormalModeUI({rerenderRelay:false});
  showTab('project');
  toast('已切换到「基于当前已上色贴图生成黑白高度图 → 物理法线」模式：可直接点「免 API 接力」或「生成当前视角法线」。');
};

// ── 图层法线无损二次微调控制器（#layerNormalInspector） ─────────────────────────────
let layerTuneSeq=0, layerTuneTimer=null;
const getSelectedNormalLayer=()=>(scene?.getLayers?.()||[]).find(l=>l.id===state.selected&&l.channel==='normal')||null;
const setLnStatus=(text,busyFlag=false)=>{
  const el=$('#lnStatus');
  if(!el)return;
  el.textContent=text;
  el.classList.toggle('busy',busyFlag);
};

function syncLayerNormalInspector(){
  const box=$('#layerNormalInspector');
  if(!box)return;
  const layer=getSelectedNormalLayer();
  if(!layer){box.hidden=true;leaveNormalMaskBrush();closeUvMaskSplit();return;}
  if(normalMaskLayerId&&normalMaskLayerId!==layer.id)leaveNormalMaskBrush();
  box.hidden=false;

  const gainPct=Math.round((layer.normalGain??1)*100);
  if($('#lnGain'))$('#lnGain').value=String(gainPct);
  if($('#lnGainVal'))$('#lnGainVal').textContent=`${gainPct}%`;
  if($('#lnInvertXY'))$('#lnInvertXY').checked=!!layer.invertXY;
  if($('#lnMaskBadge'))$('#lnMaskBadge').hidden=!layer.hasMask;
  if(typeof renderLnZonePills==='function')renderLnZonePills(layer);
  syncNormalMaskUI();
  syncUvMaskSplit();

  const recipe=layer.normalRecipe;
  if($('#lnRecipeBox'))$('#lnRecipeBox').hidden=!recipe;
  if(!recipe)return;

  const isColor=recipe.kind!=='projected-height';
  if($('#lnPresets'))$('#lnPresets').hidden=!isColor;
  if($('#lnChromaWrap'))$('#lnChromaWrap').hidden=!isColor;
  if($('#lnNoiseWrap'))$('#lnNoiseWrap').hidden=!isColor;

  const p=recipe.params||{};
  if(isColor)applyPresetButtons('#lnPresets [data-ln-preset]','lnPreset',p.preset||'');
  if($('#lnStrength')){$('#lnStrength').value=String(p.strength??2.6);$('#lnStrengthVal').textContent=Number(p.strength??2.6).toFixed(1);}
  if($('#lnFine')){$('#lnFine').value=String(Math.round((p.fine??1)*100));$('#lnFineVal').textContent=`${Math.round((p.fine??1)*100)}%`;}
  if($('#lnMedium')){$('#lnMedium').value=String(Math.round((p.medium??0.95)*100));$('#lnMediumVal').textContent=`${Math.round((p.medium??0.95)*100)}%`;}
  if($('#lnBroad')){$('#lnBroad').value=String(Math.round((p.broad??0.35)*100));$('#lnBroadVal').textContent=`${Math.round((p.broad??0.35)*100)}%`;}
  if($('#lnChroma')){$('#lnChroma').value=String(Math.round((p.chromaSuppress??0.72)*100));$('#lnChromaVal').textContent=`${Math.round((p.chromaSuppress??0.72)*100)}%`;}
  const noisePct=Math.round(Math.min(100,Math.max(0,((p.noiseFloor??0.004)/0.015)*100)));
  if($('#lnNoise')){$('#lnNoise').value=String(noisePct);$('#lnNoiseVal').textContent=`${noisePct}%`;}
}

function readLnRecipeParams(baseParams){
  return {
    ...(baseParams||{}),
    strength:Number($('#lnStrength')?.value)||2.6,
    fine:(Number($('#lnFine')?.value)||0)/100,
    medium:(Number($('#lnMedium')?.value)||0)/100,
    broad:(Number($('#lnBroad')?.value)||0)/100,
    chromaSuppress:(Number($('#lnChroma')?.value)||0)/100,
    noiseFloor:((Number($('#lnNoise')?.value)||0)/100)*0.015,
  };
}

async function runLayerNormalRebake(layerId,params,{targetSize,busyText,doneText,seq}){
  try{
    setLnStatus(busyText,true);
    const layer=(scene?.getLayers?.()||[]).find(l=>l.id===layerId);
    const recipe=layer?.normalRecipe;
    if(!recipe||seq!==layerTuneSeq)return;

    if(recipe.kind==='uv-color'){
      await scene.rebuildUvNormalLayer(layerId,{size:targetSize,params,recordHistory:false});
    }else if(recipe.kind==='projected-color'||recipe.kind==='projected-height'){
      const srcs=scene.getNormalRecipeSources?.(layerId);
      if(!srcs?.sourceUrl)return;
      const workSize=Math.min(targetSize<=1024?1024:4096,targetSize);
      const synth=recipe.kind==='projected-height'
        ?await heightMapToMultiFreqNormal(srcs.sourceUrl,{maskUrl:srcs.maskUrl,...params,workSize})
        :await colorToAlignedMultiFreqNormal(srcs.sourceUrl,{maskUrl:srcs.maskUrl,...params,workSize});
      if(seq!==layerTuneSeq)return;
      await scene.reprojectNormalLayer(layerId,{imageUrl:synth.url,size:targetSize,params,recordHistory:false});
    }
    if(seq!==layerTuneSeq)return;
    setLnStatus(doneText,false);
    if(targetSize>=state.size){
      refreshLayers();
      sessionGuard.markDirty();
      scheduleDraftSave(500);
    }
  }catch(err){
    if(seq===layerTuneSeq){
      setLnStatus('调整失败',false);
      toast(err.message||'法线微调更新失败。',true);
    }
  }
}

function triggerLayerNormalTune({finalize=false,overrideParams=null}={}){
  const layer=getSelectedNormalLayer();
  if(!layer?.normalRecipe)return;
  const layerId=layer.id;
  const nextParams=overrideParams||{...readLnRecipeParams(layer.normalRecipe.params),preset:overrideParams===null?(layer.normalRecipe.params?.preset||''):overrideParams.preset};
  clearTimeout(layerTuneTimer);
  const seq=++layerTuneSeq;
  if(finalize){
    setLnStatus(`正在同步 ${state.size>=4096?'4K':state.size}…`,true);
    runLayerNormalRebake(layerId,nextParams,{
      targetSize:state.size,
      busyText:`正在同步 ${state.size>=4096?'4K':state.size}…`,
      doneText:`已同步 ${state.size>=4096?'4K':state.size}`,
      seq,
    });
    return;
  }
  const previewSize=Math.min(1024,state.size);
  setLnStatus('1K 预览中…',true);
  layerTuneTimer=setTimeout(()=>{
    runLayerNormalRebake(layerId,nextParams,{
      targetSize:previewSize,
      busyText:'1K 预览中…',
      doneText:'预览就绪（松手精烘 4K）',
      seq,
    });
  },160);
}

if($('#lnGain'))$('#lnGain').oninput=e=>{
  const layer=getSelectedNormalLayer();if(!layer)return;
  const pct=Number(e.target.value)||100;
  if($('#lnGainVal'))$('#lnGainVal').textContent=`${pct}%`;
  scene.setLayer(layer.id,{normalGain:pct/100},{recordHistory:false});
  setLnStatus('深度已实时刷新',false);
};
if($('#lnGain'))$('#lnGain').onchange=()=>{sessionGuard.markDirty();scheduleDraftSave(400);};
if($('#lnInvertXY'))$('#lnInvertXY').onchange=e=>{
  const layer=getSelectedNormalLayer();if(!layer)return;
  scene.setLayer(layer.id,{invertXY:!!e.target.checked},{recordHistory:false});
  setLnStatus(e.target.checked?'凹凸已反转':'方向已还原',false);
  sessionGuard.markDirty();
  scheduleDraftSave(400);
};

$$('#lnPresets [data-ln-preset]').forEach(btn=>btn.onclick=()=>{
  const layer=getSelectedNormalLayer();if(!layer?.normalRecipe)return;
  const preset=NORMAL_DETAIL_PRESETS[btn.dataset.lnPreset];
  if(!preset)return;
  const nextParams={...(layer.normalRecipe.params||{}),...preset,preset:preset.id};
  applyPresetButtons('#lnPresets [data-ln-preset]','lnPreset',preset.id);
  if($('#lnStrength')){$('#lnStrength').value=String(preset.strength);$('#lnStrengthVal').textContent=preset.strength.toFixed(1);}
  if($('#lnFine')){$('#lnFine').value=String(Math.round(preset.fine*100));$('#lnFineVal').textContent=`${Math.round(preset.fine*100)}%`;}
  if($('#lnMedium')){$('#lnMedium').value=String(Math.round(preset.medium*100));$('#lnMediumVal').textContent=`${Math.round(preset.medium*100)}%`;}
  if($('#lnBroad')){$('#lnBroad').value=String(Math.round(preset.broad*100));$('#lnBroadVal').textContent=`${Math.round(preset.broad*100)}%`;}
  if($('#lnChroma')){$('#lnChroma').value=String(Math.round(preset.chromaSuppress*100));$('#lnChromaVal').textContent=`${Math.round(preset.chromaSuppress*100)}%`;}
  const nPct=Math.round((preset.noiseFloor/0.015)*100);
  if($('#lnNoise')){$('#lnNoise').value=String(nPct);$('#lnNoiseVal').textContent=`${nPct}%`;}
  triggerLayerNormalTune({finalize:true,overrideParams:nextParams});
});

for(const [id,outId,fmt] of [
  ['lnStrength','lnStrengthVal',v=>Number(v).toFixed(1)],
  ['lnFine','lnFineVal',v=>`${Math.round(v)}%`],
  ['lnMedium','lnMediumVal',v=>`${Math.round(v)}%`],
  ['lnBroad','lnBroadVal',v=>`${Math.round(v)}%`],
  ['lnChroma','lnChromaVal',v=>`${Math.round(v)}%`],
  ['lnNoise','lnNoiseVal',v=>`${Math.round(v)}%`],
]){
  const el=$(`#${id}`);
  if(!el)continue;
  el.oninput=e=>{
    if($(`#${outId}`))$(`#${outId}`).textContent=fmt(e.target.value);
    triggerLayerNormalTune({finalize:false});
  };
  el.onchange=()=>{
    if($(`#${outId}`))$(`#${outId}`).textContent=fmt(el.value);
    triggerLayerNormalTune({finalize:true});
  };
}

// ── 法线局部蒙版画笔与按材质分区过滤（区分平面衣纹 / 刺绣与金属） ───────────────
function syncNormalMaskUI(){
  const st=normalMaskBrush?.state;
  const active=!!st?.enabled;
  if($('#normalMaskPanel'))$('#normalMaskPanel').hidden=!active;
  $('#lnMaskEraseBtn')?.classList.toggle('active',active&&st.mode==='erase');
  $('#lnMaskPaintOnlyBtn')?.classList.toggle('active',active&&st.mode==='paint');
  if(!st)return;
  $('#nmErase')?.classList.toggle('active',st.mode==='erase');
  $('#nmPaint')?.classList.toggle('active',st.mode==='paint');
  if($('#nmSize')){$('#nmSize').value=String(Math.round(st.size));if($('#nmSizeOut'))$('#nmSizeOut').textContent=String(Math.round(st.size));}
  if($('#nmHard')){$('#nmHard').value=String(Math.round(st.hardness*100));if($('#nmHardOut'))$('#nmHardOut').textContent=`${Math.round(st.hardness*100)}%`;}
  if($('#nmFlow')){$('#nmFlow').value=String(Math.round(st.flow*100));if($('#nmFlowOut'))$('#nmFlowOut').textContent=`${Math.round(st.flow*100)}%`;}
}
function leaveNormalMaskBrush(){
  if(!normalMaskBrush?.state?.enabled){normalMaskLayerId=null;syncNormalMaskUI();return;}
  normalMaskBrush.setEnabled(false);
  normalMaskLayerId=null;
  syncNormalMaskUI();
}
function enterNormalMaskBrush(mode='erase'){
  if(!state.modelLoaded)return toast('请先导入模型。',true);
  const layer=getSelectedNormalLayer();
  if(!layer)return toast('请先在「图层」里选中一条法线图层。',true);
  closeUvMaskSplit();
  if(brush?.isActive())resetBrush();
  leaveNormalBrush();
  if(state.channel==='roughness'||state.channel==='metalness')leaveOrmMode();
  clearWebRelay({unlock:true});
  callScene('unlockView');syncLock();
  if(!normalMaskBrush){
    normalMaskBrush=createLayerMaskBrush({
      host:$('#viewport'),
      setOrbit:on=>scene.setOrbit(on),
      onChange:syncNormalMaskUI,
      onStroke:async({image,mode:strokeMode,aspect})=>{
        const targetId=normalMaskLayerId||getSelectedNormalLayer()?.id;
        if(!targetId)return;
        await callScene('paintLayerMask',{layerId:targetId,image,mode:strokeMode,aspect});
        refreshLayers();
      },
    });
  }
  normalMaskLayerId=layer.id;
  normalMaskBrush.set({mode});
  normalMaskBrush.setEnabled(true);
  syncNormalMaskUI();
  toast(mode==='erase'?'法线蒙版擦除模式：在衣服平面印花区涂刷即可抹平退回原法线；按住空格旋转视角。':'法线蒙版绘制模式：只刷出需要立体的刺绣或金属扣部位；按住空格旋转视角。');
}
function renderLnZonePills(layer){
  const wrap=$('#lnZonePills'), btn=$('#lnZoneFilterBtn');
  if(!wrap)return;
  const zs=scene.getZones?.();
  const show=Boolean(zoneFilterExpanded&&zs&&zs.length&&layer);
  wrap.hidden=!show;
  btn?.classList.toggle('active',show);
  if(!show){wrap.innerHTML='';return;}
  const selectedSet=new Set(Array.isArray(layer.maskZoneSelection)?layer.maskZoneSelection:zs.map(z=>z.index));
  const seen={};
  wrap.innerHTML=zs.map(v=>{
    seen[v.label]=(seen[v.label]||0)+1;
    const name=zs.filter(x=>x.label===v.label).length>1?`${v.label} ${seen[v.label]}`:v.label;
    const checked=selectedSet.has(v.index);
    return `<label class="ln-zone-pill${checked?' checked':''}" data-ln-zone="${v.index}" title="取消勾选即可抹平「${escapeHTML(name)}」区域的法线（占 ${Math.round(v.share*100)}%）"><input type="checkbox" ${checked?'checked':''} data-ln-zone-chk="${v.index}"><span class="ln-zone-swatch" style="background:${v.color}"></span><span>${escapeHTML(name)} ${Math.round(v.share*100)}%</span></label>`;
  }).join('');
  wrap.querySelectorAll('[data-ln-zone]').forEach(el=>{
    const idx=Number(el.dataset.lnZone);
    el.onmouseenter=()=>scene.highlightZone?.(idx);
    el.onmouseleave=()=>scene.highlightZone?.(null);
  });
  wrap.querySelectorAll('[data-ln-zone-chk]').forEach(chk=>{
    chk.onchange=async()=>{
      const cur=getSelectedNormalLayer();if(!cur)return;
      const allowed=[...wrap.querySelectorAll('[data-ln-zone-chk]:checked')].map(c=>Number(c.dataset.lnZoneChk));
      await callScene('applyZonesToLayerMask',cur.id,allowed);
      refreshLayers();
      setLnStatus('材质过滤已应用',false);
    };
  });
}
if($('#lnMaskEraseBtn'))$('#lnMaskEraseBtn').onclick=()=>{
  if(normalMaskBrush?.state?.enabled&&normalMaskBrush.state.mode==='erase')return leaveNormalMaskBrush();
  enterNormalMaskBrush('erase');
};
if($('#lnMaskPaintOnlyBtn'))$('#lnMaskPaintOnlyBtn').onclick=async()=>{
  const layer=getSelectedNormalLayer();
  if(!layer)return toast('请先选中一个法线图层。',true);
  if(normalMaskBrush?.state?.enabled&&normalMaskBrush.state.mode==='paint')return leaveNormalMaskBrush();
  await callScene('fillLayerMask',layer.id,0);
  refreshLayers();
  enterNormalMaskBrush('paint');
};
if($('#lnZoneFilterBtn'))$('#lnZoneFilterBtn').onclick=()=>runTask('正在分析材质分区并过滤法线…',async()=>{
  const layer=getSelectedNormalLayer();
  if(!layer)return toast('请先选中一个法线图层。',true);
  if(!scene.getZones?.()){
    await callScene('computeZones',{count:6});
    renderZones();
    zoneFilterExpanded=true;
  }else{
    zoneFilterExpanded=!zoneFilterExpanded;
  }
  renderLnZonePills(layer);
  if(zoneFilterExpanded)toast('悬停胶囊可高亮对应 3D 部位；取消勾选「布料/皮肤」即可把平面印花抹平。');
});
if($('#nmExit'))$('#nmExit').onclick=leaveNormalMaskBrush;
if($('#nmErase'))$('#nmErase').onclick=()=>normalMaskBrush?.set({mode:'erase'});
if($('#nmPaint'))$('#nmPaint').onclick=()=>normalMaskBrush?.set({mode:'paint'});
const bindNmSlide=(id,outId,key,mapVal,fmt)=>$(id)&&($(id).oninput=e=>{const v=mapVal(Number(e.target.value));normalMaskBrush?.set({[key]:v});if($(outId))$(outId).textContent=fmt(v);});
bindNmSlide('#nmSize','#nmSizeOut','size',v=>v,v=>String(Math.round(v)));
bindNmSlide('#nmHard','#nmHardOut','hardness',v=>v/100,v=>`${Math.round(v*100)}%`);
bindNmSlide('#nmFlow','#nmFlowOut','flow',v=>v/100,v=>`${Math.round(v*100)}%`);
if($('#nmFillBlack'))$('#nmFillBlack').onclick=async()=>{const l=getSelectedNormalLayer();if(!l)return;await callScene('fillLayerMask',l.id,0);normalMaskBrush?.set({mode:'paint'});refreshLayers();};
if($('#nmFillWhite'))$('#nmFillWhite').onclick=async()=>{const l=getSelectedNormalLayer();if(!l)return;await callScene('fillLayerMask',l.id,255);refreshLayers();};
if($('#nmInvert'))$('#nmInvert').onclick=async()=>{const l=getSelectedNormalLayer();if(!l)return;await callScene('invertLayerMask',l.id);refreshLayers();};
if($('#nmUndo'))$('#nmUndo').onclick=async()=>{const l=getSelectedNormalLayer();if(!l)return;if(!(await callScene('undoLayerMask',l.id)))toast('没有可撤销的蒙版操作。');else refreshLayers();};

// ── 3D + 2D UV 双分屏法线局部蒙版精修 ───────────────────────────────────────────────
function syncUvMaskSplitControls(){
  const st=uvMaskEditor?.getState?.()||{tool:'island',mode:'erase',base:'color',showWire:true,size:44,hardness:0.35,flow:0.9};
  $('#lnMaskUvSplitBtn')?.classList.toggle('active',uvMaskSplitOpen);
  $('#uvToolIsland')?.classList.toggle('active',st.tool==='island');
  $('#uvToolBrush')?.classList.toggle('active',st.tool==='brush');
  $('#uvModeErase')?.classList.toggle('active',st.mode==='erase');
  $('#uvModePaint')?.classList.toggle('active',st.mode==='paint');
  $('#uvBaseColor')?.classList.toggle('active',st.base==='color');
  $('#uvBaseNormal')?.classList.toggle('active',st.base==='normal');
  if($('#uvShowWire'))$('#uvShowWire').checked=!!st.showWire;
  if($('#uvBrushRow'))$('#uvBrushRow').hidden=st.tool!=='brush';
  if($('#uvBrushSize')){$('#uvBrushSize').value=String(Math.round(st.size));if($('#uvBrushSizeOut'))$('#uvBrushSizeOut').textContent=String(Math.round(st.size));}
  if($('#uvBrushHard')){$('#uvBrushHard').value=String(Math.round(st.hardness*100));if($('#uvBrushHardOut'))$('#uvBrushHardOut').textContent=`${Math.round(st.hardness*100)}%`;}
  if($('#uvBrushFlow')){$('#uvBrushFlow').value=String(Math.round(st.flow*100));if($('#uvBrushFlowOut'))$('#uvBrushFlowOut').textContent=`${Math.round(st.flow*100)}%`;}
}
function closeUvMaskSplit(){
  if(!uvMaskSplitOpen&&$('#uvMaskPane')?.hidden){$('#lnMaskUvSplitBtn')?.classList.remove('active');return;}
  uvMaskSplitOpen=false;
  if($('#uvMaskPane'))$('#uvMaskPane').hidden=true;
  $('#viewportStage')?.classList.remove('split-uv');
  $('.app-shell')?.classList.remove('uv-split-wide');
  $('#lnMaskUvSplitBtn')?.classList.remove('active');
  window.dispatchEvent(new Event('resize'));
}
function syncUvMaskSplit(){
  if(!uvMaskSplitOpen){$('#lnMaskUvSplitBtn')?.classList.remove('active');return;}
  const layer=getSelectedNormalLayer();
  if(!state.modelLoaded||!layer){closeUvMaskSplit();return;}
  const ctxData=scene.getLayerMaskUvContext?.(layer.id,uvMaskRecordKey);
  if(!ctxData){closeUvMaskSplit();return;}
  uvMaskRecordKey=ctxData.activeKey;
  const sel=$('#uvMaskMaterial');
  if(sel){
    sel.hidden=ctxData.records.length<=1;
    sel.innerHTML=ctxData.records.map(r=>`<option value="${escapeHTML(r.key)}">${escapeHTML(r.label)}</option>`).join('');
    sel.value=ctxData.activeKey;
  }
  uvMaskEditor?.setContext(ctxData);
  syncUvMaskSplitControls();
}
function openUvMaskSplit(){
  if(!state.modelLoaded)return toast('请先导入模型。',true);
  const layer=getSelectedNormalLayer();
  if(!layer)return toast('请先在「图层」里选中一条法线图层。',true);
  leaveNormalMaskBrush();
  if(brush?.isActive())resetBrush();
  leaveNormalBrush();
  if(state.channel==='roughness'||state.channel==='metalness')leaveOrmMode();
  clearWebRelay({unlock:true});
  callScene('unlockView');syncLock();
  if(!uvMaskEditor&&$('#uvMaskPane')&&$('#uvMaskCanvas')){
    uvMaskEditor=createUvMaskEditor({
      pane:$('#uvMaskPane'),
      canvas:$('#uvMaskCanvas'),
      tipEl:$('#uvIslandTip'),
      onApplyIsland:async({layerId,recordKey,islandId,mode})=>{
        await callScene('applyUvIslandToLayerMask',{layerId,recordKey,islandId,mode});
        refreshLayers();
        syncUvMaskSplit();
        setLnStatus(mode==='erase'?'已擦除整块 UV 岛':'已恢复整块 UV 岛',false);
      },
      onPaintStroke:async({layerId,recordKey,points,radiusNorm,hardness,flow,mode})=>{
        await callScene('paintLayerMask2D',{layerId,recordKey,points,radiusNorm,hardness,flow,mode});
        refreshLayers();
        syncUvMaskSplit();
        setLnStatus(mode==='erase'?'2D 画笔已抹平':'2D 画笔已恢复',false);
      },
      onStateChange:()=>syncUvMaskSplitControls(),
    });
  }
  uvMaskSplitOpen=true;
  if($('#uvMaskPane'))$('#uvMaskPane').hidden=false;
  $('#viewportStage')?.classList.add('split-uv');
  $('.app-shell')?.classList.add('uv-split-wide');
  syncUvMaskSplit();
  window.dispatchEvent(new Event('resize'));
  requestAnimationFrame(()=>uvMaskEditor?.render());
  toast('已打开 3D + 2D UV 分屏精修：右侧点选整块 UV 岛或切换 2D 画笔精准抹平，左侧 3D 实时同步。');
}
if($('#lnMaskUvSplitBtn'))$('#lnMaskUvSplitBtn').onclick=()=>uvMaskSplitOpen?closeUvMaskSplit():openUvMaskSplit();
if($('#nmUvSplitBtn'))$('#nmUvSplitBtn').onclick=openUvMaskSplit;
if($('#uvMaskClose'))$('#uvMaskClose').onclick=closeUvMaskSplit;
if($('#uvMaskMaterial'))$('#uvMaskMaterial').onchange=e=>{uvMaskRecordKey=e.target.value;syncUvMaskSplit();};
if($('#uvBaseColor'))$('#uvBaseColor').onclick=()=>uvMaskEditor?.set({base:'color'});
if($('#uvBaseNormal'))$('#uvBaseNormal').onclick=()=>uvMaskEditor?.set({base:'normal'});
if($('#uvShowWire'))$('#uvShowWire').onchange=e=>uvMaskEditor?.set({showWire:e.target.checked});
if($('#uvResetView'))$('#uvResetView').onclick=()=>uvMaskEditor?.resetView();
if($('#uvToolIsland'))$('#uvToolIsland').onclick=()=>uvMaskEditor?.set({tool:'island'});
if($('#uvToolBrush'))$('#uvToolBrush').onclick=()=>uvMaskEditor?.set({tool:'brush'});
if($('#uvModeErase'))$('#uvModeErase').onclick=()=>uvMaskEditor?.set({mode:'erase'});
if($('#uvModePaint'))$('#uvModePaint').onclick=()=>uvMaskEditor?.set({mode:'paint'});
const bindUvSlide=(id,outId,key,mapVal,fmt)=>$(id)&&($(id).oninput=e=>{const v=mapVal(Number(e.target.value));uvMaskEditor?.set({[key]:v});if($(outId))$(outId).textContent=fmt(v);});
bindUvSlide('#uvBrushSize','#uvBrushSizeOut','size',v=>v,v=>String(Math.round(v)));
bindUvSlide('#uvBrushHard','#uvBrushHardOut','hardness',v=>v/100,v=>`${Math.round(v*100)}%`);
bindUvSlide('#uvBrushFlow','#uvBrushFlowOut','flow',v=>v/100,v=>`${Math.round(v*100)}%`);
if($('#uvFillBlack'))$('#uvFillBlack').onclick=async()=>{const l=getSelectedNormalLayer();if(!l)return;await callScene('fillLayerMask',l.id,0);uvMaskEditor?.set({mode:'paint'});refreshLayers();syncUvMaskSplit();};
if($('#uvFillWhite'))$('#uvFillWhite').onclick=async()=>{const l=getSelectedNormalLayer();if(!l)return;await callScene('fillLayerMask',l.id,255);refreshLayers();syncUvMaskSplit();};
if($('#uvInvert'))$('#uvInvert').onclick=async()=>{const l=getSelectedNormalLayer();if(!l)return;await callScene('invertLayerMask',l.id);refreshLayers();syncUvMaskSplit();};
if($('#uvUndo'))$('#uvUndo').onclick=async()=>{const l=getSelectedNormalLayer();if(!l)return;if(!(await callScene('undoLayerMask',l.id)))toast('没有可撤销的蒙版操作。');else{refreshLayers();syncUvMaskSplit();}};

refreshLayers();updateButtons();renderParts();syncCut();new ResizeObserver(updateFrame).observe($('#viewport'));updateFrame();

$('#modelSelect').onchange=e=>{showModelFacts(e.target.value);$('#customModel').hidden=e.target.value!=='__custom';if(e.target.value!=='__custom')state.api.model=e.target.value;localStorage.setItem('texture-workbench-model',state.api.model);};
// 已移除 Seedream 系列，默认统一使用 GPT Image 2（标准 1024x1024，五官与轮廓对齐更稳）
const FRIENDLY={'gpt-image-2':'GPT Image 2 · 推荐','gpt-image-1.5':'GPT Image 1.5','gpt-image-1':'GPT Image 1','gpt-image-2.5-sunburst':'GPT Image 2.5 Sunburst','gpt-image-2.5-flare':'GPT Image 2.5 Flare','gemini-3-pro-image-preview':'Gemini 3 Pro · 1K · 较快','gemini-3.1-flash-image-preview':'Gemini 3.1 Flash · 1K','flux-kontext-pro':'Flux Kontext Pro · 1K','flux-kontext-max':'Flux Kontext Max · 1K'};
const modelLabel=m=>FRIENDLY[m]||m;
const MEASURED={'gpt-image-2':'默认推荐：使用 1024×1024 标准尺寸，人脸五官与参考图贴合更稳定。','gpt-image-1.5':'GPT Image 1.5，标准 1024×1024。','gpt-image-1':'GPT Image 1，标准 1024×1024。','gemini-3-pro-image-preview':'实测：返回 1024×1024，约 30 秒，轮廓基本贴合。','gemini-3.1-flash-image-preview':'实测：返回 1024×1024，会重画轮廓，不适合投射。','gpt-image-2.5-sunburst':'请求 1024×1024 或 2048×2048。','gpt-image-2.5-flare':'未实测。','flux-kontext-pro':'实测：返回 1024×1024，约 77 秒，偏柔。'};
function showModelFacts(model){const txt=MEASURED[model]||'请求尺寸只是参数，实际尺寸以返回图片为准。';$('#modelFacts').textContent=txt;$('#modelFacts').title=txt;}
async function refreshModels(){const button=$('#refreshModels');button.disabled=true;try{const r=await fetch('/api/models');const j=await r.json();if(!r.ok)throw Error(j.error||'模型列表读取失败');const filtered=(j.models||[]).filter(m=>!/seedream/i.test(m));const models=filtered.length?filtered:['gpt-image-2'];const current=localStorage.getItem('texture-workbench-model');$('#modelSelect').innerHTML=models.map(m=>`<option value="${escapeHTML(m)}">${escapeHTML(modelLabel(m))}</option>`).join('')+'<option value="__custom">手动输入模型名称…</option>';if(current&&models.includes(current))$('#modelSelect').value=current;else if(models.includes('gpt-image-2'))$('#modelSelect').value='gpt-image-2';else $('#modelSelect').value=models[0];state.api.model=$('#modelSelect').value;localStorage.setItem('texture-workbench-model',state.api.model);if(/^gpt-image/i.test(state.api.model)&&$('#apiSize').value.trim()==='4096x4096')$('#apiSize').value='1024x1024';showModelFacts(state.api.model);$('#customModel').hidden=true;}catch(e){toast(e.message,true);}finally{button.disabled=false;}}
$('#refreshModels').onclick=refreshModels;
fetch('/api/config').then(r=>r.json()).then(config=>{applyServerConfig(config);if(!config.configured){setTimeout(openAPI,600);return;}if(config.model)state.api.model=config.model;return refreshModels();}).catch(()=>applyServerConfig({configured:false}));

// ── 启动自动恢复与历史快照一键回档 ───────────────────────────────────────────────
const RESTORE_GUARD_KEY='yingwen-restore-guard';

/**
 * 将加载出的历史存档（meta + blobs）完整应用回 3D 视口、图层、参考图与表单状态。
 */
async function applyLoadedSnapshot(snapshot){
  const {id,meta,blobs}=snapshot;
  draftState.restoring=true;
  leaveNormalBrush?.();
  leaveNormalMaskBrush?.();
  try{
    status('正在恢复存档进度…');
    restoredPartKeys.clear();
    state.sources={color:null,normal:null,emissive:null};
    discardSource({skipSave:true});
    state.multi=null;
    renderFaceGrid();
    setCompare(false);
    setWireframe(false);
    sessionGuard.reset();

    const ui=meta.ui||{};
    if(ui.size&&$('#resolutionSelect')){
      const opt=[...$('#resolutionSelect').options].find(o=>Number(o.value)===Number(ui.size));
      if(opt){
        state.size=Number(ui.size);
        $('#resolutionSelect').value=String(state.size);
        $('#canvasSize').textContent=`${state.size} × ${state.size}`;
        updateMemoryNote();
      }
    }
    if($('#promptInput'))$('#promptInput').value=typeof ui.prompt==='string'?ui.prompt:'';
    if($('#apiSize'))$('#apiSize').value=typeof ui.apiSize==='string'?ui.apiSize:'1024x1024';
    if($('#closeupToggle')){
      $('#closeupToggle').checked=!!ui.closeup;
      $('#closeupNote').hidden=!ui.closeup;
    }
    const nextMode=ui.mode&&['edits','generations'].includes(ui.mode)?ui.mode:'edits';
    state.mode=nextMode;
    const modeBtn=$(`[data-generation="${nextMode}"]`);
    if(modeBtn)activateWithin('[data-generation]',modeBtn);
    $('#generationHint').hidden=state.mode==='edits';
    state.normalMode=ui.normalMode==='normal'?'normal':'height';
    state.normalFromColorOnly=ui.normalFromColorOnly!==false;
    if(ui.syncNormalPreset&&NORMAL_DETAIL_PRESETS[ui.syncNormalPreset]){
      state.syncNormalPreset=ui.syncNormalPreset;
      applyPresetButtons('#syncNormalPresets [data-sn-preset]','snPreset',state.syncNormalPreset);
      if($('#syncNormalStrength'))$('#syncNormalStrength').value=String(NORMAL_DETAIL_PRESETS[state.syncNormalPreset].strength);
      if($('#syncNormalStrengthVal'))$('#syncNormalStrengthVal').textContent=NORMAL_DETAIL_PRESETS[state.syncNormalPreset].strength.toFixed(1);
    }
    if(ui.uvNormalPreset&&NORMAL_DETAIL_PRESETS[ui.uvNormalPreset]){
      state.uvNormalPreset=ui.uvNormalPreset;
      applyPresetButtons('#uvNormalPresets [data-uv-preset]','uvPreset',state.uvNormalPreset);
      if($('#normalStrength'))$('#normalStrength').value=String(NORMAL_DETAIL_PRESETS[state.uvNormalPreset].strength);
      if($('#normalStrengthValue'))$('#normalStrengthValue').textContent=NORMAL_DETAIL_PRESETS[state.uvNormalPreset].strength.toFixed(1);
    }
    if(ui.heightSynth&&typeof ui.heightSynth==='object'){
      state.heightSynth={...state.heightSynth,...ui.heightSynth};
    }
    syncNormalModeUI({rerenderRelay:false});

    const restoredRefs=[];
    for(const rMeta of meta.references||[]){
      const blob=rMeta.blobKey?blobs.get(rMeta.blobKey):null;
      if(!blob)continue;
      const dataUrl=await blobToDataUrl(blob);
      restoredRefs.push({id:rMeta.id||crypto.randomUUID(),name:rMeta.name||'参考图',role:rMeta.role||'auto',dataUrl,blobKey:rMeta.blobKey});
    }
    state.references=restoredRefs;
    state.activeRefId=meta.activeRefId&&restoredRefs.some(r=>r.id===meta.activeRefId)?meta.activeRefId:(restoredRefs[0]?.id||null);
    state.refOnlyActive=!!meta.refOnlyActive;
    renderReferences();

    let modelRestored=false;
    if(meta.model?.blobKey){
      modelRestored=await scene.restoreSession(meta,blobs);
    }
    if(modelRestored){
      state.modelLoaded=true;
      $('#orientBox').hidden=false;
      if(meta.model.name){$('#projectName').setAttribute('data-no-i18n','1');$('#projectName').textContent=meta.model.name;}else{$('#projectName').removeAttribute('data-no-i18n');$('#projectName').textContent='已恢复项目';}
      if(meta.model.fileName||meta.model.name){$('#modelLabel').setAttribute('data-no-i18n','1');$('#modelLabel').textContent=meta.model.fileName||meta.model.name;}else{$('#modelLabel').removeAttribute('data-no-i18n');$('#modelLabel').textContent='已恢复模型';}
      const currentParts=scene.getAssemblyParts?.()||[];
      const metaParts=meta.model.parts||[];
      currentParts.forEach((cp,idx)=>{
        const oldKey=idx===0?meta.model.blobKey:metaParts[idx]?.blobKey;
        if(oldKey)restoredPartKeys.set(cp.id,oldKey);
      });
      const currentAux=scene.getSessionData?.()?.model?.auxRecords||[];
      for(const aux of meta.model.auxBlobs||[]){
        const match=currentAux.find(a=>a.recordIdx===aux.recordIdx);
        if(match?.aoCanvas&&aux.aoBlobKey)auxCanvasKeys.set(match.aoCanvas,aux.aoBlobKey);
        if(match?.ormBase&&aux.ormBaseBlobKey)auxCanvasKeys.set(match.ormBase,aux.ormBaseBlobKey);
      }
      renderAssembly();
      renderParts();
      syncCut();
      refreshLayers();
      renderZones();
      syncHero();
      updateMeshStats();
    }else{
      if(state.modelLoaded||scene.getLayers?.()?.length)scene.clearModel?.();
      state.modelLoaded=false;
      $('#orientBox').hidden=true;
      $('#assemblyBox').hidden=true;
      $('#partsBox').hidden=true;
      $('#projectName').removeAttribute('data-no-i18n');
      $('#projectName').textContent='未导入模型';
      $('#modelLabel').removeAttribute('data-no-i18n');
      $('#modelLabel').textContent='导入你的模型';
      state.selected=null;
      refreshLayers();
      renderZones();
      syncHero();
      updateMeshStats();
    }

    const nextCh=ui.channel&&['color','normal','emissive'].includes(ui.channel)?ui.channel:'color';
    state.channel=nextCh;
    const chBtn=$(`[data-channel="${nextCh}"]`);
    if(chBtn)activateWithin('[data-channel]',chBtn);
    $('.app-shell')?.setAttribute('data-channel',nextCh);
    $('#generateLabel').textContent=state.channel==='normal'?'生成当前视角法线':state.channel==='emissive'?'生成当前视角自发光':'生成当前视角贴图';
    $('#channelLabel').textContent=state.channel==='normal'?'法线贴图':state.channel==='emissive'?'自发光':'基础颜色';
    $('#emissiveRow').hidden=state.channel!=='emissive';
    $('#normalSection').hidden=state.channel!=='normal';
    $('#normalSpaceRow').hidden=state.channel!=='normal';

    for(const [ch,pm] of Object.entries(meta.pendingSources||{})){
      if(!pm?.blobKey)continue;
      const blob=blobs.get(pm.blobKey);
      if(!blob)continue;
      const url=await blobToDataUrl(blob);
      const snap=pm.snapshot?scene.deserializeSnapshot(pm.snapshot):null;
      state.sources[ch]={
        url,
        name:pm.name||'待投射图片',
        projectionSnapshot:snap,
        generation:pm.generation||null,
        width:pm.width||0,
        height:pm.height||0,
        blobKey:pm.blobKey,
      };
    }
    const activePending=state.sources[state.channel];
    if(activePending){
      await loadSource(activePending.url,activePending.name,activePending.projectionSnapshot,activePending.generation,{skipSave:true,silent:true,blobKey:activePending.blobKey});
    }

    currentProjectId=id||meta.id||crypto.randomUUID();
    currentProjectTitle=meta.title||'';
    if(meta.dirty)sessionGuard.markDirty();
    draftState.hasDraft=true;
    draftState.savedAt=meta.savedAt||null;
    updateButtons();
    syncLock();
    updateSaveBadge();
    return {modelRestored,refCount:restoredRefs.length,layerCount:meta.layers?.length||0};
  }finally{
    draftState.restoring=false;
    status('实时 3D 预览');
    if($('#bottomStatus')?.textContent==='正在恢复存档进度…')$('#bottomStatus').textContent='准备就绪';
  }
}

async function restoreDraftOnBoot(){
  let historyCount=0;
  try{
    const h=await projectStore.listHistory();
    historyCount=h.items.length;
    updateHistoryBadge(historyCount);
  }catch{}

  try{
    if(sessionStorage.getItem(RESTORE_GUARD_KEY)==='1'){
      draftState.hasDraft=historyCount>0;
      updateSaveBadge();
      toast('上次恢复本地草稿时异常中断，已跳过自动恢复（可在顶部「历史存档」或「清空草稿」处理）。',true);
      return;
    }
  }catch{}

  let snapshot=null;
  try{
    snapshot=await projectStore.loadSnapshot();
  }catch(e){
    toast(`读取本地草稿失败：${e.message}`,true);
    return;
  }
  if(!snapshot?.meta){updateSaveBadge();return;}

  try{
    try{sessionStorage.setItem(RESTORE_GUARD_KEY,'1');}catch{}
    const info=await applyLoadedSnapshot(snapshot);
    const summary=[];
    if(info.modelRestored)summary.push(`模型「${snapshot.meta.model.name}」`);
    if(info.layerCount)summary.push(`${info.layerCount} 个图层`);
    if(info.refCount)summary.push(`${info.refCount} 张参考图`);
    if(summary.length)toast(`已自动恢复上次进度（${summary.join(' · ')}）。`);
  }finally{
    try{sessionStorage.removeItem(RESTORE_GUARD_KEY);}catch{}
  }
}

restoreDraftOnBoot().finally(()=>{bootPending=false;});
