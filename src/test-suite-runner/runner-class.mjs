// @requirement REQ-STUDIO-019
// @feature STU005
// @feature STU002
// @feature STU022
// @scenario S-027
// 受控测试套件运行器主体：子进程调度、SSE 日志订阅、超时/中止清理与跑毕二次指纹复核。

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import {
  buildStudioChildEnv,
  computePathDigest,
  normalizeSliceId,
  resolveStudioRuntimeLayout,
} from '../runtime-store.mjs';
import {
  discoverRepoTestFiles,
  discoverRepoTestFilesDetailed,
  validateSingleTestFile,
} from './discovery-and-status.mjs';
import { REMOTE_RECOMMENDED_COMMAND } from './remote-receipts.mjs';
import {
  computeRepoCompositeFingerprint,
  computeSourceFingerprint,
} from './fingerprint.mjs';
import {
  prepareDraftTestSandbox,
  writeTestRunReceiptToDisk,
} from './sandbox-and-receipts.mjs';
import {
  makeHttpError,
  resolveCommandExecutable,
} from './shared.mjs';


export function computeAdaptiveSuiteTimeoutMs(scriptCount, { baseMs = 180_000, perScriptMs = 15_000, capMs = 3_600_000 } = {}) {
  const count = Number.isFinite(Number(scriptCount)) ? Math.max(0, Math.floor(Number(scriptCount))) : 0;
  const adaptive = baseMs + Math.max(0, count - 8) * perScriptMs;
  return Math.max(baseMs, Math.min(capMs, adaptive));
}

/**
 * 受控测试套件运行器：支持 smoke / full / single、双轨收据隔离、v2 沙箱只读联结与跑毕二次指纹复核。
 */
export class StudioTestSuiteRunner {
  #jobs = new Map();
  #persistQueues = new Map();
  #maxLogsPerJob;
  #defaultSingleTimeoutMs;
  #defaultSuiteTimeoutMs;

  constructor({
    maxLogsPerJob = 5000,
    defaultSingleTimeoutMs = 60_000,
    defaultSuiteTimeoutMs = 180_000,
  } = {}) {
    this.#maxLogsPerJob = maxLogsPerJob;
    this.#defaultSingleTimeoutMs = defaultSingleTimeoutMs;
    this.#defaultSuiteTimeoutMs = defaultSuiteTimeoutMs;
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

  #pushLog(job, stream, text) {
    job.nextSeq = (job.nextSeq || 0) + 1;
    const seq = job.nextSeq;
    const entry = {
      seq,
      jobId: job.jobId,
      stream,
      text: String(text ?? ''),
      ts: new Date().toISOString(),
    };
    if (job.logs.length < this.#maxLogsPerJob) {
      job.logs.push(entry);
    }
    const frame = `id: ${seq}\nevent: log\ndata: ${JSON.stringify(entry)}\n\n`;
    for (const sub of job.subscribers) {
      try {
        sub.write(frame);
      } catch {
        job.subscribers.delete(sub);
      }
    }
  }

  #finishJob(job, donePayload) {
    job.nextSeq = (job.nextSeq || 0) + 1;
    const seq = job.nextSeq;
    job.doneSeq = seq;
    const payload = { seq, ...donePayload };
    const frame = `id: ${seq}\nevent: done\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const sub of job.subscribers) {
      try {
        sub.write(frame);
        sub.end();
      } catch {
        // ignore closed connection
      }
    }
    job.subscribers.clear();
  }

  #terminateChild(job) {
    const child = job.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    try {
      if (job.detached && child.pid) {
        process.kill(-child.pid, 'SIGTERM');
      } else {
        child.kill('SIGTERM');
      }
    } catch {
      try { child.kill('SIGTERM'); } catch {}
    }
    const killTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          if (job.detached && child.pid) {
            process.kill(-child.pid, 'SIGKILL');
          } else {
            child.kill('SIGKILL');
          }
        } catch {
          try { child.kill('SIGKILL'); } catch {}
        }
      }
    }, 1500);
    killTimer.unref?.();
    job.killTimer = killTimer;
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
  } = {}) {
    const cleanMode = String(mode ?? 'smoke').trim().toLowerCase();
    if (!['smoke', 'full', 'single'].includes(cleanMode)) {
      throw makeHttpError(400, `不支持的测试运行模式 "${mode}"；仅支持 smoke、full 或 single。`, 'INVALID_TEST_MODE');
    }
    if (!repoRecord?.realPath) {
      throw makeHttpError(400, '缺少目标仓库路径。', 'INVALID_REPO');
    }

    const repoReal = await realpath(resolve(String(repoRecord.realPath))).catch(() => null);
    if (!repoReal) {
      throw makeHttpError(404, '目标仓库目录不存在。', 'REPO_NOT_FOUND');
    }

    const cleanTrack = track === 'draft' ? 'draft' : 'release';
    const normSliceId = sliceId ? normalizeSliceId(sliceId) : null;
    let effectiveOverlayDir = draftFilesOverlayDir ? resolve(String(draftFilesOverlayDir)) : null;
    if (cleanTrack === 'draft' && !effectiveOverlayDir && normSliceId) {
      const layout = await resolveStudioRuntimeLayout({
        workspaceRoot: repoReal,
        homeDir,
        runtimeBaseDir,
      });
      const candidate = join(layout.iterationDraftsDir, normSliceId, 'files');
      const st = await lstat(candidate).catch(() => null);
      if (st && st.isDirectory() && !st.isSymbolicLink()) {
        effectiveOverlayDir = candidate;
      }
    }

    let sandbox = null;
    let execRoot = repoReal;
    if (cleanTrack === 'draft' && effectiveOverlayDir) {
      sandbox = await prepareDraftTestSandbox(repoReal, effectiveOverlayDir);
      execRoot = sandbox.sandboxWorkDir;
    }

    const effectivePathEnv = `${dirname(process.execPath)}${delimiter}${process.env.PATH || ''}`;
    const childEnv = buildStudioChildEnv(process.env, {
      PATH: effectivePathEnv,
      CI: '1',
    });
    delete childEnv.NODE_TEST_CONTEXT;

    let cmd;
    let args;
    let resolvedSingleRel = null;

    try {
      if (cleanMode === 'single') {
        const checked = await validateSingleTestFile(execRoot, testFile);
        resolvedSingleRel = checked.relPath;
        cmd = process.execPath;
        args = ['--test', checked.realPath];
      } else {
        let pkg = null;
        try {
          const pkgPath = join(execRoot, 'package.json');
          const st = await lstat(pkgPath);
          if (!st.isSymbolicLink() && st.isFile()) {
            pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
          }
        } catch {}

        const scriptName = cleanMode === 'smoke' ? 'test:smoke' : 'test';
        const hasScript = Boolean(pkg?.scripts && typeof pkg.scripts[scriptName] === 'string' && pkg.scripts[scriptName].trim());
        if (hasScript) {
          const pnpmBin = await resolveCommandExecutable('pnpm', effectivePathEnv);
          const npmBin = await resolveCommandExecutable('npm', effectivePathEnv);
          if (pnpmBin) {
            cmd = pnpmBin;
            args = cleanMode === 'smoke' ? ['run', 'test:smoke'] : ['test'];
          } else if (npmBin) {
            cmd = npmBin;
            args = cleanMode === 'smoke' ? ['run', 'test:smoke'] : ['test'];
          } else {
            throw makeHttpError(500, '未找到可用的 pnpm 或 npm 命令执行 package.json 测试脚本。', 'PACKAGE_MANAGER_UNAVAILABLE');
          }
        } else {
          const detailed = await discoverRepoTestFilesDetailed(execRoot);
          const discovered = detailed.filter(d => d.runtimeKind === 'node').map(d => d.path);
          const pythonFiles = detailed.filter(d => d.runtimeKind === 'python');
          if (discovered.length === 0 && pythonFiles.length > 0) {
            throw makeHttpError(
              409,
              `检测到 ${pythonFiles.length} 个 Python 测试脚本（仅支持远端工作站或隔离环境执行），本机 Studio 已拦截自动运行；请在远端执行「${REMOTE_RECOMMENDED_COMMAND}」后导入测试收据。`,
              'REMOTE_EXECUTION_ONLY',
            );
          }
          if (discovered.length === 0) {
            throw makeHttpError(400, '未在当前仓库发现可执行的 *.test.mjs 测试脚本。', 'NO_TESTS_FOUND');
          }
          const selected = cleanMode === 'smoke' ? discovered.slice(0, 8) : discovered;
          cmd = process.execPath;
          args = ['--test', ...selected.map(rel => join(execRoot, rel))];
        }
      }
    } catch (err) {
      if (sandbox) await sandbox.cleanup();
      throw err;
    }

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
    const jobId = `test-${randomUUID().slice(0, 12)}`;
    const startedAtMs = Date.now();
    const discoveredAllForProgress = await discoverRepoTestFiles(execRoot).catch(() => []);
    const plannedScriptCount = cleanMode === 'single'
      ? 1
      : (cleanMode === 'smoke' && !args.includes('test:smoke') ? Math.min(8, discoveredAllForProgress.length) : discoveredAllForProgress.length);
    const adaptiveSuiteTimeoutMs = computeAdaptiveSuiteTimeoutMs(plannedScriptCount, { baseMs: this.#defaultSuiteTimeoutMs });
    const effectiveTimeoutMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
      ? Math.max(50, Math.round(Number(timeoutMs)))
      : (cleanMode === 'single' ? this.#defaultSingleTimeoutMs : adaptiveSuiteTimeoutMs);

    const job = {
      jobId,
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
      startedAt: new Date(startedAtMs).toISOString(),
      sourceFingerprint,
      compositeFingerprint,
      aborted: false,
      timedOut: false,
      logs: [],
      subscribers: new Set(),
      receipt: null,
      child: null,
      detached: process.platform !== 'win32',
      timeoutTimer: null,
      killTimer: null,
    };
    this.#jobs.set(jobId, job);

    if (this.#jobs.size > 100) {
      for (const [oldId, oldJob] of this.#jobs) {
        if (oldJob.status !== 'running' && this.#jobs.size > 60) {
          this.#jobs.delete(oldId);
        }
      }
    }

    const child = spawn(cmd, args, {
      cwd: execRoot,
      shell: false,
      detached: job.detached,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    job.child = child;
    this.#pushLog(
      job,
      'stdout',
      cleanMode === 'single'
        ? `[启动] 正在运行单脚本：${resolvedSingleRel || testFile || ''}`
        : `[启动] 正在执行${cleanMode === 'smoke' ? '冒烟测试集' : '全量测试套件'}${plannedScriptCount > 0 ? `（预计覆盖 ${plannedScriptCount} 个测试脚本）` : ''}，命令：${basename(cmd)} ${args.slice(0, 4).join(' ')}${args.length > 4 ? ' …' : ''}`,
    );

    const lineCarry = { stdout: '', stderr: '' };
    const consumeChunk = (streamName, chunk) => {
      const combined = lineCarry[streamName] + chunk.toString('utf8');
      const parts = combined.split(/\r?\n/);
      lineCarry[streamName] = parts.pop() ?? '';
      for (const line of parts) {
        this.#pushLog(job, streamName, line);
      }
    };
    child.stdout?.on('data', chunk => consumeChunk('stdout', chunk));
    child.stderr?.on('data', chunk => consumeChunk('stderr', chunk));

    job.timeoutTimer = setTimeout(() => {
      if (job.status !== 'running') return;
      job.timedOut = true;
      this.#pushLog(job, 'stderr', `[studio-test-runner] 测试任务超时（${effectiveTimeoutMs}ms），正在终止进程。`);
      this.#terminateChild(job);
    }, effectiveTimeoutMs);
    job.timeoutTimer.unref?.();

    let finalized = false;
    const finalize = async (code, spawnErr = null) => {
      if (finalized) return;
      finalized = true;
      if (job.timeoutTimer) {
        clearTimeout(job.timeoutTimer);
        job.timeoutTimer = null;
      }
      if (job.killTimer) {
        clearTimeout(job.killTimer);
        job.killTimer = null;
      }
      for (const streamName of ['stdout', 'stderr']) {
        if (lineCarry[streamName]) {
          this.#pushLog(job, streamName, lineCarry[streamName]);
          lineCarry[streamName] = '';
        }
      }
      if (spawnErr) {
        this.#pushLog(job, 'stderr', `[studio-test-runner] 进程启动失败：${spawnErr.message}`);
      }

      const durationMs = Math.max(0, Date.now() - startedAtMs);
      let finalStatus = 'failed';
      if (job.aborted) finalStatus = 'aborted';
      else if (!job.timedOut && !spawnErr && code === 0) finalStatus = 'passed';

      const exitCode = Number.isInteger(code)
        ? code
        : (job.timedOut ? 124 : (job.aborted ? 130 : 1));

      // 跑毕二次重算指纹，拦截测试途中改文件造成的脏收据签发
      const postSourceFingerprint = await computeSourceFingerprint(job.repoReal, {
        draftFilesOverlayDir: job.track === 'draft' ? job.draftFilesOverlayDir : null,
      }).catch(() => job.sourceFingerprint);
      const postCompositeFingerprint = await computeRepoCompositeFingerprint({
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

      const fingerprintDrifted = Boolean(
        postSourceFingerprint !== job.sourceFingerprint
        || postCompositeFingerprint !== job.compositeFingerprint,
      );
      if (fingerprintDrifted && finalStatus === 'passed') {
        this.#pushLog(job, 'stderr', '[studio-test-runner] 检测到测试运行期间工作区或台账发生变更，拒绝签发合格收据（dirtySinceLastPass=true）。');
      }

      const receipt = {
        schemaVersion: 1,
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
        timedOut: job.timedOut,
        aborted: job.aborted,
        startedAt: job.startedAt,
        finishedAt: new Date().toISOString(),
        durationMs,
        sourceFingerprint: job.sourceFingerprint,
        compositeFingerprint: job.compositeFingerprint,
        postSourceFingerprint,
        postCompositeFingerprint,
        fingerprintDrifted,
        passedSigned: finalStatus === 'passed' && job.mode !== 'single' && !fingerprintDrifted,
        logLineCount: job.logs.length,
      };

      try {
        await this.#persistReceipt({
          runtimeDir: job.runtimeDir,
          receipt,
          track: job.track,
          sliceId: job.sliceId,
        });
      } catch (persistErr) {
        this.#pushLog(job, 'stderr', `[studio-test-runner] 仓外收据落盘警告：${persistErr.message}`);
      } finally {
        if (sandbox) await sandbox.cleanup();
      }

      job.status = finalStatus;
      job.exitCode = exitCode;
      job.durationMs = durationMs;
      job.receipt = receipt;

      if (typeof onComplete === 'function') {
        try {
          await onComplete(receipt);
        } catch {}
      }

      this.#finishJob(job, {
        jobId,
        status: finalStatus,
        exitCode,
        durationMs,
        receipt,
      });
    };

    child.once('error', err => {
      void finalize(1, err);
    });
    child.once('close', code => {
      void finalize(code);
    });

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
      streamUrl: `/api/studio/tests/stream?jobId=${encodeURIComponent(jobId)}`,
    };
  }

  subscribeStream(jobId, res, { lastEventId = null } = {}) {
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
          receipt: job.receipt,
        })}\n\n`);
      }
      res.end();
      return { ok: true };
    }

    job.subscribers.add(res);
    const cleanup = () => job.subscribers.delete(res);
    res.once('close', cleanup);
    res.once('error', cleanup);
    return { ok: true };
  }

  abortRun(jobId) {
    const cleanId = String(jobId || '').trim();
    const job = this.#jobs.get(cleanId);
    if (!job) {
      return { ok: false, statusCode: 404, error: `未找到指定的测试运行任务：${cleanId}` };
    }
    if (job.status !== 'running') {
      return { ok: true, jobId: cleanId, status: job.status, alreadyFinished: true };
    }
    job.aborted = true;
    this.#pushLog(job, 'stderr', '[studio-test-runner] 收到人工中止指令，正在终止测试进程。');
    this.#terminateChild(job);
    return { ok: true, jobId: cleanId, status: 'aborting' };
  }

  getJob(jobId) {
    const job = this.#jobs.get(String(jobId || '').trim());
    if (!job) return null;
    return {
      jobId: job.jobId,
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
      receipt: job.receipt,
    };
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

  closeAll() {
    for (const job of this.#jobs.values()) {
      if (job.status === 'running') {
        job.aborted = true;
        this.#terminateChild(job);
      }
      for (const sub of job.subscribers) {
        try { sub.end(); } catch {}
      }
      job.subscribers.clear();
    }
  }
}
