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
  MACRO_STAGE_TO_CLEAN_TAB,
  appActions,
  countRepoProgress,
  el,
  isDemoMode,
  state,
} from './state-and-dom.mjs';
import { renderTopbarReviewRunPill } from './review-run-banner.mjs';
import { syncConsumerZeroDomGuard } from './onboarding-shell-mode.mjs';

function syncTopbarRepoCreateImportButtons() {
  if (typeof document === 'undefined') return;
  const roConsumer = Boolean(appActions.isCleanReadOnlyConsumer?.());
  if (roConsumer) return;
  const wizBtn = document.getElementById('st-wizard-repo-btn');
  if (wizBtn) {
    wizBtn.disabled = !state.writable;
    wizBtn.title = state.writable ? '从模板向导新建项目' : '当前处于只读浏览模式（--readonly），禁止新建项目';
  }
  const addBtn = document.getElementById('st-add-repo-btn');
  if (addBtn) {
    addBtn.disabled = !state.writable;
    addBtn.title = state.writable ? '打开并导入本地已有项目或目录' : '当前处于只读浏览模式（--readonly），禁止导入本地项目';
  }
}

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
  pillBtn.setAttribute('aria-label', `${activeName}，执行引擎：${explicitEngineName}，切换引擎，${rwLabel}，${tierLabel}`);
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
  if (typeof document !== 'undefined') syncConsumerZeroDomGuard(document);
  syncTopbarRepoCreateImportButtons();
  renderEnvPill();
  renderTopbarHealthLight();
  syncTopbarOverflowMenu();
  appActions.syncFirstRunOnboardingBar();
  appActions.syncDevModeReturnBar();
  const copyBanner = typeof document !== 'undefined' ? document.getElementById('workspaceCopyBanner') : null;
  if (copyBanner) {
    const showIsolation = Boolean(
      state.bootLoaded
      && !appActions.isCleanReadOnlyConsumer?.()
      && state.cleanTab !== 'guide'
      && (isDemoMode || state.snap?.configStatus === 'unconfigured'),
    );
    copyBanner.hidden = !showIsolation;
    copyBanner.classList.toggle('hidden', !showIsolation);
  }
  const roBar = typeof document !== 'undefined' ? document.getElementById('st-readonly-bar') : null;
  if (!roBar) {
    if (typeof document !== 'undefined') syncConsumerZeroDomGuard(document);
    return;
  }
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
  if (typeof document !== 'undefined') syncConsumerZeroDomGuard(document);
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
  const curNameEl = typeof document !== 'undefined' ? document.getElementById('st-current-repo-name') : null;
  if (curNameEl) {
    curNameEl.textContent = curRepo
      ? stripMidDot(curRepo.displayName || curRepo.name)
      : (isSynchronizing ? '同步中…' : '未打开项目');
  }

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

  const lockBadge = typeof document !== 'undefined' ? document.getElementById('st-repo-lock-badge') : null;
  const lockInfoSlot = typeof document !== 'undefined' ? document.getElementById('st-lock-info-slot') : null;
  const clearLockActionAttrs = () => {
    if (!lockBadge) return;
    lockBadge.removeAttribute('role');
    lockBadge.removeAttribute('tabindex');
    lockBadge.removeAttribute('data-testid');
  };
  if (!lockBadge) {
    clearLockActionAttrs();
  } else if (isSynchronizing) {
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
    lockBadge.className = `st-badge st-badge-amber${state.writable ? ' is-action-badge' : ''}`;
    lockBadge.setAttribute('role', 'button');
    lockBadge.tabIndex = 0;
    lockBadge.setAttribute('data-testid', 'topbar-init-trace-badge');
    lockBadge.title = state.writable
      ? '当前为尚未创建追溯配置的本地目录，点击前往初始化配置（原目录保持只读）'
      : '当前处于只读浏览模式（--readonly），无法初始化追溯配置';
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
    if (pText) pText.textContent = syncStr;
    if (pCap) pCap.title = syncStr;
    if (pPair) pPair.hidden = appActions.isCleanShellActive() || !curRepo;
  } else if (curRepo) {
    const p = countRepoProgress(curRepo);
    const hasActiveReview = p.reviewing > 0 || p.unresolvedAnnotations > 0;
    const hasBaseline = Number(p.baselineTotal || 0) > 0;
    const summaryStr = (hasBaseline && p.total === 0 && !p.hasUnreviewedBlocking)
      ? `本轮无待审 | 基线 ${p.baselineTotal} 篇`
      : ((appActions.isCleanShellActive() && p.approved === 0 && p.changes === 0 && !hasActiveReview)
        ? `审阅：待开始 (0/${p.total})${hasBaseline ? ` | 基线 ${p.baselineTotal}` : ''}`
        : (hasActiveReview && p.approved === 0 && p.changes === 0
          ? `审阅中（已审 ${p.decided}/${p.total} | 待解决 ${p.unresolvedAnnotations || p.reviewing} 条）`
          : `审阅：已通过 ${p.approved}/${p.total}${p.changes > 0 ? ` | 需改 ${p.changes}` : ''}${p.unresolvedAnnotations > 0 ? ` | 待解决 ${p.unresolvedAnnotations} 条` : ''}${hasBaseline ? ` | 基线 ${p.baselineTotal}` : ''}`));
    const fullDetailStr = `审阅进度：本轮已通过 ${p.approved} | 审阅中 ${p.reviewing} | 未解决批注 ${p.unresolvedAnnotations} | 需修改 ${p.changes} | 暂缓 ${p.deferred} / 本轮共 ${p.total} 项${hasBaseline ? `（另有已锁码历史基线 ${p.baselineTotal} 篇、测试/契约参考 ${p.referenceTotal || 0} 篇）` : ''}`;
    if (pText) pText.textContent = summaryStr;
    if (pCap) pCap.title = `${fullDetailStr}；点击展开全部受管仓库汇总验收单`;
    if (pPair) pPair.hidden = appActions.isCleanShellActive();
  } else {
    const emptyStr = appActions.isCleanShellActive() ? '审阅：待开始 (0/0)' : '审阅：已通过 0/0';
    const fullEmptyStr = '审阅进度：已通过 0 | 审阅中 0 | 需修改 0 | 暂缓 0 / 共 0 项';
    if (pText) pText.textContent = emptyStr;
    if (pCap) pCap.title = `${fullEmptyStr}；点击展开全部受管仓库汇总验收单`;
    if (pPair) pPair.hidden = appActions.isCleanShellActive();
  }
  const progInfoSlot = document.getElementById('st-progress-info-slot');
  if (progInfoSlot) {
    renderTopbarReviewRunPill(document, progInfoSlot, {
      run: state.activeReviewRunByRepo?.[curRepo?.id] || null,
      onOpenReview: () => appActions.switchCleanTab?.('requirements'),
    });
  }
  syncTopbarRepoCreateImportButtons();
  renderEnvPill();
  renderTopbarHealthLight();
  syncTopbarOverflowMenu();
  if (typeof document !== 'undefined') syncConsumerZeroDomGuard(document);
}

function collectTopbarHealthIssues(curRepo) {
  const issues = [];
  const envData = state.env || state.envState || null;
  const envWarn = appActions.computeEnvRailWarning?.() || '';
  const authStatus = Number(envData?.lastAuthStatus || envData?.authStatus || 0);
  const authFailed = Boolean(envData?.authError || envData?.authExpired || authStatus === 401);
  const quotaExhausted = Boolean(envData?.quotaExhausted || envData?.rateLimited);
  const noCli = Boolean(envData?.preEntryReadiness?.hasAvailableCli === false);
  if (authFailed || quotaExhausted || noCli || envWarn) {
    const title = authFailed
      ? '引擎鉴权已失效 (401)'
      : (quotaExhausted
        ? '当前引擎额度已耗尽'
        : (noCli ? '未检测到可用执行引擎' : '执行引擎存在异常告警'));
    const detail = String(envData?.authError || envWarn || '请前往左下角执行引擎浮层检查连接或切换可用引擎。');
    issues.push({
      id: 'engine',
      priority: 1,
      severity: (authFailed || quotaExhausted || noCli) ? 'blocker' : 'warn',
      title,
      detail,
      ctaLabel: '切换引擎',
      onJump: () => {
        closeTopbarHealthPopover();
        if (!state.envPopoverOpen) appActions.toggleEnvPopover?.();
      },
    });
  }

  if (curRepo && state.snap?.repoId === curRepo.id) {
    const prog = countRepoProgress(curRepo);
    if (prog.hasUnreviewedBlocking || prog.blockingCount > 0 || prog.missingIndependentReceiptCount > 0) {
      const countNum = prog.blockingCount || prog.unresolvedAnnotations || prog.missingIndependentReceiptCount || 1;
      const missingIndep = Number(prog.missingIndependentReceiptCount || 0);
      issues.push({
        id: 'review',
        priority: 2,
        severity: 'blocker',
        title: `阶段② ${countNum} 篇文档待人工审阅`,
        detail: missingIndep > 0
          ? `含 ${missingIndep} 篇尚缺异构独立复核归档，完成后方可推进开发与发布。待审文档数与需求行的「验证进度」是两套独立统计。`
          : '这里统计的是尚未完成人工审阅的文档数，与需求行的「验证进度」是两套独立统计。完成逐篇审阅并清零未解决批注后方可推进后续阶段。',
        ctaLabel: '前往阶段②审阅',
        onJump: () => {
          closeTopbarHealthPopover();
          ensureCleanShellState(state).requirements.subView = 'review';
          appActions.switchCleanTab?.('requirements');
        },
      });
    }
  }

  const lp = state.bootLoaded ? appActions.getEffectiveLifecycleProgress?.() : null;
  const reworkStages = Array.isArray(lp?.macroStages)
    ? lp.macroStages.filter(s => s && s.status === 'rework')
    : [];
  const dualAssets = Array.isArray(state.v8?.dualTrackAssets) ? state.v8.dualTrackAssets : [];
  const publishedRework = dualAssets.filter(a => Number(a?.publishedReturnedCount || 0) > 0 || a?.publishedStatus === 'rework');
  const draftRework = dualAssets.filter(a => Number(a?.draftReturnedCount || 0) > 0 || a?.draftStatus === 'rework');
  if (publishedRework.length > 0) {
    issues.push({
      id: 'rework-published',
      priority: 3,
      severity: 'warn',
      title: `正式版轨道返工告警 (${publishedRework.length})`,
      detail: '线上正式版存在待处理退回样本，请独立核对并避免影响同事使用。',
      ctaLabel: '查看正式版',
      onJump: () => {
        closeTopbarHealthPopover();
        appActions.switchCleanTab?.('release');
      },
    });
  }
  if (draftRework.length > 0) {
    issues.push({
      id: 'rework-draft',
      priority: 3,
      severity: 'warn',
      title: `草稿轨道返工告警 (${draftRework.length})`,
      detail: '迭代草稿轨道存在待修复返工项，可先在草稿内修正后重测。',
      ctaLabel: '查看草稿',
      onJump: () => {
        closeTopbarHealthPopover();
        appActions.switchCleanTab?.('release');
      },
    });
  }
  if (reworkStages.length > 0 && publishedRework.length === 0 && draftRework.length === 0) {
    const firstStage = reworkStages[0];
    issues.push({
      id: `rework-${firstStage.id}`,
      priority: 3,
      severity: 'warn',
      title: `流程返工告警 (${reworkStages.length})`,
      detail: String(firstStage.reason || '上游内容已更新，请核对受影响阶段并重新确认。'),
      ctaLabel: '定位返工',
      onJump: () => {
        closeTopbarHealthPopover();
        const targetTab = MACRO_STAGE_TO_CLEAN_TAB[firstStage.id] || 'requirements';
        appActions.switchCleanTab?.(targetTab);
      },
    });
  }

  const ts = state._cleanShell?.tests || null;
  const severeBlockers = Number(
    ts?.severeBlockerCount
    ?? state.snap?.testSummary?.severeBlockerCount
    ?? lp?.threeTruthGate?.severeBlockerCount
    ?? 0,
  );
  const failedTests = ts?.runStatus === 'failed' || state.snap?.testSummary?.verdict === 'FAIL';
  if (severeBlockers > 0 || failedTests) {
    issues.push({
      id: 'tests',
      priority: 4,
      severity: 'blocker',
      title: severeBlockers > 0 ? `阶段④ 严重阻塞 (${severeBlockers})` : '阶段④ 验证存在未通过项',
      detail: '请前往阶段④查看失败用例详情、执行一键派修或补充复核证据。',
      ctaLabel: '前往阶段④',
      onJump: () => {
        closeTopbarHealthPopover();
        appActions.switchCleanTab?.('tests');
      },
    });
  }

  const vl = state.snap?.versionLock || null;
  if (curRepo && state.snap?.repoId === curRepo.id && vl && (vl.status === 'stale' || Number(vl.issueCount || 0) > 0)) {
    const issueCount = Number(vl.issueCount || 0);
    issues.push({
      id: 'version-lock',
      priority: 5,
      severity: 'warn',
      title: issueCount > 0 ? `版本锁待同步对齐 (${issueCount})` : '版本锁存在漂移',
      detail: '文档与代码的追溯指纹锁已滞后，请一键刷新关联锁以恢复同步。',
      ctaLabel: '一键同步关联',
      onJump: () => {
        closeTopbarHealthPopover();
        appActions.openExecDrawer?.({ actionId: 'lock_refresh' });
      },
    });
  }

  issues.sort((a, b) => a.priority - b.priority);
  return issues;
}

export function closeTopbarHealthPopover() {
  state.healthPopoverOpen = false;
  if (typeof document === 'undefined') return;
  const pop = document.getElementById('st-topbar-health-popover');
  const btn = document.getElementById('st-topbar-health-btn');
  if (pop) pop.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

export function renderTopbarHealthLight() {
  if (typeof document === 'undefined') return;
  const btn = document.getElementById('st-topbar-health-btn');
  const pop = document.getElementById('st-topbar-health-popover');
  if (!btn || !pop) return;

  const isRoConsumer = Boolean(appActions.isCleanReadOnlyConsumer?.());
  const wrap = btn.closest('.st-topbar-health-wrap');
  if (wrap) wrap.hidden = isRoConsumer;
  if (isRoConsumer) {
    closeTopbarHealthPopover();
    return;
  }

  const curRepo = state.repos.find(r => r.id === state.repoId) || null;
  const isSyncing = Boolean(!state.bootLoaded || (curRepo && (!state.snap || state.snap.repoId !== curRepo.id)));
  const issues = isSyncing ? [] : collectTopbarHealthIssues(curRepo);
  const topIssue = issues[0] || null;
  const healthState = isSyncing
    ? 'syncing'
    : (!topIssue ? 'ready' : (topIssue.severity === 'blocker' ? 'blocker' : 'warn'));

  btn.dataset.healthState = healthState;
  btn.classList.toggle('is-syncing', healthState === 'syncing');
  btn.classList.toggle('is-ready', healthState === 'ready');
  btn.classList.toggle('is-warn', healthState === 'warn');
  btn.classList.toggle('is-blocker', healthState === 'blocker');
  btn.setAttribute('aria-expanded', String(Boolean(state.healthPopoverOpen)));

  const dot = el('span', null, 'st-topbar-health-dot');
  dot.setAttribute('aria-hidden', 'true');
  const shortLabel = isSyncing
    ? ''
    : (!topIssue ? '' : (issues.length > 1 ? `${topIssue.title} +${issues.length - 1}` : topIssue.title));
  if (shortLabel) {
    btn.replaceChildren(dot, el('span', shortLabel));
  } else {
    btn.replaceChildren(dot);
  }
  const ariaMsg = isSyncing
    ? '项目健康状态检查中'
    : (!topIssue ? '项目健康状态正常（无阻断与告警）' : `${shortLabel}。项目健康状态（共 ${issues.length} 项）`);
  btn.setAttribute('aria-label', ariaMsg);
  btn.title = ariaMsg;

  let liveRegion = document.getElementById('st-topbar-health-live');
  if (!liveRegion && wrap) {
    liveRegion = el('span', '', 'st-sr-only');
    liveRegion.id = 'st-topbar-health-live';
    liveRegion.setAttribute('aria-live', 'polite');
    liveRegion.setAttribute('aria-atomic', 'true');
    wrap.append(liveRegion);
  }
  if (liveRegion && liveRegion.dataset.lastAnnounced !== ariaMsg) {
    liveRegion.dataset.lastAnnounced = ariaMsg;
    liveRegion.textContent = ariaMsg;
  }

  pop.hidden = !state.healthPopoverOpen;
  if (!state.healthPopoverOpen) return;

  pop.replaceChildren();
  const head = el('div', null, 'st-topbar-health-popover-head');
  head.append(
    el('span', issues.length > 0 ? `健康检查与待处理告警 (${issues.length})` : '项目健康状态'),
    el('span', healthState === 'ready' ? '全部正常' : (healthState === 'blocker' ? '存在阻断' : (healthState === 'warn' ? '需关注' : '同步中')), `st-badge st-badge-${healthState === 'ready' ? 'emerald' : (healthState === 'blocker' ? 'rose' : (healthState === 'warn' ? 'amber' : 'indigo'))}`),
  );
  pop.append(head);

  if (isSyncing) {
    pop.append(el('div', '正在同步当前项目状态与门禁检查，请稍候…', 'st-topbar-health-empty'));
    return;
  }
  if (issues.length === 0) {
    pop.append(el('div', '执行引擎、文档审阅、返工轨道、验证门禁与版本锁均正常，可直接推进下一阶段。', 'st-topbar-health-empty'));
    return;
  }

  const list = el('div', null, 'st-topbar-health-list');
  for (const issue of issues) {
    const row = el('div', null, `st-topbar-health-item is-${issue.severity}`);
    row.setAttribute('data-testid', `topbar-health-item-${issue.id}`);
    const copy = el('div', null, 'st-topbar-health-item-copy');
    copy.append(
      el('div', issue.title, 'st-topbar-health-item-title'),
      el('div', issue.detail),
    );
    const jumpBtn = el('button', issue.ctaLabel, 'st-btn st-btn-xs');
    jumpBtn.type = 'button';
    jumpBtn.setAttribute('data-testid', `topbar-health-jump-${issue.id}`);
    jumpBtn.addEventListener('click', () => issue.onJump());
    row.append(copy, jumpBtn);
    list.append(row);
  }
  pop.append(list);
}

export function closeTopbarOverflowMenu() {
  state.overflowMenuOpen = false;
  if (typeof document === 'undefined') return;
  const menu = document.getElementById('st-topbar-overflow-menu');
  const btn = document.getElementById('st-topbar-overflow-btn');
  if (menu) menu.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

export function syncTopbarOverflowMenu() {
  if (typeof document === 'undefined') return;
  const menu = document.getElementById('st-topbar-overflow-menu');
  const btn = document.getElementById('st-topbar-overflow-btn');
  if (!menu || !btn) return;
  menu.hidden = !state.overflowMenuOpen;
  btn.setAttribute('aria-expanded', String(Boolean(state.overflowMenuOpen)));

  const isRoConsumer = Boolean(appActions.isCleanReadOnlyConsumer?.());
  const curRepo = state.repos.find(r => r.id === state.repoId) || null;
  const isClean = Boolean(appActions.isCleanShellActive?.());
  const isGuide = isClean ? state.cleanTab === 'guide' : state.tab === 'guide';

  const themeBtn = document.getElementById('st-menu-theme-btn');
  if (themeBtn) {
    const isDark = document.documentElement?.dataset?.theme === 'dark';
    const lbl = themeBtn.querySelector('span');
    if (lbl) lbl.textContent = isDark ? '切换为亮色外观' : '切换为深色外观';
  }
  const onboardingBtn = document.getElementById('st-menu-onboarding-btn');
  if (onboardingBtn) onboardingBtn.hidden = isRoConsumer;
  const guideBtn = document.getElementById('st-menu-guide-btn');
  if (guideBtn) guideBtn.classList.toggle('is-active', isGuide);
  const exportBtn = document.getElementById('st-menu-export-report-btn');
  if (exportBtn) exportBtn.hidden = isRoConsumer;
  const metaBtn = document.getElementById('st-menu-repo-meta-btn');
  if (metaBtn) metaBtn.hidden = isRoConsumer || !curRepo;
  const devBtn = document.getElementById('st-menu-devmode-btn');
  if (devBtn) {
    devBtn.hidden = isRoConsumer;
    devBtn.classList.toggle('is-active', !isClean);
  }
  const verEl = document.getElementById('st-menu-studio-version');
  if (verEl) {
    if (isRoConsumer) {
      verEl.hidden = true;
    } else {
      verEl.hidden = false;
      verEl.textContent = state.studioVersion ? `Studio v${state.studioVersion}` : 'Studio 版本未知';
    }
  }
  const seps = menu.querySelectorAll('.st-topbar-overflow-sep');
  seps.forEach(sep => { sep.hidden = isRoConsumer; });
}
