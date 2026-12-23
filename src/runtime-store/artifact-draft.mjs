// @requirement REQ-STUDIO-026
// @feature STU027
// @scenario S-032
// 阶段①构想讨论 ```studio-artifact-draft JSON 草案解析与边界校验（永不自动写盘，仅供人机确认落盘）

function cleanString(value, maxLen = 400) {
  const s = String(value ?? '').trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

const ARTIFACT_DRAFT_FENCE_RE = /```studio-artifact-draft[ \t]*\r?\n([\s\S]*?)```/gi;
const MAX_DRAFT_CONTENT_CHARS = 120000;
const VALID_DRAFT_ACTIONS = new Set(['create', 'update', 'deprecate']);
const VALID_PATCH_MODES = new Set(['append_section', 'replace_body', 'merge_fields']);
const VALID_DRAFT_TYPES = new Set([
  'requirement',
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
]);

function normalizeLinksObj(rawLinks) {
  if (!rawLinks || typeof rawLinks !== 'object' || Array.isArray(rawLinks)) return {};
  const normArr = val => (Array.isArray(val) ? val : (typeof val === 'string' && val.trim() ? val.split(/[\r\n,;，；]+/) : []))
    .map(v => cleanString(v, 120))
    .filter(Boolean)
    .slice(0, 16);
  const out = {};
  const reqs = normArr(rawLinks.requirements ?? rawLinks.parentRequirement ?? rawLinks.parent_requirement);
  const stories = normArr(rawLinks.stories ?? rawLinks.userStories ?? rawLinks.related_stories);
  const features = normArr(rawLinks.features ?? rawLinks.related_features);
  const scenarios = normArr(rawLinks.scenarios ?? rawLinks.related_scenarios);
  const decisions = normArr(rawLinks.decisions ?? rawLinks.related_decisions);
  const designDocs = normArr(rawLinks.designDocs ?? rawLinks.design_docs ?? rawLinks.related_design_docs);
  const cliContracts = normArr(rawLinks.cliContracts ?? rawLinks.cli_contracts ?? rawLinks.related_cli_contracts);
  const dataContracts = normArr(rawLinks.dataContracts ?? rawLinks.data_contracts ?? rawLinks.related_data_contracts);
  const skills = normArr(rawLinks.skills ?? rawLinks.agentSkills ?? rawLinks.related_skills);
  const testPlans = normArr(rawLinks.testPlans ?? rawLinks.related_tests ?? rawLinks.related_test_plans);
  const specs = normArr(rawLinks.specs ?? rawLinks.carried_into);
  if (reqs.length > 0) out.requirements = reqs;
  if (stories.length > 0) out.stories = stories;
  if (features.length > 0) out.features = features;
  if (scenarios.length > 0) out.scenarios = scenarios;
  if (decisions.length > 0) out.decisions = decisions;
  if (designDocs.length > 0) out.designDocs = designDocs;
  if (cliContracts.length > 0) out.cliContracts = cliContracts;
  if (dataContracts.length > 0) out.dataContracts = dataContracts;
  if (skills.length > 0) out.skills = skills;
  if (testPlans.length > 0) out.testPlans = testPlans;
  if (specs.length > 0) out.specs = specs;
  return out;
}

/**
 * 提取并归一化助手回复末尾最后一个 ```studio-artifact-draft JSON 围栏。
 * 解析失败时返回 { ok: false, draft: null }，不抛异常、不污染普通文本回复。
 */
export function parseArtifactDraftBlock(text) {
  const raw = String(text ?? '');
  if (!raw.trim()) {
    return { ok: false, reason: 'empty_text', draft: null };
  }
  const matches = [];
  ARTIFACT_DRAFT_FENCE_RE.lastIndex = 0;
  let m;
  while ((m = ARTIFACT_DRAFT_FENCE_RE.exec(raw)) !== null) {
    matches.push(m[1]);
  }
  if (matches.length === 0) {
    return { ok: false, reason: 'no_draft_fence', draft: null };
  }
  let parsed;
  try {
    parsed = JSON.parse(String(matches[matches.length - 1] ?? '').trim());
  } catch {
    return { ok: false, reason: 'invalid_json', draft: null };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'not_an_object', draft: null };
  }
  const rawList = Array.isArray(parsed.artifacts) ? parsed.artifacts : [];
  const artifacts = [];
  for (let i = 0; i < rawList.length && artifacts.length < 20; i += 1) {
    const item = rawList[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rawContentVal = item.content !== undefined && item.content !== null && String(item.content) !== ''
      ? item.content
      : item.body;
    const rawContent = rawContentVal !== undefined && rawContentVal !== null ? String(rawContentVal) : '';
    if (rawContent.length > MAX_DRAFT_CONTENT_CHARS) {
      return {
        ok: false,
        reason: 'content_too_long',
        error: '单篇制品正文超过 120000 字符上限，已拒绝静默截断。',
        draft: null,
      };
    }

    const rawAction = cleanString(item.action, 40).toLowerCase();
    if (rawAction && !VALID_DRAFT_ACTIONS.has(rawAction)) continue;
    const action = rawAction || 'create';

    const targetRef = cleanString(
      item.targetRef ?? item.target ?? item.targetId ?? item.targetUid,
      200,
    );
    const expectedTargetSha256 = cleanString(item.expectedTargetSha256, 128);
    let changeSummary = cleanString(item.changeSummary, 1000);
    const rawPatchMode = cleanString(item.patchMode, 40);
    const lowerPatchMode = rawPatchMode.toLowerCase();
    const patchMode = VALID_PATCH_MODES.has(lowerPatchMode) ? lowerPatchMode : rawPatchMode;

    const rawType = cleanString(item.type, 40).toLowerCase();
    const title = cleanString(item.title, 300);
    let type = '';
    if (action === 'create') {
      type = VALID_DRAFT_TYPES.has(rawType) ? rawType : 'requirement';
      if (!title) continue;
    } else {
      if (!targetRef) continue;
      if (rawType && VALID_DRAFT_TYPES.has(rawType)) type = rawType;
    }

    const customId = cleanString(item.customId ?? item.id, 120);
    const alias = cleanString(item.alias || item.refKey || `$${i}`, 60);
    const rawStatus = cleanString(item.status, 40);
    const status = action === 'create' ? (rawStatus || 'active') : (action === 'update' ? '' : rawStatus);
    const effectiveTitle = action === 'update' ? '' : title;
    if (action === 'update' && !changeSummary && title) changeSummary = cleanString(title, 1000);
    const summary = cleanString(item.summary, 1000);
    const content = rawContent.trim();
    const acceptanceCriteria = Array.isArray(item.acceptanceCriteria)
      ? item.acceptanceCriteria.map(x => cleanString(x, 400)).filter(Boolean).slice(0, 12)
      : [];
    artifacts.push({
      alias,
      action,
      ...(type ? { type } : {}),
      ...(targetRef ? { targetRef } : {}),
      ...(expectedTargetSha256 ? { expectedTargetSha256 } : {}),
      ...(changeSummary ? { changeSummary } : {}),
      ...(patchMode ? { patchMode } : {}),
      ...(customId ? { customId } : {}),
      ...(effectiveTitle ? { title: effectiveTitle } : {}),
      ...(status ? { status } : {}),
      ...(summary ? { summary } : {}),
      ...(content ? { content } : {}),
      ...(acceptanceCriteria.length > 0 ? { acceptanceCriteria } : {}),
      links: normalizeLinksObj(item.links),
    });
  }
  if (artifacts.length === 0) {
    return { ok: false, reason: 'empty_artifacts', draft: null };
  }
  const hasNonCreate = artifacts.some(a => a.action !== 'create');
  const defaultSummary = hasNonCreate
    ? `拟变更 ${artifacts.length} 份结构化制品`
    : `拟新建 ${artifacts.length} 份结构化制品并自动建立关联`;
  return {
    ok: true,
    matchedFenceCount: matches.length,
    draft: {
      summary: cleanString(parsed.summary || parsed.note || defaultSummary, 400),
      artifacts,
    },
  };
}
