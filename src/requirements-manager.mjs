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
} from './requirements-manager/mutations.mjs';
