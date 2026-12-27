// @requirement REQ-STUDIO-042
// @spec SPEC-STUDIO-20261226-1
// 测试运行器看门狗预算解析、跨平台进程树快照采集、三层脱敏净化、无原地污染视角剥离与 PID 复用安全进程回收。

import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import {
  bindProcessToWin32JobObject,
  scrubSecretsFromErrorText,
  terminateProcessTree,
} from 'skill-family-execution-driver';
import { redactAbsoluteRepoPaths } from '../guided-workbench/shared.mjs';
import { sanitizePublicText } from '../markdown-render.mjs';
import { readUiState } from '../runtime-store.mjs';
import { isProtocolEnumFieldValueExempt, maskSensitiveLiterals } from '../sheet-guard.mjs';

function maskDeepStringsWithSecrets(val, extraSecrets = [], endpointTier = 'public_cloud', seen = new Set(), fieldKey = null) {
  const secrets = Array.isArray(extraSecrets) ? extraSecrets : [];
  if (typeof val === 'string') {
    if (fieldKey && isProtocolEnumFieldValueExempt(fieldKey, val, { extraSecrets: secrets })) return val;
    const firstPass = secrets.length > 0 ? scrubSecretsFromErrorText(val, ...secrets) : val;
    return maskSensitiveLiterals(firstPass, { extraSecrets: secrets, endpointTier });
  }
  if (!val || typeof val !== 'object') return val;
  if (seen.has(val)) return null;
  seen.add(val);
  try {
    if (Array.isArray(val)) {
      return val.map(item => maskDeepStringsWithSecrets(item, secrets, endpointTier, seen));
    }
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = maskDeepStringsWithSecrets(v, secrets, endpointTier, seen, k);
    }
    return out;
  } finally {
    seen.delete(val);
  }
}

const execFileAsync = promisify(execFile);

export const DEFAULT_SINGLE_PER_FILE_TIMEOUT_MS = 150_000;
export const DEFAULT_SINGLE_WALL_TIMEOUT_MS = 180_000;
export const DEFAULT_SINGLE_SOFT_IDLE_MS = 90_000;

export const DEFAULT_SUITE_PER_FILE_TIMEOUT_MS = 150_000;
export const DEFAULT_SUITE_WALL_TIMEOUT_MS = 300_000;
export const DEFAULT_SUITE_SOFT_IDLE_MS = 120_000;
export const DEFAULT_SUITE_HARD_IDLE_MS = 240_000;
export const MAX_SUITE_HARD_IDLE_MS = 900_000;
export const HARD_IDLE_WALL_MARGIN_MS = 10_000;

export const EXIT_PIPE_GRACE_MS = 3000;
export const CLOSE_ALL_EXIT_PIPE_GRACE_MS = 1500;
export const ON_COMPLETE_TIMEOUT_MS = 1500;
export const DIAG_SNAPSHOT_TIMEOUT_MS = 800;
export const MAX_SNAPSHOT_PROCESSES = 16;
export const MAX_DIAG_SUMMARY_CHARS = 160;

/**
 * 解析 POSIX `ps -axo time=` 输出的累计 CPU 时间（兼容 BSD `M:SS.cc` / `H:MM:SS.cc` 与 Linux `HH:MM:SS` / `D-HH:MM:SS`）。
 */
export function parsePsCpuTimeMs(rawTime) {
  const txt = String(rawTime ?? '').trim();
  if (!txt) return 0;
  let days = 0;
  let rest = txt;
  const dashIdx = txt.indexOf('-');
  if (dashIdx > 0) {
    const parsedDays = Number(txt.slice(0, dashIdx));
    if (!Number.isFinite(parsedDays) || parsedDays < 0) return 0;
    days = parsedDays;
    rest = txt.slice(dashIdx + 1);
  }
  const parts = rest.split(':');
  let seconds = 0;
  if (parts.length === 3) {
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const s = Number(parts[2]);
    if (!Number.isFinite(h) || !Number.isFinite(m) || !Number.isFinite(s)) return 0;
    seconds = h * 3600 + m * 60 + s;
  } else if (parts.length === 2) {
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    if (!Number.isFinite(m) || !Number.isFinite(s)) return 0;
    seconds = m * 60 + s;
  } else if (parts.length === 1) {
    const s = Number(parts[0]);
    if (!Number.isFinite(s)) return 0;
    seconds = s;
  } else {
    return 0;
  }
  if (seconds < 0) return 0;
  return Math.round((days * 86400 + seconds) * 1000);
}

/**
 * 解析单次测试运行的两段看门狗预算，严格维护超时不变式：
 *   perFileTimeout < hardIdleKillMs < wallTimeoutMs
 *   softIdleWarnMs <= hardIdleKillMs
 */
export function resolveRunnerWatchdogConfig({
  mode = 'smoke',
  wallTimeoutMs,
  perFileTimeoutMs = undefined,
  softIdleWarnMs = undefined,
  hardIdleKillMs = undefined,
  env = process.env,
} = {}) {
  const warnings = [];
  const wallMs = Number.isFinite(Number(wallTimeoutMs)) && Number(wallTimeoutMs) > 0
    ? Math.round(Number(wallTimeoutMs))
    : (mode === 'single' ? DEFAULT_SINGLE_WALL_TIMEOUT_MS : DEFAULT_SUITE_WALL_TIMEOUT_MS);

  const effectivePerFileMs = Number.isFinite(Number(perFileTimeoutMs)) && Number(perFileTimeoutMs) > 0
    ? Math.round(Number(perFileTimeoutMs))
    : (mode === 'single' ? DEFAULT_SINGLE_PER_FILE_TIMEOUT_MS : DEFAULT_SUITE_PER_FILE_TIMEOUT_MS);

  if (mode === 'single') {
    const rawSoft = Number.isFinite(Number(softIdleWarnMs)) && Number(softIdleWarnMs) > 0
      ? Math.round(Number(softIdleWarnMs))
      : DEFAULT_SINGLE_SOFT_IDLE_MS;
    return {
      mode: 'single',
      wallTimeoutMs: wallMs,
      perFileTimeoutMs: effectivePerFileMs,
      softIdleWarnMs: rawSoft < wallMs ? rawSoft : null,
      hardIdleKillMs: null,
      warnings,
    };
  }

  let softMs = Number.isFinite(Number(softIdleWarnMs)) && Number(softIdleWarnMs) > 0
    ? Math.round(Number(softIdleWarnMs))
    : DEFAULT_SUITE_SOFT_IDLE_MS;

  let hardMs = hardIdleKillMs === null
    ? null
    : (Number.isFinite(Number(hardIdleKillMs)) && Number(hardIdleKillMs) > 0
      ? Math.round(Number(hardIdleKillMs))
      : DEFAULT_SUITE_HARD_IDLE_MS);

  const minHardIdleMs = Math.max(effectivePerFileMs + 1000, softMs);
  const maxHardIdleMs = Math.min(MAX_SUITE_HARD_IDLE_MS, wallMs - HARD_IDLE_WALL_MARGIN_MS);

  const rawEnvIdle = env?.STUDIO_TEST_IDLE_TIMEOUT_MS;
  if (rawEnvIdle !== undefined && String(rawEnvIdle).trim() !== '') {
    const parsedEnv = Number(String(rawEnvIdle).trim());
    if (!Number.isFinite(parsedEnv) || parsedEnv <= 0) {
      warnings.push(`STUDIO_TEST_IDLE_TIMEOUT_MS 值无效（${String(rawEnvIdle).slice(0, 40)}），已忽略并沿用默认空闲中止阈值。`);
    } else if (parsedEnv < minHardIdleMs) {
      warnings.push(`STUDIO_TEST_IDLE_TIMEOUT_MS=${Math.round(parsedEnv)}ms 低于安全下界 ${minHardIdleMs}ms，已忽略并沿用默认阈值。`);
    } else if (maxHardIdleMs >= minHardIdleMs) {
      const clamped = Math.min(Math.round(parsedEnv), maxHardIdleMs);
      if (clamped < Math.round(parsedEnv)) {
        warnings.push(`STUDIO_TEST_IDLE_TIMEOUT_MS=${Math.round(parsedEnv)}ms 超出上界 ${maxHardIdleMs}ms，已收敛至 ${clamped}ms。`);
      }
      hardMs = clamped;
    } else {
      hardMs = Math.round(parsedEnv);
    }
  }

  // 短壁钟自适应退让：若无法满足 perFileTimeout < hardIdleKillMs <= wallTimeoutMs - 10000，则关闭硬空闲强杀
  if (
    hardMs === null
    || maxHardIdleMs < minHardIdleMs
    || hardMs > maxHardIdleMs
    || hardMs <= effectivePerFileMs
    || hardMs < softMs
  ) {
    hardMs = null;
  }

  if (softMs >= wallMs || (hardMs !== null && softMs > hardMs)) {
    softMs = null;
  }

  return {
    mode,
    wallTimeoutMs: wallMs,
    perFileTimeoutMs: effectivePerFileMs,
    softIdleWarnMs: softMs,
    hardIdleKillMs: hardMs,
    warnings,
  };
}

function sanitizeTextThreeLayers(text, { repoReal = '', extraPaths = [], extraSecrets = [], maxLen = MAX_DIAG_SUMMARY_CHARS } = {}) {
  const step1 = redactAbsoluteRepoPaths(String(text ?? ''), repoReal, extraPaths);
  const step2 = sanitizePublicText(step1);
  const step3 = maskDeepStringsWithSecrets(step2, extraSecrets, 'public_cloud');
  const flat = String(step3 ?? '').replace(/[\r\n]+/g, ' ').trim();
  return maxLen > 0 && flat.length > maxLen ? `${flat.slice(0, maxLen - 1)}…` : flat;
}

/**
 * 对 hangDiagnostics 快照执行严格白名单投影、16 条截断、单条摘要 ≤ 160 字及三层脱敏流水线。
 */
export function sanitizeHangDiagnostics(rawDiag, { repoReal = '', extraPaths = [], extraSecrets = [] } = {}) {
  if (!rawDiag || typeof rawDiag !== 'object') return null;
  const redactOpts = { repoReal, extraPaths, extraSecrets };
  const cleanStr = (v, maxLen = MAX_DIAG_SUMMARY_CHARS) => sanitizeTextThreeLayers(v, { ...redactOpts, maxLen });

  const processes = Array.isArray(rawDiag.processes)
    ? rawDiag.processes.slice(0, MAX_SNAPSHOT_PROCESSES).map(item => {
        const rawComm = String(item?.comm ?? '');
        const commBase = basename(rawComm.replace(/\\/g, '/')) || 'unknown';
        const cleanComm = cleanStr(commBase, 80);
        const cleanEtime = cleanStr(item?.etime ?? '', 32);
        const cleanTime = cleanStr(item?.time ?? '', 32);
        const pcpuNum = Number(item?.pcpu);
        const cleanPcpu = Number.isFinite(pcpuNum) ? Number(pcpuNum.toFixed(1)) : 0;
        const pid = Number.isInteger(Number(item?.pid)) ? Number(item.pid) : null;
        const ppid = Number.isInteger(Number(item?.ppid)) ? Number(item.ppid) : null;
        const pgid = Number.isInteger(Number(item?.pgid)) ? Number(item.pgid) : null;
        const rawSummary = item?.summary
          ? String(item.summary)
          : `${cleanComm} (pid=${pid ?? '?'}, etime=${cleanEtime || '?'}, cpu=${cleanTime || '?'}, pcpu=${cleanPcpu}%)`;
        return {
          pid,
          ppid,
          pgid,
          etime: cleanEtime,
          time: cleanTime,
          pcpu: cleanPcpu,
          comm: cleanComm,
          summary: cleanStr(rawSummary, MAX_DIAG_SUMMARY_CHARS),
        };
      })
    : [];

  const sanitized = {
    supported: Boolean(rawDiag.supported),
    platform: cleanStr(rawDiag.platform || process.platform, 32),
    ...(rawDiag.reason ? { reason: cleanStr(rawDiag.reason, MAX_DIAG_SUMMARY_CHARS) } : {}),
    ...(rawDiag.summary ? { summary: cleanStr(rawDiag.summary, MAX_DIAG_SUMMARY_CHARS) } : {}),
    ...(rawDiag.terminationNote ? { terminationNote: cleanStr(rawDiag.terminationNote, MAX_DIAG_SUMMARY_CHARS) } : {}),
    capturedAt: typeof rawDiag.capturedAt === 'string' ? rawDiag.capturedAt : new Date().toISOString(),
    totalCpuMs: Number.isFinite(Number(rawDiag.totalCpuMs)) ? Math.max(0, Math.round(Number(rawDiag.totalCpuMs))) : null,
    processCount: Number.isInteger(Number(rawDiag.processCount)) ? Math.max(0, Number(rawDiag.processCount)) : processes.length,
    truncated: Boolean(rawDiag.truncated || (Array.isArray(rawDiag.processes) && rawDiag.processes.length > MAX_SNAPSHOT_PROCESSES)),
    processes,
  };

  return maskDeepStringsWithSecrets(sanitized, extraSecrets, 'public_cloud');
}

/**
 * 跨平台进程树快照采集：
 * - POSIX 异步调用 `/bin/ps -axo pid=,ppid=,pgid=,etime=,time=,pcpu=,comm=`（禁用 -g/e/-E，timeout=800ms）；
 * - 在 JS 内求 `pgid === targetPgid` ∪ `descendants(rootPid)` 并集，按三层脱敏与体积上限净化；
 * - Windows 或缺少 `/bin/ps` 的容器环境优雅降级返回 `{ supported: false, platform, reason }`。
 */
export async function captureProcessTreeSnapshot({
  rootPid,
  pgid = null,
  repoReal = '',
  extraPaths = [],
  extraSecrets = [],
  platform = process.platform,
  execFileFn = execFileAsync,
} = {}) {
  const capturedAt = new Date().toISOString();
  if (platform === 'win32') {
    return sanitizeHangDiagnostics({
      supported: false,
      platform,
      reason: 'win32_ps_unavailable',
      summary: 'Windows 平台不支持 /bin/ps 进程树快照，已安全降级。',
      capturedAt,
      totalCpuMs: null,
      processCount: 0,
      processes: [],
    }, { repoReal, extraPaths, extraSecrets });
  }

  const numericRoot = Number.isInteger(Number(rootPid)) && Number(rootPid) > 0 ? Number(rootPid) : null;
  const targetPgid = Number.isInteger(Number(pgid)) && Number(pgid) > 0 ? Number(pgid) : numericRoot;
  if (!numericRoot) {
    return sanitizeHangDiagnostics({
      supported: false,
      platform,
      reason: 'invalid_root_pid',
      capturedAt,
      totalCpuMs: null,
      processCount: 0,
      processes: [],
    }, { repoReal, extraPaths, extraSecrets });
  }

  let stdout = '';
  try {
    const res = await execFileFn(
      '/bin/ps',
      ['-axo', 'pid=,ppid=,pgid=,etime=,time=,pcpu=,comm='],
      {
        shell: false,
        timeout: DIAG_SNAPSHOT_TIMEOUT_MS,
        maxBuffer: 256 * 1024,
        encoding: 'utf8',
      },
    );
    stdout = String(res?.stdout ?? '');
  } catch (err) {
    const code = err?.code || (err?.killed ? 'ps_timeout' : 'ps_exec_failed');
    return sanitizeHangDiagnostics({
      supported: false,
      platform,
      reason: String(code),
      summary: `进程快照采集不可用（${String(code)}），已安全降级。`,
      capturedAt,
      totalCpuMs: null,
      processCount: 0,
      processes: [],
    }, { repoReal, extraPaths, extraSecrets });
  }

  const rows = [];
  const childrenByPpid = new Map();
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    const row = {
      pid: Number(m[1]),
      ppid: Number(m[2]),
      pgid: Number(m[3]),
      etime: m[4],
      time: m[5],
      pcpu: Number(m[6]),
      comm: m[7],
    };
    rows.push(row);
    if (!childrenByPpid.has(row.ppid)) childrenByPpid.set(row.ppid, []);
    childrenByPpid.get(row.ppid).push(row.pid);
  }

  const matchedPids = new Set();
  const queue = [numericRoot];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (matchedPids.has(cur)) continue;
    matchedPids.add(cur);
    for (const childPid of (childrenByPpid.get(cur) || [])) {
      if (!matchedPids.has(childPid)) queue.push(childPid);
    }
  }

  const matchedRows = rows.filter(r => matchedPids.has(r.pid) || (targetPgid && r.pgid === targetPgid));
  let totalCpuMs = 0;
  for (const r of matchedRows) {
    totalCpuMs += parsePsCpuTimeMs(r.time);
  }

  const truncated = matchedRows.length > MAX_SNAPSHOT_PROCESSES;
  const topNames = matchedRows.slice(0, 4).map(r => basename(String(r.comm || '').replace(/\\/g, '/'))).join(', ');
  const summary = matchedRows.length > 0
    ? `检测到 ${matchedRows.length} 个关联进程（累计 CPU ${totalCpuMs}ms）：${topNames}`
    : '未检测到仍在活动的关联子进程。';

  return sanitizeHangDiagnostics({
    supported: true,
    platform,
    summary,
    capturedAt,
    totalCpuMs,
    processCount: matchedRows.length,
    truncated,
    processes: matchedRows,
  }, { repoReal, extraPaths, extraSecrets });
}

/**
 * 在 Windows 平台 spawn 成功后绑定 Win32 Job Object（非 win32 安全返回 null）。
 */
export function bindChildToWin32Job(child, { platform = process.platform, bindFn = bindProcessToWin32JobObject } = {}) {
  if (platform !== 'win32' || !child || !Number.isInteger(child.pid) || child.pid <= 0) {
    return { jobObject: null, bindFailed: false };
  }
  try {
    const jobObject = bindFn(child.pid, { platform });
    return { jobObject: jobObject || null, bindFailed: !jobObject };
  } catch {
    return { jobObject: null, bindFailed: true };
  }
}

/**
 * 终止仍在运行的子进程树：复用 skill-family-execution-driver 导出的 terminateProcessTree。
 */
export async function terminateActiveProcessTree(job, {
  forCloseAll = false,
  platform = process.platform,
  terminateFn = terminateProcessTree,
} = {}) {
  const child = job?.child;
  if (!child || !Number.isInteger(child.pid) || child.pid <= 0) {
    return { terminated: false, reason: 'no_child_pid' };
  }
  const graceMs = forCloseAll ? 1000 : 2000;
  try {
    const res = await terminateFn(
      { pid: child.pid, child, jobObject: job.win32JobObject || null },
      { graceMs, platform },
    );
    return { terminated: true, mechanism: res?.mechanism || 'terminateProcessTree', result: res };
  } catch {
    return { terminated: false, reason: 'terminate_process_tree_failed' };
  }
}

/**
 * 进程触发 `exit` 后仍因孙进程占用 stdio 管道挂起时的 PID 复用安全强杀：
 * - 绝不因 `child.exitCode !== null` 跳过；
 * - POSIX 仅当 `job.detached === true && job.pgid === child.pid` 时向 `-job.pgid` 发信号并忽略 ESRCH，绝不回退裸 PID；
 * - Windows 仅调用 spawn 时绑定的 Job Object `terminate()`，绑定失败记入诊断，绝不回退 `taskkill /PID`。
 */
export async function terminateExitedPipeHangProcessGroup(job, {
  platform = process.platform,
  killFn = process.kill,
  escalateDelayMs = 250,
} = {}) {
  if (platform === 'win32') {
    if (job?.win32JobObject && typeof job.win32JobObject.terminate === 'function') {
      try {
        await job.win32JobObject.terminate();
        return { attempted: true, mechanism: 'win32_job_object_only', note: '已通过 Win32 Job Object 清理退出后残留子进程。' };
      } catch {
        return { attempted: false, mechanism: 'win32_job_object_only', skippedReason: 'win32_job_terminate_failed', note: 'Win32 Job Object 终止失败，为防 PID 复用误杀已跳过 taskkill /PID。' };
      }
    }
    return {
      attempted: false,
      mechanism: 'win32_job_object_only',
      skippedReason: 'win32_job_object_unbound',
      note: 'Win32 Job Object 未成功绑定，为防 PID 复用误杀已跳过 taskkill /PID。',
    };
  }

  const childPid = job?.child?.pid;
  const pgid = job?.pgid;
  if (!(job?.detached === true && Number.isInteger(pgid) && pgid > 0 && pgid === childPid)) {
    return {
      attempted: false,
      mechanism: 'posix_pgid_only',
      skippedReason: 'detached_pgid_unavailable',
      note: '未处于独立进程组（detached/pgid 不匹配），为防 PID 复用误杀已跳过裸 PID 强杀。',
    };
  }

  const safeGroupKill = sig => {
    try {
      killFn(-pgid, sig);
      return true;
    } catch (err) {
      if (err?.code === 'ESRCH') return false;
      return false;
    }
  };

  const sentTerm = safeGroupKill('SIGTERM');
  if (sentTerm && escalateDelayMs > 0) {
    let timer = null;
    try {
      await new Promise(resolve => {
        timer = setTimeout(resolve, escalateDelayMs);
      });
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
    safeGroupKill('SIGKILL');
  }

  return {
    attempted: true,
    mechanism: 'posix_pgid_only',
    pgid,
    note: '已按独立进程组清理主进程退出后残留的孙进程。',
  };
}

export function lockTerminationReason(job, reason) {
  if (!job.terminationReason && reason) {
    job.terminationReason = reason;
    job.stateRev = (Number.isInteger(job.stateRev) ? job.stateRev : 1) + 1;
  }
  return job.terminationReason;
}

export async function awaitBounded(promise, timeoutMs) {
  if (!promise) return { timedOut: false, value: null };
  let timer = null;
  let timedOut = false;
  try {
    const value = await Promise.race([
      Promise.resolve(promise).catch(() => null),
      new Promise(resolveTimeout => {
        timer = setTimeout(() => {
          timedOut = true;
          resolveTimeout(null);
        }, Math.max(10, Math.round(timeoutMs)));
      }),
    ]);
    return { timedOut, value };
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }
}

/**
 * 为已 spawn 的测试子进程挂载两段式防误杀看门狗、壁钟超时与退出管道挂起（exit_pipe_hang）宽限控制器。
 */
export function attachJobWatchdogAndExitGrace({
  job,
  child,
  watchdogConfig,
  effectiveTimeoutMs,
  effectivePlatform,
  effectivePsExecFileFn,
  redactOpts,
  pushLog,
  finalize,
  isFinalized,
  isClosing,
  exitPipeGraceMs,
  closeAllExitPipeGraceMs,
  diagSnapshotTimeoutMs,
}) {
  const clearWatchdogTimer = () => {
    if (job.watchdogTimer) {
      clearTimeout(job.watchdogTimer);
      job.watchdogTimer = null;
    }
  };

  const captureDiag = (extraNote = null) => {
    const p = captureProcessTreeSnapshot({
      rootPid: child.pid,
      pgid: job.pgid,
      ...redactOpts,
      platform: effectivePlatform,
      ...(effectivePsExecFileFn ? { execFileFn: effectivePsExecFileFn } : {}),
    }).then(snap => {
      const merged = extraNote ? { ...(snap || {}), terminationNote: extraNote } : snap;
      const clean = sanitizeHangDiagnostics(merged, redactOpts);
      job.hangDiagnostics = clean;
      return clean;
    }).catch(() => null);
    job.inFlightDiagPromise = p;
    return p;
  };

  const armHardIdleCheck = () => {
    clearWatchdogTimer();
    if (isFinalized() || job.exited || watchdogConfig.hardIdleKillMs === null || watchdogConfig.softIdleWarnMs === null) return;
    const stepDelay = Math.max(50, watchdogConfig.hardIdleKillMs - watchdogConfig.softIdleWarnMs);
    job.watchdogTimer = setTimeout(async () => {
      job.watchdogTimer = null;
      if (isFinalized() || job.exited || job.status !== 'running') return;
      if (Date.now() - job.lastActivityAt < watchdogConfig.hardIdleKillMs) {
        armHardIdleCheck();
        return;
      }
      const snap2 = await captureDiag();
      if (isFinalized() || job.exited || job.status !== 'running') return;
      if (!snap2?.supported || job.softWarnBaselineCpuMs === null || snap2.totalCpuMs === null) {
        pushLog(job, 'stderr', '[studio-test-runner] 长时间无新输出且当前环境不支持进程 CPU 活性复核，已降级为静默提醒并交由壁钟超时兜底。');
        return;
      }
      if (snap2.totalCpuMs > job.softWarnBaselineCpuMs) {
        job.softWarnBaselineCpuMs = snap2.totalCpuMs;
        pushLog(job, 'stderr', `[studio-test-runner] 测试仍无新输出，但后台进程树累计 CPU 时间持续增长（${snap2.totalCpuMs}ms），已延后自动中止并继续观察。`);
        armHardIdleCheck();
        return;
      }
      lockTerminationReason(job, 'idle_timeout');
      job.timedOut = true;
      pushLog(job, 'stderr', `[studio-test-runner] 测试连续 ${watchdogConfig.hardIdleKillMs}ms 无新输出且进程树无 CPU 增长，正在中止进程。`);
      void terminateActiveProcessTree(job, { forCloseAll: isClosing(), platform: effectivePlatform });
    }, stepDelay);
    job.watchdogTimer.unref?.();
  };

  const armSoftIdleTimer = () => {
    clearWatchdogTimer();
    if (isFinalized() || job.exited || watchdogConfig.softIdleWarnMs === null) return;
    job.watchdogTimer = setTimeout(async () => {
      job.watchdogTimer = null;
      if (isFinalized() || job.exited || job.status !== 'running') return;
      const snap1 = await captureDiag();
      if (isFinalized() || job.exited || job.status !== 'running') return;
      job.softWarned = true;
      job.softWarnBaselineCpuMs = snap1?.supported ? snap1.totalCpuMs : null;
      pushLog(job, 'stderr', `[studio-test-runner] 测试已连续 ${watchdogConfig.softIdleWarnMs}ms 无新输出，正在持续观察进程活性。`);
      if (watchdogConfig.hardIdleKillMs !== null) {
        armHardIdleCheck();
      }
    }, watchdogConfig.softIdleWarnMs);
    job.watchdogTimer.unref?.();
  };

  const markActivity = () => {
    job.lastActivityAt = Date.now();
    job.softWarned = false;
    job.softWarnBaselineCpuMs = null;
    armSoftIdleTimer();
  };

  job.timeoutTimer = setTimeout(() => {
    if (isFinalized() || job.status !== 'running') return;
    lockTerminationReason(job, 'wall_timeout');
    job.timedOut = true;
    pushLog(job, 'stderr', `[studio-test-runner] 测试任务超时（${effectiveTimeoutMs}ms），正在终止进程。`);
    void captureDiag();
    void terminateActiveProcessTree(job, { forCloseAll: isClosing(), platform: effectivePlatform });
  }, effectiveTimeoutMs);
  job.timeoutTimer.unref?.();

  const triggerExitPipeHang = async code => {
    if (isFinalized()) return;
    lockTerminationReason(job, 'exit_pipe_hang');
    pushLog(job, 'stderr', '[studio-test-runner] 测试主进程已退出，但后台子进程仍占用输出通道，正在清理并强制收口。');
    // 先在清理孙进程前采集挂起进程树快照，既能捕获真实的占管孙进程，又避免强杀触发 close 抢跑在采集之前
    const preNote = job.win32JobBindFailed
      ? 'Win32 Job Object 绑定失败；已按防 PID 复用原则跳过 taskkill /PID。'
      : null;
    await awaitBounded(captureDiag(preNote), diagSnapshotTimeoutMs);
    const termInfo = await terminateExitedPipeHangProcessGroup(job, { platform: effectivePlatform });
    if (!isFinalized() && termInfo?.note && job.hangDiagnostics) {
      job.hangDiagnostics = sanitizeHangDiagnostics(
        { ...job.hangDiagnostics, terminationNote: preNote || termInfo.note },
        redactOpts,
      );
    }
    try { child.stdout?.destroy(); } catch {}
    try { child.stderr?.destroy(); } catch {}
    try { child.stdin?.destroy(); } catch {}
    await finalize(code, null);
  };

  const armExitGraceTimer = (graceMs, code) => {
    if (job.exitGraceTimer) {
      clearTimeout(job.exitGraceTimer);
      job.exitGraceTimer = null;
    }
    if (isFinalized()) return;
    job.exitGraceTimer = setTimeout(() => {
      job.exitGraceTimer = null;
      void triggerExitPipeHang(code);
    }, Math.max(20, Math.round(graceMs)));
  };

  job.shortenExitGrace = () => {
    if (!isFinalized() && job.exited && job.exitGraceTimer) {
      armExitGraceTimer(closeAllExitPipeGraceMs, job.exitedCode);
    }
  };

  child.once('exit', (code, signal) => {
    job.exited = true;
    job.exitedCode = code;
    job.exitedSignal = signal;
    clearWatchdogTimer();
    if (!isFinalized()) {
      armExitGraceTimer(isClosing() ? closeAllExitPipeGraceMs : exitPipeGraceMs, code);
    }
  });

  armSoftIdleTimer();
  return { markActivity, clearWatchdogTimer };
}

export function isRestrictedConsumerView(viewMode) {
  if (typeof viewMode === 'string') {
    const norm = viewMode.trim().toLowerCase();
    return norm === 'colleague' || norm === 'locked_consumer';
  }
  if (viewMode && typeof viewMode === 'object') {
    if (viewMode.consumerLockMode === 'locked_consumer') return true;
    if (viewMode.entryRole === 'colleague' || viewMode.previewRole === 'colleague' || viewMode.role === 'colleague') {
      return true;
    }
  }
  return false;
}

function deepCloneStrippingHangDiagnostics(value, seen = new WeakMap()) {
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) return seen.get(value);
  if (Array.isArray(value)) {
    const arr = [];
    seen.set(value, arr);
    for (const item of value) {
      arr.push(deepCloneStrippingHangDiagnostics(item, seen));
    }
    return arr;
  }
  const out = {};
  seen.set(value, out);
  for (const [k, v] of Object.entries(value)) {
    if (k === 'hangDiagnostics') continue;
    out[k] = deepCloneStrippingHangDiagnostics(v, seen);
  }
  return out;
}

/**
 * 无原地污染的测试收据视角净化纯函数：
 * 在 `colleague` / `locked_consumer` 视角下返回剥离 `hangDiagnostics` 的全新对象，
 * 绝不原地修改内存对象或 `repoCache`。
 */
export function sanitizeTestReceiptForView(receipt, viewMode = 'author') {
  if (!receipt || typeof receipt !== 'object') return receipt ?? null;
  if (!isRestrictedConsumerView(viewMode)) {
    return structuredClone(receipt);
  }
  return deepCloneStrippingHangDiagnostics(receipt);
}

/**
 * 无原地污染地对包含测试收据的接口响应体（如 `/api/studio/repo`、`/api/studio/tests/status`）按视角投影。
 */
export function projectTestPayloadForView(payload, viewMode = 'author') {
  if (!payload || typeof payload !== 'object') return payload;
  if (!isRestrictedConsumerView(viewMode)) return payload;
  return deepCloneStrippingHangDiagnostics(payload);
}

/**
 * 从当前请求的查询参数与仓外 `ui-state.json` 解析测试出口视角（`locked_consumer` / `colleague` / `author`）。
 */
export async function resolveRequestTestViewMode(ctx, url) {
  const roleParam = String(
    url?.searchParams?.get('viewMode')
    ?? url?.searchParams?.get('role')
    ?? '',
  ).trim().toLowerCase();
  if (roleParam === 'locked_consumer') return 'locked_consumer';
  if (roleParam === 'colleague') return 'colleague';
  const uiRes = await readUiState({
    workspaceRoot: ctx?.activeRootReal,
    homeDir: ctx?.effectiveHomeDir,
    runtimeBaseDir: ctx?.runtimeBaseDir,
  }).catch(() => null);
  const st = uiRes?.state || {};
  if (st.consumerLockMode === 'locked_consumer') return 'locked_consumer';
  if (st.entryRole === 'colleague' || st.previewRole === 'colleague') return 'colleague';
  return 'author';
}
