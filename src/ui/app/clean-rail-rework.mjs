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
// 右侧本地返工清单记录抽屉与返工单拉取同步

import { t, resolveServerMessage } from '../../i18n.mjs';
import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import {
  appActions,
  el,
  state,
} from './state-and-dom.mjs';
import {
  apiJson,
  apiJsonWithSilentCsrf,
  showStudioToast,
} from './api-and-feedback.mjs';

let railRendererHook = null;

export function registerRailRenderer(fn) {
  railRendererHook = typeof fn === 'function' ? fn : null;
}

function notifyRailRender() {
  if (railRendererHook) railRendererHook();
  else appActions.renderCleanRightProgressRail?.();
}

export function normalizeCleanReturnId(rawId) {
  const clean = String(rawId || '').trim().replace(/^#+/, '');
  return clean || 'RET';
}

export function resolveReturnSampleStage(item) {
  const rawStage = String(item?.targetStage || '').trim().toLowerCase();
  if (['clarify', 'design', 'build', 'verify'].includes(rawStage)) return rawStage;
  const cat = String(item?.targetCat || '');
  if (/①|构想|需求/.test(cat)) return 'clarify';
  if (/②|方案|设计|审阅/.test(cat)) return 'design';
  if (/③|开发|实现|代码/.test(cat)) return 'build';
  if (/④|测试|验证|盲测/.test(cat)) return 'verify';
  return 'design';
}

export function dispatchReturnSampleToAgent(item, { repoId = null, onOpenAnchorSession = null } = {}) {
  const openFn = typeof onOpenAnchorSession === 'function'
    ? onOpenAnchorSession
    : appActions.openAnchorCollaborationSession;
  if (typeof openFn !== 'function' || !item) return;
  const rawId = item.returnId || item.id || 'RET';
  const cleanRetId = normalizeCleanReturnId(rawId);
  const stage = resolveReturnSampleStage(item);
  const isCodeStage = stage === 'build' || stage === 'verify';
  const toolProfile = isCodeStage ? 'code_and_test' : 'doc_edit';
  const stageGuidance = isCodeStage
    ? t('dialogue.implementation_defect_verify_complete_run_verify_user_txn_confirm_review_diff_rework_item')
    : t('dialogue.check_revision_requirement_design_doc_keep_artifact_graph_upstream_trace_none_source_user');
  const targetLabel = item.targetCat || (isCodeStage ? t('dialogue.develop_verify') : t('dialogue.requirement_proposal_design'));
  const desc = String(item.summary || item.colleagueNote || t('dialogue.revision_item')).trim();
  const prompt = [
    (item.sampleId && item.sampleId !== targetLabel ? t('dialogue.rework_process_prompt_with_sample', { id: rawId, target: targetLabel, sample: item.sampleId }) : t('dialogue.rework_process_prompt', { id: rawId, target: targetLabel })),
    t('dialogue.revision_require_desc', { desc: desc }),
    stageGuidance,
  ].join('\n');
  void openFn({
    repoId: repoId || state.repoId,
    anchor: {
      kind: 'return_sample',
      uid: `return_sample:${cleanRetId}`,
      code: cleanRetId,
      title: t('dialogue.rework_item_cleanretid', { clean_ret_id: cleanRetId }),
    },
    dispatchTier: 'exec',
    toolProfile,
    role: 'revise',
    title: t('dialogue.change_count_rework_item_cleanretid', { clean_ret_id: cleanRetId }),
    prompt,
    autoSend: true,
  });
}

// P0-4 + F-04 + F-12 + v7 B-P1-2 + v10 BW10-P1-02: 显式「记录本地返工单」右侧原位贴合抽屉（严丝合缝替换右栏，0px 不压顶栏/工具条/正文，零残影）
export function openCrossRoleReworkDialog({ defaultStage = 'clarify', defaultTargetLabel = '', defaultReason = '' } = {}) {
  if (typeof document === 'undefined') return;
  document.getElementById('st-rework-return-backdrop')?.remove();
  const backdrop = el('div', null, 'st-drawer-backdrop st-rework-drawer-backdrop');
  backdrop.id = 'st-rework-return-backdrop';
  backdrop.setAttribute('data-testid', 'rework-return-dialog');

  const card = el('div', null, 'st-card st-wb-panel-card st-rework-return-modal st-rework-return-drawer');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'false');
  card.setAttribute('aria-label', t('dialogue.record_local_rework_item'));

  let onDrawerKeydown = null;
  const closeDrawer = () => {
    backdrop.remove();
    if (onDrawerKeydown) {
      document.removeEventListener('keydown', onDrawerKeydown);
      onDrawerKeydown = null;
    }
  };

  const head = el('div', null, 'st-focus-card-head');
  const closeBtn = el('button', '×', 'st-btn st-btn-xs');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', t('dialogue.close_modal'));
  closeBtn.addEventListener('click', closeDrawer);
  head.append(el('strong', t('dialogue.record_local_rework_item')), closeBtn);

  const docContextLine = defaultTargetLabel
    ? el('div', t('dialogue.current_doc_defaulttargetlabel', { default_target_label: defaultTargetLabel }), 'st-rework-doc-line')
    : null;

  const canSubmitReturnTicket = !appActions.isCleanReadOnlyConsumer();
  const canDispatchReturnAgent = Boolean(
    canSubmitReturnTicket
    && state.writable
    && typeof appActions.openAnchorCollaborationSession === 'function',
  );
  const hint = el(
    'p',
    canDispatchReturnAgent
      ? t('dialogue.workbench_local_rework_list_copy_handoff_immediate_agent_revision_left_keep')
      : t('dialogue.save_workbench_local_rework_list_human_copy_handoff_copy_change_count_readonly_auto'),
    'st-muted-xs',
  );

  const stageLabel = el('label', null, 'st-field');
  const stageLblSpan = el('span', t('dialogue.revision'), 'st-field-label');
  stageLblSpan.append(el('span', '*', 'st-required-star'));
  stageLabel.append(stageLblSpan);
  const stageSel = el('select', null, 'st-select');
  stageSel.setAttribute('data-testid', 'rework-target-stage-select');
  for (const [val, txt] of [
    ['clarify', t('dialogue.concept_dialogue_requirement')],
    ['design', t('dialogue.proposal_design_revision_doc')],
    ['build', t('dialogue.develop_task_implementation')],
    ['verify', t('dialogue.test_verify_case')],
  ]) {
    const opt = el('option', txt);
    opt.value = val;
    if (val === defaultStage) opt.selected = true;
    stageSel.append(opt);
  }
  stageLabel.append(stageSel);

  const assigneeLabel = el('label', null, 'st-field');
  assigneeLabel.append(el('span', t('dialogue.handoff_ui_0336'), 'st-field-label'));
  const assigneeInp = el('input', null, 'st-input');
  assigneeInp.type = 'text';
  assigneeInp.placeholder = t('dialogue.requirement');
  assigneeInp.setAttribute('data-testid', 'rework-assignee-input');
  assigneeLabel.append(assigneeInp);

  const reasonLabel = el('label', null, 'st-field');
  const reasonLblSpan = el('span', t('dialogue.revision_require'), 'st-field-label');
  reasonLblSpan.append(el('span', '*', 'st-required-star'));
  reasonLabel.append(reasonLblSpan);
  const reasonTa = el('textarea', null, 'st-textarea');
  reasonTa.rows = 4;
  reasonTa.placeholder = t('dialogue.description_change_count_revision');
  reasonTa.value = defaultReason || '';
  reasonTa.setAttribute('data-testid', 'rework-reason-textarea');
  reasonLabel.append(reasonTa);

  const errEl = el('div', '', 'st-wb-inline-error');
  errEl.hidden = true;

  const actRow = el('div', null, 'st-graph-controls st-rework-modal-actions');
  const cancelBtn = el('button', t('dialogue.cancel'), 'st-btn st-btn-xs');
  cancelBtn.type = 'button';
  cancelBtn.addEventListener('click', closeDrawer);
  const submitBtn = el('button', t('dialogue.save_local_rework_list'), 'st-btn st-btn-xs st-btn-rework-submit');
  submitBtn.type = 'button';
  submitBtn.setAttribute('data-testid', 'rework-confirm-submit-btn');
  const dispatchSubmitBtn = canDispatchReturnAgent
    ? el('button', t('dialogue.record_agent_change_count'), 'st-btn st-btn-xs st-btn-emerald')
    : null;
  if (dispatchSubmitBtn) {
    dispatchSubmitBtn.type = 'button';
    dispatchSubmitBtn.setAttribute('data-testid', 'rework-submit-and-dispatch-btn');
    dispatchSubmitBtn.setAttribute('data-dispatch', 'exec');
  }
  const syncSubmitDisabled = () => {
    const isEmpty = !reasonTa.value.trim();
    submitBtn.disabled = !canSubmitReturnTicket || isEmpty;
    submitBtn.title = !canSubmitReturnTicket
      ? t('dialogue.lock_submit_rework_item')
      : (isEmpty ? t('dialogue.save') : t('dialogue.save_current_project_local_rework_list'));
    if (dispatchSubmitBtn) {
      dispatchSubmitBtn.disabled = !canDispatchReturnAgent || isEmpty;
      dispatchSubmitBtn.title = isEmpty
        ? t('dialogue.change_count_ui_0345')
        : t('dialogue.save_rework_list_immediate_collab_session_revision');
    }
  };
  syncSubmitDisabled();
  reasonTa.addEventListener('input', () => {
    if (reasonTa.value.trim()) errEl.hidden = true;
    syncSubmitDisabled();
  });

  const handleReworkSubmit = async (alsoDispatch) => {
    const reasonText = reasonTa.value.trim();
    if (!reasonText) {
      errEl.textContent = t('dialogue.save_ui_0347');
      errEl.hidden = false;
      reasonTa.focus();
      return;
    }
    errEl.hidden = true;
    submitBtn.disabled = true;
    if (dispatchSubmitBtn) dispatchSubmitBtn.disabled = true;
    submitBtn.textContent = alsoDispatch ? t('dialogue.submit') : t('dialogue.save_ui_0349');
    try {
      const targetStageCode = stageSel.value || 'design';
      const targetStageText = stageSel.options[stageSel.selectedIndex]?.text || targetStageCode;
      const assigneeText = assigneeInp.value.trim();
      const summaryWithAssignee = assigneeText ? t('dialogue.handoff_assigneetext_reasontext', { assignee_text: assigneeText, reason_text: reasonText }) : reasonText;
      const sampleLabel = defaultTargetLabel || targetStageText;
      const submitRepoId = state.repoId || 'default';
      const res = await apiJsonWithSilentCsrf('/api/studio/return-samples', {
        action: 'submit',
        repo: state.repoId || undefined,
        sampleId: sampleLabel.slice(0, 80),
        targetCat: targetStageText,
        targetStage: targetStageCode,
        summary: summaryWithAssignee,
        colleagueNote: summaryWithAssignee,
      });
      const relCleanState = ensureCleanShellState(state).release;
      const authoritativeItem = res?.item
        || (Array.isArray(res?.returnSamples) && res.returnSamples.length > 0 ? res.returnSamples[res.returnSamples.length - 1] : null)
        || {
          returnId: res?.returnId || `RET-${Date.now()}`,
          sampleId: sampleLabel.slice(0, 80),
          targetCat: targetStageText,
          targetStage: targetStageCode,
          summary: summaryWithAssignee,
          colleagueNote: summaryWithAssignee,
          resolved: false,
          status: 'open',
        };
      if (Array.isArray(res?.returnSamples)) {
        relCleanState.returnSamplesByRepo[submitRepoId] = res.returnSamples;
      } else {
        const prevList = Array.isArray(relCleanState.returnSamplesByRepo[submitRepoId])
          ? relCleanState.returnSamplesByRepo[submitRepoId]
          : [];
        relCleanState.returnSamplesByRepo[submitRepoId] = [...prevList, authoritativeItem];
      }
      if (Array.isArray(state.returnSamples) && state.repoId === submitRepoId) {
        state.returnSamples = relCleanState.returnSamplesByRepo[submitRepoId];
      }
      const openCnt = relCleanState.returnSamplesByRepo[submitRepoId]
        .filter(r => r && !r.resolved && r.status !== 'resolved' && r.status !== 'cancelled')
        .length;
      if (state.repoId === submitRepoId) {
        if (state.lifecycleProgress?.threeTruthGate?.details) {
          state.lifecycleProgress.threeTruthGate.details.openReturnedSampleCount = openCnt;
        }
        if (state.snap?.lifecycleProgress?.threeTruthGate?.details) {
          state.snap.lifecycleProgress.threeTruthGate.details.openReturnedSampleCount = openCnt;
        }
      }
      closeDrawer();
      notifyRailRender();
      if (!appActions.isCleanShellActive() && state.tab === 'review') {
        appActions.renderActiveTab();
      }
      if (alsoDispatch && state.repoId === submitRepoId) {
        showStudioToast(t('dialogue.record_rework_item_agent_revision_session'), { tone: 'emerald' });
        dispatchReturnSampleToAgent(authoritativeItem, { repoId: submitRepoId });
      } else {
        showStudioToast(t('dialogue.saved_local_rework_list_copy_agent_change_count'), { tone: 'emerald' });
      }
      void Promise.resolve(appActions.silentRefreshRepoAndState?.({ refresh: true })).catch(() => null);
    } catch (err) {
      errEl.textContent = resolveServerMessage(err, 'dialogue.save_local_rework_item_failed');
      errEl.hidden = false;
      submitBtn.textContent = t('dialogue.save_local_rework_list');
      syncSubmitDisabled();
    }
  };

  submitBtn.addEventListener('click', () => { void handleReworkSubmit(false); });
  if (dispatchSubmitBtn) {
    dispatchSubmitBtn.addEventListener('click', () => { void handleReworkSubmit(true); });
  }
  actRow.append(cancelBtn, submitBtn, ...(dispatchSubmitBtn ? [dispatchSubmitBtn] : []));

  card.append(head, ...(docContextLine ? [docContextLine] : []), hint, stageLabel, assigneeLabel, reasonLabel, errEl, actRow);
  const dockEl = document.querySelector('.st-reader-dock');
  const railEl = document.getElementById('cleanRightProgressRail');
  const anchorEl = (dockEl && dockEl.offsetParent !== null) ? dockEl : ((railEl && !railEl.hidden) ? railEl : null);
  const anchorRect = anchorEl?.getBoundingClientRect?.();
  if (anchorRect && anchorRect.width >= 200 && anchorRect.height >= 100) {
    const topPx = Math.max(52, Math.floor(anchorRect.top));
    const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : (Math.floor(anchorRect.left) + Math.ceil(anchorRect.width));
    const naturalWidth = Math.ceil(vw - Math.floor(anchorRect.left));
    const widthPx = Math.min(vw, Math.max(260, naturalWidth));
    const safeLeftPx = Math.max(0, vw - widthPx);
    backdrop.style.top = `${topPx}px`;
    backdrop.style.left = `${safeLeftPx}px`;
    backdrop.style.width = `${widthPx}px`;
    backdrop.style.right = '0';
  } else {
    const tabBarRect = document.getElementById('studioModuleTabBar')?.getBoundingClientRect?.();
    const fallbackTop = Math.max(52, Math.ceil(tabBarRect?.bottom || 88));
    backdrop.style.top = `${fallbackTop}px`;
    backdrop.style.left = 'auto';
    backdrop.style.width = '300px';
    backdrop.style.right = '0';
  }
  onDrawerKeydown = ev => {
    if (ev.key === 'Escape') {
      closeDrawer();
    }
  };
  document.addEventListener('keydown', onDrawerKeydown);
  backdrop.append(card);
  document.body.append(backdrop);
  requestAnimationFrame(() => { reasonTa.focus?.(); });
}

export async function hydrateRepoReturnSamples(repoId = state.repoId, signal = undefined) {
  if (!repoId) return;
  try {
    const res = await apiJson(`/api/studio/return-samples?repo=${encodeURIComponent(repoId)}`, {
      cache: 'no-store',
      ...(signal ? { signal } : {}),
    });
    if (Array.isArray(res?.returnSamples)) {
      ensureCleanShellState(state).release.returnSamplesByRepo[repoId] = res.returnSamples;
    }
  } catch {}
}
