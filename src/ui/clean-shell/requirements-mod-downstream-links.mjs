// @requirement REQ-STUDIO-026
// @feature STU027
// @scenario S-032
// @design design-studio-ui-architecture
// 阶段②下游制品多选关联定义与扩展 8 类契约/上游节点合法关系解析（纯浏览器辅助，无 node:* 依赖）

export const CORE_LINK_DEFS = Object.freeze([
  { type: 'requirement', linksKey: 'requirements', formField: 'parentReqIds', legacyField: 'parentReqId', label: '关联上游需求（可多选）', testId: 'downstream-link-req-select' },
  { type: 'decision', linksKey: 'decisions', formField: 'decisionIds', legacyField: 'decisionId', label: '关联架构决策（可多选）', testId: 'downstream-link-decision-select' },
  { type: 'feature', linksKey: 'features', formField: 'featureIds', legacyField: 'featureId', label: '关联功能特性（可多选）', testId: 'downstream-link-feature-select' },
  { type: 'scenario', linksKey: 'scenarios', formField: 'scenarioIds', legacyField: 'scenarioId', label: '关联验收场景（可多选）', testId: 'downstream-link-scenario-select' },
  { type: 'design', linksKey: 'designDocs', formField: 'designIds', legacyField: 'designId', label: '关联设计文档（可多选）', testId: 'downstream-link-design-select' },
  { type: 'spec', linksKey: 'specs', formField: 'specIds', label: '关联实施规格（可多选）', testId: 'downstream-link-spec-select' },
]);

export const EXTENDED_LINK_DEFS = Object.freeze([
  { type: 'user_story', linksKey: 'stories', formField: 'storyIds', aliases: ['userStoryIds'], label: '关联用户故事（可多选）', testId: 'downstream-link-user-story-select' },
  { type: 'domain_model', linksKey: 'domainModels', formField: 'domainModelIds', aliases: ['domainModels'], label: '关联领域模型（可多选）', testId: 'downstream-link-domain-model-select' },
  { type: 'api_contract', linksKey: 'apiContracts', formField: 'apiContractIds', aliases: ['apiContracts'], label: '关联接口契约（可多选）', testId: 'downstream-link-api-contract-select' },
  { type: 'ui_contract', linksKey: 'uiContracts', formField: 'uiContractIds', aliases: ['uiContracts'], label: '关联界面契约（可多选）', testId: 'downstream-link-ui-contract-select' },
  { type: 'cli_contract', linksKey: 'cliContracts', formField: 'cliContractIds', aliases: ['cliContracts'], label: '关联命令行契约（可多选）', testId: 'downstream-link-cli-contract-select' },
  { type: 'data_contract', linksKey: 'dataContracts', formField: 'dataContractIds', aliases: ['dataContracts'], label: '关联数据契约（可多选）', testId: 'downstream-link-data-contract-select' },
  { type: 'agent_skill', linksKey: 'skills', formField: 'skillIds', aliases: ['agentSkillIds', 'skills'], label: '关联技能定义（可多选）', testId: 'downstream-link-agent-skill-select' },
  { type: 'skill_test_plan', linksKey: 'testPlans', formField: 'testPlanIds', aliases: ['skillTestPlanIds', 'testPlans'], label: '关联技能测试计划（可多选）', testId: 'downstream-link-skill-test-plan-select' },
]);

const TYPE_ALIASES = Object.freeze({
  requirement: ['requirement'],
  decision: ['decision'],
  feature: ['feature'],
  scenario: ['scenario'],
  design: ['design', 'design_doc'],
  spec: ['spec'],
  user_story: ['user_story', 'story'],
  domain_model: ['domain_model'],
  api_contract: ['api_contract', 'contract'],
  ui_contract: ['ui_contract', 'contract'],
  cli_contract: ['cli_contract', 'contract'],
  data_contract: ['data_contract', 'contract'],
  agent_skill: ['agent_skill', 'skill'],
  skill_test_plan: ['skill_test_plan', 'test_plan'],
});

const FIELD_TARGET_TYPES = Object.freeze({
  parent_requirement: ['requirement'],
  related_requirements: ['requirement'],
  related_stories: ['user_story'],
  related_user_stories: ['user_story'],
  related_features: ['feature'],
  related_scenarios: ['scenario'],
  related_decisions: ['decision'],
  related_design_docs: ['design'],
  related_designs: ['design'],
  related_specs: ['spec'],
  carried_into: ['spec'],
  related_domain_models: ['domain_model'],
  related_api_contracts: ['api_contract'],
  related_ui_contracts: ['ui_contract'],
  related_cli_contracts: ['cli_contract'],
  related_data_contracts: ['data_contract'],
  related_contracts: ['api_contract', 'ui_contract', 'cli_contract', 'data_contract'],
  related_skills: ['agent_skill'],
  related_agent_skills: ['agent_skill'],
  related_test_plans: ['skill_test_plan'],
  related_skill_test_plans: ['skill_test_plan'],
  related_e2e_tests: ['e2e_test'],
  scenarios: ['scenario'],
  decisions: ['decision'],
  design_docs: ['design'],
  depends_on: ['feature'],
  关联功能: ['feature'],
  关联决策: ['decision'],
  关联实体: ['domain_model'],
});

const DEFAULT_RELATION_FIELDS = Object.freeze({
  requirement: ['related_stories', 'related_features', 'related_decisions', 'related_scenarios', 'related_design_docs', 'related_specs', 'carried_into'],
  user_story: ['parent_requirement', 'related_requirements', 'related_features', 'related_scenarios', 'related_design_docs'],
  decision: ['related_requirements', 'related_specs', 'related_features', 'related_scenarios', 'related_design_docs', 'related_api_contracts', 'related_ui_contracts'],
  spec: ['related_requirements', 'related_decisions', 'related_features', 'related_scenarios', 'related_design_docs', 'related_api_contracts', 'related_ui_contracts'],
  feature: ['scenarios', 'decisions', 'depends_on', 'design_docs', 'related_requirements'],
  scenario: ['related_requirements', 'related_decisions', 'related_domain_models'],
  design: ['related_requirements', 'related_features', 'related_scenarios', 'related_decisions', 'related_domain_models'],
  domain_model: ['related_requirements', 'related_decisions', 'related_design_docs'],
  api_contract: ['related_requirements', 'related_decisions', 'related_specs', 'related_design_docs'],
  ui_contract: ['related_requirements', 'related_decisions', 'related_specs', 'related_design_docs'],
  cli_contract: ['related_requirements', 'related_features', 'related_scenarios', 'related_decisions', 'related_specs', 'related_design_docs'],
  data_contract: ['related_requirements', 'related_features', 'related_scenarios', 'related_decisions', 'related_specs', 'related_design_docs', 'related_domain_models'],
  agent_skill: ['related_requirements', 'related_features', 'related_scenarios', 'related_decisions', 'related_specs', 'related_design_docs'],
  skill_test_plan: ['related_requirements', 'related_features', 'related_scenarios', 'related_decisions', 'related_specs', 'related_design_docs', 'related_e2e_tests'],
});

function singularVariants(stem) {
  const s = String(stem || '').toLowerCase().trim();
  const out = new Set([s]);
  if (s.endsWith('_docs')) out.add(s.slice(0, -5));
  if (s.endsWith('_doc')) out.add(s.slice(0, -4));
  if (s.endsWith('ies') && s.length > 3) out.add(`${s.slice(0, -3)}y`);
  if (/(?:ses|ches|shes|xes)$/.test(s)) out.add(s.slice(0, -2));
  if (s.endsWith('s') && s.length > 1) out.add(s.slice(0, -1));
  return out;
}

function typeNames(type) {
  const out = new Set();
  for (const alias of (TYPE_ALIASES[type] || [type])) {
    for (const variant of singularVariants(alias)) out.add(variant);
  }
  return out;
}

function fieldTargetsType(field, targetType) {
  const raw = String(field || '').trim().toLowerCase();
  if (!raw) return false;
  const explicit = FIELD_TARGET_TYPES[raw];
  if (explicit) {
    const names = typeNames(targetType);
    return explicit.some(t => typeNames(t).values().some(n => names.has(n)));
  }
  const stripped = raw.replace(/^(parent_|related_|verified_by_|upstream_|downstream_|carried_into_)/, '');
  const fieldVariants = new Set([...singularVariants(raw), ...singularVariants(stripped)]);
  for (const name of typeNames(targetType)) {
    if (fieldVariants.has(name)) return true;
  }
  return false;
}

function readRepoRelationFields(snap) {
  const candidates = [
    snap?.relationFields,
    snap?.schema?.relationFields,
    snap?.artifactMeta?.relationFields,
    snap?.config?.relationFields,
    snap?.graphConfig?.relationFields,
  ];
  for (const cand of candidates) {
    if (cand && typeof cand === 'object' && !Array.isArray(cand)) return cand;
  }
  if (Array.isArray(snap?.creatableTypes)) {
    const built = {};
    let found = false;
    for (const c of snap.creatableTypes) {
      if (c?.type && Array.isArray(c.relationFields)) {
        built[c.type] = c.relationFields;
        found = true;
      }
    }
    if (found) return built;
  }
  return null;
}

function readRepoAllowedEdges(snap) {
  const candidates = [
    snap?.allowedEdges,
    snap?.schema?.allowedEdges,
    snap?.artifactMeta?.allowedEdges,
    snap?.config?.allowedEdges,
    snap?.graphConfig?.allowedEdges,
  ];
  for (const cand of candidates) {
    if (Array.isArray(cand)) return cand;
  }
  return null;
}

function hasLegalRelation(formType, targetType, relationFields, allowedEdges) {
  const from = String(formType || '').trim();
  const to = String(targetType || '').trim();
  if (!from || !to) return false;
  if (relationFields) {
    const sourceFields = Array.isArray(relationFields[from]) ? relationFields[from] : [];
    if (sourceFields.some(f => fieldTargetsType(f, to))) return true;
    const targetFields = Array.isArray(relationFields[to]) ? relationFields[to] : [];
    if (targetFields.some(f => fieldTargetsType(f, from))) return true;
  }
  if (Array.isArray(allowedEdges)) {
    for (const edge of allowedEdges) {
      if (!edge || typeof edge !== 'object') continue;
      const ef = String(edge.from || '').trim();
      const et = String(edge.to || '').trim();
      if ((ef === from && et === to) || (ef === to && et === from)) return true;
    }
  }
  return false;
}

function readNodesForType(nodesByType, snap, type) {
  const aliases = TYPE_ALIASES[type] || [type];
  if (nodesByType && typeof nodesByType === 'object') {
    for (const alias of [type, ...aliases]) {
      if (Array.isArray(nodesByType[alias]) && nodesByType[alias].length > 0) return nodesByType[alias];
    }
    return [];
  }
  const snapNodes = Array.isArray(snap?.nodes) ? snap.nodes : [];
  return snapNodes.filter(n => n && aliases.includes(String(n.type || '').trim()));
}

export function resolveExtendedLinkGroups({ formType, snap = null, nodesByType = null } = {}) {
  const repoRelationFields = readRepoRelationFields(snap);
  const repoAllowedEdges = readRepoAllowedEdges(snap);
  const relationFields = repoRelationFields || (repoAllowedEdges ? null : DEFAULT_RELATION_FIELDS);
  const allowedEdges = repoAllowedEdges || null;
  const groups = [];
  for (const def of EXTENDED_LINK_DEFS) {
    const items = readNodesForType(nodesByType, snap, def.type);
    if (!items || items.length === 0) continue;
    if (!hasLegalRelation(formType, def.type, relationFields, allowedEdges)) continue;
    groups.push({ ...def, items });
  }
  return groups;
}

function readIdList(form, keys, legacyKeys) {
  const seen = new Set();
  const out = [];
  const push = val => {
    if (val === undefined || val === null) return;
    const s = String(val).trim();
    if (s && !seen.has(s)) { seen.add(s); out.push(s); }
  };
  for (const key of keys) {
    const raw = form?.[key];
    if (Array.isArray(raw)) raw.forEach(push);
  }
  for (const key of legacyKeys) {
    const raw = form?.[key];
    if (typeof raw === 'string' && raw.trim()) push(raw);
  }
  return out;
}

export function buildDownstreamLinksPayload(form = {}) {
  const safeForm = form && typeof form === 'object' ? form : {};
  const links = {};
  for (const def of [...CORE_LINK_DEFS, ...EXTENDED_LINK_DEFS]) {
    const keys = [...new Set([
      def.formField,
      def.linksKey,
      ...(Array.isArray(def.aliases) ? def.aliases : []),
    ].filter(Boolean))];
    const legacyKeys = def.legacyField ? [def.legacyField] : [];
    const ids = readIdList(safeForm, keys, legacyKeys);
    if (ids.length > 0) links[def.linksKey] = ids;
  }
  const designIds = readIdList(
    safeForm,
    ['designIds', 'designDocs', 'designs'],
    ['designId'],
  );
  return {
    links,
    autoLinkDesign: designIds.length > 0,
  };
}

export const CORE_LINK_DEFINITIONS = CORE_LINK_DEFS;
export const EXTENDED_LINK_DEFINITIONS = EXTENDED_LINK_DEFS;
