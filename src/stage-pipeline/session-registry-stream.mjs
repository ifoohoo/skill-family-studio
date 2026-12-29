// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027

/**
 * 流式事件帧发射器、SSE 订阅重放、运行中纠偏（steerRun）与进程树停机回收（abortRun）。
 */

import { sanitizeSegment } from './environment.mjs';
import {
  EXPLORE_STREAM_EVENT_TYPES,
  fallbackTerminateProcHandle,
} from './session-helpers.mjs';
import { evictHostPoolEntry, scrubTextWithWorktree } from './session-registry-store.mjs';
import {
  detectIsolatedToolBoundaryViolation,
  triggerIsolatedBoundaryCircuitBreaker,
} from './session-registry-isolation.mjs';

export function createRunEmitter(run, { rootReal, maxEventsPerRun }) {
  const scrubWithWorktree = (text) => scrubTextWithWorktree(text, rootReal, run);

  const emitFrame = (eventType, rawPayload = {}) => {
    const safeType = EXPLORE_STREAM_EVENT_TYPES.includes(eventType) ? eventType : 'message_delta';
    // 底层流驱动提前发出 turn_complete 时暂存，待 L2 事务落盘、v2 回写与会话持久化完成后统一合并下发
    if (safeType === 'turn_complete' && !rawPayload.__finalized) {
      run.deferredTurnCompletePayload = { ...rawPayload };
      if (rawPayload.usage) run.usage = rawPayload.usage;
      if (rawPayload.aborted) run.aborted = true;
      return null;
    }

    // 隔离评测流式越界审计：检查每个 tool_call 与 tool_call_update 的路径参数，命中主仓/runtime/越出隔离目录立即熔断
    if (
      run.isolatedWorkspaceRoot
      && !run.isolationViolated
      && (safeType === 'tool_call' || safeType === 'tool_call_update')
    ) {
      const violation = detectIsolatedToolBoundaryViolation(rawPayload, {
        isolatedDirReal: run.isolatedWorkspaceRoot,
        repoRootReal: rootReal,
        runtimeBase: run.layout?.runtimeBase || null,
        denyReadPaths: run.isolationDenyReadPaths || [],
      });
      if (violation) {
        triggerIsolatedBoundaryCircuitBreaker(run, violation);
        emitFrame('permission_denied', {
          toolName: String(rawPayload?.toolName || rawPayload?.name || 'isolated_boundary_guard'),
          sanitizedTarget: String(violation.target || 'out_of_bounds'),
          reason: `isolation_boundary_violated:${violation.reason}`,
        });
        return null;
      }
    }

    run.nextSeq += 1;
    run.stateRev = (Number(run.stateRev) || 0) + 1;
    const seq = run.nextSeq;
    const cleanRawPayload = { ...rawPayload };
    delete cleanRawPayload.__finalized;
    const payload = {
      schemaVersion: 1,
      ...cleanRawPayload,
      runId: run.runId,
      sessionId: run.sessionId,
      turnIndex: run.turnIndex,
      seq,
      at: cleanRawPayload.at || new Date().toISOString(),
    };

    if (typeof payload.deltaText === 'string') {
      payload.deltaText = scrubWithWorktree(payload.deltaText);
      if (payload.delta === undefined) payload.delta = payload.deltaText;
    }
    if (safeType === 'message_reset' && typeof payload.assistantText === 'string') {
      payload.assistantText = scrubWithWorktree(payload.assistantText);
    }
    if (typeof payload.outputPreview === 'string') {
      payload.outputPreview = scrubWithWorktree(payload.outputPreview);
    }
    if (typeof payload.sanitizedTarget === 'string') {
      payload.sanitizedTarget = scrubWithWorktree(payload.sanitizedTarget);
      if (payload.target === undefined) payload.target = payload.sanitizedTarget;
    }
    if (typeof payload.toolName === 'string' && payload.name === undefined) {
      payload.name = payload.toolName;
    }
    if (safeType === 'file_diff' && typeof payload.filePath === 'string') {
      if (payload.file === undefined) payload.file = payload.filePath;
      if (payload.additions !== undefined && payload.added === undefined) payload.added = payload.additions;
      if (payload.deletions !== undefined && payload.removed === undefined) payload.removed = payload.deletions;
    }

    if (safeType === 'thought_delta' && typeof payload.deltaText === 'string') {
      run.thoughtText += payload.deltaText;
    } else if (safeType === 'message_reset' && typeof payload.assistantText === 'string') {
      run.assistantText = payload.assistantText;
    } else if (safeType === 'message_delta' && typeof payload.deltaText === 'string') {
      run.assistantText += payload.deltaText;
    } else if (safeType === 'file_diff') {
      run.fileDiffs.push(payload);
      if (typeof run.activeMarkTouched === 'function') {
        const touched = payload.filePath || payload.file;
        if (typeof touched === 'string' && touched.trim()) run.activeMarkTouched(touched);
      }
    } else if ((safeType === 'tool_call' || safeType === 'tool_call_update') && typeof run.activeMarkTouched === 'function') {
      const touched = payload.filePath || payload.path;
      if (typeof touched === 'string' && touched.trim()) run.activeMarkTouched(touched);
    } else if (safeType === 'plan_update' && Array.isArray(payload.planItems)) {
      run.planItems = payload.planItems;
    } else if (safeType === 'permission_denied') {
      if (!Array.isArray(run.permissionDenials)) run.permissionDenials = [];
      run.permissionDenials.push({
        toolName: String(payload.toolName || payload.name || 'restricted_tool'),
        sanitizedTarget: String(payload.sanitizedTarget || payload.target || 'workspace'),
        reason: String(payload.reason || 'permission_denied'),
      });
    } else if (safeType === 'turn_complete') {
      run.turnCompleteEmitted = true;
      if (payload.usage) run.usage = payload.usage;
      if (payload.aborted) run.aborted = true;
    }

    const frameRecord = { seq, event: safeType, data: payload };
    run.events.push(frameRecord);
    if (run.events.length > maxEventsPerRun) {
      run.events.splice(0, run.events.length - maxEventsPerRun);
    }

    const sseBytes = `id: ${seq}\nevent: ${safeType}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const subRes of [...run.subscribers]) {
      try {
        subRes.write(sseBytes);
      } catch {
        run.subscribers.delete(subRes);
      }
    }
    return frameRecord;
  };

  return { scrubWithWorktree, emitFrame };
}

const TERMINAL_STREAM_STATUSES = new Set([
  'completed', 'succeeded', 'failed', 'aborted', 'canceled', 'cancelled', 'interrupted', 'timeout',
]);

export function getRunSnapshotFromMap(runs, runId) {
  const run = runs.get(String(runId ?? '').trim());
  if (!run) return null;
  const runState = String(run.status || 'running');
  return {
    runId: run.runId,
    sessionId: run.sessionId,
    rootDigest: run.rootDigest || null,
    repoId: run.repoId || null,
    bootId: run.bootId || null,
    stateRev: Number(run.stateRev) || 1,
    lastSeq: Number(run.nextSeq) || 0,
    runState,
    terminal: TERMINAL_STREAM_STATUSES.has(runState),
    turnIndex: run.turnIndex,
    hostId: run.hostId,
    hostResolvedFrom: run.hostResolvedFrom || 'auto',
    ...(run.preferredHostId ? { preferredHostId: run.preferredHostId } : {}),
    preferredHostUnavailable: Boolean(run.preferredHostUnavailable),
    track: run.track,
    status: runState,
    aborted: run.aborted,
    processGroupQuiescent: run.processGroupQuiescent,
    ...(run.isolationLevel ? { isolationLevel: run.isolationLevel } : {}),
    ...(run.sandboxTier ? { sandboxTier: run.sandboxTier } : {}),
    ...(run.isolationViolated ? { isolationViolated: true } : {}),
    txnId: run.txn?.txnId || null,
    txnStatus: run.txn?.status || null,
    eventsCount: run.events.length,
    assistantText: run.assistantText || '',
    thoughtText: run.thoughtText || '',
    createdAt: run.createdAt,
    finishedAt: run.finishedAt,
  };
}

/**
 * 订阅 SSE 标准化流事件并支持 Last-Event-ID 环形缓存断线重放，每 heartbeatIntervalMs（默认 5000ms）发射具名 event: heartbeat。
 */
export function subscribeRunStream(
  runs,
  { sessionId = null, runId, req = null, res, lastEventId = null, heartbeatIntervalMs = 5000, bootId = null } = {},
) {
  const cleanRunId = String(runId ?? '').trim();
  const run = cleanRunId ? runs.get(cleanRunId) : null;
  if (!run || (sessionId && run.sessionId !== sanitizeSegment(sessionId, sessionId))) {
    return {
      ok: false,
      statusCode: 404,
      error: `未找到指定的流式运行任务：${cleanRunId || ''}`,
    };
  }

  const parsedSeq = Number.parseInt(String(lastEventId ?? '').trim(), 10);
  const minSeq = Number.isInteger(parsedSeq) && parsedSeq >= 0 ? parsedSeq : 0;

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Content-Type-Options': 'nosniff',
  });

  for (const ev of run.events) {
    if (ev.seq > minSeq) {
      res.write(`id: ${ev.seq}\nevent: ${ev.event}\ndata: ${JSON.stringify(ev.data)}\n\n`);
    }
  }

  if (run.status !== 'running') {
    res.end();
    return { ok: true, finished: true };
  }

  run.subscribers.add(res);
  if (!run.pingTimers) run.pingTimers = new Set();
  const pingTimer = setInterval(() => {
    if (run.status !== 'running' || !run.subscribers.has(res)) {
      clearInterval(pingTimer);
      run.pingTimers?.delete(pingTimer);
      return;
    }
    try {
      const hbPayload = {
        schemaVersion: 1,
        bootId: run.bootId || bootId || null,
        runId: run.runId,
        sessionId: run.sessionId,
        lastSeq: Number(run.nextSeq) || 0,
        runState: String(run.status || 'running'),
        stateRev: Number(run.stateRev) || 1,
        serverTime: new Date().toISOString(),
      };
      // 具名 event: heartbeat 为前端权威存活信号；: ping 注释仅作代理保活不计入存活判定
      res.write(`event: heartbeat\ndata: ${JSON.stringify(hbPayload)}\n\n: ping\n\n`);
    } catch {
      clearInterval(pingTimer);
      run.pingTimers?.delete(pingTimer);
      run.subscribers.delete(res);
    }
  }, heartbeatIntervalMs);
  pingTimer.unref?.();
  run.pingTimers.add(pingTimer);

  const cleanup = () => {
    clearInterval(pingTimer);
    run.pingTimers?.delete(pingTimer);
    run.subscribers.delete(res);
  };
  req?.once?.('close', cleanup);
  req?.once?.('aborted', cleanup);
  res.once('close', cleanup);
  res.once('aborted', cleanup);
  res.once('error', cleanup);
  return { ok: true, finished: false };
}

export async function steerActiveRun(runs, { sessionId, runId = null, message = '' } = {}) {
  const cleanSession = sanitizeSegment(sessionId, '');
  const cleanRun = runId ? String(runId).trim() : null;
  const cleanMsg = String(message ?? '').trim();
  if (!cleanMsg) {
    return { ok: false, supported: false, statusCode: 400, error: '纠偏消息不能为空。' };
  }
  let targetRun = cleanRun ? runs.get(cleanRun) || null : null;
  if (targetRun && cleanSession && targetRun.sessionId !== cleanSession) {
    return {
      ok: false,
      supported: false,
      statusCode: 404,
      sessionId: cleanSession,
      runId: cleanRun,
      reason: 'RUN_SESSION_MISMATCH',
      error: '指定的运行轮次不属于当前协作会话。',
    };
  }
  if (!targetRun && cleanSession) {
    for (const candidate of [...runs.values()].reverse()) {
      if (candidate.sessionId === cleanSession && candidate.status === 'running') {
        targetRun = candidate;
        break;
      }
    }
  }
  if (!targetRun || targetRun.status !== 'running' || !targetRun.activeHostSession) {
    return {
      ok: false,
      supported: false,
      statusCode: 409,
      sessionId: cleanSession || null,
      runId: cleanRun,
      reason: 'NO_ACTIVE_TURN',
      error: '当前会话没有正在运行的轮次可供纠偏。',
    };
  }
  if (typeof targetRun.activeHostSession.steerTurn !== 'function') {
    return {
      ok: false,
      supported: false,
      statusCode: 409,
      sessionId: targetRun.sessionId,
      runId: targetRun.runId,
      transportMode: targetRun.transportMode || targetRun.activeHostSession.transportMode || null,
      reason: 'STEER_NOT_SUPPORTED',
      error: '当前会话传输通道不支持运行中实时纠偏。',
    };
  }
  try {
    const res = await targetRun.activeHostSession.steerTurn(cleanMsg);
    const ok = Boolean(res?.ok ?? true);
    return {
      ok,
      supported: Boolean(res?.supported ?? true),
      statusCode: ok ? 200 : (res?.statusCode || 409),
      sessionId: targetRun.sessionId,
      runId: targetRun.runId,
      transportMode: res?.transportMode || targetRun.transportMode || targetRun.activeHostSession.transportMode || null,
      detail: res || null,
    };
  } catch (err) {
    return {
      ok: false,
      supported: false,
      statusCode: err?.statusCode || (err?.code === 'NO_ACTIVE_TURN' || err?.code === 'TURN_ID_UNAVAILABLE' ? 409 : 500),
      sessionId: targetRun.sessionId,
      runId: targetRun.runId,
      reason: err?.code || 'STEER_FAILED',
      error: err?.message || '运行中纠偏失败。',
    };
  }
}

/**
 * 立即停机回收整棵进程树（POSIX -pid / Win32 taskkill）并核实进程组静默。
 */
export async function abortActiveRun({ runs, hostPool, driverLoader, sessionId, runId = null, streamSeq = null, dialogueEpoch = null } = {}) {
  const cleanSession = sanitizeSegment(sessionId, '');
  const cleanRun = runId ? String(runId).trim() : null;
  const hasStreamSeq = streamSeq !== null && streamSeq !== undefined && Number.isFinite(Number(streamSeq));
  const hasDialogueEpoch = dialogueEpoch !== null && dialogueEpoch !== undefined && Number.isFinite(Number(dialogueEpoch));
  const wantedStreamSeq = hasStreamSeq ? Number(streamSeq) : null;
  const wantedDialogueEpoch = hasDialogueEpoch ? Number(dialogueEpoch) : null;
  const hasStreamIdentity = hasStreamSeq || hasDialogueEpoch;
  const matchesStreamIdentity = candidate => {
    if (!candidate) return false;
    if (hasStreamSeq) {
      if (candidate.clientStreamSeq === null || candidate.clientStreamSeq === undefined) return false;
      if (Number(candidate.clientStreamSeq) !== wantedStreamSeq) return false;
    }
    if (hasDialogueEpoch) {
      if (candidate.clientDialogueEpoch === null || candidate.clientDialogueEpoch === undefined) return false;
      if (Number(candidate.clientDialogueEpoch) !== wantedDialogueEpoch) return false;
    }
    return true;
  };
  let targetRun = cleanRun ? runs.get(cleanRun) || null : null;
  if (targetRun && cleanSession && targetRun.sessionId !== cleanSession) {
    targetRun = null;
  }
  if (targetRun && hasStreamIdentity && !matchesStreamIdentity(targetRun)) {
    return {
      ok: true,
      sessionId: targetRun.sessionId || cleanSession || null,
      runId: targetRun.runId || cleanRun,
      aborted: false,
      streamMismatch: true,
      processGroupQuiescent: Boolean(targetRun.processGroupQuiescent),
    };
  }
  if (!targetRun && hasStreamIdentity) {
    for (const candidate of [...runs.values()].reverse()) {
      if (!candidate || candidate.status !== 'running') continue;
      if (cleanSession && candidate.sessionId !== cleanSession) continue;
      if (!matchesStreamIdentity(candidate)) continue;
      targetRun = candidate;
      break;
    }
    if (!targetRun) {
      return {
        ok: true,
        sessionId: cleanSession || null,
        runId: cleanRun,
        aborted: false,
        streamMismatch: true,
        processGroupQuiescent: true,
      };
    }
  }
  if (!targetRun && !hasStreamIdentity && cleanSession) {
    // 兼容旧调用：未携带流标识时才允许按会话查找；携带流标识时严禁按会话整杀。
    for (const candidate of [...runs.values()].reverse()) {
      if (candidate.sessionId === cleanSession && candidate.status === 'running') {
        targetRun = candidate;
        break;
      }
    }
  }

  if (!targetRun) {
    return {
      ok: true,
      sessionId: cleanSession || null,
      runId: cleanRun,
      aborted: !hasStreamIdentity,
      ...(hasStreamIdentity ? { streamMismatch: true } : {}),
      processGroupQuiescent: true,
    };
  }

  targetRun.aborted = true;
  targetRun.status = 'aborted';
  targetRun.stateRev = (Number(targetRun.stateRev) || 0) + 1;
  try {
    targetRun.abortController.abort(Object.assign(new Error('已被用户中止'), { code: 'ABORTED_BY_USER' }));
  } catch {}

  const driver = await Promise.resolve(driverLoader()).catch(() => ({}));
  if (targetRun.activeHostSession && typeof targetRun.activeHostSession.abort === 'function') {
    const abortRes = await targetRun.activeHostSession.abort({ graceMs: 1500 }).catch(() => null);
    if (abortRes && typeof abortRes.processGroupQuiescent === 'boolean') {
      targetRun.processGroupQuiescent = abortRes.processGroupQuiescent;
    }
    for (const [poolKey, entry] of [...hostPool.entries()]) {
      if (
        entry.sessionId === targetRun.sessionId
        && (entry.hostSession === targetRun.activeHostSession || entry.hostSession?.isClosed)
      ) {
        hostPool.delete(poolKey);
        if (entry.idleTimer) clearTimeout(entry.idleTimer);
      }
    }
  } else if (targetRun.procHandle) {
    if (typeof driver.terminateProcessTree === 'function') {
      await driver.terminateProcessTree(targetRun.procHandle, { graceMs: 1500 }).catch(() => {});
    } else {
      await fallbackTerminateProcHandle(targetRun.procHandle, 1500);
    }
    const pid = Number(targetRun.procHandle.pid);
    if (Number.isInteger(pid) && pid > 0 && typeof driver.isProcessGroupQuiescent === 'function') {
      targetRun.processGroupQuiescent = driver.isProcessGroupQuiescent(pid);
    }
  }

  if (targetRun.completionPromise) {
    let waitTimer = null;
    await Promise.race([
      targetRun.completionPromise,
      new Promise(r => {
        waitTimer = setTimeout(r, 1500);
        waitTimer.unref?.();
      }),
    ]).catch(() => {}).finally(() => {
      if (waitTimer) clearTimeout(waitTimer);
    });
  }

  if (!targetRun.turnCompleteEmitted && typeof targetRun.emitFrame === 'function') {
    targetRun.emitFrame('turn_complete', {
      hostId: targetRun.hostId,
      dispatchTier: targetRun.dispatchTier || 'exec',
      toolProfile: targetRun.toolProfile || 'code_and_test',
      draftSliceId: targetRun.draftSliceId || null,
      txnId: targetRun.txn?.txnId || null,
      changes: Array.isArray(targetRun.txn?.changes) ? targetRun.txn.changes : [],
      stopReason: 'aborted_by_user',
      aborted: true,
      durationMs: Math.max(0, Date.now() - targetRun.startedAtMs),
      __finalized: true,
    });
  }
  for (const subRes of [...targetRun.subscribers]) {
    try { subRes.end(); } catch {}
  }
  targetRun.subscribers.clear();

  return {
    ok: true,
    sessionId: targetRun.sessionId,
    runId: targetRun.runId,
    txnId: targetRun.txn?.txnId || null,
    aborted: true,
    processGroupQuiescent: Boolean(targetRun.processGroupQuiescent),
  };
}

export async function closeAllRunsAndPool({ runs, hostPool }) {
  const pendingCompletions = [];
  for (const run of runs.values()) {
    if (run.pingTimers) {
      for (const timer of run.pingTimers) clearInterval(timer);
      run.pingTimers.clear();
    }
    if (run.status === 'running') {
      run.aborted = true;
      try { run.abortController.abort(); } catch {}
      if (run.completionPromise) pendingCompletions.push(run.completionPromise);
    }
    for (const subRes of [...run.subscribers]) {
      try { subRes.end(); } catch {}
    }
    run.subscribers.clear();
  }
  for (const key of [...hostPool.keys()]) {
    await evictHostPoolEntry(hostPool, key);
  }
  if (pendingCompletions.length > 0) {
    let drainTimer = null;
    await Promise.race([
      Promise.allSettled(pendingCompletions),
      new Promise(r => {
        drainTimer = setTimeout(r, 1500);
        drainTimer.unref?.();
      }),
    ]).catch(() => {}).finally(() => {
      if (drainTimer) clearTimeout(drainTimer);
    });
  }
}
