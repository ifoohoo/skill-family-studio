// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027
// 入口 ③：存量仓库体检与有序整改队列（rollout-matrix + artifact-graph validate + version-lock audit）。

import { homedir } from 'node:os';
import { basename } from 'node:path';
import {
  VERSION_LOCK_PATH,
  auditVersionLock,
  checkProjectProfilePacks,
  diagnoseProjectConfig,
  isVersionLockIssueBlocking,
  loadConfig,
  scanArtifacts,
  validateGraph,
} from 'artifact-graph';
import { sanitizePublicText } from '../markdown-render.mjs';
import { probeBootstrapRolloutMatrix } from '../rollout-matrix-inspector.mjs';
import { projectA2Value } from '../i18n/a2-projection.mjs';
import { resolveVersionLockRefreshArgs } from './shared.mjs';

/**
 * 入口 ③：存量仓库体检与有序整改队列（rollout-matrix + artifact-graph validate + version-lock audit）。
 */
async function buildOrderedRemediationQueueCore({
  repoReal,
  repoRecord = null,
  homeDir = homedir(),
} = {}) {
  if (!repoReal) {
    return { ok: true, steps: [], summary: { totalSteps: 0, pendingSteps: 0, blockingIssues: 0 } };
  }

  const publicName = repoRecord?.publicName || repoRecord?.name || basename(repoReal);
  const ring = repoRecord?.ring || (repoRecord?.repoRole === 'portfolio' ? 'core' : 'method');
  const probeInput = [{
    id: repoRecord?.id || publicName,
    publicName,
    ring,
    ringBadge: { ring, label: ring === 'core' ? '内环核心' : '业务仓', tone: 'indigo' },
    studioRepoId: repoRecord?.id || null,
    live: {
      existsOnDisk: true,
      realPath: repoReal,
      sourceVersion: { version: null },
      locksAndReceipt: null,
    },
  }];

  const [matrix, cfgDiag, profileCheck] = await Promise.all([
    probeBootstrapRolloutMatrix(probeInput, { homeDir }),
    diagnoseProjectConfig(repoReal).catch(() => ({ exists: false, errors: [], warnings: [] })),
    checkProjectProfilePacks(repoReal).catch(() => ({ configExists: false, configured: false, valid: false, errors: [], warnings: [] })),
  ]);

  let validateIssues = [];
  let lockAudit = { ok: true, issues: [] };
  if (cfgDiag.exists) {
    try {
      const schema = await loadConfig(repoReal);
      const graph = await scanArtifacts(repoReal, schema);
      validateIssues = validateGraph(graph, schema) || [];
      lockAudit = await auditVersionLock(repoReal, undefined, graph, schema);
    } catch (err) {
      validateIssues = [{ severity: 'error', code: 'GRAPH_LOAD_FAILED', message: sanitizePublicText(err?.message || '图谱加载失败'), path: 'artifact-graph.config.yaml' }];
    }
  }

  const row = matrix.rows[0] || { cells: {}, archetype: 'skill-family', archetypeLabel: '技能族工程' };
  const cells = row.cells || {};
  const blockingLockIssues = (lockAudit.issues || []).filter(i => isVersionLockIssueBlocking(i, { strictMissingLock: true }));
  const errorValidateIssues = validateIssues.filter(i => (i.severity || 'error') === 'error');

  const steps = [];
  const pushStep = item => {
    steps.push({
      stepNumber: steps.length + 1,
      ...item,
    });
  };

  if (!cfgDiag.exists || errorValidateIssues.length > 0) {
    pushStep({
      id: 'fix-graph-validate',
      title: cfgDiag.exists ? `修复图谱静态校验问题（${errorValidateIssues.length} 项）` : '初始化 artifact-graph.config.yaml 图谱配置',
      columnId: 'active_profile_clean',
      status: 'pending',
      priority: 'P0',
      why: 'artifact-graph.config.yaml 是制品入图与上下游追溯的唯一入口；图谱校验报错会阻断版本锁、对齐总览与测试收据核验。',
      howAiHelps: '点击右侧立即运行 `artifact-graph validate` 定位精确路径与错误码，或通过入口 ② 一键写入标准 profilePacks 配置。',
      lightsUpColumn: '2. 图谱与画像',
      lightsUpLabel: '🟢 图谱净 — 已接画像',
      actionId: 'artifact_validate',
      entryJump: cfgDiag.exists ? null : 'profiles',
      evidencePaths: errorValidateIssues.slice(0, 4).map(i => sanitizePublicText(i.path || 'artifact-graph.config.yaml')),
      idePrompt: `请对仓库 ${publicName} 运行 \`npx artifact-graph validate --root .\`，逐条修复图谱结构或悬空引用错误并重新校验至 0 项问题。`,
    });
  }

  const profileCell = cells.active_profile_clean;
  if (!profileCell || profileCell.status !== 'verified' || !profileCheck.configured || blockingLockIssues.length > 0) {
    const missingLock = !profileCell?.metrics?.lockPresent || blockingLockIssues.length > 0;
    const missingProfile = !profileCell?.metrics?.hasProjectProfile || !profileCheck.configured;
    const lockRefreshCmd = `artifact-graph ${(await resolveVersionLockRefreshArgs(repoReal, { lockPath: VERSION_LOCK_PATH, rootFlagValue: '.' })).join(' ')}`;
    pushStep({
      id: 'remediate-profile-and-lock',
      title: missingProfile && missingLock
        ? '补齐项目画像（artifact-profiles / profilePacks）并刷新追溯版本锁'
        : (missingLock ? `刷新追溯版本锁（${blockingLockIssues.length} 项过期或缺失）` : '绑定项目领域画像包（profilePacks）'),
      columnId: 'active_profile_clean',
      status: profileCell?.status === 'partial' ? 'partial' : 'pending',
      priority: 'P0',
      why: '声明项目画像包能锁定 4D 制品清单与技能路由边界；版本锁确保代码/测试变更后能被机器确定性核验。',
      howAiHelps: missingProfile
        ? '切到「入口 ② 问答式画像选型」回答 2 个大白话问题即可生成并应用画像；随后一键在执行抽屉刷新版本锁。'
        : `点击按钮在当前窗口执行 \`${lockRefreshCmd}\` 自动重算 SHA-256 摘要锁。`,
      lightsUpColumn: '2. 图谱与画像',
      lightsUpLabel: '🟢 图谱净 — 已接画像',
      actionId: missingLock ? 'version_lock_refresh' : 'artifact_validate',
      entryJump: missingProfile ? 'profiles' : null,
      evidencePaths: [
        'artifact-graph.config.yaml',
        ...(profileCell?.metrics?.hasProjectProfile ? ['artifact-profiles/project.yaml'] : []),
        ...blockingLockIssues.slice(0, 3).map(i => sanitizePublicText(i.path || i.edge || VERSION_LOCK_PATH)),
      ],
      idePrompt: `请为 ${publicName} 配置匹配的 \`artifact-profiles/project.yaml\` 与 \`profilePacks\`，再运行 \`npx ${lockRefreshCmd}\` 并通过 \`version-lock audit --strict-missing-lock\`。`,
    });
  }

  const hostCell = cells.dual_host_mount;
  if (hostCell && hostCell.status !== 'not_applicable' && hostCell.status !== 'verified') {
    pushStep({
      id: 'remediate-dual-host',
      title: '补齐多宿主源包投影与本地挂载（Antigravity 与 DeepSeek Harness）',
      columnId: 'dual_host_mount',
      status: hostCell.status,
      priority: 'P1',
      why: '只有当源包同时包含规范化 `plugin.json` + `skills/` 且本机 Antigravity 与 DeepSeek Harness 挂载就绪时，跨宿主调用才不会出现命令漂移。',
      howAiHelps: '在 IDE 中让助手运行 `pnpm run build` 生成多宿主投影，或将插件目录软链/安装至本机插件根目录。',
      lightsUpColumn: '1. 双宿主挂载',
      lightsUpLabel: '🟢 源包与双端就绪',
      actionId: null,
      evidencePaths: hostCell.evidencePaths || [],
      idePrompt: `请为 ${publicName} 检查并补齐根级或包级 \`plugin.json\` + \`skills/**/SKILL.md\` 多宿主投影，并验证 Antigravity 与 DeepSeek Harness 宿主挂载可读取。`,
    });
  }

  const skillCell = cells.skill_four_questions;
  if (skillCell && skillCell.status !== 'not_applicable' && skillCell.status !== 'verified') {
    pushStep({
      id: 'remediate-skill-four-questions',
      title: '完善 SKILL.md 中文描述、宿主中立表述与四问结构',
      columnId: 'skill_four_questions',
      status: skillCell.status,
      priority: 'P1',
      why: 'SKILL.md 缺少中文 description、写死单一宿主限制或缺失“适用边界 / 输入输出 / 执行步骤 / 校验判据”四问时，模型容易误触发或漏校验。',
      howAiHelps: '可用入口 ① 从现有 SKILL.md 逆推出需求与 GWT 场景，再对照四问模板补全 SKILL.md 章节。',
      lightsUpColumn: '3. 技能四问',
      lightsUpLabel: '🟢 全量达标',
      actionId: 'sop_reverse_preview',
      entryJump: 'sop-reverse',
      evidencePaths: skillCell.evidencePaths || [],
      idePrompt: `请检查 ${publicName} 的全部 \`SKILL.md\`，确保 frontmatter \`description\` 为自然中文、正文保持宿主中立，并补齐“适用与边界 / 输入与输出 / 执行步骤 / 校验判据与失败处理”四问结构。`,
    });
  }

  const storyCell = cells.story_scenario_chain;
  if (!storyCell || storyCell.status !== 'verified') {
    pushStep({
      id: 'remediate-story-scenario',
      title: '补齐「需求、用户故事与 GWT 验收场景」三层链路',
      columnId: 'story_scenario_chain',
      status: storyCell?.status || 'pending',
      priority: 'P1',
      why: '没有用户故事与 Given-When-Then 场景，后续测试与审阅就没有客观业务判据，无法证明做对了用户要的功能。',
      howAiHelps: '切到「入口 ① SOP/对话草稿逆推」，粘贴草稿或选择现有 `SKILL.md`，一键生成并写入规范化候选需求、故事与 GWT 场景。',
      lightsUpColumn: '4. 诉求故事场景',
      lightsUpLabel: '🟢 诉求、故事与场景齐备',
      actionId: 'sop_reverse_preview',
      entryJump: 'sop-reverse',
      evidencePaths: storyCell?.evidencePaths || [],
      idePrompt: `请使用 \`user-story\` 的 \`sop-reverse.mjs\` 为 ${publicName} 逆推并整理规范化的需求条目、用户故事（角色/行动/价值）以及含前提条件/触发动作/预期结果的 GWT 场景剧本。`,
    });
  }

  const cnCell = cells.chinese_expression;
  if (!cnCell || cnCell.status !== 'verified') {
    pushStep({
      id: 'remediate-chinese-expression',
      title: '定稿中文表达、绑定 agent-methods.yaml 并核销审阅覆盖',
      columnId: 'chinese_expression',
      status: cnCell?.status || 'pending',
      priority: 'P2',
      why: '文档处于 `proposed/captured` 草稿态、缺少 `agent-methods.yaml`（`shuorenhua`）或未覆盖审阅摘要时，易出现翻译腔或未定稿语义漂移。',
      howAiHelps: '在控制台先运行语义分流体检识别润色 vs 实质改动；中文表达润色请在 IDE 中调用 `humanize-rewrite`（`shuorenhua`）定稿。',
      lightsUpColumn: '5. 中文表达',
      lightsUpLabel: '🟢 定稿已核销',
      actionId: 'semantic_triage',
      evidencePaths: cnCell?.evidencePaths || [],
      idePrompt: `请为 ${publicName} 配置 \`agent-methods.yaml\`（\`shuorenhua\`），将 \`proposed/captured\` 制品定稿为自然专业中文并完成独立审阅覆盖。`,
    });
  }

  const testCell = cells.test_design_receipt;
  if (!testCell || testCell.status !== 'verified') {
    const needsE2e = testCell?.metrics?.requiresWebE2e && !testCell?.metrics?.hasWebE2e;
    pushStep({
      id: 'remediate-test-receipt',
      title: needsE2e
        ? '补齐混合 Web 端 E2E 规格（artifacts/e2e/）与测试执行收据'
        : '补齐测试方案（sft-test-plan.json）与行为实测收据（sft-runs.json）',
      columnId: 'test_design_receipt',
      status: testCell?.status || 'pending',
      priority: 'P1',
      why: needsE2e
        ? '混合工程（技能族 + Web）必须使用 `e2e-test` 编写 Web 端 E2E 规格并通过真实交互测试，才能证明浏览器工作流闭环。'
        : '仅靠口头汇报“测试通过”不可核验；必须产出绑定证据 SHA-256 的 `sft-runs.json` 收据与沙箱试跑记录。',
      howAiHelps: '点击按钮在执行抽屉校验 `sft-test-plan.json` / `sft-runs.json` 证据摘要，或触发沙箱最小样例试跑生成实测证据。',
      lightsUpColumn: '6. 测试与收据',
      lightsUpLabel: '🟢 方案与收据闭环',
      actionId: 'sft_validate_plan',
      evidencePaths: testCell?.evidencePaths || [],
      idePrompt: needsE2e
        ? `请按 \`artifact.e2e-test@1\` 契约为 ${publicName} 编写 \`artifacts/e2e/E2E-*.md\` 并绑定 \`// @e2e_test\` 集成测试，再更新 \`sft-test-plan.json\` 与 \`sft-runs.json\`。`
        : `请调用 \`skill-family-test\` 为 ${publicName} 生成 \`artifacts/tests/sft-test-plan.json\` 并运行真实测试产出 \`artifacts/tests/sft-runs.json\`。`,
    });
  }

  const revCell = cells.independent_review;
  if (!revCell || (revCell.status !== 'verified' && revCell.status !== 'not_applicable')) {
    pushStep({
      id: 'remediate-independent-review',
      title: '完成独立只读审阅并生成 SHA-256 审阅收据（禁止自审）',
      columnId: 'independent_review',
      status: revCell?.status || 'pending',
      priority: 'P1',
      why: '实现者自测不能替代独立认知复核；`artifacts/reviews/*.review.json` 必须由独立只读审阅者基于最新文件字节计算 SHA-256 并签出裁决。',
      howAiHelps: 'Studio 严禁代写 `.review.json`；请先在执行抽屉完成全部确定性自检，再由工作台内异构独立只读审阅会话签出收据。',
      lightsUpColumn: '7. 独立审阅',
      lightsUpLabel: '🟢 哈希全对齐',
      actionId: 'artifact_validate',
      evidencePaths: revCell?.evidencePaths || [],
      idePrompt: `请委派不弱于实现职责的独立只读审阅会话对 ${publicName} 的设计规格、图谱制品与测试证据开展独立只读审阅，并将真实 SHA-256 裁决写入 \`artifacts/reviews/*.review.json\`。`,
    });
  }

  return {
    ok: true,
    repoName: publicName,
    archetype: row.archetype,
    archetypeLabel: row.archetypeLabel,
    matrixRow: row,
    summary: {
      totalSteps: steps.length,
      pendingSteps: steps.filter(s => s.status === 'pending').length,
      partialSteps: steps.filter(s => s.status === 'partial').length,
      blockingValidateErrors: errorValidateIssues.length,
      blockingLockIssues: blockingLockIssues.length,
      verifiedColumns: row.verifiedCount ?? 0,
      applicableColumns: row.applicableCount ?? 7,
    },
    steps,
  };
}

export async function buildOrderedRemediationQueue(options = {}) {
  return projectA2Value(await buildOrderedRemediationQueueCore(options), options?.locale ?? null);
}
