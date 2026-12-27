// @requirement REQ-STUDIO-019
// @feature STU006
// @feature STU004
// @feature STU022
// @scenario S-027

// 本机宿主可执行探针与四类宿主工作流扩展只读闭包检测。

import { existsSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { probeAvailableHosts as pkgProbeAvailableHosts } from 'skill-family-execution-driver';
import { HOST_DISPLAY_LABELS, MANAGED_HOST_BINS, REQUIRED_WORKFLOW_PLUGINS } from './constants.mjs';
import {
  hasAnyValidSkillInDirs,
  hasNonEmptyPluginDirectory,
  hasThreeLevelPluginCache,
  isExecutableAvailable,
  isPathContainedInBase,
  isSafeSingleSegment,
  safeReadBoundedJson,
  safeReadBoundedText,
} from './fs-helpers.mjs';

let cachedSetupProbeHosts = null;
let cachedSetupCliEnvLoader = null;
export async function probeAvailableHosts(opts) {
  if (!cachedSetupProbeHosts) {
    try {
      const localPath = fileURLToPath(new URL('../../../execution-driver/src/index.mjs', import.meta.url));
      if (existsSync(localPath)) {
        const localMod = await import(pathToFileURL(localPath).href);
        if (typeof localMod?.probeAvailableHosts === 'function') {
          cachedSetupProbeHosts = localMod.probeAvailableHosts;
          cachedSetupCliEnvLoader = typeof localMod?.loadEnvFromCliInitScript === 'function' ? localMod.loadEnvFromCliInitScript : null;
        }
      }
    } catch {}
    if (!cachedSetupProbeHosts) {
      cachedSetupProbeHosts = pkgProbeAvailableHosts;
    }
  }
  return cachedSetupProbeHosts(opts);
}

export async function probeHostsIsolated({ homeDir, env = process.env, disableGlobalFallbacks = false, cliEnvInitScript = null } = {}) {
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
    return probeAvailableHosts({ homeDir: effectiveHome, env: effectiveEnv, cliEnvInitScript }).catch(() => []);
  }
  const probeEnv = { ...effectiveEnv };
  if (typeof cliEnvInitScript === 'string' && cliEnvInitScript.trim()) {
    try {
      if (!cachedSetupProbeHosts) await probeAvailableHosts({ homeDir: effectiveHome, env: effectiveEnv });
      if (typeof cachedSetupCliEnvLoader === 'function') {
        const loaded = cachedSetupCliEnvLoader(cliEnvInitScript, { homeDir: effectiveHome, baseEnv: effectiveEnv });
        if (loaded?.ok && loaded.envVars && typeof loaded.envVars === 'object') {
          for (const [key, val] of Object.entries(loaded.envVars)) {
            if (key === 'PATH' && probeEnv.PATH) probeEnv.PATH = `${val}${process.platform === 'win32' ? ';' : ':'}${probeEnv.PATH}`;
            else probeEnv[key] = val;
          }
        }
      }
    } catch {}
  }
  const results = [];
  for (const item of MANAGED_HOST_BINS) {
    const found = await isExecutableAvailable(item.bin, {
      homeDir: effectiveHome,
      env: probeEnv,
      disableGlobalFallbacks: true,
    });
    results.push({
      hostId: item.hostId,
      available: found,
      version: found ? 'sandbox' : null,
      runtimeReady: found,
      executableSha256: null,
      localConfigPresent: false,
      stale_ok: false,
    });
  }
  return results;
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

async function inspectClaudePlugins({ effectiveEnv, effectiveHome, workspaceReal }) {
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

  const pluginResults = [];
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
  return pluginResults;
}

async function inspectCodexPlugins({ effectiveEnv, effectiveHome }) {
  const codexHome = resolve(
    typeof effectiveEnv?.CODEX_HOME === 'string' && effectiveEnv.CODEX_HOME.trim()
      ? effectiveEnv.CODEX_HOME.trim()
      : join(effectiveHome, '.codex'),
  );
  const configToml = await safeReadBoundedText(join(codexHome, 'config.toml'), codexHome);
  const disabledSet = parseCodexDisabledPluginsFromToml(configToml);
  const cacheDir = join(codexHome, 'plugins', 'cache');

  const pluginResults = [];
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
  return pluginResults;
}

async function inspectKimiPlugins({ effectiveEnv, effectiveHome }) {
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

  const pluginResults = [];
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
  return pluginResults;
}

async function inspectDshPlugins({ effectiveEnv, effectiveHome }) {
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
  const pluginResults = [];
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
  return pluginResults;
}

async function inspectAntigravityPlugins({ effectiveHome }) {
  const geminiConfigDir = join(effectiveHome, '.gemini', 'config');
  const geminiPluginsDir = join(geminiConfigDir, 'plugins');
  const agentsSkillsDir = join(effectiveHome, '.agents', 'skills');
  const agySkillsDir = join(effectiveHome, '.gemini', 'antigravity', 'skills');
  const pluginResults = [];
  for (const spec of REQUIRED_WORKFLOW_PLUGINS) {
    const pluginDir = join(geminiPluginsDir, spec.pluginId);
    const pluginDirExists = existsSync(pluginDir)
      && (await hasAnyValidSkillInDirs([join(pluginDir, 'skills')], spec.skillSignatures, effectiveHome).catch(() => false)
        || existsSync(join(pluginDir, 'plugin.json'))
        || existsSync(join(pluginDir, '.claude-plugin', 'plugin.json'))
        || existsSync(join(pluginDir, 'skills')));
    const inSkills = !pluginDirExists
      ? (await hasAnyValidSkillInDirs([agentsSkillsDir], spec.skillSignatures, effectiveHome))
        || (await hasAnyValidSkillInDirs([agySkillsDir], spec.skillSignatures, effectiveHome))
      : false;
    const ok = Boolean(pluginDirExists || inSkills);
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
  return pluginResults;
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
    runtimeNotes.push('DeepSeek Harness（dsh）运行需 Node >= 24.9，请与 Studio 所需的 Node 22.x 分别通过 fnm/nvm 并存配置。');
  }

  let pluginResults;
  if (hostId === 'claude-code') {
    pluginResults = await inspectClaudePlugins({ effectiveEnv, effectiveHome, workspaceReal });
  } else if (hostId === 'codex') {
    pluginResults = await inspectCodexPlugins({ effectiveEnv, effectiveHome });
  } else if (hostId === 'kimi-code') {
    pluginResults = await inspectKimiPlugins({ effectiveEnv, effectiveHome });
  } else if (hostId === 'deepseek-harness') {
    pluginResults = await inspectDshPlugins({ effectiveEnv, effectiveHome });
  } else if (hostId === 'antigravity') {
    pluginResults = await inspectAntigravityPlugins({ effectiveHome });
  } else {
    pluginResults = REQUIRED_WORKFLOW_PLUGINS.map(spec => ({
      pluginId: spec.pluginId,
      displayName: spec.displayName,
      tier: spec.tier,
      installed: false,
      enabled: false,
      ok: false,
      missingReason: 'unsupported_host',
      hasKimiPlugin: spec.hasKimiPlugin,
    }));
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
