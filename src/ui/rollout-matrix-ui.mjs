// @feature STU005
import { t } from '../i18n.mjs';
import {
  createStatusBadgeNode,
  createStatusDotNode,
  stripUiEmoji,
} from './tri-shell-state.mjs';

function createDomHelpers(doc) {
  const mk = (tag, text, cls) => {
    const node = doc.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  };
  const badge = (text, tone = 'zinc', extraCls = '') => {
    const node = createStatusBadgeNode(doc, text, tone);
    if (extraCls) node.className += ` ${extraCls}`;
    return node;
  };
  return { mk, badge };
}

const ARCHETYPE_TONES = Object.freeze({
  'hybrid-skill-web': 'purple',
  'portfolio-governance': 'indigo',
  'skill-family': 'emerald',
  'cli-library': 'zinc',
});

const METRIC_LABELS = Object.freeze({
  get totalSkills() { return t('release.source_skill'); },
  get sourceNativeReady() { return t('release.source'); },
  get agyMounted() { return t('release.agy_mount'); },
  get agyMatchedPlugin() { return t('release.agy'); },
  get dshMounted() { return t('release.deepseek_harness_full'); },
  get dshMountedCount() { return t('release.deepseek_harness_skill'); },
  get configValid() { return t('release.graph_config_valid'); },
  get graphMdCount() { return t('release.artifact'); },
  get legacyShellCount() { return t('release.text_ui_4866'); },
  get lockPresent() { return t('release.version_lock_has'); },
  get hasProjectProfile() { return t('release.project_profile_config'); },
  get total() { return t('release.docs'); },
  get passed() { return t('release.pass_docs'); },
  get failedCount() { return t('release.pass_docs_ui_4871'); },
  get requirements() { return t('release.requirement'); },
  get stories() { return t('release.user_story'); },
  get gwtScenarios() { return t('release.gwt_scenario'); },
  get clean() { return t('release.clean'); },
  get draftOrUntranslated() { return t('release.draft'); },
  get hasAgentMethods() { return t('release.binding_config'); },
  get hasReviewCoverage() { return t('release.review_cover'); },
  get hasTestDesign() { return t('release.tests_design_artifact'); },
  get hasPassedReceipt() { return t('release.measured_receipt_passed'); },
  get requiresWebE2e() { return t('release.web_e2e'); },
  get hasWebE2e() { return t('release.web_e2e_ready'); },
  get reviewFilesCount() { return t('release.review_receipt'); },
  get designTotal() { return t('release.target_ui_4884'); },
  get matchedCount() { return t('release.hash_aligned_target'); },
  get matchedAllCount() { return t('release.hash_aligned_file'); },
  get driftCount() { return t('release.summary_drift'); },
  get failedTargetCount() { return t('release.review_failed'); },
});
function formatMetricVal(v) {
  if (typeof v === 'boolean') return v ? t('release.text_extra') : t('release.text_extra_literal');
  if (v === null || v === undefined || v === '') return '—';
  return String(v);
}

function renderRolloutDetailInspector(doc, columns, rows, selectedRow, selectedCol, callbacks) {
  const { mk, badge } = createDomHelpers(doc);
  const { onSelectRepo } = callbacks;
  const panel = mk('aside', null, 'st-card st-lc-detail-panel');
  panel.dataset.role = 'rollout-detail-panel';

  if (!selectedRow || !selectedCol) {
    panel.append(
      mk('h3', t('release.current_filter_condition_none_matrix_cell'), 'st-lc-detail-title'),
      mk('p', t('release.status_search_filter_view_probe_details'), 'st-muted-xs'),
    );
    return panel;
  }

  const cell = selectedRow.cells?.[selectedCol.id];
  if (!cell) return panel;

  const head = mk('div', null, 'st-repo-opt-head');
  const titleWrap = mk('div', null, 'st-graph-controls');
  titleWrap.append(
    badge(selectedRow.ringBadge?.label || selectedRow.ring, selectedRow.ringBadge?.tone || 'zinc'),
    badge(selectedRow.archetypeLabel || selectedRow.archetype, ARCHETYPE_TONES[selectedRow.archetype] || 'zinc'),
    mk('h3', `${selectedRow.publicName} × ${selectedCol.title}`, 'st-lc-detail-title'),
    badge(cell.shortLabel, cell.badgeTone || 'zinc'),
  );
  head.append(titleWrap);

  if (selectedRow.studioRepoId && typeof onSelectRepo === 'function') {
    const jumpBtn = mk('button', t('release.open_project_review'), 'st-jump-pill');
    jumpBtn.type = 'button';
    jumpBtn.dataset.action = 'rollout-jump-repo';
    jumpBtn.addEventListener('click', () => onSelectRepo(selectedRow.studioRepoId));
    head.append(jumpBtn);
  }
  panel.append(head);

  if (selectedCol.description) {
    panel.append(mk('p', t('release.verify_rule_selectedcol_description', { description: selectedCol.description }), 'st-muted-xs'));
  }

  const evidenceBox = mk('div', null, 'st-lc-probe-box');
  evidenceBox.append(
    mk('strong', t('release.probe_basis')),
    mk('div', stripUiEmoji(cell.detail || t('release.none_probe_description')), 'st-lc-live-evidence'),
  );
  panel.append(evidenceBox);

  const metricEntries = Object.entries(cell.metrics || {});
  if (metricEntries.length > 0) {
    const mCard = mk('div', null, 'st-lc-io-card');
    mCard.append(mk('strong', t('release.details')));
    const mGrid = mk('div', null, 'st-rollout-metrics-grid');
    for (const [k, v] of metricEntries) {
      if (Array.isArray(v)) continue;
      const item = mk('div', null, 'st-rollout-metric-chip');
      item.append(
        mk('span', METRIC_LABELS[k] || k, 'st-muted-xs'),
        mk('strong', formatMetricVal(v), 'st-tabular'),
      );
      mGrid.append(item);
    }
    mCard.append(mGrid);
    panel.append(mCard);
  }

  const paths = cell.evidencePaths || [];
  const pCard = mk('div', null, 'st-lc-io-card');
  pCard.append(mk('strong', t('release.path_paths_length', { length: paths.length })));
  if (paths.length === 0) {
    pCard.append(mk('div', t('release.not_detected_config_evidence_file_path'), 'st-muted-xs'));
  } else {
    const pRow = mk('div', null, 'st-rollout-evidence-list');
    for (const rel of paths) {
      pRow.append(mk('code', rel, 'st-inline-code'));
    }
    pCard.append(pRow);
  }
  panel.append(pCard);

  return panel;
}

export function renderRolloutMatrixSubView(doc, data, state, callbacks = {}) {
  const { mk, badge } = createDomHelpers(doc);
  const { onStateChange = () => {}, onSelectRepo = null } = callbacks;

  if (!state.lcRolloutRing) state.lcRolloutRing = 'all';
  if (!state.lcRolloutStatus) state.lcRolloutStatus = 'all';
  if (state.lcRolloutQuery === undefined || state.lcRolloutQuery === null) state.lcRolloutQuery = '';

  const matrix = data?.bootstrapRolloutMatrix || { columns: [], rows: [], summary: {} };
  const columns = matrix.columns || [];
  const allRows = matrix.rows || [];
  const summary = matrix.summary || {};

  const wrap = mk('div', null, 'st-lc-section-stack');

  // 1. 顶部 KPI 概览条
  const kpiStrip = mk('div', null, 'st-lc-kpi-strip');
  const addKpi = (label, value, subText, tone = 'indigo') => {
    const c = mk('div', null, 'st-card st-lc-kpi-card');
    c.append(
      mk('div', label, 'st-muted-xs'),
      mk('div', value, 'st-lc-kpi-val st-tabular'),
      badge(subText, tone),
    );
    kpiStrip.append(c);
  };

  addKpi(
    t('release.active_repo'),
    t('release.summary_totalrepos_allrows_length_count_unit_extra', { count: summary.totalRepos ?? allRows.length }),
    t('release.cover_repo_exclude_tool'),
    'indigo',
  );
  addKpi(
    t('release.antigravity_deepseek_harness_host_progress'),
    t('release.summary_dualhostreadycount_0_summary_dualhostapplicablecount_0_ready', { dual_host_ready_count: summary.dualHostReadyCount ?? 0, dual_host_applicable_count: summary.dualHostApplicableCount ?? 0 }),
    t('release.summary_dualhostbridgedcount_0_count_unit_local_pending_fill_source', { dual_host_bridged_count: summary.dualHostBridgedCount ?? 0 }),
    (summary.dualHostReadyCount ?? 0) === (summary.dualHostApplicableCount ?? 0) && (summary.dualHostApplicableCount ?? 0) > 0
      ? 'emerald'
      : 'amber',
  );
  addKpi(
    t('release.verify_cell'),
    `${summary.verifiedCells ?? 0}/${summary.applicableCells ?? 0}`,
    t('release.matrix_done_summary_completionpercent_0', { completion_percent: summary.completionPercent ?? 0 }),
    (summary.completionPercent ?? 0) === 100 ? 'emerald' : 'indigo',
  );
  addKpi(
    t('release.text_ui_4905'),
    t('release.summary_partialcells_0_summary_pendingcells_0', { partial_cells: summary.partialCells ?? 0, pending_cells: summary.pendingCells ?? 0 }),
    t('release.matrix_cell_view_probe_evidence'),
    (summary.pendingCells ?? 0) > 0 ? 'amber' : 'emerald',
  );
  wrap.append(kpiStrip);

  // 2. 过滤工具栏与局部结果区（搜索与单元格点击就地局部重绘，彻底保留搜索框焦点与滚动位）
  const toolbar = mk('div', null, 'st-card st-lc-matrix-toolbar');
  const filterControls = mk('div', null, 'st-graph-controls');
  const ringButtons = new Map();
  const statusButtons = new Map();
  const countHint = mk('span', t('release.x_0_allrows_length_count_unit_active_repo', { length: allRows.length }), 'st-muted-xs');
  const resultsHost = mk('div', null, 'st-lc-section-stack');
  resultsHost.dataset.role = 'rollout-results-host';

  const syncFilterButtonStates = () => {
    for (const [rk, btn] of ringButtons.entries()) {
      btn.className = `st-btn st-btn-xs${state.lcRolloutRing === rk ? ' is-active' : ''}`;
    }
    for (const [sk, btn] of statusButtons.entries()) {
      btn.className = `st-btn st-btn-xs${state.lcRolloutStatus === sk ? ' is-active' : ''}`;
    }
  };

  const renderResults = () => {
    const q = String(state.lcRolloutQuery || '').trim().toLowerCase();
    const filteredRows = allRows.filter(row => {
      if (state.lcRolloutRing === 'inner' && row.ring !== 'core' && row.ring !== 'method') return false;
      if (state.lcRolloutRing === 'consumer' && row.ring !== 'consumer') return false;
      if (state.lcRolloutStatus === 'gaps' && !(row.pendingCount > 0 || row.partialCount > 0)) return false;
      if (state.lcRolloutStatus === 'verified' && !row.allVerified) return false;
      if (q) {
        const hay = `${row.publicName} ${row.archetypeLabel} ${row.ringBadge?.label || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    countHint.textContent = t('release.filteredrows_length_allrows_length_count_unit_active_repo', { length: filteredRows.length, length_2: allRows.length });

    let selectedRow = filteredRows.find(r => r.id === state.lcRolloutSelected?.repoId) || filteredRows[0] || null;
    let selectedCol = columns.find(c => c.id === state.lcRolloutSelected?.columnId) || columns[0] || null;

    const tableCard = mk('div', null, 'st-card st-lc-matrix-card');
    const scrollWrap = mk('div', null, 'st-lc-matrix-scroll');
    const prevHorizontalLeft = resultsHost.querySelector?.('.st-lc-matrix-scroll')?.scrollLeft || 0;
    const tbl = mk('table', null, 'st-table st-rollout-table');
    tbl.dataset.role = 'rollout-matrix-table';

    const thead = mk('thead');
    const headTr = mk('tr');
    headTr.append(mk('th', t('release.repo_project_profile'), 'st-lc-sticky-col'));
    for (const col of columns) {
      const th = mk('th', null, 'st-rollout-col-th');
      th.title = col.description || col.title;
      th.append(mk('div', col.shortTitle || col.title), mk('div', col.title, 'st-muted-xs'));
      headTr.append(th);
    }
    thead.append(headTr);

    const tbody = mk('tbody');
    if (filteredRows.length === 0) {
      const emptyTr = mk('tr');
      const emptyTd = mk('td', t('release.no_match_current_filter_condition_active_repo'), 'st-muted-xs');
      emptyTd.colSpan = Math.max(1, columns.length + 1);
      emptyTr.append(emptyTd);
      tbody.append(emptyTr);
    } else {
      for (const row of filteredRows) {
        const tr = mk('tr');
        tr.dataset.rolloutRepo = row.publicName;
        tr.dataset.rolloutRing = row.ring;

        const tdRepo = mk('td', null, 'st-lc-sticky-col');
        const repoHead = mk('div', null, 'st-repo-opt-head');
        repoHead.append(
          mk('strong', row.publicName, 'st-rollout-repo-name'),
          badge(row.ringBadge?.label || row.ring, row.ringBadge?.tone || 'zinc'),
        );
        if (row.studioRepoId && typeof onSelectRepo === 'function') {
          const jb = mk('button', '↗', 'st-jump-pill');
          jb.type = 'button';
          jb.title = t('release.workbench_open_row_publicname', { public_name: row.publicName });
          jb.addEventListener('click', () => onSelectRepo(row.studioRepoId));
          repoHead.append(jb);
        }
        const metaLine = mk('div', null, 'st-lc-pill-row');
        metaLine.append(
          badge(row.archetypeLabel, ARCHETYPE_TONES[row.archetype] || 'zinc'),
          badge(t('release.row_verifiedcount_row_applicablecount_extra', { verified_count: row.verifiedCount, applicable_count: row.applicableCount }), row.allVerified ? 'emerald' : 'zinc'),
        );
        if (row.version) metaLine.append(badge(`v${row.version}`, 'zinc'));
        tdRepo.append(repoHead, metaLine);
        tr.append(tdRepo);

        for (const col of columns) {
          const cell = row.cells?.[col.id];
          const td = mk('td', null, 'st-rollout-cell-td');
          const isSel = selectedRow?.id === row.id && selectedCol?.id === col.id;
          const cellBtn = mk(
            'button',
            null,
            `st-rollout-cell-btn is-${cell?.status || 'pending'}${isSel ? ' is-selected' : ''}`,
          );
          cellBtn.type = 'button';
          cellBtn.dataset.rolloutCell = `${row.id}:${col.id}`;
          cellBtn.title = cell?.detail || '';
          cellBtn.append(badge(cell?.shortLabel || '—', cell?.badgeTone || 'zinc'));
          cellBtn.addEventListener('click', () => {
            state.lcRolloutSelected = { repoId: row.id, columnId: col.id };
            renderResults();
          });
          td.append(cellBtn);
          tr.append(td);
        }

        tbody.append(tr);
      }
    }

    tbl.append(thead, tbody);
    scrollWrap.append(tbl);
    tableCard.append(scrollWrap);
    resultsHost.replaceChildren(
      tableCard,
      renderRolloutDetailInspector(doc, columns, filteredRows, selectedRow, selectedCol, { onSelectRepo }),
    );
    if (prevHorizontalLeft > 0 && typeof scrollWrap.scrollLeft === 'number') {
      scrollWrap.scrollLeft = prevHorizontalLeft;
    }
  };

  for (const [rk, rl] of [
    ['all', t('release.all_active_repo')],
    ['inner', t('release.core_ring_ui_4914')],
    ['consumer', t('release.repo')],
  ]) {
    const b = mk('button', rl, `st-btn st-btn-xs${state.lcRolloutRing === rk ? ' is-active' : ''}`);
    b.type = 'button';
    b.dataset.rolloutRing = rk;
    b.addEventListener('click', () => {
      state.lcRolloutRing = rk;
      syncFilterButtonStates();
      renderResults();
    });
    ringButtons.set(rk, b);
    filterControls.append(b);
  }

  for (const [sk, sl] of [
    ['all', t('release.all')],
    ['gaps', t('release.has_gap')],
    ['verified', t('release.all_passed')],
  ]) {
    const b = mk('button', sl, `st-btn st-btn-xs${state.lcRolloutStatus === sk ? ' is-active' : ''}`);
    b.type = 'button';
    b.dataset.rolloutStatus = sk;
    b.addEventListener('click', () => {
      state.lcRolloutStatus = sk;
      syncFilterButtonStates();
      renderResults();
    });
    statusButtons.set(sk, b);
    filterControls.append(b);
  }

  const searchInp = mk('input', null, 'st-input');
  searchInp.type = 'search';
  searchInp.id = 'st-lc-rollout-search';
  searchInp.style.maxWidth = '240px';
  searchInp.placeholder = t('release.repo_project_profile_filter');
  searchInp.value = state.lcRolloutQuery || '';
  searchInp.addEventListener('input', () => {
    state.lcRolloutQuery = searchInp.value;
    renderResults();
  });
  filterControls.append(searchInp);

  toolbar.append(filterControls, countHint);
  wrap.append(toolbar, resultsHost);
  renderResults();

  return wrap;
}
