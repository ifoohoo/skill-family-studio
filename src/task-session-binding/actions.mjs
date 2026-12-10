// @requirement REQ-STUDIO-018
// @feature STU021
// @scenario S-026
// 人工归属/归档控制与编排批控动作（502 重发、档位切换、夜间连跑与高水位拆半）。

import { enqueueForRoot, resolveStudioRuntimeLayout } from '../runtime-store.mjs';
import {
  DEFAULT_DND_WINDOW,
  VALID_MODEL_TIERS,
  makeBindingError,
} from './constants-and-metrics.mjs';
import { buildTaskSessionOrchestration } from './orchestration.mjs';
import { readTaskBindingsStore, writeTaskBindingsStore } from './store-and-scoring.mjs';

/**
 * 将游离探索会话人工归属至指定业务任务（manual_pinned）、撤回（undo）或归档隐藏（archived）。
 */
export async function bindSessionToTask({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sessionId,
  taskId = null,
  action = 'pin',
  ...orchOpts
} = {}) {
  const cleanSessionId = String(sessionId ?? '').trim();
  if (!cleanSessionId) {
    throw makeBindingError('INVALID_SESSION_ID', '缺少会话标识 sessionId。', 400);
  }
  const cleanAction = String(action || 'pin').trim().toLowerCase();
  const cleanTaskId = taskId ? String(taskId).trim() : null;

  const preLayout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await enqueueForRoot(`task-bindings:${preLayout.rootDigest}`, async () => {
    const { layout, storePath, store } = await readTaskBindingsStore({ workspaceRoot, homeDir, runtimeBaseDir });
    const nowIso = new Date().toISOString();

    if (cleanAction === 'archive') {
      if (!store.archivedSessionIds.includes(cleanSessionId)) {
        store.archivedSessionIds.push(cleanSessionId);
      }
    } else if (cleanAction === 'unarchive') {
      store.archivedSessionIds = store.archivedSessionIds.filter(id => id !== cleanSessionId);
    } else if (cleanAction === 'undo') {
      if (cleanTaskId) {
        const list = Array.isArray(store.manualBindings[cleanSessionId]) ? store.manualBindings[cleanSessionId] : [];
        const filtered = list.filter(item => item.taskId !== cleanTaskId);
        if (filtered.length > 0) store.manualBindings[cleanSessionId] = filtered;
        else delete store.manualBindings[cleanSessionId];
      } else {
        delete store.manualBindings[cleanSessionId];
      }
    } else if (cleanAction === 'pin' || cleanAction === 'assign') {
      if (!cleanTaskId) {
        throw makeBindingError('INVALID_TASK_ID', '人工归属会话时必须指定目标 taskId。', 400);
      }
      store.archivedSessionIds = store.archivedSessionIds.filter(id => id !== cleanSessionId);
      const list = Array.isArray(store.manualBindings[cleanSessionId]) ? store.manualBindings[cleanSessionId] : [];
      if (!list.some(item => item.taskId === cleanTaskId)) {
        list.push({ taskId: cleanTaskId, pinnedAt: nowIso });
      }
      store.manualBindings[cleanSessionId] = list;
    } else {
      throw makeBindingError('INVALID_BIND_ACTION', `不支持的绑定操作：${cleanAction}`, 400);
    }

    await writeTaskBindingsStore({ layout, storePath, store });
  });

  const orchestration = await buildTaskSessionOrchestration({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    ...orchOpts,
  });

  return {
    ok: true,
    action: cleanAction,
    sessionId: cleanSessionId,
    taskId: cleanTaskId,
    orchestration,
  };
}

/**
 * 执行编排批控与高水位拆半重派：
 * - retry_502_batch：仅重发 HTTP 502 失败分片，绝不重跑已完成批次
 * - switch_model_tier：切换模型档位 (pro | flash | flash_lite)
 * - run_until_next_gate：设置跨睡眠免打扰连跑（默认 23:00~07:30），抵达 Gate 自动挂起
 * - split_half_redispatch / undo_split_half / complete_split_children：高水位拆半与诚实阻断演进
 */
export async function executeFleetBatchAction({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  action,
  sessionId = null,
  taskId = null,
  milestoneId = null,
  failedBatchId = null,
  modelTier = null,
  dndWindow = null,
  remainingWorkItems = null,
  ...orchOpts
} = {}) {
  const cleanAction = String(action ?? '').trim();
  const preOrch = await buildTaskSessionOrchestration({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    ...orchOpts,
  });

  const preLayout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  let actionSummary = {};

  await enqueueForRoot(`task-bindings:${preLayout.rootDigest}`, async () => {
    const { layout, storePath, store } = await readTaskBindingsStore({ workspaceRoot, homeDir, runtimeBaseDir });
    const nowIso = new Date().toISOString();

    if (cleanAction === 'retry_502_batch') {
      const targetId = String(sessionId || failedBatchId || '').trim();
      const targetBatchId = String(failedBatchId || '').trim();
      const targetSession = (sessionId && preOrch.sessions.find(s => s.sessionId === String(sessionId).trim()))
        || (targetBatchId && preOrch.sessions.find(s => s.lastHttpError?.failedBatchId === targetBatchId))
        || (targetId && preOrch.sessions.find(s => s.sessionId === targetId || s.lastHttpError?.failedBatchId === targetId))
        || preOrch.sessions.find(s => s.lastHttpError?.statusCode === 502);
      if (!targetSession) {
        throw makeBindingError('BATCH_NOT_FOUND', '未找到需要重发的 HTTP 502 失败批次。', 404);
      }
      const prevRetry = store.retriedBatches[targetSession.sessionId]?.retryCount || 0;
      const nextRetryCount = prevRetry + 1;
      store.retriedBatches[targetSession.sessionId] = {
        retriedAt: nowIso,
        retryCount: nextRetryCount,
        failedBatchId: targetBatchId || targetSession.lastHttpError?.failedBatchId || targetSession.sessionId,
        status: 'completed',
        sessionSnapshot: {
          sessionId: targetSession.sessionId,
          parentSessionId: targetSession.parentSessionId ?? null,
          host: targetSession.host || 'antigravity',
          hostId: targetSession.hostId || 'antigravity',
          modelId: targetSession.modelId || 'gemini-4',
          modelTier: targetSession.modelTier || 'flash',
          occupancyTokens: targetSession.occupancyTokens ?? 0,
          contextWindowTokens: targetSession.contextWindowTokens ?? 100000,
          boundTaskIds: [...(targetSession.boundTaskIds || [])],
          writePaths: [...(targetSession.writePaths || [])],
          name: targetSession._name || targetSession.sessionId,
        },
      };
      actionSummary = {
        retriedSessionId: targetSession.sessionId,
        failedBatchId: store.retriedBatches[targetSession.sessionId].failedBatchId,
        retryCount: nextRetryCount,
        replayedCompletedBatches: 0,
      };
    } else if (cleanAction === 'switch_model_tier') {
      if (!VALID_MODEL_TIERS.includes(modelTier)) {
        throw makeBindingError(
          'INVALID_MODEL_TIER',
          `不支持的模型档位：${String(modelTier ?? '')}（仅支持 pro / flash / flash_lite）。`,
          400,
        );
      }
      const affectedIds = [];
      if (sessionId) affectedIds.push(String(sessionId));
      if (taskId) {
        const task = preOrch.tasks.find(t => t.taskId === taskId);
        for (const sid of task?.boundSessionIds || []) {
          const s = preOrch.sessions.find(x => x.sessionId === sid);
          if (s && s.status !== 'completed') affectedIds.push(sid);
        }
      }
      for (const sid of [...new Set(affectedIds)]) {
        store.modelTierOverrides[sid] = modelTier;
      }
      actionSummary = { modelTier, updatedSessionIds: [...new Set(affectedIds)] };
    } else if (cleanAction === 'run_until_next_gate') {
      const win = dndWindow && typeof dndWindow === 'object'
        ? { start: String(dndWindow.start || DEFAULT_DND_WINDOW.start), end: String(dndWindow.end || DEFAULT_DND_WINDOW.end) }
        : { ...DEFAULT_DND_WINDOW };
      if (!/^\d{2}:\d{2}$/.test(win.start) || !/^\d{2}:\d{2}$/.test(win.end)) {
        throw makeBindingError('INVALID_DND_WINDOW', '免打扰时间窗格式须为 HH:MM。', 400);
      }
      const nextGateMilestone = preOrch.milestones.find(m => m.gateName && m.status !== 'done') || null;
      const targetTasks = taskId
        ? preOrch.tasks.filter(t => t.taskId === taskId)
        : preOrch.tasks.filter(t => t.status !== 'done');
      for (const t of targetTasks) {
        store.taskOvernightPolicies[t.taskId] = {
          autoRunUntilNextGate: true,
          dndWindow: win,
          pausedAtGateId: nextGateMilestone?.milestoneId || null,
        };
      }
      actionSummary = {
        autoRunUntilNextGate: true,
        overnightPolicy: {
          autoRunUntilNextGate: true,
          dndWindow: win,
          pausedAtGateId: nextGateMilestone?.milestoneId || null,
        },
        dndWindow: win,
        pausedAtGateId: nextGateMilestone?.milestoneId || null,
        affectedTaskIds: targetTasks.map(t => t.taskId),
      };
    } else if (cleanAction === 'split_half_redispatch') {
      const targetSession = sessionId
        ? preOrch.sessions.find(s => s.sessionId === sessionId)
        : preOrch.sessions.find(s => s.watermarkLevel === 'high_watermark' && s.status !== 'handed_off');
      if (!targetSession) {
        throw makeBindingError('SPLIT_TARGET_NOT_FOUND', '未找到需要拆半重派的高水位或异常会话。', 404);
      }
      const workItems = Array.isArray(remainingWorkItems) && remainingWorkItems.length > 0
        ? remainingWorkItems
        : (targetSession.writePaths.length > 0 ? targetSession.writePaths : ['part-a', 'part-b']);
      const mid = Math.max(1, Math.ceil(workItems.length / 2));
      const leftPaths = workItems.slice(0, mid);
      const rightPaths = workItems.slice(mid).length > 0 ? workItems.slice(mid) : leftPaths;

      const childA = `${targetSession.sessionId}-A`;
      const childB = `${targetSession.sessionId}-B`;
      const inheritedTaskIds = [...new Set([
        ...(taskId ? [String(taskId)] : []),
        ...targetSession.boundTaskIds,
      ])];

      store.splitHalfGroups[targetSession.sessionId] = {
        parentSessionId: targetSession.sessionId,
        prevStatus: targetSession.status,
        splitAt: nowIso,
        parentSnapshot: {
          sessionId: targetSession.sessionId,
          parentSessionId: targetSession.parentSessionId ?? null,
          host: targetSession.host || 'antigravity',
          hostId: targetSession.hostId || 'antigravity',
          modelId: targetSession.modelId || 'gemini-4',
          modelTier: targetSession.modelTier || 'flash',
          occupancyTokens: targetSession.occupancyTokens ?? 0,
          contextWindowTokens: targetSession.contextWindowTokens ?? 100000,
          boundTaskIds: [...inheritedTaskIds],
          writePaths: [...(targetSession.writePaths || [])],
          name: targetSession._name || targetSession.sessionId,
        },
        childSessions: [
          {
            sessionId: childA,
            name: `${targetSession.sessionId} 子批次 A`,
            duty: '拆半后左半写集执行',
            status: 'running',
            occupancyTokens: Math.round(targetSession.contextWindowTokens * 0.12),
            writePaths: leftPaths,
            inheritedTaskIds,
            startedAt: nowIso,
            updatedAt: nowIso,
          },
          {
            sessionId: childB,
            name: `${targetSession.sessionId} 子批次 B`,
            duty: '拆半后右半写集执行',
            status: 'running',
            occupancyTokens: Math.round(targetSession.contextWindowTokens * 0.11),
            writePaths: rightPaths,
            inheritedTaskIds,
            startedAt: nowIso,
            updatedAt: nowIso,
          },
        ],
      };

      actionSummary = {
        parentSessionId: targetSession.sessionId,
        parentStatus: 'handed_off',
        childSessionIds: [childA, childB],
        inheritedTaskIds,
        splitRecord: {
          parentSessionId: targetSession.sessionId,
          children: store.splitHalfGroups[targetSession.sessionId].childSessions,
        },
      };
    } else if (cleanAction === 'undo_split_half') {
      const requestedId = String(sessionId || '').trim();
      const matchedKey = requestedId
        ? (store.splitHalfGroups?.[requestedId]
            ? requestedId
            : Object.keys(store.splitHalfGroups || {}).find(k => k.toLowerCase() === requestedId.toLowerCase()) || requestedId)
        : String(Object.keys(store.splitHalfGroups || {})[0] || '').trim();
      const sg = store.splitHalfGroups?.[matchedKey];
      if (!matchedKey || !sg) {
        throw makeBindingError('SPLIT_GROUP_NOT_FOUND', `未找到可撤回的拆半记录：${matchedKey}`, 404);
      }
      const revertedTasks = new Set((sg.childSessions || []).flatMap(c => c.inheritedTaskIds || []));
      store.completedSplitTaskIds = (store.completedSplitTaskIds || []).filter(tid => !revertedTasks.has(tid));
      delete store.splitHalfGroups[matchedKey];
      actionSummary = { revertedParentSessionId: matchedKey };
    } else if (cleanAction === 'complete_split_children') {
      const requestedId = String(sessionId || '').trim();
      const matchedKey = requestedId
        ? (store.splitHalfGroups?.[requestedId]
            ? requestedId
            : Object.keys(store.splitHalfGroups || {}).find(k => k.toLowerCase() === requestedId.toLowerCase()) || requestedId)
        : String(Object.keys(store.splitHalfGroups || {})[0] || '').trim();
      const sg = store.splitHalfGroups?.[matchedKey];
      if (!matchedKey || !sg) {
        throw makeBindingError('SPLIT_GROUP_NOT_FOUND', `未找到拆半子批次组：${matchedKey}`, 404);
      }
      for (const ch of sg.childSessions || []) {
        ch.status = 'completed';
        ch.updatedAt = nowIso;
      }
      const affectedTaskIds = [...new Set((sg.childSessions || []).flatMap(c => c.inheritedTaskIds || []))];
      for (const tid of affectedTaskIds) {
        if (!store.completedSplitTaskIds.includes(tid)) {
          store.completedSplitTaskIds.push(tid);
        }
      }
      actionSummary = {
        completedParentSessionId: matchedKey,
        completedChildIds: (sg.childSessions || []).map(c => c.sessionId),
        completedTaskIds: affectedTaskIds,
      };
    } else if (cleanAction === 'release_gate') {
      const targetMsId = String(milestoneId || taskId || '').trim().toUpperCase();
      const targetMs = preOrch.milestones.find(m => m.milestoneId.toUpperCase() === targetMsId);
      if (!targetMs) {
        throw makeBindingError('MILESTONE_NOT_FOUND', `未找到指定里程碑：${targetMsId}`, 404);
      }
      if (targetMs.status === 'blocked') {
        throw makeBindingError('GATE_BLOCKED_BY_ACTIVE_ISSUES', `里程碑 ${targetMs.milestoneId} 仍存在阻断项，严禁强行放行门禁。`, 409);
      }
      if (!store.releasedMilestoneIds.includes(targetMs.milestoneId)) {
        store.releasedMilestoneIds.push(targetMs.milestoneId);
      }
      actionSummary = { releasedMilestoneId: targetMs.milestoneId };
    } else {
      throw makeBindingError('INVALID_BATCH_ACTION', `不支持的编排批控动作：${cleanAction}`, 400);
    }

    await writeTaskBindingsStore({ layout, storePath, store });
  });

  const orchestration = await buildTaskSessionOrchestration({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    ...orchOpts,
  });

  return {
    ok: true,
    action: cleanAction,
    ...actionSummary,
    orchestration,
  };
}
