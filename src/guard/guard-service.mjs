// @requirement REQ-STUDIO-039
// @requirement REQ-STUDIO-040
// @spec SPEC-STUDIO-20261224-2
// @spec SPEC-STUDIO-20261225
// Studio 护栏服务：按 repoId 安装/修复护栏与 AGENTS.md 受管块、异步 OS 本人验真关闭挑战与急救窗口审计。

import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import {
  lstatSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AGENTS_MD_MANAGED_BLOCK,
  AGENTS_MD_BEGIN_MARKER,
  AGENTS_MD_END_MARKER,
  tryUpdateAgentsMdManagedBlockForStudio,
} from './agents-md-managed-block.mjs';
import {
  AGENTS_MANAGED_BLOCK_UPDATE_ACTION,
  GENESIS_PREV_HASH,
  STUDIO_GUARD_ACTOR,
  appendGuardAuditEvent,
  describeGuardAuditChain,
} from './guard-audit-chain.mjs';
import {
  OWNER_AUTH_MAX_TIMEOUT_MS,
  normalizeOwnerAuthTimeoutMs,
  verifyOsOwnerAuth,
} from './os-owner-auth.mjs';
import { GUARD_REL_PATH, HOOKS_JSON_REL_PATH, STUDIO_MANAGED_HOOK_ID } from './guard-cli.mjs';
import { resolveRepoGuardRuntimePaths } from './guard-runtime-paths.mjs';
import { parseGuardConfigMode, readGuardState, writeGuardStateFile } from './guard-state-store.mjs';

const GUARD_DIR = dirname(fileURLToPath(import.meta.url));
const BUNDLED_GUARD_FILE = join(GUARD_DIR, 'studio-artifact-guard.mjs');
const COMPANION_FILES = [
  'guard-audit-chain.mjs',
  'agents-md-managed-block.mjs',
  'studio-guard-managed-policy.mjs',
];
const COMPANION_TARGET_DIR = '.agents/hooks';
const GUARD_STATE_SCHEMA_VERSION = 1;
const defaultChallenges = new Map();

function assertNoSymlinkComponents(pathAbs, platform = process.platform) {
  const resolved = resolve(String(pathAbs));
  const isWin = platform === 'win32';
  const root = isWin ? `${resolved.slice(0, 2)}${isWin ? '\\' : '/'}` : '/';
  const rest = isWin ? resolved.slice(root.length) : resolved.slice(1);
  const parts = rest.split(isWin ? /[\\/]+/ : /\/+/).filter(Boolean);
  let cursor = root;
  for (const part of parts) {
    cursor = join(cursor, part);
    let st;
    try {
      st = lstatSync(cursor);
    } catch (err) {
      if (err?.code === 'ENOENT') break;
      throw err;
    }
    if (st.isSymbolicLink()) {
      if (platform === 'darwin' && (cursor === '/var' || cursor === '/tmp' || cursor === '/etc')) {
        try {
          if (realpathSync(cursor).startsWith('/private/')) continue;
        } catch {}
      }
      throw Object.assign(new Error(`仓库路径组件禁止为符号链接：${cursor}`), { code: 'SYMLINK_PATH_FORBIDDEN' });
    }
  }
}

export async function assertSafeGuardRepoPath({ path: rawPath, homeDir = null, platform = process.platform } = {}) {
  const raw = String(rawPath || '').trim();
  if (!raw || raw.includes('\0')) {
    throw Object.assign(new Error('无效的仓库路径。'), { code: 'INVALID_REPO_PATH', statusCode: 400 });
  }
  const resolvedInput = resolve(raw);
  assertNoSymlinkComponents(resolvedInput, platform);
  let real;
  try {
    real = await realpath(resolvedInput);
  } catch {
    throw Object.assign(new Error(`仓库真实路径不可解析：${resolvedInput}`), { code: 'REPO_PATH_UNRESOLVABLE', statusCode: 400 });
  }
  const effectiveHome = homeDir ? resolve(String(homeDir)) : resolve(homedir());
  let homeReal = effectiveHome;
  try {
    homeReal = await realpath(effectiveHome);
  } catch {}
  if (real === resolve('/') || real === '/' || real === homeReal) {
    throw Object.assign(new Error('拒绝将根目录或用户主目录作为受管仓库安装护栏。'), {
      code: 'UNSAFE_REPO_REALPATH',
      statusCode: 400,
    });
  }
  const st = await lstat(real).catch(() => null);
  if (!st || st.isSymbolicLink() || !st.isDirectory()) {
    throw Object.assign(new Error('仓库真实路径不是可用目录。'), { code: 'UNSAFE_REPO_REALPATH', statusCode: 400 });
  }
  return { rootReal: real, inputResolved: resolvedInput };
}

function buildManagedHookEntry() {
  const command = 'node .agents/hooks/studio-artifact-guard.mjs --root .';
  return {
    id: STUDIO_MANAGED_HOOK_ID,
    matcher: '*',
    type: 'command',
    command,
    hooks: [{ type: 'command', command }],
  };
}

function isManagedHookEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.id === STUDIO_MANAGED_HOOK_ID) return true;
  if (typeof entry.command === 'string' && entry.command.includes('studio-artifact-guard.mjs')) return true;
  return Array.isArray(entry.hooks) && entry.hooks.some((h) => h && typeof h.command === 'string' && h.command.includes('studio-artifact-guard.mjs'));
}

function mutatePreToolUseList(list, mode) {
  const managed = mode === 'upsert' ? buildManagedHookEntry() : null;
  const next = [];
  let inserted = false;
  for (const entry of Array.isArray(list) ? list : []) {
    if (!entry || typeof entry !== 'object') { next.push(entry); continue; }
    if (isManagedHookEntry(entry)) {
      if (managed && !inserted) { next.push(managed); inserted = true; }
      continue;
    }
    next.push(entry);
  }
  if (managed && !inserted) next.push(managed);
  return next;
}

async function assertNoSymlinkInsideRepo(rootReal, relPath) {
  const parts = relPath.split('/').filter(Boolean);
  let cursor = rootReal;
  for (const part of parts) {
    cursor = join(cursor, part);
    const st = await lstat(cursor).catch(() => null);
    if (!st) break;
    if (st.isSymbolicLink()) {
      throw Object.assign(new Error(`受管路径禁止为符号链接：${relPath}`), { code: 'SYMLINK_FORBIDDEN', statusCode: 400 });
    }
  }
}

async function writeFileAtomicNoSymlink(rootReal, relPath, data, mode = 0o644) {
  await assertNoSymlinkInsideRepo(rootReal, relPath);
  const abs = join(rootReal, relPath);
  const dir = dirname(abs);
  await mkdir(dir, { recursive: true });
  const tmp = join(dir, `.${basename(abs)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`);
  await writeFile(tmp, data, { mode });
  try {
    const existing = await lstat(abs).catch(() => null);
    if (existing?.isSymbolicLink()) {
      throw Object.assign(new Error(`受管路径禁止为符号链接：${relPath}`), { code: 'SYMLINK_FORBIDDEN' });
    }
    await rename(tmp, abs);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

async function installGuardHookFiles({ rootReal, repoId, auditFile }) {
  await assertNoSymlinkInsideRepo(rootReal, '.agents/hooks/studio-artifact-guard.mjs');
  await assertNoSymlinkInsideRepo(rootReal, HOOKS_JSON_REL_PATH);
  const guardSource = await readFile(BUNDLED_GUARD_FILE);
  await writeFileAtomicNoSymlink(rootReal, GUARD_REL_PATH, guardSource, 0o644);
  for (const companion of COMPANION_FILES) {
    const source = await readFile(join(GUARD_DIR, companion));
    await writeFileAtomicNoSymlink(rootReal, `${COMPANION_TARGET_DIR}/${companion}`, source, 0o644);
  }
  const hooksAbs = join(rootReal, HOOKS_JSON_REL_PATH);
  let hooksConfig = { hooks: { PreToolUse: [] } };
  const existingSt = await lstat(hooksAbs).catch(() => null);
  if (existingSt) {
    if (existingSt.isSymbolicLink() || !existingSt.isFile()) {
      throw Object.assign(new Error(`无法解析既有 ${HOOKS_JSON_REL_PATH}：非普通文件。`), { code: 'INVALID_HOOKS_JSON' });
    }
    try {
      const parsed = JSON.parse(await readFile(hooksAbs, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('顶层必须为 JSON 对象');
      hooksConfig = parsed;
    } catch (err) {
      throw Object.assign(new Error(`无法解析既有 ${HOOKS_JSON_REL_PATH}：${err?.message || 'JSON 格式错误'}`), {
        code: 'INVALID_HOOKS_JSON',
      });
    }
  }
  if (Array.isArray(hooksConfig.PreToolUse) && !hooksConfig.hooks) {
    hooksConfig.PreToolUse = mutatePreToolUseList(hooksConfig.PreToolUse, 'upsert');
  } else {
    if (!hooksConfig.hooks || typeof hooksConfig.hooks !== 'object' || Array.isArray(hooksConfig.hooks)) {
      hooksConfig.hooks = {};
    }
    const prev = Array.isArray(hooksConfig.hooks.PreToolUse) ? hooksConfig.hooks.PreToolUse : [];
    hooksConfig.hooks.PreToolUse = mutatePreToolUseList(prev, 'upsert');
  }
  await writeFileAtomicNoSymlink(rootReal, HOOKS_JSON_REL_PATH, `${JSON.stringify(hooksConfig, null, 2)}\n`, 0o644);
  return { guardRelPath: GUARD_REL_PATH, hooksJsonRelPath: HOOKS_JSON_REL_PATH };
}

export async function enableGuardForRepo({
  rootReal,
  repoId = '',
  homeDir = null,
  runtimeBaseDir = null,
  runtimeDir = null,
  mode = null,
  rawRepoPath = null,
  platform = process.platform,
} = {}) {
  let targetRoot = rootReal;
  if (rawRepoPath) {
    const safe = await assertSafeGuardRepoPath({ path: rawRepoPath, homeDir, platform });
    targetRoot = safe.rootReal;
  } else {
    const safe = await assertSafeGuardRepoPath({ path: rootReal, homeDir, platform });
    targetRoot = safe.rootReal;
  }
  const paths = await resolveRepoGuardRuntimePaths({
    rootReal: targetRoot,
    repoId,
    homeDir,
    runtimeBaseDir,
    runtimeDir,
  });
  await installGuardHookFiles({ rootReal: targetRoot, repoId: paths.repoId, auditFile: paths.guardAuditFile });
  const configuredMode = parseGuardConfigMode(targetRoot);
  const finalMode = mode === 'enforce' || mode === 'observe' ? mode : configuredMode;
  const blockRes = tryUpdateAgentsMdManagedBlockForStudio({
    rootReal: targetRoot,
    runtimeDir: paths.runtimeDir,
    repoId: paths.repoId,
    newBlock: AGENTS_MD_MANAGED_BLOCK,
    auditFile: paths.guardAuditFile,
    actor: STUDIO_GUARD_ACTOR,
    action: AGENTS_MANAGED_BLOCK_UPDATE_ACTION,
  });
  if (!blockRes.ok) {
    const err = new Error(blockRes.error || 'AGENTS.md 受管块安装失败');
    err.code = blockRes.code || 'AGENTS_MD_MANAGED_BLOCK_FAILED';
    err.statusCode = 409;
    throw err;
  }
  const state = await writeGuardStateFile(paths.runtimeDir, {
    schemaVersion: GUARD_STATE_SCHEMA_VERSION,
    repoId: paths.repoId,
    repoRealpath: targetRoot,
    enabled: true,
    mode: finalMode,
    updatedAt: new Date().toISOString(),
    updatedBy: STUDIO_GUARD_ACTOR,
  });
  appendGuardAuditEvent(paths.guardAuditFile, {
    repoId: paths.repoId,
    event: 'GUARD_ENABLED',
    mode: finalMode,
    decision: 'allow',
    targets: [GUARD_REL_PATH, HOOKS_JSON_REL_PATH, 'AGENTS.md'],
    actor: STUDIO_GUARD_ACTOR,
    action: 'enable-guard',
    outsideBlockHashBefore: blockRes.outsideBlockHashBefore,
    outsideBlockHashAfter: blockRes.outsideBlockHashAfter,
  });
  return {
    ok: true,
    repoId: paths.repoId,
    repoRealpath: targetRoot,
    runtimeDir: paths.runtimeDir,
    enabled: true,
    mode: state.mode,
    guardRelPath: GUARD_REL_PATH,
    hooksJsonRelPath: HOOKS_JSON_REL_PATH,
    agentsMd: {
      mode: blockRes.mode,
      outsideBlockHashBefore: blockRes.outsideBlockHashBefore,
      outsideBlockHashAfter: blockRes.outsideBlockHashAfter,
      auditHash: blockRes.auditHash,
    },
  };
}

export async function startGuardDisableChallenge({
  rootReal,
  repoId = '',
  homeDir = null,
  runtimeBaseDir = null,
  runtimeDir = null,
  reason = null,
  timeoutMs = OWNER_AUTH_MAX_TIMEOUT_MS,
  verifier = null,
  platform = process.platform,
  challenges = null,
} = {}) {
  const paths = await resolveRepoGuardRuntimePaths({
    rootReal,
    repoId,
    homeDir,
    runtimeBaseDir,
    runtimeDir,
  });
  const store = challenges instanceof Map ? challenges : defaultChallenges;
  const boundedTimeout = normalizeOwnerAuthTimeoutMs(timeoutMs);
  const nowMs = Date.now();
  const challengeId = `guard-disable-${randomUUID()}`;
  const challenge = {
    challengeId,
    repoId: paths.repoId,
    repoRealpath: paths.rootReal,
    runtimeDir: paths.runtimeDir,
    status: 'pending',
    issuedAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + boundedTimeout).toISOString(),
    completedAt: null,
    reason: null,
    result: null,
  };
  store.set(challengeId, challenge);
  appendGuardAuditEvent(paths.guardAuditFile, {
    repoId: paths.repoId,
    event: 'GUARD_DISABLE_ATTEMPTED',
    mode: parseGuardConfigMode(paths.rootReal),
    decision: 'deny',
    targets: ['guard:disable'],
    challengeId,
    requestedReason: typeof reason === 'string' ? reason.slice(0, 300) : null,
  });

  const verificationPromise = verifyOsOwnerAuth({
    platform,
    timeoutMs: boundedTimeout,
    reason: reason || undefined,
    verifier,
  }).then(async (result) => {
    challenge.completedAt = new Date().toISOString();
    challenge.result = result;
    try {
      if (result.verified) {
        const prevState = await readGuardState({
          runtimeDir: paths.runtimeDir,
          repoId: paths.repoId,
          repoRealpath: paths.rootReal,
        }).catch(() => ({ mode: parseGuardConfigMode(paths.rootReal) }));
        await writeGuardStateFile(paths.runtimeDir, {
          schemaVersion: GUARD_STATE_SCHEMA_VERSION,
          repoId: paths.repoId,
          repoRealpath: paths.rootReal,
          enabled: false,
          mode: prevState.mode === 'observe' ? 'observe' : 'enforce',
          updatedAt: new Date().toISOString(),
          updatedBy: 'os-owner-auth',
        });
        challenge.status = 'verified';
        challenge.guardEnabled = false;
        appendGuardAuditEvent(paths.guardAuditFile, {
          repoId: paths.repoId,
          event: 'GUARD_DISABLE_ALLOWED',
          mode: prevState.mode || 'observe',
          decision: 'allow',
          targets: ['guard:disable'],
          challengeId,
          actor: 'os-owner-auth',
          action: 'disable-guard',
          failureReason: null,
        });
      } else {
        challenge.status = result.status || 'verification_failed';
        challenge.reason = result.reason || 'verification_failed';
        challenge.guardEnabled = true;
        appendGuardAuditEvent(paths.guardAuditFile, {
          repoId: paths.repoId,
          event: 'GUARD_DISABLE_REFUSED',
          mode: parseGuardConfigMode(paths.rootReal),
          decision: 'deny',
          targets: ['guard:disable'],
          challengeId,
          failureReason: challenge.reason,
          failureStatus: challenge.status,
        });
      }
    } catch (err) {
      challenge.status = 'error';
      challenge.reason = err?.code || 'GUARD_DISABLE_STATE_WRITE_FAILED';
      challenge.guardEnabled = true;
      appendGuardAuditEvent(paths.guardAuditFile, {
        repoId: paths.repoId,
        event: 'GUARD_DISABLE_REFUSED',
        mode: parseGuardConfigMode(paths.rootReal),
        decision: 'deny',
        targets: ['guard:disable'],
        challengeId,
        failureReason: challenge.reason,
      }).catch?.(() => {});
    }
    return challenge;
  }).catch((err) => {
    challenge.status = 'error';
    challenge.reason = err?.code || 'OWNER_AUTH_ERROR';
    challenge.completedAt = new Date().toISOString();
    challenge.guardEnabled = true;
    try {
      appendGuardAuditEvent(paths.guardAuditFile, {
        repoId: paths.repoId,
        event: 'GUARD_DISABLE_REFUSED',
        mode: parseGuardConfigMode(paths.rootReal),
        decision: 'deny',
        targets: ['guard:disable'],
        challengeId,
        failureReason: challenge.reason,
      });
    } catch {}
    return challenge;
  });
  challenge.promise = verificationPromise;
  return {
    ok: true,
    repoId: paths.repoId,
    challengeId,
    status: 'pending',
    issuedAt: challenge.issuedAt,
    expiresAt: challenge.expiresAt,
    timeoutMs: boundedTimeout,
    guardEnabled: true,
  };
}

export async function getGuardDisableChallengeStatus({
  challengeId,
  repoId = null,
  challenges = null,
} = {}) {
  const store = challenges instanceof Map ? challenges : defaultChallenges;
  const challenge = store.get(String(challengeId || ''));
  if (!challenge) {
    return { statusCode: 404, ok: false, code: 'CHALLENGE_NOT_FOUND', error: '未找到关闭验真挑战。' };
  }
  if (repoId && challenge.repoId !== repoId) {
    return { statusCode: 404, ok: false, code: 'CHALLENGE_NOT_FOUND', error: '挑战与仓库不匹配。' };
  }
  let guardEnabled = challenge.guardEnabled;
  if (guardEnabled === undefined) {
    const state = await readGuardState({
      runtimeDir: challenge.runtimeDir,
      repoId: challenge.repoId,
      repoRealpath: challenge.repoRealpath,
    }).catch(() => null);
    guardEnabled = state ? state.enabled : true;
  }
  const verified = challenge.status === 'verified';
  return {
    statusCode: 200,
    ok: true,
    challengeId: challenge.challengeId,
    repoId: challenge.repoId,
    status: challenge.status,
    verified,
    guardEnabled,
    reason: challenge.reason,
    failureReason: challenge.status === 'verified' ? null : challenge.reason,
    issuedAt: challenge.issuedAt,
    expiresAt: challenge.expiresAt,
    completedAt: challenge.completedAt,
    result: challenge.result || null,
  };
}


export async function startRescueWindow({
  rootReal,
  repoId = '',
  homeDir = null,
  runtimeBaseDir = null,
  runtimeDir = null,
  reason = '',
  targets = [],
  runId = null,
  expiresAt = null,
  ttlMs = 600000,
} = {}) {
  const paths = await resolveRepoGuardRuntimePaths({
    rootReal,
    repoId,
    homeDir,
    runtimeBaseDir,
    runtimeDir,
  });
  const normalizedTargets = Array.isArray(targets)
    ? targets.map((t) => String(t).replace(/\\/g, '/').replace(/^\.\//, '')).filter(Boolean)
    : [];
  const blockedTargets = normalizedTargets.filter((t) => isHostHookOrSealedPath(t));
  if (blockedTargets.length > 0) {
    throw Object.assign(new Error(`急救窗口不得放行宿主机 Hook 或封死路径：${blockedTargets.join(', ')}`), {
      code: 'RESCUE_TARGET_FORBIDDEN',
      statusCode: 400,
    });
  }
  const nowMs = Date.now();
  const expiresAtIso = expiresAt
    ? new Date(expiresAt).toISOString()
    : new Date(nowMs + Math.max(1000, Math.min(24 * 3600 * 1000, Number(ttlMs) || 600000))).toISOString();
  const window = {
    schemaVersion: 1,
    active: true,
    repoId: paths.repoId,
    repoRealpath: paths.rootReal,
    runId: runId || null,
    reason: String(reason || '').slice(0, 500),
    targets: normalizedTargets,
    startedAt: new Date(nowMs).toISOString(),
    expiresAt: expiresAtIso,
  };
  await writeFile(paths.rescueWindowFile, `${JSON.stringify(window, null, 2)}\n`, { mode: 0o600 });
  appendGuardAuditEvent(paths.guardAuditFile, {
    repoId: paths.repoId,
    event: 'RESCUE_WINDOW_START',
    mode: parseGuardConfigMode(paths.rootReal),
    decision: 'allow',
    targets: normalizedTargets,
    runId: window.runId,
    reason: window.reason,
    expiresAt: expiresAtIso,
  });
  return { ok: true, ...window, rescueWindowFile: paths.rescueWindowFile };
}

export async function endRescueWindow({
  rootReal,
  repoId = '',
  homeDir = null,
  runtimeBaseDir = null,
  runtimeDir = null,
  reason = 'ended',
} = {}) {
  const paths = await resolveRepoGuardRuntimePaths({
    rootReal,
    repoId,
    homeDir,
    runtimeBaseDir,
    runtimeDir,
  });
  let previous = null;
  try {
    previous = JSON.parse(await readFile(paths.rescueWindowFile, 'utf8'));
  } catch {}
  await writeFile(paths.rescueWindowFile, `${JSON.stringify({
    schemaVersion: 1,
    active: false,
    repoId: paths.repoId,
    repoRealpath: paths.rootReal,
    endedAt: new Date().toISOString(),
    targets: [],
  }, null, 2)}\n`, { mode: 0o600 });
  appendGuardAuditEvent(paths.guardAuditFile, {
    repoId: paths.repoId,
    event: 'RESCUE_WINDOW_END',
    mode: parseGuardConfigMode(paths.rootReal),
    decision: 'allow',
    targets: Array.isArray(previous?.targets) ? previous.targets : [],
    runId: previous?.runId || null,
    reason: String(reason || 'ended'),
  });
  return { ok: true, ended: true };
}

export function isHostHookOrSealedPath(relPath) {
  const rel = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!rel) return false;
  const segs = rel.split('/').filter(Boolean);
  if (segs[0] === '.agents' || segs[0] === '.gemini' || segs[0] === '.codex') return true;
  if (segs[0] === '.claude' && segs.length >= 2 && /^settings.*\.json$/i.test(segs[segs.length - 1])) return true;
  if (segs[0] === '.skill-family-studio') return true;
  return false;
}

export {
  AGENTS_MD_BEGIN_MARKER,
  AGENTS_MD_END_MARKER,
  GENESIS_PREV_HASH,
  describeGuardAuditChain,
};

export { resolveRepoGuardRuntimePaths } from './guard-runtime-paths.mjs';
export { parseGuardConfigMode, readGuardState, writeGuardStateFile } from './guard-state-store.mjs';
export { inspectGuardHealth } from './guard-health.mjs';
