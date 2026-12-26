// @requirement REQ-STUDIO-044
// @spec SPEC-STUDIO-20261227
// W1.5 D1 前端会话归属分区纯辅助（默认仅展开本仓已关联与本仓待归属；待确认修订永不隐藏；他仓与已归档折叠）

export function isOtherRepoSession(sess) {
  if (!sess || typeof sess !== 'object') return false;
  return sess.repoScope === 'other_repo' || sess.belongsToCurrentRepo === false;
}

export function isArchivedSession(sess) {
  if (!sess || typeof sess !== 'object') return false;
  return sess.poolStatus === 'archived' || sess.status === 'archived';
}

export function collectPendingConfirmSessionCounts(pendingConfirmItems = [], sessions = []) {
  const counts = new Map();
  for (const item of Array.isArray(pendingConfirmItems) ? pendingConfirmItems : []) {
    if (!item || typeof item !== 'object') continue;
    const st = String(item.status || 'pending_confirm').trim().toLowerCase();
    if (st && st !== 'pending_confirm' && st !== 'waiting_confirm' && st !== 'pending') continue;
    const sid = String(item.sessionId || '').trim();
    if (!sid) continue;
    counts.set(sid, (counts.get(sid) || 0) + 1);
  }
  for (const sess of Array.isArray(sessions) ? sessions : []) {
    if (!sess || !sess.sessionId) continue;
    const explicit = Number(sess.pendingConfirmCount || sess.pendingTxnCount || 0) || (sess.hasPendingConfirm ? 1 : 0);
    if (explicit > 0) {
      counts.set(sess.sessionId, Math.max(counts.get(sess.sessionId) || 0, explicit));
    }
  }
  return counts;
}

export function partitionOrchestrationSessions(rawSessions = [], {
  unboundIdsSet = new Set(),
  pendingConfirmItems = [],
} = {}) {
  const list = Array.isArray(rawSessions) ? rawSessions.filter(Boolean) : [];
  const pendingCountBySession = collectPendingConfirmSessionCounts(pendingConfirmItems, list);
  const activeVisibleSessions = [];
  const otherAndArchivedSessions = [];

  for (const s of list) {
    const hasPending = (pendingCountBySession.get(s.sessionId) || 0) > 0;
    const isOtherOrArchived = isOtherRepoSession(s) || isArchivedSession(s);
    if (isOtherOrArchived && !hasPending) {
      otherAndArchivedSessions.push(s);
    } else {
      activeVisibleSessions.push(s);
    }
  }

  const visibleById = new Map(activeVisibleSessions.map(s => [s.sessionId, s]));
  const childrenByParent = new Map();
  const topSessions = [];
  const unboundSessions = [];
  const unboundRootIds = new Set();

  for (const s of activeVisibleSessions) {
    const hasPending = (pendingCountBySession.get(s.sessionId) || 0) > 0;
    const isUnbound = !hasPending
      && (s.poolStatus === 'unbound_pool' || unboundIdsSet.has(s.sessionId))
      && (!Array.isArray(s.boundTaskIds) || s.boundTaskIds.length === 0)
      && !s.parentSessionId;
    if (isUnbound) {
      unboundSessions.push(s);
      unboundRootIds.add(s.sessionId);
      continue;
    }
    if (s.parentSessionId && visibleById.has(s.parentSessionId)) {
      if (!childrenByParent.has(s.parentSessionId)) childrenByParent.set(s.parentSessionId, []);
      childrenByParent.get(s.parentSessionId).push(s);
    } else {
      topSessions.push(s);
    }
  }

  const boundCount = activeVisibleSessions.filter(s => (
    (Array.isArray(s.boundTaskIds) && s.boundTaskIds.length > 0)
    || s.poolStatus === 'bound'
    || (pendingCountBySession.get(s.sessionId) || 0) > 0
  )).length;

  return {
    activeVisibleSessions,
    visibleById,
    topSessions,
    childrenByParent,
    unboundSessions,
    unboundRootIds,
    otherAndArchivedSessions,
    pendingCountBySession,
    counts: {
      boundCount,
      unboundCount: unboundSessions.length,
      otherOrArchivedCount: otherAndArchivedSessions.length,
      totalCount: list.length,
    },
  };
}

export function renderOtherAndArchivedSessionsFold({
  mk,
  badge,
  t,
  sessions,
  navState,
  formatHostDisplayName,
  sanitizeRealInspectorCopy,
}) {
  if (!Array.isArray(sessions) || sessions.length === 0) return null;
  const otherFold = mk('details', null, 'real-orch-unbound-fold');
  otherFold.setAttribute('data-testid', 'real-orch-other-archived-fold');
  otherFold.open = false;
  otherFold.append(mk('summary', t('orchestration.other_and_archived_sessions_fold', { count: sessions.length })));
  const otherList = mk('div', null, 'st-focus-stack');
  for (const s of sessions) {
    const oRow = mk('div', null, 'list-row real-unbound-row');
    oRow.dataset.sessionId = s.sessionId;
    oRow.setAttribute('data-testid', `real-orch-other-session-${s.sessionId}`);
    oRow.setAttribute('data-repo-scope', isOtherRepoSession(s) ? 'other_repo' : 'current_repo');
    const oLeft = mk('div', null, 'st-focus-title-row real-unbound-meta');
    oLeft.append(
      badge(formatHostDisplayName(s.hostId || s.host), 'zinc'),
      ...(isOtherRepoSession(s) ? [badge(t('orchestration.other_repo_badge'), 'zinc')] : []),
      ...(isArchivedSession(s) ? [badge(t('orchestration.archived_badge'), 'zinc')] : []),
      mk('span', sanitizeRealInspectorCopy(s.displayTitle || s.name || s.sessionId, navState), 'st-muted-xs'),
    );
    oRow.append(oLeft);
    otherList.append(oRow);
  }
  otherFold.append(otherList);
  return otherFold;
}
