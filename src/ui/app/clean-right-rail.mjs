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
// 右侧进展导航栏薄门面（重导出全部公开符号，保持调用方零改动）

export {
  computeEnvRailWarning,
  getEffectiveLifecycleProgress,
  railStatusSymbol,
} from './clean-rail-progress.mjs';
export { triggerInitTraceConfigGuide } from './clean-rail-navigation.mjs';
export {
  hydrateRepoReturnSamples,
  openCrossRoleReworkDialog,
} from './clean-rail-rework.mjs';
export { renderCleanRightProgressRail } from './clean-rail-panel.mjs';
