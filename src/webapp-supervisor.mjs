// @requirement REQ-STUDIO-013
// @feature STU016
// @scenario S-021

// 独立端口双口令持久小网页守护进程薄门面。

export { WEBAPP_ERROR_CODES } from './webapp-supervisor/protocol.mjs';
export { AppDaemonSupervisor, createWebappSupervisor } from './webapp-supervisor/supervisor.mjs';
