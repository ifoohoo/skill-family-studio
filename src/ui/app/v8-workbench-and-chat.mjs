// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU001
// @feature STU002
// @feature STU003
// @feature STU005
// @feature STU006
// @feature STU008
// @feature STU010
// @feature STU012
// @feature STU018
// @feature STU019
// @feature STU020
// @feature STU021
// @feature STU022
// @design design-studio-ui-architecture
// 薄门面导出：保持 v8-workbench-and-chat 公开 API 100% 等价。

export {
  renderHomeIntentLauncher,
  renderProjectContextChrome,
} from './v8-chat-chrome-launcher.mjs';
export { runStreamingDemo } from './v8-chat-stream.mjs';
export { renderV8Workbench } from './v8-chat-workbench.mjs';
