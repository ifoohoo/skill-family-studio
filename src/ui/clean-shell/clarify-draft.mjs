// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// CHG-V018-05 阶段①零必填只读活草稿卡、你来定安全默认值与人类一次性定稿标记

import { t, resolveServerMessage } from '../../i18n.mjs';
import {
  CLARIFY_DIM_META,
  readClarifyDimensionEntry,
} from './state-tree-core.mjs';

const DEFAULT_KEY_BY_DIM = Object.freeze({
  C1: 'common.v018_stage1_default_c1',
  C2: 'common.v018_stage1_default_c2',
  C3: 'common.v018_stage1_default_c3',
  C4: 'common.v018_stage1_default_c4',
});

const QUESTION_KEY_BY_DIM = Object.freeze({
  C1: 'common.v018_stage1_question_c1',
  C2: 'common.v018_stage1_question_c2',
  C3: 'common.v018_stage1_question_c3',
  C4: 'common.v018_stage1_question_c4',
});

let localTokenSeq = 0;

function createOnceToken() {
  try {
    if (globalThis.crypto?.randomUUID) return `human-${globalThis.crypto.randomUUID()}`;
  } catch {}
  localTokenSeq += 1;
  return `human-${Date.now()}-${localTokenSeq}`;
}

function safeDefaultForDim(dimId) {
  return t(DEFAULT_KEY_BY_DIM[dimId] || 'common.v018_stage1_default_c1');
}

function questionForDim(dimId) {
  return t(QUESTION_KEY_BY_DIM[dimId] || 'common.v018_stage1_question_final');
}

function normalizeAssumption(raw, fallbackId) {
  if (!raw) return null;
  if (typeof raw === 'string') {
    return { id: fallbackId, dimId: '', label: t('common.v018_stage1_card_title'), value: raw, source: 'draft' };
  }
  if (typeof raw !== 'object') return null;
  const value = String(raw.value ?? raw.default ?? raw.assumption ?? raw.text ?? '').trim();
  if (!value) return null;
  return {
    id: String(raw.id || fallbackId),
    dimId: String(raw.dimId || raw.dim || ''),
    label: String(raw.label || raw.title || raw.question || t('common.v018_stage1_card_title')),
    value,
    source: String(raw.source || 'draft'),
  };
}

export function buildLiveClarifyDraftModel({
  draft = null,
  clarifyState = null,
  dimMeta = CLARIFY_DIM_META,
  assumptions = [],
} = {}) {
  const effectiveDraft = draft && typeof draft === 'object' ? draft : {};
  const dims = effectiveDraft.dimensions && typeof effectiveDraft.dimensions === 'object'
    ? effectiveDraft.dimensions
    : effectiveDraft;
  const knownFacts = [];
  const missingDims = [];
  for (const meta of dimMeta) {
    const entry = readClarifyDimensionEntry(dims, meta) || {};
    const value = String(entry.conclusion || entry.summary || entry.answer || entry.text || '').trim();
    if (value) {
      knownFacts.push({ id: `fact-${meta.id}`, dimId: meta.id, label: meta.title, value, status: entry.status || (entry.confirmed ? 'completed' : 'proposed') });
    } else {
      missingDims.push(meta);
    }
  }
  const rawKnown = Array.isArray(effectiveDraft.knownFacts) ? effectiveDraft.knownFacts : [];
  for (const item of rawKnown) {
    const norm = normalizeAssumption(item, `fact-extra-${knownFacts.length}`);
    if (norm && !knownFacts.some(f => f.value === norm.value && f.label === norm.label)) {
      knownFacts.push({ id: norm.id, dimId: norm.dimId, label: norm.label, value: norm.value, status: 'known' });
    }
  }
  if (knownFacts.length === 0) {
    const summary = String(effectiveDraft.summary || '').trim();
    knownFacts.push({
      id: 'fact-draft',
      dimId: '',
      label: t('common.v018_stage1_card_title'),
      value: summary || t('common.v018_stage1_draft_ready'),
      status: 'draft',
    });
  }

  const mergedAssumptions = [];
  const addAssumption = raw => {
    const norm = normalizeAssumption(raw, `assumption-${mergedAssumptions.length + 1}`);
    if (!norm) return;
    if (mergedAssumptions.some(a => a.id === norm.id || (a.dimId && norm.dimId && a.dimId === norm.dimId && a.value === norm.value))) return;
    mergedAssumptions.push(norm);
  };
  for (const item of Array.isArray(assumptions) ? assumptions : []) addAssumption(item);
  for (const item of Array.isArray(effectiveDraft.assumptions) ? effectiveDraft.assumptions : []) addAssumption(item);
  for (const meta of missingDims) {
    const dimId = meta.id;
    if (mergedAssumptions.some(a => a.dimId === dimId)) continue;
    addAssumption({
      id: `assumption-${dimId}`,
      dimId,
      label: meta.title,
      value: safeDefaultForDim(dimId),
      source: 'missing_fact',
    });
  }

  const questions = [];
  const explicitQuestions = [];
  const stateQuestions = clarifyState?.state?.questions;
  if (Array.isArray(effectiveDraft.questions)) explicitQuestions.push(...effectiveDraft.questions);
  if (Array.isArray(stateQuestions)) explicitQuestions.push(...stateQuestions);
  const nextQuestion = clarifyState?.state?.nextQuestion || effectiveDraft.nextQuestion;
  if (typeof nextQuestion === 'string' && nextQuestion.trim()) explicitQuestions.push(nextQuestion);
  for (const raw of explicitQuestions) {
    if (questions.length >= 2) break;
    const prompt = typeof raw === 'string' ? raw.trim() : String(raw?.prompt || raw?.question || raw?.title || '').trim();
    if (!prompt || questions.some(q => q.prompt === prompt)) continue;
    const dimId = typeof raw === 'object' && raw ? String(raw.dimId || raw.dim || '') : '';
    questions.push({
      id: typeof raw === 'object' && raw?.id ? String(raw.id) : `decision-${questions.length + 1}`,
      prompt,
      dimId,
      safeDefault: (typeof raw === 'object' && raw ? String(raw.safeDefault || raw.default || '') : '') || (dimId ? safeDefaultForDim(dimId) : safeDefaultForDim('C1')),
    });
  }
  for (const meta of missingDims) {
    if (questions.length >= 2) break;
    const prompt = questionForDim(meta.id);
    if (questions.some(q => q.prompt === prompt)) continue;
    questions.push({
      id: `decision-${meta.id}`,
      prompt,
      dimId: meta.id,
      safeDefault: safeDefaultForDim(meta.id),
    });
  }
  if (questions.length === 0) {
    questions.push({
      id: 'decision-final',
      prompt: t('common.v018_stage1_question_final'),
      dimId: '',
      safeDefault: String(effectiveDraft.summary || '').trim() || safeDefaultForDim('C1'),
    });
  }
  const safeDefaults = {};
  for (const meta of dimMeta) safeDefaults[meta.id] = safeDefaultForDim(meta.id);

  return {
    requiredFieldsBeforeGenerate: 0,
    draft: effectiveDraft,
    knownFacts,
    assumptions: mergedAssumptions,
    questions: questions.slice(0, 2),
    safeDefaults,
  };
}

function createNode(doc, tag, text, cls) {
  const node = doc.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = String(text);
  if (cls) node.className = cls;
  return node;
}

export function renderLiveClarifyDraftCard(doc, {
  dlg = null,
  curRepoId = '',
  writable = true,
  apiPost = null,
  onToast = null,
  onRerender = null,
  clarifyStateObj = null,
  draft = null,
  dimMeta = CLARIFY_DIM_META,
  assumptions = null,
} = {}) {
  if (!doc) return null;
  const root = createNode(doc, 'section', null, 'st-card st-wb-panel-card st-stage1-live-draft-card');
  root.setAttribute('data-testid', 'stage1-live-draft-card');
  root.setAttribute('data-readonly', '1');
  root.setAttribute('data-required-fields', '0');

  const effectiveDraft = draft
    || clarifyStateObj?.clarify
    || dlg?.clarifyDraftByRepo?.[curRepoId]
    || dlg?.clarifyTreeDraft
    || {};
  const repoAssumptions = dlg?.clarifyAssumptionsByRepo?.[curRepoId];
  const localAssumptions = Array.isArray(assumptions)
    ? assumptions.map(a => ({ ...a }))
    : (Array.isArray(repoAssumptions)
      ? repoAssumptions.map(a => ({ ...a }))
      : (Array.isArray(effectiveDraft.assumptions) ? effectiveDraft.assumptions.map(a => ({ ...a })) : []));
  const resolvedQuestionIds = new Set(Array.isArray(dlg?.clarifyResolvedDecisionsByRepo?.[curRepoId])
    ? dlg.clarifyResolvedDecisionsByRepo[curRepoId]
    : []);
  let humanConfirmed = false;
  let onceToken = '';
  let finalized = Boolean(dlg?._stage1FinalizedByRepo?.[curRepoId] || clarifyStateObj?.state?.finalized);
  let busy = false;
  let errorMessage = '';
  let statusMessage = '';

  const paint = () => {
    root.replaceChildren();
    const model = buildLiveClarifyDraftModel({
      draft: effectiveDraft,
      clarifyState: clarifyStateObj,
      dimMeta,
      assumptions: localAssumptions,
    });
    root.setAttribute('data-required-fields', String(model.requiredFieldsBeforeGenerate));
    root.setAttribute('data-finalized', finalized ? '1' : '0');

    const head = createNode(doc, 'div', null, 'st-focus-card-head');
    head.append(
      createNode(doc, 'strong', t('common.v018_stage1_card_title')),
      createNode(doc, 'span', t('common.v018_stage1_readonly'), 'st-badge st-badge-indigo'),
    );
    root.append(head);
    const requiredEl = createNode(doc, 'div', t('common.v018_stage1_required_fields_count', { count: model.requiredFieldsBeforeGenerate }), 'st-muted-xs');
    requiredEl.setAttribute('data-testid', 'stage1-required-fields-count');
    root.append(requiredEl);

    const draftBox = createNode(doc, 'div', null, 'st-wb-subcard st-focus-stack');
    draftBox.setAttribute('data-testid', 'stage1-live-draft-body');
    draftBox.append(createNode(doc, 'div', String(effectiveDraft.summary || t('common.v018_stage1_draft_ready')), 'st-muted-xs'));

    const knownTitle = createNode(doc, 'div', t('common.v018_stage1_known_facts'), 'sidebar-section-lbl');
    draftBox.append(knownTitle);
    const knownList = createNode(doc, 'div', null, 'st-focus-stack');
    knownList.setAttribute('data-testid', 'stage1-known-facts-list');
    for (const fact of model.knownFacts) {
      const row = createNode(doc, 'div', `${fact.label}：${fact.value}`, 'st-muted-xs');
      row.setAttribute('data-testid', `stage1-known-fact-${fact.id}`);
      knownList.append(row);
    }
    draftBox.append(knownList);

    const assumptionsTitle = createNode(doc, 'div', t('common.v018_stage1_missing_as_assumptions'), 'sidebar-section-lbl');
    draftBox.append(assumptionsTitle);
    const assumptionsList = createNode(doc, 'div', null, 'st-focus-stack');
    assumptionsList.setAttribute('data-testid', 'stage1-assumptions-list');
    if (model.assumptions.length === 0) {
      assumptionsList.append(createNode(doc, 'div', t('common.v018_stage1_assumptions_empty'), 'st-muted-xs'));
    } else {
      for (const assumption of model.assumptions) {
        const row = createNode(doc, 'div', `${assumption.label}：${assumption.value}`, 'st-muted-xs');
        row.setAttribute('data-assumption-id', assumption.id);
        row.setAttribute('data-assumption-source', assumption.source || 'missing_fact');
        assumptionsList.append(row);
      }
    }
    draftBox.append(assumptionsList);
    root.append(draftBox);

    const questionsBox = createNode(doc, 'div', null, 'st-wb-subcard st-focus-stack');
    questionsBox.setAttribute('data-testid', 'stage1-key-decisions');
    questionsBox.append(createNode(doc, 'div', t('common.v018_stage1_key_decisions'), 'sidebar-section-lbl'));
    model.questions.forEach((question, idx) => {
      const qRow = createNode(doc, 'div', null, 'st-focus-stack');
      qRow.setAttribute('data-testid', `stage1-decision-question-${idx}`);
      qRow.setAttribute('data-question-id', question.id);
      qRow.append(createNode(doc, 'div', question.prompt, 'st-muted-xs'));
      const youDecideBtn = createNode(doc, 'button', t('common.v018_stage1_you_decide'), 'st-btn st-btn-xs');
      youDecideBtn.type = 'button';
      youDecideBtn.setAttribute('data-testid', `stage1-you-decide-${idx}`);
      const resolved = resolvedQuestionIds.has(question.id);
      if (resolved) {
        youDecideBtn.disabled = true;
        qRow.setAttribute('data-resolved', '1');
      } else if (finalized) {
        youDecideBtn.disabled = true;
      }
      youDecideBtn.addEventListener('click', async () => {
        if (youDecideBtn.disabled || busy || finalized) return;
        const safeValue = question.safeDefault;
        const assumptionId = `assumption-${question.id}`;
        const idxExisting = localAssumptions.findIndex(a => a && (a.id === assumptionId || (question.dimId && a.dimId === question.dimId)));
        const nextAssumption = {
          id: assumptionId,
          dimId: question.dimId || '',
          label: question.prompt,
          value: safeValue,
          source: 'you_decide',
        };
        if (idxExisting >= 0) localAssumptions[idxExisting] = nextAssumption;
        else localAssumptions.push(nextAssumption);
        resolvedQuestionIds.add(question.id);
        if (dlg) {
          dlg.clarifyAssumptionsByRepo = dlg.clarifyAssumptionsByRepo || {};
          dlg.clarifyAssumptionsByRepo[curRepoId] = localAssumptions.map(a => ({ ...a }));
          dlg.clarifyResolvedDecisionsByRepo = dlg.clarifyResolvedDecisionsByRepo || {};
          dlg.clarifyResolvedDecisionsByRepo[curRepoId] = [...resolvedQuestionIds];
        }
        statusMessage = t('common.v018_stage1_you_decide_applied', { value: safeValue });
        errorMessage = '';
        const nextDraft = {
          ...(effectiveDraft && typeof effectiveDraft === 'object' ? effectiveDraft : {}),
          assumptions: localAssumptions.map(a => ({ ...a })),
        };
        if (question.dimId && ['C1', 'C2', 'C3', 'C4'].includes(question.dimId)) {
          const existingDims = nextDraft.dimensions && typeof nextDraft.dimensions === 'object' ? { ...nextDraft.dimensions } : {};
          const prevDim = existingDims[question.dimId] && typeof existingDims[question.dimId] === 'object'
            ? existingDims[question.dimId]
            : (nextDraft.dimensions ? null : (nextDraft[question.dimId] && typeof nextDraft[question.dimId] === 'object' ? nextDraft[question.dimId] : null));
          existingDims[question.dimId] = {
            ...(prevDim || {}),
            id: question.dimId,
            title: (dimMeta.find(m => m.id === question.dimId)?.title) || question.dimId,
            conclusion: safeValue,
            status: 'proposed',
            proposed: true,
            confirmed: false,
          };
          nextDraft.dimensions = existingDims;
        }
        paint();
        if (typeof apiPost === 'function') {
          try {
            const res = await apiPost('/api/studio/clarify-state', {
              repo: curRepoId,
              ...(clarifyStateObj?.version !== undefined ? { expectedVersion: clarifyStateObj.version } : {}),
              clarifyDraft: nextDraft,
              ...(clarifyStateObj?.state?.lockedUserEdits ? { lockedUserEdits: clarifyStateObj.state.lockedUserEdits } : {}),
              assumptions: localAssumptions.map(a => ({ ...a })),
              resolvedDecisions: [...resolvedQuestionIds],
            });
            if (dlg) {
              if (res?.clarify) dlg.clarifyDraftByRepo = { ...(dlg.clarifyDraftByRepo || {}), [curRepoId]: res.clarify };
              if (res?.state) {
                dlg.clarifyStateByRepo = dlg.clarifyStateByRepo || {};
                dlg.clarifyStateByRepo[curRepoId] = {
                  ...(dlg.clarifyStateByRepo[curRepoId] || {}),
                  version: res.version,
                  clarify: res.clarify || res.clarifyTreeDraft || null,
                  state: res.state,
                };
              }
            }
          } catch (err) {
            errorMessage = resolveServerMessage(err, '') || (err?.message || '');
          }
        }
        onToast?.(statusMessage, { tone: 'emerald' });
        paint();
        onRerender?.();
      });
      qRow.append(youDecideBtn);
      questionsBox.append(qRow);
    });
    root.append(questionsBox);

    const finalBox = createNode(doc, 'div', null, 'st-wb-subcard st-focus-stack');
    finalBox.setAttribute('data-testid', 'stage1-finalize-box');
    const confirmLabel = createNode(doc, 'label', null, 'st-graph-controls');
    if (confirmLabel.style) {
      confirmLabel.style.minHeight = '44px';
      confirmLabel.style.display = 'inline-flex';
      confirmLabel.style.alignItems = 'center';
      confirmLabel.style.cursor = 'pointer';
    }
    const confirmCb = doc.createElement('input');
    if (confirmCb.style) {
      confirmCb.style.minWidth = '20px';
      confirmCb.style.minHeight = '20px';
    }
    confirmCb.type = 'checkbox';
    confirmCb.checked = humanConfirmed;
    confirmCb.disabled = !writable || finalized || busy;
    confirmCb.setAttribute('data-testid', 'stage1-finalize-human-confirm');
    confirmCb.addEventListener('change', ev => {
      const targetChecked = ev?.target && 'checked' in ev.target ? ev.target.checked : confirmCb.checked;
      humanConfirmed = Boolean(targetChecked);
      onceToken = humanConfirmed ? createOnceToken() : '';
      paint();
    });
    confirmLabel.append(confirmCb, createNode(doc, 'span', t('common.v018_stage1_finalize_human_confirm'), 'st-muted-xs'));
    finalBox.append(confirmLabel);

    const finalizeBtn = createNode(
      doc,
      'button',
      finalized ? t('common.v018_stage1_finalize_done') : t('common.v018_stage1_finalize_btn'),
      'st-btn st-btn-xs st-btn-emerald',
    );
    finalizeBtn.type = 'button';
    finalizeBtn.setAttribute('data-testid', 'stage1-finalize-btn');
    finalizeBtn.setAttribute('data-once-human-confirm', '1');
    if (humanConfirmed && onceToken && !finalized) finalizeBtn.setAttribute('data-confirmation-token', onceToken);
    finalizeBtn.disabled = !writable || finalized || busy || !humanConfirmed;
    finalizeBtn.addEventListener('click', async () => {
      if (finalized || busy || !writable) return;
      if (!humanConfirmed || !onceToken) {
        errorMessage = t('common.v018_stage1_finalize_requires_human');
        paint();
        return;
      }
      const token = onceToken;
      onceToken = '';
      busy = true;
      errorMessage = '';
      statusMessage = '';
      paint();
      try {
        if (typeof apiPost !== 'function') throw new Error('API_POST_UNAVAILABLE');
        const sessionId = dlg?.activeSessionId || dlg?.activeSessionByRepo?.[curRepoId] || '';
        const nextDraft = {
          ...(effectiveDraft && typeof effectiveDraft === 'object' ? effectiveDraft : {}),
          assumptions: localAssumptions.map(a => ({ ...a })),
        };
        await apiPost('/api/studio/clarify-state', {
          repo: curRepoId,
          ...(clarifyStateObj?.version !== undefined ? { expectedVersion: clarifyStateObj.version } : {}),
          clarifyDraft: nextDraft,
          ...(clarifyStateObj?.state?.lockedUserEdits ? { lockedUserEdits: clarifyStateObj.state.lockedUserEdits } : {}),
          finalize: true,
          humanConfirmed: true,
          confirmationToken: token,
          sessionId,
          interactiveSession: Boolean(sessionId),
        });
        finalized = true;
        humanConfirmed = false;
        statusMessage = t('common.v018_stage1_finalize_done');
        if (dlg) {
          dlg._stage1FinalizedByRepo = dlg._stage1FinalizedByRepo || {};
          dlg._stage1FinalizedByRepo[curRepoId] = true;
        }
        onToast?.(statusMessage, { tone: 'emerald' });
      } catch (err) {
        errorMessage = t('common.v018_stage1_finalize_failed', { message: resolveServerMessage(err, '') || (err?.message || '') });
        onToast?.(errorMessage, { tone: 'warn' });
      } finally {
        busy = false;
        paint();
        onRerender?.();
      }
    });
    finalBox.append(finalizeBtn);
    root.append(finalBox);

    if (statusMessage) {
      const statusEl = createNode(doc, 'div', statusMessage, 'st-muted-xs');
      statusEl.setAttribute('data-testid', 'stage1-live-draft-status');
      root.append(statusEl);
    }
    if (errorMessage) {
      const errEl = createNode(doc, 'div', errorMessage, 'st-notice-banner is-warn');
      errEl.setAttribute('data-testid', 'stage1-live-draft-error');
      errEl.setAttribute('role', 'alert');
      root.append(errEl);
    }
  };

  paint();
  return root;
}
