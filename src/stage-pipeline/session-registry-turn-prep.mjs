// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027

/**
 * sendTurn 轮次前置准备：参数校验、宿主自动协商、跨宿主带摘要分叉、初始轮次落盘与运行上下文构造。
 */

import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { defaultWriteLeaseManager } from '../execution-txn-manager.mjs';
import {
  ensureStudioRuntimeDirs,
  normalizeSliceId,
  resolveStudioRuntimeLayout,
} from '../runtime-store.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import { registerAnchorSession } from '../task-session-binding.mjs';
import {
  getLastValidPreferencesSnapshot,
  readPreferencesSafe,
  resolveEffectiveHostSelection,
  sanitizeSegment,
} from './environment.mjs';
import { assertSafeChatOrSampleInput, resolveSecurityContext } from './sandbox.mjs';
import {
  VALID_SESSION_ROLES,
  buildAnchorArtifactPromptContext,
  buildDeterministicArtifactContextSummary,
  normalizeExploreHostId,
  normalizeSessionAnchor,
  scrubStreamSecretAndPaths,
} from './session-helpers.mjs';
import {
  forkSessionRecord,
  loadSessionFromDisk,
  pruneOldRuns,
  saveSessionToDisk,
  withSessionLock,
} from './session-registry-store.mjs';
import { createRunEmitter } from './session-registry-stream.mjs';
import {
  buildIsolatedDenyReadPaths,
  resolveAndValidateIsolatedTokenRequest,
} from './session-registry-isolation.mjs';
import { bindIsolatedUsabilitySession } from '../guided-workbench/isolated-blindwalk.mjs';

export async function resolveTurnHostSelection({
  requestedHost,
  hasMock,
  driver,
  effectiveCliEnvInitScript,
  preferredHostId,
  hasCustomDriverLoader,
  homeDir = null,
  env = process.env,
}) {
  let availableHosts = [];
  if (typeof driver?.probeAvailableHosts === 'function') {
    availableHosts = await driver.probeAvailableHosts({
      cliEnvInitScript: effectiveCliEnvInitScript || '',
      ...(homeDir ? { homeDir } : {}),
      env: env && typeof env === 'object' ? env : process.env,
    }).catch(() => []);
  }
  if (!Array.isArray(availableHosts)) availableHosts = [];
  const requested = requestedHost || 'auto';
  const effectivePreferred = requested !== 'auto'
    ? requested
    : (preferredHostId && preferredHostId !== '' ? preferredHostId : 'auto');
  const selection = resolveEffectiveHostSelection(availableHosts, effectivePreferred);
  if (selection.hostId) {
    return {
      ...selection,
      resolvedHostId: normalizeExploreHostId(selection.hostId, { allowAuto: false, allowDeepseekHarness: true }),
    };
  }
  if (hasMock && requested !== 'auto' && availableHosts.length === 0) {
    return {
      hostId: requested,
      hostResolvedFrom: 'explicit',
      preferredHostId: requested,
      preferredHostUnavailable: false,
      resolvedHostId: normalizeExploreHostId(requested, { allowAuto: false, allowDeepseekHarness: true }),
    };
  }
  if (hasMock && selection.hostResolvedFrom === 'auto' && !selection.preferredHostUnavailable) {
    return {
      hostId: 'claude-code',
      hostResolvedFrom: 'auto',
      preferredHostId: 'auto',
      preferredHostUnavailable: false,
      resolvedHostId: 'claude-code',
    };
  }
  if (
    hasCustomDriverLoader
    && typeof driver?.createStreamingHostSession === 'function'
    && availableHosts.length === 0
    && !(selection.hostResolvedFrom === 'explicit' && preferredHostId && preferredHostId !== 'auto' && requested === 'auto')
  ) {
    const fallback = requested !== 'auto'
      ? requested
      : (preferredHostId && preferredHostId !== 'auto' ? preferredHostId : 'claude-code');
    return {
      hostId: fallback,
      hostResolvedFrom: (requested !== 'auto' || (preferredHostId && preferredHostId !== 'auto')) ? 'explicit' : 'auto',
      preferredHostId: preferredHostId && preferredHostId !== 'auto' ? preferredHostId : (requested !== 'auto' ? requested : 'auto'),
      preferredHostUnavailable: false,
      resolvedHostId: normalizeExploreHostId(fallback, { allowAuto: false, allowDeepseekHarness: true }),
    };
  }
  if (selection.hostResolvedFrom === 'explicit' || selection.preferredHostUnavailable) {
    throw Object.assign(
      new Error(`当前显式锁定的宿主 ${selection.preferredHostId} 暂不可用，已失败关闭，不会静默切换其他引擎。`),
      {
        statusCode: 503,
        code: 'NO_AVAILABLE_HOST',
        hostResolvedFrom: 'explicit',
        preferredHostId: selection.preferredHostId,
        preferredHostUnavailable: true,
      },
    );
  }
  throw Object.assign(
    new Error('当前本机未检测到可用的受管智能体 CLI，请安装 Antigravity (agy)、Claude Code、Codex、Kimi Code 或 DeepSeek Harness（dsh） 后重试。'),
    { statusCode: 503, code: 'NO_AVAILABLE_HOST', hostResolvedFrom: 'auto', preferredHostId: 'auto', preferredHostUnavailable: false },
  );
}

export async function resolveTurnHostId(options = {}) {
  const selection = await resolveTurnHostSelection(options);
  return selection.resolvedHostId;
}

export async function prepareAndPersistTurnStart({
  runs,
  sessionInitChains,
  maxEventsPerRun,
  maxRunsRetained,
  bootId = null,
  driverLoader,
  hasCustomDriverLoader,
  defaultOnTxnCommitted,
  defaultOnTurnFinalized,
  options,
}) {
  const {
    workspaceRoot = '.',
    homeDir = null,
    runtimeBaseDir = null,
    sessionId = null,
    repoId = null,
    hostId = 'auto',
    modelId = null,
    addDirs = [],
    role = null,
    sliceTrack = null,
    anchor = null,
    title = null,
    message = '',
    sampleText = '',
    mentions = [],
    attachmentRefs = [],
    permissionMode = 'sandbox_auto',
    dispatchTier = null,
    toolProfile = null,
    parentTxnId = null,
    reviewTargets = [],
    sliceId = 'default',
    injectGraphSummary = true,
    activeDraftOverlayDir = null,
    draftSliceId = null,
    readOnlySourceFiles = [],
    isolatedToken = null,
    isolatedWorkspaceRoot = null,
    isolatedMode = null,
    isolationDenyReadPaths = [],
    skipStage1PromptEnvelope = false,
    useOsSandbox = true,
    leaseManager = defaultWriteLeaseManager,
    contextWindowTokens = null,
    extraSecrets = [],
    onTransactionCommitted = null,
    onTurnFinalized = null,
    mockRunner = null,
  } = options;

  const cleanMsg = String(message ?? '').trim();
  const cleanSample = String(sampleText ?? '').trim();
  if (!cleanMsg && !cleanSample) {
    throw Object.assign(new Error('请输入消息内容或附带有效参考材料。'), {
      statusCode: 400,
      code: 'INVALID_EXPLORE_MESSAGE',
    });
  }

  const requestedHost = normalizeExploreHostId(hostId || 'auto', {
    allowAuto: true,
    allowDeepseekHarness: true,
  });

  const securityCtx = await resolveSecurityContext({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    extraSecrets,
  });
  assertSafeChatOrSampleInput([cleanMsg, cleanSample].filter(Boolean).join('\n'), {
    endpointTier: securityCtx.endpointTier,
    extraSecrets: securityCtx.secretLiterals,
  });

  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const driver = await Promise.resolve(driverLoader()).catch(() => ({}));
  const hasMock = typeof mockRunner === 'function';
  let studioPrefs = {};
  const prefsInput = { effectiveHomeDir: options?.effectiveHomeDir ?? null, homeDir };
  const turnPrefsFallback = (options?.fallbackPreferences && typeof options.fallbackPreferences === 'object')
    ? options.fallbackPreferences
    : getLastValidPreferencesSnapshot(prefsInput);
  try {
    const prefsRead = await readPreferencesSafe(
      prefsInput,
      { fallbackPreferences: turnPrefsFallback },
    );
    studioPrefs = prefsRead.preferences || {};
  } catch (err) {
    if (options?.preferredHostIdOverride) {
      studioPrefs = {
        preferredHostId: options.preferredHostIdOverride,
        cliEnvInitScript: options?.cliEnvInitScriptOverride || '',
      };
    } else {
      throw err;
    }
  }
  const effectiveCliEnvInitScript = (typeof studioPrefs?.cliEnvInitScript === 'string' && studioPrefs.cliEnvInitScript.trim())
    ? studioPrefs.cliEnvInitScript.trim()
    : (typeof options?.cliEnvInitScriptOverride === 'string' && options.cliEnvInitScriptOverride.trim() ? options.cliEnvInitScriptOverride.trim() : null);

  let existingBoundPreview = null;
  if (requestedHost === 'auto' && !isolatedToken && typeof sessionId === 'string' && sessionId.trim()) {
    const previewSessionId = sanitizeSegment(sessionId, '');
    if (previewSessionId) {
      try {
        const preview = await loadSessionFromDisk(layout, previewSessionId, 'claude-code', { homeDir, runtimeBaseDir });
        if (preview.exists && preview.session?.hostBound && preview.session?.hostId) existingBoundPreview = preview.session;
      } catch {}
    }
  }
  const preferredHostForSelection = existingBoundPreview?.hostId
    || studioPrefs?.preferredHostId
    || options?.preferredHostIdOverride
    || 'auto';
  const hostSelection = await resolveTurnHostSelection({
    requestedHost,
    hasMock,
    driver,
    effectiveCliEnvInitScript,
    preferredHostId: preferredHostForSelection,
    hasCustomDriverLoader,
    homeDir: homeDir || homedir(),
    env: options?.env || process.env,
  });
  let resolvedHostId = hostSelection.resolvedHostId;
  let hostResolvedFrom = hostSelection.hostResolvedFrom;
  let preferredHostId = hostSelection.preferredHostId;
  let preferredHostUnavailable = hostSelection.preferredHostUnavailable;

  const rawIsolatedToken = typeof isolatedToken === 'string' && isolatedToken.trim() ? isolatedToken.trim() : null;
  if (!rawIsolatedToken && typeof isolatedWorkspaceRoot === 'string' && isolatedWorkspaceRoot.trim()) {
    throw Object.assign(
      new Error('物理隔离会话必须通过服务端签发的 isolatedToken 启动，严禁直接传入路径。'),
      { statusCode: 400, code: 'ISOLATED_CLIENT_PATH_FORBIDDEN' },
    );
  }
  let validatedIsolatedEntry = null;
  if (rawIsolatedToken) {
    let existingClientTurns = false;
    if (typeof sessionId === 'string' && sessionId.trim()) {
      const existingCheck = await loadSessionFromDisk(layout, sanitizeSegment(sessionId, ''), resolvedHostId, { homeDir, runtimeBaseDir });
      existingClientTurns = Boolean(existingCheck.exists && Array.isArray(existingCheck.session?.turns) && existingCheck.session.turns.length > 0);
    }
    validatedIsolatedEntry = resolveAndValidateIsolatedTokenRequest({
      isolatedToken: rawIsolatedToken,
      repoRootReal: layout.rootReal,
      clientSessionId: typeof sessionId === 'string' ? sessionId.trim() : null,
      hasClientPathOverride: false,
      existingSessionHasTurns: existingClientTurns,
    });
    if (isolatedWorkspaceRoot && resolve(isolatedWorkspaceRoot) !== resolve(validatedIsolatedEntry.isolatedDirReal)) {
      throw Object.assign(
        new Error('物理隔离会话拒绝与服务端托管目录不一致的路径参数。'),
        { statusCode: 400, code: 'ISOLATED_CLIENT_PATH_FORBIDDEN' },
      );
    }
  }
  const isIsolatedSession = Boolean(validatedIsolatedEntry);
  const resolvedIsolatedRoot = isIsolatedSession ? validatedIsolatedEntry.isolatedDirReal : null;
  const resolvedIsolatedMode = isIsolatedSession ? (isolatedMode || validatedIsolatedEntry.mode) : null;
  const resolvedIsolationDenyReadPaths = isIsolatedSession
    ? buildIsolatedDenyReadPaths({
        repoRootReal: layout.rootReal,
        runtimeBase: layout.runtimeBase,
        registeredRepoRoots: Array.isArray(isolationDenyReadPaths) ? isolationDenyReadPaths : [],
        homeDir,
        isolatedDirReal: resolvedIsolatedRoot,
      })
    : [];
  const effectiveSkipStage1PromptEnvelope = Boolean(isIsolatedSession || skipStage1PromptEnvelope);

  const requestedSessionId = isIsolatedSession
    ? `iso-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`
    : sanitizeSegment(
        sessionId,
        `exp-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`,
      );

  const normRole = isIsolatedSession
    ? 'review'
    : (typeof role === 'string' && VALID_SESSION_ROLES.has(role.trim().toLowerCase())
      ? role.trim().toLowerCase()
      : null);
  const normAnchor = isIsolatedSession ? null : normalizeSessionAnchor(anchor);
  const normSliceTrack = isIsolatedSession
    ? null
    : (typeof sliceTrack === 'string' && sliceTrack.trim()
      ? sliceTrack.trim().slice(0, 64)
      : null);

  let cleanModelId = typeof modelId === 'string' && modelId.trim()
    ? modelId.trim().slice(0, 120)
    : null;
  const cleanAddDirs = isIsolatedSession
    ? []
    : [...new Set(
        (Array.isArray(addDirs) ? addDirs : [])
          .map(d => (typeof d === 'string' ? d.trim() : ''))
          .filter(Boolean),
      )].slice(0, 8);
  const inferFamilyFn = typeof driver?.inferModelFamily === 'function' ? driver.inferModelFamily : null;
  let resolvedModelFamily = inferFamilyFn ? inferFamilyFn(resolvedHostId, cleanModelId) : null;

  // 宿主与模型家族首轮绑定不可原地覆写：若已有绑定会话收到不同 hostId 或 modelFamily，必走带摘要分叉派生新会话
  let activeSessionId = requestedSessionId;
  let forkedFromSessionId = null;
  let forkedByHostSwitch = false;
  let forkStrategyOut = null;

  const preCheck = isIsolatedSession
    ? { exists: false, session: null }
    : await loadSessionFromDisk(layout, requestedSessionId, resolvedHostId, { homeDir, runtimeBaseDir });
  if (preCheck.exists && preCheck.session.hostBound) {
    if (requestedHost === 'auto') {
      if (resolvedHostId !== preCheck.session.hostId) {
        hostResolvedFrom = 'explicit';
        preferredHostId = preCheck.session.hostId;
        preferredHostUnavailable = false;
      }
      resolvedHostId = preCheck.session.hostId;
    }
    if (!cleanModelId && preCheck.session.modelId) cleanModelId = preCheck.session.modelId;
    if (!resolvedModelFamily && preCheck.session.modelFamily) resolvedModelFamily = preCheck.session.modelFamily;
    const familySwitched = Boolean(
      resolvedModelFamily
      && preCheck.session.modelFamily
      && resolvedModelFamily !== preCheck.session.modelFamily,
    );
    if (resolvedHostId !== preCheck.session.hostId || familySwitched) {
      const fromIdx = Math.max(0, preCheck.session.turns.length - 1);
      const forked = await forkSessionRecord({
        runs,
        workspaceRoot: layout.rootReal,
        homeDir,
        runtimeBaseDir,
        sessionId: requestedSessionId,
        fromTurnIndex: fromIdx,
        hostId: resolvedHostId,
        modelId: cleanModelId,
        modelFamily: resolvedModelFamily,
        role: normRole || preCheck.session.role,
        anchor: normAnchor || preCheck.session.anchor,
        sliceTrack: normSliceTrack || preCheck.session.sliceTrack,
        extraSecrets,
      });
      activeSessionId = forked.newSessionId;
      forkedFromSessionId = requestedSessionId;
      forkedByHostSwitch = true;
      forkStrategyOut = forked.forkStrategy;
    }
  }

  const safeSessionId = activeSessionId;
  const track = resolvedHostId === 'deepseek-harness'
    ? 'acp_native'
    : 'jsonl_stream';
  const runId = `run-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
  const cleanClientTurnId = typeof options?.turnId === 'string' && options.turnId.trim()
    ? options.turnId.trim().slice(0, 120)
    : null;
  const cleanMentions = isIsolatedSession
    ? []
    : (Array.isArray(mentions)
      ? mentions.slice(0, 32).map(m => ({
          kind: String(m?.kind || 'file').slice(0, 32),
          ref: String(m?.ref || m?.relPath || m?.id || '').slice(0, 260),
        }))
      : []);
  const safePrompt = scrubStreamSecretAndPaths(
    cleanMsg || '请基于附带材料完成核对分析。',
    layout.rootReal,
    securityCtx.secretLiterals,
    securityCtx.endpointTier,
  );
  const safeSample = !isIsolatedSession && cleanSample
    ? maskSensitiveLiterals(cleanSample, { extraSecrets: securityCtx.secretLiterals, endpointTier: securityCtx.endpointTier })
    : '';
  const turnAtIso = new Date().toISOString();

  const normDispatchTier = typeof dispatchTier === 'string' ? dispatchTier.trim().toLowerCase() : '';
  const normToolProfile = typeof toolProfile === 'string' ? toolProfile.trim().toLowerCase() : '';
  const effectiveDispatchTier = isIsolatedSession
    ? 'think'
    : (normDispatchTier === 'think'
      ? 'think'
      : normDispatchTier === 'exec'
        ? 'exec'
        : (normToolProfile === 'readonly' || permissionMode === 'readonly' ? 'think' : 'exec'));
  const effectiveToolProfile = isIsolatedSession || effectiveDispatchTier === 'think'
    ? 'readonly'
    : (normToolProfile === 'doc_edit' || normToolProfile === 'code_and_test'
        ? normToolProfile
        : 'code_and_test');
  const hasActiveDraft = !isIsolatedSession && Boolean(
    (typeof activeDraftOverlayDir === 'string' && activeDraftOverlayDir.trim())
    || (typeof draftSliceId === 'string' && draftSliceId.trim()),
  );
  const resolvedDraftSliceId = hasActiveDraft
    ? normalizeSliceId(draftSliceId || 'v2-draft')
    : null;
  const resolvedDraftOverlayDir = hasActiveDraft
    ? (
        typeof activeDraftOverlayDir === 'string' && activeDraftOverlayDir.trim()
          ? resolve(activeDraftOverlayDir.trim())
          : join(layout.iterationDraftsDir, resolvedDraftSliceId, 'files')
      )
    : null;
  const effectiveReadOnlySourceFiles = isIsolatedSession
    ? []
    : (Array.isArray(readOnlySourceFiles)
      ? readOnlySourceFiles.filter(p => typeof p === 'string' && p.trim())
      : []);
  const effectiveLeaseManager = leaseManager && typeof leaseManager.withWriteLease === 'function'
    ? leaseManager
    : defaultWriteLeaseManager;
  const cleanParentTxnId = isIsolatedSession
    ? null
    : (typeof parentTxnId === 'string' && parentTxnId.trim() ? parentTxnId.trim() : null);
  const cleanReviewTargets = isIsolatedSession
    ? []
    : (Array.isArray(reviewTargets) ? reviewTargets.map(String).filter(Boolean) : []);

  // 同仓 1 Writer (exec) + N Readers (think) 并发护栏：落盘前拦截第二路同仓不同会话 exec 防击穿 L2 CAS 回滚
  if (effectiveDispatchTier === 'exec') {
    for (const activeRun of runs.values()) {
      if (
        activeRun
        && activeRun.status === 'running'
        && activeRun.rootDigest === layout.rootDigest
        && activeRun.dispatchTier === 'exec'
        && activeRun.sessionId !== safeSessionId
      ) {
        throw Object.assign(
          new Error('当前仓库已有另一可写执行会话正在运行；为保护事务前像与 CAS 回滚一致性，同一仓库同时仅允许 1 路可写执行（可随时并发开启只读探讨/审阅会话）。'),
          { statusCode: 409, code: 'CONCURRENT_EXEC_BUSY' },
        );
      }
    }
  }

  // 串行化单会话落盘登记（避免并发 sendTurn 竞争 turnIndex 与 sessions/<sid>.json）
  const { persistedSession, turnIndex, turnRecord, effectiveAnchor } = await withSessionLock(
    sessionInitChains,
    `${layout.rootDigest}:${safeSessionId}`,
    async () => {
      const loaded = await loadSessionFromDisk(layout, safeSessionId, resolvedHostId, { homeDir, runtimeBaseDir });
      const session = loaded.session;
      if (!session.hostBound) {
        session.hostId = resolvedHostId;
        session.hostBound = true;
      }
      if (cleanModelId && !session.modelId) session.modelId = cleanModelId;
      if (resolvedModelFamily && !session.modelFamily) session.modelFamily = resolvedModelFamily;
      if (repoId) session.repoId = String(repoId).slice(0, 160);
      session.storageRoot = layout.rootReal;
      if (normRole) session.role = normRole;
      if (normSliceTrack) session.sliceTrack = normSliceTrack;
      if (normAnchor) session.anchor = normAnchor;
      if (typeof title === 'string' && title.trim() && !session.title) {
        session.title = maskSensitiveLiterals(title.trim().slice(0, 120), {
          extraSecrets: securityCtx.secretLiterals,
          endpointTier: securityCtx.endpointTier,
        });
      }
      const nextTurnIdx = session.turns.length;
      const nextTurnRecord = {
        turnIndex: nextTurnIdx,
        runId,
        ...(cleanClientTurnId ? { turnId: cleanClientTurnId } : {}),
        hostId: resolvedHostId,
        ...(cleanModelId ? { modelId: cleanModelId } : {}),
        ...(resolvedModelFamily ? { modelFamily: resolvedModelFamily } : {}),
        track,
        dispatchTier: effectiveDispatchTier,
        toolProfile: effectiveToolProfile,
        draftSliceId: resolvedDraftSliceId,
        txnId: null,
        ...(cleanParentTxnId ? { parentTxnId: cleanParentTxnId } : {}),
        changes: [],
        prompt: safePrompt,
        mentions: cleanMentions,
        attachmentRefs: isIsolatedSession ? [] : (Array.isArray(attachmentRefs) ? attachmentRefs.slice(0, 16).map(String) : []),
        permissionMode: isIsolatedSession ? 'readonly' : (permissionMode === 'ask' ? 'ask' : 'sandbox_auto'),
        sampleSourceMeta: safeSample
          ? { bytes: Buffer.byteLength(safeSample, 'utf8'), redacted: true }
          : null,
        thoughtText: '',
        assistantText: '',
        fileDiffs: [],
        planItems: [],
        usage: null,
        stopReason: 'running',
        aborted: false,
        at: turnAtIso,
      };
      session.turns.push(nextTurnRecord);
      if (!Array.isArray(session.messages)) session.messages = [];
      session.messages.push({
        role: 'user',
        content: safePrompt,
        ...(safeSample ? { sampleText: safeSample } : {}),
        turnIndex: nextTurnIdx,
        runId,
        ...(cleanClientTurnId ? { turnId: cleanClientTurnId } : {}),
        at: turnAtIso,
      });
      const saved = await saveSessionToDisk(layout, session);
      return {
        persistedSession: saved,
        turnIndex: nextTurnIdx,
        turnRecord: nextTurnRecord,
        effectiveAnchor: saved.anchor || null,
      };
    },
  );

  if (effectiveAnchor?.uid) {
    await registerAnchorSession({
      workspaceRoot: layout.rootReal,
      homeDir,
      runtimeBaseDir,
      anchorUid: effectiveAnchor.uid,
      sessionId: safeSessionId,
      setPrimary: persistedSession.role === 'primary',
    }).catch(() => {});
  }

  // 首轮或锚定轮确定性提取 10..15 行上下游图谱摘要及锚点上下文摘录（物理隔离会话强制跳过）
  let graphContextSummary = '';
  let anchorArtifactContext = '';
  if (!isIsolatedSession && injectGraphSummary !== false && effectiveAnchor?.kind === 'artifact' && effectiveAnchor.uid && turnIndex === 0) {
    const [graphRes, anchorCtxText] = await Promise.all([
      buildDeterministicArtifactContextSummary({
        repoRoot: layout.rootReal,
        anchorUid: effectiveAnchor.uid,
        maxLines: 15,
      }).catch(() => null),
      buildAnchorArtifactPromptContext({
        repoRoot: layout.rootReal,
        anchorUid: effectiveAnchor.uid,
      }).catch(() => ''),
    ]);
    if (graphRes?.ok && graphRes.summaryText) {
      graphContextSummary = graphRes.summaryText;
    }
    if (anchorCtxText) {
      anchorArtifactContext = anchorCtxText;
    }
  }

  const effectiveOnTxnCommitted = typeof onTransactionCommitted === 'function'
    ? onTransactionCommitted
    : defaultOnTxnCommitted;
  const effectiveOnTurnFinalized = typeof onTurnFinalized === 'function'
    ? onTurnFinalized
    : defaultOnTurnFinalized;

  if (isIsolatedSession && rawIsolatedToken) {
    bindIsolatedUsabilitySession(rawIsolatedToken, {
      repoRootReal: layout.rootReal,
      repoId: repoId || persistedSession?.repoId || null,
      sessionId: safeSessionId,
      runId,
    });
  }

  pruneOldRuns(runs, maxRunsRetained);
  const run = {
    runId,
    sessionId: safeSessionId,
    repoId: repoId ? String(repoId).slice(0, 160) : (persistedSession?.repoId || null),
    clientTurnId: cleanClientTurnId,
    clientStreamSeq: Number.isInteger(Number(options?.clientStreamSeq)) ? Number(options.clientStreamSeq) : null,
    clientDialogueEpoch: Number.isInteger(Number(options?.clientDialogueEpoch)) ? Number(options.clientDialogueEpoch) : null,
    bootId: bootId || null,
    stateRev: 1,
    rootDigest: layout.rootDigest,
    layout,
    turnIndex,
    hostId: resolvedHostId,
    hostResolvedFrom,
    preferredHostId,
    preferredHostUnavailable,
    modelId: cleanModelId,
    modelFamily: resolvedModelFamily,
    track,
    dispatchTier: effectiveDispatchTier,
    toolProfile: effectiveToolProfile,
    draftSliceId: resolvedDraftSliceId,
    effectiveWorktreeRoot: resolvedIsolatedRoot || layout.rootReal,
    isolatedToken: rawIsolatedToken,
    isolatedWorkspaceRoot: resolvedIsolatedRoot,
    isolatedMode: resolvedIsolatedMode,
    isolationDenyReadPaths: resolvedIsolationDenyReadPaths,
    isolationLevel: null,
    sandboxTier: null,
    isolationViolated: false,
    isolationViolation: null,
    txn: null,
    deferredTurnCompletePayload: null,
    activeMarkTouched: null,
    status: 'running',
    nextSeq: 0,
    events: [],
    subscribers: new Set(),
    abortController: new AbortController(),
    procHandle: null,
    activeHostSession: null,
    aborted: false,
    processGroupQuiescent: true,
    turnCompleteEmitted: false,
    thoughtText: '',
    assistantText: '',
    fileDiffs: [],
    planItems: [],
    permissionDenials: [],
    usage: null,
    extraSecrets: securityCtx.secretLiterals,
    endpointTier: securityCtx.endpointTier,
    startedAtMs: Date.now(),
    createdAt: new Date().toISOString(),
    finishedAt: null,
    completionPromise: null,
  };

  const { scrubWithWorktree, emitFrame } = createRunEmitter(run, {
    rootReal: layout.rootReal,
    maxEventsPerRun,
  });
  run.emitFrame = emitFrame;

  return {
    run,
    scrubWithWorktree,
    emitFrame,
    meta: {
      layout,
      driver,
      securityCtx,
      homeDir,
      runtimeBaseDir,
      sliceId,
      contextWindowTokens,
      resolvedHostId,
      hostResolvedFrom,
      preferredHostId,
      preferredHostUnavailable,
      resolvedModelId: cleanModelId,
      resolvedModelFamily,
      cleanAddDirs,
      safeSessionId,
      runId,
      turnIndex,
      turnRecord,
      persistedSession,
      effectiveAnchor,
      track,
      effectiveDispatchTier,
      effectiveToolProfile,
      hasActiveDraft,
      resolvedDraftSliceId,
      resolvedDraftOverlayDir,
      effectiveReadOnlySourceFiles,
      isolatedToken: rawIsolatedToken,
      isolatedWorkspaceRoot: resolvedIsolatedRoot,
      isolatedMode: resolvedIsolatedMode,
      isolationDenyReadPaths: resolvedIsolationDenyReadPaths,
      skipStage1PromptEnvelope: effectiveSkipStage1PromptEnvelope,
      useOsSandbox: useOsSandbox !== false,
      effectiveLeaseManager,
      cleanParentTxnId,
      cleanReviewTargets,
      cleanMentions,
      safePrompt,
      safeSample,
      effectiveCliEnvInitScript,
      graphContextSummary,
      anchorArtifactContext,
      effectiveOnTxnCommitted,
      effectiveOnTurnFinalized,
      mockRunner,
      forkedFromSessionId,
      forkedByHostSwitch,
      forkStrategyOut,
    },
  };
}
