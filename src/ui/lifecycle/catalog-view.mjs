// @feature STU004
// @feature STU005
// @feature STU008

import { t } from '../../i18n.mjs';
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
    mk('h3', t('release.core_ring_middle_ring_repo_probe_ledger_ledgerrepos_length_repo', { length: ledgerRepos.length }), 'st-lc-sec-title'),
  );
  const ringFilterRow = mk('div', null, 'st-graph-controls');
  for (const [rk, rl] of [
    ['all', t('release.all_ledgerrepos_length', { length: ledgerRepos.length })],
    ['core', t('release.core_ring_ledgerrepos_filter_r_ring_core_length_extra', { count: ledgerRepos.filter(r => r.ring === 'core').length })],
    ['method', t('release.pluggable_method_ledgerrepos_filter_r_ring_method_length_extra', { count: ledgerRepos.filter(r => r.ring === 'method').length })],
    ['drift', t('release.base_receipt_pending_align')],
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
  ledgerCard.append(lHead, mk('p', t('release.cells_explicit_probe_source_package_json_profile_json_git_tag_traceability_version_lock_json'), 'st-muted-xs'));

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
    t('release.component_name'),
    t('release.source_version_git_tag'),
    t('release.foundation_base_track_vs'),
    t('release.traceability_version_lock_sha_256_sft_receipt'),
    t('release.independent_site_0_7_0_hub_status'),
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
      badge(repo.ringBadge?.label || t('release.core_ring'), repo.ringBadge?.tone || 'indigo'),
    );
    if (repo.studioRepoId && typeof onSelectRepo === 'function') {
      const swBtn = mk('button', t('release.switch_repo'), 'st-jump-pill');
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
    const verStr = repo.live?.sourceVersion?.version ? `v${repo.live.sourceVersion.version}` : t('release.not_declared');
    const git = repo.live?.git || {};
    const tagStr = git.latestGitTag
      ? git.aheadCommits ? t('release.version_tag_ahead', { tag: git.latestGitTag, ahead: git.aheadCommits }) : t('release.version_tag_aligned', { tag: git.latestGitTag })
      : t('release.none_local_tag');
    const cleanStr = git.worktreeClean === true ? t('release.worktree_clean') : (git.worktreeClean === false ? t('release.dirty') : '—');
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
      badge(t('release.fnd_foundationtrackactual', { foundation_track_actual: fnd.foundationTrackActual || '—' }), fndTone),
      badge(t('release.expected_repo_expectedfoundationtrack', { expected_foundation_track: repo.expectedFoundationTrack }), 'zinc'),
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
      badge(lr.badgeLabel || t('release.lock'), lr.badgeTone || 'zinc'),
      probeLine(lr.probeSource),
    );

    // 列 5：独立 -site 0.7.0 & Hub 状态
    const td5 = mk('td');
    const ds = repo.live?.docSite || {};
    const c5Row = mk('div', null, 'st-lc-pill-row');
    c5Row.append(badge(ds.label || t('release.text'), ds.isIndependentSite ? 'emerald' : (ds.alignedWithExpected ? 'zinc' : 'amber')));
    if (ds.pagesUrl) {
      const link = mk('a', t('release.doc'), 'st-jump-pill');
      link.href = ds.pagesUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      c5Row.append(link);
    }
    const hubEntries = repo.live?.hubEntries || [];
    const hubTxt = hubEntries.length > 0
      ? t('release.hub_hubentries_0_marketplacestatus_hubentries_0_lifecyclestate_hubentries_length', { hub_entries: hubEntries[0].marketplaceStatus || hubEntries[0].lifecycleState, length: hubEntries.length })
      : t('release.hub_expected_repo_expectedhubpresence', { expected_hub_presence: repo.expectedHubPresence });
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
    mk('h3', t('release.eight_stage_capability_list_caplist_length_item', { length: capList.length }), 'st-lc-sec-title'),
    mk('p', t('release.cells_probe_measured_architecture_claim_config_auto_probe_manual_architecture_verify_conclusion'), 'st-muted-xs'),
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
    for (const h of [t('release.capability_item'), t('release.stage_repo'), t('release.spec'), t('release.verify_source'), t('release.supplement')]) {
      htr2.append(mk('th', h));
    }
    thead2.append(htr2);
    const tbody2 = mk('tbody');

    if (filteredCaps.length === 0) {
      const trEmpty = mk('tr');
      const tdEmpty = mk('td', t('release.current_filter_condition_no_match_capability_item'), 'st-muted-xs');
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
          badge(stripUiEmoji(c.verificationBadge) || (c.verificationMode === 'machine_probe' ? t('release.probe_measured') : t('release.architecture_claim')), c.verificationTone || 'zinc'),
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
    const lbl = phKey === 'all' ? t('release.all_stage') : phKey;
    const b = mk('button', lbl, `st-btn st-btn-xs${(state.lcCapPhase || 'all') === phKey ? ' is-active' : ''}`);
    b.type = 'button';
    b.dataset.capPhase = phKey;
    b.addEventListener('click', () => { state.lcCapPhase = phKey; syncCatalogButtons(); renderCapResults(); });
    phaseButtons.set(phKey, b);
    phasePills.append(b);
  }

  const secondaryFilters = mk('div', null, 'st-graph-controls');
  for (const [pk, pl] of [
    ['all', t('release.all_ui_4465')],
    ['asset_evidence_plane', t('release.evidence')],
    ['execution_plane', t('release.execute')],
    ['governance_security_plane', t('release.governance_safe')],
    ['collaboration_plane', t('release.collab')],
  ]) {
    const b = mk('button', pl, `st-btn st-btn-xs${(state.lcCapPlane || 'all') === pk ? ' is-active' : ''}`);
    b.type = 'button';
    b.addEventListener('click', () => { state.lcCapPlane = pk; syncCatalogButtons(); renderCapResults(); });
    planeButtons.set(pk, b);
    secondaryFilters.append(b);
  }

  const statusAndModeRow = mk('div', null, 'st-graph-controls');
  for (const [sk, sl] of [
    ['all', t('release.all_status')],
    ['implemented', t('release.text_ui_4471')],
    ['partial', t('release.ready')],
    ['gap', t('release.capability_gap')],
  ]) {
    const b = mk('button', sl, `st-btn st-btn-xs${(state.lcCapStatus || 'all') === sk ? ' is-active' : ''}`);
    b.type = 'button';
    b.addEventListener('click', () => { state.lcCapStatus = sk; syncCatalogButtons(); renderCapResults(); });
    statusButtons.set(sk, b);
    statusAndModeRow.append(b);
  }
  for (const [mkKey, mkLbl] of [
    ['all', t('release.all_verify_source')],
    ['machine_probe', t('release.probe_measured_ui_4475')],
    ['declared_assessment', t('release.architecture_claim_ui_4476')],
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
  searchInp.placeholder = t('release.capability_name_spec_repo_filter');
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
