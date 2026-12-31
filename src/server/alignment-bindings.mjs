// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-027
// @spec SPEC-STUDIO-20261225
// @feature STU005
// @feature STU022
// 跨仓对齐绑定与高阶组合分配受控读写（严格路径包含、非软链校验与磁盘实算摘要）。
import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { writeFileAtomic } from 'skill-family-harness-node';
import { assertSafePathWithinBase } from '../runtime-store.mjs';
import { syncFoundationRelockForExplicitFiles } from '../foundation-relock.mjs';
import {
  inferCodeFromUid, inferTypeLabelFromUid, listRepoFiles, resolveEntityBriefContained,
} from '../alignment-inspector/shared.mjs';
import { scanRepoRequirementMarkdownFiles } from '../requirements-manager/markdown-codec.mjs';
const VALID_COVERAGE_ROLES = new Set(['primary', 'supporting', 'readonly-governance']);
const VALID_DISPOSITIONS = new Set(['allocated', 'retained', 'deferred', 'merged', 'abandoned']);
const REQ_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const fail = (statusCode, code, error) => ({ ok: false, statusCode, code, error });
const sha256PrefixedForFile = async abs => `sha256:${createHash('sha256').update(await readFile(abs)).digest('hex')}`;
function normalizeRelPathStrict(relPath) {
  if (typeof relPath !== 'string' || !relPath.trim() || relPath.includes('\0')) return null;
  const slashed = relPath.trim().replace(/\\/g, '/');
  if (slashed.startsWith('/')) return null;
  const clean = slashed.replace(/^\.\//, '');
  if (!clean || clean.includes('\0') || clean.split('/').includes('..')) return null;
  return clean;
}
async function resolveContainedRegularFile(repoReal, relPath) {
  const cleanRel = normalizeRelPathStrict(relPath);
  if (!cleanRel) return null;
  const abs = resolve(repoReal, cleanRel);
  const rel = relative(repoReal, abs).split('\\').join('/');
  if (!rel || rel.startsWith('..') || rel.startsWith('/')) return null;
  let st;
  try { await assertSafePathWithinBase(repoReal, abs); st = await lstat(abs); } catch { return null; }
  if (st.isSymbolicLink() || !st.isFile()) return null;
  return { abs, rel, stat: st };
}
function catalogRecordList(catalog) {
  if (!catalog) return [];
  if (catalog instanceof Map) return [...catalog.values()];
  if (catalog.byId instanceof Map) return [...catalog.byId.values()];
  if (catalog.byId && typeof catalog.byId.values === 'function' && typeof catalog.byId.get === 'function') return [...catalog.byId.values()];
  if (Array.isArray(catalog.repos)) return catalog.repos;
  if (catalog.byId && typeof catalog.byId === 'object') return Object.values(catalog.byId);
  return [];
}
async function collectRegisteredCatalogRepos(catalog) {
  const byId = new Map(), byReal = new Map(), all = [], seenReal = new Set();
  for (const rec of catalogRecordList(catalog)) {
    if (!rec || typeof rec !== 'object') continue;
    if (typeof rec.realPath !== 'string' || !rec.realPath.trim() || rec.realPath.includes('\0')) continue;
    const abs = resolve(rec.realPath);
    let real = null;
    try { const st = await lstat(abs); if (!st.isSymbolicLink() && st.isDirectory()) real = await realpath(abs); } catch {}
    if (!real) continue;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const entry = { record: rec, id, realPath: real };
    if (id) byId.set(id, entry);
    if (!seenReal.has(real)) { seenReal.add(real); byReal.set(real, entry); all.push(entry); }
  }
  return { byId, byReal, all };
}
async function resolveRepoBase(repoRecord) {
  if (!repoRecord || typeof repoRecord.realPath !== 'string' || !repoRecord.realPath.trim()) return null;
  try {
    const abs = resolve(repoRecord.realPath);
    const st = await lstat(abs);
    if (st.isSymbolicLink() || !st.isDirectory()) return null;
    return await realpath(abs);
  } catch { return null; }
}
async function resolveWorkspaceTargetFile({ baseReal, workspaceParentReal, targetRepo, targetPath, catalogProvided, allowedCatalogRepoReals }) {
  if (typeof targetRepo !== 'string' || !targetRepo.trim() || targetRepo.includes('\0')) return null;
  const cleanTargetPath = normalizeRelPathStrict(targetPath);
  if (!cleanTargetPath) return null;
  const repoAbs = resolve(baseReal, targetRepo);
  try {
    const repoSt = await lstat(repoAbs);
    if (repoSt.isSymbolicLink() || !repoSt.isDirectory()) return null;
    let repoRealTarget;
    if (catalogProvided) {
      repoRealTarget = await realpath(repoAbs);
      if (!allowedCatalogRepoReals.has(repoRealTarget)) return null;
    } else {
      await assertSafePathWithinBase(workspaceParentReal, repoAbs);
      repoRealTarget = await realpath(repoAbs);
      await assertSafePathWithinBase(workspaceParentReal, repoRealTarget);
      const realSt = await lstat(repoRealTarget);
      if (realSt.isSymbolicLink() || !realSt.isDirectory()) return null;
    }
    const targetAbs = resolve(repoRealTarget, cleanTargetPath);
    const rel = relative(repoRealTarget, targetAbs).split('\\').join('/');
    if (!rel || rel.startsWith('..') || rel.startsWith('/')) return null;
    await assertSafePathWithinBase(repoRealTarget, targetAbs);
    const st = await lstat(targetAbs);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const targetReal = await realpath(targetAbs);
    await assertSafePathWithinBase(repoRealTarget, targetReal);
    return { abs: targetReal, rel, stat: st };
  } catch { return null; }
}
export async function syncAlignmentBindingDigests({ repoReal, catalog = null, enqueueWrite = null } = {}) {
  let baseReal;
  try { baseReal = await realpath(resolve(String(repoReal))); }
  catch { return { ok: true, updatedFiles: [], updatedCount: 0, updates: [] }; }
  const workspaceParentReal = await realpath(dirname(baseReal)).catch(() => dirname(baseReal));
  const catalogProvided = catalog !== null && catalog !== undefined;
  const catalogInfo = catalogProvided ? await collectRegisteredCatalogRepos(catalog) : null;
  const allowedCatalogRepoReals = catalogInfo ? new Set(catalogInfo.byReal.keys()) : new Set();
  const updatedFiles = [], updates = [], pendingWrites = [];
  let updatedCount = 0;
  const recordUpdate = (file, field, meta, previous, digest) => {
    updates.push({ file, field, ...meta, previous, digest });
    updatedCount += 1;
  };
  const upstreamLoc = await resolveContainedRegularFile(baseReal, 'artifacts/upstream-bindings.json');
  if (upstreamLoc) {
    let upstreamDoc;
    try { upstreamDoc = JSON.parse(await readFile(upstreamLoc.abs, 'utf8')); }
    catch { return fail(400, 'INVALID_ALIGNMENT_BINDINGS_JSON', 'artifacts/upstream-bindings.json 解析失败。'); }
    let fileChanged = 0;
    for (const binding of Array.isArray(upstreamDoc?.bindings) ? upstreamDoc.bindings : []) {
      if (!binding || typeof binding.localPath !== 'string') continue;
      const loc = await resolveContainedRegularFile(baseReal, binding.localPath);
      if (!loc) continue;
      const digest = await sha256PrefixedForFile(loc.abs);
      if (binding.localDigest === digest) continue;
      const previous = binding.localDigest ?? null;
      binding.localDigest = digest;
      fileChanged += 1;
      recordUpdate(upstreamLoc.rel, 'localDigest', { uid: typeof binding.localUid === 'string' ? binding.localUid : null, path: binding.localPath }, previous, digest);
    }
    if (fileChanged > 0) { updatedFiles.push(upstreamLoc.rel); pendingWrites.push({ abs: upstreamLoc.abs, doc: upstreamDoc }); }
  }
  const portfolioLoc = await resolveContainedRegularFile(baseReal, 'artifacts/portfolio-allocations.json');
  if (portfolioLoc) {
    let portfolioDoc;
    try { portfolioDoc = JSON.parse(await readFile(portfolioLoc.abs, 'utf8')); }
    catch { return fail(400, 'INVALID_PORTFOLIO_ALLOCATIONS_JSON', 'artifacts/portfolio-allocations.json 解析失败。'); }
    let fileChanged = 0;
    for (const item of Array.isArray(portfolioDoc?.items) ? portfolioDoc.items : []) {
      if (!item || typeof item !== 'object') continue;
      if (typeof item.sourcePath === 'string') {
        const sourceLoc = await resolveContainedRegularFile(baseReal, item.sourcePath);
        if (sourceLoc) {
          const digest = await sha256PrefixedForFile(sourceLoc.abs);
          if (item.sourceDigest !== digest) {
            const previous = item.sourceDigest ?? null;
            item.sourceDigest = digest;
            fileChanged += 1;
            recordUpdate(portfolioLoc.rel, 'sourceDigest', { uid: typeof item.sourceUid === 'string' ? item.sourceUid : null, path: item.sourcePath }, previous, digest);
          }
        }
      }
      for (const allocation of Array.isArray(item.allocations) ? item.allocations : []) {
        if (!allocation || typeof allocation !== 'object') continue;
        const targetLoc = await resolveWorkspaceTargetFile({
          baseReal, workspaceParentReal, targetRepo: allocation.targetRepo, targetPath: allocation.targetPath,
          catalogProvided, allowedCatalogRepoReals,
        });
        if (!targetLoc) continue;
        const digest = await sha256PrefixedForFile(targetLoc.abs);
        if (allocation.targetDigest !== digest) {
          const previous = allocation.targetDigest ?? null;
          allocation.targetDigest = digest;
          fileChanged += 1;
          recordUpdate(portfolioLoc.rel, 'targetDigest', {
            uid: typeof allocation.targetUid === 'string' ? allocation.targetUid : null,
            path: allocation.targetPath,
            targetRepo: typeof allocation.targetRepo === 'string' ? allocation.targetRepo : null,
          }, previous, digest);
        }
      }
    }
    if (fileChanged > 0) { updatedFiles.push(portfolioLoc.rel); pendingWrites.push({ abs: portfolioLoc.abs, doc: portfolioDoc }); }
  }
  const writeUpdatedFiles = async () => {
    for (const pending of pendingWrites) {
      await writeFileAtomic(dirname(pending.abs), basename(pending.abs), `${JSON.stringify(pending.doc, null, 2)}\n`);
    }
    await syncFoundationRelockForExplicitFiles(baseReal, updatedFiles).catch(() => null);
    return { ok: true, updatedFiles, updatedCount, updates };
  };
  if (pendingWrites.length === 0) return { ok: true, updatedFiles: [], updatedCount: 0, updates: [] };
  return typeof enqueueWrite === 'function' ? enqueueWrite(writeUpdatedFiles) : writeUpdatedFiles();
}
const ARTIFACT_UID_PREFIXES = [
  ['artifacts/design/', 'design_doc'], ['artifacts/decisions/', 'adr'], ['artifacts/prd/', 'feature'],
  ['artifacts/features/', 'feature'], ['artifacts/scenarios/', 'scenario'], ['artifacts/stories/', 'story'], ['artifacts/specs/', 'spec'],
];
function artifactUidForRel(rel) {
  const code = inferCodeFromUid('', rel);
  const hit = ARTIFACT_UID_PREFIXES.find(([prefix]) => rel.startsWith(prefix));
  return { uid: `${hit ? hit[1] : 'artifact'}:${code}`, code };
}
async function extractRepoCandidates(repoReal, { includeReadme = false, limit = 200 } = {}) {
  const artifacts = [], seenPaths = new Set();
  const push = item => {
    if (artifacts.length >= limit || !item || !item.path || seenPaths.has(item.path)) return;
    seenPaths.add(item.path);
    artifacts.push(item);
  };
  let mdItems = [];
  try { mdItems = await scanRepoRequirementMarkdownFiles(repoReal); } catch {}
  for (const md of Array.isArray(mdItems) ? mdItems : []) {
    if (!md || !md.sourcePath) continue;
    push({ uid: md.uid || `requirement:${md.id}`, code: md.id, title: md.title || md.id, typeLabel: '需求总纲', path: md.sourcePath });
  }
  let files = [];
  try { files = await listRepoFiles(repoReal); } catch {}
  const briefCache = new Map();
  for (const rel of files) {
    if (artifacts.length >= limit) break;
    if (seenPaths.has(rel)) continue;
    const isArtifact = rel.startsWith('artifacts/') && /\.md$/i.test(rel) && !rel.startsWith('artifacts/requirements/') && !rel.startsWith('artifacts/reviews/');
    const isSkill = /^skills\/(?:.*\/)?SKILL\.md$/.test(rel);
    const isReadme = includeReadme && rel === 'README.md';
    if (!isArtifact && !isSkill && !isReadme) continue;
    const { uid, code } = artifactUidForRel(rel);
    let brief;
    try {
      brief = await resolveEntityBriefContained(repoReal, rel, { uid, defaultTypeLabel: inferTypeLabelFromUid(uid, '受管制品') }, briefCache);
    } catch {
      brief = { title: code, code, typeLabel: inferTypeLabelFromUid(uid, '受管制品'), path: rel };
    }
    push({ uid, code: brief.code || code, title: brief.title, typeLabel: brief.typeLabel, path: rel });
  }
  return artifacts;
}
export async function listAlignmentCandidates({ repoRecord, catalog = null } = {}) {
  const baseReal = await resolveRepoBase(repoRecord);
  if (!baseReal) return fail(400, 'INVALID_REPO', '缺少有效的目标仓库路径。');
  const portfolioLoc = await resolveContainedRegularFile(baseReal, 'artifacts/portfolio-allocations.json');
  const upstreamLoc = await resolveContainedRegularFile(baseReal, 'artifacts/upstream-bindings.json');
  let upstreamPortfolio = null;
  if (upstreamLoc) {
    try {
      const parsed = JSON.parse(await readFile(upstreamLoc.abs, 'utf8'));
      if (typeof parsed?.upstreamPortfolio === 'string') upstreamPortfolio = parsed.upstreamPortfolio;
    } catch {}
  }
  const localArtifacts = await extractRepoCandidates(baseReal, { includeReadme: false, limit: 200 });
  const peerRepos = [];
  if (catalog) {
    const catalogInfo = await collectRegisteredCatalogRepos(catalog);
    for (const peer of catalogInfo.all) {
      if (!peer.realPath || peer.realPath === baseReal) continue;
      const rec = peer.record;
      const repoId = rec.id;
      const name = rec.name || repoId;
      peerRepos.push({
        repoId, name, displayName: rec.displayName || name, repoRole: rec.repoRole || 'subproject',
        relativeRepo: relative(baseReal, peer.realPath).split('\\').join('/'),
        artifacts: await extractRepoCandidates(peer.realPath, { includeReadme: true, limit: 160 }),
      });
    }
  }
  return {
    ok: true, repoId: repoRecord.id, repoRole: repoRecord.repoRole || 'standalone',
    hasPortfolioAllocations: Boolean(portfolioLoc), hasUpstreamBindings: Boolean(upstreamLoc),
    upstreamPortfolio, localArtifacts, peerRepos,
  };
}
function hasForbiddenPayloadKey(payload) {
  return Object.hasOwn(payload, '__proto__') || Object.hasOwn(payload, 'constructor') || Object.hasOwn(payload, 'prototype');
}
async function resolveValidatedAllocations({ baseReal, catalogInfo, rawAllocations }) {
  const validated = [];
  for (const entry of rawAllocations) {
    const targetRepoId = typeof entry.targetRepoId === 'string'
      ? entry.targetRepoId.trim()
      : (typeof entry.targetRepo === 'string' ? entry.targetRepo.trim() : '');
    const targetEntry = targetRepoId ? catalogInfo.byId.get(targetRepoId) : null;
    if (!targetEntry || !targetEntry.realPath || targetEntry.realPath === baseReal) {
      return fail(403, 'UNREGISTERED_TARGET_REPO', '目标仓库未在当前工作区注册或非法。');
    }
    const targetLoc = await resolveContainedRegularFile(targetEntry.realPath, entry.targetPath);
    if (!targetLoc) return fail(400, 'INVALID_TARGET_ARTIFACT_PATH', '目标仓库制品路径不存在或非法。');
    let verifiedReceiptPath;
    if (entry.verifiedReceiptPath !== undefined && entry.verifiedReceiptPath !== null && entry.verifiedReceiptPath !== '') {
      if (typeof entry.verifiedReceiptPath !== 'string') return fail(400, 'INVALID_VERIFIED_RECEIPT_PATH', '核验收据路径非法。');
      const cleanReceipt = entry.verifiedReceiptPath.trim().replace(/\\/g, '/');
      if (!cleanReceipt || cleanReceipt.includes('\0') || cleanReceipt.startsWith('/') || cleanReceipt.split('/').includes('..')) {
        return fail(400, 'INVALID_VERIFIED_RECEIPT_PATH', '核验收据路径非法。');
      }
      verifiedReceiptPath = cleanReceipt;
    }
    const rawTargetUid = typeof entry.targetUid === 'string' ? entry.targetUid.trim() : '';
    const targetUid = rawTargetUid && !rawTargetUid.includes('\0') ? rawTargetUid : `requirement:${inferCodeFromUid('', targetLoc.rel)}`;
    const allocation = {
      targetRepo: relative(baseReal, targetEntry.realPath).split('\\').join('/'),
      targetRepoId: targetEntry.id || targetRepoId,
      targetRepoName: targetEntry.record.name || targetEntry.id || targetRepoId,
      targetUid, targetPath: targetLoc.rel,
      targetDigest: await sha256PrefixedForFile(targetLoc.abs),
      coverageRole: VALID_COVERAGE_ROLES.has(entry.coverageRole) ? entry.coverageRole : 'primary',
      readonlyTarget: Boolean(entry.readonlyTarget),
    };
    if (verifiedReceiptPath) allocation.verifiedReceiptPath = verifiedReceiptPath;
    validated.push(allocation);
  }
  return { ok: true, allocations: validated };
}
function buildRemovalMatcher(baseReal, catalogInfo, rawRemoval) {
  if (rawRemoval === undefined || rawRemoval === null) return null;
  if (typeof rawRemoval !== 'object' || Array.isArray(rawRemoval)) return undefined;
  let targetRepo = typeof rawRemoval.targetRepo === 'string'
    ? rawRemoval.targetRepo.trim().replace(/\\/g, '/').replace(/^\.\//, '') : '';
  if (!targetRepo && typeof rawRemoval.targetRepoId === 'string' && rawRemoval.targetRepoId.trim()) {
    const entry = catalogInfo.byId.get(rawRemoval.targetRepoId.trim());
    if (entry) targetRepo = relative(baseReal, entry.realPath).split('\\').join('/');
  }
  const targetUid = typeof rawRemoval.targetUid === 'string' ? rawRemoval.targetUid.trim() : '';
  const targetPath = typeof rawRemoval.targetPath === 'string'
    ? rawRemoval.targetPath.trim().replace(/\\/g, '/').replace(/^\.\//, '') : '';
  if (!targetUid && !targetPath) return undefined;
  return { targetRepo, targetUid, targetPath };
}
async function readJsonDoc(allocAbs, relPath, invalidCode) {
  let exists = true;
  try {
    const st = await lstat(allocAbs);
    if (st.isSymbolicLink()) return fail(403, 'SYMLINK_FORBIDDEN', `${relPath} 禁止为符号链接。`);
    if (!st.isFile()) return fail(400, invalidCode, `${relPath} 格式非法。`);
  } catch { exists = false; }
  if (!exists) return { ok: true, exists: false, doc: null };
  try {
    const parsed = JSON.parse(await readFile(allocAbs, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fail(400, invalidCode, `${relPath} 解析失败。`);
    return { ok: true, exists: true, doc: parsed };
  } catch { return fail(400, invalidCode, `${relPath} 解析失败。`); }
}
async function upsertPortfolio({ baseReal, catalogInfo, payload, repoRecord }) {
  let reqId = typeof payload.reqId === 'string' ? payload.reqId.trim() : '';
  if (!reqId && typeof payload.sourceUid === 'string' && payload.sourceUid.trim()) {
    const su = payload.sourceUid.trim();
    reqId = su.includes(':') ? su.split(':').slice(1).join(':').trim() : su;
  }
  if (!reqId || !REQ_ID_RE.test(reqId)) return fail(400, 'INVALID_REQUIREMENT_ID', '需求编号格式非法。');
  const sourceUid = typeof payload.sourceUid === 'string' && payload.sourceUid.includes(':') && payload.sourceUid.trim() ? payload.sourceUid.trim() : `requirement:${reqId}`;
  const mdItems = await scanRepoRequirementMarkdownFiles(baseReal);
  const matchedMd = mdItems.find(md => md && (md.id === reqId || md.uid === sourceUid));
  if (!matchedMd) return fail(404, 'SOURCE_REQUIREMENT_NOT_FOUND', '未找到本仓对应的需求原件。');
  if (payload.sourcePath !== undefined && payload.sourcePath !== null
    && !(await resolveContainedRegularFile(baseReal, payload.sourcePath))) {
    return fail(404, 'SOURCE_REQUIREMENT_NOT_FOUND', '未找到本仓对应的需求原件。');
  }
  const sourceLoc = await resolveContainedRegularFile(baseReal, matchedMd.sourcePath);
  if (!sourceLoc) return fail(404, 'SOURCE_REQUIREMENT_NOT_FOUND', '未找到本仓对应的需求原件。');
  const sourceDigest = await sha256PrefixedForFile(sourceLoc.abs);
  const resolvedTitle = matchedMd.title || matchedMd.id || reqId;
  const rawAllocations = [];
  if (Array.isArray(payload.allocations)) {
    for (const item of payload.allocations) if (item && typeof item === 'object' && !Array.isArray(item)) rawAllocations.push(item);
  } else if (typeof payload.targetRepoId === 'string' || typeof payload.targetPath === 'string') {
    rawAllocations.push({
      targetRepoId: payload.targetRepoId, targetPath: payload.targetPath, targetUid: payload.targetUid,
      coverageRole: payload.coverageRole, readonlyTarget: payload.readonlyTarget,
      verifiedReceiptPath: payload.verifiedReceiptPath,
    });
  }
  const validated = await resolveValidatedAllocations({ baseReal, catalogInfo, rawAllocations });
  if (!validated.ok) return validated;
  const removal = buildRemovalMatcher(baseReal, catalogInfo, payload.removeAllocation);
  if (removal === undefined) return fail(400, 'INVALID_ALIGNMENT_PAYLOAD', '请求负载格式非法。');
  const explicitDisposition = typeof payload.disposition === 'string' && VALID_DISPOSITIONS.has(payload.disposition) ? payload.disposition : null;
  const portfolioRel = 'artifacts/portfolio-allocations.json';
  const loaded = await readJsonDoc(join(baseReal, 'artifacts', 'portfolio-allocations.json'), portfolioRel, 'INVALID_PORTFOLIO_ALLOCATIONS_JSON');
  if (!loaded.ok) return loaded;
  const doc = loaded.exists ? loaded.doc : { schemaVersion: '1.0.0', portfolioId: repoRecord.name || repoRecord.id, items: [] };
  if (!Array.isArray(doc.items)) doc.items = [];
  let item = doc.items.find(it => it && (it.sourceUid === sourceUid || it.sourcePath === sourceLoc.rel)) || null;
  if (!item) {
    item = { sourceUid, sourcePath: sourceLoc.rel, sourceDigest, title: resolvedTitle, disposition: 'retained', allocations: [] };
    doc.items.push(item);
  } else {
    item.sourceUid = sourceUid;
    item.sourcePath = sourceLoc.rel;
    item.sourceDigest = sourceDigest;
    item.title = item.title || resolvedTitle;
    if (!Array.isArray(item.allocations)) item.allocations = [];
  }
  if (explicitDisposition) item.disposition = explicitDisposition;
  if (typeof payload.dispositionNote === 'string') item.dispositionNote = payload.dispositionNote;
  if (Object.hasOwn(payload, 'mergedInto')) item.mergedInto = payload.mergedInto;
  if (Array.isArray(payload.remainingScope)) item.remainingScope = payload.remainingScope;
  if (removal) {
    item.allocations = item.allocations.filter(a => {
      const repoMatches = !removal.targetRepo || a?.targetRepo === removal.targetRepo;
      const idMatches = (removal.targetUid && a?.targetUid === removal.targetUid)
        || (removal.targetPath && a?.targetPath === removal.targetPath);
      return !(repoMatches && idMatches);
    });
  }
  for (const alloc of validated.allocations) {
    const idx = item.allocations.findIndex(a => a && a.targetRepo === alloc.targetRepo
      && (a.targetUid === alloc.targetUid || a.targetPath === alloc.targetPath));
    if (idx >= 0) item.allocations[idx] = { ...item.allocations[idx], ...alloc };
    else item.allocations.push({ ...alloc });
  }
  if (!(explicitDisposition && explicitDisposition !== 'allocated')
    && item.allocations.length > 0 && (!item.disposition || item.disposition === 'retained')) item.disposition = 'allocated';
  await writeFileAtomic(join(baseReal, 'artifacts'), 'portfolio-allocations.json', `${JSON.stringify(doc, null, 2)}\n`);
  await syncFoundationRelockForExplicitFiles(baseReal, [portfolioRel]).catch(() => null);
  return { ok: true, mode: 'portfolio', file: portfolioRel, sourceUid, sourceDigest, item };
}
async function upsertUpstream({ baseReal, catalogInfo, payload }) {
  const localLoc = await resolveContainedRegularFile(baseReal, payload.localPath);
  if (!localLoc) return fail(400, 'INVALID_LOCAL_ARTIFACT_PATH', '本地制品路径不存在或非法。');
  const localDigest = await sha256PrefixedForFile(localLoc.abs);
  const rawLocalUid = typeof payload.localUid === 'string' ? payload.localUid.trim() : '';
  const localUid = rawLocalUid && !rawLocalUid.includes('\0') ? rawLocalUid : `requirement:${inferCodeFromUid('', localLoc.rel)}`;
  let upstreamEntry = null;
  const explicitUpstreamRepoId = typeof payload.upstreamRepoId === 'string' ? payload.upstreamRepoId.trim() : '';
  if (explicitUpstreamRepoId) {
    upstreamEntry = catalogInfo.byId.get(explicitUpstreamRepoId) || null;
  } else {
    const existingUpstreamLoc = await resolveContainedRegularFile(baseReal, 'artifacts/upstream-bindings.json');
    if (existingUpstreamLoc) {
      try {
        const parsed = JSON.parse(await readFile(existingUpstreamLoc.abs, 'utf8'));
        const relPortfolio = typeof parsed?.upstreamPortfolio === 'string' ? parsed.upstreamPortfolio.trim() : '';
        if (relPortfolio && !relPortfolio.includes('\0')) {
          const candidateAbs = resolve(baseReal, relPortfolio);
          const candidateSt = await lstat(candidateAbs).catch(() => null);
          if (candidateSt && !candidateSt.isSymbolicLink() && candidateSt.isDirectory()) {
            const candidateReal = await realpath(candidateAbs).catch(() => null);
            if (candidateReal) upstreamEntry = catalogInfo.byReal.get(candidateReal) || null;
          }
        }
      } catch {}
    }
  }
  if (!upstreamEntry || !upstreamEntry.realPath || upstreamEntry.realPath === baseReal) return fail(403, 'UNREGISTERED_UPSTREAM_REPO', '上游规划仓未在当前工作区注册或非法。');
  const upstreamReal = upstreamEntry.realPath;
  const upstreamLoc = await resolveContainedRegularFile(upstreamReal, payload.upstreamPath);
  if (!upstreamLoc) return fail(400, 'INVALID_UPSTREAM_ARTIFACT_PATH', '上游仓库制品路径不存在或非法。');
  const upstreamDigest = await sha256PrefixedForFile(upstreamLoc.abs);
  const rawUpstreamUid = typeof payload.upstreamUid === 'string' ? payload.upstreamUid.trim() : '';
  const upstreamUid = rawUpstreamUid && !rawUpstreamUid.includes('\0') ? rawUpstreamUid : `requirement:${inferCodeFromUid('', upstreamLoc.rel)}`;
  const relUpstreamRepo = relative(baseReal, upstreamReal).split('\\').join('/');
  const bindingsRel = 'artifacts/upstream-bindings.json';
  const loaded = await readJsonDoc(join(baseReal, 'artifacts', 'upstream-bindings.json'), bindingsRel, 'INVALID_ALIGNMENT_BINDINGS_JSON');
  if (!loaded.ok) return loaded;
  const doc = loaded.exists ? loaded.doc : { schemaVersion: '1.0.0', upstreamPortfolio: relUpstreamRepo, bindings: [] };
  if (loaded.exists) {
    if (typeof doc.upstreamPortfolio !== 'string' || !doc.upstreamPortfolio.trim()) doc.upstreamPortfolio = relUpstreamRepo;
    if (!Array.isArray(doc.bindings)) doc.bindings = [];
  }
  const nextBinding = { localUid, localPath: localLoc.rel, localDigest, upstreamUid, upstreamPath: upstreamLoc.rel, upstreamDigest };
  const idx = doc.bindings.findIndex(b => b && ((b.localPath === localLoc.rel && b.upstreamUid === upstreamUid) || (b.localUid === localUid && b.upstreamUid === upstreamUid)));
  let binding;
  if (idx >= 0) { binding = { ...doc.bindings[idx], ...nextBinding }; doc.bindings[idx] = binding; }
  else { binding = nextBinding; doc.bindings.push(binding); }
  await writeFileAtomic(join(baseReal, 'artifacts'), 'upstream-bindings.json', `${JSON.stringify(doc, null, 2)}\n`);
  await syncFoundationRelockForExplicitFiles(baseReal, [bindingsRel]).catch(() => null);
  return { ok: true, mode: 'upstream', file: bindingsRel, binding };
}
export async function upsertAlignmentBinding({ repoRecord, catalog = null, payload = {}, enqueueWrite = null } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || hasForbiddenPayloadKey(payload)) {
    return fail(400, 'INVALID_ALIGNMENT_PAYLOAD', '请求负载格式非法。');
  }
  if (payload.hitlConfirmed !== true) return fail(400, 'HITL_CONFIRMATION_REQUIRED', '跨仓对齐绑定变更必须显式传入 hitlConfirmed: true。');
  const mode = payload.mode === undefined || payload.mode === null || payload.mode === '' ? 'portfolio' : String(payload.mode).trim();
  if (mode !== 'portfolio' && mode !== 'upstream') return fail(400, 'INVALID_ALIGNMENT_MODE', '未知的跨仓对齐绑定模式。');
  const baseReal = await resolveRepoBase(repoRecord);
  if (!baseReal) return fail(400, 'INVALID_REPO', '缺少有效的目标仓库路径。');
  const catalogInfo = await collectRegisteredCatalogRepos(catalog);
  const doWrite = () => (mode === 'portfolio'
    ? upsertPortfolio({ baseReal, catalogInfo, payload, repoRecord })
    : upsertUpstream({ baseReal, catalogInfo, payload }));
  return typeof enqueueWrite === 'function' ? enqueueWrite(doWrite) : doWrite();
}
