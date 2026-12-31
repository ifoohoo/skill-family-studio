// @requirement REQ-STUDIO-019
// @feature STU002
// @feature STU005
// @feature STU022
// @scenario S-027
// 需求多源聚合查询与跨仓查重比对

import { realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { inspectDownstreamExecutionReceipt, inspectPortfolioAllocations, inspectUpstreamBindings } from '../alignment-inspector.mjs';
import { inspectRequirementClosureLocks, isReceiptCoverageRejectingClosure } from '../alignment-inspector/locks-and-receipts.mjs';
import { humanizeDocumentBaseTitle } from '../human-semantic-summary.mjs';
import { cleanInlinePlain, sanitizePublicText } from '../markdown-render.mjs';
import { cleanString, qualifyRepoTargetId } from '../review-state.mjs';
import { computePathDigest } from '../runtime-store.mjs';
import {
  DEFAULT_FALLBACK_STATUSES,
  FORBIDDEN_KEYS,
  TARGET_TYPE_LABELS_ZH,
  VALID_REQUIREMENT_DISPOSITIONS,
  allocateNextRequirementId,
  chooseInitialRequirementStatus,
  existsNonSymlink,
  makeHttpError,
  normalizeOpenQuestions,
  normalizeStringList,
  readRequirementGraphConfig,
} from './shared.mjs';
import { scanRepoRequirementMarkdownFiles } from './markdown-codec.mjs';
import { readRequirementsLedger } from './ledger.mjs';
import { inspectRepoArtifactMeta } from './downstream-preview.mjs';
import {
  buildDifferencePrompt,
  buildMatchedKeywords,
  buildTriggerAndRoleHint,
  collectDocumentReferenceTargetsByReqId,
  computeInRepoRequirementTargetDetails,
  inferIdFromPortfolioItem,
  readPortfolioAllocationsLight,
  tokenizeBigramsAndWords,
} from './query-helpers.mjs';

/**
 * 汇聚当前仓库的多源需求列表（高阶组合清单 + 仓库需求原件 + 可选 v2 草稿叠加层 + 仓外运行台账）。
 */
export async function listInteractiveRequirements({
  repoRecord,
  catalog = null,
  runtimeDir = null,
  alignment = null,
  snapshot = null,
  reviewStore = null,
  writable = true,
  draftFilesOverlayDir = null,
  includeArtifactMeta = true,
  countOnly = false,
} = {}) {
  if (!repoRecord?.realPath) {
    throw makeHttpError(400, '缺少有效的目标仓库记录。', 'INVALID_REPO');
  }
  const repoReal = await realpath(resolve(String(repoRecord.realPath))).catch(() => resolve(String(repoRecord.realPath)));
  const overlayReal = draftFilesOverlayDir
    ? await realpath(resolve(String(draftFilesOverlayDir))).catch(() => null)
    : null;
  const repoDigest = computePathDigest(repoReal);
  const hasGraphConfig = await existsNonSymlink(join(repoReal, 'artifact-graph.config.yaml'));
  const hasOverlayPortfolio = overlayReal
    ? await existsNonSymlink(join(overlayReal, 'artifacts', 'portfolio-allocations.json'))
    : false;
  const hasPortfolioFile = hasOverlayPortfolio || await existsNonSymlink(join(repoReal, 'artifacts', 'portfolio-allocations.json'));
  const hasOverlayUpstream = overlayReal
    ? await existsNonSymlink(join(overlayReal, 'artifacts', 'upstream-bindings.json'))
    : false;
  const hasUpstreamFile = hasOverlayUpstream || await existsNonSymlink(join(repoReal, 'artifacts', 'upstream-bindings.json'));

  const [mdItems, ledger, portfolioResult, upstreamResult] = await Promise.all([
    scanRepoRequirementMarkdownFiles(repoReal, overlayReal),
    readRequirementsLedger(runtimeDir),
    hasOverlayPortfolio
      ? (countOnly ? readPortfolioAllocationsLight(overlayReal) : inspectPortfolioAllocations(overlayReal, catalog))
      : (alignment?.portfolio?.present
          ? Promise.resolve(alignment.portfolio)
          : (hasPortfolioFile
              ? (countOnly ? readPortfolioAllocationsLight(repoReal) : inspectPortfolioAllocations(repoReal, catalog))
              : Promise.resolve({ present: false, items: [] }))),
    countOnly
      ? Promise.resolve({ present: false, bindings: [] })
      : (hasOverlayUpstream
          ? inspectUpstreamBindings(overlayReal, catalog)
          : (alignment?.upstreamBindings?.present
              ? Promise.resolve(alignment.upstreamBindings)
              : (hasUpstreamFile
                  ? inspectUpstreamBindings(repoReal, catalog)
                  : Promise.resolve({ present: false, bindings: [] })))),
  ]);

  const bucket = ledger.repos && Object.hasOwn(ledger.repos, repoDigest) ? ledger.repos[repoDigest] : null;
  const ledgerItems = Array.isArray(bucket?.items) ? bucket.items : [];
  const ledgerOverrides = bucket?.overrides && typeof bucket.overrides === 'object' ? bucket.overrides : {};

  const byId = new Map();

  // 1. 先载入仓库内 artifacts/requirements/**/*.md
  for (const md of mdItems) {
    byId.set(md.id, {
      uid: md.uid,
      id: md.id,
      title: md.title,
      summary: md.summary,
      rawQuote: md.rawQuote,
      problemContext: md.problemContext,
      expectedOutcome: md.expectedOutcome,
      openQuestions: md.openQuestions,
      demandKind: md.demandKind,
      status: md.status,
      disposition: md.disposition,
      dispositionNote: md.dispositionNote,
      mergedInto: md.mergedInto,
      remainingScope: md.remainingScope,
      frontmatterTargetRefs: Array.isArray(md.frontmatterTargetRefs) ? md.frontmatterTargetRefs : [],
      computedSatisfaction: null,
      allocations: [],
      sourcePath: md.sourcePath,
      storageOrigin: 'repo_markdown',
    });
  }

  // 2. 合并 artifacts/portfolio-allocations.json 高阶组合条目
  if (portfolioResult?.present && Array.isArray(portfolioResult.items)) {
    for (const pItem of portfolioResult.items) {
      const id = inferIdFromPortfolioItem(pItem);
      if (!id) continue;
      const existing = byId.get(id);
      if (existing) {
        existing.title = pItem.title || existing.title;
        existing.summary = pItem.summary || existing.summary;
        existing.disposition = pItem.disposition || existing.disposition;
        existing.dispositionNote = pItem.dispositionNote || existing.dispositionNote;
        existing.mergedInto = pItem.mergedInto ?? existing.mergedInto;
        existing.remainingScope = Array.isArray(pItem.remainingScope) ? pItem.remainingScope : existing.remainingScope;
        existing.computedSatisfaction = pItem.computedSatisfaction || null;
        existing.allocations = Array.isArray(pItem.allocations) ? pItem.allocations : [];
        existing.alignmentHealth = pItem.health || null;
        existing.storageOrigin = 'portfolio_and_repo';
      } else {
        byId.set(id, {
          uid: pItem.sourceUid || `requirement:${id}`,
          id,
          title: cleanInlinePlain(pItem.title || id),
          summary: cleanInlinePlain(pItem.summary || ''),
          rawQuote: '',
          problemContext: '',
          expectedOutcome: '',
          openQuestions: [],
          demandKind: 'business',
          status: pItem.disposition === 'allocated' ? 'active' : 'closed',
          disposition: pItem.disposition || 'allocated',
          dispositionNote: pItem.dispositionNote || '',
          mergedInto: pItem.mergedInto ?? null,
          remainingScope: Array.isArray(pItem.remainingScope) ? pItem.remainingScope : [],
          computedSatisfaction: pItem.computedSatisfaction || null,
          allocations: Array.isArray(pItem.allocations) ? pItem.allocations : [],
          alignmentHealth: pItem.health || null,
          sourcePath: pItem.sourcePath || 'artifacts/portfolio-allocations.json',
          storageOrigin: 'portfolio',
        });
      }
    }
  }

  // 3. 合并仓外运行态 requirements-ledger.json 新增草稿条目及未写回仓库的处置覆写
  for (const lItem of ledgerItems) {
    if (!lItem || typeof lItem !== 'object' || !lItem.id) continue;
    if (!byId.has(lItem.id)) {
      byId.set(lItem.id, {
        uid: lItem.uid || `requirement:${lItem.id}`,
        id: lItem.id,
        title: cleanInlinePlain(lItem.title || lItem.id),
        summary: cleanInlinePlain(lItem.summary || ''),
        rawQuote: String(lItem.rawQuote || ''),
        problemContext: String(lItem.problemContext || ''),
        expectedOutcome: String(lItem.expectedOutcome || ''),
        openQuestions: normalizeOpenQuestions(lItem.openQuestions),
        demandKind: lItem.demandKind || 'business',
        status: lItem.status || 'captured',
        disposition: VALID_REQUIREMENT_DISPOSITIONS.has(lItem.disposition) ? lItem.disposition : 'retained',
        dispositionNote: String(lItem.dispositionNote || ''),
        mergedInto: lItem.mergedInto ?? null,
        remainingScope: normalizeStringList(lItem.remainingScope),
        computedSatisfaction: null,
        allocations: [],
        sourcePath: lItem.sourcePath || `runtime/requirements-ledger.json#${lItem.id}`,
        storageOrigin: 'runtime_ledger',
      });
    }
  }

  for (const [reqId, ov] of Object.entries(ledgerOverrides)) {
    if (FORBIDDEN_KEYS.has(reqId) || !ov || typeof ov !== 'object') continue;
    const item = byId.get(reqId);
    if (!item) continue;
    if (ov.appliedToRepo !== true || item.storageOrigin === 'runtime_ledger') {
      if (VALID_REQUIREMENT_DISPOSITIONS.has(ov.disposition)) {
        item.disposition = ov.disposition;
      }
      if (typeof ov.status === 'string' && ov.status.trim()) {
        item.status = ov.status.trim();
      }
      if (typeof ov.reason === 'string' && ov.reason) {
        item.dispositionNote = ov.reason;
      }
      if (ov.mergedInto !== undefined) {
        item.mergedInto = ov.mergedInto || null;
      }
      if (Array.isArray(ov.remainingScope)) {
        item.remainingScope = ov.remainingScope;
      }
    } else if (!item.dispositionNote && typeof ov.reason === 'string' && ov.reason) {
      item.dispositionNote = ov.reason;
    }
  }

  // 4. 如有 reviewStore 且条目尚未被明确处置，则兼容同步 dispositionIntent
  if (reviewStore?.decisions && repoRecord.id) {
    for (const item of byId.values()) {
      try {
        const qKey = qualifyRepoTargetId(repoRecord.id, item.uid);
        const dec = Object.hasOwn(reviewStore.decisions, qKey) ? reviewStore.decisions[qKey] : null;
        if (dec?.dispositionIntent && VALID_REQUIREMENT_DISPOSITIONS.has(dec.dispositionIntent)) {
          if (item.disposition === 'retained' && dec.dispositionIntent !== 'retained') {
            item.disposition = dec.dispositionIntent;
            if (!item.dispositionNote && dec.note) item.dispositionNote = dec.note;
          }
        }
      } catch {}
    }
  }

  const items = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id, 'zh-CN', { numeric: true }));
  if (upstreamResult?.present && Array.isArray(upstreamResult.bindings)) {
    for (const it of items) {
      const localUid = it.uid || `requirement:${it.id}`;
      const matched = upstreamResult.bindings.filter(b => (
        b && (b.localUid === localUid || b.localPath === it.sourcePath)
      ));
      if (matched.length > 0) it.upstreamBindings = matched;
    }
  }

  const snapNodeByCode = new Map();
  for (const n of Array.isArray(snapshot?.nodes) ? snapshot.nodes : []) {
    if (!n) continue;
    if (n.uid) snapNodeByCode.set(n.uid, n);
    if (n.code) snapNodeByCode.set(n.code, n);
    if (n.id) snapNodeByCode.set(n.id, n);
  }

  // IDEA-0194：高阶组合仓中尚未登记进 portfolio-allocations.json 的磁盘 Markdown 需求仍须完整展示并补算本仓关联
  if (!countOnly && portfolioResult?.present) {
    const unregisteredMdItems = items.filter(it => it.storageOrigin === 'repo_markdown');
    for (const it of unregisteredMdItems) {
      it.portfolioRegistrationMissing = true;
    }
    if (snapshot && unregisteredMdItems.length > 0) {
      const baseDetailsByReqId = new Map();
      let needsDocRefFallback = false;
      for (const it of unregisteredMdItems) {
        const detail = computeInRepoRequirementTargetDetails(snapshot, it.uid || `requirement:${it.id}`);
        baseDetailsByReqId.set(it.id, detail);
        if (detail.codes.length === 0) needsDocRefFallback = true;
      }
      const docRefTargetsByReqId = needsDocRefFallback
        ? await collectDocumentReferenceTargetsByReqId(repoReal, snapshot, unregisteredMdItems, snapNodeByCode)
        : new Map();
      for (const it of unregisteredMdItems) {
        const base = baseDetailsByReqId.get(it.id) || { codes: [], resolvedTargets: [] };
        const extraMap = docRefTargetsByReqId.get(it.id);
        let resolvedTargets = base.resolvedTargets;
        if (extraMap && extraMap.size > 0) {
          const combined = new Map();
          for (const entry of base.resolvedTargets) combined.set(entry.code, entry);
          for (const [code, entry] of extraMap.entries()) {
            if (!combined.has(code)) combined.set(code, entry);
          }
          resolvedTargets = [...combined.values()].sort((a, b) => a.code.localeCompare(b.code, 'zh-CN', { numeric: true }));
        }
        it.inRepoTargets = resolvedTargets.map(entry => entry.code);
        it.resolvedTargets = resolvedTargets;
      }
    }
    for (const it of unregisteredMdItems) {
      if (['deferred', 'merged', 'abandoned'].includes(it.disposition)) {
        it.computedSatisfaction = 'not_applicable';
      } else {
        it.computedSatisfaction = 'unallocated';
      }
    }
  }

  // 5. 非高阶组合仓时，结合本仓图谱边、文档显式关联、版本锁与执行收据派生每条需求的真实承接与满足度
  if (!countOnly && !portfolioResult?.present && snapshot) {
    const vLock = snapshot?.versionLock || null;
    const versionLockFresh = Boolean(
      vLock?.present
      && vLock?.status === 'fresh'
      && Number(vLock?.issueCount || 0) === 0,
    );
    const baseDetailsByReqId = new Map();
    let needsDocRefFallback = false;
    for (const it of items) {
      const detail = computeInRepoRequirementTargetDetails(snapshot, it.uid || `requirement:${it.id}`);
      baseDetailsByReqId.set(it.id, detail);
      if (detail.codes.length === 0) needsDocRefFallback = true;
    }
    const docRefTargetsByReqId = needsDocRefFallback
      ? await collectDocumentReferenceTargetsByReqId(repoReal, snapshot, items, snapNodeByCode)
      : new Map();

    const mergedDetailsByReqId = new Map();
    for (const it of items) {
      const base = baseDetailsByReqId.get(it.id) || { codes: [], resolvedTargets: [] };
      const extraMap = docRefTargetsByReqId.get(it.id);
      if (!extraMap || extraMap.size === 0) {
        mergedDetailsByReqId.set(it.id, base);
        continue;
      }
      const combined = new Map();
      for (const entry of base.resolvedTargets) combined.set(entry.code, entry);
      for (const [code, entry] of extraMap.entries()) {
        if (!combined.has(code)) combined.set(code, entry);
      }
      const sorted = [...combined.values()].sort((a, b) => a.code.localeCompare(b.code, 'zh-CN', { numeric: true }));
      mergedDetailsByReqId.set(it.id, {
        codes: sorted.map(x => x.code),
        resolvedTargets: sorted,
      });
    }

    const closureSpecById = new Map();
    for (const it of items) {
      const detail = mergedDetailsByReqId.get(it.id) || { codes: [], resolvedTargets: [] };
      const nodeIds = [it.id, it.uid || `requirement:${it.id}`];
      const nodePaths = [];
      const addPath = p => {
        const clean = String(p || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
        if (clean && !clean.startsWith('runtime/') && !nodePaths.includes(clean)) nodePaths.push(clean);
      };
      addPath(it.sourcePath);
      const reqSnap = snapNodeByCode.get(it.uid || `requirement:${it.id}`) || snapNodeByCode.get(it.id);
      if (reqSnap?.path) addPath(reqSnap.path);
      for (const t of detail.resolvedTargets || []) {
        if (t.code) nodeIds.push(t.code);
        if (t.uid) nodeIds.push(t.uid);
        if (t.path) addPath(t.path);
      }
      closureSpecById.set(it.id, { reqId: it.id, nodeIds: [...new Set(nodeIds)], nodePaths });
    }
    const closureLocksByReq = await inspectRequirementClosureLocks(repoReal, [...closureSpecById.values()]).catch(() => ({}));

    const hasAnyGraphTargets = items.some(it => (mergedDetailsByReqId.get(it.id)?.codes?.length || 0) > 0);
    const execReceipt = (versionLockFresh && hasAnyGraphTargets)
      ? await inspectDownstreamExecutionReceipt(repoReal).catch(() => ({ passed: false }))
      : { passed: false };

    for (const it of items) {
      const targetDetail = mergedDetailsByReqId.get(it.id) || { codes: [], resolvedTargets: [] };
      const targets = targetDetail.codes;
      it.inRepoTargets = targets;
      it.resolvedTargets = targetDetail.resolvedTargets;
      if (it.disposition === 'deferred' || it.disposition === 'merged' || it.disposition === 'abandoned') {
        it.computedSatisfaction = 'not_applicable';
      } else if (targets.length > 0) {
        const closureLock = closureLocksByReq[it.id] || {};
        const hasFreshDualLocks = Boolean(closureLock.hasFreshDualLocks || (closureLock.hasFreshImplements && closureLock.hasFreshVerifies));
        const coverageRejects = Boolean(execReceipt?.passed === true
          && isReceiptCoverageRejectingClosure(execReceipt.coverage, closureSpecById.get(it.id)?.nodeIds || []));
        if (hasFreshDualLocks && versionLockFresh && execReceipt?.passed === true && !coverageRejects) {
          it.computedSatisfaction = 'verified_satisfied';
        } else if (hasFreshDualLocks) {
          it.computedSatisfaction = 'traceability_locked';
        } else {
          it.computedSatisfaction = 'design_linked';
        }
      } else {
        it.computedSatisfaction = 'uncovered';
      }
    }
  }

  for (const it of items) {
    it.displayTitle = humanizeDocumentBaseTitle(it.sourcePath || '', it.title || '') || it.title || it.id;
    const snapHit = snapNodeByCode.get(it.uid || '') || snapNodeByCode.get(it.id || '') || null;
    const hasLinkedTarget = (it.inRepoTargets?.length || 0) > 0 || (it.allocations?.length || 0) > 0;
    if (snapHit) {
      it.inDegree = Number(snapHit.inDegree || 0);
      it.outDegree = Number(snapHit.outDegree || 0);
      it.isIsolated = !hasLinkedTarget && Boolean(snapHit.isIsolated ?? (it.inDegree === 0 && it.outDegree === 0));
    } else {
      it.inDegree = 0;
      it.outDegree = 0;
      it.isIsolated = hasGraphConfig && !hasLinkedTarget;
    }
    if (!Array.isArray(it.resolvedTargets) || it.resolvedTargets.length === 0) {
      if (Array.isArray(it.allocations) && it.allocations.length > 0) {
        it.resolvedTargets = it.allocations.map(alloc => {
          const code = String(alloc.targetCode || alloc.targetUid || alloc.targetRepo || '').trim();
          const title = humanizeDocumentBaseTitle(alloc.targetPath || '', alloc.targetTitle || '')
            || alloc.targetRepoName
            || alloc.targetRepo
            || code;
          return {
            uid: alloc.targetUid || code,
            code,
            path: alloc.targetPath ? sanitizePublicText(alloc.targetPath) : '',
            title,
            typeLabel: alloc.targetTypeLabel || alloc.targetRepoName || '下游承接',
          };
        });
      } else if (Array.isArray(it.inRepoTargets) && it.inRepoTargets.length > 0) {
        it.resolvedTargets = it.inRepoTargets.map(rawCode => {
          const code = String(rawCode || '').trim();
          const hit = snapNodeByCode.get(code) || null;
          return {
            uid: hit?.uid || code,
            code: hit?.code || code,
            path: hit?.path ? sanitizePublicText(hit.path) : '',
            title: hit ? (humanizeDocumentBaseTitle(hit.path || '', hit.title || '') || code) : humanizeDocumentBaseTitle('', code),
            typeLabel: hit?.typeLabel || TARGET_TYPE_LABELS_ZH[hit?.type] || (/^S-\d+/i.test(code) ? '场景剧本' : (/^STU\d+/i.test(code) ? '产品特性' : '关联制品')),
          };
        });
      } else {
        it.resolvedTargets = [];
      }
    }
    if (it.mergedInto) {
      const mKey = String(it.mergedInto).replace(/^requirement:/i, '').trim();
      const targetRec = byId.get(mKey) || byId.get(String(it.mergedInto));
      it.mergedIntoTitle = targetRec
        ? (humanizeDocumentBaseTitle(targetRec.sourcePath || '', targetRec.title || '') || targetRec.title || mKey)
        : (humanizeDocumentBaseTitle('', mKey) || mKey);
    } else {
      it.mergedIntoTitle = null;
    }
  }

  const summary = {
    total: items.length,
    active: 0,
    retained: 0,
    allocated: 0,
    deferred: 0,
    merged: 0,
    abandoned: 0,
    verifiedSatisfied: 0,
    decomposedCount: 0,
  };
  for (const it of items) {
    if (it.disposition === 'retained') summary.retained += 1;
    else if (it.disposition === 'allocated') summary.allocated += 1;
    else if (it.disposition === 'deferred') summary.deferred += 1;
    else if (it.disposition === 'merged') summary.merged += 1;
    else if (it.disposition === 'abandoned') summary.abandoned += 1;
    if (it.disposition === 'retained' || it.disposition === 'allocated') {
      summary.active += 1;
    }
    if (it.computedSatisfaction === 'verified_satisfied') {
      summary.verifiedSatisfied += 1;
    }
    const hasDecomposition = (
      (Array.isArray(it.inRepoTargets) && it.inRepoTargets.length > 0)
      || (Array.isArray(it.allocations) && it.allocations.length > 0)
      || (Array.isArray(it.allocatedTargets) && it.allocatedTargets.length > 0)
      || (Array.isArray(it.downstreamTargets) && it.downstreamTargets.length > 0)
    );
    if (hasDecomposition) {
      summary.decomposedCount += 1;
    }
  }

  let requirementMeta = null;
  let artifactMeta = null;
  if (!countOnly && includeArtifactMeta !== false) {
    const reqGraphCfg = hasGraphConfig
      ? await readRequirementGraphConfig(repoReal)
      : { idPattern: null, allowedStatuses: null };
    const allowedStatuses = Array.isArray(reqGraphCfg.allowedStatuses) && reqGraphCfg.allowedStatuses.length > 0
      ? reqGraphCfg.allowedStatuses
      : [...DEFAULT_FALLBACK_STATUSES];
    requirementMeta = {
      isConfigured: Boolean(hasGraphConfig),
      idPattern: reqGraphCfg.idPattern || null,
      nextAutoId: allocateNextRequirementId(items.map(i => i.id), reqGraphCfg.idPattern),
      allowedStatuses,
      defaultStatus: chooseInitialRequirementStatus(reqGraphCfg.allowedStatuses),
      existingIds: items.map(i => i.id),
    };

    artifactMeta = await inspectRepoArtifactMeta({
      repoRecord,
      draftFilesOverlayDir: overlayReal,
    }).catch(() => ({
      ok: true,
      configured: false,
      creatableTypes: [],
      existingArtifactsByType: {},
      allowedStatuses,
    }));
  }

  return {
    ok: true,
    repoId: repoRecord.id,
    repoName: repoRecord.name,
    repoRole: repoRecord.repoRole || (snapshot?.configStatus === 'unconfigured' || !hasGraphConfig ? 'uninitialized' : 'standalone'),
    writable: Boolean(writable),
    hasPortfolioAllocations: Boolean(hasPortfolioFile),
    hasUpstreamBindings: Boolean(hasUpstreamFile),
    requirementMeta,
    artifactMeta,
    summary,
    items,
  };
}

/**
 * 跨当前仓、仓外台账及同工作区兄弟仓执行需求查重比对（明确返回 searchedScopes，绝不自动合并）。
 */
export async function checkRequirementDuplicates({
  repoRecord,
  catalog = null,
  runtimeDir = null,
  payload = {},
} = {}) {
  if (!repoRecord?.realPath) {
    throw makeHttpError(400, '缺少有效的目标仓库记录。', 'INVALID_REPO');
  }

  const queryTitle = cleanString(payload.title, 300);
  const queryRawQuote = cleanString(payload.rawQuote, 2000);
  const queryContext = cleanString(payload.problemContext, 2000);
  const queryOutcome = cleanString(payload.expectedOutcome, 2000);
  const fullQueryText = [queryTitle, queryRawQuote, queryContext, queryOutcome].filter(Boolean).join(' ');

  const qTitleTokens = tokenizeBigramsAndWords(queryTitle || fullQueryText);
  const qFullTokens = tokenizeBigramsAndWords(fullQueryText);

  const reposToSearch = [];
  const seenRealPaths = new Set();
  const addRepoToSearch = async rec => {
    if (!rec?.realPath) return;
    const rp = await realpath(resolve(String(rec.realPath))).catch(() => resolve(String(rec.realPath)));
    if (seenRealPaths.has(rp)) return;
    seenRealPaths.add(rp);
    reposToSearch.push({ ...rec, realPath: rp });
  };

  await addRepoToSearch(repoRecord);
  if (catalog?.byId) {
    for (const rec of catalog.byId.values()) {
      await addRepoToSearch(rec);
    }
  } else if (Array.isArray(catalog?.repos)) {
    for (const rec of catalog.repos) {
      if (rec?.realPath) await addRepoToSearch(rec);
    }
  }

  const searchedScopes = [];
  const candidatePool = [];
  const primaryRealPath = seenRealPaths.values().next().value;
  const MAX_DEDUP_CONCURRENCY = 4;

  for (let i = 0; i < reposToSearch.length; i += MAX_DEDUP_CONCURRENCY) {
    const batch = reposToSearch.slice(i, i + MAX_DEDUP_CONCURRENCY);
    const batchResults = await Promise.all(batch.map(async rec => {
      const [listed, hasPortfolio] = await Promise.all([
        listInteractiveRequirements({
          repoRecord: rec,
          catalog,
          runtimeDir,
          includeArtifactMeta: false,
        }),
        existsNonSymlink(join(rec.realPath, 'artifacts', 'portfolio-allocations.json')),
      ]);
      return { rec, listed, hasPortfolio };
    }));
    for (const { rec, listed, hasPortfolio } of batchResults) {
      const repoDiskItems = listed.items.filter(it => it.storageOrigin !== 'runtime_ledger');
      const ledgerItems = listed.items.filter(it => it.storageOrigin === 'runtime_ledger');
      searchedScopes.push({
        repoId: rec.id,
        repoName: rec.name,
        repoRole: listed.repoRole,
        scope: hasPortfolio
          ? 'artifacts/requirements/**/*.md + artifacts/portfolio-allocations.json'
          : 'artifacts/requirements/**/*.md',
        itemCount: repoDiskItems.length,
      });
      if (rec.realPath === primaryRealPath || ledgerItems.length > 0) {
        searchedScopes.push({
          repoId: rec.id,
          repoName: rec.name,
          repoRole: listed.repoRole,
          scope: 'runtime/requirements-ledger.json',
          itemCount: ledgerItems.length,
        });
      }
      for (const it of listed.items) {
        candidatePool.push({ ...it, repoId: rec.id, repoName: rec.name });
      }
    }
  }

  const candidates = [];
  if (qFullTokens.size > 0) {
    for (const item of candidatePool) {
      const candTitleTokens = tokenizeBigramsAndWords(item.title);
      const candFullText = [
        item.title,
        item.summary,
        item.rawQuote,
        item.problemContext,
        item.expectedOutcome,
        item.dispositionNote,
      ].filter(Boolean).join(' ');
      const candFullTokens = tokenizeBigramsAndWords(candFullText);
      if (candFullTokens.size === 0) continue;

      let fullOverlapCount = 0;
      for (const tok of qFullTokens) {
        if (candFullTokens.has(tok)) fullOverlapCount += 1;
      }
      if (fullOverlapCount === 0) continue;

      let titleOverlapCount = 0;
      for (const tok of qTitleTokens) {
        if (candTitleTokens.has(tok)) titleOverlapCount += 1;
      }

      const fullContainment = fullOverlapCount / Math.max(1, Math.min(qFullTokens.size, candFullTokens.size));
      const fullDice = (2 * fullOverlapCount) / Math.max(1, qFullTokens.size + candFullTokens.size);
      const titleDice = qTitleTokens.size > 0 && candTitleTokens.size > 0
        ? (2 * titleOverlapCount) / (qTitleTokens.size + candTitleTokens.size)
        : 0;
      const titleContainment = qTitleTokens.size > 0 && candTitleTokens.size > 0
        ? titleOverlapCount / Math.min(qTitleTokens.size, candTitleTokens.size)
        : 0;

      const score = Math.min(
        1,
        0.4 * fullContainment + 0.15 * fullDice + 0.3 * titleContainment + 0.15 * titleDice,
      );
      if (score < 0.08) continue;

      const matchedKeywords = buildMatchedKeywords(qFullTokens, candFullTokens, 10);
      candidates.push({
        uid: item.uid,
        id: item.id,
        repoId: item.repoId,
        repoName: item.repoName,
        title: item.title,
        summary: item.summary,
        disposition: item.disposition,
        similarityScore: Number(score.toFixed(3)),
        matchedKeywords,
        comparison: {
          existingSummary: item.summary || item.title,
          triggerAndRoleHint: buildTriggerAndRoleHint(item),
          differencePrompt: buildDifferencePrompt(payload, item, matchedKeywords),
        },
      });
    }
  }

  candidates.sort((a, b) => b.similarityScore - a.similarityScore || a.id.localeCompare(b.id));

  return {
    ok: true,
    autoMerged: false,
    searchedScopes,
    candidates: candidates.slice(0, 12),
  };
}
