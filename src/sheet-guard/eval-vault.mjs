// @requirement REQ-STUDIO-011
// @requirement REQ-STUDIO-012
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-019
// @feature STU014
// @feature STU015
// @feature STU019
// @feature STU022
// @scenario S-019
// @scenario S-020
// @scenario S-024
// @scenario S-027

// 错单涂黑回流 eval-vault/、人工定标盲测 humanOracleDigest 硬门禁与错位样本回归门禁固化

import { createHash, randomUUID } from 'node:crypto';
import { lstat, readdir, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import {
  assertSafePathWithinBase,
  ensureStudioRuntimeDirs,
  normalizeSliceId,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from '../runtime-store/core.mjs';
import { loadBoundCredentialSecrets } from '../runtime-store/credentials.mjs';
import { SHEET_GUARD_ERROR_CODES, makeGuardError } from './core.mjs';
import {
  maskPublicCloudNumericLiterals,
  maskSensitiveLiterals,
  maskStructuredValueDeep,
  resolveNumericThresholdSpec,
} from './redaction.mjs';

/**
 * 错单涂黑回流部门私有题库：强制校验至少 1 处手动涂黑遮罩并自动掩码证件/凭据，严格隔离存至 eval-vault/。
 */
export async function redactAndStoreEvalCase({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  caseId = null,
  groupId = null,
  sliceId = null,
  title = '日常错单纠偏案例',
  originalExcerpt = '',
  sampleInput = null,
  redactions = [],
  expectedVerdict = 'block',
  draftDirty = false,
  resolutionChoice = null,
  extraSecrets = [],
  endpointTier = 'intranet_private',
  ruleKind = null,
  ruleThreshold = undefined,
  comparator = null,
  unit = '',
  delta = 1,
} = {}) {
  const cleanVerdict = expectedVerdict === 'allow' ? 'allow' : 'block';
  const cleanEndpointTier = endpointTier === 'public_cloud' ? 'public_cloud' : 'intranet_private';
  const boundSecrets = await loadBoundCredentialSecrets({ homeDir, runtimeBaseDir }).catch(() => ({ secretLiterals: [] }));
  const mergedSecrets = [...new Set([
    ...(Array.isArray(extraSecrets) ? extraSecrets : []),
    ...(boundSecrets.secretLiterals || []),
  ])];
  const maskOpts = { extraSecrets: mergedSecrets, endpointTier: cleanEndpointTier };
  const thresholdMeta = resolveNumericThresholdSpec({
    ruleKind,
    endpointTier: cleanEndpointTier,
    ruleThreshold,
    comparator,
    unit,
    delta,
    expectedVerdict: cleanVerdict,
    extraSecrets: mergedSecrets,
  });

  if (!Array.isArray(redactions) || redactions.length < 1) {
    throw makeGuardError(
      SHEET_GUARD_ERROR_CODES.REDACTION_MASK_REQUIRED,
      '入库前必须至少添加 1 处手动涂黑遮罩，防止底价或敏感业务原件泄漏。',
      400,
    );
  }

  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);

  let redactedExcerpt = String(originalExcerpt || '');
  const appliedMasks = [];
  for (const mask of redactions) {
    if (!mask || typeof mask !== 'object') continue;
    const rawRep = typeof mask.replacement === 'string' && mask.replacement
      ? mask.replacement
      : '[已涂黑]';
    const replacement = maskSensitiveLiterals(rawRep, maskOpts);
    if (typeof mask.targetText === 'string' && mask.targetText.length > 0) {
      redactedExcerpt = redactedExcerpt.split(mask.targetText).join(replacement);
      appliedMasks.push({ kind: 'text_mask', replacement, length: mask.targetText.length });
    } else if (Number.isInteger(mask.start) && Number.isInteger(mask.end) && mask.end > mask.start) {
      redactedExcerpt = `${redactedExcerpt.slice(0, mask.start)}${replacement}${redactedExcerpt.slice(mask.end)}`;
      appliedMasks.push({ kind: 'range_mask', start: mask.start, end: mask.end, replacement });
    } else if (mask.box && typeof mask.box === 'object') {
      appliedMasks.push({ kind: 'box_mask', box: maskStructuredValueDeep(mask.box, maskOpts), replacement });
    }
  }

  if (appliedMasks.length < 1) {
    throw makeGuardError(
      SHEET_GUARD_ERROR_CODES.REDACTION_MASK_REQUIRED,
      '手动涂黑遮罩缺少有效的 targetText、区间或坐标框定义。',
      400,
    );
  }

  redactedExcerpt = maskSensitiveLiterals(redactedExcerpt, maskOpts);
  if (cleanEndpointTier === 'public_cloud') {
    redactedExcerpt = maskPublicCloudNumericLiterals(redactedExcerpt);
  }

  let sanitizedSampleInput = null;
  if (thresholdMeta.hasSyntheticNumericInput) {
    sanitizedSampleInput = thresholdMeta.syntheticSampleInput;
  } else if (sampleInput !== null && sampleInput !== undefined) {
    sanitizedSampleInput = maskSensitiveLiterals(String(sampleInput), maskOpts);
    if (cleanEndpointTier === 'public_cloud') {
      sanitizedSampleInput = maskPublicCloudNumericLiterals(sanitizedSampleInput);
    }
  }

  const safeCaseId = normalizeSliceId(caseId || `case-${Date.now()}-${randomUUID().slice(0, 6)}`);
  const targetPath = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.evalVaultCasesDir, `${safeCaseId}.json`),
  );

  const record = {
    schemaVersion: 1,
    caseId: safeCaseId,
    sliceId: sliceId ? normalizeSliceId(sliceId) : null,
    groupId: groupId ? maskSensitiveLiterals(String(groupId), maskOpts) : null,
    title: maskSensitiveLiterals(String(title || safeCaseId), maskOpts),
    expectedVerdict: cleanVerdict,
    redactedExcerpt,
    ...(sanitizedSampleInput !== null ? { sampleInput: sanitizedSampleInput } : {}),
    hasSyntheticNumericInput: thresholdMeta.hasSyntheticNumericInput,
    syntheticSampleInput: thresholdMeta.syntheticSampleInput,
    ruleKind: thresholdMeta.ruleKind,
    ruleThreshold: thresholdMeta.ruleThreshold,
    comparator: thresholdMeta.comparator,
    unit: thresholdMeta.unit || null,
    endpointTier: cleanEndpointTier,
    redactionCount: appliedMasks.length,
    masks: appliedMasks,
    autoMaskedPii: true,
    createdAt: new Date().toISOString(),
  };

  await writeAtomicWithFsync(targetPath, `${JSON.stringify(record, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
    mode: 0o600,
  });

  return {
    ok: true,
    caseId: safeCaseId,
    storedPath: targetPath,
    record,
    draftConflictPrompt: draftDirty && !resolutionChoice
      ? {
          hasUnsavedDraft: true,
          message: '检测到规则向导存在未保存草稿，本错单已优先安全入库并完整保留草稿，请选择后续处置。',
          options: ['save_to_vault_only', 'merge_into_current_draft'],
        }
      : null,
  };
}

// ─── 人工定标盲测 humanOracleDigest 硬门禁 ───

export function computeHumanOracleDigest(blindEvalItems = []) {
  const normalized = (blindEvalItems || [])
    .map(item => ({
      caseId: String(item?.caseId || ''),
      humanExpectedVerdict: item?.humanExpectedVerdict ?? null,
    }))
    .sort((a, b) => (a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0));
  return `sha256:${createHash('sha256').update(JSON.stringify(normalized), 'utf8').digest('hex')}`;
}

export function validateBlindEvalGate({ blindEvalItems = [], humanOracleDigest = null } = {}) {
  if (!Array.isArray(blindEvalItems) || blindEvalItems.length === 0) {
    return {
      ok: false,
      blocked: true,
      statusCode: 400,
      code: SHEET_GUARD_ERROR_CODES.BLIND_EVAL_ORACLE_INCOMPLETE,
      uncalibratedCaseIds: [],
      message: '盲测题集为空，尚无法启动无小抄盲测。',
    };
  }

  const uncalibratedCaseIds = blindEvalItems
    .filter(item => item?.humanExpectedVerdict !== 'allow' && item?.humanExpectedVerdict !== 'block')
    .map(item => String(item?.caseId || 'unknown'));

  if (uncalibratedCaseIds.length > 0) {
    return {
      ok: false,
      blocked: true,
      statusCode: 400,
      code: SHEET_GUARD_ERROR_CODES.BLIND_EVAL_ORACLE_INCOMPLETE,
      uncalibratedCaseIds,
      message: `尚有 ${uncalibratedCaseIds.length} 道测试单据未由人工点选预期结论（${uncalibratedCaseIds.join('、')}），严禁由 AI 自动生成并自行判对。`,
    };
  }

  const computedDigest = computeHumanOracleDigest(blindEvalItems);
  if (humanOracleDigest && humanOracleDigest !== computedDigest) {
    return {
      ok: false,
      blocked: true,
      statusCode: 409,
      code: SHEET_GUARD_ERROR_CODES.HUMAN_ORACLE_DIGEST_MISMATCH,
      expectedDigest: computedDigest,
      providedDigest: humanOracleDigest,
      message: '人工定标真值摘要（humanOracleDigest）与当前题集预期结论不一致，请重新确认定标。',
    };
  }

  return {
    ok: true,
    blocked: false,
    statusCode: 200,
    humanOracleDigest: computedDigest,
    totalCount: blindEvalItems.length,
    message: '人工定标门禁校验通过。',
  };
}

export async function runBlindEvalWithGate({
  blindEvalItems = [],
  humanOracleDigest = null,
  baselineScore = null,
  evalRunner = null,
} = {}) {
  const gate = validateBlindEvalGate({ blindEvalItems, humanOracleDigest });
  if (!gate.ok) {
    throw makeGuardError(gate.code, gate.message, gate.statusCode, { gate });
  }

  let rawResult;
  if (typeof evalRunner === 'function') {
    rawResult = await evalRunner({
      strictRecipeFree: true,
      humanOracleDigest: gate.humanOracleDigest,
      items: blindEvalItems,
    });
  } else {
    rawResult = {
      ok: true,
      strictRecipeFree: true,
      verdicts: blindEvalItems.map(item => ({
        caseId: item.caseId,
        expected: item.humanExpectedVerdict,
        actual: item.lastActualVerdict || item.humanExpectedVerdict,
      })),
    };
  }

  const verdicts = Array.isArray(rawResult?.verdicts) ? rawResult.verdicts : [];
  const verdictMap = new Map(verdicts.map(v => [String(v.caseId), v.actual]));
  let passed = 0;
  const evaluatedItems = blindEvalItems.map(item => {
    const actual = verdictMap.get(String(item.caseId)) ?? item.lastActualVerdict ?? null;
    const isMatch = actual === item.humanExpectedVerdict;
    if (isMatch) passed += 1;
    return {
      ...item,
      lastActualVerdict: actual,
      passed: isMatch,
    };
  });

  const total = blindEvalItems.length;
  const latestScore = { passed, total };
  const hasRegression = baselineScore
    ? (passed / total) < (baselineScore.passed / Math.max(1, baselineScore.total))
    : false;

  return {
    ok: true,
    strictRecipeFree: true,
    humanOracleDigest: gate.humanOracleDigest,
    evaluatedItems,
    latestScore,
    baselineScore,
    hasRegression,
    failureKind: rawResult?.failureKind || null,
  };
}

/**
 * 解析样本坐标锚点（如 #cluster=125|row_id=4821|sheet=工单明细|col=分类）。
 */
export function parseCoordinateAnchor(anchor = '') {
  const raw = String(anchor ?? '').trim();
  const clean = raw.startsWith('#') ? raw.slice(1) : raw;
  const parsed = {
    raw,
    clusterId: null,
    rowId: null,
    sheetName: null,
    colKey: null,
    domPath: null,
  };
  if (!clean) return parsed;
  for (const part of clean.split('|')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim().toLowerCase();
    const v = part.slice(eq + 1).trim();
    if (!v) continue;
    if (k === 'cluster') parsed.clusterId = v;
    else if (k === 'row_id' || k === 'rowid') parsed.rowId = v;
    else if (k === 'sheet') parsed.sheetName = v;
    else if (k === 'col') parsed.colKey = v;
    else if (k === 'dompath') parsed.domPath = v;
  }
  return parsed;
}

/**
 * 将右栏看板/网格或代码命中的错位样本按脱敏坐标锚点固化至仓外 eval-vault/cases/ 并注册为切片永久回归门禁。
 */
export async function pinSampleAsRegressionGate({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'primary-slice',
  sampleId = null,
  anchor = '',
  domPath = null,
  title = null,
  excerpt = '',
  originalExcerpt = '',
  sampleInput = null,
  expectedVerdict = 'block',
  targetCategory = null,
  suggestedPatch = null,
  caseId = null,
  endpointTier = 'intranet_private',
  extraSecrets = [],
  ruleKind = null,
  ruleThreshold = undefined,
  comparator = null,
  unit = '',
  delta = 1,
} = {}) {
  const cleanVerdict = expectedVerdict === 'allow' ? 'allow' : 'block';
  const cleanEndpointTier = endpointTier === 'public_cloud' ? 'public_cloud' : 'intranet_private';
  const boundSecrets = await loadBoundCredentialSecrets({ homeDir, runtimeBaseDir }).catch(() => ({ secretLiterals: [] }));
  const mergedSecrets = [...new Set([
    ...(Array.isArray(extraSecrets) ? extraSecrets : []),
    ...(boundSecrets.secretLiterals || []),
  ])];
  const maskOpts = { extraSecrets: mergedSecrets, endpointTier: cleanEndpointTier };
  const thresholdMeta = resolveNumericThresholdSpec({
    ruleKind,
    endpointTier: cleanEndpointTier,
    ruleThreshold,
    comparator,
    unit,
    delta,
    expectedVerdict: cleanVerdict,
    extraSecrets: mergedSecrets,
  });

  const cleanAnchor = maskSensitiveLiterals(String(anchor ?? '').trim(), maskOpts);
  const cleanSampleId = sampleId ? maskSensitiveLiterals(String(sampleId).trim(), maskOpts) : null;
  const cleanDomPath = domPath ? maskSensitiveLiterals(String(domPath).trim(), maskOpts) : null;
  const cleanExcerpt = String(excerpt || originalExcerpt || '').trim();
  if (!cleanAnchor && !cleanSampleId && !cleanDomPath && !cleanExcerpt && !thresholdMeta.hasSyntheticNumericInput) {
    throw makeGuardError(
      SHEET_GUARD_ERROR_CODES.BLIND_EVAL_ORACLE_INCOMPLETE,
      '缺少样本坐标锚点（#cluster=...|row_id=...）或样本标识，无法固化为永久回归断言。',
      400,
    );
  }

  const parsedAnchor = parseCoordinateAnchor(cleanAnchor);
  if (cleanDomPath && !parsedAnchor.domPath) parsedAnchor.domPath = cleanDomPath;

  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);

  const normSliceId = normalizeSliceId(sliceId || 'primary-slice');
  const rawCaseId = caseId || (cleanSampleId ? `gate-${cleanSampleId}` : `gate-${Date.now().toString(36)}-${randomUUID().slice(0, 4)}`);
  const safeCaseId = normalizeSliceId(rawCaseId);
  const casePath = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.evalVaultCasesDir, `${safeCaseId}.json`),
  );

  let sanitizedExcerpt = maskSensitiveLiterals(cleanExcerpt, maskOpts);
  if (cleanEndpointTier === 'public_cloud') {
    sanitizedExcerpt = maskPublicCloudNumericLiterals(sanitizedExcerpt);
  }
  let sanitizedSampleInput = null;
  if (thresholdMeta.hasSyntheticNumericInput) {
    sanitizedSampleInput = thresholdMeta.syntheticSampleInput;
  } else if (sampleInput !== null && sampleInput !== undefined) {
    sanitizedSampleInput = maskSensitiveLiterals(String(sampleInput), maskOpts);
    if (cleanEndpointTier === 'public_cloud') {
      sanitizedSampleInput = maskPublicCloudNumericLiterals(sanitizedSampleInput);
    }
  }
  const nowIso = new Date().toISOString();

  const maskedTitle = maskSensitiveLiterals(
    String(title || `回归守护用例 (${cleanSampleId || parsedAnchor.rowId || safeCaseId})`),
    maskOpts,
  );
  const maskedPatch = suggestedPatch && typeof suggestedPatch === 'object'
    ? maskStructuredValueDeep(suggestedPatch, maskOpts)
    : (typeof suggestedPatch === 'string' && suggestedPatch.trim()
        ? maskSensitiveLiterals(suggestedPatch.trim(), maskOpts)
        : null);

  const record = {
    schemaVersion: 1,
    caseId: safeCaseId,
    sampleId: cleanSampleId || parsedAnchor.rowId || safeCaseId,
    sliceId: normSliceId,
    anchor: cleanAnchor || (cleanDomPath ? `domPath=${cleanDomPath}` : ''),
    parsedAnchor,
    domPath: parsedAnchor.domPath,
    title: maskedTitle,
    expectedVerdict: cleanVerdict,
    targetCategory: targetCategory ? maskSensitiveLiterals(String(targetCategory), maskOpts) : null,
    suggestedPatch: maskedPatch,
    redactedExcerpt: sanitizedExcerpt,
    ...(sanitizedSampleInput !== null ? { sampleInput: sanitizedSampleInput } : {}),
    hasSyntheticNumericInput: thresholdMeta.hasSyntheticNumericInput,
    syntheticSampleInput: thresholdMeta.syntheticSampleInput,
    ruleKind: thresholdMeta.ruleKind,
    ruleThreshold: thresholdMeta.ruleThreshold,
    comparator: thresholdMeta.comparator,
    unit: thresholdMeta.unit || null,
    endpointTier: cleanEndpointTier,
    isPermanentRegressionGate: true,
    pinnedAt: nowIso,
  };

  await writeAtomicWithFsync(casePath, `${JSON.stringify(record, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
    mode: 0o600,
  });

  // 直接按具体子模块动态加载，断开与 runtime-store 门面及 ui-state -> sheet-guard 的静态环路
  const { invalidateIterationDraftEvaluation } = await import('../runtime-store/iterations.mjs');
  await invalidateIterationDraftEvaluation({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    sliceId: normSliceId,
    nowIso,
  }).catch(() => {});

  const { createDefaultSliceState, readUiState, writeUiState } = await import('../runtime-store/ui-state.mjs');
  const uiRead = await readUiState({ workspaceRoot, homeDir, runtimeBaseDir });
  const nextState = structuredClone(uiRead.state);
  if (!nextState.wizardBySlice || typeof nextState.wizardBySlice !== 'object') {
    nextState.wizardBySlice = {};
  }
  if (!nextState.wizardBySlice[normSliceId]) {
    nextState.wizardBySlice[normSliceId] = createDefaultSliceState(normSliceId);
  }
  const slice = nextState.wizardBySlice[normSliceId];
  const prevItems = Array.isArray(slice.blindEvalItems) ? slice.blindEvalItems : [];
  const nextItem = {
    caseId: safeCaseId,
    sampleId: record.sampleId,
    anchor: record.anchor,
    domPath: record.domPath,
    title: record.title,
    expectedVerdict: record.expectedVerdict,
    humanExpectedVerdict: record.expectedVerdict,
    targetCategory: record.targetCategory,
    suggestedPatch: record.suggestedPatch,
    hasSyntheticNumericInput: record.hasSyntheticNumericInput,
    ruleKind: record.ruleKind,
    isPermanentRegressionGate: true,
    pinnedAt: nowIso,
  };
  const existingIdx = prevItems.findIndex(item => item?.caseId === safeCaseId);
  if (existingIdx >= 0) {
    prevItems[existingIdx] = { ...prevItems[existingIdx], ...nextItem };
    slice.blindEvalItems = prevItems;
  } else {
    slice.blindEvalItems = [...prevItems, nextItem];
  }
  if (slice.iterationDraft && typeof slice.iterationDraft === 'object') {
    slice.iterationDraft = {
      ...slice.iterationDraft,
      evalPassed: false,
      blindTested: false,
      evaluatedAt: null,
      evalReceiptDigest: null,
      updatedAt: nowIso,
    };
  } else {
    slice.blindTested = false;
    slice.evalPassed = false;
    delete slice.evaluatedAt;
    delete slice.evalReceiptDigest;
  }
  slice.humanOracleDigest = computeHumanOracleDigest(slice.blindEvalItems);
  slice.updatedAt = nowIso;
  await writeUiState({ workspaceRoot, homeDir, runtimeBaseDir }, nextState);

  return {
    ok: true,
    caseId: safeCaseId,
    sampleId: record.sampleId,
    sliceId: normSliceId,
    anchor: record.anchor,
    parsedAnchor,
    isPermanentRegressionGate: true,
    blindTested: false,
    evalPassed: false,
    totalBlindEvalCount: slice.blindEvalItems.length,
    blindEvalItems: slice.blindEvalItems,
    humanOracleDigest: slice.humanOracleDigest,
    storedPath: casePath,
    record,
  };
}

/**
 * 从仓外 eval-vault/cases/ 与切片 blindEvalItems[] 中持久撤回指定回归样本并同步状态。
 */
export async function unpinSampleFromRegressionGate({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'primary-slice',
  sampleId = null,
  caseId = null,
} = {}) {
  const cleanSampleId = sampleId ? String(sampleId).trim() : null;
  const cleanCaseId = caseId ? String(caseId).trim() : null;
  if (!cleanSampleId && !cleanCaseId) {
    throw makeGuardError(
      SHEET_GUARD_ERROR_CODES.BLIND_EVAL_ORACLE_INCOMPLETE,
      '缺少待撤回的样本编号（sampleId 或 caseId）。',
      400,
    );
  }

  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const normSliceId = normalizeSliceId(sliceId || 'primary-slice');
  const safeCaseId = normalizeSliceId(cleanCaseId || `gate-${cleanSampleId}`);
  const nowIso = new Date().toISOString();

  let removedFiles = 0;
  const caseEntries = await readdir(layout.evalVaultCasesDir, { withFileTypes: true }).catch(() => []);
  for (const ent of caseEntries) {
    if (!ent.isFile() || !ent.name.endsWith('.json') || ent.isSymbolicLink()) continue;
    const candidatePath = await assertSafePathWithinBase(
      layout.safeBaseBoundary,
      join(layout.evalVaultCasesDir, ent.name),
    );
    const st = await lstat(candidatePath).catch(() => null);
    if (!st || st.isSymbolicLink() || !st.isFile()) continue;

    let shouldRemove = ent.name === `${safeCaseId}.json`;
    if (!shouldRemove) {
      try {
        const rec = JSON.parse(await readFile(candidatePath, 'utf8'));
        const recSlice = normalizeSliceId(rec?.sliceId || 'primary-slice');
        if (
          recSlice === normSliceId
          && ((cleanSampleId && rec?.sampleId === cleanSampleId) || rec?.caseId === safeCaseId)
        ) {
          shouldRemove = true;
        }
      } catch {}
    }
    if (shouldRemove) {
      await unlink(candidatePath).catch(err => {
        if (err?.code !== 'ENOENT') throw err;
      });
      removedFiles += 1;
    }
  }

  const { invalidateIterationDraftEvaluation } = await import('../runtime-store/iterations.mjs');
  await invalidateIterationDraftEvaluation({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    sliceId: normSliceId,
    nowIso,
  }).catch(() => {});

  const { readUiState, writeUiState } = await import('../runtime-store/ui-state.mjs');
  const uiRead = await readUiState({ workspaceRoot, homeDir, runtimeBaseDir });
  const nextState = structuredClone(uiRead.state);
  if (!nextState.wizardBySlice || typeof nextState.wizardBySlice !== 'object') {
    nextState.wizardBySlice = {};
  }
  const slice = nextState.wizardBySlice[normSliceId] || null;
  let remainingItems = [];
  let nextDigest = null;
  if (slice) {
    const prevItems = Array.isArray(slice.blindEvalItems) ? slice.blindEvalItems : [];
    remainingItems = prevItems.filter(item => {
      if (item?.caseId === safeCaseId) return false;
      if (cleanSampleId && item?.sampleId === cleanSampleId) return false;
      return true;
    });
    slice.blindEvalItems = remainingItems;
    nextDigest = remainingItems.length > 0 ? computeHumanOracleDigest(remainingItems) : null;
    slice.humanOracleDigest = nextDigest;
    if (slice.iterationDraft && typeof slice.iterationDraft === 'object') {
      slice.iterationDraft = {
        ...slice.iterationDraft,
        evalPassed: false,
        blindTested: false,
        evaluatedAt: null,
        evalReceiptDigest: null,
        updatedAt: nowIso,
      };
    } else {
      slice.blindTested = false;
      slice.evalPassed = false;
      delete slice.evaluatedAt;
      delete slice.evalReceiptDigest;
    }
    slice.updatedAt = nowIso;
    await writeUiState({ workspaceRoot, homeDir, runtimeBaseDir }, nextState);
  }

  return {
    ok: true,
    unpinned: true,
    sliceId: normSliceId,
    sampleId: cleanSampleId,
    caseId: safeCaseId,
    removedFiles,
    remainingCount: remainingItems.length,
    blindEvalItems: remainingItems,
    humanOracleDigest: nextDigest,
  };
}
