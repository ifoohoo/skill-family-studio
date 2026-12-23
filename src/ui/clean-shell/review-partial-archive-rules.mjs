// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// IDEA-0072 双端同构纯函数：冷读收据逐文件裁决校验、跨文档阻断归属判定与干净子集部分归档资格计算（零 Node 依赖）。

const t = (key, params) => (typeof globalThis.__studioI18nT === 'function' ? globalThis.__studioI18nT(key, params) : key);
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
        errorMessage: t('requirements.fileverdicts_item_none_execute_file'),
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
        errorMessage: t('requirements.fileverdicts_item_none_reviewed_batch_scope_string_item_path', { item: String(item.path || '') }),
      };
    }
    if (entriesByPath.has(norm)) {
      return {
        present: true,
        valid: false,
        entriesByPath: new Map(),
        errorCode: 'INCOMPLETE_OR_CONTRADICTORY_FILE_VERDICTS',
        errorMessage: t('requirements.fileverdicts_file_path_norm', { norm: norm }),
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
      errorMessage: t('requirements.fileverdicts_coverage_entriesbypath_size_targetset_size_copies_reviewed_file_1_coverage_batch', { size: entriesByPath.size, size_2: targetSet.size }),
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
          fullPassContradictionMessage = t('requirements.batch_verdict_pass_fileverdicts_entry_path_entry_verdict_blockingcount_entry_blockingcount_archive', { path: entry.path, verdict: entry.verdict, blocking_count: entry.blockingCount });
          break;
        }
      }
    }
    if (!fullPassContradictionCode && blockingFindings.length > 0) {
      fullPassContradictionCode = 'CONTRADICTORY_FILE_VERDICTS';
      fullPassContradictionMessage = t('requirements.batch_verdict_pass_original_findings_blockingfindings_length_items_p2_blocking_defect_archive', { length: blockingFindings.length });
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
    partialErrorMessage = t('requirements.batch_fail_blocking_forbid_execute_archive');
  } else if (verdict === 'PASS') {
    partialErrorCode = 'PARTIAL_ARCHIVE_UNNECESSARY_ON_PASS';
    partialErrorMessage = t('requirements.batch_pass_execute_archive');
  } else if (!VALID_VERDICT_SET.has(verdict)) {
    partialErrorCode = 'INVALID_REVIEW_VERDICT';
    partialErrorMessage = t('requirements.none_review_verdict', { verdict: verdict });
  } else if (targetRelPaths.length < 2) {
    partialErrorCode = 'PARTIAL_ARCHIVE_REQUIRES_MULTI_TARGET';
    partialErrorMessage = t('requirements.file_failed_batch_execute_archive');
  } else if (!hasRawFindingsArray) {
    partialErrorCode = 'MISSING_RAW_FINDINGS_FOR_PARTIAL_ARCHIVE';
    partialErrorMessage = t('requirements.pass_receipt_original_findings_none_security_verify');
  } else if (!fvCheck.present || !fvCheck.valid) {
    partialErrorCode = fvCheck.errorCode || 'INCOMPLETE_OR_CONTRADICTORY_FILE_VERDICTS';
    partialErrorMessage = fvCheck.errorMessage || t('requirements.archive_require_receipt_batch_reviewed_1_fileverdicts');
  } else if (hasGlobalBlockingFinding) {
    partialErrorCode = 'GLOBAL_OR_UNATTRIBUTED_BLOCKER';
    partialErrorMessage = t('requirements.reviewed_file_global_blocking_defect_p0_p1_batch_forbid_archive');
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
      partialErrorMessage = t('requirements.batch_all_reviewed_doc_blocking_items_failed_none_row_archive_doc');
    } else if (passedPaths.length >= targetRelPaths.length) {
      partialErrorCode = 'PARTIAL_ARCHIVE_CANNOT_LAUNDER_FULL_BATCH';
      partialErrorMessage = t('requirements.batch_verdict_all_targetrelpaths_length_copies_pass_forbid_archive_batch', { verdict: verdict, length: targetRelPaths.length });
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
