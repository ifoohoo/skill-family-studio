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
// 洁净壳仓库切换与六站模块主视图装配渲染

import { t } from '../../i18n.mjs';
import {
  ensureCleanShellState,
  mountCleanDialogueModule,
  mountCleanGraphModule,
  mountCleanOrchestrationModule,
  mountCleanReleaseModule,
  mountCleanRequirementsModule,
  mountCleanTestsModule,
} from '../clean-shell-modules-ui.mjs';
import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import {
  adoptManagedPanel,
  appActions,
  getEffectiveStatus,
  isDemoMode,
  parkManagedPanelsHome,
  state,
} from './state-and-dom.mjs';
import {
  apiJson,
  apiJsonWithSilentCsrf,
  copyTextToClipboard,
  showStudioToast,
} from './api-and-feedback.mjs';
import { openCrossRoleReworkDialog } from './clean-rail-rework.mjs';
import {
  hydrateCleanExploreSession,
  isCleanReadOnlyConsumer,
  isCleanShellActive,
  shellBridge,
  syncConsumerZeroDomGuard,
} from './onboarding-shell-mode.mjs';
import {
  shouldShowFirstRunOnboarding,
  syncAutoSidebarState,
  syncFirstRunOnboardingBar,
} from './onboarding-shell-onboarding.mjs';
import {
  switchCleanTab,
  syncCleanModuleTabs,
  syncCleanReviewFocusClass,
  syncTopbarBackgroundTestBadge,
} from './onboarding-shell-tabs.mjs';
import {
  deriveStageObservation,
  mountStageActionBarInHost,
} from '../clean-shell/stage-observation.mjs';
import { collectTopbarHealthIssues } from './topbar-repos-topbar.mjs';

export async function selectCleanRepo(repoId, { preferredTab = null, refresh = false } = {}) {
  if (!repoId) return;
  if (typeof document !== 'undefined') {
    document.getElementById('st-rework-return-backdrop')?.remove();
  }
  const roConsumer = isCleanReadOnlyConsumer();
  const isChangedRepo = state.repoId !== repoId;
  state.realRepoLoading = true;
  if (isChangedRepo) {
    const dlg = ensureCleanShellState(state).dialogue;
    if (dlg) {
      dlg.stopStreamTicker?.();
      if (dlg.eventSource) {
        try { dlg.eventSource.close(); } catch {}
        dlg.eventSource = null;
      }
      dlg.streamingActive = false;
      dlg.activeRunId = null;
    }
    state.lifecycleData = null;
    ensureCleanShellState(state).tests.needsStatusRefresh = true;
  }
  if (state.navState) {
    state.navState.activeScenario = 'real_project';
    state.navState.activeScreen = 'overview';
  }
  const v8 = appActions.ensureV8State();
  v8.selectedRealRepoId = repoId;
  state.realOrchestration = state.realOrchestrationByRepo?.[repoId] || null;
  if (roConsumer) {
    state.cleanTab = 'release';
  } else if (preferredTab) {
    state.cleanTab = preferredTab;
  }
  appActions.syncRepoLifecycleOwnership(repoId);
  if (isChangedRepo && typeof document !== 'undefined') {
    const mc = document.getElementById('st-main-canvas');
    if (mc) mc.scrollTop = 0;
  }
  renderCleanShell();

  try {
    await Promise.all([
      appActions.selectRepo(repoId, { skipRender: true, refresh }),
      appActions.fetchRealOrchestration(repoId, { force: true }).catch(() => null),
      hydrateCleanExploreSession(repoId, { replaceTurns: false }).catch(() => null),
      apiJson(`/api/health?repo=${encodeURIComponent(repoId)}`).catch(() => null).then(h => {
        if (h && Object.hasOwn(h, 'guardHealth')) state.guardHealth = h.guardHealth;
      }),
    ]);
  } finally {
    state.realRepoLoading = false;
  }
  if (state.repoId !== repoId) return;
  if (roConsumer) {
    state.cleanTab = 'release';
    state.tab = 'guide';
  } else if (preferredTab) {
    state.cleanTab = preferredTab;
  } else if (state.snap?.configStatus === 'unconfigured') {
    state.cleanTab = 'dialogue';
    state.tab = 'workbench';
  }
  appActions.updateTopbarSummary();
  appActions.renderTopContextBars();
  syncAutoSidebarState({ showFirstCollapseToast: state.snap?.configStatus !== 'unconfigured' });
  appActions.renderV8Sidebar();
  appActions.syncRepoLifecycleOwnership(repoId);
  syncCleanModuleTabs();
  if (typeof location !== 'undefined' && state.cleanTab) {
    const u = new URL(location.href);
    u.searchParams.set('tab', state.cleanTab);
    u.searchParams.set('repo', state.repoId);
    history.replaceState(null, '', u);
  }
  renderCleanShell();
}

export function renderCleanShell() {
  if (!isCleanShellActive()) return;
  const cleanHost = document.getElementById('cleanShellHost');
  if (!cleanHost) return;
  document.documentElement.dataset.shellMode = 'clean';
  document.documentElement.dataset.demo = isDemoMode ? '1' : '0';
  document.documentElement.dataset.cleanTab = state.cleanTab || 'dialogue';
  syncConsumerZeroDomGuard(document);
  syncCleanReviewFocusClass();

  parkManagedPanelsHome();
  appActions.syncLifecycleTabVisibility();
  syncCleanModuleTabs();
  appActions.updateTopbarSummary();
  appActions.renderTopContextBars();
  appActions.renderTriShellTopbar();
  appActions.renderV8Sidebar();

  const isLockedConsumer = state.navState?.consumerLockMode === 'locked_consumer';
  const isColleagueView = Boolean(state.navState && (state.navState.entryRole === 'colleague' || state.navState.previewRole === 'colleague'));
  const isReadOnlyConsumer = Boolean(isLockedConsumer || isColleagueView);
  const tabBarEl = document.getElementById('studioModuleTabBar');
  if (tabBarEl) tabBarEl.hidden = isReadOnlyConsumer;
  if (isReadOnlyConsumer && state.cleanTab !== 'release' && state.cleanTab !== 'guide') {
    state.cleanTab = 'release';
    syncCleanModuleTabs();
  }

  const curRepo = state.repos.find(r => r.id === state.repoId) || null;
  const apiPost = (url, bodyObj) => apiJsonWithSilentCsrf(url, bodyObj);
  const activeClean = state.cleanTab || 'dialogue';
  document.documentElement.dataset.cleanTab = activeClean;
  const doSilentRefresh = opts => {
    const fn = shellBridge.silentRefreshRepoAndState || appActions.silentRefreshRepoAndState;
    return fn ? fn(opts) : Promise.resolve(null);
  };

  const onRefreshEnvAndRail = async () => {
    await doSilentRefresh({ refresh: true, includeEnv: true });
    appActions.renderTopContextBars();
    renderCleanShell();
  };

  const openProjectSwitcher = () => {
    const pop = typeof document !== 'undefined' ? document.getElementById('st-repo-popover') : null;
    const trig = typeof document !== 'undefined' ? document.getElementById('st-repo-trigger') : null;
    if (!pop) return;
    appActions.closeTopbarHealthPopover?.();
    appActions.closeTopbarOverflowMenu?.();
    pop.hidden = false;
    trig?.setAttribute('aria-expanded', 'true');
    if (typeof appActions.renderRepoPopover === 'function') appActions.renderRepoPopover();
    document.getElementById('st-repo-search')?.focus?.();
  };
  const syncActionBarAndObservation = () => {
    const hostNow = document.getElementById('cleanShellHost');
    if (!hostNow) return;
    const curRepoNow = state.repos.find(r => r.id === state.repoId) || null;
    const isSyncingNow = Boolean(!state.bootLoaded || (curRepoNow && (!state.snap || state.snap.repoId !== curRepoNow.id)));
    const roNow = Boolean(isCleanReadOnlyConsumer());
    const globalHealthIssues = (roNow || isSyncingNow) ? [] : collectTopbarHealthIssues(curRepoNow);
    const obs = deriveStageObservation({
      cleanTab: state.cleanTab || 'dialogue',
      state,
      snap: state.snap,
      repo: curRepoNow,
      repoId: state.repoId,
      lifecycleProgress: appActions.getEffectiveLifecycleProgress(),
      globalHealthIssues,
      isReadOnlyConsumer: roNow,
    });
    mountStageActionBarInHost(document, hostNow, obs, {
      onOpenTab: nextTab => switchCleanTab(nextTab),
    });
  };

  const sharedCleanCtx = {
    isReadOnlyConsumer,
    lifecycleProgress: appActions.getEffectiveLifecycleProgress(),
    envState: state.env || state.envState || null,
    onRefreshEnvAndRail,
    onOpenProjectSwitcher: openProjectSwitcher,
    onRefreshRail: () => { appActions.renderCleanCollabRail?.(); },
    onUserBusinessAction: () => {
      if (shouldShowFirstRunOnboarding() && !state.onboardingAutoCollapsed) {
        state.onboardingAutoCollapsed = true;
        syncFirstRunOnboardingBar();
      }
    },
    onBackgroundTestStateChange: info => {
      syncTopbarBackgroundTestBadge(info);
    },
    onAfterModuleRender: () => {
      if (shouldShowFirstRunOnboarding()) {
        syncFirstRunOnboardingBar();
      }
      appActions.updateTopbarSummary?.();
      syncTopbarBackgroundTestBadge();
      syncActionBarAndObservation();
    },
    onOpenAnchorSession: appActions.openAnchorCollaborationSession,
    onTxnSettled: detail => {
      appActions.reconcileSidebarSessionPendingState?.(detail?.repoId || state.repoId, detail);
    },
    onSessionsChanged: detail => {
      if (detail && (detail.txnId || detail.outcome || Array.isArray(detail.pendingConfirmItems))) {
        appActions.reconcileSidebarSessionPendingState?.(detail.repoId || state.repoId, detail);
      }
      if (state.repoId) return appActions.loadStudioSessionsForRepo(state.repoId, { force: true });
      return Promise.resolve([]);
    },
  };

  const openReqDecomposeHandler = (targetReqId = null, openDownstreamCreate = false) => {
    const cs = ensureCleanShellState(state);
    const rqState = cs.requirements;
    rqState.subView = 'ledger';
    if (targetReqId) {
      const cleanReqId = String(targetReqId).replace(/^requirement:/i, '').trim();
      rqState.highlightedReqId = cleanReqId;
      rqState.expandedDetailId = cleanReqId;
      rqState.decomposeOpenReqId = cleanReqId;
      rqState.downstreamCreateOpen = false;
    } else if (openDownstreamCreate) {
      rqState.downstreamCreateOpen = true;
      rqState.decomposeOpenReqId = null;
    }
    switchCleanTab('requirements');
  };
  const openArtifactEditHandler = (targetUidOrPath = null) => {
    const cs = ensureCleanShellState(state);
    const rqState = cs.requirements;
    rqState.subView = 'ledger';
    rqState.artifactEditOpen = true;
    rqState.editingArtifactTarget = targetUidOrPath || null;
    rqState.loadedArtifactEdit = null;
    rqState.artifactEditSaveMsg = null;
    switchCleanTab('requirements');
  };
  appActions.openRequirementDecompose = openReqDecomposeHandler;
  appActions.openArtifactEditor = openArtifactEditHandler;

  appActions.renderCleanCollabRail?.();

  try {
    if (activeClean === 'dialogue') {
      mountCleanDialogueModule(cleanHost, {
        doc: document,
        state,
        repoId: state.repoId,
        repo: curRepo,
        snap: state.snap,
        writable: state.writable,
        apiJson,
        apiPost,
        ...sharedCleanCtx,
        getEffectiveStatus,
        onBeforeReplace: parkManagedPanelsHome,
        onToast: showStudioToast,
        onCopyText: copyTextToClipboard,
        onOpenTab: nextTab => switchCleanTab(nextTab),
        onRefreshRepo: async () => {
          if (state.repoId) await appActions.selectRepo(state.repoId, { skipRender: true, refresh: true });
          renderCleanShell();
        },
        onOpenExecutionDrawer: spec => appActions.openExecDrawer(spec),
        onEnableUiPack: packId => appActions.handleInstallOrEnablePack(packId),
        onSelectRealRepo: id => { void selectCleanRepo(id); },
      });
      return;
    }

    if (activeClean === 'requirements') {
      mountCleanRequirementsModule(cleanHost, {
        doc: document,
        state,
        repoId: state.repoId,
        snap: state.snap,
        writable: state.writable,
        apiJson,
        apiPost,
        ...sharedCleanCtx,
        getEffectiveStatus,
        onBeforeReplace: parkManagedPanelsHome,
        onToast: showStudioToast,
        onCopyText: copyTextToClipboard,
        onOpenTab: nextTab => switchCleanTab(nextTab),
        onTriggerInitTrace: appActions.triggerInitTraceConfigGuide,
        onRefreshRepo: async () => {
          if (state.repoId) await appActions.selectRepo(state.repoId, { skipRender: true, refresh: true });
          renderCleanShell();
        },
        onOpenExecutionDrawer: spec => appActions.openExecDrawer(spec),
        onSubViewChange: () => {
          syncCleanModuleTabs();
          syncCleanReviewFocusClass();
          appActions.renderCleanCollabRail?.();
        },
        onJumpNextPendingReview: () => {
          const { item: nxt, allCompleted } = appActions.findNextPendingHumanItem(state.selectedUid);
          if (nxt) {
            state._reviewUserSelected = true;
            state.selectedUid = nxt.uid;
            state.activeDocumentId = nxt.uid;
            state.selectedAnchor = null;
            state.reviewMode = 'reader';
            appActions.renderReviewPanel();
          } else if (allCompleted) {
            showStudioToast(t('shell.current_repo_review_item_all_complete_go_develop_task_implementation'), {
              tone: 'emerald',
              actionLabel: t('shell.go_develop_task'),
              onAction: () => switchCleanTab('orchestration'),
            });
          }
        },
        onRefreshRail: () => { appActions.renderCleanCollabRail?.(); },
        renderReviewHost: revSlot => {
          adoptManagedPanel('st-panel-review', revSlot);
          appActions.renderReviewPanel();
        },
      });
      return;
    }

    if (activeClean === 'graph') {
      mountCleanGraphModule(cleanHost, {
        doc: document,
        state,
        repoId: state.repoId,
        repo: curRepo,
        snap: state.snap,
        writable: state.writable,
        apiJson,
        apiPost,
        ...sharedCleanCtx,
        getEffectiveStatus,
        onBeforeReplace: parkManagedPanelsHome,
        onToast: showStudioToast,
        onRefreshRepo: async () => {
          if (state.repoId) await appActions.selectRepo(state.repoId, { skipRender: true, refresh: true });
          renderCleanShell();
        },
        onOpenTab: nextTab => switchCleanTab(nextTab),
        onOpenExecutionDrawer: spec => appActions.openExecDrawer(spec),
        onOpenRequirementDecompose: openReqDecomposeHandler,
        onOpenArtifactEditor: openArtifactEditHandler,
        onGoDialogueProfiles: () => {
          state.returnCleanTab = 'graph';
          state.returnSubView = null;
          state.returnTabBeforeProfileDrawer = 'graph';
          ensureCleanShellState(state).dialogue.activeToolDrawer = 'profiles';
          switchCleanTab('dialogue');
        },
        onStartGuidedReview: appActions.startGuidedReview,
        mountExistingGraphPanel: graphSlot => {
          adoptManagedPanel('st-panel-graph', graphSlot);
          appActions.renderGraphPanel();
        },
      });
      return;
    }

    if (activeClean === 'tests') {
      mountCleanTestsModule(cleanHost, {
        doc: document,
        state,
        repoId: state.repoId,
        snap: state.snap,
        writable: state.writable,
        apiJson,
        apiPost,
        ...sharedCleanCtx,
        onOpenReworkDialog: openCrossRoleReworkDialog,
        onRefreshRailOnly: async () => {
          await doSilentRefresh({ refresh: true, includeEnv: true });
          appActions.renderTopContextBars();
          if (isCleanShellActive()) appActions.renderCleanCollabRail?.();
        },
        onBeforeReplace: parkManagedPanelsHome,
        onToast: showStudioToast,
        onOpenTab: nextTab => switchCleanTab(nextTab),
        onRefreshRepo: async () => {
          if (state.repoId) await appActions.selectRepo(state.repoId, { skipRender: true, refresh: true });
          renderCleanShell();
        },
        onOpenArtifactDoc: docSpec => { void appActions.openQuickDocModal(docSpec); },
        onOpenExecutionDrawer: spec => appActions.openExecDrawer(spec),
        onLoadTrials: async () => {
          state.trials = await apiJson('/api/studio/trials').catch(() => state.trials);
        },
        onRunTrial: async spec => {
          await apiJsonWithSilentCsrf('/api/studio/driver/run-trial', spec);
        },
        onLoadStb: async () => {
          state.stb = await apiJson('/api/studio/stb').catch(() => state.stb);
        },
      });
      return;
    }

    if (activeClean === 'orchestration') {
      if (state.repoId && !state.realOrchestration) {
        void appActions.fetchRealOrchestration(state.repoId, { force: true }).then(() => {
          if (state.cleanTab === 'orchestration' && isCleanShellActive()) renderCleanShell();
        });
      }
      mountCleanOrchestrationModule(cleanHost, {
        doc: document,
        state,
        repo: curRepo,
        repoId: state.repoId,
        snap: state.snap,
        writable: state.writable,
        apiJson,
        onToast: showStudioToast,
        ...sharedCleanCtx,
        getEffectiveStatus,
        onBeforeReplace: parkManagedPanelsHome,
        onOpenTab: nextTab => switchCleanTab(nextTab),
        onStateChange: () => {
          appActions.updateTopbarSummary();
          appActions.renderCleanCollabRail?.();
        },
        onBindRealSession: async ({ sessionId, taskId, action }) => {
          await apiPost('/api/studio/tasks/bind-session', {
            repoId: state.repoId,
            sessionId,
            taskId: taskId || null,
            action,
          });
          if (state.repoId) await appActions.fetchRealOrchestration(state.repoId, { force: true });
          await doSilentRefresh({ refresh: true });
          showStudioToast(action === 'archive' ? t('shell.archived_hidden_session') : (action === 'undo' ? t('shell.withdrawn_task') : t('shell.session_taskid', { task_id: taskId })), { tone: 'emerald' });
          renderCleanShell();
        },
        mountExistingRuntimePanel: rtSlot => {
          adoptManagedPanel('st-panel-runtime', rtSlot);
          void appActions.renderRuntimePanel({ forceRefresh: !state.runtime || state.runtimeRepoId !== state.repoId });
        },
      });
      return;
    }

    if (activeClean === 'release') {
      mountCleanReleaseModule(cleanHost, {
        doc: document,
        state,
        repoId: state.repoId,
        repo: curRepo,
        snap: state.snap,
        writable: state.writable,
        apiJson,
        apiPost,
        ...sharedCleanCtx,
        getEffectiveStatus,
        onBeforeReplace: parkManagedPanelsHome,
        onToast: showStudioToast,
        onOpenTab: nextTab => switchCleanTab(nextTab),
        onOpenExecutionDrawer: spec => appActions.openExecDrawer(spec),
        onRefreshRelease: async () => {
          await doSilentRefresh({ refresh: true });
        },
        mountRealDailyPanel: dailySlot => {
          adoptManagedPanel('dailyRunPanel', dailySlot);
          appActions.renderDailyRunView({ forceShowActive: true });
        },
      });
      return;
    }

    if (activeClean === 'lifecycle') {
      preserveScrollAndFocus(cleanHost, () => {
        parkManagedPanelsHome();
        cleanHost.replaceChildren();
        adoptManagedPanel('st-panel-lifecycle', cleanHost);
        void appActions.renderLifecyclePanel({ forceRefresh: !state.lifecycleData });
      }, { doc: document });
      return;
    }

    if (activeClean === 'guide') {
      preserveScrollAndFocus(cleanHost, () => {
        parkManagedPanelsHome();
        cleanHost.replaceChildren();
        adoptManagedPanel('st-panel-guide', cleanHost);
        appActions.renderGuidePanel();
      }, { doc: document });
    }
  } finally {
    syncActionBarAndObservation();
    syncFirstRunOnboardingBar();
    syncConsumerZeroDomGuard(document);
  }
}

shellBridge.renderCleanShell = renderCleanShell;
