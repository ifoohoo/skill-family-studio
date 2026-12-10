// @feature STU007
// @scenario S-012
// @design design-studio-server-and-governance-v3
// 治理采集服务 HTTP 路由分发与权限/租户隔离拦截器

import { verifySessionTraceBundleSeal } from 'skill-family-contracts';
import {
  MIN_RETENTION_DAYS,
  buildDengbaoEvidenceMappingReport,
  exportAuditEventsToSiemNdjson,
  exportStbToOtelSpans,
  redactCompliancePayload,
} from '../otel-siem-exporter.mjs';
import { isSafeLoopbackHost, isSafeLoopbackOrigin } from '../server.mjs';
import {
  buildScrubbedSealedStb,
  countBundleTokens,
  detectBundleFailureReason,
  readBoundedJson,
  sendJsonResponse,
  sendTextResponse,
} from './http-utils.mjs';
import {
  SAFE_ID_RE,
  assertNonNegativeSafeInt,
  sanitizeRawEvidenceFiles,
} from './shared.mjs';

export function createCollectorRequestHandler({
  isUnauthenticatedMode,
  getActiveBoundPort,
  authorizer,
  ledger,
  quotaBreaker,
  hitlQueue,
  clock,
  serviceName,
  profile,
  effectiveApprovalMode,
  effectiveEnforceQuota,
  effectiveRetentionDays,
  effectiveEnforceRetention,
  providerSeams,
  workspaceRoot,
  otelSpansByTenant,
  ingestedStbReceipts,
  incidents,
  exportIncidentToFb2Candidate,
}) {
  async function requireAuth(req, res, requiredPermission, targetTenantId = null, actionLabel = requiredPermission) {
    const auth = await authorizer.authorize({
      authorizationHeader: req.headers.authorization,
      headers: req.headers,
      requiredPermission,
      targetTenantId,
    });
    const principalOk = Boolean(
      auth &&
        auth.ok === true &&
        auth.principal &&
        SAFE_ID_RE.test(String(auth.principal.principalId || '')) &&
        SAFE_ID_RE.test(String(auth.principal.tenantId || '')),
    );
    if (!principalOk) {
      const statusCode = Number.isInteger(auth?.statusCode) && auth.statusCode >= 400 ? auth.statusCode : 401;
      const errCode = typeof auth?.code === 'string' && auth.code ? auth.code : 'AUTH_DENIED';
      const errReason = typeof auth?.reason === 'string' && auth.reason ? auth.reason : '身份鉴权未通过。';
      const safeTenant = SAFE_ID_RE.test(String(auth?.tenantId || ''))
        ? String(auth.tenantId)
        : targetTenantId || 'unknown';
      const safeActor = SAFE_ID_RE.test(String(auth?.principalId || '')) ? String(auth.principalId) : 'anonymous';
      await ledger.appendAuditRecord({
        tenantId: safeTenant,
        actorId: safeActor,
        action: actionLabel,
        target: req.url || '/',
        decision: 'DENY',
        category: 'security.auth',
        occurredAt: clock(),
        details: { code: errCode, reason: errReason },
      });
      sendJsonResponse(res, statusCode, { ok: false, code: errCode, error: errReason });
      return null;
    }
    return auth.principal;
  }

  async function assertBodyTenantMatchesPrincipal(req, res, principal, requestedTenant, actionLabel) {
    if (typeof requestedTenant === 'string' && requestedTenant.trim() && requestedTenant !== principal.tenantId) {
      const reason = `主体 ${principal.principalId}（租户 ${principal.tenantId}）无权操作目标租户 ${requestedTenant}。`;
      await ledger.appendAuditRecord({
        tenantId: principal.tenantId,
        actorId: principal.principalId,
        action: actionLabel,
        target: req.url || '/',
        decision: 'DENY',
        category: 'security.auth',
        occurredAt: clock(),
        details: { code: 'RBAC_TENANT_ISOLATION_DENIED', requestedTenant, reason },
      });
      sendJsonResponse(res, 403, {
        ok: false,
        code: 'RBAC_TENANT_ISOLATION_DENIED',
        error: reason,
      });
      return false;
    }
    return true;
  }

  return async (req, res) => {
    try {
      if (isUnauthenticatedMode) {
        if (!isSafeLoopbackHost(req) || !isSafeLoopbackOrigin(req, getActiveBoundPort())) {
          sendJsonResponse(res, 403, {
            ok: false,
            code: 'LOOPBACK_ORIGIN_OR_HOST_REJECTED',
            error: '免鉴权个人模式拒绝跨源请求或非回环 Host 头（防止 DNS Rebinding 与 CSRF）。',
          });
          return;
        }
      }

      const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = parsedUrl.pathname;
      const method = req.method || 'GET';
      const jsonOpts = { requireJsonContentType: isUnauthenticatedMode };

      if (method === 'GET' && pathname === '/healthz') {
        sendJsonResponse(res, 200, {
          ok: true,
          service: serviceName,
          profile,
          approvalMode: effectiveApprovalMode,
          quotaEnforced: effectiveEnforceQuota,
          retentionDays: effectiveRetentionDays,
          retentionLockEnforced: effectiveEnforceRetention,
          minimumRetentionDaysFloor: MIN_RETENTION_DAYS,
          providerSeams,
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/v1/quota/evaluate') {
        const principal = await requireAuth(req, res, 'quota:evaluate', null, 'quota.evaluate');
        if (!principal) return;
        const body = await readBoundedJson(req, jsonOpts);
        if (!(await assertBodyTenantMatchesPrincipal(req, res, principal, body.tenantId, 'quota.evaluate'))) {
          return;
        }
        const result = await quotaBreaker.evaluateAndRecord({
          tenantId: principal.tenantId,
          runId: body.runId,
          tokensDelta: body.tokensDelta ?? 0,
          costMicrosUsdDelta: body.costMicrosUsdDelta ?? 0,
          dryRun: body.dryRun !== false,
        });
        await ledger.appendAuditRecord({
          tenantId: principal.tenantId,
          actorId: principal.principalId,
          action: 'quota.evaluate',
          target: String(body.runId || 'precheck'),
          decision: result.allowed ? 'ALLOW' : 'CIRCUIT_OPEN',
          category: 'governance.quota',
          occurredAt: clock(),
          details: result,
        });
        sendJsonResponse(res, result.allowed ? 200 : 429, { ok: result.allowed, ...result });
        return;
      }

      if (method === 'POST' && pathname === '/api/v1/telemetry/stb') {
        const principal = await requireAuth(req, res, 'telemetry:ingest', null, 'telemetry.ingest');
        if (!principal) return;
        const body = await readBoundedJson(req, jsonOpts);
        if (!(await assertBodyTenantMatchesPrincipal(req, res, principal, body.tenantId, 'telemetry.ingest'))) {
          return;
        }
        const stbBundle = body.bundle || body.stbBundle || body;

        const sealCheck = verifySessionTraceBundleSeal(stbBundle);
        if (!sealCheck.valid) {
          await ledger.appendAuditRecord({
            tenantId: principal.tenantId,
            actorId: principal.principalId,
            action: 'telemetry.ingest',
            target: String(stbBundle?.bundleId || 'unknown'),
            decision: 'REJECT_INVALID_SEAL',
            category: 'telemetry.integrity',
            occurredAt: clock(),
            details: { errorCode: sealCheck.errorCode || 'INVALID_SEAL' },
          });
          sendJsonResponse(res, 400, {
            ok: false,
            code: 'STB_SEAL_INVALID',
            error: 'SessionTraceBundle 封存摘要校验未通过，拒绝入库。',
          });
          return;
        }

        const dedupKey = `${principal.tenantId}:${sealCheck.bundleDigestSha256}`;
        if (ingestedStbReceipts.has(dedupKey)) {
          sendJsonResponse(res, 200, {
            ...ingestedStbReceipts.get(dedupKey),
            idempotentReplay: true,
          });
          return;
        }

        const sanitizedRawFiles = sanitizeRawEvidenceFiles(body.rawEvidenceFiles);
        const objectiveBundleTokens = countBundleTokens(stbBundle);
        const callerTokens =
          body.tokensUsed !== undefined
            ? assertNonNegativeSafeInt(body.tokensUsed, 'tokensUsed')
            : objectiveBundleTokens;
        const tokensUsed = Math.max(objectiveBundleTokens, callerTokens);
        const callerCost =
          body.costMicrosUsd !== undefined
            ? assertNonNegativeSafeInt(body.costMicrosUsd, 'costMicrosUsd')
            : Math.trunc(tokensUsed * 2);
        const costMicrosUsd = Math.max(Math.trunc(objectiveBundleTokens * 2), callerCost);

        const quotaRes = await quotaBreaker.evaluateAndRecord({
          tenantId: principal.tenantId,
          runId: `${stbBundle.bundleId}-${sealCheck.bundleDigestSha256.slice(0, 12)}`,
          tokensDelta: tokensUsed,
          costMicrosUsdDelta: costMicrosUsd,
          dryRun: false,
        });

        if (!quotaRes.allowed) {
          await ledger.appendAuditRecord({
            tenantId: principal.tenantId,
            actorId: principal.principalId,
            action: 'telemetry.ingest',
            target: stbBundle.bundleId,
            decision: 'CIRCUIT_OPEN',
            category: 'governance.quota',
            occurredAt: clock(),
            details: quotaRes,
          });
          sendJsonResponse(res, 429, { ok: false, ...quotaRes });
          return;
        }

        const otelBatch = exportStbToOtelSpans(stbBundle, {
          serviceName,
          tenantId: principal.tenantId,
        });
        const tenantBatches = otelSpansByTenant.get(principal.tenantId) || [];
        tenantBatches.push(otelBatch);
        otelSpansByTenant.set(principal.tenantId, tenantBatches);

        const failureReason = detectBundleFailureReason(stbBundle);
        let incidentId = null;
        if (failureReason) {
          incidentId = `inc-${stbBundle.bundleId}-${sealCheck.bundleDigestSha256.slice(0, 8)}`;
          const scrubbedSealedStb = buildScrubbedSealedStb(stbBundle);
          incidents.set(incidentId, {
            incidentId,
            tenantId: principal.tenantId,
            bundleId: stbBundle.bundleId,
            originalBundleDigestSha256: sealCheck.bundleDigestSha256,
            bundleDigestSha256: scrubbedSealedStb.seal.bundleDigestSha256,
            reason: failureReason,
            triggeredRuleIds: failureReason === 'SUSPECTED_FABRICATION' ? ['FM-01', 'FM-22'] : ['FM-ONLINE-01'],
            createdAt: clock(),
            stbBundle: scrubbedSealedStb,
            rawEvidenceFiles: sanitizedRawFiles,
          });
        }

        const auditRec = await ledger.appendAuditRecord({
          idempotencyKey: `stb-ingest-${principal.tenantId}-${sealCheck.bundleDigestSha256}`,
          tenantId: principal.tenantId,
          actorId: principal.principalId,
          action: 'telemetry.ingest',
          target: stbBundle.bundleId,
          decision: 'ACCEPTED',
          category: 'telemetry.stb',
          occurredAt: stbBundle.seal?.sealedAt || clock(),
          details: {
            bundleDigestSha256: sealCheck.bundleDigestSha256,
            traceId: otelBatch.traceId,
            spanCount: otelBatch.spanCount,
            tokensUsed,
            costMicrosUsd,
            incidentId,
          },
        });

        const responsePayload = {
          ok: true,
          bundleId: stbBundle.bundleId,
          bundleDigestSha256: sealCheck.bundleDigestSha256,
          traceId: otelBatch.traceId,
          spanCount: otelBatch.spanCount,
          auditSequence: auditRec.sequence,
          auditRecordDigest: auditRec.recordDigest,
          incidentId,
          quota: quotaRes,
        };
        ingestedStbReceipts.set(dedupKey, responsePayload);
        sendJsonResponse(res, 201, responsePayload);
        return;
      }

      if (pathname === '/api/v1/hitl/requests' && method === 'GET') {
        const requestedTenant = parsedUrl.searchParams.get('tenantId');
        const principal = await requireAuth(req, res, 'hitl:read', requestedTenant, 'hitl.list');
        if (!principal) return;
        const items = await hitlQueue.listRequests({ tenantId: principal.tenantId, nowIso: clock() });
        sendJsonResponse(res, 200, { ok: true, requests: items });
        return;
      }

      if (pathname === '/api/v1/hitl/requests' && method === 'POST') {
        const principal = await requireAuth(req, res, 'hitl:request', null, 'hitl.request');
        if (!principal) return;
        const body = await readBoundedJson(req, jsonOpts);
        if (!(await assertBodyTenantMatchesPrincipal(req, res, principal, body.tenantId, 'hitl.request'))) {
          return;
        }
        const created = await hitlQueue.submitRequest({
          requestId: body.requestId,
          tenantId: principal.tenantId,
          requesterPrincipalId: principal.principalId,
          planDigest: body.planDigest,
          actionType: body.actionType,
          summary: body.summary,
          ttlMs: body.ttlMs,
          nowIso: clock(),
        });
        await ledger.appendAuditRecord({
          tenantId: principal.tenantId,
          actorId: principal.principalId,
          action: 'hitl.request',
          target: created.requestId,
          decision: 'QUEUED',
          category: 'governance.hitl',
          occurredAt: clock(),
          details: { planDigest: created.planDigest, expiresAt: created.expiresAt },
        });
        sendJsonResponse(res, created.idempotentReplay ? 200 : 201, { ok: true, request: created });
        return;
      }

      const hitlDecideMatch = /^\/api\/v1\/hitl\/requests\/([A-Za-z0-9._:-]+)\/decide$/.exec(pathname);
      if (hitlDecideMatch && method === 'POST') {
        const requestId = decodeURIComponent(hitlDecideMatch[1]);
        const principal = await requireAuth(req, res, 'hitl:decide', null, 'hitl.decide');
        if (!principal) return;
        const body = await readBoundedJson(req, jsonOpts);
        if (!(await assertBodyTenantMatchesPrincipal(req, res, principal, body.tenantId, 'hitl.decide'))) {
          return;
        }
        try {
          const decided = await hitlQueue.decideRequest({
            requestId,
            tenantId: principal.tenantId,
            approverPrincipalId: principal.principalId,
            decision: body.decision,
            reason: body.reason,
            nowIso: clock(),
          });
          await ledger.appendAuditRecord({
            tenantId: principal.tenantId,
            actorId: principal.principalId,
            action: 'hitl.decide',
            target: requestId,
            decision: decided.status,
            category: 'governance.hitl',
            occurredAt: clock(),
            details: { planDigest: decided.planDigest, decisionRecordDigest: decided.decisionRecordDigest },
          });
          sendJsonResponse(res, 200, { ok: true, request: decided });
        } catch (err) {
          await ledger.appendAuditRecord({
            tenantId: principal.tenantId,
            actorId: principal.principalId,
            action: 'hitl.decide',
            target: requestId,
            decision: 'DENY',
            category: 'governance.hitl',
            occurredAt: clock(),
            details: { code: err.code || 'HITL_ERROR', message: err.message },
          });
          throw err;
        }
        return;
      }

      if (pathname === '/api/v1/compliance/otel' && method === 'GET') {
        const requestedTenant = parsedUrl.searchParams.get('tenantId');
        const principal = await requireAuth(req, res, 'compliance:export', requestedTenant, 'compliance.export.otel');
        if (!principal) return;
        const batches = otelSpansByTenant.get(principal.tenantId) || [];
        const resourceSpans = batches.flatMap(b => b.resourceSpans);
        sendJsonResponse(res, 200, {
          ok: true,
          tenantId: principal.tenantId,
          batchCount: batches.length,
          resourceSpans,
        });
        return;
      }

      if (pathname === '/api/v1/compliance/siem' && method === 'GET') {
        const requestedTenant = parsedUrl.searchParams.get('tenantId');
        const principal = await requireAuth(req, res, 'compliance:export', requestedTenant, 'compliance.export.siem');
        if (!principal) return;
        const rawRecords = await ledger.readRawEnvelopes({ afterSequence: 0 });
        const ndjson = exportAuditEventsToSiemNdjson(rawRecords, {
          tenantId: principal.tenantId,
          serviceName,
        });
        sendTextResponse(res, 200, 'application/x-ndjson; charset=utf-8', ndjson);
        return;
      }

      if (pathname === '/api/v1/compliance/dengbao' && method === 'GET') {
        const requestedTenant = parsedUrl.searchParams.get('tenantId');
        const principal = await requireAuth(
          req,
          res,
          'compliance:export',
          requestedTenant,
          'compliance.export.dengbao',
        );
        if (!principal) return;
        const integrity = await ledger.verifyRetentionIntegrity({ nowIso: clock() });
        const report = buildDengbaoEvidenceMappingReport({
          tenantId: principal.tenantId,
          retentionDays: integrity?.retentionDays ?? ledger.retentionDays ?? effectiveRetentionDays,
          enforceRetentionFloor: ledger.enforceRetentionFloor ?? effectiveEnforceRetention,
          ledgerIntegrity: integrity,
          rbacSummary: authorizer.summary,
          quotaSummary: quotaBreaker.summary,
          hitlSummary: hitlQueue.summary,
          sandboxVerified: true,
          generatedAt: clock(),
        });
        sendJsonResponse(res, 200, { ok: true, ledgerIntegrity: integrity, report });
        return;
      }

      if (pathname === '/api/v1/incidents' && method === 'GET') {
        const requestedTenant = parsedUrl.searchParams.get('tenantId');
        const principal = await requireAuth(req, res, 'incident:read', requestedTenant, 'incident.list');
        if (!principal) return;
        const list = [...incidents.values()]
          .filter(inc => inc.tenantId === principal.tenantId)
          .map(({ stbBundle: _b, rawEvidenceFiles: _r, ...meta }) => meta);
        sendJsonResponse(res, 200, { ok: true, incidents: list });
        return;
      }

      const fb2Match = /^\/api\/v1\/incidents\/([A-Za-z0-9._:-]+)\/export-fb2$/.exec(pathname);
      if (fb2Match && method === 'POST') {
        const incidentId = decodeURIComponent(fb2Match[1]);
        const principal = await requireAuth(req, res, 'incident:triage', null, 'incident.export_fb2');
        if (!principal) return;
        await readBoundedJson(req, jsonOpts);
        const incident = incidents.get(incidentId);
        if (!incident) {
          sendJsonResponse(res, 404, { ok: false, code: 'INCIDENT_NOT_FOUND', error: '未找到对应线上异常单。' });
          return;
        }
        if (incident.tenantId !== principal.tenantId) {
          await ledger.appendAuditRecord({
            tenantId: principal.tenantId,
            actorId: principal.principalId,
            action: 'incident.export_fb2',
            target: incidentId,
            decision: 'DENY',
            category: 'security.auth',
            occurredAt: clock(),
            details: { code: 'RBAC_TENANT_ISOLATION_DENIED', reason: '跨租户线上异常单访问已拦截并留痕。' },
          });
          sendJsonResponse(res, 403, {
            ok: false,
            code: 'RBAC_TENANT_ISOLATION_DENIED',
            error: '无权导出其他租户的线上异常单。',
          });
          return;
        }
        const candidate = await exportIncidentToFb2Candidate({ incident, workspaceRoot });
        await ledger.appendAuditRecord({
          tenantId: principal.tenantId,
          actorId: principal.principalId,
          action: 'incident.export_fb2',
          target: incidentId,
          decision: 'EXPORTED_PENDING_HUMAN_CONFIRM',
          category: 'governance.fb2',
          occurredAt: clock(),
          details: {
            caseId: candidate.proposedCase?.caseId || candidate.caseId || incidentId,
            candidateDigestSha256: candidate.candidateDigestSha256,
            humanReviewRequired: candidate.humanReviewRequired,
          },
        });
        sendJsonResponse(res, 200, { ok: true, incidentId, candidate });
        return;
      }

      sendJsonResponse(res, 404, { ok: false, code: 'ROUTE_NOT_FOUND', error: '未找到请求的治理采集接口。' });
    } catch (err) {
      const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
      const extraHeaders = status === 413 ? { Connection: 'close' } : {};
      sendJsonResponse(
        res,
        status,
        {
          ok: false,
          code: err?.code || 'INTERNAL_COLLECTOR_ERROR',
          error: redactCompliancePayload(err?.message || '采集服务端内部异常'),
        },
        extraHeaders,
      );
    }
  };
}
