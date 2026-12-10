// @feature STU004
// @feature STU005
// @feature STU007
// 架构风险评估、能力目录匹配与演进路线里程碑探针计算

import { join } from 'node:path';
import { findSchemaByObject, verifySessionTraceBundleSeal } from 'skill-family-contracts';
import {
  compareSemverTuple,
  parseSemverTuple,
} from '../alignment-inspector.mjs';
import {
  checkAnyFileInTargets,
  existsContainedFile,
  existsDir,
  isPlaceholderVersion,
  lookupProbedRepo,
  readJsonContainedSafe,
  readTextContainedSafe,
} from './shared.mjs';

export async function evaluateArchitecturalRisks(rawRisks, probedRepos, probedByKey, hubActual, auditCycle) {
  return Promise.all((rawRisks || []).map(async risk => {
    let detected = false;
    let liveEvidence = '';
    let probeSource = '';

    if (risk.probeKind === 'foundation_pin_022') {
      const legacyRepos = probedRepos.filter(r =>
        (r.ring === 'core' || r.ring === 'method')
        && r.live?.existsOnDisk
        && (
          r.live.foundation?.hasLegacy022
          || (
            r.expectedFoundationTrack === '0.39.x'
            && r.live.foundation?.foundationTrackActual !== 'not-applicable'
            && !r.live.foundation?.alignedWithExpected
          )
        ),
      );
      detected = legacyRepos.length > 0;
      liveEvidence = detected
        ? `实时检出 ${legacyRepos.length} 个仓未对齐 0.39.x：${legacyRepos.map(r => `${r.publicName}(${r.live.foundation.foundationTrackActual})`).join('、')}`
        : '所有要求接入 Foundation 0.39.x 的在盘仓库均已完成版本对齐，零 0.22.0 残留。';
      probeSource = legacyRepos.length > 0
        ? legacyRepos.map(r => `${r.publicName}:${r.live.foundation.probeSource}`).slice(0, 3).join(' ； ')
        : '全量仓库 package.json + profile.json 实时扫描';
    } else if (risk.probeKind === 'audit_release_cycle') {
      detected = Boolean(auditCycle.detected);
      liveEvidence = auditCycle.detail;
      probeSource = `skill-family-audit/${auditCycle.probeSource}`;
    } else if (risk.probeKind === 'hub_state_drift') {
      detected = (hubActual.drifts || []).length > 0;
      liveEvidence = detected
        ? hubActual.drifts.map(d => d.detail).join('；')
        : 'Hub 台账状态与生命周期三环注册表完全一致，无退役/旧壳残留。';
      probeSource = hubActual.probeSource;
    } else if (risk.probeKind === 'eval_shell_reshape') {
      const evalRepo = lookupProbedRepo(probedByKey, 'skill-family-eval')
        || lookupProbedRepo(probedByKey, 'skill-eval')
        || probedRepos.find(r => r.publicName === 'skill-family-eval' || r.publicName === 'skill-eval');
      const ver = evalRepo?.live?.sourceVersion?.version || null;
      const fndAligned = Boolean(evalRepo?.live?.foundation?.alignedWithExpected && evalRepo?.live?.foundation?.foundationTrackActual === '0.39.x');
      const requiredEngineModules = evalRepo ? await Promise.all([
        'packages/skill-eval/src/oracle-vault.mjs',
        'packages/skill-eval/src/judge-calibration.mjs',
        'packages/skill-eval/src/sfa-hard-gate.mjs',
        'packages/skill-eval/src/scorecard-engine.mjs',
        'packages/skill-eval/src/eval-conclusion.mjs',
        'packages/skill-eval/schemas/scorecard.schema.json',
      ].map(rel => checkAnyFileInTargets([evalRepo], [rel]).then(hits => hits.length > 0))) : [];
      const allModulesPresent = requiredEngineModules.length === 6 && requiredEngineModules.every(Boolean);
      const hasLegacyHeimdallDir = evalRepo?.live?.realPath
        ? await existsDir(join(evalRepo.live.realPath, 'heimdall'))
        : false;
      const receiptReady = Boolean(evalRepo?.live?.locksAndReceipt?.receiptPassed && evalRepo?.live?.locksAndReceipt?.lockPresent);
      detected = !evalRepo?.live?.existsOnDisk || isPlaceholderVersion(ver) || !fndAligned || !allModulesPresent || hasLegacyHeimdallDir || !receiptReady;
      liveEvidence = evalRepo?.live?.existsOnDisk
        ? `当前版本=${ver || '未声明'}，底座=${evalRepo.live.foundation?.foundationTrackActual || 'not-applicable'}，核心模块=${allModulesPresent ? '6/6 就绪' : '缺失'}，heimdall残留=${hasLegacyHeimdallDir ? '存在' : '已清理'}，锁与收据=${evalRepo.live.locksAndReceipt?.badgeLabel || '未建'}`
        : '本地未检出已重塑的计分卡引擎包';
      probeSource = evalRepo?.live?.existsOnDisk
        ? `skill-eval/${evalRepo.live.sourceVersion?.probeSource || 'package.json'} + packages/skill-eval/src/* + sft-runs.json`
        : 'skill-eval 目录探针';
    }

    return {
      ...risk,
      detected,
      liveStatus: detected ? 'active_risk' : 'resolved',
      liveBadgeLabel: detected ? '🔴 实时检出风险' : '🟢 探针核验已收敛',
      liveBadgeTone: detected ? (risk.severity === 'high' ? 'rose' : 'amber') : 'emerald',
      liveEvidence,
      probeSource,
    };
  }));
}

export function evaluateCapabilityCatalog(rawCatalog, probedByKey) {
  return (rawCatalog || []).map(cap => {
    const owners = (cap.ownerRepos || []).map(k => lookupProbedRepo(probedByKey, k)).filter(Boolean);
    if (cap.verificationMode === 'machine_probe') {
      const onDiskOwners = owners.filter(o => o.live?.existsOnDisk);
      const ownerSnippets = onDiskOwners.map(o => {
        const ver = o.live.sourceVersion?.version ? `v${o.live.sourceVersion.version}` : '无版本号';
        const rcpt = o.live.locksAndReceipt?.receiptPassed ? 'sft收据通过' : (o.live.locksAndReceipt?.lockPresent ? '含版本锁' : '无锁');
        return `${o.publicName}(${ver}, ${rcpt})`;
      });
      const srcList = onDiskOwners.map(o => `${o.publicName}:${o.live.sourceVersion?.probeSource || 'package.json'}`);
      if (cap.probeRule) srcList.push(`规则:${cap.probeRule}`);
      return {
        ...cap,
        verificationBadge: '🔍 机器探针实测',
        verificationTone: 'indigo',
        liveProbeDetail: ownerSnippets.length > 0
          ? `在盘实测：${ownerSnippets.join(' | ')}`
          : '归属仓尚未在本地落盘',
        probeSource: srcList.join(' | ') || cap.probeRule || '仓库磁盘探针',
      };
    }
    return {
      ...cap,
      verificationBadge: '📋 架构声明',
      verificationTone: 'zinc',
      liveProbeDetail: '人工架构盘点声明（待补自动化探针或运行时埋点核验）',
      probeSource: cap.probeRule || 'lifecycle-ecosystem.registry.json#capabilityCatalog（人工声明）',
    };
  });
}

export async function evaluateRoadmapMilestones(rawRoadmap, ctx) {
  const { portfolioAlloc, probedRepos, probedByKey, hubActual, auditCycle } = ctx;
  const resolveMilestoneTargets = (ownerRepos, fallbackPred) => {
    const explicit = (ownerRepos || []).map(k => lookupProbedRepo(probedByKey, k)).filter(Boolean);
    return explicit.length > 0 ? explicit : probedRepos.filter(fallbackPred);
  };

  const outStages = [];
  for (const stage of rawRoadmap || []) {
    const milestones = [];
    let passedCount = 0;
    for (const ms of stage.milestones || []) {
      let status = 'planned';
      let badgeLabel = '⏳ 待建设';
      let badgeTone = 'zinc';
      let liveDetail = '';
      let probeSource = '';

      if (ms.probeCheck === 'portfolio_5_of_5_verified') {
        const allocItems = (portfolioAlloc?.items || []).filter(i => i.disposition === 'allocated');
        const total = allocItems.length;
        const verified = portfolioAlloc?.summary?.verifiedSatisfied ?? 0;
        if (total >= 5 && verified === total) {
          status = 'passed';
          badgeLabel = `✅ 已达成 (${verified}/${total})`;
          badgeTone = 'emerald';
        } else if (verified > 0) {
          status = 'partial';
          badgeLabel = `🔵 部分达成 (${verified}/${total})`;
          badgeTone = 'indigo';
        }
        liveDetail = portfolioAlloc?.present
          ? `高阶活跃需求 ${verified}/${total} 项达到 verified_satisfied（零未互认漂移）`
          : '未检出 artifacts/portfolio-allocations.json';
        probeSource = 'artifacts/portfolio-allocations.json + 下游 sft-runs.json SHA-256 互锁核验';
      } else if (ms.probeCheck === 'core_locks_and_receipts') {
        const targets = resolveMilestoneTargets(ms.ownerRepos, r => r.ring === 'core' && r.live?.existsOnDisk && r.repoRef !== '.');
        const onDisk = targets.filter(r => r.live?.existsOnDisk && r.repoRef !== '.');
        const withBoth = onDisk.filter(r => r.live.locksAndReceipt?.lockPresent && r.live.locksAndReceipt?.receiptPassed);
        const withLock = onDisk.filter(r => r.live.locksAndReceipt?.lockPresent);
        if (onDisk.length > 0 && withBoth.length === onDisk.length) {
          status = 'passed';
          badgeLabel = `✅ 已达成 (${withBoth.length}/${onDisk.length})`;
          badgeTone = 'emerald';
        } else if (withBoth.length > 0 || withLock.length > 0) {
          status = 'partial';
          badgeLabel = `🔵 就绪 ${withBoth.length}/${onDisk.length} 收据 | ${withLock.length}/${onDisk.length} 锁`;
          badgeTone = 'indigo';
        }
        liveDetail = `目标仓 ${withBoth.length}/${onDisk.length} 具备 SHA-256 实测收据与追溯锁`;
        probeSource = '各目标仓 artifacts/traceability-version-lock.json + sft-runs.json';
      } else if (ms.probeCheck === 'independent_site_070') {
        const docRender = lookupProbedRepo(probedByKey, 'skill-family-doc-render')
          || lookupProbedRepo(probedByKey, 'skill-family-docs')
          || probedRepos.find(r =>
            r.publicName === 'skill-family-doc-render'
            || r.publicName === 'skill-family-docs',
          );
        const drTuple = parseSemverTuple(docRender?.live?.sourceVersion?.version);
        const drReady = Boolean(drTuple && compareSemverTuple(drTuple, [0, 7, 0]) >= 0);
        const rawTargets = resolveMilestoneTargets(ms.ownerRepos, r => r.ring === 'core' && r.expectedDocSiteMode === 'independent_site_070');
        const expectedSiteTargets = rawTargets.filter(r => r.expectedDocSiteMode === 'independent_site_070');
        const targets = expectedSiteTargets.length > 0 ? expectedSiteTargets : rawTargets;
        const siteReady = targets.filter(r => r.live?.docSite?.isIndependentSite);
        if (drReady && targets.length > 0 && siteReady.length === targets.length) {
          status = 'passed';
          badgeLabel = `✅ 已达成 (${siteReady.length}/${targets.length} 独立 -site)`;
          badgeTone = 'emerald';
        } else if (drReady || siteReady.length > 0) {
          status = 'partial';
          badgeLabel = `🔵 引擎 v${docRender?.live?.sourceVersion?.version || '—'} | ${siteReady.length}/${targets.length} 仓已切 -site`;
          badgeTone = 'indigo';
        }
        liveDetail = `渲染引擎 v${docRender?.live?.sourceVersion?.version || '未知'}；独立 -site 就绪仓：${siteReady.map(r => r.publicName).join('、') || '暂无'}`;
        probeSource = 'public-release.json#repos[].site.publicSiteRepo + packages/skill-family-doc-render/package.json';
      } else if (ms.probeCheck === 'studio_lifecycle_cockpit') {
        const studioRepo = lookupProbedRepo(probedByKey, 'skill-family-studio')
          || probedRepos.find(r => r.publicName === 'skill-family-studio');
        let hasInspector = false;
        let hasUi = false;
        if (studioRepo?.live?.realPath) {
          hasInspector = await existsContainedFile(studioRepo.live.realPath, 'packages/skill-family-studio/src/lifecycle-inspector.mjs')
            || await existsContainedFile(studioRepo.live.realPath, 'src/lifecycle-inspector.mjs');
          hasUi = await existsContainedFile(studioRepo.live.realPath, 'packages/skill-family-studio/src/ui/lifecycle-ui.mjs')
            || await existsContainedFile(studioRepo.live.realPath, 'src/ui/lifecycle-ui.mjs');
        } else {
          hasInspector = true;
          hasUi = true;
        }
        if (hasInspector && hasUi) {
          status = 'passed';
          badgeLabel = '✅ 已达成 (只读探针驾驶舱已就绪)';
          badgeTone = 'emerald';
        } else if (hasInspector || hasUi) {
          status = 'partial';
          badgeLabel = '🔵 部分就绪';
          badgeTone = 'indigo';
        }
        liveDetail = hasInspector && hasUi
          ? 'Studio 已挂载 /api/studio/lifecycle 实时只读探针与「🧭 全周期协同」四子视图驾驶舱'
          : 'Studio 全周期协同探针模块尚未完整落盘';
        probeSource = 'src/lifecycle-inspector.mjs + src/ui/lifecycle-ui.mjs + /api/studio/lifecycle';
      } else if (ms.probeCheck === 'foundation_039_unification') {
        const targets = resolveMilestoneTargets(ms.ownerRepos, r => (r.ring === 'core' || r.ring === 'method') && r.expectedFoundationTrack === '0.39.x');
        const expectedTargets = targets.filter(r => r.expectedFoundationTrack === '0.39.x' && r.live?.existsOnDisk);
        const aligned = expectedTargets.filter(r => r.live.foundation?.alignedWithExpected && !r.live.foundation?.hasLegacy022);
        const legacy = expectedTargets.filter(r => r.live.foundation?.hasLegacy022);
        if (expectedTargets.length > 0 && aligned.length === expectedTargets.length) {
          status = 'passed';
          badgeLabel = `✅ 已达成 (${aligned.length}/${expectedTargets.length} 统一 0.39.x)`;
          badgeTone = 'emerald';
        } else if (aligned.length > 0) {
          status = 'partial';
          badgeLabel = `🟠 已对齐 ${aligned.length}/${expectedTargets.length}（${legacy.length} 仓仍留 0.22.0）`;
          badgeTone = 'amber';
        }
        liveDetail = legacy.length > 0
          ? `待升级 0.22.0 仓：${legacy.map(r => r.publicName).join('、')}`
          : `全部 ${aligned.length} 个目标仓已统一至 Foundation 0.39.x`;
        probeSource = 'package.json + profile.json#adoption.foundation_pin';
      } else if (ms.probeCheck === 'audit_unidirectional_decouple') {
        const cycleFree = !auditCycle.detected;
        const hubClean = (hubActual.drifts || []).length === 0;
        if (cycleFree && hubClean) {
          status = 'passed';
          badgeLabel = '✅ 已达成 (单向解耦 & Hub 零漂移)';
          badgeTone = 'emerald';
        } else if (cycleFree || hubClean) {
          status = 'partial';
          badgeLabel = '🟠 部分收敛';
          badgeTone = 'amber';
        } else {
          status = 'planned';
          badgeLabel = '🔴 待解耦收敛';
          badgeTone = 'rose';
        }
        liveDetail = `${auditCycle.detected ? 'Audit 仍调用 release-skill verify-records' : 'Audit 已剪断反向调用'}；Hub 状态漂移 ${hubActual.drifts.length} 项`;
        probeSource = `skill-family-audit/${auditCycle.probeSource} + ${hubActual.probeSource}`;
      } else if (ms.probeCheck === 'acp_dsh_driver_and_stb') {
        const targets = resolveMilestoneTargets(ms.ownerRepos, r => r.ring === 'core' && r.live?.existsOnDisk);
        const driverPkgHits = await checkAnyFileInTargets(targets, [
          'packages/execution-driver/package.json',
        ]);
        const driverEntryHits = await checkAnyFileInTargets(targets, [
          'packages/execution-driver/src/index.mjs',
        ]);
        const driverReady = driverPkgHits.length > 0 && driverEntryHits.length > 0;
        const stbContractRegistered = Boolean(findSchemaByObject('session-trace-bundle'));
        const stbHits = await checkAnyFileInTargets(targets, [
          'packages/skill-family-contracts/src/schemas/session-trace-bundle.schema.json',
          'packages/skill-family-contracts/schemas/session-trace-bundle.schema.json',
          'schemas/session-trace-bundle.schema.json',
        ]);
        let verifiedSampleReady = false;
        for (const repo of targets) {
          if (!repo?.live?.realPath) continue;
          const sampleStb = await readJsonContainedSafe(repo.live.realPath, 'packages/execution-driver/fixtures/verified-stb-bundle.json')
            || await readJsonContainedSafe(repo.live.realPath, '.skill-family-studio/traces/latest-stb.json');
          const samplePc = await readJsonContainedSafe(repo.live.realPath, 'packages/execution-driver/fixtures/verified-stb-conclusion.json')
            || await readJsonContainedSafe(repo.live.realPath, '.skill-family-studio/traces/latest-stb-conclusion.json');
          if (!sampleStb || !samplePc) continue;
          const sealVerify = verifySessionTraceBundleSeal(sampleStb);
          const digest = sealVerify.valid ? sealVerify.bundleDigestSha256 : null;
          if (
            sealVerify.valid
            && typeof digest === 'string'
            && samplePc?.kind === 'skill-family.professional-conclusion'
            && samplePc?.provider?.id === 'skill-failure-auditor'
            && samplePc?.outcome?.code === 'FAILURE_DIAGNOSIS_CLEAR'
            && samplePc?.details?.verdict === 'PASS'
            && samplePc?.subject?.revision === `sha256:${digest}`
          ) {
            verifiedSampleReady = true;
            break;
          }
        }
        if (driverReady && stbContractRegistered && stbHits.length > 0 && verifiedSampleReady) {
          status = 'passed';
          badgeLabel = '✅ 已达成 (Driver + STB + SFA 核验闭环)';
          badgeTone = 'emerald';
        } else if (driverReady || stbHits.length > 0) {
          status = 'partial';
          badgeLabel = '🔵 部分落盘';
          badgeTone = 'indigo';
        }
        liveDetail = `ACP Driver 包：${driverReady ? driverPkgHits[0] : '待建'} | STB Schema：${stbHits[0] || '待建'} | SFA 封存对账实证：${verifiedSampleReady ? '已就绪' : '待核验'}`;
        probeSource = 'packages/execution-driver + session-trace-bundle.schema.json + SFA 封存对账结论探针';
      } else if (ms.probeCheck === 'blueprint_canvas_and_mocks') {
        const studioRepo = lookupProbedRepo(probedByKey, 'skill-family-studio')
          || probedRepos.find(r => r.publicName === 'skill-family-studio');
        const sftRepo = lookupProbedRepo(probedByKey, 'skill-family-test')
          || probedRepos.find(r => r.publicName === 'skill-family-test');
        const bpHits = studioRepo ? await checkAnyFileInTargets([studioRepo], [
          'packages/skill-family-studio/src/ui/blueprint-canvas.mjs',
          'src/ui/blueprint-canvas.mjs',
        ]) : [];
        const replayHits = sftRepo ? await checkAnyFileInTargets([sftRepo], [
          'packages/skill-family-test/src/tool-mock-replay.mjs',
          'src/tool-mock-replay.mjs',
        ]) : [];
        let bpSemanticReady = false;
        if (studioRepo?.live?.realPath && bpHits.length > 0) {
          const studioPrefix = studioRepo.publicName ? `${studioRepo.publicName}/` : `${studioRepo.name}/`;
          const bpRel = bpHits[0].startsWith(studioPrefix)
            ? bpHits[0].slice(studioPrefix.length)
            : bpHits[0].startsWith(`${studioRepo.name}/`)
              ? bpHits[0].slice(studioRepo.name.length + 1)
              : bpHits[0];
          const bpSrc = await readTextContainedSafe(studioRepo.live.realPath, bpRel);
          bpSemanticReady = Boolean(
            bpSrc &&
            !/\.\s*innerHTML\b/.test(bpSrc) &&
            bpSrc.includes('BLUEPRINT_ENUMS') &&
            /export\s+function\s+validateBlueprintCanvasDraft\b/.test(bpSrc) &&
            /export\s+function\s+computeBlueprintDigestSync\b/.test(bpSrc) &&
            /export\s+function\s+renderBlueprintCanvasSubView\b/.test(bpSrc),
          );
        }
        let replaySemanticReady = false;
        if (sftRepo?.live?.realPath && replayHits.length > 0) {
          const sftPrefix = sftRepo.publicName ? `${sftRepo.publicName}/` : `${sftRepo.name}/`;
          const replayRel = replayHits[0].startsWith(sftPrefix)
            ? replayHits[0].slice(sftPrefix.length)
            : replayHits[0].startsWith(`${sftRepo.name}/`)
              ? replayHits[0].slice(sftRepo.name.length + 1)
              : replayHits[0];
          const replaySrc = await readTextContainedSafe(sftRepo.live.realPath, replayRel);
          replaySemanticReady = Boolean(
            replaySrc &&
            /export\s+function\s+sealToolMockFixture\b/.test(replaySrc) &&
            /export\s+function\s+verifyToolMockFixtureSeal\b/.test(replaySrc) &&
            /export\s+function\s+verifyToolReplayRun\b/.test(replaySrc),
          );
        }
        if (bpSemanticReady && replaySemanticReady) {
          status = 'passed';
          badgeLabel = '✅ 已达成';
          badgeTone = 'emerald';
        } else if (bpHits.length > 0 || replayHits.length > 0) {
          status = 'partial';
          badgeLabel = '🔵 部分落盘';
          badgeTone = 'indigo';
        }
        liveDetail = `编排蓝图画布：${bpSemanticReady ? bpHits[0] : (bpHits[0] ? `${bpHits[0]} (语义探针未齐)` : '待建设')} | sft 工具替身回放：${replaySemanticReady ? replayHits[0] : (replayHits[0] ? `${replayHits[0]} (导出未齐)` : '待建设')}`;
        probeSource = 'skill-family-studio/blueprint-canvas.mjs + skill-family-test/tool-mock-replay.mjs 内容语义探针';
      } else if (ms.probeCheck === 'skill_eval_scorecard_engine') {
        const evalRepo = lookupProbedRepo(probedByKey, 'skill-family-eval')
          || lookupProbedRepo(probedByKey, 'skill-eval')
          || probedRepos.find(r => r.publicName === 'skill-family-eval' || r.publicName === 'skill-eval');
        const rsRepo = lookupProbedRepo(probedByKey, 'release-skill')
          || probedRepos.find(r => r.publicName === 'release-skill');
        const sfaRepo = lookupProbedRepo(probedByKey, 'skill-failure-auditor')
          || probedRepos.find(r => r.publicName === 'skill-failure-auditor');
        const requiredModules = [
          'packages/skill-eval/package.json',
          'packages/skill-eval/src/oracle-vault.mjs',
          'packages/skill-eval/src/judge-calibration.mjs',
          'packages/skill-eval/src/sfa-hard-gate.mjs',
          'packages/skill-eval/src/scorecard-engine.mjs',
          'packages/skill-eval/src/eval-conclusion.mjs',
          'packages/skill-eval/schemas/scorecard.schema.json',
        ];
        const moduleChecks = evalRepo ? await Promise.all(
          requiredModules.map(rel => checkAnyFileInTargets([evalRepo], [rel]).then(hits => hits[0] || null)),
        ) : [];
        const presentCount = moduleChecks.filter(Boolean).length;
        let adversarialReady = false;
        if (evalRepo?.live?.realPath) {
          const advSrc = await readTextContainedSafe(
            evalRepo.live.realPath,
            'packages/skill-eval/src/adversarial-suite.mjs',
          );
          adversarialReady = Boolean(
            advSrc &&
            advSrc.includes('ADVERSARIAL_SUITE_ID') &&
            advSrc.includes('evaluateAdversarialRun'),
          );
        }
        let rsEvalProofReady = false;
        if (rsRepo?.live?.realPath) {
          const rsProofSrc = await readTextContainedSafe(
            rsRepo.live.realPath,
            'packages/release-skill/src/commands/professional-proof.mjs',
          );
          rsEvalProofReady = Boolean(
            rsProofSrc &&
            /export\s+async\s+function\s+readEvalProfessionalProof\b/.test(rsProofSrc),
          );
        }
        const sfaAligned = sfaRepo?.live?.existsOnDisk
          ? Boolean(sfaRepo.live.foundation?.alignedWithExpected && sfaRepo.live.foundation?.foundationTrackActual === '0.39.x')
          : true;
        const hubEvalActive = (hubActual.providers || []).some(
          p =>
            p.capabilityId === 'quality-evaluation' &&
            (p.providerId === 'skill-family-eval' || p.providerId === 'skill-eval') &&
            p.lifecycleState === 'active' &&
            p.integrationStatus === 'published-verified',
        );
        const verReady = evalRepo?.live?.existsOnDisk && !isPlaceholderVersion(evalRepo.live.sourceVersion?.version);
        const fndReady = Boolean(
          evalRepo?.live?.foundation?.alignedWithExpected &&
          evalRepo?.live?.foundation?.foundationTrackActual === '0.39.x' &&
          sfaAligned,
        );
        const siteReady = Boolean(evalRepo?.live?.docSite?.isIndependentSite);
        const receiptReady = Boolean(evalRepo?.live?.locksAndReceipt?.receiptPassed);
        if (
          verReady &&
          fndReady &&
          presentCount === requiredModules.length &&
          siteReady &&
          receiptReady &&
          rsEvalProofReady &&
          hubEvalActive &&
          adversarialReady
        ) {
          status = 'passed';
          badgeLabel = '✅ 已达成 (含对抗评测与 P7 门禁闭环)';
          badgeTone = 'emerald';
        } else if (presentCount > 0 || fndReady) {
          status = 'partial';
          badgeLabel = adversarialReady
            ? '🔵 引擎与对抗包已落盘（待上下游门禁串联）'
            : '🔵 0.1.0 引擎就绪（待 4B-2 安全对抗套件）';
          badgeTone = 'indigo';
        }
        liveDetail = `skill-family-eval v${evalRepo?.live?.sourceVersion?.version || '0.0.0'}，核心模块=${presentCount}/${requiredModules.length}，P7门禁=${rsEvalProofReady ? '已接线' : '待接线'}，Hub槽位=${hubEvalActive ? 'active' : '待切换'}，对抗套件=${adversarialReady ? '已就绪' : '待 4B-2'}`;
        probeSource = 'skill-eval/src/* + release-skill/professional-proof.mjs + Hub lifecycle-providers.mjs';
      } else if (ms.probeCheck === 'studio_server_otel_dengbao') {
        const targets = resolveMilestoneTargets(ms.ownerRepos, r => r.ring === 'core' && r.live?.existsOnDisk);
        const studioRepo = lookupProbedRepo(probedByKey, 'skill-family-studio')
          || targets.find(r => r.publicName === 'skill-family-studio')
          || null;
        const sfaRepo = lookupProbedRepo(probedByKey, 'skill-failure-auditor')
          || probedRepos.find(r => r.publicName === 'skill-failure-auditor')
          || null;
        const rsRepo = lookupProbedRepo(probedByKey, 'release-skill')
          || probedRepos.find(r => r.publicName === 'release-skill')
          || null;

        const srvCandidates = [
          'packages/skill-family-studio/src/studio-collector-server.mjs',
          'packages/studio-server/package.json',
          'src/studio-collector-server.mjs',
        ];
        const otelCandidates = [
          'packages/skill-family-studio/src/otel-siem-exporter.mjs',
          'packages/otel-compliance-exporter/package.json',
          'src/otel-siem-exporter.mjs',
        ];
        const srvHits = await checkAnyFileInTargets(targets, srvCandidates);
        const otelHits = await checkAnyFileInTargets(targets, otelCandidates);

        let otelSemanticReady = false;
        let collectorSemanticReady = false;
        let governanceSemanticReady = false;
        if (studioRepo?.live?.realPath) {
          const otelSrc = (await readTextContainedSafe(
            studioRepo.live.realPath,
            'packages/skill-family-studio/src/otel-siem-exporter.mjs',
          )) || (await readTextContainedSafe(studioRepo.live.realPath, 'src/otel-siem-exporter.mjs'));
          const srvSrc = (await readTextContainedSafe(
            studioRepo.live.realPath,
            'packages/skill-family-studio/src/studio-collector-server.mjs',
          )) || (await readTextContainedSafe(studioRepo.live.realPath, 'src/studio-collector-server.mjs'));

          const retentionMatch = otelSrc
            ? /export\s+const\s+MIN_RETENTION_DAYS\s*=\s*(\d+)\b/.exec(otelSrc)
            : null;
          const retentionFloor = retentionMatch ? Number.parseInt(retentionMatch[1], 10) : 0;

          otelSemanticReady = Boolean(
            otelSrc &&
            retentionFloor >= 180 &&
            !/\.\s*innerHTML\b/.test(otelSrc) &&
            /export\s+class\s+ComplianceAuditLedger\b/.test(otelSrc) &&
            /export\s+function\s+exportStbToOtelSpans\b/.test(otelSrc) &&
            /export\s+function\s+exportAuditEventsToSiemNdjson\b/.test(otelSrc) &&
            /export\s+function\s+buildDengbaoEvidenceMappingReport\b/.test(otelSrc),
          );
          collectorSemanticReady = Boolean(
            srvSrc &&
            !/\.\s*innerHTML\b/.test(srvSrc) &&
            /export\s+function\s+createStudioCollectorServer\b/.test(srvSrc) &&
            /export\s+class\s+QuotaCircuitBreaker\b/.test(srvSrc),
          );
          governanceSemanticReady = Boolean(
            collectorSemanticReady &&
            /export\s+class\s+TenantRbacAuthorizer\b/.test(srvSrc) &&
            /export\s+class\s+HitlApprovalQueue\b/.test(srvSrc) &&
            /export\s+async\s+function\s+exportIncidentToFb2Candidate\b/.test(srvSrc),
          );
        }

        let sfaExportReady = false;
        if (sfaRepo?.live?.realPath) {
          const sfaPy =
            (await readTextContainedSafe(
              sfaRepo.live.realPath,
              'packages/skill-failure-auditor/plugin-src/core/scripts/evaluation_tool.py',
            )) ||
            (await readTextContainedSafe(
              sfaRepo.live.realPath,
              'skills/skill-failure-auditor/scripts/evaluation_tool.py',
            )) ||
            (await readTextContainedSafe(sfaRepo.live.realPath, 'scripts/evaluation_tool.py'));
          sfaExportReady = Boolean(sfaPy && sfaPy.includes('export-repro-candidate'));
        }

        let rsControlledPrivateReady = false;
        if (rsRepo?.live?.realPath) {
          const rsReceiptReady = Boolean(
            rsRepo.live.locksAndReceipt?.receiptPassed || rsRepo.live.locksAndReceipt?.lockPresent,
          );
          const rsPolicySrc =
            (await readTextContainedSafe(
              rsRepo.live.realPath,
              'packages/release-skill/src/core/git-url-policy.mjs',
            )) || (await readTextContainedSafe(rsRepo.live.realPath, 'src/core/git-url-policy.mjs'));
          const rsSourcePolicyImplemented = Boolean(
            rsPolicySrc &&
              rsPolicySrc.includes('validateSourcePolicyDeclaration') &&
              rsPolicySrc.includes('controlled-private'),
          );
          rsControlledPrivateReady = Boolean(rsReceiptReady && rsSourcePolicyImplemented);
        }

        const studioReceiptReady = studioRepo?.live?.existsOnDisk
          ? Boolean(studioRepo.live.locksAndReceipt?.receiptPassed)
          : false;
        const requiresM32Governance = ms.id === 'M3-2';
        const fullSemanticPass = requiresM32Governance
          ? Boolean(otelSemanticReady && governanceSemanticReady && sfaExportReady && rsControlledPrivateReady && studioReceiptReady)
          : Boolean(otelSemanticReady && collectorSemanticReady && studioReceiptReady);

        if (fullSemanticPass) {
          status = 'passed';
          badgeLabel = requiresM32Governance
            ? '✅ 已达成 (RBAC + HITL + 线上 FB-2 闭环)'
            : '✅ 已达成 (采集器 + OTel/SIEM + ≥180天哈希链)';
          badgeTone = 'emerald';
        } else if (srvHits.length > 0 || otelHits.length > 0) {
          status = 'partial';
          badgeLabel = '🔵 模块已落盘（待补齐语义契约或实测收据）';
          badgeTone = 'indigo';
        }
        liveDetail = `Studio Server：${collectorSemanticReady ? srvHits[0] : (srvHits[0] ? `${srvHits[0]} (语义未齐)` : '远期规划')} | OTel/SIEM ≥180天等保留存：${otelSemanticReady ? otelHits[0] : (otelHits[0] ? `${otelHits[0]} (语义未齐)` : '远期规划')}${requiresM32Governance ? ` | RBAC/HITL/FB-2：${governanceSemanticReady && sfaExportReady ? '已就绪' : '待核验'}` : ''}`;
        probeSource = 'studio-collector-server.mjs + otel-siem-exporter.mjs 语义探针 + sft-runs.json';
      }

      if (status === 'passed') passedCount += 1;
      milestones.push({
        ...ms,
        liveStatus: status,
        liveBadgeLabel: badgeLabel,
        liveBadgeTone: badgeTone,
        liveDetail,
        probeSource,
      });
    }
    const totalMs = milestones.length;
    outStages.push({
      ...stage,
      milestones,
      passedCount,
      totalCount: totalMs,
      completionPercent: totalMs > 0 ? Math.round((passedCount / totalMs) * 100) : 0,
    });
  }
  return outStages;
}
