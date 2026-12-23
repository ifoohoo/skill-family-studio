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

import { t, formatList } from '../../i18n.mjs';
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
    mkTab('right-pane-tab-report', 'report', scKey === 'itsm' ? t('dialogue.cluster_125') : t('dialogue.text_ui_1284')),
  );
  if (!isCodeOrBlank) {
    tabsRow.append(mkTab('right-pane-tab-grid', 'grid', t('dialogue.sample')));
  }
  tabsRow.append(mkTab('right-pane-tab-diff', 'diff', t('dialogue.code_rule_change')));

  // 红点告警仅在 studio 场景下呈现
  const studioAlertBadge = scKey === 'studio' ? el('span', t('dialogue.x_2_alert'), 'badge badge-red') : null;
  const ovTabBtn = el('button', null, 'pill-btn');
  ovTabBtn.type = 'button';
  ovTabBtn.setAttribute('data-testid', 'right-pane-tab-overview');
  ovTabBtn.append(el('span', t('dialogue.task_and_subsession')));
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
    searchInp.placeholder = scKey === 'itsm' ? t('dialogue.cluster_125_ticket_08412_vpn') : t('dialogue.item_rule_sample');
    searchInp.value = v8.rightSearchQuery || '';
    const sampleListHost = el('div', null, 'st-focus-stack');

    const sampleItems = scKey === 'itsm'
      ? [
          { id: '#08412', title: t('dialogue.ticket_08412_vpn'), note: t('dialogue.vpn_error') },
          { id: '#08488', title: t('dialogue.ticket_08488_none_mount_timeout_label'), note: t('dialogue.pending_fill_ui_1294') },
          { id: '#08503', title: t('dialogue.ticket_08503_colleague_ret_202607_01_sample'), note: t('dialogue.publish_v1_5') },
        ]
      : (scKey === 'travel'
        ? v8.travelEvals
        : [
            { id: 'SEC-01', title: t('dialogue.userauthservice_java_42_back_allow'), note: t('dialogue.glaf4_spec_intercept') },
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
          top.append(el('span', showNewCovered ? t('dialogue.coverage') : item.verdict, `badge ${showNewCovered || item.tone === 'green' ? 'badge-green' : 'badge-yellow'}`));
        }
        card.append(top, el('div', item.note || '', 'st-muted-xs'));

        const targetSliceId = (scKey === 'itsm' || scKey === 'travel')
          ? scKey
          : (scKey === 'code_review' ? 'code-review' : (appActions.getActiveAsset()?.assetId || 'primary-slice'));
        const actRow = el('div', null, 'st-focus-title-row');
        if (isPinned) {
          actRow.append(el('span', t('dialogue.case_v8_pinnedsamples_indexof_item_id_1', { index_of: v8.pinnedSamples.indexOf(item.id) + 1 }), 'badge badge-green'));
          const undoBtn = el('button', t('dialogue.item_count_ui_1301'), 'pill-btn');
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
          const pinBtn = el('button', t('dialogue.regression_verify_1'), 'pill-btn primary');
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
                  anchor: t('dialogue.row_id_cleanid_sheet_ticket_col', { clean_id: cleanId }),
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
      bar.append(el('span', t('dialogue.enabled_sheet_mit_69_column_row_ready'), 'inline-pack-desc'));
    } else {
      bar.setAttribute('data-testid', 'inline-pack-enable-bar-studio-pack-data-workbench');
      bar.append(el('span', t('dialogue.sheet_mit_69_column'), 'inline-pack-desc'));
      const enBtn = el('button', t('dialogue.enable'), 'pill-btn primary inline-pack-btn');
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
    gSearch.placeholder = t('dialogue.row_ticket_id_filter_69_column_wide_grid');
    gSearch.value = v8.rightSearchQuery || '';
    const jumpLastBtn = el('button', v8.wideGridJumpedToEnd ? t('dialogue.back') : t('dialogue.skip_to_row_21_328_verify'), 'pill-btn outlined');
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
        { rowIndex: 1, ticketId: '#00001', cluster: 'Cluster 101', category: t('dialogue.permission'), extraCols: t('dialogue.x_69_column_sample_field_row_1') },
        { rowIndex: 8412, ticketId: '#08412', cluster: t('dialogue.cluster_125_review'), category: t('dialogue.vpn_error_ui_1313'), extraCols: t('dialogue.x_69_column_sample_field_row_8412') },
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
          t('dialogue.row_ui_1315'),
          v8.wideGridColumns[0]?.headerName || t('dialogue.id'),
          v8.wideGridColumns[1]?.headerName || t('dialogue.text_ui_1317'),
          v8.wideGridColumns[2]?.headerName || t('dialogue.text_ui_1318'),
          t('dialogue.plugin_column_total_v8_widegridtotalcols_69_column', { wide_grid_total_cols: v8.wideGridTotalCols || 69 }),
        ]
      : [t('dialogue.row_ui_1315'), t('dialogue.id'), t('dialogue.text_ui_1317'), t('dialogue.text_ui_1318'), t('dialogue.plugin_column_total_v8_widegridtotalcols_69_column', { wide_grid_total_cols: v8.wideGridTotalCols || 69 })];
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
        ? t('dialogue.wide_grid_matched_columns', { matched: matchedCols.length, total: v8.wideGridTotalCols || 69, columns: formatList(matchedCols.slice(0, 6).map(c => `${c.colLetter}:${c.headerName}`)) })
        : t('dialogue.number_v8_widegridtotalrows_21328_tolocalestring_row_v8_widegridtotalcols_69_column', { v8: Number(v8.wideGridTotalRows || 21328).toLocaleString(), wide_grid_total_cols: v8.wideGridTotalCols || 69 });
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
      el('strong', scKey === 'itsm' ? t('dialogue.cluster_125_rule_md_6_1') : t('dialogue.userauthservice_java_4_2')),
      el('pre', '+ if (token == null || token.isBlank()) return AuthResult.reject("EMPTY_TOKEN");\n- if (token == null) return AuthResult.allowGuest();', 'st-code-block'),
    );
    body.append(diffCard);
  }

  inner.append(body);
  pane.append(inner);
  host.append(pane);
}
