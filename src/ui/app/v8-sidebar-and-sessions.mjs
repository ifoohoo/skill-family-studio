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
// 侧栏与协作会话薄门面（重导出全部公开符号，保持调用方零改动）

export {
  ensureV8State,
  fetchRealOrchestration,
  getActiveAsset,
  getScenarioKey,
  getScenarioTurns,
  loadWideGridPageData,
  openQuickDocModal,
  openRealProjectInStudio,
  syncDevDetailsForScenario,
  v8Plain,
} from './v8-sessions-state.mjs';
export {
  fetchUiPacksState,
  handleInstallOrEnablePack,
  renderUiPacksDrawer,
} from './v8-sessions-packs.mjs';
export {
  loadStudioSessionsForRepo,
  openAnchorCollaborationSession,
  reconcileSidebarSessionPendingState,
} from './v8-sessions-collab.mjs';
export { renderV8Sidebar } from './v8-sessions-sidebar.mjs';
export { renderSidebarRemoteStack } from './v8-sessions-remote.mjs';
export { requestUnregisterRepo } from './v8-sessions-repos.mjs';
