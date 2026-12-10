// @feature STU007
// @scenario S-012
// @design design-studio-server-and-governance-v3
// OTel / SIEM 合规导出与等保留存账本统一薄门面出口。

import { buildDengbaoEvidenceMappingReport as buildDengbaoEvidenceMappingReportImpl } from './otel-siem-exporter/dengbao-report.mjs';
import { ComplianceAuditLedger as ComplianceAuditLedgerImpl } from './otel-siem-exporter/ledger.mjs';
import {
  exportAuditEventsToSiemNdjson as exportAuditEventsToSiemNdjsonImpl,
  exportStbToOtelSpans as exportStbToOtelSpansImpl,
} from './otel-siem-exporter/otel-and-siem.mjs';

export const MIN_RETENTION_DAYS = 180;

export {
  assertValidRetentionDays,
  evaluateRetentionPurgeEligibility,
  redactCompliancePayload,
} from './otel-siem-exporter/redaction-and-retention.mjs';

export class ComplianceAuditLedger extends ComplianceAuditLedgerImpl {}

export function exportStbToOtelSpans(stbBundle, options = {}) {
  return exportStbToOtelSpansImpl(stbBundle, options);
}

export function exportAuditEventsToSiemNdjson(records, options = {}) {
  return exportAuditEventsToSiemNdjsonImpl(records, options);
}

export function buildDengbaoEvidenceMappingReport(options = {}) {
  return buildDengbaoEvidenceMappingReportImpl(options);
}
