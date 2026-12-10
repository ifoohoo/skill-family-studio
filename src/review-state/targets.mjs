// @requirement REQ-STUDIO-019
// @feature STU002
// @feature STU022
// @scenario S-027

/**
 * 审阅台账标识规范化、原型安全校验与四态自动感知状态计算纯函数。
 */

export const DEFAULT_STUDIO_REVIEWS_PATH = '.skill-family-studio/reviews.json';
export const LEGACY_WORKBENCH_REVIEWS_PATH = 'artifacts/reviews/workbench-reviews.json';

export const REVIEW_STATUS_META = Object.freeze({
  pending: { id: 'pending', label: '待审阅', tone: 'zinc', dot: '⚪' },
  reviewing: { id: 'reviewing', label: '审阅中', tone: 'indigo', dot: '🔵' },
  changes_requested: { id: 'changes_requested', label: '需修改', tone: 'amber', dot: '🟠' },
  approved: { id: 'approved', label: '已通过', tone: 'emerald', dot: '🟢' },
  deferred: { id: 'deferred', label: '暂缓', tone: 'purple', dot: '🟣' },
});

export const VALID_DECISION_STATUSES = new Set(Object.keys(REVIEW_STATUS_META));
export const VALID_DISPOSITIONS = new Set(['', 'retained', 'deferred', 'merged', 'abandoned', 'unknown']);
const TERMINAL_DECISION_STATUSES = new Set(['approved', 'changes_requested', 'deferred']);
export const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function cleanString(value, maxLen = 4000) {
  if (value === undefined || value === null) return '';
  return String(value).trim().slice(0, maxLen);
}

export function assertSafeObjectKeys(obj, label = '请求对象') {
  if (!obj || typeof obj !== 'object') return;
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      throw Object.assign(
        new Error(`${label}包含受保护的原型属性名 "${key}"，已拒绝写入以防原型污染。`),
        { statusCode: 400 },
      );
    }
    const val = obj[key];
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      assertSafeObjectKeys(val, label);
    }
  }
}

export function validateTargetId(target) {
  const clean = cleanString(target, 280);
  if (!clean || FORBIDDEN_OBJECT_KEYS.has(clean) || !/^[A-Za-z0-9_.:/#-]+$/.test(clean)) {
    throw Object.assign(
      new Error('无效的审阅对象标识 target：须为非空合法字符，且不得使用保留原型属性名。'),
      { statusCode: 400 },
    );
  }
  const parts = clean.split(/[:/#.]/);
  if (parts.some(part => FORBIDDEN_OBJECT_KEYS.has(part))) {
    throw Object.assign(
      new Error('无效的审阅对象标识 target：路径分段中不得包含 __proto__、constructor 或 prototype。'),
      { statusCode: 400 },
    );
  }
  return clean;
}

export function normalizeLegacyTargetKey(rawKey, defaultPrimaryRepoId = null) {
  const clean = validateTargetId(rawKey);
  if (clean.startsWith('repo:')) return clean;
  const ecoMatch = /^eco:([^:]+):(.+)$/.exec(clean);
  if (ecoMatch) {
    return validateTargetId(`repo:${ecoMatch[1]}:${ecoMatch[2]}`);
  }
  if (defaultPrimaryRepoId) {
    return validateTargetId(`repo:${defaultPrimaryRepoId}:${clean}`);
  }
  return clean;
}

export function splitQualifiedTargetId(qualifiedTarget) {
  const m = /^repo:([^:]+):(.+)$/.exec(String(qualifiedTarget ?? ''));
  if (m) return { repoId: m[1], rawTarget: m[2] };
  const eco = /^eco:([^:]+):(.+)$/.exec(String(qualifiedTarget ?? ''));
  if (eco) return { repoId: eco[1], rawTarget: eco[2] };
  return { repoId: null, rawTarget: String(qualifiedTarget ?? '') };
}

export function qualifyRepoTargetId(repoId, rawTarget) {
  const cleanTarget = validateTargetId(rawTarget);
  const cleanRepo = cleanString(repoId, 140);
  if (cleanRepo && (FORBIDDEN_OBJECT_KEYS.has(cleanRepo) || !/^[A-Za-z0-9_./-]+$/.test(cleanRepo))) {
    throw Object.assign(new Error(`无效的仓库标识 repo：${cleanRepo}`), { statusCode: 400 });
  }
  const embedded = splitQualifiedTargetId(cleanTarget);
  if (embedded.repoId !== null) {
    if (FORBIDDEN_OBJECT_KEYS.has(embedded.repoId) || !/^[A-Za-z0-9_./-]+$/.test(embedded.repoId)) {
      throw Object.assign(new Error(`target 内嵌了非法的仓库标识：${embedded.repoId}`), { statusCode: 400 });
    }
    if (cleanRepo && cleanRepo !== embedded.repoId) {
      throw Object.assign(
        new Error(`请求体 repo (${cleanRepo}) 与 target 内嵌仓库前缀 (${embedded.repoId}) 不一致。`),
        { statusCode: 400 },
      );
    }
    return validateTargetId(`repo:${embedded.repoId}:${embedded.rawTarget}`);
  }
  if (!cleanRepo) return cleanTarget;
  return validateTargetId(`repo:${cleanRepo}:${cleanTarget}`);
}

export function emptyReviewStore() {
  return {
    schemaVersion: 2,
    updatedAt: null,
    decisions: Object.create(null),
    annotations: [],
  };
}

export function countUnresolvedAnnotationsForTarget(store, qualifiedTarget) {
  const list = Array.isArray(store?.annotations) ? store.annotations : [];
  let count = 0;
  for (const ann of list) {
    if (ann && ann.target === qualifiedTarget && !ann.resolved) count += 1;
  }
  return count;
}

/**
 * 计算单篇制品的有效审阅状态（四态自动感知规则）：
 * 1. 若已显式给出终态结论（approved / changes_requested / deferred），以该结论为准；
 * 2. 若尚未给终态结论，但存在至少 1 条未解决批注，或用户显式点选了 reviewing，状态为 reviewing（审阅中）；
 * 3. 其余情况（无终态结论且无未解决批注）为 pending（待审阅）。
 */
export function computeEffectiveReviewStatus(qualifiedTarget, store) {
  const decisions = store?.decisions ?? {};
  const dec = Object.hasOwn(decisions, qualifiedTarget) ? decisions[qualifiedTarget] : null;
  const explicit = dec?.status || 'pending';
  if (TERMINAL_DECISION_STATUSES.has(explicit)) {
    return explicit;
  }
  if (countUnresolvedAnnotationsForTarget(store, qualifiedTarget) > 0) {
    return 'reviewing';
  }
  if (explicit === 'reviewing') {
    return 'reviewing';
  }
  return 'pending';
}
