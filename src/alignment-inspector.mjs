// @feature STU005
// 跨仓双向对齐检查器公开门面（薄转发层，保持原有全部导出符号与行为 100% 一致）。

export {
  DEFAULT_SUPPORT_REPO_NAMES,
  TRACKED_FOUNDATION_PACKAGES,
  compareSemverTuple,
  computeFoundationBaseline,
  evaluateRepoFoundationAlignment,
  formatSemverTuple,
  parseSemverTuple,
  readRepoTrackedDependencies,
  resolveRepoTier,
} from './alignment-inspector/foundation.mjs';
export {
  inspectDownstreamExecutionReceipt,
  inspectDownstreamLockFreshness,
  inspectInternalCodeLocks,
} from './alignment-inspector/locks-and-receipts.mjs';
export {
  inspectPortfolioAllocations,
  inspectRepoAlignment,
  inspectUpstreamBindings,
} from './alignment-inspector/portfolio-and-bindings.mjs';
export {
  globToRegExp,
  sha256FilePrefixed,
} from './alignment-inspector/shared.mjs';
