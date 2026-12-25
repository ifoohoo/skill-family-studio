// @requirement REQ-STUDIO-041
// @spec SPEC-STUDIO-20261225-2
// CHG-V020-04 阶段②官方规程结构化白名单预览、一次性 confirmDigest 签发与防篡改消费模块。

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { VERSION_LOCK_PATH } from 'artifact-graph';
import { ALLOWED_STAGE_ACTIONS, resolveVersionLockRefreshArgs } from './shared.mjs';

const PREVIEW_TTL_MS = 15 * 60 * 1000;
const MAX_PENDING_PREVIEWS = 500;
const pendingPreviewDigests = new Map();

const ALLOWED_PROCEDURE_OPTIONS_KEYS = Object.freeze({
  version_lock_refresh: Object.freeze(['refreshAll', 'removeOrphans']),
});

function makeProcErr(statusCode, code, message) {
  return Object.assign(new Error(message), { statusCode, code });
}

function pruneExpiredPreviews(nowMs = Date.now()) {
  for (const [digest, rec] of pendingPreviewDigests.entries()) {
    if (!rec || nowMs - rec.issuedAtMs > PREVIEW_TTL_MS) {
      pendingPreviewDigests.delete(digest);
    }
  }
  while (pendingPreviewDigests.size > MAX_PENDING_PREVIEWS) {
    const oldest = pendingPreviewDigests.keys().next().value;
    if (oldest) pendingPreviewDigests.delete(oldest);
    else break;
  }
}

/**
 * 严格按白名单校验并规范化官方规程参数，拒绝任意 shell/未声明字段或非布尔类型。
 */
export function validateAndNormalizeProcedureOptions(procedureId, rawOptions = {}) {
  const cleanId = String(procedureId ?? '').trim();
  if (!cleanId || !Object.hasOwn(ALLOWED_STAGE_ACTIONS, cleanId)) {
    throw makeProcErr(400, 'INVALID_PROCEDURE_ID', `不支持的官方规程标识：${cleanId}`);
  }
  const opts = rawOptions === null || rawOptions === undefined ? {} : rawOptions;
  if (typeof opts !== 'object' || Array.isArray(opts)) {
    throw makeProcErr(400, 'INVALID_PROCEDURE_OPTIONS', '规程 options 必须为合法对象。');
  }
  const allowedKeys = ALLOWED_PROCEDURE_OPTIONS_KEYS[cleanId] || [];
  const allowedSet = new Set(allowedKeys);
  for (const key of Object.keys(opts)) {
    if (!allowedSet.has(key)) {
      throw makeProcErr(400, 'INVALID_PROCEDURE_OPTIONS', `规程 ${cleanId} 不允许未在白名单内的参数：${key}`);
    }
  }

  if (cleanId === 'version_lock_refresh') {
    if (Object.hasOwn(opts, 'refreshAll') && typeof opts.refreshAll !== 'boolean') {
      throw makeProcErr(400, 'INVALID_PROCEDURE_OPTIONS', '参数 refreshAll 必须为布尔值。');
    }
    if (Object.hasOwn(opts, 'removeOrphans') && typeof opts.removeOrphans !== 'boolean') {
      throw makeProcErr(400, 'INVALID_PROCEDURE_OPTIONS', '参数 removeOrphans 必须为布尔值。');
    }
    const normalized = {
      refreshAll: opts.refreshAll === true,
      ...(opts.removeOrphans === true ? { removeOrphans: true } : {}),
    };
    return { procedureId: cleanId, options: normalized };
  }

  return { procedureId: cleanId, options: {} };
}

export function computeProcedureConfirmDigest({ repoId, procedureId, options, nonce }) {
  const canonical = JSON.stringify({
    repoId: String(repoId ?? ''),
    procedureId: String(procedureId ?? ''),
    options: options && typeof options === 'object' ? options : {},
    nonce: String(nonce ?? ''),
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * 预览阶段②官方规程并签发覆盖 repoId、procedureId、规范化 options 与一次性 nonce 的 confirmDigest。
 */
export async function issueProcedurePreview({
  repoId,
  repoReal,
  procedureId,
  options = {},
} = {}) {
  const cleanRepoId = String(repoId ?? '').trim();
  if (!cleanRepoId) {
    throw makeProcErr(400, 'REPO_SCOPE_REQUIRED', '规程预览必须指定受管仓库 repoId。');
  }
  const { procedureId: cleanId, options: normalizedOptions } = validateAndNormalizeProcedureOptions(procedureId, options);

  let argv = [];
  let commandPreview = '';
  if (cleanId === 'version_lock_refresh') {
    argv = await resolveVersionLockRefreshArgs(repoReal, {
      lockPath: VERSION_LOCK_PATH,
      rootFlagValue: '.',
      refreshAll: normalizedOptions.refreshAll === true,
      removeOrphans: normalizedOptions.removeOrphans === true,
    });
    commandPreview = `artifact-graph ${argv.join(' ')}`;
  } else {
    commandPreview = ALLOWED_STAGE_ACTIONS[cleanId].title;
  }

  const nonce = randomBytes(16).toString('hex');
  const confirmDigest = computeProcedureConfirmDigest({
    repoId: cleanRepoId,
    procedureId: cleanId,
    options: normalizedOptions,
    nonce,
  });

  pruneExpiredPreviews();
  pendingPreviewDigests.set(confirmDigest, {
    confirmDigest,
    repoId: cleanRepoId,
    procedureId: cleanId,
    options: normalizedOptions,
    nonce,
    issuedAtMs: Date.now(),
    used: false,
  });

  return {
    ok: true,
    repoId: cleanRepoId,
    procedureId: cleanId,
    options: normalizedOptions,
    nonce,
    confirmDigest,
    argv,
    commandPreview,
  };
}

/**
 * 执行前强制校验并一次性消费 confirmDigest（防篡改、防重放、防跨仓复用）。
 */
export function verifyAndConsumeProcedureConfirmDigest({
  repoId,
  procedureId,
  options = {},
  confirmDigest = '',
} = {}) {
  const cleanRepoId = String(repoId ?? '').trim();
  const cleanDigest = typeof confirmDigest === 'string' ? confirmDigest.trim().toLowerCase() : '';
  if (!cleanDigest || !/^[0-9a-f]{64}$/.test(cleanDigest)) {
    throw makeProcErr(400, 'CONFIRM_DIGEST_REQUIRED', '缺少合法的服务端预览确认摘要 confirmDigest，已拒绝执行。');
  }
  const { procedureId: cleanId, options: normalizedOptions } = validateAndNormalizeProcedureOptions(procedureId, options);

  pruneExpiredPreviews();
  const record = pendingPreviewDigests.get(cleanDigest);
  if (!record) {
    throw makeProcErr(403, 'CONFIRM_DIGEST_INVALID', 'confirmDigest 无效、已过期或非服务端预览接口签发，已拒绝执行。');
  }
  if (record.used) {
    throw makeProcErr(409, 'CONFIRM_DIGEST_REPLAYED', '该 confirmDigest 已被使用，禁止重放执行，请重新预览确认。');
  }

  const recomputed = computeProcedureConfirmDigest({
    repoId: cleanRepoId,
    procedureId: cleanId,
    options: normalizedOptions,
    nonce: record.nonce,
  });
  const a = Buffer.from(recomputed, 'utf8');
  const b = Buffer.from(record.confirmDigest, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw makeProcErr(409, 'CONFIRM_DIGEST_MISMATCH', '执行参数与预览签发的 confirmDigest 不一致（可能发生参数篡改或跨仓复用），已拒绝执行。');
  }

  record.used = true;
  return {
    ok: true,
    repoId: cleanRepoId,
    procedureId: cleanId,
    options: normalizedOptions,
    confirmDigest: record.confirmDigest,
  };
}
