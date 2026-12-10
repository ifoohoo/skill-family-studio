// @requirement REQ-STUDIO-007
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU022
// @scenario S-015
// @scenario S-027
// 受控一键安装状态机控制器、子进程生命周期管理与多宿主安装执行模块。

import { execFile as execFileCb } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import { defaultFetchArchiveBuffer, extractFullPluginArchiveSafely } from './archive-extractor.mjs';
import {
  DEFAULT_STEP_TIMEOUT_MS,
  MAX_ISSUED_PLANS,
  WHITELIST_MAP,
  buildSanitizedInstallEnv,
  classifyInstallError,
  resolveHostPluginTargetDir,
} from './whitelist-and-plan.mjs';

function terminateChildTree(child) {
  if (!child || child.killed) return;
  const pid = child.pid;
  const killGroup = sig => {
    if (process.platform !== 'win32' && Number.isInteger(pid) && pid > 0) {
      try {
        process.kill(-pid, sig);
        return;
      } catch {}
    }
    try { child.kill(sig); } catch {}
  };
  killGroup('SIGTERM');
  const t = setTimeout(() => killGroup('SIGKILL'), 1500);
  if (typeof t.unref === 'function') t.unref();
}

function defaultExecFile(file, args, opts = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = execFileCb(file, args, {
      shell: false,
      detached: process.platform !== 'win32',
      timeout: opts.timeoutMs ?? DEFAULT_STEP_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
      env: opts.env,
      cwd: opts.cwd,
      signal: opts.signal,
    }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = String(stdout || '');
        err.stderr = String(stderr || '');
        rejectPromise(err);
        return;
      }
      resolvePromise({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
    if (typeof opts.onSpawn === 'function') opts.onSpawn(child);
  });
}

function resolveNpmInvocation(args) {
  if (process.platform === 'win32') {
    const nodeDir = dirname(process.execPath);
    const candidates = [
      join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      join(nodeDir, '..', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    ];
    for (const npmCliJs of candidates) {
      if (existsSync(npmCliJs)) {
        return { bin: process.execPath, args: [npmCliJs, ...args] };
      }
    }
    throw new Error('未在当前 Node.js 安装目录找到 npm-cli.js，请改用终端手工安装。');
  }
  return { bin: 'npm', args };
}

function resolveHostCliInvocation(binName, args, { homeDir, env }) {
  if (process.platform !== 'win32') {
    return { bin: binName, args };
  }
  const appData = env?.APPDATA || join(homeDir, 'AppData', 'Roaming');
  const nodeDir = dirname(process.execPath);
  const jsMap = {
    claude: ['@anthropic-ai/claude-code/cli.js'],
    codex: ['@openai/codex/bin/codex.js'],
  };
  const searchRoots = [
    join(homeDir, '.local', 'node_modules'),
    join(appData, 'npm', 'node_modules'),
    join(nodeDir, 'node_modules'),
  ];
  for (const relJs of jsMap[binName] || []) {
    for (const root of searchRoots) {
      const cand = join(root, relJs);
      if (existsSync(cand)) {
        return { bin: process.execPath, args: [cand, ...args] };
      }
    }
  }
  for (const seg of String(env?.PATH || '').split(delimiter)) {
    const clean = seg.trim();
    if (!clean) continue;
    const exeCand = join(clean, `${binName}.exe`);
    if (existsSync(exeCand)) {
      return { bin: exeCand, args };
    }
  }
  return { bin: `${binName}.exe`, args };
}

export function createSetupInstallerController({
  execFileFn = defaultExecFile,
  fetchArchiveFn = defaultFetchArchiveBuffer,
  stepTimeoutMs = DEFAULT_STEP_TIMEOUT_MS,
  onAfterInstall = null,
} = {}) {
  const issuedPlans = new Map();
  let activeRun = null;
  let activeAbort = null;
  const activeChildren = new Set();

  function pruneExpiredPlans() {
    const now = Date.now();
    for (const [digest, plan] of issuedPlans.entries()) {
      if (Date.parse(plan.expiresAt) <= now) issuedPlans.delete(digest);
    }
  }

  function registerPlan(plan) {
    pruneExpiredPlans();
    while (issuedPlans.size >= MAX_ISSUED_PLANS) {
      const oldestKey = issuedPlans.keys().next().value;
      if (!oldestKey) break;
      issuedPlans.delete(oldestKey);
    }
    issuedPlans.set(plan.planDigest, plan);
    return plan;
  }

  function getStatus() {
    if (!activeRun) {
      return {
        ok: true,
        state: 'idle',
        runId: null,
        hostId: null,
        startedAt: null,
        finishedAt: null,
        items: [],
      };
    }
    return {
      ok: true,
      state: activeRun.state,
      runId: activeRun.runId,
      hostId: activeRun.hostId,
      planDigest: activeRun.planDigest,
      startedAt: activeRun.startedAt,
      finishedAt: activeRun.finishedAt,
      items: activeRun.items.map(it => ({ ...it })),
    };
  }

  const trackSpawn = child => {
    activeChildren.add(child);
    child.once('close', () => activeChildren.delete(child));
  };

  async function installSingleNpmPackage(npmPackage, { env, homeDir, signal }) {
    const primary = resolveNpmInvocation(['install', '-g', npmPackage, '--no-audit', '--no-fund']);
    try {
      return await execFileFn(primary.bin, primary.args, {
        env,
        timeoutMs: stepTimeoutMs,
        signal,
        onSpawn: trackSpawn,
      });
    } catch (err) {
      if (classifyInstallError(err) !== 'permission_denied') throw err;
      const userPrefix = join(homeDir, '.local');
      await mkdir(userPrefix, { recursive: true });
      const fallback = resolveNpmInvocation(['install', '-g', '--prefix', userPrefix, npmPackage, '--no-audit', '--no-fund']);
      return await execFileFn(
        fallback.bin,
        fallback.args,
        {
          env,
          timeoutMs: stepTimeoutMs,
          signal,
          onSpawn: trackSpawn,
        },
      );
    }
  }

  async function executeItem(spec, { hostId, homeDir, baseEnv, signal }) {
    const env = buildSanitizedInstallEnv({ baseEnv, homeDir });

    if (spec.kind === 'cli' || spec.kind === 'companion') {
      const res = await installSingleNpmPackage(spec.npmPackage, { env, homeDir, signal });
      return maskSensitiveLiterals((res.stdout || res.stderr || '已安装').trim().slice(-240));
    }

    if (spec.kind === 'plugin') {
      if (hostId === 'claude-code') {
        const claudeEnv = buildSanitizedInstallEnv({
          baseEnv,
          homeDir,
          extraEnv: { CLAUDE_CODE_PLUGIN_PREFER_HTTPS: '1' },
        });
        const mktCall = resolveHostCliInvocation('claude', ['plugin', 'marketplace', 'add', spec.marketplaceSource], { homeDir, env: claudeEnv });
        let mktAlreadyExists = false;
        try {
          await execFileFn(mktCall.bin, mktCall.args, {
            env: claudeEnv,
            timeoutMs: stepTimeoutMs,
            signal,
            onSpawn: trackSpawn,
          });
        } catch (err) {
          const txt = String(err?.stderr || err?.message || '');
          if (!/already|exists/i.test(txt)) throw err;
          mktAlreadyExists = true;
        }
        if (mktAlreadyExists && spec.marketplaceName) {
          const updCall = resolveHostCliInvocation('claude', ['plugin', 'marketplace', 'update', spec.marketplaceName], { homeDir, env: claudeEnv });
          await execFileFn(updCall.bin, updCall.args, {
            env: claudeEnv,
            timeoutMs: stepTimeoutMs,
            signal,
            onSpawn: trackSpawn,
          }).catch(() => {});
        }
        const instCall = resolveHostCliInvocation('claude', ['plugin', 'install', spec.pluginSelector], { homeDir, env: claudeEnv });
        const instRes = await execFileFn(instCall.bin, instCall.args, {
          env: claudeEnv,
          timeoutMs: stepTimeoutMs,
          signal,
          onSpawn: trackSpawn,
        });
        const enCall = resolveHostCliInvocation('claude', ['plugin', 'enable', spec.pluginId], { homeDir, env: claudeEnv });
        await execFileFn(enCall.bin, enCall.args, {
          env: claudeEnv,
          timeoutMs: stepTimeoutMs,
          signal,
          onSpawn: trackSpawn,
        }).catch(() => {});
        return maskSensitiveLiterals((instRes.stdout || '已安装并启用').trim().slice(-240));
      }

      if (hostId === 'codex') {
        const mktCall = resolveHostCliInvocation('codex', ['plugin', 'marketplace', 'add', spec.marketplaceSource], { homeDir, env });
        let mktAlreadyExists = false;
        try {
          await execFileFn(mktCall.bin, mktCall.args, {
            env,
            timeoutMs: stepTimeoutMs,
            signal,
            onSpawn: trackSpawn,
          });
        } catch (err) {
          const txt = String(err?.stderr || err?.message || '');
          if (!/already|exists/i.test(txt)) throw err;
          mktAlreadyExists = true;
        }
        if (mktAlreadyExists && spec.marketplaceName) {
          const updCall = resolveHostCliInvocation('codex', ['plugin', 'marketplace', 'upgrade', spec.marketplaceName], { homeDir, env });
          await execFileFn(updCall.bin, updCall.args, {
            env,
            timeoutMs: stepTimeoutMs,
            signal,
            onSpawn: trackSpawn,
          }).catch(() => {});
        }
        const addCall = resolveHostCliInvocation('codex', ['plugin', 'add', spec.pluginSelector, '--json'], { homeDir, env });
        const addRes = await execFileFn(addCall.bin, addCall.args, {
          env,
          timeoutMs: stepTimeoutMs,
          signal,
          onSpawn: trackSpawn,
        });
        return maskSensitiveLiterals((addRes.stdout || '已安装').trim().slice(-240));
      }

      if (hostId === 'deepseek-harness' || hostId === 'kimi-code') {
        const hostHomeDir = resolveHostPluginTargetDir(hostId, homeDir, env);
        try {
          const st = await lstat(hostHomeDir);
          if (st.isSymbolicLink()) {
            throw new Error('拒绝写入符号链接宿主扩展根目录。');
          }
        } catch (err) {
          if (!err || err.code !== 'ENOENT') throw err;
        }
        await mkdir(hostHomeDir, { recursive: true });
        const tgzBuffer = await fetchArchiveFn(spec.githubArchiveUrl, {
          signal,
          pluginSpec: spec,
          hostId,
        });
        const extracted = await extractFullPluginArchiveSafely({
          tgzBuffer,
          pluginSpec: spec,
          hostHomeDir,
        });
        return `已安全解压 ${extracted.extractedCount} 个文件并挂载 ${extracted.mountedSkills.length} 项技能`;
      }

      throw new Error(`暂不支持针对宿主 ${hostId} 执行自动插件安装。`);
    }

    throw new Error(`未知安装项类型：${spec.kind}`);
  }

  function startInstall({
    planDigest,
    rootDigest,
    itemIds,
    hitlConfirmed,
    homeDir = homedir(),
    baseEnv = process.env,
  } = {}) {
    pruneExpiredPlans();
    if (hitlConfirmed !== true) {
      throw Object.assign(new Error('必须经用户明确点击确认（hitlConfirmed: true）才可执行安装。'), {
        statusCode: 400,
        code: 'HITL_CONFIRMATION_REQUIRED',
      });
    }
    if (activeRun && activeRun.state === 'running') {
      throw Object.assign(new Error('已有安装任务正在执行中，请等待当前任务完成或取消后再试。'), {
        statusCode: 409,
        code: 'INSTALL_IN_PROGRESS',
      });
    }
    const plan = typeof planDigest === 'string' ? issuedPlans.get(planDigest) : null;
    if (!plan) {
      throw Object.assign(new Error('安装计划不存在或已过期，请重新生成预览计划后再确认。'), {
        statusCode: 400,
        code: 'INVALID_OR_EXPIRED_PLAN',
      });
    }
    if (String(rootDigest || '') !== String(plan.rootDigest || '')) {
      throw Object.assign(new Error('安装计划与当前工作区摘要不匹配，已拒绝执行。'), {
        statusCode: 403,
        code: 'PLAN_ROOT_MISMATCH',
      });
    }

    const planAllowedIds = new Set(plan.items.map(it => it.itemId));
    const requestedIds = Array.isArray(itemIds) && itemIds.length > 0
      ? itemIds
      : plan.items.map(it => it.itemId);

    if (requestedIds.length === 0) {
      throw Object.assign(new Error('未选择任何可安装组件。'), {
        statusCode: 400,
        code: 'EMPTY_INSTALL_ITEMS',
      });
    }

    const validatedSpecs = [];
    for (const rawId of requestedIds) {
      if (typeof rawId !== 'string' || !WHITELIST_MAP.has(rawId) || !planAllowedIds.has(rawId)) {
        throw Object.assign(new Error(`组件代号不在当前白名单计划内：${String(rawId)}`), {
          statusCode: 400,
          code: 'INVALID_INSTALL_ITEM',
        });
      }
      validatedSpecs.push(WHITELIST_MAP.get(rawId));
    }

    // 一次性消费计划，防重放
    issuedPlans.delete(planDigest);

    const runId = `setup-inst-${Date.now().toString(36)}`;
    const abortCtrl = new AbortController();
    activeAbort = abortCtrl;
    const runState = {
      runId,
      planDigest,
      hostId: plan.hostId,
      state: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      items: validatedSpecs.map(s => ({
        itemId: s.itemId,
        displayName: s.displayName,
        status: 'pending',
        errorCode: null,
        errorMessage: null,
        logTail: '',
      })),
    };
    activeRun = runState;

    const executionPromise = (async () => {
      let anyFailed = false;
      for (let i = 0; i < validatedSpecs.length; i += 1) {
        const spec = validatedSpecs[i];
        const rec = runState.items[i];
        if (abortCtrl.signal.aborted) {
          rec.status = 'canceled';
          anyFailed = true;
          continue;
        }
        rec.status = 'running';
        try {
          const tail = await executeItem(spec, {
            hostId: plan.hostId,
            homeDir,
            baseEnv,
            signal: abortCtrl.signal,
          });
          rec.status = 'succeeded';
          rec.logTail = tail || '安装完成';
        } catch (err) {
          anyFailed = true;
          const code = classifyInstallError(err);
          rec.status = code === 'canceled' ? 'canceled' : 'failed';
          rec.errorCode = code;
          rec.errorMessage = maskSensitiveLiterals(String(err?.message || '安装失败')).slice(0, 220);
        }
      }
      runState.state = abortCtrl.signal.aborted
        ? 'canceled'
        : (anyFailed ? 'failed' : 'succeeded');
      runState.finishedAt = new Date().toISOString();
      if (activeAbort === abortCtrl) activeAbort = null;
      if (typeof onAfterInstall === 'function') {
        await Promise.resolve(onAfterInstall(runState)).catch(() => {});
      }
    })();

    return {
      ok: true,
      runId,
      state: runState.state,
      items: runState.items.map(it => ({ ...it })),
      done: executionPromise,
    };
  }

  function cancel() {
    if (activeAbort) {
      try { activeAbort.abort(); } catch {}
    }
    for (const child of activeChildren) {
      terminateChildTree(child);
    }
    return getStatus();
  }

  function closeAll() {
    cancel();
    issuedPlans.clear();
  }

  return {
    registerPlan,
    getStatus,
    startInstall,
    cancel,
    closeAll,
  };
}
