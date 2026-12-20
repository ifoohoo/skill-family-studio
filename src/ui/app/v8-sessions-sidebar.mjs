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
// 左侧导航栏（极简三板块项目切换器、协作会话列表与传统模式真实项目/演示折叠区）

import {
  computeDisambiguatedLabels,
  formatEntityHoverTooltip,
  humanizeDocumentBaseTitle,
} from '../../human-semantic-summary.mjs';
import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import { activateSessionBucket } from '../clean-shell/dialogue-mod-composer-keys.mjs';
import { hasValidSelectedRepo } from '../clean-shell/shared-dom.mjs';
import { createDefaultTaskFleetState } from '../overview-ui.mjs';
import { createStatusDotNode } from '../tri-shell-state.mjs';
import {
  appActions,
  el,
  isDemoMode,
  sanitizeSidebarLabel,
  state,
} from './state-and-dom.mjs';
import {
  ensureV8State,
  openRealProjectInStudio,
} from './v8-sessions-state.mjs';
import {
  formatSidebarSessionHostBadge,
  formatSidebarSessionRoleBadge,
  isSidebarSessionPinned,
  loadStudioSessionsForRepo,
  openStudioSessionById,
  registerSidebarRefresh,
} from './v8-sessions-collab.mjs';
import { requestUnregisterRepo } from './v8-sessions-repos.mjs';

function shouldShowGlaf4CodeReviewButton(state, nav) {
  if (isDemoMode) return true;
  const repoId = state?.repoId ? String(state.repoId) : '';
  if (!repoId) return true;
  const repos = Array.isArray(state?.repos) ? state.repos : [];
  const activeRepo = repos.find(r => r && String(r.id) === repoId) || null;
  if (/^demo(?:$|[-_])/i.test(repoId)) return true;
  if (activeRepo && (activeRepo.repoRole === 'demo' || activeRepo.isDemo)) return true;
  const profileContext = state?.snap?.profileContext
    || state?.repoData?.profileContext
    || activeRepo?.profileContext
    || state?.profileContext
    || null;
  const signals = profileContext?.stackSignals
    || activeRepo?.stackSignals
    || state?.snap?.stackSignals
    || null;
  if (!activeRepo && !profileContext && !signals) return true;
  if (signals && typeof signals.hasJavaOrGlaf4 === 'boolean') return signals.hasJavaOrGlaf4;
  if (activeRepo?.hasJavaOrGlaf4 === true || activeRepo?.isJava === true) return true;
  const languages = Array.isArray(signals?.languages)
    ? signals.languages
    : (Array.isArray(activeRepo?.languages) ? activeRepo.languages : null);
  if (languages) return languages.some(lang => /java|glaf4/i.test(String(lang)));
  const stackLabel = String(activeRepo?.stack || activeRepo?.repoKind || activeRepo?.techStack || '');
  if (stackLabel) return /(?:^|[-_/ ])(java|glaf4)(?:$|[-_/ ])/i.test(stackLabel);
  if (nav && ['studio', 'code_review', 'itsm', 'travel'].includes(nav.activeScenario) && !activeRepo) return true;
  return false;
}

export function renderV8Sidebar() {
  if (typeof document === 'undefined') return;
  const nav = state.navState;
  const v8 = ensureV8State();
  const sidebar = document.getElementById('agentSidebar');
  const listsHost = document.getElementById('sidebarListsHost');
  const collapseBtn = document.getElementById('sidebarCollapseBtn');
  const newBtn = document.getElementById('newAssistantBtn');
  const importDirBtn = document.getElementById('sidebarImportDirBtn');
  const backBtn = document.getElementById('backToLauncherBtn');
  const offPill = document.getElementById('launcherOfflinePrivacyPill');
  const colPill = document.getElementById('colleaguePrivacyPill');
  const envPillWrap = document.querySelector('#agentSidebar .st-env-pill-wrap');
  if (!sidebar || !listsHost || !nav) return;

  const isColleague = nav.entryRole === 'colleague' || nav.previewRole === 'colleague';
  const isLocked = nav.consumerLockMode === 'locked_consumer';
  sidebar.classList.toggle('is-collapsed', Boolean(nav.sidebarCollapsed));
  document.body?.classList?.toggle?.('is-sidebar-collapsed', Boolean(nav.sidebarCollapsed));
  if (collapseBtn) collapseBtn.setAttribute('aria-expanded', String(!nav.sidebarCollapsed));
  const canExitPreviewToAuthor = nav.entryRole !== 'colleague' && nav.previewRole === 'colleague' && !isLocked;
  if (newBtn) {
    newBtn.classList.toggle('hidden', isColleague || isLocked);
    newBtn.disabled = !state.writable || isColleague || isLocked;
    newBtn.title = state.writable ? '从模板新建项目' : '当前处于只读模式（--readonly），禁止新建项目';
  }
  if (importDirBtn) {
    importDirBtn.classList.toggle('hidden', isColleague || isLocked);
    importDirBtn.disabled = !state.writable || isColleague || isLocked;
    importDirBtn.title = state.writable ? '导入本地既有项目或文档目录' : '当前处于只读模式（--readonly），禁止导入新目录';
  }
  if (backBtn) backBtn.classList.toggle('hidden', !canExitPreviewToAuthor);
  if (offPill) offPill.classList.toggle('hidden', isColleague || isLocked);
  if (colPill) colPill.classList.toggle('hidden', !(isColleague || isLocked));
  if (envPillWrap) {
    envPillWrap.hidden = Boolean(isColleague || isLocked);
    envPillWrap.classList?.toggle('hidden', Boolean(isColleague || isLocked));
  }

  listsHost.replaceChildren();

  if (appActions.isCleanShellActive()) {
    if (isColleague || isLocked) {
      const realTools = appActions.getRealPublishedTools();
      if (colPill) colPill.textContent = realTools.length > 0 ? '同事已发布只读工具（安全保护中）' : '同事只读访问（暂无已发布工具）';
      listsHost.append(el('div', '当前可用工具', 'sidebar-section-lbl'));
      if (realTools.length === 0) {
        listsHost.append(el('div', '当前没有可用的已发布工具；等待作者完成验证并发布后，在此刷新查看。', 'st-muted-xs sidebar-real-empty'));
      } else {
        for (const rt of realTools) {
          const tBtn = el('button', null, `sidebar-item${state.cleanTab === 'release' ? ' active' : ''}`);
          tBtn.type = 'button';
          tBtn.dataset.releaseId = String(rt.id || '');
          if (rt.sliceId) tBtn.dataset.sliceId = String(rt.sliceId);
          tBtn.setAttribute('data-testid', `sidebar-real-tool-${rt.id}`);
          tBtn.title = formatEntityHoverTooltip({
            title: rt.title,
            id: rt.id || '',
          });
          tBtn.append(
            el('span', sanitizeSidebarLabel(rt.title), 'sidebar-real-name'),
            el('span', rt.version, 'badge badge-green'),
          );
          tBtn.addEventListener('click', () => appActions.switchCleanTab('release'));
          listsHost.append(tBtn);
        }
      }
      return;
    }

    const hasValidRepoNow = hasValidSelectedRepo(state);
    // 上区：紧凑项目切换器（保留现有项目列表与新建/导入/外部 handoff 入口）
    const projZone = el('section', null, 'st-sidebar-projects-zone');
    projZone.setAttribute('data-testid', 'sidebar-projects-section');
    const projHead = el('div', null, 'sidebar-real-header');
    projHead.append(el('div', `我的项目 (${state.repos.length})`, 'sidebar-section-lbl'));
    if (hasValidRepoNow && state.writable) {
      const handoffBtn = el('button', '承接交接', 'sidebar-open-dir-btn');
      handoffBtn.type = 'button';
      handoffBtn.setAttribute('data-testid', 'sidebar-handoff-btn');
      handoffBtn.title = '从外部 CLI 会话承接历史上下文';
      handoffBtn.addEventListener('click', () => {
        ensureCleanShellState(state).dialogue.activeToolDrawer = 'handoff';
        appActions.switchCleanTab('dialogue');
      });
      projHead.append(handoffBtn);
    }
    projZone.append(projHead);

    const repoDisambig = computeDisambiguatedLabels(state.repos, {
      getTitle: r => sanitizeSidebarLabel(r.displayName || r.title || r.name),
      getId: r => r.id || r.name,
      getContextHint: r => r.groupLabel || r.group || r.name,
    });
    const repoDisambigById = new Map();
    state.repos.forEach((r, idx) => {
      repoDisambigById.set(r.id, repoDisambig[idx]);
    });

    const realList = el('div', null, 'sidebar-real-list st-sidebar-projects-compact');
    const appendCleanRepoRow = (repo, targetList = realList) => {
      const isRealActive = state.repoId === repo.id;
      const dRepo = repoDisambigById.get(repo.id);
      const repoLabel = dRepo?.title || sanitizeSidebarLabel(repo.displayName || repo.title || repo.name);
      const rBtn = el('button', null, `sidebar-item sidebar-real-item${isRealActive ? ' active' : ''}`);
      rBtn.type = 'button';
      rBtn.disabled = isLocked;
      rBtn.setAttribute('data-testid', `sidebar-real-repo-${repo.name}`);
      rBtn.setAttribute('data-repo-id', repo.id);
      rBtn.dataset.repoId = repo.id;
      rBtn.title = formatEntityHoverTooltip({
        title: repoLabel,
        id: repo.id !== repoLabel ? repo.id : '',
        extra: `包含 ${repo.nodeCount || 0} 个文档与规则节点`,
      });
      const reqCount = Number(repo.requirementCount || 0);
      const nodeCount = Number(repo.nodeCount || 0);
      let badgeText = '本地目录';
      let badgeCls = 'badge-neutral';
      if (repo.repoRole === 'portfolio') {
        badgeText = '总规划';
        badgeCls = 'badge-blue';
      } else if (reqCount > 0) {
        badgeText = `${reqCount} 项需求`;
        badgeCls = 'badge-blue';
      } else if (nodeCount > 0) {
        badgeText = '已建链';
        badgeCls = 'badge-blue';
      }
      const nameWrap = el('span', null, 'sidebar-real-name');
      nameWrap.append(el('span', repoLabel));
      if (dRepo?.isColliding && dRepo.disambigSuffix) {
        const disHint = el('span', `（${dRepo.disambigSuffix}）`, 'st-disambig-hint');
        disHint.dataset.disambig = '1';
        nameWrap.append(disHint);
      }
      rBtn.append(
        nameWrap,
        el('span', badgeText, `badge ${badgeCls}`),
      );
      rBtn.addEventListener('click', () => {
        void appActions.selectCleanRepo(repo.id);
      });
      const isUninitRow = repo.configStatus === 'unconfigured' || repo.repoRole === 'uninitialized';
      const canRemoveRow = state.writable && !isLocked && (isUninitRow || repo.isExtraRepo || state.repos.length > 1);
      if (canRemoveRow) {
        const rowWrap = el('div', null, 'st-sidebar-repo-wrap');
        const rmBtn = el('button', '移除', 'st-sidebar-repo-remove-btn');
        rmBtn.type = 'button';
        rmBtn.setAttribute('data-testid', 'sidebar-remove-repo-btn');
        rmBtn.title = '移除此目录（仅从工作台列表移除，不改动磁盘原文件）';
        rmBtn.addEventListener('click', ev => {
          ev.stopPropagation();
          void requestUnregisterRepo(repo.id, repoLabel, { allowEmpty: false });
        });
        rowWrap.append(rBtn, rmBtn);
        targetList.append(rowWrap);
      } else {
        targetList.append(rBtn);
      }
    };

    if (state.repos.length === 0) {
      realList.append(el('div', '暂未发现本地项目，请点击上方「新建项目」或「导入既有目录」', 'st-muted-xs sidebar-real-empty'));
    } else {
      const primaryRepos = state.repos.filter(r => !r.discoveredViaParentFallback);
      const fallbackRepos = state.repos.filter(r => r.discoveredViaParentFallback === true);
      if (primaryRepos.length > 0 && fallbackRepos.length > 0) {
        realList.append(el('div', '当前打开项目', 'sidebar-section-lbl'));
        for (const repo of primaryRepos) appendCleanRepoRow(repo);
        const fbFold = el('details', null, 'st-sidebar-siblings-fold');
        fbFold.setAttribute('data-testid', 'sidebar-siblings-fold');
        fbFold.open = fallbackRepos.length <= 2 || fallbackRepos.some(r => r.id === state.repoId);
        fbFold.append(el('summary', `同目录其他项目 (${fallbackRepos.length})`));
        const fbList = el('div', null, 'st-sidebar-siblings-fold-list');
        for (const repo of fallbackRepos) appendCleanRepoRow(repo, fbList);
        fbFold.append(fbList);
        realList.append(fbFold);
      } else {
        for (const repo of state.repos) appendCleanRepoRow(repo);
      }
    }
    projZone.append(realList);
    listsHost.append(projZone);
    if (!hasValidRepoNow) {
      return;
    }

    // 中区（制作者视角专属）：当前项目的 Studio 可续聊会话列表
    const sessSection = el('section', null, 'st-sidebar-sessions-zone');
    sessSection.setAttribute('data-testid', 'sidebar-sessions-section');
    const sessHead = el('div', null, 'sidebar-real-header');
    const curRepoId = state.repoId;
    const cachedSessions = curRepoId && Array.isArray(state.studioSessionsByRepo?.[curRepoId])
      ? state.studioSessionsByRepo[curRepoId]
      : null;
    if (curRepoId && cachedSessions === null && !state.studioSessionsLoadingByRepo?.[curRepoId]) {
      void loadStudioSessionsForRepo(curRepoId, { force: false });
    }
    const sessionsList = cachedSessions || [];
    sessHead.append(el('div', `协作会话 (${sessionsList.length})`, 'sidebar-section-lbl'));
    const newSessBtn = el('button', '＋ 新会话', 'sidebar-open-dir-btn');
    newSessBtn.type = 'button';
    newSessBtn.setAttribute('data-testid', 'sidebar-new-session-btn');
    const canStartNewSession = Boolean(state.writable && curRepoId && state.repos.length > 0);
    newSessBtn.disabled = !canStartNewSession;
    newSessBtn.title = !state.writable
      ? '当前处于只读浏览模式（--readonly），不可新建会话'
      : (!curRepoId ? '请先新建项目或导入既有目录后再发起会话' : '基于当前项目发起新协作会话');
    newSessBtn.addEventListener('click', () => {
      if (!canStartNewSession) return;
      const dlg = ensureCleanShellState(state).dialogue;
      dlg.activeToolDrawer = null;
      dlg.pendingExecPrefill = null;
      dlg.pendingAnchorDispatch = null;
      if (curRepoId) {
        const draftBucket = activateSessionBucket(dlg, curRepoId, null, {
          turns: [],
          meta: { sessionId: null, title: '新构想会话', role: 'clarify' },
          resetDraft: true,
        });
        if (draftBucket.streamingActive) {
          draftBucket.streamSeq = (Number(draftBucket.streamSeq) || 0) + 1;
          if (draftBucket.eventSource) { try { draftBucket.eventSource.close(); } catch {} draftBucket.eventSource = null; }
          draftBucket.streamingActive = false;
          draftBucket.activeRunId = null;
          draftBucket.turns = [];
          dlg.turnsByRepo[curRepoId] = draftBucket.turns;
          dlg.streamingActive = false;
          dlg.activeRunId = null;
          dlg.eventSource = null;
        }
      }
      appActions.closeMobileChatDrawer?.();
      appActions.switchCleanTab('dialogue');
      renderV8Sidebar();
    });
    sessHead.append(newSessBtn);
    sessSection.append(sessHead);

    const dlgRef = ensureCleanShellState(state).dialogue;
    const activeSid = (curRepoId && Object.hasOwn(dlgRef.activeSessionByRepo || {}, curRepoId))
      ? dlgRef.activeSessionByRepo[curRepoId]
      : (dlgRef.activeSessionId || null);
    const pinnedSessions = sessionsList.filter(isSidebarSessionPinned);
    const recentSessions = sessionsList.filter(s => !isSidebarSessionPinned(s));

    const appendSessionRow = (sess, containerEl) => {
      const sid = String(sess.sessionId || '');
      const isAct = Boolean(activeSid && sid === activeSid);
      const pinned = isSidebarSessionPinned(sess);
      const roleMeta = formatSidebarSessionRoleBadge(sess.role);
      const hostLabel = formatSidebarSessionHostBadge(sess.hostId);
      const anchorUid = sess.anchor?.uid ? String(sess.anchor.uid) : '';
      const rawAnchorTitle = sess.anchor?.title
        || (anchorUid ? humanizeDocumentBaseTitle(sess.anchor?.path || '', anchorUid) : '');
      const firstPromptSeed = String(sess.firstUserPrompt || sess.lastUserPrompt || sess.preview || '').replace(/\s+/g, ' ').trim();
      const firstPromptShort = firstPromptSeed ? (firstPromptSeed.length > 14 ? `${firstPromptSeed.slice(0, 14)}…` : firstPromptSeed) : '';
      const rawTitle = String(sess.title || '').trim();
      const isGenericTitle = !rawTitle || /^(项目构想|新构想会话|协作会话|构想)$/.test(rawTitle);
      const displayTitle = sanitizeSidebarLabel(
        (!isGenericTitle ? rawTitle : '')
        || firstPromptShort
        || rawAnchorTitle
        || '新建协作会话',
      );
      const sBtn = el('button', null, `sidebar-item sidebar-session-item${isAct ? ' active' : ''}${pinned ? ' is-pinned' : ''}`);
      sBtn.type = 'button';
      sBtn.setAttribute('data-testid', `sidebar-session-item-${sid}`);
      sBtn.setAttribute('data-session-id', sid);
      sBtn.dataset.sessionId = sid;
      if (anchorUid) {
        sBtn.setAttribute('data-anchor-uid', anchorUid);
        sBtn.dataset.anchorUid = anchorUid;
      }
      sBtn.title = formatEntityHoverTooltip({
        title: displayTitle,
        id: sid,
        extra: `宿主：${hostLabel} | 角色：${roleMeta.label}${rawAnchorTitle ? ` | 关联：${rawAnchorTitle}` : ''}`,
      });

      const topLine = el('div', null, 'st-sidebar-session-top');
      const dotTone = pinned
        ? (String(sess.status || '').toLowerCase() === 'running' ? 'indigo' : 'amber')
        : 'emerald';
      topLine.append(
        createStatusDotNode(document, dotTone),
        el('span', displayTitle, 'sidebar-session-title'),
      );

      const metaLine = el('div', null, 'st-sidebar-session-meta');
      if (rawAnchorTitle && rawAnchorTitle !== displayTitle && rawAnchorTitle !== '项目构想') {
        metaLine.append(el('span', rawAnchorTitle, 'st-badge st-badge-zinc'));
      }
      metaLine.append(el('span', hostLabel, 'st-badge st-badge-indigo'));
      if (roleMeta.label && roleMeta.label !== displayTitle) {
        metaLine.append(el('span', roleMeta.label, `st-badge st-badge-${roleMeta.tone}`));
      }
      sBtn.append(topLine, metaLine);
      sBtn.addEventListener('click', () => {
        void openStudioSessionById(sess);
      });
      containerEl.append(sBtn);
    };

    const sessBody = el('div', null, 'st-sidebar-sessions-list');
    if (sessionsList.length === 0) {
      const emptySessMsg = !curRepoId || state.repos.length === 0
        ? '请先新建项目或导入既有目录后再发起协作会话。'
        : (!state.writable
          ? '当前处于只读浏览模式，暂不创建新协作会话。'
          : (state.studioSessionsLoadingByRepo?.[curRepoId] ? '正在加载项目会话…' : '暂无历史会话，发起对话或点击任意需求/文档即可创建可续聊会话。'));
      sessBody.append(el('div', emptySessMsg, 'st-muted-xs sidebar-real-empty'));
    } else {
      if (pinnedSessions.length > 0) {
        const pinLbl = el('div', `运行中 / 等你确认 (${pinnedSessions.length})`, 'st-sidebar-session-group-lbl');
        sessBody.append(pinLbl);
        for (const s of pinnedSessions) appendSessionRow(s, sessBody);
      }
      if (recentSessions.length > 0) {
        if (pinnedSessions.length > 0) {
          sessBody.append(el('div', `最近活跃 (${recentSessions.length})`, 'st-sidebar-session-group-lbl'));
        }
        for (const s of recentSessions.slice(0, 20)) appendSessionRow(s, sessBody);
      }
    }
    sessSection.append(sessBody);
    listsHost.append(sessSection);

    const realTools = appActions.getRealPublishedTools();
    if (realTools.length > 0) {
      const toolLbl = el('div', `已发布日常工具 (${realTools.length})`, 'sidebar-section-lbl');
      listsHost.append(toolLbl);
      for (const rt of realTools) {
        const tBtn = el('button', null, `sidebar-item${state.cleanTab === 'release' ? ' active' : ''}`);
        tBtn.type = 'button';
        tBtn.dataset.releaseId = String(rt.id || '');
        if (rt.sliceId) tBtn.dataset.sliceId = String(rt.sliceId);
        tBtn.setAttribute('data-testid', `sidebar-real-tool-${rt.id}`);
        tBtn.title = formatEntityHoverTooltip({
          title: rt.title,
          id: rt.id || '',
        });
        tBtn.append(
          el('span', sanitizeSidebarLabel(rt.title), 'sidebar-real-name'),
          el('span', rt.version, 'badge badge-green'),
        );
        tBtn.addEventListener('click', () => appActions.switchCleanTab('release'));
        listsHost.append(tBtn);
      }
    }
    return;
  }

  if (isColleague) {
    // 演示模式下同事只读视图保留兼容列表
    const toolLbl = el('div', '我的部门工具', 'sidebar-section-lbl');
    listsHost.append(toolLbl);
    for (const asset of v8.dualTrackAssets) {
      const btn = el('button', null, `sidebar-item${v8.selectedAssetId === asset.assetId && nav.triView === 'run' ? ' active' : ''}`);
      btn.type = 'button';
      btn.setAttribute('data-testid', `sidebar-tool-${asset.toolId}`);
      btn.append(el('span', asset.title), el('span', asset.publishedVersion, 'badge badge-green'));
      btn.addEventListener('click', () => {
        v8.selectedAssetId = asset.assetId;
        appActions.switchTriViewAndRender('run');
      });
      listsHost.append(btn);
    }
    return;
  }

  // 一等公民区：「本地真实项目」
  const realHead = el('div', null, 'sidebar-real-header');
  realHead.append(el('div', `本地真实项目 (${state.repos.length})`, 'sidebar-section-lbl'));
  const openDirBtn = el('button', '＋ 打开目录', 'sidebar-open-dir-btn');
  openDirBtn.type = 'button';
  openDirBtn.setAttribute('data-testid', 'sidebar-open-local-dir-btn');
  openDirBtn.disabled = isLocked;
  openDirBtn.addEventListener('click', () => appActions.openAddRepoModal({ allowUnconfigured: true }));
  realHead.append(openDirBtn);
  listsHost.append(realHead);

  const realList = el('div', null, 'sidebar-real-list');
  if (state.repos.length === 0) {
    realList.append(el('div', '暂未发现本地项目，点右上角打开目录', 'st-muted-xs sidebar-real-empty'));
  } else {
    for (const repo of state.repos) {
      const isRealActive = nav.activeScenario === 'real_project' && state.repoId === repo.id;
      const rBtn = el('button', null, `sidebar-item sidebar-real-item${isRealActive ? ' active' : ''}`);
      rBtn.type = 'button';
      rBtn.disabled = isLocked;
      rBtn.setAttribute('data-testid', `sidebar-real-repo-${repo.name}`);
      rBtn.setAttribute('data-repo-id', repo.id);
      rBtn.dataset.repoId = repo.id;
      const countText = (repo.nodeCount || 0) > 0 ? `${repo.nodeCount} 节点` : '本地目录';
      rBtn.append(
        el('span', sanitizeSidebarLabel(repo.displayName || repo.name), 'sidebar-real-name'),
        el('span', countText, `badge ${(repo.nodeCount || 0) > 0 ? 'badge-blue' : 'badge-neutral'}`),
      );
      rBtn.addEventListener('click', () => {
        void openRealProjectInStudio(repo.id);
      });
      realList.append(rBtn);
    }
  }
  listsHost.append(realList);

  // 收折区：「示例演练项目」<details data-testid="sidebar-demo-fold">
  const hasRealEcosystem = state.repos.length > 1 || (state.repos[0]?.nodeCount || 0) > 5;
  const inDemoScenario = ['studio', 'code_review', 'itsm', 'travel'].includes(nav.activeScenario);
  const demoOpen = v8.demoFoldOpen !== undefined
    ? Boolean(v8.demoFoldOpen)
    : Boolean(!hasRealEcosystem || inDemoScenario);

  const demoFold = el('details', null, 'sidebar-demo-fold');
  demoFold.setAttribute('data-testid', 'sidebar-demo-fold');
  demoFold.open = demoOpen;
  v8._demoFoldExpected = demoOpen;
  demoFold.addEventListener('toggle', () => {
    if (demoFold.open === v8._demoFoldExpected) return;
    v8.demoFoldOpen = demoFold.open;
    v8._demoFoldExpected = demoFold.open;
  });
  demoFold.append(el('summary', '示例演练项目', 'sidebar-demo-summary'));

  const devLbl = el('div', '构建与开发', 'sidebar-section-lbl');
  const studioBtn = el('button', 'Studio 自举编排控制台', `sidebar-item${nav.activeScreen === 'overview' && nav.activeScenario === 'studio' ? ' active' : ''}`);
  studioBtn.type = 'button';
  studioBtn.setAttribute('data-testid', 'sidebar-project-studio');
  studioBtn.addEventListener('click', () => {
    nav.activeScenario = 'studio';
    nav.activeScreen = 'overview';
    if (!state._overviewExtra) {
      state._overviewExtra = {
        l3Open: false,
        l3Result: null,
        customizeModalOpen: false,
        taskFleet: createDefaultTaskFleetState('studio_active'),
      };
    } else if (!state._overviewExtra.taskFleet || state._overviewExtra.taskFleet.preset === 'clean') {
      state._overviewExtra.taskFleet = createDefaultTaskFleetState('studio_active');
    }
    if (!state._overviewExtra._userTouchedFleet) {
      void appActions.refreshStudioOrchestrationIfIdle();
    }
    appActions.switchTriViewAndRender('overview');
  });

  const showCodeReviewBtn = shouldShowGlaf4CodeReviewButton(state, nav);
  if (showCodeReviewBtn) {
    const codeBtn = el('button', 'glaf4-dev 代码规范审查', `sidebar-item${nav.activeScreen === 'project' && nav.activeScenario === 'code_review' ? ' active' : ''}`);
    codeBtn.type = 'button';
    codeBtn.setAttribute('data-testid', 'sidebar-project-code');
    codeBtn.addEventListener('click', () => {
      nav.activeScenario = 'code_review';
      nav.activeScreen = 'project';
      appActions.switchTriViewAndRender('wizard');
    });
    demoFold.append(devLbl, studioBtn, codeBtn);
  } else {
    demoFold.append(devLbl, studioBtn);
  }

  // 合并唯一资产列表行：彻底消除 AP-014 重复呈现同一资产
  const toolLbl = el('div', '已发布技能与工具', 'sidebar-section-lbl');
  demoFold.append(toolLbl);

  for (const asset of v8.dualTrackAssets) {
    const row = el('div', null, `sidebar-dual-row${v8.selectedAssetId === asset.assetId && nav.activeScenario !== 'real_project' ? ' active' : ''}`);
    const mainBtn = el('button', asset.title, 'sidebar-dual-main');
    mainBtn.type = 'button';
    mainBtn.setAttribute('data-testid', `sidebar-tool-${asset.toolId}`);
    mainBtn.addEventListener('click', () => {
      v8.selectedAssetId = asset.assetId;
      asset.activeTrack = 'published';
      nav.activeScenario = asset.assetId;
      nav.activeScreen = 'project';
      appActions.switchTriViewAndRender('wizard');
    });

    const pillLabel = asset.hasDraft
      ? `${asset.publishedVersion} / ${asset.draftVersion} 迭代中`
      : asset.publishedVersion;
    const pillBtn = el('button', pillLabel, `sidebar-dual-pill${!asset.hasDraft ? ' ready' : ''}`);
    pillBtn.type = 'button';
    pillBtn.setAttribute('data-testid', asset.projectTestId || `sidebar-project-${asset.toolId}`);
    pillBtn.addEventListener('click', () => {
      v8.selectedAssetId = asset.assetId;
      if (asset.hasDraft) asset.activeTrack = 'draft';
      nav.activeScenario = asset.assetId;
      nav.activeScreen = 'project';
      appActions.switchTriViewAndRender('wizard');
    });
    row.append(mainBtn, pillBtn);
    demoFold.append(row);
  }
  listsHost.append(demoFold);
}

registerSidebarRefresh(renderV8Sidebar);
