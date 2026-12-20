// @requirement REQ-STUDIO-019
// @feature STU002
// @feature STU005
// @feature STU022
// @scenario S-027
// 需求 Markdown 编解码：仓库/叠加层扫描、结构化解析、模板渲染与保真处置记录更新

import { lstat, readdir, realpath } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';
import { readFileContained } from 'skill-family-harness-node';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { cleanInlinePlain, extractArtifactBrief, sanitizePublicText, stripYamlFrontmatter } from '../markdown-render.mjs';
import { cleanString } from '../review-state.mjs';
import {
  VALID_REQUIREMENT_DISPOSITIONS,
  isInsideBase,
  normalizeOpenQuestions,
  normalizeStringList,
  parseFrontmatterSafe,
} from './shared.mjs';

export const PLACEHOLDER_SENTENCES = Object.freeze([
  '待补充当前问题处境。',
  '待补充可验收期望结果。',
  '待补充当前问题处境',
  '待补充可验收期望结果',
]);

const SUMMARY_MAX_UTF16 = 240;
const ZH_SECTION_NUMS = Object.freeze(['一', '二', '三', '四', '五', '六']);

function stripPlaceholderSentences(text) {
  let out = String(text ?? '');
  for (const phrase of PLACEHOLDER_SENTENCES) {
    if (out.includes(phrase)) out = out.split(phrase).join('');
  }
  return out.trim();
}

function extractSectionsFromBody(bodyText) {
  const lines = String(bodyText ?? '').replace(/\r\n/g, '\n').split('\n');
  const sections = [];
  let currentHeading = '';
  let currentLines = [];

  for (const line of lines) {
    const hm = /^#{2,3}\s+(.+?)(?:\s*\{#[^}]+\})?\s*$/.exec(line.trim());
    if (hm) {
      if (currentHeading || currentLines.length > 0) {
        sections.push({ heading: currentHeading, content: currentLines.join('\n').trim() });
      }
      currentHeading = hm[1].trim();
      currentLines = [];
    } else {
      currentLines.push(line);
    }
  }
  if (currentHeading || currentLines.length > 0) {
    sections.push({ heading: currentHeading, content: currentLines.join('\n').trim() });
  }

  const pickSection = patterns => {
    for (const sec of sections) {
      if (patterns.some(re => re.test(sec.heading))) {
        return sec.content;
      }
    }
    return '';
  };

  const cleanBlock = text => String(text ?? '')
    .split('\n')
    .map(l => l.replace(/^>\s?/, ''))
    .join('\n')
    .trim();

  const rawQuote = cleanBlock(pickSection([/用户原话/, /原始诉求/, /^原话/]));
  const problemContext = stripPlaceholderSentences(
    cleanBlock(pickSection([/问题处境/, /核心痛点/, /真实痛点/, /脱节问题/, /背景/, /处境/])),
  );
  const expectedOutcome = stripPlaceholderSentences(
    cleanBlock(pickSection([/期望结果/, /目标能力/, /目标产品能力/, /成功标准/, /验收/, /^目标/])),
  );
  const openQuestionsRaw = pickSection([/待确认项/, /未定项/, /待澄清/, /开放问题/]);
  const openQuestions = normalizeOpenQuestions(openQuestionsRaw);

  let bodyDisposition = '';
  let bodyReason = '';
  let bodyMergedInto = null;
  let bodyRemainingScope = [];

  const dispBlock = [
    pickSection([/处置安排/, /处置记录/, /承接与状态/]),
  ].filter(Boolean).join('\n');

  if (dispBlock) {
    for (const rawLine of dispBlock.split('\n')) {
      const ln = rawLine.trim().replace(/^[-*]\s+/, '');
      const kv = /^([A-Za-z0-9_]+)\s*[:：]\s*(.+)$/.exec(ln);
      if (!kv) continue;
      const key = kv[1].toLowerCase();
      const val = kv[2].trim();
      if (key === 'disposition' && VALID_REQUIREMENT_DISPOSITIONS.has(val)) {
        bodyDisposition = val;
      } else if (key === 'reason' || key === 'disposition_note' || key === 'dispositionnote') {
        bodyReason = val;
      } else if (key === 'merged_into' || key === 'mergedinto') {
        if (val && val !== 'null' && val !== '—') bodyMergedInto = val;
      } else if (key === 'remaining_scope' || key === 'remainingscope') {
        bodyRemainingScope = normalizeStringList(val);
      }
    }
  }

  return {
    rawQuote,
    problemContext,
    expectedOutcome,
    openQuestions,
    bodyDisposition,
    bodyReason,
    bodyMergedInto,
    bodyRemainingScope,
  };
}

export function parseRequirementMarkdown(relPath, rawText) {
  const sanitized = sanitizePublicText(rawText);
  const { frontmatter, body } = parseFrontmatterSafe(sanitized);
  const id = cleanString(frontmatter.id || basename(relPath, '.md'), 120);
  const brief = extractArtifactBrief({
    rawText: body,
    frontmatter,
    fallbackTitle: String(frontmatter.title || id),
    code: id,
    typeLabel: '需求条目',
    path: relPath,
  });
  const sec = extractSectionsFromBody(body);
  const fmDisposition = typeof frontmatter.disposition === 'string' && VALID_REQUIREMENT_DISPOSITIONS.has(frontmatter.disposition.trim())
    ? frontmatter.disposition.trim()
    : '';
  const fmMerged = typeof frontmatter.merged_into === 'string' && frontmatter.merged_into.trim()
    ? frontmatter.merged_into.trim()
    : null;
  const fmReason = cleanString(frontmatter.disposition_note || frontmatter.reason || '', 1000);
  const fmTargetKeys = [
    'features', 'related_features',
    'design_docs', 'related_designs', 'designs',
    'scenarios', 'related_scenarios',
    'stories', 'user_stories', 'related_user_stories',
    'decisions', 'related_decisions',
    'specs', 'related_specs',
    'e2e_tests', 'related_e2e_tests',
  ];
  const fmTargetSet = new Set();
  for (const fk of fmTargetKeys) {
    const rawVal = frontmatter[fk];
    if (!rawVal) continue;
    for (const tok of normalizeStringList(rawVal)) {
      const cleaned = String(tok || '').trim();
      if (cleaned) fmTargetSet.add(cleaned);
    }
  }

  return {
    uid: `requirement:${id}`,
    id,
    title: cleanInlinePlain(String(frontmatter.title || brief.title || id)),
    summary: cleanInlinePlain(String(frontmatter.summary || brief.summary || '')),
    rawQuote: sec.rawQuote || cleanString(frontmatter.raw_quote || frontmatter.source || '', 2000),
    problemContext: sec.problemContext,
    expectedOutcome: sec.expectedOutcome,
    openQuestions: sec.openQuestions,
    demandKind: cleanString(frontmatter.demand_kind || frontmatter.demandKind || 'business', 60) || 'business',
    status: cleanString(frontmatter.status || 'active', 40) || 'active',
    disposition: fmDisposition || sec.bodyDisposition || 'retained',
    dispositionNote: fmReason || sec.bodyReason || '',
    mergedInto: fmMerged || sec.bodyMergedInto || null,
    remainingScope: Array.isArray(frontmatter.remaining_scope)
      ? normalizeStringList(frontmatter.remaining_scope)
      : sec.bodyRemainingScope,
    frontmatterTargetRefs: [...fmTargetSet],
    sourcePath: relPath,
    date: cleanString(frontmatter.date || '', 30),
  };
}

const REVERSE_REQ_FM_KEYS = [
  'requirements',
  'related_requirements',
  'requirement',
  'req',
  'reqs',
  '关联需求',
  '上游需求',
  '来源需求',
];
const BODY_REQ_REF_LINE_RE = /^[-*>]?\s*(?:\*\*)?(?:关联需求|上游需求|来源需求|对应需求|requirements?|related_requirements?)(?:\*\*)?\s*[:：]\s*(.+)$/i;

export function extractReferencedReqIdsFromMarkdown(rawText, knownReqIdMap) {
  const matched = new Set();
  if (!rawText || !knownReqIdMap || knownReqIdMap.size === 0) return matched;
  const { frontmatter, body } = parseFrontmatterSafe(rawText);
  const addTokens = rawVal => {
    for (const tok of normalizeStringList(rawVal)) {
      const cleaned = String(tok || '').replace(/^`+|`+$/g, '').replace(/^requirement:/i, '').trim();
      const canonical = knownReqIdMap.get(cleaned.toUpperCase());
      if (canonical) matched.add(canonical);
    }
  };
  for (const fk of REVERSE_REQ_FM_KEYS) {
    if (frontmatter[fk]) addTokens(frontmatter[fk]);
  }
  const lines = String(body || '').replace(/\r\n/g, '\n').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const m = BODY_REQ_REF_LINE_RE.exec(trimmed);
    if (m) {
      const chunks = m[1].split(/[、,，;；|\s/()（）【】[\]`]+/).filter(Boolean);
      for (const ch of chunks) {
        const cleaned = ch.replace(/^requirement:/i, '').trim();
        const canonical = knownReqIdMap.get(cleaned.toUpperCase());
        if (canonical) matched.add(canonical);
      }
    }
    const annRe = /@requirement\s+([A-Za-z0-9._:-]+)/gi;
    let am;
    while ((am = annRe.exec(trimmed)) !== null) {
      const cleaned = String(am[1] || '').replace(/^requirement:/i, '').trim();
      const canonical = knownReqIdMap.get(cleaned.toUpperCase());
      if (canonical) matched.add(canonical);
    }
  }
  return matched;
}

export async function scanRepoRequirementMarkdownFiles(repoReal, draftFilesOverlayDir = null) {
  const scanOneRoot = async rootAbs => {
    const reqRootAbs = join(rootAbs, 'artifacts', 'requirements');
    let rootSt;
    try {
      rootSt = await lstat(reqRootAbs);
    } catch {
      return new Map();
    }
    if (rootSt.isSymbolicLink() || !rootSt.isDirectory()) return new Map();
    const reqRootReal = await realpath(reqRootAbs).catch(() => null);
    if (!reqRootReal || !isInsideBase(rootAbs, reqRootReal)) return new Map();

    const relFiles = [];
    const walk = async absDir => {
      let entries;
      try {
        entries = await readdir(absDir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const ent of entries) {
        if (ent.name.startsWith('.') || ent.isSymbolicLink()) continue;
        const full = join(absDir, ent.name);
        let st;
        try {
          st = await lstat(full);
        } catch {
          continue;
        }
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
          const subReal = await realpath(full).catch(() => null);
          if (subReal && isInsideBase(rootAbs, subReal)) await walk(subReal);
        } else if (st.isFile() && ent.name.toLowerCase().endsWith('.md')) {
          const fileReal = await realpath(full).catch(() => null);
          if (fileReal && isInsideBase(rootAbs, fileReal)) {
            relFiles.push(relative(rootAbs, fileReal).split('\\').join('/'));
          }
        }
      }
    };
    await walk(reqRootReal);
    relFiles.sort((a, b) => a.localeCompare(b));

    const outMap = new Map();
    for (const rel of relFiles) {
      try {
        const raw = await readFileContained(rootAbs, rel, { encoding: 'utf8' });
        outMap.set(rel, parseRequirementMarkdown(rel, raw));
      } catch {}
    }
    return outMap;
  };

  const mergedByRel = await scanOneRoot(repoReal);
  if (draftFilesOverlayDir) {
    const overlayReal = await realpath(resolve(String(draftFilesOverlayDir))).catch(() => null);
    if (overlayReal) {
      const overlayMap = await scanOneRoot(overlayReal);
      for (const [rel, parsed] of overlayMap.entries()) {
        mergedByRel.set(rel, { ...parsed, fromDraftOverlay: true });
      }
    }
  }
  return [...mergedByRel.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([, val]) => val);
}

function pickNonPlaceholderSummarySource(...candidates) {
  for (const cand of candidates) {
    const stripped = stripPlaceholderSentences(cand);
    const clean = cleanInlinePlain(stripped).replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    if (/^待补充(?:当前问题处境|可验收期望结果|问题处境|期望结果)?[。.]?$/.test(clean)) continue;
    return clean;
  }
  return '';
}

export function buildRequirementSummary({ rawQuote, problemContext, expectedOutcome, title }) {
  const base = pickNonPlaceholderSummarySource(expectedOutcome, problemContext, rawQuote, title);
  if (base.length <= SUMMARY_MAX_UTF16) return base;
  let end = SUMMARY_MAX_UTF16 - 1;
  const code = base.charCodeAt(end - 1);
  if (code >= 0xD800 && code <= 0xDBFF) end -= 1;
  return `${base.slice(0, end).replace(/[，、；：,\s]+$/, '')}…`;
}

export function renderRequirementMarkdown({
  id,
  title,
  summary,
  rawQuote = '',
  problemContext = '',
  expectedOutcome = '',
  openQuestions = [],
  demandKind = 'business',
  status = 'captured',
  disposition = 'retained',
  date = new Date().toISOString().slice(0, 10),
}) {
  const cleanSummary = stripPlaceholderSentences(summary);
  const fmObj = {
    id,
    title,
    summary: cleanSummary,
    status,
    date,
    demand_kind: demandKind,
    disposition,
  };
  const fmYaml = stringifyYaml(fmObj, { lineWidth: 0 }).trim();
  const quoteText = cleanString(rawQuote, 2000) || title;
  const quoteLines = quoteText.split(/\r?\n/).map(l => `> ${l}`).join('\n');
  const contextText = cleanString(stripPlaceholderSentences(problemContext), 4000);
  const outcomeText = cleanString(stripPlaceholderSentences(expectedOutcome), 4000);
  const questionsList = normalizeOpenQuestions(openQuestions);
  const questionsText = questionsList.length > 0
    ? questionsList.map(q => `- ${q}`).join('\n')
    : '- 暂无';

  const bodyLines = [
    '---',
    fmYaml,
    '---',
    '',
    `# ${id} ${title}`,
    '',
  ];
  if (!contextText && !outcomeText && cleanSummary && cleanSummary !== quoteText) {
    bodyLines.push(cleanSummary, '');
  }

  let secIdx = 0;
  const pushSection = (headingTitle, contentText) => {
    const num = ZH_SECTION_NUMS[secIdx] || String(secIdx + 1);
    secIdx += 1;
    bodyLines.push(`## ${num}、${headingTitle}`, '', contentText, '');
  };

  pushSection('用户原话', quoteLines);
  if (contextText) pushSection('问题处境', contextText);
  if (outcomeText) pushSection('期望结果', outcomeText);
  pushSection('待确认项', questionsText);
  pushSection('处置安排', `- disposition: ${disposition}`);

  return bodyLines.join('\n');
}

export function escapeRegExpLiteral(str) {
  return String(str ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 原位更新 Markdown frontmatter 字段与列表型关联边，并按需维护正文内 **关联字段**： 列表行。
 */
export function updateMarkdownFrontmatterFields(rawMd, {
  setFields = {},
  ensureListItems = {},
  ensureBodyRelations = {},
  removeListItems = {},
  removeBodyRelations = {},
} = {}) {
  const normalized = String(rawMd ?? '').replace(/\r\n/g, '\n');
  const { frontmatterRaw, body, hasFrontmatter } = stripYamlFrontmatter(normalized);

  let fmParsed = {};
  if (hasFrontmatter) {
    try {
      const p = parseYaml(frontmatterRaw);
      if (p && typeof p === 'object' && !Array.isArray(p)) fmParsed = { ...p };
    } catch {}
  }

  for (const [key, val] of Object.entries(setFields || {})) {
    if (!key) continue;
    if (val === undefined) {
      delete fmParsed[key];
    } else {
      fmParsed[key] = val;
    }
  }

  for (const [key, rawRemove] of Object.entries(removeListItems || {})) {
    if (!key || !Array.isArray(rawRemove) || rawRemove.length === 0) continue;
    const removeSet = new Set(rawRemove.map(x => String(x ?? '').trim()).filter(Boolean));
    if (removeSet.size === 0) continue;
    const prevVal = fmParsed[key];
    const prevList = Array.isArray(prevVal)
      ? prevVal.map(x => String(x ?? '').trim()).filter(Boolean)
      : (typeof prevVal === 'string' && prevVal.trim() ? [prevVal.trim()] : null);
    if (!prevList) continue;
    const filtered = prevList.filter(item => !removeSet.has(item));
    if (filtered.length > 0) fmParsed[key] = filtered;
    else if (key === 'depends_on') fmParsed[key] = [];
    else delete fmParsed[key];
  }

  for (const [key, rawItems] of Object.entries(ensureListItems || {})) {
    if (!key || !Array.isArray(rawItems) || rawItems.length === 0) continue;
    const prevVal = fmParsed[key];
    const list = Array.isArray(prevVal)
      ? prevVal.map(x => String(x ?? '').trim()).filter(Boolean)
      : (typeof prevVal === 'string' && prevVal.trim() ? [prevVal.trim()] : []);
    for (const rawItem of rawItems) {
      const item = String(rawItem ?? '').trim();
      if (item && !list.includes(item)) list.push(item);
    }
    fmParsed[key] = list;
  }

  const fmYaml = stringifyYaml(fmParsed, { lineWidth: 0 }).trim();
  const nextFmBlock = fmYaml ? `---\n${fmYaml}\n---\n` : '';
  let nextBody = body;

  for (const [fieldLabel, rawRemove] of Object.entries(removeBodyRelations || {})) {
    if (!fieldLabel || !Array.isArray(rawRemove) || rawRemove.length === 0) continue;
    const removeSet = new Set(rawRemove.map(x => String(x ?? '').trim()).filter(Boolean));
    if (removeSet.size === 0) continue;
    const labelRx = new RegExp(`(^\\*\\*${escapeRegExpLiteral(fieldLabel)}\\*\\*\\s*[：:]\\s*)([^\\n]*)$`, 'm');
    const matched = labelRx.exec(nextBody);
    if (matched) {
      const curTokens = matched[2]
        .split(/[,，、\s]+/)
        .map(s => s.trim())
        .filter(s => s && !removeSet.has(s));
      if (curTokens.length > 0) {
        nextBody = nextBody.replace(labelRx, `$1${curTokens.join(', ')}`);
      } else {
        const lineRx = new RegExp(`^\\*\\*${escapeRegExpLiteral(fieldLabel)}\\*\\*\\s*[：:][^\\n]*\\n?`, 'm');
        nextBody = nextBody.replace(lineRx, '');
      }
    }
  }

  for (const [fieldLabel, rawItems] of Object.entries(ensureBodyRelations || {})) {
    if (!fieldLabel || !Array.isArray(rawItems) || rawItems.length === 0) continue;
    const cleanItems = rawItems.map(x => String(x ?? '').trim()).filter(Boolean);
    if (cleanItems.length === 0) continue;
    const labelRx = new RegExp(`(^\\*\\*${escapeRegExpLiteral(fieldLabel)}\\*\\*\\s*[：:]\\s*)([^\\n]*)$`, 'm');
    const matched = labelRx.exec(nextBody);
    if (matched) {
      const curTokens = matched[2]
        .split(/[,，、\s]+/)
        .map(s => s.trim())
        .filter(Boolean);
      for (const item of cleanItems) {
        if (!curTokens.includes(item)) curTokens.push(item);
      }
      nextBody = nextBody.replace(labelRx, `$1${curTokens.join(', ')}`);
    } else {
      const headingMatch = /^(##?\s+[^\n]+)\n+/m.exec(nextBody);
      const relationLine = `**${fieldLabel}**：${cleanItems.join(', ')}\n`;
      if (headingMatch) {
        const insertAt = headingMatch.index + headingMatch[0].length;
        nextBody = `${nextBody.slice(0, insertAt)}${relationLine}\n${nextBody.slice(insertAt)}`;
      } else {
        nextBody = `\n${relationLine}\n${nextBody.replace(/^\n+/, '')}`;
      }
    }
  }

  return `${nextFmBlock}${nextBody.replace(/^\n+/, '\n')}`;
}

export function updateMarkdownStatusPreservingOriginal(rawMd, { status }) {
  return updateMarkdownFrontmatterFields(rawMd, { setFields: { status } });
}

export function updateMarkdownDispositionPreservingOriginal(rawMd, {
  disposition,
  reason,
  mergedInto,
  remainingScope,
  nowIso,
}) {
  const normalized = String(rawMd ?? '').replace(/\r\n/g, '\n');
  const { frontmatterRaw, body, hasFrontmatter } = stripYamlFrontmatter(normalized);

  let nextFmBlock = '';
  if (hasFrontmatter) {
    let fmParsed = {};
    try {
      const p = parseYaml(frontmatterRaw);
      if (p && typeof p === 'object' && !Array.isArray(p)) fmParsed = { ...p };
    } catch {}
    fmParsed.disposition = disposition;
    if (disposition === 'merged' && mergedInto) {
      fmParsed.merged_into = mergedInto;
    } else {
      delete fmParsed.merged_into;
    }
    const fmYaml = stringifyYaml(fmParsed, { lineWidth: 0 }).trim();
    nextFmBlock = `---\n${fmYaml}\n---\n`;
  } else {
    nextFmBlock = `---\ndisposition: ${disposition}\n---\n\n`;
  }

  let nextBody = body;
  // 若存在处置安排小节，仅在当前段落内更新 - disposition: 行（不跨入后续章节）
  if (/^##\s+(?:[一二三四五六七八九十]+、)?处置安排/m.test(nextBody)) {
    nextBody = nextBody.replace(
      /(^##\s+(?:[一二三四五六七八九十]+、)?处置安排(?:(?!\n##\s+)[\s\S])*?\n-\s+disposition\s*:\s*)([^\n]*)/m,
      `$1${disposition}`,
    );
  }

  const recordLines = [
    '## 处置记录',
    '',
    `- disposition: ${disposition}`,
    ...(reason ? [`- reason: ${reason}`] : []),
    ...(disposition === 'merged' && mergedInto ? [`- merged_into: ${mergedInto}`] : []),
    ...(remainingScope.length > 0 ? [`- remaining_scope: ${remainingScope.join('、')}`] : []),
    `- updated_at: ${nowIso}`,
  ];
  const recordSection = recordLines.join('\n');

  const existingRecIdx = nextBody.search(/^##\s+处置记录\s*$/m);
  if (existingRecIdx >= 0) {
    const afterHeading = nextBody.slice(existingRecIdx);
    const nextSecRel = afterHeading.slice(1).search(/^##\s+/m);
    const prevRecBlock = nextSecRel >= 0 ? afterHeading.slice(0, nextSecRel + 1) : afterHeading;
    const prevHistory = prevRecBlock
      .split('\n')
      .filter(l => /^-\s+\d{4}-\d{2}-\d{2}T/.test(l.trim()));
    const historyLine = `- ${nowIso} [${disposition}] ${reason || '状态更新'}${disposition === 'merged' && mergedInto ? ` -> ${mergedInto}` : ''}`;
    const combinedSection = `${recordSection}\n${[...prevHistory, historyLine].join('\n')}`;
    nextBody = nextSecRel >= 0
      ? `${nextBody.slice(0, existingRecIdx)}${combinedSection}\n\n${afterHeading.slice(nextSecRel + 1)}`
      : `${nextBody.slice(0, existingRecIdx)}${combinedSection}\n`;
  } else {
    const historyLine = `- ${nowIso} [${disposition}] ${reason || '状态更新'}${disposition === 'merged' && mergedInto ? ` -> ${mergedInto}` : ''}`;
    nextBody = `${nextBody.replace(/\s+$/, '')}\n\n${recordSection}\n${historyLine}\n`;
  }

  return `${nextFmBlock}${nextBody.replace(/^\n+/, '\n')}`;
}
