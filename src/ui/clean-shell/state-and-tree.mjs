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
  CLARIFY_DIM_META,
  CLARIFY_DIM_META_ENGINEERING,
  SUPPORTED_CLI_POOL,
  ensureCleanShellState,
  extractErrorCodeAndStatus,
  extractNumbersAndComparators,
  formatHumanDurationMs,
  formatStudioHostLabel,
  getClarifyDimMetaForProfile,
  normalizeClarifyDimKey,
  normalizeCleanSliceId,
  readClarifyDimensionEntry,
  summarizeShortCriterionTitle,
} from './state-tree-core.mjs';

export {
  bucketTreeCategoryItemsBySharedPrefix,
  buildRepoMentionCandidates,
  formatTreeBaseName,
  insertTokenIntoComposer,
  normalizeTreeEntries,
  pickDefaultPreviewPath,
  readDialogueTreePref,
  resolveReqTargetDisplay,
  writeDialogueTreePref,
} from './state-tree-repo-tree.mjs';

export {
  buildInlineUiPackBar,
  getRequiredUiPackForPreview,
  hydrateSessionTurnsFromPayload,
  resolveEnvData,
  syncEnvDataOverride,
} from './state-tree-session-packs.mjs';
