// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// v0.18 新增写接口共用的严格 Host 白名单与仓库范围校验辅助。

import { cleanString } from '../review-state.mjs';
import { sendJson } from './http-security.mjs';

export function getExpectedLoopbackPort(ctx) {
  const addrPort = ctx?.server?.address?.()?.port;
  if (Number.isInteger(addrPort) && addrPort > 0) return addrPort;
  if (Number.isInteger(ctx?.port) && ctx.port > 0) return ctx.port;
  return null;
}

export function isStrictWhitelistedHost(hostHeader, expectedPort) {
  if (typeof hostHeader !== 'string') return false;
  const trimmed = hostHeader.trim();
  if (!trimmed || /[/?#@\\\s]/.test(trimmed)) return false;
  let parsed;
  try {
    parsed = new URL(`http://${trimmed}`);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (!(host === '127.0.0.1' || host === 'localhost' || host === '[::1]')) return false;
  if (Number.isInteger(expectedPort) && expectedPort > 0) {
    if (parsed.port) {
      if (Number(parsed.port) !== expectedPort) return false;
    } else if (expectedPort !== 80 && expectedPort !== 443) {
      return false;
    }
  }
  return true;
}

export function requireStrictHost(ctx, req, res) {
  const expectedPort = getExpectedLoopbackPort(ctx);
  if (!isStrictWhitelistedHost(req.headers.host, expectedPort)) {
    sendJson(res, 403, {
      ok: false,
      code: 'INVALID_HOST',
      i18nKey: 'server.error.server_dispatch_1',
      error: '已拒绝缺失、异源或端口不匹配的 Host 请求头（仅允许本地回环主机与当前监听端口）。',
    });
    return false;
  }
  return true;
}

export async function resolveGuardOrRunRepoRecord(ctx, repoId) {
  const id = cleanString(repoId, 240);
  if (!id) {
    return { ok: false, statusCode: 400, code: 'REPO_SCOPE_REQUIRED', error: '必须显式提供仓库范围参数 repo 或 repoId。' };
  }
  const catalog = await ctx.getCatalog(false).catch(() => null);
  const record = catalog?.byId?.get(id) || null;
  if (!record) {
    return { ok: false, statusCode: 404, code: 'REPO_NOT_FOUND', error: `未找到指定仓库：${id}` };
  }
  return { ok: true, record };
}
