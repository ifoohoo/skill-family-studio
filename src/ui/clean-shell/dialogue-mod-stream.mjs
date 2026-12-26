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
// 对话消息流、空态着陆引导、流式增量块、权限授权续跑与待确认事务卡片

import { t, resolveServerMessage } from '../../i18n.mjs';
import { StreamingBlockRenderer } from '../rich-content-sanitized-mount.mjs';
import { createResilientEventSource } from '../tri-shell-state.mjs';
import { bindDetailsToggle, createDom, renderUserMessageBubble } from './shared-dom.mjs';
import { stripArtifactDraftFences } from './artifact-draft-fence.mjs';
import { mergeThoughtDisplay, splitThinkContent } from './dialogue-think-splitter.mjs';
import { renderPermissionInterruptedCard } from './dialogue-mod-permission.mjs';
import {
  ensureCleanShellState,
  formatStudioHostLabel,
} from './state-and-tree.mjs';
import { renderTxnDiffCard, startNewBlankDialogue } from './dialogue-mod-session-topbar.mjs';
import { renderRestoredDerivedFilesBanner } from './restored-derived-banner.mjs';
import { renderReviewReceiptArchiveCard } from './dialogue-review-and-compact.mjs';
import {
  extractInlineArtifactDraftFromText,
  isPlanRestrictionReply,
  renderDialogueArtifactDraftCard,
  renderPlanRestrictedRecoveryCard,
} from './dialogue-mod-draft-card.mjs';
import { renderRepoBusinessThemeSummary } from './dialogue-mod-theme-summary.mjs';
import { hydrateSessionTurnsFromPayload, resolveEmptyTurnFallback, resolveTurnStatusBadge } from './state-tree-session-packs.mjs';

function startContinuedDialogueStream({
  cont,
  continueProfile,
  turn,
  dlg,
  turns,
  host,
  opts,
  onToast,
  clearStreamTicker,
  startStreamTicker,
  rerenderDialogue,
}) {
  if (cont?.streamUrl && typeof EventSource !== 'undefined') {
    const authStreamSeq = (dlg.streamSeq = (Number(dlg.streamSeq) || 0) + 1);
    if (dlg.eventSource) { try { dlg.eventSource.close(); } catch {} dlg.eventSource = null; }
    const contNowMs = Date.now();
    const contTurn = {
      id: `a-auth-${contNowMs}`,
      role: 'assistant',
      thought: t('dialogue.user_continue_row_controlled'),
      startedAt: contNowMs,
      thoughtSeconds: '0.3',
      text: '',
      toolProfile: continueProfile,
      runId: cont.runId || null,
      isStreaming: true,
      serverSessionId: cont.sessionId || dlg.activeSessionId,
      hostId: cont.hostId || turn.hostId,
    };
    turns.push(contTurn);
    startStreamTicker(contTurn, authStreamSeq);
    rerenderDialogue();
    dlg.lastStreamActivityAt = Date.now();
    const es = createResilientEventSource(cont.streamUrl, {
      events: {
        thought_delta(ev) {
          if (dlg.streamSeq !== authStreamSeq) return;
          dlg.lastStreamActivityAt = Date.now();
          try {
            const d = JSON.parse(ev.data || '{}');
            contTurn.thought = `${contTurn.thought}${d.delta || ''}`;
            const thEl = host.querySelector?.(`[data-clean-thought-body="${contTurn.id}"]`);
            if (thEl) thEl.textContent = contTurn.thought;
          } catch {}
        },
        message_delta(ev) {
          if (dlg.streamSeq !== authStreamSeq) return;
          dlg.lastStreamActivityAt = Date.now();
          try {
            const d = JSON.parse(ev.data || '{}');
            contTurn.text = `${contTurn.text}${d.delta || ''}`;
            dlg.turnRenderers.get(contTurn.id)?.update(contTurn.text, { isFinal: false });
          } catch {}
        },
        turn_complete(ev) {
          if (dlg.streamSeq !== authStreamSeq) return;
          dlg.lastStreamActivityAt = Date.now();
          try {
            const d = JSON.parse(ev.data || '{}');
            if (d.txnId) contTurn.txnId = d.txnId;
            if (Array.isArray(d.changes)) contTurn.changes = d.changes;
            if (d.usage) contTurn.usage = d.usage;
            if (d.stopReason) contTurn.stopReason = d.stopReason;
            if (d.artifactDraft) contTurn.artifactDraft = d.artifactDraft;
            if (Array.isArray(d.permissionDenials)) contTurn.permissionDenials = d.permissionDenials;
            if (typeof d.assistantText === 'string' && d.assistantText.trim()) {
              const curTxt = String(contTurn.text || '').trim();
              const nextTxt = d.assistantText.trim();
              if (!curTxt || (nextTxt.startsWith(curTxt) && nextTxt.length > curTxt.length)) {
                contTurn.text = nextTxt;
              }
            }
          } catch {}
          if (!String(contTurn.text || '').trim()) {
            const fallbackText = resolveEmptyTurnFallback(contTurn);
            if (fallbackText) contTurn.text = fallbackText;
          }
          if (!contTurn.artifactDraft && contTurn.text) {
            const parsedDraft = extractInlineArtifactDraftFromText(contTurn.text);
            if (parsedDraft) contTurn.artifactDraft = parsedDraft;
          }
          if (dlg.eventSource === es) dlg.eventSource = null;
          clearStreamTicker();
          if (contTurn.startedAt) {
            contTurn.thoughtSeconds = Math.max(0.3, (Date.now() - contTurn.startedAt) / 1000).toFixed(1);
          }
          dlg.streamingActive = false;
          contTurn.isStreaming = false;
          opts.onSessionsChanged?.();
          rerenderDialogue();
        },
      },
      onReconnecting({ attempt, maxRetries }) {
        if (dlg.streamSeq !== authStreamSeq) return;
        onToast?.(t('dialogue.connect_interrupt_in_progress_auto_attempt_maxretries_ui_1912', { attempt: attempt, max_retries: maxRetries }), { tone: 'zinc', durationMs: 2200 });
      },
      onReconnected() {
        if (dlg.streamSeq !== authStreamSeq) return;
        onToast?.(t('dialogue.connect_restored'), { tone: 'emerald', durationMs: 2000 });
      },
      onExhausted() {
        if (dlg.streamSeq !== authStreamSeq) return;
        if (dlg.eventSource === es) dlg.eventSource = null;
        clearStreamTicker();
        if (contTurn.startedAt) {
          contTurn.thoughtSeconds = Math.max(0.3, (Date.now() - contTurn.startedAt) / 1000).toFixed(1);
        }
        dlg.streamingActive = false;
        contTurn.isStreaming = false;
        if (!contTurn.text) contTurn.text = t('dialogue.reconnect_restore_retained_status');
        onToast?.(t('dialogue.connect_interrupt_auto_retained'), { tone: 'warn' });
        rerenderDialogue();
      },
    });
    dlg.eventSource = es;
    return;
  }
  dlg.streamingActive = false;
  onToast?.(t('dialogue.complete'), { tone: 'emerald' });
  opts.onSessionsChanged?.();
  rerenderDialogue();
}

function formatOtherSessionTitle(pItem) {
  const raw = String(pItem?.sessionTitle || '').trim();
  if (raw && !/^(?:exp|sess|txn|run|turn)-[a-z0-9_-]{6,}$/i.test(raw)) return raw;
  const created = pItem?.createdAt ? new Date(pItem.createdAt) : null;
  if (created && !Number.isNaN(created.getTime())) {
    const pad2 = n => String(n).padStart(2, '0');
    return t('dialogue.history_collab_session_pad2_created_getmonth_1_pad2_created_getdate_pad2_created', { pad2: pad2(created.getMonth() + 1), pad2_2: pad2(created.getDate()), pad2_3: pad2(created.getHours()), pad2_4: pad2(created.getMinutes()) });
  }
  return t('dialogue.history_collab_session');
}

export function renderDialogueStreamSection(doc, {
  host,
  state,
  dlg,
  opts,
  snap,
  curRepoId,
  curRepoName,
  writable,
  activeHostId,
  turns,
  treeEntries,
  isUnconfigured,
  preferCodeBackfill = false,
  copyBannerVisible = false,
  isReadinessBannerExpandedNow,
  pendingTxnItems,
  clearStreamTicker,
  startStreamTicker,
  apiJson,
  apiPost,
  onToast,
  onOpenTab,
  onEnableUiPack,
  onOpenExecutionDrawer,
  rerenderDialogue,
}) {
  const { mk, badge, testBtn } = createDom(doc);
  const openTab = typeof onOpenTab === 'function' ? onOpenTab : opts?.onOpenTab;

  const streamEl = mk('div', null, 'acp-stream clean-dialogue-stream');
  streamEl.setAttribute('data-preserve-scroll', 'clean-dialogue-stream');
  streamEl.addEventListener?.('scroll', () => {
    try {
      const distFromBottom = Number(streamEl.scrollHeight || 0) - Number(streamEl.scrollTop || 0) - Number(streamEl.clientHeight || 0);
      if (distFromBottom > 60) dlg._userScrolledUp = true;
      else if (distFromBottom <= 24) dlg._userScrolledUp = false;
    } catch {}
  });

  const shownTxnIds = new Set();
  const activeHistoryMeta = dlg.activeSessionMetaByRepo?.[curRepoId] || {};
  const activeHistorySessionId = String(
    dlg.activeSessionByRepo?.[curRepoId]
    || dlg.activeSessionId
    || activeHistoryMeta.sessionId
    || '',
  ).trim();
  const dismissedHistorySessionId = String(dlg.historyBannerDismissedByRepo?.[curRepoId] || '');
  const locallyStarted = dlg.locallyStartedSessionIds || null;
  const isLocallyStartedHistorySession = Boolean(
    activeHistorySessionId
    && locallyStarted
    && (locallyStarted instanceof Set
      ? locallyStarted.has(activeHistorySessionId)
      : locallyStarted[activeHistorySessionId]),
  );
  const shouldShowHistoryBanner = Boolean(
    turns.length > 0
    && activeHistorySessionId
    && !dlg.streamingActive
    && !turns.some(turn => turn?.isStreaming)
    && dismissedHistorySessionId !== activeHistorySessionId
    && !dlg.userClearedDraftByRepo?.[curRepoId]
    && !isLocallyStartedHistorySession,
  );
  if (shouldShowHistoryBanner) {
    const historyBanner = mk('div', null, 'st-notice-banner is-info st-history-session-banner');
    historyBanner.setAttribute('data-testid', 'dialogue-history-session-banner');
    historyBanner.setAttribute('role', 'status');
    const historyBannerText = mk('div', null, 'st-history-session-banner-text');
    historyBannerText.append(
      mk('strong', t('dialogue.history_session_continuation_banner')),
      mk('span', t('dialogue.history_session_continuation_hint'), 'st-muted-xs'),
    );
    const historyBannerActions = mk('div', null, 'st-graph-controls st-history-session-banner-actions');
    const newBlankBtn = testBtn(
      t('dialogue.new_blank_dialogue'),
      'dialogue-history-new-blank-btn',
      'st-btn st-btn-xs st-new-dialogue-btn',
      () => {
        startNewBlankDialogue({ dlg, curRepoId, curRepoName, writable, rerenderDialogue });
      },
      !writable,
    );
    const dismissBtn = testBtn(
      t('dialogue.close_ui_0093'),
      'dialogue-history-banner-dismiss-btn',
      'st-btn st-btn-xs',
      () => {
        dlg.historyBannerDismissedByRepo = dlg.historyBannerDismissedByRepo || {};
        dlg.historyBannerDismissedByRepo[curRepoId] = activeHistorySessionId;
        rerenderDialogue?.();
      },
    );
    dismissBtn.setAttribute('aria-label', t('dialogue.dismiss_history_session_banner'));
    historyBannerActions.append(newBlankBtn, dismissBtn);
    historyBanner.append(historyBannerText, historyBannerActions);
    streamEl.append(historyBanner);
  }

  const txnOpts = typeof onOpenExecutionDrawer === 'function' ? { ...(opts || {}), onOpenExecutionDrawer } : opts;
  if (turns.length === 0) {
    const emptyBox = mk('div', null, `st-card clean-dialogue-empty${isReadinessBannerExpandedNow ? ' is-compact-welcome' : ''}`);
    const allHumanReviewItems = (snap?.reviewItems || []).filter(it => it && !it.isMachineContract && it.reviewScope !== 'reference' && !it.isTestSpec);
    const baselineReviewCount = allHumanReviewItems.filter(it => it.reviewScope === 'baseline').length;
    const referenceSpecCount = (snap?.reviewItems || []).filter(it => it && (it.reviewScope === 'reference' || it.isTestSpec)).length;
    const reviewItemsForLanding = allHumanReviewItems.filter(it => it.reviewScope !== 'baseline');
    const decidedReviewCount = reviewItemsForLanding.filter(it => {
      const tk = String(it.target || it.uid || '').trim();
      const qk = curRepoId && tk && !tk.startsWith('repo:') ? `repo:${curRepoId}:${tk}` : tk;
      const st = opts?.getEffectiveStatus?.(tk, curRepoId)
        || state?.decisions?.[qk]?.status
        || state?.decisions?.[tk]?.status;
      return st === 'approved' || st === 'deferred';
    }).length;
    if (isUnconfigured) {
      const extractLabel = preferCodeBackfill ? t('dialogue.code') : t('dialogue.doc_requirement');
      const writableGuide = copyBannerVisible
        ? t('dialogue.input_extractlabel', { extract_label: extractLabel })
        : t('dialogue.input_extractlabel_trial_confirm_write_original_folder', { extract_label: extractLabel });
      emptyBox.append(
        mk('strong', (!writable || !copyBannerVisible) ? t('dialogue.original_file_readonly') : t('dialogue.start_project')),
        mk(
          'p',
          writable
            ? writableGuide
            : t('dialogue.current_change_count_readonly_dir_file_list_dialogue_write_draft'),
          'st-muted-xs',
        ),
      );
    } else if (reviewItemsForLanding.length > 0 && decidedReviewCount < reviewItemsForLanding.length) {
      const catCounts = new Map();
      for (const it of reviewItemsForLanding) {
        const k = it.typeLabel || t('dialogue.proposal_doc');
        catCounts.set(k, (catCounts.get(k) || 0) + 1);
      }
      const summaryChips = [...catCounts.entries()].map(([k, n]) => t('dialogue.stream_category_count_chip', { category: k, count: n })).join(' / ');
      const baselineSuffix = baselineReviewCount > 0
        ? referenceSpecCount > 0 ? t('dialogue.stream_baseline_suffix_with_ref', { baseline: baselineReviewCount, reference: referenceSpecCount }) : t('dialogue.stream_baseline_suffix', { baseline: baselineReviewCount })
        : '';
      emptyBox.setAttribute('data-testid', 'mature-project-review-landing-card');
      const mHead = mk('div', null, 'st-focus-card-head');
      mHead.append(
        mk('strong', baselineReviewCount > 0
          ? t('dialogue.round_reviewitemsforlanding_length_doc_count_change_proposal_doc_pending_review', { length: reviewItemsForLanding.length })
          : t('dialogue.current_project_reviewitemsforlanding_length_doc_count_proposal_doc_pending_review', { length: reviewItemsForLanding.length })),
        badge(t('dialogue.reviewed_decidedreviewcount_reviewitemsforlanding_length', { decided_review_count: decidedReviewCount, length: reviewItemsForLanding.length }), 'indigo'),
      );
      emptyBox.append(
        mHead,
        mk(
          'p',
          writable
            ? t('dialogue.round_pending_review_scope_summarychips_baselinesuffix_complete_round_review_confirm_develop_expand_project', { summary_chips: summaryChips, baseline_suffix: baselineSuffix })
            : t('dialogue.current_change_count_readonly_round_pending_review_summarychips_baselinesuffix_doc_count_read_proposal_record_change', { summary_chips: summaryChips, baseline_suffix: baselineSuffix }),
          'st-muted-xs',
        ),
      );
      if (typeof openTab === 'function') {
        const ctaRow = mk('div', null, 'st-graph-controls');
        ctaRow.append(
          testBtn(t('dialogue.start_doc_count_review'), 'landing-open-review-btn', 'st-btn st-btn-xs', () => {
            ensureCleanShellState(state).requirements.subView = 'review';
            openTab('requirements');
          }),
          testBtn(t('dialogue.requirement_list'), 'landing-open-req-list-btn', 'st-btn st-btn-xs', () => {
            ensureCleanShellState(state).requirements.subView = 'ledger';
            openTab('requirements');
          }),
        );
        emptyBox.append(ctaRow);
      }
    } else if (isReadinessBannerExpandedNow) {
      emptyBox.append(
        mk('strong', t('dialogue.current_project_curreponame', { cur_repo_name: curRepoName })),
        mk('span', t('dialogue.project_file_start_dialogue'), 'st-muted-xs'),
      );
    } else {
      emptyBox.append(
        mk('strong', t('dialogue.current_project_curreponame', { cur_repo_name: curRepoName })),
        mk('p', t('dialogue.proposal_input_project_dialogue'), 'st-muted-xs'),
      );
    }
    if (!isUnconfigured) {
      const themeSummaryEl = renderRepoBusinessThemeSummary(doc, {
        snap,
        curRepoName,
        writable,
        onPickTheme: item => {
          if (!writable || !item?.title) return;
          dlg.composerText = t('dialogue.item_title_proposal', { title: item.title });
          rerenderDialogue();
          const focusComposer = () => {
            const input = doc.querySelector?.('[data-testid="clean-acp-composer-input"]');
            if (input && typeof input.focus === 'function') {
              input.focus();
              if (typeof input.setSelectionRange === 'function') {
                const len = String(input.value || '').length;
                try { input.setSelectionRange(len, len); } catch {}
              }
            }
          };
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focusComposer);
          else focusComposer();
        },
      });
      if (themeSummaryEl) emptyBox.append(themeSummaryEl);
    }
    streamEl.append(emptyBox);
  } else {
    const txnCardCtx = { dlg, opts: txnOpts, curRepoId, writable, apiJson, apiPost, onToast, rerenderDialogue };
    turns.forEach((turn, idx) => {
      const msgCard = mk('div', null, `st-focus-subpanel acp-turn is-${turn.role || 'assistant'}`);
      const headRow = mk('div', null, 'st-focus-card-head');
      const turnLeft = mk('div', null, 'st-graph-controls');
      turnLeft.append(mk('strong', turn.role === 'user' ? t('dialogue.role_self_label') : t('dialogue.agent')));
      if (turn.role === 'assistant' && turn.hostId) {
        const hostBadgeEl = badge(formatStudioHostLabel(turn.hostId), 'indigo');
        hostBadgeEl.setAttribute('data-clean-turn-host-badge', turn.id);
        hostBadgeEl.setAttribute('data-host-id', turn.hostId);
        turnLeft.append(hostBadgeEl);
      }
      const elapsedSec = turn.isStreaming && turn.startedAt
        ? Math.max(0.3, (Date.now() - turn.startedAt) / 1000).toFixed(1)
        : (turn.thoughtSeconds || '0.4');
      let turnDisplayText = turn.text || '';
      let inlineThoughtText = '';
      if (turn.role === 'assistant') {
        let preparedText = String(turnDisplayText);
        if (!turn.isStreaming && (preparedText.includes('```studio-artifact-draft') || preparedText.includes('```studio-tail'))) {
          preparedText = stripArtifactDraftFences(preparedText, {
            fenceNames: ['studio-artifact-draft', 'studio-tail'],
            collapseNewlines: true,
            trim: true,
          });
        }
        const split = splitThinkContent(preparedText, { streaming: Boolean(turn.isStreaming) });
        turnDisplayText = split.visibleText;
        inlineThoughtText = split.thoughtText;
      }
      const thoughtDisplay = mergeThoughtDisplay({
        existingThought: turn.thought,
        inlineThought: inlineThoughtText,
        placeholder: Boolean(turn.thoughtIsPlaceholder),
      });
      if (turn.role !== 'user') {
        const stBadge = resolveTurnStatusBadge(turn, elapsedSec);
        const stBadgeEl = badge(stBadge.text, stBadge.tone);
        stBadgeEl.setAttribute('data-clean-stream-badge', turn.id);
        headRow.append(turnLeft, stBadgeEl);
      } else {
        headRow.append(turnLeft);
      }
      msgCard.append(headRow);
      if (thoughtDisplay || (turn.role === 'assistant' && turn.isStreaming)) {
        const thDet = mk('details', null, 'clean-thought-fold');
        thDet.setAttribute('data-preserve-key', `thought:${turn.id}`);
        if (turn.isStreaming) {
          thDet.open = true;
        }
        const thSum = mk('summary', turn.isStreaming ? t('dialogue.elapsed_elapsedsec_s', { elapsed_sec: elapsedSec }) : t('dialogue.elapsedsec_s', { elapsed_sec: elapsedSec }));
        thSum.setAttribute('data-clean-thought-summary', turn.id);
        thDet.append(thSum);
        const thBody = mk('div', thoughtDisplay || t('dialogue.in_progress_connect_engine_generate_summary'), 'st-muted-xs');
        thBody.setAttribute('data-clean-thought-body', turn.id);
        thDet.append(thBody);
        msgCard.append(thDet);
      }
      const bodyHost = mk('div', null, 'st-md-prose');
      if (turn.role === 'user') {
        msgCard.append(renderUserMessageBubble(doc, turn, turn.text || ''));
      } else {
        let renderer = dlg.turnRenderers.get(turn.id);
        if (!renderer || renderer.container !== bodyHost) {
          renderer = new StreamingBlockRenderer(bodyHost, {
            doc,
            turnId: turn.id,
            scrollContainer: streamEl,
            uiPacks: state.v8?.uiPacks || {},
            onEnablePack: onEnableUiPack,
          });
          dlg.turnRenderers.set(turn.id, renderer);
        }
        if (!turn.isStreaming && !String(turn.text || '').trim()) {
          const fallbackText = resolveEmptyTurnFallback(turn);
          if (fallbackText) {
            turn.text = fallbackText;
            turnDisplayText = fallbackText;
          }
        }
        renderer.update(turnDisplayText, { isFinal: !turn.isStreaming });
      }
      if (turn.role !== 'user') msgCard.append(bodyHost);

      const rawTurnChanges = Array.isArray(turn.changes) && turn.changes.length > 0
        ? turn.changes
        : (Array.isArray(turn.fileDiffs) ? turn.fileDiffs : []);
      if (turn.role === 'assistant' && !turn.isStreaming && rawTurnChanges.length > 0 && turn.txnStatus !== 'no_changes') {
        if (turn.txnId) shownTxnIds.add(turn.txnId);
        const diffEl = renderTxnDiffCard(doc, txnCardCtx, turn.txnId, rawTurnChanges, {
          confirmed: turn.txnStatus === 'confirmed',
          discarded: turn.txnStatus === 'discarded',
          txnStatus: turn.txnStatus,
          stopReason: turn.stopReason || null,
          aborted: Boolean(turn.aborted),
          ...(Array.isArray(turn.restoredDerivedFiles) && turn.restoredDerivedFiles.length > 0
            ? { restoredDerivedFiles: turn.restoredDerivedFiles }
            : {}),
        });
        if (diffEl) msgCard.append(diffEl);
      } else {
        if (turn.txnId && turn.txnStatus === 'no_changes') shownTxnIds.add(turn.txnId);
        if (turn.role === 'assistant' && !turn.isStreaming && Array.isArray(turn.restoredDerivedFiles) && turn.restoredDerivedFiles.length > 0) {
          const isAbandoned = ['discarded', 'aborted', 'rolled_back'].includes(String(turn.txnStatus || '').toLowerCase()) || Boolean(turn.aborted);
          const derivedCard = renderRestoredDerivedFilesBanner(doc, { restoredDerivedFiles: turn.restoredDerivedFiles, opts: txnOpts, isAbandoned, asStandaloneCard: true });
          if (derivedCard) msgCard.append(derivedCard);
        }
      }

      if (turn.role === 'assistant' && !turn.isStreaming) {
        if (!turn.artifactDraft && turn.text) {
          const parsedDraft = extractInlineArtifactDraftFromText(turn.text);
          if (parsedDraft) turn.artifactDraft = parsedDraft;
        }
        if (turn.artifactDraft) {
          const draftCard = renderDialogueArtifactDraftCard(doc, {
            state,
            turn,
            dlg,
            curRepoId,
            writable,
            apiPost,
            onToast,
            opts,
            rerenderDialogue,
          });
          if (draftCard) msgCard.append(draftCard);
        }
        const receiptArchiveCard = renderReviewReceiptArchiveCard(doc, {
          state,
          dlg,
          curRepoId,
          writable,
          activeMeta: dlg.activeSessionMetaByRepo?.[curRepoId] || {},
          apiPost,
          onToast,
          opts,
          rerenderDialogue,
        }, turn);
        if (receiptArchiveCard) msgCard.append(receiptArchiveCard);
        if (isPlanRestrictionReply(turn)) {
          msgCard.append(renderPlanRestrictedRecoveryCard(doc, {
            turn,
            turns,
            idx,
            dlg,
            writable,
            triggerRetryExec: async promptText => {
              await dlg._triggerDialogueSend?.(promptText, { dispatchTier: 'exec', toolProfile: 'doc_edit' });
            },
            rerenderDialogue,
          }));
        }
      }

      if (turn.role === 'assistant' && !turn.isStreaming) {
        const authCard = renderPermissionInterruptedCard(doc, {
          state,
          turn,
          dlg,
          curRepoId,
          writable,
          apiPost,
          onToast,
          activeHostId,
          rerender: rerenderDialogue,
          onContinued: async (cont, { continueProfile }) => {
            startContinuedDialogueStream({
              cont,
              continueProfile,
              turn,
              dlg,
              turns,
              host,
              opts,
              onToast,
              clearStreamTicker,
              startStreamTicker,
              rerenderDialogue,
            });
          },
        });
        if (authCard) msgCard.append(authCard);
      }

      if (turn.role === 'assistant' && !turn.isStreaming) {
        const foot = mk('div', null, 'st-focus-title-row');
        const forkTurnBtn = testBtn(t('dialogue.round_dialogue'), `clean-acp-fork-btn-${idx}`, 'st-btn st-btn-xs', async () => {
          if (typeof apiPost !== 'function') return;
          const forked = await apiPost('/api/studio/sessions/fork', {
            repo: curRepoId,
            sessionId: turn.serverSessionId || dlg.activeSessionId || curRepoId,
            fromTurnIndex: Number.isInteger(turn.serverTurnIndex) ? turn.serverTurnIndex : idx,
          }).catch(() => null);
          if (forked?.sessionId) {
            dlg.activeSessionId = forked.sessionId;
            dlg.activeSessionByRepo[curRepoId] = forked.sessionId;
          }
          opts.onSessionsChanged?.();
          onToast?.(t('dialogue.current_round_session_record_change'), { tone: 'emerald' });
          rerenderDialogue();
        });
        forkTurnBtn.setAttribute('data-dispatch', 'think');
        foot.append(forkTurnBtn);
        msgCard.append(foot);
      }
      streamEl.append(msgCard);
    });
  }

  const pendingCtx = { dlg, opts: txnOpts, curRepoId, writable, apiJson, apiPost, onToast, rerenderDialogue };
  const curSessionId = String(dlg.activeSessionId || dlg.activeSessionByRepo?.[curRepoId] || '').trim();
  const activeSessionMeta = dlg.activeSessionMetaByRepo?.[curRepoId] || {};
  const isReadOnlyReviewSession = activeSessionMeta?.role === 'review';
  const currentSessionPending = [];
  const otherSessionPending = [];
  for (const pItem of pendingTxnItems) {
    if (!pItem?.txnId || shownTxnIds.has(pItem.txnId)) continue;
    if (!isReadOnlyReviewSession && Boolean(curSessionId) && pItem.sessionId === curSessionId) {
      currentSessionPending.push(pItem);
    } else {
      otherSessionPending.push(pItem);
    }
  }
  const renderPendingTxn = pItem => {
    const pChanges = (pItem.paths || []).map(p => ({ path: p, kind: 'modified', attribution: 'attributed' }));
    return renderTxnDiffCard(doc, pendingCtx, pItem.txnId, pChanges);
  };
  for (const pItem of currentSessionPending) {
    const diffEl = renderPendingTxn(pItem);
    if (diffEl) streamEl.append(diffEl);
  }
  if (otherSessionPending.length > 0) {
    const PENDING_PAGE_SIZE = 10;
    const fold = mk('details', null, 'st-page-diagnostics-fold');
    fold.setAttribute('data-testid', 'other-sessions-pending-confirm-fold');
    fold.setAttribute('data-preserve-key', 'other-sessions-pending-confirm-fold');
    fold.append(mk('summary', t('dialogue.session_othersessionpending_length_item_pending_confirm_revision_expand_change_count', { length: otherSessionPending.length })));
    const pruneState = dlg.pruneSupersededState || {};
    const preview = pruneState.preview || null;
    const pruneBox = mk('div', null, 'st-focus-stack');
    pruneBox.setAttribute('data-testid', 'prune-superseded-panel');
    const refreshTxnsAfterPrune = async () => {
      if (typeof apiJson !== 'function') return;
      const txnsRes = await apiJson(`/api/studio/txns?repo=${encodeURIComponent(curRepoId)}&limit=10`).catch(() => null);
      if (txnsRes && txnsRes.ok !== false) {
        dlg.txnsByRepo = dlg.txnsByRepo || {};
        dlg.txnsByRepo[curRepoId] = txnsRes;
      }
    };
    const previewPruneBtn = testBtn(
      t('dialogue.prune_superseded_btn'),
      'prune-superseded-preview-btn',
      'st-btn st-btn-xs',
      async () => {
        if (typeof apiPost !== 'function' || !writable || pruneState.loading || pruneState.applying) return;
        dlg.pruneSupersededState = { ...pruneState, loading: true, error: null, done: null };
        rerenderDialogue?.();
        try {
          const res = await apiPost('/api/studio/txns/prune-stale', { repo: curRepoId, dryRun: true });
          dlg.pruneSupersededState = { preview: res || {}, loading: false, applying: false, confirmed: false, error: null, done: null };
          rerenderDialogue?.();
        } catch (err) {
          const msg = resolveServerMessage(err, 'dialogue.prune_superseded_failed');
          dlg.pruneSupersededState = { ...pruneState, preview: null, loading: false, applying: false, confirmed: false, error: msg, done: null };
          onToast?.(msg, { tone: 'warn' });
          rerenderDialogue?.();
        }
      },
      !writable || Boolean(pruneState.loading) || Boolean(pruneState.applying),
    );
    previewPruneBtn.setAttribute('data-dispatch', 'think');
    pruneBox.append(previewPruneBtn);
    if (pruneState.loading) pruneBox.append(mk('div', t('dialogue.prune_superseded_preview_loading'), 'st-muted-xs'));
    if (pruneState.error) pruneBox.append(mk('div', pruneState.error, 'st-wb-inline-error'));
    if (pruneState.done) pruneBox.append(mk('div', t('dialogue.prune_superseded_done', { count: pruneState.done.count }), 'st-muted-xs'));
    if (preview) {
      const previewDigest = typeof preview.previewDigest === 'string' ? preview.previewDigest.trim() : '';
      const supersededList = Array.isArray(preview.stale)
        ? preview.stale
        : (Array.isArray(preview.superseded) ? preview.superseded : []);
      const count = Number(preview.staleCount ?? preview.supersededCount ?? supersededList.length) || 0;
      const activeCount = Number(preview.activeCount ?? preview.activeTxnIds?.length ?? 0) || 0;
      pruneBox.append(mk('div', t('dialogue.prune_superseded_preview_summary', { count: count, active: activeCount }), 'st-muted-xs'));
      if (count === 0) {
        pruneBox.append(mk('div', t('dialogue.prune_superseded_none'), 'st-muted-xs'));
      } else {
        const listBox = mk('div', null, 'st-focus-stack');
        listBox.setAttribute('data-testid', 'prune-superseded-list');
        for (const item of supersededList) {
          const paths = Array.isArray(item.paths) ? item.paths.join(', ') : '';
          listBox.append(mk('div', `${item.txnId || ''} ${paths}`.trim(), 'st-muted-xs'));
        }
        pruneBox.append(listBox);
        const checkLabel = mk('label', null, 'st-graph-controls');
        const checkInput = mk('input');
        checkInput.type = 'checkbox';
        checkInput.checked = Boolean(pruneState.confirmed);
        checkInput.setAttribute('data-testid', 'prune-superseded-confirm-checkbox');
        checkInput.addEventListener('change', ev => {
          dlg.pruneSupersededState = { ...pruneState, preview, confirmed: Boolean(ev?.target?.checked) };
          rerenderDialogue?.();
        });
        checkLabel.append(checkInput, mk('span', t('dialogue.prune_superseded_confirm_label'), 'st-muted-xs'));
        pruneBox.append(checkLabel);
        const applyPruneBtn = testBtn(
          t('dialogue.prune_superseded_apply_btn', { count: count }),
          'prune-superseded-apply-btn',
          'st-btn st-btn-xs st-btn-emerald',
          async () => {
            if (typeof apiPost !== 'function' || !writable || !pruneState.confirmed || pruneState.applying) return;
            if (!previewDigest) return;
            dlg.pruneSupersededState = { ...pruneState, preview, applying: true, error: null, done: null };
            rerenderDialogue?.();
            try {
              const res = await apiPost('/api/studio/txns/prune-stale', {
                repo: curRepoId,
                dryRun: false,
                hitlConfirmed: true,
                previewDigest,
              });
              const prunedCount = Number(res?.prunedCount) || 0;
              dlg.pruneSupersededState = { preview: null, loading: false, applying: false, confirmed: false, error: null, done: { count: prunedCount } };
              await refreshTxnsAfterPrune();
              onToast?.(t('dialogue.prune_superseded_done', { count: prunedCount }), { tone: 'emerald' });
              await opts.onRefreshEnvAndRail?.();
              rerenderDialogue?.();
            } catch (err) {
              const msg = resolveServerMessage(err, 'dialogue.prune_superseded_failed');
              dlg.pruneSupersededState = { ...pruneState, preview: null, confirmed: false, applying: false, error: msg };
              onToast?.(msg, { tone: 'warn' });
              rerenderDialogue?.();
            }
          },
          !writable || !pruneState.confirmed || Boolean(pruneState.applying) || !previewDigest,
        );
        applyPruneBtn.setAttribute('data-dispatch', 'exec');
        pruneBox.append(applyPruneBtn);
      }
    }
    fold.append(pruneBox);
    const foldBody = mk('div', null, 'st-focus-stack');
    foldBody.setAttribute('data-testid', 'other-sessions-pending-body');
    const renderOpenBody = () => {
      foldBody.replaceChildren();
      const totalPages = Math.max(1, Math.ceil(otherSessionPending.length / PENDING_PAGE_SIZE));
      const rawPage = Number(dlg.otherSessionsPendingPageByRepo?.[curRepoId]) || 0;
      const page = Math.min(Math.max(0, rawPage), totalPages - 1);
      dlg.otherSessionsPendingPageByRepo = dlg.otherSessionsPendingPageByRepo || {};
      dlg.otherSessionsPendingPageByRepo[curRepoId] = page;
      const pageItems = otherSessionPending.slice(page * PENDING_PAGE_SIZE, (page + 1) * PENDING_PAGE_SIZE);
      const stack = mk('div', null, 'st-wb-section-stack');
      for (const pItem of pageItems) {
        const itemBox = mk('div', null, 'st-focus-stack');
        itemBox.setAttribute('data-testid', `other-session-pending-item-${pItem.txnId}`);
        const titleRow = mk('div', null, 'st-focus-card-head');
        titleRow.append(mk('strong', formatOtherSessionTitle(pItem), 'st-muted-xs'));
        if (pItem.sessionId && typeof apiJson === 'function') {
          titleRow.append(testBtn(t('dialogue.source_session'), `other-session-jump-btn-${pItem.txnId}`, 'st-btn st-btn-xs', async () => {
            try {
              const detail = await apiJson(`/api/studio/sessions/${encodeURIComponent(pItem.sessionId)}?repo=${encodeURIComponent(curRepoId)}`);
              const sessObj = detail?.session || detail;
              if (!sessObj) return;
              dlg.activeSessionId = pItem.sessionId;
              dlg.activeSessionByRepo = dlg.activeSessionByRepo || {};
              dlg.activeSessionByRepo[curRepoId] = pItem.sessionId;
              dlg.turnsByRepo = dlg.turnsByRepo || {};
              dlg.turnsByRepo[curRepoId] = hydrateSessionTurnsFromPayload(sessObj);
              dlg.activeSessionMetaByRepo = dlg.activeSessionMetaByRepo || {};
              dlg.activeSessionMetaByRepo[curRepoId] = sessObj;
              rerenderDialogue?.();
            } catch (err) {
              onToast?.(resolveServerMessage(err, 'dialogue.switch_source_session_failed'), { tone: 'warn' });
            }
          }));
        }
        itemBox.append(titleRow);
        const diffEl = renderPendingTxn(pItem);
        if (diffEl) itemBox.append(diffEl);
        stack.append(itemBox);
      }
      if (totalPages > 1) {
        const pager = mk('div', null, 'st-graph-controls');
        pager.setAttribute('data-testid', 'other-sessions-pending-pager');
        const prevBtn = testBtn(t('dialogue.other_sessions_pending_prev_page'), 'other-sessions-pending-prev-btn', 'st-btn st-btn-xs', () => {
          dlg.otherSessionsPendingPageByRepo[curRepoId] = Math.max(0, page - 1);
          renderOpenBody();
          rerenderDialogue?.();
        }, page <= 0);
        const nextBtn = testBtn(t('dialogue.other_sessions_pending_next_page'), 'other-sessions-pending-next-btn', 'st-btn st-btn-xs', () => {
          dlg.otherSessionsPendingPageByRepo[curRepoId] = Math.min(totalPages - 1, page + 1);
          renderOpenBody();
          rerenderDialogue?.();
        }, page >= totalPages - 1);
        pager.append(
          prevBtn,
          mk('span', t('dialogue.other_sessions_pending_page_info', { page: page + 1, total: totalPages }), 'st-muted-xs'),
          nextBtn,
        );
        foldBody.append(pager);
      }
      foldBody.append(stack);
    };
    bindDetailsToggle(fold, {
      getOpen: () => Boolean(dlg.otherSessionsPendingOpenByRepo?.[curRepoId]),
      setOpen: openNow => {
        dlg.otherSessionsPendingOpenByRepo = dlg.otherSessionsPendingOpenByRepo || {};
        dlg.otherSessionsPendingOpenByRepo[curRepoId] = openNow;
      },
      onOpen: () => { renderOpenBody(); },
      onClose: () => { foldBody.replaceChildren(); },
    });
    fold.append(foldBody);
    streamEl.append(fold);
  }

  return streamEl;
}
