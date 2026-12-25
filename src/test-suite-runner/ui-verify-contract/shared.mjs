// @requirement REQ-STUDIO-033
// @design design-studio-ui-architecture
// @spec SPEC-STUDIO-UI-UX-CLOSED-LOOP-PHASE1B-20261223
// 共享常量、规范化 JSON / SHA-256 与门禁错误原语。

import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(MODULE_DIR, '../../../../..');

export const DESIGN_DOC_REL_PATH = 'artifacts/design/design-studio-ui-architecture.md';
export const BASELINE_REL_PATH = 'artifacts/baselines/studio-ui-verify-baseline.json';
export const VISUAL_VERIFY_INPUTS_REL_PATH = '.runs/release-testing/visual-verify-inputs.json';
export const VISUAL_SIGNOFF_DIAGNOSTICS_REL_PATH = '.runs/release-testing/visual-signoff-diagnostics.json';

export const CONTRACT_RELAXATION_STUB_KIND = 'contract-relaxation-approval';
export const BASELINE_FINAL_SIGNOFF_STUB_KIND = 'baseline-final-signoff';
export const APPROVAL_STUB_REL_PATHS = Object.freeze({
  [CONTRACT_RELAXATION_STUB_KIND]: 'reviews/contract-relaxation-approvals.json',
  [BASELINE_FINAL_SIGNOFF_STUB_KIND]: 'reviews/baseline-final-signoffs.json',
});

export const CONTRACT_DIGEST_KEYS = Object.freeze([
  'entropyVariantRegistryDigest',
  'capacityContractDigest',
  'exemptionsDigest',
  'activeProbeRulesDigest',
]);

export const GATE_CODE_ROOT_FILES = Object.freeze([
  'packages/skill-family-studio/src/test-suite-runner/ui-verify-contract.mjs',
  'packages/skill-family-studio/src/test-suite-runner/visual-signoff-diagnostics.mjs',
  'packages/skill-family-studio/src/test-suite-runner/three-track-probe.mjs',
  'scripts/run-visual-signoff.mjs',
  'scripts/visual-dom-scanner.mjs',
  'scripts/visual-signoff-states.mjs',
]);

export const STUDIO_SUT_ENTRY = 'packages/skill-family-studio/bin/skill-family-studio.mjs';
export const GATE_EXTERNAL_CLI_ALLOWLIST = Object.freeze(['git']);
export const GATE_EXTERNAL_PKG_ALLOWLIST = Object.freeze([
  'playwright',
  'pngjs',
  'pixelmatch',
  'axe-core',
  'skill-family-harness-node',
  'skill-family-usability',
]);
export const GATE_SUT_LAUNCHER_REL_PATH = 'scripts/visual-signoff-fixtures.mjs';
export const GATE_SFT_RUNNER_REL_PATH = 'scripts/run-visual-signoff.mjs';

// R4：skill-family-usability@0.1.2 精确版本、锁文件 integrity 与固定协议身份指纹。
export const USABILITY_EXACT_VERSION = '0.1.2';
export const USABILITY_LOCKFILE_INTEGRITY = 'sha512-MJpDpFY0x35oIavhvjnu/0m5TOum3xir+IcrS5oGxlCrKEjU9zSNUXUX5SHBFiN2dN+Oe6NLKsbtkqiod9PKkg==';
export const USABILITY_SKILL_SHA256 = '56067ef87c28477c79189e324798c4ef2e2367e721a4bae12aeb227de7671330';
export const USABILITY_PROMPT_TEMPLATE_SHA256 = '09ba5de67e8866e8ea732f952e95a9d410d67f982e72c042b1d4ae2a7da9e95b';

export const GATE_PACKAGE_SCRIPT_KEYS = Object.freeze(['check', 'test:visual-signoff']);

export const APPROVAL_STUB_FIELDS = Object.freeze([
  'kind',
  'headBaselineDigest',
  'candidateBaselineSignoffDigest',
  'designSourceSha256',
  'gateCodeDigest',
  'contractDigests',
  'relaxationDiffDigest',
  'verifyInputsDigest',
  'approvedAt',
  'csrfNonceId',
]);
export const OPTIONAL_APPROVAL_STUB_FIELDS = Object.freeze(['reason']);
export const APPROVAL_REASON_MAX_UTF16_UNITS = 500;

export function normalizeApprovalReason(rawReason) {
  if (rawReason === undefined || rawReason === null) {
    return { ok: true, present: false, reason: null, code: null };
  }
  if (typeof rawReason !== 'string') {
    return { ok: false, present: false, reason: null, code: 'approval_reason_invalid_type' };
  }
  const normalized = rawReason.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (normalized.includes('\n')) {
    return { ok: false, present: false, reason: null, code: 'approval_reason_multiline' };
  }
  const trimmed = normalized.trim();
  if (trimmed.length === 0) {
    return { ok: true, present: false, reason: null, code: null };
  }
  if (trimmed.length > APPROVAL_REASON_MAX_UTF16_UNITS) {
    return { ok: false, present: false, reason: null, code: 'approval_reason_too_long' };
  }
  return { ok: true, present: true, reason: normalized, code: null };
}

export const PROBE_TIER_EXECUTOR_MAP = Object.freeze({
  'dom-scanner-legacy': 'dom-scanner',
  'L1-generic-candidate': 'dom-scanner',
  'contract-bound': 'dom-scanner',
  'L2-project': 'dom-scanner',
  'a11y-dom': 'dom-scanner',
  'a11y-axe': 'axe',
  'a11y-e2e': 'e2e',
  'a11y-screen-reader': 'e2e',
});
const HEX64_RE = /^[a-f0-9]{64}$/i;
export const NOT_APPLICABLE = 'not-applicable';
export const BOOTSTRAP_MARKER = 'bootstrap';

export const CAPACITY_REQUIRED_FIELDS = Object.freeze([
  'regionId',
  'selector',
  'activeInStates',
  'viewportTier',
  'slotTopology',
  'cardinality',
  'textEntropy',
  'richMedia',
  'scrollAxis',
]);
export const CAPACITY_VIEWPORT_TIERS = new Set(['all', 'desktop-only', 'desktop-rail-visible']);
export const CAPACITY_ALLOWED_FIELDS = new Set(CAPACITY_REQUIRED_FIELDS);
export const EXEMPTION_REQUIRED_FIELDS = Object.freeze([
  'exemptionId',
  'ruleId',
  'regionId',
  'reason',
  'designClauseRef',
  'reviewRef',
]);
export const PROBE_STATUSES = new Set(['active', 'deferred', 'retired']);
export const PIXEL_LITERAL_RE = /\b\d+px\b/i;
export class GateError extends Error {
  constructor(code, message, { statusCode = 409, failures = null } = {}) {
    super(message);
    this.name = 'GateError';
    this.code = code;
    this.statusCode = statusCode;
    this.failures = failures || [code];
  }
}

export function throwGate(code, message, { statusCode = 409, failures = null } = {}) {
  throw new GateError(code, message, { statusCode, failures });
}

export function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function normalizeHex(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function isHex64(value) {
  return typeof value === 'string' && HEX64_RE.test(value.trim());
}

export function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function canonicalizeValue(value) {
  if (Array.isArray(value)) {
    return value.map(item => (item === undefined ? null : canonicalizeValue(item)));
  }
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue;
      out[key] = canonicalizeValue(value[key]);
    }
    return out;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new Error('规范化 JSON 不支持非有限数值。');
  }
  return value;
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalizeValue(value));
}

export function digestCanonical(value) {
  return sha256Hex(canonicalJson(value));
}

export function canonicalBaselineHash(payload) {
  if (!isPlainObject(payload)) throw new Error('基线载荷必须为普通对象。');
  const stripped = { ...payload };
  delete stripped.baselineSignoffDigest;
  return digestCanonical(stripped);
}

export const NOT_APPLICABLE_VALUE = NOT_APPLICABLE;

export const CORE_DESKTOP_ROUTES = [
  'dialogue',
  'requirements',
  'graph',
  'orchestration',
  'tests',
  'release',
  'guide',
];

export const EXTENDED_DESKTOP_STATES = [
  'lifecycle',
  'dialogue-unconfigured',
  'dialogue-tool-profiles',
  'dialogue-tool-code-backfill',
  'dialogue-tool-sop-reverse',
  'dialogue-sheet-guard',
  'dialogue-tool-handoff',
  'requirements-slices',
  'requirements-review',
  'requirements-drawer-downstream',
  'orchestration-runtime',
  'tests-sample-trial',
  'modal-template-wizard',
  'drawer-ui-packs',
  'popover-env-desktop',
  'role-colleague-readonly',
  'onboarding-first-run',
  'preentry-missing-plugins',
  'tests-profile',
  'release-profile',
  'release-unconfigured',
  'role-colleague-profile',
  'drawer-exec-stream',
  'topbar-repo-switcher',
  'topbar-overflow-menu',
  'topbar-health-blocker',
  'collab-rail-open',
  'collab-rail-collapsed',
  'mobile-chat-dock',
  'mobile-chat-drawer',
];

export const COMPANION_ROUTES = [
  'embed-companion',
  'embed-env-popover',
];

export const VISUAL_SIGNOFF_STATES = [
  ...CORE_DESKTOP_ROUTES,
  ...EXTENDED_DESKTOP_STATES,
  ...COMPANION_ROUTES,
];
