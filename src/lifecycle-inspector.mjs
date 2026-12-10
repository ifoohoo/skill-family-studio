// @feature STU004
// @feature STU005
// @feature STU007
// lifecycle-inspector 门面模块：保持原全部公开导出不变

export {
  DEFAULT_LIFECYCLE_MODEL_REL,
  DEFAULT_LIFECYCLE_REGISTRY_REL,
  RING_SHORT_META,
  buildLifecycleRingMap,
} from './lifecycle-inspector/shared.mjs';

export {
  discoverLifecycleCollection,
  inspectLifecycleCollaboration,
  loadLifecycleSummary,
} from './lifecycle-inspector/collaboration.mjs';
