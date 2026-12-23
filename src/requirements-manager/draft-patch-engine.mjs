// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-SLICE2A-PROPOSAL-UX-20261214
// 统一变更提案补丁引擎：目标反查、无损更新、按 Schema 安全废止、行级差异与不透明 previewToken 绑定池

import { createHash, randomUUID } from 'node:crypto';
import { stripYamlFrontmatter } from '../markdown-render.mjs';
import { cleanString } from '../review-state.mjs';
import {
  FORBIDDEN_KEYS,
  makeHttpError,
  parseFrontmatterSafe,
} from './shared.mjs';
import {
  escapeRegExpLiteral,
  updateMarkdownDispositionPreservingOriginal,
  updateMarkdownFrontmatterFields,
} from './markdown-codec.mjs';
import { pickStatusesForType } from './downstream-render.mjs';
import { applyAppendSection, assertReplaceBodySafe, assertStatusNotDowngraded, resolveUpdatePatchMode, resolveUpdateTitle } from './draft-update-guards.mjs';

export const MAX_ARTIFACT_CONTENT_CHARS = 120000;
export const PREVIEW_TOKEN_TTL_MS = 15 * 60 * 1000;
export const MAX_PREVIEW_TOKENS = 64;

const DEPRECATE_TERMINAL_STATUS_ORDER = Object.freeze([
  'deprecated',
  'abandoned',
  'superseded',
  'archived',
]);

const TERMINAL_TOKEN_STATUSES = new Set(['committed', 'failed']);
const previewTokenPool = new Map();
const consumedTokenMeta = new Map();

function sha256Hex(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

function normalizeRelPath(rawPath) {
  return String(rawPath ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

function clonePlanRecord(planRecord) {
  if (!planRecord || typeof planRecord !== 'object') return {};
  try {
    return structuredClone(planRecord);
  } catch {
    return { ...planRecord };
  }
}

function resolveNowMs(nowMs) {
  const num = Number(nowMs);
  return Number.isFinite(num) ? num : Date.now();
}

/**
 * 按 uid / type:code / code / path 精确反查目标制品节点及真实 type；找不到时抛 HTTP 404 TARGET_ARTIFACT_NOT_FOUND。
 */
export function resolveTargetNodeFromGraph(graph, targetRef) {
  const ref = cleanString(targetRef, 400);
  if (!ref) {
    throw makeHttpError(404, '未指定有效的目标制品引用。', 'TARGET_ARTIFACT_NOT_FOUND');
  }
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const normRefPath = normalizeRelPath(ref);

  let matched = nodes.find(n => n && cleanString(n.uid, 400) === ref);
  if (!matched) {
    matched = nodes.find(n => n && `${cleanString(n.type, 80)}:${cleanString(n.code, 200)}` === ref);
  }
  if (!matched) {
    matched = nodes.find(n => n && cleanString(n.code, 200) === ref);
  }
  if (!matched && normRefPath) {
    matched = nodes.find(n => n && normalizeRelPath(n.path) === normRefPath);
  }
  if (!matched) {
    throw makeHttpError(404, `未在当前仓库制品图谱中找到目标制品：${ref}`, 'TARGET_ARTIFACT_NOT_FOUND');
  }
  return {
    ...matched,
    uid: cleanString(matched.uid, 400) || `${matched.type}:${matched.code}`,
    type: cleanString(matched.type, 80),
    code: cleanString(matched.code, 200),
    path: normalizeRelPath(matched.path),
  };
}

/**
 * 生成简洁的改前/改后行级差异数组（调用前文本须已脱敏）。
 */
export function buildUnifiedLineDiff(beforeText, afterText, { maxLines = 160 } = {}) {
  const limit = Math.max(1, Math.min(2000, Number.isFinite(Number(maxLines)) ? Math.floor(Number(maxLines)) : 160));
  const beforeLines = String(beforeText ?? '').replace(/\r\n/g, '\n').split('\n');
  const afterLines = String(afterText ?? '').replace(/\r\n/g, '\n').split('\n');

  let prefix = 0;
  const minLen = Math.min(beforeLines.length, afterLines.length);
  while (prefix < minLen && beforeLines[prefix] === afterLines[prefix]) {
    prefix += 1;
  }
  if (prefix === beforeLines.length && prefix === afterLines.length) {
    return [];
  }

  let suffix = 0;
  while (
    suffix < (beforeLines.length - prefix)
    && suffix < (afterLines.length - prefix)
    && beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const midBefore = beforeLines.slice(prefix, beforeLines.length - suffix);
  const midAfter = afterLines.slice(prefix, afterLines.length - suffix);
  const ops = [];

  const ctxRadius = 2;
  const preCtxStart = Math.max(0, prefix - ctxRadius);
  for (let i = preCtxStart; i < prefix; i += 1) {
    ops.push({ kind: 'ctx', text: beforeLines[i] });
  }

  const m = midBefore.length;
  const n = midAfter.length;
  if (m * n <= 200000) {
    const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        dp[i][j] = midBefore[i] === midAfter[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    const midOps = [];
    while (i < m && j < n) {
      if (midBefore[i] === midAfter[j]) {
        midOps.push({ kind: 'ctx', text: midBefore[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        midOps.push({ kind: 'del', text: midBefore[i] });
        i += 1;
      } else {
        midOps.push({ kind: 'add', text: midAfter[j] });
        j += 1;
      }
    }
    while (i < m) {
      midOps.push({ kind: 'del', text: midBefore[i] });
      i += 1;
    }
    while (j < n) {
      midOps.push({ kind: 'add', text: midAfter[j] });
      j += 1;
    }
    // 压缩中间过长的未变更上下文行
    let ctxRun = [];
    for (const op of midOps) {
      if (op.kind === 'ctx') {
        ctxRun.push(op);
      } else {
        if (ctxRun.length > ctxRadius * 2 + 1) {
          ops.push(...ctxRun.slice(0, ctxRadius));
          ops.push({ kind: 'ctx', text: `...（省略 ${ctxRun.length - ctxRadius * 2} 行未改动内容）` });
          ops.push(...ctxRun.slice(-ctxRadius));
        } else {
          ops.push(...ctxRun);
        }
        ctxRun = [];
        ops.push(op);
      }
    }
    if (ctxRun.length > 0) {
      ops.push(...ctxRun.slice(0, ctxRadius));
    }
  } else {
    for (const line of midBefore) ops.push({ kind: 'del', text: line });
    for (const line of midAfter) ops.push({ kind: 'add', text: line });
  }

  const postCtxEnd = Math.min(suffix, ctxRadius);
  for (let i = 0; i < postCtxEnd; i += 1) {
    ops.push({ kind: 'ctx', text: beforeLines[beforeLines.length - suffix + i] });
  }

  if (ops.length <= limit) return ops;
  if (limit === 1) return ops.slice(0, 1);
  const omitted = ops.length - (limit - 1);
  return [
    ...ops.slice(0, limit - 1),
    { kind: 'ctx', text: `...（其余 ${omitted} 行差异已省略）` },
  ];
}

/**
 * 依据当前仓库 schema 为目标制品映射合法的废止终态或处置字段；无合法映射时失败关闭抛 HTTP 400。
 */
export function resolveTerminalDeprecatePatch(schema, node) {
  const type = cleanString(node?.type, 80);
  const tc = type && schema?.types && typeof schema.types === 'object' ? schema.types[type] : null;
  if (!tc || typeof tc !== 'object') {
    throw makeHttpError(
      400,
      `当前仓库 schema 未定义制品类型 "${type || 'unknown'}"，已按失败关闭拒绝废止。`,
      'UNSUPPORTED_DEPRECATE_TYPE',
    );
  }
  if (tc.deprecate === false || tc.allowDeprecate === false) {
    throw makeHttpError(
      400,
      `当前仓库 schema 禁止对制品类型 "${type}" 执行废止操作。`,
      'UNSUPPORTED_DEPRECATE_TYPE',
    );
  }
  if (Array.isArray(tc.paths) && tc.paths.length > 0 && !tc.paths.some(p => /\.md$/i.test(String(p)))) {
    throw makeHttpError(
      400,
      `制品类型 "${type}" 非 Markdown 受管制品，不支持通过提案补丁执行安全废止。`,
      'UNSUPPORTED_DEPRECATE_TYPE',
    );
  }

  const hasExplicitTypeStatuses = Array.isArray(tc.statuses);
  const rawStatuses = hasExplicitTypeStatuses
    ? tc.statuses
    : (Array.isArray(schema?.statuses) ? schema.statuses : []);
  const allowedStatuses = rawStatuses.map(s => String(s ?? '').trim()).filter(Boolean);
  const terminalStatus = DEPRECATE_TERMINAL_STATUS_ORDER.find(s => allowedStatuses.includes(s)) || null;

  const hasExplicitDispositions = Array.isArray(tc.dispositions);
  const supportsAbandonedDisposition = hasExplicitDispositions
    ? tc.dispositions.map(d => String(d ?? '').trim()).includes('abandoned')
    : type === 'requirement';

  const setFields = {};
  let disposition = null;
  if (supportsAbandonedDisposition) {
    disposition = 'abandoned';
    setFields.disposition = 'abandoned';
  }
  if (terminalStatus) {
    setFields.status = terminalStatus;
  }

  if (Object.keys(setFields).length === 0) {
    throw makeHttpError(
      400,
      `当前仓库 schema 未为制品类型 "${type}" 定义任何合法废止终态或处置字段，已按失败关闭拒绝废止。`,
      'UNSUPPORTED_DEPRECATE_TYPE',
    );
  }

  return {
    type,
    status: terminalStatus,
    disposition,
    setFields,
    allowedStatuses,
  };
}

/**
 * 扫描图中所有引用目标节点的下游节点（from !== targetNode.uid && to === targetNode.uid），
 * 返回稳定排序后的悬空下游清单及下游 uid 集合的 sha256 摘要。
 */
export function scanDanglingDownstream(graph, targetNode, contents = null) {
  const targetUid = cleanString(targetNode?.uid, 400);
  if (!targetUid) {
    return {
      danglingDownstream: [],
      downstreamDigest: sha256Hex(''),
    };
  }
  const targetCode = cleanString(targetNode?.code, 200);
  const targetRefs = new Set([targetUid]);
  if (targetCode) targetRefs.add(targetCode);

  const nodeByUid = new Map();
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  for (const nd of nodes) {
    if (nd?.uid) nodeByUid.set(cleanString(nd.uid, 400), nd);
  }

  const downstreamMap = new Map();
  const ensureEntry = (uid, src) => {
    let entry = downstreamMap.get(uid);
    if (!entry) {
      entry = {
        uid,
        id: cleanString(src?.code, 200) || uid,
        code: cleanString(src?.code, 200) || uid,
        type: cleanString(src?.type, 80),
        title: String(src?.title || src?.code || uid),
        path: normalizeRelPath(src?.path),
        edgeKinds: new Set(),
      };
      downstreamMap.set(uid, entry);
    }
    return entry;
  };

  for (const edge of Array.isArray(graph?.edges) ? graph.edges : []) {
    const from = cleanString(edge?.from, 400);
    const to = cleanString(edge?.to, 400);
    if (!from || !to || from === targetUid || to !== targetUid) continue;
    const entry = ensureEntry(from, nodeByUid.get(from));
    const kind = cleanString(edge?.kind, 60);
    if (kind) entry.edgeKinds.add(kind);
  }

  if (contents && (contents instanceof Map || typeof contents === 'object')) {
    const nonRelationKeys = new Set([
      'id', 'uid', 'code', 'type', 'title', 'summary', 'description',
      'status', 'priority', 'owner', 'author', 'created', 'updated',
      'created_at', 'updated_at', 'date', 'version', 'tags', 'category',
      'disposition', 'disposition_reason', 'reason', 'remaining_scope',
      'notes', 'rationale',
    ]);
    const isKnownRelationKey = key => (
      /^(related_|parent_|child_|source_|target_|upstream_|downstream_|linked_|trace_|ref_)/i.test(key)
      || /^(carried_into|carried_from|verified_by|verifies|traces_to|traced_from|implements|implemented_by|depends_on|derived_from|supersedes|superseded_by|merged_into|blocks|blocked_by|parent|parents|children|refs|references|links)$/i.test(key)
    );
    const hasTargetRef = (key, val) => {
      if (val === null || val === undefined) return false;
      const splitRx = isKnownRelationKey(key) ? /[,，、;\s]+/ : /[,，、;]+/;
      const items = Array.isArray(val) ? val : [val];
      for (const item of items) {
        if (typeof item === 'string') {
          const unwrapped = item.trim().replace(/^\[([\s\S]*)\]$/, '$1');
          for (const part of unwrapped.split(splitRx)) {
            const tok = part.trim().replace(/^['"]|['"]$/g, '').trim();
            if (tok && targetRefs.has(tok)) return true;
          }
        } else if (item && typeof item === 'object') {
          for (const k of ['uid', 'id', 'code', 'ref', 'target']) {
            const tok = typeof item[k] === 'string' ? item[k].trim() : '';
            if (tok && targetRefs.has(tok)) return true;
          }
        }
      }
      return false;
    };

    for (const nd of nodes) {
      const ndUid = cleanString(nd?.uid, 400);
      if (!ndUid || ndUid === targetUid || !nd?.path) continue;
      const rawPath = String(nd.path);
      const normPath = normalizeRelPath(rawPath);
      const rawMd = contents instanceof Map
        ? (contents.get(rawPath) ?? contents.get(normPath))
        : (contents[rawPath] ?? contents[normPath]);
      if (typeof rawMd !== 'string' || !rawMd) continue;
      const { frontmatter } = parseFrontmatterSafe(rawMd);
      if (!frontmatter || typeof frontmatter !== 'object') continue;
      let matched = false;
      for (const [k, v] of Object.entries(frontmatter)) {
        if (!k || nonRelationKeys.has(k)) continue;
        if (hasTargetRef(k, v)) {
          matched = true;
          break;
        }
      }
      if (matched) {
        const entry = ensureEntry(ndUid, nd);
        entry.edgeKinds.add('frontmatter_ref');
      }
    }
  }

  const danglingDownstream = [...downstreamMap.values()]
    .sort((a, b) => a.uid.localeCompare(b.uid))
    .map(entry => ({
      uid: entry.uid,
      id: entry.id,
      code: entry.code,
      type: entry.type,
      title: entry.title,
      path: entry.path,
      edgeKinds: [...entry.edgeKinds].sort(),
    }));

  const downstreamDigest = sha256Hex(danglingDownstream.map(d => d.uid).join('\n'));
  return { danglingDownstream, downstreamDigest };
}

function extractPreservedBodyRelations(origBody, schema, type) {
  const relFields = Array.isArray(schema?.relationFields?.[type]) ? schema.relationFields[type] : [];
  const bodyFields = relFields.filter(f => /[\u4e00-\u9fff]/.test(String(f)));
  const out = {};
  for (const fieldLabel of bodyFields) {
    const rx = new RegExp(`^\\*\\*${escapeRegExpLiteral(fieldLabel)}\\*\\*\\s*[：:]\\s*([^\\n]*)$`, 'm');
    const matched = rx.exec(String(origBody || ''));
    if (!matched) continue;
    const tokens = matched[1].split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean);
    if (tokens.length > 0) out[fieldLabel] = tokens;
  }
  return out;
}

/**
 * 为单条 update 或 deprecate 草案项构建完整变更计划（含 preSha256、markdown、diffLines 及废止悬空下游清单）。
 */
export function buildUpdateAndDeprecatePlanItem({
  schema,
  graph,
  contents,
  item,
  maskText = val => String(val ?? ''),
} = {}) {
  const safeMask = typeof maskText === 'function' ? maskText : (val => String(val ?? ''));
  const action = cleanString(item?.action, 40).toLowerCase();
  if (action !== 'update' && action !== 'deprecate') {
    throw makeHttpError(400, `不支持的补丁动作 "${action || 'empty'}"，仅允许 update 或 deprecate。`, 'UNSUPPORTED_DRAFT_ACTION');
  }

  const targetRef = cleanString(item?.targetRef ?? item?.target ?? item?.targetId ?? item?.targetUid, 400);
  const targetNode = resolveTargetNodeFromGraph(graph, targetRef);
  const relPath = targetNode.path;
  const origContent = contents instanceof Map
    ? contents.get(relPath)
    : (contents && typeof contents === 'object' ? contents[relPath] : undefined);
  if (typeof origContent !== 'string') {
    throw makeHttpError(404, `未能读取目标制品原件内容：${relPath || targetNode.uid}`, 'TARGET_ARTIFACT_NOT_FOUND');
  }

  const preSha256 = sha256Hex(origContent);
  const expectedSha = cleanString(item?.expectedTargetSha256, 128).replace(/^sha256:/i, '').toLowerCase();
  if (expectedSha && expectedSha !== preSha256) {
    throw makeHttpError(409, `目标制品 ${targetNode.code} 在生成预览前已发生变化，摘要校验未通过。`, 'ARTIFACT_DRIFTED');
  }

  const { frontmatter: origFm, body: origBody } = parseFrontmatterSafe(origContent);
  const type = targetNode.type;
  const typeLabel = schema?.types?.[type]?.displayName || type;
  const origTitle = cleanString(origFm.title || targetNode.title || targetNode.code, 300);

  if (action === 'update') {
    const hasContent = item.content !== undefined && item.content !== null && String(item.content).trim() !== '';
    const hasBody = !hasContent && item.body !== undefined && item.body !== null && String(item.body).trim() !== '';
    const rawBodyInput = hasContent ? String(item.content) : (hasBody ? String(item.body) : null);
    if (rawBodyInput !== null && rawBodyInput.length > MAX_ARTIFACT_CONTENT_CHARS) {
      throw makeHttpError(400, `单篇制品正文超过 ${MAX_ARTIFACT_CONTENT_CHARS} 字符上限，已拒绝静默截断。`, 'CONTENT_TOO_LONG');
    }
    const cleanNextBody = rawBodyInput !== null ? safeMask(rawBodyInput).replace(/\r\n/g, '\n').trim() : '';
    const patchMode = resolveUpdatePatchMode({ rawPatchMode: item.patchMode, hasBody: cleanNextBody.length > 0, origBody, cleanNextBody });
    const setFields = {};
    const origStatus = cleanString(origFm.status || targetNode.status, 60);
    const titleResult = resolveUpdateTitle({ item, origTitle, maskTitle: val => safeMask(val) });
    if (titleResult.renamed && titleResult.title) setFields.title = titleResult.title;
    if (item.summary !== undefined && item.summary !== null && String(item.summary).trim()) {
      setFields.summary = safeMask(cleanString(item.summary, 1000)).trim();
    }
    if (item.status !== undefined && item.status !== null && String(item.status).trim()) {
      const nextStatus = cleanString(item.status, 60);
      assertStatusNotDowngraded({ origStatus, nextStatus, allowStatusDowngrade: item.allowStatusDowngrade === true });
      const allowedStatuses = pickStatusesForType(schema, type);
      if (allowedStatuses.length > 0 && !allowedStatuses.includes(nextStatus)) {
        throw makeHttpError(400, `制品类型 "${type}" 不支持状态 "${nextStatus}"，允许值：${allowedStatuses.join('、')}。`, 'INVALID_STATUS');
      }
      setFields.status = nextStatus;
    }
    if (item.fields && typeof item.fields === 'object' && !Array.isArray(item.fields)) {
      for (const [k, v] of Object.entries(item.fields)) {
        if (!k || k === 'id' || k === 'title' || k === 'status' || FORBIDDEN_KEYS.has(k)) continue;
        setFields[k] = typeof v === 'string' ? safeMask(v) : v;
      }
    }
    const mergedFmOnly = updateMarkdownFrontmatterFields(origContent, { setFields });
    let nextMarkdown = mergedFmOnly;
    if ((patchMode === 'replace_body' || patchMode === 'append_section') && cleanNextBody) {
      if (patchMode === 'replace_body') {
        assertReplaceBodySafe({ origBody, nextBody: cleanNextBody, allowDestructiveReplace: item.allowDestructiveReplace === true });
      }
      const { frontmatterRaw, body: baseBody, hasFrontmatter } = stripYamlFrontmatter(mergedFmOnly);
      const fmBlock = hasFrontmatter ? `---\n${frontmatterRaw.trim()}\n---\n` : '';
      if (patchMode === 'replace_body') {
        nextMarkdown = fmBlock ? `${fmBlock}\n${cleanNextBody}\n` : `${cleanNextBody}\n`;
        const preservedBodyRelations = extractPreservedBodyRelations(origBody, schema, type);
        if (Object.keys(preservedBodyRelations).length > 0) {
          nextMarkdown = updateMarkdownFrontmatterFields(nextMarkdown, {
            ensureBodyRelations: preservedBodyRelations,
          });
        }
      } else if (!baseBody.trim()) {
        nextMarkdown = fmBlock ? `${fmBlock}\n${cleanNextBody}\n` : `${cleanNextBody}\n`;
      } else {
        const appendedBody = applyAppendSection(baseBody, cleanNextBody);
        nextMarkdown = fmBlock ? `${fmBlock}${appendedBody}` : appendedBody;
      }
    }
    nextMarkdown = safeMask(nextMarkdown);

    const diffLines = buildUnifiedLineDiff(safeMask(origContent), nextMarkdown);
    const postSha256 = sha256Hex(nextMarkdown);
    return {
      action: 'update',
      uid: targetNode.uid,
      id: targetNode.code,
      type,
      typeLabel,
      title: setFields.title || origTitle,
      previousTitle: origTitle,
      status: setFields.status || origStatus || null,
      path: relPath,
      patchMode,
      changeSummary: safeMask(cleanString(item.changeSummary, 1000)),
      preSha256,
      postSha256,
      changed: nextMarkdown !== origContent,
      markdown: nextMarkdown,
      diffLines,
    };
  }

  // action === 'deprecate'：严禁物理删除，按 schema 终态/处置安全废止
  const terminalPatch = resolveTerminalDeprecatePatch(schema, targetNode);
  const { danglingDownstream, downstreamDigest } = scanDanglingDownstream(graph, targetNode, contents);
  const reason = safeMask(cleanString(item.changeSummary || item.reason || '通过变更提案安全废止', 1000));

  let nextMarkdown;
  if (type === 'requirement' && terminalPatch.disposition === 'abandoned') {
    const withDisposition = updateMarkdownDispositionPreservingOriginal(origContent, {
      disposition: 'abandoned',
      reason,
      mergedInto: null,
      remainingScope: [],
      nowIso: new Date().toISOString(),
    });
    nextMarkdown = updateMarkdownFrontmatterFields(withDisposition, {
      setFields: { ...terminalPatch.setFields },
    });
  } else {
    nextMarkdown = updateMarkdownFrontmatterFields(origContent, {
      setFields: { ...terminalPatch.setFields },
    });
  }
  nextMarkdown = safeMask(nextMarkdown);

  const diffLines = buildUnifiedLineDiff(safeMask(origContent), nextMarkdown);
  const postSha256 = sha256Hex(nextMarkdown);
  return {
    action: 'deprecate',
    uid: targetNode.uid,
    id: targetNode.code,
    type,
    typeLabel,
    title: origTitle,
    status: terminalPatch.status || cleanString(origFm.status || targetNode.status, 60) || null,
    disposition: terminalPatch.disposition || null,
    terminalPatch,
    path: relPath,
    changeSummary: reason,
    preSha256,
    postSha256,
    changed: nextMarkdown !== origContent,
    danglingDownstream,
    downstreamDigest,
    markdown: nextMarkdown,
    diffLines,
  };
}

// ─── 服务端不透明 previewToken 绑定池（TTL 15 分钟、上限 64 条、一次性原子领取） ───

export function pruneExpiredPreviewTokens(nowMs = Date.now()) {
  const now = resolveNowMs(nowMs);
  let prunedCount = 0;

  for (const [tok, rec] of previewTokenPool.entries()) {
    if (!rec || rec.expiresAtMs <= now || TERMINAL_TOKEN_STATUSES.has(rec.status)) {
      if (rec && TERMINAL_TOKEN_STATUSES.has(rec.status) && rec.expiresAtMs > now && !consumedTokenMeta.has(tok)) {
        consumedTokenMeta.set(tok, {
          token: rec.token,
          status: rec.status,
          repoId: rec.repoId,
          issuedAtMs: rec.issuedAtMs,
          expiresAtMs: rec.expiresAtMs,
          claimedAtMs: rec.claimedAtMs,
          finalizedAtMs: rec.finalizedAtMs,
          plan: null,
        });
      }
      previewTokenPool.delete(tok);
      prunedCount += 1;
    }
  }

  for (const [tok, meta] of consumedTokenMeta.entries()) {
    if (!meta || meta.expiresAtMs <= now) {
      consumedTokenMeta.delete(tok);
      prunedCount += 1;
    }
  }

  while (previewTokenPool.size > MAX_PREVIEW_TOKENS) {
    let evictKey = null;
    for (const [tok, rec] of previewTokenPool.entries()) {
      if (rec.status !== 'claimed') {
        evictKey = tok;
        break;
      }
    }
    if (!evictKey) evictKey = previewTokenPool.keys().next().value;
    if (!evictKey) break;
    previewTokenPool.delete(evictKey);
    prunedCount += 1;
  }

  while (consumedTokenMeta.size > MAX_PREVIEW_TOKENS) {
    const oldest = consumedTokenMeta.keys().next().value;
    if (!oldest) break;
    consumedTokenMeta.delete(oldest);
    prunedCount += 1;
  }

  return { prunedCount, remainingCount: previewTokenPool.size };
}

export function issuePreviewToken(planRecord, { nowMs = Date.now(), ttlMs = PREVIEW_TOKEN_TTL_MS } = {}) {
  const now = resolveNowMs(nowMs);
  pruneExpiredPreviewTokens(now);

  const safeTtl = Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0 ? Number(ttlMs) : PREVIEW_TOKEN_TTL_MS;
  const repoId = cleanString(planRecord?.repoId, 200);
  const token = randomUUID();
  const record = {
    token,
    status: 'issued',
    repoId,
    issuedAtMs: now,
    expiresAtMs: now + safeTtl,
    claimedAtMs: null,
    finalizedAtMs: null,
    plan: clonePlanRecord(planRecord),
  };
  previewTokenPool.set(token, record);
  pruneExpiredPreviewTokens(now);

  return {
    token: record.token,
    status: record.status,
    repoId: record.repoId,
    issuedAtMs: record.issuedAtMs,
    expiresAtMs: record.expiresAtMs,
    claimedAtMs: record.claimedAtMs,
    finalizedAtMs: record.finalizedAtMs,
    plan: record.plan,
  };
}

export function peekPreviewToken(token, { nowMs = Date.now() } = {}) {
  const now = resolveNowMs(nowMs);
  pruneExpiredPreviewTokens(now);
  const cleanToken = cleanString(token, 200);
  if (!cleanToken) return null;
  const active = previewTokenPool.get(cleanToken);
  if (active) {
    return {
      token: active.token,
      status: active.status,
      repoId: active.repoId,
      issuedAtMs: active.issuedAtMs,
      expiresAtMs: active.expiresAtMs,
      claimedAtMs: active.claimedAtMs,
      finalizedAtMs: active.finalizedAtMs,
      plan: active.plan,
    };
  }
  const tombstone = consumedTokenMeta.get(cleanToken);
  if (tombstone && tombstone.expiresAtMs > now) {
    return { ...tombstone };
  }
  return null;
}

export function claimPreviewToken(token, repoId, { nowMs = Date.now() } = {}) {
  const now = resolveNowMs(nowMs);
  const cleanToken = cleanString(token, 200);
  if (!cleanToken) {
    throw makeHttpError(400, '缺少服务端预览令牌 previewToken，请先生成方案预览。', 'PREVIEW_TOKEN_REQUIRED');
  }
  const cleanRepoId = cleanString(repoId, 200);

  const preCheck = previewTokenPool.get(cleanToken);
  if (preCheck && preCheck.expiresAtMs <= now) {
    pruneExpiredPreviewTokens(now);
    throw makeHttpError(410, '预览令牌已过期，请重新生成方案预览。', 'PREVIEW_TOKEN_EXPIRED');
  }

  pruneExpiredPreviewTokens(now);

  const rec = previewTokenPool.get(cleanToken);
  if (!rec) {
    if (consumedTokenMeta.has(cleanToken)) {
      throw makeHttpError(409, '该预览令牌已被消费，禁止重放应用。', 'PREVIEW_TOKEN_CONSUMED');
    }
    throw makeHttpError(404, '预览令牌不存在或已过期，请重新生成方案预览。', 'PREVIEW_TOKEN_NOT_FOUND');
  }

  if (rec.status !== 'issued') {
    throw makeHttpError(409, '该预览令牌已被领取或消费，禁止并发重放。', 'PREVIEW_TOKEN_CONSUMED');
  }
  if (rec.repoId && rec.repoId !== cleanRepoId) {
    throw makeHttpError(403, '预览令牌与目标仓库不匹配，已拒绝跨仓复用。', 'PREVIEW_TOKEN_REPO_MISMATCH');
  }

  rec.status = 'claimed';
  rec.claimedAtMs = now;
  return {
    token: rec.token,
    status: rec.status,
    repoId: rec.repoId,
    issuedAtMs: rec.issuedAtMs,
    expiresAtMs: rec.expiresAtMs,
    claimedAtMs: rec.claimedAtMs,
    finalizedAtMs: rec.finalizedAtMs,
    plan: rec.plan,
  };
}

export function finalizePreviewToken(token, finalStatus, { nowMs = Date.now() } = {}) {
  const now = resolveNowMs(nowMs);
  const cleanToken = cleanString(token, 200);
  const normStatus = cleanString(finalStatus, 40).toLowerCase();
  if (!TERMINAL_TOKEN_STATUSES.has(normStatus)) {
    throw makeHttpError(400, `非法预览令牌终态 "${normStatus || 'empty'}"，仅允许 committed 或 failed。`, 'INVALID_PREVIEW_TOKEN_STATUS');
  }
  if (!cleanToken) {
    pruneExpiredPreviewTokens(now);
    return null;
  }

  const rec = previewTokenPool.get(cleanToken);
  if (!rec) {
    pruneExpiredPreviewTokens(now);
    const existing = consumedTokenMeta.get(cleanToken);
    return existing ? { ...existing } : null;
  }

  rec.status = normStatus;
  rec.finalizedAtMs = now;
  const snapshot = {
    token: rec.token,
    status: rec.status,
    repoId: rec.repoId,
    issuedAtMs: rec.issuedAtMs,
    expiresAtMs: rec.expiresAtMs,
    claimedAtMs: rec.claimedAtMs,
    finalizedAtMs: rec.finalizedAtMs,
    plan: rec.plan,
  };
  if (rec.expiresAtMs > now) {
    consumedTokenMeta.set(cleanToken, {
      token: rec.token,
      status: rec.status,
      repoId: rec.repoId,
      issuedAtMs: rec.issuedAtMs,
      expiresAtMs: rec.expiresAtMs,
      claimedAtMs: rec.claimedAtMs,
      finalizedAtMs: rec.finalizedAtMs,
      plan: null,
    });
  }
  previewTokenPool.delete(cleanToken);
  pruneExpiredPreviewTokens(now);
  return snapshot;
}

// 模块初始化时执行一次幂等清理
pruneExpiredPreviewTokens(Date.now());
