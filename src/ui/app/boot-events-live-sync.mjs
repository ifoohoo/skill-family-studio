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
// 跨标签页同步与 SSE 事件流订阅

import { resolveServerMessage, t } from '../../i18n.mjs';
import {
  createResilientEventSource,
  createStudioTabSync,
} from '../tri-shell-state.mjs';
import {
  appActions,
  state,
} from './state-and-dom.mjs';
import {
  apiJson,
  apiJsonWithSilentCsrf,
  showStudioToast,
} from './api-and-feedback.mjs';
import { invalidateRepoRequirementsCache } from '../clean-shell/state-and-tree.mjs';

function parseSseEventPayload(ev) {
  if (!ev) return null;
  try {
    const raw = typeof ev === 'object' && 'data' in ev ? ev.data : ev;
    if (typeof raw === 'string') return JSON.parse(raw);
    return raw && typeof raw === 'object' ? raw : null;
  } catch {
    return null;
  }
}

function isExplicitOtherRepoEvent(eventRepoId) {
  if (!eventRepoId || !state.repoId) return false;
  const repos = Array.isArray(state.repos) ? state.repos : [];
  const curRepo = repos.find(r => r && (r.id === state.repoId || r.name === state.repoId)) || null;
  if (
    eventRepoId === state.repoId
    || (curRepo && (eventRepoId === curRepo.id || eventRepoId === curRepo.name || eventRepoId === curRepo.displayName))
  ) {
    return false;
  }
  if (repos.length === 1) return false;
  if (repos.length > 1) {
    return repos.some(r => r && r !== curRepo && (r.id === eventRepoId || r.name === eventRepoId));
  }
  // repos 为空：若已加载完真实生态（单仓/零仓启动）不误判为他仓；仅在单测未加载 repos 夹具中按严格 repoId 区分
  return !state._reposLoaded;
}

export function handleRuntimeChangeSseEvent(ev, { scheduleLegacyRuntimeRefresh = null } = {}) {
  state.rtSseStatus = 'connected';
  const payload = parseSseEventPayload(ev);
  const eventRepoId = typeof payload?.repoId === 'string' ? payload.repoId.trim() : '';
  if (isExplicitOtherRepoEvent(eventRepoId)) {
    state.dirtyRepos = state.dirtyRepos || {};
    state.dirtyRepos[eventRepoId] = true;
    const cs = state._cleanShell;
    if (cs?.tests?.statusByRepo) delete cs.tests.statusByRepo[eventRepoId];
    invalidateRepoRequirementsCache(state, eventRepoId);
    if (cs?.requirements?.dataByRepo) delete cs.requirements.dataByRepo[eventRepoId];
    if (state.realOrchestrationByRepo) delete state.realOrchestrationByRepo[eventRepoId];
    return { handled: 'dirty_other_repo', repoId: eventRepoId };
  }
  if (appActions.isCleanShellActive?.()) {
    invalidateRepoRequirementsCache(state, eventRepoId || state.repoId);
    if (state.repoId) void appActions.loadStudioSessionsForRepo?.(state.repoId, { force: true });
    appActions.scheduleCleanSseRefresh?.({
      refresh: true,
      includeOrch: state.cleanTab === 'orchestration',
      includeEnv: true,
    });
    return { handled: 'clean_refresh', repoId: eventRepoId || state.repoId || null };
  }
  if (state.tab === 'runtime' && typeof scheduleLegacyRuntimeRefresh === 'function') {
    scheduleLegacyRuntimeRefresh();
    return { handled: 'legacy_runtime_refresh', repoId: eventRepoId || state.repoId || null };
  }
  return { handled: 'noop', repoId: eventRepoId || null };
}

export async function handleCatalogChangeSseEvent(ev) {
  const payload = parseSseEventPayload(ev);
  const eventRepoId = typeof payload?.repoId === 'string' ? payload.repoId.trim() : '';
  invalidateRepoRequirementsCache(state, eventRepoId || state.repoId);
  const rqState = state._cleanShell?.requirements || null;
  if (rqState) {
    rqState.inboxNeedsRefreshByRepo = rqState.inboxNeedsRefreshByRepo || {};
    if (eventRepoId) rqState.inboxNeedsRefreshByRepo[eventRepoId] = true;
    else if (state.repoId) rqState.inboxNeedsRefreshByRepo[state.repoId] = true;
  }
  const isOtherRepo = isExplicitOtherRepoEvent(eventRepoId);
  if (rqState && state.repoId && !isOtherRepo && rqState.inboxPanelOpenByRepo?.[state.repoId]) {
    rqState.inboxRefreshByRepo?.[state.repoId]?.({ force: true });
  }
  state.docCache?.clear?.();
  state.wbRemediation = null;
  if (appActions.isCleanShellActive?.()) {
    appActions.scheduleCleanSseRefresh?.({ refresh: true, includeOrch: true, includeEnv: true, updateSidebar: true });
    return;
  }
  const repoSuffix = state.repoId ? `&repo=${encodeURIComponent(state.repoId)}` : '';
  const fresh = await apiJson(`/api/studio/state?refresh=1${repoSuffix}`);
  state.lifecycleSummary = fresh.lifecycle || state.lifecycleSummary;
  if (typeof fresh.ownsLifecycleMatrix === 'boolean') {
    appActions.syncRepoLifecycleOwnership(state.repoId, fresh.ownsLifecycleMatrix);
  }
  state.lifecycleData = null;
  appActions.syncLifecycleTabVisibility();
  await appActions.applyEcosystemUpdate(fresh.ecosystem);
}

export function handleReviewRunUpdatedSseEvent(ev) {
  const payload = parseSseEventPayload(ev);
  const repoId = payload?.repoId || payload?.run?.repoId || null;
  if (!repoId) return;
  state.activeReviewRunByRepo = state.activeReviewRunByRepo || {};
  state.activeReviewRunByRepo[repoId] = payload.run || null;
  if (isExplicitOtherRepoEvent(repoId)) return;
  appActions.updateTopbarSummary?.();
  const inClean = Boolean(appActions.isCleanShellActive?.());
  const inReviewView = inClean ? (state.cleanTab === 'requirements' || state.cleanTab === 'graph') : state.tab === 'review';
  const runStatus = String(payload?.run?.status || payload?.status || '');
  const isSettledStatus = ['awaiting_confirmation', 'archived', 'failed', 'cancelled'].includes(runStatus);
  if (inClean) {
    appActions.syncCleanModuleTabs?.();
    if (inReviewView || isSettledStatus) {
      appActions.scheduleCleanSseRefresh?.({ refresh: runStatus === 'archived' });
    }
    return;
  }
  if (inReviewView && typeof appActions.renderActiveTab === 'function') {
    appActions.renderActiveTab();
  }
}

export function setupStudioLiveSync() {
  try {
    if (state._tabSync) state._tabSync.close();
    let tabSyncCount = 0;
    state._tabSync = createStudioTabSync({
      onRemoteMessage: async msg => {
        if (msg.type === 'review-mutated' && msg.repoId && state.repoId && msg.repoId !== state.repoId) {
          return;
        }
        tabSyncCount += 1;
        if (document.body) {
          document.body.dataset.studioTabSyncCount = String(tabSyncCount);
          document.body.dataset.studioLastTabSyncType = String(msg.type || 'unknown');
        }
        const activeSlice = appActions.getActiveWizardSlice();
        const hasUnsavedReviewDraft = state.drafts instanceof Map && state.drafts.size > 0;
        const hasUnsavedComposer = Boolean(
          String(state.focusChatInput || '').trim()
          || String(state._cleanShell?.dialogue?.composerText || '').trim()
          || String(activeSlice?.pauseSupplementDraft || '').trim()
          || activeSlice?.draftDirty,
        );
        const hasConflict = msg.type === 'review-mutated' ? hasUnsavedReviewDraft : hasUnsavedComposer;
        if (hasConflict) {
          if (document.body) document.body.dataset.studioTabConflict = '1';
          showStudioToast(t('shell.tab_save_retained_current_unsaved_draft_check'), { tone: 'warn', durationMs: 5500 });
          return;
        }
        if (document.body?.dataset?.studioTabConflict) {
          delete document.body.dataset.studioTabConflict;
        }
        if (msg.type === 'review-mutated') {
          if (appActions.isCleanShellActive()) {
            appActions.scheduleCleanSseRefresh({ refresh: true });
          } else {
            const fresh = await apiJson('/api/studio/state').catch(() => null);
            if (fresh) {
              state.decisions = fresh.decisions || {};
              state.annotations = fresh.annotations || [];
              appActions.updateTopbarSummary();
              appActions.renderActiveTab();
            }
          }
          showStudioToast(t('shell.synced_tab_review'), { tone: 'zinc', durationMs: 2500 });
          return;
        }
        if (msg.type === 'ui-state-saved') {
          const freshUi = await apiJson('/api/studio/ui-state').catch(() => null);
          const nextUi = freshUi?.uiState || (freshUi?.schemaVersion === 2 ? freshUi : null);
          if (freshUi && freshUi.ok !== false && nextUi && typeof nextUi === 'object') {
            state.navState = { ...(state.navState || {}), ...nextUi };
            if (appActions.isCleanShellActive()) {
              appActions.syncFirstRunOnboardingBar();
              appActions.renderTriShellTopbar();
              appActions.renderEnvPill();
            } else {
              appActions.renderTriView();
            }
          }
          showStudioToast(t('shell.synced_tab_save_workbench_status'), { tone: 'zinc', durationMs: 2500 });
        }
      },
    });
  } catch {}

  let rtRefreshTimer = null;
  const scheduleLegacyRuntimeRefresh = () => {
    if (rtRefreshTimer) clearTimeout(rtRefreshTimer);
    rtRefreshTimer = setTimeout(() => {
      rtRefreshTimer = null;
      appActions.renderRuntimePanel();
    }, 200);
  };
  try {
    createResilientEventSource('/api/studio/events', {
      terminalEvents: [],
      backoffMs: [500, 1500, 3000, 5000, 8000],
      maxRetries: 5,
      maxTotalRetries: 30,
      events: {
        connected: () => { state.rtSseStatus = 'connected'; },
        'review-change': async () => {
          if (state._lastLocalReviewMutationAt && (Date.now() - state._lastLocalReviewMutationAt) < 2000) {
            return;
          }
          if (appActions.isCleanShellActive()) {
            appActions.scheduleCleanSseRefresh({ refresh: false });
            return;
          }
          const fresh = await apiJson('/api/studio/state');
          state.decisions = fresh.decisions || {};
          state.annotations = fresh.annotations || [];
          appActions.updateTopbarSummary();
        },
        'catalog-change': ev => handleCatalogChangeSseEvent(ev),
        'runtime-change': ev => handleRuntimeChangeSseEvent(ev, { scheduleLegacyRuntimeRefresh }),
        'repo_changed': ev => handleRuntimeChangeSseEvent(ev, { scheduleLegacyRuntimeRefresh }),
        'review-run-updated': ev => handleReviewRunUpdatedSseEvent(ev),
      },
      onReconnecting: () => { state.rtSseStatus = 'reconnecting'; },
      onReconnected: () => { state.rtSseStatus = 'connected'; },
      onExhausted: () => { state.rtSseStatus = 'disconnected'; },
    });
  } catch {}

  setupRuntimeFreshnessMonitor();
}

export function setupRuntimeFreshnessMonitor() {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  const restartBtn = document.getElementById('topbarRuntimeRestartBtn');
  const staleBadge = document.getElementById('topbarRuntimeStaleBadge');
  if (!restartBtn && !staleBadge) return;

  const updateRestartBtnLabel = info => {
    if (!restartBtn) return;
    const narrow = window.innerWidth < 1440;
    restartBtn.textContent = narrow ? t('shell.restart_boot_events_live_sync') : t('shell.restart');
    const changedCnt = Number(info?.changedCount || 0);
    restartBtn.title = t('shell.workbench_source_update_changedcnt_count_file_changes_security_graceful_restart_load', { changed_cnt: changedCnt });
  };
  const updateStaleBadgeLabel = info => {
    if (!staleBadge) return;
    const changedCnt = Number(info?.changedCount || 0);
    staleBadge.textContent = t('shell.source_updated_count_please_restart', { changed_cnt: changedCnt });
    staleBadge.title = t('shell.source_updated_restart_required_hint', { changed_cnt: changedCnt });
  };

  let latestFreshness = null;
  let restarting = false;

  const checkHealthFreshness = async () => {
    if (restarting || document.hidden) return;
    const h = await apiJson('/api/health').catch(() => null);
    const rf = h?.runtimeFreshness || null;
    latestFreshness = rf;
    state.runtimeFreshness = rf;
    if (h && Object.hasOwn(h, 'guardHealth')) state.guardHealth = h.guardHealth;
    const isColleague = appActions.isCleanReadOnlyConsumer?.();
    if (!isColleague && typeof appActions.renderTopbarHealthLight === 'function') {
      appActions.renderTopbarHealthLight();
    }
    const showRestart = Boolean(rf?.stale && rf?.canRestart && !isColleague);
    const showStaleBadge = Boolean(rf?.stale && !rf?.canRestart && !isColleague);
    if (restartBtn) {
      restartBtn.hidden = !showRestart;
      if (showRestart) updateRestartBtnLabel(rf);
    }
    if (staleBadge) {
      staleBadge.hidden = !showStaleBadge;
      if (showStaleBadge) updateStaleBadgeLabel(rf);
    }
  };

  if (staleBadge && !staleBadge.dataset.boundFreshness) {
    staleBadge.dataset.boundFreshness = '1';
    staleBadge.addEventListener('click', async () => {
      const rootVal = state.activeRoot || '.';
      const portVal = (typeof location !== 'undefined' && location.port) ? location.port : '57630';
      const cmd = `skill-family-studio serve --root "${rootVal}" --port ${portVal}`;
      try {
        await navigator.clipboard?.writeText(cmd);
        showStudioToast(t('shell.copied_manual_restart_command'), { tone: 'emerald' });
      } catch {
        showStudioToast(cmd, { tone: 'warn' });
      }
    });
  }

  if (restartBtn && !restartBtn.dataset.boundFreshness) {
    restartBtn.dataset.boundFreshness = '1';
    window.addEventListener('resize', () => {
      if (!latestFreshness) return;
      if (restartBtn && !restartBtn.hidden) updateRestartBtnLabel(latestFreshness);
      if (staleBadge && !staleBadge.hidden) updateStaleBadgeLabel(latestFreshness);
    });
    const showRecoveryNotice = (portVal, rootVal) => {
      const existing = document.getElementById('st-restart-recovery-banner');
      if (existing) existing.remove();
      const banner = document.createElement('div');
      banner.id = 'st-restart-recovery-banner';
      banner.className = 'st-notice-banner is-warn';
      banner.setAttribute('data-testid', 'runtime-restart-timeout-banner');
      const cmd = `skill-family-studio serve --root "${rootVal || '.'}" --port ${portVal || location.port || 57630}`;
      const txt = document.createElement('span');
      txt.textContent = t('shell.restart_timeout_15_manual_terminal_run_cmd', { cmd: cmd });
      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'st-btn st-btn-xs';
      retryBtn.textContent = t('shell.connect');
      retryBtn.addEventListener('click', async () => {
        const h = await apiJson('/api/health').catch(() => null);
        if (h?.ok) {
          location.reload();
        } else {
          showStudioToast(t('shell.undetected_row_restore_command'), { tone: 'warn' });
        }
      });
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'st-btn st-btn-xs';
      copyBtn.textContent = t('shell.copy_restart_command');
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard?.writeText(cmd);
          showStudioToast(t('shell.copied_manual_restart_command'), { tone: 'emerald' });
        } catch {}
      });
      banner.append(txt, retryBtn, copyBtn);
      document.getElementById('cleanShellHost')?.prepend(banner);
    };

    const pollUntilRestarted = async (prevPid, prevDigest, portVal, rootVal) => {
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 500));
        const h = await apiJson('/api/health').catch(() => null);
        if (h?.ok && ((prevPid && h.pid && h.pid !== prevPid) || (prevDigest && h.runtimeFreshness?.bootDigest && h.runtimeFreshness.bootDigest !== prevDigest))) {
          showStudioToast(t('shell.graceful_switch_workbench_version_in_progress_refresh_page'), { tone: 'emerald' });
          setTimeout(() => location.reload(), 200);
          return;
        }
      }
      restarting = false;
      restartBtn.disabled = false;
      if (latestFreshness) updateRestartBtnLabel(latestFreshness);
      showRecoveryNotice(portVal, rootVal);
    };

    restartBtn.addEventListener('click', async () => {
      if (restarting) return;
      const ok = typeof window.confirm === 'function'
        ? window.confirm(t('shell.confirm_graceful_restart_current_workbench_load_code_restart_reconnect_2'))
        : true;
      if (!ok) return;
      restarting = true;
      restartBtn.disabled = true;
      restartBtn.textContent = t('shell.in_progress_restart');
      try {
        const res = await apiJsonWithSilentCsrf('/api/studio/runtime/restart', { confirm: true });
        showStudioToast(t('shell.workbench_in_progress_graceful_restart_auto_reconnect'), { tone: 'indigo', durationMs: 6000 });
        await pollUntilRestarted(res?.previousPid, res?.bootDigest, res?.port, state.activeRoot || '.');
      } catch (err) {
        if (err?.code === 'ACTIVE_WORK_IN_PROGRESS' && typeof window.confirm === 'function') {
          const forceOk = window.confirm(t('shell.err_message_n_force_interrupt_in_progress_task_immediate_restart', { message: err.message }));
          if (forceOk) {
            try {
              const res2 = await apiJsonWithSilentCsrf('/api/studio/runtime/restart', { confirm: true, force: true });
              showStudioToast(t('shell.confirmed_force_graceful_restart_in_progress_reconnect'), { tone: 'indigo', durationMs: 6000 });
              await pollUntilRestarted(res2?.previousPid, res2?.bootDigest, res2?.port, state.activeRoot || '.');
              return;
            } catch (err2) {
              showStudioToast(resolveServerMessage(err2, 'shell.restart_workbench_failed'), { tone: 'warn' });
            }
          }
        } else {
          showStudioToast(resolveServerMessage(err, 'shell.restart_workbench_failed'), { tone: 'warn' });
        }
        restarting = false;
        restartBtn.disabled = false;
        if (latestFreshness) updateRestartBtnLabel(latestFreshness);
      }
    });
  }

  void checkHealthFreshness();
  if (state._runtimeFreshnessTimer) clearInterval(state._runtimeFreshnessTimer);
  state._runtimeFreshnessTimer = setInterval(() => { void checkHealthFreshness(); }, 30000);
}
