// @requirement REQ-STUDIO-019
// @feature STU002
// @feature STU022
// @scenario S-027

/**
 * 审阅台账状态管理入口门面（package.json exports["./review-state"]）。
 * 保持 100% 向后兼容导出，内部按无环 DAG 拆分于 ./review-state/*。
 */

export {
  DEFAULT_STUDIO_REVIEWS_PATH,
  LEGACY_WORKBENCH_REVIEWS_PATH,
  REVIEW_STATUS_META,
  VALID_DECISION_STATUSES,
  VALID_DISPOSITIONS,
  assertSafeObjectKeys,
  cleanString,
  computeEffectiveReviewStatus,
  countUnresolvedAnnotationsForTarget,
  emptyReviewStore,
  normalizeLegacyTargetKey,
  qualifyRepoTargetId,
  splitQualifiedTargetId,
  validateTargetId,
} from './review-state/targets.mjs';
export {
  readStudioReviewStore,
  writeStudioReviewStore,
} from './review-state/store.mjs';
export {
  applyAnnotationMutation,
  applyDecisionMutation,
  markReviewRevisionCommitted,
  markReviewRevisionDispatched,
  revertReviewRevisionToChangesRequested,
} from './review-state/mutations.mjs';
export {
  buildStudioReviewSummary,
  findNextGuidedReviewItem,
  isReviewDecisionStale,
  sortItemsForGuidedReview,
  summarizeRepoReviewProgress,
} from './review-state/summary.mjs';
