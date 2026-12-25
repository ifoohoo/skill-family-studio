// @requirement REQ-STUDIO-033
// @design design-studio-ui-architecture
// @spec SPEC-STUDIO-UI-UX-CLOSED-LOOP-PHASE1B-20261223
// 共享契约与基线门禁公开门面：保持全部对外命名导出兼容，具体实现按职责收口在子模块。

export {
  APPROVAL_REASON_MAX_UTF16_UNITS,
  APPROVAL_STUB_FIELDS,
  APPROVAL_STUB_REL_PATHS,
  OPTIONAL_APPROVAL_STUB_FIELDS,
  normalizeApprovalReason,
  BASELINE_FINAL_SIGNOFF_STUB_KIND,
  BASELINE_REL_PATH,
  CONTRACT_DIGEST_KEYS,
  CONTRACT_RELAXATION_STUB_KIND,
  DEFAULT_REPO_ROOT,
  DESIGN_DOC_REL_PATH,
  GATE_CODE_ROOT_FILES,
  GATE_EXTERNAL_CLI_ALLOWLIST,
  GATE_EXTERNAL_PKG_ALLOWLIST,
  GATE_PACKAGE_SCRIPT_KEYS,
  GATE_SFT_RUNNER_REL_PATH,
  GATE_SUT_LAUNCHER_REL_PATH,
  STUDIO_SUT_ENTRY,
  USABILITY_EXACT_VERSION,
  USABILITY_LOCKFILE_INTEGRITY,
  USABILITY_PROMPT_TEMPLATE_SHA256,
  USABILITY_SKILL_SHA256,
  NOT_APPLICABLE_VALUE,
  PROBE_TIER_EXECUTOR_MAP,
  VISUAL_SIGNOFF_DIAGNOSTICS_REL_PATH,
  VISUAL_VERIFY_INPUTS_REL_PATH,
  canonicalBaselineHash,
  canonicalJson,
  digestCanonical,
} from './ui-verify-contract/shared.mjs';

export {
  computeContractDigests,
  extractUiArchitectureBlock,
  isViewportMatchingTier,
  parseActiveProbeRules,
  parseDesignUiArchitectureContract,
  parseDesignUiArchitectureContract as parseDesignArchitectureContract,
  parseEntropyVariantRegistry,
  parseExemptions,
  parseUiCapacityContract,
  resolveActiveProbeRulesByExecutor,
  resolveProbeExecutor,
  resolveViewportTierBreakpoints,
} from './ui-verify-contract/parse.mjs';

export {
  computeGateCodeDigest,
  computeGateCodeDigestDetails,
  extractRelativeImportSpecifiers,
  normalizeRepoRealSync,
  resolveGateCodeClosure,
  staticAssertNoDynamicGateImports,
  stripJsComments,
  verifyUsabilityLockfileIntegrity,
} from './ui-verify-contract/gate-digest.mjs';

export {
  approvalStubAbsPath,
  buildCandidateBaselinePayload,
  computeVerifyInputsDigest,
  finalizeBaselineDocument,
  readApprovalStub,
  readUiVerifyApprovalsSummary,
  validateApprovalStub,
  validateBaselineDocument,
  validateContractDigests,
} from './ui-verify-contract/stubs-baseline.mjs';

export {
  classifyContractTightening,
  computeContractRelaxationDiff,
} from './ui-verify-contract/triage.mjs';

export { evaluateBaselineAndContractGate } from './ui-verify-contract/git-baseline.mjs';

export {
  createBaselineFinalSignoff,
  createContractRelaxationApproval,
  promoteUiVerifyBaseline,
} from './ui-verify-contract/promotion.mjs';
