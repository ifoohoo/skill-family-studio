// @requirement REQ-STUDIO-040
// @spec SPEC-STUDIO-20261225
// CHG-V019-01：阶段④报告声明解析、安全 Markdown 处理与流式位图校验安全原语。

import { createHash } from 'node:crypto';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

export const MAX_REPORT_BYTES = 512 * 1024;
export const MAX_REPORT_ASSET_BYTES = 15 * 1024 * 1024;
export const MAX_REPORT_ASSETS = 30;
export const ALLOWED_REPORT_ASSET_EXTS = Object.freeze(['.png', '.jpg', '.jpeg', '.webp']);
const ALLOWED_ASSET_EXT_SET = new Set(ALLOWED_REPORT_ASSET_EXTS);
const DOUBLE_ENCODED_RE = /%[0-9a-fA-F]{2}/;
const DRIVE_LETTER_RE = /^[A-Za-z]:/;
const BLOCKED_EXTERNAL_IMAGE_TEXT = '[已拦截外链图片]';
const BLOCKED_IMAGE_TEXT = '[已拦截图片]';
const IMAGE_LIMIT_TEXT = '[图片未渲染：超出 30 张上限]';

export function escapeHtmlEntities(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

/**
 * 将外部可控路径规范化为严格位于 .runs/ 下的 POSIX 相对路径。
 * 拒绝空值、绝对路径、盘符、反斜杠、NUL、`..` 段、双重编码与 .runs/ 之外路径。
 */
export function normalizeRunsRelativePath(rawValue) {
  if (typeof rawValue !== 'string') {
    return { ok: false, code: 'INVALID_PATH', path: null };
  }
  const raw = rawValue.trim();
  if (!raw) return { ok: false, code: 'INVALID_PATH', path: null };
  if (raw.includes('\0') || raw.includes('\\')) {
    return { ok: false, code: 'INVALID_PATH_CHARACTER', path: null };
  }
  if (DOUBLE_ENCODED_RE.test(raw)) {
    return { ok: false, code: 'DOUBLE_ENCODED_PATH', path: null };
  }
  if (raw.startsWith('/') || raw.startsWith('//') || DRIVE_LETTER_RE.test(raw)) {
    return { ok: false, code: 'ABSOLUTE_PATH_FORBIDDEN', path: null };
  }
  const rawSegments = raw.split('/');
  if (rawSegments.some(segment => segment === '..')) {
    return { ok: false, code: 'PATH_TRAVERSAL', path: null };
  }
  const segments = rawSegments.filter(segment => segment !== '' && segment !== '.');
  if (segments.length < 2 || segments[0] !== '.runs') {
    return { ok: false, code: 'OUTSIDE_RUNS_DIR', path: null };
  }
  return { ok: true, code: null, path: segments.join('/') };
}

export const normalizeReportPath = normalizeRunsRelativePath;

/**
 * 报告解析唯一入口：只消费收据/运行记录对象显式声明的 reportPath，绝不扫描目录或按 mtime 回退。
 */
export function resolveDeclaredReportPath(receiptOrRunRecord) {
  const noReport = reason => ({
    ok: false,
    hasReport: false,
    reportPath: null,
    status: 'no_report',
    reason,
  });
  if (!receiptOrRunRecord || typeof receiptOrRunRecord !== 'object' || Array.isArray(receiptOrRunRecord)) {
    return noReport('missing_report_path');
  }
  if (!Object.hasOwn(receiptOrRunRecord, 'reportPath')) return noReport('missing_report_path');
  const raw = receiptOrRunRecord.reportPath;
  if (typeof raw !== 'string' || !raw.trim()) return noReport('missing_report_path');
  const normalized = normalizeRunsRelativePath(raw);
  if (!normalized.ok) return noReport(normalized.code);
  return {
    ok: true,
    hasReport: true,
    reportPath: normalized.path,
    status: 'report',
    reason: null,
  };
}

export const parseDeclaredReportPath = resolveDeclaredReportPath;
export const extractReportPath = resolveDeclaredReportPath;

function isPathInside(baseReal, targetReal) {
  const rel = path.relative(baseReal, targetReal);
  if (!rel) return false;
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return false;
  return true;
}

/**
 * 双 realpath + path.sep 锚定：把 .runs/ 相对路径解析为仓库 .runs 真实目录内的真实文件。
 */
export async function resolveRunsContainedFile({ repoReal, relPath } = {}) {
  const normalized = normalizeRunsRelativePath(relPath);
  if (!normalized.ok) {
    return { ok: false, statusCode: 403, code: normalized.code };
  }
  let repoRootReal;
  try {
    repoRootReal = await realpath(String(repoReal));
  } catch {
    return { ok: false, statusCode: 403, code: 'REPO_UNRESOLVABLE' };
  }
  const runsPath = path.join(repoRootReal, '.runs');
  let runsLstat;
  try {
    runsLstat = await lstat(runsPath);
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
      return { ok: false, statusCode: 404, code: 'RUNS_FILE_NOT_FOUND' };
    }
    return { ok: false, statusCode: 403, code: 'RUNS_DIR_UNSAFE' };
  }
  if (runsLstat.isSymbolicLink()) {
    return { ok: false, statusCode: 403, code: 'RUNS_DIR_SYMLINK_FORBIDDEN' };
  }
  if (!runsLstat.isDirectory()) {
    return { ok: false, statusCode: 404, code: 'RUNS_DIR_NOT_FOUND' };
  }
  let runsReal;
  try {
    runsReal = await realpath(runsPath);
  } catch {
    return { ok: false, statusCode: 403, code: 'RUNS_DIR_UNRESOLVABLE' };
  }
  const runsRelToRepo = path.relative(repoRootReal, runsReal);
  if (runsRelToRepo !== '.runs' || path.isAbsolute(runsRelToRepo) || runsRelToRepo.startsWith(`..${path.sep}`)) {
    return { ok: false, statusCode: 403, code: 'RUNS_DIR_ESCAPE_FORBIDDEN' };
  }
  const candidateAbs = path.resolve(repoRootReal, ...normalized.path.split('/'));
  let candidateLstat;
  try {
    candidateLstat = await lstat(candidateAbs);
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
      return { ok: false, statusCode: 404, code: 'RUNS_FILE_NOT_FOUND' };
    }
    return { ok: false, statusCode: 403, code: 'RUNS_PATH_FORBIDDEN' };
  }
  let candidateReal;
  try {
    candidateReal = await realpath(candidateAbs);
  } catch (err) {
    if (err?.code === 'ELOOP') {
      return { ok: false, statusCode: 403, code: 'SYMLINK_LOOP_FORBIDDEN' };
    }
    if (candidateLstat.isSymbolicLink()) {
      return { ok: false, statusCode: 403, code: 'SYMLINK_ESCAPE_FORBIDDEN' };
    }
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
      return { ok: false, statusCode: 404, code: 'RUNS_FILE_NOT_FOUND' };
    }
    return { ok: false, statusCode: 403, code: 'RUNS_PATH_FORBIDDEN' };
  }
  if (!isPathInside(runsReal, candidateReal)) {
    return { ok: false, statusCode: 403, code: 'PATH_ESCAPE_FORBIDDEN' };
  }
  let finalStat;
  try {
    finalStat = await stat(candidateReal);
  } catch {
    return { ok: false, statusCode: 404, code: 'RUNS_FILE_NOT_FOUND' };
  }
  if (!finalStat.isFile()) {
    return { ok: false, statusCode: 404, code: 'RUNS_FILE_NOT_FOUND' };
  }
  return {
    ok: true,
    repoReal: repoRootReal,
    runsReal,
    realPath: candidateReal,
    normalizedPath: normalized.path,
    stat: finalStat,
  };
}

function isIllegalImageUrl(rawUrl) {
  const cleaned = String(rawUrl ?? '').replace(/[\u0000-\u001F\u007F\s]+/g, '');
  if (!cleaned) return true;
  if (cleaned.startsWith('//')) return true;
  let decoded = cleaned;
  try { decoded = decodeURIComponent(cleaned); } catch {}
  const lower = decoded.replace(/[\u0000-\u001F\u007F\s]+/g, '').toLowerCase();
  if (lower.startsWith('//')) return true;
  if (/^https?:/.test(lower) || /^data:/.test(lower)) return true;
  if (/^[a-z][a-z0-9+.-]*:/.test(lower)) return true;
  return false;
}

function parseMarkdownImageUrl(rawInner) {
  let value = String(rawInner ?? '').trim();
  if (!value) return '';
  value = value.replace(/\s+["'][^"']*["']\s*$/, '').trim();
  if (value.startsWith('<') && value.endsWith('>')) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

function relativeAssetCandidate(rawUrl) {
  const pathPortion = String(rawUrl ?? '').split(/[?#]/)[0];
  if (!pathPortion) return { ok: false };
  let decoded;
  try {
    decoded = decodeURIComponent(pathPortion);
  } catch {
    return { ok: false };
  }
  if (!decoded || decoded.includes('\0') || decoded.includes('\\')) return { ok: false };
  if (DOUBLE_ENCODED_RE.test(decoded)) return { ok: false };
  if (decoded.startsWith('/') || DRIVE_LETTER_RE.test(decoded)) return { ok: false };
  return { ok: true, path: decoded };
}

async function rewriteOneImage({ alt, url, ctx }) {
  if (!url) return BLOCKED_IMAGE_TEXT;
  if (isIllegalImageUrl(url)) return BLOCKED_EXTERNAL_IMAGE_TEXT;
  const relative = relativeAssetCandidate(url);
  if (!relative.ok) return BLOCKED_IMAGE_TEXT;
  const reportDir = path.dirname(ctx.reportReal);
  const lexicalAbs = path.resolve(reportDir, relative.path);
  if (!isPathInside(ctx.runsReal, lexicalAbs)) return BLOCKED_IMAGE_TEXT;
  let candidateReal;
  try {
    candidateReal = await realpath(lexicalAbs);
  } catch {
    return BLOCKED_IMAGE_TEXT;
  }
  if (!isPathInside(ctx.runsReal, candidateReal)) return BLOCKED_IMAGE_TEXT;
  let candidateStat;
  try {
    candidateStat = await stat(candidateReal);
  } catch {
    return BLOCKED_IMAGE_TEXT;
  }
  if (!candidateStat.isFile()) return BLOCKED_IMAGE_TEXT;
  const ext = path.extname(candidateReal).toLowerCase();
  if (!ALLOWED_ASSET_EXT_SET.has(ext)) return BLOCKED_IMAGE_TEXT;
  const relFromRuns = path.relative(ctx.runsReal, candidateReal).split(path.sep).join('/');
  const assetPath = `.runs/${relFromRuns}`;
  const normalizedAsset = normalizeRunsRelativePath(assetPath);
  if (!normalizedAsset.ok) return BLOCKED_IMAGE_TEXT;
  if (ctx.assetCount >= MAX_REPORT_ASSETS) return IMAGE_LIMIT_TEXT;
  const assetUrl = `/api/runs-report-asset?repo=${encodeURIComponent(ctx.repoId)}&path=${encodeURIComponent(normalizedAsset.path)}`;
  ctx.assetCount += 1;
  ctx.assets.push({ path: normalizedAsset.path, url: assetUrl });
  return `![${String(alt ?? '').replace(/[\]\n]/g, ' ')}](${assetUrl})`;
}

async function rewriteImageSegment(segment, ctx) {
  const re = /!\[([^\]]*)\]\(\s*([^)\n]*?)\s*\)/g;
  let out = '';
  let last = 0;
  let match;
  while ((match = re.exec(segment)) !== null) {
    out += segment.slice(last, match.index);
    const alt = match[1] ?? '';
    const url = parseMarkdownImageUrl(match[2]);
    out += await rewriteOneImage({ alt, url, ctx });
    last = re.lastIndex;
  }
  out += segment.slice(last);
  return out;
}

async function rewriteImagesOutsideCode(markdownText, ctx) {
  const lines = String(markdownText ?? '').split('\n');
  const out = [];
  let fence = null;
  for (const rawLine of lines) {
    const bare = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(bare);
    if (fence) {
      out.push(rawLine);
      if (
        fenceMatch
        && fenceMatch[1][0] === fence.char
        && fenceMatch[1].length >= fence.len
        && /^\s*$/.test(fenceMatch[2])
      ) {
        fence = null;
      }
      continue;
    }
    if (fenceMatch) {
      fence = { char: fenceMatch[1][0], len: fenceMatch[1].length };
      out.push(rawLine);
      continue;
    }
    let result = '';
    let last = 0;
    const codeRe = /(`+)([\s\S]*?)\1/g;
    let codeMatch;
    while ((codeMatch = codeRe.exec(rawLine)) !== null) {
      result += await rewriteImageSegment(rawLine.slice(last, codeMatch.index), ctx);
      result += codeMatch[0];
      last = codeRe.lastIndex;
    }
    result += await rewriteImageSegment(rawLine.slice(last), ctx);
    out.push(result);
  }
  return out.join('\n');
}

export function escapeRawHtmlFragments(markdownText) {
  let out = String(markdownText ?? '');
  out = out.replace(/<!--[\s\S]*?-->/g, match => escapeHtmlEntities(match));
  out = out.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, match => escapeHtmlEntities(match));
  out = out.replace(/<![A-Za-z][^>]*>/g, match => escapeHtmlEntities(match));
  out = out.replace(/<\?[\s\S]*?\?>/g, match => escapeHtmlEntities(match));
  out = out.replace(/<\/?[A-Za-z][^<>]*>/g, match => escapeHtmlEntities(match));
  out = out.replace(/</g, '&lt;');
  return out;
}

/**
 * 将报告 Markdown 处理为安全 Markdown 内容：非法协议图片剥离为纯文本占位符，
 * 合法相对图片按报告所在目录解析并改写为受控资产代理地址，原始 HTML 片段按实体原样转义。
 */
export async function sanitizeReportMarkdown(rawMarkdown, {
  repoReal,
  runsReal,
  reportReal,
  repoId,
} = {}) {
  const ctx = {
    runsReal,
    reportReal,
    repoId: String(repoId ?? ''),
    assets: [],
    assetCount: 0,
  };
  const withImages = await rewriteImagesOutsideCode(rawMarkdown, ctx);
  const escaped = escapeRawHtmlFragments(withImages);
  return {
    content: escaped,
    assets: ctx.assets,
  };
}

/**
 * 读取显式声明的安全 Markdown 报告（同一句柄 fstat 大小校验 + 读取，避免 TOCTOU）。
 */
export async function readSafeRunsReport({ repoReal, relPath, repoId } = {}) {
  const resolved = await resolveRunsContainedFile({ repoReal, relPath });
  if (!resolved.ok) return resolved;
  let fh = null;
  try {
    fh = await open(resolved.realPath, 'r');
    const st = await fh.stat();
    if (!st.isFile()) {
      return { ok: false, statusCode: 404, code: 'RUNS_FILE_NOT_FOUND' };
    }
    if (st.size > MAX_REPORT_BYTES) {
      return { ok: false, statusCode: 413, code: 'REPORT_TOO_LARGE' };
    }
    const rawBuffer = Buffer.alloc(st.size);
    let offset = 0;
    while (offset < st.size) {
      const readResult = await fh.read(rawBuffer, offset, st.size - offset, offset);
      const bytesRead = Number(readResult?.bytesRead ?? 0);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    const raw = rawBuffer.subarray(0, offset).toString('utf8');
    const sanitized = await sanitizeReportMarkdown(raw, {
      repoReal: resolved.repoReal,
      runsReal: resolved.runsReal,
      reportReal: resolved.realPath,
      repoId,
    });
    return {
      ok: true,
      statusCode: 200,
      body: {
        ok: true,
        path: resolved.normalizedPath,
        content: sanitized.content,
        assets: sanitized.assets,
      },
    };
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: false, statusCode: 404, code: 'RUNS_FILE_NOT_FOUND' };
    if (err?.code === 'EACCES') return { ok: false, statusCode: 403, code: 'RUNS_FILE_FORBIDDEN' };
    return { ok: false, statusCode: 404, code: 'RUNS_FILE_UNREADABLE' };
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

export function assetContentTypeForExt(ext) {
  const lower = String(ext ?? '').toLowerCase();
  if (lower === '.png') return 'image/png';
  if (lower === '.webp') return 'image/webp';
  if (lower === '.jpg' || lower === '.jpeg') return 'image/jpeg';
  return null;
}

export function matchesAssetMagic(ext, buffer, bytesRead = buffer?.length ?? 0) {
  const lower = String(ext ?? '').toLowerCase();
  const n = Number(bytesRead) || 0;
  if (!buffer || n <= 0) return false;
  if (lower === '.png') {
    return n >= 8
      && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
      && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a;
  }
  if (lower === '.jpg' || lower === '.jpeg') {
    return n >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (lower === '.webp') {
    if (n < 12) return false;
    return buffer.subarray(0, 4).toString('latin1') === 'RIFF'
      && buffer.subarray(8, 12).toString('latin1') === 'WEBP';
  }
  return false;
}

/**
 * 以单个打开句柄完成扩展名、15MB 大小与偏移 0 真实 Magic Bytes 校验，并返回同句柄流。
 * 调用者拥有成功返回的 fh/stream 生命周期；所有拒绝分支均在 finally 关闭句柄。
 */
export async function openValidatedRunsReportAsset({ repoReal, relPath, openImpl = open } = {}) {
  const resolved = await resolveRunsContainedFile({ repoReal, relPath });
  if (!resolved.ok) return resolved;
  const ext = path.extname(resolved.realPath).toLowerCase();
  const contentType = assetContentTypeForExt(ext);
  if (!contentType || !ALLOWED_ASSET_EXT_SET.has(ext)) {
    return { ok: false, statusCode: 415, code: 'UNSUPPORTED_ASSET_TYPE' };
  }
  let fh = null;
  let keepOpen = false;
  try {
    fh = await openImpl(resolved.realPath, 'r');
    const st = await fh.stat();
    if (!st.isFile()) {
      return { ok: false, statusCode: 404, code: 'RUNS_FILE_NOT_FOUND' };
    }
    if (st.size > MAX_REPORT_ASSET_BYTES) {
      return { ok: false, statusCode: 413, code: 'ASSET_TOO_LARGE' };
    }
    const headerBuf = Buffer.alloc(16);
    const readResult = await fh.read(headerBuf, 0, 16, 0);
    const bytesRead = Number(readResult?.bytesRead ?? 0);
    if (!matchesAssetMagic(ext, headerBuf, bytesRead)) {
      return { ok: false, statusCode: 415, code: 'ASSET_MAGIC_MISMATCH' };
    }
    const stream = fh.createReadStream({ start: 0, autoClose: true });
    keepOpen = true;
    return {
      ok: true,
      statusCode: 200,
      fh,
      stream,
      contentType,
      size: st.size,
      ext,
      normalizedPath: resolved.normalizedPath,
    };
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: false, statusCode: 404, code: 'RUNS_FILE_NOT_FOUND' };
    if (err?.code === 'EACCES') return { ok: false, statusCode: 403, code: 'RUNS_FILE_FORBIDDEN' };
    return { ok: false, statusCode: 415, code: 'ASSET_UNREADABLE' };
  } finally {
    if (!keepOpen && fh) await fh.close().catch(() => {});
  }
}

export function computeReportContentDigest(content) {
  return createHash('sha256').update(String(content ?? ''), 'utf8').digest('hex');
}
