// @requirement REQ-STUDIO-008
// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-019
// @feature STU011
// @feature STU012
// @feature STU020
// @feature STU022
// @scenario S-016
// @scenario S-017
// @scenario S-025
// @scenario S-027

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { constants as fsConstants, lstatSync, realpathSync } from 'node:fs';
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  unlink,
} from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, relative, resolve } from 'node:path';
import { ALL_COMPLETENESS_DIMENSIONS, refreshVersionLock } from 'artifact-graph';
import { defaultWriteLeaseManager } from './execution-txn-manager.mjs';
import { maskSensitiveLiterals } from './sheet-guard.mjs';

export { ALL_COMPLETENESS_DIMENSIONS };

export const STUDIO_UI_STATE_SCHEMA_VERSION = 2;
export const STUDIO_RELEASE_POINTER_SCHEMA = 'studio-release-pointer@1';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SENSITIVE_STATE_KEYS = new Set([
  'sampleText',
  'rawRows',
  'sampleRows',
  'csrfToken',
  'apiKey',
  'realApiKey',
  'xApiKey',
  'api_key',
  'ephemeralToken',
  'submitterToken',
  'adminToken',
  'accessToken',
  'refreshToken',
  'token',
  'password',
  'secret',
  'authHeader',
  'authorization',
]);
const CANONICAL_HOST_ALIASES = new Map([
  ['antigravity', 'antigravity'],
  ['agy', 'antigravity'],
  ['claude', 'claude-code'],
  ['claude-code', 'claude-code'],
  ['codex', 'codex'],
  ['workbuddy', 'workbuddy'],
  ['qoder', 'qoder'],
  ['kimi', 'kimi-code'],
  ['kimi-code', 'kimi-code'],
]);
const VALID_ACTIVE_SCREENS = new Set(['launcher', 'project']);
const VALID_DENSITY_MODES = new Set(['guided', 'workbench']);
const VALID_ENTRY_ROLES = new Set(['author', 'author_preview', 'colleague']);
const VALID_PREVIEW_ROLES = new Set(['author', 'colleague']);
const VALID_RIGHT_TABS = new Set(['report', 'grid', 'diff', 'overview']);
const VALID_RIGHT_PANE_KINDS = new Set(['ag_grid', 'html_preview', 'diff']);
const VALID_HANDOFF_STATUSES = new Set(['pending_intake', 'incorporated', 'dismissed']);
const VALID_DENSITY_AUTO_REASONS = new Set([
  'handoff_bundle',
  'complex_data_or_scripts',
  'active_fleet_or_portfolio',
  'default_guided',
  'manual_override',
]);
const RETRYABLE_WIN_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const VALID_TRI_VIEWS = new Set(['run', 'wizard', 'overview']);
const VALID_CONSUMER_MODES = new Set(['editable', 'locked_consumer']);
const VALID_DEV_TABS = new Set(['workbench', 'lifecycle', 'review', 'graph', 'runtime', 'guide']);
const VALID_BATCH_STATUSES = new Set(['idle', 'running', 'completed', 'interrupted']);
const VALID_SLICE_RUN_STATUSES = new Set([
  'idle',
  'running',
  'pausing',
  'paused',
  'interrupted',
  'error',
  'completed',
]);
const VALID_FOCUS_STEPS = new Set(['chat', 'steps', 'decision', 'verify', 'activate']);
const VALID_SECURITY_TIERS = new Set(['intranet', 'public', 'unconfigured']);
const VALID_ARTIFACT_KINDS = new Set([
  'skill_assistant',
  'internal_webapp',
  'process_governance',
  'hybrid_skill_webapp',
]);
const EXCLUDED_STAGING_SEGMENTS = new Set([
  '.git',
  'node_modules',
  '.skill-family-studio',
  'runtime',
  'private-samples',
  'eval-vault',
  'appdata',
  'build-env',
  '.runs',
  '.release-skill',
]);

export const DIMENSION_LABELS_ZH = Object.freeze({
  value: '价值边界 (value)',
  ontology: '领域对象 (ontology)',
  epistemology: '依据与验真 (epistemology)',
  methodology: '执行方法 (methodology)',
});

export const NON_REMOVABLE_PIPELINE_NODES = Object.freeze([
  Object.freeze({
    id: 'sheet_privacy_guard',
    name: '先选表防泄密守卫',
    label: '先选表防泄密守卫',
    removable: false,
    enabled: true,
    dim: 'methodology',
    dimensions: ['methodology'],
  }),
  Object.freeze({
    id: 'human_decision_gate',
    name: '盲区人话拍板与红线锁定门禁',
    label: '盲区人话拍板与红线锁定门禁',
    removable: false,
    enabled: true,
    dim: 'value',
    dimensions: ['value'],
  }),
  Object.freeze({
    id: 'human_truth_blind_eval',
    name: '人工定标盲测与真实验真门禁',
    label: '人工定标盲测与真实验真门禁',
    removable: false,
    enabled: true,
    dim: 'epistemology',
    dimensions: ['epistemology'],
  }),
  Object.freeze({
    id: 'redaction_export_guard',
    name: '敏感脱敏与净室导出底线守卫',
    label: '敏感脱敏与净室导出底线守卫',
    removable: false,
    enabled: true,
    dim: 'ontology',
    dimensions: ['ontology'],
  }),
]);

export const OPTIONAL_PIPELINE_NODES = Object.freeze([
  Object.freeze({
    id: 'industry_glossary',
    name: '行业术语与口径词库复核',
    label: '行业术语与口径词库复核',
    removable: true,
    enabled: true,
    dim: 'ontology',
    dimensions: ['ontology'],
  }),
  Object.freeze({
    id: 'humanize_expression',
    name: '拍板后自然中文表达润色',
    label: '拍板后自然中文表达润色',
    removable: true,
    enabled: false,
    dim: 'methodology',
    dimensions: ['methodology'],
  }),
  Object.freeze({
    id: 'adversarial_recheck',
    name: '对抗样例加严复测',
    label: '对抗样例加严复测',
    removable: true,
    enabled: false,
    dim: 'epistemology',
    dimensions: ['epistemology'],
  }),
]);

export const DEFAULT_PIPELINE_NODES = Object.freeze([
  ...NON_REMOVABLE_PIPELINE_NODES,
  ...OPTIONAL_PIPELINE_NODES,
]);

export const RUNTIME_STORE_ERROR_CODES = Object.freeze({
  INSTANCE_LOCK_ACTIVE: 'INSTANCE_LOCK_ACTIVE',
  ZOMBIE_LOCK_RECOVERED: 'ZOMBIE_LOCK_RECOVERED',
  SYMLINK_FORBIDDEN: 'SYMLINK_FORBIDDEN',
  PATH_ESCAPE_FORBIDDEN: 'PATH_ESCAPE_FORBIDDEN',
  UI_STATE_CORRUPT_RECOVERED: 'UI_STATE_CORRUPT_RECOVERED',
  RELEASE_IMMUTABLE_EXISTS: 'RELEASE_IMMUTABLE_EXISTS',
  RELEASE_NOT_FOUND: 'RELEASE_NOT_FOUND',
  NO_VERIFIED_RELEASE: 'NO_VERIFIED_RELEASE',
  PIPELINE_ASSEMBLY_INVALID: 'PIPELINE_ASSEMBLY_INVALID',
  ITERATION_DRAFT_NOT_FOUND: 'ITERATION_DRAFT_NOT_FOUND',
  ITERATION_DRAFT_EVAL_REQUIRED: 'ITERATION_DRAFT_EVAL_REQUIRED',
  INVALID_CREDENTIAL_API_KEY: 'INVALID_CREDENTIAL_API_KEY',
  INVALID_CREDENTIAL_BASE_URL: 'INVALID_CREDENTIAL_BASE_URL',
  CREDENTIAL_PROFILE_NOT_FOUND: 'CREDENTIAL_PROFILE_NOT_FOUND',
  INVALID_CREDENTIAL_STATUS: 'INVALID_CREDENTIAL_STATUS',
  INSECURE_CREDENTIAL_PERMISSIONS: 'INSECURE_CREDENTIAL_PERMISSIONS',
});

function makeStoreError(code, message, statusCode = 400, extra = {}) {
  return Object.assign(new Error(message), { code, statusCode, ...extra });
}

function sleep(ms) {
  return new Promise(resolveTimer => setTimeout(resolveTimer, ms));
}

function normalizePosixSlashes(p) {
  return String(p ?? '').replace(/\\/g, '/');
}

function hasForbiddenKeysDeep(value, seen = new Set()) {
  if (!value || typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some(item => hasForbiddenKeysDeep(item, seen));
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) return true;
    if (hasForbiddenKeysDeep(value[key], seen)) return true;
  }
  return false;
}

/**
 * 计算路径的 16 位十六进制 SHA-256 摘要（与 setup-advisor 保持同算法）。
 */
export function computePathDigest(absPath) {
  return createHash('sha256').update(String(absPath || ''), 'utf8').digest('hex').slice(0, 16);
}

/**
 * 归一化切片标识为纯 ASCII 标识符，严格匹配 ^[a-z0-9][a-z0-9-]{0,62}$。
 */
export function normalizeSliceId(raw) {
  const input = String(raw ?? '').trim();
  const lower = input.toLowerCase();
  if (/^[a-z0-9][a-z0-9-]{0,62}$/.test(lower)) {
    return lower;
  }

  const hasNonAscii = /[^\x00-\x7f]/.test(input);
  let asciiSlug = lower
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');

  if (hasNonAscii) {
    const suffix = createHash('sha256').update(input, 'utf8').digest('hex').slice(0, 6);
    if (!asciiSlug) {
      asciiSlug = `slice-${suffix}`;
    } else {
      const maxPrefixLen = 63 - suffix.length - 1;
      const trimmedPrefix = asciiSlug.slice(0, Math.max(1, maxPrefixLen)).replace(/-+$/g, '');
      asciiSlug = trimmedPrefix ? `${trimmedPrefix}-${suffix}` : `slice-${suffix}`;
    }
  } else if (!asciiSlug) {
    const suffix = createHash('sha256').update(input || 'empty', 'utf8').digest('hex').slice(0, 8);
    asciiSlug = `slice-${suffix}`;
  }

  if (!/^[a-z0-9]/.test(asciiSlug)) {
    asciiSlug = `s-${asciiSlug}`;
  }
  asciiSlug = asciiSlug.slice(0, 63).replace(/-+$/g, '');
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(asciiSlug)) {
    return `slice-${createHash('sha256').update(input || 'fallback', 'utf8').digest('hex').slice(0, 8)}`;
  }
  return asciiSlug;
}

/**
 * 解析默认仓外偏好及运行态目录布局。
 */
export function resolveDefaultStudioPaths({ homeDir = homedir() } = {}) {
  const rawHome = String(homeDir || homedir());
  if (!rawHome.trim() || rawHome.includes('\0')) {
    throw makeStoreError(RUNTIME_STORE_ERROR_CODES.PATH_ESCAPE_FORBIDDEN, '无效的用户主目录路径。', 400);
  }
  const resolvedHome = resolve(rawHome);
  const prefsDir = join(resolvedHome, '.skill-family-studio');
  const runtimeRootDir = join(prefsDir, 'runtime');
  return {
    homeDir: resolvedHome,
    prefsDir,
    prefsFile: join(prefsDir, 'preferences.json'),
    modelProfilesFile: join(prefsDir, 'model-profiles.json'),
    daemonsIndexDir: join(prefsDir, 'daemons'),
    exploratorySessionsDir: join(prefsDir, 'exploratory-sessions'),
    runtimeRootDir,
    defaultProjectsRoot: join(resolvedHome, 'SkillStudio', 'Projects'),
  };
}

/**
 * 校验目标路径位于 baseDir 之内，且 baseDir 本身及通往目标的每一段祖先与叶节点均非符号链接。
 */
export async function assertSafePathWithinBase(baseDir, targetPath) {
  const rawBase = String(baseDir ?? '');
  const rawTarget = String(targetPath ?? '');
  if (!rawBase.trim() || !rawTarget.trim() || rawBase.includes('\0') || rawTarget.includes('\0')) {
    throw makeStoreError(RUNTIME_STORE_ERROR_CODES.PATH_ESCAPE_FORBIDDEN, '路径包含空字节或空白非法字符。', 400);
  }

  const resolvedBase = resolve(rawBase);
  const resolvedTarget = resolve(rawTarget);

  try {
    const baseSt = await lstat(resolvedBase);
    if (baseSt.isSymbolicLink()) {
      throw makeStoreError(
        RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN,
        `基准目录为符号链接，已拒绝访问：${resolvedBase}`,
        400,
      );
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  const baseNorm = normalizePosixSlashes(resolvedBase).replace(/\/+$/, '') || '/';
  const targetNorm = normalizePosixSlashes(resolvedTarget);
  const baseWithSlash = baseNorm === '/' ? '/' : `${baseNorm}/`;

  if (targetNorm !== baseNorm && !targetNorm.startsWith(baseWithSlash)) {
    throw makeStoreError(
      RUNTIME_STORE_ERROR_CODES.PATH_ESCAPE_FORBIDDEN,
      `目标路径越出允许目录边界：${resolvedTarget}`,
      400,
    );
  }

  const rel = targetNorm === baseNorm ? '' : targetNorm.slice(baseWithSlash.length);
  const segments = rel.split('/').filter(Boolean);
  let cursor = resolvedBase;
  for (const seg of segments) {
    if (seg === '.' || seg === '..') {
      throw makeStoreError(
        RUNTIME_STORE_ERROR_CODES.PATH_ESCAPE_FORBIDDEN,
        `目标路径包含非法相对段：${resolvedTarget}`,
        400,
      );
    }
    cursor = join(cursor, seg);
    try {
      const st = await lstat(cursor);
      if (st.isSymbolicLink()) {
        throw makeStoreError(
          RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN,
          `路径包含符号链接逃逸风险，已拒绝操作：${cursor}`,
          400,
        );
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
  }
  return resolvedTarget;
}

export const assertNoSymlinkPath = assertSafePathWithinBase;

/**
 * 解析受管工作区规范绝对路径。
 */
export async function resolveCanonicalWorkspaceRoot(workspaceRoot = '.') {
  const raw = String(workspaceRoot ?? '').trim();
  if (!raw || raw.includes('\0')) {
    throw makeStoreError(RUNTIME_STORE_ERROR_CODES.PATH_ESCAPE_FORBIDDEN, '无效的工作区路径。', 400);
  }
  const resolved = resolve(raw);
  try {
    return await realpath(resolved);
  } catch {
    return resolved;
  }
}

/**
 * 计算某受管工作区在仓外的完整受管运行态路径布局（支持 homeDir 与 runtimeBaseDir 注入隔离）。
 */
export async function resolveStudioRuntimeLayout({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  const rootReal = await resolveCanonicalWorkspaceRoot(workspaceRoot);
  const rootDigest = computePathDigest(rootReal);
  const effectiveHome = homeDir ? resolve(String(homeDir)) : homedir();
  const defaultPaths = resolveDefaultStudioPaths({ homeDir: effectiveHome });

  const runtimeBase = runtimeBaseDir
    ? resolve(String(runtimeBaseDir))
    : defaultPaths.runtimeRootDir;

  // 若显式传入 runtimeBaseDir 且未传入 homeDir，则将安全边界与全局索引也隔离在 runtimeBaseDir 内部，避免触碰真实主目录
  const safeBaseBoundary = runtimeBaseDir
    ? (homeDir ? defaultPaths.homeDir : runtimeBase)
    : defaultPaths.homeDir;

  const runtimeDir = await assertSafePathWithinBase(safeBaseBoundary, join(runtimeBase, rootDigest));
  const credentialsDir = await assertSafePathWithinBase(safeBaseBoundary, join(runtimeBase, 'credentials'));
  const daemonsDir = join(runtimeDir, 'daemons');
  const daemonIndexDir = runtimeBaseDir && !homeDir
    ? join(runtimeBase, '.daemons-index')
    : defaultPaths.daemonsIndexDir;

  return {
    rootReal,
    rootDigest,
    safeBaseBoundary,
    prefsDir: runtimeBaseDir && !homeDir ? runtimeBase : defaultPaths.prefsDir,
    runtimeBase,
    runtimeParent: runtimeBase,
    credentialsDir,
    runtimeDir,
    daemonsDir,
    lockFile: join(daemonsDir, `${rootDigest}.lock`),
    daemonIndexFile: join(daemonIndexDir, `${rootDigest}.json`),
    uiStateFile: join(runtimeDir, 'ui-state.json'),
    currentReleaseFile: join(runtimeDir, 'current-release.json'),
    reviewsFile: join(runtimeDir, 'reviews.json'),
    runtimeRegistryFile: join(runtimeDir, 'runtime-registry.json'),
    workspaceProjectsFile: join(runtimeDir, 'workspace-projects.json'),
    exploratoryDraftFile: join(runtimeDir, 'exploratory-draft.json'),
    clarifyStateFile: join(runtimeDir, 'clarify-state.json'),
    pendingConfirmFile: join(runtimeDir, 'pending-confirm.json'),
    txnDir: join(runtimeDir, 'txn'),
    draftWorktreesDir: join(runtimeDir, 'draft-worktrees'),
    releasesDir: join(runtimeDir, 'releases'),
    iterationDraftsDir: join(runtimeDir, 'iteration-drafts'),
    sessionsDir: join(runtimeDir, 'sessions'),
    handoffsDir: join(runtimeDir, 'handoffs'),
    appdataDir: join(runtimeDir, 'appdata'),
    appdataBackupsDir: join(runtimeDir, 'appdata', 'backups'),
    privateSamplesDir: join(runtimeDir, 'private-samples'),
    evalVaultDir: join(runtimeDir, 'eval-vault'),
    evalVaultCasesDir: join(runtimeDir, 'eval-vault', 'cases'),
    evalVaultReceiptsDir: join(runtimeDir, 'eval-vault', 'receipts'),
    buildEnvDir: join(runtimeDir, 'build-env'),
    stagingDir: join(runtimeDir, 'staging'),
    socketsDir: join(runtimeDir, 'sockets'),
    tracesDir: join(runtimeDir, 'traces'),
    jobsDir: join(runtimeDir, 'jobs'),
    logsDir: join(runtimeDir, 'logs'),
  };
}

/**
 * 确保仓外运行态基础目录存在且路径全程无符号链接。
 */
export async function ensureStudioRuntimeDirs(layout) {
  const dirsToEnsure = [
    layout.runtimeBase || layout.runtimeParent,
    layout.credentialsDir,
    layout.runtimeDir,
    layout.daemonsDir,
    dirname(layout.daemonIndexFile),
    layout.releasesDir,
    layout.iterationDraftsDir,
    layout.txnDir,
    layout.draftWorktreesDir,
    layout.sessionsDir,
    layout.handoffsDir,
    layout.appdataDir,
    layout.appdataBackupsDir,
    layout.privateSamplesDir,
    layout.evalVaultDir,
    layout.evalVaultCasesDir,
    layout.evalVaultReceiptsDir,
    layout.buildEnvDir,
    layout.stagingDir,
    layout.socketsDir,
    layout.tracesDir,
    layout.jobsDir,
    layout.logsDir,
  ].filter(Boolean);
  for (const dirPath of dirsToEnsure) {
    const safeDir = await assertSafePathWithinBase(layout.safeBaseBoundary, dirPath);
    const existing = await lstat(safeDir).catch(() => null);
    if (!existing || !existing.isDirectory()) {
      await mkdir(safeDir, { recursive: true });
    }
  }
  if (process.platform !== 'win32') {
    for (const privDir of [layout.socketsDir, layout.credentialsDir]) {
      if (!privDir) continue;
      const st = await lstat(privDir).catch(() => null);
      if (st && (st.mode & 0o777) !== 0o700) {
        await chmod(privDir, 0o700).catch(() => {});
      }
    }
  }
  return layout;
}

// ─── 受保护外部模型凭据存储（仓外 <runtimeBase>/credentials/<profileId>.json，0o600） ───

const VALID_CREDENTIAL_STATUSES = new Set([
  'healthy',
  'auth_expired',
  'quota_exhausted',
  'unreachable',
  'unprobed',
]);

async function resolveCredentialsStorage({ homeDir = null, runtimeBaseDir = null } = {}) {
  const effectiveHome = homeDir ? resolve(String(homeDir)) : homedir();
  const defaultPaths = resolveDefaultStudioPaths({ homeDir: effectiveHome });
  const runtimeBase = runtimeBaseDir
    ? resolve(String(runtimeBaseDir))
    : defaultPaths.runtimeRootDir;
  const safeBaseBoundary = runtimeBaseDir
    ? (homeDir ? defaultPaths.homeDir : runtimeBase)
    : defaultPaths.homeDir;
  const credentialsDir = await assertSafePathWithinBase(safeBaseBoundary, join(runtimeBase, 'credentials'));
  return {
    effectiveHome,
    runtimeBase,
    safeBaseBoundary,
    credentialsDir,
  };
}

function toSafeCredentialView(doc) {
  if (!doc || typeof doc !== 'object') return null;
  const rawKey = typeof doc.apiKey === 'string' ? doc.apiKey : '';
  const maskedKey = doc.maskedKey || (rawKey.length >= 4 ? `****${rawKey.slice(-4)}` : '****');
  return {
    profileId: doc.profileId || 'default',
    provider: doc.provider || 'openai-compatible',
    label: doc.label || '',
    baseUrl: doc.baseUrl || '',
    model: doc.model || 'gpt-4o-mini',
    maskedKey,
    status: VALID_CREDENTIAL_STATUSES.has(doc.status) ? doc.status : 'unprobed',
    lastErrorCode: doc.lastErrorCode ?? null,
    lastProbedAt: doc.lastProbedAt ?? null,
    boundAt: doc.boundAt ?? null,
    updatedAt: doc.updatedAt ?? null,
  };
}

/**
 * 安全读取本地凭据文件：严禁符号链接并在非 Windows 平台严格校验 0600 权限（过宽即失败关闭）。
 */
async function readCredentialJsonSecure(safeBaseBoundary, credPath) {
  await assertSafePathWithinBase(safeBaseBoundary, credPath);
  const st = await lstat(credPath);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw makeStoreError(
      RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN,
      `凭据文件为符号链接或非常规文件，已拒绝读取：${credPath}`,
      403,
    );
  }
  if (process.platform !== 'win32' && (st.mode & 0o077) !== 0) {
    throw makeStoreError(
      RUNTIME_STORE_ERROR_CODES.INSECURE_CREDENTIAL_PERMISSIONS,
      `凭据文件权限过宽（须严格为 0600），已拒绝读取：${credPath}`,
      403,
    );
  }
  return readJsonSafeNoSymlink(safeBaseBoundary, credPath);
}

/**
 * 单端严格读取指定 profileId 的凭据配置（遇 0644 权限过宽或符号链接直接抛出 403，禁止静默修复）。
 */
export async function readBoundCredentialProfileSecret({
  homeDir = null,
  runtimeBaseDir = null,
  profileId = 'default',
} = {}) {
  const safeProfileId = normalizeSliceId(profileId || 'default');
  const storage = await resolveCredentialsStorage({ homeDir, runtimeBaseDir });
  const credPath = await assertSafePathWithinBase(
    storage.safeBaseBoundary,
    join(storage.credentialsDir, `${safeProfileId}.json`),
  );
  try {
    return await readCredentialJsonSecure(storage.safeBaseBoundary, credPath);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * 原子绑定外部模型 API Key 到仓外受保护目录 <runtimeBase>/credentials/<profileId>.json (0o600)。
 */
export async function bindExternalCredentialProfile({
  homeDir = null,
  runtimeBaseDir = null,
  profileId = 'default',
  provider = 'openai-compatible',
  baseUrl = '',
  apiKey = '',
  model = 'gpt-4o-mini',
  label = '',
} = {}) {
  const cleanApiKey = String(apiKey ?? '').trim();
  if (!cleanApiKey || cleanApiKey.length < 4) {
    throw makeStoreError(
      RUNTIME_STORE_ERROR_CODES.INVALID_CREDENTIAL_API_KEY,
      '请提供至少 4 个字符的有效模型访问密钥（API Key）。',
      400,
    );
  }

  const cleanProvider = String(provider || 'openai-compatible').trim() || 'openai-compatible';
  const rawBaseUrl = String(baseUrl || '').trim() || (
    cleanProvider === 'deepseek' ? 'https://api.deepseek.com/v1' : 'https://api.openai.com/v1'
  );
  let parsedUrl;
  try {
    parsedUrl = new URL(rawBaseUrl);
  } catch {
    throw makeStoreError(
      RUNTIME_STORE_ERROR_CODES.INVALID_CREDENTIAL_BASE_URL,
      '模型服务地址（baseUrl）格式无效，须为合法的 http:// 或 https:// 地址。',
      400,
    );
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw makeStoreError(
      RUNTIME_STORE_ERROR_CODES.INVALID_CREDENTIAL_BASE_URL,
      '模型服务地址仅允许 http:// 或 https:// 协议。',
      400,
    );
  }

  const safeProfileId = normalizeSliceId(profileId || 'default');
  const storage = await resolveCredentialsStorage({ homeDir, runtimeBaseDir });
  await assertSafePathWithinBase(storage.safeBaseBoundary, storage.runtimeBase);
  await mkdir(storage.credentialsDir, { recursive: true });
  if (process.platform !== 'win32') {
    await chmod(storage.credentialsDir, 0o700).catch(() => {});
  }

  const credPath = await assertSafePathWithinBase(
    storage.safeBaseBoundary,
    join(storage.credentialsDir, `${safeProfileId}.json`),
  );
  let existing = null;
  try {
    existing = await readCredentialJsonSecure(storage.safeBaseBoundary, credPath);
  } catch (err) {
    if (
      err?.code !== 'ENOENT'
      && err?.code !== RUNTIME_STORE_ERROR_CODES.INSECURE_CREDENTIAL_PERMISSIONS
    ) {
      throw err;
    }
  }
  const nowIso = new Date().toISOString();
  const maskedKey = `****${cleanApiKey.slice(-4)}`;

  const record = {
    schemaVersion: 1,
    profileId: safeProfileId,
    provider: cleanProvider,
    label: String(label || '').trim(),
    baseUrl: rawBaseUrl,
    model: String(model || 'gpt-4o-mini').trim() || 'gpt-4o-mini',
    apiKey: cleanApiKey,
    maskedKey,
    status: existing?.status && VALID_CREDENTIAL_STATUSES.has(existing.status) ? existing.status : 'unprobed',
    lastErrorCode: existing?.lastErrorCode ?? null,
    lastProbedAt: existing?.lastProbedAt ?? null,
    boundAt: existing?.boundAt || nowIso,
    updatedAt: nowIso,
  };

  await writeAtomicWithFsync(credPath, `${JSON.stringify(record, null, 2)}\n`, {
    baseDir: storage.safeBaseBoundary,
    mode: 0o600,
  });
  if (process.platform !== 'win32') {
    await chmod(credPath, 0o600).catch(() => {});
  }

  const safeView = toSafeCredentialView(record);
  return {
    ok: true,
    ...safeView,
    storedPath: credPath,
  };
}

/**
 * 列出已绑定外部模型配置的安全脱敏元数据视图（绝不含明文 apiKey）。
 */
export async function listBoundCredentialProfiles({
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  const storage = await resolveCredentialsStorage({ homeDir, runtimeBaseDir });
  const entries = await readdir(storage.credentialsDir, { withFileTypes: true }).catch(() => []);
  const profiles = [];
  for (const ent of entries) {
    if (ent.isDirectory() || !ent.name.endsWith('.json')) continue;
    const full = join(storage.credentialsDir, ent.name);
    try {
      const doc = await readCredentialJsonSecure(storage.safeBaseBoundary, full);
      const view = toSafeCredentialView(doc);
      if (view) profiles.push(view);
    } catch (err) {
      if (
        err?.code === RUNTIME_STORE_ERROR_CODES.INSECURE_CREDENTIAL_PERMISSIONS
        || err?.code === RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN
      ) {
        profiles.push({
          profileId: ent.name.slice(0, -'.json'.length) || 'default',
          status: 'permission_denied',
          lastErrorCode: err.code,
        });
      }
    }
  }
  profiles.sort((a, b) => (a.profileId < b.profileId ? -1 : a.profileId > b.profileId ? 1 : 0));
  return {
    ok: true,
    profiles,
    credentialsDir: storage.credentialsDir,
  };
}

/**
 * 仅供服务端内部使用的明文凭据加载器（用于本地回环代理注头与全通道 extraSecrets 擦除）。
 */
export async function loadBoundCredentialSecrets({
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  const storage = await resolveCredentialsStorage({ homeDir, runtimeBaseDir });
  const entries = await readdir(storage.credentialsDir, { withFileTypes: true }).catch(() => []);
  const profiles = [];
  const secretSet = new Set();

  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith('.json') || ent.isSymbolicLink()) continue;
    const full = join(storage.credentialsDir, ent.name);
    try {
      const doc = await readCredentialJsonSecure(storage.safeBaseBoundary, full);
      if (!doc || typeof doc !== 'object' || Array.isArray(doc)) continue;
      profiles.push(doc);
      if (typeof doc.apiKey === 'string' && doc.apiKey.trim().length >= 4) {
        secretSet.add(doc.apiKey.trim());
      }
    } catch (err) {
      if (
        err?.code === RUNTIME_STORE_ERROR_CODES.INSECURE_CREDENTIAL_PERMISSIONS
        || err?.code === RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN
      ) {
        continue;
      }
    }
  }
  profiles.sort((a, b) => (String(a.profileId) < String(b.profileId) ? -1 : String(a.profileId) > String(b.profileId) ? 1 : 0));
  return {
    profiles,
    secretLiterals: [...secretSet],
  };
}

/**
 * 记录已绑定外部模型配置的最近探活或运行期健康状态。
 */
export async function updateCredentialHealthStatus({
  homeDir = null,
  runtimeBaseDir = null,
  profileId = 'default',
  status,
  lastErrorCode = null,
  lastProbedAt = new Date().toISOString(),
} = {}) {
  const cleanStatus = String(status ?? '').trim();
  if (!VALID_CREDENTIAL_STATUSES.has(cleanStatus)) {
    throw makeStoreError(
      RUNTIME_STORE_ERROR_CODES.INVALID_CREDENTIAL_STATUS,
      `无效的凭据健康状态：${cleanStatus}`,
      400,
    );
  }
  const safeProfileId = normalizeSliceId(profileId || 'default');
  const storage = await resolveCredentialsStorage({ homeDir, runtimeBaseDir });
  const credPath = await assertSafePathWithinBase(
    storage.safeBaseBoundary,
    join(storage.credentialsDir, `${safeProfileId}.json`),
  );

  let existing;
  try {
    existing = await readCredentialJsonSecure(storage.safeBaseBoundary, credPath);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw makeStoreError(
        RUNTIME_STORE_ERROR_CODES.CREDENTIAL_PROFILE_NOT_FOUND,
        `未找到外部模型配置：${safeProfileId}`,
        404,
      );
    }
    throw err;
  }

  const nowIso = new Date().toISOString();
  const updated = {
    ...existing,
    status: cleanStatus,
    lastErrorCode: lastErrorCode ?? null,
    lastProbedAt: lastProbedAt || nowIso,
    updatedAt: nowIso,
  };
  await writeAtomicWithFsync(credPath, `${JSON.stringify(updated, null, 2)}\n`, {
    baseDir: storage.safeBaseBoundary,
    mode: 0o600,
  });
  if (process.platform !== 'win32') {
    await chmod(credPath, 0o600).catch(() => {});
  }
  return {
    ok: true,
    ...toSafeCredentialView(updated),
  };
}

/**
 * 三步原子写协议：lstat 拒软链 -> 同目录隐藏 .tmp + fileHandle.sync() -> rename（含 Windows 5 次指数退避）。
 */
export async function writeAtomicWithFsync(
  targetPath,
  data,
  {
    baseDir = null,
    mode = 0o644,
    maxWindowsRetries = 5,
    retryBaseMs = 20,
    _renameImpl = null,
    _fsyncImpl = null,
  } = {},
) {
  const effectiveBase = baseDir ? resolve(baseDir) : dirname(resolve(targetPath));
  const safeTarget = await assertSafePathWithinBase(effectiveBase, targetPath);
  const parentDir = dirname(safeTarget);
  await assertSafePathWithinBase(effectiveBase, parentDir);
  await mkdir(parentDir, { recursive: true });

  // 二次校验目标本身不是符号链接
  try {
    const st = await lstat(safeTarget);
    if (st.isSymbolicLink()) {
      throw makeStoreError(
        RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN,
        `写目标为符号链接，已拒绝覆盖：${safeTarget}`,
        400,
      );
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  const tmpName = `.${basename(safeTarget)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  const tmpPath = join(parentDir, tmpName);
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data ?? ''), 'utf8');
  const doRename = _renameImpl || rename;

  let fh = null;
  try {
    fh = await open(tmpPath, 'w', mode);
    let offset = 0;
    while (offset < buf.length) {
      const { bytesWritten } = await fh.write(buf, offset, buf.length - offset);
      offset += bytesWritten;
    }
    if (_fsyncImpl) {
      await _fsyncImpl(fh);
    } else {
      await fh.sync();
    }
  } catch (err) {
    await fh?.close().catch(() => {});
    await unlink(tmpPath).catch(() => {});
    throw err;
  }
  await fh.close();

  let lastErr = null;
  for (let attempt = 0; attempt <= maxWindowsRetries; attempt += 1) {
    try {
      await doRename(tmpPath, safeTarget);
      return { path: safeTarget, bytes: buf.length, attempts: attempt + 1 };
    } catch (err) {
      lastErr = err;
      if (RETRYABLE_WIN_RENAME_CODES.has(err?.code) && attempt < maxWindowsRetries) {
        await sleep(retryBaseMs * (2 ** attempt));
        continue;
      }
      break;
    }
  }

  await unlink(tmpPath).catch(() => {});
  throw lastErr;
}

// ─── 单写者互斥队列（按 rootDigest 委托至统一全写者短租约 defaultWriteLeaseManager） ───

/**
 * 将同工作区的状态/版本指针写操作串行化，与 server.mjs 及智能体写事务共用同一把按仓短租约。
 */
export function enqueueForRoot(rootDigest, taskFn) {
  const rawKey = String(rootDigest || 'default');
  const scopeMatch = /^(ui|release|daemon|task-bindings):(.+)$/.exec(rawKey);
  const rootKey = scopeMatch ? scopeMatch[2] : rawKey;
  const owner = scopeMatch ? `runtime-store:${scopeMatch[1]}` : 'runtime-store';
  return defaultWriteLeaseManager.withWriteLease(
    {
      rootKey,
      owner,
      kind: 'deterministic',
    },
    () => taskFn(),
  );
}

/**
 * 按 rootDigest 分组的单写者版本锁刷新互斥队列（串联 artifact-graph refreshVersionLock）。
 */
export class VersionLockQueue {
  #tails = new Map();

  enqueue(rootKey, taskFn) {
    const key = String(rootKey || 'default');
    const prev = this.#tails.get(key) || Promise.resolve();
    const run = prev.then(
      () => taskFn(),
      () => taskFn(),
    );
    let settled;
    settled = run.then(
      () => undefined,
      () => undefined,
    ).finally(() => {
      if (this.#tails.get(key) === settled) {
        this.#tails.delete(key);
      }
    });
    this.#tails.set(key, settled);
    return run;
  }

  async refreshVersionLock(workspaceRoot, options = {}) {
    const rootReal = await resolveCanonicalWorkspaceRoot(workspaceRoot);
    const digest = computePathDigest(rootReal);
    return this.enqueue(digest, () => refreshVersionLock(rootReal, options));
  }
}

export const defaultVersionLockQueue = new VersionLockQueue();

// ─── 单实例排他守护进程锁与残留中断作业自愈 ───

function defaultIsPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function defaultHttpHealthProbe(port, timeoutMs = 800) {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    return Promise.resolve(null);
  }
  return new Promise(resolveProbe => {
    const req = httpRequest(
      { host: '127.0.0.1', port, path: '/api/health', method: 'GET', timeout: timeoutMs },
      res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          try {
            const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            resolveProbe(res.statusCode === 200 ? data : null);
          } catch {
            resolveProbe(null);
          }
        });
      },
    );
    req.on('error', () => resolveProbe(null));
    req.on('timeout', () => {
      req.destroy();
      resolveProbe(null);
    });
    req.end();
  });
}

async function readJsonSafeNoSymlink(baseDir, filePath) {
  await assertSafePathWithinBase(baseDir, filePath);
  const raw = await readFile(filePath, 'utf8');
  return JSON.parse(raw);
}

/**
 * 以 O_CREAT | O_EXCL 取得 daemons/<rootDigest>.lock 排他锁；遇活锁返回复用，遇僵尸锁则经 .reclaim.<nonce> 原子抢占清理。
 */
export async function acquireDaemonLock({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  port = 0,
  url = null,
  healthProbeImpl = defaultHttpHealthProbe,
  pidAliveImpl = defaultIsPidAlive,
  maxReclaimAttempts = 5,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);

  const myNonce = randomBytes(16).toString('hex');
  let recoveredZombieLock = false;

  for (let attempt = 0; attempt <= maxReclaimAttempts; attempt += 1) {
    await assertSafePathWithinBase(layout.safeBaseBoundary, layout.lockFile);
    const nowIso = new Date().toISOString();
    const lockPayload = {
      schemaVersion: 1,
      pid: process.pid,
      port: Number(port) || 0,
      url: url || (Number(port) > 0 ? `http://127.0.0.1:${Number(port)}/` : null),
      rootReal: layout.rootReal,
      rootDigest: layout.rootDigest,
      nonce: myNonce,
      startedAt: nowIso,
      heartbeatAt: nowIso,
    };

    try {
      const fh = await open(
        layout.lockFile,
        fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY,
        0o600,
      );
      try {
        await fh.writeFile(`${JSON.stringify(lockPayload, null, 2)}\n`, 'utf8');
        await fh.sync();
      } finally {
        await fh.close();
      }

      await writeAtomicWithFsync(
        layout.daemonIndexFile,
        `${JSON.stringify(lockPayload, null, 2)}\n`,
        { baseDir: layout.safeBaseBoundary, mode: 0o644 },
      );

      return {
        acquired: true,
        reused: false,
        recoveredZombieLock,
        code: recoveredZombieLock
          ? RUNTIME_STORE_ERROR_CODES.ZOMBIE_LOCK_RECOVERED
          : 'INSTANCE_LOCK_ACQUIRED',
        lock: lockPayload,
        lockFile: layout.lockFile,
        layout,
        release: () => releaseDaemonLock({
          lockFile: layout.lockFile,
          daemonIndexFile: layout.daemonIndexFile,
          baseDir: layout.safeBaseBoundary,
          nonce: myNonce,
        }),
      };
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
    }

    // 锁文件已存在：先校验非符号链接再探活
    let existingLock = null;
    let corruptLock = false;
    try {
      existingLock = await readJsonSafeNoSymlink(layout.safeBaseBoundary, layout.lockFile);
    } catch (readErr) {
      if (readErr?.code === 'ENOENT') continue;
      if (readErr?.code === RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN) throw readErr;
      corruptLock = true;
    }

    if (!corruptLock && existingLock && typeof existingLock === 'object') {
      const pidAlive = Boolean(pidAliveImpl(existingLock.pid));
      const existingPort = Number(existingLock.port) || 0;
      if (pidAlive && existingPort > 0) {
        const health = await healthProbeImpl(existingPort, 800);
        const matches = Boolean(
          health
          && health.ok === true
          && health.service === 'skill-family-studio'
          && Number(health.pid) === Number(existingLock.pid)
          && health.rootDigest === layout.rootDigest,
        );
        if (matches) {
          return {
            acquired: false,
            reused: true,
            recoveredZombieLock: false,
            code: RUNTIME_STORE_ERROR_CODES.INSTANCE_LOCK_ACTIVE,
            port: existingPort,
            url: existingLock.url || `http://127.0.0.1:${existingPort}/`,
            lock: existingLock,
            lockFile: layout.lockFile,
            layout,
          };
        }
      }
    }

    // 判定为僵尸锁：通过 .reclaim.<myNonce> 排他抢占清理，防止并发双清他人新锁
    const reclaimPath = `${layout.lockFile}.reclaim.${myNonce}`;
    let reclaimFh = null;
    try {
      reclaimFh = await open(
        reclaimPath,
        fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY,
        0o600,
      );
      await reclaimFh.close();
      reclaimFh = null;

      let latestLock = null;
      let latestCorrupt = false;
      try {
        latestLock = await readJsonSafeNoSymlink(layout.safeBaseBoundary, layout.lockFile);
      } catch (reReadErr) {
        if (reReadErr?.code === 'ENOENT') {
          await unlink(reclaimPath).catch(() => {});
          continue;
        }
        if (reReadErr?.code === RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN) throw reReadErr;
        latestCorrupt = true;
      }

      const sameLockTarget = corruptLock
        ? latestCorrupt
        : (latestLock && latestLock.nonce === existingLock?.nonce);

      if (sameLockTarget) {
        await unlink(layout.lockFile).catch(unlinkErr => {
          if (unlinkErr?.code !== 'ENOENT') throw unlinkErr;
        });
        recoveredZombieLock = true;
      }
    } catch (reclaimErr) {
      if (reclaimErr?.code === 'EEXIST') {
        await sleep(120);
        continue;
      }
      throw reclaimErr;
    } finally {
      if (reclaimFh) await reclaimFh.close().catch(() => {});
      await unlink(reclaimPath).catch(() => {});
    }
  }

  throw makeStoreError(
    'DAEMON_LOCK_CONTENTION',
    `工作区 ${layout.rootDigest} 的守护锁抢占重试超过上限 (${maxReclaimAttempts})。`,
    409,
  );
}

/**
 * 仅在锁文件 nonce 仍匹配自身时更新 port/url/heartbeatAt。
 */
export async function updateDaemonLockMetadata(layout, nonce, patch = {}) {
  const existing = await readJsonSafeNoSymlink(layout.safeBaseBoundary, layout.lockFile);
  if (!existing || existing.nonce !== nonce) {
    throw makeStoreError('DAEMON_LOCK_LOST', '守护进程锁所有权已变更，拒绝覆写锁载荷。', 409);
  }
  const updated = {
    ...existing,
    ...patch,
    nonce,
    rootDigest: layout.rootDigest,
    rootReal: layout.rootReal,
    heartbeatAt: new Date().toISOString(),
  };
  await writeAtomicWithFsync(
    layout.lockFile,
    `${JSON.stringify(updated, null, 2)}\n`,
    { baseDir: layout.safeBaseBoundary, mode: 0o600 },
  );
  await writeAtomicWithFsync(
    layout.daemonIndexFile,
    `${JSON.stringify(updated, null, 2)}\n`,
    { baseDir: layout.safeBaseBoundary, mode: 0o644 },
  );
  return updated;
}

/**
 * 仅当锁文件 nonce 仍属于当前守护进程时释放排他锁与索引。
 */
export async function releaseDaemonLock({ lockFile, daemonIndexFile = null, baseDir = null, nonce }) {
  try {
    const safeBase = baseDir || dirname(dirname(lockFile));
    const current = await readJsonSafeNoSymlink(safeBase, lockFile);
    if (current?.nonce === nonce) {
      await unlink(lockFile).catch(() => {});
      if (daemonIndexFile) {
        const idx = await readJsonSafeNoSymlink(safeBase, daemonIndexFile).catch(() => null);
        if (idx?.nonce === nonce) {
          await unlink(daemonIndexFile).catch(() => {});
        }
      }
      return true;
    }
  } catch (err) {
    if (err?.code === 'ENOENT') return false;
  }
  return false;
}

/**
 * 启动自愈：将仓外 jobs/*.json 及 ui-state.json 中残留的 running/reworking 作业改写为 interrupted，保留检查点卡。
 */
export async function recoverInterruptedJobs({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);

  const recoveredJobIds = [];
  const recoveredSliceIds = [];
  const nowIso = new Date().toISOString();

  const jobFiles = await readdir(layout.jobsDir, { withFileTypes: true }).catch(() => []);
  for (const ent of jobFiles) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    const jobPath = join(layout.jobsDir, ent.name);
    try {
      const job = await readJsonSafeNoSymlink(layout.safeBaseBoundary, jobPath);
      if (job && (job.status === 'running' || job.status === 'reworking')) {
        const updatedJob = {
          ...job,
          status: 'interrupted',
          interruptedReason: 'daemon_unclean_exit_recovered',
          recoveredAt: nowIso,
        };
        await writeAtomicWithFsync(jobPath, `${JSON.stringify(updatedJob, null, 2)}\n`, {
          baseDir: layout.safeBaseBoundary,
        });
        recoveredJobIds.push(job.jobId || basename(ent.name, '.json'));
        if (job.sliceId) recoveredSliceIds.push(normalizeSliceId(job.sliceId));
      }
    } catch {
      // 忽略损坏单作业文件，避免阻塞恢复
    }
  }

  // 同步核对 ui-state.json 中残留运行态
  try {
    await assertSafePathWithinBase(layout.safeBaseBoundary, layout.uiStateFile);
    const st = await lstat(layout.uiStateFile).catch(() => null);
    if (st && st.isFile() && !st.isSymbolicLink()) {
      const rawUi = JSON.parse(await readFile(layout.uiStateFile, 'utf8'));
      let changed = false;
      if (rawUi?.wizardBySlice && typeof rawUi.wizardBySlice === 'object') {
        for (const [sid, slice] of Object.entries(rawUi.wizardBySlice)) {
          if (slice && (slice.runStatus === 'running' || slice.runStatus === 'reworking')) {
            slice.runStatus = 'interrupted';
            slice.updatedAt = nowIso;
            changed = true;
            if (!recoveredSliceIds.includes(sid)) recoveredSliceIds.push(sid);
          }
        }
      }
      if (rawUi?.dailyRunCursor?.batchProgress?.status === 'running') {
        rawUi.dailyRunCursor.batchProgress.status = 'interrupted';
        changed = true;
      }
      if (changed) {
        const bound = await loadBoundCredentialSecrets({ homeDir, runtimeBaseDir }).catch(() => ({ secretLiterals: [] }));
        const sanitized = sanitizeUiStateForDisk(rawUi, { rootDigest: layout.rootDigest, extraSecrets: bound.secretLiterals });
        await writeAtomicWithFsync(layout.uiStateFile, `${JSON.stringify(sanitized, null, 2)}\n`, {
          baseDir: layout.safeBaseBoundary,
        });
      }
    }
  } catch {
    // ui-state 损坏交由 readUiState 降级备份处理
  }

  // 同步清理 staging/ 或 traces/ 内因异常强杀遗留的只读审阅临时目录（先 chmod 0o700/0o600 再删除）
  for (const parentDir of [layout.stagingDir, layout.tracesDir]) {
    const ents = await readdir(parentDir, { withFileTypes: true }).catch(() => []);
    for (const ent of ents) {
      if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
      if (!/^sfs-rev-ro-/.test(ent.name)) continue;
      const targetDir = join(parentDir, ent.name);
      try {
        await assertSafePathWithinBase(layout.safeBaseBoundary, targetDir);
        const relaxPermsNoSymlink = async dirPath => {
          const st = await lstat(dirPath);
          if (st.isSymbolicLink()) return;
          if (st.isDirectory()) {
            await chmod(dirPath, 0o700).catch(() => {});
            const kids = await readdir(dirPath, { withFileTypes: true }).catch(() => []);
            for (const kid of kids) {
              const kidAbs = join(dirPath, kid.name);
              const kSt = await lstat(kidAbs).catch(() => null);
              if (!kSt || kSt.isSymbolicLink()) continue;
              if (kSt.isDirectory()) await relaxPermsNoSymlink(kidAbs);
              else if (kSt.isFile()) await chmod(kidAbs, 0o600).catch(() => {});
            }
          } else if (st.isFile()) {
            await chmod(dirPath, 0o600).catch(() => {});
          }
        };
        await relaxPermsNoSymlink(targetDir);
        await rm(targetDir, { recursive: true, force: true });
      } catch {}
    }
  }

  return {
    recoveredCount: recoveredJobIds.length,
    recoveredJobIds,
    recoveredSliceIds,
  };
}

/**
 * 幂等拉起或复用工作区单实例 Studio 守护进程（含并发单写串行化 + 异常作业自愈）。
 */
export async function ensureStudioDaemon({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  startServer = null,
  healthProbeImpl = defaultHttpHealthProbe,
  pidAliveImpl = defaultIsPidAlive,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  return enqueueForRoot(`daemon:${layout.rootDigest}`, async () => {
    const lockRes = await acquireDaemonLock({
      workspaceRoot,
      homeDir,
      runtimeBaseDir,
      healthProbeImpl,
      pidAliveImpl,
    });

    if (lockRes.reused) {
      return {
        ok: true,
        reused: true,
        recoveredZombieLock: false,
        code: lockRes.code,
        port: lockRes.port,
        url: lockRes.url,
        rootDigest: layout.rootDigest,
        lock: lockRes.lock,
        lockFile: lockRes.lockFile,
        recoveredJobs: { recoveredCount: 0, recoveredJobIds: [], recoveredSliceIds: [] },
      };
    }

    let serverHandle = null;
    try {
      const recoveredJobs = await recoverInterruptedJobs({ workspaceRoot, homeDir, runtimeBaseDir });
      let updatedLock = lockRes.lock;
      if (typeof startServer === 'function') {
        serverHandle = await startServer({ layout, lock: lockRes.lock });
        const boundPort = Number(serverHandle?.port || 0);
        const boundUrl = serverHandle?.url || (boundPort > 0 ? `http://127.0.0.1:${boundPort}/` : null);
        updatedLock = await updateDaemonLockMetadata(layout, lockRes.lock.nonce, {
          port: boundPort,
          url: boundUrl,
        });
      }

      const close = async () => {
        try {
          if (typeof serverHandle?.close === 'function') {
            await serverHandle.close();
          }
        } finally {
          await lockRes.release();
        }
      };

      return {
        ok: true,
        reused: false,
        recoveredZombieLock: lockRes.recoveredZombieLock,
        code: lockRes.code,
        port: updatedLock.port,
        url: updatedLock.url,
        rootDigest: layout.rootDigest,
        lock: updatedLock,
        lockFile: lockRes.lockFile,
        recoveredJobs,
        server: serverHandle,
        close,
        release: lockRes.release,
      };
    } catch (err) {
      if (typeof serverHandle?.close === 'function') {
        await serverHandle.close().catch(() => {});
      }
      await lockRes.release().catch(() => {});
      throw err;
    }
  });
}

// ─── studio-ui-state@2 双游标切片状态机、脱敏、迁移与损坏备份恢复 ───

export function createDefaultSliceState(rawSliceId = 'primary-slice', overrides = {}) {
  const effectiveOverrides = rawSliceId && typeof rawSliceId === 'object' && !Array.isArray(rawSliceId)
    ? rawSliceId
    : (overrides && typeof overrides === 'object' ? overrides : {});
  const rawId = rawSliceId && typeof rawSliceId === 'object' && !Array.isArray(rawSliceId)
    ? (effectiveOverrides.sliceId || effectiveOverrides.displayName || 'primary-slice')
    : rawSliceId;
  const sliceId = normalizeSliceId(rawId);
  const nowIso = new Date().toISOString();
  return {
    sliceId,
    displayName: typeof effectiveOverrides.displayName === 'string' && effectiveOverrides.displayName.trim()
      ? effectiveOverrides.displayName.trim()
      : sliceId,
    skillTitle: typeof effectiveOverrides.skillTitle === 'string' ? effectiveOverrides.skillTitle : '',
    orderIndex: Number.isInteger(effectiveOverrides.orderIndex) ? effectiveOverrides.orderIndex : 0,
    artifactKind: VALID_ARTIFACT_KINDS.has(effectiveOverrides.artifactKind)
      ? effectiveOverrides.artifactKind
      : 'skill_assistant',
    subProfile: effectiveOverrides.subProfile === 'cost_modeler' ? 'cost_modeler' : null,
    carrierDetachedFromSkillRepo: Boolean(effectiveOverrides.carrierDetachedFromSkillRepo),
    dependsOnSliceIds: Array.isArray(effectiveOverrides.dependsOnSliceIds)
      ? [...new Set(effectiveOverrides.dependsOnSliceIds.map(normalizeSliceId))]
      : [],
    contractVersion: Number.isInteger(effectiveOverrides.contractVersion) && effectiveOverrides.contractVersion > 0
      ? effectiveOverrides.contractVersion
      : 1,
    requiredUpstreamContracts: (
      effectiveOverrides.requiredUpstreamContracts
      && typeof effectiveOverrides.requiredUpstreamContracts === 'object'
      && !Array.isArray(effectiveOverrides.requiredUpstreamContracts)
    )
      ? { ...effectiveOverrides.requiredUpstreamContracts }
      : {},
    needsReverify: Boolean(effectiveOverrides.needsReverify),
    reverifyReason: typeof effectiveOverrides.reverifyReason === 'string' ? effectiveOverrides.reverifyReason : null,
    focusStep: VALID_FOCUS_STEPS.has(effectiveOverrides.focusStep) ? effectiveOverrides.focusStep : 'chat',
    sessionId: typeof effectiveOverrides.sessionId === 'string' && effectiveOverrides.sessionId.trim()
      ? effectiveOverrides.sessionId.trim()
      : `sess-${randomUUID().slice(0, 8)}`,
    sampleSourceMeta: effectiveOverrides.sampleSourceMeta && typeof effectiveOverrides.sampleSourceMeta === 'object'
      ? {
          fileName: String(effectiveOverrides.sampleSourceMeta.fileName || ''),
          selectedSheetNames: Array.isArray(effectiveOverrides.sampleSourceMeta.selectedSheetNames)
            ? effectiveOverrides.sampleSourceMeta.selectedSheetNames.map(String)
            : (Array.isArray(effectiveOverrides.sampleSourceMeta.selectedSheets)
              ? effectiveOverrides.sampleSourceMeta.selectedSheets.map(String)
              : []),
          excludedSheetNames: Array.isArray(effectiveOverrides.sampleSourceMeta.excludedSheetNames)
            ? effectiveOverrides.sampleSourceMeta.excludedSheetNames.map(String)
            : [],
          usedSyntheticSurrogate: Boolean(
            effectiveOverrides.sampleSourceMeta.usedSyntheticSurrogate
            ?? effectiveOverrides.sampleSourceMeta.usedSurrogate,
          ),
        }
      : null,
    chatInput: typeof effectiveOverrides.chatInput === 'string' ? effectiveOverrides.chatInput : '',
    chatMessages: Array.isArray(effectiveOverrides.chatMessages) ? effectiveOverrides.chatMessages : [],
    distilled: effectiveOverrides.distilled ?? null,
    runningStage: effectiveOverrides.runningStage ?? null,
    jobId: effectiveOverrides.jobId ?? null,
    runStatus: VALID_SLICE_RUN_STATUSES.has(effectiveOverrides.runStatus) ? effectiveOverrides.runStatus : 'idle',
    pauseSupplementDraft: typeof effectiveOverrides.pauseSupplementDraft === 'string'
      ? effectiveOverrides.pauseSupplementDraft
      : '',
    lastCheckpointCard: effectiveOverrides.lastCheckpointCard ?? null,
    theater: effectiveOverrides.theater && typeof effectiveOverrides.theater === 'object'
      ? effectiveOverrides.theater
      : {
          draft: { status: 'idle', note: '' },
          deterministic: { status: 'idle', note: '' },
          review: { status: 'idle', note: '' },
          ready: { status: 'idle', note: '' },
        },
    liveBroadcast: typeof effectiveOverrides.liveBroadcast === 'string' ? effectiveOverrides.liveBroadcast : '',
    techLogExpanded: Boolean(effectiveOverrides.techLogExpanded),
    decisionCard: effectiveOverrides.decisionCard ?? null,
    decisionAnswers: effectiveOverrides.decisionAnswers && typeof effectiveOverrides.decisionAnswers === 'object'
      ? { ...effectiveOverrides.decisionAnswers }
      : {},
    lockedUserEdits: effectiveOverrides.lockedUserEdits && typeof effectiveOverrides.lockedUserEdits === 'object'
      ? { ...effectiveOverrides.lockedUserEdits }
      : {},
    pendingConflictPrompts: Array.isArray(effectiveOverrides.pendingConflictPrompts)
      ? effectiveOverrides.pendingConflictPrompts
      : [],
    legacyCarrierNotes: Array.isArray(effectiveOverrides.legacyCarrierNotes)
      ? effectiveOverrides.legacyCarrierNotes
      : [],
    blindEvalItems: Array.isArray(effectiveOverrides.blindEvalItems) ? effectiveOverrides.blindEvalItems : [],
    blindTested: Boolean(effectiveOverrides.blindTested),
    evalPassed: Boolean(effectiveOverrides.evalPassed),
    ...(typeof effectiveOverrides.evaluatedAt === 'string' && effectiveOverrides.evaluatedAt.trim()
      ? { evaluatedAt: effectiveOverrides.evaluatedAt.trim() }
      : {}),
    ...(Number.isInteger(effectiveOverrides.evaluatedCaseCount) && effectiveOverrides.evaluatedCaseCount >= 0
      ? { evaluatedCaseCount: effectiveOverrides.evaluatedCaseCount }
      : {}),
    ...(typeof effectiveOverrides.evalReceiptDigest === 'string' && effectiveOverrides.evalReceiptDigest.trim()
      ? { evalReceiptDigest: effectiveOverrides.evalReceiptDigest.trim() }
      : {}),
    humanOracleDigest: typeof effectiveOverrides.humanOracleDigest === 'string' ? effectiveOverrides.humanOracleDigest : null,
    baselineScore: effectiveOverrides.baselineScore ?? null,
    latestScore: effectiveOverrides.latestScore ?? null,
    verificationCard: effectiveOverrides.verificationCard ?? null,
    activationResult: effectiveOverrides.activationResult ?? null,
    verifiedReleaseId: typeof effectiveOverrides.verifiedReleaseId === 'string' ? effectiveOverrides.verifiedReleaseId : null,
    ...(typeof effectiveOverrides.versionLabel === 'string' && effectiveOverrides.versionLabel.trim()
      ? { versionLabel: effectiveOverrides.versionLabel.trim() }
      : {}),
    ...(effectiveOverrides.iterationDraft && typeof effectiveOverrides.iterationDraft === 'object' && !Array.isArray(effectiveOverrides.iterationDraft)
      ? { iterationDraft: { ...effectiveOverrides.iterationDraft } }
      : {}),
    ...(typeof effectiveOverrides.activeClarifySessionId === 'string' && effectiveOverrides.activeClarifySessionId.trim()
      ? { activeClarifySessionId: effectiveOverrides.activeClarifySessionId.trim().slice(0, 120) }
      : {}),
    draftDirty: Boolean(effectiveOverrides.draftDirty),
    updatedAt: typeof effectiveOverrides.updatedAt === 'string' ? effectiveOverrides.updatedAt : nowIso,
  };
}

export function createEmptyUiState({
  rootDigest,
  triView = 'wizard',
  consumerLockMode = 'editable',
  developerDetailsExpanded = false,
  securityTier = 'public',
  slices = null,
  activeWizardSliceId = null,
} = {}) {
  const wizardBySlice = {};
  if (Array.isArray(slices)) {
    for (const s of slices) {
      if (!s || typeof s !== 'object') continue;
      const cleaned = stripSensitiveFieldsDeep(s);
      const norm = normalizeSliceId(cleaned.sliceId || cleaned.displayName || 'primary-slice');
      wizardBySlice[norm] = createDefaultSliceState(norm, cleaned);
    }
  } else if (slices && typeof slices === 'object') {
    for (const [k, s] of Object.entries(slices)) {
      if (!s || typeof s !== 'object') continue;
      const cleaned = stripSensitiveFieldsDeep(s);
      const norm = normalizeSliceId(k);
      wizardBySlice[norm] = createDefaultSliceState(norm, cleaned);
    }
  }
  const firstSliceId = Object.keys(wizardBySlice)[0] || null;
  return {
    schemaVersion: STUDIO_UI_STATE_SCHEMA_VERSION,
    rootDigest: String(rootDigest || ''),
    savedAt: new Date().toISOString(),
    triView: VALID_TRI_VIEWS.has(triView) ? triView : 'wizard',
    developerDetailsExpanded: Boolean(developerDetailsExpanded),
    consumerLockMode: VALID_CONSUMER_MODES.has(consumerLockMode) ? consumerLockMode : 'editable',
    securityTier: VALID_SECURITY_TIERS.has(securityTier) ? securityTier : 'public',
    activeWizardSliceId: activeWizardSliceId ? normalizeSliceId(activeWizardSliceId) : firstSliceId,
    overviewCursor: {
      inspectedSliceId: null,
      highlightedEdge: null,
      devDetailsActiveTab: 'workbench',
    },
    dailyRunCursor: {
      activeRunSliceId: firstSliceId,
      activeBatchJobId: null,
      pinnedBatchReleaseId: null,
      batchProgress: { completed: 0, total: 0, status: 'idle' },
      selectedBundleId: null,
      selectedFindingId: null,
    },
    wizardBySlice,
  };
}

function stripSensitiveFieldsDeep(value, seen = new Set()) {
  if (value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (seen.has(value)) return null;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map(item => stripSensitiveFieldsDeep(item, seen));
    }
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(k) || SENSITIVE_STATE_KEYS.has(k)) continue;
      out[k] = stripSensitiveFieldsDeep(v, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function normalizeCanonicalHostIdSafe(rawHost, fallback = 'antigravity') {
  const key = String(rawHost ?? '').trim().toLowerCase();
  if (!key) return fallback;
  return CANONICAL_HOST_ALIASES.get(key) || fallback;
}

function normalizeReturnSampleItem(rawItem) {
  if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) return null;
  const cleanTodo = stripSensitiveFieldsDeep(rawItem);
  return {
    ...(typeof cleanTodo.returnId === 'string' && cleanTodo.returnId.trim()
      ? { returnId: cleanTodo.returnId.trim().slice(0, 80) }
      : {}),
    sampleId: String(cleanTodo.sampleId ?? '').slice(0, 120),
    summary: String(cleanTodo.summary ?? '').slice(0, 400),
    ...(typeof cleanTodo.oldCat === 'string' ? { oldCat: cleanTodo.oldCat.slice(0, 80) } : {}),
    ...(typeof cleanTodo.targetCat === 'string' ? { targetCat: cleanTodo.targetCat.slice(0, 80) } : {}),
    colleagueNote: String(cleanTodo.colleagueNote ?? '').slice(0, 1000),
    sourceSliceId: cleanTodo.sourceSliceId ? normalizeSliceId(cleanTodo.sourceSliceId) : 'primary-slice',
    source: cleanTodo.source === 'feedback_pack' ? 'feedback_pack' : 'local',
    resolved: Boolean(cleanTodo.resolved),
    ...(typeof cleanTodo.resolvedAt === 'string' && cleanTodo.resolvedAt.trim()
      ? { resolvedAt: cleanTodo.resolvedAt.trim().slice(0, 64) }
      : {}),
    returnedAt: typeof cleanTodo.returnedAt === 'string' && cleanTodo.returnedAt.trim()
      ? cleanTodo.returnedAt.trim().slice(0, 64)
      : new Date().toISOString(),
  };
}

function sanitizeOptionalV8UiFields(src, rootStateOut) {
  const out = rootStateOut;
  if (VALID_ACTIVE_SCREENS.has(src.activeScreen)) {
    out.activeScreen = src.activeScreen;
  }
  if (typeof src.activeScenario === 'string' && src.activeScenario.trim()) {
    out.activeScenario = src.activeScenario.trim().slice(0, 120);
  }
  if (typeof src.sidebarCollapsed === 'boolean') {
    out.sidebarCollapsed = src.sidebarCollapsed;
  }
  if (typeof src.rightCanvasOpen === 'boolean') {
    out.rightCanvasOpen = src.rightCanvasOpen;
  }
  if (VALID_RIGHT_TABS.has(src.rightTab)) {
    out.rightTab = src.rightTab;
  }
  if (VALID_ENTRY_ROLES.has(src.entryRole)) {
    out.entryRole = src.entryRole;
  }
  if (VALID_DENSITY_MODES.has(src.densityMode)) {
    out.densityMode = src.densityMode;
  }
  if (typeof src.densityLockedByUser === 'boolean') {
    out.densityLockedByUser = src.densityLockedByUser;
  }
  if (typeof src.densityLockedAt === 'string' && src.densityLockedAt.trim()) {
    out.densityLockedAt = src.densityLockedAt.trim().slice(0, 64);
  }
  if (VALID_DENSITY_AUTO_REASONS.has(src.densityAutoReason)) {
    out.densityAutoReason = src.densityAutoReason;
  }
  if (VALID_PREVIEW_ROLES.has(src.previewRole)) {
    out.previewRole = src.previewRole;
  }
  if (Array.isArray(src.returnSamples)) {
    const normalizedQueue = src.returnSamples
      .map(normalizeReturnSampleItem)
      .filter(Boolean)
      .slice(0, 200);
    out.returnSamples = normalizedQueue;
    const firstOpen = normalizedQueue.find(item => !item.resolved) || null;
    out.returnedSampleTodo = firstOpen ? { ...firstOpen } : null;
  } else if (src.returnedSampleTodo === null) {
    out.returnSamples = [];
    out.returnedSampleTodo = null;
  } else if (src.returnedSampleTodo && typeof src.returnedSampleTodo === 'object' && !Array.isArray(src.returnedSampleTodo)) {
    const normalizedSingle = normalizeReturnSampleItem(src.returnedSampleTodo);
    out.returnSamples = normalizedSingle ? [normalizedSingle] : [];
    out.returnedSampleTodo = normalizedSingle && !normalizedSingle.resolved ? { ...normalizedSingle } : null;
  }
  if (src.dailyBatchDisposition === null) {
    out.dailyBatchDisposition = null;
  } else if (src.dailyBatchDisposition && typeof src.dailyBatchDisposition === 'object' && !Array.isArray(src.dailyBatchDisposition)) {
    const cleanDisp = stripSensitiveFieldsDeep(src.dailyBatchDisposition);
    out.dailyBatchDisposition = {
      fileName: String(cleanDisp.fileName ?? '').slice(0, 180),
      totalRows: Math.max(0, Number.parseInt(cleanDisp.totalRows ?? 0, 10) || 0),
      cleanRows: Math.max(0, Number.parseInt(cleanDisp.cleanRows ?? 0, 10) || 0),
      manualOverridden: Boolean(cleanDisp.manualOverridden),
      returnedReceiptId: cleanDisp.returnedReceiptId ? String(cleanDisp.returnedReceiptId).slice(0, 80) : null,
      disposition: cleanDisp.disposition === 'hold_batch' ? 'hold_batch' : 'hold_single',
    };
  }
  if (src.handoffReceipt === null) {
    out.handoffReceipt = null;
  } else if (src.handoffReceipt && typeof src.handoffReceipt === 'object' && !Array.isArray(src.handoffReceipt)) {
    const cleanHr = stripSensitiveFieldsDeep(src.handoffReceipt);
    out.handoffReceipt = {
      handoffId: String(cleanHr.handoffId ?? '').slice(0, 120),
      sourceHost: normalizeCanonicalHostIdSafe(cleanHr.sourceHost, 'antigravity'),
      status: VALID_HANDOFF_STATUSES.has(cleanHr.status) ? cleanHr.status : 'pending_intake',
      incorporatedAt: cleanHr.incorporatedAt ? String(cleanHr.incorporatedAt).slice(0, 64) : null,
      anchorDeliverablePath: cleanHr.anchorDeliverablePath ? String(cleanHr.anchorDeliverablePath).slice(0, 260) : null,
    };
  }
  if (src.workbenchCursor && typeof src.workbenchCursor === 'object' && !Array.isArray(src.workbenchCursor)) {
    const cleanWc = stripSensitiveFieldsDeep(src.workbenchCursor);
    out.workbenchCursor = {
      selectedFilePath: cleanWc.selectedFilePath ? String(cleanWc.selectedFilePath).slice(0, 260) : null,
      selectedSampleAnchor: cleanWc.selectedSampleAnchor ? String(cleanWc.selectedSampleAnchor).slice(0, 260) : null,
      rightPaneKind: VALID_RIGHT_PANE_KINDS.has(cleanWc.rightPaneKind) ? cleanWc.rightPaneKind : 'ag_grid',
    };
  }
  if (src.taskBoardCursor && typeof src.taskBoardCursor === 'object' && !Array.isArray(src.taskBoardCursor)) {
    const cleanTc = stripSensitiveFieldsDeep(src.taskBoardCursor);
    const rawDnd = cleanTc.dndWindow && typeof cleanTc.dndWindow === 'object' ? cleanTc.dndWindow : {};
    out.taskBoardCursor = {
      selectedTaskId: cleanTc.selectedTaskId ? String(cleanTc.selectedTaskId).slice(0, 120) : null,
      selectedSessionId: cleanTc.selectedSessionId ? String(cleanTc.selectedSessionId).slice(0, 120) : null,
      bottomDrawerExpanded: Boolean(cleanTc.bottomDrawerExpanded),
      overnightGateEnabled: Boolean(cleanTc.overnightGateEnabled),
      dndWindow: {
        start: typeof rawDnd.start === 'string' && /^\d{2}:\d{2}$/.test(rawDnd.start.trim()) ? rawDnd.start.trim() : '23:00',
        end: typeof rawDnd.end === 'string' && /^\d{2}:\d{2}$/.test(rawDnd.end.trim()) ? rawDnd.end.trim() : '07:30',
      },
    };
  }
  if (src.onboarding && typeof src.onboarding === 'object' && !Array.isArray(src.onboarding)) {
    const rawOnb = stripSensitiveFieldsDeep(src.onboarding);
    const rawStep = typeof rawOnb.currentStepId === 'string' ? rawOnb.currentStepId.trim() : '';
    const VALID_ONBOARDING_STEP_IDS = new Set([
      'step_env_and_skeleton',
      'step_dialogue',
      'step_design',
      'step_orchestration',
      'step_tests',
      'step_release_and_rail',
    ]);
    out.onboarding = {
      completed: Boolean(rawOnb.completed),
      dismissed: Boolean(rawOnb.dismissed),
      currentStepId: VALID_ONBOARDING_STEP_IDS.has(rawStep) ? rawStep : null,
    };
  }
  return out;
}

function maskUiStringsDeep(value, extraSecrets = [], seen = new Set()) {
  if (typeof value === 'string') {
    return maskSensitiveLiterals(value, { extraSecrets });
  }
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) return null;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map(item => maskUiStringsDeep(item, extraSecrets, seen));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = maskUiStringsDeep(v, extraSecrets, seen);
  }
  return out;
}

/**
 * 序列化校验并强制剥离 sampleText / API Key / 令牌 / 明文口令，且递归通过 extraSecrets 脱敏全部字符串字段。
 */
export function sanitizeUiStateForDisk(rawState, rootDigestOrOptions = '', extraOpts = {}) {
  if (hasForbiddenKeysDeep(rawState)) {
    throw makeStoreError('UNSAFE_OBJECT_KEYS', 'ui-state 包含受保护的原型属性名，已拒绝写入。', 400);
  }
  const optObj = rootDigestOrOptions && typeof rootDigestOrOptions === 'object' && !Array.isArray(rootDigestOrOptions)
    ? rootDigestOrOptions
    : { rootDigest: rootDigestOrOptions, ...(extraOpts && typeof extraOpts === 'object' ? extraOpts : {}) };
  const rootDigest = optObj.rootDigest ?? '';
  const extraSecrets = Array.isArray(optObj.extraSecrets) ? optObj.extraSecrets : [];

  const src = rawState && typeof rawState === 'object' && !Array.isArray(rawState) ? rawState : {};
  const wizardBySlice = {};
  if (src.wizardBySlice && typeof src.wizardBySlice === 'object' && !Array.isArray(src.wizardBySlice)) {
    for (const [rawKey, rawSlice] of Object.entries(src.wizardBySlice)) {
      if (FORBIDDEN_KEYS.has(rawKey) || !rawSlice || typeof rawSlice !== 'object' || Array.isArray(rawSlice)) {
        continue;
      }
      const normId = normalizeSliceId(rawKey);
      const cleanedSlice = stripSensitiveFieldsDeep(rawSlice);
      wizardBySlice[normId] = createDefaultSliceState(normId, cleanedSlice);
    }
  }

  const rawOv = src.overviewCursor && typeof src.overviewCursor === 'object' ? src.overviewCursor : {};
  const rawDaily = src.dailyRunCursor && typeof src.dailyRunCursor === 'object' ? src.dailyRunCursor : {};
  const rawBatch = rawDaily.batchProgress && typeof rawDaily.batchProgress === 'object'
    ? rawDaily.batchProgress
    : {};

  const activeWizardSliceId = src.activeWizardSliceId
    ? normalizeSliceId(src.activeWizardSliceId)
    : null;

  const out = {
    schemaVersion: STUDIO_UI_STATE_SCHEMA_VERSION,
    rootDigest: String(rootDigest || src.rootDigest || ''),
    savedAt: new Date().toISOString(),
    triView: VALID_TRI_VIEWS.has(src.triView) ? src.triView : 'wizard',
    developerDetailsExpanded: Boolean(src.developerDetailsExpanded),
    consumerLockMode: VALID_CONSUMER_MODES.has(src.consumerLockMode)
      ? src.consumerLockMode
      : 'editable',
    securityTier: VALID_SECURITY_TIERS.has(src.securityTier) ? src.securityTier : 'public',
    ...(typeof src.activeClarifySessionId === 'string' && src.activeClarifySessionId.trim()
      ? { activeClarifySessionId: src.activeClarifySessionId.trim().slice(0, 120) }
      : {}),
    ...(src.pipelineNodeToggles && typeof src.pipelineNodeToggles === 'object' && !Array.isArray(src.pipelineNodeToggles)
      ? {
          pipelineNodeToggles: Object.fromEntries(
            Object.entries(src.pipelineNodeToggles)
              .filter(([k]) => /^[a-z][a-z0-9_-]{0,62}$/.test(k) && !FORBIDDEN_KEYS.has(k))
              .map(([k, v]) => [k, Boolean(v)]),
          ),
        }
      : {}),
    activeWizardSliceId,
    overviewCursor: {
      inspectedSliceId: rawOv.inspectedSliceId ? normalizeSliceId(rawOv.inspectedSliceId) : null,
      highlightedEdge: (
        rawOv.highlightedEdge
        && typeof rawOv.highlightedEdge === 'object'
        && rawOv.highlightedEdge.fromSliceId
        && rawOv.highlightedEdge.toSliceId
      )
        ? {
            fromSliceId: normalizeSliceId(rawOv.highlightedEdge.fromSliceId),
            toSliceId: normalizeSliceId(rawOv.highlightedEdge.toSliceId),
          }
        : null,
      devDetailsActiveTab: VALID_DEV_TABS.has(rawOv.devDetailsActiveTab)
        ? rawOv.devDetailsActiveTab
        : 'workbench',
    },
    dailyRunCursor: {
      activeRunSliceId: rawDaily.activeRunSliceId ? normalizeSliceId(rawDaily.activeRunSliceId) : null,
      activeBatchJobId: rawDaily.activeBatchJobId ? String(rawDaily.activeBatchJobId) : null,
      pinnedBatchReleaseId: rawDaily.pinnedBatchReleaseId ? String(rawDaily.pinnedBatchReleaseId) : null,
      ...(typeof rawDaily.subView === 'string' ? { subView: rawDaily.subView } : {}),
      ...(typeof rawDaily.signoffStatus === 'string' ? { signoffStatus: rawDaily.signoffStatus } : {}),
      ...(typeof rawDaily.signoffNote === 'string' ? { signoffNote: rawDaily.signoffNote } : {}),
      ...(Array.isArray(rawDaily.signoffLedger) ? { signoffLedger: stripSensitiveFieldsDeep(rawDaily.signoffLedger) } : {}),
      ...(typeof rawDaily.costModelerConfirmed === 'boolean' ? { costModelerConfirmed: rawDaily.costModelerConfirmed } : {}),
      batchProgress: {
        completed: Math.max(0, Number.parseInt(rawBatch.completed ?? 0, 10) || 0),
        total: Math.max(0, Number.parseInt(rawBatch.total ?? 0, 10) || 0),
        status: VALID_BATCH_STATUSES.has(rawBatch.status) ? rawBatch.status : 'idle',
      },
      selectedBundleId: rawDaily.selectedBundleId ? String(rawDaily.selectedBundleId) : null,
      selectedFindingId: rawDaily.selectedFindingId ? String(rawDaily.selectedFindingId) : null,
    },
    wizardBySlice,
  };
  const withV8 = sanitizeOptionalV8UiFields(src, out);
  return maskUiStringsDeep(withV8, extraSecrets);
}

/**
 * 将 v1 扁平态或旧版 exploratory-draft.json 迁移为 studio-ui-state@2。
 */
export function migrateUiStateV1ToV2(
  v1Payload,
  { rootDigest = '', currentReleaseSlices = {}, defaultTriView = null } = {},
) {
  const hasVerifiedRelease = Object.values(currentReleaseSlices || {}).some(
    entry => Boolean(entry?.verifiedReleaseId),
  );
  const resolvedTriView = VALID_TRI_VIEWS.has(defaultTriView)
    ? defaultTriView
    : (hasVerifiedRelease ? 'run' : 'wizard');

  const src = v1Payload && typeof v1Payload === 'object' && !Array.isArray(v1Payload) ? v1Payload : {};
  const sliceId = normalizeSliceId(src.sliceId || src.activeSliceId || 'primary-slice');
  const cleanedV1 = stripSensitiveFieldsDeep(src);

  const sliceState = createDefaultSliceState(sliceId, {
    displayName: cleanedV1.title || cleanedV1.distilled?.title || sliceId,
    focusStep: VALID_FOCUS_STEPS.has(cleanedV1.focusStep) ? cleanedV1.focusStep : 'chat',
    sessionId: cleanedV1.sessionId,
    chatInput: cleanedV1.chatInput || '',
    chatMessages: Array.isArray(cleanedV1.chatMessages) ? cleanedV1.chatMessages : [],
    distilled: cleanedV1.distilled ?? null,
    decisionCard: cleanedV1.decisionCard ?? null,
    decisionAnswers: cleanedV1.decisionAnswers ?? {},
    sampleSourceMeta: cleanedV1.sampleSourceMeta ?? null,
    verifiedReleaseId: currentReleaseSlices?.[sliceId]?.verifiedReleaseId ?? null,
  });

  const base = createEmptyUiState({
    rootDigest,
    triView: resolvedTriView,
    developerDetailsExpanded: false,
  });
  base.activeWizardSliceId = sliceId;
  base.overviewCursor.inspectedSliceId = sliceId;
  base.wizardBySlice[sliceId] = sliceState;
  return sanitizeUiStateForDisk(base, rootDigest);
}

/**
 * 读取仓外 ui-state.json；支持遗留 .skill-family-studio/exploratory-draft.json 只读导入与损坏/高版本原子备份降级恢复。
 */
export async function readUiState({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const pointer = await readCurrentReleasePointer({ workspaceRoot, homeDir, runtimeBaseDir });
  const hasVerifiedRelease = Object.values(pointer.slices || {}).some(s => Boolean(s?.verifiedReleaseId));
  const defaultTriView = hasVerifiedRelease ? 'run' : 'wizard';

  await assertSafePathWithinBase(layout.safeBaseBoundary, layout.uiStateFile);
  const st = await lstat(layout.uiStateFile).catch(err => {
    if (err?.code === 'ENOENT') return null;
    throw err;
  });

  if (st?.isSymbolicLink()) {
    throw makeStoreError(
      RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN,
      `ui-state.json 为符号链接，已拒绝读取：${layout.uiStateFile}`,
      400,
    );
  }

  if (!st) {
    // 尝试只读兼容导入历史遗留 .skill-family-studio/exploratory-draft.json（绝不修改受管仓）
    const legacyDraftPath = join(layout.rootReal, '.skill-family-studio', 'exploratory-draft.json');
    try {
      const legSt = await lstat(legacyDraftPath);
      if (legSt.isFile() && !legSt.isSymbolicLink()) {
        const legacyRaw = JSON.parse(await readFile(legacyDraftPath, 'utf8'));
        const migrated = migrateUiStateV1ToV2(legacyRaw, {
          rootDigest: layout.rootDigest,
          currentReleaseSlices: pointer.slices,
          defaultTriView,
        });
        await writeUiState({ workspaceRoot, homeDir, runtimeBaseDir }, migrated);
        return { state: migrated, migratedFromLegacy: true, recoveredFromCorrupt: false, notice: null };
      }
    } catch {
      // 无遗留草稿或读取失败则走空白初始态
    }

    const empty = createEmptyUiState({
      rootDigest: layout.rootDigest,
      triView: defaultTriView,
    });
    return { state: empty, migratedFromLegacy: false, recoveredFromCorrupt: false, notice: null };
  }

  const rawText = await readFile(layout.uiStateFile, 'utf8');
  let parsed = null;
  let corruptReason = null;
  try {
    parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      corruptReason = 'invalid_top_level_type';
    } else if (hasForbiddenKeysDeep(parsed)) {
      corruptReason = 'forbidden_prototype_keys';
    } else if (typeof parsed.schemaVersion === 'number' && parsed.schemaVersion > STUDIO_UI_STATE_SCHEMA_VERSION) {
      corruptReason = `unsupported_future_schema_${parsed.schemaVersion}`;
    } else if (parsed.rootDigest && parsed.rootDigest !== layout.rootDigest) {
      corruptReason = 'root_digest_mismatch';
    }
  } catch {
    corruptReason = 'invalid_json_syntax';
  }

  if (corruptReason) {
    const backupName = `ui-state.corrupt.${Date.now()}.bak`;
    const backupPath = join(layout.runtimeDir, backupName);
    await writeAtomicWithFsync(backupPath, rawText, { baseDir: layout.safeBaseBoundary });
    const recovered = createEmptyUiState({
      rootDigest: layout.rootDigest,
      triView: defaultTriView,
    });
    await writeAtomicWithFsync(layout.uiStateFile, `${JSON.stringify(recovered, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });
    return {
      state: recovered,
      recoveredFromCorrupt: true,
      corruptReason,
      backupPath,
      notice: '已安全恢复界面布局，原异常界面缓存已备份，线上已启用版本未受影响',
    };
  }

  if (parsed.schemaVersion === 1) {
    const migrated = migrateUiStateV1ToV2(parsed, {
      rootDigest: layout.rootDigest,
      currentReleaseSlices: pointer.slices,
      defaultTriView,
    });
    await writeUiState({ workspaceRoot, homeDir, runtimeBaseDir }, migrated);
    return { state: migrated, migratedFromV1: true, recoveredFromCorrupt: false, notice: null };
  }

  // 检查个别切片是否损坏：若是，隔离重置该损坏切片并保留完好切片
  let sliceCorrupt = false;
  let backupPath = null;
  const cleanedSlices = {};
  if (parsed.wizardBySlice && typeof parsed.wizardBySlice === 'object' && !Array.isArray(parsed.wizardBySlice)) {
    for (const [k, v] of Object.entries(parsed.wizardBySlice)) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) {
        sliceCorrupt = true;
        continue;
      }
      const normId = normalizeSliceId(k);
      cleanedSlices[normId] = createDefaultSliceState(normId, stripSensitiveFieldsDeep(v));
    }
  } else if (parsed.wizardBySlice !== undefined) {
    sliceCorrupt = true;
  }

  if (sliceCorrupt) {
    const backupName = `ui-state.corrupt.${Date.now()}.bak`;
    backupPath = join(layout.runtimeDir, backupName);
    await writeAtomicWithFsync(backupPath, rawText, { baseDir: layout.safeBaseBoundary });
  }

  const normalized = sanitizeUiStateForDisk({ ...parsed, wizardBySlice: cleanedSlices }, layout.rootDigest);
  if (sliceCorrupt) {
    await writeAtomicWithFsync(layout.uiStateFile, `${JSON.stringify(normalized, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });
  }
  return {
    state: normalized,
    recoveredFromCorrupt: sliceCorrupt,
    backupPath,
    notice: sliceCorrupt ? '已安全恢复界面布局，原异常界面缓存已备份，线上已启用版本未受影响' : null,
  };
}

/**
 * 经按 rootDigest 分组的单写者互斥队列写入 studio-ui-state@2（自动剥离 sampleText 与密钥）。
 */
export async function writeUiState(
  { workspaceRoot = '.', homeDir = null, runtimeBaseDir = null } = {},
  nextState,
  options = {},
) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const bound = await loadBoundCredentialSecrets({ homeDir, runtimeBaseDir }).catch(() => ({ secretLiterals: [] }));
  const extraSecrets = [
    ...(Array.isArray(options?.extraSecrets) ? options.extraSecrets : []),
    ...(bound.secretLiterals || []),
  ];
  return enqueueForRoot(`ui:${layout.rootDigest}`, async () => {
    const cleanState = sanitizeUiStateForDisk(nextState, { rootDigest: layout.rootDigest, extraSecrets });
    await writeAtomicWithFsync(layout.uiStateFile, `${JSON.stringify(cleanState, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });
    return cleanState;
  });
}

/**
 * 仅只读兼容导入遗留 <root>/.skill-family-studio/ 文件至仓外，原工作区字节零写入。
 */
export async function importLegacyWorkspaceStudioReadOnly({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const legacyDir = join(layout.rootReal, '.skill-family-studio');
  const imported = [];
  const mappings = [
    ['reviews.json', layout.reviewsFile],
    ['runtime-registry.json', layout.runtimeRegistryFile],
    ['workspace-projects.json', layout.workspaceProjectsFile],
  ];

  for (const [legacyName, destPath] of mappings) {
    const destExists = await lstat(destPath).then(() => true).catch(() => false);
    if (destExists) continue;
    const legacyPath = join(legacyDir, legacyName);
    try {
      const st = await lstat(legacyPath);
      if (!st.isFile() || st.isSymbolicLink()) continue;
      const content = await readFile(legacyPath, 'utf8');
      JSON.parse(content);
      await writeAtomicWithFsync(destPath, content, { baseDir: layout.safeBaseBoundary });
      imported.push(legacyName);
    } catch {
      // 忽略缺失或无效遗留文件
    }
  }
  return { imported, legacyDirExists: await lstat(legacyDir).then(() => true).catch(() => false) };
}

// ─── 无符号链接原子版本指针与运行中跑批钉死版本 ───

function sanitizeReleaseId(raw) {
  const clean = String(raw ?? '').trim();
  if (!clean || clean.includes('/') || clean.includes('\\') || clean.includes('..') || clean.includes('\0')) {
    throw makeStoreError('INVALID_RELEASE_ID', `非法的发布版本标识：${clean}`, 400);
  }
  return clean;
}

export async function readCurrentReleasePointer({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await assertSafePathWithinBase(layout.safeBaseBoundary, layout.currentReleaseFile);
  try {
    const st = await lstat(layout.currentReleaseFile);
    if (st.isSymbolicLink()) {
      throw makeStoreError(
        RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN,
        `current-release.json 严禁为符号链接：${layout.currentReleaseFile}`,
        400,
      );
    }
    const parsed = JSON.parse(await readFile(layout.currentReleaseFile, 'utf8'));
    return {
      schemaVersion: STUDIO_RELEASE_POINTER_SCHEMA,
      workspaceReleaseId: parsed?.workspaceReleaseId ?? null,
      slices: parsed?.slices && typeof parsed.slices === 'object' ? parsed.slices : {},
      updatedAt: parsed?.updatedAt ?? null,
    };
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return {
        schemaVersion: STUDIO_RELEASE_POINTER_SCHEMA,
        workspaceReleaseId: null,
        slices: {},
        updatedAt: null,
      };
    }
    throw err;
  }
}

async function copyTreeNoSymlinkWithDigests(srcRoot, destRoot, baseBoundary, relPrefix = '', excludeNames = null) {
  const digests = {};
  const entries = await readdir(srcRoot, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  await assertSafePathWithinBase(baseBoundary, destRoot);
  await mkdir(destRoot, { recursive: true });

  for (const ent of entries) {
    if (!relPrefix && excludeNames && excludeNames.has(ent.name)) continue;
    const srcPath = join(srcRoot, ent.name);
    const st = await lstat(srcPath);
    if (st.isSymbolicLink()) {
      throw makeStoreError(
        RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN,
        `不可变版本快照拒绝符号链接：${srcPath}`,
        400,
      );
    }
    const relPath = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
    const destPath = join(destRoot, ent.name);
    if (st.isDirectory()) {
      const sub = await copyTreeNoSymlinkWithDigests(srcPath, destPath, baseBoundary, relPath, excludeNames);
      Object.assign(digests, sub);
    } else if (st.isFile()) {
      await assertSafePathWithinBase(baseBoundary, destPath);
      await copyFile(srcPath, destPath);
      const buf = await readFile(destPath);
      digests[relPath] = `sha256:${createHash('sha256').update(buf).digest('hex')}`;
    }
  }
  return digests;
}

function extractVersionLabel(rawReleaseId) {
  const match = /(v\d+(?:\.\d+)+|\d+(?:\.\d+)+)/i.exec(String(rawReleaseId ?? ''));
  if (!match) return null;
  const val = match[1];
  return val.toLowerCase().startsWith('v') ? `v${val.slice(1)}` : `v${val}`;
}

export function bumpIterationVersionLabel(rawLabel) {
  const clean = String(rawLabel ?? '').trim();
  const match = /^v?(\d+)\.(\d+)(?:\.(\d+))?$/i.exec(clean);
  if (!match) return 'v1.1';
  const major = Number.parseInt(match[1], 10) || 1;
  const minor = Number.parseInt(match[2], 10) || 0;
  if (match[3] !== undefined) {
    const patch = Number.parseInt(match[3], 10) || 0;
    return `v${major}.${minor}.${patch + 1}`;
  }
  return `v${major}.${minor + 1}`;
}

async function _publishReleaseSnapshotInternal({
  layout,
  workspaceRoot,
  homeDir,
  runtimeBaseDir,
  safeReleaseId,
  normSliceId,
  sourceDir = null,
  excludeSourceNames = null,
  files = null,
  contractVersion = 1,
  requiredUpstreamContracts = {},
  dependsOnSliceIds = [],
  appSchemaVersion = 1,
  versionLabel = null,
  metadata = {},
  _renameImpl = null,
  _fsyncImpl = null,
}) {
  const releaseDir = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.releasesDir, safeReleaseId),
  );
  const exists = await lstat(releaseDir).then(() => true).catch(() => false);
  if (exists) {
    throw makeStoreError(
      RUNTIME_STORE_ERROR_CODES.RELEASE_IMMUTABLE_EXISTS,
      `发布快照目录已存在且不可原地覆盖：${safeReleaseId}`,
      409,
    );
  }

  const stageDir = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.releasesDir, `.stage-${safeReleaseId}-${randomUUID().slice(0, 6)}`),
  );
  await mkdir(stageDir, { recursive: true });

  try {
    const fileDigests = {};
    if (sourceDir) {
      const srcReal = resolve(sourceDir);
      const copied = await copyTreeNoSymlinkWithDigests(
        srcReal,
        stageDir,
        layout.safeBaseBoundary,
        '',
        excludeSourceNames,
      );
      Object.assign(fileDigests, copied);
    }
    if (files && typeof files === 'object' && !Array.isArray(files)) {
      for (const [relRaw, content] of Object.entries(files)) {
        const relClean = normalizePosixSlashes(relRaw).replace(/^\/+/, '');
        if (!relClean || relClean.split('/').includes('..') || relClean.includes('\0')) {
          throw makeStoreError(
            RUNTIME_STORE_ERROR_CODES.PATH_ESCAPE_FORBIDDEN,
            `快照文件相对路径非法：${relRaw}`,
            400,
          );
        }
        const destFile = await assertSafePathWithinBase(stageDir, join(stageDir, relClean));
        await mkdir(dirname(destFile), { recursive: true });
        const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content ?? ''), 'utf8');
        await writeAtomicWithFsync(destFile, buf, { baseDir: stageDir });
        fileDigests[relClean] = `sha256:${createHash('sha256').update(buf).digest('hex')}`;
      }
    }

    const resolvedVersionLabel = (typeof versionLabel === 'string' && versionLabel.trim())
      ? versionLabel.trim()
      : (typeof metadata?.versionLabel === 'string' && metadata.versionLabel.trim()
          ? metadata.versionLabel.trim()
          : extractVersionLabel(safeReleaseId));

    const manifest = {
      schemaVersion: 1,
      releaseId: safeReleaseId,
      sliceId: normSliceId,
      ...(resolvedVersionLabel ? { versionLabel: resolvedVersionLabel } : {}),
      contractVersion: Number(contractVersion) || 1,
      requiredUpstreamContracts: { ...(requiredUpstreamContracts || {}) },
      dependsOnSliceIds: Array.isArray(dependsOnSliceIds)
        ? [...new Set(dependsOnSliceIds.map(normalizeSliceId))]
        : [],
      appSchemaVersion: Number(appSchemaVersion) || 1,
      fileDigests,
      metadata: metadata && typeof metadata === 'object' ? metadata : {},
      createdAt: new Date().toISOString(),
    };
    await writeAtomicWithFsync(
      join(stageDir, 'manifest.json'),
      `${JSON.stringify(manifest, null, 2)}\n`,
      { baseDir: stageDir },
    );

    await rename(stageDir, releaseDir);

    const pointer = await readCurrentReleasePointer({ workspaceRoot, homeDir, runtimeBaseDir });
    const nextPointer = {
      schemaVersion: STUDIO_RELEASE_POINTER_SCHEMA,
      workspaceReleaseId: safeReleaseId,
      slices: {
        ...(pointer.slices || {}),
        [normSliceId]: {
          verifiedReleaseId: safeReleaseId,
          ...(resolvedVersionLabel ? { versionLabel: resolvedVersionLabel } : {}),
          contractVersion: manifest.contractVersion,
          requiredUpstreamContracts: manifest.requiredUpstreamContracts,
          activatedAt: manifest.createdAt,
        },
      },
      updatedAt: new Date().toISOString(),
    };

    await writeAtomicWithFsync(
      layout.currentReleaseFile,
      `${JSON.stringify(nextPointer, null, 2)}\n`,
      {
        baseDir: layout.safeBaseBoundary,
        _renameImpl,
        _fsyncImpl,
      },
    );

    return {
      releaseId: safeReleaseId,
      sliceId: normSliceId,
      releaseDir,
      manifest,
      pointer: nextPointer,
    };
  } catch (err) {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

/**
 * 写入不可变版本快照（硬拷贝拒绝软链）并通过 writeAtomicWithFsync 原子更新 current-release.json。
 */
export async function publishReleaseSnapshot({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  releaseId,
  sliceId = 'primary-slice',
  sourceDir = null,
  files = null,
  contractVersion = 1,
  requiredUpstreamContracts = {},
  dependsOnSliceIds = [],
  appSchemaVersion = 1,
  versionLabel = null,
  metadata = {},
  _renameImpl = null,
  _fsyncImpl = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const safeReleaseId = sanitizeReleaseId(
    releaseId || `rel-${Date.now()}-${randomUUID().slice(0, 6)}`,
  );
  const normSliceId = normalizeSliceId(sliceId);

  return enqueueForRoot(`release:${layout.rootDigest}`, () => _publishReleaseSnapshotInternal({
    layout,
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    safeReleaseId,
    normSliceId,
    sourceDir,
    files,
    contractVersion,
    requiredUpstreamContracts,
    dependsOnSliceIds,
    appSchemaVersion,
    versionLabel,
    metadata,
    _renameImpl,
    _fsyncImpl,
  }));
}

async function mutateUiStateSliceDraftMeta({
  workspaceRoot,
  homeDir,
  runtimeBaseDir,
  sliceId,
  updaterFn,
}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const bound = await loadBoundCredentialSecrets({ homeDir, runtimeBaseDir }).catch(() => ({ secretLiterals: [] }));
  return enqueueForRoot(`ui:${layout.rootDigest}`, async () => {
    const readRes = await readUiState({ workspaceRoot, homeDir, runtimeBaseDir });
    const nextState = structuredClone(readRes.state);
    if (!nextState.wizardBySlice || typeof nextState.wizardBySlice !== 'object') {
      nextState.wizardBySlice = {};
    }
    const normSliceId = normalizeSliceId(sliceId);
    const prevSlice = nextState.wizardBySlice[normSliceId] || createDefaultSliceState(normSliceId, {});
    const updatedSlice = updaterFn(prevSlice, nextState);
    if (updatedSlice) {
      nextState.wizardBySlice[normSliceId] = updatedSlice;
    }
    const clean = sanitizeUiStateForDisk(nextState, {
      rootDigest: layout.rootDigest,
      extraSecrets: bound.secretLiterals,
    });
    await writeAtomicWithFsync(layout.uiStateFile, `${JSON.stringify(clean, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });
    return clean;
  });
}

/**
 * 读取切片当前隔离演进草稿元数据。
 */
export async function readIterationDraft({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'primary-slice',
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const normSliceId = normalizeSliceId(sliceId);
  const draftDir = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.iterationDraftsDir, normSliceId),
  );
  const draftMetaPath = join(draftDir, 'draft.json');
  try {
    const draft = await readJsonSafeNoSymlink(layout.safeBaseBoundary, draftMetaPath);
    return {
      exists: true,
      sliceId: normSliceId,
      draftDir,
      filesDir: join(draftDir, 'files'),
      draft,
    };
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return {
        exists: false,
        sliceId: normSliceId,
        draftDir,
        filesDir: join(draftDir, 'files'),
        draft: null,
      };
    }
    throw err;
  }
}

async function _startNextIterationDraftUnlocked({
  layout,
  workspaceRoot,
  homeDir,
  runtimeBaseDir,
  normSliceId,
  baseReleaseId = null,
  baseVersionLabel = null,
  nextVersionLabel = null,
  draftId = null,
  files = null,
  metadata = {},
  reset = false,
}) {
  const pointer = await readCurrentReleasePointer({ workspaceRoot, homeDir, runtimeBaseDir });
  const pointerSlice = pointer?.slices?.[normSliceId] || null;
  const effectiveBaseReleaseId = baseReleaseId
    ? sanitizeReleaseId(baseReleaseId)
    : (pointerSlice?.verifiedReleaseId || pointer.workspaceReleaseId || null);

  if (!effectiveBaseReleaseId) {
    throw makeStoreError(
      RUNTIME_STORE_ERROR_CODES.NO_VERIFIED_RELEASE,
      `切片 ${normSliceId} 尚无已发布稳定版本，请先发布首版后再开启下一版迭代草稿。`,
      409,
    );
  }

  const baseManifest = await readReleaseManifest({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    releaseId: effectiveBaseReleaseId,
  });
  const baseReleaseDir = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.releasesDir, effectiveBaseReleaseId),
  );
  const draftDir = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.iterationDraftsDir, normSliceId),
  );
  const draftMetaFile = join(draftDir, 'draft.json');

  const existing = await lstat(draftMetaFile).then(async st => {
    if (st.isSymbolicLink()) {
      throw makeStoreError(
        RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN,
        `草稿元数据为符号链接，已拒绝访问：${draftMetaFile}`,
        400,
      );
    }
    return JSON.parse(await readFile(draftMetaFile, 'utf8'));
  }).catch(err => {
    if (err?.code === 'ENOENT') return null;
    throw err;
  });

  if (
    existing
    && reset !== true
    && !files
    && existing.baseReleaseId === effectiveBaseReleaseId
    && existing.status === 'draft'
  ) {
    return {
      ok: true,
      reused: true,
      sliceId: normSliceId,
      draftDir,
      filesDir: join(draftDir, 'files'),
      draft: existing,
      currentPointer: pointer,
    };
  }

  const resolvedBaseVer = (
    typeof baseVersionLabel === 'string' && baseVersionLabel.trim()
      ? baseVersionLabel.trim()
      : (baseManifest.versionLabel
        || pointerSlice?.versionLabel
        || baseManifest.metadata?.versionLabel
        || extractVersionLabel(effectiveBaseReleaseId)
        || 'v1.0')
  );
  const resolvedNextVer = (
    typeof nextVersionLabel === 'string' && nextVersionLabel.trim()
      ? nextVersionLabel.trim()
      : bumpIterationVersionLabel(resolvedBaseVer)
  );
  const baseContractVer = Number(baseManifest.contractVersion) || 1;
  const resolvedDraftId = sanitizeReleaseId(
    draftId || `draft-${normSliceId}-${resolvedNextVer.replace(/[^A-Za-z0-9._-]+/g, '-')}`,
  );

  const stageDraftDir = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.iterationDraftsDir, `.stage-${normSliceId}-${randomUUID().slice(0, 6)}`),
  );
  const stageFilesDir = join(stageDraftDir, 'files');
  await mkdir(stageFilesDir, { recursive: true });

  try {
    const fileDigests = await copyTreeNoSymlinkWithDigests(
      baseReleaseDir,
      stageFilesDir,
      layout.safeBaseBoundary,
      '',
      new Set(['manifest.json']),
    );

    if (files && typeof files === 'object' && !Array.isArray(files)) {
      for (const [relRaw, content] of Object.entries(files)) {
        const relClean = normalizePosixSlashes(relRaw).replace(/^\/+/, '');
        if (!relClean || relClean.split('/').includes('..') || relClean.includes('\0')) {
          throw makeStoreError(
            RUNTIME_STORE_ERROR_CODES.PATH_ESCAPE_FORBIDDEN,
            `草稿文件相对路径非法：${relRaw}`,
            400,
          );
        }
        const destFile = await assertSafePathWithinBase(stageFilesDir, join(stageFilesDir, relClean));
        await mkdir(dirname(destFile), { recursive: true });
        const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content ?? ''), 'utf8');
        await writeAtomicWithFsync(destFile, buf, { baseDir: stageDraftDir });
        fileDigests[relClean] = `sha256:${createHash('sha256').update(buf).digest('hex')}`;
      }
    }

    const nowIso = new Date().toISOString();
    const draftDoc = {
      schemaVersion: 1,
      draftId: resolvedDraftId,
      sliceId: normSliceId,
      status: 'draft',
      baseReleaseId: effectiveBaseReleaseId,
      baseVersionLabel: resolvedBaseVer,
      nextVersionLabel: resolvedNextVer,
      baseContractVersion: baseContractVer,
      nextContractVersion: baseContractVer + 1,
      requiredUpstreamContracts: { ...(baseManifest.requiredUpstreamContracts || {}) },
      dependsOnSliceIds: Array.isArray(baseManifest.dependsOnSliceIds) ? [...baseManifest.dependsOnSliceIds] : [],
      appSchemaVersion: Number(baseManifest.appSchemaVersion) || 1,
      evalPassed: false,
      evaluatedAt: null,
      evaluatedCaseCount: 0,
      evalReceiptDigest: null,
      fileDigests,
      metadata: metadata && typeof metadata === 'object' ? metadata : {},
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    await writeAtomicWithFsync(
      join(stageDraftDir, 'draft.json'),
      `${JSON.stringify(draftDoc, null, 2)}\n`,
      { baseDir: stageDraftDir },
    );

    await rm(draftDir, { recursive: true, force: true });
    await rename(stageDraftDir, draftDir);

    return {
      ok: true,
      reused: false,
      sliceId: normSliceId,
      draftDir,
      filesDir: join(draftDir, 'files'),
      draft: draftDoc,
      currentPointer: pointer,
    };
  } catch (err) {
    await rm(stageDraftDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

/**
 * 基于已发布稳定版本克隆隔离迭代草稿（例如 v2.1 -> v2.2），绝不改动 current-release.json。
 */
export async function startNextIterationDraft({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'primary-slice',
  baseReleaseId = null,
  baseVersionLabel = null,
  nextVersionLabel = null,
  draftId = null,
  files = null,
  metadata = {},
  reset = false,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const normSliceId = normalizeSliceId(sliceId);

  const out = await enqueueForRoot(`release:${layout.rootDigest}`, () => _startNextIterationDraftUnlocked({
    layout,
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    normSliceId,
    baseReleaseId,
    baseVersionLabel,
    nextVersionLabel,
    draftId,
    files,
    metadata,
    reset,
  }));

  await mutateUiStateSliceDraftMeta({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    sliceId: normSliceId,
    updaterFn: prevSlice => ({
      ...prevSlice,
      verifiedReleaseId: prevSlice.verifiedReleaseId || out.draft.baseReleaseId,
      versionLabel: prevSlice.versionLabel || out.draft.baseVersionLabel,
      draftDirty: true,
      iterationDraft: {
        draftId: out.draft.draftId,
        baseReleaseId: out.draft.baseReleaseId,
        baseVersionLabel: out.draft.baseVersionLabel,
        nextVersionLabel: out.draft.nextVersionLabel,
        status: 'draft',
        evalPassed: Boolean(out.draft.evalPassed),
        blindTested: Boolean(out.draft.blindTested),
        everCompletedNodeIds: Array.isArray(out.draft.everCompletedNodeIds) ? out.draft.everCompletedNodeIds : [],
        evaluatedAt: out.draft.evaluatedAt ?? null,
        createdAt: out.draft.createdAt,
        updatedAt: out.draft.updatedAt,
      },
      updatedAt: new Date().toISOString(),
    }),
  }).catch(() => {});

  return out;
}

/**
 * 在新增或撤回回归样本后重置在途草稿的验证状态，强制必须重新运行服务端验证门禁。
 */
export async function invalidateIterationDraftEvaluation({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'primary-slice',
  nowIso = new Date().toISOString(),
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const normSliceId = normalizeSliceId(sliceId);

  return enqueueForRoot(`release:${layout.rootDigest}`, async () => {
    const draftDir = await assertSafePathWithinBase(
      layout.safeBaseBoundary,
      join(layout.iterationDraftsDir, normSliceId),
    );
    const draftMetaFile = join(draftDir, 'draft.json');
    let draft;
    try {
      draft = await readJsonSafeNoSymlink(layout.safeBaseBoundary, draftMetaFile);
    } catch (err) {
      if (err?.code === 'ENOENT') return { ok: true, existed: false, sliceId: normSliceId };
      throw err;
    }
    const nextDraft = {
      ...draft,
      evalPassed: false,
      blindTested: false,
      evaluatedAt: null,
      evalReceiptDigest: null,
      pendingSamplePinnedAt: nowIso,
      updatedAt: nowIso,
    };
    await writeAtomicWithFsync(draftMetaFile, `${JSON.stringify(nextDraft, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });
    return { ok: true, existed: true, sliceId: normSliceId, draft: nextDraft };
  });
}

async function collectSliceRegressionCases(layout, normSliceId, { workspaceRoot = null, homeDir = null, runtimeBaseDir = null } = {}) {
  const { listEvalVaultCases } = await import('./blind-eval-runner.mjs');
  const vaultRes = await listEvalVaultCases({
    workspaceRoot: workspaceRoot || layout.rootReal,
    homeDir,
    runtimeBaseDir,
    sliceId: normSliceId,
  });
  return (vaultRes.cases || []).map(rec => ({
    ...rec,
    expectedVerdict: rec.humanExpectedVerdict ?? rec.expectedVerdict ?? null,
    source: 'eval_vault',
  }));
}

/**
 * 在途迭代草稿或当前待发资产切片的服务端真实规则/红线/回归样本校验，并将结果原子落盘。
 */
export async function evaluateIterationDraft({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  repoRoot = null,
  repoId = null,
  reviewsPath = null,
  runtimeDir = null,
  sliceId = 'primary-slice',
  ensureDraft = false,
  baseReleaseId = null,
  baseVersionLabel = null,
  nextVersionLabel = null,
  compositeFingerprint = null,
  evalRunner = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const normSliceId = normalizeSliceId(sliceId);

  const evalResult = await enqueueForRoot(`release:${layout.rootDigest}`, async () => {
    const draftDir = await assertSafePathWithinBase(
      layout.safeBaseBoundary,
      join(layout.iterationDraftsDir, normSliceId),
    );
    const draftMetaFile = join(draftDir, 'draft.json');
    let draft = await readJsonSafeNoSymlink(layout.safeBaseBoundary, draftMetaFile).catch(err => {
      if (err?.code === 'ENOENT') return null;
      throw err;
    });

    if (!draft && ensureDraft) {
      const pointer = await readCurrentReleasePointer({ workspaceRoot, homeDir, runtimeBaseDir });
      if (pointer?.slices?.[normSliceId]?.verifiedReleaseId || pointer?.workspaceReleaseId) {
        const created = await _startNextIterationDraftUnlocked({
          layout,
          workspaceRoot,
          homeDir,
          runtimeBaseDir,
          normSliceId,
          baseReleaseId,
          baseVersionLabel,
          nextVersionLabel,
        });
        draft = created.draft;
      }
    }

    if (draft) {
      const filesDir = await assertSafePathWithinBase(draftDir, join(draftDir, 'files'));
      const filesDirSt = await lstat(filesDir).catch(() => null);
      if (!filesDirSt || !filesDirSt.isDirectory() || filesDirSt.isSymbolicLink()) {
        throw makeStoreError(
          'ITERATION_DRAFT_CORRUPTED',
          `迭代草稿 ${draft.draftId} 缺少有效的文件快照目录。`,
          422,
        );
      }
      const digestEntries = Object.entries(draft.fileDigests || {});
      for (const [relPath, expectedDigest] of digestEntries) {
        const absFile = await assertSafePathWithinBase(filesDir, join(filesDir, relPath));
        const st = await lstat(absFile).catch(() => null);
        if (!st || !st.isFile() || st.isSymbolicLink()) {
          throw makeStoreError(
            'ITERATION_DRAFT_CORRUPTED',
            `迭代草稿文件缺失或为非法符号链接：${relPath}`,
            422,
          );
        }
        const rawBuf = await readFile(absFile);
        const actualDigest = `sha256:${createHash('sha256').update(rawBuf).digest('hex')}`;
        if (expectedDigest && actualDigest !== expectedDigest) {
          throw makeStoreError(
            'ITERATION_DRAFT_CORRUPTED',
            `迭代草稿文件摘要与登记不一致：${relPath}`,
            422,
          );
        }
      }
    }

    const uiRead = await readUiState({ workspaceRoot, homeDir, runtimeBaseDir });
    const uiState = uiRead.state;
    if (uiState?.pipelineNodeToggles) {
      const assembly = validatePipelineAssembly(uiState.pipelineNodeToggles);
      if (!assembly.valid) {
        throw makeStoreError(
          RUNTIME_STORE_ERROR_CODES.PIPELINE_ASSEMBLY_INVALID,
          assembly.message,
          400,
        );
      }
    }

    const regressionCases = await collectSliceRegressionCases(layout, normSliceId, {
      workspaceRoot,
      homeDir,
      runtimeBaseDir,
    });
    for (const item of regressionCases) {
      if (item.expectedVerdict !== 'allow' && item.expectedVerdict !== 'block') {
        throw makeStoreError(
          'BLIND_EVAL_ORACLE_INCOMPLETE',
          `回归样本 ${item.caseId} 缺少合法人工预期结论（allow/block）。`,
          400,
        );
      }
    }

    let runnerFailedMsg = null;
    let runnerFailedCode = RUNTIME_STORE_ERROR_CODES.ITERATION_DRAFT_EVAL_REQUIRED;
    let runnerFailedStatus = 409;
    let runnerReceiptDigest = null;

    if (typeof evalRunner === 'function') {
      const customRes = await evalRunner({
        sliceId: normSliceId,
        draft,
        cases: regressionCases,
      });
      if (customRes?.ok === false) {
        runnerFailedMsg = customRes.message || '服务端规则回归校验未通过。';
        if (customRes.code) runnerFailedCode = customRes.code;
        if (customRes.statusCode) runnerFailedStatus = customRes.statusCode;
      } else if (Array.isArray(customRes?.verdicts)) {
        const verdictMap = new Map(customRes.verdicts.map(v => [String(v.caseId), v.actual]));
        const mismatch = regressionCases.find(c => {
          const actual = verdictMap.get(String(c.caseId));
          return actual !== undefined && actual !== c.expectedVerdict;
        });
        if (mismatch) {
          runnerFailedMsg = `回归用例 ${mismatch.caseId} 实测结论与预期 ${mismatch.expectedVerdict} 不一致。`;
        }
      }
    } else if (regressionCases.length > 0) {
      const [{ executeBlindEvalSuite }, { computeRepoCompositeFingerprint }] = await Promise.all([
        import('./blind-eval-runner.mjs'),
        import('./test-suite-runner.mjs'),
      ]);
      const overlayDir = draft ? join(draftDir, 'files') : null;
      const effectiveRepoRoot = repoRoot || layout.rootReal;
      const effectiveFp = (typeof compositeFingerprint === 'string' && compositeFingerprint.trim())
        ? compositeFingerprint.trim()
        : await computeRepoCompositeFingerprint({
            repoRoot: effectiveRepoRoot,
            repoId,
            homeDir,
            runtimeBaseDir,
            runtimeDir,
            reviewsPath,
            track: draft ? 'draft' : 'release',
            sliceId: draft ? normSliceId : null,
            draftFilesOverlayDir: overlayDir,
          });
      const suiteRes = await executeBlindEvalSuite({
        workspaceRoot,
        homeDir,
        runtimeBaseDir,
        repoRoot: effectiveRepoRoot,
        repoId,
        reviewsPath,
        runtimeDir,
        track: draft ? 'draft' : 'release',
        sliceId: normSliceId,
        draftFilesOverlayDir: overlayDir,
        compositeFingerprint: effectiveFp,
      });
      if (!suiteRes.ok) {
        runnerFailedMsg = suiteRes.message || suiteRes.error || '标准子进程盲测校验未通过。';
        runnerFailedCode = suiteRes.code || RUNTIME_STORE_ERROR_CODES.ITERATION_DRAFT_EVAL_REQUIRED;
        runnerFailedStatus = suiteRes.statusCode || 409;
      } else {
        runnerReceiptDigest = suiteRes.receiptDigest || null;
      }
    }

    if (runnerFailedMsg) {
      if (draft) {
        const failedDraft = {
          ...draft,
          evalPassed: false,
          blindTested: false,
          evaluatedAt: null,
          evalReceiptDigest: null,
          updatedAt: new Date().toISOString(),
        };
        await writeAtomicWithFsync(draftMetaFile, `${JSON.stringify(failedDraft, null, 2)}\n`, {
          baseDir: layout.safeBaseBoundary,
        });
      }
      throw makeStoreError(runnerFailedCode, runnerFailedMsg, runnerFailedStatus);
    }

    const evaluatedAt = new Date().toISOString();
    const evaluatedCaseCount = regressionCases.length;
    const evalReceiptDigest = runnerReceiptDigest || `sha256:${createHash('sha256').update(JSON.stringify({
      sliceId: normSliceId,
      draftId: draft?.draftId || null,
      fileDigests: draft?.fileDigests || {},
      caseIds: regressionCases.map(c => c.caseId).sort(),
      evaluatedAt,
    })).digest('hex')}`;

    let updatedDraft = null;
    if (draft) {
      updatedDraft = {
        ...draft,
        evalPassed: true,
        blindTested: true,
        evaluatedAt,
        evaluatedCaseCount,
        evalReceiptDigest,
        updatedAt: evaluatedAt,
      };
      await writeAtomicWithFsync(draftMetaFile, `${JSON.stringify(updatedDraft, null, 2)}\n`, {
        baseDir: layout.safeBaseBoundary,
      });
    }

    return {
      ok: true,
      evalPassed: true,
      blindTested: true,
      sliceId: normSliceId,
      draftId: updatedDraft?.draftId || null,
      evaluatedAt,
      evaluatedCaseCount,
      evalReceiptDigest,
      draft: updatedDraft,
      regressionCases,
    };
  });

  await mutateUiStateSliceDraftMeta({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    sliceId: normSliceId,
    updaterFn: prevSlice => {
      const nextSlice = {
        ...prevSlice,
        updatedAt: evalResult.evaluatedAt,
      };
      if (evalResult.draft || prevSlice.iterationDraft) {
        nextSlice.iterationDraft = {
          ...(prevSlice.iterationDraft || {}),
          ...(evalResult.draft
            ? {
                draftId: evalResult.draft.draftId,
                baseReleaseId: evalResult.draft.baseReleaseId,
                baseVersionLabel: evalResult.draft.baseVersionLabel,
                nextVersionLabel: evalResult.draft.nextVersionLabel,
                status: 'draft',
              }
            : {}),
          evalPassed: true,
          blindTested: true,
          evaluatedAt: evalResult.evaluatedAt,
          evaluatedCaseCount: evalResult.evaluatedCaseCount,
          evalReceiptDigest: evalResult.evalReceiptDigest,
          latestScore: {
            passed: evalResult.evaluatedCaseCount,
            total: evalResult.evaluatedCaseCount,
          },
          updatedAt: evalResult.evaluatedAt,
        };
      } else {
        nextSlice.evalPassed = true;
        nextSlice.evaluatedAt = evalResult.evaluatedAt;
        nextSlice.evaluatedCaseCount = evalResult.evaluatedCaseCount;
        nextSlice.evalReceiptDigest = evalResult.evalReceiptDigest;
        nextSlice.blindTested = true;
        nextSlice.latestScore = {
          passed: evalResult.evaluatedCaseCount,
          total: evalResult.evaluatedCaseCount,
        };
      }
      return nextSlice;
    },
  }).catch(() => {});

  return evalResult;
}

/**
 * 安全放弃未发布的隔离迭代草稿并保留纯净线上稳定版本（current-release.json 与 v1 状态零污染）。
 */
export async function discardIterationDraft({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'primary-slice',
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const normSliceId = normalizeSliceId(sliceId);

  const out = await enqueueForRoot(`release:${layout.rootDigest}`, async () => {
    const pointer = await readCurrentReleasePointer({ workspaceRoot, homeDir, runtimeBaseDir });
    const draftDir = await assertSafePathWithinBase(
      layout.safeBaseBoundary,
      join(layout.iterationDraftsDir, normSliceId),
    );
    const st = await lstat(draftDir).catch(err => {
      if (err?.code === 'ENOENT') return null;
      throw err;
    });
    if (st?.isSymbolicLink()) {
      throw makeStoreError(
        RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN,
        `草稿目录为符号链接，已拒绝清理：${draftDir}`,
        400,
      );
    }
    const existed = Boolean(st);
    await rm(draftDir, { recursive: true, force: true });
    return {
      ok: true,
      discarded: existed,
      sliceId: normSliceId,
      currentPointer: pointer,
    };
  });

  await mutateUiStateSliceDraftMeta({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    sliceId: normSliceId,
    updaterFn: prevSlice => {
      const nextSlice = {
        ...prevSlice,
        draftDirty: false,
        updatedAt: new Date().toISOString(),
      };
      delete nextSlice.iterationDraft;
      return nextSlice;
    },
  }).catch(() => {});

  return out;
}

/**
 * 校验门禁通过后将隔离草稿原子晋升为不可变新版正式快照并更新 current-release.json，清理草稿目录。
 */
export async function promoteIterationDraft({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'primary-slice',
  releaseId = null,
  nextVersionLabel = null,
  contractVersion = null,
  files = null,
  metadata = {},
  _renameImpl = null,
  _fsyncImpl = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const normSliceId = normalizeSliceId(sliceId);

  const promoted = await enqueueForRoot(`release:${layout.rootDigest}`, async () => {
    const draftDir = await assertSafePathWithinBase(
      layout.safeBaseBoundary,
      join(layout.iterationDraftsDir, normSliceId),
    );
    let draft;
    try {
      draft = await readJsonSafeNoSymlink(layout.safeBaseBoundary, join(draftDir, 'draft.json'));
    } catch (err) {
      if (err?.code === 'ENOENT') {
        throw makeStoreError(
          RUNTIME_STORE_ERROR_CODES.ITERATION_DRAFT_NOT_FOUND,
          `切片 ${normSliceId} 不存在待晋升的迭代草稿。`,
          404,
        );
      }
      throw err;
    }

    const { listEvalVaultCases, readBlindEvalReceipt } = await import('./blind-eval-runner.mjs');
    const vaultCheck = await listEvalVaultCases({
      workspaceRoot,
      homeDir,
      runtimeBaseDir,
      sliceId: normSliceId,
    });
    const vaultCases = vaultCheck.cases || [];
    let vaultReceiptOk = true;
    if (vaultCases.length > 0) {
      const hasUncalibrated = vaultCases.some(c => c.humanExpectedVerdict !== 'allow' && c.humanExpectedVerdict !== 'block');
      const receipt = await readBlindEvalReceipt({
        workspaceRoot,
        homeDir,
        runtimeBaseDir,
        track: 'draft',
        sliceId: normSliceId,
      });
      const receiptPassed = Boolean(
        receipt?.passed === true
        && (!draft.pendingSamplePinnedAt || (typeof receipt.evaluatedAt === 'string' && receipt.evaluatedAt >= draft.pendingSamplePinnedAt)),
      );
      const customEvalPassed = draft.evalPassed === true
        && Number(draft.evaluatedCaseCount || 0) >= vaultCases.length
        && (!draft.pendingSamplePinnedAt || (typeof draft.evaluatedAt === 'string' && draft.evaluatedAt >= draft.pendingSamplePinnedAt));
      vaultReceiptOk = !hasUncalibrated && (receiptPassed || customEvalPassed);
    }

    const evalTimestampOk = !draft.pendingSamplePinnedAt
      || (typeof draft.evaluatedAt === 'string' && draft.evaluatedAt >= draft.pendingSamplePinnedAt);
    if (draft.evalPassed !== true || !vaultReceiptOk || !evalTimestampOk) {
      throw makeStoreError(
        RUNTIME_STORE_ERROR_CODES.ITERATION_DRAFT_EVAL_REQUIRED,
        `迭代草稿 ${draft.nextVersionLabel || ''} 尚未通过服务端验证门禁（存在待测回归用例或未完成重验），禁止发布。`,
        409,
      );
    }

    const resolvedNextVer = (
      typeof nextVersionLabel === 'string' && nextVersionLabel.trim()
        ? nextVersionLabel.trim()
        : (draft.nextVersionLabel || bumpIterationVersionLabel(draft.baseVersionLabel || 'v1.0'))
    );
    let targetRelId = sanitizeReleaseId(
      releaseId || `rel-${normSliceId}-${resolvedNextVer.replace(/[^A-Za-z0-9._-]+/g, '-')}`,
    );
    if (!releaseId) {
      const targetExists = await lstat(join(layout.releasesDir, targetRelId)).then(() => true).catch(() => false);
      if (targetExists) {
        targetRelId = sanitizeReleaseId(`${targetRelId}-${Date.now().toString(36)}`);
      }
    }

    const filesDir = join(draftDir, 'files');
    const sourceExists = await lstat(filesDir).then(st => st.isDirectory() && !st.isSymbolicLink()).catch(() => false);
    const published = await _publishReleaseSnapshotInternal({
      layout,
      workspaceRoot,
      homeDir,
      runtimeBaseDir,
      safeReleaseId: targetRelId,
      normSliceId,
      sourceDir: sourceExists ? filesDir : null,
      files,
      contractVersion: Number(contractVersion) || Number(draft.nextContractVersion) || ((Number(draft.baseContractVersion) || 1) + 1),
      requiredUpstreamContracts: draft.requiredUpstreamContracts || {},
      dependsOnSliceIds: draft.dependsOnSliceIds || [],
      appSchemaVersion: Number(draft.appSchemaVersion) || 1,
      versionLabel: resolvedNextVer,
      metadata: {
        ...(draft.metadata && typeof draft.metadata === 'object' ? draft.metadata : {}),
        ...(metadata && typeof metadata === 'object' ? metadata : {}),
        versionLabel: resolvedNextVer,
        promotedFromReleaseId: draft.baseReleaseId,
        promotedFromDraftId: draft.draftId,
      },
      _renameImpl,
      _fsyncImpl,
    });

    await rm(draftDir, { recursive: true, force: true });

    return {
      ok: true,
      promoted: true,
      sliceId: normSliceId,
      previousReleaseId: draft.baseReleaseId,
      previousVersionLabel: draft.baseVersionLabel,
      versionLabel: resolvedNextVer,
      releaseId: published.releaseId,
      releaseDir: published.releaseDir,
      manifest: published.manifest,
      pointer: published.pointer,
    };
  });

  await mutateUiStateSliceDraftMeta({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    sliceId: normSliceId,
    updaterFn: prevSlice => {
      const nextSlice = {
        ...prevSlice,
        verifiedReleaseId: promoted.releaseId,
        contractVersion: promoted.manifest.contractVersion,
        versionLabel: promoted.versionLabel,
        evalPassed: true,
        blindTested: true,
        draftDirty: false,
        updatedAt: new Date().toISOString(),
      };
      delete nextSlice.iterationDraft;
      return nextSlice;
    },
  }).catch(() => {});

  return promoted;
}

export async function readReleaseManifest({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  releaseId,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const safeId = sanitizeReleaseId(releaseId);
  const manifestPath = join(layout.releasesDir, safeId, 'manifest.json');
  try {
    return await readJsonSafeNoSymlink(layout.safeBaseBoundary, manifestPath);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw makeStoreError(
        RUNTIME_STORE_ERROR_CODES.RELEASE_NOT_FOUND,
        `未找到发布快照清单：${safeId}`,
        404,
      );
    }
    throw err;
  }
}

/**
 * 原子切换 current-release.json 指向已存在的不可变发布快照（零软链）。
 */
export async function switchCurrentReleasePointer({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'primary-slice',
  targetReleaseId,
  setWorkspaceRelease = true,
  _renameImpl = null,
  _fsyncImpl = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const normSliceId = normalizeSliceId(sliceId);
  const safeTargetId = sanitizeReleaseId(targetReleaseId);

  return enqueueForRoot(`release:${layout.rootDigest}`, async () => {
    const manifest = await readReleaseManifest({
      workspaceRoot,
      homeDir,
      runtimeBaseDir,
      releaseId: safeTargetId,
    });
    const pointer = await readCurrentReleasePointer({ workspaceRoot, homeDir, runtimeBaseDir });
    const nowIso = new Date().toISOString();
    const nextPointer = {
      schemaVersion: STUDIO_RELEASE_POINTER_SCHEMA,
      workspaceReleaseId: setWorkspaceRelease ? safeTargetId : (pointer.workspaceReleaseId ?? safeTargetId),
      slices: {
        ...(pointer.slices || {}),
        [normSliceId]: {
          verifiedReleaseId: safeTargetId,
          contractVersion: Number(manifest.contractVersion) || 1,
          requiredUpstreamContracts: { ...(manifest.requiredUpstreamContracts || {}) },
          activatedAt: nowIso,
        },
      },
      updatedAt: nowIso,
    };

    await writeAtomicWithFsync(
      layout.currentReleaseFile,
      `${JSON.stringify(nextPointer, null, 2)}\n`,
      {
        baseDir: layout.safeBaseBoundary,
        _renameImpl,
        _fsyncImpl,
      },
    );

    return {
      pointer: nextPointer,
      manifest,
      releaseDir: join(layout.releasesDir, safeTargetId),
    };
  });
}

/**
 * 启动日常批量作业时从 current-release.json 读取并钉死 pinnedReleaseId 到 jobs/<jobId>.json。
 */
export async function createPinnedBatchJob({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'primary-slice',
  jobId = null,
  payload = {},
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const normSliceId = normalizeSliceId(sliceId);
  const safeJobId = sanitizeReleaseId(jobId || `job-${Date.now()}-${randomUUID().slice(0, 6)}`);

  const pointer = await readCurrentReleasePointer({ workspaceRoot, homeDir, runtimeBaseDir });
  const pinnedReleaseId = pointer?.slices?.[normSliceId]?.verifiedReleaseId || null;
  if (!pinnedReleaseId) {
    throw makeStoreError(
      RUNTIME_STORE_ERROR_CODES.NO_VERIFIED_RELEASE,
      `切片 ${normSliceId} 尚无已启用的正式版本，无法钉死批处理快照。`,
      409,
    );
  }

  const jobDoc = {
    schemaVersion: 1,
    jobId: safeJobId,
    sliceId: normSliceId,
    pinnedReleaseId,
    workspaceReleaseId: pointer.workspaceReleaseId || pinnedReleaseId,
    status: 'running',
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...(payload && typeof payload === 'object' ? payload : {}),
  };

  const jobFile = join(layout.jobsDir, `${safeJobId}.json`);
  await writeAtomicWithFsync(jobFile, `${JSON.stringify(jobDoc, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
  });
  return jobDoc;
}

export async function readPinnedBatchJob({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  jobId,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const safeJobId = sanitizeReleaseId(jobId);
  return readJsonSafeNoSymlink(layout.safeBaseBoundary, join(layout.jobsDir, `${safeJobId}.json`));
}

export async function updatePinnedBatchJob({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  jobId,
  patch = {},
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const safeJobId = sanitizeReleaseId(jobId);
  const jobFile = join(layout.jobsDir, `${safeJobId}.json`);
  const current = await readJsonSafeNoSymlink(layout.safeBaseBoundary, jobFile);
  const updated = {
    ...current,
    ...(patch && typeof patch === 'object' ? patch : {}),
    jobId: current.jobId,
    pinnedReleaseId: current.pinnedReleaseId, // 在途作业永不更改开跑锁定的版本
    updatedAt: new Date().toISOString(),
  };
  await writeAtomicWithFsync(jobFile, `${JSON.stringify(updated, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
  });
  return updated;
}

/**
 * 读取在途批处理全生命周期所钉死的不可变版本快照（绝不因线上 current-release.json 升级而串版）。
 */
export async function resolvePinnedReleaseSnapshot({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  jobId,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const job = await readPinnedBatchJob({ workspaceRoot, homeDir, runtimeBaseDir, jobId });
  const manifest = await readReleaseManifest({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    releaseId: job.pinnedReleaseId,
  });
  return {
    job,
    pinnedReleaseId: job.pinnedReleaseId,
    releaseDir: join(layout.releasesDir, job.pinnedReleaseId),
    manifest,
  };
}

/**
 * 列出可安全回收的历史版本（绝不回收当前 workspaceReleaseId、任意 slice.verifiedReleaseId 或活跃 job.pinnedReleaseId）。
 */
export async function listSafeReclaimableReleases({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  keepRecent = 3,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const pointer = await readCurrentReleasePointer({ workspaceRoot, homeDir, runtimeBaseDir });
  const protectedIds = new Set();
  if (pointer.workspaceReleaseId) protectedIds.add(pointer.workspaceReleaseId);
  for (const s of Object.values(pointer.slices || {})) {
    if (s?.verifiedReleaseId) protectedIds.add(s.verifiedReleaseId);
  }

  const jobFiles = await readdir(layout.jobsDir, { withFileTypes: true }).catch(() => []);
  for (const ent of jobFiles) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    try {
      const job = await readJsonSafeNoSymlink(layout.safeBaseBoundary, join(layout.jobsDir, ent.name));
      if (job?.pinnedReleaseId && (job.status === 'running' || job.status === 'reworking')) {
        protectedIds.add(job.pinnedReleaseId);
      }
    } catch {}
  }

  const relEntries = await readdir(layout.releasesDir, { withFileTypes: true }).catch(() => []);
  const releaseIds = [];
  for (const ent of relEntries) {
    if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
    releaseIds.push(ent.name);
  }
  releaseIds.sort();
  const recentProtected = new Set(releaseIds.slice(-Math.max(0, keepRecent)));
  const reclaimable = releaseIds.filter(id => !protectedIds.has(id) && !recentProtected.has(id));
  return { protectedIds: [...protectedIds], reclaimable };
}

/**
 * 将受管业务源码以无软链普通文件硬拷贝至仓外干净 staging/，以便安全调用 observeFilesystemTree。
 */
export async function prepareCleanStagingTree({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  stagingName = null,
  allowPaths = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const name = sanitizeReleaseId(stagingName || `stage-${Date.now()}-${randomUUID().slice(0, 6)}`);
  const targetStaging = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.stagingDir, name),
  );
  await rm(targetStaging, { recursive: true, force: true });
  await mkdir(targetStaging, { recursive: true });

  const allowSet = Array.isArray(allowPaths)
    ? new Set(allowPaths.map(p => normalizePosixSlashes(p).replace(/^\/+/, '')))
    : null;

  async function walkCopy(srcDir, destDir, relPrefix = '') {
    const ents = await readdir(srcDir, { withFileTypes: true });
    for (const ent of ents) {
      if (EXCLUDED_STAGING_SEGMENTS.has(ent.name)) continue;
      const srcPath = join(srcDir, ent.name);
      const st = await lstat(srcPath);
      if (st.isSymbolicLink()) continue; // 类型 B staging 隔离跳过构建软链
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      const destPath = join(destDir, ent.name);
      if (st.isDirectory()) {
        await walkCopy(srcPath, destPath, rel);
      } else if (st.isFile()) {
        if (allowSet && !allowSet.has(rel)) continue;
        await mkdir(dirname(destPath), { recursive: true });
        await copyFile(srcPath, destPath);
      }
    }
  }

  await walkCopy(layout.rootReal, targetStaging);
  return { stagingDir: targetStaging, layout };
}

// ─── 前后端共享纯函数：依赖闭包、回退安全评估、四维完备度硬锁 ───

/**
 * 正向影响传递闭包（BFS）：计算源切片发生实质口径变更后，所有直接（depth=1）与间接（depth>=2）下游切片。
 */
export function computeForwardImpactClosure(slicesById, changedSliceIds) {
  const reverseAdj = new Map();
  for (const [sliceId, slice] of Object.entries(slicesById || {})) {
    for (const upstreamId of slice?.dependsOnSliceIds || []) {
      if (!reverseAdj.has(upstreamId)) reverseAdj.set(upstreamId, new Set());
      reverseAdj.get(upstreamId).add(sliceId);
    }
  }

  const seeds = new Set(Array.isArray(changedSliceIds) ? changedSliceIds : [changedSliceIds]);
  const visited = new Set(seeds);
  const queue = [...seeds].map(id => ({ sliceId: id, depth: 0 }));
  const impacted = [];

  while (queue.length > 0) {
    const { sliceId, depth } = queue.shift();
    for (const downstreamId of reverseAdj.get(sliceId) || []) {
      if (visited.has(downstreamId)) continue;
      visited.add(downstreamId);
      impacted.push({ sliceId: downstreamId, depth: depth + 1, viaSliceId: sliceId });
      queue.push({ sliceId: downstreamId, depth: depth + 1 });
    }
  }
  return impacted;
}

/**
 * 逆向先决传递闭包（BFS）：计算目标切片完整执行所必需的全部直接与间接上游依赖。
 */
export function computeUpstreamClosure(slicesById, targetSliceId) {
  const visited = new Set([targetSliceId]);
  const queue = [targetSliceId];
  const upstreams = [];
  while (queue.length > 0) {
    const curId = queue.shift();
    for (const depId of slicesById?.[curId]?.dependsOnSliceIds || []) {
      if (visited.has(depId)) continue;
      visited.add(depId);
      upstreams.push(depId);
      queue.push(depId);
    }
  }
  return upstreams;
}

/**
 * 单模块回退兼容守卫（基于 contractVersion、requiredUpstreamContracts 与增量业务数据水位）。
 */
export function evaluateRollbackSafety({
  slicesById = {},
  currentReleaseSlices = {},
  targetSliceId,
  targetContractVersion,
  targetRequiredUpstreamContracts = {},
  incrementalRecordCount = 0,
}) {
  const allDownstreams = computeForwardImpactClosure(slicesById, [targetSliceId]);
  const incompatibleDownstreams = [];
  const impactedDownstreams = [];
  const draftDownstreams = [];

  for (const item of allDownstreams) {
    const activeSlice = currentReleaseSlices?.[item.sliceId];
    const draftSlice = slicesById?.[item.sliceId];
    const verifiedId = activeSlice?.verifiedReleaseId ?? draftSlice?.verifiedReleaseId ?? null;
    if (verifiedId) {
      impactedDownstreams.push(item);
      const reqMap = (draftSlice?.requiredUpstreamContracts && Object.keys(draftSlice.requiredUpstreamContracts).length > 0)
        ? draftSlice.requiredUpstreamContracts
        : (activeSlice?.requiredUpstreamContracts ?? draftSlice?.requiredUpstreamContracts);
      const requiredVer = reqMap?.[targetSliceId];
      if (typeof requiredVer === 'number' && targetContractVersion < requiredVer) {
        incompatibleDownstreams.push({
          ...item,
          requiredContractVersion: requiredVer,
          targetContractVersion,
        });
      } else if (requiredVer === undefined && item.depth === 1) {
        const activeUpstreamVer = currentReleaseSlices?.[targetSliceId]?.contractVersion
          ?? slicesById?.[targetSliceId]?.contractVersion
          ?? 1;
        if (targetContractVersion < activeUpstreamVer) {
          incompatibleDownstreams.push({
            ...item,
            requiredContractVersion: activeUpstreamVer,
            targetContractVersion,
          });
        }
      }
    } else if (draftSlice?.draftDirty) {
      draftDownstreams.push(item);
    }
  }

  const incompatibleUpstreams = [];
  for (const [depId, minContractVersion] of Object.entries(targetRequiredUpstreamContracts || {})) {
    const activeUp = currentReleaseSlices?.[depId] ?? slicesById?.[depId];
    const currentUpVer = activeUp?.contractVersion ?? 0;
    if (!activeUp?.verifiedReleaseId || currentUpVer < minContractVersion) {
      incompatibleUpstreams.push({
        sliceId: depId,
        requiredContractVersion: minContractVersion,
        currentContractVersion: activeUp?.verifiedReleaseId ? currentUpVer : null,
      });
    }
  }

  const requiresIncrementalExport = incrementalRecordCount > 0;
  return {
    canRollbackDirectly:
      incompatibleDownstreams.length === 0
      && incompatibleUpstreams.length === 0
      && !requiresIncrementalExport,
    blockedByDownstream: incompatibleDownstreams.length > 0,
    incompatibleDownstreams,
    impactedDownstreams,
    draftDownstreams,
    incompatibleUpstreams,
    requiresIncrementalExport,
    incrementalRecordCount,
  };
}

/**
 * 自定义增减环节的四维完备度硬锁校验（ALL_COMPLETENESS_DIMENSIONS + 四项不可移除底线）。
 */
export function validatePipelineAssembly(selectedNodesOrToggles) {
  let enabledNodes = [];

  if (Array.isArray(selectedNodesOrToggles)) {
    if (selectedNodesOrToggles.every(item => typeof item === 'string')) {
      const idSet = new Set(selectedNodesOrToggles);
      enabledNodes = DEFAULT_PIPELINE_NODES.filter(n => idSet.has(n.id));
      for (const customId of idSet) {
        if (!DEFAULT_PIPELINE_NODES.some(n => n.id === customId)) {
          enabledNodes.push({ id: customId, label: customId, removable: true, dimensions: [] });
        }
      }
    } else {
      enabledNodes = selectedNodesOrToggles.filter(n => n && typeof n === 'object' && n.enabled !== false);
    }
  } else if (selectedNodesOrToggles && typeof selectedNodesOrToggles === 'object') {
    for (const node of DEFAULT_PIPELINE_NODES) {
      const flag = selectedNodesOrToggles[node.id];
      const isEnabled = flag === undefined
        ? (node.enabled !== undefined ? Boolean(node.enabled) : !node.removable)
        : Boolean(flag);
      if (isEnabled) enabledNodes.push(node);
    }
  } else {
    enabledNodes = [...NON_REMOVABLE_PIPELINE_NODES];
  }

  const enabledIds = new Set(enabledNodes.map(n => n.id));
  const disabledRequiredNodes = NON_REMOVABLE_PIPELINE_NODES
    .filter(req => !enabledIds.has(req.id))
    .map(req => ({ id: req.id, label: req.label }));

  const covered = new Set();
  for (const node of enabledNodes) {
    for (const dim of node.dimensions || []) {
      if (ALL_COMPLETENESS_DIMENSIONS.includes(dim)) {
        covered.add(dim);
      }
    }
  }

  const missingDimensions = ALL_COMPLETENESS_DIMENSIONS.filter(dim => !covered.has(dim));
  const missingDimensionLabels = missingDimensions.map(dim => DIMENSION_LABELS_ZH[dim] || dim);

  const ok = disabledRequiredNodes.length === 0 && missingDimensions.length === 0;
  let message = '环节配置完整，四维覆盖与底线门禁校验通过。';
  if (!ok) {
    const parts = [];
    if (disabledRequiredNodes.length > 0) {
      parts.push(`不可关闭底线环节：${disabledRequiredNodes.map(n => `${n.label} (${n.id})`).join('、')}`);
    }
    if (missingDimensionLabels.length > 0) {
      parts.push(`缺失必要完备维度：${missingDimensionLabels.join('、')}`);
    }
    message = `无法保存自定义环节配置（${parts.join('；')}）。`;
  }

  return {
    ok,
    valid: ok,
    statusCode: ok ? 200 : 400,
    errorCode: ok ? null : RUNTIME_STORE_ERROR_CODES.PIPELINE_ASSEMBLY_INVALID,
    disabledRequiredNodes,
    coveredDimensions: [...covered],
    missingDimensions,
    missingDimensionLabels,
    message,
  };
}

// ─── 四维澄清树校验、反套话、前序摘要级联回滚与全七模块三态进度引擎 ───

const CLARIFY_DIMENSIONS_META = Object.freeze([
  Object.freeze({ id: 'C1', legacyId: 'D1', title: '本体边界（做什么）', legacyTitle: '是什么 / 做什么', description: '工具定位、输入输出与业务目标' }),
  Object.freeze({ id: 'C2', legacyId: 'D2', title: '输入事实（依据来源）', legacyTitle: '依据来源', description: '制度文件、代码依据或人工拍板出处' }),
  Object.freeze({ id: 'C3', legacyId: 'D3', title: '成功判据（价值效用）', legacyTitle: '价值效用', description: '受益对象、省工范围与业务效用' }),
  Object.freeze({ id: 'C4', legacyId: 'D4', title: '执行方法与红线（做法与验收）', legacyTitle: '做法与错例验收', description: '关键分支步骤、例外处置与错例拦截验收' }),
]);

const CLARIFY_DIM_TO_CANONICAL = Object.freeze({
  C1: 'C1', D1: 'C1', c1: 'C1', d1: 'C1',
  C2: 'C2', D2: 'C2', c2: 'C2', d2: 'C2',
  C3: 'C3', D3: 'C3', c3: 'C3', d3: 'C3',
  C4: 'C4', D4: 'C4', c4: 'C4', d4: 'C4',
});

const CLARIFY_CANONICAL_TO_LEGACY = Object.freeze({
  C1: 'D1',
  C2: 'D2',
  C3: 'D3',
  C4: 'D4',
});

function normalizeClarifyDimId(rawId, fallback = null) {
  const s = String(rawId ?? '').trim();
  return CLARIFY_DIM_TO_CANONICAL[s] || fallback;
}

const SCAFFOLD_ONLY_BASENAMES = new Set([
  'package.json',
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'tsconfig.json',
  'jsconfig.json',
  '.gitignore',
  '.npmrc',
  '.projenrc.js',
  'eslint.config.js',
  'eslint.config.mjs',
  'vitest.config.js',
  'vitest.config.mjs',
]);

const CLARIFY_FILLER_PHRASES = new Set([
  '无',
  '暂无',
  '待定',
  '待补',
  '待补充',
  'tbd',
  'todo',
  '好的',
  '好',
  '同上',
  '略',
  '收到',
  '确认',
  '无异议',
  '没问题',
  '随便',
  'ok',
  'yes',
  'none',
  'na',
  'null',
]);

const CLARIFY_STOP_WORDS_RE = /(?:是什么|做什么|怎么做|我要|我想|做一个|用来|工具|实现|通过|完成|确保|保持|进行|处理|的|了|和|与|及|在|按|把)/g;

const STATE_SYMBOLS = Object.freeze({
  completed: '✓',
  proposed: '◐',
  rework: '◉',
  pending: '○',
});

function countEffectiveClarifyChars(text) {
  let s = String(text ?? '');
  s = s.replace(/\[(?:已脱敏凭据|REDACTED_KEY|已脱敏数值|已涂黑|敏感字段已脱敏|已脱敏字段)\]/g, '');
  s = s.replace(/[\s\p{P}\p{S}]+/gu, '');
  return s.length;
}

function isFillerStatement(text) {
  const clean = String(text ?? '')
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .toLowerCase();
  if (!clean) return true;
  if (CLARIFY_FILLER_PHRASES.has(clean)) return true;
  return false;
}

function normalizeSemanticTautologyText(text) {
  let s = String(text ?? '').toLowerCase();
  s = s.replace(/\[(?:已脱敏凭据|REDACTED_KEY|已脱敏数值|已涂黑|敏感字段已脱敏|已脱敏字段)\]/g, '');
  s = s.replace(CLARIFY_STOP_WORDS_RE, '');
  s = s.replace(/[\s\p{P}\p{S}]+/gu, '');
  return s;
}

function computeCharBigramOverlap(a, b) {
  if (!a || !b || a.length < 4 || b.length < 4) return 0;
  const toBigrams = str => {
    const set = new Set();
    for (let i = 0; i < str.length - 1; i += 1) {
      set.add(str.slice(i, i + 2));
    }
    return set;
  };
  const setA = toBigrams(a);
  const setB = toBigrams(b);
  let shared = 0;
  for (const bg of setA) {
    if (setB.has(bg)) shared += 1;
  }
  return shared / Math.min(setA.size, setB.size);
}

function isD4RestatingD1(d4Conclusion, d1Title, d1Conclusion) {
  const normD4 = normalizeSemanticTautologyText(d4Conclusion);
  const normD1Conc = normalizeSemanticTautologyText(d1Conclusion);
  const normD1Title = normalizeSemanticTautologyText(d1Title);
  if (!normD4) return false;
  if (normD1Conc.length >= 5) {
    if (normD4 === normD1Conc || normD4.includes(normD1Conc) || normD1Conc.includes(normD4)) {
      return true;
    }
    if (computeCharBigramOverlap(normD4, normD1Conc) >= 0.8) {
      return true;
    }
  }
  if (normD1Title.length >= 5) {
    if (normD4 === normD1Title || normD4.includes(normD1Title)) {
      return true;
    }
  }
  return false;
}

function isExistingRealNonSymlinkFileInRepoSync(repoRoot, rawFilePath) {
  if (!repoRoot || !rawFilePath) return { valid: false, reason: 'missing_repo_or_path', relPath: null };
  const trimmed = String(rawFilePath).trim();
  if (!trimmed || trimmed.includes('\0')) return { valid: false, reason: 'invalid_path', relPath: null };
  let repoReal;
  try {
    repoReal = realpathSync(resolve(String(repoRoot)));
  } catch {
    return { valid: false, reason: 'repo_missing', relPath: null };
  }

  let candidateAbs;
  if (isAbsolute(trimmed)) {
    candidateAbs = resolve(trimmed);
  } else {
    const cleanRel = normalizePosixSlashes(trimmed).replace(/^\.\//, '');
    if (!cleanRel || cleanRel.split('/').includes('..')) {
      return { valid: false, reason: 'path_escape', relPath: null };
    }
    candidateAbs = resolve(repoReal, cleanRel);
  }

  const normBase = repoReal === '/' ? '/' : `${repoReal}/`;
  const normTarget = normalizePosixSlashes(candidateAbs);
  const normBasePosix = normalizePosixSlashes(normBase);
  if (normTarget !== normalizePosixSlashes(repoReal) && !normTarget.startsWith(normBasePosix)) {
    return { valid: false, reason: 'path_escape', relPath: null };
  }

  const rel = normalizePosixSlashes(relative(repoReal, candidateAbs));
  const segs = rel.split('/').filter(Boolean);
  if (segs.length === 0 || segs.includes('..')) {
    return { valid: false, reason: 'path_escape', relPath: null };
  }

  let cursor = repoReal;
  for (const seg of segs) {
    cursor = join(cursor, seg);
    let st;
    try {
      st = lstatSync(cursor);
    } catch {
      return { valid: false, reason: 'file_not_found', relPath: rel };
    }
    if (st.isSymbolicLink()) {
      return { valid: false, reason: 'symlink_forbidden', relPath: rel };
    }
  }

  try {
    const leafSt = lstatSync(candidateAbs);
    if (!leafSt.isFile()) {
      return { valid: false, reason: 'not_a_file', relPath: rel };
    }
    const leafReal = realpathSync(candidateAbs);
    const leafRealPosix = normalizePosixSlashes(leafReal);
    if (leafRealPosix !== normalizePosixSlashes(repoReal) && !leafRealPosix.startsWith(normBasePosix)) {
      return { valid: false, reason: 'path_escape', relPath: rel };
    }
  } catch {
    return { valid: false, reason: 'file_not_found', relPath: rel };
  }

  const baseLower = basename(rel).toLowerCase();
  const isScaffoldOnly = SCAFFOLD_ONLY_BASENAMES.has(baseLower)
    || /^tsconfig\..+\.json$/i.test(baseLower)
    || /^\.(?:eslintrc|prettierrc).*/i.test(baseLower);

  return {
    valid: true,
    isScaffoldOnly,
    relPath: rel,
  };
}

function normalizeClarifyEvidence(rawEvidence, { repoRoot = null, extraSecrets = [] } = {}) {
  const mask = val => maskSensitiveLiterals(String(val ?? ''), { extraSecrets });
  const items = Array.isArray(rawEvidence) ? rawEvidence : (rawEvidence !== undefined && rawEvidence !== null ? [rawEvidence] : []);
  const filePaths = [];
  const textParts = [];
  const cleanedEntries = [];

  for (const entry of items) {
    if (typeof entry === 'string') {
      const m = mask(entry).trim();
      if (m) {
        textParts.push(m);
        cleanedEntries.push(m);
      }
    } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const nextObj = {};
      if (typeof entry.filePath === 'string' && entry.filePath.trim()) {
        const fp = mask(entry.filePath).trim();
        filePaths.push(fp);
        nextObj.filePath = fp;
      }
      if (Array.isArray(entry.files)) {
        nextObj.files = entry.files.map(f => {
          const fp = mask(f).trim();
          if (fp) filePaths.push(fp);
          return fp;
        }).filter(Boolean);
      }
      const txt = mask(entry.summary || entry.text || entry.quote || entry.statement || entry.excerpt || '').trim();
      if (txt) {
        textParts.push(txt);
        nextObj.summary = txt;
      }
      if (Object.keys(nextObj).length > 0) cleanedEntries.push(nextObj);
    }
  }

  const fileCheckErrors = [];
  let hasValidNonScaffoldFile = false;
  let hasAnyValidFile = false;

  for (const fp of filePaths) {
    const check = isExistingRealNonSymlinkFileInRepoSync(repoRoot, fp);
    if (!check.valid) {
      fileCheckErrors.push({ filePath: fp, reason: check.reason });
    } else {
      hasAnyValidFile = true;
      if (!check.isScaffoldOnly) {
        hasValidNonScaffoldFile = true;
      }
    }
  }

  const combinedText = textParts.join(' ').trim();
  const effectiveTextChars = countEffectiveClarifyChars(combinedText);
  const textValid = Boolean(combinedText && !isFillerStatement(combinedText) && effectiveTextChars >= 12);

  let valid = false;
  let invalidReason = null;
  if (filePaths.length > 0) {
    if (fileCheckErrors.length > 0) {
      invalidReason = `evidence_file_${fileCheckErrors[0].reason}`;
    } else if (!hasValidNonScaffoldFile && !textValid) {
      invalidReason = 'scaffold_metadata_only_rejected';
    } else if (hasAnyValidFile && (hasValidNonScaffoldFile || textValid)) {
      valid = true;
    } else {
      invalidReason = 'insufficient_evidence';
    }
  } else if (textValid) {
    valid = true;
  } else {
    invalidReason = combinedText ? 'insufficient_or_filler_evidence' : 'missing_evidence';
  }

  const digest = `sha256:${createHash('sha256').update(JSON.stringify({ filePaths, combinedText })).digest('hex').slice(0, 24)}`;
  return {
    valid,
    invalidReason,
    filePaths,
    text: combinedText,
    entries: cleanedEntries,
    normalized: items.length === 1 && !Array.isArray(rawEvidence) ? (cleanedEntries[0] ?? '') : cleanedEntries,
    digest,
  };
}

function digestClarifyPayload(payload) {
  return `sha256:${createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 24)}`;
}

export const CLARIFY_CANONICAL_DIM_IDS = Object.freeze(['C1', 'C2', 'C3', 'C4']);

/**
 * 纯函数校验并归一化双层四维澄清草稿（原生 C1..C4 + 向后兼容 D1..D4 + subQuestions + proposed 中间态）：
 * 1. 强校验 confirmed===true + >=8 有效字符结论 + 真实仓内非脚手架文件或 >=12 有效字符依据；
 * 2. 支持 proposed 中间态（模型提议，未经人类 confirmed 不可晋升为 completed）；
 * 3. C4/D4 反套话拦截：归一化文本严禁同义复述或包含 C1/D1 标题/结论；
 * 4. 前序摘要级联回滚：C1/D1 变更翻红 C2/C3，C1/C2/C3 任一变更或翻红均立即将曾完成 C4 及关联子问题翻为 'rework' (◉)。
 */
export function validateAndNormalizeClarifyDraft(
  rawDraft = {},
  { repoRoot = null, extraSecrets = [], preferCanonicalIds = false } = {},
) {
  const draft = rawDraft && typeof rawDraft === 'object' && !Array.isArray(rawDraft) ? rawDraft : {};
  const mask = val => maskSensitiveLiterals(String(val ?? ''), { extraSecrets });

  const rawDimsInput = draft.dimensions && typeof draft.dimensions === 'object'
    ? draft.dimensions
    : draft;

  let hasCanonicalKeys = false;
  let hasLegacyDKeys = false;
  if (Array.isArray(rawDimsInput)) {
    for (const item of rawDimsInput) {
      const idStr = String(item?.id ?? '').trim().toUpperCase();
      if (/^C[1-4]$/.test(idStr)) hasCanonicalKeys = true;
      if (/^D[1-4]$/.test(idStr)) hasLegacyDKeys = true;
    }
  } else if (rawDimsInput && typeof rawDimsInput === 'object') {
    for (const k of Object.keys(rawDimsInput)) {
      const ku = k.toUpperCase();
      if (/^C[1-4]$/.test(ku)) hasCanonicalKeys = true;
      if (/^D[1-4]$/.test(ku)) hasLegacyDKeys = true;
    }
  }
  const useLegacyOutputKeys = !preferCanonicalIds && hasLegacyDKeys && !hasCanonicalKeys;
  const outputKeyFor = canonicalId => (useLegacyOutputKeys ? CLARIFY_CANONICAL_TO_LEGACY[canonicalId] : canonicalId);

  const everCanonicalSet = new Set();
  const everSubSet = new Set();
  for (const rawEver of Array.isArray(draft.everCompletedDimIds) ? draft.everCompletedDimIds : []) {
    const s = String(rawEver ?? '').trim();
    const mapped = normalizeClarifyDimId(s);
    if (mapped) everCanonicalSet.add(mapped);
    else if (s) everSubSet.add(s);
  }
  const rawReconfirm = typeof draft.reconfirmDimId === 'string' ? draft.reconfirmDimId.trim() : null;
  const reconfirmCanonicalId = rawReconfirm ? normalizeClarifyDimId(rawReconfirm) : null;

  const pickRawDim = meta => {
    if (Array.isArray(rawDimsInput)) {
      return (
        rawDimsInput.find(item => item && normalizeClarifyDimId(item.id) === meta.id)
        || {}
      );
    }
    const direct =
      rawDimsInput?.[meta.id]
      || rawDimsInput?.[meta.id.toLowerCase()]
      || rawDimsInput?.[meta.legacyId]
      || rawDimsInput?.[meta.legacyId.toLowerCase()];
    return direct && typeof direct === 'object' ? direct : {};
  };

  const preNormalized = {};
  for (const meta of CLARIFY_DIMENSIONS_META) {
    const rawDim = pickRawDim(meta);
    if (rawDim.status === 'completed' || rawDim.everCompleted === true) {
      everCanonicalSet.add(meta.id);
    }
    const defaultTitle = useLegacyOutputKeys ? meta.legacyTitle : meta.title;
    const titleMasked = mask(rawDim.title || defaultTitle).trim();
    const conclusionMasked = mask(rawDim.conclusion || rawDim.confirmedConclusion || '').trim();
    const conclusionEffectiveChars = countEffectiveClarifyChars(conclusionMasked);
    const conclusionValid = Boolean(
      conclusionMasked
      && !isFillerStatement(conclusionMasked)
      && conclusionEffectiveChars >= 8,
    );
    const evidenceInfo = normalizeClarifyEvidence(
      rawDim.evidence !== undefined ? rawDim.evidence : rawDim.evidenceOrCriteria,
      { repoRoot, extraSecrets },
    );

    preNormalized[meta.id] = {
      meta,
      raw: rawDim,
      title: titleMasked,
      confirmed: rawDim.confirmed === true,
      proposedFlag: rawDim.status === 'proposed' || rawDim.proposed === true || rawDim.source === 'model_proposal',
      conclusion: conclusionMasked,
      conclusionEffectiveChars,
      conclusionValid,
      evidenceInfo,
      reconfirm: rawDim.reconfirm === true || reconfirmCanonicalId === meta.id,
      lockedUserEdits: rawDim.lockedUserEdits && typeof rawDim.lockedUserEdits === 'object' && !Array.isArray(rawDim.lockedUserEdits)
        ? rawDim.lockedUserEdits
        : undefined,
    };
  }

  const c1 = preNormalized.C1;
  const c1Digest = digestClarifyPayload({
    title: c1.title,
    conclusion: c1.conclusion,
    evidenceDigest: c1.evidenceInfo.digest,
  });

  const canonicalDims = {};
  const normalizedDims = {};
  const validationErrors = [];

  const finalizeDim = (canonicalId, upstreamCheck = { stale: false, reason: null }) => {
    const p = preNormalized[canonicalId];
    const outId = outputKeyFor(canonicalId);
    const reasons = [];
    if (!p.confirmed) reasons.push('unconfirmed');
    if (!p.conclusionValid) reasons.push('conclusion_too_short_or_filler');
    if (!p.evidenceInfo.valid) reasons.push(p.evidenceInfo.invalidReason || 'invalid_evidence');

    const isC4Tautology = canonicalId === 'C4' && p.conclusionValid && isD4RestatingD1(p.conclusion, c1.title, c1.conclusion);
    if (isC4Tautology) {
      reasons.push('d4_tautology_restates_d1');
    }

    const structurallyValid = reasons.length === 0;
    const wasEverCompleted = everCanonicalSet.has(canonicalId);
    const proposalEvidenceAcceptable = p.evidenceInfo.valid || (p.evidenceInfo.filePaths.length === 0);
    const canBeProposed = Boolean(
      !p.confirmed
      && p.proposedFlag
      && p.conclusionValid
      && !isC4Tautology
      && proposalEvidenceAcceptable,
    );

    let status;
    let reworkReason = null;
    if (upstreamCheck.stale && wasEverCompleted && !p.reconfirm) {
      status = 'rework';
      reworkReason = upstreamCheck.reason;
    } else if (structurallyValid && (!upstreamCheck.stale || p.reconfirm)) {
      status = 'completed';
      everCanonicalSet.add(canonicalId);
    } else if (wasEverCompleted) {
      status = 'rework';
      reworkReason = upstreamCheck.stale
        ? upstreamCheck.reason
        : `未满足完成条件（${reasons.join('、')}）`;
    } else if (canBeProposed) {
      status = 'proposed';
    } else {
      status = 'pending';
    }

    if (reasons.length > 0 || upstreamCheck.stale) {
      validationErrors.push({
        dimId: outId,
        canonicalDimId: canonicalId,
        reasons: upstreamCheck.stale ? [...reasons, 'upstream_changed'] : reasons,
      });
    }

    const prevBasedOnFirst = typeof p.raw.basedOnC1Digest === 'string'
      ? p.raw.basedOnC1Digest
      : (typeof p.raw.basedOnD1Digest === 'string' ? p.raw.basedOnD1Digest : null);
    const nextBasedOnFirst = (canonicalId === 'C2' || canonicalId === 'C3')
      ? (status === 'completed' ? c1Digest : prevBasedOnFirst)
      : undefined;

    const dimRecord = {
      id: outId,
      canonicalId,
      legacyId: p.meta.legacyId,
      title: p.title,
      label: useLegacyOutputKeys ? p.meta.legacyTitle : p.meta.title,
      description: p.meta.description,
      status,
      symbol: STATE_SYMBOLS[status],
      confirmed: status === 'completed',
      proposed: status === 'proposed',
      conclusion: p.conclusion,
      evidence: p.evidenceInfo.normalized,
      evidenceValid: p.evidenceInfo.valid,
      evidenceDigest: p.evidenceInfo.digest,
      ...(nextBasedOnFirst !== undefined ? { basedOnD1Digest: nextBasedOnFirst, basedOnC1Digest: nextBasedOnFirst } : {}),
      ...(reworkReason ? { reworkReason } : {}),
      ...(p.lockedUserEdits ? { lockedUserEdits: p.lockedUserEdits } : {}),
    };
    normalizedDims[outId] = dimRecord;
    canonicalDims[canonicalId] = { ...dimRecord, id: canonicalId };
  };

  finalizeDim('C1', { stale: false, reason: null });

  for (const cid of ['C2', 'C3']) {
    const rawDim = preNormalized[cid].raw;
    const prevFirstDigest = typeof rawDim.basedOnC1Digest === 'string'
      ? rawDim.basedOnC1Digest
      : (typeof rawDim.basedOnD1Digest === 'string' ? rawDim.basedOnD1Digest : null);
    const staleByDigest = Boolean(prevFirstDigest && prevFirstDigest !== c1Digest);
    const staleByParentRework = everCanonicalSet.has(cid) && canonicalDims.C1.status === 'rework';
    finalizeDim(cid, {
      stale: staleByDigest || staleByParentRework,
      reason: '前序第 1 维（本体边界 / 是什么）口径已变动，请重新核对本维依据与结论。',
    });
  }

  const upstream123Digest = digestClarifyPayload({
    d1Digest: c1Digest,
    d2: { conclusion: canonicalDims.C2.conclusion, evidenceDigest: canonicalDims.C2.evidenceDigest },
    d3: { conclusion: canonicalDims.C3.conclusion, evidenceDigest: canonicalDims.C3.evidenceDigest },
  });

  const rawC4 = preNormalized.C4.raw;
  const prevUpstreamDigest = typeof rawC4.basedOnUpstreamDigest === 'string' ? rawC4.basedOnUpstreamDigest : null;
  const c4StaleByDigest = Boolean(prevUpstreamDigest && prevUpstreamDigest !== upstream123Digest);
  const c4StaleByUpstreamRework = ['C1', 'C2', 'C3'].some(k => canonicalDims[k].status === 'rework');
  finalizeDim('C4', {
    stale: c4StaleByDigest || c4StaleByUpstreamRework,
    reason: '前序 C1/C2/C3 口径发生改动，C4（执行方法与红线验收）须同步复核。',
  });
  const c4OutKey = outputKeyFor('C4');
  const nextC4Upstream = canonicalDims.C4.status === 'completed'
    ? upstream123Digest
    : (rawC4.basedOnUpstreamDigest ?? null);
  normalizedDims[c4OutKey].basedOnUpstreamDigest = nextC4Upstream;
  canonicalDims.C4.basedOnUpstreamDigest = nextC4Upstream;

  // 动态子问题校验与级联回滚
  const rawSubs = Array.isArray(draft.subQuestions) ? draft.subQuestions : [];
  const normalizedSubQuestions = [];
  for (let idx = 0; idx < rawSubs.length; idx += 1) {
    const sq = rawSubs[idx];
    if (!sq || typeof sq !== 'object') continue;
    const subId = normalizeSliceId(sq.id || `sq-${idx + 1}`);
    const parentCanonicalId = normalizeClarifyDimId(sq.parentDimId, 'C4');
    const parentOutId = outputKeyFor(parentCanonicalId);
    if (sq.status === 'completed' || sq.everCompleted === true) everSubSet.add(subId);

    const sqTitle = mask(sq.question || sq.title || subId).trim();
    const sqConclusion = mask(sq.conclusion || '').trim();
    const sqConcValid = Boolean(sqConclusion && !isFillerStatement(sqConclusion) && countEffectiveClarifyChars(sqConclusion) >= 8);
    const parentNode = canonicalDims[parentCanonicalId];
    const sqEvidence = normalizeClarifyEvidence(
      sq.evidence !== undefined ? sq.evidence : (sq.evidenceOrCriteria ?? parentNode?.evidence),
      { repoRoot, extraSecrets },
    );

    const parentDigest = digestClarifyPayload({
      status: parentNode?.status,
      conclusion: parentNode?.conclusion,
      evidenceDigest: parentNode?.evidenceDigest,
    });
    const prevParentDigest = typeof sq.basedOnParentDigest === 'string' ? sq.basedOnParentDigest : null;
    const sqStale = Boolean(
      (prevParentDigest && prevParentDigest !== parentDigest)
      || parentNode?.status === 'rework',
    );
    const sqReconfirm = sq.reconfirm === true || rawReconfirm === subId;
    const sqStructValid = sq.confirmed === true && sqConcValid && sqEvidence.valid;
    const wasEver = everSubSet.has(subId);

    let sqStatus;
    let sqReason = null;
    if (sqStale && wasEver && !sqReconfirm) {
      sqStatus = 'rework';
      sqReason = `父维 ${parentOutId} 已调整或待复核，子问题需重新确认。`;
    } else if (sqStructValid && (!sqStale || sqReconfirm)) {
      sqStatus = 'completed';
      everSubSet.add(subId);
    } else if (wasEver) {
      sqStatus = 'rework';
      sqReason = '子问题待补充有效结论与依据。';
    } else if (!sq.confirmed && (sq.status === 'proposed' || sq.proposed === true) && sqConcValid) {
      sqStatus = 'proposed';
    } else {
      sqStatus = 'pending';
    }

    normalizedSubQuestions.push({
      id: subId,
      parentDimId: parentOutId,
      parentCanonicalDimId: parentCanonicalId,
      question: sqTitle,
      title: sqTitle,
      status: sqStatus,
      symbol: STATE_SYMBOLS[sqStatus],
      confirmed: sqStatus === 'completed',
      proposed: sqStatus === 'proposed',
      conclusion: sqConclusion,
      evidence: sqEvidence.normalized,
      basedOnParentDigest: sqStatus === 'completed' ? parentDigest : (sq.basedOnParentDigest ?? null),
      ...(sqReason ? { reworkReason: sqReason } : {}),
    });
  }

  const outDimOrder = CLARIFY_CANONICAL_DIM_IDS.map(outputKeyFor);
  const remainingRequiredDims = outDimOrder.filter(id => normalizedDims[id].status !== 'completed').length;
  const openSubQuestionsCount = normalizedSubQuestions.filter(q => q.status !== 'completed').length;
  const confirmedCount = outDimOrder.filter(id => normalizedDims[id].status === 'completed').length;
  const proposedCount = outDimOrder.filter(id => normalizedDims[id].status === 'proposed').length;
  const reworkDimIds = outDimOrder.filter(id => normalizedDims[id].status === 'rework');
  const everCompletedOut = [
    ...[...everCanonicalSet].map(outputKeyFor),
    ...everSubSet,
  ];

  return {
    ok: true,
    dimensionSchema: useLegacyOutputKeys ? 'legacy_d1_d4' : 'canonical_c1_c4',
    dimensions: normalizedDims,
    canonicalDimensions: canonicalDims,
    subQuestions: normalizedSubQuestions,
    everCompletedDimIds: everCompletedOut,
    confirmedCount,
    proposedCount,
    totalRequiredDims: 4,
    remainingRequiredDims,
    openSubQuestionsCount,
    remainingQuestionsCount: remainingRequiredDims + openSubQuestionsCount,
    allConfirmed: remainingRequiredDims === 0 && openSubQuestionsCount === 0,
    reworkDimIds,
    d1Digest: c1Digest,
    c1Digest,
    upstream123Digest,
    validationErrors,
    ...(draft.lockedUserEdits && typeof draft.lockedUserEdits === 'object' && !Array.isArray(draft.lockedUserEdits)
      ? { lockedUserEdits: draft.lockedUserEdits }
      : {}),
  };
}

function makeTreeNode(id, label, status, reason = null, extra = {}) {
  const normStatus = (status === 'completed' || status === 'rework' || status === 'proposed') ? status : 'pending';
  return {
    id,
    label,
    status: normStatus,
    symbol: STATE_SYMBOLS[normStatus],
    ...(reason ? { reason } : {}),
    ...extra,
  };
}

/**
 * 确定性全七模块三态进度树与三真值门禁推导纯函数：
 * 输出 { liveReleaseBadge, activeTrack, macroStages, subpathTreesByModule, activeSubpathTree, reworkReasons, threeTruthGate }。
 */
export function deriveLifecycleAndSubpathTree({
  repoInfo = null,
  activeModule = 'dialogue',
  uiState = null,
  clarifyDraft = null,
  testStatus = null,
  blindEvalReceipt = null,
  reviewSummary = null,
  requirementsCount = 0,
  currentRelease = null,
  activeDrafts = [],
  envReadiness = null,
  compositeFingerprint = null,
  slicesSummary = null,
  sftTestSummary = null,
  evalVaultCalibrated = false,
  pendingConfirmCount = 0,
  pendingConfirmItems = [],
} = {}) {
  const wizardBySlice = uiState?.wizardBySlice && typeof uiState.wizardBySlice === 'object'
    ? uiState.wizardBySlice
    : {};
  const activeSliceId = normalizeSliceId(
    uiState?.activeWizardSliceId
    || Object.keys(wizardBySlice)[0]
    || Object.keys(currentRelease?.slices || {})[0]
    || 'primary-slice',
  );
  const activeUiSlice = wizardBySlice[activeSliceId] || null;

  const hasActiveDraft = (Array.isArray(activeDrafts) && activeDrafts.length > 0)
    || Boolean(activeUiSlice?.iterationDraft);
  const activeTrack = hasActiveDraft ? 'draft' : 'release';

  const sliceReleasePtr = currentRelease?.slices?.[activeSliceId] || null;
  const liveReleaseId = sliceReleasePtr?.verifiedReleaseId
    || currentRelease?.workspaceReleaseId
    || activeUiSlice?.verifiedReleaseId
    || null;
  const liveVersionLabel = sliceReleasePtr?.versionLabel
    || activeUiSlice?.versionLabel
    || extractVersionLabel(liveReleaseId)
    || (liveReleaseId ? 'v1.0' : null);
  const hasLiveRelease = Boolean(liveReleaseId);

  const liveReleaseBadge = hasLiveRelease
    ? {
        hasLiveRelease: true,
        releaseId: liveReleaseId,
        versionLabel: liveVersionLabel || 'v1.0',
        status: 'completed',
        symbol: STATE_SYMBOLS.completed,
        label: `线上正式版 ${liveVersionLabel || 'v1'}：稳定运行 ${STATE_SYMBOLS.completed}`,
        draftIsolated: hasActiveDraft,
      }
    : {
        hasLiveRelease: false,
        releaseId: null,
        versionLabel: null,
        status: 'pending',
        symbol: STATE_SYMBOLS.pending,
        label: `尚无已发布正式版 ${STATE_SYMBOLS.pending}`,
        draftIsolated: false,
      };

  // 真值 1：零未决审阅驳回、零未闭环批注、零未关闭 #RET 退回单
  const changesRequestedCount = Number(
    reviewSummary?.changesRequestedCount
    ?? reviewSummary?.changesRequested
    ?? reviewSummary?.counts?.changes_requested
    ?? 0,
  );
  const unresolvedAnnotationsCount = Number(
    reviewSummary?.unresolvedAnnotationsCount
    ?? reviewSummary?.unresolvedCount
    ?? reviewSummary?.annotationsUnresolved
    ?? 0,
  );
  const uiOpenRet = Array.isArray(uiState?.returnSamples)
    ? uiState.returnSamples.filter(item => item && !item.resolved).length
    : (uiState?.returnedSampleTodo && !uiState.returnedSampleTodo.resolved ? 1 : 0);
  const openReturnedSampleCount = Number(
    reviewSummary?.openReturnedSampleCount !== undefined
      ? Math.max(Number(reviewSummary.openReturnedSampleCount) || 0, uiOpenRet)
      : uiOpenRet,
  );
  const effectivePendingConfirmCount = Math.max(
    Number(pendingConfirmCount) || 0,
    Array.isArray(pendingConfirmItems)
      ? pendingConfirmItems.filter(item => item && item.status === 'pending_confirm').length
      : 0,
  );
  const truth1ReviewAndReturnsOk = (
    changesRequestedCount === 0
    && unresolvedAnnotationsCount === 0
    && openReturnedSampleCount === 0
    && effectivePendingConfirmCount === 0
  );

  // 真值 2：最近完整测试收据合法且复合指纹严格一致（零收据新仓严禁判净）
  const effectiveCompositeFp = compositeFingerprint
    || testStatus?.currentCompositeFingerprint
    || testStatus?.currentFingerprint
    || null;
  const lastReceiptFp = testStatus?.lastReceiptFingerprint
    ?? testStatus?.lastPassedReceipt?.compositeFingerprint
    ?? testStatus?.lastPassedReceipt?.sourceFingerprint
    ?? null;
  const hasValidPassReceipt = Boolean(testStatus?.hasValidPassReceipt === true);
  const dirtySinceLastPass = testStatus?.dirtySinceLastPass !== undefined
    ? Boolean(testStatus.dirtySinceLastPass)
    : true;
  const testFpMatch = effectiveCompositeFp
    ? (lastReceiptFp === effectiveCompositeFp)
    : Boolean(lastReceiptFp);
  const truth2TestsOk = Boolean(hasValidPassReceipt && dirtySinceLastPass === false && testFpMatch);

  // 真值 3：纯文档豁免或盲测收据全命中且复合指纹一致
  const isPureDocsExempt = Boolean(
    repoInfo?.isPureDocsExempt === true
    || blindEvalReceipt?.isPureDocsExempt === true,
  );
  const blindEvalFp = (typeof blindEvalReceipt?.compositeFingerprint === 'string' && blindEvalReceipt.compositeFingerprint.trim())
    ? blindEvalReceipt.compositeFingerprint.trim()
    : null;
  const blindEvalFpMatch = effectiveCompositeFp
    ? (blindEvalFp === effectiveCompositeFp)
    : Boolean(blindEvalFp && blindEvalReceipt?.passed === true);
  const truth3BlindEvalOk = Boolean(
    isPureDocsExempt
    || (blindEvalReceipt?.passed === true && blindEvalFpMatch),
  );

  const threeTruthPassed = Boolean(truth1ReviewAndReturnsOk && truth2TestsOk && truth3BlindEvalOk);

  const reworkReasons = [];
  if (changesRequestedCount > 0) {
    reworkReasons.push(`有 ${changesRequestedCount} 项审阅结论标记为「需修改」`);
  }
  if (unresolvedAnnotationsCount > 0) {
    reworkReasons.push(`有 ${unresolvedAnnotationsCount} 条审阅批注尚未解决`);
  }
  if (openReturnedSampleCount > 0) {
    reworkReasons.push(`有 ${openReturnedSampleCount} 张已导入 #RET 同事退回单待修正`);
  }
  if (effectivePendingConfirmCount > 0) {
    reworkReasons.push(`有 ${effectivePendingConfirmCount} 项智能体修订处于待确认（pending_confirm），须先确认采纳或放弃修订后方可发布`);
  }
  if (!truth2TestsOk) {
    if (!hasValidPassReceipt) {
      reworkReasons.push('尚无有效的全套/冒烟测试通过收据（单文件试跑不可代替全套门禁）');
    } else if (dirtySinceLastPass || !testFpMatch) {
      reworkReasons.push('代码、规则或台账在最近一次测试通过后又有变动，需重跑冒烟/全套测试');
    }
  }
  if (!truth3BlindEvalOk) {
    if (blindEvalReceipt && blindEvalReceipt.passed === false) {
      reworkReasons.push('无小抄盲测尚未全部命中或得分退步');
    } else if (blindEvalReceipt && !blindEvalFpMatch) {
      reworkReasons.push('代码或题库变更后盲测收据已失效，需重新执行无小抄盲测');
    } else {
      reworkReasons.push('尚未完成无小抄盲测核验（非纯文档项目不可跳过）');
    }
  }

  const everCompletedIds = new Set(
    activeTrack === 'draft'
      ? (Array.isArray(activeUiSlice?.iterationDraft?.everCompletedNodeIds)
          ? activeUiSlice.iterationDraft.everCompletedNodeIds
          : [])
      : (Array.isArray(activeUiSlice?.everCompletedNodeIds)
          ? activeUiSlice.everCompletedNodeIds
          : (Array.isArray(uiState?.everCompletedNodeIds) ? uiState.everCompletedNodeIds : [])),
  );

  const clarifyNormalized = clarifyDraft
    ? (clarifyDraft.dimensions && clarifyDraft.remainingQuestionsCount !== undefined
        ? clarifyDraft
        : validateAndNormalizeClarifyDraft(clarifyDraft, { repoRoot: repoInfo?.realPath || repoInfo?.path || null }))
    : null;
  if (clarifyNormalized?.reworkDimIds?.length > 0) {
    reworkReasons.unshift(`澄清维度 ${clarifyNormalized.reworkDimIds.join('、')} 因前序变更待重新确认`);
  }

  // 1. 阶段一：clarify（构想澄清）
  let clarifyStatus;
  if (clarifyNormalized) {
    if (clarifyNormalized.reworkDimIds.length > 0) clarifyStatus = 'rework';
    else if (clarifyNormalized.allConfirmed) clarifyStatus = 'completed';
    else if (everCompletedIds.has('clarify')) clarifyStatus = 'rework';
    else clarifyStatus = 'pending';
  } else if (everCompletedIds.has('clarify') || hasLiveRelease || requirementsCount > 0) {
    clarifyStatus = 'completed';
  } else {
    clarifyStatus = 'pending';
  }

  const lockDriftCount = Number(repoInfo?.lockDrift ?? repoInfo?.lockIssuesCount ?? 0);
  const hasLockDrift = lockDriftCount > 0;
  const totalReviewCount = Number(reviewSummary?.total ?? 0);
  const reviewedCount = Number(
    reviewSummary?.reviewed
    ?? (Number(reviewSummary?.approvedCount || 0)
      + Number(reviewSummary?.changesRequestedCount || 0)
      + Number(reviewSummary?.reviewingCount || 0)
      + Number(reviewSummary?.deferredCount || 0)),
  );
  const zeroReviewed = totalReviewCount > 0 && reviewedCount === 0;

  const explicitNodeCount = Array.isArray(repoInfo?.nodes)
    ? repoInfo.nodes.length
    : (repoInfo?.nodesCount !== undefined && repoInfo?.nodesCount !== null && Number.isFinite(Number(repoInfo.nodesCount))
      ? Number(repoInfo.nodesCount)
      : (repoInfo?.nodeCount !== undefined && repoInfo?.nodeCount !== null && Number.isFinite(Number(repoInfo.nodeCount))
        ? Number(repoInfo.nodeCount)
        : null));
  const hasGraphArtifacts = explicitNodeCount !== null
    ? explicitNodeCount > 0
    : (requirementsCount > 0
      || Number(repoInfo?.storyCount || 0) > 0
      || Number(repoInfo?.specCount || 0) > 0
      || Number(repoInfo?.allocatedCount || 0) > 0
      || Number(repoInfo?.decomposedCount || 0) > 0);
  const hasPopulatedGraph = Boolean(repoInfo?.hasArtifactGraph && hasGraphArtifacts);

  // 2. 阶段二：design（制品与规则设计）
  let designStatus;
  if (changesRequestedCount > 0 || unresolvedAnnotationsCount > 0 || openReturnedSampleCount > 0) {
    designStatus = (everCompletedIds.has('design') || requirementsCount > 0 || hasLiveRelease)
      ? 'rework'
      : 'pending';
  } else if (hasLockDrift) {
    designStatus = (repoInfo?.hasVersionLock || everCompletedIds.has('design') || requirementsCount > 0 || hasPopulatedGraph)
      ? 'rework'
      : 'pending';
  } else if (requirementsCount > 0 || hasPopulatedGraph) {
    const pendingReviewOnly = Boolean(
      reviewSummary
      && Number(reviewSummary.approvedCount || 0) === 0
      && (Number(reviewSummary.pendingCount || 0) > 0 || zeroReviewed)
      && !hasLiveRelease,
    );
    designStatus = pendingReviewOnly ? 'pending' : 'completed';
  } else if (everCompletedIds.has('design')) {
    designStatus = 'rework';
  } else {
    designStatus = 'pending';
  }

  // 3. 阶段三：build（开发与试做）
  const hasBuildArtifacts = Boolean(
    repoInfo?.hasSkillFiles
    || repoInfo?.hasSrcFiles
    || hasLiveRelease
    || hasActiveDraft
    || testStatus?.hasRun
    || testStatus?.hasValidPassReceipt,
  );
  let buildStatus;
  if (openReturnedSampleCount > 0 && (everCompletedIds.has('build') || hasBuildArtifacts)) {
    buildStatus = 'rework';
  } else if (changesRequestedCount > 0 && everCompletedIds.has('build')) {
    buildStatus = 'rework';
  } else if (hasLockDrift) {
    buildStatus = (repoInfo?.hasVersionLock || everCompletedIds.has('build') || hasBuildArtifacts)
      ? 'rework'
      : 'pending';
  } else if (hasBuildArtifacts) {
    buildStatus = 'completed';
  } else if (everCompletedIds.has('build')) {
    buildStatus = 'rework';
  } else {
    buildStatus = 'pending';
  }
  if (buildStatus === 'completed' && designStatus === 'pending' && !hasLiveRelease) {
    buildStatus = 'pending';
  }

  // 4. 阶段四：verify（测试与盲测核验）— 受三真值门禁严格约束
  let verifyStatus;
  const hadPriorVerification = Boolean(
    everCompletedIds.has('verify')
    || testStatus?.lastPassedReceipt
    || blindEvalReceipt
    || openReturnedSampleCount > 0,
  );
  if (threeTruthPassed) {
    verifyStatus = 'completed';
  } else if (hadPriorVerification || (changesRequestedCount > 0 && hasBuildArtifacts)) {
    verifyStatus = 'rework';
  } else {
    verifyStatus = 'pending';
  }

  // 5. 阶段五：release（发布与日常运行）
  let releaseStatus;
  if (activeTrack === 'draft') {
    releaseStatus = (everCompletedIds.has('release') || openReturnedSampleCount > 0 || !threeTruthPassed && hadPriorVerification)
      ? 'rework'
      : 'pending';
  } else if (hasLiveRelease) {
    releaseStatus = threeTruthPassed ? 'completed' : 'rework';
  } else if (everCompletedIds.has('release') || openReturnedSampleCount > 0) {
    releaseStatus = 'rework';
  } else {
    releaseStatus = 'pending';
  }

  const designReworkReason = (changesRequestedCount > 0 || unresolvedAnnotationsCount > 0 || openReturnedSampleCount > 0)
    ? '存在未解决审阅驳回或退回'
    : (hasLockDrift ? '版本锁漂移，待刷新' : null);
  const buildReworkReason = (openReturnedSampleCount > 0 || changesRequestedCount > 0)
    ? '存在退回重修单据或规则驳回'
    : (hasLockDrift ? '版本锁漂移，待刷新' : null);

  const macroStages = [
    makeTreeNode('clarify', '① 构想与对话', clarifyStatus, clarifyStatus === 'rework' ? '待重确认澄清维度' : null),
    makeTreeNode('design', '② 方案设计', designStatus, designStatus === 'rework' ? designReworkReason : null),
    makeTreeNode('build', '③ 开发与任务', buildStatus, buildStatus === 'rework' ? buildReworkReason : null),
    makeTreeNode('verify', '④ 测试与盲测', verifyStatus, verifyStatus === 'rework' ? reworkReasons[0] || '需重跑测试与盲测' : null),
    makeTreeNode('release', '⑤ 试用与发布', releaseStatus, releaseStatus === 'rework' ? reworkReasons[0] || '三真值门禁未满足' : null),
  ];

  // 各模块微观子路径树
  const envReadyStatus = envReadiness?.healthy === true
    ? 'completed'
    : (envReadiness?.degraded === true || envReadiness?.needsRecheck ? 'rework' : 'pending');

  const dimSubNodes = clarifyNormalized
    ? CLARIFY_DIMENSIONS_META.map(meta => {
        const dNode = clarifyNormalized.dimensions?.[meta.id]
          || clarifyNormalized.dimensions?.[meta.legacyId]
          || clarifyNormalized.canonicalDimensions?.[meta.id]
          || { id: meta.id, label: meta.title, status: 'pending', confirmed: false, conclusion: '' };
        const children = (clarifyNormalized.subQuestions || [])
          .filter(sq => sq.parentDimId === meta.id || sq.parentDimId === meta.legacyId || sq.parentCanonicalDimId === meta.id)
          .map(sq => makeTreeNode(sq.id, sq.question, sq.status, sq.reworkReason || null, { parentDimId: dNode.id }));
        return makeTreeNode(dNode.id, dNode.label, dNode.status, dNode.reworkReason || null, {
          confirmed: dNode.confirmed,
          proposed: dNode.status === 'proposed',
          conclusion: dNode.conclusion,
          children,
        });
      })
    : CLARIFY_DIMENSIONS_META.map(meta => makeTreeNode(meta.id, meta.title, clarifyStatus === 'completed' ? 'completed' : 'pending'));

  const blindCalibStatus = truth3BlindEvalOk
    ? 'completed'
    : (blindEvalReceipt || openReturnedSampleCount > 0 || (testStatus?.dirtySinceLastPass && testStatus?.lastPassedReceipt)
        ? 'rework'
        : (evalVaultCalibrated ? 'completed' : 'pending'));

  const sftReceiptPassed = Boolean(
    sftTestSummary
    && Number(sftTestSummary.passedCount || 0) > 0
    && Number(sftTestSummary.failedCount || 0) === 0
    && ['passed', 'all_required_passed', 'passed_with_explicit_skips'].includes(String(sftTestSummary.overallStatus || '')),
  );
  const sftReceiptLiveClean = Boolean(
    sftReceiptPassed
    && !hasLockDrift
    && !dirtySinceLastPass,
  );

  const sliceNeedsSync = Number(slicesSummary?.needsSyncCount || 0) > 0;
  const sliceIncomplete = Number(slicesSummary?.incompleteCount || 0) > 0;
  const hasSlicesSummary = Boolean(slicesSummary && Number(slicesSummary.total || 0) > 0);
  const reqSliceStatus = (sliceNeedsSync || hasLockDrift)
    ? 'rework'
    : (hasSlicesSummary
      ? (sliceIncomplete ? 'pending' : 'completed')
      : (requirementsCount > 0 && (
          Number(repoInfo?.decomposedCount || 0) > 0
          || Number(repoInfo?.allocatedCount || 0) > 0
          || Number(repoInfo?.storyCount || 0) > 0
          || Number(repoInfo?.specCount || 0) > 0
        )
          ? 'completed'
          : 'pending'));
  const reqSliceReason = sliceNeedsSync
    ? `${slicesSummary.needsSyncCount} 个需求切片待同步`
    : (hasLockDrift ? '版本锁漂移，待刷新' : null);

  const subpathTreesByModule = {
    dialogue: {
      moduleId: 'dialogue',
      title: '本页核对：构想与边界',
      remainingQuestionsCount: clarifyNormalized ? clarifyNormalized.remainingQuestionsCount : (clarifyStatus === 'completed' ? 0 : 4),
      nodes: [
        makeTreeNode('env_readiness', '执行引擎与凭据连通', envReadyStatus, envReadyStatus === 'rework' ? '模型鉴权或连通性待重检' : null),
        ...dimSubNodes,
      ],
    },
    requirements: {
      moduleId: 'requirements',
      title: '本页核对：需求与审阅',
      nodes: [
        makeTreeNode('req_intake_dedup', '需求清单与查重', requirementsCount > 0 ? 'completed' : 'pending'),
        makeTreeNode(
          'req_slice_split',
          '拆分进度与变更影响',
          reqSliceStatus,
          reqSliceReason,
        ),
        makeTreeNode(
          'req_review_mark',
          '逐篇阅读与批注审阅',
          changesRequestedCount > 0 || unresolvedAnnotationsCount > 0 || openReturnedSampleCount > 0
            ? 'rework'
            : (!zeroReviewed && requirementsCount > 0 && truth1ReviewAndReturnsOk && designStatus === 'completed' ? 'completed' : 'pending'),
          !truth1ReviewAndReturnsOk ? '存在未解决批注或需修改项' : null,
        ),
      ],
    },
    graph: {
      moduleId: 'graph',
      title: '本页核对：图谱与对齐',
      nodes: [
        makeTreeNode('graph_topology', '依赖拓扑连通检查', hasPopulatedGraph ? (changesRequestedCount > 0 ? 'rework' : 'completed') : 'pending'),
        makeTreeNode('graph_archify', '结构视图核对', hasPopulatedGraph && truth1ReviewAndReturnsOk ? 'completed' : (changesRequestedCount > 0 && hasPopulatedGraph ? 'rework' : 'pending')),
        makeTreeNode(
          'graph_version_lock',
          '跨仓版本锁对齐核对',
          repoInfo?.hasVersionLock
            ? ((hasLockDrift || (dirtySinceLastPass && testStatus?.lastPassedReceipt)) ? 'rework' : 'completed')
            : (hasLockDrift ? 'rework' : 'pending'),
          hasLockDrift
            ? '版本锁漂移，待刷新'
            : (dirtySinceLastPass && repoInfo?.hasVersionLock ? '工作区改动后待重新刷新校验' : null),
        ),
      ],
    },
    tests: {
      moduleId: 'tests',
      title: '本页核对：测试与盲测',
      nodes: [
        makeTreeNode(
          'tests_suite_run',
          '冒烟 / 全套脚本试跑',
          truth2TestsOk || sftReceiptLiveClean
            ? 'completed'
            : (testStatus?.lastPassedReceipt || testStatus?.latestReceipt ? 'rework' : 'pending'),
          !(truth2TestsOk || sftReceiptLiveClean) && (testStatus?.lastPassedReceipt || testStatus?.latestReceipt) ? '全套测试收据过期或失败' : null,
        ),
        makeTreeNode(
          'blind_eval_calibrate',
          '人工盲测定标核验',
          blindCalibStatus,
          blindCalibStatus === 'rework' ? '规则改动或盲测失败需重测' : null,
        ),
        makeTreeNode(
          'tests_blind_sandbox',
          '最小样例与盲测沙箱校验',
          truth3BlindEvalOk ? 'completed' : (blindCalibStatus === 'rework' ? 'rework' : 'pending'),
          blindCalibStatus === 'rework' ? '盲测未通过或指纹已漂移' : null,
        ),
        makeTreeNode(
          'tests_dirty_zero',
          '改动后重跑验证清零',
          (truth2TestsOk && truth3BlindEvalOk) || (sftReceiptLiveClean && blindCalibStatus !== 'rework')
            ? 'completed'
            : (hadPriorVerification || testStatus?.hasRun ? 'rework' : 'pending'),
          !(truth2TestsOk && truth3BlindEvalOk) && hadPriorVerification ? '存在未消除脏改或未过盲测' : null,
        ),
      ],
    },
    orchestration: {
      moduleId: 'orchestration',
      title: '本页核对：开发与会话',
      nodes: [
        makeTreeNode('orch_spec_split', '执行任务拆分定位', (repoInfo?.hasSpecs || requirementsCount > 0) ? 'completed' : 'pending'),
        makeTreeNode('orch_session_bind', '会话与执行节点绑定', activeUiSlice?.sessionId ? 'completed' : 'pending'),
        makeTreeNode(
          'orch_orphan_recover',
          '未完成的任务',
          activeUiSlice?.runStatus === 'interrupted' || activeUiSlice?.runStatus === 'error'
            ? 'rework'
            : (activeUiSlice?.runStatus === 'completed' || truth2TestsOk ? 'completed' : 'pending'),
        ),
      ],
    },
    release: {
      moduleId: 'release',
      title: '本页核对：试用与发布',
      nodes: [
        makeTreeNode(
          'release_live_verify',
          hasLiveRelease ? `线上正式版 ${liveVersionLabel || 'v1'} 核验` : '首次正式发布定版',
          hasLiveRelease ? (activeTrack === 'draft' || threeTruthPassed ? 'completed' : 'rework') : 'pending',
          hasLiveRelease && activeTrack === 'release' && !threeTruthPassed ? reworkReasons[0] || '线上版存在退回或脏改' : null,
        ),
        makeTreeNode(
          'release_draft_track',
          hasActiveDraft ? `草稿演进 (${activeUiSlice?.iterationDraft?.nextVersionLabel || 'v2'})` : '隔离草稿双轨预检',
          hasActiveDraft
            ? (threeTruthPassed ? 'completed' : (hadPriorVerification ? 'rework' : 'pending'))
            : (hasLiveRelease ? 'completed' : 'pending'),
        ),
        makeTreeNode(
          'release_pack_export',
          '发布晋升与多宿主激活门禁',
          threeTruthPassed && hasLiveRelease
            ? 'completed'
            : ((openReturnedSampleCount > 0 || (!threeTruthPassed && (hasLiveRelease || hadPriorVerification))) ? 'rework' : 'pending'),
          !threeTruthPassed && (hasLiveRelease || hadPriorVerification) ? '三真值门禁尚未全部满足' : null,
        ),
      ],
    },
    lifecycle: {
      moduleId: 'lifecycle',
      title: '本页核对：多仓协同与基线',
      nodes: [
        makeTreeNode(
          'lifecycle_baseline_align',
          '多仓基线依赖对齐',
          Boolean(repoInfo?.ownsLifecycleMatrix) && hasPopulatedGraph && truth1ReviewAndReturnsOk
            ? 'completed'
            : (changesRequestedCount > 0 ? 'rework' : 'pending'),
        ),
        makeTreeNode(
          'lifecycle_risk_zero',
          '跨仓风险与退回清零',
          Boolean(repoInfo?.ownsLifecycleMatrix) && threeTruthPassed
            ? 'completed'
            : (Boolean(repoInfo?.ownsLifecycleMatrix) && (hadPriorVerification || openReturnedSampleCount > 0 || changesRequestedCount > 0) ? 'rework' : 'pending'),
        ),
      ],
    },
  };

  const validActiveModule = Object.hasOwn(subpathTreesByModule, activeModule) ? activeModule : 'dialogue';

  return {
    liveReleaseBadge,
    activeTrack,
    activeSliceId,
    currentCompositeFingerprint: effectiveCompositeFp,
    macroStages,
    subpathTreesByModule,
    activeSubpathTree: subpathTreesByModule[validActiveModule],
    reworkReasons,
    threeTruthGate: {
      passed: threeTruthPassed,
      canRelease: threeTruthPassed,
      canRecoverFromRework: threeTruthPassed,
      truth1ReviewAndReturnsOk,
      truth2TestsOk,
      truth3BlindEvalOk,
      pendingConfirmCount: effectivePendingConfirmCount,
      isPureDocsExempt,
      details: {
        changesRequestedCount,
        unresolvedAnnotationsCount,
        openReturnedSampleCount,
        pendingConfirmCount: effectivePendingConfirmCount,
        hasValidPassReceipt,
        dirtySinceLastPass,
        lastReceiptFingerprint: lastReceiptFp,
        expectedCompositeFingerprint: effectiveCompositeFp,
        blindEvalPassed: Boolean(blindEvalReceipt?.passed === true),
        blindEvalFingerprint: blindEvalFp,
      },
    },
  };
}

// ─── L4 独立澄清态（clarify-state.json）、grill-me 尾块解析、pending-confirm.json 与多条 #RET 队列 ───

export const CLARIFY_STATE_SCHEMA_VERSION = 1;
export const PENDING_CONFIRM_SCHEMA_VERSION = 1;

function createEmptyClarifyStateStore(rootDigest = '') {
  return {
    schemaVersion: CLARIFY_STATE_SCHEMA_VERSION,
    rootDigest: String(rootDigest || ''),
    updatedAt: null,
    slices: {},
  };
}

function createEmptyClarifySliceRecord(sliceId = 'default') {
  return {
    sliceId: normalizeSliceId(sliceId || 'default'),
    version: 0,
    clarify: null,
    nextQuestion: null,
    quickOptions: [],
    lockedUserEdits: {},
    migratedFromSessionId: null,
    updatedAt: null,
  };
}

/**
 * 读取 L4 独立澄清状态文件（runtime/<rootDigest>/clarify-state.json）。
 */
export async function readClarifyState({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'default',
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const filePath = await assertSafePathWithinBase(layout.safeBaseBoundary, layout.clarifyStateFile);
  const normSlice = normalizeSliceId(sliceId || 'default');
  let store = createEmptyClarifyStateStore(layout.rootDigest);
  let exists = false;
  try {
    const st = await lstat(filePath);
    if (st.isSymbolicLink()) {
      throw makeStoreError(RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN, 'clarify-state.json 严禁为符号链接。', 400);
    }
    const parsed = JSON.parse(await readFile(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      store = {
        schemaVersion: CLARIFY_STATE_SCHEMA_VERSION,
        rootDigest: String(parsed.rootDigest || layout.rootDigest),
        updatedAt: parsed.updatedAt || null,
        slices: parsed.slices && typeof parsed.slices === 'object' && !Array.isArray(parsed.slices)
          ? parsed.slices
          : {},
      };
      exists = true;
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  const rawEntry = store.slices?.[normSlice];
  const state = rawEntry && typeof rawEntry === 'object'
    ? {
        ...createEmptyClarifySliceRecord(normSlice),
        ...rawEntry,
        sliceId: normSlice,
        version: Math.max(0, Number.parseInt(rawEntry.version ?? 0, 10) || 0),
        quickOptions: Array.isArray(rawEntry.quickOptions) ? rawEntry.quickOptions.map(String).slice(0, 8) : [],
        lockedUserEdits: rawEntry.lockedUserEdits && typeof rawEntry.lockedUserEdits === 'object' && !Array.isArray(rawEntry.lockedUserEdits)
          ? rawEntry.lockedUserEdits
          : {},
      }
    : createEmptyClarifySliceRecord(normSlice);
  return {
    ok: true,
    exists,
    initialized: Boolean(exists && (state.version > 0 || state.clarify !== null)),
    filePath,
    layout,
    store,
    sliceId: normSlice,
    version: state.version,
    state,
    clarify: state.clarify || null,
  };
}

/**
 * 校验并原子写入 L4 独立澄清状态文件（按 sliceId 单份持久化，带单调 version）。
 */
export async function writeClarifyState({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'default',
  clarifyDraft = null,
  nextQuestion = undefined,
  quickOptions = undefined,
  lockedUserEdits = undefined,
  expectedVersion = undefined,
  migratedFromSessionId = undefined,
  extraSecrets = [],
  preferCanonicalIds = true,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  return await enqueueForRoot(layout.rootDigest, async () => {
    await ensureStudioRuntimeDirs(layout);
    const current = await readClarifyState({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir, sliceId });
    const normSlice = current.sliceId;
    const prev = current.state;

    if (expectedVersion !== undefined && expectedVersion !== null) {
      const exp = Number(expectedVersion);
      if (!Number.isInteger(exp) || exp !== prev.version) {
        throw makeStoreError(
          'CLARIFY_VERSION_CONFLICT',
          `澄清态版本冲突（期望 version=${String(expectedVersion)}，当前 version=${prev.version}）。`,
          409,
          { currentVersion: prev.version, expectedVersion },
        );
      }
    }

    let nextClarify = prev.clarify;
    if (clarifyDraft === null) {
      nextClarify = null;
    } else if (clarifyDraft && typeof clarifyDraft === 'object' && !Array.isArray(clarifyDraft)) {
      const prevClarify = prev.clarify && typeof prev.clarify === 'object' ? prev.clarify : null;
      const draftInput = { ...clarifyDraft };
      if (prevClarify) {
        if (!Array.isArray(draftInput.everCompletedDimIds) && Array.isArray(prevClarify.everCompletedDimIds)) {
          draftInput.everCompletedDimIds = prevClarify.everCompletedDimIds;
        }
        const rawDims = draftInput.dimensions && typeof draftInput.dimensions === 'object' && !Array.isArray(draftInput.dimensions)
          ? { ...draftInput.dimensions }
          : null;
        if (rawDims) {
          for (const [cid, lid] of [['C2', 'D2'], ['C3', 'D3']]) {
            const key = rawDims[cid] ? cid : (rawDims[lid] ? lid : null);
            const prevDim = prevClarify.canonicalDimensions?.[cid] || prevClarify.dimensions?.[cid] || prevClarify.dimensions?.[lid];
            const prevDigest = prevDim?.basedOnC1Digest || prevDim?.basedOnD1Digest;
            if (key && rawDims[key] && typeof rawDims[key] === 'object' && rawDims[key].basedOnC1Digest === undefined && rawDims[key].basedOnD1Digest === undefined && prevDigest) {
              rawDims[key] = { ...rawDims[key], basedOnC1Digest: prevDigest, basedOnD1Digest: prevDigest };
            }
          }
          const c4Key = rawDims.C4 ? 'C4' : (rawDims.D4 ? 'D4' : null);
          const prevC4 = prevClarify.canonicalDimensions?.C4 || prevClarify.dimensions?.C4 || prevClarify.dimensions?.D4;
          if (c4Key && rawDims[c4Key] && typeof rawDims[c4Key] === 'object' && rawDims[c4Key].basedOnUpstreamDigest === undefined && prevC4?.basedOnUpstreamDigest) {
            rawDims[c4Key] = { ...rawDims[c4Key], basedOnUpstreamDigest: prevC4.basedOnUpstreamDigest };
          }
          draftInput.dimensions = rawDims;
        }
      }
      nextClarify = validateAndNormalizeClarifyDraft(draftInput, {
        repoRoot: layout.rootReal,
        extraSecrets,
        preferCanonicalIds,
      });
    }

    const mask = val => maskSensitiveLiterals(String(val ?? ''), { extraSecrets });
    const nowIso = new Date().toISOString();
    const nextVersion = prev.version + 1;
    const nextSliceState = {
      sliceId: normSlice,
      version: nextVersion,
      clarify: nextClarify,
      nextQuestion: nextQuestion !== undefined
        ? (nextQuestion ? mask(nextQuestion).trim().slice(0, 600) : null)
        : prev.nextQuestion,
      quickOptions: quickOptions !== undefined
        ? (Array.isArray(quickOptions) ? quickOptions.map(q => mask(q).trim().slice(0, 120)).filter(Boolean).slice(0, 8) : [])
        : prev.quickOptions,
      lockedUserEdits: lockedUserEdits !== undefined && lockedUserEdits && typeof lockedUserEdits === 'object' && !Array.isArray(lockedUserEdits)
        ? stripSensitiveFieldsDeep(lockedUserEdits)
        : prev.lockedUserEdits,
      migratedFromSessionId: migratedFromSessionId !== undefined
        ? (migratedFromSessionId ? String(migratedFromSessionId).slice(0, 120) : null)
        : prev.migratedFromSessionId,
      updatedAt: nowIso,
    };

    const nextStore = {
      ...current.store,
      schemaVersion: CLARIFY_STATE_SCHEMA_VERSION,
      rootDigest: layout.rootDigest,
      updatedAt: nowIso,
      slices: {
        ...(current.store.slices || {}),
        [normSlice]: nextSliceState,
      },
    };

    await writeAtomicWithFsync(current.filePath, `${JSON.stringify(nextStore, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });

    return {
      ok: true,
      sliceId: normSlice,
      version: nextVersion,
      state: nextSliceState,
      clarify: nextClarify,
      filePath: current.filePath,
    };
  }, { rootReal: layout.rootReal, owner: 'clarify-state:write' });
}

/**
 * 放弃当前切片的四维澄清态（仅清空 clarify-state.json 对应切片，不触碰任何会话 turns/messages）。
 */
export async function abandonClarifyState({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'default',
} = {}) {
  const res = await writeClarifyState({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    sliceId,
    clarifyDraft: null,
    nextQuestion: null,
    quickOptions: [],
    lockedUserEdits: {},
  });
  return {
    ok: true,
    abandoned: true,
    sliceId: res.sliceId,
    version: res.version,
    state: res.state,
    clarify: null,
    clarifyTreeDraft: null,
  };
}

/**
 * 一次性幂等迁移旧会话文件中的 clarifyTreeDraft 至 L4 clarify-state.json：
 * 仅当 clarify-state.json 对应切片尚未初始化且 legacyDraft 非空时写入，绝不覆盖已有 L4 澄清态。
 */
export async function migrateLegacySessionClarifyDraftOnce({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sessionId = null,
  legacyDraft = null,
  sliceId = 'default',
  extraSecrets = [],
} = {}) {
  if (!legacyDraft || typeof legacyDraft !== 'object' || Array.isArray(legacyDraft)) {
    return { ok: true, migrated: false, reason: 'empty_legacy_draft' };
  }
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  return await enqueueForRoot(layout.rootDigest, async () => {
    const current = await readClarifyState({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir, sliceId });
    if (current.initialized) {
      return {
        ok: true,
        migrated: false,
        reason: 'already_initialized',
        version: current.version,
        clarify: current.clarify,
      };
    }
    const written = await writeClarifyState({
      workspaceRoot: layout.rootReal,
      homeDir,
      runtimeBaseDir,
      sliceId,
      clarifyDraft: legacyDraft,
      migratedFromSessionId: sessionId || 'legacy-session',
      extraSecrets,
      preferCanonicalIds: false,
    });
    return {
      ok: true,
      migrated: true,
      version: written.version,
      clarify: written.clarify,
      migratedFromSessionId: sessionId || 'legacy-session',
    };
  }, { rootReal: layout.rootReal, owner: 'clarify-state:migrate' });
}

const GRILL_ME_TAIL_FENCE_RE = /```studio-tail[ \t]*\r?\n([\s\S]*?)```/gi;
const FORBIDDEN_MODEL_SIGNOFF_KEYS = Object.freeze([
  'confirmed',
  'readyForSignoff',
  'ready_for_signoff',
  'allConfirmed',
  'reconfirm',
]);

/**
 * 解析 grill-me 动态追问输出末尾的哨兵围栏 ```studio-tail JSON 块：
 * 1. 仅读取最后一次出现的 ```studio-tail 围栏，避免误解析正文中举例的前序块；
 * 2. 强制剥离并忽略模型输出的 confirmed / readyForSignoff / allConfirmed（签字权独占归属人类）；
 * 3. 解析失败时返回 { ok: false, fallbackPlainText: true }，不抛异常、不污染状态。
 */
export function parseGrillMeTailBlock(text) {
  const raw = String(text ?? '');
  if (!raw.trim()) {
    return { ok: false, fallbackPlainText: true, reason: 'empty_text', tailBlock: null, ignoredForbiddenFields: [] };
  }
  const matches = [];
  GRILL_ME_TAIL_FENCE_RE.lastIndex = 0;
  let m;
  while ((m = GRILL_ME_TAIL_FENCE_RE.exec(raw)) !== null) {
    matches.push(m[1]);
  }
  if (matches.length === 0) {
    return { ok: false, fallbackPlainText: true, reason: 'no_studio_tail_fence', tailBlock: null, ignoredForbiddenFields: [] };
  }
  const lastRawJson = String(matches[matches.length - 1] ?? '').trim();
  let parsed;
  try {
    parsed = JSON.parse(lastRawJson);
  } catch {
    return { ok: false, fallbackPlainText: true, reason: 'invalid_json', tailBlock: null, ignoredForbiddenFields: [] };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, fallbackPlainText: true, reason: 'not_an_object', tailBlock: null, ignoredForbiddenFields: [] };
  }

  const ignoredForbiddenFields = [];
  for (const key of FORBIDDEN_MODEL_SIGNOFF_KEYS) {
    if (Object.hasOwn(parsed, key)) {
      ignoredForbiddenFields.push(key);
    }
  }

  const rawBaseVersion = parsed.baseVersion;
  const baseVersion = (rawBaseVersion === null || rawBaseVersion === undefined)
    ? null
    : (Number.isInteger(Number(rawBaseVersion)) ? Number(rawBaseVersion) : null);

  const proposals = [];
  if (Array.isArray(parsed.proposals)) {
    for (const rawProp of parsed.proposals) {
      if (!rawProp || typeof rawProp !== 'object' || Array.isArray(rawProp)) continue;
      for (const key of FORBIDDEN_MODEL_SIGNOFF_KEYS) {
        if (Object.hasOwn(rawProp, key) && !ignoredForbiddenFields.includes(`proposal.${key}`)) {
          ignoredForbiddenFields.push(`proposal.${key}`);
        }
      }
      if (rawProp.status === 'completed' && !ignoredForbiddenFields.includes('proposal.status=completed')) {
        ignoredForbiddenFields.push('proposal.status=completed');
      }
      const dimId = normalizeClarifyDimId(rawProp.dimId ?? rawProp.id);
      if (!dimId) continue;
      const conclusion = typeof rawProp.conclusion === 'string' ? rawProp.conclusion.trim().slice(0, 1200) : '';
      const title = typeof rawProp.title === 'string' ? rawProp.title.trim().slice(0, 160) : undefined;
      const evidence = Array.isArray(rawProp.evidence)
        ? rawProp.evidence.slice(0, 12)
        : (rawProp.evidence !== undefined && rawProp.evidence !== null ? [rawProp.evidence] : []);
      proposals.push({
        dimId,
        ...(title ? { title } : {}),
        conclusion,
        evidence,
      });
    }
  }

  const nextQuestion = typeof parsed.nextQuestion === 'string' && parsed.nextQuestion.trim()
    ? parsed.nextQuestion.trim().slice(0, 600)
    : null;
  const quickOptions = Array.isArray(parsed.quickOptions)
    ? parsed.quickOptions.map(x => String(x ?? '').trim().slice(0, 120)).filter(Boolean).slice(0, 8)
    : [];

  return {
    ok: true,
    fallbackPlainText: false,
    matchedFenceCount: matches.length,
    ignoredForbiddenFields,
    tailBlock: {
      baseVersion,
      proposals,
      nextQuestion,
      quickOptions,
    },
  };
}

/**
 * 将解析后的 grill-me 尾块提案安全合入当前澄清态（纯函数）：
 * - baseVersion 过期时直接丢弃（stale: true），绝不写脏；
 * - 强制忽略模型任何 confirmed/readyForSignoff 字段，仅写入 proposed 中间态；
 * - 已由人类 confirmed 的维度不被模型提案覆盖；
 * - 解析失败平滑降级纯文本且保持原状态不变。
 */
export function applyGrillMeProposals({
  currentState = null,
  tailBlock = null,
  repoRoot = null,
  extraSecrets = [],
} = {}) {
  let resolvedParsed;
  if (typeof tailBlock === 'string') {
    resolvedParsed = parseGrillMeTailBlock(tailBlock);
  } else if (tailBlock && typeof tailBlock === 'object' && Object.hasOwn(tailBlock, 'ok') && Object.hasOwn(tailBlock, 'tailBlock')) {
    resolvedParsed = tailBlock;
  } else if (tailBlock && typeof tailBlock === 'object' && !Array.isArray(tailBlock)) {
    // 直接传入对象形态时也执行同口径禁用字段剥离
    const reParsed = parseGrillMeTailBlock(`\`\`\`studio-tail\n${JSON.stringify(tailBlock)}\n\`\`\``);
    resolvedParsed = reParsed;
  } else {
    resolvedParsed = { ok: false, fallbackPlainText: true, reason: 'missing_tail_block', tailBlock: null, ignoredForbiddenFields: [] };
  }

  const baseState = currentState && typeof currentState === 'object'
    ? currentState
    : createEmptyClarifySliceRecord('default');
  const currentVersion = Math.max(0, Number.parseInt(baseState.version ?? 0, 10) || 0);

  if (!resolvedParsed.ok || !resolvedParsed.tailBlock) {
    return {
      ok: false,
      applied: false,
      stale: false,
      fallbackPlainText: true,
      reason: resolvedParsed.reason || 'parse_failed',
      version: currentVersion,
      state: baseState,
      clarify: baseState.clarify || null,
      ignoredForbiddenFields: resolvedParsed.ignoredForbiddenFields || [],
    };
  }

  const tb = resolvedParsed.tailBlock;
  if (tb.baseVersion !== null && tb.baseVersion !== undefined && tb.baseVersion !== currentVersion) {
    return {
      ok: false,
      applied: false,
      stale: true,
      fallbackPlainText: false,
      reason: 'stale_base_version',
      baseVersion: tb.baseVersion,
      currentVersion,
      version: currentVersion,
      state: baseState,
      clarify: baseState.clarify || null,
      ignoredForbiddenFields: resolvedParsed.ignoredForbiddenFields || [],
    };
  }

  const existingClarify = baseState.clarify && typeof baseState.clarify === 'object'
    ? baseState.clarify
    : null;
  const nextDims = {};
  for (const meta of CLARIFY_DIMENSIONS_META) {
    const prevDim = existingClarify?.canonicalDimensions?.[meta.id]
      || existingClarify?.dimensions?.[meta.id]
      || existingClarify?.dimensions?.[meta.legacyId]
      || {};
    nextDims[meta.id] = { ...prevDim, id: meta.id };
  }

  for (const prop of tb.proposals || []) {
    const dimId = normalizeClarifyDimId(prop.dimId);
    if (!dimId) continue;
    const prevDim = nextDims[dimId] || {};
    // 已由人类签字确认的维度不被模型自动覆盖
    if (prevDim.status === 'completed' && prevDim.confirmed === true) {
      continue;
    }
    nextDims[dimId] = {
      ...prevDim,
      id: dimId,
      ...(prop.title ? { title: prop.title } : {}),
      conclusion: prop.conclusion || prevDim.conclusion || '',
      evidence: prop.evidence && prop.evidence.length > 0 ? prop.evidence : (prevDim.evidence ?? []),
      confirmed: false,
      proposed: true,
      status: 'proposed',
      source: 'model_proposal',
    };
  }

  const validatedClarify = validateAndNormalizeClarifyDraft(
    {
      dimensions: nextDims,
      subQuestions: Array.isArray(existingClarify?.subQuestions) ? existingClarify.subQuestions : [],
      everCompletedDimIds: Array.isArray(existingClarify?.everCompletedDimIds) ? existingClarify.everCompletedDimIds : [],
      lockedUserEdits: baseState.lockedUserEdits || existingClarify?.lockedUserEdits || {},
    },
    { repoRoot, extraSecrets, preferCanonicalIds: true },
  );

  const nextVersion = currentVersion + 1;
  const nextState = {
    ...baseState,
    version: nextVersion,
    clarify: validatedClarify,
    nextQuestion: tb.nextQuestion !== null ? tb.nextQuestion : (baseState.nextQuestion ?? null),
    quickOptions: tb.quickOptions.length > 0 ? tb.quickOptions : (baseState.quickOptions || []),
    updatedAt: new Date().toISOString(),
  };

  return {
    ok: true,
    applied: true,
    stale: false,
    fallbackPlainText: false,
    version: nextVersion,
    clarify: validatedClarify,
    state: nextState,
    nextQuestion: nextState.nextQuestion,
    quickOptions: nextState.quickOptions,
    ignoredForbiddenFields: resolvedParsed.ignoredForbiddenFields || [],
  };
}

// ─── L4 pending-confirm.json 治理态持久化 ───

function createEmptyPendingConfirmStore(rootDigest = '') {
  return {
    schemaVersion: PENDING_CONFIRM_SCHEMA_VERSION,
    rootDigest: String(rootDigest || ''),
    updatedAt: null,
    items: [],
  };
}

export async function readPendingConfirmStore({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const filePath = await assertSafePathWithinBase(layout.safeBaseBoundary, layout.pendingConfirmFile);
  let store = createEmptyPendingConfirmStore(layout.rootDigest);
  let exists = false;
  try {
    const st = await lstat(filePath);
    if (st.isSymbolicLink()) {
      throw makeStoreError(RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN, 'pending-confirm.json 严禁为符号链接。', 400);
    }
    const parsed = JSON.parse(await readFile(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      store = {
        schemaVersion: PENDING_CONFIRM_SCHEMA_VERSION,
        rootDigest: String(parsed.rootDigest || layout.rootDigest),
        updatedAt: parsed.updatedAt || null,
        items: Array.isArray(parsed.items) ? parsed.items : [],
      };
      exists = true;
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  const pendingItems = store.items.filter(item => item && item.status === 'pending_confirm');
  return {
    ok: true,
    exists,
    filePath,
    layout,
    store,
    items: store.items,
    pendingItems,
    pendingConfirmCount: pendingItems.length,
  };
}

export async function recordPendingConfirmForTxn({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  txn = null,
  anchorUid = null,
  reviewTargets = [],
  parentTxnId = null,
} = {}) {
  if (!txn || !txn.txnId) {
    return { ok: false, recorded: false, reason: 'missing_txn' };
  }
  const changedPaths = Array.isArray(txn.changes)
    ? [...new Set(txn.changes.map(c => c?.relPath).filter(Boolean))]
    : [];
  if (changedPaths.length === 0 || txn.status === 'discarded') {
    const cur = await readPendingConfirmStore({ workspaceRoot, homeDir, runtimeBaseDir });
    return { ok: true, recorded: false, reason: 'no_changes', pendingConfirmCount: cur.pendingConfirmCount };
  }
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  return await enqueueForRoot(layout.rootDigest, async () => {
    await ensureStudioRuntimeDirs(layout);
    const cur = await readPendingConfirmStore({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir });
    const nowIso = new Date().toISOString();
    const entry = {
      txnId: String(txn.txnId),
      sessionId: txn.sessionId ? String(txn.sessionId) : null,
      turnId: txn.turnId ? String(txn.turnId) : null,
      parentTxnId: parentTxnId ? String(parentTxnId) : null,
      owner: String(txn.owner || 'agent'),
      anchorUid: anchorUid ? String(anchorUid) : null,
      reviewTargets: Array.isArray(reviewTargets) ? [...new Set(reviewTargets.map(String).filter(Boolean))] : [],
      paths: changedPaths,
      remainingPaths: [...changedPaths],
      status: 'pending_confirm',
      createdAt: txn.completedAt || nowIso,
      updatedAt: nowIso,
      confirmedAt: null,
      clearedAt: null,
    };
    const nextItems = cur.store.items.filter(item => item && item.txnId !== entry.txnId);
    nextItems.push(entry);
    const nextStore = {
      schemaVersion: PENDING_CONFIRM_SCHEMA_VERSION,
      rootDigest: layout.rootDigest,
      updatedAt: nowIso,
      items: nextItems,
    };
    await writeAtomicWithFsync(cur.filePath, `${JSON.stringify(nextStore, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });
    const pendingItems = nextItems.filter(i => i.status === 'pending_confirm');
    return {
      ok: true,
      recorded: true,
      item: entry,
      pendingItems,
      pendingConfirmCount: pendingItems.length,
    };
  }, { rootReal: layout.rootReal, owner: 'pending-confirm:record' });
}

export async function confirmPendingTransaction({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  txnId,
  paths = null,
} = {}) {
  const cleanTxnId = String(txnId ?? '').trim();
  if (!cleanTxnId) {
    throw makeStoreError('INVALID_TXN_ID', '缺少待确认事务编号 txnId。', 400);
  }
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  return await enqueueForRoot(layout.rootDigest, async () => {
    await ensureStudioRuntimeDirs(layout);
    const cur = await readPendingConfirmStore({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir });
    const nowIso = new Date().toISOString();
    const pathSet = Array.isArray(paths) && paths.length > 0 ? new Set(paths.map(String)) : null;
    let found = false;
    let matchedItem = null;
    const nextItems = cur.store.items.map(item => {
      if (!item || item.txnId !== cleanTxnId) return item;
      found = true;
      if (pathSet && Array.isArray(item.remainingPaths)) {
        const left = item.remainingPaths.filter(p => !pathSet.has(p));
        if (left.length > 0) {
          matchedItem = { ...item, remainingPaths: left, updatedAt: nowIso };
          return matchedItem;
        }
      }
      matchedItem = {
        ...item,
        remainingPaths: [],
        status: 'confirmed',
        confirmedAt: nowIso,
        updatedAt: nowIso,
      };
      return matchedItem;
    });
    const nextStore = {
      schemaVersion: PENDING_CONFIRM_SCHEMA_VERSION,
      rootDigest: layout.rootDigest,
      updatedAt: nowIso,
      items: nextItems,
    };
    await writeAtomicWithFsync(cur.filePath, `${JSON.stringify(nextStore, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });
    const pendingItems = nextItems.filter(i => i && i.status === 'pending_confirm');
    return {
      ok: true,
      found,
      txnId: cleanTxnId,
      item: matchedItem,
      pendingItems,
      pendingConfirmCount: pendingItems.length,
    };
  }, { rootReal: layout.rootReal, owner: 'pending-confirm:confirm' });
}

export async function clearPendingConfirmForTxn({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  txnId,
  paths = null,
  reason = 'discarded',
} = {}) {
  const cleanTxnId = String(txnId ?? '').trim();
  if (!cleanTxnId) {
    return { ok: true, found: false, txnId: null, pendingConfirmCount: 0 };
  }
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  return await enqueueForRoot(layout.rootDigest, async () => {
    await ensureStudioRuntimeDirs(layout);
    const cur = await readPendingConfirmStore({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir });
    const nowIso = new Date().toISOString();
    const pathSet = Array.isArray(paths) && paths.length > 0 ? new Set(paths.map(String)) : null;
    let found = false;
    let matchedItem = null;
    const nextItems = cur.store.items.map(item => {
      if (!item || item.txnId !== cleanTxnId) return item;
      found = true;
      if (pathSet && Array.isArray(item.remainingPaths)) {
        const left = item.remainingPaths.filter(p => !pathSet.has(p));
        if (left.length > 0) {
          matchedItem = { ...item, remainingPaths: left, updatedAt: nowIso };
          return matchedItem;
        }
      }
      matchedItem = {
        ...item,
        remainingPaths: [],
        status: 'cleared',
        clearReason: String(reason || 'discarded'),
        clearedAt: nowIso,
        updatedAt: nowIso,
      };
      return matchedItem;
    });
    if (found) {
      const nextStore = {
        schemaVersion: PENDING_CONFIRM_SCHEMA_VERSION,
        rootDigest: layout.rootDigest,
        updatedAt: nowIso,
        items: nextItems,
      };
      await writeAtomicWithFsync(cur.filePath, `${JSON.stringify(nextStore, null, 2)}\n`, {
        baseDir: layout.safeBaseBoundary,
      });
    }
    const pendingItems = nextItems.filter(i => i && i.status === 'pending_confirm');
    return {
      ok: true,
      found,
      txnId: cleanTxnId,
      item: matchedItem,
      pendingItems,
      pendingConfirmCount: pendingItems.length,
    };
  }, { rootReal: layout.rootReal, owner: 'pending-confirm:clear' });
}

// ─── L4 多条 #RET 退回样本队列（兼容派生 returnedSampleTodo） ───

export async function listReturnSamples({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  includeResolved = false,
} = {}) {
  const uiCur = await readUiState({ workspaceRoot, homeDir, runtimeBaseDir });
  const allSamples = Array.isArray(uiCur.state?.returnSamples)
    ? uiCur.state.returnSamples
    : (uiCur.state?.returnedSampleTodo ? [uiCur.state.returnedSampleTodo] : []);
  const openItems = allSamples.filter(item => item && !item.resolved);
  const resolvedItems = allSamples.filter(item => item && item.resolved);
  return {
    ok: true,
    returnSamples: (includeResolved ? allSamples : openItems).map(item => ({ ...item })),
    allItems: allSamples.map(item => ({ ...item })),
    openItems: openItems.map(item => ({ ...item })),
    resolvedItems: resolvedItems.map(item => ({ ...item })),
    openCount: openItems.length,
    totalCount: allSamples.length,
    returnedSampleTodo: openItems[0] ? { ...openItems[0] } : null,
  };
}

export async function enqueueReturnSample({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sample = {},
  extraSecrets = [],
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  return await enqueueForRoot(layout.rootDigest, async () => {
    const uiCur = await readUiState({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir });
    const existing = Array.isArray(uiCur.state?.returnSamples)
      ? [...uiCur.state.returnSamples]
      : (uiCur.state?.returnedSampleTodo ? [uiCur.state.returnedSampleTodo] : []);
    const ym = new Date().toISOString().slice(0, 7).replace('-', '');
    const defaultRetId = `#RET-${ym}-${String(existing.length + 1).padStart(2, '0')}`;
    const mask = val => maskSensitiveLiterals(String(val ?? ''), { extraSecrets });
    const incoming = normalizeReturnSampleItem({
      ...sample,
      returnId: mask(sample?.returnId || sample?.receiptId || defaultRetId).trim() || defaultRetId,
      sampleId: mask(sample?.sampleId || sample?.ticketId || sample?.rowId || `SAMPLE-${String(existing.length + 1).padStart(2, '0')}`).trim(),
      summary: mask(sample?.summary || sample?.reason || sample?.note || '同事标记为错判退回待重审').trim(),
      oldCat: sample?.oldCat !== undefined ? mask(sample.oldCat).trim() : undefined,
      targetCat: sample?.targetCat !== undefined ? mask(sample.targetCat).trim() : undefined,
      colleagueNote: mask(sample?.colleagueNote || sample?.note || sample?.reason || '').trim(),
      sourceSliceId: sample?.sourceSliceId || sample?.sliceId || 'primary-slice',
      source: sample?.source === 'feedback_pack' ? 'feedback_pack' : 'local',
      resolved: false,
      returnedAt: sample?.returnedAt || new Date().toISOString(),
    });
    const idx = existing.findIndex(item => item && item.returnId && item.returnId === incoming.returnId);
    if (idx >= 0) existing[idx] = incoming;
    else existing.push(incoming);
    uiCur.state.returnSamples = existing;
    uiCur.state.returnedSampleTodo = existing.find(item => item && !item.resolved) || null;
    const saved = await writeUiState(
      { workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir },
      uiCur.state,
      { extraSecrets },
    );
    const savedQueue = Array.isArray(saved.returnSamples) ? saved.returnSamples : existing;
    const openItems = savedQueue.filter(item => item && !item.resolved);
    return {
      ok: true,
      item: incoming,
      returnSamples: savedQueue,
      openItems,
      openCount: openItems.length,
      returnedSampleTodo: openItems[0] || null,
    };
  }, { rootReal: layout.rootReal, owner: 'return-samples:enqueue' });
}

export async function resolveReturnSample({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  returnId = null,
  action = 'resolve',
  resolveAll = false,
  extraSecrets = [],
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  return await enqueueForRoot(layout.rootDigest, async () => {
    const uiCur = await readUiState({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir });
    const existing = Array.isArray(uiCur.state?.returnSamples)
      ? [...uiCur.state.returnSamples]
      : (uiCur.state?.returnedSampleTodo ? [uiCur.state.returnedSampleTodo] : []);
    const cleanId = returnId ? String(returnId).trim() : null;
    const isWithdraw = action === 'cancel' || action === 'withdraw';
    const nowIso = new Date().toISOString();
    const resolvedIds = [];
    let nextQueue = [];
    for (const item of existing) {
      if (!item) continue;
      const matches = cleanId
        ? (item.returnId === cleanId || item.sampleId === cleanId)
        : (resolveAll || !item.resolved);
      if (matches) {
        if (item.returnId) resolvedIds.push(item.returnId);
        if (!isWithdraw) {
          nextQueue.push({ ...item, resolved: true, resolvedAt: nowIso });
        }
      } else {
        nextQueue.push(item);
      }
    }
    uiCur.state.returnSamples = nextQueue;
    uiCur.state.returnedSampleTodo = nextQueue.find(item => item && !item.resolved) || null;
    const saved = await writeUiState(
      { workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir },
      uiCur.state,
      { extraSecrets },
    );
    const savedQueue = Array.isArray(saved.returnSamples) ? saved.returnSamples : nextQueue;
    const openItems = savedQueue.filter(item => item && !item.resolved);
    return {
      ok: true,
      action,
      resolvedIds,
      returnSamples: savedQueue,
      openItems,
      openCount: openItems.length,
      returnedSampleTodo: openItems[0] || null,
    };
  }, { rootReal: layout.rootReal, owner: 'return-samples:resolve' });
}
