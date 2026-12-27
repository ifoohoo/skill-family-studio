// @requirement REQ-STUDIO-008
// @requirement REQ-STUDIO-009
// @feature STU011
// @feature STU012
// @scenario S-016
// @scenario S-017

import { createHash, randomUUID } from 'node:crypto';
import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  unlink,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import {
  basename,
  dirname,
  join,
  resolve,
} from 'node:path';
import { refreshVersionLock } from 'artifact-graph';
import { defaultWriteLeaseManager } from '../execution-txn-manager/write-lease.mjs';

export const STUDIO_UI_STATE_SCHEMA_VERSION = 2;
export const STUDIO_RELEASE_POINTER_SCHEMA = 'studio-release-pointer@1';
export const STUDIO_SESSION_ENV_KEY = 'SKILL_FAMILY_STUDIO_SESSION';

/**
 * 为 Studio 派生的全部受控子进程注入会话身份标记，配合根目录防绕过护栏精确放行正门写入。
 */
export function buildStudioChildEnv(baseEnv = process.env, extra = {}) {
  return {
    ...(baseEnv && typeof baseEnv === 'object' ? baseEnv : {}),
    ...(extra && typeof extra === 'object' ? extra : {}),
    [STUDIO_SESSION_ENV_KEY]: '1',
  };
}

/**
 * 后端可选测试时钟注入点（仅读取环境变量 STUDIO_TEST_CLOCK_ISO，严禁向浏览器 DOM 注入）。
 */
export function getStudioNowMs(env = process.env) {
  const raw = typeof env?.STUDIO_TEST_CLOCK_ISO === 'string' ? env.STUDIO_TEST_CLOCK_ISO.trim() : '';
  if (raw) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

export function getStudioNowIso(env = process.env) {
  return new Date(getStudioNowMs(env)).toISOString();
}

/**
 * 单一事实源：解析项目运行期模型依赖声明（'none' | 'required'）。
 * 统一用于 server.mjs、runtime-store.mjs 与 stage-pipeline.mjs，杜绝前后端口径分叉。
 */
export function resolveEffectiveRuntimeLlm({
  explicitRuntimeLlm = null,
  uiState = null,
  sliceId = null,
  repoInfo = null,
  hasBlindEvalData = false,
  isPureDocsExempt = false,
} = {}) {
  if (explicitRuntimeLlm === 'none' || explicitRuntimeLlm === 'required') {
    return explicitRuntimeLlm;
  }
  const persistedSlice = sliceId ? uiState?.wizardBySlice?.[sliceId]?.runtimeLlm : null;
  const persisted = persistedSlice || uiState?.runtimeLlm || repoInfo?.runtimeLlm || null;
  if (persisted === 'none' || persisted === 'required') {
    return persisted;
  }
  if (hasBlindEvalData) return 'required';
  if (!repoInfo?.hasSkillFiles && !isPureDocsExempt) return 'none';
  return 'required';
}

export const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
export const SENSITIVE_STATE_KEYS = new Set([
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
export const CANONICAL_HOST_ALIASES = new Map([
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
export const VALID_ACTIVE_SCREENS = new Set(['launcher', 'project']);
export const VALID_DENSITY_MODES = new Set(['guided', 'workbench']);
export const VALID_ENTRY_ROLES = new Set(['author', 'author_preview', 'colleague']);
export const VALID_PREVIEW_ROLES = new Set(['author', 'colleague']);
export const VALID_RIGHT_TABS = new Set(['report', 'grid', 'diff', 'overview']);
export const VALID_RIGHT_PANE_KINDS = new Set(['ag_grid', 'html_preview', 'diff']);
export const VALID_HANDOFF_STATUSES = new Set(['pending_intake', 'incorporated', 'dismissed']);
export const VALID_DENSITY_AUTO_REASONS = new Set([
  'handoff_bundle',
  'complex_data_or_scripts',
  'active_fleet_or_portfolio',
  'default_guided',
  'manual_override',
]);
const RETRYABLE_WIN_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
export const VALID_TRI_VIEWS = new Set(['run', 'wizard', 'overview']);
export const VALID_CONSUMER_MODES = new Set(['editable', 'locked_consumer']);
export const VALID_DEV_TABS = new Set(['workbench', 'lifecycle', 'review', 'graph', 'runtime', 'guide']);
export const VALID_BATCH_STATUSES = new Set(['idle', 'running', 'completed', 'interrupted']);
export const VALID_SLICE_RUN_STATUSES = new Set([
  'idle',
  'running',
  'pausing',
  'paused',
  'interrupted',
  'error',
  'completed',
]);
export const VALID_FOCUS_STEPS = new Set(['chat', 'steps', 'decision', 'verify', 'activate']);
export const VALID_SECURITY_TIERS = new Set(['intranet', 'public', 'unconfigured']);
export const VALID_ARTIFACT_KINDS = new Set([
  'skill_assistant',
  'internal_webapp',
  'process_governance',
  'hybrid_skill_webapp',
]);
export const EXCLUDED_STAGING_SEGMENTS = new Set([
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
  STUDIO_TEST_RUNTIME_ISOLATION_REQUIRED: 'STUDIO_TEST_RUNTIME_ISOLATION_REQUIRED',
});

export function makeStoreError(code, message, statusCode = 400, extra = {}) {
  return Object.assign(new Error(message), { code, statusCode, ...extra });
}

export function sleep(ms) {
  return new Promise(resolveTimer => setTimeout(resolveTimer, ms));
}

export function normalizePosixSlashes(p) {
  return String(p ?? '').replace(/\\/g, '/');
}

export function hasForbiddenKeysDeep(value, seen = new Set()) {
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
  const envRuntimeDir = typeof process.env.SKILL_FAMILY_STUDIO_RUNTIME_DIR === 'string' && process.env.SKILL_FAMILY_STUDIO_RUNTIME_DIR.trim()
    ? process.env.SKILL_FAMILY_STUDIO_RUNTIME_DIR.trim()
    : '';
  const envRuntimeHome = typeof process.env.STUDIO_RUNTIME_HOME === 'string' && process.env.STUDIO_RUNTIME_HOME.trim()
    ? process.env.STUDIO_RUNTIME_HOME.trim()
    : '';
  if (Boolean(process.env.NODE_TEST_CONTEXT) && !runtimeBaseDir && !homeDir && !envRuntimeDir && !envRuntimeHome) {
    throw makeStoreError(
      RUNTIME_STORE_ERROR_CODES.STUDIO_TEST_RUNTIME_ISOLATION_REQUIRED,
      '测试环境（NODE_TEST_CONTEXT）必须显式传入 runtimeBaseDir 或 homeDir，或设置 STUDIO_RUNTIME_HOME / SKILL_FAMILY_STUDIO_RUNTIME_DIR 隔离运行态目录，禁止写入真实用户主目录。',
      500,
    );
  }
  const effectiveRuntimeBaseDir = runtimeBaseDir || envRuntimeDir || null;
  const effectiveHomeInput = homeDir || envRuntimeHome || null;
  const rootReal = await resolveCanonicalWorkspaceRoot(workspaceRoot);
  const rootDigest = computePathDigest(rootReal);
  const effectiveHome = effectiveHomeInput ? resolve(String(effectiveHomeInput)) : homedir();
  const defaultPaths = resolveDefaultStudioPaths({ homeDir: effectiveHome });

  const runtimeBase = effectiveRuntimeBaseDir
    ? resolve(String(effectiveRuntimeBaseDir))
    : defaultPaths.runtimeRootDir;

  // 若显式传入 runtimeBaseDir（或通过环境隔离目录注入），始终以 runtimeBase 为运行态写入安全边界（允许与 homeDir 解耦）
  const safeBaseBoundary = effectiveRuntimeBaseDir ? runtimeBase : defaultPaths.homeDir;

  const runtimeDir = await assertSafePathWithinBase(safeBaseBoundary, join(runtimeBase, rootDigest));
  const credentialsDir = await assertSafePathWithinBase(safeBaseBoundary, join(runtimeBase, 'credentials'));
  const daemonsDir = join(runtimeDir, 'daemons');
  const daemonIndexDir = effectiveRuntimeBaseDir && !effectiveHomeInput
    ? join(runtimeBase, '.daemons-index')
    : defaultPaths.daemonsIndexDir;

  const daemonIndexBoundary = effectiveRuntimeBaseDir && !effectiveHomeInput ? runtimeBase : defaultPaths.homeDir;

  return {
    rootReal,
    rootDigest,
    safeBaseBoundary,
    daemonIndexBoundary,
    prefsDir: effectiveRuntimeBaseDir && !effectiveHomeInput ? runtimeBase : defaultPaths.prefsDir,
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
  const daemonIdxDir = dirname(layout.daemonIndexFile);
  for (const dirPath of dirsToEnsure) {
    const boundary = dirPath === daemonIdxDir
      ? (layout.daemonIndexBoundary || layout.safeBaseBoundary)
      : layout.safeBaseBoundary;
    const safeDir = await assertSafePathWithinBase(boundary, dirPath);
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


export async function readJsonSafeNoSymlink(baseDir, filePath) {
  await assertSafePathWithinBase(baseDir, filePath);
  const raw = await readFile(filePath, 'utf8');
  return JSON.parse(raw);
}

/**
 * 以 O_CREAT | O_EXCL 取得 daemons/<rootDigest>.lock 排他锁；遇活锁返回复用，遇僵尸锁则经 .reclaim.<nonce> 原子抢占清理。
 */
