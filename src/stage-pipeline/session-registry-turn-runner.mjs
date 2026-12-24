// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027

/**
 * sendTurn 轮次执行器：串行化执行链、写租约与工作树事务调度及流式宿主连接池复用。
 */

import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import {
  ensureFixedDraftWorktree,
  executeWriteTransaction,
  isDocEditAllowedPath,
  syncDraftWorktreeToOverlay,
} from '../execution-txn-manager.mjs';
import { buildStudioChildEnv } from '../runtime-store.mjs';
import { isDirNoFollow, readManagedReplyFromTrace } from './environment.mjs';
import { buildManagedSessionMetadata, resolveHostForExecution } from './sandbox.mjs';
import { DEFAULT_EXPLORE_CONTEXT_WINDOW_MAP, buildExploratoryPrompt } from './session-helpers.mjs';
import {
  enforcePoolLimitForRoot,
  evictHostPoolEntry,
  loadSessionFromDisk,
  touchHostPoolEntry,
  withSessionLock,
} from './session-registry-store.mjs';
import { finalizeAndPersistTurn } from './session-registry-turn-finalize.mjs';

function normalizeTouchedRelPath(rawPath, cwdRoot, layoutRootReal) {
  const s = String(rawPath || '').trim();
  if (!s) return '';
  if (s.startsWith('/') || /^[A-Za-z]:[\\/]/.test(s)) {
    const relFromCwd = relative(cwdRoot, resolve(s)).split(sep).join('/');
    if (relFromCwd && !relFromCwd.startsWith('..')) return relFromCwd;
    const relFromRepo = relative(layoutRootReal, resolve(s)).split(sep).join('/');
    if (relFromRepo && !relFromRepo.startsWith('..')) return relFromRepo;
    return '';
  }
  return s.replace(/\\/g, '/').replace(/^\.\//, '');
}

function buildStage1CliPromptEnvelope(promptText, {
  anchor = null,
  dispatchTier = 'think',
  anchorArtifactContext = '',
  sampleText = '',
} = {}) {
  const raw = String(promptText ?? '');
  if (!raw.trim()) {
    return raw;
  }
  const anchorKind = anchor?.kind || 'stage';
  if (anchorKind !== 'stage' && anchorKind !== 'artifact') {
    return raw;
  }
  const contextSections = [];
  if (anchorArtifactContext && String(anchorArtifactContext).trim()) {
    contextSections.push(String(anchorArtifactContext).trim());
  }
  if (sampleText && String(sampleText).trim()) {
    contextSections.push(`【附带样例/补充材料】\n${String(sampleText).trim()}`);
  }
  const assembledBody = contextSections.length > 0
    ? `${contextSections.join('\n\n')}\n\n---\n【用户当前诉求】\n${raw}`
    : raw;

  if (dispatchTier === 'think') {
    return [
      assembledBody,
      '',
      '---',
      '【工作台阶段①只读分析与草案协议】',
      '1. 当前轮次为只读计划（plan/think）模式：上方已内联锚定制品全文与仓内制品索引。请直接基于已有文本与至多 3-5 个最核心设计/契约文档完成精炼分析，严禁通读 src/ 大文件、长测试文件或 traceability-version-lock.json，严禁调用写文件工具、run_command、派生异步子智能体（invoke_subagent）或读取工作区外路径（../），确保在 60 秒内直接作答；面向普通业务负责人请始终用平实中文答复，尽量不裸露内部脚本路径与图谱黑话；',
      '2. 回复正文控制在 500~1000 字精炼要点；若用户需要调整、废止或新建需求、用户故事、产品特性、验收场景、架构决策、设计文档、CLI 契约、数据契约、技能规格或测试方案，请在答复末尾附加结构化多制品草案块（工作台将自动剥离原始 JSON 并渲染可视化「方案变更预览」卡与一键保存按钮）。其中：**调整既有方案规则时必须使用 `"action":"update"` + `"targetRef":"<既有制品ID或路径>"` + `"patchMode"` 并写明 `"changeSummary"`；仅废止旧规则时使用 `"action":"deprecate"` + `"targetRef"`；仅在真正新增全新主题时才使用 `"action":"create"`**：',
      '```studio-artifact-draft',
      '{"summary":"一句话说明拟修订或联动的方案范围","artifacts":[',
      '  {"action":"update","targetRef":"REQ-...","patchMode":"append_section","changeSummary":"一句话说明本次调整的业务规则","content":"## 新增章节标题\\n\\n待追加的正式 Markdown 章节正文"},',
      '  {"action":"create","type":"requirement|user_story|feature|scenario|decision|design|spec|cli_contract|data_contract|agent_skill|skill_test_plan","title":"自然中文动宾标题","summary":"业务目的摘要","content":"详细正文或验收条件","acceptanceCriteria":["可验收条件1"],"links":{"requirements":[],"designDocs":[]}}',
      ']}',
      '```',
      '   - 硬规则：`"action":"update"` 必须显式指定 `"patchMode"`（默认 `"append_section"` 仅写待追加的正式 Markdown 章节，或 `"merge_fields"` 仅修改摘要/关联字段）；未通读原全文严禁使用 `"replace_body"`，且任何情况下严禁写「其余章节保持不变」「（略）」等省略占位语；除非用户明确要求重命名，否则必须省略 `"title"`；必须省略 `"status"`（严禁把 active 标为 planned）；`"action":"create"` 可省略 `"status"`，由工作台按仓库配置自动填入合法初始状态，严禁凭猜测填写 `"draft"` 等未配置状态。',
      '3. 若仍需追问业务边界（目标/边界/异常/验收四维），可同时附加 ```studio-tail JSON 块（包含 proposals、nextQuestion、quickOptions）；严禁以“计划模式受限”为由空白拒答，也不要在等待子工具时提前结束。',
    ].join('\n');
  }
  return [
    assembledBody,
    '',
    '---',
    '【工作台阶段①受控执行提示】当前轮次允许受控写入（exec）。面向普通业务负责人请用平实中文答复，尽量不裸露内部脚本路径与图谱黑话；涉及调整、废止或新建方案制品时，可直接写入合规范的 artifacts/**/*.md 文件，如需由人工确认再批量落盘，也可在答复末尾输出 ```studio-artifact-draft JSON 草案块（调整既有规则时使用 "action":"update" + "targetRef" + "changeSummary"；update 必须显式指定 "patchMode"（"append_section" 仅追加正式 Markdown 章节或 "merge_fields" 仅改摘要/关联），未通读原全文严禁 "replace_body" 且严禁写「其余章节保持不变」「（略）」等省略占位语，除非明确要求重命名否则必须省略 "title"，必须省略 "status"（严禁把 active 标为 planned））。',
  ].join('\n');
}

const NON_PERMISSION_TERMINAL_REASONS = new Set([
  'aborted', 'aborted_by_user', 'aborted_by_system', 'auth_error', 'auth_or_quota_error',
  'quota_exceeded', 'wall_timeout', 'idle_timeout', 'timed_out', 'timeout', 'error', 'process_failed',
]);

function isNonPermissionTerminalFailure(reason) {
  if (!reason || reason === 'permission_denied' || reason === 'end_turn') return false;
  if (NON_PERMISSION_TERMINAL_REASONS.has(reason)) return true;
  return reason.startsWith('aborted') || reason.startsWith('auth_') || reason.endsWith('_timeout')
    || /(?:^|_)(?:quota|error|failed)(?:_|$)/.test(reason);
}

export function resolveTurnStopReason({ driverRes = null, run = null, effectiveDispatchTier = 'think' } = {}) {
  const hostStopReason = String(
    run?.deferredTurnCompletePayload?.stopReason || driverRes?.stopReason || '',
  ).trim().toLowerCase();
  const hasPermissionDenials = (Array.isArray(driverRes?.permissionDenials) && driverRes.permissionDenials.length > 0)
    || (Array.isArray(run?.permissionDenials) && run.permissionDenials.length > 0);
  const permissionSignaled = hostStopReason === 'permission_denied' || hasPermissionDenials;
  if (isNonPermissionTerminalFailure(hostStopReason)) return hostStopReason;
  if (!permissionSignaled) return driverRes?.ok === false ? 'process_failed' : 'end_turn';
  const tier = String(effectiveDispatchTier || '').trim().toLowerCase();
  if (tier === 'exec' && driverRes?.ok === true && hostStopReason !== 'permission_denied') {
    return 'end_turn';
  }
  return 'permission_denied';
}

async function runAgentCoreForTurn({
  cwdRoot,
  markTouched,
  setDetectedAuthorModel = null,
  run,
  emitFrame,
  layout,
  driver,
  securityCtx,
  homeDir,
  runtimeBaseDir,
  mockRunner,
  latestSessionDoc,
  safeSessionId,
  runId,
  turnIndex,
  resolvedHostId,
  resolvedModelId = null,
  cleanAddDirs = [],
  effectiveCheckpointPrefix,
  graphContextSummary,
  anchorArtifactContext = '',
  effectiveAnchor,
  cleanParentTxnId,
  resolvedDraftSliceId,
  effectiveDispatchTier,
  effectiveToolProfile,
  effectiveCliEnvInitScript,
  effectiveWinTokens,
  safePrompt,
  safeSample,
  cleanMentions,
  hostPool,
  idleTimeoutMs,
  maxActivePerRoot,
  initialHostSessionIdOut,
}) {
  let stopReason = 'end_turn';
  let hostSessionIdOut = initialHostSessionIdOut;
  let timedOut = false;
  let timeoutKind = null;
  const agentTouchedPaths = [];
  const turnBudgets = typeof driver?.resolveTurnTimeoutBudgets === 'function'
    ? driver.resolveTurnTimeoutBudgets({
        dispatchTier: effectiveDispatchTier,
        toolProfile: effectiveToolProfile,
      })
    : {
        turnIdleTimeoutMs: 240_000,
        maxWallMs: effectiveToolProfile === 'code_and_test'
          ? 1_200_000
          : (effectiveToolProfile === 'doc_edit' || effectiveDispatchTier === 'review'
            ? 600_000
            : (effectiveDispatchTier === 'exec' ? 1_200_000 : 300_000)),
      };

  const recordTouched = (rawPath) => {
    const norm = normalizeTouchedRelPath(rawPath, cwdRoot, layout.rootReal);
    if (!norm) return;
    agentTouchedPaths.push(norm);
    if (typeof markTouched === 'function') markTouched(norm);
  };
  run.activeMarkTouched = recordTouched;

  let detectedModelIdOut = null;
  const reportDetectedModel = (rawModelId, rawHostId = resolvedHostId) => {
    if (typeof rawModelId !== 'string') return;
    const trimmed = rawModelId.trim();
    if (!trimmed || ['auto', 'default', 'none', 'unknown'].includes(trimmed.toLowerCase())) return;
    detectedModelIdOut = trimmed;
    run.detectedModelId = trimmed;
    if (typeof setDetectedAuthorModel === 'function') {
      setDetectedAuthorModel({ modelId: trimmed, hostId: rawHostId || resolvedHostId });
    }
  };

  try {
    if (typeof mockRunner === 'function') {
      const mockOut = await mockRunner({
        role: latestSessionDoc.role || 'explore',
        mode: 'stream',
        sessionId: safeSessionId,
        runId,
        turnIndex,
        hostId: resolvedHostId,
        hostSessionId: latestSessionDoc.hostSessionId,
        parentSessionId: latestSessionDoc.parentSessionId,
        forkedAtTurnIndex: latestSessionDoc.forkedAtTurnIndex,
        forkFromHostSessionId: latestSessionDoc.pendingForkFromHostSessionId,
        checkpointPrefix: effectiveCheckpointPrefix,
        graphContextSummary,
        anchor: effectiveAnchor,
        parentTxnId: cleanParentTxnId,
        workspaceRoot: cwdRoot,
        repoRootReal: layout.rootReal,
        draftSliceId: resolvedDraftSliceId,
        dispatchTier: effectiveDispatchTier,
        toolProfile: effectiveToolProfile,
        message: safePrompt,
        sampleText: safeSample,
        mentions: cleanMentions,
        history: latestSessionDoc.turns,
        signal: run.abortController.signal,
        emit: (evType, payload) => {
          if (evType === 'turn_complete' && (payload?.detectedModelId || payload?.resolvedModelId)) {
            reportDetectedModel(payload.detectedModelId || payload.resolvedModelId, payload.hostId || resolvedHostId);
          }
          return emitFrame(evType, payload);
        },
        markTouched: recordTouched,
        setDetectedAuthorModel: (info) => {
          if (typeof info === 'string') reportDetectedModel(info, resolvedHostId);
          else if (info && typeof info === 'object') reportDetectedModel(info.modelId || info.detectedModelId, info.hostId || resolvedHostId);
        },
        onProcSpawned: handle => {
          run.procHandle = handle;
        },
      });

      if (mockOut && typeof mockOut === 'object' && (mockOut.detectedModelId || mockOut.resolvedModelId)) {
        reportDetectedModel(mockOut.detectedModelId || mockOut.resolvedModelId, mockOut.hostId || resolvedHostId);
      }

      if (run.abortController.signal.aborted || run.aborted) {
        stopReason = 'aborted_by_user';
      } else {
        if (typeof mockOut === 'string' && mockOut.trim() && !run.assistantText) {
          emitFrame('message_delta', { blockId: `msg-${runId}`, deltaText: mockOut.trim() });
        } else if (mockOut && typeof mockOut === 'object') {
          if (typeof mockOut.hostSessionId === 'string' && mockOut.hostSessionId.trim()) {
            hostSessionIdOut = mockOut.hostSessionId.trim();
          }
          if (typeof mockOut.thoughtText === 'string' && mockOut.thoughtText.trim() && !run.thoughtText) {
            emitFrame('thought_delta', {
              blockId: `thought-${runId}`,
              deltaText: mockOut.thoughtText.trim(),
              elapsedMs: Date.now() - run.startedAtMs,
              status: 'done',
            });
          }
          const replyText = mockOut.reply || mockOut.assistantText || mockOut.text || mockOut.output || '';
          if (typeof replyText === 'string' && replyText.trim() && !run.assistantText) {
            emitFrame('message_delta', { blockId: `msg-${runId}`, deltaText: replyText.trim() });
          }
          if (Array.isArray(mockOut.fileDiffs)) {
            for (const d of mockOut.fileDiffs) emitFrame('file_diff', d);
          }
          if (Array.isArray(mockOut.agentTouchedPaths)) {
            for (const p of mockOut.agentTouchedPaths) recordTouched(p);
          }
          if (Array.isArray(mockOut.planItems) && mockOut.planItems.length > 0 && run.planItems.length === 0) {
            emitFrame('plan_update', { planItems: mockOut.planItems, source: 'acp_plan' });
          }
          if (mockOut.usage && !run.usage) {
            run.usage = mockOut.usage;
          }
          if (mockOut.stopReason) stopReason = String(mockOut.stopReason);
        }
      }
    } else if (
      typeof driver.createStreamingHostSession === 'function'
      && (resolvedHostId === 'deepseek-harness' || ['codex', 'claude-code', 'kimi-code', 'antigravity'].includes(resolvedHostId))
    ) {
      const poolKey = `${layout.rootDigest}:${safeSessionId}:${resolvedHostId}`;
      let poolEntry = hostPool.get(poolKey);
      if (
        poolEntry
        && (
          poolEntry.hostSession?.isClosed
          || poolEntry.workspaceRoot !== cwdRoot
          || poolEntry.toolProfile !== effectiveToolProfile
          || poolEntry.modelId !== (resolvedModelId || null)
          || poolEntry.cliEnvInitScript !== effectiveCliEnvInitScript
        )
      ) {
        await evictHostPoolEntry(hostPool, poolKey);
        poolEntry = null;
      }
      if (!poolEntry) {
        await enforcePoolLimitForRoot(hostPool, layout.rootDigest, maxActivePerRoot);
        const agyAddDirExtraArgs = resolvedHostId === 'antigravity' && Array.isArray(cleanAddDirs) && cleanAddDirs.length > 0
          ? cleanAddDirs.flatMap(dir => ['--add-dir', dir])
          : [];
        const hostSession = driver.createStreamingHostSession({
          hostId: resolvedHostId,
          studioSessionId: safeSessionId,
          workspaceRoot: cwdRoot,
          resumeHostSessionId: latestSessionDoc.hostSessionId,
          pendingForkFromHostSessionId: latestSessionDoc.pendingForkFromHostSessionId,
          checkpointPrefix: effectiveCheckpointPrefix,
          contextWindowTokens: effectiveWinTokens,
          toolProfile: effectiveToolProfile,
          ...(resolvedModelId ? { modelId: resolvedModelId } : {}),
          ...(agyAddDirExtraArgs.length > 0 ? { extraArgs: agyAddDirExtraArgs } : {}),
          cliEnvInitScript: effectiveCliEnvInitScript,
          sourceEnv: buildStudioChildEnv(process.env),
          turnIdleTimeoutMs: turnBudgets.turnIdleTimeoutMs,
          maxWallMs: turnBudgets.maxWallMs,
          timeoutMs: turnBudgets.maxWallMs,
          useOsSandbox: true,
        });
        poolEntry = {
          rootDigest: layout.rootDigest,
          sessionId: safeSessionId,
          hostId: resolvedHostId,
          modelId: resolvedModelId || null,
          workspaceRoot: cwdRoot,
          toolProfile: effectiveToolProfile,
          cliEnvInitScript: effectiveCliEnvInitScript,
          hostSession,
          idleTimer: null,
          lastUsedAt: Date.now(),
        };
      }
      touchHostPoolEntry(hostPool, poolKey, poolEntry, idleTimeoutMs);
      run.activeHostSession = poolEntry.hostSession;

      const effectiveCliPrompt = buildStage1CliPromptEnvelope(safePrompt, {
        anchor: effectiveAnchor,
        dispatchTier: effectiveDispatchTier,
        anchorArtifactContext,
        sampleText: safeSample,
      });

      if (poolEntry.idleTimer) {
        clearTimeout(poolEntry.idleTimer);
        poolEntry.idleTimer = null;
      }
      let driverRes;
      try {
        driverRes = await poolEntry.hostSession.sendTurn({
          prompt: effectiveCliPrompt,
          runId,
          contextWindowTokens: effectiveWinTokens,
          toolProfile: effectiveToolProfile,
          signal: run.abortController.signal,
          onEvent: (evType, payload) => {
            if (evType === 'turn_complete' && (payload?.detectedModelId || payload?.resolvedModelId)) {
              reportDetectedModel(payload.detectedModelId || payload.resolvedModelId, payload.hostId || resolvedHostId);
            }
            if (!run.turnCompleteEmitted) {
              emitFrame(evType, payload);
            }
          },
        });
      } catch (turnErr) {
        const errDet = turnErr?.detectedModelId
          || turnErr?.resolvedModelId
          || poolEntry.hostSession?.getTransportDiagnostics?.()?.detectedModelId
          || null;
        if (errDet) reportDetectedModel(errDet, resolvedHostId);
        throw turnErr;
      } finally {
        if (!poolEntry.hostSession?.isClosed) {
          touchHostPoolEntry(hostPool, poolKey, poolEntry, idleTimeoutMs);
        }
      }
      const resDetectedModel = driverRes?.detectedModelId
        || driverRes?.resolvedModelId
        || poolEntry.hostSession?.getTransportDiagnostics?.()?.detectedModelId
        || null;
      if (resDetectedModel) {
        reportDetectedModel(resDetectedModel, driverRes?.hostId || resolvedHostId);
      }
      if (driverRes?.hostSessionId) hostSessionIdOut = driverRes.hostSessionId;
      run.transportMode = driverRes?.transportMode || poolEntry.hostSession?.transportMode || null;
      run.fallbackReason = driverRes?.fallbackReason || null;
      if (typeof driverRes?.assistantText === 'string' && driverRes.assistantText.trim()) {
        const resTrimmed = driverRes.assistantText.trim();
        const curTrimmed = String(run.assistantText || '').trim();
        if (!curTrimmed) {
          emitFrame('message_delta', { blockId: `msg-${runId}`, deltaText: resTrimmed });
        } else if (resTrimmed.startsWith(curTrimmed) && resTrimmed.length > curTrimmed.length) {
          const tail = resTrimmed.slice(curTrimmed.length).trimStart();
          if (tail) {
            emitFrame('message_delta', { blockId: `msg-${runId}`, deltaText: `\n\n${tail}` });
          }
        }
      }
      if (
        driverRes?.usage
        && (Number(driverRes.usage.occupancyTokens) > 0 || (Number(driverRes.usage.inputTokens) || 0) + (Number(driverRes.usage.outputTokens) || 0) > 0)
      ) {
        run.usage = driverRes.usage;
      }
      if (Array.isArray(driverRes?.fileDiffs)) {
        for (const d of driverRes.fileDiffs) {
          if (d?.filePath || d?.file) recordTouched(d.filePath || d.file);
        }
      }
      if (Array.isArray(driverRes?.permissionDenials) && driverRes.permissionDenials.length > 0) {
        if (!Array.isArray(run.permissionDenials)) run.permissionDenials = [];
        for (const denial of driverRes.permissionDenials) {
          if (!denial || typeof denial !== 'object') continue;
          const sig = `${denial.toolName || ''}|${denial.sanitizedTarget || ''}|${denial.reason || ''}`;
          if (!run.permissionDenials.some(x => x && `${x.toolName || ''}|${x.sanitizedTarget || ''}|${x.reason || ''}` === sig)) {
            run.permissionDenials.push({ ...denial });
          }
        }
      }
      if (driverRes?.aborted) {
        run.aborted = true;
        const hostAborted = String(driverRes?.stopReason || '').trim();
        stopReason = hostAborted && hostAborted !== 'permission_denied' ? hostAborted : 'aborted_by_user';
      } else if (driverRes?.timedOut) {
        timedOut = true;
        timeoutKind = driverRes.timeoutKind || 'WALL_TIMEOUT';
        const hostTimedOut = String(driverRes?.stopReason || '').trim();
        stopReason = hostTimedOut && hostTimedOut !== 'permission_denied'
          ? hostTimedOut
          : (timeoutKind === 'IDLE_TIMEOUT' ? 'idle_timeout' : 'wall_timeout');
      } else {
        stopReason = resolveTurnStopReason({ driverRes, run, effectiveDispatchTier });
      }
    } else {
      const resolvedFallback = await resolveHostForExecution(resolvedHostId, driver, {
        homeDir,
        runtimeBaseDir,
        usableCredential: securityCtx.usableCredential,
      }).catch(() => ({ hostId: null, mode: null }));
      if (resolvedFallback.hostId && resolvedFallback.mode === 'cli' && typeof driver.runManagedHostCliSession === 'function') {
        const tmpBase = await realpath(tmpdir());
        const traceDir = await mkdtemp(join(tmpBase, 'sfs-ws-stream-tr-'));
        try {
          const bundleId = `sfs-ws-${Date.now().toString(36)}`;
          const sessionMeta = buildManagedSessionMetadata(safeSessionId, bundleId);
          await driver.runManagedHostCliSession({
            hostId: resolvedFallback.hostId,
            prompt: buildStage1CliPromptEnvelope(
              `${graphContextSummary ? `${graphContextSummary}\n` : ''}${buildExploratoryPrompt(
                latestSessionDoc.turns.map(t => ({ role: 'user', content: t.prompt })),
                safeSample,
              )}`,
              {
                anchor: effectiveAnchor,
                dispatchTier: effectiveDispatchTier,
                anchorArtifactContext,
              },
            ),
            workspaceRoot: cwdRoot,
            toolProfile: effectiveToolProfile,
            traceOutputDir: traceDir,
            bundleId,
            subject: sessionMeta.subject,
            attempt: sessionMeta.attempt,
            sourceEnv: buildStudioChildEnv(process.env),
            launchRoleSpec: { role: 'worker', duty: '探索工作台对话' },
            signal: run.abortController.signal,
            turnIdleTimeoutMs: turnBudgets.turnIdleTimeoutMs,
            maxWallMs: turnBudgets.maxWallMs,
            timeoutMs: turnBudgets.maxWallMs,
          });
          const reply = await readManagedReplyFromTrace(traceDir, bundleId);
          if (reply) {
            emitFrame('message_delta', { blockId: `msg-${runId}`, deltaText: reply });
          }
        } finally {
          await rm(traceDir, { recursive: true, force: true }).catch(() => {});
        }
      } else {
        throw Object.assign(
          new Error(`当前宿主 ${resolvedHostId} 尚未配置可用的本地流式运行通道。`),
          { statusCode: 503, code: 'NO_AVAILABLE_HOST' },
        );
      }
    }
  } finally {
    run.activeMarkTouched = null;
  }

  return {
    stopReason,
    hostSessionIdOut,
    agentTouchedPaths,
    aborted: Boolean(run.aborted || run.abortController.signal.aborted),
    timedOut,
    ...(timeoutKind ? { timeoutKind } : {}),
    ...(detectedModelIdOut ? { detectedModelId: detectedModelIdOut } : {}),
  };
}

export async function executeManagedTurnRun({
  run,
  scrubWithWorktree,
  emitFrame,
  meta,
  sessionExecChains,
  hostPool,
  idleTimeoutMs,
  maxActivePerRoot,
}) {
  const {
    layout,
    driver,
    securityCtx,
    homeDir,
    runtimeBaseDir,
    sliceId,
    contextWindowTokens,
    resolvedHostId,
    resolvedModelId = null,
    resolvedModelFamily = null,
    cleanAddDirs = [],
    safeSessionId,
    runId,
    turnIndex,
    turnRecord,
    persistedSession,
    effectiveAnchor,
    effectiveDispatchTier,
    effectiveToolProfile,
    hasActiveDraft,
    resolvedDraftSliceId,
    resolvedDraftOverlayDir,
    effectiveReadOnlySourceFiles,
    effectiveLeaseManager,
    cleanParentTxnId,
    cleanReviewTargets,
    cleanMentions,
    safePrompt,
    safeSample,
    effectiveCliEnvInitScript,
    graphContextSummary,
    anchorArtifactContext = '',
    effectiveOnTxnCommitted,
    effectiveOnTurnFinalized,
    mockRunner,
  } = meta;

  const effectiveWinTokens = Number(contextWindowTokens)
    || DEFAULT_EXPLORE_CONTEXT_WINDOW_MAP[resolvedHostId]
    || 128000;
  let stopReason = 'end_turn';
  let latestSessionDoc = persistedSession;
  let hostSessionIdOut = persistedSession.hostSessionId || null;

  // 每会话单飞互斥：同一 sessionId 同一时刻仅允许 1 个轮次执行 --resume，杜绝转录文件竞态破坏
  await withSessionLock(sessionExecChains, `${layout.rootDigest}:${safeSessionId}`, async () => {
    const refreshedBeforeExec = await loadSessionFromDisk(layout, safeSessionId, resolvedHostId, { homeDir, runtimeBaseDir });
    if (refreshedBeforeExec.exists) {
      latestSessionDoc = refreshedBeforeExec.session;
      if (latestSessionDoc.hostSessionId) {
        hostSessionIdOut = latestSessionDoc.hostSessionId;
      }
    }

    const effectiveCheckpointPrefix = [
      latestSessionDoc.checkpointPrefix || '',
      graphContextSummary || '',
    ].filter(Boolean).join('');

    const invokeCore = async ({ cwdRoot, markTouched, setDetectedAuthorModel = null }) => {
      const res = await runAgentCoreForTurn({
        cwdRoot,
        markTouched,
        setDetectedAuthorModel,
        run,
        emitFrame,
        layout,
        driver,
        securityCtx,
        homeDir,
        runtimeBaseDir,
        mockRunner,
        latestSessionDoc,
        safeSessionId,
        runId,
        turnIndex,
        resolvedHostId,
        resolvedModelId,
        cleanAddDirs,
        effectiveCheckpointPrefix,
        graphContextSummary,
        anchorArtifactContext,
        effectiveAnchor,
        cleanParentTxnId,
        resolvedDraftSliceId,
        effectiveDispatchTier,
        effectiveToolProfile,
        effectiveCliEnvInitScript,
        effectiveWinTokens,
        safePrompt,
        safeSample,
        cleanMentions,
        hostPool,
        idleTimeoutMs,
        maxActivePerRoot,
        initialHostSessionIdOut: hostSessionIdOut,
      });
      stopReason = res.stopReason;
      hostSessionIdOut = res.hostSessionIdOut;
      return {
        aborted: res.aborted,
        agentTouchedPaths: res.agentTouchedPaths,
        ...(res.detectedModelId ? { detectedModelId: res.detectedModelId } : {}),
      };
    };

    try {
      if (effectiveDispatchTier === 'think') {
        // 思考态（readonly）：不申请写租约；若存在活跃 v2 草稿则定位至固定路径工作树
        let thinkCwd = layout.rootReal;
        if (hasActiveDraft) {
          const fixedCandidate = join(layout.draftWorktreesDir, resolvedDraftSliceId);
          const leaseStatus = effectiveLeaseManager.getLeaseStatus(layout.rootReal, layout.rootDigest);
          if (leaseStatus.busy && (await isDirNoFollow(fixedCandidate))) {
            thinkCwd = await realpath(fixedCandidate).catch(() => fixedCandidate);
          } else {
            const wt = await ensureFixedDraftWorktree({
              repoReal: layout.rootReal,
              overlayReal: resolvedDraftOverlayDir,
              sliceId: resolvedDraftSliceId,
              runtimeBaseDir,
              homeDir,
            });
            thinkCwd = wt.worktreeDir;
          }
        }
        run.effectiveWorktreeRoot = thinkCwd;
        await invokeCore({ cwdRoot: thinkCwd, markTouched: () => {} });
      } else {
        // 执行态（exec）：经全写者短租约 + L2 事务管理器运行，进程退出即刻释锁
        const runExecUnderTxn = async (cwdRoot) => {
          try {
            const txnOut = await executeWriteTransaction(
              {
                rootReal: layout.rootReal,
                worktreeRoot: cwdRoot !== layout.rootReal ? cwdRoot : null,
                draftSliceId: resolvedDraftSliceId,
                draftOverlayDir: resolvedDraftOverlayDir,
                runtimeBaseDir,
                homeDir,
                sessionId: safeSessionId,
                turnId: runId,
                owner: resolvedHostId,
                kind: 'agent',
                authorHostId: resolvedHostId,
                authorModelId: resolvedModelId || null,
                authorModelFamily: resolvedModelFamily || null,
                leaseManager: effectiveLeaseManager,
                allowedWritePathPredicate: effectiveToolProfile === 'doc_edit' ? isDocEditAllowedPath : null,
                readOnlySourceFiles: effectiveReadOnlySourceFiles,
                onTransactionCommitted: effectiveOnTxnCommitted
                  ? async (txnRec) => {
                      await effectiveOnTxnCommitted(txnRec, {
                        workspaceRoot: layout.rootReal,
                        homeDir,
                        runtimeBaseDir,
                        sessionId: safeSessionId,
                        runId,
                        parentTxnId: cleanParentTxnId,
                        anchor: effectiveAnchor,
                        reviewTargets: cleanReviewTargets,
                      });
                    }
                  : null,
              },
              async ({ markTouched, setDetectedAuthorModel }) =>
                invokeCore({ cwdRoot, markTouched, setDetectedAuthorModel }),
            );
            run.txn = txnOut.txn;
            return txnOut.txn;
          } catch (err) {
            if (err?.txn) run.txn = err.txn;
            throw err;
          }
        };

        if (hasActiveDraft) {
          // v2 活跃草稿：在单仓短租约内刷新固定路径合成工作树，执行事务后立即同步回 iteration-drafts/<sliceId>/files
          await effectiveLeaseManager.withWriteLease(
            {
              rootReal: layout.rootReal,
              rootKey: layout.rootDigest,
              owner: resolvedHostId,
              kind: 'agent',
              sessionId: safeSessionId,
            },
            async () => {
              const wt = await ensureFixedDraftWorktree({
                repoReal: layout.rootReal,
                overlayReal: resolvedDraftOverlayDir,
                sliceId: resolvedDraftSliceId,
                runtimeBaseDir,
                homeDir,
              });
              run.effectiveWorktreeRoot = wt.worktreeDir;
              try {
                await runExecUnderTxn(wt.worktreeDir);
              } finally {
                if (run.txn && Array.isArray(run.txn.changes) && run.txn.changes.length > 0) {
                  await syncDraftWorktreeToOverlay({
                    worktreeDir: wt.worktreeDir,
                    overlayReal: resolvedDraftOverlayDir,
                    changes: run.txn.changes,
                  });
                }
              }
            },
          );
        } else {
          run.effectiveWorktreeRoot = layout.rootReal;
          await runExecUnderTxn(layout.rootReal);
        }
      }
    } catch (err) {
      if (run.abortController.signal.aborted || run.aborted) {
        run.aborted = true;
        stopReason = 'aborted_by_user';
      } else {
        run.status = 'failed';
        stopReason = err?.code || 'execution_error';
        const errMsg = scrubWithWorktree(err?.message || '流式执行失败');
        emitFrame('message_delta', { blockId: `msg-${runId}`, deltaText: errMsg });
      }
    } finally {
      await finalizeAndPersistTurn({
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
      });
    }
  });
}
