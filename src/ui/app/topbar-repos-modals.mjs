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
// 仓库接入弹窗、元信息来源编辑弹窗与仓库切换浮层

import { resolveServerMessage, t } from '../../i18n.mjs';
import {
  GLOSSARY,
  renderEntityBrief,
} from '../tooltips.mjs';
import {
  createStatusBadgeNode,
  stripUiEmoji,
} from '../tri-shell-state.mjs';
import {
  appActions,
  countRepoProgress,
  el,
  state,
} from './state-and-dom.mjs';
import {
  apiJsonWithSilentCsrf,
  closeRepoPopover,
  showStudioToast,
} from './api-and-feedback.mjs';
import {
  createGuardSwitchComponent,
  maybeEnableGuardAfterRepoCreate,
} from '../clean-shell/guard-ui.mjs';
import {
  applyEcosystemUpdate,
  selectRepo,
} from './topbar-repos-selection.mjs';

export function openAddRepoModal(opts = {}) {
  const allowUnconfigured = Boolean(opts && typeof opts === 'object' && !('target' in opts) && opts.allowUnconfigured);
  const nav = state.navState;
  if (
    !state.writable
    || nav?.consumerLockMode === 'locked_consumer'
    || nav?.entryRole === 'colleague'
    || nav?.previewRole === 'colleague'
  ) {
    showStudioToast(t('shell.current_change_count_readonly_restricted_none_add_local_project'), { tone: 'warn' });
    return;
  }
  closeRepoPopover();
  document.getElementById('st-repo-modal')?.remove();
  const backdrop = el('div', null, 'st-modal-backdrop');
  backdrop.id = 'st-repo-modal';
  const modal = el('div', null, 'st-card st-modal');
  const head = el('div', null, 'st-repo-opt-head');
  head.append(el('h3', allowUnconfigured ? t('shell.open_mount_local_project_dir') : t('shell.add_managed_local_project'), ''), (() => {
    const x = el('button', t('shell.close'), 'st-btn');
    x.type = 'button';
    x.addEventListener('click', () => backdrop.remove());
    return x;
  })());
  head.firstChild.style.margin = '0';

  const descText = allowUnconfigured
    ? t('shell.select_count_local_project_business_data_folder_path_governance_project_repo_folder')
    : t('shell.input_artifact_graph_config_yaml_local_repo_dir_path_current_start');
  const desc = el('p', descText, 'st-muted-xs');
  const mkField = (lbl, ph, val = '', req = false) => {
    const box = el('label', null, 'st-field');
    box.append(el('span', lbl, 'st-field-label'));
    const inp = el('input', null, 'st-input');
    inp.value = val;
    inp.placeholder = ph;
    inp.required = req;
    box.append(inp);
    return { box, inp };
  };
  const fPath = mkField(
    allowUnconfigured ? t('shell.local_project_business_dir_path') : t('shell.local_repo_path'),
    allowUnconfigured ? t('shell.folder_path_select_folder') : t('shell.repo_path_select_folder'),
    '',
    true,
  );
  fPath.inp.setAttribute('data-testid', 'repo-modal-path-input');
  fPath.inp.spellcheck = false;
  fPath.inp.setAttribute('spellcheck', 'false');
  fPath.inp.setAttribute('autocapitalize', 'off');
  fPath.inp.setAttribute('autocorrect', 'off');
  const fTitle = mkField(
    t('shell.custom_name'),
    allowUnconfigured ? t('shell.leave_blank_auto_project_config_dir_name') : t('shell.leave_blank_auto_package_json_studio_workspace_json_name'),
    '',
  );
  fTitle.inp.setAttribute('data-testid', 'repo-modal-title-input');
  const fGroup = mkField(t('shell.label'), t('shell.skill_leave_blank_auto_dir'), '');
  const fDesc = mkField(
    t('shell.custom_project_description'),
    allowUnconfigured ? t('shell.leave_blank_auto_read_project_description_dir') : t('shell.leave_blank_auto_read_package_json_description_readme_md'),
    '',
  );
  const errEl = el('div', '', 'st-guard-error');
  errEl.hidden = true;

  let guardEnabledOnSubmit = true;
  const guardBox = el('div', null, 'st-guard-modal-row');
  const guardSwitchEl = createGuardSwitchComponent({
    doc: document,
    repoId: '',
    writable: state.writable,
    health: { guardEnabled: true, status: 'pass' },
    deferAction: true,
    onChange: ({ enabled }) => { guardEnabledOnSubmit = Boolean(enabled); },
  });
  if (guardSwitchEl) guardBox.append(guardSwitchEl);
  guardBox.append(el('div', t('common.v018_guard_switch_disabled_notice'), 'st-muted-xs'));
  const readonlyTransitionHint = el('div', t('shell.import_dir_readonly_transition_hint'), 'st-muted-xs');
  readonlyTransitionHint.setAttribute('data-testid', 'repo-modal-readonly-transition-hint');
  fPath.inp.addEventListener('input', () => {
    const pickedDir = String(fPath.inp.value || '').trim().replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() || '';
    readonlyTransitionHint.textContent = pickedDir
      ? t('shell.import_dir_readonly_transition_hint_with_dir', { dir: pickedDir })
      : t('shell.import_dir_readonly_transition_hint');
  });
  guardBox.append(readonlyTransitionHint);

  const browseBtn = el('button', t('shell.select_folder'), 'st-btn st-btn-xs');
  browseBtn.type = 'button';
  browseBtn.setAttribute('data-testid', 'repo-modal-browse-btn');
  browseBtn.setAttribute('title', t('shell.page_folder_select'));
  browseBtn.style.flex = '0 0 auto';
  browseBtn.style.whiteSpace = 'nowrap';
  browseBtn.style.height = '32px';
  browseBtn.addEventListener('click', ev => {
    ev.preventDefault();
    ev.stopPropagation();
    errEl.hidden = true;
    openLocalDirectoryBrowseModal({
      initialPath: fPath.inp.value.trim(),
      onPick: picked => {
        fPath.inp.value = picked;
        fPath.inp.dispatchEvent(new Event('input', { bubbles: true }));
        fPath.inp.focus();
      },
    });
  });
  fPath.inp.remove();
  fPath.inp.style.flex = '1 1 0%';
  fPath.inp.style.minWidth = '0';
  fPath.inp.style.width = 'auto';
  const pathRow = el('div', null, 'st-graph-controls st-repo-path-row');
  pathRow.style.flexWrap = 'nowrap';
  pathRow.style.alignItems = 'center';
  pathRow.append(fPath.inp, browseBtn);
  fPath.box.append(pathRow);

  const actions = el('div', null, 'st-graph-controls');
  actions.style.justifyContent = 'flex-end';
  const cancelBtn = el('button', t('shell.cancel'), 'st-btn');
  cancelBtn.type = 'button';
  cancelBtn.addEventListener('click', () => backdrop.remove());
  const submitLabel = allowUnconfigured ? t('shell.open_mount_workbench') : t('shell.confirm_add_mount_workbench');
  const submitBtn = el('button', submitLabel, 'st-btn st-btn-primary');
  submitBtn.type = 'button';
  submitBtn.setAttribute('data-testid', 'repo-modal-submit-btn');
  submitBtn.addEventListener('click', async () => {
    errEl.hidden = true;
    if (!fPath.inp.value.trim()) {
      errEl.textContent = t('shell.mount_local_dir_path');
      errEl.hidden = false;
      fPath.inp.focus();
      return;
    }
    submitBtn.disabled = true;
    submitBtn.textContent = t('shell.mounting');
    try {
      const res = await apiJsonWithSilentCsrf('/api/studio/repos/register', {
        repoPath: fPath.inp.value.trim(),
        title: fTitle.inp.value.trim(),
        groupLabel: fGroup.inp.value.trim(),
        description: fDesc.inp.value.trim(),
        ...(allowUnconfigured ? { allowUnconfigured: true } : {}),
      });
      const addedRepo = Array.isArray(res?.ecosystem?.repos) ? res.ecosystem.repos.find(r => r?.id === res.addedRepoId) : null;
      const isUnconfiguredRepo = Boolean(allowUnconfigured || addedRepo?.configStatus === 'unconfigured' || addedRepo?.hasConfig === false);
      if (guardEnabledOnSubmit && res?.addedRepoId && !isUnconfiguredRepo) {
        const guardRes = await maybeEnableGuardAfterRepoCreate({
          repoId: res.addedRepoId,
          enabled: true,
          apiPost: apiJsonWithSilentCsrf,
        });
        if (guardRes && guardRes.ok === false && guardRes.error) {
          showStudioToast(t('common.v018_guard_switch_enable_failed', { message: guardRes.error }), { tone: 'warn' });
        }
      }
      backdrop.remove();
      await applyEcosystemUpdate(res.ecosystem, res.addedRepoId);
      if (appActions.isCleanShellActive() && res.addedRepoId) {
        await appActions.selectCleanRepo(res.addedRepoId, { preferredTab: 'dialogue' });
      } else if (allowUnconfigured && res.addedRepoId) {
        await appActions.openRealProjectInStudio(res.addedRepoId);
      }
      showStudioToast(t('shell.non_intrusive_mount_local_dir_original_folder_keep_readonly_no_change_status_separate_save_workbench_copy'), { tone: 'emerald' });
    } catch (err) {
      errEl.textContent = resolveServerMessage(err, 'shell.error_register_repo_failed');
      errEl.hidden = false;
      submitBtn.disabled = false;
      submitBtn.textContent = submitLabel;
    }
  });
  actions.append(cancelBtn, submitBtn);
  const optionalDetails = el('details', null, 'st-page-diagnostics-fold');
  optionalDetails.setAttribute('data-testid', 'repo-modal-optional-details');
  optionalDetails.append(
    el('summary', t('shell.more_display_settings_leave_blank_auto_detect')),
    fTitle.box,
    fGroup.box,
    fDesc.box,
  );
  modal.append(head, desc, fPath.box, guardBox, optionalDetails, errEl, actions);
  backdrop.append(modal);
  backdrop.addEventListener('click', ev => { if (ev.target === backdrop) backdrop.remove(); });
  document.body.append(backdrop);
  fPath.inp.focus();
}

export function openRepoMetaModal(repo) {
  if (!repo) return;
  closeRepoPopover();
  document.getElementById('st-repo-modal')?.remove();
  const backdrop = el('div', null, 'st-modal-backdrop');
  backdrop.id = 'st-repo-modal';
  const modal = el('div', null, 'st-card st-modal');
  const head = el('div', null, 'st-repo-opt-head');
  const leftHead = el('div', null, 'st-graph-controls');
  const metaH3 = el('h3', t('shell.project_description_source_repo_displayname_repo_name', { display_name: repo.displayName || repo.name }), '');
  metaH3.title = GLOSSARY['repo:provenance']?.short || '';
  leftHead.append(metaH3);
  leftHead.firstChild.style.margin = '0';
  const closeX = el('button', t('shell.close'), 'st-btn');
  closeX.type = 'button';
  closeX.addEventListener('click', () => backdrop.remove());
  head.append(leftHead, closeX);

  const srcBox = el('div', null, 'st-provenance-list');
  const sources = repo.metaSources || [];
  if (sources.length) {
    for (const s of sources) {
      const row = el('div', null, 'st-provenance-card');
      row.append(
        el('span', `${s.field}：${s.sourceFile}`, 'st-tabular'),
        el('span', s.active ? t('shell.current') : t('shell.source'), `st-badge ${s.active ? 'st-badge-emerald' : 'st-badge-zinc'}`),
      );
      srcBox.append(row);
    }
  } else {
    srcBox.append(el('p', t('shell.current_repo_dir_default_name_description'), 'st-muted-xs'));
  }

  if (repo.foundationAlignment) {
    const fa = repo.foundationAlignment;
    const faRow = el('div', null, 'st-provenance-card');
    const detailTxt = (fa.laggingPackages || []).length > 0
      ? fa.laggingPackages.map(p => `${p.name} ${p.current} → ${p.target}`).join('；')
      : fa.headline;
    const leftMeta = el('div');
    const tierDisplay = repo.repoRole === 'portfolio' ? t('shell.portfolio_repo') : (fa.repoTierLabel || t('shell.business_repo'));
    leftMeta.append(
      el('div', `${tierDisplay} | ${detailTxt}`, 'st-tabular'),
      el('div', t('shell.tier_source_line', { source: fa.repoTierSource || t('shell.default_tier_source') }), 'st-muted-xs'),
    );
    faRow.append(leftMeta, createStatusBadgeNode(document, fa.badgeLabel || t('shell.alignment_status'), fa.badgeTone || 'zinc'));
    srcBox.append(faRow);
  }

  const mkField = (lbl, val, ph) => {
    const box = el('label', null, 'st-field');
    box.append(el('span', lbl, 'st-field-label'));
    const inp = el('input', null, 'st-input');
    inp.value = val || '';
    inp.placeholder = ph;
    inp.disabled = !state.writable;
    box.append(inp);
    return { box, inp };
  };
  const fTitle = mkField(t('shell.name_custom'), repo.hasCustomMeta ? repo.displayName : '', t('shell.default_repo_originalname_repo_name', { original_name: repo.originalName || repo.name }));
  const fGroup = mkField(t('shell.label_topbar_repos_modals'), repo.hasCustomMeta ? repo.groupLabel : '', t('shell.default_repo_originalgrouplabel_repo_grouplabel', { original_group_label: repo.originalGroupLabel || repo.groupLabel }));
  const fDesc = mkField(t('shell.project_topbar_repos_modals'), repo.description || '', repo.originalDescription || t('shell.project_description'));
  const errEl = el('div', '', 'st-guard-error');
  errEl.hidden = true;

  const actions = el('div', null, 'st-repo-opt-head');
  const leftOps = el('div', null, 'st-graph-controls');
  const isUninitRepo = repo.configStatus === 'unconfigured' || repo.repoRole === 'uninitialized';
  const canRemoveRepo = !appActions.isCleanReadOnlyConsumer?.() && (state.repos.length > 1 || repo.isExtraRepo || isUninitRepo);
  if (canRemoveRepo) {
    let confirmPending = false;
    let confirmTimer = null;
    const rmBtn = el('button', t('shell.column_remove_project'), 'st-btn');
    rmBtn.type = 'button';
    rmBtn.setAttribute('data-testid', 'repo-meta-remove-btn');
    rmBtn.disabled = !state.writable;
    rmBtn.title = state.writable
      ? t('shell.workbench_project_column_remove_register_do_not_delete_disk_original_project_file')
      : t('shell.current_change_count_readonly_remove_local_project');
    rmBtn.addEventListener('click', async () => {
      if (!state.writable) return;
      if (!confirmPending) {
        confirmPending = true;
        rmBtn.textContent = t('shell.confirm_remove_original_file');
        rmBtn.classList.add('st-btn-amber');
        confirmTimer = setTimeout(() => {
          confirmPending = false;
          rmBtn.textContent = t('shell.column_remove_project');
          rmBtn.classList.remove('st-btn-amber');
        }, 4000);
        return;
      }
      if (confirmTimer) { clearTimeout(confirmTimer); confirmTimer = null; }
      try {
        const res = await apiJsonWithSilentCsrf('/api/studio/repos/unregister', { repoId: repo.id });
        backdrop.remove();
        await applyEcosystemUpdate(res.ecosystem);
        showStudioToast(t('shell.current_workbench_view_remove_repo_displayname_repo_name_delete_disk', { display_name: repo.displayName || repo.name }), { tone: 'emerald' });
      } catch (err) {
        errEl.textContent = resolveServerMessage(err, 'shell.error_unregister_repo_failed');
        errEl.hidden = false;
      }
    });
    leftOps.append(rmBtn);
  }
  const rightOps = el('div', null, 'st-graph-controls');
  if (repo.hasCustomMeta) {
    const resetBtn = el('button', t('shell.restore_default_source'), 'st-btn');
    resetBtn.type = 'button';
    resetBtn.disabled = !state.writable;
    resetBtn.addEventListener('click', async () => {
      const res = await apiJsonWithSilentCsrf('/api/studio/repos/meta', { repoId: repo.id, reset: true });
      backdrop.remove();
      await applyEcosystemUpdate(res.ecosystem, repo.id);
      showStudioToast(t('shell.restored_read_repo_original_name_description'), { tone: 'emerald' });
    });
    rightOps.append(resetBtn);
  }
  const saveBtn = el('button', t('shell.save_custom_description'), 'st-btn st-btn-primary');
  saveBtn.type = 'button';
  saveBtn.disabled = !state.writable;
  saveBtn.addEventListener('click', async () => {
    errEl.hidden = true;
    try {
      const res = await apiJsonWithSilentCsrf('/api/studio/repos/meta', {
        repoId: repo.id,
        title: fTitle.inp.value.trim(),
        groupLabel: fGroup.inp.value.trim(),
        description: fDesc.inp.value.trim(),
      });
      backdrop.remove();
      await applyEcosystemUpdate(res.ecosystem, repo.id);
      showStudioToast(t('shell.saved_project_custom_description_separate_save_workbench_copy_do_not_modify_reviewed_repo'), { tone: 'emerald' });
    } catch (err) {
      errEl.textContent = resolveServerMessage(err, 'shell.error_save_repo_meta_failed');
      errEl.hidden = false;
    }
  });
  rightOps.append(saveBtn);
  actions.append(leftOps, rightOps);
  modal.append(head, el('div', t('shell.source_server_generate_do_not_modify_reviewed_repo_source'), 'st-muted-xs'), srcBox, fTitle.box, fGroup.box, fDesc.box, errEl, actions);
  backdrop.append(modal);
  backdrop.addEventListener('click', ev => { if (ev.target === backdrop) backdrop.remove(); });
  document.body.append(backdrop);
}

export function renderRepoPopover() {
  const roConsumer = Boolean(appActions.isCleanReadOnlyConsumer?.());
  if (roConsumer) {
    for (const authorEntryId of ['st-wizard-repo-btn', 'st-add-repo-btn']) {
      const entryNode = document.getElementById(authorEntryId);
      if (!entryNode) continue;
      if (typeof entryNode.remove === 'function') entryNode.remove();
      else entryNode.parentNode?.removeChild?.(entryNode);
    }
  }
  const wizRepoBtn = document.getElementById('st-wizard-repo-btn');
  if (wizRepoBtn && !roConsumer) {
    wizRepoBtn.disabled = !state.writable;
    wizRepoBtn.title = state.writable ? t('shell.template_wizard_create_project') : t('shell.current_change_count_readonly_forbid_create_project');
  }
  const addRepoBtn = document.getElementById('st-add-repo-btn');
  if (addRepoBtn && !roConsumer) {
    addRepoBtn.disabled = !state.writable;
    addRepoBtn.title = state.writable ? t('shell.open_import_local_project_dir') : t('shell.current_change_count_readonly_forbid_import_local_project');
  }
  const popTop = document.querySelector('#st-repo-popover .st-repo-pop-top');
  if (popTop && !document.getElementById('st-repo-popover-close-btn')) {
    const closePopBtn = el('button', t('shell.close'), 'st-btn st-btn-xs');
    closePopBtn.type = 'button';
    closePopBtn.id = 'st-repo-popover-close-btn';
    closePopBtn.title = t('shell.close_project_switch_modal_esc');
    closePopBtn.setAttribute('aria-label', t('shell.close_project_switch_modal'));
    closePopBtn.addEventListener('click', ev => {
      ev.stopPropagation();
      closeRepoPopover();
    });
    popTop.append(closePopBtn);
  }
  const host = document.getElementById('st-repo-groups');
  const q = (document.getElementById('st-repo-search').value || '').trim().toLowerCase();
  host.replaceChildren();
  const filtered = state.repos.filter(r => !q || `${r.name} ${r.displayName || ''} ${r.groupLabel} ${r.repoRoleLabel || ''} ${r.description}`.toLowerCase().includes(q));
  const byGroup = new Map();
  for (const r of filtered) {
    if (!byGroup.has(r.groupLabel)) byGroup.set(r.groupLabel, []);
    byGroup.get(r.groupLabel).push(r);
  }
  if (!filtered.length) {
    host.append(el('p', t('shell.current_search_item_count_none_project_add_local_project_mount_repo'), 'st-muted-xs'));
    return;
  }
  for (const [gLabel, list] of byGroup.entries()) {
    host.append(el('div', `${gLabel} (${list.length})`, 'st-repo-group-title'));
    for (const r of list) {
      const p = countRepoProgress(r);
      const row = el('div', null, `st-repo-item-row${r.id === state.repoId ? ' is-selected' : ''}`);
      row.dataset.repoId = r.id;
      const btn = el('button', null, 'st-repo-item-btn');
      btn.type = 'button';
      btn.dataset.repoId = r.id;
      const head = el('div', null, 'st-repo-opt-head');
      const roleTone = r.repoRole === 'portfolio' ? 'st-badge-amber' : (r.repoRole === 'subproject' ? 'st-badge-emerald' : 'st-badge-zinc');
      const repoHumanTitle = r.displayName || r.title || r.name;
      const briefNode = renderEntityBrief(document, {
        title: repoHumanTitle,
        summary: r.description,
        code: r.name !== repoHumanTitle ? r.name : '',
        typeLabel: r.isExtraRepo ? t('shell.manual_mount') : '',
      }, { compact: true, showPath: false, maxSummaryChars: 86 });
      const briefSummaryNode = briefNode?.querySelector?.('.st-entity-summary')
        || (briefNode?.children || []).find?.(child => String(child?.className || '').split(/\s+/).includes('st-entity-summary'));
      if (briefSummaryNode) {
        const fullDesc = String(r.description || r.summary || repoHumanTitle || '').trim();
        if (fullDesc) briefSummaryNode.title = fullDesc;
      }
      const badges = el('div', null, 'st-graph-controls');
      badges.append(el('span', r.repoRoleLabel || t('shell.standalone_repo'), `st-badge ${roleTone}`), el('span', t('shell.reviewed_p_decided_p_total', { decided: p.decided, total: p.total }), 'st-badge st-badge-indigo'));
      if (r.foundationAlignment && ['support_lagging', 'business_optional_upgrade'].includes(r.foundationAlignment.status)) {
        badges.append(createStatusBadgeNode(document, r.foundationAlignment.badgeLabel, r.foundationAlignment.badgeTone || 'zinc'));
      }
      head.append(briefNode, badges);

      const foot = el('div', null, 'st-repo-opt-head');
      const metrics = el('div', null, 'st-repo-opt-metrics');
      const cachedCounts = state.repoCountsCache?.get(r.id);
      const graphNodes = cachedCounts?.nodeCount ?? r.nodeCount ?? 0;
      metrics.append(
        el('span', t('shell.node_graphnodes', { graph_nodes: graphNodes })),
        el('span', `| ${stripUiEmoji(r.versionLockLabel)}`),
        el('span', `| ${stripUiEmoji(r.runtimeLabel)}`),
      );
      const ops = el('div', null, 'st-repo-actions');
      if (!roConsumer) {
        const editBtn = el('button', t('shell.description_source'), 'st-btn st-btn-xs');
        editBtn.type = 'button';
        editBtn.addEventListener('click', ev => { ev.stopPropagation(); openRepoMetaModal(r); });
        ops.append(editBtn);
      }
      btn.append(head);
      btn.addEventListener('click', async () => {
        closeRepoPopover();
        if (appActions.isCleanShellActive()) {
          await appActions.selectCleanRepo(r.id);
        } else if (state.navState?.activeScenario === 'real_project') {
          await appActions.openRealProjectInStudio(r.id);
        } else {
          await selectRepo(r.id);
          void appActions.fetchRealOrchestration(r.id, { force: true }).catch(() => null);
        }
      });
      foot.append(metrics, ops);
      row.append(btn, foot);
      host.append(row);
    }
  }
}

export function openLocalDirectoryBrowseModal({
  initialPath = '',
  onPick = null,
  doc: docOverride = null,
  requestBrowse = null,
  pickButtonClass = 'st-btn st-btn-primary',
  title = t('shell.select_mount_folder'),
  overlayId = 'st-local-dir-browser',
  onBrowseError = null,
} = {}) {
  const docRef = docOverride && typeof docOverride.createElement === 'function'
    ? docOverride
    : (typeof document !== 'undefined' ? document : null);
  if (!docRef) return null;
  const makeEl = (tag, text, cls) => {
    const n = docRef.createElement(tag);
    if (text !== undefined && text !== null) n.textContent = String(text);
    if (cls) n.className = cls;
    return n;
  };
  const closeOverlay = () => {
    if (typeof overlay.remove === 'function') overlay.remove();
    else if (overlay.parentNode && typeof overlay.parentNode.removeChild === 'function') overlay.parentNode.removeChild(overlay);
    else overlay.hidden = true;
  };
  docRef.getElementById?.(overlayId)?.remove?.();
  const overlay = makeEl('div', null, 'st-modal-backdrop');
  overlay.id = overlayId;
  const dialog = makeEl('div', null, 'st-card st-modal');
  dialog.setAttribute('data-testid', 'local-dir-browser');
  dialog.style.width = 'min(680px, 94vw)';
  dialog.style.maxWidth = '680px';
  const head = makeEl('div', null, 'st-repo-opt-head');
  const titleEl = makeEl('h3', title, '');
  titleEl.style.margin = '0';
  const closeBtn = makeEl('button', t('shell.close'), 'st-btn');
  closeBtn.type = 'button';
  closeBtn.addEventListener('click', () => closeOverlay());
  head.append(titleEl, closeBtn);

  const pathRow = makeEl('div', null, 'st-graph-controls');
  const upBtn = makeEl('button', t('shell.text_topbar_repos_modals'), 'st-btn st-btn-xs');
  upBtn.type = 'button';
  upBtn.setAttribute('data-testid', 'local-dir-browser-up');
  upBtn.disabled = true;
  const cur = makeEl('input', null, 'st-input');
  cur.type = 'text';
  cur.value = initialPath || '';
  cur.setAttribute('data-testid', 'local-dir-browser-current');
  cur.setAttribute('aria-label', t('shell.current_folder_path'));
  cur.placeholder = t('shell.input_folder_path');
  cur.style.flex = '1 1 auto';
  cur.style.minWidth = '0';
  const goBtn = makeEl('button', t('shell.text_topbar_repos_modals_2'), 'st-btn st-btn-xs');
  goBtn.type = 'button';
  goBtn.setAttribute('data-testid', 'local-dir-browser-go');
  pathRow.append(upBtn, cur, goBtn);

  const quickRow = makeEl('div', null, 'st-graph-controls');
  const homeBtn = makeEl('button', t('shell.dir'), 'st-btn st-btn-xs');
  homeBtn.type = 'button';
  homeBtn.setAttribute('data-testid', 'local-dir-browser-home');
  const projectBtn = makeEl('button', t('shell.current_project_topbar_repos_modals'), 'st-btn st-btn-xs');
  projectBtn.type = 'button';
  projectBtn.setAttribute('data-testid', 'local-dir-browser-project');
  quickRow.append(homeBtn, projectBtn);

  const list = makeEl('div', null, '');
  list.setAttribute('data-testid', 'local-dir-browser-list');
  list.style.maxHeight = '300px';
  list.style.overflowY = 'auto';
  list.style.border = '1px solid var(--st-border)';
  list.style.borderRadius = 'var(--r-md)';
  list.style.padding = '4px';
  list.style.margin = '8px 0';

  const foot = makeEl('div', null, 'st-graph-controls');
  foot.style.justifyContent = 'flex-end';
  const cancelBtn = makeEl('button', t('shell.cancel'), 'st-btn');
  cancelBtn.type = 'button';
  cancelBtn.setAttribute('data-testid', 'local-dir-browser-cancel');
  cancelBtn.addEventListener('click', () => closeOverlay());
  const pickBtn = makeEl('button', t('shell.select_current_folder'), pickButtonClass);
  pickBtn.type = 'button';
  pickBtn.setAttribute('data-testid', 'local-dir-browser-select');
  pickBtn.disabled = true;
  foot.append(cancelBtn, pickBtn);

  let currentPath = '';
  let lastListing = null;
  let homePath = '';
  let projectRoot = '';

  const load = async targetPath => {
    list.replaceChildren(makeEl('div', t('shell.in_progress_read_folder'), 'st-muted-xs'));
    pickBtn.disabled = true;
    pickBtn.textContent = t('shell.select_current_folder');
    try {
      const res = typeof requestBrowse === 'function'
        ? await requestBrowse(targetPath)
        : await apiJsonWithSilentCsrf('/api/studio/repos/browse-directory', targetPath ? { path: targetPath } : {});
      if (!res || res.ok === false) throw new Error(res?.error || 'BROWSE_FAILED');
      currentPath = res.path || '';
      lastListing = res;
      homePath = res.homePath || '';
      projectRoot = res.projectRoot || '';
      cur.value = currentPath;
      upBtn.disabled = !res.parent;
      upBtn.onclick = () => { if (res.parent) void load(res.parent); };
      list.replaceChildren();
      if (!Array.isArray(res.entries) || res.entries.length === 0) {
        list.append(makeEl('div', t('shell.count_folder_no_subfolder_can_select_current_folder'), 'st-muted-xs'));
      } else {
        for (const entry of res.entries) {
          const isDir = entry.kind === 'dir';
          const entryLabel = isDir
            ? t('shell.local_dir_item_dir', { name: entry.name })
            : t('shell.local_dir_item_file', { name: entry.name });
          const item = makeEl(isDir ? 'button' : 'div', entryLabel, isDir ? 'st-btn st-btn-xs' : 'st-muted-xs');
          item.style.display = 'block';
          item.style.width = '100%';
          item.style.textAlign = 'left';
          item.style.margin = '2px 0';
          if (isDir) {
            item.type = 'button';
            item.setAttribute('data-testid', 'local-dir-browser-entry');
            item.title = t('shell.count_folder');
            item.addEventListener('click', () => { void load(entry.path); });
          }
          list.append(item);
        }
      }
      const folderName = currentPath.split(/[\\/]/).filter(Boolean).pop() || currentPath;
      pickBtn.textContent = t('shell.select_folder_foldername', { folder_name: folderName });
      pickBtn.title = t('shell.will_mount_current_folder_currentpath', { current_path: currentPath });
      pickBtn.disabled = false;
    } catch (err) {
      lastListing = null;
      pickBtn.disabled = true;
      pickBtn.textContent = t('shell.select_current_folder');
      list.replaceChildren(makeEl('div', resolveServerMessage(err, 'shell.read_folder_failed_check_path_and_retry'), 'st-muted-xs'));
      if (typeof onBrowseError === 'function') onBrowseError(err);
    }
  };
  const go = () => { const value = String(cur.value || '').trim(); if (value) void load(value); };
  goBtn.addEventListener('click', go);
  cur.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); go(); } });
  homeBtn.addEventListener('click', () => { if (homePath) void load(homePath); });
  projectBtn.addEventListener('click', () => { if (projectRoot) void load(projectRoot); });
  pickBtn.addEventListener('click', () => {
    if (!lastListing?.ok || !currentPath) return;
    if (typeof onPick === 'function') onPick(currentPath);
    closeOverlay();
  });

  dialog.append(
    head,
    makeEl('p', t('shell.read_folder_file_open_file_path_column'), 'st-muted-xs'),
    pathRow,
    quickRow,
    list,
    foot,
  );
  overlay.append(dialog);
  overlay.addEventListener('click', ev => { if (ev.target === overlay) closeOverlay(); });
  docRef.body.append(overlay);
  void load(initialPath);
  return overlay;
}
