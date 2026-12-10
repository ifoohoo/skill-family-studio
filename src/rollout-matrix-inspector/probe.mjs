// @feature STU005
// 横展追踪矩阵主探针：聚合活跃仓发现、7 列评估结果与全局完成率汇总。

import { homedir } from 'node:os';
import { sanitizePublicText } from '../markdown-render.mjs';
import {
  collectGraphTrackedMarkdown,
  detectArchetype,
  discoverRepoSkillsAndPlugins,
} from './discovery.mjs';
import {
  evaluateActiveProfileClean,
  evaluateChineseExpression,
  evaluateDualHostMount,
  evaluateIndependentReview,
  evaluateSkillFourQuestions,
  evaluateStoryScenarioChain,
  evaluateTestDesignReceipt,
} from './evaluators.mjs';
import { scanReviewReceipts } from './review-receipts.mjs';
import { ROLLOUT_MATRIX_COLUMNS } from './shared.mjs';

export async function probeBootstrapRolloutMatrix(probedRepos, { homeDir = homedir() } = {}) {
  const activeRepos = (Array.isArray(probedRepos) ? probedRepos : [])
    .filter(r => r && (r.ring === 'core' || r.ring === 'method' || r.ring === 'consumer'));

  const rows = await Promise.all(activeRepos.map(async r => {
    const repoReal = r.live?.existsOnDisk && r.live?.realPath ? r.live.realPath : null;
    const skillDiscovery = await discoverRepoSkillsAndPlugins(repoReal, r.publicName);
    const { archetype, archetypeLabel } = await detectArchetype(repoReal, r.publicName, skillDiscovery.skills.length > 0);
    const graphInfo = await collectGraphTrackedMarkdown(repoReal);
    const reviewSummary = await scanReviewReceipts(repoReal, graphInfo);

    const [dualHostMount, testDesignReceipt, chineseExpression, storyScenarioChain] = await Promise.all([
      evaluateDualHostMount(repoReal, r.publicName, skillDiscovery, homeDir, archetype),
      evaluateTestDesignReceipt(repoReal, archetype, r.live?.locksAndReceipt),
      evaluateChineseExpression(repoReal, graphInfo, reviewSummary),
      evaluateStoryScenarioChain(repoReal, graphInfo),
    ]);

    const activeProfileClean = evaluateActiveProfileClean(repoReal, graphInfo, r.live?.locksAndReceipt?.lockPresent);
    const skillFourQuestions = evaluateSkillFourQuestions(skillDiscovery);
    const independentReview = evaluateIndependentReview(reviewSummary);

    const cells = {
      dual_host_mount: dualHostMount,
      active_profile_clean: activeProfileClean,
      skill_four_questions: skillFourQuestions,
      story_scenario_chain: storyScenarioChain,
      chinese_expression: chineseExpression,
      test_design_receipt: testDesignReceipt,
      independent_review: independentReview,
    };

    let verifiedCount = 0;
    let partialCount = 0;
    let pendingCount = 0;
    let applicableCount = 0;
    for (const col of ROLLOUT_MATRIX_COLUMNS) {
      const c = cells[col.id];
      if (!c || c.status === 'not_applicable') continue;
      applicableCount += 1;
      if (c.status === 'verified') verifiedCount += 1;
      else if (c.status === 'partial') partialCount += 1;
      else pendingCount += 1;
    }

    return {
      id: r.id,
      publicName: sanitizePublicText(r.publicName || r.name || r.id),
      ring: r.ring,
      ringBadge: r.ringBadge,
      studioRepoId: r.studioRepoId || null,
      existsOnDisk: Boolean(repoReal),
      version: r.live?.sourceVersion?.version || null,
      archetype,
      archetypeLabel,
      cells,
      verifiedCount,
      partialCount,
      pendingCount,
      applicableCount,
      allVerified: applicableCount > 0 && verifiedCount === applicableCount,
    };
  }));

  let dualHostReadyCount = 0;
  let dualHostBridgedCount = 0;
  let dualHostApplicableCount = 0;
  let verifiedCells = 0;
  let partialCells = 0;
  let pendingCells = 0;
  let applicableCells = 0;

  for (const row of rows) {
    const dm = row.cells.dual_host_mount;
    if (dm && dm.status !== 'not_applicable') {
      dualHostApplicableCount += 1;
      if (dm.status === 'verified') dualHostReadyCount += 1;
      else if (dm.status === 'partial') dualHostBridgedCount += 1;
    }
    verifiedCells += row.verifiedCount;
    partialCells += row.partialCount;
    pendingCells += row.pendingCount;
    applicableCells += row.applicableCount;
  }

  return {
    probedAt: new Date().toISOString(),
    columns: ROLLOUT_MATRIX_COLUMNS,
    rows,
    summary: {
      totalRepos: rows.length,
      dualHostReadyCount,
      dualHostBridgedCount,
      dualHostApplicableCount,
      verifiedCells,
      partialCells,
      pendingCells,
      applicableCells,
      completionPercent: applicableCells > 0 ? Math.round((verifiedCells / applicableCells) * 100) : 0,
    },
  };
}
