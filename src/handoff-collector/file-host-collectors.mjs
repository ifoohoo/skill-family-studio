// @requirement REQ-STUDIO-017
// @feature STU020
// @scenario S-025
// 基于本地会话文件与轨迹的只读宿主采集器（Antigravity / Claude Code / Codex / Qoder / Kimi Code）

import { basename, dirname, extname, join } from 'node:path';
import {
  SCRIPT_EXTENSIONS,
  extractRedlinesFromText,
  extractScriptAndArtifactMentions,
  extractTasksFromMarkdown,
  isSafeDirNoSymlink,
  listRecentFilesRecursive,
  readBoundedTextNoSymlink,
  sanitizeHandoffText,
  toRelPosixPath,
} from './shared.mjs';

export async function collectAntigravityContext({ rootReal, homeDir, sessionId = null }) {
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

export async function collectClaudeCodeContext({ rootReal, homeDir, sessionId = null }) {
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

export async function collectCodexContext({ rootReal, homeDir, sessionId = null }) {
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

export async function collectQoderContext({ rootReal, homeDir, sessionId = null }) {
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

export async function collectKimiCodeContext({ rootReal, homeDir, sessionId = null }) {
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
