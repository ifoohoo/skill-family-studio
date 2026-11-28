// @feature STU008
// @scenario S-013

import { lstat, readdir, realpath } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import {
  digestDocument,
  findSchemaByObject,
} from 'skill-family-contracts';
import {
  KIT_VERSION,
  bundledProfilesRoot,
  describeSkeletonFiles,
  listLicensingProfiles,
  normalizeSkeletonInputs,
  runCoreCheck,
  runRelock,
  scaffoldTarget,
} from 'skill-family-engineering-kit';
import { digestBytes, validateContractDocument, writeFileAtomic } from 'skill-family-harness-node';
import { sanitizePublicText } from './markdown-render.mjs';

const KEBAB_ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const CONTROL_OR_NEWLINE_RE = /[\u0000-\u001f\u007f]/;

function normalizeSafeSingleLineName(projectName, fallbackId) {
  if (projectName !== undefined && projectName !== null && typeof projectName !== 'string') {
    throw httpErr(400, 'INVALID_PROJECT_NAME', '项目中文/展示名称（projectName）必须为单行字符串。');
  }
  const raw = typeof projectName === 'string' ? projectName : '';
  if (CONTROL_OR_NEWLINE_RE.test(raw)) {
    throw httpErr(400, 'INVALID_PROJECT_NAME', '项目展示名称（projectName）不得包含换行符或控制字符。');
  }
  const trimmed = raw.trim();
  if (trimmed.length > 120) {
    throw httpErr(400, 'INVALID_PROJECT_NAME', '项目展示名称（projectName）长度不得超过 120 个字符。');
  }
  return trimmed || fallbackId;
}
const SENSITIVE_SYSTEM_PREFIXES = [
  '/etc',
  '/private/etc',
  '/System',
  '/Library',
  '/var/root',
  '/private/var/root',
  '/root',
];
const SENSITIVE_SEGMENTS = new Set([
  '.git',
  '.ssh',
  '.gnupg',
  '.aws',
  '.kube',
  '.docker',
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.git-credentials',
  'keychains',
  'node_modules',
]);

export const HUB_STARTER_BLUEPRINT_TEMPLATES = Object.freeze([
  Object.freeze({
    id: 'triage-validate-review-hitl',
    title: '分诊路由 + 受限写集执行 + 异构独立复核 + HITL 门禁',
    badge: 'Hub 标准四节点蓝图',
    recommendedFor: '含业务规则校验与受控外部落盘的领域技能族（如成本建模、架构生成）',
    summary: '只读分诊协调器委派受限写集执行节点，经异构模型只读独立复核把关后，通过 plan_approve_digest 人工门禁守护外部写副作用。',
    hasBlueprint: true,
    buildBlueprint(projectId, projectName) {
      return {
        schemaVersion: 1,
        kind: 'skill-family.orchestration-blueprint',
        blueprintId: `bp-${projectId}-triage-review-v1`,
        skillFamilyId: projectId,
        version: '0.1.0',
        title: `${projectName} · 分诊校验与独立复核编排蓝图`,
        summary: '只读分诊协调器委派受限写集执行节点，经异构模型只读独立复核把关后，通过 plan_approve_digest 人工门禁守护外部写副作用。',
        entryNodeId: 'n-triage-coordinator',
        terminalNodeIds: ['n-independent-reviewer', 'n-controlled-apply'],
        toolContracts: [
          {
            toolId: 'tool-domain-triage',
            kind: 'script',
            inputSchemaRef: null,
            outputSchemaRef: null,
            sideEffectClass: 'read_only',
            deterministic: true,
            timeoutPolicyRef: null,
            exitSemantics: [
              { code: 0, meaning: 'success' },
              { code: 2, meaning: 'needs_input' },
            ],
          },
          {
            toolId: 'tool-domain-validate',
            kind: 'script',
            inputSchemaRef: null,
            outputSchemaRef: 'schemas/validation-report.schema.json',
            sideEffectClass: 'workspace_write',
            deterministic: true,
            timeoutPolicyRef: null,
            exitSemantics: [
              { code: 0, meaning: 'success' },
              { code: 1, meaning: 'fatal' },
              { code: 2, meaning: 'needs_input' },
            ],
          },
          {
            toolId: 'tool-reference-read',
            kind: 'host_builtin',
            inputSchemaRef: null,
            outputSchemaRef: null,
            sideEffectClass: 'read_only',
            deterministic: true,
            timeoutPolicyRef: null,
            exitSemantics: [{ code: 0, meaning: 'success' }],
          },
          {
            toolId: 'tool-domain-apply',
            kind: 'script',
            inputSchemaRef: null,
            outputSchemaRef: 'schemas/apply-receipt.schema.json',
            sideEffectClass: 'external_side_effect',
            deterministic: true,
            timeoutPolicyRef: null,
            exitSemantics: [
              { code: 0, meaning: 'success' },
              { code: 2, meaning: 'needs_input' },
            ],
          },
        ],
        nodes: [
          {
            nodeId: 'n-triage-coordinator',
            executor: 'llm_session',
            role: 'coordinator',
            decisionAuthority: 'recommend',
            title: '需求分诊与边界协调节点',
            responsibility: '只读解析用户意图并拦截越界请求，严禁直接修改业务制品。',
            modelTier: 'flagship_reasoning',
            allowedHosts: ['deepseek-harness', 'claude-code', 'codex'],
            sideEffectCeiling: 'read_only',
            allowedWriteSet: [],
            allowedTools: ['tool-domain-triage', 'tool-reference-read'],
            skillBindings: [],
            isolation: { workspaceMode: 'fresh_readonly', mergeBack: 'none', contextMode: 'fresh' },
            onFailure: { route: 'abort', maxRetries: 0 },
            hostRequirements: { requiredCapabilities: ['subagent_spawn'] },
            hostFallbackPolicy: [],
            completionCriteria: [],
          },
          {
            nodeId: 'n-domain-worker',
            executor: 'llm_session',
            role: 'worker',
            decisionAuthority: 'none',
            title: '受限写集确定性校验与初稿节点',
            responsibility: '在系统级沙箱受限写集 work/** 内生成校验报告与结构化上下文证据。',
            modelTier: 'balanced_coding',
            allowedHosts: ['deepseek-harness', 'claude-code', 'codex'],
            sideEffectCeiling: 'workspace_write',
            allowedWriteSet: ['work/**'],
            allowedTools: ['tool-domain-validate', 'tool-reference-read'],
            skillBindings: [],
            isolation: { workspaceMode: 'share', mergeBack: 'coordinator_merge', contextMode: 'fresh' },
            onFailure: { route: 'n-triage-coordinator', maxRetries: 1 },
            hostRequirements: { requiredCapabilities: ['os_sandbox', 'fs_snapshot'] },
            hostFallbackPolicy: [],
            completionCriteria: [{ evidenceKey: 'ev-domain-report' }],
          },
          {
            nodeId: 'n-independent-reviewer',
            executor: 'llm_session',
            role: 'reviewer',
            decisionAuthority: 'final_veto',
            title: '异构模型只读认知独立复核员',
            responsibility: '在全新只读上下文与异构模型家族下核验业务语义与证据闭环，拥有一票否决权。',
            modelTier: 'flagship_reasoning',
            allowedHosts: ['claude-code', 'codex'],
            sideEffectCeiling: 'read_only',
            allowedWriteSet: [],
            allowedTools: ['tool-reference-read'],
            skillBindings: [],
            isolation: { workspaceMode: 'fresh_readonly', mergeBack: 'none', contextMode: 'fresh' },
            independence: {
              reviewsNodes: ['n-domain-worker'],
              requireFreshContext: true,
              requireDistinctModelFamily: true,
              forbidWriteTools: true,
            },
            onFailure: { route: 'n-triage-coordinator', maxRetries: 0 },
            hostRequirements: { requiredCapabilities: [] },
            hostFallbackPolicy: [],
            completionCriteria: [],
          },
          {
            nodeId: 'n-controlled-apply',
            executor: 'deterministic_script',
            role: 'worker',
            decisionAuthority: 'none',
            title: '人工门禁放行后确定性落盘节点',
            responsibility: '经人工摘要审批放行后调用确定性脚本完成外部受控落盘。',
            modelTier: 'deterministic_no_llm',
            allowedHosts: ['deepseek-harness', 'claude-code', 'codex'],
            sideEffectCeiling: 'external_side_effect',
            allowedWriteSet: [],
            allowedTools: ['tool-domain-apply'],
            skillBindings: [],
            isolation: { workspaceMode: 'inherit', mergeBack: 'none', contextMode: 'fresh' },
            onFailure: { route: 'n-triage-coordinator', maxRetries: 0 },
            hostRequirements: { requiredCapabilities: ['hitl_prompt'] },
            hostFallbackPolicy: [],
            completionCriteria: [],
          },
        ],
        edges: [
          {
            edgeId: 'e-triage-to-worker',
            fromNodeId: 'n-triage-coordinator',
            toNodeId: 'n-domain-worker',
            edgeKind: 'delegate_spawn',
            condition: 'route == validate',
            handoff: { contract: 'task-handoff-envelope', freeTextOnlyForbidden: true, requiredUpstreamEvidence: [] },
          },
          {
            edgeId: 'e-worker-to-reviewer',
            fromNodeId: 'n-domain-worker',
            toNodeId: 'n-independent-reviewer',
            edgeKind: 'review_submission',
            condition: null,
            handoff: { contract: 'artifact_bundle', freeTextOnlyForbidden: true, requiredUpstreamEvidence: ['ev-domain-report'] },
          },
          {
            edgeId: 'e-reviewer-to-apply',
            fromNodeId: 'n-independent-reviewer',
            toNodeId: 'n-controlled-apply',
            edgeKind: 'sequential_handoff',
            condition: 'approved_and_apply_requested',
            handoff: { contract: 'professional-conclusion', freeTextOnlyForbidden: true, requiredUpstreamEvidence: ['ev-domain-report'] },
          },
        ],
        expectedEvidence: [
          {
            evidenceKey: 'ev-domain-report',
            kind: 'artifact',
            pathPattern: 'work/report.md',
            schemaRef: 'schemas/validation-report.schema.json',
            producedBy: 'n-domain-worker',
            verifiedBy: 'n-independent-reviewer',
            critical: true,
          },
        ],
        hitlGates: [
          {
            gateId: 'gate-external-apply',
            placement: 'before_node',
            attachToNodeId: 'n-controlled-apply',
            edgeId: null,
            protocol: 'plan_approve_digest',
            coversSideEffects: ['external_side_effect'],
            approverRole: 'domain_owner',
            triggerReason: '触发外部目标文件或系统写入前必须核对摘要并获明确人工批准',
            timeoutSeconds: 600,
            onTimeout: 'block_and_wait',
            onReject: { route: 'n-triage-coordinator' },
          },
        ],
        budgetAndSafetyPolicy: {
          contextPolicy: { warnRatioBp: 4000, hardStopRatioBp: 8500, onWarn: 'warn_and_handoff' },
          maxTotalTokens: 240000,
          maxCostMicroUsd: 1200000,
          maxWallClockSeconds: 900,
          onBudgetExceeded: 'pause_for_hitl',
          sandboxPolicy: { requireOsSandbox: true, networkAccess: 'none' },
        },
      };
    },
  }),
  Object.freeze({
    id: 'deterministic-audit-gate',
    title: '只读合规扫描 + 单向专业结论独立复核',
    badge: 'Hub 只读门禁蓝图',
    recommendedFor: '只读审计、防伪造对账与门禁核验类技能族',
    summary: '全程严守零外部写入与无网沙箱边界，由确定性扫描节点产出结构化报告并交由复核节点签发单向 professional-conclusion。',
    hasBlueprint: true,
    buildBlueprint(projectId, projectName) {
      return {
        schemaVersion: 1,
        kind: 'skill-family.orchestration-blueprint',
        blueprintId: `bp-${projectId}-readonly-audit-v1`,
        skillFamilyId: projectId,
        version: '0.1.0',
        title: `${projectName} · 只读合规扫描与单向结论蓝图`,
        summary: '全程严守零外部写入与无网沙箱边界，由确定性扫描节点产出结构化报告并交由复核节点签发单向 professional-conclusion。',
        entryNodeId: 'n-scan-worker',
        terminalNodeIds: ['n-conclusion-reviewer'],
        toolContracts: [
          {
            toolId: 'tool-static-scan',
            kind: 'script',
            inputSchemaRef: null,
            outputSchemaRef: 'schemas/scan-report.schema.json',
            sideEffectClass: 'workspace_write',
            deterministic: true,
            timeoutPolicyRef: null,
            exitSemantics: [
              { code: 0, meaning: 'success' },
              { code: 1, meaning: 'fatal' },
            ],
          },
          {
            toolId: 'tool-report-read',
            kind: 'host_builtin',
            inputSchemaRef: null,
            outputSchemaRef: null,
            sideEffectClass: 'read_only',
            deterministic: true,
            timeoutPolicyRef: null,
            exitSemantics: [{ code: 0, meaning: 'success' }],
          },
        ],
        nodes: [
          {
            nodeId: 'n-scan-worker',
            executor: 'deterministic_script',
            role: 'worker',
            decisionAuthority: 'none',
            title: '确定性合规扫描与证据归集节点',
            responsibility: '只读扫描目标工作区并将机器报告写入隔离输出目录 .runs/**。',
            modelTier: 'deterministic_no_llm',
            allowedHosts: ['deepseek-harness', 'claude-code', 'codex'],
            sideEffectCeiling: 'workspace_write',
            allowedWriteSet: ['.runs/**'],
            allowedTools: ['tool-static-scan'],
            skillBindings: [],
            isolation: { workspaceMode: 'share', mergeBack: 'coordinator_merge', contextMode: 'fresh' },
            onFailure: { route: 'abort', maxRetries: 0 },
            hostRequirements: { requiredCapabilities: ['os_sandbox'] },
            hostFallbackPolicy: [],
            completionCriteria: [{ evidenceKey: 'ev-scan-conclusion' }],
          },
          {
            nodeId: 'n-conclusion-reviewer',
            executor: 'llm_session',
            role: 'reviewer',
            decisionAuthority: 'final_veto',
            title: '单向专业结论独立复核节点',
            responsibility: '核验扫描范围、局限性披露与哈希绑定完整性，拒绝任何未实测通过声明。',
            modelTier: 'flagship_reasoning',
            allowedHosts: ['claude-code', 'codex'],
            sideEffectCeiling: 'read_only',
            allowedWriteSet: [],
            allowedTools: ['tool-report-read'],
            skillBindings: [],
            isolation: { workspaceMode: 'fresh_readonly', mergeBack: 'none', contextMode: 'fresh' },
            independence: {
              reviewsNodes: ['n-scan-worker'],
              requireFreshContext: true,
              requireDistinctModelFamily: true,
              forbidWriteTools: true,
            },
            onFailure: { route: 'abort', maxRetries: 0 },
            hostRequirements: { requiredCapabilities: [] },
            hostFallbackPolicy: [],
            completionCriteria: [],
          },
        ],
        edges: [
          {
            edgeId: 'e-scan-to-review',
            fromNodeId: 'n-scan-worker',
            toNodeId: 'n-conclusion-reviewer',
            edgeKind: 'review_submission',
            condition: null,
            handoff: {
              contract: 'professional-conclusion',
              freeTextOnlyForbidden: true,
              requiredUpstreamEvidence: ['ev-scan-conclusion'],
            },
          },
        ],
        expectedEvidence: [
          {
            evidenceKey: 'ev-scan-conclusion',
            kind: 'professional_conclusion',
            pathPattern: '.runs/conclusion.json',
            schemaRef: null,
            producedBy: 'n-scan-worker',
            verifiedBy: 'n-conclusion-reviewer',
            critical: true,
          },
        ],
        hitlGates: [],
        budgetAndSafetyPolicy: {
          contextPolicy: { warnRatioBp: 4000, hardStopRatioBp: 8000, onWarn: 'warn_and_handoff' },
          maxTotalTokens: 120000,
          maxCostMicroUsd: 600000,
          maxWallClockSeconds: 600,
          onBudgetExceeded: 'abort',
          sandboxPolicy: { requireOsSandbox: true, networkAccess: 'none' },
        },
      };
    },
  }),
  Object.freeze({
    id: 'foundation-minimal-skeleton',
    title: '纯 Foundation 最小合规骨架（无预设编排蓝图）',
    badge: 'Foundation 原生骨架',
    recommendedFor: '单会话轻量工具技能族或自定义编排起步项目',
    summary: '直接调用 Foundation 官方脚手架生成闭世界工程骨架与技能入口，不预置多节点编排蓝图。',
    hasBlueprint: false,
    buildBlueprint() {
      return null;
    },
  }),
]);

function httpErr(statusCode, code, message) {
  return Object.assign(new Error(message), { statusCode, code });
}

function isWithinDir(candidateReal, baseReal) {
  if (candidateReal === baseReal) return true;
  const rel = path.relative(baseReal, candidateReal);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

async function computeSafeAllowedParentRoots(workspaceRoot, allowedRoots = []) {
  const wsReal = await realpath(path.resolve(workspaceRoot));
  const homeReal = await realpath(homedir()).catch(() => homedir());
  const tmpReal = await realpath(tmpdir()).catch(() => tmpdir());
  const out = [wsReal];

  const immediateParent = path.dirname(wsReal);
  if (
    immediateParent &&
    immediateParent !== '/' &&
    immediateParent !== homeReal &&
    immediateParent !== tmpReal &&
    immediateParent !== path.dirname(tmpReal) &&
    !SENSITIVE_SYSTEM_PREFIXES.some(p => immediateParent === p || immediateParent.startsWith(`${p}/`))
  ) {
    out.push(immediateParent);
  }

  for (const extra of allowedRoots || []) {
    if (typeof extra !== 'string' || !extra.trim()) continue;
    try {
      const r = await realpath(path.resolve(extra));
      if (!out.includes(r)) out.push(r);
    } catch {
      // ignore non-existent extra root
    }
  }
  return { wsReal, allowedParentReals: out };
}

export async function resolveWizardTargetLocation({
  workspaceRoot,
  parentDir = '..',
  projectId,
  allowedRoots = [],
}) {
  if (typeof projectId !== 'string' || !KEBAB_ID_RE.test(projectId.trim())) {
    throw httpErr(400, 'INVALID_PROJECT_ID', '项目标识（projectId）必须为小写短横线格式（例如 my-domain-skill）。');
  }
  const cleanId = projectId.trim();
  const rawParent = typeof parentDir === 'string' && parentDir.trim() ? parentDir.trim() : '..';
  if (rawParent.includes('\0')) {
    throw httpErr(400, 'INVALID_PARENT_DIR', '父目录路径包含非法空字节。');
  }

  const { wsReal, allowedParentReals } = await computeSafeAllowedParentRoots(workspaceRoot, allowedRoots);
  const candidateParentAbs = path.isAbsolute(rawParent)
    ? path.resolve(rawParent)
    : path.resolve(wsReal, rawParent);

  for (const prefix of SENSITIVE_SYSTEM_PREFIXES) {
    if (candidateParentAbs === prefix || candidateParentAbs.startsWith(`${prefix}/`)) {
      throw httpErr(403, 'SENSITIVE_PATH_FORBIDDEN', '禁止在受保护系统目录下创建项目。');
    }
  }

  let parentStat;
  try {
    parentStat = await lstat(candidateParentAbs);
  } catch {
    throw httpErr(400, 'PARENT_NOT_FOUND', '指定的父目录尚不存在，请先选择已存在的本地工作区目录。');
  }
  if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
    throw httpErr(400, 'PARENT_NOT_PLAIN_DIRECTORY', '父目录必须是普通本地目录（拒绝软链接或非目录路径）。');
  }

  const parentReal = await realpath(candidateParentAbs);
  for (const prefix of SENSITIVE_SYSTEM_PREFIXES) {
    if (parentReal === prefix || parentReal.startsWith(`${prefix}/`)) {
      throw httpErr(403, 'SENSITIVE_PATH_FORBIDDEN', '禁止在受保护系统目录下创建项目。');
    }
  }
  const segments = parentReal.split(path.sep).filter(Boolean);
  if (segments.some(seg => SENSITIVE_SEGMENTS.has(seg))) {
    throw httpErr(403, 'SENSITIVE_SEGMENT_FORBIDDEN', '目标父目录包含敏感凭据或缓存路径段，已拒绝访问。');
  }
  if (!allowedParentReals.some(base => isWithinDir(parentReal, base))) {
    throw httpErr(
      403,
      'PARENT_OUTSIDE_ALLOWED_ROOTS',
      '目标父目录超出当前 Studio 工作区允许创建的目录边界（仅允许当前目录、直接上级工作区或显式授权目录）。',
    );
  }

  const targetAbs = path.join(parentReal, cleanId);
  let targetState = 'not_created_yet';
  let existingEntryCount = 0;
  try {
    const tStat = await lstat(targetAbs);
    if (tStat.isSymbolicLink() || !tStat.isDirectory()) {
      targetState = 'not_plain_directory';
    } else {
      const entries = await readdir(targetAbs);
      existingEntryCount = entries.length;
      targetState = entries.length === 0 ? 'empty_directory' : 'non_empty_refused';
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      throw httpErr(400, 'TARGET_STAT_FAILED', `无法检查目标路径状态：${err?.code || 'UNKNOWN'}`);
    }
  }

  const relFromWs = path.relative(wsReal, targetAbs).split(path.sep).join('/');
  const portableDisplayPath = relFromWs && !relFromWs.startsWith('../..') && !path.isAbsolute(relFromWs)
    ? relFromWs
    : sanitizePublicText(targetAbs);

  return {
    wsReal,
    parentReal,
    targetAbs,
    portableDisplayPath,
    targetState,
    existingEntryCount,
    targetReady: targetState === 'not_created_yet' || targetState === 'empty_directory',
  };
}

function buildOverlayFiles({
  projectId,
  projectName,
  profileId = 'generic',
  template,
  seedArtifactGraph = true,
}) {
  const overlays = [];
  let blueprintDigestSha256 = null;

  if (profileId === 'docs') {
    overlays.push({
      path: 'mkdocs.yml',
      fileClass: 'handwritten',
      requiresRelock: true,
      content: [
        `site_name: ${JSON.stringify(projectName)}`,
        'theme:',
        '  name: material',
        'nav:',
        '  - Home: index.md',
        '  - Help: help.md',
        '  - Setup: setup.md',
        '  - Quickstart: quickstart.md',
        '  - Git lifecycle: git-lifecycle.md',
        '  - Architecture: architecture.md',
        '',
      ].join('\n'),
    });
  }

  if (template.hasBlueprint) {
    const bpDoc = template.buildBlueprint(projectId, projectName);
    const bpSchema = findSchemaByObject('orchestration-blueprint');
    const validation = validateContractDocument(bpDoc, { schemaId: bpSchema.$id });
    if (!validation.valid) {
      throw httpErr(
        500,
        'BLUEPRINT_TEMPLATE_SCHEMA_INVALID',
        `起步编排蓝图未通过 orchestration-blueprint 契约校验：${validation.errorCode || 'INVALID'}`,
      );
    }
    blueprintDigestSha256 = digestDocument(bpDoc);
    overlays.push({
      path: 'docs/orchestration-blueprint.json',
      fileClass: 'handwritten',
      requiresRelock: false,
      content: `${JSON.stringify(bpDoc, null, 2)}\n`,
    });
  }

  const skillDesc = `${projectName} 领域技能入口。当用户请求执行 ${projectName} 相关业务分析、受控校验或结构化交付时加载本技能。`;
  const skillMdLines = [
    '---',
    `name: ${JSON.stringify(projectId)}`,
    `description: ${JSON.stringify(skillDesc)}`,
    '---',
    '',
    `# ${projectName}`,
    '',
    '## 一、业务目标与触发边界',
    '',
    `- **技能标识**：\`${projectId}\``,
    `- **起步模板**：${template.title}`,
    ...(blueprintDigestSha256
      ? [`- **编排蓝图契约**：[docs/orchestration-blueprint.json](../../docs/orchestration-blueprint.json)（\`sha256:${blueprintDigestSha256.slice(0, 16)}…\`）`]
      : []),
    '- **单一真源声明**：工程与目录真源以根级 [SOURCE-OF-TRUTH.md](../../SOURCE-OF-TRUTH.md) 为唯一权威声明。',
    '',
    '## 二、推荐执行步骤',
    '',
    '1. 先只读核实用户输入与目标仓库上下文，确认无越界路径与未授权外部副作用；',
    '2. 调用包内确定性脚本完成校验或计算，不在自然语言里臆造未经工具核验的结论；',
    '3. 若涉及外部系统写入或发布动作，必须先输出规范化摘要并取得明确人工批准（HITL）。',
    '',
    ...(seedArtifactGraph ? ['<!-- @feature FEAT001 -->', '<!-- @scenario S-001 -->', ''] : []),
  ];
  overlays.push({
    path: `skills/${projectId}/SKILL.md`,
    fileClass: 'handwritten',
    requiresRelock: false,
    content: skillMdLines.join('\n'),
  });

  if (seedArtifactGraph) {
    overlays.push(
      {
        path: 'artifact-graph.config.yaml',
        fileClass: 'handwritten',
        requiresRelock: true,
        content: [
          'types:',
          '  feature:',
          '    paths:',
          '      - artifacts/prd/features/**/*.md',
          '    displayName: 功能特性',
          '    role: feature',
          '    layer: prd',
          '  design:',
          '    paths:',
          '      - artifacts/design/**/*.md',
          '    displayName: 架构设计',
          '    role: design',
          '    layer: design',
          '  scenario:',
          '    paths:',
          '      - artifacts/scenarios/**/*.md',
          '    displayName: 场景剧本',
          '    role: scenario',
          '    layer: scenario',
          '  test:',
          '    paths:',
          `      - skills/${projectId}/SKILL.md`,
          `      - packages/${projectId}/src/**/*.mjs`,
          `      - packages/${projectId}/test/**/*.mjs`,
          '    displayName: 代码与技能追溯',
          '    role: context',
          '    layer: verification',
          'idPatterns:',
          '  feature: ^FEAT\\d+$',
          '  design: ^[A-Za-z0-9._-]+$',
          '  scenario: ^S-\\d+$',
          '  test: ^.+\\.(mjs|md)$',
          'relationFields:',
          '  feature:',
          '    - scenarios',
          '    - design_docs',
          '  design:',
          '    - related_features',
          '    - related_scenarios',
          '  scenario:',
          '    - 关联功能',
          'allowedEdges:',
          '  - { from: feature, to: scenario, kind: covers }',
          '  - { from: feature, to: design, kind: references }',
          '  - { from: design, to: feature, kind: references }',
          '  - { from: design, to: scenario, kind: references }',
          '  - { from: scenario, to: feature, kind: references }',
          '  - { from: test, to: feature, kind: verifies }',
          '  - { from: test, to: scenario, kind: verifies }',
          '  - { from: implementation, to: feature, kind: implements }',
          '  - { from: implementation, to: scenario, kind: implements }',
          '  - { from: implementation, to: design, kind: implements }',
          'forbiddenEdges: []',
          'statuses:',
          '  - planned',
          '  - active',
          '  - verified',
          'statusViews:',
          '  planned: planned',
          '  active: current',
          '  verified: current',
          'context:',
          '  universal_baseline: false',
          '',
        ].join('\n'),
      },
      {
        path: 'artifacts/prd/features/FEAT001-initial-capability.md',
        fileClass: 'handwritten',
        requiresRelock: true,
        content: [
          '---',
          'id: FEAT001',
          `title: ${JSON.stringify(`${projectName} 核心业务能力`)}`,
          'status: active',
          'scenarios:',
          '  - S-001',
          'design_docs:',
          '  - design-initial-architecture',
          '---',
          '',
          `# FEAT001 · ${projectName} 核心业务能力`,
          '',
          `基于 Hub 模板「${template.title}」初始化的首个可验收特性节点，后续可按实际业务域扩展需求与测试锁。`,
          '',
        ].join('\n'),
      },
      {
        path: 'artifacts/scenarios/S-001-initial-scenario.md',
        fileClass: 'handwritten',
        requiresRelock: true,
        content: [
          '---',
          'id: S-001',
          `title: ${JSON.stringify(`${projectName} 最小端到端正常路径验收`)}`,
          'status: active',
          '---',
          '',
          `## S-001：${projectName} 最小端到端正常路径验收`,
          '',
          '**关联功能**：FEAT001',
          '',
          '### 前提条件',
          '',
          `- 已在受控工作区加载 \`${projectId}\` 技能入口与 Foundation 契约底座。`,
          '',
          '### 触发动作',
          '',
          '- 输入最小代表性业务样例并执行确定性校验。',
          '',
          '### 预期结果',
          '',
          '- 输出符合契约的结构化结果，且零未授权外部副作用。',
          '',
        ].join('\n'),
      },
      {
        path: 'artifacts/design/design-initial-architecture.md',
        fileClass: 'handwritten',
        requiresRelock: true,
        content: [
          '---',
          'id: design-initial-architecture',
          `title: ${JSON.stringify(`${projectName} 初始架构与契约边界设计`)}`,
          'status: active',
          'related_features:',
          '  - FEAT001',
          'related_scenarios:',
          '  - S-001',
          '---',
          '',
          `# ${projectName} 初始架构与契约边界设计`,
          '',
          '- **底座版本**：`skill-family-engineering-kit@' + KIT_VERSION + '`',
          `- **起步模板**：\`${template.id}\`（${template.title}）`,
          ...(blueprintDigestSha256
            ? [`- **编排蓝图摘要**：\`sha256:${blueprintDigestSha256}\`（位于 \`docs/orchestration-blueprint.json\`）`]
            : []),
          '',
        ].join('\n'),
      },
    );
  }

  return { overlays, blueprintDigestSha256 };
}

export async function listStudioWizardCatalog({ root = '.', allowedRoots = [] } = {}) {
  const profilesRoot = bundledProfilesRoot();
  const rawProfiles = await listLicensingProfiles(profilesRoot);
  const { wsReal, allowedParentReals } = await computeSafeAllowedParentRoots(root, allowedRoots);
  const parentAllowed = allowedParentReals.includes(path.dirname(wsReal));

  return {
    ok: true,
    foundationVersion: KIT_VERSION,
    defaultParentDir: parentAllowed ? '..' : '.',
    templates: HUB_STARTER_BLUEPRINT_TEMPLATES.map(t => ({
      id: t.id,
      title: t.title,
      badge: t.badge,
      recommendedFor: t.recommendedFor,
      summary: t.summary,
      hasBlueprint: t.hasBlueprint,
    })),
    licensingProfiles: rawProfiles.map(p => ({
      key: `${p.id}/${p.variant}`,
      id: p.id,
      variant: p.variant,
      spdx: p.spdx,
      authors: p.authors,
      label: `${p.id}${p.variant !== 'default' ? ` (${p.variant})` : ''} · ${p.spdx}`,
    })),
  };
}

export async function previewStudioTemplateScaffold({
  workspaceRoot = '.',
  parentDir = '..',
  projectId,
  projectName,
  templateId = 'triage-validate-review-hitl',
  profileId = 'generic',
  licensingProfile = 'open-source',
  licensingVariant = 'default',
  seedArtifactGraph = true,
  allowedRoots = [],
} = {}) {
  const template = HUB_STARTER_BLUEPRINT_TEMPLATES.find(t => t.id === templateId);
  if (!template) {
    throw httpErr(400, 'UNKNOWN_WIZARD_TEMPLATE', `未知的起步模板标识：${String(templateId)}`);
  }

  const location = await resolveWizardTargetLocation({
    workspaceRoot,
    parentDir,
    projectId,
    allowedRoots,
  });

  const safeProjectName = normalizeSafeSingleLineName(projectName, String(projectId).trim());

  let normalized;
  let skeleton;
  try {
    normalized = normalizeSkeletonInputs({
      projectId: String(projectId).trim(),
      projectName: safeProjectName,
      profileId,
      licensingProfile,
      licensingVariant,
      rootBasename: String(projectId).trim(),
    });
    skeleton = await describeSkeletonFiles({
      ...normalized,
      profilesRoot: bundledProfilesRoot(),
    });
  } catch (err) {
    throw httpErr(400, err?.code || 'INVALID_SKELETON_INPUTS', err?.message || '脚手架参数校验未通过。');
  }

  const { overlays, blueprintDigestSha256 } = buildOverlayFiles({
    projectId: normalized.projectId,
    projectName: normalized.projectName,
    profileId: normalized.profileId,
    template,
    seedArtifactGraph: seedArtifactGraph !== false,
  });

  const overlayPathSet = new Set(overlays.map(o => o.path));
  const combinedFiles = [
    ...skeleton.files
      .filter(f => !overlayPathSet.has(f.path))
      .map(f => ({
        path: f.path,
        fileClass: f.fileClass,
        source: 'foundation-scaffold',
        sha256: digestBytes(Buffer.from(f.content, 'utf8')),
        bytes: Buffer.byteLength(f.content, 'utf8'),
      })),
    ...overlays.map(o => ({
      path: o.path,
      fileClass: o.fileClass,
      source: 'hub-template-overlay',
      sha256: digestBytes(Buffer.from(o.content, 'utf8')),
      bytes: Buffer.byteLength(o.content, 'utf8'),
    })),
  ];

  const planDigest = digestDocument({
    schemaVersion: 1,
    kind: 'skill-family-studio.wizard-scaffold-plan',
    foundationVersion: KIT_VERSION,
    project: normalized,
    templateId: template.id,
    seedArtifactGraph: seedArtifactGraph !== false,
    targetDisplayPath: location.portableDisplayPath,
    blueprintDigestSha256,
    files: combinedFiles.map(f => ({ path: f.path, fileClass: f.fileClass, sha256: f.sha256 })),
  });

  return {
    ok: true,
    foundationVersion: KIT_VERSION,
    project: normalized,
    template: {
      id: template.id,
      title: template.title,
      hasBlueprint: template.hasBlueprint,
      blueprintDigestSha256,
    },
    seedArtifactGraph: seedArtifactGraph !== false,
    target: {
      displayPath: location.portableDisplayPath,
      state: location.targetState,
      existingEntryCount: location.existingEntryCount,
      ready: location.targetReady,
    },
    counts: {
      totalFiles: combinedFiles.length,
      foundationManaged: combinedFiles.filter(f => f.fileClass === 'managed').length,
      handwritten: combinedFiles.filter(f => f.fileClass === 'handwritten').length,
      overlayFiles: overlays.length,
    },
    planDigest,
    files: combinedFiles,
  };
}

export async function executeStudioTemplateScaffold({
  workspaceRoot = '.',
  parentDir = '..',
  projectId,
  projectName,
  templateId = 'triage-validate-review-hitl',
  profileId = 'generic',
  licensingProfile = 'open-source',
  licensingVariant = 'default',
  seedArtifactGraph = true,
  expectedPlanDigest,
  hitlConfirmed = false,
  allowedRoots = [],
} = {}) {
  if (hitlConfirmed !== true) {
    throw httpErr(400, 'HITL_CONFIRMATION_REQUIRED', '缺少人工显式确认（hitlConfirmed: true），已拒绝在磁盘创建项目。');
  }
  if (typeof expectedPlanDigest !== 'string' || !/^[0-9a-f]{64}$/.test(expectedPlanDigest.trim())) {
    throw httpErr(400, 'PLAN_DIGEST_REQUIRED', '缺少有效的 64 位十六进制 expectedPlanDigest 预演摘要。');
  }

  const preview = await previewStudioTemplateScaffold({
    workspaceRoot,
    parentDir,
    projectId,
    projectName,
    templateId,
    profileId,
    licensingProfile,
    licensingVariant,
    seedArtifactGraph,
    allowedRoots,
  });

  if (preview.planDigest !== expectedPlanDigest.trim()) {
    throw httpErr(
      409,
      'PLAN_DIGEST_MISMATCH',
      '当前提交参数对应的写集摘要与已确认的 expectedPlanDigest 不一致，请重新预演后再确认执行。',
    );
  }

  const location = await resolveWizardTargetLocation({
    workspaceRoot,
    parentDir,
    projectId: preview.project.projectId,
    allowedRoots,
  });
  if (!location.targetReady) {
    throw httpErr(
      409,
      'TARGET_NOT_EMPTY',
      `目标路径不可创建骨架（当前状态：${location.targetState}，已有条目 ${location.existingEntryCount} 个）；脚手架严格只写入空目录，未改动任何现有文件。`,
    );
  }

  const template = HUB_STARTER_BLUEPRINT_TEMPLATES.find(t => t.id === templateId);
  const scaffoldResult = await scaffoldTarget({
    root: location.targetAbs,
    projectId: preview.project.projectId,
    projectName: preview.project.projectName,
    profileId: preview.project.profileId,
    licensingProfile: preview.project.licensingProfile,
    licensingVariant: preview.project.licensingVariant,
    profilesRoot: bundledProfilesRoot(),
  });

  const targetReal = await realpath(location.targetAbs);
  const { overlays, blueprintDigestSha256 } = buildOverlayFiles({
    projectId: preview.project.projectId,
    projectName: preview.project.projectName,
    profileId: preview.project.profileId,
    template,
    seedArtifactGraph: seedArtifactGraph !== false,
  });

  for (const ov of overlays) {
    await writeFileAtomic(targetReal, ov.path, ov.content);
  }

  let relockReport = null;
  if (overlays.some(ov => ov.requiresRelock)) {
    relockReport = await runRelock({ root: targetReal });
  }

  const coreCheck = await runCoreCheck({ root: targetReal, allowGitSpawn: false });
  if (!coreCheck.ok) {
    throw httpErr(
      500,
      'SCAFFOLD_CORE_CHECK_FAILED',
      `新建项目未通过 Foundation 闭世界门禁核验：${coreCheck.findings.map(f => f.kind).join(', ')}`,
    );
  }

  return {
    ok: true,
    foundationVersion: KIT_VERSION,
    project: preview.project,
    templateId: template.id,
    seedArtifactGraph: seedArtifactGraph !== false,
    blueprintDigestSha256,
    planDigest: preview.planDigest,
    targetReal,
    targetDisplayPath: location.portableDisplayPath,
    scaffoldClosureDigest: scaffoldResult.closure?.digest || null,
    relockVersion: relockReport?.lock?.lockVersion ?? 1,
    coreCheckOk: true,
    writtenFileCount: preview.counts.totalFiles,
  };
}
