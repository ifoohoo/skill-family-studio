// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU018
// @feature STU022
// @scenario S-015
// @scenario S-023
// @scenario S-027

/**
 * 受管流水线作业调度控制：启动、暂停、检查点恢复、SSE 订阅与状态快照。
 */

import { projectA2Value } from '../i18n/a2-projection.mjs';
import { randomBytes } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { assertSafePathWithinBase } from '../app-installer.mjs';
import { sanitizePublicText } from '../markdown-render.mjs';
import {
  normalizeSliceId,
  readUiState,
  resolveStudioRuntimeLayout,
  writeUiState,
} from '../runtime-store.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import {
  ALLOWED_PIPELINE_STAGES,
  MAX_PIPELINE_JOBS,
  MAX_PIPELINE_SSE_CLIENTS,
  isDirNoFollow,
  isRegularFileNoFollow,
  pipelineJobs,
  sanitizeSegment,
} from './environment.mjs';
import {
  maskStructuredDeep,
  resolvePipelineOverlayDir,
  resolveSecurityContext,
} from './sandbox.mjs';
import {
  emitMilestoneUpdate,
  emitPipelineLog,
  persistPipelineJobRecord,
  recordPipelineEvent,
} from './stage-helpers.mjs';
import { runBuildTestAndVerifyPipeline, runReverseAndContractPipeline } from './stage-runs.mjs';
import { createInitialMilestones, runActivateOrPublishPipeline } from './jobs-activation.mjs';

/**
 * 启动窗口内受管自动双检与返工流水线作业，支持 SSE 实时流式推送与状态快照查询。
 */
export async function startManagedPipelineJob({
  stageId,
  repoReal,
  repoId = null,
  reviewsPath = null,
  hostId = 'auto',
  userDecision = null,
  sampleText = '',
  homeDir = homedir(),
  runtimeBaseDir = null,
  workspaceRoot = null,
  sliceId = null,
  mockRunner = null,
  onStateMutated = null,
  hostTargetsRoot = null,
  draftFilesOverlayDir = null,
  extraSecrets = [],
} = {}) {
  if (!ALLOWED_PIPELINE_STAGES.includes(stageId)) {
    throw Object.assign(
      new Error(`不支持的流水线阶段：${String(stageId ?? '')}（仅支持 reverse_and_contract / build_test_and_verify / activate_or_publish）。`),
      { statusCode: 400, code: 'INVALID_STAGE_ID' },
    );
  }
  if (!repoReal || !(await isDirNoFollow(resolve(repoReal)))) {
    throw Object.assign(new Error('目标项目目录不存在或为符号链接，无法启动流水线。'), { statusCode: 400 });
  }
  const canonicalRepo = await realpath(resolve(repoReal));
  const validatedOverlayDir = await resolvePipelineOverlayDir(draftFilesOverlayDir, {
    createIfMissing: stageId !== 'activate_or_publish',
  });

  if (pipelineJobs.size >= MAX_PIPELINE_JOBS) {
    const oldest = pipelineJobs.keys().next().value;
    if (oldest) pipelineJobs.delete(oldest);
  }

  const jobId = `pipe-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
  const normalizedSlice = sliceId ? normalizeSliceId(sliceId) : null;
  const securityCtx = await resolveSecurityContext({
    workspaceRoot: workspaceRoot ? resolve(workspaceRoot) : canonicalRepo,
    homeDir,
    runtimeBaseDir,
    extraSecrets,
  });
  const maskOpts = { extraSecrets: securityCtx.secretLiterals, endpointTier: securityCtx.endpointTier };
  const job = {
    jobId,
    stageId,
    sliceId: normalizedSlice,
    workspaceRoot: workspaceRoot ? resolve(workspaceRoot) : canonicalRepo,
    repoReal: canonicalRepo,
    draftFilesOverlayDir: validatedOverlayDir,
    extraSecrets: securityCtx.secretLiterals,
    homeDir,
    runtimeBaseDir,
    hostId,
    userDecision: maskStructuredDeep(userDecision, maskOpts),
    sampleText: maskSensitiveLiterals(String(sampleText ?? ''), maskOpts),
    hostTargetsRoot,
    abortController: new AbortController(),
    pauseRequested: false,
    status: 'running',
    milestones: createInitialMilestones(stageId),
    logs: [],
    events: [],
    subscribers: new Set(),
    decisionCard: null,
    verificationCard: null,
    lastCheckpointCard: {
      jobId,
      stageId,
      milestoneIndex: 1,
      milestoneId: 'start',
      title: '启动受管流水线',
      status: 'running',
      humanMessage: '已提交受管流水线任务…',
      updatedAt: new Date().toISOString(),
    },
    result: null,
    error: null,
    errorCode: null,
  };
  pipelineJobs.set(jobId, job);

  const runAsync = async () => {
    await persistPipelineJobRecord(job);
    try {
      if (stageId === 'reverse_and_contract') {
        await runReverseAndContractPipeline(job, {
          repoReal: canonicalRepo,
          hostId,
          userDecision,
          sampleText,
          homeDir,
          runtimeBaseDir,
          mockRunner,
          onStateMutated,
          draftFilesOverlayDir: validatedOverlayDir,
          extraSecrets: securityCtx.secretLiterals,
        });
      } else if (stageId === 'build_test_and_verify') {
        await runBuildTestAndVerifyPipeline(job, {
          repoReal: canonicalRepo,
          hostId,
          userDecision,
          sampleText,
          homeDir,
          runtimeBaseDir,
          mockRunner,
          onStateMutated,
          draftFilesOverlayDir: validatedOverlayDir,
          extraSecrets: securityCtx.secretLiterals,
        });
      } else {
        await runActivateOrPublishPipeline(job, {
          repoReal: canonicalRepo,
          repoId,
          reviewsPath,
          homeDir,
          runtimeBaseDir,
          hostTargetsRoot,
          onStateMutated,
          draftFilesOverlayDir: validatedOverlayDir,
        });
      }
    } catch (err) {
      if (job.pauseRequested || err?.code === 'PIPELINE_PAUSED' || job.status === 'paused') {
        job.status = 'paused';
        await persistPipelineJobRecord(job);
        return;
      }
      job.status = 'failed';
      job.errorCode = err?.code || 'PIPELINE_FAILED';
      job.error = sanitizePublicText(maskSensitiveLiterals(err?.message || '流水线执行失败', maskOpts));
      const activeIdx = job.milestones.findIndex(m => m.status === 'running' || m.status === 'reworking');
      const idx = activeIdx >= 0 ? activeIdx + 1 : 1;
      emitMilestoneUpdate(job, idx, 'failed', job.error);
      emitPipelineLog(job, `[error:${job.errorCode}] ${job.error}`);
      await persistPipelineJobRecord(job);
      recordPipelineEvent(job, 'done', {
        ok: false,
        jobId: job.jobId,
        stageId: job.stageId,
        status: 'failed',
        errorCode: job.errorCode,
        error: job.error,
      });
    }
  };

  setImmediate(runAsync);
  return {
    ok: true,
    jobId,
    stageId,
    sliceId: normalizedSlice,
    status: job.status,
    streamUrl: `/api/studio/pipeline/stream?jobId=${encodeURIComponent(jobId)}`,
  };
}

/**
 * 人工暂停受管流水线任务，安全中止子进程并保存检查点卡到仓外运行态存储。
 */
export async function pauseManagedPipelineJob({
  jobId = null,
  sliceId = null,
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  const effectiveSliceId = sliceId ? normalizeSliceId(sliceId) : null;
  let job = jobId ? pipelineJobs.get(String(jobId).trim()) || null : null;
  if (!job && effectiveSliceId) {
    for (const candidate of pipelineJobs.values()) {
      if (candidate.sliceId === effectiveSliceId && (candidate.status === 'running' || candidate.status === 'reworking')) {
        job = candidate;
        break;
      }
    }
  }
  const nowIso = new Date().toISOString();
  let checkpointCard = null;
  let pausedJobId = jobId ? String(jobId).trim() : null;

  if (job) {
    pausedJobId = job.jobId;
    job.pauseRequested = true;
    job.status = 'paused';
    const activeIdx = job.milestones.findIndex(m => m.status === 'running' || m.status === 'reworking');
    const idx = activeIdx >= 0 ? activeIdx + 1 : 1;
    const activeMilestone = job.milestones[idx - 1];
    if (activeMilestone) activeMilestone.status = 'paused';
    checkpointCard = {
      ...(job.lastCheckpointCard || {}),
      jobId: job.jobId,
      stageId: job.stageId,
      milestoneIndex: idx,
      milestoneId: activeMilestone?.id || job.lastCheckpointCard?.milestoneId || 'paused',
      title: activeMilestone?.title || job.lastCheckpointCard?.title || '人工暂停检查点',
      status: 'paused',
      pausedAt: nowIso,
      humanMessage: '已由用户暂停，保留检查点卡待恢复继续执行。',
      userDecision: job.userDecision || null,
      sampleText: job.sampleText || '',
    };
    job.lastCheckpointCard = checkpointCard;
    try { job.abortController?.abort(Object.assign(new Error('流水线任务已被用户暂停'), { code: 'PIPELINE_PAUSED' })); } catch {}
    await persistPipelineJobRecord(job);
    recordPipelineEvent(job, 'paused', {
      ok: true,
      jobId: job.jobId,
      stageId: job.stageId,
      status: 'paused',
      lastCheckpointCard: checkpointCard,
    });
    recordPipelineEvent(job, 'done', {
      ok: true,
      jobId: job.jobId,
      stageId: job.stageId,
      status: 'paused',
      lastCheckpointCard: checkpointCard,
    });
  }

  const effectiveRoot = job?.workspaceRoot || workspaceRoot;
  const effectiveHome = job?.homeDir ?? homeDir;
  const effectiveBase = job?.runtimeBaseDir ?? runtimeBaseDir;
  if (effectiveRoot) {
    try {
      const targetSlice = job?.sliceId || effectiveSliceId;
      const uiRead = await readUiState({ workspaceRoot: effectiveRoot, homeDir: effectiveHome, runtimeBaseDir: effectiveBase });
      const nextState = structuredClone(uiRead.state);
      const resolvedSliceId = targetSlice
        || nextState.activeWizardSliceId
        || nextState.focusCursor?.activeSliceId
        || Object.keys(nextState.wizardBySlice || {})[0];
      if (resolvedSliceId && nextState.wizardBySlice?.[resolvedSliceId]) {
        nextState.wizardBySlice[resolvedSliceId].runStatus = 'paused';
        nextState.wizardBySlice[resolvedSliceId].lastCheckpointCard = checkpointCard
          || nextState.wizardBySlice[resolvedSliceId].lastCheckpointCard
          || {
            jobId: pausedJobId,
            status: 'paused',
            pausedAt: nowIso,
            humanMessage: '已暂停，等待恢复执行。',
          };
        await writeUiState({ workspaceRoot: effectiveRoot, homeDir: effectiveHome, runtimeBaseDir: effectiveBase }, nextState);
      }
    } catch {}
  }

  return {
    ok: true,
    jobId: pausedJobId,
    status: 'paused',
    lastCheckpointCard: checkpointCard,
  };
}

/**
 * 从已暂停或中断的检查点恢复执行受管流水线任务。
 */
export async function resumeManagedPipelineJob({
  jobId = null,
  sliceId = null,
  workspaceRoot = '.',
  repoReal = null,
  homeDir = homedir(),
  runtimeBaseDir = null,
  hostId = 'auto',
  userDecision = null,
  supplementText = '',
  sampleText = '',
  mockRunner = null,
  onStateMutated = null,
  hostTargetsRoot = null,
  draftFilesOverlayDir = null,
  extraSecrets = [],
} = {}) {
  const prevJob = jobId ? pipelineJobs.get(String(jobId).trim()) || null : null;
  const effectiveRoot = prevJob?.workspaceRoot || repoReal || workspaceRoot;
  const uiRead = await readUiState({ workspaceRoot: effectiveRoot, homeDir, runtimeBaseDir }).catch(() => null);
  const normSlice = sliceId
    ? normalizeSliceId(sliceId)
    : (prevJob?.sliceId || uiRead?.state?.activeWizardSliceId || uiRead?.state?.focusCursor?.activeSliceId || null);
  const sliceEntry = normSlice ? uiRead?.state?.wizardBySlice?.[normSlice] : null;
  const savedCp = prevJob?.lastCheckpointCard || sliceEntry?.lastCheckpointCard || null;

  let persistedJob = null;
  if (!prevJob && jobId) {
    try {
      const layout = await resolveStudioRuntimeLayout({ workspaceRoot: effectiveRoot, homeDir, runtimeBaseDir });
      const jobPath = join(layout.jobsDir, `${sanitizeSegment(jobId, 'pipe-job')}.json`);
      await assertSafePathWithinBase(layout.safeBaseBoundary, jobPath);
      if (await isRegularFileNoFollow(jobPath)) {
        persistedJob = JSON.parse(await readFile(jobPath, 'utf8'));
      }
    } catch {}
  }

  const effectiveStageId = prevJob?.stageId || persistedJob?.stageId || savedCp?.stageId || 'reverse_and_contract';
  const effectiveRepoReal = prevJob?.repoReal || persistedJob?.repoReal || repoReal || effectiveRoot;
  const effectiveOverlayDir = draftFilesOverlayDir || prevJob?.draftFilesOverlayDir || persistedJob?.draftFilesOverlayDir || null;
  const trimmedSupplement = typeof supplementText === 'string' && supplementText.trim()
    ? supplementText.trim()
    : (typeof sampleText === 'string' && sampleText.trim() ? sampleText.trim() : '');
  let effectiveDecision = userDecision ?? prevJob?.userDecision ?? persistedJob?.userDecision ?? savedCp?.userDecision ?? null;
  if (trimmedSupplement) {
    effectiveDecision = {
      ...(effectiveDecision && typeof effectiveDecision === 'object' ? effectiveDecision : {}),
      revisionNote: effectiveDecision?.revisionNote || trimmedSupplement,
    };
  }
  const effectiveSample = sampleText || prevJob?.sampleText || persistedJob?.sampleText || savedCp?.sampleText || trimmedSupplement || '';

  if (uiRead?.state && normSlice && uiRead.state.wizardBySlice?.[normSlice]) {
    const nextState = structuredClone(uiRead.state);
    nextState.wizardBySlice[normSlice].runStatus = 'running';
    await writeUiState({ workspaceRoot: effectiveRoot, homeDir, runtimeBaseDir }, nextState).catch(() => {});
  }

  const started = await startManagedPipelineJob({
    stageId: effectiveStageId,
    repoReal: effectiveRepoReal,
    hostId: prevJob?.hostId || hostId,
    userDecision: effectiveDecision,
    sampleText: effectiveSample,
    homeDir,
    runtimeBaseDir,
    workspaceRoot: effectiveRoot,
    sliceId: normSlice,
    mockRunner,
    onStateMutated,
    hostTargetsRoot,
    draftFilesOverlayDir: effectiveOverlayDir,
    extraSecrets,
  });
  return {
    ...started,
    resumedFromJobId: prevJob?.jobId || persistedJob?.jobId || jobId || null,
    resumedFromCheckpoint: savedCp,
  };
}

/**
 * 订阅指定流水线作业的实时 SSE 事件流。
 */
export function subscribePipelineJob(jobId, res, { lastEventId = null } = {}) {
  const job = pipelineJobs.get(jobId);
  if (!job) {
    return { ok: false, statusCode: 404, error: `未找到指定的流水线任务：${String(jobId ?? '')}` };
  }
  if (job.status === 'running' && job.subscribers.size >= MAX_PIPELINE_SSE_CLIENTS) {
    return { ok: false, statusCode: 429, error: '当前流水线 SSE 订阅连接数已达上限，请稍后再试。' };
  }
  const parsedLastId = /^\d+$/.test(String(lastEventId ?? '').trim()) ? Number(String(lastEventId).trim()) : 0;
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
  });
  for (const ev of job.events) {
    const seq = Number.isInteger(ev.seq) ? ev.seq : 0;
    if (parsedLastId > 0 && seq > 0 && seq <= parsedLastId) continue;
    res.write(`${seq > 0 ? `id: ${seq}\n` : ''}event: ${ev.event}\ndata: ${JSON.stringify(ev.data)}\n\n`);
  }
  if (job.status !== 'running') {
    res.end();
    return { ok: true };
  }
  job.subscribers.add(res);
  const cleanup = () => job.subscribers.delete(res);
  res.once('close', cleanup);
  res.once('error', cleanup);
  return { ok: true };
}

/**
 * 读取流水线作业当前状态快照（供轮询或断线恢复）。
 */
function getPipelineJobSnapshotCore(jobId) {
  const job = pipelineJobs.get(jobId);
  if (!job) return null;
  return {
    ok: job.status !== 'failed',
    jobId: job.jobId,
    stageId: job.stageId,
    status: job.status,
    milestones: job.milestones.map(m => ({ ...m })),
    logs: [...job.logs],
    decisionCard: job.decisionCard,
    verificationCard: job.verificationCard,
    lastCheckpointCard: job.lastCheckpointCard || null,
    result: job.result,
    error: job.error,
    errorCode: job.errorCode,
  };
}

export function getPipelineJobSnapshot(jobId, locale = null) {
  return projectA2Value(getPipelineJobSnapshotCore(jobId), locale);
}
