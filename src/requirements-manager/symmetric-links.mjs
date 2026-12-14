// @requirement REQ-STUDIO-026
// @feature STU027
// @scenario S-032
// 双向关联边对称补齐与特化解析器 Frontmatter 关系补全纯辅助模块

import { cleanString } from '../review-state.mjs';
import {
  FIELD_CANDIDATES_BY_TARGET_TYPE,
  findConfiguredRelationField,
  isEdgePermitted,
  splitRelationFieldsStorage,
} from './downstream-render.mjs';
import { updateMarkdownFrontmatterFields } from './markdown-codec.mjs';
import { normalizeStringList, parseFrontmatterSafe } from './shared.mjs';

function buildFieldToTargetTypesMap() {
  const map = new Map();
  for (const [targetType, fields] of Object.entries(FIELD_CANDIDATES_BY_TARGET_TYPE)) {
    for (const field of fields) {
      if (!map.has(field)) map.set(field, []);
      map.get(field).push(targetType);
    }
  }
  return map;
}

const FIELD_TO_TARGET_TYPES = buildFieldToTargetTypesMap();

export function inferTargetTypeFromRelationField(fieldName, schema = null) {
  const key = String(fieldName || '').trim();
  if (!key) return null;
  const direct = FIELD_TO_TARGET_TYPES.get(key) || [];
  if (direct.length === 1) return direct[0];
  if (key.startsWith('related_') && schema?.types) {
    const suffix = key.slice('related_'.length);
    if (schema.types[suffix]) return suffix;
    for (const [typeName, def] of Object.entries(schema.types)) {
      if (Array.isArray(def?.aliases) && def.aliases.includes(suffix)) return typeName;
    }
  }
  return null;
}

function buildGraphNodeLookups(nodes = []) {
  const nodeByUid = new Map();
  const nodeByTypeCode = new Map();
  const nodeByCode = new Map();
  for (const n of nodes) {
    if (!n || typeof n.uid !== 'string' || !n.uid) continue;
    nodeByUid.set(n.uid, n);
    if (n.type && n.code) nodeByTypeCode.set(`${n.type}:${n.code}`, n);
    if (n.code && !nodeByCode.has(n.code)) nodeByCode.set(n.code, n);
  }
  return { nodeByUid, nodeByTypeCode, nodeByCode };
}

function resolveTargetGraphNode(rawToken, preferredType, lookups) {
  const clean = cleanString(rawToken, 160).trim();
  if (!clean) return null;
  if (preferredType && lookups.nodeByTypeCode.has(`${preferredType}:${clean}`)) {
    return lookups.nodeByTypeCode.get(`${preferredType}:${clean}`);
  }
  if (lookups.nodeByUid.has(clean)) {
    return lookups.nodeByUid.get(clean);
  }
  const bare = clean.replace(/^[A-Za-z_]+:/, '').trim();
  if (preferredType && bare && lookups.nodeByTypeCode.has(`${preferredType}:${bare}`)) {
    return lookups.nodeByTypeCode.get(`${preferredType}:${bare}`);
  }
  if (lookups.nodeByCode.has(clean)) return lookups.nodeByCode.get(clean);
  if (bare && lookups.nodeByCode.has(bare)) return lookups.nodeByCode.get(bare);
  return null;
}

/**
 * 根据编辑前后的关系字段集合，为受影响的对端 Markdown 制品生成双向对称添加/删除补丁。
 */
export function buildSymmetricReversePatches({
  current,
  prevRelations = {},
  nextRelations = {},
  schema = null,
  graph = null,
  contents = new Map(),
  maskText = x => x,
} = {}) {
  if (!current?.uid || !current?.id || !current?.type || !schema || !graph) return [];
  const lookups = buildGraphNodeLookups(graph.nodes || []);
  const patchBuckets = new Map();
  const ensurePatchBucket = targetNode => {
    let bucket = patchBuckets.get(targetNode.path);
    if (!bucket) {
      bucket = {
        path: targetNode.path,
        uid: targetNode.uid,
        id: targetNode.code,
        type: targetNode.type,
        addFields: {},
        removeFields: {},
      };
      patchBuckets.set(targetNode.path, bucket);
    }
    return bucket;
  };

  const mergedNextRelations = { ...(prevRelations || {}) };
  for (const [k, rawVals] of Object.entries(nextRelations || {})) {
    mergedNextRelations[k] = normalizeStringList(rawVals);
  }

  const retainedTargetUids = new Set();
  for (const [field, rawVals] of Object.entries(mergedNextRelations)) {
    const preferredType = inferTargetTypeFromRelationField(field, schema);
    for (const tok of normalizeStringList(rawVals)) {
      const targetNode = resolveTargetGraphNode(tok, preferredType, lookups);
      if (targetNode) retainedTargetUids.add(targetNode.uid);
    }
  }

  for (const [field, rawNextVals] of Object.entries(nextRelations || {})) {
    const preferredType = inferTargetTypeFromRelationField(field, schema);
    const nextVals = normalizeStringList(rawNextVals);
    for (const tok of nextVals) {
      const targetNode = resolveTargetGraphNode(tok, preferredType, lookups);
      if (!targetNode || targetNode.uid === current.uid) continue;
      if (!targetNode.path?.endsWith('.md') || !contents.has(targetNode.path)) continue;
      if (current.type === 'e2e_test' || targetNode.type === 'e2e_test') continue;
      if (!isEdgePermitted(schema, targetNode.type, current.type)) continue;
      const revField = findConfiguredRelationField(schema, targetNode.type, current.type);
      if (!revField) continue;
      const bucket = ensurePatchBucket(targetNode);
      if (!Array.isArray(bucket.addFields[revField])) bucket.addFields[revField] = [];
      if (!bucket.addFields[revField].includes(current.id)) bucket.addFields[revField].push(current.id);
    }

    const prevVals = normalizeStringList(prevRelations?.[field]);
    for (const tok of prevVals) {
      const targetNode = resolveTargetGraphNode(tok, preferredType, lookups);
      if (!targetNode || targetNode.uid === current.uid) continue;
      if (retainedTargetUids.has(targetNode.uid)) continue;
      if (!targetNode.path?.endsWith('.md') || !contents.has(targetNode.path)) continue;
      if (current.type === 'e2e_test' || targetNode.type === 'e2e_test') continue;
      const revField = findConfiguredRelationField(schema, targetNode.type, current.type);
      if (!revField) continue;
      const bucket = ensurePatchBucket(targetNode);
      if (!Array.isArray(bucket.removeFields[revField])) bucket.removeFields[revField] = [];
      if (!bucket.removeFields[revField].includes(current.id)) bucket.removeFields[revField].push(current.id);
    }
  }

  const outPatches = [];
  for (const bucket of patchBuckets.values()) {
    const orig = contents.get(bucket.path);
    if (typeof orig !== 'string') continue;
    const { fmList: addFm, bodyList: addBody } = splitRelationFieldsStorage(bucket.addFields);
    const { fmList: remFm, bodyList: remBody } = splitRelationFieldsStorage(bucket.removeFields);
    const updatedMd = maskText(updateMarkdownFrontmatterFields(orig, {
      ensureListItems: addFm,
      ensureBodyRelations: addBody,
      removeListItems: remFm,
      removeBodyRelations: remBody,
    }));
    if (updatedMd !== orig) {
      outPatches.push({
        path: bucket.path,
        uid: bucket.uid,
        id: bucket.id,
        type: bucket.type,
        markdown: updatedMd,
      });
    }
  }
  return outPatches;
}

/**
 * 补全 artifact-graph 特化解析器（如 decision/design/feature）未提取的 schema.relationFields Frontmatter 关联边。
 */
export function supplementGraphFrontmatterEdges(graph, schema, contents = new Map()) {
  if (!graph || !Array.isArray(graph.nodes) || !schema) return [];
  const lookups = buildGraphNodeLookups(graph.nodes);
  const existingKeys = new Set(
    (graph.edges || []).map(e => `${e.from}|${e.kind}|${e.to}`),
  );
  const extraEdges = [];

  for (const nd of graph.nodes) {
    if (!nd?.path || !/\.md$/i.test(nd.path) || !contents.has(nd.path)) continue;
    const raw = contents.get(nd.path);
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const { frontmatter: fm } = parseFrontmatterSafe(raw);
    if (!fm || typeof fm !== 'object') continue;
    const configuredFields = Array.isArray(schema.relationFields?.[nd.type])
      ? schema.relationFields[nd.type]
      : [];
    const candidateFields = [...new Set([
      ...configuredFields,
      ...Object.keys(fm).filter(k => k.startsWith('related_') || k === 'parent_requirement' || k === 'carried_into'),
    ])];

    for (const field of candidateFields) {
      if (/[\u4e00-\u9fff]/.test(field)) continue;
      const vals = normalizeStringList(fm[field]);
      if (vals.length === 0) continue;
      const preferredType = inferTargetTypeFromRelationField(field, schema);
      for (const tok of vals) {
        const targetNode = resolveTargetGraphNode(tok, preferredType, lookups);
        if (!targetNode || targetNode.uid === nd.uid) continue;
        if (!isEdgePermitted(schema, nd.type, targetNode.type)) continue;
        const kind = field === 'depends_on'
          ? 'depends_on'
          : (nd.type === 'feature' && targetNode.type === 'scenario' ? 'covers' : 'references');
        const key = `${nd.uid}|${kind}|${targetNode.uid}`;
        if (existingKeys.has(key)) continue;
        existingKeys.add(key);
        extraEdges.push({
          from: nd.uid,
          to: targetNode.uid,
          kind,
          source: 'frontmatter',
          sourcePath: nd.path,
          sourceLine: nd.line || 1,
        });
      }
    }
  }
  return extraEdges;
}

/**
 * 检出受管 Markdown Frontmatter 关系字段中指向不存在节点的悬空引用，供保存预检与断链纠偏使用。
 */
export function findDanglingFrontmatterReferences(graph, schema, contents = new Map(), { onlyPaths = null } = {}) {
  if (!graph || !Array.isArray(graph.nodes) || !schema) return [];
  const lookups = buildGraphNodeLookups(graph.nodes);
  const pathFilter = Array.isArray(onlyPaths) && onlyPaths.length > 0 ? new Set(onlyPaths) : null;
  const issues = [];
  const seen = new Set();

  for (const nd of graph.nodes) {
    if (!nd?.path || !/\.md$/i.test(nd.path) || !contents.has(nd.path)) continue;
    if (pathFilter && !pathFilter.has(nd.path)) continue;
    const raw = contents.get(nd.path);
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const { frontmatter: fm } = parseFrontmatterSafe(raw);
    if (!fm || typeof fm !== 'object') continue;
    const configuredFields = Array.isArray(schema.relationFields?.[nd.type])
      ? schema.relationFields[nd.type]
      : [];
    for (const field of configuredFields) {
      if (/[\u4e00-\u9fff]/.test(field)) continue;
      const vals = normalizeStringList(fm[field]);
      if (vals.length === 0) continue;
      const preferredType = inferTargetTypeFromRelationField(field, schema);
      if (!preferredType) continue;
      for (const tok of vals) {
        const clean = cleanString(tok, 160).trim();
        if (!clean || clean.startsWith('external:')) continue;
        const targetNode = resolveTargetGraphNode(clean, preferredType, lookups);
        if (targetNode) continue;
        const dedupeKey = `${nd.path}|${field}|${clean}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        issues.push({
          code: 'DANGLING_REFERENCE',
          rule: 'DANGLING_REFERENCE',
          severity: 'error',
          path: nd.path,
          line: nd.line || 1,
          node: nd.uid,
          message: `Frontmatter 关系字段 ${field} 引用了不存在的目标节点 ${clean}`,
        });
      }
    }
  }
  return issues;
}
