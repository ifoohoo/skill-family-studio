// @requirement REQ-STUDIO-011
// @requirement REQ-STUDIO-019
// @feature STU014
// @feature STU022
// @scenario S-019
// @scenario S-027

/**
 * 盲测题库（eval-vault/cases/*.json）读取、迁移、原子更新与收据读取。
 */

import { randomUUID } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  assertSafePathWithinBase,
  createDefaultSliceState,
  ensureStudioRuntimeDirs,
  invalidateIterationDraftEvaluation,
  loadBoundCredentialSecrets,
  normalizeSliceId,
  readUiState,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
  writeUiState,
} from '../runtime-store.mjs';
import {
  computeHumanOracleDigest,
  maskPublicCloudNumericLiterals,
  maskSensitiveLiterals,
  resolveNumericThresholdSpec,
} from '../sheet-guard.mjs';

export const BLIND_EVAL_ERROR_CODES = Object.freeze({
  BLIND_EVAL_ORACLE_INCOMPLETE: 'BLIND_EVAL_ORACLE_INCOMPLETE',
  HUMAN_ORACLE_DIGEST_MISMATCH: 'HUMAN_ORACLE_DIGEST_MISMATCH',
  THRESHOLD_METADATA_REQUIRED: 'THRESHOLD_METADATA_REQUIRED',
  BLIND_EVAL_ENTRY_MISSING: 'BLIND_EVAL_ENTRY_MISSING',
  BLIND_EVAL_SUBPROCESS_FAILED: 'BLIND_EVAL_SUBPROCESS_FAILED',
});

export function makeBlindEvalResultError(code, message, statusCode = 400, extra = {}) {
  return {
    ok: false,
    passed: false,
    statusCode,
    code,
    error: message,
    message,
    ...extra,
  };
}

export function isInsideBase(baseReal, targetReal) {
  const normBase = baseReal === '/' ? '/' : `${baseReal}/`;
  return targetReal === baseReal || targetReal.startsWith(normBase);
}

export function normalizePosixRel(p) {
  return String(p ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
}

async function readJsonSafeNoFollow(baseDir, filePath) {
  try {
    await assertSafePathWithinBase(baseDir, filePath);
    const st = await lstat(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const parsed = JSON.parse(await readFile(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function formatBlindEvalTrackKey(track = 'release', sliceId = null) {
  if (track === 'draft') {
    return sliceId ? `draft-${normalizeSliceId(sliceId)}` : 'draft';
  }
  return 'release';
}

function maskCaseStructuredValue(val, maskOpts, seen = new Set()) {
  if (typeof val === 'string') return maskSensitiveLiterals(val, maskOpts);
  if (!val || typeof val !== 'object') return val;
  if (seen.has(val)) return null;
  seen.add(val);
  if (Array.isArray(val)) return val.map(v => maskCaseStructuredValue(v, maskOpts, seen));
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    out[k] = maskCaseStructuredValue(v, maskOpts, seen);
  }
  return out;
}

export function buildUiMirrorItem(rec) {
  const exp = rec.humanExpectedVerdict ?? rec.expectedVerdict ?? null;
  return {
    caseId: rec.caseId,
    sampleId: rec.sampleId || rec.caseId,
    ...(rec.anchor ? { anchor: rec.anchor } : {}),
    ...(rec.domPath ? { domPath: rec.domPath } : {}),
    title: rec.title || rec.caseId,
    expectedVerdict: exp,
    humanExpectedVerdict: exp,
    ...(rec.targetCategory ? { targetCategory: rec.targetCategory } : {}),
    ...(rec.suggestedPatch ? { suggestedPatch: rec.suggestedPatch } : {}),
    hasSyntheticNumericInput: Boolean(rec.hasSyntheticNumericInput),
    ...(rec.ruleKind ? { ruleKind: rec.ruleKind } : {}),
    ...(rec.isPermanentRegressionGate ? { isPermanentRegressionGate: true } : {}),
    ...(rec.pinnedAt ? { pinnedAt: rec.pinnedAt } : {}),
  };
}

/**
 * 从单源 eval-vault/cases/*.json 读取回归测试用例；
 * 仅当 eval-vault/cases/ 尚为空且 ui-state 存在历史遗留条目时，执行一次性受控迁移入库。
 */
export async function listEvalVaultCases({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const normSliceId = sliceId ? normalizeSliceId(sliceId) : null;

  const caseEntries = await readdir(layout.evalVaultCasesDir, { withFileTypes: true }).catch(() => []);
  const jsonEntries = caseEntries.filter(ent => ent.isFile() && ent.name.endsWith('.json') && !ent.isSymbolicLink());
  const migratedMarker = join(layout.evalVaultDir, '.migrated-from-ui.json');
  const alreadyMigrated = await lstat(migratedMarker).then(() => true).catch(() => false);

  let migratedFromUiState = false;
  if (jsonEntries.length === 0 && !alreadyMigrated) {
    const rawUiExists = await lstat(layout.uiStateFile).then(st => st.isFile() && !st.isSymbolicLink()).catch(() => false);
    if (rawUiExists) {
      const uiRead = await readUiState({ workspaceRoot, homeDir, runtimeBaseDir }).catch(() => null);
      const slicesObj = uiRead?.state?.wizardBySlice || {};
      const legacyRecords = [];
      for (const [sid, sliceData] of Object.entries(slicesObj)) {
        const items = Array.isArray(sliceData?.blindEvalItems) ? sliceData.blindEvalItems : [];
        for (const item of items) {
          if (!item || typeof item !== 'object') continue;
          const rawId = item.caseId || item.sampleId || `legacy-${legacyRecords.length + 1}`;
          const cid = normalizeSliceId(rawId);
          const exp = item.humanExpectedVerdict === 'allow' || item.humanExpectedVerdict === 'block'
            ? item.humanExpectedVerdict
            : (item.expectedVerdict === 'allow' || item.expectedVerdict === 'block' ? item.expectedVerdict : null);
          legacyRecords.push({
            schemaVersion: 1,
            caseId: cid,
            sliceId: normalizeSliceId(sid),
            sampleId: String(item.sampleId || cid),
            title: String(item.title || cid),
            expectedVerdict: exp,
            humanExpectedVerdict: exp,
            redactedExcerpt: String(item.redactedExcerpt || item.sampleInput || item.title || ''),
            ...(item.sampleInput ? { sampleInput: String(item.sampleInput) } : {}),
            hasSyntheticNumericInput: Boolean(item.hasSyntheticNumericInput),
            syntheticSampleInput: item.syntheticSampleInput ?? null,
            ruleKind: item.ruleKind || null,
            ruleThreshold: item.ruleThreshold ?? null,
            comparator: item.comparator || null,
            unit: item.unit || null,
            anchor: item.anchor || '',
            domPath: item.domPath || null,
            targetCategory: item.targetCategory || null,
            suggestedPatch: item.suggestedPatch || null,
            isPermanentRegressionGate: Boolean(item.isPermanentRegressionGate),
            migratedFromUiStateAt: new Date().toISOString(),
          });
        }
      }
      if (legacyRecords.length > 0) {
        await ensureStudioRuntimeDirs(layout);
        for (const rec of legacyRecords) {
          const targetPath = await assertSafePathWithinBase(
            layout.safeBaseBoundary,
            join(layout.evalVaultCasesDir, `${rec.caseId}.json`),
          );
          await writeAtomicWithFsync(targetPath, `${JSON.stringify(rec, null, 2)}\n`, {
            baseDir: layout.safeBaseBoundary,
            mode: 0o600,
          });
        }
        await writeAtomicWithFsync(
          migratedMarker,
          `${JSON.stringify({ migratedAt: new Date().toISOString(), count: legacyRecords.length })}\n`,
          { baseDir: layout.safeBaseBoundary, mode: 0o600 },
        ).catch(() => {});
        migratedFromUiState = true;
      }
    }
  }

  const finalEntries = migratedFromUiState
    ? await readdir(layout.evalVaultCasesDir, { withFileTypes: true }).catch(() => [])
    : caseEntries;

  const cases = [];
  for (const ent of finalEntries) {
    if (!ent.isFile() || !ent.name.endsWith('.json') || ent.isSymbolicLink()) continue;
    const full = join(layout.evalVaultCasesDir, ent.name);
    const rec = await readJsonSafeNoFollow(layout.safeBaseBoundary, full);
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
    const recSliceId = rec.sliceId ? normalizeSliceId(rec.sliceId) : null;
    if (normSliceId && recSliceId && recSliceId !== normSliceId) continue;
    const cid = normalizeSliceId(rec.caseId || basename(ent.name, '.json'));
    const exp = rec.humanExpectedVerdict === 'allow' || rec.humanExpectedVerdict === 'block'
      ? rec.humanExpectedVerdict
      : (rec.expectedVerdict === 'allow' || rec.expectedVerdict === 'block' ? rec.expectedVerdict : null);
    cases.push({
      ...rec,
      caseId: cid,
      sliceId: recSliceId,
      expectedVerdict: exp,
      humanExpectedVerdict: exp,
    });
  }

  cases.sort((a, b) => (a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0));

  const humanOracleDigest = computeHumanOracleDigest(
    cases.map(c => ({ caseId: c.caseId, humanExpectedVerdict: c.humanExpectedVerdict ?? c.expectedVerdict ?? null })),
  );

  return {
    ok: true,
    cases,
    totalCount: cases.length,
    humanOracleDigest,
    evalVaultCasesDir: layout.evalVaultCasesDir,
    migratedFromUiState,
  };
}

/**
 * 原子新增或更新单源 eval-vault/cases/<caseId>.json，并单向同步 ui-state.json 只读镜像（不破坏 v1 稳定态）。
 */
export async function upsertEvalVaultCase({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  caseId = null,
  sliceId = 'primary-slice',
  sampleId = null,
  title = '',
  originalExcerpt = '',
  redactedExcerpt = '',
  sampleInput = null,
  expectedVerdict = undefined,
  humanExpectedVerdict = undefined,
  endpointTier = null,
  extraSecrets = [],
  ruleKind = undefined,
  ruleThreshold = undefined,
  comparator = undefined,
  unit = undefined,
  delta = undefined,
  anchor = undefined,
  domPath = undefined,
  targetCategory = undefined,
  suggestedPatch = undefined,
  isPermanentRegressionGate = undefined,
  resetDraftEval = true,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);

  const normSliceId = sliceId ? normalizeSliceId(sliceId) : 'primary-slice';
  const safeCaseId = normalizeSliceId(caseId || (sampleId ? `case-${sampleId}` : `case-${Date.now().toString(36)}-${randomUUID().slice(0, 4)}`));
  const targetPath = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.evalVaultCasesDir, `${safeCaseId}.json`),
  );

  const existing = (await readJsonSafeNoFollow(layout.safeBaseBoundary, targetPath)) || {};
  const uiReadBefore = await readUiState({ workspaceRoot, homeDir, runtimeBaseDir }).catch(() => null);
  const resolvedTier = endpointTier
    ? (endpointTier === 'public_cloud' ? 'public_cloud' : 'intranet_private')
    : (uiReadBefore?.state?.securityTier === 'intranet' ? 'intranet_private' : 'public_cloud');

  const bound = await loadBoundCredentialSecrets({ homeDir, runtimeBaseDir }).catch(() => ({ secretLiterals: [] }));
  const mergedSecrets = [...new Set([
    ...(Array.isArray(extraSecrets) ? extraSecrets : []),
    ...(bound.secretLiterals || []),
  ])];
  const maskOpts = { extraSecrets: mergedSecrets, endpointTier: resolvedTier };

  let resolvedVerdict = null;
  const candidateVerdict = humanExpectedVerdict !== undefined ? humanExpectedVerdict : expectedVerdict;
  if (candidateVerdict !== undefined) {
    resolvedVerdict = candidateVerdict === 'allow' ? 'allow' : (candidateVerdict === 'block' ? 'block' : null);
  } else if (existing.humanExpectedVerdict === 'allow' || existing.humanExpectedVerdict === 'block') {
    resolvedVerdict = existing.humanExpectedVerdict;
  } else if (existing.expectedVerdict === 'allow' || existing.expectedVerdict === 'block') {
    resolvedVerdict = existing.expectedVerdict;
  }

  const effRuleKind = ruleKind !== undefined ? ruleKind : (existing.ruleKind ?? null);
  const effThreshold = ruleThreshold !== undefined ? ruleThreshold : existing.ruleThreshold;
  const effComparator = comparator !== undefined ? comparator : (existing.comparator ?? null);
  const effUnit = unit !== undefined ? unit : (existing.unit ?? '');
  const effDelta = delta !== undefined ? delta : (existing.delta ?? 1);

  const thresholdMeta = resolveNumericThresholdSpec({
    ruleKind: effRuleKind,
    endpointTier: resolvedTier,
    ruleThreshold: effThreshold,
    comparator: effComparator,
    unit: effUnit,
    delta: effDelta,
    expectedVerdict: resolvedVerdict === 'allow' ? 'allow' : 'block',
    extraSecrets: mergedSecrets,
  });

  const rawExcerpt = redactedExcerpt || originalExcerpt || existing.redactedExcerpt || '';
  let cleanExcerpt = maskSensitiveLiterals(String(rawExcerpt), maskOpts);
  if (resolvedTier === 'public_cloud') {
    cleanExcerpt = maskPublicCloudNumericLiterals(cleanExcerpt);
  }

  let cleanSampleInput = null;
  if (thresholdMeta.hasSyntheticNumericInput) {
    cleanSampleInput = thresholdMeta.syntheticSampleInput;
  } else if (sampleInput !== null && sampleInput !== undefined) {
    cleanSampleInput = maskSensitiveLiterals(String(sampleInput), maskOpts);
    if (resolvedTier === 'public_cloud') {
      cleanSampleInput = maskPublicCloudNumericLiterals(cleanSampleInput);
    }
  } else if (existing.sampleInput !== undefined && existing.sampleInput !== null) {
    cleanSampleInput = maskSensitiveLiterals(String(existing.sampleInput), maskOpts);
    if (resolvedTier === 'public_cloud') {
      cleanSampleInput = maskPublicCloudNumericLiterals(cleanSampleInput);
    }
  }

  const nowIso = new Date().toISOString();
  const effAnchor = anchor !== undefined ? anchor : (existing.anchor || '');
  const effDomPath = domPath !== undefined ? domPath : (existing.domPath || null);
  const effTitle = title ? title : (existing.title || safeCaseId);
  const effSampleId = sampleId !== null ? sampleId : (existing.sampleId || safeCaseId);
  const effTargetCategory = targetCategory !== undefined ? targetCategory : (existing.targetCategory || null);
  const effPatch = suggestedPatch !== undefined ? suggestedPatch : (existing.suggestedPatch || null);

  const record = {
    schemaVersion: 1,
    caseId: safeCaseId,
    sliceId: sliceId ? normSliceId : (existing.sliceId || null),
    sampleId: maskSensitiveLiterals(String(effSampleId), maskOpts),
    title: maskSensitiveLiterals(String(effTitle), maskOpts),
    expectedVerdict: resolvedVerdict,
    humanExpectedVerdict: resolvedVerdict,
    redactedExcerpt: cleanExcerpt,
    ...(cleanSampleInput !== null ? { sampleInput: cleanSampleInput } : {}),
    hasSyntheticNumericInput: thresholdMeta.hasSyntheticNumericInput,
    syntheticSampleInput: thresholdMeta.syntheticSampleInput,
    ruleKind: thresholdMeta.ruleKind,
    ruleThreshold: thresholdMeta.ruleThreshold,
    comparator: thresholdMeta.comparator,
    unit: thresholdMeta.unit || null,
    delta: thresholdMeta.delta ?? null,
    endpointTier: resolvedTier,
    anchor: maskSensitiveLiterals(String(effAnchor), maskOpts),
    domPath: effDomPath ? maskSensitiveLiterals(String(effDomPath), maskOpts) : null,
    targetCategory: effTargetCategory ? maskSensitiveLiterals(String(effTargetCategory), maskOpts) : null,
    suggestedPatch: effPatch ? maskCaseStructuredValue(effPatch, maskOpts) : null,
    isPermanentRegressionGate: Boolean(
      isPermanentRegressionGate !== undefined ? isPermanentRegressionGate : existing.isPermanentRegressionGate,
    ),
    createdAt: existing.createdAt || nowIso,
    updatedAt: nowIso,
  };

  await writeAtomicWithFsync(targetPath, `${JSON.stringify(record, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
    mode: 0o600,
  });

  if (resetDraftEval) {
    await invalidateIterationDraftEvaluation({
      workspaceRoot,
      homeDir,
      runtimeBaseDir,
      sliceId: normSliceId,
      nowIso,
    }).catch(() => {});
  }

  // 单向更新 ui-state.json 只读镜像（保留 v1 正式版 evalPassed / blindTested 零污染）
  const { cases: sliceCases, humanOracleDigest } = await listEvalVaultCases({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    sliceId: normSliceId,
  });

  const uiRead = await readUiState({ workspaceRoot, homeDir, runtimeBaseDir });
  const nextState = structuredClone(uiRead.state);
  if (!nextState.wizardBySlice || typeof nextState.wizardBySlice !== 'object') {
    nextState.wizardBySlice = {};
  }
  if (!nextState.wizardBySlice[normSliceId]) {
    nextState.wizardBySlice[normSliceId] = createDefaultSliceState(normSliceId);
  }
  const uiSlice = nextState.wizardBySlice[normSliceId];
  uiSlice.blindEvalItems = sliceCases.map(buildUiMirrorItem);
  uiSlice.humanOracleDigest = humanOracleDigest;
  if (uiSlice.iterationDraft && typeof uiSlice.iterationDraft === 'object') {
    if (resetDraftEval) {
      uiSlice.iterationDraft = {
        ...uiSlice.iterationDraft,
        evalPassed: false,
        blindTested: false,
        evaluatedAt: null,
        evalReceiptDigest: null,
        updatedAt: nowIso,
      };
    }
  } else if (resetDraftEval) {
    uiSlice.blindTested = false;
    uiSlice.evalPassed = false;
    delete uiSlice.evaluatedAt;
    delete uiSlice.evalReceiptDigest;
  }
  uiSlice.updatedAt = nowIso;
  await writeUiState({ workspaceRoot, homeDir, runtimeBaseDir }, nextState);

  return {
    ok: true,
    caseId: safeCaseId,
    sliceId: normSliceId,
    storedPath: targetPath,
    record,
    blindEvalItems: uiSlice.blindEvalItems,
    humanOracleDigest,
  };
}

/**
 * 读取指定轨道（release 或 draft-<sliceId>）的独立盲测收据。
 */
export async function readBlindEvalReceipt({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  track = 'release',
  sliceId = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const trackKey = formatBlindEvalTrackKey(track, sliceId);
  const receiptPath = join(layout.evalVaultDir, 'receipts', `${layout.rootDigest}-${trackKey}.json`);
  const parsed = await readJsonSafeNoFollow(layout.safeBaseBoundary, receiptPath);
  if (parsed) return parsed;
  if (track === 'draft' && sliceId) {
    const fallbackPath = join(layout.evalVaultDir, 'receipts', `${layout.rootDigest}-draft.json`);
    return readJsonSafeNoFollow(layout.safeBaseBoundary, fallbackPath);
  }
  return null;
}
