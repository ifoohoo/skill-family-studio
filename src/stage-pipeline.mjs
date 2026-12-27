// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU018
// @feature STU022
// @scenario S-015
// @scenario S-023
// @scenario S-027

export { adoptHandoffToSession } from './handoff-collector.mjs';

export {
  ALLOWED_PIPELINE_STAGES,
  DEFAULT_HOST_PRIORITY,
  loadExecutionDriver,
  getStudioEnvironmentState,
  updateStudioEnvironmentConfig,
  readPreferencesSafe,
  writePreferencesSafe,
  updatePreferencesSafe,
  resolvePreferencesHome,
  resolveEffectiveHostSelection,
  computeCliEnvProbeConfigDigest,
  selectEffectiveHostId,
  extractTextFromJsonlTranscript,
  readManagedReplyFromTrace,
} from './stage-pipeline/environment.mjs';

export {
  preparePipelineDraftSandbox,
  buildManagedSessionMetadata,
  resolveHostForExecution,
} from './stage-pipeline/sandbox.mjs';

export {
  EXPLORE_CANONICAL_HOST_IDS,
  EXPLORE_STREAM_EVENT_TYPES,
  normalizeExploreHostId,
  listExploreMentions,
  buildAnchorArtifactPromptContext,
  buildDeterministicArtifactContextSummary,
  evaluateHeterogeneousReviewEligibility,
  normalizeExploreSessionRecord,
} from './stage-pipeline/session-helpers.mjs';

export {
  readExploreClarifySession,
  saveExploreClarifyDraft,
  abandonExploreClarifyDraft,
  runExploratoryChatTurn,
} from './stage-pipeline/explore-chat.mjs';

export { tryParseJsonPayload, distillExploratoryToDraftSkill } from './stage-pipeline/distill.mjs';

export { parseReviewerOutput } from './stage-pipeline/stage-helpers.mjs';

export {
  activateSkillToHosts,
  startManagedPipelineJob,
  pauseManagedPipelineJob,
  resumeManagedPipelineJob,
  subscribePipelineJob,
  getPipelineJobSnapshot,
} from './stage-pipeline/jobs.mjs';

export { WorkspaceSessionRegistry } from './stage-pipeline/session-registry.mjs';
