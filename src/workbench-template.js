import { icon as I } from './icons.js';

/**
 * 构建工作台主界面 HTML 骨架。
 * 拆分出静态模板，降低 main.js 维护复杂度并保持 DOM ID 与现有样式完全兼容。
 */
export function buildWorkbenchHTML() {
  return `
<div class="app-shell">
  <header class="topbar">
    <div class="brand">
      <div class="brand-mark">m<span>•</span></div>
      <div class="brand-name">映纹工坊</div>
      <div class="crumb">/</div>
      <div class="project-name" id="projectName">未导入模型</div>
      <span class="local-badge">本地工作台</span>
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
      <button class="top-text-button" id="apiSettings">${I('settings', 15)}接口设置</button>
      <button class="top-export" id="exportBtn">${I('download', 15)}导出贴图</button>
    </div>
  </header>

  <div class="workspace">
    <aside class="left-panel">
      <section class="panel-section">
        <div class="section-head"><span class="section-title">模型</span><span class="step-no">1</span></div>
        <label class="import-model" for="modelInput">${I('cube', 20)}<span><strong id="modelLabel">导入你的模型</strong><small>GLB / OBJ / FBX · 需带 UV</small></span><input id="modelInput" type="file" accept=".glb,.obj,.fbx" hidden></label>
        <div class="orient-box" id="orientBox" hidden>
          <span class="orient-label">朝向校准</span>
          <div class="orient-actions">
            <button class="secondary-button" id="rotLeftBtn" title="逆时针旋转 90°">↶ -90°</button>
            <button class="secondary-button" id="rotRightBtn" title="顺时针旋转 90°">↷ +90°</button>
            <button class="secondary-button" id="setFrontBtn" title="把当前镜头的朝向设为模型正面">设为正面</button>
          </div>
          <input id="appendModelInput" type="file" accept=".glb,.obj,.fbx" hidden>
          <button class="secondary-button" id="appendModelBtn" title="追加独立部件（如头部、肩甲、武器）进来进行比例拼装与分件 4K 上色">${I('plus', 14)}追加部件模型（拼装）</button>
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

      <section class="panel-section generate-section">
        <div class="section-head"><span class="section-title">生成贴图</span><span class="step-no">2</span></div>
        <div class="ref-head">
          <label class="field-label ref-label">参考图片 <span class="count" id="refCount">0/8</span></label>
          <div class="ref-head-actions">
            <button type="button" class="quiet-text" id="refAddBtn" hidden>+ 添加</button>
            <button type="button" class="quiet-text" id="refClearBtn" hidden>清空</button>
          </div>
        </div>
        <button type="button" class="ref-drop" id="refDrop">${I('upload', 16)}<span>上传参考图片（可多选，最多 8 张）</span></button>
        <input id="refInput" type="file" accept="image/*" multiple hidden>
        <div class="ref-grid" id="refPreview" hidden></div>
        <div class="ref-active-bar" id="refActiveBar" hidden>
          <div class="ref-active-top">
            <span class="ref-active-now"><span class="ref-active-dot"></span>当前查看：<strong id="refActiveLabel">#1 通用</strong></span>
            <div class="ref-mode-seg" id="refModeSeg" role="group" aria-label="参考图生效模式">
              <button type="button" class="active" id="refModeAll" title="以选中的参考图为主，同时综合其余参考图保持细节一致">主看此图</button>
              <button type="button" id="refModeOnly" title="仅发送当前选中的这一张参考图给 AI 生成">仅看此图</button>
            </div>
          </div>
          <div class="ref-active-hint" id="refActiveHint">点选缩略图切换当前主参考图</div>
        </div>
        <label class="field-label" for="modelSelect">AI 图片模型</label>
        <div class="model-choice">
          <select id="modelSelect"><option value="gpt-image-2">GPT Image 2 · 推荐</option><option value="__custom">手动输入模型名称…</option></select>
          <button id="refreshModels" title="刷新接口模型列表">↻</button>
        </div>
        <input class="compact-input" id="customModel" placeholder="输入服务商提供的完整模型名称" hidden>
        <p class="muted-note" id="modelFacts">请求尺寸只是发给接口的参数，实际尺寸以返回图片为准。</p>
        <button class="generate-btn" id="sixBtn"><span class="spark">✦</span><span id="sixLabel">一键生成 6 面并投射</span></button>
        <button class="secondary-button" id="sixCancel" hidden>取消六面生成</button>
        <div class="face-grid" id="faceGrid"></div>
        <button class="secondary-button" id="sixMerge" hidden>按勾选重新合并投射</button>
        <details class="gen-settings"><summary>选择视角（默认全部 6 面）</summary><div class="face-picks" id="facePicks"></div></details>
        <div class="sub-head">单视角补图 <small>转到要补的角度再生成</small></div>
        <label class="checkbox-row closeup-row" title="先把要加细节的地方放大到占满画面"><input type="checkbox" id="closeupToggle">局部放大细节</label>
        <p class="muted-note closeup-note" id="closeupNote" hidden>画面里只截这一块去生成，投射时边缘自动渐隐，和周围已贴好的部分融合。放得越大，细节越清楚。</p>
        <div class="segmented"><button data-generation="edits" class="active">参考图 → 当前视角</button><button data-generation="generations">纯文字生成</button></div>
        <p id="generationHint" class="muted-note" hidden></p>
        <button class="generate-btn secondary-generate" id="generateBtn"><span class="spark">✦</span><span id="generateLabel">生成当前视角贴图</span></button>
        <button class="secondary-button" id="cancelGenerate" hidden>取消生成</button>
        <button type="button" class="secondary-button relay-trigger-btn" id="webRelayBtn" title="无需 API 密钥：锁定视角，一键复制无光基准图、主参考与提示词，去 ChatGPT / Gemini 网页端生图后粘贴回来自动抠底投射">${I('copy', 14)}<span id="webRelayLabel">免 API 接力：准备当前视角素材</span></button>
        <details class="gen-settings">
          <summary>生成设置（补充要求、尺寸、抠图）</summary>
          <details class="advanced-prompt">
            <summary>补充要求（可选，无需填写）</summary>
            <div class="prompt-wrap">
              <textarea id="promptInput" rows="5" placeholder="例如：深红色丝绸，精细的金色刺绣图案，柔和均匀的照明，保留原有服装结构"></textarea>
              <button id="clearPrompt" class="prompt-clear" title="清空提示词">×</button>
            </div>
          </details>
          <div class="field-row"><label class="field-label" for="apiSize">请求尺寸</label><input id="apiSize" class="compact-input" value="1024x1024" placeholder="1024x1024 / auto"></div>
          <div class="matte-row"><label class="checkbox-row"><input type="checkbox" id="delightToggle" checked>去掉图里的高光和阴影（只留固有色）</label><label class="matte-strength">强度<input id="delightStrength" type="range" min="0" max="100" value="60" aria-label="去光照强度"></label></div>
          <div class="matte-row"><label class="checkbox-row"><input type="checkbox" id="matteToggle" checked>自动抠掉灰色背景（透明底投射）</label><label class="matte-strength">强度<input id="matteTolerance" type="range" min="6" max="60" value="22" aria-label="抠图强度"><output id="matteToleranceValue">22</output></label></div>
        </details>
        <div class="api-hint" id="apiStatus">未配置密钥 · 仅在当前会话使用</div>
      </section>
    </aside>

    <main class="viewport-wrap">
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
          <label class="field-label" for="normalSpace">法线图片类型</label>
          <select id="normalSpace"><option value="tangent">局部纹理 · 切线空间</option><option value="view">模型视角 · 相机空间</option></select>
          <p class="muted-note">相机空间需与当前视角对齐：红=向右，绿=向上，蓝=朝向镜头。</p>
          <label class="checkbox-row"><input type="checkbox" id="normalDetailOnly" checked>AI 法线只取细节（推荐）</label>
          <p class="muted-note">实测图片模型画的整体朝向不准，只保留细小凹凸，叠加在模型原有法线上。</p>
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
        <div class="section-head"><span class="section-title">从颜色生成法线</span></div>
        <div class="adjust-grid"><label>凹凸强度<output id="normalStrengthValue">2.0</output><input id="normalStrength" type="range" min="0.1" max="8" step="0.1" value="2"></label></div>
        <label class="checkbox-row"><input type="checkbox" id="normalFlip">输入为 DirectX 法线（转换绿色通道）</label>
        <button class="secondary-button" id="normalGenerateBtn">生成并替换法线</button>
        <p class="muted-note">根据当前 UV 颜色亮度估算高度；适合织物和细小纹理。</p>
      </section>

      <section class="panel-section layers-section">
        <div class="section-head"><span class="section-title">图层 <span class="count" id="layerCount">0</span></span><button id="deleteLayer" class="quiet" title="删除选中图层">${I('close', 15)}</button></div>
        <div class="layer-list" id="layerList"><div class="empty-layers">投射或替换贴图后，图层会出现在这里。</div></div>
        <div class="adjust-grid layer-opacity"><label>图层不透明度<output id="opacityValue">100%</output><input id="opacitySlider" type="range" min="0" max="100" value="100"></label></div>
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
    <label>接口地址<input id="apiBase" placeholder="https://lumina.tripo3d.com/v1" value="https://lumina.tripo3d.com/v1"></label>
    <label>API 密钥<input id="apiKey" type="password" placeholder="粘贴你自己的密钥" autocomplete="off"></label>
    <p class="modal-copy small">密钥只保存在这台电脑上（仅你的系统账号可读），网页和其他人都看不到。</p>
    <div class="modal-foot"><button class="quiet-text" id="clearApi" hidden>清除已保存的密钥</button><button class="save-api" id="saveApi">保存并连接</button></div>
  </div>
</div>

<div class="modal-backdrop" id="exportModal">
  <div class="api-modal">
    <div class="modal-head"><div><div class="modal-kicker">导出当前成果</div><h2>选择导出内容</h2></div><button id="closeExport" class="quiet" title="关闭">${I('close', 18)}</button></div>
    <div class="export-options">
      <button id="exportColor">${I('image', 20)}<span><strong>基础颜色 PNG</strong><small>按每个材质导出 UV 贴图</small></span></button>
      <button id="exportNormal">${I('layers', 20)}<span><strong>法线 PNG</strong><small>导出当前材质的法线贴图</small></span></button>
      <button id="exportUnity">${I('layers', 20)}<span><strong>Unity URP 贴图</strong><small>MetallicSmoothness + AO 两张 PNG</small></span></button>
      <button id="exportEmissive">${I('wand', 20)}<span><strong>自发光 PNG</strong><small>黑色 = 不发光；UE5 接 Emissive Color，Unity 勾 Emission</small></span></button>
      <button id="exportRough">${I('layers', 20)}<span><strong>粗糙度 PNG / 金属度 PNG</strong><small>两张单独的黑白贴图（白 = 粗糙 / 金属）</small></span></button>
      <button id="exportORM">${I('layers', 20)}<span><strong>ORM PNG</strong><small>UE5 用：R=AO · G=粗糙度 · B=金属度（法线导入时勾 Flip Green）</small></span></button>
      <button id="exportModel">${I('cube', 20)}<span><strong>完整 GLB 模型</strong><small>包含当前材质和贴图</small></span></button>
      <button id="exportPreview">${I('download', 20)}<span><strong>当前视图 PNG</strong><small>保存三维视口预览</small></span></button>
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
</div>`;
}
