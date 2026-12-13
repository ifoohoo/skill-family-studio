// @requirement REQ-STUDIO-019
// @feature STU004
// @feature STU006
// @feature STU022
// @scenario S-027
// 生态扫描与项目读取共享常量、分类映射与安全路径工具

import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { readFileContained, resolveContained } from 'skill-family-harness-node';
import { parse as parseYaml } from 'yaml';
import { DEFAULT_LAYERS } from '../graph-layout.mjs';
import { cleanInlinePlain, sanitizePublicText, stripYamlFrontmatter } from '../markdown-render.mjs';

export const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'dist', '.artifact-graph', '.artifacts', '.runs',
  '.release-skill', '.cache', '.qoder', '.codex', '.claude', '.kimi', '.skill-family-studio',
  '.worktrees', '.tmp', 'target', 'deliveries', '_archives', '_worktrees', '_runs',
]);

export const SKIP_CLONE_DIR_RE = /(?:-hotfix-|-smoke-|-self-governance-renewal-|\.release-skill-archive$|\.pre-migration-archive$)/i;
export const shouldSkipDir = name => name.startsWith('.') || SKIP_DIRS.has(name) || SKIP_CLONE_DIR_RE.test(name);
export const CODE_EXT_RE = /\.(?:[cm]?[jt]sx?|py|rs|go|sh|java|kt)$/i;
export const SAFE_EXTRA_DOCS = new Set([
  'README.md',
  'README.zh-CN.md',
  'docs/USER-GUIDE.md',
  'USER-GUIDE.md',
  'artifacts/README.md',
  'artifact-graph.config.yaml',
  '.studio-workspace.json',
  'artifacts/portfolio-allocations.json',
  'artifacts/upstream-bindings.json',
]);

export const GROUP_LABELS = Object.freeze({});

export function resolveGroupLabel(group, customLabels = {}) {
  const key = String(group ?? '').trim();
  if (customLabels && typeof customLabels[key] === 'string' && customLabels[key].trim()) {
    return customLabels[key].trim();
  }
  if (!key || key === 'workspace') return '当前工作区';
  return key;
}

export const TYPE_LABELS = Object.freeze({
  requirement: '原始需求',
  prd: '产品需求 PRD',
  feature: '功能特性',
  user_story: '用户故事',
  story: '用户故事',
  lifecycle: '生命周期讲解',
  lifecycle_story: '原始故事对照',
  business_article: '业务专题文稿',
  entity: '领域实体',
  domain_model: '领域模型',
  'domain-glossary': '领域术语表',
  'bounded-context-map': '限界上下文图',
  decision: '架构决策',
  design: '架构设计',
  interface_contracts: '接口契约',
  data_contracts: '数据契约',
  application_state_machines: '状态机契约',
  error_model: '错误模型',
  scenario: '场景剧本',
  spec: '接口与规格 SPEC',
  e2e_test: '端到端测试规格',
  e2e_registry: '测试注册表',
  'test-strategy': '测试策略',
  'rule-golden-cases': '规则黄金用例',
  agent_skill: '技能规格',
  test: '测试验证',
  implementation: '实现追溯',
});

export const EDGE_LABELS = Object.freeze({
  covers: '覆盖场景',
  references: '关联引用',
  depends_on: '前置依赖',
  verifies: '验证覆盖',
  implements: '代码实现',
  'derives-from': '派生自',
  decomposes: '分解自',
  supersedes: '完整替代',
  'partial-supersedes': '部分替代',
  'external-reference': '跨仓引用',
  evidence: '验证证据',
  'change-target': '变更目标',
});

const LAYER_MATCH = [
  { ...DEFAULT_LAYERS[0], match: new Set(['requirement', 'spec', 'prd']) },
  { ...DEFAULT_LAYERS[1], match: new Set(['feature', 'user_story', 'story', 'lifecycle', 'lifecycle_story']) },
  { ...DEFAULT_LAYERS[2], match: new Set(['entity', 'domain_model', 'domain-glossary', 'bounded-context-map', 'decision']) },
  { ...DEFAULT_LAYERS[3], match: new Set(['design', 'interface_contracts', 'data_contracts', 'application_state_machines', 'error_model', 'agent_skill']) },
  { ...DEFAULT_LAYERS[4], match: new Set(['scenario']) },
  { ...DEFAULT_LAYERS[5], match: new Set(['e2e_test', 'e2e_registry', 'test-strategy', 'rule-golden-cases', 'test', 'implementation']) },
];

export function classifyLayer(type, configuredLayer) {
  for (const def of LAYER_MATCH) if (def.match.has(type)) return def;
  const lower = String(configuredLayer ?? '').toLowerCase();
  if (lower.includes('req') || lower.includes('spec')) return LAYER_MATCH[0];
  if (lower.includes('prd') || lower.includes('story') || lower.includes('feature')) return LAYER_MATCH[1];
  if (lower.includes('domain') || lower.includes('decision')) return LAYER_MATCH[2];
  if (lower.includes('scenario')) return LAYER_MATCH[4];
  if (lower.includes('verif') || lower.includes('test') || lower.includes('impl')) return LAYER_MATCH[5];
  return LAYER_MATCH[3];
}

export function classifyReviewCategory(type, layerId, isMachineContract = false) {
  if (isMachineContract) return 'contracts';
  if (['user_story', 'story', 'lifecycle', 'lifecycle_story'].includes(type)) return 'stories';
  if (['requirement', 'prd', 'spec'].includes(type)) return 'requirements';
  if (type === 'scenario') return 'scenarios';
  if (['domain_model', 'entity', 'domain-glossary', 'bounded-context-map', 'decision', 'business_article'].includes(type)) return 'domain';
  if (['e2e_test', 'e2e_registry', 'test-strategy', 'rule-golden-cases', 'test', 'implementation'].includes(type)) return 'verification';
  if (['feature', 'design', 'interface_contracts', 'data_contracts', 'application_state_machines', 'error_model', 'agent_skill'].includes(type)) {
    return 'architecture';
  }
  if (layerId === 'requirements') return 'requirements';
  if (layerId === 'scenarios') return 'scenarios';
  if (layerId === 'domain') return 'domain';
  if (layerId === 'verification') return 'verification';
  return 'architecture';
}

export async function exists(absPath) {
  try { await lstat(absPath); return true; } catch { return false; }
}

export async function readJsonSafeContained(repoReal, relPath) {
  try {
    const abs = await resolveContained(repoReal, relPath);
    const st = await lstat(abs);
    if (!st.isFile()) return null;
    const parsed = JSON.parse(await readFileContained(repoReal, relPath, { encoding: 'utf8' }));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function extractLockEndpointKey(endpoint) {
  if (!endpoint) return null;
  if (typeof endpoint === 'string') {
    const clean = endpoint.trim();
    return clean || null;
  }
  if (typeof endpoint === 'object') {
    if (typeof endpoint.type === 'string' && typeof endpoint.id === 'string' && endpoint.type && endpoint.id) {
      return `${endpoint.type}:${endpoint.id}`;
    }
    if (typeof endpoint.type === 'string' && typeof endpoint.path === 'string' && endpoint.type && endpoint.path) {
      return `${endpoint.type}:${endpoint.path}`;
    }
    if (typeof endpoint.id === 'string' && endpoint.id) return endpoint.id;
    if (typeof endpoint.path === 'string' && endpoint.path) return endpoint.path;
  }
  return null;
}

const SENSITIVE_SYSTEM_PREFIXES = ['/etc', '/private/etc', '/System', '/Library', '/var/root', '/private/var/root', '/root'];
const SENSITIVE_PATH_SEGMENTS = new Set([
  '.ssh', '.gnupg', '.aws', '.kube', '.docker', '.netrc', '.npmrc', '.pypirc', '.git-credentials', 'keychains',
]);

export function isSensitiveSystemOrCredentialPath(absPath) {
  const clean = resolve(String(absPath || ''));
  for (const prefix of SENSITIVE_SYSTEM_PREFIXES) {
    if (clean === prefix || clean.startsWith(`${prefix}/`)) {
      return `系统受限目录 (${prefix})`;
    }
  }
  for (const seg of clean.split(/[\\/]+/)) {
    const low = seg.toLowerCase();
    if (!low) continue;
    if (SENSITIVE_PATH_SEGMENTS.has(low) || low === '.env' || low.startsWith('.env.')) {
      return `包含敏感凭据路径段 (${seg})`;
    }
  }
  return null;
}

export async function validateSafeLocalRepoPath(rawOrAbs, rootReal = null) {
  const candidateAbs = isAbsolute(rawOrAbs) ? resolve(rawOrAbs) : resolve(rootReal || '.', rawOrAbs);
  const rawHit = isSensitiveSystemOrCredentialPath(candidateAbs);
  if (rawHit) {
    throw Object.assign(new Error(`安全守卫拒绝接入目录：${rawHit}。`), { statusCode: 403 });
  }
  let cur = candidateAbs;
  while (cur && cur !== dirname(cur)) {
    let st;
    try {
      st = await lstat(cur);
    } catch (err) {
      throw Object.assign(new Error(`未找到可读取的本地目录：${sanitizePublicText(rawOrAbs)}（${err.message}）`), { statusCode: 400 });
    }
    if (st.isSymbolicLink() && cur !== '/var' && cur !== '/tmp') {
      throw Object.assign(new Error('安全守卫拒绝接入目录：目标路径或父级路径存在符号链接跳板。'), { statusCode: 403 });
    }
    cur = dirname(cur);
  }
  const stSelf = await lstat(candidateAbs);
  if (stSelf.isSymbolicLink() || !stSelf.isDirectory()) {
    throw Object.assign(new Error('目标路径必须是真实存在的普通本地目录（不可为文件或符号链接）。'), { statusCode: 400 });
  }
  const targetReal = await realpath(candidateAbs);
  const realHit = isSensitiveSystemOrCredentialPath(targetReal);
  if (realHit) {
    throw Object.assign(new Error(`安全守卫拒绝接入目录：${realHit}。`), { statusCode: 403 });
  }
  return targetReal;
}

export function portableRepoRef(rootReal, targetReal) {
  const rel = relative(rootReal, targetReal).split('\\').join('/');
  if (!rel) return '.';
  if (!rel.startsWith('..') || /^(\.\.\/){1,2}[^/]/.test(rel)) return rel;
  return targetReal;
}

export function parseMarkdownFrontmatterSafe(rawText) {
  const { frontmatterRaw, body } = stripYamlFrontmatter(rawText);
  const frontmatter = {};
  if (frontmatterRaw) {
    try {
      const parsed = parseYaml(frontmatterRaw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (!['__proto__', 'constructor', 'prototype'].includes(k)) frontmatter[k] = v;
        }
      }
    } catch {}
  }
  return { frontmatter, body };
}

export function normalizeSafeRelativeAssetPath(rawPath) {
  const clean = String(rawPath ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.includes('\0') || clean.startsWith('/') || clean.split('/').includes('..')) {
    return null;
  }
  return clean;
}

export function extractContractBrief(rawContent, fallbackTitle, typeLabel, rel, parsedObj = null) {
  let obj = parsedObj;
  if (obj === null && rawContent) {
    try {
      const ext = extname(String(rel || '')).toLowerCase();
      obj = ext === '.json' ? JSON.parse(rawContent) : parseYaml(rawContent);
    } catch {}
  }
  const title = cleanInlinePlain((obj && !Array.isArray(obj) ? (obj.title || obj.name) : '') || fallbackTitle || basename(String(rel || '契约')));
  let summary = obj && typeof obj === 'object' && !Array.isArray(obj)
    ? cleanInlinePlain(obj.summary || obj.description || obj.purpose || '')
    : '';
  if (summary.length < 10) {
    if (Array.isArray(obj)) {
      summary = `结构化列表契约，共收录 ${obj.length} 条记录，供自动化门禁与脚本读取。`;
    } else if (obj && typeof obj === 'object') {
      const keys = Object.keys(obj).filter(k => !['__proto__', 'constructor', 'prototype'].includes(k));
      summary = keys.length
        ? `包含 ${keys.length} 项结构化字段（如 ${keys.slice(0, 3).join('、')}）的${typeLabel || '机器数据契约'}。`
        : `${typeLabel || '结构化数据契约'}，供脚本校验与工程同步读取。`;
    } else {
      summary = `${typeLabel || '结构化数据契约'}，供脚本校验与工程同步读取。`;
    }
  }
  return {
    title,
    summary: summary.length > 105 ? `${summary.slice(0, 99).replace(/[，、；：,\s]+$/, '')}…` : summary,
  };
}

export function isRealTestFilePath(relPath) {
  const clean = String(relPath ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean) return false;
  if (/(?:^|\/)(?:src|bin|skills|dist)\//i.test(clean)) return false;
  if (/\.md$/i.test(clean)) return false;
  if (/(?:^|\/)(?:__init__|conftest)\.py$/i.test(clean)) return false;
  return /\.(?:test|spec)\.(?:[cm]?[jt]sx?|py)$/i.test(clean)
    || /_(?:test|spec)\.(?:py|go|[cm]?[jt]s)$/i.test(clean)
    || /(?:^|\/)test_[^/]+\.py$/i.test(clean)
    || /(?:^|\/)(?:test|tests|__tests__)\/.*(?:Test|Spec)\.java$/i.test(clean);
}
