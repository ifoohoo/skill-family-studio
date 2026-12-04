// @requirement REQ-STUDIO-017
// @feature STU020
// @scenario S-025

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { lstat, mkdir, open, readdir, readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sanitizePublicText } from './markdown-render.mjs';

async function loadDriverCapabilities() {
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

const _driverCaps = await loadDriverCapabilities();
function getHostCapability(hostId) {
  if (typeof _driverCaps?.getHostCapability === 'function') {
    return _driverCaps.getHostCapability(hostId);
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
import {
  assertSafePathWithinBase,
  ensureStudioRuntimeDirs,
  normalizeSliceId,
  resolveDefaultStudioPaths,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from './runtime-store.mjs';
import {
  inspectWorkbookSheets,
  maskSensitiveLiterals,
  scanSelectedSheetsSensitivity,
} from './sheet-guard.mjs';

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

const HANDOFF_HOST_ALIASES = new Map([
  ['antigravity', 'antigravity'],
  ['claude', 'claude-code'],
  ['claude-code', 'claude-code'],
  ['codex', 'codex'],
  ['workbuddy', 'workbuddy'],
  ['qoder', 'qoder'],
  ['kimi', 'kimi-code'],
  ['kimi-code', 'kimi-code'],
]);

const SKIP_SCAN_DIRS = new Set([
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

const SCRIPT_EXTENSIONS = new Set(['.mjs', '.js', '.cjs', '.ts', '.mts', '.py', '.sh']);
const DRAFT_NAME_RE = /^(?:tmp|temp|draft|test_draft|bak|old|scratch|copy|wip)[-_.]|[-_.](?:tmp|temp|draft|bak|old|v\d+bak)\.[^.]+$|(?:已废弃|废弃|deprecated|obsolete)/i;
const VERSIONED_STEM_RE = /^(.+?)(?:[-_.](?:v|ver|rev)(\d+(?:\.\d+)*))$/i;
const REDLINE_SENTENCE_RE = /(?:严禁|禁止|不得|必须|不可|不能|红线|底线|do\s+not|must\s+not|never|forbidden)/i;
const SECRET_SCRUB_RE = /(?:-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----|(?:AKIA|ASIA)[0-9A-Z]{16}|(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,}|[Bb]earer\s+[A-Za-z0-9._~+/=-]{8,}|sk-[A-Za-z0-9_-]{8,})/g;

function makeHandoffError(code, message, statusCode = 400, extra = {}) {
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

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sanitizeHandoffText(rawText, rootReal = null) {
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

function toRelPosixPath(targetPath, rootReal) {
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

async function isSafeRegularFileNoSymlink(filePath) {
  try {
    const st = await lstat(filePath);
    return !st.isSymbolicLink() && st.isFile();
  } catch {
    return false;
  }
}

async function isSafeDirNoSymlink(dirPath) {
  try {
    const st = await lstat(dirPath);
    return !st.isSymbolicLink() && st.isDirectory();
  } catch {
    return false;
  }
}

async function readBoundedTextNoSymlink(filePath, maxBytes = 1024 * 1024) {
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

function extractScriptAndArtifactMentions(text, rootReal) {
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

function extractRedlinesFromText(text, sourceLabel, rootReal) {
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

function extractTasksFromMarkdown(text, sourceLabel, rootReal) {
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

async function listRecentFilesRecursive(baseDir, { maxDepth = 3, maxFiles = 60, matchFn = () => true } = {}) {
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

// ─── 六大宿主只读上下文采集器 ───

async function collectAntigravityContext({ rootReal, homeDir, sessionId = null }) {
  const agyBase = join(homeDir, '.gemini', 'antigravity');
  if (!(await isSafeDirNoSymlink(agyBase))) {
    return { hostId: 'antigravity', available: false, sourceSessionId: null, summary: '', userGoals: [], scriptsReferenced: [], deliverables: [], redlines: [], planItems: [] };
  }

  const rootName = basename(rootReal);
  const candidates = [];
  for (const sub of ['conversations', 'brain']) {
    const dir = join(agyBase, sub);
    const files = await listRecentFilesRecursive(dir, {
      maxDepth: 4,
      maxFiles: 40,
      matchFn: name => name === 'transcript.jsonl' || name === 'task.md' || name === 'implementation_plan.md' || name === 'HANDOFF.md',
    });
    candidates.push(...files);
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  let matchedSessionId = sessionId || null;
  let userGoal = '';
  const scripts = new Set();
  const deliverables = new Set();
  const redlines = [];
  const planItems = [];

  for (const item of candidates.slice(0, 16)) {
    let content = '';
    try {
      content = await readBoundedTextNoSymlink(item.path, 512 * 1024);
    } catch {
      continue;
    }
    const matchesTarget =
      (sessionId && item.path.includes(sessionId)) ||
      content.includes(rootReal) ||
      content.includes(rootName);
    if (!matchesTarget && candidates.length > 1) continue;

    if (!matchedSessionId) {
      const parts = item.path.split(/[/\\]/);
      const idx = parts.findIndex(p => p === 'brain' || p === 'conversations');
      if (idx >= 0 && parts[idx + 1]) matchedSessionId = parts[idx + 1];
    }

    if (item.path.endsWith('.jsonl')) {
      for (const line of content.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const rec = JSON.parse(line);
          const txt = typeof rec.content === 'string' ? rec.content : '';
          if (!userGoal && rec.type === 'USER_INPUT' && txt) {
            const ur = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(txt);
            userGoal = sanitizeHandoffText((ur ? ur[1] : txt).slice(0, 400), rootReal);
          }
          const mentions = extractScriptAndArtifactMentions(txt, rootReal);
          mentions.scripts.forEach(s => scripts.add(s));
          mentions.deliverables.forEach(d => deliverables.add(d));
          redlines.push(...extractRedlinesFromText(txt, 'antigravity_transcript', rootReal));
        } catch {}
      }
    } else {
      const mentions = extractScriptAndArtifactMentions(content, rootReal);
      mentions.scripts.forEach(s => scripts.add(s));
      mentions.deliverables.forEach(d => deliverables.add(d));
      redlines.push(...extractRedlinesFromText(content, basename(item.path), rootReal));
      planItems.push(...extractTasksFromMarkdown(content, 'antigravity_brain', rootReal));
    }
    if (userGoal || planItems.length > 0) break;
  }

  return {
    hostId: 'antigravity',
    available: candidates.length > 0,
    sourceSessionId: matchedSessionId,
    summary: userGoal || (matchedSessionId ? `Antigravity 会话 ${matchedSessionId}` : '已检测到 Antigravity 本地上下文'),
    userGoals: userGoal ? [userGoal] : [],
    scriptsReferenced: [...scripts],
    deliverables: [...deliverables],
    redlines,
    planItems,
  };
}

async function collectClaudeCodeContext({ rootReal, homeDir, sessionId = null }) {
  const claudeBase = join(homeDir, '.claude', 'projects');
  if (!(await isSafeDirNoSymlink(claudeBase))) {
    return { hostId: 'claude-code', available: false, sourceSessionId: null, summary: '', userGoals: [], scriptsReferenced: [], deliverables: [], redlines: [], planItems: [] };
  }

  const encodedPath = rootReal.replace(/[:/\\]/g, '-');
  const rootName = basename(rootReal);
  const files = await listRecentFilesRecursive(claudeBase, {
    maxDepth: 3,
    maxFiles: 50,
    matchFn: name => name.endsWith('.jsonl'),
  });

  let matchedFile = null;
  let matchedContent = '';
  for (const f of files) {
    if (sessionId && basename(f.path, '.jsonl') === sessionId) {
      matchedFile = f;
      matchedContent = await readBoundedTextNoSymlink(f.path, 512 * 1024).catch(() => '');
      break;
    }
    if (f.path.includes(encodedPath) || f.path.includes(rootName)) {
      matchedFile = f;
      matchedContent = await readBoundedTextNoSymlink(f.path, 512 * 1024).catch(() => '');
      break;
    }
  }
  if (!matchedFile && files.length > 0) {
    for (const f of files.slice(0, 10)) {
      const txt = await readBoundedTextNoSymlink(f.path, 256 * 1024).catch(() => '');
      if (txt.includes(rootReal) || txt.includes(rootName)) {
        matchedFile = f;
        matchedContent = txt;
        break;
      }
    }
  }

  if (!matchedFile) {
    return { hostId: 'claude-code', available: files.length > 0, sourceSessionId: sessionId, summary: '', userGoals: [], scriptsReferenced: [], deliverables: [], redlines: [], planItems: [] };
  }

  let resolvedSessionId = sessionId || basename(matchedFile.path, '.jsonl');
  let userGoal = '';
  const scripts = new Set();
  const deliverables = new Set();
  const redlines = [];
  const planItems = [];

  for (const line of matchedContent.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (typeof rec.session_id === 'string' && rec.session_id.trim()) {
        resolvedSessionId = rec.session_id.trim();
      }
      const msg = rec.message && typeof rec.message === 'object' ? rec.message : rec;
      if (rec.type === 'user' && !userGoal) {
        const rawTxt = typeof msg.content === 'string'
          ? msg.content
          : Array.isArray(msg.content)
            ? msg.content.filter(b => b?.type === 'text').map(b => b.text).join('\n')
            : '';
        if (rawTxt.trim()) {
          userGoal = sanitizeHandoffText(rawTxt.trim().slice(0, 400), rootReal);
          redlines.push(...extractRedlinesFromText(rawTxt, 'claude_user_goal', rootReal));
        }
      }
      const blocks = Array.isArray(msg.content) ? msg.content : [];
      for (const blk of blocks) {
        if (blk?.type === 'tool_use') {
          if (blk.name === 'TodoWrite' && Array.isArray(blk.input?.todos)) {
            for (let i = 0; i < blk.input.todos.length; i += 1) {
              const t = blk.input.todos[i];
              planItems.push({
                stepId: `claude-todo-${i + 1}`,
                title: sanitizeHandoffText(String(t?.content || t?.title || ''), rootReal),
                status: t?.status === 'completed' ? 'done' : t?.status === 'in_progress' ? 'in_progress' : 'todo',
                source: 'claude_todowrite',
              });
            }
          }
          const fp = blk.input?.file_path || blk.input?.path;
          if (typeof fp === 'string' && fp.trim()) {
            const rel = toRelPosixPath(fp, rootReal);
            if (SCRIPT_EXTENSIONS.has(extname(rel).toLowerCase())) scripts.add(rel);
            else if (['.html', '.xlsx', '.xlsm', '.csv', '.md'].includes(extname(rel).toLowerCase())) deliverables.add(rel);
          }
        } else if (blk?.type === 'text' && typeof blk.text === 'string') {
          const mentions = extractScriptAndArtifactMentions(blk.text, rootReal);
          mentions.scripts.forEach(s => scripts.add(s));
          mentions.deliverables.forEach(d => deliverables.add(d));
          redlines.push(...extractRedlinesFromText(blk.text, 'claude_assistant', rootReal));
        }
      }
    } catch {}
  }

  return {
    hostId: 'claude-code',
    available: true,
    sourceSessionId: resolvedSessionId,
    summary: userGoal || `Claude Code 会话 ${resolvedSessionId}`,
    userGoals: userGoal ? [userGoal] : [],
    scriptsReferenced: [...scripts],
    deliverables: [...deliverables],
    redlines,
    planItems,
  };
}

async function collectCodexContext({ rootReal, homeDir, sessionId = null }) {
  const codexBase = join(homeDir, '.codex', 'sessions');
  if (!(await isSafeDirNoSymlink(codexBase))) {
    return { hostId: 'codex', available: false, sourceSessionId: null, summary: '', userGoals: [], scriptsReferenced: [], deliverables: [], redlines: [], planItems: [] };
  }

  const files = await listRecentFilesRecursive(codexBase, {
    maxDepth: 5,
    maxFiles: 50,
    matchFn: name => name.endsWith('.jsonl'),
  });

  const rootName = basename(rootReal);
  let matchedContent = '';
  let resolvedThreadId = sessionId || null;
  let userGoal = '';
  const scripts = new Set();
  const deliverables = new Set();
  const redlines = [];
  const planItems = [];

  for (const f of files.slice(0, 20)) {
    const content = await readBoundedTextNoSymlink(f.path, 512 * 1024).catch(() => '');
    if (!content) continue;
    let isMatch = Boolean(sessionId && (f.path.includes(sessionId) || content.includes(sessionId)));
    for (const line of content.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line);
        if (rec.type === 'session_meta' && rec.payload) {
          if (rec.payload.cwd === rootReal || basename(String(rec.payload.cwd || '')) === rootName) {
            isMatch = true;
            if (rec.payload.id) resolvedThreadId = String(rec.payload.id);
          }
        } else if (rec.type === 'thread.started' && rec.thread_id) {
          if (!resolvedThreadId) resolvedThreadId = String(rec.thread_id);
        }
      } catch {}
    }
    if (isMatch || content.includes(rootReal)) {
      matchedContent = content;
      break;
    }
  }

  if (matchedContent) {
    for (const line of matchedContent.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line);
        if (rec.type === 'response_item' && rec.payload?.role === 'user' && !userGoal) {
          const txt = Array.isArray(rec.payload.content)
            ? rec.payload.content.map(c => c?.text || '').join(' ').trim()
            : '';
          if (txt) userGoal = sanitizeHandoffText(txt.slice(0, 400), rootReal);
        }
        const raw = JSON.stringify(rec);
        const mentions = extractScriptAndArtifactMentions(raw, rootReal);
        mentions.scripts.forEach(s => scripts.add(s));
        mentions.deliverables.forEach(d => deliverables.add(d));
        if (rec.type === 'item.completed' && rec.item?.type === 'todo_list' && Array.isArray(rec.item.items)) {
          for (let i = 0; i < rec.item.items.length; i += 1) {
            const t = rec.item.items[i];
            planItems.push({
              stepId: String(t?.id || `codex-todo-${i + 1}`),
              title: sanitizeHandoffText(String(t?.text || ''), rootReal),
              status: t?.completed ? 'done' : 'todo',
              source: 'codex_plan',
            });
          }
        }
      } catch {}
    }
    redlines.push(...extractRedlinesFromText(matchedContent, 'codex_session', rootReal));
  }

  return {
    hostId: 'codex',
    available: files.length > 0,
    sourceSessionId: resolvedThreadId,
    summary: userGoal || (resolvedThreadId ? `Codex 会话 ${resolvedThreadId}` : ''),
    userGoals: userGoal ? [userGoal] : [],
    scriptsReferenced: [...scripts],
    deliverables: [...deliverables],
    redlines,
    planItems,
  };
}

function quoteSqliteIdentifier(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function findColumnKey(row, candidates) {
  if (!row || typeof row !== 'object') return null;
  const keys = Object.keys(row);
  for (const cand of candidates) {
    const exact = keys.find(k => k.toLowerCase() === cand.toLowerCase());
    if (exact) return exact;
  }
  return null;
}

function resolveWorkbuddyDbCandidates({ homeDir, workbuddyDbPath = null }) {
  if (workbuddyDbPath) return [resolve(String(workbuddyDbPath))];
  return [
    join(homeDir, '.workbuddy', 'workbuddy.db'),
    join(homeDir, '.config', 'WorkBuddy', 'workbuddy.db'),
    join(homeDir, 'Library', 'Application Support', 'WorkBuddy', 'workbuddy.db'),
    join(homeDir, 'AppData', 'Roaming', 'WorkBuddy', 'workbuddy.db'),
  ];
}

/**
 * WorkBuddy WAL 模式 SQLite 原位只读采集器：
 * - 强制使用 Node 22.22.2 内置 node:sqlite (`DatabaseSync`)；
 * - 先 lstat 拒收软链，再以 { readOnly: true, timeout: 3000 } 原位执行只读 SELECT；
 * - 绝不复制 .db/.wal/.shm 文件，绝不写入任何 SQLite 锁。
 */
export async function collectWorkbuddyContext({
  rootReal,
  homeDir,
  sessionId = null,
  workbuddyDbPath = null,
} = {}) {
  const candidates = resolveWorkbuddyDbCandidates({ homeDir, workbuddyDbPath });
  let targetDb = null;
  for (const cand of candidates) {
    try {
      const st = await lstat(cand);
      if (st.isSymbolicLink()) {
        throw makeHandoffError(
          'HANDOFF_SQLITE_READ_ERROR',
          `WorkBuddy 数据库路径为符号链接，已安全拒绝读取：${basename(cand)}`,
          400,
        );
      }
      if (st.isFile()) {
        targetDb = cand;
        break;
      }
    } catch (err) {
      if (err?.code === 'HANDOFF_SQLITE_READ_ERROR') throw err;
    }
  }

  if (!targetDb) {
    return {
      hostId: 'workbuddy',
      available: false,
      sourceSessionId: null,
      summary: '',
      userGoals: [],
      scriptsReferenced: [],
      deliverables: [],
      redlines: [],
      planItems: [],
      artifactIndexCount: 0,
    };
  }

  const rootName = basename(rootReal);
  let db = null;
  try {
    db = new DatabaseSync(targetDb, { readOnly: true, timeout: 3000 });
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')")
      .all()
      .map(r => String(r.name));

    const sessionsTable =
      tables.find(t => /^(?:sessions|chat_sessions|conversations|threads)$/i.test(t)) ||
      tables.find(t => /session|conversation/i.test(t) && !/artifact/i.test(t)) ||
      null;

    const artifactTable =
      tables.find(t => t === 'artifact-index') ||
      tables.find(t => /^(?:artifact[-_]index|artifacts)$/i.test(t)) ||
      tables.find(t => /artifact/i.test(t)) ||
      null;

    let sessionRows = [];
    if (sessionsTable) {
      const qTable = quoteSqliteIdentifier(sessionsTable);
      sessionRows = db.prepare(`SELECT * FROM ${qTable} LIMIT 50`).all();
    }

    let matchedSession = null;
    if (sessionId) {
      matchedSession = sessionRows.find(r => {
        const idCol = findColumnKey(r, ['session_id', 'sessionId', 'id', 'thread_id']);
        return idCol && String(r[idCol]) === String(sessionId);
      }) || null;
    }
    if (!matchedSession) {
      matchedSession = sessionRows.find(r => {
        const wsCol = findColumnKey(r, ['workspace_root', 'workspaceRoot', 'workspace', 'cwd', 'project_path', 'root']);
        const val = wsCol ? String(r[wsCol] || '') : '';
        return val && (val === rootReal || val.includes(rootReal) || basename(val) === rootName);
      }) || sessionRows[0] || null;
    }

    const idCol = matchedSession ? findColumnKey(matchedSession, ['session_id', 'sessionId', 'id', 'thread_id']) : null;
    const resolvedSessionId = idCol ? String(matchedSession[idCol]) : (sessionId || null);
    const titleCol = matchedSession ? findColumnKey(matchedSession, ['summary', 'title', 'goal', 'prompt', 'name']) : null;
    const rawSummary = titleCol ? String(matchedSession[titleCol] || '') : '';
    const summary = sanitizeHandoffText(rawSummary, rootReal);

    let artifactRows = [];
    if (artifactTable) {
      const qArt = quoteSqliteIdentifier(artifactTable);
      artifactRows = db.prepare(`SELECT * FROM ${qArt} LIMIT 200`).all();
    }

    const scripts = new Set();
    const deliverables = new Set();
    const redlines = [];
    const planItems = [];
    let matchedArtifactCount = 0;

    for (const row of artifactRows) {
      const sidCol = findColumnKey(row, ['session_id', 'sessionId', 'thread_id']);
      const wsCol = findColumnKey(row, ['workspace_root', 'workspaceRoot', 'workspace', 'cwd', 'project_path']);
      const rowSid = sidCol ? String(row[sidCol] || '') : '';
      const rowWs = wsCol ? String(row[wsCol] || '') : '';
      const rowMatches =
        (!rowSid && !rowWs) ||
        (resolvedSessionId && rowSid === resolvedSessionId) ||
        (rowWs && (rowWs === rootReal || rowWs.includes(rootReal) || basename(rowWs) === rootName));
      if (!rowMatches && artifactRows.length > 0 && matchedSession) {
        // 仅收录匹配工作区或会话的索引条目，若无显式工作区列则兜底保留
        if (rowSid || rowWs) continue;
      }

      matchedArtifactCount += 1;
      const pathCol = findColumnKey(row, ['artifact_path', 'file_path', 'filePath', 'path', 'rel_path', 'target_path']);
      const kindCol = findColumnKey(row, ['artifact_kind', 'kind', 'type', 'category']);
      const sumCol = findColumnKey(row, ['summary', 'title', 'note', 'description', 'content']);

      const rawPath = pathCol ? String(row[pathCol] || '').trim() : '';
      const rawKind = kindCol ? String(row[kindCol] || '').toLowerCase() : '';
      const rawNote = sumCol ? String(row[sumCol] || '') : '';

      if (rawPath) {
        const rel = toRelPosixPath(rawPath, rootReal);
        const ext = extname(rel).toLowerCase();
        if (SCRIPT_EXTENSIONS.has(ext) || rawKind === 'script') {
          scripts.add(rel);
        } else {
          deliverables.add(rel);
        }
      }
      if (rawNote) {
        redlines.push(...extractRedlinesFromText(rawNote, 'workbuddy_artifact_index', rootReal));
        planItems.push(...extractTasksFromMarkdown(rawNote, 'workbuddy_artifact_index', rootReal));
      }
    }

    if (summary) {
      redlines.push(...extractRedlinesFromText(rawSummary, 'workbuddy_session', rootReal));
    }

    return {
      hostId: 'workbuddy',
      available: true,
      sourceSessionId: resolvedSessionId,
      summary: summary || (resolvedSessionId ? `WorkBuddy 会话 ${resolvedSessionId}` : 'WorkBuddy SQLite 上下文'),
      userGoals: summary ? [summary] : [],
      scriptsReferenced: [...scripts],
      deliverables: [...deliverables],
      redlines,
      planItems,
      artifactIndexCount: matchedArtifactCount,
    };
  } catch (err) {
    if (err?.code === 'HANDOFF_SQLITE_READ_ERROR') throw err;
    throw makeHandoffError(
      'HANDOFF_SQLITE_READ_ERROR',
      `WorkBuddy 只读 SQLite 采集失败：${sanitizeHandoffText(err?.message || String(err), rootReal)}`,
      500,
    );
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

async function collectQoderContext({ rootReal, homeDir, sessionId = null }) {
  const qoderBase = join(homeDir, '.qoder');
  if (!(await isSafeDirNoSymlink(qoderBase))) {
    return { hostId: 'qoder', available: false, sourceSessionId: null, summary: '', userGoals: [], scriptsReferenced: [], deliverables: [], redlines: [], planItems: [] };
  }
  const files = await listRecentFilesRecursive(qoderBase, {
    maxDepth: 4,
    maxFiles: 30,
    matchFn: name => name.endsWith('.json') || name.endsWith('.jsonl'),
  });
  const rootName = basename(rootReal);
  let matchedSessionId = sessionId || null;
  let summary = '';
  const scripts = new Set();
  const deliverables = new Set();
  const redlines = [];

  for (const f of files.slice(0, 10)) {
    const content = await readBoundedTextNoSymlink(f.path, 256 * 1024).catch(() => '');
    if (!content) continue;
    if (!content.includes(rootReal) && !content.includes(rootName) && !(sessionId && content.includes(sessionId))) {
      continue;
    }
    matchedSessionId = matchedSessionId || basename(f.path, extname(f.path));
    const mentions = extractScriptAndArtifactMentions(content, rootReal);
    mentions.scripts.forEach(s => scripts.add(s));
    mentions.deliverables.forEach(d => deliverables.add(d));
    redlines.push(...extractRedlinesFromText(content, 'qoder_session', rootReal));
    if (!summary) {
      summary = `Qoder 会话 ${matchedSessionId}`;
    }
    break;
  }

  return {
    hostId: 'qoder',
    available: files.length > 0,
    sourceSessionId: matchedSessionId,
    summary,
    userGoals: summary ? [summary] : [],
    scriptsReferenced: [...scripts],
    deliverables: [...deliverables],
    redlines,
    planItems: [],
  };
}

async function collectKimiCodeContext({ rootReal, homeDir, sessionId = null }) {
  const roots = [join(homeDir, '.kimi-code', 'sessions'), join(homeDir, '.kimi', 'sessions')];
  const files = [];
  for (const r of roots) {
    if (await isSafeDirNoSymlink(r)) {
      const found = await listRecentFilesRecursive(r, {
        maxDepth: 5,
        maxFiles: 30,
        matchFn: name => name === 'wire.jsonl' || name.endsWith('.jsonl') || name.endsWith('.json'),
      });
      files.push(...found);
    }
  }
  if (files.length === 0) {
    return { hostId: 'kimi-code', available: false, sourceSessionId: null, summary: '', userGoals: [], scriptsReferenced: [], deliverables: [], redlines: [], planItems: [] };
  }

  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const rootName = basename(rootReal);
  let resolvedSessionId = sessionId || null;
  let userGoal = '';
  const scripts = new Set();
  const deliverables = new Set();
  const redlines = [];

  for (const f of files.slice(0, 12)) {
    const content = await readBoundedTextNoSymlink(f.path, 512 * 1024).catch(() => '');
    if (!content) continue;
    if (!content.includes(rootReal) && !content.includes(rootName) && !(sessionId && f.path.includes(sessionId))) {
      continue;
    }
    if (!resolvedSessionId) {
      const m = /(session_[0-9a-f-]{8,})/i.exec(f.path);
      resolvedSessionId = m ? m[1] : basename(dirname(dirname(f.path)));
    }
    for (const line of content.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line);
        const sid = rec.session?.resume_hint?.session_id || rec.session?.id || rec.sessionId || rec.session_id;
        if (typeof sid === 'string' && sid.trim()) resolvedSessionId = sid.trim();
        if (rec.role === 'user' && typeof rec.content === 'string' && !userGoal) {
          userGoal = sanitizeHandoffText(rec.content.slice(0, 400), rootReal);
        }
      } catch {}
    }
    const mentions = extractScriptAndArtifactMentions(content, rootReal);
    mentions.scripts.forEach(s => scripts.add(s));
    mentions.deliverables.forEach(d => deliverables.add(d));
    redlines.push(...extractRedlinesFromText(content, 'kimi_wire', rootReal));
    break;
  }

  return {
    hostId: 'kimi-code',
    available: true,
    sourceSessionId: resolvedSessionId,
    summary: userGoal || (resolvedSessionId ? `Kimi Code 会话 ${resolvedSessionId}` : ''),
    userGoals: userGoal ? [userGoal] : [],
    scriptsReferenced: [...scripts],
    deliverables: [...deliverables],
    redlines,
    planItems: [],
  };
}

// ─── 工作区只读扫描与四卡核对台装配（零工作区写入） ───

async function scanWorkspaceFilesReadOnly(rootReal) {
  const scripts = [];
  const workbooks = [];
  const deliverables = [];
  const markdownPlans = [];

  const walk = async (dirAbs, relPrefix, depth) => {
    if (depth > 4) return;
    const ents = await readdir(dirAbs, { withFileTypes: true }).catch(() => []);
    for (const ent of ents.sort((a, b) => a.name.localeCompare(b.name))) {
      if (SKIP_SCAN_DIRS.has(ent.name)) continue;
      if (ent.name.startsWith('.') && ent.name !== '.studio-workspace.json') continue;
      const abs = join(dirAbs, ent.name);
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      const st = await lstat(abs).catch(() => null);
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        await walk(abs, rel, depth + 1);
      } else if (st.isFile()) {
        const ext = extname(ent.name).toLowerCase();
        if (SCRIPT_EXTENSIONS.has(ext)) {
          scripts.push({ abs, rel, name: ent.name, mtimeMs: st.mtimeMs, size: st.size });
        } else if (ext === '.xlsx' || ext === '.xlsm') {
          workbooks.push({ abs, rel, name: ent.name, mtimeMs: st.mtimeMs, size: st.size });
        } else if (ext === '.html') {
          deliverables.push({ abs, rel, name: ent.name, kind: 'html_report', mtimeMs: st.mtimeMs });
        } else if (ext === '.md') {
          if (/^(?:HANDOFF|AGENTS|README|task|implementation_plan)\.md$/i.test(ent.name) || /^(?:plans|artifacts\/specs)\//i.test(rel)) {
            markdownPlans.push({ abs, rel, name: ent.name, mtimeMs: st.mtimeMs });
          }
          if (/^HANDOFF\.md$/i.test(ent.name) || /^artifacts\/specs\/SPEC-/i.test(rel) || /^plans\//i.test(rel)) {
            deliverables.push({ abs, rel, name: ent.name, kind: 'markdown_anchor', mtimeMs: st.mtimeMs });
          }
        }
      }
    }
  };

  await walk(rootReal, '', 0);
  return { scripts, workbooks, deliverables, markdownPlans };
}

function parseVersionedFamily(baseName) {
  const ext = extname(baseName);
  const rawStem = ext ? baseName.slice(0, -ext.length) : baseName;
  const verMatch = VERSIONED_STEM_RE.exec(rawStem);
  if (!verMatch) {
    return { familyStem: rawStem.toLowerCase(), versionTuple: [0] };
  }
  const nums = verMatch[2].split('.').map(n => Number.parseInt(n, 10) || 0);
  return { familyStem: verMatch[1].toLowerCase(), versionTuple: nums };
}

function compareVersionTuples(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    if (va !== vb) return va - vb;
  }
  return 0;
}

async function buildPrimaryVsDraftCard(scripts, sessionScripts) {
  const sessionSet = new Set((sessionScripts || []).map(s => s.replace(/^\.\//, '')));
  const relSet = new Set(scripts.map(s => s.rel));
  const importedByMap = new Map(scripts.map(s => [s.rel, new Set()]));

  for (const s of scripts.slice(0, 120)) {
    const text = await readBoundedTextNoSymlink(s.abs, 256 * 1024).catch(() => '');
    const importRe = /(?:import\s+[\s\S]*?from\s+|import\s*\(|require\s*\()\s*['"]([^'"]+)['"]/g;
    let m;
    while ((m = importRe.exec(text)) !== null) {
      const spec = m[1];
      if (!spec.startsWith('.')) continue;
      const targetDir = dirname(s.rel);
      const resolvedRel = join(targetDir === '.' ? '' : targetDir, spec).replace(/\\/g, '/');
      for (const cand of [resolvedRel, `${resolvedRel}.mjs`, `${resolvedRel}.js`, `${resolvedRel}.ts`, `${resolvedRel}/index.mjs`]) {
        if (relSet.has(cand)) {
          importedByMap.get(cand)?.add(s.rel);
        }
      }
    }
  }

  // 识别同目录下存在明确更高版本（如 foo.py -> foo_v2.py -> foo_v4.py）的历史旧版本脚本
  const familyMaxByKey = new Map();
  const parsedByRel = new Map();
  for (const s of scripts) {
    const base = basename(s.rel);
    const dir = dirname(s.rel);
    const ext = extname(base).toLowerCase();
    const info = parseVersionedFamily(base);
    const key = `${dir}::${info.familyStem}::${ext}`;
    parsedByRel.set(s.rel, { ...info, key });
    const prev = familyMaxByKey.get(key);
    if (!prev || compareVersionTuples(info.versionTuple, prev.versionTuple) > 0) {
      familyMaxByKey.set(key, { rel: s.rel, base, versionTuple: info.versionTuple });
    }
  }

  const primaryScripts = [];
  const draftScripts = [];
  const items = [];

  for (const s of scripts) {
    const base = basename(s.rel);
    const importedBy = [...(importedByMap.get(s.rel) || [])];
    const mentionedInSession = sessionSet.has(s.rel) || sessionSet.has(base);
    const isDraftName = DRAFT_NAME_RE.test(base) || /(?:^|\/)(?:tmp|drafts?|scratch|archive|backup)\//i.test(s.rel);
    const meta = parsedByRel.get(s.rel);
    const famMax = meta ? familyMaxByKey.get(meta.key) : null;
    const isSupersededVersion = Boolean(
      famMax &&
      famMax.rel !== s.rel &&
      compareVersionTuples(famMax.versionTuple, meta.versionTuple) > 0,
    );

    const classification = (isDraftName || isSupersededVersion) && !mentionedInSession && importedBy.length === 0
      ? 'draft'
      : 'primary';

    const reasons = [];
    if (mentionedInSession) reasons.push('宿主近期会话引用');
    if (importedBy.length > 0) reasons.push(`被 ${importedBy.length} 个脚本导入`);
    if (isSupersededVersion) reasons.push(`存在更高版本 ${famMax.base}，当前为历史旧版本`);
    if (isDraftName) reasons.push('命名或目录符合草稿/废弃/临时特征');
    if (reasons.length === 0) reasons.push('工作区常规源码文件');

    const item = {
      relPath: s.rel,
      classification,
      reason: reasons.join('，'),
      mtimeIso: new Date(s.mtimeMs).toISOString(),
      importedBy,
      mentionedInSession,
    };
    items.push(item);
    if (classification === 'primary') primaryScripts.push(item);
    else draftScripts.push(item);
  }

  return {
    cardId: 'handoff-card-pipeline',
    title: '主干脚本 vs 历史草稿分拣',
    primaryScripts,
    draftScripts,
    items,
  };
}

async function buildSheetHealthCard(workbooks) {
  const probes = [];
  let hasSensitiveWorkbooks = false;

  for (const wb of workbooks.slice(0, 12)) {
    try {
      const catalog = await inspectWorkbookSheets({ xlsxPath: wb.abs });
      const visibleNames = (catalog.sheets || []).map(s => s.sheetName);
      const scan = visibleNames.length > 0
        ? await scanSelectedSheetsSensitivity({
            xlsxPath: wb.abs,
            selectedSheetNames: visibleNames.slice(0, 5),
            headerRowsLimit: 3,
            endpointTier: 'public_cloud',
          })
        : { sensitiveColumns: [], intercepted: false, canGenerateSurrogate: false };

      if (scan.sensitiveColumns?.length > 0) {
        hasSensitiveWorkbooks = true;
      }
      probes.push({
        relPath: wb.rel,
        fileName: wb.name,
        sheets: catalog.sheets || [],
        sensitiveColumns: scan.sensitiveColumns || [],
        intercepted: Boolean(scan.intercepted),
        canGenerateSurrogate: Boolean(scan.canGenerateSurrogate),
        tokenCost: 0,
      });
    } catch (err) {
      probes.push({
        relPath: wb.rel,
        fileName: wb.name,
        sheets: [],
        sensitiveColumns: [],
        intercepted: false,
        canGenerateSurrogate: false,
        tokenCost: 0,
        probeError: err?.message || '无法解析工作簿',
      });
    }
  }

  return {
    cardId: 'handoff-card-sheet-probe',
    title: '源表零 Token 探针与隐私替身',
    workbooks: probes,
    hasSensitiveWorkbooks,
    tokenCost: 0,
  };
}

function buildDeliveryAnchorsCard(workspaceDeliverables, sessionDeliverables, rootReal) {
  const seen = new Set();
  const anchors = [];

  for (const d of workspaceDeliverables) {
    if (seen.has(d.rel)) continue;
    seen.add(d.rel);
    anchors.push({
      kind: d.kind,
      label: basename(d.rel),
      relPath: d.rel,
      existsInWorkspace: true,
      deprecated: DRAFT_NAME_RE.test(basename(d.rel)),
      source: 'workspace',
      mtimeMs: d.mtimeMs,
      mtimeIso: new Date(d.mtimeMs).toISOString(),
    });
  }

  for (const sPath of sessionDeliverables || []) {
    const clean = toRelPosixPath(sPath, rootReal);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    anchors.push({
      kind: extname(clean).toLowerCase() === '.html' ? 'html_report' : 'session_deliverable',
      label: basename(clean),
      relPath: clean,
      existsInWorkspace: existsSync(join(rootReal, clean)),
      deprecated: DRAFT_NAME_RE.test(basename(clean)),
      source: 'host_session',
      mtimeMs: 0,
      mtimeIso: null,
    });
  }

  // 非废弃锚点优先；同级中 HANDOFF.md / 会话引用 / 最新修改时间优先
  anchors.sort((a, b) => {
    if (a.deprecated !== b.deprecated) return a.deprecated ? 1 : -1;
    const aIsHandoff = /^HANDOFF\.md$/i.test(a.label) ? 1 : 0;
    const bIsHandoff = /^HANDOFF\.md$/i.test(b.label) ? 1 : 0;
    if (aIsHandoff !== bIsHandoff) return bIsHandoff - aIsHandoff;
    return (b.mtimeMs || 0) - (a.mtimeMs || 0);
  });

  return {
    cardId: 'handoff-card-deliverable',
    title: '最新有效交付物锚点',
    anchors: anchors.map(({ mtimeMs: _omit, ...rest }) => rest),
  };
}

async function buildRedlineLocksAndTasks({ rootReal, markdownPlans, collected }) {
  const redlines = [];
  const seenRedlineText = new Set();
  const pushRedline = (item) => {
    const clean = String(item?.text || '').trim();
    if (!clean || seenRedlineText.has(clean)) return;
    seenRedlineText.add(clean);
    redlines.push({
      id: `rl-${redlines.length + 1}`,
      text: clean,
      source: item.source || 'workspace',
      locked: true,
    });
  };

  for (const r of collected.redlines || []) pushRedline(r);

  const tasksSeed = [...(collected.planItems || [])];
  const seenTasks = new Set(tasksSeed.map(t => t.title));

  for (const md of markdownPlans.slice(0, 12)) {
    const content = await readBoundedTextNoSymlink(md.abs, 256 * 1024).catch(() => '');
    if (!content) continue;
    for (const r of extractRedlinesFromText(content, md.rel, rootReal)) {
      pushRedline(r);
    }
    for (const t of extractTasksFromMarkdown(content, md.rel, rootReal)) {
      if (!seenTasks.has(t.title)) {
        seenTasks.add(t.title);
        tasksSeed.push(t);
      }
    }
  }

  return {
    redlineLocksCard: {
      cardId: 'handoff-card-redlines',
      title: '自动提炼红线门禁锁',
      redlines: redlines.slice(0, 40),
    },
    tasksSeed: tasksSeed.slice(0, 60),
  };
}

/**
 * 幂等检测并写入 Antigravity Sidecar 配置文件（~/.gemini/config/sidecars/skill-family-studio-pane/sidecar.json）。
 */
export async function ensureAntigravitySidecarConfig({
  homeDir = homedir(),
  sourceHost = 'antigravity',
  openMode = 'sidebar',
  cliPath = null,
} = {}) {
  const resolvedHome = resolve(String(homeDir || homedir()));
  const geminiConfigDir = join(resolvedHome, '.gemini', 'config');
  const shouldWrite = openMode === 'sidebar' && (sourceHost === 'antigravity' || existsSync(geminiConfigDir));
  const sidecarDir = join(geminiConfigDir, 'sidecars', 'skill-family-studio-pane');
  const sidecarFile = join(sidecarDir, 'sidecar.json');

  if (!shouldWrite) {
    return {
      written: false,
      reason: openMode !== 'sidebar' ? 'open_mode_not_sidebar' : 'gemini_config_dir_absent',
      sidecarConfigPath: sidecarFile,
    };
  }

  const resolvedCli = cliPath
    ? resolve(String(cliPath))
    : fileURLToPath(new URL('../bin/skill-family-studio.mjs', import.meta.url));

  await assertSafePathWithinBase(resolvedHome, sidecarDir);
  await mkdir(sidecarDir, { recursive: true });
  await assertSafePathWithinBase(resolvedHome, sidecarFile);

  const payload = {
    command: 'node',
    args: [resolvedCli, 'serve-sidecar-proxy', '--home-dir', resolvedHome],
    restart_policy: 'always',
    display_name: 'Skill Family Studio',
    description: '伴随语义任务清单、子会话真窗口水位监控与接力工作台遥控器',
    has_web_ui: true,
    agent_permissions: {
      allows_user_interactions: true,
    },
    ui_config: {
      display_name: 'Skill Family Studio',
      views: [
        {
          path: '/?embed=1',
          entrypoint: 'SIDECAR_UI_ENTRYPOINT_AUX_PANE',
          title: 'Studio 工作台',
        },
      ],
    },
  };

  await writeAtomicWithFsync(sidecarFile, `${JSON.stringify(payload, null, 2)}\n`, {
    baseDir: resolvedHome,
    mode: 0o644,
  });

  return {
    written: true,
    sidecarConfigPath: sidecarFile,
    payload,
  };
}

/**
 * 采集跨六大宿主的只读上下文、组装四卡核对台 handoff-bundle@1 并原子写入仓外运行态目录（工作区零写入）。
 */
export async function collectHandoffBundle({
  workspaceRoot = '.',
  fromHost = 'auto',
  openMode = 'browser',
  sessionId = null,
  homeDir = homedir(),
  runtimeBaseDir = null,
  workbuddyDbPath = null,
} = {}) {
  const normalizedRequestedHost = normalizeHandoffHostId(fromHost, { allowAuto: true });
  const normalizedOpenMode = HANDOFF_OPEN_MODES.includes(String(openMode || 'browser').toLowerCase())
    ? String(openMode || 'browser').toLowerCase()
    : 'browser';

  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const rootReal = layout.rootReal;
  const resolvedHome = resolve(String(homeDir || homedir()));

  const collectors = {
    antigravity: () => collectAntigravityContext({ rootReal, homeDir: resolvedHome, sessionId }),
    'claude-code': () => collectClaudeCodeContext({ rootReal, homeDir: resolvedHome, sessionId }),
    codex: () => collectCodexContext({ rootReal, homeDir: resolvedHome, sessionId }),
    workbuddy: () => collectWorkbuddyContext({ rootReal, homeDir: resolvedHome, sessionId, workbuddyDbPath }),
    qoder: () => collectQoderContext({ rootReal, homeDir: resolvedHome, sessionId }),
    'kimi-code': () => collectKimiCodeContext({ rootReal, homeDir: resolvedHome, sessionId }),
  };

  let collected;
  let sourceHost;

  if (normalizedRequestedHost !== 'auto') {
    sourceHost = normalizedRequestedHost;
    collected = await collectors[sourceHost]();
  } else if (workbuddyDbPath) {
    sourceHost = 'workbuddy';
    collected = await collectors.workbuddy();
  } else {
    const order = ['workbuddy', 'antigravity', 'claude-code', 'codex', 'kimi-code', 'qoder'];
    let picked = null;
    for (const candidateHost of order) {
      try {
        const res = await collectors[candidateHost]();
        if (res.available && (res.sourceSessionId || res.deliverables.length > 0 || res.scriptsReferenced.length > 0)) {
          picked = res;
          break;
        }
        if (!picked && res.available) {
          picked = res;
        }
      } catch {
        // auto 模式下单宿主异常降级跳过，绝不阻断其余宿主采集
      }
    }
    collected = picked || {
      hostId: 'antigravity',
      available: false,
      sourceSessionId: sessionId || null,
      summary: '',
      userGoals: [],
      scriptsReferenced: [],
      deliverables: [],
      redlines: [],
      planItems: [],
    };
    sourceHost = collected.hostId;
  }

  const wsScan = await scanWorkspaceFilesReadOnly(rootReal);
  const [primaryVsDraftCard, sheetHealthAndSurrogateCard, { redlineLocksCard, tasksSeed }] = await Promise.all([
    buildPrimaryVsDraftCard(wsScan.scripts, collected.scriptsReferenced),
    buildSheetHealthCard(wsScan.workbooks),
    buildRedlineLocksAndTasks({ rootReal, markdownPlans: wsScan.markdownPlans, collected }),
  ]);

  const deliveryAnchorsCard = buildDeliveryAnchorsCard(
    wsScan.deliverables,
    collected.deliverables,
    rootReal,
  );

  const handoffId = `hoff-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
  const nowIso = new Date().toISOString();

  const bundle = {
    schemaVersion: HANDOFF_BUNDLE_SCHEMA_VERSION,
    handoffId,
    rootDigest: layout.rootDigest,
    workspaceName: basename(rootReal),
    sourceHost,
    handoffStatus: 'pending_intake',
    sourceSessionId: collected.sourceSessionId ?? null,
    openMode: normalizedOpenMode,
    createdAt: nowIso,
    updatedAt: nowIso,
    hostProbe: {
      available: Boolean(collected.available),
      summary: collected.summary || '',
      userGoals: collected.userGoals || [],
      ...(typeof collected.artifactIndexCount === 'number' ? { artifactIndexCount: collected.artifactIndexCount } : {}),
    },
    reconciliationCards: {
      primaryVsDraftCard,
      sheetHealthAndSurrogateCard,
      deliveryAnchorsCard,
      redlineLocksCard,
    },
    tasksSeed,
  };

  const handoffsDir = join(layout.runtimeDir, 'handoffs');
  await assertSafePathWithinBase(layout.safeBaseBoundary, handoffsDir);
  await mkdir(handoffsDir, { recursive: true });
  const bundleFilePath = join(handoffsDir, `${handoffId}.json`);
  await writeAtomicWithFsync(bundleFilePath, `${JSON.stringify(bundle, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
    mode: 0o644,
  });

  return {
    bundle,
    bundleFilePath,
    layout,
  };
}

function buildHandoffSeedCheckpoint(bundle, extraSecrets = []) {
  const mask = val => maskSensitiveLiterals(String(val ?? ''), { extraSecrets });
  const cards = bundle?.reconciliationCards || {};
  const lines = [
    `[外部会话接管摘要 | 来源宿主：${bundle?.sourceHost || 'unknown'} | handoffId：${bundle?.handoffId || 'inline'}]`,
  ];
  if (bundle?.hostProbe?.summary) {
    lines.push(`背景摘要：${mask(bundle.hostProbe.summary).slice(0, 400)}`);
  }
  const goals = Array.isArray(bundle?.hostProbe?.userGoals) ? bundle.hostProbe.userGoals.slice(0, 5) : [];
  if (goals.length > 0) {
    lines.push(`核心目标：${goals.map(g => mask(g).slice(0, 140)).join('；')}`);
  }
  const scripts = Array.isArray(cards.primaryVsDraftCard?.primaryScripts)
    ? cards.primaryVsDraftCard.primaryScripts.slice(0, 8)
    : (Array.isArray(cards.primaryVsDraftCard?.items) ? cards.primaryVsDraftCard.items.slice(0, 8) : []);
  if (scripts.length > 0) {
    const names = scripts.map(s => (typeof s === 'string' ? s : (s?.relPath || s?.path || s?.name || ''))).filter(Boolean);
    if (names.length > 0) lines.push(`MVP 脚本：${names.join(', ')}`);
  }
  const workbooks = Array.isArray(cards.sheetHealthAndSurrogateCard?.workbooks)
    ? cards.sheetHealthAndSurrogateCard.workbooks.slice(0, 6)
    : [];
  if (workbooks.length > 0) {
    const names = workbooks.map(w => (typeof w === 'string' ? w : (w?.relPath || w?.name || ''))).filter(Boolean);
    if (names.length > 0) lines.push(`样例表与数据：${names.join(', ')}`);
  }
  const deliverables = Array.isArray(cards.deliveryAnchorsCard?.deliverables)
    ? cards.deliveryAnchorsCard.deliverables.slice(0, 6)
    : (Array.isArray(cards.deliveryAnchorsCard?.items) ? cards.deliveryAnchorsCard.items.slice(0, 6) : []);
  if (deliverables.length > 0) {
    const names = deliverables.map(d => (typeof d === 'string' ? d : (d?.relPath || d?.path || d?.name || ''))).filter(Boolean);
    if (names.length > 0) lines.push(`交付锚点：${names.join(', ')}`);
  }
  const redlines = Array.isArray(cards.redlineLocksCard?.redlines)
    ? cards.redlineLocksCard.redlines.slice(0, 6)
    : (Array.isArray(cards.redlineLocksCard?.items) ? cards.redlineLocksCard.items.slice(0, 6) : []);
  if (redlines.length > 0) {
    const rText = redlines.map(r => mask(typeof r === 'string' ? r : (r?.rule || r?.text || r?.summary || '')).slice(0, 120)).filter(Boolean);
    if (rText.length > 0) lines.push(`已锁红线与结论：${rText.join('；')}`);
  }
  return `${lines.join('\n')}\n\n`;
}

/**
 * L3 handoff 接管为可续聊 Studio Session：
 * - 若来源宿主属于可驱动 CLI 且支持尖端原生分叉（nativeFork === 'tip_only'）、具备 sourceSessionId、
 *   处于同一规范目录（rootDigest 一致）且未切换目标宿主，则采用 native_tip_fork；
 * - 其余情形（非可驱动 IDE 如 antigravity/workbuddy/qoder、DSH 或跨目录/换宿主）生成带 MVP 脚本/样本/结论摘要的可续聊种子 Session。
 */
export async function adoptHandoffToSession({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  handoffId = null,
  bundle = null,
  targetHostId = null,
  title = null,
  role = 'primary',
  anchor = null,
  sliceTrack = null,
  extraSecrets = [],
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);

  let loadedBundle = bundle && typeof bundle === 'object' ? bundle : null;
  let bundleFilePath = null;
  if (!loadedBundle && handoffId) {
    const safeHandoffId = normalizeSliceId(handoffId);
    bundleFilePath = await assertSafePathWithinBase(
      layout.safeBaseBoundary,
      join(layout.handoffsDir, `${safeHandoffId}.json`),
    );
    const st = await lstat(bundleFilePath).catch(() => null);
    if (!st || !st.isFile() || st.isSymbolicLink()) {
      throw Object.assign(new Error(`未找到指定的 handoff 包：${safeHandoffId}`), {
        statusCode: 404,
        code: 'HANDOFF_NOT_FOUND',
      });
    }
    loadedBundle = JSON.parse(await readFile(bundleFilePath, 'utf8'));
  }
  if (!loadedBundle) {
    throw Object.assign(new Error('adoptHandoffToSession 需要提供 handoffId 或 bundle 对象。'), {
      statusCode: 400,
      code: 'INVALID_HANDOFF_INPUT',
    });
  }

  const sourceHostCap = getHostCapability(loadedBundle.sourceHost);
  const requestedTargetCap = targetHostId ? getHostCapability(targetHostId) : null;
  if (targetHostId && (!requestedTargetCap || !requestedTargetCap.drivable)) {
    throw Object.assign(
      new Error(`目标接管宿主 "${String(targetHostId)}" 不是可驱动 CLI 宿主。`),
      { statusCode: 400, code: 'UNSUPPORTED_ADOPT_HOST' },
    );
  }

  const sameCanonicalDir = !loadedBundle.rootDigest || loadedBundle.rootDigest === layout.rootDigest;
  const sameHost = !requestedTargetCap || (sourceHostCap && requestedTargetCap.hostId === sourceHostCap.hostId);
  const canNativeTipFork = Boolean(
    sourceHostCap
    && sourceHostCap.drivable
    && sourceHostCap.nativeFork === 'tip_only'
    && loadedBundle.sourceSessionId
    && sameCanonicalDir
    && sameHost,
  );

  const resolvedHostId = requestedTargetCap
    ? requestedTargetCap.hostId
    : (sourceHostCap?.drivable ? sourceHostCap.hostId : 'claude-code');
  const adoptionMode = canNativeTipFork ? 'native_tip_fork' : 'seed_session';
  const checkpointPrefix = canNativeTipFork ? '' : buildHandoffSeedCheckpoint(loadedBundle, extraSecrets);

  const nowIso = new Date().toISOString();
  const sessionId = `hoff-sess-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
  const safeRole = ['primary', 'review', 'explore'].includes(role) ? role : 'primary';
  const sessionTitle = maskSensitiveLiterals(
    String(title || loadedBundle.workspaceName || `接管会话 (${loadedBundle.sourceHost || 'external'})`).trim().slice(0, 120),
    { extraSecrets },
  );

  const sessionDoc = {
    schemaVersion: 2,
    sessionId,
    rootDigest: layout.rootDigest,
    storageRoot: layout.rootReal,
    hostId: resolvedHostId,
    hostBound: true,
    hostSessionId: null,
    role: safeRole,
    sliceTrack: sliceTrack ? String(sliceTrack) : null,
    anchor: anchor && typeof anchor === 'object' && anchor.uid
      ? { kind: String(anchor.kind || 'stage'), uid: String(anchor.uid) }
      : null,
    parentSessionId: null,
    forkedFromSessionId: null,
    forkedAtTurnIndex: null,
    pendingForkFromHostSessionId: canNativeTipFork ? String(loadedBundle.sourceSessionId) : null,
    checkpointPrefix,
    adoptionMode,
    handoffSource: {
      handoffId: loadedBundle.handoffId || null,
      sourceHost: loadedBundle.sourceHost || null,
      sourceSessionId: loadedBundle.sourceSessionId || null,
      sameCanonicalDir,
      adoptedAt: nowIso,
    },
    title: sessionTitle,
    turns: [],
    messages: [],
    clarifyTreeDraft: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const sessionFilePath = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.sessionsDir, `${sessionId}.json`),
  );
  await writeAtomicWithFsync(sessionFilePath, `${JSON.stringify(sessionDoc, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
  });

  if (bundleFilePath) {
    const updatedBundle = {
      ...loadedBundle,
      handoffStatus: 'incorporated',
      adoptedSessionId: sessionId,
      adoptionMode,
      updatedAt: nowIso,
    };
    await writeAtomicWithFsync(bundleFilePath, `${JSON.stringify(updatedBundle, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });
  }

  return {
    ok: true,
    sessionId,
    hostId: resolvedHostId,
    adoptionMode,
    canNativeTipFork,
    session: sessionDoc,
    sessionFilePath,
  };
}

/**
 * 持久化最近一次 handoff 与活动 Studio 端口索引，供 serve-sidecar-proxy 本地回环转发。
 */
export async function writeLatestHandoffPointer({
  homeDir = homedir(),
  handoffId,
  rootDigest,
  port,
} = {}) {
  const paths = resolveDefaultStudioPaths({ homeDir });
  await assertSafePathWithinBase(paths.homeDir, paths.prefsDir);
  await mkdir(paths.prefsDir, { recursive: true });
  const pointerPath = join(paths.prefsDir, 'latest-handoff.json');
  const doc = {
    schemaVersion: 1,
    handoffId,
    rootDigest,
    port,
    updatedAt: new Date().toISOString(),
  };
  await writeAtomicWithFsync(pointerPath, `${JSON.stringify(doc, null, 2)}\n`, {
    baseDir: paths.homeDir,
    mode: 0o644,
  });
  return pointerPath;
}

function probeHealth(port, timeoutMs = 1000) {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return Promise.resolve(false);
  return new Promise(resolveProbe => {
    const req = httpRequest(
      { host: '127.0.0.1', port, path: '/api/health', method: 'GET', timeout: timeoutMs },
      res => {
        res.resume();
        resolveProbe(res.statusCode === 200);
      },
    );
    req.on('error', () => resolveProbe(false));
    req.on('timeout', () => { req.destroy(); resolveProbe(false); });
    req.end();
  });
}

async function resolveActiveStudioTarget({ homeDir = homedir(), targetPort = null } = {}) {
  if (Number.isInteger(targetPort) && targetPort > 0) {
    return { port: targetPort, handoffId: null };
  }
  const paths = resolveDefaultStudioPaths({ homeDir });
  const pointerPath = join(paths.prefsDir, 'latest-handoff.json');
  try {
    if (await isSafeRegularFileNoSymlink(pointerPath)) {
      const ptr = JSON.parse(await readFile(pointerPath, 'utf8'));
      if (Number.isInteger(ptr?.port) && (await probeHealth(ptr.port))) {
        return { port: ptr.port, handoffId: ptr.handoffId || null };
      }
    }
  } catch {}

  try {
    if (await isSafeDirNoSymlink(paths.daemonsIndexDir)) {
      const ents = await readdir(paths.daemonsIndexDir, { withFileTypes: true });
      for (const ent of ents) {
        if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
        const p = join(paths.daemonsIndexDir, ent.name);
        if (!(await isSafeRegularFileNoSymlink(p))) continue;
        const doc = JSON.parse(await readFile(p, 'utf8'));
        if (Number.isInteger(doc?.port) && (await probeHealth(doc.port))) {
          return { port: doc.port, handoffId: null };
        }
      }
    }
  } catch {}

  if (await probeHealth(57630)) {
    return { port: 57630, handoffId: null };
  }
  return { port: null, handoffId: null };
}

/**
 * 启动 Sidecar 轻量本地回环代理（serve-sidecar-proxy）：仅监听 127.0.0.1 并透明转发至活动 Studio 端口。
 */
export async function startSidecarProxyServer({
  port = 0,
  targetPort = null,
  homeDir = homedir(),
} = {}) {
  const initialTarget = await resolveActiveStudioTarget({ homeDir, targetPort });

  const server = createServer(async (req, res) => {
    req.pause();
    const boundAddr = server.address();
    const actualProxyPort = typeof boundAddr === 'object' && boundAddr ? boundAddr.port : port;
    const methodUpper = String(req.method || 'GET').toUpperCase();
    const isReadMethod = methodUpper === 'GET' || methodUpper === 'HEAD' || methodUpper === 'OPTIONS';

    const rawOrigin = req.headers.origin;
    let hasValidInboundOrigin = false;
    if (rawOrigin !== undefined) {
      const trimmedOrigin = typeof rawOrigin === 'string' ? rawOrigin.trim() : '';
      let originAllowed = false;
      if (trimmedOrigin && trimmedOrigin.toLowerCase() !== 'null') {
        try {
          const parsedOrigin = new URL(trimmedOrigin);
          const originHost = parsedOrigin.hostname.toLowerCase();
          const originPort = parsedOrigin.port
            ? Number(parsedOrigin.port)
            : (parsedOrigin.protocol === 'https:' ? 443 : 80);
          originAllowed = parsedOrigin.protocol === 'http:'
            && parsedOrigin.origin === trimmedOrigin
            && (originHost === '127.0.0.1' || originHost === 'localhost')
            && Number(actualProxyPort) > 0
            && originPort === Number(actualProxyPort);
        } catch {
          originAllowed = false;
        }
      }
      if (!originAllowed) {
        req.resume();
        res.writeHead(403, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(JSON.stringify({
          ok: false,
          code: 'FORBIDDEN_ORIGIN',
          error: 'Sidecar 代理已拒绝非同端口本地回环 Origin 请求。',
        }));
        return;
      }
      hasValidInboundOrigin = true;
    }

    const rawSecFetchSite = req.headers['sec-fetch-site'];
    if (rawSecFetchSite !== undefined) {
      const sfs = typeof rawSecFetchSite === 'string' ? rawSecFetchSite.trim().toLowerCase() : '';
      const allowedSfs = isReadMethod ? (sfs === 'same-origin' || sfs === 'none') : (sfs === 'same-origin');
      if (!allowedSfs) {
        req.resume();
        res.writeHead(403, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(JSON.stringify({
          ok: false,
          code: 'FORBIDDEN_SEC_FETCH_SITE',
          error: 'Sidecar 代理已拒绝跨站 Sec-Fetch-Site 请求。',
        }));
        return;
      }
    }

    const resolved = await resolveActiveStudioTarget({ homeDir, targetPort });
    if (!resolved.port) {
      req.resume();
      res.writeHead(503, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end('<!doctype html><meta charset="utf-8"><title>Skill Family Studio Sidecar</title><p>当前未检测到运行中的 Skill Family Studio 控制台，请执行 /skill-family-studio 接力命令拉起服务。</p>');
      return;
    }

    let forwardPath = req.url || '/?embed=1';
    try {
      const u = new URL(forwardPath, 'http://127.0.0.1');
      if (u.pathname === '/' && !u.searchParams.has('embed')) {
        u.searchParams.set('embed', '1');
      }
      if (u.pathname === '/' && resolved.handoffId && !u.searchParams.has('handoff')) {
        u.searchParams.set('handoff', resolved.handoffId);
      }
      forwardPath = `${u.pathname}${u.search}`;
    } catch {}

    const forwardHeaders = {
      ...req.headers,
      host: `127.0.0.1:${resolved.port}`,
    };
    if (hasValidInboundOrigin) {
      forwardHeaders.origin = `http://127.0.0.1:${resolved.port}`;
    }
    if (typeof req.headers.referer === 'string' && req.headers.referer.trim()) {
      try {
        const refUrl = new URL(req.headers.referer.trim());
        const refHost = refUrl.hostname.toLowerCase();
        const refPort = refUrl.port
          ? Number(refUrl.port)
          : (refUrl.protocol === 'https:' ? 443 : 80);
        if (
          refUrl.protocol === 'http:'
          && (refHost === '127.0.0.1' || refHost === 'localhost')
          && Number(actualProxyPort) > 0
          && refPort === Number(actualProxyPort)
        ) {
          forwardHeaders.referer = `http://127.0.0.1:${resolved.port}${refUrl.pathname}${refUrl.search}${refUrl.hash}`;
        }
      } catch {}
    }

    const upstreamReq = httpRequest(
      {
        host: '127.0.0.1',
        port: resolved.port,
        method: req.method || 'GET',
        path: forwardPath,
        headers: forwardHeaders,
      },
      upstreamRes => {
        res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      },
    );

    upstreamReq.on('error', err => {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err?.message || 'sidecar_proxy_upstream_error' }));
      } else {
        res.destroy();
      }
    });

    req.pipe(upstreamReq);
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  const boundPort = typeof addr === 'object' && addr ? addr.port : port;
  return {
    port: boundPort,
    targetPort: initialTarget.port,
    url: `http://127.0.0.1:${boundPort}/?embed=1`,
    close: () => new Promise(resolveClose => server.close(() => resolveClose())),
  };
}
