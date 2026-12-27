// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027

import { randomBytes } from 'node:crypto';
import {
  lstat,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
} from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { assertSafePathWithinBase, resolveDefaultStudioPaths } from '../app-installer.mjs';
import {
  abandonClarifyState,
  buildStudioChildEnv,
  ensureStudioRuntimeDirs,
  migrateLegacySessionClarifyDraftOnce,
  readClarifyState,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
  writeClarifyState,
} from '../runtime-store.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import {
  isRegularFileNoFollow,
  loadExecutionDriver,
  readManagedReplyFromTrace,
  sanitizeSegment,
} from './environment.mjs';
import {
  assertSafeChatOrSampleInput,
  buildManagedSessionMetadata,
  maskStructuredDeep,
  resolveHostForExecution,
  resolveSecurityContext,
} from './sandbox.mjs';
import { buildExploratoryPrompt, normalizeExploreSessionRecord } from './session-helpers.mjs';

export async function resolveUnifiedExploreSessionStorage({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sessionId = null,
} = {}) {
  const effectiveHome = homeDir || homedir();
  const paths = resolveDefaultStudioPaths({ homeDir: effectiveHome });
  const layout = await resolveStudioRuntimeLayout({
    workspaceRoot: workspaceRoot || '.',
    homeDir: effectiveHome,
    runtimeBaseDir,
  });
  const safeSessionId = sessionId ? sanitizeSegment(sessionId, '') : '';
  return { paths, layout, safeSessionId };
}

export async function readExploreSessionFileSafe(layout, safeSessionId, { legacyPaths = null, defaultHostId = 'claude-code' } = {}) {
  const primaryFile = join(layout.sessionsDir, `${safeSessionId}.json`);
  await assertSafePathWithinBase(layout.safeBaseBoundary, primaryFile);
  try {
    const st = await lstat(primaryFile);
    if (st.isSymbolicLink()) {
      throw Object.assign(
        new Error(`会话文件为符号链接，已拒绝读取：${safeSessionId}`),
        { statusCode: 400, code: 'SYMLINK_FORBIDDEN' },
      );
    }
    const parsed = JSON.parse(await readFile(primaryFile, 'utf8'));
    return {
      exists: true,
      fromLegacy: false,
      filePath: primaryFile,
      session: normalizeExploreSessionRecord(parsed, {
        safeSessionId,
        rootDigest: layout.rootDigest,
        defaultHostId,
      }),
    };
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  if (legacyPaths) {
    const legacyFile = join(legacyPaths.prefsDir, 'exploratory-sessions', `${safeSessionId}.json`);
    try {
      await assertSafePathWithinBase(legacyPaths.homeDir, legacyFile);
      if (await isRegularFileNoFollow(legacyFile)) {
        const parsed = JSON.parse(await readFile(legacyFile, 'utf8'));
        return {
          exists: true,
          fromLegacy: true,
          filePath: primaryFile,
          session: normalizeExploreSessionRecord(parsed, {
            safeSessionId,
            rootDigest: layout.rootDigest,
            defaultHostId,
          }),
        };
      }
    } catch {}
  }

  return {
    exists: false,
    fromLegacy: false,
    filePath: primaryFile,
    session: normalizeExploreSessionRecord(null, {
      safeSessionId,
      rootDigest: layout.rootDigest,
      defaultHostId,
    }),
  };
}

async function findLatestSessionIdInDir(layout) {
  const entries = await readdir(layout.sessionsDir, { withFileTypes: true }).catch(() => []);
  const candidates = [];
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith('.json') || ent.isSymbolicLink()) continue;
    const full = join(layout.sessionsDir, ent.name);
    try {
      await assertSafePathWithinBase(layout.safeBaseBoundary, full);
      const st = await lstat(full);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      let sortStamp = st.mtimeMs || 0;
      try {
        const parsed = JSON.parse(await readFile(full, 'utf8'));
        if (parsed?.updatedAt) {
          const ms = Date.parse(parsed.updatedAt);
          if (Number.isFinite(ms)) sortStamp = Math.max(sortStamp, ms);
        }
      } catch {}
      candidates.push({
        sessionId: sanitizeSegment(basename(ent.name, '.json'), ''),
        sortStamp,
      });
    } catch {}
  }
  candidates.sort((a, b) => b.sortStamp - a.sortStamp || b.sessionId.localeCompare(a.sessionId));
  return candidates[0]?.sessionId || null;
}

async function migrateAnyLegacySessionClarifyIfNeeded(layout, { homeDir = null, runtimeBaseDir = null, sliceId = 'default', extraSecrets = [] } = {}) {
  const curClarify = await readClarifyState({
    workspaceRoot: layout.rootReal,
    homeDir,
    runtimeBaseDir,
    sliceId,
  });
  if (curClarify.initialized) {
    return curClarify;
  }
  const entries = await readdir(layout.sessionsDir, { withFileTypes: true }).catch(() => []);
  const legacyCandidates = [];
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith('.json') || ent.isSymbolicLink()) continue;
    const full = join(layout.sessionsDir, ent.name);
    try {
      await assertSafePathWithinBase(layout.safeBaseBoundary, full);
      const st = await lstat(full);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      const parsed = JSON.parse(await readFile(full, 'utf8'));
      if (parsed?.clarifyTreeDraft && typeof parsed.clarifyTreeDraft === 'object' && !Array.isArray(parsed.clarifyTreeDraft)) {
        const ts = Date.parse(parsed.updatedAt || '') || st.mtimeMs || 0;
        legacyCandidates.push({
          filePath: full,
          sessionId: sanitizeSegment(basename(ent.name, '.json'), ''),
          parsed,
          ts,
        });
      }
    } catch {}
  }
  if (legacyCandidates.length === 0) {
    return curClarify;
  }
  legacyCandidates.sort((a, b) => b.ts - a.ts);
  const newest = legacyCandidates[0];
  await migrateLegacySessionClarifyDraftOnce({
    workspaceRoot: layout.rootReal,
    homeDir,
    runtimeBaseDir,
    sessionId: newest.sessionId,
    legacyDraft: newest.parsed.clarifyTreeDraft,
    sliceId,
    extraSecrets,
  });
  for (const cand of legacyCandidates) {
    try {
      const cleaned = normalizeExploreSessionRecord({ ...cand.parsed, clarifyTreeDraft: null }, {
        safeSessionId: cand.sessionId,
        rootDigest: layout.rootDigest,
      });
      await writeAtomicWithFsync(cand.filePath, `${JSON.stringify(cleaned, null, 2)}\n`, {
        baseDir: layout.safeBaseBoundary,
      });
    } catch {}
  }
  return readClarifyState({
    workspaceRoot: layout.rootReal,
    homeDir,
    runtimeBaseDir,
    sliceId,
  });
}

/**
 * 读取当前工作区的探索澄清会话（会话历史来自 L3 sessions/*.json，四维澄清态统一来自 L4 clarify-state.json）。
 */
export async function readExploreClarifySession({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sessionId = null,
  sliceId = 'default',
  extraSecrets = [],
} = {}) {
  const { paths, layout, safeSessionId } = await resolveUnifiedExploreSessionStorage({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    sessionId,
  });
  const securityCtx = await resolveSecurityContext({ workspaceRoot, homeDir, runtimeBaseDir, extraSecrets });
  const maskPayload = val => maskStructuredDeep(val, {
    extraSecrets: securityCtx.secretLiterals,
    endpointTier: 'intranet_private',
  });

  const clarifyRes = await migrateAnyLegacySessionClarifyIfNeeded(layout, {
    homeDir,
    runtimeBaseDir,
    sliceId,
    extraSecrets: securityCtx.secretLiterals,
  });
  const clarifyDraftOut = clarifyRes.clarify ? maskPayload(clarifyRes.clarify) : null;

  const targetSessionId = safeSessionId || (await findLatestSessionIdInDir(layout));
  if (!targetSessionId) {
    return {
      ok: true,
      sessionId: null,
      turns: [],
      messages: [],
      clarifyTreeDraft: clarifyDraftOut,
      clarifyStateVersion: clarifyRes.version,
      hostId: null,
      updatedAt: clarifyRes.state?.updatedAt || null,
    };
  }
  const loaded = await readExploreSessionFileSafe(layout, targetSessionId, { legacyPaths: paths });
  if (!loaded.exists) {
    return {
      ok: true,
      sessionId: null,
      turns: [],
      messages: [],
      clarifyTreeDraft: clarifyDraftOut,
      clarifyStateVersion: clarifyRes.version,
      hostId: null,
      updatedAt: clarifyRes.state?.updatedAt || null,
    };
  }
  return {
    ok: true,
    sessionId: loaded.session.sessionId,
    turns: maskPayload(loaded.session.turns),
    messages: maskPayload(loaded.session.messages),
    clarifyTreeDraft: clarifyDraftOut,
    clarifyStateVersion: clarifyRes.version,
    hostId: loaded.session.hostId,
    updatedAt: loaded.session.updatedAt,
  };
}

/**
 * 校验并原子保存四维澄清态至 L4 clarify-state.json（彻底剥离出 sessions/*.json，保留全部会话 turns/messages）。
 */
export async function saveExploreClarifyDraft({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sessionId = null,
  sliceId = 'default',
  clarifyDraft,
  extraSecrets = [],
  preferCanonicalIds = false,
} = {}) {
  const { layout, safeSessionId } = await resolveUnifiedExploreSessionStorage({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    sessionId,
  });
  await ensureStudioRuntimeDirs(layout);
  const securityCtx = await resolveSecurityContext({ workspaceRoot, homeDir, runtimeBaseDir, extraSecrets });

  const written = await writeClarifyState({
    workspaceRoot: layout.rootReal,
    homeDir,
    runtimeBaseDir,
    sliceId,
    clarifyDraft,
    extraSecrets: securityCtx.secretLiterals,
    preferCanonicalIds,
  });

  const resolvedSessionId = safeSessionId || (await findLatestSessionIdInDir(layout)) || null;
  return {
    ok: true,
    sessionId: resolvedSessionId,
    sliceId: written.sliceId,
    version: written.version,
    clarifyTreeDraft: written.clarify,
    clarify: written.clarify,
    validation: written.clarify,
  };
}

/**
 * 放弃当前四维澄清态：仅清空 L4 clarify-state.json 对应切片，100% 保留所有会话历史 turns 与 messages。
 */
export async function abandonExploreClarifyDraft({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sessionId = null,
  sliceId = 'default',
} = {}) {
  const { paths, layout, safeSessionId } = await resolveUnifiedExploreSessionStorage({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    sessionId,
  });
  await ensureStudioRuntimeDirs(layout);
  const abandoned = await abandonClarifyState({
    workspaceRoot: layout.rootReal,
    homeDir,
    runtimeBaseDir,
    sliceId,
  });
  const targetSessionId = safeSessionId || (await findLatestSessionIdInDir(layout));
  if (!targetSessionId) {
    return {
      ok: true,
      abandoned: true,
      sessionId: null,
      sliceId: abandoned.sliceId,
      version: abandoned.version,
      turns: [],
      messages: [],
      clarifyTreeDraft: null,
    };
  }
  const loaded = await readExploreSessionFileSafe(layout, targetSessionId, { legacyPaths: paths });
  if (loaded.exists && loaded.session.clarifyTreeDraft) {
    const cleaned = { ...loaded.session, clarifyTreeDraft: null, updatedAt: new Date().toISOString() };
    await writeAtomicWithFsync(loaded.filePath, `${JSON.stringify(cleaned, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });
  }
  return {
    ok: true,
    abandoned: true,
    sessionId: loaded.exists ? loaded.session.sessionId : targetSessionId,
    sliceId: abandoned.sliceId,
    version: abandoned.version,
    turns: loaded.exists ? loaded.session.turns : [],
    messages: loaded.exists ? loaded.session.messages : [],
    clarifyTreeDraft: null,
  };
}

/**
 * Step 0：页内多轮探索对话试做，保存对话轨迹供下一步提炼草稿。
 */
export async function runExploratoryChatTurn({
  sessionId = null,
  message = '',
  sampleText = '',
  hostId = 'auto',
  homeDir = homedir(),
  runtimeBaseDir = null,
  workspaceRoot = '.',
  extraSecrets = [],
  mockRunner = null,
} = {}) {
  const cleanMsg = String(message ?? '').trim();
  const cleanSample = String(sampleText ?? '').trim();
  if (!cleanMsg && !cleanSample) {
    throw Object.assign(new Error('请输入你想让助手完成的任务说明或样例材料。'), { statusCode: 400 });
  }

  const securityCtx = await resolveSecurityContext({
    workspaceRoot: workspaceRoot || '.',
    homeDir,
    runtimeBaseDir,
    extraSecrets,
  });
  assertSafeChatOrSampleInput([cleanMsg, cleanSample].filter(Boolean).join('\n'), {
    endpointTier: securityCtx.endpointTier,
    extraSecrets: securityCtx.secretLiterals,
  });

  const { paths, layout } = await resolveUnifiedExploreSessionStorage({
    workspaceRoot: workspaceRoot || '.',
    homeDir,
    runtimeBaseDir,
  });
  await ensureStudioRuntimeDirs(layout);
  const safeSessionId = sanitizeSegment(
    sessionId,
    `exp-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`,
  );
  const loaded = await readExploreSessionFileSafe(layout, safeSessionId, { legacyPaths: paths });
  const session = loaded.session;

  const maskOpts = { extraSecrets: securityCtx.secretLiterals, endpointTier: securityCtx.endpointTier };
  const maskedMsg = maskSensitiveLiterals(cleanMsg || '请基于附带样例材料完成分析处理。', maskOpts);
  const maskedSample = cleanSample ? maskSensitiveLiterals(cleanSample, maskOpts) : '';

  const now = new Date().toISOString();
  const messages = [...session.messages];
  messages.push({
    role: 'user',
    content: maskedMsg,
    ...(maskedSample ? { sampleText: maskedSample } : {}),
    at: now,
  });

  const prompt = maskSensitiveLiterals(buildExploratoryPrompt(messages, maskedSample), maskOpts);
  let usedHostId = hostId && hostId !== 'auto' ? hostId : 'mock-host';
  let reply = '';

  const tmpBase = await realpath(tmpdir());
  const sandboxDir = await mkdtemp(join(tmpBase, 'sfs-explore-ws-'));
  const traceDir = await mkdtemp(join(tmpBase, 'sfs-explore-tr-'));
  try {
    if (typeof mockRunner === 'function') {
      const rawOut = await mockRunner({
        role: 'explorer',
        hostId: usedHostId,
        prompt,
        workspaceRoot: sandboxDir,
        message: maskedMsg,
        sampleText: maskedSample,
        history: messages,
      });
      reply = typeof rawOut === 'string'
        ? rawOut.trim()
        : String(rawOut?.reply || rawOut?.text || rawOut?.output || JSON.stringify(rawOut ?? '')).trim();
    } else {
      const driver = await loadExecutionDriver();
      const resolved = await resolveHostForExecution(hostId, driver, { homeDir, env: process.env });
      if (!resolved.hostId) {
        throw Object.assign(
          new Error(resolved.preferredHostUnavailable
            ? `当前显式锁定的宿主 ${resolved.preferredHostId} 暂不可用，已失败关闭，不会静默切换其他引擎。`
            : '当前本机未检测到可用的受管智能体 CLI，请安装 Claude Code、Codex、Kimi Code 或 DeepSeek Harness（dsh） 后重试。'),
          { statusCode: 503, code: 'NO_AVAILABLE_HOST', hostResolvedFrom: resolved.hostResolvedFrom || 'auto', preferredHostId: resolved.preferredHostId || 'auto', preferredHostUnavailable: Boolean(resolved.preferredHostUnavailable) },
        );
      }
      usedHostId = resolved.hostId;
      const bundleId = `sfs-exp-${Date.now().toString(36)}`;
      const sessionMeta = buildManagedSessionMetadata(safeSessionId, bundleId);
      await driver.runManagedHostCliSession({
        hostId: usedHostId,
        prompt,
        workspaceRoot: sandboxDir,
        traceOutputDir: traceDir,
        bundleId,
        subject: sessionMeta.subject,
        attempt: sessionMeta.attempt,
        sourceEnv: buildStudioChildEnv(process.env),
        cliEnvInitScript: resolved.cliEnvInitScript || undefined,
        cliEnvHomeDir: homeDir || undefined,
        launchRoleSpec: { role: 'worker', duty: '探索对话试做' },
        timeoutMs: 90000,
      });
      reply = await readManagedReplyFromTrace(traceDir, bundleId);
      if (!reply) {
        reply = '已完成当前探索任务处理，请核对输出是否符合你的预期；如效果满意，可点击「✨ 存成技能草稿」固化为步骤流。';
      }
    }
  } finally {
    await rm(sandboxDir, { recursive: true, force: true }).catch(() => {});
    await rm(traceDir, { recursive: true, force: true }).catch(() => {});
  }

  const maskedReply = maskSensitiveLiterals(reply, maskOpts);
  const assistantAt = new Date().toISOString();
  messages.push({
    role: 'assistant',
    content: maskedReply,
    hostId: usedHostId,
    at: assistantAt,
  });

  const nextTurns = Array.isArray(session.turns) ? [...session.turns] : [];
  nextTurns.push({
    turnIndex: nextTurns.length,
    runId: `chat-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`,
    hostId: usedHostId,
    track: usedHostId === 'deepseek-harness' ? 'acp_native' : 'jsonl_stream',
    prompt: maskedMsg,
    ...(maskedSample ? { sampleText: maskedSample } : {}),
    thoughtText: '',
    assistantText: maskedReply,
    fileDiffs: [],
    planItems: [],
    usage: null,
    stopReason: 'end_turn',
    aborted: false,
    at: now,
    finishedAt: assistantAt,
  });

  const nextRecord = normalizeExploreSessionRecord({
    ...session,
    sessionId: safeSessionId,
    hostId: usedHostId,
    messages,
    turns: nextTurns,
    updatedAt: assistantAt,
  }, {
    safeSessionId,
    rootDigest: layout.rootDigest,
    defaultHostId: usedHostId,
  });

  await writeAtomicWithFsync(loaded.filePath, `${JSON.stringify(nextRecord, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
  });

  return {
    ok: true,
    sessionId: safeSessionId,
    hostId: usedHostId,
    reply: maskedReply,
    turnCount: nextRecord.messages.filter(m => m.role === 'user').length,
    readyToDistill: true,
    messages: nextRecord.messages,
  };
}
