// @requirement REQ-STUDIO-019
// @feature STU002
// @feature STU022
// @scenario S-027

import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { writeFileAtomic } from 'skill-family-harness-node';

export const STUDIO_MANAGED_HOOK_ID = 'skill-family-studio-pretooluse-guard';
export const GUARD_REL_PATH = '.agents/hooks/studio-artifact-guard.mjs';
export const HOOKS_JSON_REL_PATH = '.agents/hooks.json';

const LEGACY_PYTHON_GUARD_REL_PATH = '.agents/hooks/guard_studio_artifacts.py';
const MANAGED_HOOK_COMMAND = 'node .agents/hooks/studio-artifact-guard.mjs --root .';
const BUNDLED_GUARD_URL = new URL('./studio-artifact-guard.mjs', import.meta.url);
const BUNDLED_GUARD_COMPANIONS = [
  ['guard-audit-chain.mjs', new URL('./guard-audit-chain.mjs', import.meta.url)],
  ['agents-md-managed-block.mjs', new URL('./agents-md-managed-block.mjs', import.meta.url)],
  ['studio-guard-managed-policy.mjs', new URL('./studio-guard-managed-policy.mjs', import.meta.url)],
];
const HUMAN_INSTALL_COMMAND = 'skill-family-studio guard install --root "<workspace>" --confirm-human-terminal';
const AI_SESSION_ENV_KEYS = [
  'SKILL_FAMILY_STUDIO_SESSION', 'ANTIGRAVITY_AGENT', 'CLAUDECODE', 'CODEX_CI', 'CURSOR_AGENT', 'CI',
];

const sha256Hex = (data) => createHash('sha256').update(data).digest('hex');
const cmdHas = (cmd, needle) => typeof cmd === 'string' && cmd.includes(needle);

function buildManagedHookEntry() {
  return {
    id: STUDIO_MANAGED_HOOK_ID,
    matcher: '*',
    type: 'command',
    command: MANAGED_HOOK_COMMAND,
    hooks: [{ type: 'command', command: MANAGED_HOOK_COMMAND }],
  };
}

function isManagedHookEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.id === STUDIO_MANAGED_HOOK_ID || cmdHas(entry.command, 'studio-artifact-guard.mjs')) return true;
  return Array.isArray(entry.hooks) && entry.hooks.some(h => h && cmdHas(h.command, 'studio-artifact-guard.mjs'));
}

function entryMentionsLegacyPython(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (cmdHas(entry.command, 'guard_studio_artifacts.py')) return true;
  return Array.isArray(entry.hooks) && entry.hooks.some(h => h && cmdHas(h.command, 'guard_studio_artifacts.py'));
}

function extractPreToolUseLists(parsed) {
  const lists = [];
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    if (Array.isArray(parsed.hooks?.PreToolUse)) lists.push(parsed.hooks.PreToolUse);
    if (Array.isArray(parsed.PreToolUse)) lists.push(parsed.PreToolUse);
  }
  return lists;
}

function mutatePreToolUseList(list, mode) {
  const managed = mode === 'upsert' ? buildManagedHookEntry() : null;
  const next = [];
  let inserted = false;
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') { next.push(entry); continue; }
    if (entry.id === STUDIO_MANAGED_HOOK_ID || cmdHas(entry.command, 'studio-artifact-guard.mjs')) {
      if (managed && !inserted) { next.push(managed); inserted = true; }
      continue;
    }
    if (Array.isArray(entry.hooks)) {
      const kept = entry.hooks.filter(h => !(h && cmdHas(h.command, 'studio-artifact-guard.mjs')));
      if (kept.length !== entry.hooks.length) {
        if (kept.length > 0) next.push({ ...entry, hooks: kept });
        if (managed && !inserted) { next.push(managed); inserted = true; }
        continue;
      }
    }
    next.push(entry);
  }
  if (managed && !inserted) next.push(managed);
  return next;
}

function detectActiveAiEnvKeys(env) {
  return AI_SESSION_ENV_KEYS.filter(key => {
    const raw = env?.[key];
    if (raw === undefined || raw === null) return false;
    const val = String(raw).trim();
    return Boolean(val) && !/^(?:0|false)$/i.test(val);
  });
}

async function assertNotSymlinkIfExists(absPath, label) {
  const st = await lstat(absPath).catch(() => null);
  if (st && st.isSymbolicLink()) {
    throw Object.assign(new Error(`受管路径禁止为符号链接：${label}`), { code: 'SYMLINK_FORBIDDEN' });
  }
  return st;
}

async function readHooksJsonStrict(hooksJsonAbs) {
  const st = await lstat(hooksJsonAbs).catch(() => null);
  if (!st || !st.isFile()) return { exists: false, data: null };
  try {
    const parsed = JSON.parse(await readFile(hooksJsonAbs, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('顶层必须为 JSON 对象');
    }
    return { exists: true, data: parsed };
  } catch (err) {
    throw Object.assign(
      new Error(`无法解析既有 ${HOOKS_JSON_REL_PATH}：${err?.message || 'JSON 格式错误'}`),
      { code: 'INVALID_HOOKS_JSON' },
    );
  }
}

export async function inspectGuardStatus({ root = '.', homeDir = homedir() } = {}) {
  void homeDir;
  const rootAbs = resolve(String(root || '.'));
  const rootReal = await realpath(rootAbs).catch(() => rootAbs);
  const bundledSha256 = sha256Hex(await readFile(BUNDLED_GUARD_URL));

  const guardAbs = join(rootReal, GUARD_REL_PATH);
  const hooksJsonAbs = join(rootReal, HOOKS_JSON_REL_PATH);
  const legacyPyAbs = join(rootReal, LEGACY_PYTHON_GUARD_REL_PATH);

  let installedSha256 = null;
  let guardFileSymlink = false;
  const guardSt = await lstat(guardAbs).catch(() => null);
  if (guardSt) {
    if (guardSt.isSymbolicLink()) guardFileSymlink = true;
    else if (guardSt.isFile()) installedSha256 = sha256Hex(await readFile(guardAbs));
  }

  let hooksJsonExists = false;
  let managedHookRegistered = false;
  let legacyPythonInHooks = false;
  const hooksSt = await lstat(hooksJsonAbs).catch(() => null);
  if (hooksSt && !hooksSt.isSymbolicLink() && hooksSt.isFile()) {
    hooksJsonExists = true;
    try {
      const parsed = JSON.parse(await readFile(hooksJsonAbs, 'utf8'));
      for (const list of extractPreToolUseLists(parsed)) {
        for (const entry of list) {
          if (isManagedHookEntry(entry)) managedHookRegistered = true;
          if (entryMentionsLegacyPython(entry)) legacyPythonInHooks = true;
        }
      }
    } catch {
      managedHookRegistered = false;
    }
  }

  const legacyPySt = await lstat(legacyPyAbs).catch(() => null);
  const legacyPythonDetected = Boolean(legacyPySt || legacyPythonInHooks);

  let status = 'not_installed';
  if (!guardFileSymlink && installedSha256 === bundledSha256 && hooksJsonExists && managedHookRegistered) {
    status = 'managed_node_guard_active';
  } else if (guardFileSymlink || installedSha256 !== null || managedHookRegistered) {
    status = 'drifted_node_guard';
  } else if (legacyPythonDetected) {
    status = 'legacy_python_guard';
  }

  return {
    status,
    ok: status === 'managed_node_guard_active',
    bundledSha256,
    installedSha256,
    hooksJsonExists,
    managedHookRegistered,
    legacyPythonDetected,
    humanInstallCommand: HUMAN_INSTALL_COMMAND,
  };
}

export async function runGuardCommand({
  action = 'status',
  root = '.',
  homeDir = homedir(),
  env = process.env,
  isInteractiveTty = Boolean(process.stdin?.isTTY && process.stdout?.isTTY),
  confirmHumanTerminal = false,
  allowTestInstall = false,
} = {}) {
  const cleanAction = String(action || 'status').trim().toLowerCase();
  if (cleanAction === 'status') {
    return { ok: true, exitCode: 0, ...(await inspectGuardStatus({ root, homeDir })) };
  }
  if (cleanAction !== 'install' && cleanAction !== 'uninstall') {
    return { ok: false, exitCode: 2, code: 'UNKNOWN_GUARD_ACTION', error: `不支持的 guard 子命令：${cleanAction}` };
  }

  if (allowTestInstall !== true) {
    const detectedEnv = detectActiveAiEnvKeys(env);
    if (detectedEnv.length > 0 || !isInteractiveTty || confirmHumanTerminal !== true) {
      const reasons = [];
      if (detectedEnv.length > 0) reasons.push(`检测到受限会话环境变量（${detectedEnv.join(', ')}）`);
      if (!isInteractiveTty) reasons.push('当前非交互式终端（TTY）');
      if (confirmHumanTerminal !== true) reasons.push('缺少人工终端确认参数 --confirm-human-terminal');
      return {
        ok: false,
        exitCode: 2,
        code: 'GUARD_HUMAN_TERMINAL_REQUIRED',
        error: `拒绝自动修改受管护栏（${reasons.join('；')}）。请由人工在原生终端显式执行。`,
        humanCommand: `skill-family-studio guard ${cleanAction} --root "<workspace>" --confirm-human-terminal`,
      };
    }
  }

  const rootAbs = resolve(String(root || '.'));
  const rootReal = await realpath(rootAbs).catch(() => rootAbs);
  const agentsDir = join(rootReal, '.agents');
  const hooksDir = join(agentsDir, 'hooks');
  const guardAbs = join(rootReal, GUARD_REL_PATH);
  const hooksJsonAbs = join(rootReal, HOOKS_JSON_REL_PATH);

  let existingHooks;
  try {
    await assertNotSymlinkIfExists(agentsDir, '.agents');
    await assertNotSymlinkIfExists(hooksDir, '.agents/hooks');
    await assertNotSymlinkIfExists(guardAbs, GUARD_REL_PATH);
    await assertNotSymlinkIfExists(hooksJsonAbs, HOOKS_JSON_REL_PATH);
    existingHooks = await readHooksJsonStrict(hooksJsonAbs);
  } catch (err) {
    return {
      ok: false,
      exitCode: 2,
      code: err?.code || 'GUARD_MUTATION_FAILED',
      error: err?.message || '受管护栏校验失败。',
    };
  }

  if (cleanAction === 'install') {
    const hooksConfig = existingHooks.exists ? existingHooks.data : { hooks: { PreToolUse: [] } };
    if (Array.isArray(hooksConfig.PreToolUse) && !hooksConfig.hooks) {
      hooksConfig.PreToolUse = mutatePreToolUseList(hooksConfig.PreToolUse, 'upsert');
    } else {
      if (!hooksConfig.hooks || typeof hooksConfig.hooks !== 'object' || Array.isArray(hooksConfig.hooks)) {
        hooksConfig.hooks = {};
      }
      const prev = Array.isArray(hooksConfig.hooks.PreToolUse) ? hooksConfig.hooks.PreToolUse : [];
      hooksConfig.hooks.PreToolUse = mutatePreToolUseList(prev, 'upsert');
    }

    const bundledSource = await readFile(BUNDLED_GUARD_URL, 'utf8');
    await mkdir(hooksDir, { recursive: true });
    await writeFileAtomic(rootReal, GUARD_REL_PATH, bundledSource);
    for (const [relName, url] of BUNDLED_GUARD_COMPANIONS) {
      const content = await readFile(url, 'utf8');
      await writeFileAtomic(rootReal, `.agents/hooks/${relName}`, content);
    }
    await writeFileAtomic(rootReal, HOOKS_JSON_REL_PATH, `${JSON.stringify(hooksConfig, null, 2)}\n`);
    return {
      ok: true,
      exitCode: 0,
      action: 'install',
      status: await inspectGuardStatus({ root: rootReal, homeDir }),
    };
  }

  if (existingHooks.exists) {
    const hooksConfig = existingHooks.data;
    if (Array.isArray(hooksConfig.PreToolUse)) {
      hooksConfig.PreToolUse = mutatePreToolUseList(hooksConfig.PreToolUse, 'strip');
    }
    if (hooksConfig.hooks && typeof hooksConfig.hooks === 'object' && Array.isArray(hooksConfig.hooks.PreToolUse)) {
      hooksConfig.hooks.PreToolUse = mutatePreToolUseList(hooksConfig.hooks.PreToolUse, 'strip');
    }
    await writeFileAtomic(rootReal, HOOKS_JSON_REL_PATH, `${JSON.stringify(hooksConfig, null, 2)}\n`);
  }

  const guardSt = await lstat(guardAbs).catch(() => null);
  if (guardSt && guardSt.isFile()) {
    await rm(guardAbs, { force: true });
  }
  for (const [relName] of BUNDLED_GUARD_COMPANIONS) {
    const compAbs = join(agentsDir, 'hooks', relName);
    const compSt = await lstat(compAbs).catch(() => null);
    if (compSt && compSt.isFile()) await rm(compAbs, { force: true });
  }

  return {
    ok: true,
    exitCode: 0,
    action: 'uninstall',
    status: await inspectGuardStatus({ root: rootReal, homeDir }),
  };
}
