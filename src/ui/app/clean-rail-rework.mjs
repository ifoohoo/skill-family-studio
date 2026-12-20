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
    ? '请排查对应实现缺陷或验证缺口，完成最小精准修复并运行对应验证；改完后供用户在事务确认卡审阅 Diff 并一键销账该返工单。'
    : '请先核对并修订对应的需求或设计文档（保持制品图谱与上游追溯一致，不擅自越界改写无关源码），改完后供用户在事务确认卡审阅确认。';
  const targetLabel = item.targetCat || (isCodeStage ? '开发与验证' : '需求与方案设计');
  const desc = String(item.summary || item.colleagueNote || '待修订项').trim();
  const prompt = [
    `请处理返工单 ${rawId}（目标环节：${targetLabel}${item.sampleId && item.sampleId !== targetLabel ? `，关联对象：${item.sampleId}` : ''}）。`,
    `问题描述与修订要求：${desc}`,
    stageGuidance,
  ].join('\n');
  void openFn({
    repoId: repoId || state.repoId,
    anchor: {
      kind: 'return_sample',
      uid: `return_sample:${cleanRetId}`,
      code: cleanRetId,
      title: `返工单 ${cleanRetId}`,
    },
    dispatchTier: 'exec',
    toolProfile,
    role: 'revise',
    title: `处理返工单：${cleanRetId}`,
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
  card.setAttribute('aria-label', '记录本地返工单');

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
  closeBtn.setAttribute('aria-label', '关闭弹窗');
  closeBtn.addEventListener('click', closeDrawer);
  head.append(el('strong', '记录本地返工单'), closeBtn);

  const docContextLine = defaultTargetLabel
    ? el('div', `当前关联文档：${defaultTargetLabel}`, 'st-rework-doc-line')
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
      ? '支持仅记入工作台「本地返工清单」供后续查看与复制交接，或记账后立即派智能体按目标环节开展修订。左侧正文保持可读可滚动，方便摘录证据。'
      : '保存后将记入工作台「本地返工清单」供人工复制交接，支持随时查看、复制或标为已处理（只读模式下不自动改稿）。',
    'st-muted-xs',
  );

  const stageLabel = el('label', null, 'st-field');
  const stageLblSpan = el('span', '目标修订环节', 'st-field-label');
  stageLblSpan.append(el('span', '*', 'st-required-star'));
  stageLabel.append(stageLblSpan);
  const stageSel = el('select', null, 'st-select');
  stageSel.setAttribute('data-testid', 'rework-target-stage-select');
  for (const [val, txt] of [
    ['clarify', '① 构想与对话（补齐需求）'],
    ['design', '② 方案设计（修订文档）'],
    ['build', '③ 开发与任务（修正实现）'],
    ['verify', '④ 测试与验证（补齐用例）'],
  ]) {
    const opt = el('option', txt);
    opt.value = val;
    if (val === defaultStage) opt.selected = true;
    stageSel.append(opt);
  }
  stageLabel.append(stageSel);

  const assigneeLabel = el('label', null, 'st-field');
  assigneeLabel.append(el('span', '交接对象或负责人（选填）', 'st-field-label'));
  const assigneeInp = el('input', null, 'st-input');
  assigneeInp.type = 'text';
  assigneeInp.placeholder = '例如：业务需求方 / 架构负责人';
  assigneeInp.setAttribute('data-testid', 'rework-assignee-input');
  assigneeLabel.append(assigneeInp);

  const reasonLabel = el('label', null, 'st-field');
  const reasonLblSpan = el('span', '问题描述与修订要求', 'st-field-label');
  reasonLblSpan.append(el('span', '*', 'st-required-star'));
  reasonLabel.append(reasonLblSpan);
  const reasonTa = el('textarea', null, 'st-textarea');
  reasonTa.rows = 4;
  reasonTa.placeholder = '请说明具体问题、证据出处与期望修订内容…';
  reasonTa.value = defaultReason || '';
  reasonTa.setAttribute('data-testid', 'rework-reason-textarea');
  reasonLabel.append(reasonTa);

  const errEl = el('div', '', 'st-wb-inline-error');
  errEl.hidden = true;

  const actRow = el('div', null, 'st-graph-controls st-rework-modal-actions');
  const cancelBtn = el('button', '取消', 'st-btn st-btn-xs');
  cancelBtn.type = 'button';
  cancelBtn.addEventListener('click', closeDrawer);
  const submitBtn = el('button', '保存到本地返工清单', 'st-btn st-btn-xs st-btn-rework-submit');
  submitBtn.type = 'button';
  submitBtn.setAttribute('data-testid', 'rework-confirm-submit-btn');
  const dispatchSubmitBtn = canDispatchReturnAgent
    ? el('button', '记录并派智能体处理', 'st-btn st-btn-xs st-btn-emerald')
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
      ? '锁定消费视角下不可提交返工单'
      : (isEmpty ? '请先填写问题描述后再保存' : '保存至当前项目的本地返工清单');
    if (dispatchSubmitBtn) {
      dispatchSubmitBtn.disabled = !canDispatchReturnAgent || isEmpty;
      dispatchSubmitBtn.title = isEmpty
        ? '请先填写问题描述后再派发处理'
        : '保存至返工清单并立即拉起协作会话按目标环节修订';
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
      errEl.textContent = '请填写具体的问题描述后再保存。';
      errEl.hidden = false;
      reasonTa.focus();
      return;
    }
    errEl.hidden = true;
    submitBtn.disabled = true;
    if (dispatchSubmitBtn) dispatchSubmitBtn.disabled = true;
    submitBtn.textContent = alsoDispatch ? '提交中…' : '保存中…';
    try {
      const targetStageCode = stageSel.value || 'design';
      const targetStageText = stageSel.options[stageSel.selectedIndex]?.text || targetStageCode;
      const assigneeText = assigneeInp.value.trim();
      const summaryWithAssignee = assigneeText ? `[交接：${assigneeText}] ${reasonText}` : reasonText;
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
        showStudioToast('已记录返工单并拉起智能体修订会话', { tone: 'emerald' });
        dispatchReturnSampleToAgent(authoritativeItem, { repoId: submitRepoId });
      } else {
        showStudioToast('已保存至本地返工清单（可随时查看、复制或派智能体处理）', { tone: 'emerald' });
      }
      void Promise.resolve(appActions.silentRefreshRepoAndState?.({ refresh: true })).catch(() => null);
    } catch (err) {
      errEl.textContent = err?.message || '保存本地返工单失败';
      errEl.hidden = false;
      submitBtn.textContent = '保存到本地返工清单';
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
