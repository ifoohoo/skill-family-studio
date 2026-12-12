// @requirement REQ-STUDIO-026
// @feature STU027
// @scenario S-032
// 下游制品编号分配、路径推断、关系字段解析与 Markdown 原件渲染纯函数

import { stringify as stringifyYaml } from 'yaml';
import { cleanString } from '../review-state.mjs';
import { DEFAULT_FALLBACK_STATUSES, allocateNextRequirementId, makeHttpError } from './shared.mjs';
import { renderRequirementMarkdown, updateMarkdownFrontmatterFields } from './markdown-codec.mjs';

export const CREATABLE_TYPE_ORDER = Object.freeze([
  'user_story',
  'feature',
  'scenario',
  'decision',
  'design',
  'cli_contract',
  'data_contract',
  'agent_skill',
  'skill_test_plan',
  'spec',
  'requirement',
]);

export const DEFAULT_DIRS_BY_TYPE = Object.freeze({
  requirement: 'artifacts/requirements',
  user_story: 'artifacts/stories',
  feature: 'artifacts/prd/features',
  scenario: 'artifacts/scenarios',
  decision: 'artifacts/decisions',
  design: 'artifacts/design',
  cli_contract: 'artifacts/contracts/cli',
  data_contract: 'artifacts/contracts/data',
  agent_skill: 'artifacts/skills',
  skill_test_plan: 'artifacts/tests/plans',
  spec: 'artifacts/specs',
});

export const FIELD_CANDIDATES_BY_TARGET_TYPE = Object.freeze({
  requirement: ['parent_requirement', 'related_requirements', 'requirements'],
  user_story: ['related_stories', 'stories'],
  feature: ['related_features', '关联功能', '覆盖功能', 'features'],
  scenario: ['related_scenarios', 'scenarios', '覆盖场景'],
  decision: ['related_decisions', 'decisions', '关联决策'],
  design: ['related_design_docs', 'design_docs', 'designDocs'],
  cli_contract: ['related_cli_contracts', 'cli_contracts', 'contracts'],
  data_contract: ['related_data_contracts', 'data_contracts', 'contracts'],
  agent_skill: ['related_skills', 'skills', 'agent_skills'],
  skill_test_plan: ['related_tests', 'related_test_plans', 'test_plans'],
  spec: ['carried_into', 'related_specs', 'specs'],
});

export function cleanSlugToken(text, fallback = 'item') {
  const words = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return words || fallback;
}

export function inferDirFromPaths(type, rawPaths) {
  const arr = Array.isArray(rawPaths) ? rawPaths : [];
  for (const p of arr) {
    const str = String(p || '').trim();
    if (!/\.md$/i.test(str)) continue;
    const prefix = str.split('*')[0].replace(/\/+$/, '');
    if (prefix && !prefix.endsWith('.md')) return prefix;
  }
  return DEFAULT_DIRS_BY_TYPE[type] || `artifacts/${type}`;
}

/**
 * 依据已有编号与仓库 idPattern 为指定制品类型顺延分配下一个合规编号。
 */
export function allocateNextArtifactIdForType(type, existingIds = [], idPattern = null, repoName = '') {
  if (type === 'requirement') {
    return allocateNextRequirementId(existingIds, idPattern, 'REQ-');
  }
  const existingSet = new Set(existingIds.map(x => String(x || '').trim()).filter(Boolean));
  const hyphenGroups = new Map();
  const solidGroups = new Map();

  for (const id of existingSet) {
    const mh = /^([A-Za-z][A-Za-z0-9_-]*-)(\d+)[a-z]?$/.exec(id);
    if (mh) {
      const prefix = mh[1];
      const num = Number.parseInt(mh[2], 10);
      if (Number.isFinite(num)) {
        const prev = hyphenGroups.get(prefix) || { prefix, count: 0, maxNum: 0, width: mh[2].length };
        prev.count += 1;
        if (num > prev.maxNum) prev.maxNum = num;
        if (mh[2].length > prev.width) prev.width = mh[2].length;
        hyphenGroups.set(prefix, prev);
      }
      continue;
    }
    const ms = /^([A-Za-z]+)(\d+)$/.exec(id);
    if (ms) {
      const prefix = ms[1];
      const num = Number.parseInt(ms[2], 10);
      if (Number.isFinite(num)) {
        const prev = solidGroups.get(prefix) || { prefix, count: 0, maxNum: 0, width: ms[2].length };
        prev.count += 1;
        if (num > prev.maxNum) prev.maxNum = num;
        if (ms[2].length > prev.width) prev.width = ms[2].length;
        solidGroups.set(prefix, prev);
      }
    }
  }

  let prefix = '';
  let nextNum = 1;
  let width = 3;

  if (hyphenGroups.size > 0 && type !== 'feature') {
    const best = [...hyphenGroups.values()].sort((a, b) => b.count - a.count || b.maxNum - a.maxNum)[0];
    prefix = best.prefix;
    nextNum = best.maxNum + 1;
    width = best.width;
  } else if (solidGroups.size > 0 && (type === 'feature' || hyphenGroups.size === 0)) {
    const best = [...solidGroups.values()].sort((a, b) => b.count - a.count || b.maxNum - a.maxNum)[0];
    prefix = best.prefix;
    nextNum = best.maxNum + 1;
    width = best.width;
  } else if (hyphenGroups.size > 0) {
    const best = [...hyphenGroups.values()].sort((a, b) => b.count - a.count || b.maxNum - a.maxNum)[0];
    prefix = best.prefix;
    nextNum = best.maxNum + 1;
    width = best.width;
  } else {
    const pat = String(idPattern || '').trim();
    const mHyphen = /^\^?([A-Za-z][A-Za-z0-9_-]*-)\\d/.exec(pat);
    const mSolid = /^\^?([A-Za-z]+)\\d/.exec(pat);
    if (mHyphen) {
      prefix = mHyphen[1];
      width = type === 'scenario' ? 2 : 3;
    } else if (mSolid) {
      prefix = mSolid[1];
      width = 2;
    } else if (type === 'user_story') prefix = 'US-';
    else if (type === 'scenario') { prefix = 'S-'; width = 2; }
    else if (type === 'decision') prefix = 'D-';
    else if (type === 'feature') { prefix = 'FEAT'; width = 2; }
    else if (type === 'cli_contract') prefix = 'CLI-';
    else if (type === 'data_contract') prefix = 'DATA-';
    else if (type === 'agent_skill') prefix = 'SKILL-';
    else if (type === 'skill_test_plan') prefix = 'TESTPLAN-';
    else if (type === 'spec') prefix = `SPEC-${cleanSlugToken(repoName || 'SPEC').toUpperCase()}-`;
    else prefix = `${type.toUpperCase()}-`;
  }

  if (type === 'design') {
    const repoPart = cleanSlugToken(repoName || 'studio');
    let idx = existingSet.size + 1;
    let cand = `design-${repoPart}-module-${idx}`;
    while (existingSet.has(cand)) {
      idx += 1;
      cand = `design-${repoPart}-module-${idx}`;
    }
    return cand;
  }

  let candidate = `${prefix}${String(nextNum).padStart(width, '0')}`;
  while (existingSet.has(candidate)) {
    nextNum += 1;
    candidate = `${prefix}${String(nextNum).padStart(width, '0')}`;
  }
  return candidate;
}

export function buildArtifactRelPath(type, id, title, dirBase) {
  const baseDir = String(dirBase || DEFAULT_DIRS_BY_TYPE[type] || `artifacts/${type}`).replace(/\/+$/, '');
  if (type === 'requirement' || type === 'user_story' || type === 'design' || type === 'spec') {
    return `${baseDir}/${id}.md`;
  }
  const asciiSlug = cleanSlugToken(title, '');
  const idLow = cleanSlugToken(id, 'artifact');
  const suffix = asciiSlug && asciiSlug !== idLow ? `${id}-${asciiSlug}` : id;
  return `${baseDir}/${suffix}.md`;
}

export function pickStatusesForType(schema, type) {
  const typeStatuses = schema?.types?.[type]?.statuses;
  if (Array.isArray(typeStatuses) && typeStatuses.length > 0) {
    return typeStatuses.map(s => String(s ?? '').trim()).filter(Boolean);
  }
  if (Array.isArray(schema?.statuses) && schema.statuses.length > 0) {
    return schema.statuses.map(s => String(s ?? '').trim()).filter(Boolean);
  }
  return [...DEFAULT_FALLBACK_STATUSES];
}

export function isEdgePermitted(schema, fromType, toType) {
  const forbidden = Array.isArray(schema?.forbiddenEdges) ? schema.forbiddenEdges : [];
  for (const rule of forbidden) {
    if ((rule?.from === '*' || rule?.from === fromType) && (rule?.to === '*' || rule?.to === toType)) {
      return false;
    }
  }
  const allowed = Array.isArray(schema?.allowedEdges) ? schema.allowedEdges : [];
  if (allowed.length === 0) return true;
  return allowed.some(rule => (rule?.from === '*' || rule?.from === fromType) && (rule?.to === '*' || rule?.to === toType));
}

export function findConfiguredRelationField(schema, ownerType, targetType) {
  const fields = Array.isArray(schema?.relationFields?.[ownerType])
    ? schema.relationFields[ownerType]
    : [];
  const candidates = FIELD_CANDIDATES_BY_TARGET_TYPE[targetType] || [];
  for (const cand of candidates) {
    if (fields.includes(cand)) return cand;
  }
  return null;
}

export function splitRelationFieldsStorage(fieldValues) {
  const fmList = {};
  const bodyList = {};
  for (const [k, vals] of Object.entries(fieldValues || {})) {
    if (!vals || vals.length === 0) continue;
    if (/[\u4e00-\u9fff]/.test(k)) bodyList[k] = vals;
    else fmList[k] = vals;
  }
  return { fmList, bodyList };
}

export function validateSafeCustomArtifactId(rawId, idPattern, existingSet) {
  const id = cleanString(rawId, 120);
  if (!id) return null;
  if (!/^[A-Za-z0-9._-]+$/.test(id) || id.includes('..')) {
    throw makeHttpError(400, `非法制品编号 "${id}"：仅允许字母、数字、点、短横线或下划线。`, 'INVALID_ARTIFACT_ID');
  }
  if (existingSet.has(id)) {
    throw makeHttpError(409, `制品编号 ${id} 已存在，请更换编号或留空由系统自动生成。`, 'DUPLICATE_ARTIFACT_ID');
  }
  if (typeof idPattern === 'string' && idPattern.trim()) {
    let ok = true;
    try { ok = new RegExp(idPattern.trim()).test(id); } catch {}
    if (!ok) {
      throw makeHttpError(400, `编号 "${id}" 不符合仓库规则（期望正则：${idPattern}）。`, 'INVALID_ARTIFACT_ID');
    }
  }
  return id;
}

export function renderDownstreamArtifactMarkdown({
  type,
  id,
  title,
  status,
  summary = '',
  content = '',
  acceptanceCriteria = [],
  parentReqIds = [],
  relationMap = {},
  maskText = x => x,
}) {
  const { fmList, bodyList } = splitRelationFieldsStorage(relationMap);
  if (type === 'requirement') {
    const baseMd = renderRequirementMarkdown({
      id,
      title,
      summary: summary || content || title,
      rawQuote: content || summary || title,
      problemContext: summary || content || '',
      expectedOutcome: Array.isArray(acceptanceCriteria) && acceptanceCriteria.length > 0
        ? acceptanceCriteria.join('；')
        : (summary || ''),
      openQuestions: [],
      demandKind: 'business',
      status,
      disposition: 'retained',
      date: new Date().toISOString().slice(0, 10),
    });
    return maskText(updateMarkdownFrontmatterFields(baseMd, {
      setFields: { status },
      ensureListItems: fmList,
      ensureBodyRelations: bodyList,
    }));
  }

  const fmObj = { id, title, status, ...fmList };
  if (type === 'feature' && !Object.hasOwn(fmObj, 'depends_on')) fmObj.depends_on = [];
  if (summary && ['spec', 'cli_contract', 'data_contract', 'agent_skill', 'skill_test_plan', 'decision', 'design'].includes(type)) {
    fmObj.summary = summary;
  }
  if (type === 'spec') {
    fmObj.summary = summary || content || title;
    fmObj.date = new Date().toISOString().slice(0, 10);
  }
  const fmYaml = stringifyYaml(fmObj, { lineWidth: 0 }).trim();

  const acBullets = (Array.isArray(acceptanceCriteria) && acceptanceCriteria.length > 0
    ? acceptanceCriteria
    : [`围绕「${title}」完成正常路径与边界异常校验，并可通过自动化验证。`]
  ).map((x, idx) => `${idx + 1}. ${cleanString(x, 400)}`);

  let bodyLines = [];
  if (type === 'user_story') {
    bodyLines = [
      `# ${id}：${title}`,
      '',
      content || `作为产品核心使用者，我希望围绕「${title}」完成清晰可核验的业务操作并获得可靠结果。`,
      '',
      '## 验收条件',
      '',
      ...acBullets,
    ];
  } else if (type === 'feature') {
    const reqLinks = parentReqIds.length > 0
      ? `承接需求：${parentReqIds.map(r => `[${r}](../../requirements/${r}.md)`).join('、')}。\n`
      : '';
    bodyLines = [
      `# ${id}：${title}`,
      '',
      ...(reqLinks ? [reqLinks] : []),
      '## 核心能力',
      '',
      content || `1. 落地「${title}」核心业务逻辑与边界校验。\n2. 补齐对应验收场景与设计对齐约束，保障可追溯闭环。`,
    ];
  } else if (type === 'scenario') {
    const bodyRelLines = Object.entries(bodyList).map(([label, items]) => `**${label}**：${items.join(', ')}`);
    bodyLines = [
      `## ${id}：${title}`,
      '',
      ...bodyRelLines,
      ...(bodyRelLines.length > 0 ? [''] : []),
      '### 前提条件',
      '',
      `- 相关功能能力与运行环境已就绪，满足「${title}」触发前提。`,
      '',
      '### 触发动作',
      '',
      `1. ${content || `按规格执行「${title}」完整业务流转。`}`,
      '',
      '### 预期结果',
      '',
      ...acBullets.map(l => `- ${l.replace(/^\d+\.\s*/, '')}`),
    ];
  } else if (type === 'decision') {
    bodyLines = [
      `# ${id}：${title}`,
      '',
      '## 决策背景',
      '',
      summary || content || `围绕「${title}」存在多种方案取舍，需要固化架构边界。`,
      '',
      '## 决策结论',
      '',
      content || `采用明确分层与单一权威事实源实现「${title}」，避免跨边界隐式耦合。`,
      '',
      '## 影响范围',
      '',
      '- 关联功能与验收场景严格遵照本决策约束执行。',
    ];
  } else if (type === 'spec') {
    bodyLines = [
      `# ${id}：${title}`,
      '',
      '<!-- marker: scope -->',
      '## 一、目标与范围',
      '',
      content || summary || `承接上级需求与特性，明确「${title}」实施写集与验证要求。`,
      '',
      '<!-- marker: verification -->',
      '## 二、独立验证',
      '',
      ...acBullets,
    ];
  } else if (type === 'cli_contract') {
    bodyLines = [
      `# ${id}：${title}`,
      '',
      '## 一、命令与入口规范',
      '',
      content || summary || `定义「${title}」的 CLI 参数、默认值与退出码约定。`,
      '',
      '## 二、约束与校验口径',
      '',
      ...acBullets.map(l => `- ${l.replace(/^\d+\.\s*/, '')}`),
    ];
  } else if (type === 'data_contract') {
    bodyLines = [
      `# ${id}：${title}`,
      '',
      '## 一、数据结构与字段契约',
      '',
      content || summary || `定义「${title}」的结构化字段、版本兼容性与默认值。`,
      '',
      '## 二、不变量与边界约束',
      '',
      ...acBullets.map(l => `- ${l.replace(/^\d+\.\s*/, '')}`),
    ];
  } else if (type === 'agent_skill') {
    bodyLines = [
      `# ${id}：${title}`,
      '',
      '## 技能边界与输入输出契约',
      '',
      content || summary || `定义技能「${title}」的适用边界、前置门禁与交付格式。`,
      '',
      '## 验收条目',
      '',
      ...acBullets,
    ];
  } else if (type === 'skill_test_plan') {
    bodyLines = [
      `# ${id}：${title}`,
      '',
      '## 测试范围与执行分层',
      '',
      content || summary || `围绕「${title}」组织单元测试、集成门禁与真机验收清单。`,
      '',
      '## 用例与核收标准',
      '',
      ...acBullets,
    ];
  } else {
    bodyLines = [
      `# ${id}：${title}`,
      '',
      '## 设计与规范说明',
      '',
      content || summary || `定义「${title}」的模块职责、数据契约与边界校验。`,
    ];
  }

  return maskText(`---\n${fmYaml}\n---\n\n${bodyLines.join('\n')}\n`);
}
