// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// 护栏实时三项体检：护栏与宿主兼容、AGENTS.md 受管块、Git hooks；异常/链断返回 unknown。

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { lstat, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  GUARD_REL_PATH,
  HOOKS_JSON_REL_PATH,
  STUDIO_MANAGED_HOOK_ID,
} from './guard-cli.mjs';
import { resolveRepoGuardRuntimePaths } from './guard-runtime-paths.mjs';
import { readGuardState } from './guard-state-store.mjs';
import { parseAgentsMdManagedBlock, computeOutsideBlockHash } from './agents-md-managed-block.mjs';
import { verifyGuardAuditChain } from './guard-audit-chain.mjs';

const BUNDLED_GUARD_FILE_FOR_HEALTH = new URL('./studio-artifact-guard.mjs', import.meta.url);
const sha256Buffer = async (buf) => createHash('sha256').update(buf).digest('hex');

// 进程启动期一次性冻结内置护栏摘要：全局原地升级后旧进程不误报业务仓护栏漂移，重启后重新冻结。
function readBootFrozenBundledSha() {
  try {
    return createHash('sha256').update(readFileSync(BUNDLED_GUARD_FILE_FOR_HEALTH)).digest('hex');
  } catch {
    return null;
  }
}
export const bootFrozenBundledSha = readBootFrozenBundledSha();
export const BOOT_FROZEN_BUNDLED_SHA = bootFrozenBundledSha;
export function getBootFrozenBundledSha() {
  return bootFrozenBundledSha;
}

function isManagedHookEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.id === STUDIO_MANAGED_HOOK_ID) return true;
  if (typeof entry.command === 'string' && entry.command.includes('studio-artifact-guard.mjs')) return true;
  return Array.isArray(entry.hooks)
    && entry.hooks.some((h) => h && typeof h.command === 'string' && h.command.includes('studio-artifact-guard.mjs'));
}

async function inspectAgentsMdBlockHealth(rootReal) {
  const filePath = join(rootReal, 'AGENTS.md');
  const st = await lstat(filePath).catch(() => null);
  if (!st) {
    return {
      status: 'warn',
      label: '告警',
      ok: false,
      detail: '仓库根 AGENTS.md 不存在，受管块尚未安装。',
      reason: 'AGENTS_MD_MISSING',
    };
  }
  if (st.isSymbolicLink()) {
    return { status: 'fail', label: '失败', ok: false, detail: 'AGENTS.md 为符号链接，拒绝信任。', reason: 'SYMLINK' };
  }
  if (!st.isFile()) {
    return { status: 'fail', label: '失败', ok: false, detail: 'AGENTS.md 不是普通文件。', reason: 'NOT_FILE' };
  }
  let text;
  try {
    text = await readFile(filePath, 'utf8');
  } catch {
    return { status: 'unknown', label: '未知', ok: false, detail: 'AGENTS.md 不可读。', reason: 'READ_FAILED' };
  }
  const parsed = parseAgentsMdManagedBlock(text);
  if (parsed.status === 'valid') {
    return {
      status: 'pass',
      label: '通过',
      ok: true,
      detail: 'AGENTS.md 受管块边界与模板有效。',
      reason: null,
      outsideBlockHash: computeOutsideBlockHash(text),
    };
  }
  if (parsed.status === 'none') {
    return {
      status: 'warn',
      label: '告警',
      ok: false,
      detail: 'AGENTS.md 存在但未检测到 BEGIN/END 受管块。',
      reason: 'NO_MANAGED_BLOCK',
    };
  }
  return {
    status: 'fail',
    label: '失败',
    ok: false,
    detail: `AGENTS.md 受管块边界异常（${parsed.reason || 'INVALID'}）。`,
    reason: parsed.reason || 'INVALID',
  };
}

async function resolveGitDirs(rootReal) {
  const dotGit = join(rootReal, '.git');
  const st = await lstat(dotGit).catch(() => null);
  if (!st) return { isGitRepo: false, hooksDir: null };
  if (st.isSymbolicLink()) return { isGitRepo: false, hooksDir: null, unsafe: true };
  if (st.isDirectory()) return { isGitRepo: true, hooksDir: join(dotGit, 'hooks') };
  if (st.isFile()) {
    try {
      const text = await readFile(dotGit, 'utf8');
      const m = /^gitdir:\s*(.+?)\s*$/im.exec(text);
      if (!m) return { isGitRepo: false, hooksDir: null };
      const gitDir = resolve(rootReal, m[1]);
      return { isGitRepo: true, hooksDir: join(gitDir, 'hooks') };
    } catch {
      return { isGitRepo: false, hooksDir: null, unsafe: true };
    }
  }
  return { isGitRepo: false, hooksDir: null };
}

async function inspectGitHooksHealth(rootReal) {
  const { isGitRepo, hooksDir, unsafe } = await resolveGitDirs(rootReal);
  if (unsafe) {
    return { status: 'unknown', label: '未知', ok: false, detail: 'Git 元数据不可读或含符号链接。', reason: 'GIT_META_UNREADABLE' };
  }
  if (!isGitRepo) {
    return { status: 'unknown', label: '未知', ok: false, detail: '未检测到 Git 仓库，无法确认 hooks。', reason: 'NOT_GIT_REPO' };
  }
  let ents;
  try {
    ents = await readdir(hooksDir, { withFileTypes: true });
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { status: 'fail', label: '失败', ok: false, detail: 'Git hooks 目录不存在。', reason: 'HOOKS_DIR_MISSING' };
    }
    return { status: 'unknown', label: '未知', ok: false, detail: 'Git hooks 目录不可读。', reason: 'HOOKS_DIR_UNREADABLE' };
  }
  const managedHooks = [];
  for (const ent of ents) {
    if (!ent.isFile()) continue;
    try {
      const content = await readFile(join(hooksDir, ent.name), 'utf8');
      if (content.includes('artifact-graph') || content.includes('studio-artifact-guard') || content.includes('skill-family-studio')) {
        managedHooks.push(ent.name);
      }
    } catch {
      return { status: 'unknown', label: '未知', ok: false, detail: `Git hook 不可读：${ent.name}`, reason: 'HOOK_READ_FAILED' };
    }
  }
  if (managedHooks.length > 0) {
    return {
      status: 'pass',
      label: '通过',
      ok: true,
      detail: `检测到受管 Git hooks：${managedHooks.sort().join(', ')}`,
      hooks: managedHooks.sort(),
    };
  }
  return {
    status: 'fail',
    label: '失败',
    ok: false,
    detail: 'Git hooks 目录中未检测到受管 hooks。',
    hooks: [],
  };
}

function labelForStatus(status) {
  if (status === 'pass') return '通过';
  if (status === 'warn') return '告警';
  if (status === 'fail') return '失败';
  return '未知';
}

export async function inspectGuardHealth({
  rootReal,
  repoId = '',
  homeDir = null,
  runtimeBaseDir = null,
  runtimeDir = null,
  env = process.env,
} = {}) {
  void env;
  const paths = await resolveRepoGuardRuntimePaths({
    rootReal,
    repoId,
    homeDir,
    runtimeBaseDir,
    runtimeDir,
  });
  let stateUnreadable = false;
  let state = null;
  try {
    state = await readGuardState({
      runtimeDir: paths.runtimeDir,
      repoId: paths.repoId,
      repoRealpath: paths.rootReal,
    });
  } catch {
    stateUnreadable = true;
  }

  let activeRunCorrupt = false;
  const activeSt = await readActiveRunHealth(paths.activeRunFile);
  activeRunCorrupt = activeSt.corrupt;

  let auditChain = { ok: true, eventCount: 0, brokenAt: null, reason: null };
  try {
    const chain = verifyGuardAuditChain(paths.guardAuditFile);
    auditChain = {
      ok: chain.ok,
      eventCount: chain.eventCount,
      brokenAt: chain.brokenAt,
      reason: chain.reason,
      lastHash: chain.lastHash,
    };
  } catch (err) {
    auditChain = { ok: false, eventCount: 0, brokenAt: null, reason: err?.message || 'READ_FAILED' };
  }
  const chainBroken = !auditChain.ok;

  let guardCheck;
  try {
    const guardAbs = join(paths.rootReal, GUARD_REL_PATH);
    const hooksAbs = join(paths.rootReal, HOOKS_JSON_REL_PATH);
    const guardSt = await lstat(guardAbs).catch(() => null);
    const hooksSt = await lstat(hooksAbs).catch(() => null);
    if (stateUnreadable || activeRunCorrupt || chainBroken) {
      guardCheck = {
        status: 'unknown',
        label: '未知',
        ok: false,
        detail: stateUnreadable
          ? '护栏状态不可读。'
          : activeRunCorrupt
            ? '活跃运行记录损坏。'
            : `护栏审计链断裂（${auditChain.reason}@${auditChain.brokenAt}）。`,
        reason: stateUnreadable ? 'STATE_UNREADABLE' : activeRunCorrupt ? 'ACTIVE_RUN_CORRUPT' : 'AUDIT_CHAIN_BROKEN',
      };
    } else if (!guardSt || guardSt.isSymbolicLink() || !guardSt.isFile()) {
      guardCheck = {
        status: 'fail',
        label: '失败',
        ok: false,
        detail: guardSt?.isSymbolicLink() ? '护栏脚本为符号链接。' : '护栏脚本尚未安装。',
        reason: 'GUARD_NOT_INSTALLED',
      };
    } else if (!hooksSt || hooksSt.isSymbolicLink() || !hooksSt.isFile()) {
      guardCheck = {
        status: 'fail',
        label: '失败',
        ok: false,
        detail: '受管宿主 Hook 配置缺失或异常。',
        reason: 'HOOKS_JSON_MISSING',
      };
    } else {
      let hooksParsed;
      try {
        hooksParsed = JSON.parse(await readFile(hooksAbs, 'utf8'));
      } catch {
        guardCheck = {
          status: 'unknown',
          label: '未知',
          ok: false,
          detail: '宿主 Hook 配置无法解析（宿主兼容探测失败）。',
          reason: 'HOOKS_JSON_UNREADABLE',
        };
      }
      if (!guardCheck) {
        const lists = [
          ...(Array.isArray(hooksParsed?.hooks?.PreToolUse) ? hooksParsed.hooks.PreToolUse : []),
          ...(Array.isArray(hooksParsed?.PreToolUse) ? hooksParsed.PreToolUse : []),
        ];
        const hasManaged = lists.some((entry) => isManagedHookEntry(entry));
        const bundledSha = bootFrozenBundledSha;
        const installedSha = await sha256Buffer(await readFile(guardAbs).catch(() => Buffer.alloc(0)));
        if (!hasManaged) {
          guardCheck = {
            status: 'fail',
            label: '失败',
            ok: false,
            detail: '宿主 Hook 未注册受管护栏入口。',
            reason: 'HOOK_NOT_REGISTERED',
          };
        } else if (!bundledSha || installedSha !== bundledSha) {
          guardCheck = {
            status: 'fail',
            label: '失败',
            ok: false,
            detail: !bundledSha ? '启动期内置护栏摘要不可读，已按失败关闭判定漂移。' : '护栏脚本与内置版本不一致（已漂移）。',
            reason: 'GUARD_DRIFTED',
          };
        } else {
          guardCheck = {
            status: 'pass',
            label: '通过',
            ok: true,
            detail: '护栏与宿主兼容探测通过，受管 Hook 已激活。',
            reason: null,
          };
        }
      }
    }
  } catch (err) {
    guardCheck = {
      status: 'unknown',
      label: '未知',
      ok: false,
      detail: `护栏与宿主兼容探测失败：${err?.message || '未知错误'}`,
      reason: 'HOST_PROBE_FAILED',
    };
  }

  const agentsMdCheck = await inspectAgentsMdBlockHealth(paths.rootReal);
  const gitHooksCheck = await inspectGitHooksHealth(paths.rootReal);

  const checks = {
    guardAndHostCompatibility: guardCheck,
    agentsMdManagedBlock: agentsMdCheck,
    gitHooks: gitHooksCheck,
  };
  const statuses = Object.values(checks).map((c) => c.status);
  const forceUnknown = stateUnreadable || activeRunCorrupt || chainBroken || statuses.includes('unknown');
  let overall = 'pass';
  if (forceUnknown) overall = 'unknown';
  else if (statuses.includes('fail')) overall = 'fail';
  else if (statuses.includes('warn')) overall = 'warn';

  const redBanner = overall === 'unknown'
    ? { level: 'red', color: 'red', text: '状态未知', visible: true }
    : null;
  const chineseLabel = overall === 'unknown' ? '状态未知' : labelForStatus(overall);
  return {
    ok: overall === 'pass',
    status: overall,
    statusLabel: labelForStatus(overall),
    statusText: chineseLabel,
    label: chineseLabel,
    statusUnknown: overall === 'unknown',
    banner: redBanner,
    redBanner: overall === 'unknown' ? '状态未知' : null,
    repoId: paths.repoId,
    repoRealpath: paths.rootReal,
    runtimeDir: paths.runtimeDir,
    bootFrozenBundledSha,
    guardEnabled: state ? state.enabled : null,
    mode: state ? state.mode : null,
    stateReadable: !stateUnreadable,
    activeRunCorrupt,
    auditChain,
    auditChainBroken: chainBroken,
    checks,
    guardAndHostCompatibility: guardCheck,
    agentsMdManagedBlock: agentsMdCheck,
    gitHooks: gitHooksCheck,
    checkedAt: new Date().toISOString(),
  };
}

async function readActiveRunHealth(activeRunFile) {
  let st;
  try {
    st = await lstat(activeRunFile);
  } catch (err) {
    if (err?.code === 'ENOENT') return { exists: false, corrupt: false };
    return { exists: true, corrupt: true };
  }
  if (st.isSymbolicLink() || !st.isFile()) return { exists: true, corrupt: true };
  try {
    const parsed = JSON.parse(await readFile(activeRunFile, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { exists: true, corrupt: true };
    if (![1, '1', '1.0'].includes(parsed.schemaVersion)) return { exists: true, corrupt: true };
    for (const key of ['repoId', 'repoRealpath', 'runId', 'processStartedAt', 'startedAt', 'state', 'kind', 'sessionMarker', 'lockToken']) {
      if (typeof parsed[key] !== 'string' || !parsed[key].trim()) return { exists: true, corrupt: true };
    }
    if (!Number.isInteger(parsed.pid) || parsed.pid <= 0) return { exists: true, corrupt: true };
    return { exists: true, corrupt: false };
  } catch {
    return { exists: true, corrupt: true };
  }
}

