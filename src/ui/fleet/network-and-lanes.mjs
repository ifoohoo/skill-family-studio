// @feature STU006
// @feature STU003
// Agent 会话网络图谱、跨会话协作泳道、协作任务卡片与舞台模式切换条

import { t } from '../../i18n.mjs';
import { computeTrueWindowStats, createStatusBadgeNode } from '../tri-shell-state.mjs';
import { renderEntityBrief } from '../tooltips.mjs';
import {
  cleanFleetUiLabel,
  dedupeSummaryAgainstTitle,
  fmtDur,
  fmtTokens,
  hueFor,
  layoutFleetTreeNodes,
  mk,
  svgEl,
} from './shared.mjs';

export function createFleetNetworkCard({
  doc,
  agents,
  selectedAgent,
  sum,
  state,
  onToggleAgent,
}) {
  const netCard = mk(doc, 'section', null, 'st-card st-fleet-net-card');
  const netHead = mk(doc, 'div', null, 'st-graph-toolbar');
  const netTitle = mk(doc, 'div', null, 'st-graph-controls');
  netTitle.append(mk(doc, 'strong', t('orchestration.agent_session_network')));
  const netSub = mk(doc, 'span', t('orchestration.agents_length_items_session_context_fmttokens_sum_totaltokens_0_node_linkage', { length: agents.length, fmt_tokens: fmtTokens(sum.totalTokens || 0) }), 'st-muted-xs');
  netHead.append(netTitle, netSub);

  const treeStage = mk(doc, 'div', null, 'st-fleet-tree-stage');
  const treeLayout = layoutFleetTreeNodes(agents);
  const treeCanvas = mk(doc, 'div', null, 'st-fleet-tree-canvas');
  treeCanvas.style.width = `${treeLayout.totalW}px`;
  treeCanvas.style.height = `${treeLayout.totalH}px`;

  const treeSvg = svgEl(doc, 'svg', {
    class: 'st-fleet-tree-svg',
    viewBox: `0 0 ${treeLayout.totalW} ${treeLayout.totalH}`,
    width: treeLayout.totalW,
    height: treeLayout.totalH,
  });

  const relatedSet = new Set();
  if (selectedAgent) {
    relatedSet.add(selectedAgent.id);
    if (selectedAgent.parentId) relatedSet.add(selectedAgent.parentId);
    for (const a of agents) if (a.parentId === selectedAgent.id) relatedSet.add(a.id);
  }

  for (const ag of agents) {
    if (!ag.parentId) continue;
    const pPos = treeLayout.pos.get(ag.parentId);
    const cPos = treeLayout.pos.get(ag.id);
    if (!pPos || !cPos) continue;
    const x1 = pPos.x + pPos.w / 2;
    const y1 = pPos.y + pPos.h;
    const x2 = cPos.x + cPos.w / 2;
    const y2 = cPos.y;
    const ky = Math.min(72, Math.max(20, (y2 - y1) * 0.48));
    const isHi = selectedAgent && (ag.id === selectedAgent.id || ag.parentId === selectedAgent.id);
    const path = svgEl(doc, 'path', {
      d: `M ${x1} ${y1} C ${x1} ${y1 + ky}, ${x2} ${y2 - ky}, ${x2} ${y2}`,
      class: `st-fleet-conn${isHi ? ' is-hi' : ''}`,
      'data-from': ag.parentId,
      'data-to': ag.id,
      stroke: hueFor(ag.hueIndex),
    });
    treeSvg.append(path);
  }
  treeCanvas.append(treeSvg);

  for (const ag of agents) {
    const p = treeLayout.pos.get(ag.id);
    const hue = hueFor(ag.hueIndex);
    const isSel = selectedAgent?.id === ag.id;
    const isDim = selectedAgent && !relatedSet.has(ag.id);
    const card = mk(doc, 'button', null, `st-fleet-node-card${isSel ? ' is-selected' : ''}${isDim ? ' is-dim' : ''}`);
    card.type = 'button';
    card.dataset.agentId = ag.id;
    card.style.left = `${p.x}px`;
    card.style.top = `${p.y}px`;
    card.style.width = `${p.w}px`;
    card.style.height = `${p.h}px`;
    card.style.setProperty('--st-fleet-hue', hue);

    const r1 = mk(doc, 'div', null, 'st-fleet-node-top');
    const av = mk(doc, 'span', ag.roleShort || t('orchestration.fleet.avatar_fallback'), 'st-fleet-avatar');
    av.style.setProperty('--st-fleet-hue', hue);
    const dot = mk(doc, 'span', null, `st-fleet-dot st-fleet-dot-${ag.status || 'completed'}`);
    const titleEl = mk(doc, 'span', cleanFleetUiLabel(ag.name) || ag.id, 'st-fleet-node-name');
    r1.append(av, dot, titleEl);

    const winStats = computeTrueWindowStats(
      ag.tokens?.occupancy ?? ag.occupancyTokens,
      ag.tokens?.contextWindow ?? ag.contextWindowTokens,
    );
    const pctNum = winStats.known
      ? winStats.trueWindowPercent
      : (Number.isFinite(ag.loadPercent) ? Number(ag.loadPercent) : null);
    const pctLabel = winStats.known
      ? winStats.displayPercentText
      : (pctNum !== null ? `${pctNum}%` : t('orchestration.text_ui_3759'));

    const r2 = mk(doc, 'div', `${fmtTokens(ag.tokens?.total || 0)} Token | ${ag.model || ''}`, 'st-fleet-node-meta st-tabular');
    const barWrap = mk(doc, 'div', null, 'st-fleet-load-bar');
    const barFill = mk(doc, 'div', null, 'st-fleet-load-fill');
    barFill.style.width = `${Math.min(100, Math.max(4, pctNum ?? 8))}%`;
    barFill.style.background = hue;
    barWrap.append(barFill);

    const r3 = mk(doc, 'div', null, 'st-fleet-node-foot st-tabular');
    r3.append(mk(doc, 'span', t('orchestration.fleet.node_foot', { duration: fmtDur(ag.durationMs), steps: ag.steps || 0 })), mk(doc, 'span', pctLabel));

    card.append(r1, r2, barWrap, r3);
    card.addEventListener('click', () => {
      state.rtFleetSelectedAgent = state.rtFleetSelectedAgent === ag.id ? null : ag.id;
      onToggleAgent();
    });
    treeCanvas.append(card);
  }
  treeStage.append(treeCanvas);
  netCard.append(netHead, treeStage);
  return netCard;
}

export function createFleetRightStack({
  doc,
  agents,
  agentMap,
  selectedAgent,
  allEvents,
  scopedEvents,
  delegations,
  scopedDelegations,
  state,
  onToggleAgent,
  onSelectEvent,
}) {
  const rightStack = mk(doc, 'div', null, 'st-fleet-right-stack');

  // 2A. 跨会话协作泳道（局部重绘，搜索框绝不失焦）
  const laneCard = mk(doc, 'section', null, 'st-card st-fleet-lane-card');
  const laneHead = mk(doc, 'div', null, 'st-graph-toolbar');
  const laneLeftTitle = mk(doc, 'div', null, 'st-graph-controls');
  laneLeftTitle.append(mk(doc, 'strong', t('orchestration.session_collab_lane')), mk(doc, 'span', t('orchestration.allevents_length_items_delegations_length_items', { length: allEvents.length, length_2: delegations.length }), 'st-muted-xs'));
  const laneTools = mk(doc, 'div', null, 'st-graph-controls');
  const laneSearch = mk(doc, 'input', null, 'st-input');
  laneSearch.type = 'search';
  laneSearch.style.width = '160px';
  laneSearch.placeholder = t('orchestration.search_session');
  laneSearch.value = state.rtFleetAgentQuery || '';
  const earliestBtn = mk(doc, 'button', t('orchestration.text_ui_3763'), 'st-btn');
  earliestBtn.type = 'button';
  const latestBtn = mk(doc, 'button', t('orchestration.latest'), 'st-btn');
  latestBtn.type = 'button';
  laneTools.append(laneSearch, earliestBtn, latestBtn);
  laneHead.append(laneLeftTitle, laneTools);

  const laneBody = mk(doc, 'div', null, 'st-fleet-waterfall');
  const laneLabelsCol = mk(doc, 'div', null, 'st-fleet-lane-labels');
  const laneScroller = mk(doc, 'div', null, 'st-fleet-lane-scroller');
  laneScroller.addEventListener('scroll', () => {
    laneLabelsCol.style.transform = `translateY(${-laneScroller.scrollTop}px)`;
  });
  earliestBtn.addEventListener('click', () => { laneScroller.scrollLeft = 0; });
  latestBtn.addEventListener('click', () => { laneScroller.scrollLeft = laneScroller.scrollWidth; });

  const paintLanes = () => {
    const prevLeft = laneScroller.scrollLeft;
    const prevTop = laneScroller.scrollTop;
    laneLabelsCol.replaceChildren();
    laneScroller.replaceChildren();
    const laneQuery = (state.rtFleetAgentQuery || '').trim().toLowerCase();
    const visibleAgents = agents.filter(a => !laneQuery || `${a.name} ${a.model} ${a.duty}`.toLowerCase().includes(laneQuery));
    const laneIdxMap = new Map(visibleAgents.map((a, idx) => [a.id, idx]));
    const shownEvents = scopedEvents.filter(e => laneIdxMap.has(e.from) || laneIdxMap.has(e.to));

    const laneH = 54;
    const pitch = 38;
    const trackPad = 26;
    const trackW = Math.max(360, trackPad * 2 + Math.max(1, shownEvents.length) * pitch);
    const trackH = Math.max(laneH, visibleAgents.length * laneH);

    visibleAgents.forEach(ag => {
      const hue = hueFor(ag.hueIndex);
      const isSel = selectedAgent?.id === ag.id;
      const rowBtn = mk(doc, 'button', null, `st-fleet-lane-label${isSel ? ' is-selected' : ''}`);
      rowBtn.type = 'button';
      rowBtn.style.height = `${laneH}px`;
      const av = mk(doc, 'span', ag.roleShort || t('orchestration.fleet.avatar_fallback'), 'st-fleet-avatar st-fleet-avatar-sm');
      av.style.setProperty('--st-fleet-hue', hue);
      const info = mk(doc, 'div', null, 'st-fleet-lane-copy');
      info.append(
        mk(doc, 'div', cleanFleetUiLabel(ag.name) || ag.id, 'st-fleet-lane-name'),
        mk(doc, 'div', t('orchestration.fleet.lane_meta', { tokens: fmtTokens(ag.tokens?.total || 0), steps: ag.steps || 0 }), 'st-fleet-lane-meta st-tabular'),
      );
      rowBtn.append(av, info);
      rowBtn.addEventListener('click', () => {
        state.rtFleetSelectedAgent = state.rtFleetSelectedAgent === ag.id ? null : ag.id;
        onToggleAgent();
      });
      laneLabelsCol.append(rowBtn);
    });

    const laneCanvas = mk(doc, 'div', null, 'st-fleet-lane-canvas');
    laneCanvas.style.width = `${trackW}px`;
    laneCanvas.style.height = `${trackH}px`;
    const laneSvg = svgEl(doc, 'svg', {
      class: 'st-fleet-lane-svg',
      viewBox: `0 0 ${trackW} ${trackH}`,
      width: trackW,
      height: trackH,
    });
    for (let li = 0; li < visibleAgents.length; li += 1) {
      const cy = li * laneH + laneH / 2;
      laneSvg.append(svgEl(doc, 'line', { x1: 0, y1: cy, x2: trackW, y2: cy, class: 'st-fleet-lane-baseline' }));
    }
    if (visibleAgents.length === 0) {
      const emptyLaneBox = mk(doc, 'div', null, 'st-empty-actions');
      emptyLaneBox.style.padding = '12px';
      const clearLaneBtn = mk(doc, 'button', t('orchestration.clear_items'), 'st-btn');
      clearLaneBtn.type = 'button';
      clearLaneBtn.addEventListener('click', () => {
        state.rtFleetAgentQuery = '';
        laneSearch.value = '';
        paintLanes();
      });
      emptyLaneBox.append(mk(doc, 'span', t('orchestration.current_search_items_none_session'), 'st-muted-xs'), clearLaneBtn);
      laneScroller.append(emptyLaneBox);
      return;
    }
    const activeEvent = allEvents.find(e => e.id === state.rtFleetSelectedEventId) || shownEvents[0] || allEvents[0] || null;
    shownEvents.forEach((ev, idx) => {
      const cx = trackPad + idx * pitch;
      const fromIdx = laneIdxMap.get(ev.from);
      const toIdx = laneIdxMap.get(ev.to);
      const evColor = ev.kind === 'delegation' ? '#4f46e5' : (ev.kind === 'report' ? '#059669' : '#0284c7');
      if (fromIdx !== undefined && toIdx !== undefined && fromIdx !== toIdx) {
        const y1 = fromIdx * laneH + laneH / 2;
        const y2 = toIdx * laneH + laneH / 2;
        laneSvg.append(
          svgEl(doc, 'circle', { cx, cy: y1, r: 4, fill: evColor }),
          svgEl(doc, 'line', {
            x1: cx, y1, x2: cx, y2,
            stroke: evColor,
            'stroke-width': activeEvent?.id === ev.id ? 3 : 2,
            'stroke-opacity': activeEvent?.id === ev.id ? 1 : 0.72,
          }),
        );
      }
      const targetIdx = toIdx !== undefined ? toIdx : (fromIdx ?? 0);
      const cy = targetIdx * laneH + laneH / 2;
      const dotBtn = mk(doc, 'button', ev.kind === 'delegation' ? '+' : (ev.kind === 'report' ? '✓' : '•'), `st-fleet-ev-dot${activeEvent?.id === ev.id ? ' is-selected' : ''}`);
      dotBtn.type = 'button';
      dotBtn.title = `${ev.kindLabel}：${ev.summary || ''}`;
      dotBtn.style.left = `${cx}px`;
      dotBtn.style.top = `${cy}px`;
      dotBtn.style.borderColor = evColor;
      dotBtn.style.color = evColor;
      dotBtn.addEventListener('click', () => {
        state.rtFleetSelectedEventId = ev.id;
        paintLanes();
        onSelectEvent();
      });
      laneCanvas.append(dotBtn);
    });
    laneCanvas.prepend(laneSvg);
    laneScroller.append(laneCanvas);
    laneScroller.scrollLeft = prevLeft;
    laneScroller.scrollTop = prevTop;
  };
  laneSearch.addEventListener('input', () => { state.rtFleetAgentQuery = laneSearch.value; paintLanes(); });
  paintLanes();

  laneBody.append(laneLabelsCol, laneScroller);
  laneCard.append(laneHead, laneBody);

  // 2B. 协作任务（委派工作项卡片，局部重绘状态过滤）
  const workCard = mk(doc, 'section', null, 'st-card st-fleet-work-card');
  const workHead = mk(doc, 'div', null, 'st-graph-toolbar');
  workHead.append(mk(doc, 'strong', t('orchestration.collab_task')), mk(doc, 'span', t('orchestration.scopeddelegations_length_delegations_length_items', { length: scopedDelegations.length, length_2: delegations.length }), 'st-muted-xs'));

  const workFilters = mk(doc, 'div', null, 'st-graph-controls');
  workFilters.style.padding = '8px 12px 4px';
  const phaseCounts = {
    all: scopedDelegations.length,
    in_progress: scopedDelegations.filter(d => d.status === 'in_progress').length,
    pending: scopedDelegations.filter(d => d.status === 'pending').length,
    completed: scopedDelegations.filter(d => d.status === 'completed').length,
  };
  const workList = mk(doc, 'div', null, 'st-fleet-work-list');
  const paintWorkList = () => {
    workFilters.querySelectorAll('.st-btn').forEach(btn => {
      btn.classList.toggle('is-active', btn.dataset.phase === (state.rtFleetTaskPhase || 'all'));
    });
    workList.replaceChildren();
    const filteredDelegations = scopedDelegations.filter(d => (state.rtFleetTaskPhase || 'all') === 'all' || d.status === state.rtFleetTaskPhase);
    if (!filteredDelegations.length) {
      workList.append(mk(doc, 'p', t('orchestration.current_items_none_items'), 'st-muted-xs'));
      return;
    }
    for (const d of filteredDelegations) {
      const toAg = agentMap.get(d.to);
      const hue = hueFor(toAg?.hueIndex ?? 1);
      const itemBox = mk(doc, 'div', null, 'st-fleet-work-item');
      itemBox.style.setProperty('--st-fleet-hue', hue);
      const top = mk(doc, 'div', null, 'st-repo-opt-head');
      const leftT = mk(doc, 'div', null, 'st-graph-controls');
      const av = mk(doc, 'span', toAg?.roleShort || t('orchestration.fleet.avatar_fallback'), 'st-fleet-avatar st-fleet-avatar-sm');
      av.style.setProperty('--st-fleet-hue', hue);
      const workTitle = cleanFleetUiLabel(d.label) || t('orchestration.unnamed_task');
      const workDistinctSum = dedupeSummaryAgainstTitle(d.prompt || '', workTitle);
      const briefNode = renderEntityBrief(doc, {
        title: workTitle,
        summary: workDistinctSum,
        code: d.mode === 'reviewer' ? t('orchestration.readonly_review') : t('orchestration.child_session'),
        typeLabel: toAg?.name ? t('orchestration.cleanfleetuilabel_toag_name', { clean_fleet_ui_label: cleanFleetUiLabel(toAg.name) }) : '',
      }, { compact: true, showPath: false, maxSummaryChars: 92 });
      leftT.append(av, briefNode);
      const stBadge = createStatusBadgeNode(
        doc,
        d.status === 'in_progress' ? t('orchestration.running') : (d.status === 'completed' ? t('orchestration.completed') : t('orchestration.pending')),
        d.status === 'in_progress' ? 'indigo' : (d.status === 'completed' ? 'emerald' : 'zinc'),
        { withDot: true },
      );
      top.append(leftT, stBadge);
      itemBox.append(top);
      itemBox.addEventListener('click', () => {
        const hitEv = allEvents.find(e => e.kind === 'delegation' && e.to === d.to && e.from === d.from);
        if (hitEv) {
          state.rtFleetSelectedEventId = hitEv.id;
          paintLanes();
          onSelectEvent();
        }
      });
      workList.append(itemBox);
    }
  };
  for (const [pk, pl] of [['all', t('orchestration.all')], ['in_progress', t('orchestration.running')], ['pending', t('orchestration.pending')], ['completed', t('orchestration.completed')]]) {
    const b = mk(doc, 'button', `${pl} ${phaseCounts[pk]}`, `st-btn${(state.rtFleetTaskPhase || 'all') === pk ? ' is-active' : ''}`);
    b.type = 'button';
    b.dataset.phase = pk;
    b.addEventListener('click', () => { state.rtFleetTaskPhase = pk; paintWorkList(); });
    workFilters.append(b);
  }
  paintWorkList();
  workCard.append(workHead, workFilters, workList);

  rightStack.append(laneCard, workCard);
  return { rightStack, laneCard, workCard, paintLanes };
}

export function createFleetStageBar({
  doc,
  state,
  agents,
  allEvents,
  scopedDelegations,
  mainGrid,
  netCard,
  rightStack,
  laneCard,
  workCard,
}) {
  const defaultStageMode = (typeof window !== 'undefined' && window.innerWidth >= 1960) ? 'split' : 'net';
  const stageBar = mk(doc, 'div', null, 'st-fleet-stage-bar');
  const stageSwitch = mk(doc, 'div', null, 'st-view-switch');
  const applyStageMode = () => {
    const mode = state.rtFleetStageMode || defaultStageMode;
    stageSwitch.querySelectorAll('button').forEach(btn => {
      btn.classList.toggle('is-active', btn.dataset.stageMode === mode);
    });
    mainGrid.classList.toggle('is-segmented', mode !== 'split');
    netCard.hidden = mode !== 'split' && mode !== 'net';
    rightStack.hidden = mode === 'net';
    laneCard.hidden = mode !== 'split' && mode !== 'lane';
    workCard.hidden = mode !== 'split' && mode !== 'work';
  };
  for (const [mKey, mLbl] of [
    ['net', t('orchestration.session_network_agents_length', { length: agents.length })],
    ['lane', t('orchestration.collab_lane_allevents_length', { length: allEvents.length })],
    ['work', t('orchestration.collab_task_scopeddelegations_length', { length: scopedDelegations.length })],
    ['split', t('orchestration.text_ui_3777')],
  ]) {
    const b = mk(doc, 'button', mLbl, 'st-btn st-btn-xs');
    b.type = 'button';
    b.dataset.stageMode = mKey;
    b.addEventListener('click', () => {
      state.rtFleetStageMode = mKey;
      applyStageMode();
    });
    stageSwitch.append(b);
  }
  stageBar.append(stageSwitch, mk(doc, 'span', t('orchestration.node_lane_task_linkage_event_check'), 'st-muted-xs'));
  applyStageMode();
  return stageBar;
}
