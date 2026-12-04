// @requirement REQ-STUDIO-013
// @feature STU016
// @scenario S-021

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  assertSafePathWithinBase,
  ensureStudioRuntimeDirs,
  evaluateRollbackSafety,
  normalizeSliceId,
  publishReleaseSnapshot,
  readCurrentReleasePointer,
  readReleaseManifest,
  resolveStudioRuntimeLayout,
  switchCurrentReleasePointer,
  writeAtomicWithFsync,
} from './runtime-store.mjs';
import { buildSimpleXlsxBuffer } from './sheet-guard.mjs';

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

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const SUBMITTER_RESTRICTED_FIELDS = new Set([
  'id',
  'submitterHash',
  'receiptCode',
  'archived',
  'releaseId',
  'createdAt',
]);

function makeAppError(code, message, statusCode = 400, extra = {}) {
  return Object.assign(new Error(message), { code, statusCode, ...extra });
}

function hashTokenWithSalt(token, salt) {
  return createHash('sha256').update(`${salt}:${token}`, 'utf8').digest('hex');
}

function constantTimeHexEqual(hexA, hexB) {
  if (typeof hexA !== 'string' || typeof hexB !== 'string' || hexA.length !== hexB.length || hexA.length === 0) {
    return false;
  }
  const bufA = Buffer.from(hexA, 'utf8');
  const bufB = Buffer.from(hexB, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

function assertSafeKeys(obj) {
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

async function readJsonBody(req, maxBytes = 262144) {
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

function sendJson(res, statusCode, body, extraHeaders = {}) {
  const bytes = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(bytes);
}

function extractRequestToken(req) {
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

function buildRecordProjection(record, schemaFields = []) {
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

/**
 * 独立端口双口令持久小网页守护进程（Sub-Webapp Supervisor）。
 */
export class AppDaemonSupervisor {
  #server = null;
  #inFlightRequests = new Set();
  #drainWaiters = [];
  #writeQueue = Promise.resolve();
  #issuedDeltaReceipts = new Map();
  #authRecord = null;
  #rawSubmitterToken = null;
  #rawAdminToken = null;

  constructor({
    workspaceRoot = '.',
    homeDir = null,
    runtimeBaseDir = null,
    sliceId = 'internal-webapp',
    appPort = 0,
    host = '127.0.0.1',
    lanShareEnabled = false,
    lanIp = null,
    schemaFields = ['title', 'applicant'],
    appSchemaVersion = 1,
    submitterToken = null,
    adminToken = null,
    activeReleaseId = 'rel-v1.0',
    activatedAt = null,
    newFieldsOnlyInActiveRelease = [],
  } = {}) {
    this.workspaceRoot = workspaceRoot;
    this.homeDir = homeDir;
    this.runtimeBaseDir = runtimeBaseDir;
    this.sliceId = normalizeSliceId(sliceId);
    this.requestedPort = Number(appPort) || 0;
    this.host = lanShareEnabled ? '0.0.0.0' : (host || '127.0.0.1');
    this.lanShareEnabled = Boolean(lanShareEnabled);
    this.lanIp = lanIp ? String(lanIp).trim() : null;
    this.schemaFields = Array.isArray(schemaFields) ? [...schemaFields] : ['title', 'applicant'];
    this.appSchemaVersion = Number(appSchemaVersion) || 1;
    this.activeReleaseId = activeReleaseId || 'rel-v1.0';
    this.activatedAt = activatedAt || new Date().toISOString();
    this.newFieldsOnlyInActiveRelease = Array.isArray(newFieldsOnlyInActiveRelease)
      ? [...newFieldsOnlyInActiveRelease]
      : [];
    this.#rawSubmitterToken = submitterToken ? String(submitterToken) : null;
    this.#rawAdminToken = adminToken ? String(adminToken) : null;
    this.port = 0;
    this.url = null;
    this.layout = null;
  }

  async #ensureLayout() {
    if (!this.layout) {
      this.layout = await resolveStudioRuntimeLayout({
        workspaceRoot: this.workspaceRoot,
        homeDir: this.homeDir,
        runtimeBaseDir: this.runtimeBaseDir,
      });
    }
    await ensureStudioRuntimeDirs(this.layout);
    return this.layout;
  }

  #enqueueWrite(fn) {
    const next = this.#writeQueue.then(fn, fn);
    this.#writeQueue = next.catch(() => {});
    return next;
  }

  getAuthFilePath() {
    return join(this.layout.appdataDir, 'auth.json');
  }

  getStoreFilePath() {
    return join(this.layout.appdataDir, 'store.json');
  }

  getAllowedOrigins() {
    const origins = new Set([
      `http://127.0.0.1:${this.port}`,
      `http://localhost:${this.port}`,
    ]);
    if (this.lanShareEnabled && this.lanIp) {
      origins.add(`http://${this.lanIp}:${this.port}`);
    }
    return origins;
  }

  async #initAuth() {
    const layout = await this.#ensureLayout();
    const authPath = this.getAuthFilePath();
    await assertSafePathWithinBase(layout.safeBaseBoundary, authPath);

    if (!this.#rawSubmitterToken || !this.#rawAdminToken) {
      const existingSt = await lstat(authPath).catch(() => null);
      if (existingSt && existingSt.isFile() && !existingSt.isSymbolicLink() && !this.#rawSubmitterToken && !this.#rawAdminToken) {
        try {
          const parsed = JSON.parse(await readFile(authPath, 'utf8'));
          if (parsed?.submitterTokenHash && parsed?.adminTokenHash) {
            this.#authRecord = parsed;
            return;
          }
        } catch {}
      }
    }

    this.#rawSubmitterToken = this.#rawSubmitterToken || `sub-${randomBytes(16).toString('hex')}`;
    this.#rawAdminToken = this.#rawAdminToken || `adm-${randomBytes(16).toString('hex')}`;
    const submitterSalt = randomBytes(16).toString('hex');
    const adminSalt = randomBytes(16).toString('hex');

    this.#authRecord = {
      schemaVersion: 1,
      submitterSalt,
      submitterTokenHash: hashTokenWithSalt(this.#rawSubmitterToken, submitterSalt),
      adminSalt,
      adminTokenHash: hashTokenWithSalt(this.#rawAdminToken, adminSalt),
      updatedAt: new Date().toISOString(),
    };

    await writeAtomicWithFsync(authPath, `${JSON.stringify(this.#authRecord, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
      mode: 0o600,
    });
  }

  async #readStoreRaw() {
    const layout = await this.#ensureLayout();
    const storePath = this.getStoreFilePath();
    await assertSafePathWithinBase(layout.safeBaseBoundary, storePath);
    try {
      const st = await lstat(storePath);
      if (st.isSymbolicLink()) {
        throw makeAppError(WEBAPP_ERROR_CODES.INVALID_REQUEST, 'store.json 禁止为符号链接。', 400);
      }
      const parsed = JSON.parse(await readFile(storePath, 'utf8'));
      return {
        schemaVersion: Number(parsed?.schemaVersion) || this.appSchemaVersion,
        records: Array.isArray(parsed?.records) ? parsed.records : [],
        updatedAt: parsed?.updatedAt || null,
      };
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return {
          schemaVersion: this.appSchemaVersion,
          records: [],
          updatedAt: null,
        };
      }
      throw err;
    }
  }

  async #writeStoreRaw(store) {
    const layout = await this.#ensureLayout();
    const storePath = this.getStoreFilePath();
    const next = {
      schemaVersion: this.appSchemaVersion,
      records: Array.isArray(store.records) ? store.records : [],
      updatedAt: new Date().toISOString(),
    };
    await writeAtomicWithFsync(storePath, `${JSON.stringify(next, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });
    return next;
  }

  async seedRecords(records = []) {
    return this.#enqueueWrite(async () => {
      const store = await this.#readStoreRaw();
      store.records.push(...records.map(r => ({
        id: r.id || `rec-${randomUUID().slice(0, 8)}`,
        receiptCode: r.receiptCode || `RCP-${randomUUID().slice(0, 6).toUpperCase()}`,
        submitterHash: r.submitterHash || 'seed',
        archived: Boolean(r.archived),
        releaseId: r.releaseId || this.activeReleaseId,
        createdAt: r.createdAt || new Date().toISOString(),
        updatedAt: r.updatedAt || new Date().toISOString(),
        data: r.data && typeof r.data === 'object' ? { ...r.data } : {},
      })));
      await this.#writeStoreRaw(store);
      return store.records.length;
    });
  }

  async readAllRecords() {
    const store = await this.#readStoreRaw();
    return store.records.map(r => buildRecordProjection(r, this.schemaFields));
  }

  #authenticateRequest(req) {
    const token = extractRequestToken(req);
    if (!token || !this.#authRecord) return null;

    const admCandidate = hashTokenWithSalt(token, this.#authRecord.adminSalt);
    if (constantTimeHexEqual(admCandidate, this.#authRecord.adminTokenHash)) {
      return {
        role: 'admin',
        submitterHash: 'admin',
      };
    }

    const subCandidate = hashTokenWithSalt(token, this.#authRecord.submitterSalt);
    if (constantTimeHexEqual(subCandidate, this.#authRecord.submitterTokenHash)) {
      const subKey = typeof req.headers['x-submitter-key'] === 'string' && req.headers['x-submitter-key'].trim()
        ? req.headers['x-submitter-key'].trim()
        : 'default';
      return {
        role: 'submitter',
        submitterHash: createHash('sha256')
          .update(`${this.#authRecord.submitterTokenHash}:${subKey}`, 'utf8')
          .digest('hex')
          .slice(0, 24),
      };
    }

    return null;
  }

  #validateOriginAndCors(req) {
    const rawOrigin = req.headers.origin;
    const isWrite = WRITE_METHODS.has(req.method || 'GET');
    const secFetchSite = typeof req.headers['sec-fetch-site'] === 'string'
      ? req.headers['sec-fetch-site'].toLowerCase()
      : null;
    const allowedOrigins = this.getAllowedOrigins();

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

  async #handleHttpRequest(req, res) {
    this.#inFlightRequests.add(req);
    try {
      const originCheck = this.#validateOriginAndCors(req);
      if (!originCheck.ok) {
        sendJson(res, 403, {
          ok: false,
          code: WEBAPP_ERROR_CODES.ORIGIN_NOT_ALLOWED,
          error: '已拒绝缺省、null、通配 * 或非白名单 Origin 的请求。',
        });
        return;
      }

      if (req.method === 'OPTIONS') {
        res.writeHead(204, originCheck.corsHeaders);
        res.end();
        return;
      }

      const url = new URL(req.url ?? '/', `http://127.0.0.1:${this.port || 80}`);
      const pathname = url.pathname;

      if (req.method === 'GET' && (pathname === '/health' || pathname === '/api/health')) {
        sendJson(res, 200, {
          ok: true,
          service: 'skill-family-studio-subapp',
          sliceId: this.sliceId,
          releaseId: this.activeReleaseId,
          port: this.port,
        }, originCheck.corsHeaders);
        return;
      }

      if (req.method === 'GET' && pathname === '/') {
        const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>内部登记小网页</title></head><body><main data-release-id="${this.activeReleaseId}"><h1>内部登记小网页 (${this.activeReleaseId})</h1></main></body></html>`;
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          ...originCheck.corsHeaders,
        });
        res.end(html);
        return;
      }

      const auth = this.#authenticateRequest(req);
      if (!auth) {
        sendJson(res, 401, {
          ok: false,
          code: WEBAPP_ERROR_CODES.APP_UNAUTHORIZED,
          error: '缺少或无效的填表/管理员访问口令。',
        }, originCheck.corsHeaders);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/records') {
        const body = await readJsonBody(req);
        const payloadData = body.data && typeof body.data === 'object' && !Array.isArray(body.data)
          ? body.data
          : Object.fromEntries(Object.entries(body).filter(([k]) => !SUBMITTER_RESTRICTED_FIELDS.has(k)));
        const nowIso = new Date().toISOString();
        const created = await this.#enqueueWrite(async () => {
          const store = await this.#readStoreRaw();
          const newRec = {
            id: `rec-${randomUUID().slice(0, 8)}`,
            receiptCode: `RCP-${randomBytes(3).toString('hex').toUpperCase()}`,
            submitterHash: auth.submitterHash,
            archived: false,
            releaseId: this.activeReleaseId,
            createdAt: nowIso,
            updatedAt: nowIso,
            data: payloadData,
          };
          store.records.push(newRec);
          await this.#writeStoreRaw(store);
          return newRec;
        });
        sendJson(res, 201, {
          ok: true,
          record: buildRecordProjection(created, this.schemaFields),
        }, originCheck.corsHeaders);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/records/mine') {
        const receiptFilter = url.searchParams.get('receiptCode');
        const store = await this.#readStoreRaw();
        const mine = store.records
          .filter(r => r.submitterHash === auth.submitterHash)
          .filter(r => !receiptFilter || r.receiptCode === receiptFilter)
          .map(r => buildRecordProjection(r, this.schemaFields));
        sendJson(res, 200, {
          ok: true,
          records: mine,
          total: mine.length,
        }, originCheck.corsHeaders);
        return;
      }

      const recordMatch = /^\/api\/records\/([A-Za-z0-9_-]+)$/.exec(pathname);
      if (recordMatch && req.method === 'PATCH') {
        const targetId = recordMatch[1];
        const body = await readJsonBody(req);
        const updated = await this.#enqueueWrite(async () => {
          const store = await this.#readStoreRaw();
          const idx = store.records.findIndex(r => r.id === targetId);
          if (idx === -1) {
            throw makeAppError(WEBAPP_ERROR_CODES.NOT_FOUND, `未找到登记记录：${targetId}`, 404);
          }
          const rec = store.records[idx];
          if (auth.role === 'submitter') {
            if (rec.submitterHash !== auth.submitterHash || rec.archived) {
              throw makeAppError(
                WEBAPP_ERROR_CODES.SUBAPP_TOKEN_FORBIDDEN,
                '填表口令仅允许修改本人且尚未归档的登记记录。',
                403,
              );
            }
            for (const restricted of SUBMITTER_RESTRICTED_FIELDS) {
              if (Object.hasOwn(body, restricted)) {
                throw makeAppError(
                  WEBAPP_ERROR_CODES.SUBAPP_TOKEN_FORBIDDEN,
                  `填表口令禁止修改系统受保护字段：${restricted}`,
                  403,
                );
              }
            }
          }

          const patchData = body.data && typeof body.data === 'object' && !Array.isArray(body.data)
            ? body.data
            : Object.fromEntries(Object.entries(body).filter(([k]) => !SUBMITTER_RESTRICTED_FIELDS.has(k)));
          const nextRec = {
            ...rec,
            ...(auth.role === 'admin' && typeof body.archived === 'boolean' ? { archived: body.archived } : {}),
            updatedAt: new Date().toISOString(),
            data: { ...(rec.data || {}), ...patchData },
          };
          store.records[idx] = nextRec;
          await this.#writeStoreRaw(store);
          return nextRec;
        });

        sendJson(res, 200, {
          ok: true,
          record: buildRecordProjection(updated, this.schemaFields),
        }, originCheck.corsHeaders);
        return;
      }

      if (recordMatch && req.method === 'DELETE') {
        if (auth.role !== 'admin') {
          sendJson(res, 403, {
            ok: false,
            code: WEBAPP_ERROR_CODES.SUBAPP_TOKEN_FORBIDDEN,
            error: '仅管理员口令可删除或作废他人登记记录。',
          }, originCheck.corsHeaders);
          return;
        }
        const targetId = recordMatch[1];
        const removed = await this.#enqueueWrite(async () => {
          const store = await this.#readStoreRaw();
          const idx = store.records.findIndex(r => r.id === targetId);
          if (idx === -1) {
            throw makeAppError(WEBAPP_ERROR_CODES.NOT_FOUND, `未找到登记记录：${targetId}`, 404);
          }
          const [deleted] = store.records.splice(idx, 1);
          await this.#writeStoreRaw(store);
          return deleted;
        });
        sendJson(res, 200, { ok: true, deletedId: removed.id }, originCheck.corsHeaders);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/records') {
        if (auth.role !== 'admin') {
          sendJson(res, 403, {
            ok: false,
            code: WEBAPP_ERROR_CODES.SUBAPP_TOKEN_FORBIDDEN,
            error: '仅管理员口令可查看全表登记明细。',
          }, originCheck.corsHeaders);
          return;
        }
        const records = await this.readAllRecords();
        sendJson(res, 200, { ok: true, records, total: records.length }, originCheck.corsHeaders);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/export/xlsx') {
        if (auth.role !== 'admin') {
          sendJson(res, 403, {
            ok: false,
            code: WEBAPP_ERROR_CODES.SUBAPP_TOKEN_FORBIDDEN,
            error: '仅管理员可导出全表 Excel。',
          }, originCheck.corsHeaders);
          return;
        }
        const records = await this.readAllRecords();
        const headers = ['记录ID', '回执码', '版本', '创建时间', ...this.schemaFields];
        const rows = records.map(r => [
          r.id,
          r.receiptCode,
          r.releaseId || '',
          r.createdAt || '',
          ...this.schemaFields.map(f => r.data?.[f] ?? ''),
        ]);
        const xlsxBuf = buildSimpleXlsxBuffer([{ name: '登记汇总', headers, rows }]);
        res.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': 'attachment; filename="records-export.xlsx"',
          'Cache-Control': 'no-store',
          ...originCheck.corsHeaders,
        });
        res.end(xlsxBuf);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/admin/export-delta-xlsx') {
        if (auth.role !== 'admin') {
          sendJson(res, 403, {
            ok: false,
            code: WEBAPP_ERROR_CODES.SUBAPP_TOKEN_FORBIDDEN,
            error: '仅管理员可执行增量 Excel 导出。',
          }, originCheck.corsHeaders);
          return;
        }
        const exported = await this.exportDeltaXlsx();
        if (url.searchParams.get('format') === 'json') {
          sendJson(res, 200, {
            ok: true,
            receipt: exported.receipt,
            xlsxBase64: exported.xlsxBuffer.toString('base64'),
          }, originCheck.corsHeaders);
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': 'attachment; filename="delta-records-export.xlsx"',
          'X-Delta-Export-Receipt': JSON.stringify(exported.receipt),
          'Cache-Control': 'no-store',
          ...originCheck.corsHeaders,
        });
        res.end(exported.xlsxBuffer);
        return;
      }

      if (pathname.startsWith('/api/admin/')) {
        if (auth.role !== 'admin') {
          sendJson(res, 403, {
            ok: false,
            code: WEBAPP_ERROR_CODES.SUBAPP_TOKEN_FORBIDDEN,
            error: '仅管理员口令可执行管理操作。',
          }, originCheck.corsHeaders);
          return;
        }
        if (req.method === 'POST' && pathname === '/api/admin/lan-share') {
          const body = await readJsonBody(req);
          this.setLanShare({ enabled: Boolean(body.enabled), lanIp: body.lanIp || null });
          sendJson(res, 200, {
            ok: true,
            lanShareEnabled: this.lanShareEnabled,
            allowedOrigins: [...this.getAllowedOrigins()],
          }, originCheck.corsHeaders);
          return;
        }
      }

      sendJson(res, 404, {
        ok: false,
        code: WEBAPP_ERROR_CODES.NOT_FOUND,
        error: `未找到子网页接口：${pathname}`,
      }, originCheck.corsHeaders);
    } catch (err) {
      const code = err?.code || WEBAPP_ERROR_CODES.INVALID_REQUEST;
      const status = err?.statusCode || 500;
      sendJson(res, status, {
        ok: false,
        code,
        error: err?.message || '小网页服务处理请求失败。',
      });
    } finally {
      this.#inFlightRequests.delete(req);
      if (this.#inFlightRequests.size === 0 && this.#drainWaiters.length > 0) {
        const waiters = this.#drainWaiters.splice(0, this.#drainWaiters.length);
        for (const w of waiters) w();
      }
    }
  }

  setLanShare({ enabled = false, lanIp = null } = {}) {
    this.lanShareEnabled = Boolean(enabled);
    this.lanIp = lanIp ? String(lanIp).trim() : null;
    return [...this.getAllowedOrigins()];
  }

  async drainInFlight(drainMs = 3000) {
    if (this.#inFlightRequests.size === 0) return { drained: true, remaining: 0 };
    await new Promise(resolveDrain => {
      const timer = setTimeout(resolveDrain, Math.max(50, drainMs));
      this.#drainWaiters.push(() => {
        clearTimeout(timer);
        resolveDrain();
      });
    });
    return {
      drained: this.#inFlightRequests.size === 0,
      remaining: this.#inFlightRequests.size,
    };
  }

  async start() {
    await this.#ensureLayout();
    await this.#initAuth();
    if (this.#server) {
      return this.getConnectionInfo();
    }

    const server = createServer((req, res) => {
      this.#handleHttpRequest(req, res);
    });

    await new Promise((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(this.requestedPort, this.host, () => {
        server.removeListener('error', rejectListen);
        resolveListen();
      });
    });

    const addr = server.address();
    this.#server = server;
    this.port = typeof addr === 'object' && addr ? addr.port : this.requestedPort;
    const displayHost = this.host === '0.0.0.0' ? '127.0.0.1' : this.host;
    this.url = `http://${displayHost}:${this.port}/`;
    return this.getConnectionInfo();
  }

  async stop() {
    if (!this.#server) return;
    const srv = this.#server;
    this.#server = null;
    await new Promise(resolveClose => srv.close(() => resolveClose()));
  }

  async close() {
    return this.stop();
  }

  getConnectionInfo() {
    return {
      ok: true,
      sliceId: this.sliceId,
      host: this.host,
      port: this.port,
      appPort: this.port,
      url: this.url,
      activeReleaseId: this.activeReleaseId,
      appSchemaVersion: this.appSchemaVersion,
      schemaFields: [...this.schemaFields],
      allowedOrigins: [...this.getAllowedOrigins()],
      submitterToken: this.#rawSubmitterToken,
      adminToken: this.#rawAdminToken,
    };
  }

  /**
   * 跨版本热升级：备份 store.json -> 写新版本快照 -> 短排空在途请求 -> 原子切换 current-release.json，老记录缺新列自动留空投影。
   */
  async hotUpgradeWebapp({
    newReleaseId,
    sourceDir = null,
    files = null,
    contractVersion = 2,
    requiredUpstreamContracts = {},
    dependsOnSliceIds = [],
    schemaFields = null,
    newFieldsOnlyInActiveRelease = null,
    appSchemaVersion = null,
    drainMs = 3000,
  } = {}) {
    const layout = await this.#ensureLayout();
    const store = await this.#readStoreRaw();
    const backupPath = await assertSafePathWithinBase(
      layout.safeBaseBoundary,
      join(layout.appdataBackupsDir, `pre-${newReleaseId}.bak.json`),
    );
    await writeAtomicWithFsync(backupPath, `${JSON.stringify(store, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });

    const nextSchemaFields = Array.isArray(schemaFields) ? [...schemaFields] : [...this.schemaFields];
    const addedFields = Array.isArray(newFieldsOnlyInActiveRelease)
      ? [...newFieldsOnlyInActiveRelease]
      : nextSchemaFields.filter(f => !this.schemaFields.includes(f));
    const nextAppSchemaVersion = Number(appSchemaVersion) || (this.appSchemaVersion + 1);

    const published = await publishReleaseSnapshot({
      workspaceRoot: this.workspaceRoot,
      homeDir: this.homeDir,
      runtimeBaseDir: this.runtimeBaseDir,
      releaseId: newReleaseId,
      sliceId: this.sliceId,
      sourceDir,
      files: files || { 'webapp/schema.json': JSON.stringify({ fields: nextSchemaFields }, null, 2) },
      contractVersion,
      requiredUpstreamContracts,
      dependsOnSliceIds,
      appSchemaVersion: nextAppSchemaVersion,
      metadata: {
        schemaFields: nextSchemaFields,
        newFieldsOnlyInActiveRelease: addedFields,
      },
    });

    await this.drainInFlight(drainMs);

    this.schemaFields = nextSchemaFields;
    this.newFieldsOnlyInActiveRelease = addedFields;
    this.appSchemaVersion = nextAppSchemaVersion;
    this.activeReleaseId = published.releaseId;
    this.activatedAt = published.manifest.createdAt;

    return {
      ok: true,
      upgradedTo: published.releaseId,
      backupPath,
      preservedRecordCount: store.records.length,
      schemaFields: [...this.schemaFields],
      newFieldsOnlyInActiveRelease: [...this.newFieldsOnlyInActiveRelease],
      pointer: published.pointer,
    };
  }

  #findDeltaRecords(store, watermarkIso = this.activatedAt) {
    const watermarkMs = watermarkIso ? Date.parse(watermarkIso) : Number.NaN;
    const newFields = new Set(this.newFieldsOnlyInActiveRelease || []);
    const deltaFieldsFound = new Set();

    const deltaRecords = (store.records || []).filter(rec => {
      if (rec.releaseId === this.activeReleaseId) {
        return true;
      }
      const createdMs = Date.parse(rec.createdAt || '');
      const updatedMs = Date.parse(rec.updatedAt || '');
      if (Number.isFinite(watermarkMs)) {
        if ((Number.isFinite(createdMs) && createdMs >= watermarkMs) || (Number.isFinite(updatedMs) && updatedMs >= watermarkMs)) {
          return true;
        }
      }
      for (const f of newFields) {
        const val = rec?.data?.[f];
        if (val !== undefined && val !== null && String(val).trim() !== '') {
          deltaFieldsFound.add(f);
          return true;
        }
      }
      return false;
    });

    for (const rec of deltaRecords) {
      for (const f of newFields) {
        const val = rec?.data?.[f];
        if (val !== undefined && val !== null && String(val).trim() !== '') {
          deltaFieldsFound.add(f);
        }
      }
    }

    return {
      deltaRecords,
      deltaFieldNames: [...deltaFieldsFound],
    };
  }

  /**
   * 导出新版启用以来的增量登记记录 .xlsx 并签发不可伪造 SHA-256 导出回执。
   */
  async exportDeltaXlsx({ watermarkAt = null } = {}) {
    const layout = await this.#ensureLayout();
    const store = await this.#readStoreRaw();
    const { deltaRecords, deltaFieldNames } = this.#findDeltaRecords(store, watermarkAt || this.activatedAt);

    const headers = ['记录ID', '回执码', '版本', '创建时间', ...this.schemaFields];
    const rows = deltaRecords.map(r => [
      r.id,
      r.receiptCode,
      r.releaseId || '',
      r.createdAt || '',
      ...this.schemaFields.map(f => r.data?.[f] ?? ''),
    ]);

    const xlsxBuffer = buildSimpleXlsxBuffer([{ name: '增量登记记录', headers, rows }]);
    const sha256 = createHash('sha256').update(xlsxBuffer).digest('hex');
    const receipt = {
      receiptId: `delta-${randomUUID().slice(0, 8)}`,
      sha256,
      recordCount: deltaRecords.length,
      recordIds: deltaRecords.map(r => r.id),
      deltaFieldNames,
      activeReleaseId: this.activeReleaseId,
      generatedAt: new Date().toISOString(),
    };
    this.#issuedDeltaReceipts.set(sha256, receipt);

    const receiptPath = join(layout.appdataBackupsDir, `${receipt.receiptId}.json`);
    await writeAtomicWithFsync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });

    return { ok: true, xlsxBuffer, receipt, receiptPath };
  }

  /**
   * 版本回退双重强制门禁：先核验跨模块下游兼容，再核验新版新增增量数据是否已导出回执。
   */
  async preflightRollback({
    targetReleaseId,
    sliceId = this.sliceId,
    slicesById = {},
    deltaExportReceipt = null,
    deltaExportConfirmed = null,
  } = {}) {
    const targetSliceId = normalizeSliceId(sliceId);
    const pointer = await readCurrentReleasePointer({
      workspaceRoot: this.workspaceRoot,
      homeDir: this.homeDir,
      runtimeBaseDir: this.runtimeBaseDir,
    });
    const targetManifest = await readReleaseManifest({
      workspaceRoot: this.workspaceRoot,
      homeDir: this.homeDir,
      runtimeBaseDir: this.runtimeBaseDir,
      releaseId: targetReleaseId,
    });

    let watermark = this.activatedAt;
    try {
      const activeRelId = pointer?.slices?.[targetSliceId]?.verifiedReleaseId || this.activeReleaseId;
      if (activeRelId && activeRelId !== targetReleaseId) {
        const activeManifest = await readReleaseManifest({
          workspaceRoot: this.workspaceRoot,
          homeDir: this.homeDir,
          runtimeBaseDir: this.runtimeBaseDir,
          releaseId: activeRelId,
        });
        watermark = pointer?.slices?.[targetSliceId]?.activatedAt || activeManifest.createdAt || watermark;
      }
    } catch {}

    const store = await this.#readStoreRaw();
    const { deltaRecords, deltaFieldNames } = this.#findDeltaRecords(store, watermark);
    const incrementalRecordCount = deltaRecords.length;

    const safety = evaluateRollbackSafety({
      slicesById,
      currentReleaseSlices: pointer.slices || {},
      targetSliceId,
      targetContractVersion: Number(targetManifest.contractVersion) || 1,
      targetRequiredUpstreamContracts: targetManifest.requiredUpstreamContracts || {},
      incrementalRecordCount,
    });

    if (safety.blockedByDownstream || safety.incompatibleUpstreams.length > 0) {
      return {
        ok: false,
        allowed: false,
        statusCode: 409,
        code: WEBAPP_ERROR_CODES.ROLLBACK_DOWNSTREAM_INCOMPATIBLE,
        safety,
        incrementalRecordCount,
        deltaFieldNames,
        message: `下游模块依赖当前契约版本，禁止单模块盲目回退至 ${targetReleaseId}。`,
      };
    }

    if (incrementalRecordCount > 0) {
      const receiptSha = deltaExportReceipt?.sha256 || (typeof deltaExportReceipt === 'string' ? deltaExportReceipt : null);
      const issued = receiptSha ? this.#issuedDeltaReceipts.get(receiptSha) : null;
      const receiptValid = Boolean(
        issued
        && issued.recordCount >= incrementalRecordCount
        && deltaExportConfirmed !== false,
      );
      if (!receiptValid) {
        return {
          ok: false,
          allowed: false,
          statusCode: 409,
          code: WEBAPP_ERROR_CODES.ROLLBACK_DELTA_EXPORT_REQUIRED,
          safety,
          incrementalRecordCount,
          deltaFieldNames,
          message: `检测到新版期间新增 ${incrementalRecordCount} 条登记数据，请先一键导出增量 Excel 再安全退回。`,
        };
      }
    }

    return {
      ok: true,
      allowed: true,
      statusCode: 200,
      safety,
      incrementalRecordCount,
      deltaFieldNames,
      targetManifest,
    };
  }

  /**
   * 执行经双重预检放行的安全回退，备份 appdata 并原子切换 current-release.json。
   */
  async executeRollback({
    targetReleaseId,
    sliceId = this.sliceId,
    slicesById = {},
    deltaExportReceipt = null,
    deltaExportConfirmed = null,
  } = {}) {
    const preflight = await this.preflightRollback({
      targetReleaseId,
      sliceId,
      slicesById,
      deltaExportReceipt,
      deltaExportConfirmed,
    });
    if (!preflight.allowed) {
      return preflight;
    }

    const layout = await this.#ensureLayout();
    const store = await this.#readStoreRaw();
    const backupPath = await assertSafePathWithinBase(
      layout.safeBaseBoundary,
      join(layout.appdataBackupsDir, `pre-rollback-${targetReleaseId}.bak.json`),
    );
    await writeAtomicWithFsync(backupPath, `${JSON.stringify(store, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });

    const switched = await switchCurrentReleasePointer({
      workspaceRoot: this.workspaceRoot,
      homeDir: this.homeDir,
      runtimeBaseDir: this.runtimeBaseDir,
      sliceId: normalizeSliceId(sliceId),
      targetReleaseId,
    });

    this.activeReleaseId = targetReleaseId;
    this.appSchemaVersion = Number(switched.manifest.appSchemaVersion) || 1;
    if (Array.isArray(switched.manifest?.metadata?.schemaFields)) {
      this.schemaFields = [...switched.manifest.metadata.schemaFields];
    }
    this.newFieldsOnlyInActiveRelease = Array.isArray(switched.manifest?.metadata?.newFieldsOnlyInActiveRelease)
      ? [...switched.manifest.metadata.newFieldsOnlyInActiveRelease]
      : [];

    return {
      ok: true,
      statusCode: 200,
      rolledBackTo: targetReleaseId,
      backupPath,
      pointer: switched.pointer,
      manifest: switched.manifest,
    };
  }
}

export function createWebappSupervisor(options = {}) {
  return new AppDaemonSupervisor(options);
}
