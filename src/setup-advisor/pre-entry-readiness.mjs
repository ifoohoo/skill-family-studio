// @requirement REQ-STUDIO-019
// @feature STU006
// @feature STU004
// @feature STU022
// @scenario S-027

// 进门前置环境就绪度探测：聚合本机智能体 CLI、扩展闭包与项目角色状态。

import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { INSTALL_GUIDANCE_SUPPORTED_HOSTS } from './constants.mjs';
import { inspectHostWorkflowPlugins, probeAvailableHosts, probeHostsIsolated } from './host-probes.mjs';
import { inspectSetup } from './workspace-setup.mjs';

/**
 * 全场景进门前置环境就绪度探测：
 * 统一汇总本地受支持智能体 CLI 可用态与当前项目/目录配置状态。
 */
export async function inspectPreEntryReadiness({
  root = '.',
  env = process.env,
  homeDir = undefined,
  effectiveHostId = null,
  preferredHostId = null,
  cliEnvInitScript = null,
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
      ? probeHostsFn({ customPaths, homeDir: effectiveHome, env: effectiveEnv, disableGlobalFallbacks, cliEnvInitScript })
      : (disableGlobalFallbacks || effectiveEnv?.STUDIO_DISABLE_GLOBAL_HOST_FALLBACKS === '1'
        ? probeHostsIsolated({ homeDir: effectiveHome, env: effectiveEnv, disableGlobalFallbacks: true, cliEnvInitScript })
        : probeAvailableHosts({ customPaths, homeDir: effectiveHome, env: effectiveEnv, cliEnvInitScript }))).catch(() => []),
  ]);

  const hostList = Array.isArray(cliProbes) ? cliProbes : [];
  const availableCliHosts = hostList.filter(h => h && h.available);
  const hasAvailableCli = availableCliHosts.length > 0;

  const preferredRaw = String(preferredHostId ?? 'auto').trim().toLowerCase();
  const priority = ['claude-code', 'codex', 'antigravity', 'deepseek-harness', 'kimi-code'];
  let resolvedHostId = null;
  if (hasAvailableCli) {
    if (preferredRaw && preferredRaw !== 'auto') {
      resolvedHostId = availableCliHosts.some(h => h.hostId === preferredRaw) ? preferredRaw : null;
    } else if (effectiveHostId && availableCliHosts.some(h => h.hostId === effectiveHostId)) {
      resolvedHostId = effectiveHostId;
    } else {
      for (const id of priority) {
        if (availableCliHosts.some(h => h.hostId === id)) { resolvedHostId = id; break; }
      }
      if (!resolvedHostId) resolvedHostId = availableCliHosts[0].hostId || null;
    }
  }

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
        supportedHosts: INSTALL_GUIDANCE_SUPPORTED_HOSTS.map(item => ({ ...item })),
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
    hostResolvedFrom: preferredRaw && preferredRaw !== 'auto' ? 'explicit' : 'auto',
    preferredHostId: preferredRaw && preferredRaw !== 'auto' ? preferredRaw : 'auto',
    preferredHostUnavailable: Boolean(preferredRaw && preferredRaw !== 'auto' && !resolvedHostId),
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
