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
// 顶栏执行引擎胶囊、上下文提示条与仓库摘要渲染

import { deriveCanonicalProfileRoleLabel } from '../../human-semantic-summary.mjs';
import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import { GLOSSARY } from '../tooltips.mjs';
import {
  createStatusDotNode,
  stripUiEmoji,
} from '../tri-shell-state.mjs';
import {
  appActions,
  countRepoProgress,
  el,
  isDemoMode,
  state,
} from './state-and-dom.mjs';

function mapExplicitEngineCliName(rawHostId) {
  const clean = String(rawHostId || '').trim().toLowerCase();
  if (!clean || clean === 'auto') return '';
  if (clean.includes('claude')) return 'Claude Code';
  if (clean.includes('codex')) return 'Codex';
  if (clean.includes('kimi')) return 'Kimi Code';
  if (clean.includes('deepseek') || clean === 'dsh') return 'DeepSeek 助手';
  if (clean.includes('antigravity') || clean === 'agy') return 'Antigravity';
  return String(rawHostId);
}

export function resolveEnvPillEngineText(envData) {
  if (!envData) return '检测中…';
  const pre = envData.preEntryReadiness || null;
  const preReady = Array.isArray(pre?.availableCliHosts) ? pre.availableCliHosts.filter(h => h && (h.hostId || h.id)) : [];
  const hosts = Array.isArray(pre?.cliHosts) && pre.cliHosts.length > 0
    ? pre.cliHosts
    : (Array.isArray(envData.availableHosts) ? envData.availableHosts : []);
  const readyCliHosts = preReady.length > 0
    ? preReady
    : hosts.filter(h => h && (h.available || h.ready));
  const preferred = envData.preferredHostId || 'auto';
  const effective = envData.effectiveHostId || null;
  const firstReadyCli = readyCliHosts[0] || null;
  const firstReadyCliId = firstReadyCli ? (firstReadyCli.hostId || firstReadyCli.id) : null;
  const activeId = (effective && effective !== 'auto') ? effective : firstReadyCliId;

  if (preferred === 'auto') {
    if (activeId) {
      return `自动 (${mapExplicitEngineCliName(activeId) || activeId})`;
    }
    return '未检测到 CLI';
  }
  const explicitLabel = mapExplicitEngineCliName(preferred);
  const preferredReady = readyCliHosts.some(h => (h?.hostId || h?.id) === preferred);
  if (!activeId && !preferredReady && pre?.hasAvailableCli === false) {
    return '未检测到 CLI';
  }
  return explicitLabel || (activeId ? mapExplicitEngineCliName(activeId) : '未检测到 CLI');
}

export function renderEnvPill() {
  const pillBtn = typeof document !== 'undefined' ? document.getElementById('studioEnvPillBtn') : null;
  if (!pillBtn) return;
  const curRepo = state.repos.find(r => r.id === state.repoId);
  const activeName = curRepo ? (curRepo.displayName || curRepo.name) : '未打开项目';
  const envData = state.env || state.envState || null;
  const effectiveEnv = envData
    ? { ...envData, activeProjectName: curRepo ? activeName : (envData.activeProjectName || activeName) }
    : { activeProjectName: activeName };
  const explicitEngineName = resolveEnvPillEngineText(envData);
  const hasActiveRepo = Boolean(curRepo);
  const isCopyWritable = hasActiveRepo && appActions.isCleanShellActive() && state.snap?.configStatus === 'unconfigured';
  const writableBool = (effectiveEnv.writable ?? state.writable) !== false;
  const rwLabel = !hasActiveRepo
    ? '未打开项目'
    : (writableBool ? (isCopyWritable ? '原文件只读' : '可写') : '只读');
  const fullRwTitle = !hasActiveRepo
    ? '当前未打开任何项目目录，原始磁盘文件保持只读零改动'
    : (writableBool
      ? (isCopyWritable ? '原始文件夹保持只读零改动（确认写入前绝不改动原文件）' : '可写')
      : '只读');

  pillBtn.style.position = '';
  pillBtn.replaceChildren();

  const srProj = el('span', `${activeName} | `, 'st-sr-only');
  const railIconWrap = el('span', null, 'st-rail-icon st-env-rail-icon');
  railIconWrap.setAttribute('aria-hidden', 'true');
  const svgNs = 'http://www.w3.org/2000/svg';
  const railSvg = document.createElementNS(svgNs, 'svg');
  railSvg.setAttribute('width', '15');
  railSvg.setAttribute('height', '15');
  railSvg.setAttribute('viewBox', '0 0 24 24');
  railSvg.setAttribute('fill', 'none');
  railSvg.setAttribute('stroke', 'currentColor');
  railSvg.setAttribute('stroke-width', '1.5');
  railSvg.setAttribute('stroke-linecap', 'round');
  railSvg.setAttribute('stroke-linejoin', 'round');
  railSvg.setAttribute('aria-hidden', 'true');
  for (const [tag, attrs] of [
    ['rect', { x: '3', y: '4', width: '18', height: '16', rx: '2.5' }],
    ['polyline', { points: '7.5 9.5 10.5 12 7.5 14.5' }],
    ['line', { x1: '12.5', y1: '14.5', x2: '16.5', y2: '14.5' }],
  ]) {
    const shape = document.createElementNS(svgNs, tag);
    for (const [k, v] of Object.entries(attrs)) shape.setAttribute(k, v);
    railSvg.append(shape);
  }
  const railDot = el('span', null, 'st-env-dot st-env-collapsed-dot');
  railDot.setAttribute('aria-hidden', 'true');
  railIconWrap.append(railSvg);
  const railShortLbl = el('span', '引擎', 'st-rail-short-label');
  railShortLbl.setAttribute('aria-hidden', 'true');

  // P1-4: 展开态把「执行引擎：名称 + 切换引擎 ▾」放在顶行，把「副本可写 / 公网自动脱敏」只读状态徽章清晰分置到底行解耦
  const topRow = el('span', null, 'st-env-pill-top');
  const titleEl = el('span', null, 'st-env-pill-title');
  const engineEl = el('span', explicitEngineName, 'st-env-pill-engine');
  engineEl.title = `当前执行引擎：${explicitEngineName}`;
  titleEl.append(el('span', null, 'st-env-dot'), el('span', '执行引擎：'), engineEl);
  const actionsEl = el('span', null, 'st-env-pill-actions');
  const switchSeg = el('span', '切换引擎 ▾', 'st-env-pill-seg is-switch');
  actionsEl.append(switchSeg);
  topRow.append(titleEl, actionsEl);

  const curSecTier = state.navState?.securityTier === 'intranet' ? 'intranet' : 'public';
  const tierLabel = curSecTier === 'intranet' ? '内网直连' : '公网自动脱敏';
  const tierSeg = el('span', tierLabel, `st-env-pill-seg is-tier is-${curSecTier}`);
  tierSeg.setAttribute('data-testid', 'env-pill-tier-badge');
  tierSeg.title = curSecTier === 'intranet' ? '数据不出内网（直连私密模型）' : '外发公网前自动识别并脱敏替换';

  const rwSeg = el('span', rwLabel, 'st-env-pill-seg is-rw');
  rwSeg.title = fullRwTitle;

  const bottomRow = el('span', null, 'st-env-pill-bottom');
  bottomRow.append(rwSeg, tierSeg);

  pillBtn.append(srProj, railDot, railIconWrap, railShortLbl, topRow, bottomRow);
  pillBtn.title = `${activeName} | 执行引擎：${explicitEngineName} | ${tierLabel} | ${fullRwTitle} (⌘,)`;
  pillBtn.setAttribute('aria-expanded', String(Boolean(state.envPopoverOpen)));
  const collapsedBtn = typeof document !== 'undefined' ? document.getElementById('sidebarCollapsedEnvBtn') : null;
  if (collapsedBtn) {
    collapsedBtn.title = `${activeName} | 执行引擎：${explicitEngineName} | ${tierLabel} | ${fullRwTitle} (⌘,)`;
    collapsedBtn.setAttribute('aria-expanded', String(Boolean(state.envPopoverOpen)));
  }
  const warnMsg = appActions.computeEnvRailWarning();
  const hasHealthy = Boolean(envData) && !warnMsg;
  pillBtn.classList?.toggle?.('is-warning', Boolean(warnMsg));
  pillBtn.classList?.toggle?.('is-healthy', hasHealthy);
  pillBtn.dataset.envHealth = warnMsg ? 'warning' : (hasHealthy ? 'healthy' : 'unknown');
}

export function renderTopContextBars() {
  renderEnvPill();
  appActions.syncFirstRunOnboardingBar();
  appActions.syncDevModeReturnBar();
  const copyBanner = document.getElementById('workspaceCopyBanner');
  if (copyBanner) {
    const showIsolation = Boolean(
      state.bootLoaded
      && state.cleanTab !== 'guide'
      && (isDemoMode || state.snap?.configStatus === 'unconfigured'),
    );
    copyBanner.hidden = !showIsolation;
    copyBanner.classList.toggle('hidden', !showIsolation);
  }
  const roBar = document.getElementById('st-readonly-bar');
  if (!roBar) return;
  const nav = state.navState;
  const isLocked = nav?.consumerLockMode === 'locked_consumer';
  const isColleague = Boolean(nav && (nav.entryRole === 'colleague' || nav.previewRole === 'colleague'));
  const canExitColleaguePreview = Boolean(
    nav
    && nav.previewRole === 'colleague'
    && nav.entryRole !== 'colleague'
    && !isLocked,
  );
  if (!state.writable) {
    roBar.classList.remove('is-colleague-info');
    roBar.replaceChildren(el('span', '当前工作台处于只读浏览模式（--readonly）：项目写入、审批签收与批注已锁定，可逐篇阅读方案文档、检索内容并记录本地返工清单。'));
    roBar.hidden = false;
  } else if (isLocked) {
    roBar.classList.add('is-colleague-info');
    roBar.replaceChildren(el('span', '当前处于同事使用模式（只读锁定）：仅可运行已发布正式工具或导出脱敏反馈，不会修改任何规则与配置。'));
    roBar.hidden = false;
  } else if (isColleague) {
    roBar.classList.add('is-colleague-info');
    const nodes = [
      el('span', '当前处于同事使用模式（只读保护）：仅可运行已发布工具，不会修改任何规则或配置。'),
    ];
    if (canExitColleaguePreview) {
      const exitBtn = el('button', '退出同事预览', 'st-btn st-btn-xs');
      exitBtn.type = 'button';
      exitBtn.setAttribute('data-testid', 'readonly-exit-colleague-preview-btn');
      exitBtn.addEventListener('click', () => {
        if (!state.navState || state.navState.entryRole === 'colleague' || state.navState.consumerLockMode === 'locked_consumer') return;
        state.navState.previewRole = 'author';
        if (appActions.isCleanShellActive()) {
          state.cleanTab = 'dialogue';
          appActions.syncCleanModuleTabs();
        }
        appActions.renderTriView();
      });
      nodes.push(exitBtn);
    }
    roBar.replaceChildren(...nodes);
    roBar.hidden = false;
  } else {
    roBar.classList.remove('is-colleague-info');
    roBar.hidden = true;
  }
}

export function deriveCleanStandaloneRepoRoleLabel(profileCtx = null) {
  return deriveCanonicalProfileRoleLabel(profileCtx, '通用工程');
}

export function updateTopbarSummary() {
  const curRepo = state.repos.find(r => r.id === state.repoId);
  const isSynchronizing = Boolean(
    !state.bootLoaded
    || (curRepo && (!state.snap || state.snap.repoId !== curRepo.id)),
  );
  const stripMidDot = txt => String(txt ?? '').replace(/\s*\u00b7\s*/g, ' | ').replace(/\u00b7/g, ' ');
  document.getElementById('st-current-repo-name').textContent = curRepo
    ? stripMidDot(curRepo.displayName || curRepo.name)
    : (isSynchronizing ? '同步中…' : '未打开项目');

  const editMetaBtn = document.getElementById('st-edit-repo-meta-btn');
  if (editMetaBtn) editMetaBtn.hidden = !curRepo || isSynchronizing;

  const rolePair = document.getElementById('st-role-pair');
  const roleBadge = document.getElementById('st-repo-role-badge');
  const roleInfoSlot = document.getElementById('st-role-info-slot');
  const clearRoleActionAttrs = () => {
    if (!roleBadge) return;
    roleBadge.removeAttribute('role');
    roleBadge.removeAttribute('tabindex');
    roleBadge.removeAttribute('data-testid');
    roleBadge.removeAttribute('aria-expanded');
    roleBadge.classList.remove('is-active');
  };
  if (rolePair && roleBadge && curRepo && !isSynchronizing) {
    const isUnconf = state.snap?.configStatus === 'unconfigured';
    const rRole = isUnconf ? 'unconfigured' : (curRepo.repoRole || 'standalone');
    const pCtx = state.snap?.profileContext || null;
    const declaredSpecs = Array.isArray(pCtx?.declaredSpecs) ? pCtx.declaredSpecs : [];
    const canSwitchProfileFromTopbar = Boolean(
      appActions.isCleanShellActive()
      && !isUnconf
      && state.writable
      && !appActions.isCleanReadOnlyConsumer(),
    );
    const isProfileDrawerActive = Boolean(
      canSwitchProfileFromTopbar
      && state.cleanTab === 'dialogue'
      && ensureCleanShellState(state).dialogue?.activeToolDrawer === 'profiles',
    );
    if (appActions.isCleanShellActive()) {
      const cleanRoleLabel = isUnconf
        ? '待梳理本地目录'
        : (rRole === 'portfolio' ? '总规划项目' : (rRole === 'subproject' ? '独立模块' : deriveCleanStandaloneRepoRoleLabel(pCtx)));
      roleBadge.textContent = canSwitchProfileFromTopbar
        ? `${cleanRoleLabel} ${isProfileDrawerActive ? '▴' : '▾'}`
        : cleanRoleLabel;
      roleBadge.title = [
        canSwitchProfileFromTopbar ? (isProfileDrawerActive ? '点击收起画像调整并返回原页面' : '点击切换项目画像、启用制品类型或接入自定义领域画像包') : '',
        declaredSpecs.length > 0 ? `画像包：${declaredSpecs.join(' + ')}` : '',
        GLOSSARY[`role:${rRole}`]?.short || curRepo.repoRoleLabel || cleanRoleLabel,
      ].filter(Boolean).join(' | ');
    } else {
      roleBadge.textContent = isUnconf ? '待收编本地目录' : (curRepo.repoRoleLabel || '单项目仓');
      roleBadge.title = GLOSSARY[`role:${rRole}`]?.short || '';
    }
    const baseRoleTone = isUnconf || rRole === 'portfolio' ? 'st-badge-amber' : (rRole === 'subproject' ? 'st-badge-emerald' : 'st-badge-zinc');
    if (canSwitchProfileFromTopbar) {
      roleBadge.className = `st-badge ${baseRoleTone} is-action-badge${isProfileDrawerActive ? ' is-active' : ''}`;
      roleBadge.setAttribute('role', 'button');
      roleBadge.tabIndex = 0;
      roleBadge.setAttribute('aria-expanded', String(isProfileDrawerActive));
      roleBadge.setAttribute('data-testid', 'topbar-profile-switch-badge');
    } else {
      clearRoleActionAttrs();
      roleBadge.className = `st-badge ${baseRoleTone}`;
    }
    if (roleInfoSlot) {
      roleInfoSlot.replaceChildren();
    }
    rolePair.hidden = false;
  } else if (rolePair) {
    clearRoleActionAttrs();
    rolePair.hidden = true;
  }

  const lockBadge = document.getElementById('st-repo-lock-badge');
  const lockInfoSlot = document.getElementById('st-lock-info-slot');
  const clearLockActionAttrs = () => {
    lockBadge.removeAttribute('role');
    lockBadge.removeAttribute('tabindex');
    lockBadge.removeAttribute('data-testid');
  };
  if (isSynchronizing) {
    clearLockActionAttrs();
    lockBadge.textContent = '同步中…';
    lockBadge.className = 'st-badge st-badge-zinc';
    lockBadge.title = '';
  } else if (state.repos.length === 0) {
    clearLockActionAttrs();
    lockBadge.textContent = '空工作区';
    lockBadge.className = 'st-badge st-badge-zinc';
    lockBadge.title = '';
  } else if (state.snap?.configStatus === 'unconfigured') {
    lockBadge.textContent = '待初始化追溯配置';
    lockBadge.className = 'st-badge st-badge-amber is-action-badge';
    lockBadge.setAttribute('role', 'button');
    lockBadge.tabIndex = 0;
    lockBadge.setAttribute('data-testid', 'topbar-init-trace-badge');
    lockBadge.title = '当前为尚未创建追溯配置的本地目录，点击前往初始化配置（原目录保持只读）';
  } else if (state.snap?.versionLock) {
    clearLockActionAttrs();
    const vl = state.snap.versionLock;
    const rawLockLabel = stripUiEmoji(vl.badgeLabel || '').replace(/\s*\u00b7\s*/g, ' | ').replace(/\u00b7/g, ' ');
    if (appActions.isCleanShellActive()) {
      if (vl.status === 'fresh') {
        lockBadge.replaceChildren(createStatusDotNode(document, 'emerald'), el('span', '追溯已同步'));
      } else if (vl.status === 'stale' || Number(vl.issueCount || 0) > 0) {
        lockBadge.replaceChildren(createStatusDotNode(document, 'amber'), el('span', `待同步对齐 (${Number(vl.issueCount || 0)})`));
      } else {
        lockBadge.textContent = rawLockLabel || '待核实';
      }
      lockBadge.title = [
        rawLockLabel,
        '文档与代码的追溯指纹锁（traceability-version-lock.json），非 npm/pip 依赖锁文件',
        GLOSSARY.versionLock?.short,
      ].filter(Boolean).join(' | ');
    } else {
      lockBadge.textContent = rawLockLabel || vl.badgeLabel;
      lockBadge.title = [
        rawLockLabel,
        '文档与代码的追溯指纹锁（traceability-version-lock.json），非 npm/pip 依赖锁文件',
        GLOSSARY.versionLock?.short,
      ].filter(Boolean).join(' | ');
    }
    lockBadge.className = `st-badge st-badge-${vl.badgeTone || 'zinc'}`;
  } else if (curRepo) {
    clearLockActionAttrs();
    const curVlLabel = (stripUiEmoji(curRepo.versionLockLabel || '') || '待核实').replace(/\s*\u00b7\s*/g, ' | ').replace(/\u00b7/g, ' ');
    lockBadge.textContent = curVlLabel;
    lockBadge.className = 'st-badge st-badge-zinc';
    lockBadge.title = curVlLabel;
  }
  if (lockInfoSlot) {
    lockInfoSlot.replaceChildren();
  }

  const isSoftSyncing = Boolean(state.repoSyncing && curRepo && state.snap && state.snap.repoId === curRepo.id);
  if (lockBadge) lockBadge.classList.toggle('is-syncing', isSoftSyncing);
  const pText = document.getElementById('st-progress-text');
  const pCap = document.getElementById('st-progress-capsule');
  const pPair = document.getElementById('st-progress-pair');
  if (isSynchronizing && !isSoftSyncing) {
    const syncStr = '审阅进度：同步中…';
    pText.textContent = syncStr;
    if (pCap) pCap.title = syncStr;
    if (pPair) pPair.hidden = !curRepo;
  } else if (curRepo) {
    const p = countRepoProgress(curRepo);
    const hasActiveReview = p.reviewing > 0 || p.unresolvedAnnotations > 0;
    const summaryStr = (appActions.isCleanShellActive() && p.approved === 0 && p.changes === 0 && !hasActiveReview)
      ? `审阅：待开始 (0/${p.total})`
      : (hasActiveReview && p.approved === 0 && p.changes === 0
        ? `审阅中（已审 ${p.decided}/${p.total} | 待解决 ${p.unresolvedAnnotations || p.reviewing} 条）`
        : `审阅：已通过 ${p.approved}/${p.total}${p.changes > 0 ? ` | 需改 ${p.changes}` : ''}${p.unresolvedAnnotations > 0 ? ` | 待解决 ${p.unresolvedAnnotations} 条` : ''}`);
    const fullDetailStr = `审阅进度：已通过 ${p.approved} | 审阅中 ${p.reviewing} | 未解决批注 ${p.unresolvedAnnotations} | 需修改 ${p.changes} | 暂缓 ${p.deferred} / 共 ${p.total} 项`;
    pText.textContent = summaryStr;
    if (pCap) pCap.title = `${fullDetailStr}；点击展开全部受管仓库汇总验收单`;
    if (pPair) pPair.hidden = appActions.isCleanShellActive() && p.total === 0;
  } else {
    const emptyStr = appActions.isCleanShellActive() ? '审阅：待开始 (0/0)' : '审阅：已通过 0/0';
    const fullEmptyStr = '审阅进度：已通过 0 | 审阅中 0 | 需修改 0 | 暂缓 0 / 共 0 项';
    pText.textContent = emptyStr;
    if (pCap) pCap.title = `${fullEmptyStr}；点击展开全部受管仓库汇总验收单`;
    if (pPair) pPair.hidden = appActions.isCleanShellActive();
  }
  const progInfoSlot = document.getElementById('st-progress-info-slot');
  if (progInfoSlot) {
    progInfoSlot.replaceChildren();
  }
  renderEnvPill();
}
