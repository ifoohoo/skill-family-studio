// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027
// 引导式工作台统一门面（薄门面导出，底层按单向 DAG 拆分于 ./guided-workbench/*.mjs）。

export {
  ALLOWED_STAGE_ACTIONS,
  WORKBENCH_SLICE_COLUMNS,
  WORKBENCH_SLICE_STATES,
} from './guided-workbench/shared.mjs';

export {
  extractBusinessRolesFromText,
  validateAndCleanRolePhrase,
} from './guided-workbench/sop-roles.mjs';

export {
  runSopReverseEngineering,
} from './guided-workbench/sop-reverse.mjs';

export {
  applyWorkbenchProfile,
  composeWorkbenchProfiles,
  composeWorkbenchProfilesWithCustom,
  getWorkbenchProfilesPayload,
} from './guided-workbench/profiles.mjs';

export {
  buildOrderedRemediationQueue,
} from './guided-workbench/remediation-queue.mjs';

export {
  buildSlicesBoardPayload,
} from './guided-workbench/slices-board.mjs';

export {
  invalidateCodeBackfillCache,
  readBackfillLedger,
  recordBackfillLedgerCoverage,
  sanitizeBackfillModuleIds,
  scanRepoCodeBackfill,
} from './guided-workbench/code-backfill.mjs';

export {
  startStageExecutionJob,
  subscribeExecutionJob,
} from './guided-workbench/stage-execution.mjs';
