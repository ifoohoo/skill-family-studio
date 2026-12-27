// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU018
// @feature STU022
// @scenario S-015
// @scenario S-023
// @scenario S-027

import { createHash } from 'node:crypto';
import {
  lstat,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  unlink,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { loadConfig, scanArtifacts, validateGraph } from 'artifact-graph';
import { readFileContained, writeFileAtomic } from 'skill-family-harness-node';
import { parse as parseYaml } from 'yaml';
import { assertSafePathWithinBase } from '../app-installer.mjs';
import { sanitizePublicText, stripYamlFrontmatter } from '../markdown-render.mjs';
import {
  buildStudioChildEnv,
  ensureStudioRuntimeDirs,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from '../runtime-store.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import {
  deriveSafeProjectSlug,
  isDirNoFollow,
  isRegularFileNoFollow,
  loadExecutionDriver,
  readManagedReplyFromTrace,
  sanitizeSegment,
} from './environment.mjs';
import {
  buildManagedSessionMetadata,
  isRegularFileInOverlayOrRepo,
  maskStructuredDeep,
  resolveHostForExecution,
  resolveSecurityContext,
} from './sandbox.mjs';
import { tryParseJsonPayload } from './distill.mjs';

export function recordPipelineEvent(job, event, data) {
  job.nextSeq = (job.nextSeq || 0) + 1;
  const seq = job.nextSeq;
  const payload = data && typeof data === 'object' && !Array.isArray(data)
    ? { seq, ...data }
    : data;
  const entry = { seq, event, data: payload, at: new Date().toISOString() };
  job.events.push(entry);
  if (event === 'log' && data?.text) {
    job.logs.push(String(data.text));
  }
  const frame = `id: ${seq}\nevent: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of job.subscribers) {
    try {
      res.write(frame);
      if (event === 'done') res.end();
    } catch {
      job.subscribers.delete(res);
    }
  }
  if (event === 'done') job.subscribers.clear();
}

export function emitMilestoneUpdate(job, index, status, humanMessage) {
  const m = job.milestones[index - 1];
  const cleanMsg = sanitizePublicText(humanMessage);
  if (m) {
    m.status = status;
    m.humanMessage = cleanMsg;
  }
  job.lastCheckpointCard = {
    jobId: job.jobId,
    stageId: job.stageId,
    milestoneIndex: index,
    milestoneId: m?.id || `step-${index}`,
    title: m?.title || '',
    status,
    humanMessage: cleanMsg,
    updatedAt: new Date().toISOString(),
  };
  recordPipelineEvent(job, 'milestone', {
    jobId: job.jobId,
    stageId: job.stageId,
    index,
    id: m?.id || `step-${index}`,
    title: m?.title || '',
    status,
    humanMessage: cleanMsg,
    milestones: job.milestones.map(item => ({ ...item })),
  });
}

export function emitPipelineLog(job, text) {
  const clean = sanitizePublicText(text);
  if (clean) recordPipelineEvent(job, 'log', { text: clean });
}

export async function snapshotDirTreeSha(dirAbs) {
  const map = new Map();
  let rootSt;
  try {
    rootSt = await lstat(dirAbs);
  } catch (err) {
    if (err?.code === 'ENOENT') return { exists: false, isSymlink: false, target: null, files: map };
    throw err;
  }
  if (rootSt.isSymbolicLink()) {
    const target = await readlink(dirAbs).catch(() => '<unreadable>');
    return { exists: true, isSymlink: true, target, files: map };
  }
  if (!rootSt.isDirectory()) {
    const bytes = await readFile(dirAbs).catch(() => Buffer.alloc(0));
    return {
      exists: true,
      isSymlink: false,
      target: null,
      files: new Map([['.', `file:${createHash('sha256').update(bytes).digest('hex')}`]]),
    };
  }
  async function walk(cur, prefix) {
    const entries = await readdir(cur, { withFileTypes: true }).catch(() => []);
    for (const ent of entries) {
      const full = join(cur, ent.name);
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
      if (ent.isSymbolicLink()) {
        const target = await readlink(full).catch(() => '<unreadable>');
        map.set(rel, `symlink:${target}`);
      } else if (ent.isDirectory()) {
        await walk(full, rel);
      } else if (ent.isFile()) {
        const bytes = await readFile(full);
        map.set(rel, `file:${createHash('sha256').update(bytes).digest('hex')}`);
      }
    }
  }
  await walk(dirAbs, '');
  return { exists: true, isSymlink: false, target: null, files: map };
}

function snapshotDiffers(beforeSnap, afterSnap) {
  if (beforeSnap.exists !== afterSnap.exists) return true;
  if (Boolean(beforeSnap.isSymlink) !== Boolean(afterSnap.isSymlink)) return true;
  if (beforeSnap.target !== afterSnap.target) return true;
  if (beforeSnap.files.size !== afterSnap.files.size) return true;
  for (const [k, v] of afterSnap.files.entries()) {
    if (beforeSnap.files.get(k) !== v) return true;
  }
  return false;
}

async function cleanupAddedTreeEntries(baseDir, beforeSnap, afterSnap) {
  if (!beforeSnap.exists || afterSnap.isSymlink) {
    try {
      const st = await lstat(baseDir);
      if (st.isSymbolicLink()) await unlink(baseDir).catch(() => {});
      else await rm(baseDir, { recursive: true, force: true }).catch(() => {});
    } catch {}
    return;
  }
  for (const rel of afterSnap.files.keys()) {
    if (!beforeSnap.files.has(rel)) {
      const target = rel === '.' ? baseDir : join(baseDir, rel);
      try {
        const st = await lstat(target);
        if (st.isSymbolicLink()) await unlink(target).catch(() => {});
        else await rm(target, { recursive: true, force: true }).catch(() => {});
      } catch {}
    }
  }
}

export async function enforceWorkerReviewsGuard(repoReal, beforeReviewsSnap, overlayReal = null, beforeOverlayReviewsSnap = null) {
  const checks = [{ baseDir: repoReal, snap: beforeReviewsSnap }];
  if (overlayReal && overlayReal !== repoReal && beforeOverlayReviewsSnap) {
    checks.push({ baseDir: overlayReal, snap: beforeOverlayReviewsSnap });
  }
  for (const { baseDir, snap } of checks) {
    const reviewsDir = join(baseDir, 'artifacts', 'reviews');
    const afterReviewsSnap = await snapshotDirTreeSha(reviewsDir);
    if (!snapshotDiffers(snap, afterReviewsSnap)) {
      continue;
    }
    if (!snap.exists || afterReviewsSnap.isSymlink) {
      try {
        const st = await lstat(reviewsDir);
        if (st.isSymbolicLink()) await unlink(reviewsDir).catch(() => {});
        else await rm(reviewsDir, { recursive: true, force: true }).catch(() => {});
      } catch {}
    } else {
      for (const rel of afterReviewsSnap.files.keys()) {
        if (!snap.files.has(rel) || snap.files.get(rel) !== afterReviewsSnap.files.get(rel)) {
          const target = join(reviewsDir, rel);
          try {
            const st = await lstat(target);
            if (st.isSymbolicLink()) await unlink(target).catch(() => {});
            else await rm(target, { recursive: true, force: true }).catch(() => {});
          } catch {}
        }
      }
    }
    const err = new Error('检测到执行者（Worker）试图写入或修改独立审阅目录，已立即拦截并清除越权改动。');
    err.code = 'WORKER_SELF_REVIEW_FORBIDDEN';
    err.statusCode = 403;
    throw err;
  }
}

export async function readExploratoryDraftMeta(repoReal, { homeDir = null, runtimeBaseDir = null } = {}) {
  try {
    const layout = await resolveStudioRuntimeLayout({ workspaceRoot: repoReal, homeDir, runtimeBaseDir });
    await assertSafePathWithinBase(layout.safeBaseBoundary, layout.exploratoryDraftFile);
    if (await isRegularFileNoFollow(layout.exploratoryDraftFile)) {
      return JSON.parse(await readFile(layout.exploratoryDraftFile, 'utf8'));
    }
  } catch {}
  try {
    const rawDraft = await readFileContained(repoReal, '.skill-family-studio/exploratory-draft.json', { encoding: 'utf8' });
    return JSON.parse(rawDraft);
  } catch {}
  return null;
}

export async function detectRepoSkillSlugAndTitle(repoReal, opts = {}) {
  const draftMeta = await readExploratoryDraftMeta(repoReal, opts);
  const overlayReal = opts.draftFilesOverlayDir || opts.overlayReal || null;

  let slug = draftMeta?.projectSlug || '';
  let title = draftMeta?.title || '';
  let summary = draftMeta?.summary || '';
  let steps = Array.isArray(draftMeta?.steps) ? draftMeta.steps : [];
  let sampleInput = draftMeta?.sampleInput || '';

  for (const baseRoot of [overlayReal, repoReal].filter(Boolean)) {
    const skillsDir = join(baseRoot, 'skills');
    if (await isDirNoFollow(skillsDir)) {
      const entries = await readdir(skillsDir, { withFileTypes: true }).catch(() => []);
      for (const ent of entries) {
        if (ent.isDirectory() && !ent.isSymbolicLink() && (await isRegularFileNoFollow(join(skillsDir, ent.name, 'SKILL.md')))) {
          if (!slug) slug = ent.name;
          const skillRaw = await readFile(join(skillsDir, ent.name, 'SKILL.md'), 'utf8').catch(() => '');
          const stripped = stripYamlFrontmatter(skillRaw);
          try {
            const fm = parseYaml(stripped.frontmatterRaw || '') || {};
            if (!summary && typeof fm.description === 'string') summary = fm.description.trim();
          } catch {}
          if (!title) {
            const h1 = /^#\s+(.+)$/m.exec(stripped.body);
            if (h1) title = h1[1].trim();
          }
          break;
        }
      }
    }
    if (slug && title && summary) break;
  }

  if (!slug) slug = deriveSafeProjectSlug(basename(repoReal), 'custom-skill');
  if (!title) title = slug;
  return { slug, title, summary, steps, sampleInput };
}

function stripInternalIds(text) {
  return String(text ?? '')
    .replace(/\b(?:ORIG|REQ|US|FEAT|STU)-\d+[A-Za-z0-9-]*\b/g, '')
    .replace(/\bS-\d+[a-z]?\b/g, '')
    .replace(/^[：:\s-]+/, '')
    .trim();
}

export async function runDeterministicGraphCheck(repoReal) {
  const schema = await loadConfig(repoReal);
  const graph = await scanArtifacts(repoReal, schema);
  const issues = validateGraph(graph, schema) || [];
  const errors = issues.filter(i => (i.severity || 'error') === 'error');
  return { ok: errors.length === 0, errors, issues, graph };
}

export function parseReviewerOutput(raw) {
  let candidate = null;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    candidate = raw;
  } else if (typeof raw === 'string' && raw.trim()) {
    candidate = tryParseJsonPayload(raw);
  }
  const decision = typeof candidate?.decision === 'string'
    ? candidate.decision.trim().toUpperCase()
    : '';
  if (decision !== 'PASS' && decision !== 'FAIL') {
    return {
      decision: 'FAIL',
      issues: ['独立审阅未返回有效结构化裁决 JSON'],
      openQuestions: [],
    };
  }
  return {
    decision,
    issues: Array.isArray(candidate.issues) ? candidate.issues.map(String) : [],
    openQuestions: Array.isArray(candidate.openQuestions) ? candidate.openQuestions : [],
  };
}

export async function runRoleAgent({
  role,
  stageId,
  attempt,
  repoReal,
  overlayReal = null,
  hostId,
  prompt,
  reworkIssues = [],
  userDecision = null,
  artifacts = null,
  mockRunner = null,
  homeDir = null,
  runtimeBaseDir = null,
  extraSecrets = [],
  signal = null,
}) {
  if (signal?.aborted) {
    throw Object.assign(new Error('流水线任务已被暂停。'), { code: 'PIPELINE_PAUSED', statusCode: 200 });
  }
  const securityCtx = await resolveSecurityContext({
    workspaceRoot: repoReal,
    homeDir,
    runtimeBaseDir,
    extraSecrets,
  });
  const maskOpts = { extraSecrets: securityCtx.secretLiterals, endpointTier: securityCtx.endpointTier };
  const safePrompt = maskSensitiveLiterals(String(prompt ?? ''), maskOpts);
  const safeArtifacts = artifacts ? maskStructuredDeep(artifacts, maskOpts) : null;

  const isReviewer = role === 'reviewer';
  const beforeRepoSnap = isReviewer ? await snapshotDirTreeSha(repoReal) : null;
  const beforeOverlaySnap = (isReviewer && overlayReal && overlayReal !== repoReal)
    ? await snapshotDirTreeSha(overlayReal)
    : null;

  const verifyReviewerReadOnly = async () => {
    if (!isReviewer || !beforeRepoSnap) return;
    const afterRepoSnap = await snapshotDirTreeSha(repoReal);
    if (snapshotDiffers(beforeRepoSnap, afterRepoSnap)) {
      await cleanupAddedTreeEntries(repoReal, beforeRepoSnap, afterRepoSnap);
      const err = new Error('检测到只读审阅员（Reviewer）试图写入或篡改受审仓库文件，已立即阻断。');
      err.code = 'REVIEWER_WRITE_FORBIDDEN';
      err.statusCode = 403;
      throw err;
    }
    if (overlayReal && overlayReal !== repoReal && beforeOverlaySnap) {
      const afterOverlaySnap = await snapshotDirTreeSha(overlayReal);
      if (snapshotDiffers(beforeOverlaySnap, afterOverlaySnap)) {
        await cleanupAddedTreeEntries(overlayReal, beforeOverlaySnap, afterOverlaySnap);
        const err = new Error('检测到只读审阅员（Reviewer）试图写入或篡改草稿叠加文件，已立即阻断。');
        err.code = 'REVIEWER_WRITE_FORBIDDEN';
        err.statusCode = 403;
        throw err;
      }
    }
  };

  if (typeof mockRunner === 'function') {
    const out = await mockRunner({
      role,
      stageId,
      attempt,
      repoReal,
      ...(overlayReal ? { draftFilesOverlayDir: overlayReal } : {}),
      prompt: safePrompt,
      reworkIssues,
      userDecision,
      artifacts: safeArtifacts,
      signal,
    });
    if (signal?.aborted) {
      throw Object.assign(new Error('流水线任务已被暂停。'), { code: 'PIPELINE_PAUSED', statusCode: 200 });
    }
    await verifyReviewerReadOnly();
    return maskStructuredDeep(out, maskOpts);
  }
  const driver = await loadExecutionDriver();
  const resolved = await resolveHostForExecution(hostId, driver, { homeDir, env: process.env });
  if (!resolved.hostId) {
    throw Object.assign(
      new Error(resolved.preferredHostUnavailable
        ? `当前显式锁定的宿主 ${resolved.preferredHostId} 暂不可用，已失败关闭，不会静默切换其他引擎。`
        : '当前本机未检测到可用的受管智能体 CLI，请安装 Claude Code、Codex、Kimi Code 或 DeepSeek Harness（dsh） 后重试。'),
      { statusCode: 503, code: 'NO_AVAILABLE_HOST', hostResolvedFrom: resolved.hostResolvedFrom || 'auto', preferredHostId: resolved.preferredHostId || 'auto', preferredHostUnavailable: Boolean(resolved.preferredHostUnavailable) },
    );
  }

  const tmpBase = await realpath(tmpdir());
  const traceDir = await mkdtemp(join(tmpBase, `sfs-${role}-tr-`));
  const reviewerSandbox = isReviewer ? await mkdtemp(join(tmpBase, 'sfs-rev-ro-')) : null;
  try {
    const bundleId = `sfs-${role}-${Date.now().toString(36)}`;
    const sessionMeta = buildManagedSessionMetadata(`${stageId}-${role}`, bundleId);
    await driver.runManagedHostCliSession({
      hostId: resolved.hostId,
      prompt: safePrompt,
      workspaceRoot: isReviewer ? reviewerSandbox : (overlayReal || repoReal),
      traceOutputDir: traceDir,
      bundleId,
      subject: sessionMeta.subject,
      attempt: sessionMeta.attempt,
      sourceEnv: buildStudioChildEnv(process.env),
      cliEnvInitScript: resolved.cliEnvInitScript || undefined,
      cliEnvHomeDir: homeDir || undefined,
      allowedPatterns: isReviewer
        ? []
        : ['artifacts/requirements/**', 'artifacts/stories/**', 'artifacts/scenarios/**', 'artifacts/tests/**', 'skills/**', 'plugin.json', '.claude-plugin/**', '.codex-plugin/**'],
      extraArgs: resolved.hostId === 'claude-code'
        ? (isReviewer ? ['--tools', ''] : ['--permission-mode', 'acceptEdits', '--tools', 'Read,Write,Edit'])
        : [],
      launchRoleSpec: {
        role: isReviewer ? 'reviewer' : 'worker',
        duty: isReviewer ? '独立只读审阅' : `流水线执行（${stageId}）`,
      },
      useOsSandbox: isReviewer,
      signal,
      timeoutMs: 240000,
    });
    if (signal?.aborted) {
      throw Object.assign(new Error('流水线任务已被暂停。'), { code: 'PIPELINE_PAUSED', statusCode: 200 });
    }
    await verifyReviewerReadOnly();
    const rawReply = await readManagedReplyFromTrace(traceDir, bundleId);
    return maskSensitiveLiterals(rawReply, maskOpts);
  } finally {
    await rm(traceDir, { recursive: true, force: true }).catch(() => {});
    if (reviewerSandbox) {
      await rm(reviewerSandbox, { recursive: true, force: true }).catch(() => {});
    }
  }
}

export async function ensureContractArtifactsPresent(writeRoot, meta, reversePreview, reworkIssues = [], opts = {}) {
  const reqPath = 'artifacts/requirements/REQ-001.md';
  const storyPath = 'artifacts/stories/US-001.md';
  const scenPath = 'artifacts/scenarios/S-001.md';
  const forceRegenerate = Boolean(opts.forceRegenerate);
  const userDecision = opts.userDecision || null;
  const revisionNote = typeof opts.revisionNote === 'string' ? opts.revisionNote.trim() : '';
  const readFallbackRepo = opts.readRepoFallbackRoot || null;
  const maskOpts = opts.maskOpts || { extraSecrets: [], endpointTier: 'public_cloud' };

  const effectiveTitle = maskSensitiveLiterals(String(userDecision?.title || meta.title).trim() || meta.title, maskOpts);
  const effectivePurpose = maskSensitiveLiterals(
    String(userDecision?.purpose || meta.summary || `围绕「${effectiveTitle}」将多轮探索做法沉淀为稳定技能。`).trim(),
    maskOpts,
  );
  const effectiveSteps = Array.isArray(userDecision?.steps) && userDecision.steps.length > 0
    ? userDecision.steps
    : meta.steps;
  const effectiveRedlines = Array.isArray(userDecision?.redlines) && userDecision.redlines.length > 0
    ? userDecision.redlines.map(s => maskSensitiveLiterals(String(s).trim(), maskOpts)).filter(Boolean)
    : [
      '仅处理用户当前提供的合法业务输入，信息不足时明确指出缺失项而不编造结论。',
      '严禁擅自修改无关本地目录或外部系统配置。',
    ];
  const safeRevision = maskSensitiveLiterals(revisionNote, maskOpts);

  if (forceRegenerate || !(await isRegularFileInOverlayOrRepo(readFallbackRepo || writeRoot, readFallbackRepo ? writeRoot : null, reqPath))) {
    const stepText = effectiveSteps.map((s, idx) => `- 第 ${s.stepNumber || idx + 1} 步（${maskSensitiveLiterals(s.title, maskOpts)}）：${maskSensitiveLiterals(s.detail, maskOpts)}`).join('\n');
    const reqMd = maskSensitiveLiterals(`---
id: REQ-001
title: ${effectiveTitle}
status: active
related_stories:
  - US-001
related_scenarios:
  - S-001
---

# REQ-001：${effectiveTitle}

## 业务背景与目标范围

${effectivePurpose}

${stepText || reversePreview?.requirementMarkdown || ''}

## 已知约束与不做边界

${effectiveRedlines.map(r => `- ${r}`).join('\n')}
${safeRevision ? `\n## 用户自然语言微调要求\n\n- ${safeRevision}\n` : ''}${reworkIssues.length > 0 ? `\n## 审阅修正记录\n\n${reworkIssues.map(i => `- 已修正：${maskSensitiveLiterals(i, maskOpts)}`).join('\n')}\n` : ''}`, maskOpts);
    await writeFileAtomic(writeRoot, reqPath, reqMd);
  }

  if (forceRegenerate || !(await isRegularFileInOverlayOrRepo(readFallbackRepo || writeRoot, readFallbackRepo ? writeRoot : null, storyPath))) {
    const firstStory = reversePreview?.userStories?.[0];
    const cleanStoryField = (val, fallback) => {
      const text = maskSensitiveLiterals(String(val ?? '').trim(), maskOpts);
      return (!text || /^待(?:确认|补充)/.test(text)) ? fallback : text;
    };
    const storyMd = maskSensitiveLiterals(`---
id: US-001
title: ${effectiveTitle}用户故事
status: active
parent_requirement: REQ-001
related_scenarios:
  - S-001
---

# US-001：${effectiveTitle}用户故事

- **角色**：${cleanStoryField(firstStory?.role, '需要反复完成同类核对与整理任务的业务用户')}
- **行动**：${cleanStoryField(firstStory?.action, `提供样例输入并按「${effectiveTitle}」步骤规范自动化处理`)}
- **价值**：${cleanStoryField(firstStory?.value, '无需记忆复杂指令即可获得稳定、一致、可核验的中文结果')}
`, maskOpts);
    await writeFileAtomic(writeRoot, storyPath, storyMd);
  }

  if (forceRegenerate || !(await isRegularFileInOverlayOrRepo(readFallbackRepo || writeRoot, readFallbackRepo ? writeRoot : null, scenPath))) {
    const primaryScen = Array.isArray(userDecision?.scenarios) && userDecision.scenarios.length > 0
      ? userDecision.scenarios[0]
      : null;
    const scenMd = maskSensitiveLiterals(`---
id: S-001
title: ${primaryScen?.title || `按规范步骤执行「${effectiveTitle}」并守住业务红线`}
status: active
related_requirements:
  - REQ-001
---

## S-001：${primaryScen?.title || `按规范步骤执行「${effectiveTitle}」并守住业务红线`}

### 前提条件

${primaryScen?.given || '用户已准备好待处理业务输入材料，并确认适用边界与异常处理口径。'}

### 触发动作

${primaryScen?.when || `调用「${effectiveTitle}」技能对输入材料执行结构化梳理与规则核对。`}

### 预期结果

${primaryScen?.then || '1. 输出结构清晰的中文结果与核对清单，关键依据可追溯；\n2. 遇到字段缺失或越界输入时明确拒答或提示补齐，不产生误导性结论。'}${safeRevision ? `\n3. 严格落实用户微调要求：${safeRevision}` : ''}
`, maskOpts);
    await writeFileAtomic(writeRoot, scenPath, scenMd);
  }
}

export function buildDecisionCardFromArtifacts({ meta, reqMd, scenMd, reviewerOpenQuestions = [] }) {
  const cleanReqBody = stripYamlFrontmatter(reqMd || '').body;
  const cleanScenBody = stripYamlFrontmatter(scenMd || '').body;

  const redlines = [];
  for (const line of cleanReqBody.split(/\r?\n/)) {
    const m = /^\s*[-*]\s+(.+)$/.exec(line);
    if (m && /(不得|禁止|严禁|不|缺|补齐|边界)/.test(m[1])) {
      const cleaned = stripInternalIds(m[1]);
      if (cleaned && !redlines.includes(cleaned)) redlines.push(cleaned);
    }
  }
  if (redlines.length === 0) {
    redlines.push('关键输入字段缺失时明确标出待确认项，不编造输出结论。');
    redlines.push('仅在当前受管项目目录内写入产物，不越权改动外部配置。');
  }

  const givenMatch = /###\s*前提条件\s*\n+([\s\S]*?)(?=\n###|$)/.exec(cleanScenBody);
  const whenMatch = /###\s*触发动作\s*\n+([\s\S]*?)(?=\n###|$)/.exec(cleanScenBody);
  const thenMatch = /###\s*预期结果\s*\n+([\s\S]*?)(?=\n##|$)/.exec(cleanScenBody);
  const headingMatch = /^##\s+(.+)$/m.exec(cleanScenBody);

  const scenarios = [{
    id: 'sc-1',
    title: stripInternalIds(headingMatch?.[1] || `核心执行与边界核对`) || '核心执行与边界核对',
    given: stripInternalIds(givenMatch?.[1]?.trim() || '已准备好待处理业务材料。'),
    when: stripInternalIds(whenMatch?.[1]?.trim() || `触发「${meta.title}」核对流程。`),
    then: stripInternalIds(thenMatch?.[1]?.trim() || '输出清晰中文结论并守住红线边界。'),
  }];

  const questions = (Array.isArray(reviewerOpenQuestions) && reviewerOpenQuestions.length > 0
    ? reviewerOpenQuestions
    : [
      {
        id: 'q-missing-policy',
        prompt: '当输入材料缺少关键字段或格式不规范时，技能应该如何处理？',
        options: [
          '立即标出缺失字段并提示用户补齐后再继续（推荐）',
          '跳过缺失项仅对完整部分出具结果并附带警告',
        ],
        recommendedIndex: 0,
      },
      {
        id: 'q-output-detail',
        prompt: '你更希望每次运行输出哪种详略程度的结果？',
        options: [
          '先给一句话核心结论，再附带逐条依据清单（推荐）',
          '仅输出最精简的通过/未通过清单',
        ],
        recommendedIndex: 0,
      },
    ]).map((q, idx) => ({
    id: String(q?.id || `q-${idx + 1}`),
    prompt: stripInternalIds(q?.prompt || q?.text || '请确认业务边界偏好：'),
    options: Array.isArray(q?.options) && q.options.length > 0
      ? q.options.map(o => stripInternalIds(String(o)))
      : ['按推荐默认口径执行', '仅提示确认后执行'],
    recommendedIndex: Number.isInteger(q?.recommendedIndex) ? q.recommendedIndex : 0,
  }));

  return {
    title: stripInternalIds(meta.title) || '新技能业务规则拍板',
    purpose: stripInternalIds(meta.summary || `帮助用户稳定完成「${meta.title}」任务并输出结构化核对结论。`),
    redlines: redlines.slice(0, 6),
    scenarios,
    questions,
  };
}


export async function persistPipelineJobRecord(job) {
  if (!job?.workspaceRoot && !job?.repoReal) return null;
  try {
    const [layout, securityCtx] = await Promise.all([
      resolveStudioRuntimeLayout({
        workspaceRoot: job.workspaceRoot || job.repoReal,
        homeDir: job.homeDir ?? null,
        runtimeBaseDir: job.runtimeBaseDir ?? null,
      }),
      resolveSecurityContext({
        workspaceRoot: job.workspaceRoot || job.repoReal,
        homeDir: job.homeDir ?? null,
        runtimeBaseDir: job.runtimeBaseDir ?? null,
        extraSecrets: job.extraSecrets || [],
      }),
    ]);
    await ensureStudioRuntimeDirs(layout);
    const outFile = join(layout.jobsDir, `${sanitizeSegment(job.jobId, 'pipe-job')}.json`);
    const maskOpts = { extraSecrets: securityCtx.secretLiterals, endpointTier: securityCtx.endpointTier };
    const record = maskStructuredDeep({
      schemaVersion: 1,
      jobId: job.jobId,
      stageId: job.stageId,
      sliceId: job.sliceId || null,
      repoReal: job.repoReal,
      draftFilesOverlayDir: job.draftFilesOverlayDir || null,
      status: job.status,
      milestones: job.milestones.map(m => ({ ...m })),
      lastCheckpointCard: job.lastCheckpointCard || null,
      userDecision: job.userDecision || null,
      sampleText: job.sampleText || '',
      error: job.error || null,
      errorCode: job.errorCode || null,
      updatedAt: new Date().toISOString(),
    }, maskOpts);
    await writeAtomicWithFsync(outFile, `${JSON.stringify(record, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });
    return record;
  } catch {
    return null;
  }
}
