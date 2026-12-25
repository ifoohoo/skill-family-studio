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
  const sourceMutationAlertOut = Boolean(run.txn?.sourceMutationAlert);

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
          sourceMutationAlert: sourceMutationAlertOut,
          ...(grillMeApplied ? { grillMeApplied } : {}),
          ...(artifactDraft ? { artifactDraft } : {}),
          ...(permissionDenialsOut.length > 0 ? { permissionDenials: permissionDenialsOut } : {}),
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
      sourceMutationAlert: sourceMutationAlertOut,
      thoughtText: cleanThought,
      assistantText: cleanAssistant,
      fileDiffs: run.fileDiffs,
      planItems: run.planItems,
      usage: run.usage,
      stopReason,
      ...(artifactDraft ? { artifactDraft } : {}),
      ...(permissionDenialsOut.length > 0 ? { permissionDenials: permissionDenialsOut } : {}),
      aborted: Boolean(run.aborted),
      finishedAt: run.finishedAt,
    };
    if (targetIdx >= 0) doc.turns[targetIdx] = finalizedTurn;
    else doc.turns.push(finalizedTurn);
    if (!Array.isArray(doc.messages)) doc.messages = [];
    if (cleanAssistant || stopReason === 'permission_denied' || txnChanges.length > 0) {
      const hasAssistantForRun = doc.messages.some(m => m.role === 'assistant' && m.runId === runId);
      if (!hasAssistantForRun) {
        doc.messages.push({
          role: 'assistant',
          content: cleanAssistant || '',
          ...(cleanThought ? { thoughtText: cleanThought } : {}),
          hostId: resolvedHostId,
          turnIndex,
          runId,
          stopReason,
          ...(txnIdOut ? { txnId: txnIdOut } : {}),
          ...(txnStatusOut ? { txnStatus: txnStatusOut } : {}),
          ...(txnChanges.length > 0 ? { changes: txnChanges } : {}),
          ...(artifactDraft ? { artifactDraft } : {}),
          ...(permissionDenialsOut.length > 0 ? { permissionDenials: permissionDenialsOut } : {}),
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
    await Promise.resolve(effectiveOnTurnFinalized({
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
    })).catch(() => {});
  }
  if (pendingTurnCompletePayload && !run.turnCompleteEmitted) {
    emitFrame('turn_complete', pendingTurnCompletePayload);
  }

  for (const subRes of [...run.subscribers]) {
    try { subRes.end(); } catch {}
  }
  run.subscribers.clear();
}
