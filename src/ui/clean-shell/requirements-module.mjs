// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 模块 2：需求清单与方案设计统一入口门面

import { renderRequirementsModuleHost } from './requirements-mod-shell.mjs';

/**
 * 模块 2：需求清单与方案设计（① 需求清单与查重 ② 拆分进度与变更影响 ③ 逐篇阅读与批注审阅）
 */
export function mountCleanRequirementsModule(host, opts = {}) {
  const remountRequirements = () => mountCleanRequirementsModule(host, opts);
  renderRequirementsModuleHost(host, opts, { remountRequirements });
}
