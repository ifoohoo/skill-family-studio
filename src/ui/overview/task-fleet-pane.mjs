// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-014
// @requirement REQ-STUDIO-018
// @feature STU012
// @feature STU017
// @feature STU021
// @scenario S-017
// @scenario S-022
// @scenario S-026
// 业务任务 <-> 子会话双向编排总控台双栏视图

import {
  callV1ApiWithFallback,
  computeTrueWindowStats,
} from '../tri-shell-state.mjs';
import { createDom, getDefaultFetch } from './shared.mjs';
import {
  buildBackendExtraTasks,
  buildBackendSessionsSeed,
  computeTaskFleetBlockers,
} from './task-fleet-state.mjs';

export function renderTaskFleetDualPane(doc, state, navState, extra, opts, onStateChange) {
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
  taskCol.append(mk('strong', '业务里程碑与门禁清单'));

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
  sessCol.append(mk('strong', '主子会话拓扑、真实窗口水位与待归属池'));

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
