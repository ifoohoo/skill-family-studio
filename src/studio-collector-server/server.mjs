// @feature STU007
// @scenario S-012
// @design design-studio-server-and-governance-v3
// 治理采集 HTTP 服务端装配工厂（配置文件画像、Provider 接缝与生命周期启停）

import { createServer } from 'node:http';
import path from 'node:path';
import {
  ComplianceAuditLedger,
  MIN_RETENTION_DAYS,
  assertValidRetentionDays,
} from '../otel-siem-exporter.mjs';
import { LoopbackSoloAuthProvider, TenantRbacAuthorizer as DefaultTenantRbacAuthorizer } from './auth.mjs';
import { exportIncidentToFb2Candidate as defaultExportIncidentToFb2Candidate } from './fb2-export.mjs';
import { HitlApprovalQueue as DefaultHitlApprovalQueue } from './hitl.mjs';
import { wrapCustomAuditStoreProvider } from './http-utils.mjs';
import { QuotaCircuitBreaker as DefaultQuotaCircuitBreaker } from './quota.mjs';
import { createCollectorRequestHandler } from './routes.mjs';
import {
  APPROVAL_MODES,
  GOVERNANCE_PROFILES,
  LOOPBACK_HOSTS,
  collectorError,
} from './shared.mjs';

export function createStudioCollectorServer(
  {
    storageRoot,
    profile = 'solo',
    approvalMode,
    enforceQuota,
    enforceRetentionFloor,
    retentionDays,
    principals = [],
    authProvider = null,
    secretVaultProvider = null,
    auditStoreProvider = null,
    tenantQuotas = {},
    serviceName = 'skill-family-studio-collector',
    workspaceRoot = process.cwd(),
    clock = () => new Date().toISOString(),
    host = '127.0.0.1',
    port = 0,
  } = {},
  {
    TenantRbacAuthorizer = DefaultTenantRbacAuthorizer,
    QuotaCircuitBreaker = DefaultQuotaCircuitBreaker,
    HitlApprovalQueue = DefaultHitlApprovalQueue,
    exportIncidentToFb2Candidate = defaultExportIncidentToFb2Candidate,
  } = {},
) {
  if (typeof storageRoot !== 'string' || !storageRoot.trim()) {
    throw collectorError('INVALID_STORAGE_ROOT', 'createStudioCollectorServer 需要非空 storageRoot。', 500);
  }
  if (!GOVERNANCE_PROFILES.includes(profile)) {
    throw collectorError(
      'INVALID_GOVERNANCE_PROFILE',
      `profile 必须为 ${GOVERNANCE_PROFILES.join(' | ')} 之一（当前值：${String(profile)}）。`,
      500,
    );
  }
  if (typeof clock !== 'function') {
    throw collectorError('INVALID_CLOCK_PROVIDER', 'clock 必须为返回 ISO 时间戳的函数。', 500);
  }
  if (secretVaultProvider !== null && typeof secretVaultProvider?.resolvePrincipalDigest !== 'function') {
    throw collectorError(
      'INVALID_SECRET_VAULT_PROVIDER',
      'secretVaultProvider 必须实现 resolvePrincipalDigest(principalId) 接口。',
      500,
    );
  }

  const cleanHost = String(host || '127.0.0.1').trim().replace(/^\[|\]$/g, '');
  const effectiveApprovalMode =
    approvalMode ?? (profile === 'regulated' ? 'dual' : profile === 'team' ? 'self' : 'off');
  if (!APPROVAL_MODES.includes(effectiveApprovalMode)) {
    throw collectorError(
      'INVALID_APPROVAL_MODE',
      `approvalMode 必须为 ${APPROVAL_MODES.join(' | ')} 之一（当前值：${String(effectiveApprovalMode)}）。`,
      500,
    );
  }
  const effectiveEnforceQuota = enforceQuota ?? profile !== 'solo';
  const effectiveEnforceRetention = enforceRetentionFloor ?? profile === 'regulated';
  const effectiveRetentionDays =
    retentionDays ?? (profile === 'regulated' ? MIN_RETENTION_DAYS : profile === 'team' ? 90 : 30);

  assertValidRetentionDays(effectiveRetentionDays, { enforceDengbaoFloor: effectiveEnforceRetention });

  let authorizer = authProvider;
  if (authorizer !== null) {
    if (typeof authorizer?.authorize !== 'function') {
      throw collectorError('INVALID_AUTH_PROVIDER', 'authProvider 必须实现 authorize() 接口。', 500);
    }
  } else if (profile === 'solo' && (!Array.isArray(principals) || principals.length === 0)) {
    authorizer = new LoopbackSoloAuthProvider();
  } else {
    authorizer = new TenantRbacAuthorizer({ principals, secretVaultProvider });
  }

  const isUnauthenticatedMode = authorizer.summary?.authRequired === false;
  if (isUnauthenticatedMode) {
    if (profile !== 'solo') {
      throw collectorError(
        'AUTH_REQUIRED_FOR_PROFILE',
        `画像 ${profile} 禁止挂载免鉴权 authProvider（仅 solo 模式允许本机免鉴权）。`,
        500,
      );
    }
    if (!LOOPBACK_HOSTS.has(cleanHost.toLowerCase())) {
      throw collectorError(
        'SOLO_PROFILE_LOOPBACK_REQUIRED',
        `个人免鉴权模式（profile=solo）仅允许绑定本机回环地址（当前 host：${String(host)}）。`,
        500,
      );
    }
  }

  let ledger;
  if (auditStoreProvider !== null) {
    if (
      typeof auditStoreProvider?.appendAuditRecord !== 'function' ||
      typeof auditStoreProvider?.readRawEnvelopes !== 'function' ||
      typeof auditStoreProvider?.verifyRetentionIntegrity !== 'function'
    ) {
      throw collectorError(
        'INVALID_AUDIT_STORE_PROVIDER',
        'auditStoreProvider 必须实现 appendAuditRecord / readRawEnvelopes / verifyRetentionIntegrity 接口。',
        500,
      );
    }
    ledger = wrapCustomAuditStoreProvider(auditStoreProvider, effectiveRetentionDays, effectiveEnforceRetention);
  } else {
    ledger = new ComplianceAuditLedger({
      stateRoot: path.join(storageRoot, 'compliance-ledger'),
      retentionDays: effectiveRetentionDays,
      enforceRetentionFloor: effectiveEnforceRetention,
    });
  }

  const quotaBreaker = new QuotaCircuitBreaker({
    storageRoot: path.join(storageRoot, 'quota-state'),
    tenantQuotas,
    enforced: effectiveEnforceQuota,
  });
  const hitlQueue = new HitlApprovalQueue({
    stateRoot: path.join(storageRoot, 'hitl-state'),
    approvalMode: effectiveApprovalMode,
  });

  const providerSeams = Object.freeze({
    auth: authProvider ? 'custom-provider' : authorizer.summary?.kind || 'builtin',
    secretVault: secretVaultProvider ? 'custom-provider' : 'none',
    auditStore: auditStoreProvider ? 'custom-provider' : 'builtin-state-store',
  });

  const otelSpansByTenant = new Map();
  const ingestedStbReceipts = new Map();
  const incidents = new Map();
  let activeBoundPort = null;

  const handler = createCollectorRequestHandler({
    isUnauthenticatedMode,
    getActiveBoundPort: () => activeBoundPort,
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
  });

  const httpServer = createServer(handler);

  return {
    profile,
    approvalMode: effectiveApprovalMode,
    providerSeams,
    httpServer,
    ledger,
    authorizer,
    quotaBreaker,
    hitlQueue,
    async start() {
      await new Promise((resolveListen, rejectListen) => {
        httpServer.once('error', rejectListen);
        httpServer.listen(port, cleanHost, () => {
          httpServer.removeListener('error', rejectListen);
          resolveListen();
        });
      });
      const addr = httpServer.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      activeBoundPort = boundPort;
      const formattedHost = cleanHost.includes(':') ? `[${cleanHost}]` : cleanHost;
      return { host: cleanHost, port: boundPort, baseUrl: `http://${formattedHost}:${boundPort}` };
    },
    async close() {
      if (!httpServer.listening) return;
      await new Promise((resolveClose, rejectClose) => {
        httpServer.close(err => (err ? rejectClose(err) : resolveClose()));
      });
    },
  };
}
