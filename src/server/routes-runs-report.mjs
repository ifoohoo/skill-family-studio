// @requirement REQ-STUDIO-040
// @spec SPEC-STUDIO-20261225
// CHG-V019-01：阶段④安全 Markdown 报告只读端点与受控流式位图端点。

import { realpath } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import {
  normalizeRunsRelativePath,
  openValidatedRunsReportAsset,
  readSafeRunsReport,
} from '../runs-report-security.mjs';
import { sendJson } from './http-security.mjs';
import { requireStrictHost } from './routes-v018-shared.mjs';

export const ASSET_SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  "Content-Security-Policy": "default-src 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-store',
});

export function applyAssetSecurityHeaders(res) {
  for (const [name, value] of Object.entries(ASSET_SECURITY_HEADERS)) {
    res.setHeader(name, value);
  }
}

function sendAssetJson(res, statusCode, body, extraHeaders = {}) {
  applyAssetSecurityHeaders(res);
  for (const [name, value] of Object.entries(extraHeaders)) res.setHeader(name, value);
  sendJson(res, statusCode, body);
}

function hasUnsafeQueryParam(raw) {
  if (typeof raw !== 'string') return true;
  if (raw.includes('\0') || raw.includes('\\')) return true;
  if (/%[0-9a-fA-F]{2}/.test(raw)) return true;
  return false;
}

function readRepoParam(url) {
  const raw = url.searchParams.get('repo');
  if (raw !== null) return raw;
  return url.searchParams.get('repoId');
}

async function resolveRegisteredRepoReal(ctx, rawRepo) {
  const repoId = String(rawRepo ?? '').trim();
  if (!repoId) return { ok: false, statusCode: 400, code: 'REPO_AND_PATH_REQUIRED' };
  if (hasUnsafeQueryParam(repoId)) return { ok: false, statusCode: 403, code: 'INVALID_REPO' };
  if (repoId.startsWith('/') || /^[A-Za-z]:/.test(repoId) || repoId.split('/').includes('..')) {
    return { ok: false, statusCode: 403, code: 'INVALID_REPO' };
  }
  const catalog = await ctx.getCatalog(false).catch(() => null);
  const record = catalog?.byId?.get(repoId) || null;
  if (!record || typeof record.realPath !== 'string' || !record.realPath.trim()) {
    return { ok: false, statusCode: 403, code: 'REPO_NOT_REGISTERED' };
  }
  let repoReal;
  try {
    repoReal = await realpath(record.realPath);
  } catch {
    return { ok: false, statusCode: 403, code: 'REPO_UNRESOLVABLE' };
  }
  return { ok: true, repoId: record.id || repoId, repoReal };
}

function genericError(statusCode, code, message) {
  if (statusCode === 400) return { ok: false, code, error: message || '必须提供 repo 与 path 参数。' };
  if (statusCode === 403) return { ok: false, code, error: '请求目标越界或未登记，已拒绝访问。' };
  if (statusCode === 404) return { ok: false, code, error: '未找到目标报告或资源。' };
  if (statusCode === 413) return { ok: false, code, error: '目标文件超过允许大小上限。' };
  if (statusCode === 415) return { ok: false, code, error: '目标资源类型不受支持或内容校验失败。' };
  return { ok: false, code, error: '请求失败。' };
}

async function handleRunsReport(ctx, req, res, url, pathname, reqMethod) {
  if (!requireStrictHost(ctx, req, res)) return true;
  if (reqMethod !== 'GET') {
    res.setHeader('Allow', 'GET');
    sendJson(res, 405, { ok: false, code: 'METHOD_GET_ONLY', error: '仅支持 GET 请求。' });
    return true;
  }
  const rawRepo = readRepoParam(url);
  const rawPath = url.searchParams.get('path');
  if (rawRepo === null || !String(rawRepo).trim() || rawPath === null || !String(rawPath).trim()) {
    sendJson(res, 400, genericError(400, 'REPO_AND_PATH_REQUIRED'));
    return true;
  }
  if (hasUnsafeQueryParam(rawRepo) || hasUnsafeQueryParam(rawPath)) {
    sendJson(res, 403, genericError(403, 'INVALID_QUERY_PARAM'));
    return true;
  }
  const normalized = normalizeRunsRelativePath(rawPath);
  if (!normalized.ok) {
    sendJson(res, 403, genericError(403, normalized.code));
    return true;
  }
  const repoRes = await resolveRegisteredRepoReal(ctx, rawRepo);
  if (!repoRes.ok) {
    sendJson(res, repoRes.statusCode, genericError(repoRes.statusCode, repoRes.code));
    return true;
  }
  const result = await readSafeRunsReport({
    repoReal: repoRes.repoReal,
    relPath: normalized.path,
    repoId: repoRes.repoId,
  });
  if (!result.ok) {
    sendJson(res, result.statusCode, genericError(result.statusCode, result.code));
    return true;
  }
  sendJson(res, 200, result.body);
  return true;
}

async function handleRunsReportAsset(ctx, req, res, url, pathname, reqMethod) {
  applyAssetSecurityHeaders(res);
  if (!requireStrictHost(ctx, req, res)) return true;
  if (reqMethod !== 'GET') {
    sendAssetJson(res, 405, { ok: false, code: 'METHOD_GET_ONLY', error: '仅支持 GET 请求。' }, { Allow: 'GET' });
    return true;
  }
  const rawRepo = readRepoParam(url);
  const rawPath = url.searchParams.get('path');
  if (rawRepo === null || !String(rawRepo).trim() || rawPath === null || !String(rawPath).trim()) {
    sendAssetJson(res, 400, genericError(400, 'REPO_AND_PATH_REQUIRED'));
    return true;
  }
  if (hasUnsafeQueryParam(rawRepo) || hasUnsafeQueryParam(rawPath)) {
    sendAssetJson(res, 403, genericError(403, 'INVALID_QUERY_PARAM'));
    return true;
  }
  const normalized = normalizeRunsRelativePath(rawPath);
  if (!normalized.ok) {
    sendAssetJson(res, 403, genericError(403, normalized.code));
    return true;
  }
  const repoRes = await resolveRegisteredRepoReal(ctx, rawRepo);
  if (!repoRes.ok) {
    sendAssetJson(res, repoRes.statusCode, genericError(repoRes.statusCode, repoRes.code));
    return true;
  }
  const opened = await openValidatedRunsReportAsset({
    repoReal: repoRes.repoReal,
    relPath: normalized.path,
  });
  if (!opened.ok) {
    sendAssetJson(res, opened.statusCode, genericError(opened.statusCode, opened.code));
    return true;
  }
  try {
    res.writeHead(200, {
      'Content-Type': opened.contentType,
      'Content-Length': String(opened.size),
      ...ASSET_SECURITY_HEADERS,
    });
    await pipeline(opened.stream, res);
  } catch {
    opened.stream.destroy?.();
    if (!res.destroyed) res.destroy();
  } finally {
    await opened.fh.close().catch(() => {});
  }
  return true;
}

export async function handleReadRunsReportRoutes(ctx, req, res, url, pathname, reqMethod) {
  if (pathname === '/api/runs-report') {
    return handleRunsReport(ctx, req, res, url, pathname, reqMethod);
  }
  if (pathname === '/api/runs-report-asset') {
    return handleRunsReportAsset(ctx, req, res, url, pathname, reqMethod);
  }
  return false;
}
