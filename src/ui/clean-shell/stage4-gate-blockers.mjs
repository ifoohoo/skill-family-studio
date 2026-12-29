// @requirement REQ-STUDIO-041
// @spec SPEC-STUDIO-20261225-2
// 阶段④退出门禁与顶栏/行动条精确文案、琥珀色定位目标派生。

import { t } from '../../i18n.mjs';

export const STAGE4_BLOCKED_I18N_KEYS = Object.freeze({
  s4Blocked: 'shell.action_bar_s4_blocked',
  s4CtaBlocked: 'shell.action_bar_s4_cta_blocked',
  s4BlockedProfile: 'shell.action_bar_s4_blocked_profile',
  s4CtaBlockedProfile: 'shell.action_bar_s4_cta_blocked_profile',
  s4BlockedRework: 'shell.action_bar_s4_blocked_rework',
  s4CtaBlockedRework: 'shell.action_bar_s4_cta_blocked_rework',
  s4BlockedBlindEval: 'shell.action_bar_s4_blocked_blind_eval',
  s4CtaBlockedBlindEval: 'shell.action_bar_s4_cta_blocked_blind_eval',
  s4BlockedWebUsability: 'shell.action_bar_s4_blocked_web_usability',
  s4CtaBlockedWebUsability: 'shell.action_bar_s4_cta_blocked_web_usability',
  s4BlockedCausalUnmanaged: 'shell.action_bar_s4_blocked_causal_unmanaged',
  s4CtaBlockedCausalUnmanaged: 'shell.action_bar_s4_cta_blocked_causal_unmanaged',
  s4BlockedGate: 'shell.action_bar_s4_blocked_gate',
  s4CtaBlockedGate: 'shell.action_bar_s4_cta_blocked_gate',
});

export const STAGE4_BLOCKED_KEY_MAP = Object.freeze({
  STAGE4_TESTS_FAILED: Object.freeze({
    text: STAGE4_BLOCKED_I18N_KEYS.s4Blocked,
    cta: STAGE4_BLOCKED_I18N_KEYS.s4CtaBlocked,
    target: 'clean-panel-tests',
    tone: 'rose',
  }),
  STAGE4_PROFILE_GATES_UNSATISFIED: Object.freeze({
    text: STAGE4_BLOCKED_I18N_KEYS.s4BlockedProfile,
    cta: STAGE4_BLOCKED_I18N_KEYS.s4CtaBlockedProfile,
    target: 'profile-exit-gates-card',
    tone: 'amber',
  }),
  STAGE4_REWORK_REQUIRED: Object.freeze({
    text: STAGE4_BLOCKED_I18N_KEYS.s4BlockedRework,
    cta: STAGE4_BLOCKED_I18N_KEYS.s4CtaBlockedRework,
    target: 'tests-three-track-hub',
    tone: 'amber',
  }),
  STAGE4_BLIND_EVAL_UNVERIFIED: Object.freeze({
    text: STAGE4_BLOCKED_I18N_KEYS.s4BlockedBlindEval,
    cta: STAGE4_BLOCKED_I18N_KEYS.s4CtaBlockedBlindEval,
    target: 'clean-blind-eval-card',
    tone: 'amber',
  }),
  STAGE4_WEB_USABILITY_BLOCKED: Object.freeze({
    text: STAGE4_BLOCKED_I18N_KEYS.s4BlockedWebUsability,
    cta: STAGE4_BLOCKED_I18N_KEYS.s4CtaBlockedWebUsability,
    target: 'web-usability-panel',
    tone: 'amber',
  }),
  STAGE4_CAUSAL_UNMANAGED_EDITS: Object.freeze({
    text: STAGE4_BLOCKED_I18N_KEYS.s4BlockedCausalUnmanaged,
    cta: STAGE4_BLOCKED_I18N_KEYS.s4CtaBlockedCausalUnmanaged,
    target: 'causal-acceptance-card',
    tone: 'amber',
  }),
  STAGE4_GATE_BLOCKED: Object.freeze({
    text: STAGE4_BLOCKED_I18N_KEYS.s4BlockedGate,
    cta: STAGE4_BLOCKED_I18N_KEYS.s4CtaBlockedGate,
    target: 'clean-panel-tests',
    tone: 'amber',
  }),
});

export function buildStage4GateBlockers({ state, snap, lp, repoId = '', nonSf = false } = {}) {
  const cs = state?._cleanShell || {};
  const ts = cs.tests || {};
  const rel = cs.release || {};
  const statusPayload = ts.statusByRepo?.[repoId] || null;
  const failed = ts.runStatus === 'failed'
    || snap?.testSummary?.verdict === 'FAIL'
    || Number(ts.severeBlockerCount ?? snap?.testSummary?.severeBlockerCount ?? 0) > 0;
  const out = [];
  const push = code => {
    const preset = STAGE4_BLOCKED_KEY_MAP[code] || STAGE4_BLOCKED_KEY_MAP.STAGE4_GATE_BLOCKED;
    out.push({
      code,
      title: t(preset.text),
      ctaLabel: t(preset.cta),
      focusTarget: preset.target,
      tone: preset.tone,
    });
  };
  if (failed) {
    push('STAGE4_TESTS_FAILED');
    return out;
  }
  if ((snap || state?.snap)?.configStatus === 'unconfigured') {
    return out;
  }
  const profileExitGates = lp?.profileExitGates || null;
  if (nonSf && profileExitGates?.allPassed !== true) {
    push('STAGE4_PROFILE_GATES_UNSATISFIED');
  }
  const tt = lp?.threeTruthGate || statusPayload?.threeTruthGate || snap?.lifecycleProgress?.threeTruthGate || null;
  const blindExempt = tt?.isPureDocsExempt === true
    || (tt?.isDeterministicScriptExempt === true && tt?.truth2TestsOk !== false);
  if (tt && tt.truth3BlindEvalOk === false && !blindExempt) {
    push('STAGE4_BLIND_EVAL_UNVERIFIED');
  }
  const wu = tt?.webUsability || null;
  if (wu && (wu.blocked === true || String(wu.stageDecision || '').toUpperCase() === 'BLOCKED')) {
    push('STAGE4_WEB_USABILITY_BLOCKED');
  }
  const causal = rel.deliverySummaryByRepo?.[repoId]?.causalAcceptance
    || rel.lastCausalAcceptanceByRepo?.[repoId]
    || null;
  const causalUnmanaged = String(causal?.verdict || '') === 'UNMANAGED_EDITS'
    || (Array.isArray(causal?.rows) && causal.rows.some(row => String(row?.verdict || '') === 'UNMANAGED_EDITS'));
  if (causalUnmanaged) {
    push('STAGE4_CAUSAL_UNMANAGED_EDITS');
  }
  const macroVerify = (Array.isArray(lp?.macroStages) ? lp.macroStages : []).find(stage => stage && stage.id === 'verify');
  if (macroVerify?.status === 'rework' && out.length === 0) {
    push('STAGE4_REWORK_REQUIRED');
  }
  return out;
}

function inferNonSkillFamilyProfile(snap, lp) {
  const profileContext = snap?.profileContext || null;
  const exitGatePolicy = lp?.exitGatePolicy || profileContext?.exitGatePolicy || '';
  if (exitGatePolicy && exitGatePolicy !== 'skill-family-three-truth') return true;
  if (profileContext?.hasSkillFamilyPack === false) return true;
  const declaredSpecs = Array.isArray(profileContext?.declaredSpecs) ? profileContext.declaredSpecs : [];
  return declaredSpecs.length > 0 && !declaredSpecs.some(spec => String(spec || '').startsWith('skill-family'));
}

export function resolveStage4TopbarGateIssue({ state, snap, lp, repoId = '', nonSf = undefined } = {}) {
  const isNonSf = typeof nonSf === 'boolean' ? nonSf : inferNonSkillFamilyProfile(snap || state?.snap, lp);
  const blockers = buildStage4GateBlockers({ state, snap, lp, repoId, nonSf: isNonSf });
  const first = blockers[0] || null;
  if (!first || first.code === 'STAGE4_TESTS_FAILED') return null;
  return {
    priority: 4.1,
    severity: 'warn',
    code: 'GLOBAL_STAGE4_GATE_BLOCKED',
    title: first.title,
    detail: t('shell.stage4_gate_blocked_detail'),
    ctaLabel: first.ctaLabel,
    nextAction: first.focusTarget,
    focusTarget: first.focusTarget,
    blockerCode: first.code,
  };
}

export function createStage4TopbarHealthIssue({ state, snap, lp, repoId = '', nonSf = undefined, onClose = null, onSwitchTab = null } = {}) {
  const issue = resolveStage4TopbarGateIssue({ state, snap, lp, repoId, nonSf });
  if (!issue) return null;
  const focusTarget = issue.focusTarget;
  return {
    ...issue,
    id: 'stage4-gate',
    onJump: () => {
      if (typeof onClose === 'function') onClose();
      if (state?.cleanTab !== 'tests' && typeof onSwitchTab === 'function') onSwitchTab('tests');
      const focusCard = () => {
        if (typeof document === 'undefined') return false;
        const target = document.querySelector?.(`[data-testid="${focusTarget}"]`);
        if (!target) return false;
        if (String(target.tagName || '').toLowerCase() === 'details') target.open = true;
        target.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        target.focus?.();
        return true;
      };
      if (!focusCard()) {
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focusCard);
        else if (typeof queueMicrotask === 'function') queueMicrotask(focusCard);
      }
    },
  };
}
