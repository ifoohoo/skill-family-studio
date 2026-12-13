// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027

/**
 * 单窗引导向导前端薄门面入口，保持全部公开导出 100% 等价。
 */

export { renderCodeBackfillView } from './guided-workbench/code-backfill-view.mjs';
export { mountExecutionDrawer } from './guided-workbench/execution-drawer.mjs';
export { renderProfilesQaView, renderRemediationView } from './guided-workbench/profiles-and-remediation.mjs';
export { renderSlicesBoardView } from './guided-workbench/slices-board.mjs';
export { renderSopReverseView } from './guided-workbench/sop-reverse.mjs';
export { mountGuidedWorkbenchPanel } from './guided-workbench/workbench-panel.mjs';
