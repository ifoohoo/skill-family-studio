// @requirement REQ-STUDIO-041
// @requirement REQ-STUDIO-044
// @spec SPEC-STUDIO-20261225-2
// @spec SPEC-STUDIO-20261227
// @design design-studio-ui-architecture
// CHG-V020-02 & CHG-V020-03 & W2.3/W2.4：独立发流控制器、单仓 2 路并发冷读 SSE、原地宿主徽标与观察属性同步。

import { t, resolveServerMessage } from '../../i18n.mjs';
import { createDom } from './shared-dom.mjs';
import { ensureCleanShellState, formatStudioHostLabel, getOrCreateRepoSlot, setRepoSlot } from './state-and-tree.mjs';
import {
  beginSendingPendingWindow,
  bumpDialogueEpoch,
  clearSendingPendingWindow,
  ensureSessionBucket,
  getDialogueEpoch,
  reconcileStartedSessionBucket,
  routeStreamPayloadToBucket,
} from './dialogue-mod-composer-keys.mjs';
import { applyStageObservationAttributes, deriveStageObservation } from './stage-observation.mjs';
import { MAX_AUTO_RECONNECTS, createAuthoritativeStreamMonitor, generateClientTurnId } from './dialogue-stream-monitor.mjs';
import { applyAuthoritativeTurnSnapshot, isAssistantTurnMissingRealText } from './state-tree-session-packs.mjs';
export * from './dialogue-stream-monitor.mjs';

export const MAX_CONCURRENT_COLD_READ_PER_REPO = 2;
let localTurnSeq = 0;

export function countActiveColdReadStreams(dlg, repoId) {
  if (!dlg || typeof dlg !== 'object') return 0;
  const rid = String(repoId || '').trim();
  const streams = dlg.coldReviewStreamsBySessionId && typeof dlg.coldReviewStreamsBySessionId === 'object'
    ? Object.values(dlg.coldReviewStreamsBySessionId)
    : [];
  let active = 0;
  for (const entry of streams) {
    if (!entry || entry.active === false) continue;
    if (!rid || !entry.repoId || String(entry.repoId) === rid) active += 1;
  }
  const pending = Number(dlg._coldReadPendingCountByRepo?.[rid] || 0);
  return active + (Number.isFinite(pending) && pending > 0 ? pending : 0);
}

/**
 * 原地同步流式气泡宿主徽标、顶栏会话宿主名与 #cleanShellHost 8 项 data-studio-* 观察属性（严禁 replaceChildren）。
 */
export function syncActiveRunAndHostInPlace({
  doc = typeof document !== 'undefined' ? document : null,
  host = null,
  state = null,
  dlg = null,
  curRepoId = '',
  turn = null,
  started = null,
  activeMeta = null,
  isViewing = true,
} = {}) {
  const nextRunId = started?.runId || turn?.runId || null;
  const nextHostId = started?.hostId || turn?.hostId || activeMeta?.hostId || null;
  const nextModelId = started?.modelId || turn?.modelId || activeMeta?.modelId || null;
  if (turn && typeof turn === 'object') {
    if (nextRunId) turn.runId = nextRunId;
    if (nextHostId) turn.hostId = nextHostId;
    if (nextModelId) turn.modelId = nextModelId;
  }
  if (isViewing && dlg && typeof dlg === 'object') {
    if (nextRunId) dlg.activeRunId = nextRunId;
    if (curRepoId && dlg.activeSessionMetaByRepo?.[curRepoId]) {
      if (nextHostId) dlg.activeSessionMetaByRepo[curRepoId].hostId = nextHostId;
      if (nextModelId) dlg.activeSessionMetaByRepo[curRepoId].modelId = nextModelId;
    }
  }
  const searchRoot = host || doc;
  if (isViewing && searchRoot && nextHostId) {
    const hostLabel = formatStudioHostLabel(nextHostId);
    if (turn?.id) {
      const bubbleBadge = searchRoot.querySelector?.(`[data-clean-turn-host-badge="${turn.id}"]`)
        || doc?.querySelector?.(`[data-clean-turn-host-badge="${turn.id}"]`)
        || null;
      if (bubbleBadge) {
        bubbleBadge.textContent = hostLabel;
        bubbleBadge.setAttribute?.('data-host-id', String(nextHostId));
      }
    }
    const topbarHostEl = searchRoot.querySelector?.('[data-testid="session-topbar-host-badge"]')
      || doc?.querySelector?.('[data-testid="session-topbar-host-badge"]')
      || null;
    if (topbarHostEl) {
      topbarHostEl.setAttribute?.('data-host-id', String(nextHostId));
      topbarHostEl.setAttribute?.('data-host-label', hostLabel);
      topbarHostEl.title = nextModelId
        ? t('dialogue.topbar_engine_title_with_model', { host: hostLabel, model: nextModelId })
        : t('dialogue.topbar_engine_title', { host: hostLabel });
    }
    const topbarHostNameEl = searchRoot.querySelector?.('[data-testid="session-topbar-host-name"]')
      || doc?.querySelector?.('[data-testid="session-topbar-host-name"]')
      || null;
    if (topbarHostNameEl) topbarHostNameEl.textContent = hostLabel;
  }
  const cleanHostEl = doc?.getElementById?.('cleanShellHost') || doc?.querySelector?.('#cleanShellHost') || null;
  if (cleanHostEl && state) {
    const obs = deriveStageObservation({
      state,
      snap: state?.snap || null,
      repoId: curRepoId || state?.repoId || '',
      cleanTab: state?.cleanTab || 'dialogue',
      ...(isViewing && nextRunId ? { activeRunId: String(nextRunId) } : {}),
    });
    applyStageObservationAttributes(cleanHostEl, obs);
  }
}

/**
 * 渲染轻量非阻断连接状态条与降级后「恢复执行模式」入口（SPEC §4.2 / §4.6）。
 */
export function renderStreamConnectionStatusBar(doc, {
  status = null,
  downgradedExec = null,
  onManualReconnect = null,
  onRestoreExec = null,
} = {}) {
  if (!doc) return null;
  const isDegraded = Boolean(status?.degraded);
  const showRestore = Boolean(downgradedExec?.showRestoreCta);
  if (!isDegraded && !showRestore) return null;
  const { mk, testBtn } = createDom(doc);

  const bar = mk('div', null, 'st-notice-banner is-warn st-stream-conn-status-bar');
  bar.setAttribute('data-testid', 'stream-connection-status-bar');
  bar.setAttribute('role', 'status');
  bar.setAttribute('aria-live', 'polite');

  const msgWrap = mk('div', null, 'st-stream-conn-status-text');
  if (isDegraded) {
    const secs = Math.max(0, Number(status?.elapsedSinceUpdateSec) || 0);
    const attempts = Math.max(0, Number(status?.reconnectAttempts) || 0);
    const maxAttempts = Math.max(1, Number(status?.maxAutoReconnects) || MAX_AUTO_RECONNECTS);
    msgWrap.append(
      mk('span', t('dialogue.stream_degraded_polling_status', { seconds: secs, attempts: attempts, max: maxAttempts })),
    );
  }
  if (showRestore) {
    msgWrap.append(
      mk('span', t('dialogue.stream_downgraded_readonly_notice')),
    );
  }
  bar.append(msgWrap);

  const actWrap = mk('div', null, 'st-graph-controls st-stream-conn-actions');
  if (isDegraded && typeof onManualReconnect === 'function') {
    const recBtn = testBtn(
      t('dialogue.stream_manual_reconnect_btn'),
      'stream-manual-reconnect-btn',
      'st-btn st-btn-xs st-touch-target-44',
      () => onManualReconnect(),
    );
    actWrap.append(recBtn);
  }
  if (showRestore && typeof onRestoreExec === 'function') {
    const restoreBtn = testBtn(
      t('dialogue.stream_restore_exec_mode_btn'),
      'stream-restore-exec-btn',
      'st-btn st-btn-amber st-btn-xs st-touch-target-44',
      () => onRestoreExec(),
    );
    restoreBtn.setAttribute('data-dispatch', 'exec');
    actWrap.append(restoreBtn);
  }
  if (actWrap.children?.length > 0) bar.append(actWrap);
  return bar;
}

/**
 * 独立发流控制器（SPEC §5.2）：不依赖阶段① dialogue-mod-composer.mjs 挂载即可派发冷读与会话发流，
 * 具备冷读 single-flight 防连击与跨仓 null-proto 安全槽位访问。
 */
export function createDialogueSendController({
  state,
  dlg: dlgArg = null,
  curRepoId = 'default',
  apiPost = null,
  apiJson = null,
  EventSourceCtor = typeof EventSource !== 'undefined' ? EventSource : null,
  doc = typeof document !== 'undefined' ? document : null,
  onToast = null,
  onSessionsChanged = null,
  onRefreshEnvAndRail = null,
  onRerender = null,
  onConnectionStatusChange = null,
} = {}) {
  const cleanShell = state ? ensureCleanShellState(state) : null;
  const dlg = dlgArg || cleanShell?.dialogue || {};
  const repoId = String(curRepoId || state?.repoId || 'default');

  const dispatchPrompt = async (rawPrompt, sendExtra = {}) => {
    const prompt = String(rawPrompt ?? '').trim();
    if (!prompt || typeof apiPost !== 'function') return { ok: false, skipped: true };
    const isColdRead = (sendExtra.role === 'review') || Boolean(sendExtra.coldReviewTargetPaths?.length);

    const targetsKey = Array.isArray(sendExtra.coldReviewTargetPaths) && sendExtra.coldReviewTargetPaths.length > 0
      ? [...sendExtra.coldReviewTargetPaths].sort().join('|')
      : (Array.isArray(sendExtra.reviewTargets) && sendExtra.reviewTargets.length > 0
        ? [...sendExtra.reviewTargets].sort().join('|')
        : prompt.slice(0, 120));
    const launchKey = `${repoId}::${targetsKey}`;

    if (isColdRead) {
      if (!dlg.coldReadInFlightByRepo) dlg.coldReadInFlightByRepo = Object.create(null);
      if (dlg.coldReadInFlightByRepo[launchKey]) return dlg.coldReadInFlightByRepo[launchKey];
      const activeColdCount = countActiveColdReadStreams(dlg, repoId);
      if (activeColdCount >= MAX_CONCURRENT_COLD_READ_PER_REPO) {
        onToast?.(t('dialogue.cold_review_concurrent_limit_hint', {
          running: activeColdCount,
          max: MAX_CONCURRENT_COLD_READ_PER_REPO,
        }), { tone: 'warn' });
        return {
          ok: false,
          skipped: true,
          code: 'COLD_READ_CONCURRENCY_LIMIT',
          limit: MAX_CONCURRENT_COLD_READ_PER_REPO,
        };
      }
    }

    const executeColdRead = async () => {
      dlg._coldReadPendingCountByRepo = dlg._coldReadPendingCountByRepo || Object.create(null);
      dlg._coldReadPendingCountByRepo[repoId] = (Number(dlg._coldReadPendingCountByRepo[repoId]) || 0) + 1;
      const turnId = String(sendExtra.turnId || generateClientTurnId('turn'));
      const retryOf = sendExtra.retryOf ? String(sendExtra.retryOf) : undefined;
      const nowMs = Date.now();
      const plannedStreamSeq = (Number(dlg._coldReadStreamSeq) || 0) + 1;
      dlg._coldReadStreamSeq = plannedStreamSeq;
      const seqId = ++localTurnSeq;
      const resolvedTitle = String(sendExtra.title || prompt.slice(0, 14)).trim();
      const userTurn = { id: `u-${nowMs}-${seqId}`, role: 'user', text: prompt, turnId };
      const assistantTurn = {
        id: `a-${nowMs}-${seqId}`,
        role: 'assistant',
        thought: t('dialogue.in_progress_project_dir_context'),
        thoughtIsPlaceholder: true,
        startedAt: nowMs,
        thoughtSeconds: '0.3',
        text: '',
        userPrompt: prompt,
        turnId,
        ...(retryOf ? { retryOf } : {}),
        dispatchTier: sendExtra.dispatchTier || 'think',
        toolProfile: sendExtra.toolProfile || 'readonly',
        runId: null,
        isStreaming: true,
        hostId: sendExtra.hostId || 'auto',
        ...(sendExtra.modelId ? { modelId: sendExtra.modelId } : {}),
      };
      let pendingReleased = false;
      const releasePending = () => {
        if (pendingReleased) return;
        pendingReleased = true;
        dlg._coldReadPendingCountByRepo[repoId] = Math.max(0, (Number(dlg._coldReadPendingCountByRepo[repoId]) || 1) - 1);
      };
      try {
        const started = await apiPost('/api/studio/sessions/send', {
          repo: repoId,
          sessionId: undefined,
          turnId,
          ...(retryOf ? { retryOf } : {}),
          hostId: sendExtra.hostId || 'auto',
          ...(sendExtra.modelId ? { modelId: sendExtra.modelId } : {}),
          dispatchTier: sendExtra.dispatchTier || 'think',
          toolProfile: sendExtra.toolProfile || 'readonly',
          role: 'review',
          addDirs: Array.isArray(sendExtra.addDirs) ? sendExtra.addDirs : [],
          anchor: sendExtra.anchor || undefined,
          title: resolvedTitle,
          ...(Array.isArray(sendExtra.reviewTargets) ? { reviewTargets: sendExtra.reviewTargets } : {}),
          ...(Array.isArray(sendExtra.coldReviewTargetPaths) && sendExtra.coldReviewTargetPaths.length > 0
            ? { coldReviewTargetPaths: sendExtra.coldReviewTargetPaths }
            : {}),
          streamSeq: plannedStreamSeq,
          prompt,
          message: prompt,
        });
        const targetSid = String(started?.sessionId || `cold-${nowMs}-${seqId}`).trim();
        const liveBucket = ensureSessionBucket(dlg, repoId, targetSid);
        liveBucket.turns.push(userTurn, assistantTurn);
        assistantTurn.runId = started?.runId || null;
        assistantTurn.serverSessionId = targetSid;
        if (started?.hostId) assistantTurn.hostId = started.hostId;
        if (started?.modelId || sendExtra.modelId) assistantTurn.modelId = started?.modelId || sendExtra.modelId;
        const mySeq = (liveBucket.streamSeq = plannedStreamSeq);
        liveBucket.activeRunId = started?.runId || null;
        liveBucket.streamingActive = true;
        dlg.coldReviewMetaBySessionId = dlg.coldReviewMetaBySessionId || Object.create(null);
        const coldMeta = {
          ...(sendExtra.coldReviewMeta || {}),
          repoId,
          sessionId: targetSid,
          runId: started?.runId || null,
          reviewerHostId: started?.hostId || sendExtra.hostId || 'auto',
          reviewerModelId: started?.modelId || sendExtra.modelId || null,
        };
        dlg.coldReviewMetaBySessionId[targetSid] = coldMeta;
        liveBucket.meta = {
          sessionId: targetSid,
          hostId: coldMeta.reviewerHostId,
          ...(coldMeta.reviewerModelId ? { modelId: coldMeta.reviewerModelId } : {}),
          role: 'review',
          title: resolvedTitle,
          coldReviewMeta: coldMeta,
        };
        if (dlg.streamingBySessionId) dlg.streamingBySessionId[targetSid] = true;

        const clearColdStreamSlot = () => {
          if (dlg.coldReviewStreamsBySessionId && Object.hasOwn(dlg.coldReviewStreamsBySessionId, targetSid)) {
            dlg.coldReviewStreamsBySessionId[targetSid].active = false;
            delete dlg.coldReviewStreamsBySessionId[targetSid];
          }
          if (dlg.streamingBySessionId) dlg.streamingBySessionId[targetSid] = false;
        };

        if (started?.streamUrl && typeof EventSourceCtor === 'function') {
          const route = applyFn => routeStreamPayloadToBucket(dlg, {
            repoId,
            sessionId: targetSid,
            runId: started.runId || null,
            streamSeq: mySeq,
            applyFn,
          });
          const monitor = createAuthoritativeStreamMonitor({
            streamUrl: started.streamUrl,
            repoId,
            runId: started.runId || '',
            sessionId: targetSid,
            isColdRead: true,
            EventSourceCtor,
            apiJson,
            doc,
            events: {
              thought_delta(ev) {
                route(() => {
                  try {
                    const d = JSON.parse(ev.data || '{}');
                    const piece = String(d.delta ?? d.deltaText ?? '');
                    if (piece) {
                      assistantTurn.thought = assistantTurn.thoughtIsPlaceholder ? piece : `${assistantTurn.thought}${piece}`;
                      assistantTurn.thoughtIsPlaceholder = false;
                    }
                  } catch {}
                });
              },
              message_delta(ev) {
                route(() => {
                  try {
                    const d = JSON.parse(ev.data || '{}');
                    const piece = String(d.delta ?? d.deltaText ?? '');
                    if (piece) assistantTurn.text = `${assistantTurn.text}${piece}`;
                  } catch {}
                });
              },
              message_reset(ev) {
                route(() => {
                  try {
                    const d = JSON.parse(ev.data || '{}');
                    if (typeof d.assistantText === 'string') assistantTurn.text = d.assistantText;
                  } catch {}
                });
              },
              turn_complete(ev) {
                try {
                  route(b => {
                    try {
                      const d = JSON.parse(ev.data || '{}');
                      if (typeof d.assistantText === 'string' && d.assistantText.trim()) {
                        assistantTurn.text = d.assistantText.trim();
                      }
                      if (d.stopReason) assistantTurn.stopReason = d.stopReason;
                      if (d.txnId) assistantTurn.txnId = d.txnId;
                      if (Array.isArray(d.changes)) assistantTurn.changes = d.changes;
                      if (Array.isArray(d.restoredDerivedFiles) && d.restoredDerivedFiles.length > 0) assistantTurn.restoredDerivedFiles = d.restoredDerivedFiles;
                      if (Array.isArray(d.restoredOutOfScopeFiles) && d.restoredOutOfScopeFiles.length > 0) {
                        assistantTurn.restoredOutOfScopeFiles = d.restoredOutOfScopeFiles;
                        assistantTurn.outOfScopeWriteAlert = true;
                      }
                    } catch {}
                    b.streamingActive = false;
                    b.activeRunId = null;
                    assistantTurn.isStreaming = false;
                  });
                } finally {
                  liveBucket.streamingActive = false;
                  liveBucket.activeRunId = null;
                  assistantTurn.isStreaming = false;
                  clearColdStreamSlot();
                }
              },
            },
            onStatusChange: st => {
              if (dlg.connectionStatusByRepo) setRepoSlot(dlg.connectionStatusByRepo, repoId, st);
              onConnectionStatusChange?.(st);
            },
            onTranscriptGapFill: payload => {
              applyAuthoritativeTurnSnapshot(assistantTurn, payload?.snapshot || payload);
              dlg.turnRenderers?.get?.(assistantTurn.id)?.update?.(assistantTurn.text, { isFinal: true });
              onRerender?.();
            },
            onTerminalRefresh: async termPayload => {
              try {
                applyAuthoritativeTurnSnapshot(assistantTurn, termPayload?.snapshot || termPayload);
                dlg.turnRenderers?.get?.(assistantTurn.id)?.update?.(assistantTurn.text, { isFinal: true });
              } finally {
                liveBucket.streamingActive = false;
                liveBucket.activeRunId = null;
                assistantTurn.isStreaming = false;
                clearColdStreamSlot();
              }
              if (dlg._stage2ColdSessionsHydratedByRepo) delete dlg._stage2ColdSessionsHydratedByRepo[repoId];
              onSessionsChanged?.();
              await Promise.resolve(onRefreshEnvAndRail?.());
              onRerender?.();
            },
            onDispose: () => {
              liveBucket.streamingActive = false;
              liveBucket.activeRunId = null;
              assistantTurn.isStreaming = false;
              clearColdStreamSlot();
            },
          });
          dlg.coldReviewStreamsBySessionId = dlg.coldReviewStreamsBySessionId || Object.create(null);
          dlg.coldReviewStreamsBySessionId[targetSid] = {
            sessionId: targetSid,
            runId: started.runId || null,
            repoId,
            eventSource: monitor,
            monitor,
            active: true,
            startedAt: nowMs,
          };
          liveBucket.streamMonitor = monitor;
          liveBucket.eventSource = monitor;
          releasePending();
          monitor.start();
          onRerender?.();
        } else {
          releasePending();
          liveBucket.streamingActive = false;
          liveBucket.activeRunId = null;
          assistantTurn.isStreaming = false;
          assistantTurn.text = started?.reply || started?.message || '';
          clearColdStreamSlot();
          onSessionsChanged?.();
          await Promise.resolve(onRefreshEnvAndRail?.());
          onRerender?.();
        }
        return { ok: true, sessionId: targetSid, runId: started?.runId || null, turnId };
      } catch (err) {
        releasePending();
        const errText = resolveServerMessage(err, 'dialogue.composer_engine_status_fallback');
        onToast?.(errText, { tone: 'warn' });
        onRerender?.();
        return { ok: false, error: err, turnId };
      }
    };

    const execute = async () => {
      const sidAtStart = (dlg.activeSessionByRepo && dlg.activeSessionByRepo[repoId]) || dlg.activeSessionId || null;
      const startBucket = ensureSessionBucket(dlg, repoId, sidAtStart);
      if (startBucket.streamingActive) {
        return { ok: false, skipped: true, reason: 'already_streaming' };
      }

      const turnId = String(sendExtra.turnId || generateClientTurnId('turn'));
      const retryOf = sendExtra.retryOf ? String(sendExtra.retryOf) : undefined;
      const nowMs = Date.now();
      const sendEpoch = bumpDialogueEpoch(dlg, 'new_send');
      dlg.lastStreamActivityAt = nowMs;
      const pendingWindow = beginSendingPendingWindow(dlg, { repoId, sessionId: sidAtStart, epoch: sendEpoch, nowMs });
      const seqId = ++localTurnSeq;
      const activeMeta = (dlg.activeSessionMetaByRepo && dlg.activeSessionMetaByRepo[repoId]) || {};
      const resolvedTitle = String(sendExtra.title || activeMeta.title || prompt.slice(0, 14)).trim();
      const userTurn = { id: `u-${nowMs}-${seqId}`, role: 'user', text: prompt, turnId };
      const assistantTurn = {
        id: `a-${nowMs}-${seqId}`,
        role: 'assistant',
        thought: t('dialogue.in_progress_project_dir_context'),
        thoughtIsPlaceholder: true,
        startedAt: nowMs,
        thoughtSeconds: '0.3',
        text: '',
        userPrompt: prompt,
        turnId,
        ...(retryOf ? { retryOf } : {}),
        dispatchTier: sendExtra.dispatchTier || 'think',
        toolProfile: sendExtra.toolProfile || ((sendExtra.dispatchTier || 'think') === 'exec' ? 'code_and_test' : 'readonly'),
        runId: null,
        isStreaming: true,
        hostId: sendExtra.hostId || activeMeta.hostId || 'auto',
      };
      startBucket.turns.push(userTurn, assistantTurn);
      if (dlg.turnsByRepo) setRepoSlot(dlg.turnsByRepo, repoId, startBucket.turns);
      if (startBucket.streamMonitor) {
        try { startBucket.streamMonitor.dispose(); } catch {}
        startBucket.streamMonitor = null;
      }
      if (startBucket.eventSource) {
        try { startBucket.eventSource.close(); } catch {}
        startBucket.eventSource = null;
      }
      const mySeq = (startBucket.streamSeq = (Number(startBucket.streamSeq) || 0) + 1);
      dlg.streamSeq = mySeq;
      startBucket.dialogueEpoch = sendEpoch;
      startBucket.streamingActive = true;
      dlg.streamingActive = true;
      dlg.lastStreamActivityAt = Date.now();
      onRerender?.();

      try {
        const started = await apiPost('/api/studio/sessions/send', {
          repo: repoId,
          sessionId: sidAtStart || undefined,
          turnId,
          ...(retryOf ? { retryOf } : {}),
          hostId: sendExtra.hostId || activeMeta.hostId || 'auto',
          ...(sendExtra.modelId || activeMeta.modelId ? { modelId: sendExtra.modelId || activeMeta.modelId } : {}),
          dispatchTier: sendExtra.dispatchTier || 'think',
          ...(sendExtra.toolProfile ? { toolProfile: sendExtra.toolProfile } : {}),
          role: sendExtra.role || activeMeta.role || undefined,
          anchor: sendExtra.anchor || activeMeta.anchor || undefined,
          title: resolvedTitle,
          ...(Array.isArray(sendExtra.reviewTargets) ? { reviewTargets: sendExtra.reviewTargets } : {}),
          streamSeq: mySeq,
          dialogueEpoch: sendEpoch,
          prompt,
          message: prompt,
        });
        if (getDialogueEpoch(dlg) !== sendEpoch) {
          clearSendingPendingWindow(dlg, pendingWindow);
          return { ok: false, stale: true, turnId };
        }

        const targetSid = started?.sessionId || sidAtStart;
        const liveBucket = targetSid
          ? reconcileStartedSessionBucket(dlg, repoId, sidAtStart, targetSid)
          : startBucket;
        assistantTurn.runId = started?.runId || null;
        assistantTurn.serverSessionId = targetSid || null;
        liveBucket.activeRunId = started?.runId || null;
        dlg.activeRunId = started?.runId || null;
        if (targetSid) {
          if (dlg.activeSessionByRepo) setRepoSlot(dlg.activeSessionByRepo, repoId, targetSid);
          dlg.activeSessionId = targetSid;
          const nextMeta = {
            ...activeMeta,
            sessionId: targetSid,
            hostId: started?.hostId || sendExtra.hostId || activeMeta.hostId || 'auto',
            ...(started?.modelId || sendExtra.modelId ? { modelId: started?.modelId || sendExtra.modelId } : {}),
            role: sendExtra.role || activeMeta.role || undefined,
            title: resolvedTitle,
          };
          liveBucket.meta = nextMeta;
          if (dlg.activeSessionMetaByRepo) setRepoSlot(dlg.activeSessionMetaByRepo, repoId, nextMeta);
          if (dlg.streamingBySessionId) dlg.streamingBySessionId[targetSid] = true;
        }
        syncActiveRunAndHostInPlace({
          doc,
          state,
          dlg,
          curRepoId: repoId,
          turn: assistantTurn,
          started,
          activeMeta: liveBucket.meta || activeMeta,
          isViewing: true,
        });

        if (started?.streamUrl && typeof EventSourceCtor === 'function') {
          clearSendingPendingWindow(dlg, pendingWindow);
          const route = applyFn => routeStreamPayloadToBucket(dlg, {
            repoId,
            sessionId: targetSid,
            runId: started.runId || null,
            streamSeq: mySeq,
            dialogueEpoch: sendEpoch,
            applyFn,
          });
          const monitor = createAuthoritativeStreamMonitor({
            streamUrl: started.streamUrl,
            repoId,
            runId: started.runId || '',
            sessionId: targetSid || '',
            isColdRead: false,
            EventSourceCtor,
            apiJson,
            doc,
            events: {
              thought_delta(ev) {
                route(() => {
                  try {
                    const d = JSON.parse(ev.data || '{}');
                    const piece = String(d.delta ?? d.deltaText ?? '');
                    if (piece) {
                      assistantTurn.thought = assistantTurn.thoughtIsPlaceholder ? piece : `${assistantTurn.thought}${piece}`;
                      assistantTurn.thoughtIsPlaceholder = false;
                    }
                  } catch {}
                });
              },
              message_delta(ev) {
                route(() => {
                  try {
                    const d = JSON.parse(ev.data || '{}');
                    const piece = String(d.delta ?? d.deltaText ?? '');
                    if (piece) assistantTurn.text = `${assistantTurn.text}${piece}`;
                  } catch {}
                });
              },
              message_reset(ev) {
                route(() => {
                  try {
                    const d = JSON.parse(ev.data || '{}');
                    if (typeof d.assistantText === 'string') assistantTurn.text = d.assistantText;
                  } catch {}
                });
              },
              turn_complete(ev) {
                route(b => {
                  try {
                    const d = JSON.parse(ev.data || '{}');
                    if (typeof d.assistantText === 'string' && d.assistantText.trim()) {
                      assistantTurn.text = d.assistantText.trim();
                    }
                    if (d.stopReason) assistantTurn.stopReason = d.stopReason;
                    if (d.txnId) assistantTurn.txnId = d.txnId;
                    if (Array.isArray(d.changes)) assistantTurn.changes = d.changes;
                    if (Array.isArray(d.restoredDerivedFiles) && d.restoredDerivedFiles.length > 0) assistantTurn.restoredDerivedFiles = d.restoredDerivedFiles;
                    if (Array.isArray(d.restoredOutOfScopeFiles) && d.restoredOutOfScopeFiles.length > 0) {
                      assistantTurn.restoredOutOfScopeFiles = d.restoredOutOfScopeFiles;
                      assistantTurn.outOfScopeWriteAlert = true;
                    }
                  } catch {}
                  b.streamingActive = false;
                  b.activeRunId = null;
                  assistantTurn.isStreaming = false;
                  if (targetSid && dlg.streamingBySessionId) dlg.streamingBySessionId[targetSid] = false;
                });
              },
            },
            onStatusChange: st => {
              if (getDialogueEpoch(dlg) !== sendEpoch) return;
              if (dlg.connectionStatusByRepo) setRepoSlot(dlg.connectionStatusByRepo, repoId, st);
              onConnectionStatusChange?.(st);
            },
            onTranscriptGapFill: payload => {
              if (getDialogueEpoch(dlg) !== sendEpoch) return;
              applyAuthoritativeTurnSnapshot(assistantTurn, payload?.snapshot || payload);
              dlg.turnRenderers?.get?.(assistantTurn.id)?.update?.(assistantTurn.text, { isFinal: true });
              onRerender?.();
            },
            onTerminalRefresh: async termPayload => {
              if (getDialogueEpoch(dlg) !== sendEpoch) return;
              applyAuthoritativeTurnSnapshot(assistantTurn, termPayload?.snapshot || termPayload);
              dlg.turnRenderers?.get?.(assistantTurn.id)?.update?.(assistantTurn.text, { isFinal: true });
              liveBucket.streamingActive = false;
              liveBucket.activeRunId = null;
              dlg.streamingActive = false;
              dlg.activeRunId = null;
              assistantTurn.isStreaming = false;
              if (targetSid && dlg.streamingBySessionId) dlg.streamingBySessionId[targetSid] = false;
              onSessionsChanged?.();
              await Promise.resolve(onRefreshEnvAndRail?.());
              if (getDialogueEpoch(dlg) !== sendEpoch) return;
              onRerender?.();
            },
          });
          liveBucket.streamMonitor = monitor;
          liveBucket.eventSource = monitor;
          dlg.eventSource = monitor;
          monitor.start();
        } else {
          clearSendingPendingWindow(dlg, pendingWindow);
          liveBucket.streamingActive = false;
          liveBucket.activeRunId = null;
          dlg.streamingActive = false;
          dlg.activeRunId = null;
          assistantTurn.isStreaming = false;
          assistantTurn.text = started?.reply || started?.message || '';
          onSessionsChanged?.();
          await Promise.resolve(onRefreshEnvAndRail?.());
          if (getDialogueEpoch(dlg) !== sendEpoch) return { ok: false, stale: true, turnId };
          onRerender?.();
        }
        return { ok: true, sessionId: targetSid, runId: started?.runId || null, turnId };
      } catch (err) {
        clearSendingPendingWindow(dlg, pendingWindow);
        if (getDialogueEpoch(dlg) !== sendEpoch) return { ok: false, stale: true, turnId };
        startBucket.streamingActive = false;
        startBucket.activeRunId = null;
        dlg.streamingActive = false;
        dlg.activeRunId = null;
        assistantTurn.isStreaming = false;
        assistantTurn.failed = true;
        assistantTurn.text = resolveServerMessage(err, 'dialogue.composer_engine_status_fallback');
        onToast?.(assistantTurn.text, { tone: 'warn' });
        onRerender?.();
        return { ok: false, error: err, turnId };
      }
    };

    const promise = isColdRead ? executeColdRead() : execute();
    if (isColdRead && dlg.coldReadInFlightByRepo) {
      dlg.coldReadInFlightByRepo[launchKey] = promise;
      promise.finally(() => {
        if (dlg.coldReadInFlightByRepo[launchKey] === promise) {
          delete dlg.coldReadInFlightByRepo[launchKey];
        }
      });
    }
    return promise;
  };

  return { dispatchPrompt };
}

/**
 * 供阶段②冷读启动按钮直接调用的独立发流入口（无视阶段① composer 是否已挂载），
 * 维护单仓 2 路并发上限与同目标防连击，绝不关闭或覆盖既有冷读 SSE 流。
 */
export async function launchIndependentColdReadSession({
  state,
  dlg: dlgArg = null,
  curRepoId = 'default',
  prompt,
  sendExtra = {},
  apiPost = null,
  apiJson = null,
  EventSourceCtor = typeof EventSource !== 'undefined' ? EventSource : null,
  doc = typeof document !== 'undefined' ? document : null,
  onToast = null,
  onSessionsChanged = null,
  onRefreshEnvAndRail = null,
  onRerender = null,
} = {}) {
  const cleanShell = state ? ensureCleanShellState(state) : null;
  const dlg = dlgArg || cleanShell?.dialogue || {};
  const repoId = String(curRepoId || state?.repoId || 'default');
  const activeColdCount = countActiveColdReadStreams(dlg, repoId);
  if (activeColdCount >= MAX_CONCURRENT_COLD_READ_PER_REPO) {
    onToast?.(t('dialogue.cold_review_concurrent_limit_hint', {
      running: activeColdCount,
      max: MAX_CONCURRENT_COLD_READ_PER_REPO,
    }), { tone: 'warn' });
    return {
      ok: false,
      skipped: true,
      code: 'COLD_READ_CONCURRENCY_LIMIT',
      limit: MAX_CONCURRENT_COLD_READ_PER_REPO,
    };
  }
  const hasCustomMockTrigger = typeof dlg._triggerDialogueSend === 'function'
    && (!dlg._triggerDialogueSend._isStudioComposerTrigger || typeof apiPost !== 'function');
  if (hasCustomMockTrigger) {
    const slot = getOrCreateRepoSlot(dlg.activeSessionMetaByRepo, repoId, () => ({}));
    if (sendExtra.title) slot.title = sendExtra.title;
    if (sendExtra.role) slot.role = sendExtra.role;
    const p = Promise.resolve(dlg._triggerDialogueSend(prompt, {
      ...sendExtra,
      role: sendExtra.role || 'review',
      toolProfile: sendExtra.toolProfile || 'readonly',
      dispatchTier: sendExtra.dispatchTier || 'think',
    }));
    return p;
  }

  const controller = createDialogueSendController({
    state,
    dlg,
    curRepoId: repoId,
    apiPost,
    apiJson,
    EventSourceCtor,
    doc,
    onToast,
    onSessionsChanged,
    onRefreshEnvAndRail,
    onRerender,
  });
  return controller.dispatchPrompt(prompt, {
    ...sendExtra,
    role: sendExtra.role || 'review',
    toolProfile: sendExtra.toolProfile || 'readonly',
    dispatchTier: sendExtra.dispatchTier || 'think',
  });
}
