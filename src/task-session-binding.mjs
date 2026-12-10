// @requirement REQ-STUDIO-018
// @feature STU021
// @scenario S-026
// 任务-会话双向绑定引擎统一门面（薄门面导出，底层按单向 DAG 拆分于 ./task-session-binding/*.mjs）。

export {
  CANONICAL_HOST_IDS,
  DEFAULT_DND_WINDOW,
  SOURCE_PRIORITY_ORDER,
  TASK_SESSION_BINDINGS_SCHEMA,
  TIME_WINDOW_BUFFER_MS,
  VALID_MODEL_TIERS,
  computeTrueWindowMetrics,
  normalizeCanonicalHostId,
  resolveContextWindowTokens,
} from './task-session-binding/constants-and-metrics.mjs';

export {
  deriveBusinessTaskTree,
} from './task-session-binding/task-tree.mjs';

export {
  readTaskBindingsStore,
  scoreSessionToTask,
} from './task-session-binding/store-and-scoring.mjs';

export {
  buildTaskSessionOrchestration,
} from './task-session-binding/orchestration.mjs';

export {
  bindSessionToTask,
  executeFleetBatchAction,
} from './task-session-binding/actions.mjs';

export {
  reanchorOnMerge,
  registerAnchorSession,
  resolveAnchorSessionIndex,
} from './task-session-binding/anchor-index.mjs';
