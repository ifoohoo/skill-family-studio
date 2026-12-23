// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027
// 2D「子需求切片 × 全周期工序」看板与语义变更分流（triageRepositoryChanges）。

import { basename } from 'node:path';
import { loadConfig, scanArtifacts, triageRepositoryChanges } from 'artifact-graph';
import { inspectDownstreamExecutionReceipt, inspectDownstreamLockFreshness } from '../alignment-inspector.mjs';
import {
  formatHumanStatus,
  humanizeDocumentBaseTitle,
  summarizePathsByCapability,
} from '../human-semantic-summary.mjs';
import { sanitizePublicText } from '../markdown-render.mjs';
import { collectGraphTrackedMarkdown, scanReviewReceipts } from '../rollout-matrix-inspector.mjs';
import { projectA2Value } from '../i18n/a2-projection.mjs';
import {
  WORKBENCH_SLICE_COLUMNS,
  WORKBENCH_SLICE_STATES,
  isContainedNonSymlinkFile,
} from './shared.mjs';

const SLICE_NODE_TYPE_LABELS = {
  requirement: '业务需求',
  user_story: '用户故事',
  story_source: '故事原件',
  story: '用户故事',
  scenario: '场景剧本',
  design: '架构设计',
  spec: '实施规格',
  domain_model: '领域模型',
  api_contract: '接口契约',
  ui_contract: '界面契约',
  implementation: '代码实现',
  agent_skill: '技能指令',
  test: '自动化测试',
  e2e_test: '端到端验证',
  skill_test_plan: '测试方案',
  feature: '产品特性',
};

/**
 * 2D「子需求切片 × 全周期工序」看板 + 语义变更分流（triageRepositoryChanges）。
 */
async function buildSlicesBoardPayloadCore({ repoReal, repoRecord = null } = {}) {
  if (!repoReal) {
    return {
      ok: true,
      columns: WORKBENCH_SLICE_COLUMNS,
      states: WORKBENCH_SLICE_STATES,
      slices: [],
      triage: { available: false, files: [], summary: { totalChangedFiles: 0, cosmeticProseCount: 0, substantiveSemanticCount: 0, structuralRelationCount: 0, autoRefreshLockFiles: [], downstreamSyncRequiredCount: 0 }, downstreamSyncRequired: [] },
    };
  }

  const [graphInfo, execReceipt, lockFreshness] = await Promise.all([
    collectGraphTrackedMarkdown(repoReal),
    inspectDownstreamExecutionReceipt(repoReal).catch(() => ({ passed: false })),
    inspectDownstreamLockFreshness(repoReal).catch(() => ({ fresh: false, hasCodeLocks: false })),
  ]);
  const reviewSummary = await scanReviewReceipts(repoReal, graphInfo);

  let triageReport = null;
  try {
    const rawTriage = await triageRepositoryChanges({ root: repoReal });
    const mappedFiles = (rawTriage.files || []).map(f => ({
      filePath: sanitizePublicText(f.filePath),
      classification: f.classification,
      recommendedAction: f.recommendedAction,
      statusBadge: f.statusBadge,
      reasons: f.reasons || [],
      changeStatus: f.changeStatus,
      directNodeUids: f.directNodeUids || [],
      downstreamSyncRequired: (f.downstreamSyncRequired || []).map(d => ({
        ...d,
        path: sanitizePublicText(d.path || ''),
      })),
    }));
    const cosmeticFiles = mappedFiles.filter(f => f.classification === 'cosmetic_prose');
    const substantiveFiles = mappedFiles.filter(f => f.classification === 'substantive_semantic');
    const structuralFiles = mappedFiles.filter(f => f.classification === 'structural_relation');
    const mappedDownstream = (rawTriage.downstreamSyncRequired || []).map(d => ({
      ...d,
      path: sanitizePublicText(d.path || ''),
    }));
    triageReport = {
      available: true,
      mode: rawTriage.mode,
      files: mappedFiles,
      summary: {
        ...(rawTriage.summary || {}),
        totalChangedFiles: mappedFiles.length,
        cosmeticProseCount: cosmeticFiles.length,
        substantiveSemanticCount: substantiveFiles.length,
        structuralRelationCount: structuralFiles.length,
        autoRefreshLockFiles: cosmeticFiles.map(f => f.filePath),
        downstreamSyncRequiredCount: mappedDownstream.length,
      },
      downstreamSyncRequired: mappedDownstream,
    };
  } catch (err) {
    const fallbackFiles = [];
    if (!lockFreshness.lockPresent) {
      for (const gf of graphInfo.files || []) {
        fallbackFiles.push({
          filePath: sanitizePublicText(gf.relPath),
          classification: 'substantive_semantic',
          recommendedAction: 'sync_downstream',
          statusBadge: '🟠 待入锁/增量同步',
          reasons: ['未初始化 Git 或尚未生成版本锁，检测到待纳管受管制品'],
          changeStatus: 'untracked',
          directNodeUids: [],
          downstreamSyncRequired: [],
        });
      }
      if (await isContainedNonSymlinkFile(repoReal, 'artifact-profiles/project.yaml')) {
        fallbackFiles.push({
          filePath: 'artifact-profiles/project.yaml',
          classification: 'substantive_semantic',
          recommendedAction: 'sync_downstream',
          statusBadge: '🟠 待入锁/增量同步',
          reasons: ['新增项目画像声明'],
          changeStatus: 'untracked',
          directNodeUids: [],
          downstreamSyncRequired: [],
        });
      }
    }
    triageReport = {
      available: fallbackFiles.length > 0,
      error: fallbackFiles.length > 0 ? null : sanitizePublicText(err?.message || '当前目录无 Git 历史或图谱配置，暂无法执行增量变更分流。'),
      files: fallbackFiles,
      summary: {
        totalChangedFiles: fallbackFiles.length,
        cosmeticProseCount: 0,
        substantiveSemanticCount: fallbackFiles.length,
        structuralRelationCount: 0,
        autoRefreshLockFiles: [],
        downstreamSyncRequiredCount: 0,
      },
      downstreamSyncRequired: [],
    };
  }

  const impactedUids = new Set();
  const impactedPaths = new Set();
  for (const f of triageReport.files || []) {
    if (f.classification !== 'cosmetic_prose') {
      impactedPaths.add(f.filePath);
      for (const uid of f.directNodeUids || []) impactedUids.add(uid);
    }
    for (const ds of f.downstreamSyncRequired || []) {
      if (ds.uid) impactedUids.add(ds.uid);
      if (ds.path) impactedPaths.add(ds.path);
    }
  }
  for (const ds of triageReport.downstreamSyncRequired || []) {
    if (ds.uid) impactedUids.add(ds.uid);
    if (ds.path) impactedPaths.add(ds.path);
  }

  let graph = { nodes: [], edges: [] };
  try {
    const schema = await loadConfig(repoReal);
    graph = await scanArtifacts(repoReal, schema);
  } catch {
    graph = { nodes: [], edges: [] };
  }

  const nodeByUid = new Map((graph.nodes || []).map(n => [n.uid, n]));
  const nodeByPath = new Map();
  for (const n of graph.nodes || []) {
    if (n?.path && !nodeByPath.has(n.path)) nodeByPath.set(n.path, n);
  }

  for (const f of triageReport.files || []) {
    const directNode = (f.directNodeUids || []).map(u => nodeByUid.get(u)).find(Boolean)
      || nodeByPath.get(f.filePath)
      || null;
    f.displayTitle = humanizeDocumentBaseTitle(f.filePath || '', directNode?.title || '');
    const cleanReasons = (f.reasons || [])
      .map(r => String(r || '').replace(/\u00b7/g, ' ').trim())
      .filter(Boolean);
    f.changeWhyAndWhat = f.classification === 'cosmetic_prose'
      ? (cleanReasons[0] || '仅调整措辞或版式，未改变业务规则，可直接刷新版本锁')
      : (cleanReasons.join('；') || `${summarizePathsByCapability([f.filePath], { verb: '更新' })}，需同步核对下游关联制品`);
    f.downstreamSyncItems = (f.downstreamSyncRequired || []).map(d => {
      const dn = (d.uid && nodeByUid.get(d.uid)) || (d.path && nodeByPath.get(d.path)) || null;
      return {
        uid: d.uid || dn?.uid || '',
        code: dn?.code || d.code || '',
        path: d.path || dn?.path || '',
        title: humanizeDocumentBaseTitle(d.path || dn?.path || '', dn?.title || d.title || ''),
      };
    });
  }
  triageReport.downstreamSyncItems = (triageReport.downstreamSyncRequired || []).map(d => {
    const dn = (d.uid && nodeByUid.get(d.uid)) || (d.path && nodeByPath.get(d.path)) || null;
    return {
      uid: d.uid || dn?.uid || '',
      code: dn?.code || d.code || '',
      path: d.path || dn?.path || '',
      title: humanizeDocumentBaseTitle(d.path || dn?.path || '', dn?.title || d.title || ''),
    };
  });
  const neighborsOf = new Map();
  for (const e of graph.edges || []) {
    if (!neighborsOf.has(e.from)) neighborsOf.set(e.from, new Set());
    if (!neighborsOf.has(e.to)) neighborsOf.set(e.to, new Set());
    neighborsOf.get(e.from).add(e.to);
    neighborsOf.get(e.to).add(e.from);
  }

  const matchedReviewPaths = new Set(reviewSummary.matchedPaths || []);
  const driftedReviewPaths = new Set(reviewSummary.driftedPaths || []);
  const failedReviewPaths = new Set(reviewSummary.failedPaths || []);

  // 主切片行优先采用 feature (STU* / FEAT*) 与未归并到 feature 的 requirement (REQ-*)
  const featureNodes = (graph.nodes || []).filter(n => n.type === 'feature');
  const reqNodes = (graph.nodes || []).filter(n => n.type === 'requirement');
  const sliceSeeds = featureNodes.length > 0 ? [...featureNodes, ...reqNodes.filter(req => {
    const adj = neighborsOf.get(req.uid) || new Set();
    return ![...adj].some(uid => uid.startsWith('feature:'));
  })] : reqNodes;

  const slices = sliceSeeds.map(seed => {
    const adj = [...(neighborsOf.get(seed.uid) || [])].map(uid => nodeByUid.get(uid)).filter(Boolean);
    const secondHop = [];
    for (const n of adj) {
      for (const n2Uid of neighborsOf.get(n.uid) || []) {
        const n2 = nodeByUid.get(n2Uid);
        if (n2 && n2.uid !== seed.uid && !adj.some(x => x.uid === n2.uid) && !secondHop.some(x => x.uid === n2.uid)) {
          secondHop.push(n2);
        }
      }
    }
    const related = [seed, ...adj, ...secondHop];

    const byTypes = types => related.filter(n => types.includes(n.type));
    const reqStories = byTypes(['requirement', 'user_story', 'story_source', 'story']);
    const scenDesign = byTypes(['scenario', 'design', 'spec', 'domain_model', 'api_contract', 'ui_contract']);
    const implSkills = byTypes(['implementation', 'agent_skill']);
    const testNodes = byTypes(['test', 'e2e_test', 'skill_test_plan']);

    const checkGroupSync = nodes => nodes.some(n => impactedUids.has(n.uid) || impactedPaths.has(n.path));
    const checkGroupDrift = nodes => nodes.some(n => driftedReviewPaths.has(n.path) || failedReviewPaths.has(n.path));

    const makeStageCell = (colId, nodes, extra = {}) => {
      const paths = [...new Set(nodes.map(n => sanitizePublicText(n.path)).filter(Boolean))];
      const items = nodes.map(n => {
        const cleanP = sanitizePublicText(n.path || '');
        return {
          uid: n.uid || '',
          code: n.code || '',
          path: cleanP,
          title: humanizeDocumentBaseTitle(cleanP, n.title || '') || n.title || n.code || '受管制品',
          typeLabel: n.typeLabel || SLICE_NODE_TYPE_LABELS[n.type] || '受管制品',
          statusLabel: formatHumanStatus(n.status || 'active'),
        };
      });
      if (extra.forceState) {
        return { columnId: colId, state: extra.forceState, ...WORKBENCH_SLICE_STATES[extra.forceState], count: nodes.length, paths, items, detail: extra.detail };
      }
      if (checkGroupSync(nodes)) {
        return { columnId: colId, state: 'needs_sync', ...WORKBENCH_SLICE_STATES.needs_sync, count: nodes.length, paths, items, detail: '检测到上游或本层实质变更，需增量同步并复审。' };
      }
      if (checkGroupDrift(nodes)) {
        return { columnId: colId, state: 'pending_review', ...WORKBENCH_SLICE_STATES.pending_review, count: nodes.length, paths, items, detail: '审阅摘要已漂移或未通过，等待独立复审。' };
      }
      if (nodes.length === 0) {
        return { columnId: colId, state: 'planned', ...WORKBENCH_SLICE_STATES.planned, count: 0, paths: [], items: [], detail: '尚未绑定该阶段制品。' };
      }
      const allDraft = nodes.every(n => ['planned', 'proposed', 'captured'].includes(String(n.status || '').toLowerCase()));
      if (allDraft) {
        return { columnId: colId, state: 'in_progress', ...WORKBENCH_SLICE_STATES.in_progress, count: nodes.length, paths, items, detail: `${nodes.length} 项进行中（草稿/规划态）。` };
      }
      const anyMatchedReview = nodes.some(n => matchedReviewPaths.has(n.path));
      if (extra.requireReceipt) {
        if (execReceipt.passed) {
          return { columnId: colId, state: 'verified', ...WORKBENCH_SLICE_STATES.verified, count: nodes.length, paths, items, detail: `${nodes.length} 项测试关联且实测收据通过。` };
        }
        return { columnId: colId, state: 'in_progress', ...WORKBENCH_SLICE_STATES.in_progress, count: nodes.length, paths, items, detail: `${nodes.length} 项已绑定测试，待补实测通过收据。` };
      }
      if (colId === 'impl_skill') {
        if (lockFreshness.fresh) {
          return { columnId: colId, state: 'verified', ...WORKBENCH_SLICE_STATES.verified, count: nodes.length, paths, items, detail: `${nodes.length} 项代码/技能实现已入锁核验。` };
        }
        return { columnId: colId, state: 'in_progress', ...WORKBENCH_SLICE_STATES.in_progress, count: nodes.length, paths, items, detail: `${nodes.length} 项实现已绑定，待刷新版本锁。` };
      }
      if (anyMatchedReview || nodes.every(n => ['active', 'approved', 'verified', 'accepted', 'done'].includes(String(n.status || '').toLowerCase()))) {
        const stKey = anyMatchedReview || colId === 'story_req' ? 'verified' : 'pending_review';
        return {
          columnId: colId,
          state: stKey,
          ...WORKBENCH_SLICE_STATES[stKey],
          count: nodes.length,
          paths,
          items,
          detail: stKey === 'verified' ? `${nodes.length} 项已定稿核验。` : `${nodes.length} 项已定稿，待独立审阅收据覆盖。`,
        };
      }
      return { columnId: colId, state: 'in_progress', ...WORKBENCH_SLICE_STATES.in_progress, count: nodes.length, paths, items, detail: `${nodes.length} 项推进中。` };
    };

    const reviewTargets = scenDesign.filter(n => n.type === 'design' || n.type === 'spec');
    const reviewCandidates = reviewTargets.length > 0 ? reviewTargets : [seed];
    const allReviewMatched = reviewCandidates.length > 0 && reviewCandidates.every(n => matchedReviewPaths.has(n.path));
    const anyReviewDrift = reviewCandidates.some(n => driftedReviewPaths.has(n.path) || failedReviewPaths.has(n.path));
    const reviewCellState = checkGroupSync(reviewCandidates) || anyReviewDrift
      ? 'needs_sync'
      : (allReviewMatched && lockFreshness.fresh ? 'verified' : (reviewCandidates.length > 0 ? 'pending_review' : 'planned'));

    const stageCells = {
      story_req: makeStageCell('story_req', reqStories.length > 0 ? reqStories : [seed]),
      scenario_design: makeStageCell('scenario_design', scenDesign),
      impl_skill: makeStageCell('impl_skill', implSkills),
      test_receipt: makeStageCell('test_receipt', testNodes, { requireReceipt: true }),
      review_lock: makeStageCell('review_lock', reviewCandidates, {
        forceState: reviewCellState,
        detail: reviewCellState === 'verified'
          ? '独立审阅 SHA-256 与版本锁均已对齐。'
          : (reviewCellState === 'needs_sync'
            ? '关联制品发生实质变更或审阅摘要漂移，需增量同步并复审。'
            : '等待独立只读审阅签收与版本锁核销。'),
      }),
    };

    const cellVals = Object.values(stageCells);
    let overallState = 'in_progress';
    if (cellVals.some(c => c.state === 'needs_sync')) overallState = 'needs_sync';
    else if (cellVals.every(c => c.state === 'verified')) overallState = 'verified';
    else if (cellVals.some(c => c.state === 'pending_review')) overallState = 'pending_review';
    else if (cellVals.every(c => c.state === 'planned')) overallState = 'planned';

    const cleanSliceTitle = humanizeDocumentBaseTitle(seed.path || '', seed.title || '') || seed.title || seed.code;

    return {
      uid: seed.uid,
      code: seed.code,
      type: seed.type,
      title: cleanSliceTitle,
      displayTitle: cleanSliceTitle,
      path: sanitizePublicText(seed.path),
      overallState,
      overallMeta: WORKBENCH_SLICE_STATES[overallState],
      cells: stageCells,
    };
  });

  const canOneClickRefresh = (triageReport.summary?.cosmeticProseCount || 0) > 0
    && (triageReport.summary?.substantiveSemanticCount || 0) === 0
    && (triageReport.summary?.structuralRelationCount || 0) === 0;

  return {
    ok: true,
    repoName: repoRecord?.publicName || repoRecord?.name || basename(repoReal),
    columns: WORKBENCH_SLICE_COLUMNS,
    states: WORKBENCH_SLICE_STATES,
    slices,
    canOneClickRefresh,
    triage: triageReport,
  };
}

export async function buildSlicesBoardPayload(options = {}) {
  return projectA2Value(await buildSlicesBoardPayloadCore(options), options?.locale ?? null);
}
