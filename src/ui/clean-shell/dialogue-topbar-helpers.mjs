// @requirement REQ-STUDIO-044
// @spec SPEC-STUDIO-20261227
// 对话顶栏紧凑基线徽标计算（D2）与新建空白对话隔离辅助（W3.3，保护 lockedUserEdits）

import { t } from '../../i18n.mjs';
import { computeTrueWindowStats } from '../tri-shell-state.mjs';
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
