import { prepareReplacement, applyReplacements, rollbackReplacements } from './batch-files.js';
import { icon as I } from './icons.js';

/**
 * 挂载「批量任务 · 项目贴图安全替换」弹窗。
 * 与主工作台共用深色设计体系，支持任务清单规划、逐对替换校验与备份撤回。
 */
export function mountBatchPanel({ toast }) {
  const button = document.createElement('button');
  button.type = 'button';
  const menuSlot = document.querySelector('#moreMenuBatchSlot');
  if (menuSlot) {
    button.className = 'more-menu-item';
    button.innerHTML = `${I('layers', 14)}<span>批量任务</span>`;
    menuSlot.append(button);
  } else {
    button.className = 'top-text-button';
    button.innerHTML = `${I('layers', 15)}<span>批量任务</span>`;
    document.querySelector('.top-actions').prepend(button);
  }

  const dialog = document.createElement('dialog');
  dialog.className = 'batch-dialog';
  dialog.innerHTML = `
    <div class="batch-head">
      <div>
        <div class="modal-kicker">多模型与项目写回</div>
        <h2>批量任务 · 项目贴图替换</h2>
      </div>
      <button class="quiet" data-close title="关闭">${I('close', 18)}</button>
    </div>
    <p class="batch-lead">整理多模型任务清单，并将已完成、已验收的新贴图安全写回项目目录。此页面不自动生成或自动评分，不消耗 API 额度。</p>

    <section class="batch-card">
      <div class="batch-card-head"><h3><span class="step-no">1</span> 模型任务清单</h3><button class="quiet-text" data-save>下载任务清单 JSON</button></div>
      <input class="batch-file" data-models type="file" multiple accept=".glb,.obj,.fbx">
      <p class="muted-note">清单仅记录文件名称和处理意图，不上传模型；用于多人分工与排期。</p>
      <div class="batch-list" data-jobs></div>
    </section>

    <section class="batch-card">
      <div class="batch-card-head"><h3><span class="step-no">2</span> 选择项目目录</h3><span class="batch-root" data-root>尚未授权</span></div>
      <button class="secondary-button" data-project>选择允许写入的项目目录</button>
      <p class="muted-note">只替换现有外部 PNG / JPG。保留文件路径和 Unity <code>.meta</code>，不修改材质引用；不支持直接替换 GLB 内嵌贴图。</p>
    </section>

    <section class="batch-card">
      <div class="batch-card-head"><h3><span class="step-no">3</span> 添加一对新旧贴图</h3><button class="quiet-text" data-clear-items hidden>清空清单</button></div>
      <div class="batch-pair-form">
        <label class="field-label">原图相对路径
          <input class="batch-input" data-path placeholder="例如：Assets/Textures/柱子_BaseColor.png">
        </label>
        <label class="field-label">验收通过的新贴图（PNG / JPG）
          <input class="batch-file" data-candidate type="file" accept="image/png,image/jpeg">
        </label>
        <button class="secondary-button" data-add>校验并加入替换清单</button>
      </div>
      <p class="muted-note">逐对明确指定映射，不按相似文件名猜测。新旧格式必须相同；UV 与通道含义需人工确认。</p>
      <div class="batch-list" data-items></div>
    </section>

    <section class="batch-card">
      <div class="batch-card-head"><h3><span class="step-no">4</span> 确认备份与替换</h3></div>
      <label class="checkbox-row batch-approve"><input data-approved type="checkbox"> 我已看过前后对比，确认 UV / 通道对应、质量验收通过，并接受共享贴图引用的影响</label>
      <div class="batch-actions">
        <button class="generate-btn" data-apply>选择备份目录并应用本批次</button>
        <button class="secondary-button" data-rollback>选择某次备份目录并撤回</button>
      </div>
      <p class="muted-note">建议备份到项目目录外。全部原图备份完成后才执行写入，写入前后核对 SHA-256；若中途中断可使用撤回恢复。</p>
      <pre class="batch-status" data-status>就绪：请先选择项目目录或整理任务清单。</pre>
    </section>`;

  document.body.append(dialog);
  button.onclick = () => dialog.showModal();
  dialog.querySelector('[data-close]').onclick = () => dialog.close();
  dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });

  const q = s => dialog.querySelector(s);
  let root = null, items = [], jobs = [], busy = false;

  function status(message, isError = false) {
    const el = q('[data-status]');
    el.textContent = message;
    el.classList.toggle('error', isError);
  }

  function download(value, name) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url; a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  function picker() {
    if (!window.showDirectoryPicker) throw Error('请用桌面 Chrome / Edge 打开，当前浏览器不支持授权目录写入。');
    return window.showDirectoryPicker({ mode: 'readwrite' });
  }

  function renderItems() {
    const box = q('[data-items]');
    box.replaceChildren();
    q('[data-clear-items]').hidden = items.length === 0;
    items.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = 'batch-row';
      const info = document.createElement('div');
      info.className = 'batch-row-info';
      const title = document.createElement('strong');
      title.textContent = `${item.path} ← ${item.fileName || '新贴图'}`;
      const meta = document.createElement('small');
      meta.textContent = `原图 SHA-256 ${item.oldHash.slice(0, 12)} · 新图 ${item.newHash.slice(0, 12)}`;
      info.append(title, meta);
      const del = document.createElement('button');
      del.className = 'quiet';
      del.title = '移除此项';
      del.innerHTML = I('trash', 14);
      del.onclick = () => {
        items.splice(idx, 1);
        q('[data-approved]').checked = false;
        renderItems();
        status(items.length ? `剩余 ${items.length} 张待替换，尚未写入原项目。` : '替换清单已清空。');
      };
      row.append(info, del);
      box.append(row);
    });
  }

  q('[data-models]').onchange = e => {
    jobs = [...e.target.files].map(file => ({ name: file.name, bytes: file.size, task: '颜色优化', status: '待人工处理' }));
    const box = q('[data-jobs]');
    box.replaceChildren();
    for (const job of jobs) {
      const row = document.createElement('div');
      row.className = 'batch-row';
      const name = document.createElement('span');
      name.textContent = `${job.name} (${(job.bytes / 1024 / 1024).toFixed(1)} MB)`;
      const select = document.createElement('select');
      select.className = 'batch-select';
      for (const label of ['颜色优化', '法线细化', '材质调整', '重点区域补图']) {
        const option = document.createElement('option');
        option.textContent = label;
        select.append(option);
      }
      select.onchange = () => { job.task = select.value; };
      row.append(name, select);
      box.append(row);
    }
  };

  q('[data-save]').onclick = () => download({ version: 1, mode: 'planning-only', jobs }, '映纹批量任务清单.json');

  q('[data-clear-items]').onclick = () => {
    if (!items.length || !confirm('清空当前待替换清单？')) return;
    items = [];
    q('[data-approved]').checked = false;
    renderItems();
    status('替换清单已清空。');
  };

  async function run(fn) {
    if (busy) return;
    busy = true;
    for (const el of dialog.querySelectorAll('button,input,select')) el.disabled = true;
    try { await fn(); }
    catch (e) { status(e.message, true); toast(e.message, true); }
    finally {
      busy = false;
      for (const el of dialog.querySelectorAll('button,input,select')) el.disabled = false;
    }
  }

  q('[data-project]').onclick = () => run(async () => {
    const selected = await picker();
    if (items.length && !confirm('切换目录会清空替换清单，继续？')) return;
    root = selected;
    items = [];
    renderItems();
    q('[data-approved]').checked = false;
    q('[data-root]').textContent = `已选：${root.name}`;
    status(`项目目录「${root.name}」已授权。`);
  });

  q('[data-add]').onclick = () => run(async () => {
    if (!root) throw Error('先选择项目目录。');
    const path = q('[data-path]').value.trim(), file = q('[data-candidate]').files[0];
    if (!file) throw Error('请选择验收通过的新贴图。');
    if (file.size > 64 * 1024 * 1024) throw Error('新贴图请小于 64MB。');
    if (items.some(i => i.path === path)) throw Error('此路径已加入，请勿重复。');
    const item = await prepareReplacement(root, path, file);
    item.fileName = file.name;
    items.push(item);
    q('[data-approved]').checked = false;
    q('[data-path]').value = '';
    q('[data-candidate]').value = '';
    renderItems();
    status(`待替换 ${items.length} 张，尚未写入原项目。`);
  });

  q('[data-apply]').onclick = () => run(async () => {
    if (!root || !items.length) throw Error('请先添加至少一项替换映射。');
    if (!q('[data-approved]').checked) throw Error('请先完成验收并勾选确认。');
    const backup = await picker();
    if (!confirm(`将覆盖 ${items.length} 张项目原贴图。备份保存到 ${backup.name}。确认执行？`)) return;
    const result = await applyReplacements(root, backup, items);
    status(`替换完成并已校验 SHA-256。备份批次：${result.id}。未修改任何 .meta 文件。`);
    items = [];
    renderItems();
    q('[data-approved]').checked = false;
  });

  q('[data-rollback]').onclick = () => run(async () => {
    if (!root) throw Error('先选择要恢复的项目目录。');
    const backup = await picker();
    if (!confirm('读取此备份记录，并恢复未被再次修改的对应贴图？')) return;
    const count = await rollbackReplacements(root, backup);
    status(`已从备份恢复 ${count} 张贴图。`);
  });
}
