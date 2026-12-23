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

import { t, resolveServerMessage } from '../../i18n.mjs';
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
    showStudioToast(t('dialogue.remove_dir_repolabel_clean_working_copy_original_folder_keep_no_change', { repo_label: repoLabel }), { tone: 'emerald' });
  } catch (err) {
    showStudioToast(resolveServerMessage(err, 'dialogue.remove_dir_fail'), { tone: 'warn' });
  }
}

export function requestUnregisterRepo(targetRepoId, repoLabel, { allowEmpty = false } = {}) {
  if (!state.writable || !targetRepoId) {
    showStudioToast(t('dialogue.current_dir_change_count_readonly_lock_none_clean'), { tone: 'zinc' });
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
  modal.setAttribute('aria-label', t('dialogue.confirm_remove_dir_and_clean_copy'));

  const head = el('div', null, 'st-focus-card-head');
  const closeBtn = el('button', '×', 'st-btn st-btn-xs');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', t('dialogue.cancel_close'));
  const closeModal = () => {
    backdrop.remove();
    document.removeEventListener('keydown', onEsc);
  };
  const onEsc = ev => { if (ev.key === 'Escape') closeModal(); };
  closeBtn.addEventListener('click', closeModal);
  document.addEventListener('keydown', onEsc);
  backdrop.addEventListener('click', ev => { if (ev.target === backdrop) closeModal(); });
  head.append(el('strong', t('dialogue.confirm_remove_dir_and_clean_copy_ui_1460')), closeBtn);

  const desc = el('p', t('dialogue.current_dir_repolabel_not_yet_write_readonly_result_immediate_workbench_status', { repo_label: repoLabel }), 'st-muted-xs');
  const scopeGrid = el('div', null, 'st-exit-copy-scope-grid');
  const clearBox = el('div', null, 'st-exit-copy-scope-box is-warn');
  clearBox.append(
    el('strong', t('dialogue.clean_scope')),
    el('div', t('dialogue.result_workbench_working_copy_record'), 'st-muted-xs'),
  );
  const safeBox = el('div', null, 'st-exit-copy-scope-box is-safe');
  safeBox.append(
    el('strong', t('dialogue.keep_no_change_scope')),
    el('div', t('dialogue.disk_original_folder_all_doc_keep_do_not_modify_delete'), 'st-muted-xs'),
  );
  scopeGrid.append(clearBox, safeBox);

  const actRow = el('div', null, 'st-graph-controls st-rework-modal-actions');
  const cancelBtn = el('button', t('dialogue.cancel_ui_0162'), 'st-btn');
  cancelBtn.type = 'button';
  cancelBtn.setAttribute('data-testid', 'cancel-exit-copy-btn');
  cancelBtn.addEventListener('click', closeModal);
  const confirmBtn = el('button', t('dialogue.confirm_clean_copy'), 'st-btn st-btn-amber');
  confirmBtn.type = 'button';
  confirmBtn.setAttribute('data-testid', 'confirm-exit-copy-btn');
  confirmBtn.addEventListener('click', async () => {
    confirmBtn.disabled = true;
    confirmBtn.textContent = t('dialogue.in_progress_clean');
    closeModal();
    await executeUnregisterRepo(targetRepoId, repoLabel, { allowEmpty });
  });
  actRow.append(cancelBtn, confirmBtn);
  modal.append(head, desc, scopeGrid, actRow);
  backdrop.append(modal);
  document.body.append(backdrop);
  requestAnimationFrame(() => cancelBtn.focus());
}
