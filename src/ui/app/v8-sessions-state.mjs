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
        sheetName: '报价主表',
        confidentialCols: { price: true, idcard: true },
      },
      dualTrackAssets: [
        {
          assetId: 'itsm',
          toolId: 'itsm',
          title: 'ITSM 月度工单聚类核对',
          projectTestId: 'sidebar-project-itsm',
          publishedVersion: 'v1.4',
          draftVersion: 'v1.5',
          hasDraft: true,
          activeTrack: 'draft',
          evalPassed: false,
          draftBaselineReadyNote: '已挂载 v1.4 基线与在途 v1.5 修订工作台（含 21,328 × 69 工单全量样本与 #RET-202607-01 退回用例）。',
        },
        {
          assetId: 'travel',
          toolId: 'travel',
          title: '差旅报销单据核对',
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
            thought: '已读取 GLAF4 代码安全审查规范，按输入校验、越权拦截与空口令放行三个边界完成扫描。',
            thoughtSeconds: '1.4',
            tools: [{ name: 'inspect_java_ast', target: 'UserAuthService.java', status: 'done', duration: '0.3s' }],
            text: '已完成 `UserAuthService.java` 首轮代码安全扫描，检出 1 处空口令降级放行风险。\n\n```java\nif (token == null || token.isBlank()) {\n  return AuthResult.reject("EMPTY_TOKEN");\n}\n```',
            diffs: [{ fileId: 'user-auth', file: 'UserAuthService.java', added: 4, removed: 2 }],
          },
        ],
        itsm: [
          {
            id: 'it-t0',
            role: 'assistant',
            thought: '已对比 v1.4 线上聚类规则与 Cluster 125 错位工单，提取出网关超时与 VPN 关键词分离条件。',
            thoughtSeconds: '1.8',
            tools: [{ name: 'stream_sheet_page', target: 'ITSM_21328x69.xlsx', status: 'done', duration: '0.2s' }],
            text: '已加载 ITSM 工单 21,328 × 69 维全量索引，建议先在右栏复核 `#08412` 与 `#08488` 错位样本。\n\n- 规则 1：VPN 认证断开归入「网络与 VPN 异常」\n- 规则 2：工单正文缺失设备码时标为待补充而非硬驳回',
            diffs: [{ fileId: 'cluster-rule', file: 'cluster-125-rule.md', added: 6, removed: 1 }],
          },
        ],
        travel: [
          {
            id: 'tr-t0',
            role: 'assistant',
            thought: '已核对线上 v2.1 差旅住宿上限口径与最新边界测试题。',
            thoughtSeconds: '1.1',
            tools: [],
            text: '当前线上 `v2.1` 差旅报销规则正在运行，同事日常核对不受任何影响。\n\n如需修订新规，请点击上方按钮开启 `v2.2` 隔离草稿。',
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
        { kind: 'file', id: 'f-auth', label: 'UserAuthService.java', relPath: 'src/auth/UserAuthService.java', badge: '源码' },
        { kind: 'file', id: 'f-glaf', label: 'GLAF4代码安全审查规范.md', relPath: 'docs/GLAF4代码安全审查规范.md', badge: '规范' },
        { kind: 'slice', id: 's-cluster', label: 'Cluster 125 回归样本库', relPath: 'cases/cluster-125', badge: '样本' },
      ],
      rightSearchQuery: '',
      pinnedSamples: [],
      travelEvals: [
        { id: 'TRV-202607-0631', title: '非一线城市超标准住宿 620 元无特批', verdict: '按预期拦截', tone: 'green', coveredAfterEval: false },
        { id: 'TRV-202607-0618', title: '跨夜加班打车票（附门禁打卡记录）', verdict: '待运行新规核验', tone: 'yellow', coveredAfterEval: true },
      ],
      publishPopoverOpen: false,
      uiPacksDrawerOpen: false,
      uiPackError: '',
      uiPackDetailsOpen: {},
      uiPacks: {
        'studio-pack-code-and-diff': {
          packId: 'studio-pack-code-and-diff',
          displayName: '代码高亮与 Diff 对比包',
          description: '本地自包含预构建轻量增强包（内置词法高亮与逐行 Diff 对比，零外网重型二进制下载）',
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
          displayName: '关系图谱与公式增强包',
          description: '本地自包含预构建轻量增强包（内置有向拓扑矢量图与离线公式渲染，零外网重型二进制下载）',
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
          displayName: '大数据虚拟表格包',
          description: '本地自包含预构建轻量增强包（配合后端 64 KiB 流式分页浏览宽表，无外部重型二进制）',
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
      cluster: rIdx === 8412 || rIdx === 8488 ? 'Cluster 125 (待复核)' : `Cluster ${(rIdx % 40) + 100}`,
      category: rIdx % 2 === 0 ? '网络与 VPN 异常' : '应用认证中断',
      extraCols: `69 列样本字段 | row ${rIdx}`,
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
        extraCols: cells.slice(3, 8).filter(v => v !== undefined && v !== '').join(' | ') || `${res?.data?.totalCols || 69} 列样本 | row ${rIdx}`,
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
      showStudioToast(`加载本地项目失败：${err?.message || ''}`, { tone: 'warn' });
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
    el('h3', item.title || item.code || item.path || '制品原文查阅'),
    (() => {
      const x = el('button', '关闭', 'st-btn');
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
