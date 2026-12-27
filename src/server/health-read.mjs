// @requirement REQ-STUDIO-046
// @spec SPEC-STUDIO-20261227-3
// 健康检查只读路由：/api/health 与 /api/studio/health 共用只读新鲜度逻辑，别名零路径泄漏且零写副作用。
import { FOUNDATION_PACKAGE_VERSION } from 'skill-family-harness-node';
import { getStudioNowIso } from '../runtime-store.mjs';
import { STUDIO_PACKAGE_VERSION, sendJson } from './http-security.mjs';
import { resolveGuardHealthForRequest } from './routes-guard.mjs';

function extractFreshnessFields(runtimeFreshness) {
  return {
    runtimeStale: Boolean(runtimeFreshness?.stale),
    bootVersion: typeof runtimeFreshness?.bootVersion === 'string' ? runtimeFreshness.bootVersion : null,
    diskVersion: typeof runtimeFreshness?.diskVersion === 'string' ? runtimeFreshness.diskVersion : null,
  };
}

export async function buildSafeStudioHealthPayload(ctx) {
  const runtimeFreshness = ctx.runtimeFreshness
    ? await ctx.runtimeFreshness.inspectFreshness().catch(() => null)
    : null;
  const fields = extractFreshnessFields(runtimeFreshness);
  return {
    ok: true,
    service: 'skill-family-studio',
    studioVersion: STUDIO_PACKAGE_VERSION,
    runtimeStale: fields.runtimeStale,
    bootVersion: fields.bootVersion,
    diskVersion: fields.diskVersion,
    at: getStudioNowIso(),
  };
}

export async function handleHealthRoutes(ctx, req, res, url, pathname, reqMethod) {
  if (pathname === '/api/health') {
    if (reqMethod !== 'GET') {
      sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {}, error: '仅支持 GET 请求。' });
      return true;
    }
    const runtimeFreshness = ctx.runtimeFreshness
      ? await ctx.runtimeFreshness.inspectFreshness().catch(() => null)
      : null;
    const fields = extractFreshnessFields(runtimeFreshness);
    const guardHealth = await resolveGuardHealthForRequest(ctx, url);
    sendJson(res, 200, {
      ok: true,
      service: 'skill-family-studio',
      studioVersion: STUDIO_PACKAGE_VERSION,
      code: ctx.zombieLockRecovered ? 'ZOMBIE_LOCK_RECOVERED' : 'DAEMON_OK',
      pid: process.pid,
      rootDigest: ctx.activeRootDigest,
      foundationVersion: FOUNDATION_PACKAGE_VERSION,
      writable: ctx.activeWritable,
      zombieLockRecovered: ctx.zombieLockRecovered,
      recoveredJobsCount: ctx.startupRecoveredJobs.recoveredCount,
      runtimeStale: fields.runtimeStale,
      bootVersion: fields.bootVersion,
      diskVersion: fields.diskVersion,
      ...(runtimeFreshness ? { runtimeFreshness } : {}),
      ...(guardHealth ? { guardHealth } : {}),
      at: getStudioNowIso(),
    });
    return true;
  }
  if (pathname === '/api/studio/health') {
    if (reqMethod !== 'GET') {
      sendJson(res, 405, { ok: false, code: 'METHOD_GET_ONLY', error: '仅支持 GET 请求。' });
      return true;
    }
    try {
      const payload = await buildSafeStudioHealthPayload(ctx);
      sendJson(res, 200, payload);
    } catch {
      sendJson(res, 500, {
        ok: false,
        code: 'HEALTH_READ_FAILED',
        runtimeStale: false,
        bootVersion: null,
        diskVersion: null,
      });
    }
    return true;
  }
  return false;
}
