// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 测试模块 Tier 3 诊断折叠区：测试脚本列表、准出准则对照收据与会话轨迹防伪核验

import { resolveServerMessage, t } from '../../i18n.mjs';
import { apiJsonWithSilentCsrf } from '../app/api-and-feedback.mjs';
import {
  describeDocumentIdentity,
  formatEntityHoverTooltip,
  stripLeadingMachineIdPrefix,
} from '../../human-semantic-summary.mjs';
import {
  classifyRunItemOutcome,
  sanitizeRealInspectorCopy,
} from '../overview-ui.mjs';
import { mountStbReconciliationPanel } from '../stb-ui.mjs';
import {
  formatHumanDurationMs,
  summarizeShortCriterionTitle,
} from './state-and-tree.mjs';
import { formatDisambiguatedTestScriptDisplay } from './tests-mod-status.mjs';
import { appendRemoteBindingBadge, isRemoteNonNodeTestFile } from './tests-remote-binding-label.mjs';
import { validateApprovalReasonDraft } from './tests-v019-actions.mjs';

const APPROVAL_FAILURE_KEY_MAP = Object.freeze({
  approval_stub_missing: 'tests.approvals.reason.stub_missing',
  approval_stub_invalid_json: 'tests.approvals.reason.invalid_json',
  approval_stub_unsafe_file: 'tests.approvals.reason.unsafe_file',
  approval_stub_read_failed: 'tests.approvals.reason.read_failed',
  approval_stub_not_object: 'tests.approvals.reason.not_object',
  approval_stub_kind_invalid: 'tests.approvals.reason.kind_invalid',
  approval_stub_kind_mismatch: 'tests.approvals.reason.kind_mismatch',
  approval_stub_candidate_digest_must_be_not_applicable: 'tests.approvals.reason.relaxation_candidate_must_na',
  approval_stub_verify_inputs_digest_must_be_not_applicable: 'tests.approvals.reason.relaxation_verify_must_na',
  approval_stub_head_baseline_digest_invalid: 'tests.approvals.reason.head_baseline_invalid',
  approval_stub_head_baseline_digest_mismatch: 'tests.approvals.reason.head_baseline_mismatch',
  approval_stub_design_source_sha256_invalid: 'tests.approvals.reason.design_invalid',
  approval_stub_design_source_sha256_mismatch: 'tests.approvals.reason.design_mismatch',
  approval_stub_gate_code_digest_invalid: 'tests.approvals.reason.gate_invalid',
  approval_stub_gate_code_digest_mismatch: 'tests.approvals.reason.gate_mismatch',
  approval_stub_contract_digests_mismatch: 'tests.approvals.reason.contract_mismatch',
  approval_stub_candidate_digest_invalid: 'tests.approvals.reason.candidate_invalid',
  approval_stub_candidate_digest_mismatch: 'tests.approvals.reason.candidate_mismatch',
  approval_stub_relaxation_diff_digest_invalid: 'tests.approvals.reason.relaxation_invalid',
  approval_stub_relaxation_diff_digest_mismatch: 'tests.approvals.reason.relaxation_mismatch',
  approval_stub_verify_inputs_digest_invalid: 'tests.approvals.reason.verify_invalid',
  approval_stub_verify_inputs_digest_mismatch: 'tests.approvals.reason.verify_mismatch',
  approval_stub_approved_at_invalid: 'tests.approvals.reason.approved_at_invalid',
  approval_stub_csrf_nonce_invalid: 'tests.approvals.reason.csrf_invalid',
});

function translateApprovalFailure(code) {
  const raw = String(code ?? '');
  if (Object.hasOwn(APPROVAL_FAILURE_KEY_MAP, raw)) return t(APPROVAL_FAILURE_KEY_MAP[raw]);
  if (raw.startsWith('approval_stub_missing_')) return t('tests.approvals.reason.missing_field');
  if (raw.startsWith('approval_stub_unknown_field:') || raw.includes('_unknown_key:')) {
    return t('tests.approvals.reason.unknown_field');
  }
  return t('tests.approvals.reason.generic');
}

function formatApprovalShortDigest(value) {
  if (value === undefined || value === null || value === '') return t('tests.approvals.none');
  const text = String(value);
  if (text === 'not-applicable') return t('tests.approvals.not_applicable');
  if (/^[0-9a-f]{64}$/i.test(text)) return `${text.slice(0, 12)}…`;
  return text.length > 20 ? `${text.slice(0, 20)}…` : text;
}

function formatApprovalFullDigest(value) {
  if (value === undefined || value === null || value === '') return t('tests.approvals.none');
  if (value === 'not-applicable') return t('tests.approvals.not_applicable');
  if (typeof value === 'object') {
    try { return JSON.stringify(value); } catch { return String(value); }
  }
  return String(value);
}

const CONTRACT_DIGEST_LABEL_KEYS = Object.freeze({
  entropyVariantRegistryDigest: 'tests.approvals.digest_entropy',
  capacityContractDigest: 'tests.approvals.digest_capacity',
  exemptionsDigest: 'tests.approvals.digest_exemptions',
  activeProbeRulesDigest: 'tests.approvals.digest_probes',
});

const APPROVAL_DIGEST_FIELD_KEY_MAP = Object.freeze({
  gateCodeDigest: 'tests.approvals.digest_gate_code',
  designSourceSha256: 'tests.approvals.digest_design_source',
  headBaselineDigest: 'tests.approvals.digest_head_baseline',
  candidateBaselineSignoffDigest: 'tests.approvals.digest_candidate_baseline',
  relaxationDiffDigest: 'tests.approvals.digest_relaxation_diff',
  verifyInputsDigest: 'tests.approvals.digest_verify_inputs',
});

const APPROVAL_ACTION_RELAXATION_KEY_MAP = Object.freeze({
  endpoint: '/api/studio/tests/contract-relaxation-approval',
  labelKey: 'tests.approvals.action_relaxation',
  successKey: 'tests.approvals.relaxation_done',
  failKey: 'tests.approvals.relaxation_failed',
  testId: 'tests-contract-relaxation-approval-btn',
});
const APPROVAL_ACTION_SIGNOFF_KEY_MAP = Object.freeze({
  endpoint: '/api/studio/tests/baseline-final-signoff',
  labelKey: 'tests.approvals.action_signoff',
  successKey: 'tests.approvals.signoff_done',
  failKey: 'tests.approvals.signoff_failed',
  testId: 'tests-baseline-final-signoff-btn',
});
const APPROVAL_ACTION_PROMOTE_KEY_MAP = Object.freeze({
  endpoint: '/api/studio/tests/promote-ui-baseline',
  labelKey: 'tests.approvals.action_promote',
  successKey: 'tests.approvals.promote_done',
  failKey: 'tests.approvals.promote_failed',
  testId: 'tests-promote-ui-baseline-btn',
});

export function renderUiVerifyApprovalsSection({
  mk,
  badge,
  testBtn,
  state,
  tsState,
  statusPayload,
  writable,
  apiPost,
  onToast,
  remountTestsIfActive,
  refreshApprovalStatus = null,
  __mountSection = null,
}) {
  const isColleagueViewer = Boolean(
    state?.navState?.entryRole === 'colleague'
    || state?.navState?.previewRole === 'colleague'
    || state?.navState?.consumerLockMode === 'locked_consumer'
    || state?.uiPersona === 'colleague'
    || state?.consumerLocked === true
  );
  if (isColleagueViewer) return null;

  tsState.uiVerifyApprovalBusy ??= {};
  tsState.uiVerifyApprovalFeedback ??= {};
  tsState.uiVerifyApprovalReasonDraft ??= {};
  const reasonInputsByKey = {};
  const post = typeof apiPost === 'function' ? apiPost : apiJsonWithSilentCsrf;
  const curRepoId = state?.repoId || statusPayload?.repoId || '';
  const approvals = statusPayload?.threeTrackSummary?.uiVerifyApprovals || null;
  const relaxation = approvals?.contractRelaxationApproval || null;
  const signoff = approvals?.baselineFinalSignoff || null;
  const liveVerifyInputs = approvals?.liveVerifyInputs && typeof approvals.liveVerifyInputs === 'object'
    ? approvals.liveVerifyInputs
    : null;
  const livePresent = liveVerifyInputs?.present === true;
  const relaxationMissing = !relaxation || relaxation.present !== true;
  const signoffMissing = !signoff || signoff.present !== true;
  const firstNonEmpty = (...values) => values.find(v => v !== undefined && v !== null && v !== '');
  const liveContractDigests = livePresent
    && liveVerifyInputs.contractDigests
    && typeof liveVerifyInputs.contractDigests === 'object'
    && !Array.isArray(liveVerifyInputs.contractDigests)
    ? liveVerifyInputs.contractDigests
    : null;
  const relaxationDisplay = {
    ...(relaxation || {}),
    contractDigests: firstNonEmpty(relaxation?.contractDigests, relaxationMissing ? liveContractDigests : null) || {},
    gateCodeDigest: firstNonEmpty(relaxation?.gateCodeDigest, relaxationMissing ? liveVerifyInputs?.gateCodeDigest : null) || null,
    designSourceSha256: firstNonEmpty(relaxation?.designSourceSha256, relaxationMissing ? liveVerifyInputs?.designSourceSha256 : null) || null,
    headBaselineDigest: firstNonEmpty(relaxation?.headBaselineDigest, relaxationMissing ? liveVerifyInputs?.baselineSignoffDigest : null) || null,
    candidateBaselineSignoffDigest: firstNonEmpty(relaxation?.candidateBaselineSignoffDigest, relaxationMissing ? liveVerifyInputs?.candidateBaselineSignoffDigest : null) || null,
    verifyInputsDigest: firstNonEmpty(relaxation?.verifyInputsDigest, relaxationMissing ? liveVerifyInputs?.verifyInputsDigest : null) || null,
    relaxationDiffDigest: relaxation?.relaxationDiffDigest ?? null,
  };
  const signoffDisplay = {
    ...(signoff || {}),
    contractDigests: firstNonEmpty(signoff?.contractDigests, signoffMissing ? liveContractDigests : null) || {},
    gateCodeDigest: firstNonEmpty(signoff?.gateCodeDigest, signoffMissing ? liveVerifyInputs?.gateCodeDigest : null) || null,
    designSourceSha256: firstNonEmpty(signoff?.designSourceSha256, signoffMissing ? liveVerifyInputs?.designSourceSha256 : null) || null,
    headBaselineDigest: firstNonEmpty(signoff?.headBaselineDigest, signoffMissing ? liveVerifyInputs?.baselineSignoffDigest : null) || null,
    candidateBaselineSignoffDigest: firstNonEmpty(signoff?.candidateBaselineSignoffDigest, signoffMissing ? liveVerifyInputs?.candidateBaselineSignoffDigest : null) || null,
    verifyInputsDigest: firstNonEmpty(signoff?.verifyInputsDigest, signoffMissing ? liveVerifyInputs?.verifyInputsDigest : null) || null,
    baselineSignoffDigest: firstNonEmpty(signoff?.baselineSignoffDigest, signoffMissing ? liveVerifyInputs?.baselineSignoffDigest : null) || null,
    relaxationDiffDigest: signoff?.relaxationDiffDigest ?? null,
  };

  const section = __mountSection || mk('section', null, 'st-card real-repo-panel-card');
  if (__mountSection) section.replaceChildren();
  section.setAttribute('data-testid', 'tests-ui-verify-approvals-card');
  const head = mk('div', null, 'st-focus-card-head');
  head.append(
    mk('strong', t('tests.approvals.section_title')),
    mk('span', t('tests.approvals.section_hint'), 'st-muted-xs'),
  );
  if (liveVerifyInputs) {
    const ex = liveVerifyInputs.exemptionSummary && typeof liveVerifyInputs.exemptionSummary === 'object'
      ? liveVerifyInputs.exemptionSummary
      : {};
    const exTriggered = Number.isFinite(Number(ex.triggered)) ? Number(ex.triggered) : 0;
    const exUnused = Number.isFinite(Number(ex.unused)) ? Number(ex.unused) : 0;
    const exTotal = Number.isFinite(Number(ex.total)) ? Number(ex.total) : (exTriggered + exUnused);
    const modeLabel = liveVerifyInputs.bootstrapMode
      ? t('tests.approvals.live_mode_bootstrap')
      : t('tests.approvals.live_mode_incremental');
    const liveBar = mk('div', null, 'st-graph-controls');
    liveBar.setAttribute('data-testid', 'tests-ui-verify-live-verify-inputs');
    liveBar.append(
      badge(t('tests.approvals.live_summary_title'), 'indigo', { withDot: true }),
      badge(t('tests.approvals.live_mode_line', { mode: modeLabel }), liveVerifyInputs.bootstrapMode ? 'amber' : 'emerald'),
      badge(t('tests.approvals.live_exemptions_count', { total: exTotal, triggered: exTriggered, unused: exUnused }), exUnused > 0 ? 'zinc' : 'emerald'),
    );
    head.append(liveBar);
    const liveCompact = mk('div', null, 'st-muted-xs st-tabular');
    liveCompact.setAttribute('data-testid', 'tests-ui-verify-live-compact-summary');
    liveCompact.append(
      mk('div', t('tests.approvals.digest_line', {
        label: t('tests.approvals.digest_candidate_baseline'),
        value: formatApprovalShortDigest(liveVerifyInputs.candidateBaselineSignoffDigest),
      })),
      mk('div', t('tests.approvals.digest_line', {
        label: t('tests.approvals.digest_verify_inputs'),
        value: formatApprovalShortDigest(liveVerifyInputs.verifyInputsDigest),
      })),
    );
    head.append(liveCompact);
  }
  section.append(head);

  const appendApprovalBody = (container, kindLabel, entry, kindKey) => {
    const body = mk('div', null, 'st-wb-section-stack');
    body.setAttribute('data-testid', `tests-ui-verify-${kindKey}-summary`);
    const statusTone = !entry ? 'amber' : (entry.valid === true ? 'emerald' : (entry.present === true ? 'rose' : 'amber'));
    const statusLabel = !entry
      ? t('tests.approvals.status_missing')
      : (entry.valid === true
        ? t('tests.approvals.status_valid')
        : (entry.present === true ? t('tests.approvals.status_invalid') : t('tests.approvals.status_missing')));
    const rowHead = mk('div', null, 'st-focus-card-head');
    rowHead.append(mk('span', kindLabel, 'sidebar-section-lbl'), badge(statusLabel, statusTone, { withDot: true }));
    body.append(rowHead);
    if (entry?.approvedAt) {
      body.append(mk('div', t('tests.approvals.approved_at', { time: String(entry.approvedAt) }), 'st-muted-xs'));
    }
    if (entry?.reason) {
      const reasonReadback = mk('div', t('common.v019_approval_reason_readback', { reason: String(entry.reason) }), 'st-muted-xs');
      reasonReadback.setAttribute('data-testid', `tests-ui-verify-${kindKey}-reason`);
      body.append(reasonReadback);
    }
    if (Array.isArray(entry?.failures) && entry.failures.length > 0) {
      const failBox = mk('div', null, 'st-wb-section-stack');
      failBox.setAttribute('data-testid', `tests-ui-verify-${kindKey}-failures`);
      failBox.append(mk('div', t('tests.approvals.fail_reasons'), 'sidebar-section-lbl'));
      for (const failureCode of entry.failures) {
        const reasonRow = mk('div', translateApprovalFailure(failureCode), 'st-muted-xs');
        reasonRow.dataset.reasonCode = String(failureCode || '');
        failBox.append(reasonRow);
      }
      body.append(failBox);
    }
    return body;
  };

  const relaxationBody = appendApprovalBody(section, t('tests.approvals.kind_relaxation'), relaxation, 'relaxation');
  const compactRelaxation = mk('div', null, 'st-muted-xs st-tabular');
  compactRelaxation.setAttribute('data-testid', 'tests-ui-verify-relaxation-compact-list');
  compactRelaxation.append(mk('div', t('tests.approvals.contract_details'), 'sidebar-section-lbl'));
  const contractDigests = relaxationDisplay.contractDigests && typeof relaxationDisplay.contractDigests === 'object'
    ? relaxationDisplay.contractDigests
    : {};
  for (const [digestKey, digestLabelKey] of Object.entries(CONTRACT_DIGEST_LABEL_KEYS)) {
    const line = mk('div', t('tests.approvals.digest_line', {
      label: t(digestLabelKey),
      value: formatApprovalShortDigest(contractDigests[digestKey]),
    }));
    line.dataset.digestKey = digestKey;
    compactRelaxation.append(line);
  }
  for (const extraKey of Object.keys(contractDigests)) {
    if (Object.hasOwn(CONTRACT_DIGEST_LABEL_KEYS, extraKey)) continue;
    compactRelaxation.append(mk('div', t('tests.approvals.digest_line', {
      label: t('tests.approvals.digest_other', { label: extraKey }),
      value: formatApprovalShortDigest(contractDigests[extraKey]),
    })));
  }
  const compactRows = ['gateCodeDigest', 'designSourceSha256', 'headBaselineDigest', 'relaxationDiffDigest'];
  for (const field of compactRows) {
    compactRelaxation.append(mk('div', t('tests.approvals.digest_line', {
      label: t(APPROVAL_DIGEST_FIELD_KEY_MAP[field]),
      value: formatApprovalShortDigest(relaxationDisplay?.[field]),
    })));
  }
  relaxationBody.append(compactRelaxation);

  const signoffBody = appendApprovalBody(section, t('tests.approvals.kind_baseline'), signoff, 'signoff');
  const compactSignoff = mk('div', null, 'st-muted-xs st-tabular');
  compactSignoff.setAttribute('data-testid', 'tests-ui-verify-signoff-compact-list');
  for (const field of [
    'candidateBaselineSignoffDigest',
    'headBaselineDigest',
    'relaxationDiffDigest',
    'verifyInputsDigest',
    'gateCodeDigest',
  ]) {
    compactSignoff.append(mk('div', t('tests.approvals.digest_line', {
      label: t(APPROVAL_DIGEST_FIELD_KEY_MAP[field]),
      value: formatApprovalShortDigest(signoffDisplay?.[field]),
    })));
  }
  signoffBody.append(compactSignoff);
  section.append(relaxationBody, signoffBody);

  const fullDigestFold = mk('details', null, 'st-inline-files-fold');
  fullDigestFold.setAttribute('data-testid', 'tests-ui-verify-approvals-digests-fold');
  fullDigestFold.open = false;
  fullDigestFold.append(mk('summary', t('tests.approvals.full_digests')));
  const fullDigestList = mk('div', null, 'st-muted-xs st-tabular');
  const appendFullFields = (entry, label) => {
    if (!entry) return;
    const title = mk('div', label, 'sidebar-section-lbl');
    fullDigestList.append(title);
    for (const [key, value] of Object.entries(entry)) {
      if (key === 'kind') continue;
      if (key === 'contractDigests' && value && typeof value === 'object') {
        for (const [cdKey, cdValue] of Object.entries(value)) {
          const labelKey = Object.hasOwn(CONTRACT_DIGEST_LABEL_KEYS, cdKey)
            ? t(CONTRACT_DIGEST_LABEL_KEYS[cdKey])
            : t('tests.approvals.digest_other', { label: cdKey });
          fullDigestList.append(mk('div', t('tests.approvals.digest_line', {
            label: labelKey,
            value: formatApprovalFullDigest(cdValue),
          })));
        }
        continue;
      }
      if (Array.isArray(value)) {
        fullDigestList.append(mk('div', t('tests.approvals.digest_line', {
          label: key,
          value: value.join(', '),
        })));
        continue;
      }
      fullDigestList.append(mk('div', t('tests.approvals.digest_line', {
        label: key,
        value: formatApprovalFullDigest(value),
      })));
    }
  };
  appendFullFields(relaxation, t('tests.approvals.kind_relaxation'));
  appendFullFields(signoff, t('tests.approvals.kind_baseline'));
  if (liveVerifyInputs) appendFullFields(liveVerifyInputs, t('tests.approvals.live_verify_inputs'));
  fullDigestFold.append(fullDigestList);

  const actions = mk('div', null, 'st-graph-controls');
  actions.setAttribute('data-testid', 'tests-ui-verify-approvals-actions');
  const actionDefinitions = [
    { key: 'relaxation', hasReason: true, reasonTestId: 'tests-ui-verify-approval-reason-relaxation', ...APPROVAL_ACTION_RELAXATION_KEY_MAP },
    { key: 'signoff', hasReason: true, reasonTestId: 'tests-ui-verify-approval-reason-signoff', ...APPROVAL_ACTION_SIGNOFF_KEY_MAP },
    { key: 'promote', ...APPROVAL_ACTION_PROMOTE_KEY_MAP },
  ];
  const selfOpts = { mk, badge, testBtn, state, tsState, statusPayload, writable, apiPost, onToast, remountTestsIfActive, refreshApprovalStatus };
  const rebuildInPlace = (nextPayload) => {
    renderUiVerifyApprovalsSection({ ...selfOpts, statusPayload: nextPayload, __mountSection: section });
  };
  const applyResultToPayload = (payload, approvalKey, result, storedReason) => {
    if (!payload || typeof payload !== 'object') return payload;
    const prevApprovals = payload.threeTrackSummary?.uiVerifyApprovals && typeof payload.threeTrackSummary.uiVerifyApprovals === 'object'
      ? payload.threeTrackSummary.uiVerifyApprovals : {};
    const prevEntry = prevApprovals[approvalKey] && typeof prevApprovals[approvalKey] === 'object' ? prevApprovals[approvalKey] : {};
    const nextEntry = {
      ...prevEntry,
      kind: prevEntry.kind || (approvalKey === 'contractRelaxationApproval' ? 'contract-relaxation-approval' : 'baseline-final-signoff'),
      present: true, valid: true, failures: [],
      approvedAt: result?.stub?.approvedAt || prevEntry.approvedAt || new Date().toISOString(),
      reason: storedReason,
    };
    return {
      ...payload,
      threeTrackSummary: {
        ...(payload.threeTrackSummary && typeof payload.threeTrackSummary === 'object' ? payload.threeTrackSummary : {}),
        uiVerifyApprovals: { ...prevApprovals, [approvalKey]: nextEntry },
      },
    };
  };
  const runApprovalAction = async (def, btnEl = null) => {
    if (tsState.uiVerifyApprovalBusy[def.key] || !writable) return;
    for (const [draftKey, inputEl] of Object.entries(reasonInputsByKey)) {
      if (inputEl && typeof inputEl.value === 'string') tsState.uiVerifyApprovalReasonDraft[draftKey] = inputEl.value;
    }
    let validated = { ok: true, code: null, messageKey: null, message: null, normalized: '', reason: null };
    if (def.hasReason) {
      const raw = reasonInputsByKey[def.key]?.value ?? tsState.uiVerifyApprovalReasonDraft[def.key] ?? '';
      validated = validateApprovalReasonDraft(raw);
      tsState.uiVerifyApprovalReasonDraft[def.key] = validated.normalized;
      if (!validated.ok) {
        const msg = validated.message || '';
        tsState.uiVerifyApprovalFeedback[def.key] = { tone: 'warn', text: msg };
        onToast?.(msg, { tone: 'warn' });
        rebuildInPlace(statusPayload);
        return;
      }
    }
    tsState.uiVerifyApprovalBusy[def.key] = true;
    tsState.uiVerifyApprovalFeedback[def.key] = null;
    if (btnEl) { btnEl.disabled = true; btnEl.textContent = t('tests.approvals.action_busy'); }
    try {
      const requestBody = { repo: curRepoId, hitlConfirmed: true, ...(validated.reason ? { reason: validated.reason } : {}) };
      const result = await post(def.endpoint, requestBody);
      const successText = t(def.successKey);
      tsState.uiVerifyApprovalFeedback[def.key] = { tone: 'emerald', text: successText };
      const approvalKey = def.key === 'relaxation' ? 'contractRelaxationApproval' : (def.key === 'signoff' ? 'baselineFinalSignoff' : null);
      const resultReason = result && Object.hasOwn(result, 'reason') ? result.reason : validated.reason;
      const storedReason = typeof resultReason === 'string' && resultReason.trim() ? resultReason : null;
      if (def.hasReason) tsState.uiVerifyApprovalReasonDraft[def.key] = storedReason || '';
      let nextPayload = statusPayload;
      if (approvalKey) {
        nextPayload = applyResultToPayload(statusPayload, approvalKey, result, storedReason);
        if (typeof refreshApprovalStatus === 'function') {
          const freshStatus = await Promise.resolve(refreshApprovalStatus()).catch(() => null);
          if (freshStatus && typeof freshStatus === 'object') {
            const freshApprovals = freshStatus.threeTrackSummary?.uiVerifyApprovals;
            if (freshApprovals && typeof freshApprovals === 'object') {
              const freshEntry = freshApprovals[approvalKey];
              const readReason = typeof freshEntry?.reason === 'string' && freshEntry.reason.trim() ? freshEntry.reason : storedReason;
              if (def.hasReason) tsState.uiVerifyApprovalReasonDraft[def.key] = readReason || '';
              nextPayload = {
                ...freshStatus,
                threeTrackSummary: {
                  ...(freshStatus.threeTrackSummary && typeof freshStatus.threeTrackSummary === 'object' ? freshStatus.threeTrackSummary : {}),
                  uiVerifyApprovals: { ...freshApprovals, [approvalKey]: { ...(freshEntry && typeof freshEntry === 'object' ? freshEntry : {}), reason: readReason } },
                },
              };
            } else {
              nextPayload = applyResultToPayload({ ...freshStatus, threeTrackSummary: freshStatus.threeTrackSummary || statusPayload?.threeTrackSummary }, approvalKey, result, storedReason);
            }
          }
        }
      }
      tsState.uiVerifyApprovalBusy[def.key] = false;
      rebuildInPlace(nextPayload);
      onToast?.(successText, { tone: 'emerald' });
    } catch (err) {
      const failureReasons = Array.isArray(err?.failures) && err.failures.length > 0
        ? ` ${t('tests.approvals.failure_detail', { reasons: err.failures.map(translateApprovalFailure).join(' / ') })}` : '';
      const failText = `${resolveServerMessage(err, def.failKey)}${failureReasons}`;
      tsState.uiVerifyApprovalFeedback[def.key] = { tone: 'warn', text: failText };
      tsState.uiVerifyApprovalBusy[def.key] = false;
      rebuildInPlace(statusPayload);
      onToast?.(failText, { tone: 'warn' });
    } finally {
      tsState.uiVerifyApprovalBusy[def.key] = false;
    }
  };
  for (const def of actionDefinitions) {
    const busy = Boolean(tsState.uiVerifyApprovalBusy[def.key]);
    const actionGroup = mk('div', null, 'st-v019-approval-action');
    if (def.hasReason) {
      const reasonInput = mk('input', null, 'st-input st-v019-approval-reason-input');
      reasonInput.type = 'text';
      reasonInput.setAttribute('data-testid', def.reasonTestId);
      reasonInput.setAttribute('data-approval-reason-optional', '1');
      reasonInput.setAttribute('data-preserve-focus', def.reasonTestId);
      reasonInput.setAttribute('aria-label', t('common.v019_approval_reason_label'));
      reasonInput.placeholder = t('common.v019_approval_reason_placeholder');
      reasonInput.value = typeof tsState.uiVerifyApprovalReasonDraft[def.key] === 'string' ? tsState.uiVerifyApprovalReasonDraft[def.key] : '';
      reasonInputsByKey[def.key] = reasonInput;
      reasonInput.addEventListener('input', () => { tsState.uiVerifyApprovalReasonDraft[def.key] = String(reasonInput.value ?? ''); });
      reasonInput.addEventListener('paste', ev => {
        const pasted = ev?.clipboardData?.getData?.('text/plain') ?? '';
        if (/[\r\n]/.test(pasted)) {
          ev?.preventDefault?.();
          const cleaned = pasted.replace(/\r\n?|\n/g, ' ');
          reasonInput.value = `${String(reasonInput.value ?? '')}${cleaned}`;
          tsState.uiVerifyApprovalReasonDraft[def.key] = reasonInput.value;
        }
      });
      actionGroup.append(reasonInput);
    }
    const btn = testBtn(busy ? t('tests.approvals.action_busy') : t(def.labelKey), def.testId, 'st-btn st-btn-xs', () => { void runApprovalAction(def, btn); }, !writable || busy);
    btn.dataset.apiEndpoint = def.endpoint;
    if (!writable) btn.title = t('tests.approvals.readonly_disabled');
    actionGroup.append(btn);
    const feedback = tsState.uiVerifyApprovalFeedback[def.key];
    if (feedback?.text) {
      const fbEl = mk('div', feedback.text, feedback.tone === 'emerald' ? 'st-muted-xs' : 'st-notice-banner is-warn');
      fbEl.setAttribute('data-testid', `tests-ui-verify-approval-feedback-${def.key}`);
      actionGroup.append(fbEl);
    }
    actions.append(actionGroup);
  }
  section.append(actions, fullDigestFold);
  return section;
}

export function renderTestsDiagnosticsFold({
  doc,
  mk,
  badge,
  testBtn,
  state,
  tsState,
  statusPayload,
  normalizedSuite,
  testFiles,
  effectiveRunItems,
  specLinksRow,
  writable,
  apiPost,
  onToast,
  startTestRun,
  onOpenExecutionDrawer,
  onLoadStb,
  remountTestsIfActive,
  refreshApprovalStatus = null,
}) {
  const diagFold = mk('details', null, 'st-card st-page-diagnostics-fold');
  diagFold.setAttribute('data-testid', 'tests-diagnostics-fold');
  diagFold.setAttribute('data-preserve-key', 'tests-diagnostics-fold');
  diagFold.title = t('tests.hub.report_diagnostic_files_title');
  diagFold.append(mk(
    'summary',
    t('tests.low_level_tests_script_testfiles_length_items_execute_receipt_effectiverunitems_length_items_session_trace_anticounterfeit', { length: testFiles.length, length_2: effectiveRunItems.length }),
  ));
  const diagBody = mk('div', null, 'st-wb-section-stack st-page-diagnostics-body');

  const lockVerifyBar = mk('div', null, 'st-focus-card-head');
  lockVerifyBar.append(
    mk('span', t('tests.acceptance_normalizedsuite_plancriteria_length_items_version_lock_check', { length: normalizedSuite.planCriteria.length }), 'st-muted-xs'),
    testBtn(t('tests.verify_tests_lock'), 'tests-validate-plan-btn', 'st-btn st-btn-xs', () => {
      onOpenExecutionDrawer?.({ actionId: 'sft_validate_plan' });
    }),
  );
  diagBody.append(lockVerifyBar);
  const uiVerifyApprovalsSection = renderUiVerifyApprovalsSection({
    mk,
    badge,
    testBtn,
    state,
    tsState,
    statusPayload,
    writable,
    apiPost,
    onToast,
    remountTestsIfActive,
    refreshApprovalStatus,
  });
  if (uiVerifyApprovalsSection) diagBody.append(uiVerifyApprovalsSection);
  if (statusPayload?.threeTrackSummary?.eligible) {
    const tt = statusPayload.threeTrackSummary;
    const uiHashShort = tt.currentUiSourceDigest ? tt.currentUiSourceDigest.slice(0, 12) : t('tests.diagnostics.none');
    const shotHashShort = tt.currentSignoffScreenshotsDigest ? tt.currentSignoffScreenshotsDigest.slice(0, 12) : t('tests.diagnostics.none');
    const ttDiag = mk('div', null, 'st-muted-xs');
    ttDiag.setAttribute('data-testid', 'tests-three-track-diagnostics');
    ttDiag.textContent = t('tests.three_track_low_level_locate_receipt_runs_release_testing_visual_signoff_receipt_json_review_conclusion_repo', { ui_hash_short: uiHashShort, shot_hash_short: shotHashShort });
    ttDiag.title = t('tests.hub.report_diagnostic_files_title');
    diagBody.append(ttDiag);
  }
  if ((specLinksRow?.children?.length ?? specLinksRow?.childNodes?.length ?? 0) > 0) {
    const specLinksBar = mk('div', null, 'st-focus-card-head');
    specLinksBar.append(mk('span', t('tests.verify_spec_doc'), 'st-muted-xs'), specLinksRow);
    diagBody.append(specLinksBar);
  }

  const scriptsCard = mk('section', null, 'st-card real-repo-panel-card');
  scriptsCard.setAttribute('data-testid', 'real-repo-test-files-card');
  scriptsCard.append(mk('strong', t('tests.repo_execute_tests_script_column_testfiles_length_items_script_button_immediate_run', { length: testFiles.length })));
  if (testFiles.length === 0) {
    scriptsCard.append(mk('div', t('tests.scan_link_tests_script_file'), 'st-muted-xs'));
  } else {
    const fList = mk('div', null, 'real-repo-case-list clean-test-scripts-scroll');
    fList.setAttribute('data-preserve-scroll', 'clean-test-scripts-scroll');
    testFiles.forEach((tf, idx) => {
      const filePath = tf.path || tf.name || '';
      const isRemoteNonNode = isRemoteNonNodeTestFile(tf);
      const isPythonFile = tf.runtimeKind === 'python' || /\.py$/i.test(filePath);
      const tfIdentity = describeDocumentIdentity(filePath, tf.displayTitle || tf.title || '');
      const baseName = filePath.split('/').pop() || tf.name || filePath;
      const disp = formatDisambiguatedTestScriptDisplay(tf, testFiles, tfIdentity.title && tfIdentity.title !== baseName ? tfIdentity.title : '');
      const tfLabel = disp.showBaseNameMeta ? `${disp.primaryTitle}（${baseName}）` : disp.primaryTitle;
      const row = mk('div', null, 'list-row');
      row.dataset.filePath = filePath;
      row.title = formatEntityHoverTooltip({ title: disp.primaryTitle, path: filePath });
      const left = mk('div', null, 'st-focus-title-row');
      left.append(
        mk('strong', tfLabel, 'st-primary-title'),
        ...(isPythonFile ? [badge('Python', 'zinc')] : []),
        mk('span', disp.secondaryMeta || tf.suiteGroup || tf.moduleArea || tfIdentity.moduleArea || t('tests.automated_verify_script'), 'st-muted-xs'),
      );
      const right = mk('div', null, 'st-focus-title-row st-case-row-right');
      const vc = Number(tf.verifiersCount) || 0;
      if (isRemoteNonNode) {
        appendRemoteBindingBadge({ badge, target: right, testFile: tf });
        const rr = statusPayload?.remoteReceipt || null;
        const rrFailed = Boolean(rr && (rr.status === 'failed' || Number(rr.failed || 0) > 0));
        const rrVerified = Boolean(rr && rr.verifiedIndirect === true);
        const rrPassed = Boolean(rr && !rrFailed && rr.status === 'passed' && Number(rr.failed || 0) === 0);
        const pyState = rrFailed ? 'failed' : (rrVerified ? 'verified' : (rrPassed ? 'pending' : 'none'));
        const pyBadge = rrFailed
          ? badge(t('tests.remote_measured_failed_items'), 'rose', { withDot: true })
          : (rrVerified
            ? badge(t('tests.remote.certified_passed'), 'indigo', { withDot: true })
            : (rrPassed
              ? badge(t('tests.remote.pending_inflight_partial_passed'), 'amber', { withDot: true })
              : badge(t('tests.import_remote_receipt'), 'zinc')));
        pyBadge.setAttribute('data-remote-state', pyState);
        right.append(
          pyBadge,
          badge(t('tests.verify_lock_vc_items', { vc: vc }), vc > 0 ? 'emerald' : 'zinc'),
        );
      } else {
        const isThisRunning = tsState.runStatus === 'running' && tsState.runningMode === 'single' && tsState.runningTestFile === filePath;
        const singleRes = tsState.singleRunResults[filePath] || statusPayload?.scriptStatuses?.[filePath] || null;
        if (isThisRunning) {
          right.append(badge(t('tests.running_ui_3087'), 'indigo', { withDot: true }));
        } else if (singleRes) {
          right.append(badge(
            singleRes.status === 'passed' ? t('tests.passed_formathumandurationms_singleres_durationms', { format_human_duration_ms: formatHumanDurationMs(singleRes.durationMs) }) : t('tests.failed_singleres_exitcode', { exit_code: singleRes.exitCode }),
            singleRes.status === 'passed' ? 'emerald' : 'rose',
            { withDot: true },
          ));
        }
        right.append(badge(t('tests.verify_lock_vc_items', { vc: vc }), vc > 0 ? 'emerald' : 'zinc'));
        right.append(testBtn(t('tests.trial_scriptitem_title', { title: tfLabel }), `tests-run-single-btn-${idx}`, 'st-btn st-btn-xs', () => {
          void startTestRun({ mode: 'single', testFile: filePath });
        }, tsState.runStatus === 'running' || !filePath || !writable));
      }
      row.append(left, right);
      fList.append(row);
    });
    scriptsCard.append(fList);
  }
  diagBody.append(scriptsCard);

  const recCard = mk('section', null, 'st-card real-repo-panel-card');
  recCard.setAttribute('data-testid', 'real-repo-run-receipts-card');
  recCard.append(mk('strong', t('tests.acceptance_measured_execute_receipt_effectiverunitems_length_items_receipt_normalizedsuite_plancriteria_length_items', { length: effectiveRunItems.length, length_2: normalizedSuite.planCriteria.length })));
  const normForDedup = s => String(s || '')
    .replace(/按范围显式跳过/g, t('tests.skipped_by_scope'))
    .replace(/显式跳过/g, t('tests.skipped'))
    .replace(/[。；;，,\s]+/g, '')
    .trim();
  const runsByReqId = new Map();
  const matchedRunSet = new Set();
  for (const r of effectiveRunItems) {
    if (r?.requirementId) {
      if (!runsByReqId.has(r.requirementId)) runsByReqId.set(r.requirementId, []);
      runsByReqId.get(r.requirementId).push(r);
    }
  }
  const pairList = mk('div', null, 'st-criteria-receipt-list');
  const hdrRow = mk('div', null, 'st-criteria-receipt-head');
  hdrRow.append(
    mk('div', t('tests.acceptance'), 'sidebar-section-lbl'),
    mk('div', t('tests.measured_execute_receipt'), 'sidebar-section-lbl'),
  );
  pairList.append(hdrRow);
  const buildReceiptCell = (r, fallbackCritTitle = '') => {
    const cell = mk('div', null, 'st-criteria-receipt-cell');
    if (!r) {
      cell.append(
        badge(t('tests.none_measured_receipt'), 'zinc'),
        mk('div', t('tests.run_smoke_full_tests_auto_link_items_receipt'), 'st-muted-xs'),
      );
      return cell;
    }
    const outcome = classifyRunItemOutcome(r);
    const cleanReason = r.reason ? sanitizeRealInspectorCopy(r.reason, state.navState).replace(/按范围显式跳过/g, t('tests.skipped_by_scope')).replace(/显式跳过/g, t('tests.skipped')) : '';
    const rawTitle = r.displayTitle || r.title || (cleanReason && /[\u4e00-\u9fff]/.test(cleanReason) ? cleanReason.split(/[。；;\n]/)[0].trim() : '') || fallbackCritTitle || t('tests.measured_acceptance_item');
    const humanTitle = sanitizeRealInspectorCopy(rawTitle, state.navState);
    const shortRunTitle = summarizeShortCriterionTitle(humanTitle, 88);
    cell.dataset.runId = r.id || '';
    if (r.requirementId) cell.dataset.reqId = r.requirementId;
    cell.title = formatEntityHoverTooltip({
      title: humanTitle,
      id: [r.id, r.requirementId].filter(Boolean).join(' / '),
    });
    const rTop = mk('div', null, 'st-focus-card-head');
    rTop.append(
      mk('span', shortRunTitle, 'st-criteria-receipt-summary'),
      badge(outcome.label, outcome.tone, { withDot: true }),
    );
    cell.append(rTop);
    if (cleanReason && normForDedup(cleanReason) !== normForDedup(humanTitle) && normForDedup(cleanReason) !== normForDedup(fallbackCritTitle)) {
      cell.append(mk('div', cleanReason, 'st-muted-xs'));
    }
    return cell;
  };

  if (normalizedSuite.planCriteria.length === 0 && effectiveRunItems.length === 0) {
    pairList.append(mk('div', t('tests.none_structured_acceptance_measured_run_receipt_run_smoke_run_full_tests_generate_record'), 'st-muted-xs'));
  } else {
    for (const p of normalizedSuite.planCriteria) {
      const critFull = sanitizeRealInspectorCopy(
        p.displayTitle || stripLeadingMachineIdPrefix(p.description || '') || p.description || t('tests.row_acceptance'),
        state.navState,
      );
      const critShort = summarizeShortCriterionTitle(critFull, 88);
      const matchedRuns = runsByReqId.get(p.id) || [];
      const matchedRun = matchedRuns[0] || null;
      if (matchedRun) matchedRunSet.add(matchedRun);

      const row = mk('div', null, 'real-repo-receipt-row st-criteria-receipt-row');
      row.dataset.criteriaId = p.id || '';
      const critCell = mk('div', null, 'st-criteria-receipt-cell');
      critCell.title = formatEntityHoverTooltip({ title: critFull, id: p.id || '' });
      const cTop = mk('div', null, 'st-focus-card-head');
      cTop.append(
        mk('strong', critShort, 'st-primary-title'),
        badge(p.requireDirectBehavior ? t('tests.row_verify') : t('tests.coverage'), p.requireDirectBehavior ? 'indigo' : 'zinc'),
      );
      critCell.append(cTop);
      if (critFull.length > critShort.length + 2) {
        critCell.append(mk('div', critFull, 'st-muted-xs'));
      }
      row.append(critCell, buildReceiptCell(matchedRun, critFull));
      pairList.append(row);
    }
    const unmatchedRuns = effectiveRunItems.filter(r => !matchedRunSet.has(r));
    for (const r of unmatchedRuns) {
      const row = mk('div', null, 'real-repo-receipt-row st-criteria-receipt-row');
      const leftCell = mk('div', null, 'st-criteria-receipt-cell');
      const label = sanitizeRealInspectorCopy(r.displayTitle || r.title || t('tests.independent_measured_suite_receipt'), state.navState);
      leftCell.append(
        mk('strong', summarizeShortCriterionTitle(label, 88), 'st-primary-title'),
        mk('div', r.requirementId ? t('tests.link_r_requirementid', { requirement_id: r.requirementId }) : t('tests.suite_measured_execute_record'), 'st-muted-xs'),
      );
      row.append(leftCell, buildReceiptCell(r, label));
      pairList.append(row);
    }
  }
  recCard.append(pairList);
  diagBody.append(recCard);

  const stbFold = mk('details', null, 'st-card real-repo-panel-card');
  stbFold.setAttribute('data-testid', 'tests-stb-reconciliation-fold');
  stbFold.setAttribute('data-preserve-key', 'tests-stb-fold');
  stbFold.open = Boolean(tsState.stbOpen);
  stbFold.append(mk('summary', t('tests.session_trace_anticounterfeit_verify_expand_verify_measured_trace_independent_evidence_signature')));
  const stbBody = mk('div');
  stbFold.addEventListener('toggle', () => {
    tsState.stbOpen = stbFold.open;
    if (stbFold.open && !state.stb) {
      void onLoadStb?.().then(() => remountTestsIfActive());
    }
  });
  if (tsState.stbOpen) {
    mountStbReconciliationPanel(stbBody, {
      doc,
      state,
      stbData: state.stb,
      selectedStbId: state.rtSelectedStbId,
      onSelectStb: id => {
        state.rtSelectedStbId = id;
        remountTestsIfActive();
      },
      onOpenSampleTrial: () => {
        tsState.sampleTrialOpen = true;
        remountTestsIfActive();
      },
    });
  }
  stbFold.append(stbBody);
  diagBody.append(stbFold);

  diagFold.append(diagBody);
  return diagFold;
}
