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

import { t } from '../../i18n.mjs';
import { createInitialFocusState } from '../focus-wizard-ui.mjs';
import { isFrontendReviewDecisionStale } from '../clean-shell/shared-dom.mjs';

export const STATUS_META = {
  pending: { get label() { return t('common.pending_review'); }, badge: 'st-badge st-badge-zinc', dot: '●', tone: 'zinc', color: 'var(--st-zinc-fg)' },
  reviewing: { get label() { return t('common.reviewing'); }, badge: 'st-badge st-badge-indigo', dot: '●', tone: 'indigo', color: 'var(--st-indigo-fg)' },
  changes_requested: { get label() { return t('common.changes_requested'); }, badge: 'st-badge st-badge-amber', dot: '●', tone: 'amber', color: 'var(--st-amber-fg)' },
  approved: { get label() { return t('common.passed'); }, badge: 'st-badge st-badge-emerald', dot: '●', tone: 'emerald', color: 'var(--st-emerald-fg)' },
  deferred: { get label() { return t('common.deferred'); }, badge: 'st-badge st-badge-purple', dot: '●', tone: 'purple', color: 'var(--st-purple-fg)' },
};
export const state = {
  tab: 'graph',
  repoId: null,
  repos: [],
  decisions: {},
  annotations: [],
  guide: null,
  studioVersion: null,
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
  wbProfileKind: null,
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
  execRemoveOrphans: false,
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
  overflowMenuOpen: false,
  healthPopoverOpen: false,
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

export const isDemoMode = typeof location !== 'undefined'
  && new URLSearchParams(location.search || '').get('demo') === '1';

const MANAGED_LEGACY_PANEL_IDS = ['st-panel-graph', 'st-panel-review', 'st-panel-lifecycle', 'st-panel-runtime', 'st-panel-guide'];

export function parkManagedPanelsHome() {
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

export function adoptManagedPanel(panelId, slotEl) {
  const p = document.getElementById(panelId);
  if (!p || !slotEl) return null;
  p.hidden = false;
  p.classList?.remove?.('hidden');
  slotEl.replaceChildren(p);
  return p;
}

export const CLEAN_TAB_LABELS = Object.freeze({
  get dialogue() { return t('common.concept_dialogue_ui_0311'); },
  get requirements() { return t('common.requirement_list'); },
  get graph() { return t('common.artifact_graph'); },
  get orchestration() { return t('common.develop_task_ui_0314'); },
  get tests() { return t('common.tests_blind_eval'); },
  get release() { return t('common.trial_release_ui_0316'); },
  get lifecycle() { return t('common.ecosystem_expansion_matrix'); },
  get guide() { return t('common.manual'); },
});
export const MACRO_STAGE_TO_CLEAN_TAB = Object.freeze({
  clarify: 'dialogue',
  design: 'requirements',
  build: 'orchestration',
  verify: 'tests',
  release: 'release',
});

export const MACRO_STAGE_SHORT_LABELS = Object.freeze({
  get clarify() { return t('common.concept_dialogue'); },
  get design() { return t('common.proposal_design'); },
  get build() { return t('common.develop_task'); },
  get verify() { return t('common.tests_blind_eval_ui_0506'); },
  get release() { return t('common.trial_release'); },
});
export const CLARIFY_DIM_FALLBACK = Object.freeze([
  { id: 'D1', get label() { return t('common.x_1'); } },
  { id: 'D2', get label() { return t('common.x_2_boundary_dependency'); } },
  { id: 'D3', get label() { return t('common.x_3_acceptance_criteria_basis'); } },
  { id: 'D4', get label() { return t('common.x_4_wrong_case_acceptance'); } },
]);
export const GUIDE_CHAPTER_META = Object.freeze([
  { id: 'guide_visual', get label() { return t('common.action_step'); }, targetId: 'st-guide-manual-visual-host' },
  { id: 'guide_why', get label() { return t('common.problem'); }, targetId: 'st-guide-sec-why' },
  { id: 'guide_start', get label() { return t('common.threshold'); }, targetId: 'st-guide-sec-start' },
  { id: 'guide_roles', get label() { return t('common.role_select'); }, targetId: 'st-guide-sec-roles' },
  { id: 'guide_anatomy', get label() { return t('common.page_ui'); }, targetId: 'st-guide-sec-anatomy' },
  { id: 'guide_diagrams', get label() { return t('common.text'); }, targetId: 'st-guide-sec-diagrams' },
  { id: 'guide_faq', get label() { return t('common.text_ui_1005'); }, targetId: 'st-guide-sec-faq' },
]);
export const MACRO_STAGE_COMPACT_MAP = Object.freeze({
  clarify: { num: '①', get short() { return t('common.concept'); } },
  design: { num: '②', get short() { return t('common.design'); } },
  build: { num: '③', get short() { return t('common.develop'); } },
  verify: { num: '④', get short() { return t('common.tests'); } },
  release: { num: '⑤', get short() { return t('common.release'); } },
});
export const el = (tag, text, cls) => {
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

export const elRich = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) appendRichInline(n, text, document);
  return n;
};

export function resolveStudioItemByPageId(pageId) {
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

export function qualifiedTarget(rawTarget, repoId = state.repoId) {
  if (!rawTarget) return '';
  if (String(rawTarget).startsWith('repo:')) return rawTarget;
  return repoId ? `repo:${repoId}:${rawTarget}` : rawTarget;
}

export function getTargetAnnotations(rawTarget, repoId = state.repoId) {
  const q = qualifiedTarget(rawTarget, repoId);
  return state.annotations.filter(a => a.target === q);
}

export function getEffectiveStatus(rawTarget, repoId = state.repoId) {
  const q = qualifiedTarget(rawTarget, repoId);
  const dec = state.decisions[q];
  let exp = dec?.status || 'pending';
  if (exp === 'approved' && state.snap && state.snap.repoId === repoId && Array.isArray(state.snap.reviewItems)) {
    const item = state.snap.reviewItems.find(it => it && (it.target === rawTarget || it.uid === rawTarget));
    if (isFrontendReviewDecisionStale(dec, item)) {
      exp = 'pending';
    }
  }
  if (exp === 'approved' || exp === 'changes_requested' || exp === 'deferred') return exp;
  if (state.annotations.some(a => a.target === q && !a.resolved)) return 'reviewing';
  if (exp === 'reviewing') return 'reviewing';
  return 'pending';
}

function hasValidIndependentReceiptLocal(item, strictIndependent = false) {
  const rev = item?.independentReview;
  if (!rev || typeof rev !== 'object' || rev.isPassing === false) return false;
  const statusToken = String(rev.status || '').trim().toLowerCase();
  const hashStatusToken = String(rev.hashStatus || '').trim().toLowerCase();
  const hashMatched = (statusToken === 'matched' || (!statusToken && hashStatusToken === 'matched'))
    && (!hashStatusToken || hashStatusToken === 'matched');
  if (!hashMatched || String(rev.verdict || '').trim().toUpperCase() !== 'PASS') return false;
  if (String(rev.independenceStatus || '').trim().toLowerCase() === 'same_family_self_review') return false;
  return strictIndependent ? rev.independent === true : rev.independent !== false;
}

export function countRepoProgress(repo) {
  const prefix = `repo:${repo.id}:`;
  const cachedProgress = state._reviewProgressCacheByRepo?.get(repo.id) || null;
  const rawTier = repo?.repoTier
    || repo?.tier
    || repo?.reviewSummary?.repoTier
    || repo?.foundationAlignment?.repoTier
    || state?.snap?.reviewSummary?.repoTier
    || state?.lifecycleByRepo?.[repo.id]?.reviewSummary?.repoTier
    || '';
  const isSupportTier = String(rawTier).trim().toLowerCase() === 'support';
  let approved = 0, reviewing = 0, changes = 0, deferred = 0, unresolvedAnnotations = 0;
  let activeTotal = 0, baselineTotal = 0, referenceTotal = 0, activePending = 0, missingIndependentReceiptCount = 0;
  let approvedButMissingReceiptCount = 0, humanApproved = 0, humanChanges = 0, humanDeferred = 0;

  for (const a of state.annotations) {
    if (a?.target?.startsWith(prefix) && !a.resolved) {
      unresolvedAnnotations++;
    }
  }

  const hasSnapItems = Boolean(state.snap && state.snap.repoId === repo.id && Array.isArray(state.snap.reviewItems));
  if (!hasSnapItems && cachedProgress && (state.repoSyncing || !state.snap || state.snap.repoId !== repo.id)) {
    return {
      ...cachedProgress,
      unresolvedAnnotations,
      hasUnreviewedBlocking: Boolean(cachedProgress.blockingCount > 0 || unresolvedAnnotations > 0),
    };
  }
  if (hasSnapItems) {
    const seen = new Set(), missingReceiptKeys = new Set();
    for (const item of state.snap.reviewItems) {
      if (!item || typeof item !== 'object') continue;
      if (item.isMachineContract || item.reviewScope === 'reference' || item.isTestSpec) {
        referenceTotal++;
        continue;
      }
      const raw = item.target || item.uid;
      if (raw) seen.add(raw);
      const q = qualifiedTarget(raw, repo.id);
      const dec = state.decisions[q];
      let s = getEffectiveStatus(raw, repo.id);
      if (s === 'approved' && isFrontendReviewDecisionStale(dec, item)) {
        s = state.annotations.some(a => a.target === q && !a.resolved) ? 'reviewing' : 'pending';
      }
      if (item.reviewScope === 'baseline') {
        baselineTotal++;
        if (s === 'changes_requested') changes++;
        else if (s === 'reviewing') reviewing++;
        continue;
      }
      activeTotal++;
      if (s === 'approved') humanApproved++;
      else if (s === 'changes_requested') humanChanges++;
      else if (s === 'deferred') humanDeferred++;
      if (isSupportTier) {
        const hasStrictPass = hasValidIndependentReceiptLocal(item, true);
        if (!hasStrictPass) {
          const relPath = String(item.path || item.relPath || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
          missingReceiptKeys.add(relPath ? `path:${relPath}` : `uid:${raw || activeTotal}`);
        }
        if (s === 'changes_requested') changes++;
        else if (s === 'approved') {
          if (hasStrictPass) approved++;
          else approvedButMissingReceiptCount++;
        } else if (s === 'reviewing') reviewing++;
        else if (s === 'deferred') deferred++;
        else activePending++;
      } else {
        const hasMatchedPassReceipt = hasValidIndependentReceiptLocal(item, false);
        if (s === 'changes_requested') changes++;
        else if (s === 'approved' || (s === 'pending' && hasMatchedPassReceipt)) approved++;
        else if (s === 'reviewing') reviewing++;
        else if (s === 'deferred') deferred++;
        else activePending++;
      }
    }
    for (const k of Object.keys(state.decisions)) {
      if (!k.startsWith(prefix)) continue;
      const raw = k.slice(prefix.length);
      if (seen.has(raw)) continue;
      const s = getEffectiveStatus(raw, repo.id);
      if (s === 'changes_requested') changes++;
      else if (s === 'reviewing') reviewing++;
    }
    missingIndependentReceiptCount = missingReceiptKeys.size;
    const humanDecided = humanApproved + humanChanges + humanDeferred;
    const humanPending = Math.max(0, activeTotal - humanDecided);
    const decided = Math.max(approved + changes + deferred, humanDecided);
    const blockingCount = activePending + reviewing + changes + deferred + approvedButMissingReceiptCount;
    const progressResult = {
      approved,
      reviewing,
      changes,
      deferred,
      unresolvedAnnotations,
      decided,
      humanApproved,
      humanDecided,
      humanPending,
      total: activeTotal,
      activeTotal,
      activePending,
      missingIndependentReceiptCount,
      baselineTotal,
      referenceTotal,
      blockingCount,
      hasUnreviewedBlocking: blockingCount > 0 || unresolvedAnnotations > 0,
    };
    if (!state._reviewProgressCacheByRepo) state._reviewProgressCacheByRepo = new Map();
    state._reviewProgressCacheByRepo.set(repo.id, progressResult);
    return progressResult;
  }

  const targets = new Set();
  for (const k of Object.keys(state.decisions)) if (k.startsWith(prefix)) targets.add(k.slice(prefix.length));
  for (const a of state.annotations) {
    if (a?.target?.startsWith(prefix)) targets.add(a.target.slice(prefix.length));
  }
  for (const raw of targets) {
    const s = getEffectiveStatus(raw, repo.id);
    if (s === 'approved') approved++;
    else if (s === 'reviewing') reviewing++;
    else if (s === 'changes_requested') changes++;
    else if (s === 'deferred') deferred++;
  }
  const cached = state.repoCountsCache?.get(repo.id);
  const total = cached?.reviewableCount ?? Math.max(repo.reviewableCount || 0, targets.size);
  const decided = approved + changes + deferred;
  const fallbackPending = Math.max(0, total - decided - reviewing);
  const blockingCount = fallbackPending + reviewing + changes + deferred;
  return {
    approved,
    reviewing,
    changes,
    deferred,
    unresolvedAnnotations,
    decided,
    humanApproved: approved,
    humanDecided: decided,
    humanPending: Math.max(0, total - decided),
    total,
    activeTotal: total,
    activePending: fallbackPending,
    baselineTotal: 0,
    referenceTotal: 0,
    blockingCount,
    hasUnreviewedBlocking: blockingCount > 0 || unresolvedAnnotations > 0,
  };
}

export function formatDurationMs(ms) {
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

export function formatIsoShort(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function sanitizeSidebarLabel(text) {
  return String(text ?? '')
    .replaceAll('\u00b7', ' / ')
    .replace(/\bYAML\b/gi, t('common.config'))
    .replace(/\bJSON\b/gi, t('common.data'))
    .replace(/\bSchema\b/gi, t('common.spec'))
    .replace(/\bAST\b/gi, t('common.tree'))
    .replace(/\brootDigest\b/gi, t('common.project_summary'))
    .replace(/\bverifiedReleaseId\b/gi, t('common.online_version'))
    .replace(/技能[组]/g, t('common.skill_family'));
}

export function normalizeUiTab(raw) {
  const tabKey = String(raw ?? '').trim().toLowerCase();
  if (tabKey === 'overview' || tabKey === 'release') return 'guide';
  if (tabKey === 'monitor' || tabKey === 'orchestration' || tabKey === 'tests') return 'runtime';
  if (tabKey === 'wizard' || tabKey === 'guided' || tabKey === 'dialogue') return 'workbench';
  if (tabKey === 'requirements') return 'review';
  return ['workbench', 'lifecycle', 'guide', 'graph', 'review', 'runtime'].includes(tabKey) ? tabKey : 'graph';
}

export function stopLockTicker() {
  if (runtimeRefs.lockTickTimer) {
    clearInterval(runtimeRefs.lockTickTimer);
    runtimeRefs.lockTickTimer = null;
  }
}

export function wrapProseTable(tbl) {
  const wrap = el('div', null, 'st-table-wrap');
  wrap.append(tbl);
  return wrap;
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

export const V8_WIZARD_SCENARIOS = new Set(['itsm', 'itsm_revision', 'travel', 'code_review', 'scratch_quote', 'scratch_blank']);


export const runtimeRefs = {
  lockTickTimer: null,
  graphAbortCtrl: null,
};

export const appActions = Object.create(null);
export function registerAppActions(actions) {
  Object.assign(appActions, actions);
}
