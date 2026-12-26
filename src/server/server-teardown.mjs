// @requirement REQ-STUDIO-042
// @spec SPEC-STUDIO-20261226-1
// Studio 服务端单一幂等有界停机控制器（CHG-V021-01）：
// 合并原 server.on('close') 与 closeServer() 双路清理为单一记忆化 teardownOnce()，
// 追踪全部活动 socket，按固定 7 步顺序分步有界停机（所有定时器保持 ref 且完成即 clearTimeout）。

import { rm } from 'node:fs/promises';

const DEFAULT_TEARDOWN_TIMEOUTS = Object.freeze({
  testRunnerInnerMs: 8000,
  testRunnerOuterMs: 8500,
  sessionRegistryMs: 2000,
  setupInstallerMs: 2000,
  webappSupervisorsMs: 2000,
  writeLeaseMs: 1500,
  daemonLockMs: 1000,
  httpServerCloseMs: 2000,
});

/**
 * 在给定时间上界内执行单个停机步骤。
 * 定时器刻意保持 ref（严禁 .unref()），并在步骤结束或超时后立即 clearTimeout，
 * 避免 ESM 顶层 await 停机场景下所有句柄失活触发 Node exit 13。
 */
async function runBoundedTeardownStep(stepName, timeoutMs, fn, pendingSteps) {
  const effectiveMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? Math.round(Number(timeoutMs))
    : 1000;
  let timer = null;
  let timedOut = false;

  const timeoutPromise = new Promise(resolveTimeout => {
    timer = setTimeout(() => {
      timedOut = true;
      resolveTimeout();
    }, effectiveMs);
  });

  try {
    const taskPromise = Promise.resolve().then(() => fn()).catch(() => {});
    await Promise.race([taskPromise, timeoutPromise]);
    if (timedOut) {
      pendingSteps.push(stepName);
      return false;
    }
    return true;
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }
}

/**
 * 为指定 HTTP server 实例装配单一幂等停机序列，并返回 `{ teardownOnce, trackedSockets }`。
 */
export function createServerTeardown({
  server,
  realtime = null,
  runsWaitController = null,
  testRunner = null,
  sessionRegistry = null,
  setupInstaller = null,
  webappSupervisors = null,
  writeLeaseManager = null,
  getWriteLeaseRoots = null,
  takeDaemonLock = null,
  takeSandboxHandle = null,
  emptyScanDir = null,
  rmImpl = rm,
  timeouts = null,
} = {}) {
  const cfg = {
    ...DEFAULT_TEARDOWN_TIMEOUTS,
    ...(timeouts && typeof timeouts === 'object' ? timeouts : {}),
  };

  const trackedSockets = new Set();
  if (server && typeof server.on === 'function') {
    server.on('connection', socket => {
      if (!socket) return;
      trackedSockets.add(socket);
      socket.once('close', () => {
        trackedSockets.delete(socket);
      });
    });
  }

  let serverCloseFired = false;
  let resolveServerClosed = null;
  const serverClosedPromise = new Promise(resolve => {
    resolveServerClosed = resolve;
  });

  let teardownPromise = null;

  const teardownOnce = () => {
    if (teardownPromise) return teardownPromise;

    teardownPromise = (async () => {
      const pendingSteps = [];
      let shouldWaitForClose = false;

      // ① 停止接入新连接：仅在 server.listening 为真时调用 server.close()，防止 ERR_SERVER_NOT_RUNNING
      if (server && server.listening) {
        shouldWaitForClose = true;
        try {
          server.close(() => {});
        } catch {}
      }

      // ② 关闭实时通道、文件监听器与长等待控制器（显式 clearTimeout 并拒绝新等待）
      if (runsWaitController && typeof runsWaitController.closeAll === 'function') {
        try {
          runsWaitController.closeAll();
        } catch {}
      }
      if (realtime && typeof realtime.closeRealtime === 'function') {
        try {
          realtime.closeRealtime();
        } catch {}
      }

      // ③ 释放空闲长连接（保留仍在发送响应的连接，防止路由内触发停机时打断响应）
      if (server && typeof server.closeIdleConnections === 'function') {
        try {
          server.closeIdleConnections();
        } catch {}
      }

      // ④ 分步有界排空各子系统（单步超时仅记入 pendingSteps，绝不阻塞后续步骤）
      if (testRunner && typeof testRunner.closeAll === 'function') {
        await runBoundedTeardownStep(
          'testRunner',
          cfg.testRunnerOuterMs,
          async () => {
            const res = await testRunner.closeAll({ timeoutMs: cfg.testRunnerInnerMs });
            if (res && (res.timedOut === true || res.closed === false)) {
              pendingSteps.push('testRunner');
            }
          },
          pendingSteps,
        );
      }

      if (sessionRegistry && typeof sessionRegistry.closeAll === 'function') {
        await runBoundedTeardownStep(
          'sessionRegistry',
          cfg.sessionRegistryMs,
          () => sessionRegistry.closeAll(),
          pendingSteps,
        );
      }

      if (setupInstaller && typeof setupInstaller.closeAll === 'function') {
        await runBoundedTeardownStep(
          'setupInstaller',
          cfg.setupInstallerMs,
          () => setupInstaller.closeAll(),
          pendingSteps,
        );
      }

      if (webappSupervisors && typeof webappSupervisors.values === 'function') {
        const supervisors = [...webappSupervisors.values()];
        webappSupervisors.clear?.();
        if (supervisors.length > 0) {
          await runBoundedTeardownStep(
            'webappSupervisors',
            cfg.webappSupervisorsMs,
            () => Promise.allSettled(supervisors.map(sup => Promise.resolve().then(() => sup?.stop?.()))),
            pendingSteps,
          );
        }
      }

      if (writeLeaseManager && typeof writeLeaseManager.drain === 'function') {
        const rootReals = typeof getWriteLeaseRoots === 'function' ? getWriteLeaseRoots() : null;
        await runBoundedTeardownStep(
          'writeLease',
          cfg.writeLeaseMs,
          async () => {
            const res = await writeLeaseManager.drain({
              timeoutMs: cfg.writeLeaseMs,
              ...(Array.isArray(rootReals) && rootReals.length > 0 ? { rootReals } : {}),
            });
            if (res && res.drained === false) {
              // 若内部 drain 已因超时提前返回，让外层明确记录未排空状态
              pendingSteps.push('writeLease');
            }
          },
          pendingSteps,
        );
      }

      const daemonLock = typeof takeDaemonLock === 'function' ? takeDaemonLock() : null;
      if (daemonLock && typeof daemonLock.release === 'function') {
        await runBoundedTeardownStep(
          'activeDaemonLock',
          cfg.daemonLockMs,
          () => daemonLock.release(),
          pendingSteps,
        );
      }

      // ⑤ 强断残留 HTTP 连接并销毁全部受追踪 socket
      if (server && typeof server.closeAllConnections === 'function') {
        try {
          server.closeAllConnections();
        } catch {}
      }
      for (const socket of [...trackedSockets]) {
        try {
          if (!socket.destroyed) socket.destroy();
        } catch {}
      }
      trackedSockets.clear();

      // ⑥ 若 HTTP 服务尚未触发 close 事件，则有界等待 2000ms（若由 server.on('close') 触发则自动跳过）
      if (shouldWaitForClose && !serverCloseFired) {
        await runBoundedTeardownStep(
          'httpServerClose',
          cfg.httpServerCloseMs,
          () => serverClosedPromise,
          pendingSteps,
        );
      }

      // ⑦ 所有服务、子进程与写租约均已排空后，最后清理 sandboxHandle 与 emptyScanDir
      const sandboxHandle = typeof takeSandboxHandle === 'function' ? takeSandboxHandle() : null;
      if (sandboxHandle) {
        if (typeof sandboxHandle.releaseLock === 'function') {
          await Promise.resolve().then(() => sandboxHandle.releaseLock()).catch(() => {});
        }
        if (sandboxHandle.sandboxRoot) {
          await rmImpl(sandboxHandle.sandboxRoot, { recursive: true, force: true }).catch(() => {});
        }
      }
      if (emptyScanDir) {
        await rmImpl(emptyScanDir, { recursive: true, force: true }).catch(() => {});
      }

      const uniquePendingSteps = [...new Set(pendingSteps)];
      return {
        forced: uniquePendingSteps.length > 0,
        pendingSteps: uniquePendingSteps,
      };
    })();

    return teardownPromise;
  };

  if (server && typeof server.on === 'function') {
    server.on('close', () => {
      serverCloseFired = true;
      resolveServerClosed?.();
      void teardownOnce().catch(() => {});
    });
  }

  return {
    teardownOnce,
    trackedSockets,
  };
}
