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
// 仓库接入弹窗、元信息来源编辑弹窗与仓库切换浮层

import {
  GLOSSARY,
  renderEntityBrief,
} from '../tooltips.mjs';
import {
  createStatusBadgeNode,
  stripUiEmoji,
} from '../tri-shell-state.mjs';
import {
  appActions,
  countRepoProgress,
  el,
  state,
} from './state-and-dom.mjs';
import {
  apiJsonWithSilentCsrf,
  closeRepoPopover,
  showStudioToast,
} from './api-and-feedback.mjs';
import {
  applyEcosystemUpdate,
  selectRepo,
} from './topbar-repos-selection.mjs';

export function openAddRepoModal(opts = {}) {
  const allowUnconfigured = Boolean(opts && typeof opts === 'object' && !('target' in opts) && opts.allowUnconfigured);
  const nav = state.navState;
  if (
    !state.writable
    || nav?.consumerLockMode === 'locked_consumer'
    || nav?.entryRole === 'colleague'
    || nav?.previewRole === 'colleague'
  ) {
    showStudioToast('当前处于只读或受限使用模式，无法添加本地项目。', { tone: 'warn' });
    return;
  }
  closeRepoPopover();
  document.getElementById('st-repo-modal')?.remove();
  const backdrop = el('div', null, 'st-modal-backdrop');
  backdrop.id = 'st-repo-modal';
  const modal = el('div', null, 'st-card st-modal');
  const head = el('div', null, 'st-repo-opt-head');
  head.append(el('h3', allowUnconfigured ? '打开并接入本地真实项目目录' : '＋ 添加受管本地项目', ''), (() => {
    const x = el('button', '关闭', 'st-btn');
    x.type = 'button';
    x.addEventListener('click', () => backdrop.remove());
    return x;
  })());
  head.firstChild.style.margin = '0';

  const descText = allowUnconfigured
    ? '选择一个本地项目或业务数据文件夹（也可直接粘贴路径）。支持已有治理数据的项目仓库或普通业务文件夹（如工单分析目录），全程只读登记在工作台外部运行目录，绝不改动原文件夹内容。'
    : '输入包含 artifact-graph.config.yaml 的本地仓库目录路径（相对当前启动目录或绝对路径均可）。所有登记仅保存在当前工作区配置文件中，不修改目标项目。';
  const desc = el('p', descText, 'st-muted-xs');
  const mkField = (lbl, ph, val = '', req = false) => {
    const box = el('label', null, 'st-field');
    box.append(el('span', lbl, 'st-field-label'));
    const inp = el('input', null, 'st-input');
    inp.value = val;
    inp.placeholder = ph;
    inp.required = req;
    box.append(inp);
    return { box, inp };
  };
  const fPath = mkField(
    allowUnconfigured ? '本地项目或业务目录路径 *' : '本地仓库路径 *',
    allowUnconfigured ? '可直接粘贴文件夹路径，或点击「选择文件夹…」' : '可直接粘贴仓库路径，或点击「选择文件夹…」',
    '',
    true,
  );
  fPath.inp.setAttribute('data-testid', 'repo-modal-path-input');
  const fTitle = mkField(
    '自定义显示名称（可选）',
    allowUnconfigured ? '留空则自动采用项目配置或目录名称' : '留空则自动采用 package.json / .studio-workspace.json 名称',
    '',
  );
  fTitle.inp.setAttribute('data-testid', 'repo-modal-title-input');
  const fGroup = mkField('所属分组标签（可选）', '例如：我的技能域（留空则自动按父目录分组）', '');
  const fDesc = mkField(
    '自定义项目说明（可选）',
    allowUnconfigured ? '留空则自动读取项目说明或目录概要' : '留空则自动读取 package.json#description 或 README.md 首段',
    '',
  );
  const errEl = el('div', '', 'st-guard-error');
  errEl.hidden = true;

  const browseBtn = el('button', '选择文件夹…', 'st-btn st-btn-xs');
  browseBtn.type = 'button';
  browseBtn.setAttribute('data-testid', 'repo-modal-browse-btn');
  browseBtn.setAttribute('title', '在页面内浏览本机文件夹并选择');
  browseBtn.addEventListener('click', ev => {
    ev.preventDefault();
    ev.stopPropagation();
    errEl.hidden = true;
    openLocalDirectoryBrowseModal({
      initialPath: fPath.inp.value.trim(),
      onPick: picked => {
        fPath.inp.value = picked;
        fPath.inp.dispatchEvent(new Event('input', { bubbles: true }));
        fPath.inp.focus();
      },
    });
  });
  fPath.inp.remove();
  fPath.inp.style.flex = '1 1 auto';
  const pathRow = el('div', null, 'st-graph-controls');
  pathRow.append(fPath.inp, browseBtn);
  fPath.box.append(pathRow);

  const actions = el('div', null, 'st-graph-controls');
  actions.style.justifyContent = 'flex-end';
  const cancelBtn = el('button', '取消', 'st-btn');
  cancelBtn.type = 'button';
  cancelBtn.addEventListener('click', () => backdrop.remove());
  const submitLabel = allowUnconfigured ? '打开并接入工作台' : '确认添加并接入工作台';
  const submitBtn = el('button', submitLabel, 'st-btn st-btn-primary');
  submitBtn.type = 'button';
  submitBtn.setAttribute('data-testid', 'repo-modal-submit-btn');
  submitBtn.addEventListener('click', async () => {
    errEl.hidden = true;
    if (!fPath.inp.value.trim()) {
      errEl.textContent = '请填写要接入的本地目录路径。';
      errEl.hidden = false;
      fPath.inp.focus();
      return;
    }
    submitBtn.disabled = true;
    submitBtn.textContent = '接入中…';
    try {
      const res = await apiJsonWithSilentCsrf('/api/studio/repos/register', {
        repoPath: fPath.inp.value.trim(),
        title: fTitle.inp.value.trim(),
        groupLabel: fGroup.inp.value.trim(),
        description: fDesc.inp.value.trim(),
        ...(allowUnconfigured ? { allowUnconfigured: true } : {}),
      });
      backdrop.remove();
      await applyEcosystemUpdate(res.ecosystem, res.addedRepoId);
      if (appActions.isCleanShellActive() && res.addedRepoId) {
        await appActions.selectCleanRepo(res.addedRepoId, { preferredTab: 'dialogue' });
      } else if (allowUnconfigured && res.addedRepoId) {
        await appActions.openRealProjectInStudio(res.addedRepoId);
      }
      showStudioToast('已零侵入接入本地目录（原文件夹保持只读零改动，工作状态独立保存在本机工作台副本中）', { tone: 'emerald' });
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
      submitBtn.disabled = false;
      submitBtn.textContent = submitLabel;
    }
  });
  actions.append(cancelBtn, submitBtn);
  modal.append(head, desc, fPath.box, fTitle.box, fGroup.box, fDesc.box, errEl, actions);
  backdrop.append(modal);
  backdrop.addEventListener('click', ev => { if (ev.target === backdrop) backdrop.remove(); });
  document.body.append(backdrop);
  fPath.inp.focus();
}

export function openRepoMetaModal(repo) {
  if (!repo) return;
  closeRepoPopover();
  document.getElementById('st-repo-modal')?.remove();
  const backdrop = el('div', null, 'st-modal-backdrop');
  backdrop.id = 'st-repo-modal';
  const modal = el('div', null, 'st-card st-modal');
  const head = el('div', null, 'st-repo-opt-head');
  const leftHead = el('div', null, 'st-graph-controls');
  const metaH3 = el('h3', `项目说明与来源：${repo.displayName || repo.name}`, '');
  metaH3.title = GLOSSARY['repo:provenance']?.short || '';
  leftHead.append(metaH3);
  leftHead.firstChild.style.margin = '0';
  const closeX = el('button', '关闭', 'st-btn');
  closeX.type = 'button';
  closeX.addEventListener('click', () => backdrop.remove());
  head.append(leftHead, closeX);

  const srcBox = el('div', null, 'st-provenance-list');
  const sources = repo.metaSources || [];
  if (sources.length) {
    for (const s of sources) {
      const row = el('div', null, 'st-provenance-card');
      row.append(
        el('span', `${s.field}：${s.sourceFile}`, 'st-tabular'),
        el('span', s.active ? '当前生效' : '备选来源', `st-badge ${s.active ? 'st-badge-emerald' : 'st-badge-zinc'}`),
      );
      srcBox.append(row);
    }
  } else {
    srcBox.append(el('p', '当前使用仓库目录默认名称，可在下方补全中文说明。', 'st-muted-xs'));
  }

  if (repo.foundationAlignment) {
    const fa = repo.foundationAlignment;
    const faRow = el('div', null, 'st-provenance-card');
    const detailTxt = (fa.laggingPackages || []).length > 0
      ? fa.laggingPackages.map(p => `${p.name} ${p.current} → ${p.target}`).join('；')
      : fa.headline;
    const leftMeta = el('div');
    const tierDisplay = repo.repoRole === 'portfolio' ? '高阶规划仓' : (fa.repoTierLabel || '业务仓');
    leftMeta.append(
      el('div', `${tierDisplay} | ${detailTxt}`, 'st-tabular'),
      el('div', `分层来源：${fa.repoTierSource || '默认'}`, 'st-muted-xs'),
    );
    faRow.append(leftMeta, createStatusBadgeNode(document, fa.badgeLabel || '底座对齐状态', fa.badgeTone || 'zinc'));
    srcBox.append(faRow);
  }

  const mkField = (lbl, val, ph) => {
    const box = el('label', null, 'st-field');
    box.append(el('span', lbl, 'st-field-label'));
    const inp = el('input', null, 'st-input');
    inp.value = val || '';
    inp.placeholder = ph;
    inp.disabled = !state.writable;
    box.append(inp);
    return { box, inp };
  };
  const fTitle = mkField('显示名称（自定义覆写）', repo.hasCustomMeta ? repo.displayName : '', `默认：${repo.originalName || repo.name}`);
  const fGroup = mkField('所属分组标签', repo.hasCustomMeta ? repo.groupLabel : '', `默认：${repo.originalGroupLabel || repo.groupLabel}`);
  const fDesc = mkField('项目一句话说明', repo.description || '', repo.originalDescription || '填写中文项目定位或职责说明…');
  const errEl = el('div', '', 'st-guard-error');
  errEl.hidden = true;

  const actions = el('div', null, 'st-repo-opt-head');
  const leftOps = el('div', null, 'st-graph-controls');
  const isUninitRepo = repo.configStatus === 'unconfigured' || repo.repoRole === 'uninitialized';
  const canRemoveRepo = !appActions.isCleanReadOnlyConsumer?.() && (state.repos.length > 1 || repo.isExtraRepo || isUninitRepo);
  if (canRemoveRepo) {
    let confirmPending = false;
    let confirmTimer = null;
    const rmBtn = el('button', '从列表移除该项目', 'st-btn');
    rmBtn.type = 'button';
    rmBtn.setAttribute('data-testid', 'repo-meta-remove-btn');
    rmBtn.disabled = !state.writable;
    rmBtn.title = state.writable
      ? '仅从工作台项目列表移除登记，绝不删除磁盘上的原始项目文件'
      : '当前处于只读模式（--readonly），不可移除本地项目';
    rmBtn.addEventListener('click', async () => {
      if (!state.writable) return;
      if (!confirmPending) {
        confirmPending = true;
        rmBtn.textContent = '再次点击确认移除（不删原文件）';
        rmBtn.classList.add('st-btn-amber');
        confirmTimer = setTimeout(() => {
          confirmPending = false;
          rmBtn.textContent = '从列表移除该项目';
          rmBtn.classList.remove('st-btn-amber');
        }, 4000);
        return;
      }
      if (confirmTimer) { clearTimeout(confirmTimer); confirmTimer = null; }
      try {
        const res = await apiJsonWithSilentCsrf('/api/studio/repos/unregister', { repoId: repo.id });
        backdrop.remove();
        await applyEcosystemUpdate(res.ecosystem);
        showStudioToast(`已从当前工作台视图移除「${repo.displayName || repo.name}」（未删除磁盘文件）`, { tone: 'emerald' });
      } catch (err) {
        errEl.textContent = err.message;
        errEl.hidden = false;
      }
    });
    leftOps.append(rmBtn);
  }
  const rightOps = el('div', null, 'st-graph-controls');
  if (repo.hasCustomMeta) {
    const resetBtn = el('button', '恢复默认来源', 'st-btn');
    resetBtn.type = 'button';
    resetBtn.disabled = !state.writable;
    resetBtn.addEventListener('click', async () => {
      const res = await apiJsonWithSilentCsrf('/api/studio/repos/meta', { repoId: repo.id, reset: true });
      backdrop.remove();
      await applyEcosystemUpdate(res.ecosystem, repo.id);
      showStudioToast('已恢复读取仓库原始名称与说明', { tone: 'emerald' });
    });
    rightOps.append(resetBtn);
  }
  const saveBtn = el('button', '保存自定义说明', 'st-btn st-btn-primary');
  saveBtn.type = 'button';
  saveBtn.disabled = !state.writable;
  saveBtn.addEventListener('click', async () => {
    errEl.hidden = true;
    try {
      const res = await apiJsonWithSilentCsrf('/api/studio/repos/meta', {
        repoId: repo.id,
        title: fTitle.inp.value.trim(),
        groupLabel: fGroup.inp.value.trim(),
        description: fDesc.inp.value.trim(),
      });
      backdrop.remove();
      await applyEcosystemUpdate(res.ecosystem, repo.id);
      showStudioToast('已保存项目自定义说明（独立保存在本机工作台副本，不修改受审仓库源码）', { tone: 'emerald' });
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
    }
  });
  rightOps.append(saveBtn);
  actions.append(leftOps, rightOps);
  modal.append(head, el('div', '以下信息来源由服务端真实探测生成，不修改受审仓库源码：', 'st-muted-xs'), srcBox, fTitle.box, fGroup.box, fDesc.box, errEl, actions);
  backdrop.append(modal);
  backdrop.addEventListener('click', ev => { if (ev.target === backdrop) backdrop.remove(); });
  document.body.append(backdrop);
}

export function renderRepoPopover() {
  const roConsumer = Boolean(appActions.isCleanReadOnlyConsumer?.());
  const wizRepoBtn = document.getElementById('st-wizard-repo-btn');
  if (wizRepoBtn && !roConsumer) {
    wizRepoBtn.disabled = !state.writable;
    wizRepoBtn.title = state.writable ? '从模板向导新建项目' : '当前处于只读浏览模式（--readonly），禁止新建项目';
  }
  const addRepoBtn = document.getElementById('st-add-repo-btn');
  if (addRepoBtn && !roConsumer) {
    addRepoBtn.disabled = !state.writable;
    addRepoBtn.title = state.writable ? '打开并导入本地已有项目或目录' : '当前处于只读浏览模式（--readonly），禁止导入本地项目';
  }
  const popTop = document.querySelector('#st-repo-popover .st-repo-pop-top');
  if (popTop && !document.getElementById('st-repo-popover-close-btn')) {
    const closePopBtn = el('button', '关闭', 'st-btn st-btn-xs');
    closePopBtn.type = 'button';
    closePopBtn.id = 'st-repo-popover-close-btn';
    closePopBtn.title = '关闭项目切换弹窗 (Esc)';
    closePopBtn.setAttribute('aria-label', '关闭项目切换弹窗');
    closePopBtn.addEventListener('click', ev => {
      ev.stopPropagation();
      closeRepoPopover();
    });
    popTop.append(closePopBtn);
  }
  const host = document.getElementById('st-repo-groups');
  const q = (document.getElementById('st-repo-search').value || '').trim().toLowerCase();
  host.replaceChildren();
  const filtered = state.repos.filter(r => !q || `${r.name} ${r.displayName || ''} ${r.groupLabel} ${r.repoRoleLabel || ''} ${r.description}`.toLowerCase().includes(q));
  const byGroup = new Map();
  for (const r of filtered) {
    if (!byGroup.has(r.groupLabel)) byGroup.set(r.groupLabel, []);
    byGroup.get(r.groupLabel).push(r);
  }
  if (!filtered.length) {
    host.append(el('p', '当前搜索条件下暂无匹配项目，可点右上角「＋ 添加本地项目」接入新仓库。', 'st-muted-xs'));
    return;
  }
  for (const [gLabel, list] of byGroup.entries()) {
    host.append(el('div', `${gLabel} (${list.length})`, 'st-repo-group-title'));
    for (const r of list) {
      const p = countRepoProgress(r);
      const row = el('div', null, `st-repo-item-row${r.id === state.repoId ? ' is-selected' : ''}`);
      row.dataset.repoId = r.id;
      const btn = el('button', null, 'st-repo-item-btn');
      btn.type = 'button';
      btn.dataset.repoId = r.id;
      const head = el('div', null, 'st-repo-opt-head');
      const roleTone = r.repoRole === 'portfolio' ? 'st-badge-amber' : (r.repoRole === 'subproject' ? 'st-badge-emerald' : 'st-badge-zinc');
      const repoHumanTitle = r.displayName || r.title || r.name;
      const briefNode = renderEntityBrief(document, {
        title: repoHumanTitle,
        summary: r.description,
        code: r.name !== repoHumanTitle ? r.name : '',
        typeLabel: r.isExtraRepo ? '已手动接入' : '',
      }, { compact: true, showPath: false, maxSummaryChars: 86 });
      const badges = el('div', null, 'st-graph-controls');
      badges.append(el('span', r.repoRoleLabel || '单项目仓', `st-badge ${roleTone}`), el('span', `已审 ${p.decided}/${p.total}`, 'st-badge st-badge-indigo'));
      if (r.foundationAlignment && ['support_lagging', 'business_optional_upgrade'].includes(r.foundationAlignment.status)) {
        badges.append(createStatusBadgeNode(document, r.foundationAlignment.badgeLabel, r.foundationAlignment.badgeTone || 'zinc'));
      }
      head.append(briefNode, badges);

      const foot = el('div', null, 'st-repo-opt-head');
      const metrics = el('div', null, 'st-repo-opt-metrics');
      const cachedCounts = state.repoCountsCache?.get(r.id);
      const graphNodes = cachedCounts?.nodeCount ?? r.nodeCount ?? 0;
      metrics.append(
        el('span', `图节点 ${graphNodes}`),
        el('span', `| ${stripUiEmoji(r.versionLockLabel)}`),
        el('span', `| ${stripUiEmoji(r.runtimeLabel)}`),
      );
      const ops = el('div', null, 'st-repo-actions');
      if (!roConsumer) {
        const editBtn = el('button', '说明与来源', 'st-btn st-btn-xs');
        editBtn.type = 'button';
        editBtn.addEventListener('click', ev => { ev.stopPropagation(); openRepoMetaModal(r); });
        ops.append(editBtn);
      }
      btn.append(head);
      btn.addEventListener('click', async () => {
        closeRepoPopover();
        if (appActions.isCleanShellActive()) {
          await appActions.selectCleanRepo(r.id);
        } else if (state.navState?.activeScenario === 'real_project') {
          await appActions.openRealProjectInStudio(r.id);
        } else {
          await selectRepo(r.id);
          void appActions.fetchRealOrchestration(r.id, { force: true }).catch(() => null);
        }
      });
      foot.append(metrics, ops);
      row.append(btn, foot);
      host.append(row);
    }
  }
}

function openLocalDirectoryBrowseModal({ initialPath = '', onPick = null } = {}) {
  document.getElementById('st-local-dir-browser')?.remove();
  const overlay = el('div', null, 'st-modal-backdrop');
  overlay.id = 'st-local-dir-browser';
  const dialog = el('div', null, 'st-card st-modal');
  dialog.setAttribute('data-testid', 'local-dir-browser');
  dialog.style.width = 'min(680px, 94vw)';
  dialog.style.maxWidth = '680px';
  const head = el('div', null, 'st-repo-opt-head');
  const title = el('h3', '选择要接入的文件夹', '');
  title.style.margin = '0';
  const closeBtn = el('button', '关闭', 'st-btn');
  closeBtn.type = 'button';
  closeBtn.addEventListener('click', () => overlay.remove());
  head.append(title, closeBtn);

  const pathRow = el('div', null, 'st-graph-controls');
  const upBtn = el('button', '↑ 上一级', 'st-btn st-btn-xs');
  upBtn.type = 'button';
  upBtn.setAttribute('data-testid', 'local-dir-browser-up');
  upBtn.disabled = true;
  const cur = el('input', null, 'st-input');
  cur.type = 'text';
  cur.value = initialPath || '';
  cur.setAttribute('data-testid', 'local-dir-browser-current');
  cur.setAttribute('aria-label', '当前文件夹路径');
  cur.placeholder = '输入或粘贴文件夹路径，然后点「转到」';
  cur.style.flex = '1 1 auto';
  cur.style.minWidth = '0';
  const goBtn = el('button', '转到', 'st-btn st-btn-xs');
  goBtn.type = 'button';
  goBtn.setAttribute('data-testid', 'local-dir-browser-go');
  pathRow.append(upBtn, cur, goBtn);

  const quickRow = el('div', null, 'st-graph-controls');
  const homeBtn = el('button', '主目录', 'st-btn st-btn-xs');
  homeBtn.type = 'button';
  homeBtn.setAttribute('data-testid', 'local-dir-browser-home');
  const projectBtn = el('button', '当前项目', 'st-btn st-btn-xs');
  projectBtn.type = 'button';
  projectBtn.setAttribute('data-testid', 'local-dir-browser-project');
  quickRow.append(homeBtn, projectBtn);

  const list = el('div', null, '');
  list.setAttribute('data-testid', 'local-dir-browser-list');
  list.style.maxHeight = '300px';
  list.style.overflowY = 'auto';
  list.style.border = '1px solid var(--st-border)';
  list.style.borderRadius = 'var(--r-md)';
  list.style.padding = '4px';
  list.style.margin = '8px 0';

  const foot = el('div', null, 'st-graph-controls');
  foot.style.justifyContent = 'flex-end';
  const cancelBtn = el('button', '取消', 'st-btn');
  cancelBtn.type = 'button';
  cancelBtn.setAttribute('data-testid', 'local-dir-browser-cancel');
  cancelBtn.addEventListener('click', () => overlay.remove());
  const pickBtn = el('button', '选择当前文件夹', 'st-btn st-btn-primary');
  pickBtn.type = 'button';
  pickBtn.setAttribute('data-testid', 'local-dir-browser-select');
  pickBtn.disabled = true;
  foot.append(cancelBtn, pickBtn);

  let currentPath = '';
  let lastListing = null;
  let homePath = '';
  let projectRoot = '';

  const load = async targetPath => {
    list.replaceChildren(el('div', '正在读取文件夹…', 'st-muted-xs'));
    pickBtn.disabled = true;
    pickBtn.textContent = '选择当前文件夹';
    try {
      const res = await apiJsonWithSilentCsrf('/api/studio/repos/browse-directory', targetPath ? { path: targetPath } : {});
      currentPath = res.path || '';
      lastListing = res;
      homePath = res.homePath || '';
      projectRoot = res.projectRoot || '';
      cur.value = currentPath;
      upBtn.disabled = !res.parent;
      upBtn.onclick = () => { if (res.parent) void load(res.parent); };
      list.replaceChildren();
      if (!Array.isArray(res.entries) || res.entries.length === 0) {
        list.append(el('div', '这个文件夹下没有子文件夹，可直接选择当前文件夹。', 'st-muted-xs'));
      } else {
        for (const entry of res.entries) {
          const isDir = entry.kind === 'dir';
          const item = el(isDir ? 'button' : 'div', `${isDir ? '▸ ' : '  '}${entry.name}${isDir ? '' : '（文件）'}`, isDir ? 'st-btn st-btn-xs' : 'st-muted-xs');
          item.style.display = 'block';
          item.style.width = '100%';
          item.style.textAlign = 'left';
          item.style.margin = '2px 0';
          if (isDir) {
            item.type = 'button';
            item.setAttribute('data-testid', 'local-dir-browser-entry');
            item.title = '点击进入这个文件夹';
            item.addEventListener('click', () => { void load(entry.path); });
          }
          list.append(item);
        }
      }
      const folderName = currentPath.split(/[\\/]/).filter(Boolean).pop() || currentPath;
      pickBtn.textContent = `选择文件夹「${folderName}」`;
      pickBtn.title = `将接入当前文件夹：${currentPath}`;
      pickBtn.disabled = false;
    } catch (err) {
      lastListing = null;
      pickBtn.disabled = true;
      pickBtn.textContent = '选择当前文件夹';
      list.replaceChildren(el('div', err?.message || '读取文件夹失败，请检查路径后重试。', 'st-muted-xs'));
    }
  };
  const go = () => { const value = String(cur.value || '').trim(); if (value) void load(value); };
  goBtn.addEventListener('click', go);
  cur.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); go(); } });
  homeBtn.addEventListener('click', () => { if (homePath) void load(homePath); });
  projectBtn.addEventListener('click', () => { if (projectRoot) void load(projectRoot); });
  pickBtn.addEventListener('click', () => {
    if (!lastListing?.ok || !currentPath) return;
    if (typeof onPick === 'function') onPick(currentPath);
    overlay.remove();
  });

  dialog.append(
    head,
    el('p', '仅读取文件夹与文件名用来辨认位置，不会打开任何文件内容。可直接粘贴路径，也可从列表逐级进入。', 'st-muted-xs'),
    pathRow,
    quickRow,
    list,
    foot,
  );
  overlay.append(dialog);
  overlay.addEventListener('click', ev => { if (ev.target === overlay) overlay.remove(); });
  document.body.append(overlay);
  void load(initialPath);
}
