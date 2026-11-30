/**
 * 会话防丢档守卫：追踪当前是否存在未导出的贴图/材质改动，在误刷新或关闭页面前拦截提醒。
 */

/**
 * 创建可测试的会话状态追踪器。
 * @param {object} [options]
 * @param {() => boolean} [options.isBusy] 当前是否有耗时任务在运行
 * @param {(status: {dirty: boolean, count: number, exportedAt: string|null}) => void} [options.onChange]
 */
export function createSessionGuard({ isBusy = () => false, onChange = () => {} } = {}) {
  let dirty = false;
  let dirtyCount = 0;
  let exportedAt = null;

  const notify = () => onChange({ dirty, count: dirtyCount, exportedAt });

  return {
    /** 标记产生了一次新的未导出改动。 */
    markDirty() {
      dirty = true;
      dirtyCount += 1;
      notify();
    },
    /** 标记当前成果已导出，清除未保存警告。 */
    markExported(now = new Date()) {
      dirty = false;
      dirtyCount = 0;
      exportedAt = now.toTimeString().slice(0, 5);
      notify();
    },
    /** 导入全新模型时重置状态。 */
    reset() {
      dirty = false;
      dirtyCount = 0;
      exportedAt = null;
      notify();
    },
    /** 判断离开页面时是否需要弹出确认框。 */
    shouldConfirmLeave() {
      return dirty || !!isBusy();
    },
    getState() {
      return { dirty, count: dirtyCount, exportedAt };
    },
    /** 绑定浏览器 beforeunload 事件，返回解绑函数。 */
    attach(win = window) {
      const handler = event => {
        if (!this.shouldConfirmLeave()) return;
        event.preventDefault();
        event.returnValue = '';
      };
      win.addEventListener('beforeunload', handler);
      return () => win.removeEventListener('beforeunload', handler);
    },
  };
}
