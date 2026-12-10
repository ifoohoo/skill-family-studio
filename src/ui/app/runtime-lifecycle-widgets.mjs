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
// 运行态面板通用组件：目标明细表、自定义日志来源弹窗、空态引导卡与排他锁归并。

import { formatHumanStatus } from '../../human-semantic-summary.mjs';
import { GLOSSARY } from '../tooltips.mjs';
import { appActions, el } from './state-and-dom.mjs';
import { apiJsonWithSilentCsrf, showStudioToast } from './api-and-feedback.mjs';

export function buildRuntimeTargetsTable(targetsToShow = [], doc = document, options = {}) {
  const mk = (tag, text, cls) => {
    const node = doc.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  };
  const canEditOrRemove = typeof options.onEdit === 'function' || typeof options.onRemove === 'function';
  const canReleaseSandbox = typeof options.onReleaseSandboxLock === 'function';
  const hasAnyRowAction = targetsToShow.some(t =>
    (t.isUserRegistered && canEditOrRemove)
    || (t.isSandbox && (t.activeLockCount ?? 0) > 0 && canReleaseSandbox),
  );
  const tbl = mk('table', null, 'st-prose-table');
  const thead = mk('thead');
  const htr = mk('tr');
  const cols = [
    ['监控目标', 'col:runtimeTargets'],
    ['计划进度', null],
    ['活跃令牌锁', 'rt:tokenLock'],
    ['事件哈希链', 'rt:stateStore'],
    ['受管子进程', 'rt:processStatus'],
    ['发现来源', null],
    ...(hasAnyRowAction ? [['操作', null]] : []),
  ];
  const hasRealDom = typeof doc?.getElementById === 'function';
  for (const [h, tipKey] of cols) {
    const th = mk('th', h);
    if (hasRealDom && tipKey && GLOSSARY[tipKey]?.short) th.title = GLOSSARY[tipKey].short;
    htr.append(th);
  }
  thead.append(htr);
  const tbody = mk('tbody');
  for (const t of targetsToShow) {
    const tr = mk('tr');
    const tdTitle = mk('td');
    const titleChildren = [mk('strong', t.title ?? '')];
    if (t.summary) titleChildren.push(mk('div', t.summary, 'st-entity-summary'));
    titleChildren.push(mk('div', [t.repoName, t.badge].filter(Boolean).join(' | '), 'st-muted-xs'));
    tdTitle.append(...titleChildren);
    const tdProg = mk('td', `${t.taskSummary?.done ?? 0}/${t.taskSummary?.total ?? 0} (${t.taskSummary?.percent ?? 0}%)`);
    const tdLock = mk('td', `${t.activeLockCount ?? 0} 把活跃${(t.locks || []).some(l => l.isStaleWarning) ? ' | 持锁超时' : ''}`);
    const tdChain = mk('td');
    const rawIntegrity = t.chainIntegrity ?? 'NONE';
    if (tdChain.dataset) tdChain.dataset.chainIntegrity = String(rawIntegrity);
    tdChain.title = String(rawIntegrity);
    tdChain.append(mk('span', formatHumanStatus(rawIntegrity)), doc.createTextNode(` (${t.eventCount ?? 0} 条)`));
    const tdProc = mk('td', `${t.processCount ?? 0} 条记录`);
    const tdSrc = mk('td');
    const srcText = t.isUserRegistered ? '手动挂载' : (t.isSandbox ? '沙箱演练' : '自动发现');
    tdSrc.append(mk('span', srcText, t.isUserRegistered ? 'st-badge st-badge-indigo' : (t.isSandbox ? 'st-badge st-badge-emerald' : 'st-muted-xs')));
    tr.append(tdTitle, tdProg, tdLock, tdChain, tdProc, tdSrc);
    if (hasAnyRowAction) {
      const tdOp = mk('td');
      const g = mk('div', null, 'st-graph-controls');
      if (t.isSandbox && (t.activeLockCount ?? 0) > 0 && canReleaseSandbox) {
        const relBtn = mk('button', '释放沙箱锁', 'st-btn st-btn-xs st-btn-amber');
        relBtn.type = 'button';
        relBtn.disabled = options.writable === false;
        relBtn.addEventListener('click', () => options.onReleaseSandboxLock(relBtn));
        g.append(relBtn);
      }
      if (t.isUserRegistered && canEditOrRemove) {
        if (typeof options.onEdit === 'function') {
          const edBtn = mk('button', '编辑', 'st-btn st-btn-xs');
          edBtn.type = 'button';
          edBtn.disabled = options.writable === false;
          edBtn.addEventListener('click', () => options.onEdit(t));
          g.append(edBtn);
        }
        if (typeof options.onRemove === 'function') {
          const rmBtn = mk('button', '移除', 'st-btn st-btn-xs');
          rmBtn.type = 'button';
          rmBtn.disabled = options.writable === false;
          rmBtn.addEventListener('click', () => options.onRemove(t));
          g.append(rmBtn);
        }
      }
      if (g.children.length > 0) tdOp.append(g);
      else tdOp.append(mk('span', '—', 'st-muted-xs'));
      tr.append(tdOp);
    }
    tbody.append(tr);
  }
  tbl.append(thead, tbody);
  return tbl;
}

export function openRegisterRuntimeModal(onRegistered, editTarget = null) {
  const existing = document.getElementById('st-rt-reg-modal');
  if (existing) existing.remove();

  const isEdit = Boolean(editTarget);
  const cfg = editTarget?.editConfig || editTarget || {};

  const backdrop = el('div', null, 'st-modal-backdrop');
  backdrop.id = 'st-rt-reg-modal';
  const modal = el('div', null, 'st-modal');
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');

  const head = el('div', null, 'st-repo-opt-head');
  head.append(el('h3', isEdit ? '编辑日志来源' : '+ 添加日志来源', ''));
  head.firstChild.style.margin = '0';
  const closeBtn = el('button', '关闭', 'st-btn');
  closeBtn.type = 'button';
  closeBtn.addEventListener('click', () => backdrop.remove());
  head.append(closeBtn);

  const mkField = (id, label, placeholder, req = false, val = '') => {
    const wrap = el('div', null, 'st-form-field');
    const lbl = el('label', label);
    lbl.htmlFor = id;
    const inp = el('input', null, 'st-input');
    inp.id = id;
    inp.placeholder = placeholder;
    if (val) inp.value = val;
    if (req) inp.required = true;
    wrap.append(lbl, inp);
    return { wrap, inp };
  };

  const fId = mkField('st-reg-id', '目标 ID（字母/数字/短横线）*', '如 task-wave10-verify', true, cfg.id || '');
  if (isEdit) fId.inp.readOnly = true;
  const fTitle = mkField('st-reg-title', '显示标题', '如 全量门禁执行器', false, cfg.title || '');
  const fState = mkField('st-reg-state', 'state-store 状态目录（可选）', '.artifacts/state-store 或绝对路径', false, cfg.stateDir || '');
  const fPlan = mkField('st-reg-plan', '执行计划路径（.md / .json / .csv，可选）', 'PLAN.md', false, cfg.planPath || '');
  const fRuns = mkField('st-reg-runs', '子进程监督目录 runsDir（可选）', '.runs', false, cfg.runsDir || '');
  const lockInit = Array.isArray(cfg.lockPaths) ? cfg.lockPaths.join(', ') : '';
  const fLocks = mkField('st-reg-locks', '排他写锁路径 lockPaths（逗号分隔，可选）', '.artifacts/locks, .artifacts/state-store/writer.lock', false, lockInit);

  const errLine = el('div', '', 'st-muted-xs');
  errLine.style.color = 'var(--st-rose-fg)';

  const foot = el('div', null, 'st-graph-controls');
  foot.style.justifyContent = 'flex-end';
  const cancelBtn = el('button', '取消', 'st-btn');
  cancelBtn.type = 'button';
  cancelBtn.addEventListener('click', () => backdrop.remove());
  const submitBtn = el('button', isEdit ? '保存修改' : '确认添加并落盘', 'st-btn st-btn-primary');
  submitBtn.type = 'button';
  submitBtn.addEventListener('click', async () => {
    errLine.textContent = '';
    const idVal = fId.inp.value.trim();
    if (!idVal) { errLine.textContent = '请填写目标 ID。'; return; }
    submitBtn.disabled = true;
    try {
      await apiJsonWithSilentCsrf('/api/studio/runtime/register', {
        id: idVal,
        title: fTitle.inp.value.trim() || idVal,
        stateDir: fState.inp.value.trim() || undefined,
        planPath: fPlan.inp.value.trim() || undefined,
        runsDir: fRuns.inp.value.trim() || undefined,
        lockPaths: fLocks.inp.value.split(',').map(s => s.trim()).filter(Boolean),
      });
      backdrop.remove();
      showStudioToast(isEdit ? `已更新自定义日志来源「${idVal}」` : `已添加自定义日志来源「${idVal}」`, { tone: 'emerald' });
      onRegistered?.();
    } catch (err) {
      errLine.textContent = err.message || (isEdit ? '保存失败' : '挂载失败');
      submitBtn.disabled = false;
    }
  });
  foot.append(cancelBtn, submitBtn);

  modal.append(head, fId.wrap, fTitle.wrap, fState.wrap, fPlan.wrap, fRuns.wrap, fLocks.wrap, errLine, foot);
  backdrop.append(modal);
  backdrop.addEventListener('click', ev => { if (ev.target === backdrop) backdrop.remove(); });
  document.body.append(backdrop);
  (isEdit ? fTitle.inp : fId.inp).focus();
}

export function buildRuntimeEmptyStateCard(doc = document, {
  curRepoName = '',
  rtScope = 'repo',
  scopedTargetFilterActive = false,
  otherPlansCount = 0,
  otherRepos = [],
  mostRecentRepo = null,
  totalPlansCount = 0,
  fleetFamCount = 0,
  writable = true,
  cleanShellMode = (typeof document !== 'undefined' && appActions.isCleanShellActive()),
  onViewWorkspaceTasks = null,
  onJumpRecentRepo = null,
  onResetTargetFilter = null,
  onGoFleet = null,
  onRunSandbox = null,
  onMountSource = null,
} = {}) {
  const mk = (tag, text, cls) => {
    const node = doc.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  };

  const emptyCard = mk('div', null, 'st-card st-guide-section st-rt-empty-card');
  const actRow = mk('div', null, 'st-empty-actions');
  let hasPrimaryAction = false;

  if (scopedTargetFilterActive && totalPlansCount > 0) {
    const h = mk('h3', '当前筛选的运行源下暂无任务记录', '');
    if (h.style) h.style.marginTop = '0';
    emptyCard.append(
      h,
      mk('p', '所选单一运行源尚未关联执行计划或运行收据；可恢复查看全部运行源下的记录。', 'st-muted-xs'),
    );
    const resetBtn = mk('button', `查看全部日志来源（共 ${totalPlansCount} 条）`, cleanShellMode ? 'st-btn st-btn-emerald' : 'st-btn st-btn-primary');
    resetBtn.type = 'button';
    resetBtn.dataset.action = 'reset-target-filter';
    resetBtn.addEventListener('click', () => onResetTargetFilter?.());
    actRow.append(resetBtn);
    hasPrimaryAction = true;
  } else if (rtScope === 'repo' && otherPlansCount > 0) {
    const h = mk('h3', curRepoName ? `当前仓库「${curRepoName}」暂无运行记录` : '当前仓库暂无运行记录', '');
    if (h.style) h.style.marginTop = '0';
    const repoCount = otherRepos.length || 1;
    const recentHint = mostRecentRepo?.repoName ? `（最近活跃：${mostRecentRepo.repoName}）` : '';
    emptyCard.append(
      h,
      mk(
        'p',
        `同工作区其余 ${repoCount} 个子仓库共有 ${otherPlansCount} 条最近运行记录${recentHint}。可在当前监控面板直接展开全工作区跨仓汇总列表，或切换到最近有运行记录的子仓库并随时一键切回。`,
        'st-muted-xs',
      ),
    );
    if (otherRepos.length > 0) {
      const repoPills = mk('div', null, 'st-graph-controls');
      if (repoPills.style) repoPills.style.marginTop = '8px';
      for (const r of otherRepos.slice(0, 5)) {
        repoPills.append(mk('span', `${r.repoName} | ${r.runCount} 条`, 'st-badge st-badge-zinc'));
      }
      if (otherRepos.length > 5) {
        repoPills.append(mk('span', `+${otherRepos.length - 5} 个仓库`, 'st-muted-xs'));
      }
      emptyCard.append(repoPills);
    }
    const wsPlansBtn = mk('button', `查看全工作区最近任务（共 ${otherPlansCount} 条）`, cleanShellMode ? 'st-btn st-btn-emerald' : 'st-btn st-btn-primary');
    wsPlansBtn.type = 'button';
    wsPlansBtn.dataset.action = 'view-workspace-recent';
    wsPlansBtn.addEventListener('click', () => onViewWorkspaceTasks?.());
    actRow.append(wsPlansBtn);
    hasPrimaryAction = true;

    if (mostRecentRepo?.repoId && typeof onJumpRecentRepo === 'function') {
      const jumpBtn = mk('button', `跳往最近有任务的仓库（${mostRecentRepo.repoName}）`, 'st-btn');
      jumpBtn.type = 'button';
      jumpBtn.dataset.action = 'jump-recent-repo';
      jumpBtn.addEventListener('click', () => onJumpRecentRepo(mostRecentRepo));
      actRow.append(jumpBtn);
    }
  } else {
    const h = mk(
      'h3',
      rtScope === 'repo' && curRepoName ? `当前仓库「${curRepoName}」及全工作区暂无运行记录` : '当前工作区暂无运行记录',
      '',
    );
    if (h.style) h.style.marginTop = '0';
    emptyCard.append(
      h,
      mk('p', '当前工作区各受管仓库尚未产生执行计划、受管子进程轨迹或测试运行收据。可按以下任一方式触发或接入运行记录：', 'st-muted-xs'),
    );
    const guideList = mk('ol', null, 'st-fleet-md-list');
    if (guideList.style) guideList.style.marginTop = '8px';
    for (const tip of [
      '在宿主对话中让智能体创建 PLAN.md / execution-plan.md 或执行技能族测试，自动在 .runs/ 与 artifacts/tests/ 生成运行收据；',
      '点击下方「运行隔离沙箱演练」，在临时隔离目录一键生成多波次任务树、多智能体会话编队与排他写锁样板；',
      '点击「+ 添加日志来源」，手动接入已有的 state-store、.runs 或 Markdown / JSON / CSV 计划文件。',
    ]) {
      guideList.append(mk('li', tip));
    }
    emptyCard.append(guideList);
  }

  if (fleetFamCount > 0 && typeof onGoFleet === 'function') {
    const fleetBtn = mk('button', `查看本机 ${fleetFamCount} 组智能体会话 →`, `st-btn${(hasPrimaryAction || cleanShellMode) ? '' : ' st-btn-primary'}`);
    fleetBtn.type = 'button';
    fleetBtn.dataset.action = 'go-fleet';
    fleetBtn.addEventListener('click', onGoFleet);
    actRow.append(fleetBtn);
    hasPrimaryAction = true;
  }
  const sbxEmptyBtn = mk('button', '运行隔离沙箱演练', `st-btn${cleanShellMode ? ' st-btn-emerald' : (hasPrimaryAction ? '' : ' st-btn-primary')}`);
  sbxEmptyBtn.type = 'button';
  sbxEmptyBtn.dataset.action = 'run-sandbox';
  sbxEmptyBtn.disabled = !writable;
  sbxEmptyBtn.addEventListener('click', () => onRunSandbox?.(sbxEmptyBtn));
  const mntEmptyBtn = mk('button', '+ 添加日志来源', 'st-btn');
  mntEmptyBtn.type = 'button';
  mntEmptyBtn.dataset.action = 'mount-source';
  mntEmptyBtn.disabled = !writable;
  mntEmptyBtn.addEventListener('click', () => onMountSource?.());
  actRow.append(sbxEmptyBtn, mntEmptyBtn);
  emptyCard.append(actRow);
  return emptyCard;
}

export function collectUniqueScopedLocks(scopedTargets) {
  const byKey = new Map();
  for (const t of scopedTargets || []) {
    for (const l of t.locks || []) {
      const key = l.path || l.id || `${t.id}:${l.name}`;
      if (!byKey.has(key)) {
        byKey.set(key, { ...l, targetTitles: t.title ? [t.title] : [] });
      } else {
        const prev = byKey.get(key);
        if (t.title && !prev.targetTitles.includes(t.title)) prev.targetTitles.push(t.title);
      }
    }
  }
  return [...byKey.values()];
}
