// @requirement REQ-STUDIO-019
// @feature STU004
// @feature STU006
// @feature STU022
// @scenario S-027
// 仓库 E2E 规格、测试文件、测试方案与运行收据聚合构建

import { lstat, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { readFileContained } from 'skill-family-harness-node';
import { describeDocumentIdentity, humanizeDocumentBaseTitle, stripLeadingMachineIdPrefix } from '../human-semantic-summary.mjs';
import { cleanInlinePlain } from '../markdown-render.mjs';
import { discoverRepoTestFilesDetailed, getRepoLiveTestStatus } from '../test-suite-runner.mjs';
import { readStoredRemoteReceiptFileBindings } from '../test-suite-runner/remote-receipts.mjs';
import { applyRemoteNonNodeBindings, attachBoundScriptsToE2eSpecs } from '../test-suite-runner/remote-binding.mjs';
import { isRealTestFilePath } from './shared.mjs';

function parseE2eCasesFromMarkdown(rawText) {
  const src = String(rawText ?? '');
  const lines = src.split(/\r?\n/);
  let fmTitle = '';
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/.exec(src);
  if (fmMatch) {
    const tMatch = /^\s*title\s*:\s*(.+)$/m.exec(fmMatch[1]);
    if (tMatch) fmTitle = cleanInlinePlain(tMatch[1].replace(/^['"]|['"]$/g, '').trim());
  }
  const bodyWithoutFm = fmMatch ? src.slice(fmMatch[0].length) : src;
  const docTitleM = /^#\s+(.+)$/m.exec(bodyWithoutFm);
  const h1Title = docTitleM ? cleanInlinePlain(docTitleM[1]) : '';
  const docTitle = fmTitle || h1Title;
  const cases = [];
  const byId = new Map();

  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i];
    const hd = /^#{2,3}\s+(TC-\d+)\s*[:：\-\s]+(.+)$/i.exec(ln);
    if (hd) {
      const id = hd[1].toUpperCase();
      const title = cleanInlinePlain(hd[2]);
      const nextHeadingIdx = lines.findIndex((l, idx) => idx > i && /^#{1,3}\s+/.test(l));
      const endSlice = nextHeadingIdx >= 0 ? Math.min(nextHeadingIdx, i + 12) : i + 12;
      const lookahead = lines.slice(i, endSlice).join('\n');
      let tier = 'regression';
      if (/SMOKE_TIER|冒烟|smoke/i.test(lookahead) && !/FULL_REGRESSION_TIER/i.test(lookahead)) {
        tier = 'smoke';
      }
      if (!byId.has(id)) {
        const entry = { id, title, tier, line: i + 1 };
        byId.set(id, entry);
        cases.push(entry);
      } else {
        const prev = byId.get(id);
        if (!prev.title && title) prev.title = title;
      }
    }
  }
  return { docTitle, cases };
}

export async function buildRepoTestSuite(realPath, graphNodesOrLockData = [], optionsOrGraphEdges = [], maybeOptions = {}) {
  let graphNodes = [];
  let graphEdges = [];
  let suiteOpts = {};
  if (Array.isArray(graphNodesOrLockData)) {
    graphNodes = graphNodesOrLockData;
    if (Array.isArray(optionsOrGraphEdges)) {
      graphEdges = optionsOrGraphEdges;
      suiteOpts = (maybeOptions && typeof maybeOptions === 'object') ? maybeOptions : {};
    } else if (optionsOrGraphEdges && typeof optionsOrGraphEdges === 'object') {
      suiteOpts = optionsOrGraphEdges;
    }
  } else {
    suiteOpts = (optionsOrGraphEdges && typeof optionsOrGraphEdges === 'object' && !Array.isArray(optionsOrGraphEdges))
      ? optionsOrGraphEdges
      : ((maybeOptions && typeof maybeOptions === 'object') ? maybeOptions : {});
  }
  const { runtimeDir = null, homeDir = null, runtimeBaseDir = null } = suiteOpts;

  const e2eSpecs = [];
  const extraReadablePaths = [];

  // 预构建图谱验证边（test -> scenario/e2e_test/feature）与特性覆盖边（feature -> scenario）
  const nodePathByUid = new Map();
  for (const n of graphNodes) {
    if (n?.uid && n?.path) nodePathByUid.set(n.uid, n.path);
  }
  const verifiesByPath = new Map();
  const verifiesTestsByTargetUid = new Map();
  const featuresCoveringScenario = new Map();
  for (const e of graphEdges) {
    if (!e) continue;
    if (e.kind === 'verifies') {
      const p = e.sourcePath || nodePathByUid.get(e.from) || '';
      if (p) {
        verifiesByPath.set(p, (verifiesByPath.get(p) || 0) + 1);
        if (isRealTestFilePath(p) && e.to) {
          if (!verifiesTestsByTargetUid.has(e.to)) verifiesTestsByTargetUid.set(e.to, new Set());
          verifiesTestsByTargetUid.get(e.to).add(p);
        }
      }
    } else if (
      (e.kind === 'covers' || e.kind === 'references')
      && String(e.from || '').startsWith('feature:')
      && String(e.to || '').startsWith('scenario:')
    ) {
      if (!featuresCoveringScenario.has(e.to)) featuresCoveringScenario.set(e.to, new Set());
      featuresCoveringScenario.get(e.to).add(e.from);
    }
  }
  const resolveScenarioCoverage = targetUid => {
    const direct = [...(verifiesTestsByTargetUid.get(targetUid) || [])].sort((a, b) => a.localeCompare(b));
    if (direct.length > 0) return { linkedTestFiles: direct, coverageLinkKind: 'direct' };
    const viaSet = new Set();
    for (const fUid of (featuresCoveringScenario.get(targetUid) || [])) {
      for (const tp of (verifiesTestsByTargetUid.get(fUid) || [])) viaSet.add(tp);
    }
    const via = [...viaSet].sort((a, b) => a.localeCompare(b));
    if (via.length > 0) return { linkedTestFiles: via, coverageLinkKind: 'via_feature' };
    return { linkedTestFiles: [], coverageLinkKind: 'unlinked' };
  };

  // 1. 解析 artifacts/e2e/*.md 与 artifacts/tests/e2e/*.md 中的真实 TC-* 测试规格
  for (const e2eRelDir of ['artifacts/e2e', 'artifacts/tests/e2e']) {
    const e2eDir = join(realPath, e2eRelDir);
    try {
      const ents = await readdir(e2eDir, { withFileTypes: true });
      for (const ent of ents.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!ent.isFile() || !ent.name.endsWith('.md')) continue;
        const rel = `${e2eRelDir}/${ent.name}`;
        const abs = join(e2eDir, ent.name);
        try {
          const st = await lstat(abs);
          if (st.isSymbolicLink() || !st.isFile() || st.size > 1024 * 1024) continue;
          const rawMd = await readFileContained(realPath, rel, { encoding: 'utf8' });
          const parsed = parseE2eCasesFromMarkdown(rawMd);
          extraReadablePaths.push(rel);
          const specId = basename(ent.name, '.md');
          const cleanSpecTitle = humanizeDocumentBaseTitle(rel, parsed.docTitle || '') || parsed.docTitle || specId;
          const cleanedCases = parsed.cases.map(c => {
            const caseUid = `e2e_test:${specId}:${c.id}`;
            const linkedTestFiles = [...(verifiesTestsByTargetUid.get(caseUid) || [])].sort((a, b) => a.localeCompare(b));
            return {
              ...c,
              uid: caseUid,
              title: stripLeadingMachineIdPrefix(c.title || '') || c.title,
              linkedTestFiles,
              coverageLinkKind: linkedTestFiles.length > 0 ? 'direct' : 'unlinked',
            };
          });
          e2eSpecs.push({
            specId,
            fileName: ent.name,
            path: rel,
            title: cleanSpecTitle,
            caseCount: cleanedCases.length,
            smokeCount: cleanedCases.filter(c => c.tier === 'smoke').length,
            cases: cleanedCases,
          });
        } catch {}
      }
    } catch {}
  }

  // 1b. 若仓库无独立 artifacts/e2e/*.md，则从图谱中的 scenario（场景剧本）节点同源投影为覆盖追踪，绑定 verifies 测试脚本
  if (e2eSpecs.length === 0) {
    const scenarioNodes = graphNodes.filter(n => n && n.type === 'scenario');
    if (scenarioNodes.length > 0) {
      const scenarioCases = scenarioNodes.map(sn => {
        const cleanTitle = humanizeDocumentBaseTitle(sn.path || '', sn.title || '') || stripLeadingMachineIdPrefix(sn.title || '') || sn.code || sn.uid;
        const cov = resolveScenarioCoverage(sn.uid || '');
        return {
          id: sn.code || sn.uid || 'S-001',
          title: cleanTitle,
          tier: 'scenario_trace',
          specPath: sn.path || '',
          uid: sn.uid || '',
          linkedTestFiles: cov.linkedTestFiles,
          coverageLinkKind: cov.coverageLinkKind,
        };
      });
      e2eSpecs.push({
        specId: 'scenario-scripts',
        fileName: 'scenario-scripts',
        path: scenarioNodes[0]?.path || '',
        title: '阶段②验收场景覆盖追踪',
        caseCount: scenarioCases.length,
        smokeCount: 0,
        isScenarioProjection: true,
        cases: scenarioCases,
      });
    }
  }

  // 2. 从图节点收集并严格过滤真实测试脚本文件（排除 src/ / bin/ / skills/），并统计 verifies 验证锁条数

  const testFilesMap = new Map();
  for (const n of graphNodes) {
    if (n.type !== 'test' && !isRealTestFilePath(n.path)) continue;
    if (!isRealTestFilePath(n.path)) continue;
    if (!testFilesMap.has(n.path)) {
      const fIdentity = describeDocumentIdentity(n.path, n.title || '');
      testFilesMap.set(n.path, {
        path: n.path,
        name: basename(n.path),
        title: n.title || basename(n.path),
        displayTitle: fIdentity.title || basename(n.path),
        moduleArea: fIdentity.moduleArea,
        runtimeKind: /\.py$/i.test(n.path) ? 'python' : 'node',
        suiteGroup: n.path.split('/')[0] || 'tests',
        verifiersCount: verifiesByPath.get(n.path) || 0,
      });
    }
  }
  // 统一递归扫描 test/、tests/、__tests__/ 及 packages|scenes|apps 子目录下的 Node 与 Python 测试脚本
  const detailedDiscovered = await discoverRepoTestFilesDetailed(realPath).catch(() => []);
  for (const item of detailedDiscovered) {
    if (!isRealTestFilePath(item.path)) continue;
    if (testFilesMap.has(item.path)) {
      const prev = testFilesMap.get(item.path);
      prev.runtimeKind = item.runtimeKind;
      prev.suiteGroup = item.suiteGroup;
      continue;
    }
    const fIdentity = describeDocumentIdentity(item.path, '');
    testFilesMap.set(item.path, {
      path: item.path,
      name: item.name,
      title: item.name,
      displayTitle: fIdentity.title || item.name,
      moduleArea: item.suiteGroup || fIdentity.moduleArea,
      runtimeKind: item.runtimeKind,
      suiteGroup: item.suiteGroup,
      verifiersCount: verifiesByPath.get(item.path) || 0,
    });
  }
  const testFiles = [...testFilesMap.values()].sort((a, b) => a.path.localeCompare(b.path));
  let explicitRemoteMappings = {};
  if (runtimeDir) {
    explicitRemoteMappings = await readStoredRemoteReceiptFileBindings({ repoReal: realPath, runtimeDir }).catch(() => ({}));
  }
  const remoteBindingResult = await applyRemoteNonNodeBindings({
    repoReal: realPath,
    testFiles,
    explicitMappings: explicitRemoteMappings,
  });
  attachBoundScriptsToE2eSpecs({ e2eSpecs, boundScripts: remoteBindingResult.boundScripts });

  // 3. 解析 artifacts/tests/sft-test-plan.json 与 sft-runs.json & latest-test-evidence.json
  const testPlans = [];
  let latestRuns = null;
  const testsDir = join(realPath, 'artifacts', 'tests');
  const readTestJsonSafe = async relPath => {
    try {
      const abs = join(realPath, relPath);
      const st = await lstat(abs);
      if (st.isSymbolicLink() || !st.isFile() || st.size > 2 * 1024 * 1024) return null;
      return JSON.parse(await readFileContained(realPath, relPath, { encoding: 'utf8' }));
    } catch { return null; }
  };

  try {
    const tEnts = await readdir(testsDir, { withFileTypes: true });
    for (const ent of tEnts.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
      if (ent.name === 'sft-test-plan.json' || ent.name.includes('test-plan')) {
        const doc = await readTestJsonSafe(`artifacts/tests/${ent.name}`);
        if (doc && typeof doc === 'object') {
          extraReadablePaths.push(`artifacts/tests/${ent.name}`);
          const acs = Array.isArray(doc.acceptanceCriteria) ? doc.acceptanceCriteria : [];
          const items = Array.isArray(doc.items) ? doc.items : [];
          testPlans.push({
            path: `artifacts/tests/${ent.name}`,
            stage: doc.stage || '',
            methodRevision: doc.methodRevision || '',
            stopCondition: cleanInlinePlain(doc.stopCondition || ''),
            criteriaCount: acs.length,
            itemCount: items.length,
            acceptanceCriteria: acs.slice(0, 30).map(ac => {
              const isStr = typeof ac === 'string';
              const acId = isStr ? ac.trim() : String(ac?.id || '').trim();
              const matchedItems = acId
                ? items.filter(it => (
                    it?.requirementId === acId
                    || (Array.isArray(it?.coversCriteria) && it.coversCriteria.includes(acId))
                  ))
                : [];
              const primaryItem = matchedItems[0] || null;
              const itemReasonFirstClause = primaryItem?.reason
                ? cleanInlinePlain(String(primaryItem.reason)).split(/[。；;\n]/)[0].trim()
                : '';
              const rawDesc = isStr
                ? (itemReasonFirstClause || '')
                : cleanInlinePlain(ac?.description || ac?.title || ac?.statement || itemReasonFirstClause || '');
              const shortTitle = stripLeadingMachineIdPrefix(rawDesc)
                || rawDesc
                || (primaryItem?.criterionHolder && acId ? `${primaryItem.criterionHolder} (${acId})` : acId)
                || '行为验收标准';
              const requireDirect = isStr
                ? matchedItems.some(it => it?.layer === 'host' || it?.layer === 'e2e' || it?.workflowRole === 'direct-behavior')
                : Boolean(ac?.requireDirectBehavior);
              return {
                id: acId,
                description: rawDesc,
                displayTitle: shortTitle,
                requireDirectBehavior: requireDirect,
              };
            }),
            items: items.slice(0, 40).map(it => ({
              id: it.id || '',
              requirementId: it.requirementId || '',
              disposition: it.disposition || '',
              target: it.target || it.command || '',
            })),
          });
        }
      }
    }
  } catch {}

  const sftRunsDoc = await readTestJsonSafe('artifacts/tests/sft-runs.json');
  const evidenceDoc = await readTestJsonSafe('artifacts/tests/latest-test-evidence.json');
  const latestSftRun = Array.isArray(sftRunsDoc?.runs) && sftRunsDoc.runs.length > 0
    ? sftRunsDoc.runs[sftRunsDoc.runs.length - 1]
    : sftRunsDoc;
  if (latestSftRun || evidenceDoc) {
    if (sftRunsDoc) extraReadablePaths.push('artifacts/tests/sft-runs.json');
    if (evidenceDoc) extraReadablePaths.push('artifacts/tests/latest-test-evidence.json');
    const sum = latestSftRun?.summary || {};
    const evRuns = Array.isArray(evidenceDoc?.runs) ? evidenceDoc.runs : [];
    const total = Number.isFinite(sum.total) ? sum.total : evRuns.length;
    const passed = Number.isFinite(sum.passed) ? sum.passed : evRuns.filter(r => r.exitCode === 0).length;
    const failed = Number.isFinite(sum.failed) ? sum.failed : evRuns.filter(r => r.exitCode !== 0).length;
    const skipped = Number.isFinite(sum.explicitlySkipped) ? sum.explicitlySkipped : 0;
    latestRuns = {
      overallStatus: latestSftRun?.overallStatus || (failed > 0 ? 'failed' : (total > 0 ? 'passed' : 'no_runs')),
      recordedAt: latestSftRun?.recordedAt || evidenceDoc?.recordedAt || null,
      summary: {
        total,
        passed,
        reused: Number(sum.reused || 0),
        explicitlySkipped: skipped,
        failed,
      },
      items: Array.isArray(latestSftRun?.items)
        ? latestSftRun.items.slice(0, 40).map(it => {
          const reqNode = graphNodes.find(n => n && (n.code === it.requirementId || n.uid === `requirement:${it.requirementId}` || n.code === it.id));
          const rawItTitle = cleanInlinePlain(it.title || it.description || '');
          const resolvedTitle = stripLeadingMachineIdPrefix(rawItTitle)
            || (reqNode ? humanizeDocumentBaseTitle(reqNode.path || '', reqNode.title || '') : '')
            || cleanInlinePlain(it.reason || '')
            || '验证检查项';
          return {
            id: it.id || '',
            requirementId: it.requirementId || '',
            title: rawItTitle || resolvedTitle,
            displayTitle: resolvedTitle,
            verdict: it.verdict || '',
            passed: Boolean(it.passed),
            disposition: it.disposition || '',
            reason: cleanInlinePlain(it.reason || ''),
          };
        })
        : [],
      evidenceRuns: evRuns.slice(0, 40).map(r => ({
        id: r.id || '',
        requirementId: r.requirementId || '',
        exitCode: r.exitCode ?? null,
        summary: r.summary || null,
      })),
    };
  }

  const allE2eCases = e2eSpecs.flatMap(s => s.cases);
  const planCriteria = testPlans.flatMap(p => p.acceptanceCriteria || []);
  const planItemCount = testPlans.reduce((acc, p) => acc + Math.max(p.itemCount || 0, p.criteriaCount || 0), 0);
  const runItems = latestRuns?.items?.length
    ? latestRuns.items
    : (latestRuns?.evidenceRuns || []).map(er => {
        const reqNode = graphNodes.find(n => n && (n.code === er.requirementId || n.uid === `requirement:${er.requirementId}`));
        const resolvedTitle = (reqNode ? humanizeDocumentBaseTitle(reqNode.path || '', reqNode.title || '') : '')
          || cleanInlinePlain(er.summary || '')
          || '测试执行项';
        return {
          id: er.id || '',
          requirementId: er.requirementId || '',
          title: resolvedTitle,
          displayTitle: resolvedTitle,
          verdict: er.exitCode === 0 ? 'passed' : 'failed',
          passed: er.exitCode === 0,
          disposition: 'executed',
          reason: er.summary ? `退出码 ${er.exitCode}` : '',
        };
      });
  const overallStatus = latestRuns?.overallStatus || 'no_runs';
  const overallVerdictMap = {
    passed: '实测全部通过',
    all_required_passed: '实测全部通过',
    passed_with_explicit_skips: '实测通过 (含已跳过)',
    failed: '存在失败项',
    no_runs: e2eSpecs.length > 0 || testFiles.length > 0 ? '规格与测试脚本就绪' : '暂无实测记录',
  };
  const available = Boolean(e2eSpecs.length > 0 || testFiles.length > 0 || testPlans.length > 0 || latestRuns);

  let liveRun = null;
  if (runtimeDir) {
    try {
      const liveStatus = await getRepoLiveTestStatus(realPath, runtimeDir, { homeDir, runtimeBaseDir });
      if (liveStatus?.hasRun) {
        liveRun = {
          latestReceipt: liveStatus.latestReceipt,
          scriptStatuses: liveStatus.scriptStatuses,
          dirtySinceLastPass: liveStatus.dirtySinceLastPass,
        };
      }
    } catch {}
  }

  return {
    available,
    summary: {
      e2eSpecCount: e2eSpecs.length,
      e2eCaseCount: allE2eCases.length,
      smokeCaseCount: allE2eCases.filter(c => c.tier === 'smoke').length,
      scenarioProjectionOnly: Boolean(e2eSpecs.length > 0 && e2eSpecs.every(s => s.isScenarioProjection)),
      coveredScenarioCount: allE2eCases.filter(c => Array.isArray(c.linkedTestFiles) && c.linkedTestFiles.length > 0).length,
      testFileCount: testFiles.length,
      planItemCount,
      acceptanceCount: planCriteria.length || planItemCount,
      runTotal: latestRuns?.summary?.total ?? 0,
      executedTotal: latestRuns?.summary?.total ?? 0,
      runPassed: latestRuns?.summary?.passed ?? 0,
      passedCount: latestRuns?.summary?.passed ?? 0,
      runFailed: latestRuns?.summary?.failed ?? 0,
      failedCount: latestRuns?.summary?.failed ?? 0,
      runSkipped: latestRuns?.summary?.explicitlySkipped ?? 0,
      skippedCount: latestRuns?.summary?.explicitlySkipped ?? 0,
      overallStatus,
      overallVerdict: overallVerdictMap[overallStatus] || overallStatus,
    },
    e2eSpecs,
    e2eCases: allE2eCases,
    planCriteria,
    criteria: planCriteria,
    runItems,
    testFiles,
    testPlans,
    latestRuns,
    ...(liveRun ? { liveRun } : {}),
    _extraReadablePaths: extraReadablePaths,
  };
}
