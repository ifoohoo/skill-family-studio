// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027

import { t, resolveServerMessage } from '../../i18n.mjs';
/**
 * 受控白名单工序执行与首轮双检右侧抽屉组件。
 */

import {
  createResilientEventSource,
  createStatusBadgeNode,
} from '../tri-shell-state.mjs';
import { createDomHelpers } from './shared.mjs';

const DRAWER_ACTION_META = [
  { id: 'artifact_validate', get label() { return t('requirements.graph_validate_artifact_graph_validate'); }, get idePrompt() { return t('requirements.current_repo_dir_run_npx_artifact_graph_validate_root_items_graph'); } },
  { id: 'version_lock_refresh', get label() { return t('requirements.refresh_traceability_version_lock_version_lock_refresh'); }, get idePrompt() { return t('requirements.current_repo_dir_run_npx_artifact_graph_version_lock_refresh_all_root_npx'); } },
  { id: 'semantic_triage', get label() { return t('requirements.change_triage_semantic_triage'); }, get idePrompt() { return t('requirements.current_repo_run_npx_artifact_graph_triage_root_polish_auto_lock_sync_downstream'); } },
  { id: 'sft_validate_plan', get label() { return t('requirements.test_proposal_receipt_verify_sft_test_plan_sft_runs'); }, get idePrompt() { return t('requirements.drawer_prompt_sft_validate'); } },
  { id: 'sop_reverse_preview', get label() { return t('requirements.sop_draft_reverse_preview_sop_reverse'); }, get idePrompt() { return t('requirements.user_story_sop_reverse_mjs_current_dialogue_draft_reverse_spec_requirement_user_story'); } },
  { id: 'dsh_headless_trial', get label() { return t('requirements.none_isolated_minimal_sample_trial_deepseek_harness'); }, get idePrompt() { return t('requirements.isolated_skill_family_execution_driver_execute_minimal_sample_trial_check_sessiontracebundle_summary'); } },
  { id: 'foundation_core_check', get label() { return t('requirements.foundation_managed_file_lock_verify_corecheck'); }, get idePrompt() { return t('requirements.current_repo_foundation_managed_file_lock_items_done'); } },
  { id: 'project_synth', get label() { return t('requirements.engineering_config_projen_synth'); }, get idePrompt() { return t('requirements.current_repo_check_projenrc_js_config_execute_synth_sync_file'); } },
  { id: 'foundation_relock', get label() { return t('requirements.managed_file_summary_lock_runrelock'); }, get idePrompt() { return t('requirements.current_repo_check_managed_file_change_refresh_skill_family_managed_file_lock_json'); } },
  { id: 'deps_install_controlled', get label() { return t('requirements.controlled_install_pnpm_npm_install_human_confirm'); }, get idePrompt() { return t('requirements.current_repo_check_package_json_lock_file_done_controlled_install'); }, requiresSecondaryHitl: true },
  { id: 'public_package_build', get label() { return t('requirements.scripts_build'); }, get idePrompt() { return t('requirements.current_repo_verify_scripts_build_pass'); } },
  { id: 'docs_site_check', get label() { return t('requirements.doc_items_readonly_check_isolated_dir_preview'); }, get idePrompt() { return t('requirements.skill_family_docs_check_site_doc_validate'); } },
  { id: 'docs_site_refresh_lock', get label() { return t('requirements.refresh_doc_coverage_lock_human_confirm'); }, get idePrompt() { return t('requirements.done_doc_body_check_refresh_doc_coverage_lock'); }, requiresSecondaryHitl: true },
  { id: 'skill_family_audit', get label() { return t('requirements.independent_spec_audit_skill_family_audit'); }, get idePrompt() { return t('requirements.items_check_skill_family_audit_spec_items'); } },
];
export const ALLOWED_DRAWER_ACTION_IDS = Object.freeze(DRAWER_ACTION_META.map(a => a.id));

function findDrawerIdePrompt(actionId) {
  return DRAWER_ACTION_META.find(a => a.id === actionId)?.idePrompt || '';
}

export function createExecDrawerRefreshCoordinator({ maxCompleted = 64 } = {}) {
  const limit = Number.isInteger(maxCompleted) && maxCompleted > 0 ? maxCompleted : 64;
  let refreshEpoch = 0;
  const inFlightRefreshByRunId = new Map();
  const refreshedRunIds = new Set();

  function resetForRepoSwitch() {
    refreshEpoch += 1;
    inFlightRefreshByRunId.clear();
    refreshedRunIds.clear();
  }

  function addCompleted(runId) {
    if (refreshedRunIds.has(runId)) {
      refreshedRunIds.delete(runId);
    }
    refreshedRunIds.add(runId);
    if (refreshedRunIds.size > limit) {
      const oldestKey = refreshedRunIds.values().next().value;
      if (oldestKey !== undefined) refreshedRunIds.delete(oldestKey);
    }
  }

  function triggerRefresh(runId, refreshFn) {
    if (typeof runId !== 'string' || !runId.trim()) {
      if (typeof refreshFn !== 'function') return Promise.resolve();
      try {
        return Promise.resolve(refreshFn());
      } catch (err) {
        return Promise.reject(err);
      }
    }
    if (refreshedRunIds.has(runId)) {
      return Promise.resolve({ skipped: true, reason: 'already_refreshed' });
    }
    if (inFlightRefreshByRunId.has(runId)) {
      return inFlightRefreshByRunId.get(runId);
    }
    const capturedEpoch = refreshEpoch;
    let p;
    p = Promise.resolve()
      .then(() => (typeof refreshFn === 'function' ? refreshFn() : undefined))
      .then(result => {
        if (capturedEpoch === refreshEpoch) {
          addCompleted(runId);
        }
        return result;
      })
      .finally(() => {
        if (capturedEpoch === refreshEpoch && inFlightRefreshByRunId.get(runId) === p) {
          inFlightRefreshByRunId.delete(runId);
        }
      });
    inFlightRefreshByRunId.set(runId, p);
    return p;
  }

  function getInFlight(runId) {
    return typeof runId === 'string' && runId.trim()
      ? (inFlightRefreshByRunId.get(runId) || null)
      : null;
  }

  function getState() {
    return {
      refreshEpoch,
      inFlightCount: inFlightRefreshByRunId.size,
      refreshedCount: refreshedRunIds.size,
      hasRefreshed: id => refreshedRunIds.has(id),
    };
  }

  return {
    resetForRepoSwitch,
    addCompleted,
    triggerRefresh,
    getInFlight,
    getState,
  };
}

const defaultExecRefreshCoordinator = createExecDrawerRefreshCoordinator();
const activeRepoByCoordinator = new WeakMap();
const execDrawerHostHandlers = new WeakMap();
let execRunSeq = 0;

function detachExecDrawerHostHandlers(drawerHost) {
  const prev = drawerHost ? execDrawerHostHandlers.get(drawerHost) : null;
  if (!prev) return;
  try { drawerHost.removeEventListener?.('click', prev.click); } catch {}
  try { drawerHost.removeEventListener?.('keydown', prev.keydown); } catch {}
  if (prev.doc && prev.docKeydown) {
    try { prev.doc.removeEventListener?.('keydown', prev.docKeydown, true); } catch {}
    try { prev.doc.removeEventListener?.('keydown', prev.docKeydown); } catch {}
  }
  execDrawerHostHandlers.delete(drawerHost);
}

function bindExecDrawerCloseHandlers(drawerHost, closeDrawer, doc) {
  if (!drawerHost) return;
  detachExecDrawerHostHandlers(drawerHost);
  const click = ev => {
    if (ev?.target !== drawerHost) return;
    closeDrawer?.();
  };
  const keydown = ev => {
    if (ev?.key !== 'Escape') return;
    ev?.preventDefault?.();
    ev?.stopPropagation?.();
    closeDrawer?.();
  };
  drawerHost.addEventListener?.('click', click);
  drawerHost.addEventListener?.('keydown', keydown);
  let docKeydown = null;
  if (doc && typeof doc.addEventListener === 'function' && typeof doc.removeEventListener === 'function') {
    docKeydown = ev => {
      if (ev?.key !== 'Escape') return;
      ev?.preventDefault?.();
      ev?.stopPropagation?.();
      ev?.stopImmediatePropagation?.();
      closeDrawer?.();
    };
    doc.addEventListener('keydown', docKeydown, true);
  }
  execDrawerHostHandlers.set(drawerHost, { click, keydown, docKeydown, doc });
}

function syncCoordinatorRepo(coordinator, repoId, state) {
  const normalizedRepoId = repoId ?? null;
  const prevRepoId = activeRepoByCoordinator.has(coordinator) ? activeRepoByCoordinator.get(coordinator) : null;
  if (prevRepoId !== null && normalizedRepoId !== null && prevRepoId !== normalizedRepoId) {
    coordinator.resetForRepoSwitch();
    if (state) state.execRunId = null;
  }
  if (normalizedRepoId !== null) {
    activeRepoByCoordinator.set(coordinator, normalizedRepoId);
  }
}

function buildExecCloseMeta(coordinator, runId) {
  const inFlightPromise = runId ? coordinator.getInFlight(runId) : null;
  const alreadyRefreshed = Boolean(runId && coordinator.getState().hasRefreshed(runId));
  return {
    runId: runId || null,
    refreshCoordinator: coordinator,
    inFlightPromise,
    alreadyRefreshed,
    skipRefresh: Boolean(alreadyRefreshed || inFlightPromise),
  };
}

export function mountExecutionDrawer(drawerHost, opts = {}) {
  const {
    doc = document,
    state,
    repoId,
    writable = true,
    apiJson,
    refreshCoordinator = defaultExecRefreshCoordinator,
    onStateChange = () => {},
    onCopyText = null,
    onRefreshRepo = null,
    onClose = null,
    onToast = null,
  } = opts;
  const { mk, label } = createDomHelpers(doc);

  const normalizedRepoId = repoId ?? null;
  syncCoordinatorRepo(refreshCoordinator, normalizedRepoId, state);

  drawerHost.hidden = !state.execDrawerOpen;
  if (!state.execDrawerOpen) {
    detachExecDrawerHostHandlers(drawerHost);
    drawerHost.replaceChildren();
    return;
  }

  if (!state.execActionId) state.execActionId = 'artifact_validate';
  const requestedActionId = String(state.execActionId);
  const actionKnown = ALLOWED_DRAWER_ACTION_IDS.includes(requestedActionId);
  if (!actionKnown) state.execActionId = 'artifact_validate';
  const fallbackFromActionId = !actionKnown
    ? requestedActionId
    : (state.execActionFallbackFrom && !ALLOWED_DRAWER_ACTION_IDS.includes(String(state.execActionFallbackFrom))
        ? String(state.execActionFallbackFrom)
        : null);
  if (!Array.isArray(state.execLogs)) state.execLogs = [];

  if (drawerHost?.style) drawerHost.style.zIndex = '130';
  drawerHost.replaceChildren();
  const aside = mk('aside', null, 'st-exec-drawer-panel');
  aside.setAttribute('role', 'dialog');
  aside.setAttribute('aria-label', t('requirements.step_execute_first_round_double_check_drawer'));

  const head = mk('div', null, 'st-exec-drawer-head');
  const titleWrap = mk('div', null, 'st-graph-controls');
  titleWrap.append(
    mk('h2', t('requirements.step_execute_first_round_double_check_drawer'), 'st-wb-h3'),
    createStatusBadgeNode(
      doc,
      state.execStatus === 'running' ? t('requirements.execute') : (state.execStatus === 'succeeded' ? t('requirements.approved_ui_0734') : (state.execStatus === 'failed' ? t('requirements.failed') : t('requirements.pending_confirm'))),
      state.execStatus === 'running' ? 'indigo' : (state.execStatus === 'succeeded' ? 'emerald' : (state.execStatus === 'failed' ? 'rose' : 'zinc')),
      { withDot: true },
    ),
  );
  const closeDrawer = () => {
    if (!state.execDrawerOpen) return;
    const returnKey = state.execReturnCellKey
      || (state.execSliceCode && state.execColId ? `${state.execSliceCode}:${state.execColId}` : '');
    const closeMeta = buildExecCloseMeta(refreshCoordinator, state.execRunId || null);
    state.execDrawerOpen = false;
    detachExecDrawerHostHandlers(drawerHost);
    onStateChange();
    const restoreTriggerFocus = () => {
      if (!returnKey) return;
      const targetBtn = doc?.querySelector?.(`button.st-wb-slice-cell[data-slice-cell="${returnKey}"]`);
      targetBtn?.focus?.({ preventScroll: true });
    };
    restoreTriggerFocus();
    if (typeof onClose === 'function') {
      Promise.resolve(onClose(closeMeta)).finally(restoreTriggerFocus);
    }
  };
  const closeBtn = mk('button', t('requirements.collapse'), 'st-btn st-btn-xs');
  closeBtn.type = 'button';
  closeBtn.id = 'st-exec-drawer-close';
  closeBtn.setAttribute('data-testid', 'exec-drawer-close');
  closeBtn.addEventListener('click', closeDrawer);
  head.append(titleWrap, closeBtn);
  aside.append(head);

  const actionBox = mk('div', null, 'st-wb-field');
  actionBox.append(label(t('requirements.select_controlled_step_command'), 'st-exec-action-select'));
  const sel = mk('select', null, 'st-select');
  sel.id = 'st-exec-action-select';
  for (const act of DRAWER_ACTION_META) {
    const o = mk('option', act.label);
    o.value = act.id;
    if (act.id === state.execActionId) o.selected = true;
    sel.append(o);
  }
  sel.value = state.execActionId;
  sel.addEventListener('change', () => {
    state.execActionId = sel.value;
    state.execHitl = false;
    state.execRemoveOrphans = false;
    state.execIdePrompt = findDrawerIdePrompt(sel.value);
    if (state.execStatus !== 'running') {
      state.execStatus = 'idle';
      state.execRunId = null;
      state.execLogs = [];
      state.execDeterministic = null;
      state.execIndependentReview = null;
      state.execValidationSummary = null;
    }
    onStateChange();
  });
  actionBox.append(sel);
  aside.append(actionBox);
  if (fallbackFromActionId) {
    const fallbackNotice = mk('div', t('requirements.unknown_exec_action_fallback', { action_id: fallbackFromActionId }), 'st-wb-inline-error');
    fallbackNotice.setAttribute('role', 'alert');
    fallbackNotice.setAttribute('data-testid', 'exec-action-fallback-notice');
    aside.append(fallbackNotice);
  }

  let orphanHintEl = null;
  if (state.execActionId === 'version_lock_refresh') {
    const orphanBox = mk('div', null, 'st-wb-field');
    const orphanLabel = mk('label', null, 'st-wb-check-label');
    const orphanChk = mk('input');
    orphanChk.type = 'checkbox';
    orphanChk.id = 'st-exec-remove-orphans';
    orphanChk.setAttribute('data-testid', 'exec-remove-orphans-checkbox');
    orphanChk.checked = Boolean(state.execRemoveOrphans);
    orphanChk.disabled = !writable || state.execStatus === 'running';
    orphanChk.addEventListener('change', () => {
      state.execRemoveOrphans = orphanChk.checked;
      if (orphanChk.checked) {
        orphanHintEl?.remove?.();
        orphanHintEl = null;
      }
    });
    orphanLabel.append(orphanChk, mk('span', t('requirements.sync_clean_delete_node_isolated_version_lock_remove_orphans')));
    orphanBox.append(orphanLabel);
    aside.append(orphanBox);
  }
  if (state.execActionId === 'skill_family_audit') {
    const modeBox = mk('div', null, 'st-wb-field');
    modeBox.append(label(t('requirements.audit_mode'), 'st-exec-audit-mode'));
    const modeSel = mk('select', null, 'st-select');
    modeSel.id = 'st-exec-audit-mode';
    modeSel.setAttribute('data-testid', 'exec-audit-mode-select');
    for (const [val, txt] of [['conformance', t('requirements.spec_audit_conformance')], ['release', t('requirements.publish_audit_release')]]) {
      const o = mk('option', txt);
      o.value = val;
      if ((state.execAuditMode || 'conformance') === val) o.selected = true;
      modeSel.append(o);
    }
    modeSel.addEventListener('change', () => {
      state.execAuditMode = modeSel.value;
    });
    modeBox.append(modeSel);
    aside.append(modeBox);
  }

  const hitlBar = mk('div', null, 'st-wb-hitl-bar');
  const chkWrap = mk('label', null, 'st-wb-check-label');
  const chk = mk('input');
  chk.type = 'checkbox';
  chk.id = 'st-exec-hitl';
  chk.checked = Boolean(state.execHitl);
  chk.disabled = !writable || state.execStatus === 'running';
  chk.addEventListener('change', () => {
    state.execHitl = chk.checked;
    runBtn.disabled = !writable || !state.execHitl || state.execStatus === 'running';
  });
  chkWrap.append(chk, mk('span', t('requirements.confirmed_start_controlled_step_validate_csrf_token')));

  const runBtn = mk('button', state.execStatus === 'running' ? t('requirements.execute_ui_4185') : t('requirements.confirm_execute'), 'st-btn st-btn-primary');
  runBtn.type = 'button';
  runBtn.id = 'st-exec-run-btn';
  runBtn.disabled = !writable || !state.execHitl || state.execStatus === 'running';
  runBtn.addEventListener('click', async () => {
    const currentRunId = `exec-run-${++execRunSeq}`;
    state.execRunId = currentRunId;
    state.execStatus = 'running';
    state.execLogs = [t('requirements.drawer_log_token_requesting')];
    state.execValidationSummary = null;
    state.execDeterministic = { status: 'running', label: t('requirements.validate_running'), detail: '' };
    state.execIndependentReview = { status: 'checking', label: t('requirements.pending_check_independent_review_receipt'), detail: '' };
    onStateChange();
    try {
      const csrf = await apiJson('/api/studio/driver/csrf', { headers: { 'X-Studio-Request': '1' } });
      const started = await apiJson('/api/studio/execution/run', {
        method: 'POST',
        body: JSON.stringify({
          repo: repoId,
          actionId: state.execActionId,
          csrfToken: csrf.token,
          hitlConfirmed: true,
          params: (() => {
            const p = {};
            if (state.execActionId === 'version_lock_refresh' && state.execRemoveOrphans) p.removeOrphans = true;
            if (state.execActionId === 'deps_install_controlled' || state.execActionId === 'docs_site_refresh_lock') p.hitlConfirmed = true;
            if (state.execActionId === 'skill_family_audit') p.auditMode = state.execAuditMode || 'conformance';
            return p;
          })(),
        }),
      });
      state.execJobId = started.jobId;
      state.execIdePrompt = started.idePrompt;
      if (typeof EventSource !== 'undefined') {
        if (state._execSse) { try { state._execSse.close(); } catch {} }
        const parseSseJson = ev => {
          try { return JSON.parse(ev.data || '{}'); } catch { return {}; }
        };
        const es = createResilientEventSource(started.streamUrl, {
          terminalEvents: ['done'],
          events: {
            stdout: ev => {
              const d = parseSseJson(ev);
              if (d.text) state.execLogs.push(d.text);
              onStateChange();
            },
            stderr: ev => {
              const d = parseSseJson(ev);
              if (d.text) state.execLogs.push(`[stderr] ${d.text}`);
              onStateChange();
            },
            dual_check: ev => {
              const d = parseSseJson(ev);
              state.execDeterministic = d.deterministicCheck || state.execDeterministic;
              state.execIndependentReview = d.independentReview || state.execIndependentReview;
              onStateChange();
            },
            done: async ev => {
              const d = parseSseJson(ev);
              state.execStatus = d.status || 'succeeded';
              state.execValidationSummary = d.validationSummary || null;
              state.execDeterministic = d.deterministicCheck || state.execDeterministic;
              state.execIndependentReview = d.independentReview || state.execIndependentReview;
              state._execSse = null;
              onStateChange();
              if (state.execStatus === 'succeeded') {
                onToast?.(t('requirements.drawer_toast_done', { summary: d.summary || t('requirements.drawer_done_fallback') }), { tone: 'emerald' });
                if (state.repoId && normalizedRepoId && state.repoId !== normalizedRepoId) {
                  syncCoordinatorRepo(refreshCoordinator, state.repoId, state);
                  return;
                }
                await refreshCoordinator.triggerRefresh(currentRunId, () => onRefreshRepo?.());
              } else {
                onToast?.(d.summary || t('requirements.step_validate_failed'), { tone: 'warn' });
              }
            },
          },
          onReconnecting: ({ attempt, maxRetries }) => {
            state.execLogs.push(t('requirements.reconnect_attempt_maxretries_in_progress_step_log_n', { attempt: attempt, max_retries: maxRetries }));
            onStateChange();
          },
          onExhausted: () => {
            if (state.execStatus === 'running') state.execStatus = 'failed';
            state._execSse = null;
            onStateChange();
          },
        });
        state._execSse = es;
      }
    } catch (err) {
      state.execStatus = 'failed';
      state.execLogs.push(t('requirements.drawer_error_log', { message: resolveServerMessage(err, 'requirements.drawer_start_failed') }));
      onToast?.(resolveServerMessage(err, 'requirements.drawer_start_failed'), { tone: 'warn' });
      onStateChange();
    }
  });
  hitlBar.append(chkWrap, runBtn);
  aside.append(hitlBar);

  // AI 双检状态卡片
  const dualStrip = mk('div', null, 'st-wb-dual-check');
  const dc1 = mk('div', null, 'st-wb-subcard');
  const d1 = state.execDeterministic || { status: 'pending', label: t('requirements.run'), detail: t('requirements.run_script_graph_validate') };
  dc1.append(
    mk('div', t('requirements.validate'), 'st-muted-xs'),
    createStatusBadgeNode(doc, d1.label, d1.status === 'passed' ? 'emerald' : (d1.status === 'failed' ? 'rose' : (d1.status === 'running' ? 'indigo' : 'zinc')), { withDot: true }),
    mk('div', d1.detail || '', 'st-muted-xs'),
  );
  const dc2 = mk('div', null, 'st-wb-subcard');
  const d2 = state.execIndependentReview || { status: 'pending', label: t('requirements.pending_check'), detail: t('requirements.independent_readonly_review_receipt_execute') };
  dc2.append(
    mk('div', t('requirements.independent_readonly_review_receipt_status'), 'st-muted-xs'),
    createStatusBadgeNode(doc, d2.label, d2.status === 'aligned' ? 'emerald' : (d2.status === 'needs_review' ? 'amber' : 'indigo'), { withDot: true }),
    mk('div', d2.detail || '', 'st-muted-xs'),
  );
  dualStrip.append(dc1, dc2);
  aside.append(dualStrip);

  const logsText = state.execLogs.join('');
  if (
    state.execStatus === 'failed'
    && state.execActionId === 'version_lock_refresh'
    && !state.execRemoveOrphans
    && /orphan_lock/i.test(logsText)
  ) {
    const hintBox = mk(
      'div',
      t('requirements.delete_node_isolated_version_lock_orphan_lock_sync_clean_delete_node_isolated_version_lock'),
      'st-wb-inline-error',
    );
    hintBox.setAttribute('role', 'alert');
    hintBox.setAttribute('data-testid', 'exec-orphan-lock-hint');
    orphanHintEl = hintBox;
    aside.append(hintBox);
  }

  const rawValidationSummary = state.execActionId === 'artifact_validate' && state.execValidationSummary
    && typeof state.execValidationSummary === 'object'
    ? state.execValidationSummary
    : null;
  const validateBlocking = Array.isArray(rawValidationSummary?.blockingIssues)
    ? rawValidationSummary.blockingIssues
    : [];
  const validateWarnings = Array.isArray(rawValidationSummary?.warningGroups)
    ? rawValidationSummary.warningGroups
    : [];
  const validateParseError = rawValidationSummary?.parseError
    ? String(rawValidationSummary.parseError)
    : '';
  const validateStderrText = rawValidationSummary?.stderrText
    ? String(rawValidationSummary.stderrText)
    : '';
  const hasValidateSummary = Boolean(rawValidationSummary && (
    Array.isArray(rawValidationSummary.blockingIssues)
    || Array.isArray(rawValidationSummary.warningGroups)
    || validateParseError
    || validateStderrText
    || Number.isFinite(rawValidationSummary.blockingCount)
    || Number.isFinite(rawValidationSummary.warningCount)
  ));

  if (hasValidateSummary) {
    const summaryBlock = mk('div', null, 'st-wb-subcard');
    summaryBlock.setAttribute('data-testid', 'exec-validate-summary');
    summaryBlock.append(mk('div', t('requirements.structured_validate_result'), 'st-muted-xs'));
    const blockingLines = [];
    for (const issue of validateBlocking) {
      const code = String(issue?.code || 'UNKNOWN');
      const loc = `${issue?.path || 'artifact-graph validate'}:${issue?.line || 1}`;
      const msg = String(issue?.message || '');
      blockingLines.push(`[ERROR] ${code} ${loc} ${msg}`.trim());
    }
    if (validateParseError && !blockingLines.some(line => line.includes(validateParseError))) {
      blockingLines.push(`[ERROR] ARTIFACT_VALIDATE_PARSE_ERROR artifact-graph validate:1 ${validateParseError}`);
    }
    if (validateStderrText && !blockingLines.some(line => line.includes(validateStderrText))) {
      blockingLines.push(`[ERROR] ARTIFACT_VALIDATE_STDERR stderr:1 ${validateStderrText}`);
    }
    if (blockingLines.length > 0) {
      const blockingList = mk('div', null, 'st-wb-field');
      blockingList.setAttribute('data-testid', 'exec-validate-blocking-list');
      blockingList.setAttribute('role', 'alert');
      blockingList.append(mk('div', t('requirements.blocking_error_blockinglines_length_items_default_all_expand', { length: blockingLines.length }), 'st-muted-xs'));
      for (const line of blockingLines) {
        blockingList.append(mk('div', line, 'st-muted-xs st-tabular'));
      }
      summaryBlock.append(blockingList);
    }
    if (validateWarnings.length > 0) {
      const warningFold = mk('details', null, 'st-page-diagnostics-fold');
      warningFold.setAttribute('data-testid', 'exec-validate-warnings-fold');
      const warningTotal = validateWarnings.reduce((sum, group) => sum + (Number(group?.count) || 0), 0)
        || (Number(rawValidationSummary.warningCount) || 0);
      warningFold.append(mk('summary', t('requirements.blocking_warning_total_warningtotal_items_validatewarnings_length_default', { warning_total: warningTotal, length: validateWarnings.length })));
      const warningBody = mk('div', null, 'st-page-diagnostics-body');
      for (const group of validateWarnings) {
        const code = String(group?.code || 'UNKNOWN');
        const count = Number(group?.count) || 0;
        const samples = Array.isArray(group?.samples) ? group.samples : [];
        warningBody.append(mk('div', `${code} ×${count}`, 'st-muted-xs st-tabular'));
        for (const sample of samples) {
          warningBody.append(mk('div', `  ${sample}`, 'st-muted-xs'));
        }
      }
      warningFold.append(warningBody);
      summaryBlock.append(warningFold);
    }
    aside.append(summaryBlock);
  }

  // 实时日志终端
  const logCard = mk('div', null, 'st-wb-log-wrap');
  logCard.append(mk('div', t('requirements.execute_log'), 'st-muted-xs'));
  const pre = mk('pre', state.execLogs.length > 0 ? state.execLogs.join('') : t('requirements.pending_confirm_start_stream_output'), 'st-exec-log');
  const useRawLogFold = Boolean(
    hasValidateSummary
    && !validateParseError
    && rawValidationSummary?.rawTruncated !== true
    && Array.isArray(rawValidationSummary?.blockingIssues)
    && Array.isArray(rawValidationSummary?.warningGroups),
  );
  if (useRawLogFold) {
    const rawLogFold = mk('details', null, 'st-page-diagnostics-fold');
    rawLogFold.setAttribute('data-testid', 'exec-raw-log-fold');
    rawLogFold.append(mk('summary', t('requirements.original_log')));
    rawLogFold.append(pre);
    logCard.append(rawLogFold);
  } else {
    logCard.append(pre);
  }
  aside.append(logCard);

  // 底部协作续接入口（移除旧复制提示词断头路；只读模式给出清晰降级说明）
  const footer = mk('div', null, 'st-wb-action-bar');
  const fallbackPrompt = findDrawerIdePrompt(state.execActionId)
    || t('requirements.current_repo_execute_managed_validate_revision');
  if (writable) {
    const sendSessionBtn = mk('button', t('requirements.collab_session_continue_places'), 'st-btn');
    sendSessionBtn.type = 'button';
    sendSessionBtn.id = 'st-exec-open-session-btn';
    sendSessionBtn.setAttribute('data-dispatch', 'exec');
    sendSessionBtn.addEventListener('click', () => {
      const closeMeta = buildExecCloseMeta(refreshCoordinator, state.execRunId || null);
      state.execDrawerOpen = false;
      onStateChange();
      const targetWin = doc?.defaultView || (typeof window !== 'undefined' ? window : globalThis);
      if (typeof targetWin?.dispatchEvent === 'function') {
        const EvCtor = targetWin.CustomEvent || globalThis.CustomEvent;
        if (typeof EvCtor === 'function') {
          targetWin.dispatchEvent(new EvCtor('studio:open-anchor-session', {
            detail: {
              dispatchTier: 'exec',
              prompt: state.execIdePrompt || fallbackPrompt,
              title: t('requirements.exec_drawer_collab_revision'),
            },
          }));
        }
      }
      onClose?.(closeMeta);
    });
    footer.append(sendSessionBtn);
  } else {
    footer.append(mk('span', t('requirements.current_places_readonly_mode_readonly_log_remove_readonly_agent_execute_revision'), 'st-muted-xs'));
  }
  aside.append(footer);

  drawerHost.append(aside);
  bindExecDrawerCloseHandlers(drawerHost, closeDrawer, doc);
  try {
    sel.focus?.();
  } catch {}
}
