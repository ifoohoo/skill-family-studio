// @requirement REQ-STUDIO-044
// @spec SPEC-STUDIO-20261227-2
// 延迟重挂清理桥：避免 clean-shell 状态模块与 app 刷新调度器形成模块循环依赖。

let remountClearer = null;

export function registerPendingCleanRemountClearer(fn) {
  remountClearer = typeof fn === 'function' ? fn : null;
}

export function clearPendingCleanRemount() {
  if (typeof remountClearer !== 'function') return;
  try { remountClearer(); } catch {}
}
