// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// IDEA-0072 补充条款：仓外服务端冷读轮次账本（最多 3 轮全量冷读，第 4 轮起定点复核 verify_only）、
// 同哈希幂等去重、大改熔断回退、跨模式混批拦截与 verify_only 硬核销校验。

import '../i18n.mjs';
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  assertSafePathWithinBase,
  enqueueForRoot,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from '../runtime-store.mjs';
import { readFileModelProvenance } from '../execution-txn-manager.mjs';
import { loadExecutionDriver } from '../stage-pipeline/environment.mjs';
import {
  attributeFindingToTargets,
  classifyReviewFindingSeverity,
  normalizeReviewRelPath,
} from './review-partial-archive-rules.mjs';

export const MAX_FULL_COLD_READ_ROUNDS = 3;
const LEDGER_FILENAME = 'cold-review-rounds.json';
const LEDGER_SCHEMA_VERSION = 1;
const MAX_SNAPSHOT_BYTES = 256 * 1024;
const REWRITE_CIRCUIT_BREAKER_RATIO = 0.40;
const REWRITE_CIRCUIT_BREAKER_MIN_LINES = 30;

function makeRoundErr(statusCode, code, message, extra = {}) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return Object.assign(err, extra);
}

async function resolveLedgerLayout(repoReal, runtimeBaseDir = null, homeDir = null) {
  const absRepo = await realpath(resolve(String(repoReal || ''))).catch(() => resolve(String(repoReal || '')));
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot: absRepo, homeDir, runtimeBaseDir });
  const filePath = await assertSafePathWithinBase(layout.safeBaseBoundary, join(layout.runtimeDir, LEDGER_FILENAME));
  return { absRepo, layout, filePath };
}

async function readLedgerRaw(filePath) {
  try {
    const st = await lstat(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return { schemaVersion: LEDGER_SCHEMA_VERSION, files: {} };
    const parsed = JSON.parse(await readFile(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.files && typeof parsed.files === 'object' && !Array.isArray(parsed.files)) {
      return { schemaVersion: LEDGER_SCHEMA_VERSION, files: parsed.files };
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') return { schemaVersion: LEDGER_SCHEMA_VERSION, files: {} };
  }
  return { schemaVersion: LEDGER_SCHEMA_VERSION, files: {} };
}

async function writeLedgerRaw(layout, filePath, ledger) {
  await mkdir(layout.runtimeDir, { recursive: true });
  const doc = {
    schemaVersion: LEDGER_SCHEMA_VERSION,
    updatedAt: new Date().toISOString(),
    files: ledger.files && typeof ledger.files === 'object' ? ledger.files : {},
  };
  await writeAtomicWithFsync(filePath, `${JSON.stringify(doc, null, 2)}\n`);
}

async function readBoundedFileText(absRepo, relPath) {
  try {
    const absFile = join(absRepo, relPath);
    const st = await lstat(absFile);
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_SNAPSHOT_BYTES) return null;
    return await readFile(absFile, 'utf8');
  } catch {
    return null;
  }
}

/**
 * 确定性行级变更统计与可读定位摘要（用于 verify_only 基准锚定与大规模重写熔断）。
 */
export function computeLineRewriteMetrics(baselineText, currentText) {
  if (typeof baselineText !== 'string' || typeof currentText !== 'string') {
    return {
      available: false,
      baselineLines: 0,
      currentLines: 0,
      changedLines: 0,
      changedRatio: 1,
      circuitBreakerTripped: true,
      reason: 'baseline_snapshot_unavailable',
      diffSummary: '(基准快照缺失或超限，触发全量冷读回退)',
    };
  }
  const prevLines = baselineText.split(/\r?\n/);
  const curLines = currentText.split(/\r?\n/);
  const prevFreq = new Map();
  for (const line of prevLines) prevFreq.set(line, (prevFreq.get(line) || 0) + 1);
  const curFreq = new Map();
  for (const line of curLines) curFreq.set(line, (curFreq.get(line) || 0) + 1);

  let unchanged = 0;
  for (const [line, cnt] of prevFreq.entries()) {
    unchanged += Math.min(cnt, curFreq.get(line) || 0);
  }
  const removed = Math.max(0, prevLines.length - unchanged);
  const added = Math.max(0, curLines.length - unchanged);
  const changedLines = Math.max(removed, added);
  const denom = Math.max(prevLines.length, 1);
  const changedRatio = Number((changedLines / denom).toFixed(4));
  const circuitBreakerTripped =
    changedRatio > REWRITE_CIRCUIT_BREAKER_RATIO && changedLines > REWRITE_CIRCUIT_BREAKER_MIN_LINES;

  // 提取前 24 条变更行预览，帮零历史模型区分本次改动区与存量区
  const preview = [];
  const maxScan = Math.max(prevLines.length, curLines.length);
  for (let i = 0; i < maxScan && preview.length < 24; i += 1) {
    const a = prevLines[i];
    const b = curLines[i];
    if (a !== b) {
      if (a !== undefined && b !== undefined) {
        preview.push(`L${i + 1} 修订: ${b.slice(0, 140)}`);
      } else if (b !== undefined) {
        preview.push(`L${i + 1} 新增: ${b.slice(0, 140)}`);
      } else if (a !== undefined) {
        preview.push(`L${i + 1} 删除: ${a.slice(0, 140)}`);
      }
    }
  }
  const diffSummary = preview.length > 0
    ? `相对基准轮共变更约 ${changedLines} 行（占比 ${Math.round(changedRatio * 100)}%）：\n${preview.join('\n')}`
    : '文件内容相对基准轮无行级差异。';

  return {
    available: true,
    baselineLines: prevLines.length,
    currentLines: curLines.length,
    changedLines,
    changedRatio,
    circuitBreakerTripped,
    reason: circuitBreakerTripped ? 'massive_rewrite_circuit_breaker' : null,
    diffSummary,
  };
}

function normalizeBlockingFindingList(findings = [], relPath, targetRelPaths = []) {
  const out = [];
  let idx = 1;
  for (const f of (Array.isArray(findings) ? findings : [])) {
    const sev = classifyReviewFindingSeverity(f);
    if (!sev.isBlocking) continue;
    const attr = targetRelPaths.length <= 1
      ? { matchedPaths: [relPath], isGlobalOrUnattributed: false }
      : attributeFindingToTargets(f, targetRelPaths);
    if (attr.isGlobalOrUnattributed || attr.matchedPaths.includes(relPath)) {
      out.push({
        id: `F${idx++}`,
        severity: sev.severity,
        location: String(f?.location || relPath).trim().slice(0, 180),
        issue: String(f?.issue || '').trim().slice(0, 500),
        recommendation: String(f?.recommendation || '').trim().slice(0, 500),
      });
    }
    if (out.length >= 30) break;
  }
  return out;
}

/**
 * 服务端读取仓外账本并对照当前受审文件真实 SHA-256，派生每篇文档的冷读轮次、模式与基准 Diff。
 * 零信任输入：完全忽略客户端传参。
 */
export async function inspectColdReviewRoundStates({
  repoReal,
  targetSnapshots = [],
  runtimeBaseDir = null,
  homeDir = null,
} = {}) {
  const { absRepo, filePath } = await resolveLedgerLayout(repoReal, runtimeBaseDir, homeDir);
  const ledger = await readLedgerRaw(filePath);
  const statesByPath = {};
  const orderedStates = [];
  const modes = new Set();

  for (const snap of (Array.isArray(targetSnapshots) ? targetSnapshots : [])) {
    const relPath = normalizeReviewRelPath(snap?.relPath || snap?.path);
    if (!relPath) continue;
    const entry = ledger.files[relPath] && typeof ledger.files[relPath] === 'object'
      ? ledger.files[relPath]
      : null;
    const rounds = Array.isArray(entry?.rounds) ? entry.rounds : [];
    const existingSameSha = snap?.sha256 ? rounds.find(r => r && r.sha256 === snap.sha256) : null;
    const completedCount = rounds.length;
    let nextRound = existingSameSha ? Number(existingSameSha.round) : (completedCount + 1);
    let reviewMode = 'full_cold_read';
    let circuitBreakerTripped = false;
    let circuitBreakerReason = null;
    let baselineRound = null;
    let baselineSha256 = null;
    let priorBlockingFindings = [];
    let diffSummary = '';
    const priorRoundsAudit = rounds.slice(0, MAX_FULL_COLD_READ_ROUNDS).map(r => ({
      round: Number(r.round),
      sha256: r.sha256,
      reviewerLineage: r.reviewerLineage || null,
      verdict: r.verdict || 'REVISE',
      completedAt: r.completedAt || null,
    }));

    if (!existingSameSha && completedCount >= MAX_FULL_COLD_READ_ROUNDS) {
      const baseline = rounds[rounds.length - 1];
      const baselineFindings = Array.isArray(baseline?.blockingFindings) ? baseline.blockingFindings : [];
      const curText = await readBoundedFileText(absRepo, relPath);
      const metrics = computeLineRewriteMetrics(entry?.baselineSnapshotText ?? null, curText);
      if (metrics.circuitBreakerTripped) {
        circuitBreakerTripped = true;
        circuitBreakerReason = metrics.reason;
        nextRound = 1;
        reviewMode = 'full_cold_read';
        diffSummary = metrics.diffSummary;
      } else {
        reviewMode = 'verify_only';
        baselineRound = Number(baseline?.round) || completedCount;
        baselineSha256 = baseline?.sha256 || null;
        priorBlockingFindings = baselineFindings;
        diffSummary = metrics.diffSummary;
      }
    }

    modes.add(reviewMode);
    const info = {
      relPath,
      sha256: snap?.sha256 || null,
      completedRoundsCount: completedCount,
      nextRound,
      maxFullColdReadRounds: MAX_FULL_COLD_READ_ROUNDS,
      sameShaRetry: Boolean(existingSameSha),
      reviewMode,
      circuitBreakerTripped,
      circuitBreakerReason,
      baselineRound,
      baselineSha256,
      priorRoundsAudit,
      priorBlockingFindings,
      priorBlockingCount: priorBlockingFindings.length,
      diffSummary,
    };
    statesByPath[relPath] = info;
    orderedStates.push(info);
  }

  const mixedModes = modes.size > 1;
  const batchReviewMode = mixedModes ? 'mixed' : (orderedStates[0]?.reviewMode || 'full_cold_read');
  const batchColdReadRound = orderedStates.reduce((acc, s) => Math.max(acc, Number(s.nextRound) || 1), 1);

  return {
    mixedModes,
    batchReviewMode,
    batchColdReadRound,
    statesByPath,
    orderedStates,
  };
}

/**
 * 校验并记录一次真实完成的异构只读冷读轮次（仅服务端调用，拒绝非只读与同家族自审，同 SHA-256 幂等去重）。
 */
export async function recordCompletedColdReviewRound({
  repoReal,
  targetSnapshots = [],
  reviewerHostId = 'unknown',
  reviewerModelId = null,
  reviewerResolvedFamily = null,
  reviewerResolvedLineage = null,
  sessionReadOnlyVerified = false,
  sessionZeroWriteVerified = false,
  receiptPayload = null,
  runtimeBaseDir = null,
  homeDir = null,
} = {}) {
  if (!sessionReadOnlyVerified || !sessionZeroWriteVerified) {
    return { recorded: false, reason: 'not_readonly_or_zero_write' };
  }
  if (!Array.isArray(targetSnapshots) || targetSnapshots.length === 0 || !receiptPayload || typeof receiptPayload !== 'object') {
    return { recorded: false, reason: 'missing_snapshots_or_payload' };
  }
  const verdict = String(receiptPayload.verdict || '').trim().toUpperCase();
  if (!['PASS', 'CONDITIONAL_PASS', 'REVISE', 'FAIL'].includes(verdict)) {
    return { recorded: false, reason: 'invalid_verdict' };
  }

  const { absRepo, layout, filePath } = await resolveLedgerLayout(repoReal, runtimeBaseDir, homeDir);
  const driver = await loadExecutionDriver();
  const inferLineageFn = typeof driver?.inferModelLineage === 'function'
    ? driver.inferModelLineage
    : (typeof driver?.inferModelFamily === 'function' ? driver.inferModelFamily : (() => null));
  const isHeteroFn = typeof driver?.isHeterogeneousModelLineage === 'function'
    ? driver.isHeterogeneousModelLineage
    : (typeof driver?.isHeterogeneousModelFamily === 'function'
      ? driver.isHeterogeneousModelFamily
      : ((rev, authors) => Boolean(rev && (!Array.isArray(authors) || !authors.includes(rev)))));
  const normLin = v => {
    const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
    return s && s !== 'unknown' ? s : null;
  };
  const revLineage = normLin(reviewerResolvedLineage)
    || normLin(reviewerResolvedFamily)
    || normLin(inferLineageFn(reviewerHostId, reviewerModelId));
  if (!revLineage) {
    return { recorded: false, reason: 'unknown_reviewer_lineage' };
  }

  const targetRelPaths = targetSnapshots.map(s => normalizeReviewRelPath(s?.relPath || s?.path)).filter(Boolean);
  const prov = await readFileModelProvenance({
    rootReal: absRepo,
    relPaths: targetRelPaths,
    runtimeBaseDir,
    homeDir,
  }).catch(() => null);
  const authorLineages = Array.isArray(prov?.authorLineages) ? prov.authorLineages.map(normLin).filter(Boolean) : [];
  const authorFamilies = Array.isArray(prov?.authorFamilies) ? prov.authorFamilies.map(normLin).filter(Boolean) : [];
  const observedAuthors = authorLineages.length > 0 ? authorLineages : authorFamilies;
  if (observedAuthors.length > 0 && !isHeteroFn(revLineage, observedAuthors)) {
    return { recorded: false, reason: 'same_family_self_review' };
  }

  const now = new Date().toISOString();
  const rawFindings = Array.isArray(receiptPayload.findings) ? receiptPayload.findings : [];
  const updated = [];

  await enqueueForRoot(layout.rootDigest, async () => {
    const ledger = await readLedgerRaw(filePath);
    for (const snap of targetSnapshots) {
      const relPath = normalizeReviewRelPath(snap?.relPath || snap?.path);
      if (!relPath || !snap?.sha256) continue;
      const entry = ledger.files[relPath] && typeof ledger.files[relPath] === 'object'
        ? ledger.files[relPath]
        : { rounds: [], baselineSnapshotText: null };
      const rounds = Array.isArray(entry.rounds) ? [...entry.rounds] : [];
      const blockingFindings = normalizeBlockingFindingList(rawFindings, relPath, targetRelPaths);
      const snapText = await readBoundedFileText(absRepo, relPath);
      const sameIdx = rounds.findIndex(r => r && r.sha256 === snap.sha256);

      if (sameIdx >= 0) {
        // 同 sha256 严格幂等去重：不累加轮次，仅刷新该哈希下的最新阻断项与时间戳
        rounds[sameIdx] = {
          ...rounds[sameIdx],
          reviewerLineage: revLineage,
          verdict,
          blockingFindings,
          completedAt: now,
        };
      } else {
        // 若超过第 3 轮且发生大规模重写熔断，重置为新一轮 Round 1
        let effectiveRounds = rounds;
        if (rounds.length >= MAX_FULL_COLD_READ_ROUNDS && entry.baselineSnapshotText) {
          const metrics = computeLineRewriteMetrics(entry.baselineSnapshotText, snapText);
          if (metrics.circuitBreakerTripped) {
            effectiveRounds = [];
          }
        }
        const roundNo = effectiveRounds.length + 1;
        effectiveRounds.push({
          round: roundNo,
          sha256: snap.sha256,
          bytes: Number(snap.bytes) || 0,
          reviewerLineage: revLineage,
          verdict,
          blockingFindings,
          completedAt: now,
        });
        entry.rounds = effectiveRounds;
      }
      if (sameIdx >= 0) entry.rounds = rounds;
      if (snapText !== null) entry.baselineSnapshotText = snapText;
      entry.updatedAt = now;
      ledger.files[relPath] = entry;
      updated.push({ relPath, roundCount: entry.rounds.length });
    }
    await writeLedgerRaw(layout, filePath, ledger);
  });

  return { recorded: true, reviewerLineage: revLineage, updated };
}

/**
 * 正式独立 PASS 归档收口后重置对应文件的收敛轮次周期（后续新变更从 Round 1 重新起算）。
 */
export async function resetColdReviewRoundsForPaths({
  repoReal,
  relPaths = [],
  runtimeBaseDir = null,
  homeDir = null,
} = {}) {
  const cleanPaths = (Array.isArray(relPaths) ? relPaths : []).map(normalizeReviewRelPath).filter(Boolean);
  if (cleanPaths.length === 0) return { reset: 0 };
  const { layout, filePath } = await resolveLedgerLayout(repoReal, runtimeBaseDir, homeDir);
  let count = 0;
  await enqueueForRoot(layout.rootDigest, async () => {
    const ledger = await readLedgerRaw(filePath);
    for (const p of cleanPaths) {
      if (Object.prototype.hasOwnProperty.call(ledger.files, p)) {
        delete ledger.files[p];
        count += 1;
      }
    }
    if (count > 0) await writeLedgerRaw(layout, filePath, ledger);
  });
  return { reset: count };
}

/**
 * 构建第 4+ 轮定点复核（verify_only）专属提示词：注入前序未决阻断清单与相对基准快照的确定性 diff 摘要。
 */
export function buildVerifyOnlyReviewPrompt({
  targetSnapshots = [],
  roundStates = null,
  reviewFocus = '',
} = {}) {
  const byPath = roundStates?.statesByPath || {};
  const sections = [];
  for (const snap of targetSnapshots) {
    const st = byPath[snap.relPath] || null;
    const blockers = Array.isArray(st?.priorBlockingFindings) ? st.priorBlockingFindings : [];
    const blockerText = blockers.length > 0
      ? blockers.map(b => `  - [${b.id}][${b.severity}] (${b.location}) ${b.issue} -> 建议：${b.recommendation}`).join('\n')
      : '  - (前序未记录具体结构化条目，请对照基准 diff 核验关键阻断项闭环与无新 P0 回归)';
    sections.push([
      `### 文件：${snap.relPath} (sha256:${snap.sha256.slice(0, 16)} | 第 ${st?.nextRound || 4} 轮 定点复核 verify_only，基准轮：第 ${st?.baselineRound || 3} 轮)`,
      '前序遗留阻断项清单（逐条必核）：',
      blockerText,
      '相对基准轮的确定性变更摘要：',
      st?.diffSummary || '(无差异摘要)',
    ].join('\n'));
  }

  return [
    '你正在执行一次【第 4 轮定点复核（verify_only）】独立只读审阅，严禁修改任何仓库文件或执行写命令。',
    '核心纪律（防无限返工与守住底线）：',
    '1. 仅逐条核验下方列出的前序遗留阻断项（F1..Fn）是否已真实修复；',
    '2. 检查本次修订改动本身是否引入新的 P0 致命缺陷或硬门禁破坏（安全/权限越界、防伪锁削弱、跨文档哈希/Schema/注册表破坏、无法执行的硬矛盾）；',
    '3. 严禁对历经 3 轮冷读且本次未改动的存量内容发散新提 P1/P2 风格、措辞或边缘挑刺；',
    '4. 若全部前序遗留阻断项均已修复（status="resolved"）且无新 P0 回归，verdict 必须输出 PASS！',
    sections.join('\n\n'),
    ...(reviewFocus ? [`本次重点关注：${String(reviewFocus).trim().slice(0, 600)}`] : []),
    '请先输出简洁的中文逐条核销结论，并在回复最后严格附带一个 ```studio-review-receipt JSON 块：',
    '```studio-review-receipt',
    '{"verdict":"PASS|CONDITIONAL_PASS|REVISE|FAIL","summary":"一句话定点复核结论","newP0RegressionChecked":true,"priorFindingsResolution":[{"id":"F1","status":"resolved|unresolved","evidence":"精确核销依据"}],"fileVerdicts":[{"path":"受审相对路径","verdict":"PASS|CONDITIONAL_PASS|REVISE|FAIL","blockingCount":0}],"findings":[{"severity":"P0|P1|P2","affectedPaths":["受审相对路径"],"location":"相对路径与章节","issue":"仅记录未修复遗留项或新引入P0回归","recommendation":"精确修改建议"}]}',
    '```',
  ].join('\n\n');
}

/**
 * 服务端 verify_only 归档硬核销校验：未全覆盖或仍有 unresolved 或存在 P0 一律 409 VERIFY_ONLY_BLOCKERS_REMAIN。
 */
export function validateVerifyOnlyClosure({ receiptPayload, targetStates = [] }) {
  const verdict = String(receiptPayload?.verdict || '').trim().toUpperCase();
  const expectedIds = [];
  for (const st of targetStates) {
    for (const b of (Array.isArray(st?.priorBlockingFindings) ? st.priorBlockingFindings : [])) {
      expectedIds.push({ relPath: st.relPath, id: b.id, issue: b.issue });
    }
  }
  const rawResolutions = Array.isArray(receiptPayload?.priorFindingsResolution)
    ? receiptPayload.priorFindingsResolution
    : [];
  const resById = new Map();
  for (const r of rawResolutions) {
    if (!r || typeof r !== 'object') continue;
    const id = String(r.id || '').trim();
    const status = String(r.status || '').trim().toLowerCase();
    const evidence = String(r.evidence || '').trim().slice(0, 400);
    if (id && (status === 'resolved' || status === 'unresolved')) {
      resById.set(id, { id, status, evidence });
    }
  }

  const rawFindings = Array.isArray(receiptPayload?.findings) ? receiptPayload.findings : [];
  const hasP0 = rawFindings.some(f => classifyReviewFindingSeverity(f).isP0);

  if (verdict === 'PASS' || verdict === 'CONDITIONAL_PASS') {
    if (hasP0) {
      throw makeRoundErr(
        409,
        'VERIFY_ONLY_BLOCKERS_REMAIN',
        '定点复核（verify_only）检出 P0 致命缺陷或回归，严禁归档为通过态。',
      );
    }
    if (receiptPayload?.newP0RegressionChecked !== true) {
      throw makeRoundErr(
        409,
        'VERIFY_ONLY_BLOCKERS_REMAIN',
        '定点复核（verify_only）收据缺少 newP0RegressionChecked: true 声明，已拒止归档。',
      );
    }
    const unresolved = [];
    for (const exp of expectedIds) {
      const hit = resById.get(exp.id);
      if (!hit || hit.status !== 'resolved') {
        unresolved.push(exp.id);
      }
    }
    if (unresolved.length > 0) {
      throw makeRoundErr(
        409,
        'VERIFY_ONLY_BLOCKERS_REMAIN',
        `定点复核（verify_only）仍有未核销的前序阻断项（${unresolved.join(', ')}），已拒止归档为通过态。`,
      );
    }
  }

  return {
    newP0RegressionChecked: receiptPayload?.newP0RegressionChecked === true,
    priorFindingsResolution: [...resById.values()],
  };
}
