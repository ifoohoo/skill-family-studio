// @feature STU005
// 独立审阅收据扫描与实时 SHA-256 哈希对齐核验。

import { readdir } from 'node:fs/promises';
import { resolveContained } from 'skill-family-harness-node';
import {
  PASSING_REVIEW_TOKENS,
  readContainedJson,
  sha256ContainedFile,
} from './shared.mjs';

export async function scanReviewReceipts(repoReal, graphInfo) {
  if (!repoReal) {
    return {
      reviewFiles: [],
      passingReviewCount: 0,
      failedReviewFileCount: 0,
      matchedDesignCount: 0,
      matchedTrackedMdCount: 0,
      matchedAllCount: 0,
      driftCount: 0,
      failedTargetCount: 0,
      designTotal: 0,
      trackedMdTotal: 0,
      driftedPaths: [],
      failedPaths: [],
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
    .map(e => e.name)
    .sort((a, b) => {
      const va = /(?:^|[-_])v(\d+)(?:[-_.]|$)/i.exec(a)?.[1];
      const vb = /(?:^|[-_])v(\d+)(?:[-_.]|$)/i.exec(b)?.[1];
      if (va && vb && va !== vb) return Number(va) - Number(vb);
      return a.localeCompare(b);
    });

  let passingReviewCount = 0;
  let failedReviewFileCount = 0;
  const targetLatestExpectation = new Map();
  const rawReceipts = [];

  const recordTarget = (fileTargetMap, rawPath, rawDigest, revRel, isPassing) => {
    const cleanP = String(rawPath ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!cleanP || cleanP.startsWith('/') || cleanP.split('/').includes('..')) return;
    const m = /(?:sha256:)?([0-9a-f]{64})/i.exec(String(rawDigest ?? ''));
    const exp = isPassing
      ? (m ? { sha256: m[1].toLowerCase(), reviewFile: revRel, isPassing: true } : null)
      : { sha256: m ? m[1].toLowerCase() : null, reviewFile: revRel, isPassing: false };
    if (!exp) return;
    fileTargetMap.set(cleanP, exp);
    targetLatestExpectation.set(cleanP, exp);
  };

  for (const fileName of reviewFileNames) {
    const revRel = `artifacts/reviews/${fileName}`;
    const doc = await readContainedJson(repoReal, revRel);
    if (!doc) continue;

    const decisionOrVerdict = doc.decision ?? doc.verdict;
    const isPassing = decisionOrVerdict !== undefined && decisionOrVerdict !== null
      ? PASSING_REVIEW_TOKENS.has(String(decisionOrVerdict).trim().toUpperCase())
      : PASSING_REVIEW_TOKENS.has(String(doc.status ?? '').trim().toUpperCase());

    if (isPassing) passingReviewCount += 1;
    else failedReviewFileCount += 1;

    const fileTargetMap = new Map();
    if (Array.isArray(doc.evidence)) {
      for (const ev of doc.evidence) {
        if (ev && typeof ev === 'object') {
          recordTarget(fileTargetMap, ev.path || ev.target || ev.file, ev.result || ev.sha256 || ev.digest, revRel, isPassing);
        }
      }
    }

    const topHash = doc.sha256 || doc.digest || doc.targetSha256 || doc.result;
    if (typeof doc.target === 'string') {
      recordTarget(fileTargetMap, doc.target, topHash, revRel, isPassing);
    } else if (doc.target && typeof doc.target === 'object') {
      recordTarget(fileTargetMap, doc.target.path || doc.target.file, doc.target.sha256 || doc.target.digest || doc.target.result || topHash, revRel, isPassing);
    }

    if (Array.isArray(doc.targets)) {
      for (const t of doc.targets) {
        if (typeof t === 'string') {
          recordTarget(fileTargetMap, t, topHash, revRel, isPassing);
        } else if (t && typeof t === 'object') {
          recordTarget(fileTargetMap, t.path || t.target || t.file, t.sha256 || t.digest || t.result || topHash, revRel, isPassing);
        }
      }
    }

    const reviewerRaw = doc.acceptance?.reviewer?.name || doc.reviewer?.name || (typeof doc.reviewer === 'string' ? doc.reviewer : null) || doc.producer?.name || null;
    const reviewedAtRaw = doc.reviewedAt || doc.reviewed_at || doc.acceptance?.reviewedAt || doc.timestamp || null;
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
      status: doc.status !== undefined && doc.status !== null ? String(doc.status).trim() : null,
      reviewer: reviewerRaw ? redactAbsPaths(reviewerRaw) : null,
      skill: doc.acceptance?.reviewer?.skill || doc.producer?.skill || null,
      reviewedAt: reviewedAtRaw ? String(reviewedAtRaw).trim() : null,
      summary: typeof doc.summary === 'string' ? redactAbsPaths(doc.summary) : null,
      warnings: rawWarnings,
      isPassing,
      fileTargetMap,
    });
  }

  let matchedDesignCount = 0;
  let matchedTrackedMdCount = 0;
  let matchedAllCount = 0;
  let driftCount = 0;
  let failedTargetCount = 0;
  const driftedPaths = [];
  const failedPaths = [];
  const matchedPaths = [];
  const actualShaByPath = new Map();
  const itemReceiptsByPath = {};

  for (const [targetPath, exp] of targetLatestExpectation.entries()) {
    if (!exp.isPassing) {
      failedTargetCount += 1;
      failedPaths.push(targetPath);
      const rMeta = rawReceipts.find(r => r.reviewFile === exp.reviewFile) || null;
      itemReceiptsByPath[targetPath] = {
        reviewFile: exp.reviewFile,
        fileName: exp.reviewFile.split('/').pop(),
        decision: rMeta?.decision || rMeta?.status || 'FAILED',
        reviewer: rMeta?.reviewer || null,
        reviewedAt: rMeta?.reviewedAt || null,
        summary: rMeta?.summary || null,
        warnings: rMeta?.warnings || [],
        isPassing: false,
        hashStatus: 'failed',
      };
      continue;
    }
    const actualSha = await sha256ContainedFile(repoReal, targetPath);
    actualShaByPath.set(targetPath, actualSha || null);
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
    const rMeta = rawReceipts.find(r => r.reviewFile === exp.reviewFile) || null;
    itemReceiptsByPath[targetPath] = {
      reviewFile: exp.reviewFile,
      fileName: exp.reviewFile.split('/').pop(),
      decision: rMeta?.decision || rMeta?.status || 'PASS',
      reviewer: rMeta?.reviewer || null,
      reviewedAt: rMeta?.reviewedAt || null,
      summary: rMeta?.summary || null,
      warnings: rMeta?.warnings || [],
      isPassing: true,
      hashStatus: matched ? 'matched' : 'drifted',
    };
  }

  const receipts = [];
  for (const rr of rawReceipts) {
    let matchedCount = 0;
    let driftedCount = 0;
    let failedCount = 0;
    const targets = [];
    for (const [targetPath, exp] of rr.fileTargetMap.entries()) {
      let actualSha = actualShaByPath.has(targetPath)
        ? actualShaByPath.get(targetPath)
        : await sha256ContainedFile(repoReal, targetPath);
      if (!actualShaByPath.has(targetPath)) actualShaByPath.set(targetPath, actualSha || null);
      let status = 'failed';
      if (exp.isPassing) {
        if (actualSha && actualSha === exp.sha256) {
          status = 'matched';
          matchedCount += 1;
        } else {
          status = 'drifted';
          driftedCount += 1;
        }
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
    const { fileTargetMap: _omit, ...pubReceipt } = rr;
    receipts.push({
      ...pubReceipt,
      targetCount: targets.length,
      matchedCount,
      driftedCount,
      failedCount,
      targets,
    });
  }

  return {
    reviewFiles: reviewFileNames.map(f => `artifacts/reviews/${f}`),
    passingReviewCount,
    failedReviewFileCount,
    matchedDesignCount,
    matchedTrackedMdCount,
    matchedAllCount,
    driftCount,
    failedTargetCount,
    designTotal,
    trackedMdTotal,
    driftedPaths,
    failedPaths,
    matchedPaths,
    receipts,
    itemReceiptsByPath,
  };
}
