// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// support 仓无 L2 模型写入溯源时的人工外部作者声明内联表单（严格零预填、规范家族受控下拉与本地冲突拦截）。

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

export function detectExplicitModelFamilyFromId(modelId) {
  const lower = String(modelId || '').trim().toLowerCase();
  if (!lower || lower === 'unknown' || lower === 'none' || lower === 'auto' || lower === 'default') {
    return null;
  }
  if (lower.includes('deepseek')) return 'deepseek';
  if (lower.includes('kimi') || lower.includes('moonshot') || /(?:^|\/)k[23][\d._-]/.test(lower)) return 'kimi';
  if (lower.includes('claude') || lower.includes('sonnet') || lower.includes('opus') || lower.includes('haiku')) return 'claude';
  if (lower.includes('gpt-') || lower.includes('codex') || /(?:^|\/)o[134](?:$|[-_])/.test(lower) || lower.includes('openai')) return 'openai';
  if (lower.includes('gemini')) return 'gemini';
  if (lower.includes('qwen')) return 'qwen';
  return null;
}

export function validateExternalAiModelIdConflict(selectedFamily, rawModelId) {
  const fam = String(selectedFamily || '').trim().toLowerCase();
  const trimmedId = String(rawModelId || '').trim();
  if (!trimmedId) return '';
  const lowerId = trimmedId.toLowerCase();
  if (FORBIDDEN_HOST_TOKENS.has(lowerId)) {
    return `精确模型标识（modelId）请填写具体模型名称，勿填写宿主或工具名「${trimmedId}」。`;
  }
  const detected = detectExplicitModelFamilyFromId(trimmedId);
  if (fam && detected && detected !== fam) {
    return `所填模型标识「${trimmedId}」归属 ${detected} 家族，与所选外部作者家族「${fam}」冲突，请核对后修正。`;
  }
  return '';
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
  onSubmitAttestation,
  onCancel,
} = {}) {
  if (typeof mk !== 'function') return null;
  const draft = ensureZeroPrefillDraft(dlg, turnId);

  const formBox = mk('div', null, 'st-wb-subcard st-focus-stack');
  formBox.setAttribute('data-testid', 'external-author-attestation-form');

  const titleText = pendingIntent?.partialOnly
    ? '补充外部作者声明（仅归档已通过子集）'
    : '补充外部作者声明（support 仓异构门禁核验）';
  formBox.append(
    mk('strong', titleText),
    mk('div', '未检出工作台 L2 模型写入溯源记录，请如实声明受审文档的真实撰写来源（默认不预选任何项）：', 'st-muted-xs'),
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
  extRadioLbl.append(extRadio, mk('span', '外部大模型参与撰写（external_ai）', 'st-muted-xs'));

  const humanRadioLbl = mk('label', null, 'st-graph-controls');
  const humanRadio = mk('input');
  humanRadio.type = 'radio';
  humanRadio.name = modeGroupName;
  humanRadio.value = 'human_only';
  humanRadio.checked = draft.mode === 'human_only';
  humanRadio.setAttribute('data-testid', 'attestation-mode-human-only');
  humanRadioLbl.append(humanRadio, mk('span', '纯人工撰写（human_only）', 'st-muted-xs'));

  modeRow.append(extRadioLbl, humanRadioLbl);
  formBox.append(modeRow);

  const extFieldsBox = mk('div', null, 'st-focus-stack');
  extFieldsBox.setAttribute('data-testid', 'attestation-external-ai-fields');

  const familySelect = mk('select', null, 'st-select');
  familySelect.setAttribute('data-testid', 'attestation-family-select');
  const placeholderOpt = mk('option', '请选择外部作者模型家族');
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
  modelIdInput.placeholder = '可选填精确模型标识（如 gemini-2.5-pro 或 claude-sonnet-4-6）';
  modelIdInput.value = draft.modelId || '';

  const noteInput = mk('input', null, 'st-input');
  noteInput.type = 'text';
  noteInput.setAttribute('data-testid', 'attestation-note-input');
  noteInput.placeholder = '可选填简短来源说明（如外部网页端起草后拷入仓库）';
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
    mk('span', '确认上述目标文档由纯人工撰写，无大模型代写', 'st-muted-xs'),
  );
  humanFieldsBox.append(humanConfirmLbl);
  formBox.append(humanFieldsBox);

  const errorEl = mk('div', draft.errorMessage || '', 'st-wb-inline-error');
  errorEl.setAttribute('data-testid', 'attestation-inline-error');
  errorEl.hidden = !draft.errorMessage;
  formBox.append(errorEl);

  const btnRow = mk('div', null, 'st-graph-controls');
  const submitBtn = mk(
    'button',
    pendingIntent?.partialOnly ? '确认声明并归档已通过子集' : '确认声明并归档审阅收据',
    'st-btn st-btn-emerald st-btn-xs',
  );
  submitBtn.type = 'button';
  submitBtn.setAttribute('data-testid', 'attestation-submit-btn');

  const cancelBtn = mk('button', '取消', 'st-btn st-btn-xs');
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
    if (isExt) {
      conflictMsg = validateExternalAiModelIdConflict(draft.modelFamily, draft.modelId);
    }
    const effectiveErr = conflictMsg || draft.errorMessage || '';
    errorEl.textContent = effectiveErr;
    errorEl.hidden = !effectiveErr;

    let canSubmit = false;
    if (!draft.busy) {
      if (isExt) {
        canSubmit = ALLOWED_FAMILY_SET.has(draft.modelFamily) && !conflictMsg;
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
        draft.errorMessage = '请先选择规范的外部作者模型家族。';
        syncFormState();
        return;
      }
      const conflict = validateExternalAiModelIdConflict(draft.modelFamily, draft.modelId);
      if (conflict) {
        draft.errorMessage = conflict;
        syncFormState();
        return;
      }
    } else if (draft.mode === 'human_only') {
      draft.confirmed = Boolean(humanConfirmCb.checked);
      if (!draft.confirmed) {
        draft.errorMessage = '请先勾选纯人工撰写确认项。';
        syncFormState();
        return;
      }
    } else {
      draft.errorMessage = '请先选择外部作者声明模式。';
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
