// @requirement REQ-STUDIO-022
// @feature STU024
// @scenario S-029
// Web 体验盲测受控调度（run / dispose / skip）与自举双层隔离环境构建

import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { buildStudioChildEnv } from '../runtime-store.mjs';
import {
  execBlindwalkCli,
  invokeBlindwalkGate,
  resolveLcWalkerModule,
  resolveWebCaptureBin,
} from './cli-runner.mjs';
import { inspectWebUsabilityStatus } from './inspector.mjs';
import { validateWebUsabilityProjectConfig } from './policy.mjs';
import {
  buildGoalSlotDirName,
  getWebUsabilityRunsBaseDir,
  readPrepareCommandAcks,
  recordPrepareCommandAck,
  resolveFrozenJourneyPath,
  resolveRunDirById,
} from './run-store.mjs';
import {
  SUPPORTED_WEB_USABILITY_STAGES,
  WEB_USABILITY_DISPOSITION_STATUSES,
  hashFileHex,
  isNonEmptyString,
  isPathContainedWithin,
} from './shared.mjs';

/**
 * 受控调度 blindwalk-run run（强制 ackDataEgress === true 且仅允许 L-C 适配器）。
 */
export async function runWebUsabilityCheck({
  projectRoot,
  runtimeDir,
  targetId = null,
  scenarioId = null,
  goalId = null,
  stage = null,
  ackDataEgress = false,
  ackPrepareCommandDigest = null,
  walkerModulePath = null,
  blindwalkBin = null,
  webCaptureBin = null,
  hostEnv = null,
  env = process.env,
  timeoutMs = 180000,
} = {}) {
  if (ackDataEgress !== true) {
    return {
      ok: false,
      statusCode: 400,
      errorCode: 'DATA_EGRESS_ACK_REQUIRED',
      message: '请先勾选数据外发合规确认：「截帧图像将发送至当前所选宿主模型服务，请确认 Fixture 已脱敏」。',
    };
  }

  const absRoot = path.resolve(projectRoot || '.');
  const configPath = path.join(absRoot, 'web-usability.json');
  if (!existsSync(configPath)) {
    return {
      ok: false,
      statusCode: 404,
      errorCode: 'WEB_USABILITY_NOT_CONFIGURED',
      message: '当前项目根目录不存在 web-usability.json，未启用 Web 体验盲测。',
    };
  }

  if (stage !== null && stage !== undefined && String(stage).trim() !== '' && !SUPPORTED_WEB_USABILITY_STAGES.includes(stage)) {
    return {
      ok: false,
      statusCode: 400,
      errorCode: 'CONFIG_ERROR',
      message: `未知的 stage 参数：${JSON.stringify(stage)}（仅允许：${SUPPORTED_WEB_USABILITY_STAGES.join(', ')}）`,
    };
  }

  const configSha256 = hashFileHex(configPath);
  let config;
  try {
    config = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch (err) {
    return {
      ok: false,
      statusCode: 400,
      errorCode: 'CONFIG_ERROR',
      message: `web-usability.json JSON 解析失败：${err.message}`,
    };
  }
  const validation = validateWebUsabilityProjectConfig(config, absRoot);
  if (!validation.valid) {
    return {
      ok: false,
      statusCode: 400,
      errorCode: 'CONFIG_ERROR',
      message: `web-usability.json 校验失败：${validation.errors.join('；')}`,
      errors: validation.errors,
    };
  }

  const target = targetId
    ? config.webTargets.find(t => t.id === targetId)
    : config.webTargets[0];
  if (!target) {
    return {
      ok: false,
      statusCode: 400,
      errorCode: 'CONFIG_ERROR',
      message: `web-usability.json 中未找到目标 targetId=${targetId}`,
    };
  }
  const scenario = scenarioId
    ? target.scenarios.find(s => s.id === scenarioId)
    : target.scenarios[0];
  if (!scenario) {
    return {
      ok: false,
      statusCode: 400,
      errorCode: 'CONFIG_ERROR',
      message: `目标 ${target.id} 中未找到场景 scenarioId=${scenarioId}`,
    };
  }
  const goal = goalId
    ? scenario.goals.find(g => g.id === goalId)
    : scenario.goals[0];
  if (!goal) {
    return {
      ok: false,
      statusCode: 400,
      errorCode: 'CONFIG_ERROR',
      message: `场景 ${scenario.id} 中未找到体验目标 goalId=${goalId}`,
    };
  }

  // 冻结旅程前置检查：缺失直接返回 JOURNEY_MISSING，不创建运行目录或收据
  const journeyPath = resolveFrozenJourneyPath(absRoot, target.id, scenario.id, goal.id);
  if (!existsSync(journeyPath)) {
    return {
      ok: false,
      statusCode: 400,
      errorCode: 'JOURNEY_MISSING',
      message: `请先草拟体验路径：未找到冻结旅程 ${path.relative(absRoot, journeyPath)}`,
      journeyPath: path.relative(absRoot, journeyPath).split(path.sep).join('/'),
    };
  }

  // 强制 L-C 适配器校验（绝不允许 mock / L-A / L-B / L-D）
  const walkerCheck = resolveLcWalkerModule({ walkerModulePath, env });
  if (!walkerCheck.ok) {
    return {
      ok: false,
      statusCode: walkerCheck.statusCode || 400,
      errorCode: walkerCheck.errorCode,
      message: walkerCheck.message,
    };
  }

  if (!runtimeDir) {
    return {
      ok: false,
      statusCode: 500,
      errorCode: 'RUNTIME_DIR_REQUIRED',
      message: '缺少 Studio 受管运行态目录 runtimeDir，拒绝直接写入项目目录。',
    };
  }

  // V2.2 §3.1 prepareCommand 安全硬约束：首次运行或 web-usability.json 摘要变更时必须原样展示并明确确认（不对预构建脚本提供 OS 沙箱）
  if (target.prepareCommand) {
    const acks = readPrepareCommandAcks(runtimeDir);
    const alreadyAcked = Boolean(acks[configSha256]);
    if (!alreadyAcked) {
      if (ackPrepareCommandDigest !== configSha256) {
        const displayCommand = `${target.prepareCommand.command} ${(target.prepareCommand.args || []).join(' ')}`.trim();
        return {
          ok: false,
          statusCode: 400,
          errorCode: 'PREPARE_COMMAND_ACK_REQUIRED',
          configSha256,
          prepareCommand: {
            command: target.prepareCommand.command,
            args: Array.isArray(target.prepareCommand.args) ? target.prepareCommand.args : [],
            cwd: target.prepareCommand.cwd || '.',
            timeoutMs: target.prepareCommand.timeoutMs,
            displayCommand,
          },
          sandboxNotice: '不对项目预构建脚本提供 OS 沙箱',
          message: `首次运行或 web-usability.json 摘要已变更，必须核对并确认待执行的预构建命令（${displayCommand}）；注意：不对项目预构建脚本提供 OS 沙箱。`,
        };
      }
      await recordPrepareCommandAck({
        runtimeDir,
        configSha256,
        targetId: target.id,
        prepareCommand: target.prepareCommand,
      });
    }
  }

  const runId = `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
  const slotDir = path.join(
    getWebUsabilityRunsBaseDir(runtimeDir),
    buildGoalSlotDirName(target.id, scenario.id, goal.id),
  );
  const outDir = path.join(slotDir, runId);
  await mkdir(outDir, { recursive: true });

  const effectiveStage = stage || config.webUsabilityGate?.stages?.[0] || 'build_test_and_verify';
  const effectiveGateMode = config.webUsabilityGate?.mode || 'advisory';

  const cliArgs = [
    'run',
    '--project', absRoot,
    '--target', target.id,
    '--scenario', scenario.id,
    '--goal', goal.id,
    '--out-dir', outDir,
    '--walker', walkerCheck.walkerModulePath,
    '--stage', effectiveStage,
    '--gate-mode', effectiveGateMode,
    '--ack-data-egress',
  ];
  const resolvedWebCapture = resolveWebCaptureBin({ webCaptureBin, env });
  if (resolvedWebCapture) {
    cliArgs.push('--web-capture-bin', resolvedWebCapture);
  }

  // 外层盲测者子进程完整保留开发者真实 hostEnv，并注入 Studio 会话身份标记，绝不覆盖登录凭据
  const childEnv = buildStudioChildEnv(env || process.env, hostEnv || {});
  const runCli = await execBlindwalkCli({
    args: cliArgs,
    blindwalkBin,
    env: childEnv,
    timeoutMs,
  });

  const receiptPath = path.join(outDir, 'receipt.json');
  const receiptExists = existsSync(receiptPath);
  let gateResult = null;
  if (receiptExists) {
    const cliGate = await invokeBlindwalkGate({ runDir: outDir, blindwalkBin, env: childEnv });
    gateResult = cliGate.ok ? cliGate.result : null;
  }

  const statusSnapshot = await inspectWebUsabilityStatus({
    projectRoot: absRoot,
    runtimeDir,
    stage: effectiveStage,
    blindwalkBin,
    webCaptureBin,
    walkerModulePath: walkerCheck.walkerModulePath,
    env: childEnv,
  });

  if (!receiptExists && !runCli.ok) {
    return {
      ok: false,
      statusCode: runCli.parsed?.errorCode === 'JOURNEY_MISSING' ? 400 : 500,
      errorCode: runCli.parsed?.errorCode || runCli.errorCode || 'RUN_FAILED',
      message: runCli.parsed?.message || runCli.stderr || '调用 blindwalk-run 失败',
      runId,
      status: statusSnapshot,
    };
  }

  return {
    ok: true,
    statusCode: 200,
    runId,
    targetId: target.id,
    scenarioId: scenario.id,
    goalId: goal.id,
    gateOutcome: runCli.parsed?.gateOutcome || gateResult?.gateOutcome || null,
    stageDecision: gateResult?.stageDecision || statusSnapshot.stageDecision,
    blocked: gateResult ? Boolean(gateResult.blocked) : statusSnapshot.blocked,
    message: runCli.parsed?.message || gateResult?.reason || 'Web 体验盲测已完成',
    gate: gateResult,
    status: statusSnapshot,
  };
}

/**
 * 受控调度 blindwalk-run dispose（仅追加写入独立 p0-dispositions.json，绝不改写不可变 receipt.json）。
 */
export async function disposeWebUsabilityFinding({
  projectRoot,
  runtimeDir,
  runId = null,
  outDir = null,
  findingId,
  status,
  reason,
  approver,
  approverIsAuthor,
  stage = null,
  blindwalkBin = null,
  env = process.env,
} = {}) {
  if (typeof approverIsAuthor !== 'boolean') {
    return {
      ok: false,
      statusCode: 400,
      errorCode: 'APPROVER_IS_AUTHOR_REQUIRED',
      message: '必须显式传入布尔值 approverIsAuthor（true 或 false）。',
    };
  }
  if (!WEB_USABILITY_DISPOSITION_STATUSES.includes(status)) {
    return {
      ok: false,
      statusCode: 400,
      errorCode: 'INVALID_DISPOSITION_STATUS',
      message: `非法处置状态：${String(status)}（仅允许 ${WEB_USABILITY_DISPOSITION_STATUSES.join(' / ')}）`,
    };
  }
  if (!isNonEmptyString(findingId) || !isNonEmptyString(reason) || !isNonEmptyString(approver)) {
    return {
      ok: false,
      statusCode: 400,
      errorCode: 'MISSING_REQUIRED_FIELDS',
      message: 'findingId、reason 与 approver 均为必填非空字符串。',
    };
  }

  const resolvedRunDir = outDir
    ? (runtimeDir && isPathContainedWithin(getWebUsabilityRunsBaseDir(runtimeDir), outDir) ? path.resolve(outDir) : null)
    : resolveRunDirById({ runtimeDir, runId });
  if (!resolvedRunDir || !existsSync(path.join(resolvedRunDir, 'receipt.json'))) {
    return {
      ok: false,
      statusCode: 404,
      errorCode: 'RUN_NOT_FOUND',
      message: `未找到有效的盲测运行目录或不可变 receipt.json（runId=${String(runId || '')}）。`,
    };
  }

  const cliRes = await execBlindwalkCli({
    args: [
      'dispose',
      '--out-dir', resolvedRunDir,
      '--finding', String(findingId).trim(),
      '--status', status,
      '--reason', String(reason).trim(),
      '--approver', String(approver).trim(),
      '--approver-is-author', String(approverIsAuthor),
    ],
    blindwalkBin,
    env,
    timeoutMs: 30000,
  });

  if (!cliRes.ok || cliRes.parsed?.ok === false) {
    return {
      ok: false,
      statusCode: 400,
      errorCode: cliRes.parsed?.errorCode || 'DISPOSE_FAILED',
      message: cliRes.parsed?.message || cliRes.stderr || 'P0 处置记录写入失败',
    };
  }

  const cliGate = await invokeBlindwalkGate({ runDir: resolvedRunDir, blindwalkBin, env });
  const statusSnapshot = projectRoot
    ? await inspectWebUsabilityStatus({ projectRoot, runtimeDir, stage, blindwalkBin, env })
    : null;

  return {
    ok: true,
    statusCode: 200,
    runId: path.basename(resolvedRunDir),
    disposition: cliRes.parsed?.entry || null,
    receiptSha256: cliRes.parsed?.receiptSha256 || null,
    gate: cliGate.ok ? cliGate.result : null,
    stageDecision: cliGate.ok ? cliGate.result.stageDecision : statusSnapshot?.stageDecision || null,
    status: statusSnapshot,
  };
}

/**
 * 受控调度 blindwalk-run skip（仅允许 ENV_NOT_RUN / ENV_BLOCKED；绝不改写不可变 receipt.json）。
 */
export async function skipWebUsabilityGate({
  projectRoot,
  runtimeDir,
  runId = null,
  outDir = null,
  reason,
  approver,
  approverIsAuthor,
  stage = null,
  blindwalkBin = null,
  env = process.env,
} = {}) {
  if (typeof approverIsAuthor !== 'boolean') {
    return {
      ok: false,
      statusCode: 400,
      errorCode: 'APPROVER_IS_AUTHOR_REQUIRED',
      message: '必须显式传入布尔值 approverIsAuthor（true 或 false）。',
    };
  }
  if (!isNonEmptyString(reason) || !isNonEmptyString(approver)) {
    return {
      ok: false,
      statusCode: 400,
      errorCode: 'MISSING_REQUIRED_FIELDS',
      message: '跳过理由 reason 与审批人 approver 均为必填非空字符串。',
    };
  }

  const resolvedRunDir = outDir
    ? (runtimeDir && isPathContainedWithin(getWebUsabilityRunsBaseDir(runtimeDir), outDir) ? path.resolve(outDir) : null)
    : resolveRunDirById({ runtimeDir, runId });
  if (!resolvedRunDir || !existsSync(path.join(resolvedRunDir, 'receipt.json'))) {
    return {
      ok: false,
      statusCode: 404,
      errorCode: 'RUN_NOT_FOUND',
      message: `未找到有效的盲测运行目录或不可变 receipt.json（runId=${String(runId || '')}）。`,
    };
  }

  const cliRes = await execBlindwalkCli({
    args: [
      'skip',
      '--out-dir', resolvedRunDir,
      '--reason', String(reason).trim(),
      '--approver', String(approver).trim(),
      '--approver-is-author', String(approverIsAuthor),
    ],
    blindwalkBin,
    env,
    timeoutMs: 30000,
  });

  if (!cliRes.ok || cliRes.parsed?.ok === false) {
    return {
      ok: false,
      statusCode: 400,
      errorCode: cliRes.parsed?.errorCode || 'SKIP_FAILED',
      message: cliRes.parsed?.message || cliRes.stderr || '环境跳过登记失败',
    };
  }

  const cliGate = await invokeBlindwalkGate({ runDir: resolvedRunDir, blindwalkBin, env });
  const statusSnapshot = projectRoot
    ? await inspectWebUsabilityStatus({ projectRoot, runtimeDir, stage, blindwalkBin, env })
    : null;

  return {
    ok: true,
    statusCode: 200,
    runId: path.basename(resolvedRunDir),
    skip: cliRes.parsed?.skip || null,
    receiptSha256: cliRes.parsed?.receiptSha256 || null,
    gate: cliGate.ok ? cliGate.result : null,
    stageDecision: cliGate.ok ? cliGate.result.stageDecision : statusSnapshot?.stageDecision || null,
    displayBanner: cliGate.ok ? (cliGate.result.displayBanner || '未评估放行') : '未评估放行',
    status: statusSnapshot,
  };
}

/**
 * 构建 Studio 自举（Self-Dogfood）双层隔离环境：
 * - 内层被测 Studio 实例（SUT）：使用 --port 0 + 临时 --runtime-dir + 隔离用户目录环境变量
 *   （POSIX 覆盖 HOME/XDG_CONFIG_HOME/XDG_DATA_HOME/XDG_CACHE_HOME；
 *    Windows 覆盖 USERPROFILE/APPDATA/LOCALAPPDATA 及 HOME）
 * - 外层盲测者进程（Walker）：完整保留开发者真实 hostEnv，绝不覆盖宿主登录凭据！
 */
export function buildSelfDogfoodIsolationEnv({
  platform = process.platform,
  hostEnv = process.env,
  sandboxBaseDir,
  studioBinPath = null,
  extraArgs = [],
} = {}) {
  if (!isNonEmptyString(sandboxBaseDir)) {
    throw new Error('buildSelfDogfoodIsolationEnv 必须提供非空 sandboxBaseDir');
  }
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;
  const normalizedBase = platform === 'win32'
    ? path.win32.normalize(String(sandboxBaseDir))
    : path.posix.normalize(String(sandboxBaseDir));
  const sandboxRoot = normalizedBase;
  const sandboxHomeDir = pathImpl.join(sandboxRoot, 'sut-home');
  const sandboxRuntimeDir = pathImpl.join(sandboxRoot, 'sut-runtime');

  // 外层盲测者完整继承开发者真实 hostEnv（独立浅拷贝，绝不修改原对象）
  const walkerEnv = { ...(hostEnv || {}) };

  // 内层被测 Studio 实例环境隔离
  const sutEnv = { ...(hostEnv || {}) };
  if (platform === 'win32') {
    const appData = path.win32.join(sandboxHomeDir, 'AppData', 'Roaming');
    const localAppData = path.win32.join(sandboxHomeDir, 'AppData', 'Local');
    sutEnv.USERPROFILE = sandboxHomeDir;
    sutEnv.APPDATA = appData;
    sutEnv.LOCALAPPDATA = localAppData;
    sutEnv.HOME = sandboxHomeDir;
  } else {
    sutEnv.HOME = sandboxHomeDir;
    sutEnv.XDG_CONFIG_HOME = path.posix.join(sandboxHomeDir, '.config');
    sutEnv.XDG_DATA_HOME = path.posix.join(sandboxHomeDir, '.local', 'share');
    sutEnv.XDG_CACHE_HOME = path.posix.join(sandboxHomeDir, '.cache');
  }
  sutEnv.NO_PROXY = sutEnv.NO_PROXY ? `${sutEnv.NO_PROXY},127.0.0.1,localhost,::1` : '127.0.0.1,localhost,::1';
  sutEnv.no_proxy = sutEnv.no_proxy ? `${sutEnv.no_proxy},127.0.0.1,localhost,::1` : '127.0.0.1,localhost,::1';

  const sutArgs = [
    '--port',
    '0',
    '--runtime-dir',
    sandboxRuntimeDir,
    ...(Array.isArray(extraArgs) ? extraArgs.map(String) : []),
  ];

  return {
    platform,
    sandboxRoot,
    sandboxHomeDir,
    sandboxRuntimeDir,
    sutArgs,
    ...(studioBinPath
      ? {
          sutCommand: process.execPath,
          sutExecArgs: [studioBinPath, ...sutArgs],
        }
      : {}),
    sutEnv,
    walkerEnv,
  };
}
