// @requirement REQ-STUDIO-018
// @feature STU021
// @scenario S-026
// 聚合生成严格符合 task-session-bindings@1 Schema 的任务-会话双向编排视图与阻断门禁评估。

import { basename } from 'node:path';
import {
  cleanChangeReasonText,
  humanizeSessionDuty,
  summarizePathsByCapability,
} from '../human-semantic-summary.mjs';
import { collectSessionFleet, sanitizeFleetText } from '../session-fleet.mjs';
import {
  DEFAULT_DND_WINDOW,
  TASK_SESSION_BINDINGS_SCHEMA,
  computeTrueWindowMetrics,
  inferModelTier,
  normalizeCanonicalHostId,
  normalizeRelativeWritePath,
} from './constants-and-metrics.mjs';
import { listSessionSummaries } from '../stage-pipeline/session-registry-store.mjs';
import { buildWorkspaceArtifactTitleMap, deriveBusinessTaskTree } from './task-tree.mjs';
import { reconcileSpecTaskStatusConflicts } from '../human-semantic-summary/completion-status.mjs';
import {
  doesSessionMatchExplicitTaskId,
  readTaskBindingsStore,
  scoreSessionToTask,
} from './store-and-scoring.mjs';
import {
  annotateFleetSessionsWithRepoScope,
  classifySessionRepoScope,
} from './repo-scope.mjs';
function normalizeIncomingSessions(rawSessions, workspaceRootReal, store, { isSeed = false } = {}) {
  const normalized = [];
  const seenIds = new Set();
  const appendNormalizedSession = (raw) => {
    if (!raw || typeof raw !== 'object' || (!raw.sessionId && !raw.id)) return;
    const sessionId = String(raw.sessionId || raw.id);
    if (seenIds.has(sessionId)) return;
    seenIds.add(sessionId);
    const modelId = String(raw.modelId || raw.model || 'unknown');
    const overrideTier = store.modelTierOverrides?.[sessionId] || null;
    const modelTier = inferModelTier(modelId, overrideTier || raw.modelTier);
    const metrics = computeTrueWindowMetrics({
      occupancyTokens: raw.occupancyTokens,
      latestTurn: raw.latestTurn,
      latestTurnUsage: raw.latestTurnUsage,
      tokens: raw.tokens,
      hostReportedTokens: raw.hostReportedTokens,
      hostReportedWindowTokens: raw.hostReportedWindowTokens,
      contextWindowTokens: raw.contextWindowTokens,
      modelId,
      hostId: raw.hostId || raw.host,
    });
    const retriedInfo = store.retriedBatches?.[sessionId] || null;
    let status = String(raw.status || 'completed').trim().toLowerCase();
    if (status === 'failed') status = 'error';
    else if (status === 'idle') status = 'paused';
    if (!['running', 'completed', 'error', 'paused', 'handed_off'].includes(status)) {
      status = 'completed';
    }
    let lastHttpError = raw.lastHttpError && typeof raw.lastHttpError === 'object'
      ? {
          statusCode: Number(raw.lastHttpError.statusCode) || 500,
          failedBatchId: String(raw.lastHttpError.failedBatchId || raw.failedBatchId || sessionId),
          retryable: raw.lastHttpError.retryable !== false,
        }
      : null;
    if (retriedInfo) {
      status = retriedInfo.status || 'running';
      lastHttpError = null;
    }
    const splitGroup = store.splitHalfGroups?.[sessionId] || null;
    if (splitGroup) {
      status = 'handed_off';
    }
    const writePaths = Array.isArray(raw.writePaths)
      ? [...new Set(raw.writePaths.map(p => normalizeRelativeWritePath(p, workspaceRootReal)).filter(Boolean))]
      : [];
    const rawAnchor = raw.anchor && typeof raw.anchor === 'object' && !Array.isArray(raw.anchor)
      ? {
          kind: String(raw.anchor.kind || 'artifact').trim().toLowerCase() || 'artifact',
          uid: String(raw.anchor.uid ?? raw.anchor.id ?? '').trim(),
        }
      : null;
    const explicitAnchorUid = (typeof raw.anchorUid === 'string' && raw.anchorUid.trim())
      ? raw.anchorUid.trim().slice(0, 260)
      : (rawAnchor?.uid || '').slice(0, 260);
    const scopeInfo = classifySessionRepoScope(raw, workspaceRootReal, { isSeed });
    normalized.push({
      sessionId,
      parentSessionId: raw.parentSessionId ?? raw.parentId ?? null,
      host: String(raw.host || 'antigravity'),
      hostId: normalizeCanonicalHostId(raw.hostId || raw.host),
      modelId,
      modelTier,
      status,
      occupancyTokens: metrics.occupancyTokens,
      contextWindowTokens: metrics.contextWindowTokens,
      contextWindowSource: metrics.contextWindowSource,
      trueWindowPercent: metrics.trueWindowPercent,
      windowRatioBp: metrics.windowRatioBp,
      watermarkLevel: metrics.watermarkLevel,
      writePaths,
      dispatchTier: typeof raw.dispatchTier === 'string' && raw.dispatchTier.trim() ? raw.dispatchTier.trim().toLowerCase() : null,
      lastHttpError,
      boundTaskIds: [],
      poolStatus: 'unbound_pool',
      repoScope: scopeInfo.repoScope,
      belongsToCurrentRepo: scopeInfo.belongsToCurrentRepo,
      anchor: rawAnchor && rawAnchor.uid ? rawAnchor : null,
      explicitAnchorUid,
      resolvedAnchorUid: explicitAnchorUid || null,
      isLocalStudioSession: Boolean(raw._localStudioSession || raw.isLocalStudioSession),
      candidateTaskIds: [],
      // 保留元数据供双向绑定评分，但最终输出只保留规范字段
      _rawTaskId: raw.taskId || null,
      _rawTaskIds: Array.isArray(raw.taskIds) ? raw.taskIds : [],
      _rawTags: Array.isArray(raw.tags) ? raw.tags : [],
      _prompt: sanitizeFleetText(raw.prompt || ''),
      _duty: sanitizeFleetText(raw.duty || raw.label || raw.name || ''),
      _name: sanitizeFleetText(raw.name || raw.label || raw.duty || sessionId),
      _startedAt: raw.startedAt || null,
      _updatedAt: raw.updatedAt || null,
    });
    if (splitGroup && Array.isArray(splitGroup.childSessions)) {
      for (const ch of splitGroup.childSessions) {
        if (seenIds.has(ch.sessionId)) continue;
        seenIds.add(ch.sessionId);
        const chMetrics = computeTrueWindowMetrics({
          occupancyTokens: ch.occupancyTokens ?? 16000,
          contextWindowTokens: metrics.contextWindowTokens,
          modelId,
        });
        normalized.push({
          sessionId: ch.sessionId,
          parentSessionId: sessionId,
          host: String(raw.host || 'antigravity'),
          hostId: normalizeCanonicalHostId(raw.hostId || raw.host),
          modelId,
          modelTier: store.modelTierOverrides?.[ch.sessionId] || ch.modelTier || modelTier,
          status: ch.status || 'running',
          occupancyTokens: chMetrics.occupancyTokens,
          contextWindowTokens: chMetrics.contextWindowTokens,
          contextWindowSource: chMetrics.contextWindowSource,
          trueWindowPercent: chMetrics.trueWindowPercent,
          windowRatioBp: chMetrics.windowRatioBp,
          watermarkLevel: chMetrics.watermarkLevel,
          writePaths: Array.isArray(ch.writePaths) ? ch.writePaths : [],
          lastHttpError: null,
          boundTaskIds: [],
          poolStatus: 'bound',
          _rawTaskId: null,
          _rawTaskIds: Array.isArray(ch.inheritedTaskIds) ? ch.inheritedTaskIds : [],
          _rawTags: [],
          _prompt: '',
          _duty: ch.duty || `拆半子批次 (${ch.sessionId})`,
          _name: ch.name || ch.sessionId,
          _startedAt: ch.startedAt || splitGroup.splitAt,
          _updatedAt: ch.updatedAt || splitGroup.splitAt,
          _inheritedTaskIds: Array.isArray(ch.inheritedTaskIds) ? ch.inheritedTaskIds : [],
        });
      }
    }
  };
  for (const raw of rawSessions || []) {
    appendNormalizedSession(raw);
  }
  // 重载页面时若宿主原始轨迹未含交互态拆半/重发批次，按持久化快照补齐以保证状态不丢失
  for (const [parentId, sg] of Object.entries(store.splitHalfGroups || {})) {
    if (seenIds.has(parentId) || !sg || typeof sg !== 'object') continue;
    const snap = sg.parentSnapshot && typeof sg.parentSnapshot === 'object' ? sg.parentSnapshot : {};
    appendNormalizedSession({
      sessionId: parentId,
      parentSessionId: snap.parentSessionId ?? null,
      host: snap.host || 'antigravity',
      hostId: snap.hostId || 'antigravity',
      modelId: snap.modelId || 'gemini-4',
      modelTier: snap.modelTier || 'flash',
      status: 'handed_off',
      occupancyTokens: snap.occupancyTokens ?? 39000,
      contextWindowTokens: snap.contextWindowTokens ?? 100000,
      writePaths: Array.isArray(snap.writePaths) ? snap.writePaths : [],
      taskIds: Array.isArray(snap.boundTaskIds) ? snap.boundTaskIds : [],
      name: snap.name || parentId,
      startedAt: sg.splitAt || null,
      updatedAt: sg.splitAt || null,
    });
  }
  for (const [retriedId, rb] of Object.entries(store.retriedBatches || {})) {
    if (seenIds.has(retriedId) || !rb || typeof rb !== 'object' || !rb.sessionSnapshot) continue;
    const snap = rb.sessionSnapshot;
    appendNormalizedSession({
      sessionId: retriedId,
      parentSessionId: snap.parentSessionId ?? null,
      host: snap.host || 'antigravity',
      hostId: snap.hostId || 'antigravity',
      modelId: snap.modelId || 'gemini-4',
      modelTier: snap.modelTier || 'flash',
      status: rb.status || 'completed',
      occupancyTokens: snap.occupancyTokens ?? 0,
      contextWindowTokens: snap.contextWindowTokens ?? 100000,
      writePaths: Array.isArray(snap.writePaths) ? snap.writePaths : [],
      taskIds: Array.isArray(snap.boundTaskIds) ? snap.boundTaskIds : [],
      name: snap.name || retriedId,
      updatedAt: rb.retriedAt || null,
    });
  }
  return normalized;
}
function collectRawSessionsFromFleet(fleetResult) {
  const flat = [];
  for (const fam of fleetResult?.families || []) {
    for (const agent of fam.agents || []) {
      flat.push({
        ...agent,
        sessionId: agent.id,
        parentSessionId: agent.parentId ?? null,
        host: fam.host || 'antigravity',
        hostId: normalizeCanonicalHostId(fam.host),
        startedAt: agent.startedAt || fam.startedAt,
        updatedAt: agent.updatedAt || fam.updatedAt,
        _familyId: fam.id,
        _repoHint: fam.repoHint || '',
        _workspaceHints: Array.isArray(fam.workspaceHints) ? fam.workspaceHints : [],
        _repoMatched: Boolean(fam.repoMatched),
        _belongsToCurrentRepo: typeof fam.belongsToCurrentRepo === 'boolean' ? fam.belongsToCurrentRepo : undefined,
        repoScope: fam.repoScope || undefined,
        cwd: agent.cwd || fam.cwd || fam._rawCwd || '',
        workspaceRoot: agent.workspaceRoot || fam.workspaceRoot || fam._workspaceRoot || '',
        _isLocalFleet: fam.host === 'local' || fam.host === 'sandbox',
      });
    }
  }
  return flat;
}
function evaluateMilestoneBlockers(milestones, tasks, sessionsById, store) {
  const releasedSet = new Set(store.releasedMilestoneIds || []);
  const completedSplitTaskSet = new Set(store.completedSplitTaskIds || []);
  const milestoneMap = new Map(milestones.map(m => [m.milestoneId, m]));
  for (const t of tasks) {
    if (releasedSet.has(t.milestoneId)) {
      t.status = 'done';
    } else if (completedSplitTaskSet.has(t.taskId) && t.status !== 'done') {
      t.status = t.gateName ? 'waiting_gate' : 'done';
    }
  }
  for (const ms of milestones) {
    const msTasks = tasks.filter(t => t.milestoneId === ms.milestoneId);
    const boundSessIds = new Set();
    for (const t of msTasks) {
      for (const sid of t.boundSessionIds) boundSessIds.add(sid);
    }
    const blockers = [];
    for (const sid of boundSessIds) {
      const sess = sessionsById.get(sid);
      if (!sess) continue;
      if (sess.status !== 'handed_off' && (sess.status === 'error' || sess.lastHttpError)) {
        const errCode = sess.lastHttpError?.statusCode || 'ERROR';
        blockers.push(`${sid} 存在 HTTP ${errCode} 报错`);
      } else if (
        sess.watermarkLevel === 'high_watermark'
        && sess.status !== 'handed_off'
        && !(sess.status === 'completed' && msTasks.length > 0 && msTasks.every(t => t.status === 'done'))
      ) {
        blockers.push(`${sid} 上下文水位 ${sess.trueWindowPercent}% 超 35% 红线`);
      } else if (sess.parentSessionId && sess.status === 'running') {
        blockers.push(`拆半子批次 ${sid} 仍在运行中`);
      }
    }
    // 同步检查是否由 splitHalfGroups 产生的子批次仍在运行
    for (const [parentId, sg] of Object.entries(store.splitHalfGroups || {})) {
      const parentSess = sessionsById.get(parentId);
      if (!parentSess) continue;
      const affectsMs = parentSess.boundTaskIds.some(tid => msTasks.some(mt => mt.taskId === tid));
      if (affectsMs && Array.isArray(sg.childSessions) && sg.childSessions.some(c => c.status === 'running')) {
        const runningNames = sg.childSessions.filter(c => c.status === 'running').map(c => c.sessionId);
        const msg = `等待拆半子批次 (${runningNames.join(' / ')}) 运行完成`;
        if (!blockers.includes(msg)) blockers.push(msg);
      }
    }
    if (blockers.length > 0) {
      ms.status = 'blocked';
    } else if (releasedSet.has(ms.milestoneId)) {
      ms.status = 'done';
    } else if (msTasks.length > 0 && msTasks.every(t => t.status === 'done')) {
      ms.status = ms.gateName ? 'waiting_gate' : 'done';
    } else if (msTasks.some(t => t.status === 'blocked')) {
      ms.status = 'blocked';
    } else if (msTasks.some(t => t.status === 'waiting_gate')) {
      ms.status = 'waiting_gate';
    } else if (msTasks.some(t => t.status === 'in_progress') || [...boundSessIds].some(id => sessionsById.get(id)?.status === 'running')) {
      ms.status = 'in_progress';
    }
  }
  reconcileSpecTaskStatusConflicts(milestones, tasks);
  // 下游依赖传递阻断（例如 M3 未放行/受阻前，依赖 M3 的 M4 保持 blocked）
  for (let i = 0; i < milestones.length; i += 1) {
    const ms = milestones[i];
    const msTasks = tasks.filter(t => t.milestoneId === ms.milestoneId);
    const depMilestoneIds = new Set();
    for (const t of msTasks) {
      for (const depTaskId of t.dependsOnTaskIds || []) {
        const depTask = tasks.find(x => x.taskId === depTaskId);
        if (depTask && depTask.milestoneId !== ms.milestoneId) {
          depMilestoneIds.add(depTask.milestoneId);
        } else if (milestoneMap.has(depTaskId) && depTaskId !== ms.milestoneId) {
          depMilestoneIds.add(depTaskId);
        }
      }
    }
    for (const depMsId of depMilestoneIds) {
      const depMs = milestoneMap.get(depMsId);
      if (depMs && depMs.status !== 'done') {
        ms.status = 'blocked';
      }
    }
  }
}
/**
 * 聚合生成严格符合 task-session-bindings@1 Schema 的任务-会话双向编排视图。
 */
export async function buildTaskSessionOrchestration({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  hostHomeDir = null,
  catalog = null,
  fleetPayload = null,
  sandboxActive = false,
  env = process.env,
  sessionsSeed = null,
  executionPlanFiles = null,
  acpPlanSteps = null,
  handoffDocs = null,
  handoffBundle = null,
} = {}) {
  const { layout, store } = await readTaskBindingsStore({ workspaceRoot, homeDir, runtimeBaseDir });
  const derived = await deriveBusinessTaskTree({
    workspaceRoot: layout.rootReal,
    homeDir,
    runtimeBaseDir,
    executionPlanFiles,
    acpPlanSteps,
    handoffDocs,
    handoffBundle,
  });
  let rawSessions = Array.isArray(sessionsSeed) ? sessionsSeed : null;
  const fromSeed = Array.isArray(sessionsSeed);
  if (!rawSessions) {
    const fleet = fleetPayload && Array.isArray(fleetPayload.families)
      ? fleetPayload
      : await collectSessionFleet({
          root: layout.rootReal,
          catalog,
          sandboxActive,
          hostHomeDir,
          env,
        });
    rawSessions = annotateFleetSessionsWithRepoScope(collectRawSessionsFromFleet(fleet), layout.rootReal);
  }
  let localSessionSummaries = [];
  let localAnchorIndex = {};
  try {
    const localRes = await listSessionSummaries({
      workspaceRoot: layout.rootReal,
      homeDir,
      runtimeBaseDir,
    });
    localSessionSummaries = Array.isArray(localRes?.sessions) ? localRes.sessions : [];
    localAnchorIndex = localRes?.anchorPrimaryIndex && typeof localRes.anchorPrimaryIndex === 'object'
      ? localRes.anchorPrimaryIndex
      : {};
  } catch {}
  const localRawSessions = localSessionSummaries.map(summary => ({
    sessionId: summary.sessionId,
    title: summary.title || '',
    status: summary.status || 'completed',
    role: summary.role || 'explore',
    dispatchTier: summary.dispatchTier || null,
    hostId: summary.hostId || 'claude-code',
    modelId: summary.modelId || 'unknown',
    modelFamily: summary.modelFamily || null,
    anchor: summary.anchor || null,
    createdAt: summary.createdAt || null,
    updatedAt: summary.updatedAt || null,
    writePaths: Array.isArray(summary.writePaths) ? summary.writePaths : [],
    name: summary.title || summary.sessionId,
    duty: summary.title || summary.sessionId,
    _localStudioSession: true,
  }));
  const mergedRawSessions = [...localRawSessions, ...(rawSessions || [])];
  const sessions = normalizeIncomingSessions(mergedRawSessions, layout.rootReal, store, { isSeed: fromSeed });
  const sessionsById = new Map(sessions.map(s => [s.sessionId, s]));
  const tasksById = new Map(derived.tasks.map(t => [t.taskId, t]));
  const archivedSet = new Set(store.archivedSessionIds || []);
  const bindings = [];
  const bindingKeySet = new Set();
  // 合并本地注册表 anchorPrimaryIndex 与持久化索引，解析会话规范锚点 UID（含合并别名）
  const anchorIndex = {
    ...(store.anchorPrimaryIndex && typeof store.anchorPrimaryIndex === 'object' ? store.anchorPrimaryIndex : {}),
    ...localAnchorIndex,
  };
  const indexedUidBySessionId = new Map();
  for (const [uid, entry] of Object.entries(anchorIndex)) {
    if (!entry || typeof entry !== 'object') continue;
    for (const sid of Array.isArray(entry.sessionIds) ? entry.sessionIds : []) {
      indexedUidBySessionId.set(String(sid), uid);
    }
    if (entry.primarySessionId) indexedUidBySessionId.set(String(entry.primarySessionId), uid);
  }
  for (const sess of sessions) {
    let uid = sess.explicitAnchorUid || '';
    const indexedUid = indexedUidBySessionId.get(sess.sessionId) || '';
    if (!uid && indexedUid) uid = indexedUid;
    if (uid && !anchorIndex[uid]) {
      for (const [canonicalUid, entry] of Object.entries(anchorIndex)) {
        if (entry && Array.isArray(entry.aliases) && entry.aliases.includes(uid)) {
          uid = canonicalUid;
          break;
        }
      }
    }
    sess.resolvedAnchorUid = uid || null;
  }
  const REQ_ID_RE = /\bREQ-[A-Z0-9]+(?:-[A-Z0-9]+)*\b/gi;
  const extractReqIds = values => {
    const found = new Set();
    for (const val of values) {
      const text = String(val ?? '');
      if (!text) continue;
      for (const m of text.matchAll(REQ_ID_RE)) {
        const id = m[0].toUpperCase();
        if (id) found.add(id);
      }
    }
    return [...found];
  };
  const taskReqIdSet = task => new Set([
    ...(Array.isArray(task.relatedRequirements) ? task.relatedRequirements.map(r => String(r).toUpperCase()) : []),
    ...extractReqIds([task.taskId, task.title, task.specId, task.specUid, task.changeReason]),
  ]);
  const sessionReqIds = sess => extractReqIds([
    sess.explicitAnchorUid,
    sess.resolvedAnchorUid,
    sess.anchor?.uid,
    sess._prompt,
    sess._duty,
    sess._name,
    ...(sess._rawTags || []),
    ...(sess._rawTaskIds || []),
    sess._rawTaskId,
  ]);
  const collectWriteSetMatches = sess => {
    const sPaths = [...new Set((sess.writePaths || []).map(p => normalizeRelativeWritePath(p, layout.rootReal)).filter(Boolean))];
    if (sPaths.length === 0) return [];
    return derived.tasks.filter(task => {
      const tPaths = [...new Set((task.expectedWritePaths || []).map(p => normalizeRelativeWritePath(p, layout.rootReal)).filter(Boolean))];
      if (tPaths.length === 0) return false;
      return sPaths.some(sp => {
        if (tPaths.includes(sp)) return true;
        return tPaths.some(tp => {
          if (tp.endsWith('/**')) return sp.startsWith(tp.slice(0, -2));
          if (tp.endsWith('/*')) return sp.startsWith(tp.slice(0, -1));
          if (!/\.[a-z0-9]{1,8}$/i.test(tp)) {
            const cleanDir = tp.replace(/\/+$/, '');
            return Boolean(cleanDir) && sp.startsWith(`${cleanDir}/`);
          }
          return false;
        });
      });
    });
  };
  const collectReqMatches = sess => {
    const reqIds = sessionReqIds(sess);
    if (reqIds.length === 0) return [];
    return derived.tasks.filter(task => {
      const tReqs = taskReqIdSet(task);
      for (const rid of reqIds) {
        if (tReqs.has(rid)) return true;
      }
      return false;
    });
  };
  const assignCandidates = (sess, taskList) => {
    const ids = [...new Set((taskList || []).map(t => t.taskId).filter(Boolean))];
    if (ids.length === 0) return;
    sess.candidateTaskIds = [...new Set([...(sess.candidateTaskIds || []), ...ids])];
  };
  const addBinding = ({ taskId, sessionId, bindingSource, score, matchedSignals, pinnedAt = null }) => {
    const task = tasksById.get(taskId);
    const sess = sessionsById.get(sessionId);
    if (!task || !sess) return;
    const key = `${taskId}::${sessionId}`;
    if (bindingKeySet.has(key)) return;
    bindingKeySet.add(key);
    bindings.push({
      bindingId: `bind:${taskId}:${sessionId}`,
      taskId,
      sessionId,
      bindingSource,
      score: Math.min(100, Math.max(0, Number(score) || 0)),
      matchedSignals: [...new Set(matchedSignals)],
      pinnedAt,
    });
    if (!task.boundSessionIds.includes(sessionId)) task.boundSessionIds.push(sessionId);
    if (!sess.boundTaskIds.includes(taskId)) sess.boundTaskIds.push(taskId);
  };
  // 1. 注入 taskOvernightPolicies
  for (const t of derived.tasks) {
    const pol = store.taskOvernightPolicies?.[t.taskId] || null;
    if (pol) {
      t.overnightPolicy = {
        autoRunUntilNextGate: Boolean(pol.autoRunUntilNextGate),
        dndWindow: pol.dndWindow || { ...DEFAULT_DND_WINDOW },
        pausedAtGateId: pol.pausedAtGateId ?? null,
      };
    }
  }

  // 2. 应用人工持久化归属（manual_pinned）
  for (const [sessionId, entries] of Object.entries(store.manualBindings || {})) {
    if (archivedSet.has(sessionId)) continue;
    for (const ent of Array.isArray(entries) ? entries : []) {
      addBinding({
        taskId: ent.taskId,
        sessionId,
        bindingSource: 'manual_pinned',
        score: 100,
        matchedSignals: ['task_id'],
        pinnedAt: ent.pinnedAt || null,
      });
    }
  }

  // 3. 继承拆半子批次的父任务绑定
  for (const sess of sessions) {
    if (archivedSet.has(sess.sessionId)) continue;
    for (const inheritedTid of sess._inheritedTaskIds || []) {
      addBinding({
        taskId: inheritedTid,
        sessionId: sess.sessionId,
        bindingSource: 'explicit_task_id',
        score: 100,
        matchedSignals: ['task_id'],
      });
    }
  }

  // 4. 自动归属：本地 Studio 会话严格按 anchor.uid > REQ-* 唯一 > 写集唯一；外部编队保持原三维评分（他仓会话不自动绑定本仓任务）
  for (const sess of sessions) {
    if (archivedSet.has(sess.sessionId) || sess.repoScope === 'other_repo') continue;
    const useStrictPriority = Boolean(sess.isLocalStudioSession || sess.explicitAnchorUid || sess.resolvedAnchorUid);
    if (useStrictPriority) {
      const anchorUid = sess.resolvedAnchorUid || sess.explicitAnchorUid || '';
      if (anchorUid) {
        const exactById = derived.tasks.filter(t => t.taskId === anchorUid);
        if (exactById.length === 1) {
          addBinding({
            taskId: exactById[0].taskId,
            sessionId: sess.sessionId,
            bindingSource: 'anchor_exact',
            score: 100,
            matchedSignals: ['anchor_uid', 'task_id'],
          });
          continue;
        }
        if (exactById.length > 1) {
          assignCandidates(sess, exactById);
          continue;
        }
        const specTasks = derived.tasks.filter(t => t.specUid === anchorUid);
        if (specTasks.length === 1) {
          addBinding({
            taskId: specTasks[0].taskId,
            sessionId: sess.sessionId,
            bindingSource: 'anchor_exact',
            score: 100,
            matchedSignals: ['anchor_uid', 'spec_uid'],
          });
          continue;
        }
        if (specTasks.length > 1) {
          assignCandidates(sess, specTasks);
          continue;
        }
        // 显式 anchor.uid 未精确命中任何规格任务时，绝不降级按 REQ/写集自动绑定，仅作候选提示
        assignCandidates(sess, collectReqMatches(sess));
        assignCandidates(sess, collectWriteSetMatches(sess));
        continue;
      }
      // 无显式 anchor：按关联需求 REQ-* 唯一命中 > 写集路径唯一命中
      const reqMatches = collectReqMatches(sess);
      if (reqMatches.length === 1) {
        addBinding({
          taskId: reqMatches[0].taskId,
          sessionId: sess.sessionId,
          bindingSource: 'req_unique',
          score: 90,
          matchedSignals: ['requirement', 'req_id'],
        });
        continue;
      }
      if (reqMatches.length > 1) {
        assignCandidates(sess, reqMatches);
        continue;
      }
      const writeMatches = collectWriteSetMatches(sess);
      if (writeMatches.length === 1) {
        addBinding({
          taskId: writeMatches[0].taskId,
          sessionId: sess.sessionId,
          bindingSource: 'write_set_unique',
          score: 80,
          matchedSignals: ['write_set'],
        });
        continue;
      }
      if (writeMatches.length > 1) {
        assignCandidates(sess, writeMatches);
        continue;
      }
      // 无锚点且无唯一信号：若无显式 taskId 命中则保持游离池
      if (!sess.isLocalStudioSession) {
        const scoreView = {
          taskId: sess._rawTaskId,
          taskIds: sess._rawTaskIds,
          tags: sess._rawTags,
          prompt: sess._prompt,
          duty: sess._duty,
          name: sess._name,
          writePaths: sess.writePaths,
          startedAt: sess._startedAt,
          updatedAt: sess._updatedAt,
        };
        for (const task of derived.tasks) {
          const res = scoreSessionToTask(scoreView, task, layout.rootReal);
          if (res.explicitTaskIdMatch) {
            addBinding({
              taskId: task.taskId,
              sessionId: sess.sessionId,
              bindingSource: 'explicit_task_id',
              score: res.score,
              matchedSignals: res.matchedSignals,
            });
          }
        }
      }
      continue;
    }
    const scoreView = {
      taskId: sess._rawTaskId,
      taskIds: sess._rawTaskIds,
      tags: sess._rawTags,
      prompt: sess._prompt,
      duty: sess._duty,
      name: sess._name,
      writePaths: sess.writePaths,
      startedAt: sess._startedAt,
      updatedAt: sess._updatedAt,
    };
    for (const task of derived.tasks) {
      const res = scoreSessionToTask(scoreView, task, layout.rootReal);
      if (res.explicitTaskIdMatch || res.score >= 50) {
        addBinding({
          taskId: task.taskId,
          sessionId: sess.sessionId,
          bindingSource: res.explicitTaskIdMatch ? 'explicit_task_id' : 'auto_heuristic',
          score: res.score,
          matchedSignals: res.matchedSignals,
        });
      }
    }
  }

  // 4b. 若子会话通过 task_id / write_set 绑定了任务，启发式向未绑定的直系父会话传导归属
  let propagated = true;
  let depthGuard = 0;
  while (propagated && depthGuard < 8) {
    propagated = false;
    depthGuard += 1;
    const snapshot = [...bindings];
    for (const b of snapshot) {
      if (b.bindingSource !== 'explicit_task_id' && b.bindingSource !== 'auto_heuristic' && b.bindingSource !== 'manual_pinned') {
        continue;
      }
      const childSess = sessionsById.get(b.sessionId);
      if (!childSess || !childSess.parentSessionId || archivedSet.has(childSess.sessionId)) continue;
      const parentSess = sessionsById.get(childSess.parentSessionId);
      if (!parentSess || archivedSet.has(parentSess.sessionId)) continue;
      const key = `${b.taskId}::${parentSess.sessionId}`;
      if (!bindingKeySet.has(key)) {
        addBinding({
          taskId: b.taskId,
          sessionId: parentSess.sessionId,
          bindingSource: 'auto_heuristic',
          score: 55,
          matchedSignals: ['write_set'],
        });
        propagated = true;
      }
    }
  }

  // 5. 确定各会话池状态与游离探索会话池（他仓会话保留记录供前端折叠，不混入本仓待归属池）
  const unboundSessionIds = [];
  for (const sess of sessions) {
    if (archivedSet.has(sess.sessionId)) {
      sess.poolStatus = 'archived';
    } else if (sess.boundTaskIds.length > 0) {
      sess.poolStatus = 'bound';
    } else {
      sess.poolStatus = 'unbound_pool';
      if (sess.repoScope !== 'other_repo') unboundSessionIds.push(sess.sessionId);
    }
  }

  // 6. 诚实计算里程碑状态与阻塞门禁
  evaluateMilestoneBlockers(derived.milestones, derived.tasks, sessionsById, store);

  // 7. 剥离内部临时评分字段，严格输出符合 task-session-bindings@1 Schema 及安全展示字段的对象
  const artifactTitleMap = await buildWorkspaceArtifactTitleMap(layout.rootReal);
  const publicSessions = sessions.map(sess => {
    const rawDutyText = sess._duty || (sess._name && sess._name !== sess.sessionId ? sess._name : '') || '';
    const baseDutyTitle = humanizeSessionDuty(rawDutyText, sess.sessionId, {
      isParent: !sess.parentSessionId,
    });
    const boundPrimaryTask = sess.boundTaskIds.length > 0 ? tasksById.get(sess.boundTaskIds[0]) : null;
    let displayTitle = cleanChangeReasonText(baseDutyTitle, artifactTitleMap);
    if (
      (!displayTitle || /^你(?:正在|负责|需要)?(?:实施|执行|完成)\s*[「"]?.{0,6}$/.test(displayTitle))
      && boundPrimaryTask?.displayTitle
    ) {
      displayTitle = `推进「${boundPrimaryTask.displayTitle.slice(0, 32)}」`;
    }
    if (!displayTitle) {
      displayTitle = sess.writePaths?.length > 0
        ? summarizePathsByCapability(sess.writePaths, { maxAreas: 2, verb: '实现与调整' })
        : (sess.parentSessionId ? '专项执行子会话' : '主控统筹会话');
    }
    const changeSummary = Array.isArray(sess.writePaths) && sess.writePaths.length > 0
      ? summarizePathsByCapability(sess.writePaths, { verb: '本次修改' })
      : (String(sess.dispatchTier || '').toLowerCase() === 'exec'
        ? '受控执行（未产生文件改动）'
        : '只读调研与核查（未改动源码文件）');
    return {
      sessionId: sess.sessionId, parentSessionId: sess.parentSessionId,
      name: sess._name || sess.sessionId, displayTitle, rawRole: rawDutyText, changeSummary,
      ...(sess.dispatchTier ? { dispatchTier: sess.dispatchTier } : {}),
      host: sess.host,
      hostId: sess.hostId,
      modelId: sess.modelId,
      modelTier: sess.modelTier,
      status: sess.status,
      updatedAt: sess._updatedAt || null,
      occupancyTokens: sess.occupancyTokens,
      contextWindowTokens: sess.contextWindowTokens,
      contextWindowSource: sess.contextWindowSource,
      trueWindowPercent: sess.trueWindowPercent,
      windowRatioBp: sess.windowRatioBp,
      watermarkLevel: sess.watermarkLevel,
      writePaths: sess.writePaths,
      lastHttpError: sess.lastHttpError,
      boundTaskIds: sess.boundTaskIds,
      poolStatus: sess.poolStatus,
      repoScope: sess.repoScope || 'current_repo',
      belongsToCurrentRepo: sess.belongsToCurrentRepo !== false,
      anchor: sess.anchor || null,
      candidateTaskIds: [...new Set(sess.candidateTaskIds || [])],
      isLocalStudioSession: Boolean(sess.isLocalStudioSession),
    };
  });

  return {
    schemaVersion: TASK_SESSION_BINDINGS_SCHEMA,
    rootDigest: layout.rootDigest,
    generatedAt: new Date().toISOString(),
    sourcePriorityOrder: [...derived.sourcePriorityOrder],
    milestones: derived.milestones,
    tasks: derived.tasks,
    sessions: publicSessions,
    bindings,
    unboundSessionIds,
  };
}
