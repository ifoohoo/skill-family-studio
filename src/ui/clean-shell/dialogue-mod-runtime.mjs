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
// 对话工作区数据预水合、文件与工作表分页加载器、流式计时器与视口滚动辅助

import { t, resolveServerMessage } from '../../i18n.mjs';
import {
  hydrateSessionTurnsFromPayload,
  resolveEnvData,
  syncEnvDataOverride,
} from './state-and-tree.mjs';

export function canRemountHostSafely(doc, host) {
  const ae = doc?.activeElement;
  return !(ae && host?.contains?.(ae) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(String(ae.tagName || '').toUpperCase()));
}

export function hydrateDialogueRepoData({
  doc,
  host,
  state,
  dlg,
  opts,
  curRepoId,
  apiJson,
  liveRef,
  rerenderDialogue,
}) {
  dlg.clarifyStateByRepo = dlg.clarifyStateByRepo || {};
  dlg.txnStatusByRepo = dlg.txnStatusByRepo || {};
  dlg.txnsByRepo = dlg.txnsByRepo || {};
  dlg.txnActionMsgById = dlg.txnActionMsgById || {};
  dlg.activeSessionMetaByRepo = dlg.activeSessionMetaByRepo || {};

  if (!dlg.sessionHydratedByRepo[curRepoId] && !dlg.sessionHydratingByRepo[curRepoId] && typeof apiJson === 'function') {
    dlg.sessionHydratingByRepo[curRepoId] = true;
    const hydrateSeqAtStart = Number(dlg.hydrateReqSeq) || 0;
    const hydrateEpochAtStart = Number(dlg.dialogueEpoch) || 0;
    const prevSessionId = dlg.activeSessionId;
    const prevTurnsLen = Array.isArray(dlg.turnsByRepo[curRepoId]) ? dlg.turnsByRepo[curRepoId].length : 0;
    const hadClarifyDraft = Boolean(dlg.clarifyDraftByRepo[curRepoId]);
    void Promise.all([
      apiJson(`/api/studio/explore/session?repo=${encodeURIComponent(curRepoId)}`).catch(() => null),
      apiJson(`/api/studio/clarify-state?repo=${encodeURIComponent(curRepoId)}`).catch(() => null),
      apiJson(`/api/studio/txn/status?repo=${encodeURIComponent(curRepoId)}`).catch(() => null),
      apiJson(`/api/studio/txns?repo=${encodeURIComponent(curRepoId)}&limit=10`).catch(() => null),
    ])
      .then(([sess, clarifyRes, txnStat, txnsRes]) => {
        dlg.sessionHydratedByRepo[curRepoId] = true;
        const staleHydrate = (Number(dlg.hydrateReqSeq) || 0) !== hydrateSeqAtStart || (Number(dlg.dialogueEpoch) || 0) !== hydrateEpochAtStart;
        const userClearedDraft = Boolean(dlg.userClearedDraftByRepo?.[curRepoId]);
        if (sess && sess.ok !== false && !staleHydrate && !userClearedDraft) {
          if (sess.sessionId && !dlg.activeSessionByRepo[curRepoId]) {
            if (Number(dlg.dialogueEpoch) >= 0 && dlg.activeSessionId !== sess.sessionId) {
              dlg.dialogueEpoch = (Number(dlg.dialogueEpoch) || 0) + 1;
              dlg.sendingPendingSession = null;
              try { dlg._pendingStreamOverwrites = {}; } catch {}
            }
            dlg.activeSessionId = sess.sessionId;
            dlg.activeSessionByRepo[curRepoId] = sess.sessionId;
            dlg.activeSessionMetaByRepo[curRepoId] = sess;
          }
          if (Object.hasOwn(sess, 'clarifyTreeDraft') && !clarifyRes?.clarify) {
            dlg.clarifyDraftByRepo[curRepoId] = sess.clarifyTreeDraft || null;
            dlg.clarifyTreeDraft = sess.clarifyTreeDraft || null;
          }
          const hydratedTurns = hydrateSessionTurnsFromPayload(sess);
          if (hydratedTurns.length > 0 && (!Array.isArray(dlg.turnsByRepo[curRepoId]) || dlg.turnsByRepo[curRepoId].length === 0)) {
            dlg.turnsByRepo[curRepoId] = hydratedTurns;
          }
        }
        if (clarifyRes && clarifyRes.ok !== false && !staleHydrate && !userClearedDraft) {
          dlg.clarifyStateByRepo[curRepoId] = clarifyRes;
          const nextClarify = clarifyRes.clarify || clarifyRes.clarifyTreeDraft || null;
          if (nextClarify) {
            dlg.clarifyDraftByRepo[curRepoId] = nextClarify;
            dlg.clarifyTreeDraft = nextClarify;
          }
        }
        if (txnStat && txnStat.ok !== false) {
          dlg.txnStatusByRepo[curRepoId] = txnStat;
        }
        if (txnsRes && txnsRes.ok !== false) {
          dlg.txnsByRepo[curRepoId] = txnsRes;
        }
      })
      .catch(() => {
        dlg.sessionHydratedByRepo[curRepoId] = true;
      })
      .finally(() => {
        dlg.sessionHydratingByRepo[curRepoId] = false;
        const nextTurnsLen = Array.isArray(dlg.turnsByRepo[curRepoId]) ? dlg.turnsByRepo[curRepoId].length : 0;
        const changed = (
          dlg.activeSessionId !== prevSessionId
          || nextTurnsLen !== prevTurnsLen
          || Boolean(dlg.clarifyDraftByRepo[curRepoId]) !== hadClarifyDraft
          || Boolean(dlg.clarifyStateByRepo[curRepoId])
          || Boolean(dlg.txnsByRepo[curRepoId])
        );
        if (changed && canRemountHostSafely(doc, host) && (!state.cleanTab || state.cleanTab === 'dialogue') && (!state.repoId || state.repoId === curRepoId)) {
          rerenderDialogue();
        }
      });
  }

  if (!resolveEnvData(opts, state, dlg) && !dlg._envLoading && typeof apiJson === 'function') {
    dlg._envLoading = true;
    void apiJson('/api/studio/env')
      .then(res => {
        if (res && res.ok !== false) {
          syncEnvDataOverride(state, dlg, opts, res);
        }
      })
      .catch(() => null)
      .finally(() => {
        dlg._envLoading = false;
        if (canRemountHostSafely(doc, host) && (!state.cleanTab || state.cleanTab === 'dialogue') && (!state.repoId || state.repoId === curRepoId)) {
          rerenderDialogue();
        }
      });
  }

  const hasTreeCache = Object.hasOwn(dlg.treeByRepo, curRepoId);
  if (!hasTreeCache && !dlg.treeLoadingByRepo[curRepoId] && typeof apiJson === 'function') {
    dlg.treeLoadingByRepo[curRepoId] = true;
    void apiJson(`/api/studio/repo/tree?repo=${encodeURIComponent(curRepoId)}`)
      .then(res => {
        dlg.treeByRepo[curRepoId] = res;
      })
      .catch(() => {
        dlg.treeByRepo[curRepoId] = { ok: false, files: [] };
      })
      .finally(() => {
        dlg.treeLoadingByRepo[curRepoId] = false;
        if (state.cleanTab === 'dialogue' && state.repoId === curRepoId) {
          if (liveRef.updaters?.isMounted?.()) {
            liveRef.updaters.repaintTree();
          } else if (canRemountHostSafely(doc, host)) {
            rerenderDialogue();
          }
        }
      });
  }
}

export function createDialoguePreviewLoaders({
  doc,
  host,
  state,
  dlg,
  snap,
  curRepoId,
  apiJson,
  apiPost,
  liveRef,
  rerenderDialogue,
}) {
  const loadSheetPage = (relPath, offsetRow = 0, pageSize = 20) => {
    if (!relPath || typeof apiPost !== 'function') return;
    const pKey = `${curRepoId}::${relPath}`;
    const prev = dlg.sheetPreviewByPath[pKey];
    if (prev?.loading) return;
    dlg.sheetPreviewByPath[pKey] = {
      loading: true,
      error: null,
      offsetRow,
      pageSize,
      data: prev?.data || null,
    };
    void apiPost('/api/studio/sheet-guard/page', {
      repo: curRepoId,
      xlsxPath: relPath,
      offsetRow,
      pageSize,
      offsetCol: 0,
      colPageSize: 69,
    })
      .then(res => {
        dlg.sheetPreviewByPath[pKey] = {
          loading: false,
          error: null,
          offsetRow: Number(res?.offsetRow ?? offsetRow) || 0,
          pageSize: Number(res?.pageSize ?? pageSize) || pageSize,
          data: res,
        };
      })
      .catch(err => {
        dlg.sheetPreviewByPath[pKey] = {
          loading: false,
          error: resolveServerMessage(err, 'dialogue.read_sheet_failed'),
          offsetRow,
          pageSize,
          data: prev?.data || null,
        };
      })
      .finally(() => {
        if ((!state.cleanTab || state.cleanTab === 'dialogue') && (!state.repoId || state.repoId === curRepoId)) {
          if (liveRef.updaters?.isMounted?.()) {
            liveRef.updaters.repaintPreview();
          } else if (canRemountHostSafely(doc, host)) {
            rerenderDialogue();
          }
        }
      });
  };

  const loadFilePreview = (relPath, { rerender = true } = {}) => {
    if (!relPath) return;
    const ext = relPath.includes('.') ? `.${relPath.split('.').pop().toLowerCase()}` : '';
    if (ext === '.xlsx' || ext === '.xlsm') {
      const pKey = `${curRepoId}::${relPath}`;
      if (!dlg.sheetPreviewByPath[pKey] && !dlg.previewCollapsed) {
        loadSheetPage(relPath, 0, 20);
      }
      return;
    }
    if (typeof apiJson !== 'function') return;
    const key = `${curRepoId}::${relPath}`;
    if (Object.hasOwn(dlg.previewByKey, key) || dlg.previewLoadingKey === key) return;
    dlg.previewLoadingKey = key;
    void apiJson(`/api/studio/repo/file?repo=${encodeURIComponent(curRepoId)}&path=${encodeURIComponent(relPath)}`)
      .then(res => {
        dlg.previewByKey[key] = res;
      })
      .catch(err => {
        const hitNode = (snap?.nodes || []).find(n => n.path === relPath);
        if (hitNode) {
          return apiJson(`/api/studio/doc?repo=${encodeURIComponent(curRepoId)}&path=${encodeURIComponent(relPath)}&uid=${encodeURIComponent(hitNode.uid || '')}`)
            .then(docRes => {
              dlg.previewByKey[key] = {
                ok: true,
                path: relPath,
                kind: 'markdown',
                content: docRes.rawText || '',
                html: docRes.html || '',
                fromDocFallback: true,
              };
            })
            .catch(() => {
              dlg.previewByKey[key] = { ok: false, error: resolveServerMessage(err, 'dialogue.read_file_failed') };
            });
        }
        dlg.previewByKey[key] = { ok: false, error: resolveServerMessage(err, 'dialogue.current_backend_back_file') };
        return null;
      })
      .finally(() => {
        if (dlg.previewLoadingKey === key) dlg.previewLoadingKey = null;
        if (rerender && state.cleanTab === 'dialogue' && state.repoId === curRepoId) {
          if (liveRef.updaters?.isMounted?.()) {
            liveRef.updaters.repaintPreview();
          } else if (canRemountHostSafely(doc, host)) {
            rerenderDialogue();
          }
        }
      });
  };

  return { loadSheetPage, loadFilePreview };
}

export function createStreamTickerController(host, dlg) {
  const clearStreamTicker = () => {
    if (dlg.streamTickerId) {
      try { clearInterval(dlg.streamTickerId); } catch {}
      dlg.streamTickerId = null;
    }
  };
  dlg.stopStreamTicker = clearStreamTicker;

  const startStreamTicker = (turn, mySeq, myEpoch = null) => {
    clearStreamTicker();
    if (typeof setInterval !== 'function') return;
    dlg.streamTickerId = setInterval(() => {
      const epochMismatch = myEpoch !== null && myEpoch !== undefined && (Number(dlg.dialogueEpoch) || 0) !== Number(myEpoch);
      if (dlg.streamSeq !== mySeq || epochMismatch || !dlg.streamingActive || !turn.isStreaming) {
        clearStreamTicker();
        return;
      }
      const elapsed = Math.max(0.3, (Date.now() - (turn.startedAt || Date.now())) / 1000);
      const secStr = elapsed.toFixed(1);
      turn.thoughtSeconds = secStr;
      const sumEl = host.querySelector?.(`[data-clean-thought-summary="${turn.id}"]`);
      if (sumEl) sumEl.textContent = t('dialogue.elapsed_secstr_s', { sec_str: secStr });
      const badgeEl = host.querySelector?.(`[data-clean-stream-badge="${turn.id}"]`);
      if (badgeEl) {
        badgeEl.textContent = turn.text
          ? t('dialogue.stream_output_math_floor_elapsed_s', { floor: Math.floor(elapsed) })
          : t('dialogue.in_progress_connect_math_floor_elapsed_s', { floor: Math.floor(elapsed) });
      }
    }, 1000);
  };

  return { clearStreamTicker, startStreamTicker };
}

export function scrollDialogueStreamToBottom(host, streamEl, dlg, force = false) {
  const doScroll = () => {
    try {
      const liveStream = host.querySelector?.('.clean-dialogue-stream') || streamEl;
      if (!liveStream) return;
      if (!force && dlg._userScrolledUp) return;
      liveStream.scrollTop = liveStream.scrollHeight;
      const lastTurn = liveStream.lastElementChild;
      if (force && lastTurn?.scrollIntoView) {
        lastTurn.scrollIntoView({ behavior: 'auto', block: 'end' });
      }
    } catch {}
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => requestAnimationFrame(doScroll));
  } else {
    doScroll();
  }
}

export function resetDialogueViewportScroll(doc) {
  const doReset = () => {
    try {
      const mc = doc?.getElementById?.('st-main-canvas');
      if (mc) mc.scrollTop = 0;
      const cp = doc?.querySelector?.('[data-testid="dialogue-center-pane"]');
      if (cp) cp.scrollTop = 0;
      if (doc?.documentElement) doc.documentElement.scrollTop = 0;
      if (doc?.body) doc.body.scrollTop = 0;
      if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') window.scrollTo(0, 0);
    } catch {}
  };
  doReset();
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(doReset);
}
