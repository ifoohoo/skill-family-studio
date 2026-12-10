// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU001
// @feature STU002
// @feature STU003
// @feature STU005
// @feature STU006
// @feature STU008
// @feature STU010
// @feature STU012
// @feature STU018
// @feature STU019
// @feature STU020
// @feature STU021
// @feature STU022
// @design design-studio-ui-architecture
// 任务编队空闲刷新与编排状态合并

import { createDefaultTaskFleetState } from '../overview-ui.mjs';
import {
  callV1ApiWithFallback,
  normalizeAgentHost,
} from '../tri-shell-state.mjs';
import {
  appActions,
  state,
} from './state-and-dom.mjs';
import { fetchV1WithCsrf } from './api-and-feedback.mjs';

function mergeOrchestrationIntoTaskFleet(baseFleet, orch) {
  const target = baseFleet || createDefaultTaskFleetState('studio_active');
  if (!orch || !Array.isArray(orch.sessions) || orch.sessions.length === 0) {
    return target;
  }
  const mapChildId = (parentId, rawChildId) => {
    const raw = String(rawChildId || '');
    const m = /^(.+?)-(a|b)$/i.exec(raw);
    if (m && m[1].toLowerCase() === String(parentId || '').toLowerCase()) {
      return `${parentId}${m[2].toLowerCase()}`;
    }
    return raw;
  };
  const mapChildLabel = (parentId, rawChild) => {
    const sid = String(rawChild.sessionId || rawChild.id || '');
    if (String(parentId || '').toLowerCase() === 'batch-5') {
      if (/-a$/i.test(sid) || sid === 'batch-5a') return '↳ Batch-5A';
      if (/-b$/i.test(sid) || sid === 'batch-5b') return '↳ Batch-5B';
    }
    return `↳ ${rawChild.name || sid}`;
  };

  const childMap = new Map();
  const topSessions = [];
  for (const s of orch.sessions) {
    if (s.parentSessionId) {
      const pk = String(s.parentSessionId).toLowerCase();
      if (!childMap.has(pk)) childMap.set(pk, []);
      childMap.get(pk).push(s);
    } else {
      topSessions.push(s);
    }
  }

  for (const s of topSessions) {
    if (s.poolStatus === 'archived') continue;
    const rawSid = String(s.sessionId || s.id || '');
    const existing = target.sessions.find(x => String(x.id).toLowerCase() === rawSid.toLowerCase()) || null;
    const rawChildren = childMap.get(rawSid.toLowerCase()) || [];
    if (!existing && s.poolStatus === 'unbound_pool' && rawChildren.length === 0 && s.status !== 'handed_off') {
      continue;
    }
    const canonParentId = existing ? existing.id : rawSid;
    const childShards = rawChildren.map(ch => ({
      id: mapChildId(canonParentId, ch.sessionId || ch.id),
      label: mapChildLabel(canonParentId, ch),
      status: ch.status === 'completed' ? 'done' : (ch.status || 'running'),
      occupancyTokens: Number(ch.occupancyTokens) || 0,
      contextWindowTokens: Number(ch.contextWindowTokens) || 100000,
    }));

    let mappedStatus = (s.status === 'failed' || s.status === 'error' || s.lastHttpError)
      ? 'error'
      : (s.status === 'completed' ? 'done' : (s.status || 'pending'));
    if (mappedStatus === 'handed_off' && childShards.length > 0 && childShards.every(ch => ch.status === 'done')) {
      mappedStatus = 'done';
    }
    const nextErrorCode = s.lastHttpError?.statusCode ? String(s.lastHttpError.statusCode) : null;
    if (existing) {
      existing.status = mappedStatus;
      existing.errorCode = nextErrorCode;
      if (Number(s.occupancyTokens) > 0) existing.occupancyTokens = Number(s.occupancyTokens);
      if (Number(s.contextWindowTokens) > 0) existing.contextWindowTokens = Number(s.contextWindowTokens);
      existing.childShards = childShards;
    } else {
      target.sessions.push({
        id: canonParentId,
        name: s.name || `${canonParentId} (${normalizeAgentHost(s.hostId || s.host)})`,
        taskId: s.boundTaskIds?.[0] || s.taskId || null,
        status: mappedStatus,
        errorCode: nextErrorCode,
        occupancyTokens: Number(s.occupancyTokens) || 0,
        contextWindowTokens: Number(s.contextWindowTokens) || 100000,
        childShards,
      });
    }
  }

  const rawTasks = Array.isArray(orch.milestones) && orch.milestones.length > 0 ? orch.milestones : (orch.tasks || []);
  for (const rt of rawTasks) {
    const rid = String(rt.milestoneId || rt.taskId || rt.id || '').toLowerCase();
    const existingTask = target.tasks.find(t => String(t.id).toLowerCase() === rid);
    if (existingTask && rt.status) {
      if (rt.status === 'done') {
        existingTask.status = 'done';
        existingTask.gateReleased = true;
      } else if (rt.status === 'waiting_gate' || rt.status === 'blocked') {
        existingTask.status = rt.status === 'blocked' ? 'blocked' : 'ready';
      }
    }
  }
  return target;
}

export async function refreshStudioOrchestrationIfIdle({ render = true } = {}) {
  try {
    const res = await callV1ApiWithFallback(
      fetchV1WithCsrf,
      '/api/studio/tasks/orchestration',
      { method: 'GET' },
      () => null,
    );
    if (!res?.data || state._overviewExtra?._userTouchedFleet) return;
    const baseFleet = state._overviewExtra?.taskFleet || createDefaultTaskFleetState('studio_active');
    const merged = mergeOrchestrationIntoTaskFleet(baseFleet, res.data);
    state._overviewExtra = {
      l3Open: false,
      l3Result: null,
      customizeModalOpen: false,
      ...(state._overviewExtra || {}),
      taskFleet: merged,
    };
    if (render) appActions.renderTriView();
  } catch {}
}
