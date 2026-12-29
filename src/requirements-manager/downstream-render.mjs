// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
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
  'requirement',
]);

export const DEFAULT_DIRS_BY_TYPE = Object.freeze({
  requirement: 'artifacts/requirements',
  user_story: 'artifacts/stories',
  feature: 'artifacts/prd/features',
  scenario: 'artifacts/scenarios',
  decision: 'artifacts/decisions',
  design: 'artifacts/design',
  domain_model: 'artifacts/domain',
  api_contract: 'artifacts/contracts/api',
  ui_contract: 'artifacts/contracts/ui',
  cli_contract: 'artifacts/contracts/cli',
  data_contract: 'artifacts/contracts/data',
  e2e_test: 'artifacts/e2e',
  agent_skill: 'artifacts/skills',
  skill_test_plan: 'artifacts/tests/plans',
  spec: 'artifacts/specs',
});

export const FIELD_CANDIDATES_BY_TARGET_TYPE = Object.freeze({
  requirement: ['parent_requirement', 'related_requirements', 'requirements'],
  user_story: ['related_stories', 'related_user_stories', 'stories'],
  feature: ['related_features', '关联功能', '覆盖功能', 'features'],
  scenario: ['related_scenarios', 'scenarios', '覆盖场景'],
  decision: ['related_decisions', 'decisions', '关联决策'],
  design: ['related_design_docs', 'design_docs', 'designDocs'],
  domain_model: ['related_domain_models', 'domain_models', '关联实体'],
  api_contract: ['related_api_contracts', 'api_contracts', 'contracts'],
  ui_contract: ['related_ui_contracts', 'ui_contracts', 'contracts'],
  cli_contract: ['related_cli_contracts', 'cli_contracts', 'contracts'],
  data_contract: ['related_data_contracts', 'data_contracts', 'contracts'],
  e2e_test: ['related_e2e_tests', 'e2e_tests'],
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
    const rawPrefix = str.split('*')[0];
    const dirPart = rawPrefix.endsWith('/')
      ? rawPrefix.replace(/\/+$/, '')
      : (rawPrefix.includes('/') ? rawPrefix.slice(0, rawPrefix.lastIndexOf('/')).replace(/\/+$/, '') : '');
    if (dirPart && !dirPart.endsWith('.md')) return dirPart;
  }
  return DEFAULT_DIRS_BY_TYPE[type] || `artifacts/${type}`;
}

function parseIdPattern(idPattern) {
  const raw = String(idPattern || '').trim();
  if (!raw) return null;
  try { return { raw, rx: new RegExp(raw) }; } catch { return null; }
}
function compactTodayYmd(now = new Date()) {
  return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
}
function extractPatternLiteralPrefix(pattern) {
  const s = String(pattern || '').replace(/^\^/, '');
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '\\') { const nx = s[i + 1] || ''; if (nx === 'd' || nx === 'w' || nx === 's') break; out += nx; i += 1; continue; }
    if ('[](){}.*+?|^$'.includes(ch)) break;
    out += ch;
  }
  return out;
}
function extractPatternDigitWidth(pattern) {
  const m = /\\d\{(\d+)(?:,\d*)?\}/.exec(String(pattern || ''));
  return m ? Number.parseInt(m[1], 10) : 0;
}
const matchesPat = (cand, parsed) => !parsed || parsed.rx.test(String(cand || ''));
function pickNumberedFamily(ids, parsed) {
  const hyphen = new Map(); const solid = new Map();
  for (const id of ids) {
    if (!matchesPat(id, parsed)) continue;
    const mh = /^([A-Za-z][A-Za-z0-9_-]*-)(\d+)([A-Za-z]?)$/.exec(id);
    const ms = mh ? null : /^([A-Za-z]+)(\d+)([A-Za-z]?)$/.exec(id);
    const m = mh || ms; if (!m) continue;
    const map = mh ? hyphen : solid; const key = `${m[1]}|${m[3] || ''}`;
    const num = Number.parseInt(m[2], 10);
    const prev = map.get(key) || { prefix: m[1], suffix: m[3] || '', count: 0, maxNum: 0, width: m[2].length };
    prev.count += 1; if (num > prev.maxNum) prev.maxNum = num; if (m[2].length > prev.width) prev.width = m[2].length;
    map.set(key, prev);
  }
  const best = map => [...map.values()].sort((a, b) => b.count - a.count || b.maxNum - a.maxNum)[0] || null;
  return [best(hyphen), best(solid)].filter(Boolean);
}
function curatedPrefixes(type, repoName) {
  const slug = cleanSlugToken(repoName || 'studio').toUpperCase();
  const map = {
    user_story: [['US-', 3]], scenario: [['S-', 2]], decision: [['D-', 3], ['DEC-', 3], ['ADR-', 3]],
    feature: [['FEAT', 2], ['STU', 3]], cli_contract: [['CLI-', 3]], api_contract: [['API-', 3]],
    ui_contract: [['UI-', 3]], domain_model: [['DM-', 3]], data_contract: [['DATA-', 3]],
    agent_skill: [['SKILL-', 3]], skill_test_plan: [['TESTPLAN-', 3]],
    e2e_test: [[`E2E-${slug}:TC-`, 3]], test: [['test-', 3]],
    'rule-golden-cases': [['RGC-', 3], ['RULE-GOLDEN-CASES-', 3]],
    'test-strategy': [['TS-', 3], ['TEST-STRATEGY-', 3]],
  };
  if (map[type]) return map[type];
  const upper = String(type || '').toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const lower = String(type || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const acronym = String(type || '').split(/[-_]/).filter(Boolean).map(w => w[0]).join('').toUpperCase();
  const out = [];
  if (upper) out.push([`${upper}-`, 3]);
  if (lower && lower !== upper.toLowerCase()) out.push([`${lower}-`, 3]);
  if (acronym && acronym !== upper) out.push([`${acronym}-`, 3]);
  if (acronym) out.push([`${acronym.toLowerCase()}-`, 3]);
  out.push([`${slug}-`, 3], [`${slug.toLowerCase()}-`, 3]);
  return out;
}
function allocateValidatedCandidate(type, existingSet, parsed, repoName) {
  const ids = [...existingSet];
  if (type === 'spec') {
    const lit = parsed ? extractPatternLiteralPrefix(parsed.raw) : '';
    const prefix = lit.endsWith('-') ? lit : `SPEC-${cleanSlugToken(repoName || 'studio').toUpperCase()}-`;
    const base = `${prefix}${compactTodayYmd()}`;
    if (matchesPat(base, parsed) && !existingSet.has(base)) return base;
    for (let i = 2; i <= 99; i += 1) {
      const cand = `${base}-${i}`;
      if (matchesPat(cand, parsed) && !existingSet.has(cand)) return cand;
    }
  }
  if (type === 'e2e_test') {
    const found = [];
    for (const id of ids) {
      if (!matchesPat(id, parsed)) continue;
      const m = /^([A-Za-z0-9._-]+):TC-(\d+)([a-z]?)$/.exec(id);
      if (m) found.push({ prefix: `${m[1]}:TC-`, num: Number.parseInt(m[2], 10), width: m[2].length });
    }
    const slug = cleanSlugToken(repoName || 'e2e').toUpperCase();
    const prefixes = found.length > 0 ? [...new Set(found.map(x => x.prefix))] : [`E2E-${slug}:TC-`, `${slug}:TC-`, 'E2E:TC-'];
    for (const prefix of prefixes) {
      const same = found.filter(x => x.prefix === prefix);
      let next = same.length > 0 ? Math.max(...same.map(x => x.num)) + 1 : 1;
      const width = same[0]?.width || 3;
      for (let g = 0; g < 500; g += 1, next += 1) {
        const cand = `${prefix}${String(next).padStart(width, '0')}`;
        if (matchesPat(cand, parsed) && !existingSet.has(cand)) return cand;
      }
    }
  }
  if (type === 'test') {
    const extM = /\.(mjs|md|html)\b/.exec(String(parsed?.raw || ''));
    const exts = extM ? [extM[1], ...['mjs', 'md', 'html'].filter(e => e !== extM[1])] : ['mjs', 'md', 'html'];
    for (const id of ids) {
      if (!matchesPat(id, parsed)) continue;
      const m = /^(.*?)(\d+)(?:\.[a-z0-9]+)$/i.exec(id);
      if (!m) continue;
      const ext = (/\.([a-z0-9]+)$/i.exec(id) || [])[1] || exts[0];
      let next = Number.parseInt(m[2], 10) + 1;
      for (let g = 0; g < 500; g += 1, next += 1) {
        const cand = `${m[1]}${String(next).padStart(m[2].length, '0')}.${ext}`;
        if (matchesPat(cand, parsed) && !existingSet.has(cand)) return cand;
      }
    }
    const lit = parsed ? extractPatternLiteralPrefix(parsed.raw) : '';
    const prefixes = [lit && /[A-Za-z0-9]/.test(lit) ? lit : '', 'test-', `${cleanSlugToken(repoName || 'test')}-test-`].filter(Boolean);
    for (const prefix of prefixes) for (const ext of exts) for (let next = 1; next <= 500; next += 1) {
      const cand = `${prefix}${String(next).padStart(3, '0')}.${ext}`;
      if (matchesPat(cand, parsed) && !existingSet.has(cand)) return cand;
    }
  }
  const patternWidth = parsed ? extractPatternDigitWidth(parsed.raw) : 0;
  for (const fam of pickNumberedFamily(ids, parsed)) {
    let next = fam.maxNum + 1;
    const useWidth = patternWidth > 0 ? Math.max(fam.width, patternWidth) : fam.width;
    for (let g = 0; g < 500; g += 1, next += 1) {
      const cand = `${fam.prefix}${String(next).padStart(useWidth, '0')}${fam.suffix || ''}`;
      if (matchesPat(cand, parsed) && !existingSet.has(cand)) return cand;
    }
  }
  const lit = parsed ? extractPatternLiteralPrefix(parsed.raw) : '';
  const prefixes = [...(lit ? [[lit, patternWidth || 3]] : []), ...curatedPrefixes(type, repoName)];
  for (const [prefix, width] of prefixes) for (const w of [...new Set([...(patternWidth > 0 ? [patternWidth] : []), width, 1, 2, 3, 4])]) for (let next = 1; next <= 500; next += 1) {
    const cand = `${prefix}${String(next).padStart(Math.max(1, w), '0')}`;
    if (matchesPat(cand, parsed) && !existingSet.has(cand)) return cand;
  }
  return null;
}

/**
 * 依据已有编号与仓库 idPattern 为指定制品类型顺延分配下一个合规编号。
 */
export function allocateNextArtifactIdForType(type, existingIds = [], idPattern = null, repoName = '') {
  if (type === 'requirement') {
    const parsedReq = parseIdPattern(idPattern);
    const reqCandidate = allocateNextRequirementId(existingIds, idPattern, 'REQ-');
    if (!parsedReq || parsedReq.rx.test(reqCandidate)) return reqCandidate;
    const existingSet = new Set(existingIds.map(x => String(x || '').trim()).filter(Boolean));
    return allocateValidatedCandidate('requirement', existingSet, parsedReq, repoName) || reqCandidate;
  }
  const normalizedExisting = existingIds.map(x => String(x || '').trim()).filter(Boolean);
  const parsedPattern = parseIdPattern(idPattern);
  if (parsedPattern) {
    const validated = allocateValidatedCandidate(type, new Set(normalizedExisting), parsedPattern, repoName);
    if (validated) return validated;
  }
  const existingSet = new Set(normalizedExisting.map(x => (type === 'e2e_test' && x.includes(':') ? x.split(':')[0].trim() : x)).filter(Boolean));
  if (type === 'design') {
    const repoPart = cleanSlugToken(repoName || 'studio');
    let idx = existingSet.size + 1;
    let cand = `design-${repoPart}-module-${idx}`;
    while (existingSet.has(cand)) { idx += 1; cand = `design-${repoPart}-module-${idx}`; }
    return cand;
  }
  if (type === 'spec') return `SPEC-${cleanSlugToken(repoName || 'studio').toUpperCase()}-${compactTodayYmd()}`;
  const hyphenGroups = new Map(); const solidGroups = new Map();
  for (const id of existingSet) {
    const mh = /^([A-Za-z][A-Za-z0-9_-]*-)(\d+)[a-z]?$/.exec(id);
    const ms = mh ? null : /^([A-Za-z]+)(\d+)$/.exec(id);
    const m = mh || ms; if (!m) continue;
    const map = mh ? hyphenGroups : solidGroups;
    const num = Number.parseInt(m[2], 10);
    if (!Number.isFinite(num)) continue;
    const prev = map.get(m[1]) || { prefix: m[1], count: 0, maxNum: 0, width: m[2].length };
    prev.count += 1; if (num > prev.maxNum) prev.maxNum = num; if (m[2].length > prev.width) prev.width = m[2].length;
    map.set(m[1], prev);
  }
  let prefix = ''; let nextNum = 1; let width = 3;
  const choose = map => [...map.values()].sort((a, b) => b.count - a.count || b.maxNum - a.maxNum)[0];
  if (hyphenGroups.size > 0 && type !== 'feature') {
    const best = choose(hyphenGroups); prefix = best.prefix; nextNum = best.maxNum + 1; width = best.width;
  } else if (solidGroups.size > 0) {
    const best = choose(solidGroups); prefix = best.prefix; nextNum = best.maxNum + 1; width = best.width;
  } else if (hyphenGroups.size > 0) {
    const best = choose(hyphenGroups); prefix = best.prefix; nextNum = best.maxNum + 1; width = best.width;
  } else {
    const pat = String(idPattern || '').trim();
    const mH = /^\^?([A-Za-z][A-Za-z0-9_-]*-)\\d/.exec(pat);
    const mS = mH ? null : /^\^?([A-Za-z]+)\\d/.exec(pat);
    if (mH) { prefix = mH[1]; width = type === 'scenario' ? 2 : 3; }
    else if (mS) { prefix = mS[1]; width = 2; }
    else {
      const cur = curatedPrefixes(type, repoName)[0] || [`${String(type).toUpperCase()}-`, 3];
      prefix = type === 'spec' ? `SPEC-${cleanSlugToken(repoName || 'SPEC').toUpperCase()}-` : cur[0];
      width = cur[1] || 3;
    }
  }
  let candidate = `${prefix}${String(nextNum).padStart(width, '0')}`;
  while (existingSet.has(candidate)) { nextNum += 1; candidate = `${prefix}${String(nextNum).padStart(width, '0')}`; }
  return candidate;
}

export function buildArtifactRelPath(type, id, title, dirBase) {
  const baseDir = String(dirBase || DEFAULT_DIRS_BY_TYPE[type] || `artifacts/${type}`).replace(/\/+$/, '');
  if (type === 'requirement' || type === 'user_story' || type === 'design' || type === 'spec' || type === 'e2e_test') {
    return `${baseDir}/${id}.md`;
  }
  const hasCjk = /[\u4e00-\u9fff]/.test(String(title || ''));
  const asciiSlug = cleanSlugToken(title, '');
  const idLow = cleanSlugToken(id, 'artifact');
  // IDEA-0042 / A6：避免中英混排标题被剥离中文后只剩破碎的短英文残片，仅在纯 ASCII 语义完整时追加英文 slug
  const useAsciiSlug = !hasCjk && asciiSlug && asciiSlug !== idLow;
  const suffix = useAsciiSlug ? `${id}-${asciiSlug}` : id;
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

export function validateSafeCustomArtifactId(rawId, idPattern, existingSet, { type = null } = {}) {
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
    const probeVal = type === 'e2e_test' && idPattern.includes(':TC-') ? `${id}:TC-001` : id;
    try { ok = new RegExp(idPattern.trim()).test(probeVal); } catch {}
    if (!ok) {
      throw makeHttpError(400, `编号 "${id}" 不符合仓库规则（期望正则：${idPattern}）。`, 'INVALID_ARTIFACT_ID');
    }
  }
  return id;
}

function normalizeMarkdownHeadingText(raw) {
  return String(raw || '')
    .replace(/\s*\{#[^}]+\}\s*$/, '')
    .replace(/\s+#+\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripHeadingOrdinalPrefix(text) {
  return String(text || '').replace(/^[一二三四五六七八九十\d]+[、.．]\s*/, '').trim();
}

/**
 * 逐行状态机扫描围栏代码块（``` 与 ~~~）外的 Markdown 标题，避免将代码块内的 # 注释误判为标题。
 */
export function detectMarkdownHeadingsOutsideCodeFences(markdownText) {
  const headings = new Set();
  let hasH1 = false;
  const lines = String(markdownText || '').replace(/\r\n/g, '\n').split('\n');
  let fenceChar = null;
  let fenceLen = 0;

  for (const line of lines) {
    if (fenceChar) {
      const closeRe = fenceChar === '`' ? /^ {0,3}(`{3,})[ \t]*$/ : /^ {0,3}(~{3,})[ \t]*$/;
      const cm = closeRe.exec(line);
      if (cm && cm[1].length >= fenceLen) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }
    const openTick = /^ {0,3}(`{3,})[^`]*$/.exec(line);
    if (openTick) {
      fenceChar = '`';
      fenceLen = openTick[1].length;
      continue;
    }
    const openTilde = /^ {0,3}(~{3,}).*$/.exec(line);
    if (openTilde) {
      fenceChar = '~';
      fenceLen = openTilde[1].length;
      continue;
    }
    const hm = /^ {0,3}(#{1,6})[ \t]+(.+?)\s*$/.exec(line);
    if (!hm) continue;
    const text = normalizeMarkdownHeadingText(hm[2]);
    if (!text) continue;
    if (hm[1].length === 1) hasH1 = true;
    headings.add(text);
  }

  return { hasH1, headings };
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

  const acBullets = (Array.isArray(acceptanceCriteria) && acceptanceCriteria.length > 0
    ? acceptanceCriteria
    : [`围绕「${title}」完成正常路径与边界异常校验，并可通过自动化验证。`]
  ).map((x, idx) => `${idx + 1}. ${cleanString(x, 400)}`);

  if (type === 'e2e_test') {
    const e2eValidStatuses = new Set(['planned', 'active', 'done', 'deprecated']);
    const e2eStatus = e2eValidStatuses.has(status) ? status : 'planned';
    const relScenarios = [...new Set([
      ...(Array.isArray(fmList.related_scenarios) ? fmList.related_scenarios : []),
      ...(Array.isArray(bodyList['覆盖场景']) ? bodyList['覆盖场景'] : []),
    ])];
    const relFeatures = [...new Set([
      ...(Array.isArray(fmList.related_features) ? fmList.related_features : []),
      ...(Array.isArray(bodyList['覆盖功能']) ? bodyList['覆盖功能'] : []),
      ...(Array.isArray(bodyList['关联功能']) ? bodyList['关联功能'] : []),
    ])];
    const relDecisions = Array.isArray(fmList.related_decisions) ? fmList.related_decisions : [];
    const relDesigns = Array.isArray(fmList.related_design_docs) ? fmList.related_design_docs : [];
    const relSpecs = Array.isArray(fmList.related_specs) ? fmList.related_specs : [];
    const coverageRefText = [...relFeatures, ...relSpecs, ...relScenarios, ...parentReqIds].join(', ') || id;
    // 注意：artifact-graph 会从 scope 与 **覆盖功能** 提取特性编号；无关联 feature 时严禁把场景/需求/规格编号灌入 scope 或 **覆盖功能**（防产生无效 feature:S-02 告警）
    const scopeText = relFeatures.length > 0 ? relFeatures.join(', ') : '按关联验收场景与规格契约验证';
    const acCoverage = relFeatures.length > 0
      ? Object.fromEntries(relFeatures.map(f => [f, ['AC1']]))
      : null;
    const E2E_RESERVED_FM_KEYS = new Set([
      'id',
      'test_batch',
      'title',
      'status',
      'summary',
      'scope',
      'ac_coverage',
      'related_features',
      'related_scenarios',
    ]);
    const e2eExtraRelations = {};
    for (const [field, values] of Object.entries(fmList)) {
      if (E2E_RESERVED_FM_KEYS.has(field)) continue;
      const list = Array.isArray(values) ? values.filter(v => v !== null && v !== undefined && String(v).trim() !== '') : [];
      if (list.length > 0) e2eExtraRelations[field] = list;
    }
    const e2eFm = {
      id: `${id}:FILE`,
      test_batch: id,
      title,
      status: e2eStatus,
      ...(summary ? { summary } : {}),
      scope: scopeText,
      ...(relFeatures.length > 0 ? { related_features: relFeatures } : {}),
      ...(acCoverage ? { ac_coverage: acCoverage } : {}),
      ...e2eExtraRelations,
      ...(relScenarios.length > 0 ? { related_scenarios: relScenarios } : {}),
    };
    const e2eYaml = stringifyYaml(e2eFm, { lineWidth: 0 }).trim();
    const tcFeatureCoverage = relFeatures.length > 0
      ? relFeatures.map(f => `${f}(AC1)`).join(', ')
      : '无独立功能特性（按验收场景验证）';
    const tcScenarioCoverage = relScenarios.join(', ') || '待绑定验收场景';
    const e2eBody = [
      `# ${id}：${title}`,
      '',
      '<!-- marker: scope -->',
      '## 一、测试范围',
      '',
      summary || content || `围绕「${title}」定义端到端核心旅程验证范围。`,
      '',
      '<!-- marker: system-boundary -->',
      '## 二、系统边界',
      '',
      '- 被测对象：真实界面交互与前后端接口契约（不绕过权限或外部依赖边界）。',
      '',
      '<!-- marker: coverage -->',
      '## 三、覆盖映射',
      '',
      `- 覆盖范围：${coverageRefText}`,
      '',
      '<!-- marker: environment-data -->',
      '## 四、环境与数据准备',
      '',
      '- 使用独立临时工作目录或隔离测试夹具，严禁污染真实用户工作树。',
      '',
      '<!-- marker: test-cases -->',
      '## TC-001: 主路径端到端验证',
      '',
      `**覆盖功能**: ${tcFeatureCoverage}`,
      `**覆盖场景**: ${tcScenarioCoverage}`,
      `**优先级**: P0`,
      `**chain_type**: core_e2e`,
      `**前置条件**: 被测服务与隔离测试数据已就绪。`,
      `**测试步骤**:`,
      `1. ${content || `打开目标页面并执行「${title}」核心主路径。`}`,
      `2. 核对页面状态与接口返回值。`,
      `**预期结果**: ${acBullets[0]?.replace(/^\d+\.\s*/, '') || '主路径成功完成，无控制台报错与状态漂移。'}`,
      `**后置清理**: 清理本次测试产生的临时夹具与会话状态。`,
      '',
      '<!-- marker: evidence-contract -->',
      '## 五、证据核收契约',
      '',
      '- 执行完成后留存绑定当前提交摘要与真实执行日志的测试收据。',
    ];
    return maskText(`---\n${e2eYaml}\n---\n\n${e2eBody.join('\n')}\n`);
  }

  const fmObj = { id, title, status, ...fmList };
  if (type === 'feature' && !Object.hasOwn(fmObj, 'depends_on')) fmObj.depends_on = [];
  if (summary) {
    fmObj.summary = summary;
  }
  if (type === 'spec') {
    fmObj.summary = summary || content || title;
    fmObj.date = new Date().toISOString().slice(0, 10);
  }
  const fmYaml = stringifyYaml(fmObj, { lineWidth: 0 }).trim();

  const cleanContent = String(content || '').trim();
  const headingInfo = detectMarkdownHeadingsOutsideCodeFences(cleanContent);
  const hasContentHeading = target => {
    const norm = normalizeMarkdownHeadingText(target);
    if (!norm) return false;
    if (headingInfo.headings.has(norm)) return true;
    const bareTarget = stripHeadingOrdinalPrefix(norm);
    if (!bareTarget) return false;
    for (const h of headingInfo.headings) {
      if (stripHeadingOrdinalPrefix(h) === bareTarget) return true;
    }
    return false;
  };
  const buildStandardBody = (primaryHeading, fallbackBody, tailHeading = null, tailLines = []) => {
    const bodyContent = cleanContent || fallbackBody;
    const tailTitle = tailHeading ? tailHeading.replace(/^#{1,6}\s+/, '') : '';
    const tailBlock = tailHeading && !hasContentHeading(tailTitle)
      ? ['', tailHeading, '', ...tailLines]
      : [];
    if (headingInfo.hasH1) {
      return [bodyContent, ...tailBlock];
    }
    const primaryTitle = primaryHeading.replace(/^#{1,6}\s+/, '');
    return [
      `# ${id}：${title}`,
      '',
      ...(hasContentHeading(primaryTitle) ? [] : [primaryHeading, '']),
      bodyContent,
      ...tailBlock,
    ];
  };

  let bodyLines = [];
  if (type === 'user_story') {
    const tailBlock = !hasContentHeading('验收条件') ? ['', '## 验收条件', '', ...acBullets] : [];
    const mainText = cleanContent || `作为产品核心使用者，我希望围绕「${title}」完成清晰可核验的业务操作并获得可靠结果。`;
    bodyLines = headingInfo.hasH1
      ? [mainText, ...tailBlock]
      : [`# ${id}：${title}`, '', mainText, ...tailBlock];
  } else if (type === 'feature') {
    const reqLinks = parentReqIds.length > 0
      ? `承接需求：${parentReqIds.map(r => `[${r}](../../requirements/${r}.md)`).join('、')}。\n`
      : '';
    if (headingInfo.hasH1) {
      const missingReqLink = reqLinks && !parentReqIds.every(r => cleanContent.includes(r));
      bodyLines = [cleanContent, ...(missingReqLink ? ['', reqLinks.trimEnd()] : [])];
    } else {
      bodyLines = [
        `# ${id}：${title}`,
        '',
        ...(reqLinks ? [reqLinks] : []),
        ...(hasContentHeading('核心能力') ? [] : ['## 核心能力', '']),
        cleanContent || `1. 落地「${title}」核心业务逻辑与边界校验。\n2. 补齐对应验收场景与设计对齐约束，保障可追溯闭环。`,
      ];
    }
  } else if (type === 'scenario') {
    const bodyRelLines = Object.entries(bodyList)
      .filter(([label]) => !cleanContent.includes(`**${label}**`))
      .map(([label, items]) => `**${label}**：${items.join(', ')}`);
    const hasTopTitle = headingInfo.hasH1
      || hasContentHeading(`${id}：${title}`)
      || hasContentHeading(`${id} ${title}`);
    const hasTriggerHeading = hasContentHeading('触发动作');
    const hasPrecondHeading = hasContentHeading('前提条件');
    const hasExpectedHeading = hasContentHeading('预期结果');
    if (headingInfo.hasH1 || hasTriggerHeading) {
      bodyLines = [
        ...(hasTopTitle ? [] : [`## ${id}：${title}`, '']),
        ...bodyRelLines,
        ...(bodyRelLines.length > 0 ? [''] : []),
        ...(!headingInfo.hasH1 && !hasPrecondHeading
          ? ['### 前提条件', '', `- 相关功能能力与运行环境已就绪，满足「${title}」触发前提。`, '']
          : []),
        cleanContent,
        ...(!hasExpectedHeading
          ? ['', '### 预期结果', '', ...acBullets.map(l => `- ${l.replace(/^\d+\.\s*/, '')}`)]
          : []),
      ];
    } else {
      bodyLines = [
        ...(hasTopTitle ? [] : [`## ${id}：${title}`, '']),
        ...bodyRelLines,
        ...(bodyRelLines.length > 0 ? [''] : []),
        ...(hasPrecondHeading ? [] : ['### 前提条件', '', `- 相关功能能力与运行环境已就绪，满足「${title}」触发前提。`, '']),
        '### 触发动作',
        '',
        `1. ${cleanContent || `按规格执行「${title}」完整业务流转。`}`,
        ...(!hasExpectedHeading
          ? ['', '### 预期结果', '', ...acBullets.map(l => `- ${l.replace(/^\d+\.\s*/, '')}`)]
          : []),
      ];
    }
  } else if (type === 'decision') {
    const cleanSummary = String(summary || '').trim();
    const defaultBg = parentReqIds.length > 0
      ? `围绕上游需求（${parentReqIds.join('、')}）及「${title}」，存在方案取舍与边界收敛诉求，需要固化架构约束。`
      : `围绕「${title}」存在多种方案取舍，需要固化架构边界。`;
    const defaultConclusion = `采用明确分层与单一权威事实源实现「${title}」，避免跨边界隐式耦合。`;
    const bgText = cleanSummary && cleanSummary !== cleanContent ? cleanSummary : defaultBg;
    const conclusionText = cleanContent || defaultConclusion;
    const impactBlock = !hasContentHeading('影响范围')
      ? ['', '## 影响范围', '', '- 关联功能与验收场景严格遵照本决策约束执行。']
      : [];
    if (headingInfo.hasH1) {
      bodyLines = [conclusionText, ...impactBlock];
    } else if (hasContentHeading('决策背景')) {
      bodyLines = [`# ${id}：${title}`, '', conclusionText, ...impactBlock];
    } else if (hasContentHeading('决策结论')) {
      bodyLines = [`# ${id}：${title}`, '', '## 决策背景', '', bgText, '', conclusionText, ...impactBlock];
    } else {
      bodyLines = [
        `# ${id}：${title}`,
        '',
        '## 决策背景',
        '',
        bgText,
        '',
        '## 决策结论',
        '',
        conclusionText,
        ...impactBlock,
      ];
    }
  } else if (type === 'spec') {
    const specBody = cleanContent || summary || `承接上级需求与特性，明确「${title}」实施写集与验证要求。`;
    const verifyBlock = !hasContentHeading('二、独立验证')
      ? ['', '<!-- marker: verification -->', '## 二、独立验证', '', ...acBullets]
      : [];
    if (headingInfo.hasH1) {
      bodyLines = [specBody, ...verifyBlock];
    } else {
      bodyLines = [
        `# ${id}：${title}`,
        '',
        ...(hasContentHeading('一、目标与范围') ? [] : ['<!-- marker: scope -->', '## 一、目标与范围', '']),
        specBody,
        ...verifyBlock,
      ];
    }
  } else if (type === 'cli_contract') {
    bodyLines = buildStandardBody(
      '## 一、命令与入口规范',
      summary || `定义「${title}」的 CLI 参数、默认值与退出码约定。`,
      '## 二、约束与校验口径',
      acBullets.map(l => `- ${l.replace(/^\d+\.\s*/, '')}`),
    );
  } else if (type === 'data_contract') {
    bodyLines = buildStandardBody(
      '## 一、数据结构与字段契约',
      summary || `定义「${title}」的结构化字段、版本兼容性与默认值。`,
      '## 二、不变量与边界约束',
      acBullets.map(l => `- ${l.replace(/^\d+\.\s*/, '')}`),
    );
  } else if (type === 'agent_skill') {
    bodyLines = buildStandardBody(
      '## 技能边界与输入输出契约',
      summary || `定义技能「${title}」的适用边界、前置门禁与交付格式。`,
      '## 验收条目',
      acBullets,
    );
  } else if (type === 'skill_test_plan') {
    bodyLines = buildStandardBody(
      '## 测试范围与执行分层',
      summary || `围绕「${title}」组织单元测试、集成门禁与真机验收清单。`,
      '## 用例与核收标准',
      acBullets,
    );
  } else {
    bodyLines = buildStandardBody(
      '## 设计与规范说明',
      summary || `定义「${title}」的模块职责、数据契约与边界校验。`,
    );
  }

  return maskText(`---\n${fmYaml}\n---\n\n${bodyLines.join('\n')}\n`);
}

const CORE_ARTIFACT_NODE_TYPES = Object.freeze(new Set([
  'requirement',
  'user_story',
  'feature',
  'scenario',
  'decision',
]));

/**
 * 判定某个自定义类型是否为“零连线独立上下文元制品”（如 glossary）。
 * 四项条件必须全部同时满足，才允许豁免 CUSTOM_ARTIFACT_ISOLATED 告警：
 * 1. 非空且不属于 5 类核心节点（requirement / user_story / feature / scenario / decision）；
 * 2. schema.types[typeName].role === 'context'；
 * 3. 类型级 allowedEdges 未定义或长度为 0，且类型级与顶层 relationFields[typeName] 均为空；
 * 4. 若顶层 allowedEdges 非空，则不存在 from/to 等于 typeName 或 '*' 的规则；
 *    若顶层 allowedEdges 未配置或为空数组，则必须要求类型级显式声明 allowedEdges: []。
 */
export function isStandaloneContextMetaType(schema, typeName) {
  const cleanType = typeof typeName === 'string' ? typeName.trim() : '';
  if (!cleanType || CORE_ARTIFACT_NODE_TYPES.has(cleanType)) return false;
  const typeDef = schema?.types?.[cleanType];
  if (!typeDef || typeof typeDef !== 'object' || typeDef.role !== 'context') return false;

  const typeAllowedEdges = typeDef.allowedEdges;
  if (typeAllowedEdges !== undefined && (!Array.isArray(typeAllowedEdges) || typeAllowedEdges.length > 0)) {
    return false;
  }
  const typeRelFields = typeDef.relationFields;
  if (Array.isArray(typeRelFields) && typeRelFields.length > 0) return false;
  if (typeRelFields && typeof typeRelFields === 'object' && !Array.isArray(typeRelFields) && Object.keys(typeRelFields).length > 0) {
    return false;
  }
  const topRelFields = schema?.relationFields?.[cleanType];
  if (Array.isArray(topRelFields) && topRelFields.length > 0) return false;
  if (topRelFields && typeof topRelFields === 'object' && !Array.isArray(topRelFields) && Object.keys(topRelFields).length > 0) {
    return false;
  }

  const topAllowedEdges = Array.isArray(schema?.allowedEdges) ? schema.allowedEdges : [];
  if (topAllowedEdges.length > 0) {
    const referencesType = topAllowedEdges.some(rule => {
      if (!rule || typeof rule !== 'object') return false;
      const from = typeof rule.from === 'string' ? rule.from.trim() : '';
      const to = typeof rule.to === 'string' ? rule.to.trim() : '';
      return from === cleanType || to === cleanType || from === '*' || to === '*';
    });
    return !referencesType;
  }
  return Array.isArray(typeAllowedEdges) && typeAllowedEdges.length === 0;
}
