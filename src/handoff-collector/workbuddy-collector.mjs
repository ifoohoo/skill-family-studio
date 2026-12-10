// @requirement REQ-STUDIO-017
// @feature STU020
// @scenario S-025
// WorkBuddy WAL 模式 SQLite 原位只读采集器

import { lstat } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  SCRIPT_EXTENSIONS,
  extractRedlinesFromText,
  extractTasksFromMarkdown,
  makeHandoffError,
  sanitizeHandoffText,
  toRelPosixPath,
} from './shared.mjs';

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
