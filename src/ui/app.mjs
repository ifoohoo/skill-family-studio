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

import { computeAdaptiveGraphLayout, pickDefaultArtifactNode } from '../graph-layout.mjs';
import {
  computeDisambiguatedLabels,
  extractPathDisambiguator,
  formatEntityHoverTooltip,
  formatHumanStatus,
  humanizeDocumentBaseTitle,
  humanizeReleaseLabel,
  summarizeStructuredJsonForHumans,
} from '../human-semantic-summary.mjs';
import {
  ensureCleanShellState,
  hydrateSessionTurnsFromPayload,
  mountCleanDialogueModule,
  mountCleanGraphModule,
  mountCleanOrchestrationModule,
  mountCleanReleaseModule,
  mountCleanRequirementsModule,
  mountCleanTestsModule,
  resolveActiveTestStatusQuery,
} from './clean-shell-modules-ui.mjs';
import { buildReviewStatusFlowSvg, buildTriLayerLockSvg } from './diagram-svg.mjs';
import { mountDailyRunPanel, openDailySkillpackExportModal } from './daily-run-ui.mjs';
import { preserveScrollAndFocus } from './dom-preserve.mjs';
import { mountFleetMonitor, renderSafeMarkdownToDom } from './fleet-ui.mjs';
import {
  createInitialFocusState,
  formatEnvPillLabel,
  mountEnvironmentPopover,
  mountFocusStepper,
  mountFocusWizardView,
} from './focus-wizard-ui.mjs';
import { mountExecutionDrawer, mountGuidedWorkbenchPanel } from './guided-workbench-ui.mjs';
import { mountLifecyclePanel } from './lifecycle-ui.mjs';
import {
  buildBackendExtraTasks,
  buildBackendSessionsSeed,
  computeTaskFleetBlockers,
  createDefaultTaskFleetState,
  mountOverviewPanel,
} from './overview-ui.mjs';
import {
  StreamingBlockRenderer,
  mountSanitizedMarkdown,
  preloadRichTextEngine,
  renderPreservingScroll,
} from './rich-content-sanitized-mount.mjs';
import { mountSampleTrialPanel, mountStbReconciliationPanel } from './stb-ui.mjs';
import { openTemplateWizardModal } from './template-wizard-ui.mjs';
import { closeGlobalTooltip, GLOSSARY, infoTrigger, initTooltipManager, isTooltipOpen, renderEntityBrief, thWithInfo } from './tooltips.mjs';
import {
  FIRST_RUN_ONBOARDING_STEPS,
  applyVocabularyGuard,
  callV1ApiWithFallback,
  computeForwardImpactClosure,
  computeTrueWindowStats,
  createDebouncedUiStateSaver,
  createDefaultNavigationState,
  createDefaultSliceState,
  createIdCodeNode,
  createResilientEventSource,
  createStatusBadgeNode,
  createStatusDotNode,
  createStudioTabSync,
  discardAssetIterationDraft,
  discardSliceDraft,
  editSliceInWizard,
  getArtifactKindLabel,
  getModuleSwitcherLayout,
  isPlainLanguageMode,
  normalizeAgentHost,
  normalizeLegacyDevTab,
  normalizeOnboardingState,
  normalizeSliceId,
  promoteAssetDraftRelease,
  resolveInitialDensityState,
  resolveInitialScreenMode,
  resolveInitialTriView,
  startAssetIterationDraft,
  stripUiEmoji,
  switchSliceKindLossless,
  switchTriView,
} from './tri-shell-state.mjs';

const STATUS_META = {
  pending: { label: '待审阅', badge: 'st-badge st-badge-zinc', dot: '●', tone: 'zinc', color: 'var(--st-zinc-fg)' },
  reviewing: { label: '审阅中', badge: 'st-badge st-badge-indigo', dot: '●', tone: 'indigo', color: 'var(--st-indigo-fg)' },
  changes_requested: { label: '需修改', badge: 'st-badge st-badge-amber', dot: '●', tone: 'amber', color: 'var(--st-amber-fg)' },
  approved: { label: '已通过', badge: 'st-badge st-badge-emerald', dot: '●', tone: 'emerald', color: 'var(--st-emerald-fg)' },
  deferred: { label: '暂缓', badge: 'st-badge st-badge-purple', dot: '●', tone: 'purple', color: 'var(--st-purple-fg)' },
};

const state = {
  tab: 'graph',
  repoId: null,
  repos: [],
  decisions: {},
  annotations: [],
  guide: null,
  snap: null,
  alignment: null,
  runtime: null,
  fleet: null,
  stb: null,
  trials: null,
  rtSelectedStbId: null,
  rtTrialPresetId: null,
  rtTrialSubjectId: '',
  rtTrialPrompt: null,
  rtTrialHitlChecked: false,
  rtSelectedTrialId: null,
  wizardCatalog: null,
  selectedUid: null,
  reviewMode: 'reader', // 'alignment' | 'reader'
  alignFilter: 'all',
  alignQuery: '',
  reviewStatusFilter: 'all',
  reviewQuery: '',
  reviewManualToggles: new Map(),
  docViewMode: 'summary', // 'summary' | 'raw'
  graphMode: 'dag',
  archifyIdx: 0,
  archifyZoom: 1,
  focusSubgraph: false,
  zoom: 1,
  panX: 0,
  panY: 0,
  fullscreenGraph: false,
  selectedAnchor: null,
  archifySelectedNode: null,
  expandedAllocKeys: new Set(),
  docCache: new Map(),
  repoCountsCache: new Map(),
  drafts: new Map(),
  writable: true,
  rtScope: 'repo', // 'repo' | 'workspace'
  rtSelectedTargetId: '__all__',
  rtView: 'tasks', // 'tasks' | 'fleet' | 'diag'
  rtSelectedPlanId: null,
  rtPlanFilter: 'all', // 'all' | 'in_progress' | 'completed'
  rtPlanQuery: '',
  rtTaskFilter: 'all', // 'all' | 'incomplete' | 'focus'
  rtTaskQuery: '',
  rtCollapsedTreeIds: new Set(),
  rtFleetFamilyId: null,
  rtFleetHostFilter: 'all',
  rtFleetPickerQuery: '',
  rtFleetSelectedAgent: null,
  rtFleetSelectedEventId: null,
  rtFleetEventKind: 'all',
  rtFleetTaskPhase: 'all',
  rtFleetAgentQuery: '',
  rtFleetEventQuery: '',
  rtFleetRichMode: true,
  rtSseStatus: 'connected',
  rtReturnRepo: null,
  lifecycleSummary: null,
  lifecycleData: null,
  lcSubView: 'matrix',
  lcStateMode: 'ideal',
  lcMethodExpanded: false,
  lcSelectedDetail: null,
  lcLedgerFilter: 'all',
  lcCapPhase: 'all',
  lcCapPlane: 'all',
  lcCapStatus: 'all',
  lcCapVerifyMode: 'all',
  lcCapQuery: '',
  lcRolloutRing: 'all',
  lcRolloutStatus: 'all',
  lcRolloutQuery: '',
  lcRolloutSelected: null,
  wbEntry: 'sop-reverse',
  wbProfilesData: null,
  wbProfileKind: 'hybrid-skill-web',
  wbProfileExtras: [],
  wbProfileComposed: null,
  wbProfileHitl: false,
  wbRemediation: null,
  wbSlicesBoard: null,
  wbSelectedSliceCell: null,
  wbLoadedRepoId: null,
  execDrawerOpen: false,
  execActionId: 'artifact_validate',
  execSliceCode: null,
  execColId: null,
  execStatus: 'idle',
  execHitl: false,
  execLogs: [],
  execIdePrompt: '',
  execDeterministic: null,
  execIndependentReview: null,
  uiMode: 'architect',
  envState: null,
  env: null,
  appStatus: null,
  envPopoverOpen: false,
  csrfToken: null,
  navState: null,
  securityPopoverOpen: false,
  moduleDropdownOpen: false,
  baselineSlicesById: {},
  realOrchestration: null,
  realOrchestrationByRepo: {},
  realRepoLoading: false,
  cleanTab: 'dialogue',
  _activeSubpathByModule: {},
  lastNonGuideCleanTab: 'dialogue',
  lastNonGuideLegacyTab: 'graph',
  shellModeOverride: null,
  currentRelease: null,
  lifecycleProgress: null,
  evalVaultCases: [],
  bootLoaded: false,
  ...createInitialFocusState(),
  v8: null,
};

const isDemoMode = typeof location !== 'undefined'
  && new URLSearchParams(location.search || '').get('demo') === '1';

function isCleanShellActive() {
  if (state.navState?.isEmbed) return false;
  if (typeof location !== 'undefined') {
    const qs = new URLSearchParams(location.search || '');
    if (qs.get('embed') === '1') return false;
  }
  if (state.shellModeOverride === 'clean') return true;
  if (state.shellModeOverride === 'legacy') return false;
  if (isDemoMode) return false;
  return true;
}

function isCleanReadOnlyConsumer() {
  const nav = state.navState;
  if (!nav) {
    if (typeof location !== 'undefined') {
      const qs = new URLSearchParams(location.search || '');
      if (qs.get('role') === 'colleague') return true;
    }
    return false;
  }
  return Boolean(
    nav.consumerLockMode === 'locked_consumer'
    || nav.entryRole === 'colleague'
    || nav.previewRole === 'colleague',
  );
}

if (typeof document !== 'undefined') {
  document.documentElement.dataset.demo = isDemoMode ? '1' : '0';
  const isEmbedQs = typeof location !== 'undefined' && new URLSearchParams(location.search || '').get('embed') === '1';
  if (isEmbedQs) document.documentElement.dataset.embed = '1';
  document.documentElement.dataset.shellMode = isCleanShellActive() ? 'clean' : 'legacy';
  document.documentElement.dataset.consumerView = isCleanReadOnlyConsumer() ? '1' : '0';
}

function resolveCleanTabFromUrl(rawTab, urlMode, fallback = 'dialogue') {
  const m = String(urlMode || '').trim().toLowerCase();
  const t = String(rawTab || '').trim().toLowerCase();
  if (t === 'dialogue' || t === 'workbench' || t === 'wizard' || t === 'guided') return 'dialogue';
  if (t === 'requirements' || t === 'review') return 'requirements';
  if (t === 'graph' || m === 'architect') return 'graph';
  if (t === 'tests') return 'tests';
  if (t === 'orchestration' || t === 'runtime' || t === 'monitor') return 'orchestration';
  if (t === 'release' || t === 'run' || t === 'daily') return 'release';
  if (t === 'lifecycle') return 'lifecycle';
  if (t === 'guide' || t === 'overview') return 'guide';
  return fallback;
}

function getRealPublishedTools() {
  const rel = state.currentRelease?.pointer || state.currentRelease?.currentRelease || state.currentRelease || null;
  if (!rel) return [];
  const curRepoObj = state.repos.find(r => r.id === state.repoId) || null;
  const repoHumanName = curRepoObj?.displayName || curRepoObj?.title || curRepoObj?.name || '已发布工作流工具';
  const resolveToolTitle = (explicitName, sliceKey) => {
    const cleanExp = String(explicitName || '').trim();
    if (cleanExp && cleanExp !== 'primary-slice' && !/^rel-/i.test(cleanExp)) return cleanExp;
    const cleanSlice = String(sliceKey || '').trim();
    if (cleanSlice && cleanSlice !== 'primary-slice' && !/^slice-\d+/i.test(cleanSlice)) return cleanSlice;
    return repoHumanName;
  };
  const out = [];
  if (rel.releaseId) {
    out.push({
      id: rel.releaseId,
      title: resolveToolTitle(rel.displayName || rel.title, rel.sliceId),
      version: humanizeReleaseLabel(rel.releaseId, rel.versionLabel || ''),
      sliceId: rel.sliceId || null,
    });
  }
  const slicesObj = rel.slices || state.currentRelease?.slices || {};
  for (const [sid, meta] of Object.entries(slicesObj)) {
    if (!meta?.verifiedReleaseId) continue;
    if (out.some(x => x.sliceId === sid || x.id === meta.verifiedReleaseId)) continue;
    out.push({
      id: meta.verifiedReleaseId,
      title: resolveToolTitle(meta.displayName || meta.title, sid),
      version: humanizeReleaseLabel(meta.verifiedReleaseId, meta.versionLabel || ''),
      sliceId: sid,
    });
  }
  return out;
}

const MANAGED_LEGACY_PANEL_IDS = ['st-panel-graph', 'st-panel-review', 'st-panel-lifecycle', 'st-panel-runtime', 'st-panel-guide'];

function parkManagedPanelsHome() {
  if (typeof document === 'undefined') return;
  const devHost = document.querySelector('.st-dev-panels-host');
  if (devHost) {
    for (const pid of MANAGED_LEGACY_PANEL_IDS) {
      const p = document.getElementById(pid);
      if (p) {
        p.hidden = true;
        if (p.parentNode !== devHost) devHost.append(p);
      }
    }
  }
  const canvas = document.getElementById('st-main-canvas');
  const daily = document.getElementById('dailyRunPanel');
  const ov = document.getElementById('overviewPanel');
  if (canvas && daily && daily.parentNode !== canvas) {
    daily.hidden = true;
    if (ov && ov.parentNode === canvas) canvas.insertBefore(daily, ov);
    else canvas.append(daily);
  }
}

function adoptManagedPanel(panelId, slotEl) {
  const p = document.getElementById(panelId);
  if (!p || !slotEl) return null;
  p.hidden = false;
  p.classList?.remove?.('hidden');
  slotEl.replaceChildren(p);
  return p;
}

const CLEAN_TAB_LABELS = Object.freeze({
  dialogue: '① 构想与对话',
  requirements: '需求清单',
  graph: '制品图谱',
  orchestration: '③ 开发与任务',
  tests: '④ 测试与盲测',
  release: '⑤ 试用与发布',
  lifecycle: '全生态横展矩阵',
  guide: '手册',
});

function clearOnboardingHighlights() {
  if (typeof document === 'undefined') return;
  for (const node of document.querySelectorAll('.is-onboarding-target')) {
    node.classList.remove('is-onboarding-target');
  }
  for (const node of document.querySelectorAll('.is-onboarding-zone')) {
    node.classList.remove('is-onboarding-zone');
  }
}

function getEffectiveOnboardingState() {
  if (!state.navState) {
    return { completed: false, dismissed: false, currentStepId: null };
  }
  state.navState.onboarding = normalizeOnboardingState(state.navState.onboarding);
  return state.navState.onboarding;
}

function shouldShowFirstRunOnboarding() {
  if (typeof document === 'undefined') return false;
  if (!isCleanShellActive()) return false;
  if (isCleanReadOnlyConsumer()) return false;
  // 等待首屏项目快照与环境探测水合完成，严禁在「同步中…」骨架屏阶段抢先弹出引导条
  const hasReadySnap = Boolean(state.snap);
  const isConfirmedEmptyWorkspace = Boolean(state._reposLoaded && Array.isArray(state.repos) && state.repos.length === 0);
  if (!hasReadySnap && !isConfirmedEmptyWorkspace) return false;
  if (!state.env && !state.envState) return false;
  if (document.querySelector('[data-testid="clean-rail-initial-skeleton"]')) return false;
  const isEmbed = Boolean(
    state.navState?.isEmbed
    || (typeof location !== 'undefined' && new URLSearchParams(location.search || '').get('embed') === '1'),
  );
  if (isEmbed) return false;
  if (state.cleanTab === 'guide') return false;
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
  const hasMissingEnv = Boolean(pre && (pre.hasAvailableCli === false || pre.pluginClosure?.status === 'missing_required'));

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
  const isMissingPlugins = pre?.pluginClosure?.status === 'missing_required';
  if (step.id === 'step_env_and_skeleton') {
    dlgState.readinessUserCollapsed = false;
  } else if (step.id === 'step_dialogue') {
    dlgState.treeCollapsePref = 'open';
    if (isMissingPlugins) {
      dlgState.readinessUserCollapsed = true;
    }
  }
  if (step.targetTab && state.cleanTab !== step.targetTab) {
    switchCleanTab(step.targetTab, { skipScrollReset: true });
  } else {
    renderCleanShell();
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
    await flushUiStateSave().catch(() => {});
  }
}

async function dismissFirstRunOnboarding() {
  const onb = getEffectiveOnboardingState();
  onb.dismissed = true;
  clearOnboardingHighlights();
  syncFirstRunOnboardingBar();
  if (state.writable && state.navState?.consumerLockMode !== 'locked_consumer') {
    await flushUiStateSave().catch(() => {});
  }
}

async function completeFirstRunOnboarding() {
  const onb = getEffectiveOnboardingState();
  onb.completed = true;
  onb.dismissed = false;
  clearOnboardingHighlights();
  syncFirstRunOnboardingBar();
  if (state.writable && state.navState?.consumerLockMode !== 'locked_consumer') {
    await flushUiStateSave().catch(() => {});
  }
  showStudioToast('已完成六站新手引导，随时可在顶部「手册」重新查看', { tone: 'emerald' });
}

async function startReplayOnboarding() {
  if (isCleanReadOnlyConsumer()) return;
  const onb = getEffectiveOnboardingState();
  onb.completed = false;
  onb.dismissed = false;
  onb.currentStepId = FIRST_RUN_ONBOARDING_STEPS[0].id;
  ensureCleanShellState(state).dialogue.readinessUserCollapsed = false;
  if (state.cleanTab === 'guide') {
    switchCleanTab('dialogue', { skipScrollReset: true });
  } else {
    renderCleanShell();
  }
  syncFirstRunOnboardingBar();
  if (state.writable && state.navState?.consumerLockMode !== 'locked_consumer') {
    await flushUiStateSave().catch(() => {});
  }
}

function syncFirstRunOnboardingBar() {
  if (typeof document === 'undefined') return;
  const bar = document.getElementById('firstRunOnboardingBar');
  if (!bar) return;
  const visible = shouldShowFirstRunOnboarding();
  bar.hidden = !visible;
  bar.classList.toggle('hidden', !visible);
  if (!visible) {
    clearOnboardingHighlights();
    bar.replaceChildren();
    return;
  }

  const step = getCurrentOnboardingStep();
  const stepIdx = FIRST_RUN_ONBOARDING_STEPS.findIndex(s => s.id === step.id);
  const isLast = stepIdx >= FIRST_RUN_ONBOARDING_STEPS.length - 1;
  const pre = (state.env || state.envState)?.preEntryReadiness || null;
  const hasMissingEnv = Boolean(pre && (pre.hasAvailableCli === false || pre.pluginClosure?.status === 'missing_required'));
  const isConfiguredRepo = Boolean(state.snap && state.snap.configStatus !== 'unconfigured');
  const isReqEmptyNow = Boolean(
    step.id === 'step_design'
    && document.querySelector('[data-testid="req-empty-extract-btn"]'),
  );
  let tipText = step.actionTip;
  if (step.id === 'step_env_and_skeleton' && hasMissingEnv && step.missingEnvActionTip) {
    tipText = step.missingEnvActionTip;
  } else if (step.id === 'step_dialogue' && isConfiguredRepo && step.configuredActionTip) {
    tipText = step.configuredActionTip;
  } else if (step.id === 'step_design' && isReqEmptyNow && step.emptyStateActionTip) {
    tipText = step.emptyStateActionTip;
  }

  bar.dataset.stepId = step.id;
  bar.dataset.stepNum = String(step.stepNum);
  bar.replaceChildren();

  const textCol = el('div', null, 'st-onboarding-copy');
  const headLine = el('div', null, 'st-onboarding-head');
  headLine.append(
    el('span', `新手引导 ${step.stepNum}/${step.totalSteps}`, 'st-badge st-badge-indigo'),
    el('strong', step.title, 'st-onboarding-title'),
  );
  const layoutLine = el('div', step.layoutSummary, 'st-onboarding-desc');
  const tipLine = el('div', tipText, 'st-onboarding-tip');
  textCol.append(headLine, layoutLine, tipLine);

  const actions = el('div', null, 'st-onboarding-actions');
  if (stepIdx > 0) {
    const prevBtn = el('button', '上一步', 'st-btn st-btn-xs');
    prevBtn.type = 'button';
    prevBtn.setAttribute('data-testid', 'onboarding-prev-btn');
    prevBtn.addEventListener('click', () => { void activateOnboardingStep(stepIdx - 1); });
    actions.append(prevBtn);
  }
  const nextBtn = el('button', isLast ? '完成引导，开始使用' : '下一步', 'st-btn st-btn-xs st-btn-onboarding-next');
  nextBtn.type = 'button';
  nextBtn.setAttribute('data-testid', isLast ? 'onboarding-finish-btn' : 'onboarding-next-btn');
  nextBtn.addEventListener('click', () => {
    if (isLast) void completeFirstRunOnboarding();
    else void activateOnboardingStep(stepIdx + 1);
  });
  const skipBtn = el('button', '跳过引导', 'st-btn st-btn-xs st-btn-onboarding-skip');
  skipBtn.type = 'button';
  skipBtn.setAttribute('data-testid', 'onboarding-skip-btn');
  skipBtn.addEventListener('click', () => { void dismissFirstRunOnboarding(); });

  actions.append(nextBtn, skipBtn);
  bar.append(textCol, actions);
  applyOnboardingHighlightsForStep(step);
}

function syncDevModeReturnBar() {
  if (typeof document === 'undefined') return;
  const bar = document.getElementById('devModeReturnBar');
  if (!bar) return;
  const isEmbed = Boolean(
    state.navState?.isEmbed
    || (typeof location !== 'undefined' && new URLSearchParams(location.search || '').get('embed') === '1'),
  );
  const showDevReturn = !isCleanShellActive() && !isEmbed && !isCleanReadOnlyConsumer();
  bar.hidden = !showDevReturn;
  bar.classList.toggle('hidden', !showDevReturn);
}

function getSidebarPref() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('studio.sidebar.pref') : null;
    if (raw === 'expanded' || raw === 'collapsed' || raw === 'auto') return raw;
  } catch {}
  return 'auto';
}

function setSidebarPref(nextPref) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('studio.sidebar.pref', nextPref);
    }
  } catch {}
}

function computeAutoSidebarCollapsed() {
  const pref = getSidebarPref();
  if (pref === 'expanded') return false;
  if (pref === 'collapsed') return true;
  if (state.persistedSidebarExplicit === true) return true;
  if (!isCleanShellActive()) return Boolean(state.navState?.sidebarCollapsed);
  const vw = typeof window !== 'undefined' && Number(window.innerWidth) > 0 ? Number(window.innerWidth) : 1440;
  if (vw <= 960) return true;
  if (vw >= 1680) return false;
  if (!Array.isArray(state.repos) || state.repos.length === 0 || !state.repoId) return false;
  if (state.snap?.configStatus === 'unconfigured') return false;
  return true;
}

function syncAutoSidebarState({ showFirstCollapseToast = false } = {}) {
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
      showStudioToast('项目列表已收进左侧窄轨，点 ☰ 或按 ⌘\\ 展开', { tone: 'zinc', durationMs: 2800, dismissible: true });
    }
  }
}

function syncModuleTabStageStates(lpOverride = null) {
  if (typeof document === 'undefined') return;
  const tabBar = document.getElementById('studioModuleTabBar');
  if (!tabBar) return;
  const lp = lpOverride || (state.bootLoaded ? getEffectiveLifecycleProgress() : null);
  const stagesById = new Map((lp?.macroStages || []).map(s => [s.id, s]));
  const baseLabels = {
    clarify: '① 构想与对话',
    design: '② 方案设计',
    build: '③ 开发与任务',
    verify: '④ 测试与盲测',
    release: '⑤ 试用与发布',
  };
  tabBar.querySelectorAll('[data-stage-id]').forEach(node => {
    const stageId = node.getAttribute('data-stage-id');
    const st = stagesById.get(stageId) || null;
    const stState = st && (st.status === 'completed' || st.status === 'rework') ? st.status : 'pending';
    node.setAttribute('data-stage-state', stState);
    const glyphEl = node.querySelector('.st-stage-glyph');
    let glyphTxt = railStatusSymbol(stState);
    let stateHuman = stState === 'completed' ? '已完成' : (stState === 'rework' ? '待返工核对' : '待推进');
    if (stState === 'rework') {
      const m = /(\d+)/.exec(String(st?.reason || ''));
      const cnt = m ? Number(m[1]) : 0;
      if (cnt > 1) glyphTxt = `◉ ${cnt}`;
      if (st?.reason) stateHuman = `返工中：${st.reason}`;
    }
    if (glyphEl) glyphEl.textContent = glyphTxt;
    const baseLbl = baseLabels[stageId] || stageId;
    node.setAttribute('aria-label', `${baseLbl}，${stateHuman}`);
    if (stState === 'rework' && st?.reason) {
      node.setAttribute('data-overflow-tooltip', `${baseLbl} | ${st.reason}`);
    } else {
      node.removeAttribute('data-overflow-tooltip');
    }
  });
}

function syncCleanModuleTabs() {
  if (typeof document === 'undefined') return;
  const curTab = state.cleanTab || 'dialogue';
  syncLifecycleTabVisibility();

  document.querySelectorAll('#studioModuleTabBar [data-clean-tab]').forEach(btn => {
    const active = btn.dataset.cleanTab === curTab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  const stage2Kicker = document.querySelector('#studioModuleTabBar .st-stage2-kicker');
  if (stage2Kicker) {
    stage2Kicker.classList.toggle('is-active', curTab === 'requirements' || curTab === 'graph');
  }
  syncModuleTabStageStates();
  const manualBtn = document.getElementById('st-manual-btn');
  if (manualBtn) {
    const isGuide = isCleanShellActive() ? curTab === 'guide' : state.tab === 'guide';
    manualBtn.classList.toggle('is-active', isGuide);
    manualBtn.setAttribute('aria-selected', String(isGuide));
    manualBtn.textContent = isGuide ? '关闭手册' : '手册';
    manualBtn.title = isGuide ? '退出操作手册，返回刚才的工作区' : '按需查阅操作手册与图例说明';
  }
  if (curTab === 'guide' || curTab === 'lifecycle' || !isCleanShellActive()) {
    document.getElementById('studioTabbarCtaSlot')?.replaceChildren();
  }
  syncFirstRunOnboardingBar();
  syncDevModeReturnBar();
}

function switchCleanTab(nextCleanTab, { skipScrollReset = false } = {}) {
  const validTabs = new Set(['dialogue', 'requirements', 'graph', 'tests', 'orchestration', 'release', 'lifecycle', 'guide']);
  const roConsumer = isCleanReadOnlyConsumer();
  const targetTab = roConsumer
    ? (nextCleanTab === 'guide' ? 'guide' : 'release')
    : (validTabs.has(nextCleanTab) ? nextCleanTab : 'dialogue');
  const prevTab = state.cleanTab;
  if (targetTab !== 'guide') {
    state.lastNonGuideCleanTab = targetTab;
  }
  state.cleanTab = targetTab;
  closeRepoPopover();
  closeEnvPopover();
  closeSecurityPopover();
  closeModuleDropdown();
  if (typeof document !== 'undefined') {
    document.getElementById('st-wizard-modal')?.remove();
  }
  if (targetTab !== 'orchestration') stopLockTicker();
  if (targetTab !== 'graph' && graphAbortCtrl) {
    graphAbortCtrl.abort();
    graphAbortCtrl = null;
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
  renderCleanShell();
}

async function hydrateCleanExploreSession(repoId = state.repoId, { replaceTurns = false } = {}) {
  const url = repoId
    ? `/api/studio/explore/session?repo=${encodeURIComponent(repoId)}`
    : '/api/studio/explore/session';
  const sess = await apiJson(url).catch(() => null);
  if (!sess?.ok) return null;
  const dlg = ensureCleanShellState(state).dialogue;
  if (sess.sessionId) dlg.activeSessionId = sess.sessionId;
  dlg.clarifyTreeDraft = sess.clarifyTreeDraft || null;
  const keyRepo = repoId || 'default';
  const hydratedTurns = hydrateSessionTurnsFromPayload(sess);
  if (hydratedTurns.length > 0 && (replaceTurns || !Array.isArray(dlg.turnsByRepo[keyRepo]) || dlg.turnsByRepo[keyRepo].length === 0)) {
    dlg.turnsByRepo[keyRepo] = hydratedTurns;
  }
  return sess;
}

async function selectCleanRepo(repoId, { preferredTab = null, refresh = false } = {}) {
  if (!repoId) return;
  const roConsumer = isCleanReadOnlyConsumer();
  const isChangedRepo = state.repoId !== repoId;
  state.realRepoLoading = true;
  if (isChangedRepo) {
    state.lifecycleData = null;
    ensureCleanShellState(state).tests.needsStatusRefresh = true;
  }
  if (state.navState) {
    state.navState.activeScenario = 'real_project';
    state.navState.activeScreen = 'overview';
  }
  const v8 = ensureV8State();
  v8.selectedRealRepoId = repoId;
  state.realOrchestration = state.realOrchestrationByRepo?.[repoId] || null;
  if (roConsumer) {
    state.cleanTab = 'release';
  } else if (preferredTab) {
    state.cleanTab = preferredTab;
  }
  syncRepoLifecycleOwnership(repoId);
  if (isChangedRepo && typeof document !== 'undefined') {
    const mc = document.getElementById('st-main-canvas');
    if (mc) mc.scrollTop = 0;
  }
  renderCleanShell();

  try {
    await Promise.all([
      selectRepo(repoId, { skipRender: true, refresh }),
      fetchRealOrchestration(repoId, { force: true }).catch(() => null),
      hydrateCleanExploreSession(repoId, { replaceTurns: false }).catch(() => null),
    ]);
  } finally {
    state.realRepoLoading = false;
  }
  if (state.repoId !== repoId) return;
  if (roConsumer) {
    state.cleanTab = 'release';
    state.tab = 'guide';
  } else if (preferredTab) {
    state.cleanTab = preferredTab;
  } else if (state.snap?.configStatus === 'unconfigured') {
    state.cleanTab = 'dialogue';
    state.tab = 'workbench';
  }
  updateTopbarSummary();
  renderTopContextBars();
  syncAutoSidebarState({ showFirstCollapseToast: state.snap?.configStatus !== 'unconfigured' });
  renderV8Sidebar();
  syncRepoLifecycleOwnership(repoId);
  syncCleanModuleTabs();
  if (typeof location !== 'undefined' && state.cleanTab) {
    const u = new URL(location.href);
    u.searchParams.set('tab', state.cleanTab);
    u.searchParams.set('repo', state.repoId);
    history.replaceState(null, '', u);
  }
  renderCleanShell();
}

const MACRO_STAGE_TO_CLEAN_TAB = Object.freeze({
  clarify: 'dialogue',
  design: 'requirements',
  build: 'orchestration',
  verify: 'tests',
  release: 'release',
});

const MACRO_STAGE_SHORT_LABELS = Object.freeze({
  clarify: '构想与对话',
  design: '方案设计',
  build: '开发与任务',
  verify: '测试与盲测',
  release: '试用与发布',
});

const CLARIFY_DIM_FALLBACK = Object.freeze([
  { id: 'D1', label: '1. 是什么 / 做什么' },
  { id: 'D2', label: '2. 边界与依赖（不做什么）' },
  { id: 'D3', label: '3. 验收标准与依据' },
  { id: 'D4', label: '4. 做法与错例验收' },
]);

const GUIDE_CHAPTER_META = Object.freeze([
  { id: 'guide_visual', label: '图解操作步骤快览', targetId: 'st-guide-manual-visual-host' },
  { id: 'guide_why', label: '解决的核心问题', targetId: 'st-guide-sec-why' },
  { id: 'guide_start', label: '零门槛开启方式', targetId: 'st-guide-sec-start' },
  { id: 'guide_roles', label: '按角色选择路线', targetId: 'st-guide-sec-roles' },
  { id: 'guide_anatomy', label: '逐页界面全拆解', targetId: 'st-guide-sec-anatomy' },
  { id: 'guide_diagrams', label: '流转图与防呆速查', targetId: 'st-guide-sec-diagrams' },
  { id: 'guide_faq', label: '高频疑问解答', targetId: 'st-guide-sec-faq' },
]);

function ensureGuideRailState() {
  const cs = ensureCleanShellState(state);
  if (!cs.guide || typeof cs.guide !== 'object') {
    cs.guide = { visitedIds: {}, activeChapterId: null };
  }
  if (!cs.guide.visitedIds || typeof cs.guide.visitedIds !== 'object') {
    cs.guide.visitedIds = {};
  }
  return cs.guide;
}

function railStatusSymbol(status) {
  if (status === 'completed') return '✓';
  if (status === 'rework') return '◉';
  return '○';
}

function buildFallbackSubpathTrees() {
  const dlg = ensureCleanShellState(state).dialogue;
  const draft = dlg.clarifyTreeDraft || null;
  const envData = state.env || state.envState || null;
  const envPre = envData?.preEntryReadiness || null;
  const hasAvailHost = envPre
    ? Boolean(envPre.hasAvailableCli)
    : Boolean(Array.isArray(envData?.availableHosts) && envData.availableHosts.some(h => h && h.available));
  const envStatus = hasAvailHost ? 'completed' : 'pending';
  const envReadinessLabel = hasAvailHost ? '执行引擎与凭据连通' : '执行引擎待安装连通';
  const dimNodes = CLARIFY_DIM_FALLBACK.map(meta => {
    const raw = draft?.dimensions?.[meta.id] || null;
    const status = raw?.status || 'pending';
    const children = Array.isArray(draft?.subQuestions)
      ? draft.subQuestions
          .filter(sq => sq.parentDimId === meta.id)
          .map(sq => ({
            id: sq.id,
            label: sq.question || sq.title || sq.id,
            status: sq.status || 'pending',
            symbol: railStatusSymbol(sq.status),
            reason: sq.reworkReason || null,
          }))
      : [];
    return {
      id: meta.id,
      label: raw?.label || meta.label,
      status,
      symbol: railStatusSymbol(status),
      confirmed: status === 'completed',
      conclusion: raw?.conclusion || '',
      reason: raw?.reworkReason || null,
      children,
    };
  });
  const unconfirmedDims = dimNodes.filter(d => d.status !== 'completed').length;
  const openSubs = dimNodes.reduce((acc, d) => acc + (d.children || []).filter(c => c.status !== 'completed').length, 0);
  const snapNodes = Array.isArray(state.snap?.nodes) ? state.snap.nodes : [];
  const reqCount = snapNodes.filter(n => n.type === 'requirement').length;
  const storyCount = snapNodes.filter(n => n.type === 'user_story' || n.type === 'feature').length;
  const specCount = snapNodes.filter(n => n.type === 'spec' || n.type === 'scenario').length;
  const cachedReqItems = ensureCleanShellState(state).requirements?.dataByRepo?.[state.repoId || 'default']?.items || [];
  const allocatedCount = cachedReqItems.filter(it =>
    (Array.isArray(it.allocations) && it.allocations.length > 0)
    || (Array.isArray(it.inRepoTargets) && it.inRepoTargets.length > 0)
    || (Array.isArray(it.allocatedTargets) && it.allocatedTargets.length > 0)
    || it.disposition === 'allocated',
  ).length;
  const reqSplitDone = reqCount > 0 && (storyCount > 0 || specCount > 0 || allocatedCount > 0);
  const hasGraphConfig = Boolean(state.snap && state.snap.configStatus !== 'unconfigured');
  const hasGraph = hasGraphConfig && snapNodes.length > 0;
  const vLock = state.snap?.versionLock || null;
  const lockDrifted = Boolean(vLock && (Number(vLock.issueCount || 0) > 0 || vLock.status === 'stale'));
  const curRepoObj = state.repos.find(r => r.id === state.repoId) || null;
  const rp = curRepoObj ? countRepoProgress(curRepoObj) : { approved: 0, reviewing: 0, changes: 0, deferred: 0, decided: 0, total: reqCount };
  const reviewedCount = (rp.decided || 0) + (rp.reviewing || 0);
  const zeroReviewed = rp.total > 0 && reviewedCount === 0;
  const ts = ensureCleanShellState(state).tests.statusByRepo?.[state.repoId || 'default'] || null;
  const hasLocalPass = Boolean(ts?.hasValidPassReceipt);
  const dirty = Boolean(ts?.dirtySinceLastPass && hasLocalPass);
  const needsLocalReverify = Boolean(ts && !hasLocalPass && ts.dirtySinceLastPass);
  const tsSummary = state.snap?.testSuite?.summary || null;
  const tsOverall = String(tsSummary?.overallStatus || '');
  const sftHasPassingReceipt = Boolean(
    tsSummary
    && Number(tsSummary.passedCount) > 0
    && Number(tsSummary.failedCount || 0) === 0
    && ['passed', 'all_required_passed', 'passed_with_explicit_skips'].includes(tsOverall),
  );
  const blindLastRun = dlg.blindEval?.lastRunByRepo?.[state.repoId || 'default'] || null;
  const evalCases = Array.isArray(state.evalVaultCases) ? state.evalVaultCases : [];
  const blindAllCalibrated = evalCases.length > 0 && evalCases.every(c => c.humanExpectedVerdict === 'allow' || c.humanExpectedVerdict === 'block');
  const blindRunPassed = Boolean(blindLastRun?.passed);
  const slicesList = Array.isArray(state.wbSlicesBoard?.slices) ? state.wbSlicesBoard.slices : null;
  const hasSlicesSyncNeeded = Boolean(slicesList && slicesList.some(s => (
    s?.overallState === 'needs_sync'
    || Object.values(s?.cells || {}).some(c => c?.state === 'needs_sync')
  )));
  const hasSlicesIncomplete = Boolean(slicesList && slicesList.length > 0 && slicesList.some(s => s?.overallState !== 'verified'));
  const reqSliceStatus = (hasSlicesSyncNeeded || lockDrifted)
    ? 'rework'
    : (slicesList && slicesList.length > 0
      ? (hasSlicesIncomplete ? 'pending' : 'completed')
      : (reqSplitDone ? 'completed' : 'pending'));
  const ptr = state.currentRelease?.pointer || state.currentRelease?.currentRelease || state.currentRelease || null;
  const hasLive = Boolean(
    ptr?.releaseId
    || ptr?.verifiedReleaseId
    || Object.values(ptr?.slices || {}).some(s => Boolean(s?.verifiedReleaseId)),
  );
  const guideState = ensureGuideRailState();
  const reqReviewStatus = zeroReviewed
    ? 'pending'
    : (rp.changes > 0 ? 'rework' : (rp.total > 0 && rp.approved >= rp.total ? 'completed' : 'pending'));
  const graphLockStatus = vLock?.present
    ? ((lockDrifted || dirty) ? 'rework' : 'completed')
    : (lockDrifted ? 'rework' : 'pending');
  const testsRunStatus = dirty
    ? 'rework'
    : (hasLocalPass ? 'completed' : 'pending');
  const testsRunLabel = dirty
    ? '代码变更后待重跑实测'
    : (hasLocalPass
      ? '冒烟与全套测试通过'
      : (sftHasPassingReceipt ? '本机复验解锁（旧收据通过）' : '冒烟与全套测试通过'));
  const testsDirtyZeroLabel = dirty
    ? '改动后重跑验证待清零'
    : (hasLocalPass
      ? '改动后重跑验证清零'
      : (needsLocalReverify || sftHasPassingReceipt ? '待首次本机实测核验' : '改动后重跑验证清零'));
  const blindCalStatus = blindAllCalibrated ? 'completed' : 'pending';
  const blindSandboxStatus = blindRunPassed ? 'completed' : 'pending';
  return {
    dialogue: {
      moduleId: 'dialogue',
      title: '本页核对：构想与边界',
      remainingQuestionsCount: draft?.remainingQuestionsCount ?? (unconfirmedDims + openSubs),
      nodes: [
        { id: 'env_readiness', label: envReadinessLabel, status: envStatus, symbol: railStatusSymbol(envStatus) },
        ...dimNodes,
      ],
    },
    requirements: {
      moduleId: 'requirements',
      title: '本页核对：需求与审阅',
      nodes: [
        { id: 'req_intake_dedup', label: `需求查重无冲突 (${reqCount} 条)`, status: reqCount > 0 ? 'completed' : 'pending', symbol: railStatusSymbol(reqCount > 0 ? 'completed' : 'pending') },
        {
          id: 'req_slice_split',
          label: slicesList && slicesList.length > 0
            ? `子切片已同步 ${slicesList.filter(s => s?.overallState === 'verified').length}/${slicesList.length}`
            : '子切片拆分与同步就绪',
          status: reqSliceStatus,
          symbol: railStatusSymbol(reqSliceStatus),
        },
        { id: 'req_review_mark', label: `逐篇审阅通过 ${rp.approved}/${rp.total}`, status: reqReviewStatus, symbol: railStatusSymbol(reqReviewStatus) },
      ],
    },
    graph: {
      moduleId: 'graph',
      title: '本页核对：图谱与对齐',
      nodes: [
        { id: 'graph_topology', label: `依赖拓扑连通 (${snapNodes.length} 项)`, status: hasGraph ? 'completed' : 'pending', symbol: railStatusSymbol(hasGraph ? 'completed' : 'pending') },
        { id: 'graph_archify', label: '业务架构视图已核对', status: hasGraph ? 'completed' : 'pending', symbol: railStatusSymbol(hasGraph ? 'completed' : 'pending') },
        { id: 'graph_version_lock', label: lockDrifted ? `版本锁待刷新 (${Number(vLock?.issueCount || 1)})` : '跨仓版本锁已对齐', status: graphLockStatus, symbol: railStatusSymbol(graphLockStatus), reason: lockDrifted ? '版本锁漂移，待刷新' : null },
      ],
    },
    tests: {
      moduleId: 'tests',
      title: '本页核对：测试与盲测',
      nodes: [
        { id: 'tests_suite_run', label: testsRunLabel, status: testsRunStatus, symbol: railStatusSymbol(testsRunStatus) },
        {
          id: 'blind_eval_calibrate',
          label: `盲测样本已定标 ${evalCases.filter(c => c.humanExpectedVerdict === 'allow' || c.humanExpectedVerdict === 'block').length}/${evalCases.length}`,
          status: blindCalStatus,
          symbol: railStatusSymbol(blindCalStatus),
        },
        { id: 'tests_blind_sandbox', label: '盲测沙箱全命中无退步', status: blindSandboxStatus, symbol: railStatusSymbol(blindSandboxStatus) },
        { id: 'tests_dirty_zero', label: testsDirtyZeroLabel, status: testsRunStatus, symbol: railStatusSymbol(testsRunStatus) },
      ],
    },
    orchestration: {
      moduleId: 'orchestration',
      title: '本页核对：开发与会话',
      nodes: [
        { id: 'orch_spec_split', label: '变更规格任务已拆解', status: reqCount > 0 ? 'completed' : 'pending', symbol: railStatusSymbol(reqCount > 0 ? 'completed' : 'pending') },
        {
          id: 'orch_session_bind',
          label: '执行会话已归属绑定',
          status: (state.realOrchestration?.sessions || []).some(s => s && (s.boundTaskId || s.taskId || (Array.isArray(s.taskIds) && s.taskIds.length > 0))) ? 'completed' : 'pending',
          symbol: railStatusSymbol((state.realOrchestration?.sessions || []).some(s => s && (s.boundTaskId || s.taskId || (Array.isArray(s.taskIds) && s.taskIds.length > 0))) ? 'completed' : 'pending'),
        },
        { id: 'orch_orphan_recover', label: '游离未完成任务清零', status: 'pending', symbol: '○' },
      ],
    },
    release: {
      moduleId: 'release',
      title: '本页核对：试用与发布',
      nodes: [
        { id: 'release_live_verify', label: '线上正式版稳定可用', status: hasLive ? 'completed' : 'pending', symbol: railStatusSymbol(hasLive ? 'completed' : 'pending') },
        { id: 'release_draft_track', label: '新版隔离草稿预检就绪', status: hasLive ? 'completed' : 'pending', symbol: railStatusSymbol(hasLive ? 'completed' : 'pending') },
        { id: 'release_pack_export', label: '三项发布真值门禁全过', status: hasLive && !dirty ? 'completed' : (dirty ? 'rework' : 'pending'), symbol: railStatusSymbol(hasLive && !dirty ? 'completed' : (dirty ? 'rework' : 'pending')) },
      ],
    },
    lifecycle: {
      moduleId: 'lifecycle',
      title: '本页核对：多仓协同与基线',
      nodes: [
        { id: 'lifecycle_baseline_align', label: '多仓基线依赖对齐', status: state.lifecycleSummary?.available ? 'completed' : 'pending', symbol: railStatusSymbol(state.lifecycleSummary?.available ? 'completed' : 'pending') },
        { id: 'lifecycle_risk_zero', label: '跨仓风险与退回清零', status: dirty ? 'rework' : 'pending', symbol: railStatusSymbol(dirty ? 'rework' : 'pending') },
      ],
    },
    guide: {
      moduleId: 'guide',
      title: '操作手册章节导览',
      nodes: GUIDE_CHAPTER_META.map((ch, idx) => {
        const chSt = guideState.visitedIds[ch.id] ? 'completed' : 'pending';
        return {
          id: ch.id,
          label: ch.label,
          targetId: ch.targetId,
          status: chSt,
          symbol: `${idx + 1}`,
          isGuideNav: true,
        };
      }),
    },
  };
}

function getEffectiveLifecycleProgress() {
  const backendLp = state.snap?.lifecycleProgress || state.lifecycleProgress || null;
  const fallbackTrees = buildFallbackSubpathTrees();
  const ptr = state.currentRelease?.pointer || state.currentRelease?.currentRelease || state.currentRelease || null;
  const hasFallbackLive = Boolean(
    ptr?.releaseId
    || ptr?.verifiedReleaseId
    || Object.values(ptr?.slices || {}).some(s => Boolean(s?.verifiedReleaseId)),
  );
  const snapNodes = Array.isArray(state.snap?.nodes) ? state.snap.nodes : [];
  const isConfiguredRepo = Boolean(state.snap && state.snap.configStatus !== 'unconfigured');
  const isEmptyGraphNodes = Boolean(isConfiguredRepo && snapNodes.length === 0);
  if (backendLp && Array.isArray(backendLp.macroStages) && backendLp.macroStages.length > 0) {
    const mergedTrees = {
      ...fallbackTrees,
      ...(backendLp.subpathTreesByModule || {}),
      guide: fallbackTrees.guide,
    };
    const fbEnvNode = fallbackTrees.dialogue?.nodes?.find(n => n.id === 'env_readiness');
    if (fbEnvNode && mergedTrees.dialogue?.nodes) {
      mergedTrees.dialogue = {
        ...mergedTrees.dialogue,
        nodes: mergedTrees.dialogue.nodes.map(n => (
          n?.id === 'env_readiness'
            ? { ...n, label: fbEnvNode.label, status: fbEnvNode.status, symbol: fbEnvNode.symbol }
            : n
        )),
      };
    }
    const slicesListLive = Array.isArray(state.wbSlicesBoard?.slices) ? state.wbSlicesBoard.slices : null;
    if (slicesListLive && slicesListLive.length > 0 && mergedTrees.requirements?.nodes) {
      const fbSliceNode = fallbackTrees.requirements.nodes.find(n => n.id === 'req_slice_split');
      if (fbSliceNode) {
        mergedTrees.requirements = {
          ...mergedTrees.requirements,
          nodes: mergedTrees.requirements.nodes.map(n => (
            n?.id === 'req_slice_split'
              ? { ...n, status: fbSliceNode.status, symbol: fbSliceNode.symbol }
              : n
          )),
        };
      }
    }
    if (mergedTrees.tests?.nodes && fallbackTrees.tests?.nodes) {
      const fbTestsById = new Map(fallbackTrees.tests.nodes.map(n => [n.id, n]));
      mergedTrees.tests = {
        ...mergedTrees.tests,
        nodes: mergedTrees.tests.nodes.map(n => {
          const fb = fbTestsById.get(n?.id);
          if (!fb) return n;
          if (fb.status === 'rework' || (n?.status === 'pending' && fb.status === 'completed')) {
            return { ...n, status: fb.status, symbol: fb.symbol };
          }
          return n;
        }),
      };
    }
    if (state.realOrchestration && mergedTrees.orchestration?.nodes && fallbackTrees.orchestration?.nodes) {
      const fbOrchBind = fallbackTrees.orchestration.nodes.find(n => n.id === 'orch_session_bind');
      if (fbOrchBind) {
        mergedTrees.orchestration = {
          ...mergedTrees.orchestration,
          nodes: mergedTrees.orchestration.nodes.map(n => (
            n?.id === 'orch_session_bind'
              ? { ...n, status: fbOrchBind.status, symbol: fbOrchBind.symbol }
              : n
          )),
        };
      }
    }
    const normalizedMacro = isEmptyGraphNodes
      ? backendLp.macroStages.map(st => {
          if (st?.id === 'design' && st.status === 'completed') {
            return { ...st, status: 'pending', symbol: railStatusSymbol('pending') };
          }
          return st;
        })
      : backendLp.macroStages;
    if (isEmptyGraphNodes && mergedTrees.graph?.nodes) {
      mergedTrees.graph = {
        ...mergedTrees.graph,
        nodes: mergedTrees.graph.nodes.map(n => (
          (n?.id === 'graph_topology' || n?.id === 'graph_archify') && n.status === 'completed'
            ? { ...n, status: 'pending', symbol: railStatusSymbol('pending') }
            : n
        )),
      };
    }
    return {
      ...backendLp,
      macroStages: normalizedMacro,
      liveReleaseBadge: backendLp.liveReleaseBadge || (hasFallbackLive ? { hasLiveRelease: true, label: '线上正式版：稳定运行 ✓', draftIsolated: false } : null),
      subpathTreesByModule: mergedTrees,
    };
  }
  const hasGraph = Boolean(isConfiguredRepo && snapNodes.length > 0);
  const vLock = state.snap?.versionLock || null;
  const lockDrifted = Boolean(vLock && (Number(vLock.issueCount || 0) > 0 || vLock.status === 'stale'));
  const reqCount = (state.snap?.nodes || []).filter(n => n.type === 'requirement').length;
  const curRepoObj = state.repos.find(r => r.id === state.repoId) || null;
  const rp = curRepoObj ? countRepoProgress(curRepoObj) : { approved: 0, reviewing: 0, changes: 0, deferred: 0, decided: 0, total: reqCount };
  const zeroReviewed = rp.total > 0 && (rp.decided + rp.reviewing) === 0;
  const clarifySt = fallbackTrees.dialogue.remainingQuestionsCount === 0 ? 'completed' : 'pending';
  const designSt = lockDrifted
    ? ((vLock?.present || reqCount > 0 || hasGraph) ? 'rework' : 'pending')
    : ((reqCount > 0 || hasGraph) && (!zeroReviewed || hasFallbackLive) ? 'completed' : 'pending');
  let buildSt = lockDrifted
    ? ((vLock?.present || hasGraph) ? 'rework' : 'pending')
    : (hasGraph ? 'completed' : 'pending');
  if (buildSt === 'completed' && designSt === 'pending' && !hasFallbackLive) {
    buildSt = 'pending';
  }
  const releaseSt = hasFallbackLive ? 'completed' : 'pending';
  return {
    liveReleaseBadge: hasFallbackLive ? { hasLiveRelease: true, label: '线上正式版：稳定运行 ✓', draftIsolated: false } : { hasLiveRelease: false },
    activeTrack: 'release',
    macroStages: [
      { id: 'clarify', label: '① 构想与对话', status: clarifySt, symbol: railStatusSymbol(clarifySt) },
      { id: 'design', label: '② 方案设计', status: designSt, symbol: railStatusSymbol(designSt), reason: lockDrifted ? '版本锁漂移，待刷新' : null },
      { id: 'build', label: '③ 开发与任务', status: buildSt, symbol: railStatusSymbol(buildSt), reason: lockDrifted ? '版本锁漂移，待刷新' : null },
      { id: 'verify', label: '④ 测试与盲测', status: 'pending', symbol: '○' },
      { id: 'release', label: '⑤ 试用与发布', status: releaseSt, symbol: railStatusSymbol(releaseSt) },
    ],
    subpathTreesByModule: fallbackTrees,
    reworkReasons: [],
    threeTruthGate: { passed: false },
  };
}

function computeEnvRailWarning() {
  const envData = state.env || state.envState || null;
  if (!envData) return null;
  const pre = envData.preEntryReadiness || null;
  const hosts = Array.isArray(envData.availableHosts) ? envData.availableHosts : [];
  const hasAvail = pre
    ? Boolean(pre.hasAvailableCli)
    : hosts.some(h => h && h.available);
  if (!hasAvail) {
    return '未检测到可用的本机智能体 CLI，请安装并登录 Claude Code、Codex、Kimi Code 或 DSH 后点击重新检测。';
  }
  return null;
}

let railSpotlightTimer = null;
let railSpotlightEls = [];

function spotlightElement(targetEl, { focusTarget = null, openDetails = true, extraTargets = [], noScroll = false } = {}) {
  if (typeof document === 'undefined') return;
  if (railSpotlightTimer) {
    clearTimeout(railSpotlightTimer);
    railSpotlightTimer = null;
  }
  for (const prev of railSpotlightEls) {
    prev?.classList?.remove('is-rail-spotlight');
  }
  railSpotlightEls = [];

  const targets = [targetEl, ...(Array.isArray(extraTargets) ? extraTargets : [])].filter(Boolean);
  if (targets.length === 0) return;

  if (openDetails) {
    for (const t of targets) {
      let p = t;
      while (p) {
        if (p.tagName === 'DETAILS' && !p.open) p.open = true;
        p = p.parentElement;
      }
    }
  }
  if (!noScroll) {
    targets[0].scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  }
  for (const t of targets) {
    t.classList?.remove('is-rail-spotlight');
    void t.offsetWidth;
    t.classList?.add('is-rail-spotlight');
  }
  railSpotlightEls = targets;
  railSpotlightTimer = setTimeout(() => {
    for (const t of railSpotlightEls) {
      t?.classList?.remove('is-rail-spotlight');
    }
    railSpotlightEls = [];
    railSpotlightTimer = null;
  }, 1800);
  if (focusTarget) {
    try {
      focusTarget.focus?.({ preventScroll: true });
    } catch {
      focusTarget.focus?.();
    }
  }
}

function resolveActiveMicroSubpathId(activeClean) {
  if (!state._activeSubpathByModule || typeof state._activeSubpathByModule !== 'object') {
    state._activeSubpathByModule = {};
  }
  if (activeClean === 'requirements') {
    const sub = ensureCleanShellState(state).requirements?.subView || 'ledger';
    if (sub === 'slices') return 'req_slice_split';
    if (sub === 'review') return 'req_review_mark';
    return 'req_intake_dedup';
  }
  if (activeClean === 'graph') {
    if (state._activeSubpathByModule.graph) return state._activeSubpathByModule.graph;
    return state.graphMode === 'archify' ? 'graph_archify' : 'graph_topology';
  }
  if (activeClean === 'orchestration') {
    if (state._activeSubpathByModule.orchestration) return state._activeSubpathByModule.orchestration;
    return ensureCleanShellState(state).orchestration?.subView === 'runtime' ? 'orch_orphan_recover' : 'orch_spec_split';
  }
  return state._activeSubpathByModule[activeClean] || null;
}

function syncMicroSubpathSelectionDom(moduleId, nodeId) {
  if (typeof document === 'undefined') return;
  const microWrap = document.querySelector('[data-testid="clean-micro-subpath-tree"]');
  if (!microWrap) return;
  const expectedTestId = (moduleId === 'dialogue' && /^D[1-4]$/.test(String(nodeId || '')))
    ? `clarify-dim-${nodeId}`
    : `micro-subpath-node-${nodeId}`;
  for (const btn of microWrap.querySelectorAll('.st-clean-rail-node')) {
    const isMatch = btn.getAttribute('data-testid') === expectedTestId;
    btn.classList.toggle('is-active', isMatch);
    const head = btn.querySelector('.st-clean-rail-node-head');
    if (head) {
      const existingPill = head.querySelector('.st-clean-rail-here-pill');
      if (isMatch && moduleId !== 'dialogue') {
        if (!existingPill) head.append(el('span', '当前所在', 'st-clean-rail-here-pill st-sr-only'));
      } else if (existingPill) {
        existingPill.remove();
      }
    }
  }
}

function triggerInitTraceConfigGuide() {
  if (typeof document === 'undefined') return;
  if (state.cleanTab === 'graph') {
    const graphBtn = document.querySelector('[data-testid="clean-graph-oneclick-init-btn"]');
    if (graphBtn) {
      spotlightElement(graphBtn, { focusTarget: graphBtn });
      return;
    }
  }
  const dlg = ensureCleanShellState(state).dialogue;
  dlg.activeToolDrawer = 'profiles';
  switchCleanTab('dialogue');
  requestAnimationFrame(() => {
    const target = document.querySelector('.clean-tool-drawer') || document.querySelector('[data-testid="dialogue-unconfigured-guide-card"]');
    spotlightElement(target);
  });
}

function navigateToSubpathTarget(moduleId, nodeId) {
  if (typeof document === 'undefined') return;
  const mod = moduleId || state.cleanTab || 'dialogue';
  if (!state._activeSubpathByModule || typeof state._activeSubpathByModule !== 'object') {
    state._activeSubpathByModule = {};
  }
  state._activeSubpathByModule[mod] = nodeId;
  if (mod === 'dialogue' && !/^D[1-4]$/.test(String(nodeId || ''))) {
    ensureCleanShellState(state).dialogue.focusedClarifyDimId = null;
  }
  syncMicroSubpathSelectionDom(mod, nodeId);
  if (nodeId === 'init_trace_config') {
    triggerInitTraceConfigGuide();
    return;
  }
  if (mod === 'dialogue') {
    const dlg = ensureCleanShellState(state).dialogue;
    if (nodeId === 'env_readiness') {
      if (!dlg.readinessExpanded) {
        dlg.readinessExpanded = true;
        renderCleanShell();
      }
      requestAnimationFrame(() => {
        const card = document.querySelector('[data-testid="clean-preentry-readiness-card"]');
        const focusTarget = document.querySelector('[data-testid="clean-preferred-host-select"], [data-testid="clean-recheck-agents-btn"]');
        spotlightElement(card, { focusTarget });
      });
      return;
    }
    if (/^[CD][1-4]$/.test(String(nodeId || ''))) {
      const canonicalDimId = String(nodeId).replace(/^D/i, 'C');
      dlg.focusedClarifyDimId = canonicalDimId;
      document.querySelectorAll('[data-clarify-dim].is-focused').forEach(x => x.classList.remove('is-focused'));
      const dimEl = document.querySelector(`[data-clarify-dim="${canonicalDimId}"]`)
        || document.querySelector(`[data-clarify-dim="${nodeId}"]`);
      if (dimEl) dimEl.classList.add('is-focused');
      const healthBarEl = document.querySelector('[data-testid="clean-clarify-health-bar"]');
      const focusTarget = dimEl?.querySelector('button')
        || document.querySelector('[data-testid="clean-dialogue-composer-input"], [data-testid="clean-acp-composer-input"]');
      spotlightElement(dimEl || healthBarEl, { focusTarget });
      return;
    }
  }
  if (mod === 'requirements') {
    const rq = ensureCleanShellState(state).requirements;
    const curRepoKey = state.repoId || 'default';
    const resetMainCanvasScroll = () => {
      const mc = document.querySelector('#st-main-canvas');
      if (mc) mc.scrollTop = 0;
    };
    if (nodeId === 'req_intake_dedup') {
      const cached = rq.dataByRepo?.[curRepoKey] || null;
      const snapReqs = (state.snap?.nodes || []).filter(n => n.type === 'requirement');
      const hasItems = Boolean((cached?.requirements?.length || 0) > 0 || (cached?.items?.length || 0) > 0 || snapReqs.length > 0);
      rq.subView = 'ledger';
      if (!hasItems) rq.createFormOpen = true;
      renderCleanShell();
      resetMainCanvasScroll();
      requestAnimationFrame(() => {
        resetMainCanvasScroll();
        const target = hasItems
          ? document.querySelector('[data-testid="req-ledger-table"]')
          : document.querySelector('[data-testid="req-create-form"], [data-testid="req-ledger-table"]');
        spotlightElement(target);
      });
      return;
    }
    if (nodeId === 'req_slice_split') {
      rq.subView = 'slices';
      renderCleanShell();
      resetMainCanvasScroll();
      requestAnimationFrame(() => {
        resetMainCanvasScroll();
        spotlightElement(document.querySelector('[data-role="slices-board-table"], [data-testid="clean-panel-requirements"]'), { noScroll: true });
      });
      return;
    }
    if (nodeId === 'req_review_mark') {
      rq.subView = 'review';
      renderCleanShell();
      resetMainCanvasScroll();
      requestAnimationFrame(() => {
        resetMainCanvasScroll();
        spotlightElement(document.querySelector('#st-panel-review, .clean-req-review-slot'), { noScroll: true });
      });
      return;
    }
  }
  if (mod === 'graph') {
    if (nodeId === 'graph_topology') {
      state.graphMode = 'dag';
      renderCleanShell();
      requestAnimationFrame(() => {
        spotlightElement(document.querySelector('#st-panel-graph, [data-testid="real-repo-unconfigured-view"]'));
      });
      return;
    }
    if (nodeId === 'graph_archify') {
      if ((state.snap?.archifyDiagrams || []).length > 0) {
        state.graphMode = 'archify';
        renderCleanShell();
      }
      requestAnimationFrame(() => {
        spotlightElement(document.querySelector('#st-panel-graph, [data-testid="real-repo-unconfigured-view"]'));
      });
      return;
    }
    if (nodeId === 'graph_version_lock') {
      const insp = document.querySelector('#st-panel-graph .st-graph-inspector') || document.querySelector('#st-panel-graph');
      const lockPair = document.querySelector('#st-lock-pair');
      spotlightElement(insp || lockPair, { extraTargets: insp && lockPair ? [lockPair] : [] });
      return;
    }
  }
  if (mod === 'tests') {
    if (nodeId === 'tests_suite_run') {
      spotlightElement(document.querySelector('[data-testid="tests-action-toolbar"]'));
      return;
    }
    if (nodeId === 'blind_eval_calibrate') {
      const card = document.querySelector('[data-testid="clean-blind-eval-card"]');
      const focusTarget = document.querySelector('[data-testid="clean-blind-sample-input"]');
      spotlightElement(card, { focusTarget });
      return;
    }
    if (nodeId === 'tests_blind_sandbox') {
      const blindCard = document.querySelector('[data-testid="clean-blind-eval-card"]');
      const stbFold = document.querySelector('[data-testid="tests-stb-reconciliation-fold"]');
      if (stbFold) {
        ensureCleanShellState(state).tests.stbOpen = true;
        stbFold.open = true;
        renderCleanShell();
        if (!state.stb) {
          void apiJson('/api/studio/stb').then(d => {
            state.stb = d;
            if (state.cleanTab === 'tests') renderCleanShell();
          }).catch(() => null);
        }
        requestAnimationFrame(() => {
          spotlightElement(document.querySelector('[data-testid="clean-blind-eval-card"], [data-testid="tests-stb-reconciliation-fold"], [data-testid="tests-run-sample-trial-btn"]'));
        });
      } else {
        spotlightElement(blindCard || document.querySelector('[data-testid="tests-run-sample-trial-btn"]'));
      }
      return;
    }
    if (nodeId === 'tests_dirty_zero') {
      spotlightElement(document.querySelector('[data-testid="real-repo-run-receipts-card"]'));
      return;
    }
  }
  if (mod === 'orchestration') {
    const orchState = ensureCleanShellState(state).orchestration;
    if (nodeId === 'orch_spec_split') {
      orchState.subView = 'topology';
      renderCleanShell();
      requestAnimationFrame(() => {
        spotlightElement(document.querySelector('[data-testid="real-repo-orchestration-view"]'));
      });
      return;
    }
    if (nodeId === 'orch_session_bind') {
      orchState.subView = 'topology';
      renderCleanShell();
      requestAnimationFrame(() => {
        spotlightElement(document.querySelector('[data-testid^="real-orch-session-"], [data-testid="real-repo-orchestration-view"]'));
      });
      return;
    }
    if (nodeId === 'orch_orphan_recover') {
      orchState.subView = 'topology';
      renderCleanShell();
      requestAnimationFrame(() => {
        const pool = document.querySelector('[data-testid="real-repo-unbound-pool"]');
        if (pool) {
          pool.open = true;
          spotlightElement(pool);
        } else {
          orchState.subView = 'runtime';
          renderCleanShell();
          requestAnimationFrame(() => {
            spotlightElement(document.querySelector('#st-panel-runtime, .clean-orch-runtime-slot'));
          });
        }
      });
      return;
    }
  }
  if (mod === 'release') {
    if (nodeId === 'release_live_verify') {
      spotlightElement(document.querySelector('.clean-daily-run-slot, [data-testid="clean-release-empty-guide"], [data-testid="clean-consumer-pending-release"]'));
      return;
    }
    if (nodeId === 'release_draft_track') {
      spotlightElement(document.querySelector('[data-testid="clean-dual-track-card"], [data-testid="clean-l3-preflight-card"], [data-testid="clean-release-empty-guide"]'));
      return;
    }
    if (nodeId === 'release_pack_export') {
      const gateCard = document.querySelector('[data-testid="clean-l3-preflight-card"]')
        || document.querySelector('[data-testid="clean-skillpack-card"]');
      spotlightElement(gateCard);
      return;
    }
  }
  if (mod === 'lifecycle') {
    const sv = nodeId === 'lifecycle_risk_zero' ? 'contracts' : 'rollout';
    const subBtn = document.querySelector(`#st-panel-lifecycle [data-subview="${sv}"]`);
    if (subBtn) subBtn.click();
    else {
      state.lcSubView = sv;
      void renderLifecyclePanel({ forceRefresh: false });
    }
    requestAnimationFrame(() => {
      spotlightElement(document.querySelector('#st-panel-lifecycle .st-lc-subview-mount, #st-panel-lifecycle'));
    });
  }
}

const MACRO_STAGE_COMPACT_MAP = Object.freeze({
  clarify: { num: '①', short: '构想' },
  design: { num: '②', short: '设计' },
  build: { num: '③', short: '开发' },
  verify: { num: '④', short: '测试' },
  release: { num: '⑤', short: '发布' },
});

function formatAssertionNodeLabel(activeClean, node, fbTrees) {
  const fbMod = fbTrees?.[activeClean];
  const fbNode = fbMod?.nodes?.find?.(x => x.id === node.id);
  if (fbNode?.label && activeClean !== 'dialogue' && activeClean !== 'guide') {
    return fbNode.label;
  }
  return node.label || node.id;
}

function renderCleanRightProgressRail() {
  if (typeof document === 'undefined') return;
  const rail = document.getElementById('cleanRightProgressRail');
  if (!rail || !isCleanShellActive()) return;

  const activeClean = state.cleanTab || 'dialogue';
  const roConsumer = isCleanReadOnlyConsumer();
  document.documentElement.dataset.consumerView = roConsumer ? '1' : '0';
  rail.hidden = Boolean(roConsumer && activeClean === 'guide');
  if (rail.hidden) return;
  const lp = getEffectiveLifecycleProgress();
  if (roConsumer) {
    preserveScrollAndFocus(rail, () => {
      rail.replaceChildren();
      const fullBody = el('div', null, 'st-rail-full-body');
      fullBody.setAttribute('data-testid', 'colleague-readonly-rail-status');
      const liveSec = el('section', null, 'st-clean-rail-section');
      const liveHead = el('div', null, 'st-clean-rail-section-title');
      liveHead.append(el('span', '日常运行状态'));
      liveSec.append(liveHead);
      if (lp.liveReleaseBadge?.hasLiveRelease) {
        const badgeBox = el('div', null, 'st-clean-rail-live-badge');
        badgeBox.setAttribute('data-testid', 'clean-live-release-badge');
        badgeBox.append(el('span', '线上正式版：稳定运行 ✓'));
        if (lp.liveReleaseBadge.versionLabel) {
          badgeBox.append(el('span', `当前正式版 ${lp.liveReleaseBadge.versionLabel}`, 'st-muted-xs'));
        }
        liveSec.append(badgeBox);
      } else {
        liveSec.append(el('div', '等待作者发布正式可用版本，届时可直接运行核验。', 'st-muted-xs'));
      }
      fullBody.append(liveSec);

      const microSec = el('section', null, 'st-clean-rail-section');
      const microHead = el('div', null, 'st-clean-rail-section-title');
      microHead.append(el('span', '当前视角说明'));
      microSec.append(microHead);
      const microWrap = el('div', null, 'st-clean-rail-tree');
      microWrap.setAttribute('data-testid', 'clean-micro-subpath-tree');
      const roItems = [
        { id: 'colleague_view_locked', label: '只读使用保护已开启', state: 'completed', note: '仅展示可运行的正式工具，作者配置与发布页面已自动隔离' },
        { id: 'colleague_daily_ready', label: lp.liveReleaseBadge?.hasLiveRelease ? '正式工具已就绪，可直接运行与签字' : '等待作者发布正式版后开放运行', state: lp.liveReleaseBadge?.hasLiveRelease ? 'completed' : 'pending', note: '' },
      ];
      for (const item of roItems) {
        const nodeEl = el('div', null, `st-clean-rail-node st-colleague-status-row is-${item.state}`);
        nodeEl.setAttribute('data-testid', `micro-subpath-node-${item.id}`);
        nodeEl.setAttribute('data-node-state', item.state);
        const rowHead = el('div', null, 'st-colleague-status-head');
        rowHead.append(
          createStatusDotNode(document, item.state === 'completed' ? 'emerald' : 'zinc'),
          el('span', item.label),
        );
        nodeEl.append(rowHead);
        if (item.note) nodeEl.append(el('div', item.note, 'st-muted-xs'));
        microWrap.append(nodeEl);
      }
      microSec.append(microWrap);
      fullBody.append(microSec);
      rail.append(fullBody);
    }, { doc: document });
    return;
  }
  const fbTrees = buildFallbackSubpathTrees();
  const dlg = ensureCleanShellState(state).dialogue;
  const envWarn = computeEnvRailWarning();
  const isUnconfigured = state.snap?.configStatus === 'unconfigured';

  syncModuleTabStageStates(lp);

  preserveScrollAndFocus(rail, () => {
    rail.replaceChildren();

    const subTree = lp.subpathTreesByModule?.[activeClean] || fbTrees[activeClean] || fbTrees.dialogue;
    const reworkStages = (lp.macroStages || []).filter(st => st.status === 'rework');
    const unpassedMicroCount = (subTree.nodes || []).filter(n => n.status !== 'completed').length;
    const slimBlockerCount = reworkStages.length + (envWarn ? 1 : 0) + unpassedMicroCount;

    const slimTrigger = el('button', null, `st-rail-slim-trigger${reworkStages.length > 0 || envWarn ? ' is-warn' : ''}`);
    slimTrigger.type = 'button';
    slimTrigger.setAttribute('data-testid', 'clean-rail-slim-trigger');
    slimTrigger.setAttribute('aria-label', reworkStages.length > 0 ? `${reworkStages.length} 项返工告警，点击展开体检单` : `本页待完成 ${slimBlockerCount} 项，点击展开体检单`);
    slimTrigger.setAttribute('aria-expanded', String(rail.classList.contains('is-rail-popover-open')));
    slimTrigger.append(
      el('span', reworkStages.length > 0 ? '◉' : (slimBlockerCount === 0 ? '✓' : '○'), 'st-rail-slim-glyph'),
      el('span', String(reworkStages.length > 0 ? reworkStages.length : slimBlockerCount), 'st-rail-slim-count'),
    );
    slimTrigger.addEventListener('click', ev => {
      ev.stopPropagation();
      const nextOpen = !rail.classList.contains('is-rail-popover-open');
      rail.classList.toggle('is-rail-popover-open', nextOpen);
      slimTrigger.setAttribute('aria-expanded', String(nextOpen));
    });
    rail.append(slimTrigger);

    const fullBody = el('div', null, 'st-rail-full-body');

    // 1. Live release badge (v1 stable while v2 draft or release active)
    if (lp.liveReleaseBadge?.hasLiveRelease) {
      const badgeBox = el('div', null, 'st-clean-rail-live-badge');
      badgeBox.setAttribute('data-testid', 'clean-live-release-badge');
      badgeBox.append(el('span', '线上正式版：稳定运行 ✓'));
      if (lp.liveReleaseBadge.versionLabel || lp.liveReleaseBadge.draftIsolated) {
        const subMeta = [
          lp.liveReleaseBadge.versionLabel ? `当前正式版 ${lp.liveReleaseBadge.versionLabel}` : '',
          lp.liveReleaseBadge.draftIsolated ? '草稿独立隔离演进中' : '',
        ].filter(Boolean).join(' | ');
        if (subMeta) badgeBox.append(el('span', subMeta, 'st-muted-xs'));
      }
      fullBody.append(badgeBox);
    }

    // 2. Environment pre-entry warning
    if (envWarn) {
      const warnBox = el('div', null, 'st-clean-rail-env-warning');
      warnBox.setAttribute('data-testid', 'clean-rail-env-warning');
      const warnHead = el('strong', null, 'st-focus-title-row');
      warnHead.append(createStatusDotNode(document, 'amber'), el('span', '执行引擎待就绪'));
      warnBox.append(warnHead);
      warnBox.append(el('div', envWarn));
      if (!roConsumer) {
        const goBindBtn = el('button', '前往环境就绪检查 ->', 'st-btn st-btn-xs st-btn-amber');
        goBindBtn.type = 'button';
        goBindBtn.setAttribute('data-testid', 'clean-rail-go-bind-btn');
        goBindBtn.addEventListener('click', () => {
          ensureCleanShellState(state).dialogue.readinessExpanded = true;
          switchCleanTab('dialogue');
          requestAnimationFrame(() => {
            const target = document.querySelector('[data-testid="clean-preentry-readiness-card"], [data-testid="clean-dialogue-composer-input"], [data-testid="clean-acp-composer-input"]');
            spotlightElement(target);
          });
        });
        warnBox.append(goBindBtn);
      }
      fullBody.append(warnBox);
    }

    // 3. Upper zone: Rework & Blocker Alert Zone (5-stage states live on #studioModuleTabBar)
    const macroSec = el('section', null, 'st-clean-rail-section');
    const macroHead = el('div', null, 'st-clean-rail-section-title');
    const macroHeadTools = el('div', null, 'st-graph-controls');
    if (lp.activeTrack === 'draft') {
      macroHeadTools.append(el('span', 'v2 草稿轨', 'st-badge st-badge-zinc'));
    }
    macroHead.append(el('span', '返工与阻塞告警'), macroHeadTools);
    macroSec.append(macroHead);

    const macroList = el('div', null, 'st-clean-macro-strip');
    macroList.setAttribute('data-testid', 'clean-macro-lifecycle-tree');

    const prevReworkMap = state._prevReworkByRepo || (state._prevReworkByRepo = {});
    const repoKey = state.repoId || 'default';
    const prevSet = prevReworkMap[repoKey] || null;
    const nextSet = new Set();
    const newlyFlashedStages = [];
    const reworkAlerts = [];

    for (const st of lp.macroStages || []) {
      const stState = st.status === 'completed' || st.status === 'rework' ? st.status : 'pending';
      const targetTab = MACRO_STAGE_TO_CLEAN_TAB[st.id] || 'dialogue';
      const isActiveStage = st.id === 'design'
        ? (activeClean === 'requirements' || activeClean === 'graph')
        : (activeClean === targetTab);
      const compactMeta = MACRO_STAGE_COMPACT_MAP[st.id] || { num: '', short: st.label || st.id };
      const sym = st.symbol || railStatusSymbol(stState);

      if (stState === 'rework') {
        nextSet.add(st.id);
        const isNewlyRework = Boolean(prevSet && !prevSet.has(st.id));
        if (isNewlyRework) {
          newlyFlashedStages.push(`${compactMeta.num}${compactMeta.short}：${st.reason || '上游改动触发待复核'}`);
        }
        const reasonTxt = st.reason || '上游改动触发待复核';
        reworkAlerts.push(`${compactMeta.num}${compactMeta.short}：${reasonTxt}`);
        const alertBtn = el(
          'button',
          null,
          `st-rework-alert-row is-rework${isActiveStage ? ' is-active' : ''}${isNewlyRework ? ' is-rework-flash' : ''}`,
        );
        alertBtn.type = 'button';
        alertBtn.setAttribute('data-testid', `macro-stage-${st.id}`);
        alertBtn.setAttribute('data-stage-state', 'rework');
        alertBtn.disabled = roConsumer && targetTab !== 'release';
        alertBtn.append(
          el('span', '◉', 'st-clean-rail-symbol'),
          el('span', `${compactMeta.short}：${reasonTxt}`),
        );
        alertBtn.addEventListener('click', () => {
          if (roConsumer && targetTab !== 'release') return;
          switchCleanTab(targetTab);
        });
        macroList.append(alertBtn);
      } else {
        const srStage = el('span', `${compactMeta.num} ${sym} ${compactMeta.short}`, `st-sr-only is-${stState}${isActiveStage ? ' is-active' : ''}`);
        srStage.setAttribute('data-testid', `macro-stage-${st.id}`);
        srStage.setAttribute('data-stage-state', stState);
        macroList.append(srStage);
      }
    }
    prevReworkMap[repoKey] = nextSet;

    if (newlyFlashedStages.length > 0) {
      const liveEl = document.getElementById('st-rework-live-announcer');
      if (liveEl) {
        liveEl.textContent = `状态提醒：${newlyFlashedStages.join('；')}`;
      }
    }

    if (reworkAlerts.length === 0) {
      const quietOk = el('div', null, 'st-rework-quiet-ok');
      quietOk.append(el('span', '✓', 'st-clean-rail-symbol'), el('span', '五阶段无返工'));
      macroList.append(quietOk);
    } else {
      const srBanner = el('div', reworkAlerts.join('；'), 'st-sr-only st-clean-rail-rework-banner');
      srBanner.setAttribute('data-testid', 'clean-rail-rework-banner');
      macroSec.append(srBanner);
    }
    macroSec.append(macroList);
    fullBody.append(macroSec);

    // 4. Lower checklist: Exit-criteria Assertions for current active module
    const microSec = el('section', null, 'st-clean-rail-section');
    const microHead = el('div', null, 'st-clean-rail-section-title');
    microHead.append(el('span', activeClean === 'guide' ? '手册章节导览' : '本页准出体检单'));
    microSec.append(microHead);

    const microWrap = el('div', null, 'st-clean-rail-list');
    microWrap.setAttribute('data-testid', 'clean-micro-subpath-tree');

    const prependUnconfiguredInitNode = () => {
      if (!isUnconfigured || roConsumer || activeClean === 'guide') return;
      const initBtn = el('button', null, 'st-clean-rail-node is-clickable is-pending is-init-guide');
      initBtn.type = 'button';
      initBtn.setAttribute('data-testid', 'micro-subpath-node-init_trace_config');
      initBtn.setAttribute('data-node-state', 'pending');
      const rowHead = el('div', null, 'st-clean-rail-node-head');
      const rowTitle = el('span', null, 'st-clean-rail-node-title');
      rowTitle.append(el('span', '○', 'st-clean-rail-symbol'), el('span', '初始化项目配置'));
      rowHead.append(rowTitle);
      initBtn.append(rowHead);
      initBtn.addEventListener('click', () => {
        navigateToSubpathTarget(activeClean, 'init_trace_config');
      });
      microWrap.append(initBtn);
    };

    if (activeClean === 'dialogue') {
      const allNodes = Array.isArray(subTree.nodes) ? subTree.nodes : [];
      const isClarifyDimId = id => /^[CD][1-4]$/.test(String(id || ''));
      const dimNodes = allNodes.filter(n => isClarifyDimId(n.id));
      const confirmedDims = dimNodes.filter(d => d.status === 'completed' || d.confirmed).length;
      const remainingCount = Number.isFinite(Number(subTree.remainingQuestionsCount))
        ? Number(subTree.remainingQuestionsCount)
        : Math.max(0, 4 - confirmedDims);

      const resolveDimX = () => {
        const focused = dlg.focusedClarifyDimId;
        if (focused && /^[CD]([1-4])$/.test(focused)) return Number(focused.slice(1));
        const reworkDim = dimNodes.find(d => d.status === 'rework');
        if (reworkDim) return Number(reworkDim.id.slice(1));
        const pendingDim = dimNodes.find(d => d.status !== 'completed');
        if (pendingDim) return Number(pendingDim.id.slice(1));
        return dimNodes.length > 0 ? 4 : 1;
      };

      const formatClarifyHdr = dimIdx => (
        remainingCount === 0
          ? '四维目标与验收边界已全部确认'
          : `当前第 ${dimIdx}/4 维 | 已确认 ${confirmedDims}/4 个维度 | 预计还剩约 ${remainingCount} 题待澄清`
      );
      const clarifyHdr = el(
        'div',
        formatClarifyHdr(resolveDimX()),
        'st-clean-clarify-header',
      );
      clarifyHdr.setAttribute('data-testid', 'clean-clarify-remaining-header');
      microWrap.append(clarifyHdr);
      prependUnconfiguredInitNode();

      const activeDlgSub = dlg.focusedClarifyDimId || state._activeSubpathByModule?.dialogue || null;
      for (const node of allNodes) {
        const isDim = isClarifyDimId(node.id);
        const nState = node.status === 'completed' || node.status === 'rework' ? node.status : 'pending';
        const isDlgCur = activeDlgSub === node.id;
        const nodeBtn = el('button', null, `st-clean-rail-node is-clickable is-${nState}${isDlgCur ? ' is-active' : ''}`);
        nodeBtn.type = 'button';
        nodeBtn.setAttribute('data-testid', isDim ? `clarify-dim-${node.id}` : `micro-subpath-node-${node.id}`);
        nodeBtn.setAttribute('data-node-state', nState);
        if (isDim) nodeBtn.setAttribute('data-dim-state', nState);

        const rowHead = el('div', null, 'st-clean-rail-node-head');
        const rowTitle = el('span', null, 'st-clean-rail-node-title');
        rowTitle.append(el('span', node.symbol || railStatusSymbol(nState), 'st-clean-rail-symbol'), el('span', node.label || node.id));
        rowHead.append(rowTitle);
        nodeBtn.append(rowHead);

        if (nState === 'rework' && (node.reason || node.reworkReason)) {
          nodeBtn.append(el('div', node.reason || node.reworkReason, 'st-clean-rail-reason'));
        } else if (isDim && node.conclusion) {
          nodeBtn.append(el('div', node.conclusion, 'st-clean-rail-conclusion'));
        }

        nodeBtn.addEventListener('click', () => {
          if (isDim) {
            dlg.focusedClarifyDimId = node.id;
            clarifyHdr.textContent = formatClarifyHdr(Number(node.id.slice(1)) || resolveDimX());
          }
          state._activeSubpathByModule = state._activeSubpathByModule || {};
          state._activeSubpathByModule.dialogue = node.id;
          microWrap.querySelectorAll('.st-clean-rail-node.is-active').forEach(x => x.classList.remove('is-active'));
          nodeBtn.classList.add('is-active');
          navigateToSubpathTarget('dialogue', node.id);
        });
        microWrap.append(nodeBtn);

        if (isDim && Array.isArray(node.children) && node.children.length > 0) {
          const sqList = el('div', null, 'st-clean-rail-subq-list');
          for (const sq of node.children) {
            const sqState = sq.status === 'completed' || sq.status === 'rework' ? sq.status : 'pending';
            const sqBtn = el('button', null, `st-clean-rail-subq-node is-clickable is-${sqState}`);
            sqBtn.type = 'button';
            sqBtn.setAttribute('data-testid', `clarify-subq-${sq.id}`);
            sqBtn.setAttribute('data-node-state', sqState);
            const sqHead = el('div', null, 'st-clean-rail-node-title');
            sqHead.append(el('span', sq.symbol || railStatusSymbol(sqState), 'st-clean-rail-symbol'), el('span', sq.label || sq.question || sq.id));
            sqBtn.append(sqHead);
            if (sqState === 'rework' && (sq.reason || sq.reworkReason)) {
              sqBtn.append(el('div', sq.reason || sq.reworkReason, 'st-clean-rail-reason'));
            }
            sqBtn.addEventListener('click', () => {
              dlg.focusedClarifyDimId = node.id;
              clarifyHdr.textContent = formatClarifyHdr(Number(node.id.slice(1)) || resolveDimX());
              navigateToSubpathTarget('dialogue', node.id);
            });
            sqList.append(sqBtn);
          }
          microWrap.append(sqList);
        }
      }

      const hasUncommittedClarifyDraft = Boolean(
        dlg.clarifyTreeDraft
        || dimNodes.some(d => d.status === 'rework' || Boolean(d.conclusion) || (Array.isArray(d.children) && d.children.length > 0)),
      );
      if (hasUncommittedClarifyDraft && !roConsumer) {
        const abandonBtn = el('button', '放弃本次澄清', 'st-btn st-btn-xs');
        abandonBtn.type = 'button';
        abandonBtn.disabled = !state.writable;
        abandonBtn.setAttribute('data-testid', 'clean-abandon-clarify-btn');
        abandonBtn.addEventListener('click', async () => {
          try {
            await apiJsonWithSilentCsrf('/api/studio/explore/abandon-clarify', {
              repo: state.repoId || null,
              sessionId: dlg.activeSessionId || null,
            });
            dlg.clarifyTreeDraft = null;
            dlg.focusedClarifyDimId = null;
            await silentRefreshRepoAndState({ refresh: true, includeSession: true });
            renderCleanShell();
            showStudioToast('已放弃本次澄清草稿（保留历史对话记录）', { tone: 'emerald' });
          } catch (err) {
            showStudioToast(err?.message || '放弃澄清草稿失败', { tone: 'warn' });
          }
        });
        microWrap.append(abandonBtn);
      }
    } else {
      prependUnconfiguredInitNode();
      const guideRail = activeClean === 'guide' ? ensureGuideRailState() : null;
      const activeGuideId = guideRail ? (guideRail.activeChapterId || GUIDE_CHAPTER_META[0].id) : null;
      const activeMicroId = activeClean === 'guide' ? activeGuideId : resolveActiveMicroSubpathId(activeClean);
      const subNodesList = subTree.nodes || [];
      for (let nodeIdx = 0; nodeIdx < subNodesList.length; nodeIdx += 1) {
        const node = subNodesList[nodeIdx];
        const nState = node.status === 'completed' || node.status === 'rework' ? node.status : 'pending';
        const isGuideNode = activeClean === 'guide' && Boolean(node.targetId);
        const isCur = activeMicroId === node.id;
        const assertionLabel = formatAssertionNodeLabel(activeClean, node, fbTrees);
        const btn = el(
          'button',
          null,
          isGuideNode
            ? `st-clean-rail-node is-clickable is-guide-nav${isCur ? ' is-active' : ''}`
            : `st-clean-rail-node is-clickable is-${nState}${isCur ? ' is-active' : ''}`,
        );
        btn.type = 'button';
        btn.setAttribute('data-testid', `micro-subpath-node-${node.id}`);
        if (!isGuideNode) btn.setAttribute('data-node-state', nState);
        btn.setAttribute('aria-label', isGuideNode ? `跳转到章节：${assertionLabel}` : `${assertionLabel}${nState === 'completed' ? '，已达标' : '，待核对'}`);
        const rowHead = el('div', null, 'st-clean-rail-node-head');
        const rowTitle = el('span', null, 'st-clean-rail-node-title');
        const guideNumPrefix = isGuideNode
          ? (/^[一二三四五六七八九十]+、/.test(assertionLabel) ? '' : `${nodeIdx + 1}.`)
          : (node.symbol || railStatusSymbol(nState));
        if (guideNumPrefix) {
          rowTitle.append(el('span', guideNumPrefix, 'st-clean-rail-symbol'));
        }
        rowTitle.append(el('span', assertionLabel));
        rowHead.append(rowTitle);
        if (isCur) {
          rowHead.append(el('span', '当前所在', 'st-clean-rail-here-pill st-sr-only'));
        }
        btn.append(rowHead);
        if (!isGuideNode && nState === 'rework' && (node.reason || node.reworkReason)) {
          btn.append(el('div', node.reason || node.reworkReason, 'st-clean-rail-reason'));
        }
        btn.addEventListener('click', () => {
          rail.classList.remove('is-rail-popover-open');
          if (isGuideNode) {
            const gs = ensureGuideRailState();
            gs.visitedIds[node.id] = true;
            gs.activeChapterId = node.id;
            const secEl = document.getElementById(node.targetId);
            spotlightElement(secEl);
            renderCleanRightProgressRail();
            return;
          }
          state._activeSubpathByModule = state._activeSubpathByModule || {};
          state._activeSubpathByModule[activeClean] = node.id;
          microWrap.querySelectorAll('.st-clean-rail-node.is-active').forEach(x => x.classList.remove('is-active'));
          btn.classList.add('is-active');
          navigateToSubpathTarget(activeClean, node.id);
        });
        microWrap.append(btn);
      }
    }

    microSec.append(microWrap);
    fullBody.append(microSec);
    rail.append(fullBody);
  }, { doc: document });

  const activeNode = rail.querySelector('.st-clean-rail-node.is-active, .st-clean-rail-subq-node.is-active');
  if (activeNode && rail.scrollHeight > rail.clientHeight && typeof activeNode.getBoundingClientRect === 'function') {
    const railRect = rail.getBoundingClientRect();
    const nodeRect = activeNode.getBoundingClientRect();
    const viewBottom = typeof window !== 'undefined' && window.innerHeight ? Math.min(railRect.bottom, window.innerHeight) : railRect.bottom;
    if (nodeRect.bottom > viewBottom) {
      rail.scrollTop += (nodeRect.bottom - viewBottom + 12);
    } else if (nodeRect.top < railRect.top) {
      rail.scrollTop -= (railRect.top - nodeRect.top + 12);
    }
  }
}

function renderCleanShell() {
  if (!isCleanShellActive()) return;
  const cleanHost = document.getElementById('cleanShellHost');
  if (!cleanHost) return;
  document.documentElement.dataset.shellMode = 'clean';
  document.documentElement.dataset.demo = isDemoMode ? '1' : '0';

  parkManagedPanelsHome();
  syncLifecycleTabVisibility();
  syncCleanModuleTabs();
  updateTopbarSummary();
  renderTopContextBars();
  renderTriShellTopbar();
  renderV8Sidebar();

  const isLockedConsumer = state.navState?.consumerLockMode === 'locked_consumer';
  const isColleagueView = Boolean(state.navState && (state.navState.entryRole === 'colleague' || state.navState.previewRole === 'colleague'));
  const isReadOnlyConsumer = Boolean(isLockedConsumer || isColleagueView);
  const tabBarEl = document.getElementById('studioModuleTabBar');
  if (tabBarEl) tabBarEl.hidden = isReadOnlyConsumer;
  if (isReadOnlyConsumer && state.cleanTab !== 'release' && state.cleanTab !== 'guide') {
    state.cleanTab = 'release';
    syncCleanModuleTabs();
  }

  const curRepo = state.repos.find(r => r.id === state.repoId) || null;
  const apiPost = (url, bodyObj) => apiJsonWithSilentCsrf(url, bodyObj);
  const activeClean = state.cleanTab || 'dialogue';

  const onRefreshEnvAndRail = async () => {
    await silentRefreshRepoAndState({ refresh: true, includeEnv: true });
    renderTopContextBars();
    renderCleanShell();
  };

  const sharedCleanCtx = {
    isReadOnlyConsumer,
    lifecycleProgress: getEffectiveLifecycleProgress(),
    envState: state.env || state.envState || null,
    onRefreshEnvAndRail,
    onAfterModuleRender: () => {
      if (shouldShowFirstRunOnboarding()) {
        syncFirstRunOnboardingBar();
      }
    },
    onOpenAnchorSession: openAnchorCollaborationSession,
    onSessionsChanged: () => {
      if (state.repoId) void loadStudioSessionsForRepo(state.repoId, { force: true });
    },
  };

  renderCleanRightProgressRail();

  try {
    if (activeClean === 'dialogue') {
    mountCleanDialogueModule(cleanHost, {
      doc: document,
      state,
      repoId: state.repoId,
      repo: curRepo,
      snap: state.snap,
      writable: state.writable,
      apiJson,
      apiPost,
      ...sharedCleanCtx,
      onBeforeReplace: parkManagedPanelsHome,
      onToast: showStudioToast,
      onCopyText: copyTextToClipboard,
      onOpenTab: nextTab => switchCleanTab(nextTab),
      onRefreshRepo: async () => {
        if (state.repoId) await selectRepo(state.repoId, { skipRender: true, refresh: true });
        renderCleanShell();
      },
      onOpenExecutionDrawer: spec => openExecDrawer(spec),
      onEnableUiPack: packId => handleInstallOrEnablePack(packId),
      onSelectRealRepo: id => { void selectCleanRepo(id); },
    });
    return;
  }

  if (activeClean === 'requirements') {
    mountCleanRequirementsModule(cleanHost, {
      doc: document,
      state,
      repoId: state.repoId,
      snap: state.snap,
      writable: state.writable,
      apiJson,
      apiPost,
      ...sharedCleanCtx,
      onBeforeReplace: parkManagedPanelsHome,
      onToast: showStudioToast,
      onCopyText: copyTextToClipboard,
      onOpenTab: nextTab => switchCleanTab(nextTab),
      onTriggerInitTrace: triggerInitTraceConfigGuide,
      onRefreshRepo: async () => {
        if (state.repoId) await selectRepo(state.repoId, { skipRender: true, refresh: true });
        renderCleanShell();
      },
      onOpenExecutionDrawer: spec => openExecDrawer(spec),
      onSubViewChange: () => { renderCleanRightProgressRail(); },
      onRefreshRail: () => { renderCleanRightProgressRail(); },
      renderReviewHost: revSlot => {
        adoptManagedPanel('st-panel-review', revSlot);
        renderReviewPanel();
      },
    });
    return;
  }

  if (activeClean === 'graph') {
    mountCleanGraphModule(cleanHost, {
      doc: document,
      state,
      repoId: state.repoId,
      repo: curRepo,
      snap: state.snap,
      writable: state.writable,
      apiJson,
      apiPost,
      ...sharedCleanCtx,
      onBeforeReplace: parkManagedPanelsHome,
      onToast: showStudioToast,
      onRefreshRepo: async () => {
        if (state.repoId) await selectRepo(state.repoId, { skipRender: true, refresh: true });
        renderCleanShell();
      },
      onOpenTab: nextTab => switchCleanTab(nextTab),
      onGoDialogueProfiles: () => {
        ensureCleanShellState(state).dialogue.activeToolDrawer = 'profiles';
        switchCleanTab('dialogue');
      },
      onStartGuidedReview: startGuidedReview,
      mountExistingGraphPanel: graphSlot => {
        adoptManagedPanel('st-panel-graph', graphSlot);
        renderGraphPanel();
      },
    });
    return;
  }

  if (activeClean === 'tests') {
    mountCleanTestsModule(cleanHost, {
      doc: document,
      state,
      repoId: state.repoId,
      snap: state.snap,
      writable: state.writable,
      apiJson,
      apiPost,
      ...sharedCleanCtx,
      onRefreshRailOnly: async () => {
        await silentRefreshRepoAndState({ refresh: true, includeEnv: true });
        renderTopContextBars();
        if (isCleanShellActive()) renderCleanRightProgressRail();
      },
      onBeforeReplace: parkManagedPanelsHome,
      onToast: showStudioToast,
      onOpenTab: nextTab => switchCleanTab(nextTab),
      onRefreshRepo: async () => {
        if (state.repoId) await selectRepo(state.repoId, { skipRender: true, refresh: true });
        renderCleanShell();
      },
      onOpenArtifactDoc: docSpec => { void openQuickDocModal(docSpec); },
      onOpenExecutionDrawer: spec => openExecDrawer(spec),
      onLoadTrials: async () => {
        state.trials = await apiJson('/api/studio/trials').catch(() => state.trials);
      },
      onRunTrial: async spec => {
        await apiJsonWithSilentCsrf('/api/studio/driver/run-trial', spec);
      },
      onLoadStb: async () => {
        state.stb = await apiJson('/api/studio/stb').catch(() => state.stb);
      },
    });
    return;
  }

  if (activeClean === 'orchestration') {
    if (state.repoId && !state.realOrchestration) {
      void fetchRealOrchestration(state.repoId, { force: true }).then(() => {
        if (state.cleanTab === 'orchestration' && isCleanShellActive()) renderCleanShell();
      });
    }
    mountCleanOrchestrationModule(cleanHost, {
      doc: document,
      state,
      repo: curRepo,
      repoId: state.repoId,
      ...sharedCleanCtx,
      onBeforeReplace: parkManagedPanelsHome,
      onOpenTab: nextTab => switchCleanTab(nextTab),
      onStateChange: () => {
        updateTopbarSummary();
        renderCleanRightProgressRail();
      },
      onBindRealSession: async ({ sessionId, taskId, action }) => {
        await apiPost('/api/studio/tasks/bind-session', {
          repoId: state.repoId,
          sessionId,
          taskId: taskId || null,
          action,
        });
        if (state.repoId) await fetchRealOrchestration(state.repoId, { force: true });
        await silentRefreshRepoAndState({ refresh: true });
        showStudioToast(action === 'archive' ? '已归档隐藏该探索会话' : (action === 'undo' ? '已撤回任务归属绑定' : `已将探索会话归属至 ${taskId}`), { tone: 'emerald' });
        renderCleanShell();
      },
      mountExistingRuntimePanel: rtSlot => {
        adoptManagedPanel('st-panel-runtime', rtSlot);
        void renderRuntimePanel({ forceRefresh: !state.runtime || state.runtimeRepoId !== state.repoId });
      },
    });
    return;
  }

  if (activeClean === 'release') {
    mountCleanReleaseModule(cleanHost, {
      doc: document,
      state,
      repoId: state.repoId,
      repo: curRepo,
      snap: state.snap,
      writable: state.writable,
      apiJson,
      apiPost,
      ...sharedCleanCtx,
      onBeforeReplace: parkManagedPanelsHome,
      onToast: showStudioToast,
      onOpenTab: nextTab => switchCleanTab(nextTab),
      onRefreshRelease: async () => {
        await silentRefreshRepoAndState({ refresh: true });
      },
      mountRealDailyPanel: dailySlot => {
        adoptManagedPanel('dailyRunPanel', dailySlot);
        renderDailyRunView({ forceShowActive: true });
      },
    });
    return;
  }

  if (activeClean === 'lifecycle') {
    preserveScrollAndFocus(cleanHost, () => {
      parkManagedPanelsHome();
      cleanHost.replaceChildren();
      adoptManagedPanel('st-panel-lifecycle', cleanHost);
      void renderLifecyclePanel({ forceRefresh: !state.lifecycleData });
    }, { doc: document });
    return;
  }

  if (activeClean === 'guide') {
    preserveScrollAndFocus(cleanHost, () => {
      parkManagedPanelsHome();
      cleanHost.replaceChildren();
      adoptManagedPanel('st-panel-guide', cleanHost);
      renderGuidePanel();
    }, { doc: document });
  }
  } finally {
    syncFirstRunOnboardingBar();
  }
}

function syncPinnedSamplesFromEvalVault(cases, { digest = undefined, repoId = state.repoId } = {}) {
  if (!Array.isArray(cases)) return;
  const v8 = ensureV8State();
  const nextIds = [];
  for (const item of cases) {
    const sid = item?.sampleId || item?.caseId || item?.id;
    if (sid && !nextIds.includes(sid)) nextIds.push(sid);
  }
  v8.pinnedSamples = nextIds;
  const cs = ensureCleanShellState(state);
  const rid = repoId || state.repoId;
  if (rid && cs?.dialogue?.blindEval) {
    cs.dialogue.blindEval.casesByRepo[rid] = cases;
    if (digest !== undefined) {
      cs.dialogue.blindEval.digestByRepo[rid] = digest || null;
    }
  }
}

let silentRefreshSeq = 0;
let pendingSilentIncludeEnv = false;

function shouldSkipCleanHostRemountOnSse() {
  if (typeof document === 'undefined') return false;
  const cleanHost = document.getElementById('cleanShellHost');
  if (!cleanHost) return false;
  const ae = document.activeElement;
  if (ae && cleanHost.contains(ae) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(ae.tagName)) {
    return true;
  }
  if (state.cleanTab === 'dialogue') {
    const dlg = ensureCleanShellState(state).dialogue;
    if (dlg.streamingActive || dlg.isSending) return true;
  }
  if (state.cleanTab === 'requirements') {
    const rq = ensureCleanShellState(state).requirements;
    if (rq?.editingDispositionId || rq?.dispositionSaving || rq?.createFormOpen || rq?.creating) return true;
  }
  if (state.cleanTab === 'graph' && state.graphMode === 'archify') {
    return true;
  }
  return false;
}

async function silentRefreshRepoAndState({
  refresh = false,
  includeOrch = false,
  includeEnv = false,
  includeSession = false,
  updateSidebar = false,
  fromSse = false,
} = {}) {
  const mySeq = ++silentRefreshSeq;
  const mutSeqAtStart = Number(state._envMutationSeq) || 0;
  const needEnv = Boolean(includeEnv || pendingSilentIncludeEnv);
  if (needEnv) pendingSilentIncludeEnv = true;
  const activeModule = state.cleanTab || 'dialogue';
  const repoQuery = state.repoId ? `&repo=${encodeURIComponent(state.repoId)}` : '';
  const stateUrl = `/api/studio/state?module=${encodeURIComponent(activeModule)}${repoQuery}${refresh ? '&refresh=1' : ''}`;
  const repoUrl = state.repoId
    ? `/api/studio/repo?repo=${encodeURIComponent(state.repoId)}&module=${encodeURIComponent(activeModule)}${refresh ? '&refresh=1' : ''}`
    : null;
  const relUrl = '/api/studio/releases/current';

  const [freshState, freshRepo, freshRel, freshEnv] = await Promise.all([
    apiJson(stateUrl, { cache: 'no-store' }).catch(() => null),
    repoUrl ? apiJson(repoUrl, { cache: 'no-store' }).catch(() => null) : Promise.resolve(null),
    apiJson(relUrl, { cache: 'no-store' }).catch(() => null),
    needEnv ? apiJson('/api/studio/env', { cache: 'no-store' }).catch(() => null) : Promise.resolve(null),
  ]);
  if (mySeq !== silentRefreshSeq) return null;
  pendingSilentIncludeEnv = false;

  if (freshState) {
    if (freshState.writable !== undefined) state.writable = freshState.writable !== false;
    if (Array.isArray(freshState.ecosystem?.repos)) state.repos = freshState.ecosystem.repos;
    if (freshState.decisions) state.decisions = freshState.decisions;
    if (Array.isArray(freshState.annotations)) state.annotations = freshState.annotations;
    if (freshState.lifecycle) state.lifecycleSummary = freshState.lifecycle;
    if (typeof freshState.ownsLifecycleMatrix === 'boolean') {
      syncRepoLifecycleOwnership(state.repoId, freshState.ownsLifecycleMatrix);
    }
    if (freshState.lifecycleProgress) state.lifecycleProgress = freshState.lifecycleProgress;
    if (Array.isArray(freshState.evalVaultCases)) {
      state.evalVaultCases = freshState.evalVaultCases;
      state.evalVaultHumanOracleDigest = freshState.evalVaultHumanOracleDigest || null;
      syncPinnedSamplesFromEvalVault(freshState.evalVaultCases, {
        digest: freshState.evalVaultHumanOracleDigest,
      });
    }
  }
  if (freshRepo?.ok) {
    if (freshRepo.repo && Array.isArray(state.repos)) {
      const rIdx = state.repos.findIndex(r => r.id === freshRepo.repo.id);
      if (rIdx >= 0) state.repos[rIdx] = { ...state.repos[rIdx], ...freshRepo.repo };
    }
    if (typeof freshRepo.ownsLifecycleMatrix === 'boolean' || typeof freshRepo.repo?.ownsLifecycleMatrix === 'boolean') {
      syncRepoLifecycleOwnership(
        state.repoId,
        typeof freshRepo.ownsLifecycleMatrix === 'boolean' ? freshRepo.ownsLifecycleMatrix : freshRepo.repo.ownsLifecycleMatrix,
      );
    }
    if (freshRepo.snapshot) state.snap = freshRepo.snapshot;
    if (freshRepo.lifecycleProgress) {
      state.lifecycleProgress = freshRepo.lifecycleProgress;
      if (state.snap) state.snap.lifecycleProgress = freshRepo.lifecycleProgress;
    }
    if (Array.isArray(freshRepo.evalVaultCases)) {
      state.evalVaultCases = freshRepo.evalVaultCases;
      state.evalVaultHumanOracleDigest = freshRepo.evalVaultHumanOracleDigest || null;
      syncPinnedSamplesFromEvalVault(freshRepo.evalVaultCases, {
        digest: freshRepo.evalVaultHumanOracleDigest,
      });
    }
  }
  if (freshRel) {
    state.currentRelease = freshRel?.pointer || freshRel?.currentRelease || freshRel;
  }
  if (freshEnv && (Number(state._envMutationSeq) || 0) === mutSeqAtStart) {
    state.env = freshEnv;
    state.envState = freshEnv;
    state.appStatus = freshEnv.appInstallStatus || state.appStatus;
  }
  if (includeOrch && state.repoId) {
    await fetchRealOrchestration(state.repoId, { force: true }).catch(() => null);
    if (mySeq !== silentRefreshSeq) return null;
  }
  if (includeSession || activeModule === 'dialogue') {
    await hydrateCleanExploreSession(state.repoId || null, { replaceTurns: false }).catch(() => null);
    if (mySeq !== silentRefreshSeq) return null;
  }
  const csForTests = ensureCleanShellState(state);
  csForTests.tests.needsStatusRefresh = true;
  if (state.cleanTab === 'tests' || state.cleanTab === 'release') {
    const cs = csForTests;
    const curRepoId = state.repoId || 'default';
    const { statusKey, statusUrl } = resolveActiveTestStatusQuery(
      state,
      curRepoId,
      state.snap?.lifecycleProgress || state.lifecycleProgress || null,
      { useReleaseSelectedTrack: state.cleanTab === 'release' },
    );
    const tsRes = await apiJson(statusUrl, { cache: 'no-store' }).catch(() => null);
    if (mySeq !== silentRefreshSeq) return null;
    if (tsRes?.ok) {
      cs.tests.statusByKey[statusKey] = tsRes;
      cs.tests.statusByRepo[curRepoId] = tsRes;
      cs.tests.needsStatusRefresh = false;
    }
  }

  syncLifecycleTabVisibility();
  updateTopbarSummary();
  renderTopContextBars();
  syncCleanModuleTabs();
  if (updateSidebar) renderV8Sidebar();

  if (isCleanShellActive()) {
    renderCleanRightProgressRail();
    if (!fromSse || !shouldSkipCleanHostRemountOnSse()) {
      const mc = typeof document !== 'undefined' ? document.getElementById('st-main-canvas') : null;
      preserveScrollAndFocus(mc, () => {
        renderCleanShell();
      }, { doc: document });
    }
  }
  return freshState;
}

let cleanSseTimer = null;
let pendingCleanSseFlags = { refresh: false, includeOrch: false, includeEnv: false, updateSidebar: false };

function scheduleCleanSseRefresh(flags = {}) {
  ensureCleanShellState(state).tests.needsStatusRefresh = true;
  pendingCleanSseFlags = {
    refresh: pendingCleanSseFlags.refresh || Boolean(flags.refresh),
    includeOrch: pendingCleanSseFlags.includeOrch || Boolean(flags.includeOrch),
    includeEnv: pendingCleanSseFlags.includeEnv || Boolean(flags.includeEnv),
    updateSidebar: pendingCleanSseFlags.updateSidebar || Boolean(flags.updateSidebar),
  };
  if (cleanSseTimer) clearTimeout(cleanSseTimer);
  cleanSseTimer = setTimeout(() => {
    const snapFlags = { ...pendingCleanSseFlags };
    pendingCleanSseFlags = { refresh: false, includeOrch: false, includeEnv: false, updateSidebar: false };
    cleanSseTimer = null;
    void silentRefreshRepoAndState({ ...snapFlags, fromSse: true });
  }, 120);
}

const el = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (text !== undefined && text !== null) n.textContent = String(text);
  if (cls) n.className = cls;
  return n;
};

function appendRichInline(parent, text, doc = document) {
  const raw = String(text ?? '');
  if (!raw.includes('`') && !raw.includes('*')) {
    parent.append(doc.createTextNode(raw));
    return;
  }
  const tokens = raw.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|(?<!\*)\*[^*\n]+\*(?!\*))/g);
  for (const tok of tokens) {
    if (!tok) continue;
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length >= 2) {
      const c = doc.createElement('code');
      c.className = 'st-inline-code';
      c.textContent = tok.slice(1, -1);
      parent.append(c);
    } else if (tok.startsWith('**') && tok.endsWith('**') && tok.length >= 4) {
      const b = doc.createElement('strong');
      b.textContent = tok.slice(2, -2);
      parent.append(b);
    } else if (tok.startsWith('*') && tok.endsWith('*') && tok.length >= 3) {
      const i = doc.createElement('em');
      i.textContent = tok.slice(1, -1);
      parent.append(i);
    } else {
      parent.append(doc.createTextNode(tok));
    }
  }
}

const elRich = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) appendRichInline(n, text, document);
  return n;
};

function resolveStudioItemByPageId(pageId) {
  if (!pageId || !state.snap) return null;
  const items = [...(state.snap.reviewItems || []), ...(state.snap.nodes || [])];
  const raw = String(pageId).trim();
  const exactArticle = items.find(i => i.uid === `business_article:${raw}`);
  if (exactArticle) return exactArticle;
  const exactUid = items.find(i => i.uid === raw || i.target === raw);
  if (exactUid) return exactUid;
  const normalized = raw.replace(/^story-/i, '').toUpperCase();
  return items.find(i =>
    String(i.code || '').toUpperCase() === raw.toUpperCase()
    || String(i.code || '').toUpperCase() === normalized
    || String(i.uid || '').toLowerCase().endsWith(`:${raw.toLowerCase()}`),
  ) || null;
}

function qualifiedTarget(rawTarget, repoId = state.repoId) {
  if (!rawTarget) return '';
  if (String(rawTarget).startsWith('repo:')) return rawTarget;
  return repoId ? `repo:${repoId}:${rawTarget}` : rawTarget;
}

function getTargetAnnotations(rawTarget, repoId = state.repoId) {
  const q = qualifiedTarget(rawTarget, repoId);
  return state.annotations.filter(a => a.target === q);
}

function getEffectiveStatus(rawTarget, repoId = state.repoId) {
  const q = qualifiedTarget(rawTarget, repoId);
  const dec = state.decisions[q];
  const exp = dec?.status || 'pending';
  if (exp === 'approved' || exp === 'changes_requested' || exp === 'deferred') return exp;
  if (state.annotations.some(a => a.target === q && !a.resolved)) return 'reviewing';
  if (exp === 'reviewing') return 'reviewing';
  return 'pending';
}

function countRepoProgress(repo) {
  const prefix = `repo:${repo.id}:`;
  let approved = 0, reviewing = 0, changes = 0, deferred = 0;
  const targets = new Set();
  for (const k of Object.keys(state.decisions)) if (k.startsWith(prefix)) targets.add(k.slice(prefix.length));
  for (const a of state.annotations) if (a.target?.startsWith(prefix)) targets.add(a.target.slice(prefix.length));
  if (state.snap && state.snap.repoId === repo.id) {
    for (const item of state.snap.reviewItems || []) targets.add(item.target || item.uid);
  }
  for (const raw of targets) {
    const s = getEffectiveStatus(raw, repo.id);
    if (s === 'approved') approved++;
    else if (s === 'reviewing') reviewing++;
    else if (s === 'changes_requested') changes++;
    else if (s === 'deferred') deferred++;
  }
  const cached = state.repoCountsCache?.get(repo.id);
  const total = state.snap?.repoId === repo.id
    ? (state.snap.reviewItems?.length || repo.reviewableCount || targets.size)
    : (cached?.reviewableCount ?? Math.max(repo.reviewableCount || 0, targets.size));
  return { approved, reviewing, changes, deferred, decided: approved + changes + deferred, total };
}

let csrfMutexChain = Promise.resolve();

function runWithCsrfMutex(taskFn) {
  const next = csrfMutexChain.then(taskFn, taskFn);
  csrfMutexChain = next.catch(() => {});
  return next;
}

async function fetchFreshCsrfTokenLocked() {
  try {
    const res = await fetch('/api/studio/driver/csrf', {
      cache: 'no-store',
      headers: { 'X-Studio-Request': '1' },
    });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data?.token || data?.csrfToken) {
        state.csrfToken = data.token || data.csrfToken;
        return state.csrfToken;
      }
    }
  } catch {}
  try {
    const envRes = await fetch('/api/studio/env', { cache: 'no-store' }).then(r => r.json()).catch(() => null);
    if (envRes) {
      state.env = envRes;
      state.envState = envRes;
      state.appStatus = envRes.appInstallStatus || state.appStatus;
      if (envRes.csrfToken) {
        state.csrfToken = envRes.csrfToken;
        return state.csrfToken;
      }
    }
  } catch {}
  return state.csrfToken || '';
}

function injectCsrfIntoRequestOptions(rawOptions, token) {
  const opts = { ...(rawOptions || {}) };
  const headers = new Headers(opts.headers || {});
  headers.set('X-Studio-Request', '1');
  if (token) headers.set('X-Studio-Csrf-Token', token);
  if (typeof opts.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  let body = opts.body;
  if (typeof body === 'string' && token) {
    try {
      const parsed = JSON.parse(body);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        parsed.csrfToken = token;
        body = JSON.stringify(parsed);
      }
    } catch {}
  }
  opts.headers = headers;
  opts.body = body;
  return opts;
}

async function lockedMutationFetch(url, options = {}) {
  return runWithCsrfMutex(async () => {
    const token = state.csrfToken || await fetchFreshCsrfTokenLocked();
    let res = await fetch(url, injectCsrfIntoRequestOptions(options, token));
    let payload = null;
    try {
      payload = await res.clone().json();
      if (payload?.nextCsrfToken || payload?.csrfToken) {
        state.csrfToken = payload.nextCsrfToken || payload.csrfToken;
      }
    } catch {}

    const isInvalidCsrf = res.status === 403 && (
      payload?.code === 'INVALID_CSRF_TOKEN'
      || String(payload?.error || payload?.message || '').includes('CSRF')
    );
    if (isInvalidCsrf) {
      const freshToken = await fetchFreshCsrfTokenLocked();
      res = await fetch(url, injectCsrfIntoRequestOptions(options, freshToken));
      try {
        const retryPayload = await res.clone().json();
        if (retryPayload?.nextCsrfToken || retryPayload?.csrfToken) {
          state.csrfToken = retryPayload.nextCsrfToken || retryPayload.csrfToken;
        }
      } catch {}
    }
    return res;
  });
}

async function apiJson(url, options = {}) {
  const method = String(options?.method || 'GET').toUpperCase();
  const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
  const res = isMutation
    ? await lockedMutationFetch(url, options)
    : await fetch(url, options);
  const data = await res.json();
  if (!res.ok || data.ok === false) {
    const err = new Error(data?.error || data?.message || `请求失败 (${res.status})`);
    err.status = res.status;
    if (data?.code) err.code = data.code;
    err.payload = data;
    throw err;
  }
  return data;
}

function formatDurationMs(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (min < 60) return `${min}m ${String(remSec).padStart(2, '0')}s`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m`;
}

function formatIsoShort(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function closeRepoPopover() {
  const pop = document.getElementById('st-repo-popover');
  const trig = document.getElementById('st-repo-trigger');
  if (pop) pop.hidden = true;
  if (trig) trig.setAttribute('aria-expanded', 'false');
}

let toastTimer = null;
function showStudioToast(message, { tone = 'emerald', actionLabel = null, onAction = null, durationMs = 6000, dismissible = true } = {}) {
  const host = document.getElementById('st-toast-host');
  if (!host) return;
  if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
  host.replaceChildren();
  const toneCls = tone === 'warn'
    ? ' is-warn'
    : (tone === 'error' ? ' is-error' : (tone === 'zinc' ? ' is-zinc' : ''));
  const bar = el('div', null, `st-toast st-toast-bar${toneCls}`);
  const left = el('div', null, 'st-graph-controls');
  left.append(el('span', message));
  if (actionLabel && typeof onAction === 'function') {
    const act = el('button', actionLabel, 'st-btn st-toast-action-btn');
    act.type = 'button';
    act.addEventListener('click', async () => {
      host.replaceChildren();
      await onAction();
    });
    left.append(act);
  }
  bar.append(left);
  if (dismissible !== false && durationMs === 0) {
    const closeBtn = el('button', '关闭', 'st-btn st-toast-action-btn');
    closeBtn.type = 'button';
    closeBtn.style.height = '26px';
    closeBtn.addEventListener('click', () => host.replaceChildren());
    bar.append(closeBtn);
  }
  host.append(bar);
  if (durationMs > 0) {
    toastTimer = setTimeout(() => { host.replaceChildren(); toastTimer = null; }, durationMs);
  }
}

function mapExplicitEngineCliName(rawHostId) {
  const clean = String(rawHostId || '').trim().toLowerCase();
  if (!clean || clean === 'auto') return '';
  if (clean.includes('claude')) return 'Claude Code';
  if (clean.includes('codex')) return 'Codex';
  if (clean.includes('kimi')) return 'Kimi Code';
  if (clean.includes('deepseek') || clean === 'dsh') return 'DSH';
  if (clean.includes('antigravity') || clean === 'agy') return 'Antigravity';
  return String(rawHostId);
}

function resolveEnvPillEngineText(envData) {
  if (!envData) return '检测中…';
  const pre = envData.preEntryReadiness || null;
  const preReady = Array.isArray(pre?.availableCliHosts) ? pre.availableCliHosts.filter(h => h && (h.hostId || h.id)) : [];
  const hosts = Array.isArray(pre?.cliHosts) && pre.cliHosts.length > 0
    ? pre.cliHosts
    : (Array.isArray(envData.availableHosts) ? envData.availableHosts : []);
  const readyCliHosts = preReady.length > 0
    ? preReady
    : hosts.filter(h => h && (h.available || h.ready));
  const preferred = envData.preferredHostId || 'auto';
  const effective = envData.effectiveHostId || null;
  const firstReadyCli = readyCliHosts[0] || null;
  const firstReadyCliId = firstReadyCli ? (firstReadyCli.hostId || firstReadyCli.id) : null;
  const activeId = (effective && effective !== 'auto') ? effective : firstReadyCliId;

  if (preferred === 'auto') {
    if (activeId) {
      return `自动 (${mapExplicitEngineCliName(activeId) || activeId})`;
    }
    return '未检测到 CLI';
  }
  const explicitLabel = mapExplicitEngineCliName(preferred);
  const preferredReady = readyCliHosts.some(h => (h?.hostId || h?.id) === preferred);
  if (!activeId && !preferredReady && pre?.hasAvailableCli === false) {
    return '未检测到 CLI';
  }
  return explicitLabel || (activeId ? mapExplicitEngineCliName(activeId) : '未检测到 CLI');
}

function renderEnvPill() {
  const pillBtn = typeof document !== 'undefined' ? document.getElementById('studioEnvPillBtn') : null;
  if (!pillBtn) return;
  const curRepo = state.repos.find(r => r.id === state.repoId);
  const activeName = curRepo ? (curRepo.displayName || curRepo.name) : '未发现受管仓库';
  const envData = state.env || state.envState || null;
  const effectiveEnv = envData
    ? { ...envData, activeProjectName: curRepo ? activeName : (envData.activeProjectName || activeName) }
    : { activeProjectName: activeName };
  const explicitEngineName = resolveEnvPillEngineText(envData);
  const isCopyWritable = isCleanShellActive() && state.snap?.configStatus === 'unconfigured';
  const writableBool = (effectiveEnv.writable ?? state.writable) !== false;
  const rwLabel = writableBool ? (isCopyWritable ? '副本可写' : '可写') : '只读';
  const fullRwTitle = writableBool
    ? (isCopyWritable ? '原目录只读（独立副本可编辑）' : '可写')
    : '只读';

  pillBtn.style.position = '';
  pillBtn.replaceChildren();

  const srProj = el('span', `${activeName} | `, 'st-sr-only');
  const railIconWrap = el('span', null, 'st-rail-icon st-env-rail-icon');
  railIconWrap.setAttribute('aria-hidden', 'true');
  const svgNs = 'http://www.w3.org/2000/svg';
  const railSvg = document.createElementNS(svgNs, 'svg');
  railSvg.setAttribute('width', '15');
  railSvg.setAttribute('height', '15');
  railSvg.setAttribute('viewBox', '0 0 24 24');
  railSvg.setAttribute('fill', 'none');
  railSvg.setAttribute('stroke', 'currentColor');
  railSvg.setAttribute('stroke-width', '1.6');
  railSvg.setAttribute('stroke-linecap', 'round');
  railSvg.setAttribute('stroke-linejoin', 'round');
  railSvg.setAttribute('aria-hidden', 'true');
  for (const [tag, attrs] of [
    ['line', { x1: '4', y1: '7', x2: '10', y2: '7' }],
    ['circle', { cx: '13', cy: '7', r: '2.5' }],
    ['line', { x1: '16', y1: '7', x2: '20', y2: '7' }],
    ['line', { x1: '4', y1: '17', x2: '8', y2: '17' }],
    ['circle', { cx: '11', cy: '17', r: '2.5' }],
    ['line', { x1: '14', y1: '17', x2: '20', y2: '17' }],
  ]) {
    const shape = document.createElementNS(svgNs, tag);
    for (const [k, v] of Object.entries(attrs)) shape.setAttribute(k, v);
    railSvg.append(shape);
  }
  const railDot = el('span', null, 'st-env-dot');
  railIconWrap.append(railSvg, railDot);

  const topRow = el('span', null, 'st-env-pill-top');
  const titleEl = el('span', null, 'st-env-pill-title');
  titleEl.append(el('span', null, 'st-env-dot'), el('span', '执行引擎：'));
  const actionsEl = el('span', null, 'st-env-pill-actions');

  const rwSeg = el('span', rwLabel, 'st-env-pill-seg is-rw');
  rwSeg.title = fullRwTitle;

  const switchSeg = el('span', '切换 ▾', 'st-env-pill-seg is-switch');
  actionsEl.append(rwSeg, switchSeg);
  topRow.append(titleEl, actionsEl);

  const curSecTier = state.navState?.securityTier === 'intranet' ? 'intranet' : 'public';
  const tierLabel = curSecTier === 'intranet' ? '内网直连' : '公网自动脱敏';
  const tierSeg = el('span', tierLabel, `st-env-pill-seg is-tier is-${curSecTier}`);
  tierSeg.setAttribute('data-testid', 'env-pill-tier-badge');
  tierSeg.title = curSecTier === 'intranet' ? '数据不出内网（直连私密模型）' : '外发公网前自动识别并脱敏替换';

  const engineEl = el('span', explicitEngineName, 'st-env-pill-engine');
  engineEl.title = `执行引擎：${explicitEngineName}`;

  const bottomRow = el('span', null, 'st-env-pill-bottom');
  bottomRow.append(engineEl, tierSeg);

  pillBtn.append(srProj, railIconWrap, topRow, bottomRow);
  pillBtn.title = `${activeName} | 执行引擎：${explicitEngineName} | ${tierLabel} | ${fullRwTitle} (⌘,)`;
  pillBtn.setAttribute('aria-expanded', String(Boolean(state.envPopoverOpen)));
  const collapsedBtn = typeof document !== 'undefined' ? document.getElementById('sidebarCollapsedEnvBtn') : null;
  if (collapsedBtn) {
    collapsedBtn.title = `${activeName} | 执行引擎：${explicitEngineName} | ${tierLabel} | ${fullRwTitle} (⌘,)`;
    collapsedBtn.setAttribute('aria-expanded', String(Boolean(state.envPopoverOpen)));
  }
  const warnMsg = computeEnvRailWarning();
  const hasHealthy = Boolean(envData) && !warnMsg;
  pillBtn.classList?.toggle?.('is-warning', Boolean(warnMsg));
  pillBtn.classList?.toggle?.('is-healthy', hasHealthy);
  pillBtn.dataset.envHealth = warnMsg ? 'warning' : (hasHealthy ? 'healthy' : 'unknown');
}

function renderTopContextBars() {
  renderEnvPill();
  syncFirstRunOnboardingBar();
  syncDevModeReturnBar();
  const copyBanner = document.getElementById('workspaceCopyBanner');
  if (copyBanner) {
    const showIsolation = Boolean(
      state.bootLoaded
      && state.cleanTab !== 'guide'
      && (isDemoMode || state.snap?.configStatus === 'unconfigured'),
    );
    copyBanner.hidden = !showIsolation;
    copyBanner.classList.toggle('hidden', !showIsolation);
  }
  const roBar = document.getElementById('st-readonly-bar');
  if (!roBar) return;
  const nav = state.navState;
  const isLocked = nav?.consumerLockMode === 'locked_consumer';
  const isColleague = Boolean(nav && (nav.entryRole === 'colleague' || nav.previewRole === 'colleague'));
  const canExitColleaguePreview = Boolean(
    nav
    && nav.previewRole === 'colleague'
    && nav.entryRole !== 'colleague'
    && !isLocked,
  );
  if (!state.writable) {
    roBar.classList.remove('is-colleague-info');
    roBar.replaceChildren(el('span', '当前工作台处于只读浏览模式（--readonly）：审批签收、批注写入与添加日志来源操作已禁用，可正常浏览图谱、检索与查看汇总。'));
    roBar.hidden = false;
  } else if (isLocked) {
    roBar.classList.add('is-colleague-info');
    roBar.replaceChildren(el('span', '当前处于同事使用模式（只读锁定）：仅可运行已发布正式工具或导出脱敏反馈，不会修改任何规则与配置。'));
    roBar.hidden = false;
  } else if (isColleague) {
    roBar.classList.add('is-colleague-info');
    const nodes = [
      el('span', '当前处于同事使用模式（只读保护）：仅可运行已发布工具，不会修改任何规则或配置。'),
    ];
    if (canExitColleaguePreview) {
      const exitBtn = el('button', '退出同事预览', 'st-btn st-btn-xs');
      exitBtn.type = 'button';
      exitBtn.setAttribute('data-testid', 'readonly-exit-colleague-preview-btn');
      exitBtn.addEventListener('click', () => {
        if (!state.navState || state.navState.entryRole === 'colleague' || state.navState.consumerLockMode === 'locked_consumer') return;
        state.navState.previewRole = 'author';
        if (isCleanShellActive()) {
          state.cleanTab = 'dialogue';
          syncCleanModuleTabs();
        }
        renderTriView();
      });
      nodes.push(exitBtn);
    }
    roBar.replaceChildren(...nodes);
    roBar.hidden = false;
  } else {
    roBar.classList.remove('is-colleague-info');
    roBar.hidden = true;
  }
}

function updateTopbarSummary() {
  const curRepo = state.repos.find(r => r.id === state.repoId);
  const isSynchronizing = Boolean(
    !state.bootLoaded
    || (curRepo && (!state.snap || state.snap.repoId !== curRepo.id)),
  );
  document.getElementById('st-current-repo-name').textContent = isSynchronizing
    ? '同步中…'
    : (curRepo ? (curRepo.displayName || curRepo.name) : '未发现受管仓库');

  const editMetaBtn = document.getElementById('st-edit-repo-meta-btn');
  if (editMetaBtn) editMetaBtn.hidden = !curRepo || isSynchronizing;

  const rolePair = document.getElementById('st-role-pair');
  const roleBadge = document.getElementById('st-repo-role-badge');
  const roleInfoSlot = document.getElementById('st-role-info-slot');
  if (rolePair && roleBadge && curRepo && !isSynchronizing) {
    const isUnconf = state.snap?.configStatus === 'unconfigured';
    const rRole = isUnconf ? 'unconfigured' : (curRepo.repoRole || 'standalone');
    if (isCleanShellActive()) {
      const cleanRoleLabel = isUnconf
        ? '待梳理本地目录'
        : (rRole === 'portfolio' ? '总规划项目' : (rRole === 'subproject' ? '子技能项目' : '技能项目'));
      roleBadge.textContent = cleanRoleLabel;
      roleBadge.title = GLOSSARY[`role:${rRole}`]?.short || curRepo.repoRoleLabel || cleanRoleLabel;
    } else {
      roleBadge.textContent = isUnconf ? '待收编本地目录' : (curRepo.repoRoleLabel || '单项目仓');
      roleBadge.title = GLOSSARY[`role:${rRole}`]?.short || '';
    }
    roleBadge.className = `st-badge ${isUnconf || rRole === 'portfolio' ? 'st-badge-amber' : (rRole === 'subproject' ? 'st-badge-emerald' : 'st-badge-zinc')}`;
    if (roleInfoSlot) {
      roleInfoSlot.replaceChildren();
    }
    rolePair.hidden = false;
  } else if (rolePair) {
    rolePair.hidden = true;
  }

  const lockBadge = document.getElementById('st-repo-lock-badge');
  const lockInfoSlot = document.getElementById('st-lock-info-slot');
  const clearLockActionAttrs = () => {
    lockBadge.removeAttribute('role');
    lockBadge.removeAttribute('tabindex');
    lockBadge.removeAttribute('data-testid');
  };
  if (isSynchronizing) {
    clearLockActionAttrs();
    lockBadge.textContent = '同步中…';
    lockBadge.className = 'st-badge st-badge-zinc';
    lockBadge.title = '';
  } else if (state.repos.length === 0) {
    clearLockActionAttrs();
    lockBadge.textContent = '空工作区';
    lockBadge.className = 'st-badge st-badge-zinc';
    lockBadge.title = '';
  } else if (state.snap?.configStatus === 'unconfigured') {
    lockBadge.textContent = '待初始化追溯配置';
    lockBadge.className = 'st-badge st-badge-amber is-action-badge';
    lockBadge.setAttribute('role', 'button');
    lockBadge.tabIndex = 0;
    lockBadge.setAttribute('data-testid', 'topbar-init-trace-badge');
    lockBadge.title = '当前为尚未创建追溯配置的本地目录，点击前往初始化配置（原目录保持只读）';
  } else if (state.snap?.versionLock) {
    clearLockActionAttrs();
    const vl = state.snap.versionLock;
    const rawLockLabel = stripUiEmoji(vl.badgeLabel || '');
    if (isCleanShellActive()) {
      if (vl.status === 'fresh') {
        lockBadge.replaceChildren(createStatusDotNode(document, 'emerald'), el('span', '版本已对齐'));
      } else if (vl.status === 'stale' || Number(vl.issueCount || 0) > 0) {
        lockBadge.replaceChildren(createStatusDotNode(document, 'amber'), el('span', `待同步对齐 (${Number(vl.issueCount || 0)})`));
      } else {
        lockBadge.textContent = rawLockLabel || '待核实';
      }
      lockBadge.title = [rawLockLabel, GLOSSARY.versionLock?.short].filter(Boolean).join(' | ');
    } else {
      lockBadge.textContent = rawLockLabel || vl.badgeLabel;
      lockBadge.title = [rawLockLabel, GLOSSARY.versionLock?.short].filter(Boolean).join(' | ');
    }
    lockBadge.className = `st-badge st-badge-${vl.badgeTone || 'zinc'}`;
  } else if (curRepo) {
    clearLockActionAttrs();
    const curVlLabel = stripUiEmoji(curRepo.versionLockLabel || '') || '待核实';
    lockBadge.textContent = curVlLabel;
    lockBadge.className = 'st-badge st-badge-zinc';
    lockBadge.title = curVlLabel;
  }
  if (lockInfoSlot) {
    lockInfoSlot.replaceChildren();
  }

  const pText = document.getElementById('st-progress-text');
  const pCap = document.getElementById('st-progress-capsule');
  const pPair = document.getElementById('st-progress-pair');
  if (isSynchronizing) {
    const syncStr = '审阅进度：同步中…';
    pText.textContent = syncStr;
    if (pCap) pCap.title = syncStr;
    if (pPair) pPair.hidden = isCleanShellActive() || !curRepo;
  } else if (curRepo) {
    const p = countRepoProgress(curRepo);
    const summaryStr = (isCleanShellActive() && p.approved === 0 && p.changes === 0)
      ? `审阅：待开始 (0/${p.total})`
      : `审阅：已通过 ${p.approved}/${p.total}${p.changes > 0 ? ` | 需改 ${p.changes}` : ''}`;
    const fullDetailStr = `审阅进度：已通过 ${p.approved} | 审阅中 ${p.reviewing} | 需修改 ${p.changes} | 暂缓 ${p.deferred} / 共 ${p.total} 项`;
    pText.textContent = summaryStr;
    if (pCap) pCap.title = `${fullDetailStr}；点击展开全部受管仓库汇总验收单`;
    if (pPair) pPair.hidden = isCleanShellActive() && p.total === 0;
  } else {
    const emptyStr = isCleanShellActive() ? '审阅：待开始 (0/0)' : '审阅：已通过 0/0';
    const fullEmptyStr = '审阅进度：已通过 0 | 审阅中 0 | 需修改 0 | 暂缓 0 / 共 0 项';
    pText.textContent = emptyStr;
    if (pCap) pCap.title = `${fullEmptyStr}；点击展开全部受管仓库汇总验收单`;
    if (pPair) pPair.hidden = isCleanShellActive();
  }
  const progInfoSlot = document.getElementById('st-progress-info-slot');
  if (progInfoSlot) {
    progInfoSlot.replaceChildren();
  }
  renderEnvPill();
}

function sanitizeSidebarLabel(text) {
  return String(text ?? '')
    .replaceAll('\u00b7', ' / ')
    .replace(/\bYAML\b/gi, '配置')
    .replace(/\bJSON\b/gi, '数据')
    .replace(/\bSchema\b/gi, '结构规范')
    .replace(/\bAST\b/gi, '语法树')
    .replace(/\brootDigest\b/gi, '项目摘要')
    .replace(/\bverifiedReleaseId\b/gi, '线上版本')
    .replace(/技能[组]/g, '技能族');
}

async function applyEcosystemUpdate(nextEco, preferRepoId = null) {
  state.repos = nextEco?.repos || [];
  const keepId = preferRepoId && state.repos.some(r => r.id === preferRepoId)
    ? preferRepoId
    : (state.repos.some(r => r.id === state.repoId) ? state.repoId : (nextEco?.primaryRepoId || state.repos[0]?.id || null));
  if (keepId) await selectRepo(keepId, { skipRender: true });
  else {
    state.repoId = null;
    state.snap = null;
    state.alignment = null;
    updateTopbarSummary();
  }
  renderV8Sidebar();
  if (isCleanShellActive()) {
    if (state.repoId) {
      void fetchRealOrchestration(state.repoId, { force: true }).then(() => renderCleanShell()).catch(() => {});
    }
    renderCleanShell();
  } else if (state.navState?.activeScenario === 'real_project') {
    if (state.repoId) void fetchRealOrchestration(state.repoId, { force: true }).then(() => renderTriView()).catch(() => {});
    renderTriView();
  } else {
    renderActiveTab();
  }
}

function openAddRepoModal(opts = {}) {
  const allowUnconfigured = Boolean(opts && typeof opts === 'object' && !('target' in opts) && opts.allowUnconfigured);
  const nav = state.navState;
  if (
    !state.writable
    || nav?.consumerLockMode === 'locked_consumer'
    || nav?.entryRole === 'colleague'
    || nav?.previewRole === 'colleague'
  ) {
    showStudioToast('当前处于只读或受限使用模式，无法添加本地项目。', { tone: 'warn' });
    return;
  }
  closeRepoPopover();
  document.getElementById('st-repo-modal')?.remove();
  const backdrop = el('div', null, 'st-modal-backdrop');
  backdrop.id = 'st-repo-modal';
  const modal = el('div', null, 'st-card st-modal');
  const head = el('div', null, 'st-repo-opt-head');
  head.append(el('h3', allowUnconfigured ? '打开并接入本地真实项目目录' : '＋ 添加受管本地项目', ''), (() => {
    const x = el('button', '关闭', 'st-btn');
    x.type = 'button';
    x.addEventListener('click', () => backdrop.remove());
    return x;
  })());
  head.firstChild.style.margin = '0';

  const descText = allowUnconfigured
    ? '输入本地项目或业务数据文件夹路径，支持已建链仓库或普通业务文件夹（如工单分析目录），全程只读登记在工作台外部运行目录，绝不改动原文件夹内容。'
    : '输入包含 artifact-graph.config.yaml 的本地仓库目录路径（相对当前启动目录或绝对路径均可）。所有登记仅保存在当前工作区配置文件中，不修改目标项目。';
  const desc = el('p', descText, 'st-muted-xs');
  const mkField = (lbl, ph, val = '', req = false) => {
    const box = el('label', null, 'st-field');
    box.append(el('span', lbl, 'st-field-label'));
    const inp = el('input', null, 'st-input');
    inp.value = val;
    inp.placeholder = ph;
    inp.required = req;
    box.append(inp);
    return { box, inp };
  };
  const fPath = mkField(
    allowUnconfigured ? '本地项目或业务目录路径 *' : '本地仓库路径 *',
    allowUnconfigured ? '例如：../another-skill-repo 或业务数据文件夹绝对路径' : '例如：../another-skill-repo 或本地绝对路径',
    '',
    true,
  );
  fPath.inp.setAttribute('data-testid', 'repo-modal-path-input');
  const fTitle = mkField(
    '自定义显示名称（可选）',
    allowUnconfigured ? '留空则自动采用项目配置或目录名称' : '留空则自动采用 package.json / .studio-workspace.json 名称',
    '',
  );
  fTitle.inp.setAttribute('data-testid', 'repo-modal-title-input');
  const fGroup = mkField('所属分组标签（可选）', '例如：我的技能域（留空则自动按父目录分组）', '');
  const fDesc = mkField(
    '自定义项目说明（可选）',
    allowUnconfigured ? '留空则自动读取项目说明或目录概要' : '留空则自动读取 package.json#description 或 README.md 首段',
    '',
  );
  const errEl = el('div', '', 'st-guard-error');
  errEl.hidden = true;

  const actions = el('div', null, 'st-graph-controls');
  actions.style.justifyContent = 'flex-end';
  const cancelBtn = el('button', '取消', 'st-btn');
  cancelBtn.type = 'button';
  cancelBtn.addEventListener('click', () => backdrop.remove());
  const submitLabel = allowUnconfigured ? '打开并接入工作台' : '确认添加并接入工作台';
  const submitBtn = el('button', submitLabel, 'st-btn st-btn-primary');
  submitBtn.type = 'button';
  submitBtn.setAttribute('data-testid', 'repo-modal-submit-btn');
  submitBtn.addEventListener('click', async () => {
    errEl.hidden = true;
    if (!fPath.inp.value.trim()) {
      errEl.textContent = '请填写要接入的本地目录路径。';
      errEl.hidden = false;
      fPath.inp.focus();
      return;
    }
    submitBtn.disabled = true;
    submitBtn.textContent = '接入中…';
    try {
      const res = await apiJson('/api/studio/repos/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repoPath: fPath.inp.value.trim(),
          title: fTitle.inp.value.trim(),
          groupLabel: fGroup.inp.value.trim(),
          description: fDesc.inp.value.trim(),
          ...(allowUnconfigured ? { allowUnconfigured: true } : {}),
        }),
      });
      backdrop.remove();
      await applyEcosystemUpdate(res.ecosystem, res.addedRepoId);
      if (isCleanShellActive() && res.addedRepoId) {
        await selectCleanRepo(res.addedRepoId, { preferredTab: 'dialogue' });
      } else if (allowUnconfigured && res.addedRepoId) {
        await openRealProjectInStudio(res.addedRepoId);
      }
      showStudioToast('已零侵入接入本地目录（原文件夹保持只读零改动，工作状态独立保存在本机工作台副本中）', { tone: 'emerald' });
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
      submitBtn.disabled = false;
      submitBtn.textContent = submitLabel;
    }
  });
  actions.append(cancelBtn, submitBtn);
  modal.append(head, desc, fPath.box, fTitle.box, fGroup.box, fDesc.box, errEl, actions);
  backdrop.append(modal);
  backdrop.addEventListener('click', ev => { if (ev.target === backdrop) backdrop.remove(); });
  document.body.append(backdrop);
  fPath.inp.focus();
}

function openRepoMetaModal(repo) {
  if (!repo) return;
  closeRepoPopover();
  document.getElementById('st-repo-modal')?.remove();
  const backdrop = el('div', null, 'st-modal-backdrop');
  backdrop.id = 'st-repo-modal';
  const modal = el('div', null, 'st-card st-modal');
  const head = el('div', null, 'st-repo-opt-head');
  const leftHead = el('div', null, 'st-graph-controls');
  const metaH3 = el('h3', `项目说明与来源：${repo.displayName || repo.name}`, '');
  metaH3.title = GLOSSARY['repo:provenance']?.short || '';
  leftHead.append(metaH3);
  leftHead.firstChild.style.margin = '0';
  const closeX = el('button', '关闭', 'st-btn');
  closeX.type = 'button';
  closeX.addEventListener('click', () => backdrop.remove());
  head.append(leftHead, closeX);

  const srcBox = el('div', null, 'st-provenance-list');
  const sources = repo.metaSources || [];
  if (sources.length) {
    for (const s of sources) {
      const row = el('div', null, 'st-provenance-card');
      row.append(
        el('span', `${s.field}：${s.sourceFile}`, 'st-tabular'),
        el('span', s.active ? '当前生效' : '备选来源', `st-badge ${s.active ? 'st-badge-emerald' : 'st-badge-zinc'}`),
      );
      srcBox.append(row);
    }
  } else {
    srcBox.append(el('p', '当前使用仓库目录默认名称，可在下方补全中文说明。', 'st-muted-xs'));
  }

  if (repo.foundationAlignment) {
    const fa = repo.foundationAlignment;
    const faRow = el('div', null, 'st-provenance-card');
    const detailTxt = (fa.laggingPackages || []).length > 0
      ? fa.laggingPackages.map(p => `${p.name} ${p.current} → ${p.target}`).join('；')
      : fa.headline;
    const leftMeta = el('div');
    const tierDisplay = repo.repoRole === 'portfolio' ? '高阶规划仓' : (fa.repoTierLabel || '业务仓');
    leftMeta.append(
      el('div', `${tierDisplay} | ${detailTxt}`, 'st-tabular'),
      el('div', `分层来源：${fa.repoTierSource || '默认'}`, 'st-muted-xs'),
    );
    faRow.append(leftMeta, createStatusBadgeNode(document, fa.badgeLabel || '底座对齐状态', fa.badgeTone || 'zinc'));
    srcBox.append(faRow);
  }

  const mkField = (lbl, val, ph) => {
    const box = el('label', null, 'st-field');
    box.append(el('span', lbl, 'st-field-label'));
    const inp = el('input', null, 'st-input');
    inp.value = val || '';
    inp.placeholder = ph;
    inp.disabled = !state.writable;
    box.append(inp);
    return { box, inp };
  };
  const fTitle = mkField('显示名称（自定义覆写）', repo.hasCustomMeta ? repo.displayName : '', `默认：${repo.originalName || repo.name}`);
  const fGroup = mkField('所属分组标签', repo.hasCustomMeta ? repo.groupLabel : '', `默认：${repo.originalGroupLabel || repo.groupLabel}`);
  const fDesc = mkField('项目一句话说明', repo.description || '', repo.originalDescription || '填写中文项目定位或职责说明…');
  const errEl = el('div', '', 'st-guard-error');
  errEl.hidden = true;

  const actions = el('div', null, 'st-repo-opt-head');
  const leftOps = el('div', null, 'st-graph-controls');
  if (state.repos.length > 1) {
    let confirmPending = false;
    const rmBtn = el('button', '从列表移除该项目', 'st-btn');
    rmBtn.type = 'button';
    rmBtn.disabled = !state.writable;
    rmBtn.addEventListener('click', async () => {
      if (!confirmPending) {
        confirmPending = true;
        rmBtn.textContent = '再次点击确认移除';
        rmBtn.classList.add('st-btn-amber');
        setTimeout(() => {
          confirmPending = false;
          rmBtn.textContent = '从列表移除该项目';
          rmBtn.classList.remove('st-btn-amber');
        }, 4000);
        return;
      }
      try {
        const res = await apiJson('/api/studio/repos/unregister', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ repoId: repo.id }),
        });
        backdrop.remove();
        await applyEcosystemUpdate(res.ecosystem);
        showStudioToast(`已从当前工作台视图移除「${repo.name}」（未删除磁盘文件）`, { tone: 'emerald' });
      } catch (err) {
        errEl.textContent = err.message;
        errEl.hidden = false;
      }
    });
    leftOps.append(rmBtn);
  }
  const rightOps = el('div', null, 'st-graph-controls');
  if (repo.hasCustomMeta) {
    const resetBtn = el('button', '恢复默认来源', 'st-btn');
    resetBtn.type = 'button';
    resetBtn.disabled = !state.writable;
    resetBtn.addEventListener('click', async () => {
      const res = await apiJson('/api/studio/repos/meta', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoId: repo.id, reset: true }),
      });
      backdrop.remove();
      await applyEcosystemUpdate(res.ecosystem, repo.id);
      showStudioToast('已恢复读取仓库原始名称与说明', { tone: 'emerald' });
    });
    rightOps.append(resetBtn);
  }
  const saveBtn = el('button', '保存自定义说明', 'st-btn st-btn-primary');
  saveBtn.type = 'button';
  saveBtn.disabled = !state.writable;
  saveBtn.addEventListener('click', async () => {
    errEl.hidden = true;
    try {
      const res = await apiJson('/api/studio/repos/meta', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repoId: repo.id,
          title: fTitle.inp.value.trim(),
          groupLabel: fGroup.inp.value.trim(),
          description: fDesc.inp.value.trim(),
        }),
      });
      backdrop.remove();
      await applyEcosystemUpdate(res.ecosystem, repo.id);
      showStudioToast('已保存项目自定义说明（独立保存在本机工作台副本，不修改受审仓库源码）', { tone: 'emerald' });
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
    }
  });
  rightOps.append(saveBtn);
  actions.append(leftOps, rightOps);
  modal.append(head, el('div', '以下信息来源由服务端真实探测生成，不修改受审仓库源码：', 'st-muted-xs'), srcBox, fTitle.box, fGroup.box, fDesc.box, errEl, actions);
  backdrop.append(modal);
  backdrop.addEventListener('click', ev => { if (ev.target === backdrop) backdrop.remove(); });
  document.body.append(backdrop);
}

function renderRepoPopover() {
  const popTop = document.querySelector('#st-repo-popover .st-repo-pop-top');
  if (popTop && !document.getElementById('st-repo-popover-close-btn')) {
    const closePopBtn = el('button', '关闭', 'st-btn st-btn-xs');
    closePopBtn.type = 'button';
    closePopBtn.id = 'st-repo-popover-close-btn';
    closePopBtn.title = '关闭项目切换弹窗 (Esc)';
    closePopBtn.setAttribute('aria-label', '关闭项目切换弹窗');
    closePopBtn.addEventListener('click', ev => {
      ev.stopPropagation();
      closeRepoPopover();
    });
    popTop.append(closePopBtn);
  }
  const host = document.getElementById('st-repo-groups');
  const q = (document.getElementById('st-repo-search').value || '').trim().toLowerCase();
  host.replaceChildren();
  const filtered = state.repos.filter(r => !q || `${r.name} ${r.displayName || ''} ${r.groupLabel} ${r.repoRoleLabel || ''} ${r.description}`.toLowerCase().includes(q));
  const byGroup = new Map();
  for (const r of filtered) {
    if (!byGroup.has(r.groupLabel)) byGroup.set(r.groupLabel, []);
    byGroup.get(r.groupLabel).push(r);
  }
  if (!filtered.length) {
    host.append(el('p', '当前搜索条件下暂无匹配项目，可点右上角「＋ 添加本地项目」接入新仓库。', 'st-muted-xs'));
    return;
  }
  for (const [gLabel, list] of byGroup.entries()) {
    host.append(el('div', `${gLabel} (${list.length})`, 'st-repo-group-title'));
    for (const r of list) {
      const p = countRepoProgress(r);
      const row = el('div', null, `st-repo-item-row${r.id === state.repoId ? ' is-selected' : ''}`);
      row.dataset.repoId = r.id;
      const btn = el('button', null, 'st-repo-item-btn');
      btn.type = 'button';
      btn.dataset.repoId = r.id;
      const head = el('div', null, 'st-repo-opt-head');
      const roleTone = r.repoRole === 'portfolio' ? 'st-badge-amber' : (r.repoRole === 'subproject' ? 'st-badge-emerald' : 'st-badge-zinc');
      const repoHumanTitle = r.displayName || r.title || r.name;
      const briefNode = renderEntityBrief(document, {
        title: repoHumanTitle,
        summary: r.description,
        code: r.name !== repoHumanTitle ? r.name : '',
        typeLabel: r.isExtraRepo ? '已手动接入' : '',
      }, { compact: true, showPath: false, maxSummaryChars: 86 });
      const badges = el('div', null, 'st-graph-controls');
      badges.append(el('span', r.repoRoleLabel || '单项目仓', `st-badge ${roleTone}`), el('span', `已审 ${p.decided}/${p.total}`, 'st-badge st-badge-indigo'));
      if (r.foundationAlignment && ['support_lagging', 'business_optional_upgrade'].includes(r.foundationAlignment.status)) {
        badges.append(createStatusBadgeNode(document, r.foundationAlignment.badgeLabel, r.foundationAlignment.badgeTone || 'zinc'));
      }
      head.append(briefNode, badges);

      const foot = el('div', null, 'st-repo-opt-head');
      const metrics = el('div', null, 'st-repo-opt-metrics');
      const cachedCounts = state.repoCountsCache?.get(r.id);
      const graphNodes = cachedCounts?.nodeCount ?? r.nodeCount ?? 0;
      metrics.append(
        el('span', `图节点 ${graphNodes}`),
        el('span', `| ${stripUiEmoji(r.versionLockLabel)}`),
        el('span', `| ${stripUiEmoji(r.runtimeLabel)}`),
      );
      const ops = el('div', null, 'st-repo-actions');
      const editBtn = el('button', '说明与来源', 'st-btn st-btn-xs');
      editBtn.type = 'button';
      editBtn.addEventListener('click', ev => { ev.stopPropagation(); openRepoMetaModal(r); });
      ops.append(editBtn);
      btn.append(head);
      btn.addEventListener('click', async () => {
        closeRepoPopover();
        if (isCleanShellActive()) {
          await selectCleanRepo(r.id);
        } else if (state.navState?.activeScenario === 'real_project') {
          await openRealProjectInStudio(r.id);
        } else {
          await selectRepo(r.id);
          void fetchRealOrchestration(r.id, { force: true }).catch(() => null);
        }
      });
      foot.append(metrics, ops);
      row.append(btn, foot);
      host.append(row);
    }
  }
}

function syncRepoLifecycleOwnership(repoId = state.repoId, explicitOwns = undefined) {
  const curRepo = state.repos.find(r => r.id === repoId) || null;
  let owned = false;
  if (typeof explicitOwns === 'boolean') {
    owned = explicitOwns;
  } else if (typeof curRepo?.ownsLifecycleMatrix === 'boolean') {
    owned = curRepo.ownsLifecycleMatrix;
  } else {
    owned = Boolean(state.lifecycleSummary?.ownedByCurrentRepo);
  }
  state.lifecycleSummary = {
    ...(state.lifecycleSummary || { available: owned, ringByRepoName: {} }),
    ownedByCurrentRepo: owned,
  };
  if (!owned && isCleanShellActive() && state.cleanTab === 'lifecycle') {
    state.cleanTab = 'dialogue';
    state.tab = 'workbench';
    state.lastNonGuideCleanTab = 'dialogue';
  }
  syncLifecycleTabVisibility();
}

function syncLifecycleTabVisibility() {
  const lcBtn = document.getElementById('st-lifecycle-tab-btn');
  const curRepo = state.repos.find(r => r.id === state.repoId) || null;
  const available = Boolean(curRepo?.ownsLifecycleMatrix || state.lifecycleSummary?.ownedByCurrentRepo);
  if (lcBtn) lcBtn.hidden = !state.lifecycleSummary?.available;
  const cleanLcBtn = document.getElementById('cleanTabLifecycleBtn');
  if (cleanLcBtn) cleanLcBtn.hidden = !available;
}

function normalizeUiTab(raw) {
  const t = String(raw ?? '').trim().toLowerCase();
  if (t === 'overview') return 'guide';
  if (t === 'monitor') return 'runtime';
  if (t === 'wizard' || t === 'guided') return 'workbench';
  return ['workbench', 'lifecycle', 'guide', 'graph', 'review', 'runtime'].includes(t) ? t : 'graph';
}

let lockTickTimer = null;
let graphAbortCtrl = null;
function stopLockTicker() {
  if (lockTickTimer) {
    clearInterval(lockTickTimer);
    lockTickTimer = null;
  }
}

function getDraftKey(uid, repoId = state.repoId) {
  return uid ? `${repoId || ''}::${uid}` : '';
}

function hasSavedDraft(uid, repoId = state.repoId) {
  const d = state.drafts.get(getDraftKey(uid, repoId));
  return Boolean(d && (d.ann?.trim() || d.note?.trim()));
}

function switchTab(nextTab) {
  if (isCleanShellActive()) {
    const raw = String(nextTab ?? '').trim().toLowerCase();
    const cs = ensureCleanShellState(state);
    if (raw === 'review') {
      cs.requirements.subView = 'review';
      switchCleanTab('requirements');
      return;
    }
    if (raw === 'runtime' || raw === 'monitor') {
      cs.orchestration.subView = 'runtime';
      switchCleanTab('orchestration');
      return;
    }
    switchCleanTab(resolveCleanTabFromUrl(raw, null, 'graph'));
    return;
  }
  nextTab = normalizeUiTab(nextTab);
  const prevTab = state.tab;
  if (nextTab !== 'guide') {
    state.lastNonGuideLegacyTab = nextTab;
  }
  closeRepoPopover();
  closeEnvPopover();
  closeSecurityPopover();
  closeModuleDropdown();
  if (typeof document !== 'undefined') {
    document.getElementById('st-wizard-modal')?.remove();
  }
  if (state.navState) {
    state.navState.triView = 'overview';
    state.navState.developerDetailsExpanded = true;
    state.navState.overviewCursor.devDetailsActiveTab = normalizeLegacyDevTab(nextTab);
  }
  state.uiMode = 'architect';
  if (nextTab !== 'runtime') stopLockTicker();
  if (nextTab !== 'graph' && graphAbortCtrl) {
    graphAbortCtrl.abort();
    graphAbortCtrl = null;
  }
  state.tab = nextTab;
  const u = new URL(location.href);
  u.searchParams.set('tab', nextTab);
  u.searchParams.delete('mode');
  if (state.repoId) u.searchParams.set('repo', state.repoId);
  history.replaceState(null, '', u);
  document.querySelectorAll('.st-tab-btn').forEach(b => {
    const active = b.dataset.tab === nextTab;
    b.classList.toggle('is-active', active);
    b.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.st-dev-panels-host [data-panel]').forEach(p => { p.hidden = p.dataset.panel !== nextTab; });
  if (prevTab !== nextTab && typeof document !== 'undefined') {
    const mc = document.getElementById('st-main-canvas');
    if (mc) mc.scrollTop = 0;
  }
  syncCleanModuleTabs();
  renderTopContextBars();
  renderTriShellTopbar();
  syncTriPanelVisibility();
  mountOverviewContentOnly();
  renderActiveTab();
}

async function jumpToRepoAndItem(targetRepoId, targetUidOrCode, nextTab = 'review', nextReviewMode = 'reader') {
  const changedRepo = Boolean(targetRepoId && targetRepoId !== state.repoId);
  if (changedRepo) {
    await selectRepo(targetRepoId, { skipRender: true });
  }
  if (targetUidOrCode && state.snap) {
    const clean = String(targetUidOrCode).trim();
    const list = [...(state.snap.reviewItems || []), ...(state.snap.nodes || [])];
    const hit = list.find(i => i.uid === clean || i.target === clean || i.code === clean)
      || list.find(i => clean.includes(':') && (i.uid === clean || i.code === clean.split(':').slice(1).join(':')));
    if (hit) state.selectedUid = hit.uid;
  }
  state.reviewStatusFilter = 'all';
  state.reviewQuery = '';
  state.selectedAnchor = null;
  state.reviewMode = nextReviewMode;
  if (changedRepo && typeof document !== 'undefined') {
    const mc = document.getElementById('st-main-canvas');
    if (mc) mc.scrollTop = 0;
  }
  switchTab(nextTab);
}

function findNextPendingHumanItem(currentUid = state.selectedUid) {
  const list = state.snap?.reviewItems ?? [];
  if (!list.length) return { item: null, allCompleted: false };
  const humanOnly = list.filter(i => !i.isMachineContract);
  const pool = humanOnly.length > 0 ? humanOnly : list;
  const idx = currentUid ? pool.findIndex(i => i.uid === currentUid) : -1;
  const ordered = idx >= 0 ? [...pool.slice(idx + 1), ...pool.slice(0, idx + 1)] : pool;
  for (const item of ordered) {
    if (item.uid === currentUid && pool.length > 1) continue;
    const eff = getEffectiveStatus(item.target || item.uid);
    if (eff === 'pending' || eff === 'reviewing') return { item, allCompleted: false };
  }
  const curItem = pool.find(i => i.uid === currentUid);
  const curEff = curItem ? getEffectiveStatus(curItem.target || curItem.uid) : null;
  if (curItem && (curEff === 'pending' || curEff === 'reviewing')) {
    return { item: curItem, allCompleted: false };
  }
  return { item: null, allCompleted: true };
}

function startGuidedReview() {
  const { item, allCompleted } = findNextPendingHumanItem(null);
  if (item) state.selectedUid = item.uid;
  else if (allCompleted) showStudioToast('当前仓库人读审阅项已全部签收完成', { tone: 'emerald' });
  state.reviewMode = 'reader';
  switchTab('review');
}

function captureReviewScroll() {
  const sb = document.querySelector('#st-panel-review .st-review-sidebar');
  const dock = document.querySelector('#st-panel-review .st-reader-dock');
  const mc = document.getElementById('st-main-canvas');
  return {
    winY: typeof window !== 'undefined' ? window.scrollY : 0,
    mainTop: mc ? mc.scrollTop : 0,
    sidebarTop: sb ? sb.scrollTop : 0,
    dockTop: dock ? dock.scrollTop : 0,
  };
}

function restoreReviewScroll(snapScroll) {
  if (!snapScroll) return;
  requestAnimationFrame(() => {
    const sb = document.querySelector('#st-panel-review .st-review-sidebar');
    const dock = document.querySelector('#st-panel-review .st-reader-dock');
    const mc = document.getElementById('st-main-canvas');
    if (sb) sb.scrollTop = snapScroll.sidebarTop;
    if (dock) dock.scrollTop = snapScroll.dockTop;
    if (mc && snapScroll.mainTop > 0) mc.scrollTop = snapScroll.mainTop;
  });
}

async function submitDecision(rawTarget, status, note, andAdvance = false, undoContext = null) {
  if (!state.writable) {
    showStudioToast('当前处于只读模式（--readonly），无法写入审阅结论。', { tone: 'warn' });
    return;
  }
  const scrollSnap = andAdvance ? null : captureReviewScroll();
  const payload = { repo: state.repoId, target: rawTarget, status };
  if (note !== undefined) payload.note = note;
  try {
    const res = await apiJson('/api/studio/decisions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    state.decisions = res.decisions || {};
    state._tabSync?.broadcast({
      type: 'review-mutated',
      repoId: state.repoId || null,
      target: rawTarget,
      status,
    });
    if (undoContext?.prevUid) {
      const dk = getDraftKey(undoContext.prevUid);
      const prevD = state.drafts.get(dk);
      if (prevD) {
        if (prevD.ann?.trim() || prevD.anchor) state.drafts.set(dk, { ...prevD, note: '' });
        else state.drafts.delete(dk);
      }
    }
    let finishedAll = false;
    if (andAdvance) {
      const { item: nextItem, allCompleted } = findNextPendingHumanItem(state.selectedUid);
      if (nextItem) state.selectedUid = nextItem.uid;
      else finishedAll = allCompleted;
    }
    updateTopbarSummary();
    renderActiveTab();
    restoreReviewScroll(scrollSnap);

    const unresolvedCount = getTargetAnnotations(rawTarget).filter(a => !a.resolved).length;
    if (status === 'pending' && unresolvedCount > 0) {
      showStudioToast(`已清除终态结论；因当前仍有 ${unresolvedCount} 条未解决批注，状态保持为「审阅中」`, {
        tone: 'warn',
        durationMs: 5500,
      });
    } else if (undoContext) {
      const stLbl = (STATUS_META[status] || STATUS_META.pending).label;
      const suffix = andAdvance && finishedAll ? ' | 当前仓库人读审阅项已全部签收完成，可点「③ 导出验收结论」' : '';
      showStudioToast(`已将「${undoContext.code}」更新为「${stLbl}」${suffix}`, {
        tone: 'emerald',
        durationMs: 5500,
        actionLabel: andAdvance ? '撤销并回到该篇' : '撤销刚才操作',
        onAction: async () => {
          await apiJson('/api/studio/decisions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              repo: undoContext.repoId,
              target: undoContext.prevRawTarget,
              status: undoContext.prevStatus,
              note: undoContext.prevNote,
            }),
          });
          await jumpToRepoAndItem(undoContext.repoId, undoContext.prevUid, state.tab === 'graph' ? 'graph' : 'review', 'reader');
          const fresh = await apiJson('/api/studio/state');
          state.decisions = fresh.decisions || {};
          updateTopbarSummary();
          renderActiveTab();
        },
      });
    }
  } catch (err) {
    showStudioToast(`保存审阅结论失败：${err.message}`, { tone: 'error' });
  }
}

async function mutateAnnotation(payload, { silentRender = false } = {}) {
  if (!state.writable) {
    showStudioToast('当前处于只读模式（--readonly），无法增改批注。', { tone: 'warn' });
    return false;
  }
  const scrollSnap = captureReviewScroll();
  try {
    const res = await apiJson('/api/studio/annotations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: state.repoId, ...payload }),
    });
    state.annotations = res.annotations || [];
    if (res.decisions) state.decisions = res.decisions;
    state._tabSync?.broadcast({
      type: 'review-mutated',
      repoId: state.repoId || null,
      target: payload?.target || null,
    });
    updateTopbarSummary();
    if (!silentRender) {
      renderActiveTab();
      restoreReviewScroll(scrollSnap);
    }
    return true;
  } catch (err) {
    showStudioToast(`保存批注失败：${err.message}`, { tone: 'error' });
    return false;
  }
}

function resolveCompanionItem(item) {
  if (!item || !state.snap) return null;
  const list = [...(state.snap.reviewItems || []), ...(state.snap.nodes || [])];
  if (item.pairedUid) {
    const hit = list.find(x => x.uid === item.pairedUid);
    if (hit) return hit;
  }
  if (item.pairedPath) {
    const byPath = list.find(x => x.path === item.pairedPath);
    if (byPath) return byPath;
  }
  return null;
}

async function mountDocumentReader(container, item, options = {}) {
  container.replaceChildren();
  if (!item) {
    container.append(el('div', '请在左侧或图谱中点击任意制品节点开始阅读与审阅。', 'st-prose-container st-muted-xs'));
    return;
  }
  const anchorId = options.anchorId ?? state.selectedAnchor ?? null;
  const archifyContext = options.archifyContext ?? state.archifySelectedNode ?? null;
  const rawTarget = item.target || item.uid;
  const eff = getEffectiveStatus(rawTarget);
  const meta = STATUS_META[eff] || STATUS_META.pending;
  const qTarget = qualifiedTarget(rawTarget);
  const curDec = state.decisions[qTarget] || {};
  const anns = getTargetAnnotations(rawTarget);

  const actionBar = el('div', null, 'st-action-bar');
  actionBar.dataset.entityCode = String(item.code || item.uid || '');
  if (item.uid) actionBar.dataset.uid = String(item.uid);
  actionBar.title = formatEntityHoverTooltip({
    title: humanizeDocumentBaseTitle(item.path || '', item.title || '') || item.title || '',
    id: String(item.code || item.uid || ''),
    path: item.path || '',
  });
  const leftInfo = el('div', null, 'st-graph-controls');
  const typeBadge = el('span', item.typeLabel || '受管文档', 'st-badge st-badge-indigo');
  typeBadge.dataset.entityCode = String(item.code || item.uid || '');
  const fmtBadge = el(
    'span',
    item.formatLabel || (item.isMachineContract ? 'JSON 数据契约' : 'Markdown 阅读稿'),
    `st-badge ${item.isMachineContract ? 'st-badge-amber' : 'st-badge-zinc'}`,
  );
  fmtBadge.title = GLOSSARY[item.isMachineContract ? 'docFmt:json' : 'docFmt:markdown']?.short || '';
  leftInfo.append(
    typeBadge,
    fmtBadge,
    createStatusBadgeNode(document, meta.label, meta.tone),
  );
  const isColleagueViewer = Boolean(
    state.navState?.entryRole === 'colleague'
    || state.navState?.previewRole === 'colleague'
    || state.navState?.consumerLockMode === 'locked_consumer',
  );
  const itemHumanTitle = humanizeDocumentBaseTitle(item.path || '', item.title || '') || item.title || '当前制品';
  const itemAnchor = {
    kind: 'artifact',
    uid: String(item.uid || rawTarget || ''),
    code: String(item.code || ''),
    path: String(item.path || ''),
    title: itemHumanTitle,
  };

  const rightBtns = el('div', null, 'st-graph-controls');
  if (!isColleagueViewer) {
    const discussBtn = el('button', options.inGraphInspector ? '对当前节点发起探讨' : '没看懂 / 先探讨一下', 'st-btn st-btn-xs');
    discussBtn.type = 'button';
    discussBtn.setAttribute('data-dispatch', 'think');
    discussBtn.setAttribute('data-testid', options.inGraphInspector ? 'graph-node-discuss-btn' : 'reader-discuss-artifact-btn');
    discussBtn.addEventListener('click', () => {
      void openAnchorCollaborationSession({
        anchor: itemAnchor,
        dispatchTier: 'think',
        role: 'clarify',
        title: `探讨：${itemHumanTitle}`,
        prompt: `请用平实中文帮我解释「${itemHumanTitle}」的核心内容、上下游关联与关键边界，暂不修改文件。`,
        autoSend: true,
      });
    });
    rightBtns.append(discussBtn);

    if (options.inGraphInspector) {
      const graphReviseBtn = el('button', '让智能体修改当前节点', 'st-btn st-btn-xs');
      graphReviseBtn.type = 'button';
      graphReviseBtn.disabled = !state.writable;
      graphReviseBtn.setAttribute('data-dispatch', 'exec');
      graphReviseBtn.setAttribute('data-testid', 'graph-node-revise-btn');
      graphReviseBtn.addEventListener('click', () => {
        void openAnchorCollaborationSession({
          anchor: itemAnchor,
          dispatchTier: 'exec',
          role: 'revise',
          title: `修订：${itemHumanTitle}`,
          prompt: `请基于当前项目上下文准备修订制品「${itemHumanTitle}」（路径：${item.path || item.uid}），先确认变更范围再落盘。`,
          reviewTargets: [rawTarget],
          autoSend: false,
        });
      });
      rightBtns.append(graphReviseBtn);
    }
  }
  const approveNextBtn = el('button', '通过并审下一项 →', 'st-btn st-btn-emerald');
  approveNextBtn.type = 'button';
  approveNextBtn.setAttribute('data-testid', 'reader-approve-next-btn');
  approveNextBtn.disabled = !state.writable;

  rightBtns.append(approveNextBtn);
  actionBar.append(leftInfo, rightBtns);
  container.append(actionBar);

  // 同源 Markdown <-> JSON 数据契约互跳条
  const companion = resolveCompanionItem(item);
  if (companion || item.isMachineContract) {
    const pairBar = el('div', null, 'st-contract-pair-bar');
    const pairLeft = el('div', null, 'st-graph-controls');
    if (companion) {
      const compTitle = humanizeDocumentBaseTitle(companion.path || '', companion.title || '') || companion.title || '对应文档';
      const jumpLabel = item.isMachineContract
        ? `切换到对应的人读版 Markdown 文档（${compTitle}）→`
        : `查看对应的结构化数据契约（${compTitle}）→`;
      const jumpBtn = el('button', jumpLabel, 'st-jump-pill');
      jumpBtn.type = 'button';
      jumpBtn.dataset.entityCode = String(companion.code || companion.uid || '');
      jumpBtn.title = formatEntityHoverTooltip({
        title: compTitle,
        id: String(companion.code || companion.uid || ''),
        path: companion.path || '',
      });
      jumpBtn.addEventListener('click', () => {
        state.selectedUid = companion.uid;
        state.selectedAnchor = null;
        renderActiveTab();
      });
      pairLeft.append(jumpBtn);
    } else if (item.isMachineContract) {
      pairLeft.append(el('span', '机器数据契约文件（供自动化校验读取；主阅读队列已默认跳过）', 'st-muted-xs'));
    }
    const pairRight = el('div', null, 'st-graph-controls');
    if (item.isMachineContract) {
      const sumBtn = el('button', '结构化可读摘要', `st-btn${state.docViewMode === 'summary' ? ' is-active' : ''}`);
      sumBtn.type = 'button';
      sumBtn.addEventListener('click', () => { state.docViewMode = 'summary'; mountDocumentReader(container, item, options); });
      const rawBtn = el('button', '{ } 原始源码', `st-btn${state.docViewMode === 'raw' ? ' is-active' : ''}`);
      rawBtn.type = 'button';
      rawBtn.addEventListener('click', () => { state.docViewMode = 'raw'; mountDocumentReader(container, item, options); });
      pairRight.append(sumBtn, rawBtn);
    }
    pairBar.append(pairLeft, pairRight);
    container.append(pairBar);
  }

  // 若当前制品或当前仓库关联了上游高阶规划来源，按 upstreamUid 去重渲染「上游高阶来源」跨仓回跳条
  const upInfo = state.alignment?.upstreamBindings;
  if (upInfo?.present && Array.isArray(upInfo.bindings) && upInfo.bindings.length > 0) {
    const directMatches = upInfo.bindings.filter(b => b.localUid === item.uid || b.localPath === item.path);
    const candidateBindings = directMatches.length > 0 ? directMatches : upInfo.bindings;
    const seenUpIds = new Set();
    const listToShow = [];
    for (const b of candidateBindings) {
      const dedupeKey = `${b.upstreamRepoId || upInfo.upstreamRepoId || ''}::${b.upstreamUid || b.upstreamCode || ''}`;
      if (!dedupeKey || seenUpIds.has(dedupeKey)) continue;
      seenUpIds.add(dedupeKey);
      listToShow.push(b);
      if (directMatches.length === 0 && listToShow.length >= 3) break;
    }
    const upTitlePrefix = directMatches.length > 0 ? '上游高阶来源' : '所属高阶规划';
    const buildUpItemsList = () => {
      const upLeft = el('div', null, 'st-graph-controls');
      if (!(options.inGraphInspector && listToShow.length >= 2)) {
        upLeft.append(el('span', `${upTitlePrefix}：`, 'st-muted-xs'));
      }
      for (const b of listToShow) {
        const cleanUpTitle = humanizeDocumentBaseTitle(b.upstreamPath || '', b.upstreamTitle || '')
          || b.upstreamTitle
          || '上游规划条目';
        const itemPair = el('span', null, 'st-upstream-binding-pair');
        const pill = el('button', cleanUpTitle, 'st-jump-pill');
        pill.type = 'button';
        pill.dataset.upstreamRepo = String(b.upstreamRepoId || upInfo.upstreamRepoId || '');
        pill.dataset.upstreamCode = String(b.upstreamCode || b.upstreamUid || '');
        pill.title = formatEntityHoverTooltip({
          title: cleanUpTitle,
          id: String(b.upstreamCode || b.upstreamUid || ''),
          path: b.upstreamPath || '',
          extra: b.upstreamSummary || '',
        });
        pill.addEventListener('click', () => jumpToRepoAndItem(b.upstreamRepoId || upInfo.upstreamRepoId, b.upstreamUid, 'review', 'reader'));
        const tone = b.health?.tone || 'zinc';
        itemPair.append(pill, createStatusBadgeNode(document, b.health?.label || '已绑定', tone));
        upLeft.append(itemPair);
      }
      return upLeft;
    };

    if (options.inGraphInspector && listToShow.length >= 2) {
      const allAligned = listToShow.every(b => b.health?.tone === 'emerald');
      const fold = el('details', null, 'st-upstream-capsule-bar st-upstream-capsule-fold');
      const sum = el('summary', null, 'st-upstream-capsule-summary');
      sum.append(
        el('span', `${upTitlePrefix}（${listToShow.length} 项）`, 'st-muted-xs'),
        createStatusBadgeNode(document, allAligned ? '均与高阶双向一致' : '点击展开查看', allAligned ? 'emerald' : 'zinc'),
      );
      fold.append(sum, buildUpItemsList());
      container.append(fold);
    } else {
      const upBar = el('div', null, 'st-upstream-capsule-bar');
      upBar.append(buildUpItemsList());
      container.append(upBar);
    }
  }

  if (archifyContext && Array.isArray(archifyContext.bindings) && archifyContext.bindings.length > 0) {
    const bindBar = el('div', null, 'st-archify-bindings');
    bindBar.append(el('span', `图节点「${archifyContext.label || '业务节点'}」关联说明：`, 'st-muted-xs'));
    const seenArchKeys = new Set();
    const dedupedArch = [];
    for (const b of archifyContext.bindings) {
      const k = `${b.pageId || ''}::${b.anchor || ''}`;
      if (seenArchKeys.has(k)) continue;
      seenArchKeys.add(k);
      dedupedArch.push(b);
      if (dedupedArch.length >= 8) break;
    }
    for (const b of dedupedArch) {
      const targetItem = resolveStudioItemByPageId(b.pageId);
      const targetHumanTitle = humanizeDocumentBaseTitle(targetItem?.path || '', targetItem?.title || '') || targetItem?.title || '关联说明';
      const labelTxt = targetHumanTitle;
      const isCur = targetItem?.uid === item.uid && (b.anchor || null) === anchorId;
      const chipBtn = el('button', labelTxt, `st-btn${isCur ? ' is-active' : ''}`);
      chipBtn.type = 'button';
      chipBtn.dataset.entityCode = String(targetItem?.code || b.pageId || '');
      chipBtn.title = formatEntityHoverTooltip({
        title: targetHumanTitle,
        id: String(targetItem?.code || b.pageId || ''),
        path: targetItem?.path || '',
        extra: b.anchor ? `章节锚点：#${b.anchor}` : '',
      });
      chipBtn.style.height = '26px';
      chipBtn.style.fontSize = 'var(--fs-12)';
      chipBtn.addEventListener('click', () => {
        if (!targetItem) return;
        state.selectedUid = targetItem.uid;
        state.selectedAnchor = b.anchor || null;
        mountDocumentReader(container, targetItem, { ...options, anchorId: state.selectedAnchor, archifyContext });
      });
      bindBar.append(chipBtn);
    }
    container.append(bindBar);
  }

  const readerLayout = el('div', null, 'st-reader-layout');
  const mainCol = el('div', null, 'st-reader-main');
  const dockCol = el('div', null, 'st-reader-dock');

  const draftKey = getDraftKey(item.uid);
  const savedDraft = state.drafts.get(draftKey) || null;
  let pendingAnchorId = savedDraft?.anchor ?? null;
  const anchorPillBtn = el('button', '', 'st-anchor-pill');
  anchorPillBtn.type = 'button';
  anchorPillBtn.hidden = true;
  const syncAnchorPill = () => {
    if (pendingAnchorId) {
      anchorPillBtn.textContent = `批注定位章节：#${pendingAnchorId} ×`;
      anchorPillBtn.hidden = false;
    } else {
      anchorPillBtn.hidden = true;
    }
  };
  syncAnchorPill();

  const guardErrEl = el('div', '', 'st-guard-error');
  guardErrEl.hidden = true;
  const showDockError = msg => {
    guardErrEl.textContent = msg;
    guardErrEl.hidden = !msg;
  };

  const quickStatusRow = el('div', null, 'st-graph-toolbar');
  const statusGroup = el('div', null, 'st-graph-controls');
  const noteInput = el('input', null, 'st-input');
  noteInput.style.maxWidth = '320px';
  noteInput.placeholder = '审阅结论备注（可选）';
  noteInput.value = savedDraft?.note !== undefined ? savedDraft.note : (curDec.note || '');
  noteInput.disabled = !state.writable;

  const annBox = el('div', null, 'st-ann-box');
  annBox.append(el('div', `审阅批注（共 ${anns.length} 条，添加未解决批注即自动转为「审阅中」；全部解决或清空且未给结论时自动回到「待审阅」）`, 'st-muted-xs'));
  const annInput = el('textarea', null, 'st-textarea');
  annInput.style.marginTop = '8px';
  annInput.placeholder = '记录本篇具体修改意见或疑问，点击下方「＋ 添加批注（自动转入审阅中）」立即落盘…';
  annInput.value = savedDraft?.ann || '';
  annInput.disabled = !state.writable;

  const syncDraftStore = () => {
    if (!draftKey) return;
    const annVal = annInput.value;
    const noteVal = noteInput.value;
    const noteModified = noteVal !== (curDec.note || '');
    if (annVal.trim() || pendingAnchorId || noteModified) {
      state.drafts.set(draftKey, {
        ann: annVal,
        note: noteModified ? noteVal : undefined,
        anchor: pendingAnchorId,
      });
    } else {
      state.drafts.delete(draftKey);
    }
    const curBtn = document.querySelector(`#st-panel-review .st-review-item-btn[data-uid="${CSS.escape(item.uid)}"]`);
    if (curBtn) {
      let badge = curBtn.querySelector('.st-draft-tag');
      const hasD = Boolean(annVal.trim() || (noteModified && noteVal.trim()));
      if (hasD && !badge) {
        badge = el('span', '草稿', 'st-draft-tag');
        curBtn.querySelector('.st-repo-opt-head')?.append(badge);
      } else if (!hasD && badge) {
        badge.remove();
      }
    }
  };

  anchorPillBtn.addEventListener('click', () => {
    pendingAnchorId = null;
    syncAnchorPill();
    syncDraftStore();
  });
  annInput.addEventListener('input', syncDraftStore);
  noteInput.addEventListener('input', syncDraftStore);

  const flushPendingDraftIfNeeded = async () => {
    const draft = annInput.value.trim();
    if (!draft) return false;
    const saved = await mutateAnnotation(
      { action: 'create', target: rawTarget, body: draft, ...(pendingAnchorId ? { anchor: pendingAnchorId } : {}) },
      { silentRender: true },
    );
    if (saved) {
      annInput.value = '';
      pendingAnchorId = null;
      syncAnchorPill();
      syncDraftStore();
      showStudioToast('已自动保存未提交的批注草稿并更新状态', { tone: 'emerald' });
    }
    return saved;
  };

  const handleStatusCommit = async (stKey, andAdvance = false) => {
    if (!state.writable) {
      showStudioToast('当前处于只读模式（--readonly），无法写入审阅结论。', { tone: 'warn' });
      return;
    }
    showDockError('');
    if (stKey === 'changes_requested') {
      const hasUnresolved = getTargetAnnotations(rawTarget).some(a => !a.resolved);
      if (!hasUnresolved && !noteInput.value.trim() && !annInput.value.trim()) {
        showDockError('请先写至少一条批注或在上方填写修改原因，再标为「需修改」');
        annInput.focus();
        return;
      }
    }
    await flushPendingDraftIfNeeded();
    const undoContext = {
      repoId: state.repoId,
      prevUid: item.uid,
      prevRawTarget: rawTarget,
      prevStatus: curDec.status || 'pending',
      prevNote: curDec.note || '',
      code: item.code || item.uid,
    };
    if (stKey === 'pending') {
      noteInput.value = '';
      state.drafts.delete(draftKey);
      await submitDecision(rawTarget, 'pending', '', false, undoContext);
      return;
    }
    await submitDecision(rawTarget, stKey, noteInput.value, andAdvance, undoContext);
  };

  approveNextBtn.addEventListener('click', () => handleStatusCommit('approved', true));

  const signoffLbl = el('span', '审阅签收', 'st-muted-xs');
  signoffLbl.title = GLOSSARY['review:statusRules']?.short || '';
  statusGroup.append(signoffLbl);
  for (const [stKey, tone, label, btnTitle] of [
    ['approved', 'emerald', '标为已通过', '确认内容准确并签收通过'],
    ['reviewing', 'indigo', '标为审阅中', '作为阅读书签暂时搁置或标为正在梳理意见（写批注也会自动转入审阅中）'],
    ['changes_requested', 'amber', '需修改', '退回作者根据批注整改（需填写批注或说明）'],
    ['deferred', 'purple', '暂缓', '本轮不阻断，留待后续波次处理'],
    ['pending', 'zinc', '重置待审', '清除终态结论与备注，重置回待审状态'],
  ]) {
    const b = el('button', null, `st-btn${eff === stKey ? ' is-active' : ''}`);
    b.type = 'button';
    b.title = btnTitle;
    b.disabled = !state.writable;
    b.append(createStatusDotNode(document, tone), el('span', label));
    b.addEventListener('click', () => handleStatusCommit(stKey, false));
    statusGroup.append(b);
  }
  noteInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') handleStatusCommit(curDec.status || eff, false);
  });
  if (!isColleagueViewer) {
    const saveAndReviseBtn = el('button', '保存意见并由智能体修订', 'st-btn st-btn-xs');
    saveAndReviseBtn.type = 'button';
    saveAndReviseBtn.disabled = !state.writable;
    saveAndReviseBtn.setAttribute('data-dispatch', 'exec');
    saveAndReviseBtn.setAttribute('data-testid', 'reader-save-and-revise-btn');
    saveAndReviseBtn.title = '先将「需修改」审阅意见落盘到 reviews.json，再异步派发受控修订会话';
    saveAndReviseBtn.addEventListener('click', async () => {
      if (!state.writable) {
        showStudioToast('当前处于只读模式（--readonly），无法保存意见或派发修订。', { tone: 'warn' });
        return;
      }
      showDockError('');
      const hasUnresolved = getTargetAnnotations(rawTarget).some(a => !a.resolved);
      const pendingNote = noteInput.value.trim();
      const pendingAnn = annInput.value.trim();
      if (!hasUnresolved && !pendingNote && !pendingAnn) {
        showDockError('请先填写修改意见或批注，再点击「保存意见并由智能体修订」');
        annInput.focus();
        return;
      }
      await handleStatusCommit('changes_requested', false);
      const opinionSummary = [
        pendingNote ? `结论备注：${pendingNote}` : '',
        pendingAnn ? `新增批注：${pendingAnn}` : '',
        ...getTargetAnnotations(rawTarget).filter(a => !a.resolved).map(a => `待解决批注：${a.body}`),
      ].filter(Boolean).join('\n');
      void openAnchorCollaborationSession({
        anchor: itemAnchor,
        dispatchTier: 'exec',
        role: 'revise',
        title: `审阅修订：${itemHumanTitle}`,
        prompt: `请按已保存的审阅修改意见修订「${itemHumanTitle}」（${item.path || rawTarget}）：\n${opinionSummary || '请查阅该制品的最新审阅意见并完成修订。'}`,
        reviewTargets: [rawTarget],
        autoSend: true,
      });
    });
    statusGroup.append(saveAndReviseBtn);
  }
  quickStatusRow.append(statusGroup, noteInput);

  const jumpDockBar = el('div', null, 'st-jump-dock-bar');
  const jumpDockBtn = el('button', '↓ 跳至批注签收区', 'st-btn');
  jumpDockBtn.type = 'button';
  jumpDockBtn.addEventListener('click', () => dockCol.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  jumpDockBar.append(el('span', '正在长文阅读模式', 'st-muted-xs'), jumpDockBtn);

  const proseWrap = el('article', null, 'st-prose-container');
  proseWrap.append(el('p', '正在加载制品正文…', 'st-muted-xs'));

  const addAnnBtn = el('button', '＋ 添加批注（自动转入审阅中）', isCleanShellActive() ? 'st-btn st-btn-emerald' : 'st-btn st-btn-primary');
  addAnnBtn.type = 'button';
  addAnnBtn.style.marginTop = '8px';
  addAnnBtn.disabled = !state.writable;
  addAnnBtn.addEventListener('click', async () => {
    showDockError('');
    const val = annInput.value.trim();
    if (!val) {
      showDockError('请先填写批注内容后再提交。');
      annInput.focus();
      return;
    }
    const ok = await mutateAnnotation({
      action: 'create',
      target: rawTarget,
      body: val,
      ...(pendingAnchorId ? { anchor: pendingAnchorId } : {}),
    });
    if (ok) {
      annInput.value = '';
      pendingAnchorId = null;
      syncAnchorPill();
      syncDraftStore();
    }
  });
  annBox.append(anchorPillBtn, annInput, guardErrEl, addAnnBtn);

  let bodyDivRef = null;
  for (const a of anns) {
    const row = el('div', null, `st-ann-item${a.resolved ? ' is-resolved' : ''}`);
    const head = el('div', null, 'st-repo-opt-head');
    const headLeft = el('div', null, 'st-graph-controls');
    headLeft.append(
      createStatusDotNode(document, a.resolved ? 'emerald' : 'indigo'),
      el('span', `${a.resolved ? '已解决' : '待解决'} |`, 'st-muted-xs'),
    );
    if (a.anchor) {
      const ancBtn = el('button', `#${a.anchor}`, 'st-ann-anchor-btn');
      ancBtn.type = 'button';
      ancBtn.addEventListener('click', () => {
        if (!bodyDivRef) return;
        const targetHeading = bodyDivRef.querySelector(`#${CSS.escape(a.anchor)}`)
          || [...bodyDivRef.querySelectorAll('.st-prose-heading')].find(h => String(h.id || '').endsWith(`-${a.anchor}`));
        if (targetHeading) {
          bodyDivRef.querySelectorAll('.is-anchor-hit').forEach(x => x.classList.remove('is-anchor-hit'));
          targetHeading.classList.add('is-anchor-hit');
          targetHeading.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
      headLeft.append(ancBtn);
    } else {
      headLeft.append(el('span', '全文批注', 'st-muted-xs'));
    }
    head.append(
      headLeft,
      (() => {
        const g = el('div', null, 'st-graph-controls');
        const tBtn = el('button', a.resolved ? '重新打开' : '标为已解决', 'st-btn');
        tBtn.type = 'button';
        tBtn.disabled = !state.writable;
        tBtn.addEventListener('click', () => mutateAnnotation({ action: 'toggle', id: a.id }));
        const dBtn = el('button', '删除', 'st-btn');
        dBtn.type = 'button';
        dBtn.disabled = !state.writable;
        dBtn.addEventListener('click', () => mutateAnnotation({ action: 'delete', id: a.id }));
        g.append(tBtn, dBtn);
        return g;
      })(),
    );
    row.append(head, el('div', a.body, ''));
    annBox.append(row);
  }

  mainCol.append(jumpDockBar, proseWrap);
  dockCol.append(quickStatusRow, annBox);
  readerLayout.append(mainCol, dockCol);
  container.append(readerLayout);

  const activeRepoId = state.snap?.repoId || state.repoId;
  const cacheKey = `${activeRepoId}::${item.uid}::${item.path}`;
  let doc = state.docCache.get(cacheKey);
  const statusSignoffBtns = [...statusGroup.querySelectorAll('button')];
  if (!doc) {
    approveNextBtn.disabled = true;
    for (const sb of statusSignoffBtns) sb.disabled = true;
    try {
      const q = new URLSearchParams({ repo: activeRepoId || '', path: item.path || '', uid: item.uid || '' });
      doc = await apiJson(`/api/studio/doc?${q}`);
      state.docCache.set(cacheKey, doc);
    } catch (err) {
      proseWrap.replaceChildren(el('p', `读取原件失败：${err.message}`, 'st-muted-xs'));
      return;
    }
  }
  approveNextBtn.disabled = !state.writable;
  for (const sb of statusSignoffBtns) sb.disabled = !state.writable;
  proseWrap.replaceChildren();
  const hasHero = String(doc.html || '').includes('st-doc-hero');
  const bodyDiv = el('div');
  bodyDivRef = bodyDiv;
  bodyDiv.innerHTML = doc.html || '';
  if (doc.isMachineContract && state.docViewMode === 'raw') {
    bodyDiv.hidden = true;
    const h1 = el('h1', doc.title || item.title);
    h1.style.marginTop = '0';
    const rawPre = el('pre', doc.rawText || '', 'st-code-block');
    proseWrap.append(h1, bodyDiv, rawPre);
  } else {
    bodyDiv.addEventListener('click', e => {
      const jump = e.target.closest('[data-jump-target]');
      if (jump) {
        const t = jump.dataset.jumpTarget;
        const hit = (state.snap?.reviewItems || []).find(x => x.uid === t || x.target === t);
        if (hit) { state.selectedUid = hit.uid; state.selectedAnchor = null; renderActiveTab(); }
      }
      const anc = e.target.closest('[data-anchor-id]');
      if (anc) {
        pendingAnchorId = anc.dataset.anchorId || null;
        syncAnchorPill();
        syncDraftStore();
        annInput.focus();
      }
    });
    if (hasHero) {
      proseWrap.append(bodyDiv);
    } else {
      const h1 = el('h1', doc.title || item.title);
      h1.style.marginTop = '0';
      proseWrap.append(h1, bodyDiv);
    }
  }

  if (anchorId && !(doc.isMachineContract && state.docViewMode === 'raw')) {
    const hitHeading = bodyDiv.querySelector(`#${CSS.escape(anchorId)}`)
      || [...bodyDiv.querySelectorAll('.st-prose-heading')].find(h => String(h.id || '').endsWith(`-${anchorId}`));
    if (hitHeading) {
      hitHeading.classList.add('is-anchor-hit');
      hitHeading.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }
}

function triggerGuideAction(actionId) {
  if (actionId === 'open-repo-switcher') {
    const pop = document.getElementById('st-repo-popover');
    const trig = document.getElementById('st-repo-trigger');
    pop.hidden = false;
    trig?.setAttribute('aria-expanded', 'true');
    renderRepoPopover();
    document.getElementById('st-repo-search')?.focus();
  } else if (actionId === 'go-tab-dialogue') {
    if (isCleanShellActive()) switchCleanTab('dialogue');
    else switchTab('workbench');
  } else if (actionId === 'go-tab-lifecycle') switchTab('lifecycle');
  else if (actionId === 'go-tab-graph') switchTab('graph');
  else if (actionId === 'go-tab-alignment') { state.reviewMode = 'alignment'; switchTab('review'); }
  else if (actionId === 'start-guided-review') startGuidedReview();
  else if (actionId === 'go-tab-cross-doc') {
    const upBinding = (state.alignment?.upstreamBindings?.bindings || [])[0];
    const pfDrift = (state.alignment?.portfolio?.items || []).find(i => (i.issues || []).length > 0);
    if (upBinding) {
      jumpToRepoAndItem(state.repoId, upBinding.localUid, 'review', 'reader');
    } else if (pfDrift?.allocations?.[0]?.targetRepoId) {
      jumpToRepoAndItem(pfDrift.allocations[0].targetRepoId, pfDrift.allocations[0].targetUid, 'review', 'reader');
    } else {
      state.reviewMode = 'reader';
      switchTab('review');
    }
  } else if (actionId === 'go-tab-review') { state.reviewMode = 'reader'; switchTab('review'); }
  else if (actionId === 'open-export-drawer') openExportDrawer();
  else if (actionId === 'go-tab-runtime') { state.rtView = 'tasks'; switchTab('runtime'); }
  else if (actionId === 'go-tab-fleet') { state.rtView = 'fleet'; switchTab('runtime'); }
  else if (actionId === 'go-tab-diag') { state.rtView = 'diag'; switchTab('runtime'); }
}

function wrapProseTable(tbl) {
  const wrap = el('div', null, 'st-table-wrap');
  wrap.append(tbl);
  return wrap;
}

function renderGuideFallbackCard(visualSec) {
  const card = el('div', null, 'st-reading-step');
  card.setAttribute('data-testid', 'guide-text-fallback-card');
  card.append(
    el('strong', '图文操作指引（五步主线速览）'),
    el('p', '按照顶部五个阶段从左到右推进即可完成从构想到正式交付的闭环；每一步都有右侧体检清单提示下一步该点哪里。', 'st-muted-xs'),
  );
  const grid = el('div', null, 'st-guide-visual-grid');
  for (const step of [
    { idx: '①', title: '1. 连好本机智能体并理清四项边界', desc: '在「① 构想与对话」确认已连上本机 CLI 与工作流组件，再把要做什么、边界、目标和校验例子聊清楚。' },
    { idx: '②', title: '2. 定好需求清单并核对制品图谱', desc: '在「② 方案设计」下的「需求清单」跟踪拆解去向与逐篇审阅签收，并在「制品图谱」理清上下游依赖。' },
    { idx: '③', title: '3. 跟进开发任务与会话编排', desc: '在「③ 开发与任务」查看左侧规格任务与右侧多宿主会话绑定，在隔离草稿里调试不干扰线上版本。' },
    { idx: '④', title: '4. 跑通脚本测试与盲测沙箱', desc: '在「④ 测试与盲测」通过右上方工具栏运行冒烟或全量验证，并用真实业务样例把关清零脏改。' },
    { idx: '⑤', title: '5. 核验通过后上线并分享给同事', desc: '审阅、测试与盲测全部通过后，在「⑤ 试用与发布」底部发布门禁启用正式版或导出离线分享包。' },
  ]) {
    const c = el('div', null, 'st-guide-visual-card');
    c.append(el('span', step.idx, 'st-badge st-badge-indigo'), el('strong', step.title), el('div', step.desc, 'st-muted-xs'));
    grid.append(c);
  }
  card.append(grid);
  visualSec.replaceChildren(
    el('h2', '图解快速上手与五步工作流速览', ''),
    card,
  );
}

let guideVisualSeq = 0;

function normalizeManualAssetSrc(rawPath) {
  const s = String(rawPath || '').trim().replace(/^\.\//, '');
  if (!s) return '';
  if (s.startsWith('/api/studio/manual-assets/')) return s;
  return `/api/studio/manual-assets/${s.replace(/^\/+/, '')}`;
}

function openGuideShotLightbox(src, title) {
  if (typeof document === 'undefined' || !src) return;
  document.getElementById('st-guide-shot-lightbox')?.remove();
  const backdrop = el('div', null, 'st-guide-shot-lightbox');
  backdrop.id = 'st-guide-shot-lightbox';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', title || '操作指引大图预览');

  const frame = el('div', null, 'st-guide-shot-lightbox-inner');
  const head = el('div', null, 'st-guide-shot-lightbox-head');
  const cap = el('strong', title || '界面步骤高清大图');
  const closeBtn = el('button', '关闭', 'st-btn st-btn-xs');
  closeBtn.type = 'button';
  closeBtn.addEventListener('click', () => backdrop.remove());
  head.append(cap, closeBtn);

  const fullImg = document.createElement('img');
  fullImg.className = 'st-guide-shot-lightbox-img';
  fullImg.src = src;
  fullImg.alt = title || '操作指引大图预览';

  const hint = el('div', '点击空白处或按 Escape 键关闭放大预览', 'st-guide-shot-lightbox-hint');
  frame.append(head, fullImg, hint);
  frame.addEventListener('click', ev => ev.stopPropagation());
  backdrop.addEventListener('click', () => backdrop.remove());
  backdrop.append(frame);
  document.body.append(backdrop);
}

function mountGuideManualVisualSection(visualSec) {
  const mySeq = ++guideVisualSeq;
  renderGuideFallbackCard(visualSec);
  if (typeof fetch !== 'function') return;

  void fetch('/api/studio/manual-assets/manual-manifest.json', { cache: 'no-store' })
    .then(async res => {
      if (!res || !res.ok) return null;
      return res.json().catch(() => null);
    })
    .then(manifest => {
      if (mySeq !== guideVisualSeq || visualSec.isConnected === false) return;
      const steps = Array.isArray(manifest?.steps)
        ? manifest.steps
        : (Array.isArray(manifest?.items) ? manifest.items : []);
      if (!steps.length) {
        renderGuideFallbackCard(visualSec);
        return;
      }

      const hdr = el('h2', '图解快速上手与带标注操作大图', '');
      const intro = el(
        'p',
        '顺着下方分步实拍图从上往下操作即可；每张图已标出重点操作顺序。注：截图中深色色块为自动隐私打码示意，用于保护本机访问口令与敏感样本不外泄；点击任意配图可放大查看原图。',
        'st-muted-xs',
      );
      const grid = el('div', null, 'st-guide-visual-grid');

      let renderedShots = 0;
      steps.forEach((step, idx) => {
        const imgSrc = normalizeManualAssetSrc(
          step.annotatedImagePath || step.screenshotPath || step.imagePath || step.pngPath || step.image || step.file || step.src,
        );
        if (!imgSrc) return;
        renderedShots += 1;
        const card = el('div', null, 'st-guide-visual-card');
        const head = el('div', null, 'st-focus-card-head');
        head.append(
          el('strong', step.title || step.stepTitle || step.name || `步骤 ${idx + 1}`),
          el('span', step.moduleLabel || `步骤 ${idx + 1}`, 'st-badge st-badge-indigo'),
        );
        card.append(head);

        const scenarioText = String(step.intent || '').trim();
        const actionText = String(step.actionSummary || step.lookAtRegion || '').trim();
        const changeText = String(step.expectedSignal || step.expectation || '').trim();
        const addMetaLine = (label, text) => {
          if (!text) return;
          const line = el('div', null, 'st-guide-step-meta-line');
          line.append(el('strong', `${label}：`), document.createTextNode(text));
          card.append(line);
        };
        addMetaLine('适用场景', scenarioText);
        addMetaLine('操作步骤（看哪点哪）', actionText);
        if (changeText && changeText !== scenarioText && changeText !== actionText) {
          addMetaLine('完成后界面变化', changeText);
        } else if (!scenarioText && !actionText && step.summary) {
          card.append(el('div', String(step.summary), 'st-muted-xs'));
        }

        const img = document.createElement('img');
        img.className = 'st-guide-shot-img';
        img.setAttribute('data-testid', 'guide-inline-annotated-shot');
        img.alt = step.title || `操作指引图 ${idx + 1}`;
        img.title = '点击放大查看高清原图';
        img.loading = 'lazy';
        img.src = imgSrc;
        img.addEventListener('click', () => openGuideShotLightbox(imgSrc, step.title || `步骤 ${idx + 1}`));
        img.addEventListener('error', () => {
          if (mySeq === guideVisualSeq && visualSec.isConnected !== false) {
            renderGuideFallbackCard(visualSec);
          }
        });
        card.append(img);
        grid.append(card);
      });

      if (renderedShots === 0) {
        renderGuideFallbackCard(visualSec);
        return;
      }
      visualSec.replaceChildren(hdr, intro, grid);
    })
    .catch(() => {
      if (mySeq === guideVisualSeq && visualSec.isConnected !== false) {
        renderGuideFallbackCard(visualSec);
      }
    });
}

function renderGuidePanel() {
  const host = document.getElementById('st-panel-guide');
  host.replaceChildren();
  const g = state.guide;
  if (!g) return;

  const LEGACY_TAB_LABELS = {
    workbench: '引导向导',
    lifecycle: '全周期协同',
    review: '审阅与对齐',
    graph: '制品图谱',
    runtime: '运行监控',
    guide: '手册',
  };
  const inClean = isCleanShellActive();
  const prevTab = inClean
    ? (state.lastNonGuideCleanTab && state.lastNonGuideCleanTab !== 'guide' ? state.lastNonGuideCleanTab : 'dialogue')
    : (state.lastNonGuideLegacyTab && state.lastNonGuideLegacyTab !== 'guide' ? state.lastNonGuideLegacyTab : 'graph');
  const prevTabTitle = inClean ? (CLEAN_TAB_LABELS[prevTab] || '工作台') : (LEGACY_TAB_LABELS[prevTab] || '工作台');
  const onExitGuide = () => {
    if (inClean) switchCleanTab(prevTab);
    else switchTab(prevTab);
  };

  const roConsumerGuide = isCleanReadOnlyConsumer();
  const escBar = el('div', null, 'st-guide-escape-bar');
  escBar.id = 'guideEscapeBar';
  escBar.setAttribute('data-testid', 'guide-escape-bar');
  const backBtn = el(
    'button',
    roConsumerGuide ? '← 返回使用工作台' : `← 返回工作台（回到「${prevTabTitle}」）`,
    'st-btn st-btn-primary',
  );
  backBtn.type = 'button';
  backBtn.setAttribute('data-testid', 'guide-back-to-workbench-btn');
  backBtn.addEventListener('click', onExitGuide);
  const rightWrap = el('div', null, 'st-guide-escape-bar-right');
  const hint = el('span', '按 Esc 随时返回', 'st-muted-xs');
  rightWrap.append(hint);
  escBar.append(backBtn, rightWrap);
  host.append(escBar);

  if (roConsumerGuide) {
    const cBanner = el('div', null, 'st-guided-banner');
    const cbLeft = el('div');
    const cH1 = el('h1', '同事日常使用说明', '');
    cH1.style.margin = '0 0 4px 0';
    const cSub = el('p', '当前处于同事只读使用模式：只需安心运行作者已发布的正式工具，任何点击都不会误改底层规则或配置。', 'st-muted-xs');
    cSub.style.margin = '0';
    cbLeft.append(cH1, cSub);
    cBanner.append(cbLeft);
    host.append(cBanner);

    const howCard = el('section', null, 'st-card st-guide-section');
    howCard.setAttribute('data-testid', 'colleague-guide-overview-card');
    const howList = el('ol', null, 'st-guide-onboarding-list');
    for (const [lead, body] of [
      ['如何开始使用：', '作者发布正式版本后，主页面会自动显示可运行的日常工具；按页面提示放入待检查的文件或录入内容，点击运行即可查看结果。'],
      ['发现结果不准确怎么办：', '在结果列表里可直接标记不符项并填写原因，一键导出脱敏反馈交回作者修正；你的原始敏感数据不会外泄。'],
      ['提示「等待作者发布正式版」怎么办：', '说明制作人还在完成测试与盲测把关；你可以通知制作人完成后点击页面上的「刷新检查发布状态」按钮，无需自己配置任何环境。'],
    ]) {
      const li = el('li');
      li.append(el('strong', lead), document.createTextNode(body));
      howList.append(li);
    }
    howCard.append(el('h2', '三步上手日常使用', ''), howList);
    host.append(howCard);

    const safeCard = el('section', null, 'st-card st-guide-section');
    safeCard.append(
      el('h2', '只读安全保护说明', ''),
      el('p', '工作台已自动隐藏所有研发、需求修改和发布配置入口，左侧仅保留侧栏展开按钮与浅色 / 深色外观切换。你无需安装任何插件或工具，随时点击顶部「返回使用工作台」或按 Esc 即可回到日常运行界面。', 'st-muted-xs'),
    );
    host.append(safeCard);
    return;
  }

  const noRepos = state.repos.length === 0;
  const repoActionIds = new Set(['open-repo-switcher', 'go-tab-graph', 'go-tab-alignment', 'start-guided-review', 'go-tab-cross-doc', 'go-tab-review', 'open-export-drawer']);

  const banner = el('div', null, 'st-guided-banner');
  const bLeft = el('div');
  bLeft.append(el('h1', g.title, ''), el('p', g.subtitle, 'st-muted-xs'));
  bLeft.firstChild.style.margin = '0 0 4px 0';
  bLeft.lastChild.style.margin = '0';
  if (noRepos) {
    bLeft.append(el('p', '提示：当前工作区尚未发现受管仓库，涉及具体仓库审阅与图谱的直达按钮已置灰；你仍可前往「运行监控」查看本机智能体会话或运行沙箱演练。', 'st-guard-error'));
  }
  const hasReviewableItems = Array.isArray(state.snap?.reviewItems) && state.snap.reviewItems.length > 0;
  const bRight = el('div', null, 'st-graph-controls');
  if (!noRepos && hasReviewableItems) {
    const alignQuickBtn = el('button', '查看需求进展与双向对齐总览', 'st-btn');
    alignQuickBtn.type = 'button';
    alignQuickBtn.addEventListener('click', () => triggerGuideAction('go-tab-alignment'));
    const startBtn = el('button', '开始按推荐顺序审阅（故事 → 需求 → 场景）', 'st-btn st-btn-primary');
    startBtn.type = 'button';
    startBtn.addEventListener('click', startGuidedReview);
    bRight.append(alignQuickBtn, startBtn);
  } else if (!noRepos) {
    const goDlgBtn = el('button', '前往「① 构想与对话」开始梳理', 'st-btn');
    goDlgBtn.type = 'button';
    goDlgBtn.addEventListener('click', () => triggerGuideAction('go-tab-dialogue'));
    bRight.append(goDlgBtn);
  }
  banner.append(bLeft, bRight);
  host.append(banner);

  // 零、新手快速重温与一分钟工作台分区速查（同事只读视角已在上方提前返回纯净手册）
  const replayCard = el('section', null, 'st-card st-guide-section');
  replayCard.setAttribute('data-testid', 'guide-onboarding-replay-card');
  const replayHead = el('div', null, 'st-focus-card-head');
  replayHead.append(
    el('strong', '新手快速重温：六站互动导览（环境认识 + 五阶段主线）'),
    (() => {
      const rb = el('button', '重新看新手引导', 'st-btn st-btn-xs');
      rb.type = 'button';
      rb.setAttribute('data-testid', 'onboarding-replay-btn');
      rb.addEventListener('click', () => { void startReplayOnboarding(); });
      return rb;
    })(),
  );
  replayCard.append(
    replayHead,
    el('p', '想再走一遍工作台四区布局，以及从「环境准备」到「第 1 步构想 → 第 5 步发布」的全部关键操作？随时点击右侧按钮即可重新开始，不影响现有项目数据。', 'st-muted-xs'),
  );
  host.append(replayCard);

  // 一分钟看懂工作台分区速查表
  const onboardCard = el('section', null, 'st-card st-guide-section st-guide-onboarding-card');
  onboardCard.setAttribute('data-testid', 'guide-quick-onboarding-card');
  const obList = el('ol', null, 'st-guide-onboarding-list');
  for (const [lead, body] of [
    ['左栏（项目与引擎区）：', '选定已有项目、新建或导入目录（窄屏可收起为窄轨），在左下角「执行引擎」查看连通状态并切换智能体与数据脱敏级别。'],
    ['顶栏（五阶段推进顺序）：', '从左到右按 ① 构想与对话 → ② 方案设计（需求清单 + 制品图谱） → ③ 开发与任务 → ④ 测试与盲测 → ⑤ 试用与发布 依次推进。'],
    ['中区（当前阶段主画布）：', '① 实时对话与按需展开的项目文档；② 需求清单与左图右文对照审阅；③ 左侧任务清单与右侧会话进度；④ 右上执行测试、中看用例、下查记录；⑤ 上看发布状态、中打包分享、下控正式发布。'],
    ['右栏（常驻准出体检清单）：', '实时标出当前阶段已完成、待返工和待推进项；忘了下一步点哪里，直接点最右栏未打勾条目即可直达操作按钮。'],
  ]) {
    const li = el('li');
    li.append(el('strong', lead), document.createTextNode(body));
    obList.append(li);
  }
  onboardCard.append(el('h2', '一分钟看懂工作台分区', ''), obList);
  host.append(onboardCard);

  // 零之二、离线视觉标注图谱与操作指引（自动探测本地交付目录，无图时零报错平滑降级）
  const visualSec = el('section', null, 'st-card st-guide-section');
  visualSec.id = 'st-guide-manual-visual-host';
  visualSec.setAttribute('data-testid', 'guide-visual-steps-section');
  mountGuideManualVisualSection(visualSec);
  host.append(visualSec);

  // 一、这款工具解决什么问题
  const whyCard = el('div', null, 'st-card st-guide-section');
  whyCard.id = 'st-guide-sec-why';
  whyCard.append(el('h2', '一、这款工具解决什么问题', ''));
  for (const p of g.whyItExists || []) whyCard.append(elRich('p', p));
  host.append(whyCard);

  // 二、零门槛开启：直接对智能体说一句话即可 + 两种工作模式
  if (g.conversationalStart) {
    const cs = g.conversationalStart;
    const csCard = el('div', null, 'st-card st-guide-section');
    csCard.id = 'st-guide-sec-start';
    csCard.append(el('h2', '二、零门槛开启：直接对智能体说一句话即可', ''), elRich('p', cs.intro));
    const tbl = el('table', null, 'st-prose-table');
    const th = el('thead');
    const htr = el('tr');
    htr.append(el('th', '你的目的'), el('th', '对智能体说的一句话示例'));
    th.append(htr);
    const tb = el('tbody');
    for (const sp of cs.samplePrompts || []) {
      const tr = el('tr');
      tr.append(elRich('td', sp.intent), elRich('td', sp.say));
      tb.append(tr);
    }
    tbl.append(th, tb);
    const ul = el('ul');
    for (const s of cs.behindTheScenes || []) ul.append(elRich('li', s));
    csCard.append(wrapProseTable(tbl), ul);

    if (Array.isArray(g.usageModes) && g.usageModes.length > 0) {
      const modeGrid = el('div', null, 'st-mode-grid');
      modeGrid.style.marginTop = '14px';
      for (const mode of g.usageModes) {
        const card = el('div', null, 'st-card st-mode-card');
        card.append(
          el('span', mode.audience, 'st-badge st-badge-indigo'),
          el('h3', mode.title, ''),
          elRich('p', `何时选用：${mode.whenToUse}`, 'st-muted-xs'),
          elRich('p', mode.howItWorks, ''),
        );
        card.querySelector('h3').style.margin = '4px 0';
        modeGrid.append(card);
      }
      csCard.append(modeGrid);
    }
    host.append(csCard);
  }

  // 三、按你的角色选一条操作路线
  if (Array.isArray(g.roleRoutes) && g.roleRoutes.length > 0) {
    const rSec = el('div', null, 'st-card st-guide-section');
    rSec.id = 'st-guide-sec-roles';
    rSec.append(el('h2', '三、按你的角色选一条操作路线', ''));
    for (const route of g.roleRoutes) {
      const rBox = el('div', null, 'st-reading-step');
      rBox.style.marginBottom = '12px';
      rBox.append(el('h3', route.roleTitle, ''), elRich('p', route.when, 'st-muted-xs'));
      rBox.querySelector('h3').style.margin = '0 0 4px 0';
      const stepGrid = el('div', null, 'st-guide-grid');
      stepGrid.style.margin = '10px 0 4px';
      for (const s of route.steps || []) {
        const card = el('div', null, 'st-card st-guide-step');
        const top = el('div');
        top.append(
          el('span', `步骤 ${s.step}`, 'st-badge st-badge-indigo'),
          el('h4', s.title, ''),
          elRich('p', s.detail, 'st-muted-xs'),
        );
        top.querySelector('h4').style.margin = '6px 0 4px 0';
        if (!roConsumerGuide) {
          const act = el('button', s.actionLabel, 'st-btn st-btn-primary');
          act.type = 'button';
          if (noRepos && repoActionIds.has(s.actionId)) {
            act.disabled = true;
            act.title = '当前工作区未发现受管仓库';
          }
          act.addEventListener('click', () => triggerGuideAction(s.actionId));
          card.append(top, act);
        } else {
          card.append(top);
        }
        stepGrid.append(card);
      }
      rBox.append(stepGrid);
      rSec.append(rBox);
    }
    host.append(rSec);
  }

  // 四、逐页界面全拆解（零基础新读者一眼看懂）
  if (Array.isArray(g.perPageAnatomy) && g.perPageAnatomy.length > 0) {
    const pCard = el('div', null, 'st-card st-guide-section');
    pCard.id = 'st-guide-sec-anatomy';
    pCard.append(el('h2', '四、逐页界面全拆解（每个区域是什么、什么时候看、怎么用）', ''));
    const pGrid = el('div', null, 'st-mode-grid');
    for (const page of g.perPageAnatomy) {
      const box = el('div', null, 'st-reading-step');
      box.style.display = 'flex';
      box.style.flexDirection = 'column';
      box.style.justifyContent = 'space-between';
      const inner = el('div');
      inner.append(el('h3', page.page, ''), elRich('p', `何时看这里：${page.when}`, 'st-muted-xs'));
      inner.firstChild.style.margin = '0 0 4px 0';
      const ul = el('ul');
      for (const a of page.areas || []) ul.append(elRich('li', a));
      inner.append(ul);
      box.append(inner);
      if (!roConsumerGuide && page.actionId && page.actionLabel) {
        const goBtn = el('button', page.actionLabel, 'st-btn st-btn-primary');
        goBtn.type = 'button';
        goBtn.style.alignSelf = 'flex-start';
        goBtn.style.marginTop = '8px';
        if (noRepos && repoActionIds.has(page.actionId)) {
          goBtn.disabled = true;
          goBtn.title = '当前工作区未发现受管仓库';
        }
        goBtn.addEventListener('click', () => triggerGuideAction(page.actionId));
        box.append(goBtn);
      }
      pGrid.append(box);
    }
    pCard.append(pGrid);
    host.append(pCard);
  }

  // 五、状态流转图与三层双向互锁原理图（双主题 SVG 流程图 + 规则速查表）
  const diagCard = el('div', null, 'st-card st-guide-section');
  diagCard.id = 'st-guide-sec-diagrams';
  diagCard.append(el('h2', '五、状态流转图与三层双向互锁原理图', ''));
  diagCard.append(el('h3', '1. 审阅五态流转图（自动感知与手动签收）', ''));
  const svgWrap1 = el('div', null, 'st-guide-svg-wrap');
  svgWrap1.append(buildReviewStatusFlowSvg(document));
  diagCard.append(svgWrap1);

  const tbl = el('table', null, 'st-prose-table');
  const thead = el('thead');
  const headTr = el('tr');
  for (const h of ['状态标识', '触发与自动感知条件', '业务含义']) headTr.append(el('th', h));
  thead.append(headTr);
  const tbody = el('tbody');
  for (const r of g.statusRules || []) {
    const tr = el('tr');
    const td1 = el('td');
    td1.append(el('strong', r.badge), document.createTextNode(' ('), el('code', r.code), document.createTextNode(')'));
    tr.append(td1, elRich('td', r.trigger), elRich('td', r.meaning));
    tbody.append(tr);
  }
  tbl.append(thead, tbody);
  diagCard.append(wrapProseTable(tbl));

  if (g.alignmentGuide) {
    diagCard.append(el('h3', '2. 高阶 ⇄ 详设 ⇄ 代码测试三层双向互锁图', ''));
    const svgWrap2 = el('div', null, 'st-guide-svg-wrap');
    svgWrap2.append(buildTriLayerLockSvg(document));
    diagCard.append(svgWrap2);

    const satTbl = el('table', null, 'st-prose-table');
    const satHead = el('thead');
    const satHr = el('tr');
    satHr.append(el('th', '满足概况（机器派生）'), el('th', '严格判定条件与业务含义'));
    satHead.append(satHr);
    const satBody = el('tbody');
    for (const st of g.alignmentGuide.satisfactionStates || []) {
      const tr = el('tr');
      const td1 = el('td');
      td1.append(el('strong', st.badge), document.createTextNode(' ('), el('code', st.code), document.createTextNode(')'));
      tr.append(td1, elRich('td', st.meaning));
      satBody.append(tr);
    }
    satTbl.append(satHead, satBody);

    const driftTbl = el('table', null, 'st-prose-table');
    const dHead = el('thead');
    const dHr = el('tr');
    dHr.append(el('th', '告警徽章与错误码'), el('th', '识别到什么问题'), el('th', '推荐处理动作'));
    dHead.append(dHr);
    const dBody = el('tbody');
    for (const dr of g.alignmentGuide.driftChecks || []) {
      const tr = el('tr');
      const td1 = el('td');
      td1.append(el('strong', dr.badge), document.createTextNode(' ('), el('code', dr.code), document.createTextNode(')'));
      tr.append(td1, elRich('td', dr.meaning), elRich('td', dr.action));
      dBody.append(tr);
    }
    driftTbl.append(dHead, dBody);
    const driftWrap = wrapProseTable(driftTbl);
    driftWrap.style.marginTop = '12px';
    diagCard.append(wrapProseTable(satTbl), driftWrap);
  }
  if (Array.isArray(g.shortcutsAndGuards) && g.shortcutsAndGuards.length > 0) {
    diagCard.append(el('h3', '3. 常用操作防呆与快捷键速查', ''));
    const scTbl = el('table', null, 'st-prose-table');
    const scHead = el('thead');
    const scHr = el('tr');
    scHr.append(el('th', '快捷键 / 触发行为'), el('th', '精确结果与防呆保护'));
    scHead.append(scHr);
    const scBody = el('tbody');
    for (const row of g.shortcutsAndGuards) {
      const tr = el('tr');
      const td1 = el('td');
      td1.append(el('code', row.key));
      tr.append(td1, elRich('td', row.desc));
      scBody.append(tr);
    }
    scTbl.append(scHead, scBody);
    diagCard.append(wrapProseTable(scTbl));
  }
  host.append(diagCard);

  // 六、高频疑问解答 FAQ & 折叠脚本附录
  if (Array.isArray(g.faq) && g.faq.length > 0) {
    const fCard = el('div', null, 'st-card st-guide-section');
    fCard.id = 'st-guide-sec-faq';
    fCard.append(el('h2', '六、高频疑问解答 FAQ', ''));
    for (const f of g.faq) {
      const fBox = el('div', null, 'st-reading-step');
      fBox.style.marginBottom = '8px';
      fBox.append(elRich('strong', `Q：${f.q}`), elRich('p', `A：${f.a}`, 'st-muted-xs'));
      fBox.lastChild.style.margin = '4px 0 0';
      fCard.append(fBox);
    }
    const cliDet = el('details', null, 'st-details-box');
    cliDet.append(elRich('summary', '附录：脚本自动化 CLI 与 `.studio-workspace.json` 配置参考（日常由智能体代劳，按需展开）'));
    const cliBody = el('div', null, 'st-details-body');
    cliBody.append(el('pre', [
      '# 只读探测当前仓库角色（单仓 / 高阶仓 / 子技能项目）与推荐启动参数',
      'npx skill-family-studio inspect-setup --root /absolute/project/path --json',
      '',
      '# 按单仓或关联套组安全生成 .studio-workspace.json',
      'npx skill-family-studio init-workspace --root /absolute/project/path --mode related',
      '',
      '# 幂等守护启动或复用单端口控制台（若已有实例未收录当前仓，会自动隔离分配空闲端口）',
      'npx skill-family-studio ensure --root /absolute/project/path --port 57630',
      '',
      '# 离线导出设计态、双向对齐与运行态快照',
      'npx skill-family-studio snapshot --root /absolute/project/path',
      '',
      '# 核验本地 Node.js 版本、离线前端资产与仓库发现状态',
      'npx skill-family-studio doctor --root /absolute/project/path',
    ].join('\n'), 'st-code-block'));
    cliBody.append(
      elRich('p', '声明式多仓配置 `.studio-workspace.json` 示例（可放在高阶规划仓根目录，或等价写入 `artifact-graph.config.yaml` 顶层 `studio` 节）：', 'st-muted-xs'),
      el('pre', [
        '{',
        '  "schemaVersion": "1.0",',
        '  "role": "portfolio",',
        '  "title": "我的业务域规划工作区",',
        '  "scanRoots": ["..", "../sub-skills"],',
        '  "groupLabels": { "my-domain": "业务域技能族" },',
        '  "collections": [',
        '    { "id": "domain-stories", "kind": "lifecycle-story-pack", "storiesJson": "artifacts/stories/stories.json", "explanationsDir": "artifacts/stories/explanations" },',
        '    { "id": "business-diagrams", "kind": "archify-model-scenes", "manifestJson": "artifacts/diagrams/model-and-scenes.json" }',
        '  ]',
        '}',
      ].join('\n'), 'st-code-block'),
    );
    cliDet.append(cliBody);
    fCard.append(cliDet);
    host.append(fCard);
  }
}

let graphResizeObserver = null;
let graphResizeRafId = 0;

function renderGraphPanel() {
  const host = document.getElementById('st-panel-graph');
  if (!host) return;
  host.replaceChildren();
  if (graphAbortCtrl) { graphAbortCtrl.abort(); graphAbortCtrl = null; }
  if (graphResizeRafId) { cancelAnimationFrame(graphResizeRafId); graphResizeRafId = 0; }
  if (graphResizeObserver) { graphResizeObserver.disconnect(); graphResizeObserver = null; }
  if (state.repos.length === 0) {
    const empty = el('div', null, 'st-card st-guide-section');
    empty.append(
      el('h3', '当前工作区未发现受管仓库', ''),
      el('p', '请从包含 artifact-graph.config.yaml 的技能族目录启动，或直接点击下方按钮添加本地项目仓库。', 'st-muted-xs'),
    );
    empty.firstChild.style.marginTop = '0';
    const addBtn = el('button', '＋ 添加本地项目', 'st-btn st-btn-primary');
    addBtn.type = 'button';
    addBtn.disabled = !state.writable;
    addBtn.addEventListener('click', () => openAddRepoModal({ allowUnconfigured: true }));
    empty.append(addBtn);
    host.append(empty);
    return;
  }
  if (!state.snap) { host.append(el('p', '正在加载仓库制品图谱…', 'st-muted-xs')); return; }

  const split = el('div', null, `st-graph-split${state.fullscreenGraph ? ' is-fullscreen' : ''}`);
  const leftCard = el('div', null, 'st-card');
  const toolbar = el('div', null, 'st-graph-toolbar');

  const syncArchifyDefaultDoc = fig => {
    state.archifySelectedNode = null;
    state.selectedAnchor = null;
    if (fig?.docPageId) {
      const docItem = resolveStudioItemByPageId(fig.docPageId);
      if (docItem) state.selectedUid = docItem.uid;
    }
  };

  const modeControls = el('div', null, 'st-graph-controls');
  if ((state.snap.archifyDiagrams || []).length > 0) {
    const dagBtn = el('button', `制品依赖图谱 (${state.snap.nodes.length})`, `st-btn${state.graphMode === 'dag' ? ' is-active' : ''}`);
    dagBtn.type = 'button';
    dagBtn.title = GLOSSARY.graphVsArchify?.short || '';
    dagBtn.addEventListener('click', () => {
      state.graphMode = 'dag';
      state.archifySelectedNode = null;
      state.selectedAnchor = null;
      renderGraphPanel();
    });
    const archBtn = el('button', `Archify 业务逻辑图 (${state.snap.archifyDiagrams.length})`, `st-btn${state.graphMode === 'archify' ? ' is-active' : ''}`);
    archBtn.type = 'button';
    archBtn.title = GLOSSARY.graphVsArchify?.short || '';
    archBtn.addEventListener('click', () => {
      state.graphMode = 'archify';
      syncArchifyDefaultDoc(state.snap.archifyDiagrams[state.archifyIdx]);
      renderGraphPanel();
    });
    modeControls.append(dagBtn, archBtn);
  }
  if (!isCleanShellActive()) {
    const guidedBtn = el('button', '开始按推荐顺序审阅', 'st-btn st-btn-primary');
    guidedBtn.type = 'button';
    guidedBtn.addEventListener('click', startGuidedReview);
    modeControls.append(guidedBtn);
  }

  const rightCard = el('aside', null, 'st-card st-graph-inspector');
  const floatBar = el('div', null, 'st-archify-float-bar');
  floatBar.hidden = true;
  let fsBtnRef = null;
  let zoomBadgeBtn = null;
  let svgRef = null;
  let currentLayout = null;
  let applyArchifyZoom = () => {};

  const canvasControls = el('div', null, 'st-graph-controls');
  let paintSvgCanvas = () => {};

  const locatorBar = el('div', null, 'st-graph-locator-bar');
  const locatorLeft = el('div', null, 'st-graph-controls');
  const locatorRight = el('div', null, 'st-graph-controls');
  locatorBar.append(locatorLeft, locatorRight);

  const updateLocatorBar = () => {
    locatorLeft.replaceChildren();
    locatorRight.replaceChildren();
    const curNode = (state.snap.nodes || []).find(n => n.uid === state.selectedUid) || null;
    if (!curNode) {
      const nonDagItem = (state.snap.reviewItems || []).find(i => i.uid === state.selectedUid);
      if (nonDagItem) {
        locatorLeft.append(
          el('span', '当前位置：', 'st-muted-xs'),
          el('span', '非图谱附属文稿', 'st-badge st-badge-zinc'),
          el('strong', nonDagItem.title || nonDagItem.code || nonDagItem.uid),
          el('span', `(${nonDagItem.code || nonDagItem.uid} | 可在右侧继续阅读签收)`, 'st-muted-xs'),
        );
      } else {
        locatorLeft.append(el('span', '当前位置：请点击任意图谱节点查看上下游依赖与正文（节点坐标始终保持恒定）', 'st-muted-xs'));
      }
      if (state.fullscreenGraph) {
        const openSide = el('button', '退出全屏对照右侧正文 →', isCleanShellActive() ? 'st-btn' : 'st-btn st-btn-primary');
        openSide.type = 'button';
        openSide.addEventListener('click', () => {
          state.fullscreenGraph = false;
          split.classList.remove('is-fullscreen');
          if (fsBtnRef) { fsBtnRef.classList.remove('is-active'); fsBtnRef.textContent = '全屏画布'; }
          updateLocatorBar();
        });
        locatorRight.append(openSide);
      }
      return;
    }
    const edges = state.snap.edges || [];
    const upEdges = edges.filter(e => e.to === curNode.uid);
    const downEdges = edges.filter(e => e.from === curNode.uid);
    const layerBadge = el('span', curNode.layerLabel || curNode.layer, 'st-badge st-badge-indigo');
    layerBadge.title = GLOSSARY[`layer:${curNode.layer}`]?.short || '';
    const nodeHumanTitle = humanizeDocumentBaseTitle(curNode.path || '', curNode.title || '') || curNode.title || '图谱节点';
    locatorLeft.dataset.nodeCode = String(curNode.code || '');
    locatorLeft.dataset.uid = String(curNode.uid || '');
    const curTitleEl = el('strong', nodeHumanTitle, 'st-primary-title');
    if (curNode.code) curTitleEl.dataset.nodeCode = curNode.code;
    curTitleEl.title = formatEntityHoverTooltip({
      title: nodeHumanTitle,
      id: curNode.code || curNode.uid || '',
      path: curNode.path || '',
    });
    locatorLeft.append(
      el('span', '当前位置：', 'st-muted-xs'),
      layerBadge,
      curTitleEl,
      el('span', `上游 ${upEdges.length} 项 / 下游 ${downEdges.length} 项`, 'st-muted-xs'),
    );
    if (state.focusSubgraph && upEdges.length === 0 && downEdges.length === 0) {
      locatorLeft.append(el('span', '当前节点暂无上下游连线', 'st-badge st-badge-amber'));
    }
    const EDGE_KIND_LABELS_ZH = {
      implements: '代码实现',
      verifies: '验证覆盖',
      covers: '场景覆盖',
      'derives-from': '派生自',
    };
    const neighborEdges = [...upEdges, ...downEdges];
    const edgeKinds = [...new Set(neighborEdges.map(e => e.kind))].slice(0, 3);
    for (const ek of edgeKinds) {
      if (['implements', 'verifies', 'covers', 'derives-from'].includes(ek)) {
        const sampleEdge = neighborEdges.find(e => e.kind === ek);
        const humanEdgeKind = (sampleEdge?.kindLabel && sampleEdge.kindLabel !== ek)
          ? sampleEdge.kindLabel
          : (EDGE_KIND_LABELS_ZH[ek] || ek);
        const edgeBadge = el('span', humanEdgeKind, 'st-badge st-badge-zinc');
        edgeBadge.dataset.edgeKind = ek;
        edgeBadge.title = GLOSSARY[`edge:${ek}`]?.short || ek;
        locatorLeft.append(edgeBadge);
      }
    }
    if (state.fullscreenGraph) {
      const openSide = el('button', '退出全屏对照右侧正文 →', isCleanShellActive() ? 'st-btn' : 'st-btn st-btn-primary');
      openSide.type = 'button';
      openSide.addEventListener('click', () => {
        state.fullscreenGraph = false;
        split.classList.remove('is-fullscreen');
        if (fsBtnRef) { fsBtnRef.classList.remove('is-active'); fsBtnRef.textContent = '全屏画布'; }
        updateLocatorBar();
      });
      locatorRight.append(openSide);
    }
  };

  if (state.graphMode === 'archify' && !(state.snap.archifyDiagrams || []).length) {
    state.graphMode = 'dag';
  }
  if (state.graphMode === 'dag') {
    const mkCtrl = (label, active, onClick) => {
      const b = el('button', label, `st-btn${active ? ' is-active' : ''}`);
      b.type = 'button';
      b.addEventListener('click', onClick);
      return b;
    };
    const applyZoomInPlace = () => {
      if (svgRef && currentLayout) {
        svgRef.style.width = `${Math.round(currentLayout.renderWidth * state.zoom)}px`;
        svgRef.style.height = `${Math.round(currentLayout.height * state.zoom)}px`;
      }
      if (zoomBadgeBtn) zoomBadgeBtn.textContent = `${Math.round(state.zoom * 100)}%`;
    };

    const subBtn = mkCtrl('仅看上下游关联子图', state.focusSubgraph, () => {
      state.focusSubgraph = !state.focusSubgraph;
      subBtn.classList.toggle('is-active', state.focusSubgraph);
      updateLocatorBar();
      paintSvgCanvas();
    });
    subBtn.title = GLOSSARY.subgraphOnly?.short || '';
    const zoomOutBtn = mkCtrl('－', false, () => {
      state.zoom = Math.max(0.4, Number((state.zoom - 0.15).toFixed(2)));
      applyZoomInPlace();
    });
    zoomBadgeBtn = el('span', `${Math.round(state.zoom * 100)}%`, 'st-zoom-readout');
    const zoomInBtn = mkCtrl('＋', false, () => {
      state.zoom = Math.min(2.4, Number((state.zoom + 0.15).toFixed(2)));
      applyZoomInPlace();
    });
    const resetBtn = mkCtrl('重置视角', false, () => {
      state.zoom = 1; state.panX = 0; state.panY = 0; state.focusSubgraph = false;
      subBtn.classList.remove('is-active');
      applyZoomInPlace();
      updateLocatorBar();
      paintSvgCanvas();
    });
    fsBtnRef = mkCtrl(state.fullscreenGraph ? '退出全屏' : '全屏画布', state.fullscreenGraph, () => {
      state.fullscreenGraph = !state.fullscreenGraph;
      split.classList.toggle('is-fullscreen', state.fullscreenGraph);
      fsBtnRef.classList.toggle('is-active', state.fullscreenGraph);
      fsBtnRef.textContent = state.fullscreenGraph ? '退出全屏' : '全屏画布';
      updateLocatorBar();
    });
    canvasControls.append(
      subBtn,
      zoomOutBtn, zoomBadgeBtn, zoomInBtn, resetBtn, fsBtnRef,
    );
  } else {
    const totalArch = state.snap.archifyDiagrams.length;
    const curFig = state.snap.archifyDiagrams[state.archifyIdx];
    const docMatch = curFig?.docPageId ? resolveStudioItemByPageId(curFig.docPageId) : null;
    if (totalArch > 1) {
      const prevArch = el('button', '◀ 上一张', 'st-btn');
      prevArch.type = 'button';
      prevArch.addEventListener('click', () => {
        state.archifyIdx = (state.archifyIdx - 1 + totalArch) % totalArch;
        syncArchifyDefaultDoc(state.snap.archifyDiagrams[state.archifyIdx]);
        renderGraphPanel();
      });
      const sel = el('select', null, 'st-select');
      sel.style.width = 'auto';
      state.snap.archifyDiagrams.forEach((d, idx) => {
        const opt = el('option', `${idx + 1}. ${d.title}`);
        opt.value = String(idx);
        if (idx === state.archifyIdx) opt.selected = true;
        sel.append(opt);
      });
      sel.addEventListener('change', () => {
        state.archifyIdx = Number(sel.value) || 0;
        syncArchifyDefaultDoc(state.snap.archifyDiagrams[state.archifyIdx]);
        renderGraphPanel();
      });
      const nextArch = el('button', '下一张 ▶', 'st-btn');
      nextArch.type = 'button';
      nextArch.addEventListener('click', () => {
        state.archifyIdx = (state.archifyIdx + 1) % totalArch;
        syncArchifyDefaultDoc(state.snap.archifyDiagrams[state.archifyIdx]);
        renderGraphPanel();
      });
      canvasControls.append(prevArch, sel, nextArch);
    } else if (curFig) {
      canvasControls.append(el('span', `当前业务图：${curFig.title}`, 'st-badge st-badge-indigo'));
    }
    if (docMatch) {
      const docHuman = humanizeDocumentBaseTitle(docMatch.path || '', docMatch.title || '') || docMatch.title || '关联说明';
      const docBadge = el('span', `关联正文：${docHuman}`, 'st-badge st-badge-zinc');
      if (docMatch.code) docBadge.dataset.nodeCode = docMatch.code;
      docBadge.title = formatEntityHoverTooltip({
        title: docHuman,
        id: docMatch.code || docMatch.uid || '',
        path: docMatch.path || '',
      });
      canvasControls.append(docBadge);
    }
    const archOutBtn = el('button', '－', 'st-btn');
    archOutBtn.type = 'button';
    archOutBtn.title = '缩小内嵌业务图';
    archOutBtn.addEventListener('click', () => {
      state.archifyZoom = Math.max(0.5, Number((state.archifyZoom - 0.15).toFixed(2)));
      applyArchifyZoom();
    });
    zoomBadgeBtn = el('span', `${Math.round(state.archifyZoom * 100)}%`, 'st-zoom-readout');
    const archInBtn = el('button', '＋', 'st-btn');
    archInBtn.type = 'button';
    archInBtn.title = '放大内嵌业务图';
    archInBtn.addEventListener('click', () => {
      state.archifyZoom = Math.min(2.0, Number((state.archifyZoom + 0.15).toFixed(2)));
      applyArchifyZoom();
    });
    const archResetBtn = el('button', '1:1', 'st-btn');
    archResetBtn.type = 'button';
    archResetBtn.title = '恢复 100% 原始比例';
    archResetBtn.addEventListener('click', () => {
      state.archifyZoom = 1;
      applyArchifyZoom();
    });
    fsBtnRef = el('button', state.fullscreenGraph ? '退出全屏' : '全屏画布', `st-btn${state.fullscreenGraph ? ' is-active' : ''}`);
    fsBtnRef.type = 'button';
    fsBtnRef.addEventListener('click', () => {
      state.fullscreenGraph = !state.fullscreenGraph;
      split.classList.toggle('is-fullscreen', state.fullscreenGraph);
      fsBtnRef.classList.toggle('is-active', state.fullscreenGraph);
      fsBtnRef.textContent = state.fullscreenGraph ? '退出全屏' : '全屏画布';
      if (!state.fullscreenGraph) floatBar.hidden = true;
      applyArchifyZoom();
    });
    canvasControls.append(archOutBtn, zoomBadgeBtn, archInBtn, archResetBtn, fsBtnRef);
  }
  toolbar.append(modeControls, canvasControls);
  leftCard.append(toolbar);
  if (state.graphMode === 'dag') leftCard.append(locatorBar);

  if (state.graphMode === 'archify' && state.snap.archifyDiagrams[state.archifyIdx]) {
    const fig = state.snap.archifyDiagrams[state.archifyIdx];
    const curTheme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
    const stage = el('div', null, 'st-archify-stage');
    const zoomWrap = el('div', null, 'st-archify-zoom-wrap');
    const iframe = el('iframe', null, 'st-archify-frame');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.title = fig.title;
    iframe.src = `/api/studio/archify/${encodeURIComponent(state.repoId)}/${fig.htmlPath}?theme=${encodeURIComponent(curTheme)}&embed=1`;

    applyArchifyZoom = () => {
      const z = Math.max(0.5, Math.min(2.0, Number(state.archifyZoom) || 1));
      if (zoomBadgeBtn) zoomBadgeBtn.textContent = `${Math.round(z * 100)}%`;
      const baseH = Math.max(580, (window.innerHeight || 900) - (state.fullscreenGraph ? 124 : 142));
      if (Math.abs(z - 1) < 0.01) {
        zoomWrap.style.width = '100%';
        zoomWrap.style.height = `${baseH}px`;
        iframe.style.width = '100%';
        iframe.style.height = `${baseH}px`;
        iframe.style.transform = 'none';
      } else if (z < 1) {
        zoomWrap.style.width = '100%';
        zoomWrap.style.height = `${baseH}px`;
        iframe.style.width = `${(100 / z).toFixed(2)}%`;
        iframe.style.height = `${Math.round(baseH / z)}px`;
        iframe.style.transformOrigin = '0 0';
        iframe.style.transform = `scale(${z})`;
      } else {
        zoomWrap.style.width = `${Math.round(100 * z)}%`;
        zoomWrap.style.height = `${Math.round(baseH * z)}px`;
        iframe.style.width = '100%';
        iframe.style.height = `${baseH}px`;
        iframe.style.transformOrigin = '0 0';
        iframe.style.transform = `scale(${z})`;
      }
      try {
        iframe.contentWindow?.postMessage({ __studioArchifyHost: true, type: 'set-zoom', zoom: 1 }, '*');
      } catch {}
    };
    iframe.addEventListener('load', () => applyArchifyZoom());
    stage.addEventListener('wheel', ev => {
      if (ev.ctrlKey || ev.metaKey) {
        ev.preventDefault();
        state.archifyZoom = Math.min(2.0, Math.max(0.5, Number((state.archifyZoom + (ev.deltaY < 0 ? 0.1 : -0.1)).toFixed(2))));
        applyArchifyZoom();
      }
    }, { passive: false });

    const bindArchifyNodeSelection = (nodeId, nodeLabel) => {
      if (!nodeId) return;
      const allBindings = Array.isArray(fig.bindings) ? fig.bindings : [];
      const matched = allBindings.filter(b => b.nodeId === nodeId);
      const primary = matched.find(b => b.pageId === fig.docPageId) || matched[0] || (fig.docPageId ? { pageId: fig.docPageId, anchor: null } : null);
      const targetItem = resolveStudioItemByPageId(primary?.pageId || fig.docPageId);
      if (!targetItem) {
        showStudioToast(`图节点「${nodeLabel || nodeId}」暂无绑定的正文文档`, { tone: 'warn', durationMs: 3500 });
        return;
      }
      state.archifySelectedNode = { nodeId, label: nodeLabel || nodeId, bindings: matched };
      state.selectedUid = targetItem.uid;
      state.selectedAnchor = primary?.anchor || null;
      mountDocumentReader(rightCard, targetItem, {
        anchorId: state.selectedAnchor,
        archifyContext: state.archifySelectedNode,
        inGraphInspector: true,
      });
      if (state.fullscreenGraph) {
        floatBar.replaceChildren();
        floatBar.append(
          el('span', `已选中图节点「${nodeLabel || nodeId}」，定位至：${targetItem.code || targetItem.title}${primary?.anchor ? ` #${primary.anchor}` : ''}（共 ${matched.length} 处关联）`),
          (() => {
            const openBtn = el('button', '退出全屏对照右侧正文 →', isCleanShellActive() ? 'st-btn' : 'st-btn st-btn-primary');
            openBtn.type = 'button';
            openBtn.style.height = '26px';
            openBtn.addEventListener('click', () => {
              state.fullscreenGraph = false;
              split.classList.remove('is-fullscreen');
              if (fsBtnRef) { fsBtnRef.classList.remove('is-active'); fsBtnRef.textContent = '全屏画布'; }
              floatBar.hidden = true;
            });
            return openBtn;
          })(),
        );
        floatBar.hidden = false;
      }
    };

    graphAbortCtrl = new AbortController();
    window.addEventListener('message', ev => {
      if (ev.source !== iframe.contentWindow) return;
      const msg = ev.data;
      if (!msg || msg.__studioArchify !== true) return;
      if (msg.type === 'node-click' && msg.nodeId) {
        bindArchifyNodeSelection(String(msg.nodeId), String(msg.label || msg.nodeId));
      } else if (msg.type === 'focus-search') {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, ctrlKey: true, bubbles: true, cancelable: true }));
      } else if (msg.type === 'escape' && state.fullscreenGraph) {
        state.fullscreenGraph = false;
        split.classList.remove('is-fullscreen');
        if (fsBtnRef) { fsBtnRef.classList.remove('is-active'); fsBtnRef.textContent = '全屏画布'; }
        floatBar.hidden = true;
      }
    }, { signal: graphAbortCtrl.signal });

    zoomWrap.append(iframe);
    stage.append(floatBar, zoomWrap);
    applyArchifyZoom();
    leftCard.append(stage);
  } else {
    const viewport = el('div', null, 'st-graph-viewport');
    viewport.id = 'st-graph-viewport';
    const SVG_NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'st-graph-svg');
    svgRef = svg;
    viewport.append(svg);
    leftCard.append(viewport);

    const updateSelectionInPlace = () => {
      svg.querySelectorAll('.st-node-group').forEach(g => {
        g.classList.toggle('is-selected', g.dataset.uid === state.selectedUid);
      });
      svg.querySelectorAll('.st-edge-path').forEach(p => {
        const hi = Boolean(state.selectedUid && (p.dataset.from === state.selectedUid || p.dataset.to === state.selectedUid));
        p.classList.toggle('is-hi', hi);
      });
      updateLocatorBar();
      const nextItem = (state.snap.reviewItems || []).find(i => i.uid === state.selectedUid)
        || (state.snap.nodes || []).find(n => n.uid === state.selectedUid) || null;
      mountDocumentReader(rightCard, nextItem, { inGraphInspector: true });
    };

    paintSvgCanvas = () => {
      const prevTop = viewport.scrollTop;
      const prevLeft = viewport.scrollLeft;
      const cw = Math.max(360, viewport.clientWidth || window.innerWidth - (state.fullscreenGraph ? 60 : 540));
      const layout = computeAdaptiveGraphLayout(state.snap, {
        containerWidth: cw,
        fitWidth: true,
        wrapGrid: true,
        focusMode: state.focusSubgraph ? 'subgraph' : 'all',
        selectedUid: state.selectedUid,
      });
      currentLayout = layout;
      svg.replaceChildren();
      svg.setAttribute('viewBox', `0 0 ${layout.width} ${layout.height}`);
      svg.style.width = `${Math.round(layout.renderWidth * state.zoom)}px`;
      svg.style.height = `${Math.round(layout.height * state.zoom)}px`;
      svg.style.transform = `translate(${state.panX}px, ${state.panY}px)`;

      const svgEl = (tag, attrs) => {
        const n = document.createElementNS(SVG_NS, tag);
        for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
        return n;
      };
      for (const b of layout.bands) {
        svg.append(svgEl('rect', { x: b.x, y: b.y, width: b.w, height: b.h, rx: 10, class: 'st-lane-rect' }));
      }
      for (const e of layout.edges) {
        const hi = state.selectedUid && (e.from === state.selectedUid || e.to === state.selectedUid);
        const pEl = svgEl('path', { d: e.path, class: `st-edge-path${hi ? ' is-hi' : ''}` });
        pEl.dataset.from = e.from;
        pEl.dataset.to = e.to;
        svg.append(pEl);
      }
      const nodesByLayer = new Map();
      for (const nd of layout.nodes) {
        const lk = nd.layer || '__all__';
        if (!nodesByLayer.has(lk)) nodesByLayer.set(lk, []);
        nodesByLayer.get(lk).push(nd);
      }
      const bandByLayer = new Map();
      const uniformPendingLayers = new Set();
      const uniformTypeByLayer = new Map();
      for (const b of layout.bands) {
        bandByLayer.set(b.id, b);
        const layerList = nodesByLayer.get(b.id) || [];
        const pendingCnt = layerList.filter(n => getEffectiveStatus(n.target || n.uid) === 'pending').length;
        const allPending = layerList.length >= 2 && pendingCnt === layerList.length;
        if (allPending) uniformPendingLayers.add(b.id);
        const distinctTypes = new Set(layerList.map(n => String(n.typeLabel || '').trim()).filter(Boolean));
        if (layerList.length >= 2 && distinctTypes.size === 1) {
          uniformTypeByLayer.set(b.id, [...distinctTypes][0]);
        }
        const labelTxt = `${b.label}（${b.total} 项${allPending ? ' | 待审阅' : ''}${b.rows > 1 ? ` | ${b.rows} 行` : ''}）`;
        const pillW = Math.min(b.w - 24, Math.max(132, Math.round(labelTxt.length * 12.2 + 24)));
        const pillG = svgEl('g', { class: 'st-lane-header-group' });
        pillG.append(svgEl('rect', { x: b.x + 12, y: b.y + 9, width: pillW, height: 25, rx: 12.5, class: 'st-lane-pill' }));
        const lt = svgEl('text', { x: b.x + 24, y: b.y + 26, class: 'st-lane-title' });
        lt.textContent = labelTxt;
        pillG.append(lt);
        svg.append(pillG);
      }
      const svgNodeDisambigByUid = new Map();
      for (const layerNodes of nodesByLayer.values()) {
        const layerDisambig = computeDisambiguatedLabels(layerNodes, {
          getTitle: n => humanizeDocumentBaseTitle(n.path || '', n.title || '') || n.title || '图谱节点',
          getId: n => n.code || n.uid,
          getContextHint: n => extractPathDisambiguator(n.path || '', n.code),
        });
        layerNodes.forEach((n, idx) => {
          svgNodeDisambigByUid.set(n.uid, layerDisambig[idx]);
        });
      }

      const GRAPH_NO_START_PUNCT = new Set(['、', '，', '。', '：', '；', '！', '？', '）', '】', '」', '』', '》', ']', ')', ',', '.', ':', ';']);
      const GRAPH_NO_END_PUNCT = new Set(['（', '【', '「', '『', '《', '(', '[']);
      const isGraphAsciiTokenChar = ch => Boolean(ch && /[A-Za-z0-9._]/.test(ch));
      const splitGraphNodeTwoLines = (text, maxLine1, maxLine2) => {
        const src = String(text || '').trim();
        if (src.length <= maxLine1) {
          return { singleLine: true, line1: src, line2: '', isTrunc: false };
        }
        let cut = maxLine1;
        if (isGraphAsciiTokenChar(src[cut - 1]) && isGraphAsciiTokenChar(src[cut])) {
          const minBack = Math.max(1, cut - 5);
          for (let k = cut - 1; k >= minBack; k -= 1) {
            const prevCh = src[k - 1];
            if (/\s/.test(prevCh) || prevCh === '-' || prevCh === '/' || !isGraphAsciiTokenChar(prevCh)) {
              cut = k;
              break;
            }
          }
        }
        if (cut < src.length && GRAPH_NO_START_PUNCT.has(src[cut])) {
          if (cut + 1 < src.length && !GRAPH_NO_START_PUNCT.has(src[cut + 1])) {
            cut += 1;
          } else if (cut > 1) {
            cut -= 1;
          }
        }
        if (cut > 1 && GRAPH_NO_END_PUNCT.has(src[cut - 1])) {
          cut -= 1;
        }
        const l1 = src.slice(0, cut).replace(/\s+$/, '');
        const rest = src.slice(cut).replace(/^\s+/, '');
        if (!rest) {
          return { singleLine: true, line1: l1, line2: '', isTrunc: false };
        }
        const isTrunc = rest.length > maxLine2;
        const l2 = isTrunc ? `${rest.slice(0, Math.max(1, maxLine2 - 1)).replace(/\s+$/, '')}…` : rest;
        return { singleLine: false, line1: l1, line2: l2, isTrunc };
      };

      for (const nd of layout.nodes) {
        const eff = getEffectiveStatus(nd.target || nd.uid);
        const sm = STATUS_META[eff] || STATUS_META.pending;
        const dNode = svgNodeDisambigByUid.get(nd.uid);
        const ndHumanTitle = dNode?.title || humanizeDocumentBaseTitle(nd.path || '', nd.title || '') || nd.title || '图谱节点';
        const ndFullTitle = dNode?.fullLabel || ndHumanTitle;
        const parentBand = bandByLayer.get(nd.layer) || null;
        const isUniformPending = eff === 'pending' && uniformPendingLayers.has(nd.layer);
        const g = svgEl('g', { class: `st-node-group${nd.uid === state.selectedUid ? ' is-selected' : ''}` });
        g.dataset.uid = nd.uid;
        if (nd.code) g.dataset.nodeCode = nd.code;
        if (dNode?.isColliding) g.dataset.disambig = '1';
        const fullHoverText = formatEntityHoverTooltip({
          title: `${ndHumanTitle}${nd.code ? ` (${nd.code})` : ''}`,
          id: nd.code || nd.uid || '',
          path: nd.path || '',
        });
        const svgTitleEl = svgEl('title', {});
        svgTitleEl.textContent = fullHoverText;
        g.append(
          svgTitleEl,
          svgEl('rect', { x: nd.x, y: nd.y, width: nd.w, height: nd.h, rx: 6, class: 'st-node-rect' }),
        );
        const statusReservePx = isUniformPending ? 22 : 76;
        const charsLine1 = Math.max(9, Math.floor((nd.w - statusReservePx - 16) / 13));
        const charsLine2 = Math.max(11, Math.floor((nd.w - 22) / 13));
        const tTxt = svgEl('text', { x: nd.x + 10, y: nd.y + 20, class: 'st-node-title' });
        const splitTitle = splitGraphNodeTwoLines(ndFullTitle, charsLine1, charsLine2);
        if (splitTitle.singleLine) {
          tTxt.textContent = splitTitle.line1;
        } else {
          if (splitTitle.isTrunc) {
            g.setAttribute('data-overflow-tooltip', fullHoverText);
          }
          const ts1 = svgEl('tspan', { x: nd.x + 10, y: nd.y + 19 });
          ts1.textContent = splitTitle.line1;
          const ts2 = svgEl('tspan', { x: nd.x + 10, y: nd.y + 37 });
          ts2.textContent = splitTitle.line2;
          tTxt.append(ts1, ts2);
        }
        const sTxt = svgEl('text', { x: nd.x + nd.w - 10, y: nd.y + 19, 'text-anchor': 'end', fill: sm.color, class: 'st-node-status' });
        sTxt.textContent = isUniformPending ? sm.dot : `${sm.dot} ${sm.label}`;
        g.append(tTxt, sTxt);

        const rawTypeLine = String(nd.typeLabel || '').trim();
        const bandLbl = String(parentBand?.label || '').trim();
        const isDuplicateBandType = !rawTypeLine
          || rawTypeLine === bandLbl
          || (bandLbl && bandLbl.includes(rawTypeLine))
          || uniformTypeByLayer.get(nd.layer) === rawTypeLine;
        if (!isDuplicateBandType) {
          const cTxt = svgEl('text', { x: nd.x + 10, y: nd.y + 56, class: 'st-node-code' });
          const maxCodeChars = Math.max(12, Math.floor((nd.w - 20) / 8));
          cTxt.textContent = rawTypeLine.length > maxCodeChars ? `${rawTypeLine.slice(0, maxCodeChars - 1)}…` : rawTypeLine;
          g.append(cTxt);
        }
        g.addEventListener('click', ev => {
          ev.stopPropagation();
          state.selectedUid = nd.uid;
          if (state.focusSubgraph) {
            paintSvgCanvas();
            updateSelectionInPlace();
          } else {
            // 原地高亮连线与更新阅读器，全图坐标与滚动条 100% 恒定不动且不强退全屏
            updateSelectionInPlace();
          }
        });
        svg.append(g);
      }
      viewport.scrollTop = prevTop;
      viewport.scrollLeft = prevLeft;
    };

    viewport.addEventListener('wheel', ev => {
      if (ev.ctrlKey || ev.metaKey) {
        ev.preventDefault();
        state.zoom = Math.min(2.4, Math.max(0.4, Number((state.zoom + (ev.deltaY < 0 ? 0.1 : -0.1)).toFixed(2))));
        if (svgRef && currentLayout) {
          svgRef.style.width = `${Math.round(currentLayout.renderWidth * state.zoom)}px`;
          svgRef.style.height = `${Math.round(currentLayout.height * state.zoom)}px`;
        }
        if (zoomBadgeBtn) zoomBadgeBtn.textContent = `${Math.round(state.zoom * 100)}%`;
      }
    }, { passive: false });

    let dragging = false, sx = 0, sy = 0;
    graphAbortCtrl = new AbortController();
    viewport.addEventListener('mousedown', ev => {
      if (ev.target.closest('.st-node-group')) return;
      dragging = true; sx = ev.clientX - state.panX; sy = ev.clientY - state.panY;
      viewport.classList.add('is-panning');
    });
    window.addEventListener('mousemove', ev => {
      if (!dragging) return;
      state.panX = ev.clientX - sx; state.panY = ev.clientY - sy;
      svg.style.transform = `translate(${state.panX}px, ${state.panY}px)`;
    }, { signal: graphAbortCtrl.signal });
    window.addEventListener('mouseup', () => {
      dragging = false;
      viewport.classList.remove('is-panning');
    }, { signal: graphAbortCtrl.signal });

    graphResizeObserver = new ResizeObserver(() => {
      if (graphResizeRafId) cancelAnimationFrame(graphResizeRafId);
      graphResizeRafId = requestAnimationFrame(() => {
        graphResizeRafId = 0;
        paintSvgCanvas();
      });
    });
    graphResizeObserver.observe(viewport);
    graphResizeRafId = requestAnimationFrame(() => {
      graphResizeRafId = 0;
      paintSvgCanvas();
    });
    updateLocatorBar();
  }

  const activeItem = (state.snap.reviewItems || []).find(i => i.uid === state.selectedUid)
    || (state.snap.nodes || []).find(n => n.uid === state.selectedUid) || null;
  mountDocumentReader(rightCard, activeItem, { inGraphInspector: true });

  if (!state.fullscreenGraph) {
    let savedPct = 55;
    try {
      const rawPct = Number(typeof localStorage !== 'undefined' ? localStorage.getItem('studio.graph.splitPct') : 55);
      if (Number.isFinite(rawPct) && rawPct >= 34 && rawPct <= 66) savedPct = rawPct;
    } catch {}
    split.classList.add('has-resizer');
    split.style.setProperty('--graph-left-pct', `${savedPct}%`);
    const resizer = el('div', null, 'st-graph-resizer');
    resizer.setAttribute('role', 'separator');
    resizer.setAttribute('aria-orientation', 'vertical');
    resizer.setAttribute('aria-label', '调整图谱画布与文档阅读器宽度比例');
    resizer.tabIndex = 0;
    const applySplitPct = nextPct => {
      const clamped = Math.max(34, Math.min(66, Math.round(nextPct * 10) / 10));
      split.style.setProperty('--graph-left-pct', `${clamped}%`);
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem('studio.graph.splitPct', String(clamped));
      } catch {}
    };
    resizer.addEventListener('pointerdown', ev => {
      ev.preventDefault();
      resizer.setPointerCapture?.(ev.pointerId);
      const onMove = moveEv => {
        const rect = split.getBoundingClientRect();
        if (!rect || rect.width < 740) return;
        const minPct = (360 / rect.width) * 100;
        const maxPct = 100 - minPct;
        const raw = ((moveEv.clientX - rect.left) / rect.width) * 100;
        applySplitPct(Math.max(minPct, Math.min(maxPct, raw)));
      };
      const onUp = () => {
        resizer.removeEventListener('pointermove', onMove);
        resizer.removeEventListener('pointerup', onUp);
        resizer.removeEventListener('pointercancel', onUp);
      };
      resizer.addEventListener('pointermove', onMove);
      resizer.addEventListener('pointerup', onUp);
      resizer.addEventListener('pointercancel', onUp);
    });
    resizer.addEventListener('keydown', ev => {
      if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
        ev.preventDefault();
        const cur = Number.parseFloat(split.style.getPropertyValue('--graph-left-pct')) || 55;
        applySplitPct(cur + (ev.key === 'ArrowRight' ? 3 : -3));
      }
    });
    split.append(leftCard, resizer, rightCard);
  } else {
    split.append(leftCard, rightCard);
  }
  host.append(split);
}

function renderAlignmentOverview(host) {
  const wrap = el('div', null, 'st-alignment-panel');
  const al = state.alignment;
  if (!al) {
    wrap.append(el('div', '正在计算三层双向一致性与代码互锁体检…', 'st-card st-guide-section st-muted-xs'));
    host.append(wrap);
    return;
  }

  if (al.portfolio?.present) {
    const pf = al.portfolio;
    const sum = pf.summary || {};
    const card = el('div', null, 'st-card st-guide-section');
    const headRow = el('div', null, 'st-graph-toolbar');
    headRow.style.padding = '0 0 12px 0';
    const leftTitle = el('div');
    leftTitle.append(
      el('h2', pf.title || '高阶需求进展与双向对齐总览表', ''),
      el('p', '满足概况由下游存在性、摘要互锁与代码/测试双锁自动派生；悬停表头可查看口径规则，点击条目或下游胶囊可直接阅读原文或跨仓跳入子技能。', 'st-muted-xs'),
    );
    leftTitle.firstChild.style.margin = '0 0 4px 0';
    leftTitle.lastChild.style.margin = '0';

    const filterGroup = el('div', null, 'st-graph-controls');
    const stepNextBtn = el('button', '下一步：开始逐篇审阅正文 →', isCleanShellActive() ? 'st-btn' : 'st-btn st-btn-primary');
    stepNextBtn.type = 'button';
    stepNextBtn.addEventListener('click', startGuidedReview);
    const alertTotal = (sum.driftCount ?? 0) + (sum.missingCount ?? 0) + (sum.unallocated ?? 0);
    for (const [fKey, fDotTone, fLabel] of [
      ['all', null, `全部 (${sum.total ?? 0})`],
      ['alerts', 'rose', `双向告警 (${alertTotal})`],
      ['in_progress', 'indigo', `推进/部分 (${(sum.allocatedInProgress ?? 0) + (sum.partiallyAllocated ?? 0)})`],
      ['traceability_locked', 'indigo', `追溯双锁齐备 (${sum.traceabilityLocked ?? 0})`],
      ['verified', 'emerald', `已验证满足 (${sum.verifiedSatisfied ?? 0})`],
      ['not_applicable', 'zinc', `按处置不计 (${sum.notApplicable ?? 0})`],
    ]) {
      const b = el('button', null, `st-btn${state.alignFilter === fKey ? ' is-active' : ''}`);
      b.type = 'button';
      if (fDotTone) b.append(createStatusDotNode(document, fDotTone));
      b.append(el('span', fLabel));
      b.addEventListener('click', () => { state.alignFilter = fKey; renderReviewPanel(); });
      filterGroup.append(b);
    }
    filterGroup.append(stepNextBtn);
    const qInp = el('input', null, 'st-input');
    qInp.id = 'st-align-search';
    qInp.type = 'search';
    qInp.style.width = '240px';
    qInp.placeholder = '按需求标题、摘要、编号或目标仓搜索…';
    qInp.value = state.alignQuery;
    headRow.append(leftTitle, filterGroup);

    const searchBar = el('div', null, 'st-graph-controls');
    searchBar.style.margin = '10px 0';
    searchBar.append(qInp);

    const tblWrap = el('div', null, 'st-table-wrap');
    const tbl = el('table', null, 'st-prose-table');
    const thead = el('thead');
    const hr = el('tr');
    for (const [hLbl, tipKey] of [
      ['需求标题与摘要', 'col:alignItem'],
      ['业务处置与承接去向', 'col:alignDisposition'],
      ['实际满足度（机器派生）', 'col:alignSatisfaction'],
      ['双向对齐结论', 'col:alignHealth'],
    ]) {
      const th = el('th', hLbl);
      if (tipKey && GLOSSARY[tipKey]?.short) th.title = GLOSSARY[tipKey].short;
      hr.append(th);
    }
    thead.append(hr);
    const tbody = el('tbody');

    const paintRows = () => {
      tbody.replaceChildren();
      const q = state.alignQuery.trim().toLowerCase();
      const rows = (pf.items || []).filter(item => {
        if (state.alignFilter === 'alerts' && !(item.issues || []).some(i => ['UNALLOCATED_ACTIVE_DEMAND', 'SOURCE_ARTIFACT_MISSING', 'TARGET_MISSING', 'UNRECIPROCATED_ALLOCATION', 'UPSTREAM_DESIGN_CHANGED', 'DOWNSTREAM_DESIGN_EVOLVED'].includes(i.code))) return false;
        if (state.alignFilter === 'in_progress' && !['allocated_in_progress', 'partially_allocated'].includes(item.computedSatisfaction)) return false;
        if (state.alignFilter === 'traceability_locked' && item.computedSatisfaction !== 'traceability_locked') return false;
        if (state.alignFilter === 'verified' && item.computedSatisfaction !== 'verified_satisfied') return false;
        if (state.alignFilter === 'not_applicable' && item.computedSatisfaction !== 'not_applicable') return false;
        if (q) {
          const hay = `${item.sourceUid} ${item.sourceCode || ''} ${item.title} ${item.sourceSummary || ''} ${item.dispositionNote} ${(item.allocations || []).map(a => `${a.targetRepoName} ${a.targetUid} ${a.targetTitle || ''} ${a.targetSummary || ''}`).join(' ')}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      if (!rows.length) {
        const emptyTr = el('tr');
        const td = el('td');
        td.colSpan = 4;
        const emptyBox = el('div', null, 'st-empty-actions');
        emptyBox.style.marginTop = '0';
        const clrBtn = el('button', '清空筛选条件', 'st-btn');
        clrBtn.type = 'button';
        clrBtn.addEventListener('click', () => {
          state.alignFilter = 'all';
          state.alignQuery = '';
          renderReviewPanel();
        });
        emptyBox.append(el('span', '当前筛选条件下无匹配的高阶需求记录。', 'st-muted-xs'), clrBtn);
        td.append(emptyBox);
        emptyTr.append(td);
        tbody.append(emptyTr);
        return;
      }
      for (const item of rows) {
        const tr = el('tr');
        const tdSrc = el('td');
        const srcBtn = el('button', null, 'st-repo-item-btn');
        srcBtn.type = 'button';
        srcBtn.append(renderEntityBrief(document, {
          title: item.title,
          summary: item.sourceSummary,
          code: item.sourceCode || item.sourceUid,
          typeLabel: item.sourceTypeLabel || '高阶需求',
          path: item.sourcePath,
        }));
        srcBtn.addEventListener('click', () => jumpToRepoAndItem(state.repoId, item.sourceUid, 'review', 'reader'));
        tdSrc.append(srcBtn);

        const tdDisp = el('td');
        const allocWrap = el('div', null, 'st-alignment-alloc-list');
        const dispHead = el('div', null, 'st-graph-controls');
        dispHead.append(el('span', item.dispositionLabel, 'st-badge st-badge-zinc'));
        if (item.mergedInto) dispHead.append(el('span', `→ ${item.mergedInto}`, 'st-muted-xs'));
        allocWrap.append(dispHead);
        if (item.dispositionNote) allocWrap.append(el('div', item.dispositionNote, 'st-muted-xs'));
        const allAllocs = item.allocations || [];
        const allocKey = `${state.repoId}::${item.sourceUid}`;
        const isAllocExpanded = state.expandedAllocKeys.has(allocKey);
        const visibleAllocs = allAllocs.length > 4 && !isAllocExpanded ? allAllocs.slice(0, 4) : allAllocs;
        for (const alRowItem of visibleAllocs) {
          const aRow = el('div', null, 'st-alignment-alloc-row');
          const allocHead = el('div', null, 'st-graph-controls');
          const jumpLbl = `↗ ${alRowItem.targetRepoName} | ${alRowItem.targetTitle || alRowItem.targetCode || alRowItem.targetUid}`;
          if (alRowItem.targetRepoId) {
            const jumpBtn = el('button', jumpLbl, 'st-jump-pill');
            jumpBtn.type = 'button';
            jumpBtn.title = alRowItem.targetPath || '';
            jumpBtn.addEventListener('click', () => jumpToRepoAndItem(alRowItem.targetRepoId, alRowItem.targetUid, 'review', 'reader'));
            allocHead.append(jumpBtn);
          } else {
            allocHead.append(el('span', `${alRowItem.targetRepoName} | ${alRowItem.targetTitle || alRowItem.targetUid}`, 'st-badge st-badge-zinc'));
          }
          const ringBadge = alRowItem.ringBadge
            || pf.ringByRepoName?.[alRowItem.targetRepoName]
            || state.lifecycleSummary?.ringByRepoName?.[alRowItem.targetRepoName]
            || state.lifecycleData?.ringByRepoName?.[alRowItem.targetRepoName]
            || null;
          if (ringBadge?.label) {
            allocHead.append(el('span', ringBadge.label, `st-badge st-badge-${ringBadge.tone || 'zinc'}`));
          }
          const lockBadgeText = (alRowItem.codeLocksFresh && alRowItem.executionVerified)
            ? '实测收据与版本已对齐'
            : (alRowItem.codeLocksFresh ? '追溯版本已对齐' : '待补代码/测试锁');
          const lockBadgeTone = (alRowItem.codeLocksFresh && alRowItem.executionVerified)
            ? 'emerald'
            : (alRowItem.codeLocksFresh ? 'indigo' : 'amber');
          allocHead.append(createStatusBadgeNode(document, lockBadgeText, lockBadgeTone, { withDot: true }));
          aRow.append(allocHead);
          if (alRowItem.targetSummary) {
            const sumLine = el('div', alRowItem.targetSummary, 'st-alloc-subline');
            if (alRowItem.targetPath) sumLine.title = alRowItem.targetPath;
            aRow.append(sumLine);
          }
          allocWrap.append(aRow);
        }
        if (allAllocs.length > 4) {
          const toggleAllocBtn = el('button', isAllocExpanded ? `收起（共 ${allAllocs.length} 项）` : `+${allAllocs.length - 4} 展开`, 'st-btn st-btn-xs st-alloc-more-btn');
          toggleAllocBtn.type = 'button';
          toggleAllocBtn.addEventListener('click', () => {
            if (state.expandedAllocKeys.has(allocKey)) state.expandedAllocKeys.delete(allocKey);
            else state.expandedAllocKeys.add(allocKey);
            paintRows();
          });
          allocWrap.append(toggleAllocBtn);
        }
        tdDisp.append(allocWrap);

        const tdSat = el('td');
        const satMeta = item.satisfactionMeta || {};
        tdSat.append(createStatusBadgeNode(document, satMeta.label || item.computedSatisfaction, satMeta.tone || 'zinc'));
        if (Array.isArray(item.remainingScope) && item.remainingScope.length > 0) {
          const ul = el('ul');
          ul.style.margin = '6px 0 0 16px';
          ul.style.padding = '0';
          for (const rem of item.remainingScope) ul.append(el('li', `剩余范围：${rem}`, 'st-muted-xs'));
          tdSat.append(ul);
        }

        const tdHealth = el('td');
        const h = item.health || {};
        tdHealth.append(createStatusBadgeNode(document, h.label || '未知', h.tone || 'zinc'));
        for (const iss of item.issues || []) {
          const issLine = el('div', null, 'st-graph-controls');
          issLine.style.marginTop = '4px';
          issLine.dataset.issueCode = String(iss.code || '');
          const issSpan = el('span', iss.message || formatHumanStatus(iss.code), 'st-muted-xs');
          issSpan.dataset.issueCode = String(iss.code || '');
          issSpan.title = GLOSSARY[`err:${iss.code}`]?.meaning || iss.code || '';
          issLine.append(issSpan);
          tdHealth.append(issLine);
        }

        tr.append(tdSrc, tdDisp, tdSat, tdHealth);
        tbody.append(tr);
      }
    };
    qInp.addEventListener('input', () => { state.alignQuery = qInp.value; paintRows(); });
    paintRows();
    tbl.append(thead, tbody);
    tblWrap.append(tbl);
    card.append(headRow, searchBar, tblWrap);
    wrap.append(card);
  }

  if (al.upstreamBindings?.present) {
    const up = al.upstreamBindings;
    const upCard = el('div', null, 'st-card st-guide-section');
    upCard.append(
      el('h2', `上游高阶规划绑定（来自 ${up.upstreamRepoName}）`, ''),
      el('p', '核对本仓详细设计与上游高阶规划仓的摘要一致性；点击条目可直接阅读本仓原文或跨仓跳回高阶需求。', 'st-muted-xs'),
    );
    const tbl = el('table', null, 'st-prose-table');
    const thead = el('thead');
    const hr = el('tr');
    for (const [hLbl, tipKey] of [
      ['本仓条目标记', 'col:upstreamLocal'],
      ['对应高阶规划来源', 'col:upstreamSource'],
      ['双向互锁健康度', 'col:upstreamHealth'],
    ]) {
      const th = el('th', hLbl);
      if (tipKey && GLOSSARY[tipKey]?.short) th.title = GLOSSARY[tipKey].short;
      hr.append(th);
    }
    thead.append(hr);
    const tbody = el('tbody');
    for (const b of up.bindings || []) {
      const tr = el('tr');
      const tdLocal = el('td');
      const localBtn = el('button', null, 'st-repo-item-btn');
      localBtn.type = 'button';
      localBtn.append(renderEntityBrief(document, {
        title: b.localTitle || b.localUid,
        summary: b.localSummary,
        code: b.localCode || b.localUid,
        typeLabel: b.localTypeLabel || '本仓详设',
        path: b.localPath,
      }));
      localBtn.addEventListener('click', () => jumpToRepoAndItem(state.repoId, b.localUid, 'review', 'reader'));
      tdLocal.append(localBtn);

      const tdUp = el('td');
      if (b.upstreamRepoId || up.upstreamRepoId) {
        const upHuman = humanizeDocumentBaseTitle(b.upstreamPath || '', b.upstreamTitle || '') || b.upstreamTitle || '高阶需求';
        const upBtn = el('button', `↖ ${up.upstreamRepoName} | ${upHuman}`, 'st-jump-pill');
        upBtn.type = 'button';
        upBtn.dataset.upstreamCode = String(b.upstreamCode || b.upstreamUid || '');
        upBtn.title = formatEntityHoverTooltip({
          title: upHuman,
          id: String(b.upstreamCode || b.upstreamUid || ''),
          path: b.upstreamPath || '',
        });
        upBtn.addEventListener('click', () => jumpToRepoAndItem(b.upstreamRepoId || up.upstreamRepoId, b.upstreamUid, 'review', 'reader'));
        tdUp.append(upBtn);
      }
      tdUp.append(renderEntityBrief(document, {
        title: b.upstreamTitle || b.upstreamUid,
        summary: b.upstreamSummary,
        code: b.upstreamCode || b.upstreamUid,
        typeLabel: b.upstreamTypeLabel || '上游高阶',
        path: b.upstreamPath,
      }, { compact: true }));

      const tdHealth = el('td');
      tdHealth.append(createStatusBadgeNode(document, b.health?.label || '已绑定', b.health?.tone || 'zinc'));
      for (const iss of b.issues || []) {
        const row = el('div', null, 'st-graph-controls');
        row.dataset.issueCode = String(iss.code || '');
        const issSpan = el('span', iss.message || formatHumanStatus(iss.code), 'st-muted-xs');
        issSpan.dataset.issueCode = String(iss.code || '');
        issSpan.title = GLOSSARY[`err:${iss.code}`]?.meaning || iss.code || '';
        row.append(issSpan);
        tdHealth.append(row);
      }
      tr.append(tdLocal, tdUp, tdHealth);
      tbody.append(tr);
    }
    tbl.append(thead, tbody);
    upCard.append(wrapProseTable(tbl));
    wrap.append(upCard);
  }

  const ic = al.internalCodeLocks || {};
  const isPortfolioNoCode = Boolean(
    al.portfolio?.present
    && !ic.requireCodeLocks
    && (ic.implementsCount ?? 0) === 0
    && (ic.verifiesCount ?? 0) === 0
    && (ic.matchedEntriesCount ?? 0) === 0
  );
  const codeCard = el('div', null, 'st-card st-guide-section');
  const codeHead = el('div', null, 'st-repo-opt-head');
  codeHead.style.marginBottom = '10px';
  codeHead.append(el('h2', '单仓内部「详设 ↔ 代码与测试」双向互锁体检', ''));
  codeHead.firstChild.style.margin = '0';
  if (!al.portfolio?.present) {
    const stepNextBtn = el('button', '下一步：开始逐篇审阅正文 →', isCleanShellActive() ? 'st-btn' : 'st-btn st-btn-primary');
    stepNextBtn.type = 'button';
    stepNextBtn.addEventListener('click', startGuidedReview);
    codeHead.append(stepNextBtn);
  }
  codeCard.append(codeHead);
  const kpiRow = el('div', null, 'st-kpi-grid');
  const mkBox = (lbl, val, tone, tipKey, statusLabel = null) => {
    const c = el('div', null, 'st-card st-kpi-card');
    const top = el('div', null, 'st-graph-controls');
    const lblEl = el('span', lbl, 'st-muted-xs');
    if (tipKey && GLOSSARY[tipKey]?.short) lblEl.title = GLOSSARY[tipKey].short;
    top.append(lblEl);
    const badgeTxt = statusLabel || (tone === 'emerald' ? '覆盖正常' : (tone === 'zinc' ? '无需代码锁' : '需关注'));
    c.append(top, el('div', val, 'st-kpi-val'), createStatusBadgeNode(document, badgeTxt, tone));
    kpiRow.append(c);
  };
  mkBox('代码实现锁 (implements)', `${ic.implementsCount ?? 0} 条`, (ic.implementsCount ?? 0) > 0 ? 'emerald' : (ic.requireCodeLocks ? 'rose' : 'zinc'), 'lockCard:implements', isPortfolioNoCode ? '高阶规划仓豁免' : null);
  mkBox('测试验证锁 (verifies)', `${ic.verifiesCount ?? 0} 条`, (ic.verifiesCount ?? 0) > 0 ? 'emerald' : 'zinc', 'lockCard:verifies', isPortfolioNoCode ? '高阶规划仓豁免' : null);
  mkBox('声明式代码/技能入口', `${ic.matchedEntriesCount ?? 0} 个`, isPortfolioNoCode ? 'zinc' : ((ic.unclaimedEntries?.length ?? 0) === 0 ? 'emerald' : 'amber'), 'lockCard:entries', isPortfolioNoCode ? '仅含高阶规划' : null);
  mkBox('未认领入口与锁漂移', `${(ic.unclaimedEntries?.length ?? 0) + (ic.drifts?.length ?? 0)} 项`, ic.healthy ? 'emerald' : 'rose', 'lockCard:unclaimed', isPortfolioNoCode && ic.healthy ? '零漂移' : null);
  codeCard.append(kpiRow);

  const unclaimedDetails = ic.unclaimedEntryDetails || (ic.unclaimedEntries || []).map(p => ({ path: p, title: humanizeDocumentBaseTitle(p, ''), typeLabel: '待绑定源码入口' }));
  if (unclaimedDetails.length > 0) {
    const warnLine = el('div', null, 'st-graph-controls');
    warnLine.dataset.issueCode = 'UNCLAIMED_IMPLEMENTATION_ENTRY';
    const warnTxt = el('span', '以下核心入口文件尚未绑定至制品与代码版本锁：', 'st-muted-xs');
    warnTxt.title = GLOSSARY['err:UNCLAIMED_IMPLEMENTATION_ENTRY']?.meaning || 'UNCLAIMED_IMPLEMENTATION_ENTRY';
    warnLine.append(createStatusDotNode(document, 'amber'), warnTxt);
    const list = el('div', null, 'st-md-list');
    for (const det of unclaimedDetails) list.append(renderEntityBrief(document, det, { compact: true }));
    codeCard.append(warnLine, list);
  }
  const driftDetails = ic.driftDetails || ic.drifts || [];
  if (driftDetails.length > 0) {
    const driftLine = el('div', null, 'st-graph-controls');
    driftLine.append(createStatusDotNode(document, 'amber'), el('span', '以下代码/测试锁存在摘要漂移（修改后尚未刷新 version-lock）：', 'st-muted-xs'));
    codeCard.append(driftLine);
    const list = el('div', null, 'st-md-list');
    for (const d of driftDetails) {
      list.append(renderEntityBrief(document, {
        title: d.title || d.path || d.code,
        summary: d.summary,
        code: d.code,
        typeLabel: d.typeLabel || '锁漂移',
        path: d.path,
      }, { compact: true }));
    }
    codeCard.append(list);
  }
  if (isPortfolioNoCode && ic.healthy) {
    codeCard.append(el('p', '高阶规划仓不直接承载业务代码锁（通过上方跨仓分配总账互锁）。', 'st-muted-xs'));
  } else if (ic.healthy) {
    const okP = el('p', null, 'st-muted-xs st-focus-title-row');
    okP.append(createStatusDotNode(document, 'emerald'), el('span', '本仓核心源码、SKILL.md 入口与测试文件均已完成双向版本锁绑定且版本已对齐。'));
    codeCard.append(okP);
  }

  const fa = al.foundationAlignment;
  if (fa && fa.status !== 'not_applicable') {
    const fBox = el('div', null, 'st-provenance-card');
    fBox.style.marginTop = '12px';
    const leftF = el('div');
    const titleLine = el('div', null, 'st-graph-controls');
    const tierTitle = al.role === 'portfolio' ? '高阶规划仓' : (fa.repoTierLabel || '业务仓');
    const faStrong = el('strong', `底座依赖协同体检 | ${tierTitle}`);
    faStrong.title = GLOSSARY['foundation:alignment']?.short || '';
    titleLine.append(faStrong);
    leftF.append(titleLine, el('div', fa.headline, 'st-muted-xs'));
    fBox.append(leftF, createStatusBadgeNode(document, fa.badgeLabel, fa.badgeTone || 'zinc'));
    codeCard.append(fBox);
  }

  wrap.append(codeCard);
  host.append(wrap);
}

function renderReviewPanel() {
  const host = document.getElementById('st-panel-review');
  const prevSidebar = host.querySelector('.st-review-sidebar');
  const prevSidebarTop = prevSidebar ? prevSidebar.scrollTop : 0;
  host.replaceChildren();
  if (state.repos.length === 0) {
    const empty = el('div', null, 'st-card st-guide-section');
    empty.append(
      el('h3', '当前工作区未发现受管仓库', ''),
      el('p', '请从包含 artifact-graph.config.yaml 的技能族目录启动控制台，或直接点击下方按钮接入本地项目。', 'st-muted-xs'),
    );
    empty.firstChild.style.marginTop = '0';
    const addBtn = el('button', '＋ 添加本地项目', 'st-btn st-btn-primary');
    addBtn.type = 'button';
    addBtn.disabled = !state.writable;
    addBtn.addEventListener('click', () => openAddRepoModal({ allowUnconfigured: true }));
    empty.append(addBtn);
    host.append(empty);
    return;
  }
  if (!state.snap) { host.append(el('p', '正在加载审阅清单…', 'st-muted-xs')); return; }

  const totalAlerts = state.alignment?.totalAlerts ?? 0;
  const curRepo = state.repos.find(r => r.id === state.repoId) || null;
  const prog = curRepo ? countRepoProgress(curRepo) : { decided: 0, total: state.snap.reviewItems?.length || 0 };
  const banner = el('div', null, 'st-guided-banner');
  const leftControls = el('div', null, 'st-graph-controls');
  const stepFlow = el('div', null, 'st-step-flow');
  const step1Btn = el('button', `① 核对需求与代码对齐${totalAlerts > 0 ? ` (${totalAlerts} 告警)` : ''}`, `st-step-btn${state.reviewMode === 'alignment' ? ' is-active' : ''}`);
  step1Btn.type = 'button';
  step1Btn.addEventListener('click', () => { state.reviewMode = 'alignment'; renderReviewPanel(); });
  const step2Btn = el('button', `② 按顺序逐篇审阅 (已审 ${prog.decided}/${prog.total})`, `st-step-btn${state.reviewMode === 'reader' ? ' is-active' : ''}`);
  step2Btn.type = 'button';
  step2Btn.addEventListener('click', () => { state.reviewMode = 'reader'; renderReviewPanel(); });
  const step3Btn = el('button', '③ 导出验收结论', 'st-step-btn');
  step3Btn.type = 'button';
  step3Btn.addEventListener('click', openExportDrawer);
  stepFlow.append(step1Btn, el('span', '──▶', 'st-step-arrow'), step2Btn, el('span', '──▶', 'st-step-arrow'), step3Btn);
  leftControls.append(stepFlow);

  const nextBtn = el('button', '跳至下一项待审条目 →', isCleanShellActive() ? 'st-btn' : 'st-btn st-btn-primary');
  nextBtn.type = 'button';
  nextBtn.hidden = state.reviewMode === 'alignment';
  nextBtn.addEventListener('click', () => {
    const { item: nxt, allCompleted } = findNextPendingHumanItem(state.selectedUid);
    if (nxt) {
      state.selectedUid = nxt.uid;
      state.selectedAnchor = null;
      state.reviewMode = 'reader';
      renderReviewPanel();
    } else if (allCompleted) {
      showStudioToast('当前仓库人读审阅项已全部签收完成，请点击「③ 导出验收结论」生成验收单', {
        tone: 'emerald',
        actionLabel: '打开 ③ 导出验收结论',
        onAction: openExportDrawer,
      });
    }
  });
  banner.append(leftControls, nextBtn);
  host.append(banner);

  if (state.reviewMode === 'alignment') {
    renderAlignmentOverview(host);
    return;
  }

  const split = el('div', null, 'st-review-split');
  const sidebar = el('aside', null, 'st-card st-review-sidebar');
  const readerCard = el('div', null, 'st-card');

  const searchInp = el('input', null, 'st-input');
  searchInp.id = 'st-review-search';
  searchInp.type = 'search';
  searchInp.placeholder = '搜索文档标题或内容摘要…';
  searchInp.value = state.reviewQuery;
  sidebar.append(searchInp);

  const statusSel = el('select', null, 'st-select');
  for (const [val, txt] of [
    ['all', '状态过滤：全部'],
    ['pending', '待审阅'],
    ['reviewing', '审阅中（含未解决批注）'],
    ['changes_requested', '需修改'],
    ['approved', '已通过'],
    ['deferred', '暂缓'],
  ]) {
    const o = el('option', txt);
    o.value = val;
    if (state.reviewStatusFilter === val) o.selected = true;
    statusSel.append(o);
  }
  sidebar.append(statusSel);

  const listWrap = el('div', null, 'st-acc-tree');
  sidebar.append(listWrap);

  const FOLDER_DEFS = [
    { id: 'f1_stories', label: '① 用户故事', cats: new Set(['stories', 'us_stories', 'gap_resolutions']), defaultOpen: true },
    { id: 'f2_lifecycle', label: '② 生命周期讲解', cats: new Set(['lc_explanations']) },
    { id: 'f3_reqs', label: '③ 需求总纲', cats: new Set(['requirements']) },
    { id: 'f4_scenarios', label: '④ 场景剧本', cats: new Set(['scenarios']) },
    { id: 'f5_arch', label: '⑤ 领域模型与架构设计', cats: new Set(['domain', 'business_articles', 'architecture', 'verification']) },
    { id: 'f6_contracts', label: '附：结构化配置与契约（自动核验，免逐篇审读）', cats: new Set(['contracts']), isContracts: true },
  ];

  const resetReviewFilters = () => {
    state.reviewStatusFilter = 'all';
    state.reviewQuery = '';
    renderReviewPanel();
  };

  const getFilteredReviewItems = () => {
    const q = state.reviewQuery.trim().toLowerCase();
    const allItems = state.snap.reviewItems || [];
    return allItems.filter(item => {
      const eff = getEffectiveStatus(item.target || item.uid);
      if (state.reviewStatusFilter !== 'all' && eff !== state.reviewStatusFilter) return false;
      if (q && !`${item.code} ${item.title} ${item.summary || ''} ${item.typeLabel}`.toLowerCase().includes(q)) return false;
      return true;
    });
  };

  const syncReaderToFiltered = filteredItems => {
    if (!filteredItems.length) {
      readerCard.replaceChildren();
      const emptyWrap = el('div', null, 'st-prose-container');
      emptyWrap.append(el('p', '当前筛选或搜索条件下暂无匹配的可审阅条目。', 'st-muted-xs'));
      const clrRightBtn = el('button', '清空筛选条件', 'st-btn');
      clrRightBtn.type = 'button';
      clrRightBtn.addEventListener('click', resetReviewFilters);
      emptyWrap.append(clrRightBtn);
      readerCard.append(emptyWrap);
      return;
    }
    const targetItem = filteredItems.find(i => i.uid === state.selectedUid) || filteredItems[0];
    if (targetItem.uid !== state.selectedUid) {
      state.selectedUid = targetItem.uid;
      state.selectedAnchor = null;
    }
    mountDocumentReader(readerCard, targetItem);
  };

  const paintList = (matchedInput = null) => {
    listWrap.replaceChildren();
    const q = state.reviewQuery.trim().toLowerCase();
    const hasFilter = Boolean(q || state.reviewStatusFilter !== 'all');
    const allItems = state.snap.reviewItems || [];
    const matchedItems = Array.isArray(matchedInput) ? matchedInput : getFilteredReviewItems();
    if (!matchedItems.length) {
      listWrap.append(el('p', '当前筛选条件下暂无匹配项。', 'st-muted-xs'));
      const clrBtn = el('button', '清空筛选条件', 'st-btn');
      clrBtn.type = 'button';
      clrBtn.addEventListener('click', resetReviewFilters);
      listWrap.append(clrBtn);
      return matchedItems;
    }

    const bucketed = new Map(FOLDER_DEFS.map(f => [f.id, { def: f, visible: [], totalAll: [] }]));
    for (const item of allItems) {
      const targetDef = FOLDER_DEFS.find(f => f.cats.has(item.category)) || FOLDER_DEFS[4];
      bucketed.get(targetDef.id).totalAll.push(item);
    }
    for (const item of matchedItems) {
      const targetDef = FOLDER_DEFS.find(f => f.cats.has(item.category)) || FOLDER_DEFS[4];
      bucketed.get(targetDef.id).visible.push(item);
    }

    for (const { def, visible, totalAll } of bucketed.values()) {
      if (!visible.length) continue;
      const toggleKey = `${state.repoId}:${def.id}`;
      const manual = state.reviewManualToggles?.get(toggleKey);
      const containsSelected = visible.some(i => i.uid === state.selectedUid);
      const isOpen = hasFilter
        ? true
        : (containsSelected ? (manual !== 'closed') : (manual ? manual === 'open' : Boolean(def.defaultOpen)));

      const decidedCnt = totalAll.filter(i => {
        const eff = getEffectiveStatus(i.target || i.uid);
        return eff && eff !== 'pending';
      }).length;

      const folderEl = el('div', null, `st-acc-folder${def.isContracts ? ' is-contracts' : ''}`);
      const hdrWrap = el('div', null, 'st-acc-folder-hdr-wrap');
      const hdrBtn = el('button', null, 'st-acc-folder-hdr');
      hdrBtn.type = 'button';
      hdrBtn.setAttribute('aria-expanded', String(isOpen));
      const hLeft = el('span', null, 'st-acc-folder-hdr-left');
      hLeft.append(el('span', isOpen ? '▾' : '▸'), el('span', def.label));
      hdrBtn.append(hLeft);
      hdrBtn.addEventListener('click', () => {
        state.reviewManualToggles?.set(toggleKey, isOpen ? 'closed' : 'open');
        paintList();
      });
      const cntLbl = hasFilter
        ? `命中 ${visible.length}/${totalAll.length}`
        : `已审 ${decidedCnt}/${totalAll.length}`;
      if (def.isContracts) hdrBtn.title = GLOSSARY['catGroup:contracts']?.short || '';
      const hdrRight = el('span', null, 'st-acc-folder-hdr-right');
      const cntBadge = el('span', cntLbl, 'st-badge st-badge-zinc');
      cntBadge.style.cursor = 'pointer';
      cntBadge.addEventListener('click', () => {
        state.reviewManualToggles?.set(toggleKey, isOpen ? 'closed' : 'open');
        paintList();
      });
      hdrRight.append(cntBadge);
      hdrWrap.append(hdrBtn, hdrRight);
      folderEl.append(hdrWrap);

      if (isOpen) {
        const bodyEl = el('div', null, 'st-acc-folder-body');
        const folderDisambig = computeDisambiguatedLabels(visible, {
          getTitle: it => humanizeDocumentBaseTitle(it.path || '', it.title || '') || it.title || '待审文档',
          getId: it => it.code || it.uid || '',
          getContextHint: it => extractPathDisambiguator(it.path || '', it.code || ''),
        });
        visible.forEach((item, vIdx) => {
          const dRev = folderDisambig[vIdx];
          const revHumanTitle = dRev?.title || humanizeDocumentBaseTitle(item.path || '', item.title || '') || item.title || '待审文档';
          const eff = getEffectiveStatus(item.target || item.uid);
          const sm = STATUS_META[eff] || STATUS_META.pending;
          const b = el('button', null, `st-review-item-btn${item.uid === state.selectedUid ? ' is-active' : ''}`);
          b.type = 'button';
          b.dataset.uid = item.uid;
          if (item.code) b.dataset.entityCode = item.code;
          b.title = formatEntityHoverTooltip({
            title: revHumanTitle,
            id: item.code || item.uid || '',
            path: item.path || '',
          });
          const r1 = el('div', null, 'st-repo-opt-head st-review-item-meta');
          const r1Right = el('div', null, 'st-graph-controls');
          if (hasSavedDraft(item.uid)) r1Right.append(el('span', '草稿', 'st-draft-tag'));
          const stPill = createStatusBadgeNode(document, sm.label, sm.tone, { withDot: true });
          if (eff === 'pending') stPill.classList.add('st-badge-subtle');
          r1Right.append(stPill);
          const compactMeta = item.typeLabel || (item.isMachineContract ? '数据契约' : '文档');
          r1.append(el('span', compactMeta, 'st-review-type-tag'), r1Right);
          b.append(
            r1,
            renderEntityBrief(document, {
              title: revHumanTitle,
              summary: item.summary,
              code: item.code || '',
              path: item.path || '',
              typeLabel: '',
              disambigSuffix: dRev?.isColliding ? dRev.disambigSuffix : '',
            }, { compact: true, showCode: false, showPath: false, maxSummaryChars: 54 }),
          );
          b.addEventListener('click', () => {
            state.selectedUid = item.uid;
            state.selectedAnchor = null;
            listWrap.querySelectorAll('.st-review-item-btn').forEach(btn => {
              btn.classList.toggle('is-active', btn.dataset.uid === item.uid);
            });
            mountDocumentReader(readerCard, item);
          });
          bodyEl.append(b);
        });
        folderEl.append(bodyEl);
      }
      listWrap.append(folderEl);
    }
    return matchedItems;
  };
  const renderSidebarAndReader = (forceSyncReader = true) => {
    const matched = getFilteredReviewItems();
    const selValid = matched.some(i => i.uid === state.selectedUid);
    if (matched.length > 0 && !selValid) {
      state.selectedUid = matched[0].uid;
      state.selectedAnchor = null;
    }
    paintList(matched);
    if (forceSyncReader || !selValid || !matched.length) {
      syncReaderToFiltered(matched);
    }
  };
  statusSel.addEventListener('change', () => {
    state.reviewStatusFilter = statusSel.value;
    renderSidebarAndReader(true);
  });
  searchInp.addEventListener('input', () => {
    state.reviewQuery = searchInp.value;
    renderSidebarAndReader(false);
  });
  renderSidebarAndReader(true);

  split.append(sidebar, readerCard);
  host.append(split);
  if (prevSidebarTop > 0) requestAnimationFrame(() => { sidebar.scrollTop = prevSidebarTop; });
}

export function buildRuntimeTargetsTable(targetsToShow = [], doc = document, options = {}) {
  const mk = (tag, text, cls) => {
    const node = doc.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  };
  const canEditOrRemove = typeof options.onEdit === 'function' || typeof options.onRemove === 'function';
  const canReleaseSandbox = typeof options.onReleaseSandboxLock === 'function';
  const hasAnyRowAction = targetsToShow.some(t =>
    (t.isUserRegistered && canEditOrRemove)
    || (t.isSandbox && (t.activeLockCount ?? 0) > 0 && canReleaseSandbox),
  );
  const tbl = mk('table', null, 'st-prose-table');
  const thead = mk('thead');
  const htr = mk('tr');
  const cols = [
    ['监控目标', 'col:runtimeTargets'],
    ['计划进度', null],
    ['活跃令牌锁', 'rt:tokenLock'],
    ['事件哈希链', 'rt:stateStore'],
    ['受管子进程', 'rt:processStatus'],
    ['发现来源', null],
    ...(hasAnyRowAction ? [['操作', null]] : []),
  ];
  const hasRealDom = typeof doc?.getElementById === 'function';
  for (const [h, tipKey] of cols) {
    const th = mk('th', h);
    if (hasRealDom && tipKey && GLOSSARY[tipKey]?.short) th.title = GLOSSARY[tipKey].short;
    htr.append(th);
  }
  thead.append(htr);
  const tbody = mk('tbody');
  for (const t of targetsToShow) {
    const tr = mk('tr');
    const tdTitle = mk('td');
    const titleChildren = [mk('strong', t.title ?? '')];
    if (t.summary) titleChildren.push(mk('div', t.summary, 'st-entity-summary'));
    titleChildren.push(mk('div', [t.repoName, t.badge].filter(Boolean).join(' | '), 'st-muted-xs'));
    tdTitle.append(...titleChildren);
    const tdProg = mk('td', `${t.taskSummary?.done ?? 0}/${t.taskSummary?.total ?? 0} (${t.taskSummary?.percent ?? 0}%)`);
    const tdLock = mk('td', `${t.activeLockCount ?? 0} 把活跃${(t.locks || []).some(l => l.isStaleWarning) ? ' | 持锁超时' : ''}`);
    const tdChain = mk('td');
    const rawIntegrity = t.chainIntegrity ?? 'NONE';
    if (tdChain.dataset) tdChain.dataset.chainIntegrity = String(rawIntegrity);
    tdChain.title = String(rawIntegrity);
    tdChain.append(mk('span', formatHumanStatus(rawIntegrity)), doc.createTextNode(` (${t.eventCount ?? 0} 条)`));
    const tdProc = mk('td', `${t.processCount ?? 0} 条记录`);
    const tdSrc = mk('td');
    const srcText = t.isUserRegistered ? '手动挂载' : (t.isSandbox ? '沙箱演练' : '自动发现');
    tdSrc.append(mk('span', srcText, t.isUserRegistered ? 'st-badge st-badge-indigo' : (t.isSandbox ? 'st-badge st-badge-emerald' : 'st-muted-xs')));
    tr.append(tdTitle, tdProg, tdLock, tdChain, tdProc, tdSrc);
    if (hasAnyRowAction) {
      const tdOp = mk('td');
      const g = mk('div', null, 'st-graph-controls');
      if (t.isSandbox && (t.activeLockCount ?? 0) > 0 && canReleaseSandbox) {
        const relBtn = mk('button', '释放沙箱锁', 'st-btn st-btn-xs st-btn-amber');
        relBtn.type = 'button';
        relBtn.disabled = options.writable === false;
        relBtn.addEventListener('click', () => options.onReleaseSandboxLock(relBtn));
        g.append(relBtn);
      }
      if (t.isUserRegistered && canEditOrRemove) {
        if (typeof options.onEdit === 'function') {
          const edBtn = mk('button', '编辑', 'st-btn st-btn-xs');
          edBtn.type = 'button';
          edBtn.disabled = options.writable === false;
          edBtn.addEventListener('click', () => options.onEdit(t));
          g.append(edBtn);
        }
        if (typeof options.onRemove === 'function') {
          const rmBtn = mk('button', '移除', 'st-btn st-btn-xs');
          rmBtn.type = 'button';
          rmBtn.disabled = options.writable === false;
          rmBtn.addEventListener('click', () => options.onRemove(t));
          g.append(rmBtn);
        }
      }
      if (g.children.length > 0) tdOp.append(g);
      else tdOp.append(mk('span', '—', 'st-muted-xs'));
      tr.append(tdOp);
    }
    tbody.append(tr);
  }
  tbl.append(thead, tbody);
  return tbl;
}

function openRegisterRuntimeModal(onRegistered, editTarget = null) {
  const existing = document.getElementById('st-rt-reg-modal');
  if (existing) existing.remove();

  const isEdit = Boolean(editTarget);
  const cfg = editTarget?.editConfig || editTarget || {};

  const backdrop = el('div', null, 'st-modal-backdrop');
  backdrop.id = 'st-rt-reg-modal';
  const modal = el('div', null, 'st-modal');
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');

  const head = el('div', null, 'st-repo-opt-head');
  head.append(el('h3', isEdit ? '编辑日志来源' : '+ 添加日志来源', ''));
  head.firstChild.style.margin = '0';
  const closeBtn = el('button', '关闭', 'st-btn');
  closeBtn.type = 'button';
  closeBtn.addEventListener('click', () => backdrop.remove());
  head.append(closeBtn);

  const mkField = (id, label, placeholder, req = false, val = '') => {
    const wrap = el('div', null, 'st-form-field');
    const lbl = el('label', label);
    lbl.htmlFor = id;
    const inp = el('input', null, 'st-input');
    inp.id = id;
    inp.placeholder = placeholder;
    if (val) inp.value = val;
    if (req) inp.required = true;
    wrap.append(lbl, inp);
    return { wrap, inp };
  };

  const fId = mkField('st-reg-id', '目标 ID（字母/数字/短横线）*', '如 task-wave10-verify', true, cfg.id || '');
  if (isEdit) fId.inp.readOnly = true;
  const fTitle = mkField('st-reg-title', '显示标题', '如 全量门禁执行器', false, cfg.title || '');
  const fState = mkField('st-reg-state', 'state-store 状态目录（可选）', '.artifacts/state-store 或绝对路径', false, cfg.stateDir || '');
  const fPlan = mkField('st-reg-plan', '执行计划路径（.md / .json / .csv，可选）', 'PLAN.md', false, cfg.planPath || '');
  const fRuns = mkField('st-reg-runs', '子进程监督目录 runsDir（可选）', '.runs', false, cfg.runsDir || '');
  const lockInit = Array.isArray(cfg.lockPaths) ? cfg.lockPaths.join(', ') : '';
  const fLocks = mkField('st-reg-locks', '排他写锁路径 lockPaths（逗号分隔，可选）', '.artifacts/locks, .artifacts/state-store/writer.lock', false, lockInit);

  const errLine = el('div', '', 'st-muted-xs');
  errLine.style.color = 'var(--st-rose-fg)';

  const foot = el('div', null, 'st-graph-controls');
  foot.style.justifyContent = 'flex-end';
  const cancelBtn = el('button', '取消', 'st-btn');
  cancelBtn.type = 'button';
  cancelBtn.addEventListener('click', () => backdrop.remove());
  const submitBtn = el('button', isEdit ? '保存修改' : '确认添加并落盘', 'st-btn st-btn-primary');
  submitBtn.type = 'button';
  submitBtn.addEventListener('click', async () => {
    errLine.textContent = '';
    const idVal = fId.inp.value.trim();
    if (!idVal) { errLine.textContent = '请填写目标 ID。'; return; }
    submitBtn.disabled = true;
    try {
      await apiJson('/api/studio/runtime/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: idVal,
          title: fTitle.inp.value.trim() || idVal,
          stateDir: fState.inp.value.trim() || undefined,
          planPath: fPlan.inp.value.trim() || undefined,
          runsDir: fRuns.inp.value.trim() || undefined,
          lockPaths: fLocks.inp.value.split(',').map(s => s.trim()).filter(Boolean),
        }),
      });
      backdrop.remove();
      showStudioToast(isEdit ? `已更新自定义日志来源「${idVal}」` : `已添加自定义日志来源「${idVal}」`, { tone: 'emerald' });
      onRegistered?.();
    } catch (err) {
      errLine.textContent = err.message || (isEdit ? '保存失败' : '挂载失败');
      submitBtn.disabled = false;
    }
  });
  foot.append(cancelBtn, submitBtn);

  modal.append(head, fId.wrap, fTitle.wrap, fState.wrap, fPlan.wrap, fRuns.wrap, fLocks.wrap, errLine, foot);
  backdrop.append(modal);
  backdrop.addEventListener('click', ev => { if (ev.target === backdrop) backdrop.remove(); });
  document.body.append(backdrop);
  (isEdit ? fTitle.inp : fId.inp).focus();
}

export function buildRuntimeEmptyStateCard(doc = document, {
  curRepoName = '',
  rtScope = 'repo',
  scopedTargetFilterActive = false,
  otherPlansCount = 0,
  otherRepos = [],
  mostRecentRepo = null,
  totalPlansCount = 0,
  fleetFamCount = 0,
  writable = true,
  cleanShellMode = (typeof document !== 'undefined' && isCleanShellActive()),
  onViewWorkspaceTasks = null,
  onJumpRecentRepo = null,
  onResetTargetFilter = null,
  onGoFleet = null,
  onRunSandbox = null,
  onMountSource = null,
} = {}) {
  const mk = (tag, text, cls) => {
    const node = doc.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  };

  const emptyCard = mk('div', null, 'st-card st-guide-section st-rt-empty-card');
  const actRow = mk('div', null, 'st-empty-actions');
  let hasPrimaryAction = false;

  if (scopedTargetFilterActive && totalPlansCount > 0) {
    const h = mk('h3', '当前筛选的运行源下暂无任务记录', '');
    if (h.style) h.style.marginTop = '0';
    emptyCard.append(
      h,
      mk('p', '所选单一运行源尚未关联执行计划或运行收据；可恢复查看全部运行源下的记录。', 'st-muted-xs'),
    );
    const resetBtn = mk('button', `查看全部日志来源（共 ${totalPlansCount} 条）`, cleanShellMode ? 'st-btn st-btn-emerald' : 'st-btn st-btn-primary');
    resetBtn.type = 'button';
    resetBtn.dataset.action = 'reset-target-filter';
    resetBtn.addEventListener('click', () => onResetTargetFilter?.());
    actRow.append(resetBtn);
    hasPrimaryAction = true;
  } else if (rtScope === 'repo' && otherPlansCount > 0) {
    const h = mk('h3', curRepoName ? `当前仓库「${curRepoName}」暂无运行记录` : '当前仓库暂无运行记录', '');
    if (h.style) h.style.marginTop = '0';
    const repoCount = otherRepos.length || 1;
    const recentHint = mostRecentRepo?.repoName ? `（最近活跃：${mostRecentRepo.repoName}）` : '';
    emptyCard.append(
      h,
      mk(
        'p',
        `同工作区其余 ${repoCount} 个子仓库共有 ${otherPlansCount} 条最近运行记录${recentHint}。可在当前监控面板直接展开全工作区跨仓汇总列表，或切换到最近有运行记录的子仓库并随时一键切回。`,
        'st-muted-xs',
      ),
    );
    if (otherRepos.length > 0) {
      const repoPills = mk('div', null, 'st-graph-controls');
      if (repoPills.style) repoPills.style.marginTop = '8px';
      for (const r of otherRepos.slice(0, 5)) {
        repoPills.append(mk('span', `${r.repoName} | ${r.runCount} 条`, 'st-badge st-badge-zinc'));
      }
      if (otherRepos.length > 5) {
        repoPills.append(mk('span', `+${otherRepos.length - 5} 个仓库`, 'st-muted-xs'));
      }
      emptyCard.append(repoPills);
    }
    const wsPlansBtn = mk('button', `查看全工作区最近任务（共 ${otherPlansCount} 条）`, cleanShellMode ? 'st-btn st-btn-emerald' : 'st-btn st-btn-primary');
    wsPlansBtn.type = 'button';
    wsPlansBtn.dataset.action = 'view-workspace-recent';
    wsPlansBtn.addEventListener('click', () => onViewWorkspaceTasks?.());
    actRow.append(wsPlansBtn);
    hasPrimaryAction = true;

    if (mostRecentRepo?.repoId && typeof onJumpRecentRepo === 'function') {
      const jumpBtn = mk('button', `跳往最近有任务的仓库（${mostRecentRepo.repoName}）`, 'st-btn');
      jumpBtn.type = 'button';
      jumpBtn.dataset.action = 'jump-recent-repo';
      jumpBtn.addEventListener('click', () => onJumpRecentRepo(mostRecentRepo));
      actRow.append(jumpBtn);
    }
  } else {
    const h = mk(
      'h3',
      rtScope === 'repo' && curRepoName ? `当前仓库「${curRepoName}」及全工作区暂无运行记录` : '当前工作区暂无运行记录',
      '',
    );
    if (h.style) h.style.marginTop = '0';
    emptyCard.append(
      h,
      mk('p', '当前工作区各受管仓库尚未产生执行计划、受管子进程轨迹或测试运行收据。可按以下任一方式触发或接入运行记录：', 'st-muted-xs'),
    );
    const guideList = mk('ol', null, 'st-fleet-md-list');
    if (guideList.style) guideList.style.marginTop = '8px';
    for (const tip of [
      '在宿主对话中让智能体创建 PLAN.md / execution-plan.md 或执行技能族测试，自动在 .runs/ 与 artifacts/tests/ 生成运行收据；',
      '点击下方「运行隔离沙箱演练」，在临时隔离目录一键生成多波次任务树、多智能体会话编队与排他写锁样板；',
      '点击「+ 添加日志来源」，手动接入已有的 state-store、.runs 或 Markdown / JSON / CSV 计划文件。',
    ]) {
      guideList.append(mk('li', tip));
    }
    emptyCard.append(guideList);
  }

  if (fleetFamCount > 0 && typeof onGoFleet === 'function') {
    const fleetBtn = mk('button', `查看本机 ${fleetFamCount} 组智能体会话 →`, `st-btn${(hasPrimaryAction || cleanShellMode) ? '' : ' st-btn-primary'}`);
    fleetBtn.type = 'button';
    fleetBtn.dataset.action = 'go-fleet';
    fleetBtn.addEventListener('click', onGoFleet);
    actRow.append(fleetBtn);
    hasPrimaryAction = true;
  }
  const sbxEmptyBtn = mk('button', '运行隔离沙箱演练', `st-btn${cleanShellMode ? ' st-btn-emerald' : (hasPrimaryAction ? '' : ' st-btn-primary')}`);
  sbxEmptyBtn.type = 'button';
  sbxEmptyBtn.dataset.action = 'run-sandbox';
  sbxEmptyBtn.disabled = !writable;
  sbxEmptyBtn.addEventListener('click', () => onRunSandbox?.(sbxEmptyBtn));
  const mntEmptyBtn = mk('button', '+ 添加日志来源', 'st-btn');
  mntEmptyBtn.type = 'button';
  mntEmptyBtn.dataset.action = 'mount-source';
  mntEmptyBtn.disabled = !writable;
  mntEmptyBtn.addEventListener('click', () => onMountSource?.());
  actRow.append(sbxEmptyBtn, mntEmptyBtn);
  emptyCard.append(actRow);
  return emptyCard;
}

function deriveFallbackOtherRepos(plans = [], curRepoId = null) {
  const other = plans.filter(p => p && !p.isSandbox && p.repoId !== curRepoId);
  const byRepo = new Map();
  for (const p of other) {
    const rid = p.repoId || p.repoName || 'workspace';
    if (!byRepo.has(rid)) {
      byRepo.set(rid, { repoId: p.repoId || null, repoName: p.repoName || rid, runCount: 0, activeCount: 0, latestTs: 0 });
    }
    const item = byRepo.get(rid);
    item.runCount += 1;
    if (p.status === 'in_progress') item.activeCount += 1;
    const ts = p.updatedAt ? Date.parse(p.updatedAt) : 0;
    if (Number.isFinite(ts) && ts > item.latestTs) item.latestTs = ts;
  }
  const recentRepos = [...byRepo.values()].sort((a, b) => (b.activeCount - a.activeCount) || (b.latestTs - a.latestTs) || (b.runCount - a.runCount));
  return { otherPlansCount: other.length, recentRepos, mostRecentRepo: recentRepos[0] || null };
}

function renderTaskTreeView(host, scopedTargets, {
  plans = [],
  workspaceSummary = null,
  curRepo = null,
  fleetFamCount = 0,
  onGoFleet = null,
  onRunSandbox = null,
  onMountSource = null,
  onScopeWorkspace = null,
  onJumpRepo = null,
} = {}) {
  const scopedPlans = plans.filter(p => {
    if (state.rtSelectedTargetId !== '__all__' && p.targetId !== state.rtSelectedTargetId) return false;
    if (state.rtScope === 'repo' && p.repoId !== state.repoId && !p.isSandbox) return false;
    return true;
  });

  if (scopedPlans.length === 0) {
    const fb = deriveFallbackOtherRepos(plans, state.repoId);
    const otherPlansCount = typeof workspaceSummary?.otherRepoRunCount === 'number'
      ? workspaceSummary.otherRepoRunCount
      : fb.otherPlansCount;
    const otherRepos = Array.isArray(workspaceSummary?.recentRepos) ? workspaceSummary.recentRepos : fb.recentRepos;
    const mostRecentRepo = workspaceSummary?.mostRecentRepo ?? fb.mostRecentRepo;
    const emptyCard = buildRuntimeEmptyStateCard(document, {
      curRepoName: curRepo?.displayName || curRepo?.name || '',
      rtScope: state.rtScope,
      scopedTargetFilterActive: state.rtSelectedTargetId !== '__all__',
      otherPlansCount,
      otherRepos,
      mostRecentRepo,
      totalPlansCount: plans.length,
      fleetFamCount,
      writable: state.writable,
      onResetTargetFilter: () => {
        state.rtSelectedTargetId = '__all__';
        if (typeof onScopeWorkspace === 'function') onScopeWorkspace();
        else renderRuntimePanel({ forceRefresh: false });
      },
      onViewWorkspaceTasks: () => {
        state.rtScope = 'workspace';
        state.rtSelectedTargetId = '__all__';
        if (typeof onScopeWorkspace === 'function') onScopeWorkspace();
        else renderRuntimePanel({ forceRefresh: false });
      },
      onJumpRecentRepo: targetRepo => {
        if (!targetRepo?.repoId || typeof onJumpRepo !== 'function') return;
        if (state.repoId && state.repoId !== targetRepo.repoId) {
          state.rtReturnRepo = { id: state.repoId, name: curRepo?.displayName || curRepo?.name || state.repoId };
        }
        state.rtScope = 'repo';
        state.rtSelectedTargetId = '__all__';
        onJumpRepo(targetRepo.repoId);
      },
      onGoFleet,
      onRunSandbox,
      onMountSource,
    });
    host.append(emptyCard);
    return;
  }

  const shell = el('div', null, 'st-master-detail');
  const masterCard = el('aside', null, 'st-card st-md-master');
  const detailCol = el('div', null, 'st-md-detail');

  const mTop = el('div', null, 'st-repo-opt-head');
  mTop.append(el('strong', `执行计划清单 (${scopedPlans.length})`));
  const mntBtn = el('button', '+ 添加来源', 'st-btn st-btn-xs');
  mntBtn.type = 'button';
  mntBtn.disabled = !state.writable;
  mntBtn.addEventListener('click', () => onMountSource?.());
  mTop.append(mntBtn);

  const filterRow = el('div', null, 'st-graph-controls');
  const planSearch = el('input', null, 'st-input');
  planSearch.id = 'st-plan-search';
  planSearch.type = 'search';
  planSearch.placeholder = '搜索计划标题、摘要或仓库…';
  planSearch.value = state.rtPlanQuery || '';

  const planList = el('div', null, 'st-md-list');
  masterCard.append(mTop, filterRow, planSearch, planList);
  shell.append(masterCard, detailCol);
  host.append(shell);

  const matchesNodeFilter = (node, q) => {
    const children = node.children || [];
    if (children.length > 0) {
      const childHits = children.some(ch => matchesNodeFilter(ch, q));
      if (!childHits) return false;
      if (state.rtTaskFilter === 'focus' && !['running', 'blocked'].includes(node.status) && !childHits) return false;
      return true;
    }
    if (state.rtTaskFilter === 'incomplete' && node.status === 'done') return false;
    if (state.rtTaskFilter === 'focus' && !['running', 'blocked'].includes(node.status)) return false;
    if (q && !`${node.id} ${node.title} ${node.group || ''} ${node.detail || ''}`.toLowerCase().includes(q)) return false;
    return true;
  };

  const renderNodeBranch = (node, targetId, q, onRepaint) => {
    if (!matchesNodeFilter(node, q)) return null;
    const hasKids = Array.isArray(node.children) && node.children.length > 0;
    const key = `${targetId}::${node.id}`;
    const isCollapsed = !q && state.rtCollapsedTreeIds.has(key);
    const box = el('div', null, 'st-tree-node');
    const row = el('div', null, `st-tree-row${!hasKids && node.status === 'running' ? ' is-active-leaf' : ''}`);
    const left = el('div', null, 'st-graph-controls');
    if (hasKids) {
      const tog = el('button', isCollapsed ? '▸' : '▾', 'st-tree-toggle');
      tog.type = 'button';
      tog.setAttribute('aria-label', '折叠或展开子任务');
      tog.addEventListener('click', () => {
        if (state.rtCollapsedTreeIds.has(key)) state.rtCollapsedTreeIds.delete(key);
        else state.rtCollapsedTreeIds.add(key);
        onRepaint();
      });
      left.append(tog);
    }
    const kindLbl = node.kind === 'wave' ? '波次' : (node.kind === 'stage' ? '阶段' : (node.kind === 'task' ? '父任务' : node.id));
    left.append(el('span', kindLbl, 'st-badge st-badge-zinc'), el('strong', node.title));
    if (Array.isArray(node.blockedBy) && node.blockedBy.length > 0) {
      left.append(el('span', `依赖前置：${node.blockedBy.join(', ')}`, 'st-badge st-badge-amber'));
    }
    const right = el('div', null, 'st-graph-controls');
    const stTone = node.status === 'done' ? 'emerald' : (node.status === 'running' ? 'indigo' : (node.status === 'blocked' ? 'rose' : 'zinc'));
    const stTxt = node.status === 'done' ? '已完成' : (node.status === 'running' ? '进行中' : (node.status === 'blocked' ? '阻断' : '待办'));
    if (hasKids) right.append(el('span', `${node.done}/${node.total} (${node.percent}%)`, 'st-muted-xs st-tabular'));
    else if (node.detail) right.append(el('span', node.detail, 'st-muted-xs'));
    right.append(createStatusBadgeNode(document, stTxt, stTone, { withDot: true }));
    row.append(left, right);
    box.append(row);
    if (hasKids && !isCollapsed) {
      const chWrap = el('div', null, 'st-tree-children');
      for (const ch of node.children) {
        const chEl = renderNodeBranch(ch, targetId, q, onRepaint);
        if (chEl) chWrap.append(chEl);
      }
      if (chWrap.children.length > 0) box.append(chWrap);
    }
    return box;
  };

  const renderPlanDetail = plan => {
    detailCol.replaceChildren();
    if (!plan) {
      detailCol.append(el('p', '请从左侧选择一条运行计划或历史规划查看任务树详情。', 'st-muted-xs'));
      return;
    }
    const ts = plan.taskSummary || { total: 0, done: 0, running: 0, blocked: 0, todo: 0, percent: plan.percent || 0, tree: [] };
    const focusBox = el('div', null, 'st-focus-banner');
    if (plan.planPath) focusBox.dataset.planPath = plan.planPath;
    const planHumanTitle = humanizeDocumentBaseTitle(plan.planPath || '', plan.title || '') || plan.title || '执行计划';
    focusBox.title = formatEntityHoverTooltip({
      title: planHumanTitle,
      id: plan.id || '',
      path: plan.planPath || '',
    });
    const fTop = el('div', null, 'st-repo-opt-head');
    fTop.append(
      renderEntityBrief(document, {
        title: planHumanTitle,
        summary: plan.summary,
        code: '',
        typeLabel: plan.repoName,
        badge: plan.badge,
        path: plan.planPath,
      }, { showCode: false, showPath: false }),
      el('div', null, 'st-graph-controls'),
    );
    const toneCls = plan.status === 'completed' ? 'st-badge-emerald' : (plan.status === 'in_progress' ? 'st-badge-indigo' : 'st-badge-zinc');
    if (plan.repoId && plan.repoId !== state.repoId && typeof onJumpRepo === 'function') {
      const jumpRepoBtn = el('button', `↗ 切换到该仓库（${plan.repoName}）`, 'st-jump-pill');
      jumpRepoBtn.type = 'button';
      jumpRepoBtn.addEventListener('click', () => {
        if (state.repoId) {
          state.rtReturnRepo = { id: state.repoId, name: curRepo?.displayName || curRepo?.name || state.repoId };
        }
        state.rtScope = 'repo';
        state.rtSelectedTargetId = '__all__';
        onJumpRepo(plan.repoId);
      });
      fTop.lastChild.append(jumpRepoBtn);
    }
    const statusSpan = el('span', `${plan.statusLabel} | ${plan.percent ?? ts.percent ?? 0}%`, `st-badge ${toneCls}`);
    statusSpan.title = GLOSSARY['rt:taskStatus']?.short || '';
    fTop.lastChild.append(statusSpan);
    focusBox.append(fTop);

    const total = ts.total || 0;
    if (total > 0) {
      const bar = el('div', null, 'st-progress-multi');
      const seg = (cls, cnt) => { const d = el('div', null, cls); d.style.width = `${((cnt / total) * 100).toFixed(2)}%`; return d; };
      bar.append(seg('st-prog-seg-done', ts.done), seg('st-prog-seg-running', ts.running), seg('st-prog-seg-blocked', ts.blocked), seg('st-prog-seg-todo', ts.todo));
      const focusLine = el('div', `已完成 ${ts.done} | 进行中 ${ts.running} | 阻断 ${ts.blocked} | 待办 ${ts.todo} / 共 ${total} 项 (${ts.percent}%)`, 'st-muted-xs st-tabular');
      focusLine.style.marginTop = '8px';
      focusBox.append(bar, focusLine);
    } else if (plan.updatedAt) {
      focusBox.append(el('div', `最近更新：${formatIsoShort(plan.updatedAt)}${plan.isHistorical ? ' | 已归档历史规划' : ''}`, 'st-muted-xs'));
    }
    detailCol.append(focusBox);

    const card = el('div', null, 'st-card st-guide-section');
    const treeRoots = ts.tree || [];
    if (!treeRoots.length) {
      const pPath = String(plan.planPath || '');
      const isCsv = plan.fileFormat === 'csv' || /\.csv$/i.test(pPath);
      const isJson = plan.fileFormat === 'json' || /\.json$/i.test(pPath);
      if (isJson || isCsv) {
        if (isJson && plan.structuredText) {
          let parsedObj = null;
          try { parsedObj = JSON.parse(plan.structuredText); } catch {}
          const humanSummary = parsedObj ? summarizeStructuredJsonForHumans(parsedObj, planHumanTitle) : null;
          card.append(
            el('h3', humanSummary?.headline || '状态与执行回执摘要', ''),
          );
          card.firstChild.style.marginTop = '0';
          if (Array.isArray(humanSummary?.bullets) && humanSummary.bullets.length > 0) {
            const ul = el('ul', null, 'st-prose-list');
            for (const bTxt of humanSummary.bullets) ul.append(el('li', bTxt));
            card.append(ul);
          }
          const rawFold = el('details', null, 'st-page-diagnostics-fold');
          rawFold.append(el('summary', '查看原始结构化数据与路径明细'));
          const pre = el('pre', null, 'st-code-block');
          pre.style.maxHeight = '520px';
          pre.style.overflow = 'auto';
          pre.append(el('code', plan.structuredText));
          rawFold.append(pre);
          card.append(rawFold);
        } else {
          card.append(
            el('h3', '表格数据与状态记录预览', ''),
            el('p', '该文件记录阶段状态与统计条目，可展开查看原始记录内容。', 'st-muted-xs'),
          );
          card.firstChild.style.marginTop = '0';
          if (plan.structuredText) {
            const rawFold = el('details', null, 'st-page-diagnostics-fold');
            rawFold.append(el('summary', '查看原始表格文本'));
            const pre = el('pre', null, 'st-code-block');
            pre.style.maxHeight = '520px';
            pre.style.overflow = 'auto';
            pre.append(el('code', plan.structuredText));
            rawFold.append(pre);
            card.append(rawFold);
          }
        }
      } else if (plan.markdownText) {
        card.append(
          el('h3', '规划 / 规格章节正文', ''),
          el('p', '该 Markdown 文档按章节描述阶段目标与执行安排（未拆出独立复选框步骤），下方直接展示格式化章节正文。', 'st-muted-xs'),
        );
        card.firstChild.style.marginTop = '0';
        const proseBox = el('div', null, 'st-prose-container');
        proseBox.append(renderSafeMarkdownToDom(plan.markdownText, document));
        card.append(proseBox);
      } else {
        card.append(
          el('h3', '规划 / 规格文档摘要', ''),
          el('p', '该 Markdown 文档以自然章节记录规划目标（未包含复选框步骤），上方已展示中文标题、摘要与最近更新时间。', 'st-muted-xs'),
        );
        card.firstChild.style.marginTop = '0';
      }
      if (fleetFamCount > 0 && typeof onGoFleet === 'function') {
        const quickRow = el('div', null, 'st-empty-actions');
        quickRow.style.marginTop = '12px';
        const fb = el('button', `查看本机 ${fleetFamCount} 组智能体会话 →`, 'st-btn');
        fb.type = 'button';
        fb.addEventListener('click', onGoFleet);
        quickRow.append(fb);
        card.append(quickRow);
      }
      detailCol.append(card);
      return;
    }

    const ctrl = el('div', null, 'st-graph-toolbar');
    ctrl.style.padding = '0 0 12px 0';
    const pills = el('div', null, 'st-graph-controls');
    const qInp = el('input', null, 'st-input');
    qInp.id = 'st-runtime-plan-search';
    qInp.type = 'search';
    qInp.style.width = '240px';
    qInp.placeholder = '按波次、编号或步骤关键词过滤…';
    qInp.value = state.rtTaskQuery;
    ctrl.append(pills, qInp);
    const treeMount = el('div', null, 'st-task-tree-root');
    card.append(ctrl, treeMount);
    detailCol.append(card);

    const paintTree = () => {
      pills.replaceChildren();
      for (const [fk, fl] of [['all', '全部任务树'], ['incomplete', '仅看未完成'], ['focus', '聚焦当前活跃链路']]) {
        const b = el('button', fl, `st-btn${state.rtTaskFilter === fk ? ' is-active' : ''}`);
        b.type = 'button';
        b.addEventListener('click', () => { state.rtTaskFilter = fk; paintTree(); });
        pills.append(b);
      }
      treeMount.replaceChildren();
      const q = state.rtTaskQuery.trim().toLowerCase();
      let renderedCount = 0;
      for (const rootNode of treeRoots) {
        const elNode = renderNodeBranch(rootNode, plan.id, q, paintTree);
        if (elNode) { treeMount.append(elNode); renderedCount += 1; }
      }
      if (renderedCount === 0) {
        const emptyRow = el('div', null, 'st-empty-actions');
        const clrTreeBtn = el('button', '清空筛选条件', 'st-btn');
        clrTreeBtn.type = 'button';
        clrTreeBtn.addEventListener('click', () => { state.rtTaskFilter = 'all'; state.rtTaskQuery = ''; qInp.value = ''; paintTree(); });
        emptyRow.append(el('span', '该计划在当前筛选下无匹配项。', 'st-muted-xs'), clrTreeBtn);
        treeMount.append(emptyRow);
      }
    };
    qInp.addEventListener('input', () => { state.rtTaskQuery = qInp.value; paintTree(); });
    paintTree();
  };

  const paintMaster = () => {
    filterRow.replaceChildren();
    const counts = {
      all: scopedPlans.length,
      in_progress: scopedPlans.filter(p => p.status === 'in_progress' || p.status === 'pending').length,
      completed: scopedPlans.filter(p => p.status === 'completed').length,
    };
    for (const [fk, fl] of [['all', `全部 ${counts.all}`], ['in_progress', `进行中 ${counts.in_progress}`], ['completed', `已完成 ${counts.completed}`]]) {
      const b = el('button', fl, `st-btn st-btn-xs${state.rtPlanFilter === fk ? ' is-active' : ''}`);
      b.type = 'button';
      b.addEventListener('click', () => { state.rtPlanFilter = fk; paintMaster(); });
      filterRow.append(b);
    }

    const pq = (state.rtPlanQuery || '').trim().toLowerCase();
    const visiblePlans = scopedPlans.filter(p => {
      if (state.rtPlanFilter === 'in_progress' && p.status === 'completed') return false;
      if (state.rtPlanFilter === 'completed' && p.status !== 'completed') return false;
      if (pq && !`${p.title} ${p.summary} ${p.repoName} ${p.planPath}`.toLowerCase().includes(pq)) return false;
      return true;
    });

    planList.replaceChildren();
    if (!visiblePlans.length) {
      planList.append(el('p', '当前筛选条件下无匹配计划。', 'st-muted-xs'));
      const clr = el('button', '清空筛选条件', 'st-btn');
      clr.type = 'button';
      clr.addEventListener('click', () => { state.rtPlanFilter = 'all'; state.rtPlanQuery = ''; planSearch.value = ''; paintMaster(); });
      planList.append(clr);
      return visiblePlans;
    }
    if (!visiblePlans.some(p => p.id === state.rtSelectedPlanId)) {
      state.rtSelectedPlanId = visiblePlans[0].id;
    }

    const planDisambig = computeDisambiguatedLabels(visiblePlans, {
      getTitle: p => humanizeDocumentBaseTitle(p.planPath || '', p.title || '') || p.title || '执行计划',
      getId: p => p.id || '',
      getContextHint: p => p.repoName || extractPathDisambiguator(p.planPath || '', p.id || ''),
    });

    visiblePlans.forEach((p, pIdx) => {
      const dPlan = planDisambig[pIdx];
      const pHumanTitle = dPlan?.title || humanizeDocumentBaseTitle(p.planPath || '', p.title || '') || p.title || '执行计划';
      const card = el('button', null, `st-task-card${p.id === state.rtSelectedPlanId ? ' is-selected' : ''}`);
      card.type = 'button';
      card.dataset.planId = p.id;
      if (p.planPath) card.dataset.planPath = p.planPath;
      card.title = formatEntityHoverTooltip({
        title: pHumanTitle,
        id: p.id || '',
        path: p.planPath || '',
      });
      card.append(renderEntityBrief(document, {
        title: pHumanTitle,
        summary: p.summary,
        code: '',
        typeLabel: p.repoName,
        badge: p.badge,
        path: p.planPath,
        disambigSuffix: dPlan?.isColliding ? dPlan.disambigSuffix : '',
      }, { compact: true, showCode: false, showPath: false, maxSummaryChars: 74 }));
      const foot = el('div', null, 'st-task-card-meta st-tabular');
      foot.append(
        el('span', p.totalSteps > 0 ? `步骤 ${p.completedSteps}/${p.totalSteps} (${p.percent}%)` : p.statusLabel),
        el('span', formatIsoShort(p.updatedAt)),
      );
      card.append(foot);
      card.addEventListener('click', () => {
        state.rtSelectedPlanId = p.id;
        planList.querySelectorAll('.st-task-card').forEach(c => c.classList.toggle('is-selected', c.dataset.planId === p.id));
        renderPlanDetail(p);
      });
      planList.append(card);
    });
    return visiblePlans;
  };

  planSearch.addEventListener('input', () => { state.rtPlanQuery = planSearch.value; paintMaster(); });
  const initList = paintMaster();
  renderPlanDetail(initList.find(p => p.id === state.rtSelectedPlanId) || initList[0] || null);
}

function collectUniqueScopedLocks(scopedTargets) {
  const byKey = new Map();
  for (const t of scopedTargets || []) {
    for (const l of t.locks || []) {
      const key = l.path || l.id || `${t.id}:${l.name}`;
      if (!byKey.has(key)) {
        byKey.set(key, { ...l, targetTitles: t.title ? [t.title] : [] });
      } else {
        const prev = byKey.get(key);
        if (t.title && !prev.targetTitles.includes(t.title)) prev.targetTitles.push(t.title);
      }
    }
  }
  return [...byKey.values()];
}

function renderLockRadarSubpanel(host, scopedTargets, lockWarnMs) {
  const card = el('div', null, 'st-card st-guide-section');
  const allLocks = collectUniqueScopedLocks(scopedTargets);
  const activeCount = allLocks.filter(l => l.isActive).length;

  const head = el('div', null, 'st-graph-toolbar');
  head.style.padding = '0 0 10px 0';
  const left = el('div', null, 'st-graph-controls');
  const h3 = el('h3', '活跃排他文件锁雷达', '');
  h3.title = GLOSSARY['rt:tokenLock']?.short || '';
  left.append(h3, el('span', `活跃排他锁 ${activeCount} 把`, 'st-badge st-badge-indigo'));
  left.firstChild.style.margin = '0';
  head.append(left);
  card.append(head);
  card.append(el('p', '说明：本雷达仅观测运行时并发写集排他锁（静态 traceability-version-lock.json 请见「需求清单 / 审阅与对齐」）。演练沙箱锁可在右上角释放，真实项目磁盘锁仅供只读监测预警。', 'st-muted-xs'));

  if (!allLocks.length) {
    card.classList.add('is-empty-diag-card');
    card.append(el('p', '当前范围内暂无活跃排他文件锁，没有并发智能体写锁阻塞。', 'st-muted-xs'));
    host.append(card);
    return;
  }

  const grid = el('div', null, 'st-lock-grid');
  for (const lk of allLocks) {
    const isWarn = lk.isActive && lk.isStaleWarning;
    const lc = el('div', null, `st-lock-card${lk.isActive ? ' is-active' : ''}${isWarn ? ' is-warn' : ''}`);
    const top = el('div', null, 'st-repo-opt-head');
    top.append(el('strong', lk.name || 'lock'), el('span', lk.lockKind || 'lock', 'st-badge st-badge-zinc'));
    const statusBadge = isWarn
      ? createStatusBadgeNode(document, '持锁超时预警', 'amber', { withDot: true })
      : createStatusBadgeNode(document, '活跃持锁中', 'indigo', { withDot: true });

    const metaRow = el('div', null, 'st-repo-opt-head');
    metaRow.append(el('span', `持有者：${lk.owner || 'unknown'}`, 'st-muted-xs'), statusBadge);

    const timeRow = el('div', null, 'st-repo-opt-head');
    const durSpan = el('span', lk.isActive ? `已持锁 ${formatDurationMs(lk.ageMs)}` : `更新于 ${formatIsoShort(lk.acquiredAt)}`, 'st-tabular st-muted-xs');
    if (lk.isActive && lk.acquiredAt) {
      durSpan.dataset.lockAcquiredAt = lk.acquiredAt;
      durSpan.dataset.lockWarnMs = String(lockWarnMs);
    }
    timeRow.append(el('span', `获取：${formatIsoShort(lk.acquiredAt)}`, 'st-muted-xs'), durSpan);

    lc.append(top, el('div', lk.displayPath || lk.path || '', 'st-muted-xs st-tabular'), metaRow, timeRow);
    if (lk.targetTitles?.length > 1) lc.append(el('div', `关联监控源：${lk.targetTitles.join(' | ')}`, 'st-muted-xs'));
    if (lk.summary) lc.append(el('div', lk.summary, 'st-muted-xs'));
    grid.append(lc);
  }
  card.append(grid);
  host.append(card);
}

function renderEventChainSubpanel(host, scopedTargets) {
  const card = el('div', null, 'st-card st-guide-section');
  const stores = scopedTargets.map(t => ({ targetTitle: t.title, store: t.stateStore })).filter(x => x.store?.isStateStore);
  const head = el('div', null, 'st-repo-opt-head');
  const left = el('div', null, 'st-graph-controls');
  const chainH3 = el('h3', '事件溯源哈希链 (state-store)', '');
  chainH3.title = GLOSSARY['rt:stateStore']?.short || '';
  left.append(chainH3);
  left.firstChild.style.margin = '0';
  head.append(left, el('span', `状态库 ${stores.length} 个`, 'st-badge st-badge-indigo'));
  card.append(head);

  if (!stores.length) {
    card.classList.add('is-empty-diag-card');
    card.append(el('p', '当前范围内暂无初始化的 state-store 状态目录。', 'st-muted-xs'));
    host.append(card);
    return;
  }

  for (const { targetTitle, store } of stores) {
    const box = el('div', null, 'st-chain-box');
    const stHead = el('div', null, 'st-repo-opt-head');
    const tone = store.integrity === 'VALID' ? 'emerald' : (store.integrity === 'CHAIN_BROKEN' ? 'rose' : (store.integrity === 'STALE_HEAD' ? 'amber' : 'zinc'));
    const chainTargetEl = el('div', targetTitle, 'st-muted-xs');
    if (store.displayPath) {
      chainTargetEl.dataset.storePath = store.displayPath;
      chainTargetEl.title = formatEntityHoverTooltip({ title: targetTitle, path: store.displayPath });
    }
    const chainBadgeEl = el('span', `${formatHumanStatus(store.integrity || 'NONE')} | 序号 #${store.lastSequence ?? 0} | 纪元 #${store.fencing ?? 0}`, `st-badge st-badge-${tone}`);
    chainBadgeEl.dataset.integrity = String(store.integrity || 'NONE');
    chainBadgeEl.title = `${store.integrity || 'NONE'}${store.displayPath ? `\n位置：${store.displayPath}` : ''}`;
    stHead.append(
      chainTargetEl,
      chainBadgeEl,
    );
    box.append(stHead);
    if (store.integrityError) box.append(el('p', `异常提示：${store.integrityError}`, 'st-muted-xs'));

    const events = store.events || [];
    if (events.length === 0) {
      box.append(el('p', '事件日志为空。', 'st-muted-xs'));
    } else {
      const tblWrap = el('div', null, 'st-table-wrap');
      const tbl = el('table', null, 'st-prose-table');
      const thead = el('thead');
      const hr = el('tr');
      for (const [h, tip] of [['序号', null], ['事件类型 (eventType)', null], ['产生者 (producer)', null], ['时间戳', null], ['recordDigest 摘要', null], ['链接校验', 'col:chainVer']]) {
        const th = el('th', h);
        if (tip && GLOSSARY[tip]?.short) th.title = GLOSSARY[tip].short;
        hr.append(th);
      }
      thead.append(hr);
      const tbody = el('tbody');
      for (const ev of [...events].reverse().slice(0, 50)) {
        const tr = el('tr');
        const dig = ev.recordDigest ? `${String(ev.recordDigest).slice(0, 18)}…` : '—';
        const tdVer = el('td');
        tdVer.append(createStatusBadgeNode(document, ev.digestVerified !== false ? '链校验通过' : '链断裂', ev.digestVerified !== false ? 'emerald' : 'rose', { withDot: true }));
        tr.append(
          el('td', `#${String(ev.sequence).padStart(6, '0')}`, 'st-tabular'),
          el('td', ev.eventType || '—'),
          el('td', ev.producer || '—'),
          el('td', formatIsoShort(ev.recordedAt), 'st-tabular'),
          el('td', dig, 'st-tabular'),
          tdVer,
        );
        tbody.append(tr);
      }
      tbl.append(thead, tbody);
      tblWrap.append(tbl);
      box.append(tblWrap);
    }
    card.append(box);
  }
  host.append(card);
}

function renderProcessSubpanel(host, scopedTargets) {
  const card = el('div', null, 'st-card st-guide-section');
  const procs = scopedTargets.flatMap(t => (t.processes || []).map(p => ({ ...p, targetTitle: t.title })));
  const head = el('div', null, 'st-repo-opt-head');
  const left = el('div', null, 'st-graph-controls');
  const procH3 = el('h3', '受管子进程监督轨迹 (supervise-process)', '');
  procH3.title = GLOSSARY['rt:processStatus']?.short || '';
  left.append(procH3);
  left.firstChild.style.margin = '0';
  head.append(left, el('span', `共 ${procs.length} 条调用记录`, 'st-badge st-badge-indigo'));
  card.append(head);

  if (!procs.length) {
    card.classList.add('is-empty-diag-card');
    card.append(el('p', '当前范围内暂无受管子进程监督记录（invocation.json / *.watchdog.json）。', 'st-muted-xs'));
    host.append(card);
    return;
  }

  const tblWrap = el('div', null, 'st-table-wrap');
  const tbl = el('table', null, 'st-prose-table');
  const thead = el('thead');
  const hr = el('tr');
  for (const [h, tip] of [['日志来源 / 文件', null], ['PID', null], ['命令/脚本', null], ['状态', 'rt:processStatus'], ['退出码', null], ['耗时', null], ['保护标记', 'col:procGuard']]) {
    const th = el('th', h);
    if (tip && GLOSSARY[tip]?.short) th.title = GLOSSARY[tip].short;
    hr.append(th);
  }
  thead.append(hr);
  const tbody = el('tbody');
  for (const p of procs) {
    const tr = el('tr');
    const tone = p.processStatus === 'RUNNING' ? 'indigo' : (p.processStatus === 'EXITED' && p.ok ? 'emerald' : (p.processStatus === 'TIMED_OUT' ? 'amber' : 'rose'));
    const tdSt = el('td');
    const stBadgeEl = el('span', formatHumanStatus(p.processStatus), `st-badge st-badge-${tone}`);
    stBadgeEl.dataset.processStatus = String(p.processStatus || '');
    stBadgeEl.title = String(p.processStatus || '');
    tdSt.append(stBadgeEl);
    const tdGuard = el('td');
    if (p.timedOut) tdGuard.append(createStatusBadgeNode(document, `超时强杀 (${p.killSignal || 'SIGKILL'})`, 'amber', { withDot: true }));
    else tdGuard.append(el('span', p.ok ? '正常受控退出' : '异常退出', 'st-muted-xs'));

    tr.append(
      el('td', `${p.targetTitle} | ${p.label}`, 'st-muted-xs'),
      el('td', p.pid !== null && p.pid !== undefined ? String(p.pid) : '—', 'st-tabular'),
      el('td', p.command || p.label, 'st-tabular'),
      tdSt,
      el('td', p.exitCode !== null && p.exitCode !== undefined ? String(p.exitCode) : '—', 'st-tabular'),
      el('td', formatDurationMs(p.durationMs), 'st-tabular'),
      tdGuard,
    );
    tbody.append(tr);
  }
  tbl.append(thead, tbody);
  tblWrap.append(tbl);
  card.append(tblWrap);
  host.append(card);
}

function renderDiagnosticsView(host, scopedTargets, lockWarnMs, { onEditTarget = null, onRemoveTarget = null, onReleaseSandboxLock = null } = {}) {
  const diagWrap = el('div', null, 'st-diag-container');
  const allLocks = collectUniqueScopedLocks(scopedTargets);
  const staleLocks = allLocks.filter(l => l.isActive && l.isStaleWarning);
  const brokenChains = scopedTargets.filter(t => t.stateStore?.integrity === 'CHAIN_BROKEN' || t.stateStore?.integrity === 'STALE_HEAD');
  const timedOutProcs = scopedTargets.flatMap(t => t.processes || []).filter(p => p.processStatus === 'TIMED_OUT');
  const warnTotal = staleLocks.length + brokenChains.length + timedOutProcs.length;

  const healthBar = el('div', null, `st-diag-health-bar${warnTotal > 0 ? ' is-warn' : ''}`);
  const healthLead = el('span', null, 'st-focus-title-row');
  healthLead.append(
    createStatusDotNode(document, warnTotal === 0 ? 'emerald' : 'amber'),
    el(
      'span',
      warnTotal === 0
        ? '底层运行健康：0 把超时排他锁 | 0 条损坏哈希链 | 0 个超时强杀进程'
        : `发现 ${warnTotal} 项底层告警：超时锁 ${staleLocks.length} 把 | 链异常 ${brokenChains.length} 处 | 超时强杀进程 ${timedOutProcs.length} 个`,
    ),
  );
  healthBar.append(
    healthLead,
    el('span', `监控目标 ${scopedTargets.length} 个`, 'st-muted-xs'),
  );
  diagWrap.append(healthBar);

  const hasStores = scopedTargets.some(t => t.stateStore?.isStateStore);
  const hasProcs = scopedTargets.some(t => (t.processes || []).length > 0);
  const allThreeEmpty = allLocks.length === 0 && !hasStores && !hasProcs;
  const cardsHost = allThreeEmpty ? el('div', null, 'st-diag-empty-grid') : diagWrap;

  renderLockRadarSubpanel(cardsHost, scopedTargets, lockWarnMs);
  renderEventChainSubpanel(cardsHost, scopedTargets);
  renderProcessSubpanel(cardsHost, scopedTargets);
  if (allThreeEmpty) diagWrap.append(cardsHost);

  const secCard = el('div', null, 'st-card st-guide-section');
  secCard.append(el('h3', state.rtScope === 'repo' ? '当前项目运行源明细' : '全工作区运行源明细', ''));
  secCard.firstChild.style.marginTop = '0';
  if (!scopedTargets.length) {
    secCard.append(el('p', '当前范围暂无运行源。', 'st-muted-xs'));
  } else {
    secCard.append(wrapProseTable(buildRuntimeTargetsTable(scopedTargets, document, {
      writable: state.writable,
      onEdit: onEditTarget,
      onRemove: onRemoveTarget,
      onReleaseSandboxLock,
    })));
  }
  diagWrap.append(secCard);
  host.append(diagWrap);
}

function renderRuntimeScopeToolbar(targetHost, {
  curRepo,
  repoTargets,
  allTargets,
  scopeBaseTargets,
  hideMountCta = false,
  returnRepo = null,
  onReturnRepo = null,
  onEditTarget,
  onRemoveTarget,
  onPaintSync,
  onMountSync,
}) {
  const bar = el('div', null, 'st-rt-scope-row');
  const leftBar = el('div', null, 'st-graph-controls');
  if (returnRepo?.id && returnRepo.id !== curRepo?.id && typeof onReturnRepo === 'function') {
    const retBtn = el('button', `↩ 切回原仓库（${returnRepo.name}）`, 'st-jump-pill');
    retBtn.type = 'button';
    retBtn.dataset.action = 'return-prev-repo';
    retBtn.addEventListener('click', onReturnRepo);
    leftBar.append(retBtn);
  }
  const scopeSwitch = el('div', null, 'st-view-switch');
  const bRepo = el('button', `聚焦当前项目 (${curRepo?.name || '当前仓'} | ${repoTargets.length})`, `st-btn st-btn-xs${state.rtScope === 'repo' ? ' is-active' : ''}`);
  bRepo.type = 'button';
  bRepo.addEventListener('click', () => {
    state.rtScope = 'repo';
    state.rtSelectedTargetId = '__all__';
    if (typeof onPaintSync === 'function') onPaintSync();
    else renderRuntimePanel({ forceRefresh: false });
  });
  const bAll = el('button', `全工作区监控源聚合 (${allTargets.length} 源)`, `st-btn st-btn-xs${state.rtScope === 'workspace' ? ' is-active' : ''}`);
  bAll.type = 'button';
  bAll.addEventListener('click', () => {
    state.rtScope = 'workspace';
    state.rtSelectedTargetId = '__all__';
    if (typeof onPaintSync === 'function') onPaintSync();
    else renderRuntimePanel({ forceRefresh: false });
  });
  scopeSwitch.append(bRepo, bAll);

  const srcSelect = el('select', null, 'st-select st-select-compact');
  srcSelect.style.width = 'auto';
  const optAll = el('option', `全部范围运行源 (${scopeBaseTargets.length})`);
  optAll.value = '__all__';
  srcSelect.append(optAll);
  for (const t of scopeBaseTargets) {
    const o = el('option', `${t.title} [${t.badge}]`);
    o.value = t.id;
    if (state.rtSelectedTargetId === t.id) o.selected = true;
    srcSelect.append(o);
  }
  srcSelect.addEventListener('change', () => {
    state.rtSelectedTargetId = srcSelect.value;
    if (typeof onPaintSync === 'function') onPaintSync();
    else renderRuntimePanel({ forceRefresh: false });
  });
  leftBar.append(scopeSwitch, srcSelect);

  const customTargets = scopeBaseTargets.filter(t => t.isUserRegistered);
  for (const ct of customTargets) {
    leftBar.append(el('span', `${ct.title} (${ct.id})`, 'st-badge st-badge-zinc'));
    const edBtn = el('button', '编辑', 'st-btn st-btn-xs');
    edBtn.type = 'button';
    edBtn.disabled = !state.writable;
    edBtn.addEventListener('click', () => onEditTarget?.(ct));
    const rmBtn = el('button', '移除', 'st-btn st-btn-xs');
    rmBtn.type = 'button';
    rmBtn.disabled = !state.writable;
    rmBtn.addEventListener('click', () => onRemoveTarget?.(ct));
    leftBar.append(edBtn, rmBtn);
  }

  const rightBar = el('div', null, 'st-graph-controls');
  if (!hideMountCta) {
    const mountBtn = el('button', '+ 添加日志来源', 'st-btn st-btn-xs');
    mountBtn.type = 'button';
    mountBtn.disabled = !state.writable;
    mountBtn.addEventListener('click', () => openRegisterRuntimeModal(() => (onMountSync ? onMountSync() : renderRuntimePanel({ forceRefresh: true }))));
    rightBar.append(mountBtn);
  }

  bar.append(leftBar, rightBar);
  targetHost.append(bar);
}

let runtimeLoadSeq = 0;

async function renderRuntimePanel({ forceRefresh = true } = {}) {
  stopLockTicker();
  const host = document.getElementById('st-panel-runtime');
  const mySeq = ++runtimeLoadSeq;
  if (!state.runtime) {
    host.replaceChildren(el('p', '正在采集 Foundation 运行态与会话编队快照…', 'st-muted-xs'));
  }
  if (forceRefresh || !state.runtime || state.runtimeRepoId !== state.repoId) {
    try {
      const [rtRes, fleetRes, stbRes, trialsRes] = await Promise.all([
        apiJson(`/api/studio/runtime?repo=${encodeURIComponent(state.repoId || '')}`),
        apiJson('/api/studio/fleet').catch(() => null),
        apiJson('/api/studio/stb').catch(() => null),
        apiJson('/api/studio/trials').catch(() => null),
      ]);
      if (mySeq !== runtimeLoadSeq) return;
      state.runtime = rtRes;
      state.runtimeRepoId = state.repoId;
      if (fleetRes) state.fleet = fleetRes;
      if (stbRes) state.stb = stbRes;
      if (trialsRes) state.trials = trialsRes;
    } catch (err) {
      if (mySeq !== runtimeLoadSeq) return;
      host.replaceChildren(el('p', `读取运行态失败：${err.message}`, 'st-muted-xs'));
      return;
    }
  }

  const paintRuntimeView = () => {
    stopLockTicker();
    host.replaceChildren();
    const rt = state.runtime;
    if (!rt) return;
    const curRepo = state.repos.find(r => r.id === state.repoId);
    const allTargets = rt.targets || [];
    const repoTargets = state.repoId
      ? allTargets.filter(t => t.repoId === state.repoId || t.isSandbox)
      : allTargets;
    const scopeBaseTargets = state.rtScope === 'repo' ? repoTargets : allTargets;
    if (state.rtSelectedTargetId !== '__all__' && !scopeBaseTargets.some(t => t.id === state.rtSelectedTargetId)) {
      state.rtSelectedTargetId = '__all__';
    }
    const scopedTargets = state.rtSelectedTargetId === '__all__'
      ? scopeBaseTargets
      : scopeBaseTargets.filter(t => t.id === state.rtSelectedTargetId);

    const sLocks = collectUniqueScopedLocks(scopedTargets);
    const sActiveLocks = sLocks.filter(l => l.isActive);
    const sWarnCount = sActiveLocks.filter(l => l.isStaleWarning).length
      + scopedTargets.filter(t => t.stateStore?.integrity === 'CHAIN_BROKEN').length
      + scopedTargets.flatMap(t => t.processes || []).filter(p => p.processStatus === 'TIMED_OUT').length;
    const fleetFamCount = state.fleet?.families?.length ?? 0;
    const stbRedCount = state.stb?.kpi?.redCardCount ?? 0;
    const stbTotalCount = state.stb?.kpi?.totalBundles ?? 0;
    const trialCount = state.trials?.recentTrials?.length ?? 0;

    const runSampleTrialWithGuard = async ({ presetId, subjectId, promptText }, triggerBtn) => {
      if (!state.writable) {
        showStudioToast('当前处于只读模式（--readonly），无法启动最小样例试跑沙箱。', { tone: 'warn' });
        return;
      }
      const prevTxt = triggerBtn?.textContent;
      if (triggerBtn) { triggerBtn.disabled = true; triggerBtn.textContent = '隔离沙箱试跑与对账中…'; }
      try {
        const csrf = await apiJson('/api/studio/driver/csrf', {
          headers: { 'X-Studio-Request': '1' },
        });
        const res = await apiJson('/api/studio/driver/run-trial', {
          method: 'POST',
          body: JSON.stringify({
            presetId,
            subjectId,
            promptText,
            hitlConfirmed: true,
            csrfToken: csrf.token,
          }),
        });
        if (res.trial?.trialId) state.rtSelectedTrialId = res.trial.trialId;
        if (res.stbEntry?.id) state.rtSelectedStbId = res.stbEntry.id;
        showStudioToast(
          res.trial?.suspectedFabrication
            ? `试跑捕获疑似伪造完成硬闸红牌：${res.trial.bundleId}`
            : `隔离沙箱最小样例试跑完成：${res.trial?.bundleId || ''}`,
          { tone: res.trial?.suspectedFabrication ? 'warn' : 'emerald' },
        );
        renderRuntimePanel({ forceRefresh: true });
      } catch (err) {
        showStudioToast(`最小样例试跑失败：${err.message}`, { tone: 'error' });
      } finally {
        if (triggerBtn) { triggerBtn.disabled = !state.writable; triggerBtn.textContent = prevTxt || '在隔离沙箱启动最小样例试跑'; }
      }
    };

    const runLiveStbDemoWithHitl = async (mode, triggerBtn) => {
      if (!state.writable) {
        showStudioToast('当前处于只读模式（--readonly），无法启动执行驱动实跑演练。', { tone: 'warn' });
        return;
      }
      const label = mode === 'clean' ? '净室通过轨迹' : '疑似伪造完成拦截演练';
      const confirmed = window.confirm(
        `【人工显式确认】\n即将于本地禁网隔离临时沙箱中启动执行驱动子进程执行「${label}」，并调用防伪审计对账。\n是否确认授权执行？`,
      );
      if (!confirmed) return;
      const prevTxt = triggerBtn?.textContent;
      if (triggerBtn) { triggerBtn.disabled = true; triggerBtn.textContent = '沙箱执行与对账中…'; }
      try {
        const csrf = await apiJson('/api/studio/driver/csrf', {
          headers: { 'X-Studio-Request': '1' },
        });
        const res = await apiJson('/api/studio/driver/run-demo', {
          method: 'POST',
          body: JSON.stringify({
            mode,
            hitlConfirmed: true,
            csrfToken: csrf.token,
          }),
        });
        if (res.entry?.id) state.rtSelectedStbId = res.entry.id;
        showStudioToast(
          res.entry?.suspectedFabrication
            ? `已捕获并亮起疑似伪造完成红牌：${res.entry.bundleId}`
            : `净室沙箱轨迹对账通过：${res.entry?.bundleId || ''}`,
          { tone: res.entry?.suspectedFabrication ? 'warn' : 'emerald' },
        );
        renderRuntimePanel({ forceRefresh: true });
      } catch (err) {
        showStudioToast(`执行驱动演练失败：${err.message}`, { tone: 'error' });
      } finally {
        if (triggerBtn) { triggerBtn.disabled = !state.writable; triggerBtn.textContent = prevTxt || '实跑演练'; }
      }
    };

    const runSandboxWithGuard = async triggerBtn => {
      const prevTxt = triggerBtn?.textContent;
      if (triggerBtn) { triggerBtn.disabled = true; triggerBtn.textContent = '演练中…'; }
      try {
        await apiJson('/api/studio/runtime/sandbox', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        showStudioToast('已生成隔离沙箱演练数据（含多级任务树、多会话编队与排他写锁）', { tone: 'emerald' });
        renderRuntimePanel({ forceRefresh: true });
      } catch (err) {
        showStudioToast(`启动沙箱演练失败：${err.message}`, { tone: 'error' });
      } finally {
        if (triggerBtn) { triggerBtn.disabled = !state.writable; triggerBtn.textContent = prevTxt || '运行隔离沙箱演练'; }
      }
    };

    const releaseSandboxWithGuard = async triggerBtn => {
      if (triggerBtn) triggerBtn.disabled = true;
      try {
        await apiJson('/api/studio/runtime/sandbox/release', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        showStudioToast('已释放沙箱排他写锁', { tone: 'emerald' });
        renderRuntimePanel({ forceRefresh: true });
      } catch (err) {
        showStudioToast(`释放沙箱锁失败：${err.message}`, { tone: 'error' });
      } finally {
        if (triggerBtn) triggerBtn.disabled = !state.writable;
      }
    };

    const handleEditTarget = target => {
      if (!state.writable) {
        showStudioToast('当前处于只读模式（--readonly），无法编辑日志来源。', { tone: 'warn' });
        return;
      }
      openRegisterRuntimeModal(() => renderRuntimePanel({ forceRefresh: true }), target);
    };

    const handleRemoveTarget = async target => {
      if (!state.writable) {
        showStudioToast('当前处于只读模式（--readonly），无法移除日志来源。', { tone: 'warn' });
        return;
      }
      try {
        await apiJson('/api/studio/runtime/unregister', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: target.id }),
        });
        if (state.rtSelectedTargetId === target.id) state.rtSelectedTargetId = '__all__';
        showStudioToast(`已移除自定义日志来源「${target.id}」`, { tone: 'emerald' });
        renderRuntimePanel({ forceRefresh: true });
      } catch (err) {
        showStudioToast(`移除运行源失败：${err.message}`, { tone: 'error' });
      }
    };

    const allPlans = rt.plans || [];
    const scopedPlansCount = allPlans.filter(p => {
      if (state.rtSelectedTargetId !== '__all__' && p.targetId !== state.rtSelectedTargetId) return false;
      if (state.rtScope === 'repo' && p.repoId !== state.repoId && !p.isSandbox) return false;
      return true;
    }).length;
    const isTasksEmptyState = state.rtView === 'tasks' && scopedPlansCount === 0;
    const isFleetEmptyState = state.rtView === 'fleet' && fleetFamCount === 0;
    const hideDuplicateSandboxCta = isTasksEmptyState || isFleetEmptyState;

    // 紧凑双层头卡（第 1 层：子页签切换 + SSE + 按需非重复沙箱动作；第 2 层：聚焦范围与运行源）
    const headerShell = el('div', null, 'st-card st-rt-header-card');
    const topNavRow = el('div', null, 'st-rt-subtabs-head');
    const subBar = el('div', null, 'st-graph-controls');
    for (const [vk, dotTone, vl, tipKey] of [
      ['tasks', null, '任务推进树', 'rt:view:tasks'],
      ['fleet', null, `智能体会话编队 (${fleetFamCount})`, 'rt:view:fleet'],
      ['stb', stbRedCount > 0 ? 'rose' : null, `会话轨迹防伪核验 (${stbRedCount > 0 ? `${stbRedCount} 红牌` : `${stbTotalCount} 份`})`, 'rt:view:stb'],
      ['trial', null, `最小样例试跑 (${trialCount})`, 'rt:view:trial'],
      ['diag', sWarnCount > 0 ? 'amber' : 'emerald', `异常排障 (${sWarnCount > 0 ? `${sWarnCount} 告警` : '无卡死'})`, 'rt:view:diag'],
    ]) {
      const b = el('button', null, `st-btn${state.rtView === vk ? ' is-active' : ''}`);
      b.type = 'button';
      if (tipKey && GLOSSARY[tipKey]?.short) b.title = GLOSSARY[tipKey].short;
      if (dotTone) b.append(createStatusDotNode(document, dotTone));
      b.append(el('span', vl));
      b.addEventListener('click', () => { state.rtView = vk; paintRuntimeView(); });
      subBar.append(b);
    }

    const rightBar = el('div', null, 'st-graph-controls');
    const ssePill = el('span', null, 'st-live-pill');
    ssePill.append(el('span', null, 'st-live-dot'), el('span', state.rtSseStatus === 'connected' ? '实时同步中' : '重连中…'));

    const sbxBtn = el('button', '运行隔离沙箱演练', isCleanShellActive() ? 'st-btn' : 'st-btn st-btn-primary');
    sbxBtn.type = 'button';
    sbxBtn.disabled = !state.writable;
    sbxBtn.hidden = hideDuplicateSandboxCta;
    sbxBtn.addEventListener('click', () => runSandboxWithGuard(sbxBtn));

    rightBar.append(ssePill, sbxBtn);
    if (rt.hasActiveSandboxLock) {
      const relBtn = el('button', '释放沙箱锁', 'st-btn st-btn-amber');
      relBtn.type = 'button';
      relBtn.disabled = !state.writable;
      relBtn.addEventListener('click', () => releaseSandboxWithGuard(relBtn));
      rightBar.append(relBtn);
    }
    topNavRow.append(subBar, rightBar);
    headerShell.append(topNavRow);

    if (state.rtView === 'tasks' || state.rtView === 'diag') {
      renderRuntimeScopeToolbar(headerShell, {
        curRepo,
        repoTargets,
        allTargets,
        scopeBaseTargets,
        hideMountCta: isTasksEmptyState,
        returnRepo: state.rtReturnRepo,
        onReturnRepo: () => {
          const prevId = state.rtReturnRepo?.id;
          state.rtReturnRepo = null;
          state.rtScope = 'repo';
          state.rtSelectedTargetId = '__all__';
          if (prevId) selectRepo(prevId);
        },
        onEditTarget: handleEditTarget,
        onRemoveTarget: handleRemoveTarget,
        onPaintSync: paintRuntimeView,
        onMountSync: () => renderRuntimePanel({ forceRefresh: true }),
      });
    }
    host.append(headerShell);

    const viewHost = el('div');
    host.append(viewHost);

    const lockWarnMs = rt.kpi?.lockWarnMs || 30000;
    if (state.rtView === 'tasks') {
      renderTaskTreeView(viewHost, scopedTargets, {
        plans: allPlans,
        workspaceSummary: rt.workspaceSummary || null,
        curRepo,
        fleetFamCount,
        onGoFleet: () => { state.rtView = 'fleet'; paintRuntimeView(); },
        onScopeWorkspace: paintRuntimeView,
        onJumpRepo: nextRepoId => selectRepo(nextRepoId),
        onRunSandbox: runSandboxWithGuard,
        onMountSource: () => openRegisterRuntimeModal(() => renderRuntimePanel({ forceRefresh: true })),
      });
    } else if (state.rtView === 'fleet') {
      const paintFleet = () => {
        mountFleetMonitor(viewHost, {
          fleetData: state.fleet,
          state,
          doc: document,
          infoTrigger,
          onStateChange: paintFleet,
          onRefresh: async () => {
            state.fleet = await apiJson('/api/studio/fleet').catch(() => state.fleet);
            paintRuntimeView();
          },
          onRunSandbox: () => runSandboxWithGuard(sbxBtn),
        });
      };
      paintFleet();
    } else if (state.rtView === 'stb') {
      const paintStb = () => {
        mountStbReconciliationPanel(viewHost, {
          stbData: state.stb,
          state,
          doc: document,
          writable: state.writable,
          onSelectEntry: () => paintStb(),
          onRunLiveDemo: (mode, btn) => runLiveStbDemoWithHitl(mode, btn),
        });
      };
      paintStb();
    } else if (state.rtView === 'trial') {
      mountSampleTrialPanel(viewHost, {
        trialsData: state.trials,
        state,
        doc: document,
        writable: state.writable,
        onRunTrial: (params, btn) => runSampleTrialWithGuard(params, btn),
        onOpenStbTrace: stbEntryId => {
          state.rtSelectedStbId = stbEntryId;
          state.rtView = 'stb';
          paintRuntimeView();
        },
      });
    } else {
      renderDiagnosticsView(viewHost, scopedTargets, lockWarnMs, {
        onEditTarget: handleEditTarget,
        onRemoveTarget: handleRemoveTarget,
        onReleaseSandboxLock: releaseSandboxWithGuard,
      });
    }

    if (sActiveLocks.length > 0 && state.tab === 'runtime' && state.rtView === 'diag') {
      lockTickTimer = setInterval(() => {
        if (state.tab !== 'runtime' || state.rtView !== 'diag') { stopLockTicker(); return; }
        const nodes = host.querySelectorAll('[data-lock-acquired-at]');
        const now = Date.now();
        for (const n of nodes) {
          const ts = Date.parse(n.dataset.lockAcquiredAt || '');
          if (!Number.isFinite(ts)) continue;
          const ageMs = Math.max(0, now - ts);
          n.textContent = `已持锁 ${formatDurationMs(ageMs)}`;
        }
      }, 1000);
    }
  };

  paintRuntimeView();
}

let lifecycleLoadSeq = 0;

async function renderLifecyclePanel({ forceRefresh = false } = {}) {
  const host = document.getElementById('st-panel-lifecycle');
  if (!host) return;
  const mySeq = ++lifecycleLoadSeq;
  if (!state.lifecycleData) {
    host.replaceChildren(el('p', '正在执行全生态只读机器探针（版本、Git Tag、Foundation 轨道、SHA-256 收据与里程碑核验）…', 'st-muted-xs'));
  }
  if (forceRefresh || !state.lifecycleData) {
    try {
      const lcParams = new URLSearchParams();
      if (state.repoId) lcParams.set('repo', state.repoId);
      if (forceRefresh) lcParams.set('refresh', '1');
      const qs = lcParams.toString() ? `?${lcParams.toString()}` : '';
      const [lcRes, wizCat] = await Promise.all([
        apiJson(`/api/studio/lifecycle${qs}`),
        state.wizardCatalog ? Promise.resolve(state.wizardCatalog) : apiJson('/api/studio/wizard/catalog').catch(() => null),
      ]);
      if (mySeq !== lifecycleLoadSeq) return;
      state.lifecycleData = lcRes;
      if (wizCat) state.wizardCatalog = wizCat;
      if (lcRes.available) {
        state.lifecycleSummary = {
          available: true,
          ownedByCurrentRepo: Boolean(lcRes.ownedByCurrentRepo ?? state.lifecycleSummary?.ownedByCurrentRepo),
          hostRepoId: lcRes.hostRepoId,
          subject: lcRes.subject,
          ringByRepoName: lcRes.ringByRepoName || {},
        };
        syncLifecycleTabVisibility();
      } else {
        syncRepoLifecycleOwnership(state.repoId, Boolean(lcRes.ownedByCurrentRepo));
      }
    } catch (err) {
      if (mySeq !== lifecycleLoadSeq) return;
      host.replaceChildren(el('p', `加载全周期协同探针失败：${err.message}`, 'st-muted-xs'));
      return;
    }
  }

  let wizardCatalogFetchPending = false;
  const paint = () => {
    if (state.lcSubView === 'wizard' && !state.wizardCatalog && !wizardCatalogFetchPending) {
      wizardCatalogFetchPending = true;
      apiJson('/api/studio/wizard/catalog')
        .then(cat => {
          if (cat) {
            state.wizardCatalog = cat;
            if (mySeq === lifecycleLoadSeq) paint();
          }
        })
        .catch(() => {})
        .finally(() => { wizardCatalogFetchPending = false; });
    }
    mountLifecyclePanel(host, {
      data: state.lifecycleData,
      state,
      doc: document,
      writable: state.writable,
      apiJson,
      wizardCatalog: state.wizardCatalog,
      onWizardCreated: async created => {
        if (created?.ecosystem) {
          await applyEcosystemUpdate(created.ecosystem, created.addedRepoId);
        }
        showStudioToast(`已通过模板向导创建项目「${created?.project?.projectName || created?.project?.projectId || ''}」`, { tone: 'emerald' });
        if (created?.addedRepoId) switchTab('graph');
      },
      onStateChange: paint,
      onRefresh: async btn => {
        if (btn) { btn.disabled = true; btn.textContent = '探针扫描中…'; }
        await renderLifecyclePanel({ forceRefresh: true });
        showStudioToast('已完成全周期只读机器探针重测', { tone: 'emerald' });
      },
      onSelectRepo: async nextRepoId => {
        if (!nextRepoId) return;
        await selectRepo(nextRepoId, { skipRender: true });
        const hitRepo = state.repos.find(r => r.id === nextRepoId);
        showStudioToast(`已切换当前仓库至「${hitRepo?.displayName || hitRepo?.name || nextRepoId}」，正在打开审阅与对齐视图`, { tone: 'emerald' });
        switchTab('review');
      },
      onOpenDoc: async (hostRepoId, docPath) => {
        const targetRepoId = hostRepoId || state.repoId;
        if (targetRepoId && targetRepoId !== state.repoId) {
          await selectRepo(targetRepoId, { skipRender: true });
        }
        const clean = String(docPath || '').trim();
        const items = [...(state.snap?.reviewItems || []), ...(state.snap?.nodes || [])];
        const hit = items.find(i => i.path === clean || i.uid === clean);
        if (hit) {
          state.selectedUid = hit.uid;
          state.selectedAnchor = null;
          state.reviewMode = 'reader';
          switchTab('review');
        } else {
          showStudioToast(`提示：可在高阶工作区审阅目录中查阅 ${clean}`, { tone: 'emerald' });
          state.reviewMode = 'reader';
          switchTab('review');
        }
      },
      onOpenWorkbench: () => switchTab('workbench'),
    });
  };
  paint();
}

let workbenchLoadSeq = 0;

function computeSelectedProfileSpecs() {
  const q1 = state.wbProfilesData?.questions?.[0]?.options?.find(o => o.id === state.wbProfileKind);
  const q2Opts = state.wbProfilesData?.questions?.[1]?.options || [];
  const specs = [...(q1?.specs || ['skill-family:L2', 'software-engineering:web'])];
  for (const extraId of state.wbProfileExtras || []) {
    const eo = q2Opts.find(o => o.id === extraId);
    for (const sp of eo?.addSpecs || []) specs.push(sp);
  }
  return [...new Set(specs)];
}

async function copyTextToClipboard(text, btnNode = null) {
  const orig = btnNode?.textContent || '';
  try {
    await navigator.clipboard?.writeText(String(text || ''));
    if (btnNode) {
      btnNode.textContent = '✓ 已复制';
      setTimeout(() => { btnNode.textContent = orig; }, 1500);
    }
    showStudioToast('已复制到剪贴板，可直接粘贴到对话中', { tone: 'emerald' });
  } catch {
    showStudioToast('浏览器剪贴板受限，请手动复制文本', { tone: 'warn' });
  }
}

function renderExecDrawer() {
  const drawerHost = document.getElementById('st-exec-drawer');
  if (!drawerHost) return;
  mountExecutionDrawer(drawerHost, {
    doc: document,
    state,
    repoId: state.repoId,
    writable: state.writable,
    apiJson,
    onStateChange: renderExecDrawer,
    onCopyText: copyTextToClipboard,
    onToast: showStudioToast,
    onClose: async () => {
      await silentRefreshRepoAndState({ refresh: true });
      if (!isCleanShellActive()) {
        await renderWorkbenchPanel({ forceRefresh: true });
      }
    },
    onRefreshRepo: async () => {
      await silentRefreshRepoAndState({ refresh: true });
      if (!isCleanShellActive()) {
        await renderWorkbenchPanel({ forceRefresh: true });
      }
    },
  });
}

function openExecDrawer({ actionId = 'artifact_validate', idePrompt = '', sliceCode = null, colId = null } = {}) {
  state.execDrawerOpen = true;
  if (actionId && actionId !== state.execActionId && state.execStatus !== 'running') {
    state.execDeterministic = null;
    state.execIndependentReview = null;
    state.execLogs = [];
  }
  if (actionId) state.execActionId = actionId;
  state.execSliceCode = sliceCode || null;
  state.execColId = colId || null;
  state.execIdePrompt = idePrompt || '';
  state.execHitl = false;
  if (state.execStatus !== 'running') {
    state.execStatus = 'idle';
  }
  renderExecDrawer();
}

async function renderWorkbenchPanel({ forceRefresh = false } = {}) {
  const host = document.getElementById('st-panel-workbench');
  if (!host) return;
  const mySeq = ++workbenchLoadSeq;
  const repoParam = state.repoId ? `?repo=${encodeURIComponent(state.repoId)}${forceRefresh ? '&refresh=1' : ''}` : '';

  const composeProfile = async () => {
    try {
      const curRepo = state.repos.find(r => r.id === state.repoId);
      const specs = computeSelectedProfileSpecs();
      const composed = await apiJson('/api/studio/workbench/profiles/compose', {
        method: 'POST',
        body: JSON.stringify({
          specs,
          projectId: curRepo?.name || state.repoId || 'my-project',
          projectName: curRepo?.displayName || curRepo?.name || '我的研发项目',
        }),
      });
      state.wbProfileComposed = composed;
    } catch (err) {
      state.wbProfileComposed = { error: err?.message || '组合画像失败' };
    }
    paint();
  };

  const paint = () => {
    mountGuidedWorkbenchPanel(host, {
      doc: document,
      state,
      repoId: state.repoId,
      repoName: state.repos.find(r => r.id === state.repoId)?.displayName || state.repoId,
      snap: state.snap,
      writable: state.writable,
      apiJson,
      onStateChange: paint,
      onComposeProfile: composeProfile,
      onCopyText: copyTextToClipboard,
      onToast: showStudioToast,
      onOpenExecutionDrawer: spec => openExecDrawer(spec),
      onRefreshWorkbench: () => renderWorkbenchPanel({ forceRefresh: true }),
      onRefreshRepo: async () => {
        await selectRepo(state.repoId, { skipRender: true, refresh: true });
        await renderWorkbenchPanel({ forceRefresh: true });
      },
    });
  };

  paint();

  if (forceRefresh || state.wbLoadedRepoId !== state.repoId || !state.wbProfilesData || !state.wbRemediation || !state.wbSlicesBoard) {
    try {
      const [profilesRes, remRes, slicesRes] = await Promise.all([
        apiJson(`/api/studio/workbench/profiles${repoParam}`),
        apiJson(`/api/studio/workbench/remediation${repoParam}`),
        apiJson(`/api/studio/workbench/slices-board${repoParam}`),
      ]);
      if (mySeq !== workbenchLoadSeq) return;
      state.wbProfilesData = profilesRes;
      state.wbRemediation = remRes;
      state.wbSlicesBoard = slicesRes;
      state.wbLoadedRepoId = state.repoId;
      if (!state.wbProfileComposed) {
        await composeProfile();
        return;
      }
      paint();
    } catch (err) {
      if (mySeq !== workbenchLoadSeq) return;
      showStudioToast(`加载引导向导数据失败：${err?.message || ''}`, { tone: 'warn' });
    }
  }
}

function renderActiveTab() {
  const mc = typeof document !== 'undefined' ? document.getElementById('st-main-canvas') : null;
  preserveScrollAndFocus(mc, () => {
    if (state.tab === 'workbench') renderWorkbenchPanel({ forceRefresh: false });
    else if (state.tab === 'lifecycle') renderLifecyclePanel({ forceRefresh: false });
    else if (state.tab === 'guide') renderGuidePanel();
    else if (state.tab === 'graph') renderGraphPanel();
    else if (state.tab === 'review') renderReviewPanel();
    else if (state.tab === 'runtime') renderRuntimePanel({ forceRefresh: !state.runtime || state.runtimeRepoId !== state.repoId });
  });
}

let selectRepoSeq = 0;
let selectRepoAbort = null;

async function selectRepo(repoId, { skipRender = false, refresh = false } = {}) {
  if (!repoId) return;
  const mySeq = ++selectRepoSeq;
  if (selectRepoAbort) selectRepoAbort.abort();
  selectRepoAbort = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const signal = selectRepoAbort?.signal;
  const prevRepoId = state.repoId;
  state.repoId = repoId;
  if (prevRepoId !== repoId) state.lifecycleData = null;
  if (state.rtReturnRepo?.id === repoId) state.rtReturnRepo = null;
  state.snap = null;
  state.alignment = null;
  state.selectedUid = null;
  state.graphMode = 'dag';
  state.archifyIdx = 0;
  state.archifySelectedNode = null;
  state.selectedAnchor = null;
  state.rtSelectedTargetId = '__all__';
  state.wbProfilesData = null;
  state.wbRemediation = null;
  state.wbSlicesBoard = null;
  state.wbSelectedSliceCell = null;
  state.wbLoadedRepoId = null;
  if (state.execStatus !== 'running') {
    state.execStatus = 'idle';
    state.execLogs = [];
    state.execDeterministic = null;
    state.execIndependentReview = null;
  }
  state.execIdePrompt = '';
  state.execHitl = false;
  syncRepoLifecycleOwnership(repoId);
  updateTopbarSummary();
  renderTopContextBars();
  if (!skipRender) renderActiveTab();
  const u = new URL(location.href);
  u.searchParams.set('repo', repoId);
  if (state.tab && !isCleanShellActive()) u.searchParams.set('tab', state.tab);
  history.replaceState(null, '', u);
  const qSuffix = `${refresh ? '&refresh=1' : ''}&module=${encodeURIComponent(state.cleanTab || 'dialogue')}`;
  let data;
  let alignData;
  try {
    [data, alignData] = await Promise.all([
      apiJson(`/api/studio/repo?repo=${encodeURIComponent(repoId)}${qSuffix}`, signal ? { signal } : {}),
      apiJson(`/api/studio/alignment?repo=${encodeURIComponent(repoId)}${refresh ? '&refresh=1' : ''}`, signal ? { signal } : {}).catch(() => null),
    ]);
  } catch (err) {
    if (err?.name === 'AbortError' || mySeq !== selectRepoSeq) return;
    throw err;
  }
  if (mySeq !== selectRepoSeq) return;
  if (data?.repo && Array.isArray(state.repos)) {
    const rIdx = state.repos.findIndex(r => r.id === data.repo.id);
    if (rIdx >= 0) state.repos[rIdx] = { ...state.repos[rIdx], ...data.repo };
  }
  syncRepoLifecycleOwnership(
    repoId,
    typeof data?.ownsLifecycleMatrix === 'boolean' ? data.ownsLifecycleMatrix : data?.repo?.ownsLifecycleMatrix,
  );
  state.snap = data.snapshot;
  if (data.lifecycleProgress) {
    state.lifecycleProgress = data.lifecycleProgress;
    if (state.snap) state.snap.lifecycleProgress = data.lifecycleProgress;
  }
  if (Array.isArray(data.evalVaultCases)) {
    state.evalVaultCases = data.evalVaultCases;
    state.evalVaultHumanOracleDigest = data.evalVaultHumanOracleDigest || null;
    syncPinnedSamplesFromEvalVault(data.evalVaultCases, {
      digest: data.evalVaultHumanOracleDigest,
      repoId,
    });
  }
  state.alignment = alignData;
  state.repoCountsCache?.set(repoId, {
    reviewableCount: state.snap.reviewItems?.length ?? 0,
    nodeCount: state.snap.nodes?.length ?? 0,
  });
  const def = pickDefaultArtifactNode(state.snap.nodes || []) || (state.snap.reviewItems || [])[0] || null;
  state.selectedUid = def ? def.uid : null;
  if (!skipRender) {
    state.reviewMode = (state.alignment?.portfolio?.present || state.alignment?.upstreamBindings?.present) ? 'alignment' : 'reader';
  }
  updateTopbarSummary();
  renderTopContextBars();
  if (!skipRender) renderActiveTab();
}

export function resolveInitialUiMode({ search = '', envState = null, defaultTab = null } = {}) {
  const qs = new URLSearchParams(String(search || '').startsWith('?') ? search : `?${search || ''}`);
  const urlMode = String(qs.get('mode') || '').trim().toLowerCase();
  if (urlMode === 'focus') return 'focus';
  if (urlMode === 'architect') return 'architect';
  const rawTab = qs.get('tab') || defaultTab || '';
  const cleanTab = rawTab ? normalizeUiTab(rawTab) : null;
  if (['graph', 'review', 'lifecycle', 'runtime', 'guide', 'overview'].includes(cleanTab)) return 'architect';
  if (envState?.effectiveUiMode === 'focus') return 'focus';
  return 'architect';
}

async function ensureSilentCsrfToken(forceRefresh = false) {
  return runWithCsrfMutex(async () => {
    if (!forceRefresh && state.csrfToken) return state.csrfToken;
    return fetchFreshCsrfTokenLocked();
  });
}

async function fetchV1WithCsrf(url, options = {}) {
  const method = String(options?.method || 'GET').toUpperCase();
  const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
  if (isMutation) {
    return lockedMutationFetch(url, options);
  }
  return fetch(url, options);
}

async function apiJsonWithSilentCsrf(url, bodyObj) {
  return apiJson(url, {
    method: 'POST',
    body: JSON.stringify(bodyObj || {}),
  });
}

function closeEnvPopover() {
  state.envPopoverOpen = false;
  document.body?.classList?.toggle?.('is-env-popover-open', false);
  const pop = document.getElementById('st-env-popover');
  const btn = document.getElementById('studioEnvPillBtn');
  const collapsedBtn = document.getElementById('sidebarCollapsedEnvBtn');
  if (pop) pop.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
  if (collapsedBtn) collapsedBtn.setAttribute('aria-expanded', 'false');
}

async function handleEnvPatch(patch) {
  try {
    const res = await apiJsonWithSilentCsrf('/api/studio/env', { patch });
    state.env = res;
    state.envState = res;
    state._envMutationSeq = (Number(state._envMutationSeq) || 0) + 1;
    state.appStatus = res.appInstallStatus || state.appStatus;
    state.writable = res.writable !== false;
    renderTopContextBars();
    if (patch?.uiMode === 'focus' || patch?.uiMode === 'architect') {
      applyUiMode(patch.uiMode);
    }
    const repoSuffix = state.repoId ? `&repo=${encodeURIComponent(state.repoId)}` : '';
    const fresh = await apiJson(`/api/studio/state?refresh=1${repoSuffix}`);
    state.decisions = fresh.decisions || {};
    state.annotations = fresh.annotations || [];
    state.lifecycleSummary = fresh.lifecycle || state.lifecycleSummary;
    if (typeof fresh.ownsLifecycleMatrix === 'boolean') {
      syncRepoLifecycleOwnership(state.repoId, fresh.ownsLifecycleMatrix);
    }
    if (fresh.lifecycleProgress) state.lifecycleProgress = fresh.lifecycleProgress;
    state.lifecycleData = null;
    syncLifecycleTabVisibility();
    await applyEcosystemUpdate(fresh.ecosystem);
    renderEnvPopover();
    if (state.uiMode === 'focus') renderFocusView();
    if (isCleanShellActive()) renderCleanRightProgressRail();
    showStudioToast('已热更新运行环境配置', { tone: 'emerald' });
  } catch (err) {
    showStudioToast(err?.message || '更新环境配置失败', { tone: 'warn' });
  }
}

async function handleCreateBlankSkill(title) {
  try {
    closeEnvPopover();
    const res = await apiJsonWithSilentCsrf('/api/studio/env', {
      patch: { createProjectTitle: title },
    });
    state.env = res;
    state.envState = res;
    state.appStatus = res.appInstallStatus || state.appStatus;
    state.writable = res.writable !== false;
    state.focusSkillTitle = title;
    state.focusDistilled = null;
    state.focusStep = 'chat';
    const fresh = await apiJson('/api/studio/state?refresh=1').catch(() => null);
    if (fresh) {
      await applyEcosystemUpdate(fresh.ecosystem);
    }
    applyUiMode('focus');
    showStudioToast(`已创建空白技能项目「${res.activeProjectName || title}」`, { tone: 'emerald' });
  } catch (err) {
    showStudioToast(err?.message || '新建空白技能失败', { tone: 'warn' });
  }
}

function renderEnvPopover() {
  const pop = document.getElementById('st-env-popover');
  if (!pop) return;
  pop.hidden = !state.envPopoverOpen;
  if (!state.envPopoverOpen) return;
    const cur = state.repos.find(r => r.id === state.repoId) || null;
    const activeName = cur ? (cur.displayName || cur.name) : null;
    const envData = state.env || state.envState || null;
    const effectiveEnv = envData && activeName
      ? { ...envData, activeProjectName: activeName }
      : envData;
    mountEnvironmentPopover(pop, {
      doc: document,
      envState: effectiveEnv,
      appStatus: state.appStatus,
      writable: state.writable,
      securityTier: state.navState?.securityTier || 'public',
      onSwitchSecurityTier: async tier => {
        await setSecurityTier(tier);
        renderEnvPopover();
        if (isCleanShellActive()) renderCleanShell();
      },
      onClose: closeEnvPopover,
      onSwitchEnv: handleEnvPatch,
      onCreateBlankSkill: handleCreateBlankSkill,
      onCopyText: copyTextToClipboard,
      isReadOnlyConsumer: isCleanReadOnlyConsumer(),
      onReplayOnboarding: () => { void startReplayOnboarding(); },
      onOpenSetupInstaller: () => {
        closeEnvPopover();
        const dlg = ensureCleanShellState(state).dialogue;
        dlg.readinessUserCollapsed = false;
        dlg.readinessExpanded = true;
        if (state.cleanTab === 'dialogue') {
          renderCleanShell();
        } else {
          switchCleanTab('dialogue');
        }
      },
    });
}

let envPopoverFetchSeq = 0;

async function toggleEnvPopover() {
  state.envPopoverOpen = !state.envPopoverOpen;
  document.body?.classList?.toggle?.('is-env-popover-open', Boolean(state.envPopoverOpen));
  renderEnvPill();
  renderEnvPopover();
  if (state.envPopoverOpen) {
    const myPopSeq = ++envPopoverFetchSeq;
    const mutSeqAtStart = Number(state._envMutationSeq) || 0;
    try {
      const envPromise = apiJson('/api/studio/env', { cache: 'no-store' })
        .then(envRes => {
          if (envRes && myPopSeq === envPopoverFetchSeq && (Number(state._envMutationSeq) || 0) === mutSeqAtStart) {
            state.env = envRes;
            state.envState = envRes;
            if (state.envPopoverOpen) {
              renderEnvPill();
              renderEnvPopover();
            }
          }
          return envRes;
        })
        .catch(() => null);
      const appPromise = apiJson('/api/studio/app-status', { cache: 'no-store' })
        .then(appRes => {
          if (appRes && myPopSeq === envPopoverFetchSeq) {
            state.appStatus = appRes;
            if (state.envPopoverOpen) renderEnvPopover();
          }
          return appRes;
        })
        .catch(() => null);
      const csrfPromise = !state.csrfToken
        ? ensureSilentCsrfToken(true).catch(() => null)
        : Promise.resolve(null);
      await Promise.all([envPromise, appPromise, csrfPromise]);
    } catch {}
  }
}

function normalizeMilestoneStatus(raw) {
  if (raw === 'running') return 'active';
  if (raw === 'completed') return 'passed';
  if (raw === 'reworking') return 'reworking';
  if (raw === 'failed') return 'failed';
  return raw || 'pending';
}

function applyTheaterMilestoneEvent(d) {
  if (!d || typeof d !== 'object') return;
  if (Array.isArray(d.milestones)) {
    const tileKeys = ['draft', 'deterministic', 'review', 'ready'];
    const nextTheater = { ...state.focusTheater };
    tileKeys.forEach((key, idx) => {
      const m = d.milestones[idx];
      if (!m) return;
      nextTheater[key] = {
        status: normalizeMilestoneStatus(m.status),
        note: m.humanMessage || m.title || '',
        reworking: m.status === 'reworking',
      };
    });
    state.focusTheater = nextTheater;
  } else if (d.tiles && typeof d.tiles === 'object') {
    state.focusTheater = { ...state.focusTheater, ...d.tiles };
  } else if (d.tileId) {
    state.focusTheater = {
      ...state.focusTheater,
      [d.tileId]: {
        status: normalizeMilestoneStatus(d.status),
        note: d.humanMessage || d.note || d.message || '',
        reworking: Boolean(d.reworking) || d.status === 'reworking',
      },
    };
  }
  if (d.humanMessage || d.message || d.broadcast) {
    state.focusLiveBroadcast = d.humanMessage || d.message || d.broadcast;
  }
}

function ensureUiStateSaver() {
  if (!state._uiStateSaver) {
    state._uiStateSaver = createDebouncedUiStateSaver(payload => {
      if (!state.writable || isCleanReadOnlyConsumer()) return null;
      return callV1ApiWithFallback(
        fetchV1WithCsrf,
        '/api/studio/ui-state',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({ ...payload, csrfToken: state.csrfToken || null }),
        },
        () => ({ ok: true, localOnly: true }),
      ).then(res => {
        if (res && !res.fromFallback && res.data?.ok !== false) {
          state._tabSync?.broadcast({
            type: 'ui-state-saved',
            repoId: state.repoId || null,
            activeScreen: payload?.activeScreen || null,
          });
        }
        return res;
      }).catch(() => null);
    }, 400);
  }
  return state._uiStateSaver;
}

function scheduleUiStateSave() {
  if (!state.navState || isCleanReadOnlyConsumer()) return;
  ensureUiStateSaver().scheduleSave(state.navState);
}

async function flushUiStateSave() {
  if (!state.navState) return;
  await ensureUiStateSaver().flushSave(state.navState);
}

function getActiveWizardSlice() {
  const nav = state.navState;
  if (!nav?.wizardBySlice) return null;
  return nav.wizardBySlice[nav.activeWizardSliceId] || Object.values(nav.wizardBySlice)[0] || null;
}

function closeModuleDropdown() {
  state.moduleDropdownOpen = false;
  const menu = document.getElementById('moduleDropdownMenu');
  if (menu) menu.hidden = true;
}

function closeSecurityPopover() {
  state.securityPopoverOpen = false;
  const pop = document.getElementById('modelSecurityPopover');
  const btn = document.getElementById('modelSecurityBadge');
  if (pop) pop.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

async function selectModuleFromTopbar(sliceId) {
  if (!state.navState) return;
  editSliceInWizard(state.navState, sliceId);
  if (!['itsm', 'itsm_revision', 'travel', 'code_review', 'scratch_quote', 'scratch_blank'].includes(state.navState.activeScenario)) {
    state.navState.activeScreen = 'project';
    state.navState.activeScenario = 'classic_wizard';
  } else {
    state.navState.activeScreen = 'project';
  }
  closeModuleDropdown();
  state.uiMode = 'focus';
  renderTriView();
  await flushUiStateSave();
}

async function setSecurityTier(tier) {
  if (!state.navState || !state.writable || isCleanReadOnlyConsumer()) return;
  state.navState.securityTier = tier;
  closeSecurityPopover();
  renderTriShellTopbar();
  renderEnvPill();
  if (state.navState.triView === 'wizard') renderFocusView();
  await flushUiStateSave();
}

function renderModuleSwitcher() {
  const host = document.getElementById('st-module-switcher');
  if (!host || !state.navState) return;
  host.replaceChildren();

  if (isCleanShellActive() || state.navState.activeScenario === 'real_project') {
    const snapSlices = Array.isArray(state.snap?.slices) ? state.snap.slices : [];
    const curRepo = state.repos.find(r => r.id === state.repoId) || null;
    const hasRealMultiSlices = snapSlices.length > 1
      || (curRepo?.repoRole === 'portfolio' && Array.isArray(state.alignment?.portfolio?.items) && state.alignment.portfolio.items.length > 1);
    if (!hasRealMultiSlices) {
      host.hidden = true;
      return;
    }
  }
  host.hidden = false;

  const visible = Object.values(state.navState.wizardBySlice || {}).sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0));
  const layout = getModuleSwitcherLayout(visible.length);
  host.dataset.layout = layout;

  if (visible.length <= 1) {
    if (isCleanShellActive()) {
      host.hidden = true;
      return;
    }
    const cur = visible[0];
    host.append(el('span', cur?.displayName || '主规则模块', 'st-badge st-badge-zinc'));
    return;
  }

  if (layout === 'flat') {
    for (const s of visible) {
      const isActive = s.sliceId === state.navState.activeWizardSliceId;
      const dotTone = s.runStatus === 'paused' ? 'indigo' : (s.needsReverify ? 'amber' : (s.draftDirty ? 'zinc' : null));
      const btn = el('button', null, `st-module-tab${isActive ? ' is-active' : ''}`);
      btn.type = 'button';
      btn.dataset.sliceId = s.sliceId;
      btn.setAttribute('data-testid', `module-tab-${s.sliceId}`);
      if (dotTone) btn.append(createStatusDotNode(document, dotTone));
      btn.append(el('span', s.displayName));
      btn.addEventListener('click', () => { void selectModuleFromTopbar(s.sliceId); });
      host.append(btn);
    }
    return;
  }

  // >= 5 modules: compact dropdown selector with status summary badge + dependency hints
  const current = getActiveWizardSlice() || visible[0];
  const pausedCount = visible.filter(s => s.runStatus === 'paused').length;
  const reverifyCount = visible.filter(s => s.needsReverify).length;
  const parts = [];
  if (pausedCount > 0) parts.push(`${pausedCount} 暂停`);
  if (reverifyCount > 0) parts.push(`${reverifyCount} 待复测`);
  const summaryText = parts.length > 0 ? parts.join(' | ') : '全部稳定';

  const trig = el('button', `${current?.displayName || '模块'} (${visible.length} 模块) ▾`, 'st-btn st-btn-xs');
  trig.type = 'button';
  trig.setAttribute('data-testid', 'module-selector-dropdown');
  trig.addEventListener('click', ev => {
    ev.stopPropagation();
    state.moduleDropdownOpen = !state.moduleDropdownOpen;
    renderModuleSwitcher();
  });

  const sumBadge = el('span', summaryText, `st-badge ${reverifyCount > 0 ? 'st-badge-amber' : 'st-badge-zinc'}`);
  sumBadge.setAttribute('data-testid', 'module-selector-status-badge');

  const menu = el('div', null, 'st-module-dropdown-menu');
  menu.id = 'moduleDropdownMenu';
  menu.hidden = !state.moduleDropdownOpen;
  for (const s of visible) {
    const upNames = (s.dependsOnSliceIds || [])
      .map(id => state.navState.wizardBySlice[id]?.orderIndex)
      .filter(Boolean);
    const downNames = visible
      .filter(other => (other.dependsOnSliceIds || []).includes(s.sliceId))
      .map(other => other.orderIndex);
    const depHint = `${upNames.length ? `← 依赖 ${upNames.join(',')}` : '源头模块'}${downNames.length ? ` | → 被 ${downNames.join(',')} 引用` : ''}`;

    const opt = el('button', null, `st-module-option-row${s.sliceId === current?.sliceId ? ' is-active' : ''}`);
    opt.type = 'button';
    opt.setAttribute('data-testid', `module-option-${s.sliceId}`);
    const topLine = el('div', null, 'st-focus-title-row');
    topLine.append(el('strong', s.displayName), el('span', getArtifactKindLabel(s.artifactKind), 'st-badge st-badge-zinc'));
    if (s.needsReverify) topLine.append(createStatusBadgeNode(document, '待复测', 'amber', { withDot: true }));
    if (s.runStatus === 'paused') topLine.append(createStatusBadgeNode(document, '已暂停', 'indigo', { withDot: true }));
    opt.append(topLine, el('span', depHint, 'st-muted-xs'));
    opt.addEventListener('click', () => { void selectModuleFromTopbar(s.sliceId); });
    menu.append(opt);
  }
  host.append(trig, sumBadge, menu);
}

function renderSecurityPopoverContent() {
  const pop = document.getElementById('modelSecurityPopover');
  if (!pop || !state.navState) return;
  pop.hidden = !state.securityPopoverOpen;
  if (!state.securityPopoverOpen) return;
  pop.replaceChildren();
  const popHead = el('div', null, 'st-repo-opt-head');
  popHead.append(el('strong', '切换模型安全去向'), (() => {
    const closeBtn = el('button', '关闭', 'st-btn st-btn-xs');
    closeBtn.type = 'button';
    closeBtn.title = '关闭安全去向弹窗 (Esc)';
    closeBtn.setAttribute('aria-label', '关闭模型安全去向弹窗');
    closeBtn.addEventListener('click', ev => {
      ev.stopPropagation();
      closeSecurityPopover();
    });
    return closeBtn;
  })());
  pop.append(popHead);
  for (const [tier, label] of [
    ['intranet', '公司内网私密模型（数据不出内网）'],
    ['public', '外部公网模型（敏感列自动改用仿真替身）'],
    ['unconfigured', '模拟未连接模型（显示 30 秒接入引导）'],
  ]) {
    const btn = el('button', label, `st-btn st-btn-xs${state.navState.securityTier === tier ? ' st-btn-primary' : ''}`);
    btn.type = 'button';
    btn.addEventListener('click', () => { void setSecurityTier(tier); });
    pop.append(btn);
  }
}

function renderTriShellTopbar() {
  const nav = state.navState;
  if (!nav) return;

  const visibleSlices = Object.values(nav.wizardBySlice || {});
  const reverifySlices = visibleSlices.filter(s => s.needsReverify);
  const isLocked = nav.consumerLockMode === 'locked_consumer';

  for (const [id, viewName] of [
    ['st-nav-run-btn', 'run'],
    ['st-nav-wizard-btn', 'wizard'],
    ['st-nav-overview-btn', 'overview'],
  ]) {
    const btn = document.getElementById(id);
    if (!btn) continue;
    const active = nav.triView === viewName;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  }

  const progBadge = document.getElementById('navRunProgressBadge');
  if (progBadge) {
    const bp = nav.dailyRunCursor?.batchProgress;
    if (bp?.status === 'running') {
      progBadge.hidden = false;
      progBadge.textContent = `(${bp.completed}/${bp.total})`;
    } else {
      progBadge.hidden = true;
    }
  }

  const lockTag = document.getElementById('navWizardLockedTag');
  if (lockTag) lockTag.hidden = !isLocked;

  const ovBadge = document.getElementById('navOverviewReverifyBadge');
  if (ovBadge) {
    ovBadge.hidden = reverifySlices.length === 0;
    if (reverifySlices.length > 0) ovBadge.textContent = `${reverifySlices.length} 待复测`;
  }

  const secBadge = document.getElementById('modelSecurityBadge');
  if (secBadge) {
    secBadge.dataset.securityTier = nav.securityTier || 'public';
    secBadge.textContent = nav.securityTier === 'intranet'
      ? '内网私密模型 ▾'
      : (nav.securityTier === 'unconfigured'
        ? '尚未连模型 ▾'
        : '公网脱敏模型 ▾');
    secBadge.setAttribute('aria-expanded', String(Boolean(state.securityPopoverOpen)));
  }
  renderSecurityPopoverContent();

  const onboardingCard = document.getElementById('modelOnboardingCard');
  if (onboardingCard) onboardingCard.hidden = nav.securityTier !== 'unconfigured';

  const sbBanner = document.getElementById('sandboxDegradedBanner');
  if (sbBanner) sbBanner.hidden = nav.sandboxStatus?.tier !== 'degraded_process_boundary';

  const cascadeBanner = document.getElementById('cascadeReverifyBanner');
  if (cascadeBanner) {
    cascadeBanner.hidden = reverifySlices.length === 0;
    const txt = document.getElementById('cascadeReverifyText');
    if (txt && reverifySlices.length > 0) {
      txt.textContent = `上游口径已改动，共 ${reverifySlices.length} 个关联模块需要重新核对（${reverifySlices.map(s => s.displayName).join('、')}）。`;
    }
  }

  const modeBtn = document.getElementById('studioModeToggleBtn');
  if (modeBtn) {
    if (!isDemoMode && !nav.isEmbed && !isCleanReadOnlyConsumer()) {
      modeBtn.textContent = isCleanShellActive() ? '开发者视图 ⌘E' : '返回工作台 ⌘E';
      modeBtn.title = isCleanShellActive()
        ? '切到底层开发者诊断视图（快捷键 ⌘E）'
        : '返回干净标准工作台（快捷键 ⌘E）';
    } else {
      modeBtn.textContent = nav.developerDetailsExpanded ? '收起详情 ⌘E' : '详情 ⌘E';
    }
  }

  const devToggle = document.getElementById('overviewDevDetailsToggle');
  const devPanel = document.getElementById('overviewDevDetailsPanel');
  if (devToggle) {
    devToggle.setAttribute('aria-expanded', String(Boolean(nav.developerDetailsExpanded)));
    devToggle.textContent = nav.developerDetailsExpanded ? '收起开发者详情 ▴' : '展开开发者详情 ▾';
  }
  if (devPanel) devPanel.hidden = !nav.developerDetailsExpanded;

  renderModuleSwitcher();
  renderTopContextBars();
}

function syncTriPanelVisibility() {
  const triView = state.navState?.triView || 'wizard';
  document.querySelectorAll('[data-tri-panel]').forEach(p => {
    p.hidden = p.dataset.triPanel !== triView;
  });
}

function mountOverviewContentOnly() {
  const mainHost = document.getElementById('overviewMainHost');
  if (!mainHost || !state.navState) return;
  const curRepo = state.repos.find(r => r.id === state.repoId) || null;
  mountOverviewPanel(mainHost, {
    doc: document,
    state,
    navState: state.navState,
    repo: curRepo,
    snap: state.snap,
    alignment: state.alignment,
    realOrchestration: state.realOrchestration,
    loading: state.realRepoLoading,
    skipDevDetailsCard: true,
    showCascadeBannerInOverview: false,
    fetchFn: fetchV1WithCsrf,
    csrfToken: state.csrfToken,
    onFlushSave: flushUiStateSave,
    onToast: showStudioToast,
    onEditSliceInWizard: sliceId => { void selectModuleFromTopbar(sliceId); },
    onRefreshRealRepo: () => {
      if (state.repoId) {
        void openRealProjectInStudio(state.repoId, { subTab: ensureV8State().realProjectTab, refresh: true });
      }
    },
    onOpenLocalDir: () => openAddRepoModal({ allowUnconfigured: true }),
    onSelectRealProjectTab: nextTab => {
      const v8 = ensureV8State();
      v8.realProjectTab = nextTab;
      if (!state._overviewExtra) state._overviewExtra = {};
      state._overviewExtra.realProjectTab = nextTab;
      v8._realDevDetailsSyncedTab = null;
      syncDevDetailsForScenario();
      renderTriView();
    },
    onSwitchGraphMode: nextMode => {
      state.graphMode = nextMode === 'archify' ? 'archify' : 'dag';
      state.tab = 'graph';
      if (state.navState) state.navState.developerDetailsExpanded = true;
      renderTriView();
    },
    onOpenArtifactDoc: docSpec => {
      void openQuickDocModal(docSpec);
    },
    onOpenLocksReview: mode => {
      state.reviewMode = mode === 'alignment' ? 'alignment' : 'reader';
      state.tab = 'review';
      if (state.navState) state.navState.developerDetailsExpanded = true;
      renderTriView();
    },
    onBindRealSession: async ({ sessionId, taskId, action }) => {
      await callV1ApiWithFallback(
        fetchV1WithCsrf,
        '/api/studio/tasks/bind-session',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            repoId: state.repoId,
            sessionId,
            taskId: taskId || null,
            action,
            csrfToken: state.csrfToken || null,
          }),
        },
        () => ({ ok: true }),
      );
      if (state.repoId) {
        await fetchRealOrchestration(state.repoId, { force: true });
      }
      showStudioToast(
        action === 'archive' ? '已归档隐藏该探索会话' : (action === 'undo' ? '已撤回任务归属绑定' : `已将探索会话归属至 ${taskId}`),
        { tone: 'emerald' },
      );
      renderTriView();
    },
    onEnterWorkbenchFromUnconfigured: (repoObj, snapObj) => {
      const v8 = ensureV8State();
      const ov = snapObj?.unconfiguredOverview || {};
      const allFiles = [
        ...(ov.scripts || []),
        ...(ov.spreadsheets || []),
        ...(ov.htmlReports || []),
        ...(ov.docs || []),
      ];
      v8.launcherAttachedFiles = allFiles.slice(0, 4).map((f, idx) => ({
        id: `real-dir-${idx}`,
        name: typeof f === 'string' ? f : (f.name || f.relPath || f.path || `文件-${idx + 1}`),
      }));
      if (v8.launcherAttachedFiles.length === 0 && repoObj) {
        v8.launcherAttachedFiles = [{ id: 'real-dir-root', name: repoObj.displayName || repoObj.name }];
      }
      v8.acpTurnsByScenario.scratch_blank = [
        {
          id: `real-intro-${Date.now()}`,
          role: 'assistant',
          thought: '已只读扫描本地业务目录中的脚本、数据表、看板与说明文档，准备协助试做分析。',
          thoughtSeconds: '0.6',
          tools: [],
          text: `已加载本地目录 **${repoObj?.displayName || repoObj?.name || '业务目录'}**（只读扫描：脚本 ${(ov.scripts || []).length} 份 | 数据表 ${(ov.spreadsheets || []).length} 份 | 看板 ${(ov.htmlReports || []).length} 份 | 文档 ${(ov.docs || []).length} 份）。\n\n您可以在下方直接描述想要整理的规则或分析目标，原始目录文件保持一字未改。`,
          diffs: [],
        },
      ];
      state.navState.activeScenario = 'scratch_blank';
      state.navState.activeScreen = 'project';
      state.navState.densityMode = 'workbench';
      syncDevDetailsForScenario();
      switchTriViewAndRender('wizard');
    },
    onStateChange: () => {
      renderTriShellTopbar();
      mountOverviewContentOnly();
      scheduleUiStateSave();
    },
  });
}

function renderDailyRunView({ forceShowActive = false } = {}) {
  const host = document.getElementById('dailyRunPanel');
  if (!host || !state.navState) return;
  const v8 = ensureV8State();
  const nav = state.navState;
  const curRelPtr = state.currentRelease?.pointer || state.currentRelease?.currentRelease || state.currentRelease || null;
  const hasReleasePtr = Boolean(
    forceShowActive
    || curRelPtr?.releaseId
    || curRelPtr?.verifiedReleaseId
    || Object.values(curRelPtr?.slices || {}).some(s => Boolean(s?.verifiedReleaseId)),
  );
  const curRepoObj = state.repos.find(r => r.id === state.repoId) || null;
  mountDailyRunPanel(host, {
    doc: document,
    state,
    navState: nav,
    cleanShellMode: isCleanShellActive(),
    projectTitle: curRepoObj?.displayName || curRepoObj?.name || state.repoId || '当前项目',
    forceShowActive: Boolean(hasReleasePtr || nav.entryRole === 'colleague' || nav.previewRole === 'colleague' || v8.dailyToolExplicitLaunch),
    fetchFn: fetchV1WithCsrf,
    csrfToken: state.csrfToken,
    onCopyText: copyTextToClipboard,
    onFlushSave: flushUiStateSave,
    onToast: showStudioToast,
    onSwitchTriView: next => switchTriViewAndRender(next),
    onStateChange: () => {
      renderTriShellTopbar();
      renderDailyRunView();
      scheduleUiStateSave();
    },
  });
}

function renderTriView() {
  if (!state.navState) return;
  const nav = state.navState;
  const v8 = ensureV8State();
  const cleanMode = isCleanShellActive();
  const isEmbed = Boolean(nav.isEmbed);
  const roConsumer = isCleanReadOnlyConsumer();
  document.documentElement.dataset.demo = isDemoMode ? '1' : '0';
  document.documentElement.dataset.shellMode = cleanMode ? 'clean' : 'legacy';
  document.documentElement.dataset.embed = isEmbed ? '1' : '0';
  document.documentElement.dataset.screen = nav.activeScreen || 'launcher';
  document.body.dataset.uiMode = cleanMode ? 'architect' : (nav.triView === 'wizard' ? 'focus' : 'architect');

  const importBtn = document.getElementById('sidebarImportDirBtn');
  if (importBtn) {
    const showImport = cleanMode && !roConsumer;
    importBtn.hidden = !showImport;
    importBtn.classList.toggle('hidden', !showImport);
    if (showImport) importBtn.setAttribute('data-testid', 'sidebar-open-local-dir-btn');
    else importBtn.setAttribute('data-testid', 'sidebar-import-dir-hidden');
  }

  const tabBar = document.getElementById('studioModuleTabBar');
  if (tabBar) tabBar.hidden = !cleanMode || isEmbed || roConsumer;

  const remoteHost = document.getElementById('sidebarRemoteHost');
  const dailyEl = document.getElementById('dailyRunPanel');
  const wizEl = document.getElementById('st-panel-focus');
  const ovEl = document.getElementById('overviewPanel');
  const splitEl = document.getElementById('cleanWorkspaceSplit');
  const cleanHost = document.getElementById('cleanShellHost');
  const rightRail = document.getElementById('cleanRightProgressRail');

  if (isEmbed) {
    parkManagedPanelsHome();
    renderTriShellTopbar();
    renderV8Sidebar();
    renderProjectContextChrome();
    if (splitEl) splitEl.hidden = true;
    if (cleanHost) cleanHost.hidden = true;
    if (rightRail) rightRail.hidden = true;
    if (remoteHost) {
      remoteHost.classList.remove('hidden');
      remoteHost.hidden = false;
      renderSidebarRemoteStack(remoteHost);
    }
    if (dailyEl) dailyEl.hidden = true;
    if (wizEl) wizEl.hidden = true;
    if (ovEl) ovEl.hidden = true;
    return;
  }

  if (remoteHost) {
    remoteHost.classList.add('hidden');
    remoteHost.hidden = true;
  }

  if (cleanMode) {
    if (splitEl) splitEl.hidden = false;
    if (cleanHost) cleanHost.hidden = false;
    if (rightRail) rightRail.hidden = false;
    renderProjectContextChrome();
    renderCleanShell();
    renderUiPacksDrawer();
    return;
  }

  parkManagedPanelsHome();
  if (splitEl) splitEl.hidden = true;
  if (cleanHost) cleanHost.hidden = true;
  if (rightRail) rightRail.hidden = true;
  syncDevDetailsForScenario();
  renderTriShellTopbar();
  renderV8Sidebar();
  renderProjectContextChrome();

  syncTriPanelVisibility();
  const tri = nav.triView;
  if (tri === 'run') {
    renderDailyRunView();
  } else if (tri === 'wizard') {
    renderFocusView();
  } else {
    mountOverviewContentOnly();
    if (nav.developerDetailsExpanded) {
      document.querySelectorAll('.st-tab-btn').forEach(b => {
        const active = b.dataset.tab === state.tab;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', String(active));
      });
      document.querySelectorAll('.st-dev-panels-host [data-panel]').forEach(p => {
        p.hidden = p.dataset.panel !== state.tab;
      });
      renderActiveTab();
    }
  }
  renderUiPacksDrawer();
  void v8;
}

const V8_WIZARD_SCENARIOS = new Set(['itsm', 'itsm_revision', 'travel', 'code_review', 'scratch_quote', 'scratch_blank']);

function switchTriViewAndRender(nextView) {
  if (!state.navState) return;
  switchTriView(state.navState, nextView);
  if (nextView === 'run') state.navState.activeScreen = 'daily';
  else if (nextView === 'overview') state.navState.activeScreen = 'overview';
  else if (state.navState.activeScreen === 'daily' || state.navState.activeScreen === 'overview') {
    if (state.navState.activeScenario === 'launcher') {
      state.navState.activeScreen = 'launcher';
    } else if (V8_WIZARD_SCENARIOS.has(state.navState.activeScenario)) {
      state.navState.activeScreen = 'project';
    } else {
      state.navState.activeScreen = 'project';
      state.navState.activeScenario = 'classic_wizard';
    }
  }
  closeModuleDropdown();
  closeSecurityPopover();
  syncDevDetailsForScenario();
  renderTriView();
  scheduleUiStateSave();
}

async function toggleDeveloperDetails(forceExpand = null) {
  if (!state.navState) return;
  const next = typeof forceExpand === 'boolean' ? forceExpand : !state.navState.developerDetailsExpanded;
  state.navState.developerDetailsExpanded = next;
  if (next && state.navState.triView !== 'overview') {
    state.navState.triView = 'overview';
  }
  state.uiMode = next ? 'architect' : (state.navState.triView === 'wizard' ? 'focus' : 'architect');
  renderTriView();
  await flushUiStateSave();
}

async function handleSwitchSliceKind(nextKind) {
  if (!state.navState) return;
  const active = getActiveWizardSlice();
  if (!active) return;
  const res = switchSliceKindLossless(state.navState, active.sliceId, nextKind);
  if (!res.ok) {
    showStudioToast(res.error || '切换形态失败', { tone: 'warn' });
    return;
  }
  await flushUiStateSave();
  showStudioToast(`已无损切换为「${getArtifactKindLabel(nextKind)}」，原对话材料与锁定红线完整保留`, { tone: 'emerald' });
  renderTriView();
}

async function handleDiscardSliceDraft(sliceId) {
  if (!state.navState) return;
  const targetId = sliceId || state.navState.activeWizardSliceId;
  const res = discardSliceDraft(state.navState, targetId, state.baselineSlicesById);
  if (!res.ok) {
    showStudioToast(res.error || '放弃草稿失败', { tone: 'warn' });
    return;
  }
  await flushUiStateSave();
  showStudioToast(`已重置「${res.slice?.displayName || targetId}」的未启用草稿，其余模块完好无损`, { tone: 'emerald' });
  renderTriView();
}

async function handlePromoteSliceRelease(slice) {
  if (!state.navState || !slice) return;
  const nextVer = slice.verifiedReleaseId === 'v1.0' ? 'v1.1' : (slice.verifiedReleaseId || 'v1.0');
  const impacted = computeForwardImpactClosure(state.navState.wizardBySlice, [slice.sliceId]);
  await callV1ApiWithFallback(
    fetchV1WithCsrf,
    '/api/studio/releases/promote',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
      body: JSON.stringify({
        sliceId: slice.sliceId,
        releaseId: nextVer,
        csrfToken: state.csrfToken || null,
      }),
    },
    () => ({ ok: true, releaseId: nextVer }),
  );
  slice.verifiedReleaseId = nextVer;
  slice.contractVersion = (slice.contractVersion || 1) + 1;
  slice.draftDirty = false;
  for (const item of impacted) {
    const ds = state.navState.wizardBySlice[item.sliceId];
    if (ds) {
      ds.needsReverify = true;
      ds.reverifyReason = `上游「${slice.displayName}」已发布 ${nextVer}`;
    }
  }
  await flushUiStateSave();
  if (state.navState.dailyRunCursor?.batchProgress?.status === 'running') {
    showStudioToast(`已正式启用 ${nextVer}！日常运行中正在跑批的任务仍锁定旧版本直到完成`, { tone: 'emerald' });
  } else {
    showStudioToast(`已正式启用 ${nextVer}！随时可去「日常运行」干活`, { tone: 'emerald' });
  }
  renderTriView();
}

async function handleFocusChat({ message, sampleText }) {
  const activeSlice = getActiveWizardSlice();
  state.focusError = null;
  const userTurn = { id: `u-${Date.now()}`, role: 'user', content: message, text: message, createdAt: new Date().toISOString() };
  state.focusChatMessages = [...(state.focusChatMessages || []), userTurn];
  if (activeSlice) {
    activeSlice.chatMessages = [...(activeSlice.chatMessages || []), userTurn];
    activeSlice.chatInput = '';
    activeSlice.draftDirty = true;
  }
  state.focusChatInput = '';
  state.focusChatBusy = true;
  renderFocusView();
  try {
    const hostId = state.envState?.preferredHostId === 'auto'
      ? state.envState?.effectiveHostId
      : state.envState?.preferredHostId;
    const res = await apiJsonWithSilentCsrf('/api/studio/explore/chat', {
      sessionId: activeSlice?.sessionId || state.focusSessionId,
      message,
      sampleText,
      hostId,
    });
    const replyText = res.reply || res.assistantMessage || res.output || '已完成本轮试做。';
    const assistantTurn = { id: `a-${Date.now()}`, role: 'assistant', content: replyText, text: replyText, createdAt: new Date().toISOString() };
    state.focusChatMessages = [...state.focusChatMessages, assistantTurn];
    if (activeSlice) activeSlice.chatMessages = [...activeSlice.chatMessages, assistantTurn];
  } catch (err) {
    state.focusError = err?.message || '试做对话失败';
    state.focusChatMessages = (state.focusChatMessages || []).filter(t => t.id !== userTurn.id);
    if (activeSlice) {
      activeSlice.chatMessages = (activeSlice.chatMessages || []).filter(t => t.id !== userTurn.id);
    }
    if (!String(state.focusChatInput || '').trim()) {
      state.focusChatInput = message;
    }
    if (activeSlice && !String(activeSlice.chatInput || '').trim()) {
      activeSlice.chatInput = message;
    }
    showStudioToast(`试做对话失败（已保留你的输入草稿）：${state.focusError}`, { tone: 'error' });
  } finally {
    state.focusChatBusy = false;
    renderFocusView();
    scheduleUiStateSave();
  }
}

async function handleFocusDistill({ title }) {
  const activeSlice = getActiveWizardSlice();
  state.focusError = null;
  state.focusDistilling = true;
  renderFocusView();
  try {
    const hostId = state.envState?.preferredHostId === 'auto'
      ? state.envState?.effectiveHostId
      : state.envState?.preferredHostId;
    const res = await apiJsonWithSilentCsrf('/api/studio/explore/distill', {
      sessionId: activeSlice?.sessionId || state.focusSessionId,
      title,
      hostId,
    });
    state.focusDistilled = res;
    if (res.title) state.focusSkillTitle = res.title;
    state.focusStep = 'steps';
    if (activeSlice) {
      activeSlice.distilled = res;
      if (res.title) activeSlice.skillTitle = res.title;
      activeSlice.focusStep = 'steps';
      activeSlice.draftDirty = true;
    }
    const [envRes, fresh] = await Promise.all([
      apiJson('/api/studio/env').catch(() => null),
      apiJson('/api/studio/state?refresh=1').catch(() => null),
    ]);
    if (envRes) {
      state.env = envRes;
      state.envState = envRes;
    }
    if (fresh) await applyEcosystemUpdate(fresh.ecosystem);
    await flushUiStateSave();
    showStudioToast('已把做法提炼成草稿与步骤流', { tone: 'emerald' });
  } catch (err) {
    state.focusError = err?.message || '提炼草稿失败';
  } finally {
    state.focusDistilling = false;
    renderFocusView();
  }
}

async function handleFocusRunPipeline({ stageId, userDecision, sampleText }) {
  const activeSlice = getActiveWizardSlice();
  state.focusError = null;
  state.focusRunningStage = stageId;
  state.focusTechLogs = [];
  const initTheater = {
    draft: { status: 'active', note: '正在整理内容…' },
    deterministic: { status: 'pending', note: '等待格式核检' },
    review: { status: 'pending', note: '等待独立审阅复核', reworking: false },
    ready: { status: 'pending', note: '等待收齐凭证' },
  };
  state.focusTheater = initTheater;
  state.focusLiveBroadcast = '正在启动后台受管制作与双检流水线…';
  if (activeSlice) {
    activeSlice.runningStage = stageId;
    activeSlice.runStatus = 'running';
    activeSlice.theater = initTheater;
    activeSlice.liveBroadcast = state.focusLiveBroadcast;
  }
  renderFocusView();

  try {
    const hostId = state.envState?.preferredHostId === 'auto'
      ? state.envState?.effectiveHostId
      : state.envState?.preferredHostId;
    const started = await apiJsonWithSilentCsrf('/api/studio/pipeline/run', {
      stageId,
      sliceId: activeSlice?.sliceId || null,
      repo: state.repoId,
      hostId,
      userDecision,
      sampleText,
    });
    state.focusJobId = started.jobId;
    if (activeSlice) activeSlice.jobId = started.jobId;
    const streamUrl = started.streamUrl || `/api/studio/pipeline/stream?jobId=${encodeURIComponent(started.jobId)}`;
    if (typeof EventSource !== 'undefined') {
      if (state._focusSse) { try { state._focusSse.close(); } catch {} }
      const es = new EventSource(streamUrl);
      state._focusSse = es;

      es.addEventListener('milestone', ev => {
        try {
          const d = JSON.parse(ev.data || '{}');
          applyTheaterMilestoneEvent(d);
          if (activeSlice) {
            activeSlice.theater = state.focusTheater;
            activeSlice.liveBroadcast = state.focusLiveBroadcast;
          }
          renderFocusView();
        } catch {}
      });
      es.addEventListener('log', ev => {
        try {
          const d = JSON.parse(ev.data || '{}');
          const line = d.text || d.line || d.message || '';
          if (line) state.focusTechLogs.push(line);
          if (activeSlice && line) activeSlice.techLogs = [...(activeSlice.techLogs || []), line];
          if (state.focusTechLogExpanded) renderFocusView();
        } catch {}
      });
      es.addEventListener('decision_card', ev => {
        try {
          const d = JSON.parse(ev.data || '{}');
          state.focusDecisionCard = d.decisionCard || d;
          state.focusStep = 'decision';
          if (activeSlice) {
            activeSlice.decisionCard = state.focusDecisionCard;
            activeSlice.focusStep = 'decision';
          }
          renderFocusView();
        } catch {}
      });
      es.addEventListener('verification_card', ev => {
        try {
          const d = JSON.parse(ev.data || '{}');
          state.focusVerificationCard = d.verificationCard || d;
          state.focusStep = 'verify';
          if (activeSlice) {
            activeSlice.verificationCard = state.focusVerificationCard;
            activeSlice.focusStep = 'verify';
          }
          renderFocusView();
        } catch {}
      });
      es.addEventListener('done', async ev => {
        es.close();
        state._focusSse = null;
        state.focusRunningStage = null;
        if (activeSlice) {
          activeSlice.runningStage = null;
          activeSlice.runStatus = 'idle';
        }
        try {
          const d = JSON.parse(ev.data || '{}');
          if (d.tiles) applyTheaterMilestoneEvent({ tiles: d.tiles, message: d.summary || d.message });
          if (d.status === 'failed' || d.ok === false) {
            state.focusError = d.error || d.summary || '流水线检查未通过，请展开技术日志核对。';
          } else {
            if (d.decisionCard) {
              state.focusDecisionCard = d.decisionCard;
              state.focusStep = 'decision';
              if (activeSlice) {
                activeSlice.decisionCard = d.decisionCard;
                activeSlice.focusStep = 'decision';
              }
            } else if (d.verificationCard) {
              state.focusVerificationCard = d.verificationCard;
              state.focusStep = 'verify';
              if (activeSlice) {
                activeSlice.verificationCard = d.verificationCard;
                activeSlice.focusStep = 'verify';
              }
            } else if (d.result || d.activationResult || stageId === 'activate_or_publish') {
              state.focusActivationResult = d.result || d.activationResult || d;
              state.focusStep = 'activate';
              if (activeSlice) {
                activeSlice.activationResult = state.focusActivationResult;
                activeSlice.verifiedReleaseId = activeSlice.verifiedReleaseId || 'v1.0';
                activeSlice.focusStep = 'activate';
                activeSlice.draftDirty = false;
              }
            }
            if (typeof document !== 'undefined' && document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
              try { new Notification('Skill Family Studio', { body: d.summary || '当前流水线阶段已完成' }); } catch {}
            }
          }
        } catch {}
        await selectRepo(state.repoId, { skipRender: true, refresh: true }).catch(() => {});
        await flushUiStateSave();
        renderTriShellTopbar();
        renderFocusView();
      });
      es.onerror = () => {
        if (state.focusRunningStage) {
          state.focusRunningStage = null;
          if (activeSlice) {
            activeSlice.runningStage = null;
            activeSlice.runStatus = 'interrupted';
          }
          state.focusError = '流水线实时连接中断，已保留最近状态。';
        }
        es.close();
        state._focusSse = null;
        renderFocusView();
      };
    }
  } catch (err) {
    state.focusRunningStage = null;
    if (activeSlice) {
      activeSlice.runningStage = null;
      activeSlice.runStatus = 'idle';
    }
    state.focusError = err?.message || '启动受管流水线失败';
    renderFocusView();
  }
}

function renderFocusView() {
  const nav = state.navState;
  const launcherHost = document.getElementById('homeIntentLauncher');
  const wbHost = document.getElementById('v8WorkbenchHost');
  const stepperShell = document.getElementById('v7FocusStepperShell');
  const stepperHost = document.getElementById('st-focus-progress-strip');
  const panelHost = document.getElementById('st-focus-wizard-host') || document.getElementById('st-panel-focus');

  const isLauncher = nav?.activeScreen === 'launcher';
  const isClassicWizard = !isLauncher && (!nav?.activeScenario || nav.activeScenario === 'classic_wizard');

  if (launcherHost) {
    launcherHost.hidden = !isLauncher;
    launcherHost.classList.toggle('hidden', !isLauncher);
    if (isLauncher) renderHomeIntentLauncher(launcherHost);
    else launcherHost.replaceChildren();
  }
  if (wbHost) {
    const showV8Wb = !isLauncher && !isClassicWizard;
    wbHost.hidden = !showV8Wb;
    wbHost.classList.toggle('hidden', !showV8Wb);
    if (showV8Wb) renderV8Workbench(wbHost);
    else wbHost.replaceChildren();
  }
  if (stepperShell) {
    stepperShell.hidden = !isClassicWizard;
  }
  if (panelHost && panelHost.id === 'st-focus-wizard-host') {
    panelHost.hidden = !isClassicWizard;
    if (!isClassicWizard) panelHost.replaceChildren();
  }

  if (!isClassicWizard) return;

  if (stepperHost) {
    mountFocusStepper(stepperHost, {
      doc: document,
      state,
      navState: state.navState,
      onSelectStep: nextStep => {
        const s = getActiveWizardSlice();
        if (s) s.focusStep = nextStep;
        state.focusStep = nextStep;
        renderFocusView();
        scheduleUiStateSave();
      },
    });
  }
  if (panelHost) {
    mountFocusWizardView(panelHost, {
      doc: document,
      state,
      navState: state.navState,
      writable: state.writable,
      fetchFn: fetchV1WithCsrf,
      csrfToken: state.csrfToken,
      enableV1SliceActions: true,
      onScheduleSave: scheduleUiStateSave,
      onFlushSave: flushUiStateSave,
      onSwitchTriView: next => switchTriViewAndRender(next),
      onSwitchSecurityTier: tier => setSecurityTier(tier),
      onSwitchSliceKind: nextKind => handleSwitchSliceKind(nextKind),
      onDiscardSliceDraft: sliceId => handleDiscardSliceDraft(sliceId),
      onPromoteRelease: slice => handlePromoteSliceRelease(slice),
      onOpenExportSkillpack: () => {
        if (state.navState?.dailyRunCursor) state.navState.dailyRunCursor.subView = 'process';
        openDailySkillpackExportModal(state, () => switchTriViewAndRender('run'));
      },
      onOpenL3Preflight: () => {
        state._overviewExtra = { ...(state._overviewExtra || {}), l3Open: true };
        switchTriViewAndRender('overview');
      },
      onStateChange: () => {
        renderTriShellTopbar();
        renderFocusView();
        scheduleUiStateSave();
      },
      onSendChat: handleFocusChat,
      onDistillSkill: handleFocusDistill,
      onRunPipeline: handleFocusRunPipeline,
      onCopyText: copyTextToClipboard,
      onSwitchToArchitect: () => { void toggleDeveloperDetails(true); },
      onResetWizard: () => {
        const active = getActiveWizardSlice();
        if (active) {
          void handleDiscardSliceDraft(active.sliceId);
        } else {
          Object.assign(state, createInitialFocusState());
          renderFocusView();
        }
      },
      onToast: showStudioToast,
    });
  }
}

function applyShellMode(nextShellMode) {
  if (state.navState?.isEmbed) return;
  if (typeof location !== 'undefined') {
    const qs = new URLSearchParams(location.search || '');
    if (qs.get('embed') === '1') return;
  }
  const mode = nextShellMode === 'legacy' ? 'legacy' : 'clean';
  state.shellModeOverride = mode;
  if (mode === 'legacy') {
    if (state.navState) {
      state.navState.triView = 'overview';
      state.navState.developerDetailsExpanded = true;
    }
    state.uiMode = 'architect';
    renderTriView();
  } else {
    closeRepoPopover();
    closeEnvPopover();
    closeSecurityPopover();
    closeModuleDropdown();
    syncCleanModuleTabs();
    renderTriView();
  }
}

function applyUiMode(nextMode, { skipRenderTab = false, syncUrl = true } = {}) {
  const mode = nextMode === 'focus' ? 'focus' : 'architect';
  state.uiMode = mode;
  document.body.dataset.uiMode = mode;

  if (state.navState) {
    state.navState.triView = mode === 'focus' ? 'wizard' : 'overview';
    state.navState.developerDetailsExpanded = mode === 'architect';
  }
  if (syncUrl && typeof location !== 'undefined') {
    const u = new URL(location.href);
    if (mode === 'focus') {
      u.searchParams.set('mode', 'focus');
    } else {
      u.searchParams.delete('mode');
      if (state.tab) u.searchParams.set('tab', state.tab);
    }
    history.replaceState(null, '', u);
  }
  renderTriView();
  if (mode === 'architect' && !skipRenderTab) {
    renderActiveTab();
  }
}

function toggleUiMode() {
  const isEmbed = Boolean(
    state.navState?.isEmbed
    || (typeof location !== 'undefined' && new URLSearchParams(location.search || '').get('embed') === '1'),
  );
  if (!isDemoMode && !isEmbed && !isCleanReadOnlyConsumer()) {
    applyShellMode(isCleanShellActive() ? 'legacy' : 'clean');
    return;
  }
  void toggleDeveloperDetails();
}

async function openExportDrawer() {
  const backdrop = document.getElementById('st-export-backdrop');
  const preview = document.getElementById('st-export-preview');
  backdrop.hidden = false;
  preview.textContent = '正在汇总当前工作区全部受管仓库审阅台账…';
  try {
    const sum = await apiJson('/api/studio/summary');
    const md = sum.markdown || '';
    const hasAny = Object.keys(state.decisions || {}).length > 0 || (state.annotations || []).length > 0;
    preview.textContent = hasAny
      ? md
      : `（提示：当前各受管仓库尚未写入审阅结论或批注，以下为初始汇总模板；完成第 ② 步「按顺序逐篇审阅」后会自动填充正文清单）\n\n${md}`;
  } catch (err) {
    preview.textContent = `加载汇总台账失败：${err.message}`;
  }
}

function ensureV8State() {
  if (!state.v8) {
    state.v8 = {
      launcherDraftText: '',
      launcherAttachment: null, // null | 'code_spec' | 'excel_quote'
      launcherAttachedFiles: [],
      launcherDailyExpanded: false,
      launcherResumeDismissed: false,
      launcherQuoteProbe: {
        sheetName: '报价主表',
        confidentialCols: { price: true, idcard: true },
      },
      dualTrackAssets: [
        {
          assetId: 'itsm',
          toolId: 'itsm',
          title: 'ITSM 月度工单聚类核对',
          projectTestId: 'sidebar-project-itsm',
          publishedVersion: 'v1.4',
          draftVersion: 'v1.5',
          hasDraft: true,
          activeTrack: 'draft',
          evalPassed: false,
          draftBaselineReadyNote: '已挂载 v1.4 基线与在途 v1.5 修订工作台（含 21,328 × 69 工单全量样本与 #RET-202607-01 退回用例）。',
        },
        {
          assetId: 'travel',
          toolId: 'travel',
          title: '差旅报销单据核对',
          projectTestId: 'sidebar-project-travel',
          publishedVersion: 'v2.1',
          draftVersion: null,
          hasDraft: false,
          activeTrack: 'published',
          evalPassed: false,
          draftBaselineReadyNote: null,
        },
      ],
      selectedAssetId: 'itsm',
      acpTurnsByScenario: {
        code_review: [
          {
            id: 'cr-t0',
            role: 'assistant',
            thought: '已读取 GLAF4 代码安全审查规范，按输入校验、越权拦截与空口令放行三个边界完成扫描。',
            thoughtSeconds: '1.4',
            tools: [{ name: 'inspect_java_ast', target: 'UserAuthService.java', status: 'done', duration: '0.3s' }],
            text: '已完成 `UserAuthService.java` 首轮代码安全扫描，检出 1 处空口令降级放行风险。\n\n```java\nif (token == null || token.isBlank()) {\n  return AuthResult.reject("EMPTY_TOKEN");\n}\n```',
            diffs: [{ fileId: 'user-auth', file: 'UserAuthService.java', added: 4, removed: 2 }],
          },
        ],
        itsm: [
          {
            id: 'it-t0',
            role: 'assistant',
            thought: '已对比 v1.4 线上聚类规则与 Cluster 125 错位工单，提取出网关超时与 VPN 关键词分离条件。',
            thoughtSeconds: '1.8',
            tools: [{ name: 'stream_sheet_page', target: 'ITSM_21328x69.xlsx', status: 'done', duration: '0.2s' }],
            text: '已加载 ITSM 工单 21,328 × 69 维全量索引，建议先在右栏复核 `#08412` 与 `#08488` 错位样本。\n\n- 规则 1：VPN 认证断开归入「网络与 VPN 异常」\n- 规则 2：工单正文缺失设备码时标为待补充而非硬驳回',
            diffs: [{ fileId: 'cluster-rule', file: 'cluster-125-rule.md', added: 6, removed: 1 }],
          },
        ],
        travel: [
          {
            id: 'tr-t0',
            role: 'assistant',
            thought: '已核对线上 v2.1 差旅住宿上限口径与最新边界测试题。',
            thoughtSeconds: '1.1',
            tools: [],
            text: '当前线上 `v2.1` 差旅报销规则正在运行，同事日常核对不受任何影响。\n\n如需修订新规，请点击上方按钮开启 `v2.2` 隔离草稿。',
            diffs: [],
          },
        ],
      },
      acpComposerText: '',
      acpStreamingActive: false,
      acpRunController: null,
      acpEventSource: null,
      acpActiveRunId: null,
      acpMentionsOpen: false,
      acpMentionsList: [
        { kind: 'file', id: 'f-auth', label: 'UserAuthService.java', relPath: 'src/auth/UserAuthService.java', badge: '源码' },
        { kind: 'file', id: 'f-glaf', label: 'GLAF4代码安全审查规范.md', relPath: 'docs/GLAF4代码安全审查规范.md', badge: '规范' },
        { kind: 'slice', id: 's-cluster', label: 'Cluster 125 回归样本库', relPath: 'cases/cluster-125', badge: '样本' },
      ],
      rightSearchQuery: '',
      pinnedSamples: [],
      travelEvals: [
        { id: 'TRV-202607-0631', title: '非一线城市超标准住宿 620 元无特批', verdict: '按预期拦截', tone: 'green', coveredAfterEval: false },
        { id: 'TRV-202607-0618', title: '跨夜加班打车票（附门禁打卡记录）', verdict: '待运行新规核验', tone: 'yellow', coveredAfterEval: true },
      ],
      publishPopoverOpen: false,
      uiPacksDrawerOpen: false,
      uiPackError: '',
      uiPackDetailsOpen: {},
      uiPacks: {
        'studio-pack-code-and-diff': {
          packId: 'studio-pack-code-and-diff',
          displayName: '代码高亮与 Diff 对比包',
          description: '本地自包含预构建轻量增强包（内置词法高亮与逐行 Diff 对比，零外网重型二进制下载）',
          version: '1.0.0',
          installed: false,
          enabled: false,
          spdxLicenses: ['MIT', 'BSD-3-Clause'],
          sbomSummary: 'shiki@4.6.0, diff2html@3.5.0, diff@9.0.0',
          diskBytes: 0,
          packDigestSha256: null,
        },
        'studio-pack-diagram-and-math': {
          packId: 'studio-pack-diagram-and-math',
          displayName: '关系图谱与公式增强包',
          description: '本地自包含预构建轻量增强包（内置有向拓扑矢量图与离线公式渲染，零外网重型二进制下载）',
          version: '1.0.0',
          installed: false,
          enabled: false,
          spdxLicenses: ['MIT'],
          sbomSummary: '@dagrejs/dagre@3.1.4, cytoscape@3.35.0, katex@0.19.1',
          diskBytes: 0,
          packDigestSha256: null,
        },
        'studio-pack-data-workbench': {
          packId: 'studio-pack-data-workbench',
          displayName: '大数据虚拟表格包',
          description: '本地自包含预构建轻量增强包（配合后端 64 KiB 流式分页浏览宽表，无外部重型二进制）',
          version: '1.0.0',
          installed: false,
          enabled: false,
          spdxLicenses: ['MIT'],
          sbomSummary: 'ag-grid-community@36.3.0',
          diskBytes: 0,
          packDigestSha256: null,
        },
      },
      handoffData: null,
      handoffExpanded: false,
      handoffIncorporated: false,
      wideGridXlsxPath: null,
      wideGridSampleId: null,
      wideGridColumns: [],
      wideGridRows: [],
      wideGridTotalRows: 21328,
      wideGridTotalCols: 69,
      wideGridJumpedToEnd: false,
      acpActiveSessionId: null,
      dailyToolExplicitLaunch: false,
      selectedSampleId: '#08412',
      turnRenderers: new Map(),
      activeStreamContainerEl: null,
      selectedRealRepoId: null,
      realProjectTab: 'graph',
      demoFoldOpen: undefined,
      _demoFoldExpected: null,
      _savedDevDetailsExpandedBeforeReal: false,
      _devDetailsAutoManagedByReal: false,
      _realDevDetailsSyncedTab: null,
    };
  }
  return state.v8;
}

function getActiveAsset() {
  const v8 = ensureV8State();
  return v8.dualTrackAssets.find(a => a.assetId === v8.selectedAssetId) || v8.dualTrackAssets[0];
}

function getScenarioKey() {
  const nav = state.navState;
  const sc = nav?.activeScenario || 'code_review';
  if (sc === 'itsm_revision') return 'itsm';
  return sc;
}

function getScenarioTurns(scKey) {
  const v8 = ensureV8State();
  if (!v8.acpTurnsByScenario[scKey]) {
    v8.acpTurnsByScenario[scKey] = [];
  }
  return v8.acpTurnsByScenario[scKey];
}

function v8Plain(text) {
  return applyVocabularyGuard(text, state.navState);
}

async function fetchUiPacksState() {
  const v8 = ensureV8State();
  const res = await callV1ApiWithFallback(
    fetchV1WithCsrf,
    '/api/studio/ui-packs',
    { method: 'GET' },
    () => ({ ok: true, packs: Object.values(v8.uiPacks) }),
  ).catch(() => null);
  const packsList = res?.data?.packs;
  if (Array.isArray(packsList)) {
    for (const p of packsList) {
      if (p?.packId) v8.uiPacks[p.packId] = { ...(v8.uiPacks[p.packId] || {}), ...p };
    }
  }
  return v8.uiPacks;
}

async function handleInstallOrEnablePack(packId) {
  const v8 = ensureV8State();
  v8.uiPackError = '';
  const target = v8.uiPacks[packId];
  const res = await callV1ApiWithFallback(
    fetchV1WithCsrf,
    '/api/studio/ui-packs/install',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
      body: JSON.stringify({
        packId,
        version: target?.version || '1.0.0',
        mode: 'online',
        enableAfterInstall: true,
        csrfToken: state.csrfToken || null,
      }),
    },
    () => ({ ok: true, packId, installed: true, enabled: true }),
  );
  if (v8.uiPacks[packId]) {
    v8.uiPacks[packId].installed = res.data?.installed !== false;
    v8.uiPacks[packId].enabled = res.data?.enabled !== false;
  }
  const cleanDlgRenderers = ensureCleanShellState(state).dialogue?.turnRenderers;
  const allRenderers = [
    ...v8.turnRenderers.values(),
    ...(cleanDlgRenderers ? cleanDlgRenderers.values() : []),
  ];
  for (const r of allRenderers) {
    r.setUiPacks(v8.uiPacks);
    await r.rehydratePack(packId);
  }
  showStudioToast(`已就地启用扩展组件「${v8.uiPacks[packId]?.displayName || packId}」`, { tone: 'emerald' });
  if (isCleanShellActive() && state.cleanTab === 'dialogue' && cleanDlgRenderers?.size > 0) {
    renderUiPacksDrawer();
    renderCleanRightProgressRail();
  } else {
    renderTriView();
  }
}

async function handleRemoveOrDisablePack(packId, mode = 'disable') {
  const v8 = ensureV8State();
  v8.uiPackError = '';
  await callV1ApiWithFallback(
    fetchV1WithCsrf,
    '/api/studio/ui-packs/remove',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
      body: JSON.stringify({ packId, mode, csrfToken: state.csrfToken || null }),
    },
    () => ({ ok: true, packId, mode }),
  );
  if (v8.uiPacks[packId]) {
    v8.uiPacks[packId].enabled = false;
    if (mode === 'uninstall') v8.uiPacks[packId].installed = false;
  }
  const cleanDlgRenderers = ensureCleanShellState(state).dialogue?.turnRenderers;
  const allRenderers = [
    ...v8.turnRenderers.values(),
    ...(cleanDlgRenderers ? cleanDlgRenderers.values() : []),
  ];
  for (const r of allRenderers) {
    r.setUiPacks(v8.uiPacks);
    r.downgradePack(packId);
  }
  showStudioToast(mode === 'uninstall' ? `已卸载扩展组件「${packId}」` : `已停用扩展组件「${packId}」（保留本地校验目录）`, { tone: 'zinc' });
  if (isCleanShellActive() && state.cleanTab === 'dialogue' && cleanDlgRenderers?.size > 0) {
    renderUiPacksDrawer();
    renderCleanRightProgressRail();
  } else {
    renderTriView();
  }
}

async function loadWideGridPageData(jumpEnd = false) {
  const v8 = ensureV8State();
  const limit = 10;
  const knownTotal = Number(v8.wideGridTotalRows) > 0 ? Number(v8.wideGridTotalRows) : 21328;
  const offset = jumpEnd ? Math.max(0, knownTotal - limit) : 0;
  const fallbackRows = [];
  for (let i = 0; i < limit; i += 1) {
    const rIdx = offset + i + 1;
    fallbackRows.push({
      rowIndex: rIdx,
      ticketId: `#${String(rIdx).padStart(5, '0')}`,
      cluster: rIdx === 8412 || rIdx === 8488 ? 'Cluster 125 (待复核)' : `Cluster ${(rIdx % 40) + 100}`,
      category: rIdx % 2 === 0 ? '网络与 VPN 异常' : '应用认证中断',
      extraCols: `69 列样本字段 | row ${rIdx}`,
    });
  }

  let res = null;
  if (v8.wideGridXlsxPath || v8.wideGridSampleId) {
    res = await callV1ApiWithFallback(
      fetchV1WithCsrf,
      '/api/studio/sheet-guard/page',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
        body: JSON.stringify({
          ...(v8.wideGridXlsxPath ? { xlsxPath: v8.wideGridXlsxPath } : {}),
          ...(v8.wideGridSampleId ? { sampleId: v8.wideGridSampleId } : {}),
          offsetRow: offset,
          pageSize: limit,
          offsetCol: 0,
          colPageSize: 69,
          searchQuery: v8.rightSearchQuery || '',
          csrfToken: state.csrfToken || null,
        }),
      },
      () => ({ ok: true, ignoredDimensionTag: true, totalRows: 21328, totalCols: 69, rows: fallbackRows }),
    ).catch(() => ({ data: { totalRows: 21328, totalCols: 69, rows: fallbackRows } }));
  } else {
    res = { data: { ok: true, ignoredDimensionTag: true, totalRows: 21328, totalCols: 69, rows: fallbackRows } };
  }

  const rawCols = Array.isArray(res?.data?.columns) ? res.data.columns : [];
  if (rawCols.length > 0) v8.wideGridColumns = rawCols;
  const rawRows = Array.isArray(res?.data?.rows) && res.data.rows.length > 0 ? res.data.rows : fallbackRows;
  v8.wideGridRows = rawRows.map(r => {
    if (Array.isArray(r.cells)) {
      const cells = r.cells;
      const rIdx = Number(r.rowIndex || r.rowNum || 1);
      return {
        rowIndex: rIdx,
        ticketId: String(cells[0] ?? `#${String(rIdx).padStart(5, '0')}`),
        cluster: String(cells[1] ?? '-'),
        category: String(cells[2] ?? '-'),
        extraCols: cells.slice(3, 8).filter(v => v !== undefined && v !== '').join(' | ') || `${res?.data?.totalCols || 69} 列样本 | row ${rIdx}`,
        cells,
      };
    }
    return r;
  });
  v8.wideGridTotalRows = res?.data?.totalRows || 21328;
  v8.wideGridTotalCols = res?.data?.totalCols || 69;
  v8.wideGridJumpedToEnd = jumpEnd;
}

async function fetchRealOrchestration(repoId, { force = false } = {}) {
  if (!repoId) return null;
  if (!state.realOrchestrationByRepo) state.realOrchestrationByRepo = {};
  if (!force && state.realOrchestrationByRepo[repoId]) {
    if (state.repoId === repoId) state.realOrchestration = state.realOrchestrationByRepo[repoId];
  }
  try {
    const res = await apiJson(`/api/studio/tasks/orchestration?repo=${encodeURIComponent(repoId)}`);
    state.realOrchestrationByRepo[repoId] = res;
    if (state.repoId === repoId) state.realOrchestration = res;
    return res;
  } catch {
    return state.realOrchestrationByRepo[repoId] || null;
  }
}

function syncDevDetailsForScenario() {
  if (isCleanShellActive()) return;
  const nav = state.navState;
  if (!nav) return;
  const v8 = ensureV8State();
  if (nav.activeScenario === 'real_project' && nav.triView === 'overview') {
    if (!v8._devDetailsAutoManagedByReal) {
      v8._savedDevDetailsExpandedBeforeReal = Boolean(nav.developerDetailsExpanded);
      v8._devDetailsAutoManagedByReal = true;
    }
    const subTab = v8.realProjectTab || 'graph';
    const syncKey = `${state.repoId || ''}::${subTab}::${state.snap?.configStatus || 'pending'}`;
    if (v8._realDevDetailsSyncedTab !== syncKey) {
      if (subTab === 'graph' && state.snap && state.snap.configStatus !== 'unconfigured') {
        nav.developerDetailsExpanded = true;
        state.tab = 'graph';
        if (nav.overviewCursor) nav.overviewCursor.devDetailsActiveTab = 'graph';
      } else if (subTab === 'locks' && state.snap && state.snap.configStatus !== 'unconfigured') {
        nav.developerDetailsExpanded = true;
        state.tab = 'review';
        if (nav.overviewCursor) nav.overviewCursor.devDetailsActiveTab = 'review';
      } else {
        nav.developerDetailsExpanded = false;
      }
      v8._realDevDetailsSyncedTab = syncKey;
    }
  } else if (v8._devDetailsAutoManagedByReal) {
    nav.developerDetailsExpanded = Boolean(v8._savedDevDetailsExpandedBeforeReal);
    v8._devDetailsAutoManagedByReal = false;
    v8._realDevDetailsSyncedTab = null;
  }
}

async function openRealProjectInStudio(repoId, { subTab = null, refresh = false } = {}) {
  if (!repoId || !state.navState) return;
  const nav = state.navState;
  if (
    nav.entryRole === 'colleague'
    || nav.previewRole === 'colleague'
    || nav.consumerLockMode === 'locked_consumer'
  ) {
    return;
  }
  const v8 = ensureV8State();
  v8.selectedRealRepoId = repoId;
  v8.realProjectTab = subTab || v8.realProjectTab || 'graph';
  if (!state._overviewExtra) state._overviewExtra = {};
  state._overviewExtra.realProjectTab = v8.realProjectTab;
  state._overviewExtra.realOrchSelection = { selectedTaskId: null, selectedSessionId: null, pendingTargetBySession: {} };
  v8._realDevDetailsSyncedTab = null;
  nav.activeScenario = 'real_project';
  nav.activeScreen = 'overview';
  state.realOrchestration = state.realOrchestrationByRepo?.[repoId] || null;
  state.realRepoLoading = true;
  switchTriViewAndRender('overview');

  try {
    await Promise.all([
      selectRepo(repoId, { skipRender: true, refresh }),
      fetchRealOrchestration(repoId, { force: true }),
    ]);
  } catch (err) {
    if (state.repoId === repoId) {
      state.realRepoLoading = false;
      showStudioToast(`加载本地项目失败：${err?.message || ''}`, { tone: 'warn' });
      renderTriView();
    }
    return;
  }

  if (state.repoId !== repoId || state.navState?.activeScenario !== 'real_project') return;
  state.realRepoLoading = false;
  v8._realDevDetailsSyncedTab = null;
  state.reviewMode = (state.alignment?.portfolio?.present || state.alignment?.upstreamBindings?.present) ? 'alignment' : 'reader';
  switchTriViewAndRender('overview');
}

async function openQuickDocModal({ path = '', uid = '', code = '', title = '' } = {}) {
  const nodes = state.snap?.nodes || [];
  const items = state.snap?.reviewItems || [];
  const matched = items.find(i => (uid && i.uid === uid) || (path && i.path === path) || (code && i.code === code))
    || nodes.find(n => (uid && n.uid === uid) || (path && n.path === path) || (code && n.code === code));
  const item = matched || { uid: uid || path, path, code: code || path, title: title || code || path };

  document.getElementById('st-doc-preview-modal')?.remove();
  const backdrop = el('div', null, 'st-modal-backdrop');
  backdrop.id = 'st-doc-preview-modal';
  const modal = el('div', null, 'st-card st-modal st-modal-wide');
  const head = el('div', null, 'st-repo-opt-head');
  head.append(
    el('h3', item.title || item.code || item.path || '制品原文查阅'),
    (() => {
      const x = el('button', '关闭', 'st-btn');
      x.type = 'button';
      x.addEventListener('click', () => backdrop.remove());
      return x;
    })(),
  );
  head.firstChild.style.margin = '0';
  const bodyHost = el('div', null, 'st-doc-modal-body');
  modal.append(head, bodyHost);
  backdrop.append(modal);
  backdrop.addEventListener('click', ev => { if (ev.target === backdrop) backdrop.remove(); });
  document.body.append(backdrop);
  await mountDocumentReader(bodyHost, item);
}

function formatSidebarSessionHostBadge(hostId) {
  const clean = String(hostId || '').trim().toLowerCase();
  if (!clean || clean === 'auto') return '自动 CLI';
  if (clean.includes('claude')) return 'Claude Code';
  if (clean.includes('codex')) return 'Codex';
  if (clean.includes('kimi')) return 'Kimi Code';
  if (clean.includes('deepseek') || clean === 'dsh') return 'DSH';
  return String(hostId);
}

function formatSidebarSessionRoleBadge(role) {
  const clean = String(role || '').trim().toLowerCase();
  if (clean === 'review' || clean === 'reviewer') return { label: '独立复核', tone: 'purple' };
  if (clean === 'revise' || clean === 'edit' || clean === 'exec' || clean === 'build' || clean === 'primary') {
    return { label: '主修订', tone: 'indigo' };
  }
  return { label: '构想', tone: 'zinc' };
}

function isSidebarSessionPinned(sess) {
  if (!sess || typeof sess !== 'object') return false;
  const st = String(sess.status || sess.runStatus || '').toLowerCase();
  if (st === 'running' || st === 'queued' || st === 'pending_confirm' || st === 'waiting_confirm') return true;
  if (Number(sess.pendingConfirmCount || 0) > 0 || Boolean(sess.hasPendingConfirm)) return true;
  const lastTurn = Array.isArray(sess.turns) && sess.turns.length > 0 ? sess.turns[sess.turns.length - 1] : null;
  if (lastTurn && (lastTurn.stopReason === 'permission_denied' || lastTurn.status === 'running')) return true;
  return false;
}

async function loadStudioSessionsForRepo(repoId, { force = false } = {}) {
  const key = repoId || state.repoId;
  if (!key) return [];
  const nav = state.navState;
  const isColleague = Boolean(
    nav?.entryRole === 'colleague'
    || nav?.previewRole === 'colleague'
    || nav?.consumerLockMode === 'locked_consumer',
  );
  if (isColleague) return [];
  if (!state.studioSessionsByRepo) state.studioSessionsByRepo = {};
  if (!state.studioSessionsLoadingByRepo) state.studioSessionsLoadingByRepo = {};
  if (!force && Array.isArray(state.studioSessionsByRepo[key])) {
    return state.studioSessionsByRepo[key];
  }
  if (state.studioSessionsLoadingByRepo[key] && !force) {
    return state.studioSessionsByRepo[key] || [];
  }
  state.studioSessionsLoadingByRepo[key] = true;
  try {
    const res = await apiJson(`/api/studio/sessions?repo=${encodeURIComponent(key)}`, { cache: 'no-store' }).catch(() => null);
    const list = Array.isArray(res?.sessions) ? res.sessions : [];
    state.studioSessionsByRepo[key] = list;
    state.studioSessionsLoadedAtByRepo = state.studioSessionsLoadedAtByRepo || {};
    state.studioSessionsLoadedAtByRepo[key] = Date.now();
    state.studioSessionsLoadingByRepo[key] = false;
    renderV8Sidebar();
    return list;
  } finally {
    if (state.studioSessionsLoadingByRepo[key]) {
      state.studioSessionsLoadingByRepo[key] = false;
      renderV8Sidebar();
    }
  }
}

async function openStudioSessionById(sessionObjOrId) {
  const repoId = state.repoId;
  if (!repoId) return;
  const nav = state.navState;
  if (nav?.entryRole === 'colleague' || nav?.previewRole === 'colleague' || nav?.consumerLockMode === 'locked_consumer') {
    return;
  }
  const sid = typeof sessionObjOrId === 'string' ? sessionObjOrId : sessionObjOrId?.sessionId;
  if (!sid) return;
  const dlg = ensureCleanShellState(state).dialogue;
  let fullSess = typeof sessionObjOrId === 'object' && sessionObjOrId ? sessionObjOrId : null;
  const fetched = await apiJson(
    `/api/studio/explore/session?repo=${encodeURIComponent(repoId)}&sessionId=${encodeURIComponent(sid)}`,
    { cache: 'no-store' },
  ).catch(() => null);
  if (fetched?.session) fullSess = fetched.session;
  else if (fetched?.sessionId) fullSess = fetched;

  dlg.activeSessionId = sid;
  dlg.activeSessionByRepo[repoId] = sid;
  dlg.activeSessionMetaByRepo = dlg.activeSessionMetaByRepo || {};
  dlg.activeSessionMetaByRepo[repoId] = fullSess || { sessionId: sid };
  if (fullSess) {
    dlg.turnsByRepo[repoId] = hydrateSessionTurnsFromPayload(fullSess);
  }
  if (isCleanShellActive()) {
    switchCleanTab('dialogue', { skipScrollReset: true });
    renderV8Sidebar();
  }
}

async function openAnchorCollaborationSession(spec = {}) {
  const repoId = spec.repoId || state.repoId;
  if (!repoId) return;
  const nav = state.navState;
  if (nav?.entryRole === 'colleague' || nav?.previewRole === 'colleague' || nav?.consumerLockMode === 'locked_consumer') {
    showStudioToast('同事只读视图不支持拉起制作者智能体协作会话', { tone: 'warn' });
    return;
  }
  const dlg = ensureCleanShellState(state).dialogue;
  const anchor = spec.anchor || null;
  const anchorUid = anchor?.uid || spec.anchorUid || null;

  // 若已存在同锚点会话且未强制新建，则优先复用该会话以便续聊
  let matchedSession = null;
  if (anchorUid && !spec.forceNew) {
    const existingList = await loadStudioSessionsForRepo(repoId, { force: false });
    matchedSession = existingList.find(s => s?.anchor?.uid === anchorUid) || null;
  }

  dlg.activeSessionMetaByRepo = dlg.activeSessionMetaByRepo || {};
  if (matchedSession?.sessionId) {
    dlg.activeSessionId = matchedSession.sessionId;
    dlg.activeSessionByRepo[repoId] = matchedSession.sessionId;
    dlg.activeSessionMetaByRepo[repoId] = matchedSession;
    dlg.turnsByRepo[repoId] = hydrateSessionTurnsFromPayload(matchedSession);
  } else {
    dlg.activeSessionId = null;
    dlg.activeSessionByRepo[repoId] = null;
    dlg.turnsByRepo[repoId] = [];
    dlg.activeSessionMetaByRepo[repoId] = {
      sessionId: null,
      title: spec.title || anchor?.title || '新建协作会话',
      anchor,
      role: spec.role || (spec.dispatchTier === 'exec' ? 'revise' : 'clarify'),
      hostId: spec.hostId || state.env?.preferredHostId || 'auto',
    };
  }

  dlg.pendingAnchorDispatch = {
    repoId,
    anchor,
    dispatchTier: spec.dispatchTier || 'think',
    role: spec.role || (spec.dispatchTier === 'exec' ? 'revise' : 'clarify'),
    title: spec.title || anchor?.title || '',
    prompt: String(spec.prompt || ''),
    reviewTargets: Array.isArray(spec.reviewTargets) ? spec.reviewTargets : [],
    autoSend: Boolean(spec.autoSend && spec.prompt),
  };
  if (spec.prompt && !spec.autoSend) {
    dlg.composerText = String(spec.prompt);
  }

  const isEmbed = Boolean(
    state.navState?.isEmbed
    || (typeof location !== 'undefined' && new URLSearchParams(location.search || '').get('embed') === '1'),
  );
  if (!isCleanShellActive() && !isEmbed) {
    state.shellModeOverride = 'clean';
  }
  if (isCleanShellActive()) {
    switchCleanTab('dialogue', { skipScrollReset: true });
    renderV8Sidebar();
  }
}

function renderV8Sidebar() {
  const nav = state.navState;
  const v8 = ensureV8State();
  const sidebar = document.getElementById('agentSidebar');
  const listsHost = document.getElementById('sidebarListsHost');
  const collapseBtn = document.getElementById('sidebarCollapseBtn');
  const newBtn = document.getElementById('newAssistantBtn');
  const importDirBtn = document.getElementById('sidebarImportDirBtn');
  const backBtn = document.getElementById('backToLauncherBtn');
  const offPill = document.getElementById('launcherOfflinePrivacyPill');
  const colPill = document.getElementById('colleaguePrivacyPill');
  const envPillWrap = document.querySelector('#agentSidebar .st-env-pill-wrap');
  if (!sidebar || !listsHost || !nav) return;

  const isColleague = nav.entryRole === 'colleague' || nav.previewRole === 'colleague';
  const isLocked = nav.consumerLockMode === 'locked_consumer';
  sidebar.classList.toggle('is-collapsed', Boolean(nav.sidebarCollapsed));
  document.body?.classList?.toggle?.('is-sidebar-collapsed', Boolean(nav.sidebarCollapsed));
  if (collapseBtn) collapseBtn.setAttribute('aria-expanded', String(!nav.sidebarCollapsed));
  const canExitPreviewToAuthor = nav.entryRole !== 'colleague' && nav.previewRole === 'colleague' && !isLocked;
  if (newBtn) newBtn.classList.toggle('hidden', isColleague || isLocked);
  if (importDirBtn) importDirBtn.classList.toggle('hidden', isColleague || isLocked);
  if (backBtn) backBtn.classList.toggle('hidden', !canExitPreviewToAuthor);
  if (offPill) offPill.classList.toggle('hidden', isColleague || isLocked);
  if (colPill) colPill.classList.toggle('hidden', !(isColleague || isLocked));
  if (envPillWrap) {
    envPillWrap.hidden = Boolean(isColleague || isLocked);
    envPillWrap.classList?.toggle('hidden', Boolean(isColleague || isLocked));
  }

  listsHost.replaceChildren();

  if (isCleanShellActive()) {
    if (isColleague || isLocked) {
      const realTools = getRealPublishedTools();
      listsHost.append(el('div', '当前可用工具', 'sidebar-section-lbl'));
      if (realTools.length === 0) {
        listsHost.append(el('div', '当前工作区已锁定消费使用，请在右侧「日常运行」处理或导出脱敏反馈', 'st-muted-xs sidebar-real-empty'));
      } else {
        for (const rt of realTools) {
          const tBtn = el('button', null, `sidebar-item${state.cleanTab === 'release' ? ' active' : ''}`);
          tBtn.type = 'button';
          tBtn.dataset.releaseId = String(rt.id || '');
          if (rt.sliceId) tBtn.dataset.sliceId = String(rt.sliceId);
          tBtn.setAttribute('data-testid', `sidebar-real-tool-${rt.id}`);
          tBtn.title = formatEntityHoverTooltip({
            title: rt.title,
            id: rt.id || '',
          });
          tBtn.append(
            el('span', sanitizeSidebarLabel(rt.title), 'sidebar-real-name'),
            el('span', rt.version, 'badge badge-green'),
          );
          tBtn.addEventListener('click', () => switchCleanTab('release'));
          listsHost.append(tBtn);
        }
      }
      return;
    }

    // 上区：紧凑项目切换器（保留现有项目列表与新建/导入/外部 handoff 入口）
    const projZone = el('section', null, 'st-sidebar-projects-zone');
    projZone.setAttribute('data-testid', 'sidebar-projects-section');
    const projHead = el('div', null, 'sidebar-real-header');
    projHead.append(el('div', `我的项目 (${state.repos.length})`, 'sidebar-section-lbl'));
    const handoffBtn = el('button', '承接交接', 'sidebar-open-dir-btn');
    handoffBtn.type = 'button';
    handoffBtn.setAttribute('data-testid', 'sidebar-handoff-btn');
    handoffBtn.title = '从外部 CLI 会话承接历史上下文';
    handoffBtn.addEventListener('click', () => {
      ensureCleanShellState(state).dialogue.activeToolDrawer = 'handoff';
      switchCleanTab('dialogue');
    });
    projHead.append(handoffBtn);
    projZone.append(projHead);

    const repoDisambig = computeDisambiguatedLabels(state.repos, {
      getTitle: r => sanitizeSidebarLabel(r.displayName || r.title || r.name),
      getId: r => r.id || r.name,
      getContextHint: r => r.groupLabel || r.group || r.name,
    });
    const repoDisambigById = new Map();
    state.repos.forEach((r, idx) => {
      repoDisambigById.set(r.id, repoDisambig[idx]);
    });

    const realList = el('div', null, 'sidebar-real-list st-sidebar-projects-compact');
    const appendCleanRepoRow = (repo, targetList = realList) => {
      const isRealActive = state.repoId === repo.id;
      const dRepo = repoDisambigById.get(repo.id);
      const repoLabel = dRepo?.title || sanitizeSidebarLabel(repo.displayName || repo.title || repo.name);
      const rBtn = el('button', null, `sidebar-item sidebar-real-item${isRealActive ? ' active' : ''}`);
      rBtn.type = 'button';
      rBtn.disabled = isLocked;
      rBtn.setAttribute('data-testid', `sidebar-real-repo-${repo.name}`);
      rBtn.setAttribute('data-repo-id', repo.id);
      rBtn.dataset.repoId = repo.id;
      rBtn.title = formatEntityHoverTooltip({
        title: repoLabel,
        id: repo.id !== repoLabel ? repo.id : '',
        extra: `包含 ${repo.nodeCount || 0} 个文档与规则节点`,
      });
      const reqCount = Number(repo.requirementCount || 0);
      const nodeCount = Number(repo.nodeCount || 0);
      let badgeText = '本地目录';
      let badgeCls = 'badge-neutral';
      if (repo.repoRole === 'portfolio') {
        badgeText = '总规划';
        badgeCls = 'badge-blue';
      } else if (reqCount > 0) {
        badgeText = `${reqCount} 项需求`;
        badgeCls = 'badge-blue';
      } else if (nodeCount > 0) {
        badgeText = '已建链';
        badgeCls = 'badge-blue';
      }
      const nameWrap = el('span', null, 'sidebar-real-name');
      nameWrap.append(el('span', repoLabel));
      if (dRepo?.isColliding && dRepo.disambigSuffix) {
        const disHint = el('span', `（${dRepo.disambigSuffix}）`, 'st-disambig-hint');
        disHint.dataset.disambig = '1';
        nameWrap.append(disHint);
      }
      rBtn.append(
        nameWrap,
        el('span', badgeText, `badge ${badgeCls}`),
      );
      rBtn.addEventListener('click', () => {
        void selectCleanRepo(repo.id);
      });
      targetList.append(rBtn);
    };

    if (state.repos.length === 0) {
      realList.append(el('div', '暂未发现本地项目，请点击上方「新建项目」或「导入既有目录」', 'st-muted-xs sidebar-real-empty'));
    } else {
      const primaryRepos = state.repos.filter(r => !r.discoveredViaParentFallback);
      const fallbackRepos = state.repos.filter(r => r.discoveredViaParentFallback === true);
      if (primaryRepos.length > 0 && fallbackRepos.length > 0) {
        realList.append(el('div', '当前打开项目', 'sidebar-section-lbl'));
        for (const repo of primaryRepos) appendCleanRepoRow(repo);
        const fbFold = el('details', null, 'st-sidebar-siblings-fold');
        fbFold.setAttribute('data-testid', 'sidebar-siblings-fold');
        fbFold.open = fallbackRepos.length <= 2 || fallbackRepos.some(r => r.id === state.repoId);
        fbFold.append(el('summary', `同目录其他项目 (${fallbackRepos.length})`));
        const fbList = el('div', null, 'st-sidebar-siblings-fold-list');
        for (const repo of fallbackRepos) appendCleanRepoRow(repo, fbList);
        fbFold.append(fbList);
        realList.append(fbFold);
      } else {
        for (const repo of state.repos) appendCleanRepoRow(repo);
      }
    }
    projZone.append(realList);
    listsHost.append(projZone);

    // 中区（制作者视角专属）：当前项目的 Studio 可续聊会话列表
    const sessSection = el('section', null, 'st-sidebar-sessions-zone');
    sessSection.setAttribute('data-testid', 'sidebar-sessions-section');
    const sessHead = el('div', null, 'sidebar-real-header');
    const curRepoId = state.repoId;
    const cachedSessions = curRepoId && Array.isArray(state.studioSessionsByRepo?.[curRepoId])
      ? state.studioSessionsByRepo[curRepoId]
      : null;
    if (curRepoId && cachedSessions === null && !state.studioSessionsLoadingByRepo?.[curRepoId]) {
      void loadStudioSessionsForRepo(curRepoId, { force: false });
    }
    const sessionsList = cachedSessions || [];
    sessHead.append(el('div', `协作会话 (${sessionsList.length})`, 'sidebar-section-lbl'));
    const newSessBtn = el('button', '＋ 新会话', 'sidebar-open-dir-btn');
    newSessBtn.type = 'button';
    newSessBtn.setAttribute('data-testid', 'sidebar-new-session-btn');
    newSessBtn.addEventListener('click', () => {
      const dlg = ensureCleanShellState(state).dialogue;
      dlg.streamSeq = (Number(dlg.streamSeq) || 0) + 1;
      if (dlg.eventSource) { try { dlg.eventSource.close(); } catch {} dlg.eventSource = null; }
      dlg.streamingActive = false;
      dlg.activeRunId = null;
      dlg.activeSessionId = null;
      if (curRepoId) {
        dlg.activeSessionByRepo[curRepoId] = null;
        dlg.turnsByRepo[curRepoId] = [];
        dlg.activeSessionMetaByRepo = dlg.activeSessionMetaByRepo || {};
        dlg.activeSessionMetaByRepo[curRepoId] = { sessionId: null, title: '新构想会话', role: 'clarify' };
      }
      switchCleanTab('dialogue');
      renderV8Sidebar();
    });
    sessHead.append(newSessBtn);
    sessSection.append(sessHead);

    const activeSid = ensureCleanShellState(state).dialogue.activeSessionId
      || (curRepoId ? ensureCleanShellState(state).dialogue.activeSessionByRepo?.[curRepoId] : null);
    const pinnedSessions = sessionsList.filter(isSidebarSessionPinned);
    const recentSessions = sessionsList.filter(s => !isSidebarSessionPinned(s));

    const appendSessionRow = (sess, containerEl) => {
      const sid = String(sess.sessionId || '');
      const isAct = Boolean(activeSid && sid === activeSid && state.cleanTab === 'dialogue');
      const pinned = isSidebarSessionPinned(sess);
      const roleMeta = formatSidebarSessionRoleBadge(sess.role);
      const hostLabel = formatSidebarSessionHostBadge(sess.hostId);
      const anchorUid = sess.anchor?.uid ? String(sess.anchor.uid) : '';
      const anchorTitle = sess.anchor?.title
        || (anchorUid ? humanizeDocumentBaseTitle(sess.anchor?.path || '', anchorUid) : '项目构想');
      const displayTitle = sanitizeSidebarLabel(sess.title || anchorTitle || '协作会话');
      const sBtn = el('button', null, `sidebar-item sidebar-session-item${isAct ? ' active' : ''}${pinned ? ' is-pinned' : ''}`);
      sBtn.type = 'button';
      sBtn.setAttribute('data-testid', `sidebar-session-item-${sid}`);
      sBtn.setAttribute('data-session-id', sid);
      sBtn.dataset.sessionId = sid;
      if (anchorUid) {
        sBtn.setAttribute('data-anchor-uid', anchorUid);
        sBtn.dataset.anchorUid = anchorUid;
      }
      sBtn.title = formatEntityHoverTooltip({
        title: displayTitle,
        id: sid,
        extra: `宿主：${hostLabel} | 角色：${roleMeta.label}${anchorTitle ? ` | 关联：${anchorTitle}` : ''}`,
      });

      const topLine = el('div', null, 'st-sidebar-session-top');
      const dotTone = pinned
        ? (String(sess.status || '').toLowerCase() === 'running' ? 'indigo' : 'amber')
        : 'emerald';
      topLine.append(
        createStatusDotNode(document, dotTone),
        el('span', displayTitle, 'sidebar-session-title'),
      );

      const metaLine = el('div', null, 'st-sidebar-session-meta');
      metaLine.append(
        el('span', anchorTitle, 'st-badge st-badge-zinc'),
        el('span', hostLabel, 'st-badge st-badge-indigo'),
        el('span', roleMeta.label, `st-badge st-badge-${roleMeta.tone}`),
      );
      sBtn.append(topLine, metaLine);
      sBtn.addEventListener('click', () => {
        void openStudioSessionById(sess);
      });
      containerEl.append(sBtn);
    };

    const sessBody = el('div', null, 'st-sidebar-sessions-list');
    if (sessionsList.length === 0) {
      sessBody.append(el('div', state.studioSessionsLoadingByRepo?.[curRepoId] ? '正在加载项目会话…' : '暂无历史会话，发起对话或点击任意需求/文档即可创建可续聊会话。', 'st-muted-xs sidebar-real-empty'));
    } else {
      if (pinnedSessions.length > 0) {
        const pinLbl = el('div', `运行中 / 等你确认 (${pinnedSessions.length})`, 'st-sidebar-session-group-lbl');
        sessBody.append(pinLbl);
        for (const s of pinnedSessions) appendSessionRow(s, sessBody);
      }
      if (recentSessions.length > 0) {
        if (pinnedSessions.length > 0) {
          sessBody.append(el('div', `最近活跃 (${recentSessions.length})`, 'st-sidebar-session-group-lbl'));
        }
        for (const s of recentSessions.slice(0, 20)) appendSessionRow(s, sessBody);
      }
    }
    sessSection.append(sessBody);
    listsHost.append(sessSection);

    const realTools = getRealPublishedTools();
    if (realTools.length > 0) {
      const toolLbl = el('div', `已发布日常工具 (${realTools.length})`, 'sidebar-section-lbl');
      listsHost.append(toolLbl);
      for (const rt of realTools) {
        const tBtn = el('button', null, `sidebar-item${state.cleanTab === 'release' ? ' active' : ''}`);
        tBtn.type = 'button';
        tBtn.dataset.releaseId = String(rt.id || '');
        if (rt.sliceId) tBtn.dataset.sliceId = String(rt.sliceId);
        tBtn.setAttribute('data-testid', `sidebar-real-tool-${rt.id}`);
        tBtn.title = formatEntityHoverTooltip({
          title: rt.title,
          id: rt.id || '',
        });
        tBtn.append(
          el('span', sanitizeSidebarLabel(rt.title), 'sidebar-real-name'),
          el('span', rt.version, 'badge badge-green'),
        );
        tBtn.addEventListener('click', () => switchCleanTab('release'));
        listsHost.append(tBtn);
      }
    }
    return;
  }

  if (isColleague) {
    // 演示模式下同事只读视图保留兼容列表
    const toolLbl = el('div', '我的部门工具', 'sidebar-section-lbl');
    listsHost.append(toolLbl);
    for (const asset of v8.dualTrackAssets) {
      const btn = el('button', null, `sidebar-item${v8.selectedAssetId === asset.assetId && nav.triView === 'run' ? ' active' : ''}`);
      btn.type = 'button';
      btn.setAttribute('data-testid', `sidebar-tool-${asset.toolId}`);
      btn.append(el('span', asset.title), el('span', asset.publishedVersion, 'badge badge-green'));
      btn.addEventListener('click', () => {
        v8.selectedAssetId = asset.assetId;
        switchTriViewAndRender('run');
      });
      listsHost.append(btn);
    }
    return;
  }

  // 一等公民区：「本地真实项目」
  const realHead = el('div', null, 'sidebar-real-header');
  realHead.append(el('div', `本地真实项目 (${state.repos.length})`, 'sidebar-section-lbl'));
  const openDirBtn = el('button', '＋ 打开目录', 'sidebar-open-dir-btn');
  openDirBtn.type = 'button';
  openDirBtn.setAttribute('data-testid', 'sidebar-open-local-dir-btn');
  openDirBtn.disabled = isLocked;
  openDirBtn.addEventListener('click', () => openAddRepoModal({ allowUnconfigured: true }));
  realHead.append(openDirBtn);
  listsHost.append(realHead);

  const realList = el('div', null, 'sidebar-real-list');
  if (state.repos.length === 0) {
    realList.append(el('div', '暂未发现本地项目，点右上角打开目录', 'st-muted-xs sidebar-real-empty'));
  } else {
    for (const repo of state.repos) {
      const isRealActive = nav.activeScenario === 'real_project' && state.repoId === repo.id;
      const rBtn = el('button', null, `sidebar-item sidebar-real-item${isRealActive ? ' active' : ''}`);
      rBtn.type = 'button';
      rBtn.disabled = isLocked;
      rBtn.setAttribute('data-testid', `sidebar-real-repo-${repo.name}`);
      rBtn.setAttribute('data-repo-id', repo.id);
      rBtn.dataset.repoId = repo.id;
      const countText = (repo.nodeCount || 0) > 0 ? `${repo.nodeCount} 节点` : '本地目录';
      rBtn.append(
        el('span', sanitizeSidebarLabel(repo.displayName || repo.name), 'sidebar-real-name'),
        el('span', countText, `badge ${(repo.nodeCount || 0) > 0 ? 'badge-blue' : 'badge-neutral'}`),
      );
      rBtn.addEventListener('click', () => {
        void openRealProjectInStudio(repo.id);
      });
      realList.append(rBtn);
    }
  }
  listsHost.append(realList);

  // 收折区：「示例演练项目」<details data-testid="sidebar-demo-fold">
  const hasRealEcosystem = state.repos.length > 1 || (state.repos[0]?.nodeCount || 0) > 5;
  const inDemoScenario = ['studio', 'code_review', 'itsm', 'travel'].includes(nav.activeScenario);
  const demoOpen = v8.demoFoldOpen !== undefined
    ? Boolean(v8.demoFoldOpen)
    : Boolean(!hasRealEcosystem || inDemoScenario);

  const demoFold = el('details', null, 'sidebar-demo-fold');
  demoFold.setAttribute('data-testid', 'sidebar-demo-fold');
  demoFold.open = demoOpen;
  v8._demoFoldExpected = demoOpen;
  demoFold.addEventListener('toggle', () => {
    if (demoFold.open === v8._demoFoldExpected) return;
    v8.demoFoldOpen = demoFold.open;
    v8._demoFoldExpected = demoFold.open;
  });
  demoFold.append(el('summary', '示例演练项目', 'sidebar-demo-summary'));

  const devLbl = el('div', '构建与开发', 'sidebar-section-lbl');
  const studioBtn = el('button', 'Studio 自举编排控制台', `sidebar-item${nav.activeScreen === 'overview' && nav.activeScenario === 'studio' ? ' active' : ''}`);
  studioBtn.type = 'button';
  studioBtn.setAttribute('data-testid', 'sidebar-project-studio');
  studioBtn.addEventListener('click', () => {
    nav.activeScenario = 'studio';
    nav.activeScreen = 'overview';
    if (!state._overviewExtra) {
      state._overviewExtra = {
        l3Open: false,
        l3Result: null,
        customizeModalOpen: false,
        taskFleet: createDefaultTaskFleetState('studio_active'),
      };
    } else if (!state._overviewExtra.taskFleet || state._overviewExtra.taskFleet.preset === 'clean') {
      state._overviewExtra.taskFleet = createDefaultTaskFleetState('studio_active');
    }
    if (!state._overviewExtra._userTouchedFleet) {
      void refreshStudioOrchestrationIfIdle();
    }
    switchTriViewAndRender('overview');
  });

  const codeBtn = el('button', 'glaf4-dev 代码规范审查', `sidebar-item${nav.activeScreen === 'project' && nav.activeScenario === 'code_review' ? ' active' : ''}`);
  codeBtn.type = 'button';
  codeBtn.setAttribute('data-testid', 'sidebar-project-code');
  codeBtn.addEventListener('click', () => {
    nav.activeScenario = 'code_review';
    nav.activeScreen = 'project';
    switchTriViewAndRender('wizard');
  });
  demoFold.append(devLbl, studioBtn, codeBtn);

  // 合并唯一资产列表行：彻底消除 AP-014 重复呈现同一资产
  const toolLbl = el('div', '已发布技能与工具', 'sidebar-section-lbl');
  demoFold.append(toolLbl);

  for (const asset of v8.dualTrackAssets) {
    const row = el('div', null, `sidebar-dual-row${v8.selectedAssetId === asset.assetId && nav.activeScenario !== 'real_project' ? ' active' : ''}`);
    const mainBtn = el('button', asset.title, 'sidebar-dual-main');
    mainBtn.type = 'button';
    mainBtn.setAttribute('data-testid', `sidebar-tool-${asset.toolId}`);
    mainBtn.addEventListener('click', () => {
      v8.selectedAssetId = asset.assetId;
      asset.activeTrack = 'published';
      nav.activeScenario = asset.assetId;
      nav.activeScreen = 'project';
      switchTriViewAndRender('wizard');
    });

    const pillLabel = asset.hasDraft
      ? `${asset.publishedVersion} / ${asset.draftVersion} 迭代中`
      : asset.publishedVersion;
    const pillBtn = el('button', pillLabel, `sidebar-dual-pill${!asset.hasDraft ? ' ready' : ''}`);
    pillBtn.type = 'button';
    pillBtn.setAttribute('data-testid', asset.projectTestId || `sidebar-project-${asset.toolId}`);
    pillBtn.addEventListener('click', () => {
      v8.selectedAssetId = asset.assetId;
      if (asset.hasDraft) asset.activeTrack = 'draft';
      nav.activeScenario = asset.assetId;
      nav.activeScreen = 'project';
      switchTriViewAndRender('wizard');
    });
    row.append(mainBtn, pillBtn);
    demoFold.append(row);
  }
  listsHost.append(demoFold);
}

function renderPublishGateInline() {
  const pop = document.getElementById('publishGatePopover');
  const nav = state.navState;
  const v8 = ensureV8State();
  if (!pop || !nav) return;

  const isColleague = nav.entryRole === 'colleague' || nav.previewRole === 'colleague';
  const showPop = v8.publishPopoverOpen && nav.activeScreen === 'project' && !isColleague;
  pop.hidden = !showPop;
  pop.classList.toggle('hidden', !showPop);
  if (!showPop) return;

  const asset = getActiveAsset();
  const evalPassed = Boolean(asset?.evalPassed);
  pop.replaceChildren();

  const lamps = el('div', null, 'three-lamp-inline-row');
  lamps.setAttribute('data-testid', 'three-lamp-convergence-bar');

  const mkLamp = (tid, text, ok) => {
    const sp = el('span', null, 'lamp-item');
    sp.setAttribute('data-testid', tid);
    sp.append(el('span', null, `lamp-dot ${ok ? 'ok' : 'warn'}`), el('span', text));
    return sp;
  };
  lamps.append(
    mkLamp('lamp-input-ready', '1. 业务规则输入就绪', true),
    mkLamp('lamp-rules-locked', '2. 红线措施已人工锁定', true),
    mkLamp('lamp-redlines-passed', evalPassed ? '3. 全部回归测试已通过' : '3. 待运行验证绿灯解锁', evalPassed),
  );

  const confirmBtn = el('button', evalPassed ? `确认发布正式版 (${asset?.draftVersion || '新版'})` : '请先在左侧运行验证解锁', 'pill-btn primary');
  confirmBtn.type = 'button';
  confirmBtn.id = 'lockAsDailyToolBtn';
  confirmBtn.setAttribute('data-testid', 'lock-as-daily-tool-btn');
  confirmBtn.disabled = !evalPassed || nav.consumerLockMode === 'locked_consumer';
  confirmBtn.addEventListener('click', async () => {
    if (!evalPassed) return;
    const nextVer = asset?.draftVersion || 'v2.2';
    const sliceId = asset?.assetId || getScenarioKey() || 'primary-slice';
    const nextRelId = `rel-${sliceId}-${nextVer}`;
    try {
      if (asset?.hasDraft) {
        await callV1ApiWithFallback(
          fetchV1WithCsrf,
          '/api/studio/releases/promote-draft',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
            body: JSON.stringify({
              sliceId,
              releaseId: nextRelId,
              nextVersionLabel: nextVer,
              csrfToken: state.csrfToken || null,
            }),
          },
          null,
        );
      } else {
        await callV1ApiWithFallback(
          fetchV1WithCsrf,
          '/api/studio/releases/promote',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
            body: JSON.stringify({
              sliceId,
              releaseId: nextRelId,
              csrfToken: state.csrfToken || null,
            }),
          },
          null,
        );
      }
      promoteAssetDraftRelease(v8.dualTrackAssets, asset?.assetId);
      v8.publishPopoverOpen = false;
      await flushUiStateSave();
      showStudioToast(`已正式发布 ${nextVer}！左侧资产列表已收口为绿标 ${nextVer}`, { tone: 'emerald' });
      renderTriView();
    } catch (err) {
      if (asset) asset.evalPassed = false;
      showStudioToast(`发布失败：${err?.message || '请先完成服务端验证门禁'}`, { tone: 'warn' });
      renderTriView();
    }
  });

  pop.append(lamps, confirmBtn);
}

function renderProjectContextChrome() {
  const nav = state.navState;
  const v8 = ensureV8State();
  const strip = document.getElementById('projectContextStrip');
  const breadcrumb = document.getElementById('projectStageBreadcrumb');
  const pubPill = document.getElementById('publishedStatusPill');
  const trackSw = document.getElementById('assetTrackSwitcher');
  const tabPub = document.getElementById('trackTabPublishedBtn');
  const tabDraft = document.getElementById('trackTabDraftBtn');
  const startIterBtn = document.getElementById('startNextIterationBtn');
  const discardDraftBtn = document.getElementById('discardIterationDraftBtn');
  const vgBadge = document.getElementById('vocabularyGuardBadge');
  const densityGuidedBtn = document.getElementById('densityGuidedBtn');
  const densityWorkbenchBtn = document.getElementById('densityWorkbenchBtn');
  const roleBtn = document.getElementById('rolePreviewToggle');
  const canvasToggleBtn = document.getElementById('rightCanvasToggleBtn');
  const evalBtn = document.getElementById('runRedlineGateBtn');
  const pubGateBtn = document.getElementById('publishGateTriggerBtn');
  const directorPop = document.getElementById('protoDirectorPopover');

  if (!strip || !nav) return;

  const isColleague = nav.entryRole === 'colleague' || nav.previewRole === 'colleague';
  const showStrip = !isCleanShellActive() && nav.activeScreen === 'project' && nav.activeScenario !== 'classic_wizard';
  strip.classList.toggle('hidden', !showStrip);
  if (directorPop) {
    const showProto = Boolean(isDemoMode && !isColleague && !nav.isEmbed);
    directorPop.hidden = !showProto;
    directorPop.classList.toggle('hidden', !showProto);
  }

  const asset = getActiveAsset();
  const isAssetScenario = nav.activeScenario === 'itsm' || nav.activeScenario === 'itsm_revision' || nav.activeScenario === 'travel';
  const hasDraft = Boolean(asset?.hasDraft);

  if (breadcrumb) {
    breadcrumb.replaceChildren(
      el('span', asset && isAssetScenario ? asset.title : '当前构建工作台', 'badge badge-blue'),
    );
  }

  // Situation A vs B
  if (pubPill) {
    const showSitA = !isColleague && isAssetScenario && !hasDraft;
    pubPill.classList.toggle('hidden', !showSitA);
    if (showSitA) {
      pubPill.textContent = `线上正式版 ${asset.publishedVersion} 运行中（同事使用不受影响）`;
    }
  }
  if (startIterBtn) {
    const showStart = !isColleague && isAssetScenario && !hasDraft;
    startIterBtn.classList.toggle('hidden', !showStart);
    if (showStart) {
      const m = /^v(\d+)\.(\d+)$/i.exec(asset?.publishedVersion || 'v2.1');
      const nextVer = m ? `v${m[1]}.${Number(m[2]) + 1}` : 'v2.2';
      startIterBtn.textContent = `继续迭代 (开启 ${nextVer} 草稿) ->`;
    }
  }
  if (trackSw) {
    const showSw = !isColleague && isAssetScenario && hasDraft;
    trackSw.classList.toggle('hidden', !showSw);
    if (tabPub) tabPub.classList.toggle('active', asset?.activeTrack === 'published');
    if (tabDraft) tabDraft.classList.toggle('active', asset?.activeTrack !== 'published');
  }
  if (discardDraftBtn) {
    const showDisc = !isColleague && isAssetScenario && hasDraft;
    discardDraftBtn.classList.toggle('hidden', !showDisc);
  }

  // Right controls
  if (vgBadge) {
    const isPlain = isPlainLanguageMode(nav);
    vgBadge.textContent = isPlain ? '纯净词表' : '制作人';
    vgBadge.className = `badge ${isPlain ? 'badge-green' : 'badge-blue'}`;
  }
  if (densityGuidedBtn && densityWorkbenchBtn) {
    densityGuidedBtn.classList.toggle('active', nav.densityMode !== 'workbench');
    densityWorkbenchBtn.classList.toggle('active', nav.densityMode === 'workbench');
    densityWorkbenchBtn.disabled = isColleague || nav.consumerLockMode === 'locked_consumer';
  }
  if (roleBtn) {
    const canToggleColleaguePreview = nav.entryRole !== 'colleague' && nav.consumerLockMode !== 'locked_consumer';
    roleBtn.hidden = !canToggleColleaguePreview;
    roleBtn.disabled = !canToggleColleaguePreview;
    roleBtn.textContent = (isColleague && canToggleColleaguePreview) ? '退出同事预览' : '预览同事视图';
  }
  if (canvasToggleBtn) {
    canvasToggleBtn.textContent = nav.rightCanvasOpen !== false ? '画布已开启' : '展开画布';
  }
  if (evalBtn) {
    evalBtn.classList.toggle('hidden', isColleague || !showStrip);
    evalBtn.textContent = asset?.evalPassed ? '回归验证已通过 ✓' : '运行验证';
  }
  if (pubGateBtn) {
    pubGateBtn.classList.toggle('hidden', isColleague || !showStrip);
    pubGateBtn.textContent = '发布';
  }

  renderPublishGateInline();
}

function renderHomeIntentLauncher(host) {
  const nav = state.navState;
  const v8 = ensureV8State();
  host.replaceChildren();

  const hero = el('div', null, 'launcher-hero');
  hero.append(
    el('h1', '今天想构建或核对什么任务？'),
    el('p', '直接用大白话描述目标并附带规范或材料，系统自动为您隔离保护工作副本。', 'st-muted-xs'),
  );
  host.append(hero);

  const hasRealEcosystem = state.repos.length > 1 || (state.repos[0]?.nodeCount || 0) > 5;
  const isCodeSpecLauncher = v8.launcherAttachment === 'code_spec';
  const isColleagueOrLocked = nav.entryRole === 'colleague'
    || nav.previewRole === 'colleague'
    || nav.consumerLockMode === 'locked_consumer';
  if (hasRealEcosystem && !isCodeSpecLauncher && !isColleagueOrLocked && state.repos.length > 0) {
    const primaryReal = state.repos.find(r => r.id === state.repoId) || state.repos[0];
    const realBar = el('div', null, 'slim-banner real-launcher-bar');
    realBar.setAttribute('data-testid', 'launcher-real-repo-bar');
    realBar.append(
      el('span', `已发现 ${state.repos.length} 个本地真实项目（当前：${sanitizeSidebarLabel(primaryReal?.displayName || primaryReal?.name || '本地工作区')}）`, 'st-muted-xs'),
      (() => {
        const g = el('div', null, 'st-focus-title-row');
        const openBtn = el('button', '打开真实项目全景画布 ->', 'pill-btn outlined');
        openBtn.type = 'button';
        openBtn.setAttribute('data-testid', 'launcher-open-real-repo-btn');
        openBtn.addEventListener('click', () => {
          if (primaryReal) void openRealProjectInStudio(primaryReal.id);
        });
        const dirBtn = el('button', '＋ 打开本地目录', 'pill-btn outlined');
        dirBtn.type = 'button';
        dirBtn.disabled = nav.consumerLockMode === 'locked_consumer';
        dirBtn.addEventListener('click', () => openAddRepoModal({ allowUnconfigured: true }));
        g.append(openBtn, dirBtn);
        return g;
      })(),
    );
    host.append(realBar);
  }

  if (!v8.launcherResumeDismissed) {
    const resumeBar = el('div', null, 'slim-banner');
    resumeBar.setAttribute('data-testid', 'launcher-resume-banner');
    resumeBar.id = 'launcherResumeBanner';
    resumeBar.append(
      el('span', '继续上次草稿：ITSM 月度工单聚类核对 (v1.5 修订工作台)', 'st-muted-xs'),
      (() => {
        const g = el('div', null, 'st-focus-title-row');
        const go = el('button', '继续迭代 ->', 'pill-btn outlined');
        go.type = 'button';
        go.setAttribute('data-testid', 'launcher-resume-btn');
        go.addEventListener('click', () => {
          v8.selectedAssetId = 'itsm';
          nav.activeScenario = 'itsm';
          nav.activeScreen = 'project';
          switchTriViewAndRender('wizard');
        });
        const dis = el('button', '收起', 'pill-btn');
        dis.type = 'button';
        dis.setAttribute('data-testid', 'launcher-resume-dismiss-btn');
        dis.addEventListener('click', () => {
          v8.launcherResumeDismissed = true;
          renderFocusView();
        });
        g.append(go, dis);
        return g;
      })(),
    );
    host.append(resumeBar);
  }

  const starterOuter = el('div', null, 'bezel-outer');
  starterOuter.id = 'scratchStarterCard';
  starterOuter.setAttribute('data-testid', 'scratch-starter-card');
  const starterInner = el('div', null, 'bezel-inner');

  const ta = el('textarea', null, 'launcher-textarea');
  ta.id = 'st-focus-chat-input';
  ta.setAttribute('data-testid', 'wizard-rule-instruction-input');
  ta.placeholder = '描述想新建的自动化工具、代码审查规则或业务检查口径；支持按需挂入规范文档或项目目录...';
  ta.value = v8.launcherDraftText || '';
  ta.addEventListener('input', () => { v8.launcherDraftText = ta.value; });
  starterInner.append(ta);

  // Attached file chips (with clickable × removal)
  const attBar = el('div', null, 'launcher-attachment-bar');
  attBar.setAttribute('data-testid', 'launcher-attachment-bar');
  for (const chipFile of v8.launcherAttachedFiles) {
    const ch = el('span', null, 'attach-chip');
    const rmBtn = el('button', '×', 'attach-chip-remove');
    rmBtn.type = 'button';
    rmBtn.setAttribute('data-testid', `launcher-chip-remove-${chipFile.id}`);
    rmBtn.setAttribute('aria-label', `移除 ${chipFile.name}`);
    rmBtn.addEventListener('click', () => {
      v8.launcherAttachedFiles = v8.launcherAttachedFiles.filter(f => f.id !== chipFile.id);
      if (v8.launcherAttachedFiles.length === 0) v8.launcherAttachment = null;
      renderFocusView();
    });
    ch.append(el('span', chipFile.name), rmBtn);
    attBar.append(ch);
  }
  starterInner.append(attBar);

  // Only show probe card when Excel quote sample is explicitly mounted (NEVER in code_spec!)
  if (v8.launcherAttachment === 'excel_quote') {
    const probeOuter = el('div', null, 'bezel-outer');
    probeOuter.setAttribute('data-testid', 'scratch-sheet-probe-card');
    probeOuter.id = 'scratchSheetProbeCard';
    const probeInner = el('div', null, 'bezel-inner');
    const row = el('div', null, 'st-focus-card-head');
    const sel = el('select', null, 'pill-btn');
    sel.setAttribute('data-testid', 'scratch-sheet-select');
    for (const sn of ['报价主表', '供应商明细表']) {
      const op = el('option', sn);
      op.value = sn;
      sel.append(op);
    }
    const replaceBtn = el('button', '换表', 'pill-btn');
    replaceBtn.type = 'button';
    replaceBtn.setAttribute('data-testid', 'scratch-replace-sheet-btn');
    row.append(sel, replaceBtn);

    const confRow = el('div', null, 'st-focus-title-row');
    const mkConf = (colKey, tid, lbl) => {
      const l = el('label', null, 'st-focus-title-row');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = Boolean(v8.launcherQuoteProbe.confidentialCols[colKey]);
      cb.setAttribute('data-testid', tid);
      cb.addEventListener('change', () => { v8.launcherQuoteProbe.confidentialCols[colKey] = Boolean(cb.checked); });
      l.append(cb, el('span', lbl, 'st-muted-xs'));
      return l;
    };
    confRow.append(
      mkConf('price', 'scratch-sensitive-col-price', '进货底价脱敏'),
      mkConf('idcard', 'scratch-sensitive-col-idcard', '联系人证件号掩码'),
    );
    const extraDet = el('details', null);
    extraDet.setAttribute('data-testid', 'scratch-extra-columns-details');
    extraDet.append(el('summary', '其余非保密字段共 14 项'));
    probeInner.append(row, confRow, extraDet);
    probeOuter.append(probeInner);
    starterInner.append(probeOuter);
  }

  const footRow = el('div', null, 'st-focus-cta-bar');
  const leftTools = el('div', null, 'st-focus-title-row');
  const pickBtn = el('button', '＋ 添加目录或文件', 'pill-btn outlined');
  pickBtn.type = 'button';
  pickBtn.setAttribute('data-testid', 'scratch-pick-local-file-btn');
  pickBtn.addEventListener('click', () => {
    v8.launcherAttachedFiles = [{ id: 'custom-dir', name: '本地工作目录 (已索引)' }];
    renderFocusView();
  });

  const isCodeSpec = v8.launcherAttachment === 'code_spec';
  const isExcelQuote = v8.launcherAttachment === 'excel_quote';

  if (!isExcelQuote) {
    const loadCodeBtn = el('button', '挂载代码规范样例', 'pill-btn');
    loadCodeBtn.type = 'button';
    loadCodeBtn.id = 'scratchLoadCodeSpecBtn';
    loadCodeBtn.setAttribute('data-testid', 'scratch-load-code-spec-btn');
    loadCodeBtn.addEventListener('click', () => {
      v8.launcherAttachment = 'code_spec';
      v8.launcherAttachedFiles = [
        { id: 'glaf4-spec', name: 'GLAF4代码安全审查规范.md' },
        { id: 'java-auth', name: 'UserAuthService.java' },
      ];
      if (!v8.launcherDraftText) {
        v8.launcherDraftText = '基于 GLAF4 规范核查认证过滤与空口令放行漏洞';
      }
      renderFocusView();
    });
    leftTools.append(loadCodeBtn);
  }

  // TC-013 硬门禁：挂入代码规范后严格隐藏报价表样例按钮且 launcher 内零「表格/空值/敏感列/Excel」文本
  if (!isCodeSpec) {
    const loadQuoteBtn = el('button', '挂载含敏感列报价表样例', 'pill-btn');
    loadQuoteBtn.type = 'button';
    loadQuoteBtn.id = 'scratchLoadSampleBtn';
    loadQuoteBtn.setAttribute('data-testid', 'scratch-load-sample-btn');
    loadQuoteBtn.addEventListener('click', () => {
      v8.launcherAttachment = 'excel_quote';
      v8.launcherAttachedFiles = [{ id: 'quote-xlsx', name: '2026Q4供应商报价清单.xlsx' }];
      if (!v8.launcherDraftText) {
        v8.launcherDraftText = '核对供应商报价超限项，并隔离保护底价列';
      }
      renderFocusView();
    });
    leftTools.append(loadQuoteBtn);
  }

  if (v8.launcherDraftText) {
    const clrBtn = el('button', '清空', 'pill-btn');
    clrBtn.type = 'button';
    clrBtn.setAttribute('data-testid', 'scratch-clear-rule-btn');
    clrBtn.addEventListener('click', () => {
      v8.launcherDraftText = '';
      renderFocusView();
    });
    leftTools.append(clrBtn);
  }
  leftTools.prepend(pickBtn);

  const expandBtn = el('button', '开始构建 ->', 'pill-btn primary');
  expandBtn.type = 'button';
  expandBtn.id = 'scratchExpandWorkbenchBtn';
  expandBtn.setAttribute('data-testid', 'scratch-expand-workbench-btn');
  expandBtn.addEventListener('click', () => {
    nav.activeScreen = 'project';
    nav.activeScenario = v8.launcherAttachment === 'code_spec'
      ? 'code_review'
      : (v8.launcherAttachment === 'excel_quote' ? 'scratch_quote' : 'scratch_blank');
    if (v8.launcherDraftText) {
      const scKey = getScenarioKey();
      const turns = getScenarioTurns(scKey);
      if (!turns.some(t => t.text === v8.launcherDraftText)) {
        turns.push({ id: `u-${Date.now()}`, role: 'user', text: v8.launcherDraftText });
      }
    }
    switchTriViewAndRender('wizard');
  });
  footRow.append(leftTools, expandBtn);
  starterInner.append(footRow);
  starterOuter.append(starterInner);
  host.append(starterOuter);

  // Three secondary outlined cards
  const grid3 = el('div', null, 'launcher-grid-3');
  const mkCard = (tid, title, desc, onClick, selected = false) => {
    const bo = el('div', null, 'bezel-outer');
    const bi = el('div', null, `bezel-inner launcher-card${selected ? ' selected-card' : ''}`);
    bi.setAttribute('role', 'button');
    bi.setAttribute('tabindex', '0');
    bi.setAttribute('data-testid', tid);
    bi.append(el('strong', title), el('div', desc, 'st-muted-xs'));
    bi.addEventListener('click', onClick);
    bo.append(bi);
    return bo;
  };
  grid3.append(
    mkCard('launcher-card-scratch', '从零构建专属能力', '挂入代码仓、规范或文档即刻开始试做与验证', () => expandBtn.click()),
    mkCard('launcher-card-handoff', '承接外部助手交接包', '无缝接力 WorkBuddy / Claude Code / Codex / Kimi 上下文', () => {
      v8.handoffData = { id: 'demo-handoff', fromHost: 'workbuddy', title: 'ITSM 交接清单' };
      v8.handoffIncorporated = false;
      v8.selectedAssetId = 'itsm';
      nav.activeScenario = 'itsm';
      nav.activeScreen = 'project';
      switchTriViewAndRender('wizard');
    }),
    mkCard('launcher-card-daily', '直接运行已发布工具', '使用同事已验收的正式版本开展日常业务', () => {
      v8.launcherDailyExpanded = !v8.launcherDailyExpanded;
      renderFocusView();
    }, v8.launcherDailyExpanded),
  );
  host.append(grid3);

  const dailyPanel = el('div', null, `bezel-outer${v8.launcherDailyExpanded ? '' : ' hidden'}`);
  dailyPanel.setAttribute('data-testid', 'launcher-daily-tools-panel');
  const dInner = el('div', null, 'bezel-inner st-focus-title-row');
  for (const a of v8.dualTrackAssets) {
    const tBtn = el('button', `${a.title} (${a.publishedVersion})`, 'pill-btn outlined');
    tBtn.type = 'button';
    tBtn.setAttribute('data-testid', `launcher-daily-tool-${a.toolId}`);
    tBtn.addEventListener('click', () => {
      v8.selectedAssetId = a.assetId;
      v8.dailyToolExplicitLaunch = true;
      switchTriViewAndRender('run');
    });
    dInner.append(tBtn);
  }
  dailyPanel.append(dInner);
  host.append(dailyPanel);
}

function renderRightPaneCanvas(host) {
  const nav = state.navState;
  const v8 = ensureV8State();
  const scKey = getScenarioKey();
  const isCodeOrBlank = scKey === 'code_review' || scKey === 'scratch_blank';
  const curTab = isCodeOrBlank && nav.rightTab === 'grid' ? 'report' : (nav.rightTab || 'report');
  nav.rightTab = curTab;

  const pane = el('aside', null, 'pane-col bezel-outer');
  pane.setAttribute('data-testid', 'workbench-right-pane');
  const inner = el('div', null, 'bezel-inner');

  const tabsRow = el('div', null, 'st-focus-title-row');
  const mkTab = (tid, key, label, extraBadge = null) => {
    const b = el('button', null, `pill-btn${curTab === key ? ' active' : ''}`);
    b.type = 'button';
    b.setAttribute('data-testid', tid);
    b.append(el('span', label));
    if (extraBadge) b.append(extraBadge);
    b.addEventListener('click', () => {
      nav.rightTab = key;
      if (key === 'grid' && v8.wideGridRows.length === 0) {
        void loadWideGridPageData(false).then(() => renderTriView());
      } else {
        renderTriView();
      }
    });
    return b;
  };

  tabsRow.append(
    mkTab('right-pane-tab-report', 'report', scKey === 'itsm' ? 'Cluster 125 看板' : '产物预览'),
  );
  if (!isCodeOrBlank) {
    tabsRow.append(mkTab('right-pane-tab-grid', 'grid', '数据与样本'));
  }
  tabsRow.append(mkTab('right-pane-tab-diff', 'diff', '代码与规则变更'));

  // 红点告警仅在 studio 场景下呈现
  const studioAlertBadge = scKey === 'studio' ? el('span', '2 告警', 'badge badge-red') : null;
  const ovTabBtn = el('button', null, 'pill-btn');
  ovTabBtn.type = 'button';
  ovTabBtn.setAttribute('data-testid', 'right-pane-tab-overview');
  ovTabBtn.append(el('span', '任务与子会话'));
  if (studioAlertBadge) ovTabBtn.append(studioAlertBadge);
  ovTabBtn.addEventListener('click', () => {
    nav.activeScenario = 'studio';
    switchTriViewAndRender('overview');
  });
  tabsRow.append(ovTabBtn);
  inner.append(tabsRow);

  const body = el('div', null, 'st-focus-stack');
  body.style.marginTop = '10px';

  if (curTab === 'report') {
    const searchInp = el('input', null, 'st-input');
    searchInp.type = 'search';
    searchInp.setAttribute('data-testid', 'report-search-input');
    searchInp.placeholder = scKey === 'itsm' ? '筛选 Cluster 125 工单（如 #08412 / VPN）…' : '筛选命中项或规则样本…';
    searchInp.value = v8.rightSearchQuery || '';
    const sampleListHost = el('div', null, 'st-focus-stack');

    const sampleItems = scKey === 'itsm'
      ? [
          { id: '#08412', title: '工单 #08412 | VPN 网关断开误归入硬件维修', note: '应归入：网络与 VPN 异常' },
          { id: '#08488', title: '工单 #08488 | 无线接入超时缺失位置标签', note: '应归入：待补充设备编码' },
          { id: '#08503', title: '工单 #08503 | 同事退回 #RET-202607-01 样本', note: '待发布 v1.5' },
        ]
      : (scKey === 'travel'
        ? v8.travelEvals
        : [
            { id: 'SEC-01', title: 'UserAuthService.java:42 空口令直接返回 allow', note: 'GLAF4 规范高危拦截' },
          ]);

    const renderSampleCards = () => {
      sampleListHost.replaceChildren();
      const q = (v8.rightSearchQuery || '').trim().toLowerCase();
      const filtered = sampleItems.filter(x => !q || `${x.id} ${x.title}`.toLowerCase().includes(q));
      const firstUnpinned = filtered.find(x => !v8.pinnedSamples.includes(x.id));
      const firstPinned = filtered.find(x => v8.pinnedSamples.includes(x.id));

      for (const item of filtered) {
        const card = el('div', null, `st-focus-subpanel${v8.selectedSampleId === item.id ? ' is-selected' : ''}`);
        const cleanId = String(item.id).replace(/^#/, '');
        card.setAttribute('data-testid', `report-sample-card-${cleanId}`);
        const isPinned = v8.pinnedSamples.includes(item.id);
        const top = el('div', null, 'st-focus-card-head');
        top.append(el('strong', item.title));
        if (item.verdict) {
          const asset = getActiveAsset();
          const showNewCovered = item.coveredAfterEval && asset?.evalPassed;
          top.append(el('span', showNewCovered ? '新规已覆盖' : item.verdict, `badge ${showNewCovered || item.tone === 'green' ? 'badge-green' : 'badge-yellow'}`));
        }
        card.append(top, el('div', item.note || '', 'st-muted-xs'));

        const targetSliceId = (scKey === 'itsm' || scKey === 'travel')
          ? scKey
          : (scKey === 'code_review' ? 'code-review' : (getActiveAsset()?.assetId || 'primary-slice'));
        const actRow = el('div', null, 'st-focus-title-row');
        if (isPinned) {
          actRow.append(el('span', `已加入永久回归用例 (#${v8.pinnedSamples.indexOf(item.id) + 1})`, 'badge badge-green'));
          const undoBtn = el('button', '撤回此条', 'pill-btn');
          undoBtn.type = 'button';
          const isPrimaryUndo = item.id === v8.selectedSampleId || (!v8.pinnedSamples.includes(v8.selectedSampleId) && firstPinned?.id === item.id);
          undoBtn.setAttribute('data-testid', isPrimaryUndo ? 'undo-sample-gate-btn' : `undo-sample-gate-btn-${cleanId}`);
          undoBtn.setAttribute('data-sample-id', item.id);
          undoBtn.addEventListener('click', async () => {
            const unpinRes = await callV1ApiWithFallback(
              fetchV1WithCsrf,
              '/api/studio/blind-eval/unpin-sample',
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
                body: JSON.stringify({
                  sliceId: targetSliceId,
                  sampleId: item.id,
                  csrfToken: state.csrfToken || null,
                }),
              },
              null,
            );
            v8.pinnedSamples = v8.pinnedSamples.filter(id => id !== item.id);
            const curAsset = getActiveAsset();
            if (curAsset && (curAsset.assetId === targetSliceId || targetSliceId === 'itsm' || targetSliceId === 'travel')) {
              curAsset.evalPassed = false;
            }
            if (state.navState?.wizardBySlice?.[targetSliceId]) {
              const targetSlice = state.navState.wizardBySlice[targetSliceId];
              targetSlice.evalPassed = false;
              targetSlice.blindTested = false;
              if (Array.isArray(unpinRes?.data?.blindEvalItems)) {
                targetSlice.blindEvalItems = unpinRes.data.blindEvalItems;
              } else if (Array.isArray(targetSlice.blindEvalItems)) {
                targetSlice.blindEvalItems = targetSlice.blindEvalItems.filter(x => x?.sampleId !== item.id);
              }
              if (unpinRes?.data && 'humanOracleDigest' in unpinRes.data) {
                targetSlice.humanOracleDigest = unpinRes.data.humanOracleDigest;
              }
            }
            renderTriView();
          });
          actRow.append(undoBtn);
        } else {
          const pinBtn = el('button', '加入回归验证并修正 (+1)', 'pill-btn primary');
          pinBtn.type = 'button';
          const isPrimaryPin = (v8.selectedSampleId === item.id && !v8.pinnedSamples.includes(item.id)) || ((!v8.selectedSampleId || v8.pinnedSamples.includes(v8.selectedSampleId)) && firstUnpinned?.id === item.id);
          pinBtn.setAttribute('data-testid', isPrimaryPin ? 'sample-send-and-gate-btn' : `sample-send-and-gate-btn-${cleanId}`);
          pinBtn.setAttribute('data-sample-id', item.id);
          pinBtn.addEventListener('click', async () => {
            v8.selectedSampleId = item.id;
            const pinRes = await callV1ApiWithFallback(
              fetchV1WithCsrf,
              '/api/studio/blind-eval/pin-sample',
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
                body: JSON.stringify({
                  sliceId: targetSliceId,
                  sampleId: item.id,
                  anchor: `#row_id=${cleanId}|sheet=工单全量表|col=分类`,
                  title: item.title,
                  originalExcerpt: `${item.id} ${item.title} ${item.note || ''}`.trim(),
                  expectedVerdict: 'block',
                  isPermanentRegressionGate: true,
                  csrfToken: state.csrfToken || null,
                }),
              },
              null,
            );
            if (!v8.pinnedSamples.includes(item.id)) v8.pinnedSamples.push(item.id);
            const curAsset = getActiveAsset();
            if (curAsset && (curAsset.assetId === targetSliceId || targetSliceId === 'itsm' || targetSliceId === 'travel')) {
              curAsset.evalPassed = false;
            }
            if (state.navState?.wizardBySlice?.[targetSliceId]) {
              const targetSlice = state.navState.wizardBySlice[targetSliceId];
              targetSlice.evalPassed = false;
              targetSlice.blindTested = false;
              if (Array.isArray(pinRes?.data?.blindEvalItems)) {
                targetSlice.blindEvalItems = pinRes.data.blindEvalItems;
              }
              if (pinRes?.data?.humanOracleDigest) {
                targetSlice.humanOracleDigest = pinRes.data.humanOracleDigest;
              }
            }
            renderTriView();
          });
          actRow.append(pinBtn);
        }
        card.append(actRow);
        sampleListHost.append(card);
      }
    };

    searchInp.addEventListener('input', () => {
      v8.rightSearchQuery = searchInp.value;
      renderSampleCards();
    });
    renderSampleCards();
    body.append(searchInp, sampleListHost);
  } else if (curTab === 'grid') {
    const gridPack = v8.uiPacks['studio-pack-data-workbench'];
    const isGridReady = Boolean(gridPack?.installed && gridPack?.enabled);
    const bar = el('div', null, `inline-pack-bar${isGridReady ? ' ready' : ''}`);
    bar.style.height = '36px';
    if (isGridReady) {
      bar.setAttribute('data-testid', 'inline-pack-enabled-bar-studio-pack-data-workbench');
      bar.append(el('span', '已启用 大数据虚拟表格包 (MIT)，69 列虚拟分页与跳末行就绪', 'inline-pack-desc'));
    } else {
      bar.setAttribute('data-testid', 'inline-pack-enable-bar-studio-pack-data-workbench');
      bar.append(el('span', '大数据虚拟表格包 | MIT | 69 列双向虚拟滚动', 'inline-pack-desc'));
      const enBtn = el('button', '就地启用', 'pill-btn primary inline-pack-btn');
      enBtn.type = 'button';
      enBtn.setAttribute('data-testid', 'inline-pack-enable-btn-studio-pack-data-workbench');
      enBtn.addEventListener('click', () => { void handleInstallOrEnablePack('studio-pack-data-workbench'); });
      bar.append(enBtn);
    }
    body.append(bar);

    const gridTools = el('div', null, 'st-focus-title-row');
    const gSearch = el('input', null, 'st-input');
    gSearch.type = 'search';
    gSearch.setAttribute('data-testid', 'grid-search-input');
    gSearch.placeholder = '按行号或工单编号过滤 69 列宽表…';
    gSearch.value = v8.rightSearchQuery || '';
    const jumpLastBtn = el('button', v8.wideGridJumpedToEnd ? '返回首屏' : '跳至末行 #21,328 核验', 'pill-btn outlined');
    jumpLastBtn.type = 'button';
    jumpLastBtn.setAttribute('data-testid', 'grid-jump-last-row-btn');
    jumpLastBtn.addEventListener('click', async () => {
      await loadWideGridPageData(!v8.wideGridJumpedToEnd);
      renderTriView();
    });
    gridTools.append(gSearch, jumpLastBtn);
    body.append(gridTools);

    if (v8.wideGridRows.length === 0) {
      v8.wideGridRows = [
        { rowIndex: 1, ticketId: '#00001', cluster: 'Cluster 101', category: '账号权限申请', extraCols: '69 列样本字段 | row 1' },
        { rowIndex: 8412, ticketId: '#08412', cluster: 'Cluster 125 (待复核)', category: '网络与 VPN 异常', extraCols: '69 列样本字段 | row 8412' },
      ];
    }
    const vp = el('div', null, 'vgrid-wrap');
    vp.setAttribute('data-testid', 'ag-grid-virtual-viewport');
    const colSearchInfo = el('div', null, 'st-muted-xs');
    colSearchInfo.setAttribute('data-testid', 'grid-column-search-summary');
    const tbl = el('table', null, 'vgrid-table');
    const thead = el('thead');
    const hr = el('tr');
    const headerLabels = (v8.wideGridColumns && v8.wideGridColumns.length >= 4)
      ? [
          '行号',
          v8.wideGridColumns[0]?.headerName || '编号',
          v8.wideGridColumns[1]?.headerName || '分组',
          v8.wideGridColumns[2]?.headerName || '分类',
          `扩展列 (共 ${v8.wideGridTotalCols || 69} 列)`,
        ]
      : ['行号', '编号', '分组', '分类', `扩展列 (共 ${v8.wideGridTotalCols || 69} 列)`];
    for (const h of headerLabels) hr.append(el('th', h));
    thead.append(hr);
    const tbody = el('tbody');
    const renderGridRows = () => {
      tbody.replaceChildren();
      const q = (v8.rightSearchQuery || '').trim().toLowerCase();
      const matchedCols = q && Array.isArray(v8.wideGridColumns)
        ? v8.wideGridColumns.filter(c => String(c.headerName || c.colLetter || '').toLowerCase().includes(q))
        : [];
      colSearchInfo.textContent = q && matchedCols.length > 0
        ? `命中列 (${matchedCols.length}/${v8.wideGridTotalCols || 69})：${matchedCols.slice(0, 6).map(c => `${c.colLetter}:${c.headerName}`).join('、')}`
        : `总规模：${Number(v8.wideGridTotalRows || 21328).toLocaleString()} 行 × ${v8.wideGridTotalCols || 69} 列`;
      const rowMatchedCols = matchedCols.length > 0 && !v8.wideGridRows.some(r => `${r.rowIndex} ${r.ticketId} ${r.cluster} ${r.category} ${(r.cells || []).join(' ')}`.toLowerCase().includes(q));
      const visibleRows = v8.wideGridRows.filter(r => !q || rowMatchedCols || `${r.rowIndex} ${r.ticketId} ${r.cluster} ${r.category} ${r.extraCols || ''} ${(r.cells || []).join(' ')}`.toLowerCase().includes(q));
      for (const row of visibleRows) {
        const tr = el('tr');
        tr.append(
          el('td', `#${Number(row.rowIndex).toLocaleString()}`),
          el('td', row.ticketId),
          el('td', row.cluster),
          el('td', row.category),
          el('td', row.extraCols),
        );
        tbody.append(tr);
      }
    };
    gSearch.addEventListener('input', () => {
      v8.rightSearchQuery = gSearch.value;
      renderGridRows();
    });
    renderGridRows();
    tbl.append(thead, tbody);
    vp.append(tbl);
    body.append(colSearchInfo, vp);
  } else {
    const diffCard = el('div', null, 'st-focus-subpanel');
    diffCard.append(
      el('strong', scKey === 'itsm' ? '建议补丁：cluster-125-rule.md (+6 / -1)' : '建议补丁：UserAuthService.java (+4 / -2)'),
      el('pre', '+ if (token == null || token.isBlank()) return AuthResult.reject("EMPTY_TOKEN");\n- if (token == null) return AuthResult.allowGuest();', 'st-code-block'),
    );
    body.append(diffCard);
  }

  inner.append(body);
  pane.append(inner);
  host.append(pane);
}

async function sendAcpChatMessage(customPrompt = null) {
  const nav = state.navState;
  const v8 = ensureV8State();
  const scKey = getScenarioKey();
  const text = String(customPrompt ?? v8.acpComposerText ?? '').trim();
  if (!text) return;

  const turns = getScenarioTurns(scKey);
  turns.push({ id: `u-${Date.now()}`, role: 'user', text });
  if (customPrompt === null) v8.acpComposerText = '';

  const assistantTurn = {
    id: `a-${Date.now()}`,
    role: 'assistant',
    thought: '正在检索项目上下文与规则边界…',
    thoughtSeconds: '0.4',
    tools: [{ name: 'analyze_context', target: scKey, status: 'running', duration: '0.1s' }],
    text: '',
    isStreaming: true,
    diffs: [],
  };
  turns.push(assistantTurn);
  if (v8.acpEventSource) {
    try { v8.acpEventSource.close(); } catch {}
    v8.acpEventSource = null;
  }
  const myStreamSeq = (v8.acpStreamSeq = (Number(v8.acpStreamSeq) || 0) + 1);
  v8.acpStreamingActive = true;
  v8.acpActiveRunId = null;
  v8.acpMentionsOpen = false;
  renderTriView();

  const abortBtn = document.querySelector('[data-testid="acp-abort-btn"]');
  if (abortBtn) {
    abortBtn.classList.remove('hidden');
    abortBtn.hidden = false;
    abortBtn.disabled = false;
  }

  const sendPromise = callV1ApiWithFallback(
    fetchV1WithCsrf,
    '/api/studio/explore/send',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
      body: JSON.stringify({ sessionId: scKey, prompt: text, csrfToken: state.csrfToken || null }),
    },
    () => ({ ok: true, usedFallback: true, sessionId: scKey, runId: `local-${Date.now()}` }),
  ).catch(() => ({ data: { ok: true, usedFallback: true, runId: `local-${Date.now()}` } }));
  v8.acpPendingSendPromise = sendPromise;
  const started = await sendPromise;
  if (v8.acpPendingSendPromise === sendPromise) v8.acpPendingSendPromise = null;

  v8.acpActiveRunId = started.data?.runId || null;
  v8.acpActiveSessionId = started.data?.sessionId || scKey;
  assistantTurn.serverSessionId = started.data?.sessionId || scKey;
  if (Number.isInteger(started.data?.turnIndex)) {
    assistantTurn.serverTurnIndex = started.data.turnIndex;
  }
  if (!v8.acpStreamingActive || v8.acpStreamSeq !== myStreamSeq) {
    return;
  }

  const syncAbortButtonIdle = () => {
    const btn = document.querySelector('[data-testid="acp-abort-btn"]');
    if (btn) {
      btn.hidden = true;
      btn.disabled = true;
      btn.classList.add('hidden');
    }
  };
  const syncTurnToolsInPlace = () => {
    const tHost = document.querySelector(`[data-turn-tools="${assistantTurn.id}"]`);
    if (!tHost) return;
    tHost.replaceChildren();
    for (const tl of assistantTurn.tools) {
      tHost.append(el('span', `${tl.name} (${tl.target}) | ${tl.status}`, 'st-tool-pill'));
    }
  };
  const syncTurnThoughtInPlace = () => {
    const thBody = document.querySelector(`[data-turn-thought-body="${assistantTurn.id}"]`);
    if (thBody) thBody.textContent = assistantTurn.thought || '';
  };
  const syncTurnDiffChipsInPlace = () => {
    const fHost = document.querySelector(`[data-turn-foot="${assistantTurn.id}"]`);
    if (!fHost) return;
    for (const df of assistantTurn.diffs) {
      if (fHost.querySelector(`[data-testid="acp-diff-chip-${df.fileId}"]`)) continue;
      const dChip = el('button', null, 'diff-chip tabular');
      dChip.type = 'button';
      dChip.setAttribute('data-testid', `acp-diff-chip-${df.fileId}`);
      dChip.append(
        el('span', `建议补丁: ${df.file}`),
        el('span', `+${df.added}`, 'diff-chip-add'),
        el('span', `-${df.removed}`, 'diff-chip-del'),
      );
      dChip.addEventListener('click', () => {
        nav.rightTab = 'diff';
        nav.rightCanvasOpen = true;
        renderTriView();
      });
      fHost.prepend(dChip);
    }
  };

  if (!started.data?.usedFallback && started.data?.streamUrl && typeof EventSource !== 'undefined') {
    const updateStreamingRenderer = isFinal => {
      const r = v8.turnRenderers.get(assistantTurn.id);
      if (r) r.update(assistantTurn.text, { isFinal });
    };
    const es = createResilientEventSource(started.data.streamUrl, {
      events: {
        thought_delta(ev) {
          try {
            const d = JSON.parse(ev.data || '{}');
            assistantTurn.thought = `${assistantTurn.thought}${d.delta || ''}`;
            syncTurnThoughtInPlace();
          } catch {}
        },
        message_delta(ev) {
          try {
            const d = JSON.parse(ev.data || '{}');
            assistantTurn.text = `${assistantTurn.text}${d.delta || ''}`;
            updateStreamingRenderer(false);
          } catch {}
        },
        tool_call(ev) {
          try {
            const d = JSON.parse(ev.data || '{}');
            assistantTurn.tools.push({ name: d.name || 'tool', target: d.target || '', status: 'running', duration: '0.1s' });
            syncTurnToolsInPlace();
          } catch {}
        },
        tool_call_update(ev) {
          try {
            const d = JSON.parse(ev.data || '{}');
            const last = assistantTurn.tools[assistantTurn.tools.length - 1];
            if (last) last.status = d.status || 'done';
            syncTurnToolsInPlace();
          } catch {}
        },
        file_diff(ev) {
          try {
            const d = JSON.parse(ev.data || '{}');
            assistantTurn.diffs.push({ fileId: d.fileId || 'patch', file: d.file || 'rule.md', added: d.added || 1, removed: d.removed || 0 });
            syncTurnDiffChipsInPlace();
          } catch {}
        },
        plan_update() {},
        turn_complete() {
          assistantTurn.isStreaming = false;
          assistantTurn.tools.forEach(t => { if (t.status === 'running') t.status = 'done'; });
          syncTurnToolsInPlace();
          syncTurnDiffChipsInPlace();
          updateStreamingRenderer(true);
          if (v8.acpStreamSeq === myStreamSeq) {
            if (v8.acpEventSource === es) v8.acpEventSource = null;
            v8.acpStreamingActive = false;
            syncAbortButtonIdle();
          }
        },
      },
      onReconnecting({ attempt, maxRetries }) {
        if (v8.acpStreamSeq !== myStreamSeq) return;
        showStudioToast(`探索流连接暂时中断，正在携断点自动续连（第 ${attempt}/${maxRetries} 次）…`, { tone: 'zinc', durationMs: 2200 });
      },
      onReconnected() {
        if (v8.acpStreamSeq !== myStreamSeq) return;
        showStudioToast('探索流已自动续连，继续接收内容', { tone: 'emerald', durationMs: 2000 });
      },
      onExhausted() {
        assistantTurn.isStreaming = false;
        updateStreamingRenderer(true);
        if (v8.acpStreamSeq === myStreamSeq) {
          if (v8.acpEventSource === es) v8.acpEventSource = null;
          v8.acpStreamingActive = false;
          syncAbortButtonIdle();
          showStudioToast('探索流断线重连已达上限，已保留已接收输出', { tone: 'warn' });
        }
      },
    });
    v8.acpEventSource = es;
    return;
  }

  // Fallback high-frequency local streaming (chunked incrementally with StreamingBlockRenderer)
  const fallbackChunks = [
    '已完成本轮指令分析，补充如下修订建议：\n\n',
    '```js\nfunction checkEntry(input) {\n',
    '  if (!input) return { ok: false, reason: "MISSING_INPUT" };\n',
    '  return { ok: true };\n}\n```\n\n已同步挂出差异补丁供右栏核验。',
  ];
  for (let i = 0; i < fallbackChunks.length; i += 1) {
    if (!v8.acpStreamingActive) break;
    assistantTurn.text += fallbackChunks[i];
    const r = v8.turnRenderers.get(assistantTurn.id);
    if (r) r.update(assistantTurn.text, { isFinal: false });
    await new Promise(resolve => setTimeout(resolve, 45));
  }
  assistantTurn.tools.forEach(t => { t.status = 'done'; });
  assistantTurn.diffs = [{ fileId: 'patch-1', file: 'rule-policy.mjs', added: 4, removed: 0 }];
  assistantTurn.isStreaming = false;
  v8.acpStreamingActive = false;
  const rFinal = v8.turnRenderers.get(assistantTurn.id);
  if (rFinal) rFinal.update(assistantTurn.text, { isFinal: true });
  syncTurnToolsInPlace();
  syncTurnDiffChipsInPlace();
  syncAbortButtonIdle();
  void nav;
}

async function runStreamingDemo() {
  await sendAcpChatMessage('演示 15-30 chunk/s 高频流式块冻结与 XSS 安全净化');
}

function renderV8Workbench(host) {
  const nav = state.navState;
  const v8 = ensureV8State();
  const scKey = getScenarioKey();
  const asset = getActiveAsset();
  const isPublishedTrack = (scKey === 'itsm' || scKey === 'travel') && asset?.activeTrack === 'published';

  // 在更新 #v8WorkbenchHost 前采集已有 #acpStreamContainer.scrollTop（误差 <= 2px）
  const prevStream = document.getElementById('acpStreamContainer');
  const prevScrollTop = prevStream ? prevStream.scrollTop : 0;

  host.replaceChildren();
  const outer = el('div', null, 'bezel-outer');
  outer.setAttribute('data-testid', 'deep-workbench-three-pane');

  const grid = el('div', null, `two-pane-grid${nav.rightCanvasOpen === false ? ' is-right-collapsed' : ''}`);
  const centerPane = el('section', null, 'pane-col bezel-inner');
  centerPane.setAttribute('data-testid', 'workbench-center-pane');

  // Optional handoff 4-card bench
  if (v8.handoffData && !v8.handoffIncorporated) {
    const hd = v8.handoffData;
    const rc = hd.reconciliationCards || null;
    const hostDisplay = normalizeAgentHost(hd.sourceHost || hd.fromHost);
    const handoffIdVal = hd.handoffId || hd.id;
    const bench = el('div', null, 'inline-context-card');
    bench.setAttribute('data-testid', 'handoff-four-card-bench');
    const bHead = el('div', null, 'st-focus-card-head');
    bHead.append(
      el('strong', `外部宿主交接核对卡 (${hostDisplay})`),
      (() => {
        const tg = el('button', v8.handoffExpanded ? '收起核对明细 ▴' : '展开核对脚本分拣与表结构 ▾', 'pill-btn outlined');
        tg.type = 'button';
        tg.setAttribute('data-testid', 'back-to-handoff-bench-btn');
        tg.addEventListener('click', () => { v8.handoffExpanded = !v8.handoffExpanded; renderTriView(); });
        return tg;
      })(),
    );
    bench.append(bHead);
    if (v8.handoffExpanded) {
      const cGrid = el('div', null, 'grid-2');
      const pCard = rc?.primaryVsDraftCard;
      const sCard = rc?.sheetHealthAndSurrogateCard;
      const dCard = rc?.deliveryAnchorsCard;
      const rCard = rc?.redlineLocksCard;
      const fmtScriptLabel = s => (typeof s === 'string' ? s : (s?.relPath || s?.name || s?.label || ''));
      const primaryScriptNames = (pCard?.primaryScripts || []).map(fmtScriptLabel).filter(Boolean);
      const draftScriptList = pCard?.draftScripts || pCard?.draftOrLegacyScripts || [];
      const pBody = pCard
        ? `主干：${primaryScriptNames.slice(0, 3).join('、') || pCard.summary || '已提取主干管线'}${draftScriptList.length ? ` | 隔离旧版：${draftScriptList.length} 份` : ''}`
        : '已从原生会话日志提取最近阶段边界';
      const wbList = Array.isArray(sCard?.workbooks) ? sCard.workbooks : [];
      const wbCount = Number.isFinite(sCard?.workbooksDetected) ? sCard.workbooksDetected : wbList.length;
      const wbNames = wbList.slice(0, 2).map(w => w?.fileName || w?.relPath).filter(Boolean).join('、');
      const sBody = sCard
        ? (sCard.summary || `${wbCount} 份数据表${wbNames ? `（${wbNames}）` : ''} | ${sCard.hasSensitiveWorkbooks ? '已识别敏感列并准备脱敏替身' : '脱敏替身与零消耗探针已就绪'}`)
        : '21,328 行 × 69 列（按流式分页读取）';
      const firstAnchor = (dCard?.anchors || [])[0];
      const dAnchorPath = dCard?.primaryDeliverablePath || firstAnchor?.relPath || firstAnchor?.path || '';
      const dBody = dCard
        ? `锚定交付物：${dAnchorPath || '部门核对工具 + 永久回归样本集'}`
        : '部门核对工具 + 永久回归样本集';
      const rBody = rCard
        ? `已锁定 ${(rCard.redlines || []).length} 条红线（${(rCard.redlines || []).slice(0, 2).map(x => x.text || x).join('；') || '不得跳过人工核验与底价脱敏'}）`
        : '不得跳过人工核验与底价脱敏边界';
      for (const [cid, title, body] of [
        ['handoff-card-pipeline', '① 流水线与交接来源', pBody],
        ['handoff-card-sheet-probe', '② 宽表与样本结构', sBody],
        ['handoff-card-deliverable', '③ 目标交付形态', dBody],
        ['handoff-card-redlines', '④ 已带入红线清单', rBody],
      ]) {
        const co = el('div', null, 'bezel-outer');
        const ci = el('div', null, 'bezel-inner');
        ci.setAttribute('data-testid', cid);
        ci.append(el('strong', title), el('div', body, 'st-muted-xs'));
        co.append(ci);
        cGrid.append(co);
      }
      bench.append(cGrid);
    }
    const bFoot = el('div', null, 'st-focus-title-row');
    const incBtn = el('button', '确认接入设置', 'pill-btn primary');
    incBtn.type = 'button';
    incBtn.setAttribute('data-testid', 'handoff-incorporate-btn');
    incBtn.addEventListener('click', async () => {
      await callV1ApiWithFallback(
        fetchV1WithCsrf,
        '/api/studio/handoff/incorporate',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({ handoffId: handoffIdVal, csrfToken: state.csrfToken || null }),
        },
        () => ({ ok: true, handoffStatus: 'incorporated' }),
      );
      v8.handoffIncorporated = true;
      showStudioToast('已完成外部助手交接导入，当前对话与画布无缝衔接', { tone: 'emerald' });
      renderTriView();
    });
    bFoot.append(incBtn);
    bench.append(bFoot);
    centerPane.append(bench);
  }

  // Situation A/B clean readiness notice (no fake user bubble!)
  if (isPublishedTrack) {
    centerPane.append(el('div', `当前浏览线上正式版 ${asset.publishedVersion} 只读快照；切回「迭代工作台」即可安全修订。`, 'slim-banner badge-green'));
  } else if (asset?.draftBaselineReadyNote && (scKey === 'itsm' || scKey === 'travel')) {
    centerPane.append(el('div', asset.draftBaselineReadyNote, 'slim-banner badge-blue'));
  }

  // Center pane header with abort button (hidden in idle!)
  const headBar = el('div', null, 'st-focus-card-head');
  headBar.append(el('strong', v8Plain(scKey === 'code_review' ? '智能协助对话（代码安全审查）' : '智能协助对话与修订')));
  const abortBtn = el('button', '停止生成', 'pill-btn badge-red');
  abortBtn.type = 'button';
  abortBtn.id = 'acpAbortBtn';
  abortBtn.setAttribute('data-testid', 'acp-abort-btn');
  abortBtn.hidden = !v8.acpStreamingActive;
  abortBtn.disabled = !v8.acpStreamingActive;
  if (!v8.acpStreamingActive) abortBtn.classList.add('hidden');
  abortBtn.addEventListener('click', async () => {
    v8.acpStreamingActive = false;
    if (v8.acpPendingSendPromise) {
      await v8.acpPendingSendPromise.catch(() => null);
    }
    if (v8.acpEventSource) {
      try { v8.acpEventSource.close(); } catch {}
      v8.acpEventSource = null;
    }
    await callV1ApiWithFallback(
      fetchV1WithCsrf,
      '/api/studio/explore/abort',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
        body: JSON.stringify({ sessionId: v8.acpActiveSessionId || scKey, runId: v8.acpActiveRunId, csrfToken: state.csrfToken || null }),
      },
      () => ({ ok: true, aborted: true, processGroupQuiescent: true }),
    );
    renderTriView();
  });
  headBar.append(abortBtn);
  centerPane.append(headBar);

  // Scrollable stream container
  const streamBox = el('div', null, 'acp-stream');
  streamBox.id = 'acpStreamContainer';
  streamBox.setAttribute('data-testid', 'acp-stream-container');
  v8.activeStreamContainerEl = streamBox;

  const turns = getScenarioTurns(scKey);
  let assistantSeq = 0;
  turns.forEach((turn, idx) => {
    const msgCard = el('div', null, `acp-msg${turn.role === 'user' ? ' is-user' : ''}`);
    msgCard.setAttribute('data-turn-id', turn.id);
    if (turn.role === 'user') {
      msgCard.append(el('strong', '您的要求'), el('div', turn.text || ''));
    } else {
      const assistantIdx = assistantSeq;
      assistantSeq += 1;
      const fold = el('details', null, 'st-thought-fold');
      const thoughtBody = el('div', turn.thought || '');
      thoughtBody.setAttribute('data-turn-thought-body', turn.id);
      fold.append(el('summary', `已思考 ${turn.thoughtSeconds || '0.5'}s`), thoughtBody);
      if (!turn.thought) fold.classList.add('hidden');
      msgCard.append(fold);

      const tRow = el('div', null, 'st-focus-title-row');
      tRow.setAttribute('data-turn-tools', turn.id);
      if (Array.isArray(turn.tools) && turn.tools.length > 0) {
        for (const tl of turn.tools) {
          tRow.append(el('span', `${tl.name} (${tl.target}) | ${tl.status}`, 'st-tool-pill'));
        }
      }
      msgCard.append(tRow);

      const mdHost = el('div', null, 'st-acp-md-body');
      let renderer = v8.turnRenderers.get(turn.id);
      if (!renderer || renderer.container !== mdHost) {
        renderer = new StreamingBlockRenderer(mdHost, {
          doc: document,
          turnId: turn.id,
          scrollContainer: streamBox,
          uiPacks: v8.uiPacks,
          onEnablePack: packId => handleInstallOrEnablePack(packId),
        });
        v8.turnRenderers.set(turn.id, renderer);
      } else {
        renderer.setUiPacks(v8.uiPacks);
      }
      renderer.update(turn.text || '', { isFinal: !turn.isStreaming });
      msgCard.append(mdHost);

      const footRow = el('div', null, 'st-focus-title-row');
      footRow.setAttribute('data-turn-foot', turn.id);
      if (Array.isArray(turn.diffs)) {
        for (const df of turn.diffs) {
          const dChip = el('button', null, 'diff-chip tabular');
          dChip.type = 'button';
          dChip.setAttribute('data-testid', `acp-diff-chip-${df.fileId}`);
          dChip.append(
            el('span', `建议补丁: ${df.file}`),
            el('span', `+${df.added}`, 'diff-chip-add'),
            el('span', `-${df.removed}`, 'diff-chip-del'),
          );
          dChip.addEventListener('click', () => {
            nav.rightTab = 'diff';
            nav.rightCanvasOpen = true;
            renderTriView();
          });
          footRow.append(dChip);
        }
      }
      const forkBtn = el('button', '撤回本轮重跑', 'pill-btn');
      forkBtn.type = 'button';
      forkBtn.setAttribute('data-testid', `acp-fork-btn-${assistantIdx}`);
      forkBtn.addEventListener('click', async () => {
        const targetSess = turn.serverSessionId || v8.acpActiveSessionId || scKey;
        const targetTurnIdx = Number.isInteger(turn.serverTurnIndex) ? turn.serverTurnIndex : assistantIdx;
        await callV1ApiWithFallback(
          fetchV1WithCsrf,
          '/api/studio/explore/fork',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
            body: JSON.stringify({ sessionId: targetSess, fromTurnIndex: targetTurnIdx, csrfToken: state.csrfToken || null }),
          },
          () => ({ ok: true, forkedAtTurnIndex: targetTurnIdx }),
        );
        showStudioToast(`已从第 ${assistantIdx + 1} 轮原地分叉新会话（原历史零修改）`, { tone: 'emerald' });
      });
      footRow.append(forkBtn);
      msgCard.append(footRow);
      void idx;
    }
    streamBox.append(msgCard);
  });

  centerPane.append(streamBox);

  // @ mentions popover (persistent host updated in place so composer never loses focus)
  const mentionsHost = el('div');
  mentionsHost.id = 'acpMentionsPopoverHost';
  centerPane.append(mentionsHost);

  const compWrap = el('div', null, 'st-focus-chat-input-row');
  const compTa = el('textarea', null, 'launcher-textarea');
  compTa.id = 'acpComposerInput';
  compTa.setAttribute('data-testid', 'acp-composer-input');
  compTa.placeholder = isPublishedTrack ? '线上正式版只读保护中，切至迭代工作台后可补充规则…' : '补充规则或输入 @ 引用受管文件…';
  compTa.value = v8.acpComposerText || '';
  compTa.disabled = isPublishedTrack;

  const syncLegacyMentionsInPlace = () => {
    mentionsHost.replaceChildren();
    if (!v8.acpMentionsOpen) return;
    const mPop = el('div', null, 'mentions-pop');
    mPop.setAttribute('data-testid', 'acp-mentions-popover');
    for (const m of v8.acpMentionsList) {
      const mb = el('button', `${m.label} (${m.badge})`, 'st-focus-adv-item');
      mb.type = 'button';
      mb.addEventListener('click', () => {
        const nextVal = `${compTa.value || v8.acpComposerText || ''}@${m.relPath} `;
        v8.acpComposerText = nextVal;
        compTa.value = nextVal;
        v8.acpMentionsOpen = false;
        syncLegacyMentionsInPlace();
        try { compTa.focus({ preventScroll: true }); } catch {}
      });
      mPop.append(mb);
    }
    mentionsHost.append(mPop);
  };
  syncLegacyMentionsInPlace();

  compTa.addEventListener('input', async () => {
    v8.acpComposerText = compTa.value;
    if (compTa.value.endsWith('@')) {
      const mRes = await callV1ApiWithFallback(
        fetchV1WithCsrf,
        `/api/studio/explore/mentions?q=${encodeURIComponent('')}`,
        { method: 'GET' },
        () => ({ ok: true, items: v8.acpMentionsList }),
      ).catch(() => null);
      if (Array.isArray(mRes?.data?.items)) v8.acpMentionsList = mRes.data.items;
      v8.acpMentionsOpen = true;
      syncLegacyMentionsInPlace();
    } else if (v8.acpMentionsOpen && !compTa.value.includes('@')) {
      v8.acpMentionsOpen = false;
      syncLegacyMentionsInPlace();
    }
  });

  const sendBtn = el('button', '发送', 'pill-btn primary');
  sendBtn.type = 'button';
  sendBtn.id = 'acpSendBtn';
  sendBtn.setAttribute('data-testid', 'acp-send-btn');
  sendBtn.disabled = isPublishedTrack;
  sendBtn.addEventListener('click', () => { void sendAcpChatMessage(); });
  compWrap.append(compTa, sendBtn);
  centerPane.append(compWrap);

  grid.append(centerPane);
  if (nav.rightCanvasOpen !== false) {
    renderRightPaneCanvas(grid);
  }
  outer.append(grid);
  host.append(outer);

  if (prevScrollTop > 0) {
    const restoreScroll = () => { streamBox.scrollTop = prevScrollTop; };
    restoreScroll();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(restoreScroll);
  }
}

function renderUiPacksDrawer() {
  const backdrop = document.getElementById('uiPacksDrawerBackdrop');
  const v8 = ensureV8State();
  const nav = state.navState;
  if (!backdrop) return;
  backdrop.hidden = !v8.uiPacksDrawerOpen;
  backdrop.classList.toggle('hidden', !v8.uiPacksDrawerOpen);
  if (!v8.uiPacksDrawerOpen) return;
  if (!v8.uiPackVerifyResults) v8.uiPackVerifyResults = {};

  backdrop.replaceChildren();
  const sheet = el('aside', null, 'drawer-sheet');
  const head = el('div', null, 'st-focus-card-head');
  head.append(
    el('strong', '按需功能扩展组件（商用许可证守卫）'),
    (() => {
      const cls = el('button', '关闭', 'pill-btn');
      cls.type = 'button';
      cls.addEventListener('click', () => {
        v8.uiPacksDrawerOpen = false;
        if (isCleanShellActive()) {
          renderUiPacksDrawer();
          renderCleanRightProgressRail();
        } else {
          renderTriView();
        }
      });
      return cls;
    })(),
  );
  sheet.append(head);
  sheet.append(el(
    'div',
    '全部官方扩展包均为本地自包含预构建轻量增强实现（无外部重型二进制或 CDN 下载，安装后展示真实磁盘字节数与校验指纹）。',
    'st-muted-xs',
  ));

  if (v8.uiPackError) {
    const errBar = el('div', v8.uiPackError, 'list-row badge-red');
    errBar.setAttribute('data-testid', 'ui-pack-license-error-banner');
    sheet.append(errBar);
  }

  const testGplBtn = el('button', isPlainLanguageMode(nav) ? '模拟不合规扩展组件拦截检查' : '导入违规 GPL / mermaid@12.x 测试包', 'pill-btn badge-red');
  testGplBtn.type = 'button';
  testGplBtn.setAttribute('data-testid', 'ui-pack-test-gpl-btn');
  testGplBtn.addEventListener('click', async () => {
    try {
      await callV1ApiWithFallback(
        fetchV1WithCsrf,
        '/api/studio/ui-packs/install',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            packId: 'mermaid-gpl-probe',
            spdxLicenses: ['GPL-3.0'],
            sbom: { components: [{ name: 'mermaid', version: '12.0.0', license: 'EPL-2.0' }] },
            csrfToken: state.csrfToken || null,
          }),
        },
        () => {
          const e = new Error('UI_PACK_LICENSE_FORBIDDEN: 检测到传染性许可证 GPL-3.0 / EPL-2.0 (mermaid@12.x)');
          e.statusCode = 422;
          e.code = 'UI_PACK_LICENSE_FORBIDDEN';
          throw e;
        },
      );
    } catch (err) {
      v8.uiPackError = `422 ${err.code || 'UI_PACK_LICENSE_FORBIDDEN'}: ${err.message}`;
      renderUiPacksDrawer();
    }
  });
  sheet.append(testGplBtn);

  for (const p of Object.values(v8.uiPacks)) {
    const co = el('div', null, 'bezel-outer');
    const ci = el('div', null, 'bezel-inner');
    ci.setAttribute('data-testid', `ui-pack-card-${p.packId}`);

    const rTop = el('div', null, 'st-focus-card-head');
    rTop.append(
      el('strong', p.displayName),
      el('span', p.installed && p.enabled ? '已安装且启用' : (p.installed ? '已安装 (已停用)' : '未安装'), `badge ${p.installed && p.enabled ? 'badge-green' : 'badge-neutral'}`),
    );
    ci.append(rTop, el('div', `${p.description ? `${p.description} | ` : ''}协议: ${(p.spdxLicenses || []).join(' / ')} | 组件: ${p.sbomSummary || ''}`, 'st-muted-xs'));

    const acts = el('div', null, 'st-focus-title-row');
    acts.style.marginTop = '8px';
    const actBtn = el('button', p.installed && p.enabled ? '停用' : '安装并启用', `pill-btn ${p.installed && p.enabled ? '' : 'primary'}`);
    actBtn.type = 'button';
    actBtn.setAttribute('data-testid', `ui-pack-action-btn-${p.packId}`);
    actBtn.addEventListener('click', () => {
      if (p.installed && p.enabled) void handleRemoveOrDisablePack(p.packId, 'disable');
      else void handleInstallOrEnablePack(p.packId);
    });
    acts.append(actBtn);

    if (p.installed) {
      const verifyBtn = el('button', '校验签名', 'pill-btn');
      verifyBtn.type = 'button';
      verifyBtn.setAttribute('data-testid', `ui-pack-verify-btn-${p.packId}`);
      verifyBtn.addEventListener('click', async () => {
        verifyBtn.disabled = true;
        try {
          const res = await callV1ApiWithFallback(
            fetchV1WithCsrf,
            '/api/studio/ui-packs/verify',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
              body: JSON.stringify({
                packId: p.packId,
                version: p.version || null,
                csrfToken: state.csrfToken || null,
              }),
            },
            () => ({ ok: true, valid: true, packDigestSha256: p.packDigestSha256 || null }),
          );
          const vData = res?.data || res;
          v8.uiPackVerifyResults[p.packId] = vData;
          v8.uiPackDetailsOpen[p.packId] = true;
          showStudioToast(
            vData?.valid ? `扩展包「${p.displayName}」完整性校验通过` : `扩展包「${p.displayName}」签名校验异常`,
            { tone: vData?.valid ? 'emerald' : 'warn' },
          );
          renderUiPacksDrawer();
        } catch (err) {
          showStudioToast(`校验扩展包失败：${err?.message || ''}`, { tone: 'warn' });
        } finally {
          verifyBtn.disabled = false;
        }
      });
      acts.append(verifyBtn);

      const uninstBtn = el('button', '卸载', 'pill-btn');
      uninstBtn.type = 'button';
      uninstBtn.addEventListener('click', () => { void handleRemoveOrDisablePack(p.packId, 'uninstall'); });
      acts.append(uninstBtn);
    }

    const detBtn = el('button', '校验与清单详情', 'pill-btn');
    detBtn.type = 'button';
    detBtn.setAttribute('data-testid', `ui-pack-details-toggle-${p.packId}`);
    detBtn.addEventListener('click', () => {
      v8.uiPackDetailsOpen[p.packId] = !v8.uiPackDetailsOpen[p.packId];
      renderUiPacksDrawer();
    });
    acts.append(detBtn);
    ci.append(acts);

    if (v8.uiPackDetailsOpen[p.packId]) {
      const vr = v8.uiPackVerifyResults[p.packId];
      const sizeStr = Number(p.diskBytes) > 0
        ? `${Number(p.diskBytes)} B (${(Number(p.diskBytes) / 1024).toFixed(1)} KB)`
        : '未落盘（安装后按真实包体计算）';
      const verifyLine = vr
        ? ` | 验签：${vr.valid ? '完整一致' : (vr.reason || '不匹配')}`
        : '';
      ci.append(el('div', `校验指纹: ${p.packDigestSha256 || '安装后生成'} | 真实体积: ${sizeStr}${verifyLine}`, 'st-muted-xs'));
    }
    co.append(ci);
    sheet.append(co);
  }
  backdrop.append(sheet);
}

function renderSidebarRemoteStack(host) {
  const nav = state.navState;
  const isDemoStudio = Boolean(isDemoMode && nav?.activeScenario === 'studio');
  host.replaceChildren();

  const exitEmbedToWorkbench = (targetCleanTab = null) => {
    nav.isEmbed = false;
    document.documentElement.dataset.embed = '0';
    if (typeof location !== 'undefined') {
      const u = new URL(location.href);
      u.searchParams.delete('embed');
      history.replaceState(null, '', u);
    }
    if (isDemoMode || !isCleanShellActive()) {
      nav.activeScreen = 'overview';
      switchTriViewAndRender('overview');
    } else {
      if (targetCleanTab) state.cleanTab = targetCleanTab;
      syncCleanModuleTabs();
      renderTriView();
    }
    const mc = document.getElementById('st-main-canvas');
    if (mc) mc.scrollTop = 0;
  };

  if (!isDemoStudio) {
    // 非演示真实工作区：5 段式真实窄屏伴随视图（零伪造 Batch-4 / 502）
    const lp = getEffectiveLifecycleProgress();
    const curRepo = state.repos.find(r => r.id === state.repoId) || null;
    const activeName = curRepo ? (curRepo.displayName || curRepo.name) : '未选择本地项目';
    const envData = state.env || state.envState || null;
    const explicitEngineName = resolveEnvPillEngineText(envData);
    const curSecTier = nav?.securityTier === 'intranet' ? 'intranet' : 'public';
    const tierLabel = curSecTier === 'intranet' ? '内网直连' : '公网自动脱敏';
    const envWarn = computeEnvRailWarning();
    const isUnconfigured = state.snap?.configStatus === 'unconfigured';

    // 1. 紧凑顶部栏（<= 52px）：项目名 + 打开完整工作台
    const topbar = el('div', null, 'st-embed-companion-topbar');
    const titleGrp = el('div', null, 'st-embed-companion-title-group');
    titleGrp.append(createStatusDotNode(document, envWarn ? 'amber' : 'emerald'));
    const repoLbl = el('strong', activeName, 'st-embed-companion-repo');
    repoLbl.title = activeName;
    titleGrp.append(repoLbl);
    const fsBtn = el('button', '打开完整工作台', 'st-btn st-btn-xs');
    fsBtn.type = 'button';
    fsBtn.setAttribute('data-testid', 'sidebar-open-fullscreen-btn');
    fsBtn.addEventListener('click', () => exitEmbedToWorkbench());
    topbar.append(titleGrp, fsBtn);
    host.append(topbar);

    // 紧凑五阶段胶囊条
    const embedStrip = el('div', null, 'st-embed-lifecycle-strip');
    embedStrip.setAttribute('data-testid', 'embed-compact-lifecycle-strip');
    for (const st of lp.macroStages || []) {
      const stState = st.status === 'completed' || st.status === 'rework' ? st.status : 'pending';
      const pill = el('button', null, `st-embed-stage-pill is-${stState}`);
      pill.type = 'button';
      pill.setAttribute('data-testid', `embed-macro-stage-${st.id}`);
      pill.setAttribute('data-stage-state', stState);
      pill.title = `${st.label || MACRO_STAGE_SHORT_LABELS[st.id] || st.id}（点击进入完整工作台）`;
      pill.append(el('span', `${st.symbol || railStatusSymbol(stState)} ${MACRO_STAGE_SHORT_LABELS[st.id] || st.label || st.id}`));
      pill.addEventListener('click', () => exitEmbedToWorkbench(MACRO_STAGE_TO_CLEAN_TAB[st.id] || 'dialogue'));
      embedStrip.append(pill);
    }
    host.append(embedStrip);

    // 2. 下一步建议卡
    let nextAdviceTitle = '继续在工作台推进当前阶段';
    let nextAdviceDesc = '各阶段状态已实时同步，可在完整工作台展开细节审阅或测试。';
    let nextAdviceTab = 'requirements';
    let nextAdviceBtnLabel = '打开完整工作台';
    const firstRework = (lp.macroStages || []).find(s => s.status === 'rework');
    const firstPending = (lp.macroStages || []).find(s => s.status !== 'completed');
    if (envWarn) {
      nextAdviceTitle = '先完成执行引擎与环境配置';
      nextAdviceDesc = envWarn;
      nextAdviceTab = 'dialogue';
      nextAdviceBtnLabel = '前往配置引擎';
    } else if (isUnconfigured) {
      nextAdviceTitle = '初始化目录追溯配置';
      nextAdviceDesc = '当前目录尚未建链，建议先梳理目标边界并生成追溯配置。';
      nextAdviceTab = 'dialogue';
      nextAdviceBtnLabel = '前往构想与配置';
    } else if (firstRework) {
      nextAdviceTab = MACRO_STAGE_TO_CLEAN_TAB[firstRework.id] || 'tests';
      nextAdviceTitle = `处理待修正项：${firstRework.label || MACRO_STAGE_SHORT_LABELS[firstRework.id] || firstRework.id}`;
      nextAdviceDesc = firstRework.reason || (lp.reworkReasons && lp.reworkReasons[0]) || '当前阶段存在待重检或未解决条目。';
      nextAdviceBtnLabel = '前往处理';
    } else if (firstPending) {
      nextAdviceTab = MACRO_STAGE_TO_CLEAN_TAB[firstPending.id] || 'requirements';
      const adviceByStage = {
        clarify: ['确认四维业务目标与验收边界', '补全构想对话中的四项核心边界确认后进入设计。', '进入构想与对话'],
        design: ['完成需求拆解与图文审阅', '逐篇审阅故事、需求与图谱并签收确认。', '进入需求清单'],
        build: ['跟进开发任务与会话绑定', '查看真实执行计划树并与协作会话关联。', '进入开发与任务'],
        verify: ['运行脚本测试与无小抄盲测', '跑通冒烟/全套脚本并完成盲测校验清零。', '前往测试与盲测'],
        release: ['完成准出核验与交付准备', '确认全部门禁通过后生成分享包或发布。', '前往试用与发布'],
      };
      const picked = adviceByStage[firstPending.id];
      if (picked) [nextAdviceTitle, nextAdviceDesc, nextAdviceBtnLabel] = picked;
    } else {
      nextAdviceTitle = '全部阶段已就绪';
      nextAdviceDesc = '构想、设计、开发、测试与发布门禁均已满足，可放心使用或打包分享。';
      nextAdviceTab = 'release';
      nextAdviceBtnLabel = '前往试用与发布';
    }
    const nextCard = el('div', null, 'st-embed-companion-card');
    nextCard.setAttribute('data-testid', 'sidebar-next-step-card');
    const nextHead = el('div', null, 'st-repo-opt-head');
    nextHead.append(el('strong', '下一步建议'), createStatusBadgeNode(document, firstRework ? '待修正' : (firstPending ? '推进中' : '已就绪'), firstRework ? 'amber' : (firstPending ? 'indigo' : 'emerald'), { withDot: true }));
    const nextBtn = el('button', nextAdviceBtnLabel, 'st-btn st-btn-primary st-btn-xs');
    nextBtn.type = 'button';
    nextBtn.setAttribute('data-testid', 'embed-next-step-btn');
    nextBtn.addEventListener('click', () => exitEmbedToWorkbench(nextAdviceTab));
    nextCard.append(nextHead, el('div', nextAdviceTitle, 'st-entity-title'), el('div', nextAdviceDesc, 'st-muted-xs'), nextBtn);
    host.append(nextCard);

    // 3. 正在运行的任务（仅真实 runtime plans / realOrchestration sessions）
    const activeSessions = (state.realOrchestration?.sessions || []).filter(s =>
      ['running', 'active', 'in_progress'].includes(String(s.status || '').toLowerCase()),
    );
    const activePlans = (state.runtime?.plans || []).filter(p => !p.isSandbox && p.status === 'in_progress');
    const tasksCard = el('div', null, 'st-embed-companion-card');
    tasksCard.setAttribute('data-testid', 'sidebar-micro-tasks');
    const tHead = el('div', null, 'st-repo-opt-head');
    tHead.append(
      el('strong', '正在运行的任务'),
      el('span', `${activeSessions.length + activePlans.length} 项`, 'st-badge st-badge-zinc'),
    );
    tasksCard.append(tHead);
    if (activeSessions.length === 0 && activePlans.length === 0) {
      tasksCard.append(el('div', '当前无正在运行的后台任务', 'st-muted-xs'));
    } else {
      for (const s of activeSessions.slice(0, 4)) {
        const r = el('div', null, 'list-row');
        if (s.sessionId) r.dataset.sessionId = s.sessionId;
        const lbl = el('span', s.displayTitle || s.name || '活跃智能体会话', 'st-primary-title');
        lbl.style.flex = '1 1 0%';
        lbl.style.minWidth = '0';
        lbl.style.overflow = 'hidden';
        lbl.style.textOverflow = 'ellipsis';
        lbl.style.whiteSpace = 'nowrap';
        r.append(lbl, createStatusBadgeNode(document, '运行中', 'indigo', { withDot: true }));
        tasksCard.append(r);
      }
      for (const p of activePlans.slice(0, 4)) {
        const r = el('div', null, 'list-row');
        if (p.planPath) r.dataset.planPath = p.planPath;
        const lbl = el('span', p.displayTitle || p.title || '活跃执行计划', 'st-primary-title');
        lbl.style.flex = '1 1 0%';
        lbl.style.minWidth = '0';
        lbl.style.overflow = 'hidden';
        lbl.style.textOverflow = 'ellipsis';
        lbl.style.whiteSpace = 'nowrap';
        r.append(lbl, createStatusBadgeNode(document, `${p.percent ?? 0}%`, 'indigo', { withDot: true }));
        tasksCard.append(r);
      }
    }
    host.append(tasksCard);

    // 4. 待处理事项（仅真实告警/锁漂移/审阅驳回/未归属会话）
    const realBlockers = [];
    if (envWarn) realBlockers.push({ label: '执行引擎或核心扩展待配置', tone: 'amber' });
    const vlIssues = Number(state.snap?.versionLock?.issueCount || 0);
    if (state.snap?.versionLock?.status === 'stale' || vlIssues > 0) {
      realBlockers.push({ label: `版本锁存在 ${vlIssues || 1} 处漂移待同步`, tone: 'amber' });
    }
    for (const reason of lp.reworkReasons || []) {
      if (reason && !realBlockers.some(b => b.label === reason)) {
        realBlockers.push({ label: reason, tone: 'rose' });
      }
    }
    const unboundRealCount = (state.realOrchestration?.sessions || []).filter(s => s.poolStatus === 'unbound_pool').length;
    if (unboundRealCount > 0) {
      realBlockers.push({ label: `${unboundRealCount} 个探索会话待绑定到任务`, tone: 'indigo' });
    }
    const alertsCard = el('div', null, 'st-embed-companion-card');
    alertsCard.setAttribute('data-testid', 'sidebar-micro-fleet-alerts');
    const aHead = el('div', null, 'st-repo-opt-head');
    aHead.append(
      el('strong', '待处理事项'),
      createStatusBadgeNode(document, realBlockers.length > 0 ? `${realBlockers.length} 项待办` : '无阻塞', realBlockers.length > 0 ? 'amber' : 'emerald', { withDot: true }),
    );
    alertsCard.append(aHead);
    if (realBlockers.length === 0) {
      alertsCard.append(el('div', '当前无阻塞待办事项', 'st-muted-xs'));
    } else {
      for (const blk of realBlockers.slice(0, 5)) {
        const r = el('div', null, 'list-row');
        r.append(el('span', blk.label), createStatusDotNode(document, blk.tone));
        alertsCard.append(r);
      }
    }
    host.append(alertsCard);

    // 5. 紧凑底部栏：引擎 | 隐私模式（真实可点击按钮，呼出与 ⌘, 一致的引擎设置弹层）
    const footer = el('button', null, 'st-embed-companion-footer');
    footer.type = 'button';
    footer.setAttribute('data-testid', 'embed-companion-env-btn');
    footer.setAttribute('aria-keyshortcuts', 'Meta+Comma');
    footer.setAttribute('aria-label', `执行引擎配置：${explicitEngineName} | ${tierLabel}`);
    const grp = el('span', null, 'st-focus-title-row');
    grp.append(createStatusDotNode(document, envWarn ? 'amber' : 'emerald'), el('span', `${explicitEngineName} | ${tierLabel}`));
    footer.append(grp, el('span', '›', 'st-embed-footer-chevron'));
    footer.addEventListener('click', ev => {
      ev.stopPropagation();
      toggleEnvPopover();
    });
    host.append(footer);
    return;
  }

  // 演示模式 (?demo=1&scenario=studio) 保留既有交互式多批编排遥控台以兼容 TC-016
  if (!state._overviewExtra) {
    state._overviewExtra = {
      l3Open: false,
      l3Result: null,
      customizeModalOpen: false,
      taskFleet: createDefaultTaskFleetState('studio_active'),
    };
  }
  const ovExtra = state._overviewExtra;
  const tf = ovExtra.taskFleet || (ovExtra.taskFleet = createDefaultTaskFleetState('studio_active'));
  const blockers = computeTaskFleetBlockers(tf);

  // 0. 嵌入窄栏顶部紧凑阶段三态胶囊（零横溢随行对齐五阶段进度）
  const lp = getEffectiveLifecycleProgress();
  const embedStrip = el('div', null, 'st-embed-lifecycle-strip');
  embedStrip.setAttribute('data-testid', 'embed-compact-lifecycle-strip');
  for (const st of lp.macroStages || []) {
    const stState = st.status === 'completed' || st.status === 'rework' ? st.status : 'pending';
    const pill = el(
      'span',
      `${st.symbol || railStatusSymbol(stState)} ${MACRO_STAGE_SHORT_LABELS[st.id] || st.label || st.id}`,
      `st-embed-stage-pill is-${stState}`,
    );
    pill.setAttribute('data-testid', `embed-macro-stage-${st.id}`);
    pill.setAttribute('data-stage-state', stState);
    embedStrip.append(pill);
  }
  host.append(embedStrip);

  // 1. 置顶多智能体告警遥控卡
  const alertOuter = el('div', null, 'bezel-outer');
  const alertInner = el('div', null, 'bezel-inner');
  alertInner.setAttribute('data-testid', 'sidebar-micro-fleet-alerts');
  alertInner.append(el('strong', '置顶会话异常与高水位告警'));
  for (const s of tf.sessions) {
    const wStat = computeTrueWindowStats(s.occupancyTokens, s.contextWindowTokens);
    const pct = wStat.trueWindowPercent ?? 0;
    const isHandedOff = s.status === 'handed_off' && Array.isArray(s.childShards) && s.childShards.length > 0;
    if (s.status === 'done' && !isHandedOff) continue;
    if (s.status !== 'error' && pct <= 35 && !isHandedOff) continue;
    const row = el('div', null, 'list-row');
    row.style.marginTop = '6px';
    row.append(el('span', `${s.name} (${s.status === 'error' ? '502' : wStat.displayPercentText})`));
    if (s.status === 'error') {
      const rb = el('button', '502 单批重发', 'pill-btn primary');
      rb.type = 'button';
      rb.setAttribute('data-testid', `sidebar-retry-502-btn-${s.id}`);
      rb.addEventListener('click', async () => {
        ovExtra._userTouchedFleet = true;
        try {
          await callV1ApiWithFallback(
            fetchV1WithCsrf,
            '/api/studio/fleet/batch-action',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
              body: JSON.stringify({
                action: 'retry_502_batch',
                sessionId: s.id,
                sessionsSeed: buildBackendSessionsSeed(tf),
                extraTasks: buildBackendExtraTasks(tf),
                csrfToken: state.csrfToken || null,
              }),
            },
            null,
          );
          s.status = 'done';
          s.errorCode = null;
          renderTriView();
        } catch (err) {
          showStudioToast(err?.message || '502 单批重发失败', { tone: 'warn' });
        }
      });
      row.append(rb);
    } else if (isHandedOff) {
      row.append(el('span', '已拆半派发', 'badge badge-neutral'));
    } else if (pct > 35 && s.status !== 'handed_off') {
      const sb = el('button', '按写集拆半重派 (2 子批次)', 'pill-btn primary');
      sb.type = 'button';
      sb.setAttribute('data-testid', `sidebar-split-half-btn-${s.id}`);
      sb.addEventListener('click', async () => {
        ovExtra._userTouchedFleet = true;
        try {
          await callV1ApiWithFallback(
            fetchV1WithCsrf,
            '/api/studio/fleet/batch-action',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
              body: JSON.stringify({
                action: 'split_half_redispatch',
                sessionId: s.id,
                taskId: s.taskId || null,
                sessionsSeed: buildBackendSessionsSeed(tf),
                extraTasks: buildBackendExtraTasks(tf),
                csrfToken: state.csrfToken || null,
              }),
            },
            null,
          );
          s.status = 'handed_off';
          const halfOcc = Math.round((Number(s.occupancyTokens) || 39000) / 2);
          s.childShards = [
            { id: `${s.id}a`, label: `↳ ${s.id === 'batch-5' ? 'Batch-5A' : `${s.id}-A`}`, status: 'running', occupancyTokens: halfOcc, contextWindowTokens: s.contextWindowTokens || 100000 },
            { id: `${s.id}b`, label: `↳ ${s.id === 'batch-5' ? 'Batch-5B' : `${s.id}-B`}`, status: 'running', occupancyTokens: halfOcc, contextWindowTokens: s.contextWindowTokens || 100000 },
          ];
          renderTriView();
        } catch (err) {
          showStudioToast(err?.message || '拆半重派持久化失败', { tone: 'warn' });
        }
      });
      row.append(sb);
    }
    alertInner.append(row);
    if (isHandedOff) {
      for (const ch of s.childShards) {
        const chStat = computeTrueWindowStats(ch.occupancyTokens, ch.contextWindowTokens);
        const chRow = el('div', null, 'list-row');
        chRow.style.marginTop = '4px';
        chRow.style.paddingLeft = '12px';
        chRow.setAttribute('data-testid', `sidebar-split-shard-${ch.id}`);
        chRow.append(
          el('span', ch.label),
          el('span', ch.status === 'done' ? `已完成 | ${chStat.displayPercentText}` : `运行中 | ${chStat.displayPercentText}`, `badge ${ch.status === 'done' ? 'badge-green' : 'badge-neutral'}`),
        );
        alertInner.append(chRow);
      }
    }
  }
  alertOuter.append(alertInner);
  host.append(alertOuter);

  // 2. 窄屏里程碑 Gate 清单
  const taskOuter = el('div', null, 'bezel-outer');
  const taskInner = el('div', null, 'bezel-inner');
  taskInner.setAttribute('data-testid', 'sidebar-micro-tasks');
  taskInner.append(el('strong', '当前里程碑门禁'));
  for (const t of tf.tasks) {
    const row = el('div', null, 'list-row');
    row.style.marginTop = '6px';
    const isBlocked = t.gateRequired && blockers.releaseBlocked;
    row.append(el('span', t.title), el('span', isBlocked ? '受阻待清零' : (t.status === 'done' ? '已通过' : '就绪'), `badge ${isBlocked ? 'badge-red' : 'badge-green'}`));
    taskInner.append(row);
  }
  taskOuter.append(taskInner);
  host.append(taskOuter);

  // 3. 打开完整工作台按钮
  const castOuter = el('div', null, 'bezel-outer');
  const castInner = el('div', null, 'bezel-inner');
  castInner.setAttribute('data-testid', 'sidebar-micro-fullscreen-cast');
  const fsBtn = el('button', '打开完整工作台', 'pill-btn primary');
  fsBtn.type = 'button';
  fsBtn.style.width = '100%';
  fsBtn.setAttribute('data-testid', 'sidebar-open-fullscreen-btn');
  fsBtn.addEventListener('click', () => exitEmbedToWorkbench());
  castInner.append(fsBtn);
  castOuter.append(castInner);
  host.append(castOuter);
}

function bindV8ShellEvents() {
  const nav = state.navState;
  const v8 = ensureV8State();

  document.getElementById('sidebarCollapseBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    const nextCollapsed = !state.navState.sidebarCollapsed;
    state.navState.sidebarCollapsed = nextCollapsed;
    setSidebarPref(nextCollapsed ? 'collapsed' : 'expanded');
    renderV8Sidebar();
    scheduleUiStateSave();
  });

  document.getElementById('railProjectsBtn')?.addEventListener('click', ev => {
    ev.stopPropagation();
    const popEl = document.getElementById('st-repo-popover');
    const trigEl = document.getElementById('st-repo-trigger');
    if (!popEl || !trigEl) return;
    const willOpen = Boolean(popEl.hidden);
    popEl.hidden = !willOpen;
    trigEl.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) {
      renderRepoPopover();
      const rs = document.getElementById('st-repo-search');
      rs?.focus();
      rs?.select?.();
    }
  });

  document.getElementById('newAssistantBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    if (isCleanShellActive()) {
      openTemplateWizardModal({
        writable: state.writable,
        doc: document,
        apiJson,
        onCreated: async created => {
          if (created?.ecosystem) {
            await applyEcosystemUpdate(created.ecosystem, created.addedRepoId);
          }
          showStudioToast(`已通过模板向导创建并挂载项目「${created?.project?.projectName || created?.project?.projectId || ''}」`, { tone: 'emerald' });
          if (created?.addedRepoId) {
            await selectCleanRepo(created.addedRepoId, { preferredTab: 'dialogue' });
          }
        },
      });
      return;
    }
    state.navState.activeScreen = 'launcher';
    state.navState.activeScenario = 'launcher';
    switchTriViewAndRender('wizard');
  });

  document.getElementById('sidebarImportDirBtn')?.addEventListener('click', () => {
    openAddRepoModal({ allowUnconfigured: true });
  });

  const cleanTabBarEl = document.getElementById('studioModuleTabBar');
  document.querySelectorAll('#studioModuleTabBar [data-clean-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      switchCleanTab(btn.dataset.cleanTab);
    });
  });
  cleanTabBarEl?.addEventListener('keydown', ev => {
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight' && ev.key !== 'Home' && ev.key !== 'End') return;
    const visibleTabs = [...cleanTabBarEl.querySelectorAll('[data-clean-tab]')].filter(
      b => !b.hidden && b.offsetParent !== null,
    );
    if (visibleTabs.length === 0) return;
    const curIdx = visibleTabs.indexOf(document.activeElement);
    if (curIdx < 0) return;
    ev.preventDefault();
    let nextIdx = curIdx;
    if (ev.key === 'ArrowRight') nextIdx = (curIdx + 1) % visibleTabs.length;
    else if (ev.key === 'ArrowLeft') nextIdx = (curIdx - 1 + visibleTabs.length) % visibleTabs.length;
    else if (ev.key === 'Home') nextIdx = 0;
    else if (ev.key === 'End') nextIdx = visibleTabs.length - 1;
    const targetBtn = visibleTabs[nextIdx];
    targetBtn?.focus();
    if (targetBtn?.dataset?.cleanTab) {
      switchCleanTab(targetBtn.dataset.cleanTab);
    }
  });

  document.getElementById('backToLauncherBtn')?.addEventListener('click', () => {
    if (
      !state.navState
      || state.navState.entryRole === 'colleague'
      || state.navState.consumerLockMode === 'locked_consumer'
    ) {
      return;
    }
    state.navState.previewRole = 'author';
    if (isCleanShellActive()) {
      const curRole = state.repos.find(r => r.id === state.repoId)?.repoRole || 'standalone';
      const fallback = (state.repos.length === 0 || state.snap?.configStatus === 'unconfigured')
        ? 'dialogue'
        : ((curRole === 'portfolio' || curRole === 'subproject') ? 'requirements' : 'graph');
      switchCleanTab(fallback);
      return;
    }
    state.navState.activeScreen = 'launcher';
    state.navState.activeScenario = 'launcher';
    switchTriViewAndRender('wizard');
  });

  document.getElementById('uiPacksQuickBtn')?.addEventListener('click', () => {
    v8.uiPacksDrawerOpen = true;
    void fetchUiPacksState().then(() => renderUiPacksDrawer());
    renderUiPacksDrawer();
  });

  document.getElementById('uiPacksDrawerBackdrop')?.addEventListener('click', ev => {
    if (ev.target === ev.currentTarget) {
      v8.uiPacksDrawerOpen = false;
      if (isCleanShellActive()) {
        renderUiPacksDrawer();
        renderCleanRightProgressRail();
      } else {
        renderUiPacksDrawer();
      }
    }
  });

  document.getElementById('startNextIterationBtn')?.addEventListener('click', async () => {
    const asset = getActiveAsset();
    if (!asset) return;
    const m = /^v(\d+)\.(\d+)$/i.exec(asset.publishedVersion || 'v2.1');
    const nextVer = m ? `v${m[1]}.${Number(m[2]) + 1}` : 'v2.2';
    try {
      await callV1ApiWithFallback(
        fetchV1WithCsrf,
        '/api/studio/releases/start-draft',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            sliceId: asset.assetId,
            assetId: asset.assetId,
            baseVersionLabel: asset.publishedVersion,
            nextVersionLabel: nextVer,
            csrfToken: state.csrfToken || null,
          }),
        },
        () => ({ ok: true }),
      );
    } catch (err) {
      if (err?.code !== 'NO_VERIFIED_RELEASE') throw err;
    }
    startAssetIterationDraft(v8.dualTrackAssets, asset.assetId);
    renderTriView();
  });

  document.getElementById('trackTabPublishedBtn')?.addEventListener('click', () => {
    const asset = getActiveAsset();
    if (asset) asset.activeTrack = 'published';
    renderTriView();
  });

  document.getElementById('trackTabDraftBtn')?.addEventListener('click', () => {
    const asset = getActiveAsset();
    if (asset && asset.hasDraft) asset.activeTrack = 'draft';
    renderTriView();
  });

  document.getElementById('discardIterationDraftBtn')?.addEventListener('click', async () => {
    const asset = getActiveAsset();
    if (!asset) return;
    await callV1ApiWithFallback(
      fetchV1WithCsrf,
      '/api/studio/releases/discard-draft',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
        body: JSON.stringify({ sliceId: asset.assetId, csrfToken: state.csrfToken || null }),
      },
      () => ({ ok: true, discarded: false }),
    ).catch(() => null);
    discardAssetIterationDraft(v8.dualTrackAssets, asset.assetId);
    renderTriView();
  });

  document.getElementById('runRedlineGateBtn')?.addEventListener('click', async () => {
    const asset = getActiveAsset();
    const sliceId = asset?.assetId || getScenarioKey() || 'primary-slice';
    const btn = document.getElementById('runRedlineGateBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '验证运行中…';
    }
    try {
      const evalRes = await callV1ApiWithFallback(
        fetchV1WithCsrf,
        '/api/studio/releases/evaluate-draft',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            sliceId,
            ensureDraft: Boolean(asset?.hasDraft),
            baseVersionLabel: asset?.publishedVersion || null,
            nextVersionLabel: asset?.draftVersion || null,
            csrfToken: state.csrfToken || null,
          }),
        },
        null,
      );
      if (evalRes?.data?.ok === true && evalRes?.data?.evalPassed === true) {
        if (asset) {
          asset.evalPassed = true;
          asset.evaluatedCaseCount = evalRes.data.evaluatedCaseCount ?? 0;
          asset.evalReceiptDigest = evalRes.data.evalReceiptDigest || null;
        }
        if (state.navState?.wizardBySlice?.[sliceId]) {
          state.navState.wizardBySlice[sliceId].evalPassed = true;
          state.navState.wizardBySlice[sliceId].blindTested = true;
        }
        v8.publishPopoverOpen = true;
        showStudioToast('服务端回归验证已通过绿灯，已解锁发布确认按钮', { tone: 'emerald' });
      } else {
        if (asset) asset.evalPassed = false;
        showStudioToast('服务端验证未通过，禁止解锁发布确认按钮', { tone: 'warn' });
      }
    } catch (err) {
      if (asset) asset.evalPassed = false;
      showStudioToast(`服务端验证失败：${err?.message || '请检查回归样本与规则配置'}`, { tone: 'warn' });
    } finally {
      if (btn) btn.disabled = false;
      renderTriView();
    }
  });

  document.getElementById('publishGateTriggerBtn')?.addEventListener('click', () => {
    v8.publishPopoverOpen = !v8.publishPopoverOpen;
    renderProjectContextChrome();
  });

  document.getElementById('rightCanvasToggleBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    state.navState.rightCanvasOpen = state.navState.rightCanvasOpen === false;
    renderTriView();
  });

  document.getElementById('rolePreviewToggle')?.addEventListener('click', () => {
    if (!state.navState) return;
    const nextColleague = state.navState.entryRole !== 'colleague' && state.navState.previewRole !== 'colleague';
    state.navState.previewRole = nextColleague ? 'colleague' : 'author';
    if (isCleanShellActive()) {
      if (nextColleague) {
        state.cleanTab = 'release';
        syncCleanModuleTabs();
        renderTriView();
      } else {
        const curRole = state.repos.find(r => r.id === state.repoId)?.repoRole || 'standalone';
        const fallback = (state.repos.length === 0 || state.snap?.configStatus === 'unconfigured')
          ? 'dialogue'
          : ((curRole === 'portfolio' || curRole === 'subproject') ? 'requirements' : 'graph');
        switchCleanTab(fallback);
      }
      return;
    }
    if (nextColleague) switchTriViewAndRender('run');
    else renderTriView();
  });

  document.getElementById('densityGuidedBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    state.navState.densityMode = 'guided';
    state.navState.densityLockedByUser = 'guided';
    renderTriView();
  });

  document.getElementById('densityWorkbenchBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    state.navState.densityMode = 'workbench';
    state.navState.densityLockedByUser = 'workbench';
    renderTriView();
  });

  // 演示浮窗快捷路由
  document.getElementById('protoScenarioLauncherBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    state.navState.activeScreen = 'launcher';
    state.navState.activeScenario = 'launcher';
    switchTriViewAndRender('wizard');
  });
  document.getElementById('protoScenarioCodeBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    state.navState.activeScreen = 'project';
    state.navState.activeScenario = 'code_review';
    switchTriViewAndRender('wizard');
  });
  document.getElementById('protoScenarioItsmBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    v8.selectedAssetId = 'itsm';
    state.navState.activeScreen = 'project';
    state.navState.activeScenario = 'itsm';
    switchTriViewAndRender('wizard');
  });
  document.getElementById('protoScenarioStudioBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    state.navState.activeScreen = 'overview';
    state.navState.activeScenario = 'studio';
    if (state._overviewExtra) state._overviewExtra.taskFleet = createDefaultTaskFleetState('studio_active');
    switchTriViewAndRender('overview');
  });
  document.getElementById('protoScenarioGuidedBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    state.navState.entryRole = 'colleague';
    state.navState.previewRole = 'colleague';
    switchTriViewAndRender('run');
  });
  document.getElementById('protoEmbedToggleBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    state.navState.isEmbed = !state.navState.isEmbed;
    renderTriView();
  });
  document.getElementById('acpStreamDemoBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    if (state.navState.activeScreen !== 'project') {
      state.navState.activeScreen = 'project';
      state.navState.activeScenario = 'code_review';
      switchTriViewAndRender('wizard');
    }
    void runStreamingDemo();
  });
  document.getElementById('authorOpenReturnedSampleBtn')?.addEventListener('click', () => {
    if (!state.navState) return;
    state.navState.entryRole = 'author';
    state.navState.previewRole = 'author';
    v8.selectedAssetId = 'itsm';
    state.navState.activeScreen = 'project';
    state.navState.activeScenario = 'itsm';
    switchTriViewAndRender('wizard');
  });
  void nav;
}

function mergeOrchestrationIntoTaskFleet(baseFleet, orch) {
  const target = baseFleet || createDefaultTaskFleetState('studio_active');
  if (!orch || !Array.isArray(orch.sessions) || orch.sessions.length === 0) {
    return target;
  }
  const mapChildId = (parentId, rawChildId) => {
    const raw = String(rawChildId || '');
    const m = /^(.+?)-(a|b)$/i.exec(raw);
    if (m && m[1].toLowerCase() === String(parentId || '').toLowerCase()) {
      return `${parentId}${m[2].toLowerCase()}`;
    }
    return raw;
  };
  const mapChildLabel = (parentId, rawChild) => {
    const sid = String(rawChild.sessionId || rawChild.id || '');
    if (String(parentId || '').toLowerCase() === 'batch-5') {
      if (/-a$/i.test(sid) || sid === 'batch-5a') return '↳ Batch-5A';
      if (/-b$/i.test(sid) || sid === 'batch-5b') return '↳ Batch-5B';
    }
    return `↳ ${rawChild.name || sid}`;
  };

  const childMap = new Map();
  const topSessions = [];
  for (const s of orch.sessions) {
    if (s.parentSessionId) {
      const pk = String(s.parentSessionId).toLowerCase();
      if (!childMap.has(pk)) childMap.set(pk, []);
      childMap.get(pk).push(s);
    } else {
      topSessions.push(s);
    }
  }

  for (const s of topSessions) {
    if (s.poolStatus === 'archived') continue;
    const rawSid = String(s.sessionId || s.id || '');
    const existing = target.sessions.find(x => String(x.id).toLowerCase() === rawSid.toLowerCase()) || null;
    const rawChildren = childMap.get(rawSid.toLowerCase()) || [];
    if (!existing && s.poolStatus === 'unbound_pool' && rawChildren.length === 0 && s.status !== 'handed_off') {
      continue;
    }
    const canonParentId = existing ? existing.id : rawSid;
    const childShards = rawChildren.map(ch => ({
      id: mapChildId(canonParentId, ch.sessionId || ch.id),
      label: mapChildLabel(canonParentId, ch),
      status: ch.status === 'completed' ? 'done' : (ch.status || 'running'),
      occupancyTokens: Number(ch.occupancyTokens) || 0,
      contextWindowTokens: Number(ch.contextWindowTokens) || 100000,
    }));

    let mappedStatus = (s.status === 'failed' || s.status === 'error' || s.lastHttpError)
      ? 'error'
      : (s.status === 'completed' ? 'done' : (s.status || 'pending'));
    if (mappedStatus === 'handed_off' && childShards.length > 0 && childShards.every(ch => ch.status === 'done')) {
      mappedStatus = 'done';
    }
    const nextErrorCode = s.lastHttpError?.statusCode ? String(s.lastHttpError.statusCode) : null;
    if (existing) {
      existing.status = mappedStatus;
      existing.errorCode = nextErrorCode;
      if (Number(s.occupancyTokens) > 0) existing.occupancyTokens = Number(s.occupancyTokens);
      if (Number(s.contextWindowTokens) > 0) existing.contextWindowTokens = Number(s.contextWindowTokens);
      existing.childShards = childShards;
    } else {
      target.sessions.push({
        id: canonParentId,
        name: s.name || `${canonParentId} (${normalizeAgentHost(s.hostId || s.host)})`,
        taskId: s.boundTaskIds?.[0] || s.taskId || null,
        status: mappedStatus,
        errorCode: nextErrorCode,
        occupancyTokens: Number(s.occupancyTokens) || 0,
        contextWindowTokens: Number(s.contextWindowTokens) || 100000,
        childShards,
      });
    }
  }

  const rawTasks = Array.isArray(orch.milestones) && orch.milestones.length > 0 ? orch.milestones : (orch.tasks || []);
  for (const rt of rawTasks) {
    const rid = String(rt.milestoneId || rt.taskId || rt.id || '').toLowerCase();
    const existingTask = target.tasks.find(t => String(t.id).toLowerCase() === rid);
    if (existingTask && rt.status) {
      if (rt.status === 'done') {
        existingTask.status = 'done';
        existingTask.gateReleased = true;
      } else if (rt.status === 'waiting_gate' || rt.status === 'blocked') {
        existingTask.status = rt.status === 'blocked' ? 'blocked' : 'ready';
      }
    }
  }
  return target;
}

async function refreshStudioOrchestrationIfIdle({ render = true } = {}) {
  try {
    const res = await callV1ApiWithFallback(
      fetchV1WithCsrf,
      '/api/studio/tasks/orchestration',
      { method: 'GET' },
      () => null,
    );
    if (!res?.data || state._overviewExtra?._userTouchedFleet) return;
    const baseFleet = state._overviewExtra?.taskFleet || createDefaultTaskFleetState('studio_active');
    const merged = mergeOrchestrationIntoTaskFleet(baseFleet, res.data);
    state._overviewExtra = {
      l3Open: false,
      l3Result: null,
      customizeModalOpen: false,
      ...(state._overviewExtra || {}),
      taskFleet: merged,
    };
    if (render) renderTriView();
  } catch {}
}

async function boot() {
  const savedTheme = localStorage.getItem('st-theme') || 'light';
  document.documentElement.dataset.theme = savedTheme;
  initTooltipManager(document);
  void preloadRichTextEngine().catch(() => {});

  document.getElementById('st-theme-btn').addEventListener('click', () => {
    const nxt = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = nxt;
    localStorage.setItem('st-theme', nxt);
    const frame = document.querySelector('.st-archify-frame');
    if (frame?.src) {
      try {
        const u = new URL(frame.src, location.href);
        u.searchParams.set('theme', nxt);
        frame.src = u.toString();
      } catch {}
    }
  });
  document.getElementById('st-progress-capsule').addEventListener('click', openExportDrawer);
  document.getElementById('st-exec-drawer-toggle')?.addEventListener('click', () => {
    if (state.execDrawerOpen) {
      state.execDrawerOpen = false;
      renderExecDrawer();
    } else {
      openExecDrawer({ actionId: state.execActionId || 'artifact_validate' });
    }
  });

  const exportBackdrop = document.getElementById('st-export-backdrop');
  document.getElementById('st-export-close').addEventListener('click', () => { exportBackdrop.hidden = true; });
  exportBackdrop.addEventListener('click', ev => { if (ev.target === exportBackdrop) exportBackdrop.hidden = true; });

  const copyMdBtn = document.getElementById('st-copy-md-btn');
  copyMdBtn.addEventListener('click', async () => {
    const orig = '一键复制 Markdown 验收单';
    try {
      await navigator.clipboard?.writeText(document.getElementById('st-export-preview').textContent || '');
      copyMdBtn.textContent = '✓ 已复制';
      setTimeout(() => { copyMdBtn.textContent = orig; }, 1500);
    } catch {
      copyMdBtn.textContent = '复制受限，请用下方下载';
      setTimeout(() => { copyMdBtn.textContent = orig; }, 2000);
    }
  });

  const trig = document.getElementById('st-repo-trigger');
  const pop = document.getElementById('st-repo-popover');
  trig.addEventListener('click', ev => {
    ev.stopPropagation();
    const nextOpen = pop.hidden;
    pop.hidden = !nextOpen;
    trig.setAttribute('aria-expanded', String(nextOpen));
    if (nextOpen) { renderRepoPopover(); document.getElementById('st-repo-search').focus(); }
  });
  document.getElementById('st-repo-search').addEventListener('input', renderRepoPopover);
  document.getElementById('st-wizard-repo-btn')?.addEventListener('click', () => {
    closeRepoPopover();
    openTemplateWizardModal({
      writable: state.writable,
      doc: document,
      apiJson,
      onCreated: async created => {
        if (created?.ecosystem) {
          await applyEcosystemUpdate(created.ecosystem, created.addedRepoId);
        }
        showStudioToast(`已通过模板向导创建并挂载项目「${created?.project?.projectName || created?.project?.projectId || ''}」`, { tone: 'emerald' });
        if (created?.addedRepoId) {
          if (isCleanShellActive()) await selectCleanRepo(created.addedRepoId, { preferredTab: 'dialogue' });
          else switchTab('graph');
        }
      },
    });
  });
  document.getElementById('st-add-repo-btn')?.addEventListener('click', () => openAddRepoModal({ allowUnconfigured: true }));
  document.getElementById('st-edit-repo-meta-btn')?.addEventListener('click', () => {
    const cur = state.repos.find(r => r.id === state.repoId);
    if (cur) openRepoMetaModal(cur);
  });
  document.querySelectorAll('.st-tab-btn').forEach(b => {
    if (b.id === 'st-manual-btn') return;
    b.addEventListener('click', () => switchTab(b.dataset.tab));
  });
  document.getElementById('st-manual-btn')?.addEventListener('click', () => {
    closeRepoPopover();
    closeEnvPopover();
    closeSecurityPopover();
    closeModuleDropdown();
    if (isCleanShellActive()) {
      if (state.cleanTab === 'guide') {
        const backTab = isCleanReadOnlyConsumer()
          ? 'release'
          : (state.lastNonGuideCleanTab && state.lastNonGuideCleanTab !== 'guide' ? state.lastNonGuideCleanTab : 'dialogue');
        switchCleanTab(backTab);
      } else {
        switchCleanTab('guide');
      }
      return;
    }
    if (state.tab === 'guide') {
      switchTab(state.lastNonGuideLegacyTab && state.lastNonGuideLegacyTab !== 'guide' ? state.lastNonGuideLegacyTab : 'graph');
    } else {
      switchTab('guide');
    }
  });
  document.getElementById('devModeReturnBtn')?.addEventListener('click', () => {
    applyShellMode('clean');
  });

  // v1.0.0 固定三态导航与安全徽标绑定
  document.getElementById('st-nav-run-btn')?.addEventListener('click', () => switchTriViewAndRender('run'));
  document.getElementById('st-nav-wizard-btn')?.addEventListener('click', () => switchTriViewAndRender('wizard'));
  document.getElementById('st-nav-overview-btn')?.addEventListener('click', () => switchTriViewAndRender('overview'));
  document.getElementById('overviewDevDetailsToggle')?.addEventListener('click', () => { void toggleDeveloperDetails(); });
  document.getElementById('cascadeGoOverviewBtn')?.addEventListener('click', () => switchTriViewAndRender('overview'));
  document.getElementById('modelSecurityBadge')?.addEventListener('click', ev => {
    ev.stopPropagation();
    state.securityPopoverOpen = !state.securityPopoverOpen;
    renderTriShellTopbar();
  });
  document.getElementById('modelConfigDropzone')?.addEventListener('click', () => {
    void setSecurityTier('intranet');
    showStudioToast('已导入部门内网模型预设配置，切换为「公司内网私密模型（数据不出内网）」', { tone: 'emerald' });
  });

  const envPillBtn = document.getElementById('studioEnvPillBtn');
  const collapsedEnvBtn = document.getElementById('sidebarCollapsedEnvBtn');
  const envPop = document.getElementById('st-env-popover');
  envPillBtn?.addEventListener('click', ev => {
    ev.stopPropagation();
    toggleEnvPopover();
  });
  collapsedEnvBtn?.addEventListener('click', ev => {
    ev.stopPropagation();
    toggleEnvPopover();
  });
  const repoLockBadgeEl = document.getElementById('st-repo-lock-badge');
  if (repoLockBadgeEl && !repoLockBadgeEl.__initTraceBound) {
    repoLockBadgeEl.__initTraceBound = true;
    const onActivateInitTrace = () => {
      if (state.snap?.configStatus === 'unconfigured' && !isCleanReadOnlyConsumer()) {
        triggerInitTraceConfigGuide();
      }
    };
    repoLockBadgeEl.addEventListener('click', onActivateInitTrace);
    repoLockBadgeEl.addEventListener('keydown', ev => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        onActivateInitTrace();
      }
    });
  }
  document.getElementById('studioModeToggleBtn')?.addEventListener('click', toggleUiMode);
  window.addEventListener('studio:toggle-ui-mode', () => toggleUiMode());
  window.addEventListener('studio:open-env-drawer', () => {
    if (!state.envPopoverOpen) toggleEnvPopover();
  });
  if (!window.__studioOpenAnchorSessionBound) {
    window.__studioOpenAnchorSessionBound = true;
    window.addEventListener('studio:open-anchor-session', ev => {
      closeEnvPopover();
      const detail = ev?.detail && typeof ev.detail === 'object' ? ev.detail : {};
      void openAnchorCollaborationSession(detail);
    });
  }

  // 点击空白处收起浮层；Escape 按优先级依次关闭浮层/全屏模式
  document.addEventListener('pointerdown', ev => {
    const railProjBtn = document.getElementById('railProjectsBtn');
    if (!pop.hidden && !pop.contains(ev.target) && !trig.contains(ev.target) && (!railProjBtn || !railProjBtn.contains(ev.target))) {
      closeRepoPopover();
    }
    const rightRailEl = document.getElementById('cleanRightProgressRail');
    if (rightRailEl?.classList.contains('is-rail-popover-open') && !rightRailEl.contains(ev.target)) {
      rightRailEl.classList.remove('is-rail-popover-open');
    }
    if (
      state.envPopoverOpen
      && envPop
      && !envPop.contains(ev.target)
      && (!envPillBtn || !envPillBtn.contains(ev.target))
      && (!collapsedEnvBtn || !collapsedEnvBtn.contains(ev.target))
    ) {
      closeEnvPopover();
    }
    const secPop = document.getElementById('modelSecurityPopover');
    const secBtn = document.getElementById('modelSecurityBadge');
    if (state.securityPopoverOpen && secPop && !secPop.contains(ev.target) && secBtn && !secBtn.contains(ev.target)) {
      closeSecurityPopover();
    }
    const modMenu = document.getElementById('moduleDropdownMenu');
    const modWrap = document.getElementById('st-module-switcher');
    if (state.moduleDropdownOpen && modMenu && modWrap && !modWrap.contains(ev.target)) {
      closeModuleDropdown();
    }
  });
  document.addEventListener('keydown', ev => {
    if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && !ev.shiftKey && ev.key === '\\') {
      ev.preventDefault();
      if (state.navState) {
        const nextCollapsed = !state.navState.sidebarCollapsed;
        state.navState.sidebarCollapsed = nextCollapsed;
        setSidebarPref(nextCollapsed ? 'collapsed' : 'expanded');
        renderV8Sidebar();
        scheduleUiStateSave();
      }
      return;
    }
    if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && !ev.shiftKey && ev.key === ',') {
      ev.preventDefault();
      toggleEnvPopover();
      return;
    }
    if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === 'e') {
      ev.preventDefault();
      toggleUiMode();
      return;
    }
    if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === 'k') {
      ev.preventDefault();
      if (!pop.hidden) {
        const rs = document.getElementById('st-repo-search');
        rs?.focus();
        rs?.select?.();
        return;
      }
      if (state.tab === 'review') {
        const targetSearch = state.reviewMode === 'alignment'
          ? (document.getElementById('st-align-search') || document.getElementById('st-review-search'))
          : (document.getElementById('st-review-search') || document.getElementById('st-align-search'));
        if (targetSearch) {
          targetSearch.focus();
          targetSearch.select?.();
          return;
        }
      } else if (state.tab === 'lifecycle') {
        const lcSearch = document.getElementById('st-lc-rollout-search') || document.getElementById('st-lc-cap-search');
        if (lcSearch) {
          lcSearch.focus();
          lcSearch.select?.();
          return;
        }
      } else if (state.tab === 'runtime') {
        const rtSearch = document.getElementById('st-plan-search')
          || document.querySelector('#st-panel-runtime .st-md-master input[type="search"], #st-panel-runtime input[type="search"]');
        if (rtSearch) {
          rtSearch.focus();
          rtSearch.select?.();
          return;
        }
      }
      pop.hidden = false;
      trig.setAttribute('aria-expanded', 'true');
      renderRepoPopover();
      const rs = document.getElementById('st-repo-search');
      rs?.focus();
      rs?.select?.();
      return;
    }
    if (ev.key !== 'Escape') return;
    const guideLightbox = document.getElementById('st-guide-shot-lightbox');
    if (guideLightbox) { guideLightbox.remove(); return; }
    if (isTooltipOpen(document)) { closeGlobalTooltip(document); return; }
    if (state.envPopoverOpen) { closeEnvPopover(); return; }
    if (state.securityPopoverOpen) { closeSecurityPopover(); return; }
    if (state.moduleDropdownOpen) { closeModuleDropdown(); return; }
    if (state.focusAdvancedMenuOpen) { state.focusAdvancedMenuOpen = false; renderFocusView(); return; }
    if (state.v8?.uiPacksDrawerOpen) {
      state.v8.uiPacksDrawerOpen = false;
      renderUiPacksDrawer();
      if (isCleanShellActive()) renderCleanRightProgressRail();
      return;
    }
    if (state.execDrawerOpen) {
      state.execDrawerOpen = false;
      renderExecDrawer();
      void silentRefreshRepoAndState({ refresh: true });
      return;
    }
    const docPreviewModal = document.getElementById('st-doc-preview-modal');
    if (docPreviewModal) { docPreviewModal.remove(); return; }
    const wizModal = document.getElementById('st-wizard-modal');
    if (wizModal) { wizModal.remove(); return; }
    const repoModal = document.getElementById('st-repo-modal');
    if (repoModal) { repoModal.remove(); return; }
    const rtModal = document.getElementById('st-rt-reg-modal');
    if (rtModal) { rtModal.remove(); return; }
    if (isCleanShellActive() && state.cleanTab === 'dialogue') {
      const dlg = ensureCleanShellState(state).dialogue;
      if (dlg.redactionModal) {
        dlg.redactionModal = null;
        renderCleanShell();
        return;
      }
      if (dlg.thresholdModal) {
        dlg.thresholdModal = null;
        renderCleanShell();
        return;
      }
      if (dlg.activeToolDrawer) {
        dlg.activeToolDrawer = null;
        renderCleanShell();
        return;
      }
    }
    if (state._dailyExtra?.activeModal && state._dailyExtra.activeModal !== 'none') {
      state._dailyExtra.activeModal = 'none';
      if (isCleanShellActive()) renderCleanShell();
      else renderDailyRunView({ forceShowActive: true });
      return;
    }
    if (state._overviewExtra?.customizeModalOpen) {
      state._overviewExtra.customizeModalOpen = false;
      renderTriView();
      return;
    }
    if (state._v1SheetModalState?.open && state._v1SheetModalState.open !== 'none') {
      state._v1SheetModalState.open = 'none';
      renderFocusView();
      return;
    }
    if (state.navState?.wizardBySlice) {
      const activeSlice = state.navState.wizardBySlice[state.navState.activeWizardSliceId]
        || Object.values(state.navState.wizardBySlice).find(s => Array.isArray(s?.pendingConflictPrompts) && s.pendingConflictPrompts.length > 0);
      if (Array.isArray(activeSlice?.pendingConflictPrompts) && activeSlice.pendingConflictPrompts.length > 0) {
        activeSlice.pendingConflictPrompts.shift();
        renderFocusView();
        return;
      }
    }
    if (!exportBackdrop.hidden) { exportBackdrop.hidden = true; return; }
    if (!pop.hidden) { closeRepoPopover(); return; }
    if (state.fullscreenGraph) {
      state.fullscreenGraph = false;
      const split = document.querySelector('#st-panel-graph .st-graph-split');
      split?.classList.remove('is-fullscreen');
      if (state.tab === 'graph') renderGraphPanel();
      return;
    }
    if (isCleanShellActive() && state.cleanTab === 'dialogue') {
      const dlg = ensureCleanShellState(state).dialogue;
      const curRepoKey = state.repoId || 'default';
      const previewPane = document.querySelector('[data-testid="dialogue-preview-pane"]');
      if (previewPane && !dlg.previewCollapsed && dlg.selectedPathByRepo?.[curRepoKey]) {
        delete dlg.selectedPathByRepo[curRepoKey];
        dlg.selectedFile = null;
        dlg.previewDismissedByRepo[curRepoKey] = true;
        dlg.previewAutoSelectedByRepo[curRepoKey] = false;
        dlg.previewCollapsed = true;
        dlg.previewManualOpen = false;
        renderCleanShell();
        return;
      }
      if (previewPane && dlg.previewManualOpen) {
        dlg.previewManualOpen = false;
        renderCleanShell();
        return;
      }
    }
    if (isCleanShellActive() && state.cleanTab === 'guide') {
      switchCleanTab(state.lastNonGuideCleanTab && state.lastNonGuideCleanTab !== 'guide' ? state.lastNonGuideCleanTab : 'dialogue');
      return;
    }
    if (!isCleanShellActive() && state.navState?.developerDetailsExpanded && state.tab === 'guide') {
      switchTab(state.lastNonGuideLegacyTab && state.lastNonGuideLegacyTab !== 'guide' ? state.lastNonGuideLegacyTab : 'graph');
      return;
    }
    const curNav = state.navState;
    if (curNav && curNav.previewRole === 'colleague' && curNav.entryRole !== 'colleague' && curNav.consumerLockMode !== 'locked_consumer') {
      curNav.previewRole = 'author';
      if (isCleanShellActive()) {
        switchCleanTab('dialogue');
      } else {
        renderTriView();
      }
      return;
    }
    const isEmbed = Boolean(curNav?.isEmbed || new URLSearchParams(location.search || '').get('embed') === '1');
    if (!isCleanShellActive() && !isEmbed && !isDemoMode && !isCleanReadOnlyConsumer()) {
      applyShellMode('clean');
    }
  });

  const bootQs = typeof location !== 'undefined' ? new URLSearchParams(location.search || '') : new URLSearchParams();
  const bootRepoParam = bootQs.get('repo') ? `?repo=${encodeURIComponent(bootQs.get('repo'))}` : '';
  const [init, envRes, uiStateRes, releaseRes] = await Promise.all([
    apiJson(`/api/studio/state${bootRepoParam}`),
    apiJson('/api/studio/env').catch(() => null),
    apiJson('/api/studio/ui-state').catch(() => null),
    apiJson('/api/studio/releases/current').catch(() => null),
  ]);
  state.writable = init.writable !== false;
  state.repos = init.ecosystem?.repos || [];
  state._reposLoaded = true;
  state.decisions = init.decisions || {};
  state.annotations = init.annotations || [];
  state.guide = init.guide || null;
  state.lifecycleSummary = init.lifecycle || { available: false, ringByRepoName: {} };
  state.lifecycleProgress = init.lifecycleProgress || null;
  state.evalVaultCases = Array.isArray(init.evalVaultCases) ? init.evalVaultCases : [];
  if (envRes) {
    state.env = envRes;
    state.envState = envRes;
    state.appStatus = envRes.appInstallStatus || null;
    if (!state.csrfToken && envRes.csrfToken) state.csrfToken = envRes.csrfToken;
  }
  syncLifecycleTabVisibility();

  const qs = new URLSearchParams(location.search);
  const initialRepo = qs.get('repo') || init.defaultRepo || init.ecosystem?.primaryRepoId || state.repos[0]?.id;
  const initRepoObj = state.repos.find(r => r.id === initialRepo) || null;
  const initRole = initRepoObj?.repoRole || 'standalone';
  const fallbackTab = state.repos.length === 0
    ? 'dialogue'
    : ((initRole === 'portfolio' || initRole === 'subproject') ? 'review' : 'graph');
  const initialTab = qs.get('tab') || init.defaultTab || fallbackTab;
  const initialUiMode = resolveInitialUiMode({
    search: location.search,
    envState: state.envState,
    defaultTab: init.defaultTab,
  });

  const persistedUiState = uiStateRes?.uiState || (uiStateRes?.schemaVersion === 2 ? uiStateRes : null);
  const currentRelease = releaseRes?.pointer || releaseRes?.currentRelease || releaseRes || null;
  state.currentRelease = currentRelease;
  const persistedSlices = persistedUiState?.wizardBySlice && typeof persistedUiState.wizardBySlice === 'object'
    ? Object.values(persistedUiState.wizardBySlice)
    : [];
  const pointerSlices = currentRelease?.slices && typeof currentRelease.slices === 'object'
    ? Object.entries(currentRelease.slices).map(([sid, meta], idx) => createDefaultSliceState({
      sliceId: sid,
      displayName: meta?.displayName || `模块 ${idx + 1}`,
      verifiedReleaseId: meta?.verifiedReleaseId || null,
      contractVersion: Number(meta?.contractVersion) || 1,
      requiredUpstreamContracts: meta?.requiredUpstreamContracts || {},
      dependsOnSliceIds: Array.isArray(meta?.dependsOnSliceIds) ? meta.dependsOnSliceIds : [],
      artifactKind: meta?.artifactKind || 'skill_assistant',
      orderIndex: idx + 1,
    }))
    : [];
  const seedSlices = persistedSlices.length > 0
    ? persistedSlices
    : (pointerSlices.length > 0
      ? pointerSlices
      : [
          createDefaultSliceState({
            sliceId: normalizeSliceId(initRepoObj?.name || state.envState?.activeProjectName || 'primary-slice'),
            displayName: initRepoObj?.displayName || state.envState?.activeProjectName || '① 主规则模块',
            verifiedReleaseId: currentRelease?.slices?.[normalizeSliceId(initRepoObj?.name || 'primary-slice')]?.verifiedReleaseId || null,
          }),
        ]);

  const baseNav = createDefaultNavigationState({
    rootDigest: persistedUiState?.rootDigest || state.envState?.rootDigest || '0000000000000000',
    slices: seedSlices,
    currentRelease,
    consumerLockMode: persistedUiState?.consumerLockMode || state.envState?.consumerLockMode || 'editable',
    securityTier: persistedUiState?.securityTier || state.envState?.securityTier || 'public',
    sandboxStatus: state.envState?.sandboxStatus || { tier: 'kernel_enforced', reason: null },
    hasWorkspaceCopyIsolation: true,
    search: location.search,
    envState: state.envState,
    defaultTab: init.defaultTab,
    repoRole: initRole,
    persistedUiState,
  });

  if (persistedUiState) {
    if (persistedUiState.activeWizardSliceId && baseNav.wizardBySlice[normalizeSliceId(persistedUiState.activeWizardSliceId)]) {
      baseNav.activeWizardSliceId = normalizeSliceId(persistedUiState.activeWizardSliceId);
    }
    if (persistedUiState.overviewCursor) {
      baseNav.overviewCursor = { ...baseNav.overviewCursor, ...persistedUiState.overviewCursor };
    }
    if (persistedUiState.dailyRunCursor) {
      baseNav.dailyRunCursor = { ...baseNav.dailyRunCursor, ...persistedUiState.dailyRunCursor };
    }
    if (persistedUiState.pipelineNodeToggles) {
      baseNav.pipelineNodeToggles = { ...baseNav.pipelineNodeToggles, ...persistedUiState.pipelineNodeToggles };
    }
    if (persistedUiState.returnedSampleTodo) {
      baseNav.returnedSampleTodo = persistedUiState.returnedSampleTodo;
    }
    if (persistedUiState.onboarding) {
      baseNav.onboarding = normalizeOnboardingState(persistedUiState.onboarding);
    }
  }
  const resolvedInit = resolveInitialTriView({
    search: location.search,
    envState: state.envState,
    slices: baseNav.wizardBySlice,
    currentRelease,
    consumerLockMode: baseNav.consumerLockMode,
    defaultTab: init.defaultTab,
    repoRole: initRole,
  });
  baseNav.triView = resolvedInit.triView;
  baseNav.developerDetailsExpanded = resolvedInit.developerDetailsExpanded;
  baseNav.overviewCursor.devDetailsActiveTab = normalizeLegacyDevTab(initialTab);
  state.navState = baseNav;
  ensureV8State();
  state.v8.pinnedSamples = [];
  if (state.evalVaultCases.length > 0) {
    syncPinnedSamplesFromEvalVault(state.evalVaultCases);
  } else if (isDemoMode && persistedUiState?.wizardBySlice && typeof persistedUiState.wizardBySlice === 'object') {
    for (const sliceData of Object.values(persistedUiState.wizardBySlice)) {
      if (!Array.isArray(sliceData?.blindEvalItems)) continue;
      for (const item of sliceData.blindEvalItems) {
        const sid = item?.sampleId || item?.id;
        if (sid && !state.v8.pinnedSamples.includes(sid)) {
          state.v8.pinnedSamples.push(sid);
        }
      }
    }
  }
  if (persistedUiState?.wizardBySlice && typeof persistedUiState.wizardBySlice === 'object') {
    for (const asset of state.v8.dualTrackAssets) {
      const sliceMeta = persistedUiState.wizardBySlice[asset.assetId] || null;
      const ptrMeta = currentRelease?.slices?.[asset.assetId] || null;
      const ptrVerMatch = /-(v\d+\.\d+)$/i.exec(String(ptrMeta?.verifiedReleaseId || ''));
      const ptrVer = ptrMeta?.versionLabel || (ptrVerMatch ? ptrVerMatch[1] : null);
      if (sliceMeta?.versionLabel) {
        asset.publishedVersion = sliceMeta.versionLabel;
      } else if (ptrVer) {
        asset.publishedVersion = ptrVer;
      }
      if (sliceMeta?.iterationDraft?.status === 'draft') {
        asset.hasDraft = true;
        asset.draftVersion = sliceMeta.iterationDraft.nextVersionLabel || asset.draftVersion;
        asset.activeTrack = 'draft';
        asset.evalPassed = Boolean(sliceMeta.iterationDraft.evalPassed && sliceMeta.blindTested !== false);
      } else if (ptrMeta?.verifiedReleaseId && ptrVer && ptrVer !== 'v1.4' && asset.assetId === 'itsm') {
        asset.hasDraft = false;
        asset.draftVersion = null;
        asset.activeTrack = 'published';
        asset.evalPassed = Boolean(sliceMeta?.evalPassed);
      } else if (sliceMeta?.verifiedReleaseId && sliceMeta?.draftDirty === false && !sliceMeta?.iterationDraft && asset.assetId !== 'itsm') {
        asset.hasDraft = false;
        asset.draftVersion = null;
        asset.activeTrack = 'published';
        asset.evalPassed = Boolean(sliceMeta?.evalPassed);
      } else if (sliceMeta && typeof sliceMeta.evalPassed === 'boolean') {
        asset.evalPassed = Boolean(sliceMeta.evalPassed && sliceMeta.blindTested !== false);
      }
    }
  }
  if (baseNav.activeScenario === 'travel') {
    state.v8.selectedAssetId = 'travel';
  } else if (baseNav.activeScenario === 'itsm' || baseNav.activeScenario === 'itsm_revision') {
    state.v8.selectedAssetId = 'itsm';
  } else if (
    qs.get('scenario') === 'real_project'
    && baseNav.entryRole !== 'colleague'
    && baseNav.previewRole !== 'colleague'
    && baseNav.consumerLockMode !== 'locked_consumer'
  ) {
    baseNav.activeScenario = 'real_project';
    baseNav.activeScreen = 'overview';
    baseNav.triView = 'overview';
  } else if (baseNav.activeScenario === 'real_project' && baseNav.activeScreen === 'launcher') {
    baseNav.activeScenario = 'launcher';
  }

  if (qs.get('xlsxPath')) state.v8.wideGridXlsxPath = qs.get('xlsxPath');
  if (qs.get('sampleId')) state.v8.wideGridSampleId = qs.get('sampleId');
  const qRightTab = qs.get('rightTab');
  if (['report', 'grid', 'diff'].includes(qRightTab)) {
    baseNav.rightTab = qRightTab;
  }

  const handoffParam = qs.get('handoff');
  if (handoffParam) {
    const hRes = await callV1ApiWithFallback(
      fetchV1WithCsrf,
      `/api/studio/handoff?id=${encodeURIComponent(handoffParam)}`,
      { method: 'GET' },
      () => ({ ok: true, handoffId: handoffParam, sourceHost: qs.get('fromHost') || 'workbuddy' }),
    ).catch(() => null);
    const rawHandoff = hRes?.data?.handoff || (hRes?.data?.handoffId ? hRes.data : null);
    state.v8.handoffData = rawHandoff
      ? {
          ...rawHandoff,
          id: rawHandoff.handoffId || rawHandoff.id || handoffParam,
          fromHost: rawHandoff.sourceHost || rawHandoff.fromHost || qs.get('fromHost') || 'workbuddy',
        }
      : { id: handoffParam, handoffId: handoffParam, fromHost: qs.get('fromHost') || 'workbuddy' };
    state.v8.handoffExpanded = true;
    state.v8.handoffIncorporated = state.v8.handoffData.handoffStatus === 'incorporated';
    if (!baseNav.isEmbed) {
      baseNav.activeScreen = 'project';
      baseNav.activeScenario = qs.get('scenario') || 'itsm';
      baseNav.triView = 'wizard';
    }
  }
  if (baseNav.rightTab === 'grid' && (state.v8.wideGridXlsxPath || state.v8.wideGridSampleId)) {
    await loadWideGridPageData(false).catch(() => {});
  }
  void fetchUiPacksState().then(() => { if (state.v8?.uiPacksDrawerOpen) renderUiPacksDrawer(); });
  if (isDemoMode && baseNav.activeScenario === 'studio') {
    await refreshStudioOrchestrationIfIdle({ render: false });
  }
  bindV8ShellEvents();
  for (const [sid, s] of Object.entries(baseNav.wizardBySlice)) {
    state.baselineSlicesById[sid] = JSON.parse(JSON.stringify(s));
  }

  const bootSyncClean = isCleanShellActive() && !isCleanReadOnlyConsumer();
  if (initialRepo) {
    const initTasks = [selectRepo(initialRepo, { skipRender: true })];
    if (isCleanShellActive() || baseNav.activeScenario === 'real_project' || baseNav.isEmbed) {
      initTasks.push(fetchRealOrchestration(initialRepo, { force: true }).catch(() => null));
    }
    if (baseNav.isEmbed && !isDemoMode) {
      initTasks.push(
        apiJson(`/api/studio/runtime?repo=${encodeURIComponent(initialRepo)}`)
          .then(rt => { state.runtime = rt; state.runtimeRepoId = initialRepo; return rt; })
          .catch(() => null),
      );
    }
    if (bootSyncClean) {
      initTasks.push(hydrateCleanExploreSession(initialRepo, { replaceTurns: false }).catch(() => null));
    }
    await Promise.all(initTasks);
  } else if (bootSyncClean) {
    await hydrateCleanExploreSession(null, { replaceTurns: false }).catch(() => null);
  }
  state.persistedSidebarExplicit = uiStateRes?.state?.sidebarCollapsed === true ? true : null;
  state.bootLoaded = true;
  syncAutoSidebarState({
    showFirstCollapseToast: Boolean(!isDemoMode && !baseNav.isEmbed && state.snap?.configStatus !== 'unconfigured'),
  });
  if (!window.__studioSidebarResizeBound) {
    window.__studioSidebarResizeBound = true;
    window.addEventListener('resize', () => {
      if (getSidebarPref() === 'auto' && state.navState) {
        const prev = Boolean(state.navState.sidebarCollapsed);
        syncAutoSidebarState({ showFirstCollapseToast: false });
        if (Boolean(state.navState.sidebarCollapsed) !== prev) {
          renderV8Sidebar();
        }
      }
    });
  }
  updateTopbarSummary();

  state.tab = normalizeUiTab(initialTab);
  if (state.tab !== 'guide') {
    state.lastNonGuideLegacyTab = state.tab;
  }
  if (isCleanShellActive()) {
    const roConsumer = isCleanReadOnlyConsumer();
    const rawUrlTab = qs.get('tab') || init.defaultTab || '';
    const defaultClean = roConsumer ? 'release' : 'dialogue';
    state.cleanTab = roConsumer
      ? 'release'
      : resolveCleanTabFromUrl(rawUrlTab, qs.get('mode'), defaultClean);
    if (!roConsumer && handoffParam && state.v8?.handoffData) {
      const dlg = ensureCleanShellState(state).dialogue;
      const keyRepo = initialRepo || 'default';
      dlg.handoffByRepo[keyRepo] = { ok: true, ...state.v8.handoffData };
      dlg.activeToolDrawer = 'handoff';
      state.cleanTab = 'dialogue';
    }
    if (state.cleanTab !== 'guide') {
      state.lastNonGuideCleanTab = state.cleanTab;
    }
    renderTriView();
  } else if (resolvedInit.triView === 'overview' && resolvedInit.developerDetailsExpanded) {
    switchTab(initialTab);
  } else {
    renderTriView();
  }
  document.body.dataset.studioReady = '1';
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (document.body) document.body.dataset.sidebarAnim = '1';
    });
  });

  if (uiStateRes?.recoveredFromCorrupt && uiStateRes?.notice) {
    showStudioToast(uiStateRes.notice, { tone: 'warn', durationMs: 0 });
  }

  try {
    if (state._tabSync) state._tabSync.close();
    let tabSyncCount = 0;
    state._tabSync = createStudioTabSync({
      onRemoteMessage: async msg => {
        if (msg.type === 'review-mutated' && msg.repoId && state.repoId && msg.repoId !== state.repoId) {
          return;
        }
        tabSyncCount += 1;
        if (document.body) {
          document.body.dataset.studioTabSyncCount = String(tabSyncCount);
          document.body.dataset.studioLastTabSyncType = String(msg.type || 'unknown');
        }
        const activeSlice = getActiveWizardSlice();
        const hasUnsavedReviewDraft = state.drafts instanceof Map && state.drafts.size > 0;
        const hasUnsavedComposer = Boolean(
          String(state.focusChatInput || '').trim()
          || String(state._cleanShell?.dialogue?.composerText || '').trim()
          || String(activeSlice?.pauseSupplementDraft || '').trim()
          || activeSlice?.draftDirty,
        );
        const hasConflict = msg.type === 'review-mutated' ? hasUnsavedReviewDraft : hasUnsavedComposer;
        if (hasConflict) {
          if (document.body) document.body.dataset.studioTabConflict = '1';
          showStudioToast('其他标签页刚刚保存了变更，已保留你当前未保存的草稿，请核对后再提交', { tone: 'warn', durationMs: 5500 });
          return;
        }
        if (document.body?.dataset?.studioTabConflict) {
          delete document.body.dataset.studioTabConflict;
        }
        if (msg.type === 'review-mutated') {
          if (isCleanShellActive()) {
            scheduleCleanSseRefresh({ refresh: true });
          } else {
            const fresh = await apiJson('/api/studio/state').catch(() => null);
            if (fresh) {
              state.decisions = fresh.decisions || {};
              state.annotations = fresh.annotations || [];
              updateTopbarSummary();
              renderActiveTab();
            }
          }
          showStudioToast('已同步其他标签页的最新审阅变更', { tone: 'zinc', durationMs: 2500 });
          return;
        }
        if (msg.type === 'ui-state-saved') {
          const freshUi = await apiJson('/api/studio/ui-state').catch(() => null);
          const nextUi = freshUi?.uiState || (freshUi?.schemaVersion === 2 ? freshUi : null);
          if (freshUi && freshUi.ok !== false && nextUi && typeof nextUi === 'object') {
            state.navState = { ...(state.navState || {}), ...nextUi };
            if (isCleanShellActive()) {
              syncFirstRunOnboardingBar();
              renderTriShellTopbar();
              renderEnvPill();
            } else {
              renderTriView();
            }
          }
          showStudioToast('已同步其他标签页保存的工作台状态', { tone: 'zinc', durationMs: 2500 });
        }
      },
    });
  } catch {}

  let rtRefreshTimer = null;
  try {
    const es = new EventSource('/api/studio/events');
    es.addEventListener('connected', () => { state.rtSseStatus = 'connected'; });
    es.addEventListener('review-change', async () => {
      if (isCleanShellActive()) {
        scheduleCleanSseRefresh({ refresh: true });
        return;
      }
      const fresh = await apiJson('/api/studio/state');
      state.decisions = fresh.decisions || {};
      state.annotations = fresh.annotations || [];
      updateTopbarSummary();
    });
    es.addEventListener('catalog-change', async () => {
      if (isCleanShellActive()) {
        scheduleCleanSseRefresh({ refresh: true, includeOrch: true, includeEnv: true, updateSidebar: true });
        return;
      }
      const repoSuffix = state.repoId ? `&repo=${encodeURIComponent(state.repoId)}` : '';
      const fresh = await apiJson(`/api/studio/state?refresh=1${repoSuffix}`);
      state.lifecycleSummary = fresh.lifecycle || state.lifecycleSummary;
      if (typeof fresh.ownsLifecycleMatrix === 'boolean') {
        syncRepoLifecycleOwnership(state.repoId, fresh.ownsLifecycleMatrix);
      }
      state.lifecycleData = null;
      syncLifecycleTabVisibility();
      await applyEcosystemUpdate(fresh.ecosystem);
    });
    es.addEventListener('runtime-change', () => {
      state.rtSseStatus = 'connected';
      if (isCleanShellActive()) {
        if (state.repoId) void loadStudioSessionsForRepo(state.repoId, { force: true });
        scheduleCleanSseRefresh({
          refresh: true,
          includeOrch: state.cleanTab === 'orchestration',
          includeEnv: true,
        });
        return;
      }
      if (state.tab === 'runtime') {
        if (rtRefreshTimer) clearTimeout(rtRefreshTimer);
        rtRefreshTimer = setTimeout(() => {
          rtRefreshTimer = null;
          renderRuntimePanel();
        }, 200);
      }
    });
    es.onerror = () => { state.rtSseStatus = 'reconnecting'; };
  } catch {}
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  boot();
}
