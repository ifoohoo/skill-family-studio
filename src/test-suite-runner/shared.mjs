// @requirement REQ-STUDIO-019
// @feature STU005
// @feature STU002
// @feature STU022
// @scenario S-027
// 测试套件运行器共享常量、路径边界校验、可执行文件探测与只读 JSON 读取辅助。

import { constants as fsConstants } from 'node:fs';
import { access, lstat, readFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { assertSafePathWithinBase } from '../runtime-store.mjs';

export const TEST_FILE_EXT_RE = /\.test\.(?:mjs|cjs|js|ts)$/i;
export const DISCOVERABLE_TEST_EXT_RE = /\.test\.mjs$/i;
export const SKIP_FINGERPRINT_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  '.artifact-graph',
  '.artifacts',
  '.runs',
  '.evidence',
  '.release-skill',
  '.cache',
  '.skill-family-studio',
  '.worktrees',
  '.tmp',
  'eval-vault',
  'private-samples',
  'runtime',
  'appdata',
  'build-env',
  'target',
]);

export const SMALL_HASH_MAX_BYTES = 512 * 1024;
export const SOURCE_ROOT_DIRS = ['src', 'test', 'tests', '__tests__', 'scenes', 'apps', 'artifacts', 'skills', 'scripts', 'artifact-profiles'];
export const SOURCE_ROOT_FILES = ['artifact-graph.config.yaml', 'package.json', 'agent-methods.yaml'];

export function makeHttpError(statusCode, message, code = null) {
  return Object.assign(new Error(message), {
    statusCode,
    ...(code ? { code } : {}),
  });
}

export function isInsideBase(baseReal, targetReal) {
  const normBase = baseReal === '/' ? '/' : `${baseReal}/`;
  return targetReal === baseReal || targetReal.startsWith(normBase);
}

export function splitQualifiedTargetIdLocal(qualifiedTarget) {
  const s = String(qualifiedTarget ?? '');
  const m = /^repo:([^:]+):(.+)$/.exec(s);
  if (m) return { repoId: m[1], rawTarget: m[2] };
  const eco = /^eco:([^:]+):(.+)$/.exec(s);
  if (eco) return { repoId: eco[1], rawTarget: eco[2] };
  return { repoId: null, rawTarget: s };
}

export async function resolveCommandExecutable(binName, envPath) {
  const dirs = String(envPath || '').split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = join(dir, binName);
    try {
      await access(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // try next PATH entry
    }
  }
  return null;
}

export async function readJsonSafeNoFollow(baseDir, filePath) {
  try {
    if (baseDir) {
      await assertSafePathWithinBase(baseDir, filePath);
    }
    const st = await lstat(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const parsed = JSON.parse(await readFile(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
