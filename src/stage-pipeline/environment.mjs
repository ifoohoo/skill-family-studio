// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU018
// @feature STU022
// @scenario S-015
// @scenario S-023
// @scenario S-027

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import {
  basename,
  join,
  parse,
  resolve,
  sep,
} from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { probeHostsIsolated } from '../setup-advisor.mjs';
import { assertSafePathWithinBase, inspectAppInstallStatus, resolveDefaultStudioPaths } from '../app-installer.mjs';
import {
  ALLOWED_PREFERRED_HOSTS,
  ALLOWED_UI_MODES,
  PREFERRED_HOST_ALIASES,
  cacheLastValidPreferences,
  enqueuePreferenceWrite,
  getLastValidPreferencesSnapshot,
  normalizeCliEnvInitScript,
  normalizePreferencesDocument,
  normalizePreferredCredentialId,
  normalizePreferredHostIdForPreference,
  readPreferencesSafe,
  resolvePreferencesContext,
  resolvePreferencesHome,
  updatePreferencesSafe,
  writePreferencesAtomicUnlocked,
  writePreferencesSafe,
} from './environment-preferences.mjs';

export {
  getLastValidPreferencesSnapshot,
  readPreferencesSafe,
  resolvePreferencesHome,
  updatePreferencesSafe,
  writePreferencesSafe,
};

async function loadDriverCapabilitiesSyncInit() {
  try {
    const localPath = fileURLToPath(new URL('../../../execution-driver/src/index.mjs', import.meta.url));
    if (existsSync(localPath)) {
      const localMod = await import(pathToFileURL(localPath).href);
      if (typeof localMod?.getHostCapability === 'function') return localMod;
    }
  } catch {}
  try {
    const pkg = await import('skill-family-execution-driver');
    if (typeof pkg?.getHostCapability === 'function') return pkg;
  } catch {}
  return null;
}

const _stageDriverCaps = await loadDriverCapabilitiesSyncInit();
export function getHostCapability(hostId) {
  if (typeof _stageDriverCaps?.getHostCapability === 'function') {
    return _stageDriverCaps.getHostCapability(hostId);
  }
  const key = String(hostId ?? '').trim().toLowerCase();
  const fallback = {
    'claude-code': { hostId: 'claude-code', drivable: true, nativeFork: 'tip_only' },
    claude: { hostId: 'claude-code', drivable: true, nativeFork: 'tip_only' },
    codex: { hostId: 'codex', drivable: true, nativeFork: 'tip_only' },
    'kimi-code': { hostId: 'kimi-code', drivable: true, nativeFork: 'tip_only' },
    kimi: { hostId: 'kimi-code', drivable: true, nativeFork: 'tip_only' },
    'deepseek-harness': { hostId: 'deepseek-harness', drivable: true, nativeFork: 'none' },
    dsh: { hostId: 'deepseek-harness', drivable: true, nativeFork: 'none' },
    antigravity: { hostId: 'antigravity', drivable: true, nativeFork: 'none' },
    workbuddy: { hostId: 'workbuddy', drivable: false, nativeFork: 'none' },
    qoder: { hostId: 'qoder', drivable: false, nativeFork: 'none' },
  };
  return fallback[key] || null;
}
export function listDrivableHostIds() {
  if (typeof _stageDriverCaps?.listDrivableHostIds === 'function') {
    return _stageDriverCaps.listDrivableHostIds();
  }
  return ['claude-code', 'codex', 'kimi-code', 'deepseek-harness'];
}

export const ALLOWED_PIPELINE_STAGES = Object.freeze([
  'reverse_and_contract',
  'build_test_and_verify',
  'activate_or_publish',
]);

export const DEFAULT_HOST_PRIORITY = Object.freeze([
  'claude-code',
  'codex',
  'antigravity',
  'deepseek-harness',
  'kimi-code',
]);

export const MAX_PIPELINE_JOBS = 40;
export const MAX_PIPELINE_SSE_CLIENTS = 16;
export const pipelineJobs = new Map();

export async function loadExecutionDriver() {
  try {
    const localPath = fileURLToPath(new URL('../../../execution-driver/src/index.mjs', import.meta.url));
    if (existsSync(localPath)) {
      const localMod = await import(pathToFileURL(localPath).href);
      if (typeof localMod?.probeAvailableHosts === 'function') return localMod;
    }
  } catch {}
  let pkg = null;
  try {
    pkg = await import('skill-family-execution-driver');
    if (
      typeof pkg?.probeAvailableHosts === 'function'
      && typeof pkg?.createStreamingHostSession === 'function'
    ) {
      return pkg;
    }
  } catch {}
  if (typeof pkg?.probeAvailableHosts === 'function') return pkg;
  return {
    probeAvailableHosts: async () => [],
    runManagedHostCliSession: null,
  };
}

export async function isRegularFileNoFollow(absPath) {
  try {
    const st = await lstat(absPath);
    return !st.isSymbolicLink() && st.isFile();
  } catch {
    return false;
  }
}

export async function isDirNoFollow(absPath) {
  try {
    const st = await lstat(absPath);
    return !st.isSymbolicLink() && st.isDirectory();
  } catch {
    return false;
  }
}

export function sanitizeSegment(raw, fallback = 'studio-item') {
  const s = String(raw ?? '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!s || s === '.' || s === '..') return fallback;
  return s.slice(0, 64);
}

export function deriveSafeProjectSlug(rawTitle, fallbackPrefix = 'custom-skill') {
  const raw = String(rawTitle ?? '').trim().toLowerCase();
  const ascii = raw
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (ascii.length >= 3) {
    return /^[a-z]/.test(ascii) ? ascii.slice(0, 48) : `skill-${ascii}`.slice(0, 48);
  }
  const digest = createHash('sha256').update(raw || String(Date.now()), 'utf8').digest('hex').slice(0, 6);
  return `${fallbackPrefix}-${digest}`;
}

async function listManagedProjects(defaultProjectsRoot) {
  if (!(await isDirNoFollow(defaultProjectsRoot))) return [];
  const entries = await readdir(defaultProjectsRoot, { withFileTypes: true }).catch(() => []);
  const projects = [];
  for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!ent.isDirectory() || ent.isSymbolicLink() || ent.name.startsWith('.')) continue;
    const projPath = join(defaultProjectsRoot, ent.name);
    const hasGraphConfig = await isRegularFileNoFollow(join(projPath, 'artifact-graph.config.yaml'));
    let hasSkillMd = await isRegularFileNoFollow(join(projPath, 'skills', ent.name, 'SKILL.md'))
      || await isRegularFileNoFollow(join(projPath, 'skills', 'SKILL.md'));
    if (!hasSkillMd && (await isDirNoFollow(join(projPath, 'skills')))) {
      const skillDirs = await readdir(join(projPath, 'skills'), { withFileTypes: true }).catch(() => []);
      for (const sd of skillDirs) {
        if (sd.isDirectory() && !sd.isSymbolicLink() && (await isRegularFileNoFollow(join(projPath, 'skills', sd.name, 'SKILL.md')))) {
          hasSkillMd = true;
          break;
        }
      }
    }
    projects.push({
      name: ent.name,
      path: projPath,
      hasSkillMd,
      hasGraphConfig,
    });
  }
  return projects;
}

async function computeEffectiveUiMode({ uiMode, activeRoot, defaultProjectsRoot, hasExplicitRoot = true }) {
  if (uiMode === 'focus' || uiMode === 'architect') return uiMode;
  if (!hasExplicitRoot || !activeRoot) return 'focus';
  const activeReal = await realpath(activeRoot).catch(() => resolve(activeRoot));
  const projectsReal = await realpath(defaultProjectsRoot).catch(() => resolve(defaultProjectsRoot));
  if (activeReal === projectsReal || activeReal.startsWith(`${projectsReal}${sep}`)) {
    return 'focus';
  }
  const hasWorkspace = await isRegularFileNoFollow(join(activeReal, '.studio-workspace.json'));
  const hasPortfolio = await isRegularFileNoFollow(join(activeReal, 'artifacts/portfolio-allocations.json'));
  const hasGraph = await isRegularFileNoFollow(join(activeReal, 'artifact-graph.config.yaml'));
  if (!hasWorkspace && !hasPortfolio && !hasGraph) {
    return 'focus';
  }
  return 'architect';
}

export function pickUsableCredentialProfile(profiles = [], preferredCredentialId = null, profileStatusViews = null) {
  const rawList = Array.isArray(profiles) ? profiles : [];
  const viewList = Array.isArray(profileStatusViews) ? profileStatusViews : [];
  const prefId = typeof preferredCredentialId === 'string' && preferredCredentialId.trim()
    ? preferredCredentialId.trim()
    : null;

  const isUsableCred = p => Boolean(
    p
    && typeof p.baseUrl === 'string'
    && p.baseUrl.trim()
    && typeof p.apiKey === 'string'
    && p.apiKey.trim().length >= 4
    && p.status !== 'auth_expired'
    && p.status !== 'quota_exhausted'
    && p.status !== 'permission_denied',
  );

  if (prefId) {
    const deniedView = viewList.find(v => v?.profileId === prefId && v.status === 'permission_denied');
    if (deniedView) return null;
    const exact = rawList.find(p => p?.profileId === prefId);
    return exact && isUsableCred(exact) ? exact : null;
  }

  const candidates = rawList.filter(isUsableCred);
  if (candidates.length === 0) return null;
  const rank = p => (p.status === 'healthy' ? 0 : (p.status === 'unprobed' ? 1 : 2));
  candidates.sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    if (a.profileId === 'default' && b.profileId !== 'default') return -1;
    if (b.profileId === 'default' && a.profileId !== 'default') return 1;
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });
  return candidates[0];
}

export function resolveEffectiveHostSelection(availableHosts, preferredHostId = 'auto') {
  const hosts = Array.isArray(availableHosts) ? availableHosts : [];
  const requested = String(preferredHostId ?? 'auto').trim().toLowerCase();
  const normalized = requested === '' || requested === 'auto'
    ? 'auto'
    : (PREFERRED_HOST_ALIASES.get(requested) || requested);
  const hostIdOf = h => h?.hostId || h?.id || null;
  if (normalized !== 'auto') {
    const candidate = hosts.find(h => hostIdOf(h) === normalized && h?.available && h?.runtimeReady !== false);
    const staleBlocked = Boolean(candidate && candidate.stale_ok === true);
    const matched = staleBlocked ? null : candidate;
    return {
      hostId: matched ? hostIdOf(matched) : null,
      hostResolvedFrom: 'explicit',
      preferredHostId: normalized,
      preferredHostUnavailable: !matched,
      ...(staleBlocked ? { preferredHostStale: true } : {}),
    };
  }
  for (const id of DEFAULT_HOST_PRIORITY) {
    const hit = hosts.find(h => hostIdOf(h) === id && h?.available && h?.runtimeReady);
    if (hit) {
      return {
        hostId: hostIdOf(hit),
        hostResolvedFrom: 'auto',
        preferredHostId: 'auto',
        preferredHostUnavailable: false,
      };
    }
  }
  return { hostId: null, hostResolvedFrom: 'auto', preferredHostId: 'auto', preferredHostUnavailable: false };
}

export function selectEffectiveHostId(availableHosts, preferredHostId = 'auto') {
  return resolveEffectiveHostSelection(availableHosts, preferredHostId).hostId;
}

export function computeCliEnvProbeConfigDigest(driver, cliEnvInitScript, { homeDir = null, env = process.env } = {}) {
  const safeEnv = env && typeof env === 'object' ? env : process.env;
  let loaded = null;
  if (typeof driver?.loadEnvFromCliInitScript === 'function') {
    loaded = driver.loadEnvFromCliInitScript(cliEnvInitScript || '', { homeDir: homeDir || safeEnv?.HOME || undefined, baseEnv: safeEnv });
  }
  return createHash('sha256').update(JSON.stringify({
    configDigest: loaded?.configDigest || String(cliEnvInitScript || ''),
    homeHash: homeDir ? createHash('sha256').update(String(homeDir), 'utf8').digest('hex') : null,
    envHash: createHash('sha256').update(JSON.stringify(Object.keys(safeEnv).sort().map(k => [k, String(safeEnv[k] ?? '')]))).digest('hex'),
  }), 'utf8').digest('hex');
}

/**
 * 读取当前 Studio 环境配置、可用智能体宿主、托管项目列表及有效 UI 模式。
 */
export async function getStudioEnvironmentState({
  root = null,
  scanRoots = null,
  writable = true,
  homeDir = homedir(),
  effectiveHomeDir = undefined,
  runtimeBaseDir = null,
  env = process.env,
  fallbackPreferences = null,
  preferredHostIdOverride = undefined,
} = {}) {
  const driver = await loadExecutionDriver();
  const prefsHomeInput = {
    effectiveHomeDir: effectiveHomeDir ?? null,
    homeDir: typeof homeDir === 'string' ? homeDir : null,
  };
  let prefsRead;
  const memoryFallback = (fallbackPreferences && typeof fallbackPreferences === 'object')
    ? fallbackPreferences
    : getLastValidPreferencesSnapshot(prefsHomeInput);
  try {
    prefsRead = await readPreferencesSafe(prefsHomeInput, {
      fallbackPreferences: memoryFallback,
    });
  } catch (err) {
    if (!preferredHostIdOverride) throw err;
    const fallbackPaths = resolveDefaultStudioPaths({ homeDir: resolvePreferencesHome(prefsHomeInput) });
    prefsRead = {
      paths: fallbackPaths,
      preferences: normalizePreferencesDocument({ preferredHostId: preferredHostIdOverride }, fallbackPaths),
      readError: err,
      degraded: true,
    };
  }
  const { paths, preferences } = prefsRead;
  const probeHomeDir = paths.homeDir;
  const cliEnvInitScript = preferences.cliEnvInitScript || '';
  const [probedHosts, appInstallStatus] = await Promise.all([
    (env?.STUDIO_DISABLE_GLOBAL_HOST_FALLBACKS === '1'
      ? probeHostsIsolated({ homeDir: probeHomeDir, env, disableGlobalFallbacks: true, cliEnvInitScript })
      : driver.probeAvailableHosts({ homeDir: probeHomeDir, env, cliEnvInitScript })).catch(() => []),
    inspectAppInstallStatus({ homeDir: probeHomeDir }),
  ]);

  const availableHosts = Array.isArray(probedHosts) ? [...probedHosts] : [];
  const managedProjects = await listManagedProjects(paths.defaultProjectsRoot);

  let activeRoot = null;
  let hasExplicitRoot = false;
  if (typeof root === 'string' && root.trim()) {
    activeRoot = resolve(root.trim());
    hasExplicitRoot = true;
  } else if (preferences.lastWorkspaceRoot && (await isDirNoFollow(preferences.lastWorkspaceRoot))) {
    activeRoot = resolve(preferences.lastWorkspaceRoot);
    hasExplicitRoot = true;
  } else {
    activeRoot = paths.defaultProjectsRoot;
    hasExplicitRoot = false;
  }

  const selection = resolveEffectiveHostSelection(availableHosts, preferences.preferredHostId);
  const effectiveHostId = selection.hostId;
  const effectiveUiMode = await computeEffectiveUiMode({
    uiMode: preferences.uiMode,
    activeRoot,
    defaultProjectsRoot: paths.defaultProjectsRoot,
    hasExplicitRoot,
  });
  let cliEnvInitStatus = {
    configured: false,
    exists: false,
    ok: true,
    proxyDetected: false,
    appliedKeys: [],
    error: null,
  };
  if (cliEnvInitScript && typeof driver.loadEnvFromCliInitScript === 'function') {
    const probed = driver.loadEnvFromCliInitScript(cliEnvInitScript, {
      homeDir: probeHomeDir,
      baseEnv: env,
    });
    cliEnvInitStatus = {
      configured: Boolean(probed?.configured),
      exists: Boolean(probed?.exists),
      ok: Boolean(probed?.ok),
      proxyDetected: Boolean(probed?.proxyDetected),
      appliedKeys: Array.isArray(probed?.appliedKeys) ? probed.appliedKeys : [],
      error: probed?.error || null,
    };
  }

  return {
    ok: true,
    activeRoot,
    activeProjectName: activeRoot === paths.defaultProjectsRoot
      ? 'SkillStudio/Projects'
      : basename(activeRoot || ''),
    defaultProjectsRoot: paths.defaultProjectsRoot,
    managedProjects,
    availableHosts,
    preferredHostId: preferences.preferredHostId,
    preferredReviewerHostId: preferences.preferredReviewerHostId || 'auto',
    preferredCredentialId: preferences.preferredCredentialId ?? null,
    cliEnvInitScript,
    cliEnvInitStatus,
    effectiveHostId,
    hostResolvedFrom: selection.hostResolvedFrom,
    preferredHostUnavailable: selection.preferredHostUnavailable,
    hostUnavailable: selection.preferredHostUnavailable,
    effectiveHostStatus: effectiveHostId
      ? 'ready'
      : (selection.preferredHostUnavailable ? 'temporarily_unavailable' : (availableHosts.length === 0 ? 'no_cli_available' : 'unavailable')),
    hostProbeStaleOk: availableHosts.some(h => h && h.stale_ok === true),
    ...(prefsRead.readError ? { preferencesReadError: true } : {}),
    writable: Boolean(writable) && !Boolean(preferences.readonly),
    uiMode: preferences.uiMode,
    effectiveUiMode,
    scanRoots: scanRoots ?? null,
    appInstallStatus,
  };
}

async function validateExternalWorkspaceRoot(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) {
    throw Object.assign(new Error('无效的工作区路径。'), { statusCode: 400 });
  }
  const trimmed = rawPath.trim();
  const normalizedSlashes = trimmed.replace(/\\/g, '/');
  if (normalizedSlashes.split('/').includes('..')) {
    throw Object.assign(new Error('工作区路径禁止包含 .. 越界段。'), { statusCode: 400 });
  }
  const resolved = resolve(trimmed);
  const parsedRoot = parse(resolved).root;
  if (resolved === parsedRoot || resolved === '/' || resolved === '') {
    throw Object.assign(new Error('禁止将系统根目录设为 Studio 工作区。'), { statusCode: 400 });
  }
  let st;
  try {
    st = await lstat(resolved);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw Object.assign(new Error(`工作区目录不存在：${resolved}`), { statusCode: 400 });
    }
    throw err;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw Object.assign(new Error(`工作区路径为符号链接或非目录，已拒绝切换：${resolved}`), { statusCode: 400 });
  }
  return resolved;
}

/**
 * 原子更新 ~/.skill-family-studio/preferences.json，支持安全创建空白托管项目目录。
 */
export async function updateStudioEnvironmentConfig({
  patch = {},
  homeDir = homedir(),
  effectiveHomeDir = undefined,
  runtimeBaseDir = null,
} = {}) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw Object.assign(new Error('配置更新参数须为对象。'), { statusCode: 400 });
  }
  for (const badKey of ['__proto__', 'constructor', 'prototype']) {
    if (Object.prototype.hasOwnProperty.call(patch, badKey)) {
      throw Object.assign(new Error('包含受保护的原型属性名，已拒绝执行。'), { statusCode: 400 });
    }
  }
  const prefsHomeInput = {
    effectiveHomeDir: effectiveHomeDir ?? null,
    homeDir: typeof homeDir === 'string' ? homeDir : null,
  };
  const ctx = resolvePreferencesContext(prefsHomeInput, { runtimeBaseDir });
  const { paths } = ctx;
  return enqueuePreferenceWrite(paths.prefsFile, async () => {
    const { paths: readPaths, preferences } = await readPreferencesSafe(prefsHomeInput, { ...ctx, _inQueue: true });
    const nextPrefs = { ...preferences };

    if (patch.preferredHostId !== undefined) {
      const rawVal = String(patch.preferredHostId ?? '').trim().toLowerCase();
      const val = normalizePreferredHostIdForPreference(rawVal, { fallback: '' });
      if (!val || !ALLOWED_PREFERRED_HOSTS.has(val)) {
        throw Object.assign(new Error(`不支持的首选宿主引擎：${rawVal}`), { statusCode: 400 });
      }
      nextPrefs.preferredHostId = val;
    }

    if (patch.preferredReviewerHostId !== undefined) {
      const rawVal = String(patch.preferredReviewerHostId ?? '').trim().toLowerCase();
      const val = normalizePreferredHostIdForPreference(rawVal, { fallback: '' });
      if (!val || !ALLOWED_PREFERRED_HOSTS.has(val)) {
        throw Object.assign(new Error(`不支持的独立审阅宿主引擎：${rawVal}`), { statusCode: 400 });
      }
      nextPrefs.preferredReviewerHostId = val;
    }

    if (Object.prototype.hasOwnProperty.call(patch, 'preferredCredentialId')) {
      const normCred = normalizePreferredCredentialId(patch.preferredCredentialId);
      if (normCred === undefined) {
        throw Object.assign(
          new Error(`非法的外部模型配置标识 preferredCredentialId：${String(patch.preferredCredentialId ?? '')}`),
          { statusCode: 400 },
        );
      }
      nextPrefs.preferredCredentialId = normCred;
    }

    if (Object.prototype.hasOwnProperty.call(patch, 'cliEnvInitScript')) {
      const normInit = normalizeCliEnvInitScript(patch.cliEnvInitScript);
      if (normInit === undefined) {
        throw Object.assign(
          new Error('非法的启动前置环境脚本路径 cliEnvInitScript（不能包含换行或空字节，且长度不超过 512 字符）。'),
          { statusCode: 400 },
        );
      }
      nextPrefs.cliEnvInitScript = normInit;
    }

    if (patch.uiMode !== undefined) {
      const val = String(patch.uiMode ?? '').trim();
      if (!ALLOWED_UI_MODES.has(val)) {
        throw Object.assign(new Error(`不支持的界面模式：${val}`), { statusCode: 400 });
      }
      nextPrefs.uiMode = val;
    }

    if (patch.readonly !== undefined) {
      nextPrefs.readonly = Boolean(patch.readonly);
    }

    let createdProjectRoot = null;
    if (typeof patch.createProjectTitle === 'string' && patch.createProjectTitle.trim()) {
      await assertSafePathWithinBase(readPaths.homeDir, readPaths.defaultProjectsRoot);
      await mkdir(readPaths.defaultProjectsRoot, { recursive: true });
      const baseSlug = deriveSafeProjectSlug(patch.createProjectTitle.trim(), 'studio-project');
      let slug = baseSlug;
      let idx = 2;
      while (existsSync(join(readPaths.defaultProjectsRoot, slug))) {
        slug = `${baseSlug}-${idx}`;
        idx += 1;
      }
      const candidateDir = join(readPaths.defaultProjectsRoot, slug);
      await assertSafePathWithinBase(readPaths.defaultProjectsRoot, candidateDir);
      await mkdir(candidateDir, { recursive: true });
      createdProjectRoot = candidateDir;
      nextPrefs.lastWorkspaceRoot = candidateDir;
    } else if (patch.lastWorkspaceRoot !== undefined) {
      if (patch.lastWorkspaceRoot === null || patch.lastWorkspaceRoot === '') {
        nextPrefs.lastWorkspaceRoot = null;
      } else {
        nextPrefs.lastWorkspaceRoot = await validateExternalWorkspaceRoot(patch.lastWorkspaceRoot);
      }
    } else if (patch.root !== undefined) {
      if (patch.root === null || patch.root === '') {
        nextPrefs.lastWorkspaceRoot = null;
      } else {
        nextPrefs.lastWorkspaceRoot = await validateExternalWorkspaceRoot(patch.root);
      }
    }

    const normalizedPrefs = normalizePreferencesDocument(nextPrefs, readPaths, { preserveExtras: true });
    await writePreferencesAtomicUnlocked(readPaths, normalizedPrefs);
    cacheLastValidPreferences(readPaths, normalizedPrefs);
    const effectiveUiMode = await computeEffectiveUiMode({
      uiMode: normalizedPrefs.uiMode,
      activeRoot: normalizedPrefs.lastWorkspaceRoot || readPaths.defaultProjectsRoot,
      defaultProjectsRoot: readPaths.defaultProjectsRoot,
      hasExplicitRoot: Boolean(normalizedPrefs.lastWorkspaceRoot),
    });

    return {
      ok: true,
      preferences: normalizedPrefs,
      createdProjectRoot,
      effectiveUiMode,
    };
  });
}

export function extractTextFromJsonlTranscript(rawText) {
  const lines = String(rawText ?? '').split(/\r?\n/).filter(Boolean);
  const chunks = [];
  const fallbackResults = [];
  for (const line of lines) {
    try {
      const obj = JSON.parse(line);
      if (obj?.type === 'assistant' && Array.isArray(obj.message?.content)) {
        for (const blk of obj.message.content) {
          if ((blk?.type === 'text' || blk?.type === 'output_text') && typeof blk.text === 'string') {
            chunks.push(blk.text);
          }
        }
      } else if (obj?.type === 'context.append_loop_event' && obj.event?.type === 'content.part' && typeof obj.event.part?.text === 'string') {
        chunks.push(obj.event.part.text);
      } else if (obj?.type === 'final' && typeof obj.text === 'string') {
        chunks.push(obj.text);
      } else if (obj?.type === 'item.completed' && obj.item?.type === 'agent_message' && typeof obj.item?.text === 'string') {
        chunks.push(obj.item.text);
      } else if (obj?.event === 'step_update' && typeof obj.step_update?.text_delta === 'string') {
        chunks.push(obj.step_update.text_delta);
      } else if (obj?.event === 'result' && typeof obj.result?.response === 'string' && obj.result.response.trim()) {
        fallbackResults.push(obj.result.response);
      } else if (typeof obj?.result === 'string' && obj.result.trim()) {
        // Claude Code stream-json 末尾 result 与前面 assistant 文本块同源，仅在无 assistant 文本时兜底使用
        fallbackResults.push(obj.result);
      }
    } catch {
      // ignore non-json lines
    }
  }
  const effective = chunks.length > 0 ? chunks : fallbackResults;
  const joined = effective.join('\n').trim();
  return joined || String(rawText ?? '').trim();
}

export async function readManagedReplyFromTrace(traceDir, bundleId) {
  const entries = await readdir(traceDir).catch(() => []);
  const jsonlName = entries.find(n => n.startsWith(bundleId) && n.endsWith('.jsonl'))
    || entries.find(n => n.endsWith('.jsonl'));
  if (!jsonlName) return '';
  const raw = await readFile(join(traceDir, jsonlName), 'utf8').catch(() => '');
  return extractTextFromJsonlTranscript(raw);
}
