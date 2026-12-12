// @feature STU003
// 运行态计划摘要解析器（支持 Markdown 复选框/表格、JSON 阶段树/运行收据与 CSV 进度清单）

import { sanitizePublicText, stripSafeHtmlTags } from '../markdown-render.mjs';

function cleanMarkdownInline(text) {
  return stripSafeHtmlTags(
    String(text ?? '')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/<br\s*\/?>/gi, ' | '),
    '',
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeTaskStatus(raw) {
  const text = String(raw ?? '').trim();
  const lower = text.toLowerCase();
  if (!text) return null;
  if (/\[done\]|^done$|^completed?$|^passed?$|^pass$|^succeeded$|^ok$|^exited$/i.test(lower)) return 'done';
  if (/\[process\]|\[running\]|\[wip\]|^running$|^in[_-\s]?progress$|^active$|^supervising$/i.test(lower)) return 'running';
  if (/\[blocked\]|\[failed\]|^blocked$|^failed$|^error$|^timed_out$|^terminated$/i.test(lower)) return 'blocked';
  if (/\[todo\]|^todo$|^pending$|^planned$|^queued$/i.test(lower)) return 'todo';
  if (/不适用/.test(text)) return null;
  if (/失败|阻断|异常|超时/.test(text) && !/零失败|0\s*fail|无异常/.test(text)) return 'blocked';
  if (/进行中|正在|待授权|待重验|待用户/.test(text)) return 'running';
  if (/尚未|待推进|未启动|未完成|待办/.test(text)) return 'todo';
  if (/已完成|全部通过|验证通过|核对通过|全绿|完成/.test(text)) return 'done';
  return null;
}

function stripInlineMachineCodesFromHeadline(text) {
  const raw = sanitizePublicText(text);
  const cleaned = raw
    .replace(/\s*[（(][^()（）]*\b(?:REQ|US|CHG|TC|SPEC|STU|S|LC)-\d+[A-Za-z0-9-]*[^()（）]*[）)]/g, '')
    .replace(/^(?:REQ|US|CHG|TC|SPEC)-[A-Za-z0-9-]+\s*[:：\-]?\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || raw;
}

function parseCsvRows(csvText) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < csvText.length; i += 1) {
    const ch = csvText[i];
    if (inQuotes) {
      if (ch === '"') {
        if (csvText[i + 1] === '"') { field += '"'; i += 1; }
        else inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && csvText[i + 1] === '\n') i += 1;
      row.push(field.trim());
      if (row.some(cell => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some(cell => cell.length > 0)) rows.push(row);
  return rows;
}

function summarizeMilestones(tasks) {
  const map = new Map();
  for (const task of tasks) {
    const group = task.group || '默认阶段';
    if (!map.has(group)) {
      map.set(group, { name: group, total: 0, done: 0, running: 0, todo: 0, blocked: 0, percent: 0 });
    }
    const item = map.get(group);
    item.total += 1;
    if (task.status === 'done') item.done += 1;
    else if (task.status === 'running') item.running += 1;
    else if (task.status === 'blocked') item.blocked += 1;
    else item.todo += 1;
  }
  const milestones = [...map.values()];
  for (const m of milestones) {
    m.percent = m.total > 0 ? Math.round((m.done / m.total) * 100) : 0;
  }
  return milestones;
}

function aggregateTreeNode(node) {
  if (!node.children || node.children.length === 0) {
    const st = node.status || 'todo';
    node.total = 1;
    node.done = st === 'done' ? 1 : 0;
    node.running = st === 'running' ? 1 : 0;
    node.blocked = st === 'blocked' ? 1 : 0;
    node.todo = st === 'todo' ? 1 : 0;
    node.percent = st === 'done' ? 100 : 0;
    return node;
  }
  let total = 0, done = 0, running = 0, blocked = 0, todo = 0;
  for (const ch of node.children) {
    aggregateTreeNode(ch);
    total += ch.total;
    done += ch.done;
    running += ch.running;
    blocked += ch.blocked;
    todo += ch.todo;
  }
  node.total = total;
  node.done = done;
  node.running = running;
  node.blocked = blocked;
  node.todo = todo;
  node.percent = total > 0 ? Math.round((done / total) * 100) : 0;
  node.status = blocked > 0 ? 'blocked' : (running > 0 ? 'running' : (done === total && total > 0 ? 'done' : 'todo'));
  return node;
}

function collectLeafTasks(tree, out = []) {
  for (const node of tree) {
    if (!node.children || node.children.length === 0) {
      out.push(node);
    } else {
      collectLeafTasks(node.children, out);
    }
  }
  return out;
}

function buildFocusBanner(tree, tasks) {
  const runningLeaf = tasks.find(t => t.status === 'running') || tasks.find(t => t.status === 'blocked') || tasks.find(t => t.status === 'todo') || null;
  const activePath = [];
  const findPath = (nodes, targetId, trail) => {
    for (const n of nodes) {
      const next = [...trail, n.title];
      if (n.id === targetId && (!n.children || n.children.length === 0)) return next;
      if (n.children?.length) {
        const hit = findPath(n.children, targetId, next);
        if (hit) return hit;
      }
    }
    return null;
  };
  if (runningLeaf) {
    const p = findPath(tree, runningLeaf.id, []);
    if (p) activePath.push(...p);
  }
  return {
    activePath,
    currentTaskId: runningLeaf?.id || null,
    currentTitle: runningLeaf?.title || (tasks.length ? '全部任务已完结' : '暂无活跃任务'),
    currentStatus: runningLeaf?.status || (tasks.length ? 'done' : 'none'),
  };
}

function extractBlockedBy(text) {
  const m = /(?:\(|（|\b)(?:blockedBy|dependsOn|依赖)\s*[:：]\s*([^)）]+)(?:\)|）)?/i.exec(String(text ?? ''));
  if (!m) return [];
  return m[1].split(/[,，\s]+/).map(s => s.trim()).filter(Boolean);
}

export function parsePlanSummary(content, ext = '.md', sourceLabel = 'plan') {
  const cleanExt = String(ext ?? '.md').toLowerCase();
  const tasks = [];
  let tree = [];
  let format = 'markdown';

  if (cleanExt === '.csv' || cleanExt === 'csv') {
    format = 'csv';
    const rows = parseCsvRows(String(content ?? ''));
    if (rows.length >= 2) {
      const headers = rows[0].map(h => h.toLowerCase());
      const findIdx = names => headers.findIndex(h => names.some(n => h === n || h.includes(n)));
      const idIdx = findIdx(['id', 'task_id', '编号', 'code']);
      const titleIdx = findIdx(['title', 'name', 'task', '标题', '任务', '事项']);
      const statusIdx = findIdx(['status', 'state', 'phase', '状态', '阶段']);
      const groupIdx = findIdx(['group', 'milestone', 'stage', '里程碑', '分组']);
      const detailIdx = findIdx(['detail', 'note', 'owner', '说明', '负责人']);
      const stageMap = new Map();
      for (let i = 1; i < rows.length; i += 1) {
        const cols = rows[i];
        const rawTitle = titleIdx >= 0 ? cols[titleIdx] : cols[1] ?? cols[0];
        if (!rawTitle) continue;
        const rawStatus = statusIdx >= 0 ? cols[statusIdx] : 'todo';
        const status = normalizeTaskStatus(rawStatus) ?? 'todo';
        const grp = sanitizePublicText((groupIdx >= 0 && cols[groupIdx]) ? cols[groupIdx] : 'CSV 进度清单');
        const leaf = {
          id: (idIdx >= 0 && cols[idIdx]) ? cols[idIdx] : `CSV-${i}`,
          title: sanitizePublicText(rawTitle),
          kind: 'step',
          depth: 1,
          status,
          rawStatus: rawStatus || status,
          group: grp,
          detail: sanitizePublicText((detailIdx >= 0 && cols[detailIdx]) ? cols[detailIdx] : ''),
          blockedBy: [],
          sourceType: 'csv',
          sourceLabel,
          children: [],
        };
        tasks.push(leaf);
        if (!stageMap.has(grp)) {
          const stNode = { id: `GRP:${grp}`, title: grp, kind: 'stage', depth: 0, children: [], sourceLabel };
          stageMap.set(grp, stNode);
          tree.push(stNode);
        }
        stageMap.get(grp).children.push(leaf);
      }
    }
  } else if (cleanExt === '.json' || cleanExt === 'json') {
    format = 'json';
    try {
      const parsed = JSON.parse(String(content ?? ''));
      const convertNode = (entry, idx, depth, groupName) => {
        if (!entry || typeof entry !== 'object') return null;
        const rawChildren = entry.children || entry.subtasks || entry.steps || entry.tasks || entry.stages || entry.phases || null;
        const title = sanitizePublicText(String(entry.title ?? entry.name ?? entry.id ?? `节点 ${idx + 1}`));
        const curGroup = depth === 0 ? title : groupName;
        const children = Array.isArray(rawChildren)
          ? rawChildren.map((ch, ci) => convertNode(ch, ci, depth + 1, curGroup)).filter(Boolean)
          : [];
        const status = entry.status
          ? (normalizeTaskStatus(entry.status) ?? 'todo')
          : (typeof entry.exitCode === 'number' ? (entry.exitCode === 0 ? 'done' : 'blocked') : (entry.done === true ? 'done' : 'todo'));
        return {
          id: String(entry.id ?? entry.code ?? `STEP-${depth}-${idx + 1}`),
          title,
          kind: children.length ? (depth === 0 ? 'wave' : 'task') : 'step',
          depth,
          status,
          rawStatus: String(entry.status ?? (typeof entry.exitCode === 'number' ? `exit=${entry.exitCode}` : status)),
          group: sanitizePublicText(String(entry.group ?? entry.milestone ?? curGroup ?? 'JSON 阶段步骤')),
          detail: sanitizePublicText(typeof entry.durationMs === 'number' ? `耗时 ${(entry.durationMs / 1000).toFixed(2)}s` : String(entry.detail ?? '')),
          blockedBy: Array.isArray(entry.blockedBy) ? entry.blockedBy.map(String) : [],
          sourceType: 'json',
          sourceLabel,
          children,
        };
      };
      const unwrappedReceipt = Array.isArray(parsed?.runs) && parsed.runs.length > 0 && parsed.runs.at(-1)?.kind === 'skill-family-test.run-receipt'
        ? parsed.runs.at(-1)
        : parsed;
      const isRunReceipt = Boolean(
        unwrappedReceipt
        && typeof unwrappedReceipt === 'object'
        && !Array.isArray(unwrappedReceipt)
        && Array.isArray(unwrappedReceipt.items)
        && (unwrappedReceipt.kind === 'skill-family-test.run-receipt' || typeof unwrappedReceipt.overallStatus === 'string'),
      );
      const isTestEvidence = !isRunReceipt && Array.isArray(parsed?.runs)
        && parsed.runs.some(r => r && typeof r === 'object' && ('exitCode' in r || 'command' in r));

      if (isRunReceipt) {
        tree = unwrappedReceipt.items
          .filter(it => it && typeof it === 'object')
          .map((it, i) => {
            const rawId = String(it.id ?? it.requirementId ?? `ITEM-${i + 1}`);
            const reqId = typeof it.requirementId === 'string' && it.requirementId && it.requirementId !== rawId ? it.requirementId : '';
            const status = (it.passed === true || it.verdict === 'passed' || it.disposition === 'explicitly_skipped' || it.disposition === 'not_applicable')
              ? 'done'
              : (it.verdict === 'failed' || it.disposition === 'failed' ? 'blocked' : 'todo');
            const reasonStr = String(it.reason ?? '').trim();
            const firstClause = reasonStr.split(/[。；！？]/)[0]?.trim() || '';
            const humanTitle = it.title ? String(it.title) : (firstClause || rawId);
            return {
              id: rawId,
              title: stripInlineMachineCodesFromHeadline(humanTitle),
              kind: 'step',
              depth: 0,
              status,
              rawStatus: String(it.verdict ?? it.disposition ?? status),
              group: '测试与门禁运行项',
              detail: sanitizePublicText(reqId ? `[${reqId}] ${reasonStr || (it.disposition === 'explicitly_skipped' ? '已按约定跳过' : '')}`.trim() : (reasonStr || (it.disposition === 'explicitly_skipped' ? '已按约定跳过' : ''))),
              blockedBy: [],
              sourceType: 'json',
              sourceLabel,
              children: [],
            };
          });
      } else if (isTestEvidence) {
        tree = parsed.runs
          .filter(r => r && typeof r === 'object')
          .map((r, i) => {
            const rawId = String(r.id ?? r.requirementId ?? `RUN-${i + 1}`);
            const reqId = typeof r.requirementId === 'string' && r.requirementId && r.requirementId !== rawId ? r.requirementId : '';
            const status = typeof r.exitCode === 'number' ? (r.exitCode === 0 ? 'done' : 'blocked') : 'done';
            return {
              id: rawId,
              title: sanitizePublicText(String(r.title ?? r.label ?? rawId)),
              kind: 'step',
              depth: 0,
              status,
              rawStatus: typeof r.exitCode === 'number' ? `exit=${r.exitCode}` : status,
              group: '实测命令执行记录',
              detail: sanitizePublicText(reqId ? `[${reqId}] ${String(r.command ?? '')}`.trim() : String(r.command ?? '')),
              blockedBy: [],
              sourceType: 'json',
              sourceLabel,
              children: [],
            };
          });
      } else {
        const topList = Array.isArray(parsed)
          ? parsed
          : (parsed?.waves || parsed?.phases || parsed?.milestones || parsed?.tasks || parsed?.steps || parsed?.actual_steps || []);
        tree = (Array.isArray(topList) ? topList : []).map((e, i) => convertNode(e, i, 0, 'JSON 阶段步骤')).filter(Boolean);
      }
      tasks.push(...collectLeafTasks(tree));
    } catch {}
  } else {
    const lines = String(content ?? '').split(/\r?\n/);
    let inFence = false;
    let currentGroup = '核心待办与执行阶段';
    let checkboxSeq = 0;
    let tableSeq = 0;
    const headingStack = [];
    const cbStack = [];
    const rootTreeNodes = [];

    const attachHeading = (level, cleanHeading) => {
      while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
      cbStack.length = 0;
      const node = {
        id: `HD-${headingStack.length + 1}-${cleanHeading.slice(0, 24)}`,
        title: cleanHeading,
        kind: level <= 2 ? 'wave' : 'stage',
        depth: headingStack.length,
        level,
        group: cleanHeading,
        blockedBy: [],
        sourceLabel,
        children: [],
      };
      if (headingStack.length > 0) headingStack[headingStack.length - 1].children.push(node);
      else rootTreeNodes.push(node);
      headingStack.push(node);
    };

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*```/.test(line)) { inFence = !inFence; continue; }
      if (inFence) continue;
      const headingMatch = /^(#{1,4})\s+(.+)$/.exec(line);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const cleanHeading = sanitizePublicText(cleanMarkdownInline(headingMatch[2]));
        if (cleanHeading) {
          currentGroup = cleanHeading;
          if (level >= 2) attachHeading(level, cleanHeading);
        }
        continue;
      }
      const cbMatch = /^(\s*)[-*+]\s+\[([ xX/\-~!])\]\s+(.+)$/.exec(line);
      if (cbMatch) {
        checkboxSeq += 1;
        const indent = cbMatch[1].replace(/\t/g, '  ').length;
        const mark = cbMatch[2].toLowerCase();
        const status = mark === 'x' ? 'done' : (mark === '!' ? 'blocked' : ((mark === '/' || mark === '-' || mark === '~') ? 'running' : 'todo'));
        const cleaned = sanitizePublicText(cleanMarkdownInline(cbMatch[3]));
        const idExtract = /^\[([A-Za-z0-9_.-]+)\]\s*(.+)$/.exec(cleaned);
        const blockedBy = extractBlockedBy(cleaned);
        while (cbStack.length > 0 && cbStack[cbStack.length - 1].indent >= indent) cbStack.pop();
        const parentContainer = cbStack.length > 0
          ? cbStack[cbStack.length - 1].node
          : (headingStack.length > 0 ? headingStack[headingStack.length - 1] : null);
        const node = {
          id: idExtract ? idExtract[1] : `TASK-${String(checkboxSeq).padStart(2, '0')}`,
          title: idExtract ? idExtract[2] : cleaned,
          kind: 'step',
          depth: parentContainer ? parentContainer.depth + 1 : 0,
          status,
          rawStatus: `[${mark}]`,
          group: currentGroup,
          detail: '',
          blockedBy,
          sourceType: 'markdown-checkbox',
          sourceLabel,
          children: [],
        };
        if (parentContainer) {
          if (parentContainer.kind === 'step') parentContainer.kind = 'task';
          parentContainer.children.push(node);
        } else {
          rootTreeNodes.push(node);
        }
        cbStack.push({ indent, node });
        continue;
      }
      if (/^\s*\|.+\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
        const splitCells = rowLine => rowLine.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
        const headers = splitCells(line).map(h => cleanMarkdownInline(h));
        const statusColIdx = headers.findIndex(h => /状态|当前安排|进展|status|phase/i.test(h));
        i += 2;
        while (i < lines.length && /^\s*\|.+\|\s*$/.test(lines[i])) {
          const rawCells = splitCells(lines[i]);
          const cells = rawCells.map(c => cleanMarkdownInline(c));
          let detectedStatus = null;
          let rawStatusText = '';
          for (const rc of rawCells) {
            if (/\[(done|process|todo|blocked|running)\]/i.test(rc)) {
              detectedStatus = normalizeTaskStatus(rc);
              rawStatusText = cleanMarkdownInline(rc);
              break;
            }
          }
          if (!detectedStatus && statusColIdx >= 0 && statusColIdx < rawCells.length) {
            detectedStatus = normalizeTaskStatus(rawCells[statusColIdx]);
            rawStatusText = cells[statusColIdx];
          }
          if (detectedStatus) {
            tableSeq += 1;
            const titleCell = cells.find((c, idx) => idx !== statusColIdx && c.length > 0) || `条目 ${tableSeq}`;
            const parentContainer = headingStack.length > 0 ? headingStack[headingStack.length - 1] : null;
            const leaf = {
              id: `ROW-${String(tableSeq).padStart(2, '0')}`,
              title: sanitizePublicText(titleCell),
              kind: 'step',
              depth: parentContainer ? parentContainer.depth + 1 : 0,
              status: detectedStatus,
              rawStatus: rawStatusText || detectedStatus,
              group: currentGroup,
              detail: sanitizePublicText(cells.slice(1).filter(Boolean).slice(0, 2).join(' | ')),
              blockedBy: [],
              sourceType: 'markdown-table',
              sourceLabel,
              children: [],
            };
            if (parentContainer) parentContainer.children.push(leaf);
            else rootTreeNodes.push(leaf);
          }
          i += 1;
        }
        i -= 1;
      }
    }

    const pruneEmptyContainers = nodes => nodes
      .map(n => {
        if (n.kind === 'wave' || n.kind === 'stage') {
          n.children = pruneEmptyContainers(n.children);
          return n.children.length > 0 ? n : null;
        }
        return n;
      })
      .filter(Boolean);
    tree = pruneEmptyContainers(rootTreeNodes);
    tasks.push(...collectLeafTasks(tree));
  }

  for (const rootNode of tree) aggregateTreeNode(rootNode);
  const total = tasks.length;
  const done = tasks.filter(t => t.status === 'done').length;
  const running = tasks.filter(t => t.status === 'running').length;
  const blocked = tasks.filter(t => t.status === 'blocked').length;
  const todo = tasks.filter(t => t.status === 'todo').length;
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  return {
    format,
    total,
    done,
    running,
    blocked,
    todo,
    percent,
    tasks,
    milestones: summarizeMilestones(tasks),
    tree,
    focusBanner: buildFocusBanner(tree, tasks),
  };
}
