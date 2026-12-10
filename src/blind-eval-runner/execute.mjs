// @requirement REQ-STUDIO-011
// @requirement REQ-STUDIO-019
// @feature STU014
// @feature STU022
// @scenario S-019
// @scenario S-027

/**
 * 标准无小抄盲测套件编排执行、退步拦截与独立盲测收据签署。
 */

import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  assertSafePathWithinBase,
  createDefaultSliceState,
  ensureStudioRuntimeDirs,
  loadBoundCredentialSecrets,
  normalizeSliceId,
  readUiState,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
  writeUiState,
} from '../runtime-store.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import {
  BLIND_EVAL_ERROR_CODES,
  buildUiMirrorItem,
  formatBlindEvalTrackKey,
  listEvalVaultCases,
  makeBlindEvalResultError,
  readBlindEvalReceipt,
} from './vault.mjs';
import {
  evaluatePureSkillMdDeterministically,
  isNumericComparisonCase,
  materializeSandboxForDraft,
  resolveBlindEvalEntryAndCodePresence,
  spawnBlindEvalSubprocess,
} from './sandbox.mjs';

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
    const { computeRepoCompositeFingerprint } = await import('../test-suite-runner.mjs');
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
