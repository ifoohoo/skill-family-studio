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
          if (appActions.isCleanShellActive()) {
            appActions.scheduleCleanSseRefresh({ refresh: true });
            return;
          }
          const fresh = await apiJson('/api/studio/state');
          state.decisions = fresh.decisions || {};
          state.annotations = fresh.annotations || [];
          appActions.updateTopbarSummary();
        },
        'catalog-change': async () => {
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
      },
      onReconnecting: () => { state.rtSseStatus = 'reconnecting'; },
      onReconnected: () => { state.rtSseStatus = 'connected'; },
      onExhausted: () => { state.rtSseStatus = 'disconnected'; },
    });
  } catch {}
}
