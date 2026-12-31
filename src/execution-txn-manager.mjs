// @requirement REQ-STUDIO-020
// @design design-studio-orchestrator-architecture
// @spec SPEC-STUDIO-ORCHESTRATOR-PARADIGM-20261204

/**
 * 执行事务管理器入口门面（package.json exports["./execution-txn"]）。
 * 保持 100% 向后兼容导出，内部按无环 DAG 拆分于 ./execution-txn-manager/*。
 */

export {
  DEFAULT_SKIP_DIRS,
  DERIVED_PROTECTED_REL_PATHS,
  TXN_SCHEMA_VERSION,
  createWriteLeaseManager,
  defaultWriteLeaseManager,
} from './execution-txn-manager/write-lease.mjs';
export {
  captureUnlimitedTreeSnapshot,
  diffTreeSnapshots,
} from './execution-txn-manager/snapshot.mjs';
export {
  ensureFixedDraftWorktree,
  syncDraftWorktreeToOverlay,
} from './execution-txn-manager/draft-worktree.mjs';
export {
  clearResolvedVersionLockWarningsForRoot,
  discardTransaction,
  executeWriteTransaction,
  isDocEditAllowedPath,
  listTransactions,
  readTransactionRecord,
  updateTransactionConfirmMetadata,
} from './execution-txn-manager/transaction.mjs';
export { readTransactionFileDiff } from './execution-txn-manager/txn-diff.mjs';
export {
  readFileModelProvenance,
  recordTxnModelProvenance,
  resetFileModelProvenanceBaseline,
} from './execution-txn-manager/model-provenance.mjs';
