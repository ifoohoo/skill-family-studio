// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-027
// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// @design design-studio-ui-architecture
// 对话会话顶栏、历史会话抽屉与事务修订 Diff 卡片组件

import { t, resolveServerMessage } from '../../i18n.mjs';
import { classifyWorkspaceFileGroup, humanizeDocumentBaseTitle } from '../../human-semantic-summary.mjs';
import { renderTxnFileDiffDetails } from './dialogue-txn-diff-preview.mjs';
import { renderCompactAndCarryBackButtons, resolveBoundModelForTier } from './dialogue-review-and-compact.mjs';
import { normalizeReviewHostId } from './dialogue-review-host-models.mjs';
import { createDom } from './shared-dom.mjs';
import {
  extractErrorCodeAndStatus,
  formatStudioHostLabel,
  hydrateSessionTurnsFromPayload,
  resolveEnvData,
  writeDialogueTreePref,
} from './state-and-tree.mjs';

function createPlusLineIcon(doc) {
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
  dlg.userClearedDraftByRepo = dlg.userClearedDraftByRepo || {};
  dlg.userClearedDraftByRepo[curRepoId] = true;
  if (dlg.historyBannerDismissedByRepo) delete dlg.historyBannerDismissedByRepo[curRepoId];
  try { dlg._hydrateAbortByRepo?.[curRepoId]?.abort?.(); } catch {}
  if (dlg._hydrateAbortByRepo) delete dlg._hydrateAbortByRepo[curRepoId];
  if (dlg.eventSource) {
    try { dlg.eventSource.close(); } catch {}
    dlg.eventSource = null;
  }
  dlg.streamingActive = false;
  dlg.activeRunId = null;
  dlg.turnsByRepo = dlg.turnsByRepo || {};
  dlg.turnsByRepo[curRepoId] = [];
  dlg.activeSessionId = null;
  dlg.activeSessionByRepo = dlg.activeSessionByRepo || {};
  dlg.activeSessionByRepo[curRepoId] = null;
  dlg.activeSessionMetaByRepo = dlg.activeSessionMetaByRepo || {};
  dlg.activeSessionMetaByRepo[curRepoId] = { sessionId: null, title: curRepoName, role: 'clarify' };
  dlg.execProfileByRepo = dlg.execProfileByRepo || {};
  dlg.execProfileByRepo[curRepoId] = 'doc_edit';
  dlg.pendingExecPrefill = null;
  dlg.historyPopoverOpen = false;
  rerenderDialogue?.();
  return true;
}

export function renderDialogueSessionTopbar(doc, {
  state,
  dlg,
  opts,
  curRepoId,
  curRepoName,
  writable,
  activeMeta,
  activeHostId,
  activeHostLabel,
  anchorTitleLabel,
  turns,
  isUnconfigured,
  autoCollapseUnconfOnChat,
  activePreviewPath,
  getTreeEntries,
  getTreeCollapsedNow,
  applyTreeCollapsedState,
  refs,
  apiJson,
  apiPost,
  onToast,
  rerenderDialogue,
}) {
  const { mk, badge, testBtn } = createDom(doc);
  const envDataNow = resolveEnvData(opts, state, dlg);
  const txnStat = dlg.txnStatusByRepo?.[curRepoId] || null;
  const queuedAhead = Number(txnStat?.queuedCount ?? txnStat?.waitingCount ?? 0) || 0;
  const isLeaseBusy = Boolean(txnStat?.locked || txnStat?.activeWriter);
  const lastUsageTurn = [...turns].reverse().find(t => t?.usage);
  const usageObj = lastUsageTurn?.usage || activeMeta.usage || null;
  const totalTokens = usageObj
    ? Number(usageObj.occupancyTokens ?? ((Number(usageObj.inputTokens || 0) + Number(usageObj.outputTokens || 0)) || 0))
    : 0;
  const ratioPct = usageObj?.windowRatioBp ? (Number(usageObj.windowRatioBp) / 100).toFixed(1) : null;
  const hasCompletedAssistantTurn = turns.some(t => t && t.role === 'assistant' && !t.isStreaming);
  const tokenText = totalTokens > 0
    ? ratioPct ? t('dialogue.topbar_token_context_with_ratio', { tokens: totalTokens.toLocaleString(), ratio: ratioPct }) : t('dialogue.topbar_token_context', { tokens: totalTokens.toLocaleString() })
    : (dlg.streamingActive ? t('dialogue.usage') : (hasCompletedAssistantTurn ? t('dialogue.engine_usage') : t('dialogue.none_dialogue_usage')));

  const stageLabel = dlg.streamingActive
    ? (queuedAhead > 0 ? t('dialogue.queuedahead_item_txn', { queued_ahead: queuedAhead }) : t('dialogue.running'))
    : (isLeaseBusy ? t('dialogue.lock_queuedahead', { queued_ahead: queuedAhead }) : t('dialogue.ready'));
  const stageTone = dlg.streamingActive ? 'indigo' : (isLeaseBusy ? 'amber' : 'emerald');

  const chatHead = mk('div', null, 'st-focus-card-head st-session-topbar');
  chatHead.setAttribute('data-testid', 'studio-session-topbar');
  const chatHeadLeft = mk('div', null, 'st-graph-controls');
  const hostRoleBadge = badge(activeMeta?.role === 'review' ? t('dialogue.cold_read_review') : t('dialogue.session'), activeMeta?.role === 'review' ? 'amber' : 'indigo');
  hostRoleBadge.title = activeMeta?.modelId ? t('dialogue.topbar_engine_title_with_model', { host: activeHostLabel, model: activeMeta.modelId }) : t('dialogue.topbar_engine_title', { host: activeHostLabel });
  chatHeadLeft.append(
    mk('strong', isUnconfigured ? t('dialogue.requirement_dialogue') : t('dialogue.collab_session_anchortitlelabel', { anchor_title_label: anchorTitleLabel }), 'st-primary-title'),
    hostRoleBadge,
    ...(activeMeta?.modelId ? [badge(String(activeMeta.modelId).slice(0, 28), 'zinc')] : []),
    badge(stageLabel, stageTone, { withDot: true }),
    (() => {
      const tokEl = badge(tokenText, 'zinc');
      tokEl.setAttribute('data-testid', 'session-topbar-token-count');
      tokEl.className = `${tokEl.className} st-tabular`;
      return tokEl;
    })(),
  );

  const treeCollapsedInitial = getTreeCollapsedNow();
  const toggleTreeBtnRef = testBtn(
    t('dialogue.project_file_gettreeentries_length', { get_tree_entries: getTreeEntries().length }),
    'dialogue-toggle-file-tree-btn',
    `st-btn st-btn-xs${!treeCollapsedInitial ? ' is-active' : ''}`,
    () => {
      const nextCollapsed = !getTreeCollapsedNow();
      writeDialogueTreePref(dlg, nextCollapsed ? 'collapsed' : 'open');
      applyTreeCollapsedState(nextCollapsed);
    },
  );
  toggleTreeBtnRef.setAttribute('aria-expanded', treeCollapsedInitial ? 'false' : 'true');
  toggleTreeBtnRef.setAttribute('aria-controls', 'dialogue-file-tree');
  refs.toggleTreeBtn = toggleTreeBtnRef;

  const readyCliList = (Array.isArray(envDataNow?.availableHosts) ? envDataNow.availableHosts : [])
    .filter(h => h && (h.available || h.ready));
  const altCliHost = readyCliList.find(h => {
    const hid = h.hostId || h.id;
    return hid && hid !== activeHostId;
  }) || null;

  const reviewSlot = resolveBoundModelForTier(state, 'review', altCliHost?.hostId || altCliHost?.id || activeHostId || 'auto');
  const defaultReviewHost = normalizeReviewHostId(reviewSlot.hostId)
    || normalizeReviewHostId(altCliHost?.hostId || altCliHost?.id)
    || normalizeReviewHostId(activeHostId)
    || 'antigravity';

  const focusAfterForkSwitch = () => {
    if (typeof requestAnimationFrame !== 'function') return;
    requestAnimationFrame(() => {
      const target = document.querySelector?.('[data-testid="clean-acp-composer-input"], [data-testid="clean-dialogue-composer-input"]');
      target?.focus?.({ preventScroll: true });
    });
  };

  const executeForkHostSwitch = async (targetHost) => {
    if (typeof apiPost !== 'function' || !writable) return;
    const existingSessionId = dlg.activeSessionId || dlg.activeSessionByRepo[curRepoId] || '';
    const hasPersistedTurns = Boolean(existingSessionId && turns.length > 0);
    if (!hasPersistedTurns) {
      dlg.activeSessionMetaByRepo[curRepoId] = {
        ...activeMeta,
        hostId: targetHost,
        role: 'review',
        title: t('dialogue.independent_review_anchortitlelabel', { anchor_title_label: anchorTitleLabel }),
      };
      dlg.forkReviewConfirmOpen = false;
      onToast?.(
        altCliHost
          ? t('dialogue.switched_round_session_engine_formatstudiohostlabel_targethost_independent_review', { format_studio_host_label: formatStudioHostLabel(targetHost) })
          : t('dialogue.switched_independent_review_current_1_count_engine_model_independent_review'),
        { tone: altCliHost ? 'emerald' : 'amber' },
      );
      rerenderDialogue();
      focusAfterForkSwitch();
      return;
    }
    try {
      const forked = await apiPost('/api/studio/sessions/fork', {
        repo: curRepoId,
        sessionId: existingSessionId,
        hostId: targetHost,
        role: 'review',
        newTitle: t('dialogue.independent_review_anchortitlelabel', { anchor_title_label: anchorTitleLabel }),
        anchor: activeMeta.anchor || undefined,
      });
      if (forked?.sessionId) {
        dlg.activeSessionId = forked.sessionId;
        dlg.activeSessionByRepo[curRepoId] = forked.sessionId;
        dlg.activeSessionMetaByRepo[curRepoId] = forked.session || {
          ...activeMeta,
          sessionId: forked.sessionId,
          hostId: targetHost,
          role: 'review',
          title: t('dialogue.independent_review_anchortitlelabel', { anchor_title_label: anchorTitleLabel }),
        };
        if (forked.session) {
          dlg.turnsByRepo[curRepoId] = hydrateSessionTurnsFromPayload(forked.session);
        }
      }
      dlg.forkReviewConfirmOpen = false;
      opts.onSessionsChanged?.();
      onToast?.(
        altCliHost
          ? t('dialogue.heterogeneous_independent_review_session_host_formatstudiohostlabel_targethost', { format_studio_host_label: formatStudioHostLabel(targetHost) })
          : t('dialogue.review_session_current_1_count_engine_model_independent_review'),
        { tone: altCliHost ? 'emerald' : 'amber' },
      );
      rerenderDialogue();
      focusAfterForkSwitch();
    } catch (err) {
      onToast?.(resolveServerMessage(err, 'dialogue.host_failed'), { tone: 'warn' });
    }
  };

  const forkHostBtn = testBtn(
    altCliHost ? t('dialogue.switch_assistant_independent_review') : t('dialogue.independent_review'),
    'session-topbar-fork-host-btn',
    'st-btn st-btn-xs',
    () => {
      if (!writable || dlg.streamingActive) return;
      dlg.forkReviewConfirmOpen = true;
      rerenderDialogue();
    },
    !writable || Boolean(dlg.streamingActive),
  );
  forkHostBtn.title = altCliHost
    ? t('dialogue.switch_formatstudiohostlabel_altclihost_hostid_altclihost_id_in_progress_independent_review', { format_studio_host_label: formatStudioHostLabel(altCliHost.hostId || altCliHost.id) })
    : t('dialogue.independent_review_session');
  forkHostBtn.setAttribute('data-dispatch', 'think');

  const repoHistorySessions = Array.isArray(state?.studioSessionsByRepo?.[curRepoId])
    ? state.studioSessionsByRepo[curRepoId]
    : (Array.isArray(state?.studioSessions) ? state.studioSessions.filter(s => !s.repoId || s.repoId === curRepoId) : []);
  const historyBtn = testBtn(
    t('dialogue.history_session_repohistorysessions_length', { length: repoHistorySessions.length }),
    'dialogue-history-sessions-btn',
    `st-btn st-btn-xs${dlg.historyPopoverOpen ? ' is-active' : ''}`,
    async () => {
      dlg.historyPopoverOpen = !dlg.historyPopoverOpen;
      if (dlg.historyPopoverOpen && typeof apiJson === 'function') {
        try {
          const res = await apiJson(`/api/studio/sessions?repo=${encodeURIComponent(curRepoId)}&limit=20&summary=1`);
          const items = Array.isArray(res?.sessions) ? res.sessions : (Array.isArray(res?.items) ? res.items : []);
          state.studioSessionsByRepo = state.studioSessionsByRepo || {};
          state.studioSessionsByRepo[curRepoId] = items;
        } catch {}
      }
      rerenderDialogue();
    },
  );

  const chatHeadRight = mk('div', null, 'st-graph-controls');
  const activeAnchorKind = activeMeta?.anchor?.kind || '';
  const activeRetCode = activeAnchorKind === 'return_sample'
    ? String(activeMeta?.anchor?.code || String(activeMeta?.anchor?.uid || '').replace(/^return_sample:/, '')).replace(/^#+/, '').trim()
    : '';
  const openReturnsForRepo = activeRetCode
    ? (Array.isArray(state?._cleanShell?.release?.returnSamplesByRepo?.[curRepoId])
      ? state._cleanShell.release.returnSamplesByRepo[curRepoId]
      : []).filter(it => it && !it.resolved)
    : [];
  const matchingOpenRet = activeRetCode
    ? openReturnsForRepo.find(it => {
      const rawId = String(it.returnId || it.id || '').replace(/^#+/, '').trim();
      return rawId === activeRetCode;
    }) || null
    : null;
  let resolveRetBtn = null;
  if (matchingOpenRet && writable && typeof apiPost === 'function') {
    resolveRetBtn = testBtn(t('dialogue.sync_change_count'), 'session-resolve-return-sample-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
      try {
        const res = await apiPost('/api/studio/return-samples', {
          action: 'resolve',
          repo: curRepoId,
          returnId: matchingOpenRet.returnId || matchingOpenRet.id,
        });
        const queue = Array.isArray(res?.returnSamples) ? res.returnSamples : [];
        if (state?._cleanShell?.release?.returnSamplesByRepo) {
          state._cleanShell.release.returnSamplesByRepo[curRepoId] = queue;
        }
        await opts.onRefreshEnvAndRail?.();
        onToast?.(t('dialogue.rework_item_sync_change_count'), { tone: 'emerald' });
        rerenderDialogue();
      } catch (err) {
        onToast?.(resolveServerMessage(err, 'dialogue.update_rework_item_status_failed'), { tone: 'warn' });
      }
    }, Boolean(dlg.streamingActive));
  }
  const newDialogueBtn = testBtn('', 'dialogue-clear-turns-btn', 'st-btn st-btn-xs st-new-dialogue-btn', () => {
    startNewBlankDialogue({ dlg, curRepoId, curRepoName, writable, rerenderDialogue });
  }, !writable);
  newDialogueBtn.setAttribute('data-dialogue-action', 'new-blank');
  newDialogueBtn.append(
    createPlusLineIcon(doc),
    mk('span', t('dialogue.create_dialogue'), 'st-new-dialogue-btn-label'),
  );
  if (!writable) {
    newDialogueBtn.title = t('dialogue.current_readonly_create_dialogue');
  }
  const extraSessionBtns = renderCompactAndCarryBackButtons(doc, {
    state,
    dlg,
    opts,
    curRepoId,
    writable,
    activeMeta,
    activeHostId,
    anchorTitleLabel,
    turns,
    isCurrentStreaming: Boolean(dlg.streamingActive),
    apiPost,
    onToast,
    rerenderDialogue,
  });
  const secondaryToolbar = mk('div', null, 'st-graph-controls st-session-toolbar-secondary');
  secondaryToolbar.append(
    toggleTreeBtnRef,
    historyBtn,
    ...extraSessionBtns,
    ...(resolveRetBtn ? [resolveRetBtn] : []),
    forkHostBtn,
  );
  if (isUnconfigured && autoCollapseUnconfOnChat) {
    secondaryToolbar.append(
      testBtn(t('dialogue.tool'), 'dialogue-expand-unconf-tools-btn', 'st-btn st-btn-xs', () => {
        dlg.unconfGuideUserExpanded = true;
        rerenderDialogue();
      }),
    );
  }
  if (!activePreviewPath) {
    secondaryToolbar.append(
      testBtn(
        Boolean(dlg.previewManualOpen) ? t('dialogue.collapse_ui_1831') : t('dialogue.expand'),
        'dialogue-toggle-preview-btn',
        'st-btn st-btn-xs',
        () => {
          dlg.previewManualOpen = !dlg.previewManualOpen;
          rerenderDialogue();
        },
      ),
    );
  }
  chatHeadRight.className = 'st-graph-controls st-session-toolbar';
  chatHeadRight.append(newDialogueBtn, secondaryToolbar);
  chatHead.append(chatHeadLeft, chatHeadRight);

  let historyPanel = null;
  if (dlg.historyPopoverOpen) {
    historyPanel = mk('div', null, 'st-wb-subcard st-focus-stack');
    historyPanel.setAttribute('data-testid', 'dialogue-history-sessions-panel');
    const hHead = mk('div', null, 'st-focus-card-head');
    hHead.append(
      mk('strong', t('dialogue.this_repo_history_collab_session_repohistorysessions_length_item_count', { length: repoHistorySessions.length })),
      testBtn(t('dialogue.collapse_ui_0180'), 'dialogue-history-close-btn', 'st-btn st-btn-xs', () => {
        dlg.historyPopoverOpen = false;
        rerenderDialogue();
      }),
    );
    historyPanel.append(hHead);
    if (repoHistorySessions.length === 0) {
      historyPanel.append(mk('div', t('dialogue.current_none_saved_history_session_send_item_count_message_auto_record_switch'), 'st-muted-xs'));
    } else {
      const hList = mk('div', null, 'st-focus-stack');
      for (const hs of repoHistorySessions.slice(0, 8)) {
        const sid = hs.sessionId || hs.id;
        const row = mk('div', null, 'list-row');
        const sTitle = String(hs.title || hs.displayTitle || t('dialogue.collab_session')).slice(0, 40);
        row.append(
          mk('span', `${sTitle}（${formatStudioHostLabel(hs.hostId || 'auto')}）`, 'st-muted-xs'),
          testBtn(sid === dlg.activeSessionId ? t('dialogue.current_session') : (dlg.streamingBySessionId?.[sid] ? t('dialogue.running_switch') : t('dialogue.switch_open')), `dialogue-open-history-${sid}`, 'st-btn st-btn-xs', async () => {
            if (!sid || sid === dlg.activeSessionId || typeof apiJson !== 'function') return;
            try {
              const prevSid = dlg.activeSessionId || '';
              if (prevSid && dlg.streamingActive) {
                dlg.streamingBySessionId = dlg.streamingBySessionId || {};
                dlg.streamingBySessionId[prevSid] = true;
              }
              dlg.streamSeq = (dlg.streamSeq || 0) + 1;
              dlg.hydrateReqSeq = (Number(dlg.hydrateReqSeq) || 0) + 1;
              if (dlg.userClearedDraftByRepo) delete dlg.userClearedDraftByRepo[curRepoId];
              try { dlg._hydrateAbortByRepo?.[curRepoId]?.abort?.(); } catch {}
              if (dlg.eventSource && typeof dlg.eventSource.close === 'function') {
                dlg.eventSource.close();
                dlg.eventSource = null;
              }
              const detail = await apiJson(`/api/studio/sessions/${encodeURIComponent(sid)}?repo=${encodeURIComponent(curRepoId)}`);
              const sessObj = detail?.session || detail;
              if (sessObj) {
                dlg.activeSessionId = sid;
                dlg.activeSessionByRepo[curRepoId] = sid;
                dlg.activeSessionMetaByRepo[curRepoId] = sessObj;
                const hydrated = hydrateSessionTurnsFromPayload(sessObj);
                dlg.turnsByRepo[curRepoId] = hydrated;
                const stillRunning = Boolean(sessObj.turns?.some?.(t => t && t.stopReason === 'running'));
                dlg.streamingBySessionId = dlg.streamingBySessionId || {};
                dlg.streamingBySessionId[sid] = stillRunning;
                dlg.streamingActive = stillRunning;
                dlg.historyPopoverOpen = false;
                rerenderDialogue();
              }
            } catch {
              onToast?.(t('dialogue.load_history_session_failed'), { tone: 'warn' });
            }
          }, sid === dlg.activeSessionId),
        );
        hList.append(row);
      }
      historyPanel.append(hList);
    }
  }

  let forkConfirmPanel = null;
  if (dlg.forkReviewConfirmOpen) {
    forkConfirmPanel = mk('div', null, 'st-wb-subcard st-focus-stack');
    forkConfirmPanel.setAttribute('data-testid', 'session-fork-review-confirm-bar');
    forkConfirmPanel.append(
      mk('strong', t('dialogue.fork_review_confirm_title')),
      mk('div', t('dialogue.fork_review_confirm_host', { host_label: formatStudioHostLabel(defaultReviewHost) }), 'st-muted-xs'),
      mk('div', t('dialogue.fork_review_confirm_anchor', { anchor_title: anchorTitleLabel }), 'st-muted-xs'),
      mk('div', t('dialogue.fork_review_confirm_context_note'), 'st-muted-xs'),
    );
    const confirmRow = mk('div', null, 'st-graph-controls');
    const confirmBtn = testBtn(
      t('dialogue.confirm_switch_review_session'),
      'session-fork-confirm-submit-btn',
      'st-btn st-btn-xs st-btn-emerald',
      () => { void executeForkHostSwitch(defaultReviewHost); },
    );
    const coldBtn = testBtn(
      t('dialogue.fork_review_use_zero_history_cold_read'),
      'session-fork-goto-cold-review-btn',
      'st-btn st-btn-xs',
      () => {
        dlg.forkReviewConfirmOpen = false;
        dlg.coldReviewFoldOpen = true;
        rerenderDialogue();
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            const toolsFold = document.querySelector?.('[data-testid="dialogue-tools-fold"]');
            const coldFold = document.querySelector?.('[data-testid="dialogue-cold-review-fold"]');
            if (toolsFold) toolsFold.open = true;
            if (coldFold) coldFold.open = true;
            const target = coldFold || toolsFold;
            target?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
            target?.querySelector?.('summary')?.focus?.({ preventScroll: true });
          });
        }
      },
    );
    const cancelBtn = testBtn(
      t('dialogue.cancel'),
      'session-fork-confirm-cancel-btn',
      'st-btn st-btn-xs',
      () => {
        dlg.forkReviewConfirmOpen = false;
        rerenderDialogue();
      },
    );
    confirmRow.append(confirmBtn, coldBtn, cancelBtn);
    forkConfirmPanel.append(confirmRow);
  }

  return { chatHead, historyPanel, forkConfirmPanel };
}

export function renderTxnDiffCard(doc, {
  dlg,
  opts,
  curRepoId,
  writable,
  apiJson,
  apiPost,
  onToast,
  rerenderDialogue,
}, txnId, changesList, extraMeta = {}) {
  const { mk, badge, testBtn } = createDom(doc);
  const safeChanges = Array.isArray(changesList) ? changesList : [];
  if (safeChanges.length === 0 || String(extraMeta.txnStatus || '').toLowerCase() === 'no_changes') return null;
  const diffCard = mk('div', null, 'st-wb-subcard st-txn-diff-card');
  diffCard.setAttribute('data-testid', 'session-txn-diff-card');
  if (txnId) diffCard.setAttribute('data-txn-id', String(txnId));

  const actionFeedback = txnId ? dlg?.txnActionMsgById?.[txnId] : null;
  const txnsData = curRepoId ? dlg?.txnsByRepo?.[curRepoId] : null;
  const txnList = Array.isArray(txnsData?.transactions)
    ? txnsData.transactions
    : (Array.isArray(txnsData?.txns) ? txnsData.txns : []);
  const txnRec = txnId ? txnList.find(t => t && (t.txnId === txnId || t.id === txnId)) : null;
  const recStatus = String(txnRec?.status || '').toLowerCase();
  if (recStatus === 'no_changes') return null;
  const pendingConfirmListLoaded = Array.isArray(txnsData?.pendingConfirmItems);
  const pendingItems = pendingConfirmListLoaded ? txnsData.pendingConfirmItems : [];
  const isStillPendingConfirm = Boolean(txnId && pendingItems.some(p => p && p.txnId === txnId));
  const feedbackDiscarded = Boolean(
    actionFeedback && !actionFeedback.isError
    && (actionFeedback.outcome === 'discarded' || String(actionFeedback.message || '').includes(t('dialogue.discard_ui_1840'))),
  );
  const feedbackConfirmed = Boolean(
    actionFeedback && !actionFeedback.isError
    && (actionFeedback.outcome === 'confirmed' || String(actionFeedback.message || '').includes(t('dialogue.confirmed_accept'))),
  );
  const isDiscarded = Boolean(
    feedbackDiscarded
    || (!isStillPendingConfirm && (
      extraMeta.discarded
      || recStatus === 'discarded' || recStatus === 'rolled_back' || recStatus === 'aborted'
    )),
  );
  const isConfirmed = !isDiscarded && Boolean(
    feedbackConfirmed
    || (!isStillPendingConfirm && (
      extraMeta.confirmed
      || recStatus === 'confirmed'
      || (pendingConfirmListLoaded && recStatus === 'committed')
    )),
  );
  const isBusy = Boolean(txnId && dlg?.txnInFlightById?.[txnId]);
  const stopReasonRaw = String(extraMeta.stopReason || txnRec?.stopReason || '').toLowerCase();
  const isRiskStopped = Boolean(
    /(timeout|aborted|interrupted|error)/.test(stopReasonRaw)
    || extraMeta.aborted
    || txnRec?.aborted
    || txnRec?.timedOut
    || txnRec?.timeoutKind
    || ['timed_out', 'aborted', 'blocked'].includes(recStatus),
  );
  const isRiskError = Boolean(stopReasonRaw.includes('error') || recStatus === 'blocked');
  if (isRiskStopped) {
    const riskBanner = mk('div', null, `st-notice-banner ${isRiskError ? 'is-error' : 'is-warn'}`);
    riskBanner.setAttribute('data-testid', 'txn-risk-banner');
    riskBanner.append(mk('strong', t('dialogue.txn_risk_banner_timeout_or_abort')));
    diffCard.append(riskBanner);
  }
  const restoredDerivedList = [...new Set([
    ...(Array.isArray(extraMeta.restoredDerivedFiles) ? extraMeta.restoredDerivedFiles : []),
    ...(Array.isArray(txnRec?.restoredDerivedFiles) ? txnRec.restoredDerivedFiles : []),
  ].map(String).filter(Boolean))];
  const hasVersionLockRestored = restoredDerivedList.some(p => {
    const norm = String(p || '').replace(/\\/g, '/').replace(/^\.\//, '');
    return norm === 'artifacts/traceability-version-lock.json' || norm.endsWith('/artifacts/traceability-version-lock.json');
  });
  if (restoredDerivedList.length > 0) {
    const derivedNotice = mk('div', null, 'st-notice-banner is-info');
    derivedNotice.setAttribute('data-testid', 'txn-restored-derived-notice');
    derivedNotice.append(mk('span', t('dialogue.txn_restored_derived_notice')));
    diffCard.append(derivedNotice);
  }

  const dHead = mk('div', null, 'st-focus-card-head');
  dHead.append(
    mk('strong', t('dialogue.revision_change_diff_safechanges_length_change_count_file_suffix', { length: safeChanges.length })),
    badge(isConfirmed ? t('dialogue.confirmed_accept') : (isDiscarded ? t('dialogue.discard_ui_1843') : t('dialogue.pending_confirm')), isConfirmed ? 'emerald' : (isDiscarded ? 'zinc' : 'amber'), { withDot: true }),
  );
  diffCard.append(dHead);

  const attributed = safeChanges.filter(c => c && c.attribution !== 'unattributed');
  const unattributed = safeChanges.filter(c => c && c.attribution === 'unattributed');

  const resolveChangePath = ch => String(ch?.path || ch?.relPath || ch?.filePath || ch?.file || '').trim();

  const groupByArtifactNode = list => {
    const map = new Map();
    for (const ch of list) {
      const p = resolveChangePath(ch).replace(/\\/g, '/');
      const groupTitle = classifyWorkspaceFileGroup(p, { separateTestAndConfig: true });
      if (!map.has(groupTitle)) map.set(groupTitle, []);
      map.get(groupTitle).push(ch);
    }
    return [...map.entries()];
  };

  const isPendingConfirm = Boolean(txnId && !isConfirmed && !isDiscarded && !opts?.isReadOnlyConsumer);
  let autoOpenedDiffCount = 0;
  const MAX_DEFAULT_OPEN_DIFFS = 3;

  const renderDiffGroup = (heading, items, tone) => {
    if (items.length === 0) return;
    const gBox = mk('div', null, 'st-txn-diff-group');
    gBox.append(mk('div', `${heading} (${items.length})`, 'st-muted-xs'));
    for (const [nodeGroup, subItems] of groupByArtifactNode(items)) {
      const subLbl = mk('div', null, 'st-focus-title-row');
      subLbl.append(badge(nodeGroup, tone));
      gBox.append(subLbl);
      for (const ch of subItems) {
        const rawPath = resolveChangePath(ch);
        const displayPath = rawPath || t('dialogue.file');
        const op = ch.kind === 'created' || ch.op === 'add' || ch.op === 'added' ? t('dialogue.text_ui_1845') : (ch.kind === 'deleted' || ch.op === 'delete' || ch.op === 'deleted' ? t('dialogue.delete') : t('dialogue.change'));
        const row = mk('div', null, 'st-txn-diff-row');
        row.setAttribute('data-diff-path', displayPath);
        row.append(
          badge(op, op === t('dialogue.delete') ? 'rose' : (op === t('dialogue.text_ui_1845') ? 'emerald' : 'indigo')),
          mk('span', humanizeDocumentBaseTitle(displayPath, '') || displayPath, 'st-primary-title'),
        );
        const shouldDefaultOpen = Boolean(
          isPendingConfirm && rawPath && rawPath !== t('dialogue.file') && autoOpenedDiffCount < MAX_DEFAULT_OPEN_DIFFS,
        );
        if (shouldDefaultOpen) autoOpenedDiffCount += 1;
        const diffFold = txnId
          ? renderTxnFileDiffDetails(doc, { txnId, relPath: rawPath, curRepoId, apiJson, dlg, defaultOpen: shouldDefaultOpen })
          : null;
        gBox.append(row);
        if (diffFold) gBox.append(diffFold);
      }
    }
    diffCard.append(gBox);
  };

  renderDiffGroup(t('dialogue.agent_write'), attributed, 'indigo');
  renderDiffGroup(t('dialogue.text_ui_1848'), unattributed, 'amber');

  if (actionFeedback) {
    diffCard.append(mk('div', actionFeedback.message, actionFeedback.isError ? 'st-wb-inline-error' : 'st-muted-xs'));
  }

  const settleTxnCache = outcome => {
    dlg.txnActionMsgById = dlg.txnActionMsgById || {};
    dlg.txnActionMsgById[txnId] = {
      message: outcome === 'confirmed' ? t('dialogue.confirmed_accept_revision_pending_confirm') : t('dialogue.discard_revision_restore_original_file'),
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
  };

  if (txnId && !isConfirmed && !isDiscarded) {
    const dActs = mk('div', null, 'st-graph-controls');
    dActs.append(
      testBtn(isBusy ? t('dialogue.confirm') : t('dialogue.confirm_accept'), `txn-confirm-btn-${txnId}`, 'st-btn st-btn-emerald st-btn-xs', async () => {
        if (typeof apiPost !== 'function' || !writable || dlg.txnInFlightById?.[txnId]) return;
        dlg.txnInFlightById = dlg.txnInFlightById || {};
        dlg.txnInFlightById[txnId] = true;
        rerenderDialogue();
        const reqSeqAtStart = Number(dlg.hydrateReqSeq) || 0;
        let toastSpec = null;
        try {
          await apiPost('/api/studio/txn/confirm', {
            repo: curRepoId,
            txnId,
            approveReviews: true,
          });
          const settledDetail = settleTxnCache('confirmed');
          const staleAfterConfirm = (Number(dlg.hydrateReqSeq) || 0) !== reqSeqAtStart
            || Boolean(dlg.userClearedDraftByRepo?.[curRepoId]);
          if (!staleAfterConfirm && typeof apiJson === 'function') {
            dlg.txnsByRepo[curRepoId] = await apiJson(`/api/studio/txns?repo=${encodeURIComponent(curRepoId)}&limit=10`).catch(() => dlg.txnsByRepo[curRepoId]);
          }
          if (!staleAfterConfirm) {
            await Promise.all([
              Promise.resolve(opts.onRefreshEnvAndRail?.()),
              Promise.resolve(opts.onSessionsChanged?.(settledDetail)),
            ]);
          } else {
            void opts.onSessionsChanged?.(settledDetail);
          }
          toastSpec = { message: t('dialogue.confirmed_accept_revision_txn'), opts: { tone: 'emerald' } };
        } catch (err) {
          dlg.txnActionMsgById = dlg.txnActionMsgById || {};
          dlg.txnActionMsgById[txnId] = { message: resolveServerMessage(err, 'dialogue.confirm_accept_failed'), isError: true };
          toastSpec = { message: dlg.txnActionMsgById[txnId].message, opts: { tone: 'warn' } };
        } finally {
          delete dlg.txnInFlightById[txnId];
          rerenderDialogue();
        }
        if (toastSpec) onToast?.(toastSpec.message, toastSpec.opts);
      }, !writable || isBusy),
      testBtn(isBusy ? t('dialogue.change_count_ui_1854') : t('dialogue.discard_revision'), `txn-discard-btn-${txnId}`, 'st-btn st-btn-xs', async () => {
        if (typeof apiPost !== 'function' || !writable || dlg.txnInFlightById?.[txnId]) return;
        dlg.txnInFlightById = dlg.txnInFlightById || {};
        dlg.txnInFlightById[txnId] = true;
        rerenderDialogue();
        const reqSeqAtStart = Number(dlg.hydrateReqSeq) || 0;
        let toastSpec = null;
        try {
          await apiPost('/api/studio/txn/discard', {
            repo: curRepoId,
            txnId,
          });
          const settledDetail = settleTxnCache('discarded');
          const staleAfterDiscard = (Number(dlg.hydrateReqSeq) || 0) !== reqSeqAtStart
            || Boolean(dlg.userClearedDraftByRepo?.[curRepoId]);
          if (!staleAfterDiscard && typeof apiJson === 'function') {
            dlg.txnsByRepo[curRepoId] = await apiJson(`/api/studio/txns?repo=${encodeURIComponent(curRepoId)}&limit=10`).catch(() => dlg.txnsByRepo[curRepoId]);
          }
          if (!staleAfterDiscard) {
            await Promise.all([
              Promise.resolve(opts.onRefreshEnvAndRail?.()),
              Promise.resolve(opts.onSessionsChanged?.(settledDetail)),
            ]);
          } else {
            void opts.onSessionsChanged?.(settledDetail);
          }
          toastSpec = { message: t('dialogue.discard_revision_ui_1856'), opts: { tone: 'emerald' } };
        } catch (err) {
          const { status, code } = extractErrorCodeAndStatus(err);
          const isSuperseded = status === 409 || code === 'ROLLBACK_SUPERSEDED';
          const msg = isSuperseded
            ? t('dialogue.file_revision_coverage_409_rollback_superseded_protect_coverage_check_change_change_count')
            : (resolveServerMessage(err, 'dialogue.discard_revision_failed'));
          dlg.txnActionMsgById = dlg.txnActionMsgById || {};
          dlg.txnActionMsgById[txnId] = { message: msg, isError: true };
          toastSpec = { message: msg, opts: { tone: 'warn' } };
        } finally {
          delete dlg.txnInFlightById[txnId];
          rerenderDialogue();
        }
        if (toastSpec) onToast?.(toastSpec.message, toastSpec.opts);
      }, !writable || isBusy),
    );
    diffCard.append(dActs);
  }
  const abandonedStatuses = new Set(['discarded', 'aborted', 'rolled_back']);
  const txnAbandoned = abandonedStatuses.has(recStatus)
    || abandonedStatuses.has(String(extraMeta.txnStatus || '').toLowerCase())
    || Boolean(extraMeta.discarded);
  if (hasVersionLockRestored && !txnAbandoned && !isDiscarded) {
    const lockHint = mk('div', null, 'st-notice-banner is-info st-txn-version-lock-hint');
    lockHint.setAttribute('data-testid', 'txn-version-lock-refresh-hint');
    lockHint.append(mk('span', t('dialogue.txn_version_lock_refresh_hint')));
    const openLockBtn = testBtn(
      t('dialogue.txn_open_version_lock_refresh_btn'),
      'txn-open-version-lock-refresh-btn',
      'st-btn st-btn-xs',
      () => {
        const openDrawer = typeof opts?.onOpenExecutionDrawer === 'function'
          ? opts.onOpenExecutionDrawer
          : (typeof opts?.openExecDrawer === 'function' ? opts.openExecDrawer : null);
        if (openDrawer) openDrawer({ actionId: 'version_lock_refresh' });
      },
    );
    lockHint.append(openLockBtn);
    diffCard.append(lockHint);
  }
  return diffCard;
}
