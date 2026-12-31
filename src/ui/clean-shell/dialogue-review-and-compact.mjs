// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// Stage 1 对话分层模型绑定解析、上下文压缩续聊、审阅结论带回主会话与零历史冷读审阅/归档卡片。

import { t, getLocale, resolveServerMessage } from '../../i18n.mjs';
import { bindDetailsToggle, computeActiveReviewGateState, createDom } from './shared-dom.mjs';
import {
  bumpDialogueEpoch,
  clearPendingStreamOverwriteAuthorizations,
  clearSendingPendingWindow,
} from './dialogue-mod-composer-keys.mjs';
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
  backfillColdReviewMetaFromSession,
  clearArchivedReviewReceipt,
  extractReceiptBlockFromText,
  findPendingColdReviewReceiptTurns,
  focusStage2ArchivePanelButton,
  hydrateCompletedColdReviewSessionsForStage2,
  recordArchivedReviewReceipt,
  renderReviewReceiptArchiveCard,
  renderStage2PanelReceiptArchiveCards,
  resolveArchivedReviewReceipt,
  resolveTurnKeysForArchive,
} from './stage2-receipt-archive.mjs';

export {
  MAX_STAGE1_INBOX_ITEMS,
  renderCrossRepoInboxFold,
} from './stage1-inbox-fold.mjs';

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
            bumpDialogueEpoch(dlg, 'switch_session');
            clearSendingPendingWindow(dlg);
            clearPendingStreamOverwriteAuthorizations(dlg);
            try { dlg.stopStreamTicker?.(); } catch {}
            dlg.streamingActive = false;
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
        bumpDialogueEpoch(dlg, 'switch_session');
        clearSendingPendingWindow(dlg);
        clearPendingStreamOverwriteAuthorizations(dlg);
        try { dlg.stopStreamTicker?.(); } catch {}
        dlg.streamingActive = false;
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
const MAX_ROUND_STATES_QUERY_CHUNK = 60;
const RECOMMENDED_COLD_REVIEW_BATCH = 3;

export async function fetchColdReviewRoundStatesChunked(paths = [], {
  repoId = '',
  fetchImpl = globalThis.fetch,
  locale = getLocale(),
  chunkSize = MAX_ROUND_STATES_QUERY_CHUNK,
} = {}) {
  const cleanPaths = [...new Set((Array.isArray(paths) ? paths : []).map(p => String(p || '').trim()).filter(Boolean))];
  if (cleanPaths.length === 0 || typeof fetchImpl !== 'function') return null;
  const safeChunk = Math.max(1, Math.min(100, Number(chunkSize) || MAX_ROUND_STATES_QUERY_CHUNK));
  const chunks = [];
  for (let i = 0; i < cleanPaths.length; i += safeChunk) {
    chunks.push(cleanPaths.slice(i, i + safeChunk));
  }
  const responses = await Promise.all(chunks.map(chunk => {
    const qs = new URLSearchParams();
    if (repoId) qs.set('repo', repoId);
    for (const p of chunk) qs.append('path', p);
    return Promise.resolve(fetchImpl(`/api/studio/reviews/round-states?${qs.toString()}`, {
      headers: { 'X-Studio-Locale': locale },
    })).then(r => (r && r.ok ? r.json() : null)).catch(() => null);
  }));
  const merged = {};
  let anyOk = false;
  for (const data of responses) {
    if (data?.ok && data.statesByPath && typeof data.statesByPath === 'object') {
      anyOk = true;
      Object.assign(merged, data.statesByPath);
    }
  }
  return anyOk ? merged : null;
}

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
  apiJson = null,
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
    fetchColdReviewRoundStatesChunked(missingPaths, { repoId: curRepoId })
      .then(statesByPath => {
        if (statesByPath && typeof statesByPath === 'object') {
          dlg.coldReviewRoundStatesByRepo[curRepoId] = statesByPath;
          const curSel = Array.isArray(dlg.coldReviewBatchByRepo[curRepoId]) ? dlg.coldReviewBatchByRepo[curRepoId] : [];
          const modesInCur = new Set(curSel.map(p => resolveDocReviewMode(statesByPath, p)));
          if (modesInCur.size > 1) {
            const fullGroup = missingPaths.filter(p => resolveDocReviewMode(statesByPath, p) === 'full_cold_read');
            const verifyGroup = missingPaths.filter(p => resolveDocReviewMode(statesByPath, p) === 'verify_only');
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
  dlg.coldReviewFocusByRepo = dlg.coldReviewFocusByRepo || {};
  const focusInput = mk('input', null, 'st-input');
  focusInput.type = 'text';
  focusInput.maxLength = 600;
  focusInput.setAttribute('data-testid', 'cold-review-focus-input');
  focusInput.placeholder = t('requirements.optional_supplement_batch_scope_status_error_places_api_boundary');
  focusInput.title = focusInput.placeholder;
  focusInput.value = String(dlg.coldReviewFocusByRepo[curRepoId] || '');
  focusInput.addEventListener('input', () => {
    dlg.coldReviewFocusByRepo[curRepoId] = String(focusInput.value || '').slice(0, 600);
  });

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
        const cleanFocus = String(focusInput.value || dlg.coldReviewFocusByRepo[curRepoId] || '')
          .replace(/[\u0000-\u001f\u007f]+/g, ' ')
          .trim()
          .slice(0, 600);
        const prep = await apiPost('/api/studio/reviews/start-cold-review', {
          repo: curRepoId,
          targetPaths,
          reviewerHostId: revHost,
          reviewerModelId: revModel,
          ...(cleanFocus ? { reviewFocus: cleanFocus } : {}),
        });
        if (!prep?.ok) {
          onToast?.(resolveServerMessage(prep, 'dialogue.cold_read_review_failed'), { tone: 'warn' });
          return;
        }
        onToast?.(t('dialogue.cold_review_started_toast', { count: targetPaths.length }), { tone: 'indigo' });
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
          apiJson: apiJson || opts?.apiJson || null,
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
  body.append(sel, hostSelect, datalist, modelInput, modelsHint, focusInput, row);
  fold.append(body);
  return fold;
}
