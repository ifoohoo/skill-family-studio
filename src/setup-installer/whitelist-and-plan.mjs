// @requirement REQ-STUDIO-007
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU022
// @scenario S-015
// @scenario S-027
// 白名单安装项目录、安装环境变量清洗、错误分类与一次性安装计划生成模块。

import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { REQUIRED_WORKFLOW_PLUGINS } from '../setup-advisor.mjs';

export const PLAN_TTL_MS = 10 * 60 * 1000;
export const MAX_ISSUED_PLANS = 32;
export const DEFAULT_STEP_TIMEOUT_MS = 180_000;
export const MAX_ARCHIVE_BYTES = 25 * 1024 * 1024;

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
    targetSummary: '本机全局命令目录（无权限时自动回退至用户主目录 .local）',
    postInstallNote: '安装完成后请运行一次 claude 完成账号登录授权，再点「重新检测」。',
  }),
  'cli:codex': Object.freeze({
    itemId: 'cli:codex',
    kind: 'cli',
    hostId: 'codex',
    displayName: 'OpenAI Codex 智能体引擎',
    npmPackage: '@openai/codex',
    targetSummary: '本机全局命令目录（无权限时自动回退至用户主目录 .local）',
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
        targetSummary: '本机全局命令目录（无权限时自动回退至用户主目录 .local）',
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

export const WHITELIST_MAP = listWhitelistedInstallItems();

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

export function classifyInstallError(err) {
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

export function resolveHostPluginTargetDir(hostId, homeDir, env = process.env) {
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
        ? 'Claude Code 官方插件目录（用户主目录 .claude/plugins）'
        : effectiveHostId === 'codex'
          ? 'Codex 官方插件目录（用户主目录 .codex/plugins）'
          : effectiveHostId === 'kimi-code'
            ? 'Kimi Code 扩展与技能目录（用户主目录 .kimi-code）'
            : 'DeepSeek Harness 扩展与技能目录（用户主目录 .dsh）';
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
