// @requirement REQ-STUDIO-019
// @feature STU002
// @feature STU005
// @feature STU022
// @scenario S-027

export {
  checkRequirementDuplicates,
  listInteractiveRequirements,
} from './requirements-manager/query.mjs';

export {
  allocateNextRequirementId,
  createRequirementEntry,
  updateRequirementDisposition,
  updateRequirementStatus,
} from './requirements-manager/mutations.mjs';

export {
  allocateNextArtifactIdForType,
  applyMultiArtifactDraft,
  buildMultiArtifactDraftPreview,
  buildRequirementDecomposeDraft,
  inspectRepoArtifactMeta,
} from './requirements-manager/downstream.mjs';

export {
  readRepoArtifactEditable,
  updateRepoArtifactRecord,
  updateRequirementRecord,
} from './requirements-manager/artifact-edit.mjs';
