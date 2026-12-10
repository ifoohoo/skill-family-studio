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
  'spec',
  'scenario',
  'design',
  'e2e_test',
]);

export const TARGET_TYPE_LABELS_ZH = Object.freeze({
  user_story: '用户故事',
  feature: '产品特性',
  spec: '实施规格',
  scenario: '场景剧本',
  design: '架构设计',
  e2e_test: '端到端验证',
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
  if (Array.isArray(raw)) {
    return raw
      .map(v => cleanString(v, 500).replace(/^(?:[-*+]|\d+\.)\s+/, '').trim())
      .filter(Boolean);
  }
  if (typeof raw === 'string') {
    return raw
      .split(/\r?\n/)
      .map(line => line.trim().replace(/^(?:[-*+]|\d+\.)\s+/, '').trim())
      .filter(line => line && line !== '暂无' && line !== '无' && line !== '—');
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
