// @feature STU003
// 汇总工作台运行态视图、工作区跨仓执行统计与历史执行计划发现

import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { FOUNDATION_PACKAGE_VERSION, PROCESS_STATUSES } from 'skill-family-harness-node';
import { cleanInlinePlain, extractArtifactBrief, sanitizePublicText } from '../markdown-render.mjs';
import {
  DEFAULT_LOCK_WARN_MS,
  FOUNDATION_RUNTIME_REGISTRY_PATH,
  hasSensitiveSegment,
  readTextBoundedSafe,
  resolveRuntimeTargetPath,
  safeLstat,
  sanitizeDeep,
  shortDisplayPath,
  walkBounded,
} from './shared.mjs';
import { parsePlanSummary } from './plan-parser.mjs';
import { inspectStateStoreReadOnly, scanLocksReadOnly, scanProcessesReadOnly } from './state-inspector.mjs';
import { loadMergedMonitorTargets } from './registry.mjs';

export function summarizeWorkspaceRuntime(plans = [], selectedRepoId = null, catalog = null) {
  const repoNameById = new Map();
  if (catalog?.byId) {
    for (const r of catalog.byId.values()) repoNameById.set(r.id, r.displayName || r.name);
  }
  const list = Array.isArray(plans) ? plans : [];
  const isSelected = p => Boolean(p?.isSandbox) || (!selectedRepoId ? true : p?.repoId === selectedRepoId);
  const currentRepoPlans = selectedRepoId ? list.filter(isSelected) : list;
  const otherRepoPlans = selectedRepoId
    ? list.filter(p => p && !p.isSandbox && p.repoId !== selectedRepoId)
    : [];

  const byRepo = new Map();
  for (const p of otherRepoPlans) {
    const rid = p.repoId || p.repoName || 'workspace';
    const rName = p.repoName || repoNameById.get(rid) || rid;
    if (!byRepo.has(rid)) {
      byRepo.set(rid, {
        repoId: p.repoId || null,
        repoName: rName,
        runCount: 0,
        activeCount: 0,
        latestTitle: '',
        latestUpdatedAt: null,
        latestTs: 0,
      });
    }
    const bucket = byRepo.get(rid);
    bucket.runCount += 1;
    if (p.status === 'in_progress') bucket.activeCount += 1;
    const ts = p.updatedAt ? Date.parse(p.updatedAt) : 0;
    const numTs = Number.isFinite(ts) ? ts : 0;
    if (!bucket.latestTitle || numTs >= bucket.latestTs) {
      bucket.latestTitle = p.title || '';
      bucket.latestUpdatedAt = p.updatedAt || bucket.latestUpdatedAt;
      bucket.latestTs = numTs;
    }
  }

  const recentRepos = [...byRepo.values()]
    .sort((a, b) => (b.activeCount - a.activeCount) || (b.latestTs - a.latestTs) || (b.runCount - a.runCount) || String(a.repoName).localeCompare(String(b.repoName)))
    .map(({ latestTs: _omit, ...rest }) => rest);

  return {
    selectedRepoId: selectedRepoId || null,
    currentRepoRunCount: currentRepoPlans.length,
    totalRunCount: list.length,
    otherRepoRunCount: otherRepoPlans.length,
    otherRepoCount: recentRepos.length,
    recentRepos,
    mostRecentRepo: recentRepos[0] || null,
  };
}

async function discoverExecutionPlans(base, catalog, liveInspected = [], maxHistorical = 24) {
  const repoNameById = new Map();
  if (catalog?.byId) {
    for (const r of catalog.byId.values()) repoNameById.set(r.id, r.displayName || r.name);
  }

  const plans = [];
  const seenPlanRealPaths = new Set();

  for (const t of liveInspected) {
    const hasLiveTelemetry = (t.activeLockCount || 0) > 0 || (t.processCount || 0) > 0 || (t.eventCount || 0) > 0;
    if (!t.planPath && !(t.taskSummary?.total > 0) && !hasLiveTelemetry) continue;
    let rp = t.planPath || '';
    if (rp) {
      try { rp = await realpath(rp); } catch {}
      seenPlanRealPaths.add(rp);
    }
    const ts = t.taskSummary || { total: 0, done: 0, running: 0, blocked: 0, todo: 0, percent: 0, tree: [], tasks: [] };
    const hasRunningProc = (t.processes || []).some(p => p.processStatus === 'RUNNING');
    let status = 'pending';
    if (ts.total > 0 && ts.done === ts.total && ts.running === 0 && ts.blocked === 0 && !hasRunningProc && !(t.activeLockCount > 0)) status = 'completed';
    else if (ts.running > 0 || ts.done > 0 || ts.blocked > 0 || t.activeLockCount > 0 || hasRunningProc) status = 'in_progress';
    else if (hasLiveTelemetry) status = 'completed';
    let summary = ts.focusBanner?.detail || '';
    let liveMarkdown = '';
    let liveStructured = '';
    const liveExt = t.planPath ? extname(t.planPath).toLowerCase() : '.md';
    const liveFormat = liveExt === '.json' ? 'json' : (liveExt === '.csv' ? 'csv' : 'markdown');
    if ((!summary || ts.total === 0) && t.planPath) {
      const raw = await readTextBoundedSafe(t.planPath);
      if (raw !== null) {
        if (!summary) {
          summary = extractArtifactBrief({ rawText: raw, fallbackTitle: t.title, typeLabel: '活跃执行计划', path: t.planPath }).summary;
        }
        if (ts.total === 0) {
          if (liveFormat === 'markdown') {
            liveMarkdown = sanitizePublicText(raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')).trim().slice(0, 60000);
          } else {
            let pretty = raw;
            if (liveFormat === 'json') {
              try { pretty = JSON.stringify(JSON.parse(raw), null, 2); } catch {}
            }
            liveStructured = sanitizePublicText(pretty).trim().slice(0, 40000);
          }
        }
      }
    }
    if (!summary) {
      summary = !t.planPath && hasLiveTelemetry
        ? `活跃排他锁 ${t.activeLockCount || 0} 把 | 子进程调用 ${t.processCount || 0} 条 | 状态事件 ${t.eventCount || 0} 条`
        : `${t.badge || '运行计划'}：共 ${ts.total} 步，已完成 ${ts.done} 步（${ts.percent}%）。`;
    }
    const st = t.planPath ? await safeLstat(t.planPath) : null;
    const fallbackAt = t.stateStore?.events?.at(-1)?.recordedAt
      || t.processes?.at(-1)?.endedAt
      || t.processes?.at(-1)?.startedAt
      || t.locks?.[0]?.acquiredAt
      || new Date().toISOString();
    plans.push(sanitizeDeep({
      id: `live:${t.id}`,
      targetId: t.id,
      title: cleanInlinePlain(t.title || t.id),
      summary: cleanInlinePlain(summary),
      status,
      statusLabel: status === 'completed' ? '已完成' : (status === 'in_progress' ? '进行中' : '待启动'),
      repoId: t.repoId || null,
      repoName: repoNameById.get(t.repoId) || (t.isSandbox ? '隔离沙箱演练' : '当前工作区'),
      badge: t.isSandbox ? '实时沙箱' : (t.isUserRegistered ? '手动挂载' : (!t.planPath && hasLiveTelemetry ? '运行态监控源' : '活跃运行计划')),
      updatedAt: st?.mtime ? new Date(st.mtime).toISOString() : fallbackAt,
      isHistorical: false,
      isSandbox: Boolean(t.isSandbox),
      fileFormat: liveFormat,
      planPath: shortDisplayPath(t.planPath || t.stateDir || t.runsDir || ''),
      completedSteps: ts.done,
      totalSteps: ts.total,
      percent: ts.total > 0 ? ts.percent : (status === 'completed' ? 100 : 0),
      taskSummary: ts,
      markdownText: liveMarkdown || undefined,
      structuredText: liveStructured || undefined,
      target: t,
    }));
  }

  const candidateFiles = [];
  const seenCandAbs = new Set();
  const addCandidate = async (absPath, repoId, repoName, badge, { repoRoot = null, defaultTitle = '' } = {}) => {
    if (!absPath || hasSensitiveSegment(absPath) || seenCandAbs.has(absPath)) return false;
    const st = await safeLstat(absPath);
    if (!st?.isFile()) return false;
    let rp = absPath;
    try { rp = await realpath(absPath); } catch {}
    if (seenPlanRealPaths.has(rp) || seenCandAbs.has(rp)) return false;
    seenCandAbs.add(absPath);
    seenCandAbs.add(rp);
    candidateFiles.push({ abs: rp, mtimeMs: st.mtimeMs || 0, repoId, repoName, badge, repoRoot, defaultTitle });
    return true;
  };

  const repoDirs = catalog?.byId ? [...catalog.byId.values()] : [{ id: null, name: basename(base), displayName: basename(base), realPath: base }];
  for (const r of repoDirs) {
    const rName = r.displayName || r.name;
    for (const rootFile of ['PLAN.md', 'execution-plan.md']) {
      await addCandidate(join(r.realPath, rootFile), r.id, rName, '仓库执行计划', { repoRoot: r.realPath });
    }
    const hasReleaseReceipt = await addCandidate(
      join(r.realPath, '.runs/release-testing/results.json'),
      r.id,
      rName,
      '发布测试收据',
      { repoRoot: r.realPath, defaultTitle: `${rName} | 发布测试运行收据` },
    );
    const hasSftReceipt = await addCandidate(
      join(r.realPath, 'artifacts/tests/sft-runs.json'),
      r.id,
      rName,
      '测试运行收据',
      { repoRoot: r.realPath, defaultTitle: `${rName} | 门禁测试运行收据` },
    );
    if (!hasReleaseReceipt && !hasSftReceipt) {
      await addCandidate(
        join(r.realPath, 'artifacts/tests/latest-test-evidence.json'),
        r.id,
        rName,
        '测试执行证据',
        { repoRoot: r.realPath, defaultTitle: `${rName} | 最新测试执行记录` },
      );
    }
    for (const sub of ['.runs', '.artifacts', 'docs/plans', 'artifacts/plans']) {
      const files = await walkBounded(
        join(r.realPath, sub),
        2,
        n => /\.(md|json)$/i.test(n) && (/(plan|spec|roadmap|execution)/i.test(n) || /^results\.json$/i.test(n)) && !/markers\.json$/i.test(n),
      );
      for (const f of files) {
        const isReceipt = /^results\.json$/i.test(basename(f));
        await addCandidate(f, r.id, rName, isReceipt ? '测试运行收据' : '历史运行/规划', {
          repoRoot: r.realPath,
          defaultTitle: isReceipt ? `${rName} | 测试运行收据` : '',
        });
      }
    }
  }

  candidateFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
  let histCount = 0;
  for (const cand of candidateFiles) {
    if (histCount >= maxHistorical) break;
    const raw = await readTextBoundedSafe(cand.abs);
    if (raw === null) continue;
    const ext = extname(cand.abs).toLowerCase();
    const histFormat = ext === '.json' ? 'json' : (ext === '.csv' ? 'csv' : 'markdown');
    const stem = basename(cand.abs, ext);
    const ts = parsePlanSummary(raw, ext, stem);
    const brief = extractArtifactBrief({ rawText: raw, fallbackTitle: cand.defaultTitle || stem, code: stem, typeLabel: cand.badge, path: cand.abs });
    let status = 'completed';
    if (ts.total > 0) {
      if (ts.done === ts.total && ts.running === 0 && ts.blocked === 0) status = 'completed';
      else if (ts.running > 0 || ts.done > 0 || ts.blocked > 0) status = 'in_progress';
      else status = 'pending';
    } else if (/status\s*:\s*(active|draft|in_progress|running)|进行中|待实施/i.test(raw.slice(0, 1200))) {
      status = 'in_progress';
    }
    const percent = ts.total > 0 ? ts.percent : (status === 'completed' ? 100 : 0);
    let histStructured = '';
    if (ts.total === 0 && histFormat !== 'markdown') {
      let pretty = raw;
      if (histFormat === 'json') {
        try { pretty = JSON.stringify(JSON.parse(raw), null, 2); } catch {}
      }
      histStructured = sanitizePublicText(pretty).trim().slice(0, 40000);
    }
    const relKey = cand.repoRoot ? relative(cand.repoRoot, cand.abs).split('\\').join('/') : basename(cand.abs);
    const resolvedTitle = (cand.defaultTitle && (!brief.title || brief.title === stem))
      ? cand.defaultTitle
      : (brief.title || cand.defaultTitle || stem);
    const resolvedSummary = (cand.defaultTitle && ts.total > 0)
      ? `共 ${ts.total} 项检查，已通过或豁免 ${ts.done} 项${ts.blocked > 0 ? `，失败 ${ts.blocked} 项` : ''}（${ts.percent}%）。`
      : brief.summary;
    histCount += 1;
    plans.push(sanitizeDeep({
      id: `hist:${cand.repoId || cand.repoName}:${relKey}`.replace(/[^A-Za-z0-9_.:/-]+/g, '_'),
      targetId: null,
      title: cleanInlinePlain(resolvedTitle),
      summary: cleanInlinePlain(resolvedSummary),
      status,
      statusLabel: status === 'completed' ? '已完成' : (status === 'in_progress' ? '进行中' : '待启动'),
      repoId: cand.repoId,
      repoName: cand.repoName,
      badge: histFormat === 'markdown' ? cand.badge : (cand.defaultTitle ? cand.badge : '状态/规划数据'),
      updatedAt: cand.mtimeMs ? new Date(cand.mtimeMs).toISOString() : null,
      isHistorical: true,
      isSandbox: false,
      fileFormat: histFormat,
      planPath: shortDisplayPath(cand.abs),
      completedSteps: ts.done,
      totalSteps: ts.total,
      percent,
      taskSummary: ts,
      markdownText: ts.total === 0 && histFormat === 'markdown'
        ? sanitizePublicText(raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')).trim().slice(0, 60000)
        : undefined,
      structuredText: histStructured || undefined,
      target: null,
    }));
  }
  return plans;
}

export async function collectStudioRuntimeView({
  root = '.',
  catalog,
  selectedRepoId = null,
  registryPath = undefined,
  extraTargets = [],
  hasActiveSandboxLock = false,
  lockWarnMs = DEFAULT_LOCK_WARN_MS,
  allowedRoots = [],
  workbenchUrl = null,
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  const base = resolve(root);
  const repoRoots = catalog?.byId ? [...catalog.byId.values()].map(r => r.realPath) : [];
  const effectiveRoots = [base, ...repoRoots, ...allowedRoots, tmpdir()];

  const regTargets = (await loadMergedMonitorTargets(base, {
    registryPath,
    allowedRoots: effectiveRoots,
    homeDir,
    runtimeBaseDir,
  }))
    .map(t => ({ ...t, repoId: t.repoId || catalog?.primaryRepoId || selectedRepoId || null }));
  const autoTargets = [];
  if (catalog?.byId) {
    for (const rec of catalog.byId.values()) {
      const siblingRegs = await loadMergedMonitorTargets(rec.realPath, {
        registryPath: FOUNDATION_RUNTIME_REGISTRY_PATH,
        allowedRoots: [rec.realPath, tmpdir(), ...allowedRoots],
      });
      for (const stItem of siblingRegs) {
        if (rec.isPrimary) continue;
        const relToAbs = p => (p && !isAbsolute(p) ? join(rec.realPath, p) : p);
        autoTargets.push({
          ...stItem,
          id: `${rec.name}:${stItem.id}`,
          repoId: rec.id,
          title: `${rec.name} | ${stItem.title || stItem.id}`,
          stateDir: relToAbs(stItem.stateDir),
          planPath: relToAbs(stItem.planPath),
          runsDir: relToAbs(stItem.runsDir),
          lockPaths: (stItem.lockPaths ?? []).map(relToAbs).filter(Boolean),
        });
      }
      const runsDir = join(rec.realPath, '.runs');
      const stateDir = (await safeLstat(join(rec.realPath, '.artifacts/state-store'))) ? join(rec.realPath, '.artifacts/state-store') : undefined;
      let autoPlanPath;
      for (const candPlan of ['PLAN.md', 'execution-plan.md', 'artifacts/plan.md', '.runs/execution-plan.md']) {
        if ((await safeLstat(join(rec.realPath, candPlan)))?.isFile()) {
          autoPlanPath = join(rec.realPath, candPlan);
          break;
        }
      }
      if ((await safeLstat(runsDir)) || stateDir || autoPlanPath) {
        autoTargets.push({
          id: `auto:${rec.id}`,
          repoId: rec.id,
          title: `${rec.name} | 默认运行目录`,
          badge: '自动发现',
          runsDir: (await safeLstat(runsDir)) ? runsDir : undefined,
          stateDir,
          planPath: autoPlanPath,
          lockPaths: [],
        });
      }
    }
  }

  const seen = new Set();
  const rawList = [...extraTargets, ...regTargets, ...autoTargets].filter(t => {
    if (!t?.id || seen.has(t.id)) return false;
    seen.add(t.id);
    return true;
  });

  const relField = p => {
    if (!p) return '';
    if (!isAbsolute(p)) return p;
    const rel = p.startsWith(`${base}/`) ? p.slice(base.length + 1) : '';
    return rel;
  };

  const inspected = await Promise.all(rawList.map(async raw => {
    const resolved = {
      id: raw.id,
      repoId: raw.repoId || (raw.isSandbox ? selectedRepoId : null),
      title: raw.title || raw.id,
      badge: raw.badge || '运行源',
      isSandbox: Boolean(raw.isSandbox),
      isUserRegistered: Boolean(raw.isUserRegistered),
      editConfig: raw.isUserRegistered ? {
        id: raw.id,
        title: raw.title || raw.id,
        stateDir: relField(raw.stateDir),
        planPath: relField(raw.planPath),
        runsDir: relField(raw.runsDir),
        lockPaths: (raw.lockPaths ?? []).map(relField).filter(Boolean),
      } : null,
      stateDir: resolveRuntimeTargetPath(base, raw.stateDir, { allowedRoots: effectiveRoots }),
      planPath: resolveRuntimeTargetPath(base, raw.planPath, { allowedRoots: effectiveRoots }),
      runsDir: resolveRuntimeTargetPath(base, raw.runsDir, { allowedRoots: effectiveRoots }),
      lockPaths: (raw.lockPaths ?? []).map(p => resolveRuntimeTargetPath(base, p, { allowedRoots: effectiveRoots })).filter(Boolean),
    };
    let taskSummary = { format: 'none', total: 0, done: 0, running: 0, blocked: 0, todo: 0, percent: 0, tasks: [], milestones: [] };
    if (resolved.planPath) {
      const planRaw = await readTextBoundedSafe(resolved.planPath);
      if (planRaw !== null) {
        taskSummary = parsePlanSummary(
          planRaw,
          extname(resolved.planPath).toLowerCase(),
          resolved.title,
        );
      }
    }
    const [stateStore, locks, processes] = await Promise.all([
      inspectStateStoreReadOnly(resolved.stateDir, { lockWarnMs }),
      scanLocksReadOnly(resolved, { lockWarnMs }),
      scanProcessesReadOnly(resolved),
    ]);
    return {
      ...resolved,
      taskSummary,
      activeLockCount: locks.filter(l => l.isActive).length,
      processCount: processes.length,
      eventCount: stateStore?.events?.length ?? 0,
      chainIntegrity: stateStore?.integrity ?? 'NONE',
      stateStore,
      locks,
      processes,
    };
  }));

  const seenLockKeys = new Set();
  const allLocks = [];
  for (const t of inspected) {
    for (const l of t.locks || []) {
      const k = l.path || l.id;
      if (k && seenLockKeys.has(k)) continue;
      if (k) seenLockKeys.add(k);
      allLocks.push(l);
    }
  }
  const allProcs = inspected.flatMap(t => t.processes);
  const allTasks = inspected.flatMap(t => t.taskSummary?.tasks ?? []);
  const stores = inspected.map(t => t.stateStore).filter(s => s?.isStateStore);
  const totalEvents = stores.reduce((n, s) => n + s.events.length, 0);
  const counts = Object.fromEntries(PROCESS_STATUSES.map(s => [s, allProcs.filter(p => p.processStatus === s).length]));

  const tTotal = allTasks.length;
  const tDone = allTasks.filter(t => t.status === 'done').length;
  const tRunning = allTasks.filter(t => t.status === 'running').length;
  const tBlocked = allTasks.filter(t => t.status === 'blocked').length;
  const tTodo = allTasks.filter(t => t.status === 'todo').length;

  const kpi = {
    targetsCount: inspected.length,
    lockWarnMs,
    tasks: {
      total: tTotal,
      done: tDone,
      running: tRunning,
      blocked: tBlocked,
      todo: tTodo,
      percent: tTotal > 0 ? Math.round((tDone / tTotal) * 100) : 0,
    },
    locks: {
      activeCount: allLocks.filter(l => l.isActive).length,
      staleWarnCount: allLocks.filter(l => l.isStaleWarning).length,
      versionLockCount: allLocks.filter(l => l.lockKind === 'version-lock').length,
    },
    processes: { total: allProcs.length, counts },
    eventChain: {
      storeCount: stores.length,
      totalEvents,
      integrity: stores.some(s => s.integrity === 'CHAIN_BROKEN') ? 'CHAIN_BROKEN' : (stores.length ? (totalEvents ? 'VALID' : 'EMPTY') : 'NO_STORE'),
    },
  };

  const cleanTargets = sanitizeDeep(inspected);
  const currentRepoTargets = selectedRepoId ? cleanTargets.filter(t => t.repoId === selectedRepoId || t.isSandbox) : cleanTargets;
  const ecosystemActiveTargets = cleanTargets.filter(t => t.activeLockCount > 0 || t.processCount > 0 || t.eventCount > 0 || t.taskSummary.total > 0);
  const plans = await discoverExecutionPlans(base, catalog, inspected);
  const workspaceSummary = summarizeWorkspaceRuntime(plans, selectedRepoId, catalog);

  return {
    schemaVersion: 1,
    ok: true,
    foundationVersion: FOUNDATION_PACKAGE_VERSION,
    generatedAt: new Date().toISOString(),
    workbenchUrl,
    hasActiveSandboxLock: Boolean(hasActiveSandboxLock),
    kpi,
    targets: cleanTargets,
    plans,
    currentRepoTargets,
    currentRepoHasRuntime: currentRepoTargets.some(t => t.activeLockCount > 0 || t.processCount > 0 || t.eventCount > 0 || t.taskSummary.total > 0) || workspaceSummary.currentRepoRunCount > 0,
    ecosystemActiveTargets,
    workspaceSummary,
  };
}
