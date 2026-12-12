// @feature STU006
// @feature STU003
// 外部 IDE 只读编队共享常量、脱敏净化与路径/时间/有界文件读取工具

import { lstat, open } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { cleanInlinePlain, sanitizePublicText, stripSafeHtmlTags } from '../markdown-render.mjs';

export const AG_WRITE_TOOLS = new Set([
  'edit_file',
  'write_file',
  'multi_edit',
  'replace_file_content',
  'multi_replace_file_content',
  'create_file',
  'delete_file',
]);
export const CLAUDE_WRITE_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
export const UUID_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const GENERIC_PATH_SEGMENTS_RE = /^(?:Volumes|Users|home|source|private|tmp|var|Library|System|src|test|tests|bin|dist|lib|docs|artifacts|packages|node_modules)$/i;

export const MAX_FLEET_JSON_BYTES = 8 * 1024 * 1024;
export const SENSITIVE_PATH_RE = /(?:^|[\\/])(?:\.ssh|\.gnupg|\.aws|\.kube|\.docker|\.netrc|\.npmrc|\.pypirc|\.git-credentials|keychains|\.env(?:\.[^\\/]+)?)(?:$|[\\/])/i;
export const SECRET_TOKEN_RE = /(?:-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----|[A-Za-z0-9+/=\r\n]{16,})?|[Aa]uthorization:\s*[Bb]asic\s+[A-Za-z0-9+/=]{6,}|(?:https?|wss?):\/\/[^\s/@:]+:[^\s/@]+@|(?:AKIA|ASIA)[0-9A-Z]{16}|sk_live_[A-Za-z0-9_-]{12,}|glpat-[A-Za-z0-9_-]{12,}|sk-(?:proj|ant|svcacct)-[A-Za-z0-9_-]{16,}|sk-(?=[A-Za-z0-9_-]*(?:\d|[A-Z]|_))[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9]{16,}|npm_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|AIza[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{12,}|[Bb]earer\s+[A-Za-z0-9._~+/=-]{12,})/g;

export const HOST_ZH = {
  sandbox: '沙箱演练',
  antigravity: 'Antigravity',
  claude: 'Claude Code',
  codex: 'Codex',
  'kimi-code': 'Kimi Code',
  local: '本地快照',
};

/**
 * 外部 IDE 只读编队数据源标识：
 * 明确限定 session-fleet.mjs 仅用于扫描外部 IDE（Antigravity / Claude / Codex / Kimi）只读轨迹，
 * 严禁混入 Studio 左栏可续聊 Session 列表；接管为可续聊会话须显式经 L3 adoptHandoffToSession 派生。
 */
export const FLEET_DATA_SOURCE_ROLE = 'external_ide_readonly_fleet';

export function sanitizeFleetText(value) {
  return sanitizePublicText(String(value ?? '')).replace(SECRET_TOKEN_RE, '<REDACTED_TOKEN>');
}

export function tryUnwrapJsonString(val) {
  if (typeof val !== 'string') return val === undefined || val === null ? '' : String(val);
  const trimmed = val.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string') return parsed;
    } catch {}
  }
  return val;
}

export function cleanFleetTitleText(value) {
  return cleanInlinePlain(sanitizeFleetText(value))
    .replace(/^[#\s>*-]+/, '')
    .replace(/\*{2,}/g, '')
    .trim();
}

export function summarizeDutyFromPrompt(rawPrompt, fallback = '子智能体专项任务') {
  const sanitized = stripSafeHtmlTags(
    sanitizeFleetText(rawPrompt)
      .replace(/<\/?(?:CONTEXT_SUMMARY|subagent_reminder|user_rules|messaging|artifacts|guidelines|instructions|system|task)[^>]*>/gi, ' '),
    ' ',
  );
  const lines = sanitized
    .split(/\r?\n/)
    .map(l => cleanInlinePlain(l).replace(/^[#\s>*-]+/, '').trim())
    .filter(Boolean);
  const firstLine = lines.find(l => l.length > 3) || lines[0] || '';
  if (!firstLine) return fallback;
  const normalized = firstLine.replace(/\s+/g, ' ').replace(/\*{2,}/g, '').trim();
  return normalized.length > 42 ? `${normalized.slice(0, 41).replace(/\*{1,2}$/, '').trim()}…` : normalized;
}

export function inferRoleBadge(label, isRoot, isReviewer) {
  if (isRoot) return '主控';
  if (isReviewer || /审阅|复核|review|audit/i.test(label)) return '审阅';
  if (/前端|UI|界面|css|交互/i.test(label)) return '前端';
  if (/测试|核验|浏览器|e2e|test/i.test(label)) return '核验';
  if (/手册|文档|故事|guide|doc/i.test(label)) return '文档';
  if (/架构|引擎|对齐|后端|setup|fleet/i.test(label)) return '架构';
  return '执行';
}

export function trimPartialEdgeLines(text, { dropFirst = false, dropLast = false } = {}) {
  let out = text;
  if (dropFirst) {
    const firstNl = out.indexOf('\n');
    out = firstNl === -1 ? '' : out.slice(firstNl + 1);
  }
  if (dropLast) {
    const lastNl = out.lastIndexOf('\n');
    if (lastNl !== -1) out = out.slice(0, lastNl);
  }
  return out
    .split(/\r?\n/)
    .map(l => l.trimEnd())
    .filter(l => l.trim().length > 0);
}

export async function readWindowUtf8(fh, offset, length) {
  if (length <= 0) return '';
  const buf = Buffer.allocUnsafe(length);
  let totalRead = 0;
  while (totalRead < length) {
    const { bytesRead } = await fh.read(buf, totalRead, length - totalRead, offset + totalRead);
    if (!bytesRead) break;
    totalRead += bytesRead;
  }
  return buf.subarray(0, totalRead).toString('utf8');
}

export async function readJsonlLinesBounded(filePath, maxBytes = 2_500_000, maxLines = 1800) {
  if (SENSITIVE_PATH_RE.test(filePath)) return [];
  let st;
  try { st = await lstat(filePath); } catch { return []; }
  if (!st.isFile() || st.isSymbolicLink() || st.size <= 0) return [];
  const capBytes = Math.max(4096, maxBytes);
  const capLines = Math.max(4, maxLines);
  const headTarget = Math.max(1, Math.floor(capLines * 0.35));
  let fh;
  try {
    fh = await open(filePath, 'r');
    if (st.size <= capBytes) {
      const fullText = await readWindowUtf8(fh, 0, st.size);
      const allLines = trimPartialEdgeLines(fullText);
      if (allLines.length <= capLines) return allLines;
      const tailTarget = capLines - headTarget;
      return [...allLines.slice(0, headTarget), ...allLines.slice(-tailTarget)];
    }
    const headBytes = Math.max(2048, Math.floor(capBytes * 0.35));
    const tailBytes = Math.max(2048, capBytes - headBytes);
    const tailOffset = Math.max(headBytes, st.size - tailBytes);
    const headText = await readWindowUtf8(fh, 0, Math.min(headBytes, st.size));
    const tailText = await readWindowUtf8(fh, tailOffset, st.size - tailOffset);
    const headLines = trimPartialEdgeLines(headText, { dropFirst: false, dropLast: true });
    const tailLines = trimPartialEdgeLines(tailText, { dropFirst: tailOffset > 0, dropLast: false });
    const keptHead = headLines.slice(0, headTarget);
    const tailBudget = Math.max(1, capLines - keptHead.length);
    const keptTail = tailLines.slice(-tailBudget);
    return [...keptHead, ...keptTail];
  } catch {
    return [];
  } finally {
    await fh?.close().catch(() => {});
  }
}

export function normalizeExtractedPath(rawVal, cwd = '') {
  let s = tryUnwrapJsonString(rawVal);
  if (typeof s !== 'string') return '';
  s = s.trim().replace(/^["'`]+|["'`]+$/g, '').trim();
  if (!s || /^https?:\/\//i.test(s) || s.startsWith('<')) return '';
  s = s.replace(/\\+/g, '/');
  if (SENSITIVE_PATH_RE.test(s)) return '';
  if (/\.gemini\/antigravity\/brain\//i.test(s)) return '';
  if (cwd && !isAbsolute(s)) {
    const cleanCwd = String(cwd).trim();
    if (cleanCwd && !cleanCwd.startsWith('<')) {
      s = resolve(cleanCwd, s).replace(/\\+/g, '/');
    }
  }
  return s;
}

export function collectHintSegmentsFromPath(rawPath, workspaceHints) {
  const clean = String(rawPath || '').replace(/\\+/g, '/').replace(/["'`),.;:\]]+$/, '');
  const parts = clean.split('/').map(s => s.trim()).filter(Boolean);
  let best = '';
  for (let i = 0; i < parts.length; i += 1) {
    const seg = parts[i];
    if (GENERIC_PATH_SEGMENTS_RE.test(seg) || seg.startsWith('.')) continue;
    if (i === parts.length - 1 && /\.[a-z0-9]{1,8}$/i.test(seg)) continue;
    if (/^[A-Za-z0-9._-]+$/.test(seg)) {
      workspaceHints.add(seg);
      best = seg;
    }
  }
  return best;
}

export function toIsoTimestamp(val) {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    return new Date(val).toISOString();
  }
  if (typeof val === 'string' && val.trim()) {
    return val.trim();
  }
  return null;
}

export function stripSystemTags(raw) {
  return String(raw ?? '')
    .replace(/<\/?(?:CONTEXT_SUMMARY|subagent_reminder|user_rules|messaging|artifacts|guidelines|instructions|system|task)[^>]*>/gi, ' ')
    .replace(/^(?:RESUMING MY OWN TASK IN PROGRESS\.?|The user requests above[^.]*\.)/i, ' ')
    .replace(/\[(?:Message|truncated[^\]]*)\]/gi, ' ');
}

export function enrichSummaryText(raw, fallback) {
  const cleaned = cleanInlinePlain(stripSystemTags(raw));
  if (cleaned.length >= 16) {
    return cleaned.length > 96 ? `${cleaned.slice(0, 92).replace(/[，、；：,\s*]+$/, '')}…` : cleaned;
  }
  return fallback;
}

export function extractDistinctFollowup(raw, titleText, fallback) {
  const baseTitle = cleanFleetTitleText(titleText).replace(/…$/, '');
  const lines = stripSystemTags(raw)
    .split(/\r?\n/)
    .map(l => cleanInlinePlain(l).replace(/^[#\s>*-]+/, '').trim())
    .filter(Boolean);
  const restLines = lines.filter((ln, idx) => !(idx === 0 && baseTitle && (ln.startsWith(baseTitle) || baseTitle.startsWith(ln))));
  const joinedRest = restLines.join(' ').trim();
  if (joinedRest.length >= 14 && (!baseTitle || joinedRest !== baseTitle)) {
    return joinedRest.length > 96 ? `${joinedRest.slice(0, 92).replace(/[，、；：,\s*]+$/, '')}…` : joinedRest;
  }
  const singleClean = cleanInlinePlain(stripSystemTags(raw));
  if (baseTitle && singleClean.startsWith(baseTitle)) {
    const tail = singleClean.slice(baseTitle.length).replace(/^[：:，,。；;\u00b7\-\s]+/, '').trim();
    if (tail.length >= 14) {
      return tail.length > 96 ? `${tail.slice(0, 92).replace(/[，、；：,\s*]+$/, '')}…` : tail;
    }
    return fallback;
  }
  return enrichSummaryText(raw, fallback);
}
