// @requirement REQ-STUDIO-017
// @feature STU020
// @scenario S-025
// 跨宿主上下文接力采集器的底层常量、脱敏校验与受控文件扫描原语

import { lstat, open, readdir } from 'node:fs/promises';
import { basename, extname, join, relative } from 'node:path';
import { sanitizePublicText } from '../markdown-render.mjs';

export const HANDOFF_BUNDLE_SCHEMA_VERSION = 'handoff-bundle@1';

export const CANONICAL_HANDOFF_HOSTS = Object.freeze([
  'antigravity',
  'claude-code',
  'codex',
  'workbuddy',
  'qoder',
  'kimi-code',
]);

export const HANDOFF_STATUS_ENUM = Object.freeze([
  'pending_intake',
  'incorporated',
  'dismissed',
]);

export const HANDOFF_OPEN_MODES = Object.freeze(['sidebar', 'browser']);

export const HANDOFF_HOST_ALIASES = new Map([
  ['antigravity', 'antigravity'],
  ['claude', 'claude-code'],
  ['claude-code', 'claude-code'],
  ['codex', 'codex'],
  ['workbuddy', 'workbuddy'],
  ['qoder', 'qoder'],
  ['kimi', 'kimi-code'],
  ['kimi-code', 'kimi-code'],
]);

export const SKIP_SCAN_DIRS = new Set([
  '.git',
  'node_modules',
  '.skill-family-studio',
  '.cache',
  '.runs',
  '.worktrees',
  'dist',
  'build',
  'runtime',
  'private-samples',
  'eval-vault',
  'appdata',
]);

export const SCRIPT_EXTENSIONS = new Set(['.mjs', '.js', '.cjs', '.ts', '.mts', '.py', '.sh']);
export const DRAFT_NAME_RE = /^(?:tmp|temp|draft|test_draft|bak|old|scratch|copy|wip)[-_.]|[-_.](?:tmp|temp|draft|bak|old|v\d+bak)\.[^.]+$|(?:已废弃|废弃|deprecated|obsolete)/i;
export const VERSIONED_STEM_RE = /^(.+?)(?:[-_.](?:v|ver|rev)(\d+(?:\.\d+)*))$/i;
export const REDLINE_SENTENCE_RE = /(?:严禁|禁止|不得|必须|不可|不能|红线|底线|do\s+not|must\s+not|never|forbidden)/i;
export const SECRET_SCRUB_RE = /(?:-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----|(?:AKIA|ASIA)[0-9A-Z]{16}|(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,}|[Bb]earer\s+[A-Za-z0-9._~+/=-]{8,}|sk-[A-Za-z0-9_-]{8,})/g;

export function makeHandoffError(code, message, statusCode = 400, extra = {}) {
  return Object.assign(new Error(message), { code, statusCode, ...extra });
}

/**
 * 将宿主名称（兼容短别名 claude -> claude-code、kimi -> kimi-code）归一化为 6 值 CanonicalHostId。
 */
export function normalizeHandoffHostId(rawHost, { allowAuto = false } = {}) {
  const clean = String(rawHost ?? '').trim().toLowerCase();
  if (!clean) {
    if (allowAuto) return 'auto';
    throw makeHandoffError('HANDOFF_UNSUPPORTED_HOST', '缺少有效的宿主标识。', 400);
  }
  if (clean === 'auto') {
    if (allowAuto) return 'auto';
    throw makeHandoffError('HANDOFF_UNSUPPORTED_HOST', '此处要求具体的 CanonicalHostId，不能为 auto。', 400);
  }
  const normalized = HANDOFF_HOST_ALIASES.get(clean) ?? null;
  if (!normalized) {
    throw makeHandoffError(
      'HANDOFF_UNSUPPORTED_HOST',
      `不支持的宿主标识 "${String(rawHost)}"，允许值：${CANONICAL_HANDOFF_HOSTS.join(' / ')}（兼容别名 claude / kimi）。`,
      400,
    );
  }
  return normalized;
}

export function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function sanitizeHandoffText(rawText, rootReal = null) {
  let out = String(rawText ?? '');
  if (rootReal) {
    const cleanRoot = String(rootReal).replace(/[/\\]+$/, '');
    if (cleanRoot) {
      const re = new RegExp(`(^|[\\s"'=:(,;\\[])${escapeRegExp(cleanRoot)}(?:\\/|\\\\\\\\)`, 'g');
      out = out.replace(re, '$1./');
    }
  }
  out = out.replace(SECRET_SCRUB_RE, '[REDACTED_TOKEN]');
  return sanitizePublicText(out);
}

export function toRelPosixPath(targetPath, rootReal) {
  if (!targetPath || typeof targetPath !== 'string') return '';
  const trimmed = targetPath.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('./')) return trimmed.slice(2).replace(/\\/g, '/');
  if (rootReal && trimmed.startsWith(rootReal)) {
    const rel = relative(rootReal, trimmed).replace(/\\/g, '/');
    if (rel && !rel.startsWith('..')) return rel;
  }
  return sanitizeHandoffText(trimmed.replace(/\\/g, '/'), rootReal);
}

export async function isSafeRegularFileNoSymlink(filePath) {
  try {
    const st = await lstat(filePath);
    return !st.isSymbolicLink() && st.isFile();
  } catch {
    return false;
  }
}

export async function isSafeDirNoSymlink(dirPath) {
  try {
    const st = await lstat(dirPath);
    return !st.isSymbolicLink() && st.isDirectory();
  } catch {
    return false;
  }
}

export async function readBoundedTextNoSymlink(filePath, maxBytes = 1024 * 1024) {
  const st = await lstat(filePath);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw makeHandoffError('HANDOFF_SYMLINK_FORBIDDEN', `拒绝读取符号链接或非常规文件：${basename(filePath)}`, 400);
  }
  if (st.size <= 0) return '';
  const fh = await open(filePath, 'r');
  try {
    const toRead = Math.min(st.size, maxBytes);
    const buf = Buffer.allocUnsafe(toRead);
    let offset = 0;
    while (offset < toRead) {
      const { bytesRead } = await fh.read(buf, offset, toRead - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    return buf.subarray(0, offset).toString('utf8');
  } finally {
    await fh.close();
  }
}

export function extractScriptAndArtifactMentions(text, rootReal) {
  const scripts = new Set();
  const deliverables = new Set();
  const str = String(text ?? '');
  const pathRe = /(?:^|[\s"'`(])((?:\.{1,2}\/|\/)?[A-Za-z0-9_.\-\u4e00-\u9fa5/\\]+\.(?:mjs|js|cjs|ts|mts|py|sh|xlsx|xlsm|csv|html|md))\b/g;
  let m;
  while ((m = pathRe.exec(str)) !== null) {
    const rel = toRelPosixPath(m[1], rootReal);
    if (!rel) continue;
    const ext = extname(rel).toLowerCase();
    if (SCRIPT_EXTENSIONS.has(ext)) {
      scripts.add(rel);
    } else if (['.html', '.xlsx', '.xlsm', '.csv', '.md'].includes(ext)) {
      deliverables.add(rel);
    }
  }
  return { scripts: [...scripts], deliverables: [...deliverables] };
}

export function extractRedlinesFromText(text, sourceLabel, rootReal) {
  const out = [];
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.replace(/^\s*[-*#>\d.]+\s*/, '').trim();
    if (line.length < 6 || line.length > 260) continue;
    if (REDLINE_SENTENCE_RE.test(line)) {
      out.push({
        text: sanitizeHandoffText(line, rootReal),
        source: sourceLabel,
      });
    }
  }
  return out;
}

export function extractTasksFromMarkdown(text, sourceLabel, rootReal) {
  const tasks = [];
  let idx = 0;
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const chk = /^\s*[-*]\s+\[([ xX~])\]\s+(.+)$/.exec(rawLine);
    if (chk) {
      idx += 1;
      const mark = chk[1].toLowerCase();
      tasks.push({
        stepId: `${sourceLabel}-${idx}`,
        title: sanitizeHandoffText(chk[2].trim(), rootReal),
        status: mark === 'x' ? 'done' : mark === '~' ? 'in_progress' : 'todo',
        source: sourceLabel,
      });
    }
  }
  return tasks;
}

export async function listRecentFilesRecursive(baseDir, { maxDepth = 3, maxFiles = 60, matchFn = () => true } = {}) {
  const found = [];
  if (!(await isSafeDirNoSymlink(baseDir))) return found;

  const walk = async (dir, depth) => {
    if (depth > maxDepth || found.length >= maxFiles) return;
    const ents = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const ent of ents) {
      if (found.length >= maxFiles) break;
      const abs = join(dir, ent.name);
      const st = await lstat(abs).catch(() => null);
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        await walk(abs, depth + 1);
      } else if (st.isFile() && matchFn(ent.name, abs)) {
        found.push({ path: abs, mtimeMs: st.mtimeMs });
      }
    }
  };

  await walk(baseDir, 0);
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found;
}
