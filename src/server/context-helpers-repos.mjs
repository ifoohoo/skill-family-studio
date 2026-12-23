// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU018
// @feature STU022
// @scenario S-015
// @scenario S-027
// 服务端上下文仓储定位与根目录重绑辅助函数。

import { existsSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { cleanString } from '../review-state.mjs';
import { resolveRuntimeTargetPath } from '../runtime-bridge.mjs';
import {
  ensureStudioRuntimeDirs,
  importLegacyWorkspaceStudioReadOnly,
  recoverInterruptedJobs,
  resolveStudioRuntimeLayout,
} from '../runtime-store.mjs';
import { computePathDigest } from '../setup-advisor.mjs';

export function createRepoContextHelpers(ctx) {
  const rebindActiveRoot = async (nextRoot, { scanRootsPatch, hasScanRootsPatch = false } = {}) => {
    if (nextRoot) {
      ctx.activeRoot = resolve(nextRoot);
      ctx.activeRootReal = await realpath(ctx.activeRoot).catch(() => ctx.activeRoot);
      ctx.activeRootDigest = computePathDigest(ctx.activeRootReal);
      ctx.activeLayout = await resolveStudioRuntimeLayout({
        workspaceRoot: ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      });
      await ensureStudioRuntimeDirs(ctx.activeLayout);
      await recoverInterruptedJobs({
        workspaceRoot: ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      }).catch(() => {});
      await importLegacyWorkspaceStudioReadOnly({
        workspaceRoot: ctx.activeRootReal,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
      }).catch(() => {});
    }
    if (hasScanRootsPatch) {
      ctx.activeScanRoots = scanRootsPatch;
    }
    ctx.cachedCatalog = null;
    ctx.catalogAt = 0;
    ctx.repoCache.clear();
    ctx.lifecycleCache.clear();
    const nextCat = await ctx.getCatalog(true).catch(() => null);
    ctx.refreshRuntimeWatchers(nextCat);
  };

  const resolveStorageRootForRecord = (record, explicitRequested = false) => {
    if (explicitRequested && record?.realPath) return record.realPath;
    if (record?.realPath && record.realPath !== ctx.activeRootReal) {
      const recDigest = computePathDigest(record.realPath);
      const recRuntimeDir = join(ctx.activeLayout.runtimeBase, recDigest);
      if (
        existsSync(join(recRuntimeDir, 'iteration-drafts'))
        || existsSync(join(recRuntimeDir, 'eval-vault'))
        || existsSync(join(recRuntimeDir, 'current-release.json'))
      ) {
        return record.realPath;
      }
    }
    return ctx.activeRootReal;
  };

  const resolveTargetRepoFromRequest = async ({
    queryRepo = null,
    bodyRepo = null,
    fallbackPrimaryWhenOmitted = false,
  } = {}) => {
    const rawRepo = cleanString(queryRepo || bodyRepo || '', 240);
    const catalog = await ctx.getCatalog(false).catch(() => null);
    let targetRecord = null;
    if (rawRepo) {
      targetRecord = catalog?.byId?.get(rawRepo) || null;
      if (!targetRecord) {
        return {
          notFoundRepo: rawRepo,
          catalog,
          targetRecord: null,
          targetRepoReal: ctx.activeRootReal,
          storageRoot: ctx.activeRootReal,
          explicit: true,
        };
      }
      const targetRepoReal = targetRecord.realPath || ctx.activeRootReal;
      return {
        notFoundRepo: null,
        catalog,
        targetRecord,
        targetRepoReal,
        storageRoot: resolveStorageRootForRecord(targetRecord, true),
        explicit: true,
      };
    }
    if (fallbackPrimaryWhenOmitted && catalog?.primaryRepoId) {
      targetRecord = catalog.byId.get(catalog.primaryRepoId) || null;
      const targetRepoReal = targetRecord?.realPath || ctx.activeRootReal;
      return {
        notFoundRepo: null,
        catalog,
        targetRecord,
        targetRepoReal,
        storageRoot: resolveStorageRootForRecord(targetRecord, false),
        explicit: false,
      };
    }
    return {
      notFoundRepo: null,
      catalog,
      targetRecord: null,
      targetRepoReal: ctx.activeRootReal,
      storageRoot: ctx.activeRootReal,
      explicit: false,
    };
  };

  const resolveManagedOutboundRepoTarget = async ({
    queryRepo = null,
    bodyRepo = null,
    rawSourceDir = null,
    allowFallbackPrimary = true,
  } = {}) => {
    const catalog = await ctx.getCatalog(false).catch(() => null);
    const explicitRepo = cleanString(queryRepo || bodyRepo || '', 240);
    const records = catalog?.byId ? [...catalog.byId.values()] : [];
    const matchByRealPath = absReal => {
      if (!absReal) return null;
      const normAbs = resolve(absReal);
      return records.find(r => r.realPath === absReal)
        || records.find(r => r.realPath && resolve(r.realPath) === normAbs)
        || null;
    };

    let targetRecord = null;
    if (explicitRepo) {
      targetRecord = catalog?.byId?.get(explicitRepo) || null;
      if (!targetRecord) {
        return {
          ok: false,
          statusCode: 404,
          code: 'REPO_NOT_FOUND',
          i18nKey: 'server.error.repo_not_found', i18nParams: { repo: explicitRepo }, error: `未找到指定仓库：${explicitRepo}`,
        };
      }
    }

    let resolvedSourceReal = null;
    const rawSourceTrim = typeof rawSourceDir === 'string' ? rawSourceDir.trim() : '';
    if (rawSourceTrim) {
      try {
        resolvedSourceReal = resolveRuntimeTargetPath(ctx.activeRootReal, rawSourceTrim, {
          allowedRoots: [
            ctx.activeRootReal,
            ...ctx.allowedRoots,
            ...records.map(r => r.realPath).filter(Boolean),
            tmpdir(),
          ],
          strict: true,
        });
      } catch (err) {
        return {
          ok: false,
          statusCode: 403,
          code: 'UNMANAGED_SOURCE_DIR_FORBIDDEN',
          ...(err?.message
            ? { i18nKey: 'server.error.dynamic_detail', i18nParams: { detail: err.message } }
            : { i18nKey: 'server.error.unmanaged_source_dir_forbidden', i18nParams: { path: rawSourceTrim } }),
          error: err?.message || `已拒绝越界或未受管的源目录：${rawSourceTrim}`,
        };
      }
      const sourceMatchedRecord = matchByRealPath(resolvedSourceReal);
      if (!sourceMatchedRecord) {
        return {
          ok: false,
          statusCode: 403,
          code: 'UNMANAGED_SOURCE_DIR_FORBIDDEN',
          i18nKey: 'server.error.context_helpers_repos_1', i18nParams: { p1: rawSourceTrim }, error: `安全门禁拒绝未在生态目录注册的源目录：${rawSourceTrim}`,
        };
      }
      if (targetRecord && sourceMatchedRecord.id !== targetRecord.id) {
        return {
          ok: false,
          statusCode: 400,
          code: 'REPO_SOURCE_MISMATCH',
          i18nKey: 'server.error.context_helpers_repos_2', i18nParams: { p1: targetRecord.id, p2: sourceMatchedRecord.id }, error: `指定仓库 (${targetRecord.id}) 与源目录 (${sourceMatchedRecord.id}) 不一致，已拒绝跨仓混用。`,
        };
      }
      if (!targetRecord) {
        targetRecord = sourceMatchedRecord;
      }
    }

    if (!targetRecord && allowFallbackPrimary && catalog?.primaryRepoId) {
      targetRecord = catalog.byId.get(catalog.primaryRepoId) || null;
    }

    const targetRepoReal = resolvedSourceReal || targetRecord?.realPath || ctx.activeRootReal;
    const explicit = Boolean(explicitRepo || resolvedSourceReal);
    const storageRoot = targetRecord
      ? resolveStorageRootForRecord(targetRecord, explicit)
      : targetRepoReal;

    return {
      ok: true,
      catalog,
      targetRecord,
      targetRepoReal,
      storageRoot,
      hasExplicitSourceDir: Boolean(resolvedSourceReal),
      explicit,
    };
  };

  const resolveWorkbenchRepo = (catalog, rawExplicitId) => {
    const cleanId = cleanString(rawExplicitId, 140);
    if (cleanId) {
      const rec = catalog.byId.get(cleanId) || null;
      if (!rec) return { notFoundId: cleanId, record: null, repoReal: null };
      return { notFoundId: null, record: rec, repoReal: rec.realPath };
    }
    const primary = catalog.primaryRepoId ? catalog.byId.get(catalog.primaryRepoId) || null : null;
    return { notFoundId: null, record: primary, repoReal: primary?.realPath || ctx.activeRootReal };
  };

  return {
    rebindActiveRoot,
    resolveStorageRootForRecord,
    resolveTargetRepoFromRequest,
    resolveManagedOutboundRepoTarget,
    resolveWorkbenchRepo,
  };
}
