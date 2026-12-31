// @requirement REQ-STUDIO-044
// @spec SPEC-STUDIO-20261227
// 对话顶栏紧凑基线徽标计算（D2）与新建空白对话隔离辅助（W3.3，保护 lockedUserEdits）

import { resolveServerMessage, t } from '../../i18n.mjs';
import { computeTrueWindowStats } from '../tri-shell-state.mjs';
import { applyReadOnlyLockToButton, createDom } from './shared-dom.mjs';
import { extractErrorCodeAndStatus } from './state-and-tree.mjs';
import { clearPendingCleanRemount } from './pending-clean-remount.mjs';
import {
  bumpDialogueEpoch,
  clearPendingStreamOverwriteAuthorizations,
  clearSendingPendingWindow,
  ensureSessionBucket,
} from './dialogue-mod-composer-keys.mjs';

export function resolveTopbarContextDisplay({ turns = [], activeMeta = {}, streamingActive = false } = {}) {
  const lastUsageTurn = [...turns].reverse().find(turn => turn?.usage);
  const usageObj = lastUsageTurn?.usage || activeMeta?.usage || null;
  const totalTokens = usageObj
    ? Number(usageObj.occupancyTokens ?? ((Number(usageObj.inputTokens || 0) + Number(usageObj.outputTokens || 0)) || 0))
    : 0;
  const ctxWin = Number(usageObj?.contextWindowTokens || 0) || 0;
  const wStat = ctxWin > 0 && totalTokens > 0 ? computeTrueWindowStats(totalTokens, ctxWin) : null;
  const bpNum = Number(usageObj?.windowRatioBp || wStat?.windowRatioBp || 0) || 0;
  const ratioPct = bpNum > 0 ? (bpNum / 100).toFixed(1) : (wStat?.known ? wStat.trueWindowPercent.toFixed(1) : null);
  const watermarkLevel = usageObj?.watermarkLevel
    || wStat?.watermarkLevel
    || (bpNum > 3500 ? 'high_watermark' : (bpNum >= 2500 ? 'caution' : (totalTokens > 0 ? 'normal' : 'unknown')));
  const hasCompletedAssistantTurn = turns.some(turn => turn && turn.role === 'assistant' && !turn.isStreaming);
  const tokenText = ratioPct
    ? (watermarkLevel === 'high_watermark'
      ? t('dialogue.topbar_context_compact_high', { ratio: ratioPct })
      : (watermarkLevel === 'caution'
        ? t('dialogue.topbar_context_compact_caution', { ratio: ratioPct })
        : t('dialogue.topbar_context_compact_pct', { ratio: ratioPct })))
    : (totalTokens > 0
      ? t('dialogue.topbar_context_compact_healthy')
      : (streamingActive ? t('dialogue.usage') : (hasCompletedAssistantTurn ? t('dialogue.engine_usage') : t('dialogue.none_dialogue_usage'))));
  const tokenTone = watermarkLevel === 'high_watermark' ? 'rose' : (watermarkLevel === 'caution' ? 'amber' : 'zinc');
  const tokenTooltip = totalTokens > 0
    ? (ctxWin > 0 && ratioPct
      ? t('dialogue.topbar_context_tooltip_with_baseline', { tokens: totalTokens.toLocaleString(), window: ctxWin.toLocaleString(), ratio: ratioPct })
      : t('dialogue.topbar_context_tooltip_raw', { tokens: totalTokens.toLocaleString() }))
    : '';
  return {
    tokenText,
    tokenTone,
    tokenTooltip,
    watermarkLevel,
    withDot: watermarkLevel === 'caution' || watermarkLevel === 'high_watermark',
  };
}

export function startNewBlankDialogue({
  dlg,
  curRepoId,
  curRepoName,
  writable = true,
  rerenderDialogue,
} = {}) {
  if (!dlg || !curRepoId || writable === false) return false;
  const prevSid = dlg.activeSessionId || dlg.activeSessionByRepo?.[curRepoId] || '';
  if (prevSid && dlg.streamingActive) {
    dlg.streamingBySessionId = dlg.streamingBySessionId || {};
    dlg.streamingBySessionId[prevSid] = true;
  }
  dlg.streamSeq = (Number(dlg.streamSeq) || 0) + 1;
  dlg.hydrateReqSeq = (Number(dlg.hydrateReqSeq) || 0) + 1;
  bumpDialogueEpoch(dlg, 'new_blank');
  clearPendingCleanRemount();
  clearSendingPendingWindow(dlg);
  clearPendingStreamOverwriteAuthorizations(dlg);
  try { dlg.stopStreamTicker?.(); } catch {}
  dlg.userClearedDraftByRepo = dlg.userClearedDraftByRepo || {};
  dlg.userClearedDraftByRepo[curRepoId] = true;
  if (dlg.historyBannerDismissedByRepo) delete dlg.historyBannerDismissedByRepo[curRepoId];
  try { dlg._hydrateAbortByRepo?.[curRepoId]?.abort?.(); } catch {}
  if (dlg._hydrateAbortByRepo) delete dlg._hydrateAbortByRepo[curRepoId];
  const draftBucket = ensureSessionBucket(dlg, curRepoId, null);
  try { draftBucket.streamMonitor?.dispose?.(); } catch {}
  if (draftBucket.eventSource) { try { draftBucket.eventSource.close(); } catch {} draftBucket.eventSource = null; }
  draftBucket.streamMonitor = null;
  draftBucket.streamingActive = false;
  draftBucket.activeRunId = null;
  draftBucket.turns = [];
  draftBucket.streamSeq = (Number(draftBucket.streamSeq) || 0) + 1;
  if (dlg.eventSource) {
    try { dlg.eventSource.close(); } catch {}
    dlg.eventSource = null;
  }
  dlg.streamingActive = false;
  dlg.activeRunId = null;
  dlg.turnsByRepo = dlg.turnsByRepo || {};
  dlg.turnsByRepo[curRepoId] = draftBucket.turns;
  dlg.activeSessionId = null;
  dlg.activeSessionByRepo = dlg.activeSessionByRepo || {};
  dlg.activeSessionByRepo[curRepoId] = null;
  dlg.activeSessionMetaByRepo = dlg.activeSessionMetaByRepo || {};
  dlg.activeSessionMetaByRepo[curRepoId] = { sessionId: null, title: curRepoName, role: 'clarify' };
  const prevClarifyState = dlg.clarifyStateByRepo?.[curRepoId] || null;
  const prevClarifyDraft = dlg.clarifyDraftByRepo?.[curRepoId] || null;
  const preservedLockedEdits = {
    ...(dlg.persistedLockedUserEditsByRepo?.[curRepoId] || {}),
    ...(prevClarifyDraft?.lockedUserEdits || {}),
    ...(prevClarifyState?.state?.lockedUserEdits || {}),
    ...(prevClarifyState?.clarify?.lockedUserEdits || {}),
  };
  if (Object.keys(preservedLockedEdits).length > 0) {
    dlg.persistedLockedUserEditsByRepo = dlg.persistedLockedUserEditsByRepo || {};
    dlg.persistedLockedUserEditsByRepo[curRepoId] = preservedLockedEdits;
  }
  if (dlg.clarifyStateByRepo) {
    if (prevClarifyState && typeof prevClarifyState === 'object') {
      const clearTransient = slot => {
        const next = slot && typeof slot === 'object' ? { ...slot } : {};
        next.nextQuestion = '';
        next.quickOptions = [];
        next.questions = [];
        return next;
      };
      dlg.clarifyStateByRepo[curRepoId] = {
        ...prevClarifyState,
        state: clearTransient(prevClarifyState.state),
        clarify: clearTransient(prevClarifyState.clarify),
      };
    } else {
      delete dlg.clarifyStateByRepo[curRepoId];
    }
  }
  if (dlg.clarifyDraftByRepo) delete dlg.clarifyDraftByRepo[curRepoId];
  dlg.clarifyTreeDraft = null;
  if (dlg.clarifyAssumptionsByRepo) delete dlg.clarifyAssumptionsByRepo[curRepoId];
  if (dlg.clarifyResolvedDecisionsByRepo) delete dlg.clarifyResolvedDecisionsByRepo[curRepoId];
  dlg.blankDialogueIsolatedByRepo = dlg.blankDialogueIsolatedByRepo || {};
  dlg.blankDialogueIsolatedByRepo[curRepoId] = true;
  dlg.execProfileByRepo = dlg.execProfileByRepo || {};
  dlg.execProfileByRepo[curRepoId] = 'doc_edit';
  dlg.pendingExecPrefill = null;
  dlg.pendingBackfillDispatch = null;
  dlg.pendingAnchorDispatch = null;
  dlg.historyPopoverOpen = false;
  rerenderDialogue?.();
  return true;
}

export function createPlusLineIcon(doc) {
  const wrap = doc.createElement('span');
  wrap.className = 'st-btn-plus-icon';
  wrap.setAttribute('data-icon', 'plus');
  wrap.setAttribute('aria-hidden', 'true');
  if (typeof doc.createElementNS === 'function') {
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.6');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M8 3v10M3 8h10');
    svg.append(path);
    wrap.append(svg);
  } else {
    wrap.textContent = '+';
  }
  return wrap;
}

export function settleTxnCacheForTxn(dlg, { curRepoId, txnId, txnRec = null, outcome = 'confirmed', opts = {} } = {}) {
  dlg.txnActionMsgById = dlg.txnActionMsgById || {};
  dlg.txnActionMsgById[txnId] = {
    message: outcome === 'confirmed'
      ? t('dialogue.confirmed_accept_revision_pending_confirm')
      : t('dialogue.discard_revision_restore_original_file'),
    isError: false,
    outcome,
  };
  dlg.txnsByRepo = dlg.txnsByRepo || {};
  const curBucket = dlg.txnsByRepo[curRepoId];
  const settledRec = Array.isArray(curBucket?.pendingConfirmItems)
    ? curBucket.pendingConfirmItems.find(p => p && p.txnId === txnId)
    : null;
  if (curBucket && Array.isArray(curBucket.pendingConfirmItems)) {
    curBucket.pendingConfirmItems = curBucket.pendingConfirmItems.filter(p => p && p.txnId !== txnId);
    curBucket.pendingConfirmCount = curBucket.pendingConfirmItems.length;
  }
  const targetSid = String(txnRec?.sessionId || settledRec?.sessionId || dlg.activeSessionByRepo?.[curRepoId] || dlg.activeSessionId || '').trim();
  const remainForSid = Boolean(targetSid && Array.isArray(curBucket?.pendingConfirmItems) && curBucket.pendingConfirmItems.some(p => p && String(p.sessionId || '').trim() === targetSid));
  const activeMetaRec = dlg.activeSessionMetaByRepo?.[curRepoId];
  if (activeMetaRec && !remainForSid && (!targetSid || !activeMetaRec.sessionId || activeMetaRec.sessionId === targetSid)) {
    activeMetaRec.pendingConfirmCount = 0;
    activeMetaRec.pendingTxnCount = 0;
    activeMetaRec.hasPendingConfirm = false;
    if (['pending_confirm', 'waiting_confirm'].includes(String(activeMetaRec.status || '').toLowerCase())) activeMetaRec.status = 'completed';
    if (['pending_confirm', 'waiting_confirm'].includes(String(activeMetaRec.runStatus || '').toLowerCase())) activeMetaRec.runStatus = 'completed';
  }
  const settledDetail = { repoId: curRepoId, txnId, sessionId: targetSid, outcome, pendingConfirmItems: curBucket?.pendingConfirmItems || [] };
  opts.onTxnSettled?.(settledDetail);
  return settledDetail;
}

export function renderTxnVersionLockWarningBanner(doc, {
  warning = '',
  validationErrors = [],
  errorCount = 0,
} = {}) {
  const { mk } = createDom(doc);
  const errors = Array.isArray(validationErrors) ? validationErrors.filter(Boolean) : [];
  const effectiveCount = Number(errorCount) > 0 ? Number(errorCount) : errors.length;
  const banner = mk('div', null, 'st-notice-banner is-warn');
  banner.setAttribute('data-testid', 'txn-version-lock-warning-banner');
  banner.append(mk(
    'strong',
    effectiveCount > 0
      ? t('dialogue.txn_lock_warn_banner_count', { count: effectiveCount })
      : t('dialogue.txn_lock_warn_banner_plain'),
  ));
  const details = mk('details', null, 'st-txn-lock-warn-details');
  details.setAttribute('data-testid', 'txn-version-lock-warning-details');
  details.append(mk('summary', t('dialogue.txn_lock_warn_details_summary')));
  if (errors.length > 0) {
    for (const item of errors) {
      const code = String(item?.code || '').trim();
      const itemPath = String(item?.path || '').trim();
      const line = item?.line === null || item?.line === undefined || item?.line === '' ? '' : `:${item.line}`;
      const message = String(item?.message || '').trim();
      const text = [itemPath ? `${itemPath}${line}` : '', code ? `[${code}]` : '', message].filter(Boolean).join(' ');
      details.append(mk('div', text || t('dialogue.txn_lock_warn_details_empty'), 'st-muted-xs'));
    }
  } else if (String(warning || '').trim()) {
    details.append(mk('div', String(warning), 'st-muted-xs'));
  }
  banner.append(details);
  return banner;
}

export function renderConfirmedTxnRollbackSection(doc, {
  dlg,
  opts = {},
  curRepoId,
  txnId,
  txnRec = null,
  safeChanges = [],
  hasActiveLockWarning = false,
  writable = true,
  isBusy = false,
  apiJson = null,
  apiPost = null,
  onToast = null,
  rerenderDialogue = () => {},
  settleTxnCache = null,
} = {}) {
  if (!txnId || opts?.isReadOnlyConsumer) return null;
  const { mk, testBtn } = createDom(doc);
  const storedOpen = dlg?.txnRollbackOpenById?.[txnId];
  const isOpen = storedOpen === false ? false : (storedOpen === true ? true : hasActiveLockWarning === true);
  const section = mk('div', null, 'st-txn-rollback-section');
  const toggleBtn = testBtn(
    isOpen ? t('dialogue.txn_rollback_collapse_btn') : t('dialogue.txn_rollback_open_btn'),
    `txn-rollback-open-btn-${txnId}`,
    'st-btn st-btn-xs',
    () => {
      if (!writable) return;
      dlg.txnRollbackOpenById = dlg.txnRollbackOpenById || {};
      dlg.txnRollbackOpenById[txnId] = !isOpen;
      rerenderDialogue?.();
    },
  );
  if (!writable) applyReadOnlyLockToButton(toggleBtn, t('dialogue.txn_rollback_readonly_tip'));
  section.append(toggleBtn);
  if (!isOpen) return section;

  const panel = mk('div', null, 'st-txn-rollback-panel');
  panel.setAttribute('data-testid', `txn-rollback-confirm-panel-${txnId}`);
  const changes = Array.isArray(safeChanges) ? safeChanges : [];
  const discardedSet = new Set(Array.isArray(txnRec?.discardedPaths) ? txnRec.discardedPaths : []);
  const hasPendingUnattributed = changes.some(ch => {
    if (!ch || ch.attribution !== 'unattributed') return false;
    const rel = String(ch.relPath || ch.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    return !discardedSet.has(rel);
  });
  let includeUnattributedCheckbox = null;
  if (hasPendingUnattributed) {
    const unattrLabel = mk('label', null, 'st-graph-controls');
    includeUnattributedCheckbox = mk('input');
    includeUnattributedCheckbox.type = 'checkbox';
    includeUnattributedCheckbox.setAttribute('data-testid', `txn-rollback-include-unattributed-checkbox-${txnId}`);
    unattrLabel.append(includeUnattributedCheckbox, mk('span', t('dialogue.txn_rollback_include_unattributed_label')));
    panel.append(unattrLabel);
  }
  const hitlLabel = mk('label', null, 'st-graph-controls');
  const hitlCheckbox = mk('input');
  hitlCheckbox.type = 'checkbox';
  hitlCheckbox.checked = false;
  hitlCheckbox.setAttribute('data-testid', `txn-rollback-hitl-checkbox-${txnId}`);
  hitlLabel.append(hitlCheckbox, mk('span', t('dialogue.txn_rollback_hitl_label')));

  const submitBtn = testBtn(
    t('dialogue.txn_rollback_submit_btn'),
    `txn-rollback-submit-btn-${txnId}`,
    'st-btn st-btn-xs',
    async () => {
      if (!writable || isBusy || !hitlCheckbox.checked || typeof apiPost !== 'function') return;
      dlg.txnInFlightById = dlg.txnInFlightById || {};
      dlg.txnInFlightById[txnId] = true;
      rerenderDialogue?.();
      try {
        const includeUnattributed = Boolean(includeUnattributedCheckbox?.checked);
        const res = await apiPost('/api/studio/txn/rollback', {
          repo: curRepoId,
          txnId,
          hitlConfirmed: true,
          includeUnattributed,
        });
        const outcome = res?.txn?.status === 'partially_discarded' ? 'partially_discarded' : 'discarded';
        const settledDetail = typeof settleTxnCache === 'function'
          ? settleTxnCache(outcome)
          : { repoId: curRepoId, txnId, outcome };
        if (typeof apiJson === 'function') {
          dlg.txnsByRepo = dlg.txnsByRepo || {};
          const refreshed = await apiJson(`/api/studio/txns?repo=${encodeURIComponent(curRepoId)}&limit=10`)
            .catch(() => dlg.txnsByRepo[curRepoId]);
          if (refreshed !== undefined) dlg.txnsByRepo[curRepoId] = refreshed;
        }
        await Promise.all([
          Promise.resolve(opts?.onRefreshEnvAndRail?.()),
          Promise.resolve(opts?.onSessionsChanged?.(settledDetail)),
        ]);
        onToast?.(t('dialogue.txn_rollback_success_toast'), { tone: 'emerald' });
      } catch (err) {
        const { status, code } = extractErrorCodeAndStatus(err);
        const message = (status === 409 && code === 'ROLLBACK_SUPERSEDED')
          ? t('dialogue.txn_rollback_superseded_msg')
          : resolveServerMessage(err, 'dialogue.txn_rollback_failed');
        dlg.txnActionMsgById = dlg.txnActionMsgById || {};
        dlg.txnActionMsgById[txnId] = { message, isError: true };
        onToast?.(message, { tone: 'warn' });
      } finally {
        if (dlg.txnInFlightById) delete dlg.txnInFlightById[txnId];
        rerenderDialogue?.();
      }
    },
    true,
  );
  const syncRollbackDisabled = () => {
    submitBtn.disabled = !writable || isBusy || !hitlCheckbox.checked;
  };
  hitlCheckbox.addEventListener('change', syncRollbackDisabled);
  syncRollbackDisabled();
  if (!writable) applyReadOnlyLockToButton(submitBtn, t('dialogue.txn_rollback_readonly_tip'));
  panel.append(hitlLabel, submitBtn);
  section.append(panel);
  return section;
}

export function resolveAndMountTxnLockBanner(doc, diffCard, {
  actionFeedback = null,
  extraMeta = {},
  txnRec = null,
  opts = {},
} = {}) {
  const lockKnownClean = Boolean(
    opts?.snap?.versionLock?.present
    && opts?.snap?.versionLock?.status === 'fresh'
    && Number(opts?.snap?.versionLock?.issueCount || 0) === 0
    && Number(opts?.snap?.graphValidation?.errorCount || 0) === 0,
  );
  const warning = String(
    actionFeedback?.versionLockRefreshWarning
    || extraMeta.versionLockRefreshWarning
    || txnRec?.versionLockRefreshWarning
    || '',
  ).trim();
  const hasActiveLockWarning = Boolean(warning)
    && (!lockKnownClean || Boolean(actionFeedback?.versionLockRefreshWarning));
  const validationErrors = Array.isArray(actionFeedback?.versionLockValidationErrors)
    ? actionFeedback.versionLockValidationErrors
    : (Array.isArray(extraMeta.versionLockValidationErrors)
        ? extraMeta.versionLockValidationErrors
        : (Array.isArray(txnRec?.versionLockValidationErrors) ? txnRec.versionLockValidationErrors : []));
  const errorCount = Number(
    actionFeedback?.versionLockErrorCount
    || extraMeta.versionLockErrorCount
    || txnRec?.versionLockErrorCount
    || 0,
  ) || validationErrors.length;
  if (hasActiveLockWarning) {
    diffCard.append(renderTxnVersionLockWarningBanner(doc, { warning, validationErrors, errorCount }));
  }
  return { hasActiveLockWarning, warning, validationErrors, errorCount };
}

export function recordConfirmLockWarning(dlg, txnId, confirmRes) {
  const warning = String(confirmRes?.versionLockRefreshWarning || '').trim();
  if (!warning) return '';
  dlg.txnActionMsgById = dlg.txnActionMsgById || {};
  dlg.txnActionMsgById[txnId] = {
    message: warning,
    isError: false,
    outcome: 'confirmed',
    versionLockRefreshWarning: warning,
    versionLockValidationErrors: Array.isArray(confirmRes?.versionLockValidationErrors)
      ? confirmRes.versionLockValidationErrors
      : [],
    versionLockErrorCount: Number(confirmRes?.versionLockErrorCount) || 0,
  };
  return warning;
}

export function appendConfirmedTxnRollbackSection(doc, diffCard, params = {}) {
  const section = renderConfirmedTxnRollbackSection(doc, params);
  if (section) diffCard.append(section);
  return section;
}
