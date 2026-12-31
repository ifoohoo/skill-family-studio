// @requirement REQ-STUDIO-019
// @feature STU002
// @feature STU005
// @feature STU022
// @scenario S-027
// 需求编号分配、新建落盘与处置状态更新

import { createHash } from 'node:crypto';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { VERSION_LOCK_PATH, loadConfig, scanArtifacts, validateGraph } from 'artifact-graph';
import { readFileContained, resolveContained, writeFileAtomic } from 'skill-family-harness-node';
import { applyDecisionMutation, cleanString } from '../review-state.mjs';
import { assertSafePathWithinBase, computePathDigest, defaultVersionLockQueue } from '../runtime-store.mjs';
import { runDeterministicCausalWrite } from '../runtime-store/causal-bookkeeping.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import {
  DEFAULT_FALLBACK_STATUSES,
  VALID_REQUIREMENT_DISPOSITIONS,
  allocateNextRequirementId,
  chooseInitialRequirementStatus,
  existsNonSymlink,
  makeHttpError,
  normalizeOpenQuestions,
  normalizeStringList,
  readJsonSafeContained,
  readRequirementGraphConfig,
  resolveReqExtraSecrets,
} from './shared.mjs';
import {
  buildRequirementSummary,
  renderRequirementMarkdown,
  updateMarkdownDispositionPreservingOriginal,
  updateMarkdownStatusPreservingOriginal,
} from './markdown-codec.mjs';
import {
  getOrCreateRepoBucket,
  readRequirementsLedger,
  writeRequirementsLedger,
} from './ledger.mjs';
import { listInteractiveRequirements } from './query.mjs';
import { syncFoundationRelockForExplicitFiles } from './foundation-relock.mjs';
import { clearResolvedVersionLockWarningsForRoot } from '../execution-txn-manager/transaction.mjs';

export { allocateNextRequirementId, syncFoundationRelockForExplicitFiles };

export function validateRequirementStatusInput(rawStatus, allowedStatuses) {
  const clean = cleanString(rawStatus, 60);
  if (!clean) return null;
  const pool = Array.isArray(allowedStatuses) && allowedStatuses.length > 0
    ? allowedStatuses
    : DEFAULT_FALLBACK_STATUSES;
  if (!pool.includes(clean)) {
    throw makeHttpError(
      400,
      `无效的需求生命周期状态 "${clean}"；当前仓库允许的状态为：${pool.join('、')}。`,
      'INVALID_STATUS',
    );
  }
  return clean;
}

function validateCustomRequirementId(rawCustomId, existingIds, idPattern) {
  const clean = cleanString(rawCustomId, 120).replace(/^requirement:/i, '').trim();
  if (!clean) return null;
  if (!/^[A-Za-z0-9._-]+$/.test(clean) || clean.includes('..')) {
    throw makeHttpError(400, `非法需求编号 "${clean}"：只能包含字母、数字、点、短横线或下划线。`, 'INVALID_REQUIREMENT_ID');
  }
  if (existingIds.includes(clean)) {
    throw makeHttpError(409, `需求编号 ${clean} 已存在，请换一个编号或留空由系统自动分配。`, 'DUPLICATE_REQUIREMENT_ID');
  }
  if (typeof idPattern === 'string' && idPattern.trim()) {
    let matched = true;
    try {
      matched = new RegExp(idPattern.trim()).test(clean);
    } catch {}
    if (!matched) {
      throw makeHttpError(
        400,
        `需求编号 "${clean}" 不符合当前仓库规则（期望正则：${idPattern}）。`,
        'INVALID_REQUIREMENT_ID',
      );
    }
  }
  return clean;
}

export async function refreshRepoVersionLockIfPresent(
  writeTargetRoot,
  {
    writtenRelPaths = [],
    onRelockWarning = null,
    onValidationErrors = null,
    validateGraphBeforeRefresh = false,
    extraSecrets = [],
    homeDir = null,
    runtimeBaseDir = null,
    repoId = null,
    skipCausalBookkeeping = false,
  } = {},
) {
  if (!writeTargetRoot) return false;
  return await runDeterministicCausalWrite(
    {
      repoReal: writeTargetRoot,
      repoId,
      homeDir,
      runtimeBaseDir,
      action: 'version_lock_refresh',
      owner: 'requirements:version_lock_refresh',
      onlyIfChanged: true,
      skipCausalBookkeeping,
    },
    async () => {
      const rawRoot = String(writeTargetRoot);
      const resolvedRoot = resolve(rawRoot);
      const sanitizeText = (value) => {
        let text = String(value ?? '');
        for (const base of [...new Set([rawRoot, resolvedRoot])].filter(Boolean).sort((a, b) => b.length - a.length)) {
          text = text.split(base).join('.');
        }
        text = maskSensitiveLiterals(text, { extraSecrets });
        return text.replace(/\u00b7/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 320);
      };
      const normalizeIssuePath = (rawPath) => {
        const raw = String(rawPath ?? '').trim().replace(/\\/g, '/');
        if (!raw) return '';
        const isAbs = raw.startsWith('/') || /^[A-Za-z]:\//.test(raw);
        const relToRoot = relative(resolvedRoot, isAbs ? resolve(raw) : resolve(resolvedRoot, raw)).replace(/\\/g, '/');
        const rel = (relToRoot && relToRoot !== '..' && !relToRoot.startsWith('../')) ? relToRoot : raw;
        return sanitizeText(rel.replace(/^\.\//, ''));
      };
      const warnings = [];
      const hasLock = await existsNonSymlink(join(writeTargetRoot, VERSION_LOCK_PATH));
      let lockRefreshed = false;
      let validationBlocked = false;
      if (hasLock) {
        if (validateGraphBeforeRefresh === true && await existsNonSymlink(join(writeTargetRoot, 'artifact-graph.config.yaml'))) {
          try {
            const schema = await loadConfig(writeTargetRoot);
            const graph = await scanArtifacts(writeTargetRoot, schema);
            const issues = validateGraph(graph, schema) || [];
            const errorIssues = issues.filter((i) => (i?.severity || 'error') === 'error');
            if (errorIssues.length > 0) {
              validationBlocked = true;
              const capped = errorIssues.slice(0, 20).map((i) => ({
                code: String(i?.code || 'GRAPH_VALIDATION_ERROR'),
                path: normalizeIssuePath(i?.path || i?.file || ''),
                line: Number.isFinite(Number(i?.line)) ? Number(i.line) : null,
                message: sanitizeText(i?.message || i?.msg || ''),
              }));
              onValidationErrors?.(capped, errorIssues.length);
              warnings.push(`制品图谱校验发现 ${errorIssues.length} 项错误，已跳过版本锁刷新以避免污染锁文件。`);
            }
          } catch (err) {
            validationBlocked = true;
            const cleanErr = sanitizeText(err?.message || err || '图谱配置或扫描失败');
            onValidationErrors?.([{
              code: 'GRAPH_CONFIG_OR_SCAN_ERROR',
              path: 'artifact-graph.config.yaml',
              line: 1,
              message: cleanErr,
            }], 1);
            warnings.push(`制品图谱配置或扫描失败，已跳过版本锁刷新：${cleanErr}`);
          }
        }
        if (!validationBlocked) {
          try {
            await defaultVersionLockQueue.refreshVersionLock(writeTargetRoot, { all: true });
            lockRefreshed = true;
            await clearResolvedVersionLockWarningsForRoot({
              rootReal: writeTargetRoot,
              homeDir,
              runtimeBaseDir,
            }).catch(() => null);
          } catch (err) {
            lockRefreshed = false;
            const cleanErr = sanitizeText(err?.message || err || '版本锁刷新失败');
            onValidationErrors?.([{
              code: 'VERSION_LOCK_REFRESH_FAILED',
              path: VERSION_LOCK_PATH,
              line: null,
              message: cleanErr,
            }], 1);
            warnings.push(`版本锁刷新失败：${cleanErr}`);
          }
        }
      }
      const candidatePaths = [...new Set([
        ...(Array.isArray(writtenRelPaths) ? writtenRelPaths : []),
        VERSION_LOCK_PATH,
        'artifacts/portfolio-allocations.json',
      ].map(p => String(p || '').trim().replace(/\\/g, '/').replace(/^\.\//, ''))
        .filter(p => p && !p.startsWith('/') && !p.includes('..')))];
      const existingRelPaths = [];
      for (const rel of candidatePaths) {
        if (await existsNonSymlink(join(writeTargetRoot, rel))) {
          existingRelPaths.push(rel);
        }
      }
      if (existingRelPaths.length > 0) {
        try {
          const relockRes = await syncFoundationRelockForExplicitFiles(writeTargetRoot, existingRelPaths);
          if (relockRes?.warning) warnings.push(sanitizeText(relockRes.warning));
        } catch (err) {
          warnings.push(sanitizeText(`Foundation 文件登记自动同步失败：${err?.message || '请手动运行 relock'}。`));
        }
      }
      if (warnings.length > 0 && typeof onRelockWarning === 'function') {
        onRelockWarning(warnings.join('；'));
      }
      return Boolean(hasLock && lockRefreshed);
    },
  );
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
  const requestedStatus = validateRequirementStatusInput(payload.status, reqGraphCfg.allowedStatuses);
  const initialStatus = requestedStatus || chooseInitialRequirementStatus(reqGraphCfg.allowedStatuses);
  const customId = validateCustomRequirementId(payload.customId ?? payload.id, existingIds, idPattern);
  const nextId = customId || allocateNextRequirementId(existingIds, idPattern);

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

    let relockWarning = null;
    if (!overlayReal) {
      await refreshRepoVersionLockIfPresent(writeTargetRoot, {
        writtenRelPaths: [relPath],
        homeDir,
        runtimeBaseDir,
        repoId: repoRecord.id || null,
        onRelockWarning: warning => {
          relockWarning = warning;
        },
      });
    }

    return {
      ok: true,
      writtenToDraftOverlay: Boolean(overlayReal),
      ...(relockWarning ? { relockWarning } : {}),
      created: {
        uid: `requirement:${nextId}`,
        id: nextId,
        title,
        summary,
        demandKind,
        status: initialStatus,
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
    status: initialStatus,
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
      status: initialStatus,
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
  const reqGraphCfg = hasGraphConfig ? await readRequirementGraphConfig(repoReal) : { idPattern: null, allowedStatuses: null };
  const nextLifecycleStatus = payload.status !== undefined && payload.status !== null && String(payload.status).trim() !== ''
    ? validateRequirementStatusInput(payload.status, reqGraphCfg.allowedStatuses)
    : null;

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
    let updatedMd = updateMarkdownDispositionPreservingOriginal(origRaw, {
      disposition,
      reason,
      mergedInto: disposition === 'merged' ? mergedInto : null,
      remainingScope,
      nowIso,
    });
    if (nextLifecycleStatus) {
      updatedMd = updateMarkdownStatusPreservingOriginal(updatedMd, { status: nextLifecycleStatus });
    }
    updatedMd = maskReqText(updatedMd);
    await mkdir(dirname(join(writeTargetRoot, mdRelPath)), { recursive: true });
    await writeFileAtomic(writeTargetRoot, mdRelPath, updatedMd);
    newSourceDigest = `sha256:${createHash('sha256').update(updatedMd, 'utf8').digest('hex')}`;
    appliedToRepo = true;
    storageOrigin = 'repo_markdown';
    if (!overlayReal) {
      await refreshRepoVersionLockIfPresent(writeTargetRoot, {
        homeDir,
        runtimeBaseDir,
        repoId: repoRecord.id || null,
      });
    }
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
      if (nextLifecycleStatus) ledgerItem.status = nextLifecycleStatus;
      if (reason) ledgerItem.dispositionNote = reason;
      ledgerItem.mergedInto = disposition === 'merged' ? mergedInto : null;
      ledgerItem.remainingScope = remainingScope;
      ledgerItem.updatedAt = nowIso;
      if (!appliedToRepo) storageOrigin = 'runtime_ledger';
    }
    bucket.overrides[reqId] = {
      id: reqId,
      disposition,
      ...(nextLifecycleStatus ? { status: nextLifecycleStatus } : {}),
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
      ...(nextLifecycleStatus ? { status: nextLifecycleStatus } : { status: targetItem.status }),
      reason,
      mergedInto: disposition === 'merged' ? mergedInto : null,
      remainingScope,
      storageOrigin,
    },
  };
}

/**
 * 原地流转需求生命周期 status（例如 planned -> active），仅改写 frontmatter status 与台账，不篡改原正文。
 */
export async function updateRequirementStatus({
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

  const rawReqId = cleanString(payload.reqId ?? payload.id, 120);
  const reqId = rawReqId.replace(/^requirement:/i, '').trim();
  if (!reqId) {
    throw makeHttpError(400, '请提供有效需求编号 reqId。', 'MISSING_REQ_ID');
  }

  const repoReal = await realpath(resolve(String(repoRecord.realPath))).catch(() => resolve(String(repoRecord.realPath)));
  const overlayReal = draftFilesOverlayDir
    ? await realpath(resolve(String(draftFilesOverlayDir))).catch(() => resolve(String(draftFilesOverlayDir)))
    : null;
  const hasGraphConfig = await existsNonSymlink(join(repoReal, 'artifact-graph.config.yaml'));
  const configStatus = hasGraphConfig ? 'ok' : 'unconfigured';
  const reqGraphCfg = hasGraphConfig ? await readRequirementGraphConfig(repoReal) : { idPattern: null, allowedStatuses: null };
  const nextStatus = validateRequirementStatusInput(payload.status, reqGraphCfg.allowedStatuses);
  if (!nextStatus) {
    throw makeHttpError(400, '请提供有效需求生命周期状态 status。', 'MISSING_STATUS');
  }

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
      handoffMarkdown = maskReqText(updateMarkdownStatusPreservingOriginal(origRaw, { status: nextStatus }));
    } else {
      handoffMarkdown = `# ${reqId} 状态流转转交单\n\n- status: ${nextStatus}\n`;
    }
    return {
      ok: false,
      code: 'READONLY_HANDOFF_REQUIRED',
      message: '当前控制台处于只读模式，未修改任何文件；已生成状态变更转交文稿。',
      handoffMarkdown,
    };
  }

  let appliedToRepo = false;
  let storageOrigin = targetItem.storageOrigin;
  const writeTargetRoot = overlayReal || repoReal;
  if (mdRelPath && configStatus !== 'unconfigured' && payload.writeToRepo !== false) {
    const origRaw = await readFileContained(mdSourceRoot, mdRelPath, { encoding: 'utf8' });
    const updatedMd = maskReqText(updateMarkdownStatusPreservingOriginal(origRaw, { status: nextStatus }));
    await mkdir(dirname(join(writeTargetRoot, mdRelPath)), { recursive: true });
    await writeFileAtomic(writeTargetRoot, mdRelPath, updatedMd);
    appliedToRepo = true;
    storageOrigin = 'repo_markdown';
    if (!overlayReal) {
      await refreshRepoVersionLockIfPresent(writeTargetRoot, {
        homeDir,
        runtimeBaseDir,
        repoId: repoRecord.id || null,
      });
    }
  }

  const nowIso = new Date().toISOString();
  if (runtimeDir) {
    const repoDigest = computePathDigest(repoReal);
    const ledger = await readRequirementsLedger(runtimeDir);
    const bucket = getOrCreateRepoBucket(ledger, repoDigest, repoRecord.id);
    const ledgerItem = bucket.items.find(it => it?.id === reqId);
    if (ledgerItem) {
      ledgerItem.status = nextStatus;
      ledgerItem.updatedAt = nowIso;
      if (!appliedToRepo) storageOrigin = 'runtime_ledger';
    }
    bucket.overrides[reqId] = {
      ...(bucket.overrides[reqId] && typeof bucket.overrides[reqId] === 'object' ? bucket.overrides[reqId] : { id: reqId }),
      status: nextStatus,
      updatedAt: nowIso,
      appliedToRepo,
      storageOrigin,
    };
    await writeRequirementsLedger(runtimeDir, ledger);
  }

  return {
    ok: true,
    writtenToDraftOverlay: Boolean(overlayReal && appliedToRepo),
    updated: {
      id: reqId,
      uid: `requirement:${reqId}`,
      status: nextStatus,
      storageOrigin,
      sourcePath: targetItem.sourcePath,
    },
  };
}
