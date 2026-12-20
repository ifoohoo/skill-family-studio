// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU018
// @feature STU022
// @scenario S-015
// @scenario S-023
// @scenario S-027

/**
 * 流水线阶段三（activate_or_publish）与宿主软链挂载、三真值门禁核验及里程碑初始化。
 */

import { existsSync } from 'node:fs';
import {
  lstat,
  mkdir,
  realpath,
  symlink,
  unlink,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import {
  basename,
  dirname,
  join,
  resolve,
} from 'node:path';
import { evaluateWebUsabilityStageGate } from '../web-usability-bridge.mjs';
import { isPureDocsExemptRepo, listEvalVaultCases, readBlindEvalReceipt } from '../blind-eval-runner.mjs';
import { computeEffectiveReviewStatus, readStudioReviewStore, splitQualifiedTargetId } from '../review-state.mjs';
import { probeBootstrapRolloutMatrix } from '../rollout-matrix-inspector.mjs';
import {
  normalizeSliceId,
  readPendingConfirmStore,
  readUiState,
  resolveEffectiveRuntimeLlm,
  resolveStudioRuntimeLayout,
} from '../runtime-store.mjs';
import { computeRepoCompositeFingerprint, getRepoLiveTestStatus } from '../test-suite-runner.mjs';
import {
  isRegularFileInOverlayOrRepo,
  resolvePipelineOverlayDir,
} from './sandbox.mjs';
import {
  detectRepoSkillSlugAndTitle,
  emitMilestoneUpdate,
  persistPipelineJobRecord,
  recordPipelineEvent,
} from './stage-helpers.mjs';

async function safeSymlinkMount(targetLinkPath, sourceRealPath) {
  await mkdir(dirname(targetLinkPath), { recursive: true });
  try {
    const st = await lstat(targetLinkPath);
    if (!st.isSymbolicLink()) {
      throw Object.assign(
        new Error(`目标挂载路径已存在非软链用户目录，已安全中止以避免覆盖：${targetLinkPath}`),
        { statusCode: 409, code: 'HOST_MOUNT_CONFLICT' },
      );
    }
    await unlink(targetLinkPath);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  await symlink(sourceRealPath, targetLinkPath, 'dir');
}

/**
 * Step 5：将通过验证的技能安全软链挂载至目标宿主目录（绝不触碰宿主全局 config.json）。
 */
export async function activateSkillToHosts({
  repoReal,
  homeDir = homedir(),
  runtimeBaseDir = null,
  hostTargetsRoot = null,
} = {}) {
  if (!repoReal) {
    throw Object.assign(new Error('缺少目标技能项目路径。'), { statusCode: 400 });
  }
  const canonicalRepo = await realpath(resolve(repoReal));
  const meta = await detectRepoSkillSlugAndTitle(canonicalRepo, { homeDir, runtimeBaseDir });
  const targetBase = hostTargetsRoot ? resolve(hostTargetsRoot) : resolve(homeDir);

  const agyMountPath = join(targetBase, '.gemini', 'config', 'plugins', meta.slug);
  const dshMountPath = join(targetBase, '.dsh', 'skills', meta.slug);
  const skillSourceDir = join(canonicalRepo, 'skills', meta.slug);
  if (!existsSync(join(canonicalRepo, 'plugin.json')) || !existsSync(join(skillSourceDir, 'SKILL.md'))) {
    throw Object.assign(new Error('项目尚未完成技能清单与 SKILL.md 构建，请先执行前序构建步骤。'), { statusCode: 400 });
  }

  await safeSymlinkMount(agyMountPath, canonicalRepo);
  await safeSymlinkMount(dshMountPath, skillSourceDir);

  return {
    ok: true,
    slug: meta.slug,
    mountedPaths: [agyMountPath, dshMountPath],
    usageHint: `技能「${meta.title}」已启用！现在可以在任意智能体对话中直接说：“用 ${meta.slug} 帮我处理这份材料”。`,
  };
}

async function verifyStage3ThreeTruthGate({
  repoReal,
  repoId = null,
  reviewsPath = null,
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = null,
  draftFilesOverlayDir = null,
  meta = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot: repoReal, homeDir, runtimeBaseDir });
  const track = draftFilesOverlayDir ? 'draft' : 'release';
  const normSliceId = sliceId ? normalizeSliceId(sliceId) : 'primary-slice';
  const effectiveSliceForQuery = draftFilesOverlayDir ? normSliceId : sliceId;
  const effectiveRepoId = repoId || meta?.slug || null;
  const reasons = [];

  const [store, uiRead, compositeFp] = await Promise.all([
    readStudioReviewStore(repoReal, { reviewsPath: reviewsPath || undefined, homeDir, runtimeBaseDir }).catch(() => ({ decisions: {}, annotations: [] })),
    readUiState({ workspaceRoot: repoReal, homeDir, runtimeBaseDir }).catch(() => null),
    computeRepoCompositeFingerprint({
      repoRoot: repoReal,
      repoId: effectiveRepoId,
      reviewsPath: reviewsPath || layout.reviewsFile,
      homeDir,
      runtimeBaseDir,
      runtimeDir: layout.runtimeDir,
      track,
      sliceId: effectiveSliceForQuery,
      draftFilesOverlayDir,
    }),
  ]);

  // 真值 1：零未决审阅驳回、零未解决批注、零未关闭 #RET 退回单
  const matchRepoIds = new Set([effectiveRepoId, meta?.slug, layout.rootDigest, basename(repoReal)].filter(Boolean));
  let changesRequestedCount = 0;
  const checkedTargets = new Set();
  for (const k of Object.keys(store?.decisions || {})) {
    const { repoId } = splitQualifiedTargetId(k);
    if (repoId === null || matchRepoIds.has(repoId)) checkedTargets.add(k);
  }
  for (const ann of Array.isArray(store?.annotations) ? store.annotations : []) {
    if (!ann?.target) continue;
    const { repoId } = splitQualifiedTargetId(ann.target);
    if (repoId === null || matchRepoIds.has(repoId)) checkedTargets.add(ann.target);
  }
  for (const target of checkedTargets) {
    if (computeEffectiveReviewStatus(target, store) === 'changes_requested') {
      changesRequestedCount += 1;
    }
  }
  const unresolvedAnnotationsCount = (Array.isArray(store?.annotations) ? store.annotations : [])
    .filter(ann => {
      if (!ann || ann.resolved) return false;
      const { repoId } = splitQualifiedTargetId(ann.target || '');
      return repoId === null || matchRepoIds.has(repoId);
    }).length;
  const openRetCount = Array.isArray(uiRead?.state?.returnSamples)
    ? uiRead.state.returnSamples.filter(item => item && !item.resolved).length
    : (uiRead?.state?.returnedSampleTodo && !uiRead.state.returnedSampleTodo.resolved ? 1 : 0);
  const hasOpenRet = openRetCount > 0;
  const pendingConfirmState = await readPendingConfirmStore({
    workspaceRoot: repoReal,
    homeDir,
    runtimeBaseDir,
  }).catch(() => ({ pendingConfirmCount: 0 }));
  if (changesRequestedCount > 0) {
    reasons.push(`存在 ${changesRequestedCount} 项审阅结论标记为「需修改」`);
  }
  if (unresolvedAnnotationsCount > 0) {
    reasons.push(`存在 ${unresolvedAnnotationsCount} 条尚未解决的审阅批注`);
  }
  if (hasOpenRet) {
    reasons.push(`存在 ${openRetCount} 条未闭环的本地返工单待处理`);
  }
  if (pendingConfirmState.pendingConfirmCount > 0) {
    reasons.push(`存在 ${pendingConfirmState.pendingConfirmCount} 项处于待确认（pending_confirm）的智能体修订`);
  }

  // 真值 2：存在合格 test-runs 收据（且指纹未脏）
  const liveTestStatus = await getRepoLiveTestStatus(
    { id: meta?.slug || basename(repoReal), name: meta?.slug || basename(repoReal), realPath: repoReal },
    layout.runtimeDir,
    {
      track,
      sliceId: effectiveSliceForQuery,
      draftFilesOverlayDir,
      homeDir,
      runtimeBaseDir,
      compositeFingerprint: compositeFp,
    },
  );
  if (!liveTestStatus?.hasValidPassReceipt) {
    reasons.push('尚无有效的全套/冒烟测试通过收据');
  } else if (liveTestStatus?.dirtySinceLastPass) {
    reasons.push('最近一次测试通过后代码或台账发生变更，需重新跑测');
  }

  // 真值 3：纯文档豁免、纯脚本确定性工具（runtimeLlm === 'none'）豁免，或全部盲测样例定标且 blind-eval 收据通过
  const pureDocsExempt = await isPureDocsExemptRepo({
    repoReal,
    draftFilesOverlayDir,
    evalVaultCasesDir: layout.evalVaultCasesDir,
  });
  const vaultResPreview = !pureDocsExempt
    ? await listEvalVaultCases({
        workspaceRoot: repoReal,
        homeDir,
        runtimeBaseDir,
        sliceId: normSliceId,
      }).catch(() => ({ cases: [] }))
    : { cases: [] };
  const blindReceiptPreview = !pureDocsExempt
    ? await readBlindEvalReceipt({
        workspaceRoot: repoReal,
        homeDir,
        runtimeBaseDir,
        track,
        sliceId: normSliceId,
      }).catch(() => null)
    : null;
  const hasSkillFilesNow = Boolean(
    (draftFilesOverlayDir && existsSync(join(draftFilesOverlayDir, 'skills')))
    || existsSync(join(repoReal, 'skills')),
  );
  const resolvedStageRuntimeLlm = resolveEffectiveRuntimeLlm({
    explicitRuntimeLlm: meta?.runtimeLlm || null,
    uiState: uiRead?.state || null,
    sliceId: normSliceId,
    repoInfo: { hasSkillFiles: hasSkillFilesNow },
    hasBlindEvalData: (Array.isArray(vaultResPreview?.cases) && vaultResPreview.cases.length > 0) || Boolean(blindReceiptPreview),
    isPureDocsExempt: pureDocsExempt,
  });
  const isDeterministicScriptExempt = resolvedStageRuntimeLlm === 'none';
  if (!pureDocsExempt && !isDeterministicScriptExempt) {
    const vaultRes = await listEvalVaultCases({
      workspaceRoot: repoReal,
      homeDir,
      runtimeBaseDir,
      sliceId: normSliceId,
    });
    const vaultCases = Array.isArray(vaultRes?.cases) ? vaultRes.cases : [];
    const uncalibrated = vaultCases.filter(c => c.humanExpectedVerdict !== 'allow' && c.humanExpectedVerdict !== 'block');
    if (vaultCases.length === 0) {
      reasons.push('非纯文档项目缺少 eval-vault/cases 盲测题集');
    } else if (uncalibrated.length > 0) {
      reasons.push(`尚有 ${uncalibrated.length} 道盲测样本未人工点选定标`);
    } else {
      const blindReceipt = await readBlindEvalReceipt({
        workspaceRoot: repoReal,
        homeDir,
        runtimeBaseDir,
        track,
        sliceId: normSliceId,
      });
      if (!blindReceipt || blindReceipt.passed !== true) {
        reasons.push('尚未通过无小抄独立盲测（eval-vault）');
      } else if (!blindReceipt.compositeFingerprint || (compositeFp && blindReceipt.compositeFingerprint !== compositeFp)) {
        reasons.push('盲测收据复合指纹已过期或缺失，需重跑无小抄盲测');
      } else if (blindReceipt.humanOracleDigest && vaultRes.humanOracleDigest && blindReceipt.humanOracleDigest !== vaultRes.humanOracleDigest) {
        reasons.push('人工定标真值摘要与盲测收据不一致');
      }
    }
  }

  if (existsSync(join(repoReal, 'web-usability.json'))) {
    const wuGate = await evaluateWebUsabilityStageGate({
      projectRoot: repoReal,
      runtimeDir: layout.runtimeDir,
      stage: 'activate_or_publish',
    });
    if (wuGate.enabled && wuGate.blocked) {
      for (const r of (wuGate.reasons && wuGate.reasons.length > 0 ? wuGate.reasons : [`Web 体验盲测门禁未放行（${wuGate.stageDecision}）`])) {
        reasons.push(r);
      }
    }
  }

  if (reasons.length > 0) {
    throw Object.assign(
      new Error(`启用与宿主挂载受三真值门禁阻断：${reasons.join('；')}`),
      { statusCode: 409, code: 'THREE_TRUTH_GATE_FAILED', reasons },
    );
  }
}

export async function runActivateOrPublishPipeline(
  job,
  {
    repoReal,
    repoId = null,
    reviewsPath = null,
    homeDir,
    runtimeBaseDir = null,
    hostTargetsRoot,
    onStateMutated,
    draftFilesOverlayDir = null,
  },
) {
  emitMilestoneUpdate(job, 1, 'running', '正在核验插件清单与三真值门禁状态…');
  const canonicalRepo = await realpath(resolve(repoReal));
  const overlayReal = await resolvePipelineOverlayDir(draftFilesOverlayDir, { createIfMissing: false });
  const meta = await detectRepoSkillSlugAndTitle(canonicalRepo, {
    homeDir,
    runtimeBaseDir,
    draftFilesOverlayDir: overlayReal,
  });
  if (
    !(await isRegularFileInOverlayOrRepo(canonicalRepo, overlayReal, 'plugin.json'))
    || !(await isRegularFileInOverlayOrRepo(canonicalRepo, overlayReal, `skills/${meta.slug}/SKILL.md`))
  ) {
    throw Object.assign(new Error('技能包尚未生成 plugin.json 或 SKILL.md，请先完成构建步骤。'), { statusCode: 400 });
  }
  await verifyStage3ThreeTruthGate({
    repoReal: canonicalRepo,
    repoId,
    reviewsPath,
    homeDir,
    runtimeBaseDir,
    sliceId: job.sliceId,
    draftFilesOverlayDir: overlayReal,
    meta,
  });
  emitMilestoneUpdate(job, 1, 'completed', '技能清单与三真值门禁全部核验通过。');

  emitMilestoneUpdate(job, 2, 'running', '正在将技能安全挂载至本机智能体插件目录…');
  const activation = await activateSkillToHosts({ repoReal: canonicalRepo, homeDir, runtimeBaseDir, hostTargetsRoot });
  emitMilestoneUpdate(job, 2, 'completed', `已安全挂载至 ${activation.mountedPaths.length} 个宿主插件目录。`);

  emitMilestoneUpdate(job, 3, 'running', '正在复核双宿主可见性与矩阵完整度…');
  const targetHomeForProbe = hostTargetsRoot ? resolve(hostTargetsRoot) : resolve(homeDir);
  const matrix = await probeBootstrapRolloutMatrix([{
    id: meta.slug,
    publicName: meta.slug,
    ring: 'method',
    ringBadge: { ring: 'method', label: '业务仓', tone: 'indigo' },
    live: {
      existsOnDisk: true,
      realPath: canonicalRepo,
      sourceVersion: { version: '0.1.0' },
      locksAndReceipt: null,
    },
  }], { homeDir: targetHomeForProbe });
  const rolloutRow = matrix.rows?.[0] || null;
  emitMilestoneUpdate(job, 3, 'completed', `双宿主挂载校验完成（就绪度 ${rolloutRow?.verifiedCount ?? 0}/${rolloutRow?.applicableCount ?? 7}）。`);

  emitMilestoneUpdate(job, 4, 'running', '正在生成技能立即可用指引…');
  await onStateMutated?.({ stageId: 'activate_or_publish', repoReal: canonicalRepo }).catch(() => {});
  const result = {
    ...activation,
    rolloutRow,
  };
  job.result = result;
  job.status = 'succeeded';
  emitMilestoneUpdate(job, 4, 'completed', activation.usageHint);
  await persistPipelineJobRecord(job);
  recordPipelineEvent(job, 'done', {
    ok: true,
    jobId: job.jobId,
    stageId: job.stageId,
    status: 'succeeded',
    mountedPaths: activation.mountedPaths,
    usageHint: activation.usageHint,
    result,
  });
}

export function createInitialMilestones(stageId) {
  if (stageId === 'reverse_and_contract') {
    return [
      { index: 1, id: 'draft_rules', title: '撰写规则与验收初稿', status: 'pending', humanMessage: '等待开始整理规则与场景…' },
      { index: 2, id: 'graph_check', title: '格式与图谱确定性硬检', status: 'pending', humanMessage: '等待核对结构与关联…' },
      { index: 3, id: 'independent_review', title: '独立只读审阅员交叉复核', status: 'pending', humanMessage: '等待独立审阅员复核…' },
      { index: 4, id: 'decision_card', title: '生成人话拍板卡', status: 'pending', humanMessage: '等待输出人话拍板卡…' },
    ];
  }
  if (stageId === 'build_test_and_verify') {
    return [
      { index: 1, id: 'build_skill_bundle', title: '生成规范技能与多宿主包', status: 'pending', humanMessage: '等待生成技能与多宿主清单…' },
      { index: 2, id: 'sandbox_trial', title: '隔离沙箱真实样例试跑', status: 'pending', humanMessage: '等待沙箱试跑…' },
      { index: 3, id: 'final_review', title: '独立审阅员终检签收', status: 'pending', humanMessage: '等待独立审阅终检…' },
      { index: 4, id: 'verification_card', title: '呈交实跑对比验收卡', status: 'pending', humanMessage: '等待汇总试跑对比卡…' },
    ];
  }
  return [
    { index: 1, id: 'verify_ready', title: '核验插件清单与前置收据', status: 'pending', humanMessage: '等待核验插件清单…' },
    { index: 2, id: 'mount_hosts', title: '安全挂载至本机宿主目录', status: 'pending', humanMessage: '等待建立宿主软链…' },
    { index: 3, id: 'verify_mount', title: '复核宿主挂载可见性', status: 'pending', humanMessage: '等待复核挂载状态…' },
    { index: 4, id: 'ready_hint', title: '生成技能启用指引', status: 'pending', humanMessage: '等待生成使用提示…' },
  ];
}
