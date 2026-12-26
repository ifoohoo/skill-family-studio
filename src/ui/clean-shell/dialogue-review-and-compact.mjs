// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// Stage 1 对话分层模型绑定解析、上下文压缩续聊、审阅结论带回主会话与零历史冷读审阅/归档卡片。

import { t, getLocale, resolveServerMessage } from '../../i18n.mjs';
import { bindDetailsToggle, computeActiveReviewGateState, createDom } from './shared-dom.mjs';
import {
  formatInboxStatusMeta,
  getInboxDisplayId,
  isPendingInboxStatus,
  truncateInboxTitle,
} from './inbox-display-helpers.mjs';
import { setSessionDraftText } from './dialogue-mod-composer-keys.mjs';
import {
  MAX_CONCURRENT_COLD_READ_PER_REPO,
  countActiveColdReadStreams,
  launchIndependentColdReadSession,
} from './dialogue-send-controller.mjs';
import { normalizeReviewHostId, renderColdReviewHostControls } from './dialogue-review-host-models.mjs';
import {
  formatStudioHostLabel,
  hydrateSessionTurnsFromPayload,
  resolveEnvData,
  setRepoSlot,
} from './state-and-tree.mjs';
export {
  clearArchivedReviewReceipt,
  extractReceiptBlockFromText,
  findPendingColdReviewReceiptTurns,
  focusStage2ArchivePanelButton,
  recordArchivedReviewReceipt,
  renderReviewReceiptArchiveCard,
  renderStage2PanelReceiptArchiveCards,
  resolveArchivedReviewReceipt,
} from './stage2-receipt-archive.mjs';

export function resolveBoundModelForTier(state, tier, fallbackHostId = 'auto') {
  const mb = state?.navState?.modelBindings || null;
  const key = tier === 'review' ? 'review' : (tier === 'exec' ? 'exec' : 'explore');
  const slot = mb && typeof mb[key] === 'object' ? mb[key] : null;
  return {
    hostId: (slot?.hostId && slot.hostId !== 'auto') ? slot.hostId : fallbackHostId,
    modelId: (typeof slot?.modelId === 'string' && slot.modelId.trim()) ? slot.modelId.trim() : null,
  };
}

export function renderCompactAndCarryBackButtons(doc, {
  state,
  dlg,
  opts,
  curRepoId,
  writable,
  activeMeta,
  activeHostId,
  anchorTitleLabel,
  turns,
  isCurrentStreaming,
  apiPost,
  onToast,
  rerenderDialogue,
}) {
  const { testBtn } = createDom(doc);
  const buttons = [];

  if (writable && turns.length > 0 && typeof apiPost === 'function') {
    const compactBtn = testBtn(
      t('dialogue.compact_continue_chat'),
      'session-compact-btn',
      'st-btn st-btn-xs',
      async () => {
        const sid = dlg.activeSessionId || dlg.activeSessionByRepo[curRepoId] || '';
        if (!sid || isCurrentStreaming) return;
        try {
          const forked = await apiPost('/api/studio/sessions/fork', {
            repo: curRepoId,
            sessionId: sid,
            hostId: activeHostId || 'auto',
            role: activeMeta.role || 'explore',
            newTitle: t('dialogue.review_compact_fork_title', { title: String(anchorTitleLabel || t('dialogue.review_session_fallback')).slice(0, 24) }),
            anchor: activeMeta.anchor || undefined,
          });
          if (forked?.sessionId) {
            dlg.activeSessionId = forked.sessionId;
            dlg.activeSessionByRepo[curRepoId] = forked.sessionId;
            dlg.activeSessionMetaByRepo[curRepoId] = forked.session || {
              ...activeMeta,
              sessionId: forked.sessionId,
              title: t('dialogue.compact_continue_chat_anchortitlelabel', { anchor_title_label: anchorTitleLabel }),
            };
            dlg.turnsByRepo[curRepoId] = forked.session
              ? hydrateSessionTurnsFromPayload(forked.session)
              : [];
          }
          opts.onSessionsChanged?.();
          onToast?.(t('dialogue.summary_continue_chat_session_record_keep'), { tone: 'emerald' });
          rerenderDialogue();
        } catch (err) {
          onToast?.(resolveServerMessage(err, 'dialogue.compact_continue_chat_failed'), { tone: 'warn' });
        }
      },
      isCurrentStreaming,
    );
    compactBtn.title = t('dialogue.retained_summary_session_dialogue_context');
    buttons.push(compactBtn);
  }

  const isSideRole = activeMeta?.role === 'review' || activeMeta?.role === 'explore';
  const lastAssistant = [...turns].reverse().find(t => t && t.role === 'assistant' && !t.isStreaming && String(t.text || '').trim());
  if (writable && isSideRole && lastAssistant && activeMeta?.parentSessionId) {
    const carryBtn = testBtn(
      t('dialogue.conclusion_session'),
      'session-bring-back-btn',
      'st-btn st-btn-xs',
      async () => {
        const snippet = String(lastAssistant.text || '').trim().slice(0, 800);
        const targetSid = activeMeta.parentSessionId;
        dlg.composerText = activeMeta.role === 'review' ? t('dialogue.review_carry_back_review', { snippet: snippet }) : t('dialogue.review_carry_back_explore', { snippet: snippet });
        dlg.activeSessionId = targetSid;
        dlg.activeSessionByRepo[curRepoId] = targetSid;
        onToast?.(t('dialogue.session_conclusion_session_input'), { tone: 'emerald' });
        rerenderDialogue();
      },
      isCurrentStreaming,
    );
    carryBtn.title = t('dialogue.current_session_conclusion_session_input_none_copy');
    buttons.push(carryBtn);
  }

  return buttons;
}

const MAX_COLD_REVIEW_BATCH = 20;
const RECOMMENDED_COLD_REVIEW_BATCH = 3;

function formatShortFileName(relPath) {
  const s = String(relPath || '');
  const idx = s.lastIndexOf('/');
  return idx >= 0 ? s.slice(idx + 1) : s;
}

function resolveDocReviewMode(roundStatesByPath, relPath) {
  const st = roundStatesByPath && typeof roundStatesByPath === 'object' ? roundStatesByPath[relPath] : null;
  return st?.reviewMode === 'verify_only' ? 'verify_only' : 'full_cold_read';
}

function formatDocRoundBadgeText(roundStatesByPath, relPath) {
  const st = roundStatesByPath && typeof roundStatesByPath === 'object' ? roundStatesByPath[relPath] : null;
  if (!st) return t('dialogue.x_1_3_round_cold_read');
  if (st.reviewMode === 'verify_only') {
    const k = Number(st.priorBlockingCount) || 0;
    return t('dialogue.st_nextround_round_review_k_item', { next_round: st.nextRound, k: k });
  }
  return t('dialogue.st_nextround_st_maxfullcoldreadrounds_3_round_cold_read', { next_round: st.nextRound, max_full_cold_read_rounds: st.maxFullColdReadRounds || 3 });
}

function collectMissingIndependentReceiptPaths(state, curRepoId) {
  const pathSet = new Set();
  const addList = list => {
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      const clean = String(raw || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
      if (clean) pathSet.add(clean);
    }
  };
  const repoRec = Array.isArray(state?.repos) ? state.repos.find(r => r && r.id === curRepoId) : null;
  addList(repoRec?.reviewSummary?.missingIndependentReceiptPaths);
  addList(state?.lifecycleByRepo?.[curRepoId]?.reviewSummary?.missingIndependentReceiptPaths);
  addList(state?.snap?.reviewSummary?.missingIndependentReceiptPaths);
  const gate = computeActiveReviewGateState(state, state?.snap, curRepoId);
  addList(gate?.missingIndependentReceiptPaths);
  return [...pathSet].sort();
}

export function renderColdReviewLauncherPanel(doc, {
  state,
  dlg,
  opts,
  curRepoId,
  writable,
  treeEntries,
  apiPost,
  onToast,
  rerenderDialogue,
}) {
  if (!writable || typeof apiPost !== 'function' || state?.isReadOnlyConsumer || state?.repoAccessRole === 'colleague') {
    return null;
  }
  const { mk, testBtn } = createDom(doc);
  const envDataNow = resolveEnvData(opts, state, dlg);
  const reviewSlot = resolveBoundModelForTier(state, 'review', envDataNow?.preferredReviewerHostId || envDataNow?.preferredHostId || 'auto');
  const missingPaths = collectMissingIndependentReceiptPaths(state, curRepoId);
  const missingSet = new Set(missingPaths);

  const fold = mk('details', null, 'st-wb-subcard st-cold-review-fold');
  fold.setAttribute('data-testid', 'dialogue-cold-review-fold');
  fold.setAttribute('data-preserve-key', 'dialogue-cold-review-fold');
  if (dlg.coldReviewFoldOpen) fold.open = true;
  fold.addEventListener('toggle', () => {
    dlg.coldReviewFoldOpen = Boolean(fold.open);
  });
  fold.append(mk(
    'summary',
    missingPaths.length > 0
      ? t('dialogue.history_cold_read_heterogeneous_review_missing_missingpaths_length_doc_count_receipt_batch_archive_review', { length: missingPaths.length })
      : t('dialogue.history_cold_read_heterogeneous_review_archive_review_json_receipt'),
  ));

  const body = mk('div', null, 'st-focus-stack');
  const allPathSet = new Set(missingPaths);
  for (const e of (Array.isArray(treeEntries) ? treeEntries : [])) {
    if (e && typeof e.relPath === 'string' && /\.(md|mjs|js|ts|json|yaml|yml)$/i.test(e.relPath)) {
      allPathSet.add(e.relPath.replace(/\\/g, '/').replace(/^\.\//, ''));
    }
  }
  const rankPath = p => (missingSet.has(p) ? 0 : (p.startsWith('artifacts/') ? 1 : 2));
  const eligiblePaths = [...allPathSet].sort((a, b) => (rankPath(a) - rankPath(b)) || a.localeCompare(b));

  dlg.coldReviewBatchByRepo = dlg.coldReviewBatchByRepo || {};
  dlg.coldReviewMissingKeyByRepo = dlg.coldReviewMissingKeyByRepo || {};
  dlg.coldReviewRoundStatesByRepo = dlg.coldReviewRoundStatesByRepo || {};
  dlg.coldReviewRoundStatesKeyByRepo = dlg.coldReviewRoundStatesKeyByRepo || {};

  const missingKey = missingPaths.join('\n');
  const roundStatesCache = dlg.coldReviewRoundStatesByRepo[curRepoId] || {};
  const roundQueryKey = `${curRepoId}::${missingKey}`;
  if (
    missingPaths.length > 0
    && dlg.coldReviewRoundStatesKeyByRepo[curRepoId] !== roundQueryKey
    && typeof globalThis.fetch === 'function'
  ) {
    dlg.coldReviewRoundStatesKeyByRepo[curRepoId] = roundQueryKey;
    const qs = new URLSearchParams();
    if (curRepoId) qs.set('repo', curRepoId);
    for (const p of missingPaths.slice(0, MAX_COLD_REVIEW_BATCH)) qs.append('path', p);
    Promise.resolve(globalThis.fetch(`/api/studio/reviews/round-states?${qs.toString()}`, {
      headers: { 'X-Studio-Locale': getLocale() },
    }))
      .then(r => (r && r.ok ? r.json() : null))
      .then(data => {
        if (data?.ok && data.statesByPath && typeof data.statesByPath === 'object') {
          dlg.coldReviewRoundStatesByRepo[curRepoId] = data.statesByPath;
          const curSel = Array.isArray(dlg.coldReviewBatchByRepo[curRepoId]) ? dlg.coldReviewBatchByRepo[curRepoId] : [];
          const modesInCur = new Set(curSel.map(p => resolveDocReviewMode(data.statesByPath, p)));
          if (modesInCur.size > 1) {
            const fullGroup = missingPaths.filter(p => resolveDocReviewMode(data.statesByPath, p) === 'full_cold_read');
            const verifyGroup = missingPaths.filter(p => resolveDocReviewMode(data.statesByPath, p) === 'verify_only');
            dlg.coldReviewBatchByRepo[curRepoId] = (fullGroup.length > 0 ? fullGroup : verifyGroup).slice(0, MAX_COLD_REVIEW_BATCH);
          }
          rerenderDialogue?.();
        }
      })
      .catch(() => {});
  }

  if (dlg.coldReviewMissingKeyByRepo[curRepoId] !== missingKey) {
    dlg.coldReviewMissingKeyByRepo[curRepoId] = missingKey;
    const fullGroup = missingPaths.filter(p => resolveDocReviewMode(roundStatesCache, p) === 'full_cold_read');
    const verifyGroup = missingPaths.filter(p => resolveDocReviewMode(roundStatesCache, p) === 'verify_only');
    const initialGroup = fullGroup.length > 0 ? fullGroup : verifyGroup;
    dlg.coldReviewBatchByRepo[curRepoId] = initialGroup.slice(0, MAX_COLD_REVIEW_BATCH);
  }
  const selectedSet = new Set(
    (Array.isArray(dlg.coldReviewBatchByRepo[curRepoId]) ? dlg.coldReviewBatchByRepo[curRepoId] : [])
      .filter(p => missingSet.has(p))
      .slice(0, MAX_COLD_REVIEW_BATCH),
  );

  let updateStartBtnState = () => {};

  if (missingPaths.length > 0) {
    const batchBox = mk('div', null, 'st-focus-stack');
    batchBox.setAttribute('data-testid', 'cold-review-missing-list');
    const hintText = missingPaths.length > MAX_COLD_REVIEW_BATCH
      ? t('dialogue.missing_heterogeneous_independent_review_receipt_selected_selectedset_size_missingpaths_length_doc_count_batch', { size: selectedSet.size, length: missingPaths.length, max_cold_review_batch: MAX_COLD_REVIEW_BATCH })
      : t('dialogue.missing_heterogeneous_independent_review_receipt_selectedset_size_missingpaths_length_doc_count_batch_cold_read', { size: selectedSet.size, length: missingPaths.length });
    const hintEl = mk('div', hintText, 'st-muted-xs');
    hintEl.setAttribute('data-testid', 'cold-review-batch-hint');
    batchBox.append(hintEl);

    const recommendBar = mk('div', null, 'st-graph-controls');
    recommendBar.setAttribute('data-testid', 'cold-review-batch-recommend-bar');
    const recommendMsg = mk('span', t('dialogue.current_selected_recommended_cold_review_batch_doc_count_batch_recommended_cold_review_batch', { recommended_cold_review_batch: RECOMMENDED_COLD_REVIEW_BATCH, recommended_cold_review_batch_2: RECOMMENDED_COLD_REVIEW_BATCH }), 'st-muted-xs');
    const checkInputs = [];
    let syncCap = () => {};
    const top3Btn = testBtn(
      t('dialogue.recommended_cold_review_batch_doc_count', { recommended_cold_review_batch: RECOMMENDED_COLD_REVIEW_BATCH }),
      'cold-review-select-top3-btn',
      'st-btn st-btn-xs',
      () => {
        const curList = [...selectedSet];
        const baseMode = curList.length > 0
          ? resolveDocReviewMode(roundStatesCache, curList[0])
          : 'full_cold_read';
        const sameModePool = missingPaths.filter(p => resolveDocReviewMode(roundStatesCache, p) === baseMode);
        const topList = (sameModePool.length > 0 ? sameModePool : missingPaths).slice(0, RECOMMENDED_COLD_REVIEW_BATCH);
        selectedSet.clear();
        for (const p of topList) selectedSet.add(p);
        for (const cb of checkInputs) cb.checked = selectedSet.has(cb.value);
        syncCap();
      },
    );
    recommendBar.append(recommendMsg, top3Btn);
    batchBox.append(recommendBar);

    const mixedWarnEl = mk('div', t('dialogue.cold_read_1_3_round_review_4_round_doc_server_forbid_batch'), 'st-wb-inline-error');
    mixedWarnEl.setAttribute('data-testid', 'cold-review-mixed-mode-warn');
    mixedWarnEl.hidden = true;
    batchBox.append(mixedWarnEl);

    syncCap = () => {
      const atCap = selectedSet.size >= MAX_COLD_REVIEW_BATCH;
      for (const cb of checkInputs) {
        cb.disabled = !cb.checked && atCap;
      }
      const selectedModes = new Set([...selectedSet].map(p => resolveDocReviewMode(roundStatesCache, p)));
      const hasMixedModes = selectedModes.size > 1;
      mixedWarnEl.hidden = !hasMixedModes;
      recommendBar.hidden = selectedSet.size <= RECOMMENDED_COLD_REVIEW_BATCH;
      hintEl.textContent = missingPaths.length > MAX_COLD_REVIEW_BATCH
        ? t('dialogue.missing_heterogeneous_independent_review_receipt_selected_selectedset_size_missingpaths_length_doc_count_batch', { size: selectedSet.size, length: missingPaths.length, max_cold_review_batch: MAX_COLD_REVIEW_BATCH })
        : t('dialogue.missing_heterogeneous_independent_review_receipt_selected_selectedset_size_missingpaths_length_doc_count_batch_ui_2105', { size: selectedSet.size, length: missingPaths.length });
      dlg.coldReviewBatchByRepo[curRepoId] = [...selectedSet];
      updateStartBtnState(hasMixedModes, selectedModes);
    };
    for (const rel of missingPaths) {
      const rowLbl = mk('label', null, 'st-graph-controls');
      const cb = mk('input');
      cb.type = 'checkbox';
      cb.value = rel;
      cb.checked = selectedSet.has(rel);
      cb.setAttribute('data-testid', 'cold-review-missing-checkbox');
      cb.dataset.relPath = rel;
      cb.addEventListener('change', () => {
        if (cb.checked) {
          if (selectedSet.size >= MAX_COLD_REVIEW_BATCH) {
            cb.checked = false;
            onToast?.(t('dialogue.batch_review_max_cold_review_batch', { max_cold_review_batch: MAX_COLD_REVIEW_BATCH }), { tone: 'warn' });
            return;
          }
          selectedSet.add(rel);
        } else {
          selectedSet.delete(rel);
        }
        syncCap();
      });
      checkInputs.push(cb);
      const roundTag = mk('span', `[${formatDocRoundBadgeText(roundStatesCache, rel)}]`, 'st-muted-xs');
      roundTag.setAttribute('data-testid', 'cold-review-round-badge');
      rowLbl.append(cb, mk('span', rel, 'st-muted-xs'), roundTag);
      batchBox.append(rowLbl);
    }
    syncCap();
    body.append(batchBox);
  }

  const sel = mk('select', null, 'st-select');
  sel.setAttribute('data-testid', 'cold-review-target-select');
  const defOpt = mk('option', eligiblePaths.length > 0 ? t('dialogue.file_all') : t('dialogue.current_dir_file_ui_2108'));
  defOpt.value = '';
  sel.append(defOpt);
  let matchedSelectPath = '';
  for (const rel of eligiblePaths) {
    const o = mk('option', missingSet.has(rel) ? t('dialogue.receipt_rel', { rel: rel }) : rel);
    o.value = rel;
    if (dlg.coldReviewTargetPath === rel) {
      o.selected = true;
      matchedSelectPath = rel;
    }
    sel.append(o);
  }
  sel.value = matchedSelectPath;
  sel.addEventListener('change', () => {
    dlg.coldReviewTargetPath = sel.value;
    updateStartBtnState();
  });

  const hostControls = renderColdReviewHostControls(doc, {
    state,
    dlg,
    envData: envDataNow,
    curRepoId,
    reviewSlot,
  });
  const { hostSelect, modelInput, datalist, modelsHint } = hostControls;

  const computeSelectedTargetPaths = () => {
    const extraSingle = String(sel.value || '').trim();
    const targetSet = new Set(selectedSet);
    if (extraSingle && targetSet.size < MAX_COLD_REVIEW_BATCH) {
      targetSet.add(extraSingle);
    } else if (targetSet.size === 0 && extraSingle) {
      targetSet.add(extraSingle);
    }
    return [...targetSet].slice(0, MAX_COLD_REVIEW_BATCH);
  };

  const startHintEl = mk('span', '', 'st-muted-xs');
  startHintEl.setAttribute('data-testid', 'cold-review-start-hint');

  const startBtn = testBtn(
    t('dialogue.start_history_cold_read_review'),
    'session-start-cold-review-btn',
    'st-btn st-btn-xs',
    async () => {
      const targetPaths = computeSelectedTargetPaths();
      if (targetPaths.length === 0) {
        updateStartBtnState();
        onToast?.(t('dialogue.select_1_independent_review_file'), { tone: 'warn' });
        return;
      }
      const activeColdCount = countActiveColdReadStreams(dlg, curRepoId);
      if (activeColdCount >= MAX_CONCURRENT_COLD_READ_PER_REPO) {
        updateStartBtnState();
        onToast?.(t('dialogue.cold_review_concurrent_limit_hint', {
          running: activeColdCount,
          max: MAX_CONCURRENT_COLD_READ_PER_REPO,
        }), { tone: 'warn' });
        return;
      }
      startBtn.disabled = true;
      try {
        const revModel = String(modelInput.value || reviewSlot.modelId || '').trim() || undefined;
        const revHost = normalizeReviewHostId(hostSelect.value)
          || normalizeReviewHostId(dlg.coldReviewHostOverride)
          || normalizeReviewHostId(reviewSlot.hostId)
          || 'antigravity';
        const prep = await apiPost('/api/studio/reviews/start-cold-review', {
          repo: curRepoId,
          targetPaths,
          reviewerHostId: revHost,
          reviewerModelId: revModel,
        });
        if (!prep?.ok) {
          onToast?.(resolveServerMessage(prep, 'dialogue.cold_read_review_failed'), { tone: 'warn' });
          return;
        }
        const singleSlug = targetPaths[0].replace(/^.*\//, '').replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 60) || 'review-receipt';
        const batchSlug = targetPaths.length === 1
          ? singleSlug
          : `batch-cold-review-${targetPaths.length}-files-${Date.now().toString(36).slice(-4)}`;
        const sessionTitle = prep.reviewMode === 'verify_only'
          ? (targetPaths.length === 1
            ? t('dialogue.review_formatshortfilename_targetpaths_0', { format_short_file_name: formatShortFileName(targetPaths[0]) })
            : t('dialogue.batch_review_targetpaths_length_doc', { length: targetPaths.length }))
          : (targetPaths.length === 1
            ? t('dialogue.cold_read_review_formatshortfilename_targetpaths_0', { format_short_file_name: formatShortFileName(targetPaths[0]) })
            : t('dialogue.batch_cold_read_review_targetpaths_length_doc', { length: targetPaths.length }));
        const coldReviewMeta = {
          repoId: curRepoId,
          targetSnapshots: prep.targetSnapshots || [],
          reviewerHostId: revHost,
          reviewerModelId: revModel || null,
          reviewMode: prep.reviewMode || 'full_cold_read',
          coldReadRound: prep.coldReadRound || 1,
          slug: batchSlug,
        };
        await launchIndependentColdReadSession({
          state,
          dlg,
          curRepoId,
          prompt: prep.prompt,
          sendExtra: {
            dispatchTier: 'think',
            toolProfile: 'readonly',
            hostId: revHost,
            modelId: revModel,
            role: 'review',
            title: sessionTitle,
            reviewTargets: targetPaths,
            coldReviewTargetPaths: targetPaths,
            coldReviewMeta,
          },
          apiPost,
          apiJson: opts?.apiJson || null,
          EventSourceCtor: opts?.EventSourceCtor || (typeof EventSource !== 'undefined' ? EventSource : null),
          doc,
          onToast,
          onSessionsChanged: opts?.onSessionsChanged,
          onRefreshEnvAndRail: opts?.onRefreshEnvAndRail,
          onRerender: rerenderDialogue,
        });
      } catch (err) {
        onToast?.(resolveServerMessage(err, 'dialogue.start_cold_read_independent_review_failed'), { tone: 'warn' });
      } finally {
        updateStartBtnState();
      }
    },
  );
  startBtn.setAttribute('data-dispatch', 'think');
  updateStartBtnState = (hasMixedModesArg = false, selectedModesArg = null) => {
    const targetPaths = computeSelectedTargetPaths();
    const modes = selectedModesArg instanceof Set && selectedModesArg.size > 0 && targetPaths.length === selectedSet.size
      ? selectedModesArg
      : new Set(targetPaths.map(p => resolveDocReviewMode(roundStatesCache, p)));
    const hasMixedModes = Boolean(hasMixedModesArg) || modes.size > 1;
    const runningCount = countActiveColdReadStreams(dlg, curRepoId);
    const atConcurrencyLimit = runningCount >= MAX_CONCURRENT_COLD_READ_PER_REPO;
    startBtn.disabled = targetPaths.length === 0 || hasMixedModes || atConcurrencyLimit;
    if (atConcurrencyLimit) {
      startHintEl.textContent = t('dialogue.cold_review_concurrent_limit_hint', {
        running: runningCount,
        max: MAX_CONCURRENT_COLD_READ_PER_REPO,
      });
    } else if (targetPaths.length === 0) {
      startHintEl.textContent = t('dialogue.cold_review_need_select_doc_hint');
    } else if (hasMixedModes) {
      startHintEl.textContent = t('dialogue.cold_review_mixed_mode_disabled_hint', { count: targetPaths.length });
    } else if (runningCount > 0) {
      startHintEl.textContent = t('dialogue.cold_review_running_count_hint', {
        count: targetPaths.length,
        running: runningCount,
        max: MAX_CONCURRENT_COLD_READ_PER_REPO,
      });
    } else {
      startHintEl.textContent = t('dialogue.cold_review_selected_count_hint', { count: targetPaths.length });
    }
    startBtn.title = startHintEl.textContent;
    if (!hasMixedModes && modes.size === 1 && modes.has('verify_only')) {
      startBtn.textContent = t('dialogue.start_review_verify_only');
    } else {
      startBtn.textContent = t('dialogue.start_history_cold_read_review');
    }
  };
  updateStartBtnState();

  const row = mk('div', null, 'st-graph-controls');
  row.append(
    mk('span', t('dialogue.default_review_host_formatstudiohostlabel_reviewslot_hostid_auto', { format_studio_host_label: formatStudioHostLabel(reviewSlot.hostId || 'auto') }), 'st-muted-xs'),
    startBtn,
    startHintEl,
  );
  body.append(sel, hostSelect, datalist, modelInput, modelsHint, row);
  fold.append(body);
  return fold;
}

export function renderCrossRepoInboxFold(doc, {
  state,
  dlg = null,
  curRepoId,
  writable,
  apiJson = null,
  apiPost,
  onToast,
  getComposerEl = null,
}) {
  const isLockedOrColleague = Boolean(
    state?.isReadOnlyConsumer
    || state?.repoAccessRole === 'colleague'
    || state?.navState?.entryRole === 'colleague'
    || state?.navState?.previewRole === 'colleague'
    || state?.navState?.consumerLockMode === 'locked_consumer',
  );
  if (isLockedOrColleague || !writable || typeof apiPost !== 'function') return null;
  const repos = Array.isArray(state?.repos) ? state.repos : [];
  if (repos.length === 0) return null;
  const { mk, badge, testBtn } = createDom(doc);
  const fold = mk('details', null, 'st-wb-subcard');
  fold.setAttribute('data-testid', 'cross-repo-inbox-fold');
  fold.setAttribute('data-preserve-key', 'cross-repo-inbox-fold');
  fold.append(mk('summary', t('dialogue.cross_repo_inbox_studio_upstream_repo')));

  const body = mk('div', null, 'st-focus-stack');
  const repoSel = mk('select', null, 'st-select');
  repoSel.setAttribute('data-testid', 'cross-repo-inbox-repo-select');
  for (const r of repos) {
    const rid = r.id || r.repoId;
    if (!rid) continue;
    const o = mk('option', rid === curRepoId ? t('dialogue.review_repo_option_current', { name: r.displayName || r.name || rid }) : String(r.displayName || r.name || rid));
    o.value = rid;
    if (rid === curRepoId) o.selected = true;
    repoSel.append(o);
  }
  const titleInp = mk('input', null, 'st-input');
  titleInp.type = 'text';
  titleInp.setAttribute('data-testid', 'cross-repo-inbox-title-input');
  titleInp.placeholder = t('dialogue.input_requirement_title_workbench_button_upstream');

  const bodyInp = mk('textarea', null, 'st-textarea');
  bodyInp.rows = 2;
  bodyInp.setAttribute('data-testid', 'cross-repo-inbox-body-input');
  bodyInp.placeholder = t('dialogue.description_public_auto_sensitive_intercept');

  const inboxListBox = mk('div', null, 'st-focus-stack');
  inboxListBox.setAttribute('data-testid', 'stage1-inbox-readonly-list');

  const inboxCache = (dlg && (dlg.stage1InboxByRepo ||= {})) || {};
  const inboxLoadState = (dlg && (dlg.stage1InboxLoadingByRepo ||= {})) || {};
  const inboxErrState = (dlg && (dlg.stage1InboxErrorByRepo ||= {})) || {};
  const inboxOpenState = (dlg && (dlg.crossRepoInboxFoldOpenByRepo ||= {})) || {};

  const paintReadonlyInboxList = () => {
    inboxListBox.replaceChildren();
    inboxListBox.append(mk('div', t('dialogue.stage1_inbox_readonly_heading'), 'st-muted-xs'));
    if (inboxLoadState[curRepoId]) {
      inboxListBox.append(mk('div', t('requirements.inbox_loading'), 'st-muted-xs'));
      return;
    }
    if (inboxErrState[curRepoId]) {
      inboxListBox.append(mk('div', inboxErrState[curRepoId], 'st-wb-inline-error'));
      return;
    }
    const cached = inboxCache[curRepoId];
    if (!cached) return;
    if (cached.missing) {
      inboxListBox.append(mk('div', t('requirements.inbox_missing'), 'st-muted-xs'));
      return;
    }
    const items = (Array.isArray(cached.items) ? cached.items : []).filter(it => isPendingInboxStatus(it?.status));
    if (items.length === 0) {
      inboxListBox.append(mk('div', t('requirements.inbox_empty_filtered'), 'st-muted-xs'));
      return;
    }
    for (const item of items.slice(0, 20)) {
      const displayId = getInboxDisplayId(item);
      const rawTitle = String(item?.title || '').trim() || t('requirements.inbox_untitled_item');
      const trunc = truncateInboxTitle(rawTitle, 72);
      const statusMeta = formatInboxStatusMeta(item?.status);
      const row = mk('div', null, 'list-row');
      row.setAttribute('data-testid', `stage1-inbox-item-${displayId || 'unknown'}`);
      if (displayId) row.setAttribute('data-idea-id', displayId);

      const left = mk('div', null, 'st-focus-stack');
      const titleEl = mk('strong', trunc.text, 'st-primary-title');
      titleEl.title = trunc.fullText;
      const meta = mk('div', null, 'st-graph-controls');
      if (displayId) {
        const idSpan = mk('span', displayId, 'st-muted-xs st-tabular');
        idSpan.setAttribute('data-idea-id', displayId);
        meta.append(idSpan);
      }
      meta.append(badge(statusMeta.label, statusMeta.tone));
      left.append(titleEl, meta);

      const bringBtn = testBtn(
        t('dialogue.stage1_inbox_bring_draft_btn'),
        `stage1-inbox-bring-draft-btn-${displayId || 'unknown'}`,
        'st-btn st-btn-xs',
        () => {
          const summaryText = String(item?.summary || '').trim();
          const draftPrompt = summaryText && summaryText !== rawTitle
            ? `${rawTitle}\n${summaryText}`.slice(0, 2000)
            : rawTitle.slice(0, 2000);
          if (dlg) {
            const curSid = dlg.activeSessionByRepo?.[curRepoId] ?? dlg.activeSessionId ?? null;
            setSessionDraftText(dlg, curRepoId, curSid, draftPrompt);
          }
          const compEl = typeof getComposerEl === 'function'
            ? getComposerEl()
            : doc?.querySelector?.('[data-testid="clean-acp-composer-input"]');
          if (compEl) {
            compEl.value = draftPrompt;
            compEl.focus?.({ preventScroll: true });
          }
          onToast?.(t('dialogue.stage1_inbox_brought_toast'), { tone: 'emerald' });
        },
      );
      bringBtn.setAttribute('data-auto-send', 'false');
      row.append(left, bringBtn);
      inboxListBox.append(row);
    }
  };

  const loadStage1Inbox = ({ force = false } = {}) => {
    if (typeof apiJson !== 'function' || inboxLoadState[curRepoId]) return;
    if (!force && inboxCache[curRepoId]) {
      paintReadonlyInboxList();
      return;
    }
    inboxLoadState[curRepoId] = true;
    inboxErrState[curRepoId] = null;
    if (fold.open) paintReadonlyInboxList();
    Promise.resolve(apiJson(`/api/studio/inbox/list?repo=${encodeURIComponent(curRepoId)}`, { cache: 'no-store' }))
      .then(res => {
        if (!res || res.ok === false) throw new Error(res?.error || 'inbox_load_failed');
        inboxCache[curRepoId] = {
          items: Array.isArray(res.items) ? res.items : [],
          missing: res.missing === true,
        };
      })
      .catch(err => {
        inboxErrState[curRepoId] = resolveServerMessage(err, 'requirements.inbox_load_failed');
      })
      .finally(() => {
        inboxLoadState[curRepoId] = false;
        if (fold.open) paintReadonlyInboxList();
      });
  };

  const submitBtn = testBtn(t('dialogue.repo_inbox'), 'cross-repo-inbox-submit-btn', 'st-btn st-btn-xs', async () => {
    const title = String(titleInp.value || '').trim();
    if (!title) {
      onToast?.(t('dialogue.inbox_item_title'), { tone: 'warn' });
      return;
    }
    try {
      const targetRepoId = repoSel.value || curRepoId;
      const res = await apiPost('/api/studio/inbox/add', {
        targetRepoId,
        title,
        body: String(bodyInp.value || '').trim(),
        tags: ['studio-feedback'],
        hitlConfirmed: true,
      });
      const rqState = state?._cleanShell?.requirements;
      if (rqState && targetRepoId) {
        rqState.inboxNeedsRefreshByRepo = rqState.inboxNeedsRefreshByRepo || {};
        rqState.inboxNeedsRefreshByRepo[targetRepoId] = true;
        if (rqState.inboxPanelOpenByRepo?.[targetRepoId]) {
          rqState.inboxRefreshByRepo?.[targetRepoId]?.({ force: true });
        }
      }
      if (targetRepoId === curRepoId && fold.open) {
        loadStage1Inbox({ force: true });
      }
      titleInp.value = '';
      bodyInp.value = '';
      onToast?.(t('dialogue.review_inbox_entry_created', { id: res.id || res.entryId || t('dialogue.review_inbox_entry_id_fallback') }), { tone: 'emerald' });
    } catch (err) {
      onToast?.(resolveServerMessage(err, 'dialogue.cross_repo_inbox_failed'), { tone: 'warn' });
    }
  });
  body.append(repoSel, titleInp, bodyInp, submitBtn, inboxListBox);
  bindDetailsToggle(fold, {
    getOpen: () => Boolean(inboxOpenState[curRepoId]),
    setOpen: openNow => {
      inboxOpenState[curRepoId] = openNow;
    },
    onOpen: () => {
      loadStage1Inbox({ force: !inboxCache[curRepoId] });
      paintReadonlyInboxList();
    },
    onClose: () => {
      inboxListBox.replaceChildren();
    },
  });
  fold.append(body);
  return fold;
}
