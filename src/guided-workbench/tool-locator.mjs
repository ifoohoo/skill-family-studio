// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// 多宿主工程工具统一发现器与受控子进程环境变量构造（消除 .gemini 单路径硬编码，补齐桌面直启 PATH 与受控发布白名单）。

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';

const TOOL_SPECS = Object.freeze({
  'release-skill': Object.freeze({
    binNames: ['release-skill', 'release-skill.mjs'],
    pluginRelPaths: [
      'plugins/release-skill/bin/release-skill.mjs',
      'config/plugins/release-skill/bin/release-skill.mjs',
    ],
    isNodeScript: true,
  }),
  'skill-family-audit': Object.freeze({
    binNames: ['skill-family-audit', 'sfa'],
    pluginRelPaths: [
      'plugins/skill-family-audit/bin/skill-family-audit.mjs',
      'config/plugins/skill-family-audit/bin/skill-family-audit.mjs',
    ],
    isNodeScript: true,
  }),
  'skill-family-doc-render': Object.freeze({
    binNames: ['skill-family-doc-render'],
    pluginRelPaths: [
      'plugins/skill-family-docs/bin/skill-family-doc-render.mjs',
      'config/plugins/skill-family-docs/bin/skill-family-doc-render.mjs',
    ],
    isNodeScript: true,
  }),
  pnpm: Object.freeze({
    binNames: process.platform === 'win32' ? ['pnpm.cmd', 'pnpm.exe', 'pnpm'] : ['pnpm'],
    pluginRelPaths: [],
    isNodeScript: false,
  }),
  npm: Object.freeze({
    binNames: process.platform === 'win32' ? ['npm.cmd', 'npm.exe', 'npm'] : ['npm'],
    pluginRelPaths: [],
    isNodeScript: false,
  }),
});

export function buildAugmentedToolEnv(
  baseEnv = process.env,
  { includeReleaseCreds = false, includeProxy = false, extraEnv = {} } = {},
) {
  const safeHome = baseEnv?.HOME || homedir();
  const nodeBinDir = dirname(process.execPath);
  const defaultPathSegments = [
    nodeBinDir,
    join(safeHome, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ];
  const rawPath = String(baseEnv?.PATH || '');
  const mergedPath = [...new Set([...rawPath.split(delimiter).filter(Boolean), ...defaultPathSegments])].join(delimiter);

  const env = {
    PATH: mergedPath,
    HOME: safeHome,
    USER: baseEnv?.USER || '',
    LANG: baseEnv?.LANG || 'C.UTF-8',
    LC_ALL: baseEnv?.LC_ALL || 'C.UTF-8',
    TMPDIR: baseEnv?.TMPDIR || '',
    NODE_ENV: baseEnv?.NODE_ENV || '',
    NO_COLOR: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    SKILL_FAMILY_STUDIO_SESSION: '1',
  };

  if (includeProxy || includeReleaseCreds) {
    for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'NO_PROXY', 'no_proxy']) {
      if (baseEnv?.[k]) env[k] = String(baseEnv[k]);
    }
  }
  if (includeReleaseCreds) {
    for (const k of ['SSH_AUTH_SOCK', 'SSH_AGENT_PID', 'GPG_TTY', 'GH_TOKEN', 'GITHUB_TOKEN', 'NPM_CONFIG_USERCONFIG']) {
      if (baseEnv?.[k]) env[k] = String(baseEnv[k]);
    }
  }
  for (const [k, v] of Object.entries(extraEnv || {})) {
    if (v !== undefined && v !== null) env[k] = String(v);
  }
  return env;
}

export function locateStudioTool(
  toolKind,
  { repoReal = '.', env = process.env, homeDir = null, explicitPath = null } = {},
) {
  const spec = TOOL_SPECS[toolKind];
  if (!spec) {
    return { found: false, toolKind, command: null, argsPrefix: [], source: 'unknown_tool' };
  }
  if (explicitPath && existsSync(resolve(String(explicitPath)))) {
    const abs = resolve(String(explicitPath));
    const isJs = abs.endsWith('.mjs') || abs.endsWith('.js') || abs.endsWith('.cjs');
    return {
      found: true,
      toolKind,
      command: isJs ? process.execPath : abs,
      argsPrefix: isJs ? [abs] : [],
      resolvedPath: abs,
      source: 'explicit',
    };
  }

  // 1. 项目向上逐层查 node_modules/.bin
  let cur = resolve(String(repoReal || '.'));
  for (let depth = 0; depth < 6; depth += 1) {
    for (const bn of spec.binNames) {
      const cand = join(cur, 'node_modules', '.bin', bn);
      if (existsSync(cand)) {
        return { found: true, toolKind, command: cand, argsPrefix: [], resolvedPath: cand, source: 'local_node_modules' };
      }
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  // 2. 当前 Node 同目录 + 补齐后的 PATH
  const augEnv = buildAugmentedToolEnv(env);
  for (const dir of String(augEnv.PATH || '').split(delimiter).filter(Boolean)) {
    for (const bn of spec.binNames) {
      const cand = join(dir, bn);
      if (existsSync(cand)) {
        const isJs = cand.endsWith('.mjs') || cand.endsWith('.js');
        return {
          found: true,
          toolKind,
          command: isJs ? process.execPath : cand,
          argsPrefix: isJs ? [cand] : [],
          resolvedPath: cand,
          source: 'path',
        };
      }
    }
  }

  // 3. 多宿主插件目录（~/.gemini, ~/.claude, ~/.codex）
  const safeHome = homeDir || env?.HOME || homedir();
  const hostRoots = [
    join(safeHome, '.gemini'),
    join(safeHome, '.claude'),
    join(safeHome, '.codex'),
  ];
  for (const hr of hostRoots) {
    for (const rel of spec.pluginRelPaths) {
      const cand = join(hr, rel);
      if (existsSync(cand)) {
        const isJs = cand.endsWith('.mjs') || cand.endsWith('.js');
        return {
          found: true,
          toolKind,
          command: isJs ? process.execPath : cand,
          argsPrefix: isJs ? [cand] : [],
          resolvedPath: cand,
          source: 'host_plugin',
        };
      }
    }
  }

  return { found: false, toolKind, command: null, argsPrefix: [], resolvedPath: null, source: 'not_found' };
}
