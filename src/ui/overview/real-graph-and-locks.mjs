// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-014
// @requirement REQ-STUDIO-018
// @feature STU012
// @feature STU017
// @feature STU021
// @scenario S-017
// @scenario S-022
// @scenario S-026
// 真实项目工作台子页签：制品依赖图（含未配置目录资产盘点）与代码双锁对齐视图

import { t } from '../../i18n.mjs';
import { describeDocumentIdentity } from '../../human-semantic-summary.mjs';
import { createDom } from './shared.mjs';

export function renderRealGraphSubTab(doc, state, snap, opts, onStateChange) {
  const { mk, badge, testBtn } = createDom(doc);
  const configStatus = snap?.configStatus || 'ok';

  if (configStatus === 'unconfigured') {
    const card = mk('section', null, 'st-card st-focus-card real-repo-panel-card');
    card.setAttribute('data-testid', 'real-repo-unconfigured-view');
    const ov = snap?.unconfiguredOverview || {};
    const scripts = Array.isArray(ov.scripts) ? ov.scripts : [];
    const spreadsheets = Array.isArray(ov.spreadsheets) ? ov.spreadsheets : [];
    const htmlReports = Array.isArray(ov.htmlReports) ? ov.htmlReports : [];
    const docs = Array.isArray(ov.docs) ? ov.docs : [];
    const totalFiles = Number(ov.totalFiles ?? (scripts.length + spreadsheets.length + htmlReports.length + docs.length)) || 0;

    const head = mk('div', null, 'st-focus-card-head');
    const hLeft = mk('div');
    hLeft.append(
      mk('h2', t('orchestration.local_business_dir_file'), 'st-focus-h3'),
      mk('div', t('orchestration.current_dir_total_scan_totalfiles_copies_readonly_original_folder', { total_files: totalFiles }), 'st-muted-xs'),
    );
    const enterBtn = testBtn(t('orchestration.enter_workbench'), 'real-repo-enter-workbench-btn', 'pill-btn primary', () => {
      if (typeof opts.onEnterWorkbenchFromUnconfigured === 'function') {
        opts.onEnterWorkbenchFromUnconfigured(opts.repo, snap);
      } else if (opts.navState) {
        opts.navState.activeScenario = 'scratch_blank';
        opts.navState.activeScreen = 'project';
        opts.navState.triView = 'wizard';
        opts.navState.densityMode = 'workbench';
        onStateChange();
      }
    });
    head.append(hLeft, enterBtn);
    card.append(head);

    const grid = mk('div', null, 'grid-2 real-repo-asset-grid');
    const renderAssetBucket = (title, items, emptyLabel, tone) => {
      const box = mk('div', null, 'real-repo-asset-box');
      const bHead = mk('div', null, 'st-focus-card-head');
      bHead.append(mk('strong', title), badge(t('orchestration.overview.real_assets_count', { count: items.length }), items.length > 0 ? tone : 'zinc'));
      box.append(bHead);
      if (items.length === 0) {
        box.append(mk('div', emptyLabel, 'st-muted-xs'));
      } else {
        const list = mk('div', null, 'real-repo-file-list');
        for (const it of items.slice(0, 12)) {
          const rawRelPath = typeof it === 'string' ? it : (it.relPath || it.path || it.name || String(it));
          const docIdentity = describeDocumentIdentity(
            rawRelPath,
            typeof it === 'object' ? (it.displayTitle || it.title || '') : '',
          );
          const row = mk('div', null, 'real-repo-file-row');
          row.dataset.filePath = rawRelPath;
          row.title = rawRelPath;
          const nameNode = mk('span', docIdentity.title || rawRelPath, 'st-tabular real-repo-file-name');
          nameNode.title = rawRelPath;
          row.append(nameNode);
          if (docIdentity.kindLabel) {
            row.append(mk('span', docIdentity.kindLabel, 'st-muted-xs'));
          }
          list.append(row);
        }
        if (items.length > 12) {
          list.append(mk('div', t('orchestration.items_length_12_copies_file', { length: items.length - 12 }), 'st-muted-xs'));
        }
        box.append(list);
      }
      return box;
    };

    grid.append(
      renderAssetBucket(t('orchestration.automated_script_py_mjs'), scripts, t('orchestration.none_script_file'), 'indigo'),
      renderAssetBucket(t('orchestration.data_table_xlsx_csv'), spreadsheets, t('orchestration.none_file'), 'emerald'),
      renderAssetBucket(t('orchestration.board_report_html'), htmlReports, t('orchestration.none_html_board'), 'blue'),
      renderAssetBucket(t('orchestration.note_requirement_doc_md_doc'), docs, t('orchestration.none_note_doc'), 'amber'),
    );
    card.append(grid);
    return card;
  }

  const nodes = Array.isArray(snap?.nodes) ? snap.nodes : [];
  const edges = Array.isArray(snap?.edges) ? snap.edges : [];
  const archifyCount = Number(snap?.counts?.archifyDiagrams ?? (Array.isArray(snap?.archifyDiagrams) ? snap.archifyDiagrams.length : 0)) || 0;
  const graphMode = state?.graphMode === 'archify' && archifyCount > 0 ? 'archify' : 'dag';

  const layerCounts = new Map();
  for (const n of nodes) {
    const lbl = n.layerLabel || n.layer || n.type || t('orchestration.text_ui_4661');
    layerCounts.set(lbl, (layerCounts.get(lbl) || 0) + 1);
  }

  const summaryCard = mk('section', null, 'st-card st-focus-card real-repo-panel-card');
  summaryCard.setAttribute('data-testid', 'real-repo-graph-view');
  const head = mk('div', null, 'st-focus-card-head');
  const left = mk('div');
  left.append(
    mk('strong', t('orchestration.artifact_dependency_topology_snap_counts_nodes_length_node_snap_counts_edges_length_traceability', { nodes: snap?.counts?.nodes ?? nodes.length, edges: snap?.counts?.edges ?? edges.length })),
    mk('div', t('orchestration.auto_expand_full_lane_dependency_graph_archify_node_read'), 'st-muted-xs'),
  );
  const right = mk('div', null, 'st-focus-title-row');
  right.append(
    testBtn(
      t('orchestration.topology_dependency_snap_counts_nodes_length', { nodes: snap?.counts?.nodes ?? nodes.length }),
      'real-repo-graph-mode-dag',
      `pill-btn${graphMode === 'dag' ? ' active' : ''}`,
      () => {
        if (typeof opts.onSwitchGraphMode === 'function') opts.onSwitchGraphMode('dag');
        else if (state) {
          state.graphMode = 'dag';
          onStateChange();
        }
      },
    ),
    testBtn(
      t('orchestration.archify_architecture_diagram_archifycount', { archify_count: archifyCount }),
      'real-repo-graph-mode-archify',
      `pill-btn${graphMode === 'archify' ? ' active' : ''}`,
      () => {
        if (archifyCount === 0) return;
        if (typeof opts.onSwitchGraphMode === 'function') opts.onSwitchGraphMode('archify');
        else if (state) {
          state.graphMode = 'archify';
          onStateChange();
        }
      },
      archifyCount === 0,
    ),
  );
  head.append(left, right);
  summaryCard.append(head);

  if (layerCounts.size > 0) {
    const layerRow = mk('div', null, 'real-repo-chip-row');
    for (const [layerName, cnt] of [...layerCounts.entries()].slice(0, 8)) {
      layerRow.append(badge(`${layerName} ${cnt}`, 'zinc'));
    }
    summaryCard.append(layerRow);
  }
  return summaryCard;
}

export function renderRealLocksSubTab(doc, snap, alignment, opts) {
  const { mk, badge, testBtn } = createDom(doc);
  const root = mk('section', null, 'st-card st-focus-card real-repo-panel-card');
  root.setAttribute('data-testid', 'real-repo-locks-view');

  const head = mk('div', null, 'st-focus-card-head');
  const left = mk('div');
  left.append(
    mk('strong', t('orchestration.version_lock_status_repo_code_lock_alignment')),
    mk('div', t('orchestration.auto_expand_review_and_align_ledger_check_cross_repo_binding_implements_lock_item_by_item_human_signoff'), 'st-muted-xs'),
  );
  const right = mk('div', null, 'st-focus-title-row');
  right.append(
    testBtn(t('orchestration.view_requirement_code_alignment_ledger'), 'real-repo-locks-open-align-btn', 'pill-btn outlined', () => {
      opts.onOpenLocksReview?.('alignment');
    }),
    testBtn(t('orchestration.item_by_item_review_artifact'), 'real-repo-locks-open-reader-btn', 'pill-btn primary', () => {
      opts.onOpenLocksReview?.('reader');
    }),
  );
  head.append(left, right);
  root.append(head);

  const grid = mk('div', null, 'grid-2');

  // Card 1: versionLock health
  const vl = snap?.versionLock || {};
  const vlBox = mk('div', null, 'real-repo-asset-box');
  const vlTop = mk('div', null, 'st-focus-card-head');
  vlTop.append(
    mk('strong', t('orchestration.version_lock_health_status')),
    badge(vl.badgeLabel || (vl.present ? t('orchestration.version_lock') : t('orchestration.version_lock_ui_4672')), vl.badgeTone || (vl.present ? 'emerald' : 'zinc')),
  );
  const vlMetrics = mk('div', null, 'real-repo-chip-row');
  vlMetrics.append(
    badge(t('orchestration.lock_node_vl_codelockscount_0_items', { code_locks_count: vl.codeLocksCount ?? 0 }), 'indigo'),
    badge(t('orchestration.lock_alert_vl_issuecount_0_items', { issue_count: vl.issueCount ?? 0 }), (vl.issueCount ?? 0) > 0 ? 'rose' : 'emerald'),
    badge(t('orchestration.review_artifact_snap_reviewitems_length_snap_counts_reviewitems_0_items', { length: snap?.reviewItems?.length ?? snap?.counts?.reviewItems ?? 0 }), 'blue'),
  );
  vlBox.append(vlTop, vlMetrics);

  // Card 2: internalCodeLocks
  const ic = alignment?.internalCodeLocks || {};
  const icBox = mk('div', null, 'real-repo-asset-box');
  const icTop = mk('div', null, 'st-focus-card-head');
  const driftCount = (ic.drifts?.length ?? 0) + (ic.unclaimedEntries?.length ?? 0);
  icTop.append(
    mk('strong', t('orchestration.repo_design_code_tests_lock')),
    badge(
      ic.healthy ? t('orchestration.lock_alignment') : (alignment ? t('orchestration.pending_driftcount_items', { drift_count: driftCount }) : t('orchestration.none_alignment')),
      ic.healthy ? 'emerald' : (driftCount > 0 ? 'amber' : 'zinc'),
    ),
  );
  const icMetrics = mk('div', null, 'real-repo-chip-row');
  icMetrics.append(
    badge(t('orchestration.implementation_lock_ic_implementscount_0_items', { implements_count: ic.implementsCount ?? 0 }), (ic.implementsCount ?? 0) > 0 ? 'emerald' : 'zinc'),
    badge(t('orchestration.verify_lock_ic_verifiescount_0_items', { verifies_count: ic.verifiesCount ?? 0 }), (ic.verifiesCount ?? 0) > 0 ? 'emerald' : 'zinc'),
    badge(t('orchestration.drift_ic_drifts_length_0_items', { length: ic.drifts?.length ?? 0 }), (ic.drifts?.length ?? 0) > 0 ? 'rose' : 'zinc'),
    badge(t('orchestration.entry_ic_unclaimedentries_length_0_items', { length: ic.unclaimedEntries?.length ?? 0 }), (ic.unclaimedEntries?.length ?? 0) > 0 ? 'amber' : 'zinc'),
  );
  icBox.append(icTop, icMetrics);

  grid.append(vlBox, icBox);
  root.append(grid);
  return root;
}
