// @requirement REQ-STUDIO-026
// @feature STU027
// @scenario S-032
// 阶段①/②制品状态流转、下游新建、多制品草案预览与单需求一键拆解写盘 POST 路由处理器

import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyMultiArtifactDraft,
  buildMultiArtifactDraftPreview,
  buildRequirementDecomposeDraft,
  inspectRepoArtifactMeta,
  listInteractiveRequirements,
  updateRepoArtifactRecord,
  updateRequirementRecord,
  updateRequirementStatus,
} from '../requirements-manager.mjs';
import {
  buildStudioChildEnv,
  parseArtifactDraftBlock,
} from '../runtime-store.mjs';
import {
  invalidateCodeBackfillCache,
  recordBackfillLedgerCoverage,
  sanitizeBackfillModuleIds,
} from '../guided-workbench.mjs';
import {
  buildManagedSessionMetadata,
  loadExecutionDriver,
  readManagedReplyFromTrace,
  resolveHostForExecution,
} from '../stage-pipeline.mjs';
import { sendJson } from './http-security.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';

async function resolveServerVerifiedProvenance(ctx, { storageRoot, sessionId, turnId }) {
  const trimmedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!trimmedSessionId || typeof ctx.sessionRegistry?.getSession !== 'function') return null;
  const sessionDoc = await ctx.sessionRegistry.getSession({
    workspaceRoot: storageRoot,
    homeDir: ctx.effectiveHomeDir,
    runtimeBaseDir: ctx.runtimeBaseDir,
    sessionId: trimmedSessionId,
  }).catch(() => null);
  if (!sessionDoc || typeof sessionDoc !== 'object') return null;
  const hostId = typeof sessionDoc.hostId === 'string' ? sessionDoc.hostId.trim() : '';
  const modelId = typeof sessionDoc.modelId === 'string' ? sessionDoc.modelId.trim() : '';
  if (!hostId && !modelId) return null;
  let authorModelFamily = null;
  try {
    const driver = typeof ctx.pipelineOverrides?.loadExecutionDriver === 'function'
      ? await ctx.pipelineOverrides.loadExecutionDriver()
      : await loadExecutionDriver();
    if (typeof driver?.inferModelFamily === 'function') {
      authorModelFamily = driver.inferModelFamily(hostId, modelId) || null;
    }
  } catch {
    authorModelFamily = null;
  }
  return {
    sessionId: sessionDoc.sessionId || trimmedSessionId,
    turnId: turnId ? String(turnId).slice(0, 120) : null,
    authorHostId: hostId || null,
    authorModelId: modelId || null,
    authorModelFamily: authorModelFamily || null,
    provenanceSource: 'session_turn',
  };
}

function invalidateAndBroadcastRepo(ctx, record, action, extra = {}) {
  ctx.cachedCatalog = null;
  ctx.catalogAt = 0;
  if (record?.id) ctx.repoCache.delete(record.id);
  ctx.lifecycleCache.clear();
  ctx.broadcast('catalog-change', {
    action,
    repoId: record?.id || null,
    ...extra,
    at: new Date().toISOString(),
  });
}

async function generateAgentDecomposeDraft(ctx, { repoRecord, requirementItem, overlayDir, hostId, includeTypes }) {
  const driver = typeof ctx.pipelineOverrides?.loadExecutionDriver === 'function'
    ? await ctx.pipelineOverrides.loadExecutionDriver()
    : await loadExecutionDriver();
  const resolved = await resolveHostForExecution(hostId || 'auto', driver, {
    homeDir: ctx.effectiveHomeDir ?? ctx.homeDir,
    effectiveHomeDir: ctx.effectiveHomeDir ?? null,
    env: ctx.env,
    fallbackPreferences: typeof ctx.lastValidPreferences === 'object' ? ctx.lastValidPreferences : null,
  });
  if (!resolved?.hostId || typeof driver.runManagedHostCliSession !== 'function') {
    throw Object.assign(
      Object.assign(new Error(resolved?.preferredHostUnavailable
        ? `当前显式锁定的宿主 ${resolved.preferredHostId} 暂不可用，已失败关闭，不会静默切换其他引擎。`
        : '当前本机未检测到可用的受管智能体 CLI，请改用「按需求规则预填四联草案」或先绑定 CLI 宿主。'), { i18nKey: 'server.error.routes_post_artifacts_1', i18nParams: {  } }),
      { statusCode: 503, code: 'NO_AVAILABLE_HOST', hostResolvedFrom: resolved?.hostResolvedFrom || 'auto', preferredHostId: resolved?.preferredHostId || 'auto', preferredHostUnavailable: Boolean(resolved?.preferredHostUnavailable) },
    );
  }
  const meta = await inspectRepoArtifactMeta({ repoRecord, draftFilesOverlayDir: overlayDir });
  const reqTitle = requirementItem.title || requirementItem.id;
  const designHint = (meta.existingArtifactsByType?.design || []).map(d => `${d.id}（${d.title}）`).join('、') || '无';
  const typeSpecs = (meta.creatableTypes || [])
    .filter(c => !Array.isArray(includeTypes) || includeTypes.includes(c.type))
    .map(c => `- ${c.type}（${c.displayName}，下一建议编号：${c.nextAutoId}，正则：${c.idPattern || '默认'}）`)
    .join('\n');

  const prompt = [
    `请基于需求 ${requirementItem.id}「${reqTitle}」为其拆解下游制品草案（${(includeTypes || ['user_story', 'feature', 'scenario', 'decision']).join(' / ')}）。`,
    requirementItem.problemContext ? `背景与痛点：${requirementItem.problemContext}` : '',
    requirementItem.expectedOutcome ? `目标产出：${requirementItem.expectedOutcome}` : '',
    `已有设计文档可关联：${designHint}`,
    '当前仓库支持的可建类型与建议编号规则：',
    typeSpecs,
    '请仅在回复末尾输出一段 ```studio-artifact-draft JSON 块（仅用于新建下游制品，每项必须使用 "action":"create"，包含 type、title、status、summary、content、acceptanceCriteria 与 links；严禁输出 update/deprecate、targetRef 或 expectedTargetSha256），全部内容使用自然专业中文，不要修改仓库文件。',
  ].filter(Boolean).join('\n');

  const tmpBase = await realpath(tmpdir());
  const traceDir = await mkdtemp(join(tmpBase, 'sfs-decom-tr-'));
  try {
    const bundleId = `sfs-decom-${Date.now().toString(36)}`;
    const sessionMeta = buildManagedSessionMetadata(requirementItem.id, bundleId);
    await driver.runManagedHostCliSession({
      hostId: resolved.hostId,
      prompt,
      workspaceRoot: overlayDir || repoRecord.realPath,
      traceOutputDir: traceDir,
      bundleId,
      subject: sessionMeta.subject,
      attempt: sessionMeta.attempt,
      sourceEnv: buildStudioChildEnv(process.env),
      cliEnvInitScript: resolved.cliEnvInitScript || undefined,
      cliEnvHomeDir: ctx.effectiveHomeDir ?? ctx.homeDir ?? undefined,
      toolProfile: 'readonly',
      launchRoleSpec: { role: 'worker', duty: '单需求下游拆解草案生成' },
      timeoutMs: 90000,
    });
    const reply = await readManagedReplyFromTrace(traceDir, bundleId);
    const parsed = parseArtifactDraftBlock(reply);
    if (!parsed.ok || !parsed.draft) {
      throw Object.assign(
        Object.assign(new Error('智能体未能输出有效的多制品 JSON 草案块，请重试或改用规则预填草案。'), { i18nKey: 'server.error.routes_post_artifacts_2', i18nParams: {  } }),
        { statusCode: 422, code: 'INVALID_AGENT_DRAFT_OUTPUT' },
      );
    }
    const normArtifacts = parsed.draft.artifacts.map(art => {
      const normalized = { ...art, action: 'create' };
      delete normalized.targetRef;
      delete normalized.expectedTargetSha256;
      return {
        ...normalized,
        links: {
          ...(art.links || {}),
          requirements: [
            requirementItem.id,
            ...((art.links?.requirements || []).filter(r => r !== requirementItem.id)),
          ],
        },
      };
    });
    const preview = await buildMultiArtifactDraftPreview({
      repoRecord,
      draftFilesOverlayDir: overlayDir,
      draft: { artifacts: normArtifacts },
    });
    return {
      ...preview,
      generatedBy: 'agent',
      hostId: resolved.hostId,
      sourceRequirementId: requirementItem.id,
      sourceRequirementTitle: reqTitle,
      draft: { artifacts: normArtifacts },
    };
  } finally {
    await rm(traceDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function handlePostArtifactLifecycleRoutes(ctx, mut, req, res, url, pathname, reqMethod) {
  if (pathname === '/api/studio/requirements/status') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('流转需求生命周期状态')) return;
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
      const statusOut = await ctx.enqueueWrite(async () => {
        const out = await updateRequirementStatus({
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
          await ctx.syncIterationDraftMetadataAfterWrite({ storageRoot, sliceId: draftCtx.sliceId });
        }
        return out;
      });
      if (statusOut?.ok) {
        invalidateAndBroadcastRepo(ctx, record, 'requirement-status', {
          reqId: statusOut.updated?.id || null,
          status: statusOut.updated?.status || null,
        });
      }
      sendJson(res, 200, { ...statusOut, ...mut.issueNextCsrfFields() });
    })();
    return true;
  }

  if (pathname === '/api/studio/artifacts/draft-preview') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('生成制品变更预览')) return;
      const { record } = await mut.resolveExplicitRepoRecord();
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
      const rawDraft = mut.body.draft && typeof mut.body.draft === 'object'
        ? mut.body.draft
        : { artifacts: Array.isArray(mut.body.artifacts) ? mut.body.artifacts : [] };
      try {
        const serverProvenanceBinding = await resolveServerVerifiedProvenance(ctx, {
          storageRoot,
          sessionId: mut.body.sessionId,
          turnId: mut.body.turnId,
        });
        const preview = await buildMultiArtifactDraftPreview({
          repoRecord: record,
          draftFilesOverlayDir: draftOverlayDir,
          draft: rawDraft,
          serverProvenanceBinding,
          extraSecrets,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
        });
        sendJson(res, 200, { ...preview, ...mut.issueNextCsrfFields() });
      } catch (err) {
        const safeMsg = maskSensitiveLiterals(String(err?.message || '生成制品变更预览失败。'), { extraSecrets });
        sendJson(res, Number(err?.statusCode) || 400, {
          ok: false,
          code: err?.code || 'DRAFT_PREVIEW_FAILED',
          error: safeMsg,
          ...mut.issueNextCsrfFields(),
        });
      }
    })();
    return true;
  }

  if (pathname === '/api/studio/artifacts/apply-draft' || pathname === '/api/studio/artifacts/create') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('创建制品并补齐关联边')) return;
      const { record } = await mut.resolveExplicitRepoRecord();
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
      const rawDraft = pathname === '/api/studio/artifacts/create'
        ? { artifacts: [mut.body.artifact && typeof mut.body.artifact === 'object' ? mut.body.artifact : mut.body] }
        : (mut.body.draft && typeof mut.body.draft === 'object'
            ? mut.body.draft
            : { artifacts: Array.isArray(mut.body.artifacts) ? mut.body.artifacts : [] });

      const backfillModuleIds = sanitizeBackfillModuleIds(mut.body.backfillModuleIds);
      try {
        const serverProvenance = await resolveServerVerifiedProvenance(ctx, {
          storageRoot,
          sessionId: mut.body.sessionId,
          turnId: mut.body.turnId,
        });
        const appliedOut = await ctx.enqueueWrite(async () => {
          const out = await applyMultiArtifactDraft({
            repoRecord: record,
            writable: ctx.activeWritable,
            draftFilesOverlayDir: draftOverlayDir,
            draft: rawDraft,
            previewToken: mut.body.previewToken || null,
            serverProvenance,
            extraSecrets,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
          });
          if (out?.writtenToDraftOverlay && draftCtx.track === 'draft' && draftCtx.sliceId) {
            await ctx.syncIterationDraftMetadataAfterWrite({ storageRoot, sliceId: draftCtx.sliceId });
          }
          if (out?.ok && backfillModuleIds.length > 0 && Array.isArray(out.created) && out.created.length > 0) {
            await recordBackfillLedgerCoverage({
              workspaceRoot: storageRoot || ctx.activeRootReal,
              repoId: record.id || 'default',
              moduleIds: backfillModuleIds,
              artifactIds: out.created.map(c => c.id).filter(Boolean),
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
            }).catch(() => null);
          }
          return out;
        });
        if (appliedOut?.ok) {
          invalidateCodeBackfillCache(record.realPath || null);
          invalidateAndBroadcastRepo(ctx, record, 'artifact-draft-applied', {
            createdIds: (appliedOut.created || []).map(c => c.id),
            updatedIds: (appliedOut.updated || []).map(u => (typeof u === 'string' ? u : u?.id)).filter(Boolean),
            deprecatedIds: (appliedOut.deprecated || []).map(d => (typeof d === 'string' ? d : d?.id)).filter(Boolean),
            txnId: appliedOut.txnId || null,
          });
        }
        sendJson(res, 200, { ...appliedOut, ...mut.issueNextCsrfFields() });
      } catch (err) {
        const safeMsg = maskSensitiveLiterals(String(err?.message || '应用制品变更草案失败。'), { extraSecrets });
        sendJson(res, Number(err?.statusCode) || 400, {
          ok: false,
          code: err?.code || 'DRAFT_APPLY_FAILED',
          error: safeMsg,
          ...mut.issueNextCsrfFields(),
        });
      }
    })();
    return true;
  }

  if (pathname === '/api/studio/requirements/decompose') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (mut.body.apply === true && await mut.rejectIfConsumerLocked('拆解需求并生成下游制品')) return;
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
      const rawReqId = String(mut.body.reqId ?? mut.body.id ?? '').replace(/^requirement:/i, '').trim();
      if (!rawReqId) {
        sendJson(res, 400, { ok: false, i18nKey: 'server.error.routes_post_artifacts_3', i18nParams: {  }, error: '请指定待拆解的需求编号 reqId。', ...mut.issueNextCsrfFields() });
        return;
      }
      const listed = await listInteractiveRequirements({
        repoRecord: record,
        catalog,
        runtimeDir: ctx.activeLayout.runtimeDir,
        draftFilesOverlayDir: draftOverlayDir,
      });
      const requirementItem = (listed.items || []).find(it => it.id === rawReqId || it.uid === `requirement:${rawReqId}`);
      if (!requirementItem) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.routes_post_artifacts_4', i18nParams: { p1: rawReqId }, error: `未找到目标需求：${rawReqId}`, ...mut.issueNextCsrfFields() });
        return;
      }

      const mode = String(mut.body.mode || 'template').trim().toLowerCase();
      const previewOut = mode === 'agent'
        ? await generateAgentDecomposeDraft(ctx, {
            repoRecord: record,
            requirementItem,
            overlayDir: draftOverlayDir,
            hostId: mut.body.hostId || ctx.activePreferredHostId || 'auto',
            includeTypes: mut.body.includeTypes,
          })
        : await buildRequirementDecomposeDraft({
            repoRecord: record,
            requirementItem,
            draftFilesOverlayDir: draftOverlayDir,
            includeTypes: mut.body.includeTypes,
            linkDesignIds: mut.body.linkDesignIds,
            initialStatus: mut.body.initialStatus || null,
            extraSecrets,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
          });

      if (mut.body.apply === true) {
        const appliedOut = await ctx.enqueueWrite(async () => {
          const out = await applyMultiArtifactDraft({
            repoRecord: record,
            writable: ctx.activeWritable,
            draftFilesOverlayDir: draftOverlayDir,
            draft: previewOut.draft,
            extraSecrets,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
          });
          if (out?.writtenToDraftOverlay && draftCtx.track === 'draft' && draftCtx.sliceId) {
            await ctx.syncIterationDraftMetadataAfterWrite({ storageRoot, sliceId: draftCtx.sliceId });
          }
          return out;
        });
        if (appliedOut?.ok) {
          invalidateAndBroadcastRepo(ctx, record, 'requirement-decomposed', {
            reqId: requirementItem.id,
            createdIds: (appliedOut.created || []).map(c => c.id),
          });
        }
        sendJson(res, 200, { ...appliedOut, preview: previewOut, ...mut.issueNextCsrfFields() });
        return;
      }

      sendJson(res, 200, { ...previewOut, ...mut.issueNextCsrfFields() });
    })();
    return true;
  }

  if (pathname === '/api/studio/requirements/update') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('原位修订需求条目')) return;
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
      const updateOut = await ctx.enqueueWrite(async () => {
        const out = await updateRequirementRecord({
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
          await ctx.syncIterationDraftMetadataAfterWrite({ storageRoot, sliceId: draftCtx.sliceId });
        }
        return out;
      });
      if (updateOut?.ok) {
        invalidateAndBroadcastRepo(ctx, record, 'requirement-updated', {
          reqId: updateOut.updated?.id || null,
          status: updateOut.updated?.status || null,
        });
      }
      sendJson(res, 200, { ...updateOut, ...mut.issueNextCsrfFields() });
    })();
    return true;
  }

  if (pathname === '/api/studio/artifacts/update') {
    await (async () => {
      if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
      if (!mut.requireV1Csrf()) return;
      if (await mut.rejectIfConsumerLocked('修订下游或受管制品')) return;
      const { record } = await mut.resolveExplicitRepoRecord();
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
      const artOut = await ctx.enqueueWrite(async () => {
        const out = await updateRepoArtifactRecord({
          repoRecord: record,
          writable: ctx.activeWritable,
          payload: mut.body,
          extraSecrets,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          draftFilesOverlayDir: draftOverlayDir,
        });
        if (out?.writtenToDraftOverlay && draftCtx.track === 'draft' && draftCtx.sliceId) {
          await ctx.syncIterationDraftMetadataAfterWrite({ storageRoot, sliceId: draftCtx.sliceId });
        }
        return out;
      });
      if (artOut?.ok) {
        invalidateAndBroadcastRepo(ctx, record, 'artifact-updated', {
          id: artOut.updated?.id || null,
          type: artOut.updated?.type || null,
        });
      }
      sendJson(res, 200, { ...artOut, ...mut.issueNextCsrfFields() });
    })();
    return true;
  }

  return false;
}
