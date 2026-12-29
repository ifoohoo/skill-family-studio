// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// @requirement REQ-STUDIO-026
// @feature STU027
// @scenario S-032
// 仓库下游制品元数据探测与多制品草案预览（双向边对称推理 + 内存图谱预检）

import { createHash } from 'node:crypto';
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve } from 'node:path';
import {
  matchesConfiguredArtifactPath,
  scanArtifacts,
  validateGraph,
  validateScenarioPrdLinks,
} from 'artifact-graph';
import { readFileContained } from 'skill-family-harness-node';
import { loadRepoSchemaSafe } from '../ecosystem/workspace-config.mjs';
import { cleanString } from '../review-state.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import {
  DEFAULT_FALLBACK_STATUSES,
  chooseInitialRequirementStatus,
  existsNonSymlink,
  makeHttpError,
  normalizeStringList,
  resolveReqExtraSecrets,
} from './shared.mjs';
import { updateMarkdownFrontmatterFields } from './markdown-codec.mjs';
import {
  MAX_ARTIFACT_CONTENT_CHARS,
  buildUnifiedLineDiff,
  buildUpdateAndDeprecatePlanItem,
  issuePreviewToken,
} from './draft-patch-engine.mjs';
import {
  CREATABLE_TYPE_ORDER,
  allocateNextArtifactIdForType,
  buildArtifactRelPath,
  findConfiguredRelationField,
  inferDirFromPaths,
  isEdgePermitted,
  isStandaloneContextMetaType,
  pickStatusesForType,
  renderDownstreamArtifactMarkdown,
  splitRelationFieldsStorage,
  validateSafeCustomArtifactId,
} from './downstream-render.mjs';
import { supplementGraphFrontmatterEdges } from './symmetric-links.mjs';

const SKIP_SCAN_DIRS = new Set(['.git', 'node_modules', 'dist', '.next', 'coverage', '.venv', 'build']);

export async function loadSchemaSafe(repoReal) {
  const cfgPath = join(repoReal, 'artifact-graph.config.yaml');
  if (!(await existsNonSymlink(cfgPath))) return null;
  const { schema } = await loadRepoSchemaSafe(repoReal);
  return schema;
}

async function readAllTrackedMarkdownContents(repoReal, schema, overlayReal = null) {
  const contents = new Map();
  async function walk(rootBase) {
    async function walkDir(cur) {
      let entries = [];
      try { entries = await readdir(cur, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (SKIP_SCAN_DIRS.has(e.name) || e.isSymbolicLink()) continue;
        const abs = join(cur, e.name);
        if (e.isDirectory()) await walkDir(abs);
        else if (e.isFile()) {
          const rel = relative(rootBase, abs).split('\\').join('/');
          if (matchesConfiguredArtifactPath(rel, schema)) {
            try {
              contents.set(rel, await readFileContained(rootBase, rel, { encoding: 'utf8' }));
            } catch {}
          }
        }
      }
    }
    await walkDir(rootBase);
  }
  await walk(repoReal);
  if (overlayReal && overlayReal !== repoReal) await walk(overlayReal);
  return contents;
}

export async function scanRepoGraphSafe(repoReal, schema, overlayReal = null) {
  const contents = await readAllTrackedMarkdownContents(repoReal, schema, overlayReal);
  const scanTmp = await mkdtemp(join(tmpdir(), 'sfs-ds-scan-'));
  try {
    const graph = await scanArtifacts(scanTmp, schema, { contents });
    return { graph, contents };
  } finally {
    await rm(scanTmp, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * 读取仓库 artifact-graph.config.yaml 中的可新建下游制品类型、下个可用编号、允许状态列表与现有节点清单。
 */
export async function inspectRepoArtifactMeta({ repoRecord, draftFilesOverlayDir = null } = {}) {
  if (!repoRecord?.realPath) {
    throw makeHttpError(400, '缺少有效的目标仓库记录。', 'INVALID_REPO');
  }
  const repoReal = await realpath(resolve(String(repoRecord.realPath))).catch(() => resolve(String(repoRecord.realPath)));
  const overlayReal = draftFilesOverlayDir
    ? await realpath(resolve(String(draftFilesOverlayDir))).catch(() => null)
    : null;
  const schema = await loadSchemaSafe(repoReal);
  if (!schema) {
    return {
      ok: true,
      configured: false,
      creatableTypes: [],
      existingArtifactsByType: {},
      allowedStatuses: [...DEFAULT_FALLBACK_STATUSES],
      relationFields: {},
      allowedEdges: [],
    };
  }

  const { graph } = await scanRepoGraphSafe(repoReal, schema, overlayReal);
  const byType = {};
  for (const node of graph.nodes || []) {
    if (!byType[node.type]) byType[node.type] = [];
    byType[node.type].push({
      uid: node.uid,
      id: node.code,
      code: node.code,
      type: node.type,
      title: String(node.title || node.code),
      status: node.status || null,
      path: node.path || '',
    });
  }

  const allConfigTypes = Object.keys(schema.types || {});
  const orderedTypes = [
    ...CREATABLE_TYPE_ORDER.filter(t => allConfigTypes.includes(t)),
    ...allConfigTypes.filter(t => !CREATABLE_TYPE_ORDER.includes(t)),
  ];

  const creatableTypes = [];
  for (const type of orderedTypes) {
    const tc = schema.types?.[type] || {};
    const paths = Array.isArray(tc.paths) ? tc.paths : [];
    if (!paths.some(p => /\.md$/i.test(String(p)))) continue;
    const existingList = byType[type] || [];
    const idPattern = schema.idPatterns?.[type] || null;
    const statuses = pickStatusesForType(schema, type);
    const nextId = allocateNextArtifactIdForType(
      type,
      existingList.map(it => it.id),
      idPattern,
      repoRecord.name || basename(repoReal),
    );
    creatableTypes.push({
      type,
      displayName: tc.displayName || type,
      dirBase: inferDirFromPaths(type, paths),
      idPattern,
      nextAutoId: nextId,
      statuses,
      defaultStatus: chooseInitialRequirementStatus(statuses),
      relationFields: Array.isArray(schema.relationFields?.[type]) ? schema.relationFields[type] : [],
      existingCount: existingList.length,
    });
  }

  return {
    ok: true,
    configured: true,
    creatableTypes,
    existingArtifactsByType: byType,
    allowedStatuses: pickStatusesForType(schema, 'requirement'),
    relationFields: schema.relationFields && typeof schema.relationFields === 'object' ? schema.relationFields : {},
    allowedEdges: Array.isArray(schema.allowedEdges) ? schema.allowedEdges : [],
  };
}

/**
 * 预览多制品新建/拆解草案：解析自动编号与相对引用、计算双向对称关联修改及内存 validateGraph 预检结果。
 */
export async function buildMultiArtifactDraftPreview({
  repoRecord,
  draftFilesOverlayDir = null,
  draft = {},
  extraSecrets = [],
  homeDir = null,
  runtimeBaseDir = null,
  serverProvenanceBinding = null,
} = {}) {
  if (!repoRecord?.realPath) {
    throw makeHttpError(400, '缺少有效的目标仓库记录。', 'INVALID_REPO');
  }
  const mergedSecrets = await resolveReqExtraSecrets({ extraSecrets, homeDir, runtimeBaseDir });
  const maskText = val => maskSensitiveLiterals(String(val ?? ''), { extraSecrets: mergedSecrets });

  const repoReal = await realpath(resolve(String(repoRecord.realPath))).catch(() => resolve(String(repoRecord.realPath)));
  const overlayReal = draftFilesOverlayDir
    ? await realpath(resolve(String(draftFilesOverlayDir))).catch(() => null)
    : null;
  const schema = await loadSchemaSafe(repoReal);
  if (!schema) {
    throw makeHttpError(400, '当前目录未配置 artifact-graph.config.yaml，请先初始化制品图谱配置。', 'REPO_UNCONFIGURED');
  }

  const rawItems = Array.isArray(draft?.artifacts) ? draft.artifacts : [];
  if (rawItems.length === 0) {
    throw makeHttpError(400, '草案中至少需要包含 1 项待创建制品。', 'EMPTY_DRAFT');
  }
  if (rawItems.length > 20) {
    throw makeHttpError(400, '单次最多创建 20 项草案制品，请分批应用。', 'TOO_MANY_ARTIFACTS');
  }

  const { graph, contents } = await scanRepoGraphSafe(repoReal, schema, overlayReal);
  const nodeByUid = new Map();
  const nodeByCodeAndType = new Map();
  const nodeByCode = new Map();
  const idsByType = new Map();

  for (const nd of graph.nodes || []) {
    nodeByUid.set(nd.uid, nd);
    nodeByCodeAndType.set(`${nd.type}:${nd.code}`, nd);
    if (!nodeByCode.has(nd.code)) nodeByCode.set(nd.code, nd);
    if (!idsByType.has(nd.type)) idsByType.set(nd.type, []);
    idsByType.get(nd.type).push(nd.code);
  }

  const defaultDesignDoc = (graph.nodes || []).find(n => n.type === 'design')?.code || null;
  const draftDescriptors = [];
  const patchPlanFiles = [];

  for (let idx = 0; idx < rawItems.length; idx += 1) {
    const item = rawItems[idx];
    if (!item || typeof item !== 'object') continue;
    const action = cleanString(item.action || 'create', 40).toLowerCase();
    if (action === 'update' || action === 'deprecate') {
      const planItem = buildUpdateAndDeprecatePlanItem({ schema, graph, contents, item, maskText });
      patchPlanFiles.push(planItem);
      continue;
    }
    if (action !== 'create') {
      throw makeHttpError(400, `第 ${idx + 1} 项草案制品包含不支持的操作类型 "${action}"。`, 'UNSUPPORTED_DRAFT_ACTION');
    }

    const rawContent = String(item.content ?? item.body ?? '');
    if (rawContent.length > MAX_ARTIFACT_CONTENT_CHARS) {
      throw makeHttpError(400, '单篇制品正文超过 120000 字符上限，已拒绝静默截断。', 'CONTENT_TOO_LONG');
    }

    const type = cleanString(item.type, 60).toLowerCase();
    const tc = schema.types?.[type];
    if (!tc || !Array.isArray(tc.paths) || !tc.paths.some(p => /\.md$/i.test(String(p)))) {
      throw makeHttpError(400, `当前仓库不支持在线新建类型为 "${type}" 的 Markdown 制品。`, 'UNSUPPORTED_ARTIFACT_TYPE');
    }
    const title = maskText(cleanString(item.title, 300)).trim();
    if (!title) {
      throw makeHttpError(400, `第 ${idx + 1} 项草案制品缺少标题 title。`, 'MISSING_TITLE');
    }
    const typePool = idsByType.get(type) || [];
    const normalizedPool = type === 'e2e_test'
      ? typePool.map(x => (String(x || '').includes(':') ? String(x).split(':')[0].trim() : String(x || '').trim())).filter(Boolean)
      : typePool;
    const existingSet = new Set(normalizedPool);
    const idPattern = schema.idPatterns?.[type] || null;
    const customId = validateSafeCustomArtifactId(item.customId ?? item.id, idPattern, existingSet, { type });
    const assignedId = customId || allocateNextArtifactIdForType(
      type,
      normalizedPool,
      idPattern,
      repoRecord.name || basename(repoReal),
    );
    typePool.push(assignedId);
    idsByType.set(type, typePool);

    const allowedStatuses = type === 'e2e_test'
      ? ['planned', 'active', 'done', 'deprecated']
      : pickStatusesForType(schema, type);
    const reqStatus = cleanString(item.status, 60);
    const status = reqStatus && allowedStatuses.includes(reqStatus)
      ? reqStatus
      : (type === 'e2e_test' ? 'planned' : chooseInitialRequirementStatus(allowedStatuses));
    const relPath = buildArtifactRelPath(type, assignedId, title, inferDirFromPaths(type, tc.paths));
    const alias = cleanString(item.alias || item.refKey || `$${idx}`, 80);

    draftDescriptors.push({
      index: idx,
      alias,
      type,
      typeLabel: tc.displayName || type,
      id: assignedId,
      uid: `${type}:${assignedId}`,
      reviewUid: type === 'e2e_test' ? `e2e_test:${assignedId}:TC-001` : `${type}:${assignedId}`,
      title,
      status,
      summary: maskText(cleanString(item.summary, 1000)),
      content: maskText(cleanString(rawContent, MAX_ARTIFACT_CONTENT_CHARS)),
      acceptanceCriteria: Array.isArray(item.acceptanceCriteria)
        ? item.acceptanceCriteria.map(x => maskText(cleanString(x, 400))).filter(Boolean)
        : [],
      relPath,
      rawLinks: item.links && typeof item.links === 'object' ? item.links : {},
      autoLinkDesign: item.autoLinkDesign !== false,
    });
  }

  const resolveLinkToken = (rawToken, preferredType = null) => {
    const clean = cleanString(rawToken, 120);
    if (!clean) return null;
    if (/^\$\d+$/.test(clean)) {
      const idx = Number.parseInt(clean.slice(1), 10);
      const byIndex = draftDescriptors.find(d => d.index === idx) || draftDescriptors[idx];
      if (byIndex) return { ...byIndex, isDraft: true };
    }
    const byAlias = draftDescriptors.find(d => d.alias === clean);
    if (byAlias) return { ...byAlias, isDraft: true };
    const byDraftUid = draftDescriptors.find(d => d.uid === clean || (d.id === clean && (!preferredType || d.type === preferredType)));
    if (byDraftUid) return { ...byDraftUid, isDraft: true };
    if (preferredType && nodeByCodeAndType.has(`${preferredType}:${clean}`)) {
      const n = nodeByCodeAndType.get(`${preferredType}:${clean}`);
      return { id: n.code, uid: n.uid, type: n.type, path: n.path, isDraft: false };
    }
    if (nodeByUid.has(clean)) {
      const n = nodeByUid.get(clean);
      return { id: n.code, uid: n.uid, type: n.type, path: n.path, isDraft: false };
    }
    if (nodeByCode.has(clean)) {
      const n = nodeByCode.get(clean);
      return { id: n.code, uid: n.uid, type: n.type, path: n.path, isDraft: false };
    }
    return null;
  };

  const draftRelationMap = new Map(draftDescriptors.map(d => [d.uid, {}]));
  const existingPatchMap = new Map();

  const addDirectedEdge = (fromNode, toNode) => {
    if (!fromNode || !toNode || fromNode.uid === toNode.uid) return;
    if (!isEdgePermitted(schema, fromNode.type, toNode.type)) return;
    const fieldName = findConfiguredRelationField(schema, fromNode.type, toNode.type);
    if (!fieldName) return;

    if (fromNode.isDraft !== false && draftRelationMap.has(fromNode.uid)) {
      const relObj = draftRelationMap.get(fromNode.uid);
      if (!Array.isArray(relObj[fieldName])) relObj[fieldName] = [];
      if (!relObj[fieldName].includes(toNode.id)) relObj[fieldName].push(toNode.id);
      return;
    }

    if (fromNode.path && contents.has(fromNode.path)) {
      let patch = existingPatchMap.get(fromNode.path);
      if (!patch) {
        patch = {
          path: fromNode.path,
          uid: fromNode.uid,
          id: fromNode.id,
          type: fromNode.type,
          title: cleanString(nodeByUid.get(fromNode.uid)?.title || fromNode.id, 200),
          fields: {},
        };
        existingPatchMap.set(fromNode.path, patch);
      }
      if (!Array.isArray(patch.fields[fieldName])) patch.fields[fieldName] = [];
      if (!patch.fields[fieldName].includes(toNode.id)) patch.fields[fieldName].push(toNode.id);
    }
  };

  const registerPair = (nodeA, nodeB) => {
    addDirectedEdge(nodeA, nodeB);
    // P1-8: e2e_test 仅建立正向验证/引用边，不反向改写 scenario/feature 文件
    if (nodeA?.type === 'e2e_test' || nodeB?.type === 'e2e_test') return;
    addDirectedEdge(nodeB, nodeA);
  };

  const relationFieldIssues = [];
  const pushRelationIssue = (desc, targetType, fieldKey, message) => {
    const key = `${desc.uid}|${targetType}|${fieldKey}`;
    if (relationFieldIssues.some(iss => iss._dedupeKey === key)) return;
    relationFieldIssues.push({
      _dedupeKey: key,
      code: 'UNSUPPORTED_RELATION_FIELD',
      severity: 'warning',
      node: desc.uid,
      path: desc.relPath || '',
      targetType,
      field: fieldKey,
      message,
    });
  };
  const knownLinkKeys = new Set([
    'requirements', 'parentRequirement', 'parent_requirement',
    'stories', 'userStories', 'related_stories',
    'features', 'related_features',
    'scenarios', 'related_scenarios',
    'decisions', 'related_decisions',
    'designDocs', 'design_docs', 'related_design_docs',
    'domainModels', 'domain_models', 'related_domain_models',
    'apiContracts', 'api_contracts', 'related_api_contracts',
    'uiContracts', 'ui_contracts', 'related_ui_contracts',
    'cliContracts', 'cli_contracts', 'related_cli_contracts',
    'dataContracts', 'data_contracts', 'related_data_contracts',
    'skills', 'agentSkills', 'related_skills',
    'testPlans', 'related_tests', 'related_test_plans',
    'specs', 'carried_into',
  ]);
  const pairCanLink = (fromType, toType) => {
    const forward = isEdgePermitted(schema, fromType, toType) && Boolean(findConfiguredRelationField(schema, fromType, toType));
    if (fromType === 'e2e_test' || toType === 'e2e_test') return forward;
    const reverse = isEdgePermitted(schema, toType, fromType) && Boolean(findConfiguredRelationField(schema, toType, fromType));
    return forward || reverse;
  };

  for (const desc of draftDescriptors) {
    const links = desc.rawLinks || {};
    const groupSpecs = [
      ['requirement', normalizeStringList(links.requirements ?? links.parentRequirement ?? links.parent_requirement)],
      ['user_story', normalizeStringList(links.stories ?? links.userStories ?? links.related_stories)],
      ['feature', normalizeStringList(links.features ?? links.related_features)],
      ['scenario', normalizeStringList(links.scenarios ?? links.related_scenarios)],
      ['decision', normalizeStringList(links.decisions ?? links.related_decisions)],
      ['design', normalizeStringList(links.designDocs ?? links.design_docs ?? links.related_design_docs)],
      ['domain_model', normalizeStringList(links.domainModels ?? links.domain_models ?? links.related_domain_models)],
      ['api_contract', normalizeStringList(links.apiContracts ?? links.api_contracts ?? links.related_api_contracts)],
      ['ui_contract', normalizeStringList(links.uiContracts ?? links.ui_contracts ?? links.related_ui_contracts)],
      ['cli_contract', normalizeStringList(links.cliContracts ?? links.cli_contracts ?? links.related_cli_contracts)],
      ['data_contract', normalizeStringList(links.dataContracts ?? links.data_contracts ?? links.related_data_contracts)],
      ['agent_skill', normalizeStringList(links.skills ?? links.agentSkills ?? links.related_skills)],
      ['skill_test_plan', normalizeStringList(links.testPlans ?? links.related_tests ?? links.related_test_plans)],
      ['spec', normalizeStringList(links.specs ?? links.carried_into)],
    ];
    for (const [rawKey, rawVal] of Object.entries(links)) {
      if (knownLinkKeys.has(rawKey)) continue;
      const hasAny = Array.isArray(rawVal) ? rawVal.some(v => String(v ?? '').trim()) : Boolean(String(rawVal ?? '').trim());
      if (!hasAny) continue;
      pushRelationIssue(desc, '*', rawKey, `第 ${desc.index + 1} 项草案制品「${desc.id}」收到不支持的关联字段 ${rawKey}，已忽略且未写入图谱。`);
    }

    let hasDesign = false;
    for (const [prefType, tokens] of groupSpecs) {
      for (const tok of tokens) {
        const target = resolveLinkToken(tok, prefType);
        if (!target) continue;
        if (target.type === 'design') hasDesign = true;
        if (!pairCanLink(desc.type, target.type)) {
          pushRelationIssue(
            desc,
            target.type,
            prefType,
            `第 ${desc.index + 1} 项草案制品「${desc.id}」(${desc.type}) 不支持与 ${target.type}「${target.id}」建立关联，请检查 relationFields / allowedEdges 配置。`,
          );
          continue;
        }
        registerPair({ ...desc, isDraft: true }, target);
      }
    }

    if (desc.type === 'feature' && !hasDesign && desc.autoLinkDesign) {
      const batchDesign = draftDescriptors.find(d => d.type === 'design');
      if (batchDesign) registerPair({ ...desc, isDraft: true }, { ...batchDesign, isDraft: true });
      else if (defaultDesignDoc) {
        const dNode = resolveLinkToken(defaultDesignDoc, 'design');
        if (dNode) registerPair({ ...desc, isDraft: true }, dNode);
      }
    }
  }

  const batchByType = t => draftDescriptors.filter(d => d.type === t);
  for (const story of batchByType('user_story')) {
    for (const feat of batchByType('feature')) registerPair({ ...story, isDraft: true }, { ...feat, isDraft: true });
    for (const scen of batchByType('scenario')) registerPair({ ...story, isDraft: true }, { ...scen, isDraft: true });
  }
  for (const feat of batchByType('feature')) {
    for (const scen of batchByType('scenario')) registerPair({ ...feat, isDraft: true }, { ...scen, isDraft: true });
    for (const dec of batchByType('decision')) registerPair({ ...feat, isDraft: true }, { ...dec, isDraft: true });
  }
  for (const scen of batchByType('scenario')) {
    for (const dec of batchByType('decision')) registerPair({ ...scen, isDraft: true }, { ...dec, isDraft: true });
  }
  for (const req of batchByType('requirement')) {
    for (const child of draftDescriptors) {
      if (child.uid !== req.uid) registerPair({ ...req, isDraft: true }, { ...child, isDraft: true });
    }
  }

  const simulatedContents = new Map(contents);
  const newFiles = [];
  for (const desc of draftDescriptors) {
    const relationMap = draftRelationMap.get(desc.uid) || {};
    const parentReqIds = normalizeStringList(desc.rawLinks?.requirements ?? desc.rawLinks?.parentRequirement ?? []);
    const parentReqs = parentReqIds.map(rTok => resolveLinkToken(rTok, 'requirement')?.id).filter(Boolean);
    const markdown = renderDownstreamArtifactMarkdown({
      type: desc.type,
      id: desc.id,
      title: desc.title,
      status: desc.status,
      summary: desc.summary,
      content: desc.content,
      acceptanceCriteria: desc.acceptanceCriteria,
      parentReqIds: parentReqs,
      relationMap,
      maskText,
    });
    simulatedContents.set(desc.relPath, markdown);
    newFiles.push({
      action: 'create',
      uid: desc.uid,
      reviewUid: desc.reviewUid || desc.uid,
      id: desc.id,
      type: desc.type,
      typeLabel: desc.typeLabel,
      title: desc.title,
      status: desc.status,
      path: desc.relPath,
      mustNotExist: true,
      preSha256: null,
      diffLines: buildUnifiedLineDiff('', markdown),
      relations: relationMap,
      markdown,
    });
  }

  for (const pf of patchPlanFiles) {
    if (pf?.path) {
      simulatedContents.set(pf.path, pf.markdown);
    }
  }

  const patchedFiles = [];
  for (const patch of existingPatchMap.values()) {
    const orig = contents.get(patch.path) || '';
    const { fmList, bodyList } = splitRelationFieldsStorage(patch.fields);
    const updatedMd = maskText(updateMarkdownFrontmatterFields(orig, {
      ensureListItems: fmList,
      ensureBodyRelations: bodyList,
    }));
    if (updatedMd !== orig) {
      const preSha256 = createHash('sha256').update(orig, 'utf8').digest('hex');
      simulatedContents.set(patch.path, updatedMd);
      patchedFiles.push({
        action: 'update_links',
        uid: patch.uid,
        id: patch.id,
        type: patch.type,
        title: patch.title,
        path: patch.path,
        preSha256,
        expectedTargetSha256: preSha256,
        diffLines: buildUnifiedLineDiff(maskText(orig), updatedMd),
        addedRelations: patch.fields,
        markdown: updatedMd,
      });
    }
  }

  let previewIssues = [];
  const simTmp = await mkdtemp(join(tmpdir(), 'sfs-ds-sim-'));
  try {
    const simGraph = await scanArtifacts(simTmp, schema, { contents: simulatedContents });
    const simSuppEdges = supplementGraphFrontmatterEdges(simGraph, schema, simulatedContents);
    const simConnectedUids = new Set();
    for (const e of [...(simGraph?.edges || []), ...simSuppEdges]) {
      if (e?.from) simConnectedUids.add(String(e.from));
      if (e?.to) simConnectedUids.add(String(e.to));
    }
    const simNodeTypeByUid = new Map((simGraph?.nodes || []).map(nd => [String(nd.uid), nd.type]));
    previewIssues = [
      ...(validateGraph(simGraph, schema) || []),
      ...(validateScenarioPrdLinks(simGraph, schema) || []),
    ]
      .filter(it => {
        if (it?.code !== 'CUSTOM_ARTIFACT_ISOLATED' || !it.node) return true;
        const nodeUid = String(it.node);
        if (simConnectedUids.has(nodeUid)) return false;
        const nodeType = simNodeTypeByUid.get(nodeUid) || (nodeUid.includes(':') ? nodeUid.split(':')[0] : '');
        if (isStandaloneContextMetaType(schema, nodeType)) return false;
        return true;
      })
      .map(it => ({
        code: it.code,
        severity: it.severity || 'error',
        message: it.message,
        path: it.path || '',
        node: it.node || null,
      }));
  } finally {
    await rm(simTmp, { recursive: true, force: true }).catch(() => {});
  }

  const touchedExistingIds = new Set([
    ...patchedFiles.map(p => p.id),
    ...patchPlanFiles.map(p => p.id),
  ]);
  const touchedNodesIssues = previewIssues.filter(i => (
    newFiles.some(nf => i.node === nf.uid || i.path === nf.path)
    || patchPlanFiles.some(pf => i.node === pf.uid || i.path === pf.path)
    || [...touchedExistingIds].some(eid => i.node?.endsWith(`:${eid}`))
  )).concat(relationFieldIssues.map(({ _dedupeKey, ...rest }) => rest));

  const allFiles = [...newFiles, ...patchPlanFiles, ...patchedFiles];
  const updatedCount = patchPlanFiles.filter(f => f.action === 'update').length;
  const deprecatedCount = patchPlanFiles.filter(f => f.action === 'deprecate').length;
  const danglingDownstream = [];
  const seenDangling = new Set();
  for (const pf of patchPlanFiles) {
    if (!Array.isArray(pf.danglingDownstream)) continue;
    for (const entry of pf.danglingDownstream) {
      const key = typeof entry === 'string'
        ? `${pf.uid || pf.id || ''}->${entry}`
        : `${pf.uid || pf.id || ''}->${entry?.uid || entry?.id || entry?.path || JSON.stringify(entry)}`;
      if (seenDangling.has(key)) continue;
      seenDangling.add(key);
      danglingDownstream.push(entry);
    }
  }

  const issued = issuePreviewToken({
    repoId: repoRecord.id,
    overlayReal: overlayReal || null,
    files: allFiles,
    provenanceBinding: serverProvenanceBinding || null,
    validationIssues: touchedNodesIssues,
    totalGraphIssues: previewIssues.length,
  });

  return {
    ok: true,
    configured: true,
    writtenToDraftOverlay: Boolean(overlayReal),
    previewToken: issued.token,
    previewExpiresAtMs: issued.expiresAtMs,
    files: allFiles,
    createdCount: newFiles.length,
    updatedCount,
    deprecatedCount,
    updatedLinksCount: patchedFiles.length,
    danglingDownstream,
    validationIssues: touchedNodesIssues,
    totalGraphIssues: previewIssues.length,
  };
}
