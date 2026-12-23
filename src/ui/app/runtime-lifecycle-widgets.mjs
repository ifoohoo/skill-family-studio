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
// 运行态面板通用组件：目标明细表、自定义日志来源弹窗、空态引导卡与排他锁归并。

import { t, resolveServerMessage } from '../../i18n.mjs';
import { formatHumanStatus } from '../../human-semantic-summary.mjs';
import { GLOSSARY } from '../tooltips.mjs';
import { appActions, el } from './state-and-dom.mjs';
import { apiJsonWithSilentCsrf, showStudioToast } from './api-and-feedback.mjs';

export function buildRuntimeTargetsTable(targetsToShow = [], doc = document, options = {}) {
  const mk = (tag, text, cls) => {
    const node = doc.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  };
  const canEditOrRemove = typeof options.onEdit === 'function' || typeof options.onRemove === 'function';
  const canReleaseSandbox = typeof options.onReleaseSandboxLock === 'function';
  const hasAnyRowAction = targetsToShow.some(t =>
    (t.isUserRegistered && canEditOrRemove)
    || (t.isSandbox && (t.activeLockCount ?? 0) > 0 && canReleaseSandbox),
  );
  const tbl = mk('table', null, 'st-prose-table');
  const thead = mk('thead');
  const htr = mk('tr');
  const cols = [
    [t('common.monitor_target'), 'col:runtimeTargets'],
    [t('common.plan_progress'), null],
    [t('common.active_token_lock'), 'rt:tokenLock'],
    [t('common.event_hash_chain'), 'rt:stateStore'],
    [t('common.managed_process'), 'rt:processStatus'],
    [t('common.discovery_source'), null],
    ...(hasAnyRowAction ? [[t('common.action'), null]] : []),
  ];
  const hasRealDom = typeof doc?.getElementById === 'function';
  for (const [h, tipKey] of cols) {
    const th = mk('th', h);
    if (hasRealDom && tipKey && GLOSSARY[tipKey]?.short) th.title = GLOSSARY[tipKey].short;
    htr.append(th);
  }
  thead.append(htr);
  const tbody = mk('tbody');
  for (const target of targetsToShow) {
    const tr = mk('tr');
    const tdTitle = mk('td');
    const titleChildren = [mk('strong', target.title ?? '')];
    if (target.summary) titleChildren.push(mk('div', target.summary, 'st-entity-summary'));
    titleChildren.push(mk('div', [target.repoName, target.badge].filter(Boolean).join(' | '), 'st-muted-xs'));
    tdTitle.append(...titleChildren);
    const tdProg = mk('td', `${target.taskSummary?.done ?? 0}/${target.taskSummary?.total ?? 0} (${target.taskSummary?.percent ?? 0}%)`);
    const tdLock = mk('td', (target.locks || []).some(l => l.isStaleWarning) ? t('common.runtime_active_locks_stale', { count: target.activeLockCount ?? 0 }) : t('common.runtime_active_locks', { count: target.activeLockCount ?? 0 }));
    const tdChain = mk('td');
    const rawIntegrity = target.chainIntegrity ?? 'NONE';
    if (tdChain.dataset) tdChain.dataset.chainIntegrity = String(rawIntegrity);
    tdChain.title = String(rawIntegrity);
    tdChain.append(mk('span', formatHumanStatus(rawIntegrity)), doc.createTextNode(t('common.runtime_event_count_parenthesized', { count: target.eventCount ?? 0 })));
    const tdProc = mk('td', t('common.t_processcount_0_entry_record', { process_count: target.processCount ?? 0 }));
    const tdSrc = mk('td');
    const srcText = target.isUserRegistered ? t('common.manual_mount') : (target.isSandbox ? t('common.sandbox_drill') : t('common.auto_discover'));
    tdSrc.append(mk('span', srcText, target.isUserRegistered ? 'st-badge st-badge-indigo' : (target.isSandbox ? 'st-badge st-badge-emerald' : 'st-muted-xs')));
    tr.append(tdTitle, tdProg, tdLock, tdChain, tdProc, tdSrc);
    if (hasAnyRowAction) {
      const tdOp = mk('td');
      const g = mk('div', null, 'st-graph-controls');
      if (target.isSandbox && (target.activeLockCount ?? 0) > 0 && canReleaseSandbox) {
        const relBtn = mk('button', t('common.release_sandbox_lock_ui_0914'), 'st-btn st-btn-xs st-btn-amber');
        relBtn.type = 'button';
        relBtn.disabled = options.writable === false;
        relBtn.addEventListener('click', () => options.onReleaseSandboxLock(relBtn));
        g.append(relBtn);
      }
      if (target.isUserRegistered && canEditOrRemove) {
        if (typeof options.onEdit === 'function') {
          const edBtn = mk('button', t('common.edit'), 'st-btn st-btn-xs');
          edBtn.type = 'button';
          edBtn.disabled = options.writable === false;
          edBtn.addEventListener('click', () => options.onEdit(target));
          g.append(edBtn);
        }
        if (typeof options.onRemove === 'function') {
          const rmBtn = mk('button', t('common.remove'), 'st-btn st-btn-xs');
          rmBtn.type = 'button';
          rmBtn.disabled = options.writable === false;
          rmBtn.addEventListener('click', () => options.onRemove(target));
          g.append(rmBtn);
        }
      }
      if (g.children.length > 0) tdOp.append(g);
      else tdOp.append(mk('span', '—', 'st-muted-xs'));
      tr.append(tdOp);
    }
    tbody.append(tr);
  }
  tbl.append(thead, tbody);
  return tbl;
}

export function openRegisterRuntimeModal(onRegistered, editTarget = null) {
  const existing = document.getElementById('st-rt-reg-modal');
  if (existing) existing.remove();

  const isEdit = Boolean(editTarget);
  const cfg = editTarget?.editConfig || editTarget || {};

  const backdrop = el('div', null, 'st-modal-backdrop');
  backdrop.id = 'st-rt-reg-modal';
  const modal = el('div', null, 'st-modal');
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');

  const head = el('div', null, 'st-repo-opt-head');
  head.append(el('h3', isEdit ? t('common.edit_log_source') : t('common.add_log_source'), ''));
  head.firstChild.style.margin = '0';
  const closeBtn = el('button', t('common.close'), 'st-btn');
  closeBtn.type = 'button';
  closeBtn.addEventListener('click', () => backdrop.remove());
  head.append(closeBtn);

  const mkField = (id, label, placeholder, req = false, val = '') => {
    const wrap = el('div', null, 'st-form-field');
    const lbl = el('label', label);
    lbl.htmlFor = id;
    const inp = el('input', null, 'st-input');
    inp.id = id;
    inp.placeholder = placeholder;
    if (val) inp.value = val;
    if (req) inp.required = true;
    wrap.append(lbl, inp);
    return { wrap, inp };
  };

  const fId = mkField('st-reg-id', t('common.target_id_letter_digit_dash'), t('common.example_task_wave10_verify_extra'), true, cfg.id || '');
  if (isEdit) fId.inp.readOnly = true;
  const fTitle = mkField('st-reg-title', t('common.display_title'), t('common.example_full_gate_execute'), false, cfg.title || '');
  const fState = mkField('st-reg-state', t('common.state_store_state_dir_optional'), t('common.artifacts_state_store_path'), false, cfg.stateDir || '');
  const fPlan = mkField('st-reg-plan', t('common.plan_path_md_json_csv_optional'), 'PLAN.md', false, cfg.planPath || '');
  const fRuns = mkField('st-reg-runs', t('common.runs_dir_runsdir_optional'), '.runs', false, cfg.runsDir || '');
  const lockInit = Array.isArray(cfg.lockPaths) ? cfg.lockPaths.join(', ') : '';
  const fLocks = mkField('st-reg-locks', t('common.lock_paths_lockpaths_comma_separated_optional'), '.artifacts/locks, .artifacts/state-store/writer.lock', false, lockInit);

  const errLine = el('div', '', 'st-muted-xs');
  errLine.style.color = 'var(--st-rose-fg)';

  const foot = el('div', null, 'st-graph-controls');
  foot.style.justifyContent = 'flex-end';
  const cancelBtn = el('button', t('common.cancel'), 'st-btn');
  cancelBtn.type = 'button';
  cancelBtn.addEventListener('click', () => backdrop.remove());
  const submitBtn = el('button', isEdit ? t('common.save_modify') : t('common.confirm_add_persist'), 'st-btn st-btn-primary');
  submitBtn.type = 'button';
  submitBtn.addEventListener('click', async () => {
    errLine.textContent = '';
    const idVal = fId.inp.value.trim();
    if (!idVal) { errLine.textContent = t('common.target_id'); return; }
    submitBtn.disabled = true;
    try {
      await apiJsonWithSilentCsrf('/api/studio/runtime/register', {
        id: idVal,
        title: fTitle.inp.value.trim() || idVal,
        stateDir: fState.inp.value.trim() || undefined,
        planPath: fPlan.inp.value.trim() || undefined,
        runsDir: fRuns.inp.value.trim() || undefined,
        lockPaths: fLocks.inp.value.split(',').map(s => s.trim()).filter(Boolean),
      });
      backdrop.remove();
      showStudioToast(isEdit ? t('common.update_custom_log_source_idval', { id_val: idVal }) : t('common.add_custom_log_source_idval', { id_val: idVal }), { tone: 'emerald' });
      onRegistered?.();
    } catch (err) {
      errLine.textContent = isEdit ? resolveServerMessage(err?.payload || err, 'common.save_failed') : resolveServerMessage(err?.payload || err, 'common.mount_failed');
      submitBtn.disabled = false;
    }
  });
  foot.append(cancelBtn, submitBtn);

  modal.append(head, fId.wrap, fTitle.wrap, fState.wrap, fPlan.wrap, fRuns.wrap, fLocks.wrap, errLine, foot);
  backdrop.append(modal);
  backdrop.addEventListener('click', ev => { if (ev.target === backdrop) backdrop.remove(); });
  document.body.append(backdrop);
  (isEdit ? fTitle.inp : fId.inp).focus();
}

export function buildRuntimeEmptyStateCard(doc = document, {
  curRepoName = '',
  rtScope = 'repo',
  scopedTargetFilterActive = false,
  otherPlansCount = 0,
  otherRepos = [],
  mostRecentRepo = null,
  totalPlansCount = 0,
  fleetFamCount = 0,
  writable = true,
  cleanShellMode = (typeof document !== 'undefined' && appActions.isCleanShellActive()),
  onViewWorkspaceTasks = null,
  onJumpRecentRepo = null,
  onResetTargetFilter = null,
  onGoFleet = null,
  onRunSandbox = null,
  onMountSource = null,
} = {}) {
  const mk = (tag, text, cls) => {
    const node = doc.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  };

  const emptyCard = mk('div', null, 'st-card st-guide-section st-rt-empty-card');
  const actRow = mk('div', null, 'st-empty-actions');
  let hasPrimaryAction = false;

  if (scopedTargetFilterActive && totalPlansCount > 0) {
    const h = mk('h3', t('common.current_filter_runtime_source_none_task_record'), '');
    if (h.style) h.style.marginTop = '0';
    emptyCard.append(
      h,
      mk('p', t('common.single_runtime_source_not_yet_link_exec_plan_run_receipt_restore_view_all_runtime_source_record'), 'st-muted-xs'),
    );
    const resetBtn = mk('button', t('common.view_all_log_sources_total_totalplanscount_entry', { total_plans_count: totalPlansCount }), cleanShellMode ? 'st-btn st-btn-emerald' : 'st-btn st-btn-primary');
    resetBtn.type = 'button';
    resetBtn.dataset.action = 'reset-target-filter';
    resetBtn.addEventListener('click', () => onResetTargetFilter?.());
    actRow.append(resetBtn);
    hasPrimaryAction = true;
  } else if (rtScope === 'repo' && otherPlansCount > 0) {
    const h = mk('h3', curRepoName ? t('common.current_repo_curreponame_none_run_record', { cur_repo_name: curRepoName }) : t('common.current_repo_none_run_record'), '');
    if (h.style) h.style.marginTop = '0';
    const repoCount = otherRepos.length || 1;
    const recentHint = mostRecentRepo?.repoName ? t('common.recent_active_mostrecentrepo_reponame', { repo_name: mostRecentRepo.repoName }) : '';
    emptyCard.append(
      h,
      mk(
        'p',
        t('common.workspace_repocount_count_unit_sub_repo_total_otherplanscount_entry_recent_run_record_recenthint_current_monitor_panel_expand', { repo_count: repoCount, other_plans_count: otherPlansCount, recent_hint: recentHint }),
        'st-muted-xs',
      ),
    );
    if (otherRepos.length > 0) {
      const repoPills = mk('div', null, 'st-graph-controls');
      if (repoPills.style) repoPills.style.marginTop = '8px';
      for (const r of otherRepos.slice(0, 5)) {
        repoPills.append(mk('span', t('common.r_reponame_r_runcount_entry_extra', { repo_name: r.repoName, run_count: r.runCount }), 'st-badge st-badge-zinc'));
      }
      if (otherRepos.length > 5) {
        repoPills.append(mk('span', t('common.otherrepos_length_5_count_unit_repo', { length: otherRepos.length - 5 }), 'st-muted-xs'));
      }
      emptyCard.append(repoPills);
    }
    const wsPlansBtn = mk('button', t('common.view_workspace_recent_task_total_otherplanscount_entry', { other_plans_count: otherPlansCount }), cleanShellMode ? 'st-btn st-btn-emerald' : 'st-btn st-btn-primary');
    wsPlansBtn.type = 'button';
    wsPlansBtn.dataset.action = 'view-workspace-recent';
    wsPlansBtn.addEventListener('click', () => onViewWorkspaceTasks?.());
    actRow.append(wsPlansBtn);
    hasPrimaryAction = true;

    if (mostRecentRepo?.repoId && typeof onJumpRecentRepo === 'function') {
      const jumpBtn = mk('button', t('common.recent_task_repo_mostrecentrepo_reponame', { repo_name: mostRecentRepo.repoName }), 'st-btn');
      jumpBtn.type = 'button';
      jumpBtn.dataset.action = 'jump-recent-repo';
      jumpBtn.addEventListener('click', () => onJumpRecentRepo(mostRecentRepo));
      actRow.append(jumpBtn);
    }
  } else {
    const h = mk(
      'h3',
      rtScope === 'repo' && curRepoName ? t('common.current_repo_curreponame_workspace_none_run_record', { cur_repo_name: curRepoName }) : t('common.current_workspace_none_run_record'),
      '',
    );
    if (h.style) h.style.marginTop = '0';
    emptyCard.append(
      h,
      mk('p', t('common.current_workspace_managed_repo_not_yet_exec_plan_managed_process_trace_tests_run_receipt_trigger_mount_run_record'), 'st-muted-xs'),
    );
    const guideList = mk('ol', null, 'st-fleet-md-list');
    if (guideList.style) guideList.style.marginTop = '8px';
    for (const tip of [
      t('common.host_dialogue_agent_create_plan_md_execution_plan_md_execute_skill_family_tests_auto_runs'),
      t('common.run_isolated_sandbox_drill_isolated_dir_generate_wave_task_tree_agent_session_fleet_lock'),
      t('common.add_log_source_manual_mount_state_store_runs_markdown_json_csv_plan_file'),
    ]) {
      guideList.append(mk('li', tip));
    }
    emptyCard.append(guideList);
  }

  if (fleetFamCount > 0 && typeof onGoFleet === 'function') {
    const fleetBtn = mk('button', t('common.view_local_fleetfamcount_group_agent_sessions', { fleet_fam_count: fleetFamCount }), `st-btn${(hasPrimaryAction || cleanShellMode) ? '' : ' st-btn-primary'}`);
    fleetBtn.type = 'button';
    fleetBtn.dataset.action = 'go-fleet';
    fleetBtn.addEventListener('click', onGoFleet);
    actRow.append(fleetBtn);
    hasPrimaryAction = true;
  }
  const sbxEmptyBtn = mk('button', t('common.run_isolated_sandbox_drill'), `st-btn${cleanShellMode ? ' st-btn-emerald' : (hasPrimaryAction ? '' : ' st-btn-primary')}`);
  sbxEmptyBtn.type = 'button';
  sbxEmptyBtn.dataset.action = 'run-sandbox';
  sbxEmptyBtn.disabled = !writable;
  sbxEmptyBtn.addEventListener('click', () => onRunSandbox?.(sbxEmptyBtn));
  const mntEmptyBtn = mk('button', t('common.add_log_source'), 'st-btn');
  mntEmptyBtn.type = 'button';
  mntEmptyBtn.dataset.action = 'mount-source';
  mntEmptyBtn.disabled = !writable;
  mntEmptyBtn.addEventListener('click', () => onMountSource?.());
  actRow.append(sbxEmptyBtn, mntEmptyBtn);
  emptyCard.append(actRow);
  return emptyCard;
}

export function collectUniqueScopedLocks(scopedTargets) {
  const byKey = new Map();
  for (const target of scopedTargets || []) {
    for (const l of target.locks || []) {
      const key = l.path || l.id || `${target.id}:${l.name}`;
      if (!byKey.has(key)) {
        byKey.set(key, { ...l, targetTitles: target.title ? [target.title] : [] });
      } else {
        const prev = byKey.get(key);
        if (target.title && !prev.targetTitles.includes(target.title)) prev.targetTitles.push(target.title);
      }
    }
  }
  return [...byKey.values()];
}
