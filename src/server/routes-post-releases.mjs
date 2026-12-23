// @requirement REQ-STUDIO-015
// @feature STU011
// @scenario S-016

import { lstat, mkdir } from 'node:fs/promises';
import {
  dirname,
  extname,
  isAbsolute,
  join,
} from 'node:path';
import { isDocEditAllowedPath } from '../execution-txn-manager.mjs';
import { cleanString } from '../review-state.mjs';
import {
  assertSafePathWithinBase,
  defaultVersionLockQueue,
  getStudioNowIso,
  discardIterationDraft,
  evaluateIterationDraft,
  evaluateRollbackSafety,
  normalizeSliceId,
  promoteIterationDraft,
  publishReleaseSnapshot,
  readCurrentReleasePointer,
  readIterationDraft,
  readReleaseManifest,
  readUiState,
  startNextIterationDraft,
  switchCurrentReleasePointer,
  writeAtomicWithFsync,
  writeUiState,
} from '../runtime-store.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import { runL3ReleasePreflight } from '../process-meeting-bridge.mjs';
import { RUNTIME_LLM_INSTALL_GUIDE, validateRuntimeLlmDeclaration } from '../skillpack-bundler.mjs';
import { computePathDigest } from '../setup-advisor.mjs';
import {
  TEXT_SCRUB_EXTS,
  collectDiskFilesWithOverlay,
  isBlacklistedRepoRelPath,
  isPromotableReleaseRelPath,
  resolveEffectiveEndpointTier,
  sendJson,
} from './http-security.mjs';

export async function handlePostReleasesRoutes(ctx, mut, req, res, url, pathname, reqMethod) {
if (pathname === '/api/studio/releases/runtime-llm') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('更新运行期模型依赖声明')) return;
          const target = await ctx.resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: mut.body.repo ?? mut.body.repoId,
            fallbackPrimaryWhenOmitted: true,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, i18nKey: 'server.error.repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
            return;
          }
          const resolvedRuntimeLlm = validateRuntimeLlmDeclaration(mut.body.runtimeLlm);
          const sid = normalizeSliceId(mut.body.sliceId || 'primary-slice');
          const storageRoot = target.storageRoot;
          const extraSecrets = await ctx.getExtraSecrets();
          await ctx.enqueueWrite(async () => {
            const uiCur = await readUiState({
              workspaceRoot: storageRoot,
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
            });
            uiCur.state.runtimeLlm = resolvedRuntimeLlm;
            uiCur.state.activeWizardSliceId = sid;
            uiCur.state.wizardBySlice = uiCur.state.wizardBySlice || {};
            for (const existingSid of Object.keys(uiCur.state.wizardBySlice)) {
              const prevSlice = uiCur.state.wizardBySlice[existingSid];
              if (prevSlice && typeof prevSlice === 'object') {
                uiCur.state.wizardBySlice[existingSid] = {
                  ...prevSlice,
                  runtimeLlm: resolvedRuntimeLlm,
                };
              }
            }
            uiCur.state.wizardBySlice[sid] = {
              ...(uiCur.state.wizardBySlice[sid] || {}),
              runtimeLlm: resolvedRuntimeLlm,
            };
            await writeUiState(
              { workspaceRoot: storageRoot, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir },
              uiCur.state,
              { extraSecrets },
            );
          });
          ctx.lifecycleCache.clear();
          const refreshed = await ctx.computeTargetLifecycleBundle({
            record: target.targetRecord,
            repoReal: target.targetRepoReal,
            storageRoot,
            activeModule: 'release',
            sliceIdOverride: sid,
            runtimeLlmOverride: resolvedRuntimeLlm,
            allowAmbiguous: true,
          });
          ctx.broadcast('runtime-change', { action: 'runtime-llm-change', sliceId: sid, runtimeLlm: resolvedRuntimeLlm, at: getStudioNowIso() });
          sendJson(res, 200, {
            ok: true,
            sliceId: sid,
            runtimeLlm: resolvedRuntimeLlm,
            lifecycleProgress: refreshed.lifecycleProgress,
            ...mut.issueNextCsrfFields(),
          });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/releases/promote') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('启用新版规则')) return;
          if (Object.hasOwn(mut.body, 'files') && mut.body.files !== undefined) {
            sendJson(res, 400, {
              ok: false,
              code: 'CLIENT_FILES_OVERRIDE_FORBIDDEN',
              i18nKey: 'server.error.routes_post_releases_1', i18nParams: {  }, error: '禁止客户端直接提交 files 覆写正式发布内容，仅允许从受管磁盘白名单采集。',
              ...mut.issueNextCsrfFields(),
            });
            return;
          }
          const target = await ctx.resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: mut.body.repo ?? mut.body.repoId,
            fallbackPrimaryWhenOmitted: true,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, i18nKey: 'server.error.repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
            return;
          }
          const targetRecord = target.targetRecord;
          const targetRepoReal = target.targetRepoReal;
          const storageRoot = target.storageRoot;
          const extraSecrets = await ctx.getExtraSecrets();
          const explicitRuntimeLlm = Object.hasOwn(mut.body, 'runtimeLlm') && mut.body.runtimeLlm !== undefined
            ? validateRuntimeLlmDeclaration(mut.body.runtimeLlm)
            : null;
          const sid = normalizeSliceId(mut.body.sliceId || 'primary-slice');
          const result = await ctx.enqueueWrite(() => defaultVersionLockQueue.enqueue(computePathDigest(storageRoot), async () => {
            const existingDraft = await readIterationDraft({
              workspaceRoot: storageRoot,
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
              sliceId: sid,
            }).catch(() => ({ exists: false }));
            if (existingDraft?.exists && existingDraft?.draft?.evalPassed !== true) {
              throw Object.assign(
                Object.assign(new Error(`切片 ${sid} 存在未通过服务端验证的迭代草稿，禁止经由旧发布接口绕过验证门禁。`), { i18nKey: 'server.error.routes_post_releases_2', i18nParams: { p1: sid } }),
                { statusCode: 409, code: 'ITERATION_DRAFT_EVAL_REQUIRED' },
              );
            }
            const gateBundle = await ctx.assertThreeTruthReleaseGate({
              record: targetRecord,
              repoReal: targetRepoReal,
              storageRoot,
              track: 'release',
              sliceId: sid,
              runtimeLlm: explicitRuntimeLlm,
              actionLabel: '正式启用或发布线上版本',
            });
            const diskRes = await collectDiskFilesWithOverlay({
              repoReal: targetRepoReal,
              draftFilesOverlayDir: null,
              allowPredicate: isPromotableReleaseRelPath,
              extraSecrets,
            });
            if (Object.keys(diskRes.filesMap).length === 0) {
              throw Object.assign(
                Object.assign(new Error('仓库中未发现受管可发布文件（如 skills/*/SKILL.md、webapp/、src/ 或 package.json），已拒绝生成空壳或占位发布快照。'), { i18nKey: 'server.error.routes_post_releases_3', i18nParams: {  } }),
                { statusCode: 409, code: 'NO_RELEASABLE_FILES' },
              );
            }
            const uiCur = await readUiState({
              workspaceRoot: storageRoot,
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
            });
            const curSlice = uiCur.state?.wizardBySlice?.[sid] || {};
            const gateDeclaredLlm = gateBundle?.lifecycleProgress?.threeTruthGate?.declaredRuntimeLlm || null;
            const resolvedRuntimeLlm = explicitRuntimeLlm
              ?? (curSlice.runtimeLlm ? validateRuntimeLlmDeclaration(curSlice.runtimeLlm) : null)
              ?? (gateDeclaredLlm === 'none' || gateDeclaredLlm === 'required' ? gateDeclaredLlm : 'none');
            const targetRelId = cleanString(mut.body.releaseId || '', 80)
              || `rel-${Date.now().toString(36)}`;
            const contractVer = Number(mut.body.contractVersion)
              || ((Number(curSlice.contractVersion) || 0) + 1);
            const published = await publishReleaseSnapshot({
              workspaceRoot: storageRoot,
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
              releaseId: targetRelId,
              sliceId: sid,
              files: diskRes.filesMap,
              contractVersion: contractVer,
              dependsOnSliceIds: Array.isArray(mut.body.dependsOnSliceIds) ? mut.body.dependsOnSliceIds : (curSlice.dependsOnSliceIds || []),
              requiredUpstreamContracts: mut.body.requiredUpstreamContracts || curSlice.requiredUpstreamContracts || {},
              appSchemaVersion: Number(mut.body.appSchemaVersion) || 1,
              metadata: {
                ...(mut.body.metadata && typeof mut.body.metadata === 'object' ? mut.body.metadata : {}),
                runtimeLlm: resolvedRuntimeLlm,
              },
            });
            if (uiCur.state?.wizardBySlice?.[sid]) {
              uiCur.state.wizardBySlice[sid].verifiedReleaseId = published.releaseId;
              uiCur.state.wizardBySlice[sid].contractVersion = contractVer;
              uiCur.state.wizardBySlice[sid].draftDirty = false;
              uiCur.state.wizardBySlice[sid].runtimeLlm = resolvedRuntimeLlm;
              await writeUiState(
                { workspaceRoot: storageRoot, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir },
                uiCur.state,
                { extraSecrets },
              );
            }
            const cliHostsForRelease = resolvedRuntimeLlm === 'required' ? await ctx.getCliHostsCached(false) : [];
            const installGuidance = resolvedRuntimeLlm === 'required' && !cliHostsForRelease.some(h => h && h.available)
              ? RUNTIME_LLM_INSTALL_GUIDE
              : null;
            return {
              ok: true,
              sliceId: sid,
              releaseId: published.releaseId,
              runtimeLlm: resolvedRuntimeLlm,
              ...(installGuidance ? { installGuidance } : {}),
              contractVersion: contractVer,
              pointer: published.pointer,
              publishedFilesCount: Object.keys(diskRes.filesMap).length,
            };
          }), { rootReal: storageRoot });
          ctx.repoCache.clear();
          ctx.lifecycleCache.clear();
          ctx.broadcast('runtime-change', { action: 'release-promote', sliceId: sid, releaseId: result.releaseId, at: getStudioNowIso() });
          sendJson(res, 200, { ...result, ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/releases/rollback') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('回退线上版本')) return;
          const sid = normalizeSliceId(mut.body.sliceId || 'primary-slice');
          let targetReleaseId = cleanString(mut.body.targetReleaseId || mut.body.targetVersion || '', 80);
          if (!targetReleaseId) {
            sendJson(res, 400, { ok: false, i18nKey: 'server.error.routes_post_releases_4', i18nParams: {  }, error: '请指定要回退的目标版本 targetReleaseId。', ...mut.issueNextCsrfFields() });
            return;
          }
          const target = await ctx.resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: mut.body.repo ?? mut.body.repoId,
            fallbackPrimaryWhenOmitted: true,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, i18nKey: 'server.error.repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
            return;
          }
          const storageRoot = target.storageRoot;
          const extraSecrets = await ctx.getExtraSecrets();
          const rbOut = await ctx.enqueueWrite(() => defaultVersionLockQueue.enqueue(computePathDigest(storageRoot), async () => {
            let targetManifest = null;
            try {
              targetManifest = await readReleaseManifest({ workspaceRoot: storageRoot, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir, releaseId: targetReleaseId });
            } catch {
              if (!targetReleaseId.startsWith('rel-')) {
                const altId = `rel-${targetReleaseId}`;
                try {
                  targetManifest = await readReleaseManifest({ workspaceRoot: storageRoot, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir, releaseId: altId });
                  targetReleaseId = altId;
                } catch {}
              }
            }
            if (!targetManifest) {
              return {
                ok: false,
                statusCode: 404,
                code: 'RELEASE_MANIFEST_NOT_FOUND',
                i18nKey: 'server.error.routes_post_releases_5', i18nParams: { p1: targetReleaseId }, error: `未找到目标历史版本清单：${targetReleaseId}，无法执行回退。`,
              };
            }
            const uiCur = await readUiState({
              workspaceRoot: storageRoot,
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
            });
            const slicesById = (mut.body.slicesById && typeof mut.body.slicesById === 'object')
              ? mut.body.slicesById
              : (uiCur.state?.wizardBySlice || {});
            const sup = ctx.webappSupervisors.get(sid) || ctx.webappSupervisors.values().next().value || null;
            if (sup) {
              let effectiveReceipt = mut.body.deltaExportReceipt || null;
              if (!effectiveReceipt && mut.body.exportIncrementalFirst === true) {
                const exp = await sup.exportDeltaXlsx().catch(() => null);
                if (exp?.receipt) effectiveReceipt = exp.receipt;
              }
              return sup.executeRollback({
                targetReleaseId,
                sliceId: sid,
                slicesById,
                deltaExportReceipt: effectiveReceipt,
                deltaExportConfirmed: mut.body.deltaExportConfirmed ?? null,
              });
            }

            const pointer = await readCurrentReleasePointer({
              workspaceRoot: storageRoot,
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
            });
            const safety = evaluateRollbackSafety({
              slicesById,
              currentReleaseSlices: pointer.slices || {},
              targetSliceId: sid,
              targetContractVersion: Number(mut.body.targetContractVersion ?? targetManifest?.contractVersion) || 1,
              targetRequiredUpstreamContracts: targetManifest?.requiredUpstreamContracts || {},
              incrementalRecordCount: Number(mut.body.incrementalRecordCount) || 0,
            });
            if (safety.blockedByDownstream || safety.incompatibleUpstreams.length > 0) {
              return {
                ok: false,
                blocked: true,
                statusCode: 409,
                code: 'ROLLBACK_DOWNSTREAM_INCOMPATIBLE',
                safety,
                i18nKey: 'server.error.routes_post_releases_6', i18nParams: { p1: targetReleaseId }, message: `下游模块依赖当前新版契约，禁止单模块盲目回退至 ${targetReleaseId}。`,
              };
            }
            if (safety.requiresIncrementalExport && !mut.body.deltaExportReceipt && mut.body.exportIncrementalFirst !== true) {
              return {
                ok: false,
                blocked: true,
                statusCode: 409,
                code: 'ROLLBACK_DELTA_EXPORT_REQUIRED',
                safety,
                i18nKey: 'server.error.routes_post_releases_7', i18nParams: {  }, message: '请先导出新增增量记录并确认回执后再安全回退。',
              };
            }
            await switchCurrentReleasePointer({
              workspaceRoot: storageRoot,
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
              sliceId: sid,
              targetReleaseId,
            });
            if (uiCur.state?.wizardBySlice?.[sid]) {
              uiCur.state.wizardBySlice[sid].verifiedReleaseId = targetReleaseId;
              uiCur.state.wizardBySlice[sid].contractVersion = Number(targetManifest?.contractVersion) || 1;
              await writeUiState(
                { workspaceRoot: storageRoot, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir },
                uiCur.state,
                { extraSecrets },
              );
            }
            return {
              ok: true,
              statusCode: 200,
              rolledBackTo: targetReleaseId,
              safety,
            };
          }), { rootReal: storageRoot });
          if (rbOut.ok) {
            ctx.repoCache.clear();
            ctx.lifecycleCache.clear();
            ctx.broadcast('runtime-change', { action: 'release-rollback', sliceId: sid, rolledBackTo: rbOut.rolledBackTo || targetReleaseId, at: new Date().toISOString() });
          }
          sendJson(res, rbOut.statusCode || (rbOut.ok ? 200 : 409), { ...rbOut, ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/releases/start-draft') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('开启下一版迭代草稿')) return;
          const target = await ctx.resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: mut.body.repo ?? mut.body.repoId,
            fallbackPrimaryWhenOmitted: true,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, i18nKey: 'server.error.repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
            return;
          }
          const sid = normalizeSliceId(mut.body.sliceId || mut.body.assetId || 'primary-slice');
          const startedDraft = await ctx.enqueueWrite(() => startNextIterationDraft({
            workspaceRoot: target.storageRoot,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
            sliceId: sid,
            baseReleaseId: mut.body.baseReleaseId || null,
            baseVersionLabel: mut.body.baseVersionLabel || mut.body.baseVersion || null,
            nextVersionLabel: mut.body.nextVersionLabel || null,
            draftId: mut.body.draftId || null,
            files: null,
            metadata: mut.body.metadata && typeof mut.body.metadata === 'object' ? mut.body.metadata : {},
            reset: Boolean(mut.body.reset),
          }));
          ctx.repoCache.clear();
          ctx.lifecycleCache.clear();
          ctx.broadcast('runtime-change', { action: 'draft-start', sliceId: sid, at: new Date().toISOString() });
          sendJson(res, 200, { ...startedDraft, ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/releases/draft-files') {
  await (async () => {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('写入隔离草稿文件')) return;
          const target = await ctx.resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: mut.body.repo ?? mut.body.repoId,
            fallbackPrimaryWhenOmitted: true,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, i18nKey: 'server.error.repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
            return;
          }
          const storageRoot = target.storageRoot;
          const draftCtx = await ctx.resolveActiveDraftContext({
            storageRoot,
            requestedTrack: 'draft',
            requestedSliceId: mut.body.sliceId || null,
            allowAmbiguous: false,
          });
          const targetSid = draftCtx.sliceId;
          const draftState = targetSid
            ? await readIterationDraft({
                workspaceRoot: storageRoot,
                homeDir: ctx.effectiveHomeDir,
                runtimeBaseDir: ctx.runtimeBaseDir,
                sliceId: targetSid,
              }).catch(() => ({ exists: false }))
            : { exists: false };
          if (!draftState?.exists || draftState.draft?.status !== 'draft') {
            sendJson(res, 404, {
              ok: false,
              code: 'ITERATION_DRAFT_NOT_FOUND',
              i18nKey: 'server.error.routes_post_releases_8', i18nParams: { p1: targetSid || '未指定' }, error: `未找到活跃的迭代草稿（sliceId=${targetSid || '未指定'}），请先开启草稿轨道。`,
              ...mut.issueNextCsrfFields(),
            });
            return;
          }
          if (!mut.body.files || typeof mut.body.files !== 'object' || Array.isArray(mut.body.files) || Object.keys(mut.body.files).length === 0) {
            sendJson(res, 400, {
              ok: false,
              code: 'INVALID_DRAFT_FILES',
              i18nKey: 'server.error.routes_post_releases_9', i18nParams: {  }, error: '请提供非空 files 映射对象（{ relativePath: content }）。',
              ...mut.issueNextCsrfFields(),
            });
            return;
          }
          if (Object.keys(mut.body.files).some(p => !isDocEditAllowedPath(p))) {
            await ctx.assertReviewGateClear({ record: target.targetRecord, repoReal: target.targetRepoReal, storageRoot, actionLabel: '向隔离草稿写入代码或测试文件' });
          }
          const [uiCur, extraSecrets] = await Promise.all([
            readUiState({ workspaceRoot: storageRoot, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir }).catch(() => null),
            ctx.getExtraSecrets(),
          ]);
          const effectiveEndpointTier = resolveEffectiveEndpointTier({
            securityTier: uiCur?.state?.securityTier || 'public',
            requestedEndpointTier: mut.body.endpointTier,
          });

          const writtenOut = await ctx.enqueueWrite(() => defaultVersionLockQueue.enqueue(draftCtx.layout.rootDigest || storageRoot, async () => {
            const draftDirSt = await lstat(draftState.draftDir).catch(() => null);
            if (!draftDirSt || draftDirSt.isSymbolicLink() || !draftDirSt.isDirectory()) {
              throw Object.assign(Object.assign(new Error('迭代草稿目录非法或包含符号链接。'), { i18nKey: 'server.error.routes_post_releases_10', i18nParams: {  } }), { statusCode: 400, code: 'SYMLINK_FORBIDDEN' });
            }
            const draftFilesDir = join(draftState.draftDir, 'files');
            const filesDirSt = await lstat(draftFilesDir).catch(() => null);
            if (filesDirSt?.isSymbolicLink()) {
              throw Object.assign(Object.assign(new Error('迭代草稿 files 目录严禁为符号链接。'), { i18nKey: 'server.error.routes_post_releases_11', i18nParams: {  } }), { statusCode: 403, code: 'SYMLINK_FORBIDDEN' });
            }
            if (!filesDirSt) {
              await mkdir(draftFilesDir, { recursive: true });
            }
            await assertSafePathWithinBase(draftCtx.layout.safeBaseBoundary, draftFilesDir);

            const writtenPaths = [];
            for (const [rawRel, rawContent] of Object.entries(mut.body.files)) {
              if (rawRel === '__proto__' || rawRel === 'constructor' || rawRel === 'prototype') {
                throw Object.assign(Object.assign(new Error(`非法键名：${rawRel}`), { i18nKey: 'server.error.routes_post_releases_12', i18nParams: { p1: rawRel } }), { statusCode: 400, code: 'PATH_ESCAPE_FORBIDDEN' });
              }
              const trimmed = String(rawRel ?? '');
              if (
                !trimmed
                || trimmed.includes('\0')
                || trimmed.includes('\\')
                || isAbsolute(trimmed)
                || /^[A-Za-z]:/.test(trimmed)
              ) {
                throw Object.assign(Object.assign(new Error(`草稿文件路径非法：${rawRel}`), { i18nKey: 'server.error.routes_post_releases_13', i18nParams: { p1: rawRel } }), { statusCode: 400, code: 'PATH_ESCAPE_FORBIDDEN' });
              }
              const normRel = trimmed.replace(/^\.\//, '').normalize('NFC');
              const segs = normRel.split('/');
              if (!normRel || segs.some(s => !s || s === '.' || s === '..')) {
                throw Object.assign(Object.assign(new Error(`草稿文件路径不得包含穿越段：${rawRel}`), { i18nKey: 'server.error.routes_post_releases_14', i18nParams: { p1: rawRel } }), { statusCode: 400, code: 'PATH_ESCAPE_FORBIDDEN' });
              }
              if (isBlacklistedRepoRelPath(normRel)) {
                throw Object.assign(Object.assign(new Error(`安全守卫禁止向草稿写入敏感/黑名单路径：${normRel}`), { i18nKey: 'server.error.routes_post_releases_15', i18nParams: { p1: normRel } }), { statusCode: 403, code: 'DRAFT_FORBIDDEN_PATH' });
              }
              let cursor = draftFilesDir;
              for (let i = 0; i < segs.length; i += 1) {
                cursor = join(cursor, segs[i]);
                const st = await lstat(cursor).catch(err => (err?.code === 'ENOENT' ? null : Promise.reject(err)));
                if (st?.isSymbolicLink()) {
                  throw Object.assign(Object.assign(new Error(`草稿路径段包含符号链接，已拒绝写入：${segs[i]}`), { i18nKey: 'server.error.routes_post_releases_16', i18nParams: { p1: segs[i] } }), { statusCode: 403, code: 'SYMLINK_FORBIDDEN' });
                }
              }
              const destAbs = await assertSafePathWithinBase(draftFilesDir, join(draftFilesDir, normRel));
              await mkdir(dirname(destAbs), { recursive: true });
              let writeBuf;
              if (Buffer.isBuffer(rawContent)) {
                writeBuf = rawContent;
              } else {
                const textVal = typeof rawContent === 'string'
                  ? rawContent
                  : (rawContent && typeof rawContent === 'object' ? JSON.stringify(rawContent, null, 2) : String(rawContent ?? ''));
                const cleanedText = maskSensitiveLiterals(textVal, { extraSecrets, endpointTier: effectiveEndpointTier });
                writeBuf = Buffer.from(cleanedText, 'utf8');
              }
              if (TEXT_SCRUB_EXTS.has(extname(normRel).toLowerCase())) {
                const cleanedText = maskSensitiveLiterals(writeBuf.toString('utf8'), { extraSecrets, endpointTier: effectiveEndpointTier });
                writeBuf = Buffer.from(cleanedText, 'utf8');
              }
              await writeAtomicWithFsync(destAbs, writeBuf, { baseDir: draftFilesDir });
              writtenPaths.push(normRel);
            }
            const updatedDraft = await ctx.syncIterationDraftMetadataAfterWrite({
              storageRoot,
              sliceId: targetSid,
            });
            return { writtenPaths, updatedDraft };
          }));
          ctx.cachedCatalog = null;
          ctx.repoCache.clear();
          ctx.lifecycleCache.clear();
          ctx.broadcast('runtime-change', {
            action: 'draft-files-write',
            sliceId: targetSid,
            writtenPaths: writtenOut.writtenPaths,
            at: new Date().toISOString(),
          });
          sendJson(res, 200, {
            ok: true,
            sliceId: targetSid,
            track: 'draft',
            writtenPaths: writtenOut.writtenPaths,
            fileDigests: writtenOut.updatedDraft?.fileDigests || {},
            evalPassed: false,
            ...mut.issueNextCsrfFields(),
          });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/releases/discard-draft') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('放弃迭代草稿')) return;
          const target = await ctx.resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: mut.body.repo ?? mut.body.repoId,
            fallbackPrimaryWhenOmitted: true,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, i18nKey: 'server.error.repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
            return;
          }
          const sid = normalizeSliceId(mut.body.sliceId || 'primary-slice');
          const discardedDraft = await ctx.enqueueWrite(() => discardIterationDraft({
            workspaceRoot: target.storageRoot,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
            sliceId: sid,
          }));
          ctx.repoCache.clear();
          ctx.lifecycleCache.clear();
          ctx.broadcast('runtime-change', { action: 'draft-discard', sliceId: sid, at: new Date().toISOString() });
          sendJson(res, 200, { ...discardedDraft, ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/releases/evaluate-draft') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('运行服务端迭代验证门禁')) return;
          const target = await ctx.resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: mut.body.repo ?? mut.body.repoId,
            fallbackPrimaryWhenOmitted: true,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, i18nKey: 'server.error.repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
            return;
          }
          const sid = normalizeSliceId(mut.body.sliceId || mut.body.assetId || 'primary-slice');
          const storageRoot = target.storageRoot;
          const evalOut = await ctx.enqueueWrite(() => defaultVersionLockQueue.enqueue(computePathDigest(storageRoot), () => evaluateIterationDraft({
            workspaceRoot: storageRoot,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
            repoRoot: target.targetRepoReal,
            repoId: target.targetRecord?.id || null,
            reviewsPath: ctx.reviewsPath || ctx.activeLayout.reviewsFile,
            runtimeDir: ctx.activeLayout.runtimeDir,
            sliceId: sid,
            ensureDraft: Boolean(mut.body.ensureDraft),
            baseReleaseId: mut.body.baseReleaseId || null,
            baseVersionLabel: mut.body.baseVersionLabel || mut.body.baseVersion || null,
            nextVersionLabel: mut.body.nextVersionLabel || null,
          })));
          ctx.repoCache.clear();
          ctx.lifecycleCache.clear();
          ctx.broadcast('runtime-change', { action: 'draft-evaluate', sliceId: sid, evalPassed: Boolean(evalOut.evalPassed), at: new Date().toISOString() });
          sendJson(res, 200, { ...evalOut, ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/releases/promote-draft') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('晋升迭代草稿为线上稳定版')) return;
          if (Object.hasOwn(mut.body, 'files') && mut.body.files !== undefined) {
            sendJson(res, 400, {
              ok: false,
              code: 'CLIENT_FILES_OVERRIDE_FORBIDDEN',
              i18nKey: 'server.error.routes_post_releases_17', i18nParams: {  }, error: '禁止客户端传 files 覆盖晋升内容，后端仅采信隔离草稿目录 files/ 内的已验证产物。',
              ...mut.issueNextCsrfFields(),
            });
            return;
          }
          const target = await ctx.resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: mut.body.repo ?? mut.body.repoId,
            fallbackPrimaryWhenOmitted: true,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, i18nKey: 'server.error.repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
            return;
          }
          const targetRecord = target.targetRecord;
          const targetRepoReal = target.targetRepoReal;
          const storageRoot = target.storageRoot;
          const explicitRuntimeLlm = Object.hasOwn(mut.body, 'runtimeLlm') && mut.body.runtimeLlm !== undefined
            ? validateRuntimeLlmDeclaration(mut.body.runtimeLlm)
            : null;
          const sid = normalizeSliceId(mut.body.sliceId || 'primary-slice');
          const promoted = await ctx.enqueueWrite(() => defaultVersionLockQueue.enqueue(computePathDigest(storageRoot), async () => {
            const draftState = await readIterationDraft({
              workspaceRoot: storageRoot,
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
              sliceId: sid,
            }).catch(() => ({ exists: false }));
            if (!draftState?.exists || !draftState.draft) {
              throw Object.assign(
                Object.assign(new Error(`切片 ${sid} 不存在待晋升的迭代草稿。`), { i18nKey: 'server.error.routes_post_releases_18', i18nParams: { p1: sid } }),
                { statusCode: 404, code: 'ITERATION_DRAFT_NOT_FOUND' },
              );
            }
            const evalTimestampOk = !draftState.draft.pendingSamplePinnedAt
              || (typeof draftState.draft.evaluatedAt === 'string' && draftState.draft.evaluatedAt >= draftState.draft.pendingSamplePinnedAt);
            if (draftState.draft.evalPassed !== true || !evalTimestampOk) {
              throw Object.assign(
                Object.assign(new Error(`迭代草稿 ${draftState.draft.nextVersionLabel || ''} 尚未通过服务端验证门禁（存在待测回归用例或未完成重验），禁止发布。`), { i18nKey: 'server.error.routes_post_releases_19', i18nParams: { p1: draftState.draft.nextVersionLabel || '' } }),
                { statusCode: 409, code: 'ITERATION_DRAFT_EVAL_REQUIRED' },
              );
            }
            const gateBundle = await ctx.assertThreeTruthReleaseGate({
              record: targetRecord,
              repoReal: targetRepoReal,
              storageRoot,
              track: 'draft',
              sliceId: sid,
              runtimeLlm: explicitRuntimeLlm,
              actionLabel: '晋升迭代草稿为稳定版',
            });
            const gateDeclaredLlm = gateBundle?.lifecycleProgress?.threeTruthGate?.declaredRuntimeLlm || null;
            const resolvedRuntimeLlm = explicitRuntimeLlm
              ?? (draftState.draft?.metadata?.runtimeLlm ? validateRuntimeLlmDeclaration(draftState.draft.metadata.runtimeLlm) : null)
              ?? (gateDeclaredLlm === 'none' || gateDeclaredLlm === 'required' ? gateDeclaredLlm : 'none');
            const out = await promoteIterationDraft({
              workspaceRoot: storageRoot,
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
              sliceId: sid,
              releaseId: mut.body.releaseId || null,
              nextVersionLabel: mut.body.nextVersionLabel || null,
              contractVersion: mut.body.contractVersion || null,
              files: null,
              metadata: {
                ...(mut.body.metadata && typeof mut.body.metadata === 'object' ? mut.body.metadata : {}),
                runtimeLlm: resolvedRuntimeLlm,
              },
            });
            const cliHostsForRelease = resolvedRuntimeLlm === 'required' ? await ctx.getCliHostsCached(false) : [];
            const installGuidance = resolvedRuntimeLlm === 'required' && !cliHostsForRelease.some(h => h && h.available)
              ? RUNTIME_LLM_INSTALL_GUIDE
              : null;
            return {
              ...out,
              runtimeLlm: resolvedRuntimeLlm,
              ...(installGuidance ? { installGuidance } : {}),
            };
          }), { rootReal: storageRoot });
          ctx.cachedCatalog = null;
          ctx.repoCache.clear();
          ctx.lifecycleCache.clear();
          ctx.broadcast('runtime-change', { action: 'draft-promote', sliceId: sid, releaseId: promoted.releaseId, at: getStudioNowIso() });
          sendJson(res, 200, { ...promoted, ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/release/dry-run') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('执行公开发布干跑预检')) return;
          const dryOut = await runL3ReleasePreflight({
            tier: mut.body.tier || 'L3',
            repoRoot: mut.body.repoRoot || ctx.activeRootReal,
            confirmedSetupDigest: mut.body.confirmedSetupDigest || null,
            writeSetup: Boolean(mut.body.writeSetup),
            answers: mut.body.answers || null,
            releaseSkillBin: mut.body.releaseSkillBin || undefined,
            runNpmPackDryRun: Boolean(mut.body.runNpmPackDryRun),
          });
          sendJson(res, dryOut.statusCode || (dryOut.ok ? 200 : 409), {
            ...dryOut,
            themesPreviewed: dryOut.ok ? ['light', 'dark'] : [],
            ...mut.issueNextCsrfFields(),
          });
          return;
  })();
  return true;
}

  return false;
}
