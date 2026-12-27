// @requirement REQ-STUDIO-046
// @spec SPEC-STUDIO-20261227-3
// 审阅收据归档两层路径集合校验、会话/轮次/收据摘要一致性与防跨文档覆写辅助。
import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { normalizeReviewRelPath } from './review-partial-archive-rules.mjs';

export function normalizeArchivePathList(rawList) {
  if (!Array.isArray(rawList)) return { ok: false, paths: [], empty: true };
  const list = [];
  for (const item of rawList) {
    const raw = typeof item === 'string'
      ? item
      : (item && typeof item === 'object' ? (item.relPath ?? item.path ?? item.target ?? '') : '');
    const norm = normalizeReviewRelPath(raw);
    if (!norm) return { ok: false, paths: [], empty: false };
    list.push(norm);
  }
  const paths = [...new Set(list)].sort((a, b) => a.localeCompare(b));
  return { ok: true, paths, empty: paths.length === 0 };
}

export function normalizeSnapshotPathList(targetSnapshots) {
  return normalizeArchivePathList(
    (Array.isArray(targetSnapshots) ? targetSnapshots : []).map(s => (
      typeof s === 'string' ? s : (s && typeof s === 'object' ? (s.relPath ?? s.path ?? '') : '')
    )),
  );
}

export function pathSetsStrictEqual(listA, listB) {
  const a = [...new Set((Array.isArray(listA) ? listA : []).map(normalizeReviewRelPath).filter(Boolean))].sort((x, y) => x.localeCompare(y));
  const b = [...new Set((Array.isArray(listB) ? listB : []).map(normalizeReviewRelPath).filter(Boolean))].sort((x, y) => x.localeCompare(y));
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return false;
  return a.every((p, i) => p === b[i]);
}

export function extractReceiptDeclaredPaths(receiptPayload) {
  if (!receiptPayload || typeof receiptPayload !== 'object' || Array.isArray(receiptPayload)) {
    return { present: false, ok: false, paths: [], source: null };
  }
  const fields = ['fileVerdicts', 'targets', 'targetPaths', 'reviewedPaths', 'reviewTargets'];
  const found = [];
  for (const field of fields) {
    if (!Object.hasOwn(receiptPayload, field) || receiptPayload[field] === undefined || receiptPayload[field] === null) continue;
    const raw = receiptPayload[field];
    if (!Array.isArray(raw)) return { present: true, ok: false, paths: [], source: field };
    const norm = normalizeArchivePathList(raw);
    if (!norm.ok) return { present: true, ok: false, paths: [], source: field };
    found.push({ field, ...norm });
  }
  if (found.length === 0) return { present: false, ok: false, paths: [], source: null };
  const first = found[0];
  for (const other of found.slice(1)) {
    if (!pathSetsStrictEqual(first.paths, other.paths)) {
      return { present: true, ok: false, paths: [], source: other.field };
    }
  }
  return { present: true, ok: first.ok, paths: first.paths, source: first.field, empty: first.empty };
}

function canonicalStringify(value) {
  if (value === null || value === undefined || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`).join(',')}}`;
}

export function computeReceiptDigestCandidates(receiptPayload, boundSession = null) {
  const out = new Set();
  const addHash = (text) => {
    if (typeof text !== 'string') return;
    const hash = createHash('sha256').update(text, 'utf8').digest('hex');
    out.add(hash);
    out.add(`sha256:${hash}`);
  };
  if (receiptPayload && typeof receiptPayload === 'object') {
    addHash(JSON.stringify(receiptPayload));
    addHash(canonicalStringify(receiptPayload));
  }
  const turns = Array.isArray(boundSession?.turns) ? boundSession.turns : [];
  const lastTurn = turns[turns.length - 1] || null;
  if (lastTurn && typeof lastTurn.assistantText === 'string' && lastTurn.assistantText.trim()) {
    addHash(lastTurn.assistantText);
    const receiptMatch = [...lastTurn.assistantText.matchAll(/```studio-review-receipt\s*\n([\s\S]*?)```/gi)];
    if (receiptMatch.length > 0) {
      addHash(receiptMatch[receiptMatch.length - 1][1].trim());
    }
  }
  return out;
}

export function validateBoundReceiptMetadata({
  boundSession = null,
  sessionId = null,
  turnId = null,
  receiptDigest = null,
  receiptPayload = null,
} = {}) {
  const err = (statusCode, code, message) => Object.assign(new Error(message), { statusCode, code });
  if (sessionId) {
    if (!boundSession) throw err(404, 'SESSION_NOT_FOUND', '未找到指定的审阅会话，无法校验归档会话绑定。');
    const sid = String(boundSession.sessionId || '').trim();
    if (sid && sid !== String(sessionId).trim()) {
      throw err(409, 'REVIEW_SESSION_MISMATCH', '归档请求声明的会话标识与绑定会话不一致，已拒绝归档。');
    }
  }
  if (turnId) {
    if (!boundSession) throw err(409, 'REVIEW_TURN_MISMATCH', '归档请求声明了轮次标识但未绑定审阅会话，已拒绝归档。');
    const turns = Array.isArray(boundSession.turns) ? boundSession.turns : [];
    const target = String(turnId).trim();
    const matched = turns.some(t => t && (String(t.id || '') === target || String(t.runId || '') === target || String(t.turnId || '') === target));
    if (!matched) throw err(409, 'REVIEW_TURN_MISMATCH', '归档请求声明的轮次编号不属于绑定会话，已拒绝归档。');
  }
  if (receiptDigest) {
    const provided = String(receiptDigest).trim().toLowerCase();
    const candidates = computeReceiptDigestCandidates(receiptPayload, boundSession);
    if (!candidates.has(provided)) {
      throw err(409, 'REVIEW_RECEIPT_DIGEST_MISMATCH', '归档请求声明的收据摘要与当前收据内容不一致，已拒绝归档。');
    }
  }
  return true;
}

export async function assertNoForeignReceiptOverwrite({ repoReal, relOutPath, targetPaths = [] }) {
  const absRepo = await resolve(repoReal);
  const absPath = join(absRepo, relOutPath);
  if (relative(absRepo, absPath).startsWith('..')) {
    throw Object.assign(new Error('收据路径越出仓库边界。'), { statusCode: 409, code: 'RECEIPT_TARGET_CONFLICT' });
  }
  let st;
  try {
    st = await lstat(absPath);
  } catch (err) {
    if (err?.code === 'ENOENT') return { existed: false };
    throw Object.assign(new Error('收据目标路径不可读，已 fail-closed 拒绝覆写。'), { statusCode: 409, code: 'RECEIPT_TARGET_CONFLICT' });
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    throw Object.assign(new Error('收据目标路径为符号链接或非法文件，已拒绝覆写。'), { statusCode: 409, code: 'RECEIPT_TARGET_CONFLICT' });
  }
  let parsed;
  try {
    parsed = JSON.parse(await readFile(absPath, 'utf8'));
  } catch {
    throw Object.assign(new Error('既有收据文件损坏不可解析，已 fail-closed 拒绝覆写。'), { statusCode: 409, code: 'RECEIPT_TARGET_CONFLICT' });
  }
  const existingPaths = (Array.isArray(parsed?.targets) ? parsed.targets : [])
    .map(t => normalizeReviewRelPath(typeof t === 'string' ? t : (t?.path ?? t?.relPath ?? '')))
    .filter(Boolean);
  const newPaths = [...new Set((Array.isArray(targetPaths) ? targetPaths : []).map(normalizeReviewRelPath).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const existingSorted = [...new Set(existingPaths)].sort((a, b) => a.localeCompare(b));
  if (!existingSorted.length || !newPaths.length || !pathSetsStrictEqual(existingSorted, newPaths)) {
    throw Object.assign(
      new Error('目标收据文件已归属其他文档，禁止覆写、覆盖式重命名或混槽，已拒绝归档。'),
      { statusCode: 409, code: 'RECEIPT_TARGET_CONFLICT' },
    );
  }
  return { existed: true, sameTargets: true };
}
