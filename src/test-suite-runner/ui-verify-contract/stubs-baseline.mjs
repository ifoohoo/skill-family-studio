// @requirement REQ-STUDIO-033
// @design design-studio-ui-architecture
// @spec SPEC-STUDIO-UI-UX-CLOSED-LOOP-PHASE1B-20261223
// 两类仓外审批存根按 kind 校验、基线文档工具与验证输入摘要。

import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  APPROVAL_STUB_FIELDS,
  APPROVAL_STUB_REL_PATHS,
  BASELINE_FINAL_SIGNOFF_STUB_KIND,
  OPTIONAL_APPROVAL_STUB_FIELDS,
  normalizeApprovalReason,
  BOOTSTRAP_MARKER,
  CONTRACT_DIGEST_KEYS,
  CONTRACT_RELAXATION_STUB_KIND,
  NOT_APPLICABLE,
  canonicalBaselineHash,
  canonicalJson,
  digestCanonical,
  isHex64,
  isNonEmptyString,
  isPlainObject,
  normalizeHex,
} from './shared.mjs';

// ---------------------------------------------------------------------------
// 4. 审批存根校验与基线文档工具
// ---------------------------------------------------------------------------

export function validateContractDigests(contractDigests, label = 'contractDigests') {
  const failures = [];
  if (!isPlainObject(contractDigests)) return [`${label}_invalid`];
  const keys = Object.keys(contractDigests);
  for (const key of CONTRACT_DIGEST_KEYS) {
    if (!isHex64(contractDigests[key])) failures.push(`${label}_${key}_invalid`);
  }
  for (const key of keys) {
    if (!CONTRACT_DIGEST_KEYS.includes(key)) failures.push(`${label}_unknown_key:${key}`);
  }
  return failures;
}

function digestMatches(actual, expected) {
  if (expected === undefined || expected === null) return true;
  if (typeof actual === 'string' && typeof expected === 'string') {
    const a = actual.trim().toLowerCase();
    const b = expected.trim().toLowerCase();
    if (isHex64(a) && isHex64(b)) return a === b;
    return actual === expected;
  }
  return canonicalJson(actual) === canonicalJson(expected);
}

export function validateApprovalStub(stub, expectations = {}) {
  const failures = [];
  if (!isPlainObject(stub)) return { ok: false, failures: ['approval_stub_not_object'] };
  const expectedKind = expectations.kind || null;
  for (const field of APPROVAL_STUB_FIELDS) {
    if (!Object.hasOwn(stub, field)) failures.push(`approval_stub_missing_${field}`);
  }
  for (const key of Object.keys(stub)) {
    if (!APPROVAL_STUB_FIELDS.includes(key) && !OPTIONAL_APPROVAL_STUB_FIELDS.includes(key)) {
      failures.push(`approval_stub_unknown_field:${key}`);
    }
  }
  if (Object.hasOwn(stub, 'reason')) {
    const reasonCheck = normalizeApprovalReason(stub.reason);
    if (!reasonCheck.ok) failures.push(`approval_stub_${reasonCheck.code}`);
  }
  const kind = stub.kind;
  if (kind !== CONTRACT_RELAXATION_STUB_KIND && kind !== BASELINE_FINAL_SIGNOFF_STUB_KIND) {
    failures.push('approval_stub_kind_invalid');
  }
  if (expectedKind && kind !== expectedKind) failures.push('approval_stub_kind_mismatch');

  const head = stub.headBaselineDigest;
  if (!(head === BOOTSTRAP_MARKER || isHex64(head))) failures.push('approval_stub_head_baseline_digest_invalid');
  if (!digestMatches(head, expectations.headBaselineDigest)) failures.push('approval_stub_head_baseline_digest_mismatch');

  if (!isHex64(stub.designSourceSha256)) failures.push('approval_stub_design_source_sha256_invalid');
  if (!digestMatches(stub.designSourceSha256, expectations.designSourceSha256)) failures.push('approval_stub_design_source_sha256_mismatch');

  if (!isHex64(stub.gateCodeDigest)) failures.push('approval_stub_gate_code_digest_invalid');
  if (!digestMatches(stub.gateCodeDigest, expectations.gateCodeDigest)) failures.push('approval_stub_gate_code_digest_mismatch');

  const contractDigestFailures = validateContractDigests(stub.contractDigests);
  failures.push(...contractDigestFailures);
  if (expectations.contractDigests && !contractDigestFailures.length) {
    if (canonicalJson(stub.contractDigests) !== canonicalJson(expectations.contractDigests)) {
      failures.push('approval_stub_contract_digests_mismatch');
    }
  }

  if (kind === CONTRACT_RELAXATION_STUB_KIND) {
    if (stub.candidateBaselineSignoffDigest !== NOT_APPLICABLE) failures.push('approval_stub_candidate_digest_must_be_not_applicable');
    if (stub.verifyInputsDigest !== NOT_APPLICABLE) failures.push('approval_stub_verify_inputs_digest_must_be_not_applicable');
    if (!isHex64(stub.relaxationDiffDigest)) failures.push('approval_stub_relaxation_diff_digest_invalid');
  } else if (kind === BASELINE_FINAL_SIGNOFF_STUB_KIND) {
    if (!isHex64(stub.candidateBaselineSignoffDigest)) failures.push('approval_stub_candidate_digest_invalid');
    if (!isHex64(stub.verifyInputsDigest)) failures.push('approval_stub_verify_inputs_digest_invalid');
    if (!(stub.relaxationDiffDigest === NOT_APPLICABLE || isHex64(stub.relaxationDiffDigest))) {
      failures.push('approval_stub_relaxation_diff_digest_invalid');
    }
  }
  if (!digestMatches(stub.candidateBaselineSignoffDigest, expectations.candidateBaselineSignoffDigest)) {
    failures.push('approval_stub_candidate_digest_mismatch');
  }
  if (!digestMatches(stub.relaxationDiffDigest, expectations.relaxationDiffDigest)) {
    failures.push('approval_stub_relaxation_diff_digest_mismatch');
  }
  if (!digestMatches(stub.verifyInputsDigest, expectations.verifyInputsDigest)) {
    failures.push('approval_stub_verify_inputs_digest_mismatch');
  }
  if (!isNonEmptyString(stub.approvedAt) || Number.isNaN(Date.parse(stub.approvedAt))) {
    failures.push('approval_stub_approved_at_invalid');
  }
  if (!isNonEmptyString(stub.csrfNonceId)) failures.push('approval_stub_csrf_nonce_invalid');
  return { ok: failures.length === 0, failures: [...new Set(failures)] };
}

export function approvalStubAbsPath(runtimeDir, kind) {
  const rel = APPROVAL_STUB_REL_PATHS[kind];
  if (!rel) throw new Error(`未知审批存根类型：${kind}`);
  return path.resolve(String(runtimeDir || '.'), ...rel.split('/'));
}

export async function readApprovalStub(runtimeDir, kind) {
  const absPath = approvalStubAbsPath(runtimeDir, kind);
  let stat;
  try {
    stat = await lstat(absPath);
  } catch {
    return { exists: false, ok: false, stub: null, path: absPath, failures: ['approval_stub_missing'] };
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return { exists: true, ok: false, stub: null, path: absPath, failures: ['approval_stub_unsafe_file'] };
  }
  let stub;
  try {
    stub = JSON.parse(await readFile(absPath, 'utf8'));
  } catch {
    return { exists: true, ok: false, stub: null, path: absPath, failures: ['approval_stub_invalid_json'] };
  }
  const validation = validateApprovalStub(stub, { kind });
  return { exists: true, ok: validation.ok, stub, path: absPath, failures: validation.failures };
}

function summarizeApprovalStubRead(kind, readResult) {
  const stub = readResult.stub;
  return {
    kind,
    present: readResult.exists === true,
    valid: readResult.ok === true,
    failures: readResult.failures || [],
    approvedAt: stub?.approvedAt ?? null,
    headBaselineDigest: stub?.headBaselineDigest ?? null,
    candidateBaselineSignoffDigest: stub?.candidateBaselineSignoffDigest ?? null,
    designSourceSha256: stub?.designSourceSha256 ?? null,
    gateCodeDigest: stub?.gateCodeDigest ?? null,
    contractDigests: stub?.contractDigests ?? null,
    relaxationDiffDigest: stub?.relaxationDiffDigest ?? null,
    verifyInputsDigest: stub?.verifyInputsDigest ?? null,
    csrfNonceId: stub?.csrfNonceId ?? null,
    reason: typeof stub?.reason === 'string' && stub.reason.trim() ? stub.reason : null,
  };
}

export async function readUiVerifyApprovalsSummary(runtimeDir) {
  const [relaxation, signoff] = await Promise.all([
    readApprovalStub(runtimeDir, CONTRACT_RELAXATION_STUB_KIND),
    readApprovalStub(runtimeDir, BASELINE_FINAL_SIGNOFF_STUB_KIND),
  ]);
  return {
    contractRelaxationApproval: summarizeApprovalStubRead(CONTRACT_RELAXATION_STUB_KIND, relaxation),
    baselineFinalSignoff: summarizeApprovalStubRead(BASELINE_FINAL_SIGNOFF_STUB_KIND, signoff),
  };
}

export function validateBaselineDocument(doc) {
  const failures = [];
  if (!isPlainObject(doc)) return { ok: false, failures: ['baseline_not_object'] };
  const requiredArrays = ['entropy_variant_registry', 'ui_capacity_contract', 'exemptions', 'active_probe_rules'];
  for (const key of requiredArrays) {
    if (!Array.isArray(doc[key])) failures.push(`baseline_${key}_invalid`);
  }
  if (!isHex64(doc.gateCodeDigest)) failures.push('baseline_gate_code_digest_invalid');
  if (!isPlainObject(doc.stableFramePixelHashes)) {
    failures.push('baseline_stable_frame_pixel_hashes_invalid');
  } else {
    for (const [stateId, digest] of Object.entries(doc.stableFramePixelHashes)) {
      if (!stateId || !isHex64(digest)) failures.push(`baseline_stable_frame_hash_invalid:${stateId}`);
    }
  }
  if (!(doc.previousBaselineDigest === NOT_APPLICABLE || isHex64(doc.previousBaselineDigest))) {
    failures.push('baseline_previous_digest_invalid');
  }
  if (!isHex64(doc.baselineSignoffDigest)) failures.push('baseline_signoff_digest_invalid');
  if (isHex64(doc.baselineSignoffDigest)) {
    try {
      if (canonicalBaselineHash(doc) !== normalizeHex(doc.baselineSignoffDigest)) {
        failures.push('baseline_signoff_digest_mismatch');
      }
    } catch {
      failures.push('baseline_hash_invalid');
    }
  }
  if (doc.schemaVersion !== undefined && doc.schemaVersion !== 1) failures.push('baseline_schema_version_unsupported');
  if (doc.kind !== undefined && doc.kind !== 'studio.ui-verify-baseline') failures.push('baseline_kind_invalid');
  return { ok: failures.length === 0, failures };
}

export function buildCandidateBaselinePayload({
  contract,
  gateCodeDigest,
  stableFramePixelHashes = {},
  previousBaselineDigest = NOT_APPLICABLE,
} = {}) {
  const normalizedFrames = {};
  for (const stateId of Object.keys(stableFramePixelHashes || {}).sort()) {
    const value = normalizeHex(stableFramePixelHashes[stateId]);
    if (!stateId || !isHex64(value)) throw new Error(`稳定帧像素哈希非法：${stateId}`);
    normalizedFrames[stateId] = value;
  }
  const c = contract || {};
  return {
    schemaVersion: 1,
    kind: 'studio.ui-verify-baseline',
    entropy_variant_registry: Array.isArray(c.entropyVariantRegistry) ? c.entropyVariantRegistry : [],
    ui_capacity_contract: Array.isArray(c.uiCapacityContract) ? c.uiCapacityContract : [],
    exemptions: Array.isArray(c.exemptions) ? c.exemptions : [],
    active_probe_rules: Array.isArray(c.activeProbeRules) ? c.activeProbeRules : [],
    gateCodeDigest: normalizeHex(gateCodeDigest),
    stableFramePixelHashes: normalizedFrames,
    previousBaselineDigest: previousBaselineDigest === NOT_APPLICABLE ? NOT_APPLICABLE : normalizeHex(previousBaselineDigest),
  };
}

export function finalizeBaselineDocument(candidatePayload) {
  const hash = canonicalBaselineHash(candidatePayload);
  return { ...candidatePayload, baselineSignoffDigest: hash };
}

export function computeVerifyInputsDigest(verifyInputs) {
  if (!isPlainObject(verifyInputs)) throw new Error('visual-verify-inputs 必须为普通对象。');
  const stripped = { ...verifyInputs };
  delete stripped.verifyInputsDigest;
  return digestCanonical(stripped);
}

function readExpectedField(expected, field) {
  if (!isPlainObject(expected)) return undefined;
  if (Object.hasOwn(expected, field) && expected[field] !== undefined) return expected[field];
  const cap = `${field[0].toUpperCase()}${field.slice(1)}`;
  const prefixed = `expected${cap}`;
  if (Object.hasOwn(expected, prefixed) && expected[prefixed] !== undefined) return expected[prefixed];
  const snake = field.replace(/[A-Z]/g, ch => `_${ch.toLowerCase()}`);
  if (Object.hasOwn(expected, snake) && expected[snake] !== undefined) return expected[snake];
  const prefixedSnake = `expected_${snake}`;
  if (Object.hasOwn(expected, prefixedSnake) && expected[prefixedSnake] !== undefined) return expected[prefixedSnake];
  return undefined;
}

export function collectExpectedMismatches(expectedFields, expected) {
  const mismatches = [];
  for (const [field, actual] of Object.entries(expectedFields)) {
    const supplied = readExpectedField(expected, field);
    if (supplied === undefined) continue;
    if (!digestMatches(actual, supplied)) mismatches.push(`expected_${field}_mismatch`);
  }
  return mismatches;
}
