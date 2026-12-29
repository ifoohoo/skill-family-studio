// @requirement REQ-STUDIO-019
// @feature STU004
// @feature STU006
// @feature STU022
// @scenario S-027
// 单项目仓库全量制品图扫描、契约配对、版本锁核验与测试资产装配

import { lstat, readdir } from 'node:fs/promises';
import { basename, dirname, extname, join, relative } from 'node:path';
import {
  VERSION_LOCK_PATH,
  auditVersionLock,
  isVersionLockIssueBlocking,
  matchesConfiguredArtifactPath,
  scanArtifacts,
  validateGraph,
  validateScenarioPrdLinks,
} from 'artifact-graph';
import { readFileContained, resolveContained } from 'skill-family-harness-node';
import { parse as parseYaml } from 'yaml';
import { DEFAULT_LAYERS } from '../graph-layout.mjs';
import { cleanInlinePlain, extractArtifactBrief, sanitizePublicText } from '../markdown-render.mjs';
import { sortItemsForGuidedReview } from '../review-state.mjs';
import { scanReviewReceipts } from '../rollout-matrix-inspector.mjs';
import { loadRepoCollections } from './collections.mjs';
import {
  CODE_EXT_RE,
  EDGE_LABELS,
  SKIP_DIRS,
  TYPE_LABELS,
  classifyLayer,
  classifyReviewCategory,
  exists,
  extractContractBrief,
} from './shared.mjs';
import { buildRepoTestSuite } from './test-suite.mjs';
import { annotateReviewItemsScope } from './review-scope.mjs';
import { loadRepoSchemaSafe } from './workspace-config.mjs';
import { inspectRepoProfileContext } from '../facets/profile-facets.mjs';
import { isStandaloneContextMetaType } from '../requirements-manager/downstream-render.mjs';
import { isThreeTrackEligible } from '../test-suite-runner/three-track-probe.mjs';
import {
  findDanglingFrontmatterReferences,
  supplementGraphFrontmatterEdges,
} from '../requirements-manager/symmetric-links.mjs';
import { CREATABLE_TYPE_ORDER, pickStatusesForType } from '../requirements-manager/downstream-render.mjs';
import { DEFAULT_FALLBACK_STATUSES, chooseInitialRequirementStatus } from '../requirements-manager/shared.mjs';

function buildSnapshotArtifactMeta(schema, nodes = []) {
  const allConfigTypes = Object.keys(schema?.types || {});
  const orderedTypes = [
    ...CREATABLE_TYPE_ORDER.filter(t => allConfigTypes.includes(t)),
    ...allConfigTypes.filter(t => !CREATABLE_TYPE_ORDER.includes(t)),
  ];
  const seenTypes = new Set();
  const nodeTypeSet = new Set((Array.isArray(nodes) ? nodes : []).map(n => n?.type).filter(Boolean));
  const creatableTypes = [];
  for (const type of orderedTypes) {
    if (seenTypes.has(type)) continue;
    seenTypes.add(type);
    const tc = schema?.types?.[type] || {};
    const paths = Array.isArray(tc.paths) ? tc.paths : [];
    if (!paths.some(p => /\.md$/i.test(String(p)))) continue;
    const statuses = pickStatusesForType(schema, type);
    creatableTypes.push({
      type,
      displayName: tc.displayName || TYPE_LABELS[type] || type,
      statuses,
      defaultStatus: chooseInitialRequirementStatus(statuses),
    });
  }
  if (creatableTypes.length === 0 && nodeTypeSet.size > 0) {
    for (const type of nodeTypeSet) {
      const statuses = pickStatusesForType(schema, type);
      creatableTypes.push({
        type,
        displayName: schema?.types?.[type]?.displayName || TYPE_LABELS[type] || type,
        statuses,
        defaultStatus: chooseInitialRequirementStatus(statuses),
      });
    }
  }
  return {
    creatableTypes,
    allowedStatuses: pickStatusesForType(schema, 'requirement'),
  };
}

async function inspectUnconfiguredRepoOverview(realPath) {
  const sheets = [];
  const docs = [];
  const scripts = [];
  const htmlReports = [];
  let totalFiles = 0;

  const walkOverview = async (absDir, depth = 0) => {
    if (depth > 2 || totalFiles >= 400) return;
    let ents = [];
    try { ents = await readdir(absDir, { withFileTypes: true }); } catch { return; }
    ents.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of ents) {
      if (totalFiles >= 400) break;
      if (ent.name.startsWith('.') || SKIP_DIRS.has(ent.name)) continue;
      const full = join(absDir, ent.name);
      let st;
      try { st = await lstat(full); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        await walkOverview(full, depth + 1);
      } else if (st.isFile()) {
        totalFiles += 1;
        const rel = relative(realPath, full).split('\\').join('/');
        const ext = extname(ent.name).toLowerCase();
        const item = { name: ent.name, path: rel, sizeBytes: st.size };
        if (['.xlsx', '.xls', '.csv'].includes(ext)) {
          if (sheets.length < 20) sheets.push(item);
        } else if (['.md', '.txt'].includes(ext)) {
          if (docs.length < 20) docs.push(item);
        } else if (['.html', '.htm'].includes(ext)) {
          if (htmlReports.length < 20) htmlReports.push(item);
        } else if (CODE_EXT_RE.test(ent.name)) {
          if (scripts.length < 30) scripts.push(item);
        }
      }
    }
  };

  await walkOverview(realPath, 0);
  return {
    totalFiles,
    sheets,
    spreadsheets: sheets,
    docs,
    scripts,
    htmlReports,
    summary: {
      totalFiles,
      sheetCount: sheets.length,
      docCount: docs.length,
      scriptCount: scripts.length,
      htmlReportCount: htmlReports.length,
    },
  };
}

export async function inspectProjectRepo(record, emptyScanDir, { runtimeDir = null, homeDir = null, runtimeBaseDir = null } = {}) {
  if (!(await exists(join(record.realPath, 'artifact-graph.config.yaml')))) {
    const [colResult, unconfiguredOverview, testSuite, profileContext] = await Promise.all([
      loadRepoCollections(record.realPath).catch(() => ({
        archifyDiagrams: [],
        allowedArchifyFiles: new Set(),
        allowedArchifyDirs: new Set(),
        companionPaths: new Set(),
      })),
      inspectUnconfiguredRepoOverview(record.realPath),
      buildRepoTestSuite(record.realPath, [], [], { runtimeDir, homeDir, runtimeBaseDir }),
      inspectRepoProfileContext({ repoReal: record.realPath, configStatus: 'unconfigured', schema: null }).catch(() => null),
    ]);
    const { _extraReadablePaths = [], ...publicTestSuite } = testSuite;
    const unconfCompanionPaths = new Set(colResult.companionPaths ?? []);
    for (const d of unconfiguredOverview.docs || []) unconfCompanionPaths.add(d.path);
    for (const h of unconfiguredOverview.htmlReports || []) unconfCompanionPaths.add(h.path);
    for (const ep of _extraReadablePaths) unconfCompanionPaths.add(ep);
    return {
      publicSnapshot: {
        repoId: record.id,
        repoName: record.name,
        group: record.group,
        groupLabel: record.groupLabel,
        repoRole: record.repoRole,
        repoRoleLabel: record.repoRoleLabel,
        repoTier: record.repoTier,
        repoTierLabel: record.repoTierLabel,
        foundationAlignment: record.foundationAlignment,
        configStatus: 'unconfigured',
        configMessage: '当前目录尚未生成 artifact-graph.config.yaml；请前往「引导向导」选择项目画像或先逆推草稿完成建仓。',
        counts: {
          nodes: 0,
          designNodes: 0,
          edges: 0,
          reviewItems: 0,
          archifyDiagrams: colResult.archifyDiagrams.length,
        },
        layers: DEFAULT_LAYERS,
        versionLock: { present: false, status: 'missing', badgeTone: 'zinc', badgeLabel: '待初始化', issueCount: 0, codeLocksCount: 0 },
        nodes: [],
        edges: [],
        artifactMeta: { creatableTypes: [], allowedStatuses: [...DEFAULT_FALLBACK_STATUSES] },
        categories: [{ id: 'all', label: '全部审阅项', group: 'all', groupLabel: '全部', count: 0 }],
        reviewItems: [],
        archifyDiagrams: colResult.archifyDiagrams,
        unconfiguredOverview,
        testSuite: { ...publicTestSuite, threeTrackEligible: false },
        profileContext,
      },
      contents: new Map(),
      inlineDocs: new Map(),
      companionPaths: unconfCompanionPaths,
      allowedArchifyFiles: colResult.allowedArchifyFiles ?? new Set(),
      allowedArchifyDirs: colResult.allowedArchifyDirs ?? new Set(),
    };
  }
  const { schema, configStatus, configMessage } = await loadRepoSchemaSafe(record.realPath);
  const prefixes = new Set();
  let rootWalk = false;
  for (const def of Object.values(schema.types ?? {})) {
    for (const p of def.paths ?? []) {
      const seg = String(p).replace(/^\.\//, '').split('/')[0];
      if (!seg || /[*?[\]{}]/.test(seg)) rootWalk = true;
      else prefixes.add(seg);
    }
  }
  const contents = new Map();
  async function walk(absDir) {
    let entries;
    try { entries = await readdir(absDir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (SKIP_DIRS.has(e.name) && !prefixes.has(e.name)) continue;
      if (e.isSymbolicLink()) continue;
      const full = join(absDir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile()) {
        const rel = relative(record.realPath, full).split('\\').join('/');
        if (matchesConfiguredArtifactPath(rel, schema)) {
          try { contents.set(rel, await readFileContained(record.realPath, rel, { encoding: 'utf8' })); } catch {}
        }
      }
    }
  }
  if (rootWalk) await walk(record.realPath);
  else {
    await Promise.all([...prefixes].map(async pre => {
      const target = join(record.realPath, pre);
      try {
        const st = await lstat(target);
        if (!st.isSymbolicLink() && st.isDirectory()) await walk(target);
        else if (!st.isSymbolicLink() && st.isFile() && matchesConfiguredArtifactPath(pre, schema)) {
          contents.set(pre, await readFileContained(record.realPath, pre, { encoding: 'utf8' }));
        }
      } catch {}
    }));
  }

  const graph = await scanArtifacts(emptyScanDir, schema, { contents });
  const supplementedEdges = supplementGraphFrontmatterEdges(graph, schema, contents);
  const allGraphEdges = [...(graph.edges || []), ...supplementedEdges];
  const inDeg = new Map(), outDeg = new Map();
  const connectedUids = new Set();
  for (const e of allGraphEdges) {
    outDeg.set(e.from, (outDeg.get(e.from) ?? 0) + 1);
    inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
    connectedUids.add(e.from);
    connectedUids.add(e.to);
  }
  const rawValidationIssues = [
    ...(validateGraph(graph, schema) || []),
    ...(validateScenarioPrdLinks(graph, schema) || []),
    ...findDanglingFrontmatterReferences(graph, schema, contents),
  ];
  const nodeTypeByUid = new Map((graph?.nodes || []).map(nd => [String(nd.uid), nd.type]));
  const validationIssues = rawValidationIssues.filter(i => {
    if (i?.code !== 'CUSTOM_ARTIFACT_ISOLATED' || !i.node) return true;
    const nodeUid = String(i.node);
    if (connectedUids.has(nodeUid)) return false;
    const nodeType = nodeTypeByUid.get(nodeUid) || (nodeUid.includes(':') ? nodeUid.split(':')[0] : '');
    if (isStandaloneContextMetaType(schema, nodeType)) return false;
    return true;
  });
  const isolatedUidSet = new Set(
    validationIssues
      .filter(i => i?.code === 'CUSTOM_ARTIFACT_ISOLATED' && i.node)
      .map(i => String(i.node)),
  );
  const graphNodes = graph.nodes.map(nd => {
    const tc = schema.types?.[nd.type] ?? {};
    const ld = classifyLayer(nd.type, tc.layer);
    const isCode = nd.type === 'test' || nd.type === 'implementation' || CODE_EXT_RE.test(nd.path);
    const ext = extname(nd.path || '').toLowerCase();
    const isMachineContract = !isCode && (ext === '.json' || ext === '.yaml' || ext === '.yml');
    const fileFormat = isCode ? 'code' : (ext === '.json' ? 'json' : (ext === '.yaml' || ext === '.yml' ? 'yaml' : 'markdown'));
    const formatLabel = isMachineContract
      ? (fileFormat === 'yaml' ? 'YAML 数据契约' : 'JSON 数据契约')
      : (isCode ? '代码与验证文件' : 'Markdown 阅读稿');
    const category = classifyReviewCategory(nd.type, ld.id, isMachineContract);
    const typeLabel = tc.displayName || TYPE_LABELS[nd.type] || nd.type;
    const rawContent = contents.get(nd.path) || '';
    let localRaw = rawContent;
    if (rawContent && nd.line && nd.line > 1 && !isMachineContract && !isCode) {
      const sliced = rawContent.split('\n').slice(Math.max(0, nd.line - 1), nd.line + 40).join('\n');
      if (sliced.trim().length > 20) localRaw = sliced;
    }
    const brief = isMachineContract
      ? extractContractBrief(rawContent, nd.title || nd.code, typeLabel, nd.path)
      : extractArtifactBrief({
        rawText: localRaw || rawContent,
        fallbackTitle: nd.title || nd.code,
        code: nd.code,
        typeLabel,
        path: nd.path,
      });
    const cleanNodeTitle = nd.title && !/^[-*#|]/.test(String(nd.title).trim())
      ? cleanInlinePlain(nd.title)
      : brief.title;
    const nodeInDeg = inDeg.get(nd.uid) ?? 0;
    const nodeOutDeg = outDeg.get(nd.uid) ?? 0;
    const isIsolatedNode = !isCode && (
      isolatedUidSet.has(nd.uid)
      || (['requirement', 'user_story', 'feature', 'scenario', 'decision'].includes(nd.type) && nodeInDeg === 0 && nodeOutDeg === 0)
    );
    return {
      uid: nd.uid,
      target: nd.uid,
      type: nd.type,
      typeLabel,
      category,
      layer: ld.id,
      layerOrder: ld.order,
      layerLabel: ld.label,
      code: nd.code,
      title: sanitizePublicText(cleanNodeTitle || nd.code),
      summary: brief.summary,
      path: nd.path,
      line: nd.line,
      status: nd.status ?? nd.attrs?.status ?? null,
      isDesignNode: !isCode,
      isMachineContract,
      fileFormat,
      formatLabel,
      inDegree: nodeInDeg,
      outDegree: nodeOutDeg,
      isIsolated: isIsolatedNode,
    };
  });

  // 对已在 artifact-graph.config.yaml `paths` 中声明但未被内置 parser 转成节点的 JSON/YAML 契约，补齐为受管机器契约节点
  const coveredPaths = new Set(graphNodes.map(n => n.path).filter(Boolean));
  const typeEntries = Object.entries(schema.types ?? {}).sort((a, b) => {
    const score = def => Math.max(...(def?.paths ?? []).map(p => (p.includes('*') ? 0 : 1e5) + p.length - ((p.match(/\*/g) ?? []).length * 1e3)), 0);
    return score(b[1]) - score(a[1]) || a[0].localeCompare(b[0]);
  });
  for (const [rel, rawContent] of [...contents.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (!rel || coveredPaths.has(rel) || CODE_EXT_RE.test(rel)) continue;
    const ext = extname(rel).toLowerCase();
    if (ext !== '.json' && ext !== '.yaml' && ext !== '.yml') continue;
    let matchedType = null;
    let matchedDef = null;
    for (const [tName, tDef] of typeEntries) {
      if (matchesConfiguredArtifactPath(rel, { types: { [tName]: tDef } })) {
        matchedType = tName;
        matchedDef = tDef;
        break;
      }
    }
    if (!matchedType) continue;
    let parsedMeta = null;
    try {
      parsedMeta = ext === '.json' ? JSON.parse(rawContent) : parseYaml(rawContent);
    } catch {}
    const ld = classifyLayer(matchedType, matchedDef?.layer);
    const stemCode = basename(rel, ext);
    const metaObj = parsedMeta && typeof parsedMeta === 'object' && !Array.isArray(parsedMeta) ? parsedMeta : null;
    const code = String(metaObj?.id || metaObj?.code || stemCode);
    const title = String(metaObj?.title || metaObj?.name || basename(rel));
    const typeLabel = matchedDef?.displayName || TYPE_LABELS[matchedType] || matchedType;
    const contractBrief = extractContractBrief(rawContent, title, typeLabel, rel, metaObj);
    const fileFormat = ext === '.json' ? 'json' : 'yaml';
    const uid = `${matchedType}:${code}:${rel}`;
    graphNodes.push({
      uid,
      target: uid,
      type: matchedType,
      typeLabel,
      category: 'contracts',
      layer: ld.id,
      layerOrder: ld.order,
      layerLabel: ld.label,
      code,
      title: sanitizePublicText(title),
      summary: contractBrief.summary,
      path: rel,
      line: 1,
      status: metaObj?.status ? String(metaObj.status) : null,
      isDesignNode: true,
      isMachineContract: true,
      fileFormat,
      formatLabel: fileFormat === 'yaml' ? 'YAML 数据契约' : 'JSON 数据契约',
      inDegree: 0,
      outDegree: 0,
    });
  }

  const relSem = schema.relationSemantics ?? {};
  const edges = allGraphEdges.map(e => ({
    from: e.from,
    to: e.to,
    kind: e.kind,
    kindLabel: relSem[e.kind]?.label || EDGE_LABELS[e.kind] || e.kind,
    sourcePath: e.sourcePath,
    sourceLine: e.sourceLine,
  }));

  const colResult = await loadRepoCollections(record.realPath).catch(() => ({
    studioCfg: null,
    extraItems: [],
    archifyDiagrams: [],
    allowedArchifyFiles: new Set(),
    allowedArchifyDirs: new Set(),
    lifecycleDocPaths: new Set(),
  }));

  const lockExists = await exists(join(record.realPath, VERSION_LOCK_PATH));
  let versionLock = { present: lockExists, status: 'missing', badgeTone: 'zinc', badgeLabel: '未建追溯锁', issueCount: 0, codeLocksCount: 0 };
  if (lockExists) {
    try {
      const audit = await auditVersionLock(record.realPath, VERSION_LOCK_PATH, graph, schema);
      const blockingCount = (audit.issues ?? []).filter(i => isVersionLockIssueBlocking(i, { strictMissingLock: true })).length;
      const totalAll = (audit.totalLocks ?? 0) + (audit.totalArtifactRelationLocks ?? 0);
      const freshAll = (audit.fresh ?? 0) + (audit.artifactRelationFresh ?? 0);
      const ok = blockingCount === 0 && (audit.issues ?? []).length === 0;
      const compactIssues = (audit.issues ?? []).slice(0, 120).map(i => ({
        code: i?.code || '',
        path: i?.path || i?.filePath || null,
        sourcePath: i?.sourcePath || null,
        targetPath: i?.targetPath || null,
        node: i?.node || i?.uid || i?.target || null,
      }));
      versionLock = {
        present: true,
        status: ok ? 'fresh' : 'stale',
        badgeTone: ok ? 'emerald' : (blockingCount > 0 ? 'rose' : 'amber'),
        badgeLabel: ok ? (totalAll > 0 ? `追溯锁已对齐 (${freshAll}/${totalAll})` : '追溯锁已就绪') : `追溯锁待同步 (${audit.issues.length})`,
        issueCount: (audit.issues ?? []).length,
        codeLocksCount: audit.totalLocks ?? 0,
        relationLocksCount: audit.totalArtifactRelationLocks ?? 0,
        issues: compactIssues,
      };
    } catch {
      versionLock = { present: true, status: 'diagnostic', badgeTone: 'amber', badgeLabel: '追溯锁待核实', issueCount: 0, codeLocksCount: 0 };
    }
  }

  const designGraphNodes = graphNodes.filter(n => n.isDesignNode);
  const allReviewItems = [
    ...(designGraphNodes.length ? designGraphNodes : graphNodes),
    ...colResult.extraItems,
  ];

  // 自动配对同源 Markdown 文稿与 JSON/YAML 数据契约，支持正文顶栏一键互跳；图谱未收录时安全受控探测磁盘派生人读文稿
  const companionPaths = new Set(colResult.lifecycleDocPaths ?? []);
  const humanItems = allReviewItems.filter(i => !i.isMachineContract && i.path);
  const contractItems = allReviewItems.filter(i => i.isMachineContract && i.path);
  const GENERIC_CONTRACT_STEMS = new Set(['source', 'original', 'story-source.candidate', 'index', 'readme', 'coverage', 'reading']);
  const stemOf = p => basename(String(p || ''), extname(String(p || ''))).toLowerCase();
  const normCodeToken = v => {
    const m = /(REQ-\d+|DM-\d+|US-[A-Z]+-\d+|SPEC-[A-Z0-9-]+|LC-\d+)/i.exec(String(v || ''));
    return m ? m[1].toLowerCase() : '';
  };
  const findCompanion = (srcItem, candidates) => {
    const srcStem = stemOf(srcItem.path);
    const srcDir = dirname(String(srcItem.path || ''));
    const srcCode = String(srcItem.code || '').toLowerCase();
    const srcToken = normCodeToken(srcItem.code || srcStem);
    return candidates.find(c => dirname(String(c.path || '')) === srcDir && stemOf(c.path) === srcStem)
      || (!GENERIC_CONTRACT_STEMS.has(srcStem) && srcStem.length >= 2
        ? candidates.find(c => stemOf(c.path) === srcStem)
        : null)
      || (srcCode ? candidates.find(c => String(c.code || '').toLowerCase() === srcCode) : null)
      || (srcToken ? candidates.find(c => normCodeToken(c.code || c.path) === srcToken) : null)
      || null;
  };
  const buildDiskCompanionCandidates = cItem => {
    const cleanP = String(cItem.path || '').replace(/\\/g, '/').replace(/^\.\//, '');
    const relDir = dirname(cleanP);
    const dirPrefix = relDir === '.' ? '' : `${relDir}/`;
    const stem = basename(cleanP, extname(cleanP));
    const baseLower = basename(cleanP).toLowerCase();
    const out = [];
    out.push(`${dirPrefix}${stem}.md`);
    if (GENERIC_CONTRACT_STEMS.has(stem.toLowerCase()) || baseLower === 'story-source.candidate.json') {
      for (const name of ['article.md', 'article.edited.md', 'article.candidate.md', 'README.md', 'index.md']) {
        out.push(`${dirPrefix}${name}`);
      }
      if (relDir !== '.') {
        const parentDir = dirname(relDir);
        const parentPrefix = parentDir === '.' ? '' : `${parentDir}/`;
        out.push(`${parentPrefix}${basename(relDir)}.md`);
        if (cItem.code && !/[\\/]/.test(cItem.code)) out.push(`${parentPrefix}${cItem.code}.md`);
      }
    }
    const tok = normCodeToken(cItem.code || stem);
    if (tok) {
      const upper = tok.toUpperCase();
      if (relDir !== '.') {
        const parentDir = dirname(relDir);
        const parentPrefix = parentDir === '.' ? '' : `${parentDir}/`;
        out.push(`${parentPrefix}${upper}.md`);
      }
      out.push(`artifacts/requirements/${upper}.md`, `artifacts/domain-models/${upper}.md`);
    }
    return [...new Set(out)].filter(p => p && !p.startsWith('/') && !p.split('/').includes('..') && p.endsWith('.md'));
  };

  for (const cItem of contractItems) {
    let peer = findCompanion(cItem, humanItems);
    if (!peer) {
      for (const candRel of buildDiskCompanionCandidates(cItem)) {
        const existingHuman = humanItems.find(h => h.path === candRel);
        if (existingHuman) {
          peer = existingHuman;
          break;
        }
        try {
          const candAbs = await resolveContained(record.realPath, candRel);
          const st = await lstat(candAbs);
          if (!st.isFile() || st.isSymbolicLink()) continue;
          const mdRaw = await readFileContained(record.realPath, candRel, { encoding: 'utf8' });
          const mdBrief = extractArtifactBrief({
            rawText: mdRaw,
            fallbackTitle: `${cItem.code || basename(candRel, '.md')} 人读说明`,
            code: cItem.code || basename(candRel, '.md'),
            typeLabel: `${cItem.typeLabel || TYPE_LABELS[cItem.type] || cItem.type} | 人读文稿`,
            path: candRel,
          });
          const safeUid = `companion:${cItem.type}:${candRel.replace(/[^A-Za-z0-9_.:/#-]+/g, '_')}`;
          const peerItem = {
            uid: safeUid,
            target: safeUid,
            type: cItem.type,
            typeLabel: `${cItem.typeLabel || TYPE_LABELS[cItem.type] || cItem.type} | 人读文稿`,
            category: classifyReviewCategory(cItem.type, cItem.layer, false),
            layer: cItem.layer,
            layerOrder: cItem.layerOrder,
            layerLabel: cItem.layerLabel,
            code: cItem.code || basename(candRel, '.md'),
            title: sanitizePublicText(mdBrief.title),
            summary: mdBrief.summary,
            path: candRel,
            line: 1,
            status: cItem.status ?? null,
            isDesignNode: true,
            isMachineContract: false,
            isCompanionDoc: true,
            fileFormat: 'markdown',
            formatLabel: 'Markdown 阅读稿',
            inDegree: 0,
            outDegree: 0,
          };
          humanItems.push(peerItem);
          allReviewItems.push(peerItem);
          companionPaths.add(candRel);
          peer = peerItem;
          break;
        } catch {}
      }
    }
    if (peer) {
      cItem.pairedUid = peer.uid;
      cItem.pairedPath = peer.path;
      cItem.pairedTitle = peer.title;
      cItem.pairedFormat = 'markdown';
      if (!peer.pairedUid) {
        peer.pairedUid = cItem.uid;
        peer.pairedPath = cItem.path;
        peer.pairedTitle = cItem.title;
        peer.pairedFormat = cItem.fileFormat || 'json';
      }
    }
  }
  const sortedReviewItems = sortItemsForGuidedReview(allReviewItems);
  const graphNodeByUid = new Map(graphNodes.map(n => [n.uid, n]));
  for (const item of sortedReviewItems) {
    if (item.pairedUid && (graphNodeByUid.has(item.pairedUid) || item.pairedPath)) {
      const gn = graphNodeByUid.get(item.uid);
      if (gn) {
        gn.pairedUid = item.pairedUid;
        gn.pairedPath = item.pairedPath;
        gn.pairedTitle = item.pairedTitle;
        gn.pairedFormat = item.pairedFormat;
      }
    }
  }

  const reviewReceiptsRes = await scanReviewReceipts(record.realPath, {
    files: allReviewItems
      .filter(it => it?.path)
      .map(it => ({ relPath: String(it.path).replace(/\\/g, '/').replace(/^\.\//, ''), typeKey: it.type || it.category || '' })),
  }).catch(() => null);
  const receiptByPath = reviewReceiptsRes?.itemReceiptsByPath || {};
  for (const item of sortedReviewItems) {
    const normPath = String(item.path || '').replace(/\\/g, '/').replace(/^\.\//, '');
    if (normPath && receiptByPath[normPath]) {
      item.independentReview = receiptByPath[normPath];
      const gn = graphNodeByUid.get(item.uid);
      if (gn) gn.independentReview = receiptByPath[normPath];
    }
  }
  for (const rFile of (reviewReceiptsRes?.reviewFiles || [])) {
    companionPaths.add(rFile);
  }
  const independentReviewSummary = reviewReceiptsRes
    ? {
        totalReceipts: Array.isArray(reviewReceiptsRes.receipts) ? reviewReceiptsRes.receipts.length : (reviewReceiptsRes.reviewFiles?.length || 0),
        passingReceipts: reviewReceiptsRes.passingReviewCount || 0,
        failedReceipts: reviewReceiptsRes.failedReviewFileCount || 0,
        matchedTargets: reviewReceiptsRes.matchedAllCount || 0,
        driftedTargets: reviewReceiptsRes.driftCount || 0,
        failedTargets: reviewReceiptsRes.failedTargetCount || 0,
        receipts: reviewReceiptsRes.receipts || [],
      }
    : {
        totalReceipts: 0,
        passingReceipts: 0,
        failedReceipts: 0,
        matchedTargets: 0,
        driftedTargets: 0,
        failedTargets: 0,
        receipts: [],
      };

  const inlineDocs = new Map();
  for (const item of colResult.extraItems) {
    if (item.inlineDoc) inlineDocs.set(item.uid, item.inlineDoc);
  }
  const rawPublicItems = sortedReviewItems.map(({ inlineDoc: _omit, ...rest }) => rest);
  const { reviewItems: publicItems, reviewScopeSummary } = await annotateReviewItemsScope({
    repoReal: record.realPath,
    reviewItems: rawPublicItems,
    contents,
    versionLock,
    validationIssues,
  });

  // 按阅读任务主次分组与排序分类胶囊
  const catDefs = [
    { id: 'stories', label: '理解诉求 — 用户故事', group: 'primary', groupLabel: '首要阅读' },
    { id: 'lc_explanations', label: '生命周期讲解 (LC)', group: 'primary', groupLabel: '首要阅读' },
    { id: 'us_stories', label: '原始需求故事 (US)', group: 'primary', groupLabel: '首要阅读' },
    { id: 'gap_resolutions', label: '差异承接决议', group: 'primary', groupLabel: '首要阅读' },
    { id: 'requirements', label: '核对进展 — 需求总纲', group: 'primary', groupLabel: '首要阅读' },
    { id: 'scenarios', label: '细看行为 — 场景剧本', group: 'primary', groupLabel: '首要阅读' },
    { id: 'domain', label: '领域与决策', group: 'supporting', groupLabel: '关联依据' },
    { id: 'business_articles', label: '业务专题文稿', group: 'supporting', groupLabel: '关联依据' },
    { id: 'architecture', label: '架构与规格', group: 'supporting', groupLabel: '关联依据' },
    { id: 'verification', label: '测试与实现追溯', group: 'supporting', groupLabel: '关联依据' },
    { id: 'contracts', label: '结构化数据契约 (.json/.yaml)', group: 'contracts', groupLabel: '结构化数据契约（供脚本校验）' },
  ];
  const categories = [
    { id: 'all', label: '全部审阅项', group: 'all', groupLabel: '全部', count: publicItems.length },
    ...catDefs
      .map(c => ({ ...c, count: publicItems.filter(i => i.category === c.id).length }))
      .filter(c => c.count > 0),
  ];

  const testSuiteRaw = await buildRepoTestSuite(record.realPath, graphNodes, edges, { runtimeDir, homeDir, runtimeBaseDir });
  const { _extraReadablePaths = [], ...publicTestSuite } = testSuiteRaw;
  for (const ep of _extraReadablePaths) companionPaths.add(ep);

  const isolatedNodes = graphNodes
    .filter(n => n.isIsolated)
    .map(n => ({
      uid: n.uid,
      id: n.code,
      type: n.type,
      typeLabel: n.typeLabel,
      title: n.title,
      path: n.path,
    }));
  const normalizedValidationIssues = validationIssues
    .map(it => ({
      code: it.code,
      severity: it.severity || 'error',
      message: sanitizePublicText(it.message || ''),
      path: sanitizePublicText(it.path || ''),
      node: it.node || null,
    }))
    .slice(0, 60);
  const graphErrorCount = normalizedValidationIssues.filter(i => i.severity === 'error').length;
  const graphWarningCount = normalizedValidationIssues.filter(i => i.severity !== 'error').length;
  const profileContext = await inspectRepoProfileContext({
    repoReal: record.realPath,
    configStatus,
    schema,
  }).catch(() => null);
  const threeTrackEligible = await isThreeTrackEligible(record.realPath, profileContext).catch(() => false);

  return {
    publicSnapshot: {
      repoId: record.id,
      repoName: record.name,
      group: record.group,
      groupLabel: record.groupLabel,
      repoRole: record.repoRole,
      repoRoleLabel: record.repoRoleLabel,
      repoTier: record.repoTier,
      repoTierLabel: record.repoTierLabel,
      foundationAlignment: record.foundationAlignment,
      configStatus,
      configMessage,
      counts: {
        nodes: graphNodes.length,
        designNodes: designGraphNodes.length,
        edges: edges.length,
        reviewItems: publicItems.length,
        archifyDiagrams: colResult.archifyDiagrams.length,
        isolatedNodes: isolatedNodes.length,
      },
      layers: DEFAULT_LAYERS,
      versionLock,
      graphValidation: {
        isolatedCount: isolatedNodes.length,
        isolatedNodes,
        errorCount: graphErrorCount,
        warningCount: graphWarningCount,
        issues: normalizedValidationIssues,
      },
      nodes: graphNodes,
      edges,
      artifactMeta: buildSnapshotArtifactMeta(schema, graphNodes),
      categories,
      reviewItems: publicItems,
      reviewScopeSummary,
      independentReviewSummary,
      archifyDiagrams: colResult.archifyDiagrams,
      testSuite: { ...publicTestSuite, threeTrackEligible: Boolean(threeTrackEligible) },
      profileContext,
    },
    contents,
    inlineDocs,
    companionPaths,
    allowedArchifyFiles: colResult.allowedArchifyFiles,
    allowedArchifyDirs: colResult.allowedArchifyDirs,
  };
}
