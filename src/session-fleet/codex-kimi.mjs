// @feature STU006
// @feature STU003
// Codex 与 Kimi Code 只读会话轨迹解析

import { basename } from 'node:path';
import {
  collectHintSegmentsFromPath,
  normalizeExtractedPath,
  sanitizeFleetText,
  summarizeDutyFromPrompt,
  toIsoTimestamp,
  tryUnwrapJsonString,
} from './shared.mjs';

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
