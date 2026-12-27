// @requirement REQ-STUDIO-045
// @spec SPEC-STUDIO-20261227-2
// Shared frozen exact completion-status table, spec/subtask conflict detection and deterministic ordering.

const CHINESE_COMPLETED = String.fromCodePoint(0x5df2, 0x5b8c, 0x6210);
const CHINESE_ARCHIVED = String.fromCodePoint(0x5df2, 0x5f52, 0x6863);

export const COMPLETED_STATUS_TOKENS = Object.freeze([
  'done',
  'completed',
  'passed',
  'verified',
  'accepted',
  'archived',
  'resolved',
  CHINESE_COMPLETED,
  CHINESE_ARCHIVED,
]);

const COMPLETED_STATUS_LOOKUP = Object.freeze(
  Object.fromEntries(COMPLETED_STATUS_TOKENS.map(token => [token, true])),
);

export function normalizeCompletionStatusToken(raw) {
  return String(raw ?? '').trim().toLowerCase();
}

export function isCompletedStatus(raw) {
  const token = normalizeCompletionStatusToken(raw);
  return Boolean(token) && Object.hasOwn(COMPLETED_STATUS_LOOKUP, token);
}

export function evaluateSpecSubtaskConflict(specStatus, subtaskStatuses = []) {
  const specToken = normalizeCompletionStatusToken(specStatus);
  const statuses = (Array.isArray(subtaskStatuses) ? subtaskStatuses : [])
    .map(normalizeCompletionStatusToken)
    .filter(Boolean);
  const specCompleted = Boolean(specToken) && isCompletedStatus(specToken);
  const hasSubtasks = statuses.length > 0;
  const allSubtasksCompleted = hasSubtasks && statuses.every(status => isCompletedStatus(status));
  const anySubtaskCompleted = statuses.some(status => isCompletedStatus(status));
  const hasConflict = Boolean(specToken && hasSubtasks && (specCompleted !== allSubtasksCompleted));
  return { specCompleted, allSubtasksCompleted, anySubtaskCompleted, hasConflict };
}

export function reconcileSpecTaskStatusConflicts(milestones = [], tasks = []) {
  const msList = Array.isArray(milestones) ? milestones : [];
  const taskList = Array.isArray(tasks) ? tasks : [];
  const tasksByMs = new Map();
  for (const task of taskList) {
    if (!task || typeof task !== 'object') continue;
    const key = String(task.milestoneId ?? '');
    if (!tasksByMs.has(key)) tasksByMs.set(key, []);
    tasksByMs.get(key).push(task);
  }
  let conflictCount = 0;
  for (const ms of msList) {
    if (!ms || typeof ms !== 'object') continue;
    const msTasks = tasksByMs.get(String(ms.milestoneId ?? '')) || [];
    const specStatus = ms.specStatus ?? msTasks.find(task => task && task.specStatus)?.specStatus ?? '';
    if (!normalizeCompletionStatusToken(specStatus)) continue;
    const result = evaluateSpecSubtaskConflict(specStatus, msTasks.map(task => task.status));
    ms.statusConflict = result.hasConflict;
    for (const task of msTasks) {
      task.statusConflict = result.hasConflict;
    }
    if (result.hasConflict) {
      conflictCount += 1;
      ms.status = 'blocked';
    }
  }
  return { conflictCount };
}

export function collectSpecStatusConflicts(milestones = [], tasks = []) {
  const msList = Array.isArray(milestones) ? milestones : [];
  const taskList = Array.isArray(tasks) ? tasks : [];
  const msById = new Map();
  const tasksByMs = new Map();
  for (const ms of msList) {
    if (!ms || typeof ms !== 'object') continue;
    const key = String(ms.milestoneId ?? '');
    if (key) msById.set(key, ms);
  }
  for (const task of taskList) {
    if (!task || typeof task !== 'object') continue;
    const key = String(task.milestoneId ?? '');
    if (!tasksByMs.has(key)) tasksByMs.set(key, []);
    tasksByMs.get(key).push(task);
  }
  const conflictedMilestoneIds = new Set();
  const conflictedTaskIds = new Set();
  for (const [msKey, ms] of msById.entries()) {
    const msTasks = tasksByMs.get(msKey) || [];
    const specStatus = ms.specStatus ?? msTasks.find(task => task && task.specStatus)?.specStatus ?? '';
    if (!normalizeCompletionStatusToken(specStatus)) {
      if (ms.statusConflict === true) conflictedMilestoneIds.add(msKey);
      continue;
    }
    const result = evaluateSpecSubtaskConflict(specStatus, msTasks.map(task => task.status));
    if (result.hasConflict || ms.statusConflict === true) {
      conflictedMilestoneIds.add(msKey);
      for (const task of msTasks) {
        if (task.taskId) conflictedTaskIds.add(String(task.taskId));
      }
    }
  }
  for (const task of taskList) {
    if (!task || typeof task !== 'object') continue;
    const taskId = String(task.taskId ?? task.id ?? '');
    if (task.statusConflict === true && taskId) conflictedTaskIds.add(taskId);
    const msKey = String(task.milestoneId ?? '');
    if (!msById.has(msKey) && normalizeCompletionStatusToken(task.specStatus)) {
      if (evaluateSpecSubtaskConflict(task.specStatus, [task.status]).hasConflict && taskId) {
        conflictedTaskIds.add(taskId);
      }
    }
  }
  return {
    conflictedMilestoneIds,
    conflictedTaskIds,
    hasConflict: conflictedMilestoneIds.size > 0 || conflictedTaskIds.size > 0,
  };
}

function parseVersionParts(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const match = /(\d+(?:\.\d+)*)/.exec(text);
  if (!match) return null;
  return match[1].split('.').map(part => Number(part) || 0);
}

function compareVersionDesc(left, right) {
  const a = parseVersionParts(left);
  const b = parseVersionParts(right);
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av !== bv) return bv - av;
  }
  return 0;
}

function readDateMs(item, getDate) {
  if (typeof getDate === 'function') {
    const value = getDate(item);
    const ms = typeof value === 'number' ? value : Date.parse(String(value ?? ''));
    return Number.isFinite(ms) ? ms : null;
  }
  for (const key of ['updatedAt', 'recordedAt', 'completedAt', 'createdAt', 'at', 'date', 'timestamp']) {
    const value = item?.[key];
    if (!value) continue;
    const ms = typeof value === 'number' ? value : Date.parse(String(value));
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

function readVersionValue(item, getVersion) {
  if (typeof getVersion === 'function') return getVersion(item);
  for (const key of ['version', 'specVersion', 'recordedVersion', 'orderVersion']) {
    const value = item?.[key];
    if (value !== undefined && value !== null && String(value).trim() !== '') return value;
  }
  return '';
}

function readItemId(item, getId) {
  if (typeof getId === 'function') return String(getId(item) ?? '');
  return String(item?.taskId ?? item?.milestoneId ?? item?.sessionId ?? item?.id ?? item?.uid ?? '');
}

function readItemStatus(item, getStatus) {
  if (typeof getStatus === 'function') return getStatus(item);
  return item?.status ?? item?.runStatus ?? '';
}

function readItemConflict(item, isConflict) {
  if (typeof isConflict === 'function') return Boolean(isConflict(item));
  return item?.statusConflict === true;
}

export function compareDeterministicListItems(a, b, options = {}) {
  const { getStatus, getId, isConflict, getVersion, getDate } = options;
  const conflictA = readItemConflict(a, isConflict);
  const conflictB = readItemConflict(b, isConflict);
  const completedA = !conflictA && isCompletedStatus(readItemStatus(a, getStatus));
  const completedB = !conflictB && isCompletedStatus(readItemStatus(b, getStatus));
  const activeRank = (completedA ? 1 : 0) - (completedB ? 1 : 0);
  if (activeRank !== 0) return activeRank;
  const versionCmp = compareVersionDesc(readVersionValue(a, getVersion), readVersionValue(b, getVersion));
  if (versionCmp !== 0) return versionCmp;
  const dateA = readDateMs(a, getDate);
  const dateB = readDateMs(b, getDate);
  if (dateA !== dateB) {
    if (dateA === null) return 1;
    if (dateB === null) return -1;
    return dateB - dateA;
  }
  const idA = readItemId(a, getId);
  const idB = readItemId(b, getId);
  return idA < idB ? -1 : (idA > idB ? 1 : 0);
}
