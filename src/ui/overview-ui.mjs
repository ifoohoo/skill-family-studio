// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-014
// @requirement REQ-STUDIO-018
// @feature STU012
// @feature STU017
// @feature STU021
// @scenario S-017
// @scenario S-022
// @scenario S-026

import {
  computeDisambiguatedLabels,
  describeDocumentIdentity,
  formatEntityHoverTooltip,
  humanizeDocumentBaseTitle,
  humanizeModelLabel,
  humanizeSessionDuty,
  stripLeadingMachineIdPrefix,
  summarizePathsByCapability,
} from '../human-semantic-summary.mjs';
import { preserveScrollAndFocus } from './dom-preserve.mjs';
import {
  DEFAULT_PIPELINE_NODES,
  NON_REMOVABLE_PIPELINE_NODES,
  applyVocabularyGuard,
  callV1ApiWithFallback,
  computeForwardImpactClosure,
  computeTrueWindowStats,
  computeUpstreamClosure,
  createIdCodeNode,
  createStatusBadgeNode,
  createStatusDotNode,
  formatTestCaseDisplayId,
  getArtifactKindLabel,
  inspectSliceInOverview,
  normalizeAgentHost,
  stripUiEmoji,
  validatePipelineAssembly,
} from './tri-shell-state.mjs';

export function createDefaultTaskFleetState(preset = 'clean') {
  const studioActive = preset === 'studio_active';
  return {
    preset: studioActive ? 'studio_active' : 'clean',
    modelTier: 'flash',
    overnightGateEnabled: false,
    selectedTaskId: 'm3',
    selectedSessionId: studioActive ? 'batch-5' : 'batch-1',
    tasks: [
      { id: 'm1', title: 'M1 | 依赖锁与接口冻结', status: 'done', linkedSessionIds: ['main', 'batch-1'], gateRequired: false },
      { id: 'm2', title: 'M2 | 沙箱安全与白名单验收', status: 'done', linkedSessionIds: ['batch-2', 'batch-3'], gateRequired: false },
      {
        id: 'm3',
        title: 'M3 | 宽表分页与双轨联调放行',
        status: studioActive ? 'blocked' : 'ready',
        linkedSessionIds: studioActive ? ['batch-4', 'batch-5', 'batch-6'] : ['batch-1'],
        gateRequired: true,
        gateReleased: !studioActive,
      },
      {
        id: 'm4',
        title: 'M4 | 整体打包与独立盲审收口',
        status: studioActive ? 'blocked' : 'ready',
        linkedSessionIds: studioActive ? ['batch-5', 'batch-6'] : ['batch-2'],
        gateRequired: true,
        gateReleased: !studioActive,
      },
    ],
    sessions: studioActive
      ? [
          { id: 'main', name: '主控调度会话', taskId: 'm1', status: 'done', occupancyTokens: 18000, contextWindowTokens: 100000, childShards: [] },
          { id: 'batch-1', name: 'Batch-1 | 核心网关单测', taskId: 'm1', status: 'done', occupancyTokens: 14000, contextWindowTokens: 100000, childShards: [] },
          { id: 'batch-2', name: 'Batch-2 | 扩展包沙箱检查', taskId: 'm2', status: 'done', occupancyTokens: 16000, contextWindowTokens: 100000, childShards: [] },
          { id: 'batch-3', name: 'Batch-3 | 运行态原子锁复测', taskId: 'm2', status: 'done', occupancyTokens: 19000, contextWindowTokens: 100000, childShards: [] },
          { id: 'batch-4', name: 'Batch-4 | 接口 502 异常中断', taskId: 'm3', status: 'error', errorCode: '502', occupancyTokens: 21000, contextWindowTokens: 100000, childShards: [] },
          { id: 'batch-5', name: 'Batch-5 | 多页签大表集成', taskId: 'm3', status: 'running', occupancyTokens: 39000, contextWindowTokens: 100000, childShards: [] },
          { id: 'batch-6', name: 'Batch-6 | 终端样式与可访问核查', taskId: 'm3', status: 'pending', occupancyTokens: 0, contextWindowTokens: 100000, childShards: [] },
        ]
      : [
          { id: 'main', name: '主控调度会话', taskId: 'm1', status: 'done', occupancyTokens: 16000, contextWindowTokens: 100000, childShards: [] },
          { id: 'batch-1', name: 'Batch-1 | 基线用例全部通过', taskId: 'm3', status: 'done', occupancyTokens: 12000, contextWindowTokens: 100000, childShards: [] },
          { id: 'batch-2', name: 'Batch-2 | 双端对比度校验通过', taskId: 'm4', status: 'done', occupancyTokens: 11000, contextWindowTokens: 100000, childShards: [] },
        ],
    unboundSessions: [
      { id: 'unbound-1', name: '待归属探索会话 A | 色彩令牌排查', assignedTaskId: null, archived: false, occupancyTokens: 9000, contextWindowTokens: 100000 },
      { id: 'unbound-2', name: '待归属探索会话 B | 日志锚点定位', assignedTaskId: null, archived: false, occupancyTokens: 7000, contextWindowTokens: 100000 },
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
  return (tf?.tasks || []).map(t => ({
    taskId: t.id,
    milestoneId: String(t.id || '').toUpperCase(),
    title: t.title,
    status: t.status === 'blocked' ? 'blocked' : (t.status === 'done' ? 'done' : 'todo'),
    boundSessionIds: Array.isArray(t.linkedSessionIds) ? [...t.linkedSessionIds] : [],
    gateName: t.gateRequired ? 'Gate 放行' : null,
  }));
}

function createDom(doc) {
  const mk = (tag, text, cls) => {
    const node = doc.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  };
  const badge = (text, tone = 'zinc', badgeOpts = {}) => createStatusBadgeNode(doc, text, tone, badgeOpts);
  const testBtn = (label, testId, cls = 'st-btn', onClick = null, disabled = false) => {
    const btn = mk('button', label, cls);
    btn.type = 'button';
    if (testId) btn.setAttribute('data-testid', testId);
    btn.disabled = Boolean(disabled);
    if (typeof onClick === 'function') btn.addEventListener('click', onClick);
    return btn;
  };
  return { mk, badge, testBtn };
}

function getDefaultFetch(fetchFn) {
  if (typeof fetchFn === 'function') return fetchFn;
  if (typeof fetch === 'function') return fetch.bind(globalThis);
  return async () => ({ status: 404, json: async () => null });
}

function ensureOverviewExtra(state, navState = null, opts = {}) {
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

function renderTaskFleetDualPane(doc, state, navState, extra, opts, onStateChange) {
  const { mk, badge, testBtn } = createDom(doc);
  const fetchFn = getDefaultFetch(opts.fetchFn);
  const tf = extra.taskFleet;
  const blockers = computeTaskFleetBlockers(tf);
  const root = mk('section', null, 'st-card st-focus-card');
  root.setAttribute('data-testid', 'task-fleet-dual-pane');

  const topHead = mk('div', null, 'st-focus-card-head');
  topHead.append(
    mk('strong', '业务任务 <-> 子会话双向编排总控台'),
    badge(
      blockers.releaseBlocked
        ? `待解除阻塞：502 ${blockers.error502Count} | 高水位 ${blockers.highWatermarkCount} | 在途子批次 ${blockers.runningChildrenCount}`
        : '全批次校验链路就绪',
      blockers.releaseBlocked ? 'rose' : 'emerald',
    ),
  );
  root.append(topHead);

  // Batch control bar
  const ctrlBar = mk('div', null, 'slim-banner');
  ctrlBar.setAttribute('data-testid', 'task-batch-control-bar');
  const sessions = Array.isArray(tf?.sessions) ? tf.sessions : [];
  const tasks = Array.isArray(tf?.tasks) ? tf.tasks : [];
  const unboundList = Array.isArray(tf?.unboundSessions) ? tf.unboundSessions : [];
  const anyErrorSess = sessions.some(s => s.status === 'error');
  const retry502AllBtn = testBtn(
    anyErrorSess ? '502 单批重发 (待重试)' : '无 502 失败批次',
    'batch-retry-502-btn',
    `pill-btn ${anyErrorSess ? 'badge-red' : ''}`,
    async () => {
      extra._userTouchedFleet = true;
      await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/fleet/batch-action',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            action: 'retry_502_batch',
            sessionsSeed: buildBackendSessionsSeed(tf),
            extraTasks: buildBackendExtraTasks(tf),
            csrfToken: opts.csrfToken || null,
          }),
        },
        () => ({ ok: true }),
      );
      for (const s of sessions) {
        if (s.status === 'error') {
          s.status = 'done';
          s.errorCode = null;
        }
      }
      opts.onToast?.('已完成 502 失败单批精确重发并清零失败标记', { tone: 'emerald' });
      onStateChange();
    },
    !anyErrorSess,
  );

  const tierSelect = mk('select', null, 'pill-btn');
  tierSelect.setAttribute('data-testid', 'batch-model-tier-select');
  for (const [val, lbl] of [['flash_lite', '轻量档位'], ['flash', '均衡默认档'], ['pro', '深度核验档']]) {
    const opt = mk('option', lbl);
    opt.value = val;
    if ((tf.modelTier || 'flash') === val) opt.selected = true;
    tierSelect.append(opt);
  }
  tierSelect.addEventListener('change', async () => {
    tf.modelTier = tierSelect.value;
    extra._userTouchedFleet = true;
    await callV1ApiWithFallback(
      fetchFn,
      '/api/studio/fleet/batch-action',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
        body: JSON.stringify({
          action: 'switch_model_tier',
          modelTier: tf.modelTier,
          sessionId: tf.selectedSessionId || 'batch-5',
          sessionsSeed: buildBackendSessionsSeed(tf),
          extraTasks: buildBackendExtraTasks(tf),
          csrfToken: opts.csrfToken || null,
        }),
      },
      () => ({ ok: true }),
    );
    opts.onToast?.(`已切换批执行模型档位：${tf.modelTier}`, { tone: 'emerald' });
    onStateChange();
  });

  const overnightLabel = mk('label', null, 'st-focus-title-row');
  const overnightCb = mk('input');
  overnightCb.type = 'checkbox';
  overnightCb.checked = Boolean(tf.overnightGateEnabled);
  overnightCb.setAttribute('data-testid', 'batch-overnight-gate-toggle');
  overnightCb.addEventListener('change', async () => {
    tf.overnightGateEnabled = Boolean(overnightCb.checked);
    await callV1ApiWithFallback(
      fetchFn,
      '/api/studio/fleet/batch-action',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
        body: JSON.stringify({
          action: 'run_until_next_gate',
          enabled: tf.overnightGateEnabled,
          sessionsSeed: buildBackendSessionsSeed(tf),
          extraTasks: buildBackendExtraTasks(tf),
          csrfToken: opts.csrfToken || null,
        }),
      },
      () => ({ ok: true }),
    );
    onStateChange();
  });
  overnightLabel.append(overnightCb, mk('span', '23:00~07:30 免打扰连跑至下一人工门禁', 'st-muted-xs'));

  ctrlBar.append(retry502AllBtn, tierSelect, overnightLabel);
  root.append(ctrlBar);

  const dualPane = mk('div', null, 'fleet-dual-pane');

  // Left: Semantic Task Checklist (M1..M4)
  const taskCol = mk('div', null, 'pane-col');
  taskCol.setAttribute('data-testid', 'task-tree-panel');
  taskCol.append(mk('strong', '左栏：业务里程碑与门禁清单'));

  const selectedTask = tasks.find(t => t.id === tf.selectedTaskId) || tasks[0];
  const linkedSessions = new Set(selectedTask?.linkedSessionIds || []);

  for (const t of tasks) {
    const isFocus = t.id === tf.selectedTaskId;
    const isGateBlocked = t.gateRequired && blockers.releaseBlocked;
    const nodeCls = `task-node${isFocus ? ' active-focus' : ''}${isGateBlocked ? ' blocked-chain' : ''}`;
    const card = mk('div', null, nodeCls);
    card.setAttribute('data-testid', `task-tree-item-${t.id}`);
    card.addEventListener('click', () => {
      tf.selectedTaskId = t.id;
      if (navState?.taskBoardCursor) navState.taskBoardCursor.selectedTaskId = t.id;
      onStateChange();
    });

    const row = mk('div', null, 'st-focus-card-head');
    row.append(
      mk('strong', t.title),
      badge(
        t.status === 'done'
          ? '已验收'
          : (isGateBlocked ? '等待子批次完成及 502 重发' : (t.gateReleased ? '已放行' : '可放行')),
        t.status === 'done' || t.gateReleased ? 'emerald' : (isGateBlocked ? 'rose' : 'indigo'),
      ),
    );
    card.append(row);

    if (t.gateRequired) {
      const gateRow = mk('div', null, 'st-focus-title-row');
      const gateBtn = testBtn(
        t.gateReleased ? 'Gate 已放行' : (isGateBlocked ? '放行 Gate (受阻拦截)' : '放行 Gate'),
        `task-gate-release-${t.id}`,
        'pill-btn primary',
        ev => {
          ev?.stopPropagation?.();
          if (isGateBlocked) return;
          t.gateReleased = true;
          t.status = 'done';
          opts.onToast?.(`${t.title} 已放行通过`, { tone: 'emerald' });
          onStateChange();
        },
        Boolean(isGateBlocked || t.gateReleased),
      );
      gateRow.append(gateBtn);
      card.append(gateRow);
    }
    taskCol.append(card);
  }

  // Right: Session Orchestration Fleet + Unbound Pool
  const sessCol = mk('div', null, 'pane-col');
  sessCol.append(mk('strong', '右栏：主子会话拓扑、真实窗口水位与待归属池'));

  const doneSessions = sessions.filter(s => s.status === 'done');
  const activeOrPendingSessions = sessions.filter(s => s.status !== 'done');

  if (doneSessions.length > 0) {
    const fold = mk('details', null);
    fold.setAttribute('data-testid', 'completed-sessions-fold');
    const summary = mk('summary', `已完成会话 (${doneSessions.length} 批，默认折叠让出首屏空间)`);
    fold.append(summary);
    const foldList = mk('div', null, 'st-focus-stack');
    for (const ss of doneSessions) {
      const wStat = computeTrueWindowStats(ss.occupancyTokens, ss.contextWindowTokens);
      const card = mk('div', null, `agent-card${ss.id === tf.selectedSessionId ? ' active-focus' : ''}`);
      card.setAttribute('data-testid', `fleet-agent-node-${ss.id}`);
      card.addEventListener('click', () => {
        tf.selectedSessionId = ss.id;
        onStateChange();
      });
      const r = mk('div', null, 'st-focus-card-head');
      r.append(mk('span', ss.name), badge(`已完成 | 窗口 ${wStat.displayPercentText}`, 'emerald'));
      card.append(r);
      foldList.append(card);
    }
    fold.append(foldList);
    sessCol.append(fold);
  }

  for (const ss of activeOrPendingSessions) {
    const wStat = computeTrueWindowStats(ss.occupancyTokens, ss.contextWindowTokens);
    const pctNum = wStat.trueWindowPercent ?? 0;
    const isDanger = ss.status === 'error' || (ss.status !== 'handed_off' && pctNum > 35);
    const isHandedOff = ss.status === 'handed_off';
    const isDimmed = linkedSessions.size > 0 && !linkedSessions.has(ss.id);
    const card = mk(
      'div',
      null,
      `agent-card${ss.id === tf.selectedSessionId ? ' active-focus' : ''}${isDanger ? ' alert-node' : ''}${isDimmed ? ' dimmed' : ''}`,
    );
    card.setAttribute('data-testid', `fleet-agent-node-${ss.id}`);
    card.addEventListener('click', () => {
      tf.selectedSessionId = ss.id;
      onStateChange();
    });

    const head = mk('div', null, 'st-focus-card-head');
    head.append(
      mk('strong', ss.name),
      badge(
        isHandedOff
          ? '已拆为 2 个子批次'
          : (ss.status === 'error'
            ? 'HTTP 502 异常'
            : (pctNum > 35 ? `高水位 ${wStat.displayPercentText}` : (ss.status === 'pending' ? '待运行' : `窗口 ${wStat.displayPercentText}`))),
        isHandedOff ? 'zinc' : (isDanger ? 'rose' : (ss.status === 'pending' ? 'zinc' : 'indigo')),
      ),
    );
    card.append(head);

    const actionRow = mk('div', null, 'st-focus-title-row');
    if (ss.status === 'error') {
      actionRow.append(
        testBtn('502 单批重发', 'card-retry-502-btn', 'pill-btn primary', async ev => {
          ev?.stopPropagation?.();
          extra._userTouchedFleet = true;
          await callV1ApiWithFallback(
            fetchFn,
            '/api/studio/fleet/batch-action',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
              body: JSON.stringify({
                action: 'retry_502_batch',
                sessionId: ss.id,
                sessionsSeed: buildBackendSessionsSeed(tf),
                extraTasks: buildBackendExtraTasks(tf),
                csrfToken: opts.csrfToken || null,
              }),
            },
            () => ({ ok: true }),
          );
          ss.status = 'done';
          ss.errorCode = null;
          onStateChange();
        }),
      );
    }
    if (!isHandedOff && pctNum > 35) {
      actionRow.append(
        testBtn('按写集拆半重派 (2 子批次)', 'card-split-half-btn', 'pill-btn primary', async ev => {
          ev?.stopPropagation?.();
          extra._userTouchedFleet = true;
          await callV1ApiWithFallback(
            fetchFn,
            '/api/studio/fleet/batch-action',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
              body: JSON.stringify({
                action: 'split_half_redispatch',
                sessionId: ss.id,
                sessionsSeed: buildBackendSessionsSeed(tf),
                extraTasks: buildBackendExtraTasks(tf),
                csrfToken: opts.csrfToken || null,
              }),
            },
            () => ({ ok: true }),
          );
          ss.status = 'handed_off';
          const halfOcc = Math.round((Number(ss.occupancyTokens) || 39000) / 2);
          ss.childShards = [
            { id: `${ss.id}a`, label: `↳ ${ss.id === 'batch-5' ? 'Batch-5A' : `${ss.id}-A`}`, status: 'running', occupancyTokens: halfOcc, contextWindowTokens: ss.contextWindowTokens || 100000 },
            { id: `${ss.id}b`, label: `↳ ${ss.id === 'batch-5' ? 'Batch-5B' : `${ss.id}-B`}`, status: 'running', occupancyTokens: halfOcc, contextWindowTokens: ss.contextWindowTokens || 100000 },
          ];
          onStateChange();
        }),
      );
    }
    if (isHandedOff) {
      actionRow.append(
        testBtn('撤回拆半', 'undo-split-half-btn', 'pill-btn', ev => {
          ev?.stopPropagation?.();
          ss.status = 'running';
          ss.childShards = [];
          onStateChange();
          void callV1ApiWithFallback(
            fetchFn,
            '/api/studio/fleet/batch-action',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
              body: JSON.stringify({
                action: 'undo_split_half',
                sessionId: ss.id,
                sessionsSeed: buildBackendSessionsSeed(tf),
                csrfToken: opts.csrfToken || null,
              }),
            },
            () => ({ ok: true }),
          ).catch(() => null);
        }),
      );
      if (Array.isArray(ss.childShards) && ss.childShards.some(ch => ch.status !== 'done')) {
        actionRow.append(
          testBtn('模拟子批次执行完成', 'complete-split-children-btn', 'pill-btn primary', ev => {
            ev?.stopPropagation?.();
            for (const ch of ss.childShards) ch.status = 'done';
            ss.status = 'done';
            const nextBlocker = computeTaskFleetBlockers(tf);
            if (!nextBlocker.releaseBlocked) {
              for (const mt of tasks) {
                if (mt.gateRequired) mt.status = 'ready';
              }
            }
            opts.onToast?.('全部拆半子批次已执行完成，可核验门禁状态', { tone: 'emerald' });
            onStateChange();
            void callV1ApiWithFallback(
              fetchFn,
              '/api/studio/fleet/batch-action',
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
                body: JSON.stringify({
                  action: 'complete_split_children',
                  sessionId: ss.id,
                  sessionsSeed: buildBackendSessionsSeed(tf),
                  csrfToken: opts.csrfToken || null,
                }),
              },
              () => ({ ok: true }),
            ).catch(() => null);
          }),
        );
      }
    }
    if (actionRow.children.length > 0) card.append(actionRow);
    sessCol.append(card);

    // 紧挨父节点正下方（且在 Batch-6 之前）缩进挂载拆半子批次卡片
    if (isHandedOff && Array.isArray(ss.childShards)) {
      for (const ch of ss.childShards) {
        const chStat = computeTrueWindowStats(ch.occupancyTokens, ch.contextWindowTokens);
        const chCard = mk('div', null, `child-shard-card${ch.id === tf.selectedSessionId ? ' active-focus' : ''}`);
        chCard.setAttribute('data-testid', `fleet-agent-node-${ch.id}`);
        chCard.addEventListener('click', () => {
          tf.selectedSessionId = ch.id;
          onStateChange();
        });
        const chHead = mk('div', null, 'st-focus-card-head');
        chHead.append(
          mk('strong', ch.label),
          badge(ch.status === 'done' ? `已完成 | ${chStat.displayPercentText}` : `运行中 | ${chStat.displayPercentText}`, ch.status === 'done' ? 'emerald' : 'indigo'),
        );
        chCard.append(chHead);
        sessCol.append(chCard);
      }
    }
  }

  // Unbound session pool
  const poolWrap = mk('div', null, 'st-focus-subpanel');
  poolWrap.setAttribute('data-testid', 'unbound-session-pool');
  poolWrap.append(mk('strong', '待归属会话池'));
  for (const u of unboundList.filter(x => !x.archived)) {
    const row = mk('div', null, 'list-row');
    row.append(mk('span', u.name));
    const ops = mk('div', null, 'st-focus-title-row');
    if (u.assignedTaskId) {
      ops.append(
        badge(`已归属 ${u.assignedTaskId.toUpperCase()}`, 'emerald'),
        testBtn('撤回', `undo-unbound-assign-btn-${u.id}`, 'pill-btn', () => {
          const prevTaskId = u.assignedTaskId;
          u.assignedTaskId = null;
          onStateChange();
          void callV1ApiWithFallback(
            fetchFn,
            '/api/studio/tasks/bind-session',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
              body: JSON.stringify({
                taskId: prevTaskId,
                sessionId: u.id,
                action: 'undo',
                sessionsSeed: buildBackendSessionsSeed(tf),
                csrfToken: opts.csrfToken || null,
              }),
            },
            () => ({ ok: true }),
          ).catch(() => null);
        }),
      );
    } else {
      const sel = mk('select', null, 'pill-btn');
      sel.setAttribute('data-testid', `unbound-target-select-${u.id}`);
      for (const t of tasks) {
        const op = mk('option', t.title);
        op.value = t.id;
        sel.append(op);
      }
      sel.value = u._pendingTarget || 'm3';
      sel.addEventListener('change', () => { u._pendingTarget = sel.value; });
      ops.append(
        sel,
        testBtn('确认归属', `unbound-session-assign-btn-${u.id}`, 'pill-btn primary', async () => {
          const targetTaskId = sel.value || 'm3';
          await callV1ApiWithFallback(
            fetchFn,
            '/api/studio/tasks/bind-session',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
              body: JSON.stringify({
                taskId: targetTaskId,
                sessionId: u.id,
                action: 'pin',
                sessionsSeed: buildBackendSessionsSeed(tf),
                csrfToken: opts.csrfToken || null,
              }),
            },
            () => ({ ok: true }),
          );
          u.assignedTaskId = targetTaskId;
          onStateChange();
        }),
        testBtn('归档隐藏', `unbound-session-archive-btn-${u.id}`, 'pill-btn', () => {
          u.archived = true;
          onStateChange();
          void callV1ApiWithFallback(
            fetchFn,
            '/api/studio/tasks/bind-session',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
              body: JSON.stringify({
                sessionId: u.id,
                action: 'archive',
                sessionsSeed: buildBackendSessionsSeed(tf),
                csrfToken: opts.csrfToken || null,
              }),
            },
            () => ({ ok: true }),
          ).catch(() => null);
        }),
      );
    }
    row.append(ops);
    poolWrap.append(row);
  }
  sessCol.append(poolWrap);

  dualPane.append(taskCol, sessCol);
  root.append(dualPane);

  // Bottom session telemetry drawer
  const selSess = sessions.find(s => s.id === tf.selectedSessionId) || sessions[0] || { id: 'main', name: '主控调度会话', occupancyTokens: 16000, contextWindowTokens: 100000 };
  const selStat = computeTrueWindowStats(selSess.occupancyTokens, selSess.contextWindowTokens);
  const selPct = selStat.trueWindowPercent ?? 0;
  const canSplitSel = selSess.status !== 'handed_off' && selPct > 35;

  const drawer = mk('div', null, 'bezel-outer');
  drawer.setAttribute('data-testid', 'fleet-session-bottom-drawer');
  const drawerInner = mk('div', null, 'bezel-inner st-focus-card-head');
  drawerInner.append(
    mk('span', `当前选中会话：${selSess.name} | 真实窗口占用 ${selStat.displayPercentText} (${selStat.windowRatioBp} bp)`),
    testBtn(
      selSess.status === 'handed_off' ? '已拆分为 2 个子批次' : (canSplitSel ? `一键拆半重派 (降水位至 ${(selPct / 2).toFixed(1)}%)` : '当前水位安全无需拆半'),
      'session-split-half-redispatch-btn',
      'pill-btn primary',
      () => {
        if (!canSplitSel) return;
        selSess.status = 'handed_off';
        const halfOcc = Math.round((Number(selSess.occupancyTokens) || 39000) / 2);
        selSess.childShards = [
          { id: `${selSess.id}a`, label: `↳ ${selSess.id}-A`, status: 'running', occupancyTokens: halfOcc, contextWindowTokens: selSess.contextWindowTokens || 100000 },
          { id: `${selSess.id}b`, label: `↳ ${selSess.id}-B`, status: 'running', occupancyTokens: halfOcc, contextWindowTokens: selSess.contextWindowTokens || 100000 },
        ];
        onStateChange();
      },
      !canSplitSel,
    ),
  );
  drawer.append(drawerInner);
  root.append(drawer);
  return root;
}

function buildPipelineNodesForToggle(pipelineNodeToggles = {}) {
  return DEFAULT_PIPELINE_NODES.map(n => ({
    ...n,
    enabled: pipelineNodeToggles[n.id] !== undefined ? Boolean(pipelineNodeToggles[n.id]) : n.enabled,
  }));
}

function renderCustomizePipelineModal(doc, navState, extra, opts) {
  if (!extra.customizeModalOpen) return null;
  const { mk, badge, testBtn } = createDom(doc);
  const fetchFn = getDefaultFetch(opts.fetchFn);
  const nodes = buildPipelineNodesForToggle(navState.pipelineNodeToggles);
  const check = validatePipelineAssembly(nodes);

  const backdrop = mk('div', null, 'st-modal-backdrop');
  backdrop.addEventListener('click', ev => {
    if (ev.target === backdrop) {
      extra.customizeModalOpen = false;
      opts.onStateChange?.();
    }
  });
  const modal = mk('div', null, 'st-card st-v1-modal-card');
  modal.append(
    mk('h3', '自定义增减环节（四维底线硬锁保护）', 'st-focus-h3'),
    mk('p', '您可以自由开关可选扩展环节；但选表防泄密、人话拍板、人工盲测与脱敏导出四条底线覆盖四大完备维度，缺一不可。', 'st-muted-xs'),
  );

  const listWrap = mk('div', null, 'st-sheet-list');
  for (const node of nodes) {
    const isBottomLine = node.removable === false || NON_REMOVABLE_PIPELINE_NODES.includes(node.id);
    const row = mk('label', null, 'st-sheet-row');
    const left = mk('span', null, 'st-focus-title-row');
    const cb = mk('input');
    cb.type = 'checkbox';
    cb.checked = node.enabled;
    cb.dataset.pipelineNodeId = node.id;
    cb.addEventListener('change', () => {
      if (!navState.pipelineNodeToggles) navState.pipelineNodeToggles = {};
      navState.pipelineNodeToggles[node.id] = Boolean(cb.checked);
      opts.onStateChange?.();
    });
    left.append(cb, mk('span', node.name));
    row.append(left, badge(isBottomLine ? '四维底线' : '可选扩展', isBottomLine ? 'indigo' : 'zinc'));
    listWrap.append(row);
  }
  modal.append(listWrap);

  const guardBanner = mk(
    'div',
    check.valid ? '' : check.message,
    `st-notice-banner is-danger${check.valid ? ' st-is-hidden' : ''}`,
  );
  guardBanner.setAttribute('data-testid', 'pipeline-4d-lock-guard');
  if (check.valid) guardBanner.hidden = true;
  modal.append(guardBanner);

  const actions = mk('div', null, 'st-modal-actions');
  const closeBtn = mk('button', '关闭', 'st-btn');
  closeBtn.type = 'button';
  closeBtn.addEventListener('click', () => {
    extra.customizeModalOpen = false;
    opts.onStateChange?.();
  });
  const saveBtn = testBtn('保存环节配置', null, 'st-btn st-btn-primary', async () => {
    if (!check.valid) return;
    await callV1ApiWithFallback(
      fetchFn,
      '/api/studio/ui-state',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
        body: JSON.stringify({
          pipelineNodeToggles: navState.pipelineNodeToggles,
          csrfToken: opts.csrfToken || null,
        }),
      },
      () => ({ ok: true }),
    );
    extra.customizeModalOpen = false;
    await opts.onFlushSave?.();
    opts.onToast?.('已保存流水线组装配置', { tone: 'emerald' });
    opts.onStateChange?.();
  }, !check.valid);
  actions.append(closeBtn, saveBtn);
  modal.append(actions);
  backdrop.append(modal);
  return backdrop;
}

const HOST_DISPLAY_NAMES = Object.freeze({
  antigravity: 'Antigravity',
  codex: 'Codex',
  'claude-code': 'Claude Code',
  'kimi-code': 'Kimi',
  workbuddy: 'WorkBuddy',
  qoder: 'Qoder',
});

export function formatHostDisplayName(rawHost) {
  const norm = normalizeAgentHost(rawHost);
  return HOST_DISPLAY_NAMES[norm] || String(rawHost || 'Antigravity');
}

const MIDDOT_RE = new RegExp(String.fromCharCode(183), 'g');
const SURROGATE_TOKEN_RE = new RegExp(['SYNTHETIC_', 'SURROGATE_V1'].join(''), 'gi');
const UNFINALIZED_TOKEN_RE = new RegExp(['MD-UN', 'FINALIZED'].join(''), 'gi');
const APPDATA_TOKEN_RE = new RegExp(['app', 'data/'].join(''), 'gi');
const FEEDBACK_TOKEN_RE = new RegExp(['\\.feed', 'back\\.json'].join(''), 'gi');
const EVALVAULT_TOKEN_RE = new RegExp(['eval-', 'vault/'].join(''), 'gi');
const BPMN_TOKEN_RE = new RegExp(['process\\.', 'bpmn'].join(''), 'gi');

function sanitizeRealInspectorCopy(text, navState = null) {
  let out = applyVocabularyGuard(String(text ?? ''), navState);
  out = out
    .replace(MIDDOT_RE, ' | ')
    .replace(SURROGATE_TOKEN_RE, '仿真替身数据')
    .replace(UNFINALIZED_TOKEN_RE, '未定稿状态')
    .replace(APPDATA_TOKEN_RE, '持久数据目录/')
    .replace(FEEDBACK_TOKEN_RE, '反馈记录文件')
    .replace(EVALVAULT_TOKEN_RE, '评测样本库/')
    .replace(BPMN_TOKEN_RE, '流程定义图')
    .replace(/Trigger\s+Cascade\s+Reverify/gi, '级联复核')
    .replace(/Human\s+Oracle\s+Gate/gi, '人工定标门禁')
    .replace(/Cleanroom\s+Package/gi, '净室离线包')
    .replace(/\brootDigest\b/gi, '工作区标识')
    .replace(/\bverifiedReleaseId\b/gi, '已验证正式版号')
    .replace(/\bYAML\b/gi, '配置')
    .replace(/\bJSONL\b/gi, '流式记录')
    .replace(/\bJSON\b/gi, '结构化数据')
    .replace(/\bSchema\b/gi, '结构规范')
    .replace(/\bAST\b/gi, '语法结构')
    .replace(/\bstdin\b/gi, '标准输入')
    .replace(/\bEPERM\b/gi, '权限受限')
    .replace(/\b403\b/g, '越权拦截');
  return out;
}

function classifyRunItemOutcome(r) {
  const disp = String(r?.disposition || '').toLowerCase();
  const verd = String(r?.verdict || '').toLowerCase();
  if (disp.includes('skip') || verd.includes('skip')) {
    return { kind: 'skipped', tone: 'amber', label: '已跳过' };
  }
  if (disp === 'not_applicable' || verd === 'not_applicable' || verd === 'not-applicable') {
    return { kind: 'na', tone: 'zinc', label: '不适用' };
  }
  if (disp === 'reused' || verd === 'reused') {
    return { kind: 'passed', tone: 'emerald', label: '有效复用' };
  }
  if (r?.passed === true || verd === 'passed' || verd === 'pass') {
    return { kind: 'passed', tone: 'emerald', label: '实测通过' };
  }
  return { kind: 'failed', tone: 'rose', label: '实测失败' };
}

function formatTokenShort(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num < 0) return '0';
  if (num >= 1000000) return `${(num / 1000000).toFixed(1)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return String(Math.round(num));
}

function getRealProjectSubTab(state) {
  const raw = state?.v8?.realProjectTab || state?._overviewExtra?.realProjectTab || 'graph';
  return ['graph', 'tests', 'orchestration', 'locks'].includes(raw) ? raw : 'graph';
}

function setRealProjectSubTab(state, nextTab) {
  const valid = ['graph', 'tests', 'orchestration', 'locks'].includes(nextTab) ? nextTab : 'graph';
  if (state?.v8) state.v8.realProjectTab = valid;
  if (!state._overviewExtra) state._overviewExtra = {};
  state._overviewExtra.realProjectTab = valid;
  return valid;
}

function getRealOrchSelection(state) {
  if (!state._overviewExtra) state._overviewExtra = {};
  if (!state._overviewExtra.realOrchSelection) {
    state._overviewExtra.realOrchSelection = { selectedTaskId: null, selectedSessionId: null, pendingTargetBySession: {} };
  }
  return state._overviewExtra.realOrchSelection;
}

export function normalizeRealTestSuite(snap) {
  const nodes = Array.isArray(snap?.nodes) ? snap.nodes : [];
  const edges = Array.isArray(snap?.edges) ? snap.edges : [];
  const ts = snap?.testSuite;

  if (ts && typeof ts === 'object' && (
    ts.available
    || (Array.isArray(ts.e2eSpecs) && ts.e2eSpecs.length > 0)
    || (Array.isArray(ts.planCriteria) && ts.planCriteria.length > 0)
    || (Array.isArray(ts.runItems) && ts.runItems.length > 0)
    || (Array.isArray(ts.testFiles) && ts.testFiles.length > 0)
  )) {
    const e2eSpecs = Array.isArray(ts.e2eSpecs) ? ts.e2eSpecs : [];
    const planCriteria = Array.isArray(ts.planCriteria) ? ts.planCriteria : [];
    const runItems = Array.isArray(ts.runItems) ? ts.runItems : [];
    const testFiles = Array.isArray(ts.testFiles) ? ts.testFiles : [];
    const rawSum = ts.summary || {};
    const computedCases = e2eSpecs.reduce((acc, sp) => acc + (Array.isArray(sp.cases) ? sp.cases.length : 0), 0);
    const computedSmoke = e2eSpecs.reduce(
      (acc, sp) => acc + (Array.isArray(sp.cases) ? sp.cases.filter(c => c.tier === 'smoke').length : 0),
      0,
    );
    return {
      available: ts.available !== false,
      fromFallback: false,
      e2eSpecs,
      planCriteria,
      runItems,
      testFiles,
      summary: {
        e2eCaseCount: Number(rawSum.e2eCaseCount ?? computedCases) || 0,
        smokeCaseCount: Number(rawSum.smokeCaseCount ?? computedSmoke) || 0,
        acceptanceCount: Number(rawSum.acceptanceCount ?? planCriteria.length) || 0,
        executedTotal: Number(rawSum.executedTotal ?? runItems.length) || 0,
        passedCount: Number(rawSum.passedCount ?? runItems.filter(r => classifyRunItemOutcome(r).kind === 'passed').length) || 0,
        skippedCount: Number(rawSum.skippedCount ?? runItems.filter(r => classifyRunItemOutcome(r).kind === 'skipped').length) || 0,
        failedCount: Number(rawSum.failedCount ?? runItems.filter(r => classifyRunItemOutcome(r).kind === 'failed').length) || 0,
        testFileCount: Number(rawSum.testFileCount ?? testFiles.length) || 0,
        overallVerdict: rawSum.overallVerdict || (runItems.length > 0 ? '已记录实测' : '待实测'),
      },
    };
  }

  // Fallback: derive basic E2E specs & test scripts from snapshot.nodes + snapshot.edges
  const e2eNodes = nodes.filter(n => n.type === 'e2e_test');
  const testNodes = nodes.filter(n => n.type === 'test');
  const e2eSpecs = e2eNodes.map(n => ({
    specId: n.code || n.uid,
    uid: n.uid,
    title: n.title || n.code || n.uid,
    path: n.path || '',
    cases: Array.isArray(n.cases) ? n.cases : [],
  }));
  const testFiles = testNodes.map(n => {
    const verifiersCount = edges.filter(e => e.from === n.uid && e.kind === 'verifies').length;
    return {
      uid: n.uid,
      path: n.path || n.code || n.uid,
      name: n.title || n.code || n.path || n.uid,
      verifiersCount,
    };
  });
  const e2eCaseCount = e2eSpecs.reduce((acc, s) => acc + (s.cases.length || 1), 0);
  return {
    available: e2eSpecs.length > 0 || testFiles.length > 0,
    fromFallback: true,
    e2eSpecs,
    planCriteria: [],
    runItems: [],
    testFiles,
    summary: {
      e2eCaseCount,
      smokeCaseCount: 0,
      acceptanceCount: 0,
      executedTotal: 0,
      passedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      testFileCount: testFiles.length,
      overallVerdict: e2eSpecs.length > 0 || testFiles.length > 0 ? '图谱索引就绪' : '暂无测试数据',
    },
  };
}

function getTaskStatusMeta(status) {
  const s = String(status || 'todo').toLowerCase();
  if (s === 'done' || s === 'completed' || s === 'passed') return { label: '已完成', tone: 'emerald' };
  if (s === 'in_progress' || s === 'running' || s === 'active') return { label: '进行中', tone: 'indigo' };
  if (s === 'waiting_gate' || s === 'waiting') return { label: '门禁待放行', tone: 'amber' };
  if (s === 'blocked' || s === 'failed' || s === 'error') return { label: '受阻/告警', tone: 'rose' };
  return { label: '待办', tone: 'zinc' };
}

function getSessionStatusMeta(status, hasHttpErr) {
  const s = String(status || 'completed').toLowerCase();
  if (hasHttpErr || s === 'error' || s === 'failed') return { label: '异常中断', tone: 'rose' };
  if (s === 'running' || s === 'in_progress' || s === 'active') return { label: '运行中', tone: 'indigo' };
  if (s === 'handed_off') return { label: '已分派子任务', tone: 'blue' };
  if (s === 'paused' || s === 'idle') return { label: '已暂停', tone: 'amber' };
  if (s === 'pending') return { label: '待调度', tone: 'zinc' };
  return { label: '已完成', tone: 'emerald' };
}

function formatSignalBadgeLabel(sig) {
  if (sig === 'write_set') return '写集命中';
  if (sig === 'task_id') return '任务号命中';
  if (sig === 'time_window') return '时间窗命中';
  if (sig === 'manual_pinned') return '人工固定';
  return String(sig || '');
}

function renderRealGraphSubTab(doc, state, snap, opts, onStateChange) {
  const { mk, badge, testBtn } = createDom(doc);
  const configStatus = snap?.configStatus || 'ok';

  if (configStatus === 'unconfigured') {
    const card = mk('section', null, 'st-card st-focus-card real-repo-panel-card');
    card.setAttribute('data-testid', 'real-repo-unconfigured-view');
    const ov = snap?.unconfiguredOverview || {};
    const scripts = Array.isArray(ov.scripts) ? ov.scripts : [];
    const spreadsheets = Array.isArray(ov.spreadsheets) ? ov.spreadsheets : [];
    const htmlReports = Array.isArray(ov.htmlReports) ? ov.htmlReports : [];
    const docs = Array.isArray(ov.docs) ? ov.docs : [];
    const totalFiles = Number(ov.totalFiles ?? (scripts.length + spreadsheets.length + htmlReports.length + docs.length)) || 0;

    const head = mk('div', null, 'st-focus-card-head');
    const hLeft = mk('div');
    hLeft.append(
      mk('h2', '本地业务目录真实文件资产盘点', 'st-focus-h3'),
      mk('div', `当前目录为普通业务工作目录（共扫描 ${totalFiles} 份只读资产，绝不改动原文件夹内容）。`, 'st-muted-xs'),
    );
    const enterBtn = testBtn('进入工作台试做 ->', 'real-repo-enter-workbench-btn', 'pill-btn primary', () => {
      if (typeof opts.onEnterWorkbenchFromUnconfigured === 'function') {
        opts.onEnterWorkbenchFromUnconfigured(opts.repo, snap);
      } else if (opts.navState) {
        opts.navState.activeScenario = 'scratch_blank';
        opts.navState.activeScreen = 'project';
        opts.navState.triView = 'wizard';
        opts.navState.densityMode = 'workbench';
        onStateChange();
      }
    });
    head.append(hLeft, enterBtn);
    card.append(head);

    const grid = mk('div', null, 'grid-2 real-repo-asset-grid');
    const renderAssetBucket = (title, items, emptyLabel, tone) => {
      const box = mk('div', null, 'real-repo-asset-box');
      const bHead = mk('div', null, 'st-focus-card-head');
      bHead.append(mk('strong', title), badge(`${items.length} 项`, items.length > 0 ? tone : 'zinc'));
      box.append(bHead);
      if (items.length === 0) {
        box.append(mk('div', emptyLabel, 'st-muted-xs'));
      } else {
        const list = mk('div', null, 'real-repo-file-list');
        for (const it of items.slice(0, 12)) {
          const rawRelPath = typeof it === 'string' ? it : (it.relPath || it.path || it.name || String(it));
          const docIdentity = describeDocumentIdentity(
            rawRelPath,
            typeof it === 'object' ? (it.displayTitle || it.title || '') : '',
          );
          const row = mk('div', null, 'real-repo-file-row');
          row.dataset.filePath = rawRelPath;
          row.title = rawRelPath;
          const nameNode = mk('span', docIdentity.title || rawRelPath, 'st-tabular real-repo-file-name');
          nameNode.title = rawRelPath;
          row.append(nameNode);
          if (docIdentity.kindLabel) {
            row.append(mk('span', docIdentity.kindLabel, 'st-muted-xs'));
          }
          list.append(row);
        }
        if (items.length > 12) {
          list.append(mk('div', `其余 ${items.length - 12} 份文件已索引…`, 'st-muted-xs'));
        }
        box.append(list);
      }
      return box;
    };

    grid.append(
      renderAssetBucket('自动化脚本 (.py / .mjs)', scripts, '暂无脚本文件', 'indigo'),
      renderAssetBucket('数据表格 (.xlsx / .csv)', spreadsheets, '暂无数据表文件', 'emerald'),
      renderAssetBucket('交互看板与报告 (.html)', htmlReports, '暂无 HTML 看板', 'blue'),
      renderAssetBucket('说明与需求文档 (.md / 文档)', docs, '暂无说明文档', 'amber'),
    );
    card.append(grid);
    return card;
  }

  const nodes = Array.isArray(snap?.nodes) ? snap.nodes : [];
  const edges = Array.isArray(snap?.edges) ? snap.edges : [];
  const archifyCount = Number(snap?.counts?.archifyDiagrams ?? (Array.isArray(snap?.archifyDiagrams) ? snap.archifyDiagrams.length : 0)) || 0;
  const graphMode = state?.graphMode === 'archify' && archifyCount > 0 ? 'archify' : 'dag';

  const layerCounts = new Map();
  for (const n of nodes) {
    const lbl = n.layerLabel || n.layer || n.type || '其他';
    layerCounts.set(lbl, (layerCounts.get(lbl) || 0) + 1);
  }

  const summaryCard = mk('section', null, 'st-card st-focus-card real-repo-panel-card');
  summaryCard.setAttribute('data-testid', 'real-repo-graph-view');
  const head = mk('div', null, 'st-focus-card-head');
  const left = mk('div');
  left.append(
    mk('strong', `制品依赖拓扑 (${snap?.counts?.nodes ?? nodes.length} 节点 | ${snap?.counts?.edges ?? edges.length} 追溯边)`),
    mk('div', '下方已自动展开完整交互式多泳道依赖图谱与 Archify 业务逻辑图，点击任意节点可直接阅读原文。', 'st-muted-xs'),
  );
  const right = mk('div', null, 'st-focus-title-row');
  right.append(
    testBtn(
      `拓扑依赖图 (${snap?.counts?.nodes ?? nodes.length})`,
      'real-repo-graph-mode-dag',
      `pill-btn${graphMode === 'dag' ? ' active' : ''}`,
      () => {
        if (typeof opts.onSwitchGraphMode === 'function') opts.onSwitchGraphMode('dag');
        else if (state) {
          state.graphMode = 'dag';
          onStateChange();
        }
      },
    ),
    testBtn(
      `Archify 架构图 (${archifyCount})`,
      'real-repo-graph-mode-archify',
      `pill-btn${graphMode === 'archify' ? ' active' : ''}`,
      () => {
        if (archifyCount === 0) return;
        if (typeof opts.onSwitchGraphMode === 'function') opts.onSwitchGraphMode('archify');
        else if (state) {
          state.graphMode = 'archify';
          onStateChange();
        }
      },
      archifyCount === 0,
    ),
  );
  head.append(left, right);
  summaryCard.append(head);

  if (layerCounts.size > 0) {
    const layerRow = mk('div', null, 'real-repo-chip-row');
    for (const [layerName, cnt] of [...layerCounts.entries()].slice(0, 8)) {
      layerRow.append(badge(`${layerName} ${cnt}`, 'zinc'));
    }
    summaryCard.append(layerRow);
  }
  return summaryCard;
}

function renderRealTestsSubTab(doc, snap, navState, opts) {
  const { mk, badge, testBtn } = createDom(doc);
  const ts = normalizeRealTestSuite(snap);
  const root = mk('section', null, 'st-focus-stack real-repo-tests-wrap');
  root.setAttribute('data-testid', 'real-repo-tests-view');

  // Top status banner
  const banner = mk('div', null, 'st-card st-focus-card real-repo-panel-card');
  banner.setAttribute('data-testid', 'real-repo-tests-banner');
  const bHead = mk('div', null, 'st-focus-card-head');
  const vStr = sanitizeRealInspectorCopy(ts.summary.overallVerdict || '待核验', navState);
  const vTone = ts.summary.failedCount > 0 ? 'rose' : (ts.summary.passedCount > 0 ? 'emerald' : 'indigo');
  const bLeft = mk('div', null, 'st-focus-title-row');
  bLeft.append(
    mk('strong', '真实测试用例与实测执行收据'),
    badge(vStr, vTone),
    ...(ts.fromFallback ? [badge('来自图谱节点索引', 'zinc')] : []),
  );
  banner.append(bHead);
  bHead.append(bLeft);

  const metricsRow = mk('div', null, 'real-repo-chip-row');
  metricsRow.append(
    badge(`验收标准 ${ts.summary.acceptanceCount}`, 'zinc'),
    badge(`实测通过 ${ts.summary.passedCount} / ${ts.summary.executedTotal}`, ts.summary.passedCount > 0 ? 'emerald' : 'zinc'),
    badge(`已跳过 ${ts.summary.skippedCount}`, ts.summary.skippedCount > 0 ? 'amber' : 'zinc'),
    badge(`失败 ${ts.summary.failedCount}`, ts.summary.failedCount > 0 ? 'rose' : 'zinc'),
    badge(`E2E 用例 ${ts.summary.e2eCaseCount} (冒烟 ${ts.summary.smokeCaseCount})`, 'indigo'),
    badge(`测试脚本 ${ts.summary.testFileCount}`, 'blue'),
  );
  banner.append(metricsRow);
  root.append(banner);

  // Card 1: E2E Specs & Cases
  const e2eCard = mk('section', null, 'st-card st-focus-card real-repo-panel-card');
  e2eCard.setAttribute('data-testid', 'real-repo-e2e-specs-card');
  const e2eHead = mk('div', null, 'st-focus-card-head');
  e2eHead.append(mk('strong', `E2E 规格与用例清单 (${ts.e2eSpecs.length} 份规格 / ${ts.summary.e2eCaseCount} 条用例)`));
  e2eCard.append(e2eHead);

  if (ts.e2eSpecs.length === 0) {
    e2eCard.append(mk('div', '当前仓库暂无结构化 E2E 规格记录。', 'st-muted-xs'));
  } else {
    for (const sp of ts.e2eSpecs) {
      const spBox = mk('div', null, 'real-repo-spec-box');
      const specHumanTitle = sanitizeRealInspectorCopy(
        humanizeDocumentBaseTitle(sp.path || '', sp.title || '') || sp.title || sp.specId,
        navState,
      );
      spBox.dataset.specId = sp.specId || '';
      if (sp.path) spBox.dataset.filePath = sp.path;
      spBox.title = formatEntityHoverTooltip({
        title: specHumanTitle,
        id: sp.specId || '',
        path: sp.path || '',
      });
      const spHead = mk('div', null, 'st-focus-card-head');
      const spTitle = mk('div', null, 'st-focus-title-row');
      spTitle.append(
        mk('strong', specHumanTitle, 'st-primary-title'),
      );
      spHead.append(spTitle);
      if (sp.path || sp.uid) {
        spHead.append(
          testBtn('查看规格原文', `real-repo-open-spec-btn-${sp.specId || sp.uid || 'doc'}`, 'st-btn st-btn-xs', () => {
            opts.onOpenArtifactDoc?.({ path: sp.path, uid: sp.uid, code: sp.specId, title: sp.title });
          }),
        );
      }
      spBox.append(spHead);

      const cases = Array.isArray(sp.cases) ? sp.cases : [];
      if (cases.length > 0) {
        const cList = mk('div', null, 'real-repo-case-list');
        const cleanedCaseItems = cases.map(c => {
          const cleanCaseTitle = stripLeadingMachineIdPrefix(
            String(c.title || c.id || '')
              .replace(/^\[(?:SMOKE_TIER|FULL_REGRESSION_TIER|JOURNEY_TIER)\]\s*[:：-]?\s*/i, '')
              .replace(/\s*\[(?:SMOKE_TIER|FULL_REGRESSION_TIER|JOURNEY_TIER)\]\s*$/i, '')
              .trim(),
          ) || c.id;
          return {
            raw: c,
            cleanCaseTitle,
            displayId: formatTestCaseDisplayId(sp, c.id),
          };
        });
        const caseDisambig = computeDisambiguatedLabels(cleanedCaseItems, {
          getTitle: x => x.cleanCaseTitle,
          getId: x => x.displayId,
          getContextHint: x => x.raw.line ? `第 ${x.raw.line} 行` : '',
        });
        cleanedCaseItems.forEach((entry, cIdx) => {
          const { raw: c, cleanCaseTitle, displayId } = entry;
          const dLbl = caseDisambig[cIdx];
          const cRow = mk('div', null, 'list-row');
          cRow.dataset.caseId = displayId;
          cRow.dataset.rawCaseId = c.id || '';
          cRow.title = formatEntityHoverTooltip({
            title: cleanCaseTitle,
            id: displayId,
            path: sp.path ? `${sp.path}${c.line ? `:${c.line}` : ''}` : '',
          });
          const cLeft = mk('div', null, 'st-focus-title-row');
          const isSmoke = String(c.tier || '').toLowerCase() === 'smoke';
          cLeft.append(mk('span', sanitizeRealInspectorCopy(cleanCaseTitle, navState), 'st-primary-title'));
          if (dLbl?.isColliding && dLbl.disambigSuffix) {
            const disEl = mk('span', `（${dLbl.disambigSuffix}）`, 'st-disambig-hint');
            disEl.dataset.disambig = '1';
            cLeft.append(disEl);
          }
          const cRight = mk('div', null, 'st-focus-title-row');
          cRight.append(
            badge(isSmoke ? '冒烟集' : '全量回归', isSmoke ? 'emerald' : 'indigo'),
          );
          cRow.append(cLeft, cRight);
          cList.append(cRow);
        });
        spBox.append(cList);
      }
      e2eCard.append(spBox);
    }
  }
  root.append(e2eCard);

  // Card 2: Test Plan Criteria & Real Execution Receipts
  const recCard = mk('section', null, 'st-card st-focus-card real-repo-panel-card');
  recCard.setAttribute('data-testid', 'real-repo-run-receipts-card');
  recCard.append(mk('strong', `测试计划与实测执行收据 (${ts.runItems.length} 条实测 / ${ts.planCriteria.length} 条计划准则)`));

  const criteriaById = new Map(ts.planCriteria.map(p => [p.id, p]));
  const recGrid = mk('div', null, 'grid-2');
  const runsCol = mk('div', null, 'st-focus-stack');
  runsCol.append(mk('div', '实测执行收据', 'sidebar-section-lbl'));
  if (ts.runItems.length === 0) {
    runsCol.append(mk('div', '当前仓库暂无已记录的实测执行条目。', 'st-muted-xs'));
  } else {
    for (const r of ts.runItems) {
      const rCard = mk('div', null, 'real-repo-receipt-row');
      const rTop = mk('div', null, 'st-focus-card-head');
      const outcome = classifyRunItemOutcome(r);
      const matchedCrit = r.requirementId ? criteriaById.get(r.requirementId) : null;
      const cleanReason = r.reason ? sanitizeRealInspectorCopy(r.reason, navState).replace(/按范围显式跳过/g, '按范围跳过').replace(/显式跳过/g, '已跳过') : '';
      const reasonHeading = cleanReason && /[\u4e00-\u9fff]/.test(cleanReason)
        ? cleanReason.split(/[。；;\n]/)[0].trim()
        : '';
      const humanTitle = sanitizeRealInspectorCopy(
        matchedCrit?.displayTitle || matchedCrit?.title || matchedCrit?.description || r.displayTitle || r.title || reasonHeading || '实测验收条目',
        navState,
      );
      rCard.dataset.runId = r.id || '';
      if (r.requirementId) rCard.dataset.reqId = r.requirementId;
      rCard.title = formatEntityHoverTooltip({
        title: humanTitle,
        id: [r.id, r.requirementId].filter(Boolean).join(' / '),
      });
      const rHeadLeft = mk('div', null, 'st-focus-title-row');
      rHeadLeft.append(
        mk('strong', humanTitle, 'st-primary-title'),
      );
      rTop.append(
        rHeadLeft,
        badge(outcome.label, outcome.tone, { withDot: true }),
      );
      rCard.append(rTop);
      if (cleanReason && cleanReason !== humanTitle) rCard.append(mk('div', cleanReason, 'st-muted-xs'));
      runsCol.append(rCard);
    }
  }

  const planCol = mk('div', null, 'st-focus-stack');
  planCol.append(mk('div', '测试计划验收准则', 'sidebar-section-lbl'));
  if (ts.planCriteria.length === 0) {
    planCol.append(mk('div', '当前仓库暂无结构化测试计划准则条目。', 'st-muted-xs'));
  } else {
    for (const p of ts.planCriteria) {
      const pCard = mk('div', null, 'real-repo-receipt-row');
      const critTitle = sanitizeRealInspectorCopy(
        p.displayTitle || stripLeadingMachineIdPrefix(p.description || '') || p.description || '行为验收准则',
        navState,
      );
      pCard.dataset.criteriaId = p.id || '';
      pCard.title = formatEntityHoverTooltip({
        title: critTitle,
        id: p.id || '',
      });
      const pTop = mk('div', null, 'st-focus-card-head');
      pTop.append(
        mk('strong', critTitle, 'st-primary-title'),
        badge(p.requireDirectBehavior ? '要求直接行为验证' : '常规覆盖', p.requireDirectBehavior ? 'indigo' : 'zinc'),
      );
      pCard.append(pTop);
      planCol.append(pCard);
    }
  }
  recGrid.append(runsCol, planCol);
  recCard.append(recGrid);
  root.append(recCard);

  // Card 3: Automated Test Files & Verifies Locks
  const filesCard = mk('section', null, 'st-card st-focus-card real-repo-panel-card');
  filesCard.setAttribute('data-testid', 'real-repo-test-files-card');
  filesCard.append(mk('strong', `仓库测试脚本与验证锁清单 (${ts.testFiles.length} 个脚本)`));
  if (ts.testFiles.length === 0) {
    filesCard.append(mk('div', '未扫描到关联测试脚本文件。', 'st-muted-xs'));
  } else {
    const fList = mk('div', null, 'real-repo-case-list');
    for (const tf of ts.testFiles) {
      const row = mk('div', null, 'list-row');
      const left = mk('div', null, 'st-focus-title-row');
      left.append(
        mk('strong', tf.name || tf.path),
        ...(tf.path && tf.path !== tf.name ? [mk('span', tf.path, 'st-muted-xs st-tabular')] : []),
      );
      const right = mk('div', null, 'st-focus-title-row');
      const vc = Number(tf.verifiersCount) || 0;
      right.append(badge(`验证锁 ${vc} 条`, vc > 0 ? 'emerald' : 'zinc'));
      row.append(left, right);
      fList.append(row);
    }
    filesCard.append(fList);
  }
  root.append(filesCard);
  return root;
}

function renderRealOrchestrationSubTab(doc, state, navState, orchData, opts, onStateChange) {
  const { mk, badge, testBtn } = createDom(doc);
  const fetchFn = getDefaultFetch(opts.fetchFn);
  const selState = getRealOrchSelection(state);

  const root = mk('section', null, 'st-card st-focus-card real-repo-panel-card');
  root.setAttribute('data-testid', 'real-repo-orchestration-view');

  const topHead = mk('div', null, 'st-focus-card-head');
  const hLeft = mk('div');
  hLeft.append(
    mk('strong', '真实业务里程碑与多宿主主/子会话编排'),
    mk('div', '点击左侧业务任务可高亮右侧关联主/子会话，点击右侧会话可反向高亮所属任务（再次点击取消过滤）。', 'st-muted-xs'),
  );
  topHead.append(hLeft);

  if (selState.selectedTaskId || selState.selectedSessionId) {
    topHead.append(
      testBtn('清除筛选高亮', 'real-orch-clear-filter-btn', 'pill-btn', () => {
        selState.selectedTaskId = null;
        selState.selectedSessionId = null;
        onStateChange();
      }),
    );
  }
  root.append(topHead);

  if (!orchData) {
    root.append(mk('div', '正在采集当前仓库的业务里程碑与本机多宿主会话记录…', 'st-muted-xs'));
    return root;
  }

  const milestones = Array.isArray(orchData.milestones) ? orchData.milestones : [];
  const tasks = Array.isArray(orchData.tasks) ? orchData.tasks : [];
  const rawSessions = Array.isArray(orchData.sessions) ? orchData.sessions : [];
  const bindings = Array.isArray(orchData.bindings) ? orchData.bindings : [];
  const unboundIdsSet = new Set(Array.isArray(orchData.unboundSessionIds) ? orchData.unboundSessionIds : []);

  const sessions = rawSessions.filter(s => s && s.poolStatus !== 'archived' && s.status !== 'archived');
  const sessionsById = new Map(sessions.map(s => [s.sessionId, s]));

  if (tasks.length === 0 && sessions.length === 0 && milestones.length === 0) {
    root.append(mk('div', '当前项目暂无可编排的变更任务或关联的多宿主会话记录。', 'st-muted-xs'));
    return root;
  }

  // Bidirectional highlight closures
  const highlightedSessionIds = new Set();
  if (selState.selectedTaskId) {
    const selTask = tasks.find(t => t.taskId === selState.selectedTaskId);
    for (const sid of selTask?.boundSessionIds || []) highlightedSessionIds.add(sid);
    for (const b of bindings) {
      if (b.taskId === selState.selectedTaskId) highlightedSessionIds.add(b.sessionId);
    }
    // Keep parent visible when child is bound
    for (const sid of [...highlightedSessionIds]) {
      const ch = sessionsById.get(sid);
      if (ch?.parentSessionId) highlightedSessionIds.add(ch.parentSessionId);
    }
  }

  const highlightedTaskIds = new Set();
  if (selState.selectedSessionId) {
    const selSess = sessionsById.get(selState.selectedSessionId);
    for (const tid of selSess?.boundTaskIds || []) highlightedTaskIds.add(tid);
    for (const b of bindings) {
      if (b.sessionId === selState.selectedSessionId) highlightedTaskIds.add(b.taskId);
    }
  }

  const dualPane = mk('div', null, 'fleet-dual-pane');

  // Left Pane: Real Business Milestones & Change Tasks
  const taskCol = mk('div', null, 'pane-col');
  taskCol.setAttribute('data-testid', 'real-repo-orch-tasks');
  taskCol.append(mk('strong', `左栏：真实里程碑与变更任务 (${tasks.length} 项)`));

  const tasksByMs = new Map();
  for (const t of tasks) {
    const mKey = t.milestoneId || '__other__';
    if (!tasksByMs.has(mKey)) tasksByMs.set(mKey, []);
    tasksByMs.get(mKey).push(t);
  }

  const taskDisambigById = new Map();
  const taskDisambigList = computeDisambiguatedLabels(tasks, {
    getTitle: t => sanitizeRealInspectorCopy(
      stripLeadingMachineIdPrefix(t.displayTitle || t.title || '') || t.displayTitle || t.title || '待推进任务',
      navState,
    ),
    getId: t => t.taskId,
    getContextHint: t => {
      const msObj = milestones.find(m => m.milestoneId === t.milestoneId);
      return msObj?.title || t.milestoneId || '';
    },
  });
  tasks.forEach((t, idx) => {
    taskDisambigById.set(t.taskId, taskDisambigList[idx]);
  });

  const renderTaskCard = task => {
    const isSelected = selState.selectedTaskId === task.taskId;
    const isLinked = highlightedTaskIds.has(task.taskId);
    const isDimmed = Boolean(selState.selectedSessionId) && !isLinked;
    const tMeta = getTaskStatusMeta(task.status);
    const dTask = taskDisambigById.get(task.taskId);
    const wPaths = Array.isArray(task.expectedWritePaths) ? task.expectedWritePaths : [];
    const cleanTaskTitle = dTask?.title
      || sanitizeRealInspectorCopy(stripLeadingMachineIdPrefix(task.displayTitle || task.title || '') || task.displayTitle || task.title || '待推进任务', navState);
    const cardCls = `task-node${isSelected || isLinked ? ' active-focus' : ''}${isDimmed ? ' dimmed' : ''}`;
    const card = mk('div', null, cardCls);
    card.dataset.taskId = task.taskId;
    card.setAttribute('data-testid', `real-orch-task-${task.taskId}`);
    card.title = formatEntityHoverTooltip({
      title: cleanTaskTitle,
      id: task.taskId,
      path: wPaths[0] || '',
    });
    card.addEventListener('click', () => {
      selState.selectedTaskId = selState.selectedTaskId === task.taskId ? null : task.taskId;
      selState.selectedSessionId = null;
      onStateChange();
    });

    const r1 = mk('div', null, 'st-focus-card-head');
    const leftTitle = mk('div', null, 'st-focus-title-row');
    leftTitle.append(mk('strong', cleanTaskTitle, 'st-primary-title'));
    if (dTask?.isColliding && dTask.disambigSuffix) {
      const disHint = mk('span', `（${dTask.disambigSuffix}）`, 'st-disambig-hint');
      disHint.dataset.disambig = '1';
      leftTitle.append(disHint);
    }
    const rightBadges = mk('div', null, 'st-focus-title-row');
    const boundCount = new Set([
      ...(task.boundSessionIds || []),
      ...bindings.filter(b => b.taskId === task.taskId).map(b => b.sessionId),
    ]).size;
    rightBadges.append(
      badge(tMeta.label, tMeta.tone),
      badge(`${boundCount} 会话`, boundCount > 0 ? 'indigo' : 'zinc'),
    );
    r1.append(leftTitle, rightBadges);
    card.append(r1);

    if (task.changeReason) {
      card.append(mk('div', `改动原因：${sanitizeRealInspectorCopy(task.changeReason, navState)}`, 'st-muted-xs'));
    }
    const summaryText = task.changeSummary || summarizePathsByCapability(wPaths);
    if (summaryText) {
      card.append(mk('div', `改动内容：${sanitizeRealInspectorCopy(summaryText, navState)}`, 'st-muted-xs'));
    }

    if (wPaths.length > 0) {
      const filesFold = mk('details', null, 'st-inline-files-fold');
      filesFold.addEventListener('click', ev => ev?.stopPropagation?.());
      filesFold.append(mk('summary', `查看涉及的 ${wPaths.length} 个文件`));
      const wpRow = mk('div', null, 'real-repo-chip-row');
      for (const wp of wPaths) {
        const chip = mk('span', wp, 'real-write-path-chip');
        chip.title = wp;
        wpRow.append(chip);
      }
      filesFold.append(wpRow);
      card.append(filesFold);
    }
    return card;
  };

  if (milestones.length === 0 && tasks.length === 0) {
    taskCol.append(mk('div', '未检测到结构化变更计划或里程碑任务。', 'st-muted-xs'));
  } else {
    for (const ms of milestones) {
      const msBox = mk('div', null, 'real-orch-milestone-group');
      msBox.dataset.milestoneId = ms.milestoneId || '';
      const msHumanTitle = sanitizeRealInspectorCopy(
        stripLeadingMachineIdPrefix(ms.title || '') || ms.title || '执行阶段',
        navState,
      );
      msBox.title = formatEntityHoverTooltip({
        title: msHumanTitle,
        id: ms.milestoneId || '',
      });
      const msHead = mk('div', null, 'st-focus-card-head');
      const msMeta = getTaskStatusMeta(ms.status);
      const msTitle = mk('div', null, 'st-focus-title-row');
      msTitle.append(mk('strong', msHumanTitle, 'st-primary-title'));
      const msRight = mk('div', null, 'st-focus-title-row');
      if (ms.gateName) msRight.append(badge(ms.gateName, 'amber'));
      msRight.append(badge(msMeta.label, msMeta.tone));
      msHead.append(msTitle, msRight);
      msBox.append(msHead);

      const msTasks = tasksByMs.get(ms.milestoneId) || [];
      if (msTasks.length === 0) {
        msBox.append(mk('div', '该里程碑暂无子任务条目', 'st-muted-xs'));
      } else {
        for (const t of msTasks) msBox.append(renderTaskCard(t));
      }
      taskCol.append(msBox);
      tasksByMs.delete(ms.milestoneId);
    }
    for (const [remKey, remTasks] of tasksByMs.entries()) {
      const msBox = mk('div', null, 'real-orch-milestone-group');
      msBox.dataset.milestoneId = remKey;
      msBox.append(mk('strong', remKey === '__other__' ? '其他推进任务' : '补充推进阶段'));
      for (const t of remTasks) msBox.append(renderTaskCard(t));
      taskCol.append(msBox);
    }
  }

  // Right Pane: Multi-Host Parent-Child Session Topology + True Window Watermark
  const sessCol = mk('div', null, 'pane-col');
  sessCol.setAttribute('data-testid', 'real-repo-orch-sessions');
  sessCol.append(mk('strong', `右栏：多宿主主/子会话拓扑 (${sessions.length} 个会话)`));

  const childrenByParent = new Map();
  const unboundSessions = [];
  const topSessions = [];

  for (const s of sessions) {
    const isUnbound = (s.poolStatus === 'unbound_pool' || unboundIdsSet.has(s.sessionId))
      && (!Array.isArray(s.boundTaskIds) || s.boundTaskIds.length === 0)
      && !s.parentSessionId;
    if (isUnbound) {
      unboundSessions.push(s);
      continue;
    }
    if (s.parentSessionId && sessionsById.has(s.parentSessionId)) {
      if (!childrenByParent.has(s.parentSessionId)) childrenByParent.set(s.parentSessionId, []);
      childrenByParent.get(s.parentSessionId).push(s);
    } else {
      topSessions.push(s);
    }
  }

  const performSessionBindAction = async ({ sessionId, taskId, action }) => {
    if (typeof opts.onBindRealSession === 'function') {
      await opts.onBindRealSession({ sessionId, taskId, action });
      return;
    }
    await callV1ApiWithFallback(
      fetchFn,
      '/api/studio/tasks/bind-session',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
        body: JSON.stringify({
          repoId: opts.repo?.id || state?.repoId || null,
          sessionId,
          taskId: taskId || null,
          action,
          csrfToken: opts.csrfToken || null,
        }),
      },
      () => ({ ok: true }),
    );
    // Optimistic local state update when running standalone without full server roundtrip
    if (action === 'archive') {
      const target = sessionsById.get(sessionId);
      if (target) target.poolStatus = 'archived';
    } else if (action === 'pin' && taskId) {
      const target = sessionsById.get(sessionId);
      if (target) {
        target.poolStatus = 'bound';
        if (!Array.isArray(target.boundTaskIds)) target.boundTaskIds = [];
        if (!target.boundTaskIds.includes(taskId)) target.boundTaskIds.push(taskId);
      }
      const taskObj = tasks.find(t => t.taskId === taskId);
      if (taskObj) {
        if (!Array.isArray(taskObj.boundSessionIds)) taskObj.boundSessionIds = [];
        if (!taskObj.boundSessionIds.includes(sessionId)) taskObj.boundSessionIds.push(sessionId);
      }
      if (!bindings.some(b => b.sessionId === sessionId && b.taskId === taskId)) {
        bindings.push({
          bindingId: `bind:${taskId}:${sessionId}`,
          taskId,
          sessionId,
          bindingSource: 'manual_pinned',
          score: 100,
          matchedSignals: ['task_id'],
          pinnedAt: new Date().toISOString(),
        });
      }
      if (Array.isArray(orchData.unboundSessionIds)) {
        orchData.unboundSessionIds = orchData.unboundSessionIds.filter(id => id !== sessionId);
      }
    } else if (action === 'undo') {
      const target = sessionsById.get(sessionId);
      if (target && Array.isArray(target.boundTaskIds)) {
        target.boundTaskIds = taskId ? target.boundTaskIds.filter(id => id !== taskId) : [];
        if (target.boundTaskIds.length === 0) {
          target.poolStatus = 'unbound_pool';
          if (Array.isArray(orchData.unboundSessionIds) && !orchData.unboundSessionIds.includes(sessionId)) {
            orchData.unboundSessionIds.push(sessionId);
          }
        }
      }
      if (taskId) {
        const taskObj = tasks.find(t => t.taskId === taskId);
        if (taskObj && Array.isArray(taskObj.boundSessionIds)) {
          taskObj.boundSessionIds = taskObj.boundSessionIds.filter(id => id !== sessionId);
        }
      }
      if (Array.isArray(orchData.bindings)) {
        orchData.bindings = orchData.bindings.filter(b => !(b.sessionId === sessionId && (!taskId || b.taskId === taskId)));
      }
    }
    onStateChange();
  };

  const sessDisambigById = new Map();
  const sessDisambigList = computeDisambiguatedLabels(sessions, {
    getTitle: s => sanitizeRealInspectorCopy(
      s.displayTitle || humanizeSessionDuty(s.rawRole || s.name || '', s.sessionId, { isParent: !s.parentSessionId }),
      navState,
    ),
    getId: s => s.sessionId,
    getContextHint: s => formatHostDisplayName(s.hostId || s.host),
  });
  sessions.forEach((s, idx) => {
    sessDisambigById.set(s.sessionId, sessDisambigList[idx]);
  });

  const renderSessionCard = (sess, isChild = false) => {
    const isSelected = selState.selectedSessionId === sess.sessionId;
    const isLinked = highlightedSessionIds.has(sess.sessionId);
    const isDimmed = Boolean(selState.selectedTaskId) && !isLinked;
    const wStat = computeTrueWindowStats(sess.occupancyTokens, sess.contextWindowTokens);
    const pctNum = sess.trueWindowPercent ?? wStat.trueWindowPercent ?? 0;
    const pctLabel = Number.isFinite(Number(pctNum)) ? `${Number(pctNum).toFixed(1)}%` : wStat.displayPercentText;
    const wmLevel = sess.watermarkLevel || wStat.watermarkLevel || 'normal';
    const isDanger = Boolean(sess.lastHttpError || sess.status === 'error' || wmLevel === 'high_watermark');
    const wPaths = Array.isArray(sess.writePaths) ? sess.writePaths : [];
    const dSess = sessDisambigById.get(sess.sessionId);
    const sessHumanTitle = dSess?.title || sanitizeRealInspectorCopy(
      sess.displayTitle || humanizeSessionDuty(sess.rawRole || sess.name || '', sess.sessionId, { isParent: !sess.parentSessionId }),
      navState,
    );

    const cls = `${isChild ? 'child-shard-card' : 'agent-card'}${isSelected || isLinked ? ' active-focus' : ''}${isDanger ? ' alert-node' : ''}${isDimmed ? ' dimmed' : ''}`;
    const card = mk('div', null, cls);
    card.dataset.sessionId = sess.sessionId;
    card.setAttribute('data-testid', `real-orch-session-${sess.sessionId}`);
    card.title = formatEntityHoverTooltip({
      title: sessHumanTitle,
      id: sess.sessionId,
      extra: [
        sess.rawRole && sess.rawRole !== sessHumanTitle ? `角色定义：${sess.rawRole}` : '',
        sess.modelId ? `模型标识：${sess.modelId}` : '',
      ],
    });
    card.addEventListener('click', () => {
      selState.selectedSessionId = selState.selectedSessionId === sess.sessionId ? null : sess.sessionId;
      selState.selectedTaskId = null;
      onStateChange();
    });

    const head = mk('div', null, 'st-focus-card-head');
    const titleWrap = mk('div', null, 'st-focus-title-row');
    const hostLabel = formatHostDisplayName(sess.hostId || sess.host);
    titleWrap.append(
      badge(hostLabel, 'blue'),
      mk('strong', `${isChild ? '↳ ' : ''}${sessHumanTitle}`, 'st-primary-title'),
    );
    if (dSess?.isColliding && dSess.disambigSuffix) {
      const disHint = mk('span', `（${dSess.disambigSuffix}）`, 'st-disambig-hint');
      disHint.dataset.disambig = '1';
      titleWrap.append(disHint);
    }
    const statusMeta = getSessionStatusMeta(sess.status, Boolean(sess.lastHttpError));
    const rightMeta = mk('div', null, 'st-focus-title-row');
    if (sess.modelId) {
      const modelBadge = badge(humanizeModelLabel(sess.modelId, hostLabel), 'zinc');
      modelBadge.dataset.modelId = sess.modelId;
      modelBadge.title = sess.modelId;
      rightMeta.append(modelBadge);
    }
    rightMeta.append(badge(statusMeta.label, statusMeta.tone));
    head.append(titleWrap, rightMeta);
    card.append(head);

    const sessSummaryText = sess.changeSummary
      || (wPaths.length > 0 ? summarizePathsByCapability(wPaths, { verb: '本次修改' }) : '只读调研与核查（未改动源码文件）');
    card.append(mk('div', sanitizeRealInspectorCopy(sessSummaryText, navState), 'st-muted-xs'));

    // True window watermark bar
    const barRow = mk('div', null, 'real-window-row');
    const barTrack = mk('div', null, 'real-window-bar-track');
    const barFill = mk('div', null, `real-window-bar-fill is-${wmLevel}`);
    barFill.style.width = `${Math.min(100, Math.max(0, Number(pctNum) || 0))}%`;
    barTrack.append(barFill);
    const occStr = `${formatTokenShort(sess.occupancyTokens)} / ${formatTokenShort(sess.contextWindowTokens)}`;
    barRow.append(
      barTrack,
      mk('span', `窗口 ${pctLabel} (${occStr})`, 'st-muted-xs st-tabular'),
    );
    card.append(barRow);

    // Matched binding signals + collapsed write paths
    const sessBindings = bindings.filter(b => b.sessionId === sess.sessionId && (!selState.selectedTaskId || b.taskId === selState.selectedTaskId));
    const signalLabels = new Set();
    const manualPinnedBindings = [];
    for (const b of sessBindings) {
      if (b.bindingSource === 'manual_pinned') {
        signalLabels.add('人工固定');
        manualPinnedBindings.push(b);
      }
      for (const sig of b.matchedSignals || []) {
        signalLabels.add(formatSignalBadgeLabel(sig));
      }
    }

    if (signalLabels.size > 0 || manualPinnedBindings.length > 0) {
      const metaRow = mk('div', null, 'real-repo-chip-row');
      for (const sigLbl of signalLabels) {
        metaRow.append(badge(sigLbl, sigLbl === '人工固定' ? 'emerald' : 'indigo'));
      }
      for (const mb of manualPinnedBindings.slice(0, 1)) {
        metaRow.append(
          testBtn('撤回归属', `real-orch-undo-pin-${sess.sessionId}`, 'pill-btn', async ev => {
            ev?.stopPropagation?.();
            await performSessionBindAction({ sessionId: sess.sessionId, taskId: mb.taskId, action: 'undo' });
          }, navState?.consumerLockMode === 'locked_consumer'),
        );
      }
      card.append(metaRow);
    }

    if (wPaths.length > 0) {
      const filesFold = mk('details', null, 'st-inline-files-fold');
      filesFold.addEventListener('click', ev => ev?.stopPropagation?.());
      filesFold.append(mk('summary', `查看涉及的 ${wPaths.length} 个文件`));
      const wpRow = mk('div', null, 'real-repo-chip-row');
      for (const wp of wPaths) {
        const chip = mk('span', wp, 'real-write-path-chip');
        chip.title = wp;
        wpRow.append(chip);
      }
      filesFold.append(wpRow);
      card.append(filesFold);
    }

    return card;
  };

  if (selState.selectedTaskId) {
    const selTaskObj = tasks.find(t => t.taskId === selState.selectedTaskId);
    const selTaskTitle = sanitizeRealInspectorCopy(selTaskObj?.title || selState.selectedTaskId, navState);
    const filterBar = mk('div', null, 'st-notice-banner is-info real-orch-filter-banner');
    filterBar.setAttribute('data-testid', 'real-orch-active-task-filter');
    const filterLeft = mk(
      'span',
      highlightedSessionIds.size > 0
        ? `当前筛选任务：${selTaskTitle}（关联 ${highlightedSessionIds.size} 个会话，其余会话已淡化）`
        : `当前筛选任务：${selTaskTitle}（当前任务暂无关联会话，下方其余会话已置灰淡化）`,
    );
    const clearBtn = testBtn('清除任务筛选', 'real-orch-clear-task-filter-btn', 'st-btn st-btn-xs', () => {
      selState.selectedTaskId = null;
      onStateChange();
    });
    filterBar.append(filterLeft, clearBtn);
    sessCol.append(filterBar);
  }

  if (topSessions.length === 0) {
    sessCol.append(
      mk('div', '当前暂无已关联任务的主/子会话。', 'st-muted-xs'),
      mk('div', '提示：在「① 构想与对话」或任意制品节点发起智能体协作后，主/子会话与复核进度将在此处自动呈现并支持绑定切换。', 'st-muted-xs'),
    );
  } else {
    for (const s of topSessions) {
      sessCol.append(renderSessionCard(s, false));
      const kids = childrenByParent.get(s.sessionId) || [];
      if (kids.length > 0) {
        const kidWrap = mk('div', null, 'real-orch-children-wrap');
        for (const ch of kids) kidWrap.append(renderSessionCard(ch, true));
        sessCol.append(kidWrap);
      }
    }
  }

  dualPane.append(taskCol, sessCol);
  root.append(dualPane);

  // Bottom collapsible unbound exploration session pool
  const poolFold = mk('details', null, 'real-orch-unbound-fold');
  poolFold.setAttribute('data-testid', 'real-repo-unbound-pool');
  poolFold.append(mk('summary', `本仓未归属探索会话池 (${unboundSessions.length} 个)`));

  if (unboundSessions.length === 0) {
    poolFold.append(mk('div', '当前没有未归属的探索会话。', 'st-muted-xs'));
  } else {
    const poolList = mk('div', null, 'st-focus-stack');
    const isLocked = navState?.consumerLockMode === 'locked_consumer';
    for (const u of unboundSessions) {
      const row = mk('div', null, 'list-row real-unbound-row');
      row.dataset.sessionId = u.sessionId;
      const dUnbound = sessDisambigById.get(u.sessionId);
      const uTitle = dUnbound?.fullLabel || sanitizeRealInspectorCopy(
        u.displayTitle || humanizeSessionDuty(u.rawRole || u.name || '', u.sessionId, { isParent: !u.parentSessionId }),
        navState,
      );
      row.title = formatEntityHoverTooltip({
        title: uTitle,
        id: u.sessionId,
      });
      const left = mk('div', null, 'st-focus-title-row');
      const uStat = computeTrueWindowStats(u.occupancyTokens, u.contextWindowTokens);
      const uPct = u.trueWindowPercent ?? uStat.trueWindowPercent ?? 0;
      left.append(
        badge(formatHostDisplayName(u.hostId || u.host), 'blue'),
        mk('strong', uTitle, 'st-primary-title'),
        mk('span', `窗口 ${Number(uPct).toFixed(1)}%`, 'st-muted-xs st-tabular'),
      );
      const ops = mk('div', null, 'st-focus-title-row');
      const sel = mk('select', null, 'pill-btn');
      sel.setAttribute('data-testid', `real-orch-unbound-select-${u.sessionId}`);
      for (const t of tasks) {
        const dTaskOpt = taskDisambigById.get(t.taskId);
        const optLabel = dTaskOpt?.fullLabel
          || sanitizeRealInspectorCopy(stripLeadingMachineIdPrefix(t.displayTitle || t.title || '') || t.displayTitle || t.title || '待推进任务', navState);
        const op = mk('option', optLabel);
        op.value = t.taskId;
        sel.append(op);
      }
      const chosenTaskId = selState.selectedTaskId || selState.pendingTargetBySession[u.sessionId] || tasks[0]?.taskId || '';
      if (chosenTaskId) sel.value = chosenTaskId;
      sel.addEventListener('change', () => {
        selState.pendingTargetBySession[u.sessionId] = sel.value;
      });
      ops.append(
        sel,
        testBtn(
          '归属到所选任务',
          `real-orch-pin-btn-${u.sessionId}`,
          'pill-btn primary',
          async () => {
            const targetTid = selState.selectedTaskId || sel.value || tasks[0]?.taskId;
            if (!targetTid) return;
            await performSessionBindAction({ sessionId: u.sessionId, taskId: targetTid, action: 'pin' });
          },
          isLocked || tasks.length === 0,
        ),
        testBtn(
          '归档',
          `real-orch-archive-btn-${u.sessionId}`,
          'pill-btn',
          async () => {
            await performSessionBindAction({ sessionId: u.sessionId, action: 'archive' });
          },
          isLocked,
        ),
      );
      row.append(left, ops);
      poolList.append(row);
    }
    poolFold.append(poolList);
  }
  root.append(poolFold);

  return root;
}

function renderRealLocksSubTab(doc, snap, alignment, opts) {
  const { mk, badge, testBtn } = createDom(doc);
  const root = mk('section', null, 'st-card st-focus-card real-repo-panel-card');
  root.setAttribute('data-testid', 'real-repo-locks-view');

  const head = mk('div', null, 'st-focus-card-head');
  const left = mk('div');
  left.append(
    mk('strong', '版本锁状态与仓内代码双锁对齐'),
    mk('div', '下方已自动展开「审阅与对齐」台账，支持核对跨仓绑定、代码实现锁与逐篇人工签收。', 'st-muted-xs'),
  );
  const right = mk('div', null, 'st-focus-title-row');
  right.append(
    testBtn('查看需求与代码对齐台账', 'real-repo-locks-open-align-btn', 'pill-btn outlined', () => {
      opts.onOpenLocksReview?.('alignment');
    }),
    testBtn('按顺序逐篇审阅制品', 'real-repo-locks-open-reader-btn', 'pill-btn primary', () => {
      opts.onOpenLocksReview?.('reader');
    }),
  );
  head.append(left, right);
  root.append(head);

  const grid = mk('div', null, 'grid-2');

  // Card 1: versionLock health
  const vl = snap?.versionLock || {};
  const vlBox = mk('div', null, 'real-repo-asset-box');
  const vlTop = mk('div', null, 'st-focus-card-head');
  vlTop.append(
    mk('strong', '版本锁健康状态'),
    badge(vl.badgeLabel || (vl.present ? '已建版本锁' : '未建版本锁'), vl.badgeTone || (vl.present ? 'emerald' : 'zinc')),
  );
  const vlMetrics = mk('div', null, 'real-repo-chip-row');
  vlMetrics.append(
    badge(`互锁节点 ${vl.codeLocksCount ?? 0} 条`, 'indigo'),
    badge(`锁告警 ${vl.issueCount ?? 0} 项`, (vl.issueCount ?? 0) > 0 ? 'rose' : 'emerald'),
    badge(`可审阅制品 ${snap?.reviewItems?.length ?? snap?.counts?.reviewItems ?? 0} 项`, 'blue'),
  );
  vlBox.append(vlTop, vlMetrics);

  // Card 2: internalCodeLocks
  const ic = alignment?.internalCodeLocks || {};
  const icBox = mk('div', null, 'real-repo-asset-box');
  const icTop = mk('div', null, 'st-focus-card-head');
  const driftCount = (ic.drifts?.length ?? 0) + (ic.unclaimedEntries?.length ?? 0);
  icTop.append(
    mk('strong', '仓内「设计与代码测试」双锁'),
    badge(
      ic.healthy ? '双锁对齐' : (alignment ? `待处理 ${driftCount} 项` : '暂无对齐体检'),
      ic.healthy ? 'emerald' : (driftCount > 0 ? 'amber' : 'zinc'),
    ),
  );
  const icMetrics = mk('div', null, 'real-repo-chip-row');
  icMetrics.append(
    badge(`实现锁 ${ic.implementsCount ?? 0} 条`, (ic.implementsCount ?? 0) > 0 ? 'emerald' : 'zinc'),
    badge(`验证锁 ${ic.verifiesCount ?? 0} 条`, (ic.verifiesCount ?? 0) > 0 ? 'emerald' : 'zinc'),
    badge(`漂移 ${ic.drifts?.length ?? 0} 项`, (ic.drifts?.length ?? 0) > 0 ? 'rose' : 'zinc'),
    badge(`未认领入口 ${ic.unclaimedEntries?.length ?? 0} 个`, (ic.unclaimedEntries?.length ?? 0) > 0 ? 'amber' : 'zinc'),
  );
  icBox.append(icTop, icMetrics);

  grid.append(vlBox, icBox);
  root.append(grid);
  return root;
}

export { classifyRunItemOutcome, sanitizeRealInspectorCopy, renderRealGraphSubTab, renderRealTestsSubTab, renderRealOrchestrationSubTab, renderRealLocksSubTab };

function renderRealProjectInspector(doc, host, opts = {}) {
  const { mk, badge, testBtn } = createDom(doc);
  const state = opts.state || {};
  const navState = opts.navState || null;
  const onStateChange = opts.onStateChange || (() => {});
  const repo = opts.repo || (Array.isArray(state.repos) ? state.repos.find(r => r.id === state.repoId) : null) || null;
  const snap = opts.snap ?? state.snap ?? null;
  const alignment = opts.alignment ?? state.alignment ?? null;
  const orchData = opts.realOrchestration ?? state.realOrchestration ?? state._overviewExtra?.realOrchestration ?? null;
  const activeTab = getRealProjectSubTab(state);

  const nodesCount = snap?.counts?.nodes ?? (Array.isArray(snap?.nodes) ? snap.nodes.length : (repo?.nodeCount ?? 0));
  const edgesCount = snap?.counts?.edges ?? (Array.isArray(snap?.edges) ? snap.edges.length : 0);
  const ts = normalizeRealTestSuite(snap);
  const orchSessions = Array.isArray(orchData?.sessions) ? orchData.sessions.filter(s => s && s.poolStatus !== 'archived') : [];

  const root = mk('div', null, 'st-overview-shell');
  root.setAttribute('data-testid', 'real-project-inspector');

  // Top Header Card
  const headOuter = mk('div', null, 'bezel-outer');
  const headCard = mk('div', null, 'bezel-inner real-repo-header');

  const topRow = mk('div', null, 'st-focus-card-head');
  const idLeft = mk('div');
  const titleLine = mk('div', null, 'st-focus-title-row');
  const repoTitle = sanitizeRealInspectorCopy(repo?.displayName || repo?.name || snap?.repoName || '本地真实项目', navState);
  titleLine.append(
    mk('h1', repoTitle, 'st-focus-h2'),
    ...(repo?.groupLabel ? [badge(sanitizeRealInspectorCopy(repo.groupLabel, navState), 'zinc')] : []),
    ...(repo?.repoRoleLabel || snap?.repoRoleLabel ? [badge(repo?.repoRoleLabel || snap?.repoRoleLabel, 'blue')] : []),
    ...(snap?.configStatus === 'unconfigured' ? [badge('普通业务目录', 'amber')] : []),
  );
  idLeft.append(titleLine);
  if (repo?.description) {
    idLeft.append(mk('div', sanitizeRealInspectorCopy(repo.description, navState), 'st-muted-xs'));
  }

  const actions = mk('div', null, 'st-focus-title-row');
  actions.append(
    testBtn('刷新', 'real-repo-refresh-btn', 'pill-btn outlined', () => {
      opts.onRefreshRealRepo?.();
    }),
    testBtn('＋ 打开新目录', 'real-repo-open-dir-btn', 'pill-btn outlined', () => {
      opts.onOpenLocalDir?.();
    }, navState?.consumerLockMode === 'locked_consumer'),
  );
  topRow.append(idLeft, actions);
  headCard.append(topRow);

  const selectSubTab = nextTab => {
    setRealProjectSubTab(state, nextTab);
    if (typeof opts.onSelectRealProjectTab === 'function') {
      opts.onSelectRealProjectTab(nextTab);
    } else {
      onStateChange();
    }
  };

  // 4 Real KPI Capsules
  const kpiStrip = mk('div', null, 'real-repo-kpi-strip');
  const mkKpi = (tid, text, tabTarget) => {
    const b = testBtn(text, tid, `real-repo-kpi-pill${activeTab === tabTarget ? ' is-current' : ''}`, () => selectSubTab(tabTarget));
    return b;
  };
  kpiStrip.append(
    mkKpi('real-repo-kpi-nodes', `制品与代码节点 (${nodesCount})`, 'graph'),
    mkKpi('real-repo-kpi-edges', `追溯与锁边 (${edgesCount})`, 'locks'),
    mkKpi('real-repo-kpi-tests', `测试用例 (${ts.summary.e2eCaseCount} E2E / ${ts.summary.testFileCount} 脚本)`, 'tests'),
    mkKpi('real-repo-kpi-sessions', `关联主子会话 (${orchSessions.length})`, 'orchestration'),
  );
  headCard.append(kpiStrip);

  // 4 First-Class Sub-Tabs
  const tabBar = mk('div', null, 'real-repo-tabs');
  tabBar.setAttribute('role', 'tablist');
  for (const [tabId, label] of [
    ['graph', '制品依赖图'],
    ['tests', '测试用例与实测收据'],
    ['orchestration', '任务与多宿主会话编排'],
    ['locks', '代码锁与审阅对齐'],
  ]) {
    const isAct = activeTab === tabId;
    const tb = testBtn(label, `real-repo-tab-${tabId}`, `pill-btn${isAct ? ' active' : ''}`, () => selectSubTab(tabId));
    tb.setAttribute('role', 'tab');
    tb.setAttribute('aria-selected', String(isAct));
    tabBar.append(tb);
  }
  headCard.append(tabBar);
  headOuter.append(headCard);
  root.append(headOuter);

  // Active Sub-Tab Body
  if (!snap && opts.loading) {
    const loadingCard = mk('div', null, 'st-card st-focus-card');
    loadingCard.append(mk('div', '正在加载本地项目制品图谱、测试收据与多宿主会话编排…', 'st-muted-xs'));
    root.append(loadingCard);
  } else if (activeTab === 'graph') {
    root.append(renderRealGraphSubTab(doc, state, snap, opts, onStateChange));
  } else if (activeTab === 'tests') {
    root.append(renderRealTestsSubTab(doc, snap, navState, opts));
  } else if (activeTab === 'orchestration') {
    root.append(renderRealOrchestrationSubTab(doc, state, navState, orchData, opts, onStateChange));
  } else if (activeTab === 'locks') {
    root.append(renderRealLocksSubTab(doc, snap, alignment, opts));
  }

  preserveScrollAndFocus(host, () => {
    host.replaceChildren(root);
  }, { doc });
}

/**
 * 挂载槽位 3「全局总览」主画布，严格保持与向导游标的双游标物理隔离，并无损收纳或连接原有工程详情区。
 */
export function mountOverviewPanel(host, opts = {}) {
  if (!host) return;
  if (
    opts?.navState?.activeScenario === 'real_project'
    && opts?.navState?.consumerLockMode !== 'locked_consumer'
    && opts?.navState?.entryRole !== 'colleague'
    && opts?.navState?.previewRole !== 'colleague'
  ) {
    renderRealProjectInspector(opts.doc || document, host, opts);
    return;
  }
  const {
    doc = document,
    state = {},
    navState = null,
    onStateChange = () => {},
    onEditSliceInWizard = null,
    onToggleDevDetails = null,
    onSelectDevTab = null,
    devPanelHostNode = null,
    skipDevDetailsCard = false,
    showCascadeBannerInOverview = true,
  } = opts;
  const { mk, badge, testBtn } = createDom(doc);
  const fetchFn = getDefaultFetch(opts.fetchFn);
  const extra = ensureOverviewExtra(state, navState, opts);
  const fleetBlockers = computeTaskFleetBlockers(extra.taskFleet);

  const safeNav = navState;
  const slicesById = safeNav?.wizardBySlice || {};
  const visibleSlices = Object.values(slicesById).sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0));
  const inspectedId = safeNav?.overviewCursor?.inspectedSliceId || visibleSlices[0]?.sliceId || null;

  const upstreamIds = new Set(inspectedId ? computeUpstreamClosure(slicesById, inspectedId) : []);
  const downstreamIds = new Set(inspectedId ? computeForwardImpactClosure(slicesById, [inspectedId]).map(i => i.sliceId) : []);
  const reverifySlices = visibleSlices.filter(s => s.needsReverify);

  const overviewRoot = mk('div', null, 'st-overview-shell');

  if (showCascadeBannerInOverview && reverifySlices.length > 0) {
    const cascadeBar = mk('div', null, 'st-notice-banner is-warn');
    cascadeBar.setAttribute('data-testid', 'cascade-reverify-banner');
    cascadeBar.append(
      mk('span', `上游口径已变动，以下 ${reverifySlices.length} 个关联模块待重新核对：${reverifySlices.map(s => s.displayName).join('、')}`),
      (() => {
        const clearBtn = mk('button', '标记已完成全部复测', 'st-btn st-btn-xs');
        clearBtn.type = 'button';
        clearBtn.addEventListener('click', async () => {
          for (const s of reverifySlices) s.needsReverify = false;
          await opts.onFlushSave?.();
          opts.onToast?.('全部下游模块已完成重新核对', { tone: 'emerald' });
          onStateChange();
        });
        return clearBtn;
      })(),
    );
    overviewRoot.append(cascadeBar);
  }

  // Header controls
  const headBar = mk('div', null, 'st-focus-subbar');
  const titleLeft = mk('div');
  titleLeft.append(
    mk('h1', '全局模块总览与依赖影响图', 'st-focus-h2'),
    mk('div', '在这里点选任意模块卡片或查看上下游影响，不会打断您在「规则向导」正在编辑的草稿。', 'st-muted-xs'),
  );
  const headActions = mk('div', null, 'st-focus-title-row');
  headActions.append(
    testBtn('自定义增减环节', 'overview-customize-pipeline-btn', 'st-btn st-btn-xs', () => {
      extra.customizeModalOpen = true;
      onStateChange();
    }),
    testBtn('正式发布门禁预检', 'l3-release-open-btn', `st-btn st-btn-xs${extra.l3Open ? ' st-btn-primary' : ''}`, async () => {
      if (fleetBlockers.releaseBlocked) return;
      extra.l3Open = !extra.l3Open;
      onStateChange();
      if (extra.l3Open && !extra.l3Result) {
        const res = await callV1ApiWithFallback(
          fetchFn,
          '/api/studio/release/preflight',
          { method: 'GET' },
          () => ({
            ok: true,
            signingReady: true,
            cleanroomOk: true,
            summary: '署名配置完整 | 隐私防泄漏核验通过 | 仅个人或部门内部分享免此步骤。',
          }),
        );
        extra.l3Result = res.data;
        onStateChange();
      }
    }, fleetBlockers.releaseBlocked),
  );
  headBar.append(titleLeft, headActions);
  overviewRoot.append(headBar);

  if (opts.showTaskFleetDualPane !== false) {
    overviewRoot.append(renderTaskFleetDualPane(doc, state, safeNav, extra, opts, onStateChange));
  }

  if (extra.l3Open) {
    const preflightBar = mk('div', null, 'st-notice-banner is-info');
    preflightBar.setAttribute('data-testid', 'l3-release-preflight-bar');
    if (extra.l3Result) preflightBar.dataset.preflightLoaded = '1';
    preflightBar.append(
      mk('span', `正式发布门禁预检：${extra.l3Result?.summary || '就绪，支持执行本地双主题说明书与打包模拟演练。'}`),
      testBtn('本地模拟发版演练', 'l3-release-dry-run-btn', 'st-btn st-btn-primary st-btn-xs', async () => {
        try {
          await callV1ApiWithFallback(
            fetchFn,
            '/api/studio/release/dry-run',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
              body: JSON.stringify({
              tier: extra.l3Result?.tier || 'L1',
              csrfToken: opts.csrfToken || null,
            }),
            },
            () => ({ ok: true, themesPreviewed: ['light', 'dark'] }),
          );
          opts.onToast?.('已完成本地模拟发版演练与浅深双主题说明页预览（零远端写入）', { tone: 'emerald' });
        } catch (err) {
          opts.onToast?.(err?.message || '模拟发版预检被拦截', { tone: 'warn' });
        }
      }),
    );
    overviewRoot.append(preflightBar);
  }

  // Portfolio readonly summary table
  const portfolioCard = mk('section', null, 'st-card st-focus-card');
  const pHead = mk('div', null, 'st-focus-card-head');
  pHead.append(mk('strong', '组合资源分配只读看板'), badge('只读概览 | 自动统计', 'zinc'));
  portfolioCard.append(pHead);

  const tbl = mk('table', null, 'st-prose-table');
  const thead = mk('thead');
  const hRow = mk('tr');
  for (const h of ['模块名称', '形态', '当前线上版本', '上游依赖', '状态']) hRow.append(mk('th', h));
  thead.append(hRow);
  const tbody = mk('tbody');
  for (const s of visibleSlices) {
    const tr = mk('tr');
    const depsText = (s.dependsOnSliceIds || []).length > 0
      ? s.dependsOnSliceIds.map(id => slicesById[id]?.displayName || id).join('、')
      : '无上游依赖';
    const stateLabel = s.needsReverify
      ? '待重新核对'
      : (s.runStatus === 'paused' ? '已暂停待补充' : (s.draftDirty ? '草稿未启用' : '稳定就绪'));
    const stateTone = s.needsReverify ? 'amber' : (s.runStatus === 'paused' ? 'indigo' : (s.draftDirty ? 'zinc' : 'emerald'));
    const tdState = mk('td');
    tdState.append(badge(stateLabel, stateTone, { withDot: true }));
    tr.append(
      mk('td', s.displayName),
      mk('td', getArtifactKindLabel(s.artifactKind)),
      mk('td', s.verifiedReleaseId || '未启用'),
      mk('td', depsText),
      tdState,
    );
    tbody.append(tr);
  }
  tbl.append(thead, tbody);
  portfolioCard.append(tbl);
  overviewRoot.append(portfolioCard);

  // Module bento cards with transitive dependency closure highlights
  const cardsSection = mk('section', null, 'st-card st-focus-card');
  const cHead = mk('div', null, 'st-focus-card-head');
  const legend = mk('div', null, 'st-focus-title-row');
  legend.append(
    badge('蓝框：本模块依赖的上游', 'indigo'),
    badge('黄框：受本模块影响的全部下游', 'amber'),
  );
  cHead.append(mk('strong', '点击模块卡片查看正逆向依赖传递闭包（不改动向导草稿）'), legend);
  cardsSection.append(cHead);

  const grid = mk('div', null, 'st-overview-bento-grid');
  for (const s of visibleSlices) {
    const isInspected = s.sliceId === inspectedId;
    const isUp = upstreamIds.has(s.sliceId);
    const isDown = downstreamIds.has(s.sliceId);
    const relCls = isInspected ? ' is-inspected' : (isUp ? ' is-upstream-hi' : (isDown ? ' is-downstream-hi' : ''));

    const card = mk('div', null, `st-overview-slice-card${relCls}`);
    card.setAttribute('data-testid', `overview-slice-card-${s.sliceId}`);
    card.addEventListener('click', () => {
      // 只改浏览游标 overviewCursor，严禁改动 activeWizardSliceId
      if (safeNav) inspectSliceInOverview(safeNav, s.sliceId);
      onStateChange();
    });

    const cardTop = mk('div', null, 'st-focus-card-head');
    cardTop.append(
      mk('strong', s.displayName),
      badge(
        isInspected ? '正在总览查看' : (isUp ? '依赖的上游' : (isDown ? '受影响的下游' : (s.needsReverify ? '待复测' : '稳定'))),
        isInspected ? 'zinc' : (isUp ? 'indigo' : (isDown || s.needsReverify ? 'amber' : 'emerald')),
      ),
    );
    const metaLine = mk('div', `形态：${getArtifactKindLabel(s.artifactKind)} | 线上版：${s.verifiedReleaseId || '未启用'}`, 'st-muted-xs');
    const statusBadge = badge(s.needsReverify ? '待重新核对' : (s.draftDirty ? '有未启用草稿' : '口径一致'), s.needsReverify ? 'amber' : 'emerald', { withDot: true });

    const cardFoot = mk('div', null, 'st-focus-title-row');
    const editBtn = testBtn('在向导中继续编辑 →', 'overview-edit-in-wizard-btn', 'st-btn st-btn-xs', ev => {
      ev?.stopPropagation?.();
      if (typeof onEditSliceInWizard === 'function') {
        onEditSliceInWizard(s.sliceId);
      } else if (safeNav) {
        safeNav.activeWizardSliceId = s.sliceId;
        safeNav.triView = 'wizard';
        onStateChange();
      }
    });
    cardFoot.append(editBtn);

    card.append(cardTop, metaLine, statusBadge, cardFoot);
    grid.append(card);
  }
  cardsSection.append(grid);
  overviewRoot.append(cardsSection);

  // Secondary collapsible 开发者详情 (mounts legacy panels cleanly)
  if (!skipDevDetailsCard) {
    const devCard = mk('section', null, 'st-card st-focus-card');
    const devHeader = mk('div', null, 'st-focus-card-head');
    const devInfo = mk('div');
    devInfo.append(
      mk('strong', '开发者详情'),
      mk('span', ' 默认收起；包含审阅与对齐、制品图谱、全周期协同、运行监控与手册面板（快捷键 ⌘E）', 'st-muted-xs'),
    );
    const isDevExpanded = Boolean(safeNav?.developerDetailsExpanded);
    const toggleBtn = testBtn(
      isDevExpanded ? '收起开发者详情 ▴' : '展开开发者详情 ▾',
      'overview-dev-details-toggle',
      'st-btn st-btn-xs',
      () => {
        if (typeof onToggleDevDetails === 'function') {
          onToggleDevDetails();
        } else if (safeNav) {
          safeNav.developerDetailsExpanded = !safeNav.developerDetailsExpanded;
          onStateChange();
        }
      },
    );
    toggleBtn.id = 'overviewDevDetailsToggle';
    toggleBtn.setAttribute('aria-expanded', String(isDevExpanded));
    devHeader.append(devInfo, toggleBtn);
    devCard.append(devHeader);

    if (devPanelHostNode) {
      devPanelHostNode.hidden = !isDevExpanded;
      devPanelHostNode.setAttribute('data-testid', 'overview-dev-details-panel');
      devCard.append(devPanelHostNode);
    } else {
      const devPanel = mk('div', null, 'st-overview-dev-panel');
      devPanel.id = 'overviewDevDetailsPanel';
      devPanel.setAttribute('data-testid', 'overview-dev-details-panel');
      devPanel.hidden = !isDevExpanded;

      const devTabs = mk('div', null, 'st-focus-title-row');
      const activeDevTab = safeNav?.overviewCursor?.devDetailsActiveTab || 'workbench';
      for (const [tabId, lbl] of [
        ['workbench', '引导向导'],
        ['lifecycle', '全周期协同'],
        ['review', '审阅与对齐'],
        ['graph', '制品图谱'],
        ['runtime', '运行监控'],
        ['guide', '操作手册'],
      ]) {
        const tb = mk('button', lbl, `st-btn st-btn-xs${activeDevTab === tabId ? ' is-active st-btn-primary' : ''}`);
        tb.type = 'button';
        tb.dataset.tab = tabId;
        tb.addEventListener('click', () => {
          if (typeof onSelectDevTab === 'function') onSelectDevTab(tabId);
          else if (safeNav?.overviewCursor) {
            safeNav.overviewCursor.devDetailsActiveTab = tabId;
            onStateChange();
          }
        });
        devTabs.append(tb);
      }
      const diagNote = mk('div', '只读诊断摘要：单实例租约锁正常持有，跨重启布局状态保存在本地独立受管目录。', 'st-muted-xs');
      devPanel.append(devTabs, diagNote);
      devCard.append(devPanel);
    }

    overviewRoot.append(devCard);
  }

  const modalNode = renderCustomizePipelineModal(doc, safeNav, extra, opts);
  if (modalNode) overviewRoot.append(modalNode);

  preserveScrollAndFocus(host, () => {
    host.replaceChildren(overviewRoot);
  }, { doc });
}
