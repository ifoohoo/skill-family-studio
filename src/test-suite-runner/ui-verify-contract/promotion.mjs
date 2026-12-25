// @requirement REQ-STUDIO-033
// @design design-studio-ui-architecture
// @spec SPEC-STUDIO-UI-UX-CLOSED-LOOP-PHASE1B-20261223
// 两类受控审批存根写入与基线 B0 / B0->B1 独立重算晋升。

import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  APPROVAL_STUB_REL_PATHS,
  BASELINE_FINAL_SIGNOFF_STUB_KIND,
  BASELINE_REL_PATH,
  BOOTSTRAP_MARKER,
  CONTRACT_DIGEST_KEYS,
  CONTRACT_RELAXATION_STUB_KIND,
  DEFAULT_REPO_ROOT,
  GateError,
  NOT_APPLICABLE,
  VISUAL_SIGNOFF_DIAGNOSTICS_REL_PATH,
  VISUAL_VERIFY_INPUTS_REL_PATH,
  canonicalBaselineHash,
  canonicalJson,
  digestCanonical,
  isHex64,
  isNonEmptyString,
  isPlainObject,
  normalizeApprovalReason,
  normalizeHex,
  throwGate,
} from './shared.mjs';
import {
  approvalStubAbsPath,
  buildCandidateBaselinePayload,
  collectExpectedMismatches,
  computeVerifyInputsDigest,
  finalizeBaselineDocument,
  readApprovalStub,
  validateApprovalStub,
  validateBaselineDocument,
} from './stubs-baseline.mjs';
import { classifyContractTightening, computeContractRelaxationDiff } from './triage.mjs';
import { computeGateCodeDigest, computeGateCodeDigestDetails, isInsideRoot, normalizeRepoRealSync } from './gate-digest.mjs';
import { readDesignSourceSync, readHeadBaselineStateSync } from './git-baseline.mjs';
import { computePathDigest } from '../shared.mjs';

// ---------------------------------------------------------------------------
// 7. 受控存根写入与基线晋升
// ---------------------------------------------------------------------------

async function writeApprovalStubFile(runtimeDir, kind, stub) {
  const validation = validateApprovalStub(stub, { kind });
  if (!validation.ok) {
    throwGate('approval_stub_invalid', `审批存根字段校验失败：${validation.failures.join(', ')}`, {
      statusCode: 400,
      failures: validation.failures,
    });
  }
  const absPath = approvalStubAbsPath(runtimeDir, kind);
  await mkdir(path.dirname(absPath), { recursive: true });
  try {
    const stat = await lstat(absPath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throwGate('approval_stub_unsafe_target', '审批存根目标路径存在符号链接或非实体文件，拒绝写入。', {
        failures: ['approval_stub_unsafe_target'],
      });
    }
  } catch (error) {
    if (error instanceof GateError) throw error;
    if (error?.code !== 'ENOENT') throw error;
  }
  const tmpPath = `${absPath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmpPath, `${JSON.stringify(stub, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
    await rename(tmpPath, absPath);
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw error;
  }
  return absPath;
}

function resolveStoredNonce(csrfNonceId) {
  return isNonEmptyString(csrfNonceId) ? csrfNonceId.trim() : randomUUID();
}

function resolveRepoContainedPath(repoReal, rawPath, defaultRel) {
  const value = isNonEmptyString(rawPath) ? rawPath.trim() : defaultRel;
  const absPath = path.isAbsolute(value)
    ? path.resolve(value)
    : path.resolve(repoReal, ...value.replace(/\\/g, '/').split('/'));
  if (!isInsideRoot(repoReal, absPath)) {
    throwGate('evidence_path_outside_repo', `证据文件路径越出仓库边界：${value}`, {
      failures: ['evidence_path_outside_repo'],
    });
  }
  return absPath;
}

async function readJsonContainedFileSyncLike(absPath, codePrefix) {
  let stat;
  try {
    stat = await lstat(absPath);
  } catch {
    throwGate(`${codePrefix}_missing`, `未找到证据文件：${path.basename(absPath)}`, {
      failures: [`${codePrefix}_missing`],
    });
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throwGate(`${codePrefix}_unsafe`, `证据文件必须为常规实体文件：${path.basename(absPath)}`, {
      failures: [`${codePrefix}_unsafe`],
    });
  }
  try {
    const parsed = JSON.parse(await readFile(absPath, 'utf8'));
    if (!isPlainObject(parsed)) throw new Error('not object');
    return parsed;
  } catch {
    throwGate(`${codePrefix}_invalid`, `证据文件不是合法 JSON 对象：${path.basename(absPath)}`, {
      failures: [`${codePrefix}_invalid`],
    });
  }
}

function extractStableFramesFromDiagnostics(diagnostics) {
  const frames = Array.isArray(diagnostics?.frames) ? diagnostics.frames : [];
  if (frames.length === 0) {
    throwGate('diagnostics_frames_missing', 'visual-signoff-diagnostics.json 缺少有效稳定帧清单。', {
      failures: ['diagnostics_frames_missing'],
    });
  }
  const stable = {};
  for (const frame of frames) {
    const stateId = isNonEmptyString(frame?.stateId) ? frame.stateId.trim() : '';
    const digest = normalizeHex(frame?.screenshotSha256);
    if (!stateId || !isHex64(digest)) {
      throwGate('diagnostics_frame_invalid', 'visual-signoff-diagnostics.json 存在缺少 stateId 或非法截图摘要的帧。', {
        failures: ['diagnostics_frame_invalid'],
      });
    }
    if (Object.hasOwn(stable, stateId)) {
      throwGate('diagnostics_frame_duplicate', `visual-signoff-diagnostics.json 存在重复帧：${stateId}`, {
        failures: ['diagnostics_frame_duplicate'],
      });
    }
    stable[stateId] = digest;
  }
  return stable;
}

async function loadPromotionEvidence({ repoReal, diagnosticsPath, verifyInputsPath, design, gateDigest }) {
  if (!isHex64(gateDigest)) {
    throwGate('gate_code_digest_invalid', '门禁代码摘要非法。', { failures: ['gate_code_digest_invalid'] });
  }
  const diagnosticsAbs = resolveRepoContainedPath(repoReal, diagnosticsPath, VISUAL_SIGNOFF_DIAGNOSTICS_REL_PATH);
  const verifyInputsAbs = resolveRepoContainedPath(repoReal, verifyInputsPath, VISUAL_VERIFY_INPUTS_REL_PATH);
  const diagnostics = await readJsonContainedFileSyncLike(diagnosticsAbs, 'diagnostics');
  if (diagnostics.kind !== 'studio.visual-signoff-diagnostics') {
    throwGate('diagnostics_kind_invalid', 'visual-signoff-diagnostics.json 的 kind 非法。', {
      failures: ['diagnostics_kind_invalid'],
    });
  }
  if (diagnostics.ok !== true) {
    throwGate('diagnostics_not_passed', 'visual-signoff-diagnostics.json 未通过，拒绝晋升或终审签收。', {
      failures: ['diagnostics_not_passed'],
    });
  }
  const verifyInputs = await readJsonContainedFileSyncLike(verifyInputsAbs, 'verify_inputs');
  const failures = [];
  let computedVerifyInputsDigest;
  try {
    computedVerifyInputsDigest = computeVerifyInputsDigest(verifyInputs);
  } catch {
    failures.push('verify_inputs_digest_computation_failed');
    computedVerifyInputsDigest = null;
  }
  if (verifyInputs.verifyInputsDigest !== undefined
    && normalizeHex(verifyInputs.verifyInputsDigest) !== computedVerifyInputsDigest) {
    failures.push('verify_inputs_self_digest_mismatch');
  }
  if (!isHex64(diagnostics.verifyInputsDigest)
    || normalizeHex(diagnostics.verifyInputsDigest) !== computedVerifyInputsDigest) {
    failures.push('verify_inputs_digest_mismatch');
  }
  if (normalizeHex(verifyInputs.gateCodeDigest) !== gateDigest) {
    failures.push('verify_inputs_gate_code_digest_mismatch');
  }
  const sidecarDigests = {
    entropyVariantRegistryDigest: verifyInputs.entropyVariantRegistryDigest ?? verifyInputs.contractDigests?.entropyVariantRegistryDigest,
    capacityContractDigest: verifyInputs.capacityContractDigest ?? verifyInputs.contractDigests?.capacityContractDigest,
    exemptionsDigest: verifyInputs.exemptionsDigest ?? verifyInputs.contractDigests?.exemptionsDigest,
    activeProbeRulesDigest: verifyInputs.activeProbeRulesDigest ?? verifyInputs.contractDigests?.activeProbeRulesDigest,
  };
  for (const key of CONTRACT_DIGEST_KEYS) {
    if (normalizeHex(sidecarDigests[key]) !== design.contract.contractDigests[key]) {
      failures.push(`verify_inputs_${key}_mismatch`);
    }
  }
  if (verifyInputs.designSourceSha256 !== undefined
    && normalizeHex(verifyInputs.designSourceSha256) !== design.designSourceSha256) {
    failures.push('verify_inputs_design_source_sha256_mismatch');
  }
  if (!isPlainObject(verifyInputs.candidateBaselinePayload)) {
    failures.push('verify_inputs_candidate_baseline_payload_missing');
  }
  if (!isHex64(verifyInputs.candidateBaselineSignoffDigest)) {
    failures.push('verify_inputs_candidate_baseline_digest_missing');
  }
  if (failures.length > 0) {
    throwGate('verify_inputs_cross_check_failed', `视觉签收输入与诊断三向交叉校验失败：${failures.join(', ')}`, {
      failures,
    });
  }
  const stableFramePixelHashes = extractStableFramesFromDiagnostics(diagnostics);
  return {
    diagnostics,
    verifyInputs,
    verifyInputsDigest: computedVerifyInputsDigest,
    stableFramePixelHashes,
  };
}

function assertCandidatePayloadMatchesEvidence({ evidence, recomputedPayload, recomputedHash }) {
  const failures = [];
  if (canonicalJson(evidence.verifyInputs.candidateBaselinePayload) !== canonicalJson(recomputedPayload)) {
    failures.push('candidate_baseline_payload_mismatch');
  }
  if (canonicalBaselineHash(evidence.verifyInputs.candidateBaselinePayload) !== recomputedHash) {
    failures.push('candidate_baseline_payload_hash_mismatch');
  }
  if (normalizeHex(evidence.verifyInputs.candidateBaselineSignoffDigest) !== recomputedHash) {
    failures.push('candidate_baseline_signoff_digest_mismatch');
  }
  if (failures.length > 0) {
    throwGate('candidate_baseline_mismatch', `候选基线载荷与当前设计/门禁独立重算结果不一致：${failures.join(', ')}`, {
      failures,
    });
  }
}

export async function createContractRelaxationApproval({
  repoRoot = DEFAULT_REPO_ROOT,
  runtimeDir,
  csrfNonceId = null,
  designPath = null,
  reason = undefined,
  expected = {},
} = {}) {
  try {
    if (!runtimeDir) throwGate('runtime_dir_required', '缺少 runtimeDir，无法写入仓外审批存根。', { statusCode: 400 });
    const reasonCheck = normalizeApprovalReason(reason !== undefined ? reason : expected?.reason);
    if (!reasonCheck.ok) {
      throwGate(reasonCheck.code, '审批理由必须为单行文本，且去除首尾空白后不超过 500 个 UTF-16 码元。', {
        statusCode: 400,
        failures: [reasonCheck.code],
      });
    }
    const repoReal = normalizeRepoRealSync(repoRoot);
    const design = readDesignSourceSync(repoReal, { designPath });
    const gateDigest = computeGateCodeDigest(repoReal);
    const headState = readHeadBaselineStateSync(repoReal);
    const headBaselineDigest = headState.bootstrap ? BOOTSTRAP_MARKER : headState.headBaselineDigest;
    const baseline = headState.bootstrap ? null : headState.headBaseline;
    const diff = computeContractRelaxationDiff({
      baseline,
      currentContract: design.contract,
      baselineGateCodeDigest: headState.bootstrap ? null : headState.headBaseline.gateCodeDigest,
      currentGateCodeDigest: gateDigest,
    });
    const relaxationDiffDigest = digestCanonical(diff);
    const contractDigests = design.contract.contractDigests;
    const mismatches = collectExpectedMismatches({
      headBaselineDigest,
      designSourceSha256: design.designSourceSha256,
      gateCodeDigest: gateDigest,
      contractDigests,
      relaxationDiffDigest,
    }, expected);
    if (mismatches.length > 0) {
      throwGate('approval_digest_mismatch', `放宽审批存根摘要与当前状态不一致：${mismatches.join(', ')}`, {
        failures: mismatches,
      });
    }
    const stub = {
      kind: CONTRACT_RELAXATION_STUB_KIND,
      headBaselineDigest,
      candidateBaselineSignoffDigest: NOT_APPLICABLE,
      designSourceSha256: design.designSourceSha256,
      gateCodeDigest: gateDigest,
      contractDigests,
      relaxationDiffDigest,
      verifyInputsDigest: NOT_APPLICABLE,
      approvedAt: new Date().toISOString(),
      csrfNonceId: resolveStoredNonce(csrfNonceId),
      ...(reasonCheck.present ? { reason: reasonCheck.reason } : {}),
    };
    const stubPath = await writeApprovalStubFile(runtimeDir, CONTRACT_RELAXATION_STUB_KIND, stub);
    return {
      ok: true,
      kind: CONTRACT_RELAXATION_STUB_KIND,
      reason: reasonCheck.present ? reasonCheck.reason : null,
      stub,
      stubPath: APPROVAL_STUB_REL_PATHS[CONTRACT_RELAXATION_STUB_KIND],
      absoluteStubPath: stubPath,
      headBaselineDigest,
      designSourceSha256: design.designSourceSha256,
      gateCodeDigest: gateDigest,
      contractDigests,
      relaxationDiffDigest,
      bootstrapMode: headState.bootstrap,
    };
  } catch (error) {
    if (error instanceof GateError) {
      return { ok: false, statusCode: error.statusCode, code: error.code, error: error.message, failures: error.failures };
    }
    return { ok: false, statusCode: 409, code: 'CREATE_RELAXATION_APPROVAL_FAILED', error: error.message, failures: ['create_relaxation_approval_failed'] };
  }
}

export async function createBaselineFinalSignoff({
  repoRoot = DEFAULT_REPO_ROOT,
  runtimeDir,
  diagnosticsPath = VISUAL_SIGNOFF_DIAGNOSTICS_REL_PATH,
  verifyInputsPath = VISUAL_VERIFY_INPUTS_REL_PATH,
  csrfNonceId = null,
  designPath = null,
  reason = undefined,
  expected = {},
} = {}) {
  try {
    if (!runtimeDir) throwGate('runtime_dir_required', '缺少 runtimeDir，无法写入仓外审批存根。', { statusCode: 400 });
    const reasonCheck = normalizeApprovalReason(reason !== undefined ? reason : expected?.reason);
    if (!reasonCheck.ok) {
      throwGate(reasonCheck.code, '审批理由必须为单行文本，且去除首尾空白后不超过 500 个 UTF-16 码元。', {
        statusCode: 400,
        failures: [reasonCheck.code],
      });
    }
    const repoReal = normalizeRepoRealSync(repoRoot);
    const design = readDesignSourceSync(repoReal, { designPath });
    const gateDigest = computeGateCodeDigest(repoReal);
    const headState = readHeadBaselineStateSync(repoReal);
    const headBaselineDigest = headState.bootstrap ? BOOTSTRAP_MARKER : headState.headBaselineDigest;
    const previousBaselineDigest = headState.bootstrap ? NOT_APPLICABLE : headState.headBaselineDigest;
    const evidence = await loadPromotionEvidence({ repoReal, diagnosticsPath, verifyInputsPath, design, gateDigest });
    const payload = buildCandidateBaselinePayload({
      contract: design.contract,
      gateCodeDigest: gateDigest,
      stableFramePixelHashes: evidence.stableFramePixelHashes,
      previousBaselineDigest,
    });
    const candidateBaselineSignoffDigest = canonicalBaselineHash(payload);
    assertCandidatePayloadMatchesEvidence({ evidence, recomputedPayload: payload, recomputedHash: candidateBaselineSignoffDigest });

    let relaxationDiffDigest = NOT_APPLICABLE;
    let classification = 'class-a';
    if (!headState.bootstrap) {
      const triage = classifyContractTightening({
        baseline: headState.headBaseline,
        currentContract: design.contract,
        baselineGateCodeDigest: headState.headBaseline.gateCodeDigest,
        currentGateCodeDigest: gateDigest,
      });
      classification = triage.classification;
      if (classification === 'class-a') {
        relaxationDiffDigest = digestCanonical(computeContractRelaxationDiff({
          baseline: headState.headBaseline,
          currentContract: design.contract,
          baselineGateCodeDigest: headState.headBaseline.gateCodeDigest,
          currentGateCodeDigest: gateDigest,
        }));
      }
    }
    const contractDigests = design.contract.contractDigests;
    const mismatches = collectExpectedMismatches({
      headBaselineDigest,
      candidateBaselineSignoffDigest,
      designSourceSha256: design.designSourceSha256,
      gateCodeDigest: gateDigest,
      contractDigests,
      relaxationDiffDigest,
      verifyInputsDigest: evidence.verifyInputsDigest,
    }, expected);
    if (mismatches.length > 0) {
      throwGate('approval_digest_mismatch', `基线终审签收存根摘要与当前状态不一致：${mismatches.join(', ')}`, {
        failures: mismatches,
      });
    }
    const stub = {
      kind: BASELINE_FINAL_SIGNOFF_STUB_KIND,
      headBaselineDigest,
      candidateBaselineSignoffDigest,
      designSourceSha256: design.designSourceSha256,
      gateCodeDigest: gateDigest,
      contractDigests,
      relaxationDiffDigest,
      verifyInputsDigest: evidence.verifyInputsDigest,
      approvedAt: new Date().toISOString(),
      csrfNonceId: resolveStoredNonce(csrfNonceId),
      ...(reasonCheck.present ? { reason: reasonCheck.reason } : {}),
    };
    const stubPath = await writeApprovalStubFile(runtimeDir, BASELINE_FINAL_SIGNOFF_STUB_KIND, stub);
    return {
      ok: true,
      kind: BASELINE_FINAL_SIGNOFF_STUB_KIND,
      reason: reasonCheck.present ? reasonCheck.reason : null,
      stub,
      stubPath: APPROVAL_STUB_REL_PATHS[BASELINE_FINAL_SIGNOFF_STUB_KIND],
      absoluteStubPath: stubPath,
      candidateBaselinePayload: payload,
      candidateBaselineSignoffDigest,
      headBaselineDigest,
      previousBaselineDigest,
      designSourceSha256: design.designSourceSha256,
      gateCodeDigest: gateDigest,
      contractDigests,
      relaxationDiffDigest,
      verifyInputsDigest: evidence.verifyInputsDigest,
      classification,
      bootstrapMode: headState.bootstrap,
    };
  } catch (error) {
    if (error instanceof GateError) {
      return { ok: false, statusCode: error.statusCode, code: error.code, error: error.message, failures: error.failures };
    }
    return { ok: false, statusCode: 409, code: 'CREATE_BASELINE_FINAL_SIGNOFF_FAILED', error: error.message, failures: ['create_baseline_final_signoff_failed'] };
  }
}

function receiptCarriesFramesOver(receipt) {
  return Boolean(receipt && typeof receipt === 'object' && Array.isArray(receipt.carriedOverFrames) && receipt.carriedOverFrames.length > 0);
}

async function readStoredTrack3CritiqueReceipt(runtimeDir, repoReal) {
  if (!isNonEmptyString(runtimeDir)) return null;
  const repoDigest = computePathDigest(repoReal);
  const absPath = path.resolve(String(runtimeDir), 'three-track', repoDigest, 'reviews.json');
  try {
    const stat = await lstat(absPath);
    if (stat.isSymbolicLink() || !stat.isFile()) return null;
    const parsed = JSON.parse(await readFile(absPath, 'utf8'));
    const record = parsed && typeof parsed === 'object' ? parsed.track3 : null;
    return record && typeof record === 'object' && record.critiqueReceipt && typeof record.critiqueReceipt === 'object'
      ? record.critiqueReceipt
      : null;
  } catch {
    return null;
  }
}

async function assertTrack3CarryoverAllowed({ repoReal, runtimeDir, track3Receipt = null, critiqueReceipt = null }) {
  const candidates = [track3Receipt, critiqueReceipt].filter(receipt => receipt && typeof receipt === 'object');
  const stored = await readStoredTrack3CritiqueReceipt(runtimeDir, repoReal);
  if (stored) candidates.push(stored);
  if (candidates.some(receiptCarriesFramesOver)) {
    throwGate('track3_carryover_forbidden', 'B0 → B1 基线晋升禁止携带 carriedOverFrames 的 Track 3 回执，必须完成零结转全帧视觉挑刺。', {
      failures: ['track3_carryover_forbidden', 'track3_carried_over_frames_present'],
    });
  }
}

export async function promoteUiVerifyBaseline({
  repoRoot = DEFAULT_REPO_ROOT,
  runtimeDir,
  diagnosticsPath = VISUAL_SIGNOFF_DIAGNOSTICS_REL_PATH,
  verifyInputsPath = VISUAL_VERIFY_INPUTS_REL_PATH,
  csrfNonceId = null,
  designPath = null,
  expected = {},
  track3Receipt = null,
  critiqueReceipt = null,
} = {}) {
  try {
    if (!runtimeDir) throwGate('runtime_dir_required', '缺少 runtimeDir，无法校验仓外审批存根。', { statusCode: 400 });
    const repoReal = normalizeRepoRealSync(repoRoot);
    const design = readDesignSourceSync(repoReal, { designPath });
    const gateDetails = computeGateCodeDigestDetails(repoReal);
    const gateDigest = gateDetails.digest;
    const headState = readHeadBaselineStateSync(repoReal);
    if (!headState.bootstrap) {
      await assertTrack3CarryoverAllowed({ repoReal, runtimeDir, track3Receipt, critiqueReceipt });
    }
    const headBaselineDigest = headState.bootstrap ? BOOTSTRAP_MARKER : headState.headBaselineDigest;
    const previousBaselineDigest = headState.bootstrap ? NOT_APPLICABLE : headState.headBaselineDigest;
    const evidence = await loadPromotionEvidence({ repoReal, diagnosticsPath, verifyInputsPath, design, gateDigest });
    const contractDigests = design.contract.contractDigests;
    const payload = buildCandidateBaselinePayload({
      contract: design.contract,
      gateCodeDigest: gateDigest,
      stableFramePixelHashes: evidence.stableFramePixelHashes,
      previousBaselineDigest,
    });
    const candidateBaselineSignoffDigest = canonicalBaselineHash(payload);
    assertCandidatePayloadMatchesEvidence({ evidence, recomputedPayload: payload, recomputedHash: candidateBaselineSignoffDigest });

    let classification = 'class-a';
    let relaxationDiffDigest = NOT_APPLICABLE;
    if (!headState.bootstrap) {
      const triage = classifyContractTightening({
        baseline: headState.headBaseline,
        currentContract: design.contract,
        baselineGateCodeDigest: headState.headBaseline.gateCodeDigest,
        currentGateCodeDigest: gateDigest,
      });
      classification = triage.classification;
      if (classification === 'class-a') {
        relaxationDiffDigest = digestCanonical(computeContractRelaxationDiff({
          baseline: headState.headBaseline,
          currentContract: design.contract,
          baselineGateCodeDigest: headState.headBaseline.gateCodeDigest,
          currentGateCodeDigest: gateDigest,
        }));
        const relaxationRead = await readApprovalStub(runtimeDir, CONTRACT_RELAXATION_STUB_KIND);
        if (!relaxationRead.exists) {
          throwGate('relaxation_approval_stub_missing', 'Class A 变更缺少仓外契约放宽审批存根，拒绝晋升。', {
            failures: ['relaxation_approval_stub_missing'],
          });
        }
        const relaxationValidation = validateApprovalStub(relaxationRead.stub, {
          kind: CONTRACT_RELAXATION_STUB_KIND,
          headBaselineDigest,
          designSourceSha256: design.designSourceSha256,
          gateCodeDigest: gateDigest,
          contractDigests,
          relaxationDiffDigest,
        });
        if (!relaxationValidation.ok) {
          throwGate('relaxation_approval_stub_invalid', `放宽审批存根校验失败：${relaxationValidation.failures.join(', ')}`, {
            failures: ['relaxation_approval_stub_invalid', ...relaxationValidation.failures],
          });
        }
      }
    }

    const signoffRead = await readApprovalStub(runtimeDir, BASELINE_FINAL_SIGNOFF_STUB_KIND);
    if (!signoffRead.exists) {
      throwGate('baseline_final_signoff_stub_missing', '缺少仓外基线终审签收存根，拒绝晋升。', {
        failures: ['baseline_final_signoff_stub_missing'],
      });
    }
    const mismatches = collectExpectedMismatches({
      headBaselineDigest,
      candidateBaselineSignoffDigest,
      designSourceSha256: design.designSourceSha256,
      gateCodeDigest: gateDigest,
      contractDigests,
      relaxationDiffDigest,
      verifyInputsDigest: evidence.verifyInputsDigest,
    }, expected);
    if (mismatches.length > 0) {
      throwGate('approval_digest_mismatch', `基线晋升参数与当前状态不一致：${mismatches.join(', ')}`, {
        failures: mismatches,
      });
    }
    const signoffValidation = validateApprovalStub(signoffRead.stub, {
      kind: BASELINE_FINAL_SIGNOFF_STUB_KIND,
      headBaselineDigest,
      candidateBaselineSignoffDigest,
      designSourceSha256: design.designSourceSha256,
      gateCodeDigest: gateDigest,
      contractDigests,
      relaxationDiffDigest,
      verifyInputsDigest: evidence.verifyInputsDigest,
    });
    if (!signoffValidation.ok) {
      throwGate('baseline_final_signoff_stub_invalid', `基线终审签收存根校验失败：${signoffValidation.failures.join(', ')}`, {
        failures: ['baseline_final_signoff_stub_invalid', ...signoffValidation.failures],
      });
    }

    const finalDoc = finalizeBaselineDocument(payload);
    const docValidation = validateBaselineDocument(finalDoc);
    if (!docValidation.ok) {
      throwGate('promoted_baseline_schema_invalid', `晋升基线自检 Schema 失败：${docValidation.failures.join(', ')}`, {
        failures: docValidation.failures,
      });
    }
    if (canonicalBaselineHash(finalDoc) !== candidateBaselineSignoffDigest) {
      throwGate('promoted_baseline_digest_mismatch', '晋升基线规范化摘要自检失败。', {
        failures: ['promoted_baseline_digest_mismatch'],
      });
    }
    const targetAbs = path.resolve(repoReal, ...BASELINE_REL_PATH.split('/'));
    await mkdir(path.dirname(targetAbs), { recursive: true });
    try {
      const existing = await lstat(targetAbs);
      if (existing.isSymbolicLink() || !existing.isFile()) {
        throwGate('baseline_target_unsafe', '基线目标路径存在符号链接或非实体文件，拒绝写入。', {
          failures: ['baseline_target_unsafe'],
        });
      }
    } catch (error) {
      if (error instanceof GateError) throw error;
      if (error?.code !== 'ENOENT') throw error;
    }
    const tmpPath = `${targetAbs}.${randomUUID()}.tmp`;
    const bytes = `${JSON.stringify(finalDoc, null, 2)}\n`;
    try {
      await writeFile(tmpPath, bytes, { encoding: 'utf8', flag: 'wx' });
      await rename(tmpPath, targetAbs);
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => {});
      throw error;
    }
    // 落盘后立即自检 Schema 与摘要
    const writtenDoc = JSON.parse(await readFile(targetAbs, 'utf8'));
    const selfCheck = validateBaselineDocument(writtenDoc);
    if (!selfCheck.ok || canonicalBaselineHash(writtenDoc) !== candidateBaselineSignoffDigest) {
      throwGate('promoted_baseline_self_check_failed', `晋升基线落盘后自检失败：${selfCheck.failures.join(', ')}`, {
        failures: ['promoted_baseline_self_check_failed', ...selfCheck.failures],
      });
    }
    return {
      ok: true,
      baselineRelPath: BASELINE_REL_PATH,
      baselinePath: targetAbs,
      baselineHash: candidateBaselineSignoffDigest,
      baselineSignoffDigest: candidateBaselineSignoffDigest,
      candidateBaselineSignoffDigest,
      headBaselineDigest,
      previousBaselineDigest,
      designSourceSha256: design.designSourceSha256,
      gateCodeDigest: gateDigest,
      contractDigests,
      verifyInputsDigest: evidence.verifyInputsDigest,
      relaxationDiffDigest,
      classification,
      bootstrapMode: headState.bootstrap,
      csrfNonceId: resolveStoredNonce(csrfNonceId),
      baselineDocument: writtenDoc,
    };
  } catch (error) {
    if (error instanceof GateError) {
      return { ok: false, statusCode: error.statusCode, code: error.code, error: error.message, failures: error.failures };
    }
    return { ok: false, statusCode: 409, code: 'PROMOTE_UI_BASELINE_FAILED', error: error.message, failures: ['promote_ui_baseline_failed'] };
  }
}

