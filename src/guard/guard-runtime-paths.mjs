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
  const envRuntimeDir = typeof process.env.SKILL_FAMILY_STUDIO_RUNTIME_DIR === 'string' && process.env.SKILL_FAMILY_STUDIO_RUNTIME_DIR.trim()
    ? process.env.SKILL_FAMILY_STUDIO_RUNTIME_DIR.trim()
    : '';
  const envRuntimeHome = typeof process.env.STUDIO_RUNTIME_HOME === 'string' && process.env.STUDIO_RUNTIME_HOME.trim()
    ? process.env.STUDIO_RUNTIME_HOME.trim()
    : '';
  if (Boolean(process.env.NODE_TEST_CONTEXT) && !runtimeDir && !runtimeBaseDir && !homeDir && !envRuntimeDir && !envRuntimeHome) {
    throw Object.assign(
      new Error('测试环境（NODE_TEST_CONTEXT）必须显式传入 runtimeDir / runtimeBaseDir / homeDir，或设置 STUDIO_RUNTIME_HOME / SKILL_FAMILY_STUDIO_RUNTIME_DIR 隔离护栏运行态目录，禁止写入真实用户主目录。'),
      { code: 'STUDIO_TEST_RUNTIME_ISOLATION_REQUIRED', statusCode: 500 },
    );
  }
  const rootAbs = resolve(String(rootReal || '.'));
  let resolvedRuntimeDir = runtimeDir ? resolve(String(runtimeDir)) : null;
  if (!resolvedRuntimeDir) {
    const effectiveRuntimeBase = runtimeBaseDir || envRuntimeDir || null;
    const effectiveHome = homeDir
      ? resolve(String(homeDir))
      : (envRuntimeHome ? resolve(envRuntimeHome) : homedir());
    const base = effectiveRuntimeBase
      ? resolve(String(effectiveRuntimeBase))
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

