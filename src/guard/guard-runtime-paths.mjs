// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// 护栏按仓库隔离运行态路径解析。

import { lstat, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { computePathDigest } from '../setup-advisor.mjs';

export async function resolveRepoGuardRuntimePaths({
  rootReal,
  repoId = '',
  homeDir = null,
  runtimeBaseDir = null,
  runtimeDir = null,
} = {}) {
  const rootAbs = resolve(String(rootReal || '.'));
  let resolvedRuntimeDir = runtimeDir ? resolve(String(runtimeDir)) : null;
  if (!resolvedRuntimeDir) {
    const effectiveHome = homeDir ? resolve(String(homeDir)) : homedir();
    const base = runtimeBaseDir
      ? resolve(String(runtimeBaseDir))
      : join(effectiveHome, '.skill-family-studio', 'runtime');
    resolvedRuntimeDir = join(base, computePathDigest(rootAbs));
  }
  const st = await lstat(resolvedRuntimeDir).catch(() => null);
  if (st?.isSymbolicLink()) {
    throw Object.assign(new Error(`护栏运行态目录不得为符号链接：${resolvedRuntimeDir}`), { code: 'SYMLINK_FORBIDDEN' });
  }
  if (!st) await mkdir(resolvedRuntimeDir, { recursive: true });
  return {
    rootReal: rootAbs,
    repoId: repoId || basename(rootAbs),
    runtimeDir: resolvedRuntimeDir,
    guardAuditFile: join(resolvedRuntimeDir, 'guard-audit.jsonl'),
    guardStateFile: join(resolvedRuntimeDir, 'guard-state.json'),
    activeRunFile: join(resolvedRuntimeDir, 'active-run.json'),
    rescueWindowFile: join(resolvedRuntimeDir, 'rescue-window.json'),
    agentsMdLockFile: join(resolvedRuntimeDir, 'agents-md.lock'),
  };
}

