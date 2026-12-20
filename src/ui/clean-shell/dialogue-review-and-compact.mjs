// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// Stage 1 对话分层模型绑定解析、上下文压缩续聊、审阅结论带回主会话与零历史冷读审阅/归档卡片。

import { computeActiveReviewGateState, createDom } from './shared-dom.mjs';
import { renderExternalAuthorAttestationForm } from './dialogue-review-attestation.mjs';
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
      '压缩续聊',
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
            newTitle: `压缩续聊：${String(anchorTitleLabel || '会话').slice(0, 24)}`,
            anchor: activeMeta.anchor || undefined,
          });
          if (forked?.sessionId) {
            dlg.activeSessionId = forked.sessionId;
            dlg.activeSessionByRepo[curRepoId] = forked.sessionId;
            dlg.activeSessionMetaByRepo[curRepoId] = forked.session || {
              ...activeMeta,
              sessionId: forked.sessionId,
              title: `压缩续聊：${anchorTitleLabel}`,
            };
            dlg.turnsByRepo[curRepoId] = forked.session
              ? hydrateSessionTurnsFromPayload(forked.session)
              : [];
          }
          opts.onSessionsChanged?.();
          onToast?.('已按前序摘要派生轻量化续聊会话，原会话记录保持不可变', { tone: 'emerald' });
          rerenderDialogue();
        } catch (err) {
          onToast?.(err?.message || '压缩续聊失败', { tone: 'warn' });
        }
      },
      isCurrentStreaming,
    );
    compactBtn.title = '保留核心前序摘要并开启轻量新会话，释放长对话上下文压力';
    buttons.push(compactBtn);
  }

  const isSideRole = activeMeta?.role === 'review' || activeMeta?.role === 'explore';
  const lastAssistant = [...turns].reverse().find(t => t && t.role === 'assistant' && !t.isStreaming && String(t.text || '').trim());
  if (writable && isSideRole && lastAssistant && activeMeta?.parentSessionId) {
    const carryBtn = testBtn(
      '结论带回主会话',
      'session-bring-back-btn',
      'st-btn st-btn-xs',
      async () => {
        const snippet = String(lastAssistant.text || '').trim().slice(0, 800);
        const targetSid = activeMeta.parentSessionId;
        dlg.composerText = `【来自${activeMeta.role === 'review' ? '独立审阅' : '探索'}会话结论】\n${snippet}\n\n请基于上述结论继续推进本轮修订：`;
        dlg.activeSessionId = targetSid;
        dlg.activeSessionByRepo[curRepoId] = targetSid;
        onToast?.('已将本会话核心结论预填回主会话输入框', { tone: 'emerald' });
        rerenderDialogue();
      },
      isCurrentStreaming,
    );
    carryBtn.title = '将当前会话最新结论带回父主会话输入框，无需跨窗复制';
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
  if (!st) return '第 1/3 轮 | 全量冷读';
  if (st.reviewMode === 'verify_only') {
    const k = Number(st.priorBlockingCount) || 0;
    return `第 ${st.nextRound} 轮 | 定点复核（待核销 ${k} 项）`;
  }
  return `第 ${st.nextRound}/${st.maxFullColdReadRounds || 3} 轮 | 全量冷读`;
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
      ? `发起零历史冷读异构审阅（尚缺 ${missingPaths.length} 篇收据，支持批量归档 .review.json）`
      : '发起零历史冷读异构审阅（归档 .review.json 收据）',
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
    Promise.resolve(globalThis.fetch(`/api/studio/reviews/round-states?${qs.toString()}`))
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
      ? `尚缺异构独立审阅收据（已选 ${selectedSet.size}/${missingPaths.length} 篇，单批最多 ${MAX_COLD_REVIEW_BATCH} 份，超出请分批发起）：`
      : `尚缺异构独立审阅收据（已预选 ${selectedSet.size}/${missingPaths.length} 篇，可批量一次冷读并按文件部分归档）：`;
    const hintEl = mk('div', hintText, 'st-muted-xs');
    hintEl.setAttribute('data-testid', 'cold-review-batch-hint');
    batchBox.append(hintEl);

    const recommendBar = mk('div', null, 'st-graph-controls');
    recommendBar.setAttribute('data-testid', 'cold-review-batch-recommend-bar');
    const recommendMsg = mk('span', `当前已选超过 ${RECOMMENDED_COLD_REVIEW_BATCH} 篇，建议单批 <= ${RECOMMENDED_COLD_REVIEW_BATCH} 篇分批归档，避免单篇微瑕拖累整批重审`, 'st-muted-xs');
    const checkInputs = [];
    let syncCap = () => {};
    const top3Btn = testBtn(
      `仅选前 ${RECOMMENDED_COLD_REVIEW_BATCH} 篇`,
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

    const mixedWarnEl = mk('div', '检测到同时勾选了「全量冷读（第 1 至 3 轮）」与「定点复核（第 4 轮起）」文档，服务端禁止跨模式混批，请拆分为同模式两批发起。', 'st-wb-inline-error');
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
        ? `尚缺异构独立审阅收据（已选 ${selectedSet.size}/${missingPaths.length} 篇，单批最多 ${MAX_COLD_REVIEW_BATCH} 份，超出请分批发起）：`
        : `尚缺异构独立审阅收据（已选 ${selectedSet.size}/${missingPaths.length} 篇，可批量一次冷读并按文件部分归档）：`;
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
            onToast?.(`单批最多同时审阅 ${MAX_COLD_REVIEW_BATCH} 份，超出请分批发起`, { tone: 'warn' });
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
  const defOpt = mk('option', eligiblePaths.length > 0 ? '附加或单选目标文件（全部可选）…' : '当前目录暂未检出可选文本文件');
  defOpt.value = '';
  sel.append(defOpt);
  for (const rel of eligiblePaths) {
    const o = mk('option', missingSet.has(rel) ? `[缺收据] ${rel}` : rel);
    o.value = rel;
    if (dlg.coldReviewTargetPath === rel) o.selected = true;
    sel.append(o);
  }
  sel.addEventListener('change', () => {
    dlg.coldReviewTargetPath = sel.value;
  });

  const modelInput = mk('input', null, 'st-input');
  modelInput.type = 'text';
  modelInput.setAttribute('data-testid', 'cold-review-model-input');
  modelInput.placeholder = '审阅模型标识（留空按分层配置）';
  modelInput.value = dlg.coldReviewModelOverride ?? (reviewSlot.modelId || '');
  modelInput.addEventListener('input', () => {
    dlg.coldReviewModelOverride = modelInput.value;
  });

  const startBtn = testBtn(
    '启动零历史冷读审阅',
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
        onToast?.('请先勾选或选择至少 1 份待独立审阅的目标文件', { tone: 'warn' });
        return;
      }
      try {
        const revModel = String(modelInput.value || reviewSlot.modelId || '').trim() || undefined;
        let revHost = reviewSlot.hostId || 'antigravity';
        if (revHost === 'auto' && revModel) {
          revHost = 'antigravity';
        }
        const prep = await apiPost('/api/studio/reviews/start-cold-review', {
          repo: curRepoId,
          targetPaths,
          reviewerHostId: revHost,
          reviewerModelId: revModel,
        });
        if (!prep?.ok) {
          onToast?.(prep?.error || '准备冷读审阅快照失败', { tone: 'warn' });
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
            ? `定点复核：${formatShortFileName(targetPaths[0])}`
            : `批量定点复核（${targetPaths.length} 份文档）`)
          : (targetPaths.length === 1
            ? `冷读审阅：${formatShortFileName(targetPaths[0])}`
            : `批量冷读审阅（${targetPaths.length} 份文档）`);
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
        });
      } catch (err) {
        onToast?.(err?.message || '启动冷读独立审阅失败', { tone: 'warn' });
      }
    },
  );
  startBtn.setAttribute('data-dispatch', 'think');
  updateStartBtnState = (hasMixedModes, selectedModes) => {
    startBtn.disabled = Boolean(hasMixedModes);
    if (!hasMixedModes && selectedModes && selectedModes.size === 1 && selectedModes.has('verify_only')) {
      startBtn.textContent = '启动定点复核（verify_only）';
    } else {
      startBtn.textContent = '启动零历史冷读审阅';
    }
  };
  {
    const initModes = new Set([...selectedSet].map(p => resolveDocReviewMode(roundStatesCache, p)));
    updateStartBtnState(initModes.size > 1, initModes);
  }

  const row = mk('div', null, 'st-graph-controls');
  row.append(
    mk('span', `默认审阅宿主：${formatStudioHostLabel(reviewSlot.hostId || 'auto')}`, 'st-muted-xs'),
    startBtn,
  );
  body.append(sel, modelInput, row);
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
  const pendingMeta = dlg.coldReviewMetaBySessionId?.[turn.serverSessionId || dlg.activeSessionId || '']
    || (dlg.pendingColdReviewMeta?.repoId === curRepoId ? dlg.pendingColdReviewMeta : null);
  const targetSnaps = Array.isArray(pendingMeta?.targetSnapshots) ? pendingMeta.targetSnapshots : [];
  const elig = targetSnaps.length > 0
    ? evaluatePartialArchiveEligibility({ receiptPayload: receipt, targetSnapshots: targetSnaps })
    : null;

  const head = mk('div', null, 'st-focus-card-head');
  const modeSuffix = pendingMeta?.reviewMode === 'verify_only' ? '（第 4+ 轮定点复核）' : '';
  head.append(
    mk('strong', `检测到结构化审阅结论收据${modeSuffix}`),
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
      mk('div', `已通过可先行归档（${elig.passedPaths.length} 篇）：${elig.passedPaths.map(formatShortFileName).join('、')}`, 'st-muted-xs'),
      mk('div', `待修订继续复审（${elig.deferredPaths.length} 篇）：${elig.deferredPaths.map(formatShortFileName).join('、')}`, 'st-muted-xs'),
    );
    card.append(splitBox);
  }

  const archivedInfo = dlg.archivedReceiptByTurnId?.[turn.id] || null;
  if (archivedInfo) {
    card.append(mk(
      'div',
      archivedInfo.isError
        ? archivedInfo.message
        : (archivedInfo.partialCount
          ? `已先行归档 ${archivedInfo.partialCount} 篇已通过文档的正式收据（状态：${archivedInfo.independenceStatus}），剩余文档可聚焦修订后单点复审`
          : `已归档独立审阅收据（状态：${archivedInfo.independenceStatus}）`),
      archivedInfo.isError ? 'st-wb-inline-error' : 'st-muted-xs',
    ));
  }

  if (typeof apiPost === 'function' && (!archivedInfo || archivedInfo.isError)) {
    const runArchiveCall = async ({
      partialOnly = false,
      expectedPaths = null,
      externalAuthorAttestation = null,
    } = {}) => {
      try {
        const baseSlug = pendingMeta?.slug || 'independent-review';
        const slugToUse = partialOnly
          ? `${baseSlug}-partial-${Date.now().toString(36).slice(-4)}`.slice(0, 80)
          : baseSlug;
        const res = await apiPost('/api/studio/reviews/archive-receipt', {
          repo: curRepoId,
          slug: slugToUse,
          targetSnapshots: targetSnaps,
          reviewerHostId: turn.hostId || pendingMeta?.reviewerHostId || activeMeta?.hostId || 'antigravity',
          reviewerModelId: turn.modelId || pendingMeta?.reviewerModelId || activeMeta?.modelId || null,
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
        await opts.onRefreshEnvAndRail?.();
        onToast?.(
          res.independent
            ? (partialOnly
              ? `已先行归档 ${res.partialArchive?.archivedTargetCount || expectedPaths?.length || 1} 篇已通过文档的正式收据`
              : '已验证异构模型与双端哈希，正式审阅收据归档成功')
            : '已记录审阅收据（注意：同模型家族自审不计入独立审阅门禁）',
          { tone: res.independent ? 'emerald' : 'amber' },
        );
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
            message: err?.message || '当前 support 仓目标文件无 L2 模型写入溯源记录，请补充人工外部作者声明后再归档。',
          };
        } else {
          dlg.archivedReceiptByTurnId[turn.id] = {
            isError: true,
            needsAttestation: false,
            message: code === 'ARTIFACT_DRIFTED_SINCE_REVIEW'
              ? '目标文件在审阅期间发生改动（SHA-256 漂移），已拒止归档，请重新发起冷读审阅。'
              : (err?.message || '归档审阅收据失败'),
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
          `仅归档已通过的 ${elig.passedPaths.length} 篇正式收据 (.review.json)`,
          'review-archive-partial-btn',
          'st-btn st-btn-emerald st-btn-xs',
          () => runArchiveCall({ partialOnly: true, expectedPaths: elig.passedPaths }),
        );
        btnRow.append(partialBtn);
      }

      const fullBtnLabel = verdict === 'PASS'
        ? '确认归档为正式审阅收据 (.review.json)'
        : '记录整批审阅意见 (.review.json)';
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
  fold.append(mk('summary', '跨仓问题回流与收件箱直录（如回流 Studio 或上游仓库）'));

  const body = mk('div', null, 'st-focus-stack');
  const repoSel = mk('select', null, 'st-select');
  repoSel.setAttribute('data-testid', 'cross-repo-inbox-repo-select');
  for (const r of repos) {
    const rid = r.id || r.repoId;
    if (!rid) continue;
    const o = mk('option', `${r.displayName || r.name || rid}${rid === curRepoId ? '（当前项目）' : ''}`);
    o.value = rid;
    if (rid === curRepoId) o.selected = true;
    repoSel.append(o);
  }
  const titleInp = mk('input', null, 'st-input');
  titleInp.type = 'text';
  titleInp.setAttribute('data-testid', 'cross-repo-inbox-title-input');
  titleInp.placeholder = '输入问题或需求标题（如：工作台按钮报错/上游能力缺口）';

  const bodyInp = mk('textarea', null, 'st-textarea');
  bodyInp.rows = 2;
  bodyInp.setAttribute('data-testid', 'cross-repo-inbox-body-input');
  bodyInp.placeholder = '补充复现步骤或背景说明（可选，公网模式下自动敏感拦截）';

  const submitBtn = testBtn('录入目标仓收件箱', 'cross-repo-inbox-submit-btn', 'st-btn st-btn-xs', async () => {
    const title = String(titleInp.value || '').trim();
    if (!title) {
      onToast?.('请先填写收件箱条目标题', { tone: 'warn' });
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
      onToast?.(`已录入目标仓库收件箱（编号：${res.id || res.entryId || '已登记'}）`, { tone: 'emerald' });
    } catch (err) {
      onToast?.(err?.message || '录入跨仓收件箱失败', { tone: 'warn' });
    }
  });
  body.append(repoSel, titleInp, bodyInp, submitBtn);
  fold.append(body);
  return fold;
}
