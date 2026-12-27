// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027

import { checkRequirementDuplicates, createRequirementEntry, updateRequirementDisposition } from '../requirements-manager.mjs';
import { probeHostsIsolated } from '../setup-advisor.mjs';
import { readStudioReviewStore, writeStudioReviewStore } from '../review-state.mjs';
import { getStudioNowIso } from '../runtime-store.mjs';
import { previewStudioTemplateScaffold } from '../template-wizard.mjs';
import { detectRepoTechSignals } from '../guided-workbench/profiles-stack.mjs';
import { issueProcedurePreview } from '../guided-workbench/procedure-confirm.mjs';
import { composeWorkbenchProfilesWithCustom, runSopReverseEngineering } from '../guided-workbench.mjs';
import { maskDeepStringsWithSecrets, sendJson } from './http-security.mjs';
import { handlePostArtifactLifecycleRoutes } from './routes-post-artifacts.mjs';
import { resolveEffectiveHostSelection } from '../stage-pipeline/environment.mjs';

export async function handlePostReadonlyAllowedRoutes(ctx, mut, req, res, url, pathname, reqMethod) {
if (pathname === '/api/studio/env') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          const rawPatch = mut.body.patch && typeof mut.body.patch === 'object' && !Array.isArray(mut.body.patch)
            ? mut.body.patch
            : mut.body;
          const patch = { ...rawPatch };
          delete patch.csrfToken;
          if (Object.hasOwn(patch, 'writable')) {
            if (!Object.hasOwn(patch, 'readonly')) {
              patch.readonly = !Boolean(patch.writable);
            }
            delete patch.writable;
          }
          if (await mut.isConsumerLocked()) {
            const allowedLockedKeys = new Set(['preferredHostId']);
            const illegalKeys = Object.keys(patch).filter(k => !allowedLockedKeys.has(k));
            if (illegalKeys.length > 0) {
              sendJson(res, 403, {
                ok: false,
                code: 'CONSUMER_LOCKED_READONLY',
                i18nKey: 'server.error.routes_post_readonly_allowed_1', i18nParams: { p1: illegalKeys.join('、') }, error: `只读锁定消费态（locked_consumer）仅允许切换首选宿主 preferredHostId，已拦截：${illegalKeys.join('、')}`,
                ...mut.issueNextCsrfFields(),
              });
              return;
            }
          }
          if (ctx.readonlyLocked === true && ((Object.hasOwn(patch, 'readonly') && patch.readonly === false) || patch.createProjectTitle)) {
            sendJson(res, 403, {
              ok: false,
              i18nKey: 'server.error.routes_post_readonly_allowed_2', i18nParams: {  }, error: '当前控制台由 CLI 以 --readonly 强锁定只读模式，禁止切换为可写或创建新项目。',
              ...mut.issueNextCsrfFields(),
            });
            return;
          }
          if (!ctx.activeWritable && patch.createProjectTitle) {
            sendJson(res, 403, {
              ok: false,
              i18nKey: 'server.error.routes_post_readonly_allowed_3', i18nParams: {  }, error: '当前控制台处于只读模式，禁止在工作区新建空白项目目录。',
              ...mut.issueNextCsrfFields(),
            });
            return;
          }
          if ((ctx.readonlyLocked === true || !ctx.activeWritable) && Object.hasOwn(patch, 'cliEnvInitScript')) {
            sendJson(res, 403, {
              ok: false,
              code: 'READONLY_INIT_SCRIPT_FORBIDDEN',
              i18nKey: 'server.error.routes_post_readonly_allowed_4', i18nParams: {  }, error: '只读模式下禁止修改启动前置环境脚本路径 cliEnvInitScript。',
              ...mut.issueNextCsrfFields(),
            });
            return;
          }
          if ((ctx.readonlyLocked === true || !ctx.activeWritable) && (
            Object.hasOwn(patch, 'lastWorkspaceRoot')
            || Object.hasOwn(patch, 'root')
            || Object.hasOwn(patch, 'scanRoots')
            || Object.hasOwn(patch, 'defaultWorkspaceRoot')
          )) {
            sendJson(res, 403, {
              ok: false,
              code: 'READONLY_DIRECTORY_SWITCH_FORBIDDEN',
              i18nKey: 'server.error.routes_post_readonly_allowed_5', i18nParams: {  }, error: '只读模式下禁止切换工作区根目录或修改扫描目录列表。',
              ...mut.issueNextCsrfFields(),
            });
            return;
          }
          if (Object.hasOwn(patch, 'preferredHostId') && String(patch.preferredHostId ?? '').trim().toLowerCase() === 'loopback-api-key') {
            sendJson(res, 400, {
              ok: false,
              code: 'UNSUPPORTED_HOST_ID',
              i18nKey: 'server.error.routes_post_readonly_allowed_6', i18nParams: {  }, error: '宿主 loopback-api-key 已退役，请改用受支持的本机 CLI 宿主（auto / antigravity / claude-code / codex / kimi-code / deepseek-harness）。',
              ...mut.issueNextCsrfFields(),
            });
            return;
          }
          const updated = await ctx.enqueueWrite(() => ctx.ops.updateStudioEnvironmentConfig({
            patch,
            homeDir: ctx.effectiveHomeDir ?? ctx.homeDir,
            effectiveHomeDir: ctx.effectiveHomeDir ?? null,
            runtimeBaseDir: ctx.runtimeBaseDir,
          }));
          const nextRoot = updated?.createdProjectRoot
            || updated?.activeRoot
            || updated?.lastWorkspaceRoot
            || patch.lastWorkspaceRoot
            || patch.createdProjectRoot
            || patch.root;
          const hasScanRoots = Object.hasOwn(patch, 'scanRoots');
          if (nextRoot) {
            await ctx.rebindActiveRoot(nextRoot, {
              scanRootsPatch: patch.scanRoots,
              hasScanRootsPatch: hasScanRoots,
            });
          } else if (hasScanRoots) {
            ctx.activeScanRoots = patch.scanRoots;
            ctx.cachedCatalog = null;
            ctx.catalogAt = 0;
            ctx.repoCache.clear();
            ctx.lifecycleCache.clear();
            const nextCat = await ctx.getCatalog(true).catch(() => null);
            ctx.refreshRuntimeWatchers(nextCat);
          }
          if (Object.hasOwn(patch, 'readonly')) {
            ctx.activeWritable = ctx.readonlyLocked === true ? false : !Boolean(updated?.preferences?.readonly ?? patch.readonly);
          }
          if (Object.hasOwn(patch, 'preferredHostId')) {
            ctx.activePreferredHostId = updated?.preferences?.preferredHostId || patch.preferredHostId;
          }
          if (Object.hasOwn(patch, 'uiMode')) {
            ctx.activeUiMode = updated?.preferences?.uiMode || patch.uiMode;
          }
          ctx.cliHostsProbeAt = 0;
          ctx.broadcast('catalog-change', { action: 'env-switch', at: new Date().toISOString() });
          const envState = await ctx.ops.getStudioEnvironmentState({
            root: ctx.activeRoot,
            scanRoots: ctx.activeScanRoots,
            writable: ctx.activeWritable,
            homeDir: ctx.effectiveHomeDir ?? ctx.homeDir,
            effectiveHomeDir: ctx.effectiveHomeDir ?? null,
            runtimeBaseDir: ctx.runtimeBaseDir,
            env: ctx.env,
            fallbackPreferences: typeof ctx.lastValidPreferences === 'object' ? ctx.lastValidPreferences : null,
            preferredHostIdOverride: ctx.activePreferredHostId || undefined,
          });
          const rawPreEntry = await ctx.ops.inspectPreEntryReadiness({
            root: ctx.activeRootReal,
            env: ctx.env,
            homeDir: ctx.effectiveHomeDir ?? ctx.homeDir,
            effectiveHostId: envState?.effectiveHostId || null,
            preferredHostId: envState?.preferredHostId || ctx.activePreferredHostId || 'auto',
            cliEnvInitScript: envState?.cliEnvInitScript || '',
            probeHostsFn: () => (
              ctx.env?.STUDIO_DISABLE_GLOBAL_HOST_FALLBACKS === '1' && !ctx.pipelineOverrides?.probeAvailableHosts
                ? probeHostsIsolated({ homeDir: ctx.effectiveHomeDir ?? ctx.homeDir, env: ctx.env, disableGlobalFallbacks: true, cliEnvInitScript: envState?.cliEnvInitScript || '' })
                : ctx.ops.probeAvailableHosts({ homeDir: ctx.effectiveHomeDir ?? ctx.homeDir, env: ctx.env, cliEnvInitScript: envState?.cliEnvInitScript || '' })
            ),
          }).catch(() => null);
          const preEntryReadiness = rawPreEntry
            ? maskDeepStringsWithSecrets(rawPreEntry, ctx.cachedSecretLiterals, 'intranet_private')
            : null;
          sendJson(res, 200, {
            ...envState,
            ok: true,
            rootDigest: ctx.activeRootDigest,
            readonlyLocked: Boolean(ctx.readonlyLocked),
            preEntryReadiness,
            ...mut.issueNextCsrfFields(),
          });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/agents/recheck') {
  await (async () => {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
          ctx.cliHostsProbeAt = 0;
          const [envState, cliHosts] = await Promise.all([
            ctx.ops.getStudioEnvironmentState({
              root: ctx.activeRoot,
              scanRoots: ctx.activeScanRoots,
              writable: ctx.activeWritable,
              homeDir: ctx.effectiveHomeDir ?? ctx.homeDir,
              effectiveHomeDir: ctx.effectiveHomeDir ?? null,
              runtimeBaseDir: ctx.runtimeBaseDir,
              env: ctx.env,
              fallbackPreferences: typeof ctx.lastValidPreferences === 'object' ? ctx.lastValidPreferences : null,
              preferredHostIdOverride: ctx.activePreferredHostId || undefined,
            }),
            ctx.getCliHostsCached(true),
          ]);
          const rawPreEntry = await ctx.ops.inspectPreEntryReadiness({
            root: ctx.activeRootReal,
            env: ctx.env,
            homeDir: ctx.effectiveHomeDir ?? ctx.homeDir,
            effectiveHostId: envState?.effectiveHostId || null,
            preferredHostId: envState?.preferredHostId || ctx.activePreferredHostId || 'auto',
            cliEnvInitScript: envState?.cliEnvInitScript || '',
            probeHostsFn: async () => cliHosts,
          }).catch(() => null);
          const preEntryReadiness = rawPreEntry
            ? maskDeepStringsWithSecrets(rawPreEntry, ctx.cachedSecretLiterals, 'intranet_private')
            : null;
          ctx.lifecycleCache.clear();
          ctx.broadcast('runtime-change', { action: 'agents-recheck', at: new Date().toISOString() });
          const unifiedRecheckHosts = Array.isArray(preEntryReadiness?.cliHosts) && preEntryReadiness.cliHosts.length > 0
            ? preEntryReadiness.cliHosts
            : envState?.availableHosts;
          const firstRecheckReady = Array.isArray(unifiedRecheckHosts)
            ? (unifiedRecheckHosts.find(h => h && (h.available || h.ready))?.hostId || null)
            : null;
          const recheckHostResolvedFrom = envState?.hostResolvedFrom || ((envState?.preferredHostId && envState.preferredHostId !== 'auto') ? 'explicit' : 'auto');
          const recheckExplicitUnavailable = recheckHostResolvedFrom === 'explicit' && (envState?.preferredHostUnavailable === true || envState?.effectiveHostId === null);
          let unifiedRecheckEffective = (envState?.effectiveHostId && envState.effectiveHostId !== 'auto') ? envState.effectiveHostId : null;
          if (!unifiedRecheckEffective && !recheckExplicitUnavailable) {
            unifiedRecheckEffective = recheckHostResolvedFrom === 'auto' && Array.isArray(unifiedRecheckHosts) && unifiedRecheckHosts.length > 0
              ? (resolveEffectiveHostSelection(unifiedRecheckHosts, 'auto').hostId || firstRecheckReady || null)
              : (firstRecheckReady || null);
          }
          sendJson(res, 200, {
            ...envState,
            ...(Array.isArray(unifiedRecheckHosts) ? { availableHosts: unifiedRecheckHosts } : {}),
            effectiveHostId: unifiedRecheckEffective,
            ok: true,
            rechecked: true,
            rootDigest: ctx.activeRootDigest,
            readonlyLocked: Boolean(ctx.readonlyLocked),
            probeResults: [],
            preEntryReadiness,
          });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/execution/preview') {
  await (async () => {
          if (reqMethod !== 'POST') {
            sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {}, error: '仅支持 POST 请求。' });
            return;
          }
          if (await mut.rejectIfConsumerLocked('预览官方规程执行参数')) return;
          const catalog = await ctx.getCatalog(false);
          const target = ctx.resolveWorkbenchRepo(catalog, mut.body.repo || mut.body.repoId);
          if (target.notFoundId) {
            sendJson(res, 404, {
              ok: false,
              i18nKey: 'server.error.skill_repo_not_found',
              i18nParams: { repo: target.notFoundId },
              error: `未找到指定的技能族仓库：${target.notFoundId}`,
            });
            return;
          }
          const procedureId = String(mut.body.procedureId || mut.body.actionId || '').trim();
          const rawOptions = mut.body.options !== undefined ? mut.body.options : (mut.body.params || {});
          const preview = await issueProcedurePreview({
            repoId: target.record?.id || catalog.primaryRepoId || 'workspace',
            repoReal: target.repoReal || ctx.activeRootReal,
            procedureId,
            options: rawOptions,
          });
          sendJson(res, 200, preview);
          return;
  })();
  return true;
}

if (pathname === '/api/studio/wizard/preview') {
  await (async () => {
          const preview = await previewStudioTemplateScaffold({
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
            allowedRoots: ctx.allowedRoots,
          });
          sendJson(res, 200, preview);
          return;
  })();
  return true;
}

if (pathname === '/api/studio/workbench/profiles/compose') {
  await (async () => {
          let signals = null;
          let composeRepoReal = ctx.activeRootReal || null;
          if (mut.body.repo || mut.body.repoId) {
            const catalog = await ctx.getCatalog(false);
            const target = ctx.resolveWorkbenchRepo(catalog, mut.body.repo || mut.body.repoId);
            if (!target.notFoundId && (target.repoReal || ctx.activeRootReal)) {
              composeRepoReal = target.repoReal || ctx.activeRootReal;
              signals = await detectRepoTechSignals(composeRepoReal).catch(() => null);
            }
          } else if (ctx.activeRootReal) {
            signals = await detectRepoTechSignals(ctx.activeRootReal).catch(() => null);
          }
          const composed = await composeWorkbenchProfilesWithCustom({
            repoReal: composeRepoReal,
            specs: mut.body.specs,
            customPaths: Array.isArray(mut.body.customPaths) ? mut.body.customPaths : null,
            answers: mut.body.answers,
            projectId: mut.body.projectId,
            projectName: mut.body.projectName,
            signals,
            enabledTypes: Array.isArray(mut.body.enabledTypes) ? mut.body.enabledTypes : null,
            disabledTypes: Array.isArray(mut.body.disabledTypes) ? mut.body.disabledTypes : null,
          });
          sendJson(res, 200, composed);
          return;
  })();
  return true;
}

if (pathname === '/api/studio/workbench/sop-reverse') {
  await (async () => {
          const wantsWrite = mut.body.writeToRepo === true;
          if (wantsWrite) {
            if (!ctx.activeWritable) {
              sendJson(res, 403, { ok: false, i18nKey: 'server.error.routes_post_readonly_allowed_7', i18nParams: {  }, error: '当前控制台处于只读模式；请去掉 --readonly 参数以启用落盘写入。' });
              return;
            }
            if (!mut.requireV1Csrf()) return;
            if (await mut.rejectIfConsumerLocked('写入逆推候选需求与故事草稿')) return;
            if (mut.body.hitlConfirmed !== true) {
              sendJson(res, 400, {
                ok: false,
                i18nKey: 'server.error.routes_post_readonly_allowed_8', i18nParams: {  }, error: '缺少人工显式确认（hitlConfirmed: true），已拒绝写入 artifacts/。',
                ...mut.issueNextCsrfFields(),
              });
              return;
            }
          }
          const catalog = await ctx.getCatalog(false);
          const target = ctx.resolveWorkbenchRepo(catalog, mut.body.repo || mut.body.repoId);
          if (target.notFoundId) {
            sendJson(res, 404, {
              ok: false,
              i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundId }, error: `未找到指定的技能族仓库：${target.notFoundId}`,
              ...(wantsWrite ? mut.issueNextCsrfFields() : {}),
            });
            return;
          }
          const targetRoot = target.repoReal || ctx.activeRootReal;
          const storageRoot = ctx.resolveStorageRootForRecord(target.record, Boolean(mut.body.repo || mut.body.repoId));
          const draftCtx = wantsWrite
            ? await ctx.resolveActiveDraftContext({
                storageRoot,
                requestedTrack: mut.body.track || null,
                requestedSliceId: mut.body.sliceId || null,
                allowAmbiguous: false,
              })
            : { track: 'release', sliceId: null, filesDir: null, rawFilesDir: null };
          const draftOverlayDir = draftCtx.track === 'draft' ? (draftCtx.rawFilesDir || draftCtx.filesDir) : null;
          const extraSecrets = await ctx.getExtraSecrets();
          const out = await (wantsWrite
            ? ctx.enqueueWrite(async () => {
                const revOut = await runSopReverseEngineering({
                  repoReal: targetRoot,
                  inputPath: mut.body.inputPath,
                  inputPaths: Array.isArray(mut.body.inputPaths) ? mut.body.inputPaths : null,
                  rawMarkdown: mut.body.rawMarkdown,
                  candidateId: mut.body.candidateId,
                  reqId: mut.body.reqId,
                  writeToRepo: true,
                  targetSubdir: mut.body.targetSubdir,
                  candidateEdits: mut.body.candidateEdits && typeof mut.body.candidateEdits === 'object' ? mut.body.candidateEdits : null,
                  excludedKeys: Array.isArray(mut.body.excludedKeys)
                    ? mut.body.excludedKeys
                    : (mut.body.excludedKeys && typeof mut.body.excludedKeys === 'object' ? Object.keys(mut.body.excludedKeys).filter(k => mut.body.excludedKeys[k]) : null),
                  draftFilesOverlayDir: draftOverlayDir,
                  extraSecrets,
                  env: ctx.env,
                });
                if (draftCtx.track === 'draft' && draftCtx.sliceId) {
                  await ctx.syncIterationDraftMetadataAfterWrite({
                    storageRoot,
                    sliceId: draftCtx.sliceId,
                  });
                }
                return revOut;
              })
            : runSopReverseEngineering({
                repoReal: targetRoot,
                inputPath: mut.body.inputPath,
                inputPaths: Array.isArray(mut.body.inputPaths) ? mut.body.inputPaths : null,
                rawMarkdown: mut.body.rawMarkdown,
                candidateId: mut.body.candidateId,
                reqId: mut.body.reqId,
                writeToRepo: false,
                candidateEdits: mut.body.candidateEdits && typeof mut.body.candidateEdits === 'object' ? mut.body.candidateEdits : null,
                excludedKeys: Array.isArray(mut.body.excludedKeys)
                  ? mut.body.excludedKeys
                  : (mut.body.excludedKeys && typeof mut.body.excludedKeys === 'object' ? Object.keys(mut.body.excludedKeys).filter(k => mut.body.excludedKeys[k]) : null),
                draftFilesOverlayDir: draftOverlayDir,
                extraSecrets,
                env: ctx.env,
              }));
          if (wantsWrite) {
            ctx.repoCache.clear();
            ctx.lifecycleCache.clear();
            ctx.broadcast('catalog-change', { action: 'sop-reverse-write', repoId: target.record?.id || null, at: getStudioNowIso() });
          }
          sendJson(res, 200, {
            ...out,
            ...(wantsWrite ? mut.issueNextCsrfFields() : {}),
          });
          return;
  })();
  return true;
}


if (pathname === '/api/studio/requirements/dedup-check') {
  await (async () => {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
          if (await mut.rejectIfConsumerLocked('执行需求查重比对')) return;
          const { catalog, record } = await mut.resolveExplicitRepoRecord();
          if (!record) return;
          const dedupOut = await checkRequirementDuplicates({
            repoRecord: record,
            catalog,
            runtimeDir: ctx.activeLayout.runtimeDir,
            payload: mut.body,
          });
          sendJson(res, 200, dedupOut);
          return;
  })();
  return true;
}

if (pathname === '/api/studio/requirements/create') {
  await (async () => {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('新增需求条目')) return;
          const { catalog, record } = await mut.resolveExplicitRepoRecord();
          if (!record) return;
          const storageRoot = ctx.resolveStorageRootForRecord(record, Boolean(mut.body.repo || mut.body.repoId));
          const draftCtx = await ctx.resolveActiveDraftContext({
            storageRoot,
            requestedTrack: mut.body.track || null,
            requestedSliceId: mut.body.sliceId || null,
            allowAmbiguous: false,
          });
          const extraSecrets = await ctx.getExtraSecrets();
          const draftOverlayDir = draftCtx.track === 'draft' ? (draftCtx.rawFilesDir || draftCtx.filesDir) : null;
          const createdOut = await ctx.enqueueWrite(async () => {
            const out = await createRequirementEntry({
              repoRecord: record,
              catalog,
              runtimeDir: ctx.activeLayout.runtimeDir,
              writable: ctx.activeWritable,
              payload: mut.body,
              extraSecrets,
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
              draftFilesOverlayDir: draftOverlayDir,
            });
            if (out?.writtenToDraftOverlay && draftCtx.track === 'draft' && draftCtx.sliceId) {
              await ctx.syncIterationDraftMetadataAfterWrite({
                storageRoot,
                sliceId: draftCtx.sliceId,
              });
            }
            return out;
          });
          if (createdOut?.ok) {
            ctx.cachedCatalog = null;
            ctx.catalogAt = 0;
            ctx.repoCache.delete(record.id);
            ctx.lifecycleCache.clear();
            ctx.broadcast('catalog-change', {
              action: 'requirement-create',
              repoId: record.id,
              reqId: createdOut.created?.id || null,
              at: new Date().toISOString(),
            });
          }
          sendJson(res, 200, { ...createdOut, ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/requirements/disposition') {
  await (async () => {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('修改需求处置状态')) return;
          const { catalog, record } = await mut.resolveExplicitRepoRecord();
          if (!record) return;
          const storageRoot = ctx.resolveStorageRootForRecord(record, Boolean(mut.body.repo || mut.body.repoId));
          const draftCtx = await ctx.resolveActiveDraftContext({
            storageRoot,
            requestedTrack: mut.body.track || null,
            requestedSliceId: mut.body.sliceId || null,
            allowAmbiguous: false,
          });
          const extraSecrets = await ctx.getExtraSecrets();
          const draftOverlayDir = draftCtx.track === 'draft' ? (draftCtx.rawFilesDir || draftCtx.filesDir) : null;
          const fb = ctx.getLegacyFallback(catalog);
          const dispOut = await ctx.enqueueWrite(async () => {
            const store = await readStudioReviewStore(ctx.activeRoot, {
              reviewsPath: ctx.reviewsPath,
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
              legacyFallbackRoot: fb.legacyFallbackRoot,
              defaultPrimaryRepoId: fb.defaultPrimaryRepoId,
            });
            const out = await updateRequirementDisposition({
              repoRecord: record,
              catalog,
              runtimeDir: ctx.activeLayout.runtimeDir,
              writable: ctx.activeWritable,
              reviewStore: store,
              saveReviewStoreFn: nextStore => writeStudioReviewStore(ctx.activeRoot, nextStore, {
                reviewsPath: ctx.reviewsPath,
                homeDir: ctx.effectiveHomeDir,
                runtimeBaseDir: ctx.runtimeBaseDir,
              }),
              payload: mut.body,
              extraSecrets,
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
              draftFilesOverlayDir: draftOverlayDir,
            });
            if (out?.writtenToDraftOverlay && draftCtx.track === 'draft' && draftCtx.sliceId) {
              await ctx.syncIterationDraftMetadataAfterWrite({
                storageRoot,
                sliceId: draftCtx.sliceId,
              });
            }
            return out;
          });
          if (dispOut?.ok) {
            ctx.cachedCatalog = null;
            ctx.catalogAt = 0;
            ctx.repoCache.delete(record.id);
            ctx.lifecycleCache.clear();
            ctx.broadcast('catalog-change', {
              action: 'requirement-disposition',
              repoId: record.id,
              reqId: dispOut.updated?.id || null,
              disposition: dispOut.updated?.disposition || null,
              at: new Date().toISOString(),
            });
          }
          sendJson(res, 200, { ...dispOut, ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

  if (await handlePostArtifactLifecycleRoutes(ctx, mut, req, res, url, pathname, reqMethod)) {
    return true;
  }

  return false;
}
