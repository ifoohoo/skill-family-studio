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

import { t } from '../../i18n.mjs';
import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import {
  rememberStage2TabSelection,
  resolveRepoStage2SubView,
} from '../clean-shell/stage2-tab-memory.mjs';
import {
  applyStageObservationAttributes,
  deriveStageObservation,
} from '../clean-shell/stage-observation.mjs';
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
import { collectTopbarHealthIssues } from './topbar-repos-topbar.mjs';

export function syncModuleTabBarFades(barEl = null) {
  if (typeof document === 'undefined' && !barEl) return;
  const bar = barEl || document.getElementById('studioModuleTabBar');
  if (!bar) return;
  const maxScroll = Math.max(0, Number(bar.scrollWidth || 0) - Number(bar.clientWidth || 0));
  const scrollLeft = Number(bar.scrollLeft || 0);
  if (!bar.classList || typeof bar.classList.toggle !== 'function') return;
  bar.classList.toggle('fade-left', maxScroll > 2 && scrollLeft > 2);
  bar.classList.toggle('fade-right', maxScroll > 2 && scrollLeft < maxScroll - 2);
}

export function deriveCurrentCleanStageObservation({ lpOverride = null } = {}) {
  const lp = lpOverride || (state.bootLoaded ? appActions.getEffectiveLifecycleProgress?.() : null) || state.lifecycleProgress || null;
  const curRepo = Array.isArray(state.repos) ? (state.repos.find(r => r && r.id === state.repoId) || null) : null;
  const roNow = Boolean(isCleanReadOnlyConsumer());
  const isSyncingNow = Boolean(!state.bootLoaded || (curRepo && (!state.snap || state.snap.repoId !== curRepo.id)));
  const globalHealthIssues = (roNow || isSyncingNow) ? [] : collectTopbarHealthIssues(curRepo);
  const observation = deriveStageObservation({
    cleanTab: state.cleanTab || 'dialogue',
    state,
    snap: state.snap,
    repo: curRepo,
    repoId: state.repoId,
    lifecycleProgress: lp,
    globalHealthIssues,
    isReadOnlyConsumer: roNow,
  });
  return { lp, curRepo, roNow, globalHealthIssues, observation };
}

export function syncModuleTabStageStates(lpOverride = null) {
  if (typeof document === 'undefined') return;
  const tabBar = document.getElementById('studioModuleTabBar');
  if (!tabBar) return;
  const { lp, curRepo: curRepoForTabs, observation } = deriveCurrentCleanStageObservation({ lpOverride });
  const stagesById = new Map((lp?.macroStages || []).map(s => [s.id, s]));
  const profileCtx = state?.snap?.profileContext || null;
  const isNonSkillProfile = Boolean(
    profileCtx
    && (profileCtx.hasSkillFamilyPack === false
      || profileCtx.exitGatePolicy === 'profile-exit-gates'
      || profileCtx.exitGatePolicy === 'unconfigured'),
  );
  const isExemptBlind = Boolean(lp?.threeTruthGate?.isDeterministicScriptExempt || lp?.threeTruthGate?.isPureDocsExempt);
  const snapStageLabels = profileCtx?.stageLabels || null;
  const verifyLabel = lp?.stageLabels?.verify || snapStageLabels?.verify || ((isExemptBlind || isNonSkillProfile) ? t('shell.test_verify') : t('shell.test_blind_test'));
  const releaseLabel = lp?.stageLabels?.release || snapStageLabels?.release || (isNonSkillProfile ? t('shell.delivery_ready') : t('shell.trial_release'));
  const stage4LabelEl = document.getElementById('stage4TabLabel');
  if (stage4LabelEl) {
    stage4LabelEl.textContent = verifyLabel;
  }
  const stage5LabelEl = document.getElementById('stage5TabLabel');
  if (stage5LabelEl) {
    stage5LabelEl.textContent = releaseLabel;
  }
  const baseLabels = {
    clarify: t('shell.concept_dialogue_onboarding_shell_tabs'),
    design: t('shell.design_onboarding_shell_tabs'),
    build: t('shell.develop_task_onboarding_shell_tabs'),
    verify: `④ ${verifyLabel}`,
    release: `⑤ ${releaseLabel}`,
  };
  const stageNumById = { clarify: '1', design: '2', build: '3', verify: '4', release: '5' };
  const tabRevProg = curRepoForTabs ? countRepoProgress(curRepoForTabs) : { hasUnreviewedBlocking: false, blockingCount: 0, unresolvedAnnotations: 0 };
  const isReviewGateLocked = Boolean(tabRevProg.hasUnreviewedBlocking);
  const lockedForwardStages = new Set(['build', 'verify', 'release']);
  const cleanHostEl = document.getElementById('cleanShellHost');
  if (cleanHostEl) applyStageObservationAttributes(cleanHostEl, observation);
  tabBar.querySelectorAll('[data-stage-id]').forEach(node => {
    const stageId = node.getAttribute('data-stage-id');
    const st = stagesById.get(stageId) || null;
    const derivedStage = observation.stagesById?.[stageId] || null;
    const stState = derivedStage
      ? derivedStage.tabAttr
      : (st && (st.status === 'completed' || st.status === 'rework') ? st.status : 'pending');
    node.setAttribute('data-stage-state', stState);
    const isForwardLocked = isReviewGateLocked && lockedForwardStages.has(stageId);
    if (isForwardLocked) {
      node.setAttribute('data-review-gate-locked', '1');
    } else {
      node.removeAttribute('data-review-gate-locked');
    }
    const glyphEl = node.querySelector('.st-stage-glyph');
    const hasStepNum = Boolean(node.querySelector('.st-stage-tab-num'));
    // P2-4 + F-07 + v0.13.0 + v0.20.0: 严格执行 5 对 3 映射（done->✓, running/awaiting_confirm/blocked->◉, idle->○）
    const glyphTxt = derivedStage
      ? (derivedStage.tabGlyph === '○' && !hasStepNum ? (stageNumById[stageId] || '○') : derivedStage.tabGlyph)
      : (stState === 'completed' ? '✓' : (stState === 'rework' ? '◉' : (hasStepNum ? '○' : (stageNumById[stageId] || '○'))));
    let stateHuman = stState === 'completed' ? t('shell.completed') : (stState === 'rework' ? t('shell.pending_rework_check') : t('shell.pending'));
    if (stState === 'rework' && st?.reason) {
      stateHuman = t('shell.rework_st_reason', { reason: st.reason });
    } else if (isForwardLocked) {
      stateHuman = t('shell.review_lock_round_tabrevprog_blockingcount_tabrevprog_unresolvedannotations_item_unreviewed_only_after_complete', { blocking_count: tabRevProg.blockingCount || tabRevProg.unresolvedAnnotations });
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
  syncModuleTabBarFades(tabBar);
}

export function resolveCleanNavHighlight(state, cleanState, curReqSub) {
  const profileReturnTab = cleanState?.dialogue?.activeToolDrawer === 'profiles'
    && state.returnCleanTab
    && state.returnCleanTab !== 'dialogue'
    ? state.returnCleanTab
    : null;
  const highlightTab = profileReturnTab || (state.cleanTab || 'dialogue');
  const highlightReqSub = profileReturnTab === 'requirements'
    ? (state.returnSubView || curReqSub)
    : curReqSub;
  return { highlightTab, highlightReqSub, profileReturnTab };
}

export function syncCleanModuleTabs() {
  if (typeof document === 'undefined') return;
  const curTab = state.cleanTab || 'dialogue';
  document.documentElement.dataset.cleanTab = curTab;
  const cleanStateTabs = ensureCleanShellState(state);
  const curReqSub = resolveRepoStage2SubView(cleanStateTabs.requirements, state.repoId);
  const { highlightTab, highlightReqSub } = resolveCleanNavHighlight(state, cleanStateTabs, curReqSub);
  appActions.syncLifecycleTabVisibility();

  // 同步阶段② S1 主画布内聚四视图切换条上的实时进度计数与选中态
  const reviewTabBtn = document.getElementById('stage2TabReviewBtn');
  if (reviewTabBtn) {
    const curRepo = state.repos.find(r => r.id === state.repoId) || null;
    const prog = curRepo ? countRepoProgress(curRepo) : { decided: 0, total: 0 };
    reviewTabBtn.textContent = prog.total > 0 ? t('shell.doc_count_doc_review_prog_decided_prog_total', { decided: prog.decided, total: prog.total }) : t('shell.doc_count_doc_review');
  }

  document.querySelectorAll('#studioModuleTabBar [data-clean-tab]').forEach(btn => {
    const isStage2Btn = btn.dataset.cleanTab === 'requirements';
    const active = isStage2Btn
      ? (highlightTab === 'requirements' || highlightTab === 'graph')
      : btn.dataset.cleanTab === highlightTab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.st-stage2-inline-subtabs [data-clean-tab]').forEach(btn => {
    const subAttr = btn.dataset.stage2Sub || '';
    const active = btn.dataset.cleanTab === 'graph'
      ? highlightTab === 'graph'
      : (highlightTab === 'requirements' && subAttr === highlightReqSub);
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
    manualBtn.textContent = t('shell.manual');
    manualBtn.title = isGuide ? t('shell.in_progress_read_user_manual_esc_back_workbench') : t('shell.user_manual_description');
  }
  syncFirstRunOnboardingBar();
  syncDevModeReturnBar();
  appActions.renderTopbarHealthLight?.();
  appActions.syncTopbarOverflowMenu?.();
  syncModuleTabBarFades();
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
    const modeTxt = (curInfo?.mode || tsState?.runningMode) === 'full' ? t('shell.test') : t('shell.test_onboarding_shell_tabs');
    badgeBtn.textContent = t('shell.modetxt_running_sec_s', { mode_txt: modeTxt, sec: sec });
    const curLp = state.bootLoaded ? appActions.getEffectiveLifecycleProgress() : null;
    const vLbl = curLp?.stageLabels?.verify || state?.snap?.profileContext?.stageLabels?.verify || t('shell.test_verify');
    badgeBtn.title = t('shell.test_running_vlbl_terminal', { v_lbl: vLbl });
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
  if (targetTab !== 'guide' && !(targetTab === 'dialogue' && state.returnCleanTab && state.returnCleanTab !== 'dialogue')) {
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
    const urlTab = targetTab === 'dialogue' && state.returnCleanTab && state.returnCleanTab !== 'dialogue'
      ? state.returnCleanTab
      : targetTab;
    u.searchParams.set('tab', urlTab);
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
  if (state.repoId && targetTab === 'requirements') {
    const rqState = ensureCleanShellState(state).requirements;
    rqState.inboxNeedsRefreshByRepo = rqState.inboxNeedsRefreshByRepo || {};
    rqState.inboxNeedsRefreshByRepo[state.repoId] = true;
  }
  if (state.repoId && (targetTab === 'requirements' || targetTab === 'graph')) {
    rememberStage2TabSelection(ensureCleanShellState(state).requirements, state.repoId, { cleanTab: targetTab });
  }
  syncCleanModuleTabs();
  const doRender = shellBridge.renderCleanShell || appActions.renderCleanShell;
  doRender?.();
}

export function syncCleanReviewFocusClass() {
  if (typeof document === 'undefined') return;
  const activeClean = state.cleanTab || 'dialogue';
  const reqSub = resolveRepoStage2SubView(ensureCleanShellState(state).requirements, state.repoId);
  const isReviewFocus = Boolean(isCleanShellActive() && activeClean === 'requirements' && reqSub === 'review');
  document.documentElement.classList.toggle('is-clean-review-focus', isReviewFocus);
}

shellBridge.switchCleanTab = switchCleanTab;
