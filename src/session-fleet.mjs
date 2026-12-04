// @feature STU006
// @feature STU003

import { lstat, open, readdir, readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { cleanInlinePlain, sanitizePublicText } from './markdown-render.mjs';

const AG_WRITE_TOOLS = new Set([
  'edit_file',
  'write_file',
  'multi_edit',
  'replace_file_content',
  'multi_replace_file_content',
  'create_file',
  'delete_file',
]);
const CLAUDE_WRITE_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const UUID_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GENERIC_PATH_SEGMENTS_RE = /^(?:Volumes|Users|home|source|private|tmp|var|Library|System|src|test|tests|bin|dist|lib|docs|artifacts|packages|node_modules)$/i;

const MAX_FLEET_JSON_BYTES = 8 * 1024 * 1024;
const SENSITIVE_PATH_RE = /(?:^|[\\/])(?:\.ssh|\.gnupg|\.aws|\.kube|\.docker|\.netrc|\.npmrc|\.pypirc|\.git-credentials|keychains|\.env(?:\.[^\\/]+)?)(?:$|[\\/])/i;
const SECRET_TOKEN_RE = /(?:-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----|[A-Za-z0-9+/=\r\n]{16,})?|[Aa]uthorization:\s*[Bb]asic\s+[A-Za-z0-9+/=]{6,}|(?:https?|wss?):\/\/[^\s/@:]+:[^\s/@]+@|(?:AKIA|ASIA)[0-9A-Z]{16}|sk_live_[A-Za-z0-9_-]{12,}|glpat-[A-Za-z0-9_-]{12,}|sk-(?:proj|ant|svcacct)-[A-Za-z0-9_-]{16,}|sk-(?=[A-Za-z0-9_-]*(?:\d|[A-Z]|_))[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9]{16,}|npm_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|AIza[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{12,}|[Bb]earer\s+[A-Za-z0-9._~+/=-]{12,})/g;

/**
 * 外部 IDE 只读编队数据源标识：
 * 明确限定 session-fleet.mjs 仅用于扫描外部 IDE（Antigravity / Claude / Codex / Kimi）只读轨迹，
 * 严禁混入 Studio 左栏可续聊 Session 列表；接管为可续聊会话须显式经 L3 adoptHandoffToSession 派生。
 */
export const FLEET_DATA_SOURCE_ROLE = 'external_ide_readonly_fleet';

export function sanitizeFleetText(value) {
  return sanitizePublicText(String(value ?? '')).replace(SECRET_TOKEN_RE, '<REDACTED_TOKEN>');
}

function tryUnwrapJsonString(val) {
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

function cleanFleetTitleText(value) {
  return cleanInlinePlain(sanitizeFleetText(value))
    .replace(/^[#\s>*-]+/, '')
    .replace(/\*{2,}/g, '')
    .trim();
}

function summarizeDutyFromPrompt(rawPrompt, fallback = '子智能体专项任务') {
  const sanitized = sanitizeFleetText(rawPrompt)
    .replace(/<\/?(?:CONTEXT_SUMMARY|subagent_reminder|user_rules|messaging|artifacts|guidelines|instructions|system|task)[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  const lines = sanitized
    .split(/\r?\n/)
    .map(l => cleanInlinePlain(l).replace(/^[#\s>*-]+/, '').trim())
    .filter(Boolean);
  const firstLine = lines.find(l => l.length > 3) || lines[0] || '';
  if (!firstLine) return fallback;
  const normalized = firstLine.replace(/\s+/g, ' ').replace(/\*{2,}/g, '').trim();
  return normalized.length > 42 ? `${normalized.slice(0, 41).replace(/\*{1,2}$/, '').trim()}…` : normalized;
}

function inferRoleBadge(label, isRoot, isReviewer) {
  if (isRoot) return '主控';
  if (isReviewer || /审阅|复核|review|audit/i.test(label)) return '审阅';
  if (/前端|UI|界面|css|交互/i.test(label)) return '前端';
  if (/测试|核验|浏览器|e2e|test/i.test(label)) return '核验';
  if (/手册|文档|故事|guide|doc/i.test(label)) return '文档';
  if (/架构|引擎|对齐|后端|setup|fleet/i.test(label)) return '架构';
  return '执行';
}

function trimPartialEdgeLines(text, { dropFirst = false, dropLast = false } = {}) {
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

async function readWindowUtf8(fh, offset, length) {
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

async function readJsonlLinesBounded(filePath, maxBytes = 2_500_000, maxLines = 1800) {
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

function normalizeExtractedPath(rawVal, cwd = '') {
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

function collectHintSegmentsFromPath(rawPath, workspaceHints) {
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

function toIsoTimestamp(val) {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    return new Date(val).toISOString();
  }
  if (typeof val === 'string' && val.trim()) {
    return val.trim();
  }
  return null;
}

export function parseAntigravityTranscript(rawLines, conversationId) {
  const lines = Array.isArray(rawLines) ? rawLines : String(rawLines ?? '').split(/\r?\n/).filter(Boolean);
  let model = '';
  let startedAt = null;
  let updatedAt = null;
  let steps = 0;
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let lastTurnUsage = null;
  let sawPlannerResponse = false;
  let lastStepStatus = 'DONE';
  let userPrompt = '';
  let callerId = null;
  let workspaceHint = '';
  const workspaceHints = new Set();
  const rawWritePaths = new Set();

  const addHintSegments = rawPath => {
    const seg = collectHintSegmentsFromPath(rawPath, workspaceHints);
    if (seg) workspaceHint = seg;
  };

  const pendingSubagentInvokes = [];
  const spawnedChildren = [];
  const sentMessages = [];
  const receivedMessages = [];

  for (const raw of lines) {
    let rec;
    try { rec = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { continue; }
    if (!rec || typeof rec !== 'object') continue;
    steps += 1;
    if (rec.created_at) {
      if (!startedAt) startedAt = rec.created_at;
      updatedAt = rec.created_at;
    }
    if (rec.status) lastStepStatus = String(rec.status).toUpperCase();
    if (rec.model) model = String(rec.model);
    if (rec.type === 'PLANNER_RESPONSE') sawPlannerResponse = true;

    const hasIn = Number.isFinite(rec.input_tokens);
    const hasCache = Number.isFinite(rec.cache_read_tokens);
    const hasOut = Number.isFinite(rec.output_tokens);
    if (hasIn) inputTokens += rec.input_tokens;
    if (hasCache) cacheReadTokens += rec.cache_read_tokens;
    if (hasOut) outputTokens += rec.output_tokens;
    if (hasIn || hasCache || hasOut) {
      const turnIn = hasIn ? Math.max(0, rec.input_tokens) : 0;
      const turnCache = hasCache ? Math.max(0, rec.cache_read_tokens) : 0;
      const turnOut = hasOut ? Math.max(0, rec.output_tokens) : 0;
      const turnOcc = turnIn + turnCache + turnOut;
      if (turnOcc > 0) {
        lastTurnUsage = {
          inputTokens: turnIn,
          cacheReadTokens: turnCache,
          outputTokens: turnOut,
          occupancyTokens: turnOcc,
        };
      }
    }

    const content = typeof rec.content === 'string' ? rec.content : '';
    if (content) {
      const wsMatches = content.matchAll(/\/source\/([^\s"'`<>]+)/g);
      for (const m of wsMatches) addHintSegments(m[1]);
    }

    if (rec.type === 'USER_INPUT' && !userPrompt && content) {
      const ur = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(content);
      userPrompt = sanitizeFleetText((ur ? ur[1] : content).slice(0, 1200));
    }

    if (rec.type === 'SYSTEM_MESSAGE' && content) {
      const msgMatches = [...content.matchAll(/\[Message\]\s+timestamp=([^\s]+)\s+sender=([^\s]+)\s+priority=[^\s]+\s+content=([\s\S]*?)(?=(?:\n\d+\.\s+\[Message\]|\n<\/SYSTEM_MESSAGE>|$))/g)];
      for (const m of msgMatches) {
        const sender = m[2].trim();
        const bodyText = sanitizeFleetText(m[3].trim());
        const isKnownChild = spawnedChildren.some(ch => ch.childId === sender);
        if (!callerId && !sawPlannerResponse && !isKnownChild && (steps <= 2 || !userPrompt)) {
          callerId = sender;
          if (!userPrompt) userPrompt = bodyText.slice(0, 2000);
        } else {
          receivedMessages.push({
            seq: rec.step_index ?? steps,
            time: m[1].trim() || rec.created_at || updatedAt,
            from: sender,
            to: conversationId,
            kind: 'report',
            kindLabel: '完成回报',
            body: bodyText.slice(0, 4000),
          });
        }
      }
    }

    for (const tc of Array.isArray(rec.tool_calls) ? rec.tool_calls : []) {
      const name = tc?.name;
      const args = tc?.args && typeof tc.args === 'object' ? tc.args : {};
      if (name === 'invoke_subagent') {
        const promptText = sanitizeFleetText(tryUnwrapJsonString(args.Prompt || args.Task || ''));
        const explicitName = cleanFleetTitleText(tryUnwrapJsonString(args.Role || args.Name || args.SubagentName || ''));
        pendingSubagentInvokes.push({
          seq: rec.step_index ?? steps,
          time: rec.created_at || updatedAt,
          model: sanitizeFleetText(tryUnwrapJsonString(args.Model || '')),
          duty: explicitName || summarizeDutyFromPrompt(promptText),
          prompt: promptText.slice(0, 4000),
        });
      } else if (name === 'send_message') {
        const recipient = sanitizeFleetText(tryUnwrapJsonString(args.Recipient || '')).trim();
        const body = sanitizeFleetText(tryUnwrapJsonString(args.Message || '')).trim();
        if (recipient && body) {
          sentMessages.push({
            seq: rec.step_index ?? steps,
            time: rec.created_at || updatedAt,
            from: conversationId,
            to: recipient,
            kind: 'message',
            kindLabel: '协作消息',
            body: body.slice(0, 4000),
          });
        }
      } else if (AG_WRITE_TOOLS.has(name)) {
        const rawTarget = args.Path ?? args.TargetFile ?? args.file_path ?? args.path ?? '';
        const wp = normalizeExtractedPath(rawTarget);
        if (wp) {
          rawWritePaths.add(wp);
          addHintSegments(wp);
        }
      }
    }

    if (rec.type === 'GENERIC' && content.includes('Created the following subagent:')) {
      const idx = content.indexOf('Created the following subagent:');
      const braceStart = content.indexOf('{', idx);
      const braceEnd = braceStart >= 0 ? content.indexOf('\n}', braceStart) : -1;
      if (braceStart >= 0 && braceEnd > braceStart) {
        try {
          const info = JSON.parse(content.slice(braceStart, braceEnd + 2));
          if (info?.conversationId) {
            const matchedInvoke = pendingSubagentInvokes.shift() || {
              seq: rec.step_index ?? steps,
              time: rec.created_at || updatedAt,
              model: '',
              duty: '派生子会话任务',
              prompt: '',
            };
            const wsUris = Array.isArray(info.workspaceUris) ? info.workspaceUris.map(u => String(u ?? '')) : [];
            if (wsUris[0]) {
              try { addHintSegments(decodeURIComponent(wsUris[0])); } catch { addHintSegments(wsUris[0]); }
            }
            spawnedChildren.push({
              childId: String(info.conversationId),
              seq: matchedInvoke.seq,
              time: matchedInvoke.time || rec.created_at || updatedAt,
              model: matchedInvoke.model,
              duty: matchedInvoke.duty,
              prompt: matchedInvoke.prompt,
            });
          }
        } catch {}
      }
    }
  }

  const startMs = startedAt ? Date.parse(startedAt) : NaN;
  const endMs = updatedAt ? Date.parse(updatedAt) : NaN;
  const durationMs = Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, endMs - startMs) : 0;
  const totalTokens = inputTokens + cacheReadTokens + outputTokens;
  const occupancyTokens = lastTurnUsage?.occupancyTokens ?? 0;
  const status = lastStepStatus === 'RUNNING' ? 'running' : 'completed';

  return {
    id: conversationId,
    host: 'antigravity',
    model: model || 'unknown',
    startedAt,
    updatedAt,
    durationMs,
    steps,
    status,
    tokens: { input: inputTokens, cacheRead: cacheReadTokens, output: outputTokens, total: totalTokens },
    occupancyTokens,
    latestTurnUsage: lastTurnUsage,
    writePaths: [...rawWritePaths],
    callerId,
    workspaceHint,
    workspaceHints: [...workspaceHints],
    duty: summarizeDutyFromPrompt(userPrompt, '协调会话'),
    prompt: userPrompt,
    spawnedChildren,
    sentMessages,
    receivedMessages,
  };
}

function buildFamilyFromParsedSessions(rootSess, byId) {
  const agents = [];
  const delegations = [];
  const events = [];
  const visited = new Set();
  const aggregatedHints = new Set(rootSess.workspaceHints || []);

  const walk = (sess, parentId, depth, idxHue, inheritedDuty, inheritedPrompt) => {
    if (!sess || visited.has(sess.id)) return;
    visited.add(sess.id);
    for (const h of sess.workspaceHints || []) aggregatedHints.add(h);
    const isRoot = parentId === null;
    const displayTitle = isRoot ? (sess.duty || '主控协调会话') : (inheritedDuty || sess.duty || `子会话 ${sess.id.slice(0, 6)}`);
    const isReviewer = /审阅|复核|review|audit/i.test(displayTitle);
    const role = isRoot ? 'coordinator' : (isReviewer ? 'reviewer' : 'subagent');
    const sessWritePaths = Array.isArray(sess.writePaths) ? [...sess.writePaths] : [];
    agents.push({
      id: sess.id,
      parentId,
      depth,
      name: sanitizeFleetText(displayTitle),
      role,
      roleShort: inferRoleBadge(displayTitle, isRoot, isReviewer),
      hueIndex: isRoot ? 0 : idxHue,
      model: sanitizeFleetText(sess.model || 'unknown'),
      status: sess.status || 'completed',
      startedAt: sess.startedAt,
      updatedAt: sess.updatedAt,
      durationMs: sess.durationMs || 0,
      steps: sess.steps || 0,
      tokens: sess.tokens || { input: 0, cacheRead: 0, output: 0, total: 0 },
      occupancyTokens: sess.occupancyTokens ?? sess.latestTurnUsage?.occupancyTokens ?? 0,
      latestTurnUsage: sess.latestTurnUsage || null,
      writePaths: sessWritePaths,
      loadPercent: 0,
      duty: sanitizeFleetText(displayTitle),
      prompt: sanitizeFleetText(inheritedPrompt || sess.prompt || ''),
      executionMode: isRoot ? '主控协调' : (isReviewer ? '只读独立复核' : '后台独立子会话'),
    });

    for (let i = 0; i < (sess.spawnedChildren || []).length; i += 1) {
      const ch = sess.spawnedChildren[i];
      const childSess = byId.get(ch.childId);
      const childStatus = childSess ? childSess.status : 'completed';
      delegations.push({
        id: `del:${sess.id}:${ch.childId}:${ch.seq}`,
        seq: ch.seq,
        time: ch.time,
        from: sess.id,
        to: ch.childId,
        label: sanitizeFleetText(ch.duty),
        mode: /审阅|复核|review/i.test(ch.duty) ? 'reviewer' : 'subagent',
        status: childStatus === 'running' ? 'in_progress' : 'completed',
        prompt: sanitizeFleetText(ch.prompt),
      });
      events.push({
        id: `ev-del:${sess.id}:${ch.childId}:${ch.seq}`,
        seq: ch.seq,
        time: ch.time,
        kind: 'delegation',
        kindLabel: '子会话委派',
        from: sess.id,
        to: ch.childId,
        duty: sanitizeFleetText(ch.duty),
        executionMode: /审阅|复核|review/i.test(ch.duty) ? '只读独立复核' : '后台独立子会话',
        summary: sanitizeFleetText(ch.duty),
        body: sanitizeFleetText(ch.prompt),
        note: '来自父会话日志的创建与首次委派记录。',
      });
      if (childSess) {
        walk(childSess, sess.id, depth + 1, (idxHue + i + 1) % 8, ch.duty, ch.prompt);
      } else {
        agents.push({
          id: ch.childId,
          parentId: sess.id,
          depth: depth + 1,
          name: sanitizeFleetText(ch.duty || `子会话 ${ch.childId.slice(0, 6)}`),
          role: 'subagent',
          roleShort: inferRoleBadge(ch.duty, false, false),
          hueIndex: (idxHue + i + 1) % 8,
          model: sanitizeFleetText(ch.model || sess.model || 'inherit'),
          status: 'completed',
          startedAt: ch.time,
          updatedAt: ch.time,
          durationMs: 0,
          steps: 1,
          tokens: { input: 0, cacheRead: 0, output: 0, total: 0 },
          occupancyTokens: 0,
          latestTurnUsage: null,
          writePaths: [],
          loadPercent: 0,
          duty: sanitizeFleetText(ch.duty),
          prompt: sanitizeFleetText(ch.prompt),
          executionMode: '后台独立子会话',
        });
      }
    }

    for (const m of sess.sentMessages || []) {
      events.push({
        id: `ev-msg:${m.from}:${m.to}:${m.seq}`,
        seq: m.seq,
        time: m.time,
        kind: 'message',
        kindLabel: '续派/协作消息',
        from: m.from,
        to: m.to,
        duty: '会话间消息传递',
        executionMode: '实时消息路由',
        summary: sanitizeFleetText(m.body.slice(0, 120)),
        body: sanitizeFleetText(m.body),
        note: '父/子会话通过 send_message 发送的上下文指令或同步结果。',
      });
    }

    for (const r of sess.receivedMessages || []) {
      events.push({
        id: `ev-rep:${r.from}:${r.to}:${r.seq}`,
        seq: r.seq,
        time: r.time,
        kind: 'report',
        kindLabel: '完成回报',
        from: r.from,
        to: r.to,
        duty: '阶段性或终态完成回报',
        executionMode: '异步事件唤醒',
        summary: sanitizeFleetText(r.body.slice(0, 120)),
        body: sanitizeFleetText(r.body),
        note: '子会话完成后回传至主控会话的最终结果与证据摘要。',
      });
    }
  };

  walk(rootSess, null, 0, 0, rootSess.duty, rootSess.prompt);

  const totalTokens = agents.reduce((s, a) => s + (a.tokens?.total || 0), 0);
  for (const a of agents) {
    a.loadPercent = totalTokens > 0 ? Number((((a.tokens?.total || 0) / totalTokens) * 100).toFixed(1)) : 0;
  }
  events.sort((a, b) => Date.parse(a.time || 0) - Date.parse(b.time || 0) || (a.seq ?? 0) - (b.seq ?? 0));

  return {
    id: `ag:${rootSess.id}`,
    host: 'antigravity',
    title: sanitizeFleetText(rootSess.duty || `Antigravity 会话 ${rootSess.id.slice(0, 8)}`),
    repoHint: sanitizeFleetText(rootSess.workspaceHint || ''),
    workspaceHints: [...aggregatedHints],
    startedAt: rootSess.startedAt,
    updatedAt: rootSess.updatedAt,
    summary: {
      totalAgents: agents.length,
      runningAgents: agents.filter(a => a.status === 'running').length,
      totalDelegations: delegations.length,
      totalMessages: events.length,
      totalTokens,
    },
    agents,
    delegations,
    events,
  };
}

export function buildSandboxFleetSample(nowIso = new Date().toISOString()) {
  const baseMs = Date.parse(nowIso) || Date.now();
  const iso = offsetSec => new Date(baseMs - (600 - offsetSec) * 1000).toISOString();
  const agents = [
    {
      id: 'coord-main',
      parentId: null,
      depth: 0,
      name: '主控协调会话 | 波次调度',
      role: 'coordinator',
      roleShort: '主控',
      hueIndex: 0,
      model: 'flagship-reasoning',
      status: 'running',
      startedAt: iso(0),
      updatedAt: iso(595),
      durationMs: 595_000,
      steps: 42,
      tokens: { input: 640_000, cacheRead: 1_100_000, output: 185_000, total: 1_925_000 },
      loadPercent: 34.8,
      duty: '拆分任务波次、协调子智能体写集与汇总结论',
      prompt: '### 主控目标\n协调完成核心对齐引擎、编队监控面板、使用手册润色与全链路核验，严禁越过授权修改兄弟仓库。',
      executionMode: '主控持续调度',
    },
    {
      id: 'sub-arch',
      parentId: 'coord-main',
      depth: 1,
      name: '架构与对齐引擎子会话',
      role: 'subagent',
      roleShort: '架构',
      hueIndex: 1,
      model: 'balanced-coding',
      status: 'completed',
      startedAt: iso(25),
      updatedAt: iso(260),
      durationMs: 235_000,
      steps: 24,
      tokens: { input: 280_000, cacheRead: 520_000, output: 94_000, total: 894_000 },
      loadPercent: 16.2,
      duty: '实现 setup-advisor 探针与多级任务树解析',
      prompt: '请实现 `setup-advisor.mjs` 与多级任务树解析逻辑：\n1. 自动识别单仓与多仓角色\n2. 支持 Markdown 缩进子任务与 JSON `children[]` 汇总。',
      executionMode: '后台独立子会话',
    },
    {
      id: 'sub-frontend',
      parentId: 'coord-main',
      depth: 1,
      name: '前端编队与交互稳态子会话',
      role: 'subagent',
      roleShort: '前端',
      hueIndex: 2,
      model: 'balanced-coding',
      status: 'running',
      startedAt: iso(35),
      updatedAt: iso(590),
      durationMs: 555_000,
      steps: 36,
      tokens: { input: 360_000, cacheRead: 690_000, output: 132_000, total: 1_182_000 },
      loadPercent: 21.4,
      duty: '构建 Agent 网络拓扑、跨泳道协作与就地解释浮层',
      prompt: '请参考多 Agent 编队布局完成 `fleet-ui.mjs` 与 `tooltips.mjs`：\n- 点击图谱节点保持坐标恒定\n- 全部卡片使用安全 DOM API 构建。',
      executionMode: '后台独立子会话',
    },
    {
      id: 'sub-docs',
      parentId: 'coord-main',
      depth: 1,
      name: '说明书与故事润色子会话',
      role: 'subagent',
      roleShort: '文档',
      hueIndex: 3,
      model: 'balanced-coding',
      status: 'completed',
      startedAt: iso(50),
      updatedAt: iso(310),
      durationMs: 260_000,
      steps: 19,
      tokens: { input: 190_000, cacheRead: 310_000, output: 72_000, total: 572_000 },
      loadPercent: 10.3,
      duty: '重写零基础逐页说明书、角色动线与状态原理图',
      prompt: '按自然中文表达标准重写 `guide-content.mjs` 与 `USER-GUIDE.md`，消除双套编号冲突并增加常见问题 FAQ。',
      executionMode: '后台独立子会话',
    },
    {
      id: 'sub-verify',
      parentId: 'coord-main',
      depth: 1,
      name: '宽屏浏览器与测试门禁子会话',
      role: 'subagent',
      roleShort: '核验',
      hueIndex: 4,
      model: 'balanced-coding',
      status: 'completed',
      startedAt: iso(330),
      updatedAt: iso(520),
      durationMs: 190_000,
      steps: 18,
      tokens: { input: 165_000, cacheRead: 290_000, output: 48_000, total: 503_000 },
      loadPercent: 9.1,
      duty: '验证 2560px 宽屏适配、浮层收起与单测回归',
      prompt: '在随机测试端口运行完整服务单测，验证零横向溢出、`Escape` 全浮层收起及脱敏边界。',
      executionMode: '后台独立子会话',
    },
    {
      id: 'sub-reviewer',
      parentId: 'sub-verify',
      depth: 2,
      name: '独立只读审阅官',
      role: 'reviewer',
      roleShort: '审阅',
      hueIndex: 5,
      model: 'flagship-reasoning',
      status: 'completed',
      startedAt: iso(525),
      updatedAt: iso(585),
      durationMs: 60_000,
      steps: 12,
      tokens: { input: 180_000, cacheRead: 220_000, output: 55_000, total: 455_000 },
      loadPercent: 8.2,
      duty: '只读对照需求契约与代码变更并出具独立核验报告',
      prompt: '对本轮全部改动进行只读独立审查，重点核查：`unclaimedEntries === 0`、零私有路径泄露与无外部 CDN 引用。',
      executionMode: '只读独立复核',
    },
  ];

  const delegations = [
    { id: 'sbx-del-1', seq: 11, time: iso(25), from: 'coord-main', to: 'sub-arch', label: '实现 setup-advisor 与任务树解析', mode: 'subagent', status: 'completed', prompt: agents[1].prompt },
    { id: 'sbx-del-2', seq: 12, time: iso(35), from: 'coord-main', to: 'sub-frontend', label: '构建编队监控界面与就地提示浮层', mode: 'subagent', status: 'in_progress', prompt: agents[2].prompt },
    { id: 'sbx-del-3', seq: 13, time: iso(50), from: 'coord-main', to: 'sub-docs', label: '重写零基础逐页说明书与状态流转图', mode: 'subagent', status: 'completed', prompt: agents[3].prompt },
    { id: 'sbx-del-4', seq: 28, time: iso(330), from: 'coord-main', to: 'sub-verify', label: '运行 2560px 宽屏及全功能回归核验', mode: 'subagent', status: 'completed', prompt: agents[4].prompt },
    { id: 'sbx-del-5', seq: 36, time: iso(525), from: 'sub-verify', to: 'sub-reviewer', label: '发起只读独立终审与验收核对', mode: 'reviewer', status: 'completed', prompt: agents[5].prompt },
  ];

  const events = [
    ...delegations.map(d => ({
      id: `sbx-ev-${d.id}`,
      seq: d.seq,
      time: d.time,
      kind: 'delegation',
      kindLabel: '子会话委派',
      from: d.from,
      to: d.to,
      duty: d.label,
      executionMode: d.mode === 'reviewer' ? '只读独立复核' : '后台独立子会话',
      summary: d.label,
      body: d.prompt,
      note: '来自父会话日志的创建与首次委派记录，不计入续派消息数。',
    })),
    {
      id: 'sbx-ev-rep-arch',
      seq: 21,
      time: iso(260),
      kind: 'report',
      kindLabel: '完成回报',
      from: 'sub-arch',
      to: 'coord-main',
      duty: '架构与对齐引擎交付回报',
      executionMode: '异步完成回报',
      summary: '已完成 inspect-setup 与多级任务树解析，所有单测全绿。',
      body: '## 阶段回报\n- 已新增 `setup-advisor.mjs` 支持单仓/多仓探测\n- 已扩展 `parsePlanSummary` 解析 3 层任务树\n- 自测退出码 `0`。',
      note: '子会话向主控回报阶段交付结果与验证证据。',
    },
    {
      id: 'sbx-ev-msg-fe',
      seq: 24,
      time: iso(280),
      kind: 'message',
      kindLabel: '协作消息',
      from: 'coord-main',
      to: 'sub-frontend',
      duty: '同步最新 API 字段与无内联 HTML 约束',
      executionMode: '实时消息路由',
      summary: '请将事件检查器中的 Markdown 切换改为纯 DOM 构建，保持 app.mjs 仅 1 处 innerHTML。',
      body: '### 主控续派提醒\n请确保 `fleet-ui.mjs` 全量采用 `document.createElement` + `textContent` 构建卡片与检查器，避免触发 DOM XSS 检查失败。',
      note: '主控会话向执行中子会话发送的补充约束消息。',
    },
    {
      id: 'sbx-ev-rep-docs',
      seq: 27,
      time: iso(310),
      kind: 'report',
      kindLabel: '完成回报',
      from: 'sub-docs',
      to: 'coord-main',
      duty: '说明书重写交付回报',
      executionMode: '异步完成回报',
      summary: '已合并角色动线并补齐逐页界面拆解与 FAQ，与 USER-GUIDE.md 字节一致。',
      body: '## 文档交付摘要\n- 废除 1~4 站与 1~5 步双套编号冲突\n- 新增「逐页界面全拆解」与「高频疑问解答 FAQ」\n- 两张原理图已就绪。',
      note: '子会话向主控回报文档已就绪。',
    },
    {
      id: 'sbx-ev-rep-rev',
      seq: 41,
      time: iso(585),
      kind: 'report',
      kindLabel: '完成回报',
      from: 'sub-reviewer',
      to: 'coord-main',
      duty: '独立只读审阅签收',
      executionMode: '只读独立复核',
      summary: 'PASS：全部核心源码已绑定版本锁，零私有路径泄露，公开仓校验一致。',
      body: '## 独立复核结论：PASS\n- `unclaimedEntries = 0`\n- 公开仓与私仓 SHA-256 逐字节一致\n- 全部 9 项产品审阅意见均已修复验证。',
      note: '独立审阅官向主控回报最终审核意见。',
    },
  ].sort((a, b) => Date.parse(a.time) - Date.parse(b.time));

  return {
    id: 'sandbox-fleet-demo',
    host: 'sandbox',
    title: '沙箱多智能体协作编队演练',
    briefSummary: '演示主控会话并行委派架构、前端、文档与独立审阅子会话的完整协作轨迹。',
    repoHint: 'skill-family-studio',
    startedAt: iso(0),
    updatedAt: iso(595),
    summary: {
      totalAgents: agents.length,
      runningAgents: agents.filter(a => a.status === 'running').length,
      totalDelegations: delegations.length,
      totalMessages: events.length,
      totalTokens: agents.reduce((s, a) => s + a.tokens.total, 0),
    },
    agents,
    delegations,
    events,
  };
}

let fleetCache = { key: '', at: 0, result: null };

export function parseClaudeSessionJsonl(rawLines, sessionId, subagentLinesMap = new Map()) {
  const lines = Array.isArray(rawLines) ? rawLines : String(rawLines ?? '').split(/\r?\n/).filter(Boolean);
  let startedAt = null;
  let updatedAt = null;
  let model = '';
  let rawCwd = '';
  let repoHint = '';
  let steps = 0;
  let inTok = 0, cacheTok = 0, outTok = 0;
  let lastTurnUsage = null;
  let duty = 'Claude Code 会话';
  let prompt = '';
  const delegations = [];
  const events = [];
  const agents = [];
  const toolResults = new Map();
  const workspaceHints = new Set();
  const mainWritePaths = new Set();

  for (const raw of lines) {
    let rec;
    try { rec = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { continue; }
    if (!rec || typeof rec !== 'object') continue;
    steps += 1;
    if (rec.timestamp) { if (!startedAt) startedAt = rec.timestamp; updatedAt = rec.timestamp; }
    if (rec.cwd && !rawCwd) {
      rawCwd = String(rec.cwd);
      repoHint = sanitizeFleetText(basename(rawCwd));
      collectHintSegmentsFromPath(rawCwd, workspaceHints);
    }
    const msg = rec.message && typeof rec.message === 'object' ? rec.message : null;
    if (msg?.model) model = String(msg.model);
    if (msg?.usage) {
      const turnIn = Number(msg.usage.input_tokens || 0);
      const turnCacheRead = Number(msg.usage.cache_read_input_tokens || 0);
      const turnCacheCreate = Number(msg.usage.cache_creation_input_tokens || 0);
      const turnOut = Number(msg.usage.output_tokens || 0);
      inTok += turnIn;
      cacheTok += turnCacheRead;
      outTok += turnOut;
      const turnOcc = turnIn + turnCacheRead + turnCacheCreate + turnOut;
      if (turnOcc > 0) {
        lastTurnUsage = {
          inputTokens: turnIn,
          cacheReadTokens: turnCacheRead,
          cacheWriteTokens: turnCacheCreate,
          outputTokens: turnOut,
          occupancyTokens: turnOcc,
        };
      }
    }
    if (rec.type === 'user' && !prompt) {
      let rawUserText = '';
      if (typeof msg?.content === 'string') {
        rawUserText = msg.content;
      } else if (Array.isArray(msg?.content)) {
        rawUserText = msg.content
          .filter(b => b && b.type === 'text' && typeof b.text === 'string')
          .map(b => b.text)
          .join('\n');
      }
      const cleanedUserText = rawUserText.trim();
      if (cleanedUserText) {
        prompt = sanitizeFleetText(cleanedUserText.slice(0, 1200));
        duty = summarizeDutyFromPrompt(prompt, duty);
      }
    }
    for (const blk of Array.isArray(msg?.content) ? msg.content : []) {
      if (blk?.type === 'tool_use' && (blk.name === 'Agent' || blk.name === 'Task')) {
        const subId = sanitizeFleetText(blk.id || `cl-sub-${delegations.length + 1}`);
        const subDesc = cleanFleetTitleText(blk.input?.description || blk.input?.subagent_type || '子任务委派') || '子任务委派';
        const subPrompt = sanitizeFleetText(blk.input?.prompt || '');
        delegations.push({
          id: `cl-del-${subId}`,
          seq: steps,
          time: rec.timestamp || updatedAt,
          from: sessionId,
          to: subId,
          label: subDesc,
          mode: 'subagent',
          status: 'completed',
          prompt: subPrompt.slice(0, 4000),
        });
        events.push({
          id: `cl-ev-${subId}`,
          seq: steps,
          time: rec.timestamp || updatedAt,
          kind: 'delegation',
          kindLabel: '子会话委派',
          from: sessionId,
          to: subId,
          duty: subDesc,
          executionMode: 'Claude 子智能体',
          summary: subDesc,
          body: subPrompt.slice(0, 4000),
          note: '来自 Claude Code 会话日志中的 Agent/Task 委派记录。',
        });
      } else if (blk?.type === 'tool_use' && CLAUDE_WRITE_TOOLS.has(blk.name)) {
        const rawTarget = blk.input?.file_path ?? blk.input?.path ?? '';
        const wp = normalizeExtractedPath(rawTarget, rawCwd);
        if (wp) {
          mainWritePaths.add(wp);
          collectHintSegmentsFromPath(wp, workspaceHints);
        }
      } else if (blk?.type === 'tool_result' && blk.tool_use_id) {
        const resRaw = typeof blk.content === 'string'
          ? blk.content
          : (Array.isArray(blk.content) ? blk.content.map(c => c?.text || '').join('\n') : '');
        const cleanRes = sanitizeFleetText(resRaw.trim());
        toolResults.set(sanitizeFleetText(blk.tool_use_id), {
          time: rec.timestamp || updatedAt,
          summary: cleanRes.slice(0, 4000),
        });
      }
    }
  }

  agents.push({
    id: sessionId,
    parentId: null,
    depth: 0,
    name: duty,
    role: 'coordinator',
    roleShort: '主控',
    hueIndex: 0,
    model: sanitizeFleetText(model || 'claude'),
    status: 'completed',
    startedAt,
    updatedAt,
    durationMs: startedAt && updatedAt ? Math.max(0, Date.parse(updatedAt) - Date.parse(startedAt)) : 0,
    steps,
    tokens: { input: inTok, cacheRead: cacheTok, output: outTok, total: inTok + cacheTok + outTok },
    occupancyTokens: lastTurnUsage?.occupancyTokens ?? 0,
    latestTurnUsage: lastTurnUsage,
    writePaths: [...mainWritePaths],
    loadPercent: 0,
    duty,
    prompt,
    executionMode: 'Claude 主会话',
  });

  let idx = 1;
  for (const [subName, subRaw] of subagentLinesMap.entries()) {
    let sSteps = 0, sIn = 0, sCache = 0, sOut = 0, sModel = model, sStart = null, sEnd = null, sPrompt = '';
    let sLastTurnUsage = null;
    let sCwd = rawCwd;
    const sWritePaths = new Set();
    for (const raw of subRaw) {
      let rec;
      try { rec = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { continue; }
      sSteps += 1;
      if (rec.timestamp) { if (!sStart) sStart = rec.timestamp; sEnd = rec.timestamp; }
      if (rec.cwd && !sCwd) sCwd = String(rec.cwd);
      if (rec.message?.model) sModel = rec.message.model;
      if (rec.message?.usage) {
        const tIn = Number(rec.message.usage.input_tokens || 0);
        const tCacheRead = Number(rec.message.usage.cache_read_input_tokens || 0);
        const tCacheCreate = Number(rec.message.usage.cache_creation_input_tokens || 0);
        const tOut = Number(rec.message.usage.output_tokens || 0);
        sIn += tIn;
        sCache += tCacheRead;
        sOut += tOut;
        const tOcc = tIn + tCacheRead + tCacheCreate + tOut;
        if (tOcc > 0) {
          sLastTurnUsage = {
            inputTokens: tIn,
            cacheReadTokens: tCacheRead,
            cacheWriteTokens: tCacheCreate,
            outputTokens: tOut,
            occupancyTokens: tOcc,
          };
        }
      }
      if (rec.type === 'user' && !sPrompt) {
        const mc = rec.message?.content;
        const txt = typeof mc === 'string' ? mc : (Array.isArray(mc) ? mc.filter(b => b?.type === 'text').map(b => b.text).join('\n') : '');
        if (txt.trim()) sPrompt = sanitizeFleetText(txt.trim().slice(0, 1200));
      }
      for (const blk of Array.isArray(rec.message?.content) ? rec.message.content : []) {
        if (blk?.type === 'tool_use' && CLAUDE_WRITE_TOOLS.has(blk.name)) {
          const wp = normalizeExtractedPath(blk.input?.file_path ?? blk.input?.path ?? '', sCwd);
          if (wp) {
            sWritePaths.add(wp);
            collectHintSegmentsFromPath(wp, workspaceHints);
          }
        }
      }
    }
    const delMatch = delegations[idx - 1];
    const subId = delMatch?.to || subName;
    const label = delMatch?.label || (sPrompt ? summarizeDutyFromPrompt(sPrompt, `子会话 ${subName}`) : `子会话 ${subName}`);
    const isRev = /审阅|复核|review|audit/i.test(label);
    agents.push({
      id: subId,
      parentId: sessionId,
      depth: 1,
      name: label,
      role: isRev ? 'reviewer' : 'subagent',
      roleShort: inferRoleBadge(label, false, isRev),
      hueIndex: idx % 8,
      model: sanitizeFleetText(sModel || 'claude'),
      status: 'completed',
      startedAt: sStart || startedAt,
      updatedAt: sEnd || updatedAt,
      durationMs: sStart && sEnd ? Math.max(0, Date.parse(sEnd) - Date.parse(sStart)) : 0,
      steps: sSteps,
      tokens: { input: sIn, cacheRead: sCache, output: sOut, total: sIn + sCache + sOut },
      occupancyTokens: sLastTurnUsage?.occupancyTokens ?? 0,
      latestTurnUsage: sLastTurnUsage,
      writePaths: [...sWritePaths],
      loadPercent: 0,
      duty: label,
      prompt: delMatch?.prompt || sPrompt,
      executionMode: 'Claude 子智能体',
    });
    if (!delMatch) {
      delegations.push({
        id: `cl-del-${subId}`,
        seq: idx,
        time: sStart || startedAt,
        from: sessionId,
        to: subId,
        label,
        mode: 'subagent',
        status: 'completed',
        prompt: sPrompt.slice(0, 4000),
      });
      events.push({
        id: `cl-ev-${subId}`,
        seq: idx,
        time: sStart || startedAt,
        kind: 'delegation',
        kindLabel: '子会话委派',
        from: sessionId,
        to: subId,
        duty: label,
        executionMode: 'Claude 子智能体',
        summary: label,
        body: sPrompt.slice(0, 4000),
        note: '来自 Claude Code subagents 子日志归并。',
      });
    }
    idx += 1;
  }

  for (const del of delegations) {
    if (!agents.some(a => a.id === del.to)) {
      const tr = toolResults.get(del.to);
      const isRev = /审阅|复核|review|audit/i.test(del.label || '');
      agents.push({
        id: del.to,
        parentId: sessionId,
        depth: 1,
        name: del.label || `子会话 ${del.to}`,
        role: isRev ? 'reviewer' : 'subagent',
        roleShort: inferRoleBadge(del.label || del.to, false, isRev),
        hueIndex: agents.length % 8,
        model: sanitizeFleetText(model || 'claude'),
        status: 'completed',
        startedAt: del.time || startedAt,
        updatedAt: tr?.time || del.time || updatedAt,
        durationMs: del.time && tr?.time ? Math.max(0, Date.parse(tr.time) - Date.parse(del.time)) : 0,
        steps: tr ? 2 : 1,
        tokens: { input: 0, cacheRead: 0, output: 0, total: 0 },
        occupancyTokens: 0,
        latestTurnUsage: null,
        writePaths: [],
        loadPercent: 0,
        duty: del.label || del.to,
        prompt: del.prompt || '',
        executionMode: 'Claude 子智能体',
      });
    }
    const tr = toolResults.get(del.to);
    if (tr?.summary) {
      events.push({
        id: `cl-ev-res-${del.to}`,
        seq: del.seq + 1,
        time: tr.time || del.time || updatedAt,
        kind: 'report',
        kindLabel: '完成回报',
        from: del.to,
        to: sessionId,
        duty: del.label,
        executionMode: 'Claude 子智能体',
        summary: tr.summary.split(/\r?\n/)[0].slice(0, 120),
        body: tr.summary,
        note: '来自 Claude Code 会话日志中的 tool_result 回传结果。',
      });
    }
  }

  const totalTokens = agents.reduce((s, a) => s + a.tokens.total, 0);
  for (const a of agents) a.loadPercent = totalTokens > 0 ? Number(((a.tokens.total / totalTokens) * 100).toFixed(1)) : 0;
  return {
    id: `cl:${sessionId}`,
    host: 'claude',
    title: duty,
    repoHint,
    workspaceHints: [...workspaceHints],
    _rawCwd: rawCwd,
    startedAt,
    updatedAt,
    summary: {
      totalAgents: agents.length,
      runningAgents: 0,
      totalDelegations: delegations.length,
      totalMessages: events.length,
      totalTokens,
    },
    agents,
    delegations,
    events,
  };
}

export function parseCodexSessionJsonl(rawLines, fileId) {
  const lines = Array.isArray(rawLines) ? rawLines : String(rawLines ?? '').split(/\r?\n/).filter(Boolean);
  let id = fileId;
  let parentId = null;
  let agentNickname = '';
  let agentPath = '';
  let rawCwd = '';
  let startedAt = null;
  let updatedAt = null;
  let steps = 0;
  let totalTokens = 0;
  let occupancyTokens = null;
  let lastTurnUsage = null;
  let contextWindowTokens = null;
  let model = 'codex';
  let prompt = '';
  const spawned = [];
  const workspaceHints = new Set();
  const rawWritePaths = new Set();

  for (const raw of lines) {
    let rec;
    try { rec = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { continue; }
    if (!rec || typeof rec !== 'object') continue;
    steps += 1;
    if (rec.timestamp) { if (!startedAt) startedAt = rec.timestamp; updatedAt = rec.timestamp; }
    if (rec.type === 'session_meta' && rec.payload) {
      if (rec.payload.id) id = String(rec.payload.id);
      if (rec.payload.cwd) {
        rawCwd = String(rec.payload.cwd);
        collectHintSegmentsFromPath(rawCwd, workspaceHints);
      }
      const sp = rec.payload.source?.subagent?.thread_spawn;
      parentId = rec.payload.parent_thread_id || rec.payload.forked_from_id || sp?.parent_thread_id || null;
      if (sp?.agent_nickname) agentNickname = sanitizeFleetText(sp.agent_nickname);
      if (sp?.agent_path) agentPath = sanitizeFleetText(basename(String(sp.agent_path)));
      if (rec.payload.model) model = sanitizeFleetText(rec.payload.model);
    } else if (rec.type === 'turn_context' && rec.payload?.model) {
      model = sanitizeFleetText(rec.payload.model);
    } else if (rec.type === 'event_msg' && rec.payload?.type === 'token_count') {
      const info = rec.payload.info?.total_token_usage;
      if (info && Number.isFinite(info.total_tokens)) totalTokens = Math.max(totalTokens, info.total_tokens);
      const lastInfo = rec.payload.info?.last_token_usage;
      if (lastInfo && typeof lastInfo === 'object') {
        const lIn = Number(lastInfo.input_tokens || 0);
        const lCache = Number(lastInfo.cached_input_tokens || 0);
        const lOut = Number(lastInfo.output_tokens || 0);
        const lOcc = Number.isFinite(lastInfo.total_tokens) && lastInfo.total_tokens > 0
          ? Number(lastInfo.total_tokens)
          : (Math.max(lIn, lCache) + lOut);
        if (lOcc > 0) {
          occupancyTokens = lOcc;
          lastTurnUsage = {
            inputTokens: lIn,
            cacheReadTokens: lCache,
            outputTokens: lOut,
            occupancyTokens: lOcc,
          };
        }
      }
      const win = Number(rec.payload.info?.model_context_window);
      if (Number.isFinite(win) && win > 0) contextWindowTokens = Math.round(win);
    } else if (rec.type === 'response_item' && rec.payload) {
      if (rec.payload.role === 'user' && !prompt && Array.isArray(rec.payload.content)) {
        const txt = rec.payload.content.map(c => c?.text || '').join(' ').trim();
        if (txt) prompt = sanitizeFleetText(txt.slice(0, 1200));
      }
      if (rec.payload.type === 'function_call' || rec.payload.type === 'custom_tool_call') {
        const cName = String(rec.payload.name || '');
        const rawArgs = rec.payload.arguments ?? rec.payload.input ?? '';
        if (cName === 'spawn_agent') {
          spawned.push({ seq: steps, time: rec.timestamp || updatedAt, rawArgs: sanitizeFleetText(String(rawArgs).slice(0, 2000)) });
        } else if (cName === 'apply_patch') {
          let patchBody = typeof rawArgs === 'string' ? tryUnwrapJsonString(rawArgs) : JSON.stringify(rawArgs);
          if (typeof patchBody === 'string' && patchBody.trim().startsWith('{')) {
            try {
              const parsedPatch = JSON.parse(patchBody);
              patchBody = String(parsedPatch.patch ?? parsedPatch.input ?? patchBody);
            } catch {}
          }
          for (const pm of String(patchBody).matchAll(/\*\*\*\s+(?:Update|Add|Delete)\s+File:\s*([^\r\n]+)/g)) {
            const wp = normalizeExtractedPath(pm[1], rawCwd);
            if (wp) {
              rawWritePaths.add(wp);
              collectHintSegmentsFromPath(wp, workspaceHints);
            }
          }
        } else if (['write_file', 'edit_file', 'replace_file_content', 'multi_edit', 'create_file', 'delete_file'].includes(cName)) {
          try {
            const parsedArgs = typeof rawArgs === 'string' ? JSON.parse(rawArgs) : rawArgs;
            const target = parsedArgs?.file_path ?? parsedArgs?.path ?? parsedArgs?.Path ?? parsedArgs?.TargetFile ?? '';
            const wp = normalizeExtractedPath(target, rawCwd);
            if (wp) {
              rawWritePaths.add(wp);
              collectHintSegmentsFromPath(wp, workspaceHints);
            }
          } catch {}
        }
      }
    }
  }
  const tagFallback = [agentNickname, agentPath].filter(Boolean).join(' | ') || `Codex 会话 ${String(id).slice(0, 8)}`;
  return {
    id: String(id),
    parentId: parentId ? String(parentId) : null,
    agentNickname,
    agentPath,
    workspaceHint: rawCwd ? sanitizeFleetText(basename(rawCwd)) : '',
    workspaceHints: [...workspaceHints],
    _rawCwd: rawCwd,
    startedAt,
    updatedAt,
    durationMs: startedAt && updatedAt ? Math.max(0, Date.parse(updatedAt) - Date.parse(startedAt)) : 0,
    steps,
    model,
    duty: agentPath || summarizeDutyFromPrompt(prompt, tagFallback),
    prompt,
    totalTokens,
    occupancyTokens: occupancyTokens ?? 0,
    latestTurnUsage: lastTurnUsage,
    contextWindowTokens,
    writePaths: [...rawWritePaths],
    spawned,
  };
}

export function parseKimiSession(stateDoc, wireLines = [], fallbackId = '') {
  const state = stateDoc && typeof stateDoc === 'object' ? stateDoc : {};
  const id = String(state.id || fallbackId || 'kimi-session');
  const rawCwd = String(state.cwd || '');
  const startedAt = toIsoTimestamp(state.createdAt);
  let updatedAt = toIsoTimestamp(state.updatedAt) || startedAt;
  let model = 'kimi-code';
  let prompt = '';
  let steps = 0;
  let inTok = 0;
  let cacheTok = 0;
  let outTok = 0;
  let lastTurnUsage = null;
  let measuredTokens = 0;
  const workspaceHints = new Set();
  const rawWritePaths = new Set();
  if (rawCwd) collectHintSegmentsFromPath(rawCwd, workspaceHints);

  const lines = Array.isArray(wireLines) ? wireLines : String(wireLines ?? '').split(/\r?\n/).filter(Boolean);
  for (const raw of lines) {
    let rec;
    try { rec = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { continue; }
    if (!rec || typeof rec !== 'object') continue;
    steps += 1;
    const recIso = toIsoTimestamp(rec.time);
    if (recIso) updatedAt = recIso;
    if (rec.type === 'profile.bind' && rec.modelAlias) {
      model = sanitizeFleetText(String(rec.modelAlias));
    } else if (rec.type === 'turn.prompt' && !prompt) {
      let text = '';
      if (typeof rec.input === 'string') text = rec.input;
      else if (Array.isArray(rec.input)) {
        text = rec.input.filter(x => x && typeof x.text === 'string').map(x => x.text).join('\n');
      }
      if (text.trim()) prompt = sanitizeFleetText(text.trim().slice(0, 1200));
    } else if (rec.type === 'usage.record' && rec.usage) {
      if (rec.model) model = sanitizeFleetText(String(rec.model));
      const u = rec.usage;
      const tIn = Number(u.inputOther || 0);
      const tCacheRead = Number(u.inputCacheRead || 0);
      const tCacheCreate = Number(u.inputCacheCreation || 0);
      const tOut = Number(u.output || 0);
      inTok += tIn;
      cacheTok += tCacheRead + tCacheCreate;
      outTok += tOut;
      const tOcc = tIn + tCacheRead + tCacheCreate + tOut;
      if (tOcc > 0) {
        lastTurnUsage = {
          inputTokens: tIn,
          cacheReadTokens: tCacheRead,
          cacheWriteTokens: tCacheCreate,
          outputTokens: tOut,
          occupancyTokens: tOcc,
        };
      }
    } else if (rec.type === 'token_counting.measured' && Number.isFinite(rec.tokens)) {
      measuredTokens = Math.max(measuredTokens, Math.round(rec.tokens));
    } else if (rec.type === 'file_history.tracked') {
      const wp = normalizeExtractedPath(rec.path ?? rec.filePath ?? '', rawCwd);
      if (wp) {
        rawWritePaths.add(wp);
        collectHintSegmentsFromPath(wp, workspaceHints);
      }
    } else if (rec.type === 'context.append_message') {
      const tcs = rec.message?.tool_calls || rec.tool_calls || [];
      for (const tc of Array.isArray(tcs) ? tcs : []) {
        const fn = tc?.function?.name || tc?.name || '';
        if (!['Write', 'Edit', 'MultiEdit', 'write_file', 'edit_file'].includes(fn)) continue;
        let args = tc?.function?.arguments || tc?.args || tc?.input || {};
        if (typeof args === 'string') {
          try { args = JSON.parse(args); } catch { args = {}; }
        }
        const wp = normalizeExtractedPath(args?.path ?? args?.file_path ?? args?.Path ?? '', rawCwd);
        if (wp) {
          rawWritePaths.add(wp);
          collectHintSegmentsFromPath(wp, workspaceHints);
        }
      }
    }
  }

  const totalTokens = inTok + cacheTok + outTok;
  const occupancyTokens = lastTurnUsage?.occupancyTokens ?? measuredTokens ?? 0;
  const duty = summarizeDutyFromPrompt(prompt, `Kimi 会话 ${id.slice(0, 12)}`);
  const startMs = startedAt ? Date.parse(startedAt) : NaN;
  const endMs = updatedAt ? Date.parse(updatedAt) : NaN;
  const durationMs = Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, endMs - startMs) : 0;

  return {
    id: `km:${id}`,
    host: 'kimi-code',
    title: duty,
    repoHint: rawCwd ? sanitizeFleetText(basename(rawCwd)) : '',
    workspaceHints: [...workspaceHints],
    _rawCwd: rawCwd,
    startedAt,
    updatedAt,
    summary: {
      totalAgents: 1,
      runningAgents: 0,
      totalDelegations: 0,
      totalMessages: 0,
      totalTokens,
    },
    agents: [
      {
        id,
        parentId: null,
        depth: 0,
        name: duty,
        role: 'coordinator',
        roleShort: '主控',
        hueIndex: 0,
        model,
        status: 'completed',
        startedAt,
        updatedAt,
        durationMs,
        steps: Math.max(steps, prompt ? 1 : 0),
        tokens: { input: inTok, cacheRead: cacheTok, output: outTok, total: totalTokens },
        occupancyTokens,
        latestTurnUsage: lastTurnUsage,
        writePaths: [...rawWritePaths],
        loadPercent: totalTokens > 0 ? 100 : 0,
        duty,
        prompt,
        executionMode: 'Kimi Code 主会话',
      },
    ],
    delegations: [],
    events: [],
  };
}

export async function collectSessionFleet({
  root = '.',
  catalog = null,
  sandboxActive = false,
  maxAntigravityDirs = 60,
  hostHomeDir = null,
  env = process.env,
} = {}) {
  const hostHome = hostHomeDir || env?.STUDIO_HOST_HOME_DIR || env?.HOME || homedir();
  const rootReal = await realpath(root).catch(() => resolve(String(root || '.')));
  const rootName = basename(rootReal);
  const brainDir = env?.STUDIO_ANTIGRAVITY_BRAIN_DIR || join(hostHome, '.gemini', 'antigravity', 'brain');
  const claudeDir = env?.STUDIO_CLAUDE_PROJECTS_DIR || join(hostHome, '.claude', 'projects');
  const codexDir = env?.STUDIO_CODEX_SESSIONS_DIR || join(hostHome, '.codex', 'sessions');
  const hasExplicitCustomDirsWithoutHome = !hostHomeDir
    && !env?.STUDIO_HOST_HOME_DIR
    && !env?.HOME
    && Boolean(env?.STUDIO_ANTIGRAVITY_BRAIN_DIR || env?.STUDIO_CLAUDE_PROJECTS_DIR || env?.STUDIO_CODEX_SESSIONS_DIR);
  const kimiDirs = env?.STUDIO_KIMI_SESSIONS_DIR
    ? [env.STUDIO_KIMI_SESSIONS_DIR]
    : (hasExplicitCustomDirsWithoutHome ? [] : [join(hostHome, '.kimi-code', 'sessions'), join(hostHome, '.kimi', 'sessions')]);

  const localFleetDir = join(rootReal, '.skill-family-studio', 'fleet');
  const cacheKey = `${rootReal}|${hostHome}|${sandboxActive ? '1' : '0'}|${maxAntigravityDirs}|${brainDir}|${claudeDir}|${codexDir}|${kimiDirs.join(',')}`;
  if (!sandboxActive && fleetCache.key === cacheKey && Date.now() - fleetCache.at < 5000 && fleetCache.result) {
    return fleetCache.result;
  }

  const knownRepos = [
    { name: rootName, realPath: rootReal, isCurrentRoot: true },
    ...(catalog?.repos || [])
      .filter(r => r && (r.realPath || r.path))
      .map(r => ({
        name: r.name || basename(String(r.realPath || r.path)),
        realPath: resolve(String(r.realPath || r.path)),
        isCurrentRoot: resolve(String(r.realPath || r.path)) === rootReal,
      })),
  ].sort((a, b) => b.realPath.length - a.realPath.length);
  const repoNames = new Set([basename(root), rootName, ...(catalog?.repos || []).map(r => r.name)].filter(Boolean));

  const evaluateRepoMatch = (fam, rawCwd = '') => {
    const cleanCwd = String(rawCwd || '').replace(/\\+/g, '/');
    const allWritePaths = (fam.agents || []).flatMap(a => a.writePaths || []);
    let matchedCurrentRoot = false;
    let matchedName = '';

    if (cleanCwd && (cleanCwd === rootReal || cleanCwd.startsWith(`${rootReal}/`))) {
      matchedCurrentRoot = true;
      matchedName = rootName;
    } else if (allWritePaths.some(wp => wp === rootReal || wp.startsWith(`${rootReal}/`))) {
      matchedCurrentRoot = true;
      matchedName = rootName;
    } else if (cleanCwd || allWritePaths.length > 0) {
      const hitRepo = knownRepos.find(kr => (
        (cleanCwd && (cleanCwd === kr.realPath || cleanCwd.startsWith(`${kr.realPath}/`)))
        || allWritePaths.some(wp => wp.startsWith(`${kr.realPath}/`))
      ));
      if (hitRepo) {
        matchedCurrentRoot = hitRepo.isCurrentRoot;
        matchedName = hitRepo.name;
      }
    }

    if (!matchedName) {
      const hintCandidates = new Set([
        fam.repoHint,
        ...(fam.workspaceHints || []),
        cleanCwd ? basename(cleanCwd) : '',
      ].filter(Boolean));
      matchedName = [...repoNames].find(rn => hintCandidates.has(rn) || [...hintCandidates].some(h => h.includes(rn))) || '';
      if (matchedName && (matchedName === rootName || matchedName === basename(root))) {
        matchedCurrentRoot = true;
      }
    }

    if (matchedName && (!fam.repoHint || !repoNames.has(fam.repoHint))) {
      fam.repoHint = matchedName;
    }
    fam.repoMatched = Boolean(matchedName);
    fam._matchedCurrentRoot = matchedCurrentRoot;
  };

  const families = [];
  const sourcesScanned = { antigravity: 0, claude: 0, codex: 0, kimi: 0, local: 0 };

  if (sandboxActive) {
    families.push(buildSandboxFleetSample());
  }

  // 1. 扫描 Antigravity 多智能体会话日志（只读、按更新时间降序，且补读跨窗父子会话链）
  try {
    const dirEnts = await readdir(brainDir, { withFileTypes: true });
    const withStats = [];
    for (const ent of dirEnts) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
      const logPath = join(brainDir, ent.name, '.system_generated', 'logs', 'transcript.jsonl');
      try {
        const st = await lstat(logPath);
        if (st.isFile() && !st.isSymbolicLink()) withStats.push({ id: ent.name, logPath, mtimeMs: st.mtimeMs });
      } catch {}
    }
    withStats.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const recent = withStats.slice(0, maxAntigravityDirs);
    const parsedList = await Promise.all(recent.map(async item => {
      const lines = await readJsonlLinesBounded(item.logPath, 2_200_000, 1800);
      return parseAntigravityTranscript(lines, item.id);
    }));

    const byId = new Map(parsedList.map(p => [p.id, p]));
    const missingRelatedIds = [];
    const seenMissing = new Set();
    const queueMissing = rawId => {
      const cleanId = String(rawId || '').trim();
      if (!cleanId || byId.has(cleanId) || seenMissing.has(cleanId)) return;
      if (!UUID_ID_RE.test(cleanId)) return;
      seenMissing.add(cleanId);
      missingRelatedIds.push(cleanId);
    };
    for (const p of parsedList) {
      if (p.callerId) queueMissing(p.callerId);
      for (const ch of p.spawnedChildren || []) queueMissing(ch.childId);
    }

    let extraReadCount = 0;
    for (const relId of missingRelatedIds) {
      if (extraReadCount >= 24) break;
      const relLogPath = join(brainDir, relId, '.system_generated', 'logs', 'transcript.jsonl');
      try {
        const st = await lstat(relLogPath);
        if (!st.isFile() || st.isSymbolicLink()) continue;
        const lines = await readJsonlLinesBounded(relLogPath, 2_200_000, 1800);
        const parsedRel = parseAntigravityTranscript(lines, relId);
        byId.set(relId, parsedRel);
        parsedList.push(parsedRel);
        extraReadCount += 1;
      } catch {}
    }
    sourcesScanned.antigravity = parsedList.length;

    const childIds = new Set();
    for (const p of parsedList) {
      for (const ch of p.spawnedChildren) childIds.add(ch.childId);
    }
    for (const p of parsedList) {
      if (p.callerId && byId.has(p.callerId) && p.callerId !== p.id) {
        const parent = byId.get(p.callerId);
        if (!parent.spawnedChildren.some(ch => ch.childId === p.id)) {
          parent.spawnedChildren.push({
            childId: p.id,
            seq: 1,
            time: p.startedAt || parent.updatedAt,
            model: p.model || '',
            duty: p.duty || `派生子会话 ${p.id.slice(0, 6)}`,
            prompt: p.prompt || '',
          });
        }
        childIds.add(p.id);
      }
    }
    for (const p of parsedList) {
      if (childIds.has(p.id)) continue;
      if (p.spawnedChildren.length === 0 && p.steps < 3) continue;
      const fam = buildFamilyFromParsedSessions(p, byId);
      evaluateRepoMatch(fam);
      families.push(fam);
    }
  } catch {}

  // 2. 扫描 Claude Code 项目会话与 subagents 目录（有界只读，支持单会话 >= 3 步）
  try {
    const projDirs = await readdir(claudeDir, { withFileTypes: true });
    const candFiles = [];
    for (const pd of projDirs.slice(0, 60)) {
      if (!pd.isDirectory()) continue;
      const pAbs = join(claudeDir, pd.name);
      let files = [];
      try { files = await readdir(pAbs, { withFileTypes: true }); } catch { continue; }
      for (const f of files) {
        if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
        try {
          const st = await lstat(join(pAbs, f.name));
          if (!st.isFile() || st.isSymbolicLink()) continue;
          const subDir = join(pAbs, basename(f.name, '.jsonl'), 'subagents');
          let hasSub = false;
          try { hasSub = (await lstat(subDir)).isDirectory(); } catch {}
          candFiles.push({ proj: pd.name, id: basename(f.name, '.jsonl'), abs: join(pAbs, f.name), dir: subDir, hasSub, mtimeMs: st.mtimeMs });
        } catch {}
      }
    }
    candFiles.sort((a, b) => (a.hasSub !== b.hasSub ? (a.hasSub ? -1 : 1) : b.mtimeMs - a.mtimeMs));
    for (const cf of candFiles.slice(0, 16)) {
      const lines = await readJsonlLinesBounded(cf.abs, 1_000_000, 800);
      const subMap = new Map();
      try {
        const subEnts = await readdir(cf.dir, { withFileTypes: true });
        for (const se of subEnts.slice(0, 12)) {
          if (se.isFile() && se.name.endsWith('.jsonl')) {
            subMap.set(basename(se.name, '.jsonl'), await readJsonlLinesBounded(join(cf.dir, se.name), 500_000, 400));
          }
        }
      } catch {}
      sourcesScanned.claude += 1;
      const fam = parseClaudeSessionJsonl(lines, cf.id, subMap);
      evaluateRepoMatch(fam, fam._rawCwd);
      if (!fam.repoMatched) {
        const projHit = [...repoNames].find(rn => cf.proj.endsWith(rn.replace(/[/.]/g, '-')) || cf.proj.includes(rn));
        if (projHit) {
          if (!fam.repoHint) fam.repoHint = projHit;
          fam.repoMatched = true;
          fam._matchedCurrentRoot = projHit === rootName || projHit === basename(root);
        }
      }
      if (fam.agents.length > 1 || fam.delegations.length > 0 || (fam.agents[0]?.steps || 0) >= 3) {
        families.push(fam);
      }
    }
  } catch {}

  // 3. 扫描 Codex 最近会话日志并关联 parent_thread_id / spawned（有界只读，支持单线程 >= 3 步）
  try {
    const codexFiles = [];
    const walkCodex = async (dir, depth = 0) => {
      if (depth > 3 || codexFiles.length >= 48) return;
      let ents = [];
      try { ents = await readdir(dir, { withFileTypes: true }); } catch { return; }
      ents.sort((a, b) => b.name.localeCompare(a.name));
      for (const e of ents) {
        const full = join(dir, e.name);
        if (e.isDirectory()) await walkCodex(full, depth + 1);
        else if (e.isFile() && e.name.endsWith('.jsonl')) {
          try {
            const st = await lstat(full);
            if (st.isFile() && !st.isSymbolicLink()) codexFiles.push({ abs: full, mtimeMs: st.mtimeMs });
          } catch {}
        }
      }
    };
    await walkCodex(codexDir);
    codexFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const parsedCodex = await Promise.all(codexFiles.slice(0, 30).map(async f => parseCodexSessionJsonl(await readJsonlLinesBounded(f.abs, 800_000, 400), basename(f.abs, '.jsonl'))));
    sourcesScanned.codex = parsedCodex.length;
    const codexById = new Map(parsedCodex.map(c => [c.id, c]));
    const codexChildren = new Map();
    for (const c of parsedCodex) {
      if (c.parentId) {
        if (!codexChildren.has(c.parentId)) codexChildren.set(c.parentId, []);
        codexChildren.get(c.parentId).push(c);
      }
    }
    const buildCodexFamily = (rootInfo, kids) => {
      const agents = [{
        id: rootInfo.id,
        parentId: null,
        depth: 0,
        name: rootInfo.duty,
        role: 'coordinator',
        roleShort: '主控',
        hueIndex: 0,
        model: rootInfo.model || 'codex',
        status: 'completed',
        startedAt: rootInfo.startedAt,
        updatedAt: rootInfo.updatedAt,
        durationMs: rootInfo.durationMs || 0,
        steps: rootInfo.steps || 0,
        tokens: { input: 0, cacheRead: 0, output: 0, total: rootInfo.totalTokens || 0 },
        occupancyTokens: rootInfo.occupancyTokens ?? 0,
        latestTurnUsage: rootInfo.latestTurnUsage || null,
        contextWindowTokens: rootInfo.contextWindowTokens ?? null,
        writePaths: Array.isArray(rootInfo.writePaths) ? [...rootInfo.writePaths] : [],
        loadPercent: 0,
        duty: rootInfo.duty,
        prompt: rootInfo.prompt || '',
        executionMode: 'Codex 主线程',
      }];
      const delegations = [];
      const events = [];
      const mergedHints = new Set(rootInfo.workspaceHints || []);
      kids.forEach((k, i) => {
        for (const h of k.workspaceHints || []) mergedHints.add(h);
        const kName = k.agentNickname ? `${k.agentNickname} | ${k.duty}` : k.duty;
        agents.push({
          id: k.id,
          parentId: rootInfo.id,
          depth: 1,
          name: kName,
          role: 'subagent',
          roleShort: inferRoleBadge(kName, false, /review|audit|审阅|复核/i.test(kName)),
          hueIndex: (i + 1) % 8,
          model: k.model,
          status: 'completed',
          startedAt: k.startedAt,
          updatedAt: k.updatedAt,
          durationMs: k.durationMs,
          steps: k.steps,
          tokens: { input: 0, cacheRead: 0, output: 0, total: k.totalTokens },
          occupancyTokens: k.occupancyTokens ?? 0,
          latestTurnUsage: k.latestTurnUsage || null,
          contextWindowTokens: k.contextWindowTokens ?? null,
          writePaths: Array.isArray(k.writePaths) ? [...k.writePaths] : [],
          loadPercent: 0,
          duty: kName,
          prompt: k.prompt,
          executionMode: 'Codex 派生线程',
        });
        delegations.push({ id: `cx-del-${k.id}`, seq: i + 1, time: k.startedAt, from: rootInfo.id, to: k.id, label: kName, mode: 'subagent', status: 'completed', prompt: k.prompt });
        events.push({ id: `cx-ev-${k.id}`, seq: i + 1, time: k.startedAt, kind: 'delegation', kindLabel: '子会话委派', from: rootInfo.id, to: k.id, duty: kName, executionMode: 'Codex 派生线程', summary: kName, body: k.prompt, note: '来自 Codex 会话 thread_spawn / parent_thread_id 树归并。' });
      });
      if (kids.length === 0 && (rootInfo.spawned || []).length > 0) {
        rootInfo.spawned.forEach((sp, i) => {
          const spId = `${rootInfo.id}-spawn-${i + 1}`;
          let spLabel = `Codex 派生子线程 #${i + 1}`;
          try {
            const parsedArgs = JSON.parse(sp.rawArgs || '{}');
            if (parsedArgs.message || parsedArgs.prompt) spLabel = summarizeDutyFromPrompt(parsedArgs.message || parsedArgs.prompt, spLabel);
          } catch {}
          agents.push({
            id: spId,
            parentId: rootInfo.id,
            depth: 1,
            name: spLabel,
            role: 'subagent',
            roleShort: inferRoleBadge(spLabel, false, false),
            hueIndex: (i + 1) % 8,
            model: rootInfo.model || 'codex',
            status: 'completed',
            startedAt: sp.time || rootInfo.startedAt,
            updatedAt: sp.time || rootInfo.updatedAt,
            durationMs: 0,
            steps: 1,
            tokens: { input: 0, cacheRead: 0, output: 0, total: 0 },
            occupancyTokens: 0,
            latestTurnUsage: null,
            contextWindowTokens: null,
            writePaths: [],
            loadPercent: 0,
            duty: spLabel,
            prompt: sp.rawArgs,
            executionMode: 'Codex 派生线程',
          });
          delegations.push({ id: `cx-del-sp-${i + 1}`, seq: sp.seq, time: sp.time, from: rootInfo.id, to: spId, label: spLabel, mode: 'subagent', status: 'completed', prompt: sp.rawArgs });
          events.push({ id: `cx-ev-sp-${i + 1}`, seq: sp.seq, time: sp.time, kind: 'delegation', kindLabel: '子会话委派', from: rootInfo.id, to: spId, duty: spLabel, executionMode: 'Codex 派生线程', summary: spLabel, body: sp.rawArgs, note: '来自 Codex 会话 spawn_agent 工具调用。' });
        });
      }
      const sumTok = agents.reduce((s, a) => s + a.tokens.total, 0);
      for (const a of agents) a.loadPercent = sumTok > 0 ? Number(((a.tokens.total / sumTok) * 100).toFixed(1)) : 0;
      const hint = rootInfo.workspaceHint || kids[0]?.workspaceHint || '';
      const rawCwd = rootInfo._rawCwd || kids.find(k => k._rawCwd)?._rawCwd || '';
      const fam = {
        id: `cx:${rootInfo.id}`,
        host: 'codex',
        title: rootInfo.duty,
        repoHint: hint,
        workspaceHints: [...mergedHints],
        startedAt: rootInfo.startedAt,
        updatedAt: rootInfo.updatedAt,
        summary: { totalAgents: agents.length, runningAgents: 0, totalDelegations: delegations.length, totalMessages: events.length, totalTokens: sumTok },
        agents,
        delegations,
        events,
      };
      evaluateRepoMatch(fam, rawCwd);
      families.push(fam);
    };
    const builtCodexRoots = new Set();
    for (const rootC of parsedCodex) {
      const kids = codexChildren.get(rootC.id) || [];
      if (rootC.parentId || (kids.length === 0 && rootC.spawned.length === 0 && (rootC.steps || 0) < 3)) continue;
      builtCodexRoots.add(rootC.id);
      buildCodexFamily(rootC, kids);
    }
    for (const [parentId, kids] of codexChildren.entries()) {
      if (builtCodexRoots.has(parentId) || codexById.has(parentId) || kids.length === 0) continue;
      const sortedKids = [...kids].sort((a, b) => Date.parse(a.startedAt || 0) - Date.parse(b.startedAt || 0));
      const latestKid = sortedKids[sortedKids.length - 1];
      buildCodexFamily({
        id: parentId,
        duty: `Codex 编队主线程 | ${kids[0].workspaceHint || parentId.slice(0, 8)}`,
        workspaceHint: kids.find(k => k.workspaceHint)?.workspaceHint || '',
        workspaceHints: [],
        _rawCwd: kids.find(k => k._rawCwd)?._rawCwd || '',
        model: sortedKids[0].model || 'codex',
        startedAt: sortedKids[0].startedAt,
        updatedAt: latestKid.updatedAt || latestKid.startedAt,
        steps: sortedKids.length,
        totalTokens: 0,
        occupancyTokens: 0,
        latestTurnUsage: null,
        contextWindowTokens: null,
        writePaths: [],
        spawned: [],
      }, sortedKids);
    }
  } catch {}

  // 4. 轻量有界只读扫描 Kimi Code 会话（最多 12 个）
  try {
    const kimiCandidates = [];
    for (const kRoot of kimiDirs) {
      let wdEnts = [];
      try { wdEnts = await readdir(kRoot, { withFileTypes: true }); } catch { continue; }
      for (const wd of wdEnts) {
        if (!wd.isDirectory() || wd.name.startsWith('.')) continue;
        const wdAbs = join(kRoot, wd.name);
        try {
          const wdSt = await lstat(wdAbs);
          if (!wdSt.isDirectory() || wdSt.isSymbolicLink()) continue;
        } catch { continue; }
        let sessEnts = [];
        try { sessEnts = await readdir(wdAbs, { withFileTypes: true }); } catch { continue; }
        for (const se of sessEnts) {
          if (!se.isDirectory() || se.name.startsWith('.')) continue;
          const sessAbs = join(wdAbs, se.name);
          const statePath = join(sessAbs, 'state.json');
          const wirePath = join(sessAbs, 'agents', 'main', 'wire.jsonl');
          try {
            const st = await lstat(statePath);
            if (!st.isFile() || st.isSymbolicLink() || st.size > 512 * 1024) continue;
            kimiCandidates.push({ id: se.name, statePath, wirePath, mtimeMs: st.mtimeMs });
          } catch {}
        }
      }
    }
    kimiCandidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const kc of kimiCandidates.slice(0, 12)) {
      try {
        const stateDoc = JSON.parse(await readFile(kc.statePath, 'utf8'));
        const wireLines = await readJsonlLinesBounded(kc.wirePath, 600_000, 500);
        sourcesScanned.kimi += 1;
        const fam = parseKimiSession(stateDoc, wireLines, kc.id);
        if ((fam.agents[0]?.steps || 0) < 3 && !fam.agents[0]?.prompt) continue;
        evaluateRepoMatch(fam, fam._rawCwd);
        families.push(fam);
      } catch {}
    }
  } catch {}

  // 5. 读取本地 .skill-family-studio/fleet/*.json（支持外部或测试注入编队快照）
  try {
    const localEnts = await readdir(localFleetDir, { withFileTypes: true });
    for (const ent of localEnts) {
      if (!ent.name.endsWith('.json')) continue;
      const abs = join(localFleetDir, ent.name);
      if (SENSITIVE_PATH_RE.test(abs)) continue;
      let st;
      try { st = await lstat(abs); } catch { continue; }
      if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_FLEET_JSON_BYTES) continue;
      let fh;
      let rawText;
      try {
        fh = await open(abs, 'r');
        rawText = await readWindowUtf8(fh, 0, st.size);
      } catch {
        continue;
      } finally {
        await fh?.close().catch(() => {});
      }
      const doc = JSON.parse(rawText);
      if (doc && Array.isArray(doc.agents)) {
        sourcesScanned.local += 1;
        const localFam = {
          id: sanitizeFleetText(doc.id || basename(ent.name, '.json')),
          host: sanitizeFleetText(doc.host || 'local'),
          title: sanitizeFleetText(doc.title || basename(ent.name, '.json')),
          repoHint: sanitizeFleetText(doc.repoHint || rootName),
          startedAt: doc.startedAt || null,
          updatedAt: doc.updatedAt || null,
          summary: doc.summary || {
            totalAgents: doc.agents.length,
            runningAgents: doc.agents.filter(a => a.status === 'running').length,
            totalDelegations: (doc.delegations || []).length,
            totalMessages: (doc.events || []).length,
            totalTokens: doc.agents.reduce((s, a) => s + (a.tokens?.total || 0), 0),
          },
          agents: doc.agents.map(a => ({ ...a, name: sanitizeFleetText(a.name), duty: sanitizeFleetText(a.duty), prompt: sanitizeFleetText(a.prompt) })),
          delegations: (doc.delegations || []).map(d => ({ ...d, label: sanitizeFleetText(d.label), prompt: sanitizeFleetText(d.prompt) })),
          events: (doc.events || []).map(e => ({ ...e, summary: sanitizeFleetText(e.summary), body: sanitizeFleetText(e.body) })),
        };
        evaluateRepoMatch(localFam);
        families.push(localFam);
      }
    }
  } catch {}

  // 多智能体协作编队优先，跨宿主保底配额防止单宿主挤出其他宿主（Claude / Codex / Kimi）编队
  const isMultiAgent = f => (f.agents?.length || 0) > 1 || (f.delegations?.length || 0) > 0;
  const compareFamily = (a, b) => {
    if (a.host === 'sandbox' && b.host !== 'sandbox') return -1;
    if (b.host === 'sandbox' && a.host !== 'sandbox') return 1;
    const am = isMultiAgent(a), bm = isMultiAgent(b);
    if (am !== bm) return am ? -1 : 1;
    if (Boolean(a.repoMatched) !== Boolean(b.repoMatched)) return a.repoMatched ? -1 : 1;
    if (Boolean(a._matchedCurrentRoot) !== Boolean(b._matchedCurrentRoot)) return a._matchedCurrentRoot ? -1 : 1;
    return Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0);
  };
  families.sort(compareFamily);

  const MAX_RETURNED = 32;
  const PER_HOST_RESERVE = 4;
  const selected = [];
  const pickedIds = new Set();
  const pushFam = fam => {
    if (!fam || pickedIds.has(fam.id) || selected.length >= MAX_RETURNED) return;
    pickedIds.add(fam.id);
    selected.push(fam);
  };

  for (const fam of families) {
    if (fam.host === 'sandbox') pushFam(fam);
  }
  const hostCounts = new Map();
  for (const hostName of ['claude', 'codex', 'kimi-code', 'antigravity', 'local']) {
    for (const fam of families) {
      if (fam.host !== hostName) continue;
      const cur = hostCounts.get(hostName) || 0;
      if (cur >= PER_HOST_RESERVE) break;
      pushFam(fam);
      hostCounts.set(hostName, cur + 1);
    }
  }
  for (const fam of families) {
    if (selected.length >= MAX_RETURNED) break;
    pushFam(fam);
  }
  selected.sort(compareFamily);

  const relativizeOrSanitizeWritePath = rawPath => {
    const norm = String(rawPath ?? '').replace(/\\+/g, '/').trim();
    if (!norm) return '';
    if (norm === rootReal) return '';
    if (norm.startsWith(`${rootReal}/`)) {
      return norm.slice(rootReal.length + 1);
    }
    for (const kr of knownRepos) {
      if (norm.startsWith(`${kr.realPath}/`)) {
        return `${kr.name}/${norm.slice(kr.realPath.length + 1)}`;
      }
    }
    return isAbsolute(norm) ? sanitizeFleetText(norm) : norm;
  };

  const HOST_ZH = { sandbox: '沙箱演练', antigravity: 'Antigravity', claude: 'Claude Code', codex: 'Codex', 'kimi-code': 'Kimi Code', local: '本地快照' };
  const stripSystemTags = raw => String(raw ?? '')
    .replace(/<\/?(?:CONTEXT_SUMMARY|subagent_reminder|user_rules|messaging|artifacts|guidelines|instructions|system|task)[^>]*>/gi, ' ')
    .replace(/^(?:RESUMING MY OWN TASK IN PROGRESS\.?|The user requests above[^.]*\.)/i, ' ')
    .replace(/\[(?:Message|truncated[^\]]*)\]/gi, ' ');
  const enrichSummaryText = (raw, fallback) => {
    const cleaned = cleanInlinePlain(stripSystemTags(raw));
    if (cleaned.length >= 16) {
      return cleaned.length > 96 ? `${cleaned.slice(0, 92).replace(/[，、；：,\s*]+$/, '')}…` : cleaned;
    }
    return fallback;
  };
  const extractDistinctFollowup = (raw, titleText, fallback) => {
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
  };
  for (const fam of selected) {
    delete fam._rawCwd;
    delete fam._matchedCurrentRoot;
    const coord = (fam.agents || []).find(a => !a.parentId) || fam.agents?.[0];
    const cleanTitle = cleanFleetTitleText(fam.title) || enrichSummaryText(fam.title, `${HOST_ZH[fam.host] || fam.host} 会话编队`);
    fam.title = cleanTitle.length > 56 ? `${cleanTitle.slice(0, 52).replace(/\*{1,2}$/, '').trim()}…` : cleanTitle;
    const totalTok = fam.summary?.totalTokens || 0;
    const delCnt = fam.summary?.totalDelegations ?? (fam.delegations?.length || 0);
    const fallbackBrief = `${HOST_ZH[fam.host] || fam.host} 协作编队 | 共 ${fam.agents?.length || 0} 个会话、${delCnt} 次任务委派${totalTok > 0 ? `，累计 ${totalTok.toLocaleString()} Tokens` : ''}。`;
    fam.briefSummary = extractDistinctFollowup(coord?.prompt || '', fam.title, fallbackBrief);
    for (const a of fam.agents || []) {
      a.name = cleanFleetTitleText(a.name) || a.id;
      a.duty = cleanFleetTitleText(a.duty) || a.name;
      const aFallback = `${a.executionMode || '会话节点'} | ${a.steps || 0} 步`;
      a.briefSummary = extractDistinctFollowup(a.prompt || '', a.name, aFallback);
      if (Array.isArray(a.writePaths)) {
        a.writePaths = [...new Set(a.writePaths.map(relativizeOrSanitizeWritePath).filter(Boolean))];
      }
    }
    for (const d of fam.delegations || []) {
      d.label = cleanFleetTitleText(d.label) || '子任务委派';
    }
    for (const ev of fam.events || []) {
      ev.summary = cleanFleetTitleText(ev.summary);
      ev.duty = cleanFleetTitleText(ev.duty);
    }
  }

  const result = {
    schemaVersion: 1,
    ok: true,
    dataSourceRole: FLEET_DATA_SOURCE_ROLE,
    readOnlyExternalFleet: true,
    generatedAt: new Date().toISOString(),
    sourcesScanned,
    totalDiscoveredFamilies: families.length,
    familiesCount: selected.length,
    families: selected,
  };
  if (!sandboxActive) fleetCache = { key: cacheKey, at: Date.now(), result };
  return result;
}
