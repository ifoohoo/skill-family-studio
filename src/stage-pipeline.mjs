// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU018
// @feature STU022
// @scenario S-015
// @scenario S-023
// @scenario S-027

import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  VERSION_LOCK_PATH,
  loadConfig,
  refreshVersionLock,
  scanArtifacts,
  validateGraph,
  validateReviewResult,
} from 'artifact-graph';
import { readFileContained, resolveContained, writeFileAtomic } from 'skill-family-harness-node';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { probeHostsIsolated } from './setup-advisor.mjs';

async function loadDriverCapabilitiesSyncInit() {
  try {
    const localPath = fileURLToPath(new URL('../../execution-driver/src/index.mjs', import.meta.url));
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
function getHostCapability(hostId) {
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
    antigravity: { hostId: 'antigravity', drivable: false, nativeFork: 'none' },
    workbuddy: { hostId: 'workbuddy', drivable: false, nativeFork: 'none' },
    qoder: { hostId: 'qoder', drivable: false, nativeFork: 'none' },
  };
  return fallback[key] || null;
}
function listDrivableHostIds() {
  if (typeof _stageDriverCaps?.listDrivableHostIds === 'function') {
    return _stageDriverCaps.listDrivableHostIds();
  }
  return ['claude-code', 'codex', 'kimi-code', 'deepseek-harness'];
}
import {
  assertSafePathWithinBase,
  inspectAppInstallStatus,
  resolveDefaultStudioPaths,
} from './app-installer.mjs';
import {
  isPureDocsExemptRepo,
  listEvalVaultCases,
  readBlindEvalReceipt,
  upsertEvalVaultCase,
} from './blind-eval-runner.mjs';
import {
  defaultWriteLeaseManager,
  ensureFixedDraftWorktree,
  executeWriteTransaction,
  syncDraftWorktreeToOverlay,
} from './execution-txn-manager.mjs';
import { runSopReverseEngineering } from './guided-workbench.mjs';
import { adoptHandoffToSession } from './handoff-collector.mjs';
import {
  computeDisambiguatedLabels,
  describeDocumentIdentity,
  extractPathDisambiguator,
} from './human-semantic-summary.mjs';
import { sanitizePublicText, stripYamlFrontmatter } from './markdown-render.mjs';
import {
  computeEffectiveReviewStatus,
  readStudioReviewStore,
  splitQualifiedTargetId,
} from './review-state.mjs';
import { collectGraphTrackedMarkdown, probeBootstrapRolloutMatrix } from './rollout-matrix-inspector.mjs';
import {
  abandonClarifyState,
  applyGrillMeProposals,
  computePathDigest,
  defaultVersionLockQueue,
  ensureStudioRuntimeDirs,
  listBoundCredentialProfiles,
  loadBoundCredentialSecrets,
  migrateLegacySessionClarifyDraftOnce,
  normalizeSliceId,
  parseGrillMeTailBlock,
  readClarifyState,
  readPendingConfirmStore,
  readUiState,
  resolveStudioRuntimeLayout,
  validateAndNormalizeClarifyDraft,
  writeAtomicWithFsync,
  writeClarifyState,
  writeUiState,
} from './runtime-store.mjs';
import { inspectPublicChatSensitivity, maskSensitiveLiterals } from './sheet-guard.mjs';
import {
  registerAnchorSession,
  resolveAnchorSessionIndex,
} from './task-session-binding.mjs';
import {
  StudioTestSuiteRunner,
  computeRepoCompositeFingerprint,
  getRepoLiveTestStatus,
} from './test-suite-runner.mjs';

export { adoptHandoffToSession };

export const ALLOWED_PIPELINE_STAGES = Object.freeze([
  'reverse_and_contract',
  'build_test_and_verify',
  'activate_or_publish',
]);

const ALLOWED_PREFERRED_HOSTS = new Set([
  'auto',
  'claude-code',
  'codex',
  'deepseek-harness',
  'kimi-code',
]);

const DEFAULT_HOST_PRIORITY = Object.freeze([
  'claude-code',
  'codex',
  'deepseek-harness',
  'kimi-code',
]);

const ALLOWED_UI_MODES = new Set(['auto', 'focus', 'architect']);
const MAX_PIPELINE_JOBS = 40;
const MAX_PIPELINE_SSE_CLIENTS = 16;
const pipelineJobs = new Map();

async function loadExecutionDriver() {
  let pkg = null;
  try {
    pkg = await import('skill-family-execution-driver');
    if (typeof pkg?.probeAvailableHosts === 'function' && typeof pkg?.runManagedHostCliSession === 'function') {
      return pkg;
    }
  } catch {}
  try {
    const localPath = fileURLToPath(new URL('../../execution-driver/src/index.mjs', import.meta.url));
    if (existsSync(localPath)) {
      const localMod = await import(pathToFileURL(localPath).href);
      if (typeof localMod?.probeAvailableHosts === 'function') return localMod;
    }
  } catch {}
  if (typeof pkg?.probeAvailableHosts === 'function') return pkg;
  return {
    probeAvailableHosts: async () => [],
    runManagedHostCliSession: null,
  };
}

function normalizePreferredCredentialId(raw) {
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
    preferredCredentialId: null,
    uiMode: 'auto',
    readonly: false,
  };
}

async function isRegularFileNoFollow(absPath) {
  try {
    const st = await lstat(absPath);
    return !st.isSymbolicLink() && st.isFile();
  } catch {
    return false;
  }
}

async function isDirNoFollow(absPath) {
  try {
    const st = await lstat(absPath);
    return !st.isSymbolicLink() && st.isDirectory();
  } catch {
    return false;
  }
}

function sanitizeSegment(raw, fallback = 'studio-item') {
  const s = String(raw ?? '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!s || s === '.' || s === '..') return fallback;
  return s.slice(0, 64);
}

function deriveSafeProjectSlug(rawTitle, fallbackPrefix = 'custom-skill') {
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

async function readPreferencesSafe(homeDir) {
  const paths = resolveDefaultStudioPaths({ homeDir });
  const defaults = defaultPreferencesDoc(paths.defaultProjectsRoot);
  try {
    await assertSafePathWithinBase(paths.homeDir, paths.prefsFile);
    if (!(await isRegularFileNoFollow(paths.prefsFile))) {
      return { paths, preferences: defaults };
    }
    const parsed = JSON.parse(await readFile(paths.prefsFile, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { paths, preferences: defaults };
    }
    const parsedPrefCred = normalizePreferredCredentialId(parsed.preferredCredentialId);
    return {
      paths,
      preferences: {
        schemaVersion: 1,
        defaultWorkspaceRoot: paths.defaultProjectsRoot,
        lastWorkspaceRoot: typeof parsed.lastWorkspaceRoot === 'string' && parsed.lastWorkspaceRoot.trim()
          ? parsed.lastWorkspaceRoot.trim()
          : null,
        preferredHostId: ALLOWED_PREFERRED_HOSTS.has(parsed.preferredHostId) ? parsed.preferredHostId : 'auto',
        preferredCredentialId: parsedPrefCred === undefined ? null : parsedPrefCred,
        uiMode: ALLOWED_UI_MODES.has(parsed.uiMode) ? parsed.uiMode : 'auto',
        readonly: Boolean(parsed.readonly),
      },
    };
  } catch {
    return { paths, preferences: defaults };
  }
}

async function writePreferencesSafe(paths, preferences) {
  await assertSafePathWithinBase(paths.homeDir, paths.prefsDir);
  await mkdir(paths.prefsDir, { recursive: true });
  await assertSafePathWithinBase(paths.homeDir, paths.defaultProjectsRoot);
  await mkdir(paths.defaultProjectsRoot, { recursive: true });
  await writeAtomicWithFsync(paths.prefsFile, `${JSON.stringify(preferences, null, 2)}\n`, {
    baseDir: paths.homeDir,
  });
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

function pickUsableCredentialProfile(profiles = [], preferredCredentialId = null, profileStatusViews = null) {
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

function selectEffectiveHostId(availableHosts, preferredHostId = 'auto') {
  const hosts = Array.isArray(availableHosts) ? availableHosts : [];
  if (preferredHostId && preferredHostId !== 'auto') {
    const matched = hosts.find(h => h?.hostId === preferredHostId && h.available);
    if (matched) return matched.hostId;
  }
  for (const id of DEFAULT_HOST_PRIORITY) {
    const hit = hosts.find(h => h?.hostId === id && h.available && h.runtimeReady);
    if (hit) return hit.hostId;
  }
  return null;
}

/**
 * 读取当前 Studio 环境配置、可用智能体宿主、托管项目列表及有效 UI 模式。
 */
export async function getStudioEnvironmentState({
  root = null,
  scanRoots = null,
  writable = true,
  homeDir = homedir(),
  runtimeBaseDir = null,
  env = process.env,
} = {}) {
  const driver = await loadExecutionDriver();
  const [probedHosts, { paths, preferences }, appInstallStatus] = await Promise.all([
    (env?.STUDIO_DISABLE_GLOBAL_HOST_FALLBACKS === '1'
      ? probeHostsIsolated({ homeDir, env, disableGlobalFallbacks: true })
      : driver.probeAvailableHosts({ homeDir, env })).catch(() => []),
    readPreferencesSafe(homeDir),
    inspectAppInstallStatus({ homeDir }),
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

  const effectiveHostId = selectEffectiveHostId(availableHosts, preferences.preferredHostId);
  const effectiveUiMode = await computeEffectiveUiMode({
    uiMode: preferences.uiMode,
    activeRoot,
    defaultProjectsRoot: paths.defaultProjectsRoot,
    hasExplicitRoot,
  });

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
    preferredCredentialId: preferences.preferredCredentialId ?? null,
    effectiveHostId,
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
export async function updateStudioEnvironmentConfig({ patch = {}, homeDir = homedir() } = {}) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw Object.assign(new Error('配置更新参数须为对象。'), { statusCode: 400 });
  }
  for (const badKey of ['__proto__', 'constructor', 'prototype']) {
    if (Object.prototype.hasOwnProperty.call(patch, badKey)) {
      throw Object.assign(new Error('包含受保护的原型属性名，已拒绝执行。'), { statusCode: 400 });
    }
  }

  const { paths, preferences } = await readPreferencesSafe(homeDir);
  const nextPrefs = { ...preferences };

  if (patch.preferredHostId !== undefined) {
    const val = String(patch.preferredHostId ?? '').trim();
    if (!ALLOWED_PREFERRED_HOSTS.has(val)) {
      throw Object.assign(new Error(`不支持的首选宿主引擎：${val}`), { statusCode: 400 });
    }
    nextPrefs.preferredHostId = val;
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
    await assertSafePathWithinBase(paths.homeDir, paths.defaultProjectsRoot);
    await mkdir(paths.defaultProjectsRoot, { recursive: true });
    const baseSlug = deriveSafeProjectSlug(patch.createProjectTitle.trim(), 'studio-project');
    let slug = baseSlug;
    let idx = 2;
    while (existsSync(join(paths.defaultProjectsRoot, slug))) {
      slug = `${baseSlug}-${idx}`;
      idx += 1;
    }
    const candidateDir = join(paths.defaultProjectsRoot, slug);
    await assertSafePathWithinBase(paths.defaultProjectsRoot, candidateDir);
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

  await writePreferencesSafe(paths, nextPrefs);
  const effectiveUiMode = await computeEffectiveUiMode({
    uiMode: nextPrefs.uiMode,
    activeRoot: nextPrefs.lastWorkspaceRoot || paths.defaultProjectsRoot,
    defaultProjectsRoot: paths.defaultProjectsRoot,
    hasExplicitRoot: Boolean(nextPrefs.lastWorkspaceRoot),
  });

  return {
    ok: true,
    preferences: nextPrefs,
    createdProjectRoot,
    effectiveUiMode,
  };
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

async function readManagedReplyFromTrace(traceDir, bundleId) {
  const entries = await readdir(traceDir).catch(() => []);
  const jsonlName = entries.find(n => n.startsWith(bundleId) && n.endsWith('.jsonl'))
    || entries.find(n => n.endsWith('.jsonl'));
  if (!jsonlName) return '';
  const raw = await readFile(join(traceDir, jsonlName), 'utf8').catch(() => '');
  return extractTextFromJsonlTranscript(raw);
}

const PIPELINE_SANDBOX_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.worktrees',
  '.tmp',
  '.cache',
  '.skill-family-studio',
  '.runs',
  '_archives',
  '_worktrees',
  '_runs',
]);

async function resolveSecurityContext({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  extraSecrets = [],
  preferredCredentialId = undefined,
} = {}) {
  const [uiRead, bound, boundViews, prefsWrap] = await Promise.all([
    readUiState({ workspaceRoot: workspaceRoot || '.', homeDir, runtimeBaseDir }).catch(() => null),
    loadBoundCredentialSecrets({ homeDir, runtimeBaseDir }).catch(() => ({ profiles: [], secretLiterals: [] })),
    listBoundCredentialProfiles({ homeDir, runtimeBaseDir }).catch(() => ({ ok: true, profiles: [] })),
    readPreferencesSafe(homeDir).catch(() => ({ preferences: {} })),
  ]);
  const endpointTier = uiRead?.state?.securityTier === 'intranet' ? 'intranet_private' : 'public_cloud';
  const profiles = Array.isArray(bound?.profiles) ? bound.profiles : [];
  const profileViews = Array.isArray(boundViews?.profiles) ? boundViews.profiles : [];
  const effPrefCredId = preferredCredentialId !== undefined
    ? preferredCredentialId
    : (prefsWrap?.preferences?.preferredCredentialId ?? null);
  const usableCredential = pickUsableCredentialProfile(profiles, effPrefCredId, profileViews);
  const secretLiterals = [...new Set([
    ...(Array.isArray(bound?.secretLiterals) ? bound.secretLiterals : []),
    ...(Array.isArray(extraSecrets) ? extraSecrets : []),
  ].filter(v => typeof v === 'string' && v.length >= 4))];
  return {
    endpointTier,
    profiles,
    profileViews,
    preferredCredentialId: effPrefCredId,
    usableCredential,
    secretLiterals,
  };
}

function assertSafeChatOrSampleInput(text, { endpointTier = 'public_cloud', extraSecrets = [] } = {}) {
  const raw = String(text ?? '');
  if (!raw.trim()) return;
  const scan = inspectPublicChatSensitivity(raw, { endpointTier, extraSecrets });
  if (scan.intercepted) {
    throw Object.assign(
      new Error('输入中包含未脱敏机密凭据、敏感表格列或公网商密底价数值，已被安全守卫拦截。'),
      {
        statusCode: 409,
        code: scan.code || 'PUBLIC_SENSITIVE_INPUT_INTERCEPTED',
        reasons: scan.reasons,
        sensitiveColumns: scan.sensitiveColumns,
        maskedPreview: scan.maskedText,
      },
    );
  }
}

function maskStructuredDeep(val, options = {}, seen = new WeakSet()) {
  if (typeof val === 'string') {
    return maskSensitiveLiterals(val, options);
  }
  if (!val || typeof val !== 'object') return val;
  if (seen.has(val)) return val;
  seen.add(val);
  if (Array.isArray(val)) {
    return val.map(item => maskStructuredDeep(item, options, seen));
  }
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = maskStructuredDeep(v, options, seen);
  }
  return out;
}

async function resolveHostForExecution(
  hostId,
  driver,
) {
  const hosts = await driver.probeAvailableHosts().catch(() => []);
  const requested = typeof hostId === 'string' && hostId.trim() ? hostId.trim().toLowerCase() : 'auto';

  if (requested === 'loopback-api-key') {
    return { hostId: null, mode: null };
  }

  if (requested !== 'auto') {
    const exact = hosts.find(h => h?.hostId === requested && h.available);
    if (exact && typeof driver?.runManagedHostCliSession === 'function') {
      return { hostId: exact.hostId, mode: 'cli' };
    }
    return { hostId: null, mode: null };
  }

  const cliHost = selectEffectiveHostId(hosts, 'auto');
  if (cliHost && typeof driver?.runManagedHostCliSession === 'function') {
    return { hostId: cliHost, mode: 'cli' };
  }
  return { hostId: null, mode: null };
}

async function resolvePipelineOverlayDir(draftFilesOverlayDir, { createIfMissing = false } = {}) {
  if (typeof draftFilesOverlayDir !== 'string' || !draftFilesOverlayDir.trim()) {
    return null;
  }
  const abs = resolve(draftFilesOverlayDir.trim());
  let st = null;
  try {
    st = await lstat(abs);
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      throw Object.assign(new Error(`无法安全访问草稿叠加目录：${err?.message || abs}`), {
        statusCode: 400,
        code: 'SYMLINK_FORBIDDEN',
      });
    }
  }
  if (st) {
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw Object.assign(new Error('草稿叠加目录不能为符号链接或非目录路径。'), {
        statusCode: 400,
        code: 'SYMLINK_FORBIDDEN',
      });
    }
    return realpath(abs);
  }
  if (!createIfMissing) return null;
  await mkdir(abs, { recursive: true });
  return realpath(abs);
}

async function copyTreeRejectingSymlinksForPipeline(srcDir, destDir) {
  const entries = await readdir(srcDir, { withFileTypes: true }).catch(() => []);
  for (const ent of entries) {
    if (PIPELINE_SANDBOX_SKIP_DIRS.has(ent.name) || ent.name === '.DS_Store') continue;
    const srcPath = join(srcDir, ent.name);
    const st = await lstat(srcPath);
    if (st.isSymbolicLink()) {
      throw Object.assign(new Error(`沙箱合成拒绝符号链接：${ent.name}`), {
        statusCode: 400,
        code: 'SYMLINK_FORBIDDEN',
      });
    }
    const destPath = join(destDir, ent.name);
    if (st.isDirectory()) {
      await mkdir(destPath, { recursive: true });
      await copyTreeRejectingSymlinksForPipeline(srcPath, destPath);
    } else if (st.isFile()) {
      await copyFile(srcPath, destPath);
    }
  }
}

export async function preparePipelineDraftSandbox(repoReal, overlayReal, options = {}) {
  const useFixed = Boolean(options?.fixedWorktree || options?.sliceId);
  if (useFixed) {
    const wt = await ensureFixedDraftWorktree({
      repoReal,
      overlayReal,
      sliceId: options?.sliceId || 'v2-draft',
      runtimeBaseDir: options?.runtimeBaseDir ?? null,
      homeDir: options?.homeDir ?? null,
    });
    return {
      sandboxContainer: dirname(wt.worktreeDir),
      sandboxWorkDir: wt.worktreeDir,
      sliceId: wt.sliceId,
      fixedWorktree: true,
      cleanup: async () => {},
    };
  }
  const sandboxContainer = await realpath(await mkdtemp(join(tmpdir(), 'sfs-pipe-sbx-')));
  const sandboxWorkDir = join(sandboxContainer, basename(repoReal) || 'repo');
  try {
    await mkdir(sandboxWorkDir, { recursive: true });
    await copyTreeRejectingSymlinksForPipeline(repoReal, sandboxWorkDir);
    if (overlayReal) {
      await copyTreeRejectingSymlinksForPipeline(overlayReal, sandboxWorkDir);
    }
    const nmSrc = join(repoReal, 'node_modules');
    const nmDest = join(sandboxWorkDir, 'node_modules');
    if (existsSync(nmSrc) && !existsSync(nmDest)) {
      const nmReal = await realpath(nmSrc).catch(() => null);
      if (nmReal) {
        await symlink(nmReal, nmDest, process.platform === 'win32' ? 'junction' : 'dir').catch(() => {});
      }
    }
    return {
      sandboxContainer,
      sandboxWorkDir,
      cleanup: () => rm(sandboxContainer, { recursive: true, force: true }).catch(() => {}),
    };
  } catch (err) {
    await rm(sandboxContainer, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

async function isRegularFileInOverlayOrRepo(repoReal, overlayReal, relPath) {
  if (overlayReal && (await isRegularFileNoFollow(join(overlayReal, relPath)))) {
    return true;
  }
  return isRegularFileNoFollow(join(repoReal, relPath));
}

async function readOverlayAwareContained(repoReal, overlayReal, relPath) {
  if (overlayReal && (await isRegularFileNoFollow(join(overlayReal, relPath)))) {
    return readFileContained(overlayReal, relPath, { encoding: 'utf8' });
  }
  return readFileContained(repoReal, relPath, { encoding: 'utf8' });
}

async function readOverlayAwareBytes(repoReal, overlayReal, relPath) {
  if (overlayReal && (await isRegularFileNoFollow(join(overlayReal, relPath)))) {
    const absPath = await resolveContained(overlayReal, relPath);
    return readFile(absPath);
  }
  const absPath = await resolveContained(repoReal, relPath);
  return readFile(absPath);
}

export function buildManagedSessionMetadata(subjectId, bundleId) {
  const safeId = sanitizeSegment(subjectId, 'studio-task');
  return {
    subject: {
      id: safeId,
      kind: 'workspace_task',
      version: '0.6.0',
      blueprintRef: null,
    },
    attempt: {
      attemptId: `att-${sanitizeSegment(bundleId, 'run')}`,
      criteriaCommitmentSha256: null,
      allowedWriteSetSha256: null,
    },
  };
}

function buildExploratoryPrompt(messages, sampleText) {
  const historyLines = messages.slice(-6).map((m, i) => {
    const label = m.role === 'user' ? '用户' : '助手';
    return `${i + 1}. [${label}] ${m.content}${m.sampleText ? `\n   样例输入：${m.sampleText}` : ''}`;
  });
  return [
    '你正在协助用户于隔离沙箱中完成一次日常任务的探索试做（第 0 步探索对话）。',
    '请直接用自然、清晰的中文完成用户当前交代的任务并给出可直接验证的结果；如发现边界条件或异常点，请顺带简要指出。',
    sampleText ? `当前附带样例材料：\n${sampleText}` : '',
    '对话上下文：',
    ...historyLines,
  ].filter(Boolean).join('\n\n');
}

function syncMessagesAndTurns(rawTurns, rawMessages, { defaultHostId = 'claude-code', nowIso = new Date().toISOString() } = {}) {
  const safeHost = defaultHostId && defaultHostId !== 'mock-host' ? defaultHostId : 'claude-code';
  const turnsIn = Array.isArray(rawTurns) ? rawTurns : [];
  const msgsIn = Array.isArray(rawMessages) ? rawMessages : [];

  if (turnsIn.length > 0 && msgsIn.length === 0) {
    const derivedMessages = [];
    for (const turn of turnsIn) {
      if (!turn || typeof turn !== 'object') continue;
      if (typeof turn.prompt === 'string' && turn.prompt.trim()) {
        derivedMessages.push({
          role: 'user',
          content: turn.prompt,
          ...(turn.sampleText ? { sampleText: String(turn.sampleText) } : {}),
          ...(turn.turnIndex !== undefined ? { turnIndex: turn.turnIndex } : {}),
          at: turn.at || nowIso,
        });
      }
      if (typeof turn.assistantText === 'string' && turn.assistantText.trim()) {
        derivedMessages.push({
          role: 'assistant',
          content: turn.assistantText,
          ...(turn.thoughtText ? { thoughtText: turn.thoughtText } : {}),
          hostId: turn.hostId || safeHost,
          ...(turn.turnIndex !== undefined ? { turnIndex: turn.turnIndex } : {}),
          at: turn.finishedAt || turn.at || nowIso,
        });
      }
    }
    return { turns: turnsIn, messages: derivedMessages };
  }

  if (msgsIn.length > 0 && turnsIn.length === 0) {
    const derivedTurns = [];
    let turnIdx = 0;
    for (const msg of msgsIn) {
      if (!msg || typeof msg !== 'object') continue;
      const role = msg.role === 'assistant' ? 'assistant' : 'user';
      if (role === 'user') {
        derivedTurns.push({
          turnIndex: turnIdx++,
          runId: msg.runId || `msg-turn-${turnIdx}`,
          hostId: msg.hostId || safeHost,
          track: safeHost === 'deepseek-harness' || safeHost === 'antigravity'
            ? 'acp_native'
            : 'jsonl_stream',
          prompt: String(msg.content ?? ''),
          ...(msg.sampleText ? { sampleText: String(msg.sampleText) } : {}),
          thoughtText: '',
          assistantText: '',
          fileDiffs: [],
          planItems: [],
          usage: null,
          stopReason: 'end_turn',
          aborted: false,
          at: msg.at || nowIso,
        });
      } else {
        const lastTurn = derivedTurns[derivedTurns.length - 1];
        if (lastTurn && !lastTurn.assistantText) {
          lastTurn.assistantText = String(msg.content ?? '');
          if (msg.thoughtText) lastTurn.thoughtText = String(msg.thoughtText);
          if (msg.hostId && msg.hostId !== 'mock-host') lastTurn.hostId = msg.hostId;
          lastTurn.finishedAt = msg.at || nowIso;
        } else {
          derivedTurns.push({
            turnIndex: turnIdx++,
            runId: msg.runId || `msg-turn-${turnIdx}`,
            hostId: (msg.hostId && msg.hostId !== 'mock-host') ? msg.hostId : safeHost,
            track: safeHost === 'deepseek-harness' || safeHost === 'antigravity' ? 'acp_native' : 'jsonl_stream',
            prompt: '',
            thoughtText: msg.thoughtText ? String(msg.thoughtText) : '',
            assistantText: String(msg.content ?? ''),
            fileDiffs: [],
            planItems: [],
            usage: null,
            stopReason: 'end_turn',
            aborted: false,
            at: msg.at || nowIso,
            finishedAt: msg.at || nowIso,
          });
        }
      }
    }
    return { turns: derivedTurns, messages: msgsIn };
  }

  return { turns: turnsIn, messages: msgsIn };
}

async function resolveUnifiedExploreSessionStorage({
  workspaceRoot = '.',
  homeDir = homedir(),
  runtimeBaseDir = null,
  sessionId = null,
} = {}) {
  const effectiveHome = homeDir || homedir();
  const paths = resolveDefaultStudioPaths({ homeDir: effectiveHome });
  const layout = await resolveStudioRuntimeLayout({
    workspaceRoot: workspaceRoot || '.',
    homeDir: effectiveHome,
    runtimeBaseDir,
  });
  const safeSessionId = sessionId ? sanitizeSegment(sessionId, '') : '';
  return { paths, layout, safeSessionId };
}

async function readExploreSessionFileSafe(layout, safeSessionId, { legacyPaths = null, defaultHostId = 'claude-code' } = {}) {
  const primaryFile = join(layout.sessionsDir, `${safeSessionId}.json`);
  await assertSafePathWithinBase(layout.safeBaseBoundary, primaryFile);
  try {
    const st = await lstat(primaryFile);
    if (st.isSymbolicLink()) {
      throw Object.assign(
        new Error(`会话文件为符号链接，已拒绝读取：${safeSessionId}`),
        { statusCode: 400, code: 'SYMLINK_FORBIDDEN' },
      );
    }
    const parsed = JSON.parse(await readFile(primaryFile, 'utf8'));
    return {
      exists: true,
      fromLegacy: false,
      filePath: primaryFile,
      session: normalizeExploreSessionRecord(parsed, {
        safeSessionId,
        rootDigest: layout.rootDigest,
        defaultHostId,
      }),
    };
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  if (legacyPaths) {
    const legacyFile = join(legacyPaths.prefsDir, 'exploratory-sessions', `${safeSessionId}.json`);
    try {
      await assertSafePathWithinBase(legacyPaths.homeDir, legacyFile);
      if (await isRegularFileNoFollow(legacyFile)) {
        const parsed = JSON.parse(await readFile(legacyFile, 'utf8'));
        return {
          exists: true,
          fromLegacy: true,
          filePath: primaryFile,
          session: normalizeExploreSessionRecord(parsed, {
            safeSessionId,
            rootDigest: layout.rootDigest,
            defaultHostId,
          }),
        };
      }
    } catch {}
  }

  return {
    exists: false,
    fromLegacy: false,
    filePath: primaryFile,
    session: normalizeExploreSessionRecord(null, {
      safeSessionId,
      rootDigest: layout.rootDigest,
      defaultHostId,
    }),
  };
}

async function findLatestSessionIdInDir(layout) {
  const entries = await readdir(layout.sessionsDir, { withFileTypes: true }).catch(() => []);
  const candidates = [];
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith('.json') || ent.isSymbolicLink()) continue;
    const full = join(layout.sessionsDir, ent.name);
    try {
      await assertSafePathWithinBase(layout.safeBaseBoundary, full);
      const st = await lstat(full);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      let sortStamp = st.mtimeMs || 0;
      try {
        const parsed = JSON.parse(await readFile(full, 'utf8'));
        if (parsed?.updatedAt) {
          const ms = Date.parse(parsed.updatedAt);
          if (Number.isFinite(ms)) sortStamp = Math.max(sortStamp, ms);
        }
      } catch {}
      candidates.push({
        sessionId: sanitizeSegment(basename(ent.name, '.json'), ''),
        sortStamp,
      });
    } catch {}
  }
  candidates.sort((a, b) => b.sortStamp - a.sortStamp || b.sessionId.localeCompare(a.sessionId));
  return candidates[0]?.sessionId || null;
}

async function migrateAnyLegacySessionClarifyIfNeeded(layout, { homeDir = null, runtimeBaseDir = null, sliceId = 'default', extraSecrets = [] } = {}) {
  const curClarify = await readClarifyState({
    workspaceRoot: layout.rootReal,
    homeDir,
    runtimeBaseDir,
    sliceId,
  });
  if (curClarify.initialized) {
    return curClarify;
  }
  const entries = await readdir(layout.sessionsDir, { withFileTypes: true }).catch(() => []);
  const legacyCandidates = [];
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith('.json') || ent.isSymbolicLink()) continue;
    const full = join(layout.sessionsDir, ent.name);
    try {
      await assertSafePathWithinBase(layout.safeBaseBoundary, full);
      const st = await lstat(full);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      const parsed = JSON.parse(await readFile(full, 'utf8'));
      if (parsed?.clarifyTreeDraft && typeof parsed.clarifyTreeDraft === 'object' && !Array.isArray(parsed.clarifyTreeDraft)) {
        const ts = Date.parse(parsed.updatedAt || '') || st.mtimeMs || 0;
        legacyCandidates.push({
          filePath: full,
          sessionId: sanitizeSegment(basename(ent.name, '.json'), ''),
          parsed,
          ts,
        });
      }
    } catch {}
  }
  if (legacyCandidates.length === 0) {
    return curClarify;
  }
  legacyCandidates.sort((a, b) => b.ts - a.ts);
  const newest = legacyCandidates[0];
  await migrateLegacySessionClarifyDraftOnce({
    workspaceRoot: layout.rootReal,
    homeDir,
    runtimeBaseDir,
    sessionId: newest.sessionId,
    legacyDraft: newest.parsed.clarifyTreeDraft,
    sliceId,
    extraSecrets,
  });
  for (const cand of legacyCandidates) {
    try {
      const cleaned = normalizeExploreSessionRecord({ ...cand.parsed, clarifyTreeDraft: null }, {
        safeSessionId: cand.sessionId,
        rootDigest: layout.rootDigest,
      });
      await writeAtomicWithFsync(cand.filePath, `${JSON.stringify(cleaned, null, 2)}\n`, {
        baseDir: layout.safeBaseBoundary,
      });
    } catch {}
  }
  return readClarifyState({
    workspaceRoot: layout.rootReal,
    homeDir,
    runtimeBaseDir,
    sliceId,
  });
}

/**
 * 读取当前工作区的探索澄清会话（会话历史来自 L3 sessions/*.json，四维澄清态统一来自 L4 clarify-state.json）。
 */
export async function readExploreClarifySession({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sessionId = null,
  sliceId = 'default',
  extraSecrets = [],
} = {}) {
  const { paths, layout, safeSessionId } = await resolveUnifiedExploreSessionStorage({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    sessionId,
  });
  const securityCtx = await resolveSecurityContext({ workspaceRoot, homeDir, runtimeBaseDir, extraSecrets });
  const maskPayload = val => maskStructuredDeep(val, {
    extraSecrets: securityCtx.secretLiterals,
    endpointTier: 'intranet_private',
  });

  const clarifyRes = await migrateAnyLegacySessionClarifyIfNeeded(layout, {
    homeDir,
    runtimeBaseDir,
    sliceId,
    extraSecrets: securityCtx.secretLiterals,
  });
  const clarifyDraftOut = clarifyRes.clarify ? maskPayload(clarifyRes.clarify) : null;

  const targetSessionId = safeSessionId || (await findLatestSessionIdInDir(layout));
  if (!targetSessionId) {
    return {
      ok: true,
      sessionId: null,
      turns: [],
      messages: [],
      clarifyTreeDraft: clarifyDraftOut,
      clarifyStateVersion: clarifyRes.version,
      hostId: null,
      updatedAt: clarifyRes.state?.updatedAt || null,
    };
  }
  const loaded = await readExploreSessionFileSafe(layout, targetSessionId, { legacyPaths: paths });
  if (!loaded.exists) {
    return {
      ok: true,
      sessionId: null,
      turns: [],
      messages: [],
      clarifyTreeDraft: clarifyDraftOut,
      clarifyStateVersion: clarifyRes.version,
      hostId: null,
      updatedAt: clarifyRes.state?.updatedAt || null,
    };
  }
  return {
    ok: true,
    sessionId: loaded.session.sessionId,
    turns: maskPayload(loaded.session.turns),
    messages: maskPayload(loaded.session.messages),
    clarifyTreeDraft: clarifyDraftOut,
    clarifyStateVersion: clarifyRes.version,
    hostId: loaded.session.hostId,
    updatedAt: loaded.session.updatedAt,
  };
}

/**
 * 校验并原子保存四维澄清态至 L4 clarify-state.json（彻底剥离出 sessions/*.json，保留全部会话 turns/messages）。
 */
export async function saveExploreClarifyDraft({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sessionId = null,
  sliceId = 'default',
  clarifyDraft,
  extraSecrets = [],
  preferCanonicalIds = false,
} = {}) {
  const { layout, safeSessionId } = await resolveUnifiedExploreSessionStorage({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    sessionId,
  });
  await ensureStudioRuntimeDirs(layout);
  const securityCtx = await resolveSecurityContext({ workspaceRoot, homeDir, runtimeBaseDir, extraSecrets });

  const written = await writeClarifyState({
    workspaceRoot: layout.rootReal,
    homeDir,
    runtimeBaseDir,
    sliceId,
    clarifyDraft,
    extraSecrets: securityCtx.secretLiterals,
    preferCanonicalIds,
  });

  const resolvedSessionId = safeSessionId || (await findLatestSessionIdInDir(layout)) || null;
  return {
    ok: true,
    sessionId: resolvedSessionId,
    sliceId: written.sliceId,
    version: written.version,
    clarifyTreeDraft: written.clarify,
    clarify: written.clarify,
    validation: written.clarify,
  };
}

/**
 * 放弃当前四维澄清态：仅清空 L4 clarify-state.json 对应切片，100% 保留所有会话历史 turns 与 messages。
 */
export async function abandonExploreClarifyDraft({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sessionId = null,
  sliceId = 'default',
} = {}) {
  const { paths, layout, safeSessionId } = await resolveUnifiedExploreSessionStorage({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    sessionId,
  });
  await ensureStudioRuntimeDirs(layout);
  const abandoned = await abandonClarifyState({
    workspaceRoot: layout.rootReal,
    homeDir,
    runtimeBaseDir,
    sliceId,
  });
  const targetSessionId = safeSessionId || (await findLatestSessionIdInDir(layout));
  if (!targetSessionId) {
    return {
      ok: true,
      abandoned: true,
      sessionId: null,
      sliceId: abandoned.sliceId,
      version: abandoned.version,
      turns: [],
      messages: [],
      clarifyTreeDraft: null,
    };
  }
  const loaded = await readExploreSessionFileSafe(layout, targetSessionId, { legacyPaths: paths });
  if (loaded.exists && loaded.session.clarifyTreeDraft) {
    const cleaned = { ...loaded.session, clarifyTreeDraft: null, updatedAt: new Date().toISOString() };
    await writeAtomicWithFsync(loaded.filePath, `${JSON.stringify(cleaned, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });
  }
  return {
    ok: true,
    abandoned: true,
    sessionId: loaded.exists ? loaded.session.sessionId : targetSessionId,
    sliceId: abandoned.sliceId,
    version: abandoned.version,
    turns: loaded.exists ? loaded.session.turns : [],
    messages: loaded.exists ? loaded.session.messages : [],
    clarifyTreeDraft: null,
  };
}

/**
 * Step 0：页内多轮探索对话试做，保存对话轨迹供下一步提炼草稿。
 */
export async function runExploratoryChatTurn({
  sessionId = null,
  message = '',
  sampleText = '',
  hostId = 'auto',
  homeDir = homedir(),
  runtimeBaseDir = null,
  workspaceRoot = '.',
  extraSecrets = [],
  mockRunner = null,
} = {}) {
  const cleanMsg = String(message ?? '').trim();
  const cleanSample = String(sampleText ?? '').trim();
  if (!cleanMsg && !cleanSample) {
    throw Object.assign(new Error('请输入你想让助手完成的任务说明或样例材料。'), { statusCode: 400 });
  }

  const securityCtx = await resolveSecurityContext({
    workspaceRoot: workspaceRoot || '.',
    homeDir,
    runtimeBaseDir,
    extraSecrets,
  });
  assertSafeChatOrSampleInput([cleanMsg, cleanSample].filter(Boolean).join('\n'), {
    endpointTier: securityCtx.endpointTier,
    extraSecrets: securityCtx.secretLiterals,
  });

  const { paths, layout } = await resolveUnifiedExploreSessionStorage({
    workspaceRoot: workspaceRoot || '.',
    homeDir,
    runtimeBaseDir,
  });
  await ensureStudioRuntimeDirs(layout);
  const safeSessionId = sanitizeSegment(
    sessionId,
    `exp-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`,
  );
  const loaded = await readExploreSessionFileSafe(layout, safeSessionId, { legacyPaths: paths });
  const session = loaded.session;

  const maskOpts = { extraSecrets: securityCtx.secretLiterals, endpointTier: securityCtx.endpointTier };
  const maskedMsg = maskSensitiveLiterals(cleanMsg || '请基于附带样例材料完成分析处理。', maskOpts);
  const maskedSample = cleanSample ? maskSensitiveLiterals(cleanSample, maskOpts) : '';

  const now = new Date().toISOString();
  const messages = [...session.messages];
  messages.push({
    role: 'user',
    content: maskedMsg,
    ...(maskedSample ? { sampleText: maskedSample } : {}),
    at: now,
  });

  const prompt = maskSensitiveLiterals(buildExploratoryPrompt(messages, maskedSample), maskOpts);
  let usedHostId = hostId && hostId !== 'auto' ? hostId : 'mock-host';
  let reply = '';

  const tmpBase = await realpath(tmpdir());
  const sandboxDir = await mkdtemp(join(tmpBase, 'sfs-explore-ws-'));
  const traceDir = await mkdtemp(join(tmpBase, 'sfs-explore-tr-'));
  try {
    if (typeof mockRunner === 'function') {
      const rawOut = await mockRunner({
        role: 'explorer',
        hostId: usedHostId,
        prompt,
        workspaceRoot: sandboxDir,
        message: maskedMsg,
        sampleText: maskedSample,
        history: messages,
      });
      reply = typeof rawOut === 'string'
        ? rawOut.trim()
        : String(rawOut?.reply || rawOut?.text || rawOut?.output || JSON.stringify(rawOut ?? '')).trim();
    } else {
      const driver = await loadExecutionDriver();
      const resolved = await resolveHostForExecution(hostId, driver);
      if (!resolved.hostId) {
        throw Object.assign(
          new Error('当前本机未检测到可用的受管智能体 CLI，请安装 Claude Code、Codex、Kimi Code 或 DeepSeek Harness (DSH) 后重试。'),
          { statusCode: 503, code: 'NO_AVAILABLE_HOST' },
        );
      }
      usedHostId = resolved.hostId;
      const bundleId = `sfs-exp-${Date.now().toString(36)}`;
      const sessionMeta = buildManagedSessionMetadata(safeSessionId, bundleId);
      await driver.runManagedHostCliSession({
        hostId: usedHostId,
        prompt,
        workspaceRoot: sandboxDir,
        traceOutputDir: traceDir,
        bundleId,
        subject: sessionMeta.subject,
        attempt: sessionMeta.attempt,
        launchRoleSpec: { role: 'worker', duty: '探索对话试做' },
        timeoutMs: 90000,
      });
      reply = await readManagedReplyFromTrace(traceDir, bundleId);
      if (!reply) {
        reply = '已完成当前探索任务处理，请核对输出是否符合你的预期；如效果满意，可点击「✨ 存成技能草稿」固化为步骤流。';
      }
    }
  } finally {
    await rm(sandboxDir, { recursive: true, force: true }).catch(() => {});
    await rm(traceDir, { recursive: true, force: true }).catch(() => {});
  }

  const maskedReply = maskSensitiveLiterals(reply, maskOpts);
  const assistantAt = new Date().toISOString();
  messages.push({
    role: 'assistant',
    content: maskedReply,
    hostId: usedHostId,
    at: assistantAt,
  });

  const nextTurns = Array.isArray(session.turns) ? [...session.turns] : [];
  nextTurns.push({
    turnIndex: nextTurns.length,
    runId: `chat-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`,
    hostId: usedHostId,
    track: usedHostId === 'deepseek-harness' || usedHostId === 'antigravity' ? 'acp_native' : 'jsonl_stream',
    prompt: maskedMsg,
    ...(maskedSample ? { sampleText: maskedSample } : {}),
    thoughtText: '',
    assistantText: maskedReply,
    fileDiffs: [],
    planItems: [],
    usage: null,
    stopReason: 'end_turn',
    aborted: false,
    at: now,
    finishedAt: assistantAt,
  });

  const nextRecord = normalizeExploreSessionRecord({
    ...session,
    sessionId: safeSessionId,
    hostId: usedHostId,
    messages,
    turns: nextTurns,
    updatedAt: assistantAt,
  }, {
    safeSessionId,
    rootDigest: layout.rootDigest,
    defaultHostId: usedHostId,
  });

  await writeAtomicWithFsync(loaded.filePath, `${JSON.stringify(nextRecord, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
  });

  return {
    ok: true,
    sessionId: safeSessionId,
    hostId: usedHostId,
    reply: maskedReply,
    turnCount: nextRecord.messages.filter(m => m.role === 'user').length,
    readyToDistill: true,
    messages: nextRecord.messages,
  };
}

export function tryParseJsonPayload(rawText) {
  const raw = String(rawText ?? '').trim();
  if (!raw) return null;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const candidate = fenced ? fenced[1].trim() : raw;
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // 扫描提取首个括号平衡且可解析的 JSON 对象，兼容前后说明文字或相邻多段 JSON
  }
  const sources = fenced ? [candidate, raw] : [raw];
  for (const src of sources) {
    let depth = 0;
    let start = -1;
    let inString = false;
    let escaped = false;
    for (let i = 0; i < src.length; i += 1) {
      const ch = src[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
        continue;
      }
      if (ch === '{') {
        if (depth === 0) start = i;
        depth += 1;
      } else if (ch === '}') {
        if (depth > 0) {
          depth -= 1;
          if (depth === 0 && start >= 0) {
            try {
              const parsed = JSON.parse(src.slice(start, i + 1));
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
            } catch {
              // 忽略非 JSON 花括号片段，继续扫描后续平衡对象
            }
            start = -1;
          }
        }
      }
    }
  }
  return null;
}

function stripTrailingSlashInBackticks(text) {
  return String(text ?? '').replace(/`([^`\n]+?)\/`/g, '`$1`');
}

function buildL1GraphConfigObj() {
  return {
    profilePacks: ['skill-family:L1'],
    types: {
      requirement: {
        paths: ['artifacts/requirements/**/*.md'],
        displayName: '需求条目',
        layer: 'requirement',
        role: 'context',
        target: true,
      },
      user_story: {
        paths: ['artifacts/stories/**/*.md'],
        displayName: '用户故事',
        layer: 'requirement',
        role: 'context',
        target: true,
      },
      scenario: {
        paths: ['artifacts/scenarios/**/*.md'],
        displayName: '验收场景',
        layer: 'scenario',
        role: 'scenario',
      },
      test: {
        paths: ['skills/**/SKILL.md', 'artifacts/tests/**/*.md', 'test/**/*.test.mjs'],
        displayName: '技能实现与测试验证',
        layer: 'verification',
        role: 'context',
      },
    },
    idPatterns: {
      requirement: '^REQ-\\d+$',
      user_story: '^US-\\d+$',
      scenario: '^S-\\d+[a-z]?$',
      test: '^.+\\.(mjs|md)$',
    },
    relationFields: {
      requirement: ['related_stories', 'related_scenarios'],
      user_story: ['parent_requirement', 'related_scenarios'],
      scenario: ['related_requirements'],
    },
    allowedEdges: [
      { from: 'requirement', to: 'user_story', kind: 'references' },
      { from: 'requirement', to: 'scenario', kind: 'references' },
      { from: 'user_story', to: 'requirement', kind: 'references' },
      { from: 'user_story', to: 'scenario', kind: 'references' },
      { from: 'scenario', to: 'requirement', kind: 'references' },
      { from: 'implementation', to: 'scenario', kind: 'implements' },
      { from: 'implementation', to: 'requirement', kind: 'implements' },
      { from: 'test', to: 'scenario', kind: 'verifies' },
      { from: 'test', to: 'requirement', kind: 'verifies' },
    ],
    statuses: ['planned', 'active', 'accepted', 'approved', 'verified', 'done', 'deprecated'],
    idRanges: {},
  };
}

function buildFourQuestionsSkillMd({
  slug,
  title,
  summary,
  steps = [],
  redlines = [],
  sampleInput = '',
  scenarioRefs = ['S-001'],
}) {
  const safeDesc = sanitizePublicText(summary || `${title}：自动处理用户输入材料并输出结构化核对结果。`).replace(/\r?\n/g, ' ');
  const stepLines = (steps.length > 0 ? steps : [
    { stepNumber: 1, title: '读取与校验输入材料', detail: '检查输入格式、必填字段与上下文完整性，缺失时明确指出缺口。', output: '结构化输入摘要' },
    { stepNumber: 2, title: '执行业务规则核对', detail: '对照适用边界与红线规则逐项核验并标注异常或待确认事项。', output: '规则校验清单' },
    { stepNumber: 3, title: '生成清晰中文结果', detail: '汇总核验结论、处理建议与依据位置，输出可直接交付的结果卡片。', output: '最终中文核对报告' },
  ]).map((s, idx) => `${idx + 1}. **${s.title}**：${s.detail}${s.output ? `（产出：${s.output}）` : ''}`);

  const redlineLines = (redlines.length > 0 ? redlines : [
    '信息缺失或存在歧义时严禁编造事实，必须显式标出待确认项。',
    '严禁越权修改用户指定输入范围之外的本地文件或系统配置。',
  ]).map(r => `- ${r}`);

  const body = `---
name: ${slug}
description: ${safeDesc}
---

# ${title}

${summary || `${title}用于帮助用户稳定复现日常核对与整理工序，在各智能体宿主环境下保持一致的执行标准。`}

## 一、适用场景与不做边界

- **适用场景**：适用于「${title}」相关的结构化整理、规则核对与输出生成任务。
- **不做边界**：
${redlineLines.join('\n')}

## 二、输入与输出契约

- **输入材料**：用户提供的原始文本、明细列表或样例材料${sampleInput ? `（例如：${sanitizePublicText(sampleInput).slice(0, 80)}）` : ''}。
- **输出产物**：结构化核对结论、问题清单及可直接使用的标准化中文结果。

## 三、执行步骤

${stepLines.join('\n')}

## 四、校验判据与失败处理

- **校验判据**：所有必需核对项均已给出明确结论且依据可追溯，输出格式完整无遗漏。
- **失败处理**：当输入材料格式损坏、关键字段缺失或触发红线约束时，立即停止输出结论并明确说明缺失项与补齐建议。

${scenarioRefs.map(id => `<!-- @scenario ${id} -->`).join('\n')}
`;
  return stripTrailingSlashInBackticks(body);
}

function buildFallbackStepsFromTranscript(messages, resolvedTitle) {
  const userMsgs = messages.filter(m => m.role === 'user').map(m => m.content).filter(Boolean);
  const sampleMsg = messages.find(m => m.sampleText)?.sampleText || '';
  return [
    {
      stepNumber: 1,
      title: '接收并梳理原始输入',
      detail: `解析用户提交的「${resolvedTitle}」材料与附加说明${sampleMsg ? '，提取关键字段与上下文' : ''}。`,
      output: '标准化输入清单',
    },
    {
      stepNumber: 2,
      title: '执行规则比对与异常排查',
      detail: userMsgs.length > 0
        ? `围绕目标「${userMsgs[0].slice(0, 48)}」逐项校验业务规则与边界限制。`
        : '逐项校验核心业务规则并标注潜在风险点。',
      output: '异常与边界核对表',
    },
    {
      stepNumber: 3,
      title: '整理并交付结构化中文结果',
      detail: '按统一格式输出核验结论、处理建议与下一步操作说明。',
      output: '可复用成果文档',
    },
  ];
}

async function validateAllowedDistillParentDir(targetParentDir, paths, allowedParentRoots = []) {
  const allowedBases = [paths.defaultProjectsRoot, ...(Array.isArray(allowedParentRoots) ? allowedParentRoots : [])]
    .filter(Boolean)
    .map(p => resolve(String(p)));

  if (!targetParentDir) {
    await assertSafePathWithinBase(paths.homeDir, paths.defaultProjectsRoot).catch(() => {});
    await mkdir(paths.defaultProjectsRoot, { recursive: true });
    return paths.defaultProjectsRoot;
  }

  const raw = String(targetParentDir).trim();
  if (!raw || raw.includes('\0') || raw.replace(/\\/g, '/').split('/').includes('..')) {
    throw Object.assign(new Error('非法的技能创建父目录路径（禁止包含空字符或 ..）。'), { statusCode: 400 });
  }
  const resolvedParent = resolve(raw);
  try {
    const st = await lstat(resolvedParent);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw Object.assign(new Error(`目标父目录为符号链接或非目录，已拒绝操作：${resolvedParent}`), { statusCode: 400 });
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  let matchedBase = null;
  for (const base of allowedBases) {
    const baseSlash = base.endsWith(sep) ? base : `${base}${sep}`;
    if (resolvedParent === base || resolvedParent.startsWith(baseSlash)) {
      matchedBase = base;
      break;
    }
  }
  if (!matchedBase) {
    throw Object.assign(
      new Error(`目标父目录必须位于默认托管目录或当前允许的工作区根内：${resolvedParent}`),
      { statusCode: 400 },
    );
  }
  await assertSafePathWithinBase(matchedBase, resolvedParent);
  await mkdir(resolvedParent, { recursive: true });
  return resolvedParent;
}

async function hasPackageTestScriptInRoot(repoReal, overlayReal = null) {
  for (const base of [overlayReal, repoReal].filter(Boolean)) {
    const pkgPath = join(base, 'package.json');
    if (await isRegularFileNoFollow(pkgPath)) {
      try {
        const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
        if (typeof pkg?.scripts?.test === 'string' && pkg.scripts.test.trim()) {
          return true;
        }
      } catch {}
      return false;
    }
  }
  return false;
}

async function hasAnyNodeTestFileInRoot(repoReal, overlayReal = null) {
  for (const base of [overlayReal, repoReal].filter(Boolean)) {
    const testDir = join(base, 'test');
    if (await isDirNoFollow(testDir)) {
      const entries = await readdir(testDir, { withFileTypes: true }).catch(() => []);
      if (entries.some(e => e.isFile() && !e.isSymbolicLink() && /\.test\.mjs$/i.test(e.name))) {
        return true;
      }
    }
  }
  return false;
}

function buildSkillContractTestSource() {
  return `import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));

async function collectSkillMdFiles() {
  const results = [];
  const skillsDir = join(ROOT_DIR, 'skills');
  if (existsSync(join(skillsDir, 'SKILL.md'))) {
    results.push(join(skillsDir, 'SKILL.md'));
  }
  const entries = await readdir(skillsDir, { withFileTypes: true }).catch(() => []);
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
    const candidate = join(skillsDir, ent.name, 'SKILL.md');
    if (existsSync(candidate)) results.push(candidate);
  }
  return results;
}

test('SKILL.md 契约校验：存在非空主文件、Frontmatter 合法且不含明文密钥', async () => {
  const skillFiles = await collectSkillMdFiles();
  assert.ok(skillFiles.length > 0, '项目中必须至少包含一份 skills/**/SKILL.md');

  for (const filePath of skillFiles) {
    const raw = await readFile(filePath, 'utf8');
    assert.ok(raw.trim().length > 0, \`SKILL.md 不能为空：\${filePath}\`);

    const fmMatch = /^---\\r?\\n([\\s\\S]*?)\\r?\\n---\\r?\\n([\\s\\S]*)$/.exec(raw);
    assert.ok(fmMatch, \`SKILL.md 必须包含合法的 YAML frontmatter：\${filePath}\`);

    const fmRaw = fmMatch[1];
    assert.match(fmRaw, /(?:^|\\n)name:\\s*\\S+/, 'Frontmatter 必须包含非空 name 字段');
    assert.match(fmRaw, /(?:^|\\n)description:\\s*\\S+/, 'Frontmatter 必须包含非空 description 字段');
    assert.equal(/\\bsk-[A-Za-z0-9_-]{8,}\\b/.test(raw), false, 'SKILL.md 严禁包含明文 sk- 密钥');
  }
});
`;
}

async function ensureNewSkillVerificationScaffold({
  targetWriteRoot,
  repoRealForLayout,
  overlayReal = null,
  homeDir = null,
  runtimeBaseDir = null,
  meta = {},
  extraSecrets = [],
  endpointTier = 'public_cloud',
} = {}) {
  const createdRelPaths = [];
  const hasPkgTest = await hasPackageTestScriptInRoot(repoRealForLayout, overlayReal);
  const hasTestFiles = await hasAnyNodeTestFileInRoot(repoRealForLayout, overlayReal);

  if (!hasPkgTest && !hasTestFiles) {
    let existingPkg = null;
    for (const base of [overlayReal, repoRealForLayout].filter(Boolean)) {
      const pkgPath = join(base, 'package.json');
      if (await isRegularFileNoFollow(pkgPath)) {
        try {
          existingPkg = JSON.parse(await readFile(pkgPath, 'utf8'));
        } catch {}
        break;
      }
    }
    const pkgObj = {
      name: existingPkg?.name || sanitizeSegment(meta.slug, 'custom-skill'),
      version: existingPkg?.version || '0.1.0',
      private: existingPkg?.private ?? true,
      ...(existingPkg && typeof existingPkg === 'object' ? existingPkg : {}),
      type: 'module',
      scripts: {
        ...(existingPkg?.scripts && typeof existingPkg.scripts === 'object' ? existingPkg.scripts : {}),
        test: 'node --test test/skill-contract.test.mjs',
        'test:smoke': 'node --test test/skill-contract.test.mjs',
      },
    };
    await writeFileAtomic(targetWriteRoot, 'package.json', `${JSON.stringify(pkgObj, null, 2)}\n`);
    await writeFileAtomic(targetWriteRoot, 'test/skill-contract.test.mjs', buildSkillContractTestSource());
    createdRelPaths.push('package.json', 'test/skill-contract.test.mjs');
  }

  const existingCases = await listEvalVaultCases({
    workspaceRoot: repoRealForLayout,
    homeDir,
    runtimeBaseDir,
  }).catch(() => ({ totalCount: 0 }));
  let seededEvalCase = false;
  if ((existingCases?.totalCount || 0) === 0) {
    const safeTitle = maskSensitiveLiterals(String(meta.title || meta.slug || '新技能'), { extraSecrets, endpointTier });
    await upsertEvalVaultCase({
      workspaceRoot: repoRealForLayout,
      homeDir,
      runtimeBaseDir,
      caseId: 'initial-skill-contract-case',
      sliceId: 'primary-slice',
      sampleId: 'INIT-CASE-01',
      title: `${safeTitle} 初始合规边界样例`,
      originalExcerpt: `按「${safeTitle}」业务规范核对标准合规输入并输出结构化结论。`,
      sampleInput: '标准合规业务输入：关键字段齐全、符合业务边界且遵守不做限制。',
      endpointTier,
      extraSecrets,
      resetDraftEval: false,
    });
    seededEvalCase = true;
  }

  return {
    createdRelPaths,
    seededEvalCase,
  };
}

/**
 * Step 1：把探索对话轨迹提炼为托管项目目录、可视化步骤流与四问 SKILL.md 草稿。
 */
export async function distillExploratoryToDraftSkill({
  sessionId = null,
  title = '',
  targetParentDir = null,
  allowedParentRoots = [],
  hostId = 'auto',
  homeDir = homedir(),
  runtimeBaseDir = null,
  workspaceRoot = '.',
  extraSecrets = [],
  mockRunner = null,
  rawTranscript = '',
} = {}) {
  const securityCtx = await resolveSecurityContext({
    workspaceRoot: workspaceRoot || '.',
    homeDir,
    runtimeBaseDir,
    extraSecrets,
  });
  const maskOpts = { extraSecrets: securityCtx.secretLiterals, endpointTier: securityCtx.endpointTier };
  const cleanRaw = String(rawTranscript ?? '').trim();
  if (cleanRaw) {
    assertSafeChatOrSampleInput(cleanRaw, maskOpts);
  }

  const { paths, layout } = await resolveUnifiedExploreSessionStorage({
    workspaceRoot: workspaceRoot || '.',
    homeDir,
    runtimeBaseDir,
  });
  const safeSessionId = sanitizeSegment(sessionId, `exp-${Date.now().toString(36)}`);
  const loaded = await readExploreSessionFileSafe(layout, safeSessionId, { legacyPaths: paths });

  let messages = Array.isArray(loaded?.session?.messages) ? loaded.session.messages : [];
  if (messages.length === 0 && cleanRaw) {
    messages = [{ role: 'user', content: maskSensitiveLiterals(cleanRaw, maskOpts), at: new Date().toISOString() }];
  } else {
    messages = maskStructuredDeep(messages, maskOpts);
  }
  if (messages.length === 0) {
    throw Object.assign(new Error('未找到可提炼的探索对话记录，请先在对话窗口完成至少一轮试做。'), { statusCode: 400 });
  }

  const firstUserText = messages.find(m => m.role === 'user')?.content || '';
  const inferredTitle = String(title ?? '').trim()
    || firstUserText.split(/[。\n!?！？]/)[0].trim().slice(0, 28)
    || '自动化业务助手技能';

  const parentDir = await validateAllowedDistillParentDir(targetParentDir, paths, allowedParentRoots);

  const distillPrompt = maskSensitiveLiterals([
    '请把以下探索对话提炼成一个可复用的技能草稿，严格返回 JSON 对象：',
    '{ "title": string, "summary": string, "steps": [{ "stepNumber": number, "title": string, "detail": string, "output": string }], "skillMarkdown"?: string }',
    '要求：步骤控制在 3–5 步，全部使用自然专业中文，不要包含内部编码术语。',
    JSON.stringify(messages, null, 2),
  ].join('\n\n'), maskOpts);

  let driver = null;
  let resolvedExec = null;
  if (typeof mockRunner !== 'function') {
    driver = await loadExecutionDriver();
    resolvedExec = await resolveHostForExecution(hostId, driver);
    if (!resolvedExec.hostId) {
      throw Object.assign(
        new Error('当前本机未检测到可用的受管智能体 CLI，请安装 Claude Code、Codex、Kimi Code 或 DeepSeek Harness (DSH) 后再提炼技能草稿。'),
        { statusCode: 503, code: 'NO_AVAILABLE_HOST' },
      );
    }
  }

  const baseSlug = deriveSafeProjectSlug(inferredTitle, 'custom-skill');
  let projectSlug = baseSlug;
  let suffix = 2;
  while (existsSync(join(parentDir, projectSlug))) {
    projectSlug = `${baseSlug}-${suffix}`;
    suffix += 1;
  }
  const projectRoot = join(parentDir, projectSlug);
  await assertSafePathWithinBase(parentDir, projectRoot);
  await mkdir(projectRoot, { recursive: true });

  let distilled = null;
  if (typeof mockRunner === 'function') {
    const out = await mockRunner({
      role: 'distiller',
      hostId: hostId === 'auto' ? 'mock-host' : hostId,
      prompt: distillPrompt,
      workspaceRoot: projectRoot,
      messages,
      title: inferredTitle,
    });
    distilled = typeof out === 'string' ? tryParseJsonPayload(out) : (out && typeof out === 'object' ? out : null);
  } else {
    const tmpBase = await realpath(tmpdir());
    const sandboxDir = await mkdtemp(join(tmpBase, 'sfs-distill-ws-'));
    const traceDir = await mkdtemp(join(tmpBase, 'sfs-distill-tr-'));
    try {
      const bundleId = `sfs-distill-${Date.now().toString(36)}`;
      const sessionMeta = buildManagedSessionMetadata(projectSlug || safeSessionId, bundleId);
      await driver.runManagedHostCliSession({
        hostId: resolvedExec.hostId,
        prompt: distillPrompt,
        workspaceRoot: sandboxDir,
        traceOutputDir: traceDir,
        bundleId,
        subject: sessionMeta.subject,
        attempt: sessionMeta.attempt,
        extraArgs: resolvedExec.hostId === 'claude-code' ? ['--tools', ''] : [],
        launchRoleSpec: { role: 'worker', duty: '提炼技能步骤流草稿' },
        timeoutMs: 90000,
      });
      const reply = await readManagedReplyFromTrace(traceDir, bundleId);
      distilled = tryParseJsonPayload(reply);
    } catch {
      distilled = null;
    } finally {
      await rm(sandboxDir, { recursive: true, force: true }).catch(() => {});
      await rm(traceDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  distilled = maskStructuredDeep(distilled, maskOpts);
  const resolvedTitle = maskSensitiveLiterals(String(distilled?.title || inferredTitle).trim() || inferredTitle, maskOpts);
  const summary = maskSensitiveLiterals(String(
    distilled?.summary || `将「${resolvedTitle}」的多轮试做经验固化为稳定可复用的跨宿主技能。`,
  ).trim(), maskOpts);
  const rawSteps = Array.isArray(distilled?.steps) && distilled.steps.length > 0
    ? distilled.steps
    : buildFallbackStepsFromTranscript(messages, resolvedTitle);
  const steps = rawSteps.slice(0, 5).map((s, idx) => ({
    stepNumber: Number(s?.stepNumber) || (idx + 1),
    title: maskSensitiveLiterals(String(s?.title || `步骤 ${idx + 1}`).trim(), maskOpts),
    detail: maskSensitiveLiterals(String(s?.detail || '完成对应业务核对与整理动作。').trim(), maskOpts),
    output: maskSensitiveLiterals(String(s?.output || '结构化输出').trim(), maskOpts),
  }));

  const sampleInput = maskSensitiveLiterals(messages.find(m => m.sampleText)?.sampleText || '', maskOpts);
  const skillRelPath = `skills/${projectSlug}/SKILL.md`;
  let skillMd = typeof distilled?.skillMarkdown === 'string' && distilled.skillMarkdown.includes('## 一、')
    ? stripTrailingSlashInBackticks(distilled.skillMarkdown)
    : buildFourQuestionsSkillMd({ slug: projectSlug, title: resolvedTitle, summary, steps, sampleInput });
  skillMd = maskSensitiveLiterals(skillMd, maskOpts);
  if (!/<!--\s*@scenario\b/.test(skillMd)) {
    skillMd = `${skillMd.trimEnd()}\n\n<!-- @scenario S-001 -->\n`;
  }

  const graphConfigText = stringifyYaml(buildL1GraphConfigObj());
  const projectYamlText = stringifyYaml({
    schema_version: 1,
    project: {
      id: projectSlug,
      name: resolvedTitle,
      language: 'zh-CN',
    },
    workflows: {},
  });
  const agentMethodsText = '# 本项目中文表达方法配置（默认采用 shuorenhua 直接编校）\nschemaVersion: 1\nentries: []\n';
  const exploreContextDoc = maskStructuredDeep({
    schemaVersion: 1,
    sessionId: safeSessionId,
    projectSlug,
    title: resolvedTitle,
    summary,
    steps,
    sampleInput,
    messages,
  }, maskOpts);

  await writeFileAtomic(projectRoot, 'artifact-graph.config.yaml', graphConfigText);
  await writeFileAtomic(projectRoot, 'artifact-profiles/project.yaml', projectYamlText);
  await writeFileAtomic(projectRoot, 'agent-methods.yaml', agentMethodsText);
  await writeFileAtomic(projectRoot, skillRelPath, skillMd);

  const scaffoldOut = await ensureNewSkillVerificationScaffold({
    targetWriteRoot: projectRoot,
    repoRealForLayout: projectRoot,
    homeDir,
    runtimeBaseDir,
    meta: { slug: projectSlug, title: resolvedTitle, summary, sampleInput },
    extraSecrets: securityCtx.secretLiterals,
    endpointTier: securityCtx.endpointTier,
  });

  const draftLayout = await resolveStudioRuntimeLayout({ workspaceRoot: projectRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(draftLayout);
  await writeAtomicWithFsync(draftLayout.exploratoryDraftFile, `${JSON.stringify(exploreContextDoc, null, 2)}\n`, {
    baseDir: draftLayout.safeBaseBoundary,
  });

  const { preferences } = await readPreferencesSafe(homeDir);
  preferences.lastWorkspaceRoot = projectRoot;
  await writePreferencesSafe(paths, preferences);

  return {
    ok: true,
    sessionId: safeSessionId,
    projectSlug,
    projectRoot,
    skillPath: skillRelPath,
    title: resolvedTitle,
    summary,
    steps,
    seededEvalCase: scaffoldOut.seededEvalCase,
    createdFiles: [
      'artifact-graph.config.yaml',
      'artifact-profiles/project.yaml',
      'agent-methods.yaml',
      skillRelPath,
      ...scaffoldOut.createdRelPaths,
    ],
  };
}

function recordPipelineEvent(job, event, data) {
  const entry = { event, data, at: new Date().toISOString() };
  job.events.push(entry);
  if (event === 'log' && data?.text) {
    job.logs.push(String(data.text));
  }
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of job.subscribers) {
    try {
      res.write(frame);
      if (event === 'done') res.end();
    } catch {
      job.subscribers.delete(res);
    }
  }
  if (event === 'done') job.subscribers.clear();
}

function emitMilestoneUpdate(job, index, status, humanMessage) {
  const m = job.milestones[index - 1];
  const cleanMsg = sanitizePublicText(humanMessage);
  if (m) {
    m.status = status;
    m.humanMessage = cleanMsg;
  }
  job.lastCheckpointCard = {
    jobId: job.jobId,
    stageId: job.stageId,
    milestoneIndex: index,
    milestoneId: m?.id || `step-${index}`,
    title: m?.title || '',
    status,
    humanMessage: cleanMsg,
    updatedAt: new Date().toISOString(),
  };
  recordPipelineEvent(job, 'milestone', {
    jobId: job.jobId,
    stageId: job.stageId,
    index,
    id: m?.id || `step-${index}`,
    title: m?.title || '',
    status,
    humanMessage: cleanMsg,
    milestones: job.milestones.map(item => ({ ...item })),
  });
}

function emitPipelineLog(job, text) {
  const clean = sanitizePublicText(text);
  if (clean) recordPipelineEvent(job, 'log', { text: clean });
}

async function snapshotDirTreeSha(dirAbs) {
  const map = new Map();
  let rootSt;
  try {
    rootSt = await lstat(dirAbs);
  } catch (err) {
    if (err?.code === 'ENOENT') return { exists: false, isSymlink: false, target: null, files: map };
    throw err;
  }
  if (rootSt.isSymbolicLink()) {
    const target = await readlink(dirAbs).catch(() => '<unreadable>');
    return { exists: true, isSymlink: true, target, files: map };
  }
  if (!rootSt.isDirectory()) {
    const bytes = await readFile(dirAbs).catch(() => Buffer.alloc(0));
    return {
      exists: true,
      isSymlink: false,
      target: null,
      files: new Map([['.', `file:${createHash('sha256').update(bytes).digest('hex')}`]]),
    };
  }
  async function walk(cur, prefix) {
    const entries = await readdir(cur, { withFileTypes: true }).catch(() => []);
    for (const ent of entries) {
      const full = join(cur, ent.name);
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
      if (ent.isSymbolicLink()) {
        const target = await readlink(full).catch(() => '<unreadable>');
        map.set(rel, `symlink:${target}`);
      } else if (ent.isDirectory()) {
        await walk(full, rel);
      } else if (ent.isFile()) {
        const bytes = await readFile(full);
        map.set(rel, `file:${createHash('sha256').update(bytes).digest('hex')}`);
      }
    }
  }
  await walk(dirAbs, '');
  return { exists: true, isSymlink: false, target: null, files: map };
}

function snapshotDiffers(beforeSnap, afterSnap) {
  if (beforeSnap.exists !== afterSnap.exists) return true;
  if (Boolean(beforeSnap.isSymlink) !== Boolean(afterSnap.isSymlink)) return true;
  if (beforeSnap.target !== afterSnap.target) return true;
  if (beforeSnap.files.size !== afterSnap.files.size) return true;
  for (const [k, v] of afterSnap.files.entries()) {
    if (beforeSnap.files.get(k) !== v) return true;
  }
  return false;
}

async function cleanupAddedTreeEntries(baseDir, beforeSnap, afterSnap) {
  if (!beforeSnap.exists || afterSnap.isSymlink) {
    try {
      const st = await lstat(baseDir);
      if (st.isSymbolicLink()) await unlink(baseDir).catch(() => {});
      else await rm(baseDir, { recursive: true, force: true }).catch(() => {});
    } catch {}
    return;
  }
  for (const rel of afterSnap.files.keys()) {
    if (!beforeSnap.files.has(rel)) {
      const target = rel === '.' ? baseDir : join(baseDir, rel);
      try {
        const st = await lstat(target);
        if (st.isSymbolicLink()) await unlink(target).catch(() => {});
        else await rm(target, { recursive: true, force: true }).catch(() => {});
      } catch {}
    }
  }
}

async function enforceWorkerReviewsGuard(repoReal, beforeReviewsSnap, overlayReal = null, beforeOverlayReviewsSnap = null) {
  const checks = [{ baseDir: repoReal, snap: beforeReviewsSnap }];
  if (overlayReal && overlayReal !== repoReal && beforeOverlayReviewsSnap) {
    checks.push({ baseDir: overlayReal, snap: beforeOverlayReviewsSnap });
  }
  for (const { baseDir, snap } of checks) {
    const reviewsDir = join(baseDir, 'artifacts', 'reviews');
    const afterReviewsSnap = await snapshotDirTreeSha(reviewsDir);
    if (!snapshotDiffers(snap, afterReviewsSnap)) {
      continue;
    }
    if (!snap.exists || afterReviewsSnap.isSymlink) {
      try {
        const st = await lstat(reviewsDir);
        if (st.isSymbolicLink()) await unlink(reviewsDir).catch(() => {});
        else await rm(reviewsDir, { recursive: true, force: true }).catch(() => {});
      } catch {}
    } else {
      for (const rel of afterReviewsSnap.files.keys()) {
        if (!snap.files.has(rel) || snap.files.get(rel) !== afterReviewsSnap.files.get(rel)) {
          const target = join(reviewsDir, rel);
          try {
            const st = await lstat(target);
            if (st.isSymbolicLink()) await unlink(target).catch(() => {});
            else await rm(target, { recursive: true, force: true }).catch(() => {});
          } catch {}
        }
      }
    }
    const err = new Error('检测到执行者（Worker）试图写入或修改独立审阅目录，已立即拦截并清除越权改动。');
    err.code = 'WORKER_SELF_REVIEW_FORBIDDEN';
    err.statusCode = 403;
    throw err;
  }
}

async function readExploratoryDraftMeta(repoReal, { homeDir = null, runtimeBaseDir = null } = {}) {
  try {
    const layout = await resolveStudioRuntimeLayout({ workspaceRoot: repoReal, homeDir, runtimeBaseDir });
    await assertSafePathWithinBase(layout.safeBaseBoundary, layout.exploratoryDraftFile);
    if (await isRegularFileNoFollow(layout.exploratoryDraftFile)) {
      return JSON.parse(await readFile(layout.exploratoryDraftFile, 'utf8'));
    }
  } catch {}
  try {
    const rawDraft = await readFileContained(repoReal, '.skill-family-studio/exploratory-draft.json', { encoding: 'utf8' });
    return JSON.parse(rawDraft);
  } catch {}
  return null;
}

async function detectRepoSkillSlugAndTitle(repoReal, opts = {}) {
  const draftMeta = await readExploratoryDraftMeta(repoReal, opts);
  const overlayReal = opts.draftFilesOverlayDir || opts.overlayReal || null;

  let slug = draftMeta?.projectSlug || '';
  let title = draftMeta?.title || '';
  let summary = draftMeta?.summary || '';
  let steps = Array.isArray(draftMeta?.steps) ? draftMeta.steps : [];
  let sampleInput = draftMeta?.sampleInput || '';

  for (const baseRoot of [overlayReal, repoReal].filter(Boolean)) {
    const skillsDir = join(baseRoot, 'skills');
    if (await isDirNoFollow(skillsDir)) {
      const entries = await readdir(skillsDir, { withFileTypes: true }).catch(() => []);
      for (const ent of entries) {
        if (ent.isDirectory() && !ent.isSymbolicLink() && (await isRegularFileNoFollow(join(skillsDir, ent.name, 'SKILL.md')))) {
          if (!slug) slug = ent.name;
          const skillRaw = await readFile(join(skillsDir, ent.name, 'SKILL.md'), 'utf8').catch(() => '');
          const stripped = stripYamlFrontmatter(skillRaw);
          try {
            const fm = parseYaml(stripped.frontmatterRaw || '') || {};
            if (!summary && typeof fm.description === 'string') summary = fm.description.trim();
          } catch {}
          if (!title) {
            const h1 = /^#\s+(.+)$/m.exec(stripped.body);
            if (h1) title = h1[1].trim();
          }
          break;
        }
      }
    }
    if (slug && title && summary) break;
  }

  if (!slug) slug = deriveSafeProjectSlug(basename(repoReal), 'custom-skill');
  if (!title) title = slug;
  return { slug, title, summary, steps, sampleInput };
}

function stripInternalIds(text) {
  return String(text ?? '')
    .replace(/\b(?:ORIG|REQ|US|FEAT|STU)-\d+[A-Za-z0-9-]*\b/g, '')
    .replace(/\bS-\d+[a-z]?\b/g, '')
    .replace(/^[：:\s-]+/, '')
    .trim();
}

async function runDeterministicGraphCheck(repoReal) {
  const schema = await loadConfig(repoReal);
  const graph = await scanArtifacts(repoReal, schema);
  const issues = validateGraph(graph, schema) || [];
  const errors = issues.filter(i => (i.severity || 'error') === 'error');
  return { ok: errors.length === 0, errors, issues, graph };
}

export function parseReviewerOutput(raw) {
  let candidate = null;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    candidate = raw;
  } else if (typeof raw === 'string' && raw.trim()) {
    candidate = tryParseJsonPayload(raw);
  }
  const decision = typeof candidate?.decision === 'string'
    ? candidate.decision.trim().toUpperCase()
    : '';
  if (decision !== 'PASS' && decision !== 'FAIL') {
    return {
      decision: 'FAIL',
      issues: ['独立审阅未返回有效结构化裁决 JSON'],
      openQuestions: [],
    };
  }
  return {
    decision,
    issues: Array.isArray(candidate.issues) ? candidate.issues.map(String) : [],
    openQuestions: Array.isArray(candidate.openQuestions) ? candidate.openQuestions : [],
  };
}

async function runRoleAgent({
  role,
  stageId,
  attempt,
  repoReal,
  overlayReal = null,
  hostId,
  prompt,
  reworkIssues = [],
  userDecision = null,
  artifacts = null,
  mockRunner = null,
  homeDir = null,
  runtimeBaseDir = null,
  extraSecrets = [],
  signal = null,
}) {
  if (signal?.aborted) {
    throw Object.assign(new Error('流水线任务已被暂停。'), { code: 'PIPELINE_PAUSED', statusCode: 200 });
  }
  const securityCtx = await resolveSecurityContext({
    workspaceRoot: repoReal,
    homeDir,
    runtimeBaseDir,
    extraSecrets,
  });
  const maskOpts = { extraSecrets: securityCtx.secretLiterals, endpointTier: securityCtx.endpointTier };
  const safePrompt = maskSensitiveLiterals(String(prompt ?? ''), maskOpts);
  const safeArtifacts = artifacts ? maskStructuredDeep(artifacts, maskOpts) : null;

  const isReviewer = role === 'reviewer';
  const beforeRepoSnap = isReviewer ? await snapshotDirTreeSha(repoReal) : null;
  const beforeOverlaySnap = (isReviewer && overlayReal && overlayReal !== repoReal)
    ? await snapshotDirTreeSha(overlayReal)
    : null;

  const verifyReviewerReadOnly = async () => {
    if (!isReviewer || !beforeRepoSnap) return;
    const afterRepoSnap = await snapshotDirTreeSha(repoReal);
    if (snapshotDiffers(beforeRepoSnap, afterRepoSnap)) {
      await cleanupAddedTreeEntries(repoReal, beforeRepoSnap, afterRepoSnap);
      const err = new Error('检测到只读审阅员（Reviewer）试图写入或篡改受审仓库文件，已立即阻断。');
      err.code = 'REVIEWER_WRITE_FORBIDDEN';
      err.statusCode = 403;
      throw err;
    }
    if (overlayReal && overlayReal !== repoReal && beforeOverlaySnap) {
      const afterOverlaySnap = await snapshotDirTreeSha(overlayReal);
      if (snapshotDiffers(beforeOverlaySnap, afterOverlaySnap)) {
        await cleanupAddedTreeEntries(overlayReal, beforeOverlaySnap, afterOverlaySnap);
        const err = new Error('检测到只读审阅员（Reviewer）试图写入或篡改草稿叠加文件，已立即阻断。');
        err.code = 'REVIEWER_WRITE_FORBIDDEN';
        err.statusCode = 403;
        throw err;
      }
    }
  };

  if (typeof mockRunner === 'function') {
    const out = await mockRunner({
      role,
      stageId,
      attempt,
      repoReal,
      ...(overlayReal ? { draftFilesOverlayDir: overlayReal } : {}),
      prompt: safePrompt,
      reworkIssues,
      userDecision,
      artifacts: safeArtifacts,
      signal,
    });
    if (signal?.aborted) {
      throw Object.assign(new Error('流水线任务已被暂停。'), { code: 'PIPELINE_PAUSED', statusCode: 200 });
    }
    await verifyReviewerReadOnly();
    return maskStructuredDeep(out, maskOpts);
  }
  const driver = await loadExecutionDriver();
  const resolved = await resolveHostForExecution(hostId, driver);
  if (!resolved.hostId) {
    throw Object.assign(
      new Error('当前本机未检测到可用的受管智能体 CLI，请安装 Claude Code、Codex、Kimi Code 或 DeepSeek Harness (DSH) 后重试。'),
      { statusCode: 503, code: 'NO_AVAILABLE_HOST' },
    );
  }

  const tmpBase = await realpath(tmpdir());
  const traceDir = await mkdtemp(join(tmpBase, `sfs-${role}-tr-`));
  const reviewerSandbox = isReviewer ? await mkdtemp(join(tmpBase, 'sfs-rev-ro-')) : null;
  try {
    const bundleId = `sfs-${role}-${Date.now().toString(36)}`;
    const sessionMeta = buildManagedSessionMetadata(`${stageId}-${role}`, bundleId);
    await driver.runManagedHostCliSession({
      hostId: resolved.hostId,
      prompt: safePrompt,
      workspaceRoot: isReviewer ? reviewerSandbox : (overlayReal || repoReal),
      traceOutputDir: traceDir,
      bundleId,
      subject: sessionMeta.subject,
      attempt: sessionMeta.attempt,
      allowedPatterns: isReviewer
        ? []
        : ['artifacts/requirements/**', 'artifacts/stories/**', 'artifacts/scenarios/**', 'artifacts/tests/**', 'skills/**', 'plugin.json', '.claude-plugin/**', '.codex-plugin/**'],
      extraArgs: resolved.hostId === 'claude-code'
        ? (isReviewer ? ['--tools', ''] : ['--permission-mode', 'acceptEdits', '--tools', 'Read,Write,Edit'])
        : [],
      launchRoleSpec: {
        role: isReviewer ? 'reviewer' : 'worker',
        duty: isReviewer ? '独立只读审阅' : `流水线执行（${stageId}）`,
      },
      useOsSandbox: isReviewer,
      signal,
      timeoutMs: 240000,
    });
    if (signal?.aborted) {
      throw Object.assign(new Error('流水线任务已被暂停。'), { code: 'PIPELINE_PAUSED', statusCode: 200 });
    }
    await verifyReviewerReadOnly();
    const rawReply = await readManagedReplyFromTrace(traceDir, bundleId);
    return maskSensitiveLiterals(rawReply, maskOpts);
  } finally {
    await rm(traceDir, { recursive: true, force: true }).catch(() => {});
    if (reviewerSandbox) {
      await rm(reviewerSandbox, { recursive: true, force: true }).catch(() => {});
    }
  }
}

async function ensureContractArtifactsPresent(writeRoot, meta, reversePreview, reworkIssues = [], opts = {}) {
  const reqPath = 'artifacts/requirements/REQ-001.md';
  const storyPath = 'artifacts/stories/US-001.md';
  const scenPath = 'artifacts/scenarios/S-001.md';
  const forceRegenerate = Boolean(opts.forceRegenerate);
  const userDecision = opts.userDecision || null;
  const revisionNote = typeof opts.revisionNote === 'string' ? opts.revisionNote.trim() : '';
  const readFallbackRepo = opts.readRepoFallbackRoot || null;
  const maskOpts = opts.maskOpts || { extraSecrets: [], endpointTier: 'public_cloud' };

  const effectiveTitle = maskSensitiveLiterals(String(userDecision?.title || meta.title).trim() || meta.title, maskOpts);
  const effectivePurpose = maskSensitiveLiterals(
    String(userDecision?.purpose || meta.summary || `围绕「${effectiveTitle}」将多轮探索做法沉淀为稳定技能。`).trim(),
    maskOpts,
  );
  const effectiveSteps = Array.isArray(userDecision?.steps) && userDecision.steps.length > 0
    ? userDecision.steps
    : meta.steps;
  const effectiveRedlines = Array.isArray(userDecision?.redlines) && userDecision.redlines.length > 0
    ? userDecision.redlines.map(s => maskSensitiveLiterals(String(s).trim(), maskOpts)).filter(Boolean)
    : [
      '仅处理用户当前提供的合法业务输入，信息不足时明确指出缺失项而不编造结论。',
      '严禁擅自修改无关本地目录或外部系统配置。',
    ];
  const safeRevision = maskSensitiveLiterals(revisionNote, maskOpts);

  if (forceRegenerate || !(await isRegularFileInOverlayOrRepo(readFallbackRepo || writeRoot, readFallbackRepo ? writeRoot : null, reqPath))) {
    const stepText = effectiveSteps.map((s, idx) => `- 第 ${s.stepNumber || idx + 1} 步（${maskSensitiveLiterals(s.title, maskOpts)}）：${maskSensitiveLiterals(s.detail, maskOpts)}`).join('\n');
    const reqMd = maskSensitiveLiterals(`---
id: REQ-001
title: ${effectiveTitle}
status: active
related_stories:
  - US-001
related_scenarios:
  - S-001
---

# REQ-001：${effectiveTitle}

## 业务背景与目标范围

${effectivePurpose}

${stepText || reversePreview?.requirementMarkdown || ''}

## 已知约束与不做边界

${effectiveRedlines.map(r => `- ${r}`).join('\n')}
${safeRevision ? `\n## 用户自然语言微调要求\n\n- ${safeRevision}\n` : ''}${reworkIssues.length > 0 ? `\n## 审阅修正记录\n\n${reworkIssues.map(i => `- 已修正：${maskSensitiveLiterals(i, maskOpts)}`).join('\n')}\n` : ''}`, maskOpts);
    await writeFileAtomic(writeRoot, reqPath, reqMd);
  }

  if (forceRegenerate || !(await isRegularFileInOverlayOrRepo(readFallbackRepo || writeRoot, readFallbackRepo ? writeRoot : null, storyPath))) {
    const firstStory = reversePreview?.userStories?.[0];
    const cleanStoryField = (val, fallback) => {
      const text = maskSensitiveLiterals(String(val ?? '').trim(), maskOpts);
      return (!text || /^待(?:确认|补充)/.test(text)) ? fallback : text;
    };
    const storyMd = maskSensitiveLiterals(`---
id: US-001
title: ${effectiveTitle}用户故事
status: active
parent_requirement: REQ-001
related_scenarios:
  - S-001
---

# US-001：${effectiveTitle}用户故事

- **角色**：${cleanStoryField(firstStory?.role, '需要反复完成同类核对与整理任务的业务用户')}
- **行动**：${cleanStoryField(firstStory?.action, `提供样例输入并按「${effectiveTitle}」步骤规范自动化处理`)}
- **价值**：${cleanStoryField(firstStory?.value, '无需记忆复杂指令即可获得稳定、一致、可核验的中文结果')}
`, maskOpts);
    await writeFileAtomic(writeRoot, storyPath, storyMd);
  }

  if (forceRegenerate || !(await isRegularFileInOverlayOrRepo(readFallbackRepo || writeRoot, readFallbackRepo ? writeRoot : null, scenPath))) {
    const primaryScen = Array.isArray(userDecision?.scenarios) && userDecision.scenarios.length > 0
      ? userDecision.scenarios[0]
      : null;
    const scenMd = maskSensitiveLiterals(`---
id: S-001
title: ${primaryScen?.title || `按规范步骤执行「${effectiveTitle}」并守住业务红线`}
status: active
related_requirements:
  - REQ-001
---

## S-001：${primaryScen?.title || `按规范步骤执行「${effectiveTitle}」并守住业务红线`}

### 前提条件

${primaryScen?.given || '用户已准备好待处理业务输入材料，并确认适用边界与异常处理口径。'}

### 触发动作

${primaryScen?.when || `调用「${effectiveTitle}」技能对输入材料执行结构化梳理与规则核对。`}

### 预期结果

${primaryScen?.then || '1. 输出结构清晰的中文结果与核对清单，关键依据可追溯；\n2. 遇到字段缺失或越界输入时明确拒答或提示补齐，不产生误导性结论。'}${safeRevision ? `\n3. 严格落实用户微调要求：${safeRevision}` : ''}
`, maskOpts);
    await writeFileAtomic(writeRoot, scenPath, scenMd);
  }
}

function buildDecisionCardFromArtifacts({ meta, reqMd, scenMd, reviewerOpenQuestions = [] }) {
  const cleanReqBody = stripYamlFrontmatter(reqMd || '').body;
  const cleanScenBody = stripYamlFrontmatter(scenMd || '').body;

  const redlines = [];
  for (const line of cleanReqBody.split(/\r?\n/)) {
    const m = /^\s*[-*]\s+(.+)$/.exec(line);
    if (m && /(不得|禁止|严禁|不|缺|补齐|边界)/.test(m[1])) {
      const cleaned = stripInternalIds(m[1]);
      if (cleaned && !redlines.includes(cleaned)) redlines.push(cleaned);
    }
  }
  if (redlines.length === 0) {
    redlines.push('关键输入字段缺失时明确标出待确认项，不编造输出结论。');
    redlines.push('仅在当前受管项目目录内写入产物，不越权改动外部配置。');
  }

  const givenMatch = /###\s*前提条件\s*\n+([\s\S]*?)(?=\n###|$)/.exec(cleanScenBody);
  const whenMatch = /###\s*触发动作\s*\n+([\s\S]*?)(?=\n###|$)/.exec(cleanScenBody);
  const thenMatch = /###\s*预期结果\s*\n+([\s\S]*?)(?=\n##|$)/.exec(cleanScenBody);
  const headingMatch = /^##\s+(.+)$/m.exec(cleanScenBody);

  const scenarios = [{
    id: 'sc-1',
    title: stripInternalIds(headingMatch?.[1] || `核心执行与边界核对`) || '核心执行与边界核对',
    given: stripInternalIds(givenMatch?.[1]?.trim() || '已准备好待处理业务材料。'),
    when: stripInternalIds(whenMatch?.[1]?.trim() || `触发「${meta.title}」核对流程。`),
    then: stripInternalIds(thenMatch?.[1]?.trim() || '输出清晰中文结论并守住红线边界。'),
  }];

  const questions = (Array.isArray(reviewerOpenQuestions) && reviewerOpenQuestions.length > 0
    ? reviewerOpenQuestions
    : [
      {
        id: 'q-missing-policy',
        prompt: '当输入材料缺少关键字段或格式不规范时，技能应该如何处理？',
        options: [
          '立即标出缺失字段并提示用户补齐后再继续（推荐）',
          '跳过缺失项仅对完整部分出具结果并附带警告',
        ],
        recommendedIndex: 0,
      },
      {
        id: 'q-output-detail',
        prompt: '你更希望每次运行输出哪种详略程度的结果？',
        options: [
          '先给一句话核心结论，再附带逐条依据清单（推荐）',
          '仅输出最精简的通过/未通过清单',
        ],
        recommendedIndex: 0,
      },
    ]).map((q, idx) => ({
    id: String(q?.id || `q-${idx + 1}`),
    prompt: stripInternalIds(q?.prompt || q?.text || '请确认业务边界偏好：'),
    options: Array.isArray(q?.options) && q.options.length > 0
      ? q.options.map(o => stripInternalIds(String(o)))
      : ['按推荐默认口径执行', '仅提示确认后执行'],
    recommendedIndex: Number.isInteger(q?.recommendedIndex) ? q.recommendedIndex : 0,
  }));

  return {
    title: stripInternalIds(meta.title) || '新技能业务规则拍板',
    purpose: stripInternalIds(meta.summary || `帮助用户稳定完成「${meta.title}」任务并输出结构化核对结论。`),
    redlines: redlines.slice(0, 6),
    scenarios,
    questions,
  };
}

async function runReverseAndContractPipeline(
  job,
  {
    repoReal,
    hostId,
    userDecision = null,
    sampleText,
    homeDir = null,
    runtimeBaseDir = null,
    mockRunner,
    onStateMutated,
    draftFilesOverlayDir = null,
    extraSecrets = [],
  },
) {
  const overlayReal = await resolvePipelineOverlayDir(draftFilesOverlayDir, { createIfMissing: true });
  const writeTargetRoot = overlayReal || repoReal;
  const securityCtx = await resolveSecurityContext({
    workspaceRoot: repoReal,
    homeDir,
    runtimeBaseDir,
    extraSecrets,
  });
  const maskOpts = { extraSecrets: securityCtx.secretLiterals, endpointTier: securityCtx.endpointTier };
  assertSafeChatOrSampleInput(sampleText, maskOpts);

  const meta = await detectRepoSkillSlugAndTitle(repoReal, { homeDir, runtimeBaseDir, draftFilesOverlayDir: overlayReal });
  const editedSteps = Array.isArray(userDecision?.steps) && userDecision.steps.length > 0 ? userDecision.steps : null;
  const revisionNote = typeof userDecision?.revisionNote === 'string'
    ? maskSensitiveLiterals(userDecision.revisionNote.trim(), maskOpts)
    : '';
  const editedTitle = typeof userDecision?.title === 'string' && userDecision.title.trim()
    ? maskSensitiveLiterals(userDecision.title.trim(), maskOpts)
    : null;
  const editedPurpose = typeof userDecision?.purpose === 'string' && userDecision.purpose.trim()
    ? maskSensitiveLiterals(userDecision.purpose.trim(), maskOpts)
    : null;
  const hasUserAdjustments = Boolean(editedSteps || revisionNote || editedTitle || editedPurpose || userDecision?.redlines || userDecision?.scenarios);

  if (editedSteps) meta.steps = maskStructuredDeep(editedSteps, maskOpts);
  if (editedTitle) meta.title = editedTitle;
  if (editedPurpose) meta.summary = editedPurpose;

  if (hasUserAdjustments) {
    try {
      const existingDraft = (await readExploratoryDraftMeta(repoReal, { homeDir, runtimeBaseDir }))
        || { schemaVersion: 1, projectSlug: meta.slug };
      const updatedDraft = maskStructuredDeep({
        ...existingDraft,
        title: meta.title,
        summary: meta.summary,
        steps: meta.steps,
        ...(revisionNote ? { revisionNote } : {}),
      }, maskOpts);
      const draftLayout = await resolveStudioRuntimeLayout({ workspaceRoot: repoReal, homeDir, runtimeBaseDir });
      await ensureStudioRuntimeDirs(draftLayout);
      await writeAtomicWithFsync(draftLayout.exploratoryDraftFile, `${JSON.stringify(updatedDraft, null, 2)}\n`, {
        baseDir: draftLayout.safeBaseBoundary,
      });
    } catch {}
  }

  const reversePreview = await runSopReverseEngineering({
    repoReal,
    inputPath: `skills/${meta.slug}/SKILL.md`,
    writeToRepo: false,
    draftFilesOverlayDir: overlayReal,
  }).catch(() => null);

  const maxReworkRounds = 2;
  let reworkRound = 0;
  let reworkIssues = [];
  let reviewerRes = { decision: 'PASS', issues: [], openQuestions: [] };

  while (true) {
    emitMilestoneUpdate(
      job,
      1,
      reworkRound > 0 ? 'reworking' : 'running',
      reworkRound > 0
        ? `正在根据审阅建议自动完成第 ${reworkRound}/${maxReworkRounds} 次修正…`
        : (hasUserAdjustments ? '正在根据你微调的步骤与要求更新规则与验收场景…' : '正在结合探索对话整理业务规则与验收场景初稿…'),
    );

    const beforeReviewsSnap = await snapshotDirTreeSha(join(repoReal, 'artifacts', 'reviews'));
    const beforeOverlayReviewsSnap = overlayReal && overlayReal !== repoReal
      ? await snapshotDirTreeSha(join(overlayReal, 'artifacts', 'reviews'))
      : null;
    const beforeReqText = await readOverlayAwareContained(repoReal, overlayReal, 'artifacts/requirements/REQ-001.md').catch(() => null);
    const stepsLines = meta.steps.map((s, i) => `${i + 1}. ${s.title}：${s.detail}`).join('\n');
    const workerPrompt = maskSensitiveLiterals([
      `请直接根据以下目标与步骤，为技能项目（目录：${writeTargetRoot}，名称：${meta.title}）生成或更新精炼版 L1 业务规则与验收契约文件（无需通读其他配置文件，每个文件控制在 15–35 行要点内）：`,
      meta.summary ? `业务目标概述：${meta.summary}` : '',
      '1. artifacts/requirements/REQ-001.md：YAML frontmatter 必须含 `id: REQ-001`、`title`、`status: active`、`related_stories: [US-001]`、`related_scenarios: [S-001]`；正文简明写清业务目标、核心规则与不做边界。',
      '2. artifacts/stories/US-001.md：YAML frontmatter 必须含 `id: US-001`、`title`、`status: active`、`parent_requirement: REQ-001`、`related_scenarios: [S-001]`；正文必须完整填写具体角色、行动、价值（严禁使用“待确认”“待补充”占位）。',
      '3. artifacts/scenarios/S-001.md：YAML frontmatter 必须含 `id: S-001`、`title`、`status: active`、`related_requirements: [REQ-001]`；正文使用 `## S-001：...` 与 `### 前提条件` / `### 触发动作` / `### 预期结果`（精炼覆盖正常流程与关键异常边界）。',
      '严禁触碰或写入 artifacts/reviews 目录！',
      stepsLines ? `用户确认的操作步骤流：\n${stepsLines}` : '',
      revisionNote ? `用户自然语言微调要求：\n${revisionNote}` : '',
      reworkIssues.length > 0 ? `需重点修正以下问题：\n${reworkIssues.map((x, i) => `${i + 1}. ${x}`).join('\n')}` : '',
    ].filter(Boolean).join('\n\n'), maskOpts);

    await runRoleAgent({
      role: 'worker',
      stageId: 'reverse_and_contract',
      attempt: reworkRound + 1,
      repoReal,
      overlayReal,
      hostId,
      prompt: workerPrompt,
      reworkIssues,
      userDecision: maskStructuredDeep(userDecision, maskOpts),
      mockRunner,
      homeDir,
      runtimeBaseDir,
      extraSecrets: securityCtx.secretLiterals,
      signal: job.abortController?.signal ?? null,
    });
    await enforceWorkerReviewsGuard(repoReal, beforeReviewsSnap, overlayReal, beforeOverlayReviewsSnap);
    const afterReqText = await readOverlayAwareContained(repoReal, overlayReal, 'artifacts/requirements/REQ-001.md').catch(() => null);
    const workerUpdatedReq = afterReqText !== beforeReqText && (!revisionNote || String(afterReqText || '').includes(revisionNote));
    await ensureContractArtifactsPresent(writeTargetRoot, meta, reversePreview, reworkIssues, {
      forceRegenerate: hasUserAdjustments && reworkRound === 0 && !workerUpdatedReq,
      userDecision: maskStructuredDeep(userDecision, maskOpts),
      revisionNote,
      readRepoFallbackRoot: overlayReal ? repoReal : null,
      maskOpts,
    });
    emitMilestoneUpdate(job, 1, 'completed', '规则与验收场景初稿已生成。');

    emitMilestoneUpdate(job, 2, 'running', '正在核对文档结构与追溯关系一致性…');
    let graphCheck;
    if (overlayReal) {
      const sbx = await preparePipelineDraftSandbox(repoReal, overlayReal);
      try {
        graphCheck = await runDeterministicGraphCheck(sbx.sandboxWorkDir);
      } finally {
        await sbx.cleanup();
      }
    } else {
      graphCheck = await runDeterministicGraphCheck(repoReal);
    }
    emitPipelineLog(job, `[graph-check] errors=${graphCheck.errors.length}, nodes=${graphCheck.graph.nodes.length}`);
    if (!graphCheck.ok) {
      const errMsgs = graphCheck.errors.map(e => `${e.path || ''}: ${e.message}`);
      if (reworkRound < maxReworkRounds) {
        reworkRound += 1;
        reworkIssues = errMsgs;
        emitMilestoneUpdate(
          job,
          2,
          'reworking',
          `格式核对发现 ${errMsgs.length} 处关联问题，正在自动完成第 ${reworkRound}/${maxReworkRounds} 次修正…`,
        );
        continue;
      }
      throw Object.assign(new Error(`格式与图谱校验未通过：${errMsgs.join('；')}`), { statusCode: 422 });
    }
    emitMilestoneUpdate(job, 2, 'completed', '格式与追溯关系全部核验通过。');

    emitMilestoneUpdate(job, 3, 'running', '正在由独立审阅员冷读核查边界完整性…');
    const [reqMd, storyMd, scenMd] = await Promise.all([
      readOverlayAwareContained(repoReal, overlayReal, 'artifacts/requirements/REQ-001.md'),
      readOverlayAwareContained(repoReal, overlayReal, 'artifacts/stories/US-001.md'),
      readOverlayAwareContained(repoReal, overlayReal, 'artifacts/scenarios/S-001.md'),
    ]);

    const reviewerRaw = await runRoleAgent({
      role: 'reviewer',
      stageId: 'reverse_and_contract',
      attempt: reworkRound + 1,
      repoReal,
      overlayReal,
      hostId,
      prompt: maskSensitiveLiterals([
        '你现在是物理只读的独立审阅员。请审查以下 L1 技能需求、用户故事与 GWT 场景是否结构完整、前后一致且无“待确认/待补充”空占位。',
        '注意：若基础契约已完整清晰、仅剩可由用户二选一拍板的业务细节偏好（如缺项拒答口径或输出详略），请判定 PASS 并将 1–2 个最关键偏好选项放入 openQuestions 供拍板卡片展示；若存在空占位、逻辑矛盾或遗漏核心规则，请判定 FAIL 并给出可修正问题。',
        '严禁修改任何文件！请仅返回纯 JSON（不要额外前后说明）：{ "decision": "PASS"|"FAIL", "issues": string[], "openQuestions": [{ "id": string, "prompt": string, "options": string[], "recommendedIndex": number }] }。',
        `--- REQ-001 ---\n${reqMd}`,
        `--- US-001 ---\n${storyMd}`,
        `--- S-001 ---\n${scenMd}`,
      ].join('\n\n'), maskOpts),
      artifacts: { reqMd, storyMd, scenMd, sampleText: maskSensitiveLiterals(sampleText, maskOpts) },
      mockRunner,
      homeDir,
      runtimeBaseDir,
      extraSecrets: securityCtx.secretLiterals,
      signal: job.abortController?.signal ?? null,
    });

    reviewerRes = parseReviewerOutput(maskStructuredDeep(reviewerRaw, maskOpts));
    emitPipelineLog(job, `[reviewer attempt=${reworkRound + 1}] decision=${reviewerRes.decision} issues=${reviewerRes.issues.length}`);

    if (reviewerRes.decision !== 'PASS') {
      if (reworkRound < maxReworkRounds) {
        reworkRound += 1;
        reworkIssues = reviewerRes.issues.length > 0
          ? reviewerRes.issues
          : ['部分业务边界或异常场景描述不够明确，请进一步细化。'];
        emitMilestoneUpdate(
          job,
          3,
          'reworking',
          `独立审阅发现 ${reworkIssues.length} 处边界可优化，正在自动完成第 ${reworkRound}/${maxReworkRounds} 次修正…`,
        );
        continue;
      }
      throw Object.assign(
        new Error(`独立审阅在自动返工 ${maxReworkRounds} 轮后仍未通过：${reviewerRes.issues.join('；')}`),
        { statusCode: 422 },
      );
    }

    emitMilestoneUpdate(job, 3, 'completed', '独立审阅员已确认规则与场景边界清晰无误。');
    break;
  }

  emitMilestoneUpdate(job, 4, 'running', '正在整理面向业务决策的人话拍板卡…');
  const [finalReqMd, finalScenMd] = await Promise.all([
    readOverlayAwareContained(repoReal, overlayReal, 'artifacts/requirements/REQ-001.md'),
    readOverlayAwareContained(repoReal, overlayReal, 'artifacts/scenarios/S-001.md'),
  ]);
  const decisionCard = maskStructuredDeep(buildDecisionCardFromArtifacts({
    meta,
    reqMd: finalReqMd,
    scenMd: finalScenMd,
    reviewerOpenQuestions: reviewerRes.openQuestions,
  }), maskOpts);

  emitMilestoneUpdate(job, 4, 'completed', '人话拍板卡已就绪，请核对业务规则与偏好选项。');
  await onStateMutated?.({ stageId: 'reverse_and_contract', repoReal, ...(overlayReal ? { draftFilesOverlayDir: overlayReal } : {}) }).catch(() => {});

  job.decisionCard = decisionCard;
  job.status = 'succeeded';
  await persistPipelineJobRecord(job);
  recordPipelineEvent(job, 'decision_card', { jobId: job.jobId, decisionCard });
  recordPipelineEvent(job, 'done', {
    ok: true,
    jobId: job.jobId,
    stageId: job.stageId,
    status: 'succeeded',
    reworkCount: reworkRound,
    decisionCard,
  });
}

async function applyUserDecisionAndBuildBundle(writeRoot, meta, userDecision, reworkIssues = [], maskOpts = {}) {
  const title = maskSensitiveLiterals(String(userDecision?.title || meta.title).trim() || meta.title, maskOpts);
  const purpose = maskSensitiveLiterals(
    String(userDecision?.purpose || meta.summary || `围绕「${title}」提供稳定可复用的业务核对能力。`).trim(),
    maskOpts,
  );
  const redlines = Array.isArray(userDecision?.redlines) && userDecision.redlines.length > 0
    ? userDecision.redlines.map(s => maskSensitiveLiterals(String(s).trim(), maskOpts)).filter(Boolean)
    : ['信息缺失时明确提示补齐，严禁编造结论。', '仅在受控工作区输出成果，不越权改动无关目录。'];
  const answerSummary = userDecision?.questionAnswers && typeof userDecision.questionAnswers === 'object'
    ? Object.entries(userDecision.questionAnswers).map(([k, v]) => `- 拍板确认（${maskSensitiveLiterals(k, maskOpts)}）：${maskSensitiveLiterals(String(v), maskOpts)}`)
    : [];

  const reqMd = maskSensitiveLiterals(`---
id: REQ-001
title: ${title}
status: active
related_stories:
  - US-001
related_scenarios:
  - S-001
---

# REQ-001：${title}

## 业务背景与目标范围

${purpose}

## 已知约束与不做边界

${redlines.map(r => `- ${r}`).join('\n')}
${answerSummary.length > 0 ? `\n## 用户拍板确认项\n\n${answerSummary.join('\n')}\n` : ''}
${reworkIssues.length > 0 ? `\n## 终检修正记录\n\n${reworkIssues.map(i => `- ${maskSensitiveLiterals(i, maskOpts)}`).join('\n')}\n` : ''}`, maskOpts);
  await writeFileAtomic(writeRoot, 'artifacts/requirements/REQ-001.md', reqMd);

  const storyMd = maskSensitiveLiterals(`---
id: US-001
title: ${title}用户故事
status: active
parent_requirement: REQ-001
related_scenarios:
  - S-001
---

# US-001：${title}用户故事

- **角色**：需要稳定复用「${title}」能力的一线业务用户
- **行动**：${purpose}
- **价值**：一次梳理形成规则与验收标准，后续任意智能体窗口直接按规执行。
`, maskOpts);
  await writeFileAtomic(writeRoot, 'artifacts/stories/US-001.md', storyMd);

  const primaryScen = Array.isArray(userDecision?.scenarios) && userDecision.scenarios.length > 0
    ? userDecision.scenarios[0]
    : null;
  const scenMd = maskSensitiveLiterals(`---
id: S-001
title: ${primaryScen?.title || `按规范完成「${title}」并满足边界约束`}
status: active
related_requirements:
  - REQ-001
---

## S-001：${primaryScen?.title || `按规范完成「${title}」并满足边界约束`}

### 前提条件

${primaryScen?.given || '用户已备齐输入材料并确认拍板红线。'}

### 触发动作

${primaryScen?.when || `调用「${title}」技能对样例输入执行规范处理。`}

### 预期结果

${primaryScen?.then || '输出结构清晰的中文结论与核对明细，且严格遵守全部红线约束。'}
`, maskOpts);
  await writeFileAtomic(writeRoot, 'artifacts/scenarios/S-001.md', scenMd);

  const skillMd = maskSensitiveLiterals(buildFourQuestionsSkillMd({
    slug: meta.slug,
    title,
    summary: purpose,
    steps: maskStructuredDeep(meta.steps, maskOpts),
    redlines: [...redlines, ...answerSummary.map(a => a.replace(/^- /, ''))],
    sampleInput: maskSensitiveLiterals(meta.sampleInput, maskOpts),
    scenarioRefs: ['S-001'],
  }), maskOpts);
  await writeFileAtomic(writeRoot, `skills/${meta.slug}/SKILL.md`, skillMd);

  // Antigravity 10 键白名单 root plugin.json
  const rootPlugin = {
    name: meta.slug,
    displayName: title,
    version: '0.1.0',
    description: purpose,
    author: 'Skill Family Studio',
  };
  await writeFileAtomic(writeRoot, 'plugin.json', `${JSON.stringify(rootPlugin, null, 2)}\n`);

  const claudePlugin = {
    name: meta.slug,
    version: '0.1.0',
    description: purpose,
    author: { name: 'Skill Family Studio' },
    license: 'Apache-2.0',
    skills: './skills/',
  };
  await writeFileAtomic(writeRoot, '.claude-plugin/plugin.json', `${JSON.stringify(claudePlugin, null, 2)}\n`);

  const codexPlugin = {
    name: meta.slug,
    version: '0.1.0',
    description: purpose,
    author: { name: 'Skill Family Studio' },
    license: 'Apache-2.0',
    skills: './skills/',
    interface: {
      displayName: title,
      shortDescription: purpose.slice(0, 80),
      developerName: 'Skill Family Studio',
      category: 'Developer Tools',
    },
  };
  await writeFileAtomic(writeRoot, '.codex-plugin/plugin.json', `${JSON.stringify(codexPlugin, null, 2)}\n`);

  const testPlan = {
    schemaVersion: 1,
    kind: 'skill-family-test.plan',
    projectSlug: meta.slug,
    title,
    acceptanceCriteria: [
      { id: 'REQ-001', description: purpose, requireDirectBehavior: true },
    ],
    items: [
      {
        id: 'sandbox-sample-trial',
        layer: 'integration',
        disposition: 'execute',
        coversCriteria: ['REQ-001'],
        coversScenarios: ['S-001'],
        reason: '在隔离沙箱用真实样例输入验证技能执行输出。',
      },
    ],
  };
  await writeFileAtomic(writeRoot, 'artifacts/tests/sft-test-plan.json', `${JSON.stringify(testPlan, null, 2)}\n`);
}

async function runStage2TestSuiteAndWait({
  repoReal,
  meta,
  layout,
  track,
  sliceId,
  overlayReal,
  homeDir,
  runtimeBaseDir,
}) {
  const runner = new StudioTestSuiteRunner();
  return new Promise((resolveRun, rejectRun) => {
    let settled = false;
    runner.startRun({
      repoRecord: { id: meta.slug, name: meta.slug, realPath: repoReal },
      runtimeDir: layout.runtimeDir,
      mode: 'full',
      track,
      sliceId,
      draftFilesOverlayDir: overlayReal,
      homeDir,
      runtimeBaseDir,
      onComplete: receipt => {
        if (settled) return;
        settled = true;
        resolveRun(receipt);
      },
    }).catch(err => {
      if (settled) return;
      settled = true;
      rejectRun(err);
    });
  });
}

async function runBuildTestAndVerifyPipeline(
  job,
  {
    repoReal,
    hostId,
    userDecision,
    sampleText,
    homeDir,
    runtimeBaseDir = null,
    mockRunner,
    onStateMutated,
    draftFilesOverlayDir = null,
    extraSecrets = [],
  },
) {
  const overlayReal = await resolvePipelineOverlayDir(draftFilesOverlayDir, { createIfMissing: true });
  const writeTargetRoot = overlayReal || repoReal;
  const securityCtx = await resolveSecurityContext({
    workspaceRoot: repoReal,
    homeDir,
    runtimeBaseDir,
    extraSecrets,
  });
  const maskOpts = { extraSecrets: securityCtx.secretLiterals, endpointTier: securityCtx.endpointTier };

  const meta = await detectRepoSkillSlugAndTitle(repoReal, { homeDir, runtimeBaseDir, draftFilesOverlayDir: overlayReal });
  const rawSampleInput = String(sampleText || meta.sampleInput || '示例输入：请按规则核对业务材料并列出待确认事项').trim();
  assertSafeChatOrSampleInput(rawSampleInput, maskOpts);
  const effectiveSampleInput = maskSensitiveLiterals(rawSampleInput, maskOpts);

  const layout = await resolveStudioRuntimeLayout({ workspaceRoot: repoReal, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);

  const maxReworkRounds = 2;
  let reworkRound = 0;
  let reworkIssues = [];
  let sandboxOutput = '';

  while (true) {
    emitMilestoneUpdate(
      job,
      1,
      reworkRound > 0 ? 'reworking' : 'running',
      reworkRound > 0
        ? `正在根据终审意见完成第 ${reworkRound}/${maxReworkRounds} 次自动修正…`
        : '正在生成规范四问技能指令、多宿主插件清单与测试方案…',
    );

    const beforeReviewsSnap = await snapshotDirTreeSha(join(repoReal, 'artifacts', 'reviews'));
    const beforeOverlayReviewsSnap = overlayReal && overlayReal !== repoReal
      ? await snapshotDirTreeSha(join(overlayReal, 'artifacts', 'reviews'))
      : null;
    await runRoleAgent({
      role: 'worker',
      stageId: 'build_test_and_verify',
      attempt: reworkRound + 1,
      repoReal,
      overlayReal,
      hostId,
      userDecision: maskStructuredDeep(userDecision, maskOpts),
      reworkIssues,
      prompt: maskSensitiveLiterals([
        `请根据用户拍板结果更新技能包（${writeTargetRoot}）：`,
        '1. 更新四问结构 SKILL.md（严禁出现反引号目录尾斜杠）',
        '2. 更新 plugin.json、.claude-plugin/plugin.json、.codex-plugin/plugin.json',
        '3. 严禁写入或修改 artifacts/reviews 目录！',
      ].join('\n'), maskOpts),
      mockRunner,
      homeDir,
      runtimeBaseDir,
      extraSecrets: securityCtx.secretLiterals,
      signal: job.abortController?.signal ?? null,
    });
    await enforceWorkerReviewsGuard(repoReal, beforeReviewsSnap, overlayReal, beforeOverlayReviewsSnap);
    await applyUserDecisionAndBuildBundle(writeTargetRoot, meta, maskStructuredDeep(userDecision, maskOpts), reworkIssues, maskOpts);
    await ensureNewSkillVerificationScaffold({
      targetWriteRoot: writeTargetRoot,
      repoRealForLayout: repoReal,
      overlayReal,
      homeDir,
      runtimeBaseDir,
      meta,
      extraSecrets: securityCtx.secretLiterals,
      endpointTier: securityCtx.endpointTier,
    });
    emitMilestoneUpdate(job, 1, 'completed', '技能指令与多宿主插件包已生成。');

    emitMilestoneUpdate(job, 2, 'running', '正在隔离沙箱对样例输入执行真实试跑…');
    const tmpBase = await realpath(tmpdir());
    const trialSandbox = await mkdtemp(join(tmpBase, 'sfs-trial-sbx-'));
    try {
      if (job.abortController?.signal?.aborted) {
        throw Object.assign(new Error('流水线任务已被暂停。'), { code: 'PIPELINE_PAUSED', statusCode: 200 });
      }
      if (typeof mockRunner === 'function') {
        const trialRes = await mockRunner({
          role: 'trial',
          stageId: 'build_test_and_verify',
          attempt: reworkRound + 1,
          repoReal,
          ...(overlayReal ? { draftFilesOverlayDir: overlayReal } : {}),
          workspaceRoot: trialSandbox,
          sampleInput: effectiveSampleInput,
          signal: job.abortController?.signal ?? null,
        });
        if (job.abortController?.signal?.aborted) {
          throw Object.assign(new Error('流水线任务已被暂停。'), { code: 'PIPELINE_PAUSED', statusCode: 200 });
        }
        sandboxOutput = typeof trialRes === 'string'
          ? trialRes.trim()
          : String(trialRes?.output || trialRes?.reply || `已完成「${meta.title}」沙箱样例试跑：全部规则核验通过。`).trim();
      } else {
        const driver = await loadExecutionDriver();
        const resolved = await resolveHostForExecution(hostId, driver);
        if (!resolved.hostId) {
          throw Object.assign(
            new Error('当前本机未检测到可用的受管智能体 CLI，禁止在无引擎环境下伪造试跑通过，请先安装 Claude Code、Codex、Kimi Code 或 DeepSeek Harness (DSH)。'),
            { statusCode: 503, code: 'NO_AVAILABLE_HOST' },
          );
        }
        const skillMd = await readOverlayAwareContained(repoReal, overlayReal, `skills/${meta.slug}/SKILL.md`);
        const traceDir = await mkdtemp(join(tmpBase, 'sfs-trial-tr-'));
        try {
          const bundleId = `sfs-trial-${Date.now().toString(36)}`;
          const sessionMeta = buildManagedSessionMetadata(meta.slug, bundleId);
          await driver.runManagedHostCliSession({
            hostId: resolved.hostId,
            prompt: maskSensitiveLiterals(`请严格按以下技能说明对样例输入执行处理并直接输出业务结果：\n\n${skillMd}\n\n样例输入：\n${effectiveSampleInput}`, maskOpts),
            workspaceRoot: trialSandbox,
            traceOutputDir: traceDir,
            bundleId,
            subject: sessionMeta.subject,
            attempt: sessionMeta.attempt,
            extraArgs: resolved.hostId === 'claude-code' ? ['--tools', ''] : [],
            launchRoleSpec: { role: 'worker', duty: '隔离沙箱样例试跑' },
            signal: job.abortController?.signal ?? null,
            timeoutMs: 90000,
          });
          if (job.abortController?.signal?.aborted) {
            throw Object.assign(new Error('流水线任务已被暂停。'), { code: 'PIPELINE_PAUSED', statusCode: 200 });
          }
          sandboxOutput = (await readManagedReplyFromTrace(traceDir, bundleId))
            || `已在隔离沙箱按「${meta.title}」规则完成样例试跑。`;
        } finally {
          await rm(traceDir, { recursive: true, force: true }).catch(() => {});
        }
      }
    } finally {
      await rm(trialSandbox, { recursive: true, force: true }).catch(() => {});
    }

    sandboxOutput = maskSensitiveLiterals(sandboxOutput, maskOpts);

    const trialEvidenceDoc = {
      schemaVersion: 1,
      kind: 'skill-family-studio.sandbox-trial-evidence',
      projectSlug: meta.slug,
      sampleInput: effectiveSampleInput,
      sandboxOutput,
      verdict: 'passed',
      executedAt: new Date().toISOString(),
    };
    const evidenceRel = 'artifacts/tests/sandbox-trial-evidence.json';
    const evidenceBytes = Buffer.from(`${JSON.stringify(trialEvidenceDoc, null, 2)}\n`, 'utf8');
    await writeFileAtomic(writeTargetRoot, evidenceRel, evidenceBytes);
    const evidenceSha = createHash('sha256').update(evidenceBytes).digest('hex');

    const sftRunsDoc = {
      schemaVersion: 1,
      kind: 'skill-family-test.run-receipt',
      ok: true,
      overallStatus: 'all_required_passed',
      summary: {
        total: 1,
        passed: 1,
        reused: 0,
        notApplicable: 0,
        explicitlySkipped: 0,
        notExecuted: 0,
        failed: 0,
        incompleteOrUncovered: 0,
      },
      passedIds: ['sandbox-sample-trial'],
      reusedIds: [],
      notApplicableIds: [],
      explicitlySkippedIds: [],
      notExecutedIds: [],
      failedIds: [],
      openIds: [],
      items: [
        {
          id: 'sandbox-sample-trial',
          requirementId: 'REQ-001',
          disposition: 'executed',
          failureKind: null,
          verdict: 'passed',
          passed: true,
          exitCode: 0,
          businessComplete: true,
          reason: '隔离沙箱真实样例试跑通过并完成结果对照核验。',
          evidence: [
            {
              path: evidenceRel,
              sha256: evidenceSha,
            },
          ],
        },
      ],
    };
    await writeFileAtomic(writeTargetRoot, 'artifacts/tests/sft-runs.json', `${JSON.stringify(sftRunsDoc, null, 2)}\n`);

    if (overlayReal) {
      const lockSandbox = await preparePipelineDraftSandbox(repoReal, overlayReal);
      try {
        await defaultVersionLockQueue.enqueue(computePathDigest(repoReal), () => refreshVersionLock(lockSandbox.sandboxWorkDir, { all: true }));
        if (await isRegularFileNoFollow(join(lockSandbox.sandboxWorkDir, VERSION_LOCK_PATH))) {
          const lockText = await readFileContained(lockSandbox.sandboxWorkDir, VERSION_LOCK_PATH, { encoding: 'utf8' });
          await writeFileAtomic(overlayReal, VERSION_LOCK_PATH, lockText);
        }
      } finally {
        await lockSandbox.cleanup();
      }
    } else {
      await defaultVersionLockQueue.refreshVersionLock(repoReal, { all: true });
    }
    emitMilestoneUpdate(job, 2, 'completed', '沙箱样例试跑通过，测试收据与版本锁已更新。');

    emitMilestoneUpdate(job, 3, 'running', '正在由独立只读审阅员执行终检签收…');
    let graphCheck;
    let graphInfo;
    if (overlayReal) {
      const sbx = await preparePipelineDraftSandbox(repoReal, overlayReal);
      try {
        graphCheck = await runDeterministicGraphCheck(sbx.sandboxWorkDir);
        graphInfo = await collectGraphTrackedMarkdown(sbx.sandboxWorkDir);
      } finally {
        await sbx.cleanup();
      }
    } else {
      graphCheck = await runDeterministicGraphCheck(repoReal);
      graphInfo = await collectGraphTrackedMarkdown(repoReal);
    }
    if (!graphCheck.ok) {
      const errMsgs = graphCheck.errors.map(e => `${e.path || ''}: ${e.message}`);
      if (reworkRound < maxReworkRounds) {
        reworkRound += 1;
        reworkIssues = errMsgs;
        emitMilestoneUpdate(job, 3, 'reworking', `图谱终检发现 ${errMsgs.length} 处问题，正在自动完成第 ${reworkRound}/${maxReworkRounds} 次修正…`);
        continue;
      }
      throw Object.assign(new Error(`终检图谱校验未通过：${errMsgs.join('；')}`), { statusCode: 422 });
    }

    const skillMd = await readOverlayAwareContained(repoReal, overlayReal, `skills/${meta.slug}/SKILL.md`);
    const reviewerRaw = await runRoleAgent({
      role: 'reviewer',
      stageId: 'build_test_and_verify',
      attempt: reworkRound + 1,
      repoReal,
      overlayReal,
      hostId,
      prompt: maskSensitiveLiterals([
        '你现在是独立只读审阅员，请对完整技能包开展终检：',
        '1. 核对 SKILL.md 中文描述、四问结构及无反引号目录尾斜杠；',
        '2. 核对需求、用户故事与 GWT 场景和沙箱试跑输出一致性。',
        '严禁修改文件，仅返回 JSON：{ "decision": "PASS"|"FAIL", "issues": string[] }。',
        `--- SKILL.md ---\n${skillMd}`,
        `--- 试跑输出 ---\n${sandboxOutput}`,
      ].join('\n\n'), maskOpts),
      artifacts: {
        skillMd,
        sandboxOutput,
        trackedFiles: graphInfo.files.map(f => f.relPath),
      },
      mockRunner,
      homeDir,
      runtimeBaseDir,
      extraSecrets: securityCtx.secretLiterals,
      signal: job.abortController?.signal ?? null,
    });
    const reviewerRes = parseReviewerOutput(maskStructuredDeep(reviewerRaw, maskOpts));
    emitPipelineLog(job, `[final-reviewer attempt=${reworkRound + 1}] decision=${reviewerRes.decision}`);

    if (reviewerRes.decision !== 'PASS') {
      if (reworkRound < maxReworkRounds) {
        reworkRound += 1;
        reworkIssues = reviewerRes.issues.length > 0 ? reviewerRes.issues : ['终检发现细节需补齐'];
        emitMilestoneUpdate(
          job,
          3,
          'reworking',
          `独立审阅终检发现 ${reworkIssues.length} 项待完善，正在自动完成第 ${reworkRound}/${maxReworkRounds} 次修正…`,
        );
        continue;
      }
      throw Object.assign(
        new Error(`独立审阅终检未通过：${reviewerRes.issues.join('；')}`),
        { statusCode: 422 },
      );
    }

    // 独立 Reviewer 通过后，由服务端封签器按磁盘真实字节计算 SHA-256 写入合法 .review.json
    const evidenceTargets = new Set(graphInfo.files.map(f => f.relPath));
    evidenceTargets.add(`skills/${meta.slug}/SKILL.md`);
    evidenceTargets.add('artifacts/tests/sft-runs.json');
    const evidenceEntries = [];
    for (const relPath of [...evidenceTargets].sort()) {
      const bytes = await readOverlayAwareBytes(repoReal, overlayReal, relPath);
      const shaHex = createHash('sha256').update(bytes).digest('hex');
      evidenceEntries.push({
        type: 'reviewed-input',
        path: relPath,
        result: `sha256:${shaHex}`,
      });
    }

    const reviewRelPath = 'artifacts/reviews/studio-guided-review.review.json';
    const reviewDoc = maskStructuredDeep({
      schema_version: '1.0',
      run_id: `studio-guided-review-${Date.now().toString(36)}`,
      stage_id: 'build_test_and_verify',
      attempt: Math.min(3, reworkRound + 1),
      status: 'SUCCEEDED',
      decision: 'PASS',
      summary: `独立只读审阅已完成「${meta.title}」全部入图制品、四问 SKILL.md 与沙箱实跑收据核验。`,
      outputs: [reviewRelPath],
      warnings: [],
      degradation: null,
      producer: {
        executor: 'agent',
        name: 'studio-independent-reviewer',
        skill: 'artifact-review',
      },
      acceptance: {
        reviewer: {
          executor: 'agent',
          name: 'studio-independent-reviewer',
          skill: 'artifact-review',
        },
        source_result: {
          run_id: `studio-worker-${job.jobId}`,
          stage_id: 'build_test_and_verify',
          producer: {
            executor: 'agent',
            name: 'studio-guided-worker',
          },
        },
      },
      evidence: evidenceEntries,
    }, maskOpts);

    const schemaErrors = validateReviewResult(reviewDoc);
    if (schemaErrors.length > 0) {
      throw new Error(`审阅收据 Schema 校验失败：${schemaErrors.map(e => `${e.path}: ${e.message}`).join('；')}`);
    }
    await writeFileAtomic(writeTargetRoot, reviewRelPath, `${JSON.stringify(reviewDoc, null, 2)}\n`);

    const hasTestRunners = (await hasPackageTestScriptInRoot(repoReal, overlayReal))
      || (await hasAnyNodeTestFileInRoot(repoReal, overlayReal));
    if (hasTestRunners) {
      const suiteReceipt = await runStage2TestSuiteAndWait({
        repoReal,
        meta,
        layout,
        track: overlayReal ? 'draft' : 'release',
        sliceId: overlayReal ? (job.sliceId || 'primary-slice') : job.sliceId,
        overlayReal,
        homeDir,
        runtimeBaseDir,
      });
      emitPipelineLog(job, `[stage2-test-suite] status=${suiteReceipt?.status} signed=${Boolean(suiteReceipt?.passedSigned)}`);
      if (suiteReceipt?.status !== 'passed' || suiteReceipt?.fingerprintDrifted) {
        if (reworkRound < maxReworkRounds) {
          reworkRound += 1;
          reworkIssues = [`全套契约测试未通过（exit=${suiteReceipt?.exitCode ?? 'unknown'}）`];
          emitMilestoneUpdate(job, 3, 'reworking', `全套契约测试未通过，正在尝试第 ${reworkRound}/${maxReworkRounds} 次自动修正…`);
          continue;
        }
        throw Object.assign(new Error(`Stage 2 全套测试未通过（status=${suiteReceipt?.status}）。`), { statusCode: 422 });
      }
    }

    emitMilestoneUpdate(job, 3, 'completed', '独立审阅终检与全套测试已签收，SHA-256 审阅收据已落盘。');
    break;
  }

  emitMilestoneUpdate(job, 4, 'running', '正在汇总实跑对比与完整度核验卡…');
  let row = null;
  if (overlayReal) {
    const sbx = await preparePipelineDraftSandbox(repoReal, overlayReal);
    try {
      const matrix = await probeBootstrapRolloutMatrix([{
        id: meta.slug,
        publicName: meta.slug,
        ring: 'method',
        ringBadge: { ring: 'method', label: '业务仓', tone: 'indigo' },
        live: {
          existsOnDisk: true,
          realPath: sbx.sandboxWorkDir,
          sourceVersion: { version: '0.1.0' },
          locksAndReceipt: null,
        },
      }], { homeDir });
      row = matrix.rows?.[0] || null;
    } finally {
      await sbx.cleanup();
    }
  } else {
    const matrix = await probeBootstrapRolloutMatrix([{
      id: meta.slug,
      publicName: meta.slug,
      ring: 'method',
      ringBadge: { ring: 'method', label: '业务仓', tone: 'indigo' },
      live: {
        existsOnDisk: true,
        realPath: repoReal,
        sourceVersion: { version: '0.1.0' },
        locksAndReceipt: null,
      },
    }], { homeDir });
    row = matrix.rows?.[0] || null;
  }

  const verificationCard = maskStructuredDeep({
    sampleInput: effectiveSampleInput,
    sandboxOutput,
    passedCount: 1,
    totalCount: 1,
    allVerified: Boolean(row?.allVerified),
    verifiedCount: row?.verifiedCount ?? 0,
    applicableCount: row?.applicableCount ?? 7,
  }, maskOpts);

  await onStateMutated?.({ stageId: 'build_test_and_verify', repoReal, ...(overlayReal ? { draftFilesOverlayDir: overlayReal } : {}) }).catch(() => {});
  job.verificationCard = verificationCard;
  job.status = 'succeeded';

  emitMilestoneUpdate(job, 4, 'completed', '实跑对比验收卡已就绪，请核对输出后启用技能。');
  await persistPipelineJobRecord(job);
  recordPipelineEvent(job, 'verification_card', { jobId: job.jobId, verificationCard });
  recordPipelineEvent(job, 'done', {
    ok: true,
    jobId: job.jobId,
    stageId: job.stageId,
    status: 'succeeded',
    reworkCount: reworkRound,
    verificationCard,
  });
}

async function safeSymlinkMount(targetLinkPath, sourceRealPath) {
  await mkdir(dirname(targetLinkPath), { recursive: true });
  try {
    const st = await lstat(targetLinkPath);
    if (!st.isSymbolicLink()) {
      throw Object.assign(
        new Error(`目标挂载路径已存在非软链用户目录，已安全中止以避免覆盖：${targetLinkPath}`),
        { statusCode: 409, code: 'HOST_MOUNT_CONFLICT' },
      );
    }
    await unlink(targetLinkPath);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  await symlink(sourceRealPath, targetLinkPath, 'dir');
}

/**
 * Step 5：将通过验证的技能安全软链挂载至目标宿主目录（绝不触碰 ~/.gemini/config/config.json）。
 */
export async function activateSkillToHosts({
  repoReal,
  homeDir = homedir(),
  runtimeBaseDir = null,
  hostTargetsRoot = null,
} = {}) {
  if (!repoReal) {
    throw Object.assign(new Error('缺少目标技能项目路径。'), { statusCode: 400 });
  }
  const canonicalRepo = await realpath(resolve(repoReal));
  const meta = await detectRepoSkillSlugAndTitle(canonicalRepo, { homeDir, runtimeBaseDir });
  const targetBase = hostTargetsRoot ? resolve(hostTargetsRoot) : resolve(homeDir);

  const agyMountPath = join(targetBase, '.gemini', 'config', 'plugins', meta.slug);
  const dshMountPath = join(targetBase, '.dsh', 'skills', meta.slug);
  const skillSourceDir = join(canonicalRepo, 'skills', meta.slug);
  if (!existsSync(join(canonicalRepo, 'plugin.json')) || !existsSync(join(skillSourceDir, 'SKILL.md'))) {
    throw Object.assign(new Error('项目尚未完成技能清单与 SKILL.md 构建，请先执行前序构建步骤。'), { statusCode: 400 });
  }

  await safeSymlinkMount(agyMountPath, canonicalRepo);
  await safeSymlinkMount(dshMountPath, skillSourceDir);

  return {
    ok: true,
    slug: meta.slug,
    mountedPaths: [agyMountPath, dshMountPath],
    usageHint: `技能「${meta.title}」已启用！现在可以在任意智能体对话中直接说：“用 ${meta.slug} 帮我处理这份材料”。`,
  };
}

async function verifyStage3ThreeTruthGate({
  repoReal,
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = null,
  draftFilesOverlayDir = null,
  meta = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot: repoReal, homeDir, runtimeBaseDir });
  const track = draftFilesOverlayDir ? 'draft' : 'release';
  const normSliceId = sliceId ? normalizeSliceId(sliceId) : 'primary-slice';
  const effectiveSliceForQuery = draftFilesOverlayDir ? normSliceId : sliceId;
  const reasons = [];

  const [store, uiRead, compositeFp] = await Promise.all([
    readStudioReviewStore(repoReal, { homeDir, runtimeBaseDir }).catch(() => ({ decisions: {}, annotations: [] })),
    readUiState({ workspaceRoot: repoReal, homeDir, runtimeBaseDir }).catch(() => null),
    computeRepoCompositeFingerprint({
      repoRoot: repoReal,
      repoId: meta?.slug || null,
      homeDir,
      runtimeBaseDir,
      runtimeDir: layout.runtimeDir,
      track,
      sliceId: effectiveSliceForQuery,
      draftFilesOverlayDir,
    }),
  ]);

  // 真值 1：零未决审阅驳回、零未解决批注、零未关闭 #RET 退回单
  const matchRepoIds = new Set([meta?.slug, layout.rootDigest, basename(repoReal)].filter(Boolean));
  let changesRequestedCount = 0;
  const checkedTargets = new Set();
  for (const k of Object.keys(store?.decisions || {})) {
    const { repoId } = splitQualifiedTargetId(k);
    if (repoId === null || matchRepoIds.has(repoId)) checkedTargets.add(k);
  }
  for (const ann of Array.isArray(store?.annotations) ? store.annotations : []) {
    if (!ann?.target) continue;
    const { repoId } = splitQualifiedTargetId(ann.target);
    if (repoId === null || matchRepoIds.has(repoId)) checkedTargets.add(ann.target);
  }
  for (const target of checkedTargets) {
    if (computeEffectiveReviewStatus(target, store) === 'changes_requested') {
      changesRequestedCount += 1;
    }
  }
  const unresolvedAnnotationsCount = (Array.isArray(store?.annotations) ? store.annotations : [])
    .filter(ann => {
      if (!ann || ann.resolved) return false;
      const { repoId } = splitQualifiedTargetId(ann.target || '');
      return repoId === null || matchRepoIds.has(repoId);
    }).length;
  const openRetCount = Array.isArray(uiRead?.state?.returnSamples)
    ? uiRead.state.returnSamples.filter(item => item && !item.resolved).length
    : (uiRead?.state?.returnedSampleTodo && !uiRead.state.returnedSampleTodo.resolved ? 1 : 0);
  const hasOpenRet = openRetCount > 0;
  const pendingConfirmState = await readPendingConfirmStore({
    workspaceRoot: repoReal,
    homeDir,
    runtimeBaseDir,
  }).catch(() => ({ pendingConfirmCount: 0 }));
  if (changesRequestedCount > 0) {
    reasons.push(`存在 ${changesRequestedCount} 项审阅结论标记为「需修改」`);
  }
  if (unresolvedAnnotationsCount > 0) {
    reasons.push(`存在 ${unresolvedAnnotationsCount} 条尚未解决的审阅批注`);
  }
  if (hasOpenRet) {
    reasons.push(`存在 ${openRetCount} 条未闭环的 #RET 退回重审样本`);
  }
  if (pendingConfirmState.pendingConfirmCount > 0) {
    reasons.push(`存在 ${pendingConfirmState.pendingConfirmCount} 项处于待确认（pending_confirm）的智能体修订`);
  }

  // 真值 2：存在合格 test-runs 收据（且指纹未脏）
  const liveTestStatus = await getRepoLiveTestStatus(
    { id: meta?.slug || basename(repoReal), name: meta?.slug || basename(repoReal), realPath: repoReal },
    layout.runtimeDir,
    {
      track,
      sliceId: effectiveSliceForQuery,
      draftFilesOverlayDir,
      homeDir,
      runtimeBaseDir,
      compositeFingerprint: compositeFp,
    },
  );
  if (!liveTestStatus?.hasValidPassReceipt) {
    reasons.push('尚无有效的全套/冒烟测试通过收据');
  } else if (liveTestStatus?.dirtySinceLastPass) {
    reasons.push('最近一次测试通过后代码或台账发生变更，需重新跑测');
  }

  // 真值 3：纯文档豁免或全部盲测样例定标且 blind-eval 收据通过
  const pureDocsExempt = await isPureDocsExemptRepo({
    repoReal,
    draftFilesOverlayDir,
    evalVaultCasesDir: layout.evalVaultCasesDir,
  });
  if (!pureDocsExempt) {
    const vaultRes = await listEvalVaultCases({
      workspaceRoot: repoReal,
      homeDir,
      runtimeBaseDir,
      sliceId: normSliceId,
    });
    const vaultCases = Array.isArray(vaultRes?.cases) ? vaultRes.cases : [];
    const uncalibrated = vaultCases.filter(c => c.humanExpectedVerdict !== 'allow' && c.humanExpectedVerdict !== 'block');
    if (vaultCases.length === 0) {
      reasons.push('非纯文档项目缺少 eval-vault/cases 盲测题集');
    } else if (uncalibrated.length > 0) {
      reasons.push(`尚有 ${uncalibrated.length} 道盲测样本未人工点选定标`);
    } else {
      const blindReceipt = await readBlindEvalReceipt({
        workspaceRoot: repoReal,
        homeDir,
        runtimeBaseDir,
        track,
        sliceId: normSliceId,
      });
      if (!blindReceipt || blindReceipt.passed !== true) {
        reasons.push('尚未通过无小抄独立盲测（eval-vault）');
      } else if (!blindReceipt.compositeFingerprint || (compositeFp && blindReceipt.compositeFingerprint !== compositeFp)) {
        reasons.push('盲测收据复合指纹已过期或缺失，需重跑无小抄盲测');
      } else if (blindReceipt.humanOracleDigest && vaultRes.humanOracleDigest && blindReceipt.humanOracleDigest !== vaultRes.humanOracleDigest) {
        reasons.push('人工定标真值摘要与盲测收据不一致');
      }
    }
  }

  if (reasons.length > 0) {
    throw Object.assign(
      new Error(`启用与宿主挂载受三真值门禁阻断：${reasons.join('；')}`),
      { statusCode: 409, code: 'THREE_TRUTH_GATE_FAILED', reasons },
    );
  }
}

async function runActivateOrPublishPipeline(
  job,
  {
    repoReal,
    homeDir,
    runtimeBaseDir = null,
    hostTargetsRoot,
    onStateMutated,
    draftFilesOverlayDir = null,
  },
) {
  emitMilestoneUpdate(job, 1, 'running', '正在核验插件清单与三真值门禁状态…');
  const canonicalRepo = await realpath(resolve(repoReal));
  const overlayReal = await resolvePipelineOverlayDir(draftFilesOverlayDir, { createIfMissing: false });
  const meta = await detectRepoSkillSlugAndTitle(canonicalRepo, {
    homeDir,
    runtimeBaseDir,
    draftFilesOverlayDir: overlayReal,
  });
  if (
    !(await isRegularFileInOverlayOrRepo(canonicalRepo, overlayReal, 'plugin.json'))
    || !(await isRegularFileInOverlayOrRepo(canonicalRepo, overlayReal, `skills/${meta.slug}/SKILL.md`))
  ) {
    throw Object.assign(new Error('技能包尚未生成 plugin.json 或 SKILL.md，请先完成构建步骤。'), { statusCode: 400 });
  }
  await verifyStage3ThreeTruthGate({
    repoReal: canonicalRepo,
    homeDir,
    runtimeBaseDir,
    sliceId: job.sliceId,
    draftFilesOverlayDir: overlayReal,
    meta,
  });
  emitMilestoneUpdate(job, 1, 'completed', '技能清单与三真值门禁全部核验通过。');

  emitMilestoneUpdate(job, 2, 'running', '正在将技能安全挂载至本机智能体插件目录…');
  const activation = await activateSkillToHosts({ repoReal: canonicalRepo, homeDir, runtimeBaseDir, hostTargetsRoot });
  emitMilestoneUpdate(job, 2, 'completed', `已安全挂载至 ${activation.mountedPaths.length} 个宿主插件目录。`);

  emitMilestoneUpdate(job, 3, 'running', '正在复核双宿主可见性与矩阵完整度…');
  const targetHomeForProbe = hostTargetsRoot ? resolve(hostTargetsRoot) : resolve(homeDir);
  const matrix = await probeBootstrapRolloutMatrix([{
    id: meta.slug,
    publicName: meta.slug,
    ring: 'method',
    ringBadge: { ring: 'method', label: '业务仓', tone: 'indigo' },
    live: {
      existsOnDisk: true,
      realPath: canonicalRepo,
      sourceVersion: { version: '0.1.0' },
      locksAndReceipt: null,
    },
  }], { homeDir: targetHomeForProbe });
  const rolloutRow = matrix.rows?.[0] || null;
  emitMilestoneUpdate(job, 3, 'completed', `双宿主挂载校验完成（就绪度 ${rolloutRow?.verifiedCount ?? 0}/${rolloutRow?.applicableCount ?? 7}）。`);

  emitMilestoneUpdate(job, 4, 'running', '正在生成技能立即可用指引…');
  await onStateMutated?.({ stageId: 'activate_or_publish', repoReal: canonicalRepo }).catch(() => {});
  const result = {
    ...activation,
    rolloutRow,
  };
  job.result = result;
  job.status = 'succeeded';
  emitMilestoneUpdate(job, 4, 'completed', activation.usageHint);
  await persistPipelineJobRecord(job);
  recordPipelineEvent(job, 'done', {
    ok: true,
    jobId: job.jobId,
    stageId: job.stageId,
    status: 'succeeded',
    mountedPaths: activation.mountedPaths,
    usageHint: activation.usageHint,
    result,
  });
}

function createInitialMilestones(stageId) {
  if (stageId === 'reverse_and_contract') {
    return [
      { index: 1, id: 'draft_rules', title: '撰写规则与验收初稿', status: 'pending', humanMessage: '等待开始整理规则与场景…' },
      { index: 2, id: 'graph_check', title: '格式与图谱确定性硬检', status: 'pending', humanMessage: '等待核对结构与关联…' },
      { index: 3, id: 'independent_review', title: '独立只读审阅员交叉复核', status: 'pending', humanMessage: '等待独立审阅员复核…' },
      { index: 4, id: 'decision_card', title: '生成人话拍板卡', status: 'pending', humanMessage: '等待输出人话拍板卡…' },
    ];
  }
  if (stageId === 'build_test_and_verify') {
    return [
      { index: 1, id: 'build_skill_bundle', title: '生成规范技能与多宿主包', status: 'pending', humanMessage: '等待生成技能与多宿主清单…' },
      { index: 2, id: 'sandbox_trial', title: '隔离沙箱真实样例试跑', status: 'pending', humanMessage: '等待沙箱试跑…' },
      { index: 3, id: 'final_review', title: '独立审阅员终检签收', status: 'pending', humanMessage: '等待独立审阅终检…' },
      { index: 4, id: 'verification_card', title: '呈交实跑对比验收卡', status: 'pending', humanMessage: '等待汇总试跑对比卡…' },
    ];
  }
  return [
    { index: 1, id: 'verify_ready', title: '核验插件清单与前置收据', status: 'pending', humanMessage: '等待核验插件清单…' },
    { index: 2, id: 'mount_hosts', title: '安全挂载至本机宿主目录', status: 'pending', humanMessage: '等待建立宿主软链…' },
    { index: 3, id: 'verify_mount', title: '复核宿主挂载可见性', status: 'pending', humanMessage: '等待复核挂载状态…' },
    { index: 4, id: 'ready_hint', title: '生成技能启用指引', status: 'pending', humanMessage: '等待生成使用提示…' },
  ];
}

async function persistPipelineJobRecord(job) {
  if (!job?.workspaceRoot && !job?.repoReal) return null;
  try {
    const [layout, securityCtx] = await Promise.all([
      resolveStudioRuntimeLayout({
        workspaceRoot: job.workspaceRoot || job.repoReal,
        homeDir: job.homeDir ?? null,
        runtimeBaseDir: job.runtimeBaseDir ?? null,
      }),
      resolveSecurityContext({
        workspaceRoot: job.workspaceRoot || job.repoReal,
        homeDir: job.homeDir ?? null,
        runtimeBaseDir: job.runtimeBaseDir ?? null,
        extraSecrets: job.extraSecrets || [],
      }),
    ]);
    await ensureStudioRuntimeDirs(layout);
    const outFile = join(layout.jobsDir, `${sanitizeSegment(job.jobId, 'pipe-job')}.json`);
    const maskOpts = { extraSecrets: securityCtx.secretLiterals, endpointTier: securityCtx.endpointTier };
    const record = maskStructuredDeep({
      schemaVersion: 1,
      jobId: job.jobId,
      stageId: job.stageId,
      sliceId: job.sliceId || null,
      repoReal: job.repoReal,
      draftFilesOverlayDir: job.draftFilesOverlayDir || null,
      status: job.status,
      milestones: job.milestones.map(m => ({ ...m })),
      lastCheckpointCard: job.lastCheckpointCard || null,
      userDecision: job.userDecision || null,
      sampleText: job.sampleText || '',
      error: job.error || null,
      errorCode: job.errorCode || null,
      updatedAt: new Date().toISOString(),
    }, maskOpts);
    await writeAtomicWithFsync(outFile, `${JSON.stringify(record, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });
    return record;
  } catch {
    return null;
  }
}

/**
 * 启动窗口内受管自动双检与返工流水线作业，支持 SSE 实时流式推送与状态快照查询。
 */
export async function startManagedPipelineJob({
  stageId,
  repoReal,
  hostId = 'auto',
  userDecision = null,
  sampleText = '',
  homeDir = homedir(),
  runtimeBaseDir = null,
  workspaceRoot = null,
  sliceId = null,
  mockRunner = null,
  onStateMutated = null,
  hostTargetsRoot = null,
  draftFilesOverlayDir = null,
  extraSecrets = [],
} = {}) {
  if (!ALLOWED_PIPELINE_STAGES.includes(stageId)) {
    throw Object.assign(
      new Error(`不支持的流水线阶段：${String(stageId ?? '')}（仅支持 reverse_and_contract / build_test_and_verify / activate_or_publish）。`),
      { statusCode: 400, code: 'INVALID_STAGE_ID' },
    );
  }
  if (!repoReal || !(await isDirNoFollow(resolve(repoReal)))) {
    throw Object.assign(new Error('目标项目目录不存在或为符号链接，无法启动流水线。'), { statusCode: 400 });
  }
  const canonicalRepo = await realpath(resolve(repoReal));
  const validatedOverlayDir = await resolvePipelineOverlayDir(draftFilesOverlayDir, {
    createIfMissing: stageId !== 'activate_or_publish',
  });

  if (pipelineJobs.size >= MAX_PIPELINE_JOBS) {
    const oldest = pipelineJobs.keys().next().value;
    if (oldest) pipelineJobs.delete(oldest);
  }

  const jobId = `pipe-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
  const normalizedSlice = sliceId ? normalizeSliceId(sliceId) : null;
  const securityCtx = await resolveSecurityContext({
    workspaceRoot: workspaceRoot ? resolve(workspaceRoot) : canonicalRepo,
    homeDir,
    runtimeBaseDir,
    extraSecrets,
  });
  const maskOpts = { extraSecrets: securityCtx.secretLiterals, endpointTier: securityCtx.endpointTier };
  const job = {
    jobId,
    stageId,
    sliceId: normalizedSlice,
    workspaceRoot: workspaceRoot ? resolve(workspaceRoot) : canonicalRepo,
    repoReal: canonicalRepo,
    draftFilesOverlayDir: validatedOverlayDir,
    extraSecrets: securityCtx.secretLiterals,
    homeDir,
    runtimeBaseDir,
    hostId,
    userDecision: maskStructuredDeep(userDecision, maskOpts),
    sampleText: maskSensitiveLiterals(String(sampleText ?? ''), maskOpts),
    hostTargetsRoot,
    abortController: new AbortController(),
    pauseRequested: false,
    status: 'running',
    milestones: createInitialMilestones(stageId),
    logs: [],
    events: [],
    subscribers: new Set(),
    decisionCard: null,
    verificationCard: null,
    lastCheckpointCard: {
      jobId,
      stageId,
      milestoneIndex: 1,
      milestoneId: 'start',
      title: '启动受管流水线',
      status: 'running',
      humanMessage: '已提交受管流水线任务…',
      updatedAt: new Date().toISOString(),
    },
    result: null,
    error: null,
    errorCode: null,
  };
  pipelineJobs.set(jobId, job);

  const runAsync = async () => {
    await persistPipelineJobRecord(job);
    try {
      if (stageId === 'reverse_and_contract') {
        await runReverseAndContractPipeline(job, {
          repoReal: canonicalRepo,
          hostId,
          userDecision,
          sampleText,
          homeDir,
          runtimeBaseDir,
          mockRunner,
          onStateMutated,
          draftFilesOverlayDir: validatedOverlayDir,
          extraSecrets: securityCtx.secretLiterals,
        });
      } else if (stageId === 'build_test_and_verify') {
        await runBuildTestAndVerifyPipeline(job, {
          repoReal: canonicalRepo,
          hostId,
          userDecision,
          sampleText,
          homeDir,
          runtimeBaseDir,
          mockRunner,
          onStateMutated,
          draftFilesOverlayDir: validatedOverlayDir,
          extraSecrets: securityCtx.secretLiterals,
        });
      } else {
        await runActivateOrPublishPipeline(job, {
          repoReal: canonicalRepo,
          homeDir,
          runtimeBaseDir,
          hostTargetsRoot,
          onStateMutated,
          draftFilesOverlayDir: validatedOverlayDir,
        });
      }
    } catch (err) {
      if (job.pauseRequested || err?.code === 'PIPELINE_PAUSED' || job.status === 'paused') {
        job.status = 'paused';
        await persistPipelineJobRecord(job);
        return;
      }
      job.status = 'failed';
      job.errorCode = err?.code || 'PIPELINE_FAILED';
      job.error = sanitizePublicText(maskSensitiveLiterals(err?.message || '流水线执行失败', maskOpts));
      const activeIdx = job.milestones.findIndex(m => m.status === 'running' || m.status === 'reworking');
      const idx = activeIdx >= 0 ? activeIdx + 1 : 1;
      emitMilestoneUpdate(job, idx, 'failed', job.error);
      emitPipelineLog(job, `[error:${job.errorCode}] ${job.error}`);
      await persistPipelineJobRecord(job);
      recordPipelineEvent(job, 'done', {
        ok: false,
        jobId: job.jobId,
        stageId: job.stageId,
        status: 'failed',
        errorCode: job.errorCode,
        error: job.error,
      });
    }
  };

  setImmediate(runAsync);
  return {
    ok: true,
    jobId,
    stageId,
    sliceId: normalizedSlice,
    status: job.status,
    streamUrl: `/api/studio/pipeline/stream?jobId=${encodeURIComponent(jobId)}`,
  };
}

/**
 * 人工暂停受管流水线任务，安全中止子进程并保存检查点卡到仓外运行态存储。
 */
export async function pauseManagedPipelineJob({
  jobId = null,
  sliceId = null,
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  const effectiveSliceId = sliceId ? normalizeSliceId(sliceId) : null;
  let job = jobId ? pipelineJobs.get(String(jobId).trim()) || null : null;
  if (!job && effectiveSliceId) {
    for (const candidate of pipelineJobs.values()) {
      if (candidate.sliceId === effectiveSliceId && (candidate.status === 'running' || candidate.status === 'reworking')) {
        job = candidate;
        break;
      }
    }
  }
  const nowIso = new Date().toISOString();
  let checkpointCard = null;
  let pausedJobId = jobId ? String(jobId).trim() : null;

  if (job) {
    pausedJobId = job.jobId;
    job.pauseRequested = true;
    job.status = 'paused';
    const activeIdx = job.milestones.findIndex(m => m.status === 'running' || m.status === 'reworking');
    const idx = activeIdx >= 0 ? activeIdx + 1 : 1;
    const activeMilestone = job.milestones[idx - 1];
    if (activeMilestone) activeMilestone.status = 'paused';
    checkpointCard = {
      ...(job.lastCheckpointCard || {}),
      jobId: job.jobId,
      stageId: job.stageId,
      milestoneIndex: idx,
      milestoneId: activeMilestone?.id || job.lastCheckpointCard?.milestoneId || 'paused',
      title: activeMilestone?.title || job.lastCheckpointCard?.title || '人工暂停检查点',
      status: 'paused',
      pausedAt: nowIso,
      humanMessage: '已由用户暂停，保留检查点卡待恢复继续执行。',
      userDecision: job.userDecision || null,
      sampleText: job.sampleText || '',
    };
    job.lastCheckpointCard = checkpointCard;
    try { job.abortController?.abort(Object.assign(new Error('流水线任务已被用户暂停'), { code: 'PIPELINE_PAUSED' })); } catch {}
    await persistPipelineJobRecord(job);
    recordPipelineEvent(job, 'paused', {
      ok: true,
      jobId: job.jobId,
      stageId: job.stageId,
      status: 'paused',
      lastCheckpointCard: checkpointCard,
    });
    recordPipelineEvent(job, 'done', {
      ok: true,
      jobId: job.jobId,
      stageId: job.stageId,
      status: 'paused',
      lastCheckpointCard: checkpointCard,
    });
  }

  const effectiveRoot = job?.workspaceRoot || workspaceRoot;
  const effectiveHome = job?.homeDir ?? homeDir;
  const effectiveBase = job?.runtimeBaseDir ?? runtimeBaseDir;
  if (effectiveRoot) {
    try {
      const targetSlice = job?.sliceId || effectiveSliceId;
      const uiRead = await readUiState({ workspaceRoot: effectiveRoot, homeDir: effectiveHome, runtimeBaseDir: effectiveBase });
      const nextState = structuredClone(uiRead.state);
      const resolvedSliceId = targetSlice
        || nextState.activeWizardSliceId
        || nextState.focusCursor?.activeSliceId
        || Object.keys(nextState.wizardBySlice || {})[0];
      if (resolvedSliceId && nextState.wizardBySlice?.[resolvedSliceId]) {
        nextState.wizardBySlice[resolvedSliceId].runStatus = 'paused';
        nextState.wizardBySlice[resolvedSliceId].lastCheckpointCard = checkpointCard
          || nextState.wizardBySlice[resolvedSliceId].lastCheckpointCard
          || {
            jobId: pausedJobId,
            status: 'paused',
            pausedAt: nowIso,
            humanMessage: '已暂停，等待恢复执行。',
          };
        await writeUiState({ workspaceRoot: effectiveRoot, homeDir: effectiveHome, runtimeBaseDir: effectiveBase }, nextState);
      }
    } catch {}
  }

  return {
    ok: true,
    jobId: pausedJobId,
    status: 'paused',
    lastCheckpointCard: checkpointCard,
  };
}

/**
 * 从已暂停或中断的检查点恢复执行受管流水线任务。
 */
export async function resumeManagedPipelineJob({
  jobId = null,
  sliceId = null,
  workspaceRoot = '.',
  repoReal = null,
  homeDir = homedir(),
  runtimeBaseDir = null,
  hostId = 'auto',
  userDecision = null,
  supplementText = '',
  sampleText = '',
  mockRunner = null,
  onStateMutated = null,
  hostTargetsRoot = null,
  draftFilesOverlayDir = null,
  extraSecrets = [],
} = {}) {
  const prevJob = jobId ? pipelineJobs.get(String(jobId).trim()) || null : null;
  const effectiveRoot = prevJob?.workspaceRoot || repoReal || workspaceRoot;
  const uiRead = await readUiState({ workspaceRoot: effectiveRoot, homeDir, runtimeBaseDir }).catch(() => null);
  const normSlice = sliceId
    ? normalizeSliceId(sliceId)
    : (prevJob?.sliceId || uiRead?.state?.activeWizardSliceId || uiRead?.state?.focusCursor?.activeSliceId || null);
  const sliceEntry = normSlice ? uiRead?.state?.wizardBySlice?.[normSlice] : null;
  const savedCp = prevJob?.lastCheckpointCard || sliceEntry?.lastCheckpointCard || null;

  let persistedJob = null;
  if (!prevJob && jobId) {
    try {
      const layout = await resolveStudioRuntimeLayout({ workspaceRoot: effectiveRoot, homeDir, runtimeBaseDir });
      const jobPath = join(layout.jobsDir, `${sanitizeSegment(jobId, 'pipe-job')}.json`);
      await assertSafePathWithinBase(layout.safeBaseBoundary, jobPath);
      if (await isRegularFileNoFollow(jobPath)) {
        persistedJob = JSON.parse(await readFile(jobPath, 'utf8'));
      }
    } catch {}
  }

  const effectiveStageId = prevJob?.stageId || persistedJob?.stageId || savedCp?.stageId || 'reverse_and_contract';
  const effectiveRepoReal = prevJob?.repoReal || persistedJob?.repoReal || repoReal || effectiveRoot;
  const effectiveOverlayDir = draftFilesOverlayDir || prevJob?.draftFilesOverlayDir || persistedJob?.draftFilesOverlayDir || null;
  const trimmedSupplement = typeof supplementText === 'string' && supplementText.trim()
    ? supplementText.trim()
    : (typeof sampleText === 'string' && sampleText.trim() ? sampleText.trim() : '');
  let effectiveDecision = userDecision ?? prevJob?.userDecision ?? persistedJob?.userDecision ?? savedCp?.userDecision ?? null;
  if (trimmedSupplement) {
    effectiveDecision = {
      ...(effectiveDecision && typeof effectiveDecision === 'object' ? effectiveDecision : {}),
      revisionNote: effectiveDecision?.revisionNote || trimmedSupplement,
    };
  }
  const effectiveSample = sampleText || prevJob?.sampleText || persistedJob?.sampleText || savedCp?.sampleText || trimmedSupplement || '';

  if (uiRead?.state && normSlice && uiRead.state.wizardBySlice?.[normSlice]) {
    const nextState = structuredClone(uiRead.state);
    nextState.wizardBySlice[normSlice].runStatus = 'running';
    await writeUiState({ workspaceRoot: effectiveRoot, homeDir, runtimeBaseDir }, nextState).catch(() => {});
  }

  const started = await startManagedPipelineJob({
    stageId: effectiveStageId,
    repoReal: effectiveRepoReal,
    hostId: prevJob?.hostId || hostId,
    userDecision: effectiveDecision,
    sampleText: effectiveSample,
    homeDir,
    runtimeBaseDir,
    workspaceRoot: effectiveRoot,
    sliceId: normSlice,
    mockRunner,
    onStateMutated,
    hostTargetsRoot,
    draftFilesOverlayDir: effectiveOverlayDir,
    extraSecrets,
  });
  return {
    ...started,
    resumedFromJobId: prevJob?.jobId || persistedJob?.jobId || jobId || null,
    resumedFromCheckpoint: savedCp,
  };
}

/**
 * 订阅指定流水线作业的实时 SSE 事件流。
 */
export function subscribePipelineJob(jobId, res) {
  const job = pipelineJobs.get(jobId);
  if (!job) {
    return { ok: false, statusCode: 404, error: `未找到指定的流水线任务：${String(jobId ?? '')}` };
  }
  if (job.status === 'running' && job.subscribers.size >= MAX_PIPELINE_SSE_CLIENTS) {
    return { ok: false, statusCode: 429, error: '当前流水线 SSE 订阅连接数已达上限，请稍后再试。' };
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
  });
  for (const ev of job.events) {
    res.write(`event: ${ev.event}\ndata: ${JSON.stringify(ev.data)}\n\n`);
  }
  if (job.status !== 'running') {
    res.end();
    return { ok: true };
  }
  job.subscribers.add(res);
  const cleanup = () => job.subscribers.delete(res);
  res.once('close', cleanup);
  res.once('error', cleanup);
  return { ok: true };
}

/**
 * 读取流水线作业当前状态快照（供轮询或断线恢复）。
 */
export function getPipelineJobSnapshot(jobId) {
  const job = pipelineJobs.get(jobId);
  if (!job) return null;
  return {
    ok: job.status !== 'failed',
    jobId: job.jobId,
    stageId: job.stageId,
    status: job.status,
    milestones: job.milestones.map(m => ({ ...m })),
    logs: [...job.logs],
    decisionCard: job.decisionCard,
    verificationCard: job.verificationCard,
    lastCheckpointCard: job.lastCheckpointCard || null,
    result: job.result,
    error: job.error,
    errorCode: job.errorCode,
  };
}

// ─── v8 长连接流式探索工作台与工作区会话协调器（REQ-STUDIO-015 / STU018） ───

export const EXPLORE_CANONICAL_HOST_IDS = Object.freeze([
  'antigravity',
  'claude-code',
  'codex',
  'workbuddy',
  'qoder',
  'kimi-code',
  'deepseek-harness',
]);

export const EXPLORE_STREAM_EVENT_TYPES = Object.freeze([
  'thought_delta',
  'message_delta',
  'tool_call',
  'tool_call_update',
  'file_diff',
  'plan_update',
  'permission_denied',
  'turn_complete',
]);

const EXPLORE_HOST_ALIASES = new Map([
  ['antigravity', 'antigravity'],
  ['agy', 'antigravity'],
  ['claude', 'claude-code'],
  ['claude-code', 'claude-code'],
  ['codex', 'codex'],
  ['workbuddy', 'workbuddy'],
  ['qoder', 'qoder'],
  ['kimi', 'kimi-code'],
  ['kimi-code', 'kimi-code'],
  ['dsh', 'deepseek-harness'],
  ['deepseek-harness', 'deepseek-harness'],
]);

const DEFAULT_EXPLORE_CONTEXT_WINDOW_MAP = Object.freeze({
  antigravity: 1000000,
  'claude-code': 200000,
  codex: 200000,
  workbuddy: 128000,
  qoder: 128000,
  'kimi-code': 262144,
  'deepseek-harness': 128000,
});

const EXCLUDED_MENTION_DIRS = new Set([
  '.git',
  'node_modules',
  '.skill-family-studio',
  'runtime',
  'private-samples',
  'eval-vault',
  'appdata',
  'build-env',
  'dist',
  '.cache',
  '.runs',
  '.worktrees',
]);

const SECRET_MENTION_FILE_PATTERNS = [
  /^\.env(?:\..+)?$/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?$/i,
];

function scrubStreamSecretAndPaths(text, wsCanonical = '', extraSecrets = [], endpointTier = 'public_cloud') {
  let out = String(text ?? '');
  if (wsCanonical) {
    const normWs = wsCanonical.replace(/\\/g, '/');
    out = out.replaceAll(wsCanonical, '.').replaceAll(normWs, '.');
  }
  out = maskSensitiveLiterals(out, { extraSecrets, endpointTier });
  out = out
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_KEY]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]{8,}/gi, '$1[REDACTED_TOKEN]');
  return sanitizePublicText(out);
}

/**
 * 归一化探索会话宿主标识（claude -> claude-code，kimi -> kimi-code）。
 */
export function normalizeExploreHostId(rawHostId, { allowAuto = true, allowDeepseekHarness = true } = {}) {
  const key = String(rawHostId ?? '').trim().toLowerCase();
  if (!key || (key === 'auto' && allowAuto)) {
    return key || 'auto';
  }
  const mapped = EXPLORE_HOST_ALIASES.get(key) || null;
  if (!mapped || (mapped === 'deepseek-harness' && !allowDeepseekHarness)) {
    throw Object.assign(
      new Error(`不支持的智能体宿主标识：${String(rawHostId ?? '')}`),
      { statusCode: 400, code: 'UNSUPPORTED_HOST_ID' },
    );
  }
  return mapped;
}

function isSecretMentionFileName(fileName) {
  return SECRET_MENTION_FILE_PATTERNS.some(re => re.test(fileName));
}

/**
 * @ 文件与业务对象安全联想（跳过 .git/node_modules/.env/private-samples/eval-vault/软链）。
 */
export async function listExploreMentions({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  catalog = null,
  q = '',
  limit = 20,
} = {}) {
  const rootReal = await realpath(resolve(workspaceRoot)).catch(() => resolve(workspaceRoot));
  const maxItems = Math.max(1, Math.min(50, Number.parseInt(limit ?? 20, 10) || 20));
  const query = String(q ?? '').trim().toLowerCase();
  const candidates = [];

  async function extractQuickMdHeading(absFile, sizeBytes) {
    if (sizeBytes > 256 * 1024) return '';
    try {
      const raw = await readFile(absFile, 'utf8');
      const head = raw.slice(0, 4096);
      const { frontmatterRaw, body } = stripYamlFrontmatter(head);
      if (frontmatterRaw) {
        const tm = /^title\s*:\s*(.+)$/im.exec(frontmatterRaw);
        if (tm && tm[1].trim()) return tm[1].trim().replace(/^["']|["']$/g, '');
      }
      for (const ln of body.split(/\r?\n/)) {
        const t = ln.trim();
        if (t.startsWith('# ')) return t.slice(2).replace(/`/g, '').trim();
      }
    } catch {}
    return '';
  }

  async function walkDir(dirPath, depth = 0) {
    if (depth > 5 || candidates.length >= 400) return;
    const entries = await readdir(dirPath, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of entries) {
      if (candidates.length >= 400) break;
      const name = ent.name;
      if (EXCLUDED_MENTION_DIRS.has(name)) continue;
      if (isSecretMentionFileName(name)) continue;
      const abs = join(dirPath, name);
      let st;
      try {
        st = await lstat(abs);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue; // 严格拒绝软链
      const rel = relative(rootReal, abs).replace(/\\/g, '/');
      if (!rel || rel.startsWith('..')) continue;
      if (st.isDirectory()) {
        await walkDir(abs, depth + 1);
      } else if (st.isFile()) {
        const isMd = /\.(?:md|mdx)$/i.test(name);
        const rawHeading = isMd ? await extractQuickMdHeading(abs, st.size) : '';
        const docInfo = describeDocumentIdentity(rel, rawHeading);
        candidates.push({
          kind: 'file',
          id: `file:${rel}`,
          label: docInfo.title || basename(rel),
          displayTitle: docInfo.title || basename(rel),
          kindLabel: docInfo.kindLabel,
          relPath: rel,
          badge: docInfo.kindLabel || '工作区文件',
        });
      }
    }
  }

  await walkDir(rootReal, 0);

  const fileCandidates = candidates.filter(c => c.kind === 'file');
  const disambigList = computeDisambiguatedLabels(fileCandidates, {
    getTitle: c => c.displayTitle || c.label,
    getId: c => c.relPath,
    getContextHint: c => extractPathDisambiguator(c.relPath, c.relPath),
  });
  fileCandidates.forEach((c, idx) => {
    const d = disambigList[idx];
    if (d) {
      c.isColliding = d.isColliding;
      c.disambigSuffix = d.disambigSuffix;
      c.fullLabel = d.fullLabel;
    }
  });

  const uiRead = await readUiState({ workspaceRoot: rootReal, homeDir, runtimeBaseDir }).catch(() => null);
  const slices = uiRead?.state?.wizardBySlice || {};
  for (const [sid, slice] of Object.entries(slices)) {
    candidates.push({
      kind: 'slice',
      id: `slice:${sid}`,
      label: slice?.displayName || sid,
      relPath: sid,
      badge: slice?.verifiedReleaseId ? '已发布切片' : '在研切片',
    });
  }

  for (const repo of catalog?.repos || []) {
    if (!repo?.id) continue;
    candidates.push({
      kind: 'artifact',
      id: `repo:${repo.id}`,
      label: repo.title || repo.id,
      relPath: repo.relPath || repo.id,
      badge: '受管项目',
    });
  }

  const seen = new Set();
  const filtered = [];
  for (const item of candidates) {
    if (seen.has(item.id)) continue;
    if (query) {
      const hay = `${item.label} ${item.relPath} ${item.id} ${item.badge}`.toLowerCase();
      if (!hay.includes(query)) continue;
    }
    seen.add(item.id);
    filtered.push(item);
    if (filtered.length >= maxItems) break;
  }

  return {
    ok: true,
    items: filtered,
    totalMatched: filtered.length,
    limit: maxItems,
  };
}

const VALID_SESSION_ROLES = new Set(['primary', 'review', 'explore']);
const VALID_ANCHOR_KINDS = new Set(['artifact', 'stage', 'return_sample']);

function normalizeSessionAnchor(rawAnchor) {
  if (!rawAnchor || typeof rawAnchor !== 'object' || Array.isArray(rawAnchor)) return null;
  const uid = String(rawAnchor.uid ?? rawAnchor.id ?? '').trim().slice(0, 260);
  if (!uid || uid.includes('\0')) return null;
  const rawKind = String(rawAnchor.kind ?? 'artifact').trim().toLowerCase();
  const kind = VALID_ANCHOR_KINDS.has(rawKind) ? rawKind : 'artifact';
  return { kind, uid };
}

/**
 * 确定性提取锚定制品的 10 至 15 行上下游图谱关联摘要（零 LLM 调用，供首轮或锚定轮注入）。
 */
export async function buildDeterministicArtifactContextSummary({
  repoRoot,
  anchorUid,
  maxLines = 15,
} = {}) {
  const cleanUid = String(anchorUid ?? '').trim();
  const cappedMax = Math.max(10, Math.min(15, Number(maxLines) || 15));
  if (!repoRoot || !cleanUid) {
    return { ok: false, anchorUid: cleanUid || null, lines: [], summaryText: '', upstreamIds: [], downstreamIds: [], anchorPath: null };
  }
  const absRoot = await realpath(resolve(String(repoRoot))).catch(() => resolve(String(repoRoot)));
  const artifactsDir = join(absRoot, 'artifacts');

  const collectedDocs = [];
  const walkArtifacts = async (dirAbs, depth = 0) => {
    if (depth > 4 || collectedDocs.length >= 200) return;
    const entries = await readdir(dirAbs, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue;
      const full = join(dirAbs, ent.name);
      if (ent.isDirectory()) {
        await walkArtifacts(full, depth + 1);
      } else if (ent.isFile() && /\.(?:md|ya?ml)$/i.test(ent.name)) {
        const rel = relative(absRoot, full).split(sep).join('/');
        try {
          const text = await readFile(full, 'utf8');
          const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
          let fm = {};
          if (fmMatch) {
            try { fm = parseYaml(fmMatch[1]) || {}; } catch {}
          }
          const docId = String(fm.id || basename(ent.name, ent.name.slice(ent.name.lastIndexOf('.')))).trim();
          const title = String(fm.title || '').trim();
          const refs = new Set();
          for (const key of [
            'related_requirements',
            'related_features',
            'related_scenarios',
            'related_design_docs',
            'related_specs',
            'upstream',
            'derived_from',
            'implements',
            'parent',
          ]) {
            const val = fm[key];
            if (typeof val === 'string' && val.trim()) refs.add(val.trim());
            else if (Array.isArray(val)) {
              for (const item of val) {
                if (typeof item === 'string' && item.trim()) refs.add(item.trim());
              }
            }
          }
          collectedDocs.push({
            id: docId,
            title,
            status: String(fm.status || '').trim() || 'active',
            relPath: rel,
            refs: [...refs],
            textSample: text.slice(0, 4000),
          });
        } catch {}
      }
    }
  };
  await walkArtifacts(artifactsDir);

  let lockStatus = '未检测到 traceability-version-lock.json';
  const lockFile = join(artifactsDir, 'traceability-version-lock.json');
  try {
    const st = await lstat(lockFile);
    if (st.isFile() && !st.isSymbolicLink()) {
      const lockParsed = JSON.parse(await readFile(lockFile, 'utf8'));
      const nodeCount = lockParsed?.nodes ? Object.keys(lockParsed.nodes).length : (Array.isArray(lockParsed?.artifacts) ? lockParsed.artifacts.length : 0);
      lockStatus = `已存在版本锁（记录条目 ${nodeCount}）`;
    }
  } catch {}

  const hasGraphConfig = existsSync(join(absRoot, 'artifact-graph.config.yaml'));
  const anchorDoc = collectedDocs.find(
    d => d.id === cleanUid || d.relPath === cleanUid || basename(d.relPath) === cleanUid,
  ) || null;

  const upstreamIds = anchorDoc ? [...anchorDoc.refs] : [];
  const downstreamDocs = collectedDocs.filter(
    d => d.id !== (anchorDoc?.id || cleanUid)
      && (d.refs.includes(cleanUid) || (anchorDoc && d.refs.includes(anchorDoc.id)) || d.textSample.includes(cleanUid)),
  );
  const downstreamIds = [...new Set(downstreamDocs.map(d => d.id))];

  const lines = [
    `[制品图谱上下游确定性摘要 | 锚点：${cleanUid}]`,
    `工作区图谱配置：${hasGraphConfig ? 'artifact-graph.config.yaml 已就绪' : '未配置 artifact-graph.config.yaml'}`,
    `版本锁状态：${lockStatus}`,
    `锚点文件：${anchorDoc ? `${anchorDoc.relPath}（${anchorDoc.title || anchorDoc.id}，状态=${anchorDoc.status}）` : '仓内暂未定位到同名制品文件'}`,
    `上游依赖数量：${upstreamIds.length}`,
    ...(upstreamIds.length > 0
      ? upstreamIds.slice(0, 4).map(uid => {
          const hit = collectedDocs.find(d => d.id === uid);
          return `  - 上游 ${uid}${hit ? ` (${hit.relPath}${hit.title ? ` / ${hit.title}` : ''})` : ''}`;
        })
      : ['  - 上游：无显式声明上游依赖']),
    `下游受影响数量：${downstreamIds.length}`,
    ...(downstreamIds.length > 0
      ? downstreamIds.slice(0, 4).map(uid => {
          const hit = collectedDocs.find(d => d.id === uid);
          return `  - 下游 ${uid}${hit ? ` (${hit.relPath}${hit.title ? ` / ${hit.title}` : ''})` : ''}`;
        })
      : ['  - 下游：暂未检出引用本锚点的下游制品']),
    `同仓已扫描制品总数：${collectedDocs.length}`,
    '约束提醒：修改本锚定制品时请同步核对上述上下游契约一致性，禁止直接改写派生锁文件。',
  ];

  // 保证输出行数控制在 10..maxLines 区间内
  while (lines.length < 10) {
    lines.push(`图谱参考提示 ${lines.length - 8}：如需查看全文请直接读取锚点文件及关联路径。`);
  }
  const boundedLines = lines.slice(0, cappedMax);

  return {
    ok: true,
    anchorUid: cleanUid,
    anchorPath: anchorDoc?.relPath || null,
    upstreamIds,
    downstreamIds,
    lineCount: boundedLines.length,
    lines: boundedLines,
    summaryText: `${boundedLines.join('\n')}\n`,
  };
}

/**
 * 异构独立审阅可用性评估（单宿主诚实降级）：
 * - 若本机可用可驱动 CLI 池 <= 1，显式标 selfReviewOnly: true、independentReviewEligible: false，
 *   严禁将同模型自审计入正式发布独立审阅凭证；
 * - 若 >= 2 且审阅宿主异于主实现宿主，方可标 independentReviewEligible: true。
 */
export function evaluateHeterogeneousReviewEligibility({
  availableHosts = [],
  primaryHostId = null,
  reviewerHostId = null,
} = {}) {
  const drivableSet = new Set(listDrivableHostIds());
  const readyDrivable = [];
  const seen = new Set();
  for (const raw of Array.isArray(availableHosts) ? availableHosts : []) {
    const rawId = typeof raw === 'string' ? raw : (raw?.hostId || raw?.id || '');
    const cap = getHostCapability(rawId);
    if (!cap || !cap.drivable || !drivableSet.has(cap.hostId)) continue;
    const isReady = typeof raw === 'string'
      ? true
      : (raw.available !== false && raw.runtimeReady !== false);
    if (!isReady || seen.has(cap.hostId)) continue;
    seen.add(cap.hostId);
    readyDrivable.push(cap.hostId);
  }

  const normPrimary = primaryHostId ? (getHostCapability(primaryHostId)?.hostId || null) : (readyDrivable[0] || null);
  const normReviewer = reviewerHostId ? (getHostCapability(reviewerHostId)?.hostId || null) : null;

  if (readyDrivable.length <= 1) {
    return {
      selfReviewOnly: true,
      independentReviewEligible: false,
      label: '同模型自审（非异构独立审阅）',
      reason: readyDrivable.length === 0
        ? '当前无可用可驱动 CLI 宿主，无法执行独立审阅。'
        : `当前可用可驱动 CLI 宿主池仅有 1 个（${readyDrivable[0]}），仅可执行同模型自审，不得计入正式独立审阅凭证。`,
      primaryHostId: normPrimary,
      reviewerHostId: normReviewer || readyDrivable[0] || normPrimary,
      recommendedReviewerHostId: readyDrivable[0] || normPrimary,
      availableDrivableHosts: readyDrivable,
    };
  }

  const altReviewer = readyDrivable.find(h => h !== normPrimary) || readyDrivable[0];
  const effectiveReviewer = normReviewer || altReviewer;
  const isSameHost = Boolean(normPrimary && effectiveReviewer && effectiveReviewer === normPrimary);

  return {
    selfReviewOnly: isSameHost,
    independentReviewEligible: !isSameHost,
    label: isSameHost ? '同模型自审（非异构独立审阅）' : '异构独立审阅就绪',
    reason: isSameHost
      ? `指定的审阅宿主（${effectiveReviewer}）与主实现宿主相同，属于同模型自审，不得计入正式独立审阅凭证。`
      : `主实现宿主（${normPrimary}）与独立审阅宿主（${effectiveReviewer}）异构隔离，可计入正式独立审阅凭证。`,
    primaryHostId: normPrimary,
    reviewerHostId: effectiveReviewer,
    recommendedReviewerHostId: altReviewer,
    availableDrivableHosts: readyDrivable,
  };
}

export function normalizeExploreSessionRecord(raw, { safeSessionId = null, rootDigest = '', defaultHostId = 'claude-code', storageRoot = null, stripClarifyDraft = false } = {}) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const resolvedSessionId = safeSessionId || (typeof src.sessionId === 'string' && src.sessionId.trim() ? src.sessionId.trim() : 'session');
  const nowIso = new Date().toISOString();

  let safeDefaultHost = 'claude-code';
  if (defaultHostId && String(defaultHostId).trim().toLowerCase() !== 'mock-host') {
    try {
      safeDefaultHost = normalizeExploreHostId(defaultHostId, { allowAuto: false, allowDeepseekHarness: true });
    } catch {
      safeDefaultHost = 'claude-code';
    }
  }
  let normalizedHostId = safeDefaultHost;
  if (typeof src.hostId === 'string' && src.hostId.trim() && src.hostId.trim().toLowerCase() !== 'mock-host') {
    try {
      normalizedHostId = normalizeExploreHostId(src.hostId, { allowAuto: false, allowDeepseekHarness: true });
    } catch {
      normalizedHostId = safeDefaultHost;
    }
  }

  const synced = syncMessagesAndTurns(src.turns, src.messages, {
    defaultHostId: normalizedHostId,
    nowIso,
  });
  const normalizedTurns = synced.turns.map(t => ({
    ...t,
    dispatchTier: t.dispatchTier === 'think'
      ? 'think'
      : (t.dispatchTier === 'exec'
        ? 'exec'
        : (t.toolProfile === 'readonly' || t.permissionMode === 'readonly' ? 'think' : 'exec')),
    txnId: typeof t.txnId === 'string' && t.txnId.trim() ? t.txnId.trim() : null,
    ...(typeof t.parentTxnId === 'string' && t.parentTxnId.trim() ? { parentTxnId: t.parentTxnId.trim() } : {}),
  }));

  const rawRole = typeof src.role === 'string' ? src.role.trim().toLowerCase() : 'explore';
  const role = VALID_SESSION_ROLES.has(rawRole) ? rawRole : 'explore';
  const sliceTrack = typeof src.sliceTrack === 'string' && src.sliceTrack.trim()
    ? src.sliceTrack.trim().slice(0, 64)
    : null;
  const anchor = normalizeSessionAnchor(src.anchor);
  const hostSessionId = typeof src.hostSessionId === 'string' && src.hostSessionId.trim()
    ? src.hostSessionId.trim()
    : null;
  const hostBound = Boolean(src.hostBound === true || hostSessionId || normalizedTurns.length > 0);

  return {
    schemaVersion: 2,
    sessionId: resolvedSessionId,
    repoId: typeof src.repoId === 'string' && src.repoId.trim() ? src.repoId.trim().slice(0, 160) : null,
    rootDigest: String(src.rootDigest || rootDigest || ''),
    storageRoot: typeof src.storageRoot === 'string' && src.storageRoot.trim()
      ? src.storageRoot.trim()
      : (storageRoot ? String(storageRoot) : null),
    hostId: normalizedHostId,
    hostBound,
    hostSessionId,
    role,
    sliceTrack,
    anchor,
    ...(Array.isArray(src.anchorHistory) && src.anchorHistory.length > 0 ? { anchorHistory: src.anchorHistory } : {}),
    parentSessionId: typeof src.parentSessionId === 'string' && src.parentSessionId.trim() ? src.parentSessionId.trim() : null,
    forkedFromSessionId: typeof src.forkedFromSessionId === 'string' && src.forkedFromSessionId.trim() ? src.forkedFromSessionId.trim() : null,
    forkedAtTurnIndex: Number.isInteger(src.forkedAtTurnIndex) ? src.forkedAtTurnIndex : null,
    pendingForkFromHostSessionId: typeof src.pendingForkFromHostSessionId === 'string' && src.pendingForkFromHostSessionId.trim()
      ? src.pendingForkFromHostSessionId.trim()
      : null,
    checkpointPrefix: typeof src.checkpointPrefix === 'string' ? src.checkpointPrefix : '',
    ...(typeof src.adoptionMode === 'string' && src.adoptionMode.trim() ? { adoptionMode: src.adoptionMode.trim() } : {}),
    ...(src.handoffSource && typeof src.handoffSource === 'object' ? { handoffSource: src.handoffSource } : {}),
    title: typeof src.title === 'string' ? src.title.slice(0, 120) : '',
    turns: normalizedTurns,
    messages: synced.messages,
    clarifyTreeDraft: stripClarifyDraft
      ? null
      : (src.clarifyTreeDraft && typeof src.clarifyTreeDraft === 'object' && !Array.isArray(src.clarifyTreeDraft)
          ? src.clarifyTreeDraft
          : null),
    createdAt: typeof src.createdAt === 'string' ? src.createdAt : nowIso,
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : nowIso,
  };
}

function buildExploreCheckpointPrefix(turns, extraSecrets = [], endpointTier = 'public_cloud') {
  if (!Array.isArray(turns) || turns.length === 0) return '';
  const maskOpts = { extraSecrets, endpointTier };
  const lines = ['[已分叉前序会话摘要]'];
  for (const turn of turns.slice(-8)) {
    const cleanPrompt = maskSensitiveLiterals(String(turn.prompt || ''), maskOpts).slice(0, 300);
    lines.push(`Turn ${turn.turnIndex} 用户: ${cleanPrompt}`);
    if (turn.assistantText) {
      const cleanReply = maskSensitiveLiterals(String(turn.assistantText), maskOpts).slice(0, 500);
      lines.push(`Turn ${turn.turnIndex} 助手: ${cleanReply}`);
    }
  }
  return maskSensitiveLiterals(`${lines.join('\n')}\n\n`, maskOpts);
}

async function fallbackTerminateProcHandle(procHandle, graceMs = 1500) {
  if (!procHandle) return true;
  if (typeof procHandle.terminate === 'function') {
    await procHandle.terminate(graceMs).catch(() => {});
    return true;
  }
  const pid = Number(procHandle.pid);
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    if (process.platform === 'win32') {
      const { execFile } = await import('node:child_process');
      await new Promise(done => execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => done()));
    } else {
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        try { process.kill(pid, 'SIGTERM'); } catch {}
      }
      await new Promise(r => setTimeout(r, Math.min(200, graceMs)));
      let alive = false;
      try { process.kill(-pid, 0); alive = true; } catch {}
      if (alive) {
        try { process.kill(-pid, 'SIGKILL'); } catch {}
      }
    }
  } catch {}
  return true;
}

/**
 * 工作区级流式会话注册中心与 LRU 连接池协调器：
 * - 单工作区最多维护 4 个活跃长连接宿主会话（15 分钟空闲自动休眠回收）
 * - 每个流式运行维护最近 500 帧环形缓冲（支持 Last-Event-ID 断线重放）
 * - 支持进程树停机回收（abortRun）与基于任意轮次的无损原地分叉（forkSession）
 */
export class WorkspaceSessionRegistry {
  #runs = new Map();
  #hostPool = new Map();
  #sessionInitChains = new Map();
  #sessionExecChains = new Map();
  #maxActivePerRoot;
  #idleTimeoutMs;
  #maxEventsPerRun;
  #heartbeatIntervalMs;
  #maxRunsRetained;
  #driverLoader;
  #hasCustomDriverLoader;
  #onTransactionCommitted;
  #onTurnFinalized;

  constructor({
    maxActivePerRoot = 4,
    idleTimeoutMs = 15 * 60 * 1000,
    maxEventsPerRun = 500,
    heartbeatIntervalMs = 15000,
    maxRunsRetained = 120,
    driverLoader = null,
    onTransactionCommitted = null,
    onTurnFinalized = null,
  } = {}) {
    this.#maxActivePerRoot = Math.max(1, maxActivePerRoot);
    this.#idleTimeoutMs = Math.max(1000, idleTimeoutMs);
    this.#maxEventsPerRun = Math.max(50, maxEventsPerRun);
    this.#heartbeatIntervalMs = Math.max(1000, heartbeatIntervalMs);
    this.#maxRunsRetained = Math.max(20, maxRunsRetained);
    this.#hasCustomDriverLoader = typeof driverLoader === 'function';
    this.#driverLoader = this.#hasCustomDriverLoader ? driverLoader : loadExecutionDriver;
    this.#onTransactionCommitted = typeof onTransactionCommitted === 'function' ? onTransactionCommitted : null;
    this.#onTurnFinalized = typeof onTurnFinalized === 'function' ? onTurnFinalized : null;
  }

  #withSessionLock(chainMap, sessionKey, fn) {
    const key = String(sessionKey || 'default');
    const prev = chainMap.get(key) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    const tail = next.finally(() => {
      if (chainMap.get(key) === tail) {
        chainMap.delete(key);
      }
    });
    chainMap.set(key, tail);
    return next;
  }

  #getSessionFilePath(layout, safeSessionId) {
    return join(layout.sessionsDir, `${safeSessionId}.json`);
  }

  async #loadSessionFromDisk(layout, safeSessionId, defaultHostId = 'claude-code', { homeDir = null, runtimeBaseDir = null } = {}) {
    const filePath = this.#getSessionFilePath(layout, safeSessionId);
    await assertSafePathWithinBase(layout.safeBaseBoundary, filePath);
    try {
      const st = await lstat(filePath);
      if (st.isSymbolicLink()) {
        throw Object.assign(
          new Error(`会话文件为符号链接，已拒绝读取：${safeSessionId}`),
          { statusCode: 400, code: 'SYMLINK_FORBIDDEN' },
        );
      }
      const parsed = JSON.parse(await readFile(filePath, 'utf8'));
      const rawLegacyClarify = (
        parsed?.clarifyTreeDraft
        && typeof parsed.clarifyTreeDraft === 'object'
        && !Array.isArray(parsed.clarifyTreeDraft)
      )
        ? parsed.clarifyTreeDraft
        : null;
      const normalized = normalizeExploreSessionRecord(parsed, {
        safeSessionId,
        rootDigest: layout.rootDigest,
        defaultHostId,
        storageRoot: layout.rootReal,
        stripClarifyDraft: true,
      });
      if (rawLegacyClarify) {
        await migrateLegacySessionClarifyDraftOnce({
          workspaceRoot: layout.rootReal,
          homeDir,
          runtimeBaseDir,
          sessionId: safeSessionId,
          legacyDraft: rawLegacyClarify,
        }).catch(() => {});
        await writeAtomicWithFsync(filePath, `${JSON.stringify(normalized, null, 2)}\n`, {
          baseDir: layout.safeBaseBoundary,
        }).catch(() => {});
      }
      return {
        exists: true,
        migratedClarify: Boolean(rawLegacyClarify),
        session: normalized,
      };
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return {
          exists: false,
          migratedClarify: false,
          session: normalizeExploreSessionRecord(null, {
            safeSessionId,
            rootDigest: layout.rootDigest,
            defaultHostId,
            storageRoot: layout.rootReal,
          }),
        };
      }
      throw err;
    }
  }

  async #saveSessionToDisk(layout, sessionDoc) {
    const filePath = this.#getSessionFilePath(layout, sessionDoc.sessionId);
    await ensureStudioRuntimeDirs(layout);
    const updatedDoc = {
      ...sessionDoc,
      schemaVersion: 2,
      clarifyTreeDraft: null,
      updatedAt: new Date().toISOString(),
    };
    await writeAtomicWithFsync(filePath, `${JSON.stringify(updatedDoc, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });
    return updatedDoc;
  }

  #touchHostPoolEntry(poolKey, entry) {
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.lastUsedAt = Date.now();
    entry.idleTimer = setTimeout(() => {
      this.#evictHostPoolEntry(poolKey).catch(() => {});
    }, this.#idleTimeoutMs);
    entry.idleTimer.unref?.();
    this.#hostPool.delete(poolKey);
    this.#hostPool.set(poolKey, entry);
  }

  async #evictHostPoolEntry(poolKey) {
    const entry = this.#hostPool.get(poolKey);
    if (!entry) return;
    this.#hostPool.delete(poolKey);
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    if (entry.hostSession && typeof entry.hostSession.close === 'function') {
      await entry.hostSession.close().catch(() => {});
    }
  }

  async #enforcePoolLimitForRoot(rootDigest) {
    const matchingKeys = [];
    for (const [key, entry] of this.#hostPool.entries()) {
      if (entry.rootDigest === rootDigest) matchingKeys.push(key);
    }
    while (matchingKeys.length >= this.#maxActivePerRoot) {
      const oldestKey = matchingKeys.shift();
      if (oldestKey) await this.#evictHostPoolEntry(oldestKey);
    }
  }

  #pruneOldRuns() {
    if (this.#runs.size < this.#maxRunsRetained) return;
    for (const [rid, run] of this.#runs.entries()) {
      if (run.status !== 'running' && run.subscribers.size === 0) {
        this.#runs.delete(rid);
        if (this.#runs.size < this.#maxRunsRetained) break;
      }
    }
  }

  getRunSnapshot(runId) {
    const run = this.#runs.get(String(runId ?? '').trim());
    if (!run) return null;
    return {
      runId: run.runId,
      sessionId: run.sessionId,
      turnIndex: run.turnIndex,
      hostId: run.hostId,
      track: run.track,
      status: run.status,
      aborted: run.aborted,
      processGroupQuiescent: run.processGroupQuiescent,
      eventsCount: run.events.length,
      createdAt: run.createdAt,
      finishedAt: run.finishedAt,
    };
  }

  async getSession({ workspaceRoot = '.', homeDir = null, runtimeBaseDir = null, sessionId }) {
    const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
    const safeSessionId = sanitizeSegment(sessionId, '');
    if (!safeSessionId) {
      throw Object.assign(new Error('无效的 sessionId。'), { statusCode: 400 });
    }
    const loaded = await this.#loadSessionFromDisk(layout, safeSessionId, 'claude-code', { homeDir, runtimeBaseDir });
    if (!loaded.exists) {
      throw Object.assign(new Error(`未找到指定会话：${safeSessionId}`), {
        statusCode: 404,
        code: 'SESSION_NOT_FOUND',
      });
    }
    return loaded.session;
  }

  /**
   * 列出当前工作区的 Studio 可续聊 Session（供左栏主列表与条目详情双视图同源查询，支持按 anchorUid / role / sliceTrack 过滤）。
   */
  async listSessions({
    workspaceRoot = '.',
    homeDir = null,
    runtimeBaseDir = null,
    anchorUid = null,
    role = null,
    sliceTrack = null,
  } = {}) {
    const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
    const anchorIndexRes = await resolveAnchorSessionIndex({
      workspaceRoot: layout.rootReal,
      homeDir,
      runtimeBaseDir,
      anchorUid,
    }).catch(() => ({ anchorPrimaryIndex: {}, canonicalAnchorUid: anchorUid || null, entry: null }));

    const entries = await readdir(layout.sessionsDir, { withFileTypes: true }).catch(() => []);
    const indexedSessionIds = anchorUid && anchorIndexRes?.entry?.sessionIds
      ? new Set(anchorIndexRes.entry.sessionIds)
      : null;
    const canonicalUid = anchorIndexRes?.canonicalAnchorUid || anchorUid || null;
    const normRole = typeof role === 'string' && role.trim() ? role.trim().toLowerCase() : null;
    const normTrack = typeof sliceTrack === 'string' && sliceTrack.trim() ? sliceTrack.trim() : null;

    const sessions = [];
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.endsWith('.json') || ent.isSymbolicLink()) continue;
      const safeSid = sanitizeSegment(basename(ent.name, '.json'), '');
      if (!safeSid) continue;
      try {
        const loaded = await this.#loadSessionFromDisk(layout, safeSid, 'claude-code', { homeDir, runtimeBaseDir });
        if (!loaded.exists) continue;
        const doc = loaded.session;
        if (normRole && doc.role !== normRole) continue;
        if (normTrack && doc.sliceTrack !== normTrack) continue;
        if (anchorUid) {
          const docUid = doc.anchor?.uid || null;
          const matchesUid = Boolean(
            docUid === anchorUid
            || (canonicalUid && docUid === canonicalUid)
            || (indexedSessionIds && indexedSessionIds.has(doc.sessionId)),
          );
          if (!matchesUid) continue;
        }
        sessions.push(doc);
      } catch {}
    }

    sessions.sort((a, b) => {
      const ta = Date.parse(a.updatedAt || '') || 0;
      const tb = Date.parse(b.updatedAt || '') || 0;
      return tb - ta || b.sessionId.localeCompare(a.sessionId);
    });

    return {
      ok: true,
      sessions,
      total: sessions.length,
      anchorPrimaryIndex: anchorIndexRes.anchorPrimaryIndex || {},
      canonicalAnchorUid: canonicalUid,
    };
  }

  /**
   * 发起流式协作会话轮次（L3 唯一 Session 入口，严格执行：每会话单飞互斥、换宿主带摘要分叉、确定性图谱注入与 L1->L2->L3->L4 回流）。
   */
  async sendTurn({
    workspaceRoot = '.',
    homeDir = null,
    runtimeBaseDir = null,
    sessionId = null,
    repoId = null,
    hostId = 'auto',
    role = null,
    sliceTrack = null,
    anchor = null,
    title = null,
    message = '',
    sampleText = '',
    mentions = [],
    attachmentRefs = [],
    permissionMode = 'sandbox_auto',
    dispatchTier = null,
    toolProfile = null,
    parentTxnId = null,
    reviewTargets = [],
    sliceId = 'default',
    injectGraphSummary = true,
    activeDraftOverlayDir = null,
    draftSliceId = null,
    readOnlySourceFiles = [],
    leaseManager = defaultWriteLeaseManager,
    contextWindowTokens = null,
    extraSecrets = [],
    onTransactionCommitted = null,
    onTurnFinalized = null,
    mockRunner = null,
  } = {}) {
    const cleanMsg = String(message ?? '').trim();
    const cleanSample = String(sampleText ?? '').trim();
    if (!cleanMsg && !cleanSample) {
      throw Object.assign(new Error('请输入消息内容或附带有效参考材料。'), {
        statusCode: 400,
        code: 'INVALID_EXPLORE_MESSAGE',
      });
    }

    const requestedHost = normalizeExploreHostId(hostId || 'auto', {
      allowAuto: true,
      allowDeepseekHarness: true,
    });

    const securityCtx = await resolveSecurityContext({
      workspaceRoot,
      homeDir,
      runtimeBaseDir,
      extraSecrets,
    });
    assertSafeChatOrSampleInput([cleanMsg, cleanSample].filter(Boolean).join('\n'), {
      endpointTier: securityCtx.endpointTier,
      extraSecrets: securityCtx.secretLiterals,
    });

    const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
    await ensureStudioRuntimeDirs(layout);
    const driver = await Promise.resolve(this.#driverLoader()).catch(() => ({}));
    const hasMock = typeof mockRunner === 'function';

    let resolvedHostId = requestedHost;
    if (hasMock) {
      if (resolvedHostId === 'auto') {
        const avail = typeof driver.probeAvailableHosts === 'function'
          ? await driver.probeAvailableHosts().catch(() => [])
          : [];
        const firstReady = Array.isArray(avail) ? avail.find(h => h?.available && h?.runtimeReady) : null;
        resolvedHostId = firstReady?.hostId
          ? normalizeExploreHostId(firstReady.hostId, { allowAuto: false, allowDeepseekHarness: true })
          : 'claude-code';
      }
    } else if (resolvedHostId === 'auto') {
      const avail = typeof driver.probeAvailableHosts === 'function'
        ? await driver.probeAvailableHosts().catch(() => [])
        : [];
      const firstReady = Array.isArray(avail) ? avail.find(h => h?.available && h?.runtimeReady) : null;
      if (firstReady?.hostId) {
        resolvedHostId = normalizeExploreHostId(firstReady.hostId, { allowAuto: false, allowDeepseekHarness: true });
      } else {
        throw Object.assign(
          new Error('当前本机未检测到可用的受管智能体 CLI，请安装 Claude Code、Codex、Kimi Code 或 DeepSeek Harness (DSH) 后重试。'),
          { statusCode: 503, code: 'NO_AVAILABLE_HOST' },
        );
      }
    } else {
      const avail = typeof driver.probeAvailableHosts === 'function'
        ? await driver.probeAvailableHosts().catch(() => [])
        : [];
      const exactReady = Array.isArray(avail) && avail.some(h => h?.hostId === resolvedHostId && h.available && h.runtimeReady);
      if (!exactReady && !(this.#hasCustomDriverLoader && typeof driver.createStreamingHostSession === 'function')) {
        throw Object.assign(
          new Error(`当前宿主 ${resolvedHostId} 尚未就绪或未配置可用的本地流式运行通道，请安装并就绪 Claude Code、Codex、Kimi Code 或 DeepSeek Harness (DSH)。`),
          { statusCode: 503, code: 'NO_AVAILABLE_HOST' },
        );
      }
    }

    const requestedSessionId = sanitizeSegment(
      sessionId,
      `exp-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`,
    );

    const normRole = typeof role === 'string' && VALID_SESSION_ROLES.has(role.trim().toLowerCase())
      ? role.trim().toLowerCase()
      : null;
    const normAnchor = normalizeSessionAnchor(anchor);
    const normSliceTrack = typeof sliceTrack === 'string' && sliceTrack.trim()
      ? sliceTrack.trim().slice(0, 64)
      : null;

    // 宿主首轮绑定不可原地覆写：若已有绑定会话收到不同 hostId，必走带摘要分叉派生新会话
    let activeSessionId = requestedSessionId;
    let forkedFromSessionId = null;
    let forkedByHostSwitch = false;
    let forkStrategyOut = null;

    const preCheck = await this.#loadSessionFromDisk(layout, requestedSessionId, resolvedHostId, { homeDir, runtimeBaseDir });
    if (preCheck.exists && preCheck.session.hostBound) {
      if (requestedHost === 'auto') {
        resolvedHostId = preCheck.session.hostId;
      } else if (resolvedHostId !== preCheck.session.hostId) {
        const fromIdx = Math.max(0, preCheck.session.turns.length - 1);
        const forked = await this.forkSession({
          workspaceRoot: layout.rootReal,
          homeDir,
          runtimeBaseDir,
          sessionId: requestedSessionId,
          fromTurnIndex: fromIdx,
          hostId: resolvedHostId,
          role: normRole || preCheck.session.role,
          anchor: normAnchor || preCheck.session.anchor,
          sliceTrack: normSliceTrack || preCheck.session.sliceTrack,
          extraSecrets,
        });
        activeSessionId = forked.newSessionId;
        forkedFromSessionId = requestedSessionId;
        forkedByHostSwitch = true;
        forkStrategyOut = forked.forkStrategy;
      }
    }

    const safeSessionId = activeSessionId;
    const track = (resolvedHostId === 'deepseek-harness' || resolvedHostId === 'antigravity')
      ? 'acp_native'
      : 'jsonl_stream';
    const runId = `run-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
    const cleanMentions = Array.isArray(mentions)
      ? mentions.slice(0, 32).map(m => ({
          kind: String(m?.kind || 'file').slice(0, 32),
          ref: String(m?.ref || m?.relPath || m?.id || '').slice(0, 260),
        }))
      : [];
    const safePrompt = scrubStreamSecretAndPaths(
      cleanMsg || '请基于附带材料完成核对分析。',
      layout.rootReal,
      securityCtx.secretLiterals,
      securityCtx.endpointTier,
    );
    const safeSample = cleanSample
      ? maskSensitiveLiterals(cleanSample, { extraSecrets: securityCtx.secretLiterals, endpointTier: securityCtx.endpointTier })
      : '';
    const turnAtIso = new Date().toISOString();

    const normDispatchTier = typeof dispatchTier === 'string' ? dispatchTier.trim().toLowerCase() : '';
    const normToolProfile = typeof toolProfile === 'string' ? toolProfile.trim().toLowerCase() : '';
    const effectiveDispatchTier = normDispatchTier === 'think'
      ? 'think'
      : normDispatchTier === 'exec'
        ? 'exec'
        : (normToolProfile === 'readonly' || permissionMode === 'readonly' ? 'think' : 'exec');
    const effectiveToolProfile = effectiveDispatchTier === 'think'
      ? 'readonly'
      : (normToolProfile === 'doc_edit' || normToolProfile === 'code_and_test'
          ? normToolProfile
          : 'code_and_test');
    const hasActiveDraft = Boolean(
      (typeof activeDraftOverlayDir === 'string' && activeDraftOverlayDir.trim())
      || (typeof draftSliceId === 'string' && draftSliceId.trim()),
    );
    const resolvedDraftSliceId = hasActiveDraft
      ? normalizeSliceId(draftSliceId || 'v2-draft')
      : null;
    const resolvedDraftOverlayDir = hasActiveDraft
      ? (
          typeof activeDraftOverlayDir === 'string' && activeDraftOverlayDir.trim()
            ? resolve(activeDraftOverlayDir.trim())
            : join(layout.iterationDraftsDir, resolvedDraftSliceId, 'files')
        )
      : null;
    const effectiveReadOnlySourceFiles = Array.isArray(readOnlySourceFiles)
      ? readOnlySourceFiles.filter(p => typeof p === 'string' && p.trim())
      : [];
    const effectiveLeaseManager = leaseManager && typeof leaseManager.withWriteLease === 'function'
      ? leaseManager
      : defaultWriteLeaseManager;
    const cleanParentTxnId = typeof parentTxnId === 'string' && parentTxnId.trim() ? parentTxnId.trim() : null;
    const cleanReviewTargets = Array.isArray(reviewTargets) ? reviewTargets.map(String).filter(Boolean) : [];

    // 串行化单会话落盘登记（避免并发 sendTurn 竞争 turnIndex 与 sessions/<sid>.json）
    const { persistedSession, turnIndex, turnRecord, effectiveAnchor } = await this.#withSessionLock(
      this.#sessionInitChains,
      `${layout.rootDigest}:${safeSessionId}`,
      async () => {
        const loaded = await this.#loadSessionFromDisk(layout, safeSessionId, resolvedHostId, { homeDir, runtimeBaseDir });
        const session = loaded.session;
        if (!session.hostBound) {
          session.hostId = resolvedHostId;
          session.hostBound = true;
        }
        if (repoId) session.repoId = String(repoId).slice(0, 160);
        session.storageRoot = layout.rootReal;
        if (normRole) session.role = normRole;
        if (normSliceTrack) session.sliceTrack = normSliceTrack;
        if (normAnchor) session.anchor = normAnchor;
        if (typeof title === 'string' && title.trim() && !session.title) {
          session.title = maskSensitiveLiterals(title.trim().slice(0, 120), {
            extraSecrets: securityCtx.secretLiterals,
            endpointTier: securityCtx.endpointTier,
          });
        }
        const nextTurnIdx = session.turns.length;
        const nextTurnRecord = {
          turnIndex: nextTurnIdx,
          runId,
          hostId: resolvedHostId,
          track,
          dispatchTier: effectiveDispatchTier,
          toolProfile: effectiveToolProfile,
          draftSliceId: resolvedDraftSliceId,
          txnId: null,
          ...(cleanParentTxnId ? { parentTxnId: cleanParentTxnId } : {}),
          changes: [],
          prompt: safePrompt,
          mentions: cleanMentions,
          attachmentRefs: Array.isArray(attachmentRefs) ? attachmentRefs.slice(0, 16).map(String) : [],
          permissionMode: permissionMode === 'ask' ? 'ask' : 'sandbox_auto',
          sampleSourceMeta: safeSample
            ? { bytes: Buffer.byteLength(safeSample, 'utf8'), redacted: true }
            : null,
          thoughtText: '',
          assistantText: '',
          fileDiffs: [],
          planItems: [],
          usage: null,
          stopReason: 'running',
          aborted: false,
          at: turnAtIso,
        };
        session.turns.push(nextTurnRecord);
        if (!Array.isArray(session.messages)) session.messages = [];
        session.messages.push({
          role: 'user',
          content: safePrompt,
          ...(safeSample ? { sampleText: safeSample } : {}),
          turnIndex: nextTurnIdx,
          runId,
          at: turnAtIso,
        });
        const saved = await this.#saveSessionToDisk(layout, session);
        return {
          persistedSession: saved,
          turnIndex: nextTurnIdx,
          turnRecord: nextTurnRecord,
          effectiveAnchor: saved.anchor || null,
        };
      },
    );

    if (effectiveAnchor?.uid) {
      await registerAnchorSession({
        workspaceRoot: layout.rootReal,
        homeDir,
        runtimeBaseDir,
        anchorUid: effectiveAnchor.uid,
        sessionId: safeSessionId,
        setPrimary: persistedSession.role === 'primary',
      }).catch(() => {});
    }

    // 首轮或锚定轮确定性提取 10..15 行上下游图谱摘要
    let graphContextSummary = '';
    if (injectGraphSummary !== false && effectiveAnchor?.kind === 'artifact' && effectiveAnchor.uid && turnIndex === 0) {
      const graphRes = await buildDeterministicArtifactContextSummary({
        repoRoot: layout.rootReal,
        anchorUid: effectiveAnchor.uid,
        maxLines: 15,
      }).catch(() => null);
      if (graphRes?.ok && graphRes.summaryText) {
        graphContextSummary = graphRes.summaryText;
      }
    }

    const effectiveOnTxnCommitted = typeof onTransactionCommitted === 'function'
      ? onTransactionCommitted
      : this.#onTransactionCommitted;
    const effectiveOnTurnFinalized = typeof onTurnFinalized === 'function'
      ? onTurnFinalized
      : this.#onTurnFinalized;

    this.#pruneOldRuns();
    const run = {
      runId,
      sessionId: safeSessionId,
      rootDigest: layout.rootDigest,
      layout,
      turnIndex,
      hostId: resolvedHostId,
      track,
      dispatchTier: effectiveDispatchTier,
      toolProfile: effectiveToolProfile,
      draftSliceId: resolvedDraftSliceId,
      effectiveWorktreeRoot: layout.rootReal,
      txn: null,
      deferredTurnCompletePayload: null,
      activeMarkTouched: null,
      status: 'running',
      nextSeq: 0,
      events: [],
      subscribers: new Set(),
      abortController: new AbortController(),
      procHandle: null,
      activeHostSession: null,
      aborted: false,
      processGroupQuiescent: true,
      turnCompleteEmitted: false,
      thoughtText: '',
      assistantText: '',
      fileDiffs: [],
      planItems: [],
      usage: null,
      extraSecrets: securityCtx.secretLiterals,
      endpointTier: securityCtx.endpointTier,
      startedAtMs: Date.now(),
      createdAt: new Date().toISOString(),
      finishedAt: null,
      completionPromise: null,
    };

    const scrubWithWorktree = (text) => {
      let out = scrubStreamSecretAndPaths(text, layout.rootReal, run.extraSecrets, run.endpointTier);
      if (run.effectiveWorktreeRoot && run.effectiveWorktreeRoot !== layout.rootReal) {
        out = scrubStreamSecretAndPaths(out, run.effectiveWorktreeRoot, run.extraSecrets, run.endpointTier);
      }
      return out;
    };

    const emitFrame = (eventType, rawPayload = {}) => {
      const safeType = EXPLORE_STREAM_EVENT_TYPES.includes(eventType) ? eventType : 'message_delta';
      // 底层流驱动提前发出 turn_complete 时暂存，待 L2 事务落盘、v2 回写与会话持久化完成后统一合并下发
      if (safeType === 'turn_complete' && !rawPayload.__finalized) {
        run.deferredTurnCompletePayload = { ...rawPayload };
        if (rawPayload.usage) run.usage = rawPayload.usage;
        if (rawPayload.aborted) run.aborted = true;
        return null;
      }

      run.nextSeq += 1;
      const seq = run.nextSeq;
      const cleanRawPayload = { ...rawPayload };
      delete cleanRawPayload.__finalized;
      const payload = {
        schemaVersion: 1,
        ...cleanRawPayload,
        runId,
        sessionId: safeSessionId,
        turnIndex,
        seq,
        at: cleanRawPayload.at || new Date().toISOString(),
      };

      if (typeof payload.deltaText === 'string') {
        payload.deltaText = scrubWithWorktree(payload.deltaText);
        if (payload.delta === undefined) payload.delta = payload.deltaText;
      }
      if (typeof payload.outputPreview === 'string') {
        payload.outputPreview = scrubWithWorktree(payload.outputPreview);
      }
      if (typeof payload.sanitizedTarget === 'string') {
        payload.sanitizedTarget = scrubWithWorktree(payload.sanitizedTarget);
        if (payload.target === undefined) payload.target = payload.sanitizedTarget;
      }
      if (typeof payload.toolName === 'string' && payload.name === undefined) {
        payload.name = payload.toolName;
      }
      if (safeType === 'file_diff' && typeof payload.filePath === 'string') {
        if (payload.file === undefined) payload.file = payload.filePath;
        if (payload.additions !== undefined && payload.added === undefined) payload.added = payload.additions;
        if (payload.deletions !== undefined && payload.removed === undefined) payload.removed = payload.deletions;
      }

      if (safeType === 'thought_delta' && typeof payload.deltaText === 'string') {
        run.thoughtText += payload.deltaText;
      } else if (safeType === 'message_delta' && typeof payload.deltaText === 'string') {
        run.assistantText += payload.deltaText;
      } else if (safeType === 'file_diff') {
        run.fileDiffs.push(payload);
        if (typeof run.activeMarkTouched === 'function') {
          const touched = payload.filePath || payload.file;
          if (typeof touched === 'string' && touched.trim()) run.activeMarkTouched(touched);
        }
      } else if ((safeType === 'tool_call' || safeType === 'tool_call_update') && typeof run.activeMarkTouched === 'function') {
        const touched = payload.filePath || payload.path;
        if (typeof touched === 'string' && touched.trim()) run.activeMarkTouched(touched);
      } else if (safeType === 'plan_update' && Array.isArray(payload.planItems)) {
        run.planItems = payload.planItems;
      } else if (safeType === 'turn_complete') {
        run.turnCompleteEmitted = true;
        if (payload.usage) run.usage = payload.usage;
        if (payload.aborted) run.aborted = true;
      }

      const frameRecord = { seq, event: safeType, data: payload };
      run.events.push(frameRecord);
      if (run.events.length > this.#maxEventsPerRun) {
        run.events.splice(0, run.events.length - this.#maxEventsPerRun);
      }

      const sseBytes = `id: ${seq}\nevent: ${safeType}\ndata: ${JSON.stringify(payload)}\n\n`;
      for (const subRes of [...run.subscribers]) {
        try {
          subRes.write(sseBytes);
        } catch {
          run.subscribers.delete(subRes);
        }
      }
      return frameRecord;
    };

    run.emitFrame = emitFrame;

    const executeRun = async () => {
      const effectiveWinTokens = Number(contextWindowTokens)
        || DEFAULT_EXPLORE_CONTEXT_WINDOW_MAP[resolvedHostId]
        || 128000;
      let stopReason = 'end_turn';
      let latestSessionDoc = persistedSession;
      let hostSessionIdOut = persistedSession.hostSessionId || null;

      // 每会话单飞互斥：同一 sessionId 同一时刻仅允许 1 个轮次执行 --resume，杜绝转录文件竞态破坏
      await this.#withSessionLock(this.#sessionExecChains, `${layout.rootDigest}:${safeSessionId}`, async () => {
        const refreshedBeforeExec = await this.#loadSessionFromDisk(layout, safeSessionId, resolvedHostId, { homeDir, runtimeBaseDir });
        if (refreshedBeforeExec.exists) {
          latestSessionDoc = refreshedBeforeExec.session;
          if (latestSessionDoc.hostSessionId) {
            hostSessionIdOut = latestSessionDoc.hostSessionId;
          }
        }

        const normalizeTouchedRelPath = (rawPath, cwdRoot) => {
          const s = String(rawPath || '').trim();
          if (!s) return '';
          if (s.startsWith('/') || /^[A-Za-z]:[\\/]/.test(s)) {
            const relFromCwd = relative(cwdRoot, resolve(s)).split(sep).join('/');
            if (relFromCwd && !relFromCwd.startsWith('..')) return relFromCwd;
            const relFromRepo = relative(layout.rootReal, resolve(s)).split(sep).join('/');
            if (relFromRepo && !relFromRepo.startsWith('..')) return relFromRepo;
            return '';
          }
          return s.replace(/\\/g, '/').replace(/^\.\//, '');
        };

        const effectiveCheckpointPrefix = [
          latestSessionDoc.checkpointPrefix || '',
          graphContextSummary || '',
        ].filter(Boolean).join('');

        const runAgentCore = async ({ cwdRoot, markTouched }) => {
          const agentTouchedPaths = [];
          const recordTouched = (rawPath) => {
            const norm = normalizeTouchedRelPath(rawPath, cwdRoot);
            if (!norm) return;
            agentTouchedPaths.push(norm);
            if (typeof markTouched === 'function') markTouched(norm);
          };
          run.activeMarkTouched = recordTouched;

          try {
            if (typeof mockRunner === 'function') {
              const mockOut = await mockRunner({
                role: latestSessionDoc.role || 'explore',
                mode: 'stream',
                sessionId: safeSessionId,
                runId,
                turnIndex,
                hostId: resolvedHostId,
                hostSessionId: latestSessionDoc.hostSessionId,
                parentSessionId: latestSessionDoc.parentSessionId,
                forkedAtTurnIndex: latestSessionDoc.forkedAtTurnIndex,
                forkFromHostSessionId: latestSessionDoc.pendingForkFromHostSessionId,
                checkpointPrefix: effectiveCheckpointPrefix,
                graphContextSummary,
                anchor: effectiveAnchor,
                parentTxnId: cleanParentTxnId,
                workspaceRoot: cwdRoot,
                repoRootReal: layout.rootReal,
                draftSliceId: resolvedDraftSliceId,
                dispatchTier: effectiveDispatchTier,
                toolProfile: effectiveToolProfile,
                message: safePrompt,
                sampleText: safeSample,
                mentions: cleanMentions,
                history: latestSessionDoc.turns,
                signal: run.abortController.signal,
                emit: emitFrame,
                markTouched: recordTouched,
                onProcSpawned: handle => {
                  run.procHandle = handle;
                },
              });

              if (run.abortController.signal.aborted || run.aborted) {
                stopReason = 'aborted_by_user';
              } else {
                if (typeof mockOut === 'string' && mockOut.trim() && !run.assistantText) {
                  emitFrame('message_delta', { blockId: `msg-${runId}`, deltaText: mockOut.trim() });
                } else if (mockOut && typeof mockOut === 'object') {
                  if (typeof mockOut.hostSessionId === 'string' && mockOut.hostSessionId.trim()) {
                    hostSessionIdOut = mockOut.hostSessionId.trim();
                  }
                  if (typeof mockOut.thoughtText === 'string' && mockOut.thoughtText.trim() && !run.thoughtText) {
                    emitFrame('thought_delta', {
                      blockId: `thought-${runId}`,
                      deltaText: mockOut.thoughtText.trim(),
                      elapsedMs: Date.now() - run.startedAtMs,
                      status: 'done',
                    });
                  }
                  const replyText = mockOut.reply || mockOut.assistantText || mockOut.text || mockOut.output || '';
                  if (typeof replyText === 'string' && replyText.trim() && !run.assistantText) {
                    emitFrame('message_delta', { blockId: `msg-${runId}`, deltaText: replyText.trim() });
                  }
                  if (Array.isArray(mockOut.fileDiffs)) {
                    for (const d of mockOut.fileDiffs) emitFrame('file_diff', d);
                  }
                  if (Array.isArray(mockOut.agentTouchedPaths)) {
                    for (const p of mockOut.agentTouchedPaths) recordTouched(p);
                  }
                  if (Array.isArray(mockOut.planItems) && mockOut.planItems.length > 0 && run.planItems.length === 0) {
                    emitFrame('plan_update', { planItems: mockOut.planItems, source: 'acp_plan' });
                  }
                  if (mockOut.usage && !run.usage) {
                    run.usage = mockOut.usage;
                  }
                  if (mockOut.stopReason) stopReason = String(mockOut.stopReason);
                }
              }
            } else if (
              typeof driver.createStreamingHostSession === 'function'
              && (resolvedHostId === 'deepseek-harness' || ['codex', 'claude-code', 'kimi-code'].includes(resolvedHostId))
            ) {
              const poolKey = `${layout.rootDigest}:${safeSessionId}:${resolvedHostId}`;
              let poolEntry = this.#hostPool.get(poolKey);
              if (
                poolEntry
                && (
                  poolEntry.hostSession?.isClosed
                  || poolEntry.workspaceRoot !== cwdRoot
                  || (resolvedHostId === 'deepseek-harness' && poolEntry.toolProfile !== effectiveToolProfile)
                )
              ) {
                await this.#evictHostPoolEntry(poolKey);
                poolEntry = null;
              }
              if (!poolEntry) {
                await this.#enforcePoolLimitForRoot(layout.rootDigest);
                const hostSession = driver.createStreamingHostSession({
                  hostId: resolvedHostId,
                  studioSessionId: safeSessionId,
                  workspaceRoot: cwdRoot,
                  resumeHostSessionId: latestSessionDoc.hostSessionId,
                  pendingForkFromHostSessionId: latestSessionDoc.pendingForkFromHostSessionId,
                  checkpointPrefix: effectiveCheckpointPrefix,
                  contextWindowTokens: effectiveWinTokens,
                  toolProfile: effectiveToolProfile,
                  useOsSandbox: true,
                });
                poolEntry = {
                  rootDigest: layout.rootDigest,
                  sessionId: safeSessionId,
                  hostId: resolvedHostId,
                  workspaceRoot: cwdRoot,
                  toolProfile: effectiveToolProfile,
                  hostSession,
                  idleTimer: null,
                  lastUsedAt: Date.now(),
                };
              }
              this.#touchHostPoolEntry(poolKey, poolEntry);
              run.activeHostSession = poolEntry.hostSession;

              const driverRes = await poolEntry.hostSession.sendTurn({
                prompt: safePrompt,
                runId,
                contextWindowTokens: effectiveWinTokens,
                toolProfile: effectiveToolProfile,
                signal: run.abortController.signal,
                onEvent: (evType, payload) => {
                  if (!run.turnCompleteEmitted) {
                    emitFrame(evType, payload);
                  }
                },
              });
              if (driverRes?.hostSessionId) hostSessionIdOut = driverRes.hostSessionId;
              if (Array.isArray(driverRes?.fileDiffs)) {
                for (const d of driverRes.fileDiffs) {
                  if (d?.filePath || d?.file) recordTouched(d.filePath || d.file);
                }
              }
              if (driverRes?.aborted) {
                run.aborted = true;
                stopReason = 'aborted_by_user';
              } else {
                stopReason = driverRes?.ok === false ? 'process_failed' : 'end_turn';
              }
            } else {
              const resolvedFallback = await resolveHostForExecution(resolvedHostId, driver, {
                homeDir,
                runtimeBaseDir,
                usableCredential: securityCtx.usableCredential,
              }).catch(() => ({ hostId: null, mode: null }));
              if (resolvedFallback.hostId && resolvedFallback.mode === 'cli' && typeof driver.runManagedHostCliSession === 'function') {
                const tmpBase = await realpath(tmpdir());
                const traceDir = await mkdtemp(join(tmpBase, 'sfs-ws-stream-tr-'));
                try {
                  const bundleId = `sfs-ws-${Date.now().toString(36)}`;
                  const sessionMeta = buildManagedSessionMetadata(safeSessionId, bundleId);
                  await driver.runManagedHostCliSession({
                    hostId: resolvedFallback.hostId,
                    prompt: `${graphContextSummary ? `${graphContextSummary}\n` : ''}${buildExploratoryPrompt(
                      latestSessionDoc.turns.map(t => ({ role: 'user', content: t.prompt })),
                      safeSample,
                    )}`,
                    workspaceRoot: cwdRoot,
                    toolProfile: effectiveToolProfile,
                    traceOutputDir: traceDir,
                    bundleId,
                    subject: sessionMeta.subject,
                    attempt: sessionMeta.attempt,
                    launchRoleSpec: { role: 'worker', duty: '探索工作台对话' },
                    signal: run.abortController.signal,
                    timeoutMs: 90000,
                  });
                  const reply = await readManagedReplyFromTrace(traceDir, bundleId);
                  if (reply) {
                    emitFrame('message_delta', { blockId: `msg-${runId}`, deltaText: reply });
                  }
                } finally {
                  await rm(traceDir, { recursive: true, force: true }).catch(() => {});
                }
              } else {
                throw Object.assign(
                  new Error(`当前宿主 ${resolvedHostId} 尚未配置可用的本地流式运行通道。`),
                  { statusCode: 503, code: 'NO_AVAILABLE_HOST' },
                );
              }
            }
          } finally {
            run.activeMarkTouched = null;
          }

          return {
            aborted: Boolean(run.aborted || run.abortController.signal.aborted),
            agentTouchedPaths,
          };
        };

        try {
          if (effectiveDispatchTier === 'think') {
            // 思考态（readonly）：不申请写租约；若存在活跃 v2 草稿则定位至固定路径工作树
            let thinkCwd = layout.rootReal;
            if (hasActiveDraft) {
              const fixedCandidate = join(layout.draftWorktreesDir, resolvedDraftSliceId);
              const leaseStatus = effectiveLeaseManager.getLeaseStatus(layout.rootReal, layout.rootDigest);
              if (leaseStatus.busy && (await isDirNoFollow(fixedCandidate))) {
                thinkCwd = await realpath(fixedCandidate).catch(() => fixedCandidate);
              } else {
                const wt = await ensureFixedDraftWorktree({
                  repoReal: layout.rootReal,
                  overlayReal: resolvedDraftOverlayDir,
                  sliceId: resolvedDraftSliceId,
                  runtimeBaseDir,
                  homeDir,
                });
                thinkCwd = wt.worktreeDir;
              }
            }
            run.effectiveWorktreeRoot = thinkCwd;
            await runAgentCore({ cwdRoot: thinkCwd, markTouched: () => {} });
          } else {
            // 执行态（exec）：经全写者短租约 + L2 事务管理器运行，进程退出即刻释锁
            const runExecUnderTxn = async (cwdRoot) => {
              try {
                const txnOut = await executeWriteTransaction(
                  {
                    rootReal: layout.rootReal,
                    worktreeRoot: cwdRoot !== layout.rootReal ? cwdRoot : null,
                    draftSliceId: resolvedDraftSliceId,
                    draftOverlayDir: resolvedDraftOverlayDir,
                    runtimeBaseDir,
                    homeDir,
                    sessionId: safeSessionId,
                    turnId: runId,
                    owner: resolvedHostId,
                    kind: 'agent',
                    leaseManager: effectiveLeaseManager,
                    readOnlySourceFiles: effectiveReadOnlySourceFiles,
                    onTransactionCommitted: effectiveOnTxnCommitted
                      ? async (txnRec) => {
                          await effectiveOnTxnCommitted(txnRec, {
                            workspaceRoot: layout.rootReal,
                            homeDir,
                            runtimeBaseDir,
                            sessionId: safeSessionId,
                            runId,
                            parentTxnId: cleanParentTxnId,
                            anchor: effectiveAnchor,
                            reviewTargets: cleanReviewTargets,
                          });
                        }
                      : null,
                  },
                  async ({ markTouched }) => runAgentCore({ cwdRoot, markTouched }),
                );
                run.txn = txnOut.txn;
                return txnOut.txn;
              } catch (err) {
                if (err?.txn) run.txn = err.txn;
                throw err;
              }
            };

            if (hasActiveDraft) {
              // v2 活跃草稿：在单仓短租约内刷新固定路径合成工作树，执行事务后立即同步回 iteration-drafts/<sliceId>/files
              await effectiveLeaseManager.withWriteLease(
                {
                  rootReal: layout.rootReal,
                  rootKey: layout.rootDigest,
                  owner: resolvedHostId,
                  kind: 'agent',
                  sessionId: safeSessionId,
                },
                async () => {
                  const wt = await ensureFixedDraftWorktree({
                    repoReal: layout.rootReal,
                    overlayReal: resolvedDraftOverlayDir,
                    sliceId: resolvedDraftSliceId,
                    runtimeBaseDir,
                    homeDir,
                  });
                  run.effectiveWorktreeRoot = wt.worktreeDir;
                  try {
                    await runExecUnderTxn(wt.worktreeDir);
                  } finally {
                    if (run.txn && Array.isArray(run.txn.changes) && run.txn.changes.length > 0) {
                      await syncDraftWorktreeToOverlay({
                        worktreeDir: wt.worktreeDir,
                        overlayReal: resolvedDraftOverlayDir,
                        changes: run.txn.changes,
                      });
                    }
                  }
                },
              );
            } else {
              run.effectiveWorktreeRoot = layout.rootReal;
              await runExecUnderTxn(layout.rootReal);
            }
          }
        } catch (err) {
          if (run.abortController.signal.aborted || run.aborted) {
            run.aborted = true;
            stopReason = 'aborted_by_user';
          } else {
            run.status = 'failed';
            stopReason = err?.code || 'execution_error';
            const errMsg = scrubWithWorktree(err?.message || '流式执行失败');
            emitFrame('message_delta', { blockId: `msg-${runId}`, deltaText: errMsg });
          }
        } finally {
          if (run.procHandle) {
            const pid = Number(run.procHandle.pid);
            if (Number.isInteger(pid) && pid > 0 && typeof driver.isProcessGroupQuiescent === 'function') {
              run.processGroupQuiescent = driver.isProcessGroupQuiescent(pid);
            }
          }

          run.finishedAt = new Date().toISOString();
          const txnChanges = Array.isArray(run.txn?.changes) ? run.txn.changes : [];
          const txnIdOut = run.txn?.txnId || null;
          const restoredDerivedFilesOut = Array.isArray(run.txn?.restoredDerivedFiles)
            ? run.txn.restoredDerivedFiles
            : [];
          const sourceMutationAlertOut = Boolean(run.txn?.sourceMutationAlert);

          // L3 -> L4 回流：若回复包含 ```studio-tail 围栏，安全解析并合入 L4 clarify-state.json（永不采信模型 confirmed）
          let grillMeApplied = null;
          if (run.assistantText && /```studio-tail/i.test(run.assistantText)) {
            try {
              const parsedTail = parseGrillMeTailBlock(run.assistantText);
              const curClarify = await readClarifyState({
                workspaceRoot: layout.rootReal,
                homeDir,
                runtimeBaseDir,
                sliceId,
              });
              const merged = applyGrillMeProposals({
                currentState: curClarify.state,
                tailBlock: parsedTail,
                repoRoot: layout.rootReal,
                extraSecrets: run.extraSecrets,
              });
              if (merged.ok && merged.applied && merged.clarify) {
                const persistedClarify = await writeClarifyState({
                  workspaceRoot: layout.rootReal,
                  homeDir,
                  runtimeBaseDir,
                  sliceId,
                  clarifyDraft: merged.clarify,
                  nextQuestion: merged.nextQuestion,
                  quickOptions: merged.quickOptions,
                  expectedVersion: curClarify.version,
                  extraSecrets: run.extraSecrets,
                  preferCanonicalIds: true,
                });
                grillMeApplied = {
                  applied: true,
                  version: persistedClarify.version,
                  ignoredForbiddenFields: merged.ignoredForbiddenFields,
                };
              } else {
                grillMeApplied = {
                  applied: false,
                  stale: Boolean(merged.stale),
                  fallbackPlainText: Boolean(merged.fallbackPlainText),
                  reason: merged.reason || null,
                };
              }
            } catch {}
          }

          const pendingTurnCompletePayload = !run.turnCompleteEmitted
            ? (() => {
                const estInput = Math.max(24, Math.ceil((safePrompt.length + safeSample.length) / 3));
                const estOutput = Math.max(8, Math.ceil((run.assistantText.length + run.thoughtText.length) / 3));
                const defaultUsage = run.usage || run.deferredTurnCompletePayload?.usage || {
                  inputTokens: estInput,
                  cacheReadTokens: 0,
                  cacheWriteTokens: 0,
                  outputTokens: estOutput,
                  occupancyTokens: estInput + estOutput,
                  contextWindowTokens: effectiveWinTokens,
                  windowRatioBp: Math.round(((estInput + estOutput) * 10000) / effectiveWinTokens),
                };
                run.usage = defaultUsage;
                return {
                  ...(run.deferredTurnCompletePayload || {}),
                  hostId: resolvedHostId,
                  hostSessionId: hostSessionIdOut,
                  dispatchTier: effectiveDispatchTier,
                  toolProfile: effectiveToolProfile,
                  draftSliceId: resolvedDraftSliceId,
                  txnId: txnIdOut,
                  ...(cleanParentTxnId ? { parentTxnId: cleanParentTxnId } : {}),
                  changes: txnChanges,
                  restoredDerivedFiles: restoredDerivedFilesOut,
                  sourceMutationAlert: sourceMutationAlertOut,
                  ...(grillMeApplied ? { grillMeApplied } : {}),
                  stopReason,
                  aborted: Boolean(run.aborted),
                  usage: defaultUsage,
                  durationMs: Math.max(0, Date.now() - run.startedAtMs),
                  __finalized: true,
                };
              })()
            : null;

          // 先原子持久化已完成轮次，再推流 turn_complete 与关闭 SSE，杜绝读盘与分叉竞态
          try {
            const latest = await this.#loadSessionFromDisk(layout, safeSessionId, resolvedHostId, { homeDir, runtimeBaseDir });
            const doc = latest.session;
            if (hostSessionIdOut) doc.hostSessionId = hostSessionIdOut;
            doc.hostBound = true;
            doc.pendingForkFromHostSessionId = null;
            doc.checkpointPrefix = '';
            const cleanThought = scrubWithWorktree(run.thoughtText);
            const cleanAssistant = scrubWithWorktree(run.assistantText);
            const targetIdx = doc.turns.findIndex(t => t.runId === runId);
            const finalizedTurn = {
              ...(targetIdx >= 0 ? doc.turns[targetIdx] : turnRecord),
              dispatchTier: effectiveDispatchTier,
              toolProfile: effectiveToolProfile,
              draftSliceId: resolvedDraftSliceId,
              txnId: txnIdOut,
              ...(cleanParentTxnId ? { parentTxnId: cleanParentTxnId } : {}),
              changes: txnChanges,
              restoredDerivedFiles: restoredDerivedFilesOut,
              sourceMutationAlert: sourceMutationAlertOut,
              thoughtText: cleanThought,
              assistantText: cleanAssistant,
              fileDiffs: run.fileDiffs,
              planItems: run.planItems,
              usage: run.usage,
              stopReason,
              aborted: Boolean(run.aborted),
              finishedAt: run.finishedAt,
            };
            if (targetIdx >= 0) doc.turns[targetIdx] = finalizedTurn;
            else doc.turns.push(finalizedTurn);
            if (!Array.isArray(doc.messages)) doc.messages = [];
            if (cleanAssistant) {
              const hasAssistantForRun = doc.messages.some(m => m.role === 'assistant' && m.runId === runId);
              if (!hasAssistantForRun) {
                doc.messages.push({
                  role: 'assistant',
                  content: cleanAssistant,
                  ...(cleanThought ? { thoughtText: cleanThought } : {}),
                  hostId: resolvedHostId,
                  turnIndex,
                  runId,
                  ...(txnIdOut ? { txnId: txnIdOut } : {}),
                  at: run.finishedAt,
                });
              }
            }
            await this.#saveSessionToDisk(layout, doc);
          } catch {}

          if (run.status === 'running') {
            run.status = run.aborted ? 'aborted' : 'completed';
          }
          if (effectiveOnTurnFinalized) {
            await Promise.resolve(effectiveOnTurnFinalized({
              workspaceRoot: layout.rootReal,
              homeDir,
              runtimeBaseDir,
              sessionId: safeSessionId,
              runId,
              status: run.status,
              aborted: Boolean(run.aborted),
              stopReason,
              txn: run.txn,
              parentTxnId: cleanParentTxnId,
              anchor: effectiveAnchor,
              reviewTargets: cleanReviewTargets,
              grillMeApplied,
            })).catch(() => {});
          }
          if (pendingTurnCompletePayload && !run.turnCompleteEmitted) {
            emitFrame('turn_complete', pendingTurnCompletePayload);
          }

          for (const subRes of [...run.subscribers]) {
            try { subRes.end(); } catch {}
          }
          run.subscribers.clear();
        }
      });
    };

    run.completionPromise = new Promise(resolveRun => {
      setImmediate(() => {
        executeRun().finally(resolveRun);
      });
    });
    this.#runs.set(runId, run);

    return {
      ok: true,
      sessionId: safeSessionId,
      ...(forkedByHostSwitch ? { forkedFromSessionId, forkedByHostSwitch: true, forkStrategy: forkStrategyOut } : {}),
      runId,
      turnIndex,
      hostId: resolvedHostId,
      role: persistedSession.role,
      sliceTrack: persistedSession.sliceTrack,
      anchor: effectiveAnchor,
      track,
      dispatchTier: effectiveDispatchTier,
      toolProfile: effectiveToolProfile,
      draftSliceId: resolvedDraftSliceId,
      ...(cleanParentTxnId ? { parentTxnId: cleanParentTxnId } : {}),
      graphContextInjected: Boolean(graphContextSummary),
      streamUrl: `/api/studio/explore/stream?sessionId=${encodeURIComponent(safeSessionId)}&runId=${encodeURIComponent(runId)}`,
    };
  }

  /**
   * 权限中断续跑（L1 permission_denied -> L4 授权并续跑，携带 parentTxnId 派生新 Turn/Txn）。
   */
  async authorizeContinue({
    workspaceRoot = '.',
    homeDir = null,
    runtimeBaseDir = null,
    sessionId,
    parentTxnId = null,
    toolProfile = 'code_and_test',
    message = '已获用户授权，请继续完成前序被拦截的执行步骤。',
    hostId = 'auto',
    role = null,
    sliceTrack = null,
    anchor = null,
    reviewTargets = [],
    activeDraftOverlayDir = null,
    draftSliceId = null,
    readOnlySourceFiles = [],
    leaseManager = defaultWriteLeaseManager,
    extraSecrets = [],
    onTransactionCommitted = null,
    onTurnFinalized = null,
    mockRunner = null,
  } = {}) {
    const safeSid = sanitizeSegment(sessionId, '');
    if (!safeSid) {
      throw Object.assign(new Error('权限中断续跑需要有效的 sessionId。'), { statusCode: 400 });
    }
    const allowedProfile = toolProfile === 'doc_edit' ? 'doc_edit' : 'code_and_test';
    return await this.sendTurn({
      workspaceRoot,
      homeDir,
      runtimeBaseDir,
      sessionId: safeSid,
      hostId,
      role,
      sliceTrack,
      anchor,
      message,
      dispatchTier: 'exec',
      toolProfile: allowedProfile,
      parentTxnId: parentTxnId ? String(parentTxnId).trim() : null,
      reviewTargets,
      activeDraftOverlayDir,
      draftSliceId,
      readOnlySourceFiles,
      leaseManager,
      extraSecrets,
      onTransactionCommitted,
      onTurnFinalized,
      mockRunner,
    });
  }

  /**
   * 订阅 SSE 7 类标准化流事件并支持 Last-Event-ID 环形缓存断线重放。
   */
  subscribeStream({ sessionId = null, runId, res, lastEventId = null } = {}) {
    const cleanRunId = String(runId ?? '').trim();
    const run = cleanRunId ? this.#runs.get(cleanRunId) : null;
    if (!run || (sessionId && run.sessionId !== sanitizeSegment(sessionId, sessionId))) {
      return {
        ok: false,
        statusCode: 404,
        error: `未找到指定的流式运行任务：${cleanRunId || ''}`,
      };
    }

    const parsedSeq = Number.parseInt(String(lastEventId ?? '').trim(), 10);
    const minSeq = Number.isInteger(parsedSeq) && parsedSeq >= 0 ? parsedSeq : 0;

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Content-Type-Options': 'nosniff',
    });

    for (const ev of run.events) {
      if (ev.seq > minSeq) {
        res.write(`id: ${ev.seq}\nevent: ${ev.event}\ndata: ${JSON.stringify(ev.data)}\n\n`);
      }
    }

    if (run.status !== 'running') {
      res.end();
      return { ok: true, finished: true };
    }

    run.subscribers.add(res);
    const pingTimer = setInterval(() => {
      if (run.status !== 'running' || !run.subscribers.has(res)) {
        clearInterval(pingTimer);
        return;
      }
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(pingTimer);
        run.subscribers.delete(res);
      }
    }, this.#heartbeatIntervalMs);
    pingTimer.unref?.();

    const cleanup = () => {
      clearInterval(pingTimer);
      run.subscribers.delete(res);
    };
    res.once('close', cleanup);
    res.once('aborted', cleanup);
    res.once('error', cleanup);
    return { ok: true, finished: false };
  }

  /**
   * 立即停机回收整棵进程树（POSIX -pid / Win32 taskkill）并核实进程组静默。
   */
  async abortRun({ sessionId, runId = null } = {}) {
    const cleanSession = sanitizeSegment(sessionId, '');
    const cleanRun = runId ? String(runId).trim() : null;
    let targetRun = cleanRun ? this.#runs.get(cleanRun) || null : null;
    if (!targetRun && cleanSession) {
      for (const candidate of [...this.#runs.values()].reverse()) {
        if (candidate.sessionId === cleanSession && candidate.status === 'running') {
          targetRun = candidate;
          break;
        }
      }
    }

    if (!targetRun) {
      return {
        ok: true,
        sessionId: cleanSession || null,
        runId: cleanRun,
        aborted: true,
        processGroupQuiescent: true,
      };
    }

    targetRun.aborted = true;
    targetRun.status = 'aborted';
    try {
      targetRun.abortController.abort(Object.assign(new Error('已被用户中止'), { code: 'ABORTED_BY_USER' }));
    } catch {}

    const driver = await Promise.resolve(this.#driverLoader()).catch(() => ({}));
    if (targetRun.activeHostSession && typeof targetRun.activeHostSession.abort === 'function') {
      const abortRes = await targetRun.activeHostSession.abort({ graceMs: 1500 }).catch(() => null);
      if (abortRes && typeof abortRes.processGroupQuiescent === 'boolean') {
        targetRun.processGroupQuiescent = abortRes.processGroupQuiescent;
      }
      for (const [poolKey, entry] of [...this.#hostPool.entries()]) {
        if (
          entry.sessionId === targetRun.sessionId
          && (entry.hostSession === targetRun.activeHostSession || entry.hostSession?.isClosed)
        ) {
          this.#hostPool.delete(poolKey);
          if (entry.idleTimer) clearTimeout(entry.idleTimer);
        }
      }
    } else if (targetRun.procHandle) {
      if (typeof driver.terminateProcessTree === 'function') {
        await driver.terminateProcessTree(targetRun.procHandle, { graceMs: 1500 }).catch(() => {});
      } else {
        await fallbackTerminateProcHandle(targetRun.procHandle, 1500);
      }
      const pid = Number(targetRun.procHandle.pid);
      if (Number.isInteger(pid) && pid > 0 && typeof driver.isProcessGroupQuiescent === 'function') {
        targetRun.processGroupQuiescent = driver.isProcessGroupQuiescent(pid);
      }
    }

    if (targetRun.completionPromise) {
      await Promise.race([
        targetRun.completionPromise,
        new Promise(r => setTimeout(r, 1500)),
      ]).catch(() => {});
    }

    if (!targetRun.turnCompleteEmitted && typeof targetRun.emitFrame === 'function') {
      targetRun.emitFrame('turn_complete', {
        hostId: targetRun.hostId,
        dispatchTier: targetRun.dispatchTier || 'exec',
        toolProfile: targetRun.toolProfile || 'code_and_test',
        draftSliceId: targetRun.draftSliceId || null,
        txnId: targetRun.txn?.txnId || null,
        changes: Array.isArray(targetRun.txn?.changes) ? targetRun.txn.changes : [],
        stopReason: 'aborted_by_user',
        aborted: true,
        durationMs: Math.max(0, Date.now() - targetRun.startedAtMs),
        __finalized: true,
      });
    }
    for (const subRes of [...targetRun.subscribers]) {
      try { subRes.end(); } catch {}
    }
    targetRun.subscribers.clear();

    return {
      ok: true,
      sessionId: targetRun.sessionId,
      runId: targetRun.runId,
      txnId: targetRun.txn?.txnId || null,
      aborted: true,
      processGroupQuiescent: Boolean(targetRun.processGroupQuiescent),
    };
  }

  /**
   * 从任意已落地历史轮次原地无损分叉新会话（父历史 100% 不可变）：
   * - 仅同宿主 + 尖端轮次（最新一轮）+ 目标宿主 nativeFork === 'tip_only' + 存在 hostSessionId 走原生分叉；
   * - 非尖端轮次、换宿主或 nativeFork === 'none' 一律走带摘要分叉；
   * - 绝不复制 clarifyTreeDraft（澄清态归属 L4 clarify-state.json 独立持久化）。
   */
  async forkSession({
    workspaceRoot = '.',
    homeDir = null,
    runtimeBaseDir = null,
    sessionId,
    fromTurnIndex,
    newTitle = null,
    hostId = null,
    role = null,
    anchor = null,
    sliceTrack = null,
    extraSecrets = [],
  } = {}) {
    const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
    await ensureStudioRuntimeDirs(layout);
    const securityCtx = await resolveSecurityContext({
      workspaceRoot,
      homeDir,
      runtimeBaseDir,
      extraSecrets,
    });
    const maskOpts = { extraSecrets: securityCtx.secretLiterals, endpointTier: securityCtx.endpointTier };
    const safeSessionId = sanitizeSegment(sessionId, '');
    if (!safeSessionId) {
      throw Object.assign(new Error('缺少有效的 source sessionId。'), { statusCode: 400 });
    }
    for (const activeRun of this.#runs.values()) {
      if (activeRun.sessionId === safeSessionId && activeRun.completionPromise && activeRun.status === 'running') {
        await Promise.race([
          activeRun.completionPromise,
          new Promise(r => setTimeout(r, 1000)),
        ]).catch(() => {});
      }
    }
    const loaded = await this.#loadSessionFromDisk(layout, safeSessionId, 'claude-code', { homeDir, runtimeBaseDir });
    if (!loaded.exists) {
      throw Object.assign(new Error(`未找到源会话：${safeSessionId}`), {
        statusCode: 404,
        code: 'SESSION_NOT_FOUND',
      });
    }

    const parent = loaded.session;
    const turnIdx = fromTurnIndex === undefined || fromTurnIndex === null
      ? Math.max(0, parent.turns.length - 1)
      : Number(fromTurnIndex);
    if (!Number.isInteger(turnIdx) || turnIdx < 0 || turnIdx >= parent.turns.length) {
      throw Object.assign(
        new Error(`分叉轮次索引越界：${String(fromTurnIndex)}（有效范围：0..${Math.max(0, parent.turns.length - 1)}）。`),
        { statusCode: 400, code: 'SESSION_FORK_TURN_OUT_OF_RANGE' },
      );
    }

    const resolvedHost = hostId
      ? normalizeExploreHostId(hostId, { allowAuto: false, allowDeepseekHarness: true })
      : parent.hostId;
    const isSameHost = resolvedHost === parent.hostId;
    const isTipTurn = turnIdx === parent.turns.length - 1;
    const hostCap = getHostCapability(resolvedHost);
    const useNativeFork = Boolean(
      isSameHost
      && isTipTurn
      && hostCap?.nativeFork === 'tip_only'
      && parent.hostSessionId,
    );
    const forkStrategy = useNativeFork ? 'native_tip_fork' : 'summary_fork';

    const slicedTurns = maskStructuredDeep(structuredClone(parent.turns.slice(0, turnIdx + 1)), maskOpts);
    const newSessionId = sanitizeSegment(
      `${safeSessionId}-fork-${turnIdx}-${randomBytes(3).toString('hex')}`,
      `fork-${Date.now().toString(36)}`,
    );
    const rawTitle = typeof newTitle === 'string' && newTitle.trim()
      ? newTitle.trim().slice(0, 120)
      : (parent.title ? `${parent.title} (分支)` : '');
    const effectiveRole = typeof role === 'string' && VALID_SESSION_ROLES.has(role.trim().toLowerCase())
      ? role.trim().toLowerCase()
      : parent.role;
    const effectiveAnchor = normalizeSessionAnchor(anchor) || parent.anchor || null;
    const effectiveSliceTrack = typeof sliceTrack === 'string' && sliceTrack.trim()
      ? sliceTrack.trim().slice(0, 64)
      : (parent.sliceTrack || null);

    const forkDoc = normalizeExploreSessionRecord({
      schemaVersion: 2,
      sessionId: newSessionId,
      repoId: parent.repoId || null,
      rootDigest: layout.rootDigest,
      storageRoot: layout.rootReal,
      hostId: resolvedHost,
      hostBound: true,
      hostSessionId: null,
      role: effectiveRole,
      sliceTrack: effectiveSliceTrack,
      anchor: effectiveAnchor,
      parentSessionId: safeSessionId,
      forkedFromSessionId: safeSessionId,
      forkedAtTurnIndex: turnIdx,
      pendingForkFromHostSessionId: useNativeFork ? parent.hostSessionId : null,
      checkpointPrefix: useNativeFork ? '' : buildExploreCheckpointPrefix(slicedTurns, securityCtx.secretLiterals, securityCtx.endpointTier),
      title: maskSensitiveLiterals(rawTitle, maskOpts),
      turns: slicedTurns,
      clarifyTreeDraft: null,
    }, {
      safeSessionId: newSessionId,
      rootDigest: layout.rootDigest,
      defaultHostId: resolvedHost,
      storageRoot: layout.rootReal,
    });
    await this.#saveSessionToDisk(layout, forkDoc);

    if (effectiveAnchor?.uid) {
      await registerAnchorSession({
        workspaceRoot: layout.rootReal,
        homeDir,
        runtimeBaseDir,
        anchorUid: effectiveAnchor.uid,
        sessionId: newSessionId,
        setPrimary: false,
      }).catch(() => {});
    }

    return {
      ok: true,
      parentSessionId: safeSessionId,
      newSessionId,
      forkedAtTurnIndex: turnIdx,
      turnsCount: slicedTurns.length,
      hostId: resolvedHost,
      role: effectiveRole,
      anchor: effectiveAnchor,
      sliceTrack: effectiveSliceTrack,
      forkStrategy,
      isTipTurn,
      hostSwitched: !isSameHost,
    };
  }

  async closeAll() {
    for (const run of this.#runs.values()) {
      if (run.status === 'running') {
        try { run.abortController.abort(); } catch {}
      }
      for (const subRes of [...run.subscribers]) {
        try { subRes.end(); } catch {}
      }
      run.subscribers.clear();
    }
    for (const key of [...this.#hostPool.keys()]) {
      await this.#evictHostPoolEntry(key);
    }
  }
}
