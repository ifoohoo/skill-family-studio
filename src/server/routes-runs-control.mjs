// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// 受控运行只读状态查询（免锁）与受控取消接口（不返回 409 于写锁冲突域之外保持既有契约）。

import { cleanString } from '../review-state.mjs';
import { cancelQueuedRun, getRunStatus } from '../runtime-store.mjs';
import { sendJson } from './http-security.mjs';
import { requireStrictHost, resolveGuardOrRunRepoRecord } from './routes-v018-shared.mjs';

const CANCEL_ROUTE_RE = /^\/api\/studio\/runs\/([^/]+)\/cancel$/;

function safeDecodeRunId(raw) {
  try {
    return decodeURIComponent(String(raw ?? '')).trim();
  } catch {
    return '';
  }
}

export async function handleReadRunsControlRoutes(ctx, req, res, url, pathname, reqMethod) {
  if (pathname !== '/api/studio/execution/runs/status') return false;
  if (!requireStrictHost(ctx, req, res)) return true;
  if (reqMethod !== 'GET') {
    sendJson(res, 405, { ok: false, code: 'METHOD_GET_ONLY', error: '仅支持 GET 请求。' });
    return true;
  }
  const repoRaw = cleanString(url.searchParams.get('repo') || url.searchParams.get('repoId') || '', 240);
  const runId = cleanString(url.searchParams.get('runId') || '', 240);
  if (!repoRaw) {
    sendJson(res, 400, { ok: false, code: 'REPO_SCOPE_REQUIRED', error: '必须提供 repo 参数以限定仓库范围。' });
    return true;
  }
  if (!runId) {
    sendJson(res, 400, { ok: false, code: 'RUN_ID_REQUIRED', error: '必须提供 runId 参数。' });
    return true;
  }
  const repoRes = await resolveGuardOrRunRepoRecord(ctx, repoRaw);
  if (!repoRes.ok) {
    sendJson(res, repoRes.statusCode, { ok: false, code: repoRes.code, error: repoRes.error });
    return true;
  }
  const record = repoRes.record;
  const result = await getRunStatus({
    repoId: record.id,
    repoRealpath: record.realPath,
    homeDir: ctx.effectiveHomeDir,
    runtimeBaseDir: ctx.runtimeBaseDir,
    runId,
  });
  if (result.statusCode !== 200) {
    sendJson(res, result.statusCode || 404, {
      ok: false,
      code: result.code || 'RUN_NOT_FOUND',
      error: result.error || '未找到运行记录。',
    });
    return true;
  }
  sendJson(res, 200, result.body);
  return true;
}

export async function handlePostRunsControlRoutes(ctx, mut, req, res, url, pathname, reqMethod) {
  const match = CANCEL_ROUTE_RE.exec(pathname);
  if (!match) return false;
  if (!requireStrictHost(ctx, req, res)) return true;
  if (reqMethod !== 'POST') {
    sendJson(res, 405, { ok: false, code: 'METHOD_POST_ONLY', error: '仅支持 POST 请求。' });
    return true;
  }
  if (!mut.requireV1Csrf()) return true;
  const runId = safeDecodeRunId(match[1]);
  if (!runId) {
    sendJson(res, 400, { ok: false, code: 'RUN_ID_REQUIRED', error: '缺少合法的 runId。', ...mut.issueNextCsrfFields() });
    return true;
  }
  const queryRepo = url.searchParams.has('repo')
    ? cleanString(url.searchParams.get('repo'), 240)
    : null;
  const bodyRepoId = mut.body && Object.hasOwn(mut.body, 'repoId')
    ? cleanString(mut.body.repoId, 240)
    : null;
  if (queryRepo && bodyRepoId && queryRepo !== bodyRepoId) {
    sendJson(res, 400, {
      ok: false,
      code: 'REPO_SCOPE_CONFLICT',
      error: 'query repo 与 body repoId 同时出现且不一致。',
      ...mut.issueNextCsrfFields(),
    });
    return true;
  }
  const repoRaw = queryRepo || bodyRepoId || '';
  if (!repoRaw) {
    sendJson(res, 400, {
      ok: false,
      code: 'REPO_SCOPE_REQUIRED',
      error: '调用受控取消接口必须显式提供 query repo 或 body repoId 之一。',
      ...mut.issueNextCsrfFields(),
    });
    return true;
  }
  const repoRes = await resolveGuardOrRunRepoRecord(ctx, repoRaw);
  if (!repoRes.ok) {
    sendJson(res, repoRes.statusCode, {
      ok: false,
      code: repoRes.code,
      error: repoRes.error,
      ...mut.issueNextCsrfFields(),
    });
    return true;
  }
  const record = repoRes.record;
  const result = await cancelQueuedRun({
    repoId: record.id,
    repoRealpath: record.realPath,
    homeDir: ctx.effectiveHomeDir,
    runtimeBaseDir: ctx.runtimeBaseDir,
    runId,
  });
  const payload = {
    ...(result.body || {}),
    ...mut.issueNextCsrfFields(),
  };
  if (result.statusCode >= 400) {
    payload.ok = false;
    payload.code = result.code || payload.code || 'RUN_NOT_CANCELABLE';
    payload.error = result.error || '取消请求被拒绝。';
    if (result.status) payload.status = result.status;
  }
  sendJson(res, result.statusCode || 500, payload);
  return true;
}
