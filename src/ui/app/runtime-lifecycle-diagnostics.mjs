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
// 运行态底层诊断子视图：排他写锁雷达、事件溯源哈希链、受管子进程轨迹与范围工具条。

import { t } from '../../i18n.mjs';
import {
  formatEntityHoverTooltip,
  formatHumanStatus,
} from '../../human-semantic-summary.mjs';
import { GLOSSARY } from '../tooltips.mjs';
import { createStatusBadgeNode, createStatusDotNode } from '../tri-shell-state.mjs';
import {
  el,
  formatDurationMs,
  formatIsoShort,
  state,
  wrapProseTable,
} from './state-and-dom.mjs';
import {
  buildRuntimeTargetsTable,
  collectUniqueScopedLocks,
  openRegisterRuntimeModal,
} from './runtime-lifecycle-widgets.mjs';

function renderLockRadarSubpanel(host, scopedTargets, lockWarnMs) {
  const card = el('div', null, 'st-card st-guide-section');
  const allLocks = collectUniqueScopedLocks(scopedTargets);
  const activeCount = allLocks.filter(l => l.isActive).length;

  const head = el('div', null, 'st-graph-toolbar');
  head.style.padding = '0 0 10px 0';
  const left = el('div', null, 'st-graph-controls');
  const h3 = el('h3', t('common.active_file_lock'), '');
  h3.title = GLOSSARY['rt:tokenLock']?.short || '';
  left.append(h3, el('span', t('common.active_exclusive_lock_activecount_lock_unit', { active_count: activeCount }), 'st-badge st-badge-indigo'));
  left.firstChild.style.margin = '0';
  head.append(left);
  card.append(head);
  card.append(el('p', t('common.note_observability_run_exclusive_lock_traceability_version_lock_json_requirement_list_review_and_align_drill_sandbox_lock_release'), 'st-muted-xs'));

  if (!allLocks.length) {
    card.classList.add('is-empty-diag-card');
    card.append(el('p', t('common.current_scope_none_active_file_lock_no_agent_lock_blocked'), 'st-muted-xs'));
    host.append(card);
    return;
  }

  const grid = el('div', null, 'st-lock-grid');
  for (const lk of allLocks) {
    const isWarn = lk.isActive && lk.isStaleWarning;
    const lc = el('div', null, `st-lock-card${lk.isActive ? ' is-active' : ''}${isWarn ? ' is-warn' : ''}`);
    const top = el('div', null, 'st-repo-opt-head');
    top.append(el('strong', lk.name || 'lock'), el('span', lk.lockKind || 'lock', 'st-badge st-badge-zinc'));
    const statusBadge = isWarn
      ? createStatusBadgeNode(document, t('common.lock_timeout'), 'amber', { withDot: true })
      : createStatusBadgeNode(document, t('common.active_lock'), 'indigo', { withDot: true });

    const metaRow = el('div', null, 'st-repo-opt-head');
    metaRow.append(el('span', t('common.lk_owner_unknown', { owner: lk.owner || 'unknown' }), 'st-muted-xs'), statusBadge);

    const timeRow = el('div', null, 'st-repo-opt-head');
    const durSpan = el('span', lk.isActive ? t('common.lock_formatdurationms_lk_agems', { format_duration_ms: formatDurationMs(lk.ageMs) }) : t('common.update_formatisoshort_lk_acquiredat', { format_iso_short: formatIsoShort(lk.acquiredAt) }), 'st-tabular st-muted-xs');
    if (lk.isActive && lk.acquiredAt) {
      durSpan.dataset.lockAcquiredAt = lk.acquiredAt;
      durSpan.dataset.lockWarnMs = String(lockWarnMs);
    }
    timeRow.append(el('span', t('common.formatisoshort_lk_acquiredat', { format_iso_short: formatIsoShort(lk.acquiredAt) }), 'st-muted-xs'), durSpan);

    lc.append(top, el('div', lk.displayPath || lk.path || '', 'st-muted-xs st-tabular'), metaRow, timeRow);
    if (lk.targetTitles?.length > 1) lc.append(el('div', t('common.link_monitor_source_lk_targettitles_join', { join: lk.targetTitles.join(' | ') }), 'st-muted-xs'));
    if (lk.summary) lc.append(el('div', lk.summary, 'st-muted-xs'));
    grid.append(lc);
  }
  card.append(grid);
  host.append(card);
}

function renderEventChainSubpanel(host, scopedTargets) {
  const card = el('div', null, 'st-card st-guide-section');
  const stores = scopedTargets.map(t => ({ targetTitle: t.title, store: t.stateStore })).filter(x => x.store?.isStateStore);
  const head = el('div', null, 'st-repo-opt-head');
  const left = el('div', null, 'st-graph-controls');
  const chainH3 = el('h3', t('common.event_trace_hash_chain_state_store'), '');
  chainH3.title = GLOSSARY['rt:stateStore']?.short || '';
  left.append(chainH3);
  left.firstChild.style.margin = '0';
  head.append(left, el('span', t('common.state_store_stores_length_count_unit', { length: stores.length }), 'st-badge st-badge-indigo'));
  card.append(head);

  if (!stores.length) {
    card.classList.add('is-empty-diag-card');
    card.append(el('p', t('common.current_scope_none_init_state_store_state_dir'), 'st-muted-xs'));
    host.append(card);
    return;
  }

  for (const { targetTitle, store } of stores) {
    const box = el('div', null, 'st-chain-box');
    const stHead = el('div', null, 'st-repo-opt-head');
    const tone = store.integrity === 'VALID' ? 'emerald' : (store.integrity === 'CHAIN_BROKEN' ? 'rose' : (store.integrity === 'STALE_HEAD' ? 'amber' : 'zinc'));
    const chainTargetEl = el('div', targetTitle, 'st-muted-xs');
    if (store.displayPath) {
      chainTargetEl.dataset.storePath = store.displayPath;
      chainTargetEl.title = formatEntityHoverTooltip({ title: targetTitle, path: store.displayPath });
    }
    const chainBadgeEl = el('span', t('common.formathumanstatus_store_integrity_none_sequence_store_lastsequence_0_epoch_store_fencing_0', { format_human_status: formatHumanStatus(store.integrity || 'NONE'), last_sequence: store.lastSequence ?? 0, fencing: store.fencing ?? 0 }), `st-badge st-badge-${tone}`);
    chainBadgeEl.dataset.integrity = String(store.integrity || 'NONE');
    chainBadgeEl.title = `${store.integrity || 'NONE'}${store.displayPath ? t('common.runtime_lifecycle_location', { display_path: store.displayPath }) : ''}`;
    stHead.append(
      chainTargetEl,
      chainBadgeEl,
    );
    box.append(stHead);
    if (store.integrityError) box.append(el('p', t('common.anomaly_hint_store_integrityerror', { integrity_error: store.integrityError }), 'st-muted-xs'));

    const events = store.events || [];
    if (events.length === 0) {
      box.append(el('p', t('common.event_log'), 'st-muted-xs'));
    } else {
      const tblWrap = el('div', null, 'st-table-wrap');
      const tbl = el('table', null, 'st-prose-table');
      const thead = el('thead');
      const hr = el('tr');
      for (const [h, tip] of [[t('common.sequence'), null], [t('common.event_type_eventtype'), null], [t('common.producer'), null], [t('common.timestamp'), null], [t('common.recorddigest_summary'), null], [t('common.link_verify'), 'col:chainVer']]) {
        const th = el('th', h);
        if (tip && GLOSSARY[tip]?.short) th.title = GLOSSARY[tip].short;
        hr.append(th);
      }
      thead.append(hr);
      const tbody = el('tbody');
      for (const ev of [...events].reverse().slice(0, 50)) {
        const tr = el('tr');
        const dig = ev.recordDigest ? `${String(ev.recordDigest).slice(0, 18)}…` : '—';
        const tdVer = el('td');
        tdVer.append(createStatusBadgeNode(document, ev.digestVerified !== false ? t('common.chain_ok') : t('common.chain_broken'), ev.digestVerified !== false ? 'emerald' : 'rose', { withDot: true }));
        tr.append(
          el('td', `#${String(ev.sequence).padStart(6, '0')}`, 'st-tabular'),
          el('td', ev.eventType || '—'),
          el('td', ev.producer || '—'),
          el('td', formatIsoShort(ev.recordedAt), 'st-tabular'),
          el('td', dig, 'st-tabular'),
          tdVer,
        );
        tbody.append(tr);
      }
      tbl.append(thead, tbody);
      tblWrap.append(tbl);
      box.append(tblWrap);
    }
    card.append(box);
  }
  host.append(card);
}

function renderProcessSubpanel(host, scopedTargets) {
  const card = el('div', null, 'st-card st-guide-section');
  const procs = scopedTargets.flatMap(t => (t.processes || []).map(p => ({ ...p, targetTitle: t.title })));
  const head = el('div', null, 'st-repo-opt-head');
  const left = el('div', null, 'st-graph-controls');
  const procH3 = el('h3', t('common.managed_process_supervise_trace_supervise_process'), '');
  procH3.title = GLOSSARY['rt:processStatus']?.short || '';
  left.append(procH3);
  left.firstChild.style.margin = '0';
  head.append(left, el('span', t('common.total_procs_length_entry_record', { length: procs.length }), 'st-badge st-badge-indigo'));
  card.append(head);

  if (!procs.length) {
    card.classList.add('is-empty-diag-card');
    card.append(el('p', t('common.current_scope_none_managed_process_supervise_record_invocation_json_watchdog_json'), 'st-muted-xs'));
    host.append(card);
    return;
  }

  const tblWrap = el('div', null, 'st-table-wrap');
  const tbl = el('table', null, 'st-prose-table');
  const thead = el('thead');
  const hr = el('tr');
  for (const [h, tip] of [[t('common.log_source_file'), null], ['PID', null], [t('common.command_script'), null], [t('common.status'), 'rt:processStatus'], [t('common.exit_code'), null], [t('common.duration'), null], [t('common.protect_mark'), 'col:procGuard']]) {
    const th = el('th', h);
    if (tip && GLOSSARY[tip]?.short) th.title = GLOSSARY[tip].short;
    hr.append(th);
  }
  thead.append(hr);
  const tbody = el('tbody');
  for (const p of procs) {
    const tr = el('tr');
    const tone = p.processStatus === 'RUNNING' ? 'indigo' : (p.processStatus === 'EXITED' && p.ok ? 'emerald' : (p.processStatus === 'TIMED_OUT' ? 'amber' : 'rose'));
    const tdSt = el('td');
    const stBadgeEl = el('span', formatHumanStatus(p.processStatus), `st-badge st-badge-${tone}`);
    stBadgeEl.dataset.processStatus = String(p.processStatus || '');
    stBadgeEl.title = String(p.processStatus || '');
    tdSt.append(stBadgeEl);
    const tdGuard = el('td');
    if (p.timedOut) tdGuard.append(createStatusBadgeNode(document, t('common.timeout_kill_p_killsignal_sigkill', { kill_signal: p.killSignal || 'SIGKILL' }), 'amber', { withDot: true }));
    else tdGuard.append(el('span', p.ok ? t('common.controlled_exit') : t('common.abnormal_exit'), 'st-muted-xs'));

    tr.append(
      el('td', `${p.targetTitle} | ${p.label}`, 'st-muted-xs'),
      el('td', p.pid !== null && p.pid !== undefined ? String(p.pid) : '—', 'st-tabular'),
      el('td', p.command || p.label, 'st-tabular'),
      tdSt,
      el('td', p.exitCode !== null && p.exitCode !== undefined ? String(p.exitCode) : '—', 'st-tabular'),
      el('td', formatDurationMs(p.durationMs), 'st-tabular'),
      tdGuard,
    );
    tbody.append(tr);
  }
  tbl.append(thead, tbody);
  tblWrap.append(tbl);
  card.append(tblWrap);
  host.append(card);
}

export function renderDiagnosticsView(host, scopedTargets, lockWarnMs, { onEditTarget = null, onRemoveTarget = null, onReleaseSandboxLock = null } = {}) {
  const diagWrap = el('div', null, 'st-diag-container');
  const allLocks = collectUniqueScopedLocks(scopedTargets);
  const staleLocks = allLocks.filter(l => l.isActive && l.isStaleWarning);
  const brokenChains = scopedTargets.filter(t => t.stateStore?.integrity === 'CHAIN_BROKEN' || t.stateStore?.integrity === 'STALE_HEAD');
  const timedOutProcs = scopedTargets.flatMap(t => t.processes || []).filter(p => p.processStatus === 'TIMED_OUT');
  const warnTotal = staleLocks.length + brokenChains.length + timedOutProcs.length;

  const healthBar = el('div', null, `st-diag-health-bar${warnTotal > 0 ? ' is-warn' : ''}`);
  const healthLead = el('span', null, 'st-focus-title-row');
  healthLead.append(
    createStatusDotNode(document, warnTotal === 0 ? 'emerald' : 'amber'),
    el(
      'span',
      warnTotal === 0
        ? t('common.low_level_run_health_0_lock_unit_timeout_exclusive_lock_0_entry_broken_hash_chain_0_count_unit_timeout_kill')
        : t('common.warntotal_item_low_level_warning_stale_lock_stalelocks_length_lock_unit_anomaly_brokenchains_length_place_timeout_kill_process', { warn_total: warnTotal, length: staleLocks.length, length_2: brokenChains.length, length_3: timedOutProcs.length }),
    ),
  );
  healthBar.append(
    healthLead,
    el('span', t('common.monitor_target_scopedtargets_length_count_unit', { length: scopedTargets.length }), 'st-muted-xs'),
  );
  diagWrap.append(healthBar);

  const hasStores = scopedTargets.some(t => t.stateStore?.isStateStore);
  const hasProcs = scopedTargets.some(t => (t.processes || []).length > 0);
  const allThreeEmpty = allLocks.length === 0 && !hasStores && !hasProcs;
  const cardsHost = allThreeEmpty ? el('div', null, 'st-diag-empty-grid') : diagWrap;

  renderLockRadarSubpanel(cardsHost, scopedTargets, lockWarnMs);
  renderEventChainSubpanel(cardsHost, scopedTargets);
  renderProcessSubpanel(cardsHost, scopedTargets);
  if (allThreeEmpty) diagWrap.append(cardsHost);

  const secCard = el('div', null, 'st-card st-guide-section');
  secCard.append(el('h3', state.rtScope === 'repo' ? t('common.current_project_runtime_source_details') : t('common.workspace_runtime_source_details'), ''));
  secCard.firstChild.style.marginTop = '0';
  if (!scopedTargets.length) {
    secCard.append(el('p', t('common.current_scope_none_runtime_source'), 'st-muted-xs'));
  } else {
    secCard.append(wrapProseTable(buildRuntimeTargetsTable(scopedTargets, document, {
      writable: state.writable,
      onEdit: onEditTarget,
      onRemove: onRemoveTarget,
      onReleaseSandboxLock,
    })));
  }
  diagWrap.append(secCard);
  host.append(diagWrap);
}

export function renderRuntimeScopeToolbar(targetHost, {
  curRepo,
  repoTargets,
  allTargets,
  scopeBaseTargets,
  hideMountCta = false,
  returnRepo = null,
  onReturnRepo = null,
  onEditTarget,
  onRemoveTarget,
  onPaintSync,
  onMountSync,
  onFallbackRefresh = null,
}) {
  const bar = el('div', null, 'st-rt-scope-row');
  const leftBar = el('div', null, 'st-graph-controls');
  if (returnRepo?.id && returnRepo.id !== curRepo?.id && typeof onReturnRepo === 'function') {
    const retBtn = el('button', t('common.back_to_repo_returnrepo_name', { name: returnRepo.name }), 'st-jump-pill');
    retBtn.type = 'button';
    retBtn.dataset.action = 'return-prev-repo';
    retBtn.addEventListener('click', onReturnRepo);
    leftBar.append(retBtn);
  }
  const scopeSwitch = el('div', null, 'st-view-switch');
  const bRepo = el('button', t('common.runtime_focus_current_project', { repo_name: curRepo?.name || t('common.current_repo_short'), target_count: repoTargets.length }), `st-btn st-btn-xs${state.rtScope === 'repo' ? ' is-active' : ''}`);
  bRepo.type = 'button';
  bRepo.addEventListener('click', () => {
    state.rtScope = 'repo';
    state.rtSelectedTargetId = '__all__';
    if (typeof onPaintSync === 'function') onPaintSync();
    else onFallbackRefresh?.({ forceRefresh: false });
  });
  const bAll = el('button', t('common.workspace_monitor_source_aggregate_alltargets_length_source', { length: allTargets.length }), `st-btn st-btn-xs${state.rtScope === 'workspace' ? ' is-active' : ''}`);
  bAll.type = 'button';
  bAll.addEventListener('click', () => {
    state.rtScope = 'workspace';
    state.rtSelectedTargetId = '__all__';
    if (typeof onPaintSync === 'function') onPaintSync();
    else onFallbackRefresh?.({ forceRefresh: false });
  });
  scopeSwitch.append(bRepo, bAll);

  const srcSelect = el('select', null, 'st-select st-select-compact');
  srcSelect.setAttribute('aria-label', t('common.runtime_scope_filter'));
  srcSelect.style.width = 'auto';
  const optAll = el('option', t('common.all_scope_sources_scopebasetargets_length', { length: scopeBaseTargets.length }));
  optAll.value = '__all__';
  srcSelect.append(optAll);
  for (const target of scopeBaseTargets) {
    const o = el('option', `${target.title} [${target.badge}]`);
    o.value = target.id;
    if (state.rtSelectedTargetId === target.id) o.selected = true;
    srcSelect.append(o);
  }
  srcSelect.addEventListener('change', () => {
    state.rtSelectedTargetId = srcSelect.value;
    if (typeof onPaintSync === 'function') onPaintSync();
    else onFallbackRefresh?.({ forceRefresh: false });
  });
  leftBar.append(scopeSwitch, srcSelect);

  const customTargets = scopeBaseTargets.filter(t => t.isUserRegistered);
  for (const ct of customTargets) {
    leftBar.append(el('span', `${ct.title} (${ct.id})`, 'st-badge st-badge-zinc'));
    const edBtn = el('button', t('common.edit'), 'st-btn st-btn-xs');
    edBtn.type = 'button';
    edBtn.disabled = !state.writable;
    edBtn.addEventListener('click', () => onEditTarget?.(ct));
    const rmBtn = el('button', t('common.remove'), 'st-btn st-btn-xs');
    rmBtn.type = 'button';
    rmBtn.disabled = !state.writable;
    rmBtn.addEventListener('click', () => onRemoveTarget?.(ct));
    leftBar.append(edBtn, rmBtn);
  }

  const rightBar = el('div', null, 'st-graph-controls');
  if (!hideMountCta) {
    const mountBtn = el('button', t('common.add_log_source'), 'st-btn st-btn-xs');
    mountBtn.type = 'button';
    mountBtn.disabled = !state.writable;
    mountBtn.addEventListener('click', () => openRegisterRuntimeModal(() => (onMountSync ? onMountSync() : onFallbackRefresh?.({ forceRefresh: true }))));
    rightBar.append(mountBtn);
  }

  bar.append(leftBar, rightBar);
  targetHost.append(bar);
}
