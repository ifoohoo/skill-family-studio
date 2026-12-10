// @requirement REQ-STUDIO-019
// @feature STU002
// @feature STU005
// @feature STU022
// @scenario S-027
// 需求编号分配、新建落盘与处置状态更新

import { createHash } from 'node:crypto';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { readFileContained, resolveContained, writeFileAtomic } from 'skill-family-harness-node';
import { parse as parseYaml } from 'yaml';
import { applyDecisionMutation, cleanString } from '../review-state.mjs';
import { assertSafePathWithinBase, computePathDigest } from '../runtime-store.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import {
  VALID_REQUIREMENT_DISPOSITIONS,
  existsNonSymlink,
  makeHttpError,
  normalizeOpenQuestions,
  normalizeStringList,
  readJsonSafeContained,
  resolveReqExtraSecrets,
} from './shared.mjs';
import {
  buildRequirementSummary,
  renderRequirementMarkdown,
  updateMarkdownDispositionPreservingOriginal,
} from './markdown-codec.mjs';
import {
  getOrCreateRepoBucket,
  readRequirementsLedger,
  writeRequirementsLedger,
} from './ledger.mjs';
import { listInteractiveRequirements } from './query.mjs';

/**
 * 依据当前仓库已有需求编号风格自动顺延下一个编号。
 */
export function allocateNextRequirementId(existingIds = [], idPattern = null) {
  const existingSet = new Set(existingIds.map(id => String(id || '').trim()).filter(Boolean));
  const groups = new Map();

  for (const id of existingSet) {
    const m = /^([A-Za-z][A-Za-z0-9_-]*-)(\d+)$/.exec(id);
    if (!m) continue;
    const prefix = m[1];
    const numStr = m[2];
    const num = Number.parseInt(numStr, 10);
    if (!Number.isFinite(num)) continue;
    const prev = groups.get(prefix) || { prefix, count: 0, maxNum: 0, width: numStr.length };
    prev.count += 1;
    if (num > prev.maxNum) prev.maxNum = num;
    if (numStr.length > prev.width) prev.width = numStr.length;
    groups.set(prefix, prev);
  }

  let chosenPrefix = 'REQ-';
  let nextNum = 1;
  let width = 3;

  if (groups.size > 0) {
    const sorted = [...groups.values()].sort((a, b) => (
      b.count - a.count
      || b.prefix.length - a.prefix.length
      || b.maxNum - a.maxNum
    ));
    const best = sorted[0];
    chosenPrefix = best.prefix;
    nextNum = best.maxNum + 1;
    width = best.width;
  } else if (typeof idPattern === 'string' && idPattern.trim()) {
    try {
      const rx = new RegExp(idPattern.trim());
      if (!rx.test('REQ-001')) {
        const pm = /^\^?([A-Za-z][A-Za-z0-9_-]*-)/.exec(idPattern.trim());
        if (pm) chosenPrefix = pm[1];
      }
    } catch {}
  }

  let candidate = `${chosenPrefix}${String(nextNum).padStart(width, '0')}`;
  while (existingSet.has(candidate)) {
    nextNum += 1;
    candidate = `${chosenPrefix}${String(nextNum).padStart(width, '0')}`;
  }
  return candidate;
}

async function readRequirementGraphConfig(repoReal) {
  try {
    const raw = await readFileContained(repoReal, 'artifact-graph.config.yaml', { encoding: 'utf8' });
    const parsed = parseYaml(raw);
    const idPattern = parsed?.idPatterns?.requirement || null;
    const rawStatuses = Array.isArray(parsed?.types?.requirement?.statuses)
      ? parsed.types.requirement.statuses
      : (Array.isArray(parsed?.statuses) ? parsed.statuses : null);
    const allowedStatuses = Array.isArray(rawStatuses)
      ? rawStatuses.map(s => String(s ?? '').trim()).filter(Boolean)
      : null;
    return { idPattern, allowedStatuses };
  } catch {
    return { idPattern: null, allowedStatuses: null };
  }
}

function chooseInitialRequirementStatus(allowedStatuses) {
  if (!Array.isArray(allowedStatuses) || allowedStatuses.length === 0) return 'captured';
  if (allowedStatuses.includes('captured')) return 'captured';
  for (const cand of ['draft', 'proposed', 'planned', 'pending', 'active']) {
    if (allowedStatuses.includes(cand)) return cand;
  }
  return allowedStatuses[0];
}

/**
 * 新增需求条目：支持受管仓库（或 v2 草稿叠加层）落盘（.md + portfolio-allocations.json）、
 * 未配置目录仓外持久化，以及全字段 extraSecrets 脱敏与只读转交文稿。
 */
export async function createRequirementEntry({
  repoRecord,
  catalog = null,
  runtimeDir = null,
  writable = true,
  payload = {},
  extraSecrets = [],
  homeDir = null,
  runtimeBaseDir = null,
  draftFilesOverlayDir = null,
} = {}) {
  if (!repoRecord?.realPath) {
    throw makeHttpError(400, '缺少有效的目标仓库记录。', 'INVALID_REPO');
  }
  const mergedSecrets = await resolveReqExtraSecrets({ extraSecrets, homeDir, runtimeBaseDir });
  const maskReqText = val => maskSensitiveLiterals(String(val ?? ''), { extraSecrets: mergedSecrets });

  const title = maskReqText(cleanString(payload.title, 300)).trim();
  if (!title) {
    throw makeHttpError(400, '需求标题 title 不能为空。', 'MISSING_TITLE');
  }

  const repoReal = await realpath(resolve(String(repoRecord.realPath))).catch(() => resolve(String(repoRecord.realPath)));
  const overlayReal = draftFilesOverlayDir
    ? await realpath(resolve(String(draftFilesOverlayDir))).catch(() => resolve(String(draftFilesOverlayDir)))
    : null;
  const hasGraphConfig = await existsNonSymlink(join(repoReal, 'artifact-graph.config.yaml'));
  const configStatus = hasGraphConfig ? 'ok' : 'unconfigured';
  const writeToRepoRequested = payload.writeToRepo !== false;

  const existing = await listInteractiveRequirements({
    repoRecord: { ...repoRecord, realPath: repoReal },
    catalog,
    runtimeDir,
    draftFilesOverlayDir: overlayReal,
  });
  const existingIds = existing.items.map(i => i.id);
  const reqGraphCfg = hasGraphConfig ? await readRequirementGraphConfig(repoReal) : { idPattern: null, allowedStatuses: null };
  const idPattern = reqGraphCfg.idPattern;
  const initialStatus = chooseInitialRequirementStatus(reqGraphCfg.allowedStatuses);
  const nextId = allocateNextRequirementId(existingIds, idPattern);

  const rawQuote = maskReqText(cleanString(payload.rawQuote, 2000));
  const problemContext = maskReqText(cleanString(payload.problemContext, 4000));
  const expectedOutcome = maskReqText(cleanString(payload.expectedOutcome, 4000));
  const openQuestions = normalizeOpenQuestions(payload.openQuestions).map(q => maskReqText(q));
  const demandKind = maskReqText(cleanString(payload.demandKind || 'business', 60) || 'business');
  const summary = maskReqText(buildRequirementSummary({ rawQuote, problemContext, expectedOutcome, title }));
  const today = new Date().toISOString().slice(0, 10);

  const markdown = maskReqText(renderRequirementMarkdown({
    id: nextId,
    title,
    summary,
    rawQuote,
    problemContext,
    expectedOutcome,
    openQuestions,
    demandKind,
    status: initialStatus,
    disposition: 'retained',
    date: today,
  }));

  if (!writable) {
    return {
      ok: false,
      code: 'READONLY_HANDOFF_REQUIRED',
      message: '当前控制台处于只读模式，未修改任何文件；已生成标准需求文稿供复制转交。',
      handoffMarkdown: markdown,
      proposedId: nextId,
    };
  }

  if (configStatus !== 'unconfigured' && writeToRepoRequested) {
    const writeTargetRoot = overlayReal || repoReal;
    const relPath = `artifacts/requirements/${nextId}.md`;
    await assertSafePathWithinBase(writeTargetRoot, join(writeTargetRoot, relPath));
    await mkdir(dirname(join(writeTargetRoot, relPath)), { recursive: true });
    await writeFileAtomic(writeTargetRoot, relPath, markdown);

    const overlayPortExists = overlayReal
      ? await existsNonSymlink(join(overlayReal, 'artifacts', 'portfolio-allocations.json'))
      : false;
    const repoPortExists = await existsNonSymlink(join(repoReal, 'artifacts', 'portfolio-allocations.json'));
    if (overlayPortExists || repoPortExists) {
      const portReadRoot = overlayPortExists ? overlayReal : repoReal;
      const portDoc = await readJsonSafeContained(portReadRoot, 'artifacts/portfolio-allocations.json');
      if (portDoc && typeof portDoc === 'object') {
        if (!Array.isArray(portDoc.items)) portDoc.items = [];
        const uid = `requirement:${nextId}`;
        if (!portDoc.items.some(it => it?.sourceUid === uid)) {
          const sourceDigest = `sha256:${createHash('sha256').update(markdown, 'utf8').digest('hex')}`;
          portDoc.items.push({
            sourceUid: uid,
            sourcePath: relPath,
            sourceDigest,
            title,
            disposition: 'retained',
            dispositionNote: '新采集待拆分',
            mergedInto: null,
            remainingScope: [],
            allocations: [],
          });
          await mkdir(dirname(join(writeTargetRoot, 'artifacts/portfolio-allocations.json')), { recursive: true });
          await writeFileAtomic(writeTargetRoot, 'artifacts/portfolio-allocations.json', `${JSON.stringify(portDoc, null, 2)}\n`);
        }
      }
    }

    return {
      ok: true,
      writtenToDraftOverlay: Boolean(overlayReal),
      created: {
        uid: `requirement:${nextId}`,
        id: nextId,
        title,
        summary,
        demandKind,
        disposition: 'retained',
        sourcePath: relPath,
        storageOrigin: 'repo_markdown',
      },
    };
  }

  // 未配置目录或显式要求写入仓外草稿池（对原目录零字节污染）
  const repoDigest = computePathDigest(repoReal);
  const ledger = await readRequirementsLedger(runtimeDir);
  const bucket = getOrCreateRepoBucket(ledger, repoDigest, repoRecord.id);
  const sourcePath = `runtime/requirements-ledger.json#${nextId}`;
  bucket.items.push({
    uid: `requirement:${nextId}`,
    id: nextId,
    title,
    summary,
    rawQuote: rawQuote || title,
    problemContext,
    expectedOutcome,
    openQuestions,
    demandKind,
    status: 'captured',
    disposition: 'retained',
    dispositionNote: '仓外台账新采集',
    mergedInto: null,
    remainingScope: [],
    date: today,
    sourcePath,
    createdAt: new Date().toISOString(),
  });
  await writeRequirementsLedger(runtimeDir, ledger);

  return {
    ok: true,
    writtenToDraftOverlay: false,
    created: {
      uid: `requirement:${nextId}`,
      id: nextId,
      title,
      summary,
      demandKind,
      disposition: 'retained',
      sourcePath,
      storageOrigin: 'runtime_ledger',
    },
  };
}

/**
 * 更新需求处置状态（retained/deferred/merged/abandoned/allocated）：绝不删除原文件或抹去原话，支持 v2 草稿叠加层。
 */
export async function updateRequirementDisposition({
  repoRecord,
  catalog = null,
  runtimeDir = null,
  writable = true,
  reviewStore = null,
  saveReviewStoreFn = null,
  payload = {},
  extraSecrets = [],
  homeDir = null,
  runtimeBaseDir = null,
  draftFilesOverlayDir = null,
} = {}) {
  if (!repoRecord?.realPath) {
    throw makeHttpError(400, '缺少有效的目标仓库记录。', 'INVALID_REPO');
  }
  const mergedSecrets = await resolveReqExtraSecrets({ extraSecrets, homeDir, runtimeBaseDir });
  const maskReqText = val => maskSensitiveLiterals(String(val ?? ''), { extraSecrets: mergedSecrets });

  const rawReqId = cleanString(payload.reqId ?? payload.id, 120);
  const reqId = rawReqId.replace(/^requirement:/i, '').trim();
  if (!reqId) {
    throw makeHttpError(400, '请提供有效需求编号 reqId。', 'MISSING_REQ_ID');
  }

  const disposition = cleanString(payload.disposition, 40).toLowerCase();
  if (!VALID_REQUIREMENT_DISPOSITIONS.has(disposition)) {
    throw makeHttpError(
      400,
      `无效的需求处置状态 "${payload.disposition}"；仅允许 retained、deferred、merged、abandoned 或 allocated。`,
      'INVALID_DISPOSITION',
    );
  }

  const reason = maskReqText(cleanString(payload.reason, 2000));
  if (['deferred', 'merged', 'abandoned'].includes(disposition) && !reason) {
    throw makeHttpError(400, `处置状态为 ${disposition} 时必须填写非空处置理由 reason。`, 'MISSING_REASON');
  }

  const rawMergedInto = cleanString(payload.mergedInto, 120);
  const mergedInto = rawMergedInto ? maskReqText(rawMergedInto.replace(/^requirement:/i, '').trim()) : null;
  if (disposition === 'merged') {
    if (!mergedInto) {
      throw makeHttpError(400, '处置状态为 merged 时必须指定合并去向 mergedInto。', 'MISSING_MERGED_INTO');
    }
    if (mergedInto === reqId) {
      throw makeHttpError(400, '需求条目不得合并到自身。', 'SELF_MERGE_FORBIDDEN');
    }
  }

  const remainingScope = normalizeStringList(payload.remainingScope).map(s => maskReqText(s));
  const repoReal = await realpath(resolve(String(repoRecord.realPath))).catch(() => resolve(String(repoRecord.realPath)));
  const overlayReal = draftFilesOverlayDir
    ? await realpath(resolve(String(draftFilesOverlayDir))).catch(() => resolve(String(draftFilesOverlayDir)))
    : null;
  const hasGraphConfig = await existsNonSymlink(join(repoReal, 'artifact-graph.config.yaml'));
  const configStatus = hasGraphConfig ? 'ok' : 'unconfigured';

  const existing = await listInteractiveRequirements({
    repoRecord: { ...repoRecord, realPath: repoReal },
    catalog,
    runtimeDir,
    draftFilesOverlayDir: overlayReal,
  });
  const targetItem = existing.items.find(it => it.id === reqId || it.uid === rawReqId);
  if (!targetItem) {
    throw makeHttpError(404, `未在当前仓库找到指定需求条目：${reqId}`, 'REQUIREMENT_NOT_FOUND');
  }

  const nowIso = new Date().toISOString();

  // 检查关联的仓库或草稿叠加层 Markdown 文件是否存在
  let mdRelPath = null;
  let mdSourceRoot = repoReal;
  if (targetItem.sourcePath && targetItem.sourcePath.endsWith('.md')) {
    for (const candidateRoot of [overlayReal, repoReal].filter(Boolean)) {
      try {
        const abs = await resolveContained(candidateRoot, targetItem.sourcePath);
        const st = await lstat(abs);
        if (!st.isSymbolicLink() && st.isFile()) {
          mdRelPath = targetItem.sourcePath;
          mdSourceRoot = candidateRoot;
          break;
        }
      } catch {}
    }
  }

  if (!writable) {
    let handoffMarkdown = '';
    if (mdRelPath) {
      const origRaw = await readFileContained(mdSourceRoot, mdRelPath, { encoding: 'utf8' });
      handoffMarkdown = maskReqText(updateMarkdownDispositionPreservingOriginal(origRaw, {
        disposition,
        reason,
        mergedInto: disposition === 'merged' ? mergedInto : null,
        remainingScope,
        nowIso,
      }));
    } else {
      handoffMarkdown = [
        `# ${reqId} 需求处置变更转交单`,
        '',
        `- disposition: ${disposition}`,
        ...(reason ? [`- reason: ${reason}`] : []),
        ...(disposition === 'merged' && mergedInto ? [`- merged_into: ${mergedInto}`] : []),
        ...(remainingScope.length > 0 ? [`- remaining_scope: ${remainingScope.join('、')}`] : []),
        `- updated_at: ${nowIso}`,
        '',
      ].join('\n');
    }
    return {
      ok: false,
      code: 'READONLY_HANDOFF_REQUIRED',
      message: '当前控制台处于只读模式，未修改任何文件；已生成标准需求处置文稿供复制转交。',
      handoffMarkdown,
    };
  }

  let appliedToRepo = false;
  let newSourceDigest = null;
  let storageOrigin = targetItem.storageOrigin;
  const writeTargetRoot = overlayReal || repoReal;

  if (mdRelPath && writable && configStatus !== 'unconfigured' && payload.writeToRepo !== false) {
    const origRaw = await readFileContained(mdSourceRoot, mdRelPath, { encoding: 'utf8' });
    const updatedMd = maskReqText(updateMarkdownDispositionPreservingOriginal(origRaw, {
      disposition,
      reason,
      mergedInto: disposition === 'merged' ? mergedInto : null,
      remainingScope,
      nowIso,
    }));
    await mkdir(dirname(join(writeTargetRoot, mdRelPath)), { recursive: true });
    await writeFileAtomic(writeTargetRoot, mdRelPath, updatedMd);
    newSourceDigest = `sha256:${createHash('sha256').update(updatedMd, 'utf8').digest('hex')}`;
    appliedToRepo = true;
    storageOrigin = 'repo_markdown';
  }

  const portfolioRel = 'artifacts/portfolio-allocations.json';
  const overlayPortExists = overlayReal ? await existsNonSymlink(join(overlayReal, portfolioRel)) : false;
  const repoPortExists = await existsNonSymlink(join(repoReal, portfolioRel));
  if (writable && configStatus !== 'unconfigured' && payload.writeToRepo !== false && (overlayPortExists || repoPortExists)) {
    const portDoc = await readJsonSafeContained(overlayPortExists ? overlayReal : repoReal, portfolioRel);
    if (portDoc && Array.isArray(portDoc.items)) {
      const uid = `requirement:${reqId}`;
      const match = portDoc.items.find(it => it?.sourceUid === uid || (mdRelPath && it?.sourcePath === mdRelPath));
      if (match) {
        match.disposition = disposition;
        if (reason) match.dispositionNote = reason;
        match.mergedInto = disposition === 'merged' ? mergedInto : null;
        match.remainingScope = remainingScope;
        if (newSourceDigest) match.sourceDigest = newSourceDigest;
        await mkdir(dirname(join(writeTargetRoot, portfolioRel)), { recursive: true });
        await writeFileAtomic(writeTargetRoot, portfolioRel, `${JSON.stringify(portDoc, null, 2)}\n`);
        appliedToRepo = true;
        storageOrigin = mdRelPath ? 'portfolio_and_repo' : 'portfolio';
      }
    }
  }

  // 同步写入仓外 requirements-ledger.json
  if (runtimeDir) {
    const repoDigest = computePathDigest(repoReal);
    const ledger = await readRequirementsLedger(runtimeDir);
    const bucket = getOrCreateRepoBucket(ledger, repoDigest, repoRecord.id);
    const ledgerItem = bucket.items.find(it => it?.id === reqId);
    if (ledgerItem) {
      ledgerItem.disposition = disposition;
      if (reason) ledgerItem.dispositionNote = reason;
      ledgerItem.mergedInto = disposition === 'merged' ? mergedInto : null;
      ledgerItem.remainingScope = remainingScope;
      ledgerItem.updatedAt = nowIso;
      if (!appliedToRepo) storageOrigin = 'runtime_ledger';
    }
    bucket.overrides[reqId] = {
      id: reqId,
      disposition,
      reason,
      mergedInto: disposition === 'merged' ? mergedInto : null,
      remainingScope,
      updatedAt: nowIso,
      appliedToRepo,
      storageOrigin,
    };
    await writeRequirementsLedger(runtimeDir, ledger);
  }

  if (reviewStore && repoRecord.id) {
    const mappedIntent = disposition === 'allocated' ? '' : disposition;
    applyDecisionMutation(
      reviewStore,
      {
        target: `requirement:${reqId}`,
        dispositionIntent: mappedIntent,
        note: reason || undefined,
      },
      { repoId: repoRecord.id, now: nowIso, extraSecrets: mergedSecrets },
    );
    if (typeof saveReviewStoreFn === 'function') {
      await saveReviewStoreFn(reviewStore);
    }
  }

  return {
    ok: true,
    writtenToDraftOverlay: Boolean(overlayReal && appliedToRepo),
    updated: {
      id: reqId,
      uid: `requirement:${reqId}`,
      disposition,
      reason,
      mergedInto: disposition === 'merged' ? mergedInto : null,
      remainingScope,
      storageOrigin,
    },
  };
}
