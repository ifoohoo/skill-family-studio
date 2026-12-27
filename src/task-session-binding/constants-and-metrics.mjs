// @requirement REQ-STUDIO-018
// @feature STU021
// @scenario S-026
// 任务-会话绑定共享常量、宿主/档位规范化、真窗口水位计算与路径/状态工具纯函数。

import { posix } from 'node:path';
import { isCompletedStatus } from '../human-semantic-summary/completion-status.mjs';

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

export function makeBindingError(code, message, statusCode = 400, extra = {}) {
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

export function inferModelTier(modelId, explicitTier = null) {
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

export function normalizeRelativeWritePath(rawPath, workspaceRootReal = null) {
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

export function normalizeTaskStatus(rawStatus, checkboxChar = null) {
  if (checkboxChar !== null && checkboxChar !== undefined) {
    const c = String(checkboxChar).toLowerCase();
    if (c === 'x') return 'done';
    if (c === '/' || c === '~') return 'in_progress';
    if (c === '!') return 'blocked';
    if (c === '?') return 'waiting_gate';
    return 'todo';
  }
  const s = String(rawStatus ?? '').trim().toLowerCase();
  if (isCompletedStatus(s)) return 'done';
  if (s === 'in_progress' || s === 'running' || s === 'active') return 'in_progress';
  if (s === 'waiting_gate' || s === 'waiting' || s === 'paused') return 'waiting_gate';
  if (s === 'blocked' || s === 'failed' || s === 'error') return 'blocked';
  return 'todo';
}

export function normalizeTitleKey(title) {
  return String(title ?? '')
    .toLowerCase()
    .replace(/\[[^\]]+\]/g, '')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
    .trim();
}

export function extractInlineWritePaths(text) {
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

export function extractExplicitListPath(rawItem) {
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
