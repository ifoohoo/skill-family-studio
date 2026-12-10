// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027
// SOP 逆推候选生成、语义摘要、预览模型构建与用户内联修订重编译。

import {
  extractBusinessRolesFromText,
  stripInlineMarkdownForCandidate,
  validateAndCleanRolePhrase,
} from './sop-roles.mjs';

export function buildFallbackSopCandidates({ sourceText, sourceLabel, origId, reqId, sourceDocuments = [] }) {
  const lines = String(sourceText ?? '').split(/\r?\n/);
  const docCount = Array.isArray(sourceDocuments) ? sourceDocuments.length : 0;
  const firstHeading = stripInlineMarkdownForCandidate(
    lines.find(l => /^#\s+/.test(l))?.replace(/^#\s+/, '').trim()
    || lines.find(l => l.trim().length > 0 && !l.trim().startsWith('<!--'))?.trim().slice(0, 48)
    || '由对话或草稿提取的业务需求',
  );
  const heading = docCount > 1
    ? `${sourceDocuments[0]?.title || firstHeading} 等 ${docCount} 份文档聚合需求`
    : firstHeading;
  const steps = lines
    .map((line, i) => ({ line: i + 1, m: /^\s*(?:\d+[.)]|[-*+])\s+(.+)$/.exec(line) }))
    .filter(x => x.m && x.m[1].trim())
    .map(x => ({ line: x.line, text: stripInlineMarkdownForCandidate(x.m[1].trim()) }))
    .filter(x => x.text.length > 0);
  const firstProseGoal = lines
    .map(l => stripInlineMarkdownForCandidate(l.trim()))
    .find(l => l.length >= 10 && !l.startsWith('#') && !l.startsWith('---') && !l.startsWith('<!--') && !/^(?:id|status|schemaVersion)\s*:/i.test(l))
    || '';
  const detectedRoles = extractBusinessRolesFromText(sourceText);
  const roleText = detectedRoles.length > 0 ? detectedRoles.join('、') : '待补充角色';
  const hasValidRole = roleText !== '待补充角色';
  const valueLine = lines.find(l => /以便[^。；\n]{2,64}/.test(l));
  const valueText = valueLine
    ? stripInlineMarkdownForCandidate(/以便[^。；\n]{2,64}/.exec(valueLine)[0])
    : '待确认业务价值（需与需求提出方确认预期收益）';
  const prohibited = lines
    .map((line, i) => ({ line: i + 1, text: stripInlineMarkdownForCandidate(line.trim()) }))
    .filter(x => /(不得|禁止|严禁|绝不|不支持|不可)/.test(x.text));

  const actionText = steps.length > 0
    ? `按草稿梳理的核心工序完成操作：${steps.slice(0, 5).map(s => s.text).join('；')}`
    : `围绕「${heading}」完成核心业务操作`;

  const scopeBullets = [];
  if (firstProseGoal) {
    scopeBullets.push(`- 业务目标：${firstProseGoal.slice(0, 140)}`);
  }
  if (steps.length > 0) {
    scopeBullets.push(`- 核心流程要点：${steps.slice(0, 3).map(s => s.text).join('；')}`);
  }
  if (scopeBullets.length === 0) {
    scopeBullets.push(`- 业务主题：围绕「${heading}」整理可执行规则与验收口径（依据文档：${sourceLabel}）。`);
  }

  const reqMd = [
    '---',
    `id: ${reqId}`,
    `title: ${heading}（候选需求）`,
    'status: proposed',
    'related_features: []',
    'related_scenarios: [S-CAND-01]',
    `story_sources: [${origId}]`,
    '---',
    '',
    `# ${reqId}: ${heading}（候选需求）`,
    '',
    '## 业务背景与目标范围',
    '',
    ...scopeBullets,
    '',
    '## 已知约束与不做边界',
    '',
    ...(prohibited.length > 0
      ? prohibited.map(p => `- [SRC-01 L${p.line}][prohibited] ${p.text}`)
      : ['- 原文未出现显式禁止边界，待人工确认是否需要补充限制。']),
    '',
    '## 待确认事项',
    '',
    ...(hasValidRole ? [] : ['- OPEN-CAND-01：草稿未显式写明执行角色，请业务负责人确认。']),
    ...(valueLine ? [] : ['- OPEN-CAND-02：草稿未写明预期收益口径，请需求提出方确认。']),
    '',
  ].join('\n');

  const storySource = {
    schemaVersion: 1,
    kind: 'user-story.source',
    id: origId,
    revision: 'cand-r1',
    title: `${heading}（候选需求）`,
    sources: [{ id: 'SRC-01', location: sourceLabel, revision: 'fallback', scope: `共 ${lines.length} 行` }],
    stories: [{
      id: 'US-CAND-01',
      title: `${heading}（候选故事）`,
      role: { id: 'ROLE-CAND-01', text: roleText },
      action: { id: 'ACTION-CAND-01', text: actionText },
      value: { id: 'VALUE-CAND-01', text: valueText },
      rules: prohibited.map((p, idx) => ({ id: `RULE-CAND-${String(idx + 1).padStart(2, '0')}`, text: p.text })),
    }],
    openQuestions: [
      ...(!hasValidRole ? [{ id: 'OPEN-CAND-01', text: '草稿未显式写明执行角色' }] : []),
      ...(!valueLine ? [{ id: 'OPEN-CAND-02', text: '草稿未写明业务价值目标' }] : []),
    ],
  };

  const scenMd = [
    '---',
    `title: ${heading} 候选验收场景`,
    'status: proposed',
    '---',
    '',
    `# ${heading} 候选验收场景`,
    '',
    '## S-CAND-01: 按原始草稿核心步骤执行并守住已声明边界',
    '',
    '### 前提条件',
    '',
    `已备齐输入材料 \`${sourceLabel}\`，并完成待确认前提复核。`,
    '',
    '### 触发动作',
    '',
    steps.length > 0 ? `执行核心步骤：${steps.slice(0, 3).map(s => s.text).join('；')}。` : `触发「${heading}」核心操作。`,
    '',
    '### 预期结果',
    '',
    '1. 完成预期输出并保留原始草稿出处追踪；未声明的假设维持待确认状态。',
    ...(prohibited[0] ? [`2. 严格遵守原文禁止边界：${prohibited[0].text}`] : []),
    '',
  ].join('\n');

  return {
    'reverse-scan.json': JSON.stringify({
      schemaVersion: 1,
      kind: 'user-story.reverse-scan',
      storyOriginalId: origId,
      requirementId: reqId,
      summary: { sourceCount: 1, stepCount: steps.length, prohibitedCount: prohibited.length },
    }, null, 2) + '\n',
    'requirements.candidate.md': reqMd,
    'story-source.candidate.json': JSON.stringify(storySource, null, 2) + '\n',
    'scenarios.candidate.md': scenMd,
  };
}

export function summarizeReverseArtifacts({ reqMd, storyJsonRaw, scenMd, reverseScanRaw, validation, sourceText = '', sourceDocuments = [] }) {
  let storySource = null;
  let reverseScan = null;
  try { storySource = JSON.parse(storyJsonRaw); } catch {}
  try { reverseScan = JSON.parse(reverseScanRaw); } catch {}
  const stories = Array.isArray(storySource?.stories) ? storySource.stories : [];
  const stepCount = Number(reverseScan?.summary?.stepCount ?? 0);
  const fallbackRoles = extractBusinessRolesFromText(sourceText);
  const fallbackRoleText = fallbackRoles.length > 0 ? fallbackRoles.join('、') : '';
  const sanitizeStoryValue = rawVal => {
    const text = stripInlineMarkdownForCandidate(rawVal);
    if (stepCount === 0 && /原始草稿主要记录操作步骤/.test(text)) {
      return '待确认业务价值（当前文档未提取到明确的操作步骤与预期业务收益，请确认是否选错文档或在对话中补充目标收益）。';
    }
    return text;
  };
  const mappedStories = stories.map(s => {
    const cleanedRole = validateAndCleanRolePhrase(s.role?.text || String(s.role || ''));
    return {
      id: s.id || 'US-CAND-01',
      title: stripInlineMarkdownForCandidate(s.title || ''),
      role: cleanedRole === '待补充角色' && fallbackRoleText ? fallbackRoleText : cleanedRole,
      action: stripInlineMarkdownForCandidate(s.action?.text || String(s.action || '')),
      value: sanitizeStoryValue(s.value?.text || String(s.value || '')),
      acceptanceCriteria: (s.rules || []).map(r => stripInlineMarkdownForCandidate(r.text || String(r))).filter(Boolean),
    };
  });
  const docCount = Array.isArray(sourceDocuments) ? sourceDocuments.length : 0;
  const baseTitle = stripInlineMarkdownForCandidate(storySource?.title || reverseScan?.requirementId || '需求提取候选');
  const displayTitle = docCount > 1 && !baseTitle.includes(`${docCount} 份`)
    ? `${sourceDocuments[0]?.title || baseTitle} 等 ${docCount} 份文档聚合需求`
    : baseTitle;
  const openQuestions = (storySource?.openQuestions || [])
    .map(q => stripInlineMarkdownForCandidate(q.text || String(q)))
    .filter(q => Boolean(q) && !(fallbackRoleText && /未显式写明执行角色|未明确指定业务角色/.test(q)));
  return {
    title: displayTitle,
    sourceDocuments,
    requirementMarkdown: reqMd,
    storySource,
    userStories: mappedStories,
    scenariosMarkdown: scenMd,
    openQuestions,
    summary: reverseScan?.summary || {},
    validation: validation || { ok: true, errors: [] },
  };
}

const META_PROMPT_NOISE_RE = /(?:未在原文明确提及的限制保持待确认状态|不升级为禁止规则|保留原始草稿出处追踪|未声明的假设维持待确认状态|严禁把[^。]*脑补为|由系统自动提取|仅作候选参考不自动覆盖)/;

function cleanBusinessCandidateSentence(raw) {
  let s = stripInlineMarkdownForCandidate(raw)
    .replace(/\[SRC-\d+[^\]]*\]\s*/gi, '')
    .replace(/\[prohibited\]\s*/gi, '')
    .replace(/[,，]\s*SHA-256\s*[:：]\s*[0-9a-f]{8,}/gi, '')
    .replace(/\bSHA-256\s*[:：]\s*[0-9a-f]{8,}/gi, '')
    .replace(/[（(][^）)]*(?:[0-9a-f]{10,}|L\d+(?:\s*[-~]\s*L?\d+)?)[^）)]*[）)]/gi, '')
    .replace(/\b[0-9a-f]{12,64}\b/gi, '')
    .replace(/\bL\d+\s*[-~]\s*L?\d+\b/gi, '')
    .replace(/\bSRC-\d+\b\s*/gi, '')
    .replace(/\b(?:ORIG-CAND|REQ-CAND|US-CAND|S-CAND)-[A-Za-z0-9_-]+\s*[:：|-]?\s*/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[，,；;：:]+|[，,；;：:]+$/g, '')
    .trim();
  if (!s || META_PROMPT_NOISE_RE.test(s) || /\.md$/i.test(s)) return '';
  return s;
}

export function extractSingleDocumentSemantics(rawMarkdown, docMeta = {}) {
  const lines = String(rawMarkdown ?? '').replace(/\r\n/g, '\n').split('\n');
  const firstH1 = lines.find(l => /^#\s+/.test(l))?.replace(/^#\s+/, '').trim() || '';
  const fallbackTitle = String(docMeta.title || docMeta.path || '业务草稿')
    .split('/').pop()
    .replace(/\.[^.]+$/, '');
  const title = stripInlineMarkdownForCandidate(firstH1 || fallbackTitle) || '业务草稿';
  const roles = extractBusinessRolesFromText(rawMarkdown);

  const steps = [];
  const prohibited = [];
  const goals = [];
  const seen = new Set();
  const pushUnique = (arr, raw) => {
    const cleaned = cleanBusinessCandidateSentence(raw);
    if (!cleaned || cleaned.length < 4 || seen.has(cleaned)) return;
    seen.add(cleaned);
    arr.push(cleaned);
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('<!--') || /^---+$/.test(trimmed) || /^```/.test(trimmed)) continue;
    if (/^#{1,6}\s+/.test(trimmed)) continue;
    if (/^(?:id|status|schemaVersion|title|related_features|related_scenarios|story_sources)\s*:/i.test(trimmed)) continue;
    const bulletMatch = /^(?:\d+[.)、]|[-*+])\s+(.+)$/.exec(trimmed);
    const candidate = bulletMatch ? bulletMatch[1].trim() : trimmed;
    if (/(不得|禁止|严禁|绝不|不可|不允许)/.test(candidate)) {
      pushUnique(prohibited, candidate);
    }
    if (bulletMatch) {
      pushUnique(steps, candidate);
    } else if (candidate.length >= 10 && !/^(?:本制度|本文档|本规范)?适用于/.test(candidate)) {
      pushUnique(goals, candidate);
    }
  }

  return {
    path: docMeta.path || '',
    title,
    roles,
    goals: goals.slice(0, 3),
    steps: steps.slice(0, 8),
    prohibited: prohibited.slice(0, 6),
  };
}

export function buildBusinessPreviewModel({ docSemantics = [], displayTitle = '候选需求草稿', fallbackRoles = [], rawStories = [] }) {
  const reqSections = [];
  const allSteps = [];
  const allProhibited = [];
  const allRoles = [...new Set(fallbackRoles)];

  if (docSemantics.length > 1) {
    for (const docItem of docSemantics) {
      for (const r of docItem.roles || []) if (!allRoles.includes(r)) allRoles.push(r);
      const items = [];
      if (docItem.goals[0]) items.push(`业务要点：${docItem.goals[0]}`);
      for (const st of docItem.steps.slice(0, 4)) {
        items.push(st);
        allSteps.push({ docTitle: docItem.title, text: st });
      }
      for (const pr of docItem.prohibited.slice(0, 2)) {
        if (!items.includes(pr)) items.push(`约束红线：${pr}`);
        allProhibited.push({ docTitle: docItem.title, text: pr });
      }
      if (items.length > 0) {
        reqSections.push({ title: docItem.title, sourcePath: docItem.path, items });
      }
    }
  } else if (docSemantics.length === 1) {
    const d0 = docSemantics[0];
    for (const r of d0.roles || []) if (!allRoles.includes(r)) allRoles.push(r);
    const mainItems = [];
    if (d0.goals[0]) mainItems.push(`业务目标：${d0.goals[0]}`);
    for (const st of d0.steps.slice(0, 6)) {
      mainItems.push(st);
      allSteps.push({ docTitle: d0.title, text: st });
    }
    if (mainItems.length > 0) {
      reqSections.push({ title: d0.title, sourcePath: d0.path, items: mainItems });
    }
    if (d0.prohibited.length > 0) {
      reqSections.push({ title: '已知禁止边界与红线', sourcePath: d0.path, items: d0.prohibited });
      for (const pr of d0.prohibited) allProhibited.push({ docTitle: d0.title, text: pr });
    }
  }

  if (reqSections.length === 0) {
    reqSections.push({ title: displayTitle, sourcePath: '', items: [`围绕「${displayTitle}」整理可执行业务规则与核验口径`] });
  }

  const joinClauses = list => list
    .map(x => String(x || '').replace(/[。；;]+$/g, '').trim())
    .filter(Boolean)
    .join('；');

  const userStories = [];
  if (docSemantics.length > 1) {
    for (const [idx, docItem] of docSemantics.entries()) {
      const roleStr = docItem.roles.length > 0
        ? docItem.roles.join('、')
        : '待补充角色';
      const actionStr = docItem.steps.length > 0
        ? joinClauses(docItem.steps.slice(0, 3))
        : (docItem.goals[0] || `按「${docItem.title}」执行关键业务操作`);
      const valueStr = docItem.goals[0]
        ? `保障「${docItem.title}」要求稳定落地`
        : '待确认业务价值（需与业务负责人确认预期收益）';
      userStories.push({
        id: `US-CAND-${String(idx + 1).padStart(2, '0')}`,
        title: docItem.title,
        role: roleStr,
        action: actionStr,
        value: valueStr,
        acceptanceCriteria: docItem.prohibited.slice(0, 3),
      });
    }
  } else if (rawStories.length > 0) {
    for (const [idx, st] of rawStories.entries()) {
      const cleanRole = validateAndCleanRolePhrase(st.role?.text || st.role || '');
      const cleanAction = cleanBusinessCandidateSentence(st.action?.text || st.action || '') || `按「${displayTitle}」执行核心业务流程`;
      const cleanValue = cleanBusinessCandidateSentence(st.value?.text || st.value || '') || '待确认业务价值（需与业务负责人确认预期收益）';
      const rules = (st.rules || st.acceptanceCriteria || [])
        .map(r => cleanBusinessCandidateSentence(r?.text || r))
        .filter(Boolean);
      userStories.push({
        id: st.id || `US-CAND-${String(idx + 1).padStart(2, '0')}`,
        title: cleanBusinessCandidateSentence(st.title || '') || displayTitle,
        role: cleanRole === '待补充角色' && allRoles.length > 0 ? allRoles.join('、') : cleanRole,
        action: cleanAction,
        value: cleanValue,
        acceptanceCriteria: rules,
      });
    }
  }

  const scenSections = [];
  if (docSemantics.length > 1) {
    for (const docItem of docSemantics) {
      const items = [];
      const docRole = docItem.roles[0] || '相关业务负责人';
      items.push(`前提条件：${docRole}已备齐「${docItem.title}」对应的现场材料与监控数据`);
      if (docItem.steps.length > 0) {
        items.push(`触发动作：${joinClauses(docItem.steps.slice(0, 2))}`);
      } else {
        items.push(`触发动作：按「${docItem.title}」执行日常核查与异常处置`);
      }
      if (docItem.prohibited.length > 0) {
        items.push(`预期结果：严格执行并核验制度要求（${String(docItem.prohibited[0]).replace(/[。；;]+$/g, '')}），并留存完整可追溯记录`);
      } else {
        items.push(`预期结果：按「${docItem.title}」步骤完成核验并留存可复核处置记录`);
      }
      scenSections.push({ title: `${docItem.title} 验收场景`, sourceTitle: docItem.title, items });
    }
  } else {
    const items = [];
    const role0 = allRoles[0] || '相关业务负责人';
    items.push(`前提条件：${role0}已备齐「${displayTitle}」所需业务资料`);
    items.push(`触发动作：${allSteps.length > 0 ? joinClauses(allSteps.slice(0, 3).map(s => s.text)) : `执行「${displayTitle}」核心流程`}`);
    items.push(`预期结果：${allProhibited[0] ? `严格遵守红线要求（${String(allProhibited[0].text).replace(/[。；;]+$/g, '')}），正常流程输出完整可复核结论` : '输出完整可复核的业务结论与记录'}`);
    scenSections.push({ title: `${displayTitle} 核心验收场景`, sourceTitle: displayTitle, items });
  }

  return { reqSections, userStories, scenSections };
}

export function applyPreviewEditsAndRebuildFiles({
  previewModel,
  candidateEdits = null,
  excludedKeys = null,
  safeOrig,
  safeReq,
  displayTitle,
  sourceDocuments = [],
  baseFiles = {},
}) {
  const edits = candidateEdits && typeof candidateEdits === 'object' ? candidateEdits : {};
  const excludedSet = new Set(Array.isArray(excludedKeys) ? excludedKeys.map(String) : []);
  let appliedEditCount = 0;
  let excludedCount = 0;

  const resolveItem = (key, defaultText) => {
    if (excludedSet.has(key)) {
      excludedCount += 1;
      return null;
    }
    if (Object.hasOwn(edits, key)) {
      const next = String(edits[key] ?? '').trim();
      if (next !== String(defaultText ?? '').trim()) appliedEditCount += 1;
      return next || null;
    }
    return defaultText;
  };

  const finalReqSections = [];
  for (const [secIdx, sec] of (previewModel.reqSections || []).entries()) {
    const items = [];
    for (const [itemIdx, item] of (sec.items || []).entries()) {
      const v = resolveItem(`req:${secIdx}:${itemIdx}`, item);
      if (v) items.push(v);
    }
    if (items.length > 0) finalReqSections.push({ ...sec, items });
  }

  const finalStories = [];
  for (const [usIdx, us] of (previewModel.userStories || []).entries()) {
    const stripPrefix = (val, prefix) => (val ? val.replace(new RegExp(`^${prefix}\\s*[:：]\\s*`), '').trim() : '');
    const roleRaw = resolveItem(`us:${usIdx}:role`, `角色：${us.role}`);
    const actionRaw = resolveItem(`us:${usIdx}:action`, `行动：${us.action}`);
    const valueRaw = resolveItem(`us:${usIdx}:value`, `价值：${us.value}`);
    const acs = [];
    for (const [acIdx, ac] of (us.acceptanceCriteria || []).entries()) {
      const rVal = resolveItem(`us:${usIdx}:ac:${acIdx}`, `规则：${ac}`);
      if (rVal) acs.push(stripPrefix(rVal, '规则'));
    }
    if (!roleRaw && !actionRaw && !valueRaw && acs.length === 0) continue;
    finalStories.push({
      ...us,
      role: stripPrefix(roleRaw, '角色') || '待补充角色',
      action: stripPrefix(actionRaw, '行动') || us.action,
      value: stripPrefix(valueRaw, '价值') || us.value,
      acceptanceCriteria: acs,
    });
  }

  const finalScenSections = [];
  for (const [secIdx, sec] of (previewModel.scenSections || []).entries()) {
    const items = [];
    for (const [itemIdx, item] of (sec.items || []).entries()) {
      const v = resolveItem(`scen:${secIdx}:${itemIdx}`, item);
      if (v) items.push(v);
    }
    if (items.length > 0) finalScenSections.push({ ...sec, items });
  }

  const reqMdLines = [
    '---',
    `id: ${safeReq}`,
    `title: ${displayTitle}`,
    'status: proposed',
    'related_features: []',
    `related_scenarios: [${finalScenSections.map((_, i) => `S-CAND-${String(i + 1).padStart(2, '0')}`).join(', ') || 'S-CAND-01'}]`,
    `story_sources: [${safeOrig.startsWith('ORIG-') ? safeOrig : `ORIG-${safeOrig}`}]`,
    '---',
    '',
    `# ${safeReq}: ${displayTitle}`,
    '',
  ];
  for (const sec of finalReqSections) {
    reqMdLines.push(`## ${sec.title}`, '');
    for (const it of sec.items) reqMdLines.push(`- ${it}`);
    reqMdLines.push('');
  }

  const storySourceObj = {
    schemaVersion: 1,
    kind: 'user-story.source',
    id: safeOrig.startsWith('ORIG-') ? safeOrig : `ORIG-${safeOrig}`,
    revision: 'cand-r1',
    title: displayTitle,
    sources: sourceDocuments.map((d, idx) => ({
      id: `SRC-${String(idx + 1).padStart(2, '0')}`,
      location: d.path || d.title,
      title: d.title,
    })),
    stories: finalStories.map((st, idx) => ({
      id: st.id || `US-CAND-${String(idx + 1).padStart(2, '0')}`,
      title: st.title,
      role: { id: `ROLE-CAND-${String(idx + 1).padStart(2, '0')}`, text: st.role },
      action: { id: `ACTION-CAND-${String(idx + 1).padStart(2, '0')}`, text: st.action },
      value: { id: `VALUE-CAND-${String(idx + 1).padStart(2, '0')}`, text: st.value },
      rules: st.acceptanceCriteria.map((r, rIdx) => ({ id: `RULE-CAND-${String(idx + 1).padStart(2, '0')}-${String(rIdx + 1).padStart(2, '0')}`, text: r })),
    })),
    openQuestions: finalStories.some(s => /待补充|待确认/.test(`${s.role} ${s.value}`))
      ? [{ id: 'OPEN-CAND-01', text: '部分条目涉及角色或业务收益口径尚未明确，请在后续方案确认中补齐。' }]
      : [],
  };

  const scenMdLines = [
    '---',
    `title: ${displayTitle} 验收核对场景`,
    'status: proposed',
    '---',
    '',
    `# ${displayTitle} 验收核对场景`,
    '',
  ];
  for (const [idx, sec] of finalScenSections.entries()) {
    scenMdLines.push(`## S-CAND-${String(idx + 1).padStart(2, '0')}: ${sec.title}`, '');
    for (const it of sec.items) scenMdLines.push(`- ${it}`);
    scenMdLines.push('');
  }

  let reverseScanObj = {};
  try { reverseScanObj = JSON.parse(baseFiles['reverse-scan.json'] || '{}'); } catch {}
  reverseScanObj.appliedEditCount = appliedEditCount;
  reverseScanObj.excludedCount = excludedCount;

  return {
    appliedEditCount,
    excludedCount,
    previewModel: {
      reqSections: finalReqSections,
      userStories: finalStories,
      scenSections: finalScenSections,
    },
    files: {
      ...baseFiles,
      'reverse-scan.json': `${JSON.stringify(reverseScanObj, null, 2)}\n`,
      'requirements.candidate.md': `${reqMdLines.join('\n').trim()}\n`,
      'story-source.candidate.json': `${JSON.stringify(storySourceObj, null, 2)}\n`,
      'scenarios.candidate.md': `${scenMdLines.join('\n').trim()}\n`,
    },
  };
}
