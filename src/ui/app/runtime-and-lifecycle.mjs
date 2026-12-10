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
// 薄门面导出：保持 runtime-and-lifecycle 公开 API 100% 等价。

export {
  buildRuntimeEmptyStateCard,
  buildRuntimeTargetsTable,
} from './runtime-lifecycle-widgets.mjs';
export { renderRuntimePanel } from './runtime-lifecycle-runtime.mjs';
export {
  openExecDrawer,
  renderActiveTab,
  renderExecDrawer,
  renderLifecyclePanel,
} from './runtime-lifecycle-lifecycle.mjs';
