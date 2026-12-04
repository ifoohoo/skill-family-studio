// @requirement REQ-STUDIO-019
// @feature STU002
// @feature STU005
// @feature STU022
// @scenario S-027

import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { readFileContained, resolveContained, writeFileAtomic } from 'skill-family-harness-node';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { inspectDownstreamExecutionReceipt, inspectPortfolioAllocations } from './alignment-inspector.mjs';
import { humanizeDocumentBaseTitle } from './human-semantic-summary.mjs';
import { cleanInlinePlain, extractArtifactBrief, sanitizePublicText, stripYamlFrontmatter } from './markdown-render.mjs';
import { applyDecisionMutation, cleanString, qualifyRepoTargetId } from './review-state.mjs';
import {
  assertSafePathWithinBase,
  computePathDigest,
  loadBoundCredentialSecrets,
  writeAtomicWithFsync,
} from './runtime-store.mjs';
import { maskSensitiveLiterals } from './sheet-guard.mjs';

const VALID_REQUIREMENT_DISPOSITIONS = new Set(['retained', 'deferred', 'merged', 'abandoned', 'allocated']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function makeHttpError(statusCode, message, code = null) {
  return Object.assign(new Error(message), {
    statusCode,
    ...(code ? { code } : {}),
  });
}

function isInsideBase(baseReal, targetReal) {
  const normBase = baseReal === '/' ? '/' : `${baseReal}/`;
  return targetReal === baseReal || targetReal.startsWith(normBase);
}

async function existsNonSymlink(absPath) {
  try {
    const st = await lstat(absPath);
    return !st.isSymbolicLink();
  } catch {
    return false;
  }
}

async function readJsonSafeContained(repoReal, relPath) {
  try {
    const abs = await resolveContained(repoReal, relPath);
    const st = await lstat(abs);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const parsed = JSON.parse(await readFileContained(repoReal, relPath, { encoding: 'utf8' }));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function parseFrontmatterSafe(rawText) {
  const { frontmatterRaw, body, hasFrontmatter } = stripYamlFrontmatter(rawText);
  const frontmatter = {};
  if (frontmatterRaw) {
    try {
      const parsed = parseYaml(frontmatterRaw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (!FORBIDDEN_KEYS.has(k)) frontmatter[k] = v;
        }
      }
    } catch {}
  }
  return { frontmatter, frontmatterRaw, body, hasFrontmatter };
}

function normalizeOpenQuestions(raw) {
  if (Array.isArray(raw)) {
    return raw
      .map(v => cleanString(v, 500).replace(/^(?:[-*+]|\d+\.)\s+/, '').trim())
      .filter(Boolean);
  }
  if (typeof raw === 'string') {
    return raw
      .split(/\r?\n/)
      .map(line => line.trim().replace(/^(?:[-*+]|\d+\.)\s+/, '').trim())
      .filter(line => line && line !== '暂无' && line !== '无' && line !== '—');
  }
  return [];
}

function normalizeStringList(raw) {
  if (Array.isArray(raw)) {
    return raw.map(v => cleanString(v, 500)).filter(Boolean);
  }
  if (typeof raw === 'string') {
    return raw
      .split(/[\r\n,;，；]+/)
      .map(s => s.trim())
      .filter(Boolean);
  }
  return [];
}

function extractSectionsFromBody(bodyText) {
  const lines = String(bodyText ?? '').replace(/\r\n/g, '\n').split('\n');
  const sections = [];
  let currentHeading = '';
  let currentLines = [];

  for (const line of lines) {
    const hm = /^#{2,3}\s+(.+?)(?:\s*\{#[^}]+\})?\s*$/.exec(line.trim());
    if (hm) {
      if (currentHeading || currentLines.length > 0) {
        sections.push({ heading: currentHeading, content: currentLines.join('\n').trim() });
      }
      currentHeading = hm[1].trim();
      currentLines = [];
    } else {
      currentLines.push(line);
    }
  }
  if (currentHeading || currentLines.length > 0) {
    sections.push({ heading: currentHeading, content: currentLines.join('\n').trim() });
  }

  const pickSection = patterns => {
    for (const sec of sections) {
      if (patterns.some(re => re.test(sec.heading))) {
        return sec.content;
      }
    }
    return '';
  };

  const cleanBlock = text => String(text ?? '')
    .split('\n')
    .map(l => l.replace(/^>\s?/, ''))
    .join('\n')
    .trim();

  const rawQuote = cleanBlock(pickSection([/用户原话/, /原始诉求/, /^原话/]));
  const problemContext = cleanBlock(pickSection([/问题处境/, /核心痛点/, /真实痛点/, /脱节问题/, /背景/, /处境/]));
  const expectedOutcome = cleanBlock(pickSection([/期望结果/, /目标能力/, /目标产品能力/, /成功标准/, /验收/, /^目标/]));
  const openQuestionsRaw = pickSection([/待确认项/, /未定项/, /待澄清/, /开放问题/]);
  const openQuestions = normalizeOpenQuestions(openQuestionsRaw);

  let bodyDisposition = '';
  let bodyReason = '';
  let bodyMergedInto = null;
  let bodyRemainingScope = [];

  const dispBlock = [
    pickSection([/处置安排/, /处置记录/, /承接与状态/]),
  ].filter(Boolean).join('\n');

  if (dispBlock) {
    for (const rawLine of dispBlock.split('\n')) {
      const ln = rawLine.trim().replace(/^[-*]\s+/, '');
      const kv = /^([A-Za-z0-9_]+)\s*[:：]\s*(.+)$/.exec(ln);
      if (!kv) continue;
      const key = kv[1].toLowerCase();
      const val = kv[2].trim();
      if (key === 'disposition' && VALID_REQUIREMENT_DISPOSITIONS.has(val)) {
        bodyDisposition = val;
      } else if (key === 'reason' || key === 'disposition_note' || key === 'dispositionnote') {
        bodyReason = val;
      } else if (key === 'merged_into' || key === 'mergedinto') {
        if (val && val !== 'null' && val !== '—') bodyMergedInto = val;
      } else if (key === 'remaining_scope' || key === 'remainingscope') {
        bodyRemainingScope = normalizeStringList(val);
      }
    }
  }

  return {
    rawQuote,
    problemContext,
    expectedOutcome,
    openQuestions,
    bodyDisposition,
    bodyReason,
    bodyMergedInto,
    bodyRemainingScope,
  };
}

function parseRequirementMarkdown(relPath, rawText) {
  const sanitized = sanitizePublicText(rawText);
  const { frontmatter, body } = parseFrontmatterSafe(sanitized);
  const id = cleanString(frontmatter.id || basename(relPath, '.md'), 120);
  const brief = extractArtifactBrief({
    rawText: body,
    frontmatter,
    fallbackTitle: String(frontmatter.title || id),
    code: id,
    typeLabel: '需求条目',
    path: relPath,
  });
  const sec = extractSectionsFromBody(body);
  const fmDisposition = typeof frontmatter.disposition === 'string' && VALID_REQUIREMENT_DISPOSITIONS.has(frontmatter.disposition.trim())
    ? frontmatter.disposition.trim()
    : '';
  const fmMerged = typeof frontmatter.merged_into === 'string' && frontmatter.merged_into.trim()
    ? frontmatter.merged_into.trim()
    : null;
  const fmReason = cleanString(frontmatter.disposition_note || frontmatter.reason || '', 1000);

  return {
    uid: `requirement:${id}`,
    id,
    title: cleanInlinePlain(String(frontmatter.title || brief.title || id)),
    summary: cleanInlinePlain(String(frontmatter.summary || brief.summary || '')),
    rawQuote: sec.rawQuote || cleanString(frontmatter.raw_quote || frontmatter.source || '', 2000),
    problemContext: sec.problemContext,
    expectedOutcome: sec.expectedOutcome,
    openQuestions: sec.openQuestions,
    demandKind: cleanString(frontmatter.demand_kind || frontmatter.demandKind || 'business', 60) || 'business',
    status: cleanString(frontmatter.status || 'active', 40) || 'active',
    disposition: fmDisposition || sec.bodyDisposition || 'retained',
    dispositionNote: fmReason || sec.bodyReason || '',
    mergedInto: fmMerged || sec.bodyMergedInto || null,
    remainingScope: Array.isArray(frontmatter.remaining_scope)
      ? normalizeStringList(frontmatter.remaining_scope)
      : sec.bodyRemainingScope,
    sourcePath: relPath,
    date: cleanString(frontmatter.date || '', 30),
  };
}

async function scanRepoRequirementMarkdownFiles(repoReal, draftFilesOverlayDir = null) {
  const scanOneRoot = async rootAbs => {
    const reqRootAbs = join(rootAbs, 'artifacts', 'requirements');
    let rootSt;
    try {
      rootSt = await lstat(reqRootAbs);
    } catch {
      return new Map();
    }
    if (rootSt.isSymbolicLink() || !rootSt.isDirectory()) return new Map();
    const reqRootReal = await realpath(reqRootAbs).catch(() => null);
    if (!reqRootReal || !isInsideBase(rootAbs, reqRootReal)) return new Map();

    const relFiles = [];
    const walk = async absDir => {
      let entries;
      try {
        entries = await readdir(absDir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const ent of entries) {
        if (ent.name.startsWith('.') || ent.isSymbolicLink()) continue;
        const full = join(absDir, ent.name);
        let st;
        try {
          st = await lstat(full);
        } catch {
          continue;
        }
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
          const subReal = await realpath(full).catch(() => null);
          if (subReal && isInsideBase(rootAbs, subReal)) await walk(subReal);
        } else if (st.isFile() && ent.name.toLowerCase().endsWith('.md')) {
          const fileReal = await realpath(full).catch(() => null);
          if (fileReal && isInsideBase(rootAbs, fileReal)) {
            relFiles.push(relative(rootAbs, fileReal).split('\\').join('/'));
          }
        }
      }
    };
    await walk(reqRootReal);
    relFiles.sort((a, b) => a.localeCompare(b));

    const outMap = new Map();
    for (const rel of relFiles) {
      try {
        const raw = await readFileContained(rootAbs, rel, { encoding: 'utf8' });
        outMap.set(rel, parseRequirementMarkdown(rel, raw));
      } catch {}
    }
    return outMap;
  };

  const mergedByRel = await scanOneRoot(repoReal);
  if (draftFilesOverlayDir) {
    const overlayReal = await realpath(resolve(String(draftFilesOverlayDir))).catch(() => null);
    if (overlayReal) {
      const overlayMap = await scanOneRoot(overlayReal);
      for (const [rel, parsed] of overlayMap.entries()) {
        mergedByRel.set(rel, { ...parsed, fromDraftOverlay: true });
      }
    }
  }
  return [...mergedByRel.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([, val]) => val);
}

async function readRequirementsLedger(runtimeDir) {
  const empty = { schemaVersion: 1, updatedAt: null, repos: {} };
  if (!runtimeDir) return empty;
  const rtBase = resolve(String(runtimeDir));
  const ledgerFile = join(rtBase, 'requirements-ledger.json');
  try {
    await assertSafePathWithinBase(rtBase, ledgerFile);
    const st = await lstat(ledgerFile);
    if (st.isSymbolicLink() || !st.isFile()) return empty;
    const parsed = JSON.parse(await readFile(ledgerFile, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
    return {
      schemaVersion: 1,
      updatedAt: parsed.updatedAt || null,
      repos: parsed.repos && typeof parsed.repos === 'object' && !Array.isArray(parsed.repos)
        ? parsed.repos
        : {},
    };
  } catch {
    return empty;
  }
}

async function writeRequirementsLedger(runtimeDir, ledger) {
  if (!runtimeDir) {
    throw makeHttpError(500, '缺少仓外运行态目录 runtimeDir，无法持久化需求台账。', 'RUNTIME_DIR_MISSING');
  }
  const rtBase = resolve(String(runtimeDir));
  await assertSafePathWithinBase(rtBase, rtBase);
  const ledgerFile = join(rtBase, 'requirements-ledger.json');
  const next = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    repos: ledger?.repos && typeof ledger.repos === 'object' ? ledger.repos : {},
  };
  await writeAtomicWithFsync(ledgerFile, `${JSON.stringify(next, null, 2)}\n`, { baseDir: rtBase });
  return next;
}

function getOrCreateRepoBucket(ledger, repoDigest, repoId) {
  if (!ledger.repos || typeof ledger.repos !== 'object') ledger.repos = {};
  if (!Object.hasOwn(ledger.repos, repoDigest) || !ledger.repos[repoDigest] || typeof ledger.repos[repoDigest] !== 'object') {
    ledger.repos[repoDigest] = {
      repoId: repoId || null,
      items: [],
      overrides: {},
    };
  }
  const bucket = ledger.repos[repoDigest];
  if (!Array.isArray(bucket.items)) bucket.items = [];
  if (!bucket.overrides || typeof bucket.overrides !== 'object' || Array.isArray(bucket.overrides)) bucket.overrides = {};
  return bucket;
}

const IN_REPO_TARGET_TYPES = new Set([
  'user_story',
  'feature',
  'spec',
  'scenario',
  'design',
  'e2e_test',
]);

const TARGET_TYPE_LABELS_ZH = Object.freeze({
  user_story: '用户故事',
  feature: '产品特性',
  spec: '实施规格',
  scenario: '验证场景',
  design: '架构设计',
  e2e_test: '端到端验证',
  requirement: '业务需求',
});

function computeInRepoRequirementTargetDetails(snapshot, reqUid) {
  const nodes = Array.isArray(snapshot?.nodes) ? snapshot.nodes : [];
  const edges = Array.isArray(snapshot?.edges) ? snapshot.edges : [];
  if (nodes.length === 0 || edges.length === 0 || !reqUid) {
    return { codes: [], resolvedTargets: [] };
  }

  const nodeByUid = new Map();
  for (const n of nodes) {
    if (n && typeof n.uid === 'string' && n.uid) nodeByUid.set(n.uid, n);
  }

  const seenTargets = new Set();
  const entries = [];
  for (const e of edges) {
    if (!e || typeof e.from !== 'string' || typeof e.to !== 'string') continue;
    let linked = null;
    if (e.from === reqUid) linked = nodeByUid.get(e.to) || null;
    else if (e.to === reqUid) linked = nodeByUid.get(e.from) || null;
    if (!linked || !IN_REPO_TARGET_TYPES.has(linked.type)) continue;
    const code = cleanString(linked.code || linked.id || String(linked.uid || '').split(':')[1] || '', 80);
    if (!code || seenTargets.has(code)) continue;
    seenTargets.add(code);
    const cleanTitle = humanizeDocumentBaseTitle(linked.path || '', linked.title || '') || code;
    entries.push({
      uid: linked.uid || '',
      code,
      path: linked.path ? sanitizePublicText(linked.path) : '',
      title: cleanTitle,
      typeLabel: linked.typeLabel || TARGET_TYPE_LABELS_ZH[linked.type] || '关联制品',
    });
  }
  entries.sort((a, b) => a.code.localeCompare(b.code, 'zh-CN', { numeric: true }));
  return {
    codes: entries.map(x => x.code),
    resolvedTargets: entries,
  };
}

function computeInRepoRequirementTargets(snapshot, reqUid) {
  return computeInRepoRequirementTargetDetails(snapshot, reqUid).codes;
}

function inferIdFromPortfolioItem(portItem) {
  const uid = String(portItem?.sourceUid || '');
  if (uid.includes(':')) {
    const tail = uid.split(':').slice(1).join(':').trim();
    if (tail) return tail;
  }
  if (portItem?.sourcePath) {
    return basename(String(portItem.sourcePath), '.md');
  }
  return '';
}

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

  const [mdItems, ledger, portfolioResult] = await Promise.all([
    scanRepoRequirementMarkdownFiles(repoReal, overlayReal),
    readRequirementsLedger(runtimeDir),
    hasOverlayPortfolio
      ? inspectPortfolioAllocations(overlayReal, catalog)
      : (alignment?.portfolio?.present
          ? Promise.resolve(alignment.portfolio)
          : (hasPortfolioFile ? inspectPortfolioAllocations(repoReal, catalog) : Promise.resolve({ present: false, items: [] }))),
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

  // 5. 非高阶组合仓时，结合本仓图谱边、版本锁与执行收据派生每条需求的真实承接与满足度
  if (!portfolioResult?.present && snapshot) {
    const vLock = snapshot?.versionLock || null;
    const hasVersionLock = Boolean(vLock?.present);
    const versionLockFresh = Boolean(
      vLock?.present
      && vLock?.status === 'fresh'
      && Number(vLock?.issueCount || 0) === 0,
    );
    const hasAnyGraphTargets = items.some(it => computeInRepoRequirementTargets(snapshot, it.uid || `requirement:${it.id}`).length > 0);
    const execReceipt = (versionLockFresh && hasAnyGraphTargets)
      ? await inspectDownstreamExecutionReceipt(repoReal).catch(() => ({ passed: false }))
      : { passed: false };

    for (const it of items) {
      const targetDetail = computeInRepoRequirementTargetDetails(snapshot, it.uid || `requirement:${it.id}`);
      const targets = targetDetail.codes;
      it.inRepoTargets = targets;
      it.resolvedTargets = targetDetail.resolvedTargets;
      if (it.disposition === 'deferred' || it.disposition === 'merged' || it.disposition === 'abandoned') {
        it.computedSatisfaction = 'not_applicable';
      } else if (targets.length > 0) {
        if (versionLockFresh && execReceipt?.passed === true) {
          it.computedSatisfaction = 'verified_satisfied';
        } else if (hasVersionLock) {
          it.computedSatisfaction = 'traceability_locked';
        } else {
          it.computedSatisfaction = 'design_linked';
        }
      } else {
        it.computedSatisfaction = 'uncovered';
      }
    }
  }

  const snapNodeByCode = new Map();
  for (const n of Array.isArray(snapshot?.nodes) ? snapshot.nodes : []) {
    if (!n) continue;
    if (n.uid) snapNodeByCode.set(n.uid, n);
    if (n.code) snapNodeByCode.set(n.code, n);
    if (n.id) snapNodeByCode.set(n.id, n);
  }

  for (const it of items) {
    it.displayTitle = humanizeDocumentBaseTitle(it.sourcePath || '', it.title || '') || it.title || it.id;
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
            typeLabel: hit?.typeLabel || TARGET_TYPE_LABELS_ZH[hit?.type] || (/^S-\d+/i.test(code) ? '验证场景' : (/^STU\d+/i.test(code) ? '产品特性' : '关联制品')),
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

  return {
    ok: true,
    repoId: repoRecord.id,
    repoName: repoRecord.name,
    repoRole: repoRecord.repoRole || (snapshot?.configStatus === 'unconfigured' || !hasGraphConfig ? 'uninitialized' : 'standalone'),
    writable: Boolean(writable),
    summary,
    items,
  };
}

function tokenizeBigramsAndWords(text) {
  const clean = cleanInlinePlain(text).toLowerCase();
  const cjkRuns = clean.match(/[\u4e00-\u9fff]+/g) || [];
  const tokens = new Set();
  for (const run of cjkRuns) {
    if (run.length === 1) {
      tokens.add(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i += 1) {
      tokens.add(run.slice(i, i + 2));
    }
  }
  const latinWords = clean.match(/[a-z0-9_-]{2,}/g) || [];
  for (const w of latinWords) {
    tokens.add(w);
  }
  return tokens;
}

function buildMatchedKeywords(qTokens, candTokens, limit = 10) {
  const overlap = [];
  for (const tok of qTokens) {
    if (candTokens.has(tok)) overlap.push(tok);
  }
  // 把相邻重叠的 2-gram 尝试归并成可读短词
  const merged = [];
  for (const tok of overlap) {
    if (/^[\u4e00-\u9fff]{2}$/.test(tok) && merged.length > 0) {
      const prev = merged[merged.length - 1];
      if (/^[\u4e00-\u9fff]+$/.test(prev) && prev.endsWith(tok[0]) && prev.length < 6) {
        merged[merged.length - 1] = prev + tok[1];
        continue;
      }
    }
    if (!merged.includes(tok)) merged.push(tok);
    if (merged.length >= limit) break;
  }
  return merged.slice(0, limit);
}

function buildTriggerAndRoleHint(item) {
  const kindMap = {
    business: '业务需求',
    technical: '技术架构',
    mixed: '业务与工程混合',
    compliance: '合规与风控',
    ux: '交互体验',
  };
  const dispMap = {
    retained: '当前保留中（retained）',
    allocated: '已拆派推进（allocated）',
    deferred: '已暂缓（deferred）',
    merged: `已合并至 ${item.mergedInto || '其他条目'}（merged）`,
    abandoned: '已废弃（abandoned）',
  };
  const parts = [
    `类型：${kindMap[item.demandKind] || item.demandKind}`,
    `状态：${dispMap[item.disposition] || item.disposition}`,
  ];
  if (item.problemContext) {
    parts.push(`触发背景：${cleanInlinePlain(item.problemContext).slice(0, 60)}`);
  }
  if (item.expectedOutcome) {
    parts.push(`预期结果：${cleanInlinePlain(item.expectedOutcome).slice(0, 60)}`);
  }
  return parts.join('；');
}

function buildDifferencePrompt(payload, item, matchedKeywords) {
  const qTitle = cleanInlinePlain(payload?.title || '');
  const qExpected = cleanInlinePlain(payload?.expectedOutcome || '');
  const kwHint = matchedKeywords.length > 0 ? `重合词「${matchedKeywords.slice(0, 4).join('、')}」` : '语义相关';
  if (qExpected && item.expectedOutcome) {
    return `${kwHint}；请对比新诉求期望结果（${qExpected.slice(0, 45)}）与已有条目「${item.title}」的边界和承接范围是否一致，确认后由人工决定独立建档或合并。`;
  }
  return `${kwHint}；请人工对比新诉求「${qTitle.slice(0, 40)}」与已有条目「${item.title}」的触发条件、适用角色与交付结果，不自动合并。`;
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

  for (const rec of reposToSearch) {
    const listed = await listInteractiveRequirements({
      repoRecord: rec,
      catalog,
      runtimeDir,
    });
    const repoDiskItems = listed.items.filter(it => it.storageOrigin !== 'runtime_ledger');
    const ledgerItems = listed.items.filter(it => it.storageOrigin === 'runtime_ledger');

    const hasPortfolio = await existsNonSymlink(join(rec.realPath, 'artifacts', 'portfolio-allocations.json'));
    searchedScopes.push({
      repoId: rec.id,
      repoName: rec.name,
      repoRole: listed.repoRole,
      scope: hasPortfolio
        ? 'artifacts/requirements/**/*.md + artifacts/portfolio-allocations.json'
        : 'artifacts/requirements/**/*.md',
      itemCount: repoDiskItems.length,
    });
    if (rec.realPath === seenRealPaths.values().next().value || ledgerItems.length > 0) {
      searchedScopes.push({
        repoId: rec.id,
        repoName: rec.name,
        repoRole: listed.repoRole,
        scope: 'runtime/requirements-ledger.json',
        itemCount: ledgerItems.length,
      });
    }

    for (const it of listed.items) {
      candidatePool.push({
        ...it,
        repoId: rec.id,
        repoName: rec.name,
      });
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

function buildRequirementSummary({ rawQuote, problemContext, expectedOutcome, title }) {
  const base = cleanInlinePlain(expectedOutcome || problemContext || rawQuote || title || '');
  if (base.length <= 105) return base;
  return `${base.slice(0, 99).replace(/[，、；：,\s]+$/, '')}…`;
}

function renderRequirementMarkdown({
  id,
  title,
  summary,
  rawQuote = '',
  problemContext = '',
  expectedOutcome = '',
  openQuestions = [],
  demandKind = 'business',
  status = 'captured',
  disposition = 'retained',
  date = new Date().toISOString().slice(0, 10),
}) {
  const fmObj = {
    id,
    title,
    summary,
    status,
    date,
    demand_kind: demandKind,
    disposition,
  };
  const fmYaml = stringifyYaml(fmObj, { lineWidth: 0 }).trim();
  const quoteText = cleanString(rawQuote, 2000) || title;
  const quoteLines = quoteText.split(/\r?\n/).map(l => `> ${l}`).join('\n');
  const contextText = cleanString(problemContext, 4000) || '待补充当前问题处境。';
  const outcomeText = cleanString(expectedOutcome, 4000) || '待补充可验收期望结果。';
  const questionsList = normalizeOpenQuestions(openQuestions);
  const questionsText = questionsList.length > 0
    ? questionsList.map(q => `- ${q}`).join('\n')
    : '- 暂无';

  return [
    '---',
    fmYaml,
    '---',
    '',
    `# ${id} ${title}`,
    '',
    '## 一、用户原话',
    '',
    quoteLines,
    '',
    '## 二、问题处境',
    '',
    contextText,
    '',
    '## 三、期望结果',
    '',
    outcomeText,
    '',
    '## 四、待确认项',
    '',
    questionsText,
    '',
    '## 五、处置安排',
    '',
    `- disposition: ${disposition}`,
    '',
  ].join('\n');
}

async function readRequirementIdPattern(repoReal) {
  try {
    const raw = await readFileContained(repoReal, 'artifact-graph.config.yaml', { encoding: 'utf8' });
    const parsed = parseYaml(raw);
    return parsed?.idPatterns?.requirement || null;
  } catch {
    return null;
  }
}

async function resolveReqExtraSecrets({ extraSecrets = [], homeDir = null, runtimeBaseDir = null } = {}) {
  const bound = await loadBoundCredentialSecrets({ homeDir, runtimeBaseDir }).catch(() => ({ secretLiterals: [] }));
  return [...new Set([
    ...(Array.isArray(extraSecrets) ? extraSecrets : []),
    ...(bound.secretLiterals || []),
  ])];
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
  const idPattern = hasGraphConfig ? await readRequirementIdPattern(repoReal) : null;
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
    status: 'captured',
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

function updateMarkdownDispositionPreservingOriginal(rawMd, {
  disposition,
  reason,
  mergedInto,
  remainingScope,
  nowIso,
}) {
  const normalized = String(rawMd ?? '').replace(/\r\n/g, '\n');
  const { frontmatterRaw, body, hasFrontmatter } = stripYamlFrontmatter(normalized);

  let nextFmBlock = '';
  if (hasFrontmatter) {
    let fmParsed = {};
    try {
      const p = parseYaml(frontmatterRaw);
      if (p && typeof p === 'object' && !Array.isArray(p)) fmParsed = { ...p };
    } catch {}
    fmParsed.disposition = disposition;
    if (disposition === 'merged' && mergedInto) {
      fmParsed.merged_into = mergedInto;
    } else {
      delete fmParsed.merged_into;
    }
    const fmYaml = stringifyYaml(fmParsed, { lineWidth: 0 }).trim();
    nextFmBlock = `---\n${fmYaml}\n---\n`;
  } else {
    nextFmBlock = `---\ndisposition: ${disposition}\n---\n\n`;
  }

  let nextBody = body;
  // 若存在 ## 五、处置安排，仅在当前段落内更新 - disposition: 行（不跨入后续章节）
  if (/^##\s+五、处置安排/m.test(nextBody)) {
    nextBody = nextBody.replace(
      /(^##\s+五、处置安排(?:(?!\n##\s+)[\s\S])*?\n-\s+disposition\s*:\s*)([^\n]*)/m,
      `$1${disposition}`,
    );
  }

  const recordLines = [
    '## 处置记录',
    '',
    `- disposition: ${disposition}`,
    ...(reason ? [`- reason: ${reason}`] : []),
    ...(disposition === 'merged' && mergedInto ? [`- merged_into: ${mergedInto}`] : []),
    ...(remainingScope.length > 0 ? [`- remaining_scope: ${remainingScope.join('、')}`] : []),
    `- updated_at: ${nowIso}`,
  ];
  const recordSection = recordLines.join('\n');

  const existingRecIdx = nextBody.search(/^##\s+处置记录\s*$/m);
  if (existingRecIdx >= 0) {
    const afterHeading = nextBody.slice(existingRecIdx);
    const nextSecRel = afterHeading.slice(1).search(/^##\s+/m);
    const prevRecBlock = nextSecRel >= 0 ? afterHeading.slice(0, nextSecRel + 1) : afterHeading;
    const prevHistory = prevRecBlock
      .split('\n')
      .filter(l => /^-\s+\d{4}-\d{2}-\d{2}T/.test(l.trim()));
    const historyLine = `- ${nowIso} [${disposition}] ${reason || '状态更新'}${disposition === 'merged' && mergedInto ? ` -> ${mergedInto}` : ''}`;
    const combinedSection = `${recordSection}\n${[...prevHistory, historyLine].join('\n')}`;
    nextBody = nextSecRel >= 0
      ? `${nextBody.slice(0, existingRecIdx)}${combinedSection}\n\n${afterHeading.slice(nextSecRel + 1)}`
      : `${nextBody.slice(0, existingRecIdx)}${combinedSection}\n`;
  } else {
    const historyLine = `- ${nowIso} [${disposition}] ${reason || '状态更新'}${disposition === 'merged' && mergedInto ? ` -> ${mergedInto}` : ''}`;
    nextBody = `${nextBody.replace(/\s+$/, '')}\n\n${recordSection}\n${historyLine}\n`;
  }

  return `${nextFmBlock}${nextBody.replace(/^\n+/, '\n')}`;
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
