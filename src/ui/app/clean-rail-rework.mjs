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

  const hint = el(
    'p',
    '保存后将记入工作台「本地返工清单」供人工复制交接，支持随时查看、复制或标为已处理（不改动目标项目代码，也不自动改稿）。左侧正文保持可读可滚动，方便直接划词摘录证据出处。',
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
  const canSubmitReturnTicket = !appActions.isCleanReadOnlyConsumer();
  const syncSubmitDisabled = () => {
    const isEmpty = !reasonTa.value.trim();
    submitBtn.disabled = !canSubmitReturnTicket || isEmpty;
    submitBtn.title = !canSubmitReturnTicket
      ? '锁定消费视角下不可提交返工单'
      : (isEmpty ? '请先填写问题描述后再保存' : '保存至当前项目的本地返工清单');
  };
  syncSubmitDisabled();
  reasonTa.addEventListener('input', () => {
    if (reasonTa.value.trim()) errEl.hidden = true;
    syncSubmitDisabled();
  });
  submitBtn.addEventListener('click', async () => {
    const reasonText = reasonTa.value.trim();
    if (!reasonText) {
      errEl.textContent = '请填写具体的问题描述后再保存。';
      errEl.hidden = false;
      reasonTa.focus();
      return;
    }
    errEl.hidden = true;
    submitBtn.disabled = true;
    submitBtn.textContent = '保存中…';
    try {
      const targetStageText = stageSel.options[stageSel.selectedIndex]?.text || stageSel.value;
      const assigneeText = assigneeInp.value.trim();
      const summaryWithAssignee = assigneeText ? `[交接：${assigneeText}] ${reasonText}` : reasonText;
      const sampleLabel = defaultTargetLabel || targetStageText;
      const activeRepoKey = state.repoId || 'default';
      const res = await apiJsonWithSilentCsrf('/api/studio/return-samples', {
        action: 'submit',
        repo: state.repoId || undefined,
        sampleId: sampleLabel.slice(0, 80),
        targetCat: targetStageText,
        summary: summaryWithAssignee,
        colleagueNote: summaryWithAssignee,
      });
      const relCleanState = ensureCleanShellState(state).release;
      if (Array.isArray(res?.returnSamples)) {
        relCleanState.returnSamplesByRepo[activeRepoKey] = res.returnSamples;
      } else {
        const prevList = Array.isArray(relCleanState.returnSamplesByRepo[activeRepoKey])
          ? relCleanState.returnSamplesByRepo[activeRepoKey]
          : [];
        relCleanState.returnSamplesByRepo[activeRepoKey] = [
          ...prevList,
          {
            returnId: res?.returnId || `RET-${Date.now()}`,
            sampleId: sampleLabel.slice(0, 80),
            targetCat: targetStageText,
            summary: summaryWithAssignee,
            colleagueNote: summaryWithAssignee,
            resolved: false,
            status: 'open',
          },
        ];
      }
      if (Array.isArray(state.returnSamples)) {
        state.returnSamples = relCleanState.returnSamplesByRepo[activeRepoKey];
      }
      const openCnt = relCleanState.returnSamplesByRepo[activeRepoKey]
        .filter(r => r && !r.resolved && r.status !== 'resolved' && r.status !== 'cancelled')
        .length;
      if (state.lifecycleProgress?.threeTruthGate?.details) {
        state.lifecycleProgress.threeTruthGate.details.openReturnedSampleCount = openCnt;
      }
      if (state.snap?.lifecycleProgress?.threeTruthGate?.details) {
        state.snap.lifecycleProgress.threeTruthGate.details.openReturnedSampleCount = openCnt;
      }
      closeDrawer();
      notifyRailRender();
      if (!appActions.isCleanShellActive() && state.tab === 'review') {
        appActions.renderActiveTab();
      }
      showStudioToast('已保存至本地返工清单（可随时查看、复制并人工交接）', { tone: 'emerald' });
      void Promise.resolve(appActions.silentRefreshRepoAndState?.({ refresh: true })).catch(() => null);
    } catch (err) {
      errEl.textContent = err?.message || '保存本地返工单失败';
      errEl.hidden = false;
      submitBtn.textContent = '保存到本地返工清单';
      syncSubmitDisabled();
    }
  });
  actRow.append(cancelBtn, submitBtn);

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
