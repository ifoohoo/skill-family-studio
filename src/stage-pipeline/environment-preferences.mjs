// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU022
// @scenario S-015
// Studio 偏好路径解析、旧路径一次性只读回读迁移、写队列与原子落盘辅助。

import { lstat, mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { assertSafePathWithinBase, resolveDefaultStudioPaths } from '../app-installer.mjs';
import { writeAtomicWithFsync } from '../runtime-store.mjs';

export const ALLOWED_PREFERRED_HOSTS = new Set([
  'auto',
  'claude-code',
  'codex',
  'deepseek-harness',
  'kimi-code',
  'antigravity',
]);

export const PREFERRED_HOST_ALIASES = new Map([
  ['antigravity', 'antigravity'],
  ['agy', 'antigravity'],
  ['claude', 'claude-code'],
  ['claude-code', 'claude-code'],
  ['codex', 'codex'],
  ['kimi', 'kimi-code'],
  ['kimi-code', 'kimi-code'],
  ['dsh', 'deepseek-harness'],
  ['deepseek-harness', 'deepseek-harness'],
]);

export const ALLOWED_UI_MODES = new Set(['auto', 'focus', 'architect']);

const preferencesWriteQueues = new Map();
const lastValidPreferencesCache = new Map();
const preferenceLegacyFileNames = ['preferences.json'];

export function resolvePreferencesHome(input, fallbackHomeDir) {
  if (input && typeof input === 'object') {
    const effective = typeof input.effectiveHomeDir === 'string' ? input.effectiveHomeDir.trim() : '';
    const home = typeof input.homeDir === 'string' ? input.homeDir.trim() : '';
    return effective || home || homedir();
  }
  const first = typeof input === 'string' ? input.trim() : '';
  const second = typeof fallbackHomeDir === 'string' ? fallbackHomeDir.trim() : '';
  return first || second || homedir();
}

export function normalizePreferredHostIdForPreference(raw, { fallback = 'auto' } = {}) {
  const trimmed = String(raw ?? '').trim().toLowerCase();
  if (!trimmed) return fallback;
  if (trimmed === 'auto') return 'auto';
  const canonical = PREFERRED_HOST_ALIASES.get(trimmed) || trimmed;
  return ALLOWED_PREFERRED_HOSTS.has(canonical) ? canonical : fallback;
}

export function normalizeCliEnvInitScript(raw) {
  if (raw === null || raw === undefined) return '';
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.length > 512 || /[\0\r\n]/.test(trimmed)) return undefined;
  return trimmed;
}

export function normalizePreferredCredentialId(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string' && typeof raw !== 'number') return undefined;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  if (
    trimmed === '.'
    || trimmed === '..'
    || ['__proto__', 'constructor', 'prototype'].includes(trimmed)
    || !/^[A-Za-z0-9._-]{1,64}$/.test(trimmed)
  ) {
    return undefined;
  }
  return trimmed;
}

function defaultPreferencesDoc(defaultProjectsRoot) {
  return {
    schemaVersion: 1,
    defaultWorkspaceRoot: defaultProjectsRoot,
    lastWorkspaceRoot: null,
    preferredHostId: 'auto',
    preferredReviewerHostId: 'auto',
    preferredCredentialId: null,
    cliEnvInitScript: '',
    uiMode: 'auto',
    readonly: false,
  };
}

export function resolvePreferencesContext(homeInput, options = {}) {
  let effectiveHomeDir = null;
  let homeDir = null;
  let runtimeBaseDir = options?.runtimeBaseDir ?? null;
  if (typeof homeInput === 'string') {
    homeDir = homeInput;
  } else if (homeInput && typeof homeInput === 'object') {
    effectiveHomeDir = typeof homeInput.effectiveHomeDir === 'string' ? homeInput.effectiveHomeDir : null;
    homeDir = typeof homeInput.homeDir === 'string' ? homeInput.homeDir : null;
    runtimeBaseDir = homeInput.runtimeBaseDir ?? runtimeBaseDir;
  }
  const authoritativeHome = resolvePreferencesHome({ effectiveHomeDir, homeDir });
  const paths = resolveDefaultStudioPaths({ homeDir: authoritativeHome });
  const legacyHome = homeDir && resolve(String(homeDir)) !== paths.homeDir ? resolve(String(homeDir)) : null;
  const legacyCandidates = [];
  if (legacyHome) {
    const legacyPaths = resolveDefaultStudioPaths({ homeDir: legacyHome });
    for (const name of preferenceLegacyFileNames) legacyCandidates.push(join(legacyPaths.prefsDir, name));
  }
  if (Array.isArray(options?.legacyPreferencePaths)) {
    for (const raw of options.legacyPreferencePaths) {
      if (typeof raw === 'string' && raw.trim()) legacyCandidates.push(resolve(raw.trim()));
    }
  }
  const uniqueLegacy = [...new Set(legacyCandidates)].filter(p => resolve(p) !== paths.prefsFile);
  return { paths, authoritativeHome, legacyHome, legacyPreferencePaths: uniqueLegacy, effectiveHomeDir, homeDir, runtimeBaseDir };
}

export function cacheLastValidPreferences(paths, preferences) {
  if (!paths?.prefsFile || !preferences || typeof preferences !== 'object') return;
  try { lastValidPreferencesCache.set(resolve(paths.prefsFile), { ...preferences }); } catch {}
}

export function getLastValidPreferencesSnapshot(homeInput) {
  try {
    const { paths } = resolvePreferencesContext(homeInput);
    const hit = lastValidPreferencesCache.get(resolve(paths.prefsFile));
    return hit ? { ...hit } : null;
  } catch {
    return null;
  }
}

export function normalizePreferencesDocument(parsed, paths, { preserveExtras = false } = {}) {
  const src = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  const parsedPrefCred = normalizePreferredCredentialId(src.preferredCredentialId);
  const parsedCliInit = normalizeCliEnvInitScript(src.cliEnvInitScript);
  return {
    ...(preserveExtras ? src : {}),
    schemaVersion: 1,
    defaultWorkspaceRoot: paths.defaultProjectsRoot,
    lastWorkspaceRoot: typeof src.lastWorkspaceRoot === 'string' && src.lastWorkspaceRoot.trim()
      ? src.lastWorkspaceRoot.trim()
      : null,
    preferredHostId: normalizePreferredHostIdForPreference(src.preferredHostId, { fallback: 'auto' }),
    preferredReviewerHostId: normalizePreferredHostIdForPreference(src.preferredReviewerHostId, { fallback: 'auto' }),
    preferredCredentialId: parsedPrefCred === undefined ? null : parsedPrefCred,
    cliEnvInitScript: parsedCliInit === undefined ? '' : parsedCliInit,
    uiMode: ALLOWED_UI_MODES.has(src.uiMode) ? src.uiMode : 'auto',
    readonly: Boolean(src.readonly),
  };
}

function wrapPreferencesReadError(err, fallbackCode = 'PREFERENCES_READ_ERROR') {
  const source = err instanceof Error ? err : new Error(String(err ?? 'preferences read error'));
  const wrapped = new Error(`读取 Studio 偏好失败：${source.message}`);
  wrapped.code = source.code && source.code !== 'ENOENT' ? source.code : fallbackCode;
  wrapped.statusCode = source.statusCode || 500;
  wrapped.cause = source;
  return wrapped;
}

async function readPreferencesFileNoFollow(filePath, paths) {
  await assertSafePathWithinBase(paths.homeDir, filePath);
  let st;
  try {
    st = await lstat(filePath);
  } catch (err) {
    if (err?.code === 'ENOENT') return { exists: false };
    throw wrapPreferencesReadError(err);
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    throw wrapPreferencesReadError(Object.assign(new Error('偏好文件为符号链接或非普通文件'), { code: 'PREFERENCES_UNSAFE_FILE' }));
  }
  let raw;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return { exists: false };
    throw wrapPreferencesReadError(err);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw wrapPreferencesReadError(Object.assign(new Error('偏好文件 JSON 解析失败'), { code: 'PREFERENCES_PARSE_ERROR', cause: err }), 'PREFERENCES_PARSE_ERROR');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw wrapPreferencesReadError(Object.assign(new Error('偏好文件顶层必须为 JSON 对象'), { code: 'PREFERENCES_INVALID_OBJECT' }), 'PREFERENCES_INVALID_OBJECT');
  }
  return { exists: true, parsed };
}

export function enqueuePreferenceWrite(prefsFile, task) {
  const key = String(prefsFile);
  const previous = preferencesWriteQueues.get(key) || Promise.resolve();
  const run = previous.catch(() => {}).then(task);
  preferencesWriteQueues.set(key, run);
  run.finally(() => {
    if (preferencesWriteQueues.get(key) === run) preferencesWriteQueues.delete(key);
  }).catch(() => {});
  return run;
}

export async function writePreferencesAtomicUnlocked(paths, preferences) {
  await assertSafePathWithinBase(paths.homeDir, paths.prefsDir);
  await mkdir(paths.prefsDir, { recursive: true });
  await assertSafePathWithinBase(paths.homeDir, paths.defaultProjectsRoot);
  await mkdir(paths.defaultProjectsRoot, { recursive: true });
  await writeAtomicWithFsync(paths.prefsFile, `${JSON.stringify(preferences, null, 2)}\n`, {
    baseDir: paths.homeDir,
  });
}

export async function readPreferencesSafe(homeInput, options = {}) {
  const ctx = resolvePreferencesContext(homeInput, options);
  const { paths } = ctx;
  const fallback = options?.fallbackPreferences && typeof options.fallbackPreferences === 'object'
    ? normalizePreferencesDocument(options.fallbackPreferences, paths)
    : null;
  let primary;
  try {
    primary = await readPreferencesFileNoFollow(paths.prefsFile, paths);
  } catch (err) {
    if (fallback) return { paths, preferences: fallback, readError: err, degraded: true };
    throw err;
  }
  if (primary.exists) {
    const normalized = normalizePreferencesDocument(primary.parsed, paths, { preserveExtras: true });
    cacheLastValidPreferences(paths, normalized);
    return { paths, preferences: normalized };
  }
  for (const legacyFile of ctx.legacyPreferencePaths) {
    const legacyPaths = { ...paths, homeDir: resolve(dirname(dirname(legacyFile))), prefsDir: dirname(legacyFile), prefsFile: legacyFile };
    try {
      const legacy = await readPreferencesFileNoFollow(legacyFile, legacyPaths);
      if (!legacy.exists) continue;
      const migrated = normalizePreferencesDocument(legacy.parsed, paths, { preserveExtras: true });
      const doMigrate = async () => {
        const check = await lstat(paths.prefsFile).catch(err => (err?.code === 'ENOENT' ? null : Promise.reject(err)));
        if (!check) await writePreferencesAtomicUnlocked(paths, migrated);
      };
      try {
        if (options?._inQueue) await doMigrate();
        else await enqueuePreferenceWrite(paths.prefsFile, doMigrate);
      } catch {}
      cacheLastValidPreferences(paths, migrated);
      return { paths, preferences: migrated, migratedFromLegacy: true };
    } catch {
      return { paths, preferences: defaultPreferencesDoc(paths.defaultProjectsRoot), legacyReadError: true };
    }
  }
  return { paths, preferences: defaultPreferencesDoc(paths.defaultProjectsRoot) };
}

function resolveWritePreferencesPaths(pathsOrInput) {
  if (pathsOrInput && typeof pathsOrInput === 'object' && pathsOrInput.prefsFile && pathsOrInput.homeDir) {
    const home = resolvePreferencesHome({ effectiveHomeDir: pathsOrInput.effectiveHomeDir, homeDir: pathsOrInput.homeDir });
    return resolveDefaultStudioPaths({ homeDir: home });
  }
  return resolvePreferencesContext(pathsOrInput).paths;
}

export async function writePreferencesSafe(pathsOrInput, preferences) {
  const paths = resolveWritePreferencesPaths(pathsOrInput);
  const normalized = normalizePreferencesDocument(preferences, paths, { preserveExtras: true });
  cacheLastValidPreferences(paths, normalized);
  return enqueuePreferenceWrite(paths.prefsFile, () => writePreferencesAtomicUnlocked(paths, normalized));
}

export async function updatePreferencesSafe(homeInput, mutator) {
  const ctx = resolvePreferencesContext(homeInput);
  const { paths } = ctx;
  return enqueuePreferenceWrite(paths.prefsFile, async () => {
    const current = await readPreferencesSafe(homeInput, { ...ctx, _inQueue: true });
    const nextDoc = typeof mutator === 'function'
      ? await mutator({ ...current.preferences }, { paths: current.paths, ...current })
      : { ...current.preferences };
    const normalized = normalizePreferencesDocument(nextDoc, paths, { preserveExtras: true });
    await writePreferencesAtomicUnlocked(paths, normalized);
    cacheLastValidPreferences(paths, normalized);
    return { paths, preferences: normalized };
  });
}
