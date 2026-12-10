// @requirement REQ-STUDIO-022
// @feature STU024
// @scenario S-029
// Web 体验盲测配置校验、inputsDigest 摘要计算与阶段门禁纯函数判定

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { resolveBlindwalkBin } from './cli-runner.mjs';
import {
  SUPPORTED_WEB_USABILITY_STAGES,
  WEB_USABILITY_DISPOSITION_STATUSES,
  WEB_USABILITY_GATE_MODES,
  canonicalJson,
  isAbsolutePathLike,
  isNonEmptyString,
  isPathContainedWithin,
  isPlainObject,
  isSafeIdSegment,
  listFilesRecursive,
  matchGlob,
  sha256Hex,
} from './shared.mjs';

function hashFileHex(filePath) {
  return sha256Hex(readFileSync(filePath));
}

/**
 * 校验项目根目录 web-usability.json 声明，严格按 stage-pipeline.mjs 真实阶段 ID 校验 stages[]。
 */
export function validateWebUsabilityProjectConfig(config, projectRoot = null) {
  const errors = [];
  if (!isPlainObject(config)) {
    return { valid: false, errors: ['web-usability.json 顶层必须是 JSON 对象'] };
  }
  if (config.schemaVersion !== '1.0') {
    errors.push(`schemaVersion 必须为 "1.0"，当前为 ${JSON.stringify(config.schemaVersion)}`);
  }
  if (!Array.isArray(config.webTargets) || config.webTargets.length === 0) {
    errors.push('webTargets 必须是非空数组');
  } else {
    const targetIds = new Set();
    for (let i = 0; i < config.webTargets.length; i += 1) {
      const target = config.webTargets[i];
      const prefix = `webTargets[${i}]`;
      if (!isPlainObject(target)) {
        errors.push(`${prefix} 必须是对象`);
        continue;
      }
      if (!isSafeIdSegment(target.id)) {
        errors.push(`${prefix}.id 必须是非空小写安全标识`);
      } else if (targetIds.has(target.id)) {
        errors.push(`${prefix}.id 重复：${target.id}`);
      } else {
        targetIds.add(target.id);
      }
      if (target.entryType !== 'file' && target.entryType !== 'http') {
        errors.push(`${prefix}.entryType 必须是 "file" 或 "http"`);
      }
      if (target.prepareCommand !== undefined && target.prepareCommand !== null) {
        const pc = target.prepareCommand;
        if (!isPlainObject(pc)) {
          errors.push(`${prefix}.prepareCommand 必须是对象`);
        } else {
          if (!isNonEmptyString(pc.command)) {
            errors.push(`${prefix}.prepareCommand.command 必须是非空字符串`);
          }
          if (!Array.isArray(pc.args) || !pc.args.every(a => typeof a === 'string')) {
            errors.push(`${prefix}.prepareCommand.args 必须是字符串数组`);
          } else if (!pc.args.some(a => a.includes('{FIXTURE_OUT}'))) {
            errors.push(`${prefix}.prepareCommand.args 必须包含 {FIXTURE_OUT} 占位符`);
          }
          if (!Number.isInteger(pc.timeoutMs) || pc.timeoutMs <= 0) {
            errors.push(`${prefix}.prepareCommand.timeoutMs 必填且必须是正整数`);
          }
          if (!isNonEmptyString(pc.cwd)) {
            errors.push(`${prefix}.prepareCommand.cwd 必填且必须是非空相对路径`);
          } else {
            const cwdNorm = pc.cwd.replaceAll('\\', '/');
            if (isAbsolutePathLike(pc.cwd) || cwdNorm.split('/').includes('..')) {
              errors.push(`${prefix}.prepareCommand.cwd 禁止绝对路径或 ..：${pc.cwd}`);
            } else if (projectRoot) {
              const resolvedCwd = path.resolve(projectRoot, pc.cwd);
              if (!existsSync(resolvedCwd)) {
                errors.push(`${prefix}.prepareCommand.cwd 目录不存在：${pc.cwd}`);
              } else if (!isPathContainedWithin(projectRoot, resolvedCwd)) {
                errors.push(`${prefix}.prepareCommand.cwd 越出项目根边界：${pc.cwd}`);
              }
            }
          }
        }
      }
      if (!Array.isArray(target.scenarios) || target.scenarios.length === 0) {
        errors.push(`${prefix}.scenarios 必须是非空数组`);
      } else {
        const scenIds = new Set();
        for (let j = 0; j < target.scenarios.length; j += 1) {
          const scenario = target.scenarios[j];
          const sp = `${prefix}.scenarios[${j}]`;
          if (!isPlainObject(scenario)) {
            errors.push(`${sp} 必须是对象`);
            continue;
          }
          if (!isSafeIdSegment(scenario.id)) {
            errors.push(`${sp}.id 必须是非空小写安全标识`);
          } else if (scenIds.has(scenario.id)) {
            errors.push(`${sp}.id 重复：${scenario.id}`);
          } else {
            scenIds.add(scenario.id);
          }
          if (scenario.fixtureDir !== undefined && isAbsolutePathLike(scenario.fixtureDir)) {
            errors.push(`${sp}.fixtureDir 禁止使用绝对路径`);
          }
          if (scenario.entry !== undefined && isAbsolutePathLike(scenario.entry)) {
            errors.push(`${sp}.entry 禁止使用绝对路径`);
          }
          if (!Array.isArray(scenario.goals) || scenario.goals.length === 0) {
            errors.push(`${sp}.goals 必须是非空数组`);
          } else {
            const goalIds = new Set();
            for (let k = 0; k < scenario.goals.length; k += 1) {
              const goal = scenario.goals[k];
              if (!isPlainObject(goal) || !isSafeIdSegment(goal.id) || !isNonEmptyString(goal.text)) {
                errors.push(`${sp}.goals[${k}] 必须包含合法 id 与非空 text`);
              } else if (goalIds.has(goal.id)) {
                errors.push(`${sp}.goals[${k}].id 重复：${goal.id}`);
              } else {
                goalIds.add(goal.id);
              }
            }
          }
        }
      }
    }
  }

  if (config.webUsabilityGate !== undefined) {
    const gate = config.webUsabilityGate;
    if (!isPlainObject(gate)) {
      errors.push('webUsabilityGate 必须是对象');
    } else {
      if (!WEB_USABILITY_GATE_MODES.includes(gate.mode)) {
        errors.push(`webUsabilityGate.mode 必须是 ${WEB_USABILITY_GATE_MODES.join(' / ')} 之一`);
      }
      if (!Array.isArray(gate.stages)) {
        errors.push('webUsabilityGate.stages 必须是数组');
      } else if (gate.mode !== 'off' && gate.stages.length === 0) {
        errors.push('webUsabilityGate.mode 非 off 时 stages 必须是非空数组');
      } else {
        const seen = new Set();
        for (const stg of gate.stages) {
          if (!SUPPORTED_WEB_USABILITY_STAGES.includes(stg)) {
            errors.push(
              `webUsabilityGate.stages 包含未知阶段 ID：${JSON.stringify(stg)}（仅允许：${SUPPORTED_WEB_USABILITY_STAGES.join(', ')}）`,
            );
          } else if (seen.has(stg)) {
            errors.push(`webUsabilityGate.stages 包含重复阶段 ID：${stg}`);
          } else {
            seen.add(stg);
          }
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

function loadPersonaTextFromUsabilityAssets({ goalText, scenario, blindwalkBin = null, env = process.env }) {
  const resolved = resolveBlindwalkBin({ blindwalkBin, env });
  if (!resolved.ok || !resolved.packageRoot) return null;
  const tplPath = path.join(resolved.packageRoot, 'assets', 'persona-template.md');
  if (!existsSync(tplPath)) return null;
  try {
    const template = readFileSync(tplPath, 'utf8');
    const materials = Array.isArray(scenario?.assets) && scenario.assets.length > 0
      ? `系统已为你准备脱敏样例材料（共 ${scenario.assets.length} 份）`
      : '无额外前置附件，直接从当前页面开展工作';
    return template
      .replace('{{goalText}}', String(goalText || '').trim())
      .replace('{{availableMaterials}}', materials);
  } catch {
    return null;
  }
}

/**
 * 基于内容摘要（generatorGlobs 命中源码 + 目标声明块 + 冻结旅程 + 身份卡）计算 inputsDigest（绝不使用 mtime）。
 * 当已安装的 blindwalk-run 资产目录可达时，结果与 blindwalk-run 写入 receipt.json 的 inputsDigest 逐字节一致。
 */
export function computeCurrentInputsDigest({
  projectRoot,
  targetConfig,
  journeyObject,
  scenario = null,
  goal = null,
  personaText = null,
  blindwalkBin = null,
  env = process.env,
}) {
  const globs = Array.isArray(targetConfig?.generatorGlobs) ? targetConfig.generatorGlobs : [];
  const allFiles = globs.length > 0 ? listFilesRecursive(projectRoot) : [];
  const matched = allFiles
    .filter(file => globs.some(pattern => matchGlob(pattern, file.rel)))
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  const resolvedPersona = typeof personaText === 'string'
    ? personaText
    : loadPersonaTextFromUsabilityAssets({ goalText: goal?.text || '', scenario, blindwalkBin, env });

  const hash = createHash('sha256');
  hash.update('generatorGlobs:\n');
  for (const file of matched) {
    hash.update(`${file.rel}:${hashFileHex(file.abs)}\n`);
  }
  hash.update('targetConfig:\n');
  hash.update(canonicalJson(targetConfig));
  hash.update('\njourney:\n');
  hash.update(canonicalJson(journeyObject));
  hash.update('\npersona:\n');
  hash.update(String(resolvedPersona ?? ''));
  return {
    digest: `sha256:${hash.digest('hex')}`,
    matchedFilesCount: matched.length,
    exactParityWithBlindwalkRun: resolvedPersona !== null,
  };
}

function isReceiptEligibleForRequiredP0(receipt) {
  if (!receipt || typeof receipt !== 'object') return false;
  if (receipt.hostName === 'mock') return false;
  if (receipt.isolationLevel !== 'L-C') return false;
  if (receipt.fsIsolation !== 'attachment-only' && receipt.fsIsolation !== 'read-restricted') return false;
  if (!Array.isArray(receipt.walkerLaunchArgsSummary) || receipt.walkerLaunchArgsSummary.length === 0) {
    return false;
  }
  const completedHops = Number.isInteger(receipt.blindwalkSummary?.completedHops)
    ? receipt.blindwalkSummary.completedHops
    : 0;
  if (completedHops > 0 && receipt.walkerLaunchArgsSummary.length < completedHops) {
    return false;
  }
  return receipt.walkerLaunchArgsSummary.every(s => typeof s === 'string' && s.trim().length > 0);
}

/**
 * 与 V2.2 第 2.5 节判定表一致的纯函数阶段决策评估（支持按当前项目 effectiveGateMode 复核）。
 */
export function evaluateWebUsabilityReceiptDecision({
  receipt,
  receiptSha256 = null,
  dispositionsDoc = null,
  effectiveGateMode = null,
}) {
  if (!isPlainObject(receipt)) {
    return {
      ok: false,
      blocked: true,
      stageDecision: 'BLOCKED',
      gateMode: effectiveGateMode || 'required-p0',
      gateOutcome: null,
      sftMapping: null,
      displayBanner: null,
      unresolvedP0Ids: [],
      reason: '收据格式无效',
    };
  }

  let validDispositions = null;
  if (dispositionsDoc !== null && dispositionsDoc !== undefined) {
    const dispErrors = [];
    if (!isPlainObject(dispositionsDoc)) {
      dispErrors.push('p0-dispositions.json 必须是 JSON 对象');
    } else {
      if (dispositionsDoc.schemaVersion !== '1.0') {
        dispErrors.push('p0-dispositions.json 的 schemaVersion 必须为 "1.0"');
      }
      if (receiptSha256 && dispositionsDoc.receiptSha256 !== receiptSha256) {
        dispErrors.push('p0-dispositions.json 的 receiptSha256 与不可变 receipt.json 不一致');
      }
      if (!Array.isArray(dispositionsDoc.dispositions)) {
        dispErrors.push('p0-dispositions.json.dispositions 必须是数组');
      } else {
        for (let i = 0; i < dispositionsDoc.dispositions.length; i += 1) {
          const item = dispositionsDoc.dispositions[i];
          if (!isPlainObject(item)) {
            dispErrors.push(`dispositions[${i}] 必须是对象`);
            continue;
          }
          if (!isNonEmptyString(item.findingId)) dispErrors.push(`dispositions[${i}].findingId 必填`);
          if (!WEB_USABILITY_DISPOSITION_STATUSES.includes(item.status)) {
            dispErrors.push(`dispositions[${i}].status 非法`);
          }
          if (!isNonEmptyString(item.reason)) dispErrors.push(`dispositions[${i}].reason 必填`);
          if (!isNonEmptyString(item.approver)) dispErrors.push(`dispositions[${i}].approver 必填`);
          if (typeof item.approverIsAuthor !== 'boolean') {
            dispErrors.push(`dispositions[${i}].approverIsAuthor 必须是布尔值`);
          }
        }
      }
      if (dispositionsDoc.skip !== undefined && dispositionsDoc.skip !== null) {
        if (!isPlainObject(dispositionsDoc.skip)) {
          dispErrors.push('p0-dispositions.json.skip 必须是对象或 null');
        } else {
          if (!isNonEmptyString(dispositionsDoc.skip.reason)) dispErrors.push('skip.reason 必填');
          if (!isNonEmptyString(dispositionsDoc.skip.approver)) dispErrors.push('skip.approver 必填');
          if (typeof dispositionsDoc.skip.approverIsAuthor !== 'boolean') {
            dispErrors.push('skip.approverIsAuthor 必须是布尔值');
          }
        }
      }
    }
    if (dispErrors.length > 0) {
      return {
        ok: false,
        blocked: true,
        stageDecision: 'BLOCKED',
        gateMode: effectiveGateMode || receipt.gateMode || 'required-p0',
        gateOutcome: receipt.gateOutcome || null,
        sftMapping: null,
        displayBanner: null,
        unresolvedP0Ids: [],
        reason: `p0-dispositions.json 校验失败（判定失效）：${dispErrors.join('；')}`,
      };
    }
    validDispositions = dispositionsDoc;
  }

  const gateMode = effectiveGateMode || receipt.gateMode || 'advisory';
  const gateOutcome = receipt.gateOutcome || 'ENV_NOT_RUN';

  if (gateMode === 'off') {
    return {
      ok: true,
      blocked: false,
      stageDecision: 'ALLOW_OFF',
      gateMode,
      gateOutcome,
      sftMapping: null,
      displayBanner: null,
      unresolvedP0Ids: [],
      reason: 'gateMode 为 off，Web 体验门禁已关闭',
    };
  }
  if (gateMode === 'advisory') {
    return {
      ok: true,
      blocked: false,
      stageDecision: 'ALLOW_ADVISORY',
      gateMode,
      gateOutcome,
      sftMapping: null,
      displayBanner: null,
      unresolvedP0Ids: [],
      reason: 'advisory 模式仅记录参考建议，不阻断阶段推进',
    };
  }

  // required-p0 严格判定表
  if (gateOutcome === 'PASS') {
    if (!isReceiptEligibleForRequiredP0(receipt)) {
      return {
        ok: false,
        blocked: true,
        stageDecision: 'BLOCKED',
        gateMode,
        gateOutcome,
        sftMapping: null,
        displayBanner: null,
        unresolvedP0Ids: [],
        reason: '收据不满足 L-C + attachment-only/read-restricted + 非空启动参数摘要要求，禁止放行',
      };
    }
    return {
      ok: true,
      blocked: false,
      stageDecision: 'ALLOW',
      gateMode,
      gateOutcome,
      sftMapping: null,
      displayBanner: null,
      unresolvedP0Ids: [],
      reason: '盲测走查通过，满足 required-p0 放行条件',
    };
  }

  if (gateOutcome === 'BLOCKED_P0_UNRESOLVED') {
    if (!isReceiptEligibleForRequiredP0(receipt)) {
      return {
        ok: false,
        blocked: true,
        stageDecision: 'BLOCKED',
        gateMode,
        gateOutcome,
        sftMapping: null,
        displayBanner: null,
        unresolvedP0Ids: [],
        reason: '收据隔离等级不足，禁止经豁免绕过 required-p0 卡点',
      };
    }
    const p0Findings = (receipt.blindwalkSummary?.findings || []).filter(f => f && f.severity === 'P0');
    const dispositions = Array.isArray(validDispositions?.dispositions) ? validDispositions.dispositions : [];

    // 任一条 P0 存在 fixed-pending-rerun 均必须阻断，绝不可不重跑放行
    if (dispositions.some(d => d?.status === 'fixed-pending-rerun')) {
      return {
        ok: false,
        blocked: true,
        stageDecision: 'BLOCKED',
        gateMode,
        gateOutcome,
        sftMapping: null,
        displayBanner: null,
        unresolvedP0Ids: p0Findings.map(f => f.id),
        reason: '存在标记为 fixed-pending-rerun 的 P0 缺陷，必须修改并重新运行盲测生成新收据后再判定',
      };
    }

    if (p0Findings.length > 0 && p0Findings.length === Number(receipt.blindwalkSummary?.p0Count)) {
      const waivedIds = new Set(
        dispositions.filter(d => d?.status === 'false-positive-waived').map(d => d.findingId),
      );
      const unresolved = p0Findings.filter(f => !waivedIds.has(f.id));
      if (unresolved.length === 0) {
        return {
          ok: true,
          blocked: false,
          stageDecision: 'PASS_WITH_WAIVER',
          gateMode,
          gateOutcome,
          sftMapping: null,
          displayBanner: null,
          unresolvedP0Ids: [],
          reason: '全部 P0 均已按误报豁免（false-positive-waived），按 PASS_WITH_WAIVER 放行',
        };
      }
      return {
        ok: false,
        blocked: true,
        stageDecision: 'BLOCKED',
        gateMode,
        gateOutcome,
        sftMapping: null,
        displayBanner: null,
        unresolvedP0Ids: unresolved.map(f => f.id),
        reason: `仍有 ${unresolved.length} 项未处置 P0 体验缺陷：${unresolved.map(f => f.id).join(', ')}`,
      };
    }

    return {
      ok: false,
      blocked: true,
      stageDecision: 'BLOCKED',
      gateMode,
      gateOutcome,
      sftMapping: null,
      displayBanner: null,
      unresolvedP0Ids: [],
      reason: 'BLOCKED_P0_UNRESOLVED 收据 P0 缺陷清单不完整，默认阻断',
    };
  }

  if (gateOutcome === 'ENV_NOT_RUN' || gateOutcome === 'ENV_BLOCKED') {
    if (validDispositions?.skip) {
      return {
        ok: true,
        blocked: false,
        stageDecision: 'SKIPPED_NOT_EVALUATED',
        gateMode,
        gateOutcome,
        sftMapping: 'explicitly_skipped',
        displayBanner: '未评估放行',
        skip: validDispositions.skip,
        unresolvedP0Ids: [],
        reason: `已登记环境受阻跳过（${gateOutcome}），按 SKIPPED_NOT_EVALUATED（未评估放行）放行`,
      };
    }
    return {
      ok: false,
      blocked: true,
      stageDecision: 'BLOCKED',
      gateMode,
      gateOutcome,
      sftMapping: null,
      displayBanner: null,
      unresolvedP0Ids: [],
      reason: `运行状态为 ${gateOutcome}，在 required-p0 模式下阻断；如需放行须显式登记环境跳过`,
    };
  }

  return {
    ok: false,
    blocked: true,
    stageDecision: 'BLOCKED',
    gateMode,
    gateOutcome,
    sftMapping: null,
    displayBanner: null,
    unresolvedP0Ids: [],
    reason: gateOutcome === 'ADVISORY_ONLY'
      ? '当前收据仅为 ADVISORY_ONLY（隔离不足或 Mock 宿主），在 required-p0 模式下阻断'
      : '确定性采集或页面校验失败（BLOCKED_DETERMINISTIC），在 required-p0 模式下阻断',
  };
}
