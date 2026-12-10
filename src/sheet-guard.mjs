// @requirement REQ-STUDIO-011
// @requirement REQ-STUDIO-012
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-019
// @feature STU014
// @feature STU015
// @feature STU019
// @feature STU022
// @scenario S-019
// @scenario S-020
// @scenario S-024
// @scenario S-027

export {
  SHEET_GUARD_ERROR_CODES,
  SENSITIVE_HEADER_RE,
  buildDeterministicZipBuffer,
  buildSimpleXlsxBuffer,
} from './sheet-guard/core.mjs';

export {
  computeShannonEntropy,
  maskSensitiveLiterals,
  inspectPublicChatSensitivity,
  resolveNumericThresholdSpec,
  maskPublicCloudNumericLiterals,
  extractLiteralsAndNegations,
  verifyLiteralPreservation,
  resolveHumanizeProvider,
  runHumanizeRewriteWithGuard,
} from './sheet-guard/redaction.mjs';

export {
  inspectWorkbookSheets,
  scanSelectedSheetsSensitivity,
} from './sheet-guard/workbook-scan.mjs';

export {
  generateSyntheticWorkbookSurrogate,
  storePrivateSample,
  evaluateGroupedInvoiceBundle,
  exportSignoffAuditExcel,
} from './sheet-guard/surrogate-and-audit.mjs';

export {
  streamSheetPage,
} from './sheet-guard/sheet-pager.mjs';

export {
  redactAndStoreEvalCase,
  computeHumanOracleDigest,
  validateBlindEvalGate,
  runBlindEvalWithGate,
  parseCoordinateAnchor,
  pinSampleAsRegressionGate,
  unpinSampleFromRegressionGate,
} from './sheet-guard/eval-vault.mjs';
