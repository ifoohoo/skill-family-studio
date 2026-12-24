// @requirement REQ-STUDIO-019
// @feature STU005
// @feature STU002
// @feature STU022
// @scenario S-027
// 测试套件运行器共享常量、路径边界校验、可执行文件探测与只读 JSON 读取辅助。

import { createHash } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { access, lstat, readFile, realpath } from 'node:fs/promises';
import { delimiter, join, resolve } from 'node:path';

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

function normalizePosixPath(filePath) {
  return String(filePath ?? '').replace(/\\/g, '/');
}

export function computePathDigest(absPath) {
  return createHash('sha256').update(String(absPath || ''), 'utf8').digest('hex').slice(0, 16);
}

export async function assertSafePathWithinBase(baseDir, targetPath) {
  const rawBase = String(baseDir ?? '');
  const rawTarget = String(targetPath ?? '');
  if (!rawBase.trim() || !rawTarget.trim() || rawBase.includes('\0') || rawTarget.includes('\0')) {
    throw makeHttpError(400, '路径包含空字节或空白非法字符。', 'PATH_ESCAPE_FORBIDDEN');
  }
  const resolvedBase = resolve(rawBase);
  const resolvedTarget = resolve(rawTarget);

  let baseReal = resolvedBase;
  try {
    const baseSt = await lstat(resolvedBase);
    if (baseSt.isSymbolicLink()) {
      throw makeHttpError(400, `基准目录为符号链接，已拒绝访问：${resolvedBase}`, 'SYMLINK_FORBIDDEN');
    }
    baseReal = await realpath(resolvedBase);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }

  const baseNorm = normalizePosixPath(resolvedBase).replace(/\/+$/, '') || '/';
  const targetNorm = normalizePosixPath(resolvedTarget);
  const baseWithSlash = baseNorm === '/' ? '/' : `${baseNorm}/`;
  if (targetNorm !== baseNorm && !targetNorm.startsWith(baseWithSlash)) {
    throw makeHttpError(400, `目标路径越出允许目录边界：${resolvedTarget}`, 'PATH_ESCAPE_FORBIDDEN');
  }

  const relative = targetNorm === baseNorm ? '' : targetNorm.slice(baseWithSlash.length);
  const segments = relative.split('/').filter(Boolean);
  let cursor = resolvedBase;
  for (const segment of segments) {
    if (segment === '.' || segment === '..') {
      throw makeHttpError(400, `目标路径包含非法相对段：${resolvedTarget}`, 'PATH_ESCAPE_FORBIDDEN');
    }
    cursor = join(cursor, segment);
    try {
      const st = await lstat(cursor);
      if (st.isSymbolicLink()) {
        throw makeHttpError(400, `路径包含符号链接逃逸风险，已拒绝操作：${cursor}`, 'SYMLINK_FORBIDDEN');
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  try {
    const targetReal = await realpath(cursor);
    if (!isInsideBase(baseReal, targetReal)) {
      throw makeHttpError(400, `目标路径真实路径越出允许目录边界：${resolvedTarget}`, 'PATH_ESCAPE_FORBIDDEN');
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  return resolvedTarget;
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
