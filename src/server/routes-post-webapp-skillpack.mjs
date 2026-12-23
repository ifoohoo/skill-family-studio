// @requirement REQ-STUDIO-016
// @feature STU016
// @feature STU017
// @scenario S-021
// @scenario S-022

import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveRuntimeTargetPath } from '../runtime-bridge.mjs';
import {
  ensureStudioRuntimeDirs,
  normalizeSliceId,
  readUiState,
  writeUiState,
} from '../runtime-store.mjs';
import { createWebappSupervisor } from '../webapp-supervisor.mjs';
import { buildProcessDraftWithOpenBreakpoints, importMeetingPackageHtml, runResidentE2eSession } from '../process-meeting-bridge.mjs';
import {
  packSkillpack,
  RUNTIME_LLM_INSTALL_GUIDE,
  syncSkillToLocalHosts,
  unpackAndInstallSkillpack,
  validateRuntimeLlmDeclaration,
} from '../skillpack-bundler.mjs';
import {
  collectDiskFilesWithOverlay,
  isPackAllowlistedRelPath,
  maskDeepStringsWithSecrets,
  sendJson,
} from './http-security.mjs';

export async function handlePostWebappSkillpackRoutes(ctx, mut, req, res, url, pathname, reqMethod) {
if (pathname === '/api/studio/webapp/start') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('启动常驻小网页容器')) return;
          const sid = normalizeSliceId(mut.body.sliceId || 'internal-webapp');
          let sup = ctx.webappSupervisors.get(sid);
          if (!sup) {
            sup = createWebappSupervisor({
              workspaceRoot: ctx.activeRootReal,
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
              sliceId: sid,
              appPort: Number(mut.body.appPort) || 0,
              lanShareEnabled: Boolean(mut.body.lanShareEnabled),
              lanIp: mut.body.lanIp || null,
              schemaFields: Array.isArray(mut.body.schemaFields) ? mut.body.schemaFields : ['title', 'applicant'],
              appSchemaVersion: Number(mut.body.appSchemaVersion) || 1,
              activeReleaseId: mut.body.activeReleaseId || 'rel-v1.0',
              newFieldsOnlyInActiveRelease: Array.isArray(mut.body.newFieldsOnlyInActiveRelease) ? mut.body.newFieldsOnlyInActiveRelease : [],
              submitterToken: mut.body.submitterToken || null,
              adminToken: mut.body.adminToken || null,
            });
            ctx.webappSupervisors.set(sid, sup);
          }
          const info = await sup.start();
          sendJson(res, 200, { ...info, running: true, ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/webapp/verify-e2e') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('运行小网页端到端核验')) return;
          const sid = normalizeSliceId(mut.body.sliceId || 'internal-webapp');
          const sup = ctx.webappSupervisors.get(sid) || ctx.webappSupervisors.values().next().value || null;
          const e2eRes = await runResidentE2eSession({
            projectRoot: mut.body.projectRoot || ctx.activeRootReal,
            baseURL: mut.body.baseURL || sup?.url || `http://127.0.0.1:${ctx.server.address()?.port || 0}/`,
            implementBinding: mut.body.implementBinding || null,
            executeBinding: mut.body.executeBinding || null,
            implementInputs: mut.body.implementInputs || {},
            executeInputs: mut.body.executeInputs || {},
            browserAvailable: mut.body.browserAvailable !== false,
            runnerScriptPath: mut.body.runnerScriptPath || undefined,
            onAwaitUserApproval: async () => mut.body.approved === true,
          });
          sendJson(res, 200, { ...e2eRes, ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/webapp/lan-share') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('修改局域网共享开关')) return;
          const sid = normalizeSliceId(mut.body.sliceId || 'internal-webapp');
          const sup = ctx.webappSupervisors.get(sid) || ctx.webappSupervisors.values().next().value || null;
          const allowedOrigins = sup
            ? sup.setLanShare({ enabled: Boolean(mut.body.enabled), lanIp: mut.body.lanIp || null })
            : [`http://127.0.0.1:${ctx.server.address()?.port || 0}`];
          sendJson(res, 200, {
            ok: true,
            enabled: Boolean(mut.body.enabled),
            lanShareEnabled: Boolean(mut.body.enabled),
            allowedOrigins,
            ...mut.issueNextCsrfFields(),
          });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/webapp/export-resident') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('导出常驻独立小网页包')) return;
          if (Object.hasOwn(mut.body, 'files') && mut.body.files !== undefined) {
            sendJson(res, 400, {
              ok: false,
              code: 'CLIENT_FILES_OVERRIDE_FORBIDDEN',
              i18nKey: 'server.error.routes_post_webapp_skillpack_1', i18nParams: {  }, error: '禁止客户端传 files 覆盖导出载荷，后端仅从受管磁盘白名单或校验通过草稿采集。',
              ...mut.issueNextCsrfFields(),
            });
            return;
          }
          const sid = normalizeSliceId(mut.body.sliceId || 'internal-webapp');
          const outTarget = await ctx.resolveManagedOutboundRepoTarget({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: mut.body.repo ?? mut.body.repoId,
            rawSourceDir: mut.body.sourceDir ?? mut.body.repoReal ?? null,
          });
          if (!outTarget.ok) {
            sendJson(res, outTarget.statusCode, {
              ok: false,
              code: outTarget.code,
              error: outTarget.error,
              ...mut.issueNextCsrfFields(),
            });
            return;
          }
          const gateBundle = await ctx.assertThreeTruthReleaseGate({
            record: outTarget.targetRecord,
            repoReal: outTarget.targetRepoReal,
            storageRoot: outTarget.storageRoot,
            track: mut.body.track || null,
            sliceId: mut.body.sliceId || null,
            runtimeLlm: (mut.body.runtimeLlm === 'none' || mut.body.runtimeLlm === 'required') ? mut.body.runtimeLlm : null,
            actionLabel: '导出常驻独立小网页包',
          });
          const resolvedRuntimeLlm = validateRuntimeLlmDeclaration(mut.body.runtimeLlm);
          const extraSecrets = await ctx.getExtraSecrets();
          const diskRes = await collectDiskFilesWithOverlay({
            repoReal: gateBundle.resolvedRepoReal,
            draftFilesOverlayDir: gateBundle.draftCtx.filesDir || null,
            allowPredicate: isPackAllowlistedRelPath,
            extraSecrets,
          });
          if (Object.keys(diskRes.filesMap).length === 0) {
            sendJson(res, 409, {
              ok: false,
              code: 'NO_RELEASABLE_FILES',
              i18nKey: 'server.error.routes_post_webapp_skillpack_2', i18nParams: {  }, error: '当前项目未找到可打包的受管小网页或技能文件（如 webapp/schema.json、webapp/src/、plugin.json、skills/*/SKILL.md），已拒绝生成空壳包。',
              ...mut.issueNextCsrfFields(),
            });
            return;
          }
          const packed = await packSkillpack({
            files: diskRes.filesMap,
            packId: sid,
            version: String(mut.body.version || '1.0.0'),
            packType: 'internal_webapp',
            runtimeLlm: resolvedRuntimeLlm,
            lockedRules: Boolean(mut.body.lockRules ?? mut.body.lockedRules),
            extraSecrets,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
          });
          const cliHostsForExport = resolvedRuntimeLlm === 'required' ? await ctx.getCliHostsCached(false) : [];
          const installGuidance = resolvedRuntimeLlm === 'required' && !cliHostsForExport.some(h => h && h.available)
            ? RUNTIME_LLM_INSTALL_GUIDE
            : null;
          sendJson(res, 200, {
            ok: true,
            packId: packed.manifest.packId,
            runtimeLlm: resolvedRuntimeLlm,
            ...(installGuidance ? { installGuidance } : {}),
            packDigestSha256: packed.manifest.packDigestSha256,
            bytes: packed.zipBuffer.length,
            excludedAppdata: true,
            excludedBlacklistedPaths: diskRes.excludedBlacklistedPaths,
            ...mut.issueNextCsrfFields(),
          });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/cost-modeler/confirm-setup') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('确认成本建模运行环境')) return;
          const extraSecrets = await ctx.getExtraSecrets();
          await ctx.enqueueWrite(async () => {
            const uiCur = await readUiState({
              workspaceRoot: ctx.activeRootReal,
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
            });
            uiCur.state.dailyRunCursor = {
              ...(uiCur.state.dailyRunCursor || {}),
              costModelerConfirmed: mut.body.confirmed !== false,
            };
            await writeUiState(
              { workspaceRoot: ctx.activeRootReal, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir },
              uiCur.state,
              { extraSecrets },
            );
          });
          sendJson(res, 200, {
            ok: true,
            confirmed: mut.body.confirmed !== false,
            ready: true,
            ...mut.issueNextCsrfFields(),
          });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/process/export-meeting') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('生成流程会议包')) return;
          await ensureStudioRuntimeDirs(ctx.activeLayout);
          const exportDir = join(ctx.activeLayout.stagingDir, `process-export-${randomUUID().slice(0, 6)}`);
          const out = await ctx.enqueueWrite(() => buildProcessDraftWithOpenBreakpoints({
            sourceDocuments: Array.isArray(mut.body.sourceDocuments) ? mut.body.sourceDocuments : [],
            runDir: exportDir,
            processId: mut.body.processId || 'PROC_MAIN',
            processName: mut.body.processName || '部门业务流程',
            activities: Array.isArray(mut.body.activities) ? mut.body.activities : [],
            openBreakpoints: Array.isArray(mut.body.openBreakpoints) ? mut.body.openBreakpoints : [],
          }));
          ctx.lastProcessDraft = out.draft;
          sendJson(res, 200, { ...out, ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/process/import-meeting') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('回传覆盖部门流程')) return;
          if (mut.body.htmlContent || mut.body.htmlPath) {
            const resolvedHtmlPath = mut.body.htmlPath
              ? resolveRuntimeTargetPath(ctx.activeRootReal, mut.body.htmlPath, {
                  allowedRoots: [ctx.activeRootReal, ...ctx.allowedRoots, tmpdir()],
                  strict: true,
                })
              : null;
            await ensureStudioRuntimeDirs(ctx.activeLayout);
            const importOutDir = mut.body.outDir
              ? resolveRuntimeTargetPath(ctx.activeRootReal, mut.body.outDir, {
                  allowedRoots: [ctx.activeRootReal, ctx.activeLayout.runtimeDir, ...ctx.allowedRoots, tmpdir()],
                  strict: true,
                })
              : join(ctx.activeLayout.stagingDir, `process-import-${randomUUID().slice(0, 6)}`);
            const imported = await ctx.enqueueWrite(() => importMeetingPackageHtml({
              htmlContent: mut.body.htmlContent ?? null,
              htmlPath: resolvedHtmlPath,
              knowledgeDir: mut.body.knowledgeDir || null,
              sourceDraftPath: mut.body.sourceDraftPath || null,
              sourceDraft: mut.body.sourceDraft || ctx.lastProcessDraft || null,
              outDir: importOutDir,
              sourceDocuments: Array.isArray(mut.body.sourceDocuments) ? mut.body.sourceDocuments : [],
              nextRevision: mut.body.nextRevision || 'r02',
            }));
            ctx.lastProcessDraft = imported.draft;
            sendJson(res, 200, { ...imported, ...mut.issueNextCsrfFields() });
            return;
          }
          if (mut.body.isFinal === false) {
            sendJson(res, 422, {
              ok: false,
              code: 'MD-UNFINALIZED',
              i18nKey: 'server.error.routes_post_webapp_skillpack_3', i18nParams: {  }, error: '会议包尚处于草稿未定稿态，不可覆盖现有流程四件套。',
              ...mut.issueNextCsrfFields(),
            });
            return;
          }
          sendJson(res, 200, { ok: true, revision: 2, openQuestionCount: 0, ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/skillpack/export') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('导出 .skillpack 分发包')) return;
          if (Object.hasOwn(mut.body, 'files') && mut.body.files !== undefined) {
            sendJson(res, 400, {
              ok: false,
              code: 'CLIENT_FILES_OVERRIDE_FORBIDDEN',
              i18nKey: 'server.error.routes_post_webapp_skillpack_4', i18nParams: {  }, error: '禁止客户端传 files 覆盖导出包内容，后端仅从受管仓库或已验证草稿真实文件采集。',
              ...mut.issueNextCsrfFields(),
            });
            return;
          }
          const outTarget = await ctx.resolveManagedOutboundRepoTarget({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: mut.body.repo ?? mut.body.repoId,
            rawSourceDir: mut.body.sourceDir ?? mut.body.repoReal ?? mut.body.workspaceRoot ?? null,
          });
          if (!outTarget.ok) {
            sendJson(res, outTarget.statusCode, {
              ok: false,
              code: outTarget.code,
              error: outTarget.error,
              ...mut.issueNextCsrfFields(),
            });
            return;
          }
          const gateBundle = await ctx.assertThreeTruthReleaseGate({
            record: outTarget.targetRecord,
            repoReal: outTarget.targetRepoReal,
            storageRoot: outTarget.storageRoot,
            track: mut.body.track || null,
            sliceId: mut.body.sliceId || null,
            runtimeLlm: (mut.body.runtimeLlm === 'none' || mut.body.runtimeLlm === 'required') ? mut.body.runtimeLlm : null,
            actionLabel: '导出 .skillpack 分发包',
          });
          const resolvedRuntimeLlm = validateRuntimeLlmDeclaration(mut.body.runtimeLlm);
          const extraSecrets = await ctx.getExtraSecrets();
          const overlayForPack = gateBundle.draftCtx.filesDir || null;
          const diskRes = await collectDiskFilesWithOverlay({
            repoReal: outTarget.targetRepoReal,
            draftFilesOverlayDir: overlayForPack,
            allowPredicate: isPackAllowlistedRelPath,
            extraSecrets,
          });
          if (Boolean(mut.body.strictBlacklistReject) && diskRes.excludedBlacklistedPaths.length > 0) {
            sendJson(res, 400, {
              ok: false,
              code: 'PACK_FORBIDDEN_PATH',
              i18nKey: 'server.error.routes_post_webapp_skillpack_5', i18nParams: { p1: diskRes.excludedBlacklistedPaths[0] }, error: `检测到禁止进入 .skillpack 的敏感路径：${diskRes.excludedBlacklistedPaths[0]}`,
              ...mut.issueNextCsrfFields(),
            });
            return;
          }
          if (Object.keys(diskRes.filesMap).length === 0) {
            sendJson(res, 409, {
              ok: false,
              code: 'NO_RELEASABLE_FILES',
              i18nKey: 'server.error.routes_post_webapp_skillpack_6', i18nParams: {  }, error: '源目录中未发现任何白名单内的受管产物（如 plugin.json、skills/*/SKILL.md、webapp/ 或 artifacts/），已拒绝生成空壳包。',
              ...mut.issueNextCsrfFields(),
            });
            return;
          }
          const packRes = await packSkillpack({
            files: diskRes.filesMap,
            packId: mut.body.packId || 'studio-skillpack',
            version: mut.body.version || '1.0.0',
            packType: mut.body.packType || 'skill_assistant',
            runtimeLlm: resolvedRuntimeLlm,
            lockedRules: Boolean(mut.body.lockRules ?? mut.body.lockedRules),
            authorDisplayName: mut.body.authorDisplayName || '规则制定人',
            includeIntranetPreset: Boolean(mut.body.includeIntranetPreset),
            intranetModelPreset: mut.body.intranetModelPreset || (mut.body.includeIntranetPreset
              ? { endpointUrl: 'http://127.0.0.1:11434/v1', modelId: 'qwen-intranet', endpointTier: 'intranet_private' }
              : null),
            strictBlacklistReject: Boolean(mut.body.strictBlacklistReject),
            extraSecrets,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
          });
          const cliHostsForExport = resolvedRuntimeLlm === 'required' ? await ctx.getCliHostsCached(false) : [];
          const installGuidance = resolvedRuntimeLlm === 'required' && !cliHostsForExport.some(h => h && h.available)
            ? RUNTIME_LLM_INSTALL_GUIDE
            : null;
          sendJson(res, 200, {
            ok: true,
            packId: packRes.manifest.packId,
            version: packRes.manifest.version,
            runtimeLlm: resolvedRuntimeLlm,
            ...(installGuidance ? { installGuidance } : {}),
            manifest: packRes.manifest,
            packDigestSha256: packRes.manifest.packDigestSha256,
            bytes: packRes.zipBuffer.length,
            zipBase64: packRes.zipBuffer.toString('base64'),
            excludedBlacklistedPaths: [...new Set([...(diskRes.excludedBlacklistedPaths || []), ...(packRes.excludedBlacklistedPaths || [])])],
            ...mut.issueNextCsrfFields(),
          });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/skillpack/import') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          const rawB64 = mut.body.zipBase64 || mut.body.packBase64 || null;
          const packPath = mut.body.packPath
            ? resolveRuntimeTargetPath(ctx.activeRootReal, mut.body.packPath, {
                allowedRoots: [ctx.activeRootReal, ...ctx.allowedRoots, tmpdir()],
                strict: true,
              })
            : null;
          if (rawB64 || packPath) {
            const imported = await ctx.enqueueWrite(() => unpackAndInstallSkillpack({
              zipBuffer: rawB64 ? Buffer.from(String(rawB64), 'base64') : null,
              packPath,
              workspaceRoot: ctx.activeRootReal,
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
              newReleaseId: mut.body.newReleaseId || null,
              sliceId: mut.body.sliceId || null,
            }));
            ctx.lifecycleCache.clear();
            ctx.broadcast('runtime-change', { action: 'skillpack-import', consumerLockMode: imported.consumerLockMode || null, at: new Date().toISOString() });
            sendJson(res, 200, { ...imported, ...mut.issueNextCsrfFields() });
            return;
          }
          if (await mut.rejectIfConsumerLocked('无载荷重复升级规则')) return;
          sendJson(res, 200, { ok: true, version: 'v1.1.0', preservedAppdata: true, ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/skillpack/sync-hosts') {
  await (async () => {
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('同步技能到本地宿主')) return;
          if (Object.hasOwn(mut.body, 'files') && mut.body.files !== undefined) {
            sendJson(res, 400, {
              ok: false,
              code: 'CLIENT_FILES_OVERRIDE_FORBIDDEN',
              i18nKey: 'server.error.routes_post_webapp_skillpack_7', i18nParams: {  }, error: '禁止客户端传 files 覆盖本地宿主同步内容，后端仅采信已通过门禁的受管仓库。',
              ...mut.issueNextCsrfFields(),
            });
            return;
          }
          const outTarget = await ctx.resolveManagedOutboundRepoTarget({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: mut.body.repo ?? mut.body.repoId,
            rawSourceDir: mut.body.repoReal || mut.body.sourceDir || mut.body.workspaceRoot || null,
          });
          if (!outTarget.ok) {
            sendJson(res, outTarget.statusCode, {
              ok: false,
              code: outTarget.code,
              error: outTarget.error,
              ...mut.issueNextCsrfFields(),
            });
            return;
          }
          const syncExplicitRuntimeLlm = Object.hasOwn(mut.body, 'runtimeLlm') && mut.body.runtimeLlm !== undefined
            ? validateRuntimeLlmDeclaration(mut.body.runtimeLlm)
            : null;
          await ctx.assertThreeTruthReleaseGate({
            record: outTarget.targetRecord,
            repoReal: outTarget.targetRepoReal,
            storageRoot: outTarget.storageRoot,
            track: mut.body.track || null,
            sliceId: mut.body.sliceId || null,
            runtimeLlm: syncExplicitRuntimeLlm,
            actionLabel: '同步技能到本地宿主',
          });
          const resolvedHostTargetsRoot = mut.body.hostTargetsRoot
            ? resolveRuntimeTargetPath(ctx.activeRootReal, mut.body.hostTargetsRoot, {
                allowedRoots: [ctx.activeRootReal, ...ctx.allowedRoots, ctx.effectiveHomeDir, tmpdir()].filter(Boolean),
                strict: true,
              })
            : null;
          const extraSecrets = await ctx.getExtraSecrets();
          const synced = await ctx.enqueueWrite(() => syncSkillToLocalHosts({
            repoReal: outTarget.targetRepoReal,
            slug: mut.body.slug || mut.body.skillSlug || undefined,
            packType: mut.body.packType || undefined,
            homeDir: ctx.effectiveHomeDir || undefined,
            runtimeBaseDir: ctx.runtimeBaseDir,
            hostTargetsRoot: resolvedHostTargetsRoot,
            targetHosts: Array.isArray(mut.body.targetHosts)
              ? mut.body.targetHosts
              : (Array.isArray(mut.body.hosts) ? mut.body.hosts : undefined),
            simulateWindowsNoSymlink: Boolean(mut.body.simulateWindowsNoSymlink),
            extraSecrets,
          }));
          sendJson(res, 200, { ...maskDeepStringsWithSecrets(synced, extraSecrets, 'intranet_private'), ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

  return false;
}
