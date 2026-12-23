// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-014
// @requirement REQ-STUDIO-018
// @feature STU012
// @feature STU017
// @feature STU021
// @scenario S-017
// @scenario S-022
// @scenario S-026
// 全局总览任务编排默认状态、阻塞计算与后端种子数据构造

import { t } from '../../i18n.mjs';
import { computeTrueWindowStats } from '../tri-shell-state.mjs';

export function createDefaultTaskFleetState(preset = 'clean') {
  const studioActive = preset === 'studio_active';
  return {
    preset: studioActive ? 'studio_active' : 'clean',
    modelTier: 'flash',
    overnightGateEnabled: false,
    selectedTaskId: 'm3',
    selectedSessionId: studioActive ? 'batch-5' : 'batch-1',
    tasks: [
      { id: 'm1', title: t('orchestration.m1_dependency_lock_api_freeze'), status: 'done', linkedSessionIds: ['main', 'batch-1'], gateRequired: false },
      { id: 'm2', title: t('orchestration.m2_security_acceptance'), status: 'done', linkedSessionIds: ['batch-2', 'batch-3'], gateRequired: false },
      {
        id: 'm3',
        title: t('orchestration.m3_wide_grid_release_gate'),
        status: studioActive ? 'blocked' : 'ready',
        linkedSessionIds: studioActive ? ['batch-4', 'batch-5', 'batch-6'] : ['batch-1'],
        gateRequired: true,
        gateReleased: !studioActive,
      },
      {
        id: 'm4',
        title: t('orchestration.m4_full_independent'),
        status: studioActive ? 'blocked' : 'ready',
        linkedSessionIds: studioActive ? ['batch-5', 'batch-6'] : ['batch-2'],
        gateRequired: true,
        gateReleased: !studioActive,
      },
    ],
    sessions: studioActive
      ? [
          { id: 'main', name: t('orchestration.lead_session'), taskId: 'm1', status: 'done', occupancyTokens: 18000, contextWindowTokens: 100000, childShards: [] },
          { id: 'batch-1', name: t('orchestration.batch_1'), taskId: 'm1', status: 'done', occupancyTokens: 14000, contextWindowTokens: 100000, childShards: [] },
          { id: 'batch-2', name: t('orchestration.batch_2_plugin_check'), taskId: 'm2', status: 'done', occupancyTokens: 16000, contextWindowTokens: 100000, childShards: [] },
          { id: 'batch-3', name: t('orchestration.batch_3_run_lock'), taskId: 'm2', status: 'done', occupancyTokens: 19000, contextWindowTokens: 100000, childShards: [] },
          { id: 'batch-4', name: t('orchestration.batch_4_api_502_error_interrupt'), taskId: 'm3', status: 'error', errorCode: '502', occupancyTokens: 21000, contextWindowTokens: 100000, childShards: [] },
          { id: 'batch-5', name: t('orchestration.batch_5_tab'), taskId: 'm3', status: 'running', occupancyTokens: 39000, contextWindowTokens: 100000, childShards: [] },
          { id: 'batch-6', name: t('orchestration.batch_6_terminal'), taskId: 'm3', status: 'pending', occupancyTokens: 0, contextWindowTokens: 100000, childShards: [] },
        ]
      : [
          { id: 'main', name: t('orchestration.lead_session'), taskId: 'm1', status: 'done', occupancyTokens: 16000, contextWindowTokens: 100000, childShards: [] },
          { id: 'batch-1', name: t('orchestration.batch_1_baseline_case_all_passed'), taskId: 'm3', status: 'done', occupancyTokens: 12000, contextWindowTokens: 100000, childShards: [] },
          { id: 'batch-2', name: t('orchestration.batch_2_diff_validate_passed'), taskId: 'm4', status: 'done', occupancyTokens: 11000, contextWindowTokens: 100000, childShards: [] },
        ],
    unboundSessions: [
      { id: 'unbound-1', name: t('orchestration.explore_session_a_token'), assignedTaskId: null, archived: false, occupancyTokens: 9000, contextWindowTokens: 100000 },
      { id: 'unbound-2', name: t('orchestration.explore_session_b_log_locate'), assignedTaskId: null, archived: false, occupancyTokens: 7000, contextWindowTokens: 100000 },
    ],
  };
}

export function computeTaskFleetBlockers(tf) {
  const sessions = Array.isArray(tf?.sessions) ? tf.sessions : [];
  let error502Count = 0;
  let highWatermarkCount = 0;
  let runningChildrenCount = 0;
  for (const s of sessions) {
    if (s.status === 'error') error502Count += 1;
    const win = computeTrueWindowStats(s.occupancyTokens, s.contextWindowTokens);
    if (s.status !== 'handed_off' && s.status !== 'done' && win.watermarkLevel === 'high_watermark') {
      highWatermarkCount += 1;
    }
    if (s.status === 'handed_off' && Array.isArray(s.childShards)) {
      runningChildrenCount += s.childShards.filter(ch => ch.status !== 'done').length;
    }
  }
  const releaseBlocked = error502Count > 0 || highWatermarkCount > 0 || runningChildrenCount > 0;
  return { error502Count, highWatermarkCount, runningChildrenCount, releaseBlocked };
}

export function buildBackendSessionsSeed(tf) {
  const bound = (tf?.sessions || []).map(s => ({
    sessionId: s.id,
    name: s.name,
    hostId: 'antigravity',
    modelId: 'gemini-4',
    status: s.status === 'error' ? 'failed' : (s.status === 'done' ? 'completed' : s.status),
    occupancyTokens: Number(s.occupancyTokens) || 0,
    contextWindowTokens: Number(s.contextWindowTokens) || 100000,
    taskId: s.taskId || undefined,
    ...(s.status === 'error' ? { lastHttpError: { statusCode: 502, failedBatchId: s.id } } : {}),
  }));
  const unbound = (tf?.unboundSessions || []).map(u => ({
    sessionId: u.id,
    name: u.name,
    hostId: 'antigravity',
    modelId: 'gemini-4',
    status: u.archived ? 'archived' : 'completed',
    occupancyTokens: Number(u.occupancyTokens) || 0,
    contextWindowTokens: Number(u.contextWindowTokens) || 100000,
  }));
  return [...bound, ...unbound];
}

export function buildBackendExtraTasks(tf) {
  return (tf?.tasks || []).map(taskItem => ({
    taskId: taskItem.id,
    milestoneId: String(taskItem.id || '').toUpperCase(),
    title: taskItem.title,
    status: taskItem.status === 'blocked' ? 'blocked' : (taskItem.status === 'done' ? 'done' : 'todo'),
    boundSessionIds: Array.isArray(taskItem.linkedSessionIds) ? [...taskItem.linkedSessionIds] : [],
    gateName: taskItem.gateRequired ? t('orchestration.gate_release_gate_ui_4852') : null,
  }));
}

export function ensureOverviewExtra(state, navState = null, opts = {}) {
  const initialPreset = opts.taskFleetPreset
    || (navState?.activeScenario === 'studio' ? 'studio_active' : 'clean');
  if (!state._overviewExtra) {
    state._overviewExtra = {
      l3Open: false,
      l3Result: null,
      customizeModalOpen: false,
      taskFleet: opts.taskFleetData || createDefaultTaskFleetState(initialPreset),
    };
  } else {
    if (opts.taskFleetData && !state._overviewExtra._customFleetInjected) {
      state._overviewExtra.taskFleet = opts.taskFleetData;
      state._overviewExtra._customFleetInjected = true;
    } else if (!state._overviewExtra.taskFleet) {
      state._overviewExtra.taskFleet = createDefaultTaskFleetState(initialPreset);
    } else if (
      navState?.activeScenario === 'studio'
      && !['studio_active', 'orchestration_live'].includes(state._overviewExtra.taskFleet?.preset)
      && !state._overviewExtra._userTouchedFleet
    ) {
      state._overviewExtra.taskFleet = createDefaultTaskFleetState('studio_active');
    }
  }
  return state._overviewExtra;
}
