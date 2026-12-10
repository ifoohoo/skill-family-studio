// @requirement REQ-STUDIO-017
// @feature STU020
// @scenario S-025
// handoff-collector 门面模块：保持原全部公开导出不变

export {
  CANONICAL_HANDOFF_HOSTS,
  HANDOFF_BUNDLE_SCHEMA_VERSION,
  HANDOFF_OPEN_MODES,
  HANDOFF_STATUS_ENUM,
  normalizeHandoffHostId,
} from './handoff-collector/shared.mjs';

export { collectWorkbuddyContext } from './handoff-collector/workbuddy-collector.mjs';

export {
  adoptHandoffToSession,
  collectHandoffBundle,
} from './handoff-collector/bundle-and-adopt.mjs';

export {
  ensureAntigravitySidecarConfig,
  startSidecarProxyServer,
  writeLatestHandoffPointer,
} from './handoff-collector/sidecar-proxy.mjs';
