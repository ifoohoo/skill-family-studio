// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// Stage 1 对话分层模型绑定解析、上下文压缩续聊、审阅结论带回主会话与零历史冷读审阅/归档卡片。

import { t, formatList, getLocale, resolveServerMessage } from '../../i18n.mjs';
import { computeActiveReviewGateState, createDom } from './shared-dom.mjs';
import { renderExternalAuthorAttestationForm, resolveReviewerModelLineage } from './dialogue-review-attestation.mjs';
import { normalizeReviewHostId, renderColdReviewHostControls } from './dialogue-review-host-models.mjs';
import { evaluatePartialArchiveEligibility } from './review-partial-archive-rules.mjs';
import {
  extractErrorCodeAndStatus,
  formatStudioHostLabel,
  hydrateSessionTurnsFromPayload,
  resolveEnvData,
} from './state-and-tree.mjs';

export function resolveBoundModelForTier(state, tier, fallbackHostId = 'auto') {
  const mb = state?.navState?.modelBindings || null;
  const key = tier === 'review' ? 'review' : (tier === 'exec' ? 'exec' : 'explore');
  const slot = mb && typeof mb[key] === 'object' ? mb[key] : null;
  return {
    hostId: (slot?.hostId && slot.hostId !== 'auto') ? slot.hostId : fallbackHostId,
    modelId: (typeof slot?.modelId === 'string' && slot.modelId.trim()) ? slot.modelId.trim() : null,
  };
}

export function extractReceiptBlockFromText(text) {
  const raw = String(text || '');
  const m = /```studio-review-receipt\s*\r?\n([\s\S]*?)\r?\n```/i.exec(raw);
  if (!m) return null;
  try {
    const parsed = JSON.parse(m[1].trim());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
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
  for (const rel of eligiblePaths) {
    const o = mk('option', missingSet.has(rel) ? t('dialogue.receipt_rel', { rel: rel }) : rel);
    o.value = rel;
    if (dlg.coldReviewTargetPath === rel) o.selected = true;
    sel.append(o);
  }
  sel.addEventListener('change', () => {
    dlg.coldReviewTargetPath = sel.value;
  });

  const hostControls = renderColdReviewHostControls(doc, {
    state,
    dlg,
    envData: envDataNow,
    curRepoId,
    reviewSlot,
  });
  const { hostSelect, modelInput, datalist, modelsHint } = hostControls;

  const startBtn = testBtn(
    t('dialogue.start_history_cold_read_review'),
    'session-start-cold-review-btn',
    'st-btn st-btn-xs',
    async () => {
      const extraSingle = String(sel.value || dlg.coldReviewTargetPath || '').trim();
      const targetSet = new Set(selectedSet);
      if (extraSingle && targetSet.size < MAX_COLD_REVIEW_BATCH) {
        targetSet.add(extraSingle);
      } else if (targetSet.size === 0 && extraSingle) {
        targetSet.add(extraSingle);
      }
      const targetPaths = [...targetSet].slice(0, MAX_COLD_REVIEW_BATCH);
      if (targetPaths.length === 0) {
        onToast?.(t('dialogue.select_1_independent_review_file'), { tone: 'warn' });
        return;
      }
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
        // 关闭当前前台流（后台继续运行），开辟全新零历史审阅会话
        dlg.streamSeq = (Number(dlg.streamSeq) || 0) + 1;
        if (dlg.eventSource) { try { dlg.eventSource.close(); } catch {} dlg.eventSource = null; }
        dlg.streamingActive = false;
        dlg.activeSessionId = null;
        dlg.activeSessionByRepo[curRepoId] = null;
        dlg.turnsByRepo[curRepoId] = [];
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
        dlg.pendingColdReviewMeta = {
          repoId: curRepoId,
          targetSnapshots: prep.targetSnapshots || [],
          reviewerHostId: revHost,
          reviewerModelId: revModel || null,
          reviewMode: prep.reviewMode || 'full_cold_read',
          coldReadRound: prep.coldReadRound || 1,
          slug: batchSlug,
        };
        dlg.activeSessionMetaByRepo[curRepoId] = {
          sessionId: null,
          hostId: revHost,
          modelId: revModel || null,
          role: 'review',
          title: sessionTitle,
        };
        await dlg._triggerDialogueSend?.(prep.prompt, {
          dispatchTier: 'think',
          toolProfile: 'readonly',
          hostId: revHost,
          modelId: revModel,
          role: 'review',
          title: sessionTitle,
          reviewTargets: targetPaths,
          coldReviewTargetPaths: targetPaths,
        });
      } catch (err) {
        onToast?.(resolveServerMessage(err, 'dialogue.start_cold_read_independent_review_failed'), { tone: 'warn' });
      }
    },
  );
  startBtn.setAttribute('data-dispatch', 'think');
  updateStartBtnState = (hasMixedModes, selectedModes) => {
    startBtn.disabled = Boolean(hasMixedModes);
    if (!hasMixedModes && selectedModes && selectedModes.size === 1 && selectedModes.has('verify_only')) {
      startBtn.textContent = t('dialogue.start_review_verify_only');
    } else {
      startBtn.textContent = t('dialogue.start_history_cold_read_review');
    }
  };
  {
    const initModes = new Set([...selectedSet].map(p => resolveDocReviewMode(roundStatesCache, p)));
    updateStartBtnState(initModes.size > 1, initModes);
  }

  const row = mk('div', null, 'st-graph-controls');
  row.append(
    mk('span', t('dialogue.default_review_host_formatstudiohostlabel_reviewslot_hostid_auto', { format_studio_host_label: formatStudioHostLabel(reviewSlot.hostId || 'auto') }), 'st-muted-xs'),
    startBtn,
  );
  body.append(sel, hostSelect, datalist, modelInput, modelsHint, row);
  fold.append(body);
  return fold;
}

export function renderReviewReceiptArchiveCard(doc, {
  state,
  dlg,
  curRepoId,
  writable,
  activeMeta,
  apiPost,
  onToast,
  opts,
  rerenderDialogue,
}, turn) {
  if (!writable || state?.isReadOnlyConsumer || state?.repoAccessRole === 'colleague' || state?.navState?.consumerLockMode === 'locked_consumer') {
    return null;
  }
  if (!turn || turn.role !== 'assistant' || turn.isStreaming) return null;
  const receipt = extractReceiptBlockFromText(turn.text);
  if (!receipt) return null;
  const { mk, badge, testBtn } = createDom(doc);
  const card = mk('div', null, 'st-wb-subcard st-focus-stack');
  card.setAttribute('data-testid', 'review-receipt-archive-card');
  const verdict = String(receipt.verdict || 'REVISE').toUpperCase();
  const tone = verdict === 'PASS' ? 'emerald' : (verdict === 'FAIL' ? 'rose' : 'amber');
  const sessionIdForCard = String(
    turn.serverSessionId
    || dlg.activeSessionId
    || dlg.activeSessionByRepo?.[curRepoId]
    || activeMeta?.sessionId
    || '',
  ).trim();
  const metaForCold = activeMeta?.coldReviewMeta
    ? activeMeta
    : (dlg.activeSessionMetaByRepo?.[curRepoId]?.coldReviewMeta ? dlg.activeSessionMetaByRepo[curRepoId] : null);
  const activeColdMeta = metaForCold?.coldReviewMeta && Array.isArray(metaForCold.coldReviewMeta.targetSnapshots)
    ? {
        repoId: curRepoId,
        targetSnapshots: metaForCold.coldReviewMeta.targetSnapshots,
        reviewMode: metaForCold.coldReviewMeta.reviewMode || 'full_cold_read',
        reviewerHostId: metaForCold?.hostId || null,
        reviewerModelId: metaForCold?.modelId || null,
        slug: null,
      }
    : null;
  const pendingMeta = dlg.coldReviewMetaBySessionId?.[sessionIdForCard]
    || activeColdMeta
    || (dlg.pendingColdReviewMeta?.repoId === curRepoId ? dlg.pendingColdReviewMeta : null);
  const targetSnaps = Array.isArray(pendingMeta?.targetSnapshots) ? pendingMeta.targetSnapshots : [];
  const elig = targetSnaps.length > 0
    ? evaluatePartialArchiveEligibility({ receiptPayload: receipt, targetSnapshots: targetSnaps })
    : null;
  const reviewerHostId = turn.hostId || pendingMeta?.reviewerHostId || activeMeta?.hostId || 'antigravity';
  const reviewerModelId = turn.modelId || pendingMeta?.reviewerModelId || activeMeta?.modelId || null;
  const reviewerLineage = resolveReviewerModelLineage(reviewerHostId, reviewerModelId);

  const head = mk('div', null, 'st-focus-card-head');
  const modeSuffix = (pendingMeta?.reviewMode || activeMeta?.coldReviewMeta?.reviewMode) === 'verify_only' ? t('dialogue.x_4_round_review') : '';
  head.append(
    mk('strong', t('dialogue.structured_review_conclusion_receipt_modesuffix', { mode_suffix: modeSuffix })),
    badge(verdict, tone, { withDot: true }),
  );
  card.append(head);
  if (receipt.summary) {
    card.append(mk('div', String(receipt.summary).slice(0, 300), 'st-muted-xs'));
  }

  if (elig && elig.canPartialArchive) {
    const splitBox = mk('div', null, 'st-focus-stack');
    splitBox.setAttribute('data-testid', 'review-partial-archive-breakdown');
    splitBox.append(
      mk('div', t('dialogue.approved_row_archive_elig_passedpaths_length_doc_count_elig_passedpaths_map_formatshortfilename_join', { length: elig.passedPaths.length, map: formatList(elig.passedPaths.map(formatShortFileName)) }), 'st-muted-xs'),
      mk('div', t('dialogue.revision_continue_elig_deferredpaths_length_doc_count_elig_deferredpaths_map_formatshortfilename_join', { length: elig.deferredPaths.length, map: formatList(elig.deferredPaths.map(formatShortFileName)) }), 'st-muted-xs'),
    );
    card.append(splitBox);
  }

  const archivedInfo = dlg.archivedReceiptByTurnId?.[turn.id] || null;
  if (archivedInfo) {
    const resBox = mk('div', null, 'st-focus-stack');
    resBox.setAttribute('data-testid', 'review-receipt-archived-result');
    if (archivedInfo.isError) {
      resBox.append(mk('div', archivedInfo.message, 'st-wb-inline-error'));
    } else {
      const headRow = mk('div', null, 'st-graph-controls');
      const statusLabel = String(archivedInfo.independenceStatus || (archivedInfo.independent ? 'heterogeneous_verified' : 'same_family_self_review'));
      const statusBadge = badge(statusLabel, archivedInfo.independent ? 'emerald' : 'amber', { withDot: true });
      statusBadge.setAttribute('data-testid', 'review-archived-independence-badge');
      headRow.append(mk('strong', t('dialogue.review_receipt_archived_title')), statusBadge);
      resBox.append(
        headRow,
        mk(
          'div',
          archivedInfo.partialCount
            ? t('dialogue.row_archive_archivedinfo_partialcount_doc_count_approved_doc_receipt_status_archivedinfo_independencestatus_remaining', { partial_count: archivedInfo.partialCount, independence_status: statusLabel })
            : t('dialogue.archived_independent_review_receipt_status_archivedinfo_independencestatus', { independence_status: statusLabel }),
          'st-muted-xs',
        ),
      );
      if (archivedInfo.relPath) {
        const pathEl = mk('div', t('dialogue.archived_receipt_file_relpath', { rel_path: archivedInfo.relPath }), 'st-muted-xs st-tabular');
        pathEl.setAttribute('data-testid', 'review-archived-relpath');
        resBox.append(pathEl);
      }
    }
    card.append(resBox);
  }

  if (typeof apiPost === 'function' && (!archivedInfo || archivedInfo.isError)) {
    const runArchiveCall = async ({
      partialOnly = false,
      expectedPaths = null,
      externalAuthorAttestation = null,
    } = {}) => {
      try {
        const explicitSlug = typeof pendingMeta?.slug === 'string' && pendingMeta.slug.trim()
          ? pendingMeta.slug.trim()
          : null;
        const slugToUse = partialOnly && explicitSlug
          ? `${explicitSlug}-partial-${Date.now().toString(36).slice(-4)}`.slice(0, 80)
          : explicitSlug;
        const res = await apiPost('/api/studio/reviews/archive-receipt', {
          repo: curRepoId,
          ...(slugToUse ? { slug: slugToUse } : {}),
          ...(sessionIdForCard ? { sessionId: sessionIdForCard } : {}),
          ...(targetSnaps.length > 0 ? { targetSnapshots: targetSnaps } : {}),
          reviewerHostId,
          reviewerModelId,
          sessionReadOnlyVerified: turn.dispatchTier !== 'exec',
          sessionZeroWriteVerified: !turn.txnId && !(Array.isArray(turn.changes) && turn.changes.length > 0),
          receiptPayload: receipt,
          partialPassedOnly: partialOnly,
          ...(partialOnly && Array.isArray(expectedPaths) ? { expectedPassedPaths: expectedPaths } : {}),
          ...(externalAuthorAttestation ? { externalAuthorAttestation } : {}),
          hitlConfirmed: true,
        });
        if (dlg.attestationDraftByTurnId) {
          delete dlg.attestationDraftByTurnId[turn.id];
        }
        dlg.archivedReceiptByTurnId = dlg.archivedReceiptByTurnId || {};
        dlg.archivedReceiptByTurnId[turn.id] = {
          isError: false,
          needsAttestation: false,
          relPath: res.relPath,
          independent: res.independent,
          independenceStatus: res.independenceStatus,
          partialCount: res.partialArchive?.archivedTargetCount || null,
        };
        if (dlg.coldReviewRoundStatesKeyByRepo) {
          delete dlg.coldReviewRoundStatesKeyByRepo[curRepoId];
        }
        onToast?.(
          res.independent
            ? (partialOnly
              ? t('dialogue.row_archive_res_partialarchive_archivedtargetcount_expectedpaths_length_1_doc_count_approved_doc_receipt', { archived_target_count: res.partialArchive?.archivedTargetCount || expectedPaths?.length || 1 })
              : t('dialogue.verify_heterogeneous_model_hash_review_receipt_archive_success'))
            : t('dialogue.record_review_receipt_model_independent_review'),
          { tone: res.independent ? 'emerald' : 'amber' },
        );
        rerenderDialogue?.();
        void Promise.resolve()
          .then(() => opts.onRefreshEnvAndRail?.())
          .catch(() => {});
        return;
      } catch (err) {
        const { code } = extractErrorCodeAndStatus(err);
        dlg.archivedReceiptByTurnId = dlg.archivedReceiptByTurnId || {};
        if (code === 'EXTERNAL_AUTHOR_ATTESTATION_REQUIRED') {
          const wasNeedsAtt = Boolean(dlg.archivedReceiptByTurnId[turn.id]?.needsAttestation);
          if (!wasNeedsAtt && dlg.attestationDraftByTurnId) {
            delete dlg.attestationDraftByTurnId[turn.id];
          }
          const safeExpectedPaths = Array.isArray(expectedPaths) ? [...expectedPaths] : null;
          const pendingIntent = {
            partialOnly: Boolean(partialOnly),
            expectedPaths: safeExpectedPaths,
          };
          dlg.archivedReceiptByTurnId[turn.id] = {
            isError: true,
            needsAttestation: true,
            partialOnly: pendingIntent.partialOnly,
            expectedPaths: safeExpectedPaths,
            pendingIntent,
            message: resolveServerMessage(err, 'dialogue.current_support_repo_file_none_l2_model_write_record_human_author_archive'),
          };
        } else {
          dlg.archivedReceiptByTurnId[turn.id] = {
            isError: true,
            needsAttestation: false,
            message: code === 'ARTIFACT_DRIFTED_SINCE_REVIEW'
              ? t('dialogue.file_review_file_changed_archive_cold_read_review')
              : (resolveServerMessage(err, 'dialogue.archive_review_receipt_failed')),
          };
        }
        onToast?.(dlg.archivedReceiptByTurnId[turn.id].message, { tone: 'warn' });
      }
      rerenderDialogue?.();
    };

    if (archivedInfo?.needsAttestation) {
      const pendingIntent = archivedInfo.pendingIntent || {
        partialOnly: Boolean(archivedInfo.partialOnly),
        expectedPaths: Array.isArray(archivedInfo.expectedPaths) ? archivedInfo.expectedPaths : null,
      };
      const attForm = renderExternalAuthorAttestationForm({
        mk,
        dlg,
        turnId: turn.id,
        pendingIntent,
        reviewerHostId,
        reviewerModelId,
        reviewerLineage,
        onSubmitAttestation: async (attestationPayload) => {
          await runArchiveCall({
            partialOnly: Boolean(pendingIntent.partialOnly),
            expectedPaths: Array.isArray(pendingIntent.expectedPaths) ? pendingIntent.expectedPaths : null,
            externalAuthorAttestation: attestationPayload,
          });
        },
        onCancel: () => {
          if (dlg.archivedReceiptByTurnId) delete dlg.archivedReceiptByTurnId[turn.id];
          if (dlg.attestationDraftByTurnId) delete dlg.attestationDraftByTurnId[turn.id];
          rerenderDialogue?.();
        },
      });
      if (attForm) card.append(attForm);
    } else {
      const btnRow = mk('div', null, 'st-graph-controls');
      if (elig && elig.canPartialArchive) {
        const partialBtn = testBtn(
          t('dialogue.archive_approved_elig_passedpaths_length_doc_count_receipt_review_json', { length: elig.passedPaths.length }),
          'review-archive-partial-btn',
          'st-btn st-btn-emerald st-btn-xs',
          () => runArchiveCall({ partialOnly: true, expectedPaths: elig.passedPaths }),
        );
        btnRow.append(partialBtn);
      }

      const fullBtnLabel = verdict === 'PASS'
        ? t('dialogue.confirm_archive_review_receipt_review_json')
        : t('dialogue.record_batch_review_json');
      const fullBtnClass = verdict === 'PASS'
        ? 'st-btn st-btn-emerald st-btn-xs'
        : 'st-btn st-btn-xs';
      const archiveBtn = testBtn(
        fullBtnLabel,
        'review-archive-receipt-btn',
        fullBtnClass,
        () => runArchiveCall({ partialOnly: false }),
      );
      btnRow.append(archiveBtn);
      card.append(btnRow);
    }
  }
  return card;
}

export function renderCrossRepoInboxFold(doc, {
  state,
  curRepoId,
  writable,
  apiPost,
  onToast,
}) {
  if (!writable || typeof apiPost !== 'function') return null;
  const repos = Array.isArray(state?.repos) ? state.repos : [];
  if (repos.length === 0) return null;
  const { mk, testBtn } = createDom(doc);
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

  const submitBtn = testBtn(t('dialogue.repo_inbox'), 'cross-repo-inbox-submit-btn', 'st-btn st-btn-xs', async () => {
    const title = String(titleInp.value || '').trim();
    if (!title) {
      onToast?.(t('dialogue.inbox_item_title'), { tone: 'warn' });
      return;
    }
    try {
      const res = await apiPost('/api/studio/inbox/add', {
        targetRepoId: repoSel.value || curRepoId,
        title,
        body: String(bodyInp.value || '').trim(),
        tags: ['studio-feedback'],
        hitlConfirmed: true,
      });
      titleInp.value = '';
      bodyInp.value = '';
      onToast?.(t('dialogue.review_inbox_entry_created', { id: res.id || res.entryId || t('dialogue.review_inbox_entry_id_fallback') }), { tone: 'emerald' });
    } catch (err) {
      onToast?.(resolveServerMessage(err, 'dialogue.cross_repo_inbox_failed'), { tone: 'warn' });
    }
  });
  body.append(repoSel, titleInp, bodyInp, submitBtn);
  fold.append(body);
  return fold;
}
