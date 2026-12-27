// @requirement REQ-STUDIO-019
// @feature STU001
// @feature STU022

/**
 * 三层标识、智能重名消歧与因果变更摘要共享纯函数门面（前后端同构，零 Node 内置依赖）。
 * 严禁使用中文间隔号 U+00B7，严禁硬编码个人模型偏好字面量。
 */

export {
  classifyWorkspaceFileGroup,
  describeDocumentIdentity,
  formatHumanStatus,
  humanizeDocumentBaseTitle,
  inferFileKindAndModuleArea,
  stripLeadingMachineIdPrefix,
} from './human-semantic-summary/identity.mjs';
export {
  classifyCapabilityModule,
  cleanChangeReasonText,
  formatEntityHoverTooltip,
  humanizeModelLabel,
  humanizeReleaseLabel,
  humanizeSessionDuty,
  summarizePathsByCapability,
} from './human-semantic-summary/labels-and-capability.mjs';
export {
  computeDisambiguatedLabels,
  disambiguateItems,
  extractPathDisambiguator,
  normalizeDisambigTitle,
  summarizeStructuredJsonForHumans,
} from './human-semantic-summary/structured-and-disambig.mjs';
export { deriveVersionLockRailNodeState } from './human-semantic-summary/version-lock-rail.mjs';
export {
  CANONICAL_PROFILE_SPEC_LABELS,
  deriveCanonicalProfileRoleLabel,
  humanizeCanonicalProfileSpec,
  humanizeCanonicalProfileSpecList,
} from './human-semantic-summary/profile-labels.mjs';
export {
  COMPLETED_STATUS_TOKENS,
  collectSpecStatusConflicts,
  compareDeterministicListItems,
  evaluateSpecSubtaskConflict,
  isCompletedStatus,
  normalizeCompletionStatusToken,
  reconcileSpecTaskStatusConflicts,
} from './human-semantic-summary/completion-status.mjs';
