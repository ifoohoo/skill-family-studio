// @requirement REQ-STUDIO-040
// @spec SPEC-STUDIO-20261225
// CHG-V019-03：五阶段端到端闭环受控人工签收证据校验与护栏默认模式切换核验。

import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';

export const FULL_FLOW_SIGNOFF_SCHEMA_VERSION = 'studio.full-flow-signoff@1';
export const FULL_FLOW_SIGNOFF_VERSION = '0.19.0';
export const FULL_FLOW_SIGNATURE_PREFIX = 'studio-human-signoff-v1:';
export const FULL_FLOW_SIGNOFF_REL_PATH = 'artifacts/reviews/STUDIO-v0.19.0-FULL-FLOW-SIGNOFF.json';

export const FULL_FLOW_STAGES = Object.freeze([
  'stage1',
  'stage2',
  'stage3',
  'stage4',
  'stage5',
]);

export const FULL_FLOW_STAGE_LABELS = Object.freeze({
  stage1: '阶段①构想与对话',
  stage2: '阶段②方案设计与需求规格',
  stage3: '阶段③开发与任务',
  stage4: '阶段④测试与验证',
  stage5: '阶段⑤试用与发布',
});

const REQUIRED_SIGNOFF_FIELDS = Object.freeze([
  'schemaVersion',
  'signoffId',
  'repoId',
  'version',
  'reviewer',
  'signedAt',
  'sourceCommit',
  'stagesPassed',
  'allPassed',
  'stageMapping',
  'signature',
]);

const DIGEST_PAYLOAD_FIELDS = Object.freeze([
  'schemaVersion',
  'signoffId',
  'repoId',
  'version',
  'reviewer',
  'signedAt',
  'sourceCommit',
  'allPassed',
  'stagesPassed',
  'stageMapping',
]);

const PLACEHOLDER_TOKEN_RE = /(?:^|[^a-z0-9])(?:todo|placeholder|unsigned)(?:[^a-z0-9]|$)/i;
const ZERO_ONLY_RE = /^[0\s\-:._]+$/;
const ISO_UTC_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;
const HEX40_RE = /^[0-9a-fA-F]{40}$/;
const SIGNATURE_RE = /^studio-human-signoff-v1:[0-9a-f]{64}$/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function canonicalizeValue(value) {
  if (Array.isArray(value)) return value.map(item => canonicalizeValue(item));
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue;
      out[key] = canonicalizeValue(value[key]);
    }
    return out;
  }
  return value;
}

export function canonicalSignoffJson(value) {
  return JSON.stringify(canonicalizeValue(value));
}

export function isPlaceholderOrZeroValue(value, seen = new Set()) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return false;
    if (PLACEHOLDER_TOKEN_RE.test(trimmed)) return true;
    if (ZERO_ONLY_RE.test(trimmed) && trimmed.includes('0')) return true;
    return false;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return false;
    seen.add(value);
    const hit = value.some(item => isPlaceholderOrZeroValue(item, seen));
    seen.delete(value);
    return hit;
  }
  if (isPlainObject(value)) {
    if (seen.has(value)) return false;
    seen.add(value);
    const hit = Object.values(value).some(item => isPlaceholderOrZeroValue(item, seen));
    seen.delete(value);
    return hit;
  }
  return false;
}

export function isValidIsoUtcTimestamp(value) {
  if (typeof value !== 'string') return false;
  const m = ISO_UTC_RE.exec(value);
  if (!m) return false;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  const ms = Date.UTC(year, month - 1, day, hour, minute, second);
  if (!Number.isFinite(ms)) return false;
  const dt = new Date(ms);
  return dt.getUTCFullYear() === year
    && dt.getUTCMonth() === month - 1
    && dt.getUTCDate() === day
    && dt.getUTCHours() === hour
    && dt.getUTCMinutes() === minute
    && dt.getUTCSeconds() === second;
}

export function buildFullFlowSignoffPayload(signoff) {
  const source = isPlainObject(signoff) ? signoff : {};
  const payload = {};
  for (const field of DIGEST_PAYLOAD_FIELDS) {
    payload[field] = source[field];
  }
  return payload;
}

export function computeFullFlowSignoffDigest(signoff) {
  const payload = buildFullFlowSignoffPayload(signoff);
  return createHash('sha256').update(canonicalSignoffJson(payload), 'utf8').digest('hex');
}

export function computeFullFlowSignoffSignature(signoff) {
  return `${FULL_FLOW_SIGNATURE_PREFIX}${computeFullFlowSignoffDigest(signoff)}`;
}

function stageKeysOf(value) {
  if (!isPlainObject(value)) return null;
  return Object.keys(value);
}

function validateStagesPassed(stagesPassed, failures) {
  if (Array.isArray(stagesPassed)) {
    if (stagesPassed.length !== FULL_FLOW_STAGES.length) {
      failures.push('stages_passed_length_invalid');
    }
    for (let i = 0; i < FULL_FLOW_STAGES.length; i += 1) {
      if (stagesPassed[i] !== FULL_FLOW_STAGES[i]) {
        failures.push(`stages_passed_entry_invalid:${i}`);
        break;
      }
    }
    for (const item of stagesPassed) {
      if (typeof item !== 'string' || !FULL_FLOW_STAGES.includes(item)) {
        failures.push(`stages_passed_unknown_stage:${String(item)}`);
      }
    }
    const set = new Set(stagesPassed);
    if (set.size !== stagesPassed.length) failures.push('stages_passed_duplicate_stage');
    if (!FULL_FLOW_STAGES.every(stage => set.has(stage))) failures.push('stages_passed_incomplete');
    return;
  }
  if (isPlainObject(stagesPassed)) {
    const keys = Object.keys(stagesPassed);
    for (const key of keys) {
      if (!FULL_FLOW_STAGES.includes(key)) failures.push(`stages_passed_unknown_stage:${key}`);
    }
    for (const stage of FULL_FLOW_STAGES) {
      if (!Object.hasOwn(stagesPassed, stage)) {
        failures.push(`stages_passed_missing_stage:${stage}`);
        continue;
      }
      const value = stagesPassed[stage];
      const passed = value === true || (isPlainObject(value) && value.passed === true);
      if (!passed) failures.push(`stages_passed_stage_not_passed:${stage}`);
    }
    if (keys.length !== FULL_FLOW_STAGES.length) failures.push('stages_passed_keys_invalid');
    return;
  }
  failures.push('stages_passed_invalid');
}

function hasNonEmptySteps(value) {
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) {
    return value.length > 0 && value.every(item => {
      if (typeof item === 'string') return item.trim().length > 0;
      if (isPlainObject(item)) return Object.values(item).some(inner => typeof inner === 'string' && inner.trim().length > 0);
      return false;
    });
  }
  if (isPlainObject(value)) {
    return Object.values(value).some(inner => typeof inner === 'string' && inner.trim().length > 0);
  }
  return false;
}

function extractStageLabel(entry) {
  for (const key of ['label', 'stageLabel', 'title', 'name', 'labelZh', 'stageName']) {
    const value = entry?.[key];
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return '';
}

function extractStageSteps(entry) {
  for (const key of [
    'steps', 'step', 'gate', 'gates', 'gateSteps', 'gate_steps', 'execution', 'executionSteps',
    'executed', 'actualSteps', 'evidence', 'evidenceSteps', 'actions', 'checks', 'summary', 'description',
  ]) {
    if (Object.hasOwn(entry || {}, key) && hasNonEmptySteps(entry[key])) return entry[key];
  }
  return null;
}

function validateStageMapping(stageMapping, failures) {
  if (!isPlainObject(stageMapping)) {
    failures.push('stage_mapping_invalid');
    return;
  }
  const keys = stageKeysOf(stageMapping);
  for (const key of keys) {
    if (!FULL_FLOW_STAGES.includes(key)) failures.push(`stage_mapping_unknown_stage:${key}`);
  }
  for (const stage of FULL_FLOW_STAGES) {
    if (!Object.hasOwn(stageMapping, stage)) {
      failures.push(`stage_mapping_missing_stage:${stage}`);
      continue;
    }
    const entry = stageMapping[stage];
    if (!isPlainObject(entry)) {
      failures.push(`stage_mapping_entry_invalid:${stage}`);
      continue;
    }
    if (entry.passed !== true) failures.push(`stage_mapping_not_passed:${stage}`);
    const label = extractStageLabel(entry);
    if (!label) failures.push(`stage_mapping_label_missing:${stage}`);
    const steps = extractStageSteps(entry);
    if (!steps) failures.push(`stage_mapping_steps_missing:${stage}`);
  }
  if (keys.length !== FULL_FLOW_STAGES.length) failures.push('stage_mapping_keys_invalid');
}

export function validateStudioFullFlowSignoff(signoff, {
  expectedRepoId = null,
  expectedVersion = FULL_FLOW_SIGNOFF_VERSION,
} = {}) {
  const failures = [];
  if (!isPlainObject(signoff)) {
    return {
      ok: false,
      valid: false,
      failures: ['signoff_not_object'],
      signoff: null,
      digest: null,
      expectedSignature: null,
    };
  }
  for (const field of REQUIRED_SIGNOFF_FIELDS) {
    if (!Object.hasOwn(signoff, field)) failures.push(`signoff_missing_field:${field}`);
  }
  if (isPlaceholderOrZeroValue(signoff)) failures.push('signoff_placeholder_or_zero_value');

  if (signoff.schemaVersion !== FULL_FLOW_SIGNOFF_SCHEMA_VERSION) failures.push('signoff_schema_version_invalid');
  if (signoff.version !== FULL_FLOW_SIGNOFF_VERSION || signoff.version !== expectedVersion) {
    failures.push('signoff_version_invalid');
  }
  if (typeof signoff.signoffId !== 'string' || !signoff.signoffId.trim()) {
    failures.push('signoff_id_invalid');
  }
  if (typeof signoff.repoId !== 'string' || !signoff.repoId.trim()) {
    failures.push('signoff_repo_id_invalid');
  } else if (expectedRepoId && signoff.repoId !== expectedRepoId) {
    failures.push('signoff_repo_id_mismatch');
  }
  if (typeof signoff.reviewer !== 'string' || !signoff.reviewer.trim()) {
    failures.push('signoff_reviewer_invalid');
  }
  if (!isValidIsoUtcTimestamp(signoff.signedAt)) failures.push('signoff_signed_at_invalid');
  if (typeof signoff.sourceCommit !== 'string' || !HEX40_RE.test(signoff.sourceCommit.trim())) {
    failures.push('signoff_source_commit_invalid');
  } else if (/^0{40}$/.test(signoff.sourceCommit.trim())) {
    failures.push('signoff_source_commit_placeholder');
  }
  if (signoff.allPassed !== true) failures.push('signoff_all_passed_not_true');
  validateStagesPassed(signoff.stagesPassed, failures);
  validateStageMapping(signoff.stageMapping, failures);

  const digest = computeFullFlowSignoffDigest(signoff);
  const expectedSignature = `${FULL_FLOW_SIGNATURE_PREFIX}${digest}`;
  if (typeof signoff.signature !== 'string' || !SIGNATURE_RE.test(signoff.signature)) {
    failures.push('signoff_signature_format_invalid');
  } else if (/^studio-human-signoff-v1:0{64}$/.test(signoff.signature)) {
    failures.push('signoff_signature_placeholder');
  } else if (signoff.signature !== expectedSignature) {
    failures.push('signoff_signature_digest_mismatch');
  }
  const uniqueFailures = [...new Set(failures)];
  return {
    ok: uniqueFailures.length === 0,
    valid: uniqueFailures.length === 0,
    failures: uniqueFailures,
    signoff,
    digest,
    expectedSignature,
  };
}

export const validateFullFlowSignoff = validateStudioFullFlowSignoff;

export function readFullFlowSignoffFileSync(filePath, options = {}) {
  const target = String(filePath ?? '').trim();
  if (!target) {
    return {
      ok: false,
      valid: false,
      exists: false,
      failures: ['signoff_file_missing'],
      signoff: null,
      digest: null,
      expectedSignature: null,
    };
  }
  let st;
  try {
    st = lstatSync(target);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return {
        ok: false,
        valid: false,
        exists: false,
        failures: ['signoff_file_missing'],
        signoff: null,
        digest: null,
        expectedSignature: null,
      };
    }
    return {
      ok: false,
      valid: false,
      exists: false,
      failures: ['signoff_file_unreadable'],
      signoff: null,
      digest: null,
      expectedSignature: null,
    };
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    return {
      ok: false,
      valid: false,
      exists: true,
      failures: ['signoff_file_unsafe'],
      signoff: null,
      digest: null,
      expectedSignature: null,
    };
  }
  let raw;
  try {
    raw = readFileSync(target, 'utf8');
  } catch {
    return {
      ok: false,
      valid: false,
      exists: true,
      failures: ['signoff_file_unreadable'],
      signoff: null,
      digest: null,
      expectedSignature: null,
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      valid: false,
      exists: true,
      failures: ['signoff_invalid_json'],
      signoff: null,
      digest: null,
      expectedSignature: null,
    };
  }
  const validation = validateStudioFullFlowSignoff(parsed, options);
  return { exists: true, ...validation };
}

export const verifyFullFlowSignoffFileSync = readFullFlowSignoffFileSync;

export function verifyFullFlowSignoffForSwitch({
  signoffPath = null,
  signoff = null,
  explicitMode = null,
  expectedRepoId = null,
  expectedVersion = FULL_FLOW_SIGNOFF_VERSION,
} = {}) {
  let validation;
  if (signoff && typeof signoff === 'object') {
    const parsedValidation = validateStudioFullFlowSignoff(signoff, { expectedRepoId, expectedVersion });
    validation = { exists: true, ...parsedValidation };
  } else if (signoffPath) {
    validation = readFullFlowSignoffFileSync(signoffPath, { expectedRepoId, expectedVersion });
  } else {
    validation = {
      ok: false,
      valid: false,
      exists: false,
      failures: ['signoff_file_missing'],
      signoff: null,
      digest: null,
      expectedSignature: null,
    };
  }
  const configuredObserve = explicitMode === 'observe';
  const valid = validation.ok === true;
  const mode = configuredObserve ? 'observe' : (valid ? 'enforce' : 'observe');
  return {
    ...validation,
    mode,
    switched: !configuredObserve && valid,
    explicitMode: configuredObserve ? 'observe' : (explicitMode === 'enforce' ? 'enforce' : null),
  };
}

export function resolveGuardSwitchMode(options = {}) {
  return verifyFullFlowSignoffForSwitch(options).mode;
}

export const resolveGuardDefaultModeWithSignoff = resolveGuardSwitchMode;
export const resolveGuardDefaultModeFromSignoff = resolveGuardSwitchMode;
export const resolveGuardModeFromFullFlowSignoff = resolveGuardSwitchMode;
export const verifyFullFlowSignoff = verifyFullFlowSignoffForSwitch;
export const verifyFullFlowSignoffFile = readFullFlowSignoffFileSync;
export const validateFullFlowSignoffFile = readFullFlowSignoffFileSync;
export const FULL_FLOW_SIGNOFF_DEFAULT_PATH = FULL_FLOW_SIGNOFF_REL_PATH;
