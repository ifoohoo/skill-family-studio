// @requirement REQ-STUDIO-019
// @feature STU006
// @feature STU004
// @feature STU022
// @scenario S-027

import { createHash } from 'node:crypto';
import { access, lstat, mkdir, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { constants as FS_CONSTANTS } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, relative, resolve, sep } from 'node:path';
import { probeAvailableHosts } from 'skill-family-execution-driver';

const HOST_DISPLAY_LABELS = Object.freeze({
  'claude-code': 'Claude Code',
  codex: 'Codex',
  'kimi-code': 'Kimi Code',
  'deepseek-harness': 'DeepSeek Harness (DSH)',
});

const MANAGED_HOST_BINS = Object.freeze([
  { hostId: 'claude-code', bin: 'claude' },
  { hostId: 'codex', bin: 'codex' },
  { hostId: 'kimi-code', bin: 'kimi' },
  { hostId: 'deepseek-harness', bin: 'dsh' },
]);

export async function probeHostsIsolated({ homeDir, env = process.env, disableGlobalFallbacks = false } = {}) {
  const effectiveEnv = env && typeof env === 'object' ? env : process.env;
  const effectiveHome = resolve(
    typeof homeDir === 'string' && homeDir.trim()
      ? homeDir.trim()
      : (typeof effectiveEnv?.HOME === 'string' && effectiveEnv.HOME.trim()
        ? effectiveEnv.HOME.trim()
        : homedir()),
  );
  const skipGlobal = Boolean(disableGlobalFallbacks || effectiveEnv?.STUDIO_DISABLE_GLOBAL_HOST_FALLBACKS === '1');
  if (!skipGlobal) {
    return probeAvailableHosts({ homeDir: effectiveHome, env: effectiveEnv }).catch(() => []);
  }
  const results = [];
  for (const item of MANAGED_HOST_BINS) {
    const found = await isExecutableAvailable(item.bin, {
      homeDir: effectiveHome,
      env: effectiveEnv,
      disableGlobalFallbacks: true,
    });
    results.push({
      hostId: item.hostId,
      available: found,
      version: found ? 'sandbox' : null,
      runtimeReady: found,
      executableSha256: null,
      localConfigPresent: false,
    });
  }
  return results;
}
import { readFileContained, writeFileAtomic } from 'skill-family-harness-node';
import { loadStudioWorkspaceConfig, readQuickRepoMeta, resolveGroupLabel } from './ecosystem.mjs';
import { sanitizePublicText } from './markdown-render.mjs';

const MAX_MANIFEST_BYTES = 256 * 1024;

export const REQUIRED_WORKFLOW_PLUGINS = Object.freeze([
  Object.freeze({
    pluginId: 'artifact-chain-assistant',
    displayName: '需求与规格编排',
    tier: 'required',
    marketplaceName: 'artifact-skill-set',
    marketplaceSource: 'https://github.com/ifoohoo/artifact-skill-set.git',
    pluginSelector: 'artifact-chain-assistant@artifact-skill-set',
    githubArchiveUrl: 'https://codeload.github.com/ifoohoo/artifact-chain-assistant/tar.gz/refs/heads/main',
    archiveSubdir: '.',
    companionCli: Object.freeze({
      bin: 'artifact-graph',
      npmPackage: 'artifact-graph',
      displayName: '制品图谱命令 (artifact-graph)',
    }),
    skillSignatures: Object.freeze(['spec-author', 'artifact-audit', 'artifact-chain-requirements']),
    hasKimiPlugin: true,
  }),
  Object.freeze({
    pluginId: 'skill-family-test',
    displayName: '自动化测试与视觉签收',
    tier: 'required',
    marketplaceName: 'skill-family-hub',
    marketplaceSource: 'https://github.com/ifoohoo/skill-family-hub.git',
    pluginSelector: 'skill-family-test@skill-family-hub',
    githubArchiveUrl: 'https://codeload.github.com/ifoohoo/skill-family-test/tar.gz/refs/heads/main',
    archiveSubdir: '.',
    companionCli: Object.freeze({
      bin: 'sft',
      npmPackage: 'skill-family-test',
      displayName: '测试签收命令 (sft)',
    }),
    skillSignatures: Object.freeze(['skill-family-test-plan', 'skill-family-test-run']),
    hasKimiPlugin: true,
  }),
  Object.freeze({
    pluginId: 'release-skill',
    displayName: '受控发版与核验',
    tier: 'recommended',
    marketplaceName: 'skill-family-hub',
    marketplaceSource: 'https://github.com/ifoohoo/skill-family-hub.git',
    pluginSelector: 'release-skill@skill-family-hub',
    githubArchiveUrl: 'https://codeload.github.com/ifoohoo/release-skill/tar.gz/refs/heads/main',
    archiveSubdir: '.',
    companionCli: null,
    skillSignatures: Object.freeze(['release-prepare', 'release-verify']),
    hasKimiPlugin: true,
  }),
  Object.freeze({
    pluginId: 'humanize-rewrite',
    displayName: '中文自然表达润色',
    tier: 'recommended',
    marketplaceName: 'humanize-rewrite',
    marketplaceSource: 'https://github.com/ifoohoo/humanize-rewrite.git',
    pluginSelector: 'humanize-rewrite@humanize-rewrite',
    githubArchiveUrl: 'https://codeload.github.com/ifoohoo/humanize-rewrite/tar.gz/refs/heads/main',
    archiveSubdir: '.',
    companionCli: null,
    skillSignatures: Object.freeze(['humanize-rewrite', 'shuorenhua']),
    hasKimiPlugin: false,
  }),
]);

function isSafeSingleSegment(seg) {
  return (
    typeof seg === 'string'
    && seg.length > 0
    && seg.length <= 120
    && !seg.includes('/')
    && !seg.includes('\\')
    && !seg.includes('\0')
    && seg !== '.'
    && seg !== '..'
    && !FORBIDDEN_KEYS.has(seg)
  );
}

function stripForbiddenKeysDeep(value, depth = 0) {
  if (depth > 16 || !value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(item => stripForbiddenKeysDeep(item, depth + 1));
  const clean = Object.create(null);
  for (const [k, v] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    clean[k] = stripForbiddenKeysDeep(v, depth + 1);
  }
  return clean;
}

async function isPathContainedInBase(baseDir, candidatePath) {
  try {
    const baseReal = await realpath(resolve(baseDir));
    const candReal = await realpath(resolve(candidatePath));
    return candReal === baseReal || candReal.startsWith(`${baseReal}${sep}`);
  } catch {
    return false;
  }
}

async function safeReadBoundedText(absPath, allowedBaseDir) {
  try {
    const st = await stat(absPath);
    if (!st.isFile() || st.size > MAX_MANIFEST_BYTES) return null;
    if (allowedBaseDir && !(await isPathContainedInBase(allowedBaseDir, absPath))) return null;
    return await readFile(absPath, 'utf8');
  } catch {
    return null;
  }
}

async function safeReadBoundedJson(absPath, allowedBaseDir) {
  const raw = await safeReadBoundedText(absPath, allowedBaseDir);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return stripForbiddenKeysDeep(parsed);
  } catch {
    return null;
  }
}

async function hasAnyValidSkillInDirs(skillRoots, skillSignatures, allowedBaseDir = null) {
  for (const skillsRoot of skillRoots) {
    if (!skillsRoot) continue;
    for (const sig of skillSignatures) {
      if (!isSafeSingleSegment(sig)) continue;
      const skillFile = join(skillsRoot, sig, 'SKILL.md');
      try {
        const st = await stat(skillFile);
        if (!st.isFile()) continue;
        if (allowedBaseDir && !(await isPathContainedInBase(allowedBaseDir, skillFile))) {
          continue;
        }
        return true;
      } catch {
        // ignore missing or dangling symlink
      }
    }
  }
  return false;
}

async function isExecutableAvailable(binName, { homeDir, env = process.env, disableGlobalFallbacks = false } = {}) {
  if (!isSafeSingleSegment(binName)) return false;
  const skipGlobal = Boolean(disableGlobalFallbacks || env?.STUDIO_DISABLE_GLOBAL_HOST_FALLBACKS === '1');
  const candidates = [];
  for (const seg of String(env?.PATH || '').split(delimiter)) {
    const clean = seg.trim();
    if (clean) candidates.push(join(clean, binName));
  }
  if (homeDir) {
    candidates.push(join(homeDir, '.local', 'bin', binName), join(homeDir, '.npm-global', 'bin', binName));
  }
  if (!skipGlobal) {
    candidates.push(`/opt/homebrew/bin/${binName}`, `/usr/local/bin/${binName}`);
  }
  for (const cand of candidates) {
    try {
      const st = await stat(cand);
      if (!st.isFile()) continue;
      await access(cand, FS_CONSTANTS.X_OK);
      return true;
    } catch {
      // continue
    }
  }
  return false;
}

async function hasThreeLevelPluginCache(cacheRoot, pluginId, allowedBaseDir) {
  if (!isSafeSingleSegment(pluginId)) return false;
  let markets = [];
  try { markets = await readdir(cacheRoot, { withFileTypes: true }); } catch { return false; }
  for (const m of markets) {
    if (!m.isDirectory() || !isSafeSingleSegment(m.name)) continue;
    const pluginDir = join(cacheRoot, m.name, pluginId);
    let versions = [];
    try { versions = await readdir(pluginDir, { withFileTypes: true }); } catch { continue; }
    for (const v of versions) {
      if (!v.isDirectory() || !isSafeSingleSegment(v.name)) continue;
      const verDir = join(pluginDir, v.name);
      if (await isPathContainedInBase(allowedBaseDir, verDir)) return true;
    }
  }
  return false;
}

async function hasNonEmptyPluginDirectory(baseDir, pluginDir) {
  if (!(await isPathContainedInBase(baseDir, pluginDir))) return false;
  let entries = [];
  try {
    entries = await readdir(pluginDir, { withFileTypes: true });
  } catch {
    return false;
  }
  return entries.some(e => e && !e.name.startsWith('.'));
}

function parseCodexDisabledPluginsFromToml(tomlText) {
  const disabled = new Set();
  if (typeof tomlText !== 'string' || !tomlText.trim()) return disabled;
  let currentPlugin = null;
  for (const rawLine of tomlText.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const secMatch = /^\[plugins\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9._@-]+))\]$/.exec(line);
    if (secMatch) {
      const rawKey = secMatch[1] || secMatch[2] || secMatch[3] || '';
      currentPlugin = rawKey.split('@')[0];
      continue;
    }
    if (line.startsWith('[')) {
      currentPlugin = null;
      continue;
    }
    if (currentPlugin && /^enabled\s*=\s*false\b/i.test(line)) {
      disabled.add(currentPlugin);
    }
  }
  return disabled;
}

function buildManualFallbackSteps(hostId, missingPlugins, missingCompanions) {
  const steps = [];
  for (const comp of missingCompanions) {
    steps.push(`安装伴随命令 ${comp.displayName}：npm install -g ${comp.npmPackage}`);
  }
  for (const p of missingPlugins) {
    if (hostId === 'claude-code') {
      steps.push(
        `Claude Code 安装「${p.displayName}」：CLAUDE_CODE_PLUGIN_PREFER_HTTPS=1 claude plugin marketplace add ${p.marketplaceSource} && CLAUDE_CODE_PLUGIN_PREFER_HTTPS=1 claude plugin install ${p.pluginSelector}`,
      );
    } else if (hostId === 'codex') {
      steps.push(
        `Codex 安装「${p.displayName}」：codex plugin marketplace add ${p.marketplaceSource} && codex plugin add ${p.pluginSelector}`,
      );
    } else if (hostId === 'kimi-code') {
      if (p.hasKimiPlugin) {
        steps.push(`Kimi Code 安装「${p.displayName}」：打开 Kimi 后执行 /plugins install ${p.pluginId}`);
      } else {
        steps.push(`Kimi Code 安装「${p.displayName}」：该扩展无独立 .kimi-plugin 包，请将完整插件目录放入 ~/.kimi-code/skills/`);
      }
    } else if (hostId === 'deepseek-harness') {
      steps.push(`DeepSeek Harness 安装「${p.displayName}」：将官方完整插件归档解压至 ~/.dsh/plugins/managed/${p.pluginId} 并挂载技能入口至 ~/.dsh/skills/`);
    }
  }
  return steps;
}

/**
 * 四类宿主工作流扩展与伴随 CLI 只读探针（零写入、零外网、零泄露本地路径）。
 */
export async function inspectHostWorkflowPlugins({
  hostId = null,
  homeDir = undefined,
  env = process.env,
  workspaceRoot = null,
  disableGlobalFallbacks = false,
} = {}) {
  const effectiveEnv = env && typeof env === 'object' ? env : process.env;
  const effectiveHome = resolve(
    typeof homeDir === 'string' && homeDir.trim()
      ? homeDir.trim()
      : (typeof effectiveEnv?.HOME === 'string' && effectiveEnv.HOME.trim()
        ? effectiveEnv.HOME.trim()
        : homedir()),
  );
  const workspaceReal = workspaceRoot
    ? await realpath(resolve(workspaceRoot)).catch(() => resolve(workspaceRoot))
    : null;
  const hostLabel = (hostId && HOST_DISPLAY_LABELS[hostId]) || hostId || '未检测到智能体';

  const companionDefs = REQUIRED_WORKFLOW_PLUGINS
    .filter(p => p.companionCli)
    .map(p => ({ ...p.companionCli, tier: p.tier, pluginId: p.pluginId }));
  const companionClis = await Promise.all(
    companionDefs.map(async c => ({
      bin: c.bin,
      npmPackage: c.npmPackage,
      displayName: c.displayName,
      tier: c.tier,
      pluginId: c.pluginId,
      available: await isExecutableAvailable(c.bin, {
        homeDir: effectiveHome,
        env: effectiveEnv,
        disableGlobalFallbacks,
      }),
    })),
  );

  if (!hostId) {
    const plugins = REQUIRED_WORKFLOW_PLUGINS.map(p => ({
      pluginId: p.pluginId,
      displayName: p.displayName,
      tier: p.tier,
      installed: false,
      enabled: false,
      ok: false,
      missingReason: 'no_host',
      hasKimiPlugin: p.hasKimiPlugin,
    }));
    const requiredMissingCount = plugins.filter(p => p.tier === 'required').length;
    const recommendedMissingCount = plugins.filter(p => p.tier === 'recommended').length;
    const companionMissingCount = companionClis.filter(c => c.tier === 'required' && !c.available).length;
    return {
      hostId: null,
      hostLabel,
      status: 'no_host',
      requiredMissingCount,
      recommendedMissingCount,
      companionMissingCount,
      plugins,
      companionClis,
      runtimeNotes: [],
      manualFallbackSteps: [],
    };
  }

  const runtimeNotes = [];
  if (hostId === 'deepseek-harness') {
    runtimeNotes.push('DeepSeek Harness (DSH) 运行需 Node >= 24.9，请与 Studio 所需的 Node 22.x 分别通过 fnm/nvm 并存配置。');
  }

  const pluginResults = [];

  if (hostId === 'claude-code') {
    const configDir = resolve(
      typeof effectiveEnv?.CLAUDE_CONFIG_DIR === 'string' && effectiveEnv.CLAUDE_CONFIG_DIR.trim()
        ? effectiveEnv.CLAUDE_CONFIG_DIR.trim()
        : join(effectiveHome, '.claude'),
    );
    const installedDoc = await safeReadBoundedJson(join(configDir, 'plugins', 'installed_plugins.json'), configDir);
    const settingsDoc = await safeReadBoundedJson(join(configDir, 'settings.json'), configDir);
    const enabledMap = settingsDoc?.enabledPlugins && typeof settingsDoc.enabledPlugins === 'object'
      ? settingsDoc.enabledPlugins
      : {};
    const pluginsObj = installedDoc?.plugins && typeof installedDoc.plugins === 'object'
      ? installedDoc.plugins
      : {};
    const cacheDir = join(configDir, 'plugins', 'cache');
    const skillsDir = join(configDir, 'skills');

    for (const spec of REQUIRED_WORKFLOW_PLUGINS) {
      let explicitlyDisabled = false;
      for (const [key, val] of Object.entries(enabledMap)) {
        if ((key === spec.pluginId || key.startsWith(`${spec.pluginId}@`)) && val === false) {
          explicitlyDisabled = true;
        }
      }

      let installedViaManifest = false;
      let foreignProjectOnly = false;
      for (const [key, entries] of Object.entries(pluginsObj)) {
        if (key !== spec.pluginId && !key.startsWith(`${spec.pluginId}@`)) continue;
        const arr = Array.isArray(entries) ? entries : (entries && typeof entries === 'object' ? [entries] : []);
        for (const item of arr) {
          if (!item || typeof item !== 'object') continue;
          if (item.scope === 'project') {
            const projPath = typeof item.projectPath === 'string' && item.projectPath.trim()
              ? await realpath(resolve(item.projectPath)).catch(() => resolve(item.projectPath))
              : null;
            if (!workspaceReal || !projPath || (workspaceReal !== projPath && !workspaceReal.startsWith(`${projPath}${sep}`))) {
              foreignProjectOnly = true;
              continue;
            }
          }
          if (typeof item.installPath === 'string' && item.installPath.trim()) {
            const contained = (await isPathContainedInBase(configDir, item.installPath))
              || (await isPathContainedInBase(effectiveHome, item.installPath));
            if (contained) {
              installedViaManifest = true;
            }
          }
        }
      }

      const installedViaCache = !installedViaManifest
        ? await hasThreeLevelPluginCache(cacheDir, spec.pluginId, configDir)
        : false;
      const installedViaSkills = !installedViaManifest && !installedViaCache
        ? await hasAnyValidSkillInDirs([skillsDir], spec.skillSignatures, configDir)
        : false;
      const installed = installedViaManifest || installedViaCache || installedViaSkills;
      const enabled = installed && !explicitlyDisabled;
      const ok = installed && enabled;
      const missingReason = ok
        ? null
        : (explicitlyDisabled
            ? 'disabled'
            : (foreignProjectOnly ? 'other_project_scope' : 'not_installed'));
      pluginResults.push({
        pluginId: spec.pluginId,
        displayName: spec.displayName,
        tier: spec.tier,
        installed,
        enabled,
        ok,
        missingReason,
        hasKimiPlugin: spec.hasKimiPlugin,
      });
    }
  } else if (hostId === 'codex') {
    const codexHome = resolve(
      typeof effectiveEnv?.CODEX_HOME === 'string' && effectiveEnv.CODEX_HOME.trim()
        ? effectiveEnv.CODEX_HOME.trim()
        : join(effectiveHome, '.codex'),
    );
    const configToml = await safeReadBoundedText(join(codexHome, 'config.toml'), codexHome);
    const disabledSet = parseCodexDisabledPluginsFromToml(configToml);
    const cacheDir = join(codexHome, 'plugins', 'cache');
    const skillDirs = [join(codexHome, 'skills'), join(effectiveHome, '.agents', 'skills')];

    for (const spec of REQUIRED_WORKFLOW_PLUGINS) {
      const explicitlyDisabled = disabledSet.has(spec.pluginId);
      const inCache = (await hasThreeLevelPluginCache(cacheDir, spec.pluginId, codexHome))
        || (await hasNonEmptyPluginDirectory(codexHome, join(cacheDir, spec.pluginId)));
      const inSkills = !inCache
        ? (await hasAnyValidSkillInDirs([join(codexHome, 'skills')], spec.skillSignatures, codexHome))
          || (await hasAnyValidSkillInDirs([join(effectiveHome, '.agents', 'skills')], spec.skillSignatures, effectiveHome))
        : false;
      const installed = inCache || inSkills;
      const enabled = installed && !explicitlyDisabled;
      const ok = installed && enabled;
      pluginResults.push({
        pluginId: spec.pluginId,
        displayName: spec.displayName,
        tier: spec.tier,
        installed,
        enabled,
        ok,
        missingReason: ok ? null : (explicitlyDisabled ? 'disabled' : 'not_installed'),
        hasKimiPlugin: spec.hasKimiPlugin,
      });
    }
  } else if (hostId === 'kimi-code') {
    const kimiCandidates = [
      typeof effectiveEnv?.KIMI_CODE_HOME === 'string' && effectiveEnv.KIMI_CODE_HOME.trim()
        ? resolve(effectiveEnv.KIMI_CODE_HOME.trim())
        : null,
      typeof effectiveEnv?.KIMI_HOME === 'string' && effectiveEnv.KIMI_HOME.trim()
        ? resolve(effectiveEnv.KIMI_HOME.trim())
        : null,
      join(effectiveHome, '.kimi-code'),
      join(effectiveHome, '.kimi'),
    ].filter(Boolean);
    const uniqueKimiHomes = [...new Set(kimiCandidates)];

    const manifestEntriesByPlugin = new Map();
    for (const kh of uniqueKimiHomes) {
      const doc = await safeReadBoundedJson(join(kh, 'plugins', 'installed.json'), kh);
      const rawList = Array.isArray(doc?.plugins)
        ? doc.plugins
        : (doc && typeof doc === 'object' ? Object.entries(doc.plugins || doc).map(([k, v]) => ({ id: k, ...(v && typeof v === 'object' ? v : {}) })) : []);
      for (const entry of rawList) {
        const pid = String(entry?.name || entry?.id || '').split('@')[0];
        if (!isSafeSingleSegment(pid)) continue;
        manifestEntriesByPlugin.set(pid, { entry, kimiHome: kh });
      }
    }

    const kimiSkillDirs = uniqueKimiHomes.map(kh => join(kh, 'skills'));
    for (const spec of REQUIRED_WORKFLOW_PLUGINS) {
      const rec = manifestEntriesByPlugin.get(spec.pluginId);
      if (rec) {
        if (rec.entry.enabled === false) {
          // 明确禁用时严禁回退 managed/ 目录误放行
          pluginResults.push({
            pluginId: spec.pluginId,
            displayName: spec.displayName,
            tier: spec.tier,
            installed: true,
            enabled: false,
            ok: false,
            missingReason: 'disabled',
            hasKimiPlugin: spec.hasKimiPlugin,
          });
          continue;
        }
        if (typeof rec.entry.root === 'string' && rec.entry.root.trim()) {
          const rootValid = (await hasNonEmptyPluginDirectory(rec.kimiHome, rec.entry.root))
            || (await hasNonEmptyPluginDirectory(effectiveHome, rec.entry.root));
          pluginResults.push({
            pluginId: spec.pluginId,
            displayName: spec.displayName,
            tier: spec.tier,
            installed: rootValid,
            enabled: rootValid,
            ok: rootValid,
            missingReason: rootValid ? null : 'broken_install_path',
            hasKimiPlugin: spec.hasKimiPlugin,
          });
          continue;
        }
        // manifest 缺少 root 时继续按真实 managed/skills 目录核验，严禁盲放行
      }

      let foundManaged = false;
      for (const kh of uniqueKimiHomes) {
        if (await hasNonEmptyPluginDirectory(kh, join(kh, 'plugins', 'managed', spec.pluginId))) {
          foundManaged = true;
          break;
        }
      }
      let foundSkills = false;
      if (!foundManaged) {
        for (const kh of uniqueKimiHomes) {
          if (await hasAnyValidSkillInDirs([join(kh, 'skills')], spec.skillSignatures, kh)) {
            foundSkills = true;
            break;
          }
        }
      }
      const ok = foundManaged || foundSkills;
      pluginResults.push({
        pluginId: spec.pluginId,
        displayName: spec.displayName,
        tier: spec.tier,
        installed: ok,
        enabled: ok,
        ok,
        missingReason: ok ? null : 'not_installed',
        hasKimiPlugin: spec.hasKimiPlugin,
      });
    }
  } else if (hostId === 'deepseek-harness') {
    const dshHome = resolve(
      typeof effectiveEnv?.DSH_HOME === 'string' && effectiveEnv.DSH_HOME.trim()
        ? effectiveEnv.DSH_HOME.trim()
        : join(effectiveHome, '.dsh'),
    );
    const dshAgentsHome = resolve(
      typeof effectiveEnv?.DSH_AGENTS_HOME === 'string' && effectiveEnv.DSH_AGENTS_HOME.trim()
        ? effectiveEnv.DSH_AGENTS_HOME.trim()
        : join(effectiveHome, '.agents'),
    );
    for (const spec of REQUIRED_WORKFLOW_PLUGINS) {
      const ok = (await hasAnyValidSkillInDirs([join(dshHome, 'skills')], spec.skillSignatures, dshHome))
        || (await hasAnyValidSkillInDirs([join(dshAgentsHome, 'skills')], spec.skillSignatures, dshAgentsHome));
      pluginResults.push({
        pluginId: spec.pluginId,
        displayName: spec.displayName,
        tier: spec.tier,
        installed: ok,
        enabled: ok,
        ok,
        missingReason: ok ? null : 'not_installed',
        hasKimiPlugin: spec.hasKimiPlugin,
      });
    }
  } else {
    for (const spec of REQUIRED_WORKFLOW_PLUGINS) {
      pluginResults.push({
        pluginId: spec.pluginId,
        displayName: spec.displayName,
        tier: spec.tier,
        installed: false,
        enabled: false,
        ok: false,
        missingReason: 'unsupported_host',
        hasKimiPlugin: spec.hasKimiPlugin,
      });
    }
  }

  const missingRequiredPlugins = pluginResults.filter(p => p.tier === 'required' && !p.ok);
  const missingRecommendedPlugins = pluginResults.filter(p => p.tier === 'recommended' && !p.ok);
  const missingRequiredCompanions = companionClis.filter(c => c.tier === 'required' && !c.available);

  let status = 'ready';
  if (missingRequiredPlugins.length > 0 || missingRequiredCompanions.length > 0) {
    status = 'missing_required';
  } else if (missingRecommendedPlugins.length > 0) {
    status = 'missing_recommended';
  }

  const missingSpecs = REQUIRED_WORKFLOW_PLUGINS.filter(spec =>
    pluginResults.some(r => r.pluginId === spec.pluginId && !r.ok),
  );
  const manualFallbackSteps = buildManualFallbackSteps(hostId, missingSpecs, missingRequiredCompanions);

  return {
    hostId,
    hostLabel,
    status,
    requiredMissingCount: missingRequiredPlugins.length,
    recommendedMissingCount: missingRecommendedPlugins.length,
    companionMissingCount: missingRequiredCompanions.length,
    plugins: pluginResults,
    companionClis,
    runtimeNotes,
    manualFallbackSteps,
  };
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SKIP_CHILD_DIRS = new Set([
  'node_modules', '.git', 'dist', '.cache', '.artifact-graph', '.artifacts',
  '.runs', '.skill-family-studio', '.release-skill', '.worktrees', '.tmp',
]);

async function exists(p) {
  try { await lstat(p); return true; } catch { return false; }
}

async function safeReadJson(absPath) {
  try {
    const st = await lstat(absPath);
    if (!st.isFile()) return null;
    const raw = await readFileContained(dirname(absPath), basename(absPath), { encoding: 'utf8' });
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function computePathDigest(absPath) {
  return createHash('sha256').update(String(absPath || ''), 'utf8').digest('hex').slice(0, 16);
}

async function scanImmediateChildRepos(dirReal) {
  const repos = [];
  let ents = [];
  try { ents = await readdir(dirReal, { withFileTypes: true }); } catch { return repos; }
  for (const e of ents.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!e.isDirectory() || e.name.startsWith('.') || SKIP_CHILD_DIRS.has(e.name)) continue;
    const childDir = join(dirReal, e.name);
    if (await exists(join(childDir, 'artifact-graph.config.yaml'))) {
      repos.push(childDir);
      continue;
    }
    let subEnts = [];
    try { subEnts = await readdir(childDir, { withFileTypes: true }); } catch { continue; }
    for (const se of subEnts.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!se.isDirectory() || se.name.startsWith('.') || SKIP_CHILD_DIRS.has(se.name)) continue;
      const grand = join(childDir, se.name);
      if (await exists(join(grand, 'artifact-graph.config.yaml'))) repos.push(grand);
    }
  }
  return repos;
}

async function detectPlanFiles(rootReal) {
  const candidates = [];
  const checkNames = new Set(['plan.md', 'execution-plan.md', 'execution_plan.md', 'tasks.json', 'plan.json']);
  for (const relDir of ['', 'artifacts', 'docs', '.runs']) {
    const dir = relDir ? join(rootReal, relDir) : rootReal;
    let ents = [];
    try { ents = await readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (!e.isFile()) continue;
      const low = e.name.toLowerCase();
      if (checkNames.has(low) || /plan\.(?:md|json|csv)$/i.test(low)) {
        candidates.push(relDir ? `${relDir}/${e.name}` : e.name);
      }
    }
  }
  return candidates.slice(0, 12);
}

async function detectFleetAvailability(env = process.env) {
  const home = env?.HOME || homedir();
  const brainDir = env?.STUDIO_ANTIGRAVITY_BRAIN_DIR || join(home, '.gemini', 'antigravity', 'brain');
  const claudeDir = env?.STUDIO_CLAUDE_PROJECTS_DIR || join(home, '.claude', 'projects');
  const codexDir = env?.STUDIO_CODEX_SESSIONS_DIR || join(home, '.codex', 'sessions');
  const countEntries = async dir => {
    try {
      const ents = await readdir(dir, { withFileTypes: true });
      return ents.filter(e => e.isDirectory() && !e.name.startsWith('.')).length;
    } catch {
      return 0;
    }
  };
  const [antigravity, claude, codex] = await Promise.all([
    countEntries(brainDir),
    countEntries(claudeDir),
    countEntries(codexDir),
  ]);
  return { antigravity, claude, codex, hasAny: antigravity + claude + codex > 0 };
}

export async function inspectSetup({ root = '.', env = process.env } = {}) {
  const resolved = resolve(root);
  let rootReal = resolved;
  let rootExists = true;
  try {
    rootReal = await realpath(resolved);
  } catch {
    rootExists = false;
  }

  const hasArtifactGraph = rootExists && await exists(join(rootReal, 'artifact-graph.config.yaml'));
  const hasPortfolioFile = rootExists && await exists(join(rootReal, 'artifacts/portfolio-allocations.json'));
  const hasUpstreamFile = rootExists && await exists(join(rootReal, 'artifacts/upstream-bindings.json'));
  const hasVersionLock = rootExists && await exists(join(rootReal, 'artifacts/traceability-version-lock.json'));
  const studioCfg = rootExists
    ? await loadStudioWorkspaceConfig(rootReal)
    : { hasConfig: false, role: null, title: null, scanRoots: null, groupLabels: {}, collections: [] };

  let role = 'uninitialized';
  let roleLabel = '未初始化目录';
  if (hasArtifactGraph) {
    if (hasPortfolioFile || studioCfg.role === 'portfolio') {
      role = 'portfolio';
      roleLabel = '高阶规划仓';
    } else if (hasUpstreamFile) {
      role = 'subproject';
      roleLabel = '子技能项目';
    } else {
      role = 'standalone';
      roleLabel = '单技能族仓';
    }
  } else if (rootExists) {
    const children = await scanImmediateChildRepos(rootReal);
    if (children.length > 0) {
      role = 'workspace-parent';
      roleLabel = '多仓工作区父目录';
    }
  }

  const relatedRepos = [];
  const seenRelated = new Set([rootReal]);
  const pushRelated = async (absDir, relation, relationLabel) => {
    let real;
    try { real = await realpath(absDir); } catch { return; }
    if (seenRelated.has(real) || !(await exists(join(real, 'artifact-graph.config.yaml')))) return;
    seenRelated.add(real);
    const meta = await readQuickRepoMeta(real);
    relatedRepos.push({
      name: basename(real),
      group: basename(dirname(real)),
      groupLabel: resolveGroupLabel(basename(dirname(real)), studioCfg.groupLabels),
      relation,
      relationLabel,
      role: meta.repoRole,
      roleLabel: meta.repoRoleLabel,
      relPath: relative(rootReal, real).split('\\').join('/') || '.',
      pathDigest: computePathDigest(real),
    });
  };

  if (hasPortfolioFile) {
    const portDoc = await safeReadJson(join(rootReal, 'artifacts/portfolio-allocations.json'));
    for (const item of portDoc?.items ?? []) {
      for (const al of item?.allocations ?? []) {
        if (al?.targetRepo) await pushRelated(resolve(rootReal, al.targetRepo), 'downstream', '下游承接子仓');
      }
    }
  }
  if (hasUpstreamFile) {
    const upDoc = await safeReadJson(join(rootReal, 'artifacts/upstream-bindings.json'));
    if (upDoc?.upstreamPortfolio) {
      await pushRelated(resolve(rootReal, upDoc.upstreamPortfolio), 'upstream', '上游高阶规划仓');
    }
  }

  const parentDir = resolve(rootReal, '..');
  let tmpReal = tmpdir();
  try { tmpReal = await realpath(tmpReal); } catch {}
  const safeParent = rootExists && rootReal !== '/' && parentDir !== '/' && parentDir !== tmpReal && parentDir !== dirname(tmpReal);
  const siblingCandidates = [];
  if (role === 'workspace-parent') {
    for (const c of await scanImmediateChildRepos(rootReal)) {
      await pushRelated(c, 'child', '旗下子仓');
    }
  } else if (safeParent) {
    for (const sib of await scanImmediateChildRepos(parentDir)) {
      if (sib !== rootReal) siblingCandidates.push(sib);
    }
  }

  const planFiles = rootExists ? await detectPlanFiles(rootReal) : [];
  const runtimeRegExists = rootExists && (
    await exists(join(rootReal, '.skill-family-studio/runtime-registry.json'))
    || await exists(join(rootReal, '.artifacts/runtime-monitor/registry.json'))
    || await exists(join(rootReal, '.runs'))
  );
  const fleetDetected = await detectFleetAvailability(env);

  const hasLinkedUpDown = relatedRepos.some(r => r.relation === 'upstream' || r.relation === 'downstream');
  const isMultiRepoContext = hasLinkedUpDown || role === 'workspace-parent';
  const needsUserChoice = !studioCfg.hasConfig && isMultiRepoContext;
  const recommendedMode = studioCfg.hasConfig || isMultiRepoContext ? 'related-suite' : 'single-repo';
  const relatedScanParents = new Set();
  for (const rel of relatedRepos) {
    if (rel.relation === 'upstream' || rel.relation === 'downstream') {
      const targetAbs = resolve(rootReal, rel.relPath);
      const relParent = relative(rootReal, dirname(targetAbs)).split('\\').join('/') || '.';
      relatedScanParents.add(relParent);
    }
  }
  const defaultMultiScanRoots = relatedScanParents.size > 0
    ? [...relatedScanParents].join(',')
    : (role === 'workspace-parent' ? '.' : '..');
  const recommendedScanRoots = recommendedMode === 'single-repo' && !studioCfg.hasConfig
    ? 'none'
    : (studioCfg.scanRoots?.length
      ? studioCfg.scanRoots.map(p => relative(rootReal, p).split('\\').join('/') || '.').join(',')
      : (isMultiRepoContext ? defaultMultiScanRoots : 'none'));

  const recommendedTab = (hasPortfolioFile || hasUpstreamFile) ? 'review' : (hasArtifactGraph ? 'graph' : (runtimeRegExists || planFiles.length ? 'runtime' : 'guide'));
  const scanFlag = recommendedScanRoots === 'none'
    ? ' --scan-roots none'
    : (!studioCfg.hasConfig && recommendedScanRoots && recommendedScanRoots !== '..'
      ? ` --scan-roots ${recommendedScanRoots}`
      : '');
  const recommendedCommand = `npx skill-family-studio ensure --root . --port 57630 --tab ${recommendedTab}${scanFlag}`;

  const choicePrompt = needsUserChoice
    ? {
        question: hasLinkedUpDown
          ? `检测到当前仓库已与 ${relatedRepos.length} 个上下游仓库绑定，尚未建立 .studio-workspace.json，希望如何打开控制台？`
          : `检测到当前目录下还有 ${role === 'workspace-parent' ? relatedRepos.length : siblingCandidates.length} 个相邻技能族仓库，希望聚焦当前仓还是组套查看？`,
        options: [
          {
            id: 'single',
            label: '1. 仅聚焦当前仓（界面最清爽）',
            description: '只加载本仓制品与版本锁，不混入父目录其他仓库。',
            command: `npx skill-family-studio ensure --root . --port 57630 --tab ${recommendedTab} --scan-roots none`,
          },
          {
            id: 'related',
            label: `2. 自动纳入关联${hasLinkedUpDown ? '上下游' : '兄弟'}仓（支持跨仓互跳）`,
            description: '同时生成推荐 .studio-workspace.json 边界并打开跨仓对照视图。',
            action: 'init-workspace --mode related',
          },
          {
            id: 'custom',
            label: '3. 指定业务域扫描目录并写好 .studio-workspace.json',
            description: '由智能体按你的目录路径配置 scanRoots 与分组名称。',
            action: 'init-workspace --mode custom --scan-roots <dirs>',
          },
        ],
      }
    : null;

  return {
    schemaVersion: 1,
    ok: rootExists,
    rootName: basename(rootReal),
    pathDigest: computePathDigest(rootReal),
    role,
    roleLabel,
    hasArtifactGraph,
    hasStudioConfig: studioCfg.hasConfig,
    hasPortfolioFile,
    hasUpstreamFile,
    hasVersionLock,
    siblingCount: siblingCandidates.length,
    relatedRepos,
    runtimeDetected: {
      hasRuntimeFiles: runtimeRegExists,
      planFilesCount: planFiles.length,
      planFiles,
    },
    fleetDetected,
    recommendedMode,
    recommendedTab,
    recommendedScanRoots,
    recommendedCommand: sanitizePublicText(recommendedCommand),
    needsUserChoice,
    choicePrompt,
  };
}

export async function initWorkspaceConfig({
  root = '.',
  mode = 'single',
  scanRoots = null,
  groupLabels = null,
  title = null,
  role = null,
} = {}) {
  const rootReal = await realpath(resolve(root));
  const setup = await inspectSetup({ root: rootReal });

  let resolvedScanRoots = [];
  if (Array.isArray(scanRoots) && scanRoots.length > 0) {
    resolvedScanRoots = scanRoots.map(s => String(s).trim()).filter(Boolean);
  } else if (typeof scanRoots === 'string' && scanRoots.trim() && scanRoots.trim() !== 'none') {
    resolvedScanRoots = scanRoots.split(',').map(s => s.trim()).filter(Boolean);
  } else if (mode === 'related') {
    const parents = new Set();
    for (const rel of setup.relatedRepos) {
      const targetAbs = resolve(rootReal, rel.relPath);
      const relParent = relative(rootReal, dirname(targetAbs)).split('\\').join('/') || '.';
      parents.add(relParent);
    }
    resolvedScanRoots = parents.size > 0 ? [...parents] : (setup.role === 'workspace-parent' ? ['.'] : ['..']);
  } else if (mode === 'single') {
    resolvedScanRoots = ['.'];
  } else {
    resolvedScanRoots = ['..'];
  }

  const safeLabels = {};
  if (groupLabels && typeof groupLabels === 'object' && !Array.isArray(groupLabels)) {
    for (const [k, v] of Object.entries(groupLabels)) {
      if (!FORBIDDEN_KEYS.has(k) && typeof v === 'string' && v.trim()) safeLabels[k] = v.trim();
    }
  }

  const cfg = {
    schemaVersion: '1.0',
    role: role || (setup.role === 'portfolio' ? 'portfolio' : 'workspace'),
    title: title || `${basename(rootReal)} 工作区`,
    scanRoots: resolvedScanRoots,
    ...(Object.keys(safeLabels).length > 0 ? { groupLabels: safeLabels } : {}),
  };

  await mkdir(rootReal, { recursive: true });
  await writeFileAtomic(rootReal, '.studio-workspace.json', `${JSON.stringify(cfg, null, 2)}\n`);
  return {
    ok: true,
    configPath: '.studio-workspace.json',
    config: cfg,
  };
}

/**
 * 全场景进门前置环境就绪度探测：
 * 统一汇总本地受支持智能体 CLI 可用态与当前项目/目录配置状态。
 */
export async function inspectPreEntryReadiness({
  root = '.',
  env = process.env,
  homeDir = undefined,
  effectiveHostId = null,
  customPaths = {},
  probeHostsFn = null,
  disableGlobalFallbacks = false,
} = {}) {
  const effectiveEnv = env && typeof env === 'object' ? env : process.env;
  const effectiveHome = typeof homeDir === 'string' && homeDir.trim()
    ? resolve(homeDir.trim())
    : (typeof effectiveEnv?.HOME === 'string' && effectiveEnv.HOME.trim()
      ? resolve(effectiveEnv.HOME.trim())
      : homedir());

  const [setup, cliProbes] = await Promise.all([
    inspectSetup({ root, env: effectiveEnv }),
    (typeof probeHostsFn === 'function'
      ? probeHostsFn({ customPaths, homeDir: effectiveHome, env: effectiveEnv, disableGlobalFallbacks })
      : (disableGlobalFallbacks || effectiveEnv?.STUDIO_DISABLE_GLOBAL_HOST_FALLBACKS === '1'
        ? probeHostsIsolated({ homeDir: effectiveHome, env: effectiveEnv, disableGlobalFallbacks: true })
        : probeAvailableHosts({ customPaths, homeDir: effectiveHome, env: effectiveEnv }))).catch(() => []),
  ]);

  const hostList = Array.isArray(cliProbes) ? cliProbes : [];
  const availableCliHosts = hostList.filter(h => h && h.available);
  const hasAvailableCli = availableCliHosts.length > 0;

  const resolvedHostId = hasAvailableCli
    ? (effectiveHostId && availableCliHosts.some(h => h.hostId === effectiveHostId)
        ? effectiveHostId
        : availableCliHosts[0].hostId)
    : null;

  const pluginClosure = await inspectHostWorkflowPlugins({
    hostId: resolvedHostId,
    homeDir: effectiveHome,
    env: effectiveEnv,
    workspaceRoot: root,
    disableGlobalFallbacks,
  });

  const needsPluginAttention = pluginClosure.status === 'missing_required';
  const healthy = hasAvailableCli && !needsPluginAttention;
  const engineReady = hasAvailableCli;
  const degraded = false;

  let readinessKind = 'ready';
  if (!hasAvailableCli && setup.role === 'uninitialized') {
    readinessKind = 'no_engine_and_unconfigured';
  } else if (!hasAvailableCli) {
    readinessKind = 'no_engine';
  } else if (needsPluginAttention) {
    readinessKind = 'missing_required_plugins';
  } else if (setup.role === 'uninitialized') {
    readinessKind = 'unconfigured_project';
  }

  const installGuidance = hasAvailableCli
    ? null
    : {
        summary: '当前本机尚未检测到可驱动的智能体，可直接点击「一键安装缺失组件」完成安装，或在安装并登录后点「重新检测」。',
        supportedHosts: [
          {
            hostId: 'claude-code',
            label: 'Claude Code',
            cliBinary: 'claude',
            oneClickSupported: true,
            installHint: '支持确认后一键安装 Claude Code，装完完成一次账号登录即可使用',
          },
          {
            hostId: 'codex',
            label: 'Codex',
            cliBinary: 'codex',
            oneClickSupported: true,
            installHint: '支持确认后一键安装 OpenAI Codex，装完完成一次账号登录即可使用',
          },
          {
            hostId: 'kimi-code',
            label: 'Kimi Code',
            cliBinary: 'kimi',
            oneClickSupported: false,
            installHint: '按官方说明安装 Kimi Code 并登录后，点「重新检测」',
          },
          {
            hostId: 'deepseek-harness',
            label: 'DeepSeek Harness (DSH)',
            cliBinary: 'dsh',
            oneClickSupported: false,
            installHint: '安装 @deepseek-ai/dsh（需另备 Node >= 24.9）后点「重新检测」',
          },
        ],
      };

  return {
    ok: true,
    readinessKind,
    healthy,
    degraded,
    engineReady,
    hasAvailableCli,
    needsAttention: !hasAvailableCli || needsPluginAttention,
    recommendedEngine: resolvedHostId,
    installGuidance,
    pluginClosure,
    cliHosts: hostList,
    availableCliHosts,
    fleetDetected: setup.fleetDetected,
    projectConfig: {
      ok: setup.ok,
      rootName: setup.rootName,
      pathDigest: setup.pathDigest,
      role: setup.role,
      roleLabel: setup.roleLabel,
      hasArtifactGraph: setup.hasArtifactGraph,
      hasStudioConfig: setup.hasStudioConfig,
      hasPortfolioFile: setup.hasPortfolioFile,
      hasUpstreamFile: setup.hasUpstreamFile,
      hasVersionLock: setup.hasVersionLock,
      recommendedMode: setup.recommendedMode,
      recommendedTab: setup.recommendedTab,
      recommendedScanRoots: setup.recommendedScanRoots,
      needsUserChoice: setup.needsUserChoice,
    },
    setup,
  };
}
