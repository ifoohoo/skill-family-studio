// @feature STU008
// @scenario S-013
// Hub 起步模板覆盖文件（蓝图、SKILL.md、artifact-graph 种子与 docs 配置）生成模块。

import { digestDocument, findSchemaByObject } from 'skill-family-contracts';
import { KIT_VERSION } from 'skill-family-engineering-kit';
import { validateContractDocument } from 'skill-family-harness-node';
import { httpErr } from './shared.mjs';

export function buildOverlayFiles({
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
      requiresRelock: true,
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
    requiresRelock: true,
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
          '  requirement:',
          '    paths:',
          '      - artifacts/requirements/**/*.md',
          '    displayName: 需求条目',
          '    role: requirement',
          '    layer: requirement',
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
          '  implementation:',
          '    paths: []',
          '    displayName: 代码与技能实现',
          '    role: context',
          '    layer: implementation',
          '  test:',
          '    paths:',
          `      - skills/${projectId}/SKILL.md`,
          `      - packages/${projectId}/src/**/*.mjs`,
          `      - packages/${projectId}/test/**/*.mjs`,
          '    displayName: 自动化测试',
          '    role: context',
          '    layer: verification',
          'idPatterns:',
          '  requirement: ^REQ-[A-Z0-9-]+$',
          '  feature: ^FEAT\\d+$',
          '  design: ^[A-Za-z0-9._-]+$',
          '  scenario: ^S-\\d+$',
          '  implementation: ^.+\\.(mjs|md)$',
          '  test: ^.+\\.mjs$',
          'relationFields:',
          '  requirement:',
          '    - related_features',
          '    - related_designs',
          '  feature:',
          '    - related_requirements',
          '    - scenarios',
          '    - design_docs',
          '  design:',
          '    - related_requirements',
          '    - related_features',
          '    - related_scenarios',
          '  scenario:',
          '    - 关联功能',
          'allowedEdges:',
          '  - { from: requirement, to: feature, kind: references }',
          '  - { from: requirement, to: design, kind: references }',
          '  - { from: feature, to: requirement, kind: references }',
          '  - { from: design, to: requirement, kind: references }',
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
          `# FEAT001 — ${projectName} 核心业务能力`,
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
