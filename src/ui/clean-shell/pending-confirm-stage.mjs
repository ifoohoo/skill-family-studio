// @requirement REQ-STUDIO-046
// @spec SPEC-STUDIO-20261227-3
// W3.7 待确认事务来源阶段派生：按事务阶段/锚点/会话元数据动态解析目标阶段与跳转页签。

export const STAGE_NUM_TO_CLEAN_TAB = Object.freeze({
  1: 'dialogue', 2: 'requirements', 3: 'orchestration', 4: 'tests', 5: 'release',
});

const STAGE_TOKEN_TO_NUM = Object.freeze({
  dialogue: 1, clarify: 1, requirements: 2, graph: 2, design: 2, review: 2,
  orchestration: 3, build: 3, code_and_test: 3, tests: 4, verify: 4, release: 5,
});

const CLEAN_TAB_TO_STAGE_NUM = Object.freeze({
  dialogue: 1, requirements: 2, graph: 2, orchestration: 3, tests: 4, release: 5,
});

export function resolveStageNumFromToken(raw) {
  const token = String(raw ?? '').trim().toLowerCase();
  if (!token) return null;
  if (/^[1-5]$/.test(token)) return Number(token);
  if (/^(?:spec|task|milestone)\s*:/i.test(token)) return 3;
  const m = /^stage\s*[:/_-]\s*([a-z0-9_-]+)$/i.exec(token);
  const key = (m ? m[1] : token).toLowerCase();
  return STAGE_TOKEN_TO_NUM[key] || null;
}

export function resolveCleanTabStageNum(cleanTab) {
  return CLEAN_TAB_TO_STAGE_NUM[String(cleanTab || '').trim()] || null;
}

function resolveStageFromSession(sessionId, state, repoId) {
  const sid = String(sessionId || '').trim();
  if (!sid || !state) return null;
  const lists = [state.studioSessionsByRepo?.[repoId], state.studioSessions];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    const sess = list.find(s => s && String(s.sessionId || s.id || '').trim() === sid);
    if (!sess) continue;
    for (const raw of [sess.anchor?.uid, sess.anchorUid, sess.stageId, sess.cleanTab]) {
      const n = resolveStageNumFromToken(raw);
      if (n) return n;
    }
  }
  const activeMeta = state._cleanShell?.dialogue?.activeSessionMetaByRepo?.[repoId];
  if (activeMeta && (!activeMeta.sessionId || String(activeMeta.sessionId) === sid)) {
    return resolveStageNumFromToken(activeMeta.anchor?.uid || activeMeta.stageId || activeMeta.cleanTab);
  }
  return null;
}

function resolveStageFromItem(item, state, repoId) {
  if (!item || typeof item !== 'object') return null;
  for (const key of ['targetStageNum', 'sourceStageNum', 'stageNum', 'originStageNum']) {
    const n = Number(item[key]);
    if (Number.isInteger(n) && n >= 1 && n <= 5) return n;
  }
  for (const key of ['targetStageId', 'sourceStageId', 'stageId', 'originStageId', 'cleanTab', 'targetTab', 'tab', 'role', 'toolProfile']) {
    const n = resolveStageNumFromToken(item[key]);
    if (n) return n;
  }
  for (const raw of [item.anchorUid, item.anchor?.uid, item.sourceAnchorUid]) {
    const n = resolveStageNumFromToken(raw);
    if (n) return n;
  }
  return resolveStageFromSession(item.sessionId, state, repoId);
}

export function collectPendingConfirmItems({ state, repoId, lifecycleProgress } = {}) {
  const rid = String(repoId || state?.repoId || '').trim();
  const buckets = [
    lifecycleProgress?.pendingConfirmItems,
    state?._cleanShell?.dialogue?.txnsByRepo?.[rid]?.pendingConfirmItems,
    state?.pendingConfirmItems,
    state?.snap?.pendingConfirmItems,
  ];
  const out = [];
  const seen = new Set();
  for (const list of buckets) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const key = String(item.txnId || item.id || '').trim() || null;
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      out.push(item);
    }
  }
  return out;
}

export function derivePendingConfirmTargetStage({ state, repoId, lifecycleProgress } = {}) {
  const rid = String(repoId || state?.repoId || '').trim();
  const items = collectPendingConfirmItems({ state, repoId: rid, lifecycleProgress });
  for (const item of items) {
    const n = resolveStageFromItem(item, state, rid);
    if (n) return { targetStageNum: n, targetTab: STAGE_NUM_TO_CLEAN_TAB[n], source: 'item', item };
  }
  return {
    targetStageNum: 1,
    targetTab: STAGE_NUM_TO_CLEAN_TAB[1],
    source: items.length > 0 ? 'fallback' : 'default',
    item: items[0] || null,
  };
}
