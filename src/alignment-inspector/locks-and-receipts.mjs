// @requirement REQ-STUDIO-023
// @spec SPEC-STUDIO-MODULARIZATION-20261210
// @feature STU005
// 下游执行收据校验、版本锁新鲜度核查与仓内代码锁覆盖边界扫描。

import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { VERSION_LOCK_PATH } from 'artifact-graph';
import { readFileContained } from 'skill-family-harness-node';
import { parse as parseYaml } from 'yaml';
import { sanitizePublicText } from '../markdown-render.mjs';
import {
  globToRegExp,
  inspectContainedFile,
  isPlainObject,
  listRepoFiles,
  readJsonContainedSafe,
  resolveEntityBriefContained,
  sha256FilePrefixed,
  verifyDigestRefContained,
} from './shared.mjs';

const PASSING_EXECUTION_DISPOSITIONS = new Set(['executed', 'reused', 'not-applicable']);
const ALLOWED_SFT_OVERALL_STATUSES = new Set(['all_required_passed', 'passed', 'passed_with_explicit_skips']);
const LEGACY_EXECUTION_RECEIPT_CANDIDATES = Object.freeze([
  '.runs/testing/results.json',
  'artifacts/tests/sft-test-receipt.json',
]);

function isValidReceiptPayload(recJson) {
  if (!isPlainObject(recJson)) return false;
  if (recJson.ok === false || recJson.valid === false || recJson.passed === false) return false;
  if (recJson.status === 'failed' || recJson.overallStatus === 'failed' || recJson.overallStatus === 'blocked' || recJson.decision === 'FAIL') return false;
  if (recJson.verdict === 'FAIL' || recJson.verdict === 'failed') return false;
  if (recJson.summary && typeof recJson.summary === 'object' && Number(recJson.summary.failed || 0) > 0) return false;
  if (Array.isArray(recJson.failedIds) && recJson.failedIds.length > 0) return false;
  if (Array.isArray(recJson.notExecutedIds) && recJson.notExecutedIds.length > 0) return false;
  if (Array.isArray(recJson.openIds) && recJson.openIds.length > 0) return false;
  return true;
}

async function evaluateSingleExecutionReceipt(targetRepoReal, rawDoc, requirementsInfo) {
  let doc = rawDoc;
  if (Array.isArray(doc) && doc.length > 0) {
    doc = doc[doc.length - 1];
  } else if (isPlainObject(doc) && Array.isArray(doc.runs) && doc.runs.length > 0) {
    doc = doc.runs[doc.runs.length - 1];
  }
  if (!isValidReceiptPayload(doc)) {
    return { ok: false, reason: 'receipt_failed' };
  }
  if (typeof doc.requirementsSha256 === 'string') {
    if (!requirementsInfo || doc.requirementsSha256.toLowerCase() !== requirementsInfo.rawSha256) {
      return { ok: false, reason: 'requirements_digest_mismatch' };
    }
  }

  // Format A: release-skill test-intake results ({ results: [...] })
  if (Array.isArray(doc.results)) {
    if (doc.results.length === 0) return { ok: false, reason: 'results_incomplete_or_failed' };
    const passedReqIds = new Set();
    let passedCount = 0;
    for (const entry of doc.results) {
      if (!isPlainObject(entry)) return { ok: false, reason: 'results_incomplete_or_failed' };
      const reqId = typeof entry.requirementId === 'string' ? entry.requirementId : '';
      const isOptional = entry.optional === true || (reqId !== '' && Boolean(requirementsInfo?.optionalIds.has(reqId)));
      const disposition = typeof entry.disposition === 'string' ? entry.disposition : '';
      const isPassed = PASSING_EXECUTION_DISPOSITIONS.has(disposition)
        && (entry.verdict === 'passed' || entry.passed === true);
      if (!isOptional && !isPassed) {
        return { ok: false, reason: 'results_incomplete_or_failed' };
      }
      if (isPassed) {
        passedCount += 1;
        if (reqId) passedReqIds.add(reqId);
      }
    }
    if (passedCount === 0) return { ok: false, reason: 'results_incomplete_or_failed' };
    if (requirementsInfo && !requirementsInfo.requiredIds.every(id => passedReqIds.has(id))) {
      return { ok: false, reason: 'results_incomplete_or_failed' };
    }
    return { ok: true, reason: 'requirements_results_passed' };
  }

  // Format B: skill-family-test run receipt ({ items: [...] })
  if (Array.isArray(doc.items)) {
    if (doc.items.length === 0) return { ok: false, reason: 'items_not_all_passed' };
    if (typeof doc.overallStatus === 'string' && !ALLOWED_SFT_OVERALL_STATUSES.has(doc.overallStatus)) {
      return { ok: false, reason: 'disallowed_overall_status' };
    }
    if (doc.overallStatus === undefined && doc.ok !== true) {
      return { ok: false, reason: 'missing_overall_status' };
    }
    if (doc.summary && (Number(doc.summary.notExecuted || 0) > 0 || Number(doc.summary.incompleteOrUncovered || 0) > 0)) {
      return { ok: false, reason: 'incomplete_execution' };
    }
    const coveredIds = new Set();
    let passedCount = 0;
    for (const item of doc.items) {
      if (!isPlainObject(item)) return { ok: false, reason: 'items_not_all_passed' };
      if (item.evidence !== undefined) {
        if (!Array.isArray(item.evidence)) return { ok: false, reason: 'invalid_evidence_list' };
        for (const ev of item.evidence) {
          if (!(await verifyDigestRefContained(targetRepoReal, ev))) {
            return { ok: false, reason: 'evidence_digest_mismatch' };
          }
        }
      }
      const reqId = typeof item.requirementId === 'string' ? item.requirementId : '';
      const itemId = typeof item.id === 'string' ? item.id : '';
      const isOptional = item.optional === true || (reqId !== '' && Boolean(requirementsInfo?.optionalIds.has(reqId)));
      const disposition = typeof item.disposition === 'string' ? item.disposition : '';
      const isPassed = PASSING_EXECUTION_DISPOSITIONS.has(disposition)
        && (item.verdict === 'passed' || item.passed === true);
      if (!isOptional && !isPassed) {
        return { ok: false, reason: 'items_not_all_passed' };
      }
      if (isPassed) {
        passedCount += 1;
        if (reqId) coveredIds.add(reqId);
        if (itemId) coveredIds.add(itemId);
      }
    }
    if (passedCount === 0) return { ok: false, reason: 'items_not_all_passed' };
    if (requirementsInfo && !requirementsInfo.requiredIds.every(id => coveredIds.has(id))) {
      return { ok: false, reason: 'missing_required_coverage' };
    }
    return { ok: true, reason: 'sft_run_receipt_passed' };
  }

  if (
    (!requirementsInfo || requirementsInfo.requiredIds.length === 0)
    && (doc.ok === true || doc.valid === true || doc.status === 'passed' || doc.overallStatus === 'passed' || doc.decision === 'PASS')
  ) {
    return { ok: true, reason: 'direct_receipt_passed' };
  }

  return { ok: false, reason: 'unrecognized_receipt_format' };
}

function createEmptyReceiptCoverage() {
  return {
    hasRequirementMapping: false,
    mappedIds: [],
    passedIds: [],
    failedIds: [],
    notExecutedIds: [],
    requiredIds: [],
  };
}

function addCoverageId(list, value) {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (id && !list.includes(id)) list.push(id);
}

function mergeReceiptDocCoverage(coverage, rawDoc, requirementsInfo) {
  let doc = rawDoc;
  if (Array.isArray(doc) && doc.length > 0) {
    doc = doc[doc.length - 1];
  } else if (isPlainObject(doc) && Array.isArray(doc.runs) && doc.runs.length > 0) {
    doc = doc.runs[doc.runs.length - 1];
  }
  if (!isPlainObject(doc)) return;
  if (Array.isArray(doc.failedIds)) doc.failedIds.forEach(v => addCoverageId(coverage.failedIds, v));
  if (Array.isArray(doc.notExecutedIds)) doc.notExecutedIds.forEach(v => addCoverageId(coverage.notExecutedIds, v));
  if (Array.isArray(doc.openIds)) doc.openIds.forEach(v => addCoverageId(coverage.failedIds, v));

  if (Array.isArray(doc.results)) {
    coverage.hasRequirementMapping = true;
    for (const entry of doc.results) {
      if (!isPlainObject(entry)) continue;
      const id = entry.requirementId || entry.id;
      const disposition = String(entry.disposition || '').trim().toLowerCase();
      const passed = PASSING_EXECUTION_DISPOSITIONS.has(disposition)
        && (entry.verdict === 'passed' || entry.passed === true);
      if (id) addCoverageId(coverage.mappedIds, id);
      if (passed) {
        if (id) addCoverageId(coverage.passedIds, id);
      } else if (disposition === 'not-executed' || disposition === 'not_executed' || disposition === 'skipped') {
        if (id) addCoverageId(coverage.notExecutedIds, id);
      } else if (id) {
        addCoverageId(coverage.failedIds, id);
      }
    }
  }
  if (Array.isArray(doc.items)) {
    for (const entry of doc.items) {
      if (!isPlainObject(entry)) continue;
      const hasReqId = typeof entry.requirementId === 'string' && entry.requirementId.trim() !== '';
      if (hasReqId) coverage.hasRequirementMapping = true;
      const id = hasReqId ? entry.requirementId : entry.id;
      const disposition = String(entry.disposition || '').trim().toLowerCase();
      const passed = (PASSING_EXECUTION_DISPOSITIONS.has(disposition)
        && (entry.verdict === 'passed' || entry.passed === true))
        || entry.status === 'passed' || entry.passed === true || entry.verdict === 'passed';
      if (hasReqId && id) addCoverageId(coverage.mappedIds, id);
      if (!id) continue;
      if (passed) addCoverageId(coverage.passedIds, id);
      else if (disposition === 'not-executed' || disposition === 'not_executed' || disposition === 'skipped' || entry.status === 'not_executed') {
        addCoverageId(coverage.notExecutedIds, id);
      } else {
        addCoverageId(coverage.failedIds, id);
      }
    }
  }
  if (requirementsInfo && Array.isArray(requirementsInfo.requiredIds) && requirementsInfo.requiredIds.length > 0) {
    coverage.hasRequirementMapping = true;
    for (const id of requirementsInfo.requiredIds) {
      addCoverageId(coverage.requiredIds, id);
      addCoverageId(coverage.mappedIds, id);
    }
  }
}

/**
 * 判断实测收据的需求/测试覆盖映射是否显式缺失或失败于某需求闭包。
 */
export function isReceiptCoverageRejectingClosure(coverage, closureIds = []) {
  if (!coverage || typeof coverage !== 'object') return false;
  const ids = new Set(
    (Array.isArray(closureIds) ? closureIds : [])
      .map(x => String(x || '').trim().toLowerCase())
      .filter(Boolean),
  );
  if (ids.size === 0) return false;
  const hitsClosure = list => Array.isArray(list) && list.some(x => ids.has(String(x || '').trim().toLowerCase()));
  if (hitsClosure(coverage.failedIds) || hitsClosure(coverage.notExecutedIds)) return true;
  if (coverage.hasRequirementMapping === true) {
    const mapped = (Array.isArray(coverage.mappedIds) ? coverage.mappedIds : [])
      .map(x => String(x || '').trim().toLowerCase())
      .filter(Boolean);
    const passed = new Set(
      (Array.isArray(coverage.passedIds) ? coverage.passedIds : [])
        .map(x => String(x || '').trim().toLowerCase())
        .filter(Boolean),
    );
    const covered = mapped.some(id => ids.has(id) && passed.has(id));
    if (!covered) return true;
  }
  return false;
}

export async function inspectDownstreamExecutionReceipt(targetRepoReal) {
  let reqRelPath = '.release-skill/testing/requirements.json';
  let resultRelPath = '.runs/release-testing/results.json';

  const releaseCfg = await inspectContainedFile(targetRepoReal, '.release-skill/project.yaml');
  if (releaseCfg.status === 'unsafe') {
    return { passed: false, receiptPath: '.release-skill/project.yaml', reason: 'unsafe_project_yaml' };
  }
  if (releaseCfg.status === 'ok') {
    try {
      const loadedYaml = parseYaml(releaseCfg.bytes.toString('utf8'));
      if (isPlainObject(loadedYaml) && isPlainObject(loadedYaml.testIntake)) {
        if (typeof loadedYaml.testIntake.requirementsFile === 'string' && loadedYaml.testIntake.requirementsFile.trim()) {
          reqRelPath = loadedYaml.testIntake.requirementsFile.trim();
        }
        if (typeof loadedYaml.testIntake.resultFile === 'string' && loadedYaml.testIntake.resultFile.trim()) {
          resultRelPath = loadedYaml.testIntake.resultFile.trim();
        }
      }
    } catch {
      return { passed: false, receiptPath: '.release-skill/project.yaml', reason: 'invalid_project_yaml' };
    }
  }

  let requirementsInfo = null;
  const reqFile = await inspectContainedFile(targetRepoReal, reqRelPath);
  if (reqFile.status === 'unsafe') {
    return { passed: false, receiptPath: reqRelPath, reason: 'unsafe_requirements_file' };
  }
  if (reqFile.status === 'ok') {
    let reqParsed;
    try {
      reqParsed = JSON.parse(reqFile.bytes.toString('utf8'));
    } catch {
      return { passed: false, receiptPath: reqRelPath, reason: 'invalid_requirements_manifest' };
    }
    if (!isPlainObject(reqParsed) || !Array.isArray(reqParsed.requirements) || reqParsed.requirements.length === 0) {
      return { passed: false, receiptPath: reqRelPath, reason: 'invalid_requirements_manifest' };
    }
    const requiredIds = [];
    const optionalIds = new Set();
    for (const entry of reqParsed.requirements) {
      if (!isPlainObject(entry) || typeof entry.id !== 'string' || !entry.id.trim()) {
        return { passed: false, receiptPath: reqRelPath, reason: 'invalid_requirements_manifest' };
      }
      for (const field of ['source', 'criterion']) {
        if (entry[field] !== undefined && !(await verifyDigestRefContained(targetRepoReal, entry[field]))) {
          return { passed: false, receiptPath: reqRelPath, reason: 'requirements_ref_digest_mismatch' };
        }
      }
      const id = entry.id.trim();
      if (entry.optional === true) optionalIds.add(id);
      else requiredIds.push(id);
    }
    requirementsInfo = {
      rawSha256: createHash('sha256').update(reqFile.bytes).digest('hex'),
      requiredIds,
      optionalIds,
    };
  }

  const primaryCandidates = Array.from(new Set([resultRelPath, 'artifacts/tests/sft-runs.json']));
  const foundReceipts = [];
  for (const rel of primaryCandidates) {
    const candidate = await inspectContainedFile(targetRepoReal, rel);
    if (candidate.status === 'unsafe') {
      return { passed: false, receiptPath: rel, reason: 'unsafe_receipt_file' };
    }
    if (candidate.status === 'ok') {
      try {
        foundReceipts.push({ relPath: candidate.relPath, json: JSON.parse(candidate.bytes.toString('utf8')) });
      } catch {
        return { passed: false, receiptPath: rel, reason: 'invalid_receipt_json' };
      }
    }
  }

  if (foundReceipts.length === 0) {
    for (const rel of LEGACY_EXECUTION_RECEIPT_CANDIDATES) {
      const candidate = await inspectContainedFile(targetRepoReal, rel);
      if (candidate.status === 'unsafe') {
        return { passed: false, receiptPath: rel, reason: 'unsafe_receipt_file' };
      }
      if (candidate.status === 'ok') {
        try {
          foundReceipts.push({ relPath: candidate.relPath, json: JSON.parse(candidate.bytes.toString('utf8')) });
        } catch {
          return { passed: false, receiptPath: rel, reason: 'invalid_receipt_json' };
        }
      }
    }
  }

  if (foundReceipts.length === 0) {
    return { passed: false, receiptPath: null, reason: 'no_execution_receipt' };
  }

  let lastReason = 'sft_run_receipt_passed';
  const coverage = createEmptyReceiptCoverage();
  for (const item of foundReceipts) {
    const evalRes = await evaluateSingleExecutionReceipt(targetRepoReal, item.json, requirementsInfo);
    if (!evalRes.ok) {
      return { passed: false, receiptPath: item.relPath, reason: evalRes.reason };
    }
    lastReason = evalRes.reason;
    mergeReceiptDocCoverage(coverage, item.json, requirementsInfo);
  }

  const preferred = foundReceipts.find(r => r.relPath === 'artifacts/tests/sft-runs.json') || foundReceipts[0];
  return { passed: true, receiptPath: preferred.relPath, reason: lastReason, coverage };
}

/**
 * 在单次锁检查调用周期内对文件路径的 SHA-256 摘要做局部记忆化，避免数千条锁重复读盘。
 */
function createCallScopedSha256Cache(repoReal) {
  const cache = new Map();
  return async rel => {
    if (!cache.has(rel)) cache.set(rel, await sha256FilePrefixed(repoReal, rel));
    return cache.get(rel);
  };
}

export async function inspectDownstreamLockFreshness(targetRepoReal, verifiedReceiptPath = null) {
  if (verifiedReceiptPath) {
    const recJson = await readJsonContainedSafe(targetRepoReal, verifiedReceiptPath);
    if (isValidReceiptPayload(recJson)) {
      return {
        fresh: true,
        hasCodeLocks: true,
        hasFreshImplements: true,
        hasFreshVerifies: true,
        executionVerified: true,
        receiptPath: verifiedReceiptPath,
        lockTier: 'verified_satisfied',
        mode: 'receipt',
        issueCount: 0,
      };
    }
    return {
      fresh: false,
      hasCodeLocks: false,
      hasFreshImplements: false,
      hasFreshVerifies: false,
      executionVerified: false,
      receiptPath: verifiedReceiptPath,
      lockTier: 'in_progress',
      mode: 'receipt_invalid',
      issueCount: 1,
    };
  }
  const lockJson = await readJsonContainedSafe(targetRepoReal, VERSION_LOCK_PATH);
  if (!lockJson) {
    return {
      fresh: false,
      hasCodeLocks: false,
      hasFreshImplements: false,
      hasFreshVerifies: false,
      executionVerified: false,
      receiptPath: null,
      lockTier: 'in_progress',
      mode: 'missing_lock_file',
      issueCount: 1,
    };
  }
  const locks = Array.isArray(lockJson.locks) ? lockJson.locks : [];
  if (locks.length === 0) {
    return {
      fresh: false,
      hasCodeLocks: false,
      hasFreshImplements: false,
      hasFreshVerifies: false,
      executionVerified: false,
      receiptPath: null,
      lockTier: 'in_progress',
      mode: 'empty_code_locks',
      issueCount: 1,
    };
  }
  const getCachedSha256 = createCallScopedSha256Cache(targetRepoReal);
  const hasValidHashRef = ref => Boolean(
    ref && typeof ref === 'object'
    && typeof ref.path === 'string' && ref.path.trim()
    && typeof ref.contentHash === 'string' && ref.contentHash.trim(),
  );
  const verifyHashRef = async ref => {
    if (!hasValidHashRef(ref)) return false;
    const h = await getCachedSha256(ref.path);
    return h === ref.contentHash;
  };
  let staleCount = 0;
  let hasFreshImplements = false;
  let hasFreshVerifies = false;
  for (const lk of locks) {
    if (!lk || typeof lk !== 'object') {
      staleCount += 1;
      continue;
    }
    if (!(await verifyHashRef(lk.artifact)) || !(await verifyHashRef(lk.source))) {
      staleCount += 1;
      continue;
    }
    if (lk.verifiedBy !== undefined && !Array.isArray(lk.verifiedBy)) {
      staleCount += 1;
      continue;
    }
    const verifiedBy = Array.isArray(lk.verifiedBy) ? lk.verifiedBy : [];
    let verifiedByAllFresh = true;
    for (const vb of verifiedBy) {
      if (!(await verifyHashRef(vb))) {
        verifiedByAllFresh = false;
        break;
      }
    }
    if (!verifiedByAllFresh) {
      staleCount += 1;
      continue;
    }
    if (lk.kind === 'implements') {
      hasFreshImplements = true;
      if (verifiedBy.length > 0) hasFreshVerifies = true;
    } else if (lk.kind === 'verifies') {
      hasFreshVerifies = true;
    } else {
      staleCount += 1;
    }
  }
  const hasCodeLocks = hasFreshImplements && hasFreshVerifies;
  const fresh = staleCount === 0 && hasCodeLocks;
  const missingKinds = (hasFreshImplements ? 0 : 1) + (hasFreshVerifies ? 0 : 1);
  const execReceipt = fresh ? await inspectDownstreamExecutionReceipt(targetRepoReal) : { passed: false, receiptPath: null };
  const executionVerified = Boolean(fresh && execReceipt.passed);
  const lockTier = !fresh ? 'in_progress' : (executionVerified ? 'verified_satisfied' : 'traceability_locked');
  return {
    fresh,
    hasCodeLocks,
    hasFreshImplements,
    hasFreshVerifies,
    executionVerified,
    receiptPath: execReceipt.receiptPath,
    lockTier,
    mode: !hasCodeLocks ? 'incomplete_code_locks' : (executionVerified ? 'code_locks_and_receipt' : 'code_locks'),
    issueCount: staleCount + missingKinds,
  };
}

function normalizeLockRelPath(value) {
  return String(value ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
}

/**
 * 按单条需求及其已审定下游节点闭包，核验版本锁中归属该闭包的 fresh implements + verifies 双锁。
 */
export async function inspectRequirementClosureLocks(targetRepoReal, closureSpecs = []) {
  const result = {};
  const specs = Array.isArray(closureSpecs) ? closureSpecs.filter(s => s && s.reqId) : [];
  for (const spec of specs) {
    result[spec.reqId] = {
      reqId: spec.reqId,
      hasFreshImplements: false,
      hasFreshVerifies: false,
      hasFreshDualLocks: false,
      freshLockCount: 0,
      staleLockCount: 0,
      matchedLockCount: 0,
    };
  }
  if (specs.length === 0) return result;
  const lockJson = await readJsonContainedSafe(targetRepoReal, VERSION_LOCK_PATH);
  const locks = Array.isArray(lockJson?.locks) ? lockJson.locks : [];
  if (locks.length === 0) return result;

  const normalizedSpecs = specs.map(spec => {
    const ids = new Set();
    const addId = value => {
      const raw = String(value ?? '').trim().toLowerCase();
      if (!raw) return;
      ids.add(raw);
      if (raw.includes(':')) {
        const tail = raw.split(':').pop();
        if (tail) ids.add(tail);
      }
    };
    for (const value of (Array.isArray(spec.nodeIds) ? spec.nodeIds : [])) addId(value);
    const paths = new Set();
    for (const value of (Array.isArray(spec.nodePaths) ? spec.nodePaths : [])) {
      const clean = normalizeLockRelPath(value);
      if (clean) paths.add(clean);
    }
    return { reqId: spec.reqId, ids, paths };
  });

  const matchClosures = lk => {
    const candidateIds = [];
    const candidatePaths = [];
    const artifact = lk?.artifact && typeof lk.artifact === 'object' ? lk.artifact : null;
    if (artifact) {
      if (typeof artifact.id === 'string' && artifact.id.trim()) candidateIds.push(artifact.id.trim());
      if (typeof artifact.path === 'string' && artifact.path.trim()) candidatePaths.push(artifact.path.trim());
    }
    if (typeof lk?.edgeId === 'string') {
      const m = /#(?:implements|verifies)#(.+)$/.exec(lk.edgeId);
      if (m) {
        const token = m[1].trim();
        candidateIds.push(token);
        if (token.includes(':')) {
          const tail = token.split(':').pop();
          if (tail) candidateIds.push(tail);
        }
      }
    }
    const matched = [];
    for (const spec of normalizedSpecs) {
      const idHit = candidateIds.some(x => spec.ids.has(x.toLowerCase()));
      const pathHit = candidatePaths.some(x => spec.paths.has(normalizeLockRelPath(x)));
      if (idHit || pathHit) matched.push(spec);
    }
    return matched;
  };

  const getCachedSha256 = createCallScopedSha256Cache(targetRepoReal);
  const verifyHashRef = async ref => {
    if (
      !ref || typeof ref !== 'object'
      || typeof ref.path !== 'string' || !ref.path.trim()
      || typeof ref.contentHash !== 'string' || !ref.contentHash.trim()
    ) {
      return false;
    }
    const actual = await getCachedSha256(ref.path);
    return actual === ref.contentHash;
  };

  for (const lk of locks) {
    if (!lk || typeof lk !== 'object') continue;
    const matched = matchClosures(lk);
    if (matched.length === 0) continue;
    const kind = String(lk.kind || lk.edgeType || '').trim().toLowerCase();
    if (kind !== 'implements' && kind !== 'verifies') continue;
    let fresh = await verifyHashRef(lk.artifact) && await verifyHashRef(lk.source);
    if (fresh && Array.isArray(lk.verifiedBy)) {
      for (const vb of lk.verifiedBy) {
        if (!(await verifyHashRef(vb))) {
          fresh = false;
          break;
        }
      }
    }
    for (const spec of matched) {
      const info = result[spec.reqId];
      if (!info) continue;
      info.matchedLockCount += 1;
      if (!fresh) {
        info.staleLockCount += 1;
        continue;
      }
      info.freshLockCount += 1;
      if (kind === 'implements') {
        info.hasFreshImplements = true;
        if (Array.isArray(lk.verifiedBy) && lk.verifiedBy.length > 0) info.hasFreshVerifies = true;
      } else {
        info.hasFreshVerifies = true;
      }
    }
  }
  for (const info of Object.values(result)) {
    info.hasFreshDualLocks = Boolean(info.hasFreshImplements && info.hasFreshVerifies);
  }
  return result;
}

export async function inspectInternalCodeLocks(repoReal) {
  let implSurface = { entryGlobs: [], excludeGlobs: ['**/*.test.*', '**/dist/**'], requireCodeLocks: false };
  try {
    const rawYaml = await readFileContained(repoReal, 'artifact-graph.config.yaml', { encoding: 'utf8' });
    const parsed = parseYaml(rawYaml);
    if (parsed?.implementationSurface && typeof parsed.implementationSurface === 'object') {
      const cfg = parsed.implementationSurface;
      implSurface = {
        entryGlobs: Array.isArray(cfg.entryGlobs) ? cfg.entryGlobs.map(String) : [],
        excludeGlobs: Array.isArray(cfg.excludeGlobs) ? cfg.excludeGlobs.map(String) : ['**/*.test.*', '**/dist/**'],
        requireCodeLocks: Boolean(cfg.requireCodeLocks),
      };
    }
  } catch {}

  const lockJson = await readJsonContainedSafe(repoReal, VERSION_LOCK_PATH);
  const locks = Array.isArray(lockJson?.locks) ? lockJson.locks : [];
  const relLocks = Array.isArray(lockJson?.artifactRelations) ? lockJson.artifactRelations : [];

  const claimedSources = new Set();
  const implementsLocks = [];
  const verifiesLocks = [];
  const drifts = [];

  const getCachedSha256 = createCallScopedSha256Cache(repoReal);
  for (const lk of locks) {
    if (lk?.source?.path) claimedSources.add(lk.source.path);
    for (const vb of lk?.verifiedBy ?? []) {
      if (vb?.path) claimedSources.add(vb.path);
    }
    if (lk?.kind === 'verifies') verifiesLocks.push(lk);
    else implementsLocks.push(lk);

    if (lk?.artifact?.path && lk?.artifact?.contentHash) {
      const cur = await getCachedSha256(lk.artifact.path);
      if (cur !== lk.artifact.contentHash) {
        drifts.push({ code: 'artifact_changed', path: lk.artifact.path, edgeId: lk.edgeId });
      }
    }
    if (lk?.source?.path && lk?.source?.contentHash) {
      const cur = await getCachedSha256(lk.source.path);
      if (cur !== lk.source.contentHash) {
        drifts.push({ code: 'source_changed', path: lk.source.path, edgeId: lk.edgeId });
      }
    }
  }

  let matchedEntries = [];
  let unclaimedEntries = [];
  if (implSurface.entryGlobs.length > 0) {
    const incRes = implSurface.entryGlobs.map(globToRegExp);
    const excRes = implSurface.excludeGlobs.map(globToRegExp);
    const allFiles = await listRepoFiles(repoReal);
    matchedEntries = allFiles.filter(f => incRes.some(r => r.test(f)) && !excRes.some(r => r.test(f)));
    unclaimedEntries = matchedEntries.filter(f => !claimedSources.has(f));
  }

  const briefCache = new Map();
  const unclaimedEntryDetails = [];
  for (const rel of unclaimedEntries) {
    const brief = await resolveEntityBriefContained(repoReal, rel, { defaultTypeLabel: '源码入口' }, briefCache);
    unclaimedEntryDetails.push({
      path: rel,
      code: '',
      rawCode: basename(rel),
      title: sanitizePublicText(brief.title || basename(rel)),
      summary: brief.summary.startsWith('查看')
        ? '属于实现边界清单内的受管源码入口，当前尚未建立版本锁绑定。'
        : brief.summary,
      typeLabel: '待绑定源码入口',
    });
  }
  const driftDetails = [];
  for (const d of drifts) {
    const brief = await resolveEntityBriefContained(repoReal, d.path, { defaultTypeLabel: d.code === 'artifact_changed' ? '受管制品' : '源码实现' }, briefCache);
    driftDetails.push({
      ...d,
      code: '',
      driftKind: d.code,
      title: sanitizePublicText(brief.title || basename(String(d.path || ''))),
      summary: brief.summary,
      typeLabel: d.code === 'artifact_changed' ? '文档内容已更新' : '实现代码已更新',
    });
  }

  const missingRequiredCodeLocks = implSurface.requireCodeLocks && locks.length === 0;
  const healthy = !missingRequiredCodeLocks && unclaimedEntries.length === 0 && drifts.length === 0;

  return {
    lockPresent: Boolean(lockJson),
    requireCodeLocks: implSurface.requireCodeLocks,
    entryGlobsCount: implSurface.entryGlobs.length,
    matchedEntriesCount: matchedEntries.length,
    totalCodeLocks: locks.length,
    implementsCount: implementsLocks.length,
    verifiesCount: verifiesLocks.length,
    relationLocksCount: relLocks.length,
    unclaimedEntries,
    unclaimedEntryDetails,
    drifts,
    driftDetails,
    missingRequiredCodeLocks,
    healthy,
  };
}
