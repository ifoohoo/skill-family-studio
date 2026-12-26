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

import { registerAppActions } from './app/state-and-dom.mjs';
import {
  getRealPublishedTools,
  getSidebarPref,
  hydrateCleanExploreSession,
  isCleanReadOnlyConsumer,
  isCleanShellActive,
  renderCleanShell,
  resolveCleanTabFromUrl,
  scheduleCleanSseRefresh,
  selectCleanRepo,
  setSidebarPref,
  shouldShowFirstRunOnboarding,
  silentRefreshRepoAndState,
  startReplayOnboarding,
  switchCleanTab,
  syncAutoSidebarState,
  syncCleanModuleTabs,
  syncConsumerZeroDomGuard,
  syncDevModeReturnBar,
  syncFirstRunOnboardingBar,
  syncModuleTabStageStates,
  syncPinnedSamplesFromEvalVault,
} from './app/onboarding-and-shell.mjs';
import {
  computeEnvRailWarning,
  getEffectiveLifecycleProgress,
  hydrateRepoReturnSamples,
  openCrossRoleReworkDialog,
  railStatusSymbol,
  renderCleanRightProgressRail,
  triggerInitTraceConfigGuide,
} from './app/clean-right-rail.mjs';
import {
  closeMobileChatDrawer,
  openMobileChatDrawer,
  renderCleanCollabRail,
  toggleCollabRailCollapsed,
} from './app/clean-collab-rail.mjs';
import {
  applyEcosystemUpdate,
  closeTopbarHealthPopover,
  closeTopbarOverflowMenu,
  openAddRepoModal,
  openRepoMetaModal,
  renderEnvPill,
  renderRepoPopover,
  renderTopContextBars,
  renderTopbarHealthLight,
  resolveEnvPillEngineText,
  selectRepo,
  syncLifecycleTabVisibility,
  syncRepoLifecycleOwnership,
  syncTopbarOverflowMenu,
  updateTopbarSummary,
} from './app/topbar-and-repos.mjs';
import {
  findNextPendingHumanItem,
  jumpToRepoAndItem,
  mountDocumentReader,
  renderReviewPanel,
  startGuidedReview,
  switchTab,
} from './app/review-and-reader.mjs';
import { renderGuidePanel } from './app/guide-panel.mjs';
import { renderGraphPanel } from './app/graph-panel.mjs';
import {
  openExecDrawer,
  renderActiveTab,
  renderExecDrawer,
  renderLifecyclePanel,
  renderRuntimePanel,
} from './app/runtime-and-lifecycle.mjs';
import {
  applyShellMode,
  closeEnvPopover,
  closeModuleDropdown,
  closeSecurityPopover,
  flushUiStateSave,
  getActiveWizardSlice,
  mountOverviewContentOnly,
  openExportDrawer,
  renderDailyRunView,
  renderFocusView,
  renderTriShellTopbar,
  renderTriView,
  scheduleUiStateSave,
  setSecurityTier,
  switchTriViewAndRender,
  syncTriPanelVisibility,
  toggleDeveloperDetails,
  toggleEnvPopover,
  toggleUiMode,
} from './app/tri-and-focus-view.mjs';
import {
  ensureV8State,
  fetchRealOrchestration,
  fetchUiPacksState,
  getActiveAsset,
  getScenarioKey,
  getScenarioTurns,
  handleInstallOrEnablePack,
  loadStudioSessionsForRepo,
  loadWideGridPageData,
  openAnchorCollaborationSession,
  openQuickDocModal,
  openRealProjectInStudio,
  reconcileSidebarSessionPendingState,
  renderSidebarRemoteStack,
  renderUiPacksDrawer,
  renderV8Sidebar,
  requestUnregisterRepo,
  syncDevDetailsForScenario,
  v8Plain,
} from './app/v8-sidebar-and-sessions.mjs';
import {
  renderHomeIntentLauncher,
  renderProjectContextChrome,
  renderV8Workbench,
  runStreamingDemo,
} from './app/v8-workbench-and-chat.mjs';
import {
  boot,
  refreshStudioOrchestrationIfIdle,
} from './app/boot-and-events.mjs';

registerAppActions({
  applyEcosystemUpdate,
  applyShellMode,
  closeEnvPopover,
  closeMobileChatDrawer,
  closeModuleDropdown,
  closeSecurityPopover,
  closeTopbarHealthPopover,
  closeTopbarOverflowMenu,
  computeEnvRailWarning,
  ensureV8State,
  fetchRealOrchestration,
  fetchUiPacksState,
  findNextPendingHumanItem,
  flushUiStateSave,
  getActiveAsset,
  getActiveWizardSlice,
  getEffectiveLifecycleProgress,
  getRealPublishedTools,
  getScenarioKey,
  getScenarioTurns,
  getSidebarPref,
  handleInstallOrEnablePack,
  hydrateCleanExploreSession,
  hydrateRepoReturnSamples,
  isCleanReadOnlyConsumer,
  isCleanShellActive,
  jumpToRepoAndItem,
  loadStudioSessionsForRepo,
  loadWideGridPageData,
  mountDocumentReader,
  mountOverviewContentOnly,
  openAddRepoModal,
  openAnchorCollaborationSession,
  openCrossRoleReworkDialog,
  openExecDrawer,
  openExportDrawer,
  openMobileChatDrawer,
  openQuickDocModal,
  openRealProjectInStudio,
  openRepoMetaModal,
  railStatusSymbol,
  reconcileSidebarSessionPendingState,
  refreshStudioOrchestrationIfIdle,
  renderActiveTab,
  renderCleanCollabRail,
  renderCleanRightProgressRail,
  renderCleanShell,
  renderDailyRunView,
  renderEnvPill,
  renderExecDrawer,
  renderFocusView,
  renderGraphPanel,
  renderGuidePanel,
  renderHomeIntentLauncher,
  renderLifecyclePanel,
  renderProjectContextChrome,
  renderRepoPopover,
  renderReviewPanel,
  renderRuntimePanel,
  renderSidebarRemoteStack,
  renderTopContextBars,
  renderTopbarHealthLight,
  renderTriShellTopbar,
  renderTriView,
  renderUiPacksDrawer,
  renderV8Sidebar,
  renderV8Workbench,
  requestUnregisterRepo,
  resolveCleanTabFromUrl,
  resolveEnvPillEngineText,
  runStreamingDemo,
  scheduleCleanSseRefresh,
  scheduleUiStateSave,
  selectCleanRepo,
  selectRepo,
  setSecurityTier,
  setSidebarPref,
  shouldShowFirstRunOnboarding,
  silentRefreshRepoAndState,
  startGuidedReview,
  startReplayOnboarding,
  switchCleanTab,
  switchTab,
  switchTriViewAndRender,
  syncAutoSidebarState,
  syncCleanModuleTabs,
  syncConsumerZeroDomGuard,
  syncDevDetailsForScenario,
  syncDevModeReturnBar,
  syncFirstRunOnboardingBar,
  syncLifecycleTabVisibility,
  syncModuleTabStageStates,
  syncPinnedSamplesFromEvalVault,
  syncRepoLifecycleOwnership,
  syncTopbarOverflowMenu,
  syncTriPanelVisibility,
  toggleCollabRailCollapsed,
  toggleDeveloperDetails,
  toggleEnvPopover,
  toggleUiMode,
  triggerInitTraceConfigGuide,
  updateTopbarSummary,
  v8Plain,
});

export { resolveInitialUiMode } from './app/state-and-dom.mjs';
export { buildRuntimeEmptyStateCard, buildRuntimeTargetsTable } from './app/runtime-and-lifecycle.mjs';

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  boot();
}
