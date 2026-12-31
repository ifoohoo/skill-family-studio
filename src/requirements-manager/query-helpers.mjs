// @requirement REQ-STUDIO-019
// @feature STU002
// @feature STU005
// @feature STU022
// @scenario S-027
// 需求查询纯叶节点辅助函数（禁止反向导入 query.mjs，确保静态 ESM 零环路）。

import { readFileContained } from 'skill-family-harness-node';
import { basename } from 'node:path';
import { humanizeDocumentBaseTitle } from '../human-semantic-summary.mjs';
import { cleanInlinePlain, sanitizePublicText } from '../markdown-render.mjs';
import { cleanString } from '../review-state.mjs';
import { IN_REPO_TARGET_TYPES, TARGET_TYPE_LABELS_ZH } from './shared.mjs';
import { extractReferencedReqIdsFromMarkdown } from './markdown-codec.mjs';

export function computeInRepoRequirementTargetDetails(snapshot, reqUid) {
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

export function computeInRepoRequirementTargets(snapshot, reqUid) {
  return computeInRepoRequirementTargetDetails(snapshot, reqUid).codes;
}

export async function collectDocumentReferenceTargetsByReqId(repoReal, snapshot, items, snapNodeByCode) {
  const byReq = new Map();
  const knownReqIdMap = new Map();
  for (const it of items) {
    if (it?.id) knownReqIdMap.set(String(it.id).toUpperCase(), it.id);
  }
  if (knownReqIdMap.size === 0) return byReq;

  const pushTarget = (reqId, linked) => {
    if (!linked || !IN_REPO_TARGET_TYPES.has(linked.type)) return;
    const code = cleanString(linked.code || linked.id || String(linked.uid || '').split(':')[1] || '', 80);
    if (!code) return;
    let map = byReq.get(reqId);
    if (!map) {
      map = new Map();
      byReq.set(reqId, map);
    }
    if (map.has(code)) return;
    map.set(code, {
      uid: linked.uid || '',
      code,
      path: linked.path ? sanitizePublicText(linked.path) : '',
      title: humanizeDocumentBaseTitle(linked.path || '', linked.title || '') || code,
      typeLabel: linked.typeLabel || TARGET_TYPE_LABELS_ZH[linked.type] || '关联制品',
    });
  };

  for (const it of items) {
    for (const rawRef of Array.isArray(it.frontmatterTargetRefs) ? it.frontmatterTargetRefs : []) {
      const hit = snapNodeByCode.get(rawRef) || snapNodeByCode.get(String(rawRef).split(':').pop() || '') || null;
      if (hit) pushTarget(it.id, hit);
    }
  }

  const candidateNodes = (Array.isArray(snapshot?.nodes) ? snapshot.nodes : []).filter(
    n => n && IN_REPO_TARGET_TYPES.has(n.type) && typeof n.path === 'string' && /\.md$/i.test(n.path),
  );
  await Promise.all(candidateNodes.map(async node => {
    try {
      const raw = await readFileContained(repoReal, node.path, { maxBytes: 128 * 1024 });
      const hits = extractReferencedReqIdsFromMarkdown(raw, knownReqIdMap);
      for (const reqId of hits) pushTarget(reqId, node);
    } catch {}
  }));

  return byReq;
}

export async function readPortfolioAllocationsLight(rootReal) {
  try {
    const parsed = JSON.parse(await readFileContained(rootReal, 'artifacts/portfolio-allocations.json', { encoding: 'utf8' }));
    return { present: true, items: Array.isArray(parsed?.items) ? parsed.items : [] };
  } catch { return { present: false, items: [] }; }
}

export function inferIdFromPortfolioItem(portItem) {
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

export function tokenizeBigramsAndWords(text) {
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

export function buildMatchedKeywords(qTokens, candTokens, limit = 10) {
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

export function buildTriggerAndRoleHint(item) {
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

export function buildDifferencePrompt(payload, item, matchedKeywords) {
  const qTitle = cleanInlinePlain(payload?.title || '');
  const qExpected = cleanInlinePlain(payload?.expectedOutcome || '');
  const kwHint = matchedKeywords.length > 0 ? `重合词「${matchedKeywords.slice(0, 4).join('、')}」` : '语义相关';
  if (qExpected && item.expectedOutcome) {
    return `${kwHint}；请对比新诉求期望结果（${qExpected.slice(0, 45)}）与已有条目「${item.title}」的边界和承接范围是否一致，确认后由人工决定独立建档或合并。`;
  }
  return `${kwHint}；请人工对比新诉求「${qTitle.slice(0, 40)}」与已有条目「${item.title}」的触发条件、适用角色与交付结果，不自动合并。`;
}
