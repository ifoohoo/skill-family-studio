// @requirement REQ-STUDIO-016
// @feature STU014
// @feature STU015
// @feature STU019
// @scenario S-019
// @scenario S-020
// @scenario S-024

/**
 * 工作簿防泄密分页扫描与盲测题库/回归样本 POST 路由处理。
 */

import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { computeRepoCompositeFingerprint } from '../test-suite-runner.mjs';
import { cleanString } from '../review-state.mjs';
import {
  assertSafePathWithinBase,
  normalizeSliceId,
  readUiState,
} from '../runtime-store.mjs';
import { executeBlindEvalSuite, listEvalVaultCases, upsertEvalVaultCase } from '../blind-eval-runner.mjs';
import {
  generateSyntheticWorkbookSurrogate,
  inspectWorkbookSheets,
  pinSampleAsRegressionGate,
  scanSelectedSheetsSensitivity,
  storePrivateSample,
  streamSheetPage,
  unpinSampleFromRegressionGate,
} from '../sheet-guard.mjs';
import { maskDeepStringsWithSecrets, resolveEffectiveEndpointTier, sendJson } from './http-security.mjs';

export async function handlePostSheetsEvalRoutes(ctx, mut, req, res, url, pathname, reqMethod) {
  if (pathname === '/api/studio/sheet-guard/page') {
    await (async () => {
      if (!mut.requireV1Csrf()) return;
      const extraSecrets = await ctx.getExtraSecrets();
      const pageOut = await mut.withTempWorkbookPath(async resolvedPath => {
        let targetXlsxPath = resolvedPath;
        if (!targetXlsxPath && typeof mut.body.sampleId === 'string' && mut.body.sampleId.trim()) {
          const rawSample = mut.body.sampleId.trim();
          const safeSamplePath = await assertSafePathWithinBase(
            ctx.activeLayout.privateSamplesDir,
            join(ctx.activeLayout.privateSamplesDir, rawSample),
          );
          const st = await lstat(safeSamplePath).catch(err => {
            if (err?.code === 'ENOENT') return null;
            throw err;
          });
          if (!st || !st.isFile() || st.isSymbolicLink()) {
            throw Object.assign(Object.assign(new Error(`未找到受管样本文件：${rawSample}`), { i18nKey: 'server.error.routes_post_sheets_eval_1', i18nParams: { p1: rawSample } }), { statusCode: 404, code: 'SAMPLE_NOT_FOUND' });
          }
          targetXlsxPath = safeSamplePath;
        }
        if (!targetXlsxPath) {
          throw Object.assign(Object.assign(new Error('请提供合法的 xlsxPath、sampleId 或 Base64 工作簿文件。'), { i18nKey: 'server.error.routes_post_sheets_eval_2', i18nParams: {  } }), { statusCode: 400 });
        }
        const uiCurForTier = await readUiState({
          workspaceRoot: ctx.activeRootReal,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
        }).catch(() => null);
        const effectiveEndpointTier = resolveEffectiveEndpointTier({
          securityTier: uiCurForTier?.state?.securityTier || 'public',
          requestedEndpointTier: mut.body.endpointTier,
        });
        const paged = await streamSheetPage({
          xlsxPath: targetXlsxPath,
          sheetName: mut.body.sheetName || null,
          sheetIndex: mut.body.sheetIndex ?? 0,
          offsetRow: mut.body.offsetRow ?? mut.body.offset ?? 0,
          pageSize: mut.body.pageSize ?? mut.body.limit ?? 200,
          offsetCol: mut.body.offsetCol ?? 0,
          colPageSize: mut.body.colPageSize ?? 69,
          searchQuery: mut.body.searchQuery || '',
          clusterFilter: mut.body.clusterFilter ?? null,
          endpointTier: effectiveEndpointTier,
          extraSecrets,
          cacheDir: join(ctx.activeLayout.stagingDir, 'xlsx-index'),
        });
        return maskDeepStringsWithSecrets(paged, extraSecrets, effectiveEndpointTier);
      });
      sendJson(res, 200, { ...pageOut, ...mut.issueNextCsrfFields() });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/blind-eval/pin-sample') {
    await (async () => {
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('固化回归样本断言')) return;
      const extraSecrets = await ctx.getExtraSecrets();
      const pinned = await ctx.enqueueWrite(async () => {
        const uiCurForTier = await readUiState({
          workspaceRoot: ctx.activeRootReal,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
        }).catch(() => null);
        const effectiveEndpointTier = resolveEffectiveEndpointTier({
          securityTier: uiCurForTier?.state?.securityTier || 'public',
          requestedEndpointTier: mut.body.endpointTier,
        });
        const resPin = await pinSampleAsRegressionGate({
          workspaceRoot: ctx.activeRootReal,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          sliceId: mut.body.sliceId || 'primary-slice',
          anchor: mut.body.anchor || mut.body.selectedSampleAnchor || mut.body.coordinateAnchor || '',
          domPath: mut.body.domPath || null,
          sampleId: mut.body.sampleId || null,
          caseId: mut.body.caseId || null,
          title: mut.body.title || null,
          summary: mut.body.summary || null,
          originalExcerpt: mut.body.originalExcerpt || '',
          sampleInput: mut.body.sampleInput ?? null,
          redactions: Array.isArray(mut.body.redactions) ? mut.body.redactions : null,
          expectedVerdict: mut.body.expectedVerdict || mut.body.humanExpectedVerdict || 'block',
          targetCategory: mut.body.targetCategory || null,
          suggestedPatch: mut.body.suggestedPatch || null,
          endpointTier: effectiveEndpointTier,
          extraSecrets,
          ruleKind: mut.body.ruleKind ?? null,
          ruleThreshold: mut.body.ruleThreshold,
          comparator: mut.body.comparator ?? null,
          unit: mut.body.unit ?? '',
          delta: mut.body.delta ?? 1,
        });
        return maskDeepStringsWithSecrets(resPin, extraSecrets, effectiveEndpointTier);
      });
      ctx.repoCache.clear();
      ctx.lifecycleCache.clear();
      ctx.broadcast('runtime-change', { action: 'blind-eval-pin', sliceId: mut.body.sliceId || 'primary-slice', at: new Date().toISOString() });
      sendJson(res, 200, { ...pinned, ...mut.issueNextCsrfFields() });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/blind-eval/unpin-sample') {
    await (async () => {
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('撤回回归样本断言')) return;
      const unpinned = await ctx.enqueueWrite(() => unpinSampleFromRegressionGate({
        workspaceRoot: ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        sliceId: mut.body.sliceId || 'primary-slice',
        sampleId: mut.body.sampleId || null,
        caseId: mut.body.caseId || null,
      }));
      ctx.repoCache.clear();
      ctx.lifecycleCache.clear();
      ctx.broadcast('runtime-change', { action: 'blind-eval-unpin', sliceId: mut.body.sliceId || 'primary-slice', at: new Date().toISOString() });
      sendJson(res, 200, { ...unpinned, ...mut.issueNextCsrfFields() });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/sheets/inspect') {
    await (async () => {
      if (!mut.requireV1Csrf()) return;
      const out = await mut.withTempWorkbookPath(xlsxPath => {
        if (!xlsxPath) throw Object.assign(Object.assign(new Error('请提供合法的 xlsxPath 或 Base64 工作簿文件。'), { i18nKey: 'server.error.routes_post_sheets_eval_3', i18nParams: {  } }), { statusCode: 400 });
        return inspectWorkbookSheets({ xlsxPath });
      });
      sendJson(res, 200, { ...out, ...mut.issueNextCsrfFields() });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/sheets/scan') {
    await (async () => {
      if (!mut.requireV1Csrf()) return;
      const [uiCur, extraSecrets] = await Promise.all([
        readUiState({ workspaceRoot: ctx.activeRootReal, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir }).catch(() => null),
        ctx.getExtraSecrets(),
      ]);
      const effectiveEndpointTier = resolveEffectiveEndpointTier({
        securityTier: uiCur?.state?.securityTier || 'public',
        requestedEndpointTier: mut.body.endpointTier,
      });
      const scanOut = await mut.withTempWorkbookPath(async xlsxPath => {
        if (!xlsxPath) throw Object.assign(Object.assign(new Error('请提供合法的 xlsxPath 或 Base64 工作簿文件。'), { i18nKey: 'server.error.routes_post_sheets_eval_3', i18nParams: {  } }), { statusCode: 400 });
        const selectedNames = Array.isArray(mut.body.selectedSheetNames)
          ? mut.body.selectedSheetNames
          : (Array.isArray(mut.body.sheets) ? mut.body.sheets : []);
        const resScan = await scanSelectedSheetsSensitivity({
          xlsxPath,
          selectedSheetNames: selectedNames,
          selectedTargetPaths: Array.isArray(mut.body.selectedTargetPaths) ? mut.body.selectedTargetPaths : [],
          headerRowsLimit: Number(mut.body.headerRowsLimit) || 3,
          endpointTier: effectiveEndpointTier,
        });
        let surrogate = null;
        if (resScan.intercepted && mut.body.includeSurrogate !== false) {
          surrogate = await generateSyntheticWorkbookSurrogate({
            xlsxPath,
            selectedSheetNames: selectedNames,
            seed: mut.body.seed || null,
          }).catch(() => null);
        }
        return {
          resScan: maskDeepStringsWithSecrets(resScan, extraSecrets, effectiveEndpointTier),
          surrogate: surrogate ? maskDeepStringsWithSecrets(surrogate, extraSecrets, effectiveEndpointTier) : null,
        };
      });
      const status = scanOut.resScan.intercepted ? 409 : 200;
      sendJson(res, status, {
        ...scanOut.resScan,
        blocked: Boolean(scanOut.resScan.intercepted),
        ...(scanOut.surrogate ? { surrogate: scanOut.surrogate } : {}),
        ...mut.issueNextCsrfFields(),
      });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/sheets/store-sample') {
    await (async () => {
      if (!mut.requireV1Csrf()) return;
      const out = await ctx.enqueueWrite(() => mut.withTempWorkbookPath(async xlsxPath => {
        let rawBuffer;
        if (mut.body.rawBase64 || mut.body.fileBase64) {
          rawBuffer = Buffer.from(String(mut.body.rawBase64 || mut.body.fileBase64), 'base64');
        } else if (xlsxPath) {
          rawBuffer = await readFile(xlsxPath);
        } else {
          rawBuffer = Buffer.from(String(mut.body.content || ''), 'utf8');
        }
        return storePrivateSample({
          workspaceRoot: ctx.activeRootReal,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          fileName: mut.body.fileName || 'sample.xlsx',
          rawBuffer,
        });
      }));
      sendJson(res, 200, { ...out, ...mut.issueNextCsrfFields() });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/blind-eval/cases') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('新增或更新盲测题库样本')) return;
      const explicitRepo = cleanString(mut.body.repo || mut.body.repoId || '', 240);
      let storageRoot = ctx.activeRootReal;
      if (explicitRepo) {
        const cat = await ctx.getCatalog(false);
        const rec = cat?.byId?.get(explicitRepo) || null;
        if (!rec) {
          sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: explicitRepo }, error: `未找到指定的技能族仓库：${explicitRepo}`, ...mut.issueNextCsrfFields() });
          return;
        }
        storageRoot = ctx.resolveStorageRootForRecord(rec, true);
      }
      const [uiCur, extraSecrets] = await Promise.all([
        readUiState({ workspaceRoot: storageRoot, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir }).catch(() => null),
        ctx.getExtraSecrets(),
      ]);
      const effectiveEndpointTier = resolveEffectiveEndpointTier({
        securityTier: uiCur?.state?.securityTier || 'public',
        requestedEndpointTier: mut.body.endpointTier,
      });
      const ruleKind = mut.body.ruleKind ?? null;
      const hasTextSample = Boolean(
        String(mut.body.sampleInput ?? mut.body.originalExcerpt ?? mut.body.redactedExcerpt ?? '').trim(),
      );
      if (ruleKind !== 'numeric_threshold' && !hasTextSample) {
        let hasExistingSample = false;
        if (mut.body.caseId) {
          const existingVault = await listEvalVaultCases({
            workspaceRoot: storageRoot,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
            sliceId: mut.body.sliceId || null,
          }).catch(() => ({ cases: [] }));
          const normCid = normalizeSliceId(mut.body.caseId);
          const hit = (existingVault.cases || []).find(c => c.caseId === normCid);
          hasExistingSample = Boolean(
            hit && (hit.hasSyntheticNumericInput || String(hit.sampleInput ?? hit.redactedExcerpt ?? '').trim()),
          );
        }
        if (!hasExistingSample) {
          sendJson(res, 400, {
            ok: false,
            code: 'BLIND_EVAL_SAMPLE_REQUIRED',
            i18nKey: 'server.error.routes_post_sheets_eval_4', i18nParams: {  }, error: '新增非数值规则盲测样本必须提供非空 sampleInput 或脱敏摘录。',
            ...mut.issueNextCsrfFields(),
          });
          return;
        }
      }
      const caseOut = await ctx.enqueueWrite(() => upsertEvalVaultCase({
        workspaceRoot: storageRoot,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        caseId: mut.body.caseId || null,
        sliceId: mut.body.sliceId || 'primary-slice',
        sampleId: mut.body.sampleId || null,
        title: mut.body.title || '',
        originalExcerpt: mut.body.originalExcerpt || '',
        redactedExcerpt: mut.body.redactedExcerpt || '',
        sampleInput: mut.body.sampleInput ?? null,
        expectedVerdict: mut.body.expectedVerdict,
        humanExpectedVerdict: mut.body.humanExpectedVerdict,
        endpointTier: effectiveEndpointTier,
        extraSecrets,
        ruleKind,
        ruleThreshold: mut.body.ruleThreshold,
        comparator: mut.body.comparator,
        unit: mut.body.unit,
        delta: mut.body.delta,
        anchor: mut.body.anchor,
        domPath: mut.body.domPath,
        targetCategory: mut.body.targetCategory,
        suggestedPatch: mut.body.suggestedPatch,
        isPermanentRegressionGate: mut.body.isPermanentRegressionGate,
        resetDraftEval: mut.body.resetDraftEval !== false,
      }));
      ctx.repoCache.clear();
      ctx.lifecycleCache.clear();
      ctx.broadcast('runtime-change', {
        action: 'blind-eval-case-upsert',
        caseId: caseOut.caseId,
        sliceId: caseOut.sliceId,
        at: new Date().toISOString(),
      });
      sendJson(res, 200, {
        ...maskDeepStringsWithSecrets(caseOut, extraSecrets, effectiveEndpointTier),
        ...mut.issueNextCsrfFields(),
      });
      return;
    })();
    return true;
  }

  if (pathname === '/api/studio/blind-eval/run') {
    await (async () => {
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('重跑人工定标盲测')) return;
      const catalog = await ctx.getCatalog(false).catch(() => null);
      const explicitRepo = cleanString(mut.body.repo || mut.body.repoId || '', 240);
      let targetRecord = null;
      if (explicitRepo) {
        targetRecord = catalog?.byId?.get(explicitRepo) || null;
        if (!targetRecord) {
          sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: explicitRepo }, error: `未找到指定的技能族仓库：${explicitRepo}`, ...mut.issueNextCsrfFields() });
          return;
        }
      } else if (catalog?.primaryRepoId) {
        targetRecord = catalog.byId.get(catalog.primaryRepoId) || null;
      }
      const storageRoot = ctx.resolveStorageRootForRecord(targetRecord, Boolean(explicitRepo));
      await ctx.assertReviewGateClear({
        record: targetRecord,
        repoReal: targetRecord?.realPath || ctx.activeRootReal,
        storageRoot,
        actionLabel: '重跑人工定标盲测',
      });
      const draftCtx = await ctx.resolveActiveDraftContext({
        storageRoot,
        requestedTrack: mut.body.track || null,
        requestedSliceId: mut.body.sliceId || null,
        allowAmbiguous: false,
      });
      const effectiveSliceId = draftCtx.sliceId || (mut.body.sliceId ? normalizeSliceId(mut.body.sliceId) : null);
      const vaultRes = await listEvalVaultCases({
        workspaceRoot: storageRoot,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        sliceId: effectiveSliceId,
      });
      const cases = vaultRes.cases || [];
      const uncalibrated = cases.filter(c => c.humanExpectedVerdict !== 'allow' && c.humanExpectedVerdict !== 'block');
      const rawDigest = typeof mut.body.humanOracleDigest === 'string' ? mut.body.humanOracleDigest.trim() : '';
      if (cases.length > 0 && uncalibrated.length === 0 && rawDigest && rawDigest.startsWith('sha256:') && rawDigest !== vaultRes.humanOracleDigest) {
        sendJson(res, 409, {
          ok: false,
          blocked: true,
          code: 'HUMAN_ORACLE_DIGEST_MISMATCH',
          i18nKey: 'server.error.routes_post_sheets_eval_5', i18nParams: {  }, error: '人工定标真值摘要与当前题库不一致，请重新确认定标。',
          humanOracleDigest: vaultRes.humanOracleDigest,
          ...mut.issueNextCsrfFields(),
        });
        return;
      }

      const [uiCur, extraSecrets] = await Promise.all([
        readUiState({ workspaceRoot: storageRoot, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir }).catch(() => null),
        ctx.getExtraSecrets(),
      ]);
      const effectiveEndpointTier = resolveEffectiveEndpointTier({
        securityTier: uiCur?.state?.securityTier || 'public',
        requestedEndpointTier: mut.body.endpointTier,
      });
      const targetRepoReal = targetRecord?.realPath || ctx.activeRootReal;
      const effectiveReviewsPath = ctx.reviewsPath || ctx.activeLayout.reviewsFile;
      const compositeFingerprint = await computeRepoCompositeFingerprint({
        repoRoot: targetRepoReal,
        repoId: targetRecord?.id || null,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        runtimeDir: ctx.activeLayout.runtimeDir,
        reviewsPath: effectiveReviewsPath,
        track: draftCtx.track,
        sliceId: draftCtx.track === 'draft' ? (effectiveSliceId || 'primary-slice') : null,
        draftFilesOverlayDir: draftCtx.filesDir || null,
      });
      const evalOut = await ctx.enqueueWrite(() => executeBlindEvalSuite({
        workspaceRoot: storageRoot,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        repoRoot: targetRepoReal,
        repoId: targetRecord?.id || null,
        reviewsPath: effectiveReviewsPath,
        runtimeDir: ctx.activeLayout.runtimeDir,
        track: draftCtx.track,
        sliceId: effectiveSliceId || 'primary-slice',
        draftFilesOverlayDir: draftCtx.filesDir || null,
        compositeFingerprint,
        endpointTier: effectiveEndpointTier,
        extraSecrets,
        timeoutMs: Number(mut.body.timeoutMs) || 30_000,
      }));
      ctx.repoCache.clear();
      ctx.lifecycleCache.clear();
      ctx.broadcast('runtime-change', {
        action: 'blind-eval-run',
        repoId: targetRecord?.id || null,
        track: draftCtx.track,
        sliceId: effectiveSliceId || 'primary-slice',
        passed: Boolean(evalOut.passed),
        at: new Date().toISOString(),
      });
      sendJson(res, evalOut.statusCode || (evalOut.ok ? 200 : 409), {
        ...maskDeepStringsWithSecrets(evalOut, extraSecrets, effectiveEndpointTier),
        ...mut.issueNextCsrfFields(),
      });
      return;
    })();
    return true;
  }

  return false;
}
