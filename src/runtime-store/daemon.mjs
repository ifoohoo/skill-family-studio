// @requirement REQ-STUDIO-008
// @feature STU011
// @scenario S-016

import { randomBytes } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import {
  chmod,
  lstat,
  open,
  readdir,
  readFile,
  rm,
  unlink,
} from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { basename, dirname, join } from 'node:path';
import {
  RUNTIME_STORE_ERROR_CODES,
  assertSafePathWithinBase,
  enqueueForRoot,
  ensureStudioRuntimeDirs,
  makeStoreError,
  normalizeSliceId,
  readJsonSafeNoSymlink,
  resolveStudioRuntimeLayout,
  sleep,
  writeAtomicWithFsync,
} from './core.mjs';
import { loadBoundCredentialSecrets } from './credentials.mjs';
import { sanitizeUiStateForDisk } from './ui-state.mjs';

function defaultIsPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function defaultHttpHealthProbe(port, timeoutMs = 800) {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    return Promise.resolve(null);
  }
  return new Promise(resolveProbe => {
    const req = httpRequest(
      { host: '127.0.0.1', port, path: '/api/health', method: 'GET', timeout: timeoutMs },
      res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          try {
            const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            resolveProbe(res.statusCode === 200 ? data : null);
          } catch {
            resolveProbe(null);
          }
        });
      },
    );
    req.on('error', () => resolveProbe(null));
    req.on('timeout', () => {
      req.destroy();
      resolveProbe(null);
    });
    req.end();
  });
}


export async function acquireDaemonLock({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  port = 0,
  url = null,
  healthProbeImpl = defaultHttpHealthProbe,
  pidAliveImpl = defaultIsPidAlive,
  maxReclaimAttempts = 5,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);

  const myNonce = randomBytes(16).toString('hex');
  let recoveredZombieLock = false;

  for (let attempt = 0; attempt <= maxReclaimAttempts; attempt += 1) {
    await assertSafePathWithinBase(layout.safeBaseBoundary, layout.lockFile);
    const nowIso = new Date().toISOString();
    const lockPayload = {
      schemaVersion: 1,
      pid: process.pid,
      port: Number(port) || 0,
      url: url || (Number(port) > 0 ? `http://127.0.0.1:${Number(port)}/` : null),
      rootReal: layout.rootReal,
      rootDigest: layout.rootDigest,
      nonce: myNonce,
      startedAt: nowIso,
      heartbeatAt: nowIso,
    };

    try {
      const fh = await open(
        layout.lockFile,
        fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY,
        0o600,
      );
      try {
        await fh.writeFile(`${JSON.stringify(lockPayload, null, 2)}\n`, 'utf8');
        await fh.sync();
      } finally {
        await fh.close();
      }

      await writeAtomicWithFsync(
        layout.daemonIndexFile,
        `${JSON.stringify(lockPayload, null, 2)}\n`,
        { baseDir: layout.daemonIndexBoundary || layout.safeBaseBoundary, mode: 0o644 },
      );

      return {
        acquired: true,
        reused: false,
        recoveredZombieLock,
        code: recoveredZombieLock
          ? RUNTIME_STORE_ERROR_CODES.ZOMBIE_LOCK_RECOVERED
          : 'INSTANCE_LOCK_ACQUIRED',
        lock: lockPayload,
        lockFile: layout.lockFile,
        layout,
        release: () => releaseDaemonLock({
          lockFile: layout.lockFile,
          daemonIndexFile: layout.daemonIndexFile,
          baseDir: layout.safeBaseBoundary,
          daemonIndexBaseDir: layout.daemonIndexBoundary || layout.safeBaseBoundary,
          nonce: myNonce,
        }),
      };
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
    }

    // 锁文件已存在：先校验非符号链接再探活
    let existingLock = null;
    let corruptLock = false;
    try {
      existingLock = await readJsonSafeNoSymlink(layout.safeBaseBoundary, layout.lockFile);
    } catch (readErr) {
      if (readErr?.code === 'ENOENT') continue;
      if (readErr?.code === RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN) throw readErr;
      corruptLock = true;
    }

    if (!corruptLock && existingLock && typeof existingLock === 'object') {
      const pidAlive = Boolean(pidAliveImpl(existingLock.pid));
      const existingPort = Number(existingLock.port) || 0;
      if (pidAlive && existingPort > 0) {
        const health = await healthProbeImpl(existingPort, 800);
        const matches = Boolean(
          health
          && health.ok === true
          && health.service === 'skill-family-studio'
          && Number(health.pid) === Number(existingLock.pid)
          && health.rootDigest === layout.rootDigest,
        );
        if (matches) {
          return {
            acquired: false,
            reused: true,
            recoveredZombieLock: false,
            code: RUNTIME_STORE_ERROR_CODES.INSTANCE_LOCK_ACTIVE,
            port: existingPort,
            url: existingLock.url || `http://127.0.0.1:${existingPort}/`,
            lock: existingLock,
            lockFile: layout.lockFile,
            layout,
          };
        }
      }
    }

    // 判定为僵尸锁：通过 .reclaim.<myNonce> 排他抢占清理，防止并发双清他人新锁
    const reclaimPath = `${layout.lockFile}.reclaim.${myNonce}`;
    let reclaimFh = null;
    try {
      reclaimFh = await open(
        reclaimPath,
        fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY,
        0o600,
      );
      await reclaimFh.close();
      reclaimFh = null;

      let latestLock = null;
      let latestCorrupt = false;
      try {
        latestLock = await readJsonSafeNoSymlink(layout.safeBaseBoundary, layout.lockFile);
      } catch (reReadErr) {
        if (reReadErr?.code === 'ENOENT') {
          await unlink(reclaimPath).catch(() => {});
          continue;
        }
        if (reReadErr?.code === RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN) throw reReadErr;
        latestCorrupt = true;
      }

      const sameLockTarget = corruptLock
        ? latestCorrupt
        : (latestLock && latestLock.nonce === existingLock?.nonce);

      if (sameLockTarget) {
        await unlink(layout.lockFile).catch(unlinkErr => {
          if (unlinkErr?.code !== 'ENOENT') throw unlinkErr;
        });
        recoveredZombieLock = true;
      }
    } catch (reclaimErr) {
      if (reclaimErr?.code === 'EEXIST') {
        await sleep(120);
        continue;
      }
      throw reclaimErr;
    } finally {
      if (reclaimFh) await reclaimFh.close().catch(() => {});
      await unlink(reclaimPath).catch(() => {});
    }
  }

  throw makeStoreError(
    'DAEMON_LOCK_CONTENTION',
    `工作区 ${layout.rootDigest} 的守护锁抢占重试超过上限 (${maxReclaimAttempts})。`,
    409,
  );
}

/**
 * 仅在锁文件 nonce 仍匹配自身时更新 port/url/heartbeatAt。
 */
export async function updateDaemonLockMetadata(layout, nonce, patch = {}) {
  const existing = await readJsonSafeNoSymlink(layout.safeBaseBoundary, layout.lockFile);
  if (!existing || existing.nonce !== nonce) {
    throw makeStoreError('DAEMON_LOCK_LOST', '守护进程锁所有权已变更，拒绝覆写锁载荷。', 409);
  }
  const updated = {
    ...existing,
    ...patch,
    nonce,
    rootDigest: layout.rootDigest,
    rootReal: layout.rootReal,
    heartbeatAt: new Date().toISOString(),
  };
  await writeAtomicWithFsync(
    layout.lockFile,
    `${JSON.stringify(updated, null, 2)}\n`,
    { baseDir: layout.safeBaseBoundary, mode: 0o600 },
  );
  await writeAtomicWithFsync(
    layout.daemonIndexFile,
    `${JSON.stringify(updated, null, 2)}\n`,
    { baseDir: layout.daemonIndexBoundary || layout.safeBaseBoundary, mode: 0o644 },
  );
  return updated;
}

/**
 * 仅当锁文件 nonce 仍属于当前守护进程时释放排他锁与索引。
 */
export async function releaseDaemonLock({
  lockFile,
  daemonIndexFile = null,
  baseDir = null,
  daemonIndexBaseDir = null,
  nonce,
}) {
  try {
    const safeBase = baseDir || dirname(dirname(lockFile));
    const idxBase = daemonIndexBaseDir || safeBase;
    const current = await readJsonSafeNoSymlink(safeBase, lockFile);
    if (current?.nonce === nonce) {
      await unlink(lockFile).catch(() => {});
      if (daemonIndexFile) {
        const idx = await readJsonSafeNoSymlink(idxBase, daemonIndexFile).catch(() => null);
        if (idx?.nonce === nonce) {
          await unlink(daemonIndexFile).catch(() => {});
        }
      }
      return true;
    }
  } catch (err) {
    if (err?.code === 'ENOENT') return false;
  }
  return false;
}

/**
 * 启动自愈：将仓外 jobs/*.json 及 ui-state.json 中残留的 running/reworking 作业改写为 interrupted，保留检查点卡。
 */
export async function recoverInterruptedJobs({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);

  const recoveredJobIds = [];
  const recoveredSliceIds = [];
  const nowIso = new Date().toISOString();

  const jobFiles = await readdir(layout.jobsDir, { withFileTypes: true }).catch(() => []);
  for (const ent of jobFiles) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    const jobPath = join(layout.jobsDir, ent.name);
    try {
      const job = await readJsonSafeNoSymlink(layout.safeBaseBoundary, jobPath);
      if (job && (job.status === 'running' || job.status === 'reworking')) {
        const updatedJob = {
          ...job,
          status: 'interrupted',
          interruptedReason: 'daemon_unclean_exit_recovered',
          recoveredAt: nowIso,
        };
        await writeAtomicWithFsync(jobPath, `${JSON.stringify(updatedJob, null, 2)}\n`, {
          baseDir: layout.safeBaseBoundary,
        });
        recoveredJobIds.push(job.jobId || basename(ent.name, '.json'));
        if (job.sliceId) recoveredSliceIds.push(normalizeSliceId(job.sliceId));
      }
    } catch {
      // 忽略损坏单作业文件，避免阻塞恢复
    }
  }

  // 同步核对 ui-state.json 中残留运行态
  try {
    await assertSafePathWithinBase(layout.safeBaseBoundary, layout.uiStateFile);
    const st = await lstat(layout.uiStateFile).catch(() => null);
    if (st && st.isFile() && !st.isSymbolicLink()) {
      const rawUi = JSON.parse(await readFile(layout.uiStateFile, 'utf8'));
      let changed = false;
      if (rawUi?.wizardBySlice && typeof rawUi.wizardBySlice === 'object') {
        for (const [sid, slice] of Object.entries(rawUi.wizardBySlice)) {
          if (slice && (slice.runStatus === 'running' || slice.runStatus === 'reworking')) {
            slice.runStatus = 'interrupted';
            slice.updatedAt = nowIso;
            changed = true;
            if (!recoveredSliceIds.includes(sid)) recoveredSliceIds.push(sid);
          }
        }
      }
      if (rawUi?.dailyRunCursor?.batchProgress?.status === 'running') {
        rawUi.dailyRunCursor.batchProgress.status = 'interrupted';
        changed = true;
      }
      if (changed) {
        const bound = await loadBoundCredentialSecrets({ homeDir, runtimeBaseDir }).catch(() => ({ secretLiterals: [] }));
        const sanitized = sanitizeUiStateForDisk(rawUi, { rootDigest: layout.rootDigest, extraSecrets: bound.secretLiterals });
        await writeAtomicWithFsync(layout.uiStateFile, `${JSON.stringify(sanitized, null, 2)}\n`, {
          baseDir: layout.safeBaseBoundary,
        });
      }
    }
  } catch {
    // ui-state 损坏交由 readUiState 降级备份处理
  }

  // 同步清理 staging/ 或 traces/ 内因异常强杀遗留的只读审阅临时目录（先 chmod 0o700/0o600 再删除）
  for (const parentDir of [layout.stagingDir, layout.tracesDir]) {
    const ents = await readdir(parentDir, { withFileTypes: true }).catch(() => []);
    for (const ent of ents) {
      if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
      if (!/^sfs-rev-ro-/.test(ent.name)) continue;
      const targetDir = join(parentDir, ent.name);
      try {
        await assertSafePathWithinBase(layout.safeBaseBoundary, targetDir);
        const relaxPermsNoSymlink = async dirPath => {
          const st = await lstat(dirPath);
          if (st.isSymbolicLink()) return;
          if (st.isDirectory()) {
            await chmod(dirPath, 0o700).catch(() => {});
            const kids = await readdir(dirPath, { withFileTypes: true }).catch(() => []);
            for (const kid of kids) {
              const kidAbs = join(dirPath, kid.name);
              const kSt = await lstat(kidAbs).catch(() => null);
              if (!kSt || kSt.isSymbolicLink()) continue;
              if (kSt.isDirectory()) await relaxPermsNoSymlink(kidAbs);
              else if (kSt.isFile()) await chmod(kidAbs, 0o600).catch(() => {});
            }
          } else if (st.isFile()) {
            await chmod(dirPath, 0o600).catch(() => {});
          }
        };
        await relaxPermsNoSymlink(targetDir);
        await rm(targetDir, { recursive: true, force: true });
      } catch {}
    }
  }

  return {
    recoveredCount: recoveredJobIds.length,
    recoveredJobIds,
    recoveredSliceIds,
  };
}

/**
 * 幂等拉起或复用工作区单实例 Studio 守护进程（含并发单写串行化 + 异常作业自愈）。
 */
export async function ensureStudioDaemon({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  startServer = null,
  healthProbeImpl = defaultHttpHealthProbe,
  pidAliveImpl = defaultIsPidAlive,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  return enqueueForRoot(`daemon:${layout.rootDigest}`, async () => {
    const lockRes = await acquireDaemonLock({
      workspaceRoot,
      homeDir,
      runtimeBaseDir,
      healthProbeImpl,
      pidAliveImpl,
    });

    if (lockRes.reused) {
      return {
        ok: true,
        reused: true,
        recoveredZombieLock: false,
        code: lockRes.code,
        port: lockRes.port,
        url: lockRes.url,
        rootDigest: layout.rootDigest,
        lock: lockRes.lock,
        lockFile: lockRes.lockFile,
        recoveredJobs: { recoveredCount: 0, recoveredJobIds: [], recoveredSliceIds: [] },
      };
    }

    let serverHandle = null;
    try {
      const recoveredJobs = await recoverInterruptedJobs({ workspaceRoot, homeDir, runtimeBaseDir });
      let updatedLock = lockRes.lock;
      if (typeof startServer === 'function') {
        serverHandle = await startServer({ layout, lock: lockRes.lock });
        const boundPort = Number(serverHandle?.port || 0);
        const boundUrl = serverHandle?.url || (boundPort > 0 ? `http://127.0.0.1:${boundPort}/` : null);
        updatedLock = await updateDaemonLockMetadata(layout, lockRes.lock.nonce, {
          port: boundPort,
          url: boundUrl,
        });
      }

      const close = async () => {
        try {
          if (typeof serverHandle?.close === 'function') {
            await serverHandle.close();
          }
        } finally {
          await lockRes.release();
        }
      };

      return {
        ok: true,
        reused: false,
        recoveredZombieLock: lockRes.recoveredZombieLock,
        code: lockRes.code,
        port: updatedLock.port,
        url: updatedLock.url,
        rootDigest: layout.rootDigest,
        lock: updatedLock,
        lockFile: lockRes.lockFile,
        recoveredJobs,
        server: serverHandle,
        close,
        release: lockRes.release,
      };
    } catch (err) {
      if (typeof serverHandle?.close === 'function') {
        await serverHandle.close().catch(() => {});
      }
      await lockRes.release().catch(() => {});
      throw err;
    }
  });
}

// ─── studio-ui-state@2 双游标切片状态机、脱敏、迁移与损坏备份恢复 ───
