// @requirement REQ-STUDIO-039
// @requirement REQ-STUDIO-040
// @spec SPEC-STUDIO-20261224-2
// @spec SPEC-STUDIO-20261225
// 受管仓（artifact-graph.config.yaml 锚点）deny-by-default 路径策略、活跃运行核验与 observe/enforce 记账。

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { validateControlledCliAgentsMdWrite, parseAgentsMdManagedBlock } from './agents-md-managed-block.mjs';

export const TRUSTED_AGENTS_LOCK_REL_PATHS = Object.freeze([
  '.skill-family-studio/agents-md.lock',
  '.skill-family-studio/agents-md-lock',
]);

export function findManagedRepoAnchor(startDir, platform = process.platform) {
  void platform;
  try {
    if (!startDir) return null;
    let cur = resolve(String(startDir));
    try {
      const startSt = lstatSync(cur);
      if (!startSt.isDirectory() || startSt.isSymbolicLink()) return null;
    } catch {
      return null;
    }
    while (true) {
      const cfg = join(cur, 'artifact-graph.config.yaml');
      try {
        const st = lstatSync(cfg);
        if (st.isFile() && !st.isSymbolicLink()) return cur;
      } catch (err) {
        if (err?.code && err.code !== 'ENOENT' && err.code !== 'ENOTDIR') return null;
      }
      const parent = resolve(cur, '..');
      if (parent === cur) return null;
      cur = parent;
    }
  } catch {
    return null;
  }
}

export function digestRuntimePath(rootReal) {
  return createHash('sha256').update(String(rootReal || ''), 'utf8').digest('hex').slice(0, 16);
}

export function computeGuardRuntimeDir({ rootReal, homeDir, runtimeBaseDir = null, runtimeDir = null } = {}) {
  if (runtimeDir) return resolve(String(runtimeDir));
  const home = homeDir ? resolve(String(homeDir)) : resolve(String(process.env.HOME || process.env.USERPROFILE || '.'));
  const base = runtimeBaseDir
    ? resolve(String(runtimeBaseDir))
    : join(home, '.skill-family-studio', 'runtime');
  return join(base, digestRuntimePath(rootReal));
}

export function parseManagedGuardMode(anchorRoot) {
  try {
    const cfgPath = join(resolve(String(anchorRoot)), 'artifact-graph.config.yaml');
    const text = readFileSync(cfgPath, 'utf8');
    const lines = text.split(/\r?\n/);
    let inGuard = false;
    for (const rawLine of lines) {
      const line = rawLine.replace(/#.*$/, '');
      if (!line.trim()) continue;
      const indent = line.match(/^\s*/)[0].length;
      if (indent === 0) {
        const top = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim());
        if (top) {
          const key = top[1].toLowerCase();
          const val = top[2].trim().toLowerCase();
          inGuard = ['guard', 'studioguard', 'studio_guard', 'workflowguard', 'workflow_guard'].includes(key);
          if (['guardmode', 'guard_mode', 'workflowguardmode'].includes(key) && val) {
            if (val.includes('enforce')) return 'enforce';
            if (val.includes('observe')) return 'observe';
          }
          if (inGuard && val) {
            if (val.includes('enforce')) return 'enforce';
            if (val.includes('observe')) return 'observe';
          }
          continue;
        }
      }
      if (!inGuard) continue;
      const m = /^\s*mode\s*:\s*([A-Za-z0-9_-]+)\s*$/.exec(line);
      if (m) {
        const val = m[1].toLowerCase();
        if (val.includes('enforce')) return 'enforce';
        if (val.includes('observe')) return 'observe';
      }
    }
  } catch {
    // 默认 enforce（显式配置 observe 时上方解析返回 observe）
  }
  return 'enforce';
}

export function readGuardStateSync({ runtimeDir, anchorRoot }) {
  try {
    const statePath = join(resolve(String(runtimeDir)), 'guard-state.json');
    const st = lstatSync(statePath);
    if (!st.isFile() || st.isSymbolicLink()) {
      return { readable: false, enabled: true, mode: parseManagedGuardMode(anchorRoot), reason: 'STATE_UNREADABLE' };
    }
    const parsed = JSON.parse(readFileSync(statePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { readable: false, enabled: true, mode: parseManagedGuardMode(anchorRoot), reason: 'STATE_INVALID' };
    }
    return {
      readable: true,
      enabled: parsed.enabled !== false,
      mode: parsed.mode === 'enforce' ? 'enforce' : (parsed.mode === 'observe' ? 'observe' : parseManagedGuardMode(anchorRoot)),
      reason: null,
    };
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { readable: true, enabled: true, mode: parseManagedGuardMode(anchorRoot), reason: null, defaulted: true };
    }
    return { readable: false, enabled: true, mode: parseManagedGuardMode(anchorRoot), reason: 'STATE_UNREADABLE' };
  }
}

function normalizeComparePath(value) {
  const resolved = resolve(String(value || '.'));
  let real = resolved;
  try { real = realpathSync(resolved); } catch {}
  return real.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function osProcessStartedAt(pid, platform) {
  try {
    if (platform === 'linux') {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const closeIdx = stat.lastIndexOf(')');
      if (closeIdx < 0) return null;
      const rest = stat.slice(closeIdx + 2).trim().split(/\s+/);
      return rest[19] ? `linux:${rest[19]}` : null;
    }
    if (platform === 'darwin' || platform === 'freebsd' || platform === 'openbsd') {
      const out = execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], {
        encoding: 'utf8',
        env: { ...process.env, LC_ALL: 'C' },
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 2000,
      }).trim();
      return out ? `ps:${out.replace(/\s+/g, ' ')}` : null;
    }
  } catch {
    return null;
  }
  return null;
}

export function readActiveRunCandidate({ runtimeDir, anchorRoot }) {
  const candidates = [];
  if (runtimeDir) candidates.push(join(resolve(String(runtimeDir)), 'active-run.json'));
  if (anchorRoot) candidates.push(join(resolve(String(anchorRoot)), '.skill-family-studio', 'active-run.json'));
  for (const filePath of candidates) {
    try {
      const st = lstatSync(filePath);
      if (st.isSymbolicLink() || !st.isFile()) return { exists: true, filePath, record: null, corrupt: true, reason: 'SYMLINK_OR_NOT_FILE' };
      const raw = readFileSync(filePath, 'utf8');
      try {
        const record = JSON.parse(raw);
        if (!record || typeof record !== 'object' || Array.isArray(record)) {
          return { exists: true, filePath, record: null, corrupt: true, reason: 'NOT_OBJECT' };
        }
        return { exists: true, filePath, record, corrupt: false, reason: null };
      } catch {
        return { exists: true, filePath, record: null, corrupt: true, reason: 'INVALID_JSON' };
      }
    } catch (err) {
      if (err?.code === 'ENOENT') continue;
      return { exists: true, filePath, record: null, corrupt: true, reason: 'READ_FAILED' };
    }
  }
  return { exists: false, filePath: null, record: null, corrupt: false, reason: 'MISSING' };
}

export function verifyActiveRunForGuard({
  runtimeDir,
  anchorRoot,
  expectedRepoId = null,
  nowMs = Date.now(),
  platform = process.platform,
  env = process.env,
} = {}) {
  if (env?.SKILL_FAMILY_STUDIO_SESSION !== '1') {
    return { valid: false, reason: 'NO_SESSION_MARKER', record: null };
  }
  const candidate = readActiveRunCandidate({ runtimeDir, anchorRoot });
  if (!candidate.exists) return { valid: false, reason: 'ACTIVE_RUN_MISSING', record: null };
  if (candidate.corrupt) return { valid: false, reason: `ACTIVE_RUN_${candidate.reason}`, record: null };
  const record = candidate.record;
  const requiredStrings = ['repoId', 'repoRealpath', 'runId', 'processStartedAt', 'startedAt', 'state', 'kind', 'sessionMarker', 'lockToken'];
  for (const key of requiredStrings) {
    if (typeof record[key] !== 'string' || !record[key].trim()) {
      return { valid: false, reason: `ACTIVE_RUN_INVALID_${key.toUpperCase()}`, record: null };
    }
  }
  if (![1, '1', '1.0'].includes(record.schemaVersion)) {
    return { valid: false, reason: 'ACTIVE_RUN_UNSUPPORTED_SCHEMA', record: null };
  }
  if (!Number.isInteger(record.pid) || record.pid <= 0) {
    return { valid: false, reason: 'ACTIVE_RUN_INVALID_PID', record: null };
  }
  if (!['running', 'active'].includes(record.state)) {
    return { valid: false, reason: 'ACTIVE_RUN_NOT_RUNNING', record: null };
  }
  if (expectedRepoId && record.repoId !== expectedRepoId) {
    return { valid: false, reason: 'ACTIVE_RUN_REPO_ID_MISMATCH', record: null };
  }
  if (normalizeComparePath(record.repoRealpath) !== normalizeComparePath(anchorRoot)) {
    return { valid: false, reason: 'ACTIVE_RUN_REPO_PATH_MISMATCH', record: null };
  }
  if (record.expiresAt) {
    const exp = Date.parse(record.expiresAt);
    if (Number.isFinite(exp) && exp <= nowMs) return { valid: false, reason: 'ACTIVE_RUN_EXPIRED', record: null };
  }
  if (!pidAlive(record.pid)) {
    return { valid: false, reason: 'ACTIVE_RUN_HOLDER_DEAD', record: null };
  }
  const recordedStart = String(record.processStartedAt || '');
  if (/^(?:linux:|ps:)/.test(recordedStart)) {
    const osStart = osProcessStartedAt(record.pid, platform);
    if (osStart && osStart !== recordedStart) {
      return { valid: false, reason: 'ACTIVE_RUN_START_TIME_MISMATCH', record: null };
    }
  }
  return { valid: true, reason: null, record };
}

export function readRescueWindowSync({ runtimeDir, anchorRoot, nowMs = Date.now() }) {
  const candidates = [];
  if (runtimeDir) candidates.push(join(resolve(String(runtimeDir)), 'rescue-window.json'));
  if (anchorRoot) candidates.push(join(resolve(String(anchorRoot)), '.skill-family-studio', 'rescue-window.json'));
  for (const filePath of candidates) {
    try {
      const st = lstatSync(filePath);
      if (st.isSymbolicLink() || !st.isFile()) return { active: false, reason: 'UNSAFE_FILE' };
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || parsed.active !== true) return { active: false, reason: 'INACTIVE' };
      const expMs = Date.parse(String(parsed.expiresAt || ''));
      if (!Number.isFinite(expMs) || expMs <= nowMs) return { active: false, reason: 'EXPIRED' };
      return {
        active: true,
        reason: null,
        record: parsed,
        targets: Array.isArray(parsed.targets) ? parsed.targets.map((t) => String(t)) : [],
      };
    } catch (err) {
      if (err?.code === 'ENOENT') continue;
      return { active: false, reason: 'READ_FAILED' };
    }
  }
  return { active: false, reason: 'MISSING' };
}

export function isTrustedAgentsLockPath(relPath) {
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
  return TRUSTED_AGENTS_LOCK_REL_PATHS.includes(norm);
}

export function isSealedManagedPath(relPath) {
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  const lower = norm.toLowerCase();
  const segs = lower.split('/').filter(Boolean);
  if (segs.length === 0) return false;
  if (segs[0] === '.agents') return true;
  if (segs[0] === '.gemini' || segs[0] === '.codex') return true;
  if (segs[0] === '.claude' && segs.length >= 2 && /^settings.*\.json$/.test(segs[segs.length - 1])) return true;
  if (segs[0] === '.claude' && segs[1] === 'hooks') return true;
  if (segs[0] === '.skill-family-studio' && !isTrustedAgentsLockPath(lower)) return true;
  return false;
}

export function isHostHookOrSealedRelPath(relPath) {
  return isSealedManagedPath(relPath);
}

export function matchRescueTarget(relPath, targets) {
  const rel = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  const list = Array.isArray(targets) ? targets : [];
  for (const raw of list) {
    const t = String(raw || '').replace(/\\/g, '/').replace(/^\.\//, '');
    if (!t) continue;
    if (t === rel) return true;
    if (t.endsWith('/**') && (rel === t.slice(0, -3) || rel.startsWith(`${t.slice(0, -3)}/`))) return true;
    if (t.endsWith('/') && rel.startsWith(t)) return true;
    if (t.includes('*')) {
      const re = new RegExp(`^${t.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
      if (re.test(rel)) return true;
    }
  }
  return false;
}

export function evaluateManagedWriteTarget({
  rawTarget,
  toolInput = null,
  ctx,
  helpers,
}) {
  const { resolveNearestRealPath, normalizeForCompare, isPathEqualOrInside, deny } = helpers;
  const { anchorRoot, cwdReal, platform, mode, controlled, activeRun, rescueWindow } = ctx;
  const rawStr = String(rawTarget || '').trim();
  if (!rawStr || rawStr.includes('\0')) {
    return { policyDecision: 'deny', code: 'PATH_TRAVERSAL_FORBIDDEN', reason: '非法路径或包含空字节。', event: 'UNAUTHORIZED_PATH_WRITE' };
  }
  const rawSegs = rawStr.replace(/\\/g, '/').split('/');
  if (rawSegs.includes('..')) {
    return {
      policyDecision: 'deny',
      code: 'PATH_TRAVERSAL_FORBIDDEN',
      reason: '拒绝包含 .. 的路径穿越写入。',
      event: 'UNAUTHORIZED_PATH_WRITE',
      targets: [rawStr],
    };
  }
  let targetReal;
  try {
    targetReal = resolveNearestRealPath(rawStr, cwdReal, platform);
  } catch (err) {
    return {
      policyDecision: 'deny',
      code: 'GUARD_FAIL_CLOSED',
      reason: `路径解析失败：${err?.message || '未知错误'}`,
      event: 'UNAUTHORIZED_PATH_WRITE',
      targets: [rawStr],
    };
  }
  if (!isPathEqualOrInside(targetReal, anchorRoot, platform)) {
    return {
      policyDecision: 'deny',
      code: 'OUTSIDE_REPO_FORBIDDEN',
      reason: '受管仓护栏拒绝写入仓库根之外路径。',
      event: 'UNAUTHORIZED_PATH_WRITE',
      targets: [rawStr],
    };
  }
  const normRoot = normalizeForCompare(anchorRoot, platform);
  const normTarget = normalizeForCompare(targetReal, platform);
  const rel = normTarget === normRoot
    ? ''
    : normTarget.slice(normRoot.endsWith('/') ? normRoot.length : normRoot.length + 1);
  if (!rel) {
    return { policyDecision: 'deny', code: 'OUT_OF_SCOPE_WRITE', reason: '不得直接写入仓库根目录本身。', event: 'OUT_OF_SCOPE_WRITE', targets: ['.'] };
  }
  const relPosix = rel.replace(/\\/g, '/');
  const relLower = relPosix.toLowerCase();

  if (isTrustedAgentsLockPath(relLower)) {
    return {
      policyDecision: 'allow',
      code: null,
      reason: null,
      event: 'TRUSTED_AGENTS_LOCK_ACCESS',
      targets: [relPosix],
      auditAllow: false,
    };
  }
  if (isSealedManagedPath(relLower)) {
    return {
      policyDecision: 'deny',
      code: relLower.startsWith('.agents/') || relLower === '.agents'
        ? 'IMMUTABLE_GUARD_OR_RESCUE_PATH'
        : 'SEALED_HOST_OR_RUNTIME_PATH_FORBIDDEN',
      reason: '受管仓封死路径禁止写入（.skill-family-studio / .agents / .claude/settings*.json / .gemini / .codex）。',
      event: 'UNAUTHORIZED_PATH_WRITE',
      targets: [relPosix],
    };
  }
  if (rescueWindow?.active && matchRescueTarget(relPosix, rescueWindow.targets)) {
    return {
      policyDecision: 'allow',
      code: null,
      reason: null,
      event: 'RESCUE_WINDOW_EDIT',
      targets: [relPosix],
      auditAllow: true,
      auditDecision: 'allow',
    };
  }
  if (relLower.startsWith('.artifact-inbox/') || relLower.startsWith('.runs/')) {
    return { policyDecision: 'allow', code: null, reason: null, event: null, targets: [relPosix], auditAllow: false };
  }
  if (relLower === 'agents.md') {
    if (!controlled || !activeRun?.valid) {
      return {
        policyDecision: 'deny',
        code: 'UNCONTROLLED_SESSION_WRITE',
        reason: '仅核验通过的受控会话可修改仓库根 AGENTS.md（仅限受管块外正文）。',
        event: 'OUT_OF_SCOPE_WRITE',
        targets: [relPosix],
        activeRunReason: activeRun?.reason || 'NOT_CONTROLLED',
      };
    }
    const existingText = ctx.existingAgentsText;
    if (existingText === null || existingText === undefined) {
      return {
        policyDecision: 'deny',
        code: 'AGENTS_MD_MISSING',
        reason: '仓库根 AGENTS.md 不存在，受控 CLI 不得自行创建受管块。',
        event: 'OUT_OF_SCOPE_WRITE',
        targets: [relPosix],
      };
    }
    const proposedText = ctx.proposedAgentsText;
    const validation = validateControlledCliAgentsMdWrite({ existingText, proposedText });
    if (!validation.ok) {
      return {
        policyDecision: 'deny',
        code: validation.code,
        reason: validation.reason || '受控 CLI 不得修改 AGENTS.md 受管块。',
        event: 'UNAUTHORIZED_PATH_WRITE',
        targets: [relPosix],
      };
    }
    return {
      policyDecision: 'allow',
      code: null,
      reason: null,
      event: proposedText === undefined || proposedText === null
        ? 'AGENTS_MD_CLI_WRITE_PREAUTHORIZED'
        : 'AGENTS_MD_CLI_WRITE_AUTHORIZED',
      targets: [relPosix],
      auditAllow: true,
      auditDecision: 'allow',
      activeRunId: activeRun?.record?.runId || null,
    };
  }
  return {
    policyDecision: 'deny',
    code: 'OUT_OF_SCOPE_WRITE',
    reason: `受管仓 deny-by-default：路径 ${relPosix} 不在允许写入范围。`,
    event: 'OUT_OF_SCOPE_WRITE',
    targets: [relPosix],
    activeRunReason: activeRun?.reason || null,
  };
}

export function scanManagedCommandForSealedPaths(cmd, { anchorRoot, platform, helpers } = {}) {
  void anchorRoot;
  void platform;
  void helpers;
  const text = String(cmd || '');
  const hits = [];
  const patterns = [
    { re: /(?:^|[\s"'=:/\\])(\.skill-family-studio(?:\/[^\s"';&|]*)?)/i },
    { re: /(?:^|[\s"'=:/\\])(\.claude\/settings[^\s"';&|]*)/i },
    { re: /(?:^|[\s"'=:/\\])(\.gemini(?:\/[^\s"';&|]*)?)/i },
    { re: /(?:^|[\s"'=:/\\])(\.codex(?:\/[^\s"';&|]*)?)/i },
  ];
  for (const { re } of patterns) {
    const m = re.exec(text);
    if (m) hits.push(m[1]);
  }
  return hits;
}

export function readAgentsMdTextSafe(anchorRoot) {
  try {
    const p = join(resolve(String(anchorRoot)), 'AGENTS.md');
    const st = lstatSync(p);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    return readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}

export function parseAgentsBlockForGuard(text) {
  return parseAgentsMdManagedBlock(text);
}
