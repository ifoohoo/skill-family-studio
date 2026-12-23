// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 需求台账共享常量、数据归一化与顶部页签摘要条渲染

import { t } from '../../i18n.mjs';
import {
  areModuleExitAssertionsAllPassed,
  computeActiveReviewGateState,
  createDom,
  renderCanonicalPageSummaryStrip,
} from './shared-dom.mjs';
import { ensureCleanShellState } from './state-and-tree.mjs';

function requirementReaderTermReplacements() {
  return [
    [t('requirements.acp_dsh_host'), t('requirements.host_execute')],
    ['ACP', t('requirements.host_agent_dialogue')],
    ['DSH', 'DeepSeek Harness'],
    ['CSRF', t('requirements.anticounterfeit_validate')],
    ['RBAC', t('requirements.role_permission')],
  ];
}
export function humanizeRequirementReaderTitle(value) {
  let text = String(value || '');
  for (const [from, to] of requirementReaderTermReplacements()) text = text.split(from).join(to);
  return text;
}

export function resolveRequirementEmptyExtractAction(snap, treeEntries = []) {
  const sig = snap?.profileContext?.stackSignals || null;
  const hasCode = Boolean(
    sig?.hasPython || sig?.hasJsTs || sig?.hasJavaOrGlaf4 || sig?.hasWebUi,
  );
  const rawEntries = Array.isArray(treeEntries)
    ? treeEntries
    : (treeEntries?.files || treeEntries?.entries || treeEntries?.tree || treeEntries?.items || []);
  const hasSopDocs = rawEntries.some(entry => {
    const relPath = typeof entry === 'string'
      ? entry
      : String(entry?.relPath || entry?.path || entry?.name || '');
    const name = String((typeof entry === 'object' && entry?.name) || relPath.split('/').pop() || '');
    const isDocs = typeof entry === 'object' && entry?.category
      ? entry.category === 'docs'
      : /\.(md|markdown|txt)$/i.test(name);
    return isDocs && !/^readme\.md$|^agents\.md$|^claude\.md$/i.test(name);
  });
  const explicitFlag = typeof snap?.preferCodeBackfill === 'boolean' ? snap.preferCodeBackfill : null;
  const useCodeBackfill = hasSopDocs ? false : (explicitFlag === null ? hasCode : explicitFlag);
  return useCodeBackfill
    ? {
        label: t('requirements.code_backfill'),
        drawer: 'code-backfill',
        emptyDesc: t('requirements.source_dir_backfill_module_baseline_artifact_add_requirement_manual_record_items'),
      }
    : {
        label: t('requirements.doc_requirement_ui_2897'),
        drawer: 'sop-reverse',
        emptyDesc: t('requirements.doc_requirement_manual_add_items_requirement'),
      };
}

const REQUIREMENTS_META_I18N_KEYS = Object.freeze({
  satisfaction_verified_satisfied: 'requirements.verified_satisfied',
  satisfaction_traceability_locked: 'requirements.lock_code_traceability_test',
  satisfaction_design_linked: 'requirements.link_downstream_design',
  satisfaction_implemented_unverified: 'requirements.implementation',
  satisfaction_partial: 'requirements.text_ui_2903',
  satisfaction_not_applicable: 'requirements.places_ui_2904',
  satisfaction_uncovered: 'requirements.text_ui_2905',
});

function defineMetaEntry(labelKey, tone) {
  return {
    get label() { return t(labelKey); },
    tone,
  };
}

export const DISPOSITION_META = Object.freeze({
  retained: defineMetaEntry('requirements.retained', 'indigo'),
  deferred: defineMetaEntry('requirements.deferred_execute', 'purple'),
  merged: defineMetaEntry('requirements.merged', 'amber'),
  abandoned: defineMetaEntry('requirements.discard', 'rose'),
});

export const SATISFACTION_META = Object.freeze({
  verified_satisfied: defineMetaEntry('requirements.verified_satisfied', 'emerald'),
  traceability_locked: defineMetaEntry('requirements.lock_code_traceability_test', 'indigo'),
  design_linked: defineMetaEntry('requirements.link_downstream_design', 'indigo'),
  implemented_unverified: defineMetaEntry('requirements.implementation', 'indigo'),
  partial: defineMetaEntry('requirements.text_ui_2903', 'amber'),
  not_applicable: defineMetaEntry('requirements.places_ui_2904', 'zinc'),
  uncovered: defineMetaEntry('requirements.text_ui_2905', 'zinc'),
});


export function appendRequirementDetailReviewFields(detBox, req, mk) {
  if (!detBox || !req || typeof mk !== 'function') return;
  const entries = [
    [t('requirements.detail_problem_context'), String(req.problemContext || '').trim()],
    [t('requirements.detail_expected_outcome'), String(req.expectedOutcome || '').trim()],
    [t('requirements.detail_open_questions'), Array.isArray(req.openQuestions)
      ? req.openQuestions.map(x => String(x || '').trim()).filter(Boolean).join('；')
      : String(req.openQuestions || '').trim()],
  ];
  for (const [labelText, value] of entries) {
    if (!value) continue;
    const row = mk('div', null, 'st-wb-subcard st-req-detail-extra-field');
    row.append(mk('span', labelText, 'st-field-label'), mk('div', value, 'st-muted-xs'));
    detBox.append(row);
  }
}

export function normalizeInteractiveReqItem(it) {
  if (!it || typeof it !== 'object') return it;
  const allocs = Array.isArray(it.allocations) ? it.allocations : [];
  const rawTargets = Array.isArray(it.allocatedTargets || it.downstreamTargets || it.inRepoTargets)
    ? (it.allocatedTargets || it.downstreamTargets || it.inRepoTargets)
    : allocs.map(a => (
      typeof a === 'string'
        ? a
        : (a?.targetRepoName || a?.targetRepoId || a?.sliceTitle || a?.targetUid || '')
    )).filter(Boolean);
  return {
    ...it,
    id: it.id || it.reqId || '',
    quote: it.quote ?? it.rawQuote ?? it.summary ?? '',
    dispositionReason: it.dispositionReason ?? it.dispositionNote ?? '',
    satisfaction: it.computedSatisfaction ?? it.satisfaction ?? it.derivedStatus ?? 'uncovered',
    category: it.category ?? it.demandKind ?? 'business',
    allocatedTargets: rawTargets,
    path: it.path ?? it.sourcePath ?? '',
  };
}

export function renderRequirementLedgerToolbarActions(doc, {
  opts,
  state,
  rq,
  curRepoId,
  writable,
  triggerLoadRequirements,
  remountRequirementsIfActive,
}) {
  const { mk, testBtn } = createDom(doc);
  const actions = mk('div', null, 'st-graph-controls st-req-ledger-toolbar-actions');
  const activeState = state || opts?.state || {};
  const hideNaturalChange = activeState.uiPersona === 'colleague' || Boolean(activeState.consumerLocked);
  actions.append(
    testBtn(
      rq.createFormOpen ? t('requirements.collapse_add') : t('requirements.add_requirement'),
      'req-toolbar-create-btn',
      'st-btn st-btn-xs',
      () => {
        rq.createFormOpen = !rq.createFormOpen;
        rq.createError = null;
        rq.createReadOnlyHandoff = null;
        remountRequirementsIfActive();
      },
      !writable,
    ),
    testBtn(t('requirements.refresh'), 'req-toolbar-refresh-btn', 'st-btn st-btn-xs', () => {
      delete rq.dataByRepo[curRepoId];
      triggerLoadRequirements(true);
      remountRequirementsIfActive();
    }),
  );
  if (!hideNaturalChange) {
    actions.append(testBtn(t('requirements.proposal_top'), 'req-toolbar-proposal-btn', 'st-btn st-btn-xs', () => {
      if (!writable || typeof opts?.onOpenTab !== 'function') return;
      const dlgState = ensureCleanShellState(activeState);
      if (!dlgState.dialogue) dlgState.dialogue = {};
      if (typeof dlgState.dialogue.composerText !== 'string') dlgState.dialogue.composerText = '';
      opts.onOpenTab('dialogue');
      const focusComposer = () => {
        const input = doc.querySelector?.('[data-testid="clean-acp-composer-input"]');
        if (input && typeof input.focus === 'function') input.focus();
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focusComposer);
      else focusComposer();
    }, !writable));
  }
  return actions;
}

export function normalizeRequirementsPayload(rawRes, snap) {
  if (rawRes && rawRes.ok !== false && Array.isArray(rawRes.requirements || rawRes.items)) {
    const rawItems = rawRes.requirements || rawRes.items;
    return {
      ok: true,
      fromFallback: false,
      requirements: rawItems.map(normalizeInteractiveReqItem),
      stats: rawRes.stats || rawRes.summary || null,
      requirementMeta: rawRes.requirementMeta || null,
      artifactMeta: rawRes.artifactMeta || null,
      ledgerPath: rawRes.ledgerPath || rawRes.sourcePath || '',
      readonly: rawRes.writable === false || Boolean(rawRes.readonly),
    };
  }
  const reqNodes = (snap?.nodes || []).filter(n => n.type === 'requirement');
  const items = reqNodes.map(n => ({
    id: n.code || n.uid,
    title: n.title || n.code || n.uid,
    quote: n.summary || '',
    status: n.status || undefined,
    disposition: n.status === 'deferred' ? 'deferred' : 'retained',
    satisfaction: 'uncovered',
    allocatedTargets: (snap?.edges || [])
      .filter(e => e.to === n.uid || e.from === n.uid)
      .slice(0, 4)
      .map(e => (e.to === n.uid ? e.from : e.to)),
    category: 'business',
    path: n.path || '',
  }));
  return {
    ok: true,
    fromFallback: true,
    requirements: items,
    stats: null,
    ledgerPath: '',
    readonly: false,
  };
}

export function renderRequirementsSummaryStrip(doc, {
  state,
  snap,
  opts,
  rq,
  curRepoId,
  writable,
  isUnconfRepo,
  counts,
  triggerLoadRequirements,
  remountRequirementsIfActive,
}) {
  if (rq.subView === 'slices') {
    const slicesCount = Array.isArray(state.wbSlicesBoard?.slices) ? state.wbSlicesBoard.slices.length : 0;
    return renderCanonicalPageSummaryStrip(doc, {
      pageId: 'requirements',
      statusTone: slicesCount > 0 ? 'indigo' : 'zinc',
      exitAssertionsPassed: areModuleExitAssertionsAllPassed(state, snap, opts, 'requirements', false),
      conclusionText: t('requirements.in_progress_slice_impact_board_total_slicescount_items_delivery_slice_sheet_row_start', { slices_count: slicesCount }),
      secondaryActions: typeof opts.onOpenTab === 'function'
        ? [{ label: t('requirements.go_artifact_graph'), testId: 'req-go-graph-btn', onClick: () => opts.onOpenTab('graph') }]
        : [],
      primaryAction: {
        label: t('requirements.refresh_board'),
        testId: 'req-slices-refresh-primary-btn',
        onClick: () => {
          state.wbSlicesBoard = null;
          rq._slicesForceRefresh = true;
          remountRequirementsIfActive();
        },
      },
    });
  }
  if (rq.subView === 'review') {
    const revGate = computeActiveReviewGateState(state, snap, curRepoId);
    const allReviewed2 = !revGate.blocked && (revGate.activeTotal > 0 || revGate.baselineTotal > 0);
    renderCanonicalPageSummaryStrip(doc, {
      pageId: 'requirements',
      statusTone: allReviewed2 ? 'emerald' : 'indigo',
      exitAssertionsPassed: allReviewed2 && areModuleExitAssertionsAllPassed(state, snap, opts, 'requirements', false),
      conclusionText: '',
      secondaryActions: [],
      primaryAction: allReviewed2 && typeof opts.onOpenTab === 'function'
        ? {
            label: t('requirements.go_develop_task_ui_2909'),
            testId: 'req-review-go-build-btn',
            onClick: () => opts.onOpenTab('orchestration'),
          }
        : {
            label: revGate.blockingCount > 0 ? t('requirements.skip_to_docs_pending_review_remaining_revgate_blockingcount_docs', { blocking_count: revGate.blockingCount }) : t('requirements.skip_to_docs_pending_review'),
            testId: 'req-review-next-pending-btn',
            onClick: () => {
              opts.onJumpNextPendingReview?.();
            },
          },
    });
    return null;
  }

  const toggleCreateOpen = () => {
    rq.createFormOpen = !rq.createFormOpen;
    rq.createError = null;
    rq.createReadOnlyHandoff = null;
    remountRequirementsIfActive();
  };
  const refreshLedger = () => {
    delete rq.dataByRepo[curRepoId];
    triggerLoadRequirements(true);
    remountRequirementsIfActive();
  };
  const reqLedgerExitPassed = !isUnconfRepo
    && (rq.subView || 'ledger') === 'ledger'
    && areModuleExitAssertionsAllPassed(
      state,
      snap,
      opts,
      'requirements',
      counts.retained > 0 && counts.verified === counts.retained,
    );
  const hideNaturalChangePrimary = state?.uiPersona === 'colleague' || Boolean(state?.consumerLocked);
  const conclusionBase = t('requirements.current_total_counts_total_items_requirement_scope_counts_retained_items_verified_satisfied_counts', { total: counts.total, retained: counts.retained, verified: counts.verified, deferred: counts.deferred + counts.merged });
  return renderCanonicalPageSummaryStrip(doc, {
    pageId: 'requirements',
    statusTone: isUnconfRepo ? 'amber' : (counts.total > 0 ? 'emerald' : 'zinc'),
    exitAssertionsPassed: reqLedgerExitPassed,
    conclusionText: isUnconfRepo
      ? t('requirements.conclusionbase_current_dir_not_yet_traceability_config_add_requirement_write_isolated_ledger', { conclusion_base: conclusionBase })
      : `${conclusionBase}。`,
    secondaryActions: isUnconfRepo
      ? [
          { label: rq.createFormOpen ? t('requirements.collapse_add') : t('requirements.add_requirement'), testId: 'req-create-open-btn', onClick: toggleCreateOpen },
          { label: t('requirements.refresh'), testId: 'req-refresh-btn', onClick: refreshLedger },
        ]
      : [
          ...(!hideNaturalChangePrimary
            ? [{ label: rq.createFormOpen ? t('requirements.collapse_add') : t('requirements.add_requirement'), testId: 'req-create-open-btn', onClick: toggleCreateOpen }]
            : []),
          { label: t('requirements.refresh'), testId: 'req-refresh-btn', onClick: refreshLedger },
        ],
    primaryAction: isUnconfRepo
      ? {
          label: t('requirements.initialize_project_trace_config'),
          testId: 'page-primary-init-trace-btn',
          disabled: !writable,
          ...(!writable ? { title: t('requirements.current_places_readonly_mode_readonly_none_write_config_file') } : {}),
          onClick: () => {
            if (!writable) return;
            opts.onTriggerInitTrace?.();
          },
        }
      : (hideNaturalChangePrimary
          ? null
          : {
              label: t('requirements.proposal'),
              testId: 'req-natural-change-cta-btn',
              disabled: !writable,
              ...(!writable ? { title: t('requirements.current_places_readonly_mode_readonly_none_dialogue_proposal') } : {}),
              onClick: () => {
                if (!writable || typeof opts.onOpenTab !== 'function') return;
                const dlgState = ensureCleanShellState(state).dialogue;
                if (typeof dlgState.composerText !== 'string') dlgState.composerText = '';
                opts.onOpenTab('dialogue');
                const focusComposer = () => {
                  const input = doc.querySelector?.('[data-testid="clean-acp-composer-input"]');
                  if (input && typeof input.focus === 'function') input.focus();
                };
                if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focusComposer);
                else focusComposer();
              },
            }),
  });
}
