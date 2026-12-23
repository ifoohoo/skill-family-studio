// @requirement REQ-STUDIO-024
// @feature STU025
// @scenario S-030
// @design design-studio-ui-architecture

import { t } from '../../i18n.mjs';
export function describeBlindEvalMissingReason(selectedRuntimeLlm) {
  return selectedRuntimeLlm === 'required'
    ? t('release.not_yet_done_blind_eval_verify_dependency_model_tool_passed_blind_eval')
    : t('release.not_yet_done_blind_eval_verify_doc_project_skipped');
}

export function applyOptimisticRuntimeLlmToLifecycleProgress(lp, nextRuntimeLlm, { rawBlindEvalPassed = null } = {}) {
  if (!lp || typeof lp !== 'object') return lp;
  if (lp.exitGatePolicy && lp.exitGatePolicy !== 'skill-family-three-truth') return lp;
  const normalized = nextRuntimeLlm === 'required' ? 'required' : 'none';
  const prevGate = lp.threeTruthGate && typeof lp.threeTruthGate === 'object'
    ? lp.threeTruthGate
    : {};
  const isPureDocsExempt = Boolean(prevGate.isPureDocsExempt === true);
  const truth1Ok = prevGate.truth1ReviewAndReturnsOk !== false;
  const truth2Ok = Boolean(prevGate.truth2TestsOk === true);
  const webUsabilityOk = prevGate.webUsabilityOk !== false;
  const isDeterministicScriptExempt = normalized === 'none' && !isPureDocsExempt;
  const effectiveRawBlindEval = typeof rawBlindEvalPassed === 'boolean'
    ? rawBlindEvalPassed
    : Boolean(prevGate.details?.blindEvalPassed === true && (
      !prevGate.details?.expectedCompositeFingerprint
      || prevGate.details?.blindEvalFingerprint === prevGate.details?.expectedCompositeFingerprint
    ));
  const truth3BlindEvalOk = Boolean(
    isPureDocsExempt
    || (isDeterministicScriptExempt && truth2Ok)
    || effectiveRawBlindEval,
  );
  const passed = Boolean(truth1Ok && truth2Ok && truth3BlindEvalOk && webUsabilityOk);

  const prevReasons = Array.isArray(lp.reworkReasons) ? lp.reworkReasons : [];
  const filteredReasons = prevReasons.filter(r => !String(r || '').includes(t('release.blind_eval')));
  if (!truth3BlindEvalOk && !isDeterministicScriptExempt) {
    filteredReasons.push(describeBlindEvalMissingReason(normalized));
  }

  const nextGate = {
    ...prevGate,
    declaredRuntimeLlm: normalized,
    isDeterministicScriptExempt,
    truth3BlindEvalOk,
    truth3ExemptReason: isPureDocsExempt ? 'pure_docs' : (isDeterministicScriptExempt ? 'deterministic_script' : null),
    passed,
    canRelease: passed,
    canRecoverFromRework: passed,
  };

  let nextMacroStages = lp.macroStages;
  if (Array.isArray(lp.macroStages)) {
    nextMacroStages = lp.macroStages.map(stage => {
      if (!stage || (stage.id !== 'verify' && stage.id !== 'release')) return stage;
      if (stage.id === 'verify') {
        const nextVerifyStatus = passed
          ? 'completed'
          : (stage.status === 'completed' ? 'rework' : stage.status);
        return {
          ...stage,
          status: nextVerifyStatus,
          reason: nextVerifyStatus === 'rework' ? (filteredReasons[0] || stage.reason || null) : null,
        };
      }
      return {
        ...stage,
        reason: stage.status === 'rework' ? (filteredReasons[0] || stage.reason || null) : stage.reason,
      };
    });
  }

  return {
    ...lp,
    threeTruthGate: nextGate,
    reworkReasons: filteredReasons,
    macroStages: nextMacroStages,
  };
}
