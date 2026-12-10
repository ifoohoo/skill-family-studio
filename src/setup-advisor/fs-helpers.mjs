// @requirement REQ-STUDIO-019
// @feature STU006
// @feature STU004
// @feature STU022
// @scenario S-027

// 路径安全边界校验、受限 JSON 读取、可执行文件探测与路径摘要辅助函数。

import { createHash } from 'node:crypto';
import { access, lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { constants as FS_CONSTANTS } from 'node:fs';
import { basename, delimiter, dirname, join, resolve, sep } from 'node:path';
import { readFileContained } from 'skill-family-harness-node';
import { FORBIDDEN_KEYS, MAX_MANIFEST_BYTES } from './constants.mjs';

export function isSafeSingleSegment(seg) {
  return (
    typeof seg === 'string'
    && seg.length > 0
    && seg.length <= 120
    && !seg.includes('/')
    && !seg.includes('\\')
    && !seg.includes('\0')
    && seg !== '.'
    && seg !== '..'
    && !FORBIDDEN_KEYS.has(seg)
  );
}

export function stripForbiddenKeysDeep(value, depth = 0) {
  if (depth > 16 || !value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(item => stripForbiddenKeysDeep(item, depth + 1));
  const clean = Object.create(null);
  for (const [k, v] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    clean[k] = stripForbiddenKeysDeep(v, depth + 1);
  }
  return clean;
}

export async function isPathContainedInBase(baseDir, candidatePath) {
  try {
    const baseReal = await realpath(resolve(baseDir));
    const candReal = await realpath(resolve(candidatePath));
    return candReal === baseReal || candReal.startsWith(`${baseReal}${sep}`);
  } catch {
    return false;
  }
}

export async function safeReadBoundedText(absPath, allowedBaseDir) {
  try {
    const st = await stat(absPath);
    if (!st.isFile() || st.size > MAX_MANIFEST_BYTES) return null;
    if (allowedBaseDir && !(await isPathContainedInBase(allowedBaseDir, absPath))) return null;
    return await readFile(absPath, 'utf8');
  } catch {
    return null;
  }
}

export async function safeReadBoundedJson(absPath, allowedBaseDir) {
  const raw = await safeReadBoundedText(absPath, allowedBaseDir);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return stripForbiddenKeysDeep(parsed);
  } catch {
    return null;
  }
}

export async function hasAnyValidSkillInDirs(skillRoots, skillSignatures, allowedBaseDir = null) {
  for (const skillsRoot of skillRoots) {
    if (!skillsRoot) continue;
    for (const sig of skillSignatures) {
      if (!isSafeSingleSegment(sig)) continue;
      const skillFile = join(skillsRoot, sig, 'SKILL.md');
      try {
        const st = await stat(skillFile);
        if (!st.isFile()) continue;
        if (allowedBaseDir && !(await isPathContainedInBase(allowedBaseDir, skillFile))) {
          continue;
        }
        return true;
      } catch {
        // ignore missing or dangling symlink
      }
    }
  }
  return false;
}

export async function isExecutableAvailable(binName, { homeDir, env = process.env, disableGlobalFallbacks = false } = {}) {
  if (!isSafeSingleSegment(binName)) return false;
  const skipGlobal = Boolean(disableGlobalFallbacks || env?.STUDIO_DISABLE_GLOBAL_HOST_FALLBACKS === '1');
  const candidates = [];
  for (const seg of String(env?.PATH || '').split(delimiter)) {
    const clean = seg.trim();
    if (clean) candidates.push(join(clean, binName));
  }
  if (homeDir) {
    candidates.push(join(homeDir, '.local', 'bin', binName), join(homeDir, '.npm-global', 'bin', binName));
  }
  if (!skipGlobal) {
    candidates.push(`/opt/homebrew/bin/${binName}`, `/usr/local/bin/${binName}`);
  }
  for (const cand of candidates) {
    try {
      const st = await stat(cand);
      if (!st.isFile()) continue;
      await access(cand, FS_CONSTANTS.X_OK);
      return true;
    } catch {
      // continue
    }
  }
  return false;
}

export async function hasThreeLevelPluginCache(cacheRoot, pluginId, allowedBaseDir) {
  if (!isSafeSingleSegment(pluginId)) return false;
  let markets = [];
  try { markets = await readdir(cacheRoot, { withFileTypes: true }); } catch { return false; }
  for (const m of markets) {
    if (!m.isDirectory() || !isSafeSingleSegment(m.name)) continue;
    const pluginDir = join(cacheRoot, m.name, pluginId);
    let versions = [];
    try { versions = await readdir(pluginDir, { withFileTypes: true }); } catch { continue; }
    for (const v of versions) {
      if (!v.isDirectory() || !isSafeSingleSegment(v.name)) continue;
      const verDir = join(pluginDir, v.name);
      if (await isPathContainedInBase(allowedBaseDir, verDir)) return true;
    }
  }
  return false;
}

export async function hasNonEmptyPluginDirectory(baseDir, pluginDir) {
  if (!(await isPathContainedInBase(baseDir, pluginDir))) return false;
  let entries = [];
  try {
    entries = await readdir(pluginDir, { withFileTypes: true });
  } catch {
    return false;
  }
  return entries.some(e => e && !e.name.startsWith('.'));
}

export async function exists(p) {
  try { await lstat(p); return true; } catch { return false; }
}

export async function safeReadJson(absPath) {
  try {
    const st = await lstat(absPath);
    if (!st.isFile()) return null;
    const raw = await readFileContained(dirname(absPath), basename(absPath), { encoding: 'utf8' });
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function computePathDigest(absPath) {
  return createHash('sha256').update(String(absPath || ''), 'utf8').digest('hex').slice(0, 16);
}
