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
// 工作台右侧产物看板、虚拟宽表视图与差异补丁预览面板。

import { callV1ApiWithFallback } from '../tri-shell-state.mjs';
import { appActions, el, state } from './state-and-dom.mjs';
import { fetchV1WithCsrf } from './api-and-feedback.mjs';

export function renderRightPaneCanvas(host) {
  const nav = state.navState;
  const v8 = appActions.ensureV8State();
  const scKey = appActions.getScenarioKey();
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
        void appActions.loadWideGridPageData(false).then(() => appActions.renderTriView());
      } else {
        appActions.renderTriView();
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
    appActions.switchTriViewAndRender('overview');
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
          const asset = appActions.getActiveAsset();
          const showNewCovered = item.coveredAfterEval && asset?.evalPassed;
          top.append(el('span', showNewCovered ? '新规已覆盖' : item.verdict, `badge ${showNewCovered || item.tone === 'green' ? 'badge-green' : 'badge-yellow'}`));
        }
        card.append(top, el('div', item.note || '', 'st-muted-xs'));

        const targetSliceId = (scKey === 'itsm' || scKey === 'travel')
          ? scKey
          : (scKey === 'code_review' ? 'code-review' : (appActions.getActiveAsset()?.assetId || 'primary-slice'));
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
            const curAsset = appActions.getActiveAsset();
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
            appActions.renderTriView();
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
            const curAsset = appActions.getActiveAsset();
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
            appActions.renderTriView();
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
      enBtn.addEventListener('click', () => { void appActions.handleInstallOrEnablePack('studio-pack-data-workbench'); });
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
      await appActions.loadWideGridPageData(!v8.wideGridJumpedToEnd);
      appActions.renderTriView();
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
