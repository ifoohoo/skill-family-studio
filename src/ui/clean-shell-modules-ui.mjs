// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture

export {
  areModuleExitAssertionsAllPassed,
  renderCanonicalPageSummaryStrip,
  renderStage2InlineSubTabs,
} from './clean-shell/shared-dom.mjs';
export { sanitizeHtmlSrcdocForPreview } from './clean-shell/sensitivity-guard.mjs';
export { ensureCleanShellState, hydrateSessionTurnsFromPayload } from './clean-shell/state-and-tree.mjs';
export { ensureWebUsabilityStatusLoaded, renderWebUsabilityPanel } from './clean-shell/web-usability-panel.mjs';
export { resolveActiveTestStatusQuery } from './clean-shell/tests-module.mjs';
export { mountCleanDialogueModule } from './clean-shell/dialogue-module.mjs';
export { mountCleanRequirementsModule } from './clean-shell/requirements-module.mjs';
export { mountCleanGraphModule } from './clean-shell/graph-module.mjs';
export { mountCleanTestsModule } from './clean-shell/tests-module.mjs';
export { mountCleanOrchestrationModule } from './clean-shell/orchestration-module.mjs';
export { mountCleanReleaseModule } from './clean-shell/release-module.mjs';
