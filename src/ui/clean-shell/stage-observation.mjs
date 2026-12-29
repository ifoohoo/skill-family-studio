// @requirement REQ-STUDIO-041
// @spec SPEC-STUDIO-20261225-2
// @design design-studio-ui-architecture
// CHG-V020-01 单一纯函数派生器：统一派生五阶段页签状态、顶部单行行动条与 #cleanShellHost 八项只读属性。
import { t } from '../../i18n.mjs';
import { collectSpecStatusConflicts } from '../../human-semantic-summary/completion-status.mjs';
import { evaluateGuardHealthAlert } from './guard-ui.mjs';
import { computeActiveReviewGateState, createDom, syncInPageReviewGateBannerDedup } from './shared-dom.mjs';
import { buildStage4GateBlockers, STAGE4_BLOCKED_KEY_MAP } from './stage4-gate-blockers.mjs';
import { STAGE_NUM_TO_CLEAN_TAB, derivePendingConfirmTargetStage } from './pending-confirm-stage.mjs';
import { getGoStageCtaLabel } from '../app/topbar-pending-confirm-helper.mjs';
export const VALID_STAGE_STATES = Object.freeze(['idle', 'running', 'awaiting_confirm', 'blocked', 'done']);
export const VALID_FRESHNESS_VALUES = Object.freeze(['live', 'loading', 'stale']);
export const VALID_ACTION_KINDS = Object.freeze(['auto', 'human_approval']);
export const STUDIO_OBSERVATION_ATTRS = Object.freeze([
  'data-studio-stage-state', 'data-studio-freshness', 'data-studio-state-rev', 'data-studio-active-run-id',
  'data-studio-next-blocker', 'data-studio-next-blocker-code', 'data-studio-next-action', 'data-studio-next-action-kind',
]);
export const CLEAN_TAB_TO_STAGE = Object.freeze({
  dialogue: Object.freeze({ stageNum: 1, stageId: 'clarify' }),
  requirements: Object.freeze({ stageNum: 2, stageId: 'design' }),
  graph: Object.freeze({ stageNum: 2, stageId: 'design' }),
  orchestration: Object.freeze({ stageNum: 3, stageId: 'build' }),
  tests: Object.freeze({ stageNum: 4, stageId: 'verify' }),
  release: Object.freeze({ stageNum: 5, stageId: 'release' }),
});
const STAGE_ID_TO_NUM = Object.freeze({ clarify: 1, design: 2, build: 3, verify: 4, release: 5 });
const HUMAN_APPROVAL_ACTION_IDS = new Set([
  'draft-card-accept-btn', 'review-archive-receipt-btn', 'review-run-archive-btn', 'review-archive-partial-btn',
  'session-start-cold-review-btn', 'txn-confirm-btn', 'orch-launch-impl-session-btn', 'tests-run-all-btn',
  'tests-signoff-confirm-btn', 'release-workflow-prepare-btn', 'release-workflow-approve-btn',
  'release-workflow-publish-btn', 'release-workflow-verify-btn', 'procedure-confirm-execute',
]);
const ACTION_BAR_I18N_KEYS = Object.freeze({
  regionLabel: 'shell.action_bar_region_label', stateIdle: 'shell.action_bar_state_idle', stateRunning: 'shell.action_bar_state_running', stateAwaiting: 'shell.action_bar_state_awaiting_confirm',
  stateBlocked: 'shell.action_bar_state_blocked', stateDone: 'shell.action_bar_state_done', detailsBtn: 'shell.action_bar_details_btn', popoverTitle: 'shell.action_bar_popover_title',
  popoverClose: 'shell.action_bar_popover_close', sourceGlobal: 'shell.action_bar_popover_source_global', sourceStage: 'shell.action_bar_popover_source_stage', kindAuto: 'shell.action_bar_popover_kind_auto',
  kindHuman: 'shell.action_bar_popover_kind_human', globalCtaDefault: 'shell.action_bar_global_cta_default', invalidStateBlocker: 'shell.action_bar_invalid_state_blocker',
  s1Idle: 'shell.action_bar_s1_idle', s1Running: 'shell.action_bar_s1_running', s1Awaiting: 'shell.action_bar_s1_awaiting_confirm', s1Blocked: 'shell.action_bar_s1_blocked',
  s1Done: 'shell.action_bar_s1_done', s1CtaIdle: 'shell.action_bar_s1_cta_idle', s1CtaRunning: 'shell.action_bar_s1_cta_running', s1CtaAwaiting: 'shell.action_bar_s1_cta_awaiting',
  s1CtaBlocked: 'shell.action_bar_s1_cta_blocked', s1CtaDone: 'shell.action_bar_s1_cta_done', s2Idle: 'shell.action_bar_s2_idle', s2Running: 'shell.action_bar_s2_running',
  s2Awaiting: 'shell.action_bar_s2_awaiting_confirm', s2Blocked: 'shell.action_bar_s2_blocked', s2Done: 'shell.action_bar_s2_done', s2CtaIdle: 'shell.action_bar_s2_cta_idle',
  s2CtaRunning: 'shell.action_bar_s2_cta_running', s2CtaAwaiting: 'shell.action_bar_s2_cta_awaiting', s2CtaBlocked: 'shell.action_bar_s2_cta_blocked', s2CtaDone: 'shell.action_bar_s2_cta_done',
  s3Idle: 'shell.action_bar_s3_idle', s3Running: 'shell.action_bar_s3_running', s3Awaiting: 'shell.action_bar_s3_awaiting_confirm', s3Blocked: 'shell.action_bar_s3_blocked',
  s3Done: 'shell.action_bar_s3_done', s3DoneProfile: 'shell.action_bar_s3_done_profile', s3CtaIdle: 'shell.action_bar_s3_cta_idle', s3CtaRunning: 'shell.action_bar_s3_cta_running',
  s3CtaAwaiting: 'shell.action_bar_s3_cta_awaiting', s3CtaBlocked: 'shell.action_bar_s3_cta_blocked', s3CtaDone: 'shell.action_bar_s3_cta_done', s3CtaDoneProfile: 'shell.action_bar_s3_cta_done_profile',
  s4Idle: 'shell.action_bar_s4_idle', s4IdleProfile: 'shell.action_bar_s4_idle_profile', s4Running: 'shell.action_bar_s4_running', s4RunningProfile: 'shell.action_bar_s4_running_profile',
  s4Awaiting: 'shell.action_bar_s4_awaiting_confirm', s4Blocked: 'shell.action_bar_s4_blocked', s4BlockedProfile: 'shell.action_bar_s4_blocked_profile', s4Done: 'shell.action_bar_s4_done',
  s4DoneProfile: 'shell.action_bar_s4_done_profile', s4CtaIdle: 'shell.action_bar_s4_cta_idle', s4CtaRunning: 'shell.action_bar_s4_cta_running', s4CtaAwaiting: 'shell.action_bar_s4_cta_awaiting',
  s4CtaBlocked: 'shell.action_bar_s4_cta_blocked', s4CtaBlockedProfile: 'shell.action_bar_s4_cta_blocked_profile', s4CtaDone: 'shell.action_bar_s4_cta_done', s4CtaDoneProfile: 'shell.action_bar_s4_cta_done_profile',
  locatePendingRev: 'shell.action_bar_locate_pending_revision', locateNextPendingDoc: 'shell.action_bar_locate_next_pending_doc',
  s5Idle: 'shell.action_bar_s5_idle', s5IdleProfile: 'shell.action_bar_s5_idle_profile', s5Running: 'shell.action_bar_s5_running', s5RunningProfile: 'shell.action_bar_s5_running_profile',
  s5Awaiting: 'shell.action_bar_s5_awaiting_confirm', s5AwaitingProfile: 'shell.action_bar_s5_awaiting_confirm_profile', s5PublishedVerify: 'shell.action_bar_s5_published_awaiting_verify',
  s5Blocked: 'shell.action_bar_s5_blocked', s5BlockedProfile: 'shell.action_bar_s5_blocked_profile', s5Done: 'shell.action_bar_s5_done', s5DoneProfile: 'shell.action_bar_s5_done_profile',
  s5CtaIdle: 'shell.action_bar_s5_cta_idle', s5CtaIdleProfile: 'shell.action_bar_s5_cta_idle_profile', s5CtaRunning: 'shell.action_bar_s5_cta_running', s5CtaAwaiting: 'shell.action_bar_s5_cta_awaiting',
  s5CtaVerify: 'shell.action_bar_s5_cta_verify', s5CtaBlocked: 'shell.action_bar_s5_cta_blocked', s5CtaDone: 'shell.action_bar_s5_cta_done',
});
const GLOBAL_ISSUE_SPECS = Object.freeze({
  1: Object.freeze({ code: 'GLOBAL_ENGINE_UNAVAILABLE', action: 'topbar-health-jump-engine' }), 2: Object.freeze({ code: 'GLOBAL_STAGE2_REVIEW_PENDING', action: 'topbar-health-jump-review' }), 4: Object.freeze({ code: 'GLOBAL_STAGE4_SEVERE_BLOCKER', action: 'topbar-health-jump-tests' }),
  4.2: Object.freeze({ code: 'GLOBAL_REWORK_ALERT', action: 'topbar-health-jump-rework' }), 4.5: Object.freeze({ code: 'GLOBAL_GUARD_NOT_ACTIVE', action: 'topbar-health-jump-guard' }), 5: Object.freeze({ code: 'GLOBAL_VERSION_LOCK_DRIFT', action: 'topbar-health-jump-version-lock' }),
});
export const STAGE_TO_GLOBAL_BLOCKER_EQUIVALENTS = Object.freeze({
  STAGE1_REWORK_REQUIRED: 'GLOBAL_REWORK_ALERT', STAGE2_REWORK_REQUIRED: 'GLOBAL_REWORK_ALERT', STAGE3_REWORK_REQUIRED: 'GLOBAL_REWORK_ALERT',
  STAGE4_REWORK_REQUIRED: 'GLOBAL_REWORK_ALERT', STAGE5_REWORK_REQUIRED: 'GLOBAL_REWORK_ALERT',
  STAGE2_CHANGES_REQUESTED: 'GLOBAL_STAGE2_REVIEW_PENDING', STAGE2_UNRESOLVED_ANNOTATIONS: 'GLOBAL_STAGE2_REVIEW_PENDING',
  STAGE2_REVIEW_PENDING: 'GLOBAL_STAGE2_REVIEW_PENDING', STAGE2_MISSING_INDEPENDENT_RECEIPT: 'GLOBAL_STAGE2_REVIEW_PENDING',
  STAGE4_TESTS_FAILED: 'GLOBAL_STAGE4_SEVERE_BLOCKER',
  STAGE4_BLIND_EVAL_UNVERIFIED: 'GLOBAL_STAGE4_GATE_BLOCKED', STAGE4_WEB_USABILITY_BLOCKED: 'GLOBAL_STAGE4_GATE_BLOCKED',
  STAGE4_BLINDWALK_REQUIRED: 'GLOBAL_STAGE4_GATE_BLOCKED', STAGE4_CAUSAL_UNMANAGED_EDITS: 'GLOBAL_STAGE4_GATE_BLOCKED',
  STAGE4_PROFILE_GATES_UNSATISFIED: 'GLOBAL_STAGE4_GATE_BLOCKED', STAGE4_GATE_BLOCKED: 'GLOBAL_STAGE4_GATE_BLOCKED',
});
export function mapStageStateToTabGlyph(stageState) {
  if (stageState === 'done') return '✓';
  if (stageState === 'running' || stageState === 'awaiting_confirm' || stageState === 'blocked') return '◉';
  return '○';
}
export function mapStageStateToTabAttr(stageState) {
  if (stageState === 'done') return 'completed';
  if (stageState === 'running' || stageState === 'awaiting_confirm' || stageState === 'blocked') return 'rework';
  return 'pending';
}
export function resolveActionKindForControl(controlTestId) {
  const clean = String(controlTestId || '').trim();
  if (!clean) return '';
  return HUMAN_APPROVAL_ACTION_IDS.has(clean) ? 'human_approval' : 'auto';
}
export function sanitizeBlockerText(raw, maxLen = 120) {
  const cleaned = String(raw || '')
    .replace(/\u00b7/g, ' ')
    .replace(/(?:\/Users|\/Volumes|\/home)\/[^\s,;'"()]+/g, '[path]')
    .replace(/[A-Za-z]:\\Users\\[^\s,;'"()]+/g, '[path]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{6,}|gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,}|(?:AKIA|ASIA)[0-9A-Z]{12,}|Bearer\s+[A-Za-z0-9._~+/=-]{6,}|eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,})/gi, '[redacted]')
    .replace(/\s+at\s+\S+\s+\([^)]+\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}
export function isColleagueOrLockedConsumer(input = {}) {
  const st = input?.state || null;
  const nav = st?.navState || null;
  return Boolean(
    input?.isReadOnlyConsumer || st?.isReadOnlyConsumer || st?.repoAccessRole === 'colleague'
    || nav?.consumerLockMode === 'locked_consumer' || nav?.entryRole === 'colleague' || nav?.previewRole === 'colleague'
  );
}
function isNonSkillFamilyProfile(state, snap, lp) {
  const profileContext = snap?.profileContext || state?.snap?.profileContext || null;
  const exitGatePolicy = lp?.exitGatePolicy || profileContext?.exitGatePolicy || '';
  if (exitGatePolicy && exitGatePolicy !== 'skill-family-three-truth') return true;
  if (profileContext?.hasSkillFamilyPack === false) return true;
  const declaredSpecs = Array.isArray(profileContext?.declaredSpecs) ? profileContext.declaredSpecs : [];
  return declaredSpecs.length > 0 && !declaredSpecs.some(s => String(s || '').startsWith('skill-family'));
}
function normalizeStateAndFreshness(rawState, rawFreshness) {
  let stageState = rawState;
  let freshness = rawFreshness;
  let invalidEnum = false;
  if (!VALID_STAGE_STATES.includes(stageState)) {
    stageState = 'blocked';
    freshness = 'stale';
    invalidEnum = true;
  }
  if (!VALID_FRESHNESS_VALUES.includes(freshness)) freshness = 'stale';
  return { stageState, freshness, invalidEnum };
}
function detectColdReceiptStatusInSession(dlg, repoId) {
  let unarchivedPass = false;
  let failedCold = false;
  if (!dlg || typeof dlg !== 'object') return { unarchivedPass, failedCold };
  const sid = String(dlg.activeSessionByRepo?.[repoId] ?? dlg.activeSessionId ?? '').trim();
  const turns = Array.isArray(dlg.turnsByRepo?.[repoId]) ? dlg.turnsByRepo[repoId] : [];
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const turn = turns[i];
    if (!turn || turn.role !== 'assistant' || turn.isStreaming) continue;
    const m = /```studio-review-receipt\s*\r?\n([\s\S]*?)\r?\n```/i.exec(String(turn.text || ''));
    if (!m) continue;
    try {
      const verdict = String(JSON.parse(m[1].trim())?.verdict || '').toUpperCase();
      if (verdict === 'FAIL' || verdict === 'REVISE') {
        failedCold = true;
      } else if (verdict === 'PASS') {
        const cardSid = String(turn.serverSessionId || sid || '').trim();
        const archived = cardSid
          ? (dlg.archivedReviewReceiptBySessionId?.[cardSid]?.[turn.id] || dlg.archivedReviewReceipt?.[cardSid] || null)
          : (dlg.archivedReceiptByTurnId?.[turn.id] || null);
        if (!archived || archived.isError) unarchivedPass = true;
      }
    } catch {}
  }
  return { unarchivedPass, failedCold };
}
function normalizeGlobalHealthIssues(rawIssues, { state, snap, repo, lifecycleProgress, isReadOnlyConsumer } = {}) {
  if (Array.isArray(rawIssues)) {
    return rawIssues
      .filter(it => it && typeof it === 'object')
      .map(it => {
        const isGuard = it.id === 'guard' || it.code === 'GLOBAL_GUARD_NOT_ACTIVE';
        const isRework = it.code === 'GLOBAL_REWORK_ALERT' || it.id === 'pending-confirm' || it.id === 'rework' || String(it.id || '').startsWith('rework-') || Number(it.priority) === 3;
        const rawPriority = Number(it.priority);
        const priority = isGuard
          ? 4.5
          : (isRework ? 4.2 : Math.max(1, Math.min(5, rawPriority || 5)));
        const spec = (isGuard ? GLOBAL_ISSUE_SPECS[4.5] : (isRework ? GLOBAL_ISSUE_SPECS[4.2] : GLOBAL_ISSUE_SPECS[priority])) || GLOBAL_ISSUE_SPECS[5];
        const code = String(it.code || spec.code).trim();
        const action = String(it.nextAction || it.actionTestId || (it.id ? `topbar-health-jump-${it.id}` : spec.action)).trim();
        return {
          id: it.id || null, targetStageNum: Number.isInteger(it.targetStageNum) ? it.targetStageNum : null, targetTab: String(it.targetTab || '').trim() || null,
          priority, severity: it.severity === 'warn' ? 'warn' : (it.severity === 'blocker' ? 'blocker' : (isRework ? 'warn' : 'blocker')),
          source: 'global', code,
          title: sanitizeBlockerText(it.title || it.message || code), detail: sanitizeBlockerText(it.detail || it.title || ''),
          ctaLabel: String(it.ctaLabel || t(ACTION_BAR_I18N_KEYS.globalCtaDefault)).trim(),
          nextAction: action, nextActionKind: resolveActionKindForControl(action), onJump: typeof it.onJump === 'function' ? it.onJump : null,
        };
      })
      .sort((a, b) => a.priority - b.priority);
  }
  const out = [];
  const envData = state?.env || state?.envState || null;
  const authStatus = Number(envData?.lastAuthStatus || envData?.authStatus || 0);
  if (envData?.authError || envData?.authExpired || authStatus === 401 || envData?.quotaExhausted || envData?.rateLimited || envData?.preEntryReadiness?.hasAvailableCli === false) {
    out.push({
      priority: 1, source: 'global', code: GLOBAL_ISSUE_SPECS[1].code,
      title: sanitizeBlockerText(envData?.authError || t('shell.engine_error_alert')),
      detail: sanitizeBlockerText(t('shell.go_engine_check_connect_switch_engine')),
      ctaLabel: t('shell.switch_engine_topbar_repos_topbar'),
      nextAction: GLOBAL_ISSUE_SPECS[1].action, nextActionKind: 'auto', onJump: null,
    });
  }
  const curRepoId = repo?.id || state?.repoId || snap?.repoId || '';
  if (curRepoId && snap && (!snap.repoId || snap.repoId === curRepoId)) {
    const revGate = computeActiveReviewGateState(state, snap, curRepoId);
    if (revGate.blocked) {
      out.push({
        id: 'review', targetStageNum: 2, priority: 2, source: 'global', code: GLOBAL_ISSUE_SPECS[2].code,
        title: sanitizeBlockerText(revGate.missingIndependentReceiptCount > 0 && revGate.humanPending === 0 ? t('shell.stage2_missing_independent_receipts_only', { missing_indep: revGate.missingIndependentReceiptCount }) : t('shell.stage_countnum_doc_count_doc_human_review', { count_num: revGate.humanPending || revGate.blockingCount || 1 })),
        detail: sanitizeBlockerText(t('shell.not_yet_complete_human_review_doc_requirement_row_verify_progress_separate')),
        ctaLabel: t('shell.go_stage_review'), nextAction: GLOBAL_ISSUE_SPECS[2].action, nextActionKind: 'auto', onJump: null,
      });
    }
  }
  const reworkStages = Array.isArray(lifecycleProgress?.macroStages)
    ? lifecycleProgress.macroStages.filter(s => s && s.status === 'rework')
    : [];
  const pendingConfirmCount = Number(lifecycleProgress?.threeTruthGate?.pendingConfirmCount || 0);
  const pendingTarget = pendingConfirmCount > 0
    ? derivePendingConfirmTargetStage({ state, repoId: curRepoId, lifecycleProgress })
    : null;
  if (pendingConfirmCount > 0 || reworkStages.length > 0) {
    out.push({
      id: pendingConfirmCount > 0 ? 'pending-confirm' : 'rework',
      targetStageNum: pendingConfirmCount > 0 ? (pendingTarget?.targetStageNum || 1) : null,
      ...(pendingConfirmCount > 0 ? { targetTab: pendingTarget?.targetTab || 'dialogue' } : {}),
      priority: 4.2, source: 'global', code: GLOBAL_ISSUE_SPECS[4.2].code,
      title: sanitizeBlockerText(pendingConfirmCount > 0 ? t('shell.pending_confirm_revision_pendingconfirmcount', { pending_confirm_count: pendingConfirmCount }) : t('shell.reworkstages_length_count_stage_pending_rework_review', { length: reworkStages.length })),
      detail: sanitizeBlockerText(t('shell.upstream_content_updated_check_stage_confirm')),
      ctaLabel: pendingConfirmCount > 0 ? getGoStageCtaLabel(pendingTarget?.targetStageNum || 1) : t('shell.rework'),
      nextAction: pendingConfirmCount > 0 ? 'topbar-health-jump-pending-confirm' : GLOBAL_ISSUE_SPECS[4.2].action,
      nextActionKind: 'auto', onJump: null,
    });
  }
  const ts = state?._cleanShell?.tests || null;
  const severeBlockers = Number(ts?.severeBlockerCount ?? snap?.testSummary?.severeBlockerCount ?? lifecycleProgress?.threeTruthGate?.severeBlockerCount ?? 0);
  if (severeBlockers > 0 || ts?.runStatus === 'failed' || snap?.testSummary?.verdict === 'FAIL') {
    out.push({
      priority: 4, source: 'global', code: GLOBAL_ISSUE_SPECS[4].code,
      title: sanitizeBlockerText(severeBlockers > 0 ? t('shell.stage_severe_blocker_severeblockers', { severe_blockers: severeBlockers }) : t('shell.stage_verify_failed_item')),
      detail: sanitizeBlockerText(t('shell.go_stage_failed_details_row_review')),
      ctaLabel: t('shell.go_stage_topbar_repos_topbar'), nextAction: GLOBAL_ISSUE_SPECS[4].action, nextActionKind: 'auto', onJump: null,
    });
  }
  const guardAlert = evaluateGuardHealthAlert({ state, snap, repo, repoId: curRepoId, isReadOnlyConsumer });
  if (guardAlert) {
    out.push({ ...guardAlert, source: 'global', title: sanitizeBlockerText(guardAlert.title), detail: sanitizeBlockerText(guardAlert.detail), nextAction: guardAlert.action, nextActionKind: 'auto', onJump: null });
  }
  const vl = snap?.versionLock || null;
  if (curRepoId && vl && (vl.status === 'stale' || Number(vl.issueCount || 0) > 0)) {
    const issueCount = Number(vl.issueCount || 0);
    out.push({
      priority: 5, source: 'global', code: GLOBAL_ISSUE_SPECS[5].code,
      title: sanitizeBlockerText(issueCount > 0 ? t('shell.version_lock_pending_sync_alignment_issuecount', { issue_count: issueCount }) : t('shell.version_lock')),
      detail: sanitizeBlockerText(t('shell.doc_and_code_trace_lock_refresh_lock_restore_sync')),
      ctaLabel: t('shell.sync'), nextAction: GLOBAL_ISSUE_SPECS[5].action, nextActionKind: 'auto', onJump: null,
    });
  }
  return out.sort((a, b) => a.priority - b.priority);
}
function buildStageCopyAndAction(stageNum, stageState, { nonSf = false, publishedAwaitingVerify = false, hasRunArchive = false, primaryBlockerCode = '' } = {}) {
  const K = ACTION_BAR_I18N_KEYS;
  if (stageNum === 1) {
    if (stageState === 'running') return { text: t(K.s1Running), ctaLabel: t(K.s1CtaRunning), nextAction: 'clean-dialogue-stream', focusTarget: 'clean-dialogue-stream' };
    if (stageState === 'awaiting_confirm') return { text: t(K.s1Awaiting), ctaLabel: t(K.s1CtaAwaiting), nextAction: 'draft-card-accept-btn', focusTarget: 'draft-card-accept-btn' };
    if (stageState === 'blocked') return { text: t(K.s1Blocked), ctaLabel: t(K.s1CtaBlocked), nextAction: 'clean-clarify-health-bar', focusTarget: 'clean-clarify-health-bar' };
    if (stageState === 'done') return { text: t(K.s1Done), ctaLabel: t(K.s1CtaDone), nextAction: 'module-tab-requirements', focusTarget: 'module-tab-requirements', navTab: 'requirements' };
    return { text: t(K.s1Idle), ctaLabel: t(K.s1CtaIdle), nextAction: 'clean-acp-composer-input', focusTarget: 'clean-acp-composer-input' };
  }
  if (stageNum === 2) {
    if (stageState === 'running') return { text: t(K.s2Running), ctaLabel: t(K.s2CtaRunning), nextAction: 'stage2-review-run-live-strip', focusTarget: 'stage2-review-run-live-strip' };
    if (stageState === 'awaiting_confirm') {
      const targetBtn = hasRunArchive ? 'review-run-archive-btn' : 'review-archive-receipt-btn';
      return { text: t(K.s2Awaiting), ctaLabel: t(K.s2CtaAwaiting), nextAction: targetBtn, focusTarget: targetBtn };
    }
    if (stageState === 'blocked') return { text: t(K.s2Blocked), ctaLabel: t(K.s2CtaBlocked), nextAction: 'reader-missing-independent-review-strip', focusTarget: 'reader-missing-independent-review-strip' };
    if (stageState === 'done') return { text: t(K.s2Done), ctaLabel: t(K.s2CtaDone), nextAction: 'module-tab-orchestration', focusTarget: 'module-tab-orchestration', navTab: 'orchestration' };
    return { text: t(K.s2Idle), ctaLabel: t(K.s2CtaIdle), nextAction: 'dialogue-cold-review-fold', focusTarget: 'dialogue-cold-review-fold' };
  }
  if (stageNum === 3) {
    if (stageState === 'running') return { text: t(K.s3Running), ctaLabel: t(K.s3CtaRunning), nextAction: 'collab-rail-stream', focusTarget: 'collab-rail-stream' };
    if (stageState === 'awaiting_confirm') return { text: t(K.s3Awaiting), ctaLabel: t(K.s3CtaAwaiting), nextAction: 'txn-confirm-btn', focusTarget: 'txn-confirm-btn' };
    if (stageState === 'blocked') return { text: t(K.s3Blocked), ctaLabel: t(K.s3CtaBlocked), nextAction: 'clean-panel-orchestration', focusTarget: 'clean-panel-orchestration' };
    if (stageState === 'done') return { text: t(nonSf ? K.s3DoneProfile : K.s3Done), ctaLabel: t(nonSf ? K.s3CtaDoneProfile : K.s3CtaDone), nextAction: 'module-tab-tests', focusTarget: 'module-tab-tests', navTab: 'tests' };
    return { text: t(K.s3Idle), ctaLabel: t(K.s3CtaIdle), nextAction: 'orch-derive-from-req-panel', focusTarget: 'orch-derive-from-req-panel' };
  }
  if (stageNum === 4) {
    if (stageState === 'running') return { text: t(nonSf ? K.s4RunningProfile : K.s4Running), ctaLabel: t(K.s4CtaRunning), nextAction: 'clean-panel-tests', focusTarget: 'clean-panel-tests' };
    if (stageState === 'awaiting_confirm') return { text: t(K.s4Awaiting), ctaLabel: t(K.s4CtaAwaiting), nextAction: 'tests-signoff-confirm-btn', focusTarget: 'tests-signoff-confirm-btn' };
    if (stageState === 'blocked') {
      const p = STAGE4_BLOCKED_KEY_MAP[primaryBlockerCode] || STAGE4_BLOCKED_KEY_MAP.STAGE4_GATE_BLOCKED;
      return { text: t(p.text), ctaLabel: t(p.cta), nextAction: p.target, focusTarget: p.target, tone: p.tone };
    }
    if (stageState === 'done') return { text: t(nonSf ? K.s4DoneProfile : K.s4Done), ctaLabel: t(nonSf ? K.s4CtaDoneProfile : K.s4CtaDone), nextAction: 'module-tab-release', focusTarget: 'module-tab-release', navTab: 'release' };
    return { text: t(nonSf ? K.s4IdleProfile : K.s4Idle), ctaLabel: t(K.s4CtaIdle), nextAction: 'clean-panel-tests', focusTarget: 'clean-panel-tests' };
  }
  if (stageState === 'running') return { text: t(nonSf ? K.s5RunningProfile : K.s5Running), ctaLabel: t(K.s5CtaRunning), nextAction: 'release-git-and-workflow-fold', focusTarget: 'release-git-and-workflow-fold' };
  if (stageState === 'awaiting_confirm') {
    return publishedAwaitingVerify
      ? { text: t(K.s5PublishedVerify), ctaLabel: t(K.s5CtaVerify), nextAction: 'release-workflow-verify-btn', focusTarget: 'release-workflow-verify-btn' }
      : { text: t(nonSf ? K.s5AwaitingProfile : K.s5Awaiting), ctaLabel: t(K.s5CtaAwaiting), nextAction: 'release-workflow-approve-btn', focusTarget: 'release-workflow-approve-btn' };
  }
  if (stageState === 'blocked') return { text: t(nonSf ? K.s5BlockedProfile : K.s5Blocked), ctaLabel: t(K.s5CtaBlocked), nextAction: 'page-primary-release-refresh-btn', focusTarget: 'page-primary-release-refresh-btn' };
  if (stageState === 'done') return { text: t(nonSf ? K.s5DoneProfile : K.s5Done), ctaLabel: t(K.s5CtaDone), nextAction: 'clean-panel-release', focusTarget: 'clean-panel-release' };
  return { text: t(nonSf ? K.s5IdleProfile : K.s5Idle), ctaLabel: t(nonSf ? K.s5CtaIdleProfile : K.s5CtaIdle), nextAction: 'release-git-and-workflow-fold', focusTarget: 'release-git-and-workflow-fold' };
}
function deriveSingleStageRaw(stageNum, { state, snap, repoId, lp, nonSf, releaseStateOverride }) {
  const cs = state?._cleanShell || {};
  const dlg = cs.dialogue || {};
  const rq = cs.requirements || {};
  const ts = cs.tests || {};
  const rel = cs.release || {};
  const macroMap = new Map((Array.isArray(lp?.macroStages) ? lp.macroStages : []).map(s => [s.id, s]));
  const blockers = [];
  if (stageNum === 1) {
    const m = macroMap.get('clarify');
    const turns = Array.isArray(dlg.turnsByRepo?.[repoId]) ? dlg.turnsByRepo[repoId] : [];
    if (dlg.clarifyErrorByRepo?.[repoId]) blockers.push({ code: 'STAGE1_CLARIFY_ERROR', title: sanitizeBlockerText(dlg.clarifyErrorByRepo[repoId]) || t(ACTION_BAR_I18N_KEYS.s1Blocked) });
    if (m?.status === 'rework') blockers.push({ code: 'STAGE1_REWORK_REQUIRED', title: sanitizeBlockerText(m.reason) || t(ACTION_BAR_I18N_KEYS.s1Blocked) });
    if (blockers.length > 0) return { stageState: 'blocked', blockers };
    if (dlg.streamingActive || turns.some(tr => tr?.isStreaming)) return { stageState: 'running', blockers };
    const hasPending = turns.some(tr => tr?.role === 'assistant' && !tr.isStreaming && ((tr.artifactDraft && !tr._draftAppliedResult) || (tr.stopReason === 'permission_denied' && !tr._recoveryDismissed)));
    if (hasPending) return { stageState: 'awaiting_confirm', blockers };
    if (m?.status === 'completed' && snap?.configStatus !== 'unconfigured') return { stageState: 'done', blockers };
    return { stageState: 'idle', blockers };
  }
  if (stageNum === 2) {
    const m = macroMap.get('design');
    const revGate = computeActiveReviewGateState(state, snap, repoId);
    const activeRun = state?.activeReviewRunByRepo?.[repoId] || null;
    const { unarchivedPass, failedCold } = detectColdReceiptStatusInSession(dlg, repoId);
    const runStatus = String(activeRun?.status || '');
    const reqList = rq.dataByRepo?.[repoId]?.requirements || snap?.requirements || [];
    const hasReqs = (Array.isArray(reqList) && reqList.length > 0) || revGate.activeTotal > 0;
    if (revGate.changesCount > 0) blockers.push({ code: 'STAGE2_CHANGES_REQUESTED', title: t(ACTION_BAR_I18N_KEYS.s2Blocked) });
    if (revGate.unresolvedAnnotations > 0) blockers.push({ code: 'STAGE2_UNRESOLVED_ANNOTATIONS', title: t(ACTION_BAR_I18N_KEYS.s2Blocked) });
    if (runStatus === 'failed' || failedCold) blockers.push({ code: 'STAGE2_COLD_READ_FAILED', title: t(ACTION_BAR_I18N_KEYS.s2Blocked) });
    const stage2FullyCleared = hasReqs && !revGate.blocked && revGate.activeTotal > 0 && !unarchivedPass && runStatus !== 'awaiting_confirmation' && !failedCold && runStatus !== 'failed';
    if (m?.status === 'rework' && !stage2FullyCleared) blockers.push({ code: 'STAGE2_REWORK_REQUIRED', title: sanitizeBlockerText(m.reason) || t(ACTION_BAR_I18N_KEYS.s2Blocked) });
    if (blockers.length > 0) return { stageState: 'blocked', blockers };
    if (runStatus === 'awaiting_confirmation' || unarchivedPass) return { stageState: 'awaiting_confirm', blockers, hasRunArchive: runStatus === 'awaiting_confirmation' };
    if (['queued', 'running', 'fallback_retrying'].includes(runStatus)) return { stageState: 'running', blockers };
    if (revGate.blocked && hasReqs) {
      blockers.push({ code: revGate.missingIndependentReceiptCount > 0 ? 'STAGE2_MISSING_INDEPENDENT_RECEIPT' : 'STAGE2_REVIEW_PENDING', title: t(ACTION_BAR_I18N_KEYS.s2Blocked) });
      return { stageState: 'blocked', blockers };
    }
    if (m?.status === 'completed' || (hasReqs && !revGate.blocked && revGate.activeTotal > 0)) return { stageState: 'done', blockers };
    return { stageState: 'idle', blockers };
  }
  if (stageNum === 3) {
    const m = macroMap.get('build');
    const orch = state?.realOrchestration || state?.realOrchestrationByRepo?.[repoId] || null;
    const sessions = Array.isArray(orch?.sessions) ? orch.sessions : [];
    if (collectSpecStatusConflicts(orch?.milestones || [], orch?.tasks || []).hasConflict) blockers.push({ code: 'STAGE3_STATUS_CONFLICT', title: t('shell.status_conflict_blocker') });
    if (sessions.some(s => ['failed', 'blocked', 'error', 'interrupted'].includes(String(s?.status || '').toLowerCase()))) blockers.push({ code: 'STAGE3_EXEC_BLOCKED', title: t(ACTION_BAR_I18N_KEYS.s3Blocked) });
    if (m?.status === 'rework') blockers.push({ code: 'STAGE3_REWORK_REQUIRED', title: sanitizeBlockerText(m.reason) || t(ACTION_BAR_I18N_KEYS.s3Blocked) });
    if (blockers.length > 0) return { stageState: 'blocked', blockers };
    if (sessions.some(s => ['awaiting_confirm', 'awaiting_approval', 'permission_denied'].includes(String(s?.status || '').toLowerCase()))) return { stageState: 'awaiting_confirm', blockers };
    if (sessions.some(s => ['running', 'active', 'streaming'].includes(String(s?.status || '').toLowerCase())) || dlg.streamingActive) return { stageState: 'running', blockers };
    if (m?.status === 'completed') return { stageState: 'done', blockers };
    return { stageState: 'idle', blockers };
  }
  if (stageNum === 4) {
    const m = macroMap.get('verify');
    const statusPayload = ts.statusByRepo?.[repoId] || null;
    const running = ts.runStatus === 'running' || Boolean(state?._bgTestRunInfo?.running);
    const awaitingSignoff = Boolean(ts.awaitingSignoff || statusPayload?.awaitingSignoff || lp?.threeTruthGate?.awaitingManualSignoff);
    for (const b of buildStage4GateBlockers({ state, snap, lp, repoId, nonSf })) blockers.push({ code: b.code, title: b.title });
    if (running) return { stageState: 'running', blockers };
    if (blockers.length > 0) return { stageState: 'blocked', blockers };
    if (awaitingSignoff) return { stageState: 'awaiting_confirm', blockers };
    if (m?.status === 'completed') return { stageState: 'done', blockers };
    return { stageState: 'idle', blockers };
  }

  const m = macroMap.get('release');
  const gw = rel.gitWorkflowByRepo?.[repoId] || null;
  const rawReleaseState = String(releaseStateOverride || gw?.lastWorkflowRes?.releaseState || snap?.releaseState || state?.currentRelease?.releaseState || lp?.releaseState || '').trim().toUpperCase();
  const isPublished = rawReleaseState === 'PUBLISHED';
  const isVerified = rawReleaseState === 'VERIFIED';
  const isRunning = Boolean(rel.dryRunBusy || rel.draftBusy || rel.syncBusy || rel.skillpackBusy || gw?.busy);
  const preStatus = String(gw?.lastWorkflowRes?.preconditions?.status || '').toLowerCase();
  const deliverySummary = rel.deliverySummaryByRepo?.[repoId] || gw?.summary || null;

  if (isPublished) return { stageState: 'awaiting_confirm', blockers, publishedAwaitingVerify: true };
  if (preStatus === 'blocked' || preStatus === 'unknown' || gw?.lastWorkflowRes?.ok === false) {
    blockers.push({ code: 'STAGE5_RELEASE_PRECONDITION_BLOCKED', title: t(nonSf ? ACTION_BAR_I18N_KEYS.s5BlockedProfile : ACTION_BAR_I18N_KEYS.s5Blocked) });
  }
  if (m?.status === 'rework') blockers.push({ code: 'STAGE5_REWORK_REQUIRED', title: sanitizeBlockerText(m.reason) || t(nonSf ? ACTION_BAR_I18N_KEYS.s5BlockedProfile : ACTION_BAR_I18N_KEYS.s5Blocked) });
  if (blockers.length > 0) return { stageState: 'blocked', blockers };
  if (isRunning) return { stageState: 'running', blockers };
  if (gw?.planDigest && !isVerified) return { stageState: 'awaiting_confirm', blockers, publishedAwaitingVerify: false };
  if (isVerified || m?.status === 'completed') return { stageState: 'done', blockers };
  if (snap?.configStatus !== 'unconfigured' && nonSf && !(deliverySummary?.allPassed || deliverySummary?.ready === true)) {
    blockers.push({ code: 'STAGE5_DELIVERY_UNREADY', title: t(ACTION_BAR_I18N_KEYS.s5BlockedProfile) });
    return { stageState: 'blocked', blockers };
  }
  return { stageState: 'idle', blockers };
}

function resolveActiveRunId(input, state, repoId) {
  if (typeof input?.activeRunId === 'string') return input.activeRunId.trim();
  const cs = state?._cleanShell || {};
  const revRun = state?.activeReviewRunByRepo?.[repoId] || null;
  const buckets = cs.dialogue?.sessionBucketsByKey && typeof cs.dialogue.sessionBucketsByKey === 'object' ? Object.values(cs.dialogue.sessionBucketsByKey) : [];
  const activeBucketRunId = buckets.find(b => b && b.streamingActive && b.activeRunId)?.activeRunId || '';
  const cand = cs.dialogue?.activeRunId
    || activeBucketRunId
    || (revRun && ['queued', 'running', 'fallback_retrying'].includes(revRun.status) ? (revRun.runId || revRun.id) : '')
    || (cs.tests?.runStatus === 'running' ? cs.tests.activeJobId : '')
    || '';
  return String(cand || '').trim();
}

function resolveFreshness(input, state, snap, repo) {
  if (input && Object.hasOwn(input, 'freshnessOverride') && input.freshnessOverride !== undefined) return input.freshnessOverride;
  if (state?.streamDegraded || state?.connectionState === 'degraded') return 'stale';
  if (state?.realRepoLoading || state?.repoSyncing || (state && state.bootLoaded === false)) return 'loading';
  if (repo && snap && snap.repoId && repo.id && snap.repoId !== repo.id) return 'loading';
  return 'live';
}

function computeMonotonicStateRev(state, signature, explicitRev) {
  const prevRev = Number.isInteger(state?._studioObservationRev) && state._studioObservationRev >= 0 ? state._studioObservationRev : 0;
  if (explicitRev !== undefined && explicitRev !== null) {
    const n = Number(explicitRev);
    const next = Number.isInteger(n) && n >= 0 ? Math.max(prevRev, n) : prevRev;
    if (state && typeof state === 'object') {
      state._studioObservationRev = next;
      state._studioObservationSig = signature;
    }
    return next;
  }
  if (!state || typeof state !== 'object') return prevRev;
  if (state._studioObservationSig === undefined) {
    state._studioObservationSig = signature;
    state._studioObservationRev = prevRev;
    return prevRev;
  }
  if (state._studioObservationSig !== signature) {
    state._studioObservationSig = signature;
    state._studioObservationRev = prevRev + 1;
  }
  return state._studioObservationRev;
}

export function deriveStageObservation(input = {}) {
  const state = input.state || null;
  const snap = input.snap || state?.snap || null;
  const repoId = String(input.repoId || state?.repoId || snap?.repoId || '').trim();
  const repo = input.repo || (Array.isArray(state?.repos) ? state.repos.find(r => r && r.id === repoId) : null) || null;
  const lp = input.lifecycleProgress || snap?.lifecycleProgress || state?.lifecycleProgress || null;
  const cleanTab = String(input.cleanTab || state?.cleanTab || 'dialogue').trim();
  const stageMeta = CLEAN_TAB_TO_STAGE[cleanTab] || null;
  const nonSf = isNonSkillFamilyProfile(state, snap, lp);
  const roConsumer = isColleagueOrLockedConsumer(input);

  const stagesById = {};
  for (const [sid, sNum] of Object.entries(STAGE_ID_TO_NUM)) {
    const raw = deriveSingleStageRaw(sNum, { state, snap, repoId, lp, nonSf, releaseStateOverride: sNum === 5 ? input.releaseState : undefined });
    const norm = normalizeStateAndFreshness(raw.stageState, 'live');
    stagesById[sid] = {
      stageId: sid, stageNum: sNum, stageState: norm.stageState,
      tabGlyph: mapStageStateToTabGlyph(norm.stageState), tabAttr: mapStageStateToTabAttr(norm.stageState),
      blockers: raw.blockers, publishedAwaitingVerify: Boolean(raw.publishedAwaitingVerify), hasRunArchive: Boolean(raw.hasRunArchive),
    };
  }

  const globalIssues = normalizeGlobalHealthIssues(input.globalHealthIssues, { state, snap, repo, lifecycleProgress: lp, isReadOnlyConsumer: roConsumer });
  const activeStageNum = stageMeta ? stageMeta.stageNum : null;
  const activeStageId = stageMeta ? stageMeta.stageId : null;
  const activeStageRaw = activeStageId ? stagesById[activeStageId] : null;
  const rawStageState = Object.hasOwn(input, 'stageStateOverride') && input.stageStateOverride !== undefined
    ? input.stageStateOverride
    : (activeStageRaw ? activeStageRaw.stageState : 'idle');
  const { stageState, freshness, invalidEnum } = normalizeStateAndFreshness(rawStageState, resolveFreshness(input, state, snap, repo));

  const stageBlockers = [
    ...(invalidEnum ? [{ code: 'STAGE_STATE_INVALID_ENUM', title: t(ACTION_BAR_I18N_KEYS.invalidStateBlocker), source: 'stage' }] : []),
    ...((activeStageRaw?.blockers || []).map(b => ({ ...b, source: 'stage' }))),
  ];

  const topGlobal = globalIssues[0] || null;
  const globalTargetStageNum = topGlobal && Number.isInteger(topGlobal.targetStageNum) ? topGlobal.targetStageNum : null;
  const globalTargetTab = String(topGlobal?.targetTab || '').trim() || (globalTargetStageNum ? (STAGE_NUM_TO_CLEAN_TAB[globalTargetStageNum] || null) : null);
  const deferReworkForStageBlocker = Boolean(
    topGlobal && topGlobal.code === 'GLOBAL_REWORK_ALERT' && activeStageNum >= 1 && activeStageNum <= 4 && stageBlockers.length > 0,
  );
  const orderedSourceBlockers = deferReworkForStageBlocker ? [...stageBlockers, ...globalIssues] : [...globalIssues, ...stageBlockers];
  const seenGlobalCodes = new Set();
  const seenStageCodes = new Set();
  const seenKeys = new Set();
  const allBlockers = [];
  for (const item of orderedSourceBlockers) {
    if (!item || !item.code) continue;
    if (item.source === 'stage') {
      const equiv = STAGE_TO_GLOBAL_BLOCKER_EQUIVALENTS[item.code] || '';
      if (seenStageCodes.has(item.code) || (equiv && (seenKeys.has(`g:${equiv}`) || seenGlobalCodes.has(equiv)))) continue;
      seenStageCodes.add(item.code);
      if (equiv) seenKeys.add(`g:${equiv}`);
      allBlockers.push(item);
      continue;
    }
    const key = `g:${item.code}`;
    const identityKey = `${key}:${item.id || ''}`;
    if (seenKeys.has(key) || seenKeys.has(identityKey)) continue;
    seenGlobalCodes.add(item.code);
    seenKeys.add(identityKey);
    allBlockers.push(item);
  }

  const stageCopy = activeStageNum
    ? buildStageCopyAndAction(activeStageNum, stageState, {
        nonSf, publishedAwaitingVerify: Boolean(activeStageRaw?.publishedAwaitingVerify), hasRunArchive: Boolean(activeStageRaw?.hasRunArchive),
        primaryBlockerCode: activeStageRaw?.blockers?.[0]?.code || '',
      })
    : { text: '', ctaLabel: '', nextAction: '', focusTarget: '' };

  const globalAlertActive = Boolean(topGlobal && !deferReworkForStageBlocker);
  const alertTone = globalAlertActive
    ? ((topGlobal?.severity === 'warn' || topGlobal?.code === 'GLOBAL_REWORK_ALERT') ? 'amber' : 'rose')
    : (stageCopy.tone || (stageState === 'blocked' ? 'rose' : ''));
  let displayMessage = stageCopy.text, ctaLabel = stageCopy.ctaLabel, ctaFocusTarget = stageCopy.focusTarget || stageCopy.nextAction || '';
  let nextBlocker = '', nextBlockerCode = '', nextAction = stageCopy.nextAction || '';
  if (globalAlertActive) {
    const isPendingConfirmIssue = topGlobal.id === 'pending-confirm' || topGlobal.nextAction === 'topbar-health-jump-pending-confirm';
    const samePagePendingConfirm = Boolean(isPendingConfirmIssue && activeStageNum !== null && activeStageNum === globalTargetStageNum);
    const samePageS1 = activeStageNum === 1 && topGlobal.code === 'GLOBAL_REWORK_ALERT' && (
      globalTargetStageNum === 1
      || (!globalTargetStageNum && (topGlobal.id === 'pending-confirm' || topGlobal.ctaLabel === t('shell.go_stage') || topGlobal.ctaLabel === getGoStageCtaLabel(1) || topGlobal.nextAction === 'topbar-health-jump-pending-confirm' || topGlobal.nextAction === 'topbar-health-jump-rework'))
    );
    const samePageS2 = activeStageNum === 2 && topGlobal.code === 'GLOBAL_STAGE2_REVIEW_PENDING';
    displayMessage = topGlobal.title; nextBlocker = topGlobal.title; nextBlockerCode = topGlobal.code;
    if (samePagePendingConfirm) {
      ctaLabel = t(ACTION_BAR_I18N_KEYS.locatePendingRev);
      nextAction = 'other-sessions-pending-confirm-fold';
    } else {
      ctaLabel = samePageS1 ? t(ACTION_BAR_I18N_KEYS.locatePendingRev) : (samePageS2 ? t(ACTION_BAR_I18N_KEYS.locateNextPendingDoc) : (topGlobal.ctaLabel || t(ACTION_BAR_I18N_KEYS.globalCtaDefault)));
      nextAction = samePageS1 ? 'other-sessions-pending-confirm-fold' : (samePageS2 ? 'stage2-locate-next-pending-doc' : topGlobal.nextAction);
    }
    ctaFocusTarget = nextAction;
  } else if (stageBlockers.length > 0) {
    nextBlocker = stageBlockers[0].title; nextBlockerCode = stageBlockers[0].code;
    if (invalidEnum) displayMessage = stageBlockers[0].title;
  }

  const nextActionKind = resolveActionKindForControl(nextAction);
  const totalPendingCount = allBlockers.length;
  const extraPendingCount = totalPendingCount > 1 ? (totalPendingCount - 1) : 0;
  const activeRunId = resolveActiveRunId(input, state, repoId);
  const signature = [cleanTab, stageState, freshness, activeRunId, nextBlockerCode, nextAction, nextActionKind, String(extraPendingCount)].join('|');
  const stateRev = computeMonotonicStateRev(state, signature, input.stateRev);

  const attributes = Object.freeze({
    'data-studio-stage-state': stageState,
    'data-studio-freshness': freshness,
    'data-studio-state-rev': String(stateRev),
    'data-studio-active-run-id': activeRunId,
    'data-studio-next-blocker': sanitizeBlockerText(nextBlocker),
    'data-studio-next-blocker-code': nextBlockerCode,
    'data-studio-next-action': nextAction,
    'data-studio-next-action-kind': nextActionKind,
  });

  return {
    visible: Boolean(!roConsumer && stageMeta !== null),
    mountAttributes: Boolean(!roConsumer),
    isReadOnlyConsumer: roConsumer,
    cleanTab, stageNum: activeStageNum, stageId: activeStageId, stageState,
    tabGlyph: mapStageStateToTabGlyph(stageState), tabAttr: mapStageStateToTabAttr(stageState),
    freshness, stateRev, activeRunId, nextBlocker: attributes['data-studio-next-blocker'],
    nextBlockerCode, nextAction, nextActionKind, displayMessage, ctaLabel, ctaFocusTarget, alertTone,
    ctaActionKind: 'auto', navTab: globalAlertActive ? (globalTargetTab && globalTargetStageNum !== activeStageNum ? globalTargetTab : null) : (stageCopy.navTab || null),
    globalAlertActive, topGlobalIssue: topGlobal, allBlockers, totalPendingCount, extraPendingCount, stagesById, attributes,
  };
}

export function applyStageObservationAttributes(hostEl, observation) {
  if (!hostEl) return;
  if (!observation || observation.mountAttributes !== true) {
    for (const attr of STUDIO_OBSERVATION_ATTRS) hostEl.removeAttribute?.(attr);
    return;
  }
  for (const attr of STUDIO_OBSERVATION_ATTRS) {
    const nextVal = String(observation.attributes?.[attr] ?? '');
    if (hostEl.getAttribute?.(attr) !== nextVal) hostEl.setAttribute?.(attr, nextVal);
  }
}

export function expandAncestorDetails(node) {
  for (let cur = node?.parentNode || null; cur; cur = cur.parentNode || null) {
    if (String(cur.tagName || '').toLowerCase() === 'details') cur.open = true;
  }
}

const STAGE_TARGET_FALLBACK_SELECTORS = Object.freeze([
  '[data-testid="stage-primary-cta"]', '[data-testid="raw-req-add-btn"]',
  '[data-testid="page-primary-cta"]', 'button.st-btn-primary:not([disabled])',
]);

function isVisibleActionTarget(el) {
  if (!el || el.hidden || el.disabled || el.offsetParent === null || el.closest?.('[hidden]')) return false;
  return el.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) !== false;
}

export function focusStageTargetElement(doc, targetTestId, { navTab = null, onOpenTab = null, onGlobalJump = null, onFallbackPopover = null } = {}) {
  if (typeof onGlobalJump === 'function') { onGlobalJump(); return true; }
  if (navTab && typeof onOpenTab === 'function') { onOpenTab(navTab); return true; }
  if (!doc) return false;
  let target = targetTestId ? (doc.querySelector?.(`[data-testid="${targetTestId}"]`) || doc.getElementById?.(targetTestId) || null) : null;
  if (!target && targetTestId === 'other-sessions-pending-confirm-fold') {
    target = doc.querySelector?.('[data-testid="session-txn-diff-card"]') || null;
  }
  if (!target && targetTestId === 'stage2-locate-next-pending-doc') {
    target = doc.querySelector?.('[data-testid="reader-missing-independent-review-strip"], [data-testid="stage2-cold-review-inline-host"], #st-panel-review .st-review-sidebar') || null;
  }
  if (!target && targetTestId === 'topbar-health-jump-guard') {
    target = doc.querySelector?.('[data-testid="guard-repair-btn"]:not([hidden])') || doc.getElementById?.('topbar-guard-health-panel') || doc.getElementById?.('st-topbar-health-btn') || null;
  }
  if (!target) {
    const host = doc.getElementById?.('cleanShellHost') || doc.querySelector?.('#cleanShellHost') || null;
    if (host) {
      for (const sel of STAGE_TARGET_FALLBACK_SELECTORS) {
        const hit = [...(host.querySelectorAll?.(sel) || [])].find(isVisibleActionTarget) || null;
        if (hit) { target = hit; break; }
      }
    }
  }
  if (!target) {
    if (typeof onFallbackPopover === 'function') { onFallbackPopover(); return true; }
    return false;
  }
  expandAncestorDetails(target);
  if (String(target.tagName || '').toLowerCase() === 'details') target.open = true;
  target.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  target.setAttribute?.('data-action-bar-located', String(Date.now()));
  const focusable = target.querySelector?.('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), summary') || target;
  const fTag = String(focusable.tagName || '').toLowerCase();
  const isNativeFocusable = (
    (['button', 'input', 'textarea', 'select', 'summary'].includes(fTag) && !focusable.disabled)
    || (fTag === 'a' && Boolean(focusable.getAttribute?.('href')))
  );
  const hasTabIndex = focusable.getAttribute?.('tabindex') !== null && focusable.getAttribute?.('tabindex') !== undefined;
  if (!isNativeFocusable && !hasTabIndex) focusable.setAttribute?.('tabindex', '-1');
  focusable.focus?.({ preventScroll: false });
  return true;
}

function getStateBadgeMeta(stageState) {
  const K = ACTION_BAR_I18N_KEYS;
  if (stageState === 'done') return { label: t(K.stateDone), tone: 'emerald' };
  if (stageState === 'blocked') return { label: t(K.stateBlocked), tone: 'rose' };
  if (stageState === 'awaiting_confirm') return { label: t(K.stateAwaiting), tone: 'amber' };
  if (stageState === 'running') return { label: t(K.stateRunning), tone: 'indigo' };
  return { label: t(K.stateIdle), tone: 'zinc' };
}

export function renderStageActionBar(doc, observation, { onOpenTab = null, onLocateTarget = null } = {}) {
  if (!doc || !observation || !observation.visible) return null;
  const { mk, badge } = createDom(doc);
  const K = ACTION_BAR_I18N_KEYS;
  const barDisplayState = observation.globalAlertActive
    ? (observation.topGlobalIssue?.code === 'GLOBAL_REWORK_ALERT' ? 'awaiting_confirm' : 'blocked')
    : observation.stageState;
  const alertTone = observation.alertTone || (barDisplayState === 'blocked' ? 'rose' : '');
  const visualState = barDisplayState === 'blocked' && alertTone === 'amber' ? 'awaiting_confirm' : barDisplayState;
  const bar = mk('div', null, `st-stage-action-bar is-${visualState}`);
  bar.setAttribute('data-testid', 'stage-action-bar');
  bar.setAttribute('data-stage-num', String(observation.stageNum || ''));
  bar.setAttribute('data-stage-tone', alertTone || '');
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', t(K.regionLabel));

  const badgeMeta = barDisplayState === 'blocked' && alertTone === 'amber'
    ? { label: t(K.stateBlocked), tone: 'amber' }
    : getStateBadgeMeta(barDisplayState);
  const statusBadge = badge(badgeMeta.label, badgeMeta.tone, { withDot: true });
  statusBadge.classList?.add?.('st-stage-action-badge');
  statusBadge.setAttribute('data-testid', 'stage-action-bar-badge');

  const textEl = mk('span', observation.displayMessage || '', 'st-stage-action-text');
  textEl.setAttribute('data-testid', 'stage-action-bar-text');
  if (observation.displayMessage) textEl.title = observation.displayMessage;

  const controls = mk('div', null, 'st-stage-action-controls');
  const popoverId = 'st-stage-action-bar-popover';
  const detailsLabel = observation.extraPendingCount > 0
    ? t('shell.action_bar_more_pending', { count: observation.extraPendingCount })
    : t(K.detailsBtn);
  const detailsBtn = mk('button', detailsLabel, 'st-btn st-btn-xs st-stage-action-details-btn');
  detailsBtn.type = 'button';
  detailsBtn.setAttribute('data-testid', 'stage-action-bar-details-btn');
  detailsBtn.setAttribute('data-action-kind', 'auto');
  detailsBtn.setAttribute('aria-expanded', 'false');
  detailsBtn.setAttribute('aria-controls', popoverId);

  const ctaBtn = mk('button', observation.ctaLabel || t(K.globalCtaDefault), 'st-btn st-btn-xs st-stage-action-cta');
  ctaBtn.type = 'button';
  ctaBtn.setAttribute('data-testid', 'stage-action-bar-cta');
  ctaBtn.setAttribute('data-action-kind', 'auto');
  if (observation.ctaFocusTarget) ctaBtn.setAttribute('data-target-testid', observation.ctaFocusTarget);
  ctaBtn.addEventListener('click', () => {
    if (typeof onLocateTarget === 'function') { if (!popover.hidden) closePopover(false); onLocateTarget(observation); return; }
    let usedFallback = false;
    focusStageTargetElement(doc, observation.ctaFocusTarget, {
      navTab: observation.navTab, onOpenTab,
      onGlobalJump: observation.globalAlertActive ? observation.topGlobalIssue?.onJump : null,
      onFallbackPopover: () => { usedFallback = true; if (popover.hidden) togglePopover(); closeBtn.focus?.(); },
    });
    if (!usedFallback && !popover.hidden) closePopover(false);
  });
  controls.append(detailsBtn, ctaBtn);

  const liveEl = mk('span', observation.displayMessage || '', 'st-sr-only');
  liveEl.setAttribute('aria-live', 'polite');
  liveEl.setAttribute('aria-atomic', 'true');
  liveEl.setAttribute('data-testid', 'stage-action-bar-live');

  const popover = mk('div', null, 'st-stage-action-popover');
  popover.id = popoverId;
  popover.setAttribute('data-testid', 'stage-action-bar-popover');
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', t(K.popoverTitle));
  popover.hidden = true;

  const popHead = mk('div', null, 'st-stage-action-popover-head');
  popHead.append(mk('strong', t(K.popoverTitle)));
  const closeBtn = mk('button', t(K.popoverClose), 'st-btn st-btn-xs st-stage-action-popover-close');
  closeBtn.type = 'button';
  closeBtn.setAttribute('data-testid', 'stage-action-bar-popover-close');
  closeBtn.setAttribute('data-action-kind', 'auto');
  popHead.append(closeBtn);
  popover.append(popHead);

  const sourceLine = mk('div', t(observation.globalAlertActive ? K.sourceGlobal : K.sourceStage), 'st-muted-xs');
  sourceLine.setAttribute('data-testid', 'stage-action-bar-popover-source');
  const fullMsg = mk('div', observation.displayMessage || '', 'st-stage-action-popover-msg');
  fullMsg.setAttribute('data-testid', 'stage-action-bar-popover-message');
  popover.append(sourceLine, fullMsg);

  if (observation.nextBlockerCode) {
    const codeLine = mk('div', t('shell.action_bar_popover_code_label', { code: observation.nextBlockerCode }), 'st-muted-xs st-tabular');
    codeLine.setAttribute('data-testid', 'stage-action-bar-popover-code');
    popover.append(codeLine);
  }
  if (observation.nextActionKind) {
    const kindLine = mk('div', t(observation.nextActionKind === 'human_approval' ? K.kindHuman : K.kindAuto), 'st-muted-xs');
    kindLine.setAttribute('data-testid', 'stage-action-bar-popover-kind');
    popover.append(kindLine);
  }
  if (observation.allBlockers.length > 1) {
    const listWrap = mk('div', null, 'st-stage-action-popover-list');
    listWrap.setAttribute('data-testid', 'stage-action-bar-popover-blockers');
    listWrap.append(mk('div', t('shell.action_bar_popover_more_heading', { count: observation.allBlockers.length - 1 }), 'st-muted-xs'));
    for (const item of observation.allBlockers.slice(1)) {
      const row = mk('div', `${item.title} (${item.code})`, 'st-stage-action-popover-item');
      row.setAttribute('data-blocker-code', item.code);
      listWrap.append(row);
    }
    popover.append(listWrap);
  }

  const onOutsideClick = ev => {
    if (bar.isConnected === false || popover.hidden) { doc.removeEventListener?.('click', onOutsideClick); return; }
    const tNode = ev?.target || null;
    if (tNode && (tNode === popover || tNode === detailsBtn || tNode === ctaBtn || popover.contains?.(tNode) || detailsBtn.contains?.(tNode) || ctaBtn.contains?.(tNode))) return;
    closePopover(false);
  };
  const closePopover = (restoreFocus = true) => {
    popover.hidden = true;
    detailsBtn.setAttribute('aria-expanded', 'false');
    doc.removeEventListener?.('click', onOutsideClick);
    if (restoreFocus) detailsBtn.focus?.();
  };
  const togglePopover = () => {
    if (!popover.hidden) { closePopover(true); return; }
    popover.hidden = false;
    detailsBtn.setAttribute('aria-expanded', 'true');
    doc.addEventListener?.('click', onOutsideClick);
  };
  detailsBtn.addEventListener('click', togglePopover);
  detailsBtn.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && !popover.hidden) { ev.preventDefault?.(); closePopover(true); }
    else if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault?.(); togglePopover(); }
  });
  popover.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') { ev.preventDefault?.(); closePopover(true); }
  });
  closeBtn.addEventListener('click', () => closePopover(true));
  bar._cleanupActionBarListeners = () => doc.removeEventListener?.('click', onOutsideClick);

  bar.append(statusBadge, textEl, controls, liveEl, popover);
  return bar;
}

export function mountStageActionBarInHost(doc, cleanHost, observation, handlers = {}) {
  if (!doc || !cleanHost) return null;
  applyStageObservationAttributes(cleanHost, observation);
  for (const old of [...(cleanHost.querySelectorAll?.('[data-testid="stage-action-bar"]') || [])]) { old._cleanupActionBarListeners?.(); old.remove?.(); }
  if (!observation?.visible) { syncInPageReviewGateBannerDedup(cleanHost, observation); return null; }
  const bar = renderStageActionBar(doc, observation, handlers);
  if (!bar) { syncInPageReviewGateBannerDedup(cleanHost, observation); return null; }
  const pageStack = cleanHost.querySelector?.('.st-clean-page-stack') || cleanHost;
  const anchor = pageStack.querySelector?.('.st-stage2-s1-header') || pageStack.querySelector?.('[data-testid="clean-page-inline-subtitle"]') || null;
  if (anchor && anchor.parentNode === pageStack && typeof pageStack.insertBefore === 'function') pageStack.insertBefore(bar, anchor.nextSibling || null);
  else if (typeof pageStack.prepend === 'function') pageStack.prepend(bar);
  else if (typeof pageStack.insertBefore === 'function') pageStack.insertBefore(bar, pageStack.firstChild || null);
  else pageStack.append?.(bar);
  syncInPageReviewGateBannerDedup(cleanHost, observation);
  return bar;
}
