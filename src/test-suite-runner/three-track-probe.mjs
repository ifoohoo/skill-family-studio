// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-027
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 阶段 ④ 三轨验证探针与仓外复核结论持久化：基于内容 SHA-256 防假绿，严守非 Web / 非技能族零污染与受审仓零写入

import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { mkdir, readFile, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { writeFileAtomic } from 'skill-family-harness-node';
import {
  DEFAULT_VISUAL_CRITIQUE_SELECTION_POLICY,
  VISUAL_CRITIQUE_KIND,
  VISUAL_CRITIQUE_PACKAGE_NAME,
  VISUAL_CRITIQUE_SCHEMA_VERSION,
  VISUAL_CRITIQUE_SKILL_ID,
  buildVisualCritiqueMethodIdentity,
  canonicalJson,
  evaluateCritiqueGate,
  resolveVisualCritiqueSkillPath,
  selectCritiqueFrames,
  sha256Prefixed,
} from 'skill-family-usability';
import { computePathDigest, readJsonSafeNoFollow } from './shared.mjs';
import { visualFrameManifestDigest } from './visual-signoff-diagnostics.mjs';
import {
  DESIGN_DOC_REL_PATH,
  USABILITY_EXACT_VERSION,
  USABILITY_PROMPT_TEMPLATE_SHA256,
  USABILITY_SKILL_SHA256,
  VISUAL_VERIFY_INPUTS_REL_PATH,
  computeVerifyInputsDigest,
  parseDesignUiArchitectureContract,
  readUiVerifyApprovalsSummary,
} from './ui-verify-contract.mjs';
import {
  inspectVisualSignoffEvidence,
  computeUiSourceContentDigest,
  hasExplicitWebVerifyContract,
  isStudioSelfUiRepo,
  readBaselineFrameHashesSync,
  readVisualEvidenceJson,
  scanPngFilesDigest,
  toCritiqueSelectionFrames,
  VISUAL_SIGNOFF_LATEST_ATTEMPT_REL,
  VISUAL_SIGNOFF_STABLE_DIAGNOSTICS_REL,
  VISUAL_SIGNOFF_STABLE_RECEIPT_REL,
} from './visual-signoff-evidence.mjs';

export { computeUiSourceContentDigest, hasExplicitWebVerifyContract, scanPngFilesDigest };

export const STUDIO_UI_SOURCE_PATHS = Object.freeze([
  'packages/skill-family-studio/src/ui',
  'packages/skill-family-studio/src/i18n.mjs',
  'packages/skill-family-studio/src/i18n',
  'packages/skill-family-studio/src/locales',
  'packages/skill-family-studio/src/human-semantic-summary.mjs',
  'packages/skill-family-studio/src/human-semantic-summary',
]);

// 设计（design-studio-ui-architecture §四 / design-studio-v0130-ui-principles 门禁 3）强制：
// track2 必须走独立认知盲测技能 skill-family-usability-blindwalk，track3 必须走
// skill-family-usability-visual-critique（skill-family-usability@0.1.2）视觉秩序独立评审。
export const THREE_TRACK_ALLOWED_HOST_IDS = new Set(['kimi-code', 'antigravity']);
const THREE_TRACK_DEFAULT_HOST_ID = 'kimi-code';

export const THREE_TRACK_REVIEW_SKILLS = Object.freeze({
  track2: Object.freeze({ id: 'skill-family-usability-blindwalk' }),
  track3: Object.freeze({
    id: 'skill-family-usability-visual-critique',
    packageName: VISUAL_CRITIQUE_PACKAGE_NAME,
    exactVersion: USABILITY_EXACT_VERSION,
  }),
});

function resolveInstalledSkillPath(skillId) {
  const configuredDir = typeof process.env.STUDIO_SKILLS_DIR === 'string' ? process.env.STUDIO_SKILLS_DIR.trim() : '';
  const skillsRoot = configuredDir ? resolve(configuredDir) : join(homedir(), '.agents', 'skills');
  return join(skillsRoot, skillId, 'SKILL.md');
}

function resolveTrackSkillDocPath(track, skill) {
  if (track === 'track3') {
    try {
      return resolveVisualCritiqueSkillPath();
    } catch {}
  }
  return resolveInstalledSkillPath(skill.id);
}

export async function resolveInstalledSkillMeta(track) {
  const skill = THREE_TRACK_REVIEW_SKILLS[track];
  if (!skill) return null;
  const extra = skill.packageName
    ? { packageName: skill.packageName, exactVersion: skill.exactVersion }
    : {};
  try {
    const bytes = await readFile(resolveTrackSkillDocPath(track, skill));
    return { id: skill.id, sha256: createHash('sha256').update(bytes).digest('hex'), ...extra };
  } catch {
    return { id: skill.id, sha256: track === 'track3' ? USABILITY_SKILL_SHA256 : null, ...extra };
  }
}

function isLegacyUiUxProMaxReceipt(receipt) {
  if (!receipt || typeof receipt !== 'object') return false;
  const skillId = receipt.methodIdentity?.skillId ?? receipt.skillId ?? receipt.reviewSkill?.id ?? null;
  if (skillId === 'ui-ux-pro-max') return true;
  return typeof receipt.kind === 'string' && /ui-ux-pro-max/i.test(receipt.kind);
}

function sortedCanonicalList(list) {
  try { return list.map(item => canonicalJson(item)).sort(); } catch { return null; }
}

export function verifyVisualCritiqueReceipt({
  receipt,
  signoffShots = null,
  currentUiSourceDigest = null,
  baselineHashes = null,
  capacityContract = null,
  exemptions = [],
  requireZeroCarryover = false,
} = {}) {
  const failures = [];
  const legacyStale = isLegacyUiUxProMaxReceipt(receipt);
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    return { ok: false, stale: false, legacyStale: false, failures: ['critique_receipt_not_object'] };
  }
  if (legacyStale) failures.push('legacy_ui_ux_pro_max_receipt_stale');
  if (receipt.kind !== VISUAL_CRITIQUE_KIND) failures.push('critique_receipt_kind_invalid');
  if (receipt.schemaVersion !== VISUAL_CRITIQUE_SCHEMA_VERSION) failures.push('critique_receipt_schema_version_invalid');

  let upstreamIdentity = null;
  try { upstreamIdentity = buildVisualCritiqueMethodIdentity(); } catch {}
  const expectedIdentity = {
    packageName: VISUAL_CRITIQUE_PACKAGE_NAME,
    exactVersion: USABILITY_EXACT_VERSION,
    skillId: VISUAL_CRITIQUE_SKILL_ID,
    skillSha256: USABILITY_SKILL_SHA256,
    promptTemplateSha256: USABILITY_PROMPT_TEMPLATE_SHA256,
  };
  if (upstreamIdentity) {
    const upstreamOk = upstreamIdentity.packageName === expectedIdentity.packageName
      && upstreamIdentity.exactVersion === expectedIdentity.exactVersion
      && upstreamIdentity.skillId === expectedIdentity.skillId
      && upstreamIdentity.skillSha256 === expectedIdentity.skillSha256
      && upstreamIdentity.promptTemplateSha256 === expectedIdentity.promptTemplateSha256;
    if (!upstreamOk) failures.push('method_identity_upstream_mismatch');
  }
  const methodIdentity = receipt.methodIdentity;
  if (!methodIdentity || typeof methodIdentity !== 'object' || Array.isArray(methodIdentity)) {
    failures.push('method_identity_missing');
  } else {
    if (methodIdentity.packageName !== VISUAL_CRITIQUE_PACKAGE_NAME) failures.push('method_identity_package_mismatch');
    if (methodIdentity.exactVersion !== USABILITY_EXACT_VERSION) failures.push('method_identity_version_mismatch');
    if (methodIdentity.skillId !== VISUAL_CRITIQUE_SKILL_ID) failures.push('method_identity_skill_mismatch');
    if (methodIdentity.skillSha256 !== USABILITY_SKILL_SHA256) failures.push('method_identity_skill_sha_mismatch');
    if (methodIdentity.promptTemplateSha256 !== USABILITY_PROMPT_TEMPLATE_SHA256) failures.push('method_identity_prompt_sha_mismatch');
    if (upstreamIdentity) {
      if (methodIdentity.skillSha256 !== upstreamIdentity.skillSha256) failures.push('method_identity_skill_sha_mismatch');
      if (methodIdentity.promptTemplateSha256 !== upstreamIdentity.promptTemplateSha256) failures.push('method_identity_prompt_sha_mismatch');
    }
  }

  const reviewer = receipt.reviewerHostAndModel;
  const adapterId = typeof reviewer?.adapterId === 'string' ? reviewer.adapterId.trim() : '';
  if (!adapterId) failures.push('reviewer_adapter_missing');
  else if (adapterId.toLowerCase() === 'mock') failures.push('reviewer_adapter_mock_forbidden');
  const proof = reviewer?.isolationProof;
  if (!proof || typeof proof !== 'object' || Array.isArray(proof)) {
    failures.push('isolation_proof_missing');
  } else {
    if (proof.maxFramesPerCall !== 1) failures.push('isolation_max_frames_per_call_invalid');
    if (proof.physicalShellDisable !== true) failures.push('isolation_physical_shell_disable_invalid');
    if (proof.perCallFreshTmpDir !== true) failures.push('isolation_per_call_fresh_tmp_dir_invalid');
    if (!(typeof proof.shellDisableMechanism === 'string' && proof.shellDisableMechanism.trim().length > 0)) failures.push('isolation_shell_disable_mechanism_invalid');
    if (!(typeof proof.pathWhitelistMechanism === 'string' && proof.pathWhitelistMechanism.trim().length > 0)) failures.push('isolation_path_whitelist_mechanism_invalid');
  }

  try {
    const withoutDigest = { ...receipt };
    delete withoutDigest.receiptDigest;
    const recomputedReceiptDigest = sha256Prefixed(canonicalJson(withoutDigest));
    if (receipt.receiptDigest !== recomputedReceiptDigest) failures.push('receipt_digest_mismatch');
  } catch {
    failures.push('receipt_digest_recompute_failed');
  }

  const arrayFields = ['executedFrames', 'carriedOverFrames', 'confirmationPasses', 'confirmedFindings', 'pendingTriage', 'p2Findings', 'tasteNotes'];
  const arrays = {};
  for (const field of arrayFields) {
    if (!Array.isArray(receipt[field])) {
      failures.push(`critique_receipt_${field}_invalid`);
      arrays[field] = [];
    } else {
      arrays[field] = receipt[field];
    }
  }
  const gate = evaluateCritiqueGate(receipt);
  if (!gate || gate.decision !== 'PASS' || gate.passed !== true || gate.blocked !== false) failures.push('gate_decision_not_pass');
  if (gate?.confirmedFindingsCount !== arrays.confirmedFindings.length) failures.push('gate_confirmed_count_mismatch');
  if (gate?.pendingTriageCount !== arrays.pendingTriage.length) failures.push('gate_pending_count_mismatch');
  if (arrays.confirmedFindings.length !== 0) failures.push('confirmed_findings_present');
  if (arrays.pendingTriage.length !== 0) failures.push('pending_triage_present');
  if (receipt.gateDecision?.decision !== 'PASS' || receipt.gateDecision?.passed !== true || receipt.gateDecision?.blocked !== false) {
    failures.push('gate_decision_digest_field_invalid');
  }
  if (receipt.gateDecision?.confirmedFindingsCount !== arrays.confirmedFindings.length) failures.push('gate_decision_confirmed_count_mismatch');
  if (receipt.gateDecision?.pendingTriageCount !== arrays.pendingTriage.length) failures.push('gate_decision_pending_count_mismatch');

  const cost = receipt.costSummary;
  if (!cost || typeof cost !== 'object' || Array.isArray(cost)) {
    failures.push('cost_summary_missing');
  } else {
    const { totalCalls, initialCalls, confirmationCalls } = cost;
    const validCounts = Number.isInteger(totalCalls) && totalCalls >= 0
      && Number.isInteger(initialCalls) && initialCalls >= 0
      && Number.isInteger(confirmationCalls) && confirmationCalls >= 0;
    if (!validCounts) failures.push('cost_counts_invalid');
    else {
      if (totalCalls !== initialCalls + confirmationCalls) failures.push('cost_total_calls_mismatch');
      if (initialCalls < arrays.executedFrames.length) failures.push('cost_initial_calls_less_than_executed_frames');
    }
  }

  const allFrames = [...arrays.executedFrames, ...arrays.carriedOverFrames];
  for (const frame of allFrames) {
    if (!frame || typeof frame !== 'object' || Array.isArray(frame)) {
      failures.push('frame_record_invalid');
      continue;
    }
    for (const nested of ['confirmedFindings', 'pendingTriage', 'p2Findings', 'tasteNotes', 'confirmationPasses']) {
      if (!Array.isArray(frame[nested])) failures.push('frame_record_findings_invalid');
    }
  }
  for (const field of ['confirmedFindings', 'pendingTriage', 'p2Findings', 'tasteNotes', 'confirmationPasses']) {
    const union = allFrames.flatMap(frame => (Array.isArray(frame?.[field]) ? frame[field] : []));
    const actualList = sortedCanonicalList(union);
    const expectedList = sortedCanonicalList(arrays[field]);
    if (!actualList || !expectedList || actualList.length !== expectedList.length
      || actualList.some((value, index) => value !== expectedList[index])) {
      failures.push(`frame_${field}_union_mismatch`);
    }
  }
  if (arrays.executedFrames.some(frame => frame?.carriedOver !== false)) failures.push('executed_frame_carried_over_flag_invalid');
  if (arrays.carriedOverFrames.some(frame => frame?.carriedOver !== true)) failures.push('carried_over_frame_flag_invalid');

  const signoffFrames = Array.isArray(signoffShots)
    ? signoffShots
    : (Array.isArray(signoffShots?.frames) ? signoffShots.frames : null);
  if (signoffFrames) {
    if (typeof currentUiSourceDigest !== 'string' || !/^[a-f0-9]{64}$/i.test(currentUiSourceDigest.trim())) {
      failures.push('ui_source_digest_invalid_for_selection');
    }
    let selection = null;
    try {
      selection = selectCritiqueFrames({
        frames: toCritiqueSelectionFrames(signoffFrames),
        baselineHashes: baselineHashes ?? {},
        capacityContract: capacityContract ?? null,
        exemptions: Array.isArray(exemptions) ? exemptions : [],
        digests: { uiSourceDigest: typeof currentUiSourceDigest === 'string' ? currentUiSourceDigest : '' },
        selectionPolicy: DEFAULT_VISUAL_CRITIQUE_SELECTION_POLICY,
      });
    } catch {
      failures.push('selection_recompute_failed');
    }
    if (selection) {
      if (receipt.selectionPolicyDigest !== selection.selectionPolicyDigest) failures.push('selection_policy_digest_mismatch');
      if (receipt.selectedFramesManifestDigest !== selection.selectedFramesManifestDigest) failures.push('selected_frames_manifest_digest_mismatch');
      const expectedById = new Map(selection.selectedFrames.map(frame => [frame.frameId, frame]));
      const seen = new Set();
      for (const frame of allFrames) {
        const frameId = typeof frame?.frameId === 'string' ? frame.frameId : '';
        if (!frameId || seen.has(frameId)) {
          failures.push('frame_set_duplicate_or_invalid');
          continue;
        }
        seen.add(frameId);
        const expectedFrame = expectedById.get(frameId);
        if (!expectedFrame) {
          failures.push('frame_not_in_selected_manifest');
          continue;
        }
        if (frame.frameHash !== expectedFrame.frameHash) failures.push('frame_hash_manifest_mismatch');
        if (typeof frame.file === 'string' && frame.file && expectedFrame.file && frame.file !== expectedFrame.file) {
          failures.push('frame_file_manifest_mismatch');
        }
      }
      if (seen.size !== selection.selectedFrames.length) failures.push('frame_set_size_mismatch');
    }
  }
  if (requireZeroCarryover && arrays.carriedOverFrames.length !== 0) failures.push('carried_over_frames_forbidden');

  const uniqueFailures = [...new Set(failures)];
  return {
    ok: uniqueFailures.length === 0,
    stale: legacyStale,
    legacyStale,
    expectedMethodIdentity: expectedIdentity,
    failures: uniqueFailures,
  };
}

async function readLiveCritiqueContext(baseReal) {
  let capacityContract = null;
  let exemptions = [];
  try {
    const bytes = await readFile(join(baseReal, ...DESIGN_DOC_REL_PATH.split('/')));
    const parsed = parseDesignUiArchitectureContract(bytes.toString('utf8'));
    capacityContract = Array.isArray(parsed.uiCapacityContract) ? parsed.uiCapacityContract : null;
    exemptions = Array.isArray(parsed.exemptions) ? parsed.exemptions : [];
  } catch {}
  return {
    baselineHashes: readBaselineFrameHashesSync(baseReal),
    capacityContract,
    exemptions,
  };
}

/**
 * 后端单一事实源：严格判定当前仓是否合资格展示技能族 Web 三轨验证视图。
 * 强制排除 unconfigured、profile-config-invalid、非技能族 Profile 模式（§3.5）与无显式 Web 验证契约的纯 CLI/文档仓（Phase2-1）。
 */
export async function isThreeTrackEligible(repoReal, profileContext) {
  if (!repoReal || !profileContext || typeof profileContext !== 'object') return false;
  if (profileContext.exitGatePolicy !== 'skill-family-three-truth') return false;
  if (profileContext.hasSkillFamilyPack === false) return false;
  const contract = await hasExplicitWebVerifyContract(repoReal);
  return contract.hasContract;
}

export async function resolveThreeTrackReviewsPath(runtimeDir, repoReal) {
  const baseReal = await realpath(resolve(String(repoReal))).catch(() => resolve(String(repoReal)));
  const repoDigest = computePathDigest(baseReal);
  const rtBase = resolve(String(runtimeDir));
  return join(rtBase, 'three-track', repoDigest, 'reviews.json');
}

function frameManifestDigest(frames = []) {
  return visualFrameManifestDigest(frames);
}

function sanitizeFindings(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 100).map(item => ({
    severity: ['P0', 'P1', 'P2'].includes(item?.severity) ? item.severity : 'P2',
    stateId: typeof item?.stateId === 'string' ? item.stateId.trim().slice(0, 160) : '',
    summary: typeof item?.summary === 'string' ? item.summary.trim().slice(0, 500) : '',
    status: item?.status === 'resolved' ? 'resolved' : 'open',
  })).filter(item => item.stateId && item.summary);
}

function sanitizeReviewedFrames(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 500).map(item => ({
    stateId: typeof item?.stateId === 'string' ? item.stateId.trim().slice(0, 160) : '',
    relativePath: typeof item?.relativePath === 'string' ? item.relativePath.trim().slice(0, 500) : '',
    screenshotSha256: typeof item?.screenshotSha256 === 'string' && /^[a-f0-9]{64}$/i.test(item.screenshotSha256) ? item.screenshotSha256.toLowerCase() : '',
  })).filter(item => item.stateId && item.screenshotSha256);
}

function sanitizeStoredTrackReview(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.track !== 'track2' && raw.track !== 'track3') return null;
  if (raw.verdict !== 'passed' && raw.verdict !== 'needs_fix') return null;
  const p0Count = Number.isInteger(raw.p0Count) && raw.p0Count >= 0 ? raw.p0Count : 0;
  const p1Count = Number.isInteger(raw.p1Count) && raw.p1Count >= 0 ? raw.p1Count : 0;
  const p2Count = Number.isInteger(raw.p2Count) && raw.p2Count >= 0 ? raw.p2Count : 0;
  return {
    track: raw.track,
    verdict: raw.verdict,
    p0Count,
    p1Count,
    p2Count,
    summary: typeof raw.summary === 'string' ? raw.summary.trim().slice(0, 240) : '',
    sessionId: typeof raw.sessionId === 'string' ? raw.sessionId.trim().slice(0, 120) : null,
    uiSourceDigest: typeof raw.uiSourceDigest === 'string' && /^[a-f0-9]{64}$/i.test(raw.uiSourceDigest) ? raw.uiSourceDigest : null,
    screenshotsDigest: typeof raw.screenshotsDigest === 'string' && /^[a-f0-9]{64}$/i.test(raw.screenshotsDigest) ? raw.screenshotsDigest : null,
    frameCount: Number.isInteger(raw.frameCount) && raw.frameCount >= 0 ? raw.frameCount : 0,
    assignmentId: typeof raw.assignmentId === 'string' ? raw.assignmentId : null,
    hostId: typeof raw.hostId === 'string' ? raw.hostId : null,
    nativeMultimodal: raw.nativeMultimodal === true,
    skillId: typeof raw.skillId === 'string' ? raw.skillId : null,
    skillSha256: typeof raw.skillSha256 === 'string' ? raw.skillSha256 : null,
    frameManifestDigest: typeof raw.frameManifestDigest === 'string' ? raw.frameManifestDigest : null,
    critiqueReceipt: raw.critiqueReceipt && typeof raw.critiqueReceipt === 'object' && !Array.isArray(raw.critiqueReceipt) ? raw.critiqueReceipt : null,
    reviewedFrames: sanitizeReviewedFrames(raw.reviewedFrames),
    findings: sanitizeFindings(raw.findings),
    recordedAt: typeof raw.recordedAt === 'string' ? raw.recordedAt : null,
  };
}

function sanitizeAssignment(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.assignmentId !== 'string') return null;
  if (raw.track !== 'track2' && raw.track !== 'track3') return null;
  const frames = Array.isArray(raw.frameManifest) ? raw.frameManifest.slice(0, 500).map(frame => ({
    stateId: String(frame?.stateId || ''),
    screenshotPath: String(frame?.screenshotPath || ''),
    relativePath: String(frame?.relativePath || ''),
    screenshotSha256: String(frame?.screenshotSha256 || ''),
  })).filter(frame => frame.stateId && frame.screenshotPath && frame.relativePath && /^[a-f0-9]{64}$/i.test(frame.screenshotSha256)) : [];
  const expectedSkill = THREE_TRACK_REVIEW_SKILLS[raw.track];
  const rawSkill = raw.reviewSkill && typeof raw.reviewSkill === 'object' ? raw.reviewSkill : null;
  const reviewSkillSha256 = typeof rawSkill?.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(rawSkill.sha256.trim())
    ? rawSkill.sha256.trim().toLowerCase()
    : null;
  return {
    assignmentId: raw.assignmentId,
    track: raw.track,
    hostId: THREE_TRACK_ALLOWED_HOST_IDS.has(raw.hostId) ? raw.hostId : String(raw.hostId || ''),
    nativeMultimodal: raw.nativeMultimodal === true,
    reviewSkill: { id: expectedSkill.id, sha256: reviewSkillSha256 },
    uiSourceDigest: String(raw.uiSourceDigest || ''),
    screenshotsDigest: String(raw.screenshotsDigest || ''),
    frameManifestDigest: String(raw.frameManifestDigest || ''),
    frameManifest: frames,
    createdAt: String(raw.createdAt || ''),
    expiresAt: String(raw.expiresAt || ''),
    status: raw.status === 'completed' ? 'completed' : 'dispatched',
    completedAt: typeof raw.completedAt === 'string' ? raw.completedAt : null,
    sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : null,
  };
}

async function readThreeTrackStore(runtimeDir, repoReal) {
  const empty = { track2: null, track3: null, assignments: {} };
  if (!runtimeDir || !repoReal) return empty;
  const filePath = await resolveThreeTrackReviewsPath(runtimeDir, repoReal);
  const parsed = await readJsonSafeNoFollow(resolve(String(runtimeDir)), filePath);
  if (!parsed || typeof parsed !== 'object') return empty;
  const assignments = {};
  for (const [id, raw] of Object.entries(parsed.assignments && typeof parsed.assignments === 'object' ? parsed.assignments : {})) {
    const assignment = sanitizeAssignment(raw);
    if (assignment && assignment.assignmentId === id) assignments[id] = assignment;
  }
  return { track2: sanitizeStoredTrackReview(parsed.track2), track3: sanitizeStoredTrackReview(parsed.track3), assignments };
}

export async function readStoredThreeTrackReviews(runtimeDir, repoReal) {
  return readThreeTrackStore(runtimeDir, repoReal);
}

function reviewHasFreshProvenance(record, currentUiSourceDigest, signoffShots, manifestDigest, assignment = null) {
  const expectedSkillId = THREE_TRACK_REVIEW_SKILLS[record?.track]?.id;
  const assignmentSkillSha256 = typeof assignment?.reviewSkill?.sha256 === 'string' && assignment.reviewSkill.sha256.trim()
    ? assignment.reviewSkill.sha256.trim().toLowerCase()
    : null;
  const track3ReceiptOk = record?.track !== 'track3' || Boolean(
    record.critiqueReceipt
    && record.critiqueReceipt.kind === VISUAL_CRITIQUE_KIND
    && record.critiqueReceipt.schemaVersion === VISUAL_CRITIQUE_SCHEMA_VERSION
    && !isLegacyUiUxProMaxReceipt(record.critiqueReceipt),
  );
  return Boolean(
    record
    && record.assignmentId
    && THREE_TRACK_ALLOWED_HOST_IDS.has(record.hostId)
    && record.nativeMultimodal === true
    && record.sessionId
    && record.skillId === expectedSkillId
    && track3ReceiptOk
    && (!assignmentSkillSha256 || String(record.skillSha256 || '').toLowerCase() === assignmentSkillSha256)
    && currentUiSourceDigest
    && record.uiSourceDigest === currentUiSourceDigest
    && signoffShots.digest
    && record.screenshotsDigest === signoffShots.digest
    && manifestDigest
    && record.frameManifestDigest === manifestDigest
    && record.frameCount === signoffShots.frameCount
    && record.reviewedFrames.length === signoffShots.frameCount
  );
}

async function probeThreeTrackSummaryCore({
  repoReal,
  runtimeDir,
  profileContext,
  liveStatus = null,
} = {}) {
  if (!repoReal || !profileContext || profileContext.exitGatePolicy !== 'skill-family-three-truth' || profileContext.hasSkillFamilyPack === false) {
    return { eligible: false };
  }
  const baseReal = await realpath(resolve(String(repoReal))).catch(() => resolve(String(repoReal)));
  const contract = await hasExplicitWebVerifyContract(baseReal);
  if (!contract.hasContract) return { eligible: false };

  const visualReceiptRel = VISUAL_SIGNOFF_STABLE_RECEIPT_REL;
  const visualDiagnosticsRel = VISUAL_SIGNOFF_STABLE_DIAGNOSTICS_REL;
  const [visualReceiptRecord, visualDiagnosticsRecord, verifyInputsRecord] = await Promise.all([
    readVisualEvidenceJson(baseReal, visualReceiptRel),
    readVisualEvidenceJson(baseReal, visualDiagnosticsRel),
    readVisualEvidenceJson(baseReal, VISUAL_VERIFY_INPUTS_REL_PATH),
  ]);
  const visualReceipt = visualReceiptRecord?.json || null;
  const visualDiagnostics = visualDiagnosticsRecord?.json || null;
  const verifyInputsJson = verifyInputsRecord?.json || null;
  const explicitUiPaths = Array.isArray(visualReceipt?.uiSourcePaths) && visualReceipt.uiSourcePaths.length > 0 ? visualReceipt.uiSourcePaths : null;
  const [currentUiSourceDigest, signoffShots, wuShots, stored, uiBootstrapRequired] = await Promise.all([
    computeUiSourceContentDigest(baseReal, explicitUiPaths),
    scanPngFilesDigest(baseReal, '.runs/release-testing/visual-signoff-frames'),
    scanPngFilesDigest(baseReal, '.runs/web-usability'),
    readStoredThreeTrackReviews(runtimeDir, baseReal),
    isStudioSelfUiRepo(baseReal),
  ]);
  const manifestDigest = frameManifestDigest(signoffShots.frames);
  const visualPresent = Boolean(visualReceipt && typeof visualReceipt === 'object');
  const visualOk = Boolean(visualReceipt?.ok === true);
  const findingCount = Number(visualReceipt?.findingCount ?? (Array.isArray(visualReceipt?.findings) ? visualReceipt.findings.length : 0));
  const violationsCount = Number.isInteger(visualDiagnostics?.violationsCount) ? visualDiagnostics.violationsCount : Number.NaN;
  const receiptFrames = Array.isArray(visualReceipt?.verifiedFrames) ? visualReceipt.verifiedFrames : (Array.isArray(visualReceipt?.frames) ? visualReceipt.frames : []);
  const frameCount = Number(visualReceipt?.frameCount ?? (receiptFrames.length || signoffShots.frameCount));
  const coveredStates = (() => {
    if (Number.isInteger(visualReceipt?.coveredStates) && visualReceipt.coveredStates > 0) return visualReceipt.coveredStates;
    const routes = new Set();
    for (const frame of receiptFrames) if (frame?.route) routes.add(String(frame.route));
    const rbv = visualReceipt?.matrix?.routesByViewport;
    if (rbv && typeof rbv === 'object') for (const arr of Object.values(rbv)) if (Array.isArray(arr)) arr.forEach(route => { if (route) routes.add(String(route)); });
    if (routes.size === 0 && Array.isArray(visualReceipt?.matrix?.routes)) visualReceipt.matrix.routes.forEach(route => { if (route) routes.add(String(route)); });
    return routes.size;
  })();
  const viewportCount = Array.isArray(visualReceipt?.matrix?.viewports) ? visualReceipt.matrix.viewports.length : 0;
  const actualDigest = typeof visualReceipt?.actualUiSourceDigest === 'string' ? visualReceipt.actualUiSourceDigest : null;
  const expectedDigest = typeof visualReceipt?.expectedUiSourceDigest === 'string' ? visualReceipt.expectedUiSourceDigest : null;
  const digestConsistent = Boolean(visualPresent && actualDigest && currentUiSourceDigest && actualDigest === currentUiSourceDigest && (!expectedDigest || expectedDigest === actualDigest));
  const requiresVisualSignoff = Boolean(contract.hasVisualSignoffScript || visualPresent);
  const visualIntegrity = await inspectVisualSignoffEvidence({
    repoReal: baseReal,
    currentFrames: signoffShots.frames,
    currentUiSourceDigest,
  });
  const visualPassed = Boolean(visualPresent && visualOk && findingCount === 0 && digestConsistent && signoffShots.frameCount > 0 && visualIntegrity.ok);
  const visualStale = Boolean(visualPresent && (!digestConsistent || !visualOk || findingCount > 0 || !visualIntegrity.ok));
  const testsPassed = Boolean(liveStatus?.hasValidPassReceipt === true && liveStatus?.dirtySinceLastPass === false);
  const testsFailed = Boolean(liveStatus?.latestReceipt?.status === 'failed');
  const testsDirty = Boolean(liveStatus?.hasValidPassReceipt === true && liveStatus?.dirtySinceLastPass === true);
  const track1Passed = Boolean(testsPassed && (!requiresVisualSignoff || visualPassed));
  const track1Status = testsFailed ? 'failed' : (testsDirty ? 'tests_dirty' : (testsPassed && requiresVisualSignoff && !visualPassed ? (visualPresent ? 'visual_stale' : 'visual_pending') : (track1Passed ? 'passed' : 'pending')));

  const t2 = stored.track2;
  const t2Assignment = t2 ? stored.assignments[t2.assignmentId] || null : null;
  const t2Stale = Boolean(t2 && !reviewHasFreshProvenance(t2, currentUiSourceDigest, signoffShots, manifestDigest, t2Assignment));
  const t2Status = signoffShots.frameCount === 0 ? 'no_frames' : (!t2 ? 'pending' : (t2Stale ? 'stale' : (t2.verdict === 'passed' && t2.p0Count === 0 && t2.p1Count === 0 ? 'passed' : 'needs_fix')));
  const t3 = stored.track3;
  const t3Assignment = t3 ? stored.assignments[t3.assignmentId] || null : null;
  const t3LegacyReceipt = Boolean(t3 && (t3.skillId === 'ui-ux-pro-max' || isLegacyUiUxProMaxReceipt(t3.critiqueReceipt)));
  const t3Stale = Boolean(t3 && (t3LegacyReceipt || !reviewHasFreshProvenance(t3, currentUiSourceDigest, signoffShots, manifestDigest, t3Assignment)));
  const t3Status = signoffShots.frameCount === 0 ? 'no_frames' : (!t3 ? 'pending' : (t3Stale ? 'stale' : (t3.verdict === 'passed' && t3.p0Count === 0 && t3.p1Count === 0 ? 'passed' : 'needs_fix')));
  const latestAssignments = {};
  for (const track of ['track2', 'track3']) {
    latestAssignments[track] = Object.values(stored.assignments).filter(item => item.track === track).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] || null;
  }
  const liveVerifyInputs = {
    present: false,
    bootstrapMode: Boolean(uiBootstrapRequired),
    candidateBaselineSignoffDigest: null,
    baselineSignoffDigest: null,
    verifyInputsDigest: null,
    gateCodeDigest: null,
    designSourceSha256: null,
    contractDigests: null,
    exemptionSummary: null,
  };
  if (verifyInputsJson) {
    let computedVerifyInputsDigest = null;
    try { computedVerifyInputsDigest = computeVerifyInputsDigest(verifyInputsJson); } catch {}
    const diagDigest = typeof visualDiagnostics?.verifyInputsDigest === 'string'
      && /^[a-f0-9]{64}$/i.test(visualDiagnostics.verifyInputsDigest)
      ? visualDiagnostics.verifyInputsDigest.toLowerCase()
      : null;
    const contractDigests = verifyInputsJson.contractDigests && typeof verifyInputsJson.contractDigests === 'object' && !Array.isArray(verifyInputsJson.contractDigests)
      ? verifyInputsJson.contractDigests
      : {
        entropyVariantRegistryDigest: verifyInputsJson.entropyVariantRegistryDigest ?? null,
        capacityContractDigest: verifyInputsJson.capacityContractDigest ?? null,
        exemptionsDigest: verifyInputsJson.exemptionsDigest ?? null,
        activeProbeRulesDigest: verifyInputsJson.activeProbeRulesDigest ?? null,
      };
    const baselineSignoffDigest = typeof verifyInputsJson.baselineSignoffDigest === 'string' ? verifyInputsJson.baselineSignoffDigest : null;
    Object.assign(liveVerifyInputs, {
      present: true,
      bootstrapMode: Boolean(uiBootstrapRequired || baselineSignoffDigest === 'not-applicable'),
      candidateBaselineSignoffDigest: typeof verifyInputsJson.candidateBaselineSignoffDigest === 'string' ? verifyInputsJson.candidateBaselineSignoffDigest : null,
      baselineSignoffDigest,
      verifyInputsDigest: diagDigest || computedVerifyInputsDigest,
      gateCodeDigest: typeof verifyInputsJson.gateCodeDigest === 'string' ? verifyInputsJson.gateCodeDigest : null,
      designSourceSha256: typeof verifyInputsJson.designSourceSha256 === 'string' ? verifyInputsJson.designSourceSha256 : null,
      contractDigests,
      exemptionSummary: verifyInputsJson.exemptionSummary && typeof verifyInputsJson.exemptionSummary === 'object'
        ? verifyInputsJson.exemptionSummary
        : null,
    });
  }
  const approvalSummary = await readUiVerifyApprovalsSummary(runtimeDir).catch(() => ({
    contractRelaxationApproval: { kind: 'contract-relaxation-approval', present: false, valid: false, failures: ['approval_stub_read_failed'] },
    baselineFinalSignoff: { kind: 'baseline-final-signoff', present: false, valid: false, failures: ['approval_stub_read_failed'] },
  }));
  const uiVerifyApprovals = { ...approvalSummary, liveVerifyInputs };
  return {
    eligible: true,
    hasWebUsabilityContract: contract.hasWebUsability,
    hasVisualSignoffContract: requiresVisualSignoff,
    uiBootstrapRequired,
    uiVerifyApprovals,
    currentUiSourceDigest,
    currentSignoffScreenshotsDigest: signoffShots.digest,
    currentFrameManifestDigest: manifestDigest,
    track1: {
      status: track1Status, passed: track1Passed, testsPassed, testsDirty, visualPresent, visualPassed, visualStale, digestConsistent,
      frameCount, coveredStates, viewportCount, findingCount, violationsCount, verifiedAt: visualReceipt?.verifiedAt || null,
      visualIntegrityFailures: visualIntegrity.failures,
      visualRegression: visualIntegrity.visualRegression,
      diagnosticsPath: visualDiagnosticsRel,
      latestAttemptPath: VISUAL_SIGNOFF_LATEST_ATTEMPT_REL,
      immutableReceiptPath: visualIntegrity.immutableReceiptPath,
      receiptSha256: visualIntegrity.receiptSha256,
      receiptDigestShort: typeof visualReceipt?.receiptDigest === 'string' ? visualReceipt.receiptDigest.slice(0, 12) : null,
      frameManifest: signoffShots.frames, frameManifestDigest: manifestDigest,
    },
    track2: {
      status: t2Status, stale: t2Stale, record: t2, walkthroughFrameCount: wuShots.frameCount,
      frameManifest: signoffShots.frames, frameManifestDigest: manifestDigest, latestAssignment: latestAssignments.track2,
    },
    track3: {
      status: t3Status, stale: t3Stale, record: t3, availableFrameCount: signoffShots.frameCount + wuShots.frameCount,
      track1FrameCount: signoffShots.frameCount, track2FrameCount: wuShots.frameCount,
      screenshotsDirRel: signoffShots.frameCount > 0 ? '.runs/release-testing/visual-signoff-frames' : null,
      frameManifest: signoffShots.frames, frameManifestDigest: manifestDigest, latestAssignment: latestAssignments.track3,
    },
  };
}

function buildAssignmentPrompt(assignment) {
  const skill = assignment.reviewSkill || THREE_TRACK_REVIEW_SKILLS[assignment.track];
  const skillFile = resolveTrackSkillDocPath(assignment.track, skill);
  const skillHashSegment = skill.sha256 ? `（SKILL.md SHA-256=${skill.sha256}）` : '';
  const skillShaFieldSegment = skill.sha256 ? `，skillSha256=${skill.sha256}` : '';
  const trackInstructions = assignment.track === 'track2'
    ? '执行零先验体验盲测。你不得读取源码、需求文档或既有实现解释，只能逐张查看下列实拍帧，按首次使用者视角记录预期、结果和下一跳。'
    : '执行界面视觉与秩序独立评审（skill-family-usability-visual-critique，skill-family-usability@0.1.2）。逐张查看下列实拍帧，核查排版、裁切、重叠、深浅色、焦点可见性与跨视口一致性，并回写规范 critiqueReceipt（visual-critique-receipt v1.0，严禁 mock 适配器，必须包含 isolationProof 五项）。';
  const manifest = assignment.frameManifest.map(frame => JSON.stringify({ stateId: frame.stateId, relativePath: frame.relativePath, screenshotPath: frame.screenshotPath, screenshotSha256: frame.screenshotSha256 })).join('\n');
  return [
    `设计强制审阅技能：${skill.id}${skillHashSegment}。必须先加载并按该技能规程执行，不得用通用逐帧点评替代；技能文件参考：${skillFile}。`,
    trackInstructions,
    '必须使用宿主原生多模态读图能力逐帧核收，不得只凭文件名、文本摘要或自动化收据给出结论。',
    `复核完成后向 POST /api/studio/tests/three-track-review 回写 JSON，并携带同源 Origin、X-Studio-Request: 1、Content-Type: application/json 与有效 CSRF。`,
    `固定字段：track=${assignment.track}，assignmentId=${assignment.assignmentId}，hostId=${assignment.hostId}，nativeMultimodal=true，skillId=${skill.id}${skillShaFieldSegment}，frameManifestDigest=${assignment.frameManifestDigest}。`,
    '另传非空 sessionId、reviewedFrames、findings、verdict、p0Count、p1Count、p2Count、summary。reviewedFrames 必须覆盖下列每一帧并匹配 SHA-256；findings 每项包含 severity、stateId、summary、status，开放问题数量必须与计数一致。',
    `任务到期时间：${assignment.expiresAt}`,
    '冻结帧清单：', manifest,
  ].join('\n');
}

export async function createThreeTrackReviewAssignment({ repoReal, runtimeDir, profileContext, liveStatus = null, track } = {}) {
  if (track !== 'track2' && track !== 'track3') return { ok: false, statusCode: 400, code: 'INVALID_TRACK', error: '复核轨道仅支持 track2 或 track3。' };
  const baseReal = await realpath(resolve(String(repoReal))).catch(() => resolve(String(repoReal)));
  const probe = await probeThreeTrackSummary({ repoReal: baseReal, runtimeDir, profileContext, liveStatus });
  if (!probe.eligible) return { ok: false, statusCode: 409, code: 'THREE_TRACK_NOT_ELIGIBLE', error: '当前项目未声明 Web 三轨验证契约。' };
  if (!probe.track1.visualPassed) return { ok: false, statusCode: 409, code: 'VISUAL_SIGNOFF_REQUIRED', error: '请先完成与当前 UI 源码一致且无违规项的实拍巡检。' };
  const frames = probe.track1.frameManifest;
  if (!Array.isArray(frames) || frames.length === 0) return { ok: false, statusCode: 409, code: 'NO_SCREENSHOTS_AVAILABLE', error: '当前暂无可用高清实拍截图，请先运行自动化版面巡检。' };
  const now = Date.now();
  const reviewSkill = await resolveInstalledSkillMeta(track) || { id: THREE_TRACK_REVIEW_SKILLS[track].id, sha256: null };
  const assignment = {
    assignmentId: randomUUID(), track, hostId: THREE_TRACK_DEFAULT_HOST_ID, nativeMultimodal: true,
    reviewSkill,
    uiSourceDigest: probe.currentUiSourceDigest, screenshotsDigest: probe.currentSignoffScreenshotsDigest,
    frameManifestDigest: probe.currentFrameManifestDigest, frameManifest: frames,
    createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 24 * 60 * 60 * 1000).toISOString(), status: 'dispatched',
  };
  const filePath = await resolveThreeTrackReviewsPath(runtimeDir, baseReal);
  const existing = await readThreeTrackStore(runtimeDir, baseReal);
  const nextDoc = { schemaVersion: 2, track2: existing.track2, track3: existing.track3, assignments: { ...existing.assignments, [assignment.assignmentId]: assignment } };
  await mkdir(dirname(filePath), { recursive: true });
  await writeFileAtomic(dirname(filePath), 'reviews.json', `${JSON.stringify(nextDoc, null, 2)}\n`);
  return { ok: true, assignment, prompt: buildAssignmentPrompt(assignment), writeback: { method: 'POST', path: '/api/studio/tests/three-track-review', assignmentId: assignment.assignmentId } };
}

function validateReviewedFrames(reviewedFrames, manifest) {
  const reviewed = sanitizeReviewedFrames(reviewedFrames);
  if (reviewed.length !== manifest.length) return false;
  const remaining = new Map(manifest.map(frame => [frame.stateId, frame]));
  for (const item of reviewed) {
    const expected = remaining.get(item.stateId);
    if (!expected || expected.screenshotSha256.toLowerCase() !== item.screenshotSha256) return false;
    if (item.relativePath && item.relativePath !== expected.relativePath) return false;
    remaining.delete(item.stateId);
  }
  return remaining.size === 0;
}

export async function recordThreeTrackReview({
  repoReal, runtimeDir, profileContext, liveStatus = null, track, verdict, p0Count = 0, p1Count = 0, p2Count = 0,
  summary = '', sessionId = null, assignmentId = null, hostId = null, nativeMultimodal = false, reviewedFrames = [], findings = [], frameManifestDigest = null,
  skillId = null, skillSha256 = null, critiqueReceipt = null,
} = {}) {
  if (track !== 'track2' && track !== 'track3') return { ok: false, statusCode: 400, code: 'INVALID_TRACK', error: '复核轨道仅支持 track2 或 track3。' };
  if (verdict !== 'passed' && verdict !== 'needs_fix') return { ok: false, statusCode: 400, code: 'INVALID_VERDICT', error: '复核结论仅支持 passed（通过）或 needs_fix（需整改）。' };
  const p0 = Number(p0Count); const p1 = Number(p1Count); const p2 = Number(p2Count);
  if (!Number.isInteger(p0) || p0 < 0 || !Number.isInteger(p1) || p1 < 0 || !Number.isInteger(p2) || p2 < 0) return { ok: false, statusCode: 400, code: 'INVALID_COUNTS', error: 'P0 / P1 / P2 数量必须为非负整数。' };
  if (!THREE_TRACK_ALLOWED_HOST_IDS.has(hostId) || nativeMultimodal !== true) return { ok: false, statusCode: 403, code: 'MULTIMODAL_HOST_REQUIRED', error: '体验与视觉复核必须由支持原生多模态读图的独立宿主（kimi-code 或 antigravity）完成。' };
  if (typeof sessionId !== 'string' || !sessionId.trim()) return { ok: false, statusCode: 400, code: 'SESSION_REQUIRED', error: '必须提供实际执行复核的会话 ID。' };
  const requiredSkill = THREE_TRACK_REVIEW_SKILLS[track];
  if (String(skillId || '') !== requiredSkill.id) {
    return { ok: false, statusCode: 400, code: 'REVIEW_SKILL_REQUIRED', error: `本轨必须使用设计指定审阅技能 ${requiredSkill.id}。` };
  }
  if (typeof summary !== 'string' || !summary.trim()) return { ok: false, statusCode: 400, code: 'SUMMARY_REQUIRED', error: '必须提供基于实拍帧的复核摘要。' };
  const baseReal = await realpath(resolve(String(repoReal))).catch(() => resolve(String(repoReal)));
  const probeBefore = await probeThreeTrackSummary({ repoReal: baseReal, runtimeDir, profileContext, liveStatus });
  if (!probeBefore.eligible) return { ok: false, statusCode: 409, code: 'THREE_TRACK_NOT_ELIGIBLE', error: '当前项目未声明 Web 三轨验证契约，不支持登记三轨复核结论。' };
  if (!probeBefore.track1.visualPassed) return { ok: false, statusCode: 409, code: 'VISUAL_SIGNOFF_REQUIRED', error: '当前实拍巡检收据无效或已过期。' };
  const existing = await readThreeTrackStore(runtimeDir, baseReal);
  const other = track === 'track2' ? existing.track3 : existing.track2;
  if (other && other.sessionId && other.sessionId === sessionId.trim() && other.uiSourceDigest === probeBefore.currentUiSourceDigest) {
    return { ok: false, statusCode: 403, code: 'SAME_SESSION_CROSS_TRACK_FORBIDDEN', error: '第 2 轨零先验盲测与第 3 轨视觉评审必须由各自独立的会话执行，严禁同一会话复用连签。' };
  }
  const assignment = existing.assignments[String(assignmentId || '')];
  if (!assignment || assignment.track !== track) return { ok: false, statusCode: 409, code: 'ASSIGNMENT_NOT_FOUND', error: '未找到与当前轨道匹配的复核派发任务。' };
  const expectedSkillSha256 = typeof assignment.reviewSkill?.sha256 === 'string' && assignment.reviewSkill.sha256.trim()
    ? assignment.reviewSkill.sha256.trim().toLowerCase()
    : null;
  if (expectedSkillSha256 && String(skillSha256 || '').toLowerCase() !== expectedSkillSha256) {
    return { ok: false, statusCode: 400, code: 'REVIEW_SKILL_REQUIRED', error: `本轨必须使用设计指定审阅技能 ${requiredSkill.id}，并回写其 SKILL.md SHA-256 ${expectedSkillSha256}。` };
  }
  if (assignment.status !== 'dispatched') return { ok: false, statusCode: 409, code: 'ASSIGNMENT_COMPLETED', error: '该复核派发任务已完成，禁止重复回写。' };
  if (!Number.isFinite(Date.parse(assignment.expiresAt)) || Date.parse(assignment.expiresAt) < Date.now()) return { ok: false, statusCode: 409, code: 'ASSIGNMENT_EXPIRED', error: '复核派发任务已过期，请重新派发。' };
  if (assignment.hostId !== hostId || assignment.nativeMultimodal !== true) return { ok: false, statusCode: 403, code: 'ASSIGNMENT_HOST_MISMATCH', error: '回写宿主与冻结派发任务不一致。' };
  if (assignment.uiSourceDigest !== probeBefore.currentUiSourceDigest || assignment.screenshotsDigest !== probeBefore.currentSignoffScreenshotsDigest || assignment.frameManifestDigest !== probeBefore.currentFrameManifestDigest || assignment.frameManifestDigest !== frameManifestDigest) return { ok: false, statusCode: 409, code: 'REVIEW_EVIDENCE_STALE', error: 'UI 源码或实拍帧已变化，请基于最新帧重新派发与复核。' };
  let verifiedCritiqueReceipt = null;
  if (track === 'track3') {
    if (!critiqueReceipt || typeof critiqueReceipt !== 'object' || Array.isArray(critiqueReceipt)) {
      return { ok: false, statusCode: 400, code: 'CRITIQUE_RECEIPT_REQUIRED', error: '第 3 轨必须提交 skill-family-usability@0.1.2 规范视觉挑刺回执 critiqueReceipt。' };
    }
    const liveContext = await readLiveCritiqueContext(baseReal);
    const verification = verifyVisualCritiqueReceipt({
      receipt: critiqueReceipt,
      signoffShots: { frames: assignment.frameManifest, frameCount: assignment.frameManifest.length, digest: probeBefore.currentSignoffScreenshotsDigest },
      currentUiSourceDigest: probeBefore.currentUiSourceDigest,
      baselineHashes: liveContext.baselineHashes,
      capacityContract: liveContext.capacityContract,
      exemptions: liveContext.exemptions,
      requireZeroCarryover: false,
    });
    if (!verification.ok) {
      return {
        ok: false,
        statusCode: verification.stale ? 409 : 400,
        code: verification.stale ? 'CRITIQUE_RECEIPT_STALE' : 'CRITIQUE_RECEIPT_INVALID',
        error: verification.stale
          ? '旧 ui-ux-pro-max 回执已退役并一律判 stale，必须提交 skill-family-usability@0.1.2 规范视觉挑刺回执。'
          : `视觉挑刺回执强校验失败：${verification.failures.join(', ')}`,
        failures: verification.failures,
      };
    }
    verifiedCritiqueReceipt = critiqueReceipt;
  }
  if (!validateReviewedFrames(reviewedFrames, assignment.frameManifest)) return { ok: false, statusCode: 400, code: 'FRAME_COVERAGE_MISMATCH', error: 'reviewedFrames 必须逐帧覆盖冻结清单并匹配全部截图 SHA-256。' };
  const normalizedFindings = sanitizeFindings(findings);
  if (normalizedFindings.length !== (Array.isArray(findings) ? findings.length : 0)) return { ok: false, statusCode: 400, code: 'INVALID_FINDINGS', error: '每项发现必须包含有效的 severity、stateId、summary 与 status。' };
  if (normalizedFindings.some(item => !assignment.frameManifest.some(frame => frame.stateId === item.stateId))) return { ok: false, statusCode: 400, code: 'UNKNOWN_FINDING_FRAME', error: '发现项必须关联冻结清单中的实际截图状态。' };
  const openCounts = { P0: 0, P1: 0, P2: 0 };
  for (const item of normalizedFindings) if (item.status === 'open') openCounts[item.severity] += 1;
  if (p0 !== openCounts.P0 || p1 !== openCounts.P1 || p2 !== openCounts.P2) return { ok: false, statusCode: 400, code: 'FINDING_COUNTS_MISMATCH', error: 'P0 / P1 / P2 计数必须与开放状态的结构化发现逐项一致。' };
  if (verdict === 'passed' && (p0 > 0 || p1 > 0)) return { ok: false, statusCode: 400, code: 'CANNOT_PASS_WITH_OPEN_ISSUES', error: '存在未清零的 P0 或 P1 问题时，禁止登记为「已通过」。' };
  const receiptSkillSha256 = verifiedCritiqueReceipt?.methodIdentity?.skillSha256
    ? String(verifiedCritiqueReceipt.methodIdentity.skillSha256).toLowerCase()
    : null;
  const normalizedSkillSha256 = expectedSkillSha256 || receiptSkillSha256
    || (typeof skillSha256 === 'string' && skillSha256.trim() ? skillSha256.trim().toLowerCase() : null);
  const nextRecord = {
    track, verdict, p0Count: p0, p1Count: p1, p2Count: p2, summary: summary.trim().slice(0, 240), sessionId: sessionId.trim().slice(0, 120),
    skillId: requiredSkill.id, skillSha256: normalizedSkillSha256,
    uiSourceDigest: probeBefore.currentUiSourceDigest, screenshotsDigest: probeBefore.currentSignoffScreenshotsDigest, frameCount: assignment.frameManifest.length,
    assignmentId: assignment.assignmentId, hostId, nativeMultimodal: true, frameManifestDigest: assignment.frameManifestDigest,
    critiqueReceipt: verifiedCritiqueReceipt,
    reviewedFrames: sanitizeReviewedFrames(reviewedFrames), findings: normalizedFindings, recordedAt: new Date().toISOString(),
  };
  const nextDoc = {
    schemaVersion: 2, track2: track === 'track2' ? nextRecord : existing.track2, track3: track === 'track3' ? nextRecord : existing.track3,
    assignments: { ...existing.assignments, [assignment.assignmentId]: { ...assignment, status: 'completed', completedAt: nextRecord.recordedAt, sessionId: nextRecord.sessionId } },
  };
  const filePath = await resolveThreeTrackReviewsPath(runtimeDir, baseReal);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFileAtomic(dirname(filePath), 'reviews.json', `${JSON.stringify(nextDoc, null, 2)}\n`);
  const threeTrackSummary = await probeThreeTrackSummary({ repoReal: baseReal, runtimeDir, profileContext, liveStatus });
  return { ok: true, record: nextRecord, threeTrackSummary };
}

export async function probeThreeTrackSummary(options = {}) {
  return probeThreeTrackSummaryCore(options);
}
