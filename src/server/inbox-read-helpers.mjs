// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// 受管仓库收件箱只读解析、公网脱敏与 fail-closed JSONL 校验辅助模块。

import { lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';

const GRAPHEME_SEGMENTER = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null;

const BOUNDARY_SEGMENT_RE = /[\s，。；、！？：,.;!?:）】」』》)\]—–\-/]/;

export function truncateAtWordOrPunctuationBoundary(str, maxGraphemes) {
  const s = String(str ?? '').replace(/\s+/g, ' ').trim();
  if (!s || maxGraphemes <= 0) return '';
  const segs = GRAPHEME_SEGMENTER
    ? [...GRAPHEME_SEGMENTER.segment(s)].map(seg => seg.segment)
    : [...s];
  if (segs.length <= maxGraphemes) return s;
  const minKeep = Math.max(8, Math.floor(maxGraphemes * 0.6));
  let cutIdx = maxGraphemes;
  for (let i = maxGraphemes; i >= minKeep; i -= 1) {
    const ch = segs[i - 1] || '';
    const nextCh = segs[i] || '';
    if (BOUNDARY_SEGMENT_RE.test(ch) || /\s/.test(nextCh)) {
      cutIdx = i;
      break;
    }
  }
  const trimmed = segs.slice(0, cutIdx).join('').replace(/[\s，、：,;:\-/—–]+$/, '').trim()
    || segs.slice(0, maxGraphemes).join('').trim();
  return `${trimmed}…`;
}

export function truncateGraphemes(str, maxGraphemes) {
  const s = String(str ?? '');
  if (!s || maxGraphemes <= 0) return '';
  if (!GRAPHEME_SEGMENTER) return [...s].slice(0, maxGraphemes).join('');
  let out = '';
  let count = 0;
  for (const seg of GRAPHEME_SEGMENTER.segment(s)) {
    if (count >= maxGraphemes) break;
    out += seg.segment;
    count += 1;
  }
  return out;
}

function isPathWithinBase(baseReal, candidateReal) {
  const rel = relative(baseReal, candidateReal);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function redactInboxTextForPublicTier(raw, extraSecrets = []) {
  let out = String(raw ?? '').replace(/\u0000/g, '');
  out = maskSensitiveLiterals(out, { extraSecrets, endpointTier: 'public_cloud' });
  return out.replace(/\/Volumes\/[^/\n"']+(?:\/[^\s"']*)?|\/Users\/[^\s"']+|\/home\/[^\s"']+|[A-Za-z]:\\[^\s"']+|~\/[^\s"']+/g, '<PATH>').trim();
}

function mapInboxIdeaForRead(item, { publicTier = true, extraSecrets = [] } = {}) {
  const hasBadStringField = key => (
    Object.hasOwn(item, key)
    && item[key] !== null
    && item[key] !== undefined
    && typeof item[key] !== 'string'
  );
  if (hasBadStringField('text') || hasBadStringField('title') || hasBadStringField('body') || hasBadStringField('summary') || hasBadStringField('context')) {
    return null;
  }
  const cleanText = (val, maxLen, { graceful = false } = {}) => {
    const raw = String(val ?? '').replace(/\s+/g, ' ').trim();
    const masked = publicTier ? redactInboxTextForPublicTier(raw, extraSecrets) : raw;
    return graceful ? truncateAtWordOrPunctuationBoundary(masked, maxLen) : truncateGraphemes(masked, maxLen);
  };
  const rawId = item.id ?? item.ideaId ?? '';
  if (rawId !== null && rawId !== undefined && typeof rawId !== 'string' && typeof rawId !== 'number') {
    return null;
  }
  const id = cleanText(rawId, 80);
  const rawTitle = typeof item.title === 'string' ? item.title.trim() : '';
  const rawBody = typeof item.body === 'string' ? item.body.trim() : '';
  const rawText = typeof item.text === 'string' ? item.text.trim() : '';
  const rawSummary = typeof item.summary === 'string' ? item.summary.trim() : '';
  const rawContext = typeof item.context === 'string' ? item.context.trim() : '';
  const rawDescription = typeof item.description === 'string' ? item.description.trim() : '';

  const normalizedDisplayText = rawText
    || (rawTitle && rawBody ? `${rawTitle}\n${rawBody}` : (rawTitle || rawBody || rawSummary || rawContext || rawDescription));
  if (!normalizedDisplayText) {
    return null;
  }

  const title = cleanText(rawTitle || rawText || rawSummary || rawBody, 240, { graceful: true });
  const summary = cleanText(rawSummary || rawContext || rawBody || rawDescription || rawText || rawTitle, 1200, { graceful: true });
  const text = cleanText(normalizedDisplayText, 1200);
  const status = cleanText(item.status ?? 'captured', 40) || 'captured';
  const capturedRaw = item.capturedAt ?? item.createdAt ?? item.at ?? null;
  const capturedAt = capturedRaw === null || capturedRaw === undefined ? null : cleanText(capturedRaw, 64) || null;
  const source = cleanText(item.source ?? '', 120) || null;
  const tags = Array.isArray(item.tags) ? item.tags.map(tag => cleanText(tag, 80)).filter(Boolean).slice(0, 24) : [];
  return {
    id, title, summary, text, status, capturedAt, source, tags,
    ...(item.promotedTo ? { promotedTo: cleanText(item.promotedTo, 120) } : {}),
    ...(item.resolution ? { resolution: cleanText(item.resolution, 80) } : {}),
    ...(item.kind ? { kind: cleanText(item.kind, 40) } : {}),
  };
}

function inboxPathError(message, statusCode, code) {
  return Object.assign(new Error(message), { statusCode, code });
}

export async function readManagedRepoInboxItems({ repoRecord, extraSecrets = [], securityTier = 'public' }) {
  const rawRoot = typeof repoRecord?.realPath === 'string' ? repoRecord.realPath.trim() : '';
  if (!rawRoot) throw inboxPathError('未找到指定的受管仓库。', 404, 'REPO_NOT_FOUND');
  const rootStat = await lstat(rawRoot).catch(() => null);
  if (!rootStat || !rootStat.isDirectory()) throw inboxPathError('未找到指定的受管仓库。', 404, 'REPO_NOT_FOUND');
  if (rootStat.isSymbolicLink()) throw inboxPathError('收件箱路径禁止符号链接。', 403, 'SYMLINK_FORBIDDEN');
  const rootReal = await realpath(rawRoot);
  const inboxDir = join(rootReal, '.artifact-inbox');
  const inboxDirStat = await lstat(inboxDir).catch(err => { if (err?.code === 'ENOENT') return null; throw err; });
  if (!inboxDirStat) return { missing: true, items: [], skippedMalformedCount: 0 };
  if (inboxDirStat.isSymbolicLink()) throw inboxPathError('收件箱路径禁止符号链接。', 403, 'SYMLINK_FORBIDDEN');
  if (!inboxDirStat.isDirectory()) return { missing: true, items: [], skippedMalformedCount: 0 };
  const ideasPath = join(inboxDir, 'ideas.jsonl');
  const ideasStat = await lstat(ideasPath).catch(err => { if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null; throw err; });
  if (!ideasStat) return { missing: true, items: [], skippedMalformedCount: 0 };
  if (ideasStat.isSymbolicLink()) throw inboxPathError('收件箱文件禁止为符号链接。', 403, 'SYMLINK_FORBIDDEN');
  if (!ideasStat.isFile()) throw inboxPathError('收件箱 JSONL 存在损坏内容，已拒绝读取。', 422, 'INBOX_JSONL_CORRUPT');
  const ideasReal = await realpath(ideasPath);
  if (!isPathWithinBase(rootReal, ideasReal)) throw inboxPathError('收件箱路径越出受管仓库边界。', 403, 'SYMLINK_FORBIDDEN');
  const rawText = await readFile(ideasReal, 'utf8');
  const publicTier = !['intranet', 'intranet_private'].includes(String(securityTier || 'public'));

  const parsedRows = [];
  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed;
    try { parsed = JSON.parse(trimmed); } catch { throw inboxPathError('收件箱 JSONL 存在任意损坏行，已整份 fail-closed 拒止读取。', 422, 'INBOX_JSONL_CORRUPT'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw inboxPathError('收件箱 JSONL 存在任意损坏行，已整份 fail-closed 拒止读取。', 422, 'INBOX_JSONL_CORRUPT');
    parsedRows.push(parsed);
  }

  const items = [];
  let skippedMalformedCount = 0;
  const seenIdCounts = new Map();
  for (const parsed of parsedRows) {
    const mapped = mapInboxIdeaForRead(parsed, { publicTier, extraSecrets });
    if (!mapped) {
      skippedMalformedCount += 1;
      continue;
    }
    const baseId = mapped.id;
    if (baseId) {
      const prevCount = seenIdCounts.get(baseId) || 0;
      const nextCount = prevCount + 1;
      seenIdCounts.set(baseId, nextCount);
      mapped.displayId = nextCount > 1 ? `${baseId}#${nextCount}` : baseId;
    } else {
      mapped.displayId = '';
    }
    items.push(mapped);
  }
  return { missing: false, items, skippedMalformedCount, publicTier };
}
