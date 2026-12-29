// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-042
// @spec SPEC-STUDIO-20261226-1
// @feature STU005
// @feature STU002
// @feature STU022
// @scenario S-027
// 受控测试套件运行器主体：同步仓互斥、两段式防误杀看门狗、退出管道挂起根治、三层脱敏诊断、运行环境可观测记录与单一签发事实源。

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import {
  buildStudioChildEnv,
  computePathDigest,
  normalizeSliceId,
  resolveStudioRuntimeLayout,
} from '../runtime-store.mjs';
import {
  discoverRepoTestFiles,
  resolveRunCommand,
  resolveTargetPackageJson,
} from './discovery-and-status.mjs';
import {
  computeRepoCompositeFingerprint,
  computeSourceFingerprint,
} from './fingerprint.mjs';
import {
  prepareDraftTestSandbox,
  writeTestRunReceiptToDisk,
} from './sandbox-and-receipts.mjs';
import { makeHttpError } from './shared.mjs';
import {
  CLOSE_ALL_EXIT_PIPE_GRACE_MS,
  DEFAULT_SINGLE_WALL_TIMEOUT_MS,
  DEFAULT_SUITE_WALL_TIMEOUT_MS,
  DIAG_SNAPSHOT_TIMEOUT_MS,
  EXIT_PIPE_GRACE_MS,
  ON_COMPLETE_TIMEOUT_MS,
  attachJobWatchdogAndExitGrace,
  awaitBounded,
  bindChildToWin32Job,
  lockTerminationReason,
  resolveRunnerWatchdogConfig,
  sanitizeHangDiagnostics,
  sanitizeTestReceiptForView,
  terminateActiveProcessTree,
  terminateExitedPipeHangProcessGroup,
} from './watchdog-and-diagnostics.mjs';
import {
  DEFAULT_TEST_HEARTBEAT_INTERVAL_MS,
  completeAbortedLockHandoff,
  releaseOrTransferRepoLock,
  reserveRepoSuiteLockSync,
  startSingleJobHeartbeat,
  stopSingleJobHeartbeat,
} from './test-stream-helpers.mjs';

export function computeAdaptiveSuiteTimeoutMs(
  scriptCount,
  { baseMs = DEFAULT_SUITE_WALL_TIMEOUT_MS, perScriptMs = 15_000, capMs = 3_600_000 } = {},
) {
  const count = Number.isFinite(Number(scriptCount)) ? Math.max(0, Math.floor(Number(scriptCount))) : 0;
  const adaptive = baseMs + Math.max(0, count - 8) * perScriptMs;
  return Math.max(baseMs, Math.min(capMs, adaptive));
}

/**
 * 受控测试套件运行器：支持 smoke / full / single、双轨收据隔离、v2 沙箱只读联结、两段看门狗与退出管道挂起强收口。
 */
export class StudioTestSuiteRunner {
  #jobs = new Map();
  #activeRepoLocks = new Map();
  #inFlightPreps = new Set();
  #activeHeartbeats = new Set();
  #persistQueues = new Map();
  #closing = false;
  #bootId;
  #heartbeatIntervalMs;
  #maxLogsPerJob;
  #defaultSingleTimeoutMs;
  #defaultSuiteTimeoutMs;
  #exitPipeGraceMs;
  #closeAllExitPipeGraceMs;
  #onCompleteTimeoutMs;
  #diagSnapshotTimeoutMs;
  #envOverride;
  #psExecFileFn;
  #platform;

  constructor({
    bootId = null,
    heartbeatIntervalMs = DEFAULT_TEST_HEARTBEAT_INTERVAL_MS,
    maxLogsPerJob = 5000,
    defaultSingleTimeoutMs = DEFAULT_SINGLE_WALL_TIMEOUT_MS,
    defaultSuiteTimeoutMs = DEFAULT_SUITE_WALL_TIMEOUT_MS,
    exitPipeGraceMs = EXIT_PIPE_GRACE_MS,
    closeAllExitPipeGraceMs = CLOSE_ALL_EXIT_PIPE_GRACE_MS,
    onCompleteTimeoutMs = ON_COMPLETE_TIMEOUT_MS,
    diagSnapshotTimeoutMs = DIAG_SNAPSHOT_TIMEOUT_MS,
    env = null,
    psExecFileFn = null,
    platform = process.platform,
  } = {}) {
    this.#bootId = bootId || null;
    this.#heartbeatIntervalMs = heartbeatIntervalMs;
    this.#maxLogsPerJob = maxLogsPerJob;
    this.#defaultSingleTimeoutMs = defaultSingleTimeoutMs;
    this.#defaultSuiteTimeoutMs = defaultSuiteTimeoutMs;
    this.#exitPipeGraceMs = exitPipeGraceMs;
    this.#closeAllExitPipeGraceMs = closeAllExitPipeGraceMs;
    this.#onCompleteTimeoutMs = onCompleteTimeoutMs;
    this.#diagSnapshotTimeoutMs = diagSnapshotTimeoutMs;
    this.#envOverride = env;
    this.#psExecFileFn = psExecFileFn;
    this.#platform = platform;
  }

  #enqueuePersist(runtimeDir, taskFn) {
    const key = resolve(String(runtimeDir));
    const prev = this.#persistQueues.get(key) || Promise.resolve();
    const next = prev.then(taskFn, taskFn);
    const tail = next.then(() => undefined, () => undefined);
    this.#persistQueues.set(key, tail);
    return next;
  }

  async #persistReceipt({ runtimeDir, receipt, track = 'release', sliceId = null }) {
    if (!runtimeDir) return;
    const rtBase = resolve(String(runtimeDir));
    await this.#enqueuePersist(rtBase, () => writeTestRunReceiptToDisk({
      rtBase,
      receipt,
      track,
      sliceId,
    }));
  }

  #pushLog(job, stream, text, extraMeta = null) {
    job.nextSeq = (job.nextSeq || 0) + 1;
    const seq = job.nextSeq;
    const entry = {
      seq,
      jobId: job.jobId,
      stream,
      text: String(text ?? ''),
      ...(extraMeta && typeof extraMeta === 'object' ? extraMeta : {}),
      ts: new Date().toISOString(),
    };
    if (job.logs.length < this.#maxLogsPerJob) {
      job.logs.push(entry);
    }
    const frame = `id: ${seq}\nevent: log\ndata: ${JSON.stringify(entry)}\n\n`;
    for (const sub of job.subscribers.keys()) {
      try {
        sub.write(frame);
      } catch {
        job.subscribers.delete(sub);
      }
    }
  }

  #finishJob(job, donePayload) {
    stopSingleJobHeartbeat(job, { activeTimers: this.#activeHeartbeats });
    job.stateRev = (Number.isInteger(job.stateRev) ? job.stateRev : 1) + 1;
    job.nextSeq = (job.nextSeq || 0) + 1;
    const seq = job.nextSeq;
    job.doneSeq = seq;
    for (const [sub, meta] of [...job.subscribers.entries()]) {
      try {
        const safeReceipt = sanitizeTestReceiptForView(donePayload.receipt, meta?.viewMode || 'author');
        const payload = { seq, ...donePayload, receipt: safeReceipt };
        sub.write(`id: ${seq}\nevent: done\ndata: ${JSON.stringify(payload)}\n\n`);
        sub.end();
      } catch {}
    }
    job.subscribers.clear();
  }

  async startRun({
    repoRecord,
    runtimeDir = null,
    mode = 'smoke',
    testFile = null,
    timeoutMs = null,
    track = 'release',
    sliceId = null,
    draftFilesOverlayDir = null,
    homeDir = null,
    runtimeBaseDir = null,
    reviewsPath = null,
    onComplete = null,
    extraSecrets = [],
    perFileTimeoutMs = undefined,
    softIdleWarnMs = undefined,
    hardIdleKillMs = undefined,
    env = null,
    psExecFileFn = null,
    platform = null,
  } = {}) {
    if (this.#closing) {
      throw makeHttpError(503, '测试运行器正在停机，已拒绝新的测试任务。', 'TEST_RUNNER_CLOSING');
    }
    const cleanMode = String(mode ?? 'smoke').trim().toLowerCase();
    if (!['smoke', 'full', 'single'].includes(cleanMode)) {
      throw makeHttpError(400, `不支持的测试运行模式 "${mode}"；仅支持 smoke、full 或 single。`, 'INVALID_TEST_MODE');
    }
    if (!repoRecord?.realPath) {
      throw makeHttpError(400, '缺少目标仓库路径。', 'INVALID_REPO');
    }

    const jobId = `test-${randomUUID().slice(0, 12)}`;
    const repoLockKey = String(repoRecord.id || '').trim() || resolve(String(repoRecord.realPath));
    const startedAtMs = Date.now();
    const startedAtIso = new Date(startedAtMs).toISOString();
    let repoLockOwned = false;
    let handoffFromJob = null;
    if (cleanMode !== 'single') {
      const resv = reserveRepoSuiteLockSync({ activeRepoLocks: this.#activeRepoLocks, jobs: this.#jobs, repoLockKey, jobId, repoId: repoRecord.id || null, mode: cleanMode, startedAtIso, makeHttpError });
      repoLockOwned = resv.owned;
      handoffFromJob = resv.handoffFromJob;
    }
    const releaseRepoLock = () => {
      if (!repoLockOwned && !handoffFromJob) return;
      repoLockOwned = false;
      handoffFromJob = null;
      releaseOrTransferRepoLock({ activeRepoLocks: this.#activeRepoLocks, repoLockKey, jobId });
    };
    let resolvePrepDone = null;
    const prepPromise = new Promise(r => { resolvePrepDone = r; });
    this.#inFlightPreps.add(prepPromise);
    const finishPrep = () => {
      if (!resolvePrepDone) return;
      const fn = resolvePrepDone;
      resolvePrepDone = null;
      this.#inFlightPreps.delete(prepPromise);
      fn();
    };
    let sandbox = null;
    let spawned = false;
    try {
      if (handoffFromJob) {
        await completeAbortedLockHandoff({ handoffFromJob, awaitBounded, isClosing: () => this.#closing, activeRepoLocks: this.#activeRepoLocks, repoLockKey, jobId, repoId: repoRecord.id || null, mode: cleanMode, startedAtIso, makeHttpError });
        repoLockOwned = true;
        handoffFromJob = null;
      }
      const repoReal = await realpath(resolve(String(repoRecord.realPath))).catch(() => null);
      if (!repoReal) throw makeHttpError(404, '目标仓库目录不存在。', 'REPO_NOT_FOUND');

      const cleanTrack = track === 'draft' ? 'draft' : 'release';
      const normSliceId = sliceId ? normalizeSliceId(sliceId) : null;
      let effectiveOverlayDir = draftFilesOverlayDir ? resolve(String(draftFilesOverlayDir)) : null;
      if (cleanTrack === 'draft' && !effectiveOverlayDir && normSliceId) {
        const layout = await resolveStudioRuntimeLayout({ workspaceRoot: repoReal, homeDir, runtimeBaseDir });
        const candidate = join(layout.iterationDraftsDir, normSliceId, 'files');
        const st = await lstat(candidate).catch(() => null);
        if (st && st.isDirectory() && !st.isSymbolicLink()) effectiveOverlayDir = candidate;
      }

      let execRoot = repoReal;
      if (cleanTrack === 'draft' && effectiveOverlayDir) {
        sandbox = await prepareDraftTestSandbox(repoReal, effectiveOverlayDir);
        execRoot = sandbox.sandboxWorkDir;
      }

      const effectivePathEnv = `${dirname(process.execPath)}${delimiter}${process.env.PATH || ''}`;
      const childEnv = buildStudioChildEnv(process.env, { PATH: effectivePathEnv, CI: '1' });
      delete childEnv.NODE_TEST_CONTEXT;

      const pkg = await resolveTargetPackageJson(execRoot);
      const targetEnginesNode = typeof pkg?.engines?.node === 'string' && pkg.engines.node.trim()
        ? pkg.engines.node.trim()
        : null;
      const runtimeEnvironment = {
        nodeBasename: basename(process.execPath),
        nodeVersion: process.version,
        targetEnginesNode,
      };

      const { cmd, args, resolvedSingleRel } = await resolveRunCommand({
        execRoot,
        cleanMode,
        testFile,
        effectivePathEnv,
        pkg,
      });

      const sourceFingerprint = await computeSourceFingerprint(repoReal, {
        draftFilesOverlayDir: cleanTrack === 'draft' ? effectiveOverlayDir : null,
      });
      const compositeFingerprint = await computeRepoCompositeFingerprint({
        repoRoot: repoReal,
        repoId: repoRecord.id || null,
        homeDir,
        runtimeBaseDir,
        runtimeDir,
        reviewsPath,
        track: cleanTrack,
        sliceId: normSliceId,
        draftFilesOverlayDir: effectiveOverlayDir,
      });

      const repoPathDigest = computePathDigest(repoReal);
      const discoveredAllForProgress = await discoverRepoTestFiles(execRoot).catch(() => []);
      const plannedScriptCount = cleanMode === 'single'
        ? 1
        : (cleanMode === 'smoke' && !args.includes('test:smoke') ? Math.min(8, discoveredAllForProgress.length) : discoveredAllForProgress.length);
      const adaptiveSuiteTimeoutMs = computeAdaptiveSuiteTimeoutMs(plannedScriptCount, { baseMs: this.#defaultSuiteTimeoutMs });
      const effectiveTimeoutMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
        ? Math.max(50, Math.round(Number(timeoutMs)))
        : (cleanMode === 'single' ? this.#defaultSingleTimeoutMs : adaptiveSuiteTimeoutMs);

      const effectivePlatform = platform || this.#platform;
      const effectivePsExecFileFn = psExecFileFn || this.#psExecFileFn;
      const watchdogConfig = resolveRunnerWatchdogConfig({
        mode: cleanMode,
        wallTimeoutMs: effectiveTimeoutMs,
        perFileTimeoutMs,
        softIdleWarnMs,
        hardIdleKillMs,
        env: env || this.#envOverride || process.env,
      });

      if (this.#closing) {
        throw makeHttpError(503, '测试运行器正在停机，已拒绝新的测试任务。', 'TEST_RUNNER_CLOSING');
      }

      const redactOpts = {
        repoReal,
        extraPaths: sandbox ? [sandbox.sandboxContainer, sandbox.sandboxWorkDir] : [],
        extraSecrets: Array.isArray(extraSecrets) ? extraSecrets : [],
      };

      const job = {
        jobId,
        bootId: this.#bootId,
        stateRev: 1,
        heartbeatTimer: null,
        repoId: repoRecord.id || null,
        repoName: repoRecord.name || basename(repoReal),
        repoReal,
        execRoot,
        track: cleanTrack,
        sliceId: normSliceId,
        draftFilesOverlayDir: effectiveOverlayDir,
        homeDir,
        runtimeBaseDir,
        reviewsPath,
        repoPathDigest,
        runtimeDir: runtimeDir ? resolve(String(runtimeDir)) : null,
        mode: cleanMode,
        testFile: resolvedSingleRel,
        status: 'running',
        exitCode: null,
        durationMs: 0,
        startedAt: startedAtIso,
        sourceFingerprint,
        compositeFingerprint,
        runtimeEnvironment,
        watchdogConfig,
        aborted: false,
        timedOut: false,
        terminationReason: null,
        hangDiagnostics: null,
        logs: [],
        subscribers: new Map(),
        receipt: null,
        child: null,
        detached: effectivePlatform !== 'win32',
        pgid: null,
        win32JobObject: null,
        win32JobBindFailed: false,
        exited: false,
        exitedCode: null,
        exitedSignal: null,
        lastActivityAt: Date.now(),
        softWarned: false,
        softWarnBaselineCpuMs: null,
        timeoutTimer: null,
        watchdogTimer: null,
        exitGraceTimer: null,
        inFlightDiagPromise: null,
        completionPromise: null,
        shortenExitGrace: null,
        effectivePlatform,
      };

      let resolveCompletion = null;
      job.completionPromise = new Promise(r => { resolveCompletion = r; });
      this.#jobs.set(jobId, job);

      if (this.#jobs.size > 100) {
        for (const [oldId, oldJob] of this.#jobs) {
          if (oldJob.status !== 'running' && this.#jobs.size > 60) this.#jobs.delete(oldId);
        }
      }

      const child = spawn(cmd, args, {
        cwd: execRoot,
        shell: false,
        detached: job.detached,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      spawned = true;
      finishPrep();
      job.child = child;
      job.pgid = job.detached && Number.isInteger(child.pid) && child.pid > 0 ? child.pid : null;
      const win32Bind = bindChildToWin32Job(child, { platform: effectivePlatform });
      job.win32JobObject = win32Bind.jobObject;
      job.win32JobBindFailed = win32Bind.bindFailed;
      startSingleJobHeartbeat(job, {
        intervalMs: this.#heartbeatIntervalMs,
        bootId: this.#bootId,
        activeTimers: this.#activeHeartbeats,
      });

      const envSuffix = `（Node ${runtimeEnvironment.nodeBasename} ${runtimeEnvironment.nodeVersion}${targetEnginesNode ? ` / 目标 engines.node ${targetEnginesNode}` : ''}）`;
      this.#pushLog(
        job,
        'stdout',
        cleanMode === 'single'
          ? `[启动] 正在运行单脚本：${resolvedSingleRel || testFile || ''}${envSuffix}`
          : `[启动] 正在执行${cleanMode === 'smoke' ? '冒烟测试集' : '全量测试套件'}${plannedScriptCount > 0 ? `（预计覆盖 ${plannedScriptCount} 个测试脚本）` : ''}，命令：${basename(cmd)} ${args.slice(0, 4).join(' ')}${args.length > 4 ? ' …' : ''}${envSuffix}`,
        { runtimeEnvironment },
      );
      for (const warnMsg of watchdogConfig.warnings) {
        this.#pushLog(job, 'stderr', `[studio-test-runner] ${warnMsg}`);
      }

      let finalized = false;
      const lineCarry = { stdout: '', stderr: '' };
      let clearWatchdogTimer = () => {};

      const finalize = async (code, spawnErr = null) => {
        if (finalized) return;
        finalized = true;
        if (job.timeoutTimer) { clearTimeout(job.timeoutTimer); job.timeoutTimer = null; }
        clearWatchdogTimer();
        if (job.exitGraceTimer) { clearTimeout(job.exitGraceTimer); job.exitGraceTimer = null; }

        for (const streamName of ['stdout', 'stderr']) {
          if (lineCarry[streamName]) {
            this.#pushLog(job, streamName, lineCarry[streamName]);
            lineCarry[streamName] = '';
          }
        }
        if (spawnErr) {
          lockTerminationReason(job, 'spawn_error');
          this.#pushLog(job, 'stderr', `[studio-test-runner] 进程启动失败：${spawnErr.message}`);
        }
        if (job.aborted) lockTerminationReason(job, 'aborted');

        if (job.inFlightDiagPromise) {
          await awaitBounded(job.inFlightDiagPromise, this.#diagSnapshotTimeoutMs);
        }
        if (job.win32JobObject && typeof job.win32JobObject.close === 'function') {
          await awaitBounded(job.win32JobObject.close(), 500);
        }

        const durationMs = Math.max(0, Date.now() - startedAtMs);
        const terminationReason = job.terminationReason || null;
        const timedOut = Boolean(job.timedOut || terminationReason === 'wall_timeout' || terminationReason === 'idle_timeout');

        let finalStatus = 'failed';
        if (terminationReason !== null) finalStatus = terminationReason === 'aborted' ? 'aborted' : 'failed';
        else if (job.aborted) finalStatus = 'aborted';
        else if (!timedOut && !spawnErr && code === 0) finalStatus = 'passed';

        const exitCode = Number.isInteger(code)
          ? code
          : (timedOut ? 124 : (finalStatus === 'aborted' ? 130 : 1));

        let postSourceFingerprint = job.sourceFingerprint;
        let postCompositeFingerprint = job.compositeFingerprint;
        let fingerprintDrifted = false;
        if (terminationReason === null && !job.aborted) {
          postSourceFingerprint = await computeSourceFingerprint(job.repoReal, {
            draftFilesOverlayDir: job.track === 'draft' ? job.draftFilesOverlayDir : null,
          }).catch(() => job.sourceFingerprint);
          postCompositeFingerprint = await computeRepoCompositeFingerprint({
            repoRoot: job.repoReal,
            repoId: job.repoId,
            homeDir: job.homeDir,
            runtimeBaseDir: job.runtimeBaseDir,
            runtimeDir: job.runtimeDir,
            reviewsPath: job.reviewsPath,
            track: job.track,
            sliceId: job.sliceId,
            draftFilesOverlayDir: job.draftFilesOverlayDir,
          }).catch(() => job.compositeFingerprint);
          fingerprintDrifted = Boolean(
            postSourceFingerprint !== job.sourceFingerprint
            || postCompositeFingerprint !== job.compositeFingerprint,
          );
          if (fingerprintDrifted && finalStatus === 'passed') {
            this.#pushLog(job, 'stderr', '[studio-test-runner] 检测到测试运行期间工作区或台账发生变更，拒绝签发合格收据（dirtySinceLastPass=true）。');
          }
        }

        const passedSigned = Boolean(
          finalStatus === 'passed'
          && terminationReason === null
          && !timedOut
          && !job.aborted
          && job.mode !== 'single'
          && !fingerprintDrifted,
        );

        const cleanHangDiagnostics = job.hangDiagnostics
          ? sanitizeHangDiagnostics(job.hangDiagnostics, redactOpts)
          : null;

        const receipt = {
          schemaVersion: 1,
          bootId: job.bootId || this.#bootId || null,
          jobId,
          repoId: job.repoId,
          repoName: job.repoName,
          repoPathDigest: job.repoPathDigest,
          track: job.track,
          sliceId: job.sliceId,
          mode: job.mode,
          testFile: job.testFile,
          status: finalStatus,
          exitCode,
          timedOut,
          aborted: finalStatus === 'aborted' || job.aborted,
          terminationReason,
          startedAt: job.startedAt,
          finishedAt: new Date().toISOString(),
          durationMs,
          sourceFingerprint: job.sourceFingerprint,
          compositeFingerprint: job.compositeFingerprint,
          postSourceFingerprint,
          postCompositeFingerprint,
          fingerprintDrifted,
          passedSigned,
          runtimeEnvironment: job.runtimeEnvironment,
          ...(cleanHangDiagnostics ? { hangDiagnostics: cleanHangDiagnostics } : {}),
          logLineCount: job.logs.length,
        };

        try {
          await this.#persistReceipt({ runtimeDir: job.runtimeDir, receipt, track: job.track, sliceId: job.sliceId });
        } catch (persistErr) {
          this.#pushLog(job, 'stderr', `[studio-test-runner] 仓外收据落盘警告：${persistErr.message}`);
        } finally {
          if (sandbox) await sandbox.cleanup();
          releaseRepoLock();
        }

        job.status = finalStatus;
        job.exitCode = exitCode;
        job.durationMs = durationMs;
        job.receipt = receipt;

        if (typeof onComplete === 'function') {
          const cbRes = await awaitBounded(
            Promise.resolve().then(() => onComplete(receipt)).catch(() => {}),
            this.#onCompleteTimeoutMs,
          );
          if (cbRes.timedOut) {
            this.#pushLog(job, 'stderr', `[studio-test-runner] 测试完成回调超过 ${this.#onCompleteTimeoutMs}ms 上界，已继续收口。`);
          }
        }

        this.#finishJob(job, { jobId, status: finalStatus, exitCode, durationMs, terminationReason, receipt });
        resolveCompletion?.();
      };

      const watchdogCtl = attachJobWatchdogAndExitGrace({
        job,
        child,
        watchdogConfig,
        effectiveTimeoutMs,
        effectivePlatform,
        effectivePsExecFileFn,
        redactOpts,
        pushLog: (j, stream, text) => this.#pushLog(j, stream, text),
        finalize,
        isFinalized: () => finalized,
        isClosing: () => this.#closing,
        exitPipeGraceMs: this.#exitPipeGraceMs,
        closeAllExitPipeGraceMs: this.#closeAllExitPipeGraceMs,
        diagSnapshotTimeoutMs: this.#diagSnapshotTimeoutMs,
      });
      clearWatchdogTimer = watchdogCtl.clearWatchdogTimer;

      const consumeChunk = (streamName, chunk) => {
        watchdogCtl.markActivity();
        const combined = lineCarry[streamName] + chunk.toString('utf8');
        const parts = combined.split(/\r?\n/);
        lineCarry[streamName] = parts.pop() ?? '';
        for (const line of parts) this.#pushLog(job, streamName, line);
      };
      child.stdout?.on('data', chunk => consumeChunk('stdout', chunk));
      child.stderr?.on('data', chunk => consumeChunk('stderr', chunk));
      child.once('error', err => { void finalize(1, err); });
      child.once('close', code => { void finalize(code); });

      return {
        ok: true,
        jobId,
        repoId: job.repoId,
        repoName: job.repoName,
        track: job.track,
        sliceId: job.sliceId,
        mode: job.mode,
        testFile: job.testFile,
        status: 'running',
        runtimeEnvironment: job.runtimeEnvironment,
        streamUrl: `/api/studio/tests/stream?jobId=${encodeURIComponent(jobId)}`,
      };
    } catch (err) {
      if (!spawned) {
        if (sandbox) await sandbox.cleanup().catch(() => {});
        releaseRepoLock();
        finishPrep();
      }
      throw err;
    }
  }

  subscribeStream(jobId, res, { lastEventId = null, viewMode = 'author' } = {}) {
    const job = this.#jobs.get(String(jobId || '').trim());
    if (!job) {
      return { ok: false, statusCode: 404, error: `未找到指定的测试运行任务：${jobId || ''}` };
    }
    const parsedLastId = /^\d+$/.test(String(lastEventId ?? '').trim()) ? Number(String(lastEventId).trim()) : 0;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });

    for (const entry of job.logs) {
      const seq = Number.isInteger(entry.seq) ? entry.seq : 0;
      if (parsedLastId > 0 && seq > 0 && seq <= parsedLastId) continue;
      res.write(`${seq > 0 ? `id: ${seq}\n` : ''}event: log\ndata: ${JSON.stringify(entry)}\n\n`);
    }

    if (job.status !== 'running') {
      const doneSeq = Number.isInteger(job.doneSeq) ? job.doneSeq : (job.nextSeq || 0) + 1;
      if (!(parsedLastId > 0 && doneSeq > 0 && doneSeq <= parsedLastId)) {
        res.write(`id: ${doneSeq}\nevent: done\ndata: ${JSON.stringify({
          seq: doneSeq,
          jobId: job.jobId,
          status: job.status,
          exitCode: job.exitCode,
          durationMs: job.durationMs,
          terminationReason: job.terminationReason || null,
          receipt: sanitizeTestReceiptForView(job.receipt, viewMode),
        })}\n\n`);
      }
      res.end();
      return { ok: true };
    }

    job.subscribers.set(res, { viewMode });
    const cleanup = () => job.subscribers.delete(res);
    res.once('close', cleanup);
    res.once('error', cleanup);
    return { ok: true };
  }

  abortRun(jobId) {
    const cleanId = String(jobId || '').trim();
    const job = this.#jobs.get(cleanId);
    if (!job) return { ok: false, statusCode: 404, error: `未找到指定的测试运行任务：${cleanId}` };
    if (job.status !== 'running') {
      return { ok: true, jobId: cleanId, status: job.status, alreadyFinished: true };
    }
    job.aborted = true;
    lockTerminationReason(job, 'aborted');
    this.#pushLog(job, 'stderr', '[studio-test-runner] 收到人工中止指令，正在终止测试进程。');
    if (job.exited) {
      void terminateExitedPipeHangProcessGroup(job, { platform: job.effectivePlatform });
    } else {
      void terminateActiveProcessTree(job, { forCloseAll: this.#closing, platform: job.effectivePlatform });
    }
    return { ok: true, jobId: cleanId, status: 'aborting' };
  }

  getJob(jobId, { viewMode = 'author' } = {}) {
    const job = this.#jobs.get(String(jobId || '').trim());
    if (!job) return null;
    return {
      jobId: job.jobId,
      bootId: job.bootId || this.#bootId || null,
      stateRev: Number.isInteger(job.stateRev) ? job.stateRev : 1,
      lastSeq: Number.isInteger(job.nextSeq) ? job.nextSeq : 0,
      softWarnMs: job.watchdogConfig?.softIdleWarnMs ?? null,
      hardIdleKillMs: job.watchdogConfig?.hardIdleKillMs ?? null,
      repoId: job.repoId,
      repoName: job.repoName,
      track: job.track,
      sliceId: job.sliceId,
      mode: job.mode,
      testFile: job.testFile,
      status: job.status,
      exitCode: job.exitCode,
      durationMs: job.durationMs,
      startedAt: job.startedAt,
      terminationReason: job.terminationReason || null,
      runtimeEnvironment: job.runtimeEnvironment || null,
      receipt: sanitizeTestReceiptForView(job.receipt, viewMode),
    };
  }

  waitForJob(jobId) {
    const job = this.#jobs.get(String(jobId || '').trim());
    if (!job || job.status !== 'running' || !job.completionPromise) return null;
    return job.completionPromise;
  }

  getActiveHeartbeatCount() {
    return this.#activeHeartbeats.size;
  }

  listActiveJobs(repoId = null) {
    const out = [];
    for (const job of this.#jobs.values()) {
      if (job.status !== 'running') continue;
      if (repoId && job.repoId !== repoId) continue;
      out.push({
        jobId: job.jobId,
        repoId: job.repoId,
        track: job.track,
        sliceId: job.sliceId,
        mode: job.mode,
        testFile: job.testFile,
        status: job.status,
        startedAt: job.startedAt,
      });
    }
    return out;
  }

  hasRunningJob(repoId = null) {
    if (repoId) {
      for (const lock of this.#activeRepoLocks.values()) {
        if (lock.repoId === repoId) return true;
      }
      if (this.#activeRepoLocks.has(repoId)) return true;
    } else if (this.#activeRepoLocks.size > 0) {
      return true;
    }
    for (const job of this.#jobs.values()) {
      if (job.status !== 'running') continue;
      if (repoId && job.repoId !== repoId) continue;
      return true;
    }
    return false;
  }

  async closeAll({ timeoutMs = 8000 } = {}) {
    this.#closing = true;
    const pendingCompletions = [...this.#inFlightPreps];
    for (const job of this.#jobs.values()) {
      stopSingleJobHeartbeat(job, { activeTimers: this.#activeHeartbeats });
      if (job.status === 'running') {
        job.aborted = true;
        lockTerminationReason(job, 'aborted');
        if (job.exited) {
          job.shortenExitGrace?.();
          void terminateExitedPipeHangProcessGroup(job, { platform: job.effectivePlatform });
        } else {
          void terminateActiveProcessTree(job, { forCloseAll: true, platform: job.effectivePlatform });
        }
        if (job.completionPromise) pendingCompletions.push(job.completionPromise);
      }
      for (const sub of job.subscribers.keys()) {
        try { sub.end(); } catch {}
      }
      job.subscribers.clear();
    }
    for (const tail of this.#persistQueues.values()) {
      if (tail) pendingCompletions.push(tail);
    }
    if (pendingCompletions.length === 0) return { closed: true, timedOut: false };
    const effectiveTimeoutMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
      ? Math.round(Number(timeoutMs))
      : 8000;
    const res = await awaitBounded(Promise.allSettled(pendingCompletions), effectiveTimeoutMs);
    return { closed: !res.timedOut, timedOut: res.timedOut };
  }
}
