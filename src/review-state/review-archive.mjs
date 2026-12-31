// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// 零历史冷读异构独立审阅契约：审阅前后双端 SHA-256 锁、真实模型家族异构核验与 artifacts/reviews/*.review.json 原子归档。

import '../i18n.mjs';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { loadExecutionDriver } from '../stage-pipeline/environment.mjs';
import { writeFileAtomic } from 'skill-family-harness-node';
import { syncFoundationRelockForExplicitFiles } from '../foundation-relock.mjs';
import {
  defaultWriteLeaseManager,
  readFileModelProvenance,
  resetFileModelProvenanceBaseline,
} from '../execution-txn-manager.mjs';
import { runDeterministicCausalWrite } from '../runtime-store/causal-bookkeeping.mjs';
import {
  evaluatePartialArchiveEligibility,
  normalizeReviewRelPath,
} from './review-partial-archive-rules.mjs';
import {
  assertNoForeignReceiptOverwrite,
  extractReceiptDeclaredPaths,
  normalizeArchivePathList,
  normalizeSnapshotPathList,
  pathSetsStrictEqual,
  validateBoundReceiptMetadata,
} from './archive-guards.mjs';
import { buildColdReadReviewPrompt } from './cold-read-prompt.mjs';
import {
  inspectColdReviewRoundStates,
  recordCompletedColdReviewRound,
  resetColdReviewRoundsForPaths,
  validateVerifyOnlyClosure,
} from './cold-review-rounds.mjs';

import {
  assertNoArtifactInboxTargets,
  isArtifactInboxTargetPath,
} from './artifact-inbox-guard.mjs';

export { assertNoArtifactInboxTargets, isArtifactInboxTargetPath };
export { buildColdReadReviewPrompt } from './cold-read-prompt.mjs';

const SLUG_RE = /^[a-z0-9][a-z0-9._-]{1,80}$/;
const VALID_VERDICTS = new Set(['PASS', 'CONDITIONAL_PASS', 'REVISE', 'FAIL']);

function sanitizeSlugPart(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/[^a-z0-9]+$/, '');
}

/**
 * 未显式传 slug 时按目标制品路径确定性派生唯一收据文件名：
 * 单篇用目标文件名（如 REQ-STUDIO-039 -> req-studio-039.review.json），
 * 多篇用 batch-cold-review-<n>-files-<hash>.review.json，杜绝互相覆写 independent-review.review.json。
 */
export function deriveArchiveReceiptSlug(targets = []) {
  const list = (Array.isArray(targets) ? targets : [])
    .map(t => String((typeof t === 'string' ? t : (t?.relPath ?? t?.path ?? '')) || '').replace(/\\/g, '/').replace(/^\.\//, ''))
    .filter(Boolean);
  if (list.length === 1) {
    const base = sanitizeSlugPart(list[0].split('/').pop() || '');
    if (base.length >= 2) return base.slice(0, 80);
    const hash = createHash('sha256').update(list[0], 'utf8').digest('hex').slice(0, 12);
    return `review-${base || 'file'}-${hash}`.replace(/-+/g, '-').slice(0, 80);
  }
  const sorted = [...new Set(list)].sort();
  const hash = createHash('sha256').update(sorted.join('\n'), 'utf8').digest('hex').slice(0, 12);
  return `batch-cold-review-${Math.max(1, sorted.length)}-files-${hash}`;
}

function makeArchiveErr(statusCode, code, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

function normalizeTargetRelPath(raw) {
  const clean = String(raw || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.includes('\0') || clean.startsWith('/') || clean.split('/').includes('..')) {
    return null;
  }
  return clean;
}

async function computeContainedFileSha256(repoReal, relPath) {
  await assertNoArtifactInboxTargets(repoReal, [relPath]);
  const norm = normalizeTargetRelPath(relPath);
  if (!norm) throw makeArchiveErr(400, 'INVALID_TARGET_PATH', `无效的审阅目标路径：${relPath}`);
  const absRepo = await realpath(resolve(repoReal)).catch(() => resolve(repoReal));
  const segs = norm.split('/').filter(Boolean);
  let cur = absRepo;
  for (const seg of segs) {
    cur = join(cur, seg);
    const st = await lstat(cur).catch(() => null);
    if (!st) throw makeArchiveErr(404, 'REVIEW_TARGET_NOT_FOUND', `审阅目标文件不存在：${norm}`);
    if (st.isSymbolicLink()) throw makeArchiveErr(403, 'SYMLINK_FORBIDDEN', `审阅目标路径禁止符号链接：${norm}`);
  }
  const finalReal = await realpath(cur);
  const rel = relative(absRepo, finalReal);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw makeArchiveErr(403, 'PATH_OUTSIDE_REPO', `审阅目标超出仓库边界：${norm}`);
  }
  const bytes = await readFile(finalReal);
  return {
    relPath: norm,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length,
  };
}

export async function snapshotReviewTargetHashes(repoReal, targetPaths = [], { maxTargets = 20 } = {}) {
  await assertNoArtifactInboxTargets(repoReal, targetPaths);
  const cap = Number.isInteger(maxTargets) && maxTargets > 0 ? Math.min(maxTargets, 250) : 20;
  const list = (Array.isArray(targetPaths) ? targetPaths : [])
    .map(normalizeTargetRelPath)
    .filter(Boolean);
  const unique = [...new Set(list)].slice(0, cap);
  if (unique.length === 0) {
    throw makeArchiveErr(400, 'EMPTY_REVIEW_TARGETS', '请至少指定 1 个仓内受审目标文件路径。');
  }
  const snapshots = [];
  for (const p of unique) {
    snapshots.push(await computeContainedFileSha256(repoReal, p));
  }
  return snapshots;
}

function normalizeSnapshotEntries(list) {
  return (Array.isArray(list) ? list : []).map(s => {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
    const relRaw = typeof s.relPath === 'string' ? s.relPath : (typeof s.path === 'string' ? s.path : '');
    const relPath = relRaw.trim().replace(/\\/g, '/').replace(/^\.\//, '');
    const sha256 = typeof s.sha256 === 'string' ? s.sha256.trim().toLowerCase() : '';
    if (!relPath || !/^[0-9a-f]{64}$/.test(sha256)) return null;
    const bytesNum = Number(s.bytes);
    return { relPath, sha256, bytes: Number.isInteger(bytesNum) && bytesNum >= 0 ? bytesNum : null };
  }).filter(Boolean);
}

export function targetSnapshotsStrictEqual(left, right) {
  const a = normalizeSnapshotEntries(left);
  const b = normalizeSnapshotEntries(right);
  if (a.length !== b.length || a.length === 0) return false;
  const sortKey = s => `${s.relPath}\u0000${s.sha256}\u0000${s.bytes === null ? '' : String(s.bytes)}`;
  const aSorted = a.map(sortKey).sort();
  const bSorted = b.map(sortKey).sort();
  return aSorted.every((key, idx) => key === bSorted[idx]);
}

export function validateBoundColdReviewSession({
  session,
  reviewerHostId = null,
  reviewerModelId = null,
} = {}) {
  if (!session || typeof session !== 'object' || Array.isArray(session)) {
    throw makeArchiveErr(404, 'SESSION_NOT_FOUND', '未找到指定的审阅会话。');
  }
  if (String(session.role || '').trim().toLowerCase() !== 'review') {
    throw makeArchiveErr(409, 'REVIEW_SESSION_NOT_REVIEW_ROLE', '归档绑定的会话不是只读审阅（review）角色，已拒止归档。');
  }
  const turns = Array.isArray(session.turns) ? session.turns : [];
  if (turns.length === 0) {
    throw makeArchiveErr(409, 'REVIEW_SESSION_NOT_READONLY', '审阅会话没有任何只读轮次记录，已拒止归档。');
  }
  for (const turn of turns) {
    if (!turn || typeof turn !== 'object') {
      throw makeArchiveErr(409, 'REVIEW_SESSION_NOT_READONLY', '审阅会话包含无效轮次记录，已拒止归档。');
    }
    const profile = typeof turn.toolProfile === 'string' ? turn.toolProfile.trim().toLowerCase() : '';
    if (profile !== 'readonly') {
      throw makeArchiveErr(409, 'REVIEW_SESSION_NOT_READONLY', '审阅会话存在非只读轮次，已拒止归档。');
    }
    if (turn.txnId) {
      throw makeArchiveErr(409, 'REVIEW_SESSION_WRITE_TXN_FORBIDDEN', '审阅会话存在写事务 txnId，已拒止归档。');
    }
    if (Array.isArray(turn.changes) && turn.changes.length > 0) {
      throw makeArchiveErr(409, 'REVIEW_SESSION_NOT_READONLY', '审阅会话存在写盘变更记录，已拒止归档。');
    }
  }
  const frozenTargets = normalizeSnapshotEntries(session.coldReviewMeta?.targetSnapshots);
  if (frozenTargets.length === 0) {
    throw makeArchiveErr(400, 'MISSING_TARGET_SNAPSHOTS', '审阅会话缺少服务端冻结的目标快照（coldReviewMeta.targetSnapshots），已 fail-closed 拒止归档。');
  }
  const lastTurn = turns[turns.length - 1];
  const reversedTurns = [...turns].reverse();
  const sessionHost = session.hostId || lastTurn?.hostId || reversedTurns.find(t => t?.hostId)?.hostId || null;
  const requestedHost = typeof reviewerHostId === 'string' && reviewerHostId.trim() && reviewerHostId.trim().toLowerCase() !== 'unknown'
    ? reviewerHostId.trim()
    : null;
  if (requestedHost && sessionHost && requestedHost !== sessionHost) {
    throw makeArchiveErr(409, 'REVIEW_MODEL_IDENTITY_MISMATCH', '归档请求声明的审阅模型宿主与会话真实模型身份不一致，已拒止归档。');
  }
  const sessionModel = session.modelId || lastTurn?.modelId || reversedTurns.find(t => t?.modelId)?.modelId || null;
  const requestedModel = typeof reviewerModelId === 'string' && reviewerModelId.trim() ? reviewerModelId.trim() : null;
  if (requestedModel && sessionModel && requestedModel !== sessionModel) {
    throw makeArchiveErr(409, 'REVIEW_MODEL_IDENTITY_MISMATCH', '归档请求声明的审阅模型与会话真实模型身份不一致，已拒止归档。');
  }
  return {
    hostId: sessionHost || requestedHost || reviewerHostId || 'unknown',
    modelId: sessionModel || requestedModel || null,
    targetSnapshots: frozenTargets,
    reviewMode: session.coldReviewMeta?.reviewMode === 'verify_only' ? 'verify_only' : 'full_cold_read',
  };
}

export function extractStudioReviewReceiptBlock(assistantText) {
  const src = String(assistantText || '');
  const matches = [...src.matchAll(/```studio-review-receipt\s*\n([\s\S]*?)```/gi)];
  if (matches.length === 0) return null;
  const rawJson = matches[matches.length - 1][1].trim();
  try {
    const parsed = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function archiveIndependentReviewReceipt({
  repoReal,
  repoId = null,
  slug,
  reviewerHostId,
  reviewerModelId = null,
  reviewerResolvedFamily = null,
  reviewerResolvedLineage = null,
  sessionReadOnlyVerified = false,
  sessionZeroWriteVerified = false,
  targetSnapshots = [],
  receiptPayload = null,
  hitlConfirmed = false,
  partialPassedOnly = false,
  partialOnly = undefined,
  expectedPaths = undefined,
  expectedPassedPaths = null,
  repoTier = null,
  externalAuthorAttestation = null,
  runtimeBaseDir = null,
  homeDir = null,
  sessionId = null,
  turnId = null,
  receiptDigest = null,
  boundSession = null,
} = {}) {
  if (hitlConfirmed !== true) {
    throw makeArchiveErr(400, 'HITL_CONFIRMATION_REQUIRED', '归档独立审阅收据必须经人工显式确认（hitlConfirmed: true）。');
  }
  await assertNoArtifactInboxTargets(repoReal, targetSnapshots);
  if (boundSession) await assertNoArtifactInboxTargets(repoReal, boundSession?.coldReviewMeta?.targetSnapshots || []);
  const rawSlug = String(slug ?? '').trim().toLowerCase();
  const explicitSlug = rawSlug || null;
  if (explicitSlug && !SLUG_RE.test(explicitSlug)) {
    throw makeArchiveErr(400, 'INVALID_REVIEW_SLUG', '审阅收据标识（slug）必须为小写英文、数字或连字符。');
  }
  if (boundSession) {
    const clientSnapshots = Array.isArray(targetSnapshots) ? targetSnapshots : [];
    const boundReview = validateBoundColdReviewSession({
      session: boundSession,
      reviewerHostId,
      reviewerModelId,
    });
    await assertNoArtifactInboxTargets(repoReal, boundReview.targetSnapshots);
    if (clientSnapshots.length > 0 && !targetSnapshotsStrictEqual(clientSnapshots, boundReview.targetSnapshots)) {
      throw makeArchiveErr(409, 'TARGET_SNAPSHOTS_MISMATCH', '客户端提交的 targetSnapshots 与服务端冻结快照不一致，已拒止归档。');
    }
    targetSnapshots = boundReview.targetSnapshots;
    reviewerHostId = boundReview.hostId;
    reviewerModelId = boundReview.modelId;
    sessionReadOnlyVerified = true;
    sessionZeroWriteVerified = true;
  }
  if (!sessionReadOnlyVerified || !sessionZeroWriteVerified) {
    throw makeArchiveErr(409, 'REVIEW_SESSION_NOT_READONLY', '仅允许从已核验零写盘的只读思考审阅会话归档正式收据。');
  }
  if (!Array.isArray(targetSnapshots) || targetSnapshots.length === 0) {
    throw makeArchiveErr(400, 'MISSING_TARGET_SNAPSHOTS', '缺少审阅起始目标快照（targetSnapshots），无法校验防漂移双端哈希锁。');
  }
  if (!receiptPayload || typeof receiptPayload !== 'object') {
    throw makeArchiveErr(400, 'MISSING_REVIEW_RECEIPT_PAYLOAD', '缺少结构化审阅结论载荷。');
  }
  const verdict = String(receiptPayload.verdict || '').trim().toUpperCase();
  if (!VALID_VERDICTS.has(verdict)) {
    throw makeArchiveErr(400, 'INVALID_REVIEW_VERDICT', `无效的审阅裁决 verdict："${verdict}"。`);
  }

  // 归档两层路径集合校验：会话收据层（整份收据目标集 ≡ 会话冻结快照集）与归档动作层（expectedPaths 严格全等）
  const partial = typeof partialOnly === 'boolean' ? partialOnly : (partialPassedOnly === true);
  const rawExpectedPaths = expectedPaths !== undefined ? expectedPaths : expectedPassedPaths;
  const expectedProvided = expectedPaths !== undefined || expectedPassedPaths !== null;
  const frozenPathSet = normalizeSnapshotPathList(targetSnapshots);
  const rawSnapshotPathList = targetSnapshots.map(s => normalizeTargetRelPath(s?.relPath ?? s?.path ?? '') || '');
  if (!frozenPathSet.ok || frozenPathSet.empty || new Set(rawSnapshotPathList).size !== rawSnapshotPathList.length) {
    throw makeArchiveErr(409, 'TARGET_SNAPSHOTS_MISMATCH', '审阅目标快照路径集合缺失、为空、重复冲突或无法规范化，已拒止归档。');
  }
  const receiptDeclared = extractReceiptDeclaredPaths(receiptPayload);
  validateBoundReceiptMetadata({ boundSession, sessionId, turnId, receiptDigest, receiptPayload });
  if (boundSession) {
    if (!receiptDeclared.present || !receiptDeclared.ok || receiptDeclared.empty || !pathSetsStrictEqual(receiptDeclared.paths, frozenPathSet.paths)) {
      throw makeArchiveErr(409, 'TARGET_SNAPSHOTS_MISMATCH', '会话审阅收据覆盖的受审目标路径集合与会话冻结快照不一致，已拒止归档。');
    }
  }
  if (receiptDeclared.present && (!receiptDeclared.ok || receiptDeclared.empty || !pathSetsStrictEqual(receiptDeclared.paths, frozenPathSet.paths))) {
    throw makeArchiveErr(409, 'TARGET_SNAPSHOTS_MISMATCH', '审阅收据受审目标路径集合与会话冻结目标快照不一致，已拒止归档。');
  }
  const strictActionLayer = Boolean(boundSession || partial || expectedProvided || partialPassedOnly === true);
  if (!partial && strictActionLayer) {
    const expNorm = normalizeArchivePathList(rawExpectedPaths);
    if (!expNorm.ok || expNorm.empty || !pathSetsStrictEqual(expNorm.paths, frozenPathSet.paths)) {
      throw makeArchiveErr(409, 'TARGET_SNAPSHOTS_MISMATCH', '全量归档要求的 expectedPaths 缺失、为空或与冻结目标快照路径集合不一致，已拒止归档。');
    }
  }

  const absRepo = await realpath(resolve(repoReal)).catch(() => resolve(repoReal));
  const metadataTargets = targetSnapshots.map(snap => ({
    ...snap,
    relPath: normalizeTargetRelPath(snap?.relPath ?? snap?.path ?? ''),
  }));
  if (metadataTargets.some(t => !t.relPath)) {
    throw makeArchiveErr(409, 'TARGET_SNAPSHOTS_MISMATCH', '审阅目标快照存在非法或缺失的相对路径，已拒止归档。');
  }

  // 服务端零信任派生本批每份目标的冷读轮次与模式（禁止混批 full_cold_read 与 verify_only）
  const roundStates = await inspectColdReviewRoundStates({
    repoReal: absRepo,
    targetSnapshots: metadataTargets,
    runtimeBaseDir,
    homeDir,
  });
  if (roundStates.mixedModes) {
    throw makeArchiveErr(
      409,
      'MIXED_REVIEW_MODES_REQUIRE_SPLIT',
      '当前批次混杂了全量冷读（第 1 至 3 轮）与定点复核（第 4 轮起）文档，必须拆分为同模式批次分别审阅与归档。',
    );
  }
  const effectiveReviewMode = roundStates.batchReviewMode === 'verify_only' ? 'verify_only' : 'full_cold_read';

  // 在未截断原始 findings 上执行 IDEA-0072 全量一致性与部分归档安全校验
  const eligibility = evaluatePartialArchiveEligibility({
    receiptPayload,
    targetSnapshots: metadataTargets,
  });
  let targetSnapshotsForArchive = metadataTargets;
  let effectiveVerdict = verdict;
  let partialArchiveMeta = null;
  if (partial) {
    if (!eligibility.canPartialArchive) {
      throw makeArchiveErr(
        409,
        eligibility.partialErrorCode || 'PARTIAL_ARCHIVE_NOT_ELIGIBLE',
        eligibility.partialErrorMessage || '当前审阅结果不满足干净子集部分归档条件。',
      );
    }
    const expNorm = normalizeArchivePathList(rawExpectedPaths);
    const computedSorted = [...new Set(eligibility.passedPaths.map(normalizeReviewRelPath).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const passedAllInSnapshots = computedSorted.every(p => frozenPathSet.paths.includes(p));
    if (!expNorm.ok || expNorm.empty || !passedAllInSnapshots || !pathSetsStrictEqual(expNorm.paths, computedSorted)) {
      throw makeArchiveErr(409, 'TARGET_SNAPSHOTS_MISMATCH', '部分归档的 expectedPaths 必须非空且严格等于本次待归档的收据 PASS 子集，且每项都属于冻结目标快照，已拒止归档。');
    }
    const passedSet = new Set(computedSorted);
    targetSnapshotsForArchive = metadataTargets.filter(t => passedSet.has(t.relPath));
    effectiveVerdict = 'PASS';
    partialArchiveMeta = {
      batchTargetCount: metadataTargets.length,
      archivedTargetCount: targetSnapshotsForArchive.length,
      deferredTargetCount: metadataTargets.length - targetSnapshotsForArchive.length,
      originalBatchVerdict: verdict,
    };
  } else if (verdict === 'PASS' && eligibility.fullPassContradictionCode) {
    throw makeArchiveErr(
      409,
      eligibility.fullPassContradictionCode,
      eligibility.fullPassContradictionMessage || '审阅收据顶层 PASS 与逐文件裁决或阻断级 findings 自相矛盾，已拒止归档。',
    );
  }

  // 实时内容哈希校验仅作用于本次待归档的通过子集（全量归档时为全部受审路径）
  const verifiedTargets = [];
  for (const snap of targetSnapshotsForArchive) {
    const cur = await computeContainedFileSha256(absRepo, snap.relPath);
    if (cur.sha256 !== snap.sha256) {
      throw makeArchiveErr(
        409,
        'ARTIFACT_DRIFTED_SINCE_REVIEW',
        `目标文件 "${cur.relPath}" 自审阅启动后已发生改动（哈希漂移），已拒止归档过期审阅结论，请重新发起冷读审阅。`,
      );
    }
    verifiedTargets.push(cur);
  }
  let targetsForArchive = verifiedTargets;
  if (partial) {
    partialArchiveMeta = {
      ...partialArchiveMeta,
      batchTargetCount: metadataTargets.length,
      archivedTargetCount: targetsForArchive.length,
      deferredTargetCount: metadataTargets.length - targetsForArchive.length,
    };
  }

  let verifyOnlyContext = null;
  if (effectiveReviewMode === 'verify_only') {
    const archiveTargetStates = targetsForArchive
      .map(t => roundStates.statesByPath[t.relPath])
      .filter(Boolean);
    const closure = validateVerifyOnlyClosure({
      receiptPayload: partial ? { ...receiptPayload, verdict: 'PASS' } : receiptPayload,
      targetStates: archiveTargetStates,
    });
    const firstState = archiveTargetStates[0] || null;
    verifyOnlyContext = {
      baselineRound: firstState?.baselineRound ?? 3,
      baselineSha256: firstState?.baselineSha256 ?? null,
      priorRoundsAudit: archiveTargetStates.length === 1
        ? (firstState?.priorRoundsAudit || [])
        : archiveTargetStates.map(s => ({
          path: s.relPath,
          baselineRound: s.baselineRound,
          baselineSha256: s.baselineSha256,
          rounds: s.priorRoundsAudit || [],
        })),
      priorFindingsResolution: closure.priorFindingsResolution,
      newP0RegressionChecked: closure.newP0RegressionChecked,
    };
  }

  // L2 写集真实模型谱系异构核验（彻底废除“仅不同 hostId 即放行”，并支持同家族跨谱系细分）
  const driver = await loadExecutionDriver();
  const inferLineageFn = typeof driver?.inferModelLineage === 'function'
    ? driver.inferModelLineage
    : (typeof driver?.inferModelFamily === 'function' ? driver.inferModelFamily : (() => null));
  const isHeteroLineageFn = typeof driver?.isHeterogeneousModelLineage === 'function'
    ? driver.isHeterogeneousModelLineage
    : (typeof driver?.isHeterogeneousModelFamily === 'function'
      ? driver.isHeterogeneousModelFamily
      : ((rev, authors) => Boolean(rev && (!Array.isArray(authors) || !authors.includes(rev)))));
  const normalizeLineage = raw => {
    if (typeof raw !== 'string') return null;
    const s = raw.trim().toLowerCase();
    if (!s || s === 'unknown') return null;
    return s;
  };
  const inferredRevLineage = normalizeLineage(inferLineageFn(reviewerHostId, reviewerModelId));
  const explicitRevLineage = normalizeLineage(reviewerResolvedLineage);
  const explicitRevFamily = normalizeLineage(reviewerResolvedFamily);
  let revLineage = explicitRevLineage;
  if (!revLineage) {
    if (explicitRevFamily) {
      if (explicitRevFamily.includes(':')) {
        revLineage = explicitRevFamily;
      } else if (inferredRevLineage && inferredRevLineage.includes(':') && inferredRevLineage.split(':')[0] === explicitRevFamily) {
        revLineage = inferredRevLineage;
      } else {
        revLineage = explicitRevFamily;
      }
    } else {
      revLineage = inferredRevLineage;
    }
  }
  const revFamily = revLineage ? revLineage.split(':')[0] : null;
  // 仅对实际落盘的目标子集计算 L2 作者模型溯源，防止被剔除文档的 AI 写记录污染干净子集的 support 仓门禁
  const prov = await readFileModelProvenance({
    rootReal: absRepo,
    relPaths: targetsForArchive.map(t => t.relPath),
    runtimeBaseDir,
    homeDir,
  });

  const byFileEntries = (prov?.byFile && typeof prov.byFile === 'object' && !Array.isArray(prov.byFile))
    ? Object.values(prov.byFile)
    : [];
  const authorLineageSet = new Set();
  const byFileRepresentedFamilies = new Set();
  if (Array.isArray(prov?.authorLineages)) {
    for (const item of prov.authorLineages) {
      const lin = normalizeLineage(item);
      if (lin) {
        authorLineageSet.add(lin);
        byFileRepresentedFamilies.add(lin.split(':')[0]);
      }
    }
  }
  for (const rec of byFileEntries) {
    if (!rec || typeof rec !== 'object') continue;
    const explicitLin = normalizeLineage(rec.lastModelLineage);
    const recHost = typeof rec.lastHostId === 'string' && rec.lastHostId.trim() ? rec.lastHostId.trim() : null;
    const recModel = typeof rec.lastModelId === 'string' && rec.lastModelId.trim() ? rec.lastModelId.trim() : null;
    const recFam = normalizeLineage(rec.lastModelFamily);
    const derivedLin = explicitLin
      || ((recHost || recModel) ? normalizeLineage(inferLineageFn(recHost, recModel)) : null)
      || recFam;
    if (derivedLin) {
      authorLineageSet.add(derivedLin);
      byFileRepresentedFamilies.add(derivedLin.split(':')[0]);
    }
    if (recFam) byFileRepresentedFamilies.add(recFam.split(':')[0]);
  }
  for (const famRaw of (Array.isArray(prov?.authorFamilies) ? prov.authorFamilies : [])) {
    const fam = normalizeLineage(famRaw);
    if (fam && !byFileRepresentedFamilies.has(fam.split(':')[0])) {
      authorLineageSet.add(fam);
    }
  }
  const observedAuthorModelLineages = [...authorLineageSet];
  const observedAuthorModelFamilies = (Array.isArray(prov?.authorFamilies) && prov.authorFamilies.length > 0)
    ? prov.authorFamilies
    : [...new Set(observedAuthorModelLineages.map(l => l.split(':')[0]).filter(Boolean))];

  const normalizedRepoTier = typeof repoTier === 'string' && repoTier.trim()
    ? repoTier.trim().toLowerCase()
    : null;
  const redactPathText = s => String(s || '')
    .replace(/\/Volumes\/[^/\n"']+(?:\/[^\s"']*)?|\/Users\/[^\s"']+/g, '<PATH>')
    .trim();
  const sanitizeAttestation = (att, resolvedExtFamily = null, resolvedExtLineage = null) => {
    if (!att || typeof att !== 'object' || Array.isArray(att)) return null;
    const mode = typeof att.mode === 'string' && att.mode.trim() ? att.mode.trim().toLowerCase() : null;
    return {
      mode,
      hitlConfirmed: att.hitlConfirmed === true,
      hostId: typeof att.hostId === 'string' && att.hostId.trim() ? redactPathText(att.hostId).slice(0, 64) : null,
      modelId: typeof att.modelId === 'string' && att.modelId.trim() ? redactPathText(att.modelId).slice(0, 120) : null,
      modelFamily: typeof att.modelFamily === 'string' && att.modelFamily.trim() ? redactPathText(att.modelFamily).toLowerCase().slice(0, 64) : null,
      resolvedModelFamily: resolvedExtFamily || null,
      resolvedModelLineage: resolvedExtLineage || null,
      note: typeof att.note === 'string' && att.note.trim() ? redactPathText(att.note).slice(0, 300) : null,
    };
  };

  // 若 L2 有写入溯源则严格校验谱系异构；若无 AI 写入记录且为 support 仓，严禁自动判为独立，必须提供人工外部作者声明
  const hasAiAuthorHistory = observedAuthorModelLineages.length > 0 || observedAuthorModelFamilies.length > 0;
  let independenceStatus = 'unknown_non_independent';
  let independent = false;
  let sanitizedAttestation = null;

  if (hasAiAuthorHistory) {
    if (revLineage) {
      if (isHeteroLineageFn(revLineage, observedAuthorModelLineages)) {
        independenceStatus = 'heterogeneous_verified';
        independent = true;
      } else {
        independenceStatus = 'same_family_self_review';
        independent = false;
      }
    }
    if (externalAuthorAttestation && typeof externalAuthorAttestation === 'object' && !Array.isArray(externalAuthorAttestation)) {
      sanitizedAttestation = sanitizeAttestation(externalAuthorAttestation, null, null);
    }
  } else if (normalizedRepoTier === 'support') {
    if (!externalAuthorAttestation || typeof externalAuthorAttestation !== 'object' || Array.isArray(externalAuthorAttestation)) {
      throw makeArchiveErr(
        409,
        'EXTERNAL_AUTHOR_ATTESTATION_REQUIRED',
        'support 仓目标文件无 L2 模型写入溯源记录（model-provenance.json），必须提供人工外部作者声明（externalAuthorAttestation），严禁自动判为独立通过。',
      );
    }
    const attMode = typeof externalAuthorAttestation.mode === 'string'
      ? externalAuthorAttestation.mode.trim().toLowerCase()
      : '';
    if (attMode === 'human_only') {
      if (hitlConfirmed !== true || externalAuthorAttestation.hitlConfirmed === false) {
        throw makeArchiveErr(
          409,
          'EXTERNAL_AUTHOR_ATTESTATION_REQUIRED',
          'support 仓纯人工撰写声明（mode: human_only）必须经人工显式确认（hitlConfirmed: true）。',
        );
      }
      sanitizedAttestation = sanitizeAttestation(
        { ...externalAuthorAttestation, hitlConfirmed: true },
        null,
        null,
      );
      independenceStatus = 'external_human_attested';
      independent = Boolean(revLineage);
    } else if (attMode === 'external_ai') {
      const extHostId = typeof externalAuthorAttestation.hostId === 'string' && externalAuthorAttestation.hostId.trim()
        ? externalAuthorAttestation.hostId.trim()
        : null;
      const extModelId = typeof externalAuthorAttestation.modelId === 'string' && externalAuthorAttestation.modelId.trim()
        ? externalAuthorAttestation.modelId.trim()
        : null;
      const rawExtFamily = typeof externalAuthorAttestation.modelFamily === 'string' && externalAuthorAttestation.modelFamily.trim()
        ? externalAuthorAttestation.modelFamily.trim().toLowerCase()
        : null;
      const inferredFromRaw = rawExtFamily ? normalizeLineage(inferLineageFn(null, rawExtFamily)) : null;
      const inferredFromModel = extModelId ? normalizeLineage(inferLineageFn(extHostId, extModelId)) : null;
      const inferredFromHost = (!extModelId && extHostId) ? normalizeLineage(inferLineageFn(extHostId, null)) : null;
      const extLineage = extModelId
        ? (inferredFromModel || inferredFromRaw)
        : (inferredFromRaw || inferredFromHost);
      const extFamily = extLineage ? extLineage.split(':')[0] : null;
      sanitizedAttestation = sanitizeAttestation(externalAuthorAttestation, extFamily, extLineage);
      if (!revLineage || !extLineage || !isHeteroLineageFn(revLineage, [extLineage])) {
        independenceStatus = 'same_family_self_review';
        independent = false;
      } else {
        independenceStatus = 'external_ai_heterogeneous_verified';
        independent = true;
      }
    } else {
      throw makeArchiveErr(
        409,
        'EXTERNAL_AUTHOR_ATTESTATION_REQUIRED',
        'support 仓无 L2 溯源记录必须提供合法的人工外部作者声明（externalAuthorAttestation.mode 须为 human_only 或 external_ai）。',
      );
    }
  } else {
    if (externalAuthorAttestation && typeof externalAuthorAttestation === 'object' && !Array.isArray(externalAuthorAttestation)) {
      sanitizedAttestation = sanitizeAttestation(externalAuthorAttestation, null, null);
    }
    if (revLineage) {
      independenceStatus = 'cold_read_no_ai_author_history';
      independent = true;
    }
  }

  let findingsSource = Array.isArray(receiptPayload.findings) ? receiptPayload.findings : [];
  if (partial) {
    // 部分归档仅保留归属于已通过子集的 P2 建议，严禁残留未通过文档的阻断项或路径
    const p2List = [];
    const seenP2 = new Set();
    for (const t of targetsForArchive) {
      for (const f of (eligibility.p2FindingsByPath.get(t.relPath) || [])) {
        if (!seenP2.has(f)) {
          seenP2.add(f);
          p2List.push(f);
        }
      }
    }
    findingsSource = p2List;
  }
  const findings = findingsSource
    .slice(0, 60)
    .map(f => ({
      severity: ['P0', 'P1', 'P2'].includes(String(f?.severity || '').toUpperCase())
        ? String(f.severity).toUpperCase()
        : 'P2',
      location: String(f?.location || '').trim().slice(0, 180),
      issue: String(f?.issue || '').trim().slice(0, 500),
      recommendation: String(f?.recommendation || '').trim().slice(0, 500),
    }));

  const archivedPathSet = new Set(targetsForArchive.map(t => t.relPath));
  const archivedFileVerdicts = eligibility.normalizedFileVerdicts.length > 0
    ? eligibility.normalizedFileVerdicts.filter(fv => archivedPathSet.has(fv.path))
    : null;
  const archiveColdReadRound = targetsForArchive.reduce(
    (acc, t) => Math.max(acc, Number(roundStates.statesByPath[t.relPath]?.nextRound) || 1),
    1,
  );

  const cleanSlug = explicitSlug || deriveArchiveReceiptSlug(targetsForArchive);
  if (!SLUG_RE.test(cleanSlug)) {
    throw makeArchiveErr(400, 'INVALID_REVIEW_SLUG', '审阅收据标识（slug）必须为小写英文、数字或连字符。');
  }
  const relOutPath = `artifacts/reviews/${cleanSlug}.review.json`;
  const receiptDoc = {
    schemaVersion: 1,
    kind: 'skill-family-studio.independent-review-receipt',
    slug: cleanSlug,
    verdict: effectiveVerdict,
    reviewMode: effectiveReviewMode,
    coldReadRound: archiveColdReadRound,
    summary: String(receiptPayload.summary || '').trim().slice(0, 600),
    independent,
    independenceStatus,
    reviewer: {
      hostId: String(reviewerHostId || 'unknown'),
      modelId: reviewerModelId ? String(reviewerModelId) : null,
      modelFamily: revFamily,
      modelLineage: revLineage,
    },
    observedAuthorModelFamilies,
    observedAuthorModelLineages,
    authorProvenance: {
      repoTier: normalizedRepoTier,
      hasAiAuthorHistory,
      observedAuthorModelFamilies,
      observedAuthorModelLineages,
      externalAuthorAttestation: sanitizedAttestation,
    },
    coldReadReadonly: true,
    targets: targetsForArchive.map(t => ({
      path: t.relPath,
      sha256: t.sha256,
      bytes: t.bytes,
      coldReadRound: Number(roundStates.statesByPath[t.relPath]?.nextRound) || 1,
    })),
    ...(archivedFileVerdicts ? { fileVerdicts: archivedFileVerdicts } : {}),
    ...(partialArchiveMeta ? { partialArchive: partialArchiveMeta } : {}),
    ...(verifyOnlyContext ? { verifyOnlyContext } : {}),
    findings,
    archivedAt: new Date().toISOString(),
  };

  await assertNoForeignReceiptOverwrite({
    repoReal: absRepo,
    relOutPath,
    targetPaths: targetsForArchive.map(t => t.relPath),
  });

  let relockWarning = null;
  let relockResult = null;
  await runDeterministicCausalWrite(
    {
      repoReal: absRepo,
      repoId,
      homeDir,
      runtimeBaseDir,
      action: 'archive_receipt',
      owner: 'reviews:archive-receipt',
      leaseManager: defaultWriteLeaseManager,
    },
    async () => {
      await mkdir(join(absRepo, 'artifacts', 'reviews'), { recursive: true });
      await writeFileAtomic(absRepo, relOutPath, `${JSON.stringify(receiptDoc, null, 2)}\n`);
      try {
        relockResult = await syncFoundationRelockForExplicitFiles(absRepo, [relOutPath]);
        if (relockResult?.warning) relockWarning = relockResult.warning;
      } catch (err) {
        relockWarning = `Foundation 文件登记自动同步异常：${err?.message || '未知错误'}（${relOutPath}）；收据已落盘，请手动运行 relock 完成登记。`;
      }
    },
  );

  // 正式独立 PASS 归档收口后重置对应文件轮次周期并记录作者模型族基线水位；未通过归档或部分归档的剩余文件记录本轮冷读计数
  if (independent && effectiveVerdict === 'PASS') {
    const archivedPaths = targetsForArchive.map(t => t.relPath);
    await resetColdReviewRoundsForPaths({
      repoReal: absRepo,
      relPaths: archivedPaths,
      runtimeBaseDir,
      homeDir,
    }).catch(() => {});
    await resetFileModelProvenanceBaseline({
      rootReal: absRepo,
      relPaths: archivedPaths,
      runtimeBaseDir,
      homeDir,
      archivedAt: receiptDoc.archivedAt,
    }).catch(() => {});
  }
  const remainingTargets = partial
    ? metadataTargets.filter(t => !archivedPathSet.has(t.relPath))
    : (effectiveVerdict !== 'PASS' ? verifiedTargets : []);
  if (independent && remainingTargets.length > 0) {
    await recordCompletedColdReviewRound({
      repoReal: absRepo,
      targetSnapshots: remainingTargets,
      reviewerHostId,
      reviewerModelId,
      reviewerResolvedFamily: revFamily,
      reviewerResolvedLineage: revLineage,
      sessionReadOnlyVerified,
      sessionZeroWriteVerified,
      receiptPayload,
      runtimeBaseDir,
      homeDir,
    }).catch(() => {});
  }

  return {
    ok: true,
    relPath: relOutPath,
    independent,
    independenceStatus,
    reviewMode: effectiveReviewMode,
    coldReadRound: archiveColdReadRound,
    partialArchive: partialArchiveMeta,
    relockWarning,
    relock: relockResult
      ? { relocked: Boolean(relockResult.relocked), registeredFiles: relockResult.registeredFiles || [] }
      : null,
    receipt: receiptDoc,
  };
}
