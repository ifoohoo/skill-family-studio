// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// 护栏开关、异步 OS 本人验真挑战与实时三项体检 HTTP 路由。

import { cleanString } from '../review-state.mjs';
import {
  assertSafeGuardRepoPath,
  enableGuardForRepo,
  getGuardDisableChallengeStatus,
  startGuardDisableChallenge,
} from '../guard/guard-service.mjs';
import { inspectGuardHealth } from '../guard/guard-health.mjs';
import { OWNER_AUTH_MAX_TIMEOUT_MS } from '../guard/os-owner-auth.mjs';
import { sendJson } from './http-security.mjs';
import { requireStrictHost, resolveGuardOrRunRepoRecord } from './routes-v018-shared.mjs';

function mapGuardError(err) {
  const status = Number.isInteger(err?.statusCode) ? err.statusCode : 400;
  const code = err?.code || 'GUARD_OPERATION_FAILED';
  return { status, code, error: err?.message || '护栏操作失败。' };
}

export async function handleReadGuardRoutes(ctx, req, res, url, pathname, reqMethod) {
  if (pathname === '/api/studio/guard/disable/status') {
    if (!requireStrictHost(ctx, req, res)) return true;
    if (reqMethod !== 'GET') {
      sendJson(res, 405, { ok: false, code: 'METHOD_GET_ONLY', error: '仅支持 GET 请求。' });
      return true;
    }
    const challengeId = cleanString(url.searchParams.get('challengeId') || url.searchParams.get('id') || '', 200);
    const repoParam = cleanString(url.searchParams.get('repo') || url.searchParams.get('repoId') || '', 240);
    if (!challengeId) {
      sendJson(res, 400, { ok: false, code: 'CHALLENGE_ID_REQUIRED', error: '必须提供 challengeId。' });
      return true;
    }
    let repoId = null;
    if (repoParam) {
      const repoRes = await resolveGuardOrRunRepoRecord(ctx, repoParam);
      if (!repoRes.ok) {
        sendJson(res, repoRes.statusCode, { ok: false, code: repoRes.code, error: repoRes.error });
        return true;
      }
      repoId = repoRes.record.id;
    }
    const result = await getGuardDisableChallengeStatus({
      challengeId,
      repoId,
      challenges: ctx.guardChallenges,
    });
    if (result.statusCode !== 200) {
      sendJson(res, result.statusCode || 404, {
        ok: false,
        code: result.code || 'CHALLENGE_NOT_FOUND',
        error: result.error || '未找到关闭验真挑战。',
      });
      return true;
    }
    const { statusCode: _statusCode, ...body } = result;
    sendJson(res, 200, body);
    return true;
  }

  if (pathname === '/api/studio/guard/status' || pathname === '/api/studio/guard/health') {
    if (!requireStrictHost(ctx, req, res)) return true;
    if (reqMethod !== 'GET') {
      sendJson(res, 405, { ok: false, code: 'METHOD_GET_ONLY', error: '仅支持 GET 请求。' });
      return true;
    }
    const repoParam = cleanString(
      url.searchParams.get('repo') || url.searchParams.get('repoId') || '',
      240,
    );
    let record = null;
    if (repoParam) {
      const repoRes = await resolveGuardOrRunRepoRecord(ctx, repoParam);
      if (!repoRes.ok) {
        sendJson(res, repoRes.statusCode, { ok: false, code: repoRes.code, error: repoRes.error });
        return true;
      }
      record = repoRes.record;
    } else {
      const catalog = await ctx.getCatalog(false).catch(() => null);
      const primaryId = catalog?.primaryRepoId || null;
      record = primaryId ? catalog.byId.get(primaryId) || null : null;
      if (!record) {
        sendJson(res, 404, { ok: false, code: 'REPO_NOT_FOUND', error: '未找到可体检的仓库。' });
        return true;
      }
    }
    const health = await inspectGuardHealth({
      rootReal: record.realPath,
      repoId: record.id,
      homeDir: ctx.effectiveHomeDir,
      runtimeBaseDir: ctx.runtimeBaseDir,
      env: ctx.env,
    });
    sendJson(res, 200, health);
    return true;
  }

  return false;
}

export async function handlePostGuardRoutes(ctx, mut, req, res, url, pathname, reqMethod) {
  if (pathname !== '/api/studio/guard/enable' && pathname !== '/api/studio/guard/disable') {
    return false;
  }
  if (!requireStrictHost(ctx, req, res)) return true;
  if (reqMethod !== 'POST') {
    sendJson(res, 405, { ok: false, code: 'METHOD_POST_ONLY', error: '仅支持 POST 请求。' });
    return true;
  }
  if (!mut.requireV1Csrf()) return true;
  const rawRepo = mut.body?.repoId ?? mut.body?.repo ?? '';
  const repoRaw = cleanString(rawRepo, 240);
  if (!repoRaw) {
    sendJson(res, 400, {
      ok: false,
      code: 'REPO_SCOPE_REQUIRED',
      error: '必须显式提供 repoId。',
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

  if (pathname === '/api/studio/guard/enable') {
    try {
      const safe = await assertSafeGuardRepoPath({
        path: record.realPath,
        homeDir: ctx.effectiveHomeDir,
      });
      const requestedMode = typeof mut.body.mode === 'string' ? mut.body.mode.trim().toLowerCase() : null;
      const result = await enableGuardForRepo({
        rootReal: safe.rootReal,
        rawRepoPath: safe.inputResolved,
        repoId: record.id,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        mode: requestedMode === 'enforce' || requestedMode === 'observe' ? requestedMode : null,
      });
      const health = await inspectGuardHealth({
        rootReal: safe.rootReal,
        repoId: record.id,
        homeDir: ctx.effectiveHomeDir,
        runtimeBaseDir: ctx.runtimeBaseDir,
        env: ctx.env,
      });
      sendJson(res, 200, {
        ok: true,
        ...result,
        health,
        ...mut.issueNextCsrfFields(),
      });
    } catch (err) {
      const mapped = mapGuardError(err);
      sendJson(res, mapped.status, {
        ok: false,
        code: mapped.code,
        error: mapped.error,
        ...mut.issueNextCsrfFields(),
      });
    }
    return true;
  }

  // POST /api/studio/guard/disable
  try {
    const safe = await assertSafeGuardRepoPath({
      path: record.realPath,
      homeDir: ctx.effectiveHomeDir,
    });
    const requestedTimeout = Number(mut.body.timeoutMs);
    const timeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0
      ? Math.min(OWNER_AUTH_MAX_TIMEOUT_MS, Math.max(50, Math.round(requestedTimeout)))
      : OWNER_AUTH_MAX_TIMEOUT_MS;
    const verifier = typeof ctx.ownerAuthVerifier === 'function'
      ? ctx.ownerAuthVerifier
      : (typeof ctx.pipelineOverrides?.ownerAuthVerifier === 'function' ? ctx.pipelineOverrides.ownerAuthVerifier : null);
    const challenge = await startGuardDisableChallenge({
      rootReal: safe.rootReal,
      repoId: record.id,
      homeDir: ctx.effectiveHomeDir,
      runtimeBaseDir: ctx.runtimeBaseDir,
      reason: typeof mut.body.reason === 'string' ? mut.body.reason : null,
      timeoutMs,
      verifier,
      challenges: ctx.guardChallenges,
    });
    sendJson(res, 200, {
      ...challenge,
      ...mut.issueNextCsrfFields(),
    });
  } catch (err) {
    const mapped = mapGuardError(err);
    sendJson(res, mapped.status, {
      ok: false,
      code: mapped.code,
      error: mapped.error,
      ...mut.issueNextCsrfFields(),
    });
  }
  return true;
}

export async function resolveGuardHealthForRequest(ctx, url) {
  try {
    const repoParam = cleanString(
      url.searchParams.get('repo') || url.searchParams.get('repoId') || '',
      240,
    );
    let targetRecord = null;
    if (typeof ctx.getCatalog === 'function') {
      const catalog = await ctx.getCatalog(false).catch(() => null);
      if (repoParam) {
        targetRecord = catalog?.byId?.get(repoParam) || null;
      } else {
        const primaryId = catalog?.primaryRepoId || null;
        targetRecord = primaryId ? catalog.byId.get(primaryId) || null : null;
      }
    }
    if (!targetRecord?.realPath) return null;
    return await inspectGuardHealth({
      rootReal: targetRecord.realPath,
      repoId: targetRecord.id,
      homeDir: ctx.effectiveHomeDir,
      runtimeBaseDir: ctx.runtimeBaseDir,
      env: ctx.env,
    });
  } catch {
    return null;
  }
}
