// @requirement REQ-STUDIO-019
// @feature STU005
// @feature STU002
// @feature STU022
// @scenario S-027
// 测试套件运行器公开门面（薄转发层，保持原有全部导出符号与行为 100% 一致）。

export {
  computeRepoCompositeFingerprint,
  computeRepoCompositeFingerprintDetails,
  computeSourceFingerprint,
} from './test-suite-runner/fingerprint.mjs';
export { getRepoLiveTestStatus } from './test-suite-runner/discovery-and-status.mjs';
export { StudioTestSuiteRunner } from './test-suite-runner/runner-class.mjs';
