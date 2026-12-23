// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-022
// @feature STU020
// @feature STU024
// @scenario S-025
// @scenario S-029

import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { registerStudioRepo, unregisterStudioRepo, updateStudioRepoMeta } from '../ecosystem.mjs';
import {
  applyAnnotationMutation,
  applyDecisionMutation,
  cleanString,
  readStudioReviewStore,
  splitQualifiedTargetId,
  writeStudioReviewStore,
} from '../review-state.mjs';
import { registerMonitorTarget, removeMonitorTarget, runSandboxExercise } from '../runtime-bridge.mjs';
import { readUiState, resolveStudioRuntimeLayout } from '../runtime-store.mjs';
import { disposeWebUsabilityFinding, runWebUsabilityCheck, skipWebUsabilityGate } from '../web-usability-bridge.mjs';
import { inspectPublicChatSensitivity, maskSensitiveLiterals } from '../sheet-guard.mjs';
import { runLiveStbAuditDemo, runSampleTrial } from '../stb-bridge.mjs';
import { executeStudioTemplateScaffold } from '../template-wizard.mjs';
import { ALLOWED_STAGE_ACTIONS, applyWorkbenchProfile, startStageExecutionJob } from '../guided-workbench.mjs';
import { maskDeepStringsWithSecrets, resolveEffectiveEndpointTier, sendJson } from './http-security.mjs';

const REVIEW_GATED_EXECUTION_ACTIONS = new Set(['public_package_build', 'deps_install_controlled', 'dsh_headless_trial', 'sft_validate_plan']);

export async function handlePostWorkbenchMiscRoutes(ctx, mut, req, res, url, pathname, reqMethod) {
if (pathname === '/api/studio/workbench/profiles/apply') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('应用项目画像与配置')) return;
          if (mut.body.hitlConfirmed !== true) {
            sendJson(res, 400, { ok: false, i18nKey: 'server.error.routes_post_workbench_misc_1', i18nParams: {  }, error: '缺少人工显式确认（hitlConfirmed: true），已拒绝写入项目画像。', ...mut.issueNextCsrfFields() });
            return;
          }
          const catalog = await ctx.getCatalog(false);
          const target = ctx.resolveWorkbenchRepo(catalog, mut.body.repo || mut.body.repoId);
          if (target.notFoundId) {
            sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundId }, error: `未找到指定的技能族仓库：${target.notFoundId}`, ...mut.issueNextCsrfFields() });
            return;
          }
          const storageRoot = ctx.resolveStorageRootForRecord(target.record, Boolean(mut.body.repo || mut.body.repoId));
          const draftCtx = await ctx.resolveActiveDraftContext({
            storageRoot,
            requestedTrack: mut.body.track || null,
            requestedSliceId: mut.body.sliceId || null,
            allowAmbiguous: false,
          });
          const draftOverlayDir = draftCtx.track === 'draft' ? (draftCtx.rawFilesDir || draftCtx.filesDir) : null;
          const extraSecrets = await ctx.getExtraSecrets();
          const applied = await ctx.enqueueWrite(async () => {
            const profOut = await applyWorkbenchProfile({
              repoReal: target.repoReal || ctx.activeRootReal,
              specs: mut.body.specs,
              customPaths: Array.isArray(mut.body.customPaths) ? mut.body.customPaths : null,
              projectId: mut.body.projectId,
              projectName: mut.body.projectName,
              syncGraphConfig: mut.body.syncGraphConfig !== false,
              draftFilesOverlayDir: draftOverlayDir,
              enabledTypes: Array.isArray(mut.body.enabledTypes) ? mut.body.enabledTypes : null,
              disabledTypes: Array.isArray(mut.body.disabledTypes) ? mut.body.disabledTypes : null,
              extraSecrets,
            });
            if (draftCtx.track === 'draft' && draftCtx.sliceId) {
              await ctx.syncIterationDraftMetadataAfterWrite({
                storageRoot,
                sliceId: draftCtx.sliceId,
              });
            }
            return profOut;
          });
          ctx.cachedCatalog = null;
          ctx.repoCache.clear();
          ctx.lifecycleCache.clear();
          ctx.broadcast('catalog-change', { action: 'profile-apply', repoId: target.record?.id || null, at: new Date().toISOString() });
          sendJson(res, 200, { ...maskDeepStringsWithSecrets(applied, extraSecrets, 'intranet_private'), ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/execution/run') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('启动受控工序执行')) return;
          if (mut.body.hitlConfirmed !== true) {
            sendJson(res, 400, { ok: false, i18nKey: 'server.error.routes_post_workbench_misc_2', i18nParams: {  }, error: '缺少人工显式确认（hitlConfirmed: true），已拒绝启动受控工序执行。', ...mut.issueNextCsrfFields() });
            return;
          }
          const actionId = cleanString(mut.body.actionId, 80);
          if (!actionId || !Object.hasOwn(ALLOWED_STAGE_ACTIONS, actionId)) {
            sendJson(res, 400, { ok: false, i18nKey: 'server.error.routes_post_workbench_misc_3', i18nParams: { p1: actionId || '' }, error: `不支持的受控工序动作：${actionId || ''}`, ...mut.issueNextCsrfFields() });
            return;
          }
          const catalog = await ctx.getCatalog(false);
          const target = ctx.resolveWorkbenchRepo(catalog, mut.body.repo || mut.body.repoId);
          if (target.notFoundId) {
            sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundId }, error: `未找到指定的技能族仓库：${target.notFoundId}`, ...mut.issueNextCsrfFields() });
            return;
          }
          const storageRoot = ctx.resolveStorageRootForRecord(target.record, Boolean(mut.body.repo || mut.body.repoId));
          if (REVIEW_GATED_EXECUTION_ACTIONS.has(actionId)) {
            await ctx.assertReviewGateClear({ record: target.record, repoReal: target.repoReal || ctx.activeRootReal, storageRoot, actionLabel: `执行受控工序 ${actionId}` });
          }
          const draftCtx = await ctx.resolveActiveDraftContext({
            storageRoot,
            requestedTrack: mut.body.track || null,
            requestedSliceId: mut.body.sliceId || null,
            allowAmbiguous: false,
          });
          const [uiCur, extraSecrets] = await Promise.all([
            readUiState({ workspaceRoot: storageRoot, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir }).catch(() => null),
            ctx.getExtraSecrets(),
          ]);
          const effectiveTier = resolveEffectiveEndpointTier({
            securityTier: uiCur?.state?.securityTier || 'public',
            requestedEndpointTier: mut.body.endpointTier,
          });
          const collectParamStrings = (val, depth = 0, out = []) => {
            if (depth > 4 || val === null || val === undefined) return out;
            if (typeof val === 'string') {
              if (val.trim()) out.push(val);
              return out;
            }
            if (Array.isArray(val)) {
              for (const item of val) collectParamStrings(item, depth + 1, out);
              return out;
            }
            if (typeof val === 'object') {
              for (const [k, v] of Object.entries(val)) {
                if (['extraSecrets', 'endpointTier', 'track', 'sliceId', 'draftFilesOverlayDir', 'csrfToken'].includes(k)) continue;
                collectParamStrings(v, depth + 1, out);
              }
            }
            return out;
          };
          const combinedParamsText = collectParamStrings(mut.body.params).join('\n');
          if (combinedParamsText.trim()) {
            const sens = inspectPublicChatSensitivity(combinedParamsText, {
              endpointTier: effectiveTier,
              extraSecrets,
            });
            if (sens.intercepted) {
              sendJson(res, 409, {
                ok: false,
                blocked: true,
                code: sens.code || 'PUBLIC_SENSITIVE_INPUT_INTERCEPTED',
                reasons: sens.reasons,
                maskedText: sens.maskedText,
                sensitiveColumns: sens.sensitiveColumns,
                ...(sens.i18nKey ? { i18nKey: sens.i18nKey, i18nParams: sens.i18nParams || {} } : (sens.message ? { i18nKey: 'server.error.dynamic_detail', i18nParams: { detail: sens.message } } : { i18nKey: 'server.error.public_sensitive_input_execution', i18nParams: {} })),
                error: sens.message || '检测到未脱敏凭据或公网商密敏感信息，已拦截工序执行参数。',
                ...mut.issueNextCsrfFields(),
              });
              return;
            }
          }
          const draftOverlayDir = draftCtx.track === 'draft' ? (draftCtx.rawFilesDir || draftCtx.filesDir) : null;
          const job = await ctx.enqueueWrite(() => startStageExecutionJob({
            actionId,
            repoReal: target.repoReal || ctx.activeRootReal,
            resolvedRoot: ctx.activeRootReal,
            params: mut.body.params && typeof mut.body.params === 'object' ? mut.body.params : {},
            draftFilesOverlayDir: draftOverlayDir,
            extraSecrets,
            endpointTier: effectiveTier,
            env: ctx.env,
            onWriteComplete: async () => {
              if (draftCtx.track === 'draft' && draftCtx.sliceId) {
                await ctx.syncIterationDraftMetadataAfterWrite({
                  storageRoot,
                  sliceId: draftCtx.sliceId,
                }).catch(() => {});
              }
              ctx.cachedCatalog = null;
              ctx.repoCache.clear();
              ctx.lifecycleCache.clear();
              ctx.broadcast('catalog-change', { action: actionId, repoId: target.record?.id || null, at: new Date().toISOString() });
            },
          }));
          sendJson(res, 200, { ...maskDeepStringsWithSecrets(job, extraSecrets, effectiveTier), ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/annotations' || pathname === '/api/studio/decisions') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('提交审阅结论或批注')) return;
          const catalog = await ctx.getCatalog(false);
          const reqRepo = cleanString(mut.body.repo, 140);
          const { repoId: embeddedRepo } = mut.body.target !== undefined && mut.body.target !== null
            ? splitQualifiedTargetId(cleanString(mut.body.target, 280))
            : { repoId: null };
          if (reqRepo && embeddedRepo && reqRepo !== embeddedRepo) {
            sendJson(res, 400, {
              ok: false,
              i18nKey: 'server.error.routes_post_workbench_misc_4', i18nParams: { p1: reqRepo, p2: embeddedRepo }, error: `请求体 repo (${reqRepo}) 与 target 内嵌仓库前缀 (${embeddedRepo}) 不一致。`,
              ...mut.issueNextCsrfFields(),
            });
            return;
          }
          const checkRepo = embeddedRepo || reqRepo;
          if (checkRepo && !catalog.byId.has(checkRepo)) {
            sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: checkRepo }, error: `未找到指定的技能族仓库：${checkRepo}`, ...mut.issueNextCsrfFields() });
            return;
          }
          const [uiCur, extraSecrets] = await Promise.all([
            readUiState({ workspaceRoot: ctx.activeRootReal, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir }).catch(() => null),
            ctx.getExtraSecrets(),
          ]);
          const effectiveTier = resolveEffectiveEndpointTier({
            securityTier: uiCur?.state?.securityTier || 'public',
            requestedEndpointTier: mut.body.endpointTier,
          });
          const sanitizedBody = {
            ...mut.body,
            ...(typeof mut.body.note === 'string' ? { note: maskSensitiveLiterals(mut.body.note, { extraSecrets, endpointTier: effectiveTier }) } : {}),
            ...(typeof mut.body.body === 'string' ? { body: maskSensitiveLiterals(mut.body.body, { extraSecrets, endpointTier: effectiveTier }) } : {}),
            ...(typeof mut.body.dispositionIntent === 'string' ? { dispositionIntent: maskSensitiveLiterals(mut.body.dispositionIntent, { extraSecrets, endpointTier: effectiveTier }) } : {}),
          };
          const effectiveRepoId = checkRepo || catalog.primaryRepoId || 'workspace';
          const decisionStatus = cleanString(sanitizedBody.status, 40);
          if (pathname === '/api/studio/decisions' && decisionStatus && decisionStatus !== 'pending' && !sanitizedBody.contentSha256) {
            const targetRec = catalog.byId.get(effectiveRepoId) || null;
            if (targetRec) {
              const entry = await ctx.getRepoEntry(targetRec, false).catch(() => null);
              const items = Array.isArray(entry?.publicSnapshot?.reviewItems) ? entry.publicSnapshot.reviewItems : [];
              const rawTarget = cleanString(sanitizedBody.target, 280);
              const strippedTarget = splitQualifiedTargetId(rawTarget).rawTarget || rawTarget;
              const matchedItem = items.find(it => (
                it && (it.target === strippedTarget || it.uid === strippedTarget || it.target === rawTarget || it.uid === rawTarget)
              ));
              if (matchedItem?.contentSha256) {
                sanitizedBody.contentSha256 = matchedItem.contentSha256;
              }
            }
          }
          const fb = ctx.getLegacyFallback(catalog);
          const out = await ctx.enqueueWrite(async () => {
            const store = await readStudioReviewStore(ctx.activeRoot, {
              reviewsPath: ctx.reviewsPath,
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
              legacyFallbackRoot: fb.legacyFallbackRoot,
              defaultPrimaryRepoId: fb.defaultPrimaryRepoId,
            });
            const mut = pathname === '/api/studio/annotations'
              ? applyAnnotationMutation(store, sanitizedBody, { repoId: effectiveRepoId })
              : applyDecisionMutation(store, sanitizedBody, { repoId: effectiveRepoId });
            const saved = await writeStudioReviewStore(ctx.activeRoot, store, {
              reviewsPath: ctx.reviewsPath,
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
            });
            return { ...mut, saved };
          });
          ctx.repoCache.clear();
          ctx.lifecycleCache.clear();
          ctx.broadcast('review-change', { repoId: effectiveRepoId, updatedAt: out.saved.updatedAt });
          sendJson(res, 200, {
            ok: true,
            effectiveStatus: out.effectiveStatus,
            ...(out.annotation ? { annotation: out.annotation } : {}),
            ...(out.deletedId ? { deletedId: out.deletedId } : {}),
            ...(out.decision ? { decision: out.decision } : {}),
            updatedAt: out.saved.updatedAt,
            decisions: out.saved.decisions,
            annotations: out.saved.annotations,
            ...mut.issueNextCsrfFields(),
          });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/runtime/register' || pathname === '/api/monitor/register') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('注册运行态监控源')) return;
          const registered = await ctx.enqueueWrite(async () => {
            const catalog = await ctx.getCatalog(false);
            const repoRoots = [...catalog.byId.values()].map(r => r.realPath);
            return registerMonitorTarget(ctx.activeRoot, mut.body, ctx.runtimeRegistryPath, {
              allowedRoots: [ctx.activeRoot, ...repoRoots, ...ctx.allowedRoots, tmpdir()],
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
            });
          });
          ctx.broadcast('runtime-change', { at: new Date().toISOString() });
          sendJson(res, 200, { ok: true, ...registered, ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/runtime/unregister' || (req.method === 'DELETE' && pathname === '/api/studio/runtime/target')) {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('移除运行态监控源')) return;
          const removed = await ctx.enqueueWrite(async () => {
            const catalog = await ctx.getCatalog(false);
            const repoRoots = [...catalog.byId.values()].map(r => r.realPath);
            return removeMonitorTarget(ctx.activeRoot, mut.body?.id ?? mut.body, ctx.runtimeRegistryPath, {
              allowedRoots: [ctx.activeRoot, ...repoRoots, ...ctx.allowedRoots, tmpdir()],
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
            });
          });
          ctx.broadcast('runtime-change', { at: new Date().toISOString() });
          sendJson(res, 200, { ok: true, ...removed, ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/runtime/sandbox') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('启动运行态并发沙箱演练')) return;
          const sbxOut = await ctx.enqueueWrite(async () => {
            if (ctx.sandboxHandle?.releaseLock) {
              try { await ctx.sandboxHandle.releaseLock(); } catch {}
            }
            if (ctx.sandboxHandle?.sandboxRoot) {
              try { await rm(ctx.sandboxHandle.sandboxRoot, { recursive: true, force: true }); } catch {}
            }
            ctx.sandboxHandle = await runSandboxExercise({ holdLock: true, simulateTimeout: true });
            return { target: ctx.sandboxHandle.targetEntry, lockHeld: Boolean(ctx.sandboxHandle.isLockHeld?.()) };
          });
          ctx.broadcast('runtime-change', { at: new Date().toISOString() });
          sendJson(res, 200, { ok: true, ...sbxOut, ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/runtime/sandbox/release') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('释放运行态沙箱锁')) return;
          const relOut = await ctx.enqueueWrite(async () => {
            const released = ctx.sandboxHandle?.releaseLock ? Boolean(await ctx.sandboxHandle.releaseLock()) : false;
            return { released, lockHeld: Boolean(ctx.sandboxHandle?.isLockHeld?.()) };
          });
          ctx.broadcast('runtime-change', { at: new Date().toISOString(), action: 'sandbox-release' });
          sendJson(res, 200, { ok: true, ...relOut, ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/repos/register') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('添加受管本地项目')) return;
          if (ctx.readonlyLocked === true || !ctx.activeWritable) {
            sendJson(res, 403, { ok: false, code: 'READONLY_MODE', i18nKey: 'server.error.routes_post_workbench_misc_5', i18nParams: {  }, error: '当前处于只读模式，禁止添加受管本地项目。', ...mut.issueNextCsrfFields() });
            return;
          }
          const saved = await ctx.enqueueWrite(async () => registerStudioRepo(ctx.activeRoot, {
            ...mut.body,
            allowUnconfigured: Boolean(mut.body.allowUnconfigured),
          }, {
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
          }));
          ctx.cachedCatalog = null;
          ctx.catalogAt = 0;
          ctx.repoCache.clear();
          ctx.lifecycleCache.clear();
          const nextCatalog = await ctx.getCatalog(true);
          ctx.refreshRuntimeWatchers(nextCatalog);
          const addedRec = [...nextCatalog.byId.values()].find(r => r.realPath === saved.realPath);
          ctx.broadcast('catalog-change', { action: 'register', repoId: addedRec?.id || null, at: new Date().toISOString() });
          sendJson(res, 200, {
            ok: true,
            addedRepoId: addedRec?.id || null,
            storagePath: saved.storagePath,
            ecosystem: {
              available: nextCatalog.available,
              count: nextCatalog.count,
              primaryRepoId: nextCatalog.primaryRepoId,
              repos: nextCatalog.repos,
            },
            ...mut.issueNextCsrfFields(),
          });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/repos/unregister') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('移除受管本地项目')) return;
          if (ctx.readonlyLocked === true || !ctx.activeWritable) {
            sendJson(res, 403, { ok: false, code: 'READONLY_MODE', i18nKey: 'server.error.routes_post_workbench_misc_6', i18nParams: {  }, error: '当前处于只读模式，禁止移除受管本地项目。', ...mut.issueNextCsrfFields() });
            return;
          }
          const curCatalog = await ctx.getCatalog(false);
          const saved = await ctx.enqueueWrite(async () => unregisterStudioRepo(ctx.activeRoot, mut.body, curCatalog, {
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
          }));
          ctx.cachedCatalog = null;
          ctx.catalogAt = 0;
          ctx.repoCache.clear();
          ctx.lifecycleCache.clear();
          const nextCatalog = await ctx.getCatalog(true);
          ctx.refreshRuntimeWatchers(nextCatalog);
          ctx.broadcast('catalog-change', { action: 'unregister', repoId: saved.removedRepoId, at: new Date().toISOString() });
          sendJson(res, 200, {
            ok: true,
            removedRepoId: saved.removedRepoId,
            mode: saved.mode,
            storagePath: saved.storagePath,
            ecosystem: {
              available: nextCatalog.available,
              count: nextCatalog.count,
              primaryRepoId: nextCatalog.primaryRepoId,
              repos: nextCatalog.repos,
            },
            ...mut.issueNextCsrfFields(),
          });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/repos/meta') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('更新项目说明元数据')) return;
          if (ctx.readonlyLocked === true || !ctx.activeWritable) {
            sendJson(res, 403, { ok: false, code: 'READONLY_MODE', i18nKey: 'server.error.routes_post_workbench_misc_7', i18nParams: {  }, error: '当前处于只读模式，禁止更新项目说明元数据。', ...mut.issueNextCsrfFields() });
            return;
          }
          const curCatalog = await ctx.getCatalog(false);
          const saved = await ctx.enqueueWrite(async () => updateStudioRepoMeta(ctx.activeRoot, mut.body, curCatalog, {
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
          }));
          ctx.cachedCatalog = null;
          ctx.catalogAt = 0;
          ctx.repoCache.clear();
          ctx.lifecycleCache.clear();
          const nextCatalog = await ctx.getCatalog(true);
          ctx.broadcast('catalog-change', { action: 'meta', repoId: saved.repoId, at: new Date().toISOString() });
          sendJson(res, 200, {
            ok: true,
            repoId: saved.repoId,
            storagePath: saved.storagePath,
            ecosystem: {
              available: nextCatalog.available,
              count: nextCatalog.count,
              primaryRepoId: nextCatalog.primaryRepoId,
              repos: nextCatalog.repos,
            },
            ...mut.issueNextCsrfFields(),
          });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/driver/run-demo') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('启动执行驱动演示进程')) return;
          if (mut.body.hitlConfirmed !== true) {
            sendJson(res, 400, { ok: false, i18nKey: 'server.error.routes_post_workbench_misc_8', i18nParams: {  }, error: '缺少人工显式确认（hitlConfirmed: true），已拒绝启动执行驱动进程。', ...mut.issueNextCsrfFields() });
            return;
          }
          const mode = mut.body.mode === 'clean' ? 'clean' : 'fabricated';
          const entry = await ctx.enqueueWrite(async () => runLiveStbAuditDemo({
            root: ctx.activeRoot,
            mode,
            hitlConfirmed: true,
          }));
          ctx.broadcast('runtime-change', { action: 'stb-demo', bundleId: entry.bundleId, at: new Date().toISOString() });
          sendJson(res, 200, { ok: true, entry, ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/driver/run-trial') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('启动最小样例试跑沙箱')) return;
          if (mut.body.hitlConfirmed !== true) {
            sendJson(res, 400, { ok: false, i18nKey: 'server.error.routes_post_workbench_misc_9', i18nParams: {  }, error: '缺少人工显式确认（hitlConfirmed: true），已拒绝启动最小样例试跑沙箱。', ...mut.issueNextCsrfFields() });
            return;
          }
          await ctx.assertReviewGateClear({ repoReal: ctx.activeRootReal, storageRoot: ctx.activeRootReal, actionLabel: '启动最小样例试跑沙箱' });
          const [uiCur, extraSecrets] = await Promise.all([
            readUiState({ workspaceRoot: ctx.activeRootReal, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir }).catch(() => null),
            ctx.getExtraSecrets(),
          ]);
          const effectiveTier = resolveEffectiveEndpointTier({
            securityTier: uiCur?.state?.securityTier || 'public',
            requestedEndpointTier: mut.body.endpointTier,
          });
          const trialInputText = [mut.body.subjectId, mut.body.promptText].filter(Boolean).join('\n');
          if (trialInputText.trim()) {
            const sens = inspectPublicChatSensitivity(trialInputText, {
              endpointTier: effectiveTier,
              extraSecrets,
            });
            if (sens.intercepted) {
              sendJson(res, 409, {
                ok: false,
                blocked: true,
                code: sens.code || 'PUBLIC_SENSITIVE_INPUT_INTERCEPTED',
                reasons: sens.reasons,
                maskedText: sens.maskedText,
                sensitiveColumns: sens.sensitiveColumns,
                ...(sens.i18nKey ? { i18nKey: sens.i18nKey, i18nParams: sens.i18nParams || {} } : (sens.message ? { i18nKey: 'server.error.dynamic_detail', i18nParams: { detail: sens.message } } : { i18nKey: 'server.error.public_sensitive_input_trial', i18nParams: {} })),
                error: sens.message || '检测到未脱敏凭据或公网商密敏感信息，已拦截沙箱试跑请求。',
                ...mut.issueNextCsrfFields(),
              });
              return;
            }
          }
          const out = await ctx.enqueueWrite(async () => runSampleTrial({
            root: ctx.activeRootReal,
            presetId: mut.body.presetId,
            subjectId: mut.body.subjectId,
            promptText: mut.body.promptText,
            hitlConfirmed: true,
            extraSecrets,
            hostId: mut.body.hostId || ctx.activePreferredHostId || null,
            profileId: mut.body.profileId || null,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
            endpointTier: effectiveTier,
          }));
          ctx.broadcast('runtime-change', { action: 'stb-trial', trialId: out.trial.trialId, bundleId: out.trial.bundleId, at: new Date().toISOString() });
          sendJson(res, 200, { ok: true, ...maskDeepStringsWithSecrets(out, extraSecrets, effectiveTier), ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/web-usability/run') {
  await (async () => {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('运行 Web 体验盲测')) return;
          const target = await ctx.resolveTargetRepoFromRequest({
            bodyRepo: mut.body.repo || mut.body.repoId,
            fallbackPrimaryWhenOmitted: true,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, code: 'REPO_NOT_FOUND', i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
            return;
          }
          await ctx.assertReviewGateClear({ record: target.targetRecord, repoReal: target.targetRepoReal, storageRoot: target.storageRoot, actionLabel: '运行 Web 体验盲测' });
          const targetLayout = await resolveStudioRuntimeLayout({
            workspaceRoot: target.storageRoot || ctx.activeRootReal,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
          });
          const runOut = await ctx.enqueueWrite(async () => runWebUsabilityCheck({
            projectRoot: target.targetRepoReal,
            runtimeDir: targetLayout.runtimeDir,
            targetId: cleanString(mut.body.targetId || '', 120) || null,
            scenarioId: cleanString(mut.body.scenarioId || '', 120) || null,
            goalId: cleanString(mut.body.goalId || '', 120) || null,
            stage: cleanString(mut.body.stage || '', 64) || null,
            ackDataEgress: mut.body.ackDataEgress === true,
            ackPrepareCommandDigest: cleanString(mut.body.ackPrepareCommandDigest || '', 128) || null,
            walkerModulePath: ctx.resolvedWebUsabilityOpts.walkerModulePath || null,
            blindwalkBin: ctx.resolvedWebUsabilityOpts.blindwalkBin || null,
            webCaptureBin: ctx.resolvedWebUsabilityOpts.webCaptureBin || null,
            hostEnv: ctx.resolvedWebUsabilityOpts.hostEnv || null,
            env: ctx.env,
          }), { rootReal: target.targetRepoReal, owner: 'web-usability-run' });
          ctx.lifecycleCache.clear();
          ctx.broadcast('runtime-change', {
            action: 'web-usability-run',
            repoId: target.targetRecord?.id || null,
            stageDecision: runOut.stageDecision || null,
            at: new Date().toISOString(),
          });
          sendJson(res, runOut.statusCode || (runOut.ok ? 200 : 400), {
            ...runOut,
            repoId: target.targetRecord?.id || null,
            ...mut.issueNextCsrfFields(),
          });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/web-usability/dispose') {
  await (async () => {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('处置 Web 体验盲测 P0 发现')) return;
          if (typeof mut.body.approverIsAuthor !== 'boolean') {
            sendJson(res, 400, {
              ok: false,
              errorCode: 'APPROVER_IS_AUTHOR_REQUIRED',
              i18nKey: 'server.error.routes_post_workbench_misc_10', i18nParams: {  }, error: '必须显式传入布尔值 approverIsAuthor（true 或 false）。',
              ...mut.issueNextCsrfFields(),
            });
            return;
          }
          const target = await ctx.resolveTargetRepoFromRequest({
            bodyRepo: mut.body.repo || mut.body.repoId,
            fallbackPrimaryWhenOmitted: true,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, code: 'REPO_NOT_FOUND', i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
            return;
          }
          await ctx.assertReviewGateClear({ record: target.targetRecord, repoReal: target.targetRepoReal, storageRoot: target.storageRoot, actionLabel: '处置 Web 体验盲测 P0 发现' });
          const targetLayout = await resolveStudioRuntimeLayout({
            workspaceRoot: target.storageRoot || ctx.activeRootReal,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
          });
          const dispOut = await ctx.enqueueWrite(async () => disposeWebUsabilityFinding({
            projectRoot: target.targetRepoReal,
            runtimeDir: targetLayout.runtimeDir,
            runId: cleanString(mut.body.runId || '', 120),
            findingId: cleanString(mut.body.findingId || '', 120),
            status: cleanString(mut.body.status || '', 64),
            reason: cleanString(mut.body.reason || '', 1000),
            approver: cleanString(mut.body.approver || '', 120),
            approverIsAuthor: mut.body.approverIsAuthor,
            stage: cleanString(mut.body.stage || '', 64) || null,
            blindwalkBin: ctx.resolvedWebUsabilityOpts.blindwalkBin || null,
            env: ctx.env,
          }), { rootReal: target.targetRepoReal, owner: 'web-usability-dispose' });
          ctx.lifecycleCache.clear();
          ctx.broadcast('runtime-change', {
            action: 'web-usability-dispose',
            repoId: target.targetRecord?.id || null,
            stageDecision: dispOut.stageDecision || null,
            at: new Date().toISOString(),
          });
          sendJson(res, dispOut.statusCode || (dispOut.ok ? 200 : 400), {
            ...dispOut,
            repoId: target.targetRecord?.id || null,
            ...mut.issueNextCsrfFields(),
          });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/web-usability/skip') {
  await (async () => {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('跳过 Web 体验盲测环境阻断')) return;
          if (typeof mut.body.approverIsAuthor !== 'boolean') {
            sendJson(res, 400, {
              ok: false,
              errorCode: 'APPROVER_IS_AUTHOR_REQUIRED',
              i18nKey: 'server.error.routes_post_workbench_misc_10', i18nParams: {  }, error: '必须显式传入布尔值 approverIsAuthor（true 或 false）。',
              ...mut.issueNextCsrfFields(),
            });
            return;
          }
          const target = await ctx.resolveTargetRepoFromRequest({
            bodyRepo: mut.body.repo || mut.body.repoId,
            fallbackPrimaryWhenOmitted: true,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, code: 'REPO_NOT_FOUND', i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
            return;
          }
          await ctx.assertReviewGateClear({ record: target.targetRecord, repoReal: target.targetRepoReal, storageRoot: target.storageRoot, actionLabel: '跳过 Web 体验盲测环境阻断' });
          const targetLayout = await resolveStudioRuntimeLayout({
            workspaceRoot: target.storageRoot || ctx.activeRootReal,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
          });
          const skipOut = await ctx.enqueueWrite(async () => skipWebUsabilityGate({
            projectRoot: target.targetRepoReal,
            runtimeDir: targetLayout.runtimeDir,
            runId: cleanString(mut.body.runId || '', 120),
            reason: cleanString(mut.body.reason || '', 1000),
            approver: cleanString(mut.body.approver || '', 120),
            approverIsAuthor: mut.body.approverIsAuthor,
            stage: cleanString(mut.body.stage || '', 64) || null,
            blindwalkBin: ctx.resolvedWebUsabilityOpts.blindwalkBin || null,
            env: ctx.env,
          }), { rootReal: target.targetRepoReal, owner: 'web-usability-skip' });
          ctx.lifecycleCache.clear();
          ctx.broadcast('runtime-change', {
            action: 'web-usability-skip',
            repoId: target.targetRecord?.id || null,
            stageDecision: skipOut.stageDecision || null,
            at: new Date().toISOString(),
          });
          sendJson(res, skipOut.statusCode || (skipOut.ok ? 200 : 400), {
            ...skipOut,
            repoId: target.targetRecord?.id || null,
            ...mut.issueNextCsrfFields(),
          });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/wizard/scaffold') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('创建项目模板骨架')) return;
          if (mut.body.hitlConfirmed !== true) {
            sendJson(res, 400, { ok: false, i18nKey: 'server.error.routes_post_workbench_misc_11', i18nParams: {  }, error: '缺少人工显式确认（hitlConfirmed: true），已拒绝创建项目骨架。', ...mut.issueNextCsrfFields() });
            return;
          }
          const created = await ctx.enqueueWrite(async () => executeStudioTemplateScaffold({
            workspaceRoot: ctx.activeRoot,
            parentDir: mut.body.parentDir,
            projectId: mut.body.projectId,
            projectName: mut.body.projectName,
            templateKind: mut.body.templateKind || null,
            templateId: mut.body.templateId,
            profileId: mut.body.profileId,
            licensingProfile: mut.body.licensingProfile,
            licensingVariant: mut.body.licensingVariant,
            seedArtifactGraph: mut.body.seedArtifactGraph !== false,
            initGitRepo: mut.body.initGitRepo !== false,
            expectedPlanDigest: mut.body.expectedPlanDigest,
            hitlConfirmed: true,
            allowedRoots: ctx.allowedRoots,
          }));

          let addedRepoId = null;
          let ecosystemPayload = null;
          if (mut.body.registerInStudio !== false && (created.seedArtifactGraph !== false || created.templateKind === 'software')) {
            try {
              const saved = await ctx.enqueueWrite(async () => registerStudioRepo(ctx.activeRoot, {
                repoPath: created.targetReal,
                title: created.project.projectName,
                allowUnconfigured: created.seedArtifactGraph === false,
              }, {
                homeDir: ctx.effectiveHomeDir,
                runtimeBaseDir: ctx.runtimeBaseDir,
              }));
              ctx.cachedCatalog = null;
              ctx.catalogAt = 0;
              ctx.repoCache.clear();
              ctx.lifecycleCache.clear();
              const nextCatalog = await ctx.getCatalog(true);
              ctx.refreshRuntimeWatchers(nextCatalog);
              const addedRec = [...nextCatalog.byId.values()].find(r => r.realPath === saved.realPath);
              addedRepoId = addedRec?.id || null;
              ecosystemPayload = {
                available: nextCatalog.available,
                count: nextCatalog.count,
                primaryRepoId: nextCatalog.primaryRepoId,
                repos: nextCatalog.repos,
              };
              ctx.broadcast('catalog-change', { action: 'wizard-scaffold', repoId: addedRepoId, at: new Date().toISOString() });
            } catch {
              // ignore optional auto-register failure if seedArtifactGraph was disabled
            }
          }

          const { targetReal: _omitReal, ...publicCreated } = created;
          sendJson(res, 200, {
            ...publicCreated,
            addedRepoId,
            ...(ecosystemPayload ? { ecosystem: ecosystemPayload } : {}),
            ...mut.issueNextCsrfFields(),
          });
          return;
  })();
  return true;
}
  return false;
}
