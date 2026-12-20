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
// 洁净壳模块页签状态同步、后台测试徽标与页签切换

import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import {
  appActions,
  countRepoProgress,
  runtimeRefs,
  state,
  stopLockTicker,
} from './state-and-dom.mjs';
import {
  clearStudioToast,
  closeRepoPopover,
} from './api-and-feedback.mjs';
import {
  isCleanReadOnlyConsumer,
  isCleanShellActive,
  shellBridge,
  syncDevModeReturnBar,
} from './onboarding-shell-mode.mjs';
import {
  shouldShowFirstRunOnboarding,
  syncFirstRunOnboardingBar,
} from './onboarding-shell-onboarding.mjs';

export function syncModuleTabStageStates(lpOverride = null) {
  if (typeof document === 'undefined') return;
  const tabBar = document.getElementById('studioModuleTabBar');
  if (!tabBar) return;
  const lp = lpOverride || (state.bootLoaded ? appActions.getEffectiveLifecycleProgress() : null);
  const stagesById = new Map((lp?.macroStages || []).map(s => [s.id, s]));
  const isExemptBlind = Boolean(lp?.threeTruthGate?.isDeterministicScriptExempt || lp?.threeTruthGate?.isPureDocsExempt);
  const snapStageLabels = state?.snap?.profileContext?.stageLabels || null;
  const verifyLabel = lp?.stageLabels?.verify || snapStageLabels?.verify || (isExemptBlind ? '测试与验证' : '测试与盲测');
  const releaseLabel = lp?.stageLabels?.release || snapStageLabels?.release || '试用与发布';
  const stage4LabelEl = document.getElementById('stage4TabLabel');
  if (stage4LabelEl) {
    stage4LabelEl.textContent = verifyLabel;
  }
  const stage5LabelEl = document.getElementById('stage5TabLabel');
  if (stage5LabelEl) {
    stage5LabelEl.textContent = releaseLabel;
  }
  const baseLabels = {
    clarify: '① 构想与对话',
    design: '② 方案设计',
    build: '③ 开发与任务',
    verify: `④ ${verifyLabel}`,
    release: `⑤ ${releaseLabel}`,
  };
  const stageNumById = { clarify: '1', design: '2', build: '3', verify: '4', release: '5' };
  const curRepoForTabs = state.repos.find(r => r.id === state.repoId) || null;
  const tabRevProg = curRepoForTabs ? countRepoProgress(curRepoForTabs) : { hasUnreviewedBlocking: false, blockingCount: 0, unresolvedAnnotations: 0 };
  const isReviewGateLocked = Boolean(tabRevProg.hasUnreviewedBlocking);
  const lockedForwardStages = new Set(['build', 'verify', 'release']);
  tabBar.querySelectorAll('[data-stage-id]').forEach(node => {
    const stageId = node.getAttribute('data-stage-id');
    const st = stagesById.get(stageId) || null;
    const stState = st && (st.status === 'completed' || st.status === 'rework') ? st.status : 'pending';
    node.setAttribute('data-stage-state', stState);
    const isForwardLocked = isReviewGateLocked && lockedForwardStages.has(stageId);
    if (isForwardLocked) {
      node.setAttribute('data-review-gate-locked', '1');
    } else {
      node.removeAttribute('data-review-gate-locked');
    }
    const glyphEl = node.querySelector('.st-stage-glyph');
    const hasStepNum = Boolean(node.querySelector('.st-stage-tab-num'));
    // P2-4 + F-07 + v0.13.0: 保留独立步骤数字徽标 1-5，状态图标同步展示 ✓ / ◉ / ○
    const glyphTxt = stState === 'completed'
      ? '✓'
      : (stState === 'rework' ? '◉' : (hasStepNum ? '○' : (stageNumById[stageId] || '○')));
    let stateHuman = stState === 'completed' ? '已完成' : (stState === 'rework' ? '待返工核对' : '待推进');
    if (stState === 'rework' && st?.reason) {
      stateHuman = `返工中：${st.reason}`;
    } else if (isForwardLocked) {
      stateHuman = `审阅门禁锁定：本轮尚有 ${tabRevProg.blockingCount || tabRevProg.unresolvedAnnotations} 项内容未审阅，完成后方可推进`;
    }
    if (glyphEl) glyphEl.textContent = glyphTxt;
    const baseLbl = baseLabels[stageId] || stageId;
    node.setAttribute('aria-label', `${baseLbl}，${stateHuman}`);
    if (stState === 'rework' && st?.reason) {
      node.setAttribute('data-overflow-tooltip', `${baseLbl} | ${st.reason}`);
    } else if (isForwardLocked) {
      node.setAttribute('data-overflow-tooltip', `${baseLbl} | ${stateHuman}`);
    } else {
      node.removeAttribute('data-overflow-tooltip');
    }
  });
}

export function syncCleanModuleTabs() {
  if (typeof document === 'undefined') return;
  const curTab = state.cleanTab || 'dialogue';
  document.documentElement.dataset.cleanTab = curTab;
  const curReqSub = ensureCleanShellState(state).requirements.subView || 'ledger';
  appActions.syncLifecycleTabVisibility();

  // 同步阶段② S1 主画布内聚四视图切换条上的实时进度计数与选中态
  const reviewTabBtn = document.getElementById('stage2TabReviewBtn');
  if (reviewTabBtn) {
    const curRepo = state.repos.find(r => r.id === state.repoId) || null;
    const prog = curRepo ? countRepoProgress(curRepo) : { decided: 0, total: 0 };
    reviewTabBtn.textContent = prog.total > 0 ? `逐篇文档审阅 (${prog.decided}/${prog.total})` : '逐篇文档审阅';
  }

  document.querySelectorAll('#studioModuleTabBar [data-clean-tab]').forEach(btn => {
    const isStage2Btn = btn.dataset.cleanTab === 'requirements';
    const active = isStage2Btn
      ? (curTab === 'requirements' || curTab === 'graph')
      : btn.dataset.cleanTab === curTab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.st-stage2-inline-subtabs [data-clean-tab]').forEach(btn => {
    const subAttr = btn.dataset.stage2Sub || '';
    const active = btn.dataset.cleanTab === 'graph'
      ? curTab === 'graph'
      : (curTab === 'requirements' && subAttr === curReqSub);
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.documentElement.classList.toggle('is-clean-guide-focus', isCleanShellActive() && curTab === 'guide');
  syncModuleTabStageStates();
  const manualBtn = document.getElementById('st-manual-btn');
  if (manualBtn) {
    const isGuide = isCleanShellActive() ? curTab === 'guide' : state.tab === 'guide';
    manualBtn.classList.toggle('is-active', isGuide);
    manualBtn.setAttribute('aria-selected', String(isGuide));
    manualBtn.textContent = '手册';
    manualBtn.title = isGuide ? '正在阅读操作手册（再次点击或按 Esc 返回工作台）' : '按需查阅操作手册与图例说明';
  }
  syncFirstRunOnboardingBar();
  syncDevModeReturnBar();
  appActions.renderTopbarHealthLight?.();
  appActions.syncTopbarOverflowMenu?.();
}

export function syncTopbarBackgroundTestBadge(info = null) {
  if (typeof document === 'undefined') return;
  const badgeBtn = document.getElementById('topbarBgTestBadge');
  if (!badgeBtn) return;
  if (info && typeof info === 'object') {
    state._bgTestRunInfo = info;
  }
  const curInfo = state._bgTestRunInfo || null;
  const tsState = state._cleanShell?.tests || null;
  const isRunning = Boolean(curInfo?.running || tsState?.runStatus === 'running');
  const showBg = Boolean(isRunning && isCleanShellActive() && state.cleanTab !== 'tests');
  badgeBtn.hidden = !showBg;
  if (showBg) {
    const sec = Number(curInfo?.elapsedSec ?? (tsState?.startedAtMs ? Math.max(0, Math.floor((Date.now() - tsState.startedAtMs) / 1000)) : 0));
    const modeTxt = (curInfo?.mode || tsState?.runningMode) === 'full' ? '全量测试' : '测试';
    badgeBtn.textContent = `后台${modeTxt}运行中 (${sec}s) | 查看`;
    const curLp = state.bootLoaded ? appActions.getEffectiveLifecycleProgress() : null;
    const vLbl = curLp?.stageLabels?.verify || state?.snap?.profileContext?.stageLabels?.verify || '测试与验证';
    badgeBtn.title = `测试仍在后台运行中，点击切回「④ ${vLbl}」查看实时终端`;
  }
  if (!badgeBtn.dataset.bound) {
    badgeBtn.dataset.bound = '1';
    badgeBtn.addEventListener('click', () => { switchCleanTab('tests'); });
  }
}

export function switchCleanTab(nextCleanTab, { skipScrollReset = false, fromOnboarding = false } = {}) {
  const validTabs = new Set(['dialogue', 'requirements', 'graph', 'tests', 'orchestration', 'release', 'lifecycle', 'guide']);
  const roConsumer = isCleanReadOnlyConsumer();
  const targetTab = roConsumer
    ? (nextCleanTab === 'guide' ? 'guide' : 'release')
    : (validTabs.has(nextCleanTab) ? nextCleanTab : 'dialogue');
  const prevTab = state.cleanTab;
  if (!fromOnboarding && prevTab && prevTab !== targetTab && shouldShowFirstRunOnboarding() && !state.onboardingAutoCollapsed) {
    state.onboardingAutoCollapsed = true;
  }
  if (targetTab !== 'guide') {
    state.lastNonGuideCleanTab = targetTab;
  }
  state.cleanTab = targetTab;
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.cleanTab = state.cleanTab || 'dialogue';
  }
  appActions.closeMobileChatDrawer?.();
  syncTopbarBackgroundTestBadge();
  if (prevTab !== targetTab) {
    clearStudioToast();
  }
  closeRepoPopover();
  appActions.closeEnvPopover();
  appActions.closeSecurityPopover();
  appActions.closeModuleDropdown();
  appActions.closeTopbarHealthPopover?.();
  appActions.closeTopbarOverflowMenu?.();
  if (typeof document !== 'undefined') {
    document.getElementById('st-wizard-modal')?.remove();
    document.getElementById('st-rework-return-backdrop')?.remove();
  }
  if (targetTab !== 'orchestration') stopLockTicker();
  if (targetTab !== 'graph' && runtimeRefs.graphAbortCtrl) {
    runtimeRefs.graphAbortCtrl.abort();
    runtimeRefs.graphAbortCtrl = null;
  }
  const legacyTabMap = {
    dialogue: 'workbench',
    requirements: 'review',
    graph: 'graph',
    tests: 'runtime',
    orchestration: 'runtime',
    release: 'guide',
    lifecycle: 'lifecycle',
    guide: 'guide',
  };
  state.tab = legacyTabMap[targetTab] || 'graph';
  if (typeof location !== 'undefined') {
    const u = new URL(location.href);
    u.searchParams.set('tab', targetTab);
    u.searchParams.delete('mode');
    if (state.repoId) u.searchParams.set('repo', state.repoId);
    history.replaceState(null, '', u);
  }
  if (!skipScrollReset && prevTab !== targetTab && typeof document !== 'undefined') {
    const mc = document.getElementById('st-main-canvas');
    if (mc) mc.scrollTop = 0;
  }
  if (targetTab === 'tests' || targetTab === 'release') {
    ensureCleanShellState(state).tests.needsStatusRefresh = true;
  }
  syncCleanModuleTabs();
  const doRender = shellBridge.renderCleanShell || appActions.renderCleanShell;
  doRender?.();
}

export function syncCleanReviewFocusClass() {
  if (typeof document === 'undefined') return;
  const activeClean = state.cleanTab || 'dialogue';
  const reqSub = ensureCleanShellState(state).requirements?.subView || 'ledger';
  const isReviewFocus = Boolean(isCleanShellActive() && activeClean === 'requirements' && reqSub === 'review');
  document.documentElement.classList.toggle('is-clean-review-focus', isReviewFocus);
}

shellBridge.switchCleanTab = switchCleanTab;
