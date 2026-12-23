// @requirement REQ-STUDIO-008
// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-019
// @feature STU011
// @feature STU012
// @feature STU020
// @feature STU022
// @scenario S-016
// @scenario S-017
// @scenario S-025
// @scenario S-027

export { ALL_COMPLETENESS_DIMENSIONS } from 'artifact-graph';

export {
  STUDIO_UI_STATE_SCHEMA_VERSION,
  STUDIO_RELEASE_POINTER_SCHEMA,
  STUDIO_SESSION_ENV_KEY,
  buildStudioChildEnv,
  getStudioNowMs,
  getStudioNowIso,
  resolveEffectiveRuntimeLlm,
  DIMENSION_LABELS_ZH,
  NON_REMOVABLE_PIPELINE_NODES,
  OPTIONAL_PIPELINE_NODES,
  DEFAULT_PIPELINE_NODES,
  RUNTIME_STORE_ERROR_CODES,
  computePathDigest,
  normalizeSliceId,
  resolveDefaultStudioPaths,
  assertSafePathWithinBase,
  assertNoSymlinkPath,
  resolveCanonicalWorkspaceRoot,
  resolveStudioRuntimeLayout,
  ensureStudioRuntimeDirs,
  writeAtomicWithFsync,
  enqueueForRoot,
  VersionLockQueue,
  defaultVersionLockQueue,
} from './runtime-store/core.mjs';

export {
  readBoundCredentialProfileSecret,
  bindExternalCredentialProfile,
  listBoundCredentialProfiles,
  loadBoundCredentialSecrets,
  updateCredentialHealthStatus,
} from './runtime-store/credentials.mjs';

export {
  readCurrentReleasePointer,
  bumpIterationVersionLabel,
  publishReleaseSnapshot,
  readReleaseManifest,
  switchCurrentReleasePointer,
  createPinnedBatchJob,
  readPinnedBatchJob,
  updatePinnedBatchJob,
  resolvePinnedReleaseSnapshot,
  listSafeReclaimableReleases,
  prepareCleanStagingTree,
  computeForwardImpactClosure,
  computeUpstreamClosure,
  evaluateRollbackSafety,
  validatePipelineAssembly,
} from './runtime-store/releases.mjs';

export {
  CLARIFY_CANONICAL_DIM_IDS,
  validateAndNormalizeClarifyDraft,
} from './runtime-store/clarify-draft.mjs';

export {
  parseArtifactDraftBlock,
} from './runtime-store/artifact-draft.mjs';

export {
  createDefaultSliceState,
  createEmptyUiState,
  sanitizeUiStateForDisk,
  migrateUiStateV1ToV2,
  readUiState,
  writeUiState,
  importLegacyWorkspaceStudioReadOnly,
} from './runtime-store/ui-state.mjs';

export {
  deriveLifecycleAndSubpathTree,
} from './runtime-store/lifecycle-tree.mjs';

export {
  acquireDaemonLock,
  updateDaemonLockMetadata,
  releaseDaemonLock,
  recoverInterruptedJobs,
  ensureStudioDaemon,
} from './runtime-store/daemon.mjs';

export {
  readIterationDraft,
  startNextIterationDraft,
  invalidateIterationDraftEvaluation,
  evaluateIterationDraft,
  discardIterationDraft,
  promoteIterationDraft,
} from './runtime-store/iterations.mjs';

export {
  CLARIFY_STATE_SCHEMA_VERSION,
  readClarifyState,
  writeClarifyState,
  abandonClarifyState,
  migrateLegacySessionClarifyDraftOnce,
  parseGrillMeTailBlock,
  applyGrillMeProposals,
} from './runtime-store/clarify-state.mjs';

export {
  PENDING_CONFIRM_SCHEMA_VERSION,
  readPendingConfirmStore,
  recordPendingConfirmForTxn,
  confirmPendingTransaction,
  clearPendingConfirmForTxn,
  analyzeSupersededPendingConfirms,
  pruneSupersededPendingConfirms,
  listReturnSamples,
  enqueueReturnSample,
  resolveReturnSample,
} from './runtime-store/confirm-samples.mjs';
