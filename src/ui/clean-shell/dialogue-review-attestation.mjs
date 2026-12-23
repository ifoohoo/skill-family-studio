// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// support 仓无 L2 模型写入溯源时的人工外部作者声明内联表单（严格零预填、规范家族受控下拉与本地冲突拦截）。

import { t } from '../../i18n.mjs';
import { inferModelFamily, inferModelLineage, isHeterogeneousModelLineage } from './model-lineage.mjs';
export const ALLOWED_ATTESTATION_FAMILIES = Object.freeze([
  'gemini',
  'claude',
  'openai',
  'deepseek',
  'kimi',
  'qwen',
]);

const ALLOWED_FAMILY_SET = new Set(ALLOWED_ATTESTATION_FAMILIES);
const FORBIDDEN_HOST_TOKENS = new Set([
  'antigravity',
  'agy',
  'dsh',
  'deepseek-harness',
  'claude-code',
  'kimi-code',
  'workbuddy',
  'qoder',
]);

function normalizeLineageToken(raw) {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().toLowerCase();
  if (!clean || clean === 'unknown' || clean === 'none') return null;
  return clean;
}

export function detectExplicitModelFamilyFromId(modelId) {
  const lower = String(modelId || '').trim().toLowerCase();
  if (!lower || lower === 'unknown' || lower === 'none' || lower === 'auto' || lower === 'default') {
    return null;
  }
  return inferModelFamily(null, lower);
}

export function resolveAuthorModelLineage(modelFamily, modelId) {
  const trimmedId = String(modelId || '').trim();
  if (trimmedId) {
    const fromId = normalizeLineageToken(inferModelLineage(null, trimmedId));
    if (fromId) return fromId;
  }
  const fam = String(modelFamily || '').trim().toLowerCase();
  if (!fam) return null;
  return normalizeLineageToken(inferModelLineage(null, fam)) || fam;
}

export function resolveReviewerModelLineage(reviewerHostId, reviewerModelId, reviewerLineage = null) {
  const explicit = normalizeLineageToken(reviewerLineage);
  if (explicit) return explicit;
  return normalizeLineageToken(inferModelLineage(reviewerHostId || null, reviewerModelId || null));
}

export function validateExternalAiModelIdConflict(selectedFamily, rawModelId) {
  const fam = String(selectedFamily || '').trim().toLowerCase();
  const trimmedId = String(rawModelId || '').trim();
  if (!trimmedId) return '';
  const lowerId = trimmedId.toLowerCase();
  if (FORBIDDEN_HOST_TOKENS.has(lowerId)) {
    return t('dialogue.model_modelid_model_name_host_tool_trimmedid', { trimmed_id: trimmedId });
  }
  const detected = detectExplicitModelFamilyFromId(trimmedId);
  if (fam && detected && detected !== fam) {
    return t('dialogue.model_trimmedid_detected_author_fam_check', { trimmed_id: trimmedId, detected: detected, fam: fam });
  }
  return '';
}

export function validateExternalAuthorReviewerConflict({
  modelFamily = '',
  modelId = '',
  reviewerHostId = null,
  reviewerModelId = null,
  reviewerLineage = null,
} = {}) {
  const reviewerLine = resolveReviewerModelLineage(reviewerHostId, reviewerModelId, reviewerLineage);
  if (!reviewerLine) return '';
  const authorLine = resolveAuthorModelLineage(modelFamily, modelId);
  if (!authorLine) return '';
  if (isHeterogeneousModelLineage(reviewerLine, [authorLine])) return '';
  return t('dialogue.author_model_lineage_conflict_with_reviewer_block', {
    reviewer_lineage: reviewerLine,
    author_lineage: authorLine,
  });
}

function ensureZeroPrefillDraft(dlg, turnId) {
  const key = String(turnId || '__default__');
  if (dlg && typeof dlg === 'object') {
    dlg.attestationDraftByTurnId = dlg.attestationDraftByTurnId || {};
    if (!dlg.attestationDraftByTurnId[key]) {
      dlg.attestationDraftByTurnId[key] = {
        mode: '',
        modelFamily: '',
        modelId: '',
        note: '',
        confirmed: false,
        errorMessage: '',
        busy: false,
      };
    }
    return dlg.attestationDraftByTurnId[key];
  }
  return {
    mode: '',
    modelFamily: '',
    modelId: '',
    note: '',
    confirmed: false,
    errorMessage: '',
    busy: false,
  };
}

export function renderExternalAuthorAttestationForm({
  mk,
  dlg,
  turnId,
  pendingIntent = null,
  reviewerHostId = null,
  reviewerModelId = null,
  reviewerLineage = null,
  onSubmitAttestation,
  onCancel,
} = {}) {
  if (typeof mk !== 'function') return null;
  const draft = ensureZeroPrefillDraft(dlg, turnId);

  const formBox = mk('div', null, 'st-wb-subcard st-focus-stack');
  formBox.setAttribute('data-testid', 'external-author-attestation-form');

  const titleText = pendingIntent?.partialOnly
    ? t('dialogue.author_archive_approved')
    : t('dialogue.author_support_repo_heterogeneous_verify');
  formBox.append(
    mk('strong', titleText),
    mk('div', t('dialogue.workbench_l2_model_write_record_reviewed_doc_source_default_item'), 'st-muted-xs'),
  );

  const modeGroupName = `ext-author-mode-${String(turnId || 'turn').replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  const modeRow = mk('div', null, 'st-focus-stack');
  modeRow.setAttribute('data-testid', 'attestation-mode-group');

  const extRadioLbl = mk('label', null, 'st-graph-controls');
  const extRadio = mk('input');
  extRadio.type = 'radio';
  extRadio.name = modeGroupName;
  extRadio.value = 'external_ai';
  extRadio.checked = draft.mode === 'external_ai';
  extRadio.setAttribute('data-testid', 'attestation-mode-external-ai');
  extRadioLbl.append(extRadio, mk('span', t('dialogue.model_external_ai'), 'st-muted-xs'));

  const humanRadioLbl = mk('label', null, 'st-graph-controls');
  const humanRadio = mk('input');
  humanRadio.type = 'radio';
  humanRadio.name = modeGroupName;
  humanRadio.value = 'human_only';
  humanRadio.checked = draft.mode === 'human_only';
  humanRadio.setAttribute('data-testid', 'attestation-mode-human-only');
  humanRadioLbl.append(humanRadio, mk('span', t('dialogue.human_only'), 'st-muted-xs'));

  modeRow.append(extRadioLbl, humanRadioLbl);
  formBox.append(modeRow);

  const extFieldsBox = mk('div', null, 'st-focus-stack');
  extFieldsBox.setAttribute('data-testid', 'attestation-external-ai-fields');

  const familySelect = mk('select', null, 'st-select');
  familySelect.setAttribute('data-testid', 'attestation-family-select');
  const placeholderOpt = mk('option', t('dialogue.select_author_model'));
  placeholderOpt.value = '';
  if (!draft.modelFamily) placeholderOpt.selected = true;
  familySelect.append(placeholderOpt);
  for (const fam of ALLOWED_ATTESTATION_FAMILIES) {
    const opt = mk('option', fam);
    opt.value = fam;
    if (draft.modelFamily === fam) opt.selected = true;
    familySelect.append(opt);
  }
  familySelect.value = ALLOWED_FAMILY_SET.has(draft.modelFamily) ? draft.modelFamily : '';

  const modelIdInput = mk('input', null, 'st-input');
  modelIdInput.type = 'text';
  modelIdInput.setAttribute('data-testid', 'attestation-model-id-input');
  modelIdInput.placeholder = t('dialogue.model_gemini_2_5_pro_claude_sonnet_4_6');
  modelIdInput.value = draft.modelId || '';

  const noteInput = mk('input', null, 'st-input');
  noteInput.type = 'text';
  noteInput.setAttribute('data-testid', 'attestation-note-input');
  noteInput.placeholder = t('dialogue.source_description_repo');
  noteInput.value = draft.note || '';

  extFieldsBox.append(familySelect, modelIdInput, noteInput);
  formBox.append(extFieldsBox);

  const humanFieldsBox = mk('div', null, 'st-focus-stack');
  humanFieldsBox.setAttribute('data-testid', 'attestation-human-only-fields');
  const humanConfirmLbl = mk('label', null, 'st-graph-controls');
  const humanConfirmCb = mk('input');
  humanConfirmCb.type = 'checkbox';
  humanConfirmCb.checked = draft.confirmed === true;
  humanConfirmCb.setAttribute('data-testid', 'attestation-human-confirm-checkbox');
  humanConfirmLbl.append(
    humanConfirmCb,
    mk('span', t('dialogue.confirm_doc_human_none_model'), 'st-muted-xs'),
  );
  humanFieldsBox.append(humanConfirmLbl);
  formBox.append(humanFieldsBox);

  const errorEl = mk('div', draft.errorMessage || '', 'st-wb-inline-error');
  errorEl.setAttribute('data-testid', 'attestation-inline-error');
  errorEl.hidden = !draft.errorMessage;
  const reviewerConflictEl = mk('div', '', 'st-notice-banner is-warn');
  reviewerConflictEl.setAttribute('data-testid', 'attestation-reviewer-lineage-conflict');
  reviewerConflictEl.hidden = true;
  formBox.append(errorEl, reviewerConflictEl);

  const btnRow = mk('div', null, 'st-graph-controls');
  const submitBtn = mk(
    'button',
    pendingIntent?.partialOnly ? t('dialogue.confirm_archive_approved') : t('dialogue.confirm_archive_review_receipt'),
    'st-btn st-btn-emerald st-btn-xs',
  );
  submitBtn.type = 'button';
  submitBtn.setAttribute('data-testid', 'attestation-submit-btn');

  const cancelBtn = mk('button', t('dialogue.cancel'), 'st-btn st-btn-xs');
  cancelBtn.type = 'button';
  cancelBtn.setAttribute('data-testid', 'attestation-cancel-btn');
  btnRow.append(submitBtn, cancelBtn);
  formBox.append(btnRow);

  const syncFormState = () => {
    const isExt = draft.mode === 'external_ai';
    const isHuman = draft.mode === 'human_only';
    extRadio.checked = isExt;
    humanRadio.checked = isHuman;
    extFieldsBox.hidden = !isExt;
    familySelect.hidden = !isExt;
    modelIdInput.hidden = !isExt;
    noteInput.hidden = !isExt;
    humanFieldsBox.hidden = !isHuman;
    humanConfirmCb.hidden = !isHuman;

    let conflictMsg = '';
    let reviewerConflictMsg = '';
    if (isExt) {
      conflictMsg = validateExternalAiModelIdConflict(draft.modelFamily, draft.modelId);
      if (!conflictMsg) {
        reviewerConflictMsg = validateExternalAuthorReviewerConflict({
          modelFamily: draft.modelFamily,
          modelId: draft.modelId,
          reviewerHostId,
          reviewerModelId,
          reviewerLineage,
        });
      }
    }
    const effectiveErr = conflictMsg || draft.errorMessage || '';
    errorEl.textContent = effectiveErr;
    errorEl.hidden = !effectiveErr;
    reviewerConflictEl.textContent = reviewerConflictMsg;
    reviewerConflictEl.hidden = !reviewerConflictMsg;
    formBox.dataset.reviewerLineageConflict = reviewerConflictMsg ? '1' : '0';

    let canSubmit = false;
    if (!draft.busy) {
      if (isExt) {
        canSubmit = ALLOWED_FAMILY_SET.has(draft.modelFamily) && !conflictMsg && !reviewerConflictMsg;
      } else if (isHuman) {
        canSubmit = draft.confirmed === true;
      }
    }
    submitBtn.disabled = !canSubmit;
  };

  const selectMode = (nextMode) => {
    draft.mode = nextMode;
    draft.errorMessage = '';
    syncFormState();
  };

  extRadio.addEventListener('change', () => {
    if (extRadio.checked) selectMode('external_ai');
  });
  extRadio.addEventListener('click', () => {
    extRadio.checked = true;
    humanRadio.checked = false;
    selectMode('external_ai');
  });

  humanRadio.addEventListener('change', () => {
    if (humanRadio.checked) selectMode('human_only');
  });
  humanRadio.addEventListener('click', () => {
    humanRadio.checked = true;
    extRadio.checked = false;
    selectMode('human_only');
  });

  familySelect.addEventListener('change', () => {
    const val = String(familySelect.value || '').trim().toLowerCase();
    draft.modelFamily = ALLOWED_FAMILY_SET.has(val) ? val : '';
    draft.errorMessage = '';
    syncFormState();
  });

  const onModelIdEdit = () => {
    draft.modelId = String(modelIdInput.value || '');
    draft.errorMessage = '';
    syncFormState();
  };
  modelIdInput.addEventListener('input', onModelIdEdit);
  modelIdInput.addEventListener('change', onModelIdEdit);

  const onNoteEdit = () => {
    draft.note = String(noteInput.value || '');
  };
  noteInput.addEventListener('input', onNoteEdit);
  noteInput.addEventListener('change', onNoteEdit);

  humanConfirmCb.addEventListener('change', () => {
    draft.confirmed = Boolean(humanConfirmCb.checked);
    draft.errorMessage = '';
    syncFormState();
  });

  submitBtn.addEventListener('click', async () => {
    draft.modelId = String(modelIdInput.value || '');
    draft.note = String(noteInput.value || '');
    const rawFam = String(familySelect.value || '').trim().toLowerCase();
    if (draft.mode === 'external_ai') {
      draft.modelFamily = ALLOWED_FAMILY_SET.has(rawFam) ? rawFam : '';
      if (!draft.modelFamily) {
        draft.errorMessage = t('dialogue.select_spec_author_model');
        syncFormState();
        return;
      }
      const conflict = validateExternalAiModelIdConflict(draft.modelFamily, draft.modelId);
      if (conflict) {
        draft.errorMessage = conflict;
        syncFormState();
        return;
      }
      const reviewerConflict = validateExternalAuthorReviewerConflict({
        modelFamily: draft.modelFamily,
        modelId: draft.modelId,
        reviewerHostId,
        reviewerModelId,
        reviewerLineage,
      });
      if (reviewerConflict) {
        draft.errorMessage = '';
        syncFormState();
        return;
      }
    } else if (draft.mode === 'human_only') {
      draft.confirmed = Boolean(humanConfirmCb.checked);
      if (!draft.confirmed) {
        draft.errorMessage = t('dialogue.human_confirm_item');
        syncFormState();
        return;
      }
    } else {
      draft.errorMessage = t('dialogue.select_author');
      syncFormState();
      return;
    }

    const cleanModelId = draft.modelId.trim();
    const cleanNote = draft.note.trim();
    const payload = draft.mode === 'human_only'
      ? {
          mode: 'human_only',
          hitlConfirmed: true,
        }
      : {
          mode: 'external_ai',
          hitlConfirmed: true,
          modelFamily: draft.modelFamily,
          ...(cleanModelId ? { modelId: cleanModelId } : {}),
          ...(cleanNote ? { note: cleanNote } : {}),
        };

    draft.busy = true;
    draft.errorMessage = '';
    syncFormState();
    try {
      await onSubmitAttestation?.(payload);
    } finally {
      draft.busy = false;
      syncFormState();
    }
  });

  cancelBtn.addEventListener('click', () => {
    onCancel?.();
  });

  syncFormState();
  return formBox;
}
