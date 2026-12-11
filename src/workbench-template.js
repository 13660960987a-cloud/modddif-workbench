import { icon as I, brandLogoSVG } from './icons.js';

/**
 * 构建工作台主界面 HTML 骨架。
 * 拆分出静态模板，降低 main.js 维护复杂度并保持 DOM ID 与现有样式完全兼容。
 */
export function buildWorkbenchHTML() {
  return `
<div class="app-shell" data-channel="color">
  <header class="topbar">
    <div class="brand">
      <button type="button" class="icon-button panel-toggle-btn" id="toggleLeftPanel" title="收起 / 展开左侧栏" aria-pressed="false">${I('panelLeft', 16)}</button>
      <div class="brand-mark" aria-hidden="true">${brandLogoSVG()}</div>
      <div class="brand-name">映纹工坊</div>
      <div class="project-pill"><span class="project-dot"></span><span class="project-name" id="projectName">未导入模型</span></div>
      <button type="button" class="save-badge" id="saveBadge" hidden title="点击立即将当前进度暂存到浏览器本地"><span class="save-dot"></span><span id="saveBadgeText"></span></button>
      <button type="button" class="quiet-text draft-clear-btn" id="clearDraftBtn" hidden title="清空浏览器本地自动暂存的草稿并重新开始">清空草稿</button>
    </div>
    <nav class="mode-nav" aria-label="贴图通道">
      <button class="active channel-tab" data-channel="color" title="基础颜色 (1)">${I('image')}<span>颜色</span></button>
      <button class="channel-tab" data-channel="normal" title="法线贴图 (2)">${I('layers')}<span>法线</span></button>
      <button class="channel-tab" data-channel="emissive" title="自发光贴图：眼睛、宝石、符文等会发光的地方 (3)">${I('wand')}<span>自发光</span></button>
      <button class="channel-tab" data-channel="roughness" title="粗糙度：用画笔刷，白 = 粗糙，黑 = 光滑 (4)">${I('layers')}<span>粗糙度</span></button>
      <button class="channel-tab" data-channel="metalness" title="金属度：用画笔刷，白 = 金属，黑 = 非金属 (5)">${I('cube')}<span>金属度</span></button>
    </nav>
    <div class="top-actions">
      <label class="resolution" title="导出贴图的分辨率">贴图<select id="resolutionSelect" aria-label="贴图分辨率"><option value="8192">8K</option><option value="4096" selected>4K</option><option value="2048">2K</option><option value="1024">1K</option></select></label>
      <button type="button" class="top-text-button history-btn" id="historyBtn" title="查看并切换最近保存的历史项目与版本快照">${I('history', 15)}<span>历史存档</span><span class="history-count" id="historyCount" hidden>0</span></button>
      <div class="more-menu-wrap" id="moreMenuWrap">
        <button type="button" class="icon-button more-menu-btn" id="moreMenuBtn" title="更多工具" aria-haspopup="menu" aria-expanded="false">${I('more', 16)}</button>
        <div class="more-menu-popover" id="moreMenuPopover" role="menu" hidden>
          <div id="moreMenuBatchSlot"></div>
          <button type="button" class="more-menu-item" id="aiSkillBtn" title="复制全链路 AI Skill 接入指令、同步命令或导出单页参考文档">${I('wand', 14)}<span data-no-i18n="1">AI Skill</span></button>
          <button type="button" class="more-menu-item" id="apiSettings">${I('settings', 14)}<span>接口设置</span></button>
          <div class="more-menu-divider"></div>
          <button type="button" class="more-menu-item" id="zenModeBtn" title="一键隐藏 / 显示两侧面板，沉浸查看 3D 模型" aria-pressed="false">${I('maximize', 14)}<span>专注看模</span></button>
          <button type="button" class="more-menu-item" id="themeToggleBtn" title="切换石膏画廊 / 暗室工坊界面主题">${I('sunMoon', 14)}<span>切换深浅主题</span></button>
          <div class="more-menu-divider"></div>
          <label class="more-menu-lang" title="界面语言 / Language" data-no-i18n="1">${I('globe', 14)}<select id="langSelect" aria-label="Language" data-no-i18n="1"><option value="zh-CN">简体中文</option><option value="en">English</option><option value="ja">日本語</option><option value="ko">한국어</option></select></label>
        </div>
      </div>
      <button class="top-export" id="exportBtn">${I('download', 15)}<span>导出贴图</span></button>
      <button type="button" class="icon-button panel-toggle-btn" id="toggleRightPanel" title="收起 / 展开右侧栏" aria-pressed="false">${I('panelRight', 16)}</button>
    </div>
  </header>

  <div class="workspace">
    <aside class="left-panel">
      <section class="panel-section generate-section" data-left-section="create">
        <div class="section-head"><span class="section-title">生成贴图</span><span class="api-hint-inline" id="apiStatus" title="未配置密钥 · 可点右上角「接口设置」，或直接使用免 API 接力">未配置密钥</span></div>
        <div class="segmented gen-engine-seg" id="genEngineSeg" role="group" aria-label="生图引擎切换">
          <button type="button" class="active" data-gen-engine="cloud">云端 API</button>
          <button type="button" data-gen-engine="comfy" title="连接本机 ComfyUI，用 Depth + Normal 几何控制网像素级锁死五官与轮廓">本地 ComfyUI（几何硬控）</button>
        </div>
        <div id="cloudGenWrap">
          <button class="generate-btn" id="generateBtn"><span class="spark">✦</span><span id="generateLabel">生成当前视角贴图</span></button>
          <button class="secondary-button" id="cancelGenerate" hidden>取消生成</button>
          <div class="gen-action-pair">
            <button type="button" class="secondary-button relay-trigger-btn" id="webRelayBtn" title="无需 API 密钥：锁定视角，一键复制无光基准图、主参考与提示词，去 ChatGPT / Gemini 网页端生图后粘贴回来自动抠底投射">${I('copy', 13)}<span id="webRelayLabel">免 API 接力</span></button>
            <button class="generate-btn secondary-generate" id="sixBtn" title="调用 API 并发生成 6 个视角并自动合并投射"><span class="spark">✦</span><span id="sixLabel">一键生成 6 面</span></button>
          </div>
          <button class="secondary-button" id="sixCancel" hidden>取消六面生成</button>
          <div class="face-grid" id="faceGrid"></div>
          <button class="secondary-button" id="sixMerge" hidden>按勾选重新合并投射</button>
          <div class="single-opts-row">
            <label class="checkbox-row closeup-row" title="先把要加细节的地方放大到占满画面，仅重绘可见区域并自动边缘渐隐融合"><input type="checkbox" id="closeupToggle">局部放大</label>
            <div class="segmented compact-seg"><button data-generation="edits" class="active">参考图</button><button data-generation="generations">纯文字</button></div>
          </div>
          <p class="muted-note closeup-note" id="closeupNote" hidden>画面里只截这一块去生成，投射时边缘自动渐隐，和周围已贴好的部分融合。</p>
          <p id="generationHint" class="muted-note" hidden></p>
          <details class="gen-settings tech-defaults-box">
            <summary>模型与对齐锁（默认已配好）</summary>
            <div class="geo-lock-opts" aria-label="源头几何对齐锁">
              <label class="checkbox-row" title="自动以正交紧裁切让模型占满 1:1 画幅，消除透视畸变与废边距"><input type="checkbox" id="tightOrthoToggle" checked>正交紧裁切对齐</label>
              <label class="checkbox-row" title="向图生图接口附带精确轮廓遮罩并在 GPT Image 启用高保真输入锁"><input type="checkbox" id="strictEditLockToggle" checked>轮廓遮罩 + 高保真锁</label>
            </div>
            <div class="model-row-inline">
              <label class="field-label" for="modelSelect">模型</label>
              <div class="model-choice">
                <select id="modelSelect"><option value="gpt-image-2">GPT Image 2 · 推荐</option><option value="__custom">手动输入模型名称…</option></select>
                <button id="refreshModels" title="刷新接口模型列表">↻</button>
              </div>
            </div>
            <input class="compact-input" id="customModel" placeholder="输入服务商提供的完整模型名称" hidden>
            <p class="muted-note compact-note" id="modelFacts" title="请求尺寸只是发给接口的参数，实际尺寸以返回图片为准。">请求尺寸只是参数，实际尺寸以返回为准</p>
          </details>
          <details class="gen-settings"><summary>选择多面视角（含斜 45° 防拉丝）</summary>
            <div class="face-quick-presets" id="facePresets">
              <button type="button" class="secondary-button compact-mini-btn" data-face-preset="six">6 正面</button>
              <button type="button" class="secondary-button compact-mini-btn" data-face-preset="frontDiag">+ 前斜 45°</button>
              <button type="button" class="secondary-button compact-mini-btn" data-face-preset="around8">8 面环绕</button>
            </div>
            <div class="face-picks" id="facePicks"></div>
          </details>
        </div>
        <div class="comfy-panel" id="comfyPanel" hidden>
          <div class="comfy-url-row">
            <input id="comfyUrlInput" class="compact-input" value="http://127.0.0.1:8188" aria-label="ComfyUI 服务地址" placeholder="http://127.0.0.1:8188">
            <button type="button" class="secondary-button compact-mini-btn" id="comfyProbeBtn" title="检测本机 ComfyUI 服务并拉取模型列表">检测连接</button>
          </div>
          <div class="comfy-status-bar" id="comfyStatusBar">尚未检测本机 ComfyUI</div>
          <label class="comfy-field"><span>工作流预设</span>
            <select id="comfyPresetSelect" class="compact-input">
              <option value="sdxl-dual-cn">SDXL 双控（Depth + Normal）</option>
              <option value="flux-depth">Flux.1 Depth（高精度深度锁定）</option>
              <option value="custom-template">自定义工作流 JSON</option>
            </select>
          </label>
          <label class="comfy-field" id="comfyCheckpointField"><span>底模 / UNET</span>
            <select id="comfyCheckpoint" class="compact-input"><option value="">请先检测本地 ComfyUI…</option></select>
          </label>
          <label class="comfy-field" id="comfyDepthField"><span>深度 ControlNet</span>
            <select id="comfyDepthCn" class="compact-input"><option value="">请先检测本地 ComfyUI…</option></select>
          </label>
          <label class="comfy-field" id="comfyNormalField"><span>法线 ControlNet</span>
            <select id="comfyNormalCn" class="compact-input"><option value="">请先检测本地 ComfyUI…</option></select>
          </label>
          <div class="comfy-custom-field" id="comfyCustomField" hidden>
            <input id="comfyTemplateInput" type="file" accept=".json,application/json" hidden>
            <button type="button" class="secondary-button" id="comfyImportTemplateBtn">导入自定义工作流 JSON</button>
            <div class="muted-note" id="comfyTemplateInfo">支持 {{BASE_IMAGE}}、{{DEPTH_IMAGE}}、{{NORMAL_IMAGE}}、{{MASK_IMAGE}}、{{REF_IMAGE}}、{{PROMPT}} 占位符</div>
          </div>
          <div class="adjust-grid comfy-sliders">
            <label>重绘幅度<output id="comfyDenoiseOut">0.78</output><input id="comfyDenoise" type="range" min="0.25" max="1" step="0.02" value="0.78"></label>
            <label>深度强度<output id="comfyDepthStrOut">0.90</output><input id="comfyDepthStr" type="range" min="0" max="1.5" step="0.05" value="0.90"></label>
            <label>法线强度<output id="comfyNormalStrOut">0.75</output><input id="comfyNormalStr" type="range" min="0" max="1.5" step="0.05" value="0.75"></label>
            <label>采样步数<output id="comfyStepsOut">24</output><input id="comfySteps" type="range" min="8" max="50" step="1" value="24"></label>
          </div>
          <button type="button" class="generate-btn" id="comfyGenerateBtn"><span class="spark">✦</span><span id="comfyGenerateLabel">本地 ComfyUI 几何硬控生成</span></button>
          <button type="button" class="secondary-button" id="comfyCancelBtn" hidden>取消本地生成</button>
          <button type="button" class="secondary-button" id="comfyExportWorkflowBtn" title="导出标准 ComfyUI API JSON，可在 ComfyUI 中导入调整或作为自定义模板">导出工作流 JSON</button>
        </div>
        <details class="gen-settings">
          <summary>生成设置（提示词 / 尺寸 / 抠图）</summary>
          <details class="advanced-prompt">
            <summary>补充要求（可选，无需填写）</summary>
            <div class="prompt-wrap">
              <textarea id="promptInput" rows="4" placeholder="例如：深红色丝绸，精细的金色刺绣图案，柔和均匀的照明，保留原有服装结构"></textarea>
              <button id="clearPrompt" class="prompt-clear" title="清空提示词">×</button>
            </div>
          </details>
          <div class="field-row"><label class="field-label" for="apiSize">请求尺寸</label><input id="apiSize" class="compact-input" value="1024x1024" placeholder="1024x1024 / auto"></div>
          <div class="matte-row"><label class="checkbox-row"><input type="checkbox" id="delightToggle" checked>去掉图里的高光和阴影（只留固有色）</label><label class="matte-strength">强度<input id="delightStrength" type="range" min="0" max="100" value="60" aria-label="去光照强度"></label></div>
          <div class="matte-row"><label class="checkbox-row"><input type="checkbox" id="matteToggle" checked>自动抠掉灰色背景（透明底投射）</label><label class="matte-strength">强度<input id="matteTolerance" type="range" min="6" max="60" value="22" aria-label="抠图强度"><output id="matteToleranceValue">22</output></label></div>
        </details>
      </section>

      <section class="panel-section ref-section" data-left-section="refs">
        <div class="ref-head">
          <label class="field-label ref-label">参考图片 <span class="count" id="refCount">0/8</span></label>
          <div class="ref-head-actions">
            <button type="button" class="quiet-text" id="refAddBtn" hidden>+ 添加</button>
            <button type="button" class="quiet-text" id="refClearBtn" hidden>清空</button>
          </div>
        </div>
        <button type="button" class="ref-drop" id="refDrop">${I('upload', 14)}<span>上传参考图片（可多选，最多 8 张）</span></button>
        <input id="refInput" type="file" accept="image/*" multiple hidden>
        <div class="ref-grid" id="refPreview" hidden></div>
        <div class="ref-active-bar" id="refActiveBar" hidden>
          <div class="ref-active-top">
            <span class="ref-active-now"><span class="ref-active-dot"></span><strong id="refActiveLabel">#1 通用</strong></span>
            <div class="ref-mode-seg" id="refModeSeg" role="group" aria-label="参考图生效模式">
              <button type="button" class="active" id="refModeAll" title="以选中的参考图为主，同时综合其余参考图保持细节一致">主看此图</button>
              <button type="button" id="refModeOnly" title="仅发送当前选中的这一张参考图给 AI 生成">仅看此图</button>
            </div>
          </div>
          <div class="ref-active-hint" id="refActiveHint">点选缩略图切换主参考</div>
        </div>
      </section>

      <section class="panel-section model-section" data-left-section="model">
        <div class="section-head"><span class="section-title">模型与朝向</span><span class="count">GLB / OBJ / FBX</span></div>
        <label class="import-model" for="modelInput">${I('cube', 18)}<span><strong id="modelLabel">导入你的模型</strong><small>需带 UV · 支持拖入</small></span><input id="modelInput" type="file" accept=".glb,.obj,.fbx" hidden></label>
        <button type="button" class="secondary-button mh-entry-btn" id="mhTopoBtn" title="使用 Houdini 20.5 引擎将非标准头模转为 UE5 严格 MetaHuman 拓扑并无损转烘 PBR 贴图">${I('wand', 14)}<span>转 MetaHuman 拓扑</span></button>
        <button type="button" class="secondary-button mh-entry-btn char-entry-btn" id="charPipeEntryBtn" title="一键打通头模转 MetaHuman、180cm 身体组装、UE5 Manny 骨骼与裙摆绑定、头发 WPO 与 IK 重定向导出包">${I('layers', 14)}<span>角色全链路装配 · UE5 IK</span></button>
        <div class="orient-box" id="orientBox" hidden>
          <input id="appendModelInput" type="file" accept=".glb,.obj,.fbx" hidden>
          <div class="orient-actions">
            <button class="secondary-button" id="rotLeftBtn" title="逆时针旋转 90°">↶ -90°</button>
            <button class="secondary-button" id="rotRightBtn" title="顺时针旋转 90°">↷ +90°</button>
            <button class="secondary-button" id="setFrontBtn" title="把当前镜头的朝向设为模型正面">设为正面</button>
            <button class="secondary-button" id="appendModelBtn" title="追加独立部件（如头部、肩甲、武器）进来进行比例拼装与分件 4K 上色">+ 拼装</button>
          </div>
          <div class="orient-diag-row" id="orientDiagRow">
            <button type="button" class="secondary-button compact-mini-btn" data-quick-view="front" title="回到正视角度">正视</button>
            <button type="button" class="secondary-button compact-mini-btn" data-quick-view="front_left" title="切到前左斜 45° 补投视角，消除额角与侧壁拉丝">前左45°</button>
            <button type="button" class="secondary-button compact-mini-btn" data-quick-view="front_right" title="切到前右斜 45° 补投视角，消除额角与侧壁拉丝">前右45°</button>
          </div>
        </div>
        <div class="assembly-box" id="assemblyBox" hidden>
          <div class="parts-head"><span>拼装比例与对齐</span><button class="quiet-text" id="assemblyRemove">移除</button></div>
          <select class="assembly-select" id="assemblySelect" aria-label="选择拼装部件"></select>
          <div class="socket-bar" id="asmSockets" aria-label="一键吸附到标准装备位">
            <button class="secondary-button" data-socket="head" title="吸附到头部/头盔位">头部</button>
            <button class="secondary-button" data-socket="shoulderL" title="吸附到左肩位（可配合下方左右镜像）">左肩</button>
            <button class="secondary-button" data-socket="chest" title="吸附到胸甲/护心镜位">胸前</button>
            <button class="secondary-button" data-socket="waist" title="吸附到腰带/腰包位">腰间</button>
            <button class="secondary-button" data-socket="wristL" title="吸附到左护腕位">左腕</button>
            <button class="secondary-button" data-socket="handR" title="吸附到右手武器位">右手</button>
          </div>
          <div class="adjust-grid assembly-sliders">
            <label>比例<output id="asmScaleOut">100%</output><input id="asmScale" type="range" min="5" max="300" value="100"></label>
            <label title="独立调整前后厚度（衣服/盔甲套在素体上防前胸后背穿模）">厚度 Z<output id="asmScaleZOut">100%</output><input id="asmScaleZ" type="range" min="50" max="200" value="100"></label>
            <label>上下 Y<output id="asmYOut">1.35</output><input id="asmY" type="range" min="-100" max="300" value="135"></label>
            <label>左右 X<output id="asmXOut">0.00</output><input id="asmX" type="range" min="-200" max="200" value="0"></label>
            <label>前后 Z<output id="asmZOut">0.00</output><input id="asmZ" type="range" min="-200" max="200" value="0"></label>
            <label>朝向 Y<output id="asmRotOut">0°</output><input id="asmRot" type="range" min="-180" max="180" value="0"></label>
            <label title="前后俯仰角（贴合胸甲/头盔前倾）">俯仰 X<output id="asmRotXOut">0°</output><input id="asmRotX" type="range" min="-90" max="90" value="0"></label>
            <label title="左右倾斜角（贴合斜肩甲，左右镜像自动对称翻转）">倾角 Z<output id="asmRotZOut">0°</output><input id="asmRotZ" type="range" min="-90" max="90" value="0"></label>
            <label title="从部件底部向上裁切多余接口（如独立头部的锁骨底座）">底切<output id="asmTrimOut">0%</output><input id="asmTrim" type="range" min="0" max="45" value="0"></label>
          </div>
          <div class="assembly-quick">
            <button class="secondary-button" id="asmSnapTop" title="将当前部件底面贴到主模型顶部中心（拼头/顶饰常用）">贴顶对齐</button>
            <button class="secondary-button" id="asmMirror" title="复制一个左右对称的镜像部件（肩甲/护腕/挂饰常用）">左右镜像</button>
            <button class="secondary-button" id="asmResetPos" title="恢复居中位置与 100% 比例">归零重置</button>
          </div>
        </div>
        <div class="parts-box" id="partsBox" hidden>
          <div class="parts-head"><span>部件 <b id="partCount">0</b></span><button class="quiet-text" id="showAllParts">全部显示</button></div>
          <div class="parts-list" id="partsList"></div>
          <p class="muted-note">隐藏挡在前面的部件，给里面的部件上色，完成后再显示。生成时只截取、只投射显示中的部件。</p>
        </div>
      </section>
    </aside>

    <main class="viewport-wrap">
      <div class="viewport-stage" id="viewportStage">
      <div class="viewport" id="viewport">
        <div class="orm-panel" id="ormPanel" hidden>
          <div class="orm-row"><b id="ormTitle">粗糙度画笔</b><div class="seg-mini"><button id="ormPaint" class="active">画笔</button><button id="ormErase" title="擦掉画过的地方，恢复原来的值">橡皮</button></div></div>
          <label class="orm-slider">数值<input id="ormValue" type="range" min="0" max="100" value="25"><output id="ormValueOut">0.25</output></label>
          <div class="orm-swatches" id="ormSwatches"></div>
          <label class="orm-slider">大小<input id="ormSize" type="range" min="6" max="400" value="70"><output id="ormSizeOut">70</output></label>
          <label class="orm-slider">软硬<input id="ormHard" type="range" min="0" max="95" value="40"><output id="ormHardOut">40%</output></label>
          <label class="orm-slider">流量<input id="ormFlow" type="range" min="5" max="100" value="60"><output id="ormFlowOut">60%</output></label>
          <label class="orm-slider" title="让笔刷边缘和覆盖不规则，像真实磨损">杂乱度<input id="ormScatter" type="range" min="0" max="100" value="50"><output id="ormScatterOut">50%</output></label>
          <label class="orm-slider" title="同一笔里的数值随机起伏">数值抖动<input id="ormJitter" type="range" min="0" max="50" value="15"><output id="ormJitterOut">0.15</output></label>
          <div class="orm-row"><button class="quiet-text" id="ormUndo">撤销一笔</button><button class="quiet-text" id="ormClear">清除这一项的笔刷</button></div>
          <p class="orm-tip">按住<kbd>空格</kbd>拖动旋转视角；<kbd>[</kbd><kbd>]</kbd> 调大小；<kbd>X</kbd> 画笔 / 橡皮</p>
        </div>
        <div class="orm-panel normal-brush-panel" id="normalBrushPanel" hidden>
          <div class="orm-row">
            <b>法线雕刻 · 印章</b>
            <div class="seg-mini"><button type="button" id="nbRaise" class="active" title="向外凸起浮雕">凸起</button><button type="button" id="nbCarve" title="向内雕刻凹槽">凹刻</button></div>
            <button type="button" id="nbClose" class="quiet" title="退出雕刻笔刷">${I('close', 14)}</button>
          </div>
          <div class="nb-presets" id="nbPresets"></div>
          <div class="nb-alpha-row">
            <input id="nbAlphaInput" type="file" accept="image/*" hidden>
            <button type="button" class="secondary-button nb-alpha-btn" id="nbAlphaBtn" title="上传自定义黑白 Alpha PNG 印章图案">${I('upload', 12)}上传自定义 Alpha 印章</button>
          </div>
          <label class="orm-slider">强度<input id="nbStrength" type="range" min="0.3" max="6" step="0.1" value="2.2"><output id="nbStrengthOut">2.2</output></label>
          <label class="orm-slider">大小<input id="nbSize" type="range" min="12" max="480" value="84"><output id="nbSizeOut">84</output></label>
          <label class="orm-slider">软硬<input id="nbHard" type="range" min="5" max="95" value="45"><output id="nbHardOut">45%</output></label>
          <label class="orm-slider">旋转<input id="nbAngle" type="range" min="-180" max="180" value="0"><output id="nbAngleOut">0°</output></label>
          <div class="orm-row"><button type="button" class="quiet-text" id="nbUndo">撤销一笔</button><button type="button" class="quiet-text" id="nbClear">清除雕刻笔触</button></div>
          <p class="orm-tip">仅改法线不改颜色；按住<kbd>空格</kbd>旋转；<kbd>[</kbd><kbd>]</kbd> 调大小；<kbd>X</kbd> 凸/凹</p>
        </div>
        <div class="orm-panel normal-mask-panel" id="normalMaskPanel" hidden>
          <div class="orm-row">
            <b>法线局部蒙版（区分衣纹 / 刺绣）</b>
            <button type="button" id="nmExit" class="quiet" title="退出蒙版画笔">${I('close', 14)}</button>
          </div>
          <div class="seg-mini nm-mode-seg">
            <button type="button" id="nmErase" class="active" title="擦除当前法线层，让平面衣纹印花回归平整">擦除（抹平印花）</button>
            <button type="button" id="nmPaint" title="恢复当前法线层，只刷出需要立体的刺绣或金属">恢复（刷出立体）</button>
          </div>
          <label class="orm-slider">大小<input id="nmSize" type="range" min="10" max="320" value="72"><output id="nmSizeOut">72</output></label>
          <label class="orm-slider">硬度<input id="nmHard" type="range" min="0" max="95" value="35"><output id="nmHardOut">35%</output></label>
          <label class="orm-slider">力度<input id="nmFlow" type="range" min="10" max="100" value="85"><output id="nmFlowOut">85%</output></label>
          <div class="nm-actions">
            <button type="button" class="secondary-button compact-mini-btn" id="nmFillBlack" title="整层先抹平，只用画笔刷出刺绣与金属扣">全抹平（仅刷局部）</button>
            <button type="button" class="secondary-button compact-mini-btn" id="nmFillWhite" title="恢复整层全部显示">全显重置</button>
            <button type="button" class="secondary-button compact-mini-btn" id="nmInvert">反选</button>
            <button type="button" class="secondary-button compact-mini-btn" id="nmUndo">撤销</button>
          </div>
          <button type="button" class="secondary-button compact-mini-btn nm-uv-split-btn" id="nmUvSplitBtn" title="切换到左 3D 模型 + 右 2D UV 贴图分屏精准编辑">打开 2D UV 分屏</button>
          <p class="orm-tip">按住<kbd>空格</kbd>转动模型；<kbd>[</kbd><kbd>]</kbd> 调大小；<kbd>X</kbd> 切擦除/恢复</p>
        </div>
        <div class="viewport-bg"></div>
        <div class="empty-hero" id="emptyHero">
          <div class="empty-card">
            <div class="empty-icon">${I('cube', 34)}</div>
            <h2>拖入模型开始</h2>
            <p>GLB / OBJ / FBX，需要带 UV</p>
            <button class="generate-btn" id="heroImport">${I('upload', 16)}选择模型文件</button>
            <ol class="empty-steps"><li><b>1</b>导入模型</li><li><b>2</b>上传参考图</li><li><b>3</b>一键生成 6 面</li><li><b>4</b>导出贴图</li></ol>
          </div>
        </div>
        <div class="scene-label"><span class="live-dot"></span><span id="sceneStatus">实时 3D 预览</span></div>
        <div class="mesh-stats-badge" id="meshStatsBadge" hidden title="当前模型三角面、顶点与网格数量"></div>
        <div class="viewport-guide"><span>左键旋转</span><span>右键平移</span><span>滚轮缩放</span></div>
        <div class="generation-frame" id="generationFrame" aria-hidden="true"></div>
        <div class="image-overlay" id="projectionOverlay"><img id="overlayImage" alt="当前待投射图片"></div>
        <div class="lock-banner" id="lockBanner" hidden><span id="lockBannerText">🔒 生成视角已锁定</span><button type="button" id="bannerRelay" class="primary" hidden>打开接力卡片</button><button id="bannerProject" class="primary">投射到 UV</button><button id="unlockView">放弃</button></div>
        <div class="compare-banner" id="compareBanner" hidden>正在对比原始贴图 · 按 <kbd>B</kbd> 返回当前贴图</div>
        <div class="step-hint" id="stepHint"></div>
        <div class="viewport-footer">
          <div class="tool-group">
            <button class="canvas-tool" id="fitBtn" title="模型居中 (F)">${I('rotate', 16)}<span>重置视角</span></button>
            <button class="canvas-tool" id="overlayToggle" title="显示投射图片">${I('image', 16)}<span>图片对齐</span></button>
            <button class="canvas-tool" id="compareBtn" title="切换原贴图与当前成果对比 (B)">${I('compare', 16)}<span>对比原图</span></button>
            <button class="canvas-tool" id="wireframeBtn" title="在模型表面叠加显示拓扑网格线框 (W)">${I('wireframe', 16)}<span>网格</span></button>
          </div>
          <div class="light-tools">
            <div class="seg-mini" role="group" aria-label="视口光照"><button id="litBtn" class="active">光照</button><button id="unlitBtn" title="去掉所有光源，只看颜色贴图 (U)">纯颜色</button></div>
            <label class="light-slider" title="转动主光，侧光下能看清法线细节">灯光方向<input id="lightAngle" type="range" min="-180" max="180" value="31"></label>
            <label class="light-slider" title="灯光强度">亮度<input id="lightIntensity" type="range" min="0" max="250" value="100"></label>
          </div>
          <div class="footer-actions">
            <button class="icon-button" id="undoBtn" title="撤销 (⌘Z)">${I('undo', 16)}</button>
            <button class="icon-button" id="redoBtn" title="重做 (⇧⌘Z)">${I('redo', 16)}</button>
            <div class="zoom-control"><button id="zoomOut" title="缩小">−</button><span>视图</span><button id="zoomIn" title="放大">+</button></div>
          </div>
        </div>
      </div>
      <section class="uv-mask-pane" id="uvMaskPane" hidden>
        <div class="uv-pane-head">
          <div class="uv-pane-title">
            <strong>2D UV 贴图蒙版精修</strong>
            <select id="uvMaskMaterial" class="compact-input uv-mat-select" hidden aria-label="选择 UV 材质"></select>
          </div>
          <div class="uv-pane-controls">
            <div class="seg-mini uv-base-seg" role="group" aria-label="UV 底图">
              <button type="button" id="uvBaseColor" class="active" title="以颜色贴图为底图对照位置">颜色底图</button>
              <button type="button" id="uvBaseNormal" title="以实时法线贴图为底图查看抹平效果">法线底图</button>
            </div>
            <label class="checkbox-row uv-wire-chk" title="叠加显示 UV 网格线框"><input type="checkbox" id="uvShowWire" checked>线框</label>
            <button type="button" class="secondary-button compact-mini-btn" id="uvResetView" title="复位 UV 视图缩放">100%</button>
            <button type="button" class="quiet" id="uvMaskClose" title="关闭 2D UV 分屏">${I('close', 16)}</button>
          </div>
        </div>
        <div class="uv-pane-toolbar">
          <div class="seg-mini" role="group" aria-label="2D UV 编辑工具">
            <button type="button" id="uvToolIsland" class="active" title="点击整块 UV 岛一键抹平或恢复（推荐）">点选 UV 岛</button>
            <button type="button" id="uvToolBrush" title="用 2D 柔边画笔直接在贴图上局部涂刷">2D 画笔</button>
          </div>
          <div class="seg-mini" role="group" aria-label="蒙版动作">
            <button type="button" id="uvModeErase" class="active" title="擦除当前法线层（退回平滑原法线）">擦除抹平</button>
            <button type="button" id="uvModePaint" title="恢复当前法线层（保留立体雕刻）">恢复立体</button>
          </div>
          <div class="uv-pane-actions">
            <button type="button" class="secondary-button compact-mini-btn" id="uvFillBlack" title="整张贴图先抹平，只保留手动刷出或点选恢复的 UV 岛">全抹平</button>
            <button type="button" class="secondary-button compact-mini-btn" id="uvFillWhite" title="全部恢复显示">全显重置</button>
            <button type="button" class="secondary-button compact-mini-btn" id="uvInvert">反选</button>
            <button type="button" class="secondary-button compact-mini-btn" id="uvUndo">撤销</button>
          </div>
        </div>
        <div class="uv-brush-row" id="uvBrushRow" hidden>
          <label class="orm-slider">大小<input id="uvBrushSize" type="range" min="8" max="200" value="44"><output id="uvBrushSizeOut">44</output></label>
          <label class="orm-slider">硬度<input id="uvBrushHard" type="range" min="0" max="95" value="35"><output id="uvBrushHardOut">35%</output></label>
          <label class="orm-slider">力度<input id="uvBrushFlow" type="range" min="10" max="100" value="90"><output id="uvBrushFlowOut">90%</output></label>
        </div>
        <div class="uv-canvas-host" id="uvCanvasHost">
          <canvas id="uvMaskCanvas"></canvas>
          <div class="uv-island-tip" id="uvIslandTip" hidden></div>
        </div>
        <div class="uv-pane-foot">红罩 = 已抹平退回原法线 · 滚轮缩放 · 空格/右键拖动画布 · 左侧 3D 实时同步</div>
      </section>
      </div>
      <div class="view-status">
        <span id="bottomStatus">准备就绪</span>
        <button class="quiet-text shortcut-hint" id="shortcutBtn">快捷键 ?</button>
        <div class="shortcut-help" id="shortcutHelp" hidden>
          <b>快捷键</b>
          <span><kbd>G</kbd>一键生成 6 面</span>
          <span><kbd>P</kbd>投射到 UV</span>
          <span><kbd>1</kbd><kbd>2</kbd><kbd>3</kbd>颜色 / 法线 / 自发光</span>
          <span><kbd>4</kbd><kbd>5</kbd>粗糙度 / 金属度画笔</span>
          <span><kbd>B</kbd>对比原图</span>
          <span><kbd>W</kbd>拓扑网格</span>
          <span><kbd>U</kbd>光照 / 纯颜色</span>
          <span><kbd>F</kbd>重置视角</span>
          <span><kbd>E</kbd>导出</span>
          <span><kbd>⌘Z</kbd>撤销 · <kbd>⇧⌘Z</kbd>重做</span>
        </div>
        <span>UV 画布 <b id="canvasSize">4096 × 4096</b> <small id="memoryNote"></small></span>
      </div>
    </main>

    <aside class="right-panel">
      <section class="panel-section">
        <div class="section-head"><span class="section-title">投射到 UV</span><span class="step-no">3</span><span class="tiny-label" id="channelLabel">基础颜色</span></div>
        <div class="normal-space-row" id="normalSpaceRow" hidden>
          <label class="field-label">法线生成模式</label>
          <div class="segmented normal-mode-seg" id="normalModeSeg" role="group" aria-label="法线生成模式">
            <button type="button" class="active" data-normal-mode="height" id="normalModeHeight">高度图 → 多频法线（推荐）</button>
            <button type="button" data-normal-mode="normal" id="normalModeRgb">RGB 法线图</button>
          </div>
          <div class="height-synth-box" id="heightSynthBox">
            <label class="checkbox-row" title="开启后直接把模型当前已上好色的无光视角图发给 AI 生成语义高度图（不发容易带偏细节的概念参考图）"><input type="checkbox" id="normalFromColorOnly" checked>基于当前已上色贴图生成（防参考图带偏）</label>
            <div class="adjust-grid height-synth-grid">
              <label title="调节最终合成切线空间法线的总凹凸强度">凹凸强度<output id="heightStrengthVal">2.4</output><input id="heightStrength" type="range" min="0.2" max="6" step="0.1" value="2.4"></label>
              <label title="高频微纹路与毛孔裂纹权重">高频微细节<output id="heightFineVal">100%</output><input id="heightFine" type="range" min="0" max="200" step="5" value="100"></label>
              <label title="中频浮雕与棱线凹凸权重">中频雕刻感<output id="heightMediumVal">85%</output><input id="heightMedium" type="range" min="0" max="200" step="5" value="85"></label>
              <label title="低频大块轮廓过渡起伏权重（偏低可防止边缘假光晕）">低频起伏<output id="heightBroadVal">25%</output><input id="heightBroad" type="range" min="0" max="150" step="5" value="25"></label>
            </div>
            <label class="checkbox-row"><input id="heightInvert" type="checkbox">反转凹凸（黑凸白凹）</label>
            <p class="muted-note">接力或生成黑白高度图后自动透明对齐并转切线法线；滑块实时重算，可用画笔只刷雕刻区并 RNM 叠回原法线。</p>
          </div>
          <div id="normalRgbOptions" hidden>
            <label class="field-label" for="normalSpace">法线图片类型</label>
            <select id="normalSpace"><option value="tangent">局部纹理 · 切线空间</option><option value="view">模型视角 · 相机空间</option></select>
            <p class="muted-note">相机空间需与当前视角对齐：红=向右，绿=向上，蓝=朝向镜头。</p>
            <label class="checkbox-row"><input type="checkbox" id="normalDetailOnly" checked>AI 法线只取细节（推荐）</label>
            <p class="muted-note">实测图片模型画的整体朝向不准，只保留细小凹凸，叠加在模型原有法线上。</p>
          </div>
          <button type="button" class="secondary-button normal-brush-trigger" id="normalBrushToggle" title="直接在 3D 模型表面涂刷裂纹/木纹/沙眼/掉漆或盖浮雕印章，不改颜色贴图">开启 3D 法线雕刻笔刷 / 印章</button>
        </div>
        <div class="emissive-row" id="emissiveRow" hidden>
          <p class="muted-note">AI 只画参考图里会发光的地方（眼睛、宝石、符文等），其他地方是黑色。没有发光部位时结果会是全黑。</p>
          <div class="adjust-grid"><label>发光强度<output id="emissiveValue">2.0</output><input id="emissiveStrength" type="range" min="0" max="100" value="20"></label></div>
        </div>
        <div class="source-block">
          <div class="source-head"><span>待投射图片</span><button id="uploadTexture" class="quiet-text" title="上传一张图片来投射">上传</button></div>
          <input id="textureInput" type="file" accept="image/*" hidden>
          <div class="source-preview" id="sourcePreview"><button id="sourceEmpty">${I('image', 25)}<span>上传 PNG / JPG<br><small>或使用上方「单视角补图」</small></span></button></div>
          <div class="source-meta" id="sourceMeta">尚未加载图片</div>
          <button class="secondary-button" id="downloadSource" disabled>${I('download', 14)}下载原始图片</button>
        </div>
        <p class="panel-empty" id="projectEmpty">六面生成会自动投射。单视角补图或上传的图片会在这里等你确认。</p>
        <dl class="size-facts" id="sizeFacts" hidden><dt>请求尺寸</dt><dd id="factRequested">—</dd><dt>实际生成</dt><dd id="factActual">—</dd><dt>UV 烘焙</dt><dd id="factBake">—</dd><dt>生成耗时</dt><dd id="factTime">—</dd></dl>
        <div class="brush-box" id="brushBox" hidden>
          <div class="brush-head"><label class="checkbox-row"><input type="checkbox" id="brushToggle">只投射一部分（用画笔涂选）</label><span class="brush-cover" id="brushCover"></span></div>
          <div class="brush-tools" id="brushTools" hidden>
            <div class="seg-mini"><button id="brushPaint" class="active" title="涂上要投射的地方">画笔</button><button id="brushErase" title="擦掉不要投射的地方">橡皮</button></div>
            <label class="light-slider">大小<input id="brushSize" type="range" min="6" max="400" value="60"><output id="brushSizeValue">60</output></label>
            <label class="light-slider">软硬<input id="brushHard" type="range" min="0" max="95" value="60"></label>
            <div class="brush-actions"><button class="quiet-text" id="brushAll">全选</button><button class="quiet-text" id="brushNone">清空</button><button class="quiet-text" id="brushInvert">反选</button><button class="quiet-text" id="brushUndo">撤销一笔</button></div>
            <p class="muted-note">在视口里涂出要投射的地方：青绿高亮与亮边为待投射区域，红色遮罩部分保持原样。<kbd>[</kbd> <kbd>]</kbd> 调大小，<kbd>X</kbd> 切换画笔 / 橡皮。</p>
          </div>
        </div>
        <div class="sync-normal-box" id="syncNormalRow" hidden>
          <label class="checkbox-row" title="投射颜色的同时，基于同一张对齐源图与同一局部画笔选区，用色度抑制算法生成与颜色像素严格对齐的多频法线并用 RNM 叠回原法线"><input type="checkbox" id="syncNormalOnProject">同步生成匹配法线细节（色法对齐 · RNM 叠加）</label>
          <div class="sync-normal-body" id="syncNormalBody" hidden>
            <div class="preset-pills" id="syncNormalPresets" role="group" aria-label="法线材质预设">
              <button type="button" class="active" data-sn-preset="sculpt">通用雕刻</button>
              <button type="button" data-sn-preset="skin">皮肤/布料</button>
              <button type="button" data-sn-preset="metal">金属/盔甲</button>
              <button type="button" data-sn-preset="relief">深浮雕</button>
            </div>
            <label class="light-slider sync-normal-slider">凹凸强度<input id="syncNormalStrength" type="range" min="0.5" max="6" step="0.1" value="2.6"><output id="syncNormalStrengthVal">2.6</output></label>
            <div class="sync-normal-quick" id="syncNormalQuick" hidden>
              <button type="button" class="secondary-button compact-mini-btn" id="jumpNormalAdjustBtn">微调对齐法线深浅 →</button>
              <button type="button" class="secondary-button compact-mini-btn" id="aiColorToNormalBtn" title="用 ChatGPT / Gemini 依据已上色表面语义生成黑白高度图并转物理法线">AI 由颜色转高度法线 →</button>
            </div>
          </div>
        </div>
        <div class="grazing-guard-row" id="grazingGuardRow">
          <span class="grazing-label" title="拦截正视角强行投射到近垂直陡坡（防止额头沟槽与斜侧壁产生投影拉丝）">防拉丝保护</span>
          <div class="preset-pills grazing-pills" id="grazingGuardPills" role="group" aria-label="掠射角防拉丝档位">
            <button type="button" data-grazing-guard="strict" title="只投射小于 60° 的正对表面，严格隔离眉弓与角根陡坡，建议搭配斜 45° 补投">严格 60°</button>
            <button type="button" class="active" data-grazing-guard="standard" title="平衡覆盖与防拉丝（默认：结合几何法线拦截大于 68° 掠射拉伸）">标准 68°</button>
            <button type="button" data-grazing-guard="relaxed" title="兼容旧版宽松覆盖（约 80°），仅单视角强行铺满时使用">宽松 80°</button>
          </div>
        </div>
        <button class="generate-btn" id="projectBtn" disabled>${I('wand', 16)}投射并烘焙到 UV</button>
        <button class="secondary-button" id="discardBtn" hidden>放弃这张结果</button>
        <details class="fine-tune">
          <summary>微调对齐（一般不需要）</summary>
          <div class="adjust-grid">
            <label>缩放<output id="scaleValue">100%</output><input id="scaleSlider" type="range" min="20" max="250" value="100"></label>
            <label>水平位置<output id="offsetXValue">0%</output><input id="offsetXSlider" type="range" min="-100" max="100" value="0"></label>
            <label>垂直位置<output id="offsetYValue">0%</output><input id="offsetYSlider" type="range" min="-100" max="100" value="0"></label>
            <label>旋转<output id="rotationValue">0°</output><input id="rotationSlider" type="range" min="-180" max="180" value="0"></label>
            <label>预览叠图<output id="overlayOpacityValue">100%</output><input id="overlayOpacitySlider" type="range" min="0" max="100" value="100" aria-describedby="overlayOpacityHint"></label>
          </div>
          <p class="muted-note" id="overlayOpacityHint">只影响预览：100% 看生成图本身，调低可与模型对照轮廓。</p>
          <button class="secondary-button" id="replaceUVBtn" disabled>图片已是 UV 贴图：直接替换</button>
        </details>
        <p class="muted-note" id="projectionHint">只烘焙当前视角可见表面。转动模型后可继续投射。</p>
      </section>

      <section class="panel-section normal-section" id="normalSection" hidden>
        <div class="section-head"><span class="section-title">全模型色法对齐法线</span></div>
        <div class="preset-pills" id="uvNormalPresets" role="group" aria-label="全模型法线材质预设">
          <button type="button" class="active" data-uv-preset="sculpt">通用雕刻</button>
          <button type="button" data-uv-preset="skin">皮肤/布料</button>
          <button type="button" data-uv-preset="metal">金属/盔甲</button>
          <button type="button" data-uv-preset="relief">深浮雕</button>
        </div>
        <div class="adjust-grid"><label>凹凸强度<output id="normalStrengthValue">2.6</output><input id="normalStrength" type="range" min="0.2" max="6" step="0.1" value="2.6"></label></div>
        <label class="checkbox-row"><input type="checkbox" id="uvNormalBlend" checked>RNM 叠加到原法线（保留大结构）</label>
        <label class="checkbox-row"><input type="checkbox" id="normalFlip">输出翻转为 DirectX 绿通道</label>
        <button class="secondary-button" id="normalGenerateBtn">全模型颜色提取对齐法线</button>
        <p class="muted-note">自动抑制彩绘假边并按材质纹理自适应标定凹凸；生成后可在「图层」实时二次微调。</p>
      </section>

      <section class="panel-section layers-section">
        <div class="section-head"><span class="section-title">图层 <span class="count" id="layerCount">0</span></span><button id="deleteLayer" class="quiet" title="删除选中图层">${I('close', 15)}</button></div>
        <div class="layer-list" id="layerList"><div class="empty-layers">投射或替换贴图后，图层会出现在这里。</div></div>
        <div class="adjust-grid layer-opacity"><label>图层不透明度<output id="opacityValue">100%</output><input id="opacitySlider" type="range" min="0" max="100" value="100"></label></div>
        <div class="layer-normal-inspector" id="layerNormalInspector" hidden>
          <div class="lni-head">
            <strong>法线实时微调</strong>
            <span class="lni-status" id="lnStatus">实时就绪</span>
          </div>
          <label class="orm-slider" title="瞬时调整当前法线层的整体深浅倍率（零等待）">深度倍率<input id="lnGain" type="range" min="10" max="250" step="5" value="100"><output id="lnGainVal">100%</output></label>
          <label class="checkbox-row"><input type="checkbox" id="lnInvertXY">反转凹凸方向（黑凸白凹 / 阴阳翻转）</label>
          <div class="lni-recipe" id="lnRecipeBox" hidden>
            <div class="preset-pills" id="lnPresets" role="group" aria-label="法线图层预设">
              <button type="button" class="active" data-ln-preset="sculpt">通用雕刻</button>
              <button type="button" data-ln-preset="skin">皮肤/布料</button>
              <button type="button" data-ln-preset="metal">金属/盔甲</button>
              <button type="button" data-ln-preset="relief">深浮雕</button>
            </div>
            <div class="adjust-grid lni-grid">
              <label>凹凸强度<output id="lnStrengthVal">2.6</output><input id="lnStrength" type="range" min="0.3" max="6" step="0.1" value="2.6"></label>
              <label>高频细节<output id="lnFineVal">100%</output><input id="lnFine" type="range" min="0" max="200" step="5" value="100"></label>
              <label>中频雕刻<output id="lnMediumVal">95%</output><input id="lnMedium" type="range" min="0" max="200" step="5" value="95"></label>
              <label>低频起伏<output id="lnBroadVal">35%</output><input id="lnBroad" type="range" min="0" max="150" step="5" value="35"></label>
              <label id="lnChromaWrap">彩绘防假边<output id="lnChromaVal">72%</output><input id="lnChroma" type="range" min="0" max="150" step="5" value="72"></label>
              <label id="lnNoiseWrap">底噪过滤<output id="lnNoiseVal">27%</output><input id="lnNoise" type="range" min="0" max="100" step="5" value="27"></label>
            </div>
            <p class="muted-note">拖动 1K 实时预览，松手自动真 4K 原生直算精烘。</p>
          </div>
          <div class="ln-mask-box" id="lnMaskBox">
            <div class="ln-mask-head">
              <strong>局部蒙版 · 区分衣纹 / 刺绣</strong>
              <span class="ln-mask-badge" id="lnMaskBadge" hidden>已启用蒙版</span>
            </div>
            <button type="button" class="generate-btn secondary-generate compact-mini-btn ln-uv-split-btn" id="lnMaskUvSplitBtn" title="左侧实时 3D 预览，右侧 2D UV 贴图精准点选 UV 岛或画笔擦除，零遮挡零误伤">3D + 2D UV 分屏精修（推荐）</button>
            <div class="ln-mask-actions">
              <button type="button" class="secondary-button compact-mini-btn" id="lnMaskEraseBtn" title="直接用 3D 画笔抹平印花布纹、保留立体刺绣与金属">擦除平面衣纹（3D画笔）</button>
              <button type="button" class="secondary-button compact-mini-btn" id="lnMaskPaintOnlyBtn" title="先全部抹平，再用 3D 画笔只刷出要立体的部位">只刷要立体的部位</button>
            </div>
            <button type="button" class="secondary-button compact-mini-btn ln-zone-btn" id="lnZoneFilterBtn" title="先按颜色自动分材质，勾选保留金属扣/刺绣，跳过平面布料">按材质分区过滤（跳过布料）</button>
            <div class="ln-zone-pills" id="lnZonePills" hidden></div>
          </div>
        </div>
      </section>

      <section class="panel-section pbr-section">
        <div class="section-head"><span class="section-title">材质 · 金属度 / 粗糙度 / AO</span><span class="step-no">4</span></div>
        <input id="hiresInput" type="file" accept=".glb" hidden>
        <button class="secondary-button" id="hiresBtn">导入高清原贴图（可选）</button>
        <p class="muted-note">如果模型被重新展过 UV，导入展 UV 之前的原始模型，可找回 4K 细节。</p>
        <div class="shade-box">
          <button class="generate-btn secondary-generate" id="shadeBtn">${I('wand', 16)}按模型形状加明暗</button>
          <p class="muted-note">按模型的凹凸给颜色贴图加明暗：凹进去的地方压暗，凸起的棱提亮，让雕刻结构清楚。位置完全跟模型走。</p>
          <div class="adjust-grid" id="shadeSliders" hidden>
            <label class="checkbox-row"><input type="checkbox" id="shadeOn" checked>显示明暗</label>
            <label>凹处压暗<output id="shadeCavityValue">55%</output><input id="shadeCavity" type="range" min="0" max="100" value="55"></label>
            <label>凸棱提亮<output id="shadeEdgeValue">35%</output><input id="shadeEdge" type="range" min="0" max="100" value="35"></label>
          </div>
        </div>
        <div class="shade-box">
          <button class="generate-btn secondary-generate" id="uvRefineBtn">${I('wand', 16)}UV 细化（AI 补细节）</button>
          <p class="muted-note">把整张 UV 贴图和参考图交给 AI 补细节，只保留细小纹理叠加上去，大块颜色和位置不变；大片平面自动跳过。顶部选「法线」时细化法线。约 1 分钟。</p>
        </div>
        <div class="pbr-actions"><button class="secondary-button" id="zoneBtn">分材质</button><button class="secondary-button" id="aoBtn">烘焙 AO</button><button class="secondary-button" id="smoothBtn" title="合并接缝硬边，可撤销">软化边</button></div>
        <button class="secondary-button" id="microNormalBtn" title="保留原法线大结构，仅从当前 4K 颜色提取高频凹凸叠加到法线图层">叠加微表面法线（从颜色）</button>
        <p class="muted-note">AO 只写入 ORM 的 R 通道，不会压暗颜色贴图。</p>
        <details class="pbr-advanced">
          <summary>调整强度（AO、分区、磨损）</summary>
          <div class="adjust-grid">
            <label>AO 强度<output id="aoStrengthValue">60%</output><input id="aoStrength" type="range" min="0" max="250" value="60"></label>
            <label>材质分区影响<output id="zoneStrengthValue">85%</output><input id="zoneStrength" type="range" min="0" max="100" value="85"></label>
            <label>磨损与脏污<output id="wearValue">50%</output><input id="wear" type="range" min="0" max="100" value="50"></label>
          </div>
        </details>
        <label class="checkbox-row"><input type="checkbox" id="normalBlend" checked>叠加 AI 细节法线（保留原法线）</label>
        <details class="zone-details" id="zoneDetails" open hidden><summary>材质分区 <span id="zoneCount"></span></summary><div class="zone-list" id="zoneList"></div></details>
      </section>

      <section class="panel-section cut-section">
        <details class="cut-details">
          <summary class="section-title">切面 · 补被挡住的地方</summary>
          <div class="cut-row"><span>方向</span><div class="render-options" id="cutAxis"><button data-cut="" class="active">关闭</button><button data-cut="x">左右</button><button data-cut="z">前后</button><button data-cut="y">上下</button></div></div>
          <div class="cut-row" id="cutKeepRow" hidden><span>保留</span><div class="render-options" id="cutKeep"><button data-keep="1" class="active">正侧</button><button data-keep="-1">负侧</button></div></div>
          <div class="adjust-grid" id="cutOffsetRow" hidden><label>切面位置<output id="cutOffsetValue">0%</output><input id="cutOffset" type="range" min="-90" max="90" value="0"></label></div>
          <p class="muted-note">切掉的一半不显示、不挡光、不接收贴图。站姿角色可以切掉一条腿，从侧面补另一条腿的内侧。</p>
          <button class="secondary-button" id="innerFillBtn">一键补腿内侧（左右切半各生成一次）</button>
        </details>
      </section>

      <section class="panel-section viewport-settings">
        <details class="view-details">
          <summary class="section-title">视口显示</summary>
          <div class="toggle-row"><button data-projection="Perspective" class="toggle-option active">透视</button><button data-projection="Orthographic" class="toggle-option">正交</button></div>
          <div class="render-row"><span>显示模式</span><div class="render-options"><button data-render="MAT" class="active">材质</button><button data-render="FLA">纯色</button><button data-render="NOR">法线</button><button data-render="WIR">线框</button></div></div>
          <div class="environment-row"><span>灯光环境</span><div class="env-options"><button data-env="studio" class="env-swatch active" title="摄影棚"></button><button data-env="warm" class="env-swatch warm" title="暖色"></button><button data-env="cool" class="env-swatch cool" title="冷色"></button></div></div>
        </details>
      </section>
    </aside>
  </div>
</div>

<div class="toast" id="toast"><span class="toast-icon">${I('check', 15)}</span><span id="toastText"></span></div>

<div class="modal-backdrop" id="apiModal">
  <div class="api-modal">
    <div class="modal-head"><div><div class="modal-kicker">图片生成接口</div><h2>连接你的 API</h2></div><button id="closeApi" class="quiet" title="关闭">${I('close', 18)}</button></div>
    <p class="modal-copy" id="apiState">还没有保存密钥。填一次即可，之后打开软件会自动连接。</p>
    <label>接口地址<input id="apiBase" placeholder="https://api.openai.com/v1" value=""></label>
    <label>API 密钥<input id="apiKey" type="password" placeholder="粘贴你自己的密钥" autocomplete="off"></label>
    <p class="modal-copy small">密钥只保存在这台电脑上（仅你的系统账号可读），网页和其他人都看不到。</p>
    <div class="modal-foot"><button class="quiet-text" id="clearApi" hidden>清除已保存的密钥</button><button class="save-api" id="saveApi">保存并连接</button></div>
  </div>
</div>

<div class="modal-backdrop" id="exportModal">
  <div class="api-modal">
    <div class="modal-head"><div><div class="modal-kicker">导出当前成果</div><h2>选择导出内容</h2></div><button id="closeExport" class="quiet" title="关闭">${I('close', 18)}</button></div>
    <div class="export-normal-fmt-bar" id="exportNormalFormatBar">
      <span class="export-fmt-label">法线贴图引擎格式</span>
      <div class="segmented" role="group" aria-label="导出法线绿通道格式">
        <button type="button" class="active" data-export-normal-fmt="opengl">OpenGL（Blender / Unity）</button>
        <button type="button" data-export-normal-fmt="directx">DirectX（UE5 / 3ds Max）</button>
      </div>
    </div>
    <div class="export-options">
      <button id="exportColor">${I('image', 20)}<span><strong>基础颜色 PNG</strong><small>按每个材质导出 UV 贴图</small></span></button>
      <button id="exportNormal">${I('layers', 20)}<span><strong>法线 PNG</strong><small id="exportNormalDesc">OpenGL (+Y 向上 · Blender / Unity 直用)</small></span></button>
      <button id="exportUnity">${I('layers', 20)}<span><strong>Unity URP 贴图</strong><small>MetallicSmoothness + AO 两张 PNG</small></span></button>
      <button id="exportEmissive">${I('wand', 20)}<span><strong>自发光 PNG</strong><small>黑色 = 不发光；UE5 接 Emissive Color，Unity 勾 Emission</small></span></button>
      <button id="exportRough">${I('layers', 20)}<span><strong>粗糙度 PNG / 金属度 PNG</strong><small>两张单独的黑白贴图（白 = 粗糙 / 金属）</small></span></button>
      <button id="exportORM">${I('layers', 20)}<span><strong>ORM PNG</strong><small>UE5 用：R=AO · G=粗糙度 · B=金属度（法线导入时勾 Flip Green）</small></span></button>
      <button id="exportModel">${I('cube', 20)}<span><strong>完整 GLB 模型</strong><small>包含当前材质和贴图</small></span></button>
      <button id="exportPreview">${I('download', 20)}<span><strong>当前视图 PNG</strong><small>保存三维视口预览</small></span></button>
    </div>
    <div class="export-mh-section" id="exportMhSection" hidden>
      <div class="export-mh-head">
        <strong>MetaHuman 严格拓扑网格</strong>
        <span class="mh-badge-ok">24,049 点 / 24,002 面</span>
      </div>
      <div class="export-mh-actions">
        <button type="button" class="secondary-button compact-mini-btn" id="exportMhObj">UE5 Conform OBJ</button>
        <button type="button" class="secondary-button compact-mini-btn" id="exportMhFbx">UE5 Conform FBX</button>
        <button type="button" class="secondary-button compact-mini-btn" id="exportMhHip">Houdini .hip</button>
        <button type="button" class="secondary-button compact-mini-btn" id="exportMhRepairBtn">贴图修复…</button>
      </div>
    </div>
  </div>
</div>

<div class="modal-backdrop" id="imageLightbox">
  <div class="api-modal lightbox-modal">
    <div class="modal-head">
      <div><div class="modal-kicker" id="lightboxKicker">图片预览</div><h2 id="lightboxTitle">图片详情</h2></div>
      <div class="lightbox-tabs" id="lightboxTabs" hidden>
        <button type="button" class="active" data-lb-view="source">投射源图</button>
        <button type="button" data-lb-view="uv">UV 映射结果</button>
      </div>
      <button type="button" id="closeLightbox" class="quiet" title="关闭">${I('close', 18)}</button>
    </div>
    <div class="lightbox-stage"><img id="lightboxImg" alt="完整图片预览"></div>
    <div class="lightbox-foot"><span class="muted-note" id="lightboxMeta"></span></div>
  </div>
</div>

<div class="modal-backdrop" id="historyModal">
  <div class="api-modal history-modal">
    <div class="modal-head">
      <div><div class="modal-kicker">本地项目历史库</div><h2>历史存档与版本快照</h2></div>
      <button type="button" id="closeHistory" class="quiet" title="关闭">${I('close', 18)}</button>
    </div>
    <div class="history-toolbar">
      <button type="button" class="generate-btn" id="saveSnapshotBtn">${I('save', 14)}<span>存为新快照</span></button>
      <button type="button" class="secondary-button" id="newBlankProjectBtn">${I('plus', 14)}<span>新建空白项目</span></button>
      <span class="history-summary" id="historySummary">最多保留 10 条存档</span>
    </div>
    <div class="history-list" id="historyList"></div>
  </div>
</div>

<div class="modal-backdrop" id="webRelayModal">
  <div class="api-modal relay-modal">
    <div class="modal-head">
      <div>
        <div class="modal-kicker">无需 API · ChatGPT / Gemini 网页端通用</div>
        <h2>免 API 网页接力 · 单视角</h2>
      </div>
      <span class="muted-note" id="relayStatusMeta">已锁定当前视角</span>
      <button type="button" id="closeWebRelay" class="quiet" title="收起（保持锁定当前视角）">${I('close', 18)}</button>
    </div>

    <div class="relay-mode-bar" id="relayNormalModeBar" hidden>
      <span class="relay-mode-label">法线接力格式</span>
      <div class="segmented" role="group" aria-label="网页接力法线格式">
        <button type="button" class="active" data-normal-mode="height" id="relayNormalHeightBtn">黑白高度图 → 多频法线（推荐）</button>
        <button type="button" data-normal-mode="normal" id="relayNormalRgbBtn">直接 RGB 法线</button>
      </div>
    </div>

    <div class="relay-mode-bar relay-color-bar" id="relayColorModeBar" hidden>
      <div class="relay-mode-group">
        <span class="relay-mode-label">图 1 基准</span>
        <div class="segmented" role="group" aria-label="视角基准底模模式">
          <button type="button" class="active" id="relayGuideTexBtn" title="保留模型当前贴图与立体雕塑光，适合局部补图或二次精修">含当前贴图</button>
          <button type="button" id="relayGuideClayBtn" title="屏蔽旧贴图干扰，仅输出纯雕塑灰模立体轮廓，最适合写实人脸防旧眉眼带偏">纯雕塑素模</button>
        </div>
      </div>
      <div class="relay-mode-group">
        <span class="relay-mode-label">投影模式</span>
        <div class="segmented" role="group" aria-label="网页接力投影模式">
          <button type="button" class="active" id="relayProjPerspBtn" title="保持当前透视视角（与实时预览一致）">当前透视</button>
          <button type="button" id="relayProjOrthoBtn" title="切为无透视畸变的正交投影，最利于与参考图严格对齐五官">正交无畸变</button>
        </div>
      </div>
      <div class="relay-geo-row">
        <label class="checkbox-row" title="自动偏心正交紧裁切让模型占满 1:1 画幅，避免浪费分辨率和五官缩放漂移"><input type="checkbox" id="relayTightOrthoToggle" checked>正交紧裁切满帧</label>
        <label class="checkbox-row" title="同时生成线性深度图 (Depth) 与视角法线图 (Normal)，可在网页或 ComfyUI 作为像素级硬约束"><input type="checkbox" id="relayGeoGuidesToggle">附带 Depth + Normal 几何锁图</label>
      </div>
    </div>

    <div class="relay-step">
      <div class="relay-step-head">
        <strong>① 按顺序发送图片到网页端</strong>
        <span class="muted-note" id="relayRefNotice">先发视角基准图，再发主参考图</span>
      </div>
      <div class="relay-asset-grid" id="relayAssetList"></div>
    </div>

    <div class="relay-step">
      <div class="relay-step-head">
        <strong>② 复制完整对齐提示词</strong>
        <button type="button" class="generate-btn relay-copy-prompt-btn" id="relayCopyPromptBtn">${I('copy', 13)}<span>一键复制提示词</span></button>
      </div>
      <textarea class="relay-prompt-text" id="relayPromptText" rows="5" readonly></textarea>
    </div>

    <div class="relay-step">
      <div class="relay-step-head">
        <strong>③ 网页端出图后，拖回/选择透明 PNG 或直接粘贴（自动保留透明底 + 轮廓对齐 + 去光影）</strong>
      </div>
      <div class="relay-dropzone" id="relayDropZone" tabindex="0">
        <div class="relay-dropzone-title">推荐点 ChatGPT 查看器「下载」拿到真透明 PNG 并拖入或选择；也支持「复制图片」后直接按 <kbd>Cmd</kbd>/<kbd>Ctrl</kbd>+<kbd>V</kbd></div>
        <div class="relay-dropzone-actions">
          <button type="button" class="generate-btn" id="relayReadClipboardBtn">${I('clipboard', 14)}<span>从剪贴板读取图片</span></button>
          <button type="button" class="secondary-button" id="relayPickFileBtn">${I('upload', 14)}<span>选择图片文件</span></button>
          <input id="relayFileInput" type="file" accept="image/*" hidden>
        </div>
        <span class="muted-note" id="relayPostHint">回图后会自动识别原生透明 PNG（不破坏模型暗部与孔洞），并自动与 3D 锁定轮廓精对齐后再去光影。</span>
      </div>
    </div>

    <div class="relay-foot">
      <button type="button" class="secondary-button" id="relayCancelLockBtn">放弃接力并解锁视角</button>
      <button type="button" class="secondary-button" id="relayMinimizeBtn">收起卡片（保持锁视角）</button>
    </div>
  </div>
</div>

<div class="modal-backdrop" id="mhModal">
  <div class="api-modal mh-modal">
    <div class="modal-head">
      <div>
        <div class="modal-kicker">Houdini 20.5 拓扑引擎</div>
        <h2>转 MetaHuman 标准拓扑与贴图</h2>
      </div>
      <button type="button" id="closeMhModal" class="quiet" title="关闭">${I('close', 18)}</button>
    </div>
    <div class="mh-env-bar" id="mhEnvBar">正在检测本机 Houdini 环境…</div>
    <div class="mh-source-card">
      <div class="mh-source-head">
        <strong>待转换头模</strong>
        <button type="button" class="quiet-text" id="mhPickFileBtn">选择本地模型…</button>
        <input id="mhFileInput" type="file" accept=".glb,.obj,.fbx" hidden>
      </div>
      <div class="mh-source-name" id="mhSourceName">请先导入模型或点击右侧选择文件（支持 GLB / OBJ / FBX）</div>
    </div>
    <div class="mh-options-grid">
      <label class="checkbox-row"><input type="checkbox" id="mhEyeProtect" checked><span>独立眼球与实心眼窝保护（去眼睑黑边）</span></label>
      <label class="checkbox-row"><input type="checkbox" id="mhYawAuto" checked><span>自动识别正面朝向（不勾则沿用工作台朝向）</span></label>
      <label class="checkbox-row"><input type="checkbox" id="mhSaveHip" checked><span>同时保存 Houdini .hip 工程</span></label>
      <div class="field-row"><label class="field-label" for="mhResolution">重烘贴图分辨率</label><select id="mhResolution" class="compact-input"><option value="2048" selected>2K（推荐 · 极速）</option><option value="4096">4K（超清）</option></select></div>
      <div class="field-row"><label class="field-label" for="mhIterations">拓扑贴合精度</label><select id="mhIterations" class="compact-input"><option value="12">快速（12 轮）</option><option value="16" selected>标准（16 轮）</option><option value="22">精细（22 轮）</option></select></div>
      <label class="mh-slider-row"><span>立体眉睫凸起平滑</span><output id="mhBrowSmoothOut">35%</output><input id="mhBrowSmooth" type="range" min="0" max="100" value="35"></label>
      <label class="mh-slider-row"><span>面部表面贴合强度</span><output id="mhSnapStrengthOut">92%</output><input id="mhSnapStrength" type="range" min="30" max="100" value="92"></label>
    </div>
    <details class="mh-repair-box" id="mhRepairBox" open>
      <summary class="mh-repair-head">
        <strong>MetaHuman 贴图修复（秒级重修 · 无需重转拓扑）</strong>
        <span class="mh-repair-badge" id="mhRepairBadge">转换后自动执行</span>
      </summary>
      <div class="mh-repair-grid">
        <label class="checkbox-row"><input type="checkbox" id="mhRepNeck" checked><span>修复颈根断层与肩侧暗印</span></label>
        <label class="checkbox-row"><input type="checkbox" id="mhRepEye" checked><span>净化眼睑边缘与残留灰影</span></label>
        <label class="checkbox-row"><input type="checkbox" id="mhRepMouth" checked><span>平滑唇缝与嘴角接缝</span></label>
        <label class="checkbox-row"><input type="checkbox" id="mhRepSeam" checked><span>消除后脑左右 UV 接缝</span></label>
        <div class="field-row"><label class="field-label" for="mhRepBrowMode">眉毛处理</label><select id="mhRepBrowMode" class="compact-input"><option value="symmetry" selected>左右眉对称精修（推荐）</option><option value="remove">一键去眉保留毛孔（适配 Groom）</option><option value="keep">保持原始眉毛</option></select></div>
        <label class="mh-slider-row"><span>肤色均匀度均衡</span><output id="mhRepEvenSkinOut">25%</output><input id="mhRepEvenSkin" type="range" min="0" max="100" value="25"></label>
      </div>
      <div class="mh-repair-actions" id="mhRepairActions" hidden>
        <button type="button" class="secondary-button compact-mini-btn" id="mhRunRepairBtn">秒级重修贴图</button>
        <button type="button" class="generate-btn compact-mini-btn" id="mhApplyRepairLayerBtn">同步修后贴图到工作台图层</button>
      </div>
    </details>
    <div class="mh-progress-box" id="mhProgressBox" hidden>
      <div class="mh-progress-top"><span id="mhProgressMsg">准备中…</span><strong id="mhProgressPct">0%</strong></div>
      <div class="mh-progress-track"><div class="mh-progress-fill" id="mhProgressFill"></div></div>
    </div>
    <div class="mh-result-box" id="mhResultBox" hidden>
      <div class="mh-result-head"><strong>转换完成 · 拓扑严格合规</strong><span class="mh-badge-ok" id="mhResultBadge">24,049 点 / 24,002 面</span></div>
      <div class="mh-result-meta" id="mhResultMeta"></div>
      <div class="mh-download-grid">
        <button type="button" class="secondary-button compact-mini-btn" id="mhDlObj">UE5 Conform OBJ</button>
        <button type="button" class="secondary-button compact-mini-btn" id="mhDlFbx">UE5 Conform FBX</button>
        <button type="button" class="secondary-button compact-mini-btn" id="mhDlBaseColor">BaseColor PNG</button>
        <button type="button" class="secondary-button compact-mini-btn" id="mhDlNormalDx">UE5 DirectX 法线</button>
        <button type="button" class="secondary-button compact-mini-btn" id="mhDlOrm">UE5 ORM PNG</button>
        <button type="button" class="secondary-button compact-mini-btn" id="mhDlHip">Houdini .hip</button>
      </div>
    </div>
    <div class="modal-foot mh-modal-foot">
      <button type="button" class="secondary-button" id="mhCancelBtn" hidden>取消转换</button>
      <button type="button" class="generate-btn" id="mhLoadWorkbenchBtn" hidden>载入工作台精修 4K 贴图</button>
      <button type="button" class="save-api" id="mhStartBtn">开始转换 MetaHuman 拓扑</button>
    </div>
  </div>
</div>
<div class="modal-backdrop" id="charPipeModal">
  <div class="api-modal mh-modal" role="dialog" aria-modal="true" aria-label="角色全链路装配 · UE5 IK">
    <div class="modal-head">
      <div>
        <div class="modal-kicker">映纹工坊 v2.0 · 一体化角色流水线</div>
        <h2>角色全链路装配 · UE5 IK</h2>
      </div>
      <button type="button" id="closeCharPipeModal" class="quiet" title="关闭弹窗">${I('close', 18)}</button>
    </div>

    <div class="mh-env-bar" id="charEnvBar">正在探测本机 Blender / Houdini / UE5 角色工具链…</div>

    <div class="mh-source-card char-part-grid">
      <div class="char-part-item">
        <div class="mh-source-head">
          <strong>① 角色头模（可选直连当前工作台 / MetaHuman 结果）</strong>
          <button type="button" class="secondary-button" id="charHeadPickBtn">${I('upload', 13)}<span>选择头模文件</span></button>
        </div>
        <label class="checkbox-row"><input type="checkbox" id="charUseMainAsHead" checked>使用当前工作台模型作为头模</label>
        <div class="mh-source-name" id="charHeadSourceName">未选择头模（可勾选上方使用当前工作台模型或点击选择）</div>
        <input id="charHeadInput" type="file" accept=".glb,.obj,.fbx" hidden>
      </div>

      <div class="char-part-item">
        <div class="mh-source-head">
          <strong>② 角色身体 / 服饰模型</strong>
          <button type="button" class="secondary-button" id="charBodyPickBtn">${I('upload', 13)}<span>选择身体模型</span></button>
        </div>
        <div class="mh-source-name" id="charBodySourceName">未选择身体模型（支持 GLB / OBJ / FBX）</div>
        <input id="charBodyInput" type="file" accept=".glb,.obj,.fbx" hidden>
      </div>

      <div class="char-part-item">
        <div class="mh-source-head">
          <strong>③ 角色头发（可选）</strong>
          <button type="button" class="secondary-button" id="charHairPickBtn">${I('upload', 13)}<span>选择头发模型</span></button>
        </div>
        <div class="mh-source-name" id="charHairSourceName">可选：头发模型（不加骨骼 · 写入 UVWind WPO 微飘）</div>
        <input id="charHairInput" type="file" accept=".glb,.obj,.fbx" hidden>
      </div>
    </div>

    <div class="mh-options-grid">
      <div class="char-field-grid">
        <label class="field-row"><span>角色英文资产名</span><input id="charNameInput" type="text" class="compact-input" value="Hero_Character" placeholder="例如 Hero_Character"></label>
        <label class="field-row"><span>目标身高 (cm)</span><input id="charHeightInput" type="number" class="compact-input" value="180" min="120" max="240"></label>
      </div>
      <label class="checkbox-row"><input type="checkbox" id="charAntiGhostOpt" checked>贴图抗重影 (weight^8) 与坏视角拦截策略</label>
      <label class="checkbox-row"><input type="checkbox" id="charSkirtBonesOpt" checked>裙摆自动生成径向骨链（前中后左右 8 条）</label>
      <label class="checkbox-row"><input type="checkbox" id="charPropBonesOpt" checked>武器 / 面具 / 挂件插槽及动态辅骨</label>
      <label class="checkbox-row"><input type="checkbox" id="charHairWpoOpt" checked>头发零骨骼 · 写入 UVWind + WindData WPO 微飘</label>
    </div>

    <div class="mh-progress-box" id="charProgressBox" hidden>
      <div class="mh-progress-top">
        <span id="charProgressMsg">准备中…</span>
        <span id="charProgressPct">0%</span>
      </div>
      <div class="mh-progress-track"><div class="mh-progress-fill" id="charProgressFill"></div></div>
    </div>

    <div class="mh-result-box" id="charResultBox" hidden>
      <div class="mh-result-head">
        <strong>角色全链路流水线已完成（Manny 骨骼 + IK 重定向就绪）</strong>
      </div>
      <div class="mh-result-meta" id="charResultMeta"></div>
      <div class="mh-download-grid char-dl-grid">
        <button type="button" class="secondary-button" id="charDlFbx" disabled>${I('download', 13)}<span>下载 SK_Character_UE5.fbx</span></button>
        <button type="button" class="secondary-button" id="charDlBlend" disabled>${I('download', 13)}<span>下载 Character_Rigged.blend</span></button>
        <button type="button" class="secondary-button" id="charDlUePy" disabled>${I('download', 13)}<span>下载 UE5 IK 脚本 (.py)</span></button>
      </div>
    </div>

    <div class="modal-foot mh-modal-foot">
      <button type="button" class="secondary-button" id="charCancelBtn" hidden>取消流水线</button>
      <button type="button" class="save-api" id="charStartBtn">开始全链路装配与 IK 导出</button>
    </div>
  </div>
</div>
<div class="modal-backdrop" id="skillModal">
  <div class="api-modal mh-modal skill-modal" role="dialog" aria-modal="true" aria-label="AI Skill 接入弹窗">
    <div class="modal-head">
      <div>
        <div class="modal-kicker">映纹工坊 · 跨平台 AI Skill</div>
        <h2>接入 Claude / Codex / Antigravity</h2>
      </div>
      <button type="button" id="closeSkillModal" class="quiet" title="关闭弹窗">${I('close', 18)}</button>
    </div>

    <div class="mh-env-bar" id="skillEnvBar">正在读取本地内置 AI Skill 清单…</div>

    <div class="mh-source-card skill-info-card">
      <div class="mh-source-head"><strong>本地 Skill 权威目录</strong></div>
      <div class="mh-source-name" id="skillLocalPath">等待读取…</div>
      <div class="mh-source-head skill-api-head"><strong>HTTP 接口入口</strong></div>
      <div class="mh-source-name" id="skillEndpointUrl">未就绪</div>
    </div>

    <div class="skill-actions-grid">
      <button type="button" class="generate-btn" id="skillCopyPromptBtn">${I('copy', 13)}<span>一键复制 AI 接入指令</span></button>
      <button type="button" class="secondary-button" id="skillCopySyncBtn">${I('clipboard', 13)}<span>一键复制三端同步命令</span></button>
      <button type="button" class="secondary-button" id="skillDownloadBundleBtn">${I('download', 13)}<span>下载单页完整版 (.md)</span></button>
    </div>

    <div class="skill-refs-section">
      <div class="mh-source-head"><strong>分册实战手册（按需查阅）</strong></div>
      <div class="skill-ref-list" id="skillRefList"></div>
    </div>

    <div class="skill-preview-wrap" id="skillPreviewWrap" hidden>
      <div class="mh-source-head">
        <strong id="skillPreviewTitle"></strong>
        <button type="button" class="secondary-button compact-mini-btn" id="skillCopyPreviewBtn">复制本篇正文</button>
      </div>
      <pre class="skill-preview-box" id="skillPreviewBox"></pre>
    </div>
  </div>
</div>`;
}
