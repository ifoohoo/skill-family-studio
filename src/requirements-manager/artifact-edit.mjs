// @requirement REQ-STUDIO-026
// @feature STU027
// @scenario S-032
// 阶段②受控需求原位编辑（正文/摘要/状态/关系）与下游制品通用读写修订（支持所有受管类型并自动刷新版本锁）

import { createHash } from 'node:crypto';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { matchesConfiguredArtifactPath, scanArtifacts, validateGraph } from 'artifact-graph';
import { readFileContained, resolveContained, writeFileAtomic } from 'skill-family-harness-node';
import { cleanInlinePlain, stripYamlFrontmatter } from '../markdown-render.mjs';
import { cleanString } from '../review-state.mjs';
import { assertSafePathWithinBase, computePathDigest } from '../runtime-store.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import { loadSchemaSafe, scanRepoGraphSafe } from './downstream-preview.mjs';
import { isStandaloneContextMetaType, pickStatusesForType } from './downstream-render.mjs';
import {
  buildSymmetricReversePatches,
  findDanglingFrontmatterReferences,
  supplementGraphFrontmatterEdges,
} from './symmetric-links.mjs';
import { getOrCreateRepoBucket, readRequirementsLedger, writeRequirementsLedger } from './ledger.mjs';
import {
  buildRequirementSummary,
  updateMarkdownFrontmatterFields,
} from './markdown-codec.mjs';
import { refreshRepoVersionLockIfPresent, validateRequirementStatusInput } from './mutations.mjs';
import { listInteractiveRequirements } from './query.mjs';
import {
  DEFAULT_FALLBACK_STATUSES,
  VALID_REQUIREMENT_DISPOSITIONS,
  existsNonSymlink,
  makeHttpError,
  normalizeOpenQuestions,
  normalizeStringList,
  parseFrontmatterSafe,
  readJsonSafeContained,
  readRequirementGraphConfig,
  resolveReqExtraSecrets,
} from './shared.mjs';

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function upsertMarkdownSection(bodyText, headingMatchers, newHeading, nextContent, { quoteLines = false } = {}) {
  const normalized = String(bodyText ?? '').replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const sectionStarts = [];
  for (let i = 0; i < lines.length; i += 1) {
    const hm = /^(#{2,3})\s+(.+?)(?:\s*\{#[^}]+\})?\s*$/.exec(lines[i].trim());
    if (hm) {
      sectionStarts.push({ lineIdx: i, level: hm[1].length, heading: hm[2].trim(), rawLine: lines[i] });
    }
  }

  const formattedBody = quoteLines
    ? String(nextContent || '').split('\n').map(l => (l.trim() ? `> ${l.replace(/^>\s?/, '')}` : '>')).join('\n')
    : String(nextContent || '').trim();

  for (let sIdx = 0; sIdx < sectionStarts.length; sIdx += 1) {
    const sec = sectionStarts[sIdx];
    if (!headingMatchers.some(re => re.test(sec.heading))) continue;
    let endIdx = lines.length;
    for (let j = sIdx + 1; j < sectionStarts.length; j += 1) {
      if (sectionStarts[j].level <= sec.level) {
        endIdx = sectionStarts[j].lineIdx;
        break;
      }
    }
    const replacement = [sec.rawLine, '', formattedBody, ''];
    const nextLines = [...lines.slice(0, sec.lineIdx), ...replacement, ...lines.slice(endIdx)];
    return nextLines.join('\n').replace(/\n{3,}/g, '\n\n');
  }

  const insertBeforeIdx = sectionStarts.find(s => /处置|记录|历史/i.test(s.heading))?.lineIdx ?? lines.length;
  const block = [`## ${newHeading}`, '', formattedBody, ''];
  const nextLines = [...lines.slice(0, insertBeforeIdx), ...block, ...lines.slice(insertBeforeIdx)];
  return nextLines.join('\n').replace(/\n{3,}/g, '\n\n');
}

function updateRequirementMarkdownContent(origMd, {
  reqId,
  title,
  summary,
  status,
  disposition,
  demandKind,
  rawQuote,
  problemContext,
  expectedOutcome,
  openQuestions,
  relations,
  allowedRelationFields = [],
}) {
  const normalized = String(origMd ?? '').replace(/\r\n/g, '\n');
  const { body: origBody } = stripYamlFrontmatter(normalized);
  let nextBody = origBody;

  if (title !== undefined) {
    const cleanH1 = `# ${reqId}：${title}`;
    if (/^#\s+[^\n]+/m.test(nextBody)) {
      nextBody = nextBody.replace(/^#\s+[^\n]+/m, cleanH1);
    } else {
      nextBody = `${cleanH1}\n\n${nextBody.replace(/^\n+/, '')}`;
    }
  }

  if (rawQuote !== undefined) {
    nextBody = upsertMarkdownSection(
      nextBody,
      [/用户原话/, /原始诉求/, /^原话/],
      '一、原始诉求（用户原话）',
      rawQuote || title || '待补充',
      { quoteLines: true },
    );
  }
  if (problemContext !== undefined) {
    nextBody = upsertMarkdownSection(
      nextBody,
      [/问题处境/, /核心痛点/, /真实痛点/, /核心问题/, /背景/, /处境/],
      '二、核心问题与处境',
      problemContext || '待补充',
    );
  }
  if (expectedOutcome !== undefined) {
    nextBody = upsertMarkdownSection(
      nextBody,
      [/期望结果/, /期望目标/, /目标能力/, /目标产品能力/, /成功标准/, /验收/, /^目标/],
      '三、期望目标与验收口径',
      expectedOutcome || '待补充',
    );
  }
  if (openQuestions !== undefined) {
    const oqList = normalizeOpenQuestions(openQuestions);
    const oqText = oqList.length > 0
      ? oqList.map(q => `- [ ] ${String(q).replace(/^(?:-\s+)?\[[ xX]?\]\s*/, '').trim()}`).join('\n')
      : '- 暂无';
    nextBody = upsertMarkdownSection(
      nextBody,
      [/待确认项/, /未定项/, /待澄清/, /开放问题/],
      '四、待确认与开放问题',
      oqText,
    );
  }

  const { frontmatterRaw } = stripYamlFrontmatter(normalized);
  let fmBlock = frontmatterRaw ? `---\n${frontmatterRaw}\n---\n` : '';
  const combinedRaw = `${fmBlock}${nextBody.replace(/^\n+/, '\n')}`;

  const setFields = {};
  if (title !== undefined) setFields.title = title;
  if (summary !== undefined) setFields.summary = summary;
  if (status !== undefined) setFields.status = status;
  if (disposition !== undefined) setFields.disposition = disposition;
  if (demandKind !== undefined) setFields.demand_kind = demandKind;

  if (relations && typeof relations === 'object') {
    for (const [key, rawVals] of Object.entries(relations)) {
      if (allowedRelationFields.length > 0 && !allowedRelationFields.includes(key)) continue;
      if (/[\u4e00-\u9fff]/.test(key)) continue;
      const vals = normalizeStringList(rawVals);
      setFields[key] = vals.length > 0 ? vals : undefined;
    }
  }

  return updateMarkdownFrontmatterFields(combinedRaw, { setFields });
}

async function resolveMdSourceLocation(relPath, repoReal, overlayReal) {
  if (!relPath || !relPath.endsWith('.md')) return null;
  for (const candidateRoot of [overlayReal, repoReal].filter(Boolean)) {
    try {
      const abs = await resolveContained(candidateRoot, relPath);
      const st = await lstat(abs);
      if (!st.isSymbolicLink() && st.isFile()) {
        return { relPath, sourceRoot: candidateRoot, absPath: abs };
      }
    } catch {}
  }
  return null;
}

/**
 * 原位修订需求正文、摘要（保留 <= / >= 等运算符）、状态、处置及关联字段，并刷新版本锁。
 */
export async function updateRequirementRecord({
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
  const schema = hasGraphConfig ? await loadSchemaSafe(repoReal).catch(() => null) : null;
  const reqGraphCfg = hasGraphConfig ? await readRequirementGraphConfig(repoReal) : { idPattern: null, allowedStatuses: null };
  const allowedRelFields = Array.isArray(schema?.relationFields?.requirement) ? schema.relationFields.requirement : [];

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

  const nextTitle = payload.title !== undefined ? maskReqText(cleanString(payload.title, 200)) : undefined;
  if (nextTitle !== undefined && !nextTitle.trim()) {
    throw makeHttpError(400, '需求标题不能为空。', 'MISSING_TITLE');
  }
  const nextStatus = payload.status !== undefined
    ? validateRequirementStatusInput(payload.status, reqGraphCfg.allowedStatuses)
    : undefined;
  const nextDisposition = payload.disposition !== undefined
    ? cleanString(payload.disposition, 40)
    : undefined;
  if (nextDisposition !== undefined && !VALID_REQUIREMENT_DISPOSITIONS.has(nextDisposition)) {
    throw makeHttpError(400, `非法需求处置值：${nextDisposition}`, 'INVALID_DISPOSITION');
  }
  const rawDemandKind = payload.demandKind !== undefined ? cleanString(payload.demandKind, 40) : undefined;
  const nextDemandKind = rawDemandKind !== undefined
    ? (['business', 'engineering', 'tech_debt'].includes(rawDemandKind) ? rawDemandKind : 'business')
    : undefined;

  const nextRawQuote = payload.rawQuote !== undefined ? maskReqText(cleanString(payload.rawQuote, 2500)) : undefined;
  const nextProblemContext = payload.problemContext !== undefined ? maskReqText(cleanString(payload.problemContext, 2500)) : undefined;
  const nextExpectedOutcome = payload.expectedOutcome !== undefined ? maskReqText(cleanString(payload.expectedOutcome, 2500)) : undefined;
  const nextOpenQuestions = payload.openQuestions !== undefined
    ? normalizeOpenQuestions(payload.openQuestions).map(maskReqText)
    : undefined;

  let nextSummary;
  if (payload.rebuildSummary === true) {
    nextSummary = maskReqText(buildRequirementSummary({
      rawQuote: nextRawQuote ?? targetItem.rawQuote,
      problemContext: nextProblemContext ?? targetItem.problemContext,
      expectedOutcome: nextExpectedOutcome ?? targetItem.expectedOutcome,
      title: nextTitle ?? targetItem.title,
    }));
  } else if (payload.summary !== undefined) {
    nextSummary = maskReqText(cleanInlinePlain(cleanString(payload.summary, 400)));
  } else if (nextExpectedOutcome !== undefined || nextProblemContext !== undefined || nextRawQuote !== undefined) {
    nextSummary = maskReqText(buildRequirementSummary({
      rawQuote: nextRawQuote ?? targetItem.rawQuote,
      problemContext: nextProblemContext ?? targetItem.problemContext,
      expectedOutcome: nextExpectedOutcome ?? targetItem.expectedOutcome,
      title: nextTitle ?? targetItem.title,
    }));
  }

  const mdLoc = await resolveMdSourceLocation(targetItem.sourcePath, repoReal, overlayReal);
  let handoffMarkdown = '';
  let reqReversePatches = [];
  if (mdLoc) {
    const origRaw = await readFileContained(mdLoc.sourceRoot, mdLoc.relPath, { encoding: 'utf8' });
    const { frontmatter: origFm } = parseFrontmatterSafe(origRaw.replace(/\r\n/g, '\n'));
    handoffMarkdown = maskReqText(updateRequirementMarkdownContent(origRaw, {
      reqId,
      title: nextTitle,
      summary: nextSummary,
      status: nextStatus,
      disposition: nextDisposition,
      demandKind: nextDemandKind,
      rawQuote: nextRawQuote,
      problemContext: nextProblemContext,
      expectedOutcome: nextExpectedOutcome,
      openQuestions: nextOpenQuestions,
      relations: payload.relations,
      allowedRelationFields: allowedRelFields,
    }));
    if (schema && payload.relations && typeof payload.relations === 'object' && !Array.isArray(payload.relations)) {
      try {
        const { graph, contents } = await scanRepoGraphSafe(repoReal, schema, overlayReal);
        const prevRels = {};
        for (const rf of allowedRelFields) {
          prevRels[rf] = normalizeStringList(origFm[rf]);
        }
        const nextRels = {};
        for (const [k, rawVals] of Object.entries(payload.relations)) {
          if (allowedRelFields.length > 0 && !allowedRelFields.includes(k)) continue;
          if (/[\u4e00-\u9fff]/.test(k)) continue;
          nextRels[k] = normalizeStringList(rawVals);
        }
        reqReversePatches = buildSymmetricReversePatches({
          current: { uid: `requirement:${reqId}`, id: reqId, type: 'requirement', path: mdLoc.relPath },
          prevRelations: prevRels,
          nextRelations: nextRels,
          schema,
          graph,
          contents,
          maskText: maskReqText,
        });
      } catch {}
    }
  }

  if (!writable) {
    return {
      ok: false,
      code: 'READONLY_HANDOFF_REQUIRED',
      message: '当前控制台处于只读模式，未修改任何文件；已生成需求修订转交文稿。',
      handoffMarkdown,
      updatedLinksCount: reqReversePatches.length,
    };
  }

  const writeTargetRoot = overlayReal || repoReal;
  let appliedToRepo = false;
  let newSourceDigest = null;
  if (mdLoc && handoffMarkdown) {
    await assertSafePathWithinBase(writeTargetRoot, join(writeTargetRoot, mdLoc.relPath));
    await mkdir(dirname(join(writeTargetRoot, mdLoc.relPath)), { recursive: true });
    await writeFileAtomic(writeTargetRoot, mdLoc.relPath, handoffMarkdown);
    for (const patch of reqReversePatches) {
      await assertSafePathWithinBase(writeTargetRoot, join(writeTargetRoot, patch.path));
      await mkdir(dirname(join(writeTargetRoot, patch.path)), { recursive: true });
      await writeFileAtomic(writeTargetRoot, patch.path, patch.markdown);
    }
    newSourceDigest = `sha256:${createHash('sha256').update(handoffMarkdown, 'utf8').digest('hex')}`;
    appliedToRepo = true;
    if (!overlayReal) {
      await refreshRepoVersionLockIfPresent(writeTargetRoot);
    }
  }

  const portRel = 'artifacts/portfolio-allocations.json';
  const overlayPortExists = overlayReal ? await existsNonSymlink(join(overlayReal, portRel)) : false;
  const repoPortExists = await existsNonSymlink(join(repoReal, portRel));
  if (overlayPortExists || repoPortExists) {
    const portDoc = await readJsonSafeContained(overlayPortExists ? overlayReal : repoReal, portRel);
    if (portDoc && Array.isArray(portDoc.items)) {
      const match = portDoc.items.find(it => it?.sourceUid === `requirement:${reqId}` || (mdLoc && it?.sourcePath === mdLoc.relPath));
      if (match) {
        if (nextTitle !== undefined) match.title = nextTitle;
        if (nextSummary !== undefined) match.summary = nextSummary;
        if (nextDisposition !== undefined) match.disposition = nextDisposition;
        if (newSourceDigest) match.sourceDigest = newSourceDigest;
        await mkdir(dirname(join(writeTargetRoot, portRel)), { recursive: true });
        await writeFileAtomic(writeTargetRoot, portRel, `${JSON.stringify(portDoc, null, 2)}\n`);
        appliedToRepo = true;
      }
    }
  }

  const nowIso = new Date().toISOString();
  if (runtimeDir) {
    const repoDigest = computePathDigest(repoReal);
    const ledger = await readRequirementsLedger(runtimeDir);
    const bucket = getOrCreateRepoBucket(ledger, repoDigest, repoRecord.id);
    const lItem = bucket.items.find(it => it?.id === reqId);
    if (lItem) {
      if (nextTitle !== undefined) lItem.title = nextTitle;
      if (nextSummary !== undefined) lItem.summary = nextSummary;
      if (nextStatus !== undefined) lItem.status = nextStatus;
      if (nextDisposition !== undefined) lItem.disposition = nextDisposition;
      lItem.updatedAt = nowIso;
    }
    bucket.overrides[reqId] = {
      ...(bucket.overrides[reqId] && typeof bucket.overrides[reqId] === 'object' ? bucket.overrides[reqId] : { id: reqId }),
      ...(nextStatus !== undefined ? { status: nextStatus } : {}),
      ...(nextDisposition !== undefined ? { disposition: nextDisposition } : {}),
      updatedAt: nowIso,
      appliedToRepo,
    };
    await writeRequirementsLedger(runtimeDir, ledger);
  }

  return {
    ok: true,
    writtenToDraftOverlay: Boolean(overlayReal && appliedToRepo),
    appliedToRepo,
    updated: {
      id: reqId,
      uid: `requirement:${reqId}`,
      title: nextTitle ?? targetItem.title,
      summary: nextSummary ?? targetItem.summary,
      status: nextStatus ?? targetItem.status,
      disposition: nextDisposition ?? targetItem.disposition,
      sourcePath: targetItem.sourcePath,
    },
  };
}

function extractBodyRelationLines(body, relationFields = []) {
  const out = {};
  const lines = String(body || '').split(/\r?\n/);
  for (const field of relationFields) {
    if (!/[\u4e00-\u9fff]/.test(field)) continue;
    const re = new RegExp(`^\\*\\*${escapeRegExp(field)}\\*\\*[：:]\\s*(.+)$`, 'i');
    for (const ln of lines) {
      const m = re.exec(ln.trim());
      if (m) {
        out[field] = normalizeStringList(m[1]);
        break;
      }
    }
  }
  return out;
}

function inferTypeFromConfiguredPath(relPath, schema) {
  for (const [tKey, tc] of Object.entries(schema?.types || {})) {
    if (matchesConfiguredArtifactPath(relPath, { types: { [tKey]: tc } })) {
      return tKey;
    }
  }
  return '';
}

/**
 * 读取仓库中任意受管制品的完整可编辑字段与 Markdown 正文。
 */
export async function readRepoArtifactEditable({
  repoRecord,
  draftFilesOverlayDir = null,
  target = '',
  path = '',
  knownNodes = null,
  includeMeta = true,
} = {}) {
  if (!repoRecord?.realPath) {
    throw makeHttpError(400, '缺少有效的目标仓库记录。', 'INVALID_REPO');
  }
  const repoReal = await realpath(resolve(String(repoRecord.realPath))).catch(() => resolve(String(repoRecord.realPath)));
  const overlayReal = draftFilesOverlayDir
    ? await realpath(resolve(String(draftFilesOverlayDir))).catch(() => null)
    : null;
  const schema = await loadSchemaSafe(repoReal);
  if (!schema) {
    throw makeHttpError(400, '当前仓库未配置 artifact-graph.config.yaml。', 'REPO_UNCONFIGURED');
  }

  const needle = cleanString(target || path, 300).trim();
  const bareNeedle = needle.replace(/^[a-z_]+:/i, '').trim();
  if (!needle) {
    throw makeHttpError(400, '请提供目标制品标识 target 或 path。', 'MISSING_ARTIFACT_TARGET');
  }

  const cachedList = Array.isArray(knownNodes) ? knownNodes : [];
  const matchFromList = list => list.find(n => (
    n.uid === needle
    || n.code === needle
    || n.code === bareNeedle
    || n.path === needle
    || n.path === bareNeedle
  ));

  let node = matchFromList(cachedList) || null;
  const explicitPath = cleanString(path, 300).trim();
  let relPath = (explicitPath && matchesConfiguredArtifactPath(explicitPath, schema) ? explicitPath : '')
    || node?.path
    || (needle.endsWith('.md') && matchesConfiguredArtifactPath(needle, schema) ? needle : '');

  let scannedNodes = cachedList;
  if (!relPath || (includeMeta && cachedList.length === 0)) {
    const { graph } = await scanRepoGraphSafe(repoReal, schema, overlayReal);
    scannedNodes = graph.nodes || [];
    if (!node) node = matchFromList(scannedNodes) || null;
    if (!relPath) {
      relPath = node?.path || (needle.endsWith('.md') ? needle : '');
    }
  }
  if (!relPath || !matchesConfiguredArtifactPath(relPath, schema)) {
    throw makeHttpError(404, `未在受管制品目录找到目标制品：${needle}`, 'ARTIFACT_NOT_FOUND');
  }

  const mdLoc = await resolveMdSourceLocation(relPath, repoReal, overlayReal);
  if (!mdLoc) {
    throw makeHttpError(404, `未找到可读的 Markdown 文件：${relPath}`, 'ARTIFACT_FILE_NOT_FOUND');
  }

  const rawMd = await readFileContained(mdLoc.sourceRoot, mdLoc.relPath, { encoding: 'utf8' });
  const { frontmatter: fm, body } = parseFrontmatterSafe(rawMd.replace(/\r\n/g, '\n'));
  const h1Match = /^#\s+([^\n]+)$/m.exec(body || '');
  const h1TitleFallback = h1Match ? cleanString(h1Match[1], 300).trim() : '';
  const type = node?.type || cleanString(fm.type, 60) || inferTypeFromConfiguredPath(mdLoc.relPath, schema) || 'feature';
  const tc = schema.types?.[type] || {};
  const rawRelationFields = Array.isArray(schema.relationFields?.[type]) ? schema.relationFields[type] : [];
  const E2E_NON_FLAT_REL_FIELDS = new Set(['test_batch', 'scope', 'ac_coverage', '覆盖场景', '覆盖功能']);
  const relationFields = rawRelationFields.filter(f => {
    if (type === 'e2e_test' && E2E_NON_FLAT_REL_FIELDS.has(f)) return false;
    const origVal = fm[f];
    if (origVal && typeof origVal === 'object' && !Array.isArray(origVal)) return false;
    return true;
  });

  const relations = {};
  for (const f of relationFields) {
    if (!/[\u4e00-\u9fff]/.test(f)) {
      relations[f] = normalizeStringList(fm[f]);
    }
  }
  const bodyRelations = extractBodyRelationLines(body, relationFields);
  for (const [k, vals] of Object.entries(bodyRelations)) {
    relations[k] = vals;
  }

  const existingArtifactsByType = {};
  if (includeMeta) {
    for (const n of scannedNodes) {
      if (!existingArtifactsByType[n.type]) existingArtifactsByType[n.type] = [];
      existingArtifactsByType[n.type].push({
        uid: n.uid,
        id: n.code,
        type: n.type,
        title: String(n.title || n.code),
        status: n.status || null,
        path: n.path || '',
      });
    }
  }

  return {
    ok: true,
    id: node?.code || cleanString(fm.id, 120) || bareNeedle,
    uid: node?.uid || `${type}:${cleanString(fm.id, 120) || bareNeedle}`,
    type,
    typeLabel: tc.displayName || type,
    path: mdLoc.relPath,
    title: String(fm.title ?? node?.title ?? (h1TitleFallback || '')),
    status: String(fm.status ?? node?.status ?? '') || 'active',
    summary: String(fm.summary ?? ''),
    body: body.replace(/^\n+/, ''),
    markdown: rawMd,
    frontmatter: fm,
    relations,
    allowedStatuses: pickStatusesForType(schema, type),
    relationFields,
    existingArtifactsByType,
  };
}

/**
 * 原位修订任意下游或受管制品的标题、状态、摘要、关联边与正文 Markdown，并刷新版本锁。
 */
export async function updateRepoArtifactRecord({
  repoRecord,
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
  const maskText = val => maskSensitiveLiterals(String(val ?? ''), { extraSecrets: mergedSecrets });

  const current = await readRepoArtifactEditable({
    repoRecord,
    draftFilesOverlayDir,
    target: payload.target ?? payload.uid ?? payload.id ?? '',
    path: payload.path ?? '',
    includeMeta: false,
  });
  const repoReal = await realpath(resolve(String(repoRecord.realPath))).catch(() => resolve(String(repoRecord.realPath)));
  const overlayReal = draftFilesOverlayDir
    ? await realpath(resolve(String(draftFilesOverlayDir))).catch(() => null)
    : null;
  const schema = await loadSchemaSafe(repoReal);

  const nextTitle = payload.title !== undefined ? maskText(cleanString(payload.title, 300)).trim() : current.title;
  if (!nextTitle) {
    throw makeHttpError(400, '制品标题 title 不能为空。', 'MISSING_TITLE');
  }
  let nextStatus = current.status;
  if (payload.status !== undefined) {
    const reqSt = cleanString(payload.status, 60);
    const allowed = Array.isArray(current.allowedStatuses) && current.allowedStatuses.length > 0
      ? current.allowedStatuses
      : DEFAULT_FALLBACK_STATUSES;
    if (!allowed.includes(reqSt)) {
      throw makeHttpError(400, `非法状态 "${reqSt}"，允许状态：${allowed.join(', ')}`, 'INVALID_STATUS');
    }
    nextStatus = reqSt;
  }
  const nextSummary = payload.summary !== undefined
    ? maskText(cleanInlinePlain(cleanString(payload.summary, 600)))
    : current.summary;

  const normalizedOrig = String(current.markdown || '').replace(/\r\n/g, '\n');
  const { frontmatterRaw } = stripYamlFrontmatter(normalizedOrig);
  const fmHead = frontmatterRaw ? `---\n${frontmatterRaw}\n---\n\n` : '';
  const nextBody = payload.body !== undefined
    ? maskText(String(payload.body ?? '').replace(/\r\n/g, '\n')).replace(/^\n+/, '')
    : current.body;

  const setFields = {
    title: nextTitle,
    status: nextStatus,
  };
  if (payload.summary !== undefined || Object.hasOwn(current.frontmatter || {}, 'summary')) {
    setFields.summary = nextSummary || undefined;
  }

  let bodyWithBase = `${fmHead}${nextBody.replace(/\s+$/, '')}\n`;
  const allowedRelSet = new Set(current.relationFields || []);
  const setBodyRelations = {};
  const normalizedPayloadRelations = {};
  if (payload.relations && typeof payload.relations === 'object' && !Array.isArray(payload.relations)) {
    for (const [k, rawVals] of Object.entries(payload.relations)) {
      const origFmVal = current.frontmatter?.[k];
      if (origFmVal && typeof origFmVal === 'object' && !Array.isArray(origFmVal)) continue;
      if (!allowedRelSet.has(k)) continue;
      const vals = normalizeStringList(rawVals);
      normalizedPayloadRelations[k] = vals;
      if (/[\u4e00-\u9fff]/.test(k)) {
        setBodyRelations[k] = vals;
      } else {
        setFields[k] = vals.length > 0 ? vals : undefined;
      }
    }
  }

  for (const [cnField, vals] of Object.entries(setBodyRelations)) {
    const re = new RegExp(`^\\*\\*${escapeRegExp(cnField)}\\*\\*[：:].*$`, 'm');
    if (re.test(bodyWithBase)) {
      bodyWithBase = vals.length > 0
        ? bodyWithBase.replace(re, `**${cnField}**：${vals.join(', ')}`)
        : bodyWithBase.replace(new RegExp(`^\\*\\*${escapeRegExp(cnField)}\\*\\*[：:].*\\n?`, 'm'), '');
    } else if (vals.length > 0) {
      const { frontmatterRaw: fmR, body: bR } = stripYamlFrontmatter(bodyWithBase);
      const line = `**${cnField}**：${vals.join(', ')}`;
      bodyWithBase = `${fmR ? `---\n${fmR}\n---\n\n` : ''}${line}\n\n${bR.replace(/^\n+/, '')}`;
    }
  }

  const nextMd = maskText(updateMarkdownFrontmatterFields(bodyWithBase, { setFields }));

  // 对称补齐/移除对端 Markdown 制品的反向关联边，并在内存中运行全量图谱预检
  let reversePatches = [];
  let validationSummary = { ok: true, warningCount: 0, errorCount: 0 };
  try {
    const { graph, contents } = await scanRepoGraphSafe(repoReal, schema, overlayReal);
    if (Object.keys(normalizedPayloadRelations).length > 0) {
      reversePatches = buildSymmetricReversePatches({
        current,
        prevRelations: current.relations || {},
        nextRelations: normalizedPayloadRelations,
        schema,
        graph,
        contents,
        maskText,
      });
    }
    contents.set(current.path, nextMd);
    for (const patch of reversePatches) {
      contents.set(patch.path, patch.markdown);
    }
    const nextGraph = await scanArtifacts(repoReal, schema, { contents });
    const suppEdges = supplementGraphFrontmatterEdges(nextGraph, schema, contents);
    const connectedUids = new Set();
    for (const e of [...(nextGraph?.edges || []), ...suppEdges]) {
      if (e?.from) connectedUids.add(String(e.from));
      if (e?.to) connectedUids.add(String(e.to));
    }
    const rawVal = await validateGraph(nextGraph, schema);
    const rawValIssues = [
      ...(Array.isArray(nextGraph?.diagnostics) ? nextGraph.diagnostics : []),
      ...(Array.isArray(rawVal) ? rawVal : (Array.isArray(rawVal?.issues) ? rawVal.issues : [])),
      ...findDanglingFrontmatterReferences(nextGraph, schema, contents, { onlyPaths: [current.path] }),
    ];
    const nextNodeTypeByUid = new Map((nextGraph?.nodes || []).map(nd => [String(nd.uid), nd.type]));
    const valIssues = rawValIssues.filter(i => {
      if (i?.code !== 'CUSTOM_ARTIFACT_ISOLATED' || !i.node) return true;
      const nodeUid = String(i.node);
      if (connectedUids.has(nodeUid)) return false;
      const nodeType = nextNodeTypeByUid.get(nodeUid) || (nodeUid.includes(':') ? nodeUid.split(':')[0] : '');
      if (isStandaloneContextMetaType(schema, nodeType)) return false;
      return true;
    });
    const errors = valIssues.filter(i => i?.severity === 'error');
    const warnings = valIssues.filter(i => i?.severity === 'warning');
    validationSummary = {
      ok: errors.length === 0,
      errorCount: errors.length,
      warningCount: warnings.length,
      sampleMessages: [...errors, ...warnings].slice(0, 5).map(i => `${i.rule || i.code || 'RULE'}: ${i.message}`),
    };
  } catch {}

  if (!writable) {
    return {
      ok: false,
      code: 'READONLY_HANDOFF_REQUIRED',
      message: '当前控制台处于只读模式，未写入任何文件；已生成制品修订转交文稿。',
      handoffMarkdown: nextMd,
      updatedLinksCount: reversePatches.length,
      patchedPaths: reversePatches.map(p => p.path),
      validation: validationSummary,
    };
  }

  const writeTargetRoot = overlayReal || repoReal;
  await assertSafePathWithinBase(writeTargetRoot, join(writeTargetRoot, current.path));
  await mkdir(dirname(join(writeTargetRoot, current.path)), { recursive: true });
  await writeFileAtomic(writeTargetRoot, current.path, nextMd);
  for (const patch of reversePatches) {
    await assertSafePathWithinBase(writeTargetRoot, join(writeTargetRoot, patch.path));
    await mkdir(dirname(join(writeTargetRoot, patch.path)), { recursive: true });
    await writeFileAtomic(writeTargetRoot, patch.path, patch.markdown);
  }
  if (!overlayReal) {
    await refreshRepoVersionLockIfPresent(writeTargetRoot);
  }

  return {
    ok: true,
    writtenToDraftOverlay: Boolean(overlayReal),
    updatedLinksCount: reversePatches.length,
    patchedPaths: reversePatches.map(p => p.path),
    updated: {
      id: current.id,
      uid: current.uid,
      type: current.type,
      typeLabel: current.typeLabel,
      path: current.path,
      title: nextTitle,
      status: nextStatus,
      summary: nextSummary,
    },
    validation: validationSummary,
  };
}
