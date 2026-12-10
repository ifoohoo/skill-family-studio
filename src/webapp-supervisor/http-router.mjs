// @requirement REQ-STUDIO-013
// @feature STU016
// @scenario S-021

// 子网页守护进程 HTTP 请求路由分发与权限门禁。

import { randomBytes, randomUUID } from 'node:crypto';
import { buildSimpleXlsxBuffer } from '../sheet-guard.mjs';
import {
  SUBMITTER_RESTRICTED_FIELDS,
  WEBAPP_ERROR_CODES,
  authenticateRequest,
  buildRecordProjection,
  makeAppError,
  readJsonBody,
  sendJson,
  validateOriginAndCors,
} from './protocol.mjs';

export async function handleSupervisorHttpRequest(ctx, req, res) {
  try {
    const originCheck = validateOriginAndCors(req, ctx.getAllowedOrigins());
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

    const url = new URL(req.url ?? '/', `http://127.0.0.1:${ctx.port || 80}`);
    const pathname = url.pathname;

    if (req.method === 'GET' && (pathname === '/health' || pathname === '/api/health')) {
      sendJson(res, 200, {
        ok: true,
        service: 'skill-family-studio-subapp',
        sliceId: ctx.sliceId,
        releaseId: ctx.activeReleaseId,
        port: ctx.port,
      }, originCheck.corsHeaders);
      return;
    }

    if (req.method === 'GET' && pathname === '/') {
      const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>内部登记小网页</title></head><body><main data-release-id="${ctx.activeReleaseId}"><h1>内部登记小网页 (${ctx.activeReleaseId})</h1></main></body></html>`;
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...originCheck.corsHeaders,
      });
      res.end(html);
      return;
    }

    const auth = authenticateRequest(req, ctx.getAuthRecord());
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
      const created = await ctx.enqueueWrite(async () => {
        const store = await ctx.readStoreRaw();
        const newRec = {
          id: `rec-${randomUUID().slice(0, 8)}`,
          receiptCode: `RCP-${randomBytes(3).toString('hex').toUpperCase()}`,
          submitterHash: auth.submitterHash,
          archived: false,
          releaseId: ctx.activeReleaseId,
          createdAt: nowIso,
          updatedAt: nowIso,
          data: payloadData,
        };
        store.records.push(newRec);
        await ctx.writeStoreRaw(store);
        return newRec;
      });
      sendJson(res, 201, {
        ok: true,
        record: buildRecordProjection(created, ctx.schemaFields),
      }, originCheck.corsHeaders);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/records/mine') {
      const receiptFilter = url.searchParams.get('receiptCode');
      const store = await ctx.readStoreRaw();
      const mine = store.records
        .filter(r => r.submitterHash === auth.submitterHash)
        .filter(r => !receiptFilter || r.receiptCode === receiptFilter)
        .map(r => buildRecordProjection(r, ctx.schemaFields));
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
      const updated = await ctx.enqueueWrite(async () => {
        const store = await ctx.readStoreRaw();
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
        await ctx.writeStoreRaw(store);
        return nextRec;
      });

      sendJson(res, 200, {
        ok: true,
        record: buildRecordProjection(updated, ctx.schemaFields),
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
      const removed = await ctx.enqueueWrite(async () => {
        const store = await ctx.readStoreRaw();
        const idx = store.records.findIndex(r => r.id === targetId);
        if (idx === -1) {
          throw makeAppError(WEBAPP_ERROR_CODES.NOT_FOUND, `未找到登记记录：${targetId}`, 404);
        }
        const [deleted] = store.records.splice(idx, 1);
        await ctx.writeStoreRaw(store);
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
      const records = await ctx.readAllRecords();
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
      const records = await ctx.readAllRecords();
      const headers = ['记录ID', '回执码', '版本', '创建时间', ...ctx.schemaFields];
      const rows = records.map(r => [
        r.id,
        r.receiptCode,
        r.releaseId || '',
        r.createdAt || '',
        ...ctx.schemaFields.map(f => r.data?.[f] ?? ''),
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
      const exported = await ctx.exportDeltaXlsx();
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
        ctx.setLanShare({ enabled: Boolean(body.enabled), lanIp: body.lanIp || null });
        sendJson(res, 200, {
          ok: true,
          lanShareEnabled: ctx.getLanShareEnabled(),
          allowedOrigins: [...ctx.getAllowedOrigins()],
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
  }
}
