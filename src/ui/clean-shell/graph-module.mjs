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

import { t, formatList, resolveServerMessage } from '../../i18n.mjs';
import { normalizeCanonicalDirectedEdges } from '../../graph-layout.mjs';
import { describeDocumentIdentity, humanizeDocumentBaseTitle } from '../../human-semantic-summary.mjs';
import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import {
  areModuleExitAssertionsAllPassed,
  computeActiveReviewGateState,
  createDom,
  hasValidSelectedRepo,
  renderCanonicalPageSummaryStrip,
  renderEmptyNoRepoPlaceholder,
  renderStage2InlineSubTabs,
} from './shared-dom.mjs';
import { ensureCleanShellState } from './state-and-tree.mjs';

export function mountCleanGraphModule(host, opts = {}) {
  const {
    doc = document,
    state,
    repoId,
    repo,
    snap,
    writable = true,
    apiJson,
    apiPost,
    onToast,
    onRefreshRepo,
    onOpenTab,
    onGoDialogueProfiles,
    onStartGuidedReview,
    mountExistingGraphPanel,
  } = opts;
  const { mk, badge, testBtn } = createDom(doc);
  if (!hasValidSelectedRepo(state, { repoId, repo, snap })) {
    preserveScrollAndFocus(host, () => {
      opts.onBeforeReplace?.();
      host.replaceChildren();
      host.append(renderEmptyNoRepoPlaceholder(doc, {
        pageId: 'graph',
        writable,
        isReadOnlyConsumer: Boolean(opts.isReadOnlyConsumer),
      }));
    }, { doc });
    opts.onAfterModuleRender?.();
    return;
  }
  const curRepoId = repoId || state?.repoId || 'default';
  const resolveLatestSnap = () => (
    state?.snap && (!repoId || !state.snap.repoId || state.snap.repoId === curRepoId)
      ? state.snap
      : snap
  );
  const activeSnap = resolveLatestSnap();
  const curRepoName = repo?.displayName || repo?.name || activeSnap?.repoName || t('graph.current_project');
  const cleanState = state ? ensureCleanShellState(state) : { graph: { initBusy: false } };
  const graphState = cleanState.graph || (cleanState.graph = { initBusy: false });
  const remountGraphIfActive = (nextOpts = opts) => {
    if ((!state?.cleanTab || state.cleanTab === 'graph') && (!state?.repoId || state.repoId === curRepoId)) {
      mountCleanGraphModule(host, nextOpts);
    }
  };
  const runGraphRefresh = async () => {
    if (graphState.refreshBusy || typeof onRefreshRepo !== 'function') return;
    graphState.refreshBusy = true;
    remountGraphIfActive();
    try {
      await onRefreshRepo();
    } finally {
      graphState.refreshBusy = false;
      remountGraphIfActive();
    }
  };
  const refreshActionDef = () => ({
    label: graphState.refreshBusy ? t('graph.refreshing') : t('graph.refresh_graph'),
    testId: 'clean-graph-refresh-btn',
    className: graphState.refreshBusy ? 'st-btn st-btn-xs is-loading' : 'st-btn st-btn-xs',
    accentClass: graphState.refreshBusy ? 'is-loading' : '',
    disabled: Boolean(graphState.refreshBusy),
    onClick: () => { void runGraphRefresh(); },
  });

  preserveScrollAndFocus(host, () => {
    opts.onBeforeReplace?.();
    host.replaceChildren();
    const wrap = mk('div', null, 'st-wb-section-stack st-clean-page-stack');
    wrap.setAttribute('data-testid', 'clean-panel-graph');
    const mountStage2Header = stripEl => {
      const revGate = computeActiveReviewGateState(state, activeSnap, curRepoId);
      const revDecided = revGate.humanDecided ?? ((revGate.activeApproved || 0) + (revGate.changesCount || 0) + (revGate.activeDeferred || 0));
      const inlineSubTabs = renderStage2InlineSubTabs(doc, {
        activeTab: 'graph',
        activeSubView: cleanState?.requirements?.subView || 'ledger',
        reviewDecided: revDecided,
        reviewTotal: revGate.activeTotal || 0,
        reviewBaselineTotal: revGate.baselineTotal || 0,
        reviewReferenceTotal: revGate.referenceTotal || 0,
        reviewHumanDecided: revGate.humanDecided ?? 0,
        reviewHumanPending: revGate.humanPending ?? 0,
        reviewMissingIndependentReceiptCount: revGate.missingIndependentReceiptCount || 0,
        onSwitchTab: nextTab => {
          if (nextTab && nextTab !== 'graph') onOpenTab?.(nextTab);
        },
        onSwitchSubView: svKey => {
          if (svKey && cleanState?.requirements) cleanState.requirements.subView = svKey;
        },
      });
      const inlineSubTabsTally = inlineSubTabs?.__stage2ReviewTallyStrip || null;
      const s1Header = mk('div', null, 'st-stage2-s1-header');
      if (stripEl) s1Header.append(stripEl);
      s1Header.append(inlineSubTabs);
      if (inlineSubTabsTally) s1Header.append(inlineSubTabsTally);
      wrap.append(s1Header);
    };

    if (activeSnap?.configStatus === 'unconfigured') {
      const ov = activeSnap?.unconfiguredOverview || {};
      const scripts = Array.isArray(ov.scripts) ? ov.scripts : [];
      const spreadsheets = Array.isArray(ov.spreadsheets) ? ov.spreadsheets : [];
      const htmlReports = Array.isArray(ov.htmlReports) ? ov.htmlReports : [];
      const docs = Array.isArray(ov.docs) ? ov.docs : [];
      const totalFiles = Number(ov.totalFiles ?? (scripts.length + spreadsheets.length + htmlReports.length + docs.length)) || 0;

      // Tier 1: 一键默认初始化 CTA（严守用户需求：unconfigured 不隐藏图谱而是直接引导一键建链）
      mountStage2Header(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'graph',
        statusTone: 'amber',
        exitAssertionsPassed: false,
        conclusionText: t('graph.current_dir_total_scan_totalfiles_copies_not_yet_project_trace_config_artifact_graph_config_yaml', { total_files: totalFiles }),
        secondaryActions: [
          {
            label: t('graph.custom_initialize_config'),
            testId: 'clean-graph-go-dialogue-btn',
            onClick: () => onGoDialogueProfiles?.(),
          },
        ],
        primaryAction: {
          label: graphState.initBusy ? t('graph.initialize_generate') : t('graph.generate_default_traceability_config'),
          testId: 'clean-graph-oneclick-init-btn',
          disabled: graphState.initBusy || !writable,
          ...(!writable ? { title: t('graph.current_places_readonly_mode_readonly_none_initialize_traceability_config') } : {}),
          onClick: async () => {
            if (graphState.initBusy || typeof apiPost !== 'function') return;
            graphState.initBusy = true;
            let didRefresh = false;
            remountGraphIfActive();
            try {
              const profRes = typeof apiJson === 'function'
                ? await apiJson(`/api/studio/workbench/profiles?repo=${encodeURIComponent(curRepoId)}`).catch(() => null)
                : null;
              const q1Opts = profRes?.questions?.[0]?.options || [];
              const preferredOpt = q1Opts.find(o => o.recommended) || q1Opts[0] || null;
              const specs = Array.isArray(preferredOpt?.specs) && preferredOpt.specs.length > 0
                ? preferredOpt.specs
                : ['skill-family:L1'];
              const applied = await apiPost('/api/studio/workbench/profiles/apply', {
                repo: curRepoId,
                specs,
                projectId: repo?.name || curRepoId || 'project',
                projectName: curRepoName,
                syncGraphConfig: true,
                hitlConfirmed: true,
              });
              if (cleanState?.requirements?.dataByRepo) delete cleanState.requirements.dataByRepo[curRepoId];
              if (cleanState?.tests) cleanState.tests.needsStatusRefresh = true;
              if (state) {
                state.wbProfilesData = null;
                state.wbProfileComposed = null;
                state.wbRemediation = null;
              }
              onToast?.(
                t('graph.completed_switch_controlled_write_mode_applied_updatedfiles_length_applied_updatedfiles_join', { length: applied?.updatedFiles?.length ? `（${formatList(applied.updatedFiles)}）` : '' }),
                { tone: 'emerald' },
              );
              await onRefreshRepo?.();
              didRefresh = true;
            } catch (err) {
              onToast?.(resolveServerMessage(err, 'graph.auto_traceability_config_failed_go_concept_dialogue_initialize_config'), { tone: 'warn' });
            } finally {
              graphState.initBusy = false;
              const latestSnap = resolveLatestSnap();
              if ((!state?.cleanTab || state.cleanTab === 'graph') && (!didRefresh || latestSnap?.configStatus === 'unconfigured')) {
                remountGraphIfActive({ ...opts, snap: latestSnap });
              }
            }
          },
        },
      }));

      // Tier 2: 4 分类只读资产盘点看板
      const card = mk('section', null, 'st-card st-focus-card real-repo-panel-card st-page-primary-canvas');
      card.setAttribute('data-testid', 'real-repo-unconfigured-view');
      const head = mk('div', null, 'st-focus-card-head');
      const hLeft = mk('div');
      hLeft.append(
        mk('h2', t('graph.local_dir'), 'st-focus-h2'),
        mk('div', t('graph.total_scan_totalfiles_copies_readonly_original_file_change_button_generate_default_traceability', { total_files: totalFiles }), 'st-muted-xs'),
      );
      head.append(hLeft, badge(t('graph.readonly_dir'), 'emerald'));
      card.append(head);

      const grid = mk('div', null, 'grid-2 real-repo-asset-grid');
      const mkBucket = (title, list, tone) => {
        const b = mk('div', null, 'real-repo-asset-box');
        const bh = mk('div', null, 'st-focus-card-head');
        bh.append(mk('strong', title), badge(t('graph.count_items', { count: list.length }), list.length > 0 ? tone : 'zinc'));
        b.append(bh);
        for (const it of list.slice(0, 10)) {
          const p = typeof it === 'string' ? it : (it.relPath || it.path || it.name || String(it));
          const docIdentity = describeDocumentIdentity(p, typeof it === 'object' ? (it.displayTitle || it.title || '') : '');
          const isRowOpen = graphState.expandedUnconfPath === p;
          const rowBtn = mk('button', null, `real-repo-file-row st-clickable-row st-tabular${isRowOpen ? ' is-detail-open' : ''}`);
          rowBtn.type = 'button';
          rowBtn.dataset.filePath = p;
          rowBtn.title = p;
          rowBtn.append(mk('span', docIdentity.title || p, 'st-primary-title'));
          if (docIdentity.kindLabel) {
            rowBtn.append(mk('span', ` ${docIdentity.kindLabel}`, 'st-muted-xs'));
          }
          rowBtn.addEventListener('click', () => {
            graphState.expandedUnconfPath = graphState.expandedUnconfPath === p ? null : p;
            remountGraphIfActive();
          });
          b.append(rowBtn);
          if (isRowOpen) {
            const detailBox = mk('div', null, 'st-wb-subcard st-inline-detail-panel');
            detailBox.setAttribute('data-testid', 'graph-asset-detail-panel');
            detailBox.append(mk('div', t('graph.file_path_p', { p: p }), 'st-muted-xs'));
            const dActs = mk('div', null, 'st-graph-controls');
            const discBtn = testBtn(t('graph.current_node'), 'graph-node-discuss-btn', 'st-btn st-btn-xs', () => {
              opts.onOpenAnchorSession?.({
                anchor: { kind: 'artifact', uid: `file:${p}`, path: p, title: docIdentity.title || p },
                dispatchTier: 'think',
                role: 'clarify',
                title: t('graph.docidentity_title_p', { title: docIdentity.title || p }),
                prompt: t('graph.read_parse_file_p_artifact_graph', { p: p }),
                autoSend: true,
              });
            });
            discBtn.setAttribute('data-dispatch', 'think');
            dActs.append(discBtn);
            detailBox.append(dActs);
            b.append(detailBox);
          }
        }
        if (list.length === 0) b.append(mk('div', t('graph.none_file'), 'st-muted-xs'));
        return b;
      };
      grid.append(
        mkBucket(t('graph.script_py_mjs'), scripts, 'indigo'),
        mkBucket(t('graph.sheet_xlsx_csv'), spreadsheets, 'emerald'),
        mkBucket(t('graph.board_report_html'), htmlReports, 'blue'),
        mkBucket(t('graph.doc_md'), docs, 'amber'),
      );
      card.append(grid);
      wrap.append(card);

      // Tier 3: 默认折叠诊断明细
      const gUnconfFold = mk('details', null, 'st-card st-page-diagnostics-fold');
      gUnconfFold.setAttribute('data-testid', 'graph-diagnostics-fold');
      gUnconfFold.setAttribute('data-preserve-key', 'graph-diagnostics-fold');
      gUnconfFold.append(mk('summary', t('graph.details_totalfiles_copies_readonly', { total_files: totalFiles })));
      const fBody = mk('div', null, 'st-page-diagnostics-body');
      fBody.append(mk(
        'div',
        t('graph.script_scripts_length_sheet_spreadsheets_length_html_report_htmlreports_length_doc_docs', { length: scripts.length, length_2: spreadsheets.length, length_3: htmlReports.length, length_4: docs.length }),
        'st-muted-xs st-tabular',
      ));
      gUnconfFold.append(fBody);
      wrap.append(gUnconfFold);

      host.append(wrap);
      return;
    }

    const nodeCount = Array.isArray(activeSnap?.nodes) ? activeSnap.nodes.length : 0;
    const edgeCount = Array.isArray(activeSnap?.edges) ? activeSnap.edges.length : 0;
    const archifyCount = Array.isArray(activeSnap?.archifyDiagrams) ? activeSnap.archifyDiagrams.length : 0;
    const vLock = activeSnap?.versionLock || null;
    const lockIssues = Number(vLock?.issueCount || 0);
    const lockStale = Boolean(vLock && (vLock.status === 'stale' || lockIssues > 0));
    const lockLabel = vLock?.present
      ? (lockStale ? t('graph.trace_lock_lockissues_items_pending_sync', { lock_issues: lockIssues }) : t('graph.trace_lock_alignment'))
      : t('graph.not_yet_generate_trace_lock');

    if (activeSnap && Array.isArray(activeSnap.nodes) && nodeCount === 0 && archifyCount === 0) {
      mountStage2Header(renderCanonicalPageSummaryStrip(doc, {
        pageId: 'graph',
        statusTone: 'indigo',
        exitAssertionsPassed: false,
        conclusionText: t('graph.project_trace_config_current_dir_not_yet_register_structured_requirement_design_node_go_requirement_list_add'),
        secondaryActions: [
          refreshActionDef(),
        ],
        primaryAction: {
          label: t('graph.go_requirement_list'),
          testId: 'clean-graph-go-requirements-btn',
          onClick: () => onOpenTab?.('requirements'),
        },
      }));

      const emptyCard = mk('section', null, 'st-card st-focus-card real-repo-panel-card st-page-primary-canvas');
      emptyCard.setAttribute('data-testid', 'real-repo-empty-graph');
      const eHead = mk('div', null, 'st-focus-card-head');
      eHead.append(
        mk('h2', t('graph.project_trace_config_generate_node'), 'st-focus-h2'),
        badge(t('graph.none_structured_node'), 'zinc'),
      );
      emptyCard.append(
        eHead,
        mk('p', t('graph.project_trace_config_current_dir_not_yet_register_structured_requirement_design_node_go_requirement_list_add'), 'st-muted-xs'),
        (() => {
          const steps = mk('div', null, 'st-focus-stack');
          steps.append(
            mk('div', t('graph.x_1_go_requirement_list_add_items_requirement_concept_dialogue_doc_requirement'), 'st-muted-xs'),
            mk('div', t('graph.x_2_register_requirement_story_design_note_graph_impact_places_auto'), 'st-muted-xs'),
          );
          const acts = mk('div', null, 'st-graph-controls');
          acts.append(
            testBtn(t('graph.back_concept_dialogue_requirement'), 'clean-graph-empty-go-dialogue-btn', 'st-btn st-btn-xs', () => onOpenTab?.('dialogue')),
          );
          steps.append(acts);
          return steps;
        })(),
      );
      wrap.append(emptyCard);

      const gEmptyFold = mk('details', null, 'st-card st-page-diagnostics-fold');
      gEmptyFold.setAttribute('data-testid', 'graph-diagnostics-fold');
      gEmptyFold.setAttribute('data-preserve-key', 'graph-diagnostics-fold');
      gEmptyFold.append(mk('summary', t('graph.graph_baseline_version_lock_check_0_node_edgecount', { edge_count: edgeCount })));
      const gEmptyBody = mk('div', null, 'st-page-diagnostics-body');
      gEmptyBody.append(mk(
        'div',
        t('graph.node_0_edge_edgecount_archify_architecture_diagram_0_charts_version_lock_status_locklabel', { edge_count: edgeCount, lock_label: lockLabel }),
        'st-muted-xs st-tabular',
      ));
      if (typeof opts.onOpenExecutionDrawer === 'function') {
        const gEmptyActs = mk('div', null, 'st-graph-controls');
        gEmptyActs.append(
          testBtn(t('graph.validate_graph'), 'clean-graph-validate-btn', 'st-btn st-btn-xs', () => {
            opts.onOpenExecutionDrawer({ actionId: 'artifact_validate' });
          }),
          testBtn(t('graph.refresh_traceability_version_lock'), 'clean-graph-refresh-lock-btn', 'st-btn st-btn-xs', () => {
            opts.onOpenExecutionDrawer({ actionId: 'version_lock_refresh' });
          }, !writable),
        );
        gEmptyBody.append(gEmptyActs);
      }
      gEmptyFold.append(gEmptyBody);
      wrap.append(gEmptyFold);

      host.append(wrap);
      return;
    }

    const isolatedNodesList = Array.isArray(activeSnap?.graphValidation?.isolatedNodes) && activeSnap.graphValidation.isolatedNodes.length > 0
      ? activeSnap.graphValidation.isolatedNodes
      : (Array.isArray(activeSnap?.nodes) ? activeSnap.nodes.filter(n => n?.isIsolated) : []);
    const isolatedCount = Number(activeSnap?.graphValidation?.isolatedCount ?? isolatedNodesList.length);
    const graphErrorCount = Number(activeSnap?.graphValidation?.errorCount || 0);
    const hasTopologyGap = isolatedCount > 0 || graphErrorCount > 0;

    const canonicalGraphInfo = normalizeCanonicalDirectedEdges(
      activeSnap?.nodes || [],
      activeSnap?.edges || [],
      activeSnap?.layers,
    );
    const canonicalEdgeCount = canonicalGraphInfo.canonicalEdges.length;

    // Tier 1: 已建链图谱内联副标题与标签栏操作（全页唯一实心主按钮）
    mountStage2Header(renderCanonicalPageSummaryStrip(doc, {
      pageId: 'graph',
      statusTone: (lockStale || hasTopologyGap) ? 'amber' : (nodeCount > 0 ? 'emerald' : 'zinc'),
      exitAssertionsPassed: !lockStale && !hasTopologyGap && nodeCount > 0 && areModuleExitAssertionsAllPassed(state, activeSnap, opts, 'graph', true),
      conclusionText: hasTopologyGap
        ? t('graph.conclusion_topology_gap', { repo: curRepoName, nodes: nodeCount, edges: canonicalEdgeCount, isolated: isolatedCount, lock: lockLabel })
        : t('graph.curreponame_dependency_graph_total_nodecount_items_artifact_node_canonicaledgecount_items_downstream_link_locklabel', { cur_repo_name: curRepoName, node_count: nodeCount, canonical_edge_count: canonicalEdgeCount, lock_label: lockLabel }),
      secondaryActions: typeof onStartGuidedReview === 'function'
        ? [refreshActionDef()]
        : [],
      primaryAction: typeof onStartGuidedReview === 'function'
        ? {
            label: t('graph.recommended_review'),
            testId: 'clean-graph-guided-review-btn',
            onClick: () => onStartGuidedReview(),
          }
        : refreshActionDef(),
    }));

    if (hasTopologyGap) {
      const isoAlert = mk('div', null, 'st-notice-banner is-warn st-graph-isolated-alert');
      isoAlert.setAttribute('data-testid', 'graph-isolated-alert-banner');
      const leftInfo = mk('div', null, 'st-graph-controls');
      leftInfo.append(mk('span', t('graph.isolatedcount_items_isolated_artifact_none_downstream', { isolated_count: isolatedCount })));
      for (const iso of isolatedNodesList.slice(0, 5)) {
        const isoCode = iso.id || iso.code || '';
        const isoHuman = humanizeDocumentBaseTitle(iso.path || '', iso.title || '') || iso.title || t('graph.pending_fill_node');
        const chipBtn = testBtn(isoHuman, `graph-isolated-chip-${isoCode}`, 'st-btn st-btn-xs', () => {
          if (iso.type === 'requirement' && typeof opts.onOpenRequirementDecompose === 'function') {
            opts.onOpenRequirementDecompose(isoCode, false);
          } else if (iso.type !== 'requirement' && typeof opts.onOpenArtifactEditor === 'function') {
            opts.onOpenArtifactEditor(iso.uid || isoCode || iso.path);
          } else if (typeof opts.onOpenRequirementDecompose === 'function') {
            opts.onOpenRequirementDecompose(null, true);
          } else {
            onOpenTab?.('requirements');
          }
        });
        chipBtn.dataset.nodeUid = iso.uid || '';
        chipBtn.dataset.reqId = isoCode;
        chipBtn.title = t('graph.isohuman_isocode_go_phase', { iso_human: isoHuman, iso_code: isoCode });
        leftInfo.append(chipBtn);
      }
      const firstReqIso = isolatedNodesList.find(n => n.type === 'requirement') || isolatedNodesList[0] || null;
      const gotoBtn = testBtn(
        t('graph.requirement_list'),
        'graph-isolated-goto-decompose-btn',
        'st-btn st-btn-amber st-btn-xs',
        () => {
          if (typeof opts.onOpenRequirementDecompose === 'function') {
            opts.onOpenRequirementDecompose(firstReqIso?.type === 'requirement' ? (firstReqIso.id || firstReqIso.code) : null, firstReqIso?.type !== 'requirement');
          } else {
            onOpenTab?.('requirements');
          }
        },
      );
      isoAlert.append(leftInfo, gotoBtn);
      wrap.append(isoAlert);
    }

    // Tier 2: 托管 #st-panel-graph 主画布
    const graphSlot = mk('div', null, 'clean-graph-slot st-page-primary-canvas');
    wrap.append(graphSlot);

    // Tier 3: 默认折叠图谱拓扑与版本锁基线
    const gFold = mk('details', null, 'st-card st-page-diagnostics-fold');
    gFold.setAttribute('data-testid', 'graph-diagnostics-fold');
    gFold.setAttribute('data-preserve-key', 'graph-diagnostics-fold');
    gFold.append(mk('summary', isolatedCount > 0
      ? t('graph.diagnostics_fold_summary_isolated', { nodes: nodeCount, edges: edgeCount, isolated: isolatedCount })
      : t('graph.diagnostics_fold_summary', { nodes: nodeCount, edges: edgeCount })));
    const gFoldBody = mk('div', null, 'st-page-diagnostics-body');
    gFoldBody.append(mk(
      'div',
      t('graph.diagnostics_summary', { nodes: nodeCount, edges: edgeCount, isolated: isolatedCount, archify: archifyCount, lock: lockLabel }),
      'st-muted-xs st-tabular',
    ));
    if (typeof opts.onOpenExecutionDrawer === 'function') {
      const gFoldActs = mk('div', null, 'st-graph-controls');
      gFoldActs.append(
        testBtn(t('graph.validate_graph'), 'clean-graph-validate-btn', 'st-btn st-btn-xs', () => {
          opts.onOpenExecutionDrawer({ actionId: 'artifact_validate' });
        }),
        testBtn(t('graph.refresh_traceability_version_lock'), 'clean-graph-refresh-lock-btn', 'st-btn st-btn-xs', () => {
          opts.onOpenExecutionDrawer({ actionId: 'version_lock_refresh' });
        }, !writable),
      );
      gFoldBody.append(gFoldActs);
    }
    gFold.append(gFoldBody);
    wrap.append(gFold);

    host.append(wrap);
    if (typeof mountExistingGraphPanel === 'function') {
      mountExistingGraphPanel(graphSlot);
    }
  }, { doc });
  opts.onAfterModuleRender?.();
}

/**
 * 解析当前激活仓库与测试轨道的查询 URL 及缓存键（供 Tests / Release / SSE 刷新共享）
 */
