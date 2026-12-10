// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU001
// @feature STU002
// @feature STU003
// @feature STU005
// @feature STU006
// @feature STU008
// @feature STU010
// @feature STU012
// @feature STU018
// @feature STU019
// @feature STU020
// @feature STU021
// @feature STU022
// @design design-studio-ui-architecture
// 侧栏项目列表移出与清理工作副本确认弹窗

import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import {
  appActions,
  el,
  state,
} from './state-and-dom.mjs';
import {
  apiJsonWithSilentCsrf,
  showStudioToast,
} from './api-and-feedback.mjs';

async function executeUnregisterRepo(targetRepoId, repoLabel, { allowEmpty = false } = {}) {
  try {
    const payload = allowEmpty ? { repoId: targetRepoId, allowEmpty: true } : { repoId: targetRepoId };
    const res = await apiJsonWithSilentCsrf('/api/studio/repos/unregister', payload);
    if (state.repoId === targetRepoId) {
      state.wbSopPreview = null;
      state.wbSopFormCollapsed = false;
      state.wbSopSelectedPaths = [];
      state.wbSopPreviewItemEdits = {};
      state.wbSopPreviewExcluded = {};
      ensureCleanShellState(state).dialogue.activeToolDrawer = null;
    }
    await appActions.applyEcosystemUpdate(res.ecosystem);
    showStudioToast(`已移出目录「${repoLabel}」并清理临时工作副本，原始文件夹保持零改动。`, { tone: 'emerald' });
  } catch (err) {
    showStudioToast(err?.message || '移出目录失败', { tone: 'warn' });
  }
}

export function requestUnregisterRepo(targetRepoId, repoLabel, { allowEmpty = false } = {}) {
  if (!state.writable || !targetRepoId) {
    showStudioToast('当前目录未挂载或处于只读锁定态，无需清理。', { tone: 'zinc' });
    return;
  }
  const hasPendingPreview = Boolean(state.wbSopPreview && state.repoId === targetRepoId);
  if (!hasPendingPreview) {
    void executeUnregisterRepo(targetRepoId, repoLabel, { allowEmpty });
    return;
  }
  document.getElementById('st-exit-copy-confirm-modal')?.remove();
  const backdrop = el('div', null, 'st-modal-backdrop');
  backdrop.id = 'st-exit-copy-confirm-modal';
  backdrop.setAttribute('data-testid', 'exit-copy-confirm-dialog');
  const modal = el('div', null, 'st-card st-modal st-exit-copy-confirm-modal');
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-label', '确认移出目录并清理工作副本');

  const head = el('div', null, 'st-focus-card-head');
  const closeBtn = el('button', '×', 'st-btn st-btn-xs');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', '取消并关闭');
  const closeModal = () => {
    backdrop.remove();
    document.removeEventListener('keydown', onEsc);
  };
  const onEsc = ev => { if (ev.key === 'Escape') closeModal(); };
  closeBtn.addEventListener('click', closeModal);
  document.addEventListener('keydown', onEsc);
  backdrop.addEventListener('click', ev => { if (ev.target === backdrop) closeModal(); });
  head.append(el('strong', '确认移出目录并清理工作副本？'), closeBtn);

  const desc = el('p', `当前目录「${repoLabel}」存在尚未写入的只读预演结果。移出后将立即释放工作台状态：`, 'st-muted-xs');
  const scopeGrid = el('div', null, 'st-exit-copy-scope-grid');
  const clearBox = el('div', null, 'st-exit-copy-scope-box is-warn');
  clearBox.append(
    el('strong', '将被清理的范围'),
    el('div', '本次未落盘的预演结果与工作台临时工作副本记录', 'st-muted-xs'),
  );
  const safeBox = el('div', null, 'st-exit-copy-scope-box is-safe');
  safeBox.append(
    el('strong', '保持零改动的范围'),
    el('div', '磁盘原始文件夹与全部源文档 100% 保持原样，绝不修改或删除', 'st-muted-xs'),
  );
  scopeGrid.append(clearBox, safeBox);

  const actRow = el('div', null, 'st-graph-controls st-rework-modal-actions');
  const cancelBtn = el('button', '取消', 'st-btn');
  cancelBtn.type = 'button';
  cancelBtn.setAttribute('data-testid', 'cancel-exit-copy-btn');
  cancelBtn.addEventListener('click', closeModal);
  const confirmBtn = el('button', '确认移出并清理副本', 'st-btn st-btn-amber');
  confirmBtn.type = 'button';
  confirmBtn.setAttribute('data-testid', 'confirm-exit-copy-btn');
  confirmBtn.addEventListener('click', async () => {
    confirmBtn.disabled = true;
    confirmBtn.textContent = '正在清理…';
    closeModal();
    await executeUnregisterRepo(targetRepoId, repoLabel, { allowEmpty });
  });
  actRow.append(cancelBtn, confirmBtn);
  modal.append(head, desc, scopeGrid, actRow);
  backdrop.append(modal);
  document.body.append(backdrop);
  requestAnimationFrame(() => cancelBtn.focus());
}
