// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-022
// @feature STU001
// @feature STU002
// @feature STU003
// @feature STU005
// @feature STU006
// @feature STU008
// @feature STU010
// @feature STU011
// @feature STU012
// @feature STU013
// @feature STU014
// @feature STU015
// @feature STU016
// @feature STU017
// @feature STU018
// @feature STU019
// @feature STU020
// @feature STU021
// @feature STU022
// @feature STU024
// @scenario S-015
// @scenario S-016
// @scenario S-017
// @scenario S-019
// @scenario S-020
// @scenario S-021
// @scenario S-022
// @scenario S-023
// @scenario S-024
// @scenario S-025
// @scenario S-026
// @scenario S-027
// @scenario S-029

/**
 * Studio CLI 快照导出（collectStudioSnapshot）与运行环境自检（runStudioDoctor）。
 */

import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { inspectRepoAlignment } from '../alignment-inspector.mjs';
import { discoverStudioRepos, inspectProjectRepo } from '../ecosystem.mjs';
import { loadLifecycleSummary } from '../lifecycle-inspector.mjs';
import { buildStudioReviewSummary, qualifyRepoTargetId, readStudioReviewStore } from '../review-state.mjs';
import { collectStudioRuntimeView } from '../runtime-bridge.mjs';
import { resolveStudioRuntimeLayout } from '../runtime-store.mjs';
import { inspectPreEntryReadiness } from '../setup-advisor.mjs';
import { inspectGuardStatus } from '../guard/guard-cli.mjs';
import { UI_DIR, loadExecutionDriverMod, maskDeepStringsWithSecrets } from './http-security.mjs';

export async function collectStudioSnapshot({
  root = '.',
  scanRoots,
  repo = null,
  reviewsPath = undefined,
  runtimeRegistryPath = undefined,
  homeDir = undefined,
  runtimeBaseDir = null,
  hostHomeDir = null,
  env = process.env,
} = {}) {
  const resolvedRoot = resolve(root);
  const rootReal = await realpath(resolvedRoot).catch(() => resolvedRoot);
  const emptyScanDir = await mkdtemp(join(tmpdir(), 'sfs-snap-'));
  const effectiveHomeDir = homeDir ?? null;
  try {
    const snapLayout = await resolveStudioRuntimeLayout({
      workspaceRoot: rootReal,
      homeDir: effectiveHomeDir,
      runtimeBaseDir,
    }).catch(() => null);
    const catalog = await discoverStudioRepos(resolvedRoot, {
      scanRoots,
      env,
      homeDir: effectiveHomeDir,
      runtimeBaseDir,
    });
    const targetRepoId = repo || catalog.primaryRepoId;
    const record = targetRepoId ? catalog.byId.get(targetRepoId) : null;
    const inspected = record
      ? await inspectProjectRepo(record, emptyScanDir, { runtimeDir: snapLayout?.runtimeDir || null })
      : null;
    const alignment = record ? await inspectRepoAlignment(record, catalog) : null;
    const legacyHit = [...catalog.byId.values()].find(r => existsSync(join(r.realPath, 'artifacts/reviews/workbench-reviews.json')))
      || [...catalog.byId.values()].find(r => r.repoRole === 'portfolio')
      || null;
    const store = await readStudioReviewStore(resolvedRoot, {
      reviewsPath,
      homeDir: effectiveHomeDir,
      runtimeBaseDir,
      legacyFallbackRoot: legacyHit?.realPath ?? null,
      defaultPrimaryRepoId: legacyHit?.id ?? catalog.primaryRepoId ?? null,
    });
    const itemMetaByTarget = new Map();
    const snapItems = Array.isArray(inspected?.publicSnapshot?.reviewItems) ? inspected.publicSnapshot.reviewItems : [];
    if (record?.id) {
      for (const it of snapItems) {
        try {
          const qt = qualifyRepoTargetId(record.id, it.target || it.uid);
          itemMetaByTarget.set(qt, {
            title: it.title || '',
            summary: it.summary || '',
            typeLabel: it.typeLabel || '',
            contentSha256: it.contentSha256 || null,
          });
        } catch {}
      }
    }
    const reviewSummary = buildStudioReviewSummary(store, { repos: catalog.repos, itemMetaByTarget });
    const runtime = await collectStudioRuntimeView({
      root: resolvedRoot,
      catalog,
      selectedRepoId: targetRepoId,
      registryPath: runtimeRegistryPath,
      homeDir: effectiveHomeDir,
      runtimeBaseDir,
    });
    const lifecycle = await loadLifecycleSummary({ root: resolvedRoot, catalog, repoId: record?.id || targetRepoId || null });
    return {
      schemaVersion: 1,
      kind: 'skill-family-studio.snapshot',
      ok: true,
      generatedAt: new Date().toISOString(),
      ecosystem: {
        available: catalog.available,
        count: catalog.count,
        primaryRepoId: catalog.primaryRepoId,
        repos: catalog.repos,
      },
      lifecycle: {
        available: lifecycle.available,
        subject: lifecycle.subject || null,
      },
      selectedRepo: inspected ? inspected.publicSnapshot : null,
      alignment,
      reviewSummary: {
        counts: reviewSummary.counts,
        repos: reviewSummary.repos,
        unresolvedAnnotations: reviewSummary.unresolvedAnnotations,
      },
      runtime: {
        foundationVersion: runtime.foundationVersion,
        kpi: runtime.kpi,
        currentRepoHasRuntime: runtime.currentRepoHasRuntime,
        targetsCount: runtime.targets?.length ?? 0,
      },
    };
  } finally {
    await rm(emptyScanDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function runStudioDoctor({ root = '.', scanRoots, homeDir = undefined, runtimeBaseDir = null, env = process.env } = {}) {
  const checks = [];
  const nodeVer = process.versions.node;
  const [maj, min, pat] = nodeVer.split('.').map(Number);
  const nodeOk = maj === 22 && (min > 22 || (min === 22 && pat >= 2));
  checks.push({
    id: 'node-runtime',
    ok: nodeOk,
    i18nKey: 'server.error.server_diagnostics_1', i18nParams: { p1: nodeVer }, detail: `Node.js v${nodeVer}（要求 >=22.22.2 <23）`,
  });

  const cssRaw = await readFile(join(UI_DIR, 'studio.css'), 'utf8');
  const cssClean = cssRaw.replaceAll('http://www.w3.org/2000/svg', '');
  const offlineOk = !/https?:\/\/|@import\s+url\(/i.test(cssClean) && !/max-width\s*:\s*1440px/i.test(cssRaw);
  checks.push({
    id: 'offline-widescreen-ui',
    ok: offlineOk,
    ...(offlineOk
      ? { i18nKey: 'server.error.doctor_ui_offline_ok', i18nParams: {} }
      : { i18nKey: 'server.error.doctor_ui_offline_failed', i18nParams: {} }),
    detail: offlineOk ? '离线样式校验通过（零外网请求、零 1440px 锁宽限制）' : '样式存在外网引用或残余锁宽限制',
  });

  const execDriverMod = await loadExecutionDriverMod().catch(() => ({}));
  const [catalog, rawPreEntry, persistentTransports, guardInfo] = await Promise.all([
    discoverStudioRepos(resolve(root), { scanRoots, env, homeDir: homeDir ?? null, runtimeBaseDir }),
    inspectPreEntryReadiness({ root: resolve(root), env, homeDir }).catch(() => null),
    typeof execDriverMod.probePersistentTransportCapabilities === 'function'
      ? execDriverMod.probePersistentTransportCapabilities(['deepseek-harness', 'kimi-code', 'codex', 'claude-code'], { env, homeDir }).catch(() => [])
      : Promise.resolve([]),
    inspectGuardStatus({ root: resolve(root), homeDir }).catch(() => null),
  ]);
  const preEntryReadiness = rawPreEntry
    ? maskDeepStringsWithSecrets(rawPreEntry, [], 'intranet_private')
    : null;
  const pluginClosure = preEntryReadiness?.pluginClosure || null;
  checks.push({
    id: 'ecosystem-discovery',
    ok: true,
    i18nKey: 'server.error.server_diagnostics_2', i18nParams: { p1: catalog.count }, detail: `已发现 ${catalog.count} 座带制品图配置的仓库`,
  });
  if (Array.isArray(persistentTransports) && persistentTransports.length > 0) {
    const summaryText = persistentTransports
      .map(p => `${p.hostId}:${p.available ? (p.persistentSupported ? p.transportMode : 'oneshot_resume_fallback') : 'unavailable'}`)
      .join(', ');
    checks.push({
      id: 'persistent-cli-transports',
      ok: true,
      i18nKey: 'server.error.server_diagnostics_3', i18nParams: { p1: summaryText }, detail: `多 CLI 双向持久会话探查（只读 --help）：${summaryText}`,
    });
  }

  const guardOk = Boolean(guardInfo?.ok);
  const guardStatus = guardInfo?.status || (guardOk ? 'managed_node_guard_active' : 'not_installed');
  const guardInstallHint = '请在人类原生终端运行：skill-family-studio guard install --confirm-human-terminal';
  let guardSeverity = 'blocking';
  if (guardStatus === 'not_installed') {
    const hasConfiguredSupportRepo = (catalog.repos || []).some(
      r => r && r.configStatus !== 'unconfigured' && r.repoTier === 'support',
    );
    guardSeverity = hasConfiguredSupportRepo ? 'blocking' : 'advisory';
  }
  let guardDetail;
  if (guardOk) {
    guardDetail = guardInfo?.detail || `治理门禁守卫已激活（${guardStatus}）`;
  } else if (guardStatus === 'legacy_python_guard') {
    guardDetail = `检测到旧版 Python 守卫（${guardStatus}），请升级为托管 Node 守卫；${guardInstallHint}`;
  } else if (guardStatus === 'drifted_node_guard') {
    guardDetail = `托管 Node 守卫配置或脚本已漂移（${guardStatus}），请重新安装对齐；${guardInstallHint}`;
  } else if (guardStatus === 'not_installed') {
    guardDetail = `尚未安装治理门禁守卫（${guardStatus}）；${guardInstallHint}`;
  } else {
    guardDetail = `${guardInfo?.detail || `治理门禁守卫状态异常（${guardStatus}）`}；${guardInstallHint}`;
  }
  let guardI18nProps;
  if (guardOk) {
    guardI18nProps = guardInfo?.detail
      ? { i18nKey: 'server.error.dynamic_detail', i18nParams: { detail: guardDetail } }
      : { i18nKey: 'server.error.doctor_guard_active', i18nParams: { status: guardStatus } };
  } else if (guardStatus === 'legacy_python_guard') {
    guardI18nProps = { i18nKey: 'server.error.doctor_guard_legacy_python', i18nParams: { status: guardStatus, hint: guardInstallHint } };
  } else if (guardStatus === 'drifted_node_guard') {
    guardI18nProps = { i18nKey: 'server.error.doctor_guard_drifted_node', i18nParams: { status: guardStatus, hint: guardInstallHint } };
  } else if (guardStatus === 'not_installed') {
    guardI18nProps = { i18nKey: 'server.error.doctor_guard_not_installed', i18nParams: { status: guardStatus, hint: guardInstallHint } };
  } else if (guardInfo?.detail) {
    guardI18nProps = { i18nKey: 'server.error.dynamic_detail', i18nParams: { detail: guardDetail } };
  } else {
    guardI18nProps = { i18nKey: 'server.error.doctor_guard_abnormal', i18nParams: { status: guardStatus } };
  }
  checks.push({
    id: 'governance-guard',
    ok: guardOk,
    status: guardStatus,
    severity: guardSeverity,
    ...guardI18nProps,
    detail: guardDetail,
  });

  const ok = checks.every(c => c.ok || c.severity === 'advisory');
  return {
    ok,
    service: 'skill-family-studio',
    checkedAt: new Date().toISOString(),
    discoveredRepos: catalog.count,
    pluginClosure,
    preEntryReadiness,
    persistentTransports,
    checks,
  };
}
