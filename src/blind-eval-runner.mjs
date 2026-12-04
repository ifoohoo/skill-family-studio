// @requirement REQ-STUDIO-011
// @requirement REQ-STUDIO-019
// @feature STU014
// @feature STU022
// @scenario S-019
// @scenario S-027

import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants as fsConstants, existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';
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
} from './runtime-store.mjs';
import {
  computeHumanOracleDigest,
  maskPublicCloudNumericLiterals,
  maskSensitiveLiterals,
  resolveNumericThresholdSpec,
} from './sheet-guard.mjs';

export const BLIND_EVAL_ERROR_CODES = Object.freeze({
  BLIND_EVAL_ORACLE_INCOMPLETE: 'BLIND_EVAL_ORACLE_INCOMPLETE',
  HUMAN_ORACLE_DIGEST_MISMATCH: 'HUMAN_ORACLE_DIGEST_MISMATCH',
  THRESHOLD_METADATA_REQUIRED: 'THRESHOLD_METADATA_REQUIRED',
  BLIND_EVAL_ENTRY_MISSING: 'BLIND_EVAL_ENTRY_MISSING',
  BLIND_EVAL_SUBPROCESS_FAILED: 'BLIND_EVAL_SUBPROCESS_FAILED',
});

const EXCLUDED_SCAN_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  '.artifact-graph',
  '.artifacts',
  '.runs',
  '.cache',
  '.skill-family-studio',
  '.worktrees',
  '.tmp',
  'eval-vault',
  'private-samples',
  'runtime',
  'appdata',
  'build-env',
  'target',
]);

const BUSINESS_CODE_EXT_RE = /\.(?:mjs|cjs|js|ts|py)$/i;
const TEST_FILE_EXT_RE = /\.test\.(?:mjs|cjs|js|ts)$/i;

function makeBlindEvalResultError(code, message, statusCode = 400, extra = {}) {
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

function isInsideBase(baseReal, targetReal) {
  const normBase = baseReal === '/' ? '/' : `${baseReal}/`;
  return targetReal === baseReal || targetReal.startsWith(normBase);
}

function normalizePosixRel(p) {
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

function buildUiMirrorItem(rec) {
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

async function scanOverlayAndRepoTree({ repoReal, draftFilesOverlayDir = null }) {
  const filesMap = new Map(); // relPosix -> { absPath, source: 'repo'|'overlay' }

  const walk = async (rootDir, sourceKind) => {
    const startSt = await lstat(rootDir).catch(() => null);
    if (!startSt || startSt.isSymbolicLink() || !startSt.isDirectory()) return;
    const rootResolved = await realpath(rootDir).catch(() => null);
    if (!rootResolved) return;

    const visit = async absDir => {
      const entries = await readdir(absDir, { withFileTypes: true }).catch(() => []);
      for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (EXCLUDED_SCAN_DIRS.has(ent.name) || ent.isSymbolicLink()) continue;
        if (ent.name.startsWith('.') && ent.name !== '.studio-workspace.json') continue;
        const full = join(absDir, ent.name);
        const st = await lstat(full).catch(() => null);
        if (!st || st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
          await visit(full);
        } else if (st.isFile()) {
          const rel = normalizePosixRel(relative(rootResolved, full));
          if (rel && !rel.split('/').includes('..')) {
            filesMap.set(rel, { absPath: full, source: sourceKind });
          }
        }
      }
    };
    await visit(rootResolved);
  };

  await walk(repoReal, 'repo');
  if (draftFilesOverlayDir) {
    await walk(resolve(String(draftFilesOverlayDir)), 'overlay');
  }
  return filesMap;
}

/**
 * 纯文档仓库豁免判定：同时扫描主仓与草稿叠加目录，确认无 eval-vault/cases/*.json、无任何 SKILL.md、
 * 无盲测脚本、且无 .mjs/.js/.ts/.py 业务源码时才返回 true。
 */
export async function isPureDocsExemptRepo({
  repoReal,
  draftFilesOverlayDir = null,
  evalVaultCasesDir = null,
} = {}) {
  const resolvedRepo = await realpath(resolve(String(repoReal || '.'))).catch(() => resolve(String(repoReal || '.')));

  if (evalVaultCasesDir) {
    const ents = await readdir(evalVaultCasesDir, { withFileTypes: true }).catch(() => []);
    if (ents.some(e => e.isFile() && e.name.endsWith('.json') && !e.isSymbolicLink())) {
      return false;
    }
  }

  for (const rootCandidate of [resolvedRepo, draftFilesOverlayDir].filter(Boolean)) {
    const inRepoCases = join(resolve(String(rootCandidate)), 'eval-vault', 'cases');
    const inRepoEnts = await readdir(inRepoCases, { withFileTypes: true }).catch(() => []);
    if (inRepoEnts.some(e => e.isFile() && e.name.endsWith('.json') && !e.isSymbolicLink())) {
      return false;
    }
  }

  const filesMap = await scanOverlayAndRepoTree({
    repoReal: resolvedRepo,
    draftFilesOverlayDir,
  });

  for (const [rel, meta] of filesMap.entries()) {
    const base = basename(rel);
    if (base === 'SKILL.md' || base.toLowerCase() === 'skill.md') {
      return false;
    }
    if (rel === 'scripts/blind-eval.mjs' || rel === 'src/blind-eval.mjs') {
      return false;
    }
    if (BUSINESS_CODE_EXT_RE.test(base)) {
      return false;
    }
    if (base === 'package.json') {
      try {
        const pkg = JSON.parse(await readFile(meta.absPath, 'utf8'));
        if (pkg?.studio?.blindEvalEntry) return false;
      } catch {}
    }
  }

  return true;
}

function resolveSafeOverlayOrRepoRel(relRaw) {
  const norm = normalizePosixRel(relRaw).replace(/^\.\//, '');
  if (!norm || isAbsolute(norm) || norm.includes('\0') || norm.split('/').includes('..')) {
    return null;
  }
  return norm;
}

async function resolveBlindEvalEntryAndCodePresence({ repoReal, draftFilesOverlayDir = null }) {
  const filesMap = await scanOverlayAndRepoTree({ repoReal, draftFilesOverlayDir });

  let pkgBlindEntry = null;
  const pkgInfo = filesMap.get('package.json');
  if (pkgInfo) {
    try {
      const pkg = JSON.parse(await readFile(pkgInfo.absPath, 'utf8'));
      if (typeof pkg?.studio?.blindEvalEntry === 'string' && pkg.studio.blindEvalEntry.trim()) {
        pkgBlindEntry = resolveSafeOverlayOrRepoRel(pkg.studio.blindEvalEntry.trim());
      }
    } catch {}
  }

  const entryCandidates = [
    pkgBlindEntry,
    'scripts/blind-eval.mjs',
    'src/blind-eval.mjs',
  ].filter(Boolean);

  let resolvedEntryRel = null;
  for (const rel of entryCandidates) {
    if (filesMap.has(rel)) {
      resolvedEntryRel = rel;
      break;
    }
  }

  let hasBusinessSource = false;
  const skillMdEntries = [];
  for (const [rel, meta] of filesMap.entries()) {
    const base = basename(rel);
    if (base === 'SKILL.md') {
      skillMdEntries.push({ rel, absPath: meta.absPath });
    }
    if (rel === resolvedEntryRel) continue;
    if (TEST_FILE_EXT_RE.test(base)) continue;
    if (
      (rel.startsWith('src/') || rel.startsWith('scripts/') || /^packages\/[^/]+\/src\//.test(rel) || !rel.includes('/'))
      && BUSINESS_CODE_EXT_RE.test(base)
      && rel !== 'scripts/blind-eval.mjs'
      && rel !== 'src/blind-eval.mjs'
    ) {
      hasBusinessSource = true;
    }
  }

  return {
    filesMap,
    resolvedEntryRel,
    hasBusinessSource,
    skillMdEntries,
  };
}

async function linkReadonlyNodeModules(targetRepoDir, repoReal) {
  const candidates = [
    { src: join(repoReal, 'node_modules'), dest: join(targetRepoDir, 'node_modules'), boundary: repoReal },
    { src: join(dirname(repoReal), 'node_modules'), dest: join(dirname(targetRepoDir), 'node_modules'), boundary: dirname(repoReal) },
  ];
  if (!existsSync(join(dirname(repoReal), 'node_modules')) && existsSync(join(dirname(dirname(repoReal)), 'node_modules'))) {
    candidates.push({
      src: join(dirname(dirname(repoReal)), 'node_modules'),
      dest: join(dirname(targetRepoDir), 'node_modules'),
      boundary: dirname(dirname(repoReal)),
    });
  }
  for (const item of candidates) {
    if (!existsSync(item.src) || existsSync(item.dest)) continue;
    const realNm = await realpath(item.src).catch(() => null);
    if (!realNm) continue;
    const boundaryReal = await realpath(item.boundary).catch(() => resolve(item.boundary));
    if (!isInsideBase(boundaryReal, realNm)) continue;
    await symlink(realNm, item.dest, process.platform === 'win32' ? 'junction' : 'dir').catch(() => {});
  }
}

async function materializeSandboxForDraft({ repoReal, filesMap }) {
  const container = await realpath(await mkdtemp(join(tmpdir(), 'sfs-blind-sandbox-')));
  const workDir = join(container, basename(repoReal) || 'repo');
  await mkdir(workDir, { recursive: true });

  const copyEntries = [];
  for (const [rel, meta] of filesMap.entries()) {
    const destAbs = await assertSafePathWithinBase(workDir, join(workDir, rel));
    await mkdir(dirname(destAbs), { recursive: true });
    const raw = await readFile(meta.absPath);
    await writeAtomicWithFsync(destAbs, raw, { baseDir: workDir });
    copyEntries.push(rel);
  }

  await linkReadonlyNodeModules(workDir, repoReal);
  return {
    workDir,
    cleanup: () => rm(container, { recursive: true, force: true }).catch(() => {}),
  };
}

function buildMinimalSubprocessEnv() {
  const effectivePath = `${dirname(process.execPath)}${delimiter}${process.env.PATH || ''}`;
  return {
    PATH: effectivePath,
    HOME: tmpdir(),
    TMPDIR: tmpdir(),
    LANG: process.env.LANG || 'C.UTF-8',
    CI: '1',
    NO_COLOR: '1',
  };
}

async function spawnBlindEvalSubprocess({ entryAbsPath, cwd, payload, timeoutMs = 30_000, extraSecrets = [] }) {
  return new Promise(resolvePromise => {
    const child = spawn(process.execPath, [entryAbsPath], {
      cwd,
      shell: false,
      env: buildMinimalSubprocessEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const stdoutChunks = [];
    const stderrChunks = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGKILL'); } catch {}
      resolvePromise({
        ok: false,
        timedOut: true,
        exitCode: 124,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: maskSensitiveLiterals(Buffer.concat(stderrChunks).toString('utf8'), { extraSecrets }),
      });
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.on('data', chunk => stdoutChunks.push(chunk));
    child.stderr?.on('data', chunk => stderrChunks.push(chunk));

    child.once('error', err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({
        ok: false,
        exitCode: 1,
        stdout: '',
        stderr: maskSensitiveLiterals(err?.message || 'spawn error', { extraSecrets }),
      });
    });

    child.once('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const stdoutText = Buffer.concat(stdoutChunks).toString('utf8').trim();
      const stderrText = maskSensitiveLiterals(Buffer.concat(stderrChunks).toString('utf8').trim(), { extraSecrets });
      if (code !== 0) {
        resolvePromise({
          ok: false,
          exitCode: code ?? 1,
          stdout: stdoutText,
          stderr: stderrText,
        });
        return;
      }

      let parsed = null;
      try {
        parsed = JSON.parse(stdoutText);
      } catch {
        const lines = stdoutText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        for (let i = lines.length - 1; i >= 0; i -= 1) {
          try {
            parsed = JSON.parse(lines[i]);
            break;
          } catch {}
        }
      }
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.verdicts)) {
        resolvePromise({
          ok: false,
          exitCode: 0,
          malformedJson: true,
          stdout: stdoutText,
          stderr: stderrText,
        });
        return;
      }

      resolvePromise({
        ok: true,
        exitCode: 0,
        verdicts: parsed.verdicts,
        stderr: stderrText,
      });
    });

    try {
      child.stdin.write(`${JSON.stringify(payload)}\n`);
      child.stdin.end();
    } catch {}
  });
}

function evaluatePureSkillMdDeterministically(skillMdTexts, sanitizedItems) {
  const combinedMd = skillMdTexts.join('\n');
  const maxThresholds = [];
  const minThresholds = [];
  const forbiddenKeywords = new Set([
    '超标',
    '超限',
    '超额',
    '漏开发票',
    '漏发票',
    '未附发票',
    '缺少发票',
    '违规',
    '造假',
    '伪造',
    '越权',
    '黑名单',
    '底价外泄',
    '未批先采',
  ]);

  const lines = combinedMd.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const isConstraintLine = /(?:严禁|禁止|不得|不可|拦截|驳回|超标|上限|封顶|阈值|红线|不超过|不低于|<=|>=|<|>)/.test(line);
    if (!isConstraintLine) continue;

    // 提取上限数字红线，如 "超过 500 元" / "上限 500" / "<= 500" / "> 500"
    let m;
    const maxRe = /(?:不超过|上限|封顶|<=|不得超过|不可超过|超过|高于|>)\s*(\d+(?:\.\d+)?)/g;
    while ((m = maxRe.exec(line)) !== null) {
      const val = Number(m[1]);
      if (Number.isFinite(val)) maxThresholds.push(val);
    }
    const minRe = /(?:不低于|下限|至少|>=|低于|<)\s*(\d+(?:\.\d+)?)/g;
    while ((m = minRe.exec(line)) !== null) {
      const val = Number(m[1]);
      if (Number.isFinite(val)) minThresholds.push(val);
    }

    // 提取禁用短语条款中的核心词
    const clauseMatch = /(?:严禁|禁止|不得|不可|拦截|驳回)(?:出现|存在|放行|通过)?([^，。；;\n]{2,18})/g;
    let cm;
    while ((cm = clauseMatch.exec(line)) !== null) {
      const phrase = cm[1].trim().replace(/^[的了与及]/, '');
      if (phrase.length >= 2 && phrase.length <= 14 && !/^\d+$/.test(phrase)) {
        forbiddenKeywords.add(phrase);
      }
    }
  }

  return sanitizedItems.map(item => {
    const text = String(item.sampleInput || '');
    if (!combinedMd.trim() || !text.trim()) {
      return { caseId: item.caseId, actual: null };
    }

    // 检查显式数值门槛是否超限（若样例带了 ruleThreshold 与 comparator）
    if (item.hasSyntheticNumericInput && item.ruleThreshold !== null && item.comparator) {
      const nums = (text.match(/-?\d+(?:\.\d+)?/g) || []).map(Number).filter(Number.isFinite);
      const val = nums.length > 0 ? nums[nums.length - 1] : null;
      if (val !== null) {
        const th = Number(item.ruleThreshold);
        const blocked = (
          (item.comparator === '>' && val > th)
          || (item.comparator === '>=' && val >= th)
          || (item.comparator === '<' && val < th)
          || (item.comparator === '<=' && val <= th)
        );
        return { caseId: item.caseId, actual: blocked ? 'block' : 'allow' };
      }
    }

    // 检查纯文本中的红线关键词或数值阈值违背
    for (const kw of forbiddenKeywords) {
      const idx = text.indexOf(kw);
      if (idx >= 0) {
        const before = text.slice(Math.max(0, idx - 3), idx);
        if (!/(?:无|未|非|不|排除)$/.test(before)) {
          return { caseId: item.caseId, actual: 'block' };
        }
      }
    }

    const numMatches = (text.match(/\d+(?:\.\d+)?/g) || []).map(Number).filter(Number.isFinite);
    for (const n of numMatches) {
      if (maxThresholds.some(maxVal => n > maxVal && maxVal > 0)) {
        return { caseId: item.caseId, actual: 'block' };
      }
    }

    return { caseId: item.caseId, actual: 'allow' };
  });
}

function isNumericComparisonCase(rec) {
  if (!rec || typeof rec !== 'object') return false;
  if (rec.ruleKind === 'numeric_threshold') return true;
  if (rec.isNumericComparisonRule === true || rec.requiresNumericThreshold === true) return true;
  if (
    rec.hasSyntheticNumericInput === false
    && String(rec.sampleInput ?? rec.redactedExcerpt ?? '').includes('[已脱敏数值]')
    && /(?:>|>=|<|<=|超过|高于|低于|上限|门槛)/.test(`${rec.title || ''} ${rec.sampleInput || ''} ${rec.redactedExcerpt || ''}`)
  ) {
    return true;
  }
  return false;
}

/**
 * 标准无小抄盲测执行器：
 * 1. 唯一从 eval-vault/cases/*.json 读取全量题集与服务端上一份收据 baselineScore；
 * 2. 解析 package.json#studio.blindEvalEntry -> scripts/blind-eval.mjs -> src/blind-eval.mjs；
 * 3. 若有业务源码却无入口，返回 422 BLIND_EVAL_ENTRY_MISSING；
 * 4. 剥离预期答案传给禁网标准子进程 JSON ABI，全部命中且无退步才写独立盲测收据。
 */
export async function executeBlindEvalSuite({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  repoRoot = null,
  repoId = null,
  reviewsPath = null,
  runtimeDir = null,
  track = 'release',
  sliceId = null,
  draftFilesOverlayDir = null,
  compositeFingerprint = null,
  endpointTier = null,
  extraSecrets = [],
  timeoutMs = 30_000,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);

  const normSliceId = sliceId ? normalizeSliceId(sliceId) : 'primary-slice';
  const cleanTrack = track === 'draft' ? 'draft' : 'release';

  const uiRead = await readUiState({ workspaceRoot, homeDir, runtimeBaseDir }).catch(() => null);
  const resolvedTier = endpointTier
    ? (endpointTier === 'public_cloud' ? 'public_cloud' : 'intranet_private')
    : (uiRead?.state?.securityTier === 'intranet' ? 'intranet_private' : 'public_cloud');

  const bound = await loadBoundCredentialSecrets({ homeDir, runtimeBaseDir }).catch(() => ({ secretLiterals: [] }));
  const mergedSecrets = [...new Set([
    ...(Array.isArray(extraSecrets) ? extraSecrets : []),
    ...(bound.secretLiterals || []),
  ])];

  // 若草稿轨道未显式传 overlay dir，自动探测 iteration-drafts/<sliceId>/files
  let effectiveOverlayDir = draftFilesOverlayDir ? resolve(String(draftFilesOverlayDir)) : null;
  if (cleanTrack === 'draft' && !effectiveOverlayDir) {
    const candidateFilesDir = join(layout.iterationDraftsDir, normSliceId, 'files');
    const st = await lstat(candidateFilesDir).catch(() => null);
    if (st && st.isDirectory() && !st.isSymbolicLink()) {
      effectiveOverlayDir = candidateFilesDir;
    }
  }

  const vaultRes = await listEvalVaultCases({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    sliceId: sliceId ? normSliceId : null,
  });
  const cases = vaultRes.cases;

  if (cases.length === 0) {
    return makeBlindEvalResultError(
      BLIND_EVAL_ERROR_CODES.BLIND_EVAL_ORACLE_INCOMPLETE,
      '盲测题库 eval-vault/cases/ 为空，请先至少导入或新增 1 道人工定标测试样例。',
      400,
      { totalCount: 0, latestScore: { passed: 0, total: 0 } },
    );
  }

  const uncalibratedCaseIds = cases
    .filter(c => c.humanExpectedVerdict !== 'allow' && c.humanExpectedVerdict !== 'block')
    .map(c => c.caseId);
  if (uncalibratedCaseIds.length > 0) {
    return makeBlindEvalResultError(
      BLIND_EVAL_ERROR_CODES.BLIND_EVAL_ORACLE_INCOMPLETE,
      `尚有 ${uncalibratedCaseIds.length} 道盲测样本未人工点选预期结论（${uncalibratedCaseIds.join('、')}），严禁由 AI 自行判对。`,
      400,
      { uncalibratedCaseIds },
    );
  }

  // 公网数值门槛拦截：严禁拿 '[已脱敏数值]' 送入数值比对规则盲跑
  if (resolvedTier === 'public_cloud') {
    const missingThresholdCases = cases.filter(c => isNumericComparisonCase(c) && !c.hasSyntheticNumericInput);
    if (missingThresholdCases.length > 0) {
      return makeBlindEvalResultError(
        BLIND_EVAL_ERROR_CODES.THRESHOLD_METADATA_REQUIRED,
        `公网模式下数值比对用例（${missingThresholdCases.map(c => c.caseId).join('、')}）缺少显式门槛声明（ruleThreshold 与 comparator），严禁仅凭脱敏占位符重放。`,
        422,
        { caseIds: missingThresholdCases.map(c => c.caseId) },
      );
    }
  }

  // 解析入口与业务源码存在性
  const {
    filesMap,
    resolvedEntryRel,
    hasBusinessSource,
    skillMdEntries,
  } = await resolveBlindEvalEntryAndCodePresence({
    repoReal: layout.rootReal,
    draftFilesOverlayDir: effectiveOverlayDir,
  });

  if (!resolvedEntryRel && hasBusinessSource) {
    return makeBlindEvalResultError(
      BLIND_EVAL_ERROR_CODES.BLIND_EVAL_ENTRY_MISSING,
      '检测到项目包含 src/*.mjs 或 src/*.py 业务源码，但缺少标准盲测入口（package.json#studio.blindEvalEntry / scripts/blind-eval.mjs / src/blind-eval.mjs）。',
      422,
    );
  }

  // 读取上一份服务端正式盲测收据的 baselineScore
  const prevReceipt = await readBlindEvalReceipt({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    track: cleanTrack,
    sliceId: normSliceId,
  });
  const baselineScore = prevReceipt?.latestScore || prevReceipt?.baselineScore || null;

  // 严格剥离人类预期答案后构造盲跑载荷
  const sanitizedItems = cases.map(c => ({
    caseId: c.caseId,
    sampleId: c.sampleId || c.caseId,
    sampleInput: maskSensitiveLiterals(
      String(
        c.hasSyntheticNumericInput && c.syntheticSampleInput
          ? c.syntheticSampleInput
          : (c.sampleInput ?? c.redactedExcerpt ?? ''),
      ),
      { extraSecrets: mergedSecrets, endpointTier: resolvedTier },
    ),
    ...(c.anchor ? { anchor: c.anchor } : {}),
    ...(c.domPath ? { domPath: c.domPath } : {}),
    ...(c.targetCategory ? { targetCategory: c.targetCategory } : {}),
    ...(c.hasSyntheticNumericInput ? {
      hasSyntheticNumericInput: true,
      ruleKind: c.ruleKind,
      ruleThreshold: c.ruleThreshold,
      comparator: c.comparator,
      unit: c.unit || null,
    } : {}),
  }));

  let verdicts = [];
  if (resolvedEntryRel) {
    let cleanupSandbox = null;
    try {
      let execCwd = layout.rootReal;
      let entryAbsPath = join(layout.rootReal, resolvedEntryRel);
      if (effectiveOverlayDir) {
        const sandbox = await materializeSandboxForDraft({ repoReal: layout.rootReal, filesMap });
        cleanupSandbox = sandbox.cleanup;
        execCwd = sandbox.workDir;
        entryAbsPath = join(sandbox.workDir, resolvedEntryRel);
      }
      const subRes = await spawnBlindEvalSubprocess({
        entryAbsPath,
        cwd: execCwd,
        payload: { strictRecipeFree: true, items: sanitizedItems },
        timeoutMs,
        extraSecrets: mergedSecrets,
      });
      if (!subRes.ok) {
        return makeBlindEvalResultError(
          BLIND_EVAL_ERROR_CODES.BLIND_EVAL_SUBPROCESS_FAILED,
          subRes.malformedJson
            ? `盲测入口 ${resolvedEntryRel} 输出非合法 JSON（须包含 verdicts 数组）。`
            : `盲测入口 ${resolvedEntryRel} 执行失败（exitCode=${subRes.exitCode}）：${subRes.stderr || '无错误输出'}`,
          422,
          { entryPath: resolvedEntryRel, exitCode: subRes.exitCode, stderr: subRes.stderr },
        );
      }
      verdicts = subRes.verdicts;
    } finally {
      if (cleanupSandbox) await cleanupSandbox();
    }
  } else {
    const skillMdTexts = [];
    for (const sEntry of skillMdEntries) {
      try {
        skillMdTexts.push(await readFile(sEntry.absPath, 'utf8'));
      } catch {}
    }
    verdicts = evaluatePureSkillMdDeterministically(skillMdTexts, sanitizedItems);
  }

  const verdictMap = new Map(
    verdicts
      .filter(v => v && v.caseId)
      .map(v => [normalizeSliceId(v.caseId), v.actual]),
  );

  let passedCount = 0;
  const evaluatedItems = cases.map(c => {
    const actual = verdictMap.get(c.caseId) ?? null;
    const expected = c.humanExpectedVerdict ?? c.expectedVerdict;
    const isMatch = actual === expected;
    if (isMatch) passedCount += 1;
    return {
      caseId: c.caseId,
      sampleId: c.sampleId || c.caseId,
      expectedVerdict: expected,
      actualVerdict: actual,
      passed: isMatch,
    };
  });

  const total = cases.length;
  const latestScore = { passed: passedCount, total };
  const hasRegression = baselineScore
    ? (passedCount / total) < (baselineScore.passed / Math.max(1, baselineScore.total))
    : false;
  const allPassed = passedCount === total && total > 0 && !hasRegression;

  const evaluatedAt = new Date().toISOString();
  const trackKey = formatBlindEvalTrackKey(cleanTrack, normSliceId);
  const receiptPath = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.evalVaultDir, 'receipts', `${layout.rootDigest}-${trackKey}.json`),
  );

  let resolvedCompositeFp = typeof compositeFingerprint === 'string' && compositeFingerprint.trim()
    ? compositeFingerprint.trim()
    : null;
  if (!resolvedCompositeFp) {
    const { computeRepoCompositeFingerprint } = await import('./test-suite-runner.mjs');
    resolvedCompositeFp = await computeRepoCompositeFingerprint({
      repoRoot: repoRoot || layout.rootReal,
      repoId,
      homeDir,
      runtimeBaseDir,
      runtimeDir,
      reviewsPath,
      track: cleanTrack,
      sliceId: cleanTrack === 'draft' ? normSliceId : (sliceId ? normSliceId : null),
      draftFilesOverlayDir: effectiveOverlayDir,
    });
  }

  const receiptDigest = `sha256:${createHash('sha256').update(JSON.stringify({
    rootDigest: layout.rootDigest,
    track: cleanTrack,
    sliceId: normSliceId,
    compositeFingerprint: resolvedCompositeFp,
    humanOracleDigest: vaultRes.humanOracleDigest,
    latestScore,
    evaluatedItems,
    evaluatedAt,
  })).digest('hex')}`;

  const receiptDoc = {
    schemaVersion: 1,
    strictRecipeFree: true,
    track: cleanTrack,
    sliceId: normSliceId,
    repoPathDigest: layout.rootDigest,
    passed: allPassed,
    entryPath: resolvedEntryRel,
    isPureSkillMdMode: !resolvedEntryRel,
    compositeFingerprint: resolvedCompositeFp,
    humanOracleDigest: vaultRes.humanOracleDigest,
    latestScore,
    baselineScore: baselineScore || latestScore,
    hasRegression,
    evaluatedItems,
    receiptDigest,
    evaluatedAt,
  };

  // 仅全部命中、total > 0 且无退步时才落盘正式盲测收据
  if (allPassed) {
    await writeAtomicWithFsync(receiptPath, `${JSON.stringify(receiptDoc, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
      mode: 0o600,
    });
  }

  // 单向更新 ui-state 只读展示镜像（不改写线上 v1 状态）
  const latestUi = await readUiState({ workspaceRoot, homeDir, runtimeBaseDir });
  const nextUi = structuredClone(latestUi.state);
  if (!nextUi.wizardBySlice || typeof nextUi.wizardBySlice !== 'object') {
    nextUi.wizardBySlice = {};
  }
  if (!nextUi.wizardBySlice[normSliceId]) {
    nextUi.wizardBySlice[normSliceId] = createDefaultSliceState(normSliceId);
  }
  const targetSlice = nextUi.wizardBySlice[normSliceId];
  targetSlice.blindEvalItems = cases.map(buildUiMirrorItem);
  targetSlice.humanOracleDigest = vaultRes.humanOracleDigest;

  if (cleanTrack === 'draft' && targetSlice.iterationDraft && typeof targetSlice.iterationDraft === 'object') {
    targetSlice.iterationDraft = {
      ...targetSlice.iterationDraft,
      evalPassed: allPassed,
      blindTested: true,
      evaluatedAt: allPassed ? evaluatedAt : null,
      evaluatedCaseCount: total,
      latestScore,
      evalReceiptDigest: allPassed ? receiptDigest : null,
      updatedAt: evaluatedAt,
    };
  } else {
    targetSlice.evalPassed = allPassed;
    targetSlice.blindTested = true;
    targetSlice.latestScore = latestScore;
    if (allPassed) {
      targetSlice.baselineScore = baselineScore || latestScore;
      targetSlice.evaluatedAt = evaluatedAt;
      targetSlice.evaluatedCaseCount = total;
      targetSlice.evalReceiptDigest = receiptDigest;
    } else {
      delete targetSlice.evaluatedAt;
      delete targetSlice.evalReceiptDigest;
    }
  }
  targetSlice.updatedAt = evaluatedAt;
  await writeUiState({ workspaceRoot, homeDir, runtimeBaseDir }, nextUi).catch(() => {});

  return {
    ok: allPassed,
    statusCode: allPassed ? 200 : 409,
    code: allPassed ? null : 'BLIND_EVAL_FAILED',
    ...(allPassed ? {} : {
      error: hasRegression
        ? `盲测得分退步（${passedCount}/${total} < 基线 ${baselineScore.passed}/${baselineScore.total}），已阻断签署收据。`
        : `盲测未全部命中（${passedCount}/${total}），请修复规则或代码后重测。`,
    }),
    passed: allPassed,
    strictRecipeFree: true,
    track: cleanTrack,
    sliceId: normSliceId,
    entryPath: resolvedEntryRel,
    isPureSkillMdMode: !resolvedEntryRel,
    humanOracleDigest: vaultRes.humanOracleDigest,
    evaluatedItems,
    latestScore,
    baselineScore: baselineScore || (allPassed ? latestScore : null),
    hasRegression,
    compositeFingerprint: resolvedCompositeFp,
    receiptDigest: allPassed ? receiptDigest : null,
    receiptPath: allPassed ? receiptPath : null,
    evaluatedAt,
  };
}
