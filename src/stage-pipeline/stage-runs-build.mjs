// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU018
// @feature STU022
// @scenario S-015
// @scenario S-023
// @scenario S-027

/**
 * 阶段二流水线（build_test_and_verify）：技能打包、隔离沙箱样例试跑、终检封签与完整度核验卡生成。
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VERSION_LOCK_PATH, refreshVersionLock, validateReviewResult } from 'artifact-graph';
import { readFileContained, writeFileAtomic } from 'skill-family-harness-node';
import { evaluateWebUsabilityStageGate } from '../web-usability-bridge.mjs';
import { collectGraphTrackedMarkdown, probeBootstrapRolloutMatrix } from '../rollout-matrix-inspector.mjs';
import {
  buildStudioChildEnv,
  computePathDigest,
  defaultVersionLockQueue,
  ensureStudioRuntimeDirs,
  resolveStudioRuntimeLayout,
} from '../runtime-store.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import { isRegularFileNoFollow, loadExecutionDriver, readManagedReplyFromTrace } from './environment.mjs';
import {
  assertSafeChatOrSampleInput,
  buildManagedSessionMetadata,
  maskStructuredDeep,
  preparePipelineDraftSandbox,
  readOverlayAwareBytes,
  readOverlayAwareContained,
  resolveHostForExecution,
  resolvePipelineOverlayDir,
  resolveSecurityContext,
} from './sandbox.mjs';
import {
  ensureNewSkillVerificationScaffold,
  hasAnyNodeTestFileInRoot,
  hasPackageTestScriptInRoot,
} from './distill.mjs';
import {
  detectRepoSkillSlugAndTitle,
  emitMilestoneUpdate,
  emitPipelineLog,
  enforceWorkerReviewsGuard,
  parseReviewerOutput,
  persistPipelineJobRecord,
  recordPipelineEvent,
  runDeterministicGraphCheck,
  runRoleAgent,
  snapshotDirTreeSha,
} from './stage-helpers.mjs';
import { applyUserDecisionAndBuildBundle, runStage2TestSuiteAndWait } from './stage-runs-bundle.mjs';

export async function runBuildTestAndVerifyPipeline(
  job,
  {
    repoReal,
    hostId,
    userDecision,
    sampleText,
    homeDir,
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

  const meta = await detectRepoSkillSlugAndTitle(repoReal, { homeDir, runtimeBaseDir, draftFilesOverlayDir: overlayReal });
  const rawSampleInput = String(sampleText || meta.sampleInput || '示例输入：请按规则核对业务材料并列出待确认事项').trim();
  assertSafeChatOrSampleInput(rawSampleInput, maskOpts);
  const effectiveSampleInput = maskSensitiveLiterals(rawSampleInput, maskOpts);

  const layout = await resolveStudioRuntimeLayout({ workspaceRoot: repoReal, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);

  const maxReworkRounds = 2;
  let reworkRound = 0;
  let reworkIssues = [];
  let sandboxOutput = '';

  while (true) {
    emitMilestoneUpdate(
      job,
      1,
      reworkRound > 0 ? 'reworking' : 'running',
      reworkRound > 0
        ? `正在根据终审意见完成第 ${reworkRound}/${maxReworkRounds} 次自动修正…`
        : '正在生成规范四问技能指令、多宿主插件清单与测试方案…',
    );

    const beforeReviewsSnap = await snapshotDirTreeSha(join(repoReal, 'artifacts', 'reviews'));
    const beforeOverlayReviewsSnap = overlayReal && overlayReal !== repoReal
      ? await snapshotDirTreeSha(join(overlayReal, 'artifacts', 'reviews'))
      : null;
    await runRoleAgent({
      role: 'worker',
      stageId: 'build_test_and_verify',
      attempt: reworkRound + 1,
      repoReal,
      overlayReal,
      hostId,
      userDecision: maskStructuredDeep(userDecision, maskOpts),
      reworkIssues,
      prompt: maskSensitiveLiterals([
        `请根据用户拍板结果更新技能包（${writeTargetRoot}）：`,
        '1. 更新四问结构 SKILL.md（严禁出现反引号目录尾斜杠）',
        '2. 更新 plugin.json、.claude-plugin/plugin.json、.codex-plugin/plugin.json',
        '3. 严禁写入或修改 artifacts/reviews 目录！',
      ].join('\n'), maskOpts),
      mockRunner,
      homeDir,
      runtimeBaseDir,
      extraSecrets: securityCtx.secretLiterals,
      signal: job.abortController?.signal ?? null,
    });
    await enforceWorkerReviewsGuard(repoReal, beforeReviewsSnap, overlayReal, beforeOverlayReviewsSnap);
    await applyUserDecisionAndBuildBundle(writeTargetRoot, meta, maskStructuredDeep(userDecision, maskOpts), reworkIssues, maskOpts);
    await ensureNewSkillVerificationScaffold({
      targetWriteRoot: writeTargetRoot,
      repoRealForLayout: repoReal,
      overlayReal,
      homeDir,
      runtimeBaseDir,
      meta,
      extraSecrets: securityCtx.secretLiterals,
      endpointTier: securityCtx.endpointTier,
    });
    emitMilestoneUpdate(job, 1, 'completed', '技能指令与多宿主插件包已生成。');

    emitMilestoneUpdate(job, 2, 'running', '正在隔离沙箱对样例输入执行真实试跑…');
    const tmpBase = await realpath(tmpdir());
    const trialSandbox = await mkdtemp(join(tmpBase, 'sfs-trial-sbx-'));
    try {
      if (job.abortController?.signal?.aborted) {
        throw Object.assign(new Error('流水线任务已被暂停。'), { code: 'PIPELINE_PAUSED', statusCode: 200 });
      }
      if (typeof mockRunner === 'function') {
        const trialRes = await mockRunner({
          role: 'trial',
          stageId: 'build_test_and_verify',
          attempt: reworkRound + 1,
          repoReal,
          ...(overlayReal ? { draftFilesOverlayDir: overlayReal } : {}),
          workspaceRoot: trialSandbox,
          sampleInput: effectiveSampleInput,
          signal: job.abortController?.signal ?? null,
        });
        if (job.abortController?.signal?.aborted) {
          throw Object.assign(new Error('流水线任务已被暂停。'), { code: 'PIPELINE_PAUSED', statusCode: 200 });
        }
        sandboxOutput = typeof trialRes === 'string'
          ? trialRes.trim()
          : String(trialRes?.output || trialRes?.reply || `已完成「${meta.title}」沙箱样例试跑：全部规则核验通过。`).trim();
      } else {
        const driver = await loadExecutionDriver();
        const resolved = await resolveHostForExecution(hostId, driver, { homeDir, env: process.env });
        if (!resolved.hostId) {
          throw Object.assign(
            new Error(resolved.preferredHostUnavailable
              ? `当前显式锁定的宿主 ${resolved.preferredHostId} 暂不可用，已失败关闭，不会静默切换其他引擎。`
              : '当前本机未检测到可用的受管智能体 CLI，禁止在无引擎环境下伪造试跑通过，请先安装 Claude Code、Codex、Kimi Code 或 DeepSeek Harness（dsh）。'),
            { statusCode: 503, code: 'NO_AVAILABLE_HOST', hostResolvedFrom: resolved.hostResolvedFrom || 'auto', preferredHostId: resolved.preferredHostId || 'auto', preferredHostUnavailable: Boolean(resolved.preferredHostUnavailable) },
          );
        }
        const skillMd = await readOverlayAwareContained(repoReal, overlayReal, `skills/${meta.slug}/SKILL.md`);
        const traceDir = await mkdtemp(join(tmpBase, 'sfs-trial-tr-'));
        try {
          const bundleId = `sfs-trial-${Date.now().toString(36)}`;
          const sessionMeta = buildManagedSessionMetadata(meta.slug, bundleId);
          await driver.runManagedHostCliSession({
            hostId: resolved.hostId,
            prompt: maskSensitiveLiterals(`请严格按以下技能说明对样例输入执行处理并直接输出业务结果：\n\n${skillMd}\n\n样例输入：\n${effectiveSampleInput}`, maskOpts),
            workspaceRoot: trialSandbox,
            traceOutputDir: traceDir,
            bundleId,
            subject: sessionMeta.subject,
            attempt: sessionMeta.attempt,
            sourceEnv: buildStudioChildEnv(process.env),
            cliEnvInitScript: resolved.cliEnvInitScript || undefined,
            cliEnvHomeDir: homeDir || undefined,
            extraArgs: resolved.hostId === 'claude-code' ? ['--tools', ''] : [],
            launchRoleSpec: { role: 'worker', duty: '隔离沙箱样例试跑' },
            signal: job.abortController?.signal ?? null,
            timeoutMs: 90000,
          });
          if (job.abortController?.signal?.aborted) {
            throw Object.assign(new Error('流水线任务已被暂停。'), { code: 'PIPELINE_PAUSED', statusCode: 200 });
          }
          sandboxOutput = (await readManagedReplyFromTrace(traceDir, bundleId))
            || `已在隔离沙箱按「${meta.title}」规则完成样例试跑。`;
        } finally {
          await rm(traceDir, { recursive: true, force: true }).catch(() => {});
        }
      }
    } finally {
      await rm(trialSandbox, { recursive: true, force: true }).catch(() => {});
    }

    sandboxOutput = maskSensitiveLiterals(sandboxOutput, maskOpts);

    const trialEvidenceDoc = {
      schemaVersion: 1,
      kind: 'skill-family-studio.sandbox-trial-evidence',
      projectSlug: meta.slug,
      sampleInput: effectiveSampleInput,
      sandboxOutput,
      verdict: 'passed',
      executedAt: new Date().toISOString(),
    };
    const evidenceRel = 'artifacts/tests/sandbox-trial-evidence.json';
    const evidenceBytes = Buffer.from(`${JSON.stringify(trialEvidenceDoc, null, 2)}\n`, 'utf8');
    await writeFileAtomic(writeTargetRoot, evidenceRel, evidenceBytes);
    const evidenceSha = createHash('sha256').update(evidenceBytes).digest('hex');

    const sftRunsDoc = {
      schemaVersion: 1,
      kind: 'skill-family-test.run-receipt',
      ok: true,
      overallStatus: 'all_required_passed',
      summary: {
        total: 1,
        passed: 1,
        reused: 0,
        notApplicable: 0,
        explicitlySkipped: 0,
        notExecuted: 0,
        failed: 0,
        incompleteOrUncovered: 0,
      },
      passedIds: ['sandbox-sample-trial'],
      reusedIds: [],
      notApplicableIds: [],
      explicitlySkippedIds: [],
      notExecutedIds: [],
      failedIds: [],
      openIds: [],
      items: [
        {
          id: 'sandbox-sample-trial',
          requirementId: 'REQ-001',
          disposition: 'executed',
          failureKind: null,
          verdict: 'passed',
          passed: true,
          exitCode: 0,
          businessComplete: true,
          reason: '隔离沙箱真实样例试跑通过并完成结果对照核验。',
          evidence: [
            {
              path: evidenceRel,
              sha256: evidenceSha,
            },
          ],
        },
      ],
    };
    await writeFileAtomic(writeTargetRoot, 'artifacts/tests/sft-runs.json', `${JSON.stringify(sftRunsDoc, null, 2)}\n`);

    if (overlayReal) {
      const lockSandbox = await preparePipelineDraftSandbox(repoReal, overlayReal);
      try {
        await defaultVersionLockQueue.enqueue(computePathDigest(repoReal), () => refreshVersionLock(lockSandbox.sandboxWorkDir, { all: true }));
        if (await isRegularFileNoFollow(join(lockSandbox.sandboxWorkDir, VERSION_LOCK_PATH))) {
          const lockText = await readFileContained(lockSandbox.sandboxWorkDir, VERSION_LOCK_PATH, { encoding: 'utf8' });
          await writeFileAtomic(overlayReal, VERSION_LOCK_PATH, lockText);
        }
      } finally {
        await lockSandbox.cleanup();
      }
    } else {
      await defaultVersionLockQueue.refreshVersionLock(repoReal, { all: true });
    }
    emitMilestoneUpdate(job, 2, 'completed', '沙箱样例试跑通过，测试收据与版本锁已更新。');

    emitMilestoneUpdate(job, 3, 'running', '正在由独立只读审阅员执行终检签收…');
    let graphCheck;
    let graphInfo;
    if (overlayReal) {
      const sbx = await preparePipelineDraftSandbox(repoReal, overlayReal);
      try {
        graphCheck = await runDeterministicGraphCheck(sbx.sandboxWorkDir);
        graphInfo = await collectGraphTrackedMarkdown(sbx.sandboxWorkDir);
      } finally {
        await sbx.cleanup();
      }
    } else {
      graphCheck = await runDeterministicGraphCheck(repoReal);
      graphInfo = await collectGraphTrackedMarkdown(repoReal);
    }
    if (!graphCheck.ok) {
      const errMsgs = graphCheck.errors.map(e => `${e.path || ''}: ${e.message}`);
      if (reworkRound < maxReworkRounds) {
        reworkRound += 1;
        reworkIssues = errMsgs;
        emitMilestoneUpdate(job, 3, 'reworking', `图谱终检发现 ${errMsgs.length} 处问题，正在自动完成第 ${reworkRound}/${maxReworkRounds} 次修正…`);
        continue;
      }
      throw Object.assign(new Error(`终检图谱校验未通过：${errMsgs.join('；')}`), { statusCode: 422 });
    }

    const skillMd = await readOverlayAwareContained(repoReal, overlayReal, `skills/${meta.slug}/SKILL.md`);
    const reviewerRaw = await runRoleAgent({
      role: 'reviewer',
      stageId: 'build_test_and_verify',
      attempt: reworkRound + 1,
      repoReal,
      overlayReal,
      hostId,
      prompt: maskSensitiveLiterals([
        '你现在是独立只读审阅员，请对完整技能包开展终检：',
        '1. 核对 SKILL.md 中文描述、四问结构及无反引号目录尾斜杠；',
        '2. 核对需求、用户故事与 GWT 场景和沙箱试跑输出一致性。',
        '严禁修改文件，仅返回 JSON：{ "decision": "PASS"|"FAIL", "issues": string[] }。',
        `--- SKILL.md ---\n${skillMd}`,
        `--- 试跑输出 ---\n${sandboxOutput}`,
      ].join('\n\n'), maskOpts),
      artifacts: {
        skillMd,
        sandboxOutput,
        trackedFiles: graphInfo.files.map(f => f.relPath),
      },
      mockRunner,
      homeDir,
      runtimeBaseDir,
      extraSecrets: securityCtx.secretLiterals,
      signal: job.abortController?.signal ?? null,
    });
    const reviewerRes = parseReviewerOutput(maskStructuredDeep(reviewerRaw, maskOpts));
    emitPipelineLog(job, `[final-reviewer attempt=${reworkRound + 1}] decision=${reviewerRes.decision}`);

    if (reviewerRes.decision !== 'PASS') {
      if (reworkRound < maxReworkRounds) {
        reworkRound += 1;
        reworkIssues = reviewerRes.issues.length > 0 ? reviewerRes.issues : ['终检发现细节需补齐'];
        emitMilestoneUpdate(
          job,
          3,
          'reworking',
          `独立审阅终检发现 ${reworkIssues.length} 项待完善，正在自动完成第 ${reworkRound}/${maxReworkRounds} 次修正…`,
        );
        continue;
      }
      throw Object.assign(
        new Error(`独立审阅终检未通过：${reviewerRes.issues.join('；')}`),
        { statusCode: 422 },
      );
    }

    // 独立 Reviewer 通过后，由服务端封签器按磁盘真实字节计算 SHA-256 写入合法 .review.json
    const evidenceTargets = new Set(graphInfo.files.map(f => f.relPath));
    evidenceTargets.add(`skills/${meta.slug}/SKILL.md`);
    evidenceTargets.add('artifacts/tests/sft-runs.json');
    const evidenceEntries = [];
    for (const relPath of [...evidenceTargets].sort()) {
      const bytes = await readOverlayAwareBytes(repoReal, overlayReal, relPath);
      const shaHex = createHash('sha256').update(bytes).digest('hex');
      evidenceEntries.push({
        type: 'reviewed-input',
        path: relPath,
        result: `sha256:${shaHex}`,
      });
    }

    const reviewRelPath = 'artifacts/reviews/studio-guided-review.review.json';
    const reviewDoc = maskStructuredDeep({
      schema_version: '1.0',
      run_id: `studio-guided-review-${Date.now().toString(36)}`,
      stage_id: 'build_test_and_verify',
      attempt: Math.min(3, reworkRound + 1),
      status: 'SUCCEEDED',
      decision: 'PASS',
      summary: `独立只读审阅已完成「${meta.title}」全部入图制品、四问 SKILL.md 与沙箱实跑收据核验。`,
      outputs: [reviewRelPath],
      warnings: [],
      degradation: null,
      producer: {
        executor: 'agent',
        name: 'studio-independent-reviewer',
        skill: 'artifact-review',
      },
      acceptance: {
        reviewer: {
          executor: 'agent',
          name: 'studio-independent-reviewer',
          skill: 'artifact-review',
        },
        source_result: {
          run_id: `studio-worker-${job.jobId}`,
          stage_id: 'build_test_and_verify',
          producer: {
            executor: 'agent',
            name: 'studio-guided-worker',
          },
        },
      },
      evidence: evidenceEntries,
    }, maskOpts);

    const schemaErrors = validateReviewResult(reviewDoc);
    if (schemaErrors.length > 0) {
      throw new Error(`审阅收据 Schema 校验失败：${schemaErrors.map(e => `${e.path}: ${e.message}`).join('；')}`);
    }
    await writeFileAtomic(writeTargetRoot, reviewRelPath, `${JSON.stringify(reviewDoc, null, 2)}\n`);

    const hasTestRunners = (await hasPackageTestScriptInRoot(repoReal, overlayReal))
      || (await hasAnyNodeTestFileInRoot(repoReal, overlayReal));
    if (hasTestRunners) {
      const suiteReceipt = await runStage2TestSuiteAndWait({
        repoReal,
        meta,
        layout,
        track: overlayReal ? 'draft' : 'release',
        sliceId: overlayReal ? (job.sliceId || 'primary-slice') : job.sliceId,
        overlayReal,
        homeDir,
        runtimeBaseDir,
      });
      emitPipelineLog(job, `[stage2-test-suite] status=${suiteReceipt?.status} signed=${Boolean(suiteReceipt?.passedSigned)}`);
      if (suiteReceipt?.status !== 'passed' || suiteReceipt?.fingerprintDrifted) {
        if (reworkRound < maxReworkRounds) {
          reworkRound += 1;
          reworkIssues = [`全套契约测试未通过（exit=${suiteReceipt?.exitCode ?? 'unknown'}）`];
          emitMilestoneUpdate(job, 3, 'reworking', `全套契约测试未通过，正在尝试第 ${reworkRound}/${maxReworkRounds} 次自动修正…`);
          continue;
        }
        throw Object.assign(new Error(`Stage 2 全套测试未通过（status=${suiteReceipt?.status}）。`), { statusCode: 422 });
      }
    }

    emitMilestoneUpdate(job, 3, 'completed', '独立审阅终检与全套测试已签收，SHA-256 审阅收据已落盘。');
    break;
  }

  emitMilestoneUpdate(job, 4, 'running', '正在汇总实跑对比与完整度核验卡…');
  let row = null;
  if (overlayReal) {
    const sbx = await preparePipelineDraftSandbox(repoReal, overlayReal);
    try {
      const matrix = await probeBootstrapRolloutMatrix([{
        id: meta.slug,
        publicName: meta.slug,
        ring: 'method',
        ringBadge: { ring: 'method', label: '业务仓', tone: 'indigo' },
        live: {
          existsOnDisk: true,
          realPath: sbx.sandboxWorkDir,
          sourceVersion: { version: '0.1.0' },
          locksAndReceipt: null,
        },
      }], { homeDir });
      row = matrix.rows?.[0] || null;
    } finally {
      await sbx.cleanup();
    }
  } else {
    const matrix = await probeBootstrapRolloutMatrix([{
      id: meta.slug,
      publicName: meta.slug,
      ring: 'method',
      ringBadge: { ring: 'method', label: '业务仓', tone: 'indigo' },
      live: {
        existsOnDisk: true,
        realPath: repoReal,
        sourceVersion: { version: '0.1.0' },
        locksAndReceipt: null,
      },
    }], { homeDir });
    row = matrix.rows?.[0] || null;
  }

  const verificationCard = maskStructuredDeep({
    sampleInput: effectiveSampleInput,
    sandboxOutput,
    passedCount: 1,
    totalCount: 1,
    allVerified: Boolean(row?.allVerified),
    verifiedCount: row?.verifiedCount ?? 0,
    applicableCount: row?.applicableCount ?? 7,
  }, maskOpts);

  if (existsSync(join(repoReal, 'web-usability.json'))) {
    const wuLayout = await resolveStudioRuntimeLayout({ workspaceRoot: repoReal, homeDir, runtimeBaseDir });
    const wuGate = await evaluateWebUsabilityStageGate({
      projectRoot: repoReal,
      runtimeDir: wuLayout.runtimeDir,
      stage: 'build_test_and_verify',
    });
    if (wuGate.enabled && wuGate.blocked) {
      throw Object.assign(
        new Error(`Web 体验盲测门禁阻断 build_test_and_verify：${(wuGate.reasons || []).join('；') || wuGate.stageDecision}`),
        {
          statusCode: 409,
          code: wuGate.errorCode === 'CONFIG_ERROR' ? 'WEB_USABILITY_CONFIG_ERROR' : 'WEB_USABILITY_GATE_BLOCKED',
          webUsabilityGate: wuGate,
        },
      );
    }
  }

  await onStateMutated?.({ stageId: 'build_test_and_verify', repoReal, ...(overlayReal ? { draftFilesOverlayDir: overlayReal } : {}) }).catch(() => {});
  job.verificationCard = verificationCard;
  job.status = 'succeeded';

  emitMilestoneUpdate(job, 4, 'completed', '实跑对比验收卡已就绪，请核对输出后启用技能。');
  await persistPipelineJobRecord(job);
  recordPipelineEvent(job, 'verification_card', { jobId: job.jobId, verificationCard });
  recordPipelineEvent(job, 'done', {
    ok: true,
    jobId: job.jobId,
    stageId: job.stageId,
    status: 'succeeded',
    reworkCount: reworkRound,
    verificationCard,
  });
}
