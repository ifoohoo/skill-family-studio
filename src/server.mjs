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

import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { lstat, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { probeAvailableHosts } from 'skill-family-execution-driver';
import { FOUNDATION_PACKAGE_VERSION } from 'skill-family-harness-node';
import { discoverStudioRepos, inspectProjectRepo } from './ecosystem.mjs';
import { computeCliEnvProbeConfigDigest, readPreferencesSafe } from './stage-pipeline/environment.mjs';
import { defaultWriteLeaseManager } from './execution-txn-manager.mjs';
import { StudioTestSuiteRunner } from './test-suite-runner.mjs';
import { createSetupInstallerController } from './setup-installer.mjs';
import { computePathDigest, inspectPreEntryReadiness, probeHostsIsolated } from './setup-advisor.mjs';
import {
  markReviewRevisionCommitted,
  readStudioReviewStore,
  revertReviewRevisionToChangesRequested,
  writeStudioReviewStore,
} from './review-state.mjs';
import { DEFAULT_LOCK_WARN_MS } from './runtime-bridge.mjs';
import {
  acquireDaemonLock,
  ensureStudioRuntimeDirs,
  importLegacyWorkspaceStudioReadOnly,
  loadBoundCredentialSecrets,
  recordPendingConfirmForTxn,
  recoverInterruptedJobs,
  resolveStudioRuntimeLayout,
  updateDaemonLockMetadata,
} from './runtime-store.mjs';
import { sanitizePublicText } from './markdown-render.mjs';
import { maskSensitiveLiterals } from './sheet-guard.mjs';
import { inspectLifecycleCollaboration } from './lifecycle-inspector.mjs';
import { inspectAppInstallStatus, installDesktopApp } from './app-installer.mjs';
import * as stagePipeline from './stage-pipeline.mjs';
import {
  WorkspaceSessionRegistry,
  distillExploratoryToDraftSkill,
  getPipelineJobSnapshot,
  getStudioEnvironmentState,
  pauseManagedPipelineJob,
  resumeManagedPipelineJob,
  runExploratoryChatTurn,
  startManagedPipelineJob,
  subscribePipelineJob,
  updateStudioEnvironmentConfig,
} from './stage-pipeline.mjs';
import {
  loadExecutionDriverMod,
  normalizeStudioTab,
  scrubSecretsFromErrorText,
} from './server/http-security.mjs';
import { createServerContextHelpers } from './server/context-helpers.mjs';
import { createStudioRealtimeController } from './server/server-watchers.mjs';
import { createServerTeardown } from './server/server-teardown.mjs';
import { createRunsWaitController } from './server/runs-wait-controller.mjs';
import { createStudioRequestHandler } from './server/server-dispatch.mjs';
import { createRuntimeFreshnessTracker } from './server/runtime-freshness.mjs';
import { collectArtifactsTreeStamp } from './server/read-only-short-cache.mjs';
import { captureUiBundleSnapshot } from './server/ui-bundle-snapshot.mjs';

export {
  injectArchifyBridgeHtml,
  isSafeFetchSite,
  isSafeLoopbackHost,
  isSafeLoopbackOrigin,
  normalizeStudioTab,
} from './server/http-security.mjs';
export { collectStudioSnapshot, runStudioDoctor } from './server/server-diagnostics.mjs';

let serverBootCounter = 0;
function createMonotonicBootId() {
  serverBootCounter += 1;
  return `${Date.now().toString(36).padStart(10, '0')}-${String(serverBootCounter).padStart(6, '0')}`;
}

export async function createStudioServer({
  root = '.',
  port = 0,
  writable = true,
  readonlyLocked = false,
  reviewsPath = undefined,
  runtimeRegistryPath = undefined,
  lockWarnMs = DEFAULT_LOCK_WARN_MS,
  allowedRoots = [],
  workbenchUrl = null,
  scanRoots,
  defaultTab = null,
  defaultRepo = null,
  homeDir = undefined,
  runtimeBaseDir = null,
  hostHomeDir = null,
  hostTargetsRoot = null,
  mockRunner = null,
  pipelineOverrides = null,
  webUsabilityOptions = null,
  onRequestRestart = null,
  uiSnapshotMode = 'frozen',
  ownerAuthVerifier = null,
  env = process.env,
} = {}) {
  const uiBundleSnapshot = uiSnapshotMode === 'live' ? null : await captureUiBundleSnapshot();
  const resolvedWebUsabilityOpts = {
    ...(pipelineOverrides?.webUsabilityOptions && typeof pipelineOverrides.webUsabilityOptions === 'object'
      ? pipelineOverrides.webUsabilityOptions
      : {}),
    ...(webUsabilityOptions && typeof webUsabilityOptions === 'object' ? webUsabilityOptions : {}),
  };
  const execDriverMod = await loadExecutionDriverMod();
  const ops = {
    inspectAppInstallStatus,
    installDesktopApp,
    getStudioEnvironmentState,
    updateStudioEnvironmentConfig,
    runExploratoryChatTurn,
    distillExploratoryToDraftSkill,
    startManagedPipelineJob,
    pauseManagedPipelineJob,
    resumeManagedPipelineJob,
    subscribePipelineJob,
    getPipelineJobSnapshot,
    probeAvailableHosts: execDriverMod.probeAvailableHosts || probeAvailableHosts,
    inspectPreEntryReadiness,
    readExploreClarifySession: stagePipeline.readExploreClarifySession || null,
    saveExploreClarifyDraft: stagePipeline.saveExploreClarifyDraft || null,
    abandonExploreClarifyDraft: stagePipeline.abandonExploreClarifyDraft || null,
    ...(pipelineOverrides && typeof pipelineOverrides === 'object' ? pipelineOverrides : {}),
  };

  let activeRoot = resolve(root);
  let activeRootReal = await realpath(activeRoot).catch(() => activeRoot);
  let activeRootDigest = computePathDigest(activeRootReal);
  let activeScanRoots = scanRoots;
  let activeWritable = Boolean(writable);
  let activePreferredHostId = null;
  let activeUiMode = null;
  const effectiveHomeDir = homeDir ?? null;
  const effectiveHostHomeDir = hostHomeDir || (effectiveHomeDir ? effectiveHomeDir : null);
  const normalizedDefaultTab = normalizeStudioTab(defaultTab);
  let lastValidPreferences = null;
  const readServerPreferences = async ({ fallbackToCurrent = true } = {}) => {
    const currentFallback = fallbackToCurrent
      ? (lastValidPreferences || (activePreferredHostId ? { preferredHostId: activePreferredHostId } : null))
      : null;
    const res = await readPreferencesSafe(
      { effectiveHomeDir, homeDir },
      { fallbackPreferences: currentFallback },
    );
    lastValidPreferences = res.preferences;
    return res;
  };
  try {
    const startupPrefs = await readPreferencesSafe({ effectiveHomeDir, homeDir });
    lastValidPreferences = startupPrefs.preferences;
    activePreferredHostId = startupPrefs.preferences.preferredHostId || 'auto';
    activeUiMode = startupPrefs.preferences.uiMode || 'auto';
  } catch {
    // 偏好读取异常时严禁回写磁盘或洗回 auto，保留内存态待后续恢复
  }
  const emptyScanDir = await mkdtemp(join(tmpdir(), 'sfs-scan-'));
  const touchedWriteRoots = new Set([activeRootReal]);
  const enqueueWrite = (fn, opts = {}) => {
    const targetRoot = opts?.rootReal || activeRootReal;
    if (targetRoot) touchedWriteRoots.add(targetRoot);
    return defaultWriteLeaseManager.withWriteLease(
      {
        rootReal: targetRoot,
        owner: opts?.owner || 'server-write',
        kind: opts?.kind || 'deterministic',
        rejectIfBusy: Boolean(opts?.rejectIfBusy),
      },
      () => fn(),
    );
  };

  const initialLayout = await resolveStudioRuntimeLayout({
    workspaceRoot: activeRootReal,
    homeDir: effectiveHomeDir,
    runtimeBaseDir,
  });
  await ensureStudioRuntimeDirs(initialLayout);
  const startupRecoveredJobs = await recoverInterruptedJobs({
    workspaceRoot: activeRootReal,
    homeDir: effectiveHomeDir,
    runtimeBaseDir,
  });
  await importLegacyWorkspaceStudioReadOnly({
    workspaceRoot: activeRootReal,
    homeDir: effectiveHomeDir,
    runtimeBaseDir,
  }).catch(() => {});
  const initialLockRes = await acquireDaemonLock({
    workspaceRoot: activeRootReal,
    homeDir: effectiveHomeDir,
    runtimeBaseDir,
  }).catch(() => null);
  let activeDaemonLock = initialLockRes && !initialLockRes.reused ? initialLockRes : null;
  let activeLayout = initialLayout;
  const zombieLockRecovered = Boolean(initialLockRes?.recoveredZombieLock);

  const handleL2TransactionCommitted = async (txnRec, txnCtx = {}) => {
    const storageRoot = txnCtx.workspaceRoot || txnRec?.rootReal || activeRootReal;
    const anchorUid = txnCtx.anchor?.uid || null;
    const reviewTargets = [
      ...(Array.isArray(txnCtx.reviewTargets) ? txnCtx.reviewTargets : []),
      ...(txnCtx.anchor?.kind === 'artifact' && anchorUid ? [anchorUid] : []),
    ];
    if (txnRec && Array.isArray(txnRec.changes) && txnRec.changes.length > 0 && txnRec.status !== 'discarded') {
      await recordPendingConfirmForTxn({
        workspaceRoot: storageRoot,
        homeDir: effectiveHomeDir,
        runtimeBaseDir,
        txn: txnRec,
        anchorUid,
        reviewTargets,
        parentTxnId: txnCtx.parentTxnId || null,
      }).catch(() => {});

      try {
        const cat = await getCatalog(false).catch(() => null);
        const fb = cat ? getLegacyFallback(cat) : { legacyFallbackRoot: null, defaultPrimaryRepoId: null };
        const revStore = await readStudioReviewStore(activeRoot, {
          reviewsPath,
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
          legacyFallbackRoot: fb.legacyFallbackRoot,
          defaultPrimaryRepoId: fb.defaultPrimaryRepoId,
        });
        const moved = markReviewRevisionCommitted(revStore, {
          repoId: cat?.primaryRepoId || null,
          targets: reviewTargets,
          runId: txnCtx.runId || txnRec.turnId || null,
          txnId: txnRec.txnId,
        });
        if (moved.updatedTargets.length > 0) {
          await writeStudioReviewStore(activeRoot, revStore, {
            reviewsPath,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
          });
        }
      } catch {}
    }
    repoCache.clear();
    lifecycleCache.clear();
    realtime.broadcast('runtime-change', {
      action: 'txn-committed',
      txnId: txnRec?.txnId || null,
      sessionId: txnCtx.sessionId || txnRec?.sessionId || null,
      at: new Date().toISOString(),
    });
  };

  const handleL3TurnFinalized = async (turnInfo = {}) => {
    const failedOrAborted = turnInfo.status === 'failed' || turnInfo.aborted === true;
    const hasCommittedChanges = Boolean(turnInfo.txn && Array.isArray(turnInfo.txn.changes) && turnInfo.txn.changes.length > 0 && !turnInfo.aborted);
    if (failedOrAborted && !hasCommittedChanges) {
      try {
        const cat = await getCatalog(false).catch(() => null);
        const fb = cat ? getLegacyFallback(cat) : { legacyFallbackRoot: null, defaultPrimaryRepoId: null };
        const revStore = await readStudioReviewStore(activeRoot, {
          reviewsPath,
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
          legacyFallbackRoot: fb.legacyFallbackRoot,
          defaultPrimaryRepoId: fb.defaultPrimaryRepoId,
        });
        const reverted = revertReviewRevisionToChangesRequested(revStore, {
          repoId: cat?.primaryRepoId || null,
          targets: Array.isArray(turnInfo.reviewTargets) ? turnInfo.reviewTargets : [],
          runId: turnInfo.runId || null,
          txnId: turnInfo.txn?.txnId || null,
          repoReal: turnInfo.workspaceRoot || activeRootReal || null,
          allChangedPaths: Array.isArray(turnInfo.txn?.changes) ? turnInfo.txn.changes.map(ch => ch?.relPath).filter(Boolean) : [],
        });
        if (reverted.revertedTargets.length > 0) {
          await writeStudioReviewStore(activeRoot, revStore, {
            reviewsPath,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
          });
        }
      } catch (err) {
        return {
          reviewRevertError: {
            code: String(err?.code || 'REVIEW_REVERT_FAILED'),
            message: String(err?.message || err || '审阅状态回退失败'),
          },
        };
      }
    }
    if (turnInfo.grillMeApplied?.applied) {
      lifecycleCache.clear();
      realtime.broadcast('runtime-change', {
        action: 'clarify-proposal-applied',
        sessionId: turnInfo.sessionId || null,
        version: turnInfo.grillMeApplied.version,
        at: new Date().toISOString(),
      });
    }
  };

  const bootId = createMonotonicBootId();
  const runsWaitController = createRunsWaitController();
  const webappSupervisors = new Map();
  const sessionRegistry = pipelineOverrides?.sessionRegistry || new WorkspaceSessionRegistry({
    driverLoader: typeof pipelineOverrides?.loadExecutionDriver === 'function' ? pipelineOverrides.loadExecutionDriver : null,
    onTransactionCommitted: handleL2TransactionCommitted,
    onTurnFinalized: handleL3TurnFinalized,
    bootId,
    ...(Number.isInteger(pipelineOverrides?.heartbeatIntervalMs) && pipelineOverrides.heartbeatIntervalMs > 0
      ? { heartbeatIntervalMs: pipelineOverrides.heartbeatIntervalMs }
      : {}),
  });
  const testRunner = pipelineOverrides?.testRunner || new StudioTestSuiteRunner({
    bootId,
    ...(Number.isInteger(pipelineOverrides?.testHeartbeatIntervalMs) && pipelineOverrides.testHeartbeatIntervalMs > 0
      ? { heartbeatIntervalMs: pipelineOverrides.testHeartbeatIntervalMs }
      : {}),
  });
  const setupInstaller = pipelineOverrides?.setupInstaller || createSetupInstallerController({
    ...(pipelineOverrides?.setupInstallerDeps || {}),
    onAfterInstall: async () => {
      cliHostsProbeAt = 0;
      lifecycleCache.clear();
      realtime.broadcast('runtime-change', { action: 'setup-install-finished', at: new Date().toISOString() });
    },
  });
  let lastProcessDraft = null;

  let cachedCatalog = null;
  let catalogAt = 0;
  const repoCache = new Map();
  const repoLastGoodCache = new Map();
  const lifecycleCache = new Map();
  let sandboxHandle = null;
  let cachedSecretLiterals = [];
  let cachedCliHostsProbe = null;
  let cachedCliHostsProbeKey = null;
  let cliHostsProbeAt = 0;

  const getBoundSecretsInfo = async () => {
    const res = await loadBoundCredentialSecrets({
      homeDir: effectiveHomeDir,
      runtimeBaseDir,
    }).catch(() => ({ profiles: [], secretLiterals: [] }));
    cachedSecretLiterals = Array.isArray(res?.secretLiterals) ? res.secretLiterals : [];
    return res;
  };

  const getExtraSecrets = async () => {
    const res = await getBoundSecretsInfo();
    return res.secretLiterals || [];
  };
  await getBoundSecretsInfo().catch(() => {});

  const scrubTextWithSecrets = (text, extra = cachedSecretLiterals, tier = 'public_cloud') => {
    const merged = [...new Set([...(Array.isArray(extra) ? extra : []), ...(cachedSecretLiterals || [])])];
    const firstPass = merged.length > 0 ? scrubSecretsFromErrorText(String(text ?? ''), ...merged) : String(text ?? '');
    return maskSensitiveLiterals(firstPass, { extraSecrets: merged, endpointTier: tier });
  };

  let cliHostsProbeInflight = null;
  const getCliHostsCached = async (force = false) => {
    let prefsForProbe = lastValidPreferences;
    try {
      const prefRes = await readServerPreferences();
      prefsForProbe = prefRes.preferences;
    } catch {
      prefsForProbe = lastValidPreferences || (activePreferredHostId ? { preferredHostId: activePreferredHostId } : null);
    }
    const cliEnvInitScript = prefsForProbe?.cliEnvInitScript || '';
    const probeHome = effectiveHomeDir || homeDir || null;
    let probeDigest = '';
    try {
      probeDigest = computeCliEnvProbeConfigDigest(execDriverMod, cliEnvInitScript, { homeDir: probeHome, env });
    } catch {
      probeDigest = JSON.stringify(cliEnvInitScript || '');
    }
    if (!force && Array.isArray(cachedCliHostsProbe) && cachedCliHostsProbeKey === probeDigest && Date.now() - cliHostsProbeAt < 20000) {
      return cachedCliHostsProbe;
    }
    if (!force && cliHostsProbeInflight) {
      return cliHostsProbeInflight;
    }
    const runProbe = Promise.resolve(
      env?.STUDIO_DISABLE_GLOBAL_HOST_FALLBACKS === '1' && !pipelineOverrides?.probeAvailableHosts
        ? probeHostsIsolated({ homeDir: probeHome, env, disableGlobalFallbacks: true, cliEnvInitScript })
        : ops.probeAvailableHosts({ homeDir: probeHome, env, cliEnvInitScript }),
    ).catch(() => []).then(hosts => {
      cachedCliHostsProbe = Array.isArray(hosts) ? hosts : [];
      cachedCliHostsProbeKey = probeDigest;
      cliHostsProbeAt = Date.now();
      return cachedCliHostsProbe;
    }).finally(() => {
      if (cliHostsProbeInflight === runProbe) cliHostsProbeInflight = null;
    });
    cliHostsProbeInflight = runProbe;
    return runProbe;
  };

  const getFastEnvReadiness = async (repoRootReal, force = false) => {
    const cliHosts = await getCliHostsCached(force);
    const availableCliHosts = cliHosts.filter(h => h && h.available);
    return {
      healthy: availableCliHosts.length > 0,
      degraded: false,
      needsRecheck: availableCliHosts.length === 0,
      hasAvailableCli: availableCliHosts.length > 0,
      cliHosts,
      repoRoot: repoRootReal,
    };
  };

  let catalogInflight = null;
  const getCatalog = async (force = false) => {
    if (!force && cachedCatalog && Date.now() - catalogAt < 15000) return cachedCatalog;
    if (!force && catalogInflight) return catalogInflight;
    const runCatalog = discoverStudioRepos(activeRoot, {
      scanRoots: activeScanRoots,
      env,
      homeDir: effectiveHomeDir,
      runtimeBaseDir,
    }).then(cat => {
      cachedCatalog = cat;
      catalogAt = Date.now();
      return cachedCatalog;
    }).finally(() => {
      if (catalogInflight === runCatalog) catalogInflight = null;
    });
    catalogInflight = runCatalog;
    return runCatalog;
  };

  const getLifecyclePayload = async (catalog, reqRepoId = null, force = false) => {
    const cacheKey = reqRepoId || '__default__';
    const hit = lifecycleCache.get(cacheKey);
    if (!force && hit && Date.now() - hit.at < 12000) return hit.payload;
    const payload = await inspectLifecycleCollaboration({
      root: activeRoot,
      catalog,
      repoId: reqRepoId || null,
    });
    lifecycleCache.set(cacheKey, { at: Date.now(), payload });
    return payload;
  };

  const repoInflight = new Map();
  const isTransientRepoInspectError = err => {
    if (!err) return false;
    const code = String(err.code || '').toUpperCase();
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EBUSY') return true;
    if (err.name === 'YAMLParseError' || err.name === 'SyntaxError') return true;
    return /yaml|frontmatter|unexpected (?:end|token)|parse|解析|半写/.test(String(err.message || '').toLowerCase());
  };
  const getRepoDiskStamp = async recordReal => {
    const statStamp = async p => {
      const st = await lstat(p).catch(() => null);
      return st && !st.isSymbolicLink() ? `${Math.trunc(Number(st.mtimeMs) || 0)}:${st.size}` : 'none';
    };
    const [cfgStamp, artInfo, headRaw, idxStamp] = await Promise.all([
      statStamp(join(recordReal, 'artifact-graph.config.yaml')),
      collectArtifactsTreeStamp(join(recordReal, 'artifacts')),
      readFile(join(recordReal, '.git', 'HEAD'), 'utf8').catch(() => ''),
      statStamp(join(recordReal, '.git', 'index')),
    ]);
    const headTrim = headRaw.trim();
    const refMatch = /^ref:\s*(\S+)$/.exec(headTrim);
    const refStamp = refMatch ? await statStamp(join(recordReal, '.git', ...refMatch[1].split('/'))) : 'detached';
    return `${cfgStamp}|${artInfo.treeStamp}|${headTrim}|${refStamp}|${idxStamp}`;
  };
  const getRepoEntry = async (record, force = false, opts = {}) => {
    const allowStaleOnTransientError = opts?.allowStaleOnTransientError === true;
    const configStamp = await getRepoDiskStamp(record.realPath);
    const hit = repoCache.get(record.id);
    if (!force && hit && Date.now() - hit.at < 20000 && hit.configStamp === configStamp) return hit.entry;
    const inflightKey = `${record.id}:${allowStaleOnTransientError ? 'stale' : 'strict'}`;
    if (!force && repoInflight.has(inflightKey)) return repoInflight.get(inflightKey);
    let runInspect;
    runInspect = (async () => {
      try {
        const entry = await inspectProjectRepo(record, emptyScanDir, {
          runtimeDir: activeLayout.runtimeDir,
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
        });
        repoCache.set(record.id, { at: Date.now(), entry, configStamp });
        repoLastGoodCache.set(record.id, entry);
        return entry;
      } catch (error) {
        if (!allowStaleOnTransientError || !isTransientRepoInspectError(error)) throw error;
        await new Promise(resolveSleep => setTimeout(resolveSleep, 60));
        try {
          const entry = await inspectProjectRepo(record, emptyScanDir, {
            runtimeDir: activeLayout.runtimeDir,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
          });
          repoCache.set(record.id, { at: Date.now(), entry, configStamp });
          repoLastGoodCache.set(record.id, entry);
          return entry;
        } catch (retryError) {
          const cached = repoCache.get(record.id) || repoLastGoodCache.get(record.id);
          if (!cached?.entry && !cached?.publicSnapshot) throw retryError;
          const cachedEntry = cached.entry || cached;
          let safeMsg = sanitizePublicText(scrubTextWithSecrets(retryError?.message || '未知错误'));
          const repoRealPath = String(record.realPath || '');
          if (repoRealPath) safeMsg = safeMsg.split(repoRealPath).join('<WORKSPACE>');
          const tmpRoot = tmpdir();
          if (tmpRoot) safeMsg = safeMsg.split(tmpRoot).join('<TMP>');
          safeMsg = safeMsg.replace(/\s+/g, ' ').slice(0, 240);
          console.error(JSON.stringify({
            event: 'repo_inspect_stale_fallback',
            errorCode: retryError?.code || retryError?.name || null,
            message: safeMsg,
          }));
          return {
            ...cachedEntry,
            staleWhileWriting: true,
            publicSnapshot: { ...cachedEntry.publicSnapshot, staleWhileWriting: true },
          };
        }
      }
    })().finally(() => {
      if (repoInflight.get(inflightKey) === runInspect) repoInflight.delete(inflightKey);
    });
    repoInflight.set(inflightKey, runInspect);
    return runInspect;
  };

  const getLegacyFallback = catalog => {
    const records = [...(catalog?.byId?.values() ?? [])];
    const hit = records.find(r => existsSync(join(r.realPath, 'artifacts/reviews/workbench-reviews.json')))
      || records.find(r => r.repoRole === 'portfolio')
      || records[0];
    return {
      legacyFallbackRoot: hit?.realPath ?? null,
      defaultPrimaryRepoId: hit?.id ?? catalog?.primaryRepoId ?? null,
    };
  };

  const realtime = createStudioRealtimeController({
    getActiveRootReal: () => activeRootReal,
    getActiveRootDigest: () => activeRootDigest,
    getActiveLayout: () => activeLayout,
    getCachedCatalog: () => cachedCatalog,
    getCachedSecretLiterals: () => cachedSecretLiterals,
    repoCache,
    lifecycleCache,
  });
  realtime.refreshRuntimeWatchers(null);

  const ctx = {
    bootId,
    root, port, writable, readonlyLocked, reviewsPath, runtimeRegistryPath, lockWarnMs,
    allowedRoots, workbenchUrl, scanRoots, defaultTab, defaultRepo, homeDir, runtimeBaseDir,
    hostHomeDir, hostTargetsRoot, mockRunner, pipelineOverrides, env,
    resolvedWebUsabilityOpts, ops, ownerAuthVerifier, guardChallenges: new Map(),
    effectiveHomeDir, effectiveHostHomeDir, normalizedDefaultTab, enqueueWrite,
    startupRecoveredJobs, zombieLockRecovered, handleL2TransactionCommitted, handleL3TurnFinalized,
    webappSupervisors, sessionRegistry, testRunner, setupInstaller, runsWaitController,
    writeLeaseManager: defaultWriteLeaseManager,
    onRequestRestart,
    runtimeFreshness: createRuntimeFreshnessTracker({
      canRestart: Boolean(Number.isInteger(port) && port > 0 && typeof onRequestRestart === 'function'),
    }),
    inspectActiveWork: () => {
      const reasons = [];
      if (defaultWriteLeaseManager?.hasActiveLease?.([activeRootReal, ...touchedWriteRoots])) reasons.push('写入事务进行中');
      const hasSessionWork = typeof sessionRegistry?.hasRunningTurn === 'function'
        ? sessionRegistry.hasRunningTurn()
        : (Array.isArray(sessionRegistry?.listSessions?.()) && sessionRegistry.listSessions().some(s => s?.running || s?.status === 'running'));
      if (hasSessionWork) reasons.push('智能体会话运行中');
      if (testRunner?.hasRunningJob?.()) reasons.push('自动化测试运行中');
      if (setupInstaller?.hasRunningJob?.() || (setupInstaller?.jobs && [...setupInstaller.jobs.values()].some(j => j?.status === 'running'))) reasons.push('组件安装任务运行中');
      return { busy: reasons.length > 0, reasons };
    },
    closeServer: null,
    repoCache, lifecycleCache,
    getExtraSecrets, getCliHostsCached, getFastEnvReadiness, getCatalog, readServerPreferences,
    get lastValidPreferences() { return lastValidPreferences; },
    getLifecyclePayload, getRepoEntry, getRepoDiskStamp, getLegacyFallback,
    sseClients: realtime.sseClients,
    globalSseBuffer: realtime.globalSseBuffer,
    broadcast: realtime.broadcast,
    refreshRuntimeWatchers: realtime.refreshRuntimeWatchers,
    uiBundleSnapshot,
    get server() { return server; },
    get activeRoot() { return activeRoot; },
    set activeRoot(v) { activeRoot = v; },
    get activeRootReal() { return activeRootReal; },
    set activeRootReal(v) { activeRootReal = v; },
    get activeRootDigest() { return activeRootDigest; },
    set activeRootDigest(v) { activeRootDigest = v; },
    get activeScanRoots() { return activeScanRoots; },
    set activeScanRoots(v) { activeScanRoots = v; },
    get activeWritable() { return activeWritable; },
    set activeWritable(v) { activeWritable = v; },
    get activePreferredHostId() { return activePreferredHostId; },
    set activePreferredHostId(v) { activePreferredHostId = v; },
    get activeUiMode() { return activeUiMode; },
    set activeUiMode(v) { activeUiMode = v; },
    get activeDaemonLock() { return activeDaemonLock; },
    set activeDaemonLock(v) { activeDaemonLock = v; },
    get activeLayout() { return activeLayout; },
    set activeLayout(v) { activeLayout = v; },
    get lastProcessDraft() { return lastProcessDraft; },
    set lastProcessDraft(v) { lastProcessDraft = v; },
    get cachedCatalog() { return cachedCatalog; },
    set cachedCatalog(v) { cachedCatalog = v; },
    get catalogAt() { return catalogAt; },
    set catalogAt(v) { catalogAt = v; },
    get sandboxHandle() { return sandboxHandle; },
    set sandboxHandle(v) { sandboxHandle = v; },
    get cachedSecretLiterals() { return cachedSecretLiterals; },
    set cachedSecretLiterals(v) { cachedSecretLiterals = v; },
    get cachedCliHostsProbe() { return cachedCliHostsProbe; },
    set cachedCliHostsProbe(v) { cachedCliHostsProbe = v; },
    get cliHostsProbeAt() { return cliHostsProbeAt; },
    set cliHostsProbeAt(v) { cliHostsProbeAt = v; },
    get globalSseSeq() { return realtime.globalSseSeq; },
    set globalSseSeq(v) { realtime.globalSseSeq = v; },
  };
  Object.assign(ctx, createServerContextHelpers(ctx));

  const server = createServer({ requireHostHeader: false }, createStudioRequestHandler(ctx, { scrubTextWithSecrets }));
  server.on('clientError', (err, socket) => {
    try {
      if (!socket?.writable) return;
      const raw = Buffer.isBuffer(err?.rawPacket) ? err.rawPacket.toString('utf8') : '';
      const isHttpRequest = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\S+\s+HTTP\//i.test(raw);
      const hasHostHeader = /(?:^|\r\n)host\s*:/i.test(raw);
      if (isHttpRequest && !hasHostHeader) {
        const body = JSON.stringify({
          ok: false,
          code: 'INVALID_HOST',
          error: '已拒绝缺失、异源或端口不匹配的 Host 请求头（仅允许本地回环主机与当前监听端口）。',
        });
        socket.end(`HTTP/1.1 403 Forbidden\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
        return;
      }
      if (isHttpRequest) {
        socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
        return;
      }
      socket.destroy();
    } catch {
      try { socket.destroy(); } catch {}
    }
  });

  const { teardownOnce } = createServerTeardown({
    server,
    realtime,
    runsWaitController,
    testRunner,
    sessionRegistry,
    setupInstaller,
    webappSupervisors,
    writeLeaseManager: defaultWriteLeaseManager,
    getWriteLeaseRoots: () => {
      const rootsSet = new Set([activeRootReal, ...touchedWriteRoots]);
      for (const rec of cachedCatalog?.byId?.values() ?? []) {
        if (rec?.realPath) rootsSet.add(rec.realPath);
      }
      return [...rootsSet].filter(Boolean);
    },
    takeDaemonLock: () => {
      const lockToRelease = activeDaemonLock;
      activeDaemonLock = null;
      return lockToRelease;
    },
    takeSandboxHandle: () => {
      const handle = sandboxHandle;
      sandboxHandle = null;
      return handle;
    },
    emptyScanDir,
    timeouts: pipelineOverrides?.teardownTimeouts || null,
  });
  ctx.closeServer = teardownOnce;

  try {
    await new Promise((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(port, '127.0.0.1', resolveListen);
    });
  } catch (listenErr) {
    await teardownOnce().catch(() => {});
    throw listenErr;
  }

  const boundPort = server.address().port;
  const serverUrl = `http://127.0.0.1:${boundPort}/`;
  if (activeDaemonLock?.lock?.nonce) {
    await updateDaemonLockMetadata(activeLayout, activeDaemonLock.lock.nonce, {
      port: boundPort,
      url: serverUrl,
    }).catch(() => {});
  }
  const readyFile = typeof env?.SF_MONITOR_READY_FILE === 'string' ? env.SF_MONITOR_READY_FILE.trim() : '';
  if (readyFile) {
    try {
      await mkdir(dirname(resolve(readyFile)), { recursive: true });
      await writeFile(
        resolve(readyFile),
        `${JSON.stringify({
          ok: true,
          service: 'skill-family-studio',
          port: boundPort,
          pid: process.pid,
          url: serverUrl,
          foundationVersion: FOUNDATION_PACKAGE_VERSION,
          at: new Date().toISOString(),
        }, null, 2)}\n`,
        'utf8',
      );
    } catch {}
  }

  getCatalog(false).then(cat => realtime.refreshRuntimeWatchers(cat)).catch(() => {});

  return {
    server,
    bootId,
    port: boundPort,
    get writable() { return activeWritable; },
    get root() { return activeRoot; },
    url: serverUrl,
    zombieLockRecovered,
    recoveredJobsCount: startupRecoveredJobs.recoveredCount,
    inspectActiveWork: ctx.inspectActiveWork,
    close: teardownOnce,
  };
}
