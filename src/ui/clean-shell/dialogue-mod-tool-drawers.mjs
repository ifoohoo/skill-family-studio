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
// 对话工作台独占工具抽屉（配置向导、文档逆向提取、体检队列、表格脱敏、外部会话交接）

import { describeDocumentIdentity } from '../../human-semantic-summary.mjs';
import {
  renderProfilesQaView,
  renderRemediationView,
  renderSopReverseView,
} from '../guided-workbench-ui.mjs';
import { createDom } from './shared-dom.mjs';
import { resetDialogueViewportScroll } from './dialogue-mod-runtime.mjs';

export function createWorkbenchToolController({
  state,
  dlg,
  repo,
  curRepoId,
  curRepoName,
  apiJson,
  apiPost,
  rerenderDialogue,
}) {
  const computeSelectedSpecs = () => {
    const q1 = state.wbProfilesData?.questions?.[0]?.options?.find(o => o.id === (state.wbProfileKind || 'hybrid-skill-web'));
    const q2Opts = state.wbProfilesData?.questions?.[1]?.options || [];
    const specs = [...(q1?.specs || ['skill-family:L2', 'software-engineering:web'])];
    for (const extraId of state.wbProfileExtras || []) {
      const eo = q2Opts.find(o => o.id === extraId);
      for (const sp of eo?.addSpecs || []) specs.push(sp);
    }
    return [...new Set(specs)];
  };

  const loadWorkbenchToolData = async toolKey => {
    if (toolKey === 'profiles' && (!state.wbProfilesData || !state.wbProfileComposed) && !dlg._profilesLoading && typeof apiJson === 'function') {
      dlg._profilesLoading = true;
      try {
        const pRes = state.wbProfilesData || await apiJson(`/api/studio/workbench/profiles?repo=${encodeURIComponent(curRepoId)}`).catch(() => null);
        state.wbProfilesData = pRes;
        if (pRes && !state.wbProfileComposed && typeof apiPost === 'function') {
          const comp = await apiPost('/api/studio/workbench/profiles/compose', {
            specs: computeSelectedSpecs(),
            projectId: repo?.name || curRepoId || 'my-project',
            projectName: curRepoName || '我的研发项目',
          }).catch(err => ({ ok: false, error: err?.message || '组合失败' }));
          state.wbProfileComposed = comp;
        }
      } finally {
        dlg._profilesLoading = false;
      }
      if (state.cleanTab === 'dialogue' && state.repoId === curRepoId) {
        rerenderDialogue();
      }
    } else if (toolKey === 'remediation' && !state.wbRemediation && !dlg._remediationLoading && typeof apiJson === 'function') {
      dlg._remediationLoading = true;
      dlg._remediationAttemptedNullByRepo = dlg._remediationAttemptedNullByRepo || {};
      try {
        const remRes = await apiJson(`/api/studio/workbench/remediation?repo=${encodeURIComponent(curRepoId)}&refresh=1`).catch(() => null);
        state.wbRemediation = remRes;
        dlg._remediationAttemptedNullByRepo[curRepoId] = !remRes;
      } finally {
        dlg._remediationLoading = false;
      }
      if ((!state.cleanTab || state.cleanTab === 'dialogue') && (!state.repoId || state.repoId === curRepoId)) {
        rerenderDialogue();
      }
    } else if (toolKey === 'handoff' && !dlg.handoffLoadingByRepo[curRepoId] && typeof apiJson === 'function') {
      dlg.handoffLoadingByRepo[curRepoId] = true;
      await apiJson(`/api/studio/handoff?repo=${encodeURIComponent(curRepoId)}`)
        .then(res => { dlg.handoffByRepo[curRepoId] = res; })
        .catch(err => { dlg.handoffByRepo[curRepoId] = { ok: false, notFound: true, error: err?.message || '暂无待接入外部交接包' }; })
        .finally(() => {
          dlg.handoffLoadingByRepo[curRepoId] = false;
          if (state.cleanTab === 'dialogue' && state.repoId === curRepoId) {
            rerenderDialogue();
          }
        });
    }
  };

  return { computeSelectedSpecs, loadWorkbenchToolData };
}

export function renderDialogueToolPills(doc, {
  dlg,
  opts,
  isUnconfigured,
  isToolExclusive,
  hasSpreadsheetFiles,
  loadWorkbenchToolData,
  rerenderDialogue,
}) {
  const { mk, testBtn } = createDom(doc);
  const toolPills = mk('div', null, 'st-segmented-control clean-tools-seg');
  const toolChoices = [
    ['profiles', '初始化项目配置'],
    ...(!isUnconfigured || isToolExclusive ? [['sop-reverse', '从文档提取需求']] : []),
    ...(hasSpreadsheetFiles || dlg.activeToolDrawer === 'sheet-guard' ? [['sheet-guard', '表格敏感信息脱敏']] : []),
    ['handoff', '承接历史会话交接'],
    ...(isUnconfigured ? [] : [['remediation', '存量体检队列']]),
  ];
  for (const [tKey, tLbl] of toolChoices) {
    const active = dlg.activeToolDrawer === tKey;
    const b = testBtn(
      tLbl,
      `dialogue-tool-${tKey}`,
      `st-seg-btn${active ? ' is-active' : ''}`,
      () => {
        opts.onUserBusinessAction?.();
        dlg.activeToolDrawer = active ? null : tKey;
        if (!active) {
          dlg.previewCollapsed = true;
          if (tKey === 'remediation') dlg._remediationAttemptedNullByRepo = {};
          void loadWorkbenchToolData(tKey);
        }
        rerenderDialogue();
        resetDialogueViewportScroll(doc);
      },
    );
    b.setAttribute('aria-pressed', String(active));
    toolPills.append(b);
  }
  return toolPills;
}

export function renderDialogueExclusiveToolDrawer(doc, {
  state,
  dlg,
  cleanState,
  curRepoId,
  curRepoName,
  repo,
  snap,
  writable,
  treeEntries,
  toolPills,
  computeSelectedSpecs,
  loadWorkbenchToolData,
  apiJson,
  apiPost,
  onToast,
  onCopyText,
  onRefreshRepo,
  onOpenExecutionDrawer,
  rerenderDialogue,
}) {
  const { mk, testBtn } = createDom(doc);
  const drawerBox = mk('div', null, 'clean-tool-drawer is-exclusive-tool');
  drawerBox.setAttribute('data-testid', 'dialogue-exclusive-tool-view');
  const drawerHead = mk('div', null, 'st-focus-card-head clean-tool-drawer-head');
  const drawerHeadLeft = mk('div', null, 'st-graph-controls');
  const drawerHeadCopy = dlg.activeToolDrawer === 'sop-reverse'
    ? (state.wbSopPreview ? '只读预演结果已生成（未写入磁盘）' : '选择输入文档以试跑只读预演')
    : (dlg.activeToolDrawer === 'profiles'
      ? '选择项目类型并初始化配置'
      : '工具面板（原文件保持只读）');
  const statusLabelEl = mk('span', drawerHeadCopy, 'st-muted-xs');
  statusLabelEl.setAttribute('data-testid', 'dialogue-tool-status-copy');
  drawerHeadLeft.append(toolPills, statusLabelEl);
  drawerHead.append(
    drawerHeadLeft,
    testBtn('← 返回对话', 'dialogue-close-tool-drawer-btn', 'st-btn st-btn-xs', () => {
      dlg.activeToolDrawer = null;
      rerenderDialogue();
      resetDialogueViewportScroll(doc);
    }),
  );
  drawerBox.append(drawerHead);
  const wbOpts = {
    repoId: curRepoId,
    snap,
    writable,
    treeEntries: treeEntries.map(entry => {
      const rel = String(entry?.relPath || entry?.path || '').trim();
      const identity = describeDocumentIdentity(rel, entry?.title || '');
      return {
        ...entry,
        displayTitle: entry?.displayTitle || identity?.title || entry?.title || entry?.name || rel.split('/').pop() || rel,
        kindLabel: entry?.kindLabel || identity?.kindLabel || '项目文件',
      };
    }),
    apiJson,
    onStateChange: () => rerenderDialogue(),
    onCloseDrawer: () => {
      dlg.activeToolDrawer = null;
      rerenderDialogue();
      resetDialogueViewportScroll(doc);
    },
    onRefreshRepo,
    onToast,
    onCopyText,
    onOpenExecutionDrawer,
    onComposeProfile: async () => {
      if (typeof apiPost === 'function') {
        state.wbProfileComposed = await apiPost('/api/studio/workbench/profiles/compose', {
          specs: computeSelectedSpecs(),
          projectId: repo?.name || curRepoId || 'my-project',
          projectName: curRepoName || '我的研发项目',
        }).catch(err => ({ ok: false, error: err?.message || '组合失败' }));
      }
      rerenderDialogue();
    },
  };
  if (dlg.activeToolDrawer === 'profiles') {
    drawerBox.append(renderProfilesQaView(doc, state, wbOpts));
  } else if (dlg.activeToolDrawer === 'sop-reverse') {
    drawerBox.append(renderSopReverseView(doc, state, wbOpts));
  } else if (dlg.activeToolDrawer === 'remediation') {
    if (!state.wbRemediation && !dlg._remediationLoading && !dlg._remediationAttemptedNullByRepo?.[curRepoId]) {
      void loadWorkbenchToolData('remediation');
    }
    drawerBox.append(renderRemediationView(doc, state, wbOpts));
  } else if (dlg.activeToolDrawer === 'sheet-guard') {
    drawerBox.append(renderInlineSheetGuardCard(doc, cleanState, treeEntries, curRepoId, apiPost, onToast, () => rerenderDialogue()));
  } else if (dlg.activeToolDrawer === 'handoff') {
    drawerBox.append(renderInlineHandoffCard(doc, dlg, curRepoId, apiJson, apiPost, onToast, onRefreshRepo, () => rerenderDialogue(), () => void loadWorkbenchToolData('handoff')));
  }
  return drawerBox;
}

export function renderInlineSheetGuardCard(doc, cleanState, treeEntries, repoId, apiPost, onToast, onRerender) {
  const { mk, badge, testBtn } = createDom(doc);
  const sg = cleanState.dialogue.sheetGuard;
  const sheets = treeEntries.filter(e => e.category === 'spreadsheets');
  if (!sg.selectedPath && sheets.length > 0) sg.selectedPath = sheets[0].relPath;

  const box = mk('div', null, 'st-card st-wb-panel-card');
  box.setAttribute('data-testid', 'dialogue-sheet-guard-card');
  const head = mk('div', null, 'st-focus-card-head');
  head.append(mk('strong', '选表防泄密探针与仿真替身'), badge('公网脱敏守卫', 'emerald'));
  box.append(head, mk('p', '选择工作区表格文件或输入路径，自动枚举工作表、扫描敏感列并生成脱敏替身，绝不让原始底价/个人隐私外传。', 'st-muted-xs'));

  const row = mk('div', null, 'st-graph-controls');
  if (sheets.length > 0) {
    const sel = mk('select', null, 'st-select');
    sel.style.maxWidth = '320px';
    for (const s of sheets) {
      const opt = mk('option', s.relPath);
      opt.value = s.relPath;
      if (s.relPath === sg.selectedPath) opt.selected = true;
      sel.append(opt);
    }
    sel.addEventListener('change', () => { sg.selectedPath = sel.value; });
    row.append(sel);
  } else {
    const inp = mk('input', null, 'st-input');
    inp.style.maxWidth = '320px';
    inp.placeholder = '输入仓库内 .xlsx / .csv 相对路径…';
    inp.value = sg.selectedPath || '';
    inp.addEventListener('input', () => { sg.selectedPath = inp.value; });
    row.append(inp);
  }

  row.append(testBtn(sg.loading ? '探测中…' : '探测工作表', 'dialogue-sheet-inspect-btn', 'st-btn st-btn-xs', async () => {
    if (!sg.selectedPath || typeof apiPost !== 'function') return;
    sg.loading = true;
    sg.error = null;
    onRerender();
    try {
      const res = await apiPost('/api/studio/sheets/inspect', { repo: repoId, xlsxPath: sg.selectedPath });
      sg.inspectRes = res;
      sg.selectedSheets = (res?.sheets || [])
        .map(s => (typeof s === 'string' ? s : (s?.sheetName || s?.name || '')))
        .filter(Boolean)
        .slice(0, 3);
      sg.scanRes = null;
      sg.surrogateRes = null;
    } catch (err) {
      sg.error = err?.message || '工作表探测失败';
    } finally {
      sg.loading = false;
      onRerender();
    }
  }, sg.loading || !sg.selectedPath));
  box.append(row);

  if (sg.error) box.append(mk('div', sg.error, 'st-wb-inline-error'));

  if (sg.inspectRes?.sheets?.length > 0) {
    const pickBar = mk('div', null, 'st-focus-title-row');
    sg.inspectRes.sheets.forEach((sh, idx) => {
      const sName = typeof sh === 'string' ? sh : (sh?.sheetName || sh?.name || '');
      if (!sName) return;
      const checked = sg.selectedSheets.includes(sName);
      const byteNote = sg.inspectRes?.sheetBytesRead && Object.hasOwn(sg.inspectRes.sheetBytesRead, sName)
        ? ` (${sg.inspectRes.sheetBytesRead[sName]} 字节)`
        : '';
      const chip = mk('button', `${checked ? '[已选] ' : ''}${sName}${byteNote}`, `st-btn st-btn-xs${checked ? ' is-active' : ''}`);
      chip.type = 'button';
      chip.setAttribute('data-testid', `dialogue-sheet-chip-${idx}`);
      chip.setAttribute('data-sheet-name', sName);
      chip.addEventListener('click', () => {
        const set = new Set(sg.selectedSheets);
        if (set.has(sName)) set.delete(sName);
        else set.add(sName);
        sg.selectedSheets = [...set];
        onRerender();
      });
      pickBar.append(chip);
    });
    pickBar.append(testBtn('扫描敏感列并生成替身', 'dialogue-sheet-scan-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
      if (typeof apiPost !== 'function') return;
      sg.loading = true;
      sg.error = null;
      onRerender();
      try {
        const res = await apiPost('/api/studio/sheets/scan', {
          repo: repoId,
          xlsxPath: sg.selectedPath,
          selectedSheetNames: sg.selectedSheets,
          includeSurrogate: true,
        });
        sg.scanRes = res;
        sg.surrogateRes = res?.surrogate || null;
        onToast?.('工作表扫描完成：未检出敏感列外传风险', { tone: 'emerald' });
      } catch (err) {
        if (err?.payload && (err.payload.intercepted || err.payload.code === 'PUBLIC_SENSITIVE_SHEET_INTERCEPTED' || err.payload.sheetBytesRead)) {
          sg.scanRes = err.payload;
          sg.surrogateRes = err.payload.surrogate || null;
          onToast?.('已拦截敏感列并自动生成仿真替身样本', { tone: 'amber' });
        } else {
          sg.error = err?.message || '敏感列扫描失败';
        }
      } finally {
        sg.loading = false;
        onRerender();
      }
    }, sg.loading || sg.selectedSheets.length === 0));
    box.append(pickBar);
  }

  if (sg.scanRes) {
    const sCard = mk('div', null, 'st-wb-subcard');
    sCard.setAttribute('data-testid', 'dialogue-sheet-scan-result');
    const excluded = Array.isArray(sg.scanRes.excludedSheetNames) ? sg.scanRes.excludedSheetNames : [];
    const bytesMap = sg.scanRes.sheetBytesRead || {};
    const zeroReadSummary = excluded.length > 0
      ? excluded.map(name => `${name}: ${bytesMap[name] ?? 0} 字节读取`).join(' | ')
      : '全部工作表均已纳管';
    const sensCols = (sg.scanRes.sensitiveColumns || [])
      .map(c => (typeof c === 'string' ? c : `${c.sheetName ? `${c.sheetName}.` : ''}${c.colName || c.headerName || ''}`))
      .filter(Boolean)
      .join('、');
    sCard.append(
      mk('strong', sg.scanRes.intercepted ? '已拦截高敏列（已阻断原值外传并生成替身）' : '当前选中工作表已通过脱敏扫描'),
      mk('div', `命中敏感列：${sensCols || '无'}`, 'st-muted-xs'),
      mk('div', `未选工作表零读取核验：${zeroReadSummary}`, 'st-muted-xs st-tabular'),
    );
    if (sg.surrogateRes?.sheets) {
      sCard.append(mk('div', `已生成仿真替身工作表：${Object.keys(sg.surrogateRes.sheets).join('、')}`, 'st-muted-xs'));
    }
    box.append(sCard);
  }
  return box;
}

export function renderInlineHandoffCard(doc, dlg, repoId, apiJson, apiPost, onToast, onRefreshRepo, onRerender, onReload) {
  const { mk, badge, testBtn } = createDom(doc);
  const box = mk('div', null, 'st-card st-wb-panel-card');
  box.setAttribute('data-testid', 'dialogue-handoff-card');
  const hData = dlg.handoffByRepo[repoId];
  const loading = Boolean(dlg.handoffLoadingByRepo[repoId]);

  const head = mk('div', null, 'st-focus-card-head');
  head.append(
    mk('strong', '承接本机外部助手历史会话交接'),
    testBtn(loading ? '扫描中…' : '重新扫描', 'dialogue-handoff-reload-btn', 'st-btn st-btn-xs', () => {
      onReload?.();
    }, loading),
  );
  box.append(head);

  if (loading && !hData) {
    box.append(mk('div', '正在检索本机待接入外部会话交接包…', 'st-muted-xs'));
    return box;
  }
  if (!hData || !hData.ok || hData.notFound || hData.empty) {
    box.append(mk('p', hData?.error || '当前工作区暂无待接入的外部助手交接包。若从 Claude Code / Codex / Kimi 发起交接，刷新后将自动列出。', 'st-muted-xs'));
    return box;
  }

  const hId = hData.handoffId || hData.id || 'handoff';
  const info = mk('div', null, 'st-wb-subcard');
  info.append(
    mk('div', `${hData.title || hId}`, ''),
    badge(`来源宿主：${hData.sourceHost || hData.fromHost || '外部助手'}`, 'indigo'),
    badge(`状态：${hData.handoffStatus === 'incorporated' ? '已并入' : '待接入'}`, hData.handoffStatus === 'incorporated' ? 'emerald' : 'amber'),
  );
  if (hData.summary || hData.objective || hData.hostProbe?.summary) {
    info.append(mk('p', hData.summary || hData.objective || hData.hostProbe?.summary, 'st-muted-xs'));
  }
  if (hData.handoffStatus !== 'incorporated') {
    info.append(testBtn('确认并入当前项目上下文', 'dialogue-handoff-incorp-btn', 'st-btn st-btn-xs', async () => {
      if (typeof apiPost !== 'function') return;
      await apiPost('/api/studio/handoff/incorporate', { repo: repoId, handoffId: hId }).catch(() => null);
      hData.handoffStatus = 'incorporated';
      onToast?.(`已并入外部会话交接包 ${hId}`, { tone: 'emerald' });
      await onRefreshRepo?.();
      onRerender();
    }));
  }
  box.append(info);
  return box;
}
