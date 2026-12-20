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
          showStudioToast('其他标签页刚刚保存了变更，已保留你当前未保存的草稿，请核对后再提交', { tone: 'warn', durationMs: 5500 });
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
          showStudioToast('已同步其他标签页的最新审阅变更', { tone: 'zinc', durationMs: 2500 });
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
          showStudioToast('已同步其他标签页保存的工作台状态', { tone: 'zinc', durationMs: 2500 });
        }
      },
    });
  } catch {}

  let rtRefreshTimer = null;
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
        'catalog-change': async () => {
          state.docCache?.clear?.();
          state.wbRemediation = null;
          if (appActions.isCleanShellActive()) {
            appActions.scheduleCleanSseRefresh({ refresh: true, includeOrch: true, includeEnv: true, updateSidebar: true });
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
        },
        'runtime-change': () => {
          state.rtSseStatus = 'connected';
          if (appActions.isCleanShellActive()) {
            if (state.repoId) void appActions.loadStudioSessionsForRepo(state.repoId, { force: true });
            appActions.scheduleCleanSseRefresh({
              refresh: true,
              includeOrch: state.cleanTab === 'orchestration',
              includeEnv: true,
            });
            return;
          }
          if (state.tab === 'runtime') {
            if (rtRefreshTimer) clearTimeout(rtRefreshTimer);
            rtRefreshTimer = setTimeout(() => {
              rtRefreshTimer = null;
              appActions.renderRuntimePanel();
            }, 200);
          }
        },
        'review-run-updated': ev => {
          let payload = null;
          try {
            const raw = ev && typeof ev === 'object' && 'data' in ev ? ev.data : ev;
            payload = typeof raw === 'string' ? JSON.parse(raw) : (raw && typeof raw === 'object' ? raw : null);
          } catch {
            payload = null;
          }
          const repoId = payload?.repoId;
          if (!repoId) return;
          state.activeReviewRunByRepo = state.activeReviewRunByRepo || {};
          state.activeReviewRunByRepo[repoId] = payload.run || null;
          if (repoId === state.repoId) {
            appActions.updateTopbarSummary?.();
            const inClean = Boolean(appActions.isCleanShellActive?.());
            const inReviewView = inClean ? state.cleanTab === 'requirements' : state.tab === 'review';
            if (inReviewView) {
              if (typeof appActions.renderActiveTab === 'function') {
                appActions.renderActiveTab();
              } else if (inClean) {
                appActions.scheduleCleanSseRefresh?.({ refresh: false });
              }
            }
          }
        },
      },
      onReconnecting: () => { state.rtSseStatus = 'reconnecting'; },
      onReconnected: () => { state.rtSseStatus = 'connected'; },
      onExhausted: () => { state.rtSseStatus = 'disconnected'; },
    });
  } catch {}

  setupRuntimeFreshnessMonitor();
}

function setupRuntimeFreshnessMonitor() {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  const restartBtn = document.getElementById('topbarRuntimeRestartBtn');
  if (!restartBtn) return;

  const updateRestartBtnLabel = info => {
    const narrow = window.innerWidth < 1440;
    restartBtn.textContent = narrow ? '重启新版' : '有新版 | 重启';
    const changedCnt = Number(info?.changedCount || 0);
    restartBtn.title = `检测到工作台源码已更新（${changedCnt} 个文件变化），点击安全释放端口并平滑重启加载最新版`;
  };

  let latestFreshness = null;
  let restarting = false;

  const checkHealthFreshness = async () => {
    if (restarting || document.hidden) return;
    const h = await apiJson('/api/health').catch(() => null);
    const rf = h?.runtimeFreshness || null;
    latestFreshness = rf;
    const isColleague = appActions.isCleanReadOnlyConsumer?.();
    const show = Boolean(rf?.stale && rf?.canRestart && !isColleague);
    restartBtn.hidden = !show;
    if (show) updateRestartBtnLabel(rf);
  };

  if (!restartBtn.dataset.boundFreshness) {
    restartBtn.dataset.boundFreshness = '1';
    window.addEventListener('resize', () => {
      if (!restartBtn.hidden && latestFreshness) updateRestartBtnLabel(latestFreshness);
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
      txt.textContent = `重启等待超时（15 秒未连上新实例）。可点击重新检测，或手动在终端运行：${cmd}`;
      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'st-btn st-btn-xs';
      retryBtn.textContent = '重新检测连接';
      retryBtn.addEventListener('click', async () => {
        const h = await apiJson('/api/health').catch(() => null);
        if (h?.ok) {
          location.reload();
        } else {
          showStudioToast('仍未检测到服务响应，请执行恢复命令后再试', { tone: 'warn' });
        }
      });
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'st-btn st-btn-xs';
      copyBtn.textContent = '复制重启命令';
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard?.writeText(cmd);
          showStudioToast('已复制手动重启命令', { tone: 'emerald' });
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
          showStudioToast('已平滑切换至最新工作台版本，正在刷新页面…', { tone: 'emerald' });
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
        ? window.confirm('确认平滑重启当前工作台以加载最新代码？重启期间会短暂重连约 2 至 5 秒。')
        : true;
      if (!ok) return;
      restarting = true;
      restartBtn.disabled = true;
      restartBtn.textContent = '正在重启…';
      try {
        const res = await apiJsonWithSilentCsrf('/api/studio/runtime/restart', { confirm: true });
        showStudioToast('工作台正在平滑重启，请稍候自动重连…', { tone: 'indigo', durationMs: 6000 });
        await pollUntilRestarted(res?.previousPid, res?.bootDigest, res?.port, state.activeRoot || '.');
      } catch (err) {
        if (err?.code === 'ACTIVE_WORK_IN_PROGRESS' && typeof window.confirm === 'function') {
          const forceOk = window.confirm(`${err.message}\n\n是否强制中断在途任务并立即重启？`);
          if (forceOk) {
            try {
              const res2 = await apiJsonWithSilentCsrf('/api/studio/runtime/restart', { confirm: true, force: true });
              showStudioToast('已确认强制平滑重启，正在重连…', { tone: 'indigo', durationMs: 6000 });
              await pollUntilRestarted(res2?.previousPid, res2?.bootDigest, res2?.port, state.activeRoot || '.');
              return;
            } catch (err2) {
              showStudioToast(err2?.message || '重启工作台失败', { tone: 'warn' });
            }
          }
        } else {
          showStudioToast(err?.message || '重启工作台失败', { tone: 'warn' });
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
