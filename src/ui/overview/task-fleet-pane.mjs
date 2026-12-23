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

import { t } from '../../i18n.mjs';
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
    mk('strong', t('orchestration.task_child_session_hub')),
    badge(
      blockers.releaseBlocked
        ? t('orchestration.blocked_502_blockers_error502count_watermark_blockers_highwatermarkcount_in_progress_batch_blockers_runningchildrencount', { error502_count: blockers.error502Count, high_watermark_count: blockers.highWatermarkCount, running_children_count: blockers.runningChildrenCount })
        : t('orchestration.batch_validate_ready'),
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
    anyErrorSess ? t('orchestration.x_502_batch_retry') : t('orchestration.none_502_failed_batch'),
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
      opts.onToast?.(t('orchestration.completed_502_failed_batch_failed'), { tone: 'emerald' });
      onStateChange();
    },
    !anyErrorSess,
  );

  const tierSelect = mk('select', null, 'pill-btn');
  tierSelect.setAttribute('data-testid', 'batch-model-tier-select');
  for (const [val, lbl] of [['flash_lite', t('orchestration.tier')], ['flash', t('orchestration.default')], ['pro', t('orchestration.verify')]]) {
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
    opts.onToast?.(t('orchestration.switched_batch_execute_model_tier_tf_modeltier', { model_tier: tf.modelTier }), { tone: 'emerald' });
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
  overnightLabel.append(overnightCb, mk('span', t('orchestration.x_23_00_07_30_human_gate'), 'st-muted-xs'));

  ctrlBar.append(retry502AllBtn, tierSelect, overnightLabel);
  root.append(ctrlBar);

  const dualPane = mk('div', null, 'fleet-dual-pane');

  // Left: Semantic Task Checklist (M1..M4)
  const taskCol = mk('div', null, 'pane-col');
  taskCol.setAttribute('data-testid', 'task-tree-panel');
  taskCol.append(mk('strong', t('orchestration.milestone_gate_list')));

  const selectedTask = tasks.find(taskItem => taskItem.id === tf.selectedTaskId) || tasks[0];
  const linkedSessions = new Set(selectedTask?.linkedSessionIds || []);

  for (const taskItem of tasks) {
    const isFocus = taskItem.id === tf.selectedTaskId;
    const isGateBlocked = taskItem.gateRequired && blockers.releaseBlocked;
    const nodeCls = `task-node${isFocus ? ' active-focus' : ''}${isGateBlocked ? ' blocked-chain' : ''}`;
    const card = mk('div', null, nodeCls);
    card.setAttribute('data-testid', `task-tree-item-${taskItem.id}`);
    card.addEventListener('click', () => {
      tf.selectedTaskId = taskItem.id;
      if (navState?.taskBoardCursor) navState.taskBoardCursor.selectedTaskId = taskItem.id;
      onStateChange();
    });

    const row = mk('div', null, 'st-focus-card-head');
    row.append(
      mk('strong', taskItem.title),
      badge(
        taskItem.status === 'done'
          ? t('orchestration.acceptance')
          : (isGateBlocked ? t('orchestration.batch_done_502') : (taskItem.gateReleased ? t('orchestration.release_gate') : t('orchestration.release_gate_ui_4813'))),
        taskItem.status === 'done' || taskItem.gateReleased ? 'emerald' : (isGateBlocked ? 'rose' : 'indigo'),
      ),
    );
    card.append(row);

    if (taskItem.gateRequired) {
      const gateRow = mk('div', null, 'st-focus-title-row');
      const gateBtn = testBtn(
        taskItem.gateReleased ? t('orchestration.gate_release_gate_ui_4814') : (isGateBlocked ? t('orchestration.release_gate_gate_blocked_intercept') : t('orchestration.release_gate_gate')),
        `task-gate-release-${taskItem.id}`,
        'pill-btn primary',
        ev => {
          ev?.stopPropagation?.();
          if (isGateBlocked) return;
          taskItem.gateReleased = true;
          taskItem.status = 'done';
          opts.onToast?.(t('orchestration.t_title_release_gate_passed', { title: taskItem.title }), { tone: 'emerald' });
          onStateChange();
        },
        Boolean(isGateBlocked || taskItem.gateReleased),
      );
      gateRow.append(gateBtn);
      card.append(gateRow);
    }
    taskCol.append(card);
  }

  // Right: Session Orchestration Fleet + Unbound Pool
  const sessCol = mk('div', null, 'pane-col');
  sessCol.append(mk('strong', t('orchestration.child_session_topology_watermark')));

  const doneSessions = sessions.filter(s => s.status === 'done');
  const activeOrPendingSessions = sessions.filter(s => s.status !== 'done');

  if (doneSessions.length > 0) {
    const fold = mk('details', null);
    fold.setAttribute('data-testid', 'completed-sessions-fold');
    const summary = mk('summary', t('orchestration.completed_session_donesessions_length_batch_default_space', { length: doneSessions.length }));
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
      r.append(mk('span', ss.name), badge(t('orchestration.completed_wstat_displaypercenttext', { display_percent_text: wStat.displayPercentText }), 'emerald'));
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
          ? t('orchestration.x_2_items_batch')
          : (ss.status === 'error'
            ? t('orchestration.http_502_error')
            : (pctNum > 35 ? t('orchestration.watermark_wstat_displaypercenttext', { display_percent_text: wStat.displayPercentText }) : (ss.status === 'pending' ? t('orchestration.pending_run') : t('orchestration.wstat_displaypercenttext', { display_percent_text: wStat.displayPercentText })))),
        isHandedOff ? 'zinc' : (isDanger ? 'rose' : (ss.status === 'pending' ? 'zinc' : 'indigo')),
      ),
    );
    card.append(head);

    const actionRow = mk('div', null, 'st-focus-title-row');
    if (ss.status === 'error') {
      actionRow.append(
        testBtn(t('orchestration.x_502_batch'), 'card-retry-502-btn', 'pill-btn primary', async ev => {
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
        testBtn(t('orchestration.split_half_redispatch_2_batch'), 'card-split-half-btn', 'pill-btn primary', async ev => {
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
        testBtn(t('orchestration.split_half'), 'undo-split-half-btn', 'pill-btn', ev => {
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
          testBtn(t('orchestration.batch_execute_done'), 'complete-split-children-btn', 'pill-btn primary', ev => {
            ev?.stopPropagation?.();
            for (const ch of ss.childShards) ch.status = 'done';
            ss.status = 'done';
            const nextBlocker = computeTaskFleetBlockers(tf);
            if (!nextBlocker.releaseBlocked) {
              for (const mt of tasks) {
                if (mt.gateRequired) mt.status = 'ready';
              }
            }
            opts.onToast?.(t('orchestration.all_split_half_batch_execute_done_verify_gate_status'), { tone: 'emerald' });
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
          badge(ch.status === 'done' ? t('orchestration.completed_chstat_displaypercenttext', { display_percent_text: chStat.displayPercentText }) : t('orchestration.running_chstat_displaypercenttext', { display_percent_text: chStat.displayPercentText }), ch.status === 'done' ? 'emerald' : 'indigo'),
        );
        chCard.append(chHead);
        sessCol.append(chCard);
      }
    }
  }

  // Unbound session pool
  const poolWrap = mk('div', null, 'st-focus-subpanel');
  poolWrap.setAttribute('data-testid', 'unbound-session-pool');
  poolWrap.append(mk('strong', t('orchestration.session_ui_4828')));
  for (const u of unboundList.filter(x => !x.archived)) {
    const row = mk('div', null, 'list-row');
    row.append(mk('span', u.name));
    const ops = mk('div', null, 'st-focus-title-row');
    if (u.assignedTaskId) {
      ops.append(
        badge(t('orchestration.u_assignedtaskid_touppercase', { to_upper_case: u.assignedTaskId.toUpperCase() }), 'emerald'),
        testBtn(t('orchestration.text_ui_4830'), `undo-unbound-assign-btn-${u.id}`, 'pill-btn', () => {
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
      for (const taskItem of tasks) {
        const op = mk('option', taskItem.title);
        op.value = taskItem.id;
        sel.append(op);
      }
      sel.value = u._pendingTarget || 'm3';
      sel.addEventListener('change', () => { u._pendingTarget = sel.value; });
      ops.append(
        sel,
        testBtn(t('orchestration.confirm'), `unbound-session-assign-btn-${u.id}`, 'pill-btn primary', async () => {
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
        testBtn(t('orchestration.archive_ui_4832'), `unbound-session-archive-btn-${u.id}`, 'pill-btn', () => {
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
  const selSess = sessions.find(s => s.id === tf.selectedSessionId) || sessions[0] || { id: 'main', name: t('orchestration.lead_session'), occupancyTokens: 16000, contextWindowTokens: 100000 };
  const selStat = computeTrueWindowStats(selSess.occupancyTokens, selSess.contextWindowTokens);
  const selPct = selStat.trueWindowPercent ?? 0;
  const canSplitSel = selSess.status !== 'handed_off' && selPct > 35;

  const drawer = mk('div', null, 'bezel-outer');
  drawer.setAttribute('data-testid', 'fleet-session-bottom-drawer');
  const drawerInner = mk('div', null, 'bezel-inner st-focus-card-head');
  drawerInner.append(
    mk('span', t('orchestration.current_session_selsess_name_selstat_displaypercenttext_selstat_windowratiobp_bp', { name: selSess.name, display_percent_text: selStat.displayPercentText, window_ratio_bp: selStat.windowRatioBp })),
    testBtn(
      selSess.status === 'handed_off' ? t('orchestration.x_2_items_batch_ui_4835') : (canSplitSel ? t('orchestration.split_half_redispatch_watermark_selpct_2_tofixed_1', { sel_pct: (selPct / 2).toFixed(1) }) : t('orchestration.current_watermark_security_none_split_half')),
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
