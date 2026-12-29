// @requirement REQ-STUDIO-048
// @spec SPEC-STUDIO-20261229-1
// 需求池条目结项与驳回薄封装：严格在目标仓仓库独占写锁内直接调用 artifact-graph@1.5.0 官方接口，严禁自建第二套改写器。

import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { rejectInboxIdea, resolveInboxIdea } from 'artifact-graph';
import { defaultWriteLeaseManager } from '../execution-txn-manager/write-lease.mjs';
import { sanitizePublicText } from '../markdown-render.mjs';

function makeInboxMutationErr(statusCode, code, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

function isWithin(baseReal, candidateReal) {
  const rel = relative(baseReal, candidateReal);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function mapUpstreamInboxError(err) {
  if (err?.statusCode) return err;
  const code = String(err?.code || 'INBOX_MUTATION_FAILED');
  const message = sanitizePublicText(String(err?.message || '需求池状态更新失败。'));
  if (code === 'INBOX_NOT_FOUND' || code === 'INBOX_IDEA_NOT_FOUND') {
    return makeInboxMutationErr(404, code, message);
  }
  if (code === 'INBOX_SYMLINK_FORBIDDEN') {
    return makeInboxMutationErr(403, code, message);
  }
  if (code === 'INBOX_LOCK_TIMEOUT') {
    return makeInboxMutationErr(409, code, message);
  }
  if (code === 'INBOX_INVALID_TRANSITION' || code === 'INBOX_INVALID_INPUT' || code === 'INBOX_DUPLICATE_ID' || code === 'INBOX_JSONL_CORRUPT') {
    return makeInboxMutationErr(400, code, message);
  }
  return makeInboxMutationErr(400, code, message);
}

async function validateTargetRepoRoot(targetRepoReal, allowedRoots = []) {
  const rawTarget = resolve(String(targetRepoReal || ''));
  const tStat = await lstat(rawTarget).catch(() => null);
  if (!tStat || tStat.isSymbolicLink() || !tStat.isDirectory()) {
    throw makeInboxMutationErr(400, 'INVALID_TARGET_REPO', '目标仓库目录不存在或为非法符号链接。');
  }
  const absTarget = await realpath(rawTarget);
  const allowedReals = [];
  for (const r of (Array.isArray(allowedRoots) ? allowedRoots : [])) {
    if (!r) continue;
    allowedReals.push(await realpath(resolve(String(r))).catch(() => resolve(String(r))));
  }
  if (allowedReals.length > 0 && !allowedReals.some(base => isWithin(base, absTarget))) {
    throw makeInboxMutationErr(403, 'TARGET_OUTSIDE_ALLOWED_ROOTS', '目标仓库超出允许写入的目录边界。');
  }
  return absTarget;
}

export async function resolveRepoInboxIdeas({
  targetRepoReal,
  allowedRoots = [],
  ideaId = '',
  ideaIds = [],
  status = 'resolved',
  promotedTo = '',
  note = '',
} = {}) {
  const ids = [...new Set([
    ...(typeof ideaId === 'string' && ideaId.trim() ? [ideaId.trim()] : []),
    ...(Array.isArray(ideaIds) ? ideaIds.map(v => String(v || '').trim()).filter(Boolean) : []),
  ])];
  if (ids.length === 0) {
    throw makeInboxMutationErr(400, 'INBOX_IDEA_ID_REQUIRED', '请提供至少一个待结项的需求池条目编号。');
  }
  const targetStatus = status === 'promoted' ? 'promoted' : 'resolved';
  const cleanNote = sanitizePublicText(String(note || '').trim().slice(0, 1000)) || '已在工作台核销并标记为已交付';
  const cleanPromotedTo = sanitizePublicText(String(promotedTo || '').trim().slice(0, 160));
  const absTarget = await validateTargetRepoRoot(targetRepoReal, allowedRoots);

  return await defaultWriteLeaseManager.withWriteLease(
    { rootReal: absTarget, owner: 'inbox:resolve', kind: 'deterministic' },
    async () => {
      const results = [];
      for (const id of ids) {
        try {
          const out = await resolveInboxIdea({
            root: absTarget,
            id,
            status: targetStatus,
            note: cleanNote,
            ...(cleanPromotedTo ? { promotedTo: cleanPromotedTo } : {}),
          });
          results.push(out);
        } catch (err) {
          throw mapUpstreamInboxError(err);
        }
      }
      return {
        ok: true,
        action: 'resolve',
        count: results.length,
        results,
        idea: results[0]?.idea || null,
      };
    },
  );
}

export async function rejectRepoInboxIdea({
  targetRepoReal,
  allowedRoots = [],
  ideaId = '',
  note = '',
} = {}) {
  const cleanId = String(ideaId || '').trim();
  if (!cleanId) {
    throw makeInboxMutationErr(400, 'INBOX_IDEA_ID_REQUIRED', '请提供待驳回的需求池条目编号。');
  }
  const cleanNote = sanitizePublicText(String(note || '').trim().slice(0, 1000)) || '经人工确认，本条在当前仓库无需继续推进';
  const absTarget = await validateTargetRepoRoot(targetRepoReal, allowedRoots);

  return await defaultWriteLeaseManager.withWriteLease(
    { rootReal: absTarget, owner: 'inbox:reject', kind: 'deterministic' },
    async () => {
      try {
        const out = await rejectInboxIdea({
          root: absTarget,
          id: cleanId,
          note: cleanNote,
        });
        return {
          ok: true,
          action: 'reject',
          idea: out.idea,
          result: out,
        };
      } catch (err) {
        throw mapUpstreamInboxError(err);
      }
    },
  );
}
