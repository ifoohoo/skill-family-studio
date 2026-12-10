// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027

import {
  chmod,
  lstat,
  mkdir,
  readdir,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  RUNTIME_STORE_ERROR_CODES,
  assertSafePathWithinBase,
  makeStoreError,
  normalizeSliceId,
  readJsonSafeNoSymlink,
  resolveDefaultStudioPaths,
  writeAtomicWithFsync,
} from './core.mjs';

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
  const safeBaseBoundary = runtimeBaseDir ? runtimeBase : defaultPaths.homeDir;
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
