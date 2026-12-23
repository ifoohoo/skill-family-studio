// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// 写后乐观合并与单路防抖后台刷新辅助（纯浏览器，无 node:* 依赖）

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function collectLinkedRequirementIds(artifact) {
  const raw = [
    ...(Array.isArray(artifact?.links?.requirements) ? artifact.links.requirements : []),
    ...(Array.isArray(artifact?.parentReqIds) ? artifact.parentReqIds : []),
    artifact?.parentReqId,
    ...(Array.isArray(artifact?.linkedRequirementIds) ? artifact.linkedRequirementIds : []),
    ...(Array.isArray(artifact?.relations?.related_requirements) ? artifact.relations.related_requirements : []),
  ];
  const out = [];
  for (const v of raw) {
    const id = String(v || '').trim().replace(/^requirement:/i, '');
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * 把新/改制品摘要乐观合并进本地 requirements payload，写后列表与计数无需等待慢刷新。
 */
export function mergeOptimisticArtifactIntoPayload(payload, artifact) {
  if (!payload || typeof payload !== 'object' || !artifact || typeof artifact !== 'object') return payload;
  const type = String(artifact.type || '').trim();
  const id = String(artifact.id || artifact.code || '').trim();
  const uid = String(artifact.uid || (type && id ? `${type}:${id}` : '')).trim();
  if (!type || !id) return payload;
  const path = String(artifact.path || '').trim();
  const title = String(artifact.title || id).trim();
  const status = String(artifact.status || 'active').trim() || 'active';
  const meta = payload.artifactMeta && typeof payload.artifactMeta === 'object'
    ? payload.artifactMeta
    : (payload.artifactMeta = {});
  const byType = meta.existingArtifactsByType && typeof meta.existingArtifactsByType === 'object'
    ? meta.existingArtifactsByType
    : (meta.existingArtifactsByType = {});
  const list = asArray(byType[type]).slice();
  const existingIdx = list.findIndex(it => it && (
    (id && (it.id === id || it.code === id))
    || (uid && it.uid === uid)
    || (path && it.path === path)
  ));
  const summary = {
    ...(existingIdx >= 0 ? list[existingIdx] : {}),
    uid,
    id,
    code: id,
    type,
    title,
    status,
    path,
  };
  if (existingIdx >= 0) list[existingIdx] = summary;
  else list.push(summary);
  byType[type] = list;

  const linkedReqIds = collectLinkedRequirementIds(artifact);
  const requirements = asArray(payload.requirements);
  if (linkedReqIds.length > 0 && requirements.length > 0) {
    const targetSummary = {
      uid,
      code: id,
      path,
      title,
      typeLabel: String(artifact.typeLabel || type),
    };
    for (const req of requirements) {
      if (!req || typeof req !== 'object') continue;
      const rid = String(req.id || req.reqId || '').trim();
      if (!linkedReqIds.includes(rid)) continue;
      const currentTargets = asArray(req.resolvedTargets).slice();
      const idx = currentTargets.findIndex(t => (
        (typeof t === 'string' && (t === uid || t === id))
        || (t && typeof t === 'object' && (t.uid === uid || t.code === id || (path && t.path === path)))
      ));
      if (idx >= 0) currentTargets[idx] = targetSummary;
      else currentTargets.push(targetSummary);
      req.resolvedTargets = currentTargets;
      if (Array.isArray(req.inRepoTargets) && !req.inRepoTargets.includes(id)) req.inRepoTargets.push(id);
      if (Array.isArray(req.allocatedTargets) && !req.allocatedTargets.includes(uid)) req.allocatedTargets.push(uid);
    }
  }
  return payload;
}

export function mergeOptimisticRequirementIntoPayload(payload, requirement) {
  if (!payload || typeof payload !== 'object' || !requirement || typeof requirement !== 'object') return payload;
  const id = String(requirement.id || requirement.reqId || '').trim();
  if (!id) return payload;
  const list = asArray(payload.requirements).slice();
  const idx = list.findIndex(it => it && String(it.id || it.reqId || '').trim() === id);
  if (idx >= 0) list[idx] = { ...list[idx], ...requirement, id };
  else list.push({ ...requirement, id });
  payload.requirements = list;
  const meta = payload.artifactMeta && typeof payload.artifactMeta === 'object' ? payload.artifactMeta : (payload.artifactMeta = {});
  const byType = meta.existingArtifactsByType && typeof meta.existingArtifactsByType === 'object' ? meta.existingArtifactsByType : (meta.existingArtifactsByType = {});
  const reqList = asArray(byType.requirement).slice();
  const rIdx = reqList.findIndex(it => it && String(it.id || it.code || '') === id);
  const summary = { ...(rIdx >= 0 ? reqList[rIdx] : {}), uid: `requirement:${id}`, id, code: id, type: 'requirement', title: String(requirement.title || id), status: String(requirement.status || 'active') };
  if (rIdx >= 0) reqList[rIdx] = summary;
  else reqList.push(summary);
  byType.requirement = reqList;
  return payload;
}

export function createDebouncedSingleFlightRefresh({ delayMs = 50 } = {}) {
  let timer = null;
  let running = null;
  let pendingTask = null;
  const waiters = [];
  const waitMs = Math.max(1, Number(delayMs) || 50);
  const resolveWaiters = () => {
    const pending = waiters.splice(0, waiters.length);
    for (const resolve of pending) resolve(null);
  };
  const armTimer = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(runTask, waitMs);
  };
  const runTask = () => {
    timer = null;
    if (running) return;
    const task = pendingTask;
    pendingTask = null;
    if (typeof task !== 'function') {
      resolveWaiters();
      return;
    }
    const p = Promise.resolve()
      .then(() => task())
      .catch(() => null)
      .finally(() => {
        if (running === p) running = null;
        if (typeof pendingTask === 'function') armTimer();
        else resolveWaiters();
      });
    running = p;
  };
  const schedule = task => {
    pendingTask = typeof task === 'function' ? task : null;
    if (!running) armTimer();
    return new Promise(resolve => {
      waiters.push(resolve);
    });
  };
  const flush = async () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (running) await running;
    if (typeof pendingTask === 'function') {
      const task = pendingTask;
      pendingTask = null;
      await Promise.resolve().then(() => task()).catch(() => null);
    }
    resolveWaiters();
    return null;
  };
  const cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    pendingTask = null;
    resolveWaiters();
  };
  return {
    schedule,
    flush,
    cancel,
    isPending: () => Boolean(timer || running || pendingTask),
  };
}

const schedulersByKey = new Map();

export function getRepoRefreshScheduler(key = 'default', opts = {}) {
  const k = String(key || 'default');
  if (!schedulersByKey.has(k)) {
    schedulersByKey.set(k, createDebouncedSingleFlightRefresh(opts));
  }
  return schedulersByKey.get(k);
}

export function scheduleBackgroundRepoRefresh(key, task, opts = {}) {
  return getRepoRefreshScheduler(key, opts).schedule(task);
}

export function flushBackgroundRepoRefresh(key = 'default') {
  return schedulersByKey.has(String(key || 'default'))
    ? schedulersByKey.get(String(key || 'default')).flush()
    : Promise.resolve(null);
}

export function resetBackgroundRepoRefreshForTests() {
  for (const scheduler of schedulersByKey.values()) scheduler.cancel();
  schedulersByKey.clear();
}
