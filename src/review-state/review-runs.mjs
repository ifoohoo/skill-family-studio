// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// 一等 ReviewRun 状态机：单仓单飞与写租约守卫、启动僵尸自愈、429/529 自动降级与 STB 模型核验、服务端可信归档。

import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { writeFileAtomic } from 'skill-family-harness-node';
import {
  assertSafePathWithinBase,
  enqueueForRoot,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from '../runtime-store.mjs';
import { defaultWriteLeaseManager } from '../execution-txn-manager.mjs';
import { loadExecutionDriver } from '../stage-pipeline/environment.mjs';
import {
  archiveIndependentReviewReceipt,
  buildColdReadReviewPrompt,
  extractStudioReviewReceiptBlock,
  snapshotReviewTargetHashes,
} from './review-archive.mjs';
import {
  inspectColdReviewRoundStates,
  recordCompletedColdReviewRound,
} from './cold-review-rounds.mjs';

export const REVIEW_RUN_STATUSES = Object.freeze([
  'queued', 'running', 'fallback_retrying', 'awaiting_confirmation', 'archived', 'failed', 'cancelled',
]);

const STORE_SCHEMA_VERSION = 1;
const STORE_FILENAME = 'review-runs.json';
const MAX_STORED_RUNS = 50;
const ACTIVE_STATUSES = new Set(['queued', 'running', 'fallback_retrying']);
const TERMINAL_STATUSES = new Set(['archived', 'failed', 'cancelled']);
const FALLBACK_ERROR_CODES = new Set(['RATE_LIMITED', 'OVERLOADED', 'QUOTA_EXHAUSTED', 'MODEL_UNAVAILABLE']);

const inFlightByRunId = new Map();
const activeRunIdByRepo = new Map();

function makeRunErr(statusCode, code, message, extra = {}) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return Object.assign(err, extra);
}

const nowIso = () => new Date().toISOString();

function redactSensitiveText(input) {
  if (typeof input !== 'string') return input == null ? null : String(input);
  return input
    .replace(/\/Volumes\/[^/\n"'`]+(?:\/[^\s"'`]*)?|\/Users\/[^\s"'`]+|\/home\/[^\s"'`]+|\/private\/[^\s"'`]+|[A-Za-z]:\\[^\s"'`]+/g, '<PATH>')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1<REDACTED>')
    .replace(/\b(sk-[A-Za-z0-9_-]{8,})\b/g, '<REDACTED>')
    .replace(/((?:api[_-]?key|access[_-]?token|secret|authorization)\s*[:=]\s*)[^\s"',;]+/gi, '$1<REDACTED>');
}

function normalizeLineage(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  return !s || s === 'unknown' ? null : s;
}

function sanitizeAttempt(att) {
  return {
    hostId: att.hostId || null,
    requestedModelId: att.requestedModelId || null,
    detectedModelId: att.detectedModelId || null,
    resolvedLineage: att.resolvedLineage || null,
    status: att.status || 'failed',
    errorCode: att.errorCode || null,
    retryAfterSec: Number.isFinite(att.retryAfterSec) ? att.retryAfterSec : null,
    startedAt: att.startedAt || null,
    finishedAt: att.finishedAt || null,
    mockedForTest: Boolean(att.mockedForTest),
  };
}

function toPublicReviewRun(run) {
  if (!run || typeof run !== 'object') return null;
  const snaps = Array.isArray(run.targetSnapshots) ? run.targetSnapshots : [];
  return {
    runId: run.runId, repoId: run.repoId, status: run.status,
    selectionPolicy: run.selectionPolicy || 'auto_policy',
    reviewerHostId: run.reviewerHostId || null, reviewerModelId: run.reviewerModelId || null,
    detectedModelId: run.detectedModelId || null, resolvedLineage: run.resolvedLineage || null,
    resolvedFamily: run.resolvedFamily || null, slug: run.slug || null,
    reviewFocus: run.reviewFocus ? redactSensitiveText(run.reviewFocus) : '',
    targetPaths: snaps.map(s => s.relPath),
    targetSnapshots: snaps.map(s => ({ relPath: s.relPath, sha256: s.sha256, bytes: s.bytes })),
    attempts: Array.isArray(run.attempts) ? run.attempts.map(sanitizeAttempt) : [],
    fallbackReason: run.fallbackReason ? redactSensitiveText(run.fallbackReason) : null,
    errorCode: run.errorCode || null,
    errorMessage: run.errorMessage ? redactSensitiveText(run.errorMessage) : null,
    retryAfterSec: Number.isFinite(run.retryAfterSec) ? run.retryAfterSec : null,
    retryAdvice: run.retryAdvice ? redactSensitiveText(run.retryAdvice) : null,
    assistantText: run.assistantText ? redactSensitiveText(run.assistantText) : null,
    receiptPayload: run.receiptPayload || null,
    sessionReadOnlyVerified: Boolean(run.sessionReadOnlyVerified),
    sessionZeroWriteVerified: Boolean(run.sessionZeroWriteVerified),
    mockedForTest: Boolean(run.mockedForTest),
    archivedReceiptPath: run.archivedReceiptPath || null,
    createdAt: run.createdAt || null, startedAt: run.startedAt || null,
    updatedAt: run.updatedAt || null, finishedAt: run.finishedAt || null,
  };
}

function emitUpdate(onUpdate, run) {
  if (typeof onUpdate !== 'function' || !run) return;
  try { onUpdate(toPublicReviewRun(run)); } catch {}
}

function patchLastAttempt(attempts, patch) {
  const last = attempts.length - 1;
  return attempts.map((a, idx) => (idx === last ? { ...a, ...patch } : a));
}

async function resolveRepoCanonical(repoReal) {
  const raw = String(repoReal || '').trim();
  if (!raw) throw makeRunErr(400, 'MISSING_REPO_ROOT', '缺少仓库路径参数。');
  return realpath(resolve(raw)).catch(() => resolve(raw));
}

async function resolveRepoLayout(rootReal, homeDir = null, runtimeBaseDir = null) {
  const absRepo = await resolveRepoCanonical(rootReal);
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot: absRepo, homeDir, runtimeBaseDir });
  return { absRepo, layout };
}

async function readStoreRaw(layout) {
  const filePath = await assertSafePathWithinBase(layout.safeBaseBoundary, join(layout.runtimeDir, STORE_FILENAME));
  try {
    const st = await lstat(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return { filePath, runs: [] };
    const parsed = JSON.parse(await readFile(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.runs)) {
      return { filePath, runs: parsed.runs };
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') return { filePath, runs: [] };
  }
  return { filePath, runs: [] };
}

async function writeStoreRaw(layout, filePath, runs) {
  await mkdir(layout.runtimeDir, { recursive: true });
  const doc = {
    schemaVersion: STORE_SCHEMA_VERSION,
    rootDigest: layout.rootDigest,
    updatedAt: nowIso(),
    runs: runs.slice(-MAX_STORED_RUNS),
  };
  await writeAtomicWithFsync(filePath, `${JSON.stringify(doc, null, 2)}\n`);
}

async function mutateRunInStore(layout, runId, mutator) {
  return enqueueForRoot(layout.rootDigest, async () => {
    const { filePath, runs } = await readStoreRaw(layout);
    const idx = runs.findIndex(r => r && r.runId === runId);
    if (idx < 0) return null;
    const next = mutator(runs[idx]);
    if (!next) return runs[idx];
    runs[idx] = next;
    await writeStoreRaw(layout, filePath, runs);
    return next;
  });
}

function checkRepoWriteLeaseBusy(repoReal, rootDigest) {
  if (typeof defaultWriteLeaseManager?.getActiveLease === 'function') {
    return Boolean(defaultWriteLeaseManager.getActiveLease(rootDigest));
  }
  if (typeof defaultWriteLeaseManager?.getLeaseStatus === 'function') {
    return Boolean(defaultWriteLeaseManager.getLeaseStatus(repoReal, rootDigest)?.busy);
  }
  return false;
}

function assertNoRepoConflict(repoReal, rootDigest, repoKey) {
  if (activeRunIdByRepo.has(repoKey)) {
    throw makeRunErr(409, 'REVIEW_RUN_IN_PROGRESS', '当前仓库已有进行中的独立审阅任务，请等待完成或先取消后再发起。');
  }
  if (checkRepoWriteLeaseBusy(repoReal, rootDigest)) {
    throw makeRunErr(409, 'REPO_WRITE_LEASE_BUSY', '当前仓库正被写入租约占用，为避免审阅期间发生文件漂移，请稍后重试。');
  }
}

function classifyFailure(driver, errOrRes) {
  const classifyFn = typeof driver?.classifyHostCliError === 'function' ? driver.classifyHostCliError : null;
  const direct = errOrRes?.classifiedError
    || errOrRes?.stb?.extensions?.['x-host-cli-error']
    || errOrRes?.extensions?.['x-host-cli-error']
    || null;
  const stderr = [errOrRes?.stderr, errOrRes?.stderrText, errOrRes?.message, errOrRes?.error?.message]
    .filter(v => typeof v === 'string' && v.trim())
    .join('\n');
  const exitCode = Number.isInteger(errOrRes?.exitCode) ? errOrRes.exitCode : null;
  const fromDriver = direct || (classifyFn ? classifyFn(stderr, exitCode, errOrRes?.structuredError || errOrRes?.error || null) : null);
  const explicitCode = errOrRes?.errorCode || (FALLBACK_ERROR_CODES.has(errOrRes?.code) ? errOrRes.code : null);
  const errorCode = fromDriver?.errorCode || explicitCode || errOrRes?.code || 'REVIEW_EXECUTION_FAILED';
  const retryAfterSec = Number.isFinite(fromDriver?.retryAfterSec)
    ? fromDriver.retryAfterSec
    : (Number.isFinite(errOrRes?.retryAfterSec) ? errOrRes.retryAfterSec : null);
  const summary = redactSensitiveText(fromDriver?.summary || errOrRes?.message || `审阅执行失败（${errorCode}）`);
  return { errorCode, retryAfterSec, summary };
}

function inferLineageFromDriver(driver, hostId, modelId) {
  const fn = typeof driver?.inferModelLineage === 'function'
    ? driver.inferModelLineage
    : (typeof driver?.inferModelFamily === 'function' ? driver.inferModelFamily : null);
  return fn ? normalizeLineage(fn(hostId, modelId)) : null;
}

function extractAssistantTextFromStb(stb, fallbackStdout = '') {
  const turns = stb?.sessions?.[0]?.turns;
  if (Array.isArray(turns) && turns.length > 0) {
    const pieces = turns
      .map(t => t?.assistantText ?? t?.outputText ?? t?.responseText ?? t?.text ?? null)
      .filter(txt => typeof txt === 'string' && txt.trim())
      .map(txt => txt.trim());
    if (pieces.length > 0) return pieces.join('\n\n');
  }
  return String(fallbackStdout || '').trim();
}

function buildMockFaultStderr(faultSpec) {
  if (typeof faultSpec?.stderr === 'string' && faultSpec.stderr.trim()) return faultSpec.stderr;
  const code = String(faultSpec?.errorCode || faultSpec?.code || 'RATE_LIMITED').toUpperCase();
  const retry = Number.isFinite(faultSpec?.retryAfterSec) ? ` Retry-After: ${faultSpec.retryAfterSec}s` : '';
  if (code === 'OVERLOADED') return `HTTP 529 overloaded_error: service temporarily overloaded.${retry}`;
  if (code === 'QUOTA_EXHAUSTED') return `insufficient_quota: billing quota exhausted.${retry}`;
  if (code === 'MODEL_UNAVAILABLE') return `model_not_found: requested model unavailable.${retry}`;
  return `HTTP 429 Too Many Requests: rate_limit_exceeded.${retry}`;
}

async function runSandboxMockAttempt(sandboxMockFault, ctx) {
  if (typeof sandboxMockFault === 'function') {
    return { ...(await sandboxMockFault(ctx)), mockedForTest: true };
  }
  const seq = Array.isArray(sandboxMockFault?.attempts)
    ? sandboxMockFault.attempts
    : (Array.isArray(sandboxMockFault?.sequence) ? sandboxMockFault.sequence : null);
  const spec = seq ? seq[Math.min(ctx.attemptIndex, seq.length - 1)] : sandboxMockFault;
  const failCount = Number.isInteger(spec?.failAttempts) ? spec.failAttempts : 1;
  const shouldFail = seq
    ? Boolean(spec && !spec.ok && (spec.errorCode || spec.code || spec.stderr || spec.fail))
    : (spec?.failAll === true || ctx.attemptIndex < failCount);
  if (shouldFail) {
    const stderr = buildMockFaultStderr(spec);
    throw makeRunErr(503, spec?.errorCode || spec?.code || 'RATE_LIMITED', stderr, {
      errorCode: spec?.errorCode || spec?.code || null,
      stderr,
      exitCode: Number.isInteger(spec?.exitCode) ? spec.exitCode : 1,
      retryAfterSec: Number.isFinite(spec?.retryAfterSec) ? spec.retryAfterSec : null,
      mockedForTest: true,
    });
  }
  const cfg = seq ? spec : (spec?.fallbackSuccess || {});
  const receiptObj = cfg?.receiptPayload || {
    verdict: cfg?.verdict || 'PASS',
    summary: cfg?.summary || '沙箱模拟独立审阅通过（mockedForTest）。',
    findings: Array.isArray(cfg?.findings) ? cfg.findings : [],
  };
  const assistantText = typeof cfg?.assistantText === 'string' && cfg.assistantText.trim()
    ? cfg.assistantText
    : `沙箱模拟独立审阅意见。\n\n\`\`\`studio-review-receipt\n${JSON.stringify(receiptObj)}\n\`\`\``;
  return {
    assistantText,
    detectedModelId: cfg?.detectedModelId || ctx.modelId || `${ctx.hostId}-mock-model`,
    receiptPayload: receiptObj,
    sessionReadOnlyVerified: true,
    sessionZeroWriteVerified: true,
    mockedForTest: true,
  };
}

async function runDefaultDriverAttempt({ driver, layout, repoReal, repoId, runId, attemptIndex, candidate, prompt, targetSnapshots, signal }) {
  if (typeof driver?.runManagedHostCliSession !== 'function') {
    throw makeRunErr(500, 'DRIVER_UNAVAILABLE', '当前环境未加载受管宿主 CLI 执行驱动。');
  }
  const traceOutputDir = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.runtimeDir, 'review-traces', runId, `attempt-${attemptIndex}`),
  );
  await mkdir(traceOutputDir, { recursive: true });
  const stdoutChunks = [];
  const stderrChunks = [];
  const stb = await driver.runManagedHostCliSession({
    hostId: candidate.hostId, prompt, workspaceRoot: repoReal, traceOutputDir,
    bundleId: `${runId}-a${attemptIndex}`,
    subject: { id: repoId, kind: 'repository' },
    attempt: { id: `${runId}-a${attemptIndex}`, index: attemptIndex },
    sessionId: `${runId}-s${attemptIndex}`,
    modelId: candidate.modelId || null,
    allowedPatterns: [], toolProfile: 'readonly',
    launchRoleSpec: { role: 'reviewer', duty: '零历史冷读独立只读审阅', inputArtifacts: targetSnapshots.map(s => s.relPath) },
    signal,
    onStdoutChunk: chunk => { stdoutChunks.push(String(chunk || '')); },
    onStderrChunk: chunk => { stderrChunks.push(String(chunk || '')); },
  });
  const sess = stb?.sessions?.[0] || null;
  const exitCode = sess?.osProcess?.exitCode ?? 0;
  const observedWrites = Array.isArray(sess?.writeScope?.observedWrites) ? sess.writeScope.observedWrites : [];
  const classifiedError = stb?.extensions?.['x-host-cli-error'] || null;
  if (classifiedError || exitCode !== 0) {
    throw makeRunErr(502, classifiedError?.errorCode || 'HOST_CLI_FAILED', classifiedError?.summary || `宿主 CLI 异常退出（exit ${exitCode}）`, {
      classifiedError, stderr: stderrChunks.join(''), exitCode, stb,
    });
  }
  if (observedWrites.length > 0) {
    throw makeRunErr(409, 'REVIEW_SESSION_WROTE_FILES', '只读审阅会话检测到仓库文件写入，已拒止采纳本次结果。');
  }
  const rawModel = sess?.model?.id || null;
  const detectedModelId = rawModel && rawModel !== `${candidate.hostId}-default` ? rawModel : (candidate.modelId || rawModel || null);
  return {
    assistantText: extractAssistantTextFromStb(stb, stdoutChunks.join('')),
    detectedModelId, sessionReadOnlyVerified: true, sessionZeroWriteVerified: true, mockedForTest: false, stb,
  };
}

function buildCandidates(primaryHost, primaryModelId, reviewFallbacks) {
  const candidates = [{ hostId: primaryHost, modelId: primaryModelId }];
  const seen = new Set([`${primaryHost.toLowerCase()}::${String(primaryModelId || '').toLowerCase()}`]);
  for (const fb of (Array.isArray(reviewFallbacks) ? reviewFallbacks : [])) {
    const hostId = String(fb?.hostId || '').trim();
    const modelId = fb?.modelId ? String(fb.modelId).trim() : null;
    if (!hostId) continue;
    const key = `${hostId.toLowerCase()}::${String(modelId || '').toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push({ hostId, modelId });
    }
  }
  return candidates;
}

export async function recoverInterruptedReviewRuns({ rootReal, runtimeBaseDir = null, homeDir = null } = {}) {
  const { layout } = await resolveRepoLayout(rootReal, homeDir, runtimeBaseDir);
  return enqueueForRoot(layout.rootDigest, async () => {
    const { filePath, runs } = await readStoreRaw(layout);
    const now = nowIso();
    let recoveredCount = 0;
    for (const run of runs) {
      if (!run || !ACTIVE_STATUSES.has(run.status)) continue;
      run.status = 'failed';
      run.errorCode = 'INTERRUPTED_BY_RESTART';
      run.errorMessage = '服务重启导致进行中的独立审阅任务中断，请重新发起审阅。';
      run.finishedAt = now;
      run.updatedAt = now;
      if (Array.isArray(run.attempts)) {
        for (const att of run.attempts) {
          if (att && att.status === 'running') {
            att.status = 'failed';
            att.errorCode = 'INTERRUPTED_BY_RESTART';
            att.finishedAt = now;
          }
        }
      }
      recoveredCount += 1;
    }
    if (recoveredCount > 0) await writeStoreRaw(layout, filePath, runs);
    return recoveredCount;
  });
}

export async function getActiveReviewRun({ rootReal, repoId = null, runtimeBaseDir = null, homeDir = null } = {}) {
  const { layout } = await resolveRepoLayout(rootReal, homeDir, runtimeBaseDir);
  const { runs } = await readStoreRaw(layout);
  const filtered = repoId ? runs.filter(r => r && r.repoId === repoId) : runs.filter(Boolean);
  if (filtered.length === 0) return null;
  const rev = [...filtered].reverse();
  const picked = rev.find(r => ACTIVE_STATUSES.has(r.status))
    || rev.find(r => r.status === 'awaiting_confirmation')
    || filtered[filtered.length - 1];
  return toPublicReviewRun(picked);
}

export async function getReviewRunById({ rootReal, runId, runtimeBaseDir = null, homeDir = null } = {}) {
  if (!runId) return null;
  const { layout } = await resolveRepoLayout(rootReal, homeDir, runtimeBaseDir);
  const { runs } = await readStoreRaw(layout);
  const found = runs.find(r => r && r.runId === runId);
  return found ? toPublicReviewRun(found) : null;
}

export function waitForReviewRun(runId) {
  return inFlightByRunId.get(runId)?.promise || null;
}

export async function startReviewRun({
  repoRecord, targetPaths, reviewerHostId, reviewerModelId = null,
  selectionPolicy = 'auto_policy', reviewFallbacks = [], reviewFocus = '',
  slug = null, externalAuthorAttestation = null, hitlConfirmed = false,
  runtimeBaseDir = null, homeDir = null, onUpdate = null,
  executor = null, sandboxMockFault = null, awaitCompletion = false,
} = {}) {
  if (sandboxMockFault != null && process.env.STUDIO_ALLOW_MOCK_REVIEW_FAULT !== '1') {
    throw makeRunErr(403, 'MOCK_REVIEW_FAULT_DISABLED', '未启用 STUDIO_ALLOW_MOCK_REVIEW_FAULT=1，禁止使用审阅故障模拟模式。');
  }
  const primaryHost = String(reviewerHostId || '').trim();
  if (!primaryHost) throw makeRunErr(400, 'INVALID_REVIEWER_HOST', '请指定有效的审阅宿主（reviewerHostId）。');
  const policy = selectionPolicy === 'user_pinned' ? 'user_pinned' : 'auto_policy';
  const { absRepo: repoReal, layout } = await resolveRepoLayout(
    repoRecord?.rootReal || repoRecord?.path || repoRecord?.repoReal, homeDir, runtimeBaseDir,
  );
  const repoId = String(repoRecord?.id || layout.rootDigest);
  const repoKey = `${layout.rootDigest}::${repoId}`;

  assertNoRepoConflict(repoReal, layout.rootDigest, repoKey);

  const targetSnapshots = await snapshotReviewTargetHashes(repoReal, targetPaths);
  const roundStates = await inspectColdReviewRoundStates({
    repoReal,
    targetSnapshots,
    runtimeBaseDir,
    homeDir,
  });
  if (roundStates.mixedModes) {
    throw makeRunErr(
      409,
      'MIXED_REVIEW_MODES_REQUIRE_SPLIT',
      '当前批次混杂了全量冷读（第 1 至 3 轮）与定点复核（第 4 轮起）文档，请拆分为同模式批次分别发起。',
    );
  }
  const runId = `revrun-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
  const createdAt = nowIso();
  const baseRun = {
    runId, repoId, repoTier: repoRecord?.tier || repoRecord?.repoTier || null,
    status: 'queued', selectionPolicy: policy,
    reviewerHostId: primaryHost, reviewerModelId: reviewerModelId ? String(reviewerModelId).trim() : null,
    detectedModelId: null, resolvedLineage: null, resolvedFamily: null,
    slug: slug ? String(slug).trim().toLowerCase() : null,
    reviewFocus: String(reviewFocus || '').trim().slice(0, 600),
    externalAuthorAttestation: externalAuthorAttestation || null,
    hitlConfirmed: Boolean(hitlConfirmed),
    targetSnapshots, attempts: [],
    fallbackReason: null, errorCode: null, errorMessage: null, retryAfterSec: null, retryAdvice: null,
    assistantText: null, receiptPayload: null,
    sessionReadOnlyVerified: false, sessionZeroWriteVerified: false, mockedForTest: false,
    archivedReceiptPath: null, createdAt, startedAt: null, updatedAt: createdAt, finishedAt: null,
  };

  assertNoRepoConflict(repoReal, layout.rootDigest, repoKey);
  await enqueueForRoot(layout.rootDigest, async () => {
    if (activeRunIdByRepo.has(repoKey)) throw makeRunErr(409, 'REVIEW_RUN_IN_PROGRESS', '当前仓库已有进行中的独立审阅任务，请等待完成或先取消后再发起。');
    const { filePath, runs } = await readStoreRaw(layout);
    if (runs.some(r => r && r.repoId === repoId && ACTIVE_STATUSES.has(r.status))) {
      throw makeRunErr(409, 'REVIEW_RUN_IN_PROGRESS', '当前仓库存在未结束的独立审阅任务，请先取消或等待其完成。');
    }
    activeRunIdByRepo.set(repoKey, runId);
    runs.push(baseRun);
    await writeStoreRaw(layout, filePath, runs);
  });

  emitUpdate(onUpdate, baseRun);

  const runningRun = await mutateRunInStore(layout, runId, cur => {
    if (cur.status === 'cancelled') return cur;
    const t = nowIso();
    return { ...cur, status: 'running', startedAt: t, updatedAt: t };
  });
  emitUpdate(onUpdate, runningRun);

  const controller = new AbortController();
  const state = { controller, cancelled: false, repoKey, onUpdate, promise: null };
  const candidates = buildCandidates(primaryHost, baseRun.reviewerModelId, reviewFallbacks);
  const prompt = buildColdReadReviewPrompt({ targetSnapshots, reviewFocus: baseRun.reviewFocus, roundStates, repoReal, hostId: primaryHost, toolProfile: 'readonly' });
  const useSandboxMock = sandboxMockFault != null && process.env.STUDIO_ALLOW_MOCK_REVIEW_FAULT === '1';

  const executeLoop = async () => {
    try {
      const driver = await loadExecutionDriver().catch(() => null);
      for (let i = 0; i < candidates.length; i += 1) {
        if (controller.signal.aborted || state.cancelled) {
          return await getReviewRunById({ rootReal: repoReal, runId, runtimeBaseDir, homeDir });
        }
        const cand = candidates[i];
        const attStart = nowIso();
        const attemptRec = {
          hostId: cand.hostId, requestedModelId: cand.modelId || null,
          detectedModelId: null, resolvedLineage: null, status: 'running',
          errorCode: null, retryAfterSec: null, startedAt: attStart, finishedAt: null, mockedForTest: useSandboxMock,
        };
        await mutateRunInStore(layout, runId, cur => (cur.status === 'cancelled'
          ? cur
          : { ...cur, attempts: [...cur.attempts, attemptRec], updatedAt: attStart }));

        try {
          const attemptCtx = {
            runId, repoId, repoReal, attemptIndex: i, hostId: cand.hostId,
            modelId: cand.modelId || null, prompt, targetSnapshots, signal: controller.signal, selectionPolicy: policy,
          };
          const res = useSandboxMock
            ? await runSandboxMockAttempt(sandboxMockFault, attemptCtx)
            : (typeof executor === 'function'
              ? await executor(attemptCtx)
              : await runDefaultDriverAttempt({
                driver, layout, repoReal, repoId, runId, attemptIndex: i, candidate: cand, prompt, targetSnapshots, signal: controller.signal,
              }));

          if (controller.signal.aborted || state.cancelled) {
            return await getReviewRunById({ rootReal: repoReal, runId, runtimeBaseDir, homeDir });
          }
          if (res && (res.ok === false || res.error || res.classifiedError || res.errorCode)) {
            throw Object.assign(new Error(res.message || res.error?.message || '审阅尝试返回错误'), res);
          }

          const assistantText = redactSensitiveText(String(res?.assistantText ?? res?.text ?? res?.output ?? '').trim());
          const detectedModelId = res?.detectedModelId || res?.modelId || res?.stb?.sessions?.[0]?.model?.id || cand.modelId || null;
          const resolvedLineage = inferLineageFromDriver(driver, cand.hostId, detectedModelId || cand.modelId);
          const resolvedFamily = resolvedLineage ? resolvedLineage.split(':')[0] : null;
          const attemptMocked = Boolean(useSandboxMock || res?.mockedForTest);
          const receiptPayload = res?.receiptPayload || extractStudioReviewReceiptBlock(assistantText);
          const fin = nowIso();
          const completed = await mutateRunInStore(layout, runId, cur => {
            if (cur.status === 'cancelled') return cur;
            return {
              ...cur,
              reviewerHostId: cand.hostId, reviewerModelId: cand.modelId || null,
              detectedModelId, resolvedLineage, resolvedFamily, assistantText, receiptPayload,
              sessionReadOnlyVerified: res?.sessionReadOnlyVerified !== false,
              sessionZeroWriteVerified: res?.sessionZeroWriteVerified !== false
                && !(Array.isArray(res?.observedWrites) && res.observedWrites.length > 0),
              mockedForTest: Boolean(cur.mockedForTest || attemptMocked),
              status: 'awaiting_confirmation',
              errorCode: null, errorMessage: null, retryAfterSec: null, retryAdvice: null,
              attempts: patchLastAttempt(cur.attempts, {
                detectedModelId, resolvedLineage, status: 'succeeded', finishedAt: fin, mockedForTest: attemptMocked,
              }),
              updatedAt: fin,
            };
          });
          if (completed && completed.status !== 'cancelled') {
            if (receiptPayload && String(receiptPayload.verdict || '').trim().toUpperCase() !== 'PASS') {
              await recordCompletedColdReviewRound({
                repoReal,
                targetSnapshots,
                reviewerHostId: cand.hostId,
                reviewerModelId: detectedModelId || cand.modelId || null,
                reviewerResolvedFamily: resolvedFamily,
                reviewerResolvedLineage: resolvedLineage,
                sessionReadOnlyVerified: completed.sessionReadOnlyVerified === true,
                sessionZeroWriteVerified: completed.sessionZeroWriteVerified === true,
                receiptPayload,
                runtimeBaseDir,
                homeDir,
              }).catch(() => {});
            }
            emitUpdate(onUpdate, completed);
          }
          return toPublicReviewRun(completed);
        } catch (err) {
          if (controller.signal.aborted || state.cancelled) {
            return await getReviewRunById({ rootReal: repoReal, runId, runtimeBaseDir, homeDir });
          }
          const { errorCode, retryAfterSec, summary } = classifyFailure(driver, err);
          const attemptMocked = Boolean(useSandboxMock || err?.mockedForTest);
          const isFallbackCode = FALLBACK_ERROR_CODES.has(errorCode);
          const nextCandidate = policy === 'auto_policy' ? candidates[i + 1] || null : null;
          const fin = nowIso();
          const failPatch = { status: 'failed', errorCode, retryAfterSec, finishedAt: fin, mockedForTest: attemptMocked };

          if (isFallbackCode && nextCandidate) {
            const fallbackReason = `主审阅模型受限（${errorCode}），已按回退链自动切换至下一备选（${nextCandidate.hostId}${nextCandidate.modelId ? ` / ${nextCandidate.modelId}` : ''}）`;
            const retrying = await mutateRunInStore(layout, runId, cur => (cur.status === 'cancelled'
              ? cur
              : {
                ...cur,
                status: 'fallback_retrying',
                fallbackReason,
                mockedForTest: Boolean(cur.mockedForTest || attemptMocked),
                attempts: patchLastAttempt(cur.attempts, failPatch),
                updatedAt: fin,
              }));
            if (retrying && retrying.status !== 'cancelled') emitUpdate(onUpdate, retrying);
            continue;
          }

          const waitHint = retryAfterSec ? `等待约 ${retryAfterSec} 秒后重试` : '稍后重试';
          const retryAdvice = isFallbackCode && policy === 'user_pinned'
            ? `当前已锁定指定审阅模型（user_pinned），系统严禁静默切换。请${waitHint}，或在界面中手动选择其他宿主或模型。`
            : (isFallbackCode
              ? `主审阅模型及全部回退备选均受限（${errorCode}），请${waitHint}或调整回退列表。`
              : '请检查宿主 CLI 登录态、网络与配置后重新发起审阅。');
          const failed = await mutateRunInStore(layout, runId, cur => (cur.status === 'cancelled'
            ? cur
            : {
              ...cur,
              status: 'failed',
              errorCode,
              errorMessage: `${summary} ${retryAdvice}`.trim(),
              retryAfterSec,
              retryAdvice,
              mockedForTest: Boolean(cur.mockedForTest || attemptMocked),
              attempts: patchLastAttempt(cur.attempts, failPatch),
              finishedAt: fin,
              updatedAt: fin,
            }));
          if (failed && failed.status !== 'cancelled') emitUpdate(onUpdate, failed);
          return toPublicReviewRun(failed);
        }
      }
      return await getReviewRunById({ rootReal: repoReal, runId, runtimeBaseDir, homeDir });
    } finally {
      if (activeRunIdByRepo.get(repoKey) === runId) activeRunIdByRepo.delete(repoKey);
      inFlightByRunId.delete(runId);
    }
  };

  state.promise = Promise.resolve().then(executeLoop);
  state.promise.catch(() => {});
  inFlightByRunId.set(runId, state);

  if (awaitCompletion) return await state.promise;
  const publicView = toPublicReviewRun(runningRun);
  Object.defineProperty(publicView, 'completion', { value: state.promise, enumerable: false });
  return publicView;
}

export async function cancelReviewRun({ rootReal, runId, runtimeBaseDir = null, homeDir = null, onUpdate = null } = {}) {
  const { layout } = await resolveRepoLayout(rootReal, homeDir, runtimeBaseDir);
  const inFlight = inFlightByRunId.get(runId) || null;
  const cancelled = await enqueueForRoot(layout.rootDigest, async () => {
    const { filePath, runs } = await readStoreRaw(layout);
    const idx = runs.findIndex(r => r && r.runId === runId);
    if (idx < 0) throw makeRunErr(404, 'REVIEW_RUN_NOT_FOUND', `未找到审阅任务：${runId}`);
    const cur = runs[idx];
    if (TERMINAL_STATUSES.has(cur.status)) {
      throw makeRunErr(409, 'REVIEW_RUN_NOT_ACTIVE', `审阅任务已处于终态（${cur.status}），无法取消。`);
    }
    if (inFlight) {
      inFlight.cancelled = true;
      try { inFlight.controller.abort(); } catch {}
    }
    const fin = nowIso();
    const nextAttempts = Array.isArray(cur.attempts)
      ? cur.attempts.map(a => (a && a.status === 'running' ? { ...a, status: 'cancelled', finishedAt: fin } : a))
      : [];
    const next = { ...cur, status: 'cancelled', attempts: nextAttempts, finishedAt: fin, updatedAt: fin };
    runs[idx] = next;
    await writeStoreRaw(layout, filePath, runs);
    if (inFlight && activeRunIdByRepo.get(inFlight.repoKey) === runId) activeRunIdByRepo.delete(inFlight.repoKey);
    return next;
  });
  emitUpdate(onUpdate || inFlight?.onUpdate, cancelled);
  return toPublicReviewRun(cancelled);
}

export async function archiveCompletedReviewRun({
  repoRecord, runId, slug = null, hitlConfirmed = true, externalAuthorAttestation = null,
  partialPassedOnly = false, expectedPassedPaths = null,
  repoTier = null, runtimeBaseDir = null, homeDir = null, onUpdate = null,
} = {}) {
  const { absRepo: repoReal, layout } = await resolveRepoLayout(
    repoRecord?.rootReal || repoRecord?.path || repoRecord?.repoReal, homeDir, runtimeBaseDir,
  );
  const { runs } = await readStoreRaw(layout);
  const run = runs.find(r => r && r.runId === runId);
  if (!run) throw makeRunErr(404, 'REVIEW_RUN_NOT_FOUND', `未找到可归档的审阅任务：${runId}`);
  if (run.status !== 'awaiting_confirmation') {
    throw makeRunErr(409, 'REVIEW_RUN_NOT_READY', `仅允许归档处于待确认（awaiting_confirmation）状态的审阅任务，当前状态为 ${run.status}。`);
  }
  const trustedReceiptPayload = run.receiptPayload || extractStudioReviewReceiptBlock(run.assistantText);
  if (!trustedReceiptPayload) {
    throw makeRunErr(400, 'MISSING_REVIEW_RECEIPT_PAYLOAD', '服务端审阅结果缺少合法的 studio-review-receipt 结构化结论块，无法归档。');
  }
  const effectiveSlug = String(slug || run.slug || run.runId).trim().toLowerCase();
  const result = await archiveIndependentReviewReceipt({
    repoReal,
    repoId: repoRecord?.id || run.repoId || null,
    slug: effectiveSlug,
    reviewerHostId: run.reviewerHostId,
    reviewerModelId: run.detectedModelId || run.reviewerModelId || null,
    reviewerResolvedFamily: run.resolvedFamily || null,
    reviewerResolvedLineage: run.resolvedLineage || null,
    sessionReadOnlyVerified: run.sessionReadOnlyVerified === true,
    sessionZeroWriteVerified: run.sessionZeroWriteVerified === true,
    targetSnapshots: run.targetSnapshots,
    receiptPayload: trustedReceiptPayload,
    hitlConfirmed,
    partialPassedOnly: partialPassedOnly === true,
    expectedPassedPaths: Array.isArray(expectedPassedPaths) ? expectedPassedPaths : null,
    repoTier: repoTier ?? repoRecord?.tier ?? run.repoTier ?? null,
    externalAuthorAttestation: externalAuthorAttestation ?? run.externalAuthorAttestation ?? null,
    runtimeBaseDir, homeDir,
  });

  let finalReceipt = result.receipt;
  if (run.mockedForTest === true) {
    finalReceipt = { ...result.receipt, mockedForTest: true };
    await defaultWriteLeaseManager.withWriteLease(
      { rootReal: repoReal, owner: 'reviews:archive-mock-tag', kind: 'deterministic' },
      async () => { await writeFileAtomic(repoReal, result.relPath, `${JSON.stringify(finalReceipt, null, 2)}\n`); },
    );
  }

  const fin = nowIso();
  const archived = await mutateRunInStore(layout, runId, cur => ({
    ...cur, slug: effectiveSlug, status: 'archived', archivedReceiptPath: result.relPath, finishedAt: fin, updatedAt: fin,
  }));
  emitUpdate(onUpdate, archived);

  return {
    ...result,
    receipt: finalReceipt,
    ...(run.mockedForTest === true ? { mockedForTest: true } : {}),
    run: toPublicReviewRun(archived),
  };
}
