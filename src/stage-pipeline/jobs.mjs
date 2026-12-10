// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU018
// @feature STU022
// @scenario S-015
// @scenario S-023
// @scenario S-027

/**
 * 受管流水线作业与宿主挂载门面，聚合导出 jobs-activation 与 jobs-control。
 */

export { activateSkillToHosts } from './jobs-activation.mjs';
export {
  startManagedPipelineJob,
  pauseManagedPipelineJob,
  resumeManagedPipelineJob,
  subscribePipelineJob,
  getPipelineJobSnapshot,
} from './jobs-control.mjs';
