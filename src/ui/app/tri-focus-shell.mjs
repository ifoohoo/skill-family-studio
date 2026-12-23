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
// 三态壳层总编排：总览内容挂载、日常运行视图、三态路由切换、壳模式与导出抽屉。

import { t } from '../../i18n.mjs';
import { mountDailyRunPanel } from '../daily-run-ui.mjs';
import { mountOverviewPanel } from '../overview-ui.mjs';
import {
  callV1ApiWithFallback,
  switchTriView,
} from '../tri-shell-state.mjs';
import {
  V8_WIZARD_SCENARIOS,
  appActions,
  isDemoMode,
  parkManagedPanelsHome,
  state,
} from './state-and-dom.mjs';
import {
  apiJson,
  closeRepoPopover,
  copyTextToClipboard,
  fetchV1WithCsrf,
  showStudioToast,
} from './api-and-feedback.mjs';
import {
  closeEnvPopover,
  closeModuleDropdown,
  closeSecurityPopover,
  flushUiStateSave,
  scheduleUiStateSave,
  syncTriPanelVisibility,
  triFocusHooks,
} from './tri-focus-state.mjs';
import {
  renderTriShellTopbar,
  selectModuleFromTopbar,
} from './tri-focus-topbar.mjs';
import { renderFocusView } from './tri-focus-focus.mjs';
import { syncConsumerZeroDomGuard } from './onboarding-shell-mode.mjs';

export function mountOverviewContentOnly() {
  const mainHost = document.getElementById('overviewMainHost');
  if (!mainHost || !state.navState) return;
  const curRepo = state.repos.find(r => r.id === state.repoId) || null;
  mountOverviewPanel(mainHost, {
    doc: document,
    state,
    navState: state.navState,
    isDemoMode,
    repo: curRepo,
    snap: state.snap,
    alignment: state.alignment,
    realOrchestration: state.realOrchestration,
    loading: state.realRepoLoading,
    skipDevDetailsCard: true,
    showCascadeBannerInOverview: false,
    fetchFn: fetchV1WithCsrf,
    csrfToken: state.csrfToken,
    onFlushSave: flushUiStateSave,
    onToast: showStudioToast,
    onEditSliceInWizard: sliceId => { void selectModuleFromTopbar(sliceId); },
    onRefreshRealRepo: () => {
      if (state.repoId) {
        void appActions.openRealProjectInStudio(state.repoId, { subTab: appActions.ensureV8State().realProjectTab, refresh: true });
      }
    },
    onOpenLocalDir: () => appActions.openAddRepoModal({ allowUnconfigured: true }),
    onSelectRealProjectTab: nextTab => {
      const v8 = appActions.ensureV8State();
      v8.realProjectTab = nextTab;
      if (!state._overviewExtra) state._overviewExtra = {};
      state._overviewExtra.realProjectTab = nextTab;
      v8._realDevDetailsSyncedTab = null;
      appActions.syncDevDetailsForScenario();
      renderTriView();
    },
    onSwitchGraphMode: nextMode => {
      state.graphMode = nextMode === 'archify' ? 'archify' : 'dag';
      state.tab = 'graph';
      if (state.navState) state.navState.developerDetailsExpanded = true;
      renderTriView();
    },
    onOpenArtifactDoc: docSpec => {
      void appActions.openQuickDocModal(docSpec);
    },
    onOpenLocksReview: mode => {
      state.reviewMode = mode === 'alignment' ? 'alignment' : 'reader';
      state.tab = 'review';
      if (state.navState) state.navState.developerDetailsExpanded = true;
      renderTriView();
    },
    onBindRealSession: async ({ sessionId, taskId, action }) => {
      await callV1ApiWithFallback(
        fetchV1WithCsrf,
        '/api/studio/tasks/bind-session',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            repoId: state.repoId,
            sessionId,
            taskId: taskId || null,
            action,
            csrfToken: state.csrfToken || null,
          }),
        },
        () => ({ ok: true }),
      );
      if (state.repoId) {
        await appActions.fetchRealOrchestration(state.repoId, { force: true });
      }
      showStudioToast(
        action === 'archive' ? t('common.archived_hidden_explore_session') : (action === 'undo' ? t('common.undone_task_binding') : t('common.explore_session_taskid', { task_id: taskId })),
        { tone: 'emerald' },
      );
      renderTriView();
    },
    onEnterWorkbenchFromUnconfigured: (repoObj, snapObj) => {
      const v8 = appActions.ensureV8State();
      const ov = snapObj?.unconfiguredOverview || {};
      const allFiles = [
        ...(ov.scripts || []),
        ...(ov.spreadsheets || []),
        ...(ov.htmlReports || []),
        ...(ov.docs || []),
      ];
      v8.launcherAttachedFiles = allFiles.slice(0, 4).map((f, idx) => ({
        id: `real-dir-${idx}`,
        name: typeof f === 'string' ? f : (f.name || f.relPath || f.path || t('common.file_idx_1', { idx: idx + 1 })),
      }));
      if (v8.launcherAttachedFiles.length === 0 && repoObj) {
        v8.launcherAttachedFiles = [{ id: 'real-dir-root', name: repoObj.displayName || repoObj.name }];
      }
      v8.acpTurnsByScenario.scratch_blank = [
        {
          id: `real-intro-${Date.now()}`,
          role: 'assistant',
          thought: t('common.readonly_scan_local_business_dir_script_data_board_note_doc_prepare'),
          thoughtSeconds: '0.6',
          tools: [],
          text: t('common.focus_local_dir_loaded', { repo_name: repoObj?.displayName || repoObj?.name || t('common.local_business_dir_fallback'), scripts: (ov.scripts || []).length, spreadsheets: (ov.spreadsheets || []).length, reports: (ov.htmlReports || []).length, docs: (ov.docs || []).length }),
          diffs: [],
        },
      ];
      state.navState.activeScenario = 'scratch_blank';
      state.navState.activeScreen = 'project';
      state.navState.densityMode = 'workbench';
      appActions.syncDevDetailsForScenario();
      switchTriViewAndRender('wizard');
    },
    onStateChange: () => {
      renderTriShellTopbar();
      mountOverviewContentOnly();
      scheduleUiStateSave();
    },
  });
}

export function renderDailyRunView({ forceShowActive = false } = {}) {
  const host = document.getElementById('dailyRunPanel');
  if (!host || !state.navState) return;
  const v8 = appActions.ensureV8State();
  const nav = state.navState;
  const curRelPtr = state.currentRelease?.pointer || state.currentRelease?.currentRelease || state.currentRelease || null;
  const hasReleasePtr = Boolean(
    forceShowActive
    || curRelPtr?.releaseId
    || curRelPtr?.verifiedReleaseId
    || Object.values(curRelPtr?.slices || {}).some(s => Boolean(s?.verifiedReleaseId)),
  );
  const curRepoObj = state.repos.find(r => r.id === state.repoId) || null;
  mountDailyRunPanel(host, {
    doc: document,
    state,
    navState: nav,
    cleanShellMode: appActions.isCleanShellActive(),
    projectTitle: curRepoObj?.displayName || curRepoObj?.name || state.repoId || t('common.current_project'),
    forceShowActive: Boolean(hasReleasePtr || nav.entryRole === 'colleague' || nav.previewRole === 'colleague' || v8.dailyToolExplicitLaunch),
    fetchFn: fetchV1WithCsrf,
    csrfToken: state.csrfToken,
    onCopyText: copyTextToClipboard,
    onFlushSave: flushUiStateSave,
    onToast: showStudioToast,
    onSwitchTriView: next => switchTriViewAndRender(next),
    onStateChange: () => {
      renderTriShellTopbar();
      renderDailyRunView();
      scheduleUiStateSave();
    },
  });
}

export function renderTriView() {
  if (!state.navState) return;
  if (typeof document !== 'undefined') syncConsumerZeroDomGuard(document);
  const nav = state.navState;
  const v8 = appActions.ensureV8State();
  const cleanMode = appActions.isCleanShellActive();
  const isEmbed = Boolean(nav.isEmbed);
  const roConsumer = appActions.isCleanReadOnlyConsumer();
  document.documentElement.dataset.demo = isDemoMode ? '1' : '0';
  document.documentElement.dataset.shellMode = cleanMode ? 'clean' : 'legacy';
  document.documentElement.dataset.embed = isEmbed ? '1' : '0';
  document.documentElement.dataset.screen = nav.activeScreen || 'launcher';
  document.body.dataset.uiMode = cleanMode ? 'architect' : (nav.triView === 'wizard' ? 'focus' : 'architect');

  const importBtn = document.getElementById('sidebarImportDirBtn');
  if (importBtn) {
    const showImport = cleanMode && !roConsumer;
    importBtn.hidden = !showImport;
    importBtn.classList.toggle('hidden', !showImport);
    if (showImport) importBtn.setAttribute('data-testid', 'sidebar-open-local-dir-btn');
    else importBtn.setAttribute('data-testid', 'sidebar-import-dir-hidden');
  }

  const tabBar = document.getElementById('studioModuleTabBar');
  if (tabBar) tabBar.hidden = !cleanMode || isEmbed || roConsumer;

  const remoteHost = document.getElementById('sidebarRemoteHost');
  const dailyEl = document.getElementById('dailyRunPanel');
  const wizEl = document.getElementById('st-panel-focus');
  const ovEl = document.getElementById('overviewPanel');
  const splitEl = document.getElementById('cleanWorkspaceSplit');
  const cleanHost = document.getElementById('cleanShellHost');
  const rightRail = document.getElementById('cleanRightProgressRail');
  const collabRail = document.getElementById('cleanCollabRail');
  const mobileDock = document.getElementById('mobileChatDock');
  const hideCollabSurfaces = () => {
    if (collabRail) {
      collabRail.hidden = true;
      collabRail.replaceChildren();
    }
    if (mobileDock) {
      mobileDock.hidden = true;
      mobileDock.replaceChildren();
    }
    appActions.closeMobileChatDrawer?.();
  };

  if (isEmbed) {
    parkManagedPanelsHome();
    renderTriShellTopbar();
    appActions.renderV8Sidebar();
    appActions.renderProjectContextChrome();
    if (splitEl) splitEl.hidden = true;
    if (cleanHost) cleanHost.hidden = true;
    if (rightRail) rightRail.hidden = true;
    hideCollabSurfaces();
    if (remoteHost) {
      remoteHost.classList.remove('hidden');
      remoteHost.hidden = false;
      appActions.renderSidebarRemoteStack(remoteHost);
    }
    if (dailyEl) dailyEl.hidden = true;
    if (wizEl) wizEl.hidden = true;
    if (ovEl) ovEl.hidden = true;
    if (typeof document !== 'undefined') syncConsumerZeroDomGuard(document);
    return;
  }

  if (remoteHost) {
    remoteHost.classList.add('hidden');
    remoteHost.hidden = true;
  }

  if (cleanMode) {
    if (splitEl) splitEl.hidden = false;
    if (cleanHost) cleanHost.hidden = false;
    if (rightRail) rightRail.hidden = false;
    appActions.renderProjectContextChrome();
    appActions.renderCleanShell();
    appActions.renderUiPacksDrawer();
    if (typeof document !== 'undefined') syncConsumerZeroDomGuard(document);
    return;
  }

  parkManagedPanelsHome();
  if (splitEl) splitEl.hidden = true;
  if (cleanHost) cleanHost.hidden = true;
  if (rightRail) rightRail.hidden = true;
  hideCollabSurfaces();

  appActions.syncDevDetailsForScenario();
  renderTriShellTopbar();
  appActions.renderV8Sidebar();
  appActions.renderProjectContextChrome();

  syncTriPanelVisibility();
  const tri = nav.triView;
  if (tri === 'run') {
    renderDailyRunView();
  } else if (tri === 'wizard') {
    renderFocusView();
  } else {
    mountOverviewContentOnly();
    if (nav.developerDetailsExpanded) {
      const devPanelTabs = new Set(['workbench', 'lifecycle', 'review', 'graph', 'runtime']);
      if (!devPanelTabs.has(state.tab)) {
        const cleanToDevMap = {
          dialogue: 'workbench',
          requirements: 'review',
          graph: 'graph',
          tests: 'runtime',
          orchestration: 'runtime',
          lifecycle: 'lifecycle',
        };
        state.tab = cleanToDevMap[state.lastNonGuideCleanTab] || 'graph';
      }
      document.querySelectorAll('.st-tab-btn').forEach(b => {
        const active = b.dataset.tab === state.tab;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', String(active));
      });
      document.querySelectorAll('.st-dev-panels-host [data-panel]').forEach(p => {
        if (p.dataset.panel === 'guide') {
          p.hidden = true;
          return;
        }
        p.hidden = p.dataset.panel !== state.tab;
      });
      appActions.renderActiveTab();
    }
  }
  appActions.renderUiPacksDrawer();
  if (typeof document !== 'undefined') syncConsumerZeroDomGuard(document);
  void v8;
}

export function switchTriViewAndRender(nextView) {
  if (!state.navState) return;
  switchTriView(state.navState, nextView);
  if (nextView === 'run') state.navState.activeScreen = 'daily';
  else if (nextView === 'overview') state.navState.activeScreen = 'overview';
  else if (state.navState.activeScreen === 'daily' || state.navState.activeScreen === 'overview') {
    if (state.navState.activeScenario === 'launcher') {
      state.navState.activeScreen = 'launcher';
    } else if (V8_WIZARD_SCENARIOS.has(state.navState.activeScenario)) {
      state.navState.activeScreen = 'project';
    } else {
      state.navState.activeScreen = 'project';
      state.navState.activeScenario = 'classic_wizard';
    }
  }
  closeModuleDropdown();
  closeSecurityPopover();
  appActions.syncDevDetailsForScenario();
  renderTriView();
  scheduleUiStateSave();
}

export async function toggleDeveloperDetails(forceExpand = null) {
  if (!state.navState) return;
  const next = typeof forceExpand === 'boolean' ? forceExpand : !state.navState.developerDetailsExpanded;
  state.navState.developerDetailsExpanded = next;
  if (next && state.navState.triView !== 'overview') {
    state.navState.triView = 'overview';
  }
  state.uiMode = next ? 'architect' : (state.navState.triView === 'wizard' ? 'focus' : 'architect');
  renderTriView();
  await flushUiStateSave();
}

export function applyShellMode(nextShellMode) {
  if (state.navState?.isEmbed) return;
  if (typeof location !== 'undefined') {
    const qs = new URLSearchParams(location.search || '');
    if (qs.get('embed') === '1') return;
  }
  const mode = nextShellMode === 'legacy' ? 'legacy' : 'clean';
  state.shellModeOverride = mode;
  if (mode === 'legacy') {
    if (state.navState) {
      state.navState.triView = 'overview';
      state.navState.developerDetailsExpanded = true;
      if (!isDemoMode && state.repoId) {
        state.navState.activeScenario = 'real_project';
        state.navState.activeScreen = 'overview';
        if (!state.realOrchestration) {
          void appActions.fetchRealOrchestration?.(state.repoId).catch(() => null);
        }
      }
    }
    state.uiMode = 'architect';
    renderTriView();
  } else {
    closeRepoPopover();
    closeEnvPopover();
    closeSecurityPopover();
    closeModuleDropdown();
    appActions.syncCleanModuleTabs();
    renderTriView();
  }
}

function applyUiMode(nextMode, { skipRenderTab = false, syncUrl = true } = {}) {
  const mode = nextMode === 'focus' ? 'focus' : 'architect';
  state.uiMode = mode;
  document.body.dataset.uiMode = mode;

  if (state.navState) {
    state.navState.triView = mode === 'focus' ? 'wizard' : 'overview';
    state.navState.developerDetailsExpanded = mode === 'architect';
  }
  if (syncUrl && typeof location !== 'undefined') {
    const u = new URL(location.href);
    if (mode === 'focus') {
      u.searchParams.set('mode', 'focus');
    } else {
      u.searchParams.delete('mode');
      if (state.tab) u.searchParams.set('tab', state.tab);
    }
    history.replaceState(null, '', u);
  }
  renderTriView();
  if (mode === 'architect' && !skipRenderTab) {
    appActions.renderActiveTab();
  }
}

export function toggleUiMode() {
  if (appActions.isCleanReadOnlyConsumer?.()) return;
  const isEmbed = Boolean(
    state.navState?.isEmbed
    || (typeof location !== 'undefined' && new URLSearchParams(location.search || '').get('embed') === '1'),
  );
  if (!isDemoMode && !isEmbed) {
    applyShellMode(appActions.isCleanShellActive() ? 'legacy' : 'clean');
    return;
  }
  void toggleDeveloperDetails();
}

export async function openExportDrawer() {
  const backdrop = document.getElementById('st-export-backdrop');
  const preview = document.getElementById('st-export-preview');
  backdrop.hidden = false;
  preview.textContent = t('common.in_progress_summary_current_workspace_all_managed_repo_review_ledger');
  try {
    const sum = await apiJson('/api/studio/summary');
    const md = sum.markdown || '';
    const hasAny = Object.keys(state.decisions || {}).length > 0 || (state.annotations || []).length > 0;
    preview.textContent = hasAny
      ? md
      : t('common.hint_current_managed_repo_not_yet_write_review_conclusion_annotation_summary_template_done_steps_per_doc', { md: md });
  } catch (err) {
    preview.textContent = t('common.load_summary_ledger_failed_err_message', { message: err.message });
  }
}

triFocusHooks.renderTriView = renderTriView;
triFocusHooks.switchTriViewAndRender = switchTriViewAndRender;
triFocusHooks.toggleDeveloperDetails = toggleDeveloperDetails;
triFocusHooks.applyUiMode = applyUiMode;
