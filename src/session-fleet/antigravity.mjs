// @feature STU006
// @feature STU003
// Antigravity 多智能体会话日志解析与协作家族树构建

import {
  AG_WRITE_TOOLS,
  cleanFleetTitleText,
  collectHintSegmentsFromPath,
  inferRoleBadge,
  normalizeExtractedPath,
  sanitizeFleetText,
  summarizeDutyFromPrompt,
  tryUnwrapJsonString,
} from './shared.mjs';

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

export function buildFamilyFromParsedSessions(rootSess, byId) {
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
