// @requirement REQ-STUDIO-022
// @feature STU024
// @scenario S-029
// Web 体验盲测只读状态盘点与阶段门禁裁决入口

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  invokeBlindwalkGate,
  resolveBlindwalkBin,
  resolveLcWalkerModule,
  resolveWebCaptureBin,
} from './cli-runner.mjs';
import {
  computeCurrentInputsDigest,
  evaluateWebUsabilityReceiptDecision,
  validateWebUsabilityProjectConfig,
} from './policy.mjs';
import {
  findLatestRunForGoal,
  groupFindingsIntoThreeColumns,
  readPrepareCommandAcks,
  resolveFrozenJourneyPath,
} from './run-store.mjs';
import {
  SUPPORTED_WEB_USABILITY_STAGES,
  WEB_USABILITY_REQUIRED_ALLOW_DECISIONS,
  hashFileHex,
} from './shared.mjs';

/**
 * 只读检查目标项目的 Web 体验盲测配置、冻结旅程、最新收据、inputsDigest 过期状态与阶段门禁结论。
 * 当 <projectRoot>/web-usability.json 不存在时立即返回 { enabled: false }，对非 Web 项目零侵入。
 */
export async function inspectWebUsabilityStatus({
  projectRoot,
  runtimeDir = null,
  stage = null,
  blindwalkBin = null,
  webCaptureBin = null,
  walkerModulePath = null,
  env = process.env,
} = {}) {
  const absRoot = path.resolve(projectRoot || '.');
  const configPath = path.join(absRoot, 'web-usability.json');
  if (!existsSync(configPath)) {
    return {
      ok: true,
      enabled: false,
      configPresent: false,
      configPath,
      errorCode: null,
      configError: null,
      gateMode: 'off',
      stages: [],
      appliesToStage: false,
      stageDecision: 'NOT_CONFIGURED',
      blocked: false,
      reasons: [],
      evidenceStale: false,
      targets: [],
    };
  }

  if (stage !== null && stage !== undefined && String(stage).trim() !== '' && !SUPPORTED_WEB_USABILITY_STAGES.includes(stage)) {
    const msg = `未知的 stage 查询参数：${JSON.stringify(stage)}（仅允许：${SUPPORTED_WEB_USABILITY_STAGES.join(', ')}）`;
    return {
      ok: false,
      enabled: true,
      configPresent: true,
      configPath,
      configSha256: hashFileHex(configPath),
      errorCode: 'CONFIG_ERROR',
      configError: msg,
      gateMode: 'required-p0',
      stages: [],
      stage: String(stage),
      appliesToStage: true,
      stageDecision: 'CONFIG_ERROR',
      blocked: true,
      reasons: [msg],
      evidenceStale: false,
      targets: [],
    };
  }

  const configSha256 = hashFileHex(configPath);
  const prepareAcks = readPrepareCommandAcks(runtimeDir);
  const isConfigPrepareAcked = Boolean(prepareAcks[configSha256]);

  let config;
  try {
    config = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch (err) {
    const msg = `web-usability.json JSON 解析失败：${err.message}`;
    return {
      ok: false,
      enabled: true,
      configPresent: true,
      configPath,
      configSha256,
      errorCode: 'CONFIG_ERROR',
      configError: msg,
      gateMode: 'required-p0',
      stages: [],
      appliesToStage: true,
      stageDecision: 'CONFIG_ERROR',
      blocked: true,
      reasons: [msg],
      evidenceStale: false,
      targets: [],
    };
  }

  const validation = validateWebUsabilityProjectConfig(config, absRoot);
  if (!validation.valid) {
    const msg = `web-usability.json 校验失败：${validation.errors.join('；')}`;
    return {
      ok: false,
      enabled: true,
      configPresent: true,
      configPath,
      configSha256,
      errorCode: 'CONFIG_ERROR',
      configError: msg,
      errors: validation.errors,
      gateMode: config?.webUsabilityGate?.mode || 'advisory',
      stages: Array.isArray(config?.webUsabilityGate?.stages) ? config.webUsabilityGate.stages : [],
      appliesToStage: true,
      stageDecision: 'CONFIG_ERROR',
      blocked: true,
      reasons: validation.errors,
      evidenceStale: false,
      targets: [],
    };
  }

  const gateMode = config.webUsabilityGate?.mode || 'advisory';
  const stages = Array.isArray(config.webUsabilityGate?.stages) ? config.webUsabilityGate.stages : [];
  const appliesToStage = stage ? stages.includes(stage) : stages.length > 0;
  const targetsOut = [];
  const blockingReasons = [];
  let anyEvidenceStale = false;
  let anyJourneyMissing = false;
  let anyBlocked = false;
  let anySkippedNotEvaluated = false;
  let anyPassWithWaiver = false;

  for (const target of config.webTargets) {
    const scenariosOut = [];
    for (const scenario of target.scenarios) {
      const goalsOut = [];
      for (const goal of scenario.goals) {
        const journeyPath = resolveFrozenJourneyPath(absRoot, target.id, scenario.id, goal.id);
        const journeyPresent = existsSync(journeyPath);
        let journeyObj = null;
        let journeyParseError = null;
        if (journeyPresent) {
          try {
            journeyObj = JSON.parse(readFileSync(journeyPath, 'utf8'));
          } catch (err) {
            journeyParseError = `冻结旅程 JSON 解析失败：${err.message}`;
          }
        }

        const currentDigestInfo = journeyObj
          ? computeCurrentInputsDigest({
              projectRoot: absRoot,
              targetConfig: target,
              journeyObject: journeyObj,
              scenario,
              goal,
              blindwalkBin,
              env,
            })
          : null;

        const latest = findLatestRunForGoal({
          runtimeDir,
          projectRoot: absRoot,
          targetId: target.id,
          scenarioId: scenario.id,
          goalId: goal.id,
        });

        let receiptSha256 = null;
        let dispositionsDoc = null;
        let gateDecision = null;
        let evidenceStale = false;
        let staleReason = null;
        let journeyDrifted = false;
        let driftMessage = null;
        let threeColumns = groupFindingsIntoThreeColumns([], null);

        if (latest) {
          receiptSha256 = hashFileHex(latest.receiptPath);
          const dispPath = path.join(latest.runDir, 'p0-dispositions.json');
          if (existsSync(dispPath)) {
            try {
              dispositionsDoc = JSON.parse(readFileSync(dispPath, 'utf8'));
            } catch {
              dispositionsDoc = null;
            }
          }
          threeColumns = groupFindingsIntoThreeColumns(
            latest.receipt?.blindwalkSummary?.findings || [],
            dispositionsDoc,
          );

          const cliGate = await invokeBlindwalkGate({
            runDir: latest.runDir,
            blindwalkBin,
            env,
          });
          // 若当前配置 gateMode 与历史收据不一致（例如升格为 required-p0），以当前项目配置 gateMode 做权威裁决
          if (cliGate.ok && latest.receipt?.gateMode === gateMode) {
            gateDecision = {
              ...cliGate.result,
              fromCli: true,
            };
          } else {
            gateDecision = {
              ...evaluateWebUsabilityReceiptDecision({
                receipt: latest.receipt,
                receiptSha256,
                dispositionsDoc,
                effectiveGateMode: gateMode,
              }),
              fromCli: false,
            };
          }

          if (currentDigestInfo && latest.receipt?.inputsDigest) {
            if (currentDigestInfo.exactParityWithBlindwalkRun && currentDigestInfo.digest !== latest.receipt.inputsDigest) {
              evidenceStale = true;
              staleReason = '源码、目标声明或冻结体验路径在最近一次盲测后已发生变更（inputsDigest 已变化），证据可能过期。';
            }
          }

          if (latest.receipt?.deterministicChecks?.captureStatus === 'JOURNEY_DRIFT') {
            journeyDrifted = true;
            driftMessage = latest.receipt.deterministicChecks.driftMessage
              || latest.receipt.deterministicChecks.failureReason
              || '页面结构已变更，冻结旅程中的必需步骤无法唯一定位，请重新草拟体验路径。';
          }
        }

        let goalDecision = 'NOT_RUN';
        let goalBlocked = false;
        let humanHint = null;

        if (!journeyPresent) {
          anyJourneyMissing = true;
          goalDecision = 'JOURNEY_MISSING';
          humanHint = '请先草拟体验路径：未找到冻结旅程文件，请先运行 blindwalk-run draft-journey 并完成预演确认。';
          if (gateMode === 'required-p0' && appliesToStage) {
            goalBlocked = true;
            blockingReasons.push(`目标「${target.title || target.id} / ${goal.id}」缺少冻结体验路径（JOURNEY_MISSING）`);
          }
        } else if (journeyParseError) {
          goalDecision = 'CONFIG_ERROR';
          humanHint = journeyParseError;
          if (gateMode === 'required-p0' && appliesToStage) {
            goalBlocked = true;
            blockingReasons.push(journeyParseError);
          }
        } else if (!latest) {
          goalDecision = gateMode === 'off' ? 'ALLOW_OFF' : (gateMode === 'advisory' ? 'ALLOW_ADVISORY' : 'NOT_RUN');
          humanHint = '尚未执行 Web 体验盲测，勾选数据外发合规确认后点击一键运行。';
          if (gateMode === 'required-p0' && appliesToStage) {
            goalBlocked = true;
            blockingReasons.push(`目标「${target.title || target.id} / ${goal.id}」尚未完成 Web 体验盲测（required-p0）`);
          }
        } else {
          goalDecision = gateDecision.stageDecision;
          const decisionAllowedInRequired = WEB_USABILITY_REQUIRED_ALLOW_DECISIONS.includes(goalDecision);
          if (gateMode === 'required-p0' && appliesToStage) {
            goalBlocked = Boolean(gateDecision.blocked || !decisionAllowedInRequired);
            if (goalBlocked) {
              blockingReasons.push(`目标「${target.title || target.id} / ${goal.id}」未通过 Web 体验门禁：${gateDecision.reason || goalDecision}`);
            }
          }
          if (goalDecision === 'SKIPPED_NOT_EVALUATED') anySkippedNotEvaluated = true;
          if (goalDecision === 'PASS_WITH_WAIVER') anyPassWithWaiver = true;
          if (journeyDrifted) {
            humanHint = `页面结构已漂移（JOURNEY_DRIFT）：${driftMessage} 请重新草拟体验路径。`;
          } else if (evidenceStale) {
            humanHint = staleReason;
          } else {
            humanHint = gateDecision.reason || null;
          }
        }

        if (evidenceStale) anyEvidenceStale = true;
        if (goalBlocked) anyBlocked = true;

        goalsOut.push({
          id: goal.id,
          text: goal.text,
          journeyPresent,
          journeyPath: path.relative(absRoot, journeyPath).split(path.sep).join('/'),
          journeyDigest: journeyObj?.journeyDigest || null,
          currentInputsDigest: currentDigestInfo?.digest || null,
          inputsDigestParity: currentDigestInfo ? Boolean(currentDigestInfo.exactParityWithBlindwalkRun) : null,
          evidenceStale,
          staleReason,
          journeyDrifted,
          driftMessage,
          humanHint,
          stageDecision: goalDecision,
          blocked: goalBlocked,
          displayBanner: gateDecision?.displayBanner || (goalDecision === 'SKIPPED_NOT_EVALUATED' ? '未评估放行' : null),
          sftMapping: gateDecision?.sftMapping || null,
          unresolvedP0Ids: gateDecision?.unresolvedP0Ids || [],
          canSkipEnvironment: Boolean(
            latest?.receipt?.gateOutcome === 'ENV_NOT_RUN'
            || latest?.receipt?.gateOutcome === 'ENV_BLOCKED',
          ),
          latestRun: latest
            ? {
                runId: latest.runId,
                recordedAt: latest.receipt.recordedAt || null,
                gateOutcome: latest.receipt.gateOutcome,
                gateMode: latest.receipt.gateMode,
                inputsDigest: latest.receipt.inputsDigest,
                fixtureDigest: latest.receipt.fixtureDigest,
                isolationLevel: latest.receipt.isolationLevel,
                fsIsolation: latest.receipt.fsIsolation,
                hostName: latest.receipt.hostName,
                modelProvider: latest.receipt.modelProvider,
                modelId: latest.receipt.modelId,
                dataEgressAcknowledged: Boolean(latest.receipt.dataEgressAcknowledged),
                receiptSha256,
                reason: latest.receipt.reason || null,
                deterministicChecks: latest.receipt.deterministicChecks || null,
                blindwalkSummary: {
                  totalHops: latest.receipt.blindwalkSummary?.totalHops ?? 0,
                  completedHops: latest.receipt.blindwalkSummary?.completedHops ?? 0,
                  p0Count: latest.receipt.blindwalkSummary?.p0Count ?? 0,
                  p1Count: latest.receipt.blindwalkSummary?.p1Count ?? 0,
                  p2Count: latest.receipt.blindwalkSummary?.p2Count ?? 0,
                },
                threeColumns,
                dispositions: dispositionsDoc?.dispositions || [],
                skip: dispositionsDoc?.skip || null,
              }
            : null,
        });
      }

      scenariosOut.push({
        id: scenario.id,
        title: scenario.title || scenario.id,
        fixtureDir: scenario.fixtureDir || null,
        entry: scenario.entry || null,
        goals: goalsOut,
      });
    }

    targetsOut.push({
      id: target.id,
      title: target.title || target.id,
      entryType: target.entryType,
      generatorGlobs: Array.isArray(target.generatorGlobs) ? target.generatorGlobs : [],
      hasPrepareCommand: Boolean(target.prepareCommand),
      prepareCommand: target.prepareCommand
        ? {
            command: target.prepareCommand.command,
            args: Array.isArray(target.prepareCommand.args) ? target.prepareCommand.args : [],
            cwd: target.prepareCommand.cwd || '.',
            timeoutMs: target.prepareCommand.timeoutMs,
            displayCommand: `${target.prepareCommand.command} ${(target.prepareCommand.args || []).join(' ')}`.trim(),
          }
        : null,
      prepareCommandSummary: target.prepareCommand
        ? `${target.prepareCommand.command} ${(target.prepareCommand.args || []).join(' ')}`.trim()
        : null,
      prepareCommandAckRequired: Boolean(target.prepareCommand && !isConfigPrepareAcked),
      prepareCommandAcknowledged: Boolean(target.prepareCommand && isConfigPrepareAcked),
      scenarios: scenariosOut,
    });
  }

  let overallDecision;
  if (gateMode === 'off') {
    overallDecision = 'ALLOW_OFF';
  } else if (gateMode === 'advisory') {
    overallDecision = 'ALLOW_ADVISORY';
  } else if (!appliesToStage) {
    overallDecision = 'NOT_APPLICABLE_STAGE';
  } else if (anyBlocked) {
    overallDecision = anyJourneyMissing && blockingReasons.every(r => r.includes('JOURNEY_MISSING'))
      ? 'JOURNEY_MISSING'
      : 'BLOCKED';
  } else if (anySkippedNotEvaluated) {
    overallDecision = 'SKIPPED_NOT_EVALUATED';
  } else if (anyPassWithWaiver) {
    overallDecision = 'PASS_WITH_WAIVER';
  } else {
    overallDecision = 'ALLOW';
  }

  const blindwalkResolved = resolveBlindwalkBin({ blindwalkBin, env });
  const webCaptureResolved = resolveWebCaptureBin({ webCaptureBin, env });
  const walkerResolved = resolveLcWalkerModule({ walkerModulePath, env });

  return {
    ok: true,
    enabled: true,
    configPresent: true,
    configPath,
    configSha256,
    errorCode: null,
    configError: null,
    gateMode,
    stages,
    stage: stage || null,
    appliesToStage,
    stageDecision: overallDecision,
    displayBanner: overallDecision === 'SKIPPED_NOT_EVALUATED' ? '未评估放行' : null,
    blocked: Boolean(gateMode === 'required-p0' && appliesToStage && anyBlocked),
    reasons: blockingReasons,
    evidenceStale: anyEvidenceStale,
    journeyMissing: anyJourneyMissing,
    dataEgressNotice: '截帧图像将发送至当前所选宿主模型服务，请确认 Fixture 已脱敏',
    prepareCommandSandboxNotice: '不对项目预构建脚本提供 OS 沙箱：首次运行或 web-usability.json 摘要变更时，须先核对原样待执行命令并明确确认。',
    prepareCommandAckRequired: targetsOut.some(t => t.prepareCommandAckRequired),
    runtimeAvailability: {
      blindwalkBinAvailable: Boolean(blindwalkResolved.ok),
      webCaptureAvailable: Boolean(webCaptureResolved),
      lcWalkerConfigured: Boolean(walkerResolved.ok),
      allowedIsolationMode: 'L-C',
    },
    targets: targetsOut,
  };
}

/**
 * 供 stage-pipeline.mjs 与 runtime-store.mjs 调用的轻量阶段门禁裁决入口。
 */
export async function evaluateWebUsabilityStageGate({
  projectRoot,
  runtimeDir = null,
  stage,
  blindwalkBin = null,
  env = process.env,
} = {}) {
  const status = await inspectWebUsabilityStatus({
    projectRoot,
    runtimeDir,
    stage,
    blindwalkBin,
    env,
  });
  return {
    enabled: status.enabled,
    configError: status.configError,
    errorCode: status.errorCode,
    gateMode: status.gateMode,
    stages: status.stages,
    appliesToStage: status.appliesToStage,
    stageDecision: status.stageDecision,
    displayBanner: status.displayBanner || null,
    blocked: status.blocked,
    reasons: status.reasons || [],
    evidenceStale: Boolean(status.evidenceStale),
  };
}
