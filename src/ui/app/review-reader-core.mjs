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
// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// @design design-studio-ui-architecture
// 审阅导航、草稿键、审阅结论提交与批注变更底层核心逻辑

import { t, resolveServerMessage } from '../../i18n.mjs';
import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import { computeActiveReviewGateState } from '../clean-shell/shared-dom.mjs';
import { syncStage2ReviewTallyStripInDom } from '../clean-shell/stage2-tally-sync.mjs';
import { normalizeLegacyDevTab } from '../tri-shell-state.mjs';
import {
  STATUS_META,
  appActions,
  getEffectiveStatus,
  getTargetAnnotations,
  normalizeUiTab,
  runtimeRefs,
  state,
  stopLockTicker,
} from './state-and-dom.mjs';
import {
  apiJson,
  clearStudioToast,
  closeRepoPopover,
  showStudioToast,
} from './api-and-feedback.mjs';

export function getDraftKey(uid, repoId = state.repoId) {
  return uid ? `${repoId || ''}::${uid}` : '';
}

export function focusColdReviewPanel({ targetPath = null, switchToDialogue = false } = {}) {
  const cleanDlg = ensureCleanShellState(state).dialogue;
  const rel = String(targetPath || '').trim().replace(/\\/g, '/');
  if (rel) cleanDlg.coldReviewTargetPath = rel;
  cleanDlg.coldReviewFoldOpen = true;
  if (typeof document !== 'undefined') {
    const inlineHost = document.querySelector?.('[data-testid="stage2-cold-review-inline-host"]');
    const inlineFold = inlineHost?.querySelector?.('[data-testid="dialogue-cold-review-fold"]');
    if (inlineHost || inlineFold) {
      if (inlineFold) inlineFold.open = true;
      const focusTarget = inlineFold?.querySelector?.('summary') || inlineHost?.querySelector?.('summary');
      const scrollTarget = inlineHost || inlineFold;
      scrollTarget?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      focusTarget?.focus?.({ preventScroll: true });
      return true;
    }
  }
  if (!switchToDialogue) return false;
  appActions.switchCleanTab?.('dialogue');
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      const toolsFold = document.querySelector?.('[data-testid="dialogue-tools-fold"]');
      const coldFold = document.querySelector?.('[data-testid="dialogue-cold-review-fold"]');
      if (toolsFold) toolsFold.open = true;
      if (coldFold) coldFold.open = true;
      const target = coldFold || toolsFold;
      target?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      const focusTarget = coldFold?.querySelector?.('summary') || toolsFold?.querySelector?.('summary');
      focusTarget?.focus?.({ preventScroll: true });
    });
  }
  return false;
}

export function hasSavedDraft(uid, repoId = state.repoId) {
  const d = state.drafts.get(getDraftKey(uid, repoId));
  return Boolean(d && (d.ann?.trim() || d.note?.trim()));
}

export function switchTab(nextTab) {
  if (appActions.isCleanShellActive()) {
    const raw = String(nextTab ?? '').trim().toLowerCase();
    const cs = ensureCleanShellState(state);
    if (raw === 'review') {
      cs.requirements.subView = 'review';
      appActions.switchCleanTab('requirements');
      return;
    }
    if (raw === 'runtime' || raw === 'monitor') {
      cs.orchestration.subView = 'runtime';
      appActions.switchCleanTab('orchestration');
      return;
    }
    appActions.switchCleanTab(appActions.resolveCleanTabFromUrl(raw, null, 'graph'));
    return;
  }
  nextTab = normalizeUiTab(nextTab);
  const prevTab = state.tab;
  if (nextTab !== 'guide') {
    state.lastNonGuideLegacyTab = nextTab;
  }
  clearStudioToast();
  closeRepoPopover();
  appActions.closeEnvPopover();
  appActions.closeSecurityPopover();
  appActions.closeModuleDropdown();
  if (typeof document !== 'undefined') {
    document.getElementById('st-wizard-modal')?.remove();
    document.getElementById('st-rework-return-backdrop')?.remove();
  }
  if (state.navState) {
    state.navState.triView = 'overview';
    state.navState.developerDetailsExpanded = true;
    state.navState.overviewCursor.devDetailsActiveTab = normalizeLegacyDevTab(nextTab);
  }
  state.uiMode = 'architect';
  if (nextTab !== 'runtime') stopLockTicker();
  if (nextTab !== 'graph' && runtimeRefs.graphAbortCtrl) {
    runtimeRefs.graphAbortCtrl.abort();
    runtimeRefs.graphAbortCtrl = null;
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
  appActions.syncCleanModuleTabs();
  appActions.renderTopContextBars();
  appActions.renderTriShellTopbar();
  appActions.syncTriPanelVisibility();
  appActions.mountOverviewContentOnly();
  appActions.renderActiveTab();
}

export async function jumpToRepoAndItem(targetRepoId, targetUidOrCode, nextTab = 'review', nextReviewMode = 'reader') {
  const changedRepo = Boolean(targetRepoId && targetRepoId !== state.repoId);
  if (changedRepo) {
    await appActions.selectRepo(targetRepoId, { skipRender: true });
  }
  if (targetUidOrCode && state.snap) {
    const clean = String(targetUidOrCode).trim();
    const list = [...(state.snap.reviewItems || []), ...(state.snap.nodes || [])];
    const hit = list.find(i => i.uid === clean || i.target === clean || i.code === clean)
      || list.find(i => clean.includes(':') && (i.uid === clean || i.code === clean.split(':').slice(1).join(':')));
    if (hit) {
      state._reviewUserSelected = true;
      state.selectedUid = hit.uid;
    }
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

export function findNextPendingHumanItem(currentUid = state.selectedUid) {
  const list = state.snap?.reviewItems ?? [];
  if (!list.length) return { item: null, allCompleted: false };
  const activeHuman = list.filter(
    i => i && !i.isMachineContract && i.reviewScope !== 'reference' && i.reviewScope !== 'baseline' && !i.isTestSpec,
  );
  const hasBaseline = list.some(i => i?.reviewScope === 'baseline');
  if (activeHuman.length === 0 && hasBaseline) {
    return { item: null, allCompleted: true };
  }
  const humanOnly = activeHuman.length > 0 ? activeHuman : list.filter(i => !i.isMachineContract);
  const pool = humanOnly.length > 0 ? humanOnly : list;
  const idx = currentUid ? pool.findIndex(i => i.uid === currentUid) : -1;
  const ordered = idx >= 0 ? [...pool.slice(idx + 1), ...pool.slice(0, idx + 1)] : pool;
  for (const item of ordered) {
    if (item.uid === currentUid && pool.length > 1) continue;
    const eff = getEffectiveStatus(item.target || item.uid);
    if (eff === 'pending' || eff === 'reviewing' || eff === 'changes_requested') return { item, allCompleted: false };
  }
  const curItem = pool.find(i => i.uid === currentUid);
  const curEff = curItem ? getEffectiveStatus(curItem.target || curItem.uid) : null;
  if (curItem && (curEff === 'pending' || curEff === 'reviewing' || curEff === 'changes_requested')) {
    return { item: curItem, allCompleted: false };
  }
  return { item: null, allCompleted: true };
}

export function startGuidedReview() {
  const { item, allCompleted } = findNextPendingHumanItem(null);
  if (item) state.selectedUid = item.uid;
  else if (allCompleted) showStudioToast(t('requirements.current_repo_review_items_all_signoff_done'), { tone: 'emerald' });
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

export const DECISION_PROGRESS_SYNC_DEBOUNCE_MS = 450;
let decisionProgressSyncTimer = null;
let decisionProgressSyncRepoId = null;

function scheduleDecisionLifecycleSync(repoId, delayMs = DECISION_PROGRESS_SYNC_DEBOUNCE_MS) {
  if (!repoId) return;
  decisionProgressSyncRepoId = repoId;
  if (decisionProgressSyncTimer) {
    clearTimeout(decisionProgressSyncTimer);
    decisionProgressSyncTimer = null;
  }
  const waitMs = Number.isFinite(Number(delayMs)) && Number(delayMs) >= 0 ? Number(delayMs) : DECISION_PROGRESS_SYNC_DEBOUNCE_MS;
  decisionProgressSyncTimer = setTimeout(() => {
    const targetRepo = decisionProgressSyncRepoId;
    decisionProgressSyncTimer = null;
    decisionProgressSyncRepoId = null;
    if (!targetRepo || (state.repoId && state.repoId !== targetRepo)) return;
    state._lastLocalReviewMutationAt = Date.now();
    void apiJson(`/api/studio/repo?repo=${encodeURIComponent(targetRepo)}&module=requirements`)
      .then(r => {
        state._lastLocalReviewMutationAt = Date.now();
        if (r?.lifecycleProgress && (!state.repoId || state.repoId === targetRepo)) {
          state.lifecycleProgress = r.lifecycleProgress;
          appActions.syncCleanModuleTabs?.();
        }
      })
      .catch(() => null);
  }, waitMs);
  decisionProgressSyncTimer?.unref?.();
}

export async function submitDecision(rawTarget, status, note, andAdvance = false, undoContext = null, { syncDebounceMs = DECISION_PROGRESS_SYNC_DEBOUNCE_MS } = {}) {
  if (!state.writable) {
    showStudioToast(t('requirements.current_places_readonly_mode_readonly_none_write_review_conclusion'), { tone: 'warn' });
    return;
  }
  const scrollSnap = andAdvance ? null : captureReviewScroll();
  const payload = { repo: state.repoId, target: rawTarget, status };
  if (note !== undefined) payload.note = note;
  state._lastLocalReviewMutationAt = Date.now();
  try {
    const res = await apiJson('/api/studio/decisions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    state._lastLocalReviewMutationAt = Date.now();
    state.decisions = res.decisions || {};
    state._reviewStateHydrated = true;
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
      if (nextItem) {
        state._reviewUserSelected = true;
        state.selectedUid = nextItem.uid;
        state.activeDocumentId = nextItem.uid;
        state.selectedAnchor = null;
      } else finishedAll = allCompleted;
    }
    if (appActions.isCleanShellActive?.() && state.cleanTab === 'requirements') state.tab = 'review';
    appActions.updateTopbarSummary();
    appActions.syncCleanModuleTabs?.();
    syncStage2ReviewTallyStripInDom(typeof document !== 'undefined' ? document : null, computeActiveReviewGateState(state, state.snap, state.repoId));
    appActions.refreshCleanRequirementsSummaryStrip?.();
    appActions.renderActiveTab();
    restoreReviewScroll(scrollSnap);
    if (state.repoId) {
      scheduleDecisionLifecycleSync(state.repoId, syncDebounceMs);
    }

    const unresolvedCount = getTargetAnnotations(rawTarget).filter(a => !a.resolved).length;
    if (status === 'pending' && unresolvedCount > 0) {
      showStudioToast(t('requirements.conclusion_current_unresolvedcount_items_annotation_status_keep_reviewing', { unresolved_count: unresolvedCount }), {
        tone: 'warn',
        durationMs: 5500,
      });
    } else if (undoContext) {
      const stLbl = (STATUS_META[status] || STATUS_META.pending).label;
      const gateAfter = andAdvance && finishedAll
        ? computeActiveReviewGateState(state, state.snap, state.repoId)
        : null;
      const missingIndep = Number(gateAfter?.missingIndependentReceiptCount || 0);
      if (andAdvance && finishedAll && missingIndep > 0) {
        showStudioToast(
          t('requirements.all_signed_missing_independent_cold_review_hint', { missing_indep: missingIndep }),
          {
            tone: 'amber',
            durationMs: 6500,
            actionLabel: t('requirements.expand_cold_review_launcher'),
            onAction: () => { focusColdReviewPanel({}); },
          },
        );
      } else if (andAdvance && finishedAll) {
        showStudioToast(t('requirements.all_signed_double_ready_next_stage_hint'), {
          tone: 'emerald',
          durationMs: 6000,
          actionLabel: t('requirements.go_develop_task'),
          onAction: () => appActions.switchCleanTab('orchestration'),
        });
      } else {
        showStudioToast(t('requirements.reader_status_updated', { code: undoContext.code, status: stLbl }), {
          tone: 'emerald',
          durationMs: 5500,
          actionLabel: andAdvance ? t('requirements.undo_docs') : t('requirements.undo_action'),
          onAction: async () => {
            state._lastLocalReviewMutationAt = Date.now();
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
            state._lastLocalReviewMutationAt = Date.now();
            const undoTab = (appActions.isCleanShellActive?.() ? state.cleanTab === 'graph' : state.tab === 'graph') ? 'graph' : 'review';
            await jumpToRepoAndItem(undoContext.repoId, undoContext.prevUid, undoTab, 'reader');
            const fresh = await apiJson('/api/studio/state');
            state.decisions = fresh.decisions || {};
            if (appActions.isCleanShellActive?.() && state.cleanTab === 'requirements') state.tab = 'review';
            appActions.updateTopbarSummary();
            appActions.syncCleanModuleTabs?.();
            appActions.refreshCleanRequirementsSummaryStrip?.();
            appActions.renderActiveTab();
          },
        });
      }
    }
  } catch (err) {
    showStudioToast(t('requirements.save_review_conclusion_failed_err_message', { message: resolveServerMessage(err, 'common.status.failed') }), { tone: 'error' });
  }
}

export async function mutateAnnotation(payload, { silentRender = false } = {}) {
  state._lastLocalReviewMutationAt = Date.now();
  if (!state.writable) {
    showStudioToast(t('requirements.current_places_readonly_mode_readonly_none_annotation'), { tone: 'warn' });
    return false;
  }
  const scrollSnap = captureReviewScroll();
  try {
    const res = await apiJson('/api/studio/annotations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: state.repoId, ...payload }),
    });
    state._lastLocalReviewMutationAt = Date.now();
    state.annotations = res.annotations || [];
    if (res.decisions) {
      state.decisions = res.decisions;
      state._reviewStateHydrated = true;
    }
    state._tabSync?.broadcast({
      type: 'review-mutated',
      repoId: state.repoId || null,
      target: payload?.target || null,
    });
    appActions.updateTopbarSummary();
    appActions.syncCleanModuleTabs?.();
    appActions.refreshCleanRequirementsSummaryStrip?.();
    if (!silentRender) {
      if (appActions.isCleanShellActive?.() && state.cleanTab === 'requirements') state.tab = 'review';
      appActions.renderActiveTab();
      restoreReviewScroll(scrollSnap);
    }
    return true;
  } catch (err) {
    showStudioToast(t('requirements.save_annotation_failed_err_message', { message: resolveServerMessage(err, 'common.status.failed') }), { tone: 'error' });
    return false;
  }
}

export function resolveCompanionItem(item) {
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
