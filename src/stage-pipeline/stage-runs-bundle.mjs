// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU018
// @feature STU022
// @scenario S-015
// @scenario S-023
// @scenario S-027

/**
 * 阶段二构建辅助：应用用户拍板生成多宿主技能包，以及调用全套契约测试运行器。
 */

import { writeFileAtomic } from 'skill-family-harness-node';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import { StudioTestSuiteRunner } from '../test-suite-runner.mjs';
import { maskStructuredDeep } from './sandbox.mjs';
import { buildFourQuestionsSkillMd } from './distill.mjs';

export async function applyUserDecisionAndBuildBundle(writeRoot, meta, userDecision, reworkIssues = [], maskOpts = {}) {
  const title = maskSensitiveLiterals(String(userDecision?.title || meta.title).trim() || meta.title, maskOpts);
  const purpose = maskSensitiveLiterals(
    String(userDecision?.purpose || meta.summary || `围绕「${title}」提供稳定可复用的业务核对能力。`).trim(),
    maskOpts,
  );
  const redlines = Array.isArray(userDecision?.redlines) && userDecision.redlines.length > 0
    ? userDecision.redlines.map(s => maskSensitiveLiterals(String(s).trim(), maskOpts)).filter(Boolean)
    : ['信息缺失时明确提示补齐，严禁编造结论。', '仅在受控工作区输出成果，不越权改动无关目录。'];
  const answerSummary = userDecision?.questionAnswers && typeof userDecision.questionAnswers === 'object'
    ? Object.entries(userDecision.questionAnswers).map(([k, v]) => `- 拍板确认（${maskSensitiveLiterals(k, maskOpts)}）：${maskSensitiveLiterals(String(v), maskOpts)}`)
    : [];

  const reqMd = maskSensitiveLiterals(`---
id: REQ-001
title: ${title}
status: active
related_stories:
  - US-001
related_scenarios:
  - S-001
---

# REQ-001：${title}

## 业务背景与目标范围

${purpose}

## 已知约束与不做边界

${redlines.map(r => `- ${r}`).join('\n')}
${answerSummary.length > 0 ? `\n## 用户拍板确认项\n\n${answerSummary.join('\n')}\n` : ''}
${reworkIssues.length > 0 ? `\n## 终检修正记录\n\n${reworkIssues.map(i => `- ${maskSensitiveLiterals(i, maskOpts)}`).join('\n')}\n` : ''}`, maskOpts);
  await writeFileAtomic(writeRoot, 'artifacts/requirements/REQ-001.md', reqMd);

  const storyMd = maskSensitiveLiterals(`---
id: US-001
title: ${title}用户故事
status: active
parent_requirement: REQ-001
related_scenarios:
  - S-001
---

# US-001：${title}用户故事

- **角色**：需要稳定复用「${title}」能力的一线业务用户
- **行动**：${purpose}
- **价值**：一次梳理形成规则与验收标准，后续任意智能体窗口直接按规执行。
`, maskOpts);
  await writeFileAtomic(writeRoot, 'artifacts/stories/US-001.md', storyMd);

  const primaryScen = Array.isArray(userDecision?.scenarios) && userDecision.scenarios.length > 0
    ? userDecision.scenarios[0]
    : null;
  const scenMd = maskSensitiveLiterals(`---
id: S-001
title: ${primaryScen?.title || `按规范完成「${title}」并满足边界约束`}
status: active
related_requirements:
  - REQ-001
---

## S-001：${primaryScen?.title || `按规范完成「${title}」并满足边界约束`}

### 前提条件

${primaryScen?.given || '用户已备齐输入材料并确认拍板红线。'}

### 触发动作

${primaryScen?.when || `调用「${title}」技能对样例输入执行规范处理。`}

### 预期结果

${primaryScen?.then || '输出结构清晰的中文结论与核对明细，且严格遵守全部红线约束。'}
`, maskOpts);
  await writeFileAtomic(writeRoot, 'artifacts/scenarios/S-001.md', scenMd);

  const skillMd = maskSensitiveLiterals(buildFourQuestionsSkillMd({
    slug: meta.slug,
    title,
    summary: purpose,
    steps: maskStructuredDeep(meta.steps, maskOpts),
    redlines: [...redlines, ...answerSummary.map(a => a.replace(/^- /, ''))],
    sampleInput: maskSensitiveLiterals(meta.sampleInput, maskOpts),
    scenarioRefs: ['S-001'],
  }), maskOpts);
  await writeFileAtomic(writeRoot, `skills/${meta.slug}/SKILL.md`, skillMd);

  // Antigravity 10 键白名单 root plugin.json
  const rootPlugin = {
    name: meta.slug,
    displayName: title,
    version: '0.1.0',
    description: purpose,
    author: 'Skill Family Studio',
  };
  await writeFileAtomic(writeRoot, 'plugin.json', `${JSON.stringify(rootPlugin, null, 2)}\n`);

  const claudePlugin = {
    name: meta.slug,
    version: '0.1.0',
    description: purpose,
    author: { name: 'Skill Family Studio' },
    license: 'Apache-2.0',
    skills: './skills/',
  };
  await writeFileAtomic(writeRoot, '.claude-plugin/plugin.json', `${JSON.stringify(claudePlugin, null, 2)}\n`);

  const codexPlugin = {
    name: meta.slug,
    version: '0.1.0',
    description: purpose,
    author: { name: 'Skill Family Studio' },
    license: 'Apache-2.0',
    skills: './skills/',
    interface: {
      displayName: title,
      shortDescription: purpose.slice(0, 80),
      developerName: 'Skill Family Studio',
      category: 'Developer Tools',
    },
  };
  await writeFileAtomic(writeRoot, '.codex-plugin/plugin.json', `${JSON.stringify(codexPlugin, null, 2)}\n`);

  const testPlan = {
    schemaVersion: 1,
    kind: 'skill-family-test.plan',
    projectSlug: meta.slug,
    title,
    acceptanceCriteria: [
      { id: 'REQ-001', description: purpose, requireDirectBehavior: true },
    ],
    items: [
      {
        id: 'sandbox-sample-trial',
        layer: 'integration',
        disposition: 'execute',
        coversCriteria: ['REQ-001'],
        coversScenarios: ['S-001'],
        reason: '在隔离沙箱用真实样例输入验证技能执行输出。',
      },
    ],
  };
  await writeFileAtomic(writeRoot, 'artifacts/tests/sft-test-plan.json', `${JSON.stringify(testPlan, null, 2)}\n`);
}

export async function runStage2TestSuiteAndWait({
  repoReal,
  meta,
  layout,
  track,
  sliceId,
  overlayReal,
  homeDir,
  runtimeBaseDir,
}) {
  const runner = new StudioTestSuiteRunner();
  return new Promise((resolveRun, rejectRun) => {
    let settled = false;
    runner.startRun({
      repoRecord: { id: meta.slug, name: meta.slug, realPath: repoReal },
      runtimeDir: layout.runtimeDir,
      mode: 'full',
      track,
      sliceId,
      draftFilesOverlayDir: overlayReal,
      homeDir,
      runtimeBaseDir,
      onComplete: receipt => {
        if (settled) return;
        settled = true;
        resolveRun(receipt);
      },
    }).catch(err => {
      if (settled) return;
      settled = true;
      rejectRun(err);
    });
  });
}
