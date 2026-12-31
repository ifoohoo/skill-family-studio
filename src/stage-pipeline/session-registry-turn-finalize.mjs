// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027

/**
 * sendTurn 轮次收口：L3->L4 studio-tail 澄清提案回流、Token 用量估算、会话落盘与 turn_complete 广播。
 */

import { markTransactionNoChanges } from '../execution-txn-manager/transaction.mjs';
import {
  applyGrillMeProposals,
  parseArtifactDraftBlock,
  parseGrillMeTailBlock,
  readClarifyState,
  writeClarifyState,
} from '../runtime-store.mjs';
import {
  extractStudioReviewReceiptBlock,
  snapshotReviewTargetHashes,
} from '../review-state/review-archive.mjs';
import { recordCompletedColdReviewRound } from '../review-state/cold-review-rounds.mjs';
import { loadSessionFromDisk, saveSessionToDisk } from './session-registry-store.mjs';
import { updateTurnDedupStatus } from './turn-dedup-ledger.mjs';

const NON_PERMISSION_TERMINAL_REASONS = new Set([
  'aborted', 'aborted_by_user', 'aborted_by_system', 'auth_error', 'auth_or_quota_error',
  'quota_exceeded', 'wall_timeout', 'idle_timeout', 'timed_out', 'timeout', 'error', 'process_failed',
  'max_turn_requests', 'max_tokens',
]);
const FALLBACK_PERMISSION_NOTICE_RE = /^当前(?:只读模式|文档编辑模式（doc_edit）|执行模式（[^）]+）)/;
const DIAGNOSTIC_STOP_REASONS = new Set(['idle_timeout', 'wall_timeout', 'timed_out', 'timeout', 'max_turn_requests', 'max_tokens', 'error', 'process_failed']);
const MAX_DIAGNOSTIC_STDERR_TAIL_CHARS = 600;

function isNonPermissionTerminalFailure(reason) {
  if (!reason || reason === 'permission_denied' || reason === 'end_turn') return false;
  if (NON_PERMISSION_TERMINAL_REASONS.has(reason)) return true;
  return reason.startsWith('aborted') || reason.startsWith('auth_') || reason.endsWith('_timeout')
    || /(?:^|_)(?:quota|error|failed)(?:_|$)/.test(reason);
}

export function resolveTurnStopReason({
  driverRes = null,
  run = null,
  effectiveDispatchTier = 'think',
  effectiveToolProfile = null,
  agentTouchedPaths = null,
} = {}) {
  const hostStopReason = String(
    run?.deferredTurnCompletePayload?.stopReason || driverRes?.stopReason || '',
  ).trim().toLowerCase();
  const hasPermissionDenials = (Array.isArray(driverRes?.permissionDenials) && driverRes.permissionDenials.length > 0)
    || (Array.isArray(run?.permissionDenials) && run.permissionDenials.length > 0);
  const permissionSignaled = hostStopReason === 'permission_denied' || hasPermissionDenials;
  if (isNonPermissionTerminalFailure(hostStopReason)) return hostStopReason;
  if (!permissionSignaled) return driverRes?.ok === false ? 'process_failed' : 'end_turn';
  const profile = String(effectiveToolProfile || run?.toolProfile || '').trim().toLowerCase();
  if (profile === 'doc_edit' && driverRes?.ok === true) {
    const rawText = String(driverRes?.assistantText || run?.assistantText || '').trim();
    const hasSubstantiveText = Boolean(rawText) && !FALLBACK_PERMISSION_NOTICE_RE.test(rawText);
    const hasManagedDocChanges = (Array.isArray(driverRes?.fileDiffs) && driverRes.fileDiffs.length > 0)
      || (Array.isArray(run?.fileDiffs) && run.fileDiffs.length > 0)
      || (Array.isArray(run?.txn?.changes) && run.txn.changes.length > 0)
      || (Array.isArray(agentTouchedPaths) && agentTouchedPaths.length > 0);
    return (hasSubstantiveText || hasManagedDocChanges) ? 'end_turn' : 'permission_denied';
  }
  const tier = String(effectiveDispatchTier || '').trim().toLowerCase();
  if (tier === 'exec' && driverRes?.ok === true && hostStopReason !== 'permission_denied') {
    return 'end_turn';
  }
  return 'permission_denied';
}

export function buildFallbackTurnDiagnostic({
  stopReason = '',
  timedOut = false,
  timeoutKind = null,
  hostId = '',
  elapsedMs = 0,
  exitCode = null,
  stderrTail = '',
} = {}) {
  const normStop = String(stopReason || '').trim().toLowerCase();
  if (!timedOut && !DIAGNOSTIC_STOP_REASONS.has(normStop)) return null;
  const normKind = String(timeoutKind || '').trim().toUpperCase();
  const errorCode = normStop === 'idle_timeout' || normKind === 'IDLE_TIMEOUT'
    ? 'IDLE_TIMEOUT'
    : (normStop === 'wall_timeout' || normStop === 'timed_out' || normStop === 'timeout' || normKind === 'WALL_TIMEOUT' || timedOut
      ? 'WALL_TIMEOUT'
      : (normStop === 'max_turn_requests' || normStop === 'max_tokens'
        ? 'RESPONSE_TRUNCATED'
        : (normStop === 'error' ? 'HOST_TURN_ERROR' : 'PROCESS_FAILED')));
  return {
    errorCode,
    stopReason: normStop || 'process_failed',
    hostId: String(hostId || ''),
    elapsedMs: Math.max(0, Math.round(Number(elapsedMs) || 0)),
    exitCode: typeof exitCode === 'number' ? exitCode : null,
    stderrTail: String(stderrTail || ''),
  };
}

function normalizeTurnDiagnostic(rawDiag, { stopReason, hostId, elapsedMs, scrubWithWorktree }) {
  const normStop = String(rawDiag?.stopReason || stopReason || '').trim().toLowerCase();
  const errorCode = String(
    rawDiag?.errorCode
    || (normStop === 'idle_timeout'
      ? 'IDLE_TIMEOUT'
      : normStop === 'wall_timeout'
        ? 'WALL_TIMEOUT'
        : normStop === 'error'
          ? 'HOST_TURN_ERROR'
          : 'PROCESS_FAILED'),
  );
  const rawTail = String(rawDiag?.stderrTail || '');
  const scrubbedTail = rawTail ? scrubWithWorktree(rawTail).trim() : '';
  const stderrTail = scrubbedTail.length > MAX_DIAGNOSTIC_STDERR_TAIL_CHARS
    ? scrubbedTail.slice(-MAX_DIAGNOSTIC_STDERR_TAIL_CHARS)
    : scrubbedTail;
  return {
    errorCode,
    stopReason: normStop || 'process_failed',
    hostId: String(rawDiag?.hostId || hostId || ''),
    elapsedMs: Math.max(0, Math.round(Number(rawDiag?.elapsedMs ?? elapsedMs) || 0)),
    exitCode: typeof rawDiag?.exitCode === 'number' ? rawDiag.exitCode : null,
    stderrTail,
  };
}

function formatDiagnosticSummaryZh(diag) {
  const secs = (Math.max(0, Number(diag?.elapsedMs) || 0) / 1000).toFixed(1);
  const code = String(diag?.errorCode || 'PROCESS_FAILED');
  let head;
  if (diag?.stopReason === 'idle_timeout' || code === 'IDLE_TIMEOUT') {
    head = `执行因长时间无输出已超时中断（错误码 ${code}，已耗时 ${secs} 秒；若是深度思考阶段，可重试或切换更宽裕的审阅超时档位）。`;
  } else if (diag?.stopReason === 'wall_timeout' || code === 'WALL_TIMEOUT') {
    head = `执行超过单轮最长时限已中断（错误码 ${code}，已耗时 ${secs} 秒；内容可能不完整，请不要直接采纳，可重试或拆分受审文档）。`;
  } else if (code === 'RESPONSE_TRUNCATED' || diag?.stopReason === 'max_tokens' || diag?.stopReason === 'max_turn_requests') {
    head = `执行触发宿主输出上限提前截断（错误码 ${code}，已耗时 ${secs} 秒；回复不完整，请勿按已完成采纳，建议缩小范围后重试）。`;
  } else if (diag?.stopReason === 'process_failed' || code === 'PROCESS_FAILED') {
    const exitPart = typeof diag?.exitCode === 'number' ? `，退出码 ${diag.exitCode}` : '';
    head = `执行进程异常退出（错误码 ${code}${exitPart}，已耗时 ${secs} 秒）。`;
  } else {
    head = `执行失败（错误码 ${code}，已耗时 ${secs} 秒）。`;
  }
  return diag?.stderrTail ? `${head}\n诊断摘要：${diag.stderrTail}` : head;
}

async function applyGrillMeTailIfPresent({ run, layout, homeDir, runtimeBaseDir, sliceId }) {
  if (!run.assistantText || !/```studio-tail/i.test(run.assistantText)) return null;
  try {
    const parsedTail = parseGrillMeTailBlock(run.assistantText);
    const curClarify = await readClarifyState({
      workspaceRoot: layout.rootReal,
      homeDir,
      runtimeBaseDir,
      sliceId,
    });
    const merged = applyGrillMeProposals({
      currentState: curClarify.state,
      tailBlock: parsedTail,
      repoRoot: layout.rootReal,
      extraSecrets: run.extraSecrets,
    });
    if (merged.ok && merged.applied && merged.clarify) {
      const persistedClarify = await writeClarifyState({
        workspaceRoot: layout.rootReal,
        homeDir,
        runtimeBaseDir,
        sliceId,
        clarifyDraft: merged.clarify,
        nextQuestion: merged.nextQuestion,
        quickOptions: merged.quickOptions,
        expectedVersion: curClarify.version,
        extraSecrets: run.extraSecrets,
        preferCanonicalIds: true,
      });
      return {
        applied: true,
        version: persistedClarify.version,
        ignoredForbiddenFields: merged.ignoredForbiddenFields,
      };
    }
    return {
      applied: false,
      stale: Boolean(merged.stale),
      fallbackPlainText: Boolean(merged.fallbackPlainText),
      reason: merged.reason || null,
    };
  } catch {
    return null;
  }
}

export async function finalizeAndPersistTurn({
  run,
  emitFrame,
  scrubWithWorktree,
  driver,
  layout,
  homeDir,
  runtimeBaseDir,
  sliceId,
  safeSessionId,
  runId,
  turnIndex,
  turnRecord,
  resolvedHostId,
  hostSessionIdOut,
  effectiveDispatchTier,
  effectiveToolProfile,
  resolvedDraftSliceId,
  cleanParentTxnId,
  effectiveAnchor,
  cleanReviewTargets,
  effectiveWinTokens,
  safePrompt,
  safeSample,
  stopReason,
  effectiveOnTurnFinalized,
}) {
  if (run.procHandle) {
    const pid = Number(run.procHandle.pid);
    if (Number.isInteger(pid) && pid > 0 && typeof driver.isProcessGroupQuiescent === 'function') {
      run.processGroupQuiescent = driver.isProcessGroupQuiescent(pid);
    }
  }

  run.finishedAt = new Date().toISOString();
  const rawTxnChanges = Array.isArray(run.txn?.changes) ? run.txn.changes : [];
  const txnChanges = rawTxnChanges
    .map(ch => {
      if (typeof ch === 'string') {
        const p = ch.trim();
        return p ? { path: p, relPath: p } : null;
      }
      if (!ch || typeof ch !== 'object') return null;
      const resolvedPath = String(ch.path || ch.relPath || ch.file || '').trim();
      return {
        ...ch,
        ...(resolvedPath ? { path: resolvedPath, relPath: ch.relPath || resolvedPath } : {}),
      };
    })
    .filter(Boolean);

  let txnIdOut = run.txn?.txnId || null;
  let txnStatusOut = run.txn?.status || null;
  if (run.txn?.txnId && txnChanges.length === 0) {
    const closedTxn = await markTransactionNoChanges({
      rootReal: run.txn.rootReal || layout.rootReal,
      runtimeBaseDir,
      homeDir,
      txnId: run.txn.txnId,
    }).catch(() => null);
    run.txn = {
      ...run.txn,
      status: 'no_changes',
      closedAt: closedTxn?.closedAt || run.finishedAt,
    };
    txnIdOut = null;
    txnStatusOut = 'no_changes';
  }
  const restoredDerivedFilesOut = Array.isArray(run.txn?.restoredDerivedFiles)
    ? run.txn.restoredDerivedFiles
    : [];
  const restoredOutOfScopeFilesOut = Array.isArray(run.txn?.restoredOutOfScopeFiles)
    ? run.txn.restoredOutOfScopeFiles
    : [];
  const outOfScopeWriteAlertOut = Boolean(run.txn?.outOfScopeWriteAlert || restoredOutOfScopeFilesOut.length > 0);
  const sourceMutationAlertOut = Boolean(run.txn?.sourceMutationAlert);

  const normStopReason = String(stopReason || '').trim().toLowerCase();
  const hasDiagnosticSignal = Boolean(
    run.diagnostic
    || (!run.aborted && DIAGNOSTIC_STOP_REASONS.has(normStopReason)),
  );
  const diagnosticOut = hasDiagnosticSignal
    ? normalizeTurnDiagnostic(run.diagnostic, {
        stopReason: normStopReason,
        hostId: resolvedHostId,
        elapsedMs: Math.max(0, Date.now() - run.startedAtMs),
        scrubWithWorktree,
      })
    : null;
  if (diagnosticOut) {
    run.diagnostic = diagnosticOut;
    if (!String(run.assistantText || '').trim()) {
      emitFrame('message_delta', {
        blockId: `msg-${runId}`,
        deltaText: formatDiagnosticSummaryZh(diagnosticOut),
      });
    }
  }

  // L3 -> L4 回流：若回复包含 ```studio-tail 围栏，安全解析并合入 L4 clarify-state.json（永不采信模型 confirmed）
  const grillMeApplied = await applyGrillMeTailIfPresent({ run, layout, homeDir, runtimeBaseDir, sliceId });
  const cleanPreFinalizeAssistant = scrubWithWorktree(run.assistantText || '');
  const parsedArtifactDraft = parseArtifactDraftBlock(cleanPreFinalizeAssistant || run.assistantText || '');
  const artifactDraft = parsedArtifactDraft.ok ? parsedArtifactDraft.draft : null;
  const permissionDenialsOut = Array.isArray(run.permissionDenials) && run.permissionDenials.length > 0
    ? run.permissionDenials.map(d => ({
        toolName: String(d?.toolName || 'restricted_tool'),
        sanitizedTarget: scrubWithWorktree(String(d?.sanitizedTarget || 'workspace')),
        reason: String(d?.reason || 'permission_denied'),
      }))
    : [];

  const pendingTurnCompletePayload = !run.turnCompleteEmitted
    ? (() => {
        const estInput = Math.max(24, Math.ceil((safePrompt.length + safeSample.length) / 3));
        const estOutput = Math.max(8, Math.ceil((run.assistantText.length + run.thoughtText.length) / 3));
        const hasPositiveUsage = u => Boolean(
          u && (Number(u.occupancyTokens) > 0 || (Number(u.inputTokens) || 0) + (Number(u.outputTokens) || 0) > 0),
        );
        const chosenUsage = hasPositiveUsage(run.usage)
          ? run.usage
          : (hasPositiveUsage(run.deferredTurnCompletePayload?.usage) ? run.deferredTurnCompletePayload.usage : null);
        const defaultUsage = chosenUsage || {
          inputTokens: estInput,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: estOutput,
          occupancyTokens: estInput + estOutput,
          contextWindowTokens: effectiveWinTokens,
          windowRatioBp: Math.round(((estInput + estOutput) * 10000) / effectiveWinTokens),
          estimated: true,
        };
        run.usage = defaultUsage;
        const cleanFinalText = scrubWithWorktree(run.assistantText);
        return {
          ...(run.deferredTurnCompletePayload || {}),
          hostId: resolvedHostId,
          hostSessionId: hostSessionIdOut,
          dispatchTier: effectiveDispatchTier,
          toolProfile: effectiveToolProfile,
          draftSliceId: resolvedDraftSliceId,
          txnId: txnIdOut,
          ...(txnStatusOut ? { txnStatus: txnStatusOut } : {}),
          ...(cleanParentTxnId ? { parentTxnId: cleanParentTxnId } : {}),
          changes: txnChanges,
          restoredDerivedFiles: restoredDerivedFilesOut,
          restoredOutOfScopeFiles: restoredOutOfScopeFilesOut,
          outOfScopeWriteAlert: outOfScopeWriteAlertOut,
          sourceMutationAlert: sourceMutationAlertOut,
          ...(grillMeApplied ? { grillMeApplied } : {}),
          ...(artifactDraft ? { artifactDraft } : {}),
          ...(permissionDenialsOut.length > 0 ? { permissionDenials: permissionDenialsOut } : {}),
          ...(diagnosticOut ? { diagnostic: diagnosticOut } : {}),
          ...(run.isolationLevel ? { isolationLevel: run.isolationLevel } : {}),
          ...(run.sandboxTier ? { sandboxTier: run.sandboxTier } : {}),
          ...(run.isolationViolated ? { isolationViolated: true } : {}),
          ...(cleanFinalText ? { assistantText: cleanFinalText } : {}),
          stopReason,
          aborted: Boolean(run.aborted),
          usage: defaultUsage,
          durationMs: Math.max(0, Date.now() - run.startedAtMs),
          __finalized: true,
        };
      })()
    : null;

  // 先原子持久化已完成轮次，再推流 turn_complete 与关闭 SSE，杜绝读盘与分叉竞态
  try {
    const latest = await loadSessionFromDisk(layout, safeSessionId, resolvedHostId, { homeDir, runtimeBaseDir });
    const doc = latest.session;
    if (hostSessionIdOut) doc.hostSessionId = hostSessionIdOut;
    doc.hostBound = true;
    doc.pendingForkFromHostSessionId = null;
    doc.checkpointPrefix = '';
    const cleanThought = scrubWithWorktree(run.thoughtText);
    const cleanAssistant = scrubWithWorktree(run.assistantText);
    const targetIdx = doc.turns.findIndex(t => t.runId === runId);
    const finalizedTurn = {
      ...(targetIdx >= 0 ? doc.turns[targetIdx] : turnRecord),
      dispatchTier: effectiveDispatchTier,
      toolProfile: effectiveToolProfile,
      draftSliceId: resolvedDraftSliceId,
      txnId: txnIdOut,
      ...(txnStatusOut ? { txnStatus: txnStatusOut } : {}),
      ...(cleanParentTxnId ? { parentTxnId: cleanParentTxnId } : {}),
      changes: txnChanges,
      restoredDerivedFiles: restoredDerivedFilesOut,
      restoredOutOfScopeFiles: restoredOutOfScopeFilesOut,
      outOfScopeWriteAlert: outOfScopeWriteAlertOut,
      sourceMutationAlert: sourceMutationAlertOut,
      thoughtText: cleanThought,
      assistantText: cleanAssistant,
      fileDiffs: run.fileDiffs,
      planItems: run.planItems,
      usage: run.usage,
      stopReason,
      ...(artifactDraft ? { artifactDraft } : {}),
      ...(permissionDenialsOut.length > 0 ? { permissionDenials: permissionDenialsOut } : {}),
      ...(diagnosticOut ? { diagnostic: diagnosticOut } : {}),
      ...(run.isolationLevel ? { isolationLevel: run.isolationLevel } : {}),
      ...(run.sandboxTier ? { sandboxTier: run.sandboxTier } : {}),
      ...(run.isolationViolated ? { isolationViolated: true } : {}),
      aborted: Boolean(run.aborted),
      finishedAt: run.finishedAt,
    };
    if (targetIdx >= 0) doc.turns[targetIdx] = finalizedTurn;
    else doc.turns.push(finalizedTurn);
    if (!Array.isArray(doc.messages)) doc.messages = [];
    if (cleanAssistant || stopReason === 'permission_denied' || txnChanges.length > 0 || restoredOutOfScopeFilesOut.length > 0 || diagnosticOut) {
      const hasAssistantForRun = doc.messages.some(m => m.role === 'assistant' && m.runId === runId);
      if (!hasAssistantForRun) {
        doc.messages.push({
          role: 'assistant',
          content: cleanAssistant || '',
          ...(cleanThought ? { thoughtText: cleanThought } : {}),
          hostId: resolvedHostId,
          turnIndex,
          runId,
          ...(finalizedTurn.turnId || run.clientTurnId ? { turnId: finalizedTurn.turnId || run.clientTurnId } : {}),
          stopReason,
          ...(txnIdOut ? { txnId: txnIdOut } : {}),
          ...(txnStatusOut ? { txnStatus: txnStatusOut } : {}),
          ...(txnChanges.length > 0 ? { changes: txnChanges } : {}),
          ...(restoredOutOfScopeFilesOut.length > 0 ? { restoredOutOfScopeFiles: restoredOutOfScopeFilesOut, outOfScopeWriteAlert: true } : {}),
          ...(artifactDraft ? { artifactDraft } : {}),
          ...(permissionDenialsOut.length > 0 ? { permissionDenials: permissionDenialsOut } : {}),
          ...(diagnosticOut ? { diagnostic: diagnosticOut } : {}),
          at: run.finishedAt,
        });
      }
    }
    await saveSessionToDisk(layout, doc);
    // IDEA-0072：服务端自动登记真实完成的只读零写异构冷读轮次（严禁信任客户端伪传轮次）
    if (
      !run.aborted
      && effectiveDispatchTier === 'think'
      && effectiveToolProfile === 'readonly'
      && txnChanges.length === 0
      && Array.isArray(cleanReviewTargets)
      && cleanReviewTargets.length > 0
      && cleanAssistant
    ) {
      const parsedReceipt = extractStudioReviewReceiptBlock(cleanAssistant);
      if (parsedReceipt && String(parsedReceipt.verdict || '').trim().toUpperCase() !== 'PASS') {
        const curSnaps = await snapshotReviewTargetHashes(layout.rootReal, cleanReviewTargets).catch(() => []);
        if (curSnaps.length > 0) {
          await recordCompletedColdReviewRound({
            repoReal: layout.rootReal,
            targetSnapshots: curSnaps,
            reviewerHostId: resolvedHostId,
            reviewerModelId: doc.modelId || turnRecord?.modelId || null,
            sessionReadOnlyVerified: true,
            sessionZeroWriteVerified: true,
            receiptPayload: parsedReceipt,
            runtimeBaseDir,
            homeDir,
          }).catch(() => {});
        }
      }
    }
  } catch {}

  if (run.status === 'running') {
    run.status = run.aborted ? 'aborted' : 'completed';
  }
  run.stateRev = (Number(run.stateRev) || 0) + 1;
  if (run.clientTurnId) {
    const lowStop = String(stopReason || '').toLowerCase();
    const dedupFinalStatus = run.aborted
      ? 'aborted'
      : (lowStop === 'timeout' || lowStop.endsWith('_timeout'))
        ? 'timeout'
        : run.status === 'failed'
          ? 'failed'
          : 'completed';
    await updateTurnDedupStatus({
      workspaceRoot: layout.rootReal,
      homeDir,
      runtimeBaseDir,
      turnId: run.clientTurnId,
      status: dedupFinalStatus,
    }).catch(() => {});
  }
  if (effectiveOnTurnFinalized) {
    try {
      const cbRes = await Promise.resolve(effectiveOnTurnFinalized({
        workspaceRoot: layout.rootReal,
        homeDir,
        runtimeBaseDir,
        sessionId: safeSessionId,
        runId,
        status: run.status,
        aborted: Boolean(run.aborted),
        stopReason,
        txn: run.txn,
        parentTxnId: cleanParentTxnId,
        anchor: effectiveAnchor,
        reviewTargets: cleanReviewTargets,
        grillMeApplied,
      }));
      if (cbRes?.reviewRevertError) {
        run.reviewRevertError = cbRes.reviewRevertError;
        if (pendingTurnCompletePayload) pendingTurnCompletePayload.reviewRevertError = cbRes.reviewRevertError;
      }
    } catch (err) {
      const reviewRevertError = {
        code: String(err?.code || 'REVIEW_REVERT_FAILED'),
        message: String(err?.message || err || '审阅状态回退失败'),
      };
      run.reviewRevertError = reviewRevertError;
      if (pendingTurnCompletePayload) pendingTurnCompletePayload.reviewRevertError = reviewRevertError;
    }
  }
  if (pendingTurnCompletePayload && !run.turnCompleteEmitted) {
    emitFrame('turn_complete', pendingTurnCompletePayload);
  }

  for (const subRes of [...run.subscribers]) {
    try { subRes.end(); } catch {}
  }
  run.subscribers.clear();
}
