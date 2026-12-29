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
// 四维澄清体检条与公网防泄密发送前脱敏弹窗组件

import { t, formatList, resolveServerMessage } from '../../i18n.mjs';
import { createDom } from './shared-dom.mjs';
import { inspectClientChatSensitivity } from './sensitivity-guard.mjs';
import { captureBoundRedactionSendExtra, normalizeSessionSlotId } from './dialogue-mod-composer-keys.mjs';
import {
  CLARIFY_DIM_META,
  extractNumbersAndComparators,
  getClarifyDimMetaForProfile,
  readClarifyDimensionEntry,
} from './state-and-tree.mjs';
import { buildLiveClarifyDraftModel, renderLiveClarifyDraftCard } from './clarify-draft.mjs';

export function renderClarifyHealthBar(doc, {
  dlg,
  opts,
  curRepoId,
  writable,
  apiPost,
  onToast,
  onRerender,
  onSendQuickPrompt = null,
  onTriggerBuild = null,
  lpDimMap = null,
  confirmedDims: passedConfirmedDims = null,
}) {
  const { mk, badge, testBtn } = createDom(doc);
  const clarifyStateObj = dlg.clarifyStateByRepo?.[curRepoId] || null;
  const draft = clarifyStateObj?.clarify || dlg.clarifyDraftByRepo[curRepoId] || dlg.clarifyTreeDraft || null;
  const rawDims = draft?.dimensions || {};
  const lpDimReady = lpDimMap && lpDimMap.size > 0;
  const busy = Boolean(dlg.clarifyBusyByRepo[curRepoId]);
  const errMsg = dlg.clarifyErrorByRepo[curRepoId] || null;

  const hasExplicitClarifyDraft = Boolean(
    draft
    && CLARIFY_DIM_META.some(m => {
      const d = readClarifyDimensionEntry(rawDims, m);
      return Boolean(d?.confirmed || d?.conclusion || d?.summary || d?.status === 'proposed' || d?.status === 'rework' || d?.status === 'completed');
    }),
  );
  const explicitConfirmedDims = CLARIFY_DIM_META.filter(m => {
    const d = readClarifyDimensionEntry(rawDims, m);
    return Boolean(d?.confirmed || d?.status === 'completed');
  }).length;
  const snapRef = opts?.snap || null;
  const snapNodes = Array.isArray(snapRef?.nodes) ? snapRef.nodes : [];
  const snapHasReqOrGraph = snapNodes.some(n => n && n.type === 'requirement')
    || (snapRef?.configStatus !== 'unconfigured' && snapNodes.length > 0);
  const hasLiveRelease = Boolean(opts?.lifecycleProgress?.liveReleaseBadge?.hasLiveRelease);
  const hasClarifyReworkStage = Boolean(
    opts?.lifecycleProgress?.macroStages?.some(s => s && s.id === 'clarify' && s.status === 'rework')
    || CLARIFY_DIM_META.some(m => String(readClarifyDimensionEntry(rawDims, m)?.status || '').toLowerCase() === 'rework'),
  );
  const hasFormalBaseline = Boolean(
    !hasClarifyReworkStage
    && ((Number.isFinite(passedConfirmedDims) && passedConfirmedDims >= 4) || snapHasReqOrGraph || hasLiveRelease),
  );
  const preserveMatureBaseline = Boolean(hasFormalBaseline && explicitConfirmedDims === 0);
  const inferredBaselineConfirmed = !hasExplicitClarifyDraft && hasFormalBaseline;
  const confirmedDims = preserveMatureBaseline
    ? 4
    : (hasExplicitClarifyDraft
      ? explicitConfirmedDims
      : (Number.isFinite(passedConfirmedDims)
        ? passedConfirmedDims
        : CLARIFY_DIM_META.filter(m => {
            const d = readClarifyDimensionEntry(rawDims, m);
            const ln = lpDimReady ? (lpDimMap.get(m.id) || lpDimMap.get(m.legacyId)) : null;
            return Boolean(d?.confirmed || d?.status === 'completed' || ln?.confirmed || ln?.status === 'completed');
          }).length));
  const allConfirmed = (hasExplicitClarifyDraft && explicitConfirmedDims >= 4) || (preserveMatureBaseline && hasExplicitClarifyDraft);

  const barWrap = mk('section', null, 'st-card st-wb-panel-card st-clarify-health-card');
  barWrap.setAttribute('data-testid', 'clean-clarify-health-bar');

  const head = mk('div', null, 'st-focus-card-head');
  const hLeft = mk('div', null, 'st-graph-controls');
  hLeft.append(
    mk('strong', t('dialogue.text_ui_1663')),
    badge(
      inferredBaselineConfirmed
        ? (writable ? t('dialogue.baseline_revision') : t('dialogue.baseline_current_readonly'))
        : t('dialogue.confirmed_confirmeddims_4', { confirmed_dims: confirmedDims }),
      allConfirmed || inferredBaselineConfirmed ? 'emerald' : 'indigo',
      { withDot: true },
    ),
  );
  const hasClarifyActivity = Boolean(
    hasExplicitClarifyDraft
    || confirmedDims > 0
    || CLARIFY_DIM_META.some(m => {
      const d = readClarifyDimensionEntry(rawDims, m);
      return Boolean(
        d?.conclusion || d?.summary || d?.confirmed
        || d?.status === 'proposed' || d?.status === 'rework' || d?.status === 'completed',
      );
    }),
  );
  const hRight = mk('div', null, 'st-graph-controls');
  if (hasClarifyActivity) {
    hRight.append(
      testBtn(
        t('dialogue.discard'),
        'clean-dialogue-abandon-clarify-btn',
        'st-btn st-btn-xs',
        async () => {
          if (typeof apiPost !== 'function' || busy || !writable) return;
          dlg.clarifyBusyByRepo[curRepoId] = true;
          dlg.clarifyErrorByRepo[curRepoId] = null;
          onRerender();
          try {
            await apiPost('/api/studio/explore/abandon-clarify', {
              repo: curRepoId,
              sessionId: dlg.activeSessionId || dlg.activeSessionByRepo[curRepoId] || undefined,
            });
            dlg.clarifyDraftByRepo[curRepoId] = null;
            dlg.clarifyTreeDraft = null;
            if (dlg.clarifyStateByRepo) dlg.clarifyStateByRepo[curRepoId] = null;
            await opts.onRefreshEnvAndRail?.();
            onToast?.(t('dialogue.discard_draft_retained_history_dialogue_record'), { tone: 'emerald' });
          } catch (err) {
            dlg.clarifyErrorByRepo[curRepoId] = resolveServerMessage(err, 'dialogue.discard_draft_failed');
            onToast?.(dlg.clarifyErrorByRepo[curRepoId], { tone: 'warn' });
          } finally {
            dlg.clarifyBusyByRepo[curRepoId] = false;
            onRerender();
          }
        },
        busy || !writable,
      ),
    );
  }
  head.append(hLeft, hRight);
  barWrap.append(head);

  const activeDimMeta = getClarifyDimMetaForProfile(opts?.snap?.profileContext || null);
  const liveDraftCard = renderLiveClarifyDraftCard(doc, {
    dlg, curRepoId, writable, apiPost, onToast,
    onRerender: onRerender,
    clarifyStateObj, draft, dimMeta: activeDimMeta,
  });
  if (liveDraftCard) {
    const foldAssumptions = Array.isArray(dlg?.clarifyAssumptionsByRepo?.[curRepoId])
      ? dlg.clarifyAssumptionsByRepo[curRepoId]
      : (Array.isArray(draft?.assumptions) ? draft.assumptions : []);
    const foldModel = buildLiveClarifyDraftModel({
      draft: draft || {},
      clarifyState: clarifyStateObj,
      dimMeta: activeDimMeta,
      assumptions: foldAssumptions,
    });
    const liftDraftFold = mk('details', null, 'st-page-diagnostics-fold st-stage1-live-draft-fold');
    liftDraftFold.setAttribute('data-testid', 'stage1-live-draft-fold');
    liftDraftFold.append(
      mk(
        'summary',
        `${t('common.v018_stage1_card_title')}（${t('common.v018_stage1_fold_summary', {
          required: foldModel.requiredFieldsBeforeGenerate,
          pending: foldModel.questions.length,
        })}）`,
      ),
    );
    liftDraftFold.append(liveDraftCard);
    barWrap.append(liftDraftFold);
  }
  // 紧凑只读四维体检胶囊网格（严禁手填表单输入框）
  const pillsRow = mk('div', null, 'st-clarify-pills-grid');
  for (const meta of activeDimMeta) {
    const srvDim = readClarifyDimensionEntry(rawDims, meta) || {};
    const lpNode = (!inferredBaselineConfirmed && lpDimReady) ? (lpDimMap.get(meta.id) || lpDimMap.get(meta.legacyId)) : null;
    const rawSt = inferredBaselineConfirmed
      ? 'pending'
      : String(srvDim.status || lpNode?.status || (srvDim.confirmed || lpNode?.confirmed ? 'completed' : 'pending')).toLowerCase();
    const st = ['completed', 'proposed', 'rework', 'pending'].includes(rawSt) ? rawSt : 'pending';
    const stTone = (st === 'completed' || inferredBaselineConfirmed) ? 'emerald' : (st === 'proposed' ? 'indigo' : (st === 'rework' ? 'amber' : 'zinc'));
    const stLabel = st === 'completed' ? t('dialogue.confirmed') : (st === 'proposed' ? t('dialogue.pending_confirm') : (st === 'rework' ? t('dialogue.review') : (inferredBaselineConfirmed ? t('dialogue.baseline') : t('dialogue.text_ui_1671'))));
    const summaryText = String(srvDim.conclusion || srvDim.summary || lpNode?.conclusion || '').trim();

    const pill = mk('div', null, `st-clarify-pill is-${st}${dlg.focusedClarifyDimId === meta.id ? ' is-focused' : ''}`);
    pill.setAttribute('data-clarify-dim', meta.id);
    pill.setAttribute('data-clarify-status', st);
    pill.setAttribute('data-testid', `clean-clarify-pill-${meta.id}`);
    pill.dataset.dimId = meta.id;

    const pHead = mk('div', null, 'st-clarify-pill-head');
    pHead.append(
      mk('strong', meta.title, 'st-primary-title'),
      badge(stLabel, stTone, { withDot: true }),
    );
    pill.append(pHead);
    pill.append(mk('div', summaryText || meta.desc, 'st-muted-xs st-clarify-pill-summary'));

    if (st === 'rework' && srvDim.reworkReason) {
      pill.append(mk('div', srvDim.reworkReason, 'st-wb-inline-error'));
    }

    if (st === 'proposed' || st === 'rework') {
      const confirmBtn = testBtn(
        busy ? t('dialogue.confirm') : t('dialogue.user_confirm'),
        `clean-clarify-confirm-dim-${meta.id}`,
        'st-btn st-btn-emerald st-btn-xs',
        async () => {
          if (typeof apiPost !== 'function' || busy || !writable) return;
          dlg.clarifyBusyByRepo[curRepoId] = true;
          dlg.clarifyErrorByRepo[curRepoId] = null;
          onRerender();
          try {
            const nextDims = { ...rawDims };
            nextDims[meta.id] = {
              ...srvDim,
              id: meta.id,
              title: meta.title,
              conclusion: summaryText || srvDim.conclusion || '',
              confirmed: true,
              reconfirm: st === 'rework',
            };
            const res = await apiPost('/api/studio/clarify-state', {
              repo: curRepoId,
              expectedVersion: clarifyStateObj?.version,
              clarifyDraft: { ...(draft || {}), dimensions: nextDims },
            });
            const nextClarify = res?.clarify || res?.clarifyTreeDraft || null;
            dlg.clarifyDraftByRepo[curRepoId] = nextClarify;
            dlg.clarifyTreeDraft = nextClarify;
            dlg.clarifyStateByRepo = dlg.clarifyStateByRepo || {};
            dlg.clarifyStateByRepo[curRepoId] = {
              ...(clarifyStateObj || {}),
              version: res?.version ?? clarifyStateObj?.version,
              clarify: nextClarify,
              state: res?.state || clarifyStateObj?.state,
            };
            await opts.onRefreshEnvAndRail?.();
            onToast?.(t('dialogue.confirmed_meta_title_baseline', { title: meta.title }), { tone: 'emerald' });
          } catch (err) {
            const clarifyErrPayload = {
              ...(err?.payload || {}),
              error: err?.payload?.error || err?.message,
              message: err?.payload?.message || err?.message,
              params: { ...(err?.payload?.params || {}), title: meta.title },
            };
            dlg.clarifyErrorByRepo[curRepoId] = resolveServerMessage(clarifyErrPayload, 'dialogue.confirm_meta_title_failed');
            onToast?.(dlg.clarifyErrorByRepo[curRepoId], { tone: 'warn' });
          } finally {
            dlg.clarifyBusyByRepo[curRepoId] = false;
            onRerender();
          }
        },
        busy || !writable,
      );
      pill.append(confirmBtn);
    }
    pillsRow.append(pill);
  }
  barWrap.append(pillsRow);

  // grill-me 单题追问快捷选项（标 data-dispatch="think"；新建空白对话时隔离隐藏前序会话遗留追问）
  const isBlankIsolated = Boolean(dlg.blankDialogueIsolatedByRepo?.[curRepoId]);
  const nextQuestion = isBlankIsolated ? null : (clarifyStateObj?.state?.nextQuestion || draft?.nextQuestion || null);
  const quickOptions = isBlankIsolated
    ? []
    : (Array.isArray(clarifyStateObj?.state?.quickOptions)
      ? clarifyStateObj.state.quickOptions
      : (Array.isArray(draft?.quickOptions) ? draft.quickOptions : []));
  if (nextQuestion || quickOptions.length > 0) {
    const qBox = mk('div', null, 'st-wb-subcard st-clarify-grill-box');
    qBox.setAttribute('data-testid', 'clean-clarify-grill-card');
    if (nextQuestion) {
      qBox.append(mk('div', t('dialogue.current_nextquestion', { next_question: nextQuestion }), 'st-primary-title'));
    }
    if (quickOptions.length > 0) {
      const optRow = mk('div', null, 'st-graph-controls');
      quickOptions.slice(0, 6).forEach((optText, idx) => {
        const label = typeof optText === 'string' ? optText : (optText?.label || optText?.text || '');
        if (!label) return;
        const optBtn = testBtn(
          label,
          `clean-clarify-quick-opt-${idx}`,
          'st-btn st-btn-xs',
          () => { void onSendQuickPrompt?.(label); },
          !writable || Boolean(dlg.streamingActive),
        );
        optBtn.setAttribute('data-dispatch', 'think');
        optRow.append(optBtn);
      });
      qBox.append(optRow);
    }
    barWrap.append(qBox);
  }

  // 四维就绪后展示边界确认卡（保留 lockedUserEdits 红线数值防篡改锁 + 确认生成初版制品/样例试跑）
  const lockedEdits = {
    ...(dlg.persistedLockedUserEditsByRepo?.[curRepoId] || {}),
    ...(draft?.lockedUserEdits || {}),
    ...(clarifyStateObj?.state?.lockedUserEdits || {}),
  };
  const c4Dim = readClarifyDimensionEntry(rawDims, CLARIFY_DIM_META[3]) || {};
  const redlineText = String(lockedEdits['redlines[0]']?.lockedText || c4Dim.conclusion || '').trim();
  if (allConfirmed || Object.keys(lockedEdits).length > 0) {
    const decCard = mk('div', null, 'st-wb-subcard st-clarify-decision-card');
    decCard.setAttribute('data-testid', 'clean-clarify-decision-card');
    const decHead = mk('div', null, 'st-focus-card-head');
    decHead.append(
      mk('strong', t('dialogue.confirm_protect')),
      badge(allConfirmed ? t('dialogue.generate') : t('dialogue.pending_fill'), allConfirmed ? 'emerald' : 'indigo'),
    );
    decCard.append(decHead);

    const redRow = mk('div', null, 'st-graph-controls');
    const redLabel = mk('span', t('dialogue.locked'), 'st-muted-xs');
    const redValText = redlineText || t('dialogue.row_baseline_lock');
    const redBadge = badge(redValText, 'amber');
    redBadge.setAttribute('data-testid', 'clean-clarify-locked-redline-badge');
    redRow.append(redLabel, redBadge);
    const hasLockedRedline = Boolean(lockedEdits['redlines[0]'] || Object.keys(lockedEdits).length > 0);
    if (writable && typeof apiPost === 'function') {
      const lockBtn = testBtn(
        hasLockedRedline ? t('dialogue.recheck_update') : t('dialogue.lock_current'),
        'clean-clarify-lock-redline-btn',
        'st-btn st-btn-xs',
        async () => {
          const lockedText = redlineText || String(c4Dim.conclusion || '').trim();
          if (!lockedText) {
            onToast?.(t('dialogue.pass_dialogue_row_lock'), { tone: 'warn' });
            return;
          }
          const nextLocks = {
            ...lockedEdits,
            'redlines[0]': {
              fieldKey: 'redlines[0]',
              lockedText,
              lockedNumbersAndComparators: extractNumbersAndComparators(lockedText),
              lockedAt: new Date().toISOString(),
              source: 'user_inline_edit',
            },
          };
          try {
            const res = await apiPost('/api/studio/clarify-state', {
              repo: curRepoId,
              expectedVersion: clarifyStateObj?.version,
              clarifyDraft: draft || { dimensions: rawDims },
              lockedUserEdits: nextLocks,
            });
            dlg.clarifyStateByRepo = dlg.clarifyStateByRepo || {};
            dlg.clarifyStateByRepo[curRepoId] = {
              ...(clarifyStateObj || {}),
              version: res?.version ?? clarifyStateObj?.version,
              clarify: res?.clarify || draft,
              state: res?.state || { ...(clarifyStateObj?.state || {}), lockedUserEdits: nextLocks },
            };
            onToast?.(t('dialogue.locked_protect'), { tone: 'emerald' });
            onRerender();
          } catch (err) {
            onToast?.(resolveServerMessage(err, 'dialogue.write_lock_failed'), { tone: 'warn' });
          }
        },
        busy || !writable,
      );
      redRow.append(lockBtn);
    }
    decCard.append(redRow);

    const buildRow = mk('div', null, 'st-graph-controls');
    const buildBtn = testBtn(
      t('dialogue.confirm_generate_artifact_sample_trial'),
      'clean-clarify-confirm-build-btn',
      'st-btn st-btn-emerald st-btn-xs',
      () => { void onTriggerBuild?.(); },
      !writable || Boolean(dlg.streamingActive),
    );
    buildBtn.setAttribute('data-dispatch', 'exec');
    buildRow.append(buildBtn);
    decCard.append(buildRow);
    barWrap.append(decCard);
  }

  if (errMsg) {
    barWrap.append(mk('div', errMsg, 'st-wb-inline-error'));
  }

  return barWrap;
}

export function isSensitiveInterceptError(status, code, errPayload = null) {
  if (Number(status) !== 409) return false;
  const effectiveCode = String(code || errPayload?.code || '').trim();
  return effectiveCode === 'PUBLIC_SENSITIVE_INPUT_INTERCEPTED'
    || effectiveCode === 'SENSITIVE_CONTENT_REQUIRES_CONFIRMATION'
    || errPayload?.blocked === true;
}

export function buildRedactionModalState({
  rawText,
  check = null,
  sendExtra = {},
  curRepoId = null,
  dlg = null,
  fromOverride = false,
  errPayload = null,
  originPrefill = null,
} = {}) {
  const safeRaw = String(rawText ?? '');
  const resolvedCheck = check || inspectClientChatSensitivity(safeRaw);
  const reasons = Array.isArray(errPayload?.reasons) && errPayload.reasons.length > 0
    ? errPayload.reasons
    : (Array.isArray(resolvedCheck?.reasons) ? resolvedCheck.reasons : []);
  const reasonLabels = Array.isArray(errPayload?.reasonLabels) && errPayload.reasonLabels.length > 0
    ? errPayload.reasonLabels
    : (Array.isArray(resolvedCheck?.reasonLabels) && resolvedCheck.reasonLabels.length > 0
      ? resolvedCheck.reasonLabels
      : reasons.map(r => String(r)));
  const hits = Array.isArray(errPayload?.hits) && errPayload.hits.length > 0
    ? errPayload.hits
    : (Array.isArray(resolvedCheck?.hits) ? resolvedCheck.hits : []);
  const sensitiveColumns = Array.isArray(resolvedCheck?.sensitiveColumns) ? resolvedCheck.sensitiveColumns : [];
  return {
    rawText: safeRaw,
    maskedText: typeof errPayload?.maskedText === 'string' && errPayload.maskedText
      ? errPayload.maskedText
      : (resolvedCheck?.maskedText ?? safeRaw),
    reasons,
    reasonLabels,
    hits,
    tableColumns: Array.isArray(resolvedCheck?.tableColumns) ? resolvedCheck.tableColumns : [],
    sensitiveColumns,
    selectedColKeys: sensitiveColumns.map(c => c.key),
    ...captureBoundRedactionSendExtra(sendExtra, curRepoId, dlg),
    fromOverride: Boolean(fromOverride),
    ...(originPrefill ? { originPrefill: { ...originPrefill } } : {}),
  };
}

export function openSharedRedactionModal(dlg, params = {}) {
  if (!dlg || typeof dlg !== 'object') return null;
  dlg.redactionModal = buildRedactionModalState({ ...params, dlg });
  return dlg.redactionModal;
}

export function renderSharedRedactionModalWithBinding(doc, {
  dlg,
  curRepoId,
  onConfirmSend,
  onCancel,
  onToast = null,
  rerender = null,
} = {}) {
  if (!doc || !dlg?.redactionModal) return null;
  return renderChatRedactionModal(doc, {
    dlg,
    onConfirmSend: maskedText => {
      const modalSnap = dlg.redactionModal;
      dlg.redactionModal = null;
      const currentSessionId = dlg.activeSessionByRepo?.[curRepoId] ?? dlg.activeSessionId ?? null;
      const boundRepoId = modalSnap?.boundRepoId ?? null;
      const boundSessionId = modalSnap?.boundSessionId ?? null;
      if (
        !modalSnap
        || boundRepoId !== (curRepoId ?? null)
        || normalizeSessionSlotId(boundSessionId) !== normalizeSessionSlotId(currentSessionId)
      ) {
        if (modalSnap?.originPrefill) dlg.pendingExecPrefill = { ...modalSnap.originPrefill };
        onToast?.(t('dialogue.session_switched_cancel_send'), { tone: 'warn' });
        rerender?.();
        return;
      }
      void onConfirmSend?.(maskedText, modalSnap);
    },
    onCancel: () => {
      const modalSnap = dlg.redactionModal;
      dlg.redactionModal = null;
      if (modalSnap?.originPrefill && !dlg.pendingExecPrefill) {
        dlg.pendingExecPrefill = { ...modalSnap.originPrefill };
      }
      onCancel?.(modalSnap);
    },
  });
}

export function renderChatRedactionModal(doc, { dlg, onConfirmSend, onCancel }) {
  const { mk, badge, testBtn } = createDom(doc);
  const modalState = dlg.redactionModal;
  if (!modalState) return null;

  const backdrop = mk('div', null, 'st-modal-backdrop');
  backdrop.addEventListener('click', ev => { if (ev.target === backdrop) onCancel(); });
  const box = mk('div', null, 'st-card st-modal st-blind-modal-card st-redaction-modal');
  box.setAttribute('data-testid', 'clean-chat-redaction-modal');
  box.setAttribute('role', 'dialog');

  const head = mk('div', null, 'st-focus-card-head st-redaction-modal-head');
  head.append(
    mk('strong', t('dialogue.send_sensitive_redact')),
    badge(t('dialogue.public_intercept'), 'amber', { withDot: true }),
  );
  box.append(head);

  // 单一可滚内容区（严格配合 80vh 高度与吸底按钮栏，不产生双同轴滚动）
  const scrollBody = mk('div', null, 'st-redaction-modal-body');
  scrollBody.setAttribute('data-testid', 'redaction-modal-scroll-body');

  if (Array.isArray(modalState.reasonLabels) && modalState.reasonLabels.length > 0) {
    scrollBody.append(mk('div', t('dialogue.item_modalstate_reasonlabels_join', { join: formatList(modalState.reasonLabels) }), 'st-notice-banner is-warn'));
  }

  const hitsList = Array.isArray(modalState.hits) && modalState.hits.length > 0
    ? modalState.hits
    : (Array.isArray(modalState.reasons) ? modalState.reasons.map((r, i) => ({ rule: String(r), index: i + 1 })) : []);
  const formatHitLine = (hit, idx) => {
    const ruleText = String(hit?.rule || hit?.ruleId || hit?.category || 'sensitive');
    const tierPrefix = hit?.tier ? `[${hit.tier}] ` : '';
    const posText = Number.isInteger(hit?.offset) ? `#${hit.offset}` : `#${idx + 1}`;
    const snippetText = typeof hit?.maskedSnippet === 'string' && hit.maskedSnippet.trim()
      ? ` | ${hit.maskedSnippet.trim()}`
      : '';
    return `${posText} - ${tierPrefix}${ruleText}${snippetText}`;
  };
  if (hitsList.length > 10) {
    const ruleSet = [...new Set(hitsList.map(h => String(h?.rule || h?.ruleId || h?.category || 'sensitive')))];
    const summaryEl = mk(
      'div',
      t('dialogue.redaction_hits_over_limit_summary', { count: hitsList.length, rules: ruleSet.join(', ') }),
      'st-notice-banner is-info',
    );
    summaryEl.setAttribute('data-testid', 'redaction-hits-summary');
    scrollBody.append(summaryEl);

    const expandFold = mk('details', null, 'st-page-diagnostics-fold');
    expandFold.setAttribute('data-testid', 'redaction-hits-expand');
    expandFold.append(mk('summary', t('dialogue.redaction_hits_expand_label', { count: hitsList.length }), 'st-touch-target-44'));
    const listWrap = mk('div', null, 'st-focus-stack');
    listWrap.setAttribute('data-testid', 'redaction-hits-list');
    for (let idx = 0; idx < hitsList.length; idx += 1) {
      listWrap.append(mk('div', formatHitLine(hitsList[idx], idx), 'st-muted-xs st-tabular'));
    }
    expandFold.append(listWrap);
    scrollBody.append(expandFold);
  } else if (hitsList.length > 0) {
    const listWrap = mk('div', null, 'st-focus-stack');
    listWrap.setAttribute('data-testid', 'redaction-hits-list');
    for (let idx = 0; idx < hitsList.length; idx += 1) {
      listWrap.append(mk('div', formatHitLine(hitsList[idx], idx), 'st-muted-xs st-tabular'));
    }
    scrollBody.append(listWrap);
  }

  const hasSensitiveTableSignal = Boolean(
    (Array.isArray(modalState.reasons) && modalState.reasons.includes('public_sensitive_table'))
    || (Array.isArray(modalState.sensitiveColumns) && modalState.sensitiveColumns.length > 0),
  );
  if (hasSensitiveTableSignal && Array.isArray(modalState.tableColumns) && modalState.tableColumns.length > 0) {
    const colBox = mk('div', null, 'st-focus-title-row');
    colBox.append(mk('span', t('dialogue.sheet_column_redact'), 'st-muted-xs'));
    const selectedSet = new Set(modalState.selectedColKeys || []);
    for (const colMeta of modalState.tableColumns) {
      const cLbl = mk('label', null, 'st-wb-check-label st-touch-target-44');
      const chk = mk('input');
      chk.type = 'checkbox';
      chk.checked = selectedSet.has(colMeta.key);
      chk.addEventListener('change', () => {
        if (chk.checked) selectedSet.add(colMeta.key);
        else selectedSet.delete(colMeta.key);
        modalState.selectedColKeys = [...selectedSet];
        const rescanned = inspectClientChatSensitivity(modalState.rawText, selectedSet);
        modalState.maskedText = rescanned.maskedText;
        previewPre.textContent = rescanned.maskedText;
      });
      cLbl.append(chk, mk('span', colMeta.colName || colMeta.key));
      colBox.append(cLbl);
    }
    scrollBody.append(colBox);
  }

  if (modalState.rawText) {
    scrollBody.append(mk('div', t('dialogue.redaction_before_preview_label'), 'st-muted-xs'));
    const origPre = mk('pre', String(modalState.rawText), 'st-code-block');
    origPre.setAttribute('data-testid', 'clean-chat-redaction-original-preview');
    scrollBody.append(origPre);
  }

  scrollBody.append(mk('div', t('dialogue.model_dialogue_redact'), 'st-muted-xs'));
  const previewPre = mk('pre', modalState.maskedText || '', 'st-code-block');
  previewPre.setAttribute('data-testid', 'clean-chat-redaction-preview');
  scrollBody.append(previewPre);
  box.append(scrollBody);

  const actions = mk('div', null, 'st-graph-controls st-redaction-modal-actions');
  actions.setAttribute('data-testid', 'redaction-modal-actions');
  actions.append(
    testBtn(t('dialogue.redact_continue_send'), 'clean-chat-redaction-confirm-btn', 'st-btn st-btn-emerald st-btn-xs st-touch-target-44', () => {
      onConfirmSend(modalState.maskedText);
    }),
    testBtn(t('dialogue.back_change'), 'clean-chat-redaction-cancel-btn', 'st-btn st-btn-xs st-touch-target-44', () => {
      onCancel();
    }),
  );
  box.append(actions);
  backdrop.append(box);
  return backdrop;
}
