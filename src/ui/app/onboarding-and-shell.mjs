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

export {
  getConsumerZeroDomStashSize,
  getRealPublishedTools,
  getSidebarPref,
  hydrateCleanExploreSession,
  isCleanReadOnlyConsumer,
  isCleanShellActive,
  isReversibleColleaguePreview,
  resolveCleanTabFromUrl,
  setSidebarPref,
  syncConsumerZeroDomGuard,
  syncDevModeReturnBar,
  syncPinnedSamplesFromEvalVault,
} from './onboarding-shell-mode.mjs';
export {
  shouldShowFirstRunOnboarding,
  startReplayOnboarding,
  syncAutoSidebarState,
  syncFirstRunOnboardingBar,
} from './onboarding-shell-onboarding.mjs';
export {
  switchCleanTab,
  syncCleanModuleTabs,
  syncModuleTabStageStates,
} from './onboarding-shell-tabs.mjs';
export {
  renderCleanShell,
  selectCleanRepo,
} from './onboarding-shell-render.mjs';
export {
  scheduleCleanSseRefresh,
  silentRefreshRepoAndState,
} from './onboarding-shell-refresh.mjs';
