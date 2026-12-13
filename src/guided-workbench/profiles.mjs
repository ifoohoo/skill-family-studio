// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027
// 入口 ②：问答式项目画像选型、4D 维度分解与应用写入（artifact-graph Profile Pack API）。

import { lstat } from 'node:fs/promises';
import { basename } from 'node:path';
import {
  checkProjectProfilePacks,
  composeProfilePacks,
  explainProfilePack,
  listBuiltInProfilePacks,
  matchProfilePacksByAnswers,
} from 'artifact-graph';
import { readFileContained, writeFileAtomic } from 'skill-family-harness-node';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import {
  FULL_DEFAULT_STATUSES,
  SUPPLEMENTAL_TYPE_DEFS,
  annotateProfileCompositionForStack,
  buildRelationFieldsForTypes,
  buildToggleableTypeOptions,
  detectRepoTechSignals,
  mergeAllowedEdgesForTypes,
  resolvePathsForType,
} from './profiles-stack.mjs';
import {
  buildProfilePackRegistryWithCustom,
  deriveRelationFieldsForCustomComposed,
  discoverRepoCustomProfilePacks,
  mergeProfilePacksConfigNode,
} from './profiles-custom.mjs';
import {
  assertNoSymlinkAncestors,
  isContainedNonSymlinkFile,
  prepareWorkbenchDraftSandbox,
  resolveWorkbenchOverlayDir,
  sanitizeProfileCheckReport,
} from './shared.mjs';

const PROFILE_QA_QUESTIONS = Object.freeze([
  Object.freeze({
    id: 'project_kind',
    prompt: '问题 1：你当前正在做什么类型的项目？',
    hint: '不用背专业术语，按最接近的研发形态选一项即可。',
    options: [
      {
        id: 'software-web',
        title: '通用 Web 工程',
        summary: '面向 Web 应用、数据分析与前后端服务的标准需求、架构决策、实施规格与测试闭环。',
        specs: ['software-engineering:web'],
        answers: { hasWebUi: true, hasApi: true },
      },
      {
        id: 'software-cli',
        title: '命令行与工具库工程',
        summary: '无浏览器界面，聚焦脚本工具、数据处理管线、接口契约与自动化单元测试闭环。',
        specs: ['software-engineering:cli'],
        answers: { hasCli: true },
      },
      {
        id: 'skill-l1',
        title: '轻量单技能工程',
        summary: '适合 1 至 2 个轻技能快速成稿、验收场景与基础测试闭环。',
        specs: ['skill-family:L1'],
        answers: { hasSkill: true, complexity: 'lightweight' },
      },
      {
        id: 'skill-l2',
        title: '完整技能族工程',
        summary: '包含需求、用户故事、领域模型、功能特性、设计规格与独立审签门禁。',
        specs: ['skill-family:L2'],
        answers: { hasSkill: true, isMultiHostSkillFamily: true, complexity: 'standard' },
      },
      {
        id: 'hybrid-skill-web',
        title: '技能族 + Web 混合工程',
        summary: '同时包含多宿主技能与浏览器前端/接口服务（自动分离技能测试与端到端浏览器测试）。',
        specs: ['skill-family:L2', 'software-engineering:web'],
        answers: { hasSkill: true, hasWebUi: true, hasApi: true, isMultiHostSkillFamily: true },
      },
      {
        id: 'portfolio-gov',
        title: '多仓组合治理',
        summary: '用于统筹多个上下游仓库的需求分配、依赖对齐与跨仓发布门禁。',
        specs: ['portfolio-governance:standard'],
        answers: { isMultiRepoPortfolio: true },
      },
    ],
  }),
  Object.freeze({
    id: 'extra_surfaces',
    prompt: '问题 2：是否需要叠加额外的运行端或治理能力？',
    hint: '可按需多选叠加，系统会自动合并目录规范、验收清单并检测技能冲突。',
    options: [
      { id: 'none', title: '仅按问题 1 所选默认配置即可', addSpecs: [] },
      { id: 'add-web', title: '补充 Web 浏览器界面与 Playwright E2E 门禁', addSpecs: ['software-engineering:web'] },
      { id: 'add-api', title: '补充 HTTP/RPC 接口契约与服务端测试', addSpecs: ['software-engineering:api'] },
      { id: 'add-cli', title: '补充 CLI 命令行入口与退出码契约', addSpecs: ['software-engineering:cli'] },
      { id: 'add-desktop', title: '补充桌面端集成测试门禁', addSpecs: ['software-engineering:desktop'] },
      { id: 'add-gov', title: '叠加跨仓统筹治理能力', addSpecs: ['portfolio-governance:standard'] },
    ],
  }),
]);

/**
 * 入口 ②：问答式项目画像选型与正向分解（直调 artifact-graph@1.3.0 Profile Pack API）。
 */
export async function getWorkbenchProfilesPayload(repoReal = null) {
  const rawPacks = listBuiltInProfilePacks();
  const packs = rawPacks.map(pack => {
    const tierIds = Object.keys(pack.tiers || {});
    const tiers = tierIds.map(tierId => {
      const explained = explainProfilePack(pack.id, tierId);
      return {
        id: tierId,
        spec: `${pack.id}:${tierId}`,
        title: explained.tierTitle,
        summary: explained.tierSummary,
        inheritanceChain: explained.inheritanceChain,
        completeness: explained.completeness,
        skillBindings: explained.skillBindings,
      };
    });
    return {
      id: pack.id,
      version: pack.version,
      title: pack.title,
      summary: pack.summary,
      defaultTier: pack.defaultTier || tierIds[0] || null,
      tiers,
    };
  });

  let projectCheck = null;
  let hasProjectYaml = false;
  let existingProjectYaml = null;
  let stackSignals = null;
  let customDiscovery = { candidates: [], declaredCustomPaths: [], declaredCustomDirs: [], declaredSpecs: [] };
  if (repoReal) {
    stackSignals = await detectRepoTechSignals(repoReal).catch(() => null);
    customDiscovery = await discoverRepoCustomProfilePacks(repoReal).catch(() => customDiscovery);
    try {
      const rawReport = await checkProjectProfilePacks(repoReal);
      const sanitized = sanitizeProfileCheckReport(rawReport, repoReal);
      if (sanitized?.composed) {
        sanitized.composed = annotateProfileCompositionForStack(sanitized.composed, stackSignals);
      }
      projectCheck = sanitized;
    } catch (err) {
      projectCheck = sanitizeProfileCheckReport({
        configExists: false,
        configured: false,
        valid: false,
        declaredSpecs: [],
        errors: [{ code: 'PROFILE_CHECK_ERROR', path: 'artifact-graph.config.yaml', message: err?.message || '' }],
        warnings: [],
      }, repoReal);
    }
    hasProjectYaml = await isContainedNonSymlinkFile(repoReal, 'artifact-profiles/project.yaml');
    if (hasProjectYaml) {
      const rawYaml = await readFileContained(repoReal, 'artifact-profiles/project.yaml', { encoding: 'utf8' }).catch(() => null);
      if (rawYaml) {
        try { existingProjectYaml = parseYaml(rawYaml); } catch {}
      }
    }
  }

  return {
    ok: true,
    questions: PROFILE_QA_QUESTIONS,
    packs,
    projectCheck,
    stackSignals,
    hasProjectYaml,
    existingProjectProfile: existingProjectYaml,
    customPackCandidates: customDiscovery.candidates,
    declaredCustomPaths: customDiscovery.declaredCustomPaths,
    declaredCustomDirs: customDiscovery.declaredCustomDirs,
  };
}

const VALID_WORKFLOW_PROFILE_TOP_KEYS = new Set(['schema_version', 'project', 'workflows']);
const VALID_WORKFLOW_INTENTS = new Set(['generate', 'review', 'repair', 'audit', 'batch']);
const VALID_WORKFLOW_ENTRY_KEYS = new Set(['checklists', 'validators', 'templates', 'worker']);

function isPlainObjectNoProto(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clonePlainWorkflowsValue(value) {
  if (Array.isArray(value)) return value.map(item => String(item));
  if (!isPlainObjectNoProto(value)) return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === '__proto__' || k === 'prototype' || k === 'constructor') continue;
    out[k] = clonePlainWorkflowsValue(v);
  }
  return out;
}

function isValidWorkflowsConfig(workflows) {
  if (!isPlainObjectNoProto(workflows)) return false;
  for (const [intent, domains] of Object.entries(workflows)) {
    if (!VALID_WORKFLOW_INTENTS.has(intent) || !isPlainObjectNoProto(domains)) return false;
    for (const [domain, cfg] of Object.entries(domains)) {
      if (!domain || !isPlainObjectNoProto(cfg)) return false;
      for (const [field, val] of Object.entries(cfg)) {
        if (!VALID_WORKFLOW_ENTRY_KEYS.has(field)) return false;
        if (field === 'worker') {
          if (!isPlainObjectNoProto(val)) return false;
          const workerKeys = Object.keys(val);
          if (workerKeys.some(wk => wk !== 'skill')) return false;
          if (val.skill !== undefined && (typeof val.skill !== 'string' || val.skill.length === 0)) return false;
        } else if (!Array.isArray(val) || val.some(item => typeof item !== 'string')) {
          return false;
        }
      }
    }
  }
  return true;
}

function normalizeWorkflowProfileProjectId(raw, fallback = 'studio-project') {
  let s = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (s && !/^[a-z]/.test(s)) {
    s = `p-${s}`.replace(/-+$/g, '');
  }
  if (!s || !/^[a-z][a-z0-9-]*$/.test(s)) {
    return fallback;
  }
  return s.slice(0, 64).replace(/-+$/g, '') || fallback;
}

function isCompliantWorkflowProfileDoc(parsed) {
  if (!isPlainObjectNoProto(parsed)) return false;
  const keys = Object.keys(parsed);
  if (!keys.includes('schema_version') || !keys.includes('project') || !keys.includes('workflows')) return false;
  if (keys.some(k => !VALID_WORKFLOW_PROFILE_TOP_KEYS.has(k))) return false;
  if (parsed.schema_version !== 1) return false;
  const proj = parsed.project;
  if (!isPlainObjectNoProto(proj)) return false;
  const projKeys = Object.keys(proj);
  if (projKeys.some(k => k !== 'id' && k !== 'language' && k !== 'name')) return false;
  if (typeof proj.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(proj.id)) return false;
  if (typeof proj.language !== 'string' || proj.language.length === 0) return false;
  if (proj.name !== undefined && typeof proj.name !== 'string') return false;
  return isValidWorkflowsConfig(parsed.workflows);
}

function buildProjectProfileYamlText({
  specs,
  projectId = 'my-project',
  projectName = '我的研发项目',
  language = 'zh-CN',
  workflows = {},
}) {
  const cleanId = normalizeWorkflowProfileProjectId(projectId, 'my-project');
  const cleanName = String(projectName ?? cleanId).trim() || cleanId;
  const cleanLanguage = typeof language === 'string' && language.trim() ? language.trim() : 'zh-CN';
  const cleanWorkflows = isValidWorkflowsConfig(workflows) ? clonePlainWorkflowsValue(workflows) : {};
  const doc = {
    schema_version: 1,
    project: {
      id: cleanId,
      name: cleanName,
      language: cleanLanguage,
    },
    workflows: cleanWorkflows,
  };
  return `# 领域画像声明：${specs.join(' + ')}\n${stringifyYaml(doc)}`;
}

export function composeWorkbenchProfiles({
  specs = [],
  answers = null,
  projectId = 'my-project',
  projectName = '我的研发项目',
  signals = null,
  enabledTypes = null,
  disabledTypes = null,
  registry = null,
  customPaths = [],
  customPackErrors = [],
} = {}) {
  let effectiveSpecs = Array.isArray(specs) ? specs.map(s => String(s || '').trim()).filter(Boolean) : [];
  let matches = [];
  if (effectiveSpecs.length === 0 && answers && typeof answers === 'object') {
    matches = matchProfilePacksByAnswers(answers);
    if (matches.length > 0) {
      effectiveSpecs = [`${matches[0].packId}:${matches[0].tier}`];
    }
  }
  if (effectiveSpecs.length === 0) {
    effectiveSpecs = ['skill-family:L2'];
  }
  const uniqueSpecs = [...new Set(effectiveSpecs)];
  const rawComposed = registry
    ? composeProfilePacks(uniqueSpecs, registry)
    : composeProfilePacks(uniqueSpecs);
  const composed = annotateProfileCompositionForStack(rawComposed, signals);
  const toggleableTypes = buildToggleableTypeOptions({ specs: uniqueSpecs, composed, signals });

  const dimensionLabels = {
    value: { id: 'value', title: '价值维 (Value)', subtitle: '为什么做 — 解决谁的痛点' },
    ontology: { id: 'ontology', title: '本体维 (Ontology)', subtitle: '有哪些对象、边界与接口契约' },
    epistemology: { id: 'epistemology', title: '认识维 (Epistemology)', subtitle: '怎么验证成立 — 场景与测试收据' },
    methodology: { id: 'methodology', title: '方法维 (Methodology)', subtitle: '怎么落地实现 — 技能/设计/源码' },
  };
  const fourDimensions = ['value', 'ontology', 'epistemology', 'methodology'].map(dim => ({
    ...dimensionLabels[dim],
    nodes: (composed.completeness?.byDimension?.[dim] || []).map(n => ({
      type: n.type,
      displayName: n.displayName,
      required: Boolean(n.required),
      description: n.description,
      defaultPaths: n.defaultPaths || [],
    })),
  }));

  const yamlPreview = buildProjectProfileYamlText({ specs: uniqueSpecs, projectId, projectName });
  const seededPreview = buildMinimalGraphConfigFromComposed(uniqueSpecs, composed, {
    signals,
    enabledTypes,
    disabledTypes,
    customPaths,
  });
  return {
    ok: true,
    specs: uniqueSpecs,
    customPaths: Array.isArray(customPaths) ? [...customPaths] : [],
    customPackErrors: Array.isArray(customPackErrors) ? [...customPackErrors] : [],
    matches,
    composed,
    stackSignals: composed.stackSignals || null,
    toggleableTypes,
    fourDimensions,
    projectProfileYamlPreview: yamlPreview,
    graphConfigSnippet: stringifyYaml(seededPreview),
  };
}

export async function composeWorkbenchProfilesWithCustom({
  repoReal = null,
  customPaths = null,
  ...rest
} = {}) {
  const cleanPaths = Array.isArray(customPaths)
    ? [...new Set(customPaths.map(s => String(s || '').trim()).filter(Boolean))]
    : [];
  if (cleanPaths.length === 0) {
    return composeWorkbenchProfiles({ ...rest, customPaths: [], customPackErrors: [] });
  }
  const { registry, loadedPacks, errors, validCustomPaths } = await buildProfilePackRegistryWithCustom(repoReal, cleanPaths);
  const nextSpecs = Array.isArray(rest.specs) ? [...rest.specs] : [];
  if (nextSpecs.length === 0 && loadedPacks.length > 0) {
    for (const lp of loadedPacks) {
      nextSpecs.push(`${lp.id}:${lp.defaultTier || 'standard'}`);
    }
  }
  if (errors.length > 0 && loadedPacks.length === 0 && nextSpecs.length === 0) {
    return {
      ok: false,
      error: errors[0].message,
      customPaths: cleanPaths,
      customPackErrors: errors,
    };
  }
  try {
    return composeWorkbenchProfiles({
      ...rest,
      specs: nextSpecs,
      registry,
      customPaths: validCustomPaths,
      customPackErrors: errors,
    });
  } catch (err) {
    return {
      ok: false,
      error: err?.message || '自定义画像包组合失败',
      customPaths: cleanPaths,
      customPackErrors: errors.length > 0 ? errors : [{ code: 'COMPOSE_ERROR', path: cleanPaths[0] || '', message: err?.message || '组合失败' }],
    };
  }
}

const DEFAULT_PROFILE_ID_PATTERNS = Object.freeze({
  requirement: '^REQ-[A-Za-z0-9_-]*\\d+$',
  user_story: '^US-[A-Za-z0-9_-]*\\d+$',
  decision: '^D-[A-Za-z0-9_-]*\\d+$',
  feature: '^(?:FEAT|STU|F)[A-Za-z0-9_-]*\\d+$',
  scenario: '^S-\\d+[a-z]?$',
  design: '^[A-Za-z0-9._-]+$',
  spec: '^SPEC-[A-Za-z0-9_-]+$',
  domain_model: '^[A-Za-z0-9._-]+$',
  api_contract: '^[A-Za-z0-9._-]+$',
  ui_contract: '^[A-Za-z0-9._-]+$',
  cli_contract: '^[A-Za-z0-9._-]+$',
  data_contract: '^[A-Za-z0-9._-]+$',
  e2e_test: '^[A-Za-z0-9._-]+:TC-\\d+[a-z]?$',
  skill_test_plan: '^[A-Za-z0-9._-]+$',
  agent_skill: '^[A-Za-z0-9._-]+$',
  implementation: '^.+\\.(mjs|cjs|ts|js|py|md|html)$',
  test: '^.+\\.(mjs|cjs|ts|js|py|md)$',
});

function buildTypeConfigEntry(typeKey, packNode, signals) {
  const sup = SUPPLEMENTAL_TYPE_DEFS[typeKey] || null;
  const dim = String(packNode?.dimension || sup?.dimension || '');
  const layer = sup?.layer || (dim === 'epistemology'
    ? 'verification'
    : (dim === 'value' ? 'requirement' : (dim === 'ontology' ? 'design' : 'implementation')));
  const entry = {
    paths: resolvePathsForType(typeKey, packNode, signals),
    displayName: packNode?.displayName || sup?.displayName || typeKey,
    layer,
  };
  if (sup?.role) entry.role = sup.role;
  if (sup?.target) entry.target = true;
  if (Array.isArray(sup?.aliases) && sup.aliases.length > 0) entry.aliases = [...sup.aliases];
  return entry;
}

function buildMinimalGraphConfigFromComposed(specs, composed, { signals = null, enabledTypes = null, disabledTypes = null, customPaths = [] } = {}) {
  const packNodeMap = new Map((composed?.artifactNodes || []).filter(n => n?.type).map(n => [n.type, n]));
  const hasExplicitEnabled = Array.isArray(enabledTypes) && enabledTypes.length > 0;
  const disabledSet = new Set(Array.isArray(disabledTypes) ? disabledTypes.map(s => String(s || '').trim()).filter(Boolean) : []);
  const hasSeOnly = specs.some(s => String(s).startsWith('software-engineering:')) && !specs.some(s => String(s).startsWith('skill-family:'));

  const targetEnabled = new Set(hasExplicitEnabled
    ? enabledTypes.map(s => String(s || '').trim()).filter(Boolean)
    : [...packNodeMap.keys()]);
  if (!hasExplicitEnabled && hasSeOnly) {
    targetEnabled.add('decision');
    targetEnabled.add('spec');
  }
  for (const d of disabledSet) targetEnabled.delete(d);

  const types = {};
  for (const typeKey of targetEnabled) {
    types[typeKey] = buildTypeConfigEntry(typeKey, packNodeMap.get(typeKey) || null, signals);
  }
  for (const disKey of disabledSet) {
    const sup = SUPPLEMENTAL_TYPE_DEFS[disKey] || null;
    const packNode = packNodeMap.get(disKey) || null;
    types[disKey] = {
      paths: [],
      displayName: packNode?.displayName || sup?.displayName || disKey,
      layer: sup?.layer || 'design',
    };
  }

  const enabledKeys = [...targetEnabled];
  const idPatterns = {};
  for (const typeKey of enabledKeys) {
    idPatterns[typeKey] = DEFAULT_PROFILE_ID_PATTERNS[typeKey] || '^[A-Za-z0-9._:-]+$';
  }
  const baseRelFields = buildRelationFieldsForTypes(enabledKeys);
  const relationFields = deriveRelationFieldsForCustomComposed(composed, baseRelFields);
  const allowedEdges = mergeAllowedEdgesForTypes(composed?.allowedEdges || [], targetEnabled);
  const cleanCustomPaths = Array.isArray(customPaths) ? [...new Set(customPaths.map(s => String(s || '').trim()).filter(Boolean))] : [];

  return {
    profilePacks: cleanCustomPaths.length > 0 ? { customPaths: cleanCustomPaths, packs: specs } : specs,
    types,
    idPatterns,
    relationFields,
    allowedEdges,
    statuses: [...FULL_DEFAULT_STATUSES],
  };
}

export async function applyWorkbenchProfile({
  repoReal,
  specs = [],
  customPaths = null,
  projectId = null,
  projectName = null,
  syncGraphConfig = true,
  draftFilesOverlayDir = null,
  enabledTypes = null,
  disabledTypes = null,
} = {}) {
  if (!repoReal) {
    throw Object.assign(new Error('缺少目标项目根目录，无法写入项目画像。'), { statusCode: 400 });
  }
  const overlayReal = await resolveWorkbenchOverlayDir(draftFilesOverlayDir, { createIfMissing: true });
  const writeTargetRoot = overlayReal || repoReal;

  const uniqueSpecs = [...new Set((Array.isArray(specs) ? specs : []).map(s => String(s || '').trim()).filter(Boolean))];
  if (uniqueSpecs.length === 0) {
    throw Object.assign(new Error('请至少选择一个画像包规格（如 skill-family:L2）。'), { statusCode: 400 });
  }
  const signals = await detectRepoTechSignals(repoReal).catch(() => null);
  const existingDiscovery = await discoverRepoCustomProfilePacks(repoReal).catch(() => ({ declaredCustomPaths: [] }));
  const effectiveCustomPathsForReg = Array.isArray(customPaths)
    ? [...new Set(customPaths.map(s => String(s || '').trim()).filter(Boolean))]
    : existingDiscovery.declaredCustomPaths;
  let activeRegistry = null;
  if (effectiveCustomPathsForReg.length > 0) {
    const built = await buildProfilePackRegistryWithCustom(repoReal, effectiveCustomPathsForReg);
    if (built.errors.length > 0) {
      throw Object.assign(new Error(built.errors[0].message), { statusCode: 400, code: built.errors[0].code });
    }
    activeRegistry = built.registry;
  }
  const rawComposed = activeRegistry ? composeProfilePacks(uniqueSpecs, activeRegistry) : composeProfilePacks(uniqueSpecs);
  const composed = annotateProfileCompositionForStack(rawComposed, signals);
  const effectiveId = normalizeWorkflowProfileProjectId(projectId || basename(repoReal), 'studio-project');
  const effectiveName = String(projectName || projectId || basename(repoReal) || effectiveId).trim() || effectiveId;

  const projYamlTargetAbs = await assertNoSymlinkAncestors(writeTargetRoot, 'artifact-profiles/project.yaml');
  try {
    const st = await lstat(projYamlTargetAbs);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw Object.assign(new Error('artifact-profiles/project.yaml 为符号链接或非常规文件，已拒绝修改。'), { statusCode: 400 });
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  let rawExistingProjYaml = null;
  let parsedExistingProjYaml = null;
  const projYamlReadRoot = (overlayReal && await isContainedNonSymlinkFile(overlayReal, 'artifact-profiles/project.yaml'))
    ? overlayReal
    : ((await isContainedNonSymlinkFile(repoReal, 'artifact-profiles/project.yaml')) ? repoReal : null);
  if (projYamlReadRoot) {
    rawExistingProjYaml = await readFileContained(projYamlReadRoot, 'artifact-profiles/project.yaml', { encoding: 'utf8' });
    try {
      parsedExistingProjYaml = parseYaml(rawExistingProjYaml);
    } catch {
      parsedExistingProjYaml = null;
    }
  }

  const existingWorkflows = isValidWorkflowsConfig(parsedExistingProjYaml?.workflows)
    ? clonePlainWorkflowsValue(parsedExistingProjYaml.workflows)
    : {};
  const existingCompliant = isCompliantWorkflowProfileDoc(parsedExistingProjYaml);
  const existingProject = isPlainObjectNoProto(parsedExistingProjYaml?.project) ? parsedExistingProjYaml.project : {};
  const resolvedProjectId = projectId !== null && projectId !== undefined && String(projectId).trim()
    ? effectiveId
    : (typeof existingProject.id === 'string' && /^[a-z][a-z0-9-]*$/.test(existingProject.id)
      ? existingProject.id
      : effectiveId);
  const resolvedProjectName = projectName !== null && projectName !== undefined && String(projectName).trim()
    ? effectiveName
    : (typeof existingProject.name === 'string' && existingProject.name.trim()
      ? existingProject.name.trim()
      : effectiveName);
  const resolvedLanguage = typeof existingProject.language === 'string' && existingProject.language.trim()
    ? existingProject.language.trim()
    : 'zh-CN';

  const hasExplicitProjectOverrides = Boolean(
    (projectId !== null && projectId !== undefined && String(projectId).trim())
    || (projectName !== null && projectName !== undefined && String(projectName).trim()),
  );
  const shouldWriteProjectYaml = !existingCompliant || hasExplicitProjectOverrides;

  let yamlText = rawExistingProjYaml || '';
  const updatedFiles = [];
  if (shouldWriteProjectYaml) {
    yamlText = buildProjectProfileYamlText({
      specs: uniqueSpecs,
      projectId: resolvedProjectId,
      projectName: resolvedProjectName,
      language: resolvedLanguage,
      workflows: existingWorkflows,
    });
    await writeFileAtomic(writeTargetRoot, 'artifact-profiles/project.yaml', yamlText);
    updatedFiles.push('artifact-profiles/project.yaml');
  }
  if (syncGraphConfig) {
    const cfgTargetAbs = await assertNoSymlinkAncestors(writeTargetRoot, 'artifact-graph.config.yaml');
    try {
      const st = await lstat(cfgTargetAbs);
      if (st.isSymbolicLink() || !st.isFile()) {
        throw Object.assign(new Error('artifact-graph.config.yaml 为符号链接或非常规文件，已拒绝修改。'), { statusCode: 400 });
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }

    const cfgReadRoot = (overlayReal && await isContainedNonSymlinkFile(overlayReal, 'artifact-graph.config.yaml'))
      ? overlayReal
      : ((await isContainedNonSymlinkFile(repoReal, 'artifact-graph.config.yaml')) ? repoReal : null);
    if (cfgReadRoot) {
      const rawCfg = await readFileContained(cfgReadRoot, 'artifact-graph.config.yaml', { encoding: 'utf8' });
      const parsedCfg = parseYaml(rawCfg) || {};
      if (parsedCfg && typeof parsedCfg === 'object' && !Array.isArray(parsedCfg)) {
        const beforeJson = JSON.stringify(parsedCfg);
        parsedCfg.profilePacks = mergeProfilePacksConfigNode(parsedCfg.profilePacks, {
          specs: uniqueSpecs,
          customPaths,
        });
        const packNodeMap = new Map((composed?.artifactNodes || []).filter(n => n?.type).map(n => [n.type, n]));
        const disabledSet = new Set((Array.isArray(disabledTypes) ? disabledTypes : []).map(s => String(s || '').trim()).filter(Boolean));
        const hasTypeOverrides = (Array.isArray(enabledTypes) && enabledTypes.length > 0)
          || disabledSet.size > 0;
        if (hasTypeOverrides) {
          parsedCfg.types = isPlainObjectNoProto(parsedCfg.types) ? parsedCfg.types : {};
          for (const tk of (Array.isArray(enabledTypes) ? enabledTypes : [])) {
            const key = String(tk || '').trim();
            if (!key) continue;
            const cur = parsedCfg.types[key];
            if (!isPlainObjectNoProto(cur) || (Array.isArray(cur.paths) && cur.paths.length === 0)) {
              parsedCfg.types[key] = buildTypeConfigEntry(key, packNodeMap.get(key) || null, signals);
            }
          }
          for (const key of disabledSet) {
            const cur = isPlainObjectNoProto(parsedCfg.types[key]) ? parsedCfg.types[key] : {};
            const sup = SUPPLEMENTAL_TYPE_DEFS[key] || null;
            parsedCfg.types[key] = { ...cur, paths: [], ...(cur.displayName ? {} : { displayName: sup?.displayName || key }) };
          }
        }
        if (isPlainObjectNoProto(parsedCfg.types) && signals) {
          for (const stackType of ['test', 'implementation']) {
            if (disabledSet.has(stackType)) continue;
            const cur = parsedCfg.types[stackType];
            if (isPlainObjectNoProto(cur) && Array.isArray(cur.paths) && cur.paths.length > 0) {
              const detected = resolvePathsForType(stackType, packNodeMap.get(stackType) || null, signals);
              cur.paths = [...new Set([...cur.paths, ...detected])];
            }
          }
        }
        if (isPlainObjectNoProto(parsedCfg.types)) {
          parsedCfg.relationFields = isPlainObjectNoProto(parsedCfg.relationFields) ? parsedCfg.relationFields : {};
          for (const [tk, tv] of Object.entries(parsedCfg.types)) {
            if (!isPlainObjectNoProto(tv)) continue;
            const sup = SUPPLEMENTAL_TYPE_DEFS[tk];
            if (sup?.aliases && (!Array.isArray(tv.aliases) || tv.aliases.length === 0)) {
              tv.aliases = [...sup.aliases];
            }
            if (!parsedCfg.relationFields[tk]) {
              const built = buildRelationFieldsForTypes([tk])[tk];
              if (built) parsedCfg.relationFields[tk] = built;
            }
          }
          // E5：存量仓若同时启用了 e2e_test 与 spec，自动补齐 related_specs 与 e2e_test -> spec 允许边
          const e2eActive = Array.isArray(parsedCfg.types.e2e_test?.paths) && parsedCfg.types.e2e_test.paths.length > 0;
          const specActive = Array.isArray(parsedCfg.types.spec?.paths) && parsedCfg.types.spec.paths.length > 0;
          if (e2eActive && specActive) {
            if (Array.isArray(parsedCfg.relationFields.e2e_test) && !parsedCfg.relationFields.e2e_test.includes('related_specs')) {
              parsedCfg.relationFields.e2e_test = [...parsedCfg.relationFields.e2e_test, 'related_specs'];
            }
            if (Array.isArray(parsedCfg.allowedEdges)) {
              const hasEdge = parsedCfg.allowedEdges.some(e => e?.from === 'e2e_test' && e?.to === 'spec');
              if (!hasEdge) parsedCfg.allowedEdges = [...parsedCfg.allowedEdges, { from: 'e2e_test', to: 'spec', kind: 'verifies' }];
            }
          }
        }
        if (JSON.stringify(parsedCfg) !== beforeJson) {
          await writeFileAtomic(writeTargetRoot, 'artifact-graph.config.yaml', stringifyYaml(parsedCfg));
          updatedFiles.push('artifact-graph.config.yaml');
        }
      }
    } else {
      const seededCfg = buildMinimalGraphConfigFromComposed(uniqueSpecs, composed, {
        signals,
        enabledTypes,
        disabledTypes,
        customPaths: effectiveCustomPathsForReg,
      });
      await writeFileAtomic(writeTargetRoot, 'artifact-graph.config.yaml', stringifyYaml(seededCfg));
      updatedFiles.push('artifact-graph.config.yaml');
    }
  }

  let checkReport;
  let extraRedactPaths = [];
  if (overlayReal) {
    const sandbox = await prepareWorkbenchDraftSandbox(repoReal, overlayReal);
    extraRedactPaths = [sandbox.sandboxWorkDir, sandbox.sandboxContainer];
    try {
      checkReport = await checkProjectProfilePacks(sandbox.sandboxWorkDir);
    } finally {
      await sandbox.cleanup();
    }
  } else {
    checkReport = await checkProjectProfilePacks(repoReal);
  }
  const sanitizedCheck = sanitizeProfileCheckReport(checkReport, repoReal, extraRedactPaths);
  if (sanitizedCheck?.composed) {
    sanitizedCheck.composed = annotateProfileCompositionForStack(sanitizedCheck.composed, signals);
  }
  return {
    ok: true,
    specs: uniqueSpecs,
    updatedFiles,
    writtenToDraftOverlay: Boolean(overlayReal),
    projectProfileYaml: yamlText,
    stackSignals: composed.stackSignals || null,
    projectCheck: sanitizedCheck,
  };
}
