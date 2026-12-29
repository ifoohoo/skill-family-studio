// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// CHG-V018-04 阶段②右侧抽屉收据归档列表、详情与门禁自动刷新

import { t, formatList, resolveServerMessage } from '../../i18n.mjs';
import { createDom } from './shared-dom.mjs';
import { expandAncestorDetails } from './stage-observation.mjs';
import { renderExternalAuthorAttestationForm, resolveReviewerModelLineage } from './dialogue-review-attestation.mjs';
import { evaluatePartialArchiveEligibility } from './review-partial-archive-rules.mjs';
import { extractErrorCodeAndStatus } from './state-and-tree.mjs';
import { computeSha256HexSync } from '../blueprint-canvas/validation.mjs';

const STAGE2_ARCHIVE_LOCATE_KEYS = Object.freeze({
  archived: 'shell.review_archive_locate_already_archived',
  disabled: 'shell.review_archive_locate_meta_missing',
  missing: 'shell.review_archive_locate_target_missing',
});

function formatShortFileName(relPath) {
  const s = String(relPath || '');
  const idx = s.lastIndexOf('/');
  return idx >= 0 ? s.slice(idx + 1) : s;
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

function createNode(doc, tag, text, cls) {
  const node = doc.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = String(text);
  if (cls) node.className = cls;
  return node;
}

function getRefreshState(state) {
  if (!state || typeof state !== 'object') return { status: 'idle', error: null };
  if (!state._stage2ReceiptRefresh || typeof state._stage2ReceiptRefresh !== 'object') {
    state._stage2ReceiptRefresh = { status: 'idle', error: null, updatedAt: null };
  }
  return state._stage2ReceiptRefresh;
}

export async function refreshStage2GateAfterReceiptChange({
  state,
  repoId = null,
  apiJson,
  onRefreshGate = null,
} = {}) {
  const refreshState = getRefreshState(state);
  refreshState.status = 'loading';
  refreshState.error = null;
  const rid = String(repoId || state?.repoId || '').trim();
  try {
    if (typeof apiJson !== 'function') throw new Error('API_JSON_UNAVAILABLE');
    if (!rid) throw new Error('REPO_SCOPE_REQUIRED');
    const res = await apiJson(`/api/studio/repo?repo=${encodeURIComponent(rid)}&module=requirements&refresh=1`);
    if (!res || res.ok === false) throw new Error(res?.error || 'REFRESH_FAILED');
    if (res.snapshot && state && typeof state === 'object') state.snap = res.snapshot;
    refreshState.status = 'success';
    refreshState.error = null;
    refreshState.updatedAt = Date.now();
    try { await Promise.resolve(onRefreshGate?.(res)); } catch {}
    return { ok: true, snapshot: res.snapshot || state?.snap || null };
  } catch (err) {
    refreshState.status = 'failed';
    refreshState.error = resolveServerMessage(err, '') || (err?.message || '');
    refreshState.updatedAt = Date.now();
    return { ok: false, error: refreshState.error };
  }
}

export function renderStage2ReceiptArchiveCard(doc, {
  state,
  repoId = null,
  apiJson = null,
  onRefreshGate = null,
} = {}) {
  if (!doc) return null;
  const container = createNode(doc, 'section', null, 'st-reader-dock-group st-stage2-receipt-archive');
  container.setAttribute('data-testid', 'stage2-receipt-archive');
  const refreshState = getRefreshState(state);

  const paint = () => {
    container.replaceChildren();
    const receiptSummary = state?.snap?.independentReviewSummary || null;
    const receipts = Array.isArray(receiptSummary?.receipts) ? receiptSummary.receipts : [];
    const head = createNode(doc, 'div', null, 'st-focus-card-head');
    head.append(createNode(doc, 'strong', t('common.v018_stage2_receipt_archive_title'), 'st-reader-dock-group-title'));
    container.append(head);

    if (refreshState.status === 'loading') {
      const loadingEl = createNode(doc, 'div', t('common.v018_stage2_receipt_refreshing'), 'st-muted-xs');
      loadingEl.setAttribute('data-testid', 'stage2-receipt-refresh-loading');
      container.append(loadingEl);
      return;
    }
    if (refreshState.status === 'failed') {
      const failEl = createNode(
        doc,
        'div',
        t('common.v018_stage2_receipt_refresh_failed', { message: refreshState.error || '' }),
        'st-notice-banner is-danger',
      );
      failEl.setAttribute('data-testid', 'stage2-receipt-refresh-error');
      failEl.setAttribute('role', 'alert');
      container.append(failEl);
      return;
    }
    if (receipts.length === 0) {
      const emptyEl = createNode(doc, 'div', t('common.v018_stage2_receipt_archive_empty'), 'st-muted-xs');
      emptyEl.setAttribute('data-testid', 'stage2-receipt-empty');
      container.append(emptyEl);
      return;
    }
    const listFold = createNode(doc, 'details', null, 'st-ind-review-details');
    listFold.setAttribute('data-testid', 'stage2-receipt-archive-fold');
    listFold.append(createNode(doc, 'summary', `${t('common.v018_stage2_receipt_archive_title')} (${receipts.length})`));
    const list = createNode(doc, 'div', null, 'st-focus-stack');
    list.setAttribute('data-testid', 'stage2-receipt-list');
    for (const receipt of receipts) {
      const item = createNode(doc, 'div', null, 'st-wb-subcard st-focus-stack');
      item.setAttribute('data-testid', 'stage2-receipt-item');
      const reviewFile = String(receipt?.reviewFile || receipt?.fileName || '');
      const fileName = String(receipt?.fileName || reviewFile.split('/').pop() || 'review.json');
      item.setAttribute('data-review-file', reviewFile);
      const decision = String(receipt?.decision || receipt?.verdict || receipt?.status || '-');
      const hashStatus = String(receipt?.hashStatus || receipt?.status || '-');
      const row = createNode(doc, 'div', null, 'st-graph-controls');
      row.append(
        createNode(doc, 'strong', fileName, 'st-muted-xs st-tabular'),
        createNode(doc, 'span', `${t('common.v018_stage2_receipt_decision')}: ${decision}`, 'st-muted-xs'),
        createNode(doc, 'span', `${t('common.v018_stage2_receipt_status')}: ${hashStatus}`, 'st-muted-xs'),
      );
      item.append(row);

      const detail = doc.createElement('details');
      detail.className = 'st-ind-review-details';
      detail.setAttribute('data-testid', 'stage2-receipt-detail');
      const detailSummary = doc.createElement('summary');
      detailSummary.textContent = t('common.v018_stage2_receipt_detail');
      const detailBody = createNode(doc, 'div', null, 'st-muted-xs st-focus-stack');
      const reviewer = String(receipt?.reviewer || '-');
      detailBody.append(
        createNode(doc, 'div', `${t('common.v018_stage2_receipt_file')}: ${reviewFile || fileName}`, 'st-tabular'),
        createNode(doc, 'div', `${t('common.v018_stage2_receipt_decision')}: ${decision}`),
        createNode(doc, 'div', `${t('common.v018_stage2_receipt_reviewer')}: ${reviewer}`),
        createNode(doc, 'div', `${t('common.v018_stage2_receipt_status')}: ${hashStatus}`),
      );
      const targets = Array.isArray(receipt?.targets) ? receipt.targets : [];
      if (targets.length > 0) {
        for (const target of targets) {
          detailBody.append(createNode(
            doc,
            'div',
            `${String(target?.path || '')} [${String(target?.status || '-')}]`,
            'st-tabular',
          ));
        }
      }
      if (receipt?.summary) {
        detailBody.append(createNode(doc, 'div', String(receipt.summary)));
      }
      detail.append(detailSummary, detailBody);
      item.append(detail);
      list.append(item);
    }
    listFold.append(list);
    container.append(listFold);
  };

  paint();
  return container;
}

export function resolveArchivedReviewReceipt(dlg, { sessionId = '', turnId = '' } = {}) {
  if (!dlg || typeof dlg !== 'object') return null;
  const sid = String(sessionId || '').trim();
  const tid = String(turnId || '').trim();
  if (sid) {
    const bySess = dlg.archivedReviewReceiptBySessionId?.[sid];
    if (bySess && tid && Object.hasOwn(bySess, tid)) return bySess[tid] || null;
    const directSess = dlg.archivedReviewReceipt?.[sid];
    if (directSess && typeof directSess === 'object') {
      if (!tid || !directSess.turnId || directSess.turnId === tid) return directSess;
    }
    const legacy = tid ? dlg.archivedReceiptByTurnId?.[tid] : null;
    if (legacy && legacy.sessionId === sid) return legacy;
    return null;
  }
  const localByTurn = tid ? dlg.archivedReceiptByTurnId?.[tid] : null;
  if (localByTurn && !localByTurn.sessionId) return localByTurn;
  return null;
}

export function recordArchivedReviewReceipt(dlg, { sessionId = '', turnId = '', entry = null } = {}) {
  if (!dlg || typeof dlg !== 'object' || !entry) return;
  const sid = String(sessionId || '').trim();
  const tid = String(turnId || '').trim();
  const tagged = { ...entry, ...(sid ? { sessionId: sid } : {}), ...(tid ? { turnId: tid } : {}) };
  if (sid) {
    dlg.archivedReviewReceiptBySessionId = dlg.archivedReviewReceiptBySessionId || {};
    dlg.archivedReviewReceiptBySessionId[sid] = dlg.archivedReviewReceiptBySessionId[sid] || {};
    if (tid) dlg.archivedReviewReceiptBySessionId[sid][tid] = tagged;
    dlg.archivedReviewReceipt = dlg.archivedReviewReceipt || {};
    dlg.archivedReviewReceipt[sid] = tagged;
    return;
  }
  if (tid) {
    dlg.archivedReceiptByTurnId = dlg.archivedReceiptByTurnId || {};
    dlg.archivedReceiptByTurnId[tid] = tagged;
  }
}

export function clearArchivedReviewReceipt(dlg, { sessionId = '', turnId = '' } = {}) {
  if (!dlg || typeof dlg !== 'object') return;
  const sid = String(sessionId || '').trim();
  const tid = String(turnId || '').trim();
  if (sid) {
    if (tid && dlg.archivedReviewReceiptBySessionId?.[sid]) {
      delete dlg.archivedReviewReceiptBySessionId[sid][tid];
    }
    if (dlg.archivedReviewReceipt && Object.hasOwn(dlg.archivedReviewReceipt, sid)) {
      delete dlg.archivedReviewReceipt[sid];
    }
    if (tid && dlg.archivedReceiptByTurnId?.[tid]?.sessionId === sid) {
      delete dlg.archivedReceiptByTurnId[tid];
    }
    return;
  }
  if (tid && dlg.archivedReceiptByTurnId && !dlg.archivedReceiptByTurnId[tid]?.sessionId) {
    delete dlg.archivedReceiptByTurnId[tid];
  }
}

export function findPendingColdReviewReceiptTurns(dlg, curRepoId) {
  if (!dlg || typeof dlg !== 'object') return [];
  const repoKey = String(curRepoId || '').trim();
  const activeSid = String(dlg.activeSessionByRepo?.[repoKey] ?? dlg.activeSessionId ?? '').trim();
  const activeMeta = (repoKey && dlg.activeSessionMetaByRepo?.[repoKey]) || {};
  const candidates = [];
  const seenKeys = new Set();

  const pushTurns = (turns, fallbackSid, meta) => {
    if (!Array.isArray(turns) || turns.length === 0) return;
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const turn = turns[i];
      if (!turn || turn.role !== 'assistant' || turn.isStreaming) continue;
      if (!extractReceiptBlockFromText(turn.text)) continue;
      const sid = String(turn.serverSessionId || fallbackSid || '').trim();
      const tid = String(turn.id || `turn-${i}`).trim();
      const dedupeKey = `${sid || '__local__'}::${tid}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);
      const archived = resolveArchivedReviewReceipt(dlg, { sessionId: sid, turnId: tid });
      const justArchivedInPanel = Boolean(dlg._stage2JustArchivedKeys?.[dedupeKey]);
      if (archived && !archived.isError && !justArchivedInPanel) continue;
      candidates.push({
        turn,
        sessionId: sid,
        meta: meta && typeof meta === 'object' ? meta : (sid && sid === activeSid ? activeMeta : {}),
        isActiveSession: Boolean(sid ? sid === activeSid : !activeSid),
      });
      break;
    }
  };

  if (repoKey && Array.isArray(dlg.turnsByRepo?.[repoKey])) {
    pushTurns(dlg.turnsByRepo[repoKey], activeSid, activeMeta);
  }
  const buckets = dlg.sessionBucketsByKey && typeof dlg.sessionBucketsByKey === 'object'
    ? Object.values(dlg.sessionBucketsByKey)
    : [];
  const repoBuckets = buckets
    .filter(b => b && (!repoKey || !b.repoId || String(b.repoId) === repoKey))
    .sort((a, b) => {
      const aActive = String(a.sessionId || '') === activeSid ? 1 : 0;
      const bActive = String(b.sessionId || '') === activeSid ? 1 : 0;
      return bActive - aActive;
    });
  for (const bucket of repoBuckets) {
    const bSid = bucket.sessionId && bucket.sessionId !== '__draft__' ? String(bucket.sessionId) : '';
    pushTurns(bucket.turns, bSid, bucket.meta || (bSid === activeSid ? activeMeta : {}));
  }
  return candidates;
}

export function renderStage2PanelReceiptArchiveCards(doc, {
  state,
  dlg,
  curRepoId,
  writable,
  apiPost,
  onToast,
  opts,
  rerenderDialogue,
} = {}) {
  if (!doc || !writable || state?.isReadOnlyConsumer || state?.repoAccessRole === 'colleague' || state?.navState?.consumerLockMode === 'locked_consumer') {
    return [];
  }
  const candidates = findPendingColdReviewReceiptTurns(dlg, curRepoId);
  const cards = [];
  for (const cand of candidates) {
    const card = renderReviewReceiptArchiveCard(doc, {
      state,
      dlg,
      curRepoId,
      writable,
      activeMeta: cand.meta,
      apiPost,
      onToast,
      opts,
      rerenderDialogue,
      surface: 'panel',
    }, cand.turn);
    if (card) cards.push(card);
  }
  return cards;
}

function listStage2ArchiveCards(doc) {
  if (!doc) return [];
  const roots = [];
  const pushRoot = root => { if (root && !roots.includes(root)) roots.push(root); };
  pushRoot(doc.querySelector?.('[data-testid="stage2-cold-review-inline-host"]'));
  pushRoot(doc.getElementById?.('cleanShellHost') || doc.querySelector?.('#cleanShellHost'));
  pushRoot(doc);
  const cards = [];
  for (const root of roots) {
    for (const card of root.querySelectorAll?.('[data-testid="review-receipt-archive-card"]') || []) {
      if (!cards.includes(card)) cards.push(card);
    }
  }
  return cards;
}

function queryStage2ArchivePanelTarget(doc, { sessionId = '', turnId = '' } = {}) {
  if (!doc) return { card: null, button: null, reason: 'missing' };
  const sid = String(sessionId || '').trim();
  const tid = String(turnId || '').trim();
  if (!tid) return { card: null, button: null, reason: 'missing' };
  const card = listStage2ArchiveCards(doc).find(node => (
    String(node.getAttribute?.('data-turn-id') || '').trim() === tid
    && String(node.getAttribute?.('data-session-id') || '').trim() === sid
  )) || null;
  if (!card) return { card: null, button: null, reason: 'missing' };
  const button = card.querySelector?.('[data-testid="review-archive-receipt-btn"]') || null;
  if (!button) {
    const archived = Boolean(card.querySelector?.('[data-testid="review-receipt-archived-result"]') || card.getAttribute?.('data-archived') === '1');
    return { card, button: null, reason: archived ? 'archived' : 'missing-button' };
  }
  if (button.disabled === true) return { card, button, reason: 'disabled' };
  return { card, button, reason: 'ok' };
}

function focusResolvedArchiveButton(target) {
  if (!target) return false;
  expandAncestorDetails(target);
  target.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  target.focus?.({ preventScroll: false });
  return true;
}

export function focusStage2ArchivePanelButton(doc, {
  onOpenTab = null,
  isStage2Active = null,
  sessionId = '',
  turnId = '',
  onNotify = null,
  onToast = null,
} = {}) {
  if (!doc) return false;
  const notifyFailure = reason => {
    const key = reason === 'archived'
      ? STAGE2_ARCHIVE_LOCATE_KEYS.archived
      : (reason === 'disabled' ? STAGE2_ARCHIVE_LOCATE_KEYS.disabled : STAGE2_ARCHIVE_LOCATE_KEYS.missing);
    const message = t(key);
    if (typeof onNotify === 'function') onNotify(message, reason);
    else onToast?.(message, { tone: 'warn' });
    return false;
  };
  const tryFocus = () => {
    const found = queryStage2ArchivePanelTarget(doc, { sessionId, turnId });
    if (found.reason === 'ok') {
      focusResolvedArchiveButton(found.button);
      return 'ok';
    }
    return found.reason;
  };
  if (isStage2Active !== false) {
    const immediate = tryFocus();
    if (immediate === 'ok') return true;
    return notifyFailure(immediate);
  }
  if (typeof onOpenTab === 'function') {
    onOpenTab('requirements');
    const afterSwitch = tryFocus();
    if (afterSwitch === 'ok') return true;
    if (afterSwitch !== 'missing') return notifyFailure(afterSwitch);
    const retryFocus = () => {
      const delayed = tryFocus();
      if (delayed !== 'ok') notifyFailure(delayed);
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(retryFocus);
    else if (typeof queueMicrotask === 'function') queueMicrotask(retryFocus);
    return true;
  }
  const fallback = tryFocus();
  if (fallback === 'ok') return true;
  return notifyFailure(fallback);
}

export function findPersistedReceiptMatch(state, { receiptDigest = '', sessionId = '', turnId = '' } = {}) {
  const receipts = Array.isArray(state?.snap?.independentReviewSummary?.receipts)
    ? state.snap.independentReviewSummary.receipts
    : [];
  const d = String(receiptDigest || '').trim();
  const s = String(sessionId || '').trim();
  const tid = String(turnId || '').trim();
  return receipts.find(r => {
    if (!r || typeof r !== 'object') return false;
    if (d && String(r.receiptDigest || '').trim() === d) return true;
    return Boolean(s && tid && String(r.sessionId || '').trim() === s && String(r.turnId || '').trim() === tid);
  }) || null;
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
  surface = 'panel',
  onLocatePanelArchive = null,
}, turn) {
  if (!writable || state?.isReadOnlyConsumer || state?.repoAccessRole === 'colleague' || state?.navState?.consumerLockMode === 'locked_consumer') {
    return null;
  }
  if (!turn || turn.role !== 'assistant' || turn.isStreaming) return null;
  const receipt = extractReceiptBlockFromText(turn.text);
  if (!receipt) return null;
  const { mk, badge, testBtn } = createDom(doc);
  const verdict = String(receipt.verdict || 'REVISE').toUpperCase();
  const tone = verdict === 'PASS' ? 'emerald' : (verdict === 'FAIL' ? 'rose' : 'amber');
  const sessionIdForCard = String(
    turn.serverSessionId
    || turn.sessionId
    || activeMeta?.sessionId
    || '',
  ).trim();
  const turnIdForCard = String(turn.id || '').trim();
  const receiptDigest = `sha256:${computeSha256HexSync(JSON.stringify(receipt))}`;
  const setCardIsolationAttrs = node => {
    if (!node) return node;
    node.setAttribute('data-session-id', sessionIdForCard);
    node.setAttribute('data-turn-id', turnIdForCard);
    node.setAttribute('data-receipt-digest', receiptDigest);
    return node;
  };
  const card = setCardIsolationAttrs(mk('div', null, 'st-wb-subcard st-focus-stack'));
  card.setAttribute('data-testid', 'review-receipt-archive-card');
  if (sessionIdForCard) card.setAttribute('data-cold-review-session-id', sessionIdForCard);

  const ownColdMetaBySession = sessionIdForCard ? (dlg.coldReviewMetaBySessionId?.[sessionIdForCard] || null) : null;
  const activeMetaSid = String(activeMeta?.sessionId || activeMeta?.coldReviewMeta?.sessionId || '').trim();
  const activeMetaOwnsCard = Boolean(
    !ownColdMetaBySession
    && activeMeta?.coldReviewMeta
    && Array.isArray(activeMeta.coldReviewMeta.targetSnapshots)
    && (!activeMetaSid || !sessionIdForCard || activeMetaSid === sessionIdForCard)
  );
  const pendingMeta = ownColdMetaBySession
    || (activeMetaOwnsCard ? {
        ...activeMeta.coldReviewMeta,
        repoId: activeMeta.coldReviewMeta.repoId || curRepoId,
        sessionId: activeMetaSid || sessionIdForCard || null,
        reviewerHostId: activeMeta.coldReviewMeta.reviewerHostId || activeMeta.hostId || null,
        reviewerModelId: activeMeta.coldReviewMeta.reviewerModelId || activeMeta.modelId || null,
        reviewMode: activeMeta.coldReviewMeta.reviewMode || 'full_cold_read',
      } : null);
  const targetSnaps = Array.isArray(pendingMeta?.targetSnapshots) ? pendingMeta.targetSnapshots : [];
  const hasOwnFrozenMeta = targetSnaps.length > 0;
  const fullExpectedPaths = targetSnaps
    .map(s => (typeof s === 'string' ? s : (s?.relPath ?? s?.path ?? '')))
    .map(path => String(path || '').trim())
    .filter(Boolean);
  const elig = hasOwnFrozenMeta
    ? evaluatePartialArchiveEligibility({ receiptPayload: receipt, targetSnapshots: targetSnaps })
    : null;
  const ownDisplayMeta = activeMeta && (!sessionIdForCard || !activeMetaSid || activeMetaSid === sessionIdForCard) ? activeMeta : null;
  const reviewerHostId = turn.hostId || pendingMeta?.reviewerHostId || ownDisplayMeta?.hostId || 'antigravity';
  const reviewerModelId = turn.modelId || pendingMeta?.reviewerModelId || ownDisplayMeta?.modelId || null;
  const reviewerLineage = resolveReviewerModelLineage(reviewerHostId, reviewerModelId);

  const head = mk('div', null, 'st-focus-card-head');
  const modeSuffix = (pendingMeta?.reviewMode || ownDisplayMeta?.coldReviewMeta?.reviewMode) === 'verify_only' ? t('dialogue.x_4_round_review') : '';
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

  const persistedMatch = findPersistedReceiptMatch(state, { receiptDigest, sessionId: sessionIdForCard, turnId: turn.id });
  const localArchived = resolveArchivedReviewReceipt(dlg, { sessionId: sessionIdForCard, turnId: turn.id });
  const archivedInfo = localArchived || (persistedMatch ? {
    isError: false,
    relPath: String(persistedMatch.reviewFile || persistedMatch.fileName || ''),
    independent: persistedMatch.independent !== false,
    independenceStatus: String(persistedMatch.independenceStatus || 'heterogeneous_verified'),
  } : null);
  const isArchivedSuccess = Boolean(archivedInfo && !archivedInfo.isError);
  if (isArchivedSuccess) card.setAttribute('data-archived', '1');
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

  const isNonPanelSurface = surface === 'collab-rail' || surface === 'action-bar';
  if (isNonPanelSurface && (!archivedInfo || archivedInfo.isError)) {
    card.append(mk('div', t('dialogue.review_archive_collab_hint'), 'st-muted-xs'));
    const locateRow = mk('div', null, 'st-graph-controls');
    const locateBtn = setCardIsolationAttrs(testBtn(
      t('dialogue.review_archive_locate_panel_btn'),
      'review-archive-locate-btn',
      'st-btn st-btn-xs',
      () => {
        if (typeof onLocatePanelArchive === 'function') {
          onLocatePanelArchive({ sessionId: sessionIdForCard, turnId: turnIdForCard });
          return;
        }
        focusStage2ArchivePanelButton(doc, {
          onOpenTab: opts?.onOpenTab,
          onToast,
          sessionId: sessionIdForCard,
          turnId: turnIdForCard,
        });
      },
    ));
    locateBtn.setAttribute('data-action-kind', 'auto');
    locateRow.append(locateBtn);
    card.append(locateRow);
    return card;
  }

  const flightKey = `${sessionIdForCard || '__local__'}::${turn.id || ''}`;
  const isArchiveBusy = Boolean(dlg.archiveReceiptInFlightByKey?.[flightKey]);

  if (typeof apiPost === 'function' && (!archivedInfo || archivedInfo.isError)) {
    const runArchiveCall = async ({
      partialOnly = false,
      expectedPaths = null,
      externalAuthorAttestation = null,
    } = {}) => {
      dlg.archiveReceiptInFlightByKey = dlg.archiveReceiptInFlightByKey || {};
      if (dlg.archiveReceiptInFlightByKey[flightKey]) return;
      dlg.archiveReceiptInFlightByKey[flightKey] = true;
      rerenderDialogue?.();
      try {
        const explicitSlug = typeof pendingMeta?.slug === 'string' && pendingMeta.slug.trim()
          ? pendingMeta.slug.trim()
          : null;
        const slugToUse = partialOnly && explicitSlug
          ? `${explicitSlug}-partial-${Date.now().toString(36).slice(-4)}`.slice(0, 80)
          : explicitSlug;
        const effectiveExpectedPaths = partialOnly
          ? (Array.isArray(expectedPaths) ? expectedPaths : [])
          : fullExpectedPaths;
        const res = await apiPost('/api/studio/reviews/archive-receipt', {
          repo: curRepoId,
          ...(slugToUse ? { slug: slugToUse } : {}),
          sessionId: sessionIdForCard,
          turnId: turnIdForCard,
          receiptDigest,
          targetSnapshots: targetSnaps,
          expectedPaths: effectiveExpectedPaths,
          reviewerHostId,
          reviewerModelId,
          sessionReadOnlyVerified: turn.dispatchTier !== 'exec',
          sessionZeroWriteVerified: !turn.txnId && !(Array.isArray(turn.changes) && turn.changes.length > 0),
          receiptPayload: receipt,
          partialPassedOnly: partialOnly,
          ...(partialOnly ? { expectedPassedPaths: effectiveExpectedPaths } : {}),
          ...(externalAuthorAttestation ? { externalAuthorAttestation } : {}),
          hitlConfirmed: true,
        });
        if (dlg.attestationDraftByTurnId) {
          delete dlg.attestationDraftByTurnId[turn.id];
        }
        recordArchivedReviewReceipt(dlg, {
          sessionId: sessionIdForCard,
          turnId: turn.id,
          entry: {
            isError: false,
            needsAttestation: false,
            relPath: res.relPath,
            independent: res.independent,
            independenceStatus: res.independenceStatus,
            partialCount: res.partialArchive?.archivedTargetCount || null,
          },
        });
        if (surface === 'panel') {
          dlg._stage2JustArchivedKeys = dlg._stage2JustArchivedKeys || {};
          dlg._stage2JustArchivedKeys[flightKey] = true;
        }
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
        delete dlg.archiveReceiptInFlightByKey[flightKey];
        rerenderDialogue?.();
        void Promise.resolve()
          .then(() => (opts.onRefreshStage2And3Gates ? opts.onRefreshStage2And3Gates(res) : opts.onRefreshEnvAndRail?.()))
          .catch(() => {});
        return;
      } catch (err) {
        const { code } = extractErrorCodeAndStatus(err);
        const prevEntry = resolveArchivedReviewReceipt(dlg, { sessionId: sessionIdForCard, turnId: turn.id });
        if (code === 'EXTERNAL_AUTHOR_ATTESTATION_REQUIRED') {
          const wasNeedsAtt = Boolean(prevEntry?.needsAttestation);
          if (!wasNeedsAtt && dlg.attestationDraftByTurnId) {
            delete dlg.attestationDraftByTurnId[turn.id];
          }
          const safeExpectedPaths = Array.isArray(expectedPaths) ? [...expectedPaths] : null;
          const pendingIntent = {
            partialOnly: Boolean(partialOnly),
            expectedPaths: safeExpectedPaths,
          };
          recordArchivedReviewReceipt(dlg, {
            sessionId: sessionIdForCard,
            turnId: turn.id,
            entry: {
              isError: true,
              needsAttestation: true,
              partialOnly: pendingIntent.partialOnly,
              expectedPaths: safeExpectedPaths,
              pendingIntent,
              message: resolveServerMessage(err, 'dialogue.current_support_repo_file_none_l2_model_write_record_human_author_archive'),
            },
          });
        } else {
          recordArchivedReviewReceipt(dlg, {
            sessionId: sessionIdForCard,
            turnId: turn.id,
            entry: {
              isError: true,
              needsAttestation: false,
              code,
              message: code === 'TARGET_SNAPSHOTS_MISMATCH'
                ? t('shell.review_archive_snapshot_mismatch_keep_card')
                : (code === 'ARTIFACT_DRIFTED_SINCE_REVIEW'
                  ? t('dialogue.file_review_file_changed_archive_cold_read_review')
                  : (resolveServerMessage(err, 'dialogue.archive_review_receipt_failed'))),
            },
          });
        }
        const latestErr = resolveArchivedReviewReceipt(dlg, { sessionId: sessionIdForCard, turnId: turn.id });
        onToast?.(latestErr?.message || t('dialogue.archive_review_receipt_failed'), { tone: 'warn' });
      } finally {
        if (dlg.archiveReceiptInFlightByKey) delete dlg.archiveReceiptInFlightByKey[flightKey];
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
          clearArchivedReviewReceipt(dlg, { sessionId: sessionIdForCard, turnId: turn.id });
          if (dlg.attestationDraftByTurnId) delete dlg.attestationDraftByTurnId[turn.id];
          rerenderDialogue?.();
        },
      });
      if (attForm) card.append(attForm);
    } else {
      const btnRow = mk('div', null, 'st-graph-controls');
      if (elig && elig.canPartialArchive) {
        const partialBtn = setCardIsolationAttrs(testBtn(
          isArchiveBusy
            ? t('dialogue.review_archive_in_progress')
            : t('dialogue.archive_approved_elig_passedpaths_length_doc_count_receipt_review_json', { length: elig.passedPaths.length }),
          'review-archive-partial-btn',
          'st-btn st-btn-emerald st-btn-xs',
          () => runArchiveCall({ partialOnly: true, expectedPaths: elig.passedPaths }),
          isArchiveBusy || !hasOwnFrozenMeta,
        ));
        partialBtn.setAttribute('data-action-kind', 'human_approval');
        btnRow.append(partialBtn);
      }

      const fullBtnLabel = isArchiveBusy
        ? t('dialogue.review_archive_in_progress')
        : ((verdict === 'PASS' || verdict === 'CONDITIONAL_PASS')
          ? t('dialogue.review_archive_unified_btn')
          : t('dialogue.record_batch_review_json'));
      const fullBtnClass = verdict === 'PASS'
        ? 'st-btn st-btn-emerald st-btn-xs'
        : 'st-btn st-btn-xs';
      const archiveBtn = setCardIsolationAttrs(testBtn(
        fullBtnLabel,
        'review-archive-receipt-btn',
        fullBtnClass,
        () => runArchiveCall({ partialOnly: false }),
        isArchiveBusy || !hasOwnFrozenMeta,
      ));
      archiveBtn.setAttribute('data-action-kind', 'human_approval');
      btnRow.append(archiveBtn);
      card.append(btnRow);
      if (!hasOwnFrozenMeta) {
        const metaHint = mk('div', t('shell.review_archive_meta_missing_hint'), 'st-wb-inline-error');
        metaHint.setAttribute('data-testid', 'review-receipt-meta-missing-hint');
        metaHint.setAttribute('role', 'alert');
        card.append(metaHint);
      }
    }
  } else if (isArchivedSuccess && !isNonPanelSurface) {
    const doneRow = mk('div', null, 'st-graph-controls');
    doneRow.append(testBtn(t('dialogue.review_archive_already_archived_btn'), 'review-archive-receipt-archived-btn', 'st-btn st-btn-xs', () => {}, true));
    card.append(doneRow);
  }
  return card;
}
