// @requirement REQ-STUDIO-013
// @requirement REQ-STUDIO-014
// @feature STU016
// @feature STU017
// @scenario S-021
// @scenario S-022

/**
 * 单驻留 e2e-test --session 串行适配器、无浏览器降级与 L3 受控离线发布预检桥接。
 */

import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { buildAugmentedToolEnv, locateStudioTool } from '../guided-workbench/tool-locator.mjs';
import { buildStudioChildEnv } from '../runtime-store.mjs';
import { PROCESS_BRIDGE_ERROR_CODES, makeBridgeError } from './governance.mjs';

const execFileAsync = promisify(execFile);

const DEFAULT_E2E_RUNNER_PATH = join(
  homedir(),
  '.gemini',
  'config',
  'plugins',
  'e2e-test',
  'scripts',
  'browser-extension-runner.mjs',
);
const DEFAULT_RELEASE_SKILL_BIN = join(
  homedir(),
  '.gemini',
  'config',
  'plugins',
  'release-skill',
  'bin',
  'release-skill.mjs',
);

/**
 * 以单一常驻子进程串联 e2e-test --session 四步 NDJSON 协议；无浏览器/ExtensionBinding 时诚实降级。
 */
export async function runResidentE2eSession({
  projectRoot,
  baseURL,
  implementBinding = null,
  executeBinding = null,
  implementInputs = {},
  executeInputs = {},
  browserAvailable = true,
  runnerScriptPath = DEFAULT_E2E_RUNNER_PATH,
  onAwaitUserApproval = null,
  timeoutMs = 20000,
} = {}) {
  const resolvedRunner = resolve(String(runnerScriptPath || DEFAULT_E2E_RUNNER_PATH));
  if (!browserAvailable || !implementBinding || !executeBinding || !existsSync(resolvedRunner)) {
    return {
      ok: false,
      degraded: true,
      status: 'degraded_manual_required',
      code: PROCESS_BRIDGE_ERROR_CODES.E2E_DEGRADED_MANUAL_REQUIRED,
      message: '当前无可用浏览器扩展绑定，已诚实降级为预览窗手工点按验收清单（绝不伪造截图或通过结果）。',
      manualChecklist: [
        '1. 在小网页预览框内填写一条完整登记表单并点击提交',
        '2. 验证本人记录查询仅展示自己刚提交的数据',
        '3. 确认页面显示无白屏或控制台错误后点击确认验收',
      ],
    };
  }

  const resolvedProject = resolve(String(projectRoot || '.'));
  const child = spawn(process.execPath, [resolvedRunner, '--session', '--json'], {
    env: buildStudioChildEnv(process.env),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stdoutBuffer = '';
  const pendingLineResolvers = [];
  let stderrText = '';

  child.stderr.on('data', chunk => {
    stderrText += chunk.toString('utf8');
  });

  child.stdout.on('data', chunk => {
    stdoutBuffer += chunk.toString('utf8');
    // browser-extension-runner --session --json 可能输出美化缩进 JSON 或单行 JSON，按可解析完整 JSON 对象切分
    while (stdoutBuffer.trim().length > 0) {
      const trimmedStart = stdoutBuffer.trimStart();
      if (!trimmedStart.startsWith('{')) break;
      let parsed = null;
      let endIdx = -1;
      for (let i = 0; i < trimmedStart.length; i += 1) {
        if (trimmedStart[i] === '}') {
          try {
            parsed = JSON.parse(trimmedStart.slice(0, i + 1));
            endIdx = i + 1;
            break;
          } catch {
            // 继续读取更多字符直到构成合法 JSON
          }
        }
      }
      if (!parsed || endIdx < 0) break;
      stdoutBuffer = trimmedStart.slice(endIdx);
      const resolver = pendingLineResolvers.shift();
      if (resolver) resolver(parsed);
    }
  });

  const sendAction = async payload => {
    const responsePromise = new Promise((resolveResp, rejectResp) => {
      const timer = setTimeout(() => {
        rejectResp(makeBridgeError(
          PROCESS_BRIDGE_ERROR_CODES.E2E_SESSION_FAILED,
          `e2e-test --session 响应超时 (${payload.action})`,
          504,
        ));
      }, timeoutMs);
      pendingLineResolvers.push(msg => {
        clearTimeout(timer);
        resolveResp(msg);
      });
    });

    child.stdin.write(`${JSON.stringify(payload)}\n`);
    return responsePromise;
  };

  try {
    const step1 = await sendAction({
      action: 'implement.preview',
      projectRoot: resolvedProject,
      binding: implementBinding,
      inputs: implementInputs,
    });
    if (step1?.status !== 'IMPLEMENT_PREVIEW_READY' || !step1?.previewDigest) {
      throw makeBridgeError(
        PROCESS_BRIDGE_ERROR_CODES.E2E_SESSION_FAILED,
        `implement.preview 未就绪：${step1?.code || step1?.status}`,
        400,
        { stepResponse: step1 },
      );
    }

    const step2 = await sendAction({
      action: 'implement.commit',
      projectRoot: resolvedProject,
      binding: implementBinding,
      inputs: { previewDigest: step1.previewDigest },
    });
    if (step2?.status !== 'IMPLEMENT_COMMIT_READY_TO_RUN') {
      throw makeBridgeError(
        PROCESS_BRIDGE_ERROR_CODES.E2E_SESSION_FAILED,
        `implement.commit 失败：${step2?.code || step2?.status}`,
        400,
        { stepResponse: step2 },
      );
    }

    const step3 = await sendAction({
      action: 'execute.preview',
      projectRoot: resolvedProject,
      binding: executeBinding,
      inputs: { baseURL, ...executeInputs },
    });
    if (step3?.status !== 'EXECUTION_PLAN_READY' || !step3?.plan?.planDigest) {
      throw makeBridgeError(
        PROCESS_BRIDGE_ERROR_CODES.E2E_SESSION_FAILED,
        `execute.preview 未就绪：${step3?.code || step3?.status}`,
        400,
        { stepResponse: step3 },
      );
    }

    const approved = typeof onAwaitUserApproval === 'function'
      ? Boolean(await onAwaitUserApproval({ plan: step3.plan, planDigest: step3.plan.planDigest }))
      : false;
    if (!approved) {
      return {
        ok: false,
        aborted: true,
        status: 'USER_APPROVAL_REQUIRED',
        previewDigest: step1.previewDigest,
        planDigest: step3.plan.planDigest,
        plan: step3.plan,
        message: '已生成执行预览计划，等待用户点击授权后方可执行浏览器点击。',
      };
    }

    const step4 = await sendAction({
      action: 'execute.run',
      projectRoot: resolvedProject,
      binding: executeBinding,
      inputs: { planDigest: step3.plan.planDigest },
    });

    const succeeded = step4?.status === 'EXECUTION_SUCCEEDED' || step4?.code === 'EXECUTION_SUCCEEDED';
    return {
      ok: succeeded,
      status: step4?.status || 'UNKNOWN',
      code: step4?.code || null,
      previewDigest: step1.previewDigest,
      planDigest: step3.plan.planDigest,
      steps: {
        implementPreview: step1,
        implementCommit: step2,
        executePreview: step3,
        executeRun: step4,
      },
    };
  } finally {
    try { child.stdin.end(); } catch {}
    await new Promise(resolveExit => {
      const killTimer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        resolveExit();
      }, 400);
      child.once('exit', () => {
        clearTimeout(killTimer);
        resolveExit();
      });
      try { child.kill('SIGTERM'); } catch {}
    });
    void stderrText;
  }
}

/**
 * L3 公开/企业发布前离线预检演练：L1/L2 自动豁免，L3 前置强制 setupDigest 核验与 assess 离线检查。
 */
export async function runL3ReleasePreflight({
  tier = 'L1',
  repoRoot,
  confirmedSetupDigest = null,
  writeSetup = false,
  answers = null,
  releaseSkillBin = DEFAULT_RELEASE_SKILL_BIN,
  runNpmPackDryRun = false,
  execRunner = null,
} = {}) {
  if (String(tier).toUpperCase() !== 'L3') {
    return {
      ok: true,
      exempt: true,
      tier,
      reason: 'L1_L2_EXEMPT',
      message: '个人与部门内部分享（L1/L2）豁免重发布门禁。',
    };
  }

  const resolvedRepo = resolve(String(repoRoot || '.'));
  const runCmd = execRunner || (async (cmd, args) => {
    try {
      const res = await execFileAsync(cmd, args, { cwd: resolvedRepo, env: buildStudioChildEnv(process.env), encoding: 'utf8', timeout: 20000 });
      return { exitCode: 0, stdout: res.stdout, stderr: res.stderr };
    } catch (err) {
      if (typeof err?.code === 'number' && typeof err?.stdout === 'string' && err.stdout.trim()) {
        return { exitCode: err.code, stdout: err.stdout, stderr: err.stderr || '' };
      }
      throw err;
    }
  });

  const hasReleaseConfig = existsSync(join(resolvedRepo, '.release-skill'))
    || existsSync(join(resolvedRepo, 'release.config.json'));

  const located = !execRunner
    ? locateStudioTool('release-skill', {
        repoReal: resolvedRepo,
        explicitPath: releaseSkillBin && releaseSkillBin !== DEFAULT_RELEASE_SKILL_BIN ? releaseSkillBin : null,
      })
    : { found: true, command: process.execPath, argsPrefix: [resolve(String(releaseSkillBin || DEFAULT_RELEASE_SKILL_BIN))] };
  const binPath = located.resolvedPath || resolve(String(releaseSkillBin || DEFAULT_RELEASE_SKILL_BIN));
  if (!execRunner && !located.found) {
    throw makeBridgeError(
      PROCESS_BRIDGE_ERROR_CODES.RELEASE_PREFLIGHT_FAILED,
      '未在项目依赖、PATH 或已安装多宿主插件目录中找到 release-skill 执行入口。',
      500,
    );
  }
  const runReleaseSkill = async (subArgs) => {
    if (execRunner) return runCmd(process.execPath, [binPath, ...subArgs]);
    const res = await execFileAsync(located.command, [...located.argsPrefix, ...subArgs], {
      cwd: resolvedRepo,
      env: buildAugmentedToolEnv(buildStudioChildEnv(process.env)),
      encoding: 'utf8',
      timeout: 20000,
    }).catch(err => {
      if (typeof err?.code === 'number' && typeof err?.stdout === 'string' && err.stdout.trim()) {
        return { exitCode: err.code, stdout: err.stdout, stderr: err.stderr || '' };
      }
      throw err;
    });
    return { exitCode: res.exitCode ?? 0, stdout: res.stdout || '', stderr: res.stderr || '' };
  };

  let setupResult = null;
  let assessResult = null;

  if (!hasReleaseConfig) {
    const setupArgs = [binPath, 'setup', '--root', resolvedRepo, '--json'];
    if (answers) {
      setupArgs.push('--answers', typeof answers === 'string' ? answers : JSON.stringify(answers));
    }
    const rawSetup = await runReleaseSkill(setupArgs.slice(1));
    try {
      setupResult = JSON.parse(rawSetup.stdout || '{}');
    } catch {
      setupResult = { raw: rawSetup.stdout };
    }
    const setupDigest = setupResult?.setupDigest || setupResult?.digest || null;
    if (!setupDigest || confirmedSetupDigest !== setupDigest) {
      return {
        ok: false,
        blocked: true,
        statusCode: 409,
        code: PROCESS_BRIDGE_ERROR_CODES.RELEASE_SETUP_DIGEST_REQUIRED,
        setupDigest,
        publicFiles: setupResult?.publicFiles || [],
        setupResult,
        message: '首次正式发布前必须人工确认精确的 setupDigest 后方可生成发布配置，已阻断继续创建。',
      };
    }

    if (writeSetup) {
      const writeArgs = [
        binPath,
        'setup',
        '--root',
        resolvedRepo,
        '--write',
        '--confirm-setup',
        confirmedSetupDigest,
        '--json',
      ];
      if (answers) {
        writeArgs.push('--answers', typeof answers === 'string' ? answers : JSON.stringify(answers));
      }
      const rawWrite = await runReleaseSkill(writeArgs.slice(1));
      setupResult = JSON.parse(rawWrite.stdout || '{}');
    }
  } else {
    const rawAssess = await runReleaseSkill(['assess', '--root', resolvedRepo, '--offline', '--json']);
    try {
      assessResult = JSON.parse(rawAssess.stdout || '{}');
    } catch {
      assessResult = { raw: rawAssess.stdout };
    }
  }

  let npmPackDryRun = null;
  if (runNpmPackDryRun) {
    const packRes = await runCmd('npm', ['pack', '--dry-run', '--json']).catch(err => ({
      exitCode: 1,
      stdout: '',
      stderr: err.message,
    }));
    npmPackDryRun = {
      exitCode: packRes.exitCode ?? 0,
      output: packRes.stdout,
    };
  }

  return {
    ok: true,
    exempt: false,
    tier: 'L3',
    offlineDryRunOnly: true,
    remoteSideEffects: false,
    setupResult,
    assessResult,
    npmPackDryRun,
  };
}
