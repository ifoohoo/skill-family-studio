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

import { t, formatList, resolveServerMessage } from '../../i18n.mjs';
import { describeDocumentIdentity } from '../../human-semantic-summary.mjs';
import {
  renderCodeBackfillView,
  renderProfilesQaView,
  renderRemediationView,
  renderSopReverseView,
} from '../guided-workbench-ui.mjs';
import { resolveDefaultProfileSelection } from '../guided-workbench/shared.mjs';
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
  const resolveDefaultProfileKind = () => {
    if (state.wbProfileKind) return state.wbProfileKind;
    const sel = resolveDefaultProfileSelection({
      declaredSpecs: state.wbProfilesData?.projectCheck?.declaredSpecs || state.snap?.profileContext?.declaredSpecs || [],
      declaredCustomPaths: state.wbProfilesData?.declaredCustomPaths || [],
      isUnconfigured: state.snap?.configStatus === 'unconfigured',
    });
    return sel.kind;
  };
  const computeSelectedSpecs = () => {
    const kindId = resolveDefaultProfileKind();
    const customSpecs = Array.isArray(state.wbProfileCustomSpecs) ? state.wbProfileCustomSpecs : [];
    const q1 = state.wbProfilesData?.questions?.[0]?.options?.find(o => o.id === kindId);
    const q2Opts = state.wbProfilesData?.questions?.[1]?.options || [];
    const specs = kindId === 'custom-only'
      ? [...customSpecs]
      : [...(q1?.specs || (kindId === 'software-web' ? ['software-engineering:web'] : ['skill-family:L2', 'software-engineering:web'])), ...customSpecs];
    for (const extraId of state.wbProfileExtras || []) {
      const eo = q2Opts.find(o => o.id === extraId);
      for (const sp of eo?.addSpecs || []) specs.push(sp);
    }
    return [...new Set(specs.filter(Boolean))];
  };
  const getSelectedCustomPaths = () => (
    Array.isArray(state.wbProfileCustomPaths)
      ? [...new Set(state.wbProfileCustomPaths.map(s => String(s || '').trim()).filter(Boolean))]
      : []
  );
  const buildTypeOverridePayload = () => {
    const overrides = state.wbProfileTypeOverrides;
    if (!overrides || typeof overrides !== 'object' || Object.keys(overrides).length === 0) return {};
    const enabledTypes = [];
    const disabledTypes = [];
    for (const [k, v] of Object.entries(overrides)) {
      if (v === true) enabledTypes.push(k);
      else if (v === false) disabledTypes.push(k);
    }
    return {
      ...(enabledTypes.length > 0 ? { enabledTypes } : {}),
      ...(disabledTypes.length > 0 ? { disabledTypes } : {}),
    };
  };

  const loadWorkbenchToolData = async toolKey => {
    if (toolKey === 'profiles' && (!state.wbProfilesData || !state.wbProfileComposed) && !dlg._profilesLoading && typeof apiJson === 'function') {
      dlg._profilesLoading = true;
      state._profilesLoadError = null;
      try {
        const pRes = state.wbProfilesData || await apiJson(`/api/studio/workbench/profiles?repo=${encodeURIComponent(curRepoId)}`);
        state.wbProfilesData = pRes;
        if (pRes && (!state.wbProfileKind || !Array.isArray(state.wbProfileCustomPaths))) {
          const sel = resolveDefaultProfileSelection({
            declaredSpecs: pRes.projectCheck?.declaredSpecs || state.snap?.profileContext?.declaredSpecs || [],
            declaredCustomPaths: pRes.declaredCustomPaths || [],
            isUnconfigured: state.snap?.configStatus === 'unconfigured',
          });
          if (!state.wbProfileKind) state.wbProfileKind = sel.kind;
          if (!Array.isArray(state.wbProfileCustomPaths)) state.wbProfileCustomPaths = sel.customPaths;
          if (!Array.isArray(state.wbProfileCustomSpecs)) state.wbProfileCustomSpecs = sel.customSpecs;
        }
        if (pRes && !state.wbProfileComposed && typeof apiPost === 'function') {
          const customPaths = getSelectedCustomPaths();
          const comp = await apiPost('/api/studio/workbench/profiles/compose', {
            repo: curRepoId,
            specs: computeSelectedSpecs(),
            ...(customPaths.length > 0 ? { customPaths } : {}),
            projectId: repo?.name || curRepoId || 'my-project',
            projectName: curRepoName || t('dialogue.project'),
            ...buildTypeOverridePayload(),
          }).catch(err => ({ ok: false, error: resolveServerMessage(err, 'dialogue.failed_ui_1934') }));
          state.wbProfileComposed = comp;
        }
      } catch (err) {
        state._profilesLoadError = resolveServerMessage(err, 'dialogue.read_project_profile_config_failed');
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
    } else if (toolKey === 'code-backfill' && !state.wbCodeBackfill && !dlg._codeBackfillLoading && typeof apiJson === 'function') {
      dlg._codeBackfillLoading = true;
      state._codeBackfillLoadError = null;
      try {
        const bfRes = await apiJson(`/api/studio/workbench/code-backfill?repo=${encodeURIComponent(curRepoId)}&refresh=1`);
        state.wbCodeBackfill = bfRes;
      } catch (err) {
        state._codeBackfillLoadError = resolveServerMessage(err, 'dialogue.scan_code_module_failed');
      } finally {
        dlg._codeBackfillLoading = false;
      }
      if (state.cleanTab === 'dialogue' && state.repoId === curRepoId) {
        rerenderDialogue();
      }
    } else if (toolKey === 'handoff' && !dlg.handoffLoadingByRepo[curRepoId] && typeof apiJson === 'function') {
      dlg.handoffLoadingByRepo[curRepoId] = true;
      await apiJson(`/api/studio/handoff?repo=${encodeURIComponent(curRepoId)}`)
        .then(res => { dlg.handoffByRepo[curRepoId] = res; })
        .catch(err => { dlg.handoffByRepo[curRepoId] = { ok: false, notFound: true, error: resolveServerMessage(err, 'dialogue.none_mount_handoff') }; })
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
    ['profiles', isUnconfigured ? t('dialogue.initialize_project_config') : t('dialogue.project_profile')],
    ['code-backfill', t('dialogue.code')],
    ...(!isUnconfigured || isToolExclusive ? [['sop-reverse', t('dialogue.doc_requirement')]] : []),
    ...(hasSpreadsheetFiles || dlg.activeToolDrawer === 'sheet-guard' ? [['sheet-guard', t('dialogue.sheet_sensitive_redact')]] : []),
    ['handoff', t('dialogue.history_session_handoff')],
    ...(isUnconfigured ? [] : [['remediation', t('dialogue.column_ui_1942')]]),
  ];
  for (const [tKey, tLbl] of toolChoices) {
    const active = dlg.activeToolDrawer === tKey;
    const b = testBtn(
      tLbl,
      `dialogue-tool-${tKey}`,
      `st-seg-btn${active ? ' is-active' : ''}`,
      () => {
        opts.onUserBusinessAction?.();
        dlg.returnToolDrawer = null;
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
  onOpenTab,
  onOpenExecutionDrawer,
  rerenderDialogue,
}) {
  const { mk, testBtn } = createDom(doc);
  const drawerBox = mk('div', null, 'clean-tool-drawer is-exclusive-tool');
  drawerBox.setAttribute('data-testid', 'dialogue-exclusive-tool-view');
  const drawerHead = mk('div', null, 'st-focus-card-head clean-tool-drawer-head');
  const drawerHeadLeft = mk('div', null, 'st-graph-controls');
  const isUnconfDrawer = snap?.configStatus === 'unconfigured';
  const drawerHeadCopy = dlg.activeToolDrawer === 'sop-reverse'
    ? (state.wbSopPreview ? t('dialogue.readonly_generated_write_disk') : t('dialogue.select_input_doc_trial_readonly'))
    : (dlg.activeToolDrawer === 'code-backfill'
      ? t('dialogue.readonly_code_test_coverage_module_generate_artifact_source')
      : (dlg.activeToolDrawer === 'profiles'
        ? (isUnconfDrawer ? t('dialogue.select_project_initialize_config') : t('dialogue.current_project_profile_artifact_mount_custom_profile_pack'))
        : t('dialogue.tool_panel_original_file_keep_readonly')));
  const statusLabelEl = mk('span', drawerHeadCopy, 'st-muted-xs');
  statusLabelEl.setAttribute('data-testid', 'dialogue-tool-status-copy');
  drawerHeadLeft.append(toolPills, statusLabelEl);
  const closeToolDrawer = () => {
    const wasProfiles = dlg.activeToolDrawer === 'profiles';
    dlg.activeToolDrawer = null;
    dlg.returnToolDrawer = null;
    const retTab = wasProfiles ? (state.returnCleanTab || state.returnTabBeforeProfileDrawer) : null;
    const retSubView = wasProfiles ? state.returnSubView : null;
    if (wasProfiles) {
      state.returnCleanTab = null;
      state.returnSubView = null;
      state.returnTabBeforeProfileDrawer = null;
    }
    if (retTab && retTab !== 'dialogue' && retTab !== 'guide' && typeof onOpenTab === 'function') {
      if (retTab === 'requirements' && retSubView && cleanState?.requirements) cleanState.requirements.subView = retSubView;
      onOpenTab(retTab);
      return;
    }
    rerenderDialogue();
    resetDialogueViewportScroll(doc);
  };
  const profileReturnTab = state.returnCleanTab || state.returnTabBeforeProfileDrawer;
  drawerHead.append(
    drawerHeadLeft,
    testBtn(
      dlg.activeToolDrawer === 'profiles' && profileReturnTab && profileReturnTab !== 'dialogue'
        ? t('dialogue.back_page')
        : t('dialogue.back_dialogue'),
      'dialogue-close-tool-drawer-btn',
      'st-btn st-btn-xs',
      closeToolDrawer,
    ),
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
        kindLabel: entry?.kindLabel || identity?.kindLabel || t('dialogue.project_file'),
      };
    }),
    apiJson,
    onStateChange: () => rerenderDialogue(),
    onCloseDrawer: closeToolDrawer,
    onRefreshRepo,
    onToast,
    onCopyText,
    onOpenExecutionDrawer,
    onComposeProfile: async () => {
      if (typeof apiPost === 'function') {
        const overrides = state.wbProfileTypeOverrides && typeof state.wbProfileTypeOverrides === 'object'
          ? state.wbProfileTypeOverrides
          : {};
        const enabledTypes = Object.entries(overrides).filter(([, v]) => v === true).map(([k]) => k);
        const disabledTypes = Object.entries(overrides).filter(([, v]) => v === false).map(([k]) => k);
        const customPaths = Array.isArray(state.wbProfileCustomPaths)
          ? [...new Set(state.wbProfileCustomPaths.map(s => String(s || '').trim()).filter(Boolean))]
          : [];
        state.wbProfileComposed = await apiPost('/api/studio/workbench/profiles/compose', {
          repo: curRepoId,
          specs: computeSelectedSpecs(),
          ...(customPaths.length > 0 ? { customPaths } : {}),
          projectId: repo?.name || curRepoId || 'my-project',
          projectName: curRepoName || t('dialogue.project'),
          ...(enabledTypes.length > 0 ? { enabledTypes } : {}),
          ...(disabledTypes.length > 0 ? { disabledTypes } : {}),
        }).catch(err => ({ ok: false, error: resolveServerMessage(err, 'dialogue.failed_ui_1934') }));
      }
      rerenderDialogue();
    },
    onReloadProfiles: () => {
      state._profilesLoadError = null;
      state.wbProfilesData = null;
      state.wbProfileComposed = null;
      void loadWorkbenchToolData('profiles');
      rerenderDialogue();
    },
    onReloadCodeBackfill: () => {
      state._codeBackfillLoadError = null;
      state.wbCodeBackfill = null;
      void loadWorkbenchToolData('code-backfill');
      rerenderDialogue();
    },
    onSwitchToProfiles: switchOpts => {
      const originDrawer = switchOpts?.returnToolDrawer || (dlg.activeToolDrawer === 'code-backfill' ? 'code-backfill' : null);
      if (originDrawer) dlg.returnToolDrawer = originDrawer;
      dlg.activeToolDrawer = 'profiles';
      state._profilesLoadError = null;
      state.wbProfilesData = null;
      state.wbProfileComposed = null;
      void loadWorkbenchToolData('profiles');
      rerenderDialogue();
      resetDialogueViewportScroll(doc);
    },
    onDispatchCodeBackfill: payload => {
      dlg.pendingBackfillDispatch = payload;
      dlg.activeToolDrawer = null;
      rerenderDialogue();
      resetDialogueViewportScroll(doc);
    },
    onProfileApplied: async () => {
      if (cleanState?.requirements?.dataByRepo) delete cleanState.requirements.dataByRepo[curRepoId];
      if (cleanState?.tests) cleanState.tests.needsStatusRefresh = true;
      state.wbProfilesData = null;
      state.wbProfileComposed = null;
      state.wbProfileKind = null;
      state.wbProfileCustomPaths = null;
      state.wbProfileCustomSpecs = null;
      state._profilesLoadError = null;
      state.wbCodeBackfill = null;
      state.wbRemediation = null;
      const returnDrawer = dlg.returnToolDrawer;
      await onRefreshRepo?.();
      if (returnDrawer === 'code-backfill') {
        dlg.returnToolDrawer = null;
        dlg.activeToolDrawer = 'code-backfill';
        void loadWorkbenchToolData('code-backfill');
        rerenderDialogue();
        resetDialogueViewportScroll(doc);
      }
      return true;
    },
  };
  if (dlg.activeToolDrawer === 'profiles') {
    if ((!state.wbProfilesData || !state.wbProfileComposed) && !dlg._profilesLoading && !state._profilesLoadError) {
      void loadWorkbenchToolData('profiles');
    }
    drawerBox.append(renderProfilesQaView(doc, state, wbOpts));
  } else if (dlg.activeToolDrawer === 'code-backfill') {
    if (!state.wbCodeBackfill && !dlg._codeBackfillLoading && !state._codeBackfillLoadError) {
      void loadWorkbenchToolData('code-backfill');
    }
    drawerBox.append(renderCodeBackfillView(doc, state, wbOpts));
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
  head.append(mk('strong', t('dialogue.surrogate')), badge(t('dialogue.public_redact'), 'emerald'));
  box.append(head, mk('p', t('dialogue.select_sheet_file_input_path_auto_sheet_scan_sensitive_column_generate_redact'), 'st-muted-xs'));

  const row = mk('div', null, 'st-graph-controls');
  if (sheets.length > 0) {
    const sel = mk('select', null, 'st-select');
    sel.setAttribute('aria-label', t('dialogue.select_scan_sheet_file'));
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
    inp.placeholder = t('dialogue.input_repo_xlsx_csv_path');
    inp.value = sg.selectedPath || '';
    inp.addEventListener('input', () => { sg.selectedPath = inp.value; });
    row.append(inp);
  }

  row.append(testBtn(sg.loading ? t('dialogue.text_ui_1957') : t('dialogue.sheet'), 'dialogue-sheet-inspect-btn', 'st-btn st-btn-xs', async () => {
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
      sg.error = resolveServerMessage(err, 'dialogue.sheet_failed');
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
        ? String(sg.inspectRes.sheetBytesRead[sName])
        : '';
      const chip = mk('button', (checked ? (byteNote ? t('dialogue.tool_drawers_sheet_chip_selected_with_bytes', { name: sName, bytes: byteNote }) : t('dialogue.tool_drawers_sheet_chip_selected', { name: sName })) : (byteNote ? t('dialogue.tool_drawers_sheet_chip_with_bytes', { name: sName, bytes: byteNote }) : String(sName))), `st-btn st-btn-xs${checked ? ' is-active' : ''}`);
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
    pickBar.append(testBtn(t('dialogue.scan_sensitive_column_generate_surrogate'), 'dialogue-sheet-scan-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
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
        onToast?.(t('dialogue.sheet_scan_complete_sensitive_column'), { tone: 'emerald' });
      } catch (err) {
        if (err?.payload && (err.payload.intercepted || err.payload.code === 'PUBLIC_SENSITIVE_SHEET_INTERCEPTED' || err.payload.sheetBytesRead)) {
          sg.scanRes = err.payload;
          sg.surrogateRes = err.payload.surrogate || null;
          onToast?.(t('dialogue.intercept_sensitive_column_auto_generate_surrogate_sample'), { tone: 'amber' });
        } else {
          sg.error = resolveServerMessage(err, 'dialogue.sensitive_column_scan_failed');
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
      ? excluded.map(name => t('dialogue.name_bytesmap_name_0_byte_read', { name: name, bytes_map: bytesMap[name] ?? 0 })).join(' | ')
      : t('dialogue.all_sheet');
    const sensCols = formatList((sg.scanRes.sensitiveColumns || []).map(c => (typeof c === 'string' ? c : `${c.sheetName ? `${c.sheetName}.` : ''}${c.colName || c.headerName || ''}`)).filter(Boolean));
    sCard.append(
      mk('strong', sg.scanRes.intercepted ? t('dialogue.intercept_sensitive_column_generate_surrogate') : t('dialogue.current_sheet_approved_redact_scan')),
      mk('div', sensCols ? t('dialogue.tool_drawers_sensitive_columns_hit', { columns: sensCols }) : t('dialogue.tool_drawers_sensitive_columns_none'), 'st-muted-xs'),
      mk('div', t('dialogue.unselected_sheet_read_verify_zeroreadsummary', { zero_read_summary: zeroReadSummary }), 'st-muted-xs st-tabular'),
    );
    if (sg.surrogateRes?.sheets) {
      sCard.append(mk('div', t('dialogue.generated_surrogate_sheet_object_keys_sg_surrogateres_sheets_join', { keys: formatList(Object.keys(sg.surrogateRes.sheets)) }), 'st-muted-xs'));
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
    mk('strong', t('dialogue.assistant_history_session_handoff')),
    testBtn(loading ? t('dialogue.scan') : t('dialogue.scan_ui_1975'), 'dialogue-handoff-reload-btn', 'st-btn st-btn-xs', () => {
      onReload?.();
    }, loading),
  );
  box.append(head);

  if (loading && !hData) {
    box.append(mk('div', t('dialogue.in_progress_mount_session_handoff'), 'st-muted-xs'));
    return box;
  }
  if (!hData || !hData.ok || hData.notFound || hData.empty) {
    box.append(mk('p', resolveServerMessage(hData, 'dialogue.current_none_mount_assistant_handoff_claude_code_codex_kimi_handoff_refresh_auto'), 'st-muted-xs'));
    return box;
  }

  const hId = hData.handoffId || hData.id || 'handoff';
  const info = mk('div', null, 'st-wb-subcard');
  info.append(
    mk('div', `${hData.title || hId}`, ''),
    badge(t('dialogue.tool_drawers_handoff_source_host', { host: hData.sourceHost || hData.fromHost || t('dialogue.tool_drawers_handoff_source_fallback') }), 'indigo'),
    badge(hData.handoffStatus === 'incorporated' ? t('dialogue.tool_drawers_handoff_status_incorporated') : t('dialogue.tool_drawers_handoff_status_pending'), hData.handoffStatus === 'incorporated' ? 'emerald' : 'amber'),
  );
  if (hData.summary || hData.objective || hData.hostProbe?.summary) {
    info.append(mk('p', hData.summary || hData.objective || hData.hostProbe?.summary, 'st-muted-xs'));
  }
  if (hData.handoffStatus !== 'incorporated') {
    info.append(testBtn(t('dialogue.confirm_current_project_context'), 'dialogue-handoff-incorp-btn', 'st-btn st-btn-xs', async () => {
      if (typeof apiPost !== 'function') return;
      await apiPost('/api/studio/handoff/incorporate', { repo: repoId, handoffId: hId }).catch(() => null);
      hData.handoffStatus = 'incorporated';
      onToast?.(t('dialogue.session_handoff_hid', { h_id: hId }), { tone: 'emerald' });
      await onRefreshRepo?.();
      onRerender();
    }));
  }
  box.append(info);
  return box;
}
