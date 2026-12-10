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
// 模块 1：构想与对话统一入口门面

import { renderDialogueModuleHost } from './dialogue-mod-shell.mjs';

/**
 * 模块 1：构想与对话（两列主工作区：真实目录文件树 + 内联可折叠预览抽屉与流式对话，绝不挤压外层右侧进度树）
 */
export function mountCleanDialogueModule(host, opts = {}) {
  const state = opts?.state;
  const curRepoId = opts?.repoId || state?.repoId || 'default';
  const rerenderDialogue = () => {
    if (state?.cleanTab && state.cleanTab !== 'dialogue') return;
    if (state?.repoId && curRepoId && state.repoId !== curRepoId) return;
    opts.onRefreshRail?.();
    mountCleanDialogueModule(host, opts);
  };
  renderDialogueModuleHost(host, opts, { rerenderDialogue });
}
