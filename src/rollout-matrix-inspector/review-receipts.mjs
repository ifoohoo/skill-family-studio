// @feature STU005
// 独立审阅收据扫描与实时 SHA-256 哈希对齐核验。

import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveContained } from 'skill-family-harness-node';
import {
  PASSING_REVIEW_TOKENS,
  readContainedJson,
  sha256ContainedFile,
} from './shared.mjs';

function compareReceiptOrder(a, b) {
  if (a._hasEmbeddedTs !== b._hasEmbeddedTs) {
    return a._hasEmbeddedTs ? 1 : -1;
  }
  if (a._hasEmbeddedTs) {
    if (a._embeddedTs !== b._embeddedTs) return a._embeddedTs - b._embeddedTs;
  } else if (a._mtimeMs !== b._mtimeMs) {
    return a._mtimeMs - b._mtimeMs;
  }
  if (a._strictPass !== b._strictPass) {
    return a._strictPass ? -1 : 1;
  }
  const va = /(?:^|[-_])v(\d+)(?:[-_.]|$)/i.exec(a.fileName)?.[1];
  const vb = /(?:^|[-_])v(\d+)(?:[-_.]|$)/i.exec(b.fileName)?.[1];
  if (va && vb && va !== vb) return Number(va) - Number(vb);
  return a.fileName.localeCompare(b.fileName);
}

export async function scanReviewReceipts(repoReal, graphInfo) {
  if (!repoReal) {
    return {
      reviewFiles: [],
      passingReviewCount: 0,
      failedReviewFileCount: 0,
      nonIndependentReviewFileCount: 0,
      matchedDesignCount: 0,
      matchedTrackedMdCount: 0,
      matchedAllCount: 0,
      driftCount: 0,
      failedTargetCount: 0,
      nonIndependentTargetCount: 0,
      designTotal: 0,
      trackedMdTotal: 0,
      driftedPaths: [],
      failedPaths: [],
      nonIndependentPaths: [],
      matchedPaths: [],
      receipts: [],
      itemReceiptsByPath: {},
    };
  }

  const trackedMdSet = new Set();
  const designSet = new Set();
  for (const f of (graphInfo?.files || [])) {
    trackedMdSet.add(f.relPath);
    if (f.typeKey === 'design' || f.typeKey === 'spec' || /(?:^|\/)(?:design|specs)\//.test(f.relPath)) {
      designSet.add(f.relPath);
    }
  }
  const designTotal = designSet.size;
  const trackedMdTotal = trackedMdSet.size;

  const revAbs = await resolveContained(repoReal, 'artifacts/reviews').catch(() => null);
  const revEntries = revAbs ? await readdir(revAbs, { withFileTypes: true }).catch(() => []) : [];
  const reviewFileNames = revEntries
    .filter(e => e.isFile() && !e.isSymbolicLink() && e.name.endsWith('.review.json'))
    .map(e => e.name);

  let passingReviewCount = 0;
  let failedReviewFileCount = 0;
  let nonIndependentReviewFileCount = 0;
  const targetLatestExpectation = new Map();
  const rawReceipts = [];

  const recordTarget = (fileTargetMap, rawPath, rawDigest, revRel, isPassing, strictIndependent, receiptMeta = {}) => {
    const cleanP = String(rawPath ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!cleanP || cleanP.startsWith('/') || cleanP.split('/').includes('..')) return;
    const m = /(?:sha256:)?([0-9a-f]{64})/i.exec(String(rawDigest ?? ''));
    const exp = isPassing
      ? (m ? { sha256: m[1].toLowerCase(), reviewFile: revRel, isPassing: true, strictIndependent: Boolean(strictIndependent), verdictPassing: true, nonIndependent: false } : null)
      : {
          sha256: m ? m[1].toLowerCase() : null,
          reviewFile: revRel,
          isPassing: false,
          strictIndependent: Boolean(strictIndependent),
          verdictPassing: receiptMeta.verdictPassing === true,
          nonIndependent: receiptMeta.nonIndependent === true,
        };
    if (!exp) return;
    fileTargetMap.set(cleanP, exp);
  };

  for (const fileName of reviewFileNames) {
    const revRel = `artifacts/reviews/${fileName}`;
    const st = revAbs ? await lstat(join(revAbs, fileName)).catch(() => null) : null;
    const mtimeMs = (st && Number.isFinite(st.mtimeMs)) ? st.mtimeMs : 0;
    const doc = await readContainedJson(repoReal, revRel);
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
      failedReviewFileCount += 1;
      rawReceipts.push({
        reviewFile: revRel,
        fileName,
        runId: null,
        decision: null,
        verdict: 'FAILED',
        status: 'failed',
        reviewer: null,
        skill: null,
        reviewedAt: null,
        summary: '审阅收据 JSON 解析失败或结构无效。',
        warnings: [],
        isPassing: false,
        verdictPassing: false,
        gatePassing: false,
        nonIndependent: false,
        independent: false,
        independenceStatus: 'invalid_receipt',
        legacyNoIndependentField: true,
        fileTargetMap: new Map(),
        _hasEmbeddedTs: false,
        _embeddedTs: null,
        _mtimeMs: mtimeMs,
        _strictPass: false,
      });
      continue;
    }

    const decisionOrVerdict = doc.decision ?? doc.verdict;
    const rawPassing = decisionOrVerdict !== undefined && decisionOrVerdict !== null
      ? PASSING_REVIEW_TOKENS.has(String(decisionOrVerdict).trim().toUpperCase())
      : PASSING_REVIEW_TOKENS.has(String(doc.status ?? '').trim().toUpperCase());

    const rawIndStatus = typeof doc.independenceStatus === 'string' ? doc.independenceStatus.trim() : '';
    const independenceStatus = rawIndStatus || null;
    const isSameFamilySelfReview = rawIndStatus.toLowerCase() === 'same_family_self_review';
    const legacyNoIndependentField = typeof doc.independent !== 'boolean';
    const explicitlyNonIndependent = doc.independent === false || isSameFamilySelfReview;
    const strictIndependent = !isSameFamilySelfReview && doc.independent === true;
    const verdictPassing = rawPassing;
    const gatePassing = verdictPassing && !explicitlyNonIndependent;
    const nonIndependent = verdictPassing && explicitlyNonIndependent;
    const isPassing = gatePassing;
    const receiptMeta = { verdictPassing, nonIndependent };
    const rawVerdictToken = String(
      (decisionOrVerdict !== undefined && decisionOrVerdict !== null ? decisionOrVerdict : doc.status)
      ?? (verdictPassing ? 'PASS' : 'FAILED'),
    ).trim().toUpperCase() || (verdictPassing ? 'PASS' : 'FAILED');

    if (gatePassing) passingReviewCount += 1;
    else if (nonIndependent) nonIndependentReviewFileCount += 1;
    else failedReviewFileCount += 1;

    const fileTargetMap = new Map();
    if (Array.isArray(doc.evidence)) {
      for (const ev of doc.evidence) {
        if (ev && typeof ev === 'object') {
          recordTarget(fileTargetMap, ev.path || ev.target || ev.file, ev.result || ev.sha256 || ev.digest, revRel, isPassing, strictIndependent, receiptMeta);
        }
      }
    }

    const topHash = doc.sha256 || doc.digest || doc.targetSha256 || doc.result;
    if (typeof doc.target === 'string') {
      recordTarget(fileTargetMap, doc.target, topHash, revRel, isPassing, strictIndependent, receiptMeta);
    } else if (doc.target && typeof doc.target === 'object') {
      recordTarget(fileTargetMap, doc.target.path || doc.target.file, doc.target.sha256 || doc.target.digest || doc.target.result || topHash, revRel, isPassing, strictIndependent, receiptMeta);
    }

    if (Array.isArray(doc.targets)) {
      for (const t of doc.targets) {
        if (typeof t === 'string') {
          recordTarget(fileTargetMap, t, topHash, revRel, isPassing, strictIndependent, receiptMeta);
        } else if (t && typeof t === 'object') {
          recordTarget(fileTargetMap, t.path || t.target || t.file, t.sha256 || t.digest || t.result || topHash, revRel, isPassing, strictIndependent, receiptMeta);
        }
      }
    }

    const reviewerRaw = doc.acceptance?.reviewer?.name || doc.reviewer?.name || (typeof doc.reviewer === 'string' ? doc.reviewer : null) || doc.producer?.name || null;
    const reviewedAtRaw = doc.archivedAt || doc.reviewedAt || doc.reviewed_at || doc.acceptance?.reviewedAt || doc.timestamp || null;
    const parsedTs = reviewedAtRaw ? Date.parse(String(reviewedAtRaw)) : NaN;
    const hasEmbeddedTs = Number.isFinite(parsedTs);
    const redactAbsPaths = s => String(s || '').replace(/\/Volumes\/[^/\n"']+(?:\/[^\s"']*)?|\/Users\/[^\s"']+/g, '<PATH>');
    const rawWarnings = Array.isArray(doc.warnings)
      ? doc.warnings
          .map(w => (typeof w === 'string' ? w : (w?.message || w?.summary || w?.title || w?.id || '')))
          .map(s => redactAbsPaths(s).trim())
          .filter(Boolean)
          .slice(0, 5)
      : [];
    rawReceipts.push({
      reviewFile: revRel,
      fileName,
      runId: typeof doc.run_id === 'string' ? doc.run_id : null,
      decision: decisionOrVerdict !== undefined && decisionOrVerdict !== null ? String(decisionOrVerdict).trim() : null,
      verdict: rawVerdictToken,
      status: doc.status !== undefined && doc.status !== null ? String(doc.status).trim() : null,
      reviewer: reviewerRaw ? redactAbsPaths(reviewerRaw) : null,
      skill: doc.acceptance?.reviewer?.skill || doc.producer?.skill || null,
      reviewedAt: reviewedAtRaw ? String(reviewedAtRaw).trim() : null,
      summary: typeof doc.summary === 'string' ? redactAbsPaths(doc.summary) : null,
      warnings: rawWarnings,
      isPassing,
      verdictPassing,
      gatePassing,
      nonIndependent,
      independent: strictIndependent,
      independenceStatus,
      legacyNoIndependentField,
      fileTargetMap,
      _hasEmbeddedTs: hasEmbeddedTs,
      _embeddedTs: hasEmbeddedTs ? parsedTs : null,
      _mtimeMs: mtimeMs,
      _strictPass: Boolean(isPassing && strictIndependent),
    });
  }

  rawReceipts.sort(compareReceiptOrder);

  const actualShaByPath = new Map();
  const getActualSha = async targetPath => {
    if (actualShaByPath.has(targetPath)) return actualShaByPath.get(targetPath);
    const sha = await sha256ContainedFile(repoReal, targetPath);
    actualShaByPath.set(targetPath, sha || null);
    return sha || null;
  };

  for (const rr of rawReceipts) {
    for (const [targetPath, exp] of rr.fileTargetMap.entries()) {
      const actualSha = await getActualSha(targetPath);
      const prev = targetLatestExpectation.get(targetPath);
      const prevExactMatch = Boolean(
        prev
        && prev.isPassing
        && prev.strictIndependent
        && prev.sha256
        && actualSha
        && prev.sha256 === actualSha,
      );
      const nextIsStaleDrifted = Boolean(exp.sha256 && actualSha && exp.sha256 !== actualSha);
      if (prevExactMatch && nextIsStaleDrifted) continue;
      targetLatestExpectation.set(targetPath, exp);
    }
  }

  const receiptByFile = new Map(rawReceipts.map(r => [r.reviewFile, r]));

  let matchedDesignCount = 0;
  let matchedTrackedMdCount = 0;
  let matchedAllCount = 0;
  let driftCount = 0;
  let failedTargetCount = 0;
  let nonIndependentTargetCount = 0;
  const driftedPaths = [];
  const failedPaths = [];
  const nonIndependentPaths = [];
  const matchedPaths = [];
  const itemReceiptsByPath = {};

  for (const [targetPath, exp] of targetLatestExpectation.entries()) {
    const rMeta = receiptByFile.get(exp.reviewFile) || null;
    if (!exp.isPassing) {
      const isNonIndependent = exp.nonIndependent === true || rMeta?.nonIndependent === true;
      if (isNonIndependent) {
        nonIndependentTargetCount += 1;
        nonIndependentPaths.push(targetPath);
        const verdict = String(rMeta?.decision || rMeta?.verdict || 'PASS').trim().toUpperCase() || 'PASS';
        itemReceiptsByPath[targetPath] = {
          reviewFile: exp.reviewFile,
          fileName: exp.reviewFile.split('/').pop(),
          decision: rMeta?.decision || rMeta?.verdict || 'PASS',
          verdict,
          status: 'non_independent',
          reviewer: rMeta?.reviewer || null,
          reviewedAt: rMeta?.reviewedAt || null,
          summary: rMeta?.summary || null,
          warnings: rMeta?.warnings || [],
          isPassing: false,
          verdictPassing: true,
          gatePassing: false,
          nonIndependent: true,
          hashStatus: 'non_independent',
          independent: false,
          independenceStatus: rMeta?.independenceStatus || null,
          legacyNoIndependentField: rMeta?.legacyNoIndependentField === true,
        };
        continue;
      }
      failedTargetCount += 1;
      failedPaths.push(targetPath);
      const verdict = String(rMeta?.decision || rMeta?.verdict || rMeta?.status || 'FAILED').trim().toUpperCase() || 'FAILED';
      itemReceiptsByPath[targetPath] = {
        reviewFile: exp.reviewFile,
        fileName: exp.reviewFile.split('/').pop(),
        decision: rMeta?.decision || rMeta?.verdict || rMeta?.status || 'FAILED',
        verdict,
        status: 'failed',
        reviewer: rMeta?.reviewer || null,
        reviewedAt: rMeta?.reviewedAt || null,
        summary: rMeta?.summary || null,
        warnings: rMeta?.warnings || [],
        isPassing: false,
        verdictPassing: false,
        gatePassing: false,
        nonIndependent: false,
        hashStatus: 'failed',
        independent: rMeta?.independent === true,
        independenceStatus: rMeta?.independenceStatus || null,
        legacyNoIndependentField: rMeta?.legacyNoIndependentField === true,
      };
      continue;
    }
    const actualSha = await getActualSha(targetPath);
    const matched = Boolean(actualSha && actualSha === exp.sha256);
    if (matched) {
      matchedAllCount += 1;
      matchedPaths.push(targetPath);
      if (designSet.has(targetPath)) matchedDesignCount += 1;
      if (trackedMdSet.has(targetPath)) matchedTrackedMdCount += 1;
    } else {
      driftCount += 1;
      driftedPaths.push(targetPath);
    }
    const hashStatus = matched ? 'matched' : 'drifted';
    const verdict = String(rMeta?.decision || rMeta?.status || 'PASS').trim().toUpperCase() || 'PASS';
    itemReceiptsByPath[targetPath] = {
      reviewFile: exp.reviewFile,
      fileName: exp.reviewFile.split('/').pop(),
      decision: rMeta?.decision || rMeta?.status || 'PASS',
      verdict,
      status: hashStatus,
      reviewer: rMeta?.reviewer || null,
      reviewedAt: rMeta?.reviewedAt || null,
      summary: rMeta?.summary || null,
      warnings: rMeta?.warnings || [],
      isPassing: true,
      verdictPassing: true,
      gatePassing: true,
      nonIndependent: false,
      hashStatus,
      independent: rMeta?.independent === true,
      independenceStatus: rMeta?.independenceStatus || null,
      legacyNoIndependentField: rMeta?.legacyNoIndependentField === true,
    };
  }

  const receipts = [];
  for (const rr of rawReceipts) {
    let matchedCount = 0;
    let driftedCount = 0;
    let failedCount = 0;
    let nonIndependentCount = 0;
    const targets = [];
    for (const [targetPath, exp] of rr.fileTargetMap.entries()) {
      const actualSha = await getActualSha(targetPath);
      let status = 'failed';
      if (exp.isPassing) {
        if (actualSha && actualSha === exp.sha256) {
          status = 'matched';
          matchedCount += 1;
        } else {
          status = 'drifted';
          driftedCount += 1;
        }
      } else if (exp.nonIndependent === true) {
        status = 'non_independent';
        nonIndependentCount += 1;
      } else {
        failedCount += 1;
      }
      targets.push({
        path: targetPath,
        expectedSha256: exp.sha256,
        actualSha256: actualSha || null,
        status,
      });
    }
    const {
      fileTargetMap: _omit,
      _hasEmbeddedTs: _omitHasTs,
      _embeddedTs: _omitTs,
      _mtimeMs: _omitMtime,
      _strictPass: _omitStrict,
      ...pubReceipt
    } = rr;
    receipts.push({
      ...pubReceipt,
      targetCount: targets.length,
      matchedCount,
      driftedCount,
      failedCount,
      nonIndependentCount,
      targets,
    });
  }

  return {
    reviewFiles: rawReceipts.map(r => r.reviewFile),
    passingReviewCount,
    failedReviewFileCount,
    nonIndependentReviewFileCount,
    matchedDesignCount,
    matchedTrackedMdCount,
    matchedAllCount,
    driftCount,
    failedTargetCount,
    nonIndependentTargetCount,
    designTotal,
    trackedMdTotal,
    driftedPaths,
    failedPaths,
    nonIndependentPaths,
    matchedPaths,
    receipts,
    itemReceiptsByPath,
  };
}
