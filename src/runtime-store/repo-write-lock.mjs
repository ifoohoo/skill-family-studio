// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// 仓库级单写者锁与运行记录门面（模块化重导出）。

export {
  ACTIVE_RUN_SCHEMA_VERSION,
  SUPPORTED_ACTIVE_RUN_SCHEMA_VERSIONS,
  QUEUE_STATE_SCHEMA_VERSION,
  EXECUTION_LOCK_SCHEMA_VERSION,
  DEFAULT_QUEUE_MUTEX_TIMEOUT_MS,
  DEFAULT_ACTIVE_RUN_KIND,
  DEFAULT_SESSION_MARKER,
  isPidAlive,
  getProcessStartedAt,
  getCurrentProcessStartedAt,
  resolveRepoRunLockPaths,
  validateActiveRunRecord,
  inspectActiveRunRecord,
  readActiveRun,
  writeActiveRun,
  isActiveRunHolderAlive,
  acquireExecutionMutex,
  releaseExecutionMutex,
} from './repo-lock-primitives.mjs';

export {
  withQueueStateMutex,
  readQueueState,
  writeQueueState,
  readQueueStateForRepo,
} from './repo-queue-state.mjs';

export {
  recoverActiveRun,
  recoverStaleActiveRun,
  cleanupCorruptActiveRun,
  releaseActiveRun,
  removeActiveRun,
  recoverRepoActiveRun,
  releaseRepoActiveRun,
} from './repo-active-run-recovery.mjs';

export {
  enqueueWriteRun,
  getRunStatus,
  cancelQueuedRun,
  resumeQueuedRuns,
  runWithRepoWriteLock,
  withRepoWriteLock,
  createRepoWriteLockManager,
  defaultRepoWriteLockManager,
  enqueueRun,
  cancelRun,
  resumeRunQueue,
  queryRunStatus,
} from './repo-run-queue.mjs';

export {
  RUN_RECORD_SCHEMA_VERSION,
  DEFAULT_TERMINAL_RETENTION_MS,
  TERMINAL_RUN_STATUSES,
  RUN_STATUSES,
  generateRunId,
  sanitizeRunParams,
  isTerminalRunStatus,
  isRecordRetained,
  computeParamsDigest,
  readRunRecord,
  readRunRecordSafe,
  writeRunRecord,
  createQueuedRunRecord,
  updateRunRecord,
  listRunRecords,
  findRunRecordByIdempotencyKey,
  pruneExpiredRunRecords,
  readRunRecords,
  pruneRunRecords,
  getRunRecordsDir,
  getRunRecordPath,
} from './run-records.mjs';

export const LOCK_ACTIVE_RUN_SCHEMA_VERSION = 1;
export const LOCK_QUEUE_STATE_SCHEMA_VERSION = 1;
export const LOCK_RUN_RECORD_SCHEMA_VERSION = 1;
