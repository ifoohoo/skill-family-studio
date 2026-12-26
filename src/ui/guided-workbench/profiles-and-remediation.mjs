// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027

import { t, formatList, resolveServerMessage } from '../../i18n.mjs';
/**
 * 入口 ②（问答式画像选型）与入口 ③（存量体检与有序整改队列）视图模块。
 */

import { createStatusBadgeNode, stripUiEmoji } from '../tri-shell-state.mjs';
import {
  createDomHelpers,
  humanizeProfileSpecList,
  resolveDefaultProfileSelection,
} from './shared.mjs';

export function renderProfilesQaView(doc, state, opts) {
  const { mk, badge } = createDomHelpers(doc);
  const { repoId, writable, apiJson, onStateChange, onRefreshRepo, onToast } = opts;

  const pData = state.wbProfilesData;
  const wrap = mk('div', null, 'st-wb-profile-shell');
  const scrollList = mk('div', null, 'st-wb-section-stack st-wb-profile-scroll');
  scrollList.setAttribute('data-preserve-scroll', 'wb-profile-scroll');
  wrap.append(scrollList);

  if (state._profilesLoadError && !pData) {
    const errCard = mk('div', null, 'st-card st-wb-panel-card');
    const alertBox = mk('div', state._profilesLoadError, 'st-wb-inline-error');
    alertBox.setAttribute('role', 'alert');
    alertBox.tabIndex = -1;
    alertBox.setAttribute('data-testid', 'wb-profile-error-summary');
    const retryBtn = mk('button', t('requirements.read_project_profile'), 'st-btn st-btn-xs');
    retryBtn.type = 'button';
    retryBtn.setAttribute('data-testid', 'wb-profile-reload-btn');
    retryBtn.addEventListener('click', () => opts.onReloadProfiles?.());
    errCard.append(alertBox, retryBtn);
    scrollList.append(errCard);
    return wrap;
  }

  if (!pData) {
    const loading = mk('div', null, 'st-card st-wb-panel-card');
    loading.append(mk('p', t('requirements.in_progress_read_project_profile_pack_current_repo_status'), 'st-muted-xs'));
    scrollList.append(loading);
    return wrap;
  }

  const questions = pData.questions || [];
  const q1 = questions[0] || { prompt: t('requirements.x_1_project'), options: [] };
  const q2 = questions[1] || { prompt: t('requirements.x_2_run_governance_capability'), options: [] };

  if (!state.wbProfileKind || !Array.isArray(state.wbProfileCustomPaths)) {
    const sel = resolveDefaultProfileSelection({
      declaredSpecs: pData.projectCheck?.declaredSpecs || opts?.snap?.profileContext?.declaredSpecs || [],
      declaredCustomPaths: pData.declaredCustomPaths || [],
      isUnconfigured: opts?.snap?.configStatus === 'unconfigured',
    });
    if (!state.wbProfileKind) state.wbProfileKind = sel.kind;
    if (!Array.isArray(state.wbProfileCustomPaths)) state.wbProfileCustomPaths = sel.customPaths;
    if (!Array.isArray(state.wbProfileCustomSpecs)) state.wbProfileCustomSpecs = sel.customSpecs;
  }
  if (!Array.isArray(state.wbProfileExtras)) state.wbProfileExtras = [];

  const qCard = mk('div', null, 'st-card st-wb-panel-card');
  const qHead = mk('div', null, 'st-wb-card-head');
  const cfgBadge = badge(
    pData.projectCheck?.configured
      ? t('requirements.current_config_humanizeprofilespeclist_pdata_projectcheck_declaredspecs', { humanize_profile_spec_list: humanizeProfileSpecList(pData.projectCheck.declaredSpecs) })
      : t('requirements.not_yet_initialize_project_config'),
    pData.projectCheck?.configured ? 'emerald' : 'amber',
  );
  if (pData.projectCheck?.configured) {
    cfgBadge.title = (pData.projectCheck.declaredSpecs || []).join(' + ');
  }
  qHead.append(
    mk('h3', pData.projectCheck?.configured ? t('requirements.project_profile_enable_custom') : t('requirements.select_project_capability'), 'st-wb-h3'),
    cfgBadge,
  );
  qCard.append(qHead, mk('p', t('requirements.items_auto_generate_project_step_check_list'), 'st-muted-xs'));

  const sig = pData.stackSignals || opts?.snap?.profileContext?.stackSignals || null;
  const customCandidates = Array.isArray(pData.customPackCandidates) ? pData.customPackCandidates : [];
  const activeCustomPaths = Array.isArray(state.wbProfileCustomPaths) ? state.wbProfileCustomPaths : [];
  const activeCustomSpecs = Array.isArray(state.wbProfileCustomSpecs) ? state.wbProfileCustomSpecs : [];
  if (sig) {
    const facts = [];
    if (Array.isArray(sig.languages) && sig.languages.length > 0) facts.push(t('requirements.language_sig_languages_join', { join: sig.languages.join(' + ') }));
    if (sig.hasPython) facts.push(t('requirements.python_test_number_sig_pythontestcount_0_items', { sig: Number(sig.pythonTestCount || 0) }));
    if (sig.hasWebUi) facts.push(t('requirements.web_frontend_ui'));
    if (customCandidates.length > 0) facts.push(t('requirements.repo_custom_profile_pack_customcandidates_length_items', { length: customCandidates.length }));
    if (sig.hasJavaOrGlaf4) facts.push(t('requirements.java_engineering'));
    if (facts.length > 0) {
      const factBar = mk('div', t('requirements.auto_repo_facts_join', { join: facts.join(' | ') }), 'st-notice-banner is-info');
      factBar.setAttribute('data-testid', 'wb-profile-detected-facts');
      qCard.append(factBar);
    }
  }

  // 自定义领域画像包（profilePacks.customPaths）挂载区（发现候选包或已挂载时置顶紧随探测条，确保 1440×900 首屏可见）
  const customFold = mk('details', null, 'st-wb-subcard');
  customFold.setAttribute('data-testid', 'wb-custom-profile-packs');
  customFold.open = activeCustomPaths.length > 0 || customCandidates.length > 0;
  customFold.append(mk(
    'summary',
    customCandidates.length > 0
      ? t('requirements.custom_packs_summary_with_candidates', { active: activeCustomPaths.length, candidates: customCandidates.length })
      : t('requirements.custom_packs_summary', { active: activeCustomPaths.length }),
  ));
  customFold.append(mk('div', t('requirements.repo_spec_custom_json_config_file_doc_engineering_apply_auto_write_project_config'), 'st-muted-xs'));
  if (customCandidates.length > 0) {
    const candRow = mk('div', null, 'st-wb-chip-row');
    for (const cand of customCandidates) {
      const isMounted = activeCustomPaths.includes(cand.path);
      const defaultSpec = cand.id ? `${cand.id}:${cand.defaultTier || 'standard'}` : '';
      const lbl = mk('label', null, 'st-wb-check-label');
      const cb = mk('input');
      cb.type = 'checkbox';
      cb.checked = isMounted;
      cb.disabled = !writable || !cand.valid;
      cb.setAttribute('data-testid', `wb-custom-pack-toggle-${cand.id || cand.path}`);
      cb.addEventListener('change', () => {
        const nextPaths = new Set(activeCustomPaths);
        const nextSpecs = new Set(activeCustomSpecs);
        if (cb.checked) {
          nextPaths.add(cand.path);
          if (defaultSpec) nextSpecs.add(defaultSpec);
        } else {
          nextPaths.delete(cand.path);
          for (const tierItem of cand.tiers || []) nextSpecs.delete(tierItem.spec);
          if (defaultSpec) nextSpecs.delete(defaultSpec);
        }
        state.wbProfileCustomPaths = [...nextPaths];
        state.wbProfileCustomSpecs = [...nextSpecs];
        if (state.wbProfileKind === 'custom-only' && state.wbProfileCustomSpecs.length === 0) {
          state.wbProfileKind = 'software-web';
        }
        opts.onComposeProfile?.();
      });
      lbl.append(cb, mk('span', cand.valid ? `${cand.title} (${cand.path})` : t('requirements.cand_path_validate_failed', { path: cand.path })));
      candRow.append(lbl);
    }
    customFold.append(candRow);
  }
  const addCustomRow = mk('div', null, 'st-graph-controls');
  const customPathInp = mk('input', null, 'st-input');
  customPathInp.style.maxWidth = '320px';
  customPathInp.placeholder = t('requirements.input_repo_path_packs_course_dev_json');
  customPathInp.value = state.wbProfileCustomPathInput || '';
  customPathInp.disabled = !writable;
  customPathInp.setAttribute('data-testid', 'wb-custom-pack-path-input');
  customPathInp.addEventListener('input', () => { state.wbProfileCustomPathInput = customPathInp.value; });
  const addCustomBtn = mk('button', t('requirements.validate_preview'), 'st-btn st-btn-xs');
  addCustomBtn.type = 'button';
  addCustomBtn.disabled = !writable;
  addCustomBtn.setAttribute('data-testid', 'wb-custom-pack-add-btn');
  addCustomBtn.addEventListener('click', () => {
    const val = String(state.wbProfileCustomPathInput || '').trim();
    if (!val) return;
    state.wbProfileCustomPaths = [...new Set([...(state.wbProfileCustomPaths || []), val])];
    state.wbProfileCustomPathInput = '';
    opts.onComposeProfile?.();
  });
  addCustomRow.append(customPathInp, addCustomBtn);
  customFold.append(addCustomRow);
  if (customCandidates.length > 0 || activeCustomPaths.length > 0) {
    qCard.append(customFold);
  }

  qCard.append(mk('h4', q1.prompt, 'st-wb-h4'));
  const optGrid = mk('div', null, 'st-wb-qa-grid');
  for (const opt of q1.options || []) {
    const selected = state.wbProfileKind === opt.id;
    const btn = mk('button', null, `st-wb-qa-card${selected ? ' is-selected' : ''}`);
    btn.type = 'button';
    btn.dataset.profileKind = opt.id;
    const specRaw = (opt.specs || []).join(' + ');
    const specHuman = humanizeProfileSpecList(opt.specs);
    btn.append(
      mk('div', opt.title, 'st-wb-qa-title'),
      mk('div', opt.summary, 'st-muted-xs'),
    );
    if (specHuman && specHuman !== opt.title) {
      const specTag = badge(specHuman, selected ? 'indigo' : 'zinc');
      specTag.dataset.spec = specRaw;
      specTag.title = specRaw;
      btn.append(specTag);
    }
    btn.addEventListener('click', () => {
      state.wbProfileKind = opt.id;
      state.wbProfileTypeOverrides = {};
      opts.onComposeProfile?.();
    });
    optGrid.append(btn);
  }
  qCard.append(optGrid);

  qCard.append(mk('h4', q2.prompt, 'st-wb-h4'));
  const extraRow = mk('div', null, 'st-wb-chip-row');
  for (const opt of q2.options || []) {
    const active = opt.id === 'none'
      ? state.wbProfileExtras.length === 0
      : state.wbProfileExtras.includes(opt.id);
    const b = mk('button', opt.title, `st-btn st-btn-xs${active ? ' is-active' : ''}`);
    b.type = 'button';
    b.dataset.profileExtra = opt.id;
    b.addEventListener('click', () => {
      if (opt.id === 'none') {
        state.wbProfileExtras = [];
      } else {
        const next = new Set(state.wbProfileExtras);
        if (next.has(opt.id)) next.delete(opt.id);
        else next.add(opt.id);
        state.wbProfileExtras = [...next];
      }
      opts.onComposeProfile?.();
    });
    extraRow.append(b);
  }
  qCard.append(extraRow);
  if (customCandidates.length === 0 && activeCustomPaths.length === 0) {
    qCard.append(customFold);
  }
  scrollList.append(qCard);

  const comp = state.wbProfileComposed;
  const customPackErrors = Array.isArray(comp?.customPackErrors) ? comp.customPackErrors : [];
  if (comp?.error || customPackErrors.length > 0) {
    const errSummary = mk('div', null, 'st-wb-inline-error');
    errSummary.setAttribute('role', 'alert');
    errSummary.tabIndex = -1;
    errSummary.setAttribute('data-testid', 'wb-profile-error-summary');
    const msgs = customPackErrors.length > 0
      ? customPackErrors.map(e => `[${e.code || 'ERROR'}] ${e.path ? `${e.path}: ` : ''}${e.message}`)
      : [comp.error];
    errSummary.append(mk('span', msgs.join(' | ')));
    if (activeCustomPaths.length > 0) {
      const clearCustomBtn = mk('button', t('requirements.clear_error_custom_path_retry'), 'st-btn st-btn-xs');
      clearCustomBtn.type = 'button';
      clearCustomBtn.setAttribute('data-testid', 'wb-custom-pack-clear-btn');
      clearCustomBtn.addEventListener('click', () => {
        state.wbProfileCustomPaths = [];
        state.wbProfileCustomSpecs = [];
        state.wbProfileCustomPathInput = '';
        if (state.wbProfileKind === 'custom-only') state.wbProfileKind = 'software-web';
        opts.onComposeProfile?.();
      });
      errSummary.append(clearCustomBtn);
    }
    scrollList.append(errSummary);
  }
  if (comp?.composed) {
    const cCard = mk('div', null, 'st-card st-wb-panel-card');
    const cHead = mk('div', null, 'st-wb-card-head');
    const cTitle = mk('h3', t('requirements.project_humanizeprofilespeclist_comp_specs', { humanize_profile_spec_list: humanizeProfileSpecList(comp.specs) }), 'st-wb-h3');
    cTitle.title = (comp.specs || []).join(' + ');
    cHead.append(
      cTitle,
      createStatusBadgeNode(doc, comp.composed.completeness?.complete ? t('requirements.config') : t('requirements.text_ui_4233'), comp.composed.completeness?.complete ? 'emerald' : 'amber', { withDot: true }),
    );
    cCard.append(cHead);

    // 4D 产物分解流水线
    const dimGrid = mk('div', null, 'st-wb-four-dims');
    for (const dim of comp.fourDimensions || []) {
      const dc = mk('div', null, 'st-wb-dim-card');
      dc.append(mk('div', dim.title, 'st-wb-dim-title'), mk('div', dim.subtitle, 'st-muted-xs'));
      const list = mk('ul', null, 'st-wb-mini-list');
      for (const n of dim.nodes || []) {
        const li = mk('li', n.required ? t('requirements.profile_node_required', { name: n.displayName }) : t('requirements.profile_node_optional', { name: n.displayName }));
        li.title = n.type || '';
        list.append(li);
      }
      if ((dim.nodes || []).length === 0) list.append(mk('li', t('requirements.none_node')));
      dc.append(list);
      dimGrid.append(dc);
    }
    cCard.append(dimGrid);

    // 绑定技能边界：去重后默认折起（Tier 3 技能绑定明细，避免 28 枚胶囊墙挤走底部确认栏）
    const bindings = comp.composed.skillBindings || {};
    const bindFold = mk('details', null, 'st-wb-yaml-fold');
    bindFold.setAttribute('data-testid', 'wb-profile-bindings-fold');
    const bindRow = mk('div', null, 'st-wb-chip-row');
    let omittedJavaCount = 0;
    let totalChipCount = 0;
    const seenBindKeys = new Set();
    for (const [surfaceKey, surfaceLabel] of [
      ['generate', t('requirements.text_ui_4236')],
      ['deterministicCheck', t('requirements.validate_ui_4237')],
      ['independentReview', t('requirements.independent_review')],
      ['test', t('requirements.verifies')],
      ['release', t('requirements.publish')],
    ]) {
      const items = bindings[surfaceKey] || [];
      for (const item of items) {
        const isNotApplicable = item.stackApplicable === false;
        const dedupKey = `${surfaceKey}|${item.skillFamily}|${isNotApplicable ? 'na' : (item.purpose || '')}`;
        if (seenBindKeys.has(dedupKey)) continue;
        seenBindKeys.add(dedupKey);
        totalChipCount += 1;
        if (isNotApplicable) omittedJavaCount += 1;
        const tone = isNotApplicable
          ? 'zinc'
          : (item.skillFamily === 'e2e-test' ? 'purple' : (item.skillFamily === 'skill-family-test' ? 'emerald' : 'indigo'));
        const displayFamily = isNotApplicable && /glaf4/i.test(String(item.skillFamily || ''))
          ? t('requirements.external_stack_runner')
          : item.skillFamily;
        const chip = badge(
          isNotApplicable
            ? t('requirements.profile_binding_not_applicable', { surface: surfaceLabel, family: displayFamily })
            : (item.purpose
              ? t('requirements.profile_binding_with_purpose', { surface: surfaceLabel, family: item.skillFamily, purpose: item.purpose })
              : t('requirements.profile_binding_plain', { surface: surfaceLabel, family: item.skillFamily })),
          tone,
        );
        if (item.applicableNote) {
          chip.title = isNotApplicable && /glaf4/i.test(String(item.applicableNote))
            ? t('requirements.hint_current_dir_undetected_java_maven_glaf4_dev_retained_upstream_note_current_repo')
            : item.applicableNote;
        }
        bindRow.append(chip);
      }
    }
    bindFold.append(
      mk('summary', t('requirements.auto_skill_boundary_totalchipcount_items_expand', { total_chip_count: totalChipCount })),
      bindRow,
    );
    if (omittedJavaCount > 0) {
      const stackHint = mk('div', t('requirements.hint_current_dir_undetected_java_maven_glaf4_dev_retained_upstream_note_current_repo'), 'st-muted-xs');
      stackHint.setAttribute('data-testid', 'wb-profile-stack-hint');
      bindFold.append(stackHint);
    }

    const toggleableTypes = Array.isArray(comp.toggleableTypes) ? comp.toggleableTypes : [];
    const existingSpecsKey = Array.isArray(pData.projectCheck?.declaredSpecs)
      ? [...pData.projectCheck.declaredSpecs].sort().join('|')
      : '';
    const compSpecsKey = Array.isArray(comp.specs) ? [...comp.specs].sort().join('|') : '';
    const useExistingEnabledTypes = Boolean(
      pData.projectCheck?.configured
      && existingSpecsKey
      && existingSpecsKey === compSpecsKey
      && Array.isArray(opts?.snap?.profileContext?.enabledTypes),
    );
    const existingEnabledSet = useExistingEnabledTypes
      ? new Set(opts.snap.profileContext.enabledTypes)
      : null;
    const isToggleTypeChecked = item => {
      const overrides = state.wbProfileTypeOverrides && typeof state.wbProfileTypeOverrides === 'object'
        ? state.wbProfileTypeOverrides
        : {};
      if (Object.hasOwn(overrides, item.type)) return Boolean(overrides[item.type]);
      if (existingEnabledSet) return existingEnabledSet.has(item.type);
      return Boolean(item.defaultEnabled);
    };
    if (toggleableTypes.length > 0) {
      state.wbProfileTypeOverrides ??= {};
      const typeCard = mk('div', null, 'st-wb-subcard');
      typeCard.setAttribute('data-testid', 'wb-profile-type-matrix');
      typeCard.append(
        mk('h4', t('requirements.current_repo_enable_artifact_cancel_dir_scan'), 'st-wb-h4'),
      );
      const typeGrid = mk('div', null, 'st-wb-chip-row');
      for (const item of toggleableTypes) {
        const checked = isToggleTypeChecked(item);
        const lbl = mk('label', null, 'st-wb-check-label');
        const cb = mk('input');
        cb.type = 'checkbox';
        cb.checked = checked;
        cb.disabled = !writable;
        cb.dataset.profileType = item.type;
        cb.setAttribute('data-testid', `wb-profile-type-toggle-${item.type}`);
        cb.addEventListener('change', () => {
          state.wbProfileTypeOverrides = { ...(state.wbProfileTypeOverrides || {}), [item.type]: cb.checked };
          opts.onComposeProfile?.();
        });
        const typeTxt = mk('span', item.displayName);
        typeTxt.title = item.type || '';
        lbl.append(cb, typeTxt);
        typeGrid.append(lbl);
      }
      typeCard.append(typeGrid);
      cCard.append(typeCard);
    }

    const routing = comp.composed.surfaceTestRouting || {};
    const routingKeys = Object.keys(routing);
    if (routingKeys.length > 0) {
      const rtList = mk('div', null, 'st-wb-routing-list');
      for (const rk of routingKeys) {
        const names = formatList([...new Set((routing[rk] || []).map(x => x.skillFamily).filter(Boolean))]);
        rtList.append(mk('div', t('requirements.profile_routing_line', { surface: rk, names: names || t('requirements.profile_routing_default_check') }), 'st-muted-xs'));
      }
      bindFold.append(rtList);
    }
    cCard.append(bindFold);

    // YAML 预演默认收折（Tier 3 配置契约，L1 释放首屏空间让确认写入栏直达视口）
    const yamlFold = mk('details', null, 'st-wb-yaml-fold');
    yamlFold.setAttribute('data-testid', 'wb-profile-yaml-fold');
    yamlFold.append(
      mk('summary', t('requirements.write_project_profile_config_preview_expand')),
      mk('pre', comp.projectProfileYamlPreview || '', 'st-wb-pre'),
    );
    cCard.append(yamlFold);

    const applyBar = mk('div', null, 'st-wb-hitl-bar is-profile-sticky');
    const matchedRepo = Array.isArray(state?.repos) ? state.repos.find(r => r && r.id === repoId) : null;
    const mountDirLabel = String(
      pData.repoName || opts?.snap?.repoName || matchedRepo?.displayName || matchedRepo?.name || '',
    ).trim();
    const rawHasGit = pData.projectCheck?.hasGit
      ?? pData.hasGit
      ?? matchedRepo?.hasGit
      ?? opts?.snap?.hasGit
      ?? opts?.snap?.gitStatus?.isGitRepo
      ?? null;
    const profileReadonlyHintText = mountDirLabel
      ? (rawHasGit === false
        ? t('requirements.profile_hitl_readonly_transition_hint_nogit', { dir: mountDirLabel })
        : t('requirements.profile_hitl_readonly_transition_hint_git', { dir: mountDirLabel }))
      : t('requirements.profile_hitl_readonly_transition_hint');
    const readonlyTransitionHint = mk('div', profileReadonlyHintText, 'st-muted-xs');
    readonlyTransitionHint.setAttribute('data-testid', 'wb-profile-readonly-transition-hint');
    const chkWrap = mk('label', null, 'st-wb-check-label');
    const chk = mk('input');
    chk.type = 'checkbox';
    chk.id = 'st-wb-profile-hitl';
    chk.checked = Boolean(state.wbProfileHitl);
    chk.disabled = !writable;
    const hitlTxt = mk('span', t('requirements.confirm_update_project_profile_config_sync_project_graph_rule'));
    hitlTxt.title = t('requirements.write_artifact_profiles_project_yaml_sync_artifact_graph_config_yaml_profilepacks');
    chkWrap.append(chk, hitlTxt);

    const applyBtn = mk('button', state.wbProfileApplying ? t('requirements.apply') : t('requirements.apply_project_profile'), 'st-btn st-btn-emerald');
    applyBtn.type = 'button';
    applyBtn.id = 'st-wb-profile-apply-btn';
    applyBtn.disabled = !writable || !state.wbProfileHitl || Boolean(state.wbProfileApplying);
    chk.addEventListener('change', () => {
      state.wbProfileHitl = chk.checked;
      applyBtn.disabled = !writable || !state.wbProfileHitl || Boolean(state.wbProfileApplying);
    });
    applyBtn.addEventListener('click', async () => {
      state.wbProfileApplying = true;
      onStateChange();
      try {
        const csrf = await apiJson('/api/studio/driver/csrf', { headers: { 'X-Studio-Request': '1' } });
        const enabledTypes = [];
        const disabledTypes = [];
        for (const item of toggleableTypes) {
          const isOn = isToggleTypeChecked(item);
          if (isOn) enabledTypes.push(item.type);
          else disabledTypes.push(item.type);
        }
        const customPathsToApply = Array.isArray(state.wbProfileCustomPaths)
          ? [...new Set(state.wbProfileCustomPaths.map(s => String(s || '').trim()).filter(Boolean))]
          : [];
        const applied = await apiJson('/api/studio/workbench/profiles/apply', {
          method: 'POST',
          body: JSON.stringify({
            repo: repoId,
            specs: comp.specs,
            ...(customPathsToApply.length > 0 || (pData.declaredCustomPaths || []).length > 0
              ? { customPaths: customPathsToApply }
              : {}),
            ...(enabledTypes.length > 0 ? { enabledTypes } : {}),
            ...(disabledTypes.length > 0 ? { disabledTypes } : {}),
            csrfToken: csrf.token,
            hitlConfirmed: true,
          }),
        });
        const appliedHandledRefresh = await opts.onProfileApplied?.();
        onToast?.(t('requirements.apply_project_profile_switch_repo_controlled_write_mode_update_applied_updatedfiles_join', { applied: formatList(applied.updatedFiles || []) }), { tone: 'emerald' });
        if (appliedHandledRefresh !== true) {
          await onRefreshRepo?.();
        }
      } catch (err) {
        onToast?.(resolveServerMessage(err, 'requirements.apply_profile_failed'), { tone: 'warn' });
      } finally {
        state.wbProfileApplying = false;
        onStateChange();
      }
    });
    const hitlLeft = mk('div', null, 'st-focus-stack');
    hitlLeft.append(readonlyTransitionHint, chkWrap);
    applyBar.append(hitlLeft, applyBtn);
    scrollList.append(cCard);
    wrap.append(applyBar);
  }

  return wrap;
}

export function renderRemediationView(doc, state, opts) {
  const { mk, badge } = createDomHelpers(doc);
  const { writable = true, onStateChange, onOpenExecutionDrawer } = opts;

  const rem = state.wbRemediation;
  const wrap = mk('div', null, 'st-wb-section-stack');
  if (!rem) {
    const loading = mk('div', null, 'st-card st-wb-panel-card');
    loading.append(mk('p', t('requirements.in_progress_current_repo_run_rollout_matrix_graph_validate_version_lock_audit'), 'st-muted-xs'));
    wrap.append(loading);
    return wrap;
  }

  const sum = rem.summary || {};
  const kpiStrip = mk('div', null, 'st-lc-kpi-strip');
  const addKpi = (lbl, val, sub, tone) => {
    const c = mk('div', null, 'st-card st-lc-kpi-card');
    c.append(mk('div', lbl, 'st-muted-xs'), mk('div', val, 'st-lc-kpi-val st-tabular'), badge(sub, tone));
    kpiStrip.append(c);
  };
  addKpi(t('requirements.project_profile'), rem.archetypeLabel || rem.archetype || t('requirements.skill_family_engineering'), rem.repoName || '', 'indigo');
  addKpi(t('requirements.ready_column'), `${sum.verifiedColumns ?? 0}/${sum.applicableColumns ?? 7}`, t('requirements.x_7_column_auto_verify'), (sum.verifiedColumns ?? 0) >= 5 ? 'emerald' : 'amber');
  addKpi(t('requirements.remediation_column'), t('requirements.count_steps', { count: sum.totalSteps ?? 0 }), t('requirements.pending_sum_pendingsteps_0_sum_partialsteps_0', { pending_steps: sum.pendingSteps ?? 0, partial_steps: sum.partialSteps ?? 0 }), (sum.totalSteps ?? 0) === 0 ? 'emerald' : 'indigo');
  addKpi(t('requirements.validate_lock_blocking'), `${sum.blockingValidateErrors ?? 0} / ${sum.blockingLockIssues ?? 0}`, t('requirements.validate_version_lock_diagnostic'), ((sum.blockingValidateErrors ?? 0) + (sum.blockingLockIssues ?? 0)) > 0 ? 'rose' : 'emerald');
  wrap.append(kpiStrip);

  const steps = rem.steps || [];
  if (steps.length === 0) {
    const doneCard = mk('div', null, 'st-card st-wb-panel-card');
    doneCard.append(
      mk('h3', t('requirements.current_repo_all_remediation_items_passed'), 'st-wb-h3'),
      mk('p', t('requirements.x_7_column_spec_check_graph_validate_version_lock_places_health_status_slice_board'), 'st-muted-xs'),
    );
    wrap.append(doneCard);
    return wrap;
  }

  const list = mk('div', null, 'st-wb-rem-list');
  for (const step of steps) {
    const card = mk('div', null, 'st-card st-wb-rem-card');
    card.dataset.remediationId = step.id;
    const head = mk('div', null, 'st-wb-card-head');
    const left = mk('div', null, 'st-graph-controls');
    left.append(
      badge(t('requirements.step_stepnumber_steps', { step_number: step.stepNumber }), 'indigo'),
      badge(step.priority || 'P1', step.priority === 'P0' ? 'rose' : 'zinc'),
      mk('h4', step.title, 'st-wb-h4'),
    );
    head.append(
      left,
      badge(t('requirements.step_lightsupcolumn_stripuiemoji_step_lightsuplabel', { lights_up_column: step.lightsUpColumn, strip_ui_emoji: stripUiEmoji(step.lightsUpLabel) }), step.status === 'partial' ? 'amber' : 'indigo'),
    );
    card.append(head);

    const infoGrid = mk('div', null, 'st-wb-rem-grid');
    const b1 = mk('div', null, 'st-wb-subcard');
    b1.append(mk('strong', t('requirements.text_ui_4265')), mk('p', step.why, 'st-muted-xs'));
    const b2 = mk('div', null, 'st-wb-subcard');
    b2.append(mk('strong', t('requirements.agent_ui_4266')), mk('p', step.howAiHelps, 'st-muted-xs'));
    infoGrid.append(b1, b2);
    card.append(infoGrid);

    const foot = mk('div', null, 'st-wb-action-bar');
    if (step.actionId && typeof onOpenExecutionDrawer === 'function') {
      const execBtn = mk('button', t('requirements.exec_drawer_run'), 'st-btn st-btn-emerald st-btn-xs');
      execBtn.type = 'button';
      execBtn.dataset.remediationAction = step.actionId;
      execBtn.addEventListener('click', () => onOpenExecutionDrawer({
        actionId: step.actionId,
        idePrompt: step.idePrompt,
      }));
      foot.append(execBtn);
    }
    if (step.entryJump) {
      const jumpBtn = mk('button', step.entryJump === 'profiles' ? t('requirements.go_entry_profile') : t('requirements.go_entry_draft_reverse'), 'st-btn st-btn-xs');
      jumpBtn.type = 'button';
      jumpBtn.addEventListener('click', () => {
        state.wbEntry = step.entryJump;
        onStateChange();
      });
      foot.append(jumpBtn);
    }
    if (writable) {
      const dispatchBtn = mk('button', t('requirements.collab_session_places'), 'st-btn st-btn-xs');
      dispatchBtn.type = 'button';
      dispatchBtn.setAttribute('data-dispatch', 'exec');
      dispatchBtn.addEventListener('click', () => {
        const targetWin = doc?.defaultView || (typeof window !== 'undefined' ? window : globalThis);
        if (typeof targetWin?.dispatchEvent === 'function') {
          const EvCtor = targetWin.CustomEvent || globalThis.CustomEvent;
          if (typeof EvCtor === 'function') {
            targetWin.dispatchEvent(new EvCtor('studio:open-anchor-session', {
              detail: {
                dispatchTier: 'exec',
                prompt: step.idePrompt || t('requirements.remediation_prompt_fallback', { title: step.title || t('requirements.remediation_prompt_default_title') }),
                title: t('requirements.remediation_title', { title: step.title || t('requirements.remediation_title_default') }),
              },
            }));
          }
        }
      });
      foot.append(dispatchBtn);
    } else {
      foot.append(mk('span', t('requirements.readonly_mode_diagnostic_details_cancel_readonly_agent_places'), 'st-muted-xs'));
    }
    card.append(foot);

    list.append(card);
  }
  wrap.append(list);
  return wrap;
}
