// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-027
// @feature STU022
// @scenario S-027
// 视觉签收本地诊断收据：保留上游未覆盖的 axe、像素基线与当前帧完整性事实。

import { createHash } from 'node:crypto';

const DIGEST_RE = /^[a-f0-9]{64}$/i;

export function visualFrameManifestDigest(frames = []) {
  if (!Array.isArray(frames) || frames.length === 0) return null;
  const rows = frames.map(frame => `${frame.stateId}:${frame.relativePath}:${frame.screenshotSha256}`).sort();
  return createHash('sha256').update(rows.join('\n')).digest('hex');
}

export function buildVisualFailureProbes(frames = []) {
  return frames.flatMap(frame => [
    {
      frameId: frame.stateId,
      selectorOrMetric: 'axeViolationCount',
      expectedValue: 0,
      observedValue: Number(frame.axeViolationCount || 0),
    },
    {
      frameId: frame.stateId,
      selectorOrMetric: 'visualRegressionFailureCount',
      expectedValue: 0,
      observedValue: frame.visualRegressionStatus === 'matched' || frame.visualRegressionStatus === 'baseline_not_configured' ? 0 : 1,
    },
  ]);
}

export function createVisualSignoffDiagnostics({
  receipt,
  receiptSha256 = null,
  immutableReceiptPath = null,
  frames = [],
  visualRegression = [],
  allViolations = [],
  axeResults = [],
  videoPath = null,
  traceDir = null,
  verifyInputsDigest = null,
} = {}) {
  const frameManifest = frames.map(frame => ({
    stateId: frame.stateId,
    relativePath: frame.relativePath,
    screenshotSha256: frame.screenshotSha256,
  }));
  const skipped = visualRegression.filter(item => item.status === 'baseline_not_configured').length;
  const compared = visualRegression.filter(item => item.status !== 'missing_baseline' && item.status !== 'baseline_not_configured').length;
  const failed = visualRegression.filter(item => item.status !== 'matched' && item.status !== 'missing_baseline' && item.status !== 'baseline_not_configured').length;
  const missingBaseline = visualRegression.filter(item => item.status === 'missing_baseline').length;
  const mode = visualRegression.length > 0 && visualRegression.every(item => item.status === 'baseline_not_configured')
    ? 'no_local_baseline'
    : 'enforced';
  const diagnostics = {
    schemaVersion: 1,
    kind: 'studio.visual-signoff-diagnostics',
    ok: false,
    receiptDigest: receipt?.receiptDigest || null,
    receiptSha256,
    immutableReceiptPath,
    verifyInputsDigest: typeof verifyInputsDigest === 'string' && verifyInputsDigest.trim() ? verifyInputsDigest.trim() : null,
    actualUiSourceDigest: receipt?.actualUiSourceDigest || null,
    frameCount: frames.length,
    frameManifest,
    frameManifestDigest: visualFrameManifestDigest(frameManifest),
    violationsCount: allViolations.length,
    violations: allViolations.slice(0, 100),
    axeViolationFrames: axeResults.length,
    axeResults,
    visualRegression: {
      mode,
      compared,
      missingBaseline,
      failed,
      skipped,
      entries: visualRegression,
    },
    frames: frames.map(frame => ({
      stateId: frame.stateId,
      relativePath: frame.relativePath,
      screenshotSha256: frame.screenshotSha256,
      axeViolationCount: frame.axeViolationCount,
      visualRegressionStatus: frame.visualRegressionStatus,
    })),
    videoPath,
    traceDir,
  };
  diagnostics.ok = true;
  diagnostics.ok = inspectVisualSignoffDiagnostics({ visualReceipt: receipt, diagnostics }).ok;
  return diagnostics;
}

function addFrameHashFailures(failures, label, rawFrames, currentById) {
  if (!Array.isArray(rawFrames) || rawFrames.length !== currentById.size) {
    failures.push(`${label}_frame_count_mismatch`);
    return;
  }
  const seen = new Set();
  for (const frame of rawFrames) {
    const stateId = String(frame?.stateId || '');
    const current = currentById.get(stateId);
    if (!current || seen.has(stateId) || !DIGEST_RE.test(String(frame?.screenshotSha256 || ''))) {
      failures.push(`${label}_frame_identity_mismatch`);
      continue;
    }
    seen.add(stateId);
    if (String(frame.screenshotSha256).toLowerCase() !== current.screenshotSha256.toLowerCase()) {
      failures.push(`${label}_frame_hash_mismatch`);
    }
  }
  if (seen.size !== currentById.size) failures.push(`${label}_frame_coverage_mismatch`);
}

export function inspectVisualSignoffDiagnostics({
  visualReceipt,
  diagnostics,
  currentFrames = null,
  currentUiSourceDigest = null,
  expectedVerifyInputsDigest = null,
} = {}) {
  const failures = [];
  if (!visualReceipt || visualReceipt.ok !== true) failures.push('official_receipt_not_passed');
  if (!diagnostics || diagnostics.kind !== 'studio.visual-signoff-diagnostics') failures.push('diagnostics_missing');
  if (expectedVerifyInputsDigest !== null && expectedVerifyInputsDigest !== undefined) {
    const expected = String(expectedVerifyInputsDigest).trim().toLowerCase();
    const actual = typeof diagnostics?.verifyInputsDigest === 'string' ? diagnostics.verifyInputsDigest.trim().toLowerCase() : '';
    if (!actual || actual !== expected) failures.push('verify_inputs_digest_mismatch');
  }
  if (diagnostics && diagnostics.ok !== true) failures.push('diagnostics_not_passed');
  if (!visualReceipt || !diagnostics) return { ok: false, failures };
  if (!diagnostics.receiptDigest || diagnostics.receiptDigest !== visualReceipt.receiptDigest) failures.push('receipt_digest_mismatch');
  if (!diagnostics.actualUiSourceDigest || diagnostics.actualUiSourceDigest !== visualReceipt.actualUiSourceDigest) failures.push('receipt_ui_digest_mismatch');
  if (currentUiSourceDigest && diagnostics.actualUiSourceDigest !== currentUiSourceDigest) failures.push('current_ui_digest_mismatch');
  if (!Number.isInteger(diagnostics.violationsCount) || diagnostics.violationsCount !== 0) failures.push('violations_present');
  if (!Number.isInteger(diagnostics.axeViolationFrames) || diagnostics.axeViolationFrames !== 0) failures.push('axe_violations_present');
  const regression = diagnostics.visualRegression;
  const noLocalBaseline = regression?.mode === 'no_local_baseline';
  if (!regression || !Number.isInteger(regression.compared) || !Number.isInteger(regression.missingBaseline) || !Number.isInteger(regression.failed)) {
    failures.push('visual_regression_summary_missing');
  } else if (noLocalBaseline) {
    if (regression.missingBaseline !== 0) failures.push('visual_baseline_missing');
    if (regression.failed !== 0) failures.push('visual_regression_failed');
    if (regression.compared !== 0) failures.push('visual_baseline_coverage_mismatch');
    const entries = Array.isArray(regression.entries) ? regression.entries : [];
    if (entries.length !== diagnostics.frameCount || entries.some(item => item?.status !== 'baseline_not_configured')) {
      failures.push('visual_regression_entries_invalid');
    }
  } else {
    if (regression.missingBaseline !== 0) failures.push('visual_baseline_missing');
    if (regression.failed !== 0) failures.push('visual_regression_failed');
    if (regression.compared !== diagnostics.frameCount) failures.push('visual_baseline_coverage_mismatch');
    const entries = Array.isArray(regression.entries) ? regression.entries : [];
    if (entries.length !== diagnostics.frameCount || entries.some(item => item?.status !== 'matched')) failures.push('visual_regression_entries_invalid');
  }
  const diagnosticFrames = Array.isArray(diagnostics.frames) ? diagnostics.frames : [];
  if (diagnosticFrames.length !== diagnostics.frameCount || diagnostics.frameCount <= 0) failures.push('diagnostic_frame_count_mismatch');
  const expectedVisualStatus = noLocalBaseline ? 'baseline_not_configured' : 'matched';
  for (const frame of diagnosticFrames) {
    if (frame?.axeViolationCount !== 0) failures.push('frame_axe_violation_present');
    if (frame?.visualRegressionStatus !== expectedVisualStatus) {
      failures.push(expectedVisualStatus === 'matched' ? 'frame_visual_regression_not_matched' : 'frame_visual_regression_not_configured');
    }
  }
  if (currentFrames) {
    const currentById = new Map();
    for (const frame of currentFrames) {
      if (!frame?.stateId || currentById.has(frame.stateId)) failures.push('current_frame_identity_mismatch');
      else currentById.set(frame.stateId, frame);
    }
    if (diagnostics.frameCount !== currentById.size || diagnostics.frameManifestDigest !== visualFrameManifestDigest(currentFrames)) {
      failures.push('current_frame_manifest_mismatch');
    }
    addFrameHashFailures(failures, 'official', visualReceipt.verifiedFrames, currentById);
    addFrameHashFailures(failures, 'diagnostic', diagnostics.frameManifest, currentById);
  }
  return {
    ok: failures.length === 0,
    failures: [...new Set(failures)],
    violationsCount: diagnostics.violationsCount,
    visualRegression: regression ? {
      compared: regression.compared,
      missingBaseline: regression.missingBaseline,
      failed: regression.failed,
    } : null,
  };
}
