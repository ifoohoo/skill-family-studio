// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// IDEA-0072 双端同构纯函数：冷读收据逐文件裁决校验、跨文档阻断归属判定与干净子集部分归档资格计算（零 Node 依赖）。

export const VALID_REVIEW_VERDICTS = Object.freeze(['PASS', 'CONDITIONAL_PASS', 'REVISE', 'FAIL']);
const VALID_VERDICT_SET = new Set(VALID_REVIEW_VERDICTS);

export function normalizeReviewRelPath(raw) {
  const clean = String(raw || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.includes('\0') || clean.startsWith('/') || clean.split('/').includes('..')) {
    return null;
  }
  return clean;
}

/**
 * 失败关闭严重度判定：仅显式为 P2 才视为非阻断建议；
 * 任何 P0/P1、缺失或非标准值（CRITICAL/HIGH/BLOCKER 等）在资格判定中一律按阻断级处理。
 */
export function classifyReviewFindingSeverity(finding) {
  const raw = String(finding?.severity || '').trim().toUpperCase();
  if (raw === 'P2') return { severity: 'P2', isBlocking: false, isP0: false };
  if (raw === 'P0') return { severity: 'P0', isBlocking: true, isP0: true };
  return { severity: 'P1', isBlocking: true, isP0: false };
}

function getPathBasename(relPath) {
  const idx = relPath.lastIndexOf('/');
  return idx >= 0 ? relPath.slice(idx + 1) : relPath;
}

function getPathStem(relPath) {
  const base = getPathBasename(relPath);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

function escapeRegExpLiteral(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsTokenBoundary(haystackLower, needleLower) {
  if (!needleLower || needleLower.length < 3) return false;
  const re = new RegExp(`(^|[^a-z0-9_.-])${escapeRegExpLiteral(needleLower)}($|[^a-z0-9_.-])`, 'i');
  return re.test(haystackLower);
}

/**
 * 在受审批次目标集合内判定单条 finding 归属的文件列表。
 * 对 affectedPaths ∪ (location + issue + recommendation) 做精确路径、唯一文件名与唯一制品 ID 并集匹配；
 * 若遇到同名歧义或 0 命中，则标记为 isGlobalOrUnattributed: true（对阻断项整批禁止部分归档）。
 */
export function attributeFindingToTargets(finding, targetRelPaths = []) {
  const targets = (Array.isArray(targetRelPaths) ? targetRelPaths : [])
    .map(normalizeReviewRelPath)
    .filter(Boolean);
  const targetSet = new Set(targets);
  if (targets.length === 0 || !finding || typeof finding !== 'object') {
    return { matchedPaths: [], isGlobalOrUnattributed: true, ambiguousNames: [] };
  }

  const baseCount = new Map();
  const stemCount = new Map();
  for (const p of targets) {
    const b = getPathBasename(p).toLowerCase();
    const s = getPathStem(p).toLowerCase();
    baseCount.set(b, (baseCount.get(b) || 0) + 1);
    stemCount.set(s, (stemCount.get(s) || 0) + 1);
  }

  const matched = new Set();
  const ambiguousNames = new Set();

  // 1. 结构化 affectedPaths 优先并入
  if (Array.isArray(finding.affectedPaths)) {
    for (const raw of finding.affectedPaths) {
      const norm = normalizeReviewRelPath(raw);
      if (norm && targetSet.has(norm)) {
        matched.add(norm);
        continue;
      }
      const rawLower = String(raw || '').trim().toLowerCase();
      if (!rawLower) continue;
      const byBase = targets.filter(p => getPathBasename(p).toLowerCase() === rawLower);
      if (byBase.length === 1) matched.add(byBase[0]);
      else if (byBase.length > 1) ambiguousNames.add(rawLower);
    }
  }

  // 2. 全量文本扫描：location + issue + recommendation
  const combinedText = [
    String(finding.location || ''),
    String(finding.issue || ''),
    String(finding.recommendation || ''),
  ].join('\n');
  const combinedLower = combinedText.toLowerCase();

  for (const p of targets) {
    const pLower = p.toLowerCase();
    if (combinedLower.includes(pLower)) {
      matched.add(p);
      continue;
    }
    const baseLower = getPathBasename(p).toLowerCase();
    if (containsTokenBoundary(combinedLower, baseLower)) {
      if ((baseCount.get(baseLower) || 0) === 1) {
        matched.add(p);
      } else {
        ambiguousNames.add(baseLower);
      }
      continue;
    }
    const stemLower = getPathStem(p).toLowerCase();
    if (stemLower.length >= 6 && containsTokenBoundary(combinedLower, stemLower)) {
      if ((stemCount.get(stemLower) || 0) === 1) {
        matched.add(p);
      } else {
        ambiguousNames.add(stemLower);
      }
    }
  }

  const matchedPaths = targets.filter(p => matched.has(p));
  const isGlobalOrUnattributed = ambiguousNames.size > 0 || matchedPaths.length === 0;
  return {
    matchedPaths,
    isGlobalOrUnattributed,
    ambiguousNames: [...ambiguousNames],
  };
}

/**
 * 校验 fileVerdicts 与全量 targetRelPaths 是否形成严格 1:1 双射覆盖。
 */
export function validateFileVerdictsBijection(rawFileVerdicts, targetRelPaths = []) {
  const targets = (Array.isArray(targetRelPaths) ? targetRelPaths : [])
    .map(normalizeReviewRelPath)
    .filter(Boolean);
  const targetSet = new Set(targets);
  if (!Array.isArray(rawFileVerdicts)) {
    return { present: false, valid: false, entriesByPath: new Map(), errorCode: null, errorMessage: null };
  }
  const entriesByPath = new Map();
  for (const item of rawFileVerdicts) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return {
        present: true,
        valid: false,
        entriesByPath: new Map(),
        errorCode: 'INCOMPLETE_OR_CONTRADICTORY_FILE_VERDICTS',
        errorMessage: 'fileVerdicts 包含非法条目，无法执行逐文件判定。',
      };
    }
    const norm = normalizeReviewRelPath(item.path);
    const verdict = String(item.verdict || '').trim().toUpperCase();
    const blockingCount = item.blockingCount === undefined || item.blockingCount === null
      ? 0
      : Number(item.blockingCount);
    if (!norm || !targetSet.has(norm) || !VALID_VERDICT_SET.has(verdict) || !Number.isFinite(blockingCount) || blockingCount < 0) {
      return {
        present: true,
        valid: false,
        entriesByPath: new Map(),
        errorCode: 'INCOMPLETE_OR_CONTRADICTORY_FILE_VERDICTS',
        errorMessage: `fileVerdicts 条目无效或超出受审批次范围：${String(item.path || '')}`,
      };
    }
    if (entriesByPath.has(norm)) {
      return {
        present: true,
        valid: false,
        entriesByPath: new Map(),
        errorCode: 'INCOMPLETE_OR_CONTRADICTORY_FILE_VERDICTS',
        errorMessage: `fileVerdicts 存在重复文件路径：${norm}`,
      };
    }
    entriesByPath.set(norm, { path: norm, verdict, blockingCount: Math.floor(blockingCount) });
  }
  if (entriesByPath.size !== targetSet.size) {
    return {
      present: true,
      valid: false,
      entriesByPath: new Map(),
      errorCode: 'INCOMPLETE_OR_CONTRADICTORY_FILE_VERDICTS',
      errorMessage: `fileVerdicts 仅覆盖 ${entriesByPath.size}/${targetSet.size} 份受审文件，必须 1:1 完整覆盖全批目标。`,
    };
  }
  return { present: true, valid: true, entriesByPath, errorCode: null, errorMessage: null };
}

/**
 * 统一评估审阅收据的全量归档一致性与干净子集部分归档资格（在未截断原始 findings 上执行）。
 */
export function evaluatePartialArchiveEligibility({ receiptPayload, targetSnapshots = [] } = {}) {
  const targetRelPaths = (Array.isArray(targetSnapshots) ? targetSnapshots : [])
    .map(s => normalizeReviewRelPath(typeof s === 'string' ? s : s?.relPath || s?.path))
    .filter(Boolean);
  const verdict = String(receiptPayload?.verdict || '').trim().toUpperCase();
  const hasRawFindingsArray = Array.isArray(receiptPayload?.findings);
  const rawFindings = hasRawFindingsArray ? receiptPayload.findings : [];

  const fvCheck = validateFileVerdictsBijection(receiptPayload?.fileVerdicts, targetRelPaths);
  const blockingFindings = [];
  const p2FindingsByPath = new Map(targetRelPaths.map(p => [p, []]));
  const blockedPaths = new Set();
  let hasGlobalBlockingFinding = false;

  for (const f of rawFindings) {
    const sev = classifyReviewFindingSeverity(f);
    const attr = attributeFindingToTargets(f, targetRelPaths);
    if (sev.isBlocking) {
      blockingFindings.push({ finding: f, severity: sev.severity, isP0: sev.isP0, ...attr });
      if (attr.isGlobalOrUnattributed) {
        hasGlobalBlockingFinding = true;
      } else {
        for (const p of attr.matchedPaths) blockedPaths.add(p);
      }
    } else if (attr.matchedPaths.length > 0) {
      for (const p of attr.matchedPaths) {
        const list = p2FindingsByPath.get(p);
        if (list) list.push(f);
      }
    }
  }

  // 全量 PASS 反向加固校验：若带 fileVerdicts 则不可自相矛盾，且不得存在任何阻断级 finding
  let fullPassContradictionCode = null;
  let fullPassContradictionMessage = null;
  if (verdict === 'PASS') {
    if (fvCheck.present && !fvCheck.valid) {
      fullPassContradictionCode = fvCheck.errorCode;
      fullPassContradictionMessage = fvCheck.errorMessage;
    } else if (fvCheck.present) {
      for (const entry of fvCheck.entriesByPath.values()) {
        if (entry.verdict !== 'PASS' || entry.blockingCount > 0) {
          fullPassContradictionCode = 'CONTRADICTORY_FILE_VERDICTS';
          fullPassContradictionMessage = `整批 verdict 为 PASS，但 fileVerdicts 中 "${entry.path}" 为 ${entry.verdict}（blockingCount=${entry.blockingCount}），已拒止矛盾归档。`;
          break;
        }
      }
    }
    if (!fullPassContradictionCode && blockingFindings.length > 0) {
      fullPassContradictionCode = 'CONTRADICTORY_FILE_VERDICTS';
      fullPassContradictionMessage = `整批 verdict 为 PASS，但原始 findings 中仍含 ${blockingFindings.length} 条非 P2 阻断级缺陷，已拒止归档。`;
    }
  }

  // 部分归档严格准入条件（仅 CONDITIONAL_PASS / REVISE，且 1 <= passed < total）
  let canPartialArchive = false;
  let partialErrorCode = null;
  let partialErrorMessage = null;
  let passedPaths = [];
  let deferredPaths = [...targetRelPaths];

  if (verdict === 'FAIL') {
    partialErrorCode = 'PARTIAL_ARCHIVE_FORBIDDEN_ON_BATCH_FAIL';
    partialErrorMessage = '整批裁决为 FAIL（存在系统性阻断），禁止执行部分归档。';
  } else if (verdict === 'PASS') {
    partialErrorCode = 'PARTIAL_ARCHIVE_UNNECESSARY_ON_PASS';
    partialErrorMessage = '整批裁决已为 PASS，请直接执行全量归档。';
  } else if (!VALID_VERDICT_SET.has(verdict)) {
    partialErrorCode = 'INVALID_REVIEW_VERDICT';
    partialErrorMessage = `无效的审阅裁决 verdict："${verdict}"。`;
  } else if (targetRelPaths.length < 2) {
    partialErrorCode = 'PARTIAL_ARCHIVE_REQUIRES_MULTI_TARGET';
    partialErrorMessage = '单文件未通过批次不可执行部分归档。';
  } else if (!hasRawFindingsArray) {
    partialErrorCode = 'MISSING_RAW_FINDINGS_FOR_PARTIAL_ARCHIVE';
    partialErrorMessage = '非 PASS 收据缺少原始 findings 数组，无法安全核验干净子集。';
  } else if (!fvCheck.present || !fvCheck.valid) {
    partialErrorCode = fvCheck.errorCode || 'INCOMPLETE_OR_CONTRADICTORY_FILE_VERDICTS';
    partialErrorMessage = fvCheck.errorMessage || '部分归档要求收据包含与全批受审目标 1:1 完整对应的 fileVerdicts。';
  } else if (hasGlobalBlockingFinding) {
    partialErrorCode = 'GLOBAL_OR_UNATTRIBUTED_BLOCKER';
    partialErrorMessage = '存在未归属到具体受审文件或跨同名歧义的全局阻断级缺陷（P0/P1），整批禁止部分归档。';
  } else {
    for (const [p, entry] of fvCheck.entriesByPath.entries()) {
      if (entry.verdict !== 'PASS' || entry.blockingCount > 0) {
        blockedPaths.add(p);
      }
    }
    passedPaths = targetRelPaths.filter(p => !blockedPaths.has(p));
    deferredPaths = targetRelPaths.filter(p => blockedPaths.has(p));
    if (passedPaths.length === 0) {
      partialErrorCode = 'NO_CLEAN_TARGETS_FOR_PARTIAL_ARCHIVE';
      partialErrorMessage = '本批所有受审文档均存在阻断项或未通过裁决，无可先行归档的干净文档。';
    } else if (passedPaths.length >= targetRelPaths.length) {
      partialErrorCode = 'PARTIAL_ARCHIVE_CANNOT_LAUNDER_FULL_BATCH';
      partialErrorMessage = `整批裁决为 ${verdict}，但全部 ${targetRelPaths.length} 份目标均标为 PASS，禁止借部分归档洗白整批裁决。`;
      passedPaths = [];
      deferredPaths = [...targetRelPaths];
    } else {
      canPartialArchive = true;
    }
  }

  return {
    verdict,
    batchTotal: targetRelPaths.length,
    targetRelPaths,
    canFullPassArchive: verdict === 'PASS' && !fullPassContradictionCode,
    fullPassContradictionCode,
    fullPassContradictionMessage,
    canPartialArchive,
    partialErrorCode,
    partialErrorMessage,
    passedPaths,
    deferredPaths,
    hasGlobalBlockingFinding,
    blockingFindings,
    p2FindingsByPath,
    normalizedFileVerdicts: fvCheck.valid ? [...fvCheck.entriesByPath.values()] : [],
  };
}
