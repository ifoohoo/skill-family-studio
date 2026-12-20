// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// Stage 5 release-skill 全链路受控编排适配器（setup / prepare / approve / publish / reconcile / verify / finish，零复制发布算法）。

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { defaultWriteLeaseManager } from '../execution-txn-manager/write-lease.mjs';
import { buildAugmentedToolEnv, locateStudioTool } from '../guided-workbench/tool-locator.mjs';
import { sanitizePublicText } from '../markdown-render.mjs';

const execFileAsync = promisify(execFile);
const VALID_STEPS = new Set(['status', 'setup', 'prepare', 'approve', 'publish', 'reconcile', 'verify', 'finish']);
const VALID_WORKFLOWS = new Set(['default', 'docs', 'config', 'marketplace']);

function makeReleaseErr(statusCode, code, message, extra = {}) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function tryParseJson(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    const lastBrace = s.lastIndexOf('{');
    if (lastBrace >= 0) {
      try {
        return JSON.parse(s.slice(lastBrace));
      } catch {}
    }
    return null;
  }
}

export async function runReleaseSkillWorkflowStep({
  repoReal,
  step = 'status',
  workflow = 'default',
  planDigest = null,
  setupDigest = null,
  confirmVersion = null,
  otpCode = null,
  hitlConfirmed = false,
  execRunner = null,
  env = process.env,
} = {}) {
  const cleanStep = String(step || 'status').trim().toLowerCase();
  if (!VALID_STEPS.has(cleanStep)) {
    throw makeReleaseErr(400, 'INVALID_RELEASE_STEP', `不支持的发布步骤："${cleanStep}"。`);
  }
  const cleanWorkflow = VALID_WORKFLOWS.has(String(workflow || 'default')) ? String(workflow) : 'default';
  const absRepo = resolve(String(repoReal || '.'));
  const hasReleaseConfig = existsSync(join(absRepo, '.release-skill')) || existsSync(join(absRepo, 'release.config.json'));

  const located = execRunner
    ? { found: true, command: 'release-skill', argsPrefix: [] }
    : locateStudioTool('release-skill', { repoReal: absRepo, env });

  if (cleanStep === 'status') {
    return {
      ok: true,
      step: 'status',
      hasReleaseConfig,
      toolAvailable: located.found,
      toolSource: located.source || 'injected',
      nextSuggestedStep: !hasReleaseConfig ? 'setup' : 'prepare',
    };
  }

  if (!located.found) {
    throw makeReleaseErr(500, 'RELEASE_SKILL_NOT_FOUND', '未在项目依赖、PATH 或多宿主插件目录中找到 release-skill CLI。');
  }

  // 不可逆与写入步骤的人工确认强校验
  if (['approve', 'publish', 'reconcile', 'finish'].includes(cleanStep) && hitlConfirmed !== true) {
    throw makeReleaseErr(400, 'HITL_CONFIRMATION_REQUIRED', `执行 release-skill ${cleanStep} 必须经人工显式确认（hitlConfirmed: true）。`);
  }
  if (cleanStep === 'approve' && (!planDigest || !/^[0-9a-f]{16,64}$/i.test(String(planDigest).trim()))) {
    throw makeReleaseErr(400, 'PLAN_DIGEST_REQUIRED', '批准发布计划必须提供精确的冻结计划摘要 planDigest。');
  }
  if (cleanStep === 'publish' && (!confirmVersion || !String(confirmVersion).trim())) {
    throw makeReleaseErr(400, 'CONFIRM_VERSION_REQUIRED', '执行正式发布必须核对并输入目标版本号 confirmVersion。');
  }

  const args = [];
  if (cleanStep === 'setup') {
    args.push('setup', '--root', absRepo, '--json');
    if (hitlConfirmed === true && setupDigest) {
      args.push('--write', '--confirm-setup', String(setupDigest).trim());
    }
  } else if (cleanStep === 'prepare') {
    args.push('prepare', '--root', absRepo, '--json');
    if (cleanWorkflow !== 'default') args.push('--workflow', cleanWorkflow);
  } else if (cleanStep === 'approve') {
    args.push('approve', '--root', absRepo, '--plan-digest', String(planDigest).trim(), '--json');
  } else if (cleanStep === 'publish') {
    args.push('publish', '--root', absRepo, '--json');
    if (otpCode && /^\d{6,8}$/.test(String(otpCode).trim())) {
      args.push('--otp', String(otpCode).trim());
    }
  } else if (cleanStep === 'reconcile') {
    args.push('reconcile', '--root', absRepo, '--json');
  } else if (cleanStep === 'verify') {
    args.push('verify', '--root', absRepo, '--json');
  } else if (cleanStep === 'finish') {
    args.push('finish', '--root', absRepo, '--json');
  }

  const needsRemoteCreds = ['publish', 'reconcile', 'verify', 'finish'].includes(cleanStep);
  const runCore = async () => {
    let exitCode = 0;
    let stdout = '';
    let stderr = '';
    if (typeof execRunner === 'function') {
      const r = await execRunner(located.command, [...located.argsPrefix, ...args]);
      exitCode = r?.exitCode ?? 0;
      stdout = String(r?.stdout || '');
      stderr = String(r?.stderr || '');
    } else {
      try {
        const res = await execFileAsync(located.command, [...located.argsPrefix, ...args], {
          cwd: absRepo,
          timeout: needsRemoteCreds ? 180000 : 90000,
          maxBuffer: 2 * 1024 * 1024,
          env: buildAugmentedToolEnv(env, { includeReleaseCreds: needsRemoteCreds, includeProxy: true }),
        });
        stdout = String(res.stdout || '');
        stderr = String(res.stderr || '');
      } catch (err) {
        exitCode = typeof err?.code === 'number' ? err.code : 1;
        stdout = String(err?.stdout || '');
        stderr = String(err?.stderr || err?.message || '');
      }
    }

    const parsed = tryParseJson(stdout);
    const combinedText = `${stdout}\n${stderr}`;
    const isPartial = Boolean(
      parsed?.state === 'PARTIAL'
      || parsed?.status === 'PARTIAL'
      || /\bPARTIAL\b/.test(combinedText),
    );
    const needsOtp = Boolean(/EOTP|one-time pass/i.test(combinedText));

    return {
      ok: exitCode === 0 && !isPartial,
      step: cleanStep,
      workflow: cleanWorkflow,
      exitCode,
      partial: isPartial,
      isPartial,
      reconcileRecommended: isPartial,
      needsOtp,
      data: parsed,
      output: sanitizePublicText(combinedText.trim().slice(0, 4000)),
    };
  };

  const mutatesRepo = ['setup', 'prepare', 'approve', 'publish', 'reconcile', 'finish'].includes(cleanStep);
  return mutatesRepo
    ? await defaultWriteLeaseManager.withWriteLease(absRepo, runCore, { owner: `release-skill:${cleanStep}` })
    : await runCore();
}
