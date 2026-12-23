// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU018
// @feature STU022
// @scenario S-015
// @scenario S-027
// 服务端上下文草稿切片与统一澄清态读写辅助函数。

import { createHash } from 'node:crypto';
import {
  lstat,
  readdir,
  readFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import {
  assertSafePathWithinBase,
  ensureStudioRuntimeDirs,
  migrateLegacySessionClarifyDraftOnce,
  normalizeSliceId,
  readClarifyState,
  readUiState,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
  writeUiState,
} from '../runtime-store.mjs';

export function createDraftAndClarifyHelpers(ctx) {
  const listActiveDraftsAtRoot = async storageRoot => {
    const layout = storageRoot === ctx.activeRootReal
      ? ctx.activeLayout
      : await resolveStudioRuntimeLayout({
          workspaceRoot: storageRoot,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
        });
    const drafts = [];
    const ents = await readdir(layout.iterationDraftsDir, { withFileTypes: true }).catch(() => []);
    for (const ent of ents.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
      const draftDir = join(layout.iterationDraftsDir, ent.name);
      const draftJsonPath = join(draftDir, 'draft.json');
      try {
        await assertSafePathWithinBase(layout.safeBaseBoundary, draftJsonPath);
        const st = await lstat(draftJsonPath);
        if (!st.isFile() || st.isSymbolicLink()) continue;
        const parsed = JSON.parse(await readFile(draftJsonPath, 'utf8'));
        if (parsed && parsed.status === 'draft') {
          const filesDir = join(draftDir, 'files');
          const filesSt = await lstat(filesDir).catch(() => null);
          drafts.push({
            sliceId: parsed.sliceId ? normalizeSliceId(parsed.sliceId) : normalizeSliceId(ent.name),
            draftDir,
            filesDir: (filesSt && filesSt.isDirectory() && !filesSt.isSymbolicLink()) ? filesDir : null,
            rawFilesDir: filesDir,
            draft: parsed,
          });
        }
      } catch {}
    }
    return { layout, drafts };
  };

  const resolveActiveDraftContext = async ({
    storageRoot,
    requestedTrack = null,
    requestedSliceId = null,
    allowAmbiguous = false,
  }) => {
    const normReqTrack = requestedTrack === 'release'
      ? 'release'
      : (requestedTrack === 'draft' ? 'draft' : null);
    const normReqSlice = requestedSliceId ? normalizeSliceId(requestedSliceId) : null;
    const { layout, drafts } = await listActiveDraftsAtRoot(storageRoot);

    if (normReqTrack === 'release') {
      return {
        layout,
        track: 'release',
        sliceId: normReqSlice || null,
        filesDir: null,
        rawFilesDir: null,
        activeDraft: null,
        activeDrafts: drafts,
      };
    }

    if (normReqSlice) {
      const matched = drafts.find(d => d.sliceId === normReqSlice) || null;
      return {
        layout,
        track: (normReqTrack === 'draft' || Boolean(matched)) ? 'draft' : 'release',
        sliceId: normReqSlice,
        filesDir: matched?.filesDir || null,
        rawFilesDir: matched?.rawFilesDir || null,
        activeDraft: matched,
        activeDrafts: drafts,
      };
    }

    if (drafts.length > 1) {
      if (!allowAmbiguous) {
        throw Object.assign(
          Object.assign(new Error(`当前项目存在多个并发活跃草稿切片（${drafts.map(d => d.sliceId).join('、')}），请显式指定 sliceId 后再执行。`), { i18nKey: 'server.error.context_helpers_drafts_1', i18nParams: { p1: drafts.map(d => d.sliceId).join('、') } }),
          {
            statusCode: 409,
            code: 'AMBIGUOUS_ACTIVE_DRAFT_SLICE',
            activeSliceIds: drafts.map(d => d.sliceId),
          },
        );
      }
      return {
        layout,
        track: 'draft',
        sliceId: drafts[0].sliceId,
        filesDir: drafts[0].filesDir,
        rawFilesDir: drafts[0].rawFilesDir,
        activeDraft: drafts[0],
        activeDrafts: drafts,
      };
    }

    if (drafts.length === 1) {
      return {
        layout,
        track: 'draft',
        sliceId: drafts[0].sliceId,
        filesDir: drafts[0].filesDir,
        rawFilesDir: drafts[0].rawFilesDir,
        activeDraft: drafts[0],
        activeDrafts: drafts,
      };
    }

    return {
      layout,
      track: normReqTrack || 'release',
      sliceId: null,
      filesDir: null,
      rawFilesDir: null,
      activeDraft: null,
      activeDrafts: [],
    };
  };

  const syncIterationDraftMetadataAfterWrite = async ({
    storageRoot,
    sliceId,
  }) => {
    const layout = storageRoot === ctx.activeRootReal
      ? ctx.activeLayout
      : await resolveStudioRuntimeLayout({
          workspaceRoot: storageRoot,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
        });
    const normSlice = normalizeSliceId(sliceId);
    const draftDir = await assertSafePathWithinBase(layout.safeBaseBoundary, join(layout.iterationDraftsDir, normSlice));
    const draftMetaFile = join(draftDir, 'draft.json');
    const filesDir = join(draftDir, 'files');
    let draft;
    try {
      const st = await lstat(draftMetaFile);
      if (st.isSymbolicLink() || !st.isFile()) return null;
      draft = JSON.parse(await readFile(draftMetaFile, 'utf8'));
    } catch {
      return null;
    }

    const fileDigests = {};
    const filesDirSt = await lstat(filesDir).catch(() => null);
    if (filesDirSt && filesDirSt.isDirectory() && !filesDirSt.isSymbolicLink()) {
      const walkDraft = async (curDir, prefix = '') => {
        const ents = await readdir(curDir, { withFileTypes: true }).catch(() => []);
        for (const ent of ents.sort((a, b) => a.name.localeCompare(b.name))) {
          const full = join(curDir, ent.name);
          const st = await lstat(full).catch(() => null);
          if (!st || st.isSymbolicLink()) continue;
          const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
          if (st.isDirectory()) {
            await walkDraft(full, rel);
          } else if (st.isFile()) {
            const buf = await readFile(full);
            fileDigests[rel] = `sha256:${createHash('sha256').update(buf).digest('hex')}`;
          }
        }
      };
      await walkDraft(filesDir);
    }

    const nowIso = new Date().toISOString();
    const updatedDraft = {
      ...draft,
      fileDigests,
      evalPassed: false,
      blindTested: false,
      evaluatedAt: null,
      evalReceiptDigest: null,
      updatedAt: nowIso,
    };
    await writeAtomicWithFsync(draftMetaFile, `${JSON.stringify(updatedDraft, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });

    const uiRead = await readUiState({
      workspaceRoot: storageRoot,
      homeDir: ctx.effectiveHomeDir,
      runtimeBaseDir: ctx.runtimeBaseDir,
    }).catch(() => null);
    if (uiRead?.state?.wizardBySlice?.[normSlice]) {
      const nextUi = structuredClone(uiRead.state);
      nextUi.wizardBySlice[normSlice].draftDirty = true;
      nextUi.wizardBySlice[normSlice].updatedAt = nowIso;
      if (nextUi.wizardBySlice[normSlice].iterationDraft) {
        nextUi.wizardBySlice[normSlice].iterationDraft = {
          ...nextUi.wizardBySlice[normSlice].iterationDraft,
          evalPassed: false,
          blindTested: false,
          evaluatedAt: null,
          evalReceiptDigest: null,
          updatedAt: nowIso,
        };
      }
      await writeUiState(
        { workspaceRoot: storageRoot, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir },
        nextUi,
        { extraSecrets: ctx.cachedSecretLiterals },
      ).catch(() => {});
    }
    return updatedDraft;
  };

  const readUnifiedClarifyStateForRoot = async ({ storageRoot, sliceId = 'default', sessionId = null } = {}) => {
    const layout = storageRoot === ctx.activeRootReal
      ? ctx.activeLayout
      : await resolveStudioRuntimeLayout({
          workspaceRoot: storageRoot,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
        });
    await ensureStudioRuntimeDirs(layout);

    // 统一从 L4 clarify-state.json 读取澄清态；仅在未初始化时执行一次性幂等旧会话迁移
    let clarifyRes = await readClarifyState({
      workspaceRoot: storageRoot,
      homeDir: ctx.effectiveHomeDir,
      runtimeBaseDir: ctx.runtimeBaseDir,
      sliceId,
    });
    if (!clarifyRes.initialized) {
      const ents = await readdir(layout.sessionsDir, { withFileTypes: true }).catch(() => []);
      const legacyItems = [];
      for (const ent of ents) {
        if (!ent.isFile() || !ent.name.endsWith('.json') || ent.isSymbolicLink()) continue;
        const abs = join(layout.sessionsDir, ent.name);
        try {
          const st = await lstat(abs);
          if (!st.isFile() || st.isSymbolicLink()) continue;
          const parsed = JSON.parse(await readFile(abs, 'utf8'));
          if (parsed?.clarifyTreeDraft && typeof parsed.clarifyTreeDraft === 'object' && !Array.isArray(parsed.clarifyTreeDraft)) {
            legacyItems.push({ abs, sid: ent.name.slice(0, -5), parsed, ts: Date.parse(parsed.updatedAt || '') || st.mtimeMs || 0 });
          }
        } catch {}
      }
      if (legacyItems.length > 0) {
        legacyItems.sort((a, b) => b.ts - a.ts);
        const newest = legacyItems[0];
        await migrateLegacySessionClarifyDraftOnce({
          workspaceRoot: storageRoot,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          sessionId: newest.sid,
          legacyDraft: newest.parsed.clarifyTreeDraft,
          sliceId,
          extraSecrets: ctx.cachedSecretLiterals,
        }).catch(() => {});
        for (const item of legacyItems) {
          try {
            const cleaned = { ...item.parsed, schemaVersion: 2, clarifyTreeDraft: null, updatedAt: new Date().toISOString() };
            await writeAtomicWithFsync(item.abs, `${JSON.stringify(cleaned, null, 2)}\n`, {
              baseDir: layout.safeBaseBoundary,
            });
          } catch {}
        }
        clarifyRes = await readClarifyState({
          workspaceRoot: storageRoot,
          homeDir: ctx.effectiveHomeDir,
          runtimeBaseDir: ctx.runtimeBaseDir,
          sliceId,
        });
      }
    }

    let sessionDoc = null;
    if (sessionId) {
      sessionDoc = await ctx.sessionRegistry.getSession({
        workspaceRoot: storageRoot,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        sessionId,
      }).catch(() => null);
    } else {
      const listed = await ctx.sessionRegistry.listSessions({
        workspaceRoot: storageRoot,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      }).catch(() => ({ sessions: [] }));
      sessionDoc = listed.sessions?.[0] || null;
    }

    return {
      ok: true,
      exists: Boolean(sessionDoc),
      sessionId: sessionDoc?.sessionId || null,
      rootDigest: layout.rootDigest,
      turns: Array.isArray(sessionDoc?.turns) ? sessionDoc.turns : [],
      messages: Array.isArray(sessionDoc?.messages) ? sessionDoc.messages : [],
      clarifyTreeDraft: clarifyRes.clarify || null,
      clarify: clarifyRes.clarify || null,
      clarifyState: clarifyRes.state,
      version: clarifyRes.version,
      sliceId: clarifyRes.sliceId,
      session: sessionDoc,
    };
  };

  return {
    listActiveDraftsAtRoot,
    resolveActiveDraftContext,
    syncIterationDraftMetadataAfterWrite,
    readUnifiedClarifyStateForRoot,
  };
}
