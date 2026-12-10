// @feature STU006
// @feature STU003
// Claude Code 会话与 subagents JSONL 日志解析

import { basename } from 'node:path';
import {
  CLAUDE_WRITE_TOOLS,
  cleanFleetTitleText,
  collectHintSegmentsFromPath,
  inferRoleBadge,
  normalizeExtractedPath,
  sanitizeFleetText,
  summarizeDutyFromPrompt,
} from './shared.mjs';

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
