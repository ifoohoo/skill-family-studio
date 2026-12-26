// @requirement REQ-STUDIO-044
// @spec SPEC-STUDIO-20261227
// W1.5 D1: 严格按 cwd 与 workspaceRoot 归属判定本仓/他仓会话（保留他仓记录供前端折叠）

import { realpathSync } from 'node:fs';
import { basename } from 'node:path';

export function normalizeFsPath(rawPath) {
  const s = String(rawPath ?? '').trim().replace(/\\+/g, '/');
  if (!s) return '';
  if (s === '/') return '/';
  return s.replace(/\/+$/, '');
}

function resolveCanonicalFsPath(rawPath) {
  const norm = normalizeFsPath(rawPath);
  if (!norm) return '';
  try {
    return normalizeFsPath(realpathSync(norm));
  } catch {
    return norm;
  }
}

export function isPathWithinRepoRoot(candidatePath, repoRoot) {
  const cand = normalizeFsPath(candidatePath);
  const root = normalizeFsPath(repoRoot);
  if (!cand || !root) return false;
  if (root === '/') return cand.startsWith('/');
  if (cand === root || cand.startsWith(`${root}/`)) return true;
  const candReal = resolveCanonicalFsPath(cand);
  const rootReal = resolveCanonicalFsPath(root);
  return Boolean(candReal && rootReal && (candReal === rootReal || candReal.startsWith(`${rootReal}/`)));
}

export function classifySessionRepoScope(raw, rootReal, { isSeed = false } = {}) {
  const cwd = normalizeFsPath(raw?.cwd ?? raw?._rawCwd ?? '');
  const wsRoot = normalizeFsPath(raw?.workspaceRoot ?? raw?._workspaceRoot ?? '');
  const hasCwd = Boolean(cwd);
  const hasWs = Boolean(wsRoot);

  if (hasCwd || hasWs) {
    const cwdIn = hasCwd ? isPathWithinRepoRoot(cwd, rootReal) : true;
    const wsIn = hasWs ? isPathWithinRepoRoot(wsRoot, rootReal) : true;
    const belongs = cwdIn && wsIn;
    return {
      belongsToCurrentRepo: belongs,
      repoScope: belongs ? 'current_repo' : 'other_repo',
      cwd: cwd || null,
      workspaceRoot: wsRoot || null,
    };
  }

  if (raw?._localStudioSession || raw?.isLocalStudioSession) {
    return { belongsToCurrentRepo: true, repoScope: 'current_repo', cwd: null, workspaceRoot: null };
  }
  if (typeof raw?.belongsToCurrentRepo === 'boolean') {
    const belongs = raw.belongsToCurrentRepo;
    return { belongsToCurrentRepo: belongs, repoScope: belongs ? 'current_repo' : 'other_repo', cwd: null, workspaceRoot: null };
  }
  if (raw?.repoScope === 'current_repo' || raw?.repoScope === 'other_repo') {
    return {
      belongsToCurrentRepo: raw.repoScope === 'current_repo',
      repoScope: raw.repoScope,
      cwd: null,
      workspaceRoot: null,
    };
  }
  if (typeof raw?._belongsToCurrentRepo === 'boolean') {
    const belongs = raw._belongsToCurrentRepo;
    return { belongsToCurrentRepo: belongs, repoScope: belongs ? 'current_repo' : 'other_repo', cwd: null, workspaceRoot: null };
  }

  const writePaths = Array.isArray(raw?.writePaths) ? raw.writePaths : [];
  const absWritePaths = writePaths
    .map(p => normalizeFsPath(p))
    .filter(p => p.startsWith('/') || /^[A-Za-z]:\//.test(p));
  if (absWritePaths.length > 0) {
    const anyInRoot = absWritePaths.some(p => isPathWithinRepoRoot(p, rootReal));
    return {
      belongsToCurrentRepo: anyInRoot,
      repoScope: anyInRoot ? 'current_repo' : 'other_repo',
      cwd: null,
      workspaceRoot: null,
    };
  }

  if (isSeed || raw?._isLocalFleet) {
    return { belongsToCurrentRepo: true, repoScope: 'current_repo', cwd: null, workspaceRoot: null };
  }

  const rootBase = basename(normalizeFsPath(rootReal));
  const hitHint = Boolean(
    rootBase
    && (raw?._repoHint === rootBase || (Array.isArray(raw?._workspaceHints) && raw._workspaceHints.includes(rootBase))),
  );
  const belongs = hitHint || Boolean(raw?._repoMatched);
  return {
    belongsToCurrentRepo: belongs,
    repoScope: belongs ? 'current_repo' : 'other_repo',
    cwd: null,
    workspaceRoot: null,
  };
}

export function annotateFleetSessionsWithRepoScope(rawFleetSessions, rootReal) {
  if (!Array.isArray(rawFleetSessions) || rawFleetSessions.length === 0) return [];
  return rawFleetSessions.map(s => {
    const scope = classifySessionRepoScope(s, rootReal, { isSeed: false });
    return {
      ...s,
      repoScope: scope.repoScope,
      belongsToCurrentRepo: scope.belongsToCurrentRepo,
    };
  });
}
