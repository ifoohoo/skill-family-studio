// @requirement REQ-STUDIO-013
// @feature STU016
// @scenario S-021

// 子网页守护进程协议常量、口令校验、请求解析、Origin/CORS 校验与数据投影。

import { createHash, timingSafeEqual } from 'node:crypto';

export const WEBAPP_ERROR_CODES = Object.freeze({
  ORIGIN_NOT_ALLOWED: 'ORIGIN_NOT_ALLOWED',
  APP_UNAUTHORIZED: 'APP_UNAUTHORIZED',
  SUBAPP_TOKEN_FORBIDDEN: 'SUBAPP_TOKEN_FORBIDDEN',
  ROLLBACK_DOWNSTREAM_INCOMPATIBLE: 'ROLLBACK_DOWNSTREAM_INCOMPATIBLE',
  ROLLBACK_DELTA_EXPORT_REQUIRED: 'ROLLBACK_DELTA_EXPORT_REQUIRED',
  METHOD_NOT_ALLOWED: 'METHOD_NOT_ALLOWED',
  NOT_FOUND: 'NOT_FOUND',
  INVALID_REQUEST: 'INVALID_REQUEST',
});

export const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
export const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
export const SUBMITTER_RESTRICTED_FIELDS = new Set([
  'id',
  'submitterHash',
  'receiptCode',
  'archived',
  'releaseId',
  'createdAt',
]);

export function makeAppError(code, message, statusCode = 400, extra = {}) {
  return Object.assign(new Error(message), { code, statusCode, ...extra });
}

export function hashTokenWithSalt(token, salt) {
  return createHash('sha256').update(`${salt}:${token}`, 'utf8').digest('hex');
}

export function constantTimeHexEqual(hexA, hexB) {
  if (typeof hexA !== 'string' || typeof hexB !== 'string' || hexA.length !== hexB.length || hexA.length === 0) {
    return false;
  }
  const bufA = Buffer.from(hexA, 'utf8');
  const bufB = Buffer.from(hexB, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

export function assertSafeKeys(obj) {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    for (const item of obj) assertSafeKeys(item);
    return;
  }
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw makeAppError(
        WEBAPP_ERROR_CODES.INVALID_REQUEST,
        `请求包含受保护的原型属性名 "${key}"。`,
        400,
      );
    }
    assertSafeKeys(obj[key]);
  }
}

export async function readJsonBody(req, maxBytes = 262144) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw makeAppError(WEBAPP_ERROR_CODES.INVALID_REQUEST, '请求体超过 256KB 上限。', 413);
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  if (/"__proto__"\s*:|"constructor"\s*:|"prototype"\s*:/.test(raw)) {
    throw makeAppError(WEBAPP_ERROR_CODES.INVALID_REQUEST, '请求包含受保护的原型属性名。', 400);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw makeAppError(WEBAPP_ERROR_CODES.INVALID_REQUEST, `无效的 JSON 请求体：${err.message}`, 400);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw makeAppError(WEBAPP_ERROR_CODES.INVALID_REQUEST, '请求体顶层须为 JSON 对象。', 400);
  }
  assertSafeKeys(parsed);
  return parsed;
}

export function sendJson(res, statusCode, body, extraHeaders = {}) {
  const bytes = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(bytes);
}

export function extractRequestToken(req) {
  const headerToken = req.headers['x-app-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookieHeader = req.headers.cookie;
  if (typeof cookieHeader === 'string') {
    for (const part of cookieHeader.split(';')) {
      const [k, ...rest] = part.trim().split('=');
      if (k === 'studio_app_token') {
        return decodeURIComponent(rest.join('='));
      }
    }
  }
  return '';
}

export function buildRecordProjection(record, schemaFields = []) {
  const rawData = record?.data && typeof record.data === 'object' ? record.data : {};
  const projectedData = { ...rawData };
  let migrated = false;
  for (const field of schemaFields || []) {
    if (!Object.hasOwn(projectedData, field) || projectedData[field] === undefined) {
      projectedData[field] = '';
      migrated = true;
    }
  }
  return {
    ...record,
    data: projectedData,
    schemaMigratedOnRead: migrated || Boolean(record.schemaMigratedOnRead),
  };
}

export function authenticateRequest(req, authRecord) {
  const token = extractRequestToken(req);
  if (!token || !authRecord) return null;

  const admCandidate = hashTokenWithSalt(token, authRecord.adminSalt);
  if (constantTimeHexEqual(admCandidate, authRecord.adminTokenHash)) {
    return {
      role: 'admin',
      submitterHash: 'admin',
    };
  }

  const subCandidate = hashTokenWithSalt(token, authRecord.submitterSalt);
  if (constantTimeHexEqual(subCandidate, authRecord.submitterTokenHash)) {
    const subKey = typeof req.headers['x-submitter-key'] === 'string' && req.headers['x-submitter-key'].trim()
      ? req.headers['x-submitter-key'].trim()
      : 'default';
    return {
      role: 'submitter',
      submitterHash: createHash('sha256')
        .update(`${authRecord.submitterTokenHash}:${subKey}`, 'utf8')
        .digest('hex')
        .slice(0, 24),
    };
  }

  return null;
}

export function validateOriginAndCors(req, allowedOrigins) {
  const rawOrigin = req.headers.origin;
  const isWrite = WRITE_METHODS.has(req.method || 'GET');
  const secFetchSite = typeof req.headers['sec-fetch-site'] === 'string'
    ? req.headers['sec-fetch-site'].toLowerCase()
    : null;

  if (rawOrigin !== undefined) {
    const cleanOrigin = String(rawOrigin).trim();
    if (!cleanOrigin || cleanOrigin.toLowerCase() === 'null' || cleanOrigin === '*' || !allowedOrigins.has(cleanOrigin)) {
      return {
        ok: false,
        code: WEBAPP_ERROR_CODES.ORIGIN_NOT_ALLOWED,
        corsHeaders: {},
      };
    }
    return {
      ok: true,
      corsHeaders: {
        'Access-Control-Allow-Origin': cleanOrigin,
        'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-App-Token, Authorization, X-Submitter-Key',
        Vary: 'Origin',
      },
    };
  }

  // 写请求缺失 Origin 严厉拒绝
  if (isWrite) {
    return {
      ok: false,
      code: WEBAPP_ERROR_CODES.ORIGIN_NOT_ALLOWED,
      corsHeaders: {},
    };
  }

  // 浏览器上下文非 same-origin 且无合法 Origin 时拦截
  if (secFetchSite && secFetchSite !== 'same-origin') {
    return {
      ok: false,
      code: WEBAPP_ERROR_CODES.ORIGIN_NOT_ALLOWED,
      corsHeaders: {},
    };
  }

  return { ok: true, corsHeaders: { Vary: 'Origin' } };
}
