// @requirement REQ-STUDIO-044
// @spec SPEC-STUDIO-20261227
// 隔离只读评测会话的受封锁路径组装、无状态约束校验与流式 tool_call 越界审计熔断辅助。

import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { buildStudioChildEnv } from '../runtime-store.mjs';
import {
  getIsolatedUsabilityEntry,
  markIsolatedUsabilityViolation,
  updateIsolatedUsabilityRuntimeState,
} from '../guided-workbench/isolated-blindwalk.mjs';
import { readManagedReplyFromTrace } from './environment.mjs';
import { buildManagedSessionMetadata, resolveHostForExecution } from './sandbox.mjs';
import { buildExploratoryPrompt } from './session-helpers.mjs';

function isPathInsideOrEqual(candidatePath, basePath) {
  if (!candidatePath || !basePath) return false;
  const rel = relative(resolve(basePath), resolve(candidatePath));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export function buildIsolatedDenyReadPaths({
  repoRootReal,
  runtimeBase = null,
  registeredRepoRoots = [],
  homeDir = null,
  isolatedDirReal = null,
} = {}) {
  const safeHome = typeof homeDir === 'string' && homeDir.trim() ? homeDir.trim() : homedir();
  const rawList = [
    repoRootReal,
    runtimeBase,
    ...(Array.isArray(registeredRepoRoots) ? registeredRepoRoots : []),
    ...(safeHome
      ? [
          join(safeHome, '.gemini', 'antigravity', 'brain'),
          join(safeHome, '.gemini', 'antigravity-cli', 'brain'),
          join(safeHome, '.claude', 'projects'),
          join(safeHome, '.codex', 'sessions'),
          join(safeHome, '.kimi-code', 'sessions'),
          join(safeHome, '.kimi', 'sessions'),
        ]
      : []),
  ];
  const isolatedResolved = isolatedDirReal ? resolve(isolatedDirReal) : null;
  const out = new Set();
  for (const item of rawList) {
    if (typeof item !== 'string' || !item.trim()) continue;
    const abs = resolve(item.trim());
    if (isolatedResolved && (abs === isolatedResolved || isPathInsideOrEqual(isolatedResolved, abs))) {
      // 不封锁隔离目录本身（若外层 runtimeBase 碰巧是父目录也不应误伤 isolatedDirReal）
      if (abs === isolatedResolved) continue;
    }
    out.add(abs);
    try {
      const real = realpathSync(abs);
      if (real && real !== isolatedResolved) out.add(real);
    } catch {
      // path may not exist yet
    }
  }
  return [...out];
}

export function resolveAndValidateIsolatedTokenRequest({
  isolatedToken,
  repoRootReal,
  clientSessionId = null,
  hasClientPathOverride = false,
  existingSessionHasTurns = false,
}) {
  if (hasClientPathOverride) {
    throw Object.assign(
      new Error('物理隔离评测严禁客户端直接传入 isolatedWorkDir 或 addDirs 路径参数，请仅通过服务端签发的 isolatedToken 发起会话。'),
      { statusCode: 400, code: 'ISOLATED_CLIENT_PATH_FORBIDDEN' },
    );
  }
  const token = typeof isolatedToken === 'string' ? isolatedToken.trim() : '';
  if (!token) return null;
  const entry = getIsolatedUsabilityEntry(token);
  if (!entry) {
    throw Object.assign(
      new Error('隔离评测令牌无效或已过期，请重新制备隔离评测环境。'),
      { statusCode: 409, code: 'ISOLATED_TOKEN_INVALID_OR_EXPIRED' },
    );
  }
  if (repoRootReal && resolve(entry.repoRootReal) !== resolve(repoRootReal)) {
    throw Object.assign(
      new Error('隔离评测令牌归属仓库与当前请求仓库不一致，已拒绝启动。'),
      { statusCode: 409, code: 'ISOLATED_REPO_MISMATCH' },
    );
  }
  if (entry.isolationViolated) {
    throw Object.assign(
      new Error('该隔离评测令牌关联的会话已发生越界熔断，禁止继续使用。'),
      { statusCode: 409, code: 'ISOLATION_VIOLATED' },
    );
  }
  if (entry.sessionId || (clientSessionId && existingSessionHasTurns)) {
    throw Object.assign(
      new Error('物理隔离评测强制要求全新无状态会话，拒绝复用已有轮次会话或重复使用已绑定令牌。'),
      { statusCode: 409, code: 'ISOLATED_STATELESS_SESSION_REQUIRED' },
    );
  }
  return entry;
}

const HOST_HISTORY_PATH_PATTERNS = [
  /\.gemini\/antigravity(?:-cli)?\/brain/i,
  /\.claude\/projects/i,
  /\.codex\/sessions/i,
  /\.kimi(?:-code)?\/sessions/i,
];

function extractCandidatePathsFromPayload(rawPayload) {
  const pathCandidates = [];
  const textCandidates = [];
  if (!rawPayload || typeof rawPayload !== 'object') {
    return { pathCandidates, textCandidates };
  }
  const pushPath = (val) => {
    if (typeof val !== 'string') return;
    const trimmed = val.trim();
    if (trimmed) pathCandidates.push(trimmed);
  };
  const pushText = (val) => {
    if (typeof val !== 'string') return;
    const trimmed = val.trim();
    if (trimmed) textCandidates.push(trimmed);
  };

  pushPath(rawPayload.rawTarget);
  pushPath(rawPayload.filePath);
  pushPath(rawPayload.path);
  pushPath(rawPayload.target);
  pushPath(rawPayload.sanitizedTarget);
  pushText(rawPayload.command);
  pushText(rawPayload.argsSummary);

  const inspectArgsObj = (obj) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    for (const k of ['file_path', 'filePath', 'path', 'target', 'cwd', 'directory', 'dir', 'root', 'SearchPath', 'TargetFile', 'AbsolutePath', 'DirectoryPath']) {
      pushPath(obj[k]);
    }
    for (const k of ['command', 'cmd', 'CommandLine', 'script']) {
      pushText(obj[k]);
    }
  };

  inspectArgsObj(rawPayload.args);
  inspectArgsObj(rawPayload.input);
  if (typeof rawPayload.argsSummary === 'string' && rawPayload.argsSummary.trim().startsWith('{')) {
    try {
      inspectArgsObj(JSON.parse(rawPayload.argsSummary));
    } catch {
      // non-json argsSummary already checked via textCandidates
    }
  }
  return { pathCandidates, textCandidates };
}

function normalizeBlockedRoots({ repoRootReal, runtimeBase, denyReadPaths = [] }) {
  const roots = new Set();
  for (const r of [repoRootReal, runtimeBase, ...(Array.isArray(denyReadPaths) ? denyReadPaths : [])]) {
    if (typeof r !== 'string' || !r.trim()) continue;
    const abs = resolve(r.trim());
    if (abs.length > 4) roots.add(abs);
  }
  return [...roots];
}

/**
 * 审计流式 tool_call / tool_call_update 是否越出 isolatedDirReal 或触及主仓 repoRootReal / Studio runtime / 宿主历史目录。
 */
export function detectIsolatedToolBoundaryViolation(
  rawPayload,
  { isolatedDirReal, repoRootReal = null, runtimeBase = null, denyReadPaths = [] } = {},
) {
  if (!isolatedDirReal) return null;
  const isoRoot = resolve(isolatedDirReal);
  const blockedRoots = normalizeBlockedRoots({ repoRootReal, runtimeBase, denyReadPaths });
  const toolName = String(rawPayload?.toolName || rawPayload?.name || '').trim().toLowerCase();
  const category = String(rawPayload?.category || '').trim().toLowerCase();
  const { pathCandidates, textCandidates } = extractCandidatePathsFromPayload(rawPayload);

  for (const cand of pathCandidates) {
    const lower = cand.toLowerCase();
    if (lower === toolName || cand === '.' || cand === './') continue;
    if (/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d{2,5})?(?:\/|$)/i.test(cand)) continue;

    if (cand.startsWith('<USER_HOME>') || cand.startsWith('~/') || cand === '~') {
      return { reason: 'isolated_path_escaped_to_user_home', target: cand };
    }
    for (const pat of HOST_HISTORY_PATH_PATTERNS) {
      if (pat.test(cand)) {
        return { reason: 'isolated_path_hit_host_history', target: cand };
      }
    }
    for (const root of blockedRoots) {
      if (cand.includes(root)) {
        return { reason: 'isolated_path_hit_blocked_root', target: cand };
      }
    }

    const looksLikePath =
      category === 'file_read'
      || category === 'file_write'
      || cand.startsWith('/')
      || cand.startsWith('./')
      || cand.startsWith('../')
      || cand === '..'
      || /^[A-Za-z]:[\\/]/.test(cand)
      || cand.includes('/')
      || cand.includes('\\');

    if (looksLikePath) {
      const normalizedCand = cand.replace(/\\/g, '/');
      const resolvedTarget = isAbsolute(normalizedCand)
        ? resolve(normalizedCand)
        : resolve(isoRoot, normalizedCand);
      for (const root of blockedRoots) {
        if (isPathInsideOrEqual(resolvedTarget, root)) {
          return { reason: 'isolated_path_resolved_into_blocked_root', target: cand };
        }
      }
      if (!isPathInsideOrEqual(resolvedTarget, isoRoot)) {
        return { reason: 'isolated_path_escaped_isolated_root', target: cand };
      }
    }
  }

  for (const txt of textCandidates) {
    if (txt.includes('<USER_HOME>')) {
      return { reason: 'isolated_command_referenced_user_home', target: txt.slice(0, 180) };
    }
    for (const pat of HOST_HISTORY_PATH_PATTERNS) {
      if (pat.test(txt)) {
        return { reason: 'isolated_command_hit_host_history', target: txt.slice(0, 180) };
      }
    }
    for (const root of blockedRoots) {
      if (txt.includes(root)) {
        return { reason: 'isolated_command_hit_blocked_root', target: txt.slice(0, 180) };
      }
    }
    if (/(?:^|[\s"'=:(])(?:\.\.(?:\/|\\)|~\/)/.test(txt)) {
      return { reason: 'isolated_command_parent_traversal', target: txt.slice(0, 180) };
    }
  }

  return null;
}

/**
 * 触发流式越界熔断：立即标记运行态与服务端托管登记表 isolationViolated=true，并立即中止底层子进程。
 */
export function triggerIsolatedBoundaryCircuitBreaker(run, violation) {
  if (!run || !violation) return;
  run.isolationViolated = true;
  run.isolationViolation = violation;
  run.aborted = true;
  run.status = 'aborted';
  run.stateRev = (Number(run.stateRev) || 0) + 1;
  if (run.isolatedToken) {
    markIsolatedUsabilityViolation(run.isolatedToken, violation);
  }
  try {
    run.abortController?.abort(
      Object.assign(new Error(`隔离边界越界访问已熔断（${violation.reason}）`), {
        code: 'ISOLATION_BOUNDARY_VIOLATED',
      }),
    );
  } catch {}
  try {
    if (typeof run.activeHostSession?.abort === 'function') {
      void run.activeHostSession.abort({ graceMs: 300 }).catch(() => {});
    }
  } catch {}
  try {
    if (typeof run.procHandle?.terminate === 'function') {
      void Promise.resolve(run.procHandle.terminate(300)).catch(() => {});
    }
  } catch {}
}

export function normalizeTouchedRelPath(rawPath, cwdRoot, layoutRootReal) {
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

export function resolveEffectiveTurnBudgets(driver, { dispatchTier, toolProfile, role = null, modelId = null }) {
  if (typeof driver?.resolveTurnTimeoutBudgets === 'function') {
    return driver.resolveTurnTimeoutBudgets({ dispatchTier, toolProfile, role, modelId });
  }
  const cleanRole = String(role || '').trim().toLowerCase();
  const isReview = cleanRole === 'review' || dispatchTier === 'review';
  return {
    turnIdleTimeoutMs: isReview ? 480_000 : 240_000,
    maxWallMs: toolProfile === 'code_and_test'
      ? 1_200_000
      : (isReview
        ? 900_000
        : (toolProfile === 'doc_edit'
          ? 600_000
          : (dispatchTier === 'exec' ? 1_200_000 : 300_000))),
  };
}

export async function runNonStreamingManagedFallbackTurn({
  resolvedHostId,
  driver,
  homeDir,
  runtimeBaseDir,
  securityCtx,
  safeSessionId,
  runId,
  run,
  emitFrame,
  cwdRoot,
  effectiveToolProfile,
  turnBudgets,
  prompt,
}) {
  const resolvedFallback = await resolveHostForExecution(resolvedHostId, driver, {
    homeDir,
    runtimeBaseDir,
    usableCredential: securityCtx.usableCredential,
    env: process.env,
  }).catch(() => ({ hostId: null, mode: null }));
  if (!resolvedFallback.hostId || resolvedFallback.mode !== 'cli' || typeof driver.runManagedHostCliSession !== 'function') {
    throw Object.assign(
      new Error(`当前宿主 ${resolvedHostId} 尚未配置可用的本地流式运行通道。`),
      { statusCode: 503, code: 'NO_AVAILABLE_HOST' },
    );
  }
  const tmpBase = await realpath(tmpdir());
  const traceDir = await mkdtemp(join(tmpBase, 'sfs-ws-stream-tr-'));
  try {
    const bundleId = `sfs-ws-${Date.now().toString(36)}`;
    const sessionMeta = buildManagedSessionMetadata(safeSessionId, bundleId);
    await driver.runManagedHostCliSession({
      hostId: resolvedFallback.hostId,
      prompt,
      workspaceRoot: cwdRoot,
      toolProfile: effectiveToolProfile,
      traceOutputDir: traceDir,
      bundleId,
      subject: sessionMeta.subject,
      attempt: sessionMeta.attempt,
      sourceEnv: buildStudioChildEnv(process.env),
      cliEnvInitScript: resolvedFallback.cliEnvInitScript || undefined,
      cliEnvHomeDir: homeDir || undefined,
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
}

export function buildFallbackExploratoryRawPrompt(graphContextSummary, turns, safeSample) {
  return `${graphContextSummary ? `${graphContextSummary}\n` : ''}${buildExploratoryPrompt(
    turns.map(t => ({ role: 'user', content: t.prompt })),
    safeSample,
  )}`;
}

export function syncIsolatedTurnRuntimeState(run, { isIsolated, isolatedToken, isolationLevel = null, sandboxTier = null } = {}) {
  if (!isIsolated) return;
  run.isolationLevel = isolationLevel || run.isolationLevel || 'cwd_only';
  run.sandboxTier = sandboxTier || run.sandboxTier || 'none';
  if (isolatedToken) {
    updateIsolatedUsabilityRuntimeState(isolatedToken, {
      isolationLevel: run.isolationLevel,
      sandboxTier: run.sandboxTier,
      isolationViolated: Boolean(run.isolationViolated),
    });
  }
}

export function mergeDriverPermissionDenials(run, permissionDenials) {
  if (!Array.isArray(permissionDenials) || permissionDenials.length === 0) return;
  if (!Array.isArray(run.permissionDenials)) run.permissionDenials = [];
  for (const denial of permissionDenials) {
    if (!denial || typeof denial !== 'object') continue;
    const sig = `${denial.toolName || ''}|${denial.sanitizedTarget || ''}|${denial.reason || ''}`;
    if (!run.permissionDenials.some(x => x && `${x.toolName || ''}|${x.sanitizedTarget || ''}|${x.reason || ''}` === sig)) {
      run.permissionDenials.push({ ...denial });
    }
  }
}
