// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU018
// @feature STU022
// @scenario S-015
// @scenario S-023
// @scenario S-027

/**
 * 阶段一流水线（reverse_and_contract）：逆向梳理规则与验收契约、图谱硬检与独立审阅返工。
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateWebUsabilityStageGate } from '../web-usability-bridge.mjs';
import { runSopReverseEngineering } from '../guided-workbench.mjs';
import {
  ensureStudioRuntimeDirs,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from '../runtime-store.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import {
  assertSafeChatOrSampleInput,
  maskStructuredDeep,
  preparePipelineDraftSandbox,
  readOverlayAwareContained,
  resolvePipelineOverlayDir,
  resolveSecurityContext,
} from './sandbox.mjs';
import {
  buildDecisionCardFromArtifacts,
  detectRepoSkillSlugAndTitle,
  emitMilestoneUpdate,
  emitPipelineLog,
  enforceWorkerReviewsGuard,
  ensureContractArtifactsPresent,
  parseReviewerOutput,
  persistPipelineJobRecord,
  readExploratoryDraftMeta,
  recordPipelineEvent,
  runDeterministicGraphCheck,
  runRoleAgent,
  snapshotDirTreeSha,
} from './stage-helpers.mjs';

export async function runReverseAndContractPipeline(
  job,
  {
    repoReal,
    hostId,
    userDecision = null,
    sampleText,
    homeDir = null,
    runtimeBaseDir = null,
    mockRunner,
    onStateMutated,
    draftFilesOverlayDir = null,
    extraSecrets = [],
  },
) {
  const overlayReal = await resolvePipelineOverlayDir(draftFilesOverlayDir, { createIfMissing: true });
  const writeTargetRoot = overlayReal || repoReal;
  const securityCtx = await resolveSecurityContext({
    workspaceRoot: repoReal,
    homeDir,
    runtimeBaseDir,
    extraSecrets,
  });
  const maskOpts = { extraSecrets: securityCtx.secretLiterals, endpointTier: securityCtx.endpointTier };
  assertSafeChatOrSampleInput(sampleText, maskOpts);

  const meta = await detectRepoSkillSlugAndTitle(repoReal, { homeDir, runtimeBaseDir, draftFilesOverlayDir: overlayReal });
  const editedSteps = Array.isArray(userDecision?.steps) && userDecision.steps.length > 0 ? userDecision.steps : null;
  const revisionNote = typeof userDecision?.revisionNote === 'string'
    ? maskSensitiveLiterals(userDecision.revisionNote.trim(), maskOpts)
    : '';
  const editedTitle = typeof userDecision?.title === 'string' && userDecision.title.trim()
    ? maskSensitiveLiterals(userDecision.title.trim(), maskOpts)
    : null;
  const editedPurpose = typeof userDecision?.purpose === 'string' && userDecision.purpose.trim()
    ? maskSensitiveLiterals(userDecision.purpose.trim(), maskOpts)
    : null;
  const hasUserAdjustments = Boolean(editedSteps || revisionNote || editedTitle || editedPurpose || userDecision?.redlines || userDecision?.scenarios);

  if (editedSteps) meta.steps = maskStructuredDeep(editedSteps, maskOpts);
  if (editedTitle) meta.title = editedTitle;
  if (editedPurpose) meta.summary = editedPurpose;

  if (hasUserAdjustments) {
    try {
      const existingDraft = (await readExploratoryDraftMeta(repoReal, { homeDir, runtimeBaseDir }))
        || { schemaVersion: 1, projectSlug: meta.slug };
      const updatedDraft = maskStructuredDeep({
        ...existingDraft,
        title: meta.title,
        summary: meta.summary,
        steps: meta.steps,
        ...(revisionNote ? { revisionNote } : {}),
      }, maskOpts);
      const draftLayout = await resolveStudioRuntimeLayout({ workspaceRoot: repoReal, homeDir, runtimeBaseDir });
      await ensureStudioRuntimeDirs(draftLayout);
      await writeAtomicWithFsync(draftLayout.exploratoryDraftFile, `${JSON.stringify(updatedDraft, null, 2)}\n`, {
        baseDir: draftLayout.safeBaseBoundary,
      });
    } catch {}
  }

  const reversePreview = await runSopReverseEngineering({
    repoReal,
    inputPath: `skills/${meta.slug}/SKILL.md`,
    writeToRepo: false,
    draftFilesOverlayDir: overlayReal,
  }).catch(() => null);

  const maxReworkRounds = 2;
  let reworkRound = 0;
  let reworkIssues = [];
  let reviewerRes = { decision: 'PASS', issues: [], openQuestions: [] };

  while (true) {
    emitMilestoneUpdate(
      job,
      1,
      reworkRound > 0 ? 'reworking' : 'running',
      reworkRound > 0
        ? `正在根据审阅建议自动完成第 ${reworkRound}/${maxReworkRounds} 次修正…`
        : (hasUserAdjustments ? '正在根据你微调的步骤与要求更新规则与验收场景…' : '正在结合探索对话整理业务规则与验收场景初稿…'),
    );

    const beforeReviewsSnap = await snapshotDirTreeSha(join(repoReal, 'artifacts', 'reviews'));
    const beforeOverlayReviewsSnap = overlayReal && overlayReal !== repoReal
      ? await snapshotDirTreeSha(join(overlayReal, 'artifacts', 'reviews'))
      : null;
    const beforeReqText = await readOverlayAwareContained(repoReal, overlayReal, 'artifacts/requirements/REQ-001.md').catch(() => null);
    const stepsLines = meta.steps.map((s, i) => `${i + 1}. ${s.title}：${s.detail}`).join('\n');
    const workerPrompt = maskSensitiveLiterals([
      `请直接根据以下目标与步骤，为技能项目（目录：${writeTargetRoot}，名称：${meta.title}）生成或更新精炼版 L1 业务规则与验收契约文件（无需通读其他配置文件，每个文件控制在 15–35 行要点内）：`,
      meta.summary ? `业务目标概述：${meta.summary}` : '',
      '1. artifacts/requirements/REQ-001.md：YAML frontmatter 必须含 `id: REQ-001`、`title`、`status: active`、`related_stories: [US-001]`、`related_scenarios: [S-001]`；正文简明写清业务目标、核心规则与不做边界。',
      '2. artifacts/stories/US-001.md：YAML frontmatter 必须含 `id: US-001`、`title`、`status: active`、`parent_requirement: REQ-001`、`related_scenarios: [S-001]`；正文必须完整填写具体角色、行动、价值（严禁使用“待确认”“待补充”占位）。',
      '3. artifacts/scenarios/S-001.md：YAML frontmatter 必须含 `id: S-001`、`title`、`status: active`、`related_requirements: [REQ-001]`；正文使用 `## S-001：...` 与 `### 前提条件` / `### 触发动作` / `### 预期结果`（精炼覆盖正常流程与关键异常边界）。',
      '严禁触碰或写入 artifacts/reviews 目录！',
      stepsLines ? `用户确认的操作步骤流：\n${stepsLines}` : '',
      revisionNote ? `用户自然语言微调要求：\n${revisionNote}` : '',
      reworkIssues.length > 0 ? `需重点修正以下问题：\n${reworkIssues.map((x, i) => `${i + 1}. ${x}`).join('\n')}` : '',
    ].filter(Boolean).join('\n\n'), maskOpts);

    await runRoleAgent({
      role: 'worker',
      stageId: 'reverse_and_contract',
      attempt: reworkRound + 1,
      repoReal,
      overlayReal,
      hostId,
      prompt: workerPrompt,
      reworkIssues,
      userDecision: maskStructuredDeep(userDecision, maskOpts),
      mockRunner,
      homeDir,
      runtimeBaseDir,
      extraSecrets: securityCtx.secretLiterals,
      signal: job.abortController?.signal ?? null,
    });
    await enforceWorkerReviewsGuard(repoReal, beforeReviewsSnap, overlayReal, beforeOverlayReviewsSnap);
    const afterReqText = await readOverlayAwareContained(repoReal, overlayReal, 'artifacts/requirements/REQ-001.md').catch(() => null);
    const workerUpdatedReq = afterReqText !== beforeReqText && (!revisionNote || String(afterReqText || '').includes(revisionNote));
    await ensureContractArtifactsPresent(writeTargetRoot, meta, reversePreview, reworkIssues, {
      forceRegenerate: hasUserAdjustments && reworkRound === 0 && !workerUpdatedReq,
      userDecision: maskStructuredDeep(userDecision, maskOpts),
      revisionNote,
      readRepoFallbackRoot: overlayReal ? repoReal : null,
      maskOpts,
    });
    emitMilestoneUpdate(job, 1, 'completed', '规则与验收场景初稿已生成。');

    emitMilestoneUpdate(job, 2, 'running', '正在核对文档结构与追溯关系一致性…');
    let graphCheck;
    if (overlayReal) {
      const sbx = await preparePipelineDraftSandbox(repoReal, overlayReal);
      try {
        graphCheck = await runDeterministicGraphCheck(sbx.sandboxWorkDir);
      } finally {
        await sbx.cleanup();
      }
    } else {
      graphCheck = await runDeterministicGraphCheck(repoReal);
    }
    emitPipelineLog(job, `[graph-check] errors=${graphCheck.errors.length}, nodes=${graphCheck.graph.nodes.length}`);
    if (!graphCheck.ok) {
      const errMsgs = graphCheck.errors.map(e => `${e.path || ''}: ${e.message}`);
      if (reworkRound < maxReworkRounds) {
        reworkRound += 1;
        reworkIssues = errMsgs;
        emitMilestoneUpdate(
          job,
          2,
          'reworking',
          `格式核对发现 ${errMsgs.length} 处关联问题，正在自动完成第 ${reworkRound}/${maxReworkRounds} 次修正…`,
        );
        continue;
      }
      throw Object.assign(new Error(`格式与图谱校验未通过：${errMsgs.join('；')}`), { statusCode: 422 });
    }
    emitMilestoneUpdate(job, 2, 'completed', '格式与追溯关系全部核验通过。');

    emitMilestoneUpdate(job, 3, 'running', '正在由独立审阅员冷读核查边界完整性…');
    const [reqMd, storyMd, scenMd] = await Promise.all([
      readOverlayAwareContained(repoReal, overlayReal, 'artifacts/requirements/REQ-001.md'),
      readOverlayAwareContained(repoReal, overlayReal, 'artifacts/stories/US-001.md'),
      readOverlayAwareContained(repoReal, overlayReal, 'artifacts/scenarios/S-001.md'),
    ]);

    const reviewerRaw = await runRoleAgent({
      role: 'reviewer',
      stageId: 'reverse_and_contract',
      attempt: reworkRound + 1,
      repoReal,
      overlayReal,
      hostId,
      prompt: maskSensitiveLiterals([
        '你现在是物理只读的独立审阅员。请审查以下 L1 技能需求、用户故事与 GWT 场景是否结构完整、前后一致且无“待确认/待补充”空占位。',
        '注意：若基础契约已完整清晰、仅剩可由用户二选一拍板的业务细节偏好（如缺项拒答口径或输出详略），请判定 PASS 并将 1–2 个最关键偏好选项放入 openQuestions 供拍板卡片展示；若存在空占位、逻辑矛盾或遗漏核心规则，请判定 FAIL 并给出可修正问题。',
        '严禁修改任何文件！请仅返回纯 JSON（不要额外前后说明）：{ "decision": "PASS"|"FAIL", "issues": string[], "openQuestions": [{ "id": string, "prompt": string, "options": string[], "recommendedIndex": number }] }。',
        `--- REQ-001 ---\n${reqMd}`,
        `--- US-001 ---\n${storyMd}`,
        `--- S-001 ---\n${scenMd}`,
      ].join('\n\n'), maskOpts),
      artifacts: { reqMd, storyMd, scenMd, sampleText: maskSensitiveLiterals(sampleText, maskOpts) },
      mockRunner,
      homeDir,
      runtimeBaseDir,
      extraSecrets: securityCtx.secretLiterals,
      signal: job.abortController?.signal ?? null,
    });

    reviewerRes = parseReviewerOutput(maskStructuredDeep(reviewerRaw, maskOpts));
    emitPipelineLog(job, `[reviewer attempt=${reworkRound + 1}] decision=${reviewerRes.decision} issues=${reviewerRes.issues.length}`);

    if (reviewerRes.decision !== 'PASS') {
      if (reworkRound < maxReworkRounds) {
        reworkRound += 1;
        reworkIssues = reviewerRes.issues.length > 0
          ? reviewerRes.issues
          : ['部分业务边界或异常场景描述不够明确，请进一步细化。'];
        emitMilestoneUpdate(
          job,
          3,
          'reworking',
          `独立审阅发现 ${reworkIssues.length} 处边界可优化，正在自动完成第 ${reworkRound}/${maxReworkRounds} 次修正…`,
        );
        continue;
      }
      throw Object.assign(
        new Error(`独立审阅在自动返工 ${maxReworkRounds} 轮后仍未通过：${reviewerRes.issues.join('；')}`),
        { statusCode: 422 },
      );
    }

    emitMilestoneUpdate(job, 3, 'completed', '独立审阅员已确认规则与场景边界清晰无误。');
    break;
  }

  emitMilestoneUpdate(job, 4, 'running', '正在整理面向业务决策的人话拍板卡…');
  const [finalReqMd, finalScenMd] = await Promise.all([
    readOverlayAwareContained(repoReal, overlayReal, 'artifacts/requirements/REQ-001.md'),
    readOverlayAwareContained(repoReal, overlayReal, 'artifacts/scenarios/S-001.md'),
  ]);
  const decisionCard = maskStructuredDeep(buildDecisionCardFromArtifacts({
    meta,
    reqMd: finalReqMd,
    scenMd: finalScenMd,
    reviewerOpenQuestions: reviewerRes.openQuestions,
  }), maskOpts);

  if (existsSync(join(repoReal, 'web-usability.json'))) {
    const wuLayout = await resolveStudioRuntimeLayout({ workspaceRoot: repoReal, homeDir, runtimeBaseDir });
    const wuGate = await evaluateWebUsabilityStageGate({
      projectRoot: repoReal,
      runtimeDir: wuLayout.runtimeDir,
      stage: 'reverse_and_contract',
    });
    if (wuGate.enabled && wuGate.blocked) {
      throw Object.assign(
        new Error(`Web 体验盲测门禁阻断 reverse_and_contract：${(wuGate.reasons || []).join('；') || wuGate.stageDecision}`),
        {
          statusCode: 409,
          code: wuGate.errorCode === 'CONFIG_ERROR' ? 'WEB_USABILITY_CONFIG_ERROR' : 'WEB_USABILITY_GATE_BLOCKED',
          webUsabilityGate: wuGate,
        },
      );
    }
  }

  emitMilestoneUpdate(job, 4, 'completed', '人话拍板卡已就绪，请核对业务规则与偏好选项。');
  await onStateMutated?.({ stageId: 'reverse_and_contract', repoReal, ...(overlayReal ? { draftFilesOverlayDir: overlayReal } : {}) }).catch(() => {});

  job.decisionCard = decisionCard;
  job.status = 'succeeded';
  await persistPipelineJobRecord(job);
  recordPipelineEvent(job, 'decision_card', { jobId: job.jobId, decisionCard });
  recordPipelineEvent(job, 'done', {
    ok: true,
    jobId: job.jobId,
    stageId: job.stageId,
    status: 'succeeded',
    reworkCount: reworkRound,
    decisionCard,
  });
}
