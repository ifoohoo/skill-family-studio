// @feature STU006
// @feature STU003
// 多智能体编队主监控视图挂载（左侧编队选择器 + 右侧详情编排）

import { renderEntityBrief } from '../tooltips.mjs';
import {
  cleanFleetUiLabel,
  dedupeSummaryAgainstTitle,
  fmtTimeShort,
  fmtTokens,
  mk,
} from './shared.mjs';
import {
  createFleetNetworkCard,
  createFleetRightStack,
  createFleetStageBar,
} from './network-and-lanes.mjs';
import { createFleetEventInspector } from './inspector.mjs';

export function mountFleetMonitor(host, {
  fleetData,
  state,
  doc = document,
  infoTrigger = null,
  onStateChange = () => {},
  onRefresh = () => {},
  onRunSandbox = () => {},
} = {}) {
  host.replaceChildren();
  const families = fleetData?.families || [];
  if (!families.length) {
    const emptyCard = mk(doc, 'div', null, 'st-card st-guide-section');
    emptyCard.append(
      mk(doc, 'h3', '暂未探测到包含子会话派生记录的多智能体编队', ''),
      mk(doc, 'p', '已只读扫描本机各智能体工作目录。点击下方「运行隔离沙箱演练」，可生成多智能体协作样板并查看拓扑网络、泳道与事件详情。', 'st-muted-xs'),
    );
    emptyCard.firstChild.style.marginTop = '0';
    const tryBtn = mk(doc, 'button', '运行隔离沙箱演练', 'st-btn');
    tryBtn.type = 'button';
    tryBtn.disabled = state.writable === false;
    tryBtn.addEventListener('click', onRunSandbox);
    emptyCard.append(tryBtn);
    host.append(emptyCard);
    return;
  }

  const HOST_ZH = { all: '全部', sandbox: '沙箱演练', antigravity: 'Antigravity', claude: 'Claude', codex: 'Codex', local: '本地快照' };
  const layoutShell = mk(doc, 'div', null, 'st-master-detail');
  const pickerCard = mk(doc, 'aside', null, 'st-card st-md-master st-fleet-picker');
  const detailHost = mk(doc, 'div', null, 'st-md-detail');

  const pickerTop = mk(doc, 'div', null, 'st-repo-opt-head');
  pickerTop.append(mk(doc, 'strong', `会话编队 (${families.length})`));
  const refreshBtn = mk(doc, 'button', '↻ 刷新日志', 'st-btn st-btn-xs');
  refreshBtn.type = 'button';
  refreshBtn.addEventListener('click', onRefresh);
  pickerTop.append(refreshBtn);

  const hostPills = mk(doc, 'div', null, 'st-graph-controls');
  const presentHosts = new Set(families.map(f => f.host));
  const pillKeys = ['all', 'antigravity', 'claude', 'codex'];
  if (presentHosts.has('sandbox')) pillKeys.splice(1, 0, 'sandbox');
  if (presentHosts.has('local')) pillKeys.push('local');

  const pickerSearch = mk(doc, 'input', null, 'st-input');
  pickerSearch.type = 'search';
  pickerSearch.placeholder = '筛选编队标题、摘要或仓库…';
  pickerSearch.value = state.rtFleetPickerQuery || '';

  const pickerList = mk(doc, 'div', null, 'st-md-list');
  pickerCard.append(pickerTop, hostPills, pickerSearch, pickerList);
  layoutShell.append(pickerCard, detailHost);
  host.append(layoutShell);

  const getFilteredFamilies = () => {
    const hf = state.rtFleetHostFilter || 'all';
    const pq = (state.rtFleetPickerQuery || '').trim().toLowerCase();
    return families.filter(f => {
      if (hf !== 'all' && f.host !== hf) return false;
      if (pq && !`${f.title} ${f.briefSummary || ''} ${f.repoHint || ''} ${f.host}`.toLowerCase().includes(pq)) return false;
      return true;
    });
  };

  let renderRightDetail = () => {};

  const paintPicker = () => {
    hostPills.replaceChildren();
    const curHf = state.rtFleetHostFilter || 'all';
    for (const hk of pillKeys) {
      const cnt = hk === 'all' ? families.length : families.filter(f => f.host === hk).length;
      const pb = mk(doc, 'button', `${HOST_ZH[hk] || hk} ${cnt}`, `st-btn st-btn-xs${curHf === hk ? ' is-active' : ''}`);
      pb.type = 'button';
      pb.addEventListener('click', () => {
        state.rtFleetHostFilter = hk;
        paintPicker();
      });
      hostPills.append(pb);
    }

    pickerList.replaceChildren();
    const list = getFilteredFamilies();
    if (!list.length) {
      pickerList.append(mk(doc, 'p', '当前筛选条件下无匹配会话编队。', 'st-muted-xs'));
      const clrBtn = mk(doc, 'button', '清空筛选条件', 'st-btn');
      clrBtn.type = 'button';
      clrBtn.addEventListener('click', () => {
        state.rtFleetHostFilter = 'all';
        state.rtFleetPickerQuery = '';
        pickerSearch.value = '';
        paintPicker();
      });
      pickerList.append(clrBtn);
      return;
    }

    for (const f of list) {
      const isSel = state.rtFleetFamilyId === f.id;
      const card = mk(doc, 'button', null, `st-fleet-sess-card${isSel ? ' is-selected' : ''}`);
      card.type = 'button';
      card.dataset.familyId = f.id;
      const cardTitle = cleanFleetUiLabel(f.title) || '多智能体会话编队';
      const distinctCardSum = dedupeSummaryAgainstTitle(f.briefSummary, cardTitle);
      card.append(renderEntityBrief(doc, {
        title: cardTitle,
        summary: distinctCardSum,
        code: HOST_ZH[f.host] || String(f.host || '').toUpperCase(),
        typeLabel: f.repoHint || '',
        badge: f.host === 'sandbox' ? '演练样板' : '',
      }, { compact: true, showPath: false, maxSummaryChars: 76 }));

      const foot = mk(doc, 'div', null, 'st-fleet-sess-meta st-tabular');
      foot.append(
        mk(doc, 'span', `${f.summary?.totalAgents ?? f.agents?.length ?? 0} 会话 | ${f.summary?.totalDelegations ?? f.delegations?.length ?? 0} 委派`),
        mk(doc, 'span', `${fmtTokens(f.summary?.totalTokens || 0)} | ${fmtTimeShort(f.updatedAt)}`),
      );
      card.append(foot);
      card.addEventListener('click', () => {
        if (state.rtFleetFamilyId === f.id) return;
        state.rtFleetFamilyId = f.id;
        state.rtFleetSelectedAgent = null;
        state.rtFleetSelectedEventId = null;
        pickerList.querySelectorAll('.st-fleet-sess-card').forEach(btn => {
          btn.classList.toggle('is-selected', btn.dataset.familyId === f.id);
        });
        renderRightDetail(f);
      });
      pickerList.append(card);
    }
  };

  pickerSearch.addEventListener('input', () => {
    state.rtFleetPickerQuery = pickerSearch.value;
    paintPicker();
  });

  renderRightDetail = activeFam => {
    detailHost.replaceChildren();
    if (!activeFam) {
      detailHost.append(mk(doc, 'p', '请在左侧选择一条会话编队查看拓扑网络与交互泳道。', 'st-muted-xs'));
      return;
    }
    const agents = activeFam.agents || [];
    const agentMap = new Map(agents.map(a => [a.id, a]));
    const selectedAgent = state.rtFleetSelectedAgent && agentMap.has(state.rtFleetSelectedAgent)
      ? agentMap.get(state.rtFleetSelectedAgent)
      : null;

    // 1. 顶部编队脉冲摘要卡 + 4 KPI
    const header = mk(doc, 'div', null, 'st-fleet-header');
    const hLeft = mk(doc, 'div', null, 'st-fleet-head-left');
    const headTitle = cleanFleetUiLabel(activeFam.title) || '多智能体会话编队监控';
    const distinctHeadSum = dedupeSummaryAgainstTitle(activeFam.briefSummary, headTitle)
      || `关联宿主：${HOST_ZH[activeFam.host] || activeFam.host} | 点击下方会话节点或泳道事件可按单会话筛选联动。`;
    hLeft.append(renderEntityBrief(doc, {
      title: headTitle,
      summary: distinctHeadSum,
      code: HOST_ZH[activeFam.host] || String(activeFam.host || 'local').toUpperCase(),
      typeLabel: activeFam.repoHint ? `关联目录：${activeFam.repoHint}` : '多智能体编队',
    }, { compact: false, showPath: false, maxSummaryChars: 130 }));
    if (selectedAgent) {
      const selPill = mk(doc, 'button', `已锁定会话：${cleanFleetUiLabel(selectedAgent.name)} ×`, 'st-jump-pill');
      selPill.type = 'button';
      selPill.style.marginTop = '8px';
      selPill.addEventListener('click', () => { state.rtFleetSelectedAgent = null; renderRightDetail(activeFam); });
      hLeft.append(selPill);
    }

    const kpiWrap = mk(doc, 'dl', null, 'st-fleet-stats');
    const sum = activeFam.summary || {};
    for (const [label, val, tone] of [
      ['会话总数', sum.totalAgents ?? agents.length, ''],
      ['运行中', sum.runningAgents ?? agents.filter(a => a.status === 'running').length, 'is-cyan'],
      ['委派工作项', sum.totalDelegations ?? (activeFam.delegations || []).length, ''],
      ['消息 / 回报', sum.totalMessages ?? (activeFam.events || []).length, 'is-indigo'],
    ]) {
      const d = mk(doc, 'div', null, `st-fleet-stat ${tone}`);
      d.append(mk(doc, 'dt', label), mk(doc, 'dd', String(val), 'st-tabular'));
      kpiWrap.append(d);
    }
    header.append(hLeft, kpiWrap);
    detailHost.append(header);

    const allEvents = activeFam.events || [];
    const scopedEvents = selectedAgent
      ? allEvents.filter(e => e.from === selectedAgent.id || e.to === selectedAgent.id)
      : allEvents;
    if (!state.rtFleetSelectedEventId && (scopedEvents[0] || allEvents[0])) {
      state.rtFleetSelectedEventId = (scopedEvents[0] || allEvents[0]).id;
    }

    const delegations = activeFam.delegations || [];
    const scopedDelegations = selectedAgent
      ? delegations.filter(d => d.from === selectedAgent.id || d.to === selectedAgent.id)
      : delegations;

    let paintEventsRef = () => {};
    let paintLanesRef = () => {};

    const mainGrid = mk(doc, 'div', null, 'st-fleet-main-grid');
    const netCard = createFleetNetworkCard({
      doc,
      agents,
      selectedAgent,
      sum,
      state,
      onToggleAgent: () => renderRightDetail(activeFam),
    });
    const { rightStack, laneCard, workCard, paintLanes } = createFleetRightStack({
      doc,
      agents,
      agentMap,
      selectedAgent,
      allEvents,
      scopedEvents,
      delegations,
      scopedDelegations,
      state,
      onToggleAgent: () => renderRightDetail(activeFam),
      onSelectEvent: () => paintEventsRef(),
    });
    paintLanesRef = paintLanes;

    const stageBar = createFleetStageBar({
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
    });
    mainGrid.append(netCard, rightStack);
    detailHost.append(stageBar, mainGrid);

    const { inspCard, paintEvents } = createFleetEventInspector({
      doc,
      state,
      agentMap,
      scopedEvents,
      onEventSelected: () => paintLanesRef(),
    });
    paintEventsRef = paintEvents;
    detailHost.append(inspCard);
  };

  const initFam = families.find(f => f.id === state.rtFleetFamilyId) || families[0] || null;
  state.rtFleetFamilyId = initFam?.id || null;
  paintPicker();
  renderRightDetail(initFam);
}
