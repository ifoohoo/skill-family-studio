// @requirement REQ-STUDIO-019
// @feature STU002
// @feature STU022
// @scenario S-027

/**
 * 引导式审阅阅读排序、仓库进度汇总与验收单 Markdown 导出。
 */

import { projectA2Value } from '../i18n/a2-projection.mjs';
import {
  REVIEW_STATUS_META,
  computeEffectiveReviewStatus,
  countUnresolvedAnnotationsForTarget,
  qualifyRepoTargetId,
  splitQualifiedTargetId,
} from './targets.mjs';

const READING_ORDER_TIER = Object.freeze({
  user_story: 10,
  story: 10,
  lifecycle: 12,
  lifecycle_story: 14,
  requirement: 18,
  prd: 19,
  spec: 20,
  scenario: 24,
  domain_model: 30,
  entity: 32,
  'domain-glossary': 32,
  'bounded-context-map': 33,
  decision: 34,
  business_article: 36,
  feature: 40,
  design: 42,
  interface_contracts: 44,
  data_contracts: 44,
  application_state_machines: 44,
  error_model: 44,
  agent_skill: 46,
  archify_diagram: 48,
  e2e_test: 54,
  'test-strategy': 56,
  'rule-golden-cases': 58,
  test: 60,
  implementation: 62,
});

export function sortItemsForGuidedReview(items = []) {
  return [...items].sort((a, b) => {
    const tierA = a.isMachineContract ? 52 : (READING_ORDER_TIER[a.type] ?? (typeof a.layerOrder === 'number' ? 10 + a.layerOrder * 10 : 45));
    const tierB = b.isMachineContract ? 52 : (READING_ORDER_TIER[b.type] ?? (typeof b.layerOrder === 'number' ? 10 + b.layerOrder * 10 : 45));
    if (tierA !== tierB) return tierA - tierB;
    return String(a.code ?? a.uid ?? '').localeCompare(String(b.code ?? b.uid ?? ''), 'zh-CN', { numeric: true });
  });
}

export function findNextGuidedReviewItem(orderedItems, store, repoId, currentTarget = null) {
  if (!Array.isArray(orderedItems) || orderedItems.length === 0) return null;
  const humanItems = orderedItems.filter(i => !i.isMachineContract);
  const pool = humanItems.length > 0 ? humanItems : orderedItems;
  const startIdx = currentTarget
    ? pool.findIndex(item => (item.uid || item.target) === currentTarget)
    : -1;
  const rotated = startIdx >= 0
    ? [...pool.slice(startIdx + 1), ...pool.slice(0, startIdx + 1)]
    : pool;

  // 优先找下一篇尚未终态签收（待审阅或审阅中）的人读文稿条目
  for (const item of rotated) {
    const rawId = item.uid || item.target;
    if (rawId === currentTarget && pool.length > 1) continue;
    const eff = computeEffectiveReviewStatus(qualifyRepoTargetId(repoId, rawId), store);
    if (eff === 'pending' || eff === 'reviewing') return item;
  }
  return rotated[0] ?? null;
}

export function summarizeRepoReviewProgress(repoId, reviewableRawTargets = [], store) {
  const counts = {
    total: reviewableRawTargets.length,
    approved: 0,
    reviewing: 0,
    changesRequested: 0,
    deferred: 0,
    pending: 0,
    decided: 0,
  };
  for (const raw of reviewableRawTargets) {
    const eff = computeEffectiveReviewStatus(qualifyRepoTargetId(repoId, raw), store);
    if (eff === 'approved') { counts.approved++; counts.decided++; }
    else if (eff === 'changes_requested') { counts.changesRequested++; counts.decided++; }
    else if (eff === 'deferred') { counts.deferred++; counts.decided++; }
    else if (eff === 'reviewing') counts.reviewing++;
    else counts.pending++;
  }
  return counts;
}

/**
 * 统一审阅签收失鲜判定纯函数（供 buildStudioReviewSummary 与 assertReviewGateClear 口径共用）：
 * - 双方均有 contentSha256 时仅以哈希是否变化判定；
 * - 历史无 contentSha256 的旧 approved：仅对非 baseline 条目按 Git 脏集/未合入提交判定（非 Git 目录按 mtimeMs > updatedAt + 1000ms）；
 * - 缺省字段全为 falsy 时不误伤内存夹具。
 */
export function isReviewDecisionStale(dec, itemMeta) {
  if (!dec || dec.status !== 'approved') return false;
  const meta = itemMeta && typeof itemMeta === 'object' ? itemMeta : null;
  const decHash = typeof dec.contentSha256 === 'string' && dec.contentSha256.trim() ? dec.contentSha256.trim() : '';
  const itemHash = typeof meta?.contentSha256 === 'string' && meta.contentSha256.trim() ? meta.contentSha256.trim() : '';
  if (decHash && itemHash) return decHash !== itemHash;
  if (decHash || meta?.reviewScope === 'baseline') return false;
  if (meta?.hasGit === true) {
    if (typeof dec.updatedAt === 'string' && dec.updatedAt.trim().length > 0) {
      return Boolean(meta.isDirty || meta.isCommittedUnmerged);
    }
    return false;
  }
  if (meta?.hasGit === false) {
    const decUpdatedMs = Date.parse(dec.updatedAt || '');
    const mtimeMs = Number(meta?.mtimeMs);
    return Number.isFinite(decUpdatedMs) && decUpdatedMs > 0
      && Number.isFinite(mtimeMs) && mtimeMs > decUpdatedMs + 1000;
  }
  return false;
}

export function buildStudioReviewSummary(store, { repos = [], generatedAt = new Date().toISOString(), itemMetaByTarget = null, locale = null } = {}) {
  const allTargets = new Set();
  for (const k of Object.keys(store?.decisions ?? {})) allTargets.add(k);
  for (const ann of Array.isArray(store?.annotations) ? store.annotations : []) {
    if (ann?.target) allTargets.add(ann.target);
  }

  const counts = {
    approved: 0,
    staleApproved: 0,
    reviewing: 0,
    changesRequested: 0,
    deferred: 0,
    pending: 0,
    totalTouched: 0,
    totalCatalogItems: repos.reduce((sum, r) => sum + (r.reviewableCount ?? r.nodeCount ?? 0), 0),
    totalAnnotations: Array.isArray(store?.annotations) ? store.annotations.length : 0,
    unresolvedAnnotations: 0,
    resolvedAnnotations: 0,
  };

  const repoBuckets = new Map();
  const ensureBucket = repoId => {
    const key = repoId || 'workspace';
    if (!repoBuckets.has(key)) {
      const meta = repos.find(r => r.id === key);
      repoBuckets.set(key, {
        repoId: key,
        repoName: meta?.name ?? key.split('/').pop(),
        groupLabel: meta?.groupLabel ?? meta?.group ?? '工作区',
        items: [],
        annotations: [],
      });
    }
    return repoBuckets.get(key);
  };

  for (const qTarget of [...allTargets].sort()) {
    const dec = Object.hasOwn(store?.decisions ?? {}, qTarget) ? store.decisions[qTarget] : null;
    const { repoId, rawTarget } = splitQualifiedTargetId(qTarget);
    const itemMeta = itemMetaByTarget instanceof Map
      ? (itemMetaByTarget.get(qTarget) || itemMetaByTarget.get(rawTarget) || null)
      : (itemMetaByTarget && typeof itemMetaByTarget === 'object' ? (itemMetaByTarget[qTarget] || itemMetaByTarget[rawTarget] || null) : null);
    const isStaleApproved = isReviewDecisionStale(dec, itemMeta);
    let eff = computeEffectiveReviewStatus(qTarget, store);
    if (isStaleApproved) {
      eff = countUnresolvedAnnotationsForTarget(store, qTarget) > 0 ? 'reviewing' : 'pending';
    }
    if (!isStaleApproved && eff === 'pending' && !dec?.note && !dec?.dispositionIntent) continue;
    counts.totalTouched += 1;
    if (isStaleApproved) counts.staleApproved += 1;
    if (eff === 'approved') counts.approved += 1;
    else if (eff === 'reviewing') counts.reviewing += 1;
    else if (eff === 'changes_requested') counts.changesRequested += 1;
    else if (eff === 'deferred') counts.deferred += 1;

    ensureBucket(repoId).items.push({
      target: qTarget,
      rawTarget,
      title: itemMeta?.title || '',
      summary: itemMeta?.summary || '',
      typeLabel: itemMeta?.typeLabel || '',
      effectiveStatus: eff,
      statusLabel: REVIEW_STATUS_META[eff]?.label ?? eff,
      dispositionIntent: dec?.dispositionIntent || '',
      note: dec?.note || '',
      unresolvedCount: countUnresolvedAnnotationsForTarget(store, qTarget),
      updatedAt: dec?.updatedAt || null,
    });
  }

  const unresolvedList = [];
  for (const ann of Array.isArray(store?.annotations) ? store.annotations : []) {
    if (ann.resolved) counts.resolvedAnnotations += 1;
    else counts.unresolvedAnnotations += 1;
    const { repoId, rawTarget } = splitQualifiedTargetId(ann.target);
    const enriched = { ...ann, repoId, rawTarget };
    if (!ann.resolved) unresolvedList.push(enriched);
    ensureBucket(repoId).annotations.push(enriched);
  }

  const groupedRepos = [...repoBuckets.values()].sort((a, b) => a.repoId.localeCompare(b.repoId));
  const md = [
    '# Skill Family Studio 设计与制品审阅验收单',
    '',
    `- **导出时间**：${generatedAt}`,
    `- **审阅状态汇总**：已通过 **${counts.approved}** | 审阅中 **${counts.reviewing}** | 需修改 **${counts.changesRequested}** | 暂缓 **${counts.deferred}**（全生态受审条目基数：${counts.totalCatalogItems}）`,
    `- **批注处理统计**：共 **${counts.totalAnnotations}** 条（待解决 **${counts.unresolvedAnnotations}** | 已解决 **${counts.resolvedAnnotations}**）`,
    '- **零侵入保证**：全部结论与批注集中保存在 Studio 本地台账，未修改任何受审仓库的 Git 跟踪文件。',
    '',
  ];
  if (!groupedRepos.length) {
    md.push('当前尚无已记录的审阅结论或批注。', '');
  } else {
    for (const bucket of groupedRepos) {
      md.push(`## ${bucket.groupLabel} | ${bucket.repoName} (\`${bucket.repoId}\`)`, '');
      for (const item of bucket.items) {
        const displayHead = item.title
          ? `${item.title} (\`${item.rawTarget}\`)`
          : `\`${item.rawTarget}\``;
        const extra = [
          item.summary ? `简介：${item.summary}` : '',
          item.unresolvedCount > 0 ? `待解决批注 ${item.unresolvedCount} 条` : '',
          item.dispositionIntent ? `处置意向：${item.dispositionIntent}` : '',
          item.note ? `结论说明：${item.note}` : '',
        ].filter(Boolean).join('；');
        md.push(`- **[${item.statusLabel}]** ${displayHead}${extra ? ` — ${extra}` : ''}`);
      }
      md.push('');
    }
  }
  if (unresolvedList.length > 0) {
    md.push('## 待解决批注清单', '');
    for (const a of unresolvedList) {
      md.push(`- [${a.repoId || 'workspace'}] \`${a.rawTarget}\`${a.anchor ? ` (#${a.anchor})` : ''}：${a.body}${a.quote ? `（摘录：「${a.quote.replace(/\s+/g, ' ').slice(0, 100)}」）` : ''}`);
    }
    md.push('');
  }
  return projectA2Value({ generatedAt, counts, repos: groupedRepos, unresolvedAnnotations: unresolvedList, markdown: md.join('\n') }, locale);
}
