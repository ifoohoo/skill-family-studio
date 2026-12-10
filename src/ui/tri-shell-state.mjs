// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU018
// @feature STU019
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-017
// @scenario S-023
// @scenario S-024
// @scenario S-025
// @scenario S-026
// @scenario S-027
// 三态壳层状态、词汇守卫、图闭合门禁与实时通道门面（Facade）。

export {
  DENSITY_MODES,
  ENTRY_ROLES,
  SUPPORTED_AGENT_HOSTS,
  TRI_VIEWS,
  applyVocabularyGuard,
  computeTrueWindowStats,
  discardAssetIterationDraft,
  isPlainLanguageMode,
  normalizeAgentHost,
  promoteAssetDraftRelease,
  resolveInitialDensityState,
  scanJargonHits,
  startAssetIterationDraft,
} from './tri-shell-state/density-and-vocab.mjs';

export {
  ALL_COMPLETENESS_DIMENSIONS,
  ARTIFACT_KINDS,
  ARTIFACT_KIND_LABELS,
  COMPLETENESS_DIMENSION_LABELS,
  DEFAULT_PIPELINE_NODES,
  FIRST_RUN_ONBOARDING_STEPS,
  NON_REMOVABLE_PIPELINE_NODES,
  V1_WIZARD_STEPS,
  buildLockedEditEntry,
  checkLiteralFidelity,
  extractNumbersAndComparators,
  getArtifactKindLabel,
  getModuleSwitcherLayout,
  normalizeLegacyDevTab,
  normalizeOnboardingState,
  normalizeSliceId,
} from './tri-shell-state/schema-and-fidelity.mjs';

export {
  createDefaultNavigationState,
  createDefaultSliceState,
  createDemoMultiSlicePreset,
  resolveInitialScreenMode,
  resolveInitialTriView,
} from './tri-shell-state/slice-and-screen-state.mjs';

export {
  createDebouncedUiStateSaver,
  discardSliceDraft,
  editSliceInWizard,
  inspectSliceInOverview,
  serializeUiStateForPersistence,
  switchSliceKindLossless,
  switchTriView,
} from './tri-shell-state/mutations-and-persistence.mjs';

export {
  callV1ApiWithFallback,
  canPromoteSliceRelease,
  computeForwardImpactClosure,
  computeUpstreamClosure,
  evaluateRollbackSafety,
  getBlindEvalStats,
  validatePipelineAssembly,
} from './tri-shell-state/graph-and-gates.mjs';

export {
  TONE_TO_STATUS_DOT,
  appendLastEventIdParam,
  createIdCodeNode,
  createResilientEventSource,
  createStatusBadgeNode,
  createStatusDotNode,
  createStudioTabSync,
  formatTestCaseDisplayId,
  stripUiEmoji,
} from './tri-shell-state/dom-and-realtime.mjs';
