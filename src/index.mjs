// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-022
// @feature STU001
// @feature STU002
// @feature STU003
// @feature STU004
// @feature STU005
// @feature STU006
// @feature STU007
// @feature STU008
// @feature STU009
// @feature STU010
// @feature STU011
// @feature STU012
// @feature STU013
// @feature STU014
// @feature STU015
// @feature STU016
// @feature STU017
// @feature STU018
// @feature STU019
// @feature STU020
// @feature STU021
// @feature STU022
// @feature STU024
// @scenario S-027
// @scenario S-029

export {
  DEFAULT_STUDIO_REVIEWS_PATH,
  LEGACY_WORKBENCH_REVIEWS_PATH,
  REVIEW_STATUS_META,
  VALID_DECISION_STATUSES,
  VALID_DISPOSITIONS,
  applyAnnotationMutation,
  applyDecisionMutation,
  buildStudioReviewSummary,
  computeEffectiveReviewStatus,
  countUnresolvedAnnotationsForTarget,
  emptyReviewStore,
  findNextGuidedReviewItem,
  markReviewRevisionCommitted,
  markReviewRevisionDispatched,
  qualifyRepoTargetId,
  readStudioReviewStore,
  revertReviewRevisionToChangesRequested,
  sortItemsForGuidedReview,
  splitQualifiedTargetId,
  summarizeRepoReviewProgress,
  validateTargetId,
  writeStudioReviewStore,
} from './review-state.mjs';

export {
  DEFAULT_LAYERS,
  computeAdaptiveGraphLayout,
  computeEdgePath,
  pickDefaultArtifactNode,
} from './graph-layout.mjs';

export {
  GROUP_LABELS,
  buildRepoTestSuite,
  discoverStudioRepos,
  inspectProjectRepo,
  listRepoDirectoryTree,
  loadStudioWorkspaceConfig,
  readRepoArchifyAsset,
  readRepoDocument,
  readRepoPreviewFile,
  registerStudioRepo,
  resolveGroupLabel,
  resolveStudioScanRoots,
  unregisterStudioRepo,
  updateStudioRepoMeta,
} from './ecosystem.mjs';

export {
  allocateNextArtifactIdForType,
  allocateNextRequirementId,
  applyMultiArtifactDraft,
  buildMultiArtifactDraftPreview,
  buildRequirementDecomposeDraft,
  checkRequirementDuplicates,
  createRequirementEntry,
  inspectRepoArtifactMeta,
  listInteractiveRequirements,
  readRepoArtifactEditable,
  updateRepoArtifactRecord,
  updateRequirementDisposition,
  updateRequirementRecord,
  updateRequirementStatus,
} from './requirements-manager.mjs';

export {
  StudioTestSuiteRunner,
  AMBIGUOUS_BINDING_LABEL,
  REMOTE_ONLY_LABEL,
  applyRemoteNonNodeBindings,
  attachBoundScriptsToE2eSpecs,
  computeRepoCompositeFingerprint,
  computeRepoCompositeFingerprintDetails,
  computeSourceFingerprint,
  extractJunitExplicitFileBindings,
  getRepoLiveTestStatus,
  isRemoteNonNodeTestFile,
  normalizeExplicitFileBindings,
  parseSourceAnnotationTargets,
  resolveRemoteNonNodeBinding,
} from './test-suite-runner.mjs';
export {
  CAUSAL_ACCEPTANCE_SCHEMA_VERSION,
  CAUSAL_ANOMALY_ORDER,
  CAUSAL_ROW_SPECS,
  CAUSAL_VERDICTS,
  CHECK_GATES_SCHEMA_VERSION,
  buildCausalAcceptance,
  selectPrimaryRunRecord,
  summarizeCausalAcceptance,
} from './guard/causal-acceptance.mjs';

export {
  computeFoundationBaseline,
  evaluateRepoFoundationAlignment,
  globToRegExp,
  inspectDownstreamExecutionReceipt,
  inspectDownstreamLockFreshness,
  inspectInternalCodeLocks,
  inspectPortfolioAllocations,
  inspectRepoAlignment,
  inspectUpstreamBindings,
  resolveRepoTier,
  sha256FilePrefixed,
} from './alignment-inspector.mjs';

export {
  STUDIO_GUIDE_MODEL,
  renderUserGuideMarkdown,
} from './guide-content.mjs';

export {
  escapeHtml,
  renderMarkdownToHtml,
  renderMermaidOffline,
  sanitizePublicText,
} from './markdown-render.mjs';

export {
  computePathDigest,
  initWorkspaceConfig,
  inspectPreEntryReadiness,
  inspectSetup,
} from './setup-advisor.mjs';

export {
  FLEET_DATA_SOURCE_ROLE,
  buildSandboxFleetSample,
  collectSessionFleet,
  parseAntigravityTranscript,
  parseClaudeSessionJsonl,
  parseCodexSessionJsonl,
  sanitizeFleetText,
} from './session-fleet.mjs';

export {
  DEFAULT_LOCK_WARN_MS,
  FOUNDATION_RUNTIME_REGISTRY_PATH,
  LEGACY_RUNTIME_REGISTRY_PATH,
  STUDIO_RUNTIME_REGISTRY_PATH,
  collectStudioRuntimeView,
  loadMergedMonitorTargets,
  parsePlanSummary,
  registerMonitorTarget,
  removeMonitorTarget,
  runSandboxExercise,
  summarizeWorkspaceRuntime,
} from './runtime-bridge.mjs';

export {
  collectStudioSnapshot,
  createStudioServer,
  isSafeLoopbackHost,
  isSafeLoopbackOrigin,
  normalizeStudioTab,
  runStudioDoctor,
} from './server.mjs';

export {
  DEFAULT_LIFECYCLE_MODEL_REL,
  DEFAULT_LIFECYCLE_REGISTRY_REL,
  RING_SHORT_META,
  buildLifecycleRingMap,
  discoverLifecycleCollection,
  inspectLifecycleCollaboration,
  loadLifecycleSummary,
} from './lifecycle-inspector.mjs';

export {
  ROLLOUT_MATRIX_COLUMNS,
  probeBootstrapRolloutMatrix,
} from './rollout-matrix-inspector.mjs';

export {
  HUB_STARTER_BLUEPRINT_TEMPLATES,
  executeStudioTemplateScaffold,
  listStudioWizardCatalog,
  previewStudioTemplateScaffold,
  resolveWizardTargetLocation,
} from './template-wizard.mjs';

export {
  SAMPLE_TRIAL_PRESETS,
  collectStudioTrialsView,
  runSampleTrial,
} from './stb-bridge.mjs';

export {
  ALLOWED_STAGE_ACTIONS,
  WORKBENCH_SLICE_COLUMNS,
  WORKBENCH_SLICE_STATES,
  applyWorkbenchProfile,
  buildOrderedRemediationQueue,
  buildSlicesBoardPayload,
  composeWorkbenchProfiles,
  getWorkbenchProfilesPayload,
  runSopReverseEngineering,
  startStageExecutionJob,
  subscribeExecutionJob,
} from './guided-workbench.mjs';

export {
  discoverNode22Executable,
  inspectAppInstallStatus,
  installDesktopApp,
  launchStandaloneAppWindow,
  resolveDefaultStudioPaths,
  uninstallDesktopApp,
} from './app-installer.mjs';

export {
  ALLOWED_PIPELINE_STAGES,
  EXPLORE_CANONICAL_HOST_IDS,
  EXPLORE_STREAM_EVENT_TYPES,
  WorkspaceSessionRegistry,
  activateSkillToHosts,
  buildDeterministicArtifactContextSummary,
  distillExploratoryToDraftSkill,
  evaluateHeterogeneousReviewEligibility,
  getPipelineJobSnapshot,
  getStudioEnvironmentState,
  listExploreMentions,
  normalizeExploreHostId,
  normalizeExploreSessionRecord,
  pauseManagedPipelineJob,
  resumeManagedPipelineJob,
  runExploratoryChatTurn,
  startManagedPipelineJob,
  subscribePipelineJob,
  updateStudioEnvironmentConfig,
  readPreferencesSafe,
  writePreferencesSafe,
  updatePreferencesSafe,
  resolvePreferencesHome,
  resolveEffectiveHostSelection,
  DEFAULT_HOST_PRIORITY,
} from './stage-pipeline.mjs';

export {
  ALL_COMPLETENESS_DIMENSIONS,
  CLARIFY_CANONICAL_DIM_IDS,
  CLARIFY_STATE_SCHEMA_VERSION,
  DEFAULT_PIPELINE_NODES,
  DIMENSION_LABELS_ZH,
  NON_REMOVABLE_PIPELINE_NODES,
  OPTIONAL_PIPELINE_NODES,
  PENDING_CONFIRM_SCHEMA_VERSION,
  RUNTIME_STORE_ERROR_CODES,
  STUDIO_RELEASE_POINTER_SCHEMA,
  STUDIO_UI_STATE_SCHEMA_VERSION,
  VersionLockQueue,
  abandonClarifyState,
  acquireDaemonLock,
  applyGrillMeProposals,
  assertNoSymlinkPath,
  assertSafePathWithinBase,
  bindExternalCredentialProfile,
  bumpIterationVersionLabel,
  clearPendingConfirmForTxn,
  computeForwardImpactClosure,
  computeUpstreamClosure,
  confirmPendingTransaction,
  createDefaultSliceState,
  createEmptyUiState,
  createPinnedBatchJob,
  defaultVersionLockQueue,
  deriveLifecycleAndSubpathTree,
  discardIterationDraft,
  enqueueForRoot,
  enqueueReturnSample,
  ensureStudioDaemon,
  ensureStudioRuntimeDirs,
  evaluateIterationDraft,
  evaluateRollbackSafety,
  getStudioNowIso,
  getStudioNowMs,
  resolveEffectiveRuntimeLlm,
  importLegacyWorkspaceStudioReadOnly,
  invalidateIterationDraftEvaluation,
  listBoundCredentialProfiles,
  listReturnSamples,
  listSafeReclaimableReleases,
  loadBoundCredentialSecrets,
  migrateLegacySessionClarifyDraftOnce,
  migrateUiStateV1ToV2,
  normalizeSliceId,
  parseArtifactDraftBlock,
  parseGrillMeTailBlock,
  prepareCleanStagingTree,
  promoteIterationDraft,
  publishReleaseSnapshot,
  readBoundCredentialProfileSecret,
  readClarifyState,
  readCurrentReleasePointer,
  readIterationDraft,
  readPendingConfirmStore,
  readPinnedBatchJob,
  readReleaseManifest,
  readUiState,
  recordPendingConfirmForTxn,
  recoverInterruptedJobs,
  releaseDaemonLock,
  resolveCanonicalWorkspaceRoot,
  resolvePinnedReleaseSnapshot,
  resolveReturnSample,
  resolveStudioRuntimeLayout,
  sanitizeUiStateForDisk,
  startNextIterationDraft,
  switchCurrentReleasePointer,
  updateCredentialHealthStatus,
  updateDaemonLockMetadata,
  updatePinnedBatchJob,
  validateAndNormalizeClarifyDraft,
  validatePipelineAssembly,
  writeAtomicWithFsync,
  writeClarifyState,
  writeUiState,
} from './runtime-store.mjs';

export {
  SENSITIVE_HEADER_RE,
  SHEET_GUARD_ERROR_CODES,
  buildDeterministicZipBuffer,
  buildSimpleXlsxBuffer,
  computeHumanOracleDigest,
  computeShannonEntropy,
  evaluateGroupedInvoiceBundle,
  exportSignoffAuditExcel,
  extractLiteralsAndNegations,
  generateSyntheticWorkbookSurrogate,
  inspectPublicChatSensitivity,
  inspectWorkbookSheets,
  maskPublicCloudNumericLiterals,
  maskSensitiveLiterals,
  parseCoordinateAnchor,
  pinSampleAsRegressionGate,
  redactAndStoreEvalCase,
  resolveHumanizeProvider,
  resolveNumericThresholdSpec,
  runBlindEvalWithGate,
  runHumanizeRewriteWithGuard,
  scanSelectedSheetsSensitivity,
  storePrivateSample,
  streamSheetPage,
  unpinSampleFromRegressionGate,
  validateBlindEvalGate,
  verifyLiteralPreservation,
} from './sheet-guard.mjs';

export {
  BLIND_EVAL_ERROR_CODES,
  executeBlindEvalSuite,
  formatBlindEvalTrackKey,
  isPureDocsExemptRepo,
  listEvalVaultCases,
  readBlindEvalReceipt,
  upsertEvalVaultCase,
} from './blind-eval-runner.mjs';

export {
  AppDaemonSupervisor,
  WEBAPP_ERROR_CODES,
  createWebappSupervisor,
} from './webapp-supervisor.mjs';

export {
  PROCESS_BRIDGE_ERROR_CODES,
  buildProcessDraftWithOpenBreakpoints,
  importMeetingPackageHtml,
  mountProcessGovernanceProfile,
  runL3ReleasePreflight,
  runResidentE2eSession,
  snapshotSourceChecksums,
  verifySourceFilesUnchanged,
} from './process-meeting-bridge.mjs';

export {
  RUNTIME_LLM_INSTALL_GUIDE,
  SKILLPACK_ERROR_CODES,
  SUPPORTED_RUNTIME_LLM_HOSTS,
  VALID_RUNTIME_LLM_VALUES,
  exportLockedConsumerFeedback,
  inspectSkillpackBuffer,
  packSkillpack,
  resolveContainedPackPath,
  syncSkillToLocalHosts,
  unpackAndInstallSkillpack,
  validateRuntimeLlmDeclaration,
} from './skillpack-bundler.mjs';

export {
  ALLOWED_COMMERCIAL_SAFE_LICENSES,
  FORBIDDEN_PACK_DEPENDENCIES,
  OFFICIAL_UI_PACK_SPECS,
  UI_PACK_ERROR_CODES,
  assertZeroBareSpecifiers,
  buildOfficialUiPackArchive,
  buildUstarTarGz,
  computeUiPackDigest,
  evaluateSpdxExpression,
  installUiPack,
  listUiPacks,
  parseUstarTarGz,
  removeUiPack,
  resolveUiPacksBaseDir,
  validatePackLicenseAndDependencies,
  verifyUiPack,
} from './ui-packs-manager.mjs';

export {
  CANONICAL_HANDOFF_HOSTS,
  HANDOFF_BUNDLE_SCHEMA_VERSION,
  HANDOFF_OPEN_MODES,
  HANDOFF_STATUS_ENUM,
  adoptHandoffToSession,
  collectHandoffBundle,
  collectWorkbuddyContext,
  ensureAntigravitySidecarConfig,
  normalizeHandoffHostId,
  startSidecarProxyServer,
  writeLatestHandoffPointer,
} from './handoff-collector.mjs';

export {
  CANONICAL_HOST_IDS,
  DEFAULT_DND_WINDOW,
  SOURCE_PRIORITY_ORDER,
  TASK_SESSION_BINDINGS_SCHEMA,
  VALID_MODEL_TIERS,
  bindSessionToTask,
  buildTaskSessionOrchestration,
  computeTrueWindowMetrics,
  deriveBusinessTaskTree,
  executeFleetBatchAction,
  normalizeCanonicalHostId,
  readTaskBindingsStore,
  reanchorOnMerge,
  registerAnchorSession,
  resolveAnchorSessionIndex,
  resolveContextWindowTokens,
  scoreSessionToTask,
} from './task-session-binding.mjs';

export {
  classifyCapabilityModule,
  cleanChangeReasonText,
  computeDisambiguatedLabels,
  describeDocumentIdentity,
  disambiguateItems,
  extractPathDisambiguator,
  formatEntityHoverTooltip,
  formatHumanStatus,
  humanizeDocumentBaseTitle,
  humanizeModelLabel,
  humanizeReleaseLabel,
  humanizeSessionDuty,
  inferFileKindAndModuleArea,
  stripLeadingMachineIdPrefix,
  summarizePathsByCapability,
  summarizeStructuredJsonForHumans,
} from './human-semantic-summary.mjs';

export {
  DEFAULT_SKIP_DIRS,
  DERIVED_PROTECTED_REL_PATHS,
  TXN_SCHEMA_VERSION,
  captureUnlimitedTreeSnapshot,
  createWriteLeaseManager,
  defaultWriteLeaseManager,
  diffTreeSnapshots,
  discardTransaction,
  ensureFixedDraftWorktree,
  executeWriteTransaction,
  listTransactions,
  syncDraftWorktreeToOverlay,
} from './execution-txn-manager.mjs';

export {
  SUPPORTED_WEB_USABILITY_STAGES,
  WEB_USABILITY_DISPOSITION_STATUSES,
  WEB_USABILITY_GATE_MODES,
  WEB_USABILITY_REQUIRED_ALLOW_DECISIONS,
  WEB_USABILITY_THREE_COLUMNS,
  buildSelfDogfoodIsolationEnv,
  computeCurrentInputsDigest,
  disposeWebUsabilityFinding,
  evaluateWebUsabilityReceiptDecision,
  evaluateWebUsabilityStageGate,
  inspectWebUsabilityStatus,
  resolveBlindwalkBin,
  resolveLcWalkerModule,
  resolveRunDirById,
  resolveWebCaptureBin,
  runWebUsabilityCheck,
  skipWebUsabilityGate,
  validateWebUsabilityProjectConfig,
} from './web-usability-bridge.mjs';
