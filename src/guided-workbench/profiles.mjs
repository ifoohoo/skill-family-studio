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
        title: '通用业务研发 / 数据分析与 Web 工程',
        summary: '无需 SKILL.md 技能包，面向业务系统、数据分析看板与前后端服务的标准需求—设计—测试闭环。',
        specs: ['software-engineering:web'],
        answers: { hasWebUi: true, hasApi: true },
      },
      {
        id: 'software-cli',
        title: '命令行脚本 / 数据处理与后端库工程',
        summary: '无浏览器界面，聚焦脚本工具、数据处理管线、接口契约与自动化单元测试闭环。',
        specs: ['software-engineering:cli'],
        answers: { hasCli: true },
      },
      {
        id: 'skill-l1',
        title: '轻量单技能包（L1 快速闭环）',
        summary: '适合 1–2 个 SKILL.md 技能快速成稿、GWT 场景与基础测试闭环。',
        specs: ['skill-family:L1'],
        answers: { hasSkill: true, complexity: 'lightweight' },
      },
      {
        id: 'skill-l2',
        title: '完整技能族工程（L2 含领域模型与审签）',
        summary: '包含需求、用户故事、领域模型、特性、设计规格与全量独立审签门禁。',
        specs: ['skill-family:L2'],
        answers: { hasSkill: true, isMultiHostSkillFamily: true, complexity: 'standard' },
      },
      {
        id: 'hybrid-skill-web',
        title: '技能族 + Web 控制台混合工程',
        summary: '既有 SKILL.md 多宿主技能，又带浏览器前端与 HTTP 接口（自动分离技能测试与浏览器端到端测试）。',
        specs: ['skill-family:L2', 'software-engineering:web'],
        answers: { hasSkill: true, hasWebUi: true, hasApi: true, isMultiHostSkillFamily: true },
      },
      {
        id: 'portfolio-gov',
        title: '多仓统筹与生态治理工程',
        summary: '用于统筹多个上下游仓库的需求分配、三环矩阵与跨仓发布门禁。',
        specs: ['portfolio-governance:standard'],
        answers: { isMultiRepoPortfolio: true },
      },
    ],
  }),
  Object.freeze({
    id: 'extra_surfaces',
    prompt: '问题 2：是否需要叠加额外的运行端或治理能力？',
    hint: '可按需多选叠加，系统会自动合并 4D 产物清单并检测技能冲突。',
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
  if (repoReal) {
    try {
      const rawReport = await checkProjectProfilePacks(repoReal);
      projectCheck = sanitizeProfileCheckReport(rawReport, repoReal);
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
    hasProjectYaml,
    existingProjectProfile: existingProjectYaml,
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

export function composeWorkbenchProfiles({ specs = [], answers = null, projectId = 'my-project', projectName = '我的研发项目' } = {}) {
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
  const composed = composeProfilePacks(uniqueSpecs);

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
  return {
    ok: true,
    specs: uniqueSpecs,
    matches,
    composed,
    fourDimensions,
    projectProfileYamlPreview: yamlPreview,
    graphConfigSnippet: stringifyYaml({ profilePacks: uniqueSpecs }),
  };
}

const DEFAULT_PROFILE_ID_PATTERNS = Object.freeze({
  requirement: '^REQ-[A-Za-z0-9_-]*\\d+$',
  user_story: '^US-[A-Za-z0-9_-]*\\d+$',
  feature: '^(?:FEAT|STU|F)[A-Za-z0-9_-]*\\d+$',
  scenario: '^S-\\d+[a-z]?$',
  design: '^[A-Za-z0-9._-]+$',
  spec: '^[A-Za-z0-9._-]+$',
  domain_model: '^[A-Za-z0-9._-]+$',
  api_contract: '^[A-Za-z0-9._-]+$',
  ui_contract: '^[A-Za-z0-9._-]+$',
  e2e_test: '^[A-Za-z0-9._-]+:TC-\\d+[a-z]?$',
  skill_test_plan: '^[A-Za-z0-9._-]+$',
  agent_skill: '^[A-Za-z0-9._-]+$',
  implementation: '^.+\\.(mjs|ts|js|py|md)$',
  test: '^.+\\.(mjs|ts|js|py|md)$',
});

function buildMinimalGraphConfigFromComposed(specs, composed) {
  const types = {};
  for (const node of composed?.artifactNodes || []) {
    if (!node?.type) continue;
    const dim = String(node.dimension || '');
    const layer = dim === 'epistemology'
      ? 'verification'
      : (dim === 'value' ? 'requirement' : (dim === 'ontology' ? 'design' : 'implementation'));
    types[node.type] = {
      paths: Array.isArray(node.defaultPaths) && node.defaultPaths.length > 0
        ? node.defaultPaths
        : [`artifacts/${node.type}/**/*.md`],
      displayName: node.displayName || node.type,
      layer,
    };
  }
  const idPatterns = {};
  for (const typeKey of Object.keys(types)) {
    idPatterns[typeKey] = DEFAULT_PROFILE_ID_PATTERNS[typeKey] || '^[A-Za-z0-9._:-]+$';
  }
  const allowedEdges = (composed?.allowedEdges || [])
    .filter(e => e && typeof e.from === 'string' && typeof e.to === 'string' && typeof e.kind === 'string')
    .map(e => ({ from: e.from, to: e.to, kind: e.kind }));
  return {
    profilePacks: specs,
    types,
    idPatterns,
    allowedEdges,
    statuses: ['planned', 'active', 'accepted', 'approved', 'verified', 'done', 'deprecated'],
  };
}

export async function applyWorkbenchProfile({
  repoReal,
  specs = [],
  projectId = null,
  projectName = null,
  syncGraphConfig = true,
  draftFilesOverlayDir = null,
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
  const composed = composeProfilePacks(uniqueSpecs);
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
        parsedCfg.profilePacks = uniqueSpecs;
        await writeFileAtomic(writeTargetRoot, 'artifact-graph.config.yaml', stringifyYaml(parsedCfg));
        updatedFiles.push('artifact-graph.config.yaml');
      }
    } else {
      const seededCfg = buildMinimalGraphConfigFromComposed(uniqueSpecs, composed);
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
  return {
    ok: true,
    specs: uniqueSpecs,
    updatedFiles,
    writtenToDraftOverlay: Boolean(overlayReal),
    projectProfileYaml: yamlText,
    projectCheck: sanitizeProfileCheckReport(checkReport, repoReal, extraRedactPaths),
  };
}
