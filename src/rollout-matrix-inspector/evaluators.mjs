// @feature STU005
// 横展追踪矩阵 7 列独立评估器（双宿主挂载、图谱画像、四问、诉求故事场景、中文表达、测试收据、独立审阅）。

import { projectA2Value } from '../i18n/a2-projection.mjs';
import { readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { VERSION_LOCK_PATH } from 'artifact-graph';
import { inspectDownstreamExecutionReceipt } from '../alignment-inspector.mjs';
import {
  isContainedDir,
  isContainedFile,
  isSafeSingleSegment,
  makeCell,
  readContainedJson,
  statDirFollowSymlink,
  statFileFollowSymlink,
  walkRepoRelFiles,
} from './shared.mjs';

async function evaluateDualHostMountCore(repoReal, publicName, skillDiscovery, homeDir, archetype) {
  const { skills, sourceNativeReady, candidatePluginNames, nativePluginDirs } = skillDiscovery;
  if (skills.length === 0) {
    return makeCell({
      columnId: 'dual_host_mount',
      status: 'not_applicable',
      dot: '⚪',
      badgeTone: 'zinc',
      shortLabel: '⚪ 非插件仓免装',
      detail: '未检测到源技能目录（SKILL.md），该仓库属于纯工具库或治理统筹仓，免除双宿主插件安装。',
      metrics: { totalSkills: 0, sourceNativeReady: false, agyMounted: false, dshMounted: false },
      evidencePaths: [],
    });
  }
  if (archetype === 'portfolio-governance' && !sourceNativeReady) {
    return makeCell({
      columnId: 'dual_host_mount',
      status: 'not_applicable',
      dot: '⚪',
      badgeTone: 'zinc',
      shortLabel: '⚪ 市场治理仓免装',
      detail: '该仓库为市场聚合治理仓（仅含仓内维护技能，无对外分发 plugin.json），免除全局双宿主插件安装。',
      metrics: { totalSkills: skills.length, sourceNativeReady: false, agyMounted: false, dshMounted: false },
      evidencePaths: skills.slice(0, 4).map(s => s.relPath),
    });
  }

  let agyMounted = false;
  let agyMatchedPlugin = null;
  for (const pName of candidatePluginNames) {
    if (!isSafeSingleSegment(pName)) continue;
    const pluginRoot = join(homeDir, '.gemini/config/plugins', pName);
    const hasPj = await statFileFollowSymlink(join(pluginRoot, 'plugin.json'));
    if (!hasPj) continue;
    const skillsDir = join(pluginRoot, 'skills');
    if (await statDirFollowSymlink(skillsDir)) {
      const subEntries = await readdir(skillsDir, { withFileTypes: true }).catch(() => []);
      let hasSkillMd = await statFileFollowSymlink(join(skillsDir, 'SKILL.md'));
      if (!hasSkillMd) {
        for (const ent of subEntries) {
          if (!isSafeSingleSegment(ent.name)) continue;
          if (await statFileFollowSymlink(join(skillsDir, ent.name, 'SKILL.md'))) {
            hasSkillMd = true;
            break;
          }
        }
      }
      if (hasSkillMd) {
        agyMounted = true;
        agyMatchedPlugin = pName;
        break;
      }
    }
  }

  const safePubPrefix = isSafeSingleSegment(publicName) ? publicName.trim() : '';
  let dshMountedCount = 0;
  let firstMatchedDshName = null;
  for (const s of skills) {
    if (!isSafeSingleSegment(s.skillName)) continue;
    const dshCandidates = [s.skillName];
    if (safePubPrefix && !s.skillName.startsWith(`${safePubPrefix}-`)) {
      const namespaced = `${safePubPrefix}-${s.skillName}`;
      if (isSafeSingleSegment(namespaced)) dshCandidates.push(namespaced);
    }
    let matchedName = null;
    for (const dshName of dshCandidates) {
      if (await statFileFollowSymlink(join(homeDir, '.dsh/skills', dshName, 'SKILL.md'))) {
        matchedName = dshName;
        break;
      }
    }
    if (matchedName) {
      dshMountedCount += 1;
      if (!firstMatchedDshName) firstMatchedDshName = matchedName;
    }
  }
  const dshMounted = dshMountedCount === skills.length;

  let status = 'pending';
  let dot = '🔴';
  let badgeTone = 'rose';
  let shortLabel = '🔴 双端挂载缺口';
  if (sourceNativeReady && agyMounted && dshMounted) {
    status = 'verified';
    dot = '🟢';
    badgeTone = 'emerald';
    shortLabel = '🟢 源包与双端就绪';
  } else if (!sourceNativeReady && agyMounted && dshMounted) {
    status = 'partial';
    dot = '🟡';
    badgeTone = 'amber';
    shortLabel = '🟡 本机已桥接 — 待补源投影';
  }

  const evidencePaths = [
    ...nativePluginDirs.map(d => (d === '.' ? 'plugin.json' : `${d}/plugin.json`)),
    ...skills.slice(0, 6).map(s => s.relPath),
  ];
  if (agyMatchedPlugin) evidencePaths.push(['~', '.gemini', 'config', 'plugins', agyMatchedPlugin, 'plugin.json'].join('/'));
  if (firstMatchedDshName) evidencePaths.push(['~', '.dsh', 'skills', firstMatchedDshName, 'SKILL.md'].join('/'));

  return makeCell({
    columnId: 'dual_host_mount',
    status,
    dot,
    badgeTone,
    shortLabel,
    detail: `源技能 ${skills.length} 项 | 源包原生双齐=${sourceNativeReady ? '是' : '否'} | AGY插件挂载=${agyMounted ? `是(${agyMatchedPlugin})` : '否'} | DSH技能挂载=${dshMountedCount}/${skills.length}。`,
    metrics: {
      totalSkills: skills.length,
      sourceNativeReady,
      agyMounted,
      agyMatchedPlugin,
      dshMounted,
      dshMountedCount,
    },
    evidencePaths,
  });
}

function evaluateActiveProfileCleanCore(repoReal, graphInfo, lockPresentFromLive) {
  if (!repoReal) {
    return makeCell({
      columnId: 'active_profile_clean',
      status: 'pending',
      dot: '🔵',
      badgeTone: 'indigo',
      shortLabel: '🔵 待清淤或建锁',
      detail: '仓库未在本地检出，无法读取 artifact-graph.config.yaml 与版本锁。',
      metrics: { configValid: false, graphMdCount: 0, legacyShellCount: 0, lockPresent: false, hasProjectProfile: false },
    });
  }

  const lockPresent = Boolean(lockPresentFromLive || graphInfo.hasVersionLock);
  const legacyShellHits = graphInfo.files
    .filter(f => f.content.includes('desktop-app-DS'))
    .map(f => f.relPath);
  const n = graphInfo.files.length;
  const jsonCount = Array.isArray(graphInfo.jsonFiles) ? graphInfo.jsonFiles.length : 0;

  let status = 'pending';
  let dot = '🔵';
  let badgeTone = 'indigo';
  let shortLabel = '🔵 待清淤或建锁';
  if (graphInfo.configValid && n === 0 && jsonCount === 0) {
    status = 'pending';
    dot = '⚪';
    badgeTone = 'zinc';
    shortLabel = '⚪ 0 篇待纳管制品';
  } else if (graphInfo.configValid && legacyShellHits.length === 0 && lockPresent && graphInfo.hasProjectProfile) {
    status = 'verified';
    dot = '🟢';
    badgeTone = 'emerald';
    shortLabel = `🟢 图谱净 — 已接画像（${n} 篇）`;
  } else if (graphInfo.configValid && legacyShellHits.length === 0 && lockPresent) {
    status = 'partial';
    dot = '🟡';
    badgeTone = 'amber';
    shortLabel = `🟡 图谱净 — 待配画像（${n} 篇）`;
  }

  const evidencePaths = ['artifact-graph.config.yaml'];
  if (graphInfo.hasProjectProfile) evidencePaths.push('artifact-profiles/project.yaml');
  if (lockPresent) evidencePaths.push(VERSION_LOCK_PATH);
  for (const hit of legacyShellHits.slice(0, 4)) evidencePaths.push(hit);

  return makeCell({
    columnId: 'active_profile_clean',
    status,
    dot,
    badgeTone,
    shortLabel,
    detail: `图谱配置=${graphInfo.configValid ? '有效' : '缺失'} | 入图制品=${n} 篇 | 旧壳残留=${legacyShellHits.length} 篇 | 版本锁=${lockPresent ? '已建' : '缺失'} | 项目画像=${graphInfo.hasProjectProfile ? '已配置' : '待补充'}。`,
    metrics: {
      configValid: graphInfo.configValid,
      graphMdCount: n,
      legacyShellCount: legacyShellHits.length,
      lockPresent,
      hasProjectProfile: graphInfo.hasProjectProfile,
    },
    evidencePaths,
  });
}

function evaluateSkillFourQuestionsCore(skillDiscovery) {
  const { skills } = skillDiscovery;
  const total = skills.length;
  if (total === 0) {
    return makeCell({
      columnId: 'skill_four_questions',
      status: 'not_applicable',
      dot: '⚪',
      badgeTone: 'zinc',
      shortLabel: '⚪ 非插件仓免检',
      detail: '当前仓库无活跃源技能 SKILL.md，不涉及技能四问与宿主中立审查。',
      metrics: { total: 0, passed: 0, failedSkills: [] },
    });
  }

  let passed = 0;
  const failedDetails = [];
  for (const s of skills) {
    const desc = String(s.frontmatter?.description || '');
    const hasChineseDesc = /[\u4e00-\u9fff]/.test(desc);
    const hostRestricted = /(?:codex\s*[\/、和与&]\s*claude-code|claude-code\s*[\/、和与&]\s*codex)\s*的\s*P1/i.test(s.body);
    const q1 = /(?:适用|边界|何时|什么时候用|触发|不适用)/.test(s.body);
    const q2 = /(?:输入|输出|对象|产物|参数)/.test(s.body);
    const q3 = /(?:步骤|流程|工序|执行顺序|操作步骤|阶段)/.test(s.body);
    const q4 = /(?:校验|判据|检查|失败|核验|门禁|验收)/.test(s.body);
    if (hasChineseDesc && !hostRestricted && q1 && q2 && q3 && q4) {
      passed += 1;
    } else {
      const reasons = [];
      if (!hasChineseDesc) reasons.push('缺少中文description');
      if (hostRestricted) reasons.push('含单宿主限制语');
      if (!(q1 && q2 && q3 && q4)) reasons.push('四问信号不全');
      failedDetails.push(`${s.skillName}(${reasons.join('/')})`);
    }
  }

  let status = 'pending';
  let dot = '🔵';
  let badgeTone = 'indigo';
  let shortLabel = `🔵 0/${total} 待重构`;
  if (passed === total) {
    status = 'verified';
    dot = '🟢';
    badgeTone = 'emerald';
    shortLabel = `🟢 ${passed}/${total} 达标`;
  } else if (passed > 0) {
    status = 'partial';
    dot = '🟡';
    badgeTone = 'amber';
    shortLabel = `🟡 ${passed}/${total} 达标`;
  }

  return makeCell({
    columnId: 'skill_four_questions',
    status,
    dot,
    badgeTone,
    shortLabel,
    detail: `共检测 ${total} 份源技能，${passed} 份同时满足中文 description、宿主中立与四问结构。${failedDetails.length > 0 ? `未达标：${failedDetails.slice(0, 4).join('；')}` : '全量达标。'}`,
    metrics: { total, passed, failedCount: total - passed },
    evidencePaths: skills.map(s => s.relPath),
  });
}

async function evaluateStoryScenarioChainCore(repoReal, graphInfo) {
  let req = 0;
  let st = 0;
  let gwt = 0;
  const evidencePaths = [];

  for (const f of graphInfo.files) {
    const base = basename(f.relPath);
    const isReq = f.typeKey === 'requirement' || /(?:^|\/)requirements\//.test(f.relPath) || /^REQ-/i.test(base);
    const isStory = f.typeKey === 'user_story' || f.typeKey === 'story_source' || f.typeKey === 'story' || /(?:^|\/)(?:stories|user-stories)\//.test(f.relPath) || /^US-/i.test(base);
    const isScenario = f.typeKey === 'scenario' || /(?:^|\/)scenarios\//.test(f.relPath) || /^S-/i.test(base);

    if (isReq) {
      req += 1;
      evidencePaths.push(f.relPath);
    } else if (isStory) {
      st += 1;
      evidencePaths.push(f.relPath);
    } else if (isScenario) {
      const hasCnGwt = f.body.includes('前提条件') && f.body.includes('触发动作') && f.body.includes('预期结果');
      const hasEnGwt = /\bgiven\b/i.test(f.body) && /\bwhen\b/i.test(f.body) && /\bthen\b/i.test(f.body);
      if (hasCnGwt || hasEnGwt) {
        gwt += 1;
        evidencePaths.push(f.relPath);
      }
    }
  }

  const NON_STORY_AUX_JSON = new Set(['collection-config.json', 'coverage.json', 'reading.json', 'index.json']);
  for (const jf of graphInfo.jsonFiles || []) {
    const base = basename(jf.relPath);
    const isStoryJson = (
      jf.typeKey === 'user_story'
      || jf.typeKey === 'story_source'
      || jf.typeKey === 'story'
      || /(?:^|\/)user-stories\/[^/]+\/source\.json$/.test(jf.relPath)
    ) && !NON_STORY_AUX_JSON.has(base);
    if (isStoryJson) {
      const parsed = repoReal ? await readContainedJson(repoReal, jf.relPath) : null;
      if (parsed && Object.keys(parsed).length > 0) {
        st += 1;
        evidencePaths.push(jf.relPath);
      }
    } else if (jf.typeKey === 'requirement') {
      const parsed = repoReal ? await readContainedJson(repoReal, jf.relPath) : null;
      if (parsed && Object.keys(parsed).length > 0) {
        req += 1;
        evidencePaths.push(jf.relPath);
      }
    }
  }

  let status = 'pending';
  let dot = '🔵';
  let badgeTone = 'indigo';
  let shortLabel = '🔵 待补齐';
  if (req >= 1 && st >= 1 && gwt >= 1) {
    status = 'verified';
    dot = '🟢';
    badgeTone = 'emerald';
    shortLabel = `🟢 诉求${req} | 故事${st} | 场景${gwt}`;
  } else if (req >= 1 || st >= 1 || gwt >= 1) {
    status = 'partial';
    dot = '🟡';
    badgeTone = 'amber';
    shortLabel = `🟡 故事${st} | GWT${gwt}`;
  }

  return makeCell({
    columnId: 'story_scenario_chain',
    status,
    dot,
    badgeTone,
    shortLabel,
    detail: `入图需求 ${req} 篇 | 用户故事 ${st} 篇 | 具备完整 GWT（前提条件/触发动作/预期结果）场景 ${gwt} 篇。`,
    metrics: { requirements: req, stories: st, gwtScenarios: gwt },
    evidencePaths,
  });
}

async function evaluateChineseExpressionCore(repoReal, graphInfo, reviewSummary) {
  const total = graphInfo.files.length;
  let clean = 0;
  const issuePaths = [];

  for (const f of graphInfo.files) {
    const st = String(f.frontmatter?.status ?? '').trim().toLowerCase();
    const isRetainedRequirement = st === 'captured' && f.typeKey === 'requirement' && /(?:^|\n)\s*-\s*disposition:\s*retained\b/i.test(f.body);
    const isDraftStatus = st === 'proposed' || (st === 'captured' && !isRetainedRequirement);
    const hasChinese = /[\u4e00-\u9fff]/.test(f.content);
    const desc = String(f.frontmatter?.description ?? '').trim();
    const hasUntranslatedUseWhen = /^Use when\b/i.test(desc) && !/[\u4e00-\u9fff]/.test(desc);
    if (!isDraftStatus && hasChinese && !hasUntranslatedUseWhen) {
      clean += 1;
    } else {
      issuePaths.push(f.relPath);
    }
  }

  const hasAgentMethods = repoReal
    ? (
      await isContainedFile(repoReal, 'agent-methods.yaml')
      || await isContainedFile(repoReal, '.agents/agent-methods.yaml')
    )
    : false;

  const hasReviewCoverage = (
    total > 0
    && reviewSummary.driftCount === 0
    && reviewSummary.failedTargetCount === 0
    && reviewSummary.failedReviewFileCount === 0
    && reviewSummary.matchedTrackedMdCount === total
  );

  let status = 'pending';
  let dot = '🔵';
  let badgeTone = 'indigo';
  let shortLabel = `🔵 ${clean}/${total} 就绪`;

  if (total === 0) {
    status = 'pending';
    dot = '⚪';
    badgeTone = 'zinc';
    shortLabel = '⚪ 0 篇待建文档';
  } else if (clean === total && hasReviewCoverage) {
    status = 'verified';
    dot = '🟢';
    badgeTone = 'emerald';
    shortLabel = `🟢 ${clean}/${total} 定稿已核销`;
  } else if (clean === total) {
    status = 'partial';
    dot = '🟡';
    badgeTone = 'amber';
    shortLabel = `🟡 ${clean}/${total} 定稿待核销`;
  }

  const evidencePaths = [...issuePaths.slice(0, 6)];
  if (hasAgentMethods) evidencePaths.push('agent-methods.yaml');
  for (const rf of reviewSummary.reviewFiles.slice(0, 3)) evidencePaths.push(rf);

  return makeCell({
    columnId: 'chinese_expression',
    status,
    dot,
    badgeTone,
    shortLabel,
    detail: `入图制品共 ${total} 篇，定稿且含洁净中文 ${clean} 篇；agent-methods.yaml=${hasAgentMethods ? '已绑定' : '未配置'}；全量入图审阅核销=${hasReviewCoverage ? '已覆盖' : `已覆盖 ${reviewSummary.matchedTrackedMdCount}/${total}（漂移 ${reviewSummary.driftCount}）`}。`,
    metrics: { total, clean, draftOrUntranslated: total - clean, hasAgentMethods, hasReviewCoverage },
    evidencePaths,
  });
}

async function evaluateTestDesignReceiptCore(repoReal, archetype, liveLocksAndReceipt) {
  if (!repoReal) {
    return makeCell({
      columnId: 'test_design_receipt',
      status: 'pending',
      dot: '🔵',
      badgeTone: 'indigo',
      shortLabel: '🔵 待补测试闭环',
      detail: '仓库未在本地检出，无法核验测试方案与运行收据。',
      metrics: { hasTestDesign: false, hasPassedReceipt: false, requiresWebE2e: false, hasWebE2e: false },
    });
  }

  const designCandidates = [
    'test-plan.json',
    'artifacts/tests/test-plan.json',
    'artifacts/tests/sft-test-plan.json',
    '.release-skill/testing/requirements.json',
  ];
  const designEvidence = [];
  for (const rel of designCandidates) {
    if (await isContainedFile(repoReal, rel)) designEvidence.push(rel);
  }

  if (await isContainedDir(repoReal, 'artifacts/tests')) {
    const testFiles = await walkRepoRelFiles(repoReal, 'artifacts/tests');
    for (const tf of testFiles) {
      if (tf.endsWith('.md') && !tf.includes('/templates/')) {
        designEvidence.push(tf);
      }
    }
  }
  const hasTestDesign = designEvidence.length > 0;

  let hasPassedReceipt = liveLocksAndReceipt?.receiptPassed === true;
  const receiptEvidence = [];
  if (hasPassedReceipt && liveLocksAndReceipt?.receiptPath) {
    receiptEvidence.push(liveLocksAndReceipt.receiptPath);
  }

  const receiptProbeSkipped = liveLocksAndReceipt == null
    || liveLocksAndReceipt.probeSource === '不纳入元平台核心门禁'
    || liveLocksAndReceipt.receiptPassed !== false;
  if (!hasPassedReceipt && receiptProbeSkipped) {
    const probedReceipt = await inspectDownstreamExecutionReceipt(repoReal).catch(() => ({ passed: false }));
    if (probedReceipt?.passed) {
      hasPassedReceipt = true;
      if (probedReceipt.receiptPath) receiptEvidence.push(probedReceipt.receiptPath);
    }
  }

  const requiresWebE2e = archetype === 'hybrid-skill-web';
  let hasWebE2e = !requiresWebE2e;
  const e2eEvidence = [];
  if (requiresWebE2e) {
    for (const e2eDir of ['artifacts/e2e', 'artifacts/tests/e2e']) {
      if (await isContainedDir(repoReal, e2eDir)) {
        const e2eFiles = (await walkRepoRelFiles(repoReal, e2eDir)).filter(f => f.endsWith('.md'));
        if (e2eFiles.length > 0) {
          hasWebE2e = true;
          e2eEvidence.push(...e2eFiles.slice(0, 4));
        }
      }
    }
  }

  let status = 'pending';
  let dot = '🔵';
  let badgeTone = 'indigo';
  let shortLabel = '🔵 待补测试闭环';
  if (hasTestDesign && hasPassedReceipt && hasWebE2e) {
    status = 'verified';
    dot = '🟢';
    badgeTone = 'emerald';
    shortLabel = '🟢 方案与收据闭环';
  } else if (hasPassedReceipt) {
    status = 'partial';
    dot = '🟡';
    badgeTone = 'amber';
    if (requiresWebE2e && !hasWebE2e && !hasTestDesign) {
      shortLabel = '🟡 有收据 — 缺方案与Web端E2E';
    } else if (requiresWebE2e && !hasWebE2e) {
      shortLabel = '🟡 有收据 — 缺Web端E2E';
    } else {
      shortLabel = '🟡 有收据 — 缺测试设计制品';
    }
  }

  return makeCell({
    columnId: 'test_design_receipt',
    status,
    dot,
    badgeTone,
    shortLabel,
    detail: `测试设计制品=${hasTestDesign ? '已就绪' : '缺失'} | 确定性执行收据=${hasPassedReceipt ? '通过' : '缺失'}${requiresWebE2e ? ` | 混合Web端E2E=${hasWebE2e ? '就绪' : '待补 artifacts/e2e/'}` : ''}。`,
    metrics: { hasTestDesign, hasPassedReceipt, requiresWebE2e, hasWebE2e },
    evidencePaths: [...designEvidence.slice(0, 4), ...receiptEvidence.slice(0, 3), ...e2eEvidence.slice(0, 3)],
  });
}

function evaluateIndependentReviewCore(reviewSummary) {
  const {
    reviewFiles,
    failedReviewFileCount,
    matchedDesignCount,
    matchedTrackedMdCount,
    matchedAllCount,
    driftCount,
    failedTargetCount,
    designTotal,
    trackedMdTotal,
    driftedPaths,
    failedPaths,
    matchedPaths,
  } = reviewSummary;

  const denom = designTotal > 0 ? designTotal : trackedMdTotal;
  const matchedCount = designTotal > 0 ? matchedDesignCount : matchedTrackedMdCount;

  let status = 'pending';
  let dot = '⚪';
  let badgeTone = 'zinc';
  let shortLabel = `⚪ 0/${denom} 未建审阅收据`;

  if (denom === 0 && reviewFiles.length === 0) {
    status = 'not_applicable';
    dot = '⚪';
    badgeTone = 'zinc';
    shortLabel = '⚪ 0 篇待审目标';
  } else if (driftCount > 0) {
    status = 'pending';
    dot = '🔴';
    badgeTone = 'rose';
    shortLabel = `🔴 ${driftCount} 篇摘要漂移`;
  } else if (failedTargetCount > 0 || (failedReviewFileCount > 0 && matchedAllCount === 0)) {
    const failNum = Math.max(failedTargetCount, failedReviewFileCount);
    status = 'pending';
    dot = '🔴';
    badgeTone = 'rose';
    shortLabel = `🔴 ${failNum} 项审阅未过`;
  } else if (denom > 0 && matchedCount === denom) {
    status = 'verified';
    dot = '🟢';
    badgeTone = 'emerald';
    shortLabel = `🟢 ${matchedCount}/${denom} 哈希全对齐`;
  } else if (matchedCount > 0 || matchedAllCount > 0) {
    status = 'partial';
    dot = '🟡';
    badgeTone = 'amber';
    shortLabel = denom > 0 ? `🟡 ${matchedCount}/${denom} 已审签` : `🟡 审签 ${matchedAllCount} 项`;
  }

  return makeCell({
    columnId: 'independent_review',
    status,
    dot,
    badgeTone,
    shortLabel,
    detail: `审阅收据 ${reviewFiles.length} 份 | 目标基数 ${denom} 篇（设计/规格 ${designTotal} 篇）| 哈希对齐 ${matchedCount}/${denom} 篇（全部对齐目标 ${matchedAllCount} 项）| 摘要漂移 ${driftCount} 项 | 未通过 ${failedTargetCount} 项。`,
    metrics: {
      reviewFilesCount: reviewFiles.length,
      designTotal: denom,
      matchedCount,
      matchedAllCount,
      driftCount,
      failedTargetCount,
    },
    evidencePaths: [...driftedPaths.slice(0, 4), ...failedPaths.slice(0, 3), ...reviewFiles.slice(0, 3), ...matchedPaths.slice(0, 3)],
  });
}

export async function evaluateDualHostMount(repoReal, publicName, skillDiscovery, homeDir, archetype, locale = null) {
  return projectA2Value(await evaluateDualHostMountCore(repoReal, publicName, skillDiscovery, homeDir, archetype), locale);
}

export function evaluateActiveProfileClean(repoReal, graphInfo, lockPresentFromLive, locale = null) {
  return projectA2Value(evaluateActiveProfileCleanCore(repoReal, graphInfo, lockPresentFromLive), locale);
}

export function evaluateSkillFourQuestions(skillDiscovery, locale = null) {
  return projectA2Value(evaluateSkillFourQuestionsCore(skillDiscovery), locale);
}

export async function evaluateStoryScenarioChain(repoReal, graphInfo, locale = null) {
  return projectA2Value(await evaluateStoryScenarioChainCore(repoReal, graphInfo), locale);
}

export async function evaluateChineseExpression(repoReal, graphInfo, reviewSummary, locale = null) {
  return projectA2Value(await evaluateChineseExpressionCore(repoReal, graphInfo, reviewSummary), locale);
}

export async function evaluateTestDesignReceipt(repoReal, archetype, liveLocksAndReceipt, locale = null) {
  return projectA2Value(await evaluateTestDesignReceiptCore(repoReal, archetype, liveLocksAndReceipt), locale);
}

export function evaluateIndependentReview(reviewSummary, locale = null) {
  return projectA2Value(evaluateIndependentReviewCore(reviewSummary), locale);
}
