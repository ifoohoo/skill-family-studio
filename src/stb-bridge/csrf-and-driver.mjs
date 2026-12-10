// @requirement REQ-STUDIO-019
// @feature STU003
// @feature STU008
// @feature STU022
// @scenario S-013
// @scenario S-027
// 驱动写操作一次性 CSRF 令牌管理与 execution-driver / SFA 对账入口定位模块。

import { randomBytes } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import {
  IS_SOURCE_CHECKOUT,
  WORKSPACE_CANDIDATE_ROOT,
  isNonSymlinkDir,
  isRegularNonSymlinkFile,
} from './shared.mjs';

const CSRF_TTL_MS = 10 * 60 * 1000;
const activeCsrfTokens = new Map();
const localRequire = createRequire(import.meta.url);

function pruneExpiredCsrfTokens(now = Date.now()) {
  for (const [tok, exp] of activeCsrfTokens.entries()) {
    if (exp <= now) activeCsrfTokens.delete(tok);
  }
}

export function issueDriverCsrfToken() {
  const now = Date.now();
  pruneExpiredCsrfTokens(now);
  const token = randomBytes(24).toString('hex');
  activeCsrfTokens.set(token, now + CSRF_TTL_MS);
  return { token, expiresAt: new Date(now + CSRF_TTL_MS).toISOString() };
}

export function consumeDriverCsrfToken(token) {
  const now = Date.now();
  pruneExpiredCsrfTokens(now);
  const clean = typeof token === 'string' ? token.trim() : '';
  if (!clean || !activeCsrfTokens.has(clean)) return false;
  activeCsrfTokens.delete(clean);
  return true;
}

function discoverSfaEvaluationTool() {
  const envTool = typeof process.env.SFA_EVALUATION_TOOL_PATH === 'string'
    ? process.env.SFA_EVALUATION_TOOL_PATH.trim()
    : '';
  if (envTool) {
    const resolvedEnv = path.resolve(envTool);
    if (isRegularNonSymlinkFile(resolvedEnv)) return resolvedEnv;
  }

  const relativeProbes = [
    'scripts/evaluation_tool.py',
    'platforms/claude-code/skill/scripts/evaluation_tool.py',
    'platforms/codex/skill/scripts/evaluation_tool.py',
    'packages/skill-failure-auditor/plugin-src/core/scripts/evaluation_tool.py',
  ];

  const home = homedir();
  for (const installedBase of [
    path.join(home, '.agents/skills/skill-failure-auditor'),
    path.join(home, '.claude/skills/skill-failure-auditor'),
  ]) {
    if (!isNonSymlinkDir(installedBase)) continue;
    for (const rel of relativeProbes) {
      const hit = path.join(installedBase, rel);
      if (isRegularNonSymlinkFile(hit)) return hit;
    }
  }

  if (IS_SOURCE_CHECKOUT) {
    const checkoutParent = path.resolve(WORKSPACE_CANDIDATE_ROOT, '..');
    if (isNonSymlinkDir(checkoutParent)) {
      try {
        for (const ent of readdirSync(checkoutParent, { withFileTypes: true })) {
          if (!ent.isDirectory() || ent.isSymbolicLink() || ent.name.startsWith('.')) continue;
          if (!ent.name.includes('skill-failure-auditor')) continue;
          const childBase = path.join(checkoutParent, ent.name);
          if (!isNonSymlinkDir(childBase)) continue;
          for (const rel of relativeProbes) {
            const hit = path.join(childBase, rel);
            if (isRegularNonSymlinkFile(hit)) return hit;
          }
        }
      } catch {
        // ignore unreadable parent dir
      }
    }
  }
  return null;
}

export function resolveWorkspaceDriverPaths(_root) {
  const sfaTool = discoverSfaEvaluationTool();
  try {
    const resolvedEntry = localRequire.resolve('skill-family-execution-driver');
    if (resolvedEntry && isRegularNonSymlinkFile(resolvedEntry)) {
      const pkgDir = path.resolve(path.dirname(resolvedEntry), '..');
      const fixturesDir = path.join(pkgDir, 'fixtures');
      return {
        available: true,
        driverEntry: resolvedEntry,
        fixturesDir: isNonSymlinkDir(fixturesDir) ? fixturesDir : null,
        sfaTool,
      };
    }
  } catch {
    // fallback to local source checkout layout when running uninstalled tests
  }

  if (IS_SOURCE_CHECKOUT) {
    const driverEntry = path.join(WORKSPACE_CANDIDATE_ROOT, 'packages/execution-driver/src/index.mjs');
    const fixturesDir = path.join(WORKSPACE_CANDIDATE_ROOT, 'packages/execution-driver/fixtures');
    if (isRegularNonSymlinkFile(driverEntry)) {
      return {
        available: true,
        driverEntry,
        fixturesDir: isNonSymlinkDir(fixturesDir) ? fixturesDir : null,
        sfaTool,
      };
    }
  }
  return { available: false, driverEntry: null, fixturesDir: null, sfaTool: null };
}
