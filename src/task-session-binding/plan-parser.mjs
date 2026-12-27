// @requirement REQ-STUDIO-018
// @feature STU021
// @scenario S-026
// Markdown 计划文档、SPEC CHG-* 切片、表格变更项与有序分层计划解析器。

import {
  cleanChangeReasonText,
  humanizeDocumentBaseTitle,
  stripLeadingMachineIdPrefix,
  summarizePathsByCapability,
} from '../human-semantic-summary.mjs';
import {
  extractExplicitListPath,
  extractInlineWritePaths,
  normalizeRelativeWritePath,
  normalizeTaskStatus,
} from './constants-and-metrics.mjs';
import { reconcileSpecTaskStatusConflicts } from '../human-semantic-summary/completion-status.mjs';

const DEPRECATED_SPEC_STATUSES = new Set(['deprecated', 'abandoned', 'archived', 'dropped', 'obsolete', 'retired']);

export function parseSpecFrontmatter(rawMarkdown) {
  const raw = String(rawMarkdown ?? '');
  const out = { id: '', title: '', status: '', relatedRequirements: [] };
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw);
  if (!fmMatch) return out;
  let listKey = null;
  for (const line of fmMatch[1].split(/\r?\n/)) {
    const item = /^\s*-\s+(.+?)\s*$/.exec(line);
    if (listKey && item) {
      if (listKey === 'related_requirements') {
        const v = item[1].replace(/^["']|["']$/g, '').trim();
        if (v) out.relatedRequirements.push(v);
      }
      continue;
    }
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) { listKey = null; continue; }
    const key = kv[1].trim();
    const val = kv[2].trim().replace(/^["']|["']$/g, '');
    listKey = null;
    if (key === 'id') out.id = val;
    else if (key === 'title') out.title = val;
    else if (key === 'status') out.status = val.toLowerCase();
    else if (key === 'related_requirements') {
      if (val.startsWith('[') && val.endsWith(']')) {
        for (const tok of val.slice(1, -1).split(/[,\s]+/)) {
          const t = tok.replace(/["']/g, '').trim();
          if (t) out.relatedRequirements.push(t);
        }
      } else if (val) {
        out.relatedRequirements.push(val);
      } else {
        listKey = 'related_requirements';
      }
    }
  }
  out.relatedRequirements = [...new Set(out.relatedRequirements)];
  return out;
}

export function isDeprecatedSpecStatus(status) {
  return DEPRECATED_SPEC_STATUSES.has(String(status || '').trim().toLowerCase());
}

function cleanWriteSetToken(rawTok) {
  const clean = String(rawTok ?? '')
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/[。；;，,]+$/g, '')
    .trim();
  if (!clean || clean.includes(' ') || clean.includes('，')) return '';
  if (/^(?:add|modify|delete|none|pending)$/i.test(clean)) return '';
  if (clean.includes('@') || /^https?:/i.test(clean)) return '';
  if (!clean.includes('/') && !/\.[a-z0-9]{1,8}$/i.test(clean)) return '';
  const norm = normalizeRelativeWritePath(clean);
  return norm && norm !== '.' ? norm : '';
}

export function collectWriteSetPathsFromValue(rawValue) {
  const src = String(rawValue ?? '');
  const out = [];
  const backticks = [...src.matchAll(/`([^`\n]+)`/g)].map(m => m[1]);
  if (backticks.length > 0) {
    for (const bt of backticks) {
      const p = cleanWriteSetToken(bt);
      if (p) out.push(p);
    }
    return [...new Set(out)];
  }
  for (const seg of src.split(/[、,，;；\s]+/)) {
    const p = cleanWriteSetToken(seg);
    if (p) out.push(p);
  }
  return [...new Set(out)];
}

/**
 * 仅从显式 `写集:` / `write:` 标引行或规范写集小节提取写集路径，严禁吞入正文任意反引号路径。
 */
export function extractExplicitWriteSetPaths(rawText) {
  const lines = String(rawText ?? '').split(/\r?\n/);
  const out = [];
  let inSection = false;
  let inFence = false;
  const pushPaths = value => {
    for (const p of collectWriteSetPathsFromValue(value)) {
      if (p && !out.includes(p)) out.push(p);
    }
  };
  for (const line of lines) {
    if (/^\s*```/.test(line)) { inFence = !inFence; continue; }
    if (inFence) {
      if (inSection) pushPaths(line);
      continue;
    }
    if (/^\s*#{1,6}\s+(?:\*{0,2})?(?:写集|write\s*set|write\s*paths?)(?:\*{0,2})?\s*$/i.test(line)) {
      inSection = true;
      continue;
    }
    if (inSection && /^\s*#{1,6}\s+/.test(line)) {
      inSection = false;
      continue;
    }
    const inline = /^\s*[-*]?\s*(?:\*{0,2})?(?:写集|write(?:Paths)?|write_paths|write\s*set)(?:\*{0,2})?\s*[:：]\s*(.*)$/i.exec(line);
    if (inline) {
      pushPaths(inline[1]);
      continue;
    }
    if (inSection) {
      const bullet = /^\s*[-*]\s+(.+)$/.exec(line);
      if (bullet) pushPaths(bullet[1]);
    }
  }
  return out;
}

function parsePlanHeaderStateHints(lines) {
  const topBlock = lines.slice(0, 25).join('\n');
  const doneChineseNums = new Set();
  const doneLetters = new Set();
  const waitingGates = new Set();
  const stageSpan = /第([一二三四五六七八九十]+)至第([一二三四五六七八九十]+)阶段[^\n]*?已全部执行完毕/.exec(topBlock);
  const cnOrder = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
  if (stageSpan) {
    const startIdx = cnOrder.indexOf(stageSpan[1]);
    const endIdx = cnOrder.indexOf(stageSpan[2]);
    if (startIdx >= 0 && endIdx >= startIdx) {
      for (let i = startIdx; i <= endIdx; i += 1) doneChineseNums.add(cnOrder[i]);
    }
  }
  const letterSpan = /阶段\s*([A-Z])\s*[～~-]\s*([A-Z])[^\n]*?已全部执行完毕/i.exec(topBlock);
  if (letterSpan) {
    const cStart = letterSpan[1].toUpperCase().charCodeAt(0);
    const cEnd = letterSpan[2].toUpperCase().charCodeAt(0);
    if (cEnd >= cStart && cEnd - cStart <= 12) {
      for (let c = cStart; c <= cEnd; c += 1) doneLetters.add(String.fromCharCode(c));
    }
  }
  for (const gm of topBlock.matchAll(/停在\s*\*{0,2}(Gate\s*\d+)/gi)) {
    waitingGates.add(gm[1].replace(/\s+/g, ' ').trim().toLowerCase());
  }
  return { doneChineseNums, doneLetters, waitingGates };
}

function inferNumberedItemStatus(lineText, phaseTitle, phaseGate, hints) {
  const combined = `${phaseTitle || ''} ${lineText || ''}`;
  if (/(?:已完成|已执行完毕|已签收|status:\s*passed)/i.test(lineText)) return 'done';
  if (/(?:等待人工|卡点|待拍板|waiting_gate)/i.test(lineText)) return 'waiting_gate';
  if (/(?:阻塞|blocked)/i.test(lineText)) return 'blocked';
  const gateNorm = String(phaseGate || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (gateNorm && hints.waitingGates.has(gateNorm)) return 'waiting_gate';
  const cnStageM = /第([一二三四五六七八九十]+)阶段/.exec(combined);
  if (cnStageM && hints.doneChineseNums.has(cnStageM[1])) return 'done';
  const letterStageM = /阶段\s*([A-Z])\b/.exec(combined);
  if (letterStageM && hints.doneLetters.has(letterStageM[1].toUpperCase())) return 'done';
  return 'todo';
}

function extractTaskMetadataFromLine(rawText, fallbackMilestoneId, seqIdx) {
  let clean = String(rawText ?? '').trim();
  let taskId = null;

  const bracketId = /^\[([A-Za-z0-9._-]+)\]\s*(.+)$/.exec(clean);
  if (bracketId) {
    taskId = bracketId[1];
    clean = bracketId[2].trim();
  } else {
    const prefixId = /^([A-Z]+-\d+(?:-\d+)?|M\d+-T\d+|CHG-[A-Z0-9-]+)\s*[:：\-]\s*(.+)$/.exec(clean);
    if (prefixId) {
      taskId = prefixId[1];
      clean = prefixId[2].trim();
    }
  }

  const dependsOnTaskIds = [];
  const depMatch = /(?:dependsOn|depends|依赖|前置)\s*[:：]\s*([^)）`,\n]+(?:\s*,\s*(?!(?:write|gate)\s*:)[^)）`\n]+)*)/i.exec(clean);
  if (depMatch) {
    for (const d of depMatch[1].replace(/`/g, '').split(/[,，\s]+/)) {
      const tok = d.trim();
      if (tok) dependsOnTaskIds.push(tok);
    }
  }

  let gateName = null;
  const gateMatch = /\[?Gate\s*[:：]\s*([^\]）)`,\n]+)\]?/i.exec(clean);
  if (gateMatch) gateName = gateMatch[1].trim();

  const expectedWritePaths = extractInlineWritePaths(clean);
  const displayTitle = clean
    .replace(/\([^)]*(?:dependsOn|depends|write|gate|依赖|前置)[^)]*\)/gi, '')
    .replace(/\[?Gate\s*[:：][^\]]+\]?/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    taskId: taskId || `${fallbackMilestoneId}-T${seqIdx}`,
    title: displayTitle || taskId || `任务 ${seqIdx}`,
    dependsOnTaskIds,
    gateName,
    expectedWritePaths,
  };
}

export function extractMarkdownDocTitle(lines) {
  let inFm = false;
  let fmChecked = false;
  let fmTitle = '';
  let inFence = false;
  for (let idx = 0; idx < lines.length; idx += 1) {
    const raw = lines[idx];
    const t = raw.trim();
    if (!fmChecked && idx === 0 && t === '---') {
      inFm = true;
      fmChecked = true;
      continue;
    }
    if (inFm) {
      if (t === '---') {
        inFm = false;
        continue;
      }
      const tm = /^title\s*:\s*(.+)$/i.exec(t);
      if (tm && !fmTitle) {
        fmTitle = tm[1].trim().replace(/^["']|["']$/g, '');
      }
      continue;
    }
    fmChecked = true;
    if (/^\s*```/.test(raw)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (t.startsWith('# ')) {
      const h1 = t.slice(2).replace(/`/g, '').trim();
      if (h1) return h1;
    }
  }
  return fmTitle;
}

export function finalizeTaskSemanticFields(task, titleMap = null) {
  const rawTitle = String(task.title || '').trim();
  const stripped = stripLeadingMachineIdPrefix(rawTitle);
  const writeSummary = summarizePathsByCapability(task.expectedWritePaths);
  const isBareCode = !stripped || stripped === task.taskId || /^CHG-[A-Za-z0-9-]+$/i.test(stripped);
  task.displayTitle = isBareCode
    ? (summarizePathsByCapability(task.expectedWritePaths, { verb: '完成' }) || stripped || rawTitle || '待推进开发任务')
    : (cleanChangeReasonText(stripped, titleMap) || stripped);
  task.changeReason = cleanChangeReasonText(task.changeReason || '', titleMap);
  task.changeSummary = writeSummary;
  return task;
}

export function parseMarkdownPlanDoc(rawMarkdown, sourceKind = 'execution_plan', { docPath = '', titleMap = null, specContext = null } = {}) {
  const lines = String(rawMarkdown ?? '').split(/\r?\n/);
  const rawDocTitle = extractMarkdownDocTitle(lines);
  const docHumanTitle = humanizeDocumentBaseTitle(docPath, rawDocTitle);
  const headerHints = parsePlanHeaderStateHints(lines);
  const milestones = [];
  const tasks = [];
  const seenTaskIds = new Set();
  const completionRecords = new Map();
  const specMeta = specContext && typeof specContext === 'object' && String(specContext.specId || '').trim()
    ? {
        specId: String(specContext.specId).trim(),
        specUid: `spec:${String(specContext.specId).trim()}`,
        specTitle: String(specContext.specTitle || specContext.specId || '').trim(),
        specPath: String(specContext.specRelPath || specContext.specPath || '').trim(),
        specStatus: String(specContext.specStatus || '').trim().toLowerCase(),
        relatedRequirements: Array.isArray(specContext.relatedRequirements) ? [...new Set(specContext.relatedRequirements.map(String).filter(Boolean))] : [],
      }
    : null;
  const specMilestone = specMeta
    ? {
        milestoneId: `SPEC:${specMeta.specId}`,
        title: specMeta.specTitle || specMeta.specId,
        orderIndex: 0,
        status: 'todo',
        gateName: null,
        specId: specMeta.specId,
        specUid: specMeta.specUid,
        specTitle: specMeta.specTitle,
        specPath: specMeta.specPath,
        specStatus: specMeta.specStatus,
        relatedRequirements: [...specMeta.relatedRequirements],
      }
    : null;
  if (specMilestone) milestones.push(specMilestone);

  let currentMilestone = null;
  let milestoneCounter = 0;
  let taskSeq = 0;
  let h2Index = 0;
  let inFence = false;
  let currentSpecTask = null;
  let inSpecTargetList = false;
  let activeCompletionRecord = null;
  let inCarriedIntoList = false;
  let currentNumberedPhase = null;
  let currentNumberedTask = null;

  const ensureMilestone = (title, explicitId = null, gateName = null) => {
    milestoneCounter += 1;
    const mIdMatch = /^(M\d+)\b/i.exec(title);
    const milestoneId = explicitId || (mIdMatch ? mIdMatch[1].toUpperCase() : `M${milestoneCounter}`);
    const existing = milestones.find(m => m.milestoneId === milestoneId || (m.title === title && !explicitId && !mIdMatch));
    if (existing) return existing;
    const ms = {
      milestoneId,
      title: title.replace(/^M\d+\s*[:：\-]?\s*/i, '').trim() || title,
      orderIndex: milestones.length,
      status: 'todo',
      gateName: gateName || null,
      _isAutoGeneratedId: !explicitId && !mIdMatch,
    };
    milestones.push(ms);
    return ms;
  };

  const extractHeadingGate = rawTitle => {
    const bracketGate = /\[Gate\s*[:：]\s*([^\]）)\n]+)\]/i.exec(rawTitle)
      || /\bGate\s*[:：]\s*([^\]）)\n]+)/i.exec(rawTitle);
    if (bracketGate) return bracketGate[1].trim();
    const cnGate = /【[^】]*?(Gate\s*\d+)[^】]*】/i.exec(rawTitle);
    if (cnGate) return cnGate[1].replace(/\s+/g, ' ').trim();
    return null;
  };

  const pushUniqueWritePaths = (targetArr, paths) => {
    for (const p of paths) {
      if (p && !targetArr.includes(p)) targetArr.push(p);
    }
  };

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    // 1. SPEC 七节完成记录标题：### CHG-*（不带标题，不创建空壳里程碑）
    const h3ChgRecord = /^###\s+`?(CHG-[A-Za-z0-9-]+)`?\s*$/i.exec(line);
    if (h3ChgRecord) {
      currentSpecTask = null;
      inSpecTargetList = false;
      currentNumberedPhase = null;
      currentNumberedTask = null;
      inCarriedIntoList = false;
      const recId = h3ChgRecord[1].trim();
      if (!completionRecords.has(recId)) {
        completionRecords.set(recId, { status: null, destinationPaths: [], carriedIntoPaths: [] });
      }
      activeCompletionRecord = completionRecords.get(recId);
      continue;
    }

    // 2. SPEC 三/四级变更项：### 或 #### `CHG-*` add/modify — 标题
    const chgHeading = /^\s*#{3,4}\s+`?(CHG-[A-Za-z0-9-]+)`?\s+(?:(?:add|modify|delete|update|remove|refactor|[a-z/]+)\s*[—\-:：]\s*|[—\-:：]\s*)(.+)$/i.exec(line)
      || /^####\s+`?(CHG-[A-Za-z0-9-]+)`?(?:\s+(?:[a-z/]+\s*[—\-:：]\s*)?(.*))?$/i.exec(line);
    if (chgHeading) {
      activeCompletionRecord = null;
      inCarriedIntoList = false;
      inSpecTargetList = false;
      currentNumberedPhase = null;
      currentNumberedTask = null;
      if (!currentMilestone) {
        currentMilestone = specMilestone || ensureMilestone(docHumanTitle || '实施变更阶段');
      }
      if (specMeta) currentMilestone = specMilestone;
      const rawId = chgHeading[1].trim();
      const rawRest = String(chgHeading[2] || '').replace(/`/g, '').replace(/^[—\-:：\s]+/, '').trim();
      const cleanedRest = stripLeadingMachineIdPrefix(rawRest) || rawRest;
      const taskId = seenTaskIds.has(rawId) ? `${rawId}-${++taskSeq}` : rawId;
      seenTaskIds.add(taskId);
      const specTask = {
        taskId,
        milestoneId: currentMilestone.milestoneId,
        parentTaskId: null,
        title: cleanedRest || rawId,
        displayTitle: cleanedRest || rawId,
        changeReason: '',
        changeSummary: '',
        status: 'todo',
        sourceKind,
        dependsOnTaskIds: [],
        gateName: currentMilestone.gateName || null,
        expectedWritePaths: specMeta ? [] : extractInlineWritePaths(chgHeading[2] || ''),
        boundSessionIds: [],
        overnightPolicy: null,
      };
      tasks.push(specTask);
      currentSpecTask = specTask;
      continue;
    }

    if (/^#{4,6}\s+/.test(line)) {
      currentSpecTask = null;
      inSpecTargetList = false;
      activeCompletionRecord = null;
      inCarriedIntoList = false;
      currentNumberedPhase = null;
      currentNumberedTask = null;
      continue;
    }

    // 3. 标准 ## / ### 里程碑标题
    const hd = /^(#{2,3})\s+(.+)$/.exec(line);
    if (hd) {
      currentSpecTask = null;
      inSpecTargetList = false;
      activeCompletionRecord = null;
      inCarriedIntoList = false;
      currentNumberedPhase = null;
      currentNumberedTask = null;
      if (specMeta) {
        continue;
      }
      if (hd[1] === '##') h2Index += 1;
      const rawTitle = hd[2].trim();
      const gateFound = extractHeadingGate(rawTitle);
      const cleanTitle = rawTitle.replace(/\[?Gate\s*[:：][^\]]+\]?/gi, '').replace(/<!--.*?-->/g, '').replace(/`/g, '').trim();
      if (cleanTitle) {
        currentMilestone = ensureMilestone(cleanTitle, null, gateFound);
      }
      continue;
    }

    // 3b. Markdown 表格形式定义的 CHG-* 变更行（首列为 CHG-*）
    if (line.trim().startsWith('|') && !/^\|\s*[-:]+/.test(line.trim())) {
      const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
      if (cells.length >= 2) {
        const c0Match = /^`?\*{0,2}(CHG-[A-Za-z0-9-]+)\*{0,2}`?$/i.exec(cells[0]);
        if (c0Match) {
          const rawId = c0Match[1].trim();
          if (!seenTaskIds.has(rawId)) {
            if (!currentMilestone) {
              currentMilestone = ensureMilestone(docHumanTitle || '实施变更阶段');
            }
            seenTaskIds.add(rawId);
            const rowPaths = extractInlineWritePaths(`target: ${cells.slice(1).join(' ')}`);
            const proseCells = [];
            let rowStatus = 'todo';
            for (const rawCell of cells.slice(1)) {
              const plainCell = rawCell.replace(/[`*]/g, '').trim();
              if (!plainCell || /^(?:add|modify|delete|update|remove|refactor|add\/modify)$/i.test(plainCell)) continue;
              if (/^(?:done|passed|completed|todo|pending|in_progress|open)$/i.test(plainCell)) {
                rowStatus = normalizeTaskStatus(plainCell);
                continue;
              }
              if (/^[A-Za-z0-9_./*{}-]+$/.test(plainCell) && plainCell.includes('/')) continue;
              proseCells.push(plainCell);
            }
            const tableTitle = stripLeadingMachineIdPrefix(proseCells[0] || '') || summarizePathsByCapability(rowPaths, { verb: '修改' }) || rawId;
            const tableReason = proseCells.length > 1 ? cleanChangeReasonText(proseCells[1], titleMap) : '';
            tasks.push({
              taskId: rawId,
              milestoneId: currentMilestone.milestoneId,
              parentTaskId: null,
              title: tableTitle,
              displayTitle: tableTitle,
              changeReason: tableReason,
              changeSummary: summarizePathsByCapability(rowPaths),
              status: rowStatus,
              sourceKind,
              dependsOnTaskIds: [],
              gateName: currentMilestone.gateName || null,
              expectedWritePaths: rowPaths,
              boundSessionIds: [],
              overnightPolicy: null,
            });
          }
          continue;
        }
      }
    }

    // 4. 完成记录内部字段解析（### CHG-* 之下）
    if (activeCompletionRecord) {
      const stM = /^\s*[-*]\s+status\s*[:：]\s*(.+)$/i.exec(line);
      if (stM) {
        activeCompletionRecord.status = normalizeTaskStatus(stM[1].trim().replace(/`/g, ''));
        inCarriedIntoList = false;
        continue;
      }
      const destM = /^\s*[-*]\s+current_artifact_destination\s*[:：]\s*(.+)$/i.exec(line);
      if (destM) {
        const p = extractExplicitListPath(destM[1]);
        if (p) activeCompletionRecord.destinationPaths.push(p);
        inCarriedIntoList = false;
        continue;
      }
      const ciM = /^\s*[-*]\s+carried_into\s*[:：]?\s*(.*)$/i.exec(line);
      if (ciM) {
        inCarriedIntoList = true;
        if (ciM[1]?.trim()) {
          for (const tok of ciM[1].split(/[、,，]+/)) {
            const p = extractExplicitListPath(tok);
            if (p) activeCompletionRecord.carriedIntoPaths.push(p);
          }
        }
        continue;
      }
      if (inCarriedIntoList) {
        const indM = /^\s{2,}[-*]\s+(.+)$/.exec(line);
        if (indM) {
          const p = extractExplicitListPath(indM[1]);
          if (p) activeCompletionRecord.carriedIntoPaths.push(p);
          continue;
        }
      }
      if (/^\s*[-*]\s+[A-Za-z0-9_]+\s*[:：]/.test(line)) {
        inCarriedIntoList = false;
      }
      continue;
    }

    // 5. SPEC ### / #### CHG-* 下的 - reason: / - target: / - status: 行
    if (currentSpecTask) {
      if (/^---+$/.test(line.trim())) {
        currentSpecTask = null;
        inSpecTargetList = false;
        continue;
      }
      const writeSetM = /^\s*[-*]?\s*(?:\*{0,2})?(?:写集|write(?:Paths)?|write_paths|write\s*set)(?:\*{0,2})?\s*[:：]\s*(.*)$/i.exec(line);
      if (writeSetM) {
        inSpecTargetList = false;
        pushUniqueWritePaths(currentSpecTask.expectedWritePaths, collectWriteSetPathsFromValue(writeSetM[1]));
        continue;
      }
      const reasonM = /^\s*[-*]\s+(?:\*{0,2})(?:reason|why|原因|变更原因|改动原因)(?:\*{0,2})\s*[:：]\s*(.+)$/i.exec(line);
      if (reasonM) {
        inSpecTargetList = false;
        currentSpecTask.changeReason = cleanChangeReasonText(reasonM[1].replace(/`/g, ''), titleMap);
        continue;
      }
      const tgtM = /^\s*[-*]\s+target\s*[:：]\s*(.*)$/i.exec(line);
      if (tgtM) {
        inSpecTargetList = true;
        if (tgtM[1]?.trim()) {
          pushUniqueWritePaths(currentSpecTask.expectedWritePaths, extractInlineWritePaths(`target: ${tgtM[1]}`));
        }
        continue;
      }
      if (inSpecTargetList) {
        const indTgt = /^\s{2,}[-*]\s+(.+)$/.exec(line);
        if (indTgt) {
          pushUniqueWritePaths(currentSpecTask.expectedWritePaths, extractInlineWritePaths(`target: ${indTgt[1]}`));
          continue;
        }
        if (/^\s*[-*]\s+\S/.test(line)) {
          inSpecTargetList = false;
        }
      }
      const stM = /^\s*[-*]\s+status\s*[:：]\s*(.+)$/i.exec(line);
      if (stM) {
        inSpecTargetList = false;
        currentSpecTask.status = normalizeTaskStatus(stM[1].trim().replace(/`/g, ''));
        continue;
      }
    }

    // 6. 原有标准复选框任务（100% 保持原样兼容性）
    const cb = /^\s*[-*+]\s+\[([ xX/~!?])\]\s+(.+)$/.exec(line);
    if (cb) {
      currentSpecTask = null;
      currentNumberedTask = null;
      if (!currentMilestone) {
        currentMilestone = specMilestone || ensureMilestone(sourceKind === 'handoff_md' ? '接力续跑待办' : '核心执行阶段');
      }
      if (specMeta) currentMilestone = specMilestone;
      taskSeq += 1;
      const meta = extractTaskMetadataFromLine(cb[2], currentMilestone.milestoneId, taskSeq);
      const status = normalizeTaskStatus(null, cb[1]);
      const finalId = seenTaskIds.has(meta.taskId) ? `${meta.taskId}-${taskSeq}` : meta.taskId;
      seenTaskIds.add(finalId);
      tasks.push({
        taskId: finalId,
        milestoneId: currentMilestone.milestoneId,
        parentTaskId: null,
        title: meta.title,
        status,
        sourceKind,
        dependsOnTaskIds: meta.dependsOnTaskIds,
        gateName: meta.gateName || currentMilestone.gateName || null,
        expectedWritePaths: meta.expectedWritePaths,
        boundSessionIds: [],
        overnightPolicy: null,
      });
      continue;
    }

    if (currentSpecTask) {
      continue;
    }

    // 7. 有序数字分层计划：子任务 `   2.1. **标题**：...`
    const numSub = /^\s*(\d+\.\d+)\.?\s+\*\*(.+?)\*\*(?:[:：]?\s*(.*))?$/.exec(line);
    if (numSub) {
      const subNum = numSub[1];
      const subTitle = numSub[2].replace(/`/g, '').trim();
      const restText = String(numSub[3] || '');
      const targetMs = currentNumberedPhase?.milestone || currentMilestone || ensureMilestone('核心执行阶段');
      taskSeq += 1;
      const basePlanId = `PLAN-${subNum}`;
      let planTaskId = basePlanId;
      if (seenTaskIds.has(planTaskId)) {
        planTaskId = h2Index > 0 ? `PLAN-S${h2Index}-${subNum}` : `PLAN-${subNum}-${taskSeq}`;
      }
      if (seenTaskIds.has(planTaskId)) {
        planTaskId = `${planTaskId}-${taskSeq}`;
      }
      seenTaskIds.add(planTaskId);

      const inlineGate = extractHeadingGate(`${subTitle} ${restText}`);
      const numTask = {
        taskId: planTaskId,
        milestoneId: targetMs.milestoneId,
        parentTaskId: null,
        title: subTitle || planTaskId,
        status: inferNumberedItemStatus(`${subTitle} ${restText}`, currentNumberedPhase?.title, inlineGate || targetMs.gateName, headerHints),
        sourceKind,
        dependsOnTaskIds: [],
        gateName: inlineGate || targetMs.gateName || null,
        expectedWritePaths: extractInlineWritePaths(`${numSub[2]} ${restText}`),
        boundSessionIds: [],
        overnightPolicy: null,
      };
      tasks.push(numTask);
      currentNumberedTask = numTask;
      continue;
    }

    // 8. 有序数字分层计划：顶层阶段 `1. **标题**`
    const numPhase = /^\s*(\d+)\.\s+\*\*(.+?)\*\*(?:[:：]?\s*(.*))?$/.exec(line);
    if (numPhase) {
      currentNumberedTask = null;
      const phaseTitle = numPhase[2].replace(/`/g, '').trim().slice(0, 88);
      const gateFound = extractHeadingGate(`${numPhase[2]} ${numPhase[3] || ''}`);
      const ms = ensureMilestone(phaseTitle, null, gateFound);
      currentMilestone = ms;
      currentNumberedPhase = { num: numPhase[1], title: numPhase[2], gateName: gateFound, milestone: ms };
      continue;
    }

    // 9. 有序数字子任务下的缩进子项补充写集（如 `   - 切片 D2...`）
    if (currentNumberedTask) {
      if (/^\s{4,}[-*]\s+/.test(line)) {
        pushUniqueWritePaths(currentNumberedTask.expectedWritePaths, extractInlineWritePaths(line));
        continue;
      }
      if (line.trim() === '' || /^---+$/.test(line.trim())) {
        currentNumberedTask = null;
      }
    }
  }

  // 合并第七节 ### CHG-* 完成记录
  for (const [chgId, rec] of completionRecords.entries()) {
    let targetTask = tasks.find(t => t.taskId === chgId);
    const mergedRecPaths = [];
    pushUniqueWritePaths(mergedRecPaths, rec.destinationPaths);
    pushUniqueWritePaths(mergedRecPaths, rec.carriedIntoPaths);
    if (!targetTask) {
      const recMs = specMilestone || ensureMilestone(docHumanTitle || '历史变更归档');
      const synthTitle = summarizePathsByCapability(mergedRecPaths, { verb: '完成' })
        || (docHumanTitle ? `${docHumanTitle}变更归档` : '历史变更归档项');
      targetTask = {
        taskId: chgId,
        milestoneId: recMs.milestoneId,
        parentTaskId: null,
        title: synthTitle,
        displayTitle: synthTitle,
        changeReason: '',
        changeSummary: summarizePathsByCapability(mergedRecPaths),
        status: 'todo',
        sourceKind,
        dependsOnTaskIds: [],
        gateName: null,
        expectedWritePaths: [],
        boundSessionIds: [],
        overnightPolicy: null,
      };
      tasks.push(targetTask);
    }
    if (rec.status) targetTask.status = rec.status;
    pushUniqueWritePaths(targetTask.expectedWritePaths, rec.destinationPaths);
    pushUniqueWritePaths(targetTask.expectedWritePaths, rec.carriedIntoPaths);
  }

  if (specMeta && specMilestone && tasks.length === 0) {
    const fallbackPaths = extractExplicitWriteSetPaths(rawMarkdown);
    const fallbackTitle = specMeta.specTitle || specMeta.specId || docHumanTitle || '规格实施任务';
    tasks.push({
      taskId: `spec:${specMeta.specId}`,
      milestoneId: specMilestone.milestoneId,
      parentTaskId: null,
      title: fallbackTitle,
      displayTitle: fallbackTitle,
      changeReason: '',
      changeSummary: '',
      status: 'todo',
      sourceKind: 'spec_fallback',
      dependsOnTaskIds: [],
      gateName: null,
      expectedWritePaths: fallbackPaths,
      boundSessionIds: [],
      overnightPolicy: null,
    });
  }
  if (specMeta && specMilestone) {
    for (const t of tasks) {
      t.milestoneId = specMilestone.milestoneId;
      t.specId = specMeta.specId;
      t.specUid = specMeta.specUid;
      t.specTitle = specMeta.specTitle;
      t.specPath = specMeta.specPath;
      t.specStatus = specMeta.specStatus;
      t.relatedRequirements = [...specMeta.relatedRequirements];
    }
    specMilestone.status = tasks.every(t => t.status === 'done') ? 'done' : (tasks.some(t => t.status === 'in_progress') ? 'in_progress' : 'todo');
    reconcileSpecTaskStatusConflicts([specMilestone], tasks.filter(t => t.milestoneId === specMilestone.milestoneId));
  }
  for (const t of tasks) {
    finalizeTaskSemanticFields(t, titleMap);
  }

  // 清理无任何关联任务且无 Gate 的纯说明型空里程碑，并紧凑重编号自动生成的里程碑 ID
  let finalMilestones = milestones;
  if (tasks.length > 0) {
    const taskMsIds = new Set(tasks.map(t => t.milestoneId));
    const filtered = milestones.filter(ms => taskMsIds.has(ms.milestoneId) || Boolean(ms.gateName));
    if (filtered.length > 0) finalMilestones = filtered;
  }
  const explicitIds = new Set(finalMilestones.filter(ms => !ms._isAutoGeneratedId).map(ms => ms.milestoneId));
  const compactRemap = new Map();
  let nextAutoIdx = 1;
  for (let idx = 0; idx < finalMilestones.length; idx += 1) {
    const ms = finalMilestones[idx];
    ms.orderIndex = idx;
    if (ms._isAutoGeneratedId) {
      while (explicitIds.has(`M${nextAutoIdx}`)) nextAutoIdx += 1;
      const cleanId = `M${nextAutoIdx}`;
      nextAutoIdx += 1;
      if (cleanId !== ms.milestoneId) {
        compactRemap.set(ms.milestoneId, cleanId);
        ms.milestoneId = cleanId;
      }
      explicitIds.add(cleanId);
    }
  }
  if (compactRemap.size > 0) {
    for (const t of tasks) {
      if (compactRemap.has(t.milestoneId)) {
        t.milestoneId = compactRemap.get(t.milestoneId);
      }
    }
  }

  return { milestones: finalMilestones, tasks };
}
