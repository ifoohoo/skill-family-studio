// @requirement REQ-STUDIO-041
// @spec SPEC-STUDIO-20261225-2
// @design design-studio-ui-architecture
// CHG-V020-02 & CHG-V020-03：独立发流控制器、连接降级状态条与阶段②冷读单飞幂等启动。

import { t, resolveServerMessage } from '../../i18n.mjs';
import { createDom } from './shared-dom.mjs';
import { ensureCleanShellState, getOrCreateRepoSlot, setRepoSlot } from './state-and-tree.mjs';
import { ensureSessionBucket, reconcileStartedSessionBucket, routeStreamPayloadToBucket } from './dialogue-mod-composer-keys.mjs';
import { MAX_AUTO_RECONNECTS, createAuthoritativeStreamMonitor, generateClientTurnId } from './dialogue-stream-monitor.mjs';
export * from './dialogue-stream-monitor.mjs';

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

    if (isColdRead && dlg.coldReadInFlightByRepo) {
      const existing = dlg.coldReadInFlightByRepo[repoId];
      if (existing) return existing;
    }

    const execute = async () => {
      const sidAtStart = (dlg.activeSessionByRepo && dlg.activeSessionByRepo[repoId]) || dlg.activeSessionId || null;
      const startBucket = ensureSessionBucket(dlg, repoId, sidAtStart);
      if (startBucket.streamingActive && !isColdRead) {
        return { ok: false, skipped: true, reason: 'already_streaming' };
      }

      const turnId = String(sendExtra.turnId || generateClientTurnId('turn'));
      const retryOf = sendExtra.retryOf ? String(sendExtra.retryOf) : undefined;
      const nowMs = Date.now();
      const activeMeta = (dlg.activeSessionMetaByRepo && dlg.activeSessionMetaByRepo[repoId]) || {};
      const resolvedTitle = String(sendExtra.title || activeMeta.title || prompt.slice(0, 14)).trim();
      const userTurn = { id: `u-${nowMs}`, role: 'user', text: prompt, turnId };
      const assistantTurn = {
        id: `a-${nowMs}`,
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
      startBucket.streamingActive = true;
      dlg.streamingActive = true;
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
          ...(Array.isArray(sendExtra.coldReviewTargetPaths) && sendExtra.coldReviewTargetPaths.length > 0
            ? { coldReviewTargetPaths: sendExtra.coldReviewTargetPaths }
            : {}),
          prompt,
          message: prompt,
        });

        const targetSid = started?.sessionId || sidAtStart;
        const liveBucket = targetSid
          ? reconcileStartedSessionBucket(dlg, repoId, sidAtStart, targetSid)
          : startBucket;
        assistantTurn.runId = started?.runId || null;
        assistantTurn.serverSessionId = targetSid || null;
        liveBucket.activeRunId = started?.runId || null;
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
            sessionId: targetSid || '',
            isColdRead,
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
                  } catch {}
                  b.streamingActive = false;
                  b.activeRunId = null;
                  assistantTurn.isStreaming = false;
                  if (targetSid && dlg.streamingBySessionId) dlg.streamingBySessionId[targetSid] = false;
                });
              },
            },
            onStatusChange: st => {
              if (dlg.connectionStatusByRepo) setRepoSlot(dlg.connectionStatusByRepo, repoId, st);
              onConnectionStatusChange?.(st);
            },
            onTranscriptGapFill: payload => {
              const snapText = String(payload?.snapshot?.assistantText || '').trim();
              if (snapText) {
                assistantTurn.text = snapText;
                onRerender?.();
              }
            },
            onTerminalRefresh: async () => {
              liveBucket.streamingActive = false;
              liveBucket.activeRunId = null;
              dlg.streamingActive = false;
              dlg.activeRunId = null;
              assistantTurn.isStreaming = false;
              if (targetSid && dlg.streamingBySessionId) dlg.streamingBySessionId[targetSid] = false;
              onSessionsChanged?.();
              await Promise.resolve(onRefreshEnvAndRail?.());
              onRerender?.();
            },
          });
          liveBucket.streamMonitor = monitor;
          liveBucket.eventSource = monitor;
          dlg.eventSource = monitor;
          monitor.start();
        } else {
          liveBucket.streamingActive = false;
          liveBucket.activeRunId = null;
          dlg.streamingActive = false;
          dlg.activeRunId = null;
          assistantTurn.isStreaming = false;
          assistantTurn.text = started?.reply || started?.message || '';
          onSessionsChanged?.();
          await Promise.resolve(onRefreshEnvAndRail?.());
          onRerender?.();
        }
        return { ok: true, sessionId: targetSid, runId: started?.runId || null, turnId };
      } catch (err) {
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

    const promise = execute();
    if (isColdRead && dlg.coldReadInFlightByRepo) {
      setRepoSlot(dlg.coldReadInFlightByRepo, repoId, promise);
      promise.finally(() => {
        if (dlg.coldReadInFlightByRepo[repoId] === promise) {
          delete dlg.coldReadInFlightByRepo[repoId];
        }
      });
    }
    return promise;
  };

  return { dispatchPrompt };
}

/**
 * 供阶段②冷读启动按钮直接调用的独立发流入口（无视阶段① composer 是否已挂载），
 * 强制以 single-flight 防连击，确保直接刷新 ?tab=requirements 点击冷读 100% 正常工作。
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
  if (dlg.coldReadInFlightByRepo && dlg.coldReadInFlightByRepo[repoId]) {
    return dlg.coldReadInFlightByRepo[repoId];
  }
  const slot = getOrCreateRepoSlot(dlg.activeSessionMetaByRepo, repoId, () => ({}));
  if (sendExtra.title) slot.title = sendExtra.title;
  if (sendExtra.role) slot.role = sendExtra.role;

  if (typeof dlg._triggerDialogueSend === 'function') {
    const p = Promise.resolve(dlg._triggerDialogueSend(prompt, {
      ...sendExtra,
      role: sendExtra.role || 'review',
      toolProfile: sendExtra.toolProfile || 'readonly',
      dispatchTier: sendExtra.dispatchTier || 'think',
    }));
    if (dlg.coldReadInFlightByRepo) {
      setRepoSlot(dlg.coldReadInFlightByRepo, repoId, p);
      p.finally(() => {
        if (dlg.coldReadInFlightByRepo[repoId] === p) {
          delete dlg.coldReadInFlightByRepo[repoId];
        }
      });
    }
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
