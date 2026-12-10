// @feature STU005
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
  totalSkills: '源技能数',
  sourceNativeReady: '源包原生双齐',
  agyMounted: 'AGY 已挂载',
  agyMatchedPlugin: 'AGY 插件名',
  dshMounted: 'DeepSeek Harness 全量可读',
  dshMountedCount: 'DeepSeek Harness 可读技能数',
  configValid: '图谱配置有效',
  graphMdCount: '入图制品数',
  legacyShellCount: '旧壳废稿残留',
  lockPresent: '版本锁存在',
  hasProjectProfile: '项目画像配置',
  total: '总计篇数',
  passed: '达标篇数',
  failedCount: '未达标篇数',
  requirements: '需求数',
  stories: '用户故事数',
  gwtScenarios: 'GWT 场景数',
  clean: '定稿洁净中文',
  draftOrUntranslated: '草稿或未翻译',
  hasAgentMethods: '方法绑定配置',
  hasReviewCoverage: '审阅核销覆盖',
  hasTestDesign: '测试设计制品',
  hasPassedReceipt: '实测收据通过',
  requiresWebE2e: '需 Web 端 E2E',
  hasWebE2e: 'Web 端 E2E 就绪',
  reviewFilesCount: '审阅收据数',
  designTotal: '目标基数',
  matchedCount: '哈希对齐目标数',
  matchedAllCount: '哈希对齐总文件',
  driftCount: '摘要漂移数',
  failedTargetCount: '审阅未通过数',
});

function formatMetricVal(v) {
  if (typeof v === 'boolean') return v ? '是' : '否';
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
      mk('h3', '当前过滤条件下无可展示的矩阵单元格', 'st-lc-detail-title'),
      mk('p', '请放宽环层、状态或搜索关键词筛选条件以查看实时探针明细。', 'st-muted-xs'),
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
    const jumpBtn = mk('button', '↗ 打开该项目审阅', 'st-jump-pill');
    jumpBtn.type = 'button';
    jumpBtn.dataset.action = 'rollout-jump-repo';
    jumpBtn.addEventListener('click', () => onSelectRepo(selectedRow.studioRepoId));
    head.append(jumpBtn);
  }
  panel.append(head);

  if (selectedCol.description) {
    panel.append(mk('p', `核验规则：${selectedCol.description}`, 'st-muted-xs'));
  }

  const evidenceBox = mk('div', null, 'st-lc-probe-box');
  evidenceBox.append(
    mk('strong', '实时机器探针依据'),
    mk('div', stripUiEmoji(cell.detail || '暂无详细探针描述'), 'st-lc-live-evidence'),
  );
  panel.append(evidenceBox);

  const metricEntries = Object.entries(cell.metrics || {});
  if (metricEntries.length > 0) {
    const mCard = mk('div', null, 'st-lc-io-card');
    mCard.append(mk('strong', '指标明细'));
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
  pCard.append(mk('strong', `涉及相对路径 (${paths.length})`));
  if (paths.length === 0) {
    pCard.append(mk('div', '未检出相关配置或证据文件路径', 'st-muted-xs'));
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
    '纳管活跃仓总数',
    `${summary.totalRepos ?? allRows.length} 个`,
    '覆盖核心、方法与外环消费仓（排除退役/外部工具）',
    'indigo',
  );
  addKpi(
    'Antigravity 与 DeepSeek Harness 双宿主实装进度',
    `${summary.dualHostReadyCount ?? 0}/${summary.dualHostApplicableCount ?? 0} 原生就绪`,
    `另 ${summary.dualHostBridgedCount ?? 0} 个本机已桥接 | 待补源投影`,
    (summary.dualHostReadyCount ?? 0) === (summary.dualHostApplicableCount ?? 0) && (summary.dualHostApplicableCount ?? 0) > 0
      ? 'emerald'
      : 'amber',
  );
  addKpi(
    '已验证单元格',
    `${summary.verifiedCells ?? 0}/${summary.applicableCells ?? 0}`,
    `矩阵闭环达成率 ${summary.completionPercent ?? 0}%`,
    (summary.completionPercent ?? 0) === 100 ? 'emerald' : 'indigo',
  );
  addKpi(
    '已补待验 / 存量待重做',
    `已补待验 ${summary.partialCells ?? 0} | 待重做 ${summary.pendingCells ?? 0}`,
    '点击下方矩阵任意单元格查看机器探针证据',
    (summary.pendingCells ?? 0) > 0 ? 'amber' : 'emerald',
  );
  wrap.append(kpiStrip);

  // 2. 过滤工具栏与局部结果区（搜索与单元格点击就地局部重绘，彻底保留搜索框焦点与滚动位）
  const toolbar = mk('div', null, 'st-card st-lc-matrix-toolbar');
  const filterControls = mk('div', null, 'st-graph-controls');
  const ringButtons = new Map();
  const statusButtons = new Map();
  const countHint = mk('span', `显示 0/${allRows.length} 个活跃仓库`, 'st-muted-xs');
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

    countHint.textContent = `显示 ${filteredRows.length}/${allRows.length} 个活跃仓库`;

    let selectedRow = filteredRows.find(r => r.id === state.lcRolloutSelected?.repoId) || filteredRows[0] || null;
    let selectedCol = columns.find(c => c.id === state.lcRolloutSelected?.columnId) || columns[0] || null;

    const tableCard = mk('div', null, 'st-card st-lc-matrix-card');
    const scrollWrap = mk('div', null, 'st-lc-matrix-scroll');
    const prevHorizontalLeft = resultsHost.querySelector?.('.st-lc-matrix-scroll')?.scrollLeft || 0;
    const tbl = mk('table', null, 'st-table st-rollout-table');
    tbl.dataset.role = 'rollout-matrix-table';

    const thead = mk('thead');
    const headTr = mk('tr');
    headTr.append(mk('th', '仓库 / 环属 / 项目画像', 'st-lc-sticky-col'));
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
      const emptyTd = mk('td', '没有匹配当前筛选条件的活跃仓库。', 'st-muted-xs');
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
          jb.title = `在工作台打开 ${row.publicName}`;
          jb.addEventListener('click', () => onSelectRepo(row.studioRepoId));
          repoHead.append(jb);
        }
        const metaLine = mk('div', null, 'st-lc-pill-row');
        metaLine.append(
          badge(row.archetypeLabel, ARCHETYPE_TONES[row.archetype] || 'zinc'),
          badge(`${row.verifiedCount}/${row.applicableCount} 绿`, row.allVerified ? 'emerald' : 'zinc'),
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
    ['all', '全部活跃仓'],
    ['inner', '内环核心 + 方法'],
    ['consumer', '外环消费仓'],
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
    ['all', '全部'],
    ['gaps', '仅看存在缺口'],
    ['verified', '仅看全绿闭环'],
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
  searchInp.placeholder = '按仓库名或项目画像过滤…';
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
