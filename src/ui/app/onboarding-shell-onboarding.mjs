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
// 首次六站新手引导、高亮聚焦与侧栏自动折叠逻辑

import { t } from '../../i18n.mjs';
import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import {
  FIRST_RUN_ONBOARDING_STEPS,
  normalizeOnboardingState,
} from '../tri-shell-state.mjs';
import {
  appActions,
  el,
  state,
} from './state-and-dom.mjs';
import { showStudioToast } from './api-and-feedback.mjs';
import {
  getSidebarPref,
  isCleanReadOnlyConsumer,
  isCleanShellActive,
  shellBridge,
} from './onboarding-shell-mode.mjs';

function clearOnboardingHighlights() {
  if (typeof document === 'undefined') return;
  for (const node of document.querySelectorAll('.is-onboarding-target')) {
    node.classList.remove('is-onboarding-target');
  }
  for (const node of document.querySelectorAll('.is-onboarding-zone')) {
    node.classList.remove('is-onboarding-zone');
  }
}

function readLocalOnboardingMirror() {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem('studio.onboarding.state');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      completed: Boolean(parsed.completed),
      dismissed: Boolean(parsed.dismissed),
    };
  } catch {
    return null;
  }
}

function writeLocalOnboardingMirror(val) {
  if (typeof localStorage === 'undefined') return;
  try {
    if (!val) localStorage.removeItem('studio.onboarding.state');
    else localStorage.setItem('studio.onboarding.state', JSON.stringify({
      completed: Boolean(val.completed),
      dismissed: Boolean(val.dismissed),
    }));
  } catch {}
}

function getEffectiveOnboardingState() {
  if (!state.navState) {
    const mir = readLocalOnboardingMirror();
    return {
      completed: Boolean(mir?.completed),
      dismissed: Boolean(mir?.dismissed),
      currentStepId: null,
    };
  }
  const norm = normalizeOnboardingState(state.navState.onboarding);
  if (!norm.completed && !norm.dismissed) {
    const mir = readLocalOnboardingMirror();
    if (mir?.completed) norm.completed = true;
    if (mir?.dismissed) norm.dismissed = true;
  }
  state.navState.onboarding = norm;
  return state.navState.onboarding;
}

export function isMatureTakeoverRepo() {
  if (!state.snap || state.snap.configStatus === 'unconfigured') return false;
  const lp = appActions.getEffectiveLifecycleProgress?.();
  const hasLiveRelease = Boolean(
    lp?.liveReleaseBadge?.hasLiveRelease
    || state.currentRelease?.workspaceReleaseId
    || state.currentRelease?.releaseId
    || Object.values(state.currentRelease?.slices || {}).some(s => s && s.verifiedReleaseId),
  );
  if (hasLiveRelease) return true;
  const snapNodes = Array.isArray(state.snap.nodes) ? state.snap.nodes : [];
  const hasPopulatedGraph = snapNodes.length > 0 || Number(state.snap.counts?.nodes || 0) > 0;
  const requirementsCount = Number(
    state.snap.counts?.requirements
    ?? state.snap.requirementsCount
    ?? snapNodes.filter(n => n && n.type === 'requirement').length
    ?? 0,
  );
  if (requirementsCount > 0 || hasPopulatedGraph) return true;
  const dlgNodes = lp?.subpathTreesByModule?.dialogue?.nodes || [];
  const confirmedDims = dlgNodes.filter(n => n && /^[CD][1-4]$/.test(String(n.id || '')) && (n.status === 'completed' || n.confirmed)).length;
  const reviewableCount = Array.isArray(state.snap.reviewItems)
    ? state.snap.reviewItems.filter(it => it && !it.isMachineContract).length
    : 0;
  return confirmedDims >= 4 && reviewableCount >= 3;
}

export function shouldShowFirstRunOnboarding() {
  if (typeof document === 'undefined') return false;
  if (!isCleanShellActive()) return false;
  if (isCleanReadOnlyConsumer()) return false;
  if (state.writable === false) return false;
  // 等待首屏项目快照与环境探测水合完成；已引导过首屏且仅后台刷新时保持稳定不闪烁
  const hasReadySnap = Boolean(state.snap || (state.bootLoaded && Array.isArray(state.repos) && state.repos.length > 0));
  const isConfirmedEmptyWorkspace = Boolean(state._reposLoaded && Array.isArray(state.repos) && state.repos.length === 0);
  if (!hasReadySnap && !isConfirmedEmptyWorkspace) return false;
  if (!state.env && !state.envState) return false;
  const isEmbed = Boolean(
    state.navState?.isEmbed
    || (typeof location !== 'undefined' && new URLSearchParams(location.search || '').get('embed') === '1'),
  );
  if (isEmbed) return false;
  if (state.cleanTab === 'guide') return false;
  // P1-2: 成熟接盘项目（四维基线 4/4 已齐备且已有待审方案文档）默认关闭作者态新手引导，仅保留顶栏按需重开入口
  if (isMatureTakeoverRepo() && !state.onboardingExplicitlyReplayed) return false;
  const onb = getEffectiveOnboardingState();
  return !onb.completed && !onb.dismissed;
}

function getCurrentOnboardingStep() {
  const onb = getEffectiveOnboardingState();
  const found = onb.currentStepId
    ? FIRST_RUN_ONBOARDING_STEPS.find(s => s.id === onb.currentStepId)
    : null;
  return found || FIRST_RUN_ONBOARDING_STEPS[0];
}

function applyOnboardingHighlightsForStep(step) {
  clearOnboardingHighlights();
  if (!step || !shouldShowFirstRunOnboarding()) return;
  const isVisible = node => {
    if (!node || node.hidden) return false;
    if (node.offsetParent !== null) return true;
    try {
      const style = window.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    } catch {
      return false;
    }
  };
  const pre = (state.env || state.envState)?.preEntryReadiness || null;
  const hasMissingEnv = Boolean(
    pre && (
      pre.hasAvailableCli === false
      || pre.pluginClosure?.status === 'missing_required'
      || pre.pluginClosure?.status === 'missing_recommended'
    ),
  );

  if (Array.isArray(step.zoneSelectors) && !(step.id === 'step_env_and_skeleton' && hasMissingEnv)) {
    for (const sel of step.zoneSelectors) {
      const z = document.querySelector(sel);
      if (isVisible(z)) z.classList.add('is-onboarding-zone');
    }
  }

  let selectors = [...(step.highlightSelectors || [])];
  if (step.id === 'step_env_and_skeleton' && hasMissingEnv) {
    selectors = ['[data-testid="clean-preentry-readiness-card"]'];
  }
  if (step.id === 'step_design' && isVisible(document.querySelector('[data-testid="req-empty-extract-btn"]'))) {
    selectors = selectors.filter(s => s !== '[data-testid="req-create-open-btn"]');
    selectors.push('[data-testid="req-empty-extract-btn"]');
  }

  for (const sel of selectors) {
    const node = document.querySelector(sel);
    if (isVisible(node)) {
      node.classList.add('is-onboarding-target');
    }
  }
}

async function activateOnboardingStep(stepIndex) {
  const idx = Math.max(0, Math.min(FIRST_RUN_ONBOARDING_STEPS.length - 1, stepIndex));
  const step = FIRST_RUN_ONBOARDING_STEPS[idx];
  const onb = getEffectiveOnboardingState();
  onb.completed = false;
  onb.dismissed = false;
  onb.currentStepId = step.id;
  const dlgState = ensureCleanShellState(state).dialogue;
  const pre = (state.env || state.envState)?.preEntryReadiness || null;
  const isMissingPlugins = pre?.pluginClosure?.status === 'missing_required'
    || pre?.pluginClosure?.status === 'missing_recommended';
  if (step.id === 'step_env_and_skeleton') {
    dlgState.readinessExpanded = false;
  } else if (step.id === 'step_dialogue') {
    dlgState.treeCollapsePref = 'open';
    if (isMissingPlugins) {
      dlgState.readinessExpanded = false;
    }
  }
  if (step.targetTab && state.cleanTab !== step.targetTab) {
    const doSwitch = shellBridge.switchCleanTab || appActions.switchCleanTab;
    doSwitch?.(step.targetTab, { skipScrollReset: true, fromOnboarding: true });
  } else {
    const doRender = shellBridge.renderCleanShell || appActions.renderCleanShell;
    doRender?.();
  }
  syncFirstRunOnboardingBar();
  if (step.id === 'step_dialogue' && typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      const composer = document.querySelector('[data-testid="clean-acp-composer-input"]');
      const rect = composer?.getBoundingClientRect?.();
      if (rect && rect.bottom > (window.innerHeight || 900) - 16) {
        composer.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
  }
  if (state.writable && state.navState?.consumerLockMode !== 'locked_consumer') {
    await appActions.flushUiStateSave().catch(() => {});
  }
}

async function dismissFirstRunOnboarding() {
  const onb = getEffectiveOnboardingState();
  onb.dismissed = true;
  writeLocalOnboardingMirror(onb);
  clearOnboardingHighlights();
  syncFirstRunOnboardingBar();
  if (state.writable && state.navState?.consumerLockMode !== 'locked_consumer') {
    await appActions.flushUiStateSave().catch(() => {});
  }
}

async function completeFirstRunOnboarding() {
  const onb = getEffectiveOnboardingState();
  onb.completed = true;
  onb.dismissed = false;
  writeLocalOnboardingMirror(onb);
  clearOnboardingHighlights();
  syncFirstRunOnboardingBar();
  if (state.writable && state.navState?.consumerLockMode !== 'locked_consumer') {
    await appActions.flushUiStateSave().catch(() => {});
  }
  showStudioToast(t('shell.completed_six_step_onboarding_manual'), { tone: 'emerald' });
}

export async function startReplayOnboarding() {
  if (isCleanReadOnlyConsumer() || state.writable === false) return;
  writeLocalOnboardingMirror(null);
  state.onboardingAutoCollapsed = false;
  state.onboardingExplicitlyReplayed = true;
  const onb = getEffectiveOnboardingState();
  onb.completed = false;
  onb.dismissed = false;
  onb.currentStepId = FIRST_RUN_ONBOARDING_STEPS[0].id;
  ensureCleanShellState(state).dialogue.readinessExpanded = false;
  if (state.cleanTab === 'guide') {
    const doSwitch = shellBridge.switchCleanTab || appActions.switchCleanTab;
    doSwitch?.('dialogue', { skipScrollReset: true, fromOnboarding: true });
  } else {
    const doRender = shellBridge.renderCleanShell || appActions.renderCleanShell;
    doRender?.();
  }
  syncFirstRunOnboardingBar();
  if (state.writable && state.navState?.consumerLockMode !== 'locked_consumer') {
    await appActions.flushUiStateSave().catch(() => {});
  }
}

function resolveOnboardingStepForTab(curTab, fallbackStep) {
  if (!curTab || curTab === 'dialogue') return fallbackStep;
  const tabMap = {
    requirements: 'step_design',
    graph: 'step_design',
    orchestration: 'step_build',
    tests: 'step_verify',
    release: 'step_release',
  };
  const wantedId = tabMap[curTab];
  if (!wantedId) return fallbackStep;
  return FIRST_RUN_ONBOARDING_STEPS.find(s => s.id === wantedId)
    || FIRST_RUN_ONBOARDING_STEPS.find(s => s.targetTab === curTab)
    || fallbackStep;
}

export function syncFirstRunOnboardingBar() {
  if (typeof document === 'undefined') return;
  const bar = document.getElementById('firstRunOnboardingBar');
  const reopenPill = document.getElementById('onboardingReopenPill');
  if (!bar) return;
  const baseEligible = shouldShowFirstRunOnboarding();
  const isDialogueToolOpen = Boolean(
    state.cleanTab === 'dialogue'
    && ensureCleanShellState(state).dialogue?.activeToolDrawer,
  );
  const visible = baseEligible && !state.onboardingAutoCollapsed && !isDialogueToolOpen;
  if (reopenPill) {
    const showReopen = Boolean(
      isCleanShellActive()
      && !isCleanReadOnlyConsumer()
      && state.writable !== false
      && ((baseEligible && (state.onboardingAutoCollapsed || isDialogueToolOpen)) || (isMatureTakeoverRepo() && !visible)),
    );
    reopenPill.hidden = !showReopen;
    if (!reopenPill.dataset.bound) {
      reopenPill.dataset.bound = '1';
      reopenPill.addEventListener('click', () => {
        if (state.cleanTab === 'guide') {
          const fallbackTab = (state.lastNonGuideCleanTab && state.lastNonGuideCleanTab !== 'guide')
            ? state.lastNonGuideCleanTab
            : 'dialogue';
          const doSwitch = shellBridge.switchCleanTab || appActions.switchCleanTab;
          doSwitch?.(fallbackTab);
        }
        state.onboardingAutoCollapsed = false;
        state.onboardingExplicitlyReplayed = true;
        const onb = getEffectiveOnboardingState();
        onb.completed = false;
        onb.dismissed = false;
        const aligned = resolveOnboardingStepForTab(state.cleanTab, getCurrentOnboardingStep());
        if (aligned?.id) onb.currentStepId = aligned.id;
        syncFirstRunOnboardingBar();
      });
    }
  }
  bar.hidden = !visible;
  bar.classList.toggle('hidden', !visible);
  if (!visible) {
    clearOnboardingHighlights();
    delete bar.dataset.renderKey;
    bar.replaceChildren();
    return;
  }

  const rawStep = getCurrentOnboardingStep();
  const step = resolveOnboardingStepForTab(state.cleanTab, rawStep);
  const stepIdx = FIRST_RUN_ONBOARDING_STEPS.findIndex(s => s.id === step.id);
  const isLast = stepIdx >= FIRST_RUN_ONBOARDING_STEPS.length - 1;
  const pre = (state.env || state.envState)?.preEntryReadiness || null;
  const isZeroCliMissing = Boolean(pre && pre.hasAvailableCli === false);
  const hasOptionalExtMissing = Boolean(
    pre
    && !isZeroCliMissing
    && (pre.pluginClosure?.status === 'missing_required' || pre.pluginClosure?.status === 'missing_recommended'),
  );
  const isConfiguredRepo = Boolean(state.snap && state.snap.configStatus !== 'unconfigured');
  const isReqEmptyNow = Boolean(
    step.id === 'step_design'
    && document.querySelector('[data-testid="req-empty-extract-btn"]'),
  );
  let tipText = step.actionTip;
  if (step.id === 'step_env_and_skeleton' && isZeroCliMissing && step.missingEnvActionTip) {
    tipText = step.missingEnvActionTip;
  } else if (step.id === 'step_env_and_skeleton' && hasOptionalExtMissing && step.optionalExtActionTip) {
    tipText = step.optionalExtActionTip;
  } else if (step.id === 'step_dialogue' && isConfiguredRepo && step.configuredActionTip) {
    tipText = step.configuredActionTip;
  } else if (step.id === 'step_design' && isReqEmptyNow && step.emptyStateActionTip) {
    tipText = step.emptyStateActionTip;
  }

  const renderKey = `${step.id}|${step.stepNum}|${tipText}|${stepIdx}`;
  if (bar.dataset.renderKey === renderKey && bar.childNodes.length > 0) {
    applyOnboardingHighlightsForStep(step);
    return;
  }

  bar.dataset.stepId = step.id;
  bar.dataset.stepNum = String(step.stepNum);
  bar.dataset.renderKey = renderKey;
  bar.replaceChildren();

  const textCol = el('div', null, 'st-onboarding-copy');
  const headLine = el('div', null, 'st-onboarding-head');
  headLine.append(
    el('span', t('shell.onboarding_step_stepnum_step_totalsteps', { step_num: step.stepNum, total_steps: step.totalSteps }), 'st-badge st-badge-indigo'),
    el('strong', step.title, 'st-onboarding-title'),
  );
  const layoutLine = el('div', step.layoutSummary, 'st-onboarding-desc');
  const tipLine = el('div', tipText, 'st-onboarding-tip');
  textCol.append(headLine, layoutLine, tipLine);

  const actions = el('div', null, 'st-onboarding-actions');
  if (stepIdx > 0) {
    const prevBtn = el('button', t('shell.prev'), 'st-btn st-btn-xs');
    prevBtn.type = 'button';
    prevBtn.setAttribute('data-testid', 'onboarding-prev-btn');
    prevBtn.addEventListener('click', () => { void activateOnboardingStep(stepIdx - 1); });
    actions.append(prevBtn);
  }
  const nextBtn = el('button', isLast ? t('shell.complete_guide_start') : t('shell.next'), 'st-btn st-btn-xs st-btn-onboarding-next');
  nextBtn.type = 'button';
  nextBtn.setAttribute('data-testid', isLast ? 'onboarding-finish-btn' : 'onboarding-next-btn');
  nextBtn.addEventListener('click', () => {
    if (isLast) void completeFirstRunOnboarding();
    else void activateOnboardingStep(stepIdx + 1);
  });
  const skipBtn = el('button', t('shell.skipped_guide'), 'st-btn st-btn-xs st-btn-onboarding-skip');
  skipBtn.type = 'button';
  skipBtn.setAttribute('data-testid', 'onboarding-skip-btn');
  skipBtn.addEventListener('click', () => { void dismissFirstRunOnboarding(); });

  actions.append(nextBtn, skipBtn);
  bar.append(textCol, actions);
  applyOnboardingHighlightsForStep(step);
}

function computeAutoSidebarCollapsed() {
  const pref = getSidebarPref();
  if (pref === 'expanded') return false;
  if (pref === 'collapsed') return true;
  const vw = typeof window !== 'undefined' && Number(window.innerWidth) > 0 ? Number(window.innerWidth) : 1440;
  if (vw <= 1023) {
    return state._narrowSidebarManualOpen !== true;
  }
  if (state.persistedSidebarExplicit === true) return true;
  if (!isCleanShellActive()) return Boolean(state.navState?.sidebarCollapsed);
  if (vw >= 1680) return false;
  if (!Array.isArray(state.repos) || state.repos.length === 0 || !state.repoId) return false;
  if (state.snap?.configStatus === 'unconfigured') return false;
  return true;
}

export function syncAutoSidebarState({ showFirstCollapseToast = false } = {}) {
  if (!state.navState) return;
  const prevCollapsed = Boolean(state.navState.sidebarCollapsed);
  const nextCollapsed = computeAutoSidebarCollapsed();
  state.navState.sidebarCollapsed = nextCollapsed;
  const onboardingDoneOrDismissed = Boolean(state.navState?.onboarding?.completed || state.navState?.onboarding?.dismissed);
  if (showFirstCollapseToast && !prevCollapsed && nextCollapsed && getSidebarPref() === 'auto' && onboardingDoneOrDismissed && !shouldShowFirstRunOnboarding()) {
    let alreadyShown = false;
    try {
      alreadyShown = Boolean(typeof localStorage !== 'undefined' && localStorage.getItem('studio.sidebar.autoToastShown') === '1');
      if (!alreadyShown && typeof localStorage !== 'undefined') {
        localStorage.setItem('studio.sidebar.autoToastShown', '1');
      }
    } catch {}
    if (!alreadyShown) {
      showStudioToast(t('shell.project_column_expand'), { tone: 'zinc', durationMs: 2800, dismissible: true });
    }
  }
}
