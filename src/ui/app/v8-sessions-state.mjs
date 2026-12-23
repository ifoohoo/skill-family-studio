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
// V8 状态初始化、宽表流式加载、真实项目打开与文档预览弹窗

import { t, resolveServerMessage } from '../../i18n.mjs';
import {
  applyVocabularyGuard,
  callV1ApiWithFallback,
} from '../tri-shell-state.mjs';
import {
  appActions,
  el,
  state,
} from './state-and-dom.mjs';
import {
  apiJson,
  fetchV1WithCsrf,
  showStudioToast,
} from './api-and-feedback.mjs';

export function ensureV8State() {
  if (!state.v8) {
    state.v8 = {
      launcherDraftText: '',
      launcherAttachment: null, // null | 'code_spec' | 'excel_quote'
      launcherAttachedFiles: [],
      launcherDailyExpanded: false,
      launcherResumeDismissed: false,
      launcherQuoteProbe: {
        sheetName: t('dialogue.text_ui_1260'),
        confidentialCols: { price: true, idcard: true },
      },
      dualTrackAssets: [
        {
          assetId: 'itsm',
          toolId: 'itsm',
          title: t('dialogue.itsm_ticket_cluster_check'),
          projectTestId: 'sidebar-project-itsm',
          publishedVersion: 'v1.4',
          draftVersion: 'v1.5',
          hasDraft: true,
          activeTrack: 'draft',
          evalPassed: false,
          draftBaselineReadyNote: t('dialogue.v1_4_baseline_in_progress_v1_5_revision_workbench_21_328_69_ticket'),
        },
        {
          assetId: 'travel',
          toolId: 'travel',
          title: t('dialogue.check'),
          projectTestId: 'sidebar-project-travel',
          publishedVersion: 'v2.1',
          draftVersion: null,
          hasDraft: false,
          activeTrack: 'published',
          evalPassed: false,
          draftBaselineReadyNote: null,
        },
      ],
      selectedAssetId: 'itsm',
      acpTurnsByScenario: {
        code_review: [
          {
            id: 'cr-t0',
            role: 'assistant',
            thought: t('dialogue.read_glaf4_code_security_audit_spec_input_verify_intercept_row_count_boundary'),
            thoughtSeconds: '1.4',
            tools: [{ name: 'inspect_java_ast', target: 'UserAuthService.java', status: 'done', duration: '0.3s' }],
            text: t('dialogue.mock_code_scan_text'),
            diffs: [{ fileId: 'user-auth', file: 'UserAuthService.java', added: 4, removed: 2 }],
          },
        ],
        itsm: [
          {
            id: 'it-t0',
            role: 'assistant',
            thought: t('dialogue.diff_v1_4_online_cluster_rule_cluster_125_ticket_timeout_vpn_item_count'),
            thoughtSeconds: '1.8',
            tools: [{ name: 'stream_sheet_page', target: 'ITSM_21328x69.xlsx', status: 'done', duration: '0.2s' }],
            text: t('dialogue.mock_itsm_text'),
            diffs: [{ fileId: 'cluster-rule', file: 'cluster-125-rule.md', added: 6, removed: 1 }],
          },
        ],
        travel: [
          {
            id: 'tr-t0',
            role: 'assistant',
            thought: t('dialogue.check_online_v2_1_baseline_boundary_test'),
            thoughtSeconds: '1.1',
            tools: [],
            text: t('dialogue.current_online_v2_1_rule_in_progress_run_colleague_check_revision_button_v2'),
            diffs: [],
          },
        ],
      },
      acpComposerText: '',
      acpStreamingActive: false,
      acpRunController: null,
      acpEventSource: null,
      acpActiveRunId: null,
      acpMentionsOpen: false,
      acpMentionsList: [
        { kind: 'file', id: 'f-auth', label: 'UserAuthService.java', relPath: 'src/auth/UserAuthService.java', badge: t('dialogue.source_ui_1519') },
        { kind: 'file', id: 'f-glaf', label: t('dialogue.glaf4_code_security_audit_spec_md'), relPath: t('dialogue.docs_glaf4_code_security_audit_spec_md'), badge: t('dialogue.spec_ui_1521') },
        { kind: 'slice', id: 's-cluster', label: t('dialogue.cluster_125_regression_sample'), relPath: 'cases/cluster-125', badge: t('dialogue.sample_ui_1523') },
      ],
      rightSearchQuery: '',
      pinnedSamples: [],
      travelEvals: [
        { id: 'TRV-202607-0631', title: t('dialogue.standard_620_none_batch'), verdict: t('dialogue.intercept'), tone: 'green', coveredAfterEval: false },
        { id: 'TRV-202607-0618', title: t('dialogue.record'), verdict: t('dialogue.run_verify_ui_1527'), tone: 'yellow', coveredAfterEval: true },
      ],
      publishPopoverOpen: false,
      uiPacksDrawerOpen: false,
      uiPackError: '',
      uiPackDetailsOpen: {},
      uiPacks: {
        'studio-pack-code-and-diff': {
          packId: 'studio-pack-code-and-diff',
          displayName: t('dialogue.code_diff'),
          description: t('dialogue.local_row_diff_download'),
          version: '1.0.0',
          installed: false,
          enabled: false,
          spdxLicenses: ['MIT', 'BSD-3-Clause'],
          sbomSummary: 'shiki@4.6.0, diff2html@3.5.0, diff@9.0.0',
          diskBytes: 0,
          packDigestSha256: null,
        },
        'studio-pack-diagram-and-math': {
          packId: 'studio-pack-diagram-and-math',
          displayName: t('dialogue.graph'),
          description: t('dialogue.local_download'),
          version: '1.0.0',
          installed: false,
          enabled: false,
          spdxLicenses: ['MIT'],
          sbomSummary: '@dagrejs/dagre@3.1.4, cytoscape@3.35.0, katex@0.19.1',
          diskBytes: 0,
          packDigestSha256: null,
        },
        'studio-pack-data-workbench': {
          packId: 'studio-pack-data-workbench',
          displayName: t('dialogue.sheet_ui_1532'),
          description: t('dialogue.local_backend_64_kib_wide_grid_none'),
          version: '1.0.0',
          installed: false,
          enabled: false,
          spdxLicenses: ['MIT'],
          sbomSummary: 'ag-grid-community@36.3.0',
          diskBytes: 0,
          packDigestSha256: null,
        },
      },
      handoffData: null,
      handoffExpanded: false,
      handoffIncorporated: false,
      wideGridXlsxPath: null,
      wideGridSampleId: null,
      wideGridColumns: [],
      wideGridRows: [],
      wideGridTotalRows: 21328,
      wideGridTotalCols: 69,
      wideGridJumpedToEnd: false,
      acpActiveSessionId: null,
      dailyToolExplicitLaunch: false,
      selectedSampleId: '#08412',
      turnRenderers: new Map(),
      activeStreamContainerEl: null,
      selectedRealRepoId: null,
      realProjectTab: 'graph',
      demoFoldOpen: undefined,
      _demoFoldExpected: null,
      _savedDevDetailsExpandedBeforeReal: false,
      _devDetailsAutoManagedByReal: false,
      _realDevDetailsSyncedTab: null,
    };
  }
  return state.v8;
}

export function getActiveAsset() {
  const v8 = ensureV8State();
  return v8.dualTrackAssets.find(a => a.assetId === v8.selectedAssetId) || v8.dualTrackAssets[0];
}

export function getScenarioKey() {
  const nav = state.navState;
  const sc = nav?.activeScenario || 'code_review';
  if (sc === 'itsm_revision') return 'itsm';
  return sc;
}

export function getScenarioTurns(scKey) {
  const v8 = ensureV8State();
  if (!v8.acpTurnsByScenario[scKey]) {
    v8.acpTurnsByScenario[scKey] = [];
  }
  return v8.acpTurnsByScenario[scKey];
}

export function v8Plain(text) {
  return applyVocabularyGuard(text, state.navState);
}

export async function loadWideGridPageData(jumpEnd = false) {
  const v8 = ensureV8State();
  const limit = 10;
  const knownTotal = Number(v8.wideGridTotalRows) > 0 ? Number(v8.wideGridTotalRows) : 21328;
  const offset = jumpEnd ? Math.max(0, knownTotal - limit) : 0;
  const fallbackRows = [];
  for (let i = 0; i < limit; i += 1) {
    const rIdx = offset + i + 1;
    fallbackRows.push({
      rowIndex: rIdx,
      ticketId: `#${String(rIdx).padStart(5, '0')}`,
      cluster: rIdx === 8412 || rIdx === 8488 ? t('dialogue.cluster_125_review') : `Cluster ${(rIdx % 40) + 100}`,
      category: rIdx % 2 === 0 ? t('dialogue.vpn_error_ui_1313') : t('dialogue.apply_interrupt'),
      extraCols: t('dialogue.x_69_column_sample_field_row_ridx', { r_idx: rIdx }),
    });
  }

  let res = null;
  if (v8.wideGridXlsxPath || v8.wideGridSampleId) {
    res = await callV1ApiWithFallback(
      fetchV1WithCsrf,
      '/api/studio/sheet-guard/page',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
        body: JSON.stringify({
          ...(v8.wideGridXlsxPath ? { xlsxPath: v8.wideGridXlsxPath } : {}),
          ...(v8.wideGridSampleId ? { sampleId: v8.wideGridSampleId } : {}),
          offsetRow: offset,
          pageSize: limit,
          offsetCol: 0,
          colPageSize: 69,
          searchQuery: v8.rightSearchQuery || '',
          csrfToken: state.csrfToken || null,
        }),
      },
      () => ({ ok: true, ignoredDimensionTag: true, totalRows: 21328, totalCols: 69, rows: fallbackRows }),
    ).catch(() => ({ data: { totalRows: 21328, totalCols: 69, rows: fallbackRows } }));
  } else {
    res = { data: { ok: true, ignoredDimensionTag: true, totalRows: 21328, totalCols: 69, rows: fallbackRows } };
  }

  const rawCols = Array.isArray(res?.data?.columns) ? res.data.columns : [];
  if (rawCols.length > 0) v8.wideGridColumns = rawCols;
  const rawRows = Array.isArray(res?.data?.rows) && res.data.rows.length > 0 ? res.data.rows : fallbackRows;
  v8.wideGridRows = rawRows.map(r => {
    if (Array.isArray(r.cells)) {
      const cells = r.cells;
      const rIdx = Number(r.rowIndex || r.rowNum || 1);
      return {
        rowIndex: rIdx,
        ticketId: String(cells[0] ?? `#${String(rIdx).padStart(5, '0')}`),
        cluster: String(cells[1] ?? '-'),
        category: String(cells[2] ?? '-'),
        extraCols: cells.slice(3, 8).filter(v => v !== undefined && v !== '').join(' | ') || t('dialogue.res_data_totalcols_69_column_sample_row_ridx', { total_cols: res?.data?.totalCols || 69, r_idx: rIdx }),
        cells,
      };
    }
    return r;
  });
  v8.wideGridTotalRows = res?.data?.totalRows || 21328;
  v8.wideGridTotalCols = res?.data?.totalCols || 69;
  v8.wideGridJumpedToEnd = jumpEnd;
}

export async function fetchRealOrchestration(repoId, { force = false } = {}) {
  if (!repoId) return null;
  if (!state.realOrchestrationByRepo) state.realOrchestrationByRepo = {};
  if (!force && state.realOrchestrationByRepo[repoId]) {
    if (state.repoId === repoId) state.realOrchestration = state.realOrchestrationByRepo[repoId];
  }
  try {
    const res = await apiJson(`/api/studio/tasks/orchestration?repo=${encodeURIComponent(repoId)}`);
    state.realOrchestrationByRepo[repoId] = res;
    if (state.repoId === repoId) state.realOrchestration = res;
    return res;
  } catch {
    return state.realOrchestrationByRepo[repoId] || null;
  }
}

export function syncDevDetailsForScenario() {
  if (appActions.isCleanShellActive()) return;
  const nav = state.navState;
  if (!nav) return;
  const v8 = ensureV8State();
  if (nav.activeScenario === 'real_project' && nav.triView === 'overview') {
    if (!v8._devDetailsAutoManagedByReal) {
      v8._savedDevDetailsExpandedBeforeReal = Boolean(nav.developerDetailsExpanded);
      v8._devDetailsAutoManagedByReal = true;
    }
    const subTab = v8.realProjectTab || 'graph';
    const syncKey = `${state.repoId || ''}::${subTab}::${state.snap?.configStatus || 'pending'}`;
    if (v8._realDevDetailsSyncedTab !== syncKey) {
      if (subTab === 'graph' && state.snap && state.snap.configStatus !== 'unconfigured') {
        nav.developerDetailsExpanded = true;
        state.tab = 'graph';
        if (nav.overviewCursor) nav.overviewCursor.devDetailsActiveTab = 'graph';
      } else if (subTab === 'locks' && state.snap && state.snap.configStatus !== 'unconfigured') {
        nav.developerDetailsExpanded = true;
        state.tab = 'review';
        if (nav.overviewCursor) nav.overviewCursor.devDetailsActiveTab = 'review';
      } else {
        nav.developerDetailsExpanded = false;
      }
      v8._realDevDetailsSyncedTab = syncKey;
    }
  } else if (v8._devDetailsAutoManagedByReal) {
    nav.developerDetailsExpanded = Boolean(v8._savedDevDetailsExpandedBeforeReal);
    v8._devDetailsAutoManagedByReal = false;
    v8._realDevDetailsSyncedTab = null;
  }
}

export async function openRealProjectInStudio(repoId, { subTab = null, refresh = false } = {}) {
  if (!repoId || !state.navState) return;
  const nav = state.navState;
  if (
    nav.entryRole === 'colleague'
    || nav.previewRole === 'colleague'
    || nav.consumerLockMode === 'locked_consumer'
  ) {
    return;
  }
  const v8 = ensureV8State();
  v8.selectedRealRepoId = repoId;
  v8.realProjectTab = subTab || v8.realProjectTab || 'graph';
  if (!state._overviewExtra) state._overviewExtra = {};
  state._overviewExtra.realProjectTab = v8.realProjectTab;
  state._overviewExtra.realOrchSelection = { selectedTaskId: null, selectedSessionId: null, pendingTargetBySession: {} };
  v8._realDevDetailsSyncedTab = null;
  nav.activeScenario = 'real_project';
  nav.activeScreen = 'overview';
  state.realOrchestration = state.realOrchestrationByRepo?.[repoId] || null;
  state.realRepoLoading = true;
  appActions.switchTriViewAndRender('overview');

  try {
    await Promise.all([
      appActions.selectRepo(repoId, { skipRender: true, refresh }),
      fetchRealOrchestration(repoId, { force: true }),
    ]);
  } catch (err) {
    if (state.repoId === repoId) {
      state.realRepoLoading = false;
      showStudioToast(t('dialogue.load_local_project_fail_err_message', { message: resolveServerMessage(err, 'dialogue.load_local_project_failed_no_message') }), { tone: 'warn' });
      appActions.renderTriView();
    }
    return;
  }

  if (state.repoId !== repoId || state.navState?.activeScenario !== 'real_project') return;
  state.realRepoLoading = false;
  v8._realDevDetailsSyncedTab = null;
  state.reviewMode = (state.alignment?.portfolio?.present || state.alignment?.upstreamBindings?.present) ? 'alignment' : 'reader';
  appActions.switchTriViewAndRender('overview');
}

export async function openQuickDocModal({ path = '', uid = '', code = '', title = '' } = {}) {
  const nodes = state.snap?.nodes || [];
  const items = state.snap?.reviewItems || [];
  const matched = items.find(i => (uid && i.uid === uid) || (path && i.path === path) || (code && i.code === code))
    || nodes.find(n => (uid && n.uid === uid) || (path && n.path === path) || (code && n.code === code));
  const item = matched || { uid: uid || path, path, code: code || path, title: title || code || path };

  document.getElementById('st-doc-preview-modal')?.remove();
  const backdrop = el('div', null, 'st-modal-backdrop');
  backdrop.id = 'st-doc-preview-modal';
  const modal = el('div', null, 'st-card st-modal st-modal-wide');
  const head = el('div', null, 'st-repo-opt-head');
  head.append(
    el('h3', item.title || item.code || item.path || t('dialogue.artifact')),
    (() => {
      const x = el('button', t('dialogue.close_ui_0093'), 'st-btn');
      x.type = 'button';
      x.addEventListener('click', () => backdrop.remove());
      return x;
    })(),
  );
  head.firstChild.style.margin = '0';
  const bodyHost = el('div', null, 'st-doc-modal-body');
  modal.append(head, bodyHost);
  backdrop.append(modal);
  backdrop.addEventListener('click', ev => { if (ev.target === backdrop) backdrop.remove(); });
  document.body.append(backdrop);
  await appActions.mountDocumentReader(bodyHost, item, { inModal: true });
}
