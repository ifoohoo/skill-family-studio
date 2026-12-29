// @requirement REQ-STUDIO-048
// @spec SPEC-STUDIO-20261229-1
// 需求池结项与驳回写接口路由（从 routes-reviews-and-inbox.mjs 独立拆出以严守 800 行上限）。

import { cleanString } from '../review-state.mjs';
import { rejectRepoInboxIdea, resolveRepoInboxIdeas } from '../guided-workbench/inbox-resolution.mjs';
import { sendJson } from './http-security.mjs';

export async function handlePostInboxMutationRoutes(ctx, mut, req, res, url, pathname, reqMethod) {
  if (pathname !== '/api/studio/inbox/resolve' && pathname !== '/api/studio/inbox/reject') {
    return false;
  }
  if (reqMethod !== 'POST') {
    sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {}, error: '仅支持 POST 请求。' });
    return true;
  }
  if (!mut.requireV1Csrf()) return true;
  const actionDesc = pathname === '/api/studio/inbox/resolve' ? '结项需求池条目' : '驳回需求池条目';
  if (await mut.rejectIfConsumerLocked(actionDesc)) return true;

  const repoParam = cleanString(
    mut.body?.repoId ?? mut.body?.repo ?? mut.body?.targetRepoId ?? mut.body?.targetRepo
      ?? url.searchParams.get('repoId') ?? url.searchParams.get('repo') ?? '',
    240,
  );
  if (!repoParam || repoParam.startsWith('/') || /[\\\u0000\r\n]|\.\./.test(repoParam)) {
    sendJson(res, 400, {
      ok: false,
      code: 'INVALID_REPO_ID',
      i18nKey: 'server.error.inbox_invalid_repo_id',
      i18nParams: {},
      error: '仅接受受管仓库编号（repoId），不接受路径参数。',
      ...mut.issueNextCsrfFields(),
    });
    return true;
  }
  const catalog = await ctx.getCatalog(false).catch(() => null);
  const repoRecord = catalog?.byId?.get(repoParam) || null;
  if (!repoRecord) {
    sendJson(res, 404, {
      ok: false,
      code: 'REPO_NOT_FOUND',
      i18nKey: 'server.error.inbox_repo_not_found',
      i18nParams: {},
      error: '未找到指定的受管仓库。',
      ...mut.issueNextCsrfFields(),
    });
    return true;
  }

  const allowedRoots = [...new Set([ctx.activeRootReal, ...(Array.isArray(ctx.allowedRoots) ? ctx.allowedRoots : [])].filter(Boolean))];
  try {
    const out = pathname === '/api/studio/inbox/resolve'
      ? await resolveRepoInboxIdeas({
          targetRepoReal: repoRecord.realPath,
          allowedRoots,
          ideaId: mut.body?.ideaId ?? mut.body?.id ?? '',
          ideaIds: Array.isArray(mut.body?.ideaIds) ? mut.body.ideaIds : [],
          status: mut.body?.status || 'resolved',
          promotedTo: mut.body?.promotedTo || '',
          note: mut.body?.note || mut.body?.resolutionNote || '',
        })
      : await rejectRepoInboxIdea({
          targetRepoReal: repoRecord.realPath,
          allowedRoots,
          ideaId: mut.body?.ideaId ?? mut.body?.id ?? '',
          note: mut.body?.note || mut.body?.reason || '',
        });
    if (ctx.repoCache && typeof ctx.repoCache.clear === 'function') ctx.repoCache.clear();
    if (typeof ctx.broadcast === 'function') {
      ctx.broadcast('catalog-change', {
        action: pathname === '/api/studio/inbox/resolve' ? 'inbox-resolve' : 'inbox-reject',
        repoId: repoRecord.id || repoParam,
        at: new Date().toISOString(),
      });
    }
    sendJson(res, 200, { ...out, ...mut.issueNextCsrfFields() });
  } catch (err) {
    const status = Number.isInteger(err?.statusCode) ? err.statusCode : 400;
    sendJson(res, status, {
      ok: false,
      code: err?.code || 'INBOX_MUTATION_FAILED',
      error: err?.message || '更新需求池条目状态失败。',
      ...mut.issueNextCsrfFields(),
    });
  }
  return true;
}
