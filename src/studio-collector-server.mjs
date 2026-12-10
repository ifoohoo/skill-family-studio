// @feature STU007
// @scenario S-012
// @design design-studio-server-and-governance-v3
// 治理采集与分级合规服务端入口门面（严格透传全部原有公开导出与静态语义契约）

export { APPROVAL_MODES, GOVERNANCE_PROFILES, ROLE_PERMISSIONS } from './studio-collector-server/shared.mjs';
export { LoopbackSoloAuthProvider } from './studio-collector-server/auth.mjs';

import { TenantRbacAuthorizer as BaseTenantRbacAuthorizer } from './studio-collector-server/auth.mjs';
import { exportIncidentToFb2Candidate as exportIncidentToFb2CandidateImpl } from './studio-collector-server/fb2-export.mjs';
import { HitlApprovalQueue as BaseHitlApprovalQueue } from './studio-collector-server/hitl.mjs';
import { QuotaCircuitBreaker as BaseQuotaCircuitBreaker } from './studio-collector-server/quota.mjs';
import { createStudioCollectorServer as createStudioCollectorServerImpl } from './studio-collector-server/server.mjs';

export class TenantRbacAuthorizer extends BaseTenantRbacAuthorizer {}

export const StaticTokenHashAuthProvider = TenantRbacAuthorizer;

export class QuotaCircuitBreaker extends BaseQuotaCircuitBreaker {}

export class HitlApprovalQueue extends BaseHitlApprovalQueue {}

export async function exportIncidentToFb2Candidate(options) {
  return exportIncidentToFb2CandidateImpl(options);
}

export function createStudioCollectorServer(options) {
  return createStudioCollectorServerImpl(options, {
    TenantRbacAuthorizer,
    QuotaCircuitBreaker,
    HitlApprovalQueue,
    exportIncidentToFb2Candidate,
  });
}
