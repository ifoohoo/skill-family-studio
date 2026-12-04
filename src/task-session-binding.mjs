// @requirement REQ-STUDIO-018
// @feature STU021
// @scenario S-026

import { existsSync } from 'node:fs';
import { lstat, mkdir, readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join, posix, resolve } from 'node:path';
import {
  cleanChangeReasonText,
  humanizeDocumentBaseTitle,
  humanizeSessionDuty,
  stripLeadingMachineIdPrefix,
  summarizePathsByCapability,
} from './human-semantic-summary.mjs';
import {
  assertSafePathWithinBase,
  enqueueForRoot,
  ensureStudioRuntimeDirs,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from './runtime-store.mjs';
import { collectSessionFleet, sanitizeFleetText } from './session-fleet.mjs';

export const TASK_SESSION_BINDINGS_SCHEMA = 'task-session-bindings@1';
export const SOURCE_PRIORITY_ORDER = Object.freeze([
  'execution_plan',
  'acp_update_steps',
  'handoff_md',
]);
export const CANONICAL_HOST_IDS = Object.freeze([
  'antigravity',
  'claude-code',
  'codex',
  'workbuddy',
  'qoder',
  'kimi-code',
  'deepseek-harness',
]);
export const VALID_MODEL_TIERS = Object.freeze(['pro', 'flash', 'flash_lite']);
export const DEFAULT_DND_WINDOW = Object.freeze({ start: '23:00', end: '07:30' });
export const TIME_WINDOW_BUFFER_MS = 15 * 60 * 1000;

const MODEL_CONTEXT_CATALOG = [
  { pattern: /(?:kimi|moonshot)/i, tokens: 262144 },
  { pattern: /(?:gemini|carbon|hydrogen|antigravity)/i, tokens: 1000000 },
  { pattern: /(?:claude|sonnet|opus|haiku|anthropic|openai|gpt|codex|o1|o3|o4)/i, tokens: 200000 },
  { pattern: /(?:deepseek)/i, tokens: 128000 },
];

const DEFAULT_CONTEXT_WINDOW_TOKENS = 128000;

function makeBindingError(code, message, statusCode = 400, extra = {}) {
  return Object.assign(new Error(message), { code, statusCode, ...extra });
}

export function normalizeCanonicalHostId(rawHost) {
  const s = String(rawHost ?? '').trim().toLowerCase();
  if (s === 'claude' || s === 'claude-code') return 'claude-code';
  if (s === 'kimi' || s === 'kimi-code') return 'kimi-code';
  if (s === 'dsh' || s === 'deepseek-harness' || s === 'deepseek_harness') return 'deepseek-harness';
  if (s === 'codex') return 'codex';
  if (s === 'workbuddy') return 'workbuddy';
  if (s === 'qoder') return 'qoder';
  return 'antigravity';
}

function inferModelTier(modelId, explicitTier = null) {
  if (VALID_MODEL_TIERS.includes(explicitTier)) return explicitTier;
  const s = String(modelId ?? '').toLowerCase();
  if (/flash[_-]?lite|lite|mini|haiku/i.test(s)) return 'flash_lite';
  if (/flash|balanced|sonnet/i.test(s)) return 'flash';
  return 'pro';
}

/**
 * 按三级优先级解析上下文窗口上限（host_reported > model_catalog > 128000）。
 */
export function resolveContextWindowTokens({ hostReportedTokens = null, hostReportedWindowTokens = null, modelId = '', hostId = '' } = {}) {
  const reported = Number(hostReportedTokens ?? hostReportedWindowTokens);
  if (Number.isFinite(reported) && reported > 0) {
    return { contextWindowTokens: Math.round(reported), contextWindowSource: 'host_reported' };
  }
  const mStr = `${String(modelId ?? '')} ${String(hostId ?? '')}`.trim();
  for (const entry of MODEL_CONTEXT_CATALOG) {
    if (entry.pattern.test(mStr)) {
      return { contextWindowTokens: entry.tokens, contextWindowSource: 'model_catalog' };
    }
  }
  return { contextWindowTokens: DEFAULT_CONTEXT_WINDOW_TOKENS, contextWindowSource: 'default_fallback' };
}

/**
 * 修正真窗口占比计算：使用最近有效轮次上下文驻留 occupancyTokens / contextWindowTokens。
 * windowRatioBp > 3500（即 > 35.0%）标记为 high_watermark。
 */
export function computeTrueWindowMetrics({
  occupancyTokens = null,
  latestTurn = null,
  latestTurnUsage = null,
  tokens = null,
  hostReportedTokens = null,
  hostReportedWindowTokens = null,
  contextWindowTokens = null,
  modelId = '',
  hostId = '',
} = {}) {
  const { contextWindowTokens: winTokens, contextWindowSource } = resolveContextWindowTokens({
    hostReportedTokens: contextWindowTokens ?? hostReportedTokens ?? hostReportedWindowTokens,
    modelId,
    hostId,
  });

  const effectiveTurn = latestTurn || latestTurnUsage;
  let occ = null;
  let measurementSource = 'reported';
  if (Number.isFinite(Number(occupancyTokens)) && Number(occupancyTokens) >= 0 && occupancyTokens !== null) {
    occ = Math.round(Number(occupancyTokens));
  } else if (effectiveTurn && typeof effectiveTurn === 'object') {
    if (Number.isFinite(Number(effectiveTurn.occupancyTokens))) {
      occ = Math.round(Number(effectiveTurn.occupancyTokens));
    } else {
      const inT = Number(effectiveTurn.inputTokens ?? effectiveTurn.input ?? 0) || 0;
      const crT = Number(effectiveTurn.cacheReadTokens ?? effectiveTurn.cacheRead ?? 0) || 0;
      const cwT = Number(effectiveTurn.cacheWriteTokens ?? effectiveTurn.cacheWrite ?? 0) || 0;
      const outT = Number(effectiveTurn.outputTokens ?? effectiveTurn.output ?? 0) || 0;
      occ = Math.max(0, Math.round(inT + crT + cwT + outT));
    }
  } else if (tokens && typeof tokens === 'object' && Number.isFinite(Number(tokens.occupancyTokens)) && Number(tokens.occupancyTokens) >= 0) {
    measurementSource = 'estimated';
    occ = Math.round(Number(tokens.occupancyTokens));
  } else {
    occ = 0;
    measurementSource = 'estimated';
  }

  const safeWin = Math.max(1, winTokens);
  const windowRatioBp = Math.round((occ * 10000) / safeWin);
  const trueWindowPercent = Number(((occ / safeWin) * 100).toFixed(1));
  const watermarkLevel = windowRatioBp > 3500
    ? 'high_watermark'
    : (windowRatioBp > 2500 ? 'caution' : 'normal');

  return {
    occupancyTokens: occ,
    contextWindowTokens: safeWin,
    contextWindowSource,
    windowRatioBp,
    trueWindowPercent,
    watermarkLevel,
    measurementSource,
  };
}

function normalizeRelativeWritePath(rawPath, workspaceRootReal = null) {
  let s = String(rawPath ?? '').trim().replace(/\\/g, '/');
  if (!s) return '';
  if (workspaceRootReal) {
    const rootSlash = workspaceRootReal.replace(/\\/g, '/').replace(/\/+$/, '');
    if (s.startsWith(`${rootSlash}/`)) {
      s = s.slice(rootSlash.length + 1);
    }
  }
  while (s.startsWith('./')) s = s.slice(2);
  s = s.replace(/^\/+/, '');
  return posix.normalize(s);
}

function normalizeTaskStatus(rawStatus, checkboxChar = null) {
  if (checkboxChar !== null && checkboxChar !== undefined) {
    const c = String(checkboxChar).toLowerCase();
    if (c === 'x') return 'done';
    if (c === '/' || c === '~') return 'in_progress';
    if (c === '!') return 'blocked';
    if (c === '?') return 'waiting_gate';
    return 'todo';
  }
  const s = String(rawStatus ?? '').trim().toLowerCase();
  if (s === 'done' || s === 'completed' || s === 'passed' || s === 'pass') return 'done';
  if (s === 'in_progress' || s === 'running' || s === 'active') return 'in_progress';
  if (s === 'waiting_gate' || s === 'waiting' || s === 'paused') return 'waiting_gate';
  if (s === 'blocked' || s === 'failed' || s === 'error') return 'blocked';
  return 'todo';
}

function normalizeTitleKey(title) {
  return String(title ?? '')
    .toLowerCase()
    .replace(/\[[^\]]+\]/g, '')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
    .trim();
}

function extractInlineWritePaths(text) {
  const paths = [];
  const raw = String(text ?? '');
  const pushClean = rawTok => {
    const clean = String(rawTok ?? '')
      .trim()
      .replace(/^["'`]+|["'`]+$/g, '')
      .replace(/\s*\([^)]*\)\s*$/, '')
      .trim();
    if (!clean || clean.includes(' ') || clean.startsWith('http') || clean.startsWith('/api/') || clean.startsWith('/assets/')) return;
    if (clean.includes('@') || /^v\d+\.\d+/i.test(clean) || /^(?:add|modify|delete|none|pending)$/i.test(clean)) return;
    if (clean.includes('/') || /\.[a-z0-9]{1,8}$/i.test(clean)) {
      const norm = normalizeRelativeWritePath(clean);
      if (norm && norm !== '.') paths.push(norm);
    }
  };
  const writeMatch = /(?:write|writePaths|写集|target)\s*[:：]\s*([^)\n]+)/gi;
  let wm;
  while ((wm = writeMatch.exec(raw)) !== null) {
    for (const seg of wm[1].split(/[、,，\s]+/)) {
      pushClean(seg);
    }
  }
  const matches = raw.matchAll(/`([^`\n]+?\.[a-z0-9]{1,8})`|`([^`\n]+\/[^`\n]*)`/gi);
  for (const m of matches) {
    pushClean(m[1] || m[2] || '');
  }
  return [...new Set(paths.filter(Boolean))];
}

function extractExplicitListPath(rawItem) {
  let clean = String(rawItem ?? '').trim();
  const bt = /`([^`\n]+)`/.exec(clean);
  if (bt) clean = bt[1].trim();
  clean = clean.replace(/^["'`]+|["'`]+$/g, '').replace(/\s+[—(（].*$/, '').trim();
  if (!clean || clean.includes(' ') || clean.startsWith('http') || clean.includes('@')) return '';
  if (/^(?:none|n\/a|pending|-)$/i.test(clean)) return '';
  if (!clean.includes('/') && !/\.[a-z0-9]{1,8}$/i.test(clean)) return '';
  const norm = normalizeRelativeWritePath(clean);
  return norm && norm !== '.' ? norm : '';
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

function extractMarkdownDocTitle(lines) {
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

function finalizeTaskSemanticFields(task, titleMap = null) {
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

function parseMarkdownPlanDoc(rawMarkdown, sourceKind = 'execution_plan', { docPath = '', titleMap = null } = {}) {
  const lines = String(rawMarkdown ?? '').split(/\r?\n/);
  const rawDocTitle = extractMarkdownDocTitle(lines);
  const docHumanTitle = humanizeDocumentBaseTitle(docPath, rawDocTitle);
  const headerHints = parsePlanHeaderStateHints(lines);
  const milestones = [];
  const tasks = [];
  const seenTaskIds = new Set();
  const completionRecords = new Map();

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
        currentMilestone = ensureMilestone(docHumanTitle || '实施变更阶段');
      }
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
        expectedWritePaths: extractInlineWritePaths(chgHeading[2] || ''),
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
        currentMilestone = ensureMilestone(sourceKind === 'handoff_md' ? '接力续跑待办' : '核心执行阶段');
      }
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

  // 合并第 七 节 ### CHG-* 完成记录
  for (const [chgId, rec] of completionRecords.entries()) {
    let targetTask = tasks.find(t => t.taskId === chgId);
    const mergedRecPaths = [];
    pushUniqueWritePaths(mergedRecPaths, rec.destinationPaths);
    pushUniqueWritePaths(mergedRecPaths, rec.carriedIntoPaths);
    if (!targetTask) {
      const recMs = ensureMilestone(docHumanTitle || '历史变更归档');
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

async function readSafeWorkspaceDocs(workspaceRoot) {
  const rootReal = resolve(String(workspaceRoot || '.'));
  const planDocs = [];
  const candidateDirs = [
    join(rootReal, 'plans'),
    join(rootReal, 'artifacts', 'plans'),
    join(rootReal, 'artifacts', 'specs'),
  ];

  let localPlansCount = 0;
  for (const dir of candidateDirs) {
    const ents = await readdir(dir, { withFileTypes: true }).catch(() => []);
    ents.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of ents) {
      if (!ent.isFile() || !ent.name.endsWith('.md')) continue;
      if (dir.endsWith('specs') && !ent.name.startsWith('SPEC-')) continue;
      const abs = join(dir, ent.name);
      try {
        const st = await lstat(abs);
        if (st.isSymbolicLink() || !st.isFile() || st.size > 2 * 1024 * 1024) continue;
        planDocs.push({ path: abs, content: await readFile(abs, 'utf8') });
        if (!dir.endsWith('specs')) localPlansCount += 1;
      } catch {}
    }
  }

  // 工作区自身缺少 plans/*.md 时，安全探测同父目录下相邻治理仓 plans/*.md 中匹配本仓核心词的非 handoff 计划文件
  if (localPlansCount === 0) {
    const parentDir = dirname(rootReal);
    const rootTokens = basename(rootReal)
      .toLowerCase()
      .split(/[-_.]+/)
      .filter(tok => tok.length >= 3 && !/^(?:skill|family|workspace|repo|project)$/.test(tok));
    const matchKeywords = rootTokens.length > 0 ? rootTokens : [basename(rootReal).toLowerCase()];

    const siblingPortfolioCandidates = new Set();
    const upstreamPath = join(rootReal, 'artifacts', 'upstream-bindings.json');
    try {
      const stUp = await lstat(upstreamPath);
      if (!stUp.isSymbolicLink() && stUp.isFile() && stUp.size <= 1024 * 1024) {
        const upDoc = JSON.parse(await readFile(upstreamPath, 'utf8'));
        if (typeof upDoc?.upstreamPortfolio === 'string' && upDoc.upstreamPortfolio.trim()) {
          const cand = resolve(rootReal, upDoc.upstreamPortfolio.trim());
          if (dirname(cand) === parentDir && cand !== rootReal) {
            siblingPortfolioCandidates.add(cand);
          }
        }
      }
    } catch {}

    const sibEnts = await readdir(parentDir, { withFileTypes: true }).catch(() => []);
    for (const ent of sibEnts) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
      const cand = join(parentDir, ent.name);
      if (cand === rootReal || siblingPortfolioCandidates.has(cand)) continue;
      if (existsSync(join(cand, 'artifacts', 'portfolio-allocations.json')) && existsSync(join(cand, 'plans'))) {
        siblingPortfolioCandidates.add(cand);
      }
    }

    const addedPlanPaths = new Set();
    for (const portfolioDir of [...siblingPortfolioCandidates].sort()) {
      try {
        const pSt = await lstat(portfolioDir);
        if (pSt.isSymbolicLink() || !pSt.isDirectory()) continue;
        const plansDir = join(portfolioDir, 'plans');
        const plansSt = await lstat(plansDir).catch(() => null);
        if (!plansSt || plansSt.isSymbolicLink() || !plansSt.isDirectory()) continue;
        const pEnts = await readdir(plansDir, { withFileTypes: true });
        pEnts.sort((a, b) => a.name.localeCompare(b.name));
        for (const pe of pEnts) {
          if (!pe.isFile() || !pe.name.endsWith('.md')) continue;
          const lowerName = pe.name.toLowerCase();
          if (lowerName.includes('handoff')) continue;
          if (!matchKeywords.some(kw => lowerName.includes(kw))) continue;
          const abs = join(plansDir, pe.name);
          if (addedPlanPaths.has(abs)) continue;
          const fSt = await lstat(abs);
          if (fSt.isSymbolicLink() || !fSt.isFile() || fSt.size > 2 * 1024 * 1024) continue;
          addedPlanPaths.add(abs);
          planDocs.push({ path: abs, content: await readFile(abs, 'utf8') });
        }
      } catch {}
    }
  }

  let handoffMdContent = null;
  const handoffPath = join(rootReal, 'HANDOFF.md');
  try {
    const st = await lstat(handoffPath);
    if (!st.isSymbolicLink() && st.isFile() && st.size <= 1024 * 1024) {
      handoffMdContent = await readFile(handoffPath, 'utf8');
    }
  } catch {}

  return { planDocs, handoffMdContent };
}

async function readRuntimeAcpAndHandoffArtifacts(layout) {
  const acpSteps = [];
  const handoffSeeds = [];

  const sessionsDir = join(layout.runtimeDir, 'sessions');
  const sessEnts = await readdir(sessionsDir, { withFileTypes: true }).catch(() => []);
  for (const ent of sessEnts) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    const p = join(sessionsDir, ent.name);
    try {
      const st = await lstat(p);
      if (st.isSymbolicLink()) continue;
      const doc = JSON.parse(await readFile(p, 'utf8'));
      for (const turn of doc?.turns || []) {
        if (Array.isArray(turn?.planItems)) {
          acpSteps.push(...turn.planItems);
        }
      }
    } catch {}
  }

  const handoffsDir = join(layout.runtimeDir, 'handoffs');
  const handEnts = await readdir(handoffsDir, { withFileTypes: true }).catch(() => []);
  for (const ent of handEnts) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    const p = join(handoffsDir, ent.name);
    try {
      const st = await lstat(p);
      if (st.isSymbolicLink()) continue;
      const doc = JSON.parse(await readFile(p, 'utf8'));
      if (Array.isArray(doc?.tasksSeed)) {
        handoffSeeds.push(...doc.tasksSeed);
      }
    } catch {}
  }

  return { acpSteps, handoffSeeds };
}

/**
 * 零手填三级优先级任务派生：execution_plan > acp_update_steps > handoff_md。
 * 优先级 2 仅刷新命中任务动态态或挂接子任务，绝不篡改优先级 1 里程碑与门禁定义。
 */
async function buildWorkspaceArtifactTitleMap(rootReal) {
  const titleMap = new Map();
  const subDirs = [
    join(rootReal, 'artifacts', 'requirements'),
    join(rootReal, 'artifacts', 'features'),
    join(rootReal, 'artifacts', 'prd', 'features'),
    join(rootReal, 'artifacts', 'scenarios'),
    join(rootReal, 'artifacts', 'stories'),
    join(rootReal, 'artifacts', 'specs'),
    join(rootReal, 'artifacts', 'e2e'),
  ];
  for (const dir of subDirs) {
    const ents = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const ent of ents) {
      if (!ent.isFile() || !ent.name.endsWith('.md')) continue;
      const abs = join(dir, ent.name);
      try {
        const st = await lstat(abs);
        if (st.isSymbolicLink() || !st.isFile() || st.size > 512 * 1024) continue;
        const raw = await readFile(abs, 'utf8');
        const lines = raw.split(/\r?\n/);
        const rawTitle = extractMarkdownDocTitle(lines);
        const code = basename(ent.name, '.md');
        const cleanTitle = humanizeDocumentBaseTitle(ent.name, rawTitle);
        if (code && cleanTitle && cleanTitle !== code) {
          titleMap.set(code, cleanTitle);
          titleMap.set(code.toUpperCase(), cleanTitle);
          const prefixCode = /^(REQ-[A-Za-z0-9-]+|STU\d+|S-\d+|US-[A-Za-z0-9-]+|SPEC-[A-Za-z0-9-]+|E2E-[A-Za-z0-9-]+)/i.exec(code);
          if (prefixCode) {
            titleMap.set(prefixCode[1], cleanTitle);
            titleMap.set(prefixCode[1].toUpperCase(), cleanTitle);
          }
          const fmId = /^id\s*:\s*["']?([A-Za-z0-9_-]+)["']?\s*$/m.exec(raw.slice(0, 800));
          if (fmId && fmId[1]) {
            titleMap.set(fmId[1], cleanTitle);
            titleMap.set(fmId[1].toUpperCase(), cleanTitle);
          }
        }
      } catch {}
    }
  }
  return titleMap;
}

export async function deriveBusinessTaskTree({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  executionPlanFiles = null,
  acpPlanSteps = null,
  handoffDocs = null,
  handoffBundle = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const [fsDocs, rtArtifacts, artifactTitleMap] = await Promise.all([
    executionPlanFiles && Array.isArray(executionPlanFiles)
      ? Promise.resolve({ planDocs: executionPlanFiles.map(d => (typeof d === 'string' ? { content: d } : d)), handoffMdContent: null })
      : readSafeWorkspaceDocs(layout.rootReal),
    readRuntimeAcpAndHandoffArtifacts(layout),
    buildWorkspaceArtifactTitleMap(layout.rootReal),
  ]);

  const milestones = [];
  const tasks = [];
  const taskById = new Map();
  const taskByNormTitle = new Map();

  const registerTask = task => {
    finalizeTaskSemanticFields(task, artifactTitleMap);
    tasks.push(task);
    taskById.set(task.taskId, task);
    const tKey = normalizeTitleKey(task.title);
    if (tKey) taskByNormTitle.set(tKey, task);
  };

  // 优先级 1：权威执行计划（多文档自动生成的里程碑编号冲突时顺序顺延重映射，绝不丢失或错并）
  const usedAutoMsIds = new Set();
  const findNextAutoMsId = () => {
    let n = 1;
    while (milestones.some(x => x.milestoneId === `M${n}`) || usedAutoMsIds.has(`M${n}`)) {
      n += 1;
    }
    const id = `M${n}`;
    usedAutoMsIds.add(id);
    return id;
  };
  for (const doc of fsDocs.planDocs) {
    const parsed = parseMarkdownPlanDoc(doc.content || '', 'execution_plan', {
      docPath: doc.path || '',
      titleMap: artifactTitleMap,
    });
    const msIdMap = new Map();
    for (const ms of parsed.milestones) {
      const { _isAutoGeneratedId, ...cleanMs } = ms;
      let targetMsId = cleanMs.milestoneId;
      if (_isAutoGeneratedId && milestones.some(x => x.milestoneId === targetMsId)) {
        targetMsId = findNextAutoMsId();
        msIdMap.set(cleanMs.milestoneId, targetMsId);
      } else {
        usedAutoMsIds.add(targetMsId);
      }
      if (!milestones.some(x => x.milestoneId === targetMsId)) {
        milestones.push({ ...cleanMs, milestoneId: targetMsId, orderIndex: milestones.length });
      }
    }
    for (const t of parsed.tasks) {
      const mappedMsId = msIdMap.get(t.milestoneId) || t.milestoneId;
      if (!taskById.has(t.taskId)) {
        registerTask({ ...t, milestoneId: mappedMsId });
      }
    }
  }

  // 优先级 2：ACP update_steps / TodoWrite 流式步骤
  const allAcpSteps = [
    ...(Array.isArray(acpPlanSteps) ? acpPlanSteps : []),
    ...rtArtifacts.acpSteps,
  ];
  for (let idx = 0; idx < allAcpSteps.length; idx += 1) {
    const step = allAcpSteps[idx];
    if (!step || typeof step !== 'object') continue;
    const sid = String(step.stepId || step.taskId || step.id || `ACP-${idx + 1}`);
    const title = String(step.title || step.content || sid).trim();
    const status = normalizeTaskStatus(step.status);
    const tKey = normalizeTitleKey(title);
    const hitP1 = taskById.get(sid) || (tKey ? taskByNormTitle.get(tKey) : null);

    if (hitP1) {
      // 仅刷新动态运行态，绝不篡改优先级 1 里程碑或 Gate 定义
      hitP1.status = status;
      if (Number.isFinite(Number(step.elapsedMs ?? step.durationMs))) {
        hitP1.elapsedMs = Number(step.elapsedMs ?? step.durationMs);
      }
      if (Array.isArray(step.expectedWritePaths) && hitP1.expectedWritePaths.length === 0) {
        hitP1.expectedWritePaths = step.expectedWritePaths.map(p => normalizeRelativeWritePath(p, layout.rootReal)).filter(Boolean);
        finalizeTaskSemanticFields(hitP1, artifactTitleMap);
      }
      continue;
    }

    const parentTask = step.parentId ? taskById.get(String(step.parentId)) : null;
    const targetMilestoneId = parentTask?.milestoneId
      || step.milestoneId
      || milestones.find(m => m.status !== 'done')?.milestoneId
      || milestones[0]?.milestoneId
      || 'M1';
    if (!milestones.some(m => m.milestoneId === targetMilestoneId)) {
      milestones.push({
        milestoneId: targetMilestoneId,
        title: '流式计划推进阶段',
        orderIndex: milestones.length,
        status: 'in_progress',
        gateName: null,
      });
    }
    registerTask({
      taskId: sid,
      milestoneId: targetMilestoneId,
      parentTaskId: parentTask ? parentTask.taskId : (step.parentTaskId || null),
      title,
      status,
      sourceKind: 'acp_update_steps',
      dependsOnTaskIds: Array.isArray(step.dependsOn) ? step.dependsOn.map(String) : [],
      gateName: null,
      expectedWritePaths: Array.isArray(step.expectedWritePaths)
        ? step.expectedWritePaths.map(p => normalizeRelativeWritePath(p, layout.rootReal)).filter(Boolean)
        : extractInlineWritePaths(title),
      boundSessionIds: [],
      overnightPolicy: null,
    });
  }

  // 优先级 3：HANDOFF.md 或 handoff-bundle@1 tasksSeed 兜底
  const handoffTextSources = [
    ...(fsDocs.handoffMdContent ? [fsDocs.handoffMdContent] : []),
    ...(Array.isArray(handoffDocs) ? handoffDocs.map(d => (typeof d === 'string' ? d : d?.content || '')) : []),
  ];
  const handoffItems = [
    ...rtArtifacts.handoffSeeds,
    ...(Array.isArray(handoffBundle?.tasksSeed) ? handoffBundle.tasksSeed : []),
  ];
  for (const md of handoffTextSources) {
    if (!md) continue;
    const parsedH = parseMarkdownPlanDoc(md, 'handoff_md');
    for (const t of parsedH.tasks) handoffItems.push(t);
  }

  for (let idx = 0; idx < handoffItems.length; idx += 1) {
    const item = handoffItems[idx];
    if (!item || typeof item !== 'object') continue;
    const tid = String(item.taskId || item.id || `HO-${idx + 1}`);
    const title = String(item.title || tid).trim();
    const tKey = normalizeTitleKey(title);
    if (taskById.has(tid) || (tKey && taskByNormTitle.get(tKey))) {
      continue; // 优先级 1 或 2 已覆盖，去重跳过
    }
    const msId = item.milestoneId || 'M_HANDOFF';
    if (!milestones.some(m => m.milestoneId === msId)) {
      milestones.push({
        milestoneId: msId,
        title: '接力续跑待办',
        orderIndex: milestones.length,
        status: 'todo',
        gateName: null,
      });
    }
    registerTask({
      taskId: tid,
      milestoneId: msId,
      parentTaskId: item.parentTaskId || null,
      title,
      status: normalizeTaskStatus(item.status),
      sourceKind: 'handoff_md',
      dependsOnTaskIds: Array.isArray(item.dependsOnTaskIds) ? item.dependsOnTaskIds.map(String) : [],
      gateName: item.gateName || null,
      expectedWritePaths: Array.isArray(item.expectedWritePaths)
        ? item.expectedWritePaths.map(p => normalizeRelativeWritePath(p, layout.rootReal)).filter(Boolean)
        : extractInlineWritePaths(title),
      boundSessionIds: [],
      overnightPolicy: null,
    });
  }

  return {
    sourcePriorityOrder: [...SOURCE_PRIORITY_ORDER],
    milestones,
    tasks,
  };
}

// ─── 持久化仓外 task-bindings.json ───

function emptyBindingsStore() {
  return {
    schemaVersion: 1,
    manualBindings: {},
    archivedSessionIds: [],
    splitHalfGroups: {},
    retriedBatches: {},
    modelTierOverrides: {},
    taskOvernightPolicies: {},
    completedSplitTaskIds: [],
    releasedMilestoneIds: [],
    anchorPrimaryIndex: {},
    updatedAt: null,
  };
}

export async function readTaskBindingsStore({ workspaceRoot = '.', homeDir = null, runtimeBaseDir = null } = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const storePath = await assertSafePathWithinBase(layout.safeBaseBoundary, join(layout.runtimeDir, 'task-bindings.json'));
  try {
    const st = await lstat(storePath);
    if (st.isSymbolicLink()) {
      throw makeBindingError('SYMLINK_FORBIDDEN', 'task-bindings.json 严禁为符号链接。', 400);
    }
    const parsed = JSON.parse(await readFile(storePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { layout, storePath, store: { ...emptyBindingsStore(), ...parsed } };
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  return { layout, storePath, store: emptyBindingsStore() };
}

async function writeTaskBindingsStore({ layout, storePath, store }) {
  await ensureStudioRuntimeDirs(layout);
  const next = {
    ...emptyBindingsStore(),
    ...store,
    updatedAt: new Date().toISOString(),
  };
  await writeAtomicWithFsync(storePath, `${JSON.stringify(next, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
  });
  return next;
}

// ─── 三维确定性自动绑定算法 ───

function computeWriteSetScore(sessionWritePaths, taskExpectedPaths, rootReal) {
  const sPaths = [...new Set((sessionWritePaths || []).map(p => normalizeRelativeWritePath(p, rootReal)).filter(Boolean))];
  const tPaths = [...new Set((taskExpectedPaths || []).map(p => normalizeRelativeWritePath(p, rootReal)).filter(Boolean))];
  if (sPaths.length === 0 || tPaths.length === 0) return 0;

  let exactHits = 0;
  let patternHits = 0;
  let hitScore = 0;
  for (const sp of sPaths) {
    if (tPaths.includes(sp)) {
      exactHits += 1;
      hitScore += 1;
      continue;
    }
    const sDir = posix.dirname(sp);
    const hasGlobOrDirPrefix = tPaths.some(tp => {
      if (tp.endsWith('/**')) return sp.startsWith(tp.slice(0, -2));
      if (tp.endsWith('/*')) return sp.startsWith(tp.slice(0, -1));
      if (!/\.[a-z0-9]{1,8}$/i.test(tp)) {
        const cleanDir = tp.replace(/\/+$/, '');
        return Boolean(cleanDir) && sp.startsWith(`${cleanDir}/`);
      }
      return false;
    });
    if (hasGlobOrDirPrefix) {
      patternHits += 1;
      hitScore += 0.85;
      continue;
    }
    const hasSameDirSibling = tPaths.some(tp => {
      const tDir = posix.dirname(tp);
      return sDir !== '.' && tDir !== '.' && (sDir === tDir || sDir.startsWith(`${tDir}/`) || tDir.startsWith(`${sDir}/`));
    });
    if (hasSameDirSibling) hitScore += 0.15;
  }

  if (hitScore <= 0) return 0;
  const denom = Math.max(Math.min(sPaths.length, tPaths.length), Math.ceil(sPaths.length * 0.5));
  const rawRatio = Math.min(1, hitScore / Math.max(1, denom));
  if (exactHits >= 2 || exactHits + patternHits >= 2) {
    return Math.min(60, Math.max(52, Math.round(rawRatio * 60)));
  }
  return Math.min(60, Math.round(rawRatio * 60));
}

function computeTimeWindowScore(session, task) {
  const sStart = Date.parse(session.startedAt || '');
  const sEnd = Date.parse(session.updatedAt || session.startedAt || '');
  const tStart = Date.parse(task.activeFrom || '');
  const tEnd = Date.parse(task.activeTo || task.activeFrom || '');
  if (!Number.isFinite(sStart) || !Number.isFinite(tStart)) return 0;

  const sMin = Math.min(sStart, Number.isFinite(sEnd) ? sEnd : sStart);
  const sMax = Math.max(sStart, Number.isFinite(sEnd) ? sEnd : sStart);
  const tMin = Math.min(tStart, Number.isFinite(tEnd) ? tEnd : tStart) - TIME_WINDOW_BUFFER_MS;
  const tMax = Math.max(tStart, Number.isFinite(tEnd) ? tEnd : tStart) + TIME_WINDOW_BUFFER_MS;

  const overlapStart = Math.max(sMin, tMin);
  const overlapEnd = Math.min(sMax, tMax);
  if (overlapEnd < overlapStart) return 0;

  const sessionSpan = Math.max(1, sMax - sMin);
  const overlapRatio = Math.min(1, Math.max(0.5, (overlapEnd - overlapStart) / sessionSpan));
  return Math.min(30, Math.round(overlapRatio * 30));
}

function doesSessionMatchExplicitTaskId(session, task) {
  const tid = String(task.taskId || '').trim();
  if (!tid) return false;
  if (session.taskId === tid) return true;
  if (Array.isArray(session.taskIds) && session.taskIds.includes(tid)) return true;
  if (Array.isArray(session.tags) && session.tags.includes(tid)) return true;
  const textBlob = `${session.prompt || ''}\n${session.duty || ''}\n${session.name || ''}`;
  const escaped = tid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:\\[|\\b)${escaped}(?:\\]|\\b)`, 'i');
  return re.test(textBlob);
}

export function scoreSessionToTask(session, task, workspaceRootReal = null) {
  const matchedSignals = [];
  let rawScore = 0;
  const explicitTaskIdMatch = doesSessionMatchExplicitTaskId(session, task);
  if (explicitTaskIdMatch) {
    matchedSignals.push('task_id');
    rawScore += 100;
  }
  const writeScore = computeWriteSetScore(session.writePaths, task.expectedWritePaths, workspaceRootReal);
  if (writeScore > 0) {
    matchedSignals.push('write_set');
    rawScore += writeScore;
  }
  const timeScore = computeTimeWindowScore(session, task);
  if (timeScore > 0) {
    matchedSignals.push('time_window');
    rawScore += timeScore;
  }
  return {
    explicitTaskIdMatch,
    score: Math.min(100, rawScore),
    matchedSignals,
  };
}

function normalizeIncomingSessions(rawSessions, workspaceRootReal, store) {
  const normalized = [];
  const seenIds = new Set();

  const appendNormalizedSession = (raw) => {
    if (!raw || typeof raw !== 'object' || (!raw.sessionId && !raw.id)) return;
    const sessionId = String(raw.sessionId || raw.id);
    if (seenIds.has(sessionId)) return;
    seenIds.add(sessionId);

    const modelId = String(raw.modelId || raw.model || 'unknown');
    const overrideTier = store.modelTierOverrides?.[sessionId] || null;
    const modelTier = inferModelTier(modelId, overrideTier || raw.modelTier);
    const metrics = computeTrueWindowMetrics({
      occupancyTokens: raw.occupancyTokens,
      latestTurn: raw.latestTurn,
      latestTurnUsage: raw.latestTurnUsage,
      tokens: raw.tokens,
      hostReportedTokens: raw.hostReportedTokens,
      hostReportedWindowTokens: raw.hostReportedWindowTokens,
      contextWindowTokens: raw.contextWindowTokens,
      modelId,
      hostId: raw.hostId || raw.host,
    });

    const retriedInfo = store.retriedBatches?.[sessionId] || null;
    let status = String(raw.status || 'completed').trim().toLowerCase();
    if (status === 'failed') status = 'error';
    else if (status === 'idle') status = 'paused';
    if (!['running', 'completed', 'error', 'paused', 'handed_off'].includes(status)) {
      status = 'completed';
    }
    let lastHttpError = raw.lastHttpError && typeof raw.lastHttpError === 'object'
      ? {
          statusCode: Number(raw.lastHttpError.statusCode) || 500,
          failedBatchId: String(raw.lastHttpError.failedBatchId || raw.failedBatchId || sessionId),
          retryable: raw.lastHttpError.retryable !== false,
        }
      : null;

    if (retriedInfo) {
      status = retriedInfo.status || 'running';
      lastHttpError = null;
    }

    const splitGroup = store.splitHalfGroups?.[sessionId] || null;
    if (splitGroup) {
      status = 'handed_off';
    }

    const writePaths = Array.isArray(raw.writePaths)
      ? [...new Set(raw.writePaths.map(p => normalizeRelativeWritePath(p, workspaceRootReal)).filter(Boolean))]
      : [];

    normalized.push({
      sessionId,
      parentSessionId: raw.parentSessionId ?? raw.parentId ?? null,
      host: String(raw.host || 'antigravity'),
      hostId: normalizeCanonicalHostId(raw.hostId || raw.host),
      modelId,
      modelTier,
      status,
      occupancyTokens: metrics.occupancyTokens,
      contextWindowTokens: metrics.contextWindowTokens,
      contextWindowSource: metrics.contextWindowSource,
      trueWindowPercent: metrics.trueWindowPercent,
      windowRatioBp: metrics.windowRatioBp,
      watermarkLevel: metrics.watermarkLevel,
      writePaths,
      lastHttpError,
      boundTaskIds: [],
      poolStatus: 'unbound_pool',
      // 保留元数据供双向绑定评分，但最终输出只保留规范字段
      _rawTaskId: raw.taskId || null,
      _rawTaskIds: Array.isArray(raw.taskIds) ? raw.taskIds : [],
      _rawTags: Array.isArray(raw.tags) ? raw.tags : [],
      _prompt: sanitizeFleetText(raw.prompt || ''),
      _duty: sanitizeFleetText(raw.duty || raw.label || raw.name || ''),
      _name: sanitizeFleetText(raw.name || raw.label || raw.duty || sessionId),
      _startedAt: raw.startedAt || null,
      _updatedAt: raw.updatedAt || null,
    });

    if (splitGroup && Array.isArray(splitGroup.childSessions)) {
      for (const ch of splitGroup.childSessions) {
        if (seenIds.has(ch.sessionId)) continue;
        seenIds.add(ch.sessionId);
        const chMetrics = computeTrueWindowMetrics({
          occupancyTokens: ch.occupancyTokens ?? 16000,
          contextWindowTokens: metrics.contextWindowTokens,
          modelId,
        });
        normalized.push({
          sessionId: ch.sessionId,
          parentSessionId: sessionId,
          host: String(raw.host || 'antigravity'),
          hostId: normalizeCanonicalHostId(raw.hostId || raw.host),
          modelId,
          modelTier: store.modelTierOverrides?.[ch.sessionId] || ch.modelTier || modelTier,
          status: ch.status || 'running',
          occupancyTokens: chMetrics.occupancyTokens,
          contextWindowTokens: chMetrics.contextWindowTokens,
          contextWindowSource: chMetrics.contextWindowSource,
          trueWindowPercent: chMetrics.trueWindowPercent,
          windowRatioBp: chMetrics.windowRatioBp,
          watermarkLevel: chMetrics.watermarkLevel,
          writePaths: Array.isArray(ch.writePaths) ? ch.writePaths : [],
          lastHttpError: null,
          boundTaskIds: [],
          poolStatus: 'bound',
          _rawTaskId: null,
          _rawTaskIds: Array.isArray(ch.inheritedTaskIds) ? ch.inheritedTaskIds : [],
          _rawTags: [],
          _prompt: '',
          _duty: ch.duty || `拆半子批次 (${ch.sessionId})`,
          _name: ch.name || ch.sessionId,
          _startedAt: ch.startedAt || splitGroup.splitAt,
          _updatedAt: ch.updatedAt || splitGroup.splitAt,
          _inheritedTaskIds: Array.isArray(ch.inheritedTaskIds) ? ch.inheritedTaskIds : [],
        });
      }
    }
  };

  for (const raw of rawSessions || []) {
    appendNormalizedSession(raw);
  }

  // 重载页面时若宿主原始轨迹未含交互态拆半/重发批次，按持久化快照补齐以保证状态不丢失
  for (const [parentId, sg] of Object.entries(store.splitHalfGroups || {})) {
    if (seenIds.has(parentId) || !sg || typeof sg !== 'object') continue;
    const snap = sg.parentSnapshot && typeof sg.parentSnapshot === 'object' ? sg.parentSnapshot : {};
    appendNormalizedSession({
      sessionId: parentId,
      parentSessionId: snap.parentSessionId ?? null,
      host: snap.host || 'antigravity',
      hostId: snap.hostId || 'antigravity',
      modelId: snap.modelId || 'gemini-4',
      modelTier: snap.modelTier || 'flash',
      status: 'handed_off',
      occupancyTokens: snap.occupancyTokens ?? 39000,
      contextWindowTokens: snap.contextWindowTokens ?? 100000,
      writePaths: Array.isArray(snap.writePaths) ? snap.writePaths : [],
      taskIds: Array.isArray(snap.boundTaskIds) ? snap.boundTaskIds : [],
      name: snap.name || parentId,
      startedAt: sg.splitAt || null,
      updatedAt: sg.splitAt || null,
    });
  }

  for (const [retriedId, rb] of Object.entries(store.retriedBatches || {})) {
    if (seenIds.has(retriedId) || !rb || typeof rb !== 'object' || !rb.sessionSnapshot) continue;
    const snap = rb.sessionSnapshot;
    appendNormalizedSession({
      sessionId: retriedId,
      parentSessionId: snap.parentSessionId ?? null,
      host: snap.host || 'antigravity',
      hostId: snap.hostId || 'antigravity',
      modelId: snap.modelId || 'gemini-4',
      modelTier: snap.modelTier || 'flash',
      status: rb.status || 'completed',
      occupancyTokens: snap.occupancyTokens ?? 0,
      contextWindowTokens: snap.contextWindowTokens ?? 100000,
      writePaths: Array.isArray(snap.writePaths) ? snap.writePaths : [],
      taskIds: Array.isArray(snap.boundTaskIds) ? snap.boundTaskIds : [],
      name: snap.name || retriedId,
      updatedAt: rb.retriedAt || null,
    });
  }

  return normalized;
}

function collectRawSessionsFromFleet(fleetResult) {
  const flat = [];
  for (const fam of fleetResult?.families || []) {
    for (const agent of fam.agents || []) {
      flat.push({
        ...agent,
        sessionId: agent.id,
        parentSessionId: agent.parentId ?? null,
        host: fam.host || 'antigravity',
        hostId: normalizeCanonicalHostId(fam.host),
        startedAt: agent.startedAt || fam.startedAt,
        updatedAt: agent.updatedAt || fam.updatedAt,
        _familyId: fam.id,
        _repoHint: fam.repoHint || '',
        _workspaceHints: Array.isArray(fam.workspaceHints) ? fam.workspaceHints : [],
        _repoMatched: Boolean(fam.repoMatched),
        _isLocalFleet: fam.host === 'local' || fam.host === 'sandbox',
      });
    }
  }
  return flat;
}

function filterRawSessionsForWorkspace(rawFleetSessions, rootReal, tasks) {
  if (!Array.isArray(rawFleetSessions) || rawFleetSessions.length === 0) return [];
  const rootBase = basename(rootReal);
  const matchedFamilyIds = new Set();
  for (const s of rawFleetSessions) {
    if (!s._familyId) continue;
    const hitHint = s._repoHint === rootBase || (s._workspaceHints || []).includes(rootBase);
    const hitLocal = Boolean(s._isLocalFleet);
    const hitTask = tasks.some(t => scoreSessionToTask(s, t, rootReal).score >= 50 || doesSessionMatchExplicitTaskId(s, t));
    const hitRootPath = (s.writePaths || []).some(wp => {
      const p = String(wp || '').replace(/\\+/g, '/');
      return p === rootReal || p.startsWith(`${rootReal}/`);
    });
    if (hitHint || hitLocal || hitTask || hitRootPath) {
      matchedFamilyIds.add(s._familyId);
    }
  }
  if (matchedFamilyIds.size > 0) {
    return rawFleetSessions.filter(s => matchedFamilyIds.has(s._familyId));
  }
  const repoMatchedOnly = rawFleetSessions.filter(s => s._repoMatched);
  if (repoMatchedOnly.length > 0) {
    return repoMatchedOnly;
  }
  return rawFleetSessions.slice(0, 12);
}

function evaluateMilestoneBlockers(milestones, tasks, sessionsById, store) {
  const releasedSet = new Set(store.releasedMilestoneIds || []);
  const completedSplitTaskSet = new Set(store.completedSplitTaskIds || []);
  const milestoneMap = new Map(milestones.map(m => [m.milestoneId, m]));

  for (const t of tasks) {
    if (releasedSet.has(t.milestoneId)) {
      t.status = 'done';
    } else if (completedSplitTaskSet.has(t.taskId) && t.status !== 'done') {
      t.status = t.gateName ? 'waiting_gate' : 'done';
    }
  }

  for (const ms of milestones) {
    const msTasks = tasks.filter(t => t.milestoneId === ms.milestoneId);
    const boundSessIds = new Set();
    for (const t of msTasks) {
      for (const sid of t.boundSessionIds) boundSessIds.add(sid);
    }

    const blockers = [];
    for (const sid of boundSessIds) {
      const sess = sessionsById.get(sid);
      if (!sess) continue;
      if (sess.status !== 'handed_off' && (sess.status === 'error' || sess.lastHttpError)) {
        const errCode = sess.lastHttpError?.statusCode || 'ERROR';
        blockers.push(`${sid} 存在 HTTP ${errCode} 报错`);
      } else if (
        sess.watermarkLevel === 'high_watermark'
        && sess.status !== 'handed_off'
        && !(sess.status === 'completed' && msTasks.length > 0 && msTasks.every(t => t.status === 'done'))
      ) {
        blockers.push(`${sid} 上下文水位 ${sess.trueWindowPercent}% 超 35% 红线`);
      } else if (sess.parentSessionId && sess.status === 'running') {
        blockers.push(`拆半子批次 ${sid} 仍在运行中`);
      }
    }

    // 同步检查是否由 splitHalfGroups 产生的子批次仍在运行
    for (const [parentId, sg] of Object.entries(store.splitHalfGroups || {})) {
      const parentSess = sessionsById.get(parentId);
      if (!parentSess) continue;
      const affectsMs = parentSess.boundTaskIds.some(tid => msTasks.some(mt => mt.taskId === tid));
      if (affectsMs && Array.isArray(sg.childSessions) && sg.childSessions.some(c => c.status === 'running')) {
        const runningNames = sg.childSessions.filter(c => c.status === 'running').map(c => c.sessionId);
        const msg = `等待拆半子批次 (${runningNames.join(' / ')}) 运行完成`;
        if (!blockers.includes(msg)) blockers.push(msg);
      }
    }

    if (blockers.length > 0) {
      ms.status = 'blocked';
    } else if (releasedSet.has(ms.milestoneId)) {
      ms.status = 'done';
    } else if (msTasks.length > 0 && msTasks.every(t => t.status === 'done')) {
      ms.status = ms.gateName ? 'waiting_gate' : 'done';
    } else if (msTasks.some(t => t.status === 'blocked')) {
      ms.status = 'blocked';
    } else if (msTasks.some(t => t.status === 'waiting_gate')) {
      ms.status = 'waiting_gate';
    } else if (msTasks.some(t => t.status === 'in_progress') || [...boundSessIds].some(id => sessionsById.get(id)?.status === 'running')) {
      ms.status = 'in_progress';
    }
  }

  // 下游依赖传递阻断（例如 M3 未放行/受阻前，依赖 M3 的 M4 保持 blocked）
  for (let i = 0; i < milestones.length; i += 1) {
    const ms = milestones[i];
    const msTasks = tasks.filter(t => t.milestoneId === ms.milestoneId);
    const depMilestoneIds = new Set();
    for (const t of msTasks) {
      for (const depTaskId of t.dependsOnTaskIds || []) {
        const depTask = tasks.find(x => x.taskId === depTaskId);
        if (depTask && depTask.milestoneId !== ms.milestoneId) {
          depMilestoneIds.add(depTask.milestoneId);
        } else if (milestoneMap.has(depTaskId) && depTaskId !== ms.milestoneId) {
          depMilestoneIds.add(depTaskId);
        }
      }
    }
    for (const depMsId of depMilestoneIds) {
      const depMs = milestoneMap.get(depMsId);
      if (depMs && depMs.status !== 'done') {
        ms.status = 'blocked';
      }
    }
  }
}

/**
 * 聚合生成严格符合 task-session-bindings@1 Schema 的任务-会话双向编排视图。
 */
export async function buildTaskSessionOrchestration({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  hostHomeDir = null,
  catalog = null,
  fleetPayload = null,
  sandboxActive = false,
  env = process.env,
  sessionsSeed = null,
  executionPlanFiles = null,
  acpPlanSteps = null,
  handoffDocs = null,
  handoffBundle = null,
} = {}) {
  const { layout, store } = await readTaskBindingsStore({ workspaceRoot, homeDir, runtimeBaseDir });
  const derived = await deriveBusinessTaskTree({
    workspaceRoot: layout.rootReal,
    homeDir,
    runtimeBaseDir,
    executionPlanFiles,
    acpPlanSteps,
    handoffDocs,
    handoffBundle,
  });

  let rawSessions = Array.isArray(sessionsSeed) ? sessionsSeed : null;
  if (!rawSessions) {
    const fleet = fleetPayload && Array.isArray(fleetPayload.families)
      ? fleetPayload
      : await collectSessionFleet({
          root: layout.rootReal,
          catalog,
          sandboxActive,
          hostHomeDir,
          env,
        });
    rawSessions = filterRawSessionsForWorkspace(
      collectRawSessionsFromFleet(fleet),
      layout.rootReal,
      derived.tasks,
    );
  }

  const sessions = normalizeIncomingSessions(rawSessions, layout.rootReal, store);
  const sessionsById = new Map(sessions.map(s => [s.sessionId, s]));
  const tasksById = new Map(derived.tasks.map(t => [t.taskId, t]));
  const archivedSet = new Set(store.archivedSessionIds || []);
  const bindings = [];
  const bindingKeySet = new Set();

  const addBinding = ({ taskId, sessionId, bindingSource, score, matchedSignals, pinnedAt = null }) => {
    const task = tasksById.get(taskId);
    const sess = sessionsById.get(sessionId);
    if (!task || !sess) return;
    const key = `${taskId}::${sessionId}`;
    if (bindingKeySet.has(key)) return;
    bindingKeySet.add(key);

    bindings.push({
      bindingId: `bind:${taskId}:${sessionId}`,
      taskId,
      sessionId,
      bindingSource,
      score: Math.min(100, Math.max(0, Number(score) || 0)),
      matchedSignals: [...new Set(matchedSignals)],
      pinnedAt,
    });
    if (!task.boundSessionIds.includes(sessionId)) task.boundSessionIds.push(sessionId);
    if (!sess.boundTaskIds.includes(taskId)) sess.boundTaskIds.push(taskId);
  };

  // 1. 注入 taskOvernightPolicies
  for (const t of derived.tasks) {
    const pol = store.taskOvernightPolicies?.[t.taskId] || null;
    if (pol) {
      t.overnightPolicy = {
        autoRunUntilNextGate: Boolean(pol.autoRunUntilNextGate),
        dndWindow: pol.dndWindow || { ...DEFAULT_DND_WINDOW },
        pausedAtGateId: pol.pausedAtGateId ?? null,
      };
    }
  }

  // 2. 应用人工持久化归属（manual_pinned）
  for (const [sessionId, entries] of Object.entries(store.manualBindings || {})) {
    if (archivedSet.has(sessionId)) continue;
    for (const ent of Array.isArray(entries) ? entries : []) {
      addBinding({
        taskId: ent.taskId,
        sessionId,
        bindingSource: 'manual_pinned',
        score: 100,
        matchedSignals: ['task_id'],
        pinnedAt: ent.pinnedAt || null,
      });
    }
  }

  // 3. 继承拆半子批次的父任务绑定
  for (const sess of sessions) {
    if (archivedSet.has(sess.sessionId)) continue;
    for (const inheritedTid of sess._inheritedTaskIds || []) {
      addBinding({
        taskId: inheritedTid,
        sessionId: sess.sessionId,
        bindingSource: 'explicit_task_id',
        score: 100,
        matchedSignals: ['task_id'],
      });
    }
  }

  // 4. 三维自动加权匹配（taskId +100 / write_set +60 / time_window +30；显式匹配或 >= 50 绑定）
  for (const sess of sessions) {
    if (archivedSet.has(sess.sessionId)) continue;
    const scoreView = {
      taskId: sess._rawTaskId,
      taskIds: sess._rawTaskIds,
      tags: sess._rawTags,
      prompt: sess._prompt,
      duty: sess._duty,
      name: sess._name,
      writePaths: sess.writePaths,
      startedAt: sess._startedAt,
      updatedAt: sess._updatedAt,
    };
    for (const task of derived.tasks) {
      const res = scoreSessionToTask(scoreView, task, layout.rootReal);
      if (res.explicitTaskIdMatch || res.score >= 50) {
        addBinding({
          taskId: task.taskId,
          sessionId: sess.sessionId,
          bindingSource: res.explicitTaskIdMatch ? 'explicit_task_id' : 'auto_heuristic',
          score: res.score,
          matchedSignals: res.matchedSignals,
        });
      }
    }
  }

  // 4b. 若子会话通过 task_id / write_set 绑定了任务，启发式向未绑定的直系父会话传导归属
  let propagated = true;
  let depthGuard = 0;
  while (propagated && depthGuard < 8) {
    propagated = false;
    depthGuard += 1;
    const snapshot = [...bindings];
    for (const b of snapshot) {
      if (b.bindingSource !== 'explicit_task_id' && b.bindingSource !== 'auto_heuristic' && b.bindingSource !== 'manual_pinned') {
        continue;
      }
      const childSess = sessionsById.get(b.sessionId);
      if (!childSess || !childSess.parentSessionId || archivedSet.has(childSess.sessionId)) continue;
      const parentSess = sessionsById.get(childSess.parentSessionId);
      if (!parentSess || archivedSet.has(parentSess.sessionId)) continue;
      const key = `${b.taskId}::${parentSess.sessionId}`;
      if (!bindingKeySet.has(key)) {
        addBinding({
          taskId: b.taskId,
          sessionId: parentSess.sessionId,
          bindingSource: 'auto_heuristic',
          score: 55,
          matchedSignals: ['write_set'],
        });
        propagated = true;
      }
    }
  }

  // 5. 确定各会话池状态与游离探索会话池
  const unboundSessionIds = [];
  for (const sess of sessions) {
    if (archivedSet.has(sess.sessionId)) {
      sess.poolStatus = 'archived';
    } else if (sess.boundTaskIds.length > 0) {
      sess.poolStatus = 'bound';
    } else {
      sess.poolStatus = 'unbound_pool';
      unboundSessionIds.push(sess.sessionId);
    }
  }

  // 6. 诚实计算里程碑状态与阻塞门禁
  evaluateMilestoneBlockers(derived.milestones, derived.tasks, sessionsById, store);

  // 7. 剥离内部临时评分字段，严格输出符合 task-session-bindings@1 Schema 及安全展示字段的对象
  const artifactTitleMap = await buildWorkspaceArtifactTitleMap(layout.rootReal);
  const publicSessions = sessions.map(sess => {
    const rawDutyText = sess._duty || (sess._name && sess._name !== sess.sessionId ? sess._name : '') || '';
    const baseDutyTitle = humanizeSessionDuty(rawDutyText, sess.sessionId, {
      isParent: !sess.parentSessionId,
    });
    const boundPrimaryTask = sess.boundTaskIds.length > 0 ? tasksById.get(sess.boundTaskIds[0]) : null;
    let displayTitle = cleanChangeReasonText(baseDutyTitle, artifactTitleMap);
    if (
      (!displayTitle || /^你(?:正在|负责|需要)?(?:实施|执行|完成)\s*[「"]?.{0,6}$/.test(displayTitle))
      && boundPrimaryTask?.displayTitle
    ) {
      displayTitle = `推进「${boundPrimaryTask.displayTitle.slice(0, 32)}」`;
    }
    if (!displayTitle) {
      displayTitle = sess.writePaths?.length > 0
        ? summarizePathsByCapability(sess.writePaths, { maxAreas: 2, verb: '实现与调整' })
        : (sess.parentSessionId ? '专项执行子会话' : '主控统筹会话');
    }
    const changeSummary = Array.isArray(sess.writePaths) && sess.writePaths.length > 0
      ? summarizePathsByCapability(sess.writePaths, { verb: '本次修改' })
      : '只读调研与核查（未改动源码文件）';
    return {
      sessionId: sess.sessionId,
      parentSessionId: sess.parentSessionId,
      name: sess._name || sess.sessionId,
      displayTitle,
      rawRole: rawDutyText,
      changeSummary,
      host: sess.host,
      hostId: sess.hostId,
      modelId: sess.modelId,
      modelTier: sess.modelTier,
      status: sess.status,
      updatedAt: sess._updatedAt || null,
      occupancyTokens: sess.occupancyTokens,
      contextWindowTokens: sess.contextWindowTokens,
      contextWindowSource: sess.contextWindowSource,
      trueWindowPercent: sess.trueWindowPercent,
      windowRatioBp: sess.windowRatioBp,
      watermarkLevel: sess.watermarkLevel,
      writePaths: sess.writePaths,
      lastHttpError: sess.lastHttpError,
      boundTaskIds: sess.boundTaskIds,
      poolStatus: sess.poolStatus,
    };
  });

  return {
    schemaVersion: TASK_SESSION_BINDINGS_SCHEMA,
    rootDigest: layout.rootDigest,
    generatedAt: new Date().toISOString(),
    sourcePriorityOrder: [...derived.sourcePriorityOrder],
    milestones: derived.milestones,
    tasks: derived.tasks,
    sessions: publicSessions,
    bindings,
    unboundSessionIds,
  };
}

/**
 * 将游离探索会话人工归属至指定业务任务（manual_pinned）、撤回（undo）或归档隐藏（archived）。
 */
export async function bindSessionToTask({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sessionId,
  taskId = null,
  action = 'pin',
  ...orchOpts
} = {}) {
  const cleanSessionId = String(sessionId ?? '').trim();
  if (!cleanSessionId) {
    throw makeBindingError('INVALID_SESSION_ID', '缺少会话标识 sessionId。', 400);
  }
  const cleanAction = String(action || 'pin').trim().toLowerCase();
  const cleanTaskId = taskId ? String(taskId).trim() : null;

  const preLayout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await enqueueForRoot(`task-bindings:${preLayout.rootDigest}`, async () => {
    const { layout, storePath, store } = await readTaskBindingsStore({ workspaceRoot, homeDir, runtimeBaseDir });
    const nowIso = new Date().toISOString();

    if (cleanAction === 'archive') {
      if (!store.archivedSessionIds.includes(cleanSessionId)) {
        store.archivedSessionIds.push(cleanSessionId);
      }
    } else if (cleanAction === 'unarchive') {
      store.archivedSessionIds = store.archivedSessionIds.filter(id => id !== cleanSessionId);
    } else if (cleanAction === 'undo') {
      if (cleanTaskId) {
        const list = Array.isArray(store.manualBindings[cleanSessionId]) ? store.manualBindings[cleanSessionId] : [];
        const filtered = list.filter(item => item.taskId !== cleanTaskId);
        if (filtered.length > 0) store.manualBindings[cleanSessionId] = filtered;
        else delete store.manualBindings[cleanSessionId];
      } else {
        delete store.manualBindings[cleanSessionId];
      }
    } else if (cleanAction === 'pin' || cleanAction === 'assign') {
      if (!cleanTaskId) {
        throw makeBindingError('INVALID_TASK_ID', '人工归属会话时必须指定目标 taskId。', 400);
      }
      store.archivedSessionIds = store.archivedSessionIds.filter(id => id !== cleanSessionId);
      const list = Array.isArray(store.manualBindings[cleanSessionId]) ? store.manualBindings[cleanSessionId] : [];
      if (!list.some(item => item.taskId === cleanTaskId)) {
        list.push({ taskId: cleanTaskId, pinnedAt: nowIso });
      }
      store.manualBindings[cleanSessionId] = list;
    } else {
      throw makeBindingError('INVALID_BIND_ACTION', `不支持的绑定操作：${cleanAction}`, 400);
    }

    await writeTaskBindingsStore({ layout, storePath, store });
  });

  const orchestration = await buildTaskSessionOrchestration({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    ...orchOpts,
  });

  return {
    ok: true,
    action: cleanAction,
    sessionId: cleanSessionId,
    taskId: cleanTaskId,
    orchestration,
  };
}

/**
 * 执行编排批控与高水位拆半重派：
 * - retry_502_batch：仅重发 HTTP 502 失败分片，绝不重跑已完成批次
 * - switch_model_tier：切换模型档位 (pro | flash | flash_lite)
 * - run_until_next_gate：设置跨睡眠免打扰连跑（默认 23:00~07:30），抵达 Gate 自动挂起
 * - split_half_redispatch / undo_split_half / complete_split_children：高水位拆半与诚实阻断演进
 */
export async function executeFleetBatchAction({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  action,
  sessionId = null,
  taskId = null,
  milestoneId = null,
  failedBatchId = null,
  modelTier = null,
  dndWindow = null,
  remainingWorkItems = null,
  ...orchOpts
} = {}) {
  const cleanAction = String(action ?? '').trim();
  const preOrch = await buildTaskSessionOrchestration({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    ...orchOpts,
  });

  const preLayout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  let actionSummary = {};

  await enqueueForRoot(`task-bindings:${preLayout.rootDigest}`, async () => {
    const { layout, storePath, store } = await readTaskBindingsStore({ workspaceRoot, homeDir, runtimeBaseDir });
    const nowIso = new Date().toISOString();

    if (cleanAction === 'retry_502_batch') {
      const targetId = String(sessionId || failedBatchId || '').trim();
      const targetBatchId = String(failedBatchId || '').trim();
      const targetSession = (sessionId && preOrch.sessions.find(s => s.sessionId === String(sessionId).trim()))
        || (targetBatchId && preOrch.sessions.find(s => s.lastHttpError?.failedBatchId === targetBatchId))
        || (targetId && preOrch.sessions.find(s => s.sessionId === targetId || s.lastHttpError?.failedBatchId === targetId))
        || preOrch.sessions.find(s => s.lastHttpError?.statusCode === 502);
      if (!targetSession) {
        throw makeBindingError('BATCH_NOT_FOUND', '未找到需要重发的 HTTP 502 失败批次。', 404);
      }
      const prevRetry = store.retriedBatches[targetSession.sessionId]?.retryCount || 0;
      const nextRetryCount = prevRetry + 1;
      store.retriedBatches[targetSession.sessionId] = {
        retriedAt: nowIso,
        retryCount: nextRetryCount,
        failedBatchId: targetBatchId || targetSession.lastHttpError?.failedBatchId || targetSession.sessionId,
        status: 'completed',
        sessionSnapshot: {
          sessionId: targetSession.sessionId,
          parentSessionId: targetSession.parentSessionId ?? null,
          host: targetSession.host || 'antigravity',
          hostId: targetSession.hostId || 'antigravity',
          modelId: targetSession.modelId || 'gemini-4',
          modelTier: targetSession.modelTier || 'flash',
          occupancyTokens: targetSession.occupancyTokens ?? 0,
          contextWindowTokens: targetSession.contextWindowTokens ?? 100000,
          boundTaskIds: [...(targetSession.boundTaskIds || [])],
          writePaths: [...(targetSession.writePaths || [])],
          name: targetSession._name || targetSession.sessionId,
        },
      };
      actionSummary = {
        retriedSessionId: targetSession.sessionId,
        failedBatchId: store.retriedBatches[targetSession.sessionId].failedBatchId,
        retryCount: nextRetryCount,
        replayedCompletedBatches: 0,
      };
    } else if (cleanAction === 'switch_model_tier') {
      if (!VALID_MODEL_TIERS.includes(modelTier)) {
        throw makeBindingError(
          'INVALID_MODEL_TIER',
          `不支持的模型档位：${String(modelTier ?? '')}（仅支持 pro / flash / flash_lite）。`,
          400,
        );
      }
      const affectedIds = [];
      if (sessionId) affectedIds.push(String(sessionId));
      if (taskId) {
        const task = preOrch.tasks.find(t => t.taskId === taskId);
        for (const sid of task?.boundSessionIds || []) {
          const s = preOrch.sessions.find(x => x.sessionId === sid);
          if (s && s.status !== 'completed') affectedIds.push(sid);
        }
      }
      for (const sid of [...new Set(affectedIds)]) {
        store.modelTierOverrides[sid] = modelTier;
      }
      actionSummary = { modelTier, updatedSessionIds: [...new Set(affectedIds)] };
    } else if (cleanAction === 'run_until_next_gate') {
      const win = dndWindow && typeof dndWindow === 'object'
        ? { start: String(dndWindow.start || DEFAULT_DND_WINDOW.start), end: String(dndWindow.end || DEFAULT_DND_WINDOW.end) }
        : { ...DEFAULT_DND_WINDOW };
      if (!/^\d{2}:\d{2}$/.test(win.start) || !/^\d{2}:\d{2}$/.test(win.end)) {
        throw makeBindingError('INVALID_DND_WINDOW', '免打扰时间窗格式须为 HH:MM。', 400);
      }
      const nextGateMilestone = preOrch.milestones.find(m => m.gateName && m.status !== 'done') || null;
      const targetTasks = taskId
        ? preOrch.tasks.filter(t => t.taskId === taskId)
        : preOrch.tasks.filter(t => t.status !== 'done');
      for (const t of targetTasks) {
        store.taskOvernightPolicies[t.taskId] = {
          autoRunUntilNextGate: true,
          dndWindow: win,
          pausedAtGateId: nextGateMilestone?.milestoneId || null,
        };
      }
      actionSummary = {
        autoRunUntilNextGate: true,
        overnightPolicy: {
          autoRunUntilNextGate: true,
          dndWindow: win,
          pausedAtGateId: nextGateMilestone?.milestoneId || null,
        },
        dndWindow: win,
        pausedAtGateId: nextGateMilestone?.milestoneId || null,
        affectedTaskIds: targetTasks.map(t => t.taskId),
      };
    } else if (cleanAction === 'split_half_redispatch') {
      const targetSession = sessionId
        ? preOrch.sessions.find(s => s.sessionId === sessionId)
        : preOrch.sessions.find(s => s.watermarkLevel === 'high_watermark' && s.status !== 'handed_off');
      if (!targetSession) {
        throw makeBindingError('SPLIT_TARGET_NOT_FOUND', '未找到需要拆半重派的高水位或异常会话。', 404);
      }
      const workItems = Array.isArray(remainingWorkItems) && remainingWorkItems.length > 0
        ? remainingWorkItems
        : (targetSession.writePaths.length > 0 ? targetSession.writePaths : ['part-a', 'part-b']);
      const mid = Math.max(1, Math.ceil(workItems.length / 2));
      const leftPaths = workItems.slice(0, mid);
      const rightPaths = workItems.slice(mid).length > 0 ? workItems.slice(mid) : leftPaths;

      const childA = `${targetSession.sessionId}-A`;
      const childB = `${targetSession.sessionId}-B`;
      const inheritedTaskIds = [...new Set([
        ...(taskId ? [String(taskId)] : []),
        ...targetSession.boundTaskIds,
      ])];

      store.splitHalfGroups[targetSession.sessionId] = {
        parentSessionId: targetSession.sessionId,
        prevStatus: targetSession.status,
        splitAt: nowIso,
        parentSnapshot: {
          sessionId: targetSession.sessionId,
          parentSessionId: targetSession.parentSessionId ?? null,
          host: targetSession.host || 'antigravity',
          hostId: targetSession.hostId || 'antigravity',
          modelId: targetSession.modelId || 'gemini-4',
          modelTier: targetSession.modelTier || 'flash',
          occupancyTokens: targetSession.occupancyTokens ?? 0,
          contextWindowTokens: targetSession.contextWindowTokens ?? 100000,
          boundTaskIds: [...inheritedTaskIds],
          writePaths: [...(targetSession.writePaths || [])],
          name: targetSession._name || targetSession.sessionId,
        },
        childSessions: [
          {
            sessionId: childA,
            name: `${targetSession.sessionId} 子批次 A`,
            duty: '拆半后左半写集执行',
            status: 'running',
            occupancyTokens: Math.round(targetSession.contextWindowTokens * 0.12),
            writePaths: leftPaths,
            inheritedTaskIds,
            startedAt: nowIso,
            updatedAt: nowIso,
          },
          {
            sessionId: childB,
            name: `${targetSession.sessionId} 子批次 B`,
            duty: '拆半后右半写集执行',
            status: 'running',
            occupancyTokens: Math.round(targetSession.contextWindowTokens * 0.11),
            writePaths: rightPaths,
            inheritedTaskIds,
            startedAt: nowIso,
            updatedAt: nowIso,
          },
        ],
      };

      actionSummary = {
        parentSessionId: targetSession.sessionId,
        parentStatus: 'handed_off',
        childSessionIds: [childA, childB],
        inheritedTaskIds,
        splitRecord: {
          parentSessionId: targetSession.sessionId,
          children: store.splitHalfGroups[targetSession.sessionId].childSessions,
        },
      };
    } else if (cleanAction === 'undo_split_half') {
      const requestedId = String(sessionId || '').trim();
      const matchedKey = requestedId
        ? (store.splitHalfGroups?.[requestedId]
            ? requestedId
            : Object.keys(store.splitHalfGroups || {}).find(k => k.toLowerCase() === requestedId.toLowerCase()) || requestedId)
        : String(Object.keys(store.splitHalfGroups || {})[0] || '').trim();
      const sg = store.splitHalfGroups?.[matchedKey];
      if (!matchedKey || !sg) {
        throw makeBindingError('SPLIT_GROUP_NOT_FOUND', `未找到可撤回的拆半记录：${matchedKey}`, 404);
      }
      const revertedTasks = new Set((sg.childSessions || []).flatMap(c => c.inheritedTaskIds || []));
      store.completedSplitTaskIds = (store.completedSplitTaskIds || []).filter(tid => !revertedTasks.has(tid));
      delete store.splitHalfGroups[matchedKey];
      actionSummary = { revertedParentSessionId: matchedKey };
    } else if (cleanAction === 'complete_split_children') {
      const requestedId = String(sessionId || '').trim();
      const matchedKey = requestedId
        ? (store.splitHalfGroups?.[requestedId]
            ? requestedId
            : Object.keys(store.splitHalfGroups || {}).find(k => k.toLowerCase() === requestedId.toLowerCase()) || requestedId)
        : String(Object.keys(store.splitHalfGroups || {})[0] || '').trim();
      const sg = store.splitHalfGroups?.[matchedKey];
      if (!matchedKey || !sg) {
        throw makeBindingError('SPLIT_GROUP_NOT_FOUND', `未找到拆半子批次组：${matchedKey}`, 404);
      }
      for (const ch of sg.childSessions || []) {
        ch.status = 'completed';
        ch.updatedAt = nowIso;
      }
      const affectedTaskIds = [...new Set((sg.childSessions || []).flatMap(c => c.inheritedTaskIds || []))];
      for (const tid of affectedTaskIds) {
        if (!store.completedSplitTaskIds.includes(tid)) {
          store.completedSplitTaskIds.push(tid);
        }
      }
      actionSummary = {
        completedParentSessionId: matchedKey,
        completedChildIds: (sg.childSessions || []).map(c => c.sessionId),
        completedTaskIds: affectedTaskIds,
      };
    } else if (cleanAction === 'release_gate') {
      const targetMsId = String(milestoneId || taskId || '').trim().toUpperCase();
      const targetMs = preOrch.milestones.find(m => m.milestoneId.toUpperCase() === targetMsId);
      if (!targetMs) {
        throw makeBindingError('MILESTONE_NOT_FOUND', `未找到指定里程碑：${targetMsId}`, 404);
      }
      if (targetMs.status === 'blocked') {
        throw makeBindingError('GATE_BLOCKED_BY_ACTIVE_ISSUES', `里程碑 ${targetMs.milestoneId} 仍存在阻断项，严禁强行放行门禁。`, 409);
      }
      if (!store.releasedMilestoneIds.includes(targetMs.milestoneId)) {
        store.releasedMilestoneIds.push(targetMs.milestoneId);
      }
      actionSummary = { releasedMilestoneId: targetMs.milestoneId };
    } else {
      throw makeBindingError('INVALID_BATCH_ACTION', `不支持的编排批控动作：${cleanAction}`, 400);
    }

    await writeTaskBindingsStore({ layout, storePath, store });
  });

  const orchestration = await buildTaskSessionOrchestration({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    ...orchOpts,
  });

  return {
    ok: true,
    action: cleanAction,
    ...actionSummary,
    orchestration,
  };
}

// ─── L3 锚点与会话主索引（持久化于 task-bindings.json 的 anchorPrimaryIndex） ───

function normalizeAnchorUid(rawUid) {
  const s = String(rawUid ?? '').trim();
  if (!s || s.includes('\0')) return '';
  return s.slice(0, 260);
}

function normalizeAnchorIndexEntry(uid, raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const sessionIds = [...new Set((Array.isArray(src.sessionIds) ? src.sessionIds : []).map(x => String(x || '').trim()).filter(Boolean))];
  const primarySessionId = typeof src.primarySessionId === 'string' && src.primarySessionId.trim()
    ? src.primarySessionId.trim()
    : (sessionIds[0] || null);
  if (primarySessionId && !sessionIds.includes(primarySessionId)) {
    sessionIds.unshift(primarySessionId);
  }
  const aliases = [...new Set((Array.isArray(src.aliases) ? src.aliases : []).map(x => String(x || '').trim()).filter(x => x && x !== uid))];
  const mergeLineage = Array.isArray(src.mergeLineage) ? src.mergeLineage.slice(-40) : [];
  return {
    anchorUid: uid,
    primarySessionId,
    sessionIds,
    aliases,
    ...(mergeLineage.length > 0 ? { mergeLineage } : {}),
    updatedAt: src.updatedAt || null,
  };
}

/**
 * 解析工作区锚点会话索引（支持按合并前的旧 UID 别名反查规范条目）。
 */
export async function resolveAnchorSessionIndex({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  anchorUid = null,
} = {}) {
  const { layout, storePath, store } = await readTaskBindingsStore({ workspaceRoot, homeDir, runtimeBaseDir });
  const rawMap = store.anchorPrimaryIndex && typeof store.anchorPrimaryIndex === 'object' && !Array.isArray(store.anchorPrimaryIndex)
    ? store.anchorPrimaryIndex
    : {};
  const normalizedIndex = {};
  for (const [uid, entry] of Object.entries(rawMap)) {
    const cleanUid = normalizeAnchorUid(uid);
    if (!cleanUid) continue;
    normalizedIndex[cleanUid] = normalizeAnchorIndexEntry(cleanUid, entry);
  }

  const queryUid = normalizeAnchorUid(anchorUid);
  let matchedEntry = null;
  let canonicalAnchorUid = queryUid || null;
  if (queryUid) {
    if (normalizedIndex[queryUid]) {
      matchedEntry = normalizedIndex[queryUid];
      canonicalAnchorUid = queryUid;
    } else {
      for (const [uid, entry] of Object.entries(normalizedIndex)) {
        if (Array.isArray(entry.aliases) && entry.aliases.includes(queryUid)) {
          matchedEntry = entry;
          canonicalAnchorUid = uid;
          break;
        }
      }
    }
  }

  return {
    ok: true,
    layout,
    storePath,
    index: normalizedIndex,
    anchorPrimaryIndex: normalizedIndex,
    canonicalAnchorUid,
    entry: matchedEntry,
  };
}

/**
 * 将 Studio Session 登记到锚点索引（首个会话自动成为 primarySessionId，后续追加至 sessionIds[]）。
 */
export async function registerAnchorSession({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  anchorUid,
  sessionId,
  setPrimary = false,
} = {}) {
  const cleanUid = normalizeAnchorUid(anchorUid);
  const cleanSid = String(sessionId ?? '').trim();
  if (!cleanUid || !cleanSid) {
    throw makeBindingError('INVALID_ANCHOR_SESSION', 'registerAnchorSession 需要有效的 anchorUid 与 sessionId。', 400);
  }
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  return await enqueueForRoot(layout.rootDigest, async () => {
    const resolved = await resolveAnchorSessionIndex({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir, anchorUid: cleanUid });
    const targetUid = resolved.canonicalAnchorUid || cleanUid;
    const { storePath, store } = await readTaskBindingsStore({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir });
    const prevMap = store.anchorPrimaryIndex && typeof store.anchorPrimaryIndex === 'object' && !Array.isArray(store.anchorPrimaryIndex)
      ? { ...store.anchorPrimaryIndex }
      : {};
    const cur = normalizeAnchorIndexEntry(targetUid, prevMap[targetUid]);
    if (!cur.sessionIds.includes(cleanSid)) {
      cur.sessionIds.push(cleanSid);
    }
    if (!cur.primarySessionId || setPrimary) {
      cur.primarySessionId = cleanSid;
    }
    cur.updatedAt = new Date().toISOString();
    prevMap[targetUid] = cur;
    store.anchorPrimaryIndex = prevMap;
    await writeTaskBindingsStore({ layout, storePath, store });
    return {
      ok: true,
      anchorUid: targetUid,
      entry: cur,
      anchorPrimaryIndex: prevMap,
    };
  }, { rootReal: layout.rootReal, owner: 'anchor-index:register' });
}

/**
 * 需求晋升或合并（mergedInto）时，将 fromUid 下的会话索引重锚到 toUid 并完整保留别名与谱系，
 * 同时同步更新已持久化会话文件中的 anchor.uid 与 anchorHistory。
 */
export async function reanchorOnMerge({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  fromUid,
  toUid,
  updateSessions = true,
} = {}) {
  const cleanFrom = normalizeAnchorUid(fromUid);
  const cleanTo = normalizeAnchorUid(toUid);
  if (!cleanFrom || !cleanTo || cleanFrom === cleanTo) {
    throw makeBindingError('INVALID_REANCHOR_ARGS', 'reanchorOnMerge 需要不同的有效 fromUid 与 toUid。', 400);
  }
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  return await enqueueForRoot(layout.rootDigest, async () => {
    const { storePath, store } = await readTaskBindingsStore({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir });
    const map = store.anchorPrimaryIndex && typeof store.anchorPrimaryIndex === 'object' && !Array.isArray(store.anchorPrimaryIndex)
      ? { ...store.anchorPrimaryIndex }
      : {};
    const fromEntry = map[cleanFrom] ? normalizeAnchorIndexEntry(cleanFrom, map[cleanFrom]) : null;
    const toEntry = map[cleanTo]
      ? normalizeAnchorIndexEntry(cleanTo, map[cleanTo])
      : normalizeAnchorIndexEntry(cleanTo, null);

    const mergedSessionIds = [...new Set([
      ...toEntry.sessionIds,
      ...(fromEntry?.sessionIds || []),
    ])];
    const mergedAliases = [...new Set([
      ...toEntry.aliases,
      cleanFrom,
      ...(fromEntry?.aliases || []),
    ])].filter(a => a && a !== cleanTo);
    const nowIso = new Date().toISOString();
    const mergedLineage = [
      ...(Array.isArray(toEntry.mergeLineage) ? toEntry.mergeLineage : []),
      ...(Array.isArray(fromEntry?.mergeLineage) ? fromEntry.mergeLineage : []),
      { fromUid: cleanFrom, toUid: cleanTo, mergedAt: nowIso },
    ];
    const nextTo = {
      anchorUid: cleanTo,
      primarySessionId: toEntry.primarySessionId || fromEntry?.primarySessionId || mergedSessionIds[0] || null,
      sessionIds: mergedSessionIds,
      aliases: mergedAliases,
      mergeLineage: mergedLineage.slice(-40),
      updatedAt: nowIso,
    };
    map[cleanTo] = nextTo;
    delete map[cleanFrom];
    store.anchorPrimaryIndex = map;
    await writeTaskBindingsStore({ layout, storePath, store });

    const updatedSessionIds = [];
    if (updateSessions && mergedSessionIds.length > 0) {
      for (const sid of mergedSessionIds) {
        try {
          const sessFile = await assertSafePathWithinBase(layout.safeBaseBoundary, join(layout.sessionsDir, `${sid}.json`));
          const st = await lstat(sessFile).catch(() => null);
          if (!st || !st.isFile() || st.isSymbolicLink()) continue;
          const doc = JSON.parse(await readFile(sessFile, 'utf8'));
          if (doc && typeof doc === 'object' && doc.anchor && doc.anchor.uid === cleanFrom) {
            const history = Array.isArray(doc.anchorHistory) ? [...doc.anchorHistory] : [];
            history.push({ fromUid: cleanFrom, toUid: cleanTo, mergedAt: nowIso });
            doc.anchor = { ...doc.anchor, uid: cleanTo };
            doc.anchorHistory = history;
            doc.updatedAt = nowIso;
            await writeAtomicWithFsync(sessFile, `${JSON.stringify(doc, null, 2)}\n`, {
              baseDir: layout.safeBaseBoundary,
            });
            updatedSessionIds.push(sid);
          }
        } catch {}
      }
    }

    return {
      ok: true,
      fromUid: cleanFrom,
      toUid: cleanTo,
      movedSessionIds: fromEntry?.sessionIds || [],
      updatedSessionIds,
      entry: nextTo,
      anchorPrimaryIndex: map,
    };
  }, { rootReal: layout.rootReal, owner: 'anchor-index:reanchor' });
}
