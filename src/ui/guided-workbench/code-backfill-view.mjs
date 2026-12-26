// @requirement REQ-STUDIO-027
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 存量代码反推补全制品（legacy-backfill）只读盘点与强制只读派发视图（零服务端导入，严禁使用 U+00B7）

import { t, formatList } from '../../i18n.mjs';
import { createDomHelpers } from './shared.mjs';

function buildReadonlyBackfillPrompt({ modules, targetTypes, focusNote, allowedEdgesSummary }) {
  const modLines = modules.map(m => {
    const files = (m.sampleFiles || []).slice(0, 6).join(', ');
    return t('requirements.backfill_module_line', { module: m.moduleId, sources: m.sourceCount, tests: m.testCount, files: files || t('requirements.backfill_files_readonly_scan') });
  });
  const typeNames = formatList(targetTypes.map(t => `${t.displayName} (${t.type})`));
  const lines = [
    t('requirements.cells_readonly_mode_code_module_test_file_current_repo_backfill_artifact_baseline'),
    '',
    t('requirements.batch_readonly_scope_read_env_file_suffix'),
    ...modLines,
    '',
    t('requirements.artifact_persist_dir_artifacts_typenames_requirement_decision_spec_scenario', { type_names: typeNames || 'requirement、decision、spec、scenario' }),
    ...(allowedEdgesSummary?.length > 0 ? [t('requirements.artifact_link_allowededgessummary_slice_0_12_join', { slice: allowedEdgesSummary.slice(0, 12).join(' | ') })] : []),
    ...(focusNote ? [t('requirements.supplement_focusnote', { focus_note: focusNote })] : []),
    '',
    t('requirements.constraint_forbid'),
    t('requirements.x_1_readonly_read_module_source_test_change_source_file_source'),
    t('requirements.x_2_implements_test_requirement_spec_acceptance_scenario_capability'),
    t('requirements.backfill_prompt_rule3'),
  ];
  return lines.join('\n');
}

export function renderCodeBackfillView(doc, state, opts) {
  const { mk, badge } = createDomHelpers(doc);
  const {
    snap,
    writable = true,
    onStateChange,
    onReloadCodeBackfill,
    onSwitchToProfiles,
    onDispatchCodeBackfill,
    onCopyText,
    onToast,
  } = opts;

  const wrap = mk('div', null, 'st-wb-section-stack');
  wrap.setAttribute('data-testid', 'dialogue-code-backfill-card');

  if (state._codeBackfillLoadError && !state.wbCodeBackfill) {
    const errCard = mk('div', null, 'st-card st-wb-panel-card');
    const errEl = mk('div', state._codeBackfillLoadError, 'st-wb-inline-error');
    errEl.setAttribute('role', 'alert');
    const retryBtn = mk('button', t('requirements.scan_code_module'), 'st-btn st-btn-xs');
    retryBtn.type = 'button';
    retryBtn.setAttribute('data-testid', 'code-backfill-reload-btn');
    retryBtn.addEventListener('click', () => onReloadCodeBackfill?.());
    errCard.append(errEl, retryBtn);
    wrap.append(errCard);
    return wrap;
  }

  const data = state.wbCodeBackfill;
  if (!data) {
    const loading = mk('div', null, 'st-card st-wb-panel-card');
    loading.append(mk('p', t('requirements.in_progress_readonly_scan_repo_code_module_test_file_artifact_coverage'), 'st-muted-xs'));
    wrap.append(loading);
    return wrap;
  }

  const sum = data.summary || {};
  const modules = Array.isArray(data.modules) ? data.modules : [];
  const creatableTypes = Array.isArray(data.creatableTypes) ? data.creatableTypes : [];

  const isUnconfigured = snap?.configStatus === 'unconfigured' || !data.configured;
  const isProfileInvalid = snap?.profileContext?.exitGatePolicy === 'profile-config-invalid';
  const securityTier = state.env?.securityTier || state.securityTier || 'public';

  const kpiStrip = mk('div', null, 'st-lc-kpi-strip');
  const addKpi = (lbl, val, sub, tone) => {
    const c = mk('div', null, 'st-card st-lc-kpi-card');
    c.append(mk('div', lbl, 'st-muted-xs'), mk('div', val, 'st-lc-kpi-val st-tabular'), badge(sub, tone));
    kpiStrip.append(c);
  };
  addKpi(t('requirements.source_module'), t('requirements.count_units', { count: sum.totalModules ?? 0 }), t('requirements.source_sum_totalsourcefiles_0_test_sum_totaltestfiles_0', { total_source_files: sum.totalSourceFiles ?? 0, total_test_files: sum.totalTestFiles ?? 0 }), 'indigo');
  addKpi(t('requirements.pending_fill_baseline_module'), t('requirements.count_units', { count: sum.uncoveredModules ?? 0 }), t('requirements.batch_1_5_items_module'), (sum.uncoveredModules ?? 0) > 0 ? 'amber' : 'emerald');
  addKpi(t('requirements.coverage_module'), t('requirements.count_units', { count: sum.coveredModules ?? 0 }), t('requirements.graph_local_backfill_ledger'), (sum.coveredModules ?? 0) > 0 ? 'emerald' : 'zinc');
  addKpi(t('requirements.doc_artifact'), t('requirements.count_docs', { count: sum.existingArtifactCount ?? 0 }), t('requirements.persist_artifacts_source'), 'zinc');
  wrap.append(kpiStrip);

  if (isUnconfigured) {
    const gateBanner = mk('div', null, 'st-notice-banner is-warn st-focus-card-head');
    gateBanner.setAttribute('data-testid', 'code-backfill-unconfigured-gate');
    gateBanner.append(
      mk('span', t('requirements.readonly_code_module_agent_generate_artifact_persist_done_1_steps_project_profile')),
      (() => {
        const goBtn = mk('button', t('requirements.done_project_profile_initialize'), 'st-btn st-btn-emerald st-btn-xs');
        goBtn.type = 'button';
        goBtn.setAttribute('data-testid', 'code-backfill-goto-profiles-btn');
        goBtn.addEventListener('click', () => onSwitchToProfiles?.({ returnToolDrawer: 'code-backfill' }));
        return goBtn;
      })(),
    );
    wrap.append(gateBanner);
  } else if (isProfileInvalid) {
    const invBanner = mk('div', t('requirements.current_repo_profilepacks_config_validate_error_project_profile_backfill_persist'), 'st-notice-banner is-warn');
    invBanner.setAttribute('data-testid', 'code-backfill-invalid-profile-gate');
    wrap.append(invBanner);
  } else if (!writable) {
    const roBanner = mk('div', t('requirements.current_places_readonly_mode_module_coverage_list_copy_readonly_none_persist'), 'st-notice-banner is-info');
    wrap.append(roBanner);
  }

  // 初始化选中状态（未建链态不预勾复选框，避免与前置初始化提示冲突）
  if (!Array.isArray(state.wbBackfillSelectedModules)) {
    state.wbBackfillSelectedModules = isUnconfigured
      ? []
      : modules
          .filter(m => m.coverageStatus === 'uncovered')
          .slice(0, 3)
          .map(m => m.moduleId);
  }
  const validModIds = new Set(modules.map(m => m.moduleId));
  state.wbBackfillSelectedModules = state.wbBackfillSelectedModules.filter(id => validModIds.has(id));

  if (!Array.isArray(state.wbBackfillSelectedTypes) || state.wbBackfillSelectedTypes.length === 0) {
    const defaults = creatableTypes.filter(t => t.defaultSelected).map(t => t.type);
    state.wbBackfillSelectedTypes = defaults.length > 0 ? defaults : creatableTypes.slice(0, 4).map(t => t.type);
  }

  const modCard = mk('div', null, 'st-card st-wb-panel-card');
  const modHead = mk('div', null, 'st-wb-card-head');
  modHead.append(
    mk(
      'h3',
      isUnconfigured
        ? t('requirements.code_module_preview_done_1_steps_initialize')
        : t('requirements.steps_batch_backfill_code_module_1_5_items'),
      'st-wb-h3',
    ),
    (() => {
      const refBtn = mk('button', t('requirements.scan_coverage'), 'st-btn st-btn-xs');
      refBtn.type = 'button';
      refBtn.setAttribute('data-testid', 'code-backfill-refresh-btn');
      refBtn.addEventListener('click', () => onReloadCodeBackfill?.());
      return refBtn;
    })(),
  );
  modCard.append(modHead);

  if (modules.length === 0) {
    modCard.append(mk('p', t('requirements.scan_source_test_file_auto_skipped_env_file_dir'), 'st-muted-xs'));
  } else {
    const list = mk('div', null, 'real-repo-case-list');
    for (const mod of modules.slice(0, 40)) {
      const checked = state.wbBackfillSelectedModules.includes(mod.moduleId);
      const row = mk('div', null, 'list-row');
      row.setAttribute('data-testid', `code-backfill-module-${mod.moduleId}`);
      const left = mk('label', null, 'st-wb-check-label');
      const cb = mk('input');
      cb.type = 'checkbox';
      cb.checked = checked;
      cb.disabled = !checked && state.wbBackfillSelectedModules.length >= 5;
      cb.addEventListener('change', () => {
        const next = new Set(state.wbBackfillSelectedModules);
        if (cb.checked && next.size < 5) next.add(mod.moduleId);
        else next.delete(mod.moduleId);
        state.wbBackfillSelectedModules = [...next];
        onStateChange?.();
      });
      const sampleTxt = (mod.sampleFiles || []).slice(0, 3).join(' | ');
      left.append(
        cb,
        mk('strong', mod.moduleId, 'st-primary-title'),
        mk('span', t('requirements.source_mod_sourcecount_test_mod_testcount_sampletxt', { source_count: mod.sourceCount, test_count: mod.testCount, sample_txt: sampleTxt ? ` | ${sampleTxt}` : '' }), 'st-muted-xs'),
      );
      const right = mk('div', null, 'st-focus-title-row st-case-row-right');
      right.append(
        mod.coverageStatus === 'covered'
          ? badge(t('requirements.coverage_mod_coveredartifactids_slice_0_2_join', { slice: mod.coveredArtifactIds.slice(0, 2).join(', ') }), 'emerald')
          : badge(t('requirements.pending_fill_baseline'), 'amber'),
      );
      row.append(left, right);
      list.append(row);
    }
    modCard.append(list);
  }
  wrap.append(modCard);

  const cfgCard = mk('div', null, 'st-card st-wb-panel-card');
  cfgCard.append(mk('h3', t('requirements.steps_confirm_generate_artifact_readonly_security_boundary'), 'st-wb-h3'));
  if (creatableTypes.length > 0) {
    const typeRow = mk('div', null, 'st-wb-chip-row');
    for (const ct of creatableTypes) {
      const isOn = state.wbBackfillSelectedTypes.includes(ct.type);
      const lbl = mk('label', null, 'st-wb-check-label');
      const cb = mk('input');
      cb.type = 'checkbox';
      cb.checked = isOn;
      cb.setAttribute('data-testid', `code-backfill-type-${ct.type}`);
      cb.addEventListener('change', () => {
        const next = new Set(state.wbBackfillSelectedTypes);
        if (cb.checked) next.add(ct.type);
        else next.delete(ct.type);
        state.wbBackfillSelectedTypes = [...next];
        onStateChange?.();
      });
      lbl.append(cb, mk('span', `${ct.displayName} (${ct.type})`));
      typeRow.append(lbl);
    }
    cfgCard.append(typeRow);
  } else {
    cfgCard.append(mk('div', t('requirements.initialize_project_profile_current_profile_auto_column_artifacts_artifact'), 'st-muted-xs'));
  }

  const noteInp = mk('input', null, 'st-input');
  noteInp.placeholder = t('requirements.optional_supplement_batch_scope_status_error_places_api_boundary');
  noteInp.value = state.wbBackfillFocusNote || '';
  noteInp.setAttribute('data-testid', 'code-backfill-note-input');
  noteInp.addEventListener('input', () => { state.wbBackfillFocusNote = noteInp.value; });
  cfgCard.append(noteInp);

  const needPublicAck = securityTier === 'public';
  if (needPublicAck) {
    const ackLbl = mk('label', null, 'st-wb-check-label');
    const ackCb = mk('input');
    ackCb.type = 'checkbox';
    ackCb.checked = Boolean(state.wbBackfillPublicEgressAck);
    ackCb.setAttribute('data-testid', 'code-backfill-egress-ack');
    ackCb.addEventListener('change', () => {
      state.wbBackfillPublicEgressAck = ackCb.checked;
      onStateChange?.();
    });
    ackLbl.append(ackCb, mk('span', t('requirements.confirmed_local_agent_send_module_path_auto_env_file_suffix_cells_readonly_source')));
    cfgCard.append(ackLbl);
  }

  const chosenMods = modules.filter(m => state.wbBackfillSelectedModules.includes(m.moduleId));
  const chosenTypes = creatableTypes.filter(t => state.wbBackfillSelectedTypes.includes(t.type));
  const promptText = buildReadonlyBackfillPrompt({
    modules: chosenMods,
    targetTypes: chosenTypes,
    focusNote: String(state.wbBackfillFocusNote || '').trim(),
    allowedEdgesSummary: data.allowedEdgesSummary,
  });

  const canDispatch = Boolean(
    writable
    && !isUnconfigured
    && !isProfileInvalid
    && chosenMods.length > 0
    && (!needPublicAck || state.wbBackfillPublicEgressAck),
  );

  const actBar = mk('div', null, 'st-wb-hitl-bar');
  const copyBtn = mk('button', t('requirements.copy_readonly'), 'st-btn st-btn-xs');
  copyBtn.type = 'button';
  copyBtn.disabled = chosenMods.length === 0;
  copyBtn.setAttribute('data-testid', 'code-backfill-copy-btn');
  copyBtn.addEventListener('click', () => {
    if (typeof onCopyText === 'function') onCopyText(promptText);
    onToast?.(t('requirements.copied_readonly'), { tone: 'emerald' });
  });

  const dispatchBtn = mk('button', t('requirements.agent_readonly_generate'), 'st-btn st-btn-emerald');
  dispatchBtn.type = 'button';
  dispatchBtn.disabled = !canDispatch;
  dispatchBtn.setAttribute('data-testid', 'code-backfill-dispatch-btn');
  dispatchBtn.title = canDispatch
    ? t('requirements.force_readonly_mode_think_readonly_local_agent_read_module_preview')
    : t('requirements.done_profile_initialize_module_confirm_readonly_outbound_boundary');
  dispatchBtn.addEventListener('click', () => {
    if (!canDispatch) return;
    onDispatchCodeBackfill?.({
      moduleIds: chosenMods.map(m => m.moduleId),
      prompt: promptText,
      title: t('requirements.backfill_dispatch_title', { modules: chosenMods.map(m => m.moduleId).slice(0, 2).join(' / ') }),
    });
  });

  actBar.append(
    mk('span', t('requirements.security_server_force_readonly_tool_readonly_persist_artifacts_human_audit_active'), 'st-muted-xs'),
    (() => {
      const grp = mk('div', null, 'st-graph-controls');
      grp.append(copyBtn, dispatchBtn);
      return grp;
    })(),
  );
  cfgCard.append(actBar);
  wrap.append(cfgCard);
  return wrap;
}
