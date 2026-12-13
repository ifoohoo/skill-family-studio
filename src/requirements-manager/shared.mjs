// @requirement REQ-STUDIO-019
// @feature STU002
// @feature STU005
// @feature STU022
// @scenario S-027
// 需求管理共享常量、路径安全判定、YAML 前言解析与脱敏密钥加载

import { lstat } from 'node:fs/promises';
import { readFileContained, resolveContained } from 'skill-family-harness-node';
import { parse as parseYaml } from 'yaml';
import { stripYamlFrontmatter } from '../markdown-render.mjs';
import { cleanString } from '../review-state.mjs';
import { loadBoundCredentialSecrets } from '../runtime-store.mjs';

export const VALID_REQUIREMENT_DISPOSITIONS = new Set(['retained', 'deferred', 'merged', 'abandoned', 'allocated']);
export const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const IN_REPO_TARGET_TYPES = new Set([
  'user_story',
  'feature',
  'decision',
  'spec',
  'scenario',
  'design',
  'domain_model',
  'api_contract',
  'ui_contract',
  'cli_contract',
  'data_contract',
  'e2e_test',
  'agent_skill',
  'skill_test_plan',
]);

export const TARGET_TYPE_LABELS_ZH = Object.freeze({
  user_story: '用户故事',
  feature: '产品特性',
  decision: '架构决策',
  spec: '实施规格',
  scenario: '场景剧本',
  design: '架构设计',
  domain_model: '领域模型',
  api_contract: '接口契约',
  ui_contract: '界面契约',
  cli_contract: 'CLI 契约',
  data_contract: '数据契约',
  e2e_test: '端到端验证',
  agent_skill: '智能体技能',
  skill_test_plan: '技能测试方案',
  requirement: '业务需求',
});

export function makeHttpError(statusCode, message, code = null) {
  return Object.assign(new Error(message), {
    statusCode,
    ...(code ? { code } : {}),
  });
}

export function isInsideBase(baseReal, targetReal) {
  const normBase = baseReal === '/' ? '/' : `${baseReal}/`;
  return targetReal === baseReal || targetReal.startsWith(normBase);
}

export async function existsNonSymlink(absPath) {
  try {
    const st = await lstat(absPath);
    return !st.isSymbolicLink();
  } catch {
    return false;
  }
}

export async function readJsonSafeContained(repoReal, relPath) {
  try {
    const abs = await resolveContained(repoReal, relPath);
    const st = await lstat(abs);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const parsed = JSON.parse(await readFileContained(repoReal, relPath, { encoding: 'utf8' }));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function parseFrontmatterSafe(rawText) {
  const { frontmatterRaw, body, hasFrontmatter } = stripYamlFrontmatter(rawText);
  const frontmatter = {};
  if (frontmatterRaw) {
    try {
      const parsed = parseYaml(frontmatterRaw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (!FORBIDDEN_KEYS.has(k)) frontmatter[k] = v;
        }
      }
    } catch {}
  }
  return { frontmatter, frontmatterRaw, body, hasFrontmatter };
}

export function normalizeOpenQuestions(raw) {
  const stripBullet = s => String(s || '')
    .trim()
    .replace(/^(?:[-*+]|\d+\.)\s+/, '')
    .replace(/^\[[ xX]?\]\s*/, '')
    .trim();
  const isPlaceholder = s => !s || s === '暂无' || s === '无' || s === '—' || s === '无（已澄清闭合）';
  if (Array.isArray(raw)) {
    return raw.map(v => stripBullet(cleanString(v, 500))).filter(s => !isPlaceholder(s));
  }
  if (typeof raw === 'string') {
    return raw.split(/\r?\n/).map(stripBullet).filter(s => !isPlaceholder(s));
  }
  return [];
}

export function normalizeStringList(raw) {
  if (Array.isArray(raw)) {
    return raw.map(v => cleanString(v, 500)).filter(Boolean);
  }
  if (typeof raw === 'string') {
    return raw
      .split(/[\r\n,;，；]+/)
      .map(s => s.trim())
      .filter(Boolean);
  }
  return [];
}

export async function resolveReqExtraSecrets({ extraSecrets = [], homeDir = null, runtimeBaseDir = null } = {}) {
  const bound = await loadBoundCredentialSecrets({ homeDir, runtimeBaseDir }).catch(() => ({ secretLiterals: [] }));
  return [...new Set([
    ...(Array.isArray(extraSecrets) ? extraSecrets : []),
    ...(bound.secretLiterals || []),
  ])];
}

export const DEFAULT_FALLBACK_STATUSES = Object.freeze([
  'planned',
  'active',
  'accepted',
  'verified',
  'done',
  'deprecated',
  'captured',
  'draft',
  'open',
  'approved',
  'proposed',
  'pending',
]);

/**
 * 依据当前仓库已有编号与正则约束自动顺延下一个编号（如 REQ-WDN-008 / REQ-009）。
 */
export function allocateNextRequirementId(existingIds = [], idPattern = null, defaultPrefix = 'REQ-') {
  const existingSet = new Set(existingIds.map(id => String(id || '').trim()).filter(Boolean));
  const groups = new Map();

  for (const id of existingSet) {
    const m = /^([A-Za-z][A-Za-z0-9_-]*-)(\d+)$/.exec(id);
    if (!m) continue;
    const prefix = m[1];
    const numStr = m[2];
    const num = Number.parseInt(numStr, 10);
    if (!Number.isFinite(num)) continue;
    const prev = groups.get(prefix) || { prefix, count: 0, maxNum: 0, width: numStr.length };
    prev.count += 1;
    if (num > prev.maxNum) prev.maxNum = num;
    if (numStr.length > prev.width) prev.width = numStr.length;
    groups.set(prefix, prev);
  }

  let chosenPrefix = defaultPrefix;
  let nextNum = 1;
  let width = 3;

  if (groups.size > 0) {
    const sorted = [...groups.values()].sort((a, b) => (
      b.count - a.count
      || b.prefix.length - a.prefix.length
      || b.maxNum - a.maxNum
    ));
    const best = sorted[0];
    chosenPrefix = best.prefix;
    nextNum = best.maxNum + 1;
    width = best.width;
  } else if (typeof idPattern === 'string' && idPattern.trim()) {
    try {
      const rx = new RegExp(idPattern.trim());
      if (!rx.test(`${defaultPrefix}001`)) {
        const pm = /^\^?([A-Za-z][A-Za-z0-9_-]*-)/.exec(idPattern.trim());
        if (pm) chosenPrefix = pm[1];
      }
    } catch {}
  }

  let candidate = `${chosenPrefix}${String(nextNum).padStart(width, '0')}`;
  while (existingSet.has(candidate)) {
    nextNum += 1;
    candidate = `${chosenPrefix}${String(nextNum).padStart(width, '0')}`;
  }
  return candidate;
}

export async function readRequirementGraphConfig(repoReal) {
  try {
    const raw = await readFileContained(repoReal, 'artifact-graph.config.yaml', { encoding: 'utf8' });
    const parsed = parseYaml(raw);
    const idPattern = parsed?.idPatterns?.requirement || null;
    const rawStatuses = Array.isArray(parsed?.types?.requirement?.statuses)
      ? parsed.types.requirement.statuses
      : (Array.isArray(parsed?.statuses) ? parsed.statuses : null);
    const allowedStatuses = Array.isArray(rawStatuses)
      ? rawStatuses.map(s => String(s ?? '').trim()).filter(Boolean)
      : null;
    return { idPattern, allowedStatuses };
  } catch {
    return { idPattern: null, allowedStatuses: null };
  }
}

export function chooseInitialRequirementStatus(allowedStatuses) {
  if (!Array.isArray(allowedStatuses) || allowedStatuses.length === 0) return 'captured';
  if (allowedStatuses.includes('captured')) return 'captured';
  for (const cand of ['draft', 'proposed', 'planned', 'pending', 'active']) {
    if (allowedStatuses.includes(cand)) return cand;
  }
  return allowedStatuses[0];
}
