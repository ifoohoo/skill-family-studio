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
export {
  discoverRepoTestFiles,
  discoverRepoTestFilesDetailed,
  getRepoLiveTestStatus,
} from './test-suite-runner/discovery-and-status.mjs';
export {
  REMOTE_RECOMMENDED_COMMAND,
  extractJunitExplicitFileBindings,
  normalizeExplicitFileBindings,
  parseRemoteReceiptPayload,
  readEvaluatedRemoteTestReceipt,
  readStoredRemoteReceiptFileBindings,
  saveRemoteTestReceipt,
} from './test-suite-runner/remote-receipts.mjs';
export {
  AMBIGUOUS_BINDING_LABEL,
  REMOTE_ONLY_LABEL,
  applyRemoteNonNodeBindings,
  attachBoundScriptsToE2eSpecs,
  isRemoteNonNodeTestFile,
  parseExplicitTargetList,
  parseSourceAnnotationTargets,
  resolveRemoteNonNodeBinding,
} from './test-suite-runner/remote-binding.mjs';
export { StudioTestSuiteRunner } from './test-suite-runner/runner-class.mjs';
export {
  computeUiSourceContentDigest,
  createThreeTrackReviewAssignment,
  isThreeTrackEligible,
  recordThreeTrackReview,
  resolveThreeTrackReviewsPath,
} from './test-suite-runner/three-track-probe.mjs';

import { probeThreeTrackSummary as probeThreeTrackSummaryCore } from './test-suite-runner/three-track-probe.mjs';
import { projectA2Value } from './i18n/a2-projection.mjs';

export async function probeThreeTrackSummary(options = {}) {
  return projectA2Value(await probeThreeTrackSummaryCore(options), options?.locale ?? null);
}
