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
// 逐篇文档审阅面板（目录树筛选、状态过滤与文档阅读器联动）

import { t } from '../../i18n.mjs';
import {
  computeDisambiguatedLabels,
  extractPathDisambiguator,
  formatEntityHoverTooltip,
  humanizeDocumentBaseTitle,
} from '../../human-semantic-summary.mjs';
import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import { computeActiveReviewGateState, renderReviewTallyStrip } from '../clean-shell/shared-dom.mjs';
import {
  renderColdReviewLauncherPanel,
  renderStage2PanelReceiptArchiveCards,
} from '../clean-shell/dialogue-review-and-compact.mjs';
import {
  hydrateCompletedColdReviewSessionsForStage2,
  refreshStage2GateAfterReceiptChange,
} from '../clean-shell/stage2-receipt-archive.mjs';
import {
  createIndependentReviewPill,
  renderIndependentReviewSummaryBanner,
} from './review-receipts-view.mjs';
import {
  GLOSSARY,
  renderEntityBrief,
} from '../tooltips.mjs';
import { createStatusBadgeNode } from '../tri-shell-state.mjs';
import {
  STATUS_META,
  appActions,
  countRepoProgress,
  el,
  getEffectiveStatus,
  state,
} from './state-and-dom.mjs';
import { apiJson, apiJsonWithSilentCsrf, showStudioToast } from './api-and-feedback.mjs';
import {
  findNextPendingHumanItem,
  focusColdReviewPanel,
  hasSavedDraft,
} from './review-reader-core.mjs';
import { mountDocumentReader } from './review-reader-doc.mjs';
import { renderAlignmentOverview } from './review-reader-alignment.mjs';

export function renderStage2InlineColdReviewLauncher(host, stateArg = state, docRef = document, extraOpts = {}) {
  if (!host) return null;
  const cleanDlg = ensureCleanShellState(stateArg).dialogue;
  const curRepoId = stateArg.repoId || 'default';
  const writable = Boolean(
    stateArg.writable
    && !stateArg.readonly
    && !stateArg.isReadOnlyConsumer
    && stateArg.repoAccessRole !== 'colleague'
    && stateArg.navState?.consumerLockMode !== 'locked_consumer',
  );
  const apiPostFn = typeof extraOpts.apiPost === 'function'
    ? extraOpts.apiPost
    : ((url, bodyObj) => apiJsonWithSilentCsrf(url, bodyObj));
  const apiJsonFn = typeof extraOpts.apiJson === 'function' ? extraOpts.apiJson : apiJson;
  const onToastFn = typeof extraOpts.onToast === 'function' ? extraOpts.onToast : showStudioToast;
  const treeEntries = [...(stateArg.snap?.reviewItems || []), ...(stateArg.snap?.nodes || [])]
    .map(it => ({ relPath: String(it?.relPath || it?.path || '').trim().replace(/\\/g, '/') }))
    .filter(it => it.relPath);
  const inlineColdHost = docRef.createElement('div');
  inlineColdHost.className = 'st-card st-focus-stack';
  inlineColdHost.setAttribute('data-testid', 'stage2-cold-review-inline-host');

  const mountInlineContent = () => {
    inlineColdHost.replaceChildren();
    const sharedOpts = {
      apiJson: apiJsonFn,
      onOpenTab: extraOpts.onOpenTab || (nextTab => appActions.switchCleanTab?.(nextTab)),
      onSessionsChanged: () => {
        if (stateArg.repoId) void appActions.loadStudioSessionsForRepo?.(stateArg.repoId, { force: true });
      },
      onRefreshStage2And3Gates: async () => {
        if (typeof extraOpts.onRefreshStage2And3Gates === 'function') {
          await extraOpts.onRefreshStage2And3Gates();
          return;
        }
        await refreshStage2GateAfterReceiptChange({
          state: stateArg,
          repoId: curRepoId,
          apiJson: apiJsonFn,
          onRefreshGate: () => {
            appActions.syncCleanModuleTabs?.();
            appActions.renderCleanCollabRail?.();
            appActions.renderV8Sidebar?.();
          },
        });
        mountInlineContent();
      },
      onRefreshEnvAndRail: async () => {
        appActions.renderCleanCollabRail?.();
        appActions.renderV8Sidebar?.();
      },
    };
    const rerenderAll = () => {
      mountInlineContent();
      extraOpts.rerenderDialogue?.();
      appActions.renderCleanCollabRail?.();
    };
    const inlineColdPanel = renderColdReviewLauncherPanel(docRef, {
      state: stateArg,
      dlg: cleanDlg,
      opts: sharedOpts,
      curRepoId,
      writable,
      treeEntries,
      apiJson: apiJsonFn,
      apiPost: apiPostFn,
      onToast: onToastFn,
      rerenderDialogue: rerenderAll,
    });
    const archiveCards = renderStage2PanelReceiptArchiveCards(docRef, {
      state: stateArg,
      dlg: cleanDlg,
      curRepoId,
      writable,
      apiPost: apiPostFn,
      onToast: onToastFn,
      opts: sharedOpts,
      rerenderDialogue: rerenderAll,
    });
    if (inlineColdPanel) inlineColdHost.append(inlineColdPanel);
    for (const card of archiveCards) inlineColdHost.append(card);
    return Boolean(inlineColdPanel || archiveCards.length > 0);
  };

  if (!mountInlineContent()) return null;
  void hydrateCompletedColdReviewSessionsForStage2({
    state: stateArg,
    dlg: cleanDlg,
    repoId: curRepoId,
    writable,
    apiJson: apiJsonFn,
    onHydrated: () => {
      if (inlineColdHost.isConnected !== false) mountInlineContent();
    },
  });
  host.append(inlineColdHost);
  return inlineColdHost;
}

export function renderReviewPanel() {
  const host = document.getElementById('st-panel-review');
  const prevSidebar = host.querySelector('.st-review-sidebar');
  const prevSidebarTop = prevSidebar ? prevSidebar.scrollTop : 0;
  host.replaceChildren();
  if (state.repos.length === 0) {
    const empty = el('div', null, 'st-card st-guide-section');
    empty.append(
      el('h3', t('requirements.current_workspace_managed_repo'), ''),
      el('p', t('requirements.artifact_graph_config_yaml_skill_family_dir_start_button_mount_local_project'), 'st-muted-xs'),
    );
    empty.firstChild.style.marginTop = '0';
    const addBtn = el('button', t('requirements.add_local_project'), 'st-btn st-btn-primary');
    addBtn.type = 'button';
    addBtn.disabled = !state.writable;
    addBtn.addEventListener('click', () => appActions.openAddRepoModal({ allowUnconfigured: true }));
    empty.append(addBtn);
    host.append(empty);
    return;
  }
  if (!state.snap) { host.append(el('p', t('requirements.in_progress_load_review_list'), 'st-muted-xs')); return; }

  const totalAlerts = state.alignment?.totalAlerts ?? 0;
  const curRepo = state.repos.find(r => r.id === state.repoId) || null;
  const prog = curRepo ? countRepoProgress(curRepo) : { decided: 0, total: state.snap.reviewItems?.length || 0 };
  const inCleanShell = appActions.isCleanShellActive();
  const banner = el('div', null, 'st-guided-banner');
  const leftControls = el('div', null, 'st-graph-controls');
  const stepFlow = el('div', null, inCleanShell ? 'st-segmented-control' : 'st-step-flow');
  const step1Btn = el(
    'button',
    inCleanShell
      ? totalAlerts > 0 ? t('requirements.alignment_step_title_with_alerts', { alerts: totalAlerts }) : t('requirements.alignment_step_title')
      : totalAlerts > 0 ? t('requirements.alignment_step_title_numbered_with_alerts', { alerts: totalAlerts }) : t('requirements.alignment_step_title_numbered'),
    `${inCleanShell ? 'st-seg-btn' : 'st-step-btn'}${state.reviewMode === 'alignment' ? ' is-active' : ''}`,
  );
  step1Btn.type = 'button';
  step1Btn.addEventListener('click', () => { state.reviewMode = 'alignment'; renderReviewPanel(); });
  const step2Btn = el(
    'button',
    inCleanShell
      ? t('requirements.item_by_item_body_read_reviewed_prog_decided_prog_total', { decided: prog.decided, total: prog.total })
      : t('requirements.item_by_item_review_reviewed_prog_decided_prog_total', { decided: prog.decided, total: prog.total }),
    `${inCleanShell ? 'st-seg-btn' : 'st-step-btn'}${state.reviewMode === 'reader' ? ' is-active' : ''}`,
  );
  step2Btn.type = 'button';
  step2Btn.addEventListener('click', () => { state.reviewMode = 'reader'; renderReviewPanel(); });
  const flatAnns = Array.isArray(state.annotations)
    ? state.annotations
    : (state.annotations instanceof Map
        ? [...state.annotations.values()].flat()
        : Object.values(state.annotations || {}).flat());
  const repoAnnsOpen = flatAnns.filter(a => (
    a && !a.resolved && (!state.repoId || String(a.target || '').startsWith(`${state.repoId}::`) || String(a.target || '').startsWith(`repo:${state.repoId}:`))
  ));
  const step3Btn = el(
    'button',
    inCleanShell
      ? (repoAnnsOpen.length > 0 ? t('requirements.revision_agent_repoannsopen_length', { length: repoAnnsOpen.length }) : t('requirements.go_develop_task'))
      : t('shell.export_stage_report'),
    inCleanShell ? 'st-btn st-btn-xs' : 'st-step-btn',
  );
  step3Btn.type = 'button';
  step3Btn.setAttribute('data-testid', inCleanShell ? 'review-step3-dispatch-or-build-btn' : 'review-step3-export-btn');
  step3Btn.addEventListener('click', () => {
    if (!inCleanShell) {
      appActions.openExportDrawer();
      return;
    }
    if (repoAnnsOpen.length > 0) {
      const summaryLines = repoAnnsOpen.slice(0, 8).map((a, idx) => (
        `${idx + 1}. [${a.target || ''}${a.anchor ? `#${a.anchor}` : ''}] ${String(a.body || '').trim()}`
      ));
      const draftPrompt = t('requirements.repoannsopen_length_items_review_annotation_revision_artifact_verify_n_summarylines_join_n', { length: repoAnnsOpen.length, join: summaryLines.join('\n') });
      const cs = ensureCleanShellState(state);
      cs.dialogue.composerText = draftPrompt;
      appActions.switchCleanTab('dialogue');
      showStudioToast(t('requirements.summary_repoannsopen_length_items_annotation_concept_dialogue_send_local_agent_revision', { length: repoAnnsOpen.length }), { tone: 'indigo' });
      return;
    }
    if (prog.hasUnreviewedBlocking) {
      showStudioToast(t('requirements.round_prog_blockingcount_prog_unresolvedannotations_items_done_review_signoff_done_review_enter', { blocking_count: prog.blockingCount || prog.unresolvedAnnotations }), { tone: 'warn' });
      return;
    }
    appActions.switchCleanTab('orchestration');
  });
  if (inCleanShell && repoAnnsOpen.length === 0 && prog.hasUnreviewedBlocking) {
    step3Btn.disabled = true;
    step3Btn.title = t('requirements.prog_blockingcount_prog_unresolvedannotations_items_unreviewed_only_after_complete_go_develop_task', { blocking_count: prog.blockingCount || prog.unresolvedAnnotations });
  }
  if (inCleanShell) {
    stepFlow.append(step1Btn, step2Btn);
    leftControls.append(stepFlow);
    if (repoAnnsOpen.length > 0) leftControls.append(step3Btn);
  } else {
    stepFlow.append(step1Btn, el('span', '──▶', 'st-step-arrow'), step2Btn, el('span', '──▶', 'st-step-arrow'), step3Btn);
    leftControls.append(stepFlow);
  }

  const nextBtn = el('button', t('requirements.skip_to_items_pending_review_item'), inCleanShell ? 'st-btn' : 'st-btn st-btn-primary');
  nextBtn.type = 'button';
  nextBtn.hidden = state.reviewMode === 'alignment';
  nextBtn.addEventListener('click', () => {
    const { item: nxt, allCompleted } = findNextPendingHumanItem(state.selectedUid);
    if (nxt) {
      state._reviewUserSelected = true;
      state.selectedUid = nxt.uid;
      state.selectedAnchor = null;
      state.reviewMode = 'reader';
      renderReviewPanel();
    } else if (allCompleted) {
      if (inCleanShell) {
        const gate = computeActiveReviewGateState(state, state.snap, state.repoId);
        const missingIndep = Number(gate.missingIndependentReceiptCount || 0);
        if (missingIndep > 0) {
          showStudioToast(t('requirements.all_signed_missing_independent_cold_review_hint', { missing_indep: missingIndep }), {
            tone: 'amber',
            actionLabel: t('requirements.expand_cold_review_launcher'),
            onAction: () => { focusColdReviewPanel({}); },
          });
        } else {
          showStudioToast(t('requirements.all_signed_double_ready_next_stage_hint'), {
            tone: 'emerald',
            actionLabel: t('requirements.go_develop_task'),
            onAction: () => appActions.switchCleanTab('orchestration'),
          });
        }
      } else {
        showStudioToast(t('requirements.current_repo_review_items_all_signoff_done_export_stage_report_tip'), {
          tone: 'emerald',
          actionLabel: t('shell.export_stage_report'),
          onAction: appActions.openExportDrawer,
        });
      }
    }
  });
  if (!inCleanShell) {
    banner.append(leftControls, nextBtn);
    host.append(banner);
  } else {
    // P0-3: cleanShell 下彻底删除第 4 层同义导航条，直接进入逐篇正文审阅（仅当外部显式切到 alignment 时允许回到 reader）
    if (state.reviewMode === 'alignment') {
      const backReaderBar = el('div', null, 'st-guided-banner');
      const backBtn = el('button', t('requirements.back_item_by_item_doc_review_reviewed_prog_decided_prog_total', { decided: prog.decided, total: prog.total }), 'st-btn st-btn-xs');
      backBtn.type = 'button';
      backBtn.addEventListener('click', () => { state.reviewMode = 'reader'; renderReviewPanel(); });
      backReaderBar.append(el('span', t('requirements.requirement_code_alignment_overview'), 'st-muted-xs'), backBtn);
      host.append(backReaderBar);
    }
  }

  if (state.reviewMode === 'alignment') {
    renderAlignmentOverview(host, { onRefreshReviewPanel: renderReviewPanel });
    return;
  }

  if (inCleanShell) {
    renderStage2InlineColdReviewLauncher(host, state, document);
  }

  const split = el('div', null, 'st-review-split');
  const sidebar = el('aside', null, 'st-card st-review-sidebar');
  const readerCard = el('div', null, 'st-card');

  const searchInp = el('input', null, 'st-input');
  searchInp.id = 'st-review-search';
  searchInp.type = 'search';
  searchInp.placeholder = t('requirements.search_id_title_summary');
  searchInp.value = state.reviewQuery;
  sidebar.append(searchInp);
  const reviewGateTally = computeActiveReviewGateState(state, state.snap, state.repoId);
  sidebar.append(renderReviewTallyStrip(document, reviewGateTally));

  const hasScopedBaseline = Number(prog.baselineTotal || 0) > 0 || Number(prog.referenceTotal || 0) > 0;
  if (hasScopedBaseline && !state.reviewScopeFilterByRepo) state.reviewScopeFilterByRepo = {};
  const scopeRepoKey = state.repoId || 'default';
  if (hasScopedBaseline && !state.reviewScopeFilterByRepo[scopeRepoKey]) {
    state.reviewScopeFilterByRepo[scopeRepoKey] = prog.activeTotal > 0 ? 'active' : 'all';
  }
  const activeScopeFilter = hasScopedBaseline ? (state.reviewScopeFilterByRepo[scopeRepoKey] || 'active') : 'all';
  const changedTestSpecCount = Math.max(0, Number(
    state.snap?.reviewScopeSummary?.changedTestSpecCount
    ?? (state.snap.reviewItems || []).filter(it => it && it.isTestSpec && it.isChangedInRound).length,
  ) || 0);
  if (hasScopedBaseline) {
    const scopeSel = el('select', null, 'st-select');
    scopeSel.setAttribute('aria-label', t('requirements.review_scope_filter'));
    scopeSel.setAttribute('data-testid', 'review-scope-filter-select');
    const allCountNow = (state.snap.reviewItems || []).length;
    for (const [sv, sl] of [
      ['active', t('requirements.round_pending_review_prog_activetotal_docs', { active_total: prog.activeTotal })],
      ['all', t('requirements.all_allcountnow_docs', { all_count_now: allCountNow })],
    ]) {
      const o = el('option', sl);
      o.value = sv;
      if (activeScopeFilter === sv) o.selected = true;
      scopeSel.append(o);
    }
    scopeSel.addEventListener('change', () => {
      state.reviewScopeFilterByRepo[scopeRepoKey] = scopeSel.value;
      state._reviewUserSelected = false;
      renderReviewPanel();
    });
    sidebar.append(scopeSel);
    const scopeHintTxt = prog.referenceTotal > 0
      ? t('requirements.review_scope_hint_with_reference', { active: prog.activeTotal, baseline: prog.baselineTotal, reference: prog.referenceTotal })
      : t('requirements.review_scope_hint', { active: prog.activeTotal, baseline: prog.baselineTotal });
    const scopeHintEl = el('div', scopeHintTxt, 'st-muted-xs st-tabular');
    scopeHintEl.setAttribute('data-testid', 'review-incremental-scope-hint');
    sidebar.append(scopeHintEl);
    if (activeScopeFilter === 'active' && changedTestSpecCount > 0) {
      const changedSpecsBtn = el(
        'button',
        t('requirements.changedtestspeccount_items_change_test_spec', { changed_test_spec_count: changedTestSpecCount }),
        'st-btn st-btn-xs st-btn-ghost',
      );
      changedSpecsBtn.type = 'button';
      changedSpecsBtn.setAttribute('data-testid', 'review-changed-test-specs-btn');
      changedSpecsBtn.style.borderStyle = 'none';
      changedSpecsBtn.title = t('requirements.all_view_items_round_change_test_spec');
      changedSpecsBtn.addEventListener('click', () => {
        state.reviewScopeFilterByRepo[scopeRepoKey] = 'all';
        state.reviewStatusFilter = 'all';
        state.reviewQuery = '';
        const firstChangedSpec = (state.snap.reviewItems || [])
          .find(it => it && it.isTestSpec && it.isChangedInRound);
        if (firstChangedSpec) {
          state._reviewUserSelected = true;
          state.selectedUid = firstChangedSpec.uid;
          state.activeDocumentId = firstChangedSpec.uid;
          state.selectedAnchor = null;
        }
        renderReviewPanel();
      });
      sidebar.append(changedSpecsBtn);
    }
  }

  const statusSel = el('select', null, 'st-select');
  statusSel.setAttribute('aria-label', t('requirements.review_status_filter'));
  for (const [val, txt] of [
    ['all', t('requirements.status_filter_all')],
    ['pending', t('requirements.pending_review_ui_0732')],
    ['reviewing', t('requirements.reviewing_annotation')],
    ['changes_requested', t('requirements.changes_requested')],
    ['approved', t('requirements.approved_ui_0734')],
    ['deferred', t('requirements.deferred')],
  ]) {
    const o = el('option', txt);
    o.value = val;
    if (state.reviewStatusFilter === val) o.selected = true;
    statusSel.append(o);
  }
  sidebar.append(statusSel);

  const listWrap = el('div', null, 'st-acc-tree');
  if (state.snap?.independentReviewSummary?.totalReceipts > 0) {
    const indBanner = renderIndependentReviewSummaryBanner(
      document,
      state.snap.independentReviewSummary,
      prog,
      { createBadge: createStatusBadgeNode, compact: true },
    );
    if (indBanner) sidebar.append(indBanner);
  }
  sidebar.append(listWrap);

  const FOLDER_DEFS = [
    { id: 'f1_stories', label: t('requirements.user_story'), cats: new Set(['stories', 'us_stories', 'gap_resolutions']), defaultOpen: true },
    { id: 'f2_lifecycle', label: t('requirements.text_ui_0736'), cats: new Set(['lc_explanations']) },
    { id: 'f3_reqs', label: t('requirements.requirement_ui_0737'), cats: new Set(['requirements']) },
    { id: 'f4_scenarios', label: t('requirements.scenario'), cats: new Set(['scenarios']) },
    { id: 'f5_arch', label: t('requirements.model_design'), cats: new Set(['domain', 'business_articles', 'architecture', 'verification']) },
    { id: 'f6_contracts', label: t('requirements.structured_config_contract_auto_verify_item_by_item'), cats: new Set(['contracts']), isContracts: true },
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
      if (activeScopeFilter === 'active') {
        if (item.isMachineContract || item.reviewScope === 'reference' || item.isTestSpec) return false;
        if (item.reviewScope === 'baseline' && eff !== 'changes_requested' && eff !== 'reviewing') return false;
      }
      if (state.reviewStatusFilter !== 'all' && eff !== state.reviewStatusFilter) return false;
      if (q && !`${item.id || ''} ${item.code || ''} ${item.uid || ''} ${item.path || ''} ${item.title || ''} ${item.summary || ''} ${item.typeLabel || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
  };

  const pickFirstOrderedReviewItem = itemsList => {
    for (const fDef of FOLDER_DEFS) {
      const hit = itemsList.find(it => fDef.cats.has(it.category));
      if (hit) return hit;
    }
    return itemsList[0] || null;
  };

  const isPendingReviewDoc = item => {
    const eff = getEffectiveStatus(item.target || item.uid);
    return eff === 'pending' || eff === 'reviewing' || eff === 'changes_requested';
  };
  const resolveSelectedReviewItem = filteredItems => {
    if (!filteredItems.length) return null;
    if (state._reviewUserSelected) {
      const explicitHit = filteredItems.find(i => i.uid === state.selectedUid);
      if (explicitHit) return explicitHit;
    }
    const pendingItems = filteredItems.filter(isPendingReviewDoc);
    const firstPending = pendingItems.length > 0 ? pickFirstOrderedReviewItem(pendingItems) : null;
    if (firstPending) return firstPending;
    const currentSel = filteredItems.find(i => i.uid === state.selectedUid);
    if (currentSel) return currentSel;
    return pickFirstOrderedReviewItem(filteredItems);
  };

  const syncReaderToItem = (filteredItems, resolvedItem = null) => {
    if (!filteredItems.length || !resolvedItem) {
      readerCard.dataset.readerEmpty = '1';
      readerCard.replaceChildren();
      const emptyWrap = el('div', null, 'st-prose-container');
      emptyWrap.append(el('p', t('requirements.current_search_items_none_review_item'), 'st-muted-xs'));
      const clrRightBtn = el('button', t('requirements.clear_items'), 'st-btn');
      clrRightBtn.type = 'button';
      clrRightBtn.addEventListener('click', resetReviewFilters);
      emptyWrap.append(clrRightBtn);
      readerCard.append(emptyWrap);
      return;
    }
    readerCard.dataset.readerEmpty = '0';
    mountDocumentReader(readerCard, resolvedItem);
  };

  const paintList = (matchedInput = null) => {
    listWrap.replaceChildren();
    const q = state.reviewQuery.trim().toLowerCase();
    const hasFilter = Boolean(q || state.reviewStatusFilter !== 'all');
    const allItems = state.snap.reviewItems || [];
    const matchedItems = Array.isArray(matchedInput) ? matchedInput : getFilteredReviewItems();
    if (!matchedItems.length) {
      listWrap.append(el('p', t('requirements.current_items_none_items'), 'st-muted-xs'));
      const clrBtn = el('button', t('requirements.clear_items'), 'st-btn');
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

    const CIRCLED_NUMS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧'];
    let visibleOrdinal = 0;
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
        return eff === 'approved' || eff === 'changes_requested' || eff === 'deferred';
      }).length;

      const folderDisplayLabel = def.isContracts
        ? def.label
        : `${CIRCLED_NUMS[visibleOrdinal++] || `${visibleOrdinal}.`} ${def.label.replace(/^[①②③④⑤⑥⑦⑧]\s*/, '')}`;

      const folderEl = el('div', null, `st-acc-folder${def.isContracts ? ' is-contracts' : ''}`);
      const hdrWrap = el('div', null, 'st-acc-folder-hdr-wrap');
      const hdrBtn = el('button', null, 'st-acc-folder-hdr');
      hdrBtn.type = 'button';
      hdrBtn.setAttribute('aria-expanded', String(isOpen));
      const hLeft = el('span', null, 'st-acc-folder-hdr-left');
      hLeft.append(el('span', isOpen ? '▾' : '▸'), el('span', folderDisplayLabel));
      hdrBtn.append(hLeft);
      hdrBtn.addEventListener('click', () => {
        state.reviewManualToggles?.set(toggleKey, isOpen ? 'closed' : 'open');
        paintList();
      });
      const cntLbl = hasFilter
        ? t('requirements.visible_length_totalall_length', { length: visible.length, length_2: totalAll.length })
        : t('requirements.reviewed_decidedcnt_totalall_length', { decided_cnt: decidedCnt, length: totalAll.length });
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
          getTitle: it => humanizeDocumentBaseTitle(it.path || '', it.title || '') || it.title || t('requirements.pending_review_doc'),
          getId: it => it.code || it.uid || '',
          getContextHint: it => extractPathDisambiguator(it.path || '', it.code || ''),
        });
        visible.forEach((item, vIdx) => {
          const dRev = folderDisambig[vIdx];
          const revHumanTitle = dRev?.title || humanizeDocumentBaseTitle(item.path || '', item.title || '') || item.title || t('requirements.pending_review_doc');
          const eff = getEffectiveStatus(item.target || item.uid);
          const sm = STATUS_META[eff] || STATUS_META.pending;
          const activeDocId = state.activeDocumentId || state.selectedUid;
          const b = el('button', null, `st-review-item-btn${item.uid === activeDocId ? ' is-active' : ''}`);
          b.type = 'button';
          b.dataset.uid = item.uid;
          b.dataset.title = revHumanTitle;
          if (item.code) b.dataset.entityCode = item.code;
          b.title = formatEntityHoverTooltip({
            title: revHumanTitle,
            id: item.code || item.uid || '',
            path: item.path || '',
          });
          const r1 = el('div', null, 'st-repo-opt-head st-review-item-meta');
          const r1Right = el('div', null, 'st-graph-controls');
          if (hasSavedDraft(item.uid)) r1Right.append(el('span', t('requirements.draft'), 'st-draft-tag'));
          if (item.reviewScope === 'baseline') {
            r1Right.append(createStatusBadgeNode(document, t('requirements.history_baseline'), 'zinc'));
          } else if (item.reviewScope === 'active' && item.activeReviewReason) {
            const shortReason = item.activeReviewReason.includes(t('requirements.add'))
              ? t('requirements.round_change')
              : (item.activeReviewReason.includes(t('requirements.text_ui_0749')) ? t('requirements.text_ui_0749') : t('requirements.round_pending_review'));
            r1Right.append(createStatusBadgeNode(document, shortReason, 'indigo'));
          }
          const indPill = createIndependentReviewPill(document, item.independentReview, {
            createBadge: createStatusBadgeNode,
          });
          if (indPill) r1Right.append(indPill);
          const stPill = createStatusBadgeNode(document, sm.label, sm.tone, { withDot: true });
          if (eff === 'pending') stPill.classList.add('st-badge-subtle');
          r1Right.append(stPill);
          const compactMeta = item.typeLabel || (item.isMachineContract ? t('requirements.contract') : t('requirements.doc_ui_0752'));
          r1.append(el('span', compactMeta, 'st-review-type-tag'), r1Right);
          b.append(
            r1,
            renderEntityBrief(document, {
              title: revHumanTitle,
              summary: String(item.summary || '').replace(/^作为(?:一名|一个|一位)?[^，,。；\n]{2,22}[，,]\s*/, ''),
              code: item.code || '',
              path: item.path || '',
              typeLabel: '',
              disambigSuffix: dRev?.isColliding ? dRev.disambigSuffix : '',
            }, { compact: true, showCode: false, showPath: false, maxSummaryChars: 54 }),
          );
          b.addEventListener('click', () => {
            state._reviewUserSelected = true;
            state.selectedUid = item.uid;
            state.activeDocumentId = item.uid;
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
    const prevSelectedUid = state.activeDocumentId || state.selectedUid;
    const selValid = matched.some(i => i.uid === prevSelectedUid);
    const targetItem = (forceSyncReader || !selValid)
      ? resolveSelectedReviewItem(matched)
      : (matched.find(i => i.uid === prevSelectedUid) || resolveSelectedReviewItem(matched));
    if (targetItem) {
      state.selectedUid = targetItem.uid;
      state.activeDocumentId = targetItem.uid;
      if (targetItem.uid !== prevSelectedUid) {
        state.selectedAnchor = null;
      }
    }
    paintList(matched);
    const readerIsEmpty = readerCard.dataset.readerEmpty === '1';
    if (forceSyncReader || readerIsEmpty || !selValid || !matched.length || targetItem?.uid !== prevSelectedUid) {
      syncReaderToItem(matched, targetItem);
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
  // B-P0-01: 先把 split/readerCard 接入 live DOM，再挂载文档阅读器，杜绝缓存命中时 container.isConnected === false
  split.append(sidebar, readerCard);
  host.append(split);
  renderSidebarAndReader(true);
  if (prevSidebarTop > 0) requestAnimationFrame(() => { sidebar.scrollTop = prevSidebarTop; });
}
