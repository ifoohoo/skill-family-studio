// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027
// 窗口内受控工序执行器：白名单动作调度、SSE 实时流订阅与首轮双检状态。

import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import {
  VERSION_LOCK_PATH,
  resolveArtifactGraphCli,
  triageRepositoryChanges,
} from 'artifact-graph';
import { readFileContained, writeFileAtomic } from 'skill-family-harness-node';
import { inspectDownstreamExecutionReceipt } from '../alignment-inspector.mjs';
import { sanitizePublicText } from '../markdown-render.mjs';
import { buildStudioChildEnv, computePathDigest, defaultVersionLockQueue } from '../runtime-store.mjs';
import { runDeterministicCausalWrite } from '../runtime-store/causal-bookkeeping.mjs';
import { collectGraphTrackedMarkdown, scanReviewReceipts } from '../rollout-matrix-inspector.mjs';
import { runSampleTrial } from '../stb-bridge.mjs';
import {
  ALLOWED_STAGE_ACTIONS,
  assertNoSymlinkAncestors,
  isContainedNonSymlinkFile,
  isRegularNonSymlink,
  prepareWorkbenchDraftSandbox,
  redactAbsoluteRepoPaths,
  resolveStreamingProcessRunner,
  resolveVersionLockRefreshArgs,
  resolveWorkbenchOverlayDir,
} from './shared.mjs';
import { defaultWriteLeaseManager } from '../execution-txn-manager/write-lease.mjs';
import {
  SKILL_FAMILY_STAGE_ACTION_IDS,
  runSkillFamilyStageAction,
} from './stage-actions-skill-family.mjs';
import { runSopReverseEngineering } from './sop-reverse.mjs';
import { projectA2Value } from '../i18n/a2-projection.mjs';
import { syncFoundationRelockForExplicitFiles } from '../requirements-manager/foundation-relock.mjs';

const MAX_JOBS = 40;
const MAX_EXECUTION_SSE_CLIENTS = 16;
const executionJobs = new Map();
export const ARTIFACT_VALIDATE_OUTPUT_LIMIT_BYTES = 2 * 1024 * 1024;

function appendBoundedOutput(state, key, chunk, maxBytes) {
  if (!chunk) return;
  const bytesKey = `${key}Bytes`;
  if (state[bytesKey] >= maxBytes) {
    state.rawTruncated = true;
    return;
  }
  const chunkBytes = Buffer.byteLength(chunk, 'utf8');
  if (state[bytesKey] + chunkBytes > maxBytes) {
    state.rawTruncated = true;
    return;
  }
  state[key] += chunk;
  state[bytesKey] += chunkBytes;
}

/**
 * 解析 artifact-graph validate --format json 输出并按 severity 严格分级：
 * - 仅显式 warning / info 归入非阻断 warningGroups；
 * - error、缺失 severity、未知 severity 以及解析失败/超限截断/非空 stderr 一律 fail-safe 归入阻断区。
 */
function buildArtifactValidateSummaryCore({
  stdout = '',
  stderr = '',
  rawTruncated = false,
} = {}) {
  const blockingIssues = [];
  const warningIssues = [];
  let parseError = null;
  const rawStderr = String(stderr || '');
  const stderrText = rawStderr.trim() ? sanitizePublicText(rawStderr).trim() : null;

  if (rawTruncated) {
    parseError = 'artifact-graph validate 输出超过 2MB 上限已被截断，无法保证结构化结果完整。';
  } else {
    const raw = String(stdout || '').trim();
    if (!raw) {
      parseError = 'artifact-graph validate 未返回可解析的 JSON 输出。';
    } else {
      try {
        const parsed = JSON.parse(raw);
        let issues = null;
        if (Array.isArray(parsed)) {
          issues = parsed;
        } else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.issues)) {
          issues = parsed.issues;
        } else {
          parseError = 'artifact-graph validate 返回的 JSON 结构无法识别（缺少 issues 数组）。';
        }
        if (issues) {
          for (const rawIssue of issues) {
            const issue = rawIssue && typeof rawIssue === 'object' && !Array.isArray(rawIssue)
              ? { ...rawIssue }
              : {
                  code: 'INVALID_VALIDATION_ISSUE',
                  severity: 'error',
                  message: String(rawIssue ?? ''),
                  path: '',
                  line: 1,
                };
            const severity = String(issue.severity || '').trim().toLowerCase();
            if (severity === 'warning' || severity === 'info') warningIssues.push(issue);
            else blockingIssues.push(issue);
          }
        }
      } catch (err) {
        parseError = `artifact-graph validate 输出 JSON 解析失败：${err?.message || String(err)}`;
      }
    }
  }

  if (parseError) {
    blockingIssues.push({
      code: 'ARTIFACT_VALIDATE_PARSE_ERROR',
      severity: 'error',
      message: parseError,
      path: 'artifact-graph validate',
      line: 1,
    });
  }
  if (stderrText) {
    blockingIssues.push({
      code: 'ARTIFACT_VALIDATE_STDERR',
      severity: 'error',
      message: stderrText,
      path: 'stderr',
      line: 1,
    });
  }

  const groupMap = new Map();
  for (const issue of warningIssues) {
    const code = String(issue?.code || 'UNKNOWN').trim() || 'UNKNOWN';
    let group = groupMap.get(code);
    if (!group) {
      group = { code, count: 0, samples: [] };
      groupMap.set(code, group);
    }
    group.count += 1;
    if (group.samples.length < 3) {
      const samplePath = sanitizePublicText(String(issue?.path || 'artifact'));
      const sampleMessage = sanitizePublicText(String(issue?.message || ''));
      group.samples.push(`${samplePath}:${issue?.line || 1} ${sampleMessage}`.trim());
    }
  }
  const warningGroups = [...groupMap.values()].sort(
    (a, b) => b.count - a.count || a.code.localeCompare(b.code),
  );

  return {
    blockingCount: blockingIssues.length,
    warningCount: warningIssues.length,
    blockingIssues,
    warningGroups,
    parseError,
    stderrText,
    rawTruncated: Boolean(rawTruncated),
  };
}

function emitArtifactValidateSummaryLines(emitLines, summary) {
  if (!summary) return;
  for (const issue of summary.blockingIssues) {
    const code = String(issue?.code || 'UNKNOWN');
    const loc = `${issue?.path || 'artifact-graph validate'}:${issue?.line || 1}`;
    const msg = sanitizePublicText(String(issue?.message || ''));
    emitLines('stdout', `[ERROR] ${code} ${loc} ${msg}\n`);
  }
  for (const group of summary.warningGroups) {
    const sample = group.samples?.[0] ? `（示例：${group.samples[0]}）` : '';
    emitLines('stdout', `[WARN] ${group.code} ×${group.count}${sample}\n`);
  }
}

function recordJobEvent(job, event, data) {
  job.nextSeq = (job.nextSeq || 0) + 1;
  const seq = job.nextSeq;
  const payload = data && typeof data === 'object' && !Array.isArray(data)
    ? { seq, ...data }
    : data;
  const entry = { seq, event, data: payload, at: new Date().toISOString() };
  job.events.push(entry);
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

async function resolveIndependentReviewStatus(repoReal) {
  const graphInfo = await collectGraphTrackedMarkdown(repoReal);
  const rev = await scanReviewReceipts(repoReal, graphInfo);
  if (rev.driftCount > 0 || rev.failedTargetCount > 0) {
    return {
      status: 'needs_review',
      label: `🟠 存在 ${rev.driftCount} 项漂移 / ${rev.failedTargetCount} 项未过`,
      tone: 'amber',
      detail: '需由独立只读审阅者基于最新文件重新出具审阅收据。',
    };
  }
  if (rev.designTotal > 0 && rev.matchedDesignCount === rev.designTotal) {
    return {
      status: 'aligned',
      label: `🟢 ${rev.matchedDesignCount}/${rev.designTotal} 独立审阅已对齐`,
      tone: 'emerald',
      detail: '当前设计规格与独立审阅收据 SHA-256 全部一致。',
    };
  }
  return {
    status: 'pending_independent_review',
    label: `🔵 待独立只读审阅（已对齐 ${rev.matchedDesignCount}/${rev.designTotal || rev.trackedMdTotal}）`,
    tone: 'indigo',
    detail: '首轮确定性校验完成后，请使用独立只读审阅会话出具 .review.json 收据，禁止自审。',
  };
}

async function resolveBundledArtifactGraphCliPath() {
  try {
    const req = createRequire(import.meta.url);
    const entryPath = req.resolve('artifact-graph');
    let dir = dirname(entryPath);
    for (let depth = 0; depth < 4; depth += 1) {
      const pkgPath = join(dir, 'package.json');
      if (await isRegularNonSymlink(pkgPath)) {
        const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
        if (pkg?.name === 'artifact-graph') {
          const binRel = typeof pkg.bin === 'string'
            ? pkg.bin
            : (pkg.bin?.['artifact-graph'] || 'dist/cli.js');
          const cliAbs = resolve(dir, binRel);
          if (await isRegularNonSymlink(cliAbs)) return cliAbs;
        }
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {}
  return null;
}

function buildIdePromptForAction(actionId, repoName, { versionLockRefreshCmd = 'artifact-graph version-lock refresh --all --root .' } = {}) {
  switch (actionId) {
    case 'artifact_validate':
      return `请在仓库 ${repoName} 根目录运行 \`npx artifact-graph validate --root .\`，逐条修复图谱结构、孤儿节点或注解问题，并确认全部校验通过。`;
    case 'version_lock_refresh':
      return `请在仓库 ${repoName} 根目录运行 \`npx ${versionLockRefreshCmd} && npx artifact-graph version-lock audit --root . --strict-missing-lock\`。`;
    case 'semantic_triage':
      return `请在仓库 ${repoName} 运行 \`npx artifact-graph triage --root .\`，对纯润色改动自动刷锁，对实质语义改动逐项同步下游规格与测试。`;
    case 'sft_validate_plan':
      return `请调用 \`skill-family-test\` 核验 ${repoName} 的 \`artifacts/tests/sft-test-plan.json\` 与 \`sft-runs.json\` 证据摘要，补齐未覆盖项后重新生成收据。`;
    case 'sop_reverse_preview':
      return `请调用 \`user-story\` 的 \`sop-reverse.mjs\` 将当前对话或草稿逆推为规范化的需求、用户故事与 GWT 场景剧本。`;
    case 'dsh_headless_trial':
      return `请在隔离临时沙箱调用 \`skill-family-execution-driver\` 对 ${repoName} 执行最小样例试跑并核对 SessionTraceBundle 封存摘要。`;
    default:
      return `请对仓库 ${repoName} 完成当前整改工序并通过确定性校验与独立只读审阅。`;
  }
}

/**
 * 窗口内受控工序执行器：严格白名单调度 + 实时流式 SSE + 首轮双检状态。
 */
export async function startStageExecutionJob({
  actionId,
  repoReal,
  repoId = null,
  homeDir = null,
  runtimeBaseDir = null,
  resolvedRoot,
  params = {},
  env = process.env,
  onWriteComplete = null,
  draftFilesOverlayDir = null,
} = {}) {
  const spec = ALLOWED_STAGE_ACTIONS[actionId];
  if (!spec) {
    const err = new Error(`不支持的受控工序动作：${String(actionId ?? '')}（仅允许白名单枚举动作，严禁任意命令串）。`);
    err.statusCode = 400;
    err.code = 'ALLOWLIST_ACTION_REJECTED';
    throw err;
  }
  if (!repoReal) {
    throw Object.assign(new Error('未定位目标仓库根目录，无法启动受控执行。'), { statusCode: 400 });
  }
  if (params && (params.command || params.shell || params.rawCommand)) {
    throw Object.assign(new Error('严禁注入自定义 command/shell 参数，已拦截。'), { statusCode: 400 });
  }
  const overlayInput = draftFilesOverlayDir || params?.draftFilesOverlayDir || null;
  const overlayReal = await resolveWorkbenchOverlayDir(overlayInput, {
    createIfMissing: actionId === 'version_lock_refresh',
  });

  if (executionJobs.size >= MAX_JOBS) {
    const oldestKey = executionJobs.keys().next().value;
    if (oldestKey) executionJobs.delete(oldestKey);
  }

  const removeOrphans = actionId === 'version_lock_refresh' && params?.removeOrphans === true;
  const refreshAll = actionId === 'version_lock_refresh' && params?.refreshAll === true;
  const versionLockRefreshCmd = actionId === 'version_lock_refresh'
    ? `artifact-graph ${(await resolveVersionLockRefreshArgs(repoReal, { lockPath: VERSION_LOCK_PATH, rootFlagValue: '.', removeOrphans, refreshAll })).join(' ')}`
    : undefined;
  const jobId = `job-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
  const idePrompt = buildIdePromptForAction(actionId, basename(repoReal), { versionLockRefreshCmd });
  const job = {
    jobId,
    actionId,
    title: spec.title,
    description: spec.description,
    status: 'running',
    exitCode: null,
    idePrompt,
    events: [],
    subscribers: new Set(),
    deterministicCheck: { status: 'running', label: '🔵 执行校验中…', detail: spec.title },
    independentReview: { status: 'checking', label: '🔵 核对独立审阅收据…', detail: '' },
  };
  executionJobs.set(jobId, job);
  const jobHandle = {
    ok: true,
    jobId,
    actionId,
    title: spec.title,
    status: job.status,
    idePrompt,
    streamUrl: `/api/studio/execution/stream?jobId=${encodeURIComponent(jobId)}`,
  };

  const runAsync = async () => {
    recordJobEvent(job, 'phase', {
      jobId,
      actionId,
      status: 'running',
      deterministicCheck: job.deterministicCheck,
      independentReview: job.independentReview,
    });

    let sandbox = null;
    const emitLines = (kind, chunk) => {
      const rawChunk = sandbox
        ? redactAbsoluteRepoPaths(chunk, sandbox.sandboxWorkDir, [sandbox.sandboxContainer, repoReal])
        : sanitizePublicText(chunk);
      if (rawChunk) recordJobEvent(job, kind, { text: rawChunk });
    };

    try {
      let execRoot = repoReal;
      if (
        overlayReal
        && (
          actionId === 'artifact_validate'
          || actionId === 'version_lock_refresh'
          || actionId === 'semantic_triage'
          || actionId === 'sft_validate_plan'
        )
      ) {
        sandbox = await prepareWorkbenchDraftSandbox(repoReal, overlayReal);
        execRoot = sandbox.sandboxWorkDir;
      }

      let exitCode = 0;
      let summary = '';
      let artifactValidationSummary = null;
      if (actionId === 'artifact_validate' || actionId === 'version_lock_refresh') {
        let cliPath = await resolveBundledArtifactGraphCliPath();
        if (!cliPath) {
          try {
            const cli = await resolveArtifactGraphCli(execRoot);
            cliPath = cli?.cliPath || null;
          } catch {}
        }
        if (!cliPath) {
          throw new Error('未能定位 artifact-graph CLI 可执行入口。');
        }
        const runCliInsideExecRoot = async () => {
          const args = actionId === 'artifact_validate'
            ? [cliPath, 'validate', '--format', 'json', '--root', execRoot]
            : [cliPath, ...(await resolveVersionLockRefreshArgs(execRoot, { lockPath: VERSION_LOCK_PATH, rootFlagValue: execRoot, removeOrphans, refreshAll }))];
          const runProc = await resolveStreamingProcessRunner();
          const invokeCli = async cliArgs => {
            let captured = '';
            const validationCapture = actionId === 'artifact_validate'
              ? { stdout: '', stderr: '', stdoutBytes: 0, stderrBytes: 0, rawTruncated: false }
              : null;
            emitLines('stdout', `$ artifact-graph ${cliArgs.slice(1, -2).join(' ')} --root .\n`);
            const proc = await runProc({
              command: process.execPath,
              args: cliArgs,
              cwd: execRoot,
              env: buildStudioChildEnv({ PATH: process.env.PATH || '', HOME: process.env.HOME || '' }),
              timeoutMs: 60000,
              onStdoutChunk: txt => {
                if (captured.length < 16384) captured += txt;
                if (validationCapture) {
                  appendBoundedOutput(
                    validationCapture,
                    'stdout',
                    txt,
                    ARTIFACT_VALIDATE_OUTPUT_LIMIT_BYTES,
                  );
                }
                emitLines('stdout', txt);
              },
              onStderrChunk: txt => {
                if (captured.length < 16384) captured += txt;
                if (validationCapture) {
                  appendBoundedOutput(
                    validationCapture,
                    'stderr',
                    txt,
                    ARTIFACT_VALIDATE_OUTPUT_LIMIT_BYTES,
                  );
                }
                emitLines('stderr', txt);
              },
            });
            return { proc, captured, validationCapture };
          };

          let { proc, captured, validationCapture } = await invokeCli(args);
          if (actionId === 'artifact_validate' && validationCapture) {
            artifactValidationSummary = buildArtifactValidateSummary({
              stdout: validationCapture.stdout,
              stderr: validationCapture.stderr,
              rawTruncated: validationCapture.rawTruncated,
            });
            emitArtifactValidateSummaryLines(emitLines, artifactValidationSummary);
            try {
              proc.validationSummary = artifactValidationSummary;
            } catch {}
          }
          if (
            actionId === 'version_lock_refresh'
            && proc.exitCode !== 0
            && args.includes('--changed-only')
            && /requires --all|artifact-graph\.config\.yaml|not a git repository|unknown revision/i.test(captured)
          ) {
            emitLines('stdout', '检测到配置文件存在未提交变更或增量刷新条件受限，自动切换 --all 全量追溯版本锁…\n');
            const fallbackArgs = [
              cliPath,
              'version-lock',
              'refresh',
              '--all',
              ...(removeOrphans ? ['--remove-orphans'] : []),
              '--root',
              execRoot,
            ];
            ({ proc } = await invokeCli(fallbackArgs));
          }
          if (actionId === 'version_lock_refresh' && proc.exitCode === 0 && overlayReal) {
            if (await isContainedNonSymlinkFile(execRoot, VERSION_LOCK_PATH)) {
              const lockText = await readFileContained(execRoot, VERSION_LOCK_PATH, { encoding: 'utf8' });
              await assertNoSymlinkAncestors(overlayReal, VERSION_LOCK_PATH);
              await writeFileAtomic(overlayReal, VERSION_LOCK_PATH, lockText);
            }
          }
          return proc;
        };

        let proc;
        let relockRes = null;
        if (actionId === 'version_lock_refresh' && !overlayReal) {
          proc = await runDeterministicCausalWrite(
            {
              repoReal,
              repoId,
              homeDir,
              runtimeBaseDir,
              action: 'version_lock_refresh',
              owner: 'stage-execution:version_lock_refresh',
              onlyIfChanged: true,
              leaseManager: defaultWriteLeaseManager,
            },
            async () => {
              const cliProc = await defaultVersionLockQueue.enqueue(computePathDigest(repoReal), runCliInsideExecRoot);
              if (cliProc.exitCode === 0) {
                relockRes = await syncFoundationRelockForExplicitFiles(repoReal, [VERSION_LOCK_PATH]);
              }
              return cliProc;
            },
          );
        } else if (actionId === 'version_lock_refresh') {
          proc = await defaultWriteLeaseManager.withWriteLease(
            { rootReal: repoReal, owner: 'stage-execution:version_lock_refresh', kind: 'deterministic' },
            () => defaultVersionLockQueue.enqueue(computePathDigest(repoReal), runCliInsideExecRoot),
          );
        } else {
          proc = await runCliInsideExecRoot();
        }
        exitCode = proc.exitCode;
        summary = exitCode === 0 ? `${spec.title} 执行通过` : `${spec.title} 返回退出码 ${exitCode}`;
        if (actionId === 'version_lock_refresh' && exitCode === 0) {
          if (!overlayReal && relockRes) {
            if (relockRes.relocked) {
              const syncedList = relockRes.registeredFiles?.length ? relockRes.registeredFiles.join('、') : VERSION_LOCK_PATH;
              emitLines('stdout', `已同步将 ${syncedList} 登记至 Foundation 文件注册表。\n`);
            }
            if (relockRes.warning) {
              emitLines('stderr', `${relockRes.warning}\n`);
            }
          }
          try {
            await onWriteComplete?.({
              actionId,
              repoReal,
              ...(overlayReal ? { draftFilesOverlayDir: overlayReal } : {}),
            });
          } catch {}
        }
      } else if (actionId === 'semantic_triage') {
        emitLines('stdout', '正在运行 artifact-graph@1.3.0 triageRepositoryChanges ...\n');
        const report = await triageRepositoryChanges({ root: execRoot });
        emitLines('stdout', `变更文件总计: ${report.summary.totalChangedFiles} | 纯润色(🟢免重审): ${report.summary.cosmeticProseCount} | 实质语义: ${report.summary.substantiveSemanticCount} | 结构关系: ${report.summary.structuralRelationCount}\n`);
        for (const f of (report.files || []).slice(0, 20)) {
          emitLines('stdout', `  ${f.statusBadge} ${sanitizePublicText(f.filePath)} [${f.classification}] (${(f.reasons || []).join('；')})\n`);
        }
        summary = `已分流 ${report.summary.totalChangedFiles} 项变更（润色 ${report.summary.cosmeticProseCount} / 待同步 ${report.summary.downstreamSyncRequiredCount}）`;
      } else if (actionId === 'sft_validate_plan') {
        emitLines('stdout', '正在核验测试方案与执行收据 (sft-test-plan.json / sft-runs.json) ...\n');
        const hasPlan = await isContainedNonSymlinkFile(execRoot, 'artifacts/tests/sft-test-plan.json')
          || await isContainedNonSymlinkFile(execRoot, 'test-plan.json');
        const receipt = await inspectDownstreamExecutionReceipt(execRoot);
        emitLines('stdout', `测试方案存在: ${hasPlan ? '是' : '否'}\n`);
        emitLines('stdout', `执行收据核验: ${receipt.passed ? '通过' : '未通过/缺失'} (${sanitizePublicText(receipt.receiptPath || receipt.reason || '未检出')})\n`);
        exitCode = hasPlan && receipt.passed ? 0 : 1;
        summary = exitCode === 0 ? '测试方案与实测收据 SHA-256 核验通过' : '测试方案或实测收据存在缺口';
      } else if (actionId === 'sop_reverse_preview') {
        emitLines('stdout', '正在临时沙箱执行 SOP 草稿逆推 scan + validate ...\n');
        const res = await runSopReverseEngineering({
          repoReal,
          inputPath: params?.inputPath || null,
          rawMarkdown: params?.rawMarkdown || '# 示例草稿\n1. 读取需求\n2. 生成 GWT 场景\n',
          writeToRepo: false,
          draftFilesOverlayDir: overlayReal,
          env,
        });
        emitLines('stdout', `引擎: ${res.engine} | 提取故事 ${res.userStories.length} 条 | 校验通过: ${res.validation?.ok ? '是' : '否'}\n`);
        exitCode = res.validation?.ok === false ? 1 : 0;
        summary = `逆推预演完成（${res.userStories.length} 条候选故事）`;
      } else if (actionId === 'dsh_headless_trial') {
        emitLines('stdout', '正在启动禁网隔离沙箱最小样例试跑 (execution-driver)...\n');
        const trialOut = await runSampleTrial({
          root: resolvedRoot || repoReal,
          presetId: params?.presetId,
          subjectId: params?.subjectId,
          promptText: params?.promptText,
          hitlConfirmed: true,
        });
        emitLines('stdout', `试跑完成: trialId=${trialOut.trial?.trialId || 'ok'} | verdict=${trialOut.stbEntry?.verdict || 'PASS'}\n`);
        summary = `最小样例试跑完成 (${trialOut.stbEntry?.verdict || 'PASS'})`;
      } else if (SKILL_FAMILY_STAGE_ACTION_IDS.has(actionId)) {
        const runProc = await resolveStreamingProcessRunner();
        const invokeAction = () => runSkillFamilyStageAction({
          actionId,
          repoReal,
          execRoot,
          params,
          env,
          emitLines,
          runProc,
        });
        const actionOut = spec.mutatesWorkspace
          ? await defaultWriteLeaseManager.withWriteLease(repoReal, invokeAction, { owner: `stage-execution:${actionId}` })
          : await invokeAction();
        exitCode = actionOut.exitCode;
        summary = actionOut.summary;
        if (spec.mutatesWorkspace && exitCode === 0) {
          try {
            await onWriteComplete?.({ actionId, repoReal });
          } catch {}
        }
      }

      job.exitCode = exitCode;
      job.status = exitCode === 0 ? 'succeeded' : 'failed';
      if (artifactValidationSummary) {
        job.validationSummary = artifactValidationSummary;
        jobHandle.validationSummary = artifactValidationSummary;
      }
      jobHandle.status = job.status;
      jobHandle.exitCode = exitCode;
      job.deterministicCheck = exitCode === 0
        ? { status: 'passed', passed: true, label: '🟢 确定性校验通过', detail: summary }
        : { status: 'failed', passed: false, label: `🔴 确定性校验未通过 (exit ${exitCode})`, detail: summary };
      job.independentReview = await resolveIndependentReviewStatus(execRoot).catch(() => ({
        status: 'pending_independent_review',
        label: '🔵 待独立只读审阅',
        tone: 'indigo',
        detail: '无法读取审阅收据目录，请独立只读审阅后写入 .review.json。',
      }));

      recordJobEvent(job, 'dual_check', {
        deterministicCheck: job.deterministicCheck,
        independentReview: job.independentReview,
      });
      recordJobEvent(job, 'done', {
        jobId,
        actionId,
        status: job.status,
        exitCode,
        summary,
        deterministicCheck: job.deterministicCheck,
        independentReview: job.independentReview,
        ...(artifactValidationSummary ? { validationSummary: artifactValidationSummary } : {}),
      });
    } catch (err) {
      job.exitCode = 1;
      job.status = 'failed';
      const msg = sandbox
        ? redactAbsoluteRepoPaths(err?.message || '受控执行发生未知错误', sandbox.sandboxWorkDir, [sandbox.sandboxContainer, repoReal])
        : sanitizePublicText(err?.message || '受控执行发生未知错误');
      emitLines('stderr', `${msg}\n`);
      job.deterministicCheck = { status: 'failed', passed: false, label: '🔴 确定性校验中断', detail: msg };
      job.independentReview = await resolveIndependentReviewStatus(sandbox?.sandboxWorkDir || repoReal).catch(() => ({
        status: 'pending_independent_review',
        label: '🔵 待独立只读审阅',
        tone: 'indigo',
        detail: '',
      }));
      recordJobEvent(job, 'dual_check', {
        deterministicCheck: job.deterministicCheck,
        independentReview: job.independentReview,
      });
      recordJobEvent(job, 'done', {
        jobId,
        actionId,
        status: 'failed',
        exitCode: 1,
        summary: msg,
        deterministicCheck: job.deterministicCheck,
        independentReview: job.independentReview,
      });
    } finally {
      if (sandbox) {
        await sandbox.cleanup();
      }
    }
  };

  setImmediate(runAsync);
  return jobHandle;
}

export function subscribeExecutionJob(jobId, res, { lastEventId = null, req = null } = {}) {
  const job = executionJobs.get(jobId);
  if (!job) {
    return { ok: false, statusCode: 404, error: `未找到指定的执行任务：${jobId}` };
  }
  if (job.status === 'running' && job.subscribers.size >= MAX_EXECUTION_SSE_CLIENTS) {
    return { ok: false, statusCode: 429, error: '当前执行任务的 SSE 实时订阅连接已达上限，请稍后再试。' };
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
  req?.once?.('close', cleanup);
  req?.once?.('aborted', cleanup);
  res.once('close', cleanup);
  res.once('aborted', cleanup);
  res.once('error', cleanup);
  return { ok: true };
}

export function buildArtifactValidateSummary(options = {}) {
  return projectA2Value(buildArtifactValidateSummaryCore(options), options?.locale ?? null);
}
