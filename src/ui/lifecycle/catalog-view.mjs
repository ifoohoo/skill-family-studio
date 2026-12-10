// @feature STU004
// @feature STU005
// @feature STU008

/**
 * 生命周期全谱系能力清单与内环核心/中环方法仓实时机器探针台账子视图。
 */

import { stripUiEmoji } from '../tri-shell-state.mjs';
import { CAP_STATUS_META, PLANE_LABELS, createDomHelpers } from './shared.mjs';

export function renderCatalogSubView(doc, data, state, callbacks) {
  const { mk, badge, probeLine } = createDomHelpers(doc);
  const { onStateChange, onSelectRepo } = callbacks;
  const wrap = mk('div', null, 'st-lc-section-stack');

  // 上表：内环核心与中环方法仓实时机器探针台账（严格仅含 core + method）
  const ledgerRepos = (data.ledgerRepos || (data.repositories || []).filter(r => r.ring === 'core' || r.ring === 'method'))
    .filter(r => r && (r.ring === 'core' || r.ring === 'method'));

  const ledgerCard = mk('div', null, 'st-card st-guide-section');
  const lHead = mk('div', null, 'st-graph-toolbar');
  lHead.append(
    mk('h3', `一、内环核心与中环方法仓实时机器探针台账 (${ledgerRepos.length} 仓)`, 'st-lc-sec-title'),
  );
  const ringFilterRow = mk('div', null, 'st-graph-controls');
  for (const [rk, rl] of [
    ['all', `全部 (${ledgerRepos.length})`],
    ['core', `内环核心 (${ledgerRepos.filter(r => r.ring === 'core').length})`],
    ['method', `可插拔方法 (${ledgerRepos.filter(r => r.ring === 'method').length})`],
    ['drift', '底座或收据待对齐'],
  ]) {
    const b = mk('button', rl, `st-btn st-btn-xs${(state.lcLedgerFilter || 'all') === rk ? ' is-active' : ''}`);
    b.type = 'button';
    b.addEventListener('click', () => {
      state.lcLedgerFilter = rk;
      onStateChange();
    });
    ringFilterRow.append(b);
  }
  lHead.append(ringFilterRow);
  ledgerCard.append(lHead, mk('p', '每一格采用现状均附带明确机器探针来源（package.json、profile.json、Git Tag、traceability-version-lock.json、sft-runs.json SHA-256、public-release.json）：', 'st-muted-xs'));

  const filteredLedger = ledgerRepos.filter(r => {
    const f = state.lcLedgerFilter || 'all';
    if (f === 'core') return r.ring === 'core';
    if (f === 'method') return r.ring === 'method';
    if (f === 'drift') {
      return Boolean(
        r.live?.foundation?.hasLegacy022
        || !r.live?.foundation?.alignedWithExpected
        || (r.ring === 'core' && r.repoRef !== '.' && !r.live?.locksAndReceipt?.receiptPassed),
      );
    }
    return true;
  });

  const tblWrap1 = mk('div', null, 'st-table-wrap');
  const tbl1 = mk('table', null, 'st-prose-table st-lc-ledger-table');
  const thead1 = mk('thead');
  const htr1 = mk('tr');
  for (const colName of [
    '组件名称与三环归属',
    '源码版本 & Git Tag',
    'Foundation 底座轨道（现状 vs 理想态）',
    '追溯版本锁 & SHA-256 sft 收据',
    '独立 -site (0.7.0) & Hub 状态',
  ]) {
    htr1.append(mk('th', colName));
  }
  thead1.append(htr1);
  const tbody1 = mk('tbody');

  for (const repo of filteredLedger) {
    const tr = mk('tr');
    tr.dataset.ledgerRepo = repo.id;

    // 列 1：组件与环属 + 切换仓库
    const td1 = mk('td');
    const c1Top = mk('div', null, 'st-graph-controls');
    c1Top.append(
      mk('strong', repo.publicName),
      badge(repo.ringBadge?.label || '内环核心', repo.ringBadge?.tone || 'indigo'),
    );
    if (repo.studioRepoId && typeof onSelectRepo === 'function') {
      const swBtn = mk('button', '↗ 切换至此仓', 'st-jump-pill');
      swBtn.type = 'button';
      swBtn.addEventListener('click', () => onSelectRepo(repo.studioRepoId));
      c1Top.append(swBtn);
    }
    const c1Phases = mk('div', null, 'st-lc-pill-row');
    c1Phases.append(mk('span', repo.layer, 'st-muted-xs'));
    for (const p of repo.primaryPhases || []) c1Phases.append(badge(p, 'zinc'));
    td1.append(c1Top, c1Phases);

    // 列 2：版本 + Git Tag + 工作树洁净度
    const td2 = mk('td');
    const verStr = repo.live?.sourceVersion?.version ? `v${repo.live.sourceVersion.version}` : '未声明';
    const git = repo.live?.git || {};
    const tagStr = git.latestGitTag
      ? `${git.latestGitTag}${git.aheadCommits ? ` (+${git.aheadCommits})` : ' (对齐 Tag)'}`
      : '无本地 Tag';
    const cleanStr = git.worktreeClean === true ? '工作树洁净' : (git.worktreeClean === false ? '含未提交改动' : '—');
    const c2Badges = mk('div', null, 'st-lc-pill-row');
    c2Badges.append(
      badge(verStr, 'indigo'),
      badge(tagStr, 'zinc'),
      badge(cleanStr, git.worktreeClean === false ? 'amber' : 'emerald'),
    );
    td2.append(
      c2Badges,
      probeLine(`${repo.live?.sourceVersion?.probeSource || ''} | ${git.tagProbeSource || ''}`),
    );

    // 列 3：Foundation 轨道对比
    const td3 = mk('td');
    const fnd = repo.live?.foundation || {};
    const fndTone = fnd.hasLegacy022 ? 'rose' : (fnd.alignedWithExpected ? 'emerald' : 'amber');
    const c3Top = mk('div', null, 'st-lc-pill-row');
    c3Top.append(
      badge(`现状：${fnd.foundationTrackActual || '—'}`, fndTone),
      badge(`期望：${repo.expectedFoundationTrack}`, 'zinc'),
    );
    td3.append(
      c3Top,
      mk('div', fnd.foundationPinDetail || '', 'st-muted-xs'),
      probeLine(fnd.probeSource),
    );

    // 列 4：追溯锁 & SHA-256 sft 实测收据
    const td4 = mk('td');
    const lr = repo.live?.locksAndReceipt || {};
    td4.append(
      badge(lr.badgeLabel || '未建锁', lr.badgeTone || 'zinc'),
      probeLine(lr.probeSource),
    );

    // 列 5：独立 -site 0.7.0 & Hub 状态
    const td5 = mk('td');
    const ds = repo.live?.docSite || {};
    const c5Row = mk('div', null, 'st-lc-pill-row');
    c5Row.append(badge(ds.label || '不适用', ds.isIndependentSite ? 'emerald' : (ds.alignedWithExpected ? 'zinc' : 'amber')));
    if (ds.pagesUrl) {
      const link = mk('a', '文档站点 ↗', 'st-jump-pill');
      link.href = ds.pagesUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      c5Row.append(link);
    }
    const hubEntries = repo.live?.hubEntries || [];
    const hubTxt = hubEntries.length > 0
      ? `Hub: ${hubEntries[0].marketplaceStatus || hubEntries[0].lifecycleState} (${hubEntries.length} 槽位)`
      : `Hub 期望: ${repo.expectedHubPresence}`;
    c5Row.append(badge(hubTxt, hubEntries.length > 0 ? 'indigo' : 'zinc'));
    td5.append(c5Row, probeLine(ds.probeSource));

    tr.append(td1, td2, td3, td4, td5);
    tbody1.append(tr);
  }
  tbl1.append(thead1, tbody1);
  tblWrap1.append(tbl1);
  ledgerCard.append(tblWrap1);
  wrap.append(ledgerCard);

  // 下表：全谱系能力清单（按阶段 / 横切平面 / 状态 / 核验方式多维过滤，严格区分机器探针实测 vs 架构声明）
  const capList = data.capabilityCatalog || [];
  const capCard = mk('div', null, 'st-card st-guide-section');
  capCard.append(
    mk('h3', `二、八阶段 × 四横切平面全谱系能力清单 (${capList.length} 项)`, 'st-lc-sec-title'),
    mk('p', '严格区分「机器探针实测」与「架构声明」，杜绝将未配置自动探针的人工架构盘点伪装成机器验证结论：', 'st-muted-xs'),
  );

  const filterBar = mk('div', null, 'st-lc-cap-filters');
  const phasePills = mk('div', null, 'st-graph-controls');
  const phaseButtons = new Map();
  const planeButtons = new Map();
  const statusButtons = new Map();
  const verifyButtons = new Map();
  const capResultsHost = mk('div', null, 'st-table-wrap');
  capResultsHost.dataset.role = 'catalog-results-host';

  const syncCatalogButtons = () => {
    for (const [k, btn] of phaseButtons.entries()) {
      btn.className = `st-btn st-btn-xs${(state.lcCapPhase || 'all') === k ? ' is-active' : ''}`;
    }
    for (const [k, btn] of planeButtons.entries()) {
      btn.className = `st-btn st-btn-xs${(state.lcCapPlane || 'all') === k ? ' is-active' : ''}`;
    }
    for (const [k, btn] of statusButtons.entries()) {
      btn.className = `st-btn st-btn-xs${(state.lcCapStatus || 'all') === k ? ' is-active' : ''}`;
    }
    for (const [k, btn] of verifyButtons.entries()) {
      btn.className = `st-btn st-btn-xs${(state.lcCapVerifyMode || 'all') === k ? ' is-active' : ''}`;
    }
  };

  const renderCapResults = () => {
    const q = String(state.lcCapQuery || '').trim().toLowerCase();
    const filteredCaps = capList.filter(c => {
      if (state.lcCapPhase && state.lcCapPhase !== 'all' && c.phaseId !== state.lcCapPhase) return false;
      if (state.lcCapPlane && state.lcCapPlane !== 'all' && c.planeId !== state.lcCapPlane) return false;
      if (state.lcCapStatus && state.lcCapStatus !== 'all' && c.currentStatus !== state.lcCapStatus) return false;
      if (state.lcCapVerifyMode && state.lcCapVerifyMode !== 'all' && c.verificationMode !== state.lcCapVerifyMode) return false;
      if (q) {
        const hay = `${c.id} ${c.title} ${c.idealSpec} ${c.gapAction} ${(c.ownerRepos || []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const tbl2 = mk('table', null, 'st-prose-table');
    const thead2 = mk('thead');
    const htr2 = mk('tr');
    for (const h of ['能力项与优先级', '阶段 × 横切平面 & 责任仓', '理想态规格', '采用现状 & 核验来源', '迁移补齐路线']) {
      htr2.append(mk('th', h));
    }
    thead2.append(htr2);
    const tbody2 = mk('tbody');

    if (filteredCaps.length === 0) {
      const trEmpty = mk('tr');
      const tdEmpty = mk('td', '当前筛选条件下暂无匹配能力项。', 'st-muted-xs');
      tdEmpty.colSpan = 5;
      trEmpty.append(tdEmpty);
      tbody2.append(trEmpty);
    } else {
      for (const c of filteredCaps) {
        const tr = mk('tr');
        const tdTitle = mk('td');
        const pTone = c.priority === 'P0' ? 'rose' : (c.priority === 'P1' ? 'indigo' : 'zinc');
        const tTop = mk('div', null, 'st-lc-pill-row');
        tTop.append(mk('code', c.id, 'st-inline-code'), badge(c.priority, pTone));
        tdTitle.append(tTop, mk('strong', c.title));

        const tdScope = mk('td');
        const sRow = mk('div', null, 'st-lc-pill-row');
        sRow.append(badge(c.phaseId, 'indigo'), badge(PLANE_LABELS[c.planeId] || c.planeId, 'purple'));
        const oRow = mk('div', null, 'st-lc-pill-row');
        for (const o of c.ownerRepos || []) oRow.append(badge(o, 'zinc'));
        tdScope.append(sRow, oRow);

        const tdIdeal = mk('td', c.idealSpec, 'st-lc-prose-cell');

        const tdVer = mk('td');
        const csm = CAP_STATUS_META[c.currentStatus] || CAP_STATUS_META.partial;
        const vRow = mk('div', null, 'st-lc-pill-row');
        vRow.append(
          badge(csm.label, csm.tone),
          badge(stripUiEmoji(c.verificationBadge) || (c.verificationMode === 'machine_probe' ? '机器探针实测' : '架构声明'), c.verificationTone || 'zinc'),
        );
        tdVer.append(
          vRow,
          mk('div', c.liveProbeDetail || '', 'st-muted-xs'),
          probeLine(c.probeSource),
        );

        const tdGap = mk('td', c.gapAction, 'st-lc-prose-cell st-muted-xs');
        tr.append(tdTitle, tdScope, tdIdeal, tdVer, tdGap);
        tbody2.append(tr);
      }
    }
    tbl2.append(thead2, tbody2);
    capResultsHost.replaceChildren(tbl2);
  };

  for (const phKey of ['all', ...(data.phases || []).map(p => p.id)]) {
    const lbl = phKey === 'all' ? '全部阶段' : phKey;
    const b = mk('button', lbl, `st-btn st-btn-xs${(state.lcCapPhase || 'all') === phKey ? ' is-active' : ''}`);
    b.type = 'button';
    b.dataset.capPhase = phKey;
    b.addEventListener('click', () => { state.lcCapPhase = phKey; syncCatalogButtons(); renderCapResults(); });
    phaseButtons.set(phKey, b);
    phasePills.append(b);
  }

  const secondaryFilters = mk('div', null, 'st-graph-controls');
  for (const [pk, pl] of [
    ['all', '全部平面'],
    ['asset_evidence_plane', '资产与证据'],
    ['execution_plane', '执行平面'],
    ['governance_security_plane', '治理与安全'],
    ['collaboration_plane', '协作平面'],
  ]) {
    const b = mk('button', pl, `st-btn st-btn-xs${(state.lcCapPlane || 'all') === pk ? ' is-active' : ''}`);
    b.type = 'button';
    b.addEventListener('click', () => { state.lcCapPlane = pk; syncCatalogButtons(); renderCapResults(); });
    planeButtons.set(pk, b);
    secondaryFilters.append(b);
  }

  const statusAndModeRow = mk('div', null, 'st-graph-controls');
  for (const [sk, sl] of [
    ['all', '全部状态'],
    ['implemented', '已落地'],
    ['partial', '部分就绪'],
    ['gap', '能力缺口'],
  ]) {
    const b = mk('button', sl, `st-btn st-btn-xs${(state.lcCapStatus || 'all') === sk ? ' is-active' : ''}`);
    b.type = 'button';
    b.addEventListener('click', () => { state.lcCapStatus = sk; syncCatalogButtons(); renderCapResults(); });
    statusButtons.set(sk, b);
    statusAndModeRow.append(b);
  }
  for (const [mkKey, mkLbl] of [
    ['all', '全部核验来源'],
    ['machine_probe', '仅看机器探针实测'],
    ['declared_assessment', '仅看架构声明'],
  ]) {
    const b = mk('button', mkLbl, `st-btn st-btn-xs${(state.lcCapVerifyMode || 'all') === mkKey ? ' is-active' : ''}`);
    b.type = 'button';
    b.addEventListener('click', () => { state.lcCapVerifyMode = mkKey; syncCatalogButtons(); renderCapResults(); });
    verifyButtons.set(mkKey, b);
    statusAndModeRow.append(b);
  }

  const searchInp = mk('input', null, 'st-input');
  searchInp.type = 'search';
  searchInp.id = 'st-lc-cap-search';
  searchInp.style.maxWidth = '260px';
  searchInp.placeholder = '按能力名称、规格或责任仓过滤…';
  searchInp.value = state.lcCapQuery || '';
  searchInp.addEventListener('input', () => {
    state.lcCapQuery = searchInp.value;
    renderCapResults();
  });
  statusAndModeRow.append(searchInp);

  filterBar.append(phasePills, secondaryFilters, statusAndModeRow);
  capCard.append(filterBar, capResultsHost);
  renderCapResults();
  wrap.append(capCard);

  return wrap;
}
