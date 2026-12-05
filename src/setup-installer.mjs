// @requirement REQ-STUDIO-007
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU022
// @scenario S-015
// @scenario S-027

import { createHash } from 'node:crypto';
import { execFile as execFileCb } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, delimiter, join, relative, resolve, sep } from 'node:path';
import { REQUIRED_WORKFLOW_PLUGINS } from './setup-advisor.mjs';
import { assertSafePathWithinBase } from './runtime-store.mjs';
import { maskSensitiveLiterals } from './sheet-guard.mjs';
import { parseUstarTarGz } from './ui-packs-manager.mjs';

const PLAN_TTL_MS = 10 * 60 * 1000;
const MAX_ISSUED_PLANS = 32;
const DEFAULT_STEP_TIMEOUT_MS = 180_000;
const MAX_ARCHIVE_BYTES = 25 * 1024 * 1024;
const DANGEROUS_ENV_KEYS = [
  'NODE_OPTIONS',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'LD_AUDIT',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'DYLD_FRAMEWORK_PATH',
  'DYLD_FALLBACK_LIBRARY_PATH',
  'BASH_ENV',
  'ENV',
  'CDPATH',
  'PROMPT_COMMAND',
  'PYTHONPATH',
  'PERL5OPT',
  'RUBYOPT',
];
const SENSITIVE_INSTALL_ENV_KEY_RE = /(?:^|_)(?:API_KEY|SECRET|SECRET_KEY|ACCESS_KEY|PRIVATE_KEY|PASSWORD|PASSWD|CREDENTIAL)$/i;

const WHITELISTED_CLI_ITEMS = Object.freeze({
  'cli:claude-code': Object.freeze({
    itemId: 'cli:claude-code',
    kind: 'cli',
    hostId: 'claude-code',
    displayName: 'Claude Code 智能体引擎',
    npmPackage: '@anthropic-ai/claude-code',
    targetSummary: '本机全局命令目录（无权限时自动回退至 ~/.local）',
    postInstallNote: '安装完成后请运行一次 claude 完成账号登录授权，再点「重新检测」。',
  }),
  'cli:codex': Object.freeze({
    itemId: 'cli:codex',
    kind: 'cli',
    hostId: 'codex',
    displayName: 'OpenAI Codex 智能体引擎',
    npmPackage: '@openai/codex',
    targetSummary: '本机全局命令目录（无权限时自动回退至 ~/.local）',
    postInstallNote: '安装完成后请运行一次 codex login 完成账号登录授权，再点「重新检测」。',
  }),
});

export function listWhitelistedInstallItems() {
  const map = new Map();
  for (const [k, v] of Object.entries(WHITELISTED_CLI_ITEMS)) {
    map.set(k, v);
  }
  for (const p of REQUIRED_WORKFLOW_PLUGINS) {
    if (p.companionCli) {
      const compId = `companion:${p.companionCli.bin}`;
      map.set(compId, Object.freeze({
        itemId: compId,
        kind: 'companion',
        bin: p.companionCli.bin,
        npmPackage: p.companionCli.npmPackage,
        displayName: p.companionCli.displayName,
        tier: p.tier,
        targetSummary: '本机全局命令目录（无权限时自动回退至 ~/.local）',
      }));
    }
    const plugId = `plugin:${p.pluginId}`;
    map.set(plugId, Object.freeze({
      itemId: plugId,
      kind: 'plugin',
      pluginId: p.pluginId,
      displayName: `工作流扩展：${p.displayName}`,
      tier: p.tier,
      marketplaceName: p.marketplaceName,
      marketplaceSource: p.marketplaceSource,
      pluginSelector: p.pluginSelector,
      githubArchiveUrl: p.githubArchiveUrl,
      archiveSubdir: p.archiveSubdir,
      skillSignatures: p.skillSignatures,
      hasKimiPlugin: p.hasKimiPlugin,
    }));
  }
  return map;
}

const WHITELIST_MAP = listWhitelistedInstallItems();

export function buildSanitizedInstallEnv({ baseEnv = process.env, homeDir = homedir(), extraEnv = {} } = {}) {
  const clean = {};
  for (const [k, v] of Object.entries(baseEnv || {})) {
    if (v === undefined || v === null) continue;
    if (DANGEROUS_ENV_KEYS.includes(k) || SENSITIVE_INSTALL_ENV_KEY_RE.test(k)) continue;
    clean[k] = String(v);
  }
  const safeHome = resolve(String(homeDir || homedir()));
  clean.HOME = safeHome;
  const nodeBinDir = dirname(process.execPath);
  const pathParts = [
    nodeBinDir,
    ...(process.platform === 'win32' ? [join(safeHome, '.local')] : []),
    join(safeHome, '.local', 'bin'),
    join(safeHome, '.npm-global', 'bin'),
    ...String(clean.PATH || '').split(delimiter).filter(Boolean),
  ];
  clean.PATH = [...new Set(pathParts)].join(delimiter);
  for (const [k, v] of Object.entries(extraEnv || {})) {
    if (DANGEROUS_ENV_KEYS.includes(k)) continue;
    clean[k] = String(v);
  }
  return clean;
}

function classifyInstallError(err) {
  const msg = String(err?.stderr || err?.message || err || '');
  if (/EACCES|EPERM|EROFS|permission denied/i.test(msg)) return 'permission_denied';
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|fetch failed|network|Unable to access/i.test(msg)) {
    return 'network_unreachable';
  }
  if (/node-gyp|gyp ERR|native|prebuild/i.test(msg)) return 'native_build_failed';
  if (/not logged in|authenticate|unauthorized|login required/i.test(msg)) return 'host_auth_required';
  if (/ABORT_ERR|aborted|canceled/i.test(msg)) return 'canceled';
  return 'install_failed';
}

function resolveHostPluginTargetDir(hostId, homeDir, env = process.env) {
  const safeHome = resolve(String(homeDir || homedir()));
  if (hostId === 'claude-code') {
    return env?.CLAUDE_CONFIG_DIR ? resolve(env.CLAUDE_CONFIG_DIR) : join(safeHome, '.claude');
  }
  if (hostId === 'codex') {
    return env?.CODEX_HOME ? resolve(env.CODEX_HOME) : join(safeHome, '.codex');
  }
  if (hostId === 'kimi-code') {
    if (env?.KIMI_CODE_HOME) return resolve(env.KIMI_CODE_HOME);
    if (env?.KIMI_HOME) return resolve(env.KIMI_HOME);
    return join(safeHome, '.kimi-code');
  }
  if (hostId === 'deepseek-harness') {
    return env?.DSH_HOME ? resolve(env.DSH_HOME) : join(safeHome, '.dsh');
  }
  return safeHome;
}

/**
 * 只读预览受控一键安装计划：绑定 rootDigest、白名单固定来源与 10 分钟 TTL。
 */
export function buildSetupInstallPlan({
  hostId = null,
  pluginClosure = null,
  rootDigest = '',
  includeRecommended = false,
  selectedCliId = 'claude-code',
  nowMs = Date.now(),
} = {}) {
  const items = [];
  const effectiveHostId = hostId || pluginClosure?.hostId || null;

  if (!effectiveHostId) {
    const cliKey = selectedCliId === 'codex' ? 'cli:codex' : 'cli:claude-code';
    const cliSpec = WHITELIST_MAP.get(cliKey);
    if (cliSpec) {
      items.push({
        itemId: cliSpec.itemId,
        kind: cliSpec.kind,
        displayName: cliSpec.displayName,
        tier: 'required',
        sourceLabel: `官方 npm 包 ${cliSpec.npmPackage}`,
        targetSummary: cliSpec.targetSummary,
        postInstallNote: cliSpec.postInstallNote,
      });
    }
  } else {
    const companions = Array.isArray(pluginClosure?.companionClis) ? pluginClosure.companionClis : [];
    for (const c of companions) {
      if (c.available) continue;
      if (c.tier !== 'required' && !includeRecommended) continue;
      const spec = WHITELIST_MAP.get(`companion:${c.bin}`);
      if (!spec) continue;
      items.push({
        itemId: spec.itemId,
        kind: spec.kind,
        displayName: spec.displayName,
        tier: spec.tier,
        sourceLabel: `官方 npm 包 ${spec.npmPackage}`,
        targetSummary: spec.targetSummary,
      });
    }
    const plugins = Array.isArray(pluginClosure?.plugins) ? pluginClosure.plugins : [];
    for (const p of plugins) {
      if (p.ok) continue;
      if (p.tier !== 'required' && !includeRecommended) continue;
      const spec = WHITELIST_MAP.get(`plugin:${p.pluginId}`);
      if (!spec) continue;
      const targetSummary = effectiveHostId === 'claude-code'
        ? 'Claude Code 官方插件目录（~/.claude/plugins）'
        : effectiveHostId === 'codex'
          ? 'Codex 官方插件目录（~/.codex/plugins）'
          : effectiveHostId === 'kimi-code'
            ? 'Kimi Code 扩展与技能目录（~/.kimi-code）'
            : 'DeepSeek Harness 扩展与技能目录（~/.dsh）';
      items.push({
        itemId: spec.itemId,
        kind: spec.kind,
        displayName: spec.displayName,
        tier: spec.tier,
        sourceLabel: effectiveHostId === 'claude-code' || effectiveHostId === 'codex'
          ? `官方插件源 ${spec.marketplaceName}`
          : `官方完整插件归档 ${spec.pluginId}`,
        targetSummary,
      });
    }
  }

  const expiresAt = new Date(nowMs + PLAN_TTL_MS).toISOString();
  const digestSeed = JSON.stringify({
    v: 1,
    rootDigest: String(rootDigest || ''),
    hostId: effectiveHostId,
    items: items.map(it => ({ itemId: it.itemId, sourceLabel: it.sourceLabel })),
    expiresAt,
  });
  const planDigest = createHash('sha256').update(digestSeed, 'utf8').digest('hex');

  return {
    ok: true,
    planDigest,
    rootDigest: String(rootDigest || ''),
    hostId: effectiveHostId,
    expiresAt,
    networkRequired: items.length > 0,
    items,
    summary: items.length > 0
      ? `将联网安装 ${items.length} 项固定白名单官方组件，不会修改当前业务仓库源码。`
      : '当前必需组件已全部就绪，无需额外安装。',
    manualFallbackSteps: Array.isArray(pluginClosure?.manualFallbackSteps) ? pluginClosure.manualFallbackSteps : [],
  };
}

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

async function defaultFetchArchiveBuffer(url, { signal, timeoutMs = DEFAULT_STEP_TIMEOUT_MS } = {}) {
  const timeoutSignal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(timeoutMs)
    : undefined;
  const combinedSignal = (signal && timeoutSignal && typeof AbortSignal.any === 'function')
    ? AbortSignal.any([signal, timeoutSignal])
    : (signal || timeoutSignal);
  const res = await fetch(url, { signal: combinedSignal, redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`下载官方插件归档失败（HTTP ${res.status}）`);
  }
  if (!res.body) {
    throw new Error('下载官方插件归档失败：响应体为空。');
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_ARCHIVE_BYTES) {
      throw new Error('官方插件归档超出大小上限（25 MiB），已中止提取。');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function assertNoSymlinkAncestors(baseDir, relSegments) {
  let cur = resolve(baseDir);
  for (const seg of relSegments) {
    cur = join(cur, seg);
    try {
      const st = await lstat(cur);
      if (st.isSymbolicLink()) {
        throw new Error(`拒绝写入符号链接目标目录：${seg}`);
      }
    } catch (err) {
      if (err && err.code === 'ENOENT') continue;
      throw err;
    }
  }
}

/**
 * 使用既有 parseUstarTarGz 安全提取完整官方插件归档至 <hostHome>/plugins/managed/<pluginId>
 * 并为技能目录建立安全挂载（保留完整插件目录，不断裂 SKILL.md -> ../scripts/ 相对引用）。
 */
export async function extractFullPluginArchiveSafely({
  tgzBuffer,
  pluginSpec,
  hostHomeDir,
}) {
  const parsed = parseUstarTarGz(tgzBuffer);
  const managedBase = join(hostHomeDir, 'plugins', 'managed');
  const skillsBase = join(hostHomeDir, 'skills');
  await assertNoSymlinkAncestors(hostHomeDir, ['plugins', 'managed']);
  await assertNoSymlinkAncestors(hostHomeDir, ['skills']);
  await mkdir(managedBase, { recursive: true });
  await mkdir(skillsBase, { recursive: true });
  await assertSafePathWithinBase(hostHomeDir, managedBase);
  await assertSafePathWithinBase(hostHomeDir, skillsBase);

  const stageDir = await mkdtemp(join(managedBase, `.stage-${pluginSpec.pluginId}-`));
  const finalDir = join(managedBase, pluginSpec.pluginId);
  await assertSafePathWithinBase(managedBase, finalDir);
  let backupDir = null;

  try {
    // 识别顶层归档目录前缀（如 repo-main/）及可选 archiveSubdir
    const allFileKeys = [...parsed.files.keys()];
    if (allFileKeys.length === 0) {
      throw new Error('归档内无有效文件。');
    }
    const firstSegs = new Set(allFileKeys.map(k => k.split('/')[0]));
    const stripRoot = firstSegs.size === 1 ? `${[...firstSegs][0]}/` : '';
    const subPrefix = pluginSpec.archiveSubdir && pluginSpec.archiveSubdir !== '.'
      ? `${pluginSpec.archiveSubdir.replace(/^\/+|\/+$/g, '')}/`
      : '';

    let extractedCount = 0;
    for (const [rawRel, contentBuf] of parsed.files.entries()) {
      let rel = stripRoot && rawRel.startsWith(stripRoot) ? rawRel.slice(stripRoot.length) : rawRel;
      if (subPrefix) {
        if (!rel.startsWith(subPrefix)) continue;
        rel = rel.slice(subPrefix.length);
      }
      if (!rel || rel.endsWith('/')) continue;
      const destFile = resolve(stageDir, rel);
      await assertSafePathWithinBase(stageDir, destFile);
      await mkdir(dirname(destFile), { recursive: true });
      await writeFile(destFile, contentBuf);
      extractedCount += 1;
    }

    if (extractedCount === 0) {
      throw new Error(`归档中未找到插件子目录 ${pluginSpec.archiveSubdir}。`);
    }

    // 原子备份替换：先移走旧目录至临时备份，再移入新目录，失败时无损回滚
    try {
      await lstat(finalDir);
      backupDir = `${finalDir}.bak-${Date.now()}`;
      await rename(finalDir, backupDir);
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err;
    }
    try {
      await rename(stageDir, finalDir);
    } catch (swapErr) {
      if (backupDir) {
        await rename(backupDir, finalDir).catch(() => {});
        backupDir = null;
      }
      throw swapErr;
    }

    // 挂载完整插件包内所有包含 SKILL.md 的技能子目录（保留 ../scripts/ 相对引用；win32 使用 junction 免管理员权限）
    const mountedSkills = [];
    const mountedSet = new Set();
    const symlinkType = process.platform === 'win32' ? 'junction' : 'dir';
    for (const rootFolder of ['skills', 'skills-src']) {
      const containerDir = join(finalDir, rootFolder);
      let entries = [];
      try {
        entries = await readdir(containerDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        if (!ent.isDirectory() || ent.name.startsWith('.') || mountedSet.has(ent.name)) continue;
        const skillDir = join(containerDir, ent.name);
        try {
          const st = await lstat(join(skillDir, 'SKILL.md'));
          if (!st.isFile()) continue;
        } catch {
          continue;
        }
        const linkPath = join(skillsBase, ent.name);
        await assertSafePathWithinBase(skillsBase, linkPath);
        await rm(linkPath, { recursive: true, force: true });
        await symlink(skillDir, linkPath, symlinkType);
        mountedSet.add(ent.name);
        mountedSkills.push(ent.name);
      }
    }

    if (backupDir) {
      await rm(backupDir, { recursive: true, force: true }).catch(() => {});
      backupDir = null;
    }

    return { ok: true, extractedCount, mountedSkills };
  } catch (err) {
    if (backupDir) {
      await rm(finalDir, { recursive: true, force: true }).catch(() => {});
      await rename(backupDir, finalDir).catch(() => {});
    }
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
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

  async function installSingleNpmPackage(npmPackage, { env, homeDir, signal }) {
    const trackSpawn = child => {
      activeChildren.add(child);
      child.once('close', () => activeChildren.delete(child));
    };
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

  async function executeItem(spec, { hostId, homeDir, baseEnv, signal }) {
    const env = buildSanitizedInstallEnv({ baseEnv, homeDir });
    const trackSpawn = child => {
      activeChildren.add(child);
      child.once('close', () => activeChildren.delete(child));
    };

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
