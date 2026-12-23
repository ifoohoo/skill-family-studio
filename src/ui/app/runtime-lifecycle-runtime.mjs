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
// 运行态总面板协调：聚合任务树、智能体会话编队、防伪轨迹核验、试跑沙箱与底层诊断。

import { t, resolveServerMessage } from '../../i18n.mjs';
import { mountFleetMonitor } from '../fleet-ui.mjs';
import {
  mountSampleTrialPanel,
  mountStbReconciliationPanel,
} from '../stb-ui.mjs';
import { GLOSSARY, infoTrigger } from '../tooltips.mjs';
import { createStatusDotNode } from '../tri-shell-state.mjs';
import {
  appActions,
  el,
  formatDurationMs,
  runtimeRefs,
  state,
  stopLockTicker,
} from './state-and-dom.mjs';
import {
  apiJson,
  apiJsonWithSilentCsrf,
  showStudioToast,
} from './api-and-feedback.mjs';
import {
  collectUniqueScopedLocks,
  openRegisterRuntimeModal,
} from './runtime-lifecycle-widgets.mjs';
import { renderTaskTreeView } from './runtime-lifecycle-tasks.mjs';
import {
  renderDiagnosticsView,
  renderRuntimeScopeToolbar,
} from './runtime-lifecycle-diagnostics.mjs';

let runtimeLoadSeq = 0;

export async function renderRuntimePanel({ forceRefresh = true } = {}) {
  stopLockTicker();
  const host = document.getElementById('st-panel-runtime');
  const mySeq = ++runtimeLoadSeq;
  if (!state.runtime) {
    host.replaceChildren(el('p', t('common.in_progress_foundation_runtime_session_fleet'), 'st-muted-xs'));
  }
  if (forceRefresh || !state.runtime || state.runtimeRepoId !== state.repoId) {
    try {
      const [rtRes, fleetRes, stbRes, trialsRes] = await Promise.all([
        apiJson(`/api/studio/runtime?repo=${encodeURIComponent(state.repoId || '')}`),
        apiJson('/api/studio/fleet').catch(() => null),
        apiJson('/api/studio/stb').catch(() => null),
        apiJson('/api/studio/trials').catch(() => null),
      ]);
      if (mySeq !== runtimeLoadSeq) return;
      state.runtime = rtRes;
      state.runtimeRepoId = state.repoId;
      if (fleetRes) state.fleet = fleetRes;
      if (stbRes) state.stb = stbRes;
      if (trialsRes) state.trials = trialsRes;
    } catch (err) {
      if (mySeq !== runtimeLoadSeq) return;
      host.replaceChildren(el('p', t('common.read_runtime_failed_err_message', { message: resolveServerMessage(err?.payload || err, '') }), 'st-muted-xs'));
      return;
    }
  }

  const paintRuntimeView = () => {
    stopLockTicker();
    host.replaceChildren();
    const rt = state.runtime;
    if (!rt) return;
    const curRepo = state.repos.find(r => r.id === state.repoId);
    const allTargets = rt.targets || [];
    const repoTargets = state.repoId
      ? allTargets.filter(t => t.repoId === state.repoId || t.isSandbox)
      : allTargets;
    const scopeBaseTargets = state.rtScope === 'repo' ? repoTargets : allTargets;
    if (state.rtSelectedTargetId !== '__all__' && !scopeBaseTargets.some(t => t.id === state.rtSelectedTargetId)) {
      state.rtSelectedTargetId = '__all__';
    }
    const scopedTargets = state.rtSelectedTargetId === '__all__'
      ? scopeBaseTargets
      : scopeBaseTargets.filter(t => t.id === state.rtSelectedTargetId);

    const sLocks = collectUniqueScopedLocks(scopedTargets);
    const sActiveLocks = sLocks.filter(l => l.isActive);
    const sWarnCount = sActiveLocks.filter(l => l.isStaleWarning).length
      + scopedTargets.filter(t => t.stateStore?.integrity === 'CHAIN_BROKEN').length
      + scopedTargets.flatMap(t => t.processes || []).filter(p => p.processStatus === 'TIMED_OUT').length;
    const fleetFamCount = state.fleet?.families?.length ?? 0;
    const stbRedCount = state.stb?.kpi?.redCardCount ?? 0;
    const stbTotalCount = state.stb?.kpi?.totalBundles ?? 0;
    const trialCount = state.trials?.recentTrials?.length ?? 0;

    const runSampleTrialWithGuard = async ({ presetId, subjectId, promptText }, triggerBtn) => {
      if (!state.writable) {
        showStudioToast(t('common.current_place_readonly_mode_readonly_none_start_minimal_sample_trial_run_sandbox'), { tone: 'warn' });
        return;
      }
      const prevTxt = triggerBtn?.textContent;
      if (triggerBtn) { triggerBtn.disabled = true; triggerBtn.textContent = t('common.isolated_sandbox_trial_run_reconcile'); }
      try {
        const csrf = await apiJson('/api/studio/driver/csrf', {
          headers: { 'X-Studio-Request': '1' },
        });
        const res = await apiJson('/api/studio/driver/run-trial', {
          method: 'POST',
          body: JSON.stringify({
            presetId,
            subjectId,
            promptText,
            hitlConfirmed: true,
            csrfToken: csrf.token,
          }),
        });
        if (res.trial?.trialId) state.rtSelectedTrialId = res.trial.trialId;
        if (res.stbEntry?.id) state.rtSelectedStbId = res.stbEntry.id;
        showStudioToast(
          res.trial?.suspectedFabrication
            ? t('common.trial_run_fabrication_done_red_card_res_trial_bundleid', { bundle_id: res.trial.bundleId })
            : t('common.isolated_sandbox_minimal_sample_trial_run_done_res_trial_bundleid', { bundle_id: res.trial?.bundleId || '' }),
          { tone: res.trial?.suspectedFabrication ? 'warn' : 'emerald' },
        );
        renderRuntimePanel({ forceRefresh: true });
      } catch (err) {
        showStudioToast(t('common.minimal_sample_trial_run_failed_err_message', { message: resolveServerMessage(err?.payload || err, '') }), { tone: 'error' });
      } finally {
        if (triggerBtn) { triggerBtn.disabled = !state.writable; triggerBtn.textContent = prevTxt || t('common.isolated_sandbox_start_minimal_sample_trial_run'); }
      }
    };

    const runLiveStbDemoWithHitl = async (mode, triggerBtn) => {
      if (!state.writable) {
        showStudioToast(t('common.current_place_readonly_mode_readonly_none_start_execute_driver_drill'), { tone: 'warn' });
        return;
      }
      const label = mode === 'clean' ? t('common.passed_trace') : t('common.fabrication_done_intercept_drill');
      const confirmed = window.confirm(
        t('common.manual_confirm_n_local_isolated_sandbox_start_execute_driver_child_process_execute_label_anticounterfeit_audit', { label: label }),
      );
      if (!confirmed) return;
      const prevTxt = triggerBtn?.textContent;
      if (triggerBtn) { triggerBtn.disabled = true; triggerBtn.textContent = t('common.sandbox_execute_reconcile'); }
      try {
        const csrf = await apiJson('/api/studio/driver/csrf', {
          headers: { 'X-Studio-Request': '1' },
        });
        const res = await apiJson('/api/studio/driver/run-demo', {
          method: 'POST',
          body: JSON.stringify({
            mode,
            hitlConfirmed: true,
            csrfToken: csrf.token,
          }),
        });
        if (res.entry?.id) state.rtSelectedStbId = res.entry.id;
        showStudioToast(
          res.entry?.suspectedFabrication
            ? t('common.fabrication_done_red_card_res_entry_bundleid', { bundle_id: res.entry.bundleId })
            : t('common.sandbox_trace_reconcile_passed_res_entry_bundleid', { bundle_id: res.entry?.bundleId || '' }),
          { tone: res.entry?.suspectedFabrication ? 'warn' : 'emerald' },
        );
        renderRuntimePanel({ forceRefresh: true });
      } catch (err) {
        showStudioToast(t('common.execute_driver_drill_failed_err_message', { message: resolveServerMessage(err?.payload || err, '') }), { tone: 'error' });
      } finally {
        if (triggerBtn) { triggerBtn.disabled = !state.writable; triggerBtn.textContent = prevTxt || t('common.drill'); }
      }
    };

    const runSandboxWithGuard = async triggerBtn => {
      const prevTxt = triggerBtn?.textContent;
      if (triggerBtn) { triggerBtn.disabled = true; triggerBtn.textContent = t('common.drill_ui_0897'); }
      try {
        await apiJsonWithSilentCsrf('/api/studio/runtime/sandbox', {});
        showStudioToast(t('common.generated_isolated_sandbox_drill_data_task_tree_session_fleet_lock'), { tone: 'emerald' });
        renderRuntimePanel({ forceRefresh: true });
      } catch (err) {
        showStudioToast(t('common.start_sandbox_drill_failed_err_message', { message: resolveServerMessage(err?.payload || err, '') }), { tone: 'error' });
      } finally {
        if (triggerBtn) { triggerBtn.disabled = !state.writable; triggerBtn.textContent = prevTxt || t('common.run_isolated_sandbox_drill'); }
      }
    };

    const releaseSandboxWithGuard = async triggerBtn => {
      if (triggerBtn) triggerBtn.disabled = true;
      try {
        await apiJsonWithSilentCsrf('/api/studio/runtime/sandbox/release', {});
        showStudioToast(t('common.release_sandbox_lock'), { tone: 'emerald' });
        renderRuntimePanel({ forceRefresh: true });
      } catch (err) {
        showStudioToast(t('common.release_sandbox_lock_failed_err_message', { message: resolveServerMessage(err?.payload || err, '') }), { tone: 'error' });
      } finally {
        if (triggerBtn) triggerBtn.disabled = !state.writable;
      }
    };

    const handleEditTarget = target => {
      if (!state.writable) {
        showStudioToast(t('common.current_place_readonly_mode_readonly_none_edit_log_source'), { tone: 'warn' });
        return;
      }
      openRegisterRuntimeModal(() => renderRuntimePanel({ forceRefresh: true }), target);
    };

    const handleRemoveTarget = async target => {
      if (!state.writable) {
        showStudioToast(t('common.current_place_readonly_mode_readonly_none_remove_log_source'), { tone: 'warn' });
        return;
      }
      try {
        await apiJsonWithSilentCsrf('/api/studio/runtime/unregister', { id: target.id });
        if (state.rtSelectedTargetId === target.id) state.rtSelectedTargetId = '__all__';
        showStudioToast(t('common.removed_custom_log_source_target_id', { id: target.id }), { tone: 'emerald' });
        renderRuntimePanel({ forceRefresh: true });
      } catch (err) {
        showStudioToast(t('common.remove_runtime_source_failed_err_message', { message: resolveServerMessage(err?.payload || err, '') }), { tone: 'error' });
      }
    };

    const allPlans = rt.plans || [];
    const scopedPlansCount = allPlans.filter(p => {
      if (state.rtSelectedTargetId !== '__all__' && p.targetId !== state.rtSelectedTargetId) return false;
      if (state.rtScope === 'repo' && p.repoId !== state.repoId && !p.isSandbox) return false;
      return true;
    }).length;
    const isTasksEmptyState = state.rtView === 'tasks' && scopedPlansCount === 0;
    const isFleetEmptyState = state.rtView === 'fleet' && fleetFamCount === 0;
    const hideDuplicateSandboxCta = isTasksEmptyState || isFleetEmptyState;

    // 紧凑双层头卡（第 1 层：子页签切换 + SSE + 按需非重复沙箱动作；第 2 层：聚焦范围与运行源）
    const headerShell = el('div', null, 'st-card st-rt-header-card');
    const topNavRow = el('div', null, 'st-rt-subtabs-head');
    const subBar = el('div', null, 'st-graph-controls');
    for (const [vk, dotTone, vl, tipKey] of [
      ['tasks', null, t('common.task_advance_tree'), 'rt:view:tasks'],
      ['fleet', null, t('common.agent_session_fleet_fleetfamcount', { fleet_fam_count: fleetFamCount }), 'rt:view:fleet'],
      ['stb', stbRedCount > 0 ? 'rose' : null, stbRedCount > 0 ? t('common.runtime_session_trace_verify_red_cards', { count: stbRedCount }) : t('common.runtime_session_trace_verify_total', { count: stbTotalCount }), 'rt:view:stb'],
      ['trial', null, t('common.minimal_sample_trial_run_trialcount', { trial_count: trialCount }), 'rt:view:trial'],
      ['diag', sWarnCount > 0 ? 'amber' : 'emerald', sWarnCount > 0 ? t('common.runtime_pipeline_anomaly_warn', { count: sWarnCount }) : t('common.runtime_pipeline_anomaly_ok'), 'rt:view:diag'],
    ]) {
      const b = el('button', null, `st-btn${state.rtView === vk ? ' is-active' : ''}`);
      b.type = 'button';
      if (tipKey && GLOSSARY[tipKey]?.short) b.title = GLOSSARY[tipKey].short;
      if (dotTone) b.append(createStatusDotNode(document, dotTone));
      b.append(el('span', vl));
      b.addEventListener('click', () => { state.rtView = vk; paintRuntimeView(); });
      subBar.append(b);
    }

    const rightBar = el('div', null, 'st-graph-controls');
    const ssePill = el('span', null, 'st-live-pill');
    ssePill.append(el('span', null, 'st-live-dot'), el('span', state.rtSseStatus === 'connected' ? t('common.syncing') : t('common.reconnect')));

    const sbxBtn = el('button', t('common.run_isolated_sandbox_drill'), appActions.isCleanShellActive() ? 'st-btn' : 'st-btn st-btn-primary');
    sbxBtn.type = 'button';
    sbxBtn.disabled = !state.writable;
    sbxBtn.hidden = hideDuplicateSandboxCta;
    sbxBtn.addEventListener('click', () => runSandboxWithGuard(sbxBtn));

    rightBar.append(ssePill, sbxBtn);
    if (rt.hasActiveSandboxLock) {
      const relBtn = el('button', t('common.release_sandbox_lock_ui_0914'), 'st-btn st-btn-amber');
      relBtn.type = 'button';
      relBtn.disabled = !state.writable;
      relBtn.addEventListener('click', () => releaseSandboxWithGuard(relBtn));
      rightBar.append(relBtn);
    }
    topNavRow.append(subBar, rightBar);
    headerShell.append(topNavRow);

    if (state.rtView === 'tasks' || state.rtView === 'diag') {
      renderRuntimeScopeToolbar(headerShell, {
        curRepo,
        repoTargets,
        allTargets,
        scopeBaseTargets,
        hideMountCta: isTasksEmptyState,
        returnRepo: state.rtReturnRepo,
        onReturnRepo: () => {
          const prevId = state.rtReturnRepo?.id;
          state.rtReturnRepo = null;
          state.rtScope = 'repo';
          state.rtSelectedTargetId = '__all__';
          if (prevId) appActions.selectRepo(prevId);
        },
        onEditTarget: handleEditTarget,
        onRemoveTarget: handleRemoveTarget,
        onPaintSync: paintRuntimeView,
        onMountSync: () => renderRuntimePanel({ forceRefresh: true }),
        onFallbackRefresh: opts => renderRuntimePanel(opts),
      });
    }
    host.append(headerShell);

    const viewHost = el('div');
    host.append(viewHost);

    const lockWarnMs = rt.kpi?.lockWarnMs || 30000;
    if (state.rtView === 'tasks') {
      renderTaskTreeView(viewHost, scopedTargets, {
        plans: allPlans,
        workspaceSummary: rt.workspaceSummary || null,
        curRepo,
        fleetFamCount,
        onGoFleet: () => { state.rtView = 'fleet'; paintRuntimeView(); },
        onScopeWorkspace: paintRuntimeView,
        onJumpRepo: nextRepoId => appActions.selectRepo(nextRepoId),
        onRunSandbox: runSandboxWithGuard,
        onMountSource: () => openRegisterRuntimeModal(() => renderRuntimePanel({ forceRefresh: true })),
        onFallbackRefresh: opts => renderRuntimePanel(opts),
      });
    } else if (state.rtView === 'fleet') {
      const paintFleet = () => {
        mountFleetMonitor(viewHost, {
          fleetData: state.fleet,
          state,
          doc: document,
          infoTrigger,
          onStateChange: paintFleet,
          onRefresh: async () => {
            state.fleet = await apiJson('/api/studio/fleet').catch(() => state.fleet);
            paintRuntimeView();
          },
          onRunSandbox: () => runSandboxWithGuard(sbxBtn),
        });
      };
      paintFleet();
    } else if (state.rtView === 'stb') {
      const paintStb = () => {
        mountStbReconciliationPanel(viewHost, {
          stbData: state.stb,
          state,
          doc: document,
          writable: state.writable,
          onSelectEntry: () => paintStb(),
          onRunLiveDemo: (mode, btn) => runLiveStbDemoWithHitl(mode, btn),
        });
      };
      paintStb();
    } else if (state.rtView === 'trial') {
      mountSampleTrialPanel(viewHost, {
        trialsData: state.trials,
        state,
        doc: document,
        writable: state.writable,
        onRunTrial: (params, btn) => runSampleTrialWithGuard(params, btn),
        onOpenStbTrace: stbEntryId => {
          state.rtSelectedStbId = stbEntryId;
          state.rtView = 'stb';
          paintRuntimeView();
        },
      });
    } else {
      renderDiagnosticsView(viewHost, scopedTargets, lockWarnMs, {
        onEditTarget: handleEditTarget,
        onRemoveTarget: handleRemoveTarget,
        onReleaseSandboxLock: releaseSandboxWithGuard,
      });
    }

    if (sActiveLocks.length > 0 && state.tab === 'runtime' && state.rtView === 'diag') {
      runtimeRefs.lockTickTimer = setInterval(() => {
        if (state.tab !== 'runtime' || state.rtView !== 'diag') { stopLockTicker(); return; }
        const nodes = host.querySelectorAll('[data-lock-acquired-at]');
        const now = Date.now();
        for (const n of nodes) {
          const ts = Date.parse(n.dataset.lockAcquiredAt || '');
          if (!Number.isFinite(ts)) continue;
          const ageMs = Math.max(0, now - ts);
          n.textContent = t('common.lock_formatdurationms_agems', { format_duration_ms: formatDurationMs(ageMs) });
        }
      }, 1000);
    }
  };

  paintRuntimeView();
}
