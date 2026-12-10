// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU018
// @feature STU022
// @scenario S-015
// @scenario S-023
// @scenario S-027

/**
 * 阶段流水线执行门面，聚合导出 stage-runs-reverse 与 stage-runs-build。
 */

export { runReverseAndContractPipeline } from './stage-runs-reverse.mjs';
export { runBuildTestAndVerifyPipeline } from './stage-runs-build.mjs';
