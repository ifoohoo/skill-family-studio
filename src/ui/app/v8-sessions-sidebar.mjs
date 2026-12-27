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

import { t } from '../../i18n.mjs';
import {
  computeDisambiguatedLabels,
  formatEntityHoverTooltip,
  humanizeDocumentBaseTitle,
} from '../../human-semantic-summary.mjs';
import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import { resolveRepoSidebarRequirementCount } from '../clean-shell/state-and-tree.mjs';
import { activateSessionBucket, clearPendingStreamOverwriteAuthorizations, clearSendingPendingWindow } from '../clean-shell/dialogue-mod-composer-keys.mjs';
import { clearPendingCleanRemount } from '../clean-shell/pending-clean-remount.mjs';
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
  buildDisambiguatedSessionSuffixMap,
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
    newBtn.title = state.writable ? t('dialogue.template_create_project') : t('dialogue.current_change_count_readonly_forbid_create_project');
  }
  if (importDirBtn) {
    importDirBtn.classList.toggle('hidden', isColleague || isLocked);
    importDirBtn.disabled = !state.writable || isColleague || isLocked;
    importDirBtn.title = state.writable ? t('dialogue.import_local_project_doc_dir') : t('dialogue.current_change_count_readonly_forbid_import_dir');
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
      if (colPill) colPill.textContent = realTools.length > 0 ? t('dialogue.colleague_published_readonly_tool_security_protect') : t('dialogue.colleague_readonly_none_published_tool');
      listsHost.append(el('div', t('dialogue.current_tool'), 'sidebar-section-lbl'));
      if (realTools.length === 0) {
        listsHost.append(el('div', t('dialogue.current_no_published_tool_author_complete_verify_publish_refresh'), 'st-muted-xs sidebar-real-empty'));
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
    projHead.append(el('div', t('dialogue.project_state_repos_length', { length: state.repos.length }), 'sidebar-section-lbl'));
    if (hasValidRepoNow && state.writable) {
      const handoffBtn = el('button', t('dialogue.handoff_ui_0410'), 'sidebar-open-dir-btn');
      handoffBtn.type = 'button';
      handoffBtn.setAttribute('data-testid', 'sidebar-handoff-btn');
      handoffBtn.title = t('dialogue.cli_session_history_context');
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
        extra: t('dialogue.repo_nodecount_0_count_doc_rule_node', { node_count: repo.nodeCount || 0 }),
      });
      const reqCount = resolveRepoSidebarRequirementCount(state, repo);
      const nodeCount = Number(repo.nodeCount || 0);
      let badgeText = t('dialogue.local_dir_ui_1478');
      let badgeCls = 'badge-neutral';
      if (repo.repoRole === 'portfolio') {
        badgeText = t('dialogue.text_ui_1479');
        badgeCls = 'badge-blue';
      } else if (reqCount > 0) {
        badgeText = t('dialogue.reqcount_item_requirement', { req_count: reqCount });
        badgeCls = 'badge-blue';
      } else if (nodeCount > 0) {
        badgeText = t('dialogue.text_ui_1481');
        badgeCls = 'badge-blue';
      }
      const nameWrap = el('span', null, 'sidebar-real-name');
      nameWrap.title = repoLabel;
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
        const rmBtn = el('button', t('dialogue.remove'), 'st-sidebar-repo-remove-btn');
        rmBtn.type = 'button';
        rmBtn.setAttribute('data-testid', 'sidebar-remove-repo-btn');
        rmBtn.title = t('dialogue.remove_dir_workbench_column_remove_disk_original_file');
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
      realList.append(el('div', t('dialogue.local_project_create_project_import_dir'), 'st-muted-xs sidebar-real-empty'));
    } else {
      const primaryRepos = state.repos.filter(r => !r.discoveredViaParentFallback);
      const fallbackRepos = state.repos.filter(r => r.discoveredViaParentFallback === true);
      if (primaryRepos.length > 0 && fallbackRepos.length > 0) {
        realList.append(el('div', t('dialogue.current_open_project'), 'sidebar-section-lbl'));
        for (const repo of primaryRepos) appendCleanRepoRow(repo);
        const fbFold = el('details', null, 'st-sidebar-siblings-fold');
        fbFold.setAttribute('data-testid', 'sidebar-siblings-fold');
        fbFold.open = fallbackRepos.length <= 2 || fallbackRepos.some(r => r.id === state.repoId);
        fbFold.append(el('summary', t('dialogue.dir_project_fallbackrepos_length', { length: fallbackRepos.length })));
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
    sessHead.append(el('div', t('dialogue.collab_session_sessionslist_length', { length: sessionsList.length }), 'sidebar-section-lbl'));
    const newSessBtn = el('button', t('dialogue.session_ui_1487'), 'sidebar-open-dir-btn');
    newSessBtn.type = 'button';
    newSessBtn.setAttribute('data-testid', 'sidebar-new-session-btn');
    const canStartNewSession = Boolean(state.writable && curRepoId && state.repos.length > 0);
    newSessBtn.disabled = !canStartNewSession;
    newSessBtn.title = !state.writable
      ? t('dialogue.current_change_count_readonly_create_session')
      : (!curRepoId ? t('dialogue.create_project_import_dir_session') : t('dialogue.current_project_collab_session'));
    newSessBtn.addEventListener('click', () => {
      if (!canStartNewSession) return;
      const dlg = ensureCleanShellState(state).dialogue;
      dlg.activeToolDrawer = null;
      dlg.pendingExecPrefill = null;
      dlg.pendingAnchorDispatch = null;
      clearPendingCleanRemount();
      clearSendingPendingWindow(dlg);
      clearPendingStreamOverwriteAuthorizations(dlg);
      dlg.hydrateReqSeq = (Number(dlg.hydrateReqSeq) || 0) + 1;
      if (curRepoId) {
        dlg.userClearedDraftByRepo = dlg.userClearedDraftByRepo || {};
        dlg.userClearedDraftByRepo[curRepoId] = true;
        dlg.execProfileByRepo = dlg.execProfileByRepo || {};
        dlg.execProfileByRepo[curRepoId] = 'doc_edit';
      }
      try { dlg._hydrateAbortByRepo?.[curRepoId]?.abort?.(); } catch {}
      if (curRepoId) {
        const draftBucket = activateSessionBucket(dlg, curRepoId, null, {
          turns: [],
          meta: { sessionId: null, title: t('dialogue.concept_session'), role: 'clarify' },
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

    const bareUuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const stripBareUuid = (value, sid = '') => {
      const text = String(value || '').trim();
      if (!text || bareUuidRe.test(text) || (sid && text === sid)) return '';
      return text.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, ' ').replace(/\s{2,}/g, ' ').trim();
    };
    const resolveSessionDisplayTitle = sess => {
      const sid = String(sess?.sessionId || '');
      const anchorUid = sess?.anchor?.uid ? String(sess.anchor.uid) : '';
      const rawAnchorTitle = stripBareUuid(sess?.anchor?.title, sid)
        || (anchorUid ? stripBareUuid(humanizeDocumentBaseTitle(sess?.anchor?.path || '', anchorUid), sid) : '');
      const firstPromptSeed = String(sess?.firstUserPrompt || sess?.lastUserPrompt || sess?.preview || '').replace(/\s+/g, ' ').trim();
      const firstPromptShort = firstPromptSeed ? (firstPromptSeed.length > 14 ? `${firstPromptSeed.slice(0, 14)}…` : firstPromptSeed) : '';
      const rawTitle = stripBareUuid(sess?.title, sid);
      const isGenericTitle = !rawTitle || /^(项目构想|新构想会话|协作会话|构想)$/.test(rawTitle);
      return sanitizeSidebarLabel(
        (!isGenericTitle ? rawTitle : '')
        || firstPromptShort
        || rawAnchorTitle
        || t('dialogue.create_collab_session'),
      );
    };
    const sameTitleSuffixMap = buildDisambiguatedSessionSuffixMap(sessionsList, resolveSessionDisplayTitle);
    const appendSessionRow = (sess, containerEl) => {
      const sid = String(sess.sessionId || '');
      const isAct = Boolean(activeSid && sid === activeSid);
      const pinned = isSidebarSessionPinned(sess);
      const roleMeta = formatSidebarSessionRoleBadge(sess.role);
      const hostLabel = formatSidebarSessionHostBadge(sess.hostId);
      const anchorUid = sess.anchor?.uid ? String(sess.anchor.uid) : '';
      const rawAnchorTitle = stripBareUuid(sess.anchor?.title, sid)
        || (anchorUid ? stripBareUuid(humanizeDocumentBaseTitle(sess.anchor?.path || '', anchorUid), sid) : '');
      const firstPromptSeed = String(sess.firstUserPrompt || sess.lastUserPrompt || sess.preview || '').replace(/\s+/g, ' ').trim();
      const rawTitle = stripBareUuid(sess.title, sid);
      const isGenericTitle = !rawTitle || /^(项目构想|新构想会话|协作会话|构想)$/.test(rawTitle);
      const displayTitle = resolveSessionDisplayTitle(sess);
      const stableSuffix = sameTitleSuffixMap.get(sid) || '';
      const fullHoverTitle = sanitizeSidebarLabel(
        (!isGenericTitle ? rawTitle : '')
        || firstPromptSeed
        || rawAnchorTitle
        || displayTitle,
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
        title: fullHoverTitle,
        id: sid,
        extra: (rawAnchorTitle ? t('dialogue.session_hover_meta_with_anchor', { host: hostLabel, role: roleMeta.label, anchor: rawAnchorTitle }) : t('dialogue.session_hover_meta', { host: hostLabel, role: roleMeta.label })),
      });

      const topLine = el('div', null, 'st-sidebar-session-top');
      const dotTone = pinned
        ? (String(sess.status || '').toLowerCase() === 'running' ? 'indigo' : 'amber')
        : 'emerald';
      const sessionTitleEl = el('span', displayTitle, 'sidebar-session-title');
      sessionTitleEl.title = fullHoverTitle;
      const suffixEl = stableSuffix
        ? (() => {
            const s = el('span', stableSuffix, 'st-sidebar-session-suffix st-tabular');
            s.setAttribute('data-testid', `sidebar-session-suffix-${sid}`);
            return s;
          })()
        : null;
      const sessionStatusTone = String(sess.status || sess.runStatus || '').toLowerCase() === 'running'
        ? 'indigo'
        : (pinned ? 'amber' : 'emerald');
      const sessionStatusLabel = sessionStatusTone === 'indigo'
        ? t('dialogue.running')
        : (sessionStatusTone === 'amber' ? t('dialogue.pending_confirm') : t('dialogue.ready'));
      const sessionStatusPill = el('span', sessionStatusLabel, `st-badge st-badge-${sessionStatusTone} st-sidebar-session-pill`);
      topLine.append(
        createStatusDotNode(document, dotTone),
        sessionTitleEl,
        ...(suffixEl ? [suffixEl] : []),
        sessionStatusPill,
      );

      const metaLine = el('div', null, 'st-sidebar-session-meta');
      if (rawAnchorTitle && rawAnchorTitle !== displayTitle && rawAnchorTitle !== t('dialogue.project_concept')) {
        metaLine.append(el('span', rawAnchorTitle, 'st-badge st-badge-zinc'));
      }
      metaLine.append(el('span', hostLabel, 'st-badge st-badge-indigo'));
      if (roleMeta.label && roleMeta.label !== displayTitle) {
        metaLine.append(el('span', roleMeta.label, `st-badge st-badge-${roleMeta.tone}`));
      }
      sBtn.append(topLine, metaLine);
      sBtn.addEventListener('click', () => {
        void openStudioSessionById(sess, { forceFetch: true });
      });
      containerEl.append(sBtn);
    };

    const sessBody = el('div', null, 'st-sidebar-sessions-list');
    if (sessionsList.length === 0) {
      const emptySessMsg = !curRepoId || state.repos.length === 0
        ? t('dialogue.create_project_import_dir_collab_session')
        : (!state.writable
          ? t('dialogue.current_change_count_readonly_collab_session')
          : (state.studioSessionsLoadingByRepo?.[curRepoId] ? t('dialogue.in_progress_load_project_session') : t('dialogue.none_history_session_dialogue_requirement_doc_continue_chat_session')));
      sessBody.append(el('div', emptySessMsg, 'st-muted-xs sidebar-real-empty'));
    } else {
      if (pinnedSessions.length > 0) {
        const pinLbl = el('div', t('dialogue.running_confirm_pinnedsessions_length', { length: pinnedSessions.length }), 'st-sidebar-session-group-lbl');
        sessBody.append(pinLbl);
        for (const s of pinnedSessions) appendSessionRow(s, sessBody);
      }
      if (recentSessions.length > 0) {
        if (pinnedSessions.length > 0) {
          sessBody.append(el('div', t('dialogue.recentsessions_length', { length: recentSessions.length }), 'st-sidebar-session-group-lbl'));
        }
        for (const s of recentSessions.slice(0, 20)) appendSessionRow(s, sessBody);
      }
    }
    sessSection.append(sessBody);
    listsHost.append(sessSection);

    const realTools = appActions.getRealPublishedTools();
    if (realTools.length > 0) {
      const toolLbl = el('div', t('dialogue.published_tool_realtools_length', { length: realTools.length }), 'sidebar-section-lbl');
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
    const toolLbl = el('div', t('dialogue.tool_ui_1501'), 'sidebar-section-lbl');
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
  realHead.append(el('div', t('dialogue.local_project_state_repos_length', { length: state.repos.length }), 'sidebar-section-lbl'));
  const openDirBtn = el('button', t('dialogue.open_dir'), 'sidebar-open-dir-btn');
  openDirBtn.type = 'button';
  openDirBtn.setAttribute('data-testid', 'sidebar-open-local-dir-btn');
  openDirBtn.disabled = isLocked;
  openDirBtn.addEventListener('click', () => appActions.openAddRepoModal({ allowUnconfigured: true }));
  realHead.append(openDirBtn);
  listsHost.append(realHead);

  const realList = el('div', null, 'sidebar-real-list');
  if (state.repos.length === 0) {
    realList.append(el('div', t('dialogue.local_project_open_dir'), 'st-muted-xs sidebar-real-empty'));
  } else {
    for (const repo of state.repos) {
      const isRealActive = nav.activeScenario === 'real_project' && state.repoId === repo.id;
      const rBtn = el('button', null, `sidebar-item sidebar-real-item${isRealActive ? ' active' : ''}`);
      rBtn.type = 'button';
      rBtn.disabled = isLocked;
      rBtn.setAttribute('data-testid', `sidebar-real-repo-${repo.name}`);
      rBtn.setAttribute('data-repo-id', repo.id);
      rBtn.dataset.repoId = repo.id;
      const countText = (repo.nodeCount || 0) > 0 ? t('dialogue.repo_nodecount_node', { node_count: repo.nodeCount }) : t('dialogue.local_dir_ui_1478');
      const legacyRepoLabel = sanitizeSidebarLabel(repo.displayName || repo.name);
      rBtn.title = formatEntityHoverTooltip({
        title: legacyRepoLabel,
        id: repo.id !== legacyRepoLabel ? repo.id : '',
        extra: countText,
      });
      const legacyNameEl = el('span', legacyRepoLabel, 'sidebar-real-name');
      legacyNameEl.title = legacyRepoLabel;
      rBtn.append(
        legacyNameEl,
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
  demoFold.append(el('summary', t('dialogue.project_ui_1506'), 'sidebar-demo-summary'));

  const devLbl = el('div', t('dialogue.develop'), 'sidebar-section-lbl');
  const studioBtn = el('button', t('dialogue.studio_bootstrap_orchestration'), `sidebar-item${nav.activeScreen === 'overview' && nav.activeScenario === 'studio' ? ' active' : ''}`);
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
    const codeBtn = el('button', t('dialogue.glaf4_dev_code_spec_audit'), `sidebar-item${nav.activeScreen === 'project' && nav.activeScenario === 'code_review' ? ' active' : ''}`);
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
  const toolLbl = el('div', t('dialogue.published_skill_tool'), 'sidebar-section-lbl');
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
      ? t('dialogue.asset_publishedversion_asset_draftversion_iteration', { published_version: asset.publishedVersion, draft_version: asset.draftVersion })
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
