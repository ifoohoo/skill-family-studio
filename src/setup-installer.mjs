// @requirement REQ-STUDIO-007
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU022
// @scenario S-015
// @scenario S-027
// 受控一键安装编排统一薄门面出口。

export {
  buildSanitizedInstallEnv,
  buildSetupInstallPlan,
  listWhitelistedInstallItems,
} from './setup-installer/whitelist-and-plan.mjs';
export { extractFullPluginArchiveSafely } from './setup-installer/archive-extractor.mjs';
export { createSetupInstallerController } from './setup-installer/controller.mjs';
