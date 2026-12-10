// @feature STU007
// @scenario S-012
// @design design-studio-server-and-governance-v3
// 零明文令牌多租户 RBAC 鉴权与本机个人回环免鉴权提供器

import { createHash, timingSafeEqual } from 'node:crypto';
import { HEX64_RE, ROLE_PERMISSIONS, SAFE_ID_RE, collectorError } from './shared.mjs';

export class LoopbackSoloAuthProvider {
  #principalId;
  #tenantId;

  constructor({ principalId = 'local-solo-owner', tenantId = 'local' } = {}) {
    this.#principalId = principalId;
    this.#tenantId = tenantId;
  }

  get summary() {
    return {
      kind: 'loopback-solo',
      principalCount: 1,
      zeroPlaintextTokens: true,
      authRequired: false,
      tenants: [this.#tenantId],
    };
  }

  authorize({ targetTenantId = null } = {}) {
    return {
      ok: true,
      statusCode: 200,
      code: 'SOLO_LOOPBACK_AUTHORIZED',
      principal: {
        principalId: this.#principalId,
        tenantId: targetTenantId || this.#tenantId,
        roles: Object.freeze(['tenant_admin', 'operator', 'approver', 'auditor']),
      },
    };
  }
}

export class TenantRbacAuthorizer {
  #principals = [];
  #secretVaultProvider = null;
  #hasVaultPrincipals = false;

  constructor({ principals = [], secretVaultProvider = null } = {}) {
    if (secretVaultProvider !== null && typeof secretVaultProvider?.resolvePrincipalDigest !== 'function') {
      throw collectorError('INVALID_SECRET_VAULT_PROVIDER', 'secretVaultProvider 必须实现 resolvePrincipalDigest(principalId)。', 500);
    }
    this.#secretVaultProvider = secretVaultProvider;
    if (!Array.isArray(principals) || principals.length === 0) {
      throw collectorError('RBAC_PRINCIPALS_REQUIRED', 'TenantRbacAuthorizer 至少需要配置一个身份主体。', 500);
    }
    const seenIds = new Set();
    for (const raw of principals) {
      if (!raw || typeof raw !== 'object') {
        throw collectorError('INVALID_PRINCIPAL_CONFIG', '身份主体配置必须为对象。', 500);
      }
      if ('token' in raw || 'secret' in raw || 'apiKey' in raw || 'password' in raw) {
        throw collectorError(
          'PLAINTEXT_SECRET_FORBIDDEN',
          `主体 ${String(raw.principalId || 'unknown')} 含有明文凭据字段，服务端仅允许配置 64 位 SHA-256 tokenSha256 或挂载 secretVaultProvider。`,
          500,
        );
      }
      const principalId = String(raw.principalId || '').trim();
      const tenantId = String(raw.tenantId || '').trim();
      if (!SAFE_ID_RE.test(principalId) || !SAFE_ID_RE.test(tenantId)) {
        throw collectorError('INVALID_PRINCIPAL_IDENTITY', 'principalId 与 tenantId 必须为合法安全标识符。', 500);
      }
      if (seenIds.has(principalId)) {
        throw collectorError('DUPLICATE_PRINCIPAL_ID', `重复的 principalId：${principalId}`, 500);
      }
      let digestBuf = null;
      if (raw.tokenSha256 !== undefined) {
        const cleanHex = String(raw.tokenSha256 || '').trim();
        if (!HEX64_RE.test(cleanHex)) {
          throw collectorError(
            'PLAINTEXT_SECRET_FORBIDDEN',
            `主体 ${principalId} 的 tokenSha256 必须为 64 位小写十六进制 SHA-256 摘要。`,
            500,
          );
        }
        digestBuf = Buffer.from(cleanHex, 'hex');
      } else if (this.#secretVaultProvider) {
        this.#hasVaultPrincipals = true;
      } else {
        throw collectorError(
          'PLAINTEXT_SECRET_FORBIDDEN',
          `主体 ${principalId} 未提供 64 位小写十六进制 tokenSha256 且未挂载 secretVaultProvider。`,
          500,
        );
      }
      if (!Array.isArray(raw.roles) || raw.roles.length === 0) {
        throw collectorError('INVALID_PRINCIPAL_ROLES', `主体 ${principalId} 必须声明至少一个角色。`, 500);
      }
      const permSet = new Set();
      const roles = [];
      for (const r of raw.roles) {
        const roleName = String(r || '').trim();
        const rolePerms = ROLE_PERMISSIONS[roleName];
        if (!rolePerms) {
          throw collectorError('UNKNOWN_RBAC_ROLE', `主体 ${principalId} 包含未知角色：${roleName}`, 500);
        }
        roles.push(roleName);
        for (const p of rolePerms) permSet.add(p);
      }
      seenIds.add(principalId);
      this.#principals.push({
        principalId,
        tenantId,
        roles: Object.freeze(roles),
        permissions: permSet,
        digestBuf,
      });
    }
  }

  get summary() {
    return {
      kind: this.#secretVaultProvider ? 'vault-backed-rbac' : 'static-token-hash-rbac',
      authRequired: true,
      principalCount: this.#principals.length,
      zeroPlaintextTokens: true,
      tenants: [...new Set(this.#principals.map(p => p.tenantId))].sort(),
    };
  }

  #finalizeMatch(matched, requiredPermission, targetTenantId) {
    if (!matched) {
      return {
        ok: false,
        statusCode: 401,
        code: 'AUTH_TOKEN_INVALID',
        principalId: 'anonymous',
        tenantId: targetTenantId || 'unknown',
        reason: 'Bearer 令牌未匹配任何已授权主体。',
      };
    }
    if (targetTenantId && matched.tenantId !== targetTenantId) {
      return {
        ok: false,
        statusCode: 403,
        code: 'RBAC_TENANT_ISOLATION_DENIED',
        principalId: matched.principalId,
        tenantId: matched.tenantId,
        reason: `主体 ${matched.principalId}（租户 ${matched.tenantId}）无权访问目标租户 ${targetTenantId}。`,
      };
    }
    if (requiredPermission && !matched.permissions.has(requiredPermission)) {
      return {
        ok: false,
        statusCode: 403,
        code: 'RBAC_PERMISSION_DENIED',
        principalId: matched.principalId,
        tenantId: matched.tenantId,
        reason: `主体 ${matched.principalId} 缺少所需权限 ${requiredPermission}。`,
      };
    }
    return {
      ok: true,
      statusCode: 200,
      code: 'AUTHORIZED',
      principal: {
        principalId: matched.principalId,
        tenantId: matched.tenantId,
        roles: matched.roles,
      },
    };
  }

  authorize({ authorizationHeader, requiredPermission, targetTenantId = null } = {}) {
    const rawHeader = typeof authorizationHeader === 'string' ? authorizationHeader.trim() : '';
    const m = /^Bearer\s+(\S+)$/i.exec(rawHeader);
    if (!m || !m[1]) {
      return {
        ok: false,
        statusCode: 401,
        code: 'AUTH_BEARER_TOKEN_MISSING',
        principalId: 'anonymous',
        tenantId: targetTenantId || 'unknown',
        reason: '缺少有效的 Authorization: Bearer 令牌。',
      };
    }

    const candidateBuf = createHash('sha256').update(m[1], 'utf8').digest();
    if (!this.#hasVaultPrincipals) {
      let matched = null;
      for (const entry of this.#principals) {
        if (entry.digestBuf && timingSafeEqual(candidateBuf, entry.digestBuf)) {
          matched = entry;
        }
      }
      return this.#finalizeMatch(matched, requiredPermission, targetTenantId);
    }

    return (async () => {
      let matched = null;
      for (const entry of this.#principals) {
        let targetBuf = entry.digestBuf;
        if (!targetBuf && this.#secretVaultProvider) {
          const resolved = await this.#secretVaultProvider.resolvePrincipalDigest(entry.principalId);
          const cleanHex = String(resolved || '').trim();
          if (HEX64_RE.test(cleanHex)) {
            targetBuf = Buffer.from(cleanHex, 'hex');
          }
        }
        if (targetBuf && timingSafeEqual(candidateBuf, targetBuf)) {
          matched = entry;
        }
      }
      return this.#finalizeMatch(matched, requiredPermission, targetTenantId);
    })();
  }
}

export const StaticTokenHashAuthProvider = TenantRbacAuthorizer;
