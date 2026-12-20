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
// 运行态底层诊断子视图：排他写锁雷达、事件溯源哈希链、受管子进程轨迹与范围工具条。

import {
  formatEntityHoverTooltip,
  formatHumanStatus,
} from '../../human-semantic-summary.mjs';
import { GLOSSARY } from '../tooltips.mjs';
import { createStatusBadgeNode, createStatusDotNode } from '../tri-shell-state.mjs';
import {
  el,
  formatDurationMs,
  formatIsoShort,
  state,
  wrapProseTable,
} from './state-and-dom.mjs';
import {
  buildRuntimeTargetsTable,
  collectUniqueScopedLocks,
  openRegisterRuntimeModal,
} from './runtime-lifecycle-widgets.mjs';

function renderLockRadarSubpanel(host, scopedTargets, lockWarnMs) {
  const card = el('div', null, 'st-card st-guide-section');
  const allLocks = collectUniqueScopedLocks(scopedTargets);
  const activeCount = allLocks.filter(l => l.isActive).length;

  const head = el('div', null, 'st-graph-toolbar');
  head.style.padding = '0 0 10px 0';
  const left = el('div', null, 'st-graph-controls');
  const h3 = el('h3', '活跃排他文件锁雷达', '');
  h3.title = GLOSSARY['rt:tokenLock']?.short || '';
  left.append(h3, el('span', `活跃排他锁 ${activeCount} 把`, 'st-badge st-badge-indigo'));
  left.firstChild.style.margin = '0';
  head.append(left);
  card.append(head);
  card.append(el('p', '说明：本雷达仅观测运行时并发写集排他锁（静态 traceability-version-lock.json 请见「需求清单 / 审阅与对齐」）。演练沙箱锁可在右上角释放，真实项目磁盘锁仅供只读监测预警。', 'st-muted-xs'));

  if (!allLocks.length) {
    card.classList.add('is-empty-diag-card');
    card.append(el('p', '当前范围内暂无活跃排他文件锁，没有并发智能体写锁阻塞。', 'st-muted-xs'));
    host.append(card);
    return;
  }

  const grid = el('div', null, 'st-lock-grid');
  for (const lk of allLocks) {
    const isWarn = lk.isActive && lk.isStaleWarning;
    const lc = el('div', null, `st-lock-card${lk.isActive ? ' is-active' : ''}${isWarn ? ' is-warn' : ''}`);
    const top = el('div', null, 'st-repo-opt-head');
    top.append(el('strong', lk.name || 'lock'), el('span', lk.lockKind || 'lock', 'st-badge st-badge-zinc'));
    const statusBadge = isWarn
      ? createStatusBadgeNode(document, '持锁超时预警', 'amber', { withDot: true })
      : createStatusBadgeNode(document, '活跃持锁中', 'indigo', { withDot: true });

    const metaRow = el('div', null, 'st-repo-opt-head');
    metaRow.append(el('span', `持有者：${lk.owner || 'unknown'}`, 'st-muted-xs'), statusBadge);

    const timeRow = el('div', null, 'st-repo-opt-head');
    const durSpan = el('span', lk.isActive ? `已持锁 ${formatDurationMs(lk.ageMs)}` : `更新于 ${formatIsoShort(lk.acquiredAt)}`, 'st-tabular st-muted-xs');
    if (lk.isActive && lk.acquiredAt) {
      durSpan.dataset.lockAcquiredAt = lk.acquiredAt;
      durSpan.dataset.lockWarnMs = String(lockWarnMs);
    }
    timeRow.append(el('span', `获取：${formatIsoShort(lk.acquiredAt)}`, 'st-muted-xs'), durSpan);

    lc.append(top, el('div', lk.displayPath || lk.path || '', 'st-muted-xs st-tabular'), metaRow, timeRow);
    if (lk.targetTitles?.length > 1) lc.append(el('div', `关联监控源：${lk.targetTitles.join(' | ')}`, 'st-muted-xs'));
    if (lk.summary) lc.append(el('div', lk.summary, 'st-muted-xs'));
    grid.append(lc);
  }
  card.append(grid);
  host.append(card);
}

function renderEventChainSubpanel(host, scopedTargets) {
  const card = el('div', null, 'st-card st-guide-section');
  const stores = scopedTargets.map(t => ({ targetTitle: t.title, store: t.stateStore })).filter(x => x.store?.isStateStore);
  const head = el('div', null, 'st-repo-opt-head');
  const left = el('div', null, 'st-graph-controls');
  const chainH3 = el('h3', '事件溯源哈希链 (state-store)', '');
  chainH3.title = GLOSSARY['rt:stateStore']?.short || '';
  left.append(chainH3);
  left.firstChild.style.margin = '0';
  head.append(left, el('span', `状态库 ${stores.length} 个`, 'st-badge st-badge-indigo'));
  card.append(head);

  if (!stores.length) {
    card.classList.add('is-empty-diag-card');
    card.append(el('p', '当前范围内暂无初始化的 state-store 状态目录。', 'st-muted-xs'));
    host.append(card);
    return;
  }

  for (const { targetTitle, store } of stores) {
    const box = el('div', null, 'st-chain-box');
    const stHead = el('div', null, 'st-repo-opt-head');
    const tone = store.integrity === 'VALID' ? 'emerald' : (store.integrity === 'CHAIN_BROKEN' ? 'rose' : (store.integrity === 'STALE_HEAD' ? 'amber' : 'zinc'));
    const chainTargetEl = el('div', targetTitle, 'st-muted-xs');
    if (store.displayPath) {
      chainTargetEl.dataset.storePath = store.displayPath;
      chainTargetEl.title = formatEntityHoverTooltip({ title: targetTitle, path: store.displayPath });
    }
    const chainBadgeEl = el('span', `${formatHumanStatus(store.integrity || 'NONE')} | 序号 #${store.lastSequence ?? 0} | 纪元 #${store.fencing ?? 0}`, `st-badge st-badge-${tone}`);
    chainBadgeEl.dataset.integrity = String(store.integrity || 'NONE');
    chainBadgeEl.title = `${store.integrity || 'NONE'}${store.displayPath ? `\n位置：${store.displayPath}` : ''}`;
    stHead.append(
      chainTargetEl,
      chainBadgeEl,
    );
    box.append(stHead);
    if (store.integrityError) box.append(el('p', `异常提示：${store.integrityError}`, 'st-muted-xs'));

    const events = store.events || [];
    if (events.length === 0) {
      box.append(el('p', '事件日志为空。', 'st-muted-xs'));
    } else {
      const tblWrap = el('div', null, 'st-table-wrap');
      const tbl = el('table', null, 'st-prose-table');
      const thead = el('thead');
      const hr = el('tr');
      for (const [h, tip] of [['序号', null], ['事件类型 (eventType)', null], ['产生者 (producer)', null], ['时间戳', null], ['recordDigest 摘要', null], ['链接校验', 'col:chainVer']]) {
        const th = el('th', h);
        if (tip && GLOSSARY[tip]?.short) th.title = GLOSSARY[tip].short;
        hr.append(th);
      }
      thead.append(hr);
      const tbody = el('tbody');
      for (const ev of [...events].reverse().slice(0, 50)) {
        const tr = el('tr');
        const dig = ev.recordDigest ? `${String(ev.recordDigest).slice(0, 18)}…` : '—';
        const tdVer = el('td');
        tdVer.append(createStatusBadgeNode(document, ev.digestVerified !== false ? '链校验通过' : '链断裂', ev.digestVerified !== false ? 'emerald' : 'rose', { withDot: true }));
        tr.append(
          el('td', `#${String(ev.sequence).padStart(6, '0')}`, 'st-tabular'),
          el('td', ev.eventType || '—'),
          el('td', ev.producer || '—'),
          el('td', formatIsoShort(ev.recordedAt), 'st-tabular'),
          el('td', dig, 'st-tabular'),
          tdVer,
        );
        tbody.append(tr);
      }
      tbl.append(thead, tbody);
      tblWrap.append(tbl);
      box.append(tblWrap);
    }
    card.append(box);
  }
  host.append(card);
}

function renderProcessSubpanel(host, scopedTargets) {
  const card = el('div', null, 'st-card st-guide-section');
  const procs = scopedTargets.flatMap(t => (t.processes || []).map(p => ({ ...p, targetTitle: t.title })));
  const head = el('div', null, 'st-repo-opt-head');
  const left = el('div', null, 'st-graph-controls');
  const procH3 = el('h3', '受管子进程监督轨迹 (supervise-process)', '');
  procH3.title = GLOSSARY['rt:processStatus']?.short || '';
  left.append(procH3);
  left.firstChild.style.margin = '0';
  head.append(left, el('span', `共 ${procs.length} 条调用记录`, 'st-badge st-badge-indigo'));
  card.append(head);

  if (!procs.length) {
    card.classList.add('is-empty-diag-card');
    card.append(el('p', '当前范围内暂无受管子进程监督记录（invocation.json / *.watchdog.json）。', 'st-muted-xs'));
    host.append(card);
    return;
  }

  const tblWrap = el('div', null, 'st-table-wrap');
  const tbl = el('table', null, 'st-prose-table');
  const thead = el('thead');
  const hr = el('tr');
  for (const [h, tip] of [['日志来源 / 文件', null], ['PID', null], ['命令/脚本', null], ['状态', 'rt:processStatus'], ['退出码', null], ['耗时', null], ['保护标记', 'col:procGuard']]) {
    const th = el('th', h);
    if (tip && GLOSSARY[tip]?.short) th.title = GLOSSARY[tip].short;
    hr.append(th);
  }
  thead.append(hr);
  const tbody = el('tbody');
  for (const p of procs) {
    const tr = el('tr');
    const tone = p.processStatus === 'RUNNING' ? 'indigo' : (p.processStatus === 'EXITED' && p.ok ? 'emerald' : (p.processStatus === 'TIMED_OUT' ? 'amber' : 'rose'));
    const tdSt = el('td');
    const stBadgeEl = el('span', formatHumanStatus(p.processStatus), `st-badge st-badge-${tone}`);
    stBadgeEl.dataset.processStatus = String(p.processStatus || '');
    stBadgeEl.title = String(p.processStatus || '');
    tdSt.append(stBadgeEl);
    const tdGuard = el('td');
    if (p.timedOut) tdGuard.append(createStatusBadgeNode(document, `超时强杀 (${p.killSignal || 'SIGKILL'})`, 'amber', { withDot: true }));
    else tdGuard.append(el('span', p.ok ? '正常受控退出' : '异常退出', 'st-muted-xs'));

    tr.append(
      el('td', `${p.targetTitle} | ${p.label}`, 'st-muted-xs'),
      el('td', p.pid !== null && p.pid !== undefined ? String(p.pid) : '—', 'st-tabular'),
      el('td', p.command || p.label, 'st-tabular'),
      tdSt,
      el('td', p.exitCode !== null && p.exitCode !== undefined ? String(p.exitCode) : '—', 'st-tabular'),
      el('td', formatDurationMs(p.durationMs), 'st-tabular'),
      tdGuard,
    );
    tbody.append(tr);
  }
  tbl.append(thead, tbody);
  tblWrap.append(tbl);
  card.append(tblWrap);
  host.append(card);
}

export function renderDiagnosticsView(host, scopedTargets, lockWarnMs, { onEditTarget = null, onRemoveTarget = null, onReleaseSandboxLock = null } = {}) {
  const diagWrap = el('div', null, 'st-diag-container');
  const allLocks = collectUniqueScopedLocks(scopedTargets);
  const staleLocks = allLocks.filter(l => l.isActive && l.isStaleWarning);
  const brokenChains = scopedTargets.filter(t => t.stateStore?.integrity === 'CHAIN_BROKEN' || t.stateStore?.integrity === 'STALE_HEAD');
  const timedOutProcs = scopedTargets.flatMap(t => t.processes || []).filter(p => p.processStatus === 'TIMED_OUT');
  const warnTotal = staleLocks.length + brokenChains.length + timedOutProcs.length;

  const healthBar = el('div', null, `st-diag-health-bar${warnTotal > 0 ? ' is-warn' : ''}`);
  const healthLead = el('span', null, 'st-focus-title-row');
  healthLead.append(
    createStatusDotNode(document, warnTotal === 0 ? 'emerald' : 'amber'),
    el(
      'span',
      warnTotal === 0
        ? '底层运行健康：0 把超时排他锁 | 0 条损坏哈希链 | 0 个超时强杀进程'
        : `发现 ${warnTotal} 项底层告警：超时锁 ${staleLocks.length} 把 | 链异常 ${brokenChains.length} 处 | 超时强杀进程 ${timedOutProcs.length} 个`,
    ),
  );
  healthBar.append(
    healthLead,
    el('span', `监控目标 ${scopedTargets.length} 个`, 'st-muted-xs'),
  );
  diagWrap.append(healthBar);

  const hasStores = scopedTargets.some(t => t.stateStore?.isStateStore);
  const hasProcs = scopedTargets.some(t => (t.processes || []).length > 0);
  const allThreeEmpty = allLocks.length === 0 && !hasStores && !hasProcs;
  const cardsHost = allThreeEmpty ? el('div', null, 'st-diag-empty-grid') : diagWrap;

  renderLockRadarSubpanel(cardsHost, scopedTargets, lockWarnMs);
  renderEventChainSubpanel(cardsHost, scopedTargets);
  renderProcessSubpanel(cardsHost, scopedTargets);
  if (allThreeEmpty) diagWrap.append(cardsHost);

  const secCard = el('div', null, 'st-card st-guide-section');
  secCard.append(el('h3', state.rtScope === 'repo' ? '当前项目运行源明细' : '全工作区运行源明细', ''));
  secCard.firstChild.style.marginTop = '0';
  if (!scopedTargets.length) {
    secCard.append(el('p', '当前范围暂无运行源。', 'st-muted-xs'));
  } else {
    secCard.append(wrapProseTable(buildRuntimeTargetsTable(scopedTargets, document, {
      writable: state.writable,
      onEdit: onEditTarget,
      onRemove: onRemoveTarget,
      onReleaseSandboxLock,
    })));
  }
  diagWrap.append(secCard);
  host.append(diagWrap);
}

export function renderRuntimeScopeToolbar(targetHost, {
  curRepo,
  repoTargets,
  allTargets,
  scopeBaseTargets,
  hideMountCta = false,
  returnRepo = null,
  onReturnRepo = null,
  onEditTarget,
  onRemoveTarget,
  onPaintSync,
  onMountSync,
  onFallbackRefresh = null,
}) {
  const bar = el('div', null, 'st-rt-scope-row');
  const leftBar = el('div', null, 'st-graph-controls');
  if (returnRepo?.id && returnRepo.id !== curRepo?.id && typeof onReturnRepo === 'function') {
    const retBtn = el('button', `↩ 切回原仓库（${returnRepo.name}）`, 'st-jump-pill');
    retBtn.type = 'button';
    retBtn.dataset.action = 'return-prev-repo';
    retBtn.addEventListener('click', onReturnRepo);
    leftBar.append(retBtn);
  }
  const scopeSwitch = el('div', null, 'st-view-switch');
  const bRepo = el('button', `聚焦当前项目 (${curRepo?.name || '当前仓'} | ${repoTargets.length})`, `st-btn st-btn-xs${state.rtScope === 'repo' ? ' is-active' : ''}`);
  bRepo.type = 'button';
  bRepo.addEventListener('click', () => {
    state.rtScope = 'repo';
    state.rtSelectedTargetId = '__all__';
    if (typeof onPaintSync === 'function') onPaintSync();
    else onFallbackRefresh?.({ forceRefresh: false });
  });
  const bAll = el('button', `全工作区监控源聚合 (${allTargets.length} 源)`, `st-btn st-btn-xs${state.rtScope === 'workspace' ? ' is-active' : ''}`);
  bAll.type = 'button';
  bAll.addEventListener('click', () => {
    state.rtScope = 'workspace';
    state.rtSelectedTargetId = '__all__';
    if (typeof onPaintSync === 'function') onPaintSync();
    else onFallbackRefresh?.({ forceRefresh: false });
  });
  scopeSwitch.append(bRepo, bAll);

  const srcSelect = el('select', null, 'st-select st-select-compact');
  srcSelect.setAttribute('aria-label', '运行源范围筛选');
  srcSelect.style.width = 'auto';
  const optAll = el('option', `全部范围运行源 (${scopeBaseTargets.length})`);
  optAll.value = '__all__';
  srcSelect.append(optAll);
  for (const t of scopeBaseTargets) {
    const o = el('option', `${t.title} [${t.badge}]`);
    o.value = t.id;
    if (state.rtSelectedTargetId === t.id) o.selected = true;
    srcSelect.append(o);
  }
  srcSelect.addEventListener('change', () => {
    state.rtSelectedTargetId = srcSelect.value;
    if (typeof onPaintSync === 'function') onPaintSync();
    else onFallbackRefresh?.({ forceRefresh: false });
  });
  leftBar.append(scopeSwitch, srcSelect);

  const customTargets = scopeBaseTargets.filter(t => t.isUserRegistered);
  for (const ct of customTargets) {
    leftBar.append(el('span', `${ct.title} (${ct.id})`, 'st-badge st-badge-zinc'));
    const edBtn = el('button', '编辑', 'st-btn st-btn-xs');
    edBtn.type = 'button';
    edBtn.disabled = !state.writable;
    edBtn.addEventListener('click', () => onEditTarget?.(ct));
    const rmBtn = el('button', '移除', 'st-btn st-btn-xs');
    rmBtn.type = 'button';
    rmBtn.disabled = !state.writable;
    rmBtn.addEventListener('click', () => onRemoveTarget?.(ct));
    leftBar.append(edBtn, rmBtn);
  }

  const rightBar = el('div', null, 'st-graph-controls');
  if (!hideMountCta) {
    const mountBtn = el('button', '+ 添加日志来源', 'st-btn st-btn-xs');
    mountBtn.type = 'button';
    mountBtn.disabled = !state.writable;
    mountBtn.addEventListener('click', () => openRegisterRuntimeModal(() => (onMountSync ? onMountSync() : onFallbackRefresh?.({ forceRefresh: true }))));
    rightBar.append(mountBtn);
  }

  bar.append(leftBar, rightBar);
  targetHost.append(bar);
}
