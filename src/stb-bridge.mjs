// @requirement REQ-STUDIO-019
// @feature STU003
// @feature STU008
// @feature STU022
// @scenario S-013
// @scenario S-027
// STB 会话追溯与执行驱动桥接层统一薄门面出口。

export {
  consumeDriverCsrfToken,
  issueDriverCsrfToken,
  resolveWorkspaceDriverPaths,
} from './stb-bridge/csrf-and-driver.mjs';
export {
  bindStbToStateEnvelope,
  summarizeStbEntry,
} from './stb-bridge/envelope-and-summary.mjs';
export {
  collectStudioStbView,
  runLiveStbAuditDemo,
} from './stb-bridge/live-audit.mjs';
export {
  SAMPLE_TRIAL_PRESETS,
  collectStudioTrialsView,
  runSampleTrial,
} from './stb-bridge/sample-trials.mjs';
