// @requirement REQ-STUDIO-019
// @feature STU004
// @feature STU006
// @feature STU022
// @scenario S-027
// 受管制品文档、结构化契约与 Archify 资源安全读取渲染

import { basename, extname } from 'node:path';
import { readFileContained } from 'skill-family-harness-node';
import { parse as parseYaml } from 'yaml';
import { humanizeDocumentBaseTitle, summarizeStructuredJsonForHumans } from '../human-semantic-summary.mjs';
import { escapeHtml, extractArtifactBrief, renderMarkdownToHtml, sanitizePublicText } from '../markdown-render.mjs';
import { SAFE_EXTRA_DOCS, normalizeSafeRelativeAssetPath, parseMarkdownFrontmatterSafe } from './shared.mjs';

const FM_RELATION_FIELD_LABELS = Object.freeze({
  related_requirements: '所属需求',
  requirements: '所属需求',
  parent_requirement: '所属需求',
  requirement: '所属需求',
  related_stories: '关联故事',
  user_stories: '关联故事',
  related_features: '覆盖特性',
  features: '覆盖特性',
  related_scenarios: '场景剧本',
  scenarios: '场景剧本',
  related_specs: '实施规格',
  specs: '实施规格',
  design_docs: '架构设计',
  related_designs: '架构设计',
  depends_on: '前置依赖',
});

function isPlaceholderTitle(val) {
  const s = String(val ?? '').trim();
  return !s || s === '未命名文档';
}

function readTitleFromMarkdownMap(contentsMap, pathHint, codeLower) {
  if (!contentsMap || typeof contentsMap.get !== 'function') return '';
  const extractTitle = raw => {
    const { frontmatter, body } = parseMarkdownFrontmatterSafe(String(raw || ''));
    const fmTitle = String(frontmatter?.title ?? '').trim();
    if (!isPlaceholderTitle(fmTitle)) return fmTitle;
    const h1 = /^#\s+(.+)$/m.exec(String(body || ''));
    const h1Title = h1 ? h1[1].trim() : '';
    return isPlaceholderTitle(h1Title) ? '' : h1Title;
  };
  if (pathHint && contentsMap.has(pathHint)) {
    const found = extractTitle(contentsMap.get(pathHint));
    if (found) return found;
  }
  if (typeof contentsMap.entries === 'function') {
    for (const [p, text] of contentsMap.entries()) {
      const normP = String(p || '').replace(/\\/g, '/').toLowerCase();
      if (!normP.startsWith('artifacts/scenarios/') && !normP.includes('/scenarios/')) continue;
      const base = basename(normP, extname(normP)).toLowerCase();
      const { frontmatter } = parseMarkdownFrontmatterSafe(String(text || ''));
      const fmId = String(frontmatter?.id ?? '').trim().toLowerCase();
      if (base === codeLower || fmId === codeLower || base.startsWith(`${codeLower}-`)) {
        const found = extractTitle(text);
        if (found) return found;
      }
    }
  }
  return '';
}

function resolveFrontmatterRelations(frontmatter, snapshotNodes = [], contentsMap = null) {
  if (!frontmatter || typeof frontmatter !== 'object') return [];
  const nodeMap = new Map();
  const putKey = (k, n) => {
    const s = String(k ?? '').trim();
    if (!s) return;
    if (!nodeMap.has(s)) nodeMap.set(s, n);
    const low = s.toLowerCase();
    if (!nodeMap.has(low)) nodeMap.set(low, n);
  };
  for (const n of Array.isArray(snapshotNodes) ? snapshotNodes : []) {
    if (!n) continue;
    putKey(n.uid, n);
    putKey(n.code, n);
    putKey(n.id, n);
    putKey(n.path, n);
  }
  const out = [];
  const seen = new Set();
  for (const [fk, fv] of Object.entries(frontmatter)) {
    const label = FM_RELATION_FIELD_LABELS[String(fk).toLowerCase()];
    if (!label) continue;
    const rawVals = Array.isArray(fv) ? fv : [fv];
    for (const rv of rawVals) {
      const code = String(rv ?? '').trim();
      if (!code) continue;
      const tailCode = code.includes(':') ? code.split(':').slice(1).join(':') : code;
      const codeLow = code.toLowerCase();
      const tailLow = tailCode.toLowerCase();
      const hit = nodeMap.get(code) || nodeMap.get(tailCode) || nodeMap.get(codeLow) || nodeMap.get(tailLow) || null;
      const hitCandidate = hit ? (humanizeDocumentBaseTitle(hit.path || '', hit.title || '') || hit.title || '') : '';
      let resolvedTitle = !isPlaceholderTitle(hitCandidate) ? hitCandidate : '';
      if (!resolvedTitle) {
        const mdTitle = readTitleFromMarkdownMap(contentsMap, hit?.path || '', tailLow);
        if (mdTitle) resolvedTitle = humanizeDocumentBaseTitle(hit?.path || '', mdTitle) || mdTitle;
      }
      if (isPlaceholderTitle(resolvedTitle)) {
        const fallbackHuman = humanizeDocumentBaseTitle('', tailCode);
        resolvedTitle = !isPlaceholderTitle(fallbackHuman) ? fallbackHuman : tailCode;
      }
      const dedupeKey = `${label}:${hit?.code || tailCode}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      out.push({
        label,
        code: hit?.code || tailCode,
        path: hit?.path || '',
        title: resolvedTitle,
      });
    }
  }
  return out;
}

function buildStructuredContractHtml(parsed, cleanPath, rawSanitized = '') {
  const fmtVal = v => {
    if (v === null || v === undefined) return '—';
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (Array.isArray(v)) return `[${v.length} 项] ${v.slice(0, 4).map(x => (typeof x === 'object' ? (x?.title || x?.name || x?.id || '{…}') : String(x))).join(' | ')}`;
    return JSON.stringify(v).slice(0, 120);
  };
  const docTitle = humanizeDocumentBaseTitle(cleanPath, parsed?.title || '');
  const humanSummary = summarizeStructuredJsonForHumans(parsed, docTitle);
  const bulletListHtml = Array.isArray(humanSummary?.bullets) && humanSummary.bullets.length > 0
    ? `<ul class="st-prose-list">${humanSummary.bullets.map(b => `<li>${escapeHtml(b)}</li>`).join('')}</ul>`
    : '';
  const summaryCardHtml = `<div class="st-contract-notice" data-doc-path="${escapeHtml(cleanPath)}" title="${escapeHtml(cleanPath)}"><strong>${escapeHtml(humanSummary?.headline || docTitle)}</strong>${bulletListHtml}</div>`;

  const detailBlocks = [];
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const scalars = [];
    const collections = [];
    const nested = [];
    for (const [k, v] of Object.entries(parsed)) {
      if (['__proto__', 'constructor', 'prototype'].includes(k)) continue;
      if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) scalars.push([k, v]);
      else if (Array.isArray(v)) collections.push([k, v]);
      else nested.push([k, v]);
    }
    if (scalars.length > 0) {
      detailBlocks.push(`<h3 class="st-prose-heading">核心基础字段</h3><div class="st-table-wrap"><table class="st-prose-table"><thead><tr><th>字段键名</th><th>字段值</th></tr></thead><tbody>${scalars.slice(0, 30).map(([k, v]) => `<tr><td><code>${escapeHtml(k)}</code></td><td>${escapeHtml(String(v ?? '—'))}</td></tr>`).join('')}</tbody></table></div>`);
    }
    for (const [k, arr] of collections.slice(0, 8)) {
      detailBlocks.push(`<h3 class="st-prose-heading">${escapeHtml(k)}（共 ${arr.length} 项）</h3>`);
      if (arr.length === 0) {
        detailBlocks.push('<p class="st-muted-xs">空列表 []</p>');
      } else if (arr.every(x => x && typeof x === 'object' && !Array.isArray(x))) {
        const colKeys = [...new Set(arr.slice(0, 20).flatMap(o => Object.keys(o)))].slice(0, 6);
        detailBlocks.push(`<div class="st-table-wrap"><table class="st-prose-table"><thead><tr>${colKeys.map(c => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead><tbody>${arr.slice(0, 40).map(row => `<tr>${colKeys.map(c => `<td>${escapeHtml(fmtVal(row[c]))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      } else {
        detailBlocks.push(`<ul>${arr.slice(0, 30).map(x => `<li><code>${escapeHtml(fmtVal(x))}</code></li>`).join('')}</ul>`);
      }
    }
    for (const [k, obj] of nested.slice(0, 8)) {
      const subRows = Object.entries(obj).slice(0, 20).map(([sk, sv]) => `<tr><td><code>${escapeHtml(sk)}</code></td><td>${escapeHtml(fmtVal(sv))}</td></tr>`).join('');
      detailBlocks.push(`<h3 class="st-prose-heading">${escapeHtml(k)}</h3><div class="st-table-wrap"><table class="st-prose-table"><thead><tr><th>键名</th><th>值</th></tr></thead><tbody>${subRows}</tbody></table></div>`);
    }
  } else if (Array.isArray(parsed)) {
    detailBlocks.push(`<p class="st-muted-xs">顶层数组，共 ${parsed.length} 条记录。</p><ul>${parsed.slice(0, 40).map(x => `<li><code>${escapeHtml(fmtVal(x))}</code></li>`).join('')}</ul>`);
  }
  if (rawSanitized) {
    detailBlocks.push(`<pre class="st-code-block"><code>${escapeHtml(rawSanitized)}</code></pre>`);
  }
  const foldHtml = `<details class="st-page-diagnostics-fold"><summary>查看原始结构化数据与路径明细</summary><div class="st-details-body">${detailBlocks.join('\n')}</div></details>`;
  return `${summaryCardHtml}\n${foldHtml}`;
}

export async function readRepoDocument(record, cachedEntry, { path: rawPath, uid: rawUid } = {}) {
  const normRawPath = String(rawPath ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '').split('#')[0];
  const matchedMeta = (rawUid ? cachedEntry.publicSnapshot.reviewItems?.find(i => i.uid === rawUid || i.target === rawUid) : null)
    || cachedEntry.publicSnapshot.reviewItems?.find(i => i.path === normRawPath)
    || cachedEntry.publicSnapshot.nodes?.find(n => n.path === normRawPath);
  if (rawUid && cachedEntry.inlineDocs.has(rawUid)) {
    const inline = cachedEntry.inlineDocs.get(rawUid);
    return {
      ok: true,
      repoId: record.id,
      uid: rawUid,
      path: rawPath || rawUid,
      format: 'markdown',
      isMachineContract: false,
      title: inline.title,
      summary: inline.summary || matchedMeta?.summary || '',
      frontmatter: inline.frontmatter || {},
      headings: inline.headings,
      html: inline.html,
    };
  }
  const cleanPath = String(rawPath ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '').split('#')[0];
  if (!cleanPath || cleanPath.startsWith('/') || cleanPath.split('/').includes('..')) {
    throw Object.assign(new Error('非法的文档路径请求；禁止绝对路径或上级目录跳转。'), { statusCode: 400 });
  }
  const known = cachedEntry.contents.has(cleanPath)
    || cachedEntry.publicSnapshot.nodes.some(n => n.path === cleanPath)
    || Boolean(cachedEntry.publicSnapshot.reviewItems?.some(i => i.path === cleanPath))
    || Boolean(cachedEntry.companionPaths?.has(cleanPath))
    || SAFE_EXTRA_DOCS.has(cleanPath);
  if (!known) {
    throw Object.assign(new Error('请求的文档不在当前仓库制品图受管读取范围内。'), { statusCode: 404 });
  }
  let rawText = cachedEntry.contents.get(cleanPath);
  if (rawText === undefined) {
    try { rawText = await readFileContained(record.realPath, cleanPath, { encoding: 'utf8' }); }
    catch { throw Object.assign(new Error('未找到对应的制品原件文件。'), { statusCode: 404 }); }
  }
  const sanitized = sanitizePublicText(rawText);
  const ext = extname(cleanPath).toLowerCase();
  if (ext === '.md') {
    const { frontmatter, body } = parseMarkdownFrontmatterSafe(sanitized);
    const brief = extractArtifactBrief({
      rawText: body,
      frontmatter,
      fallbackTitle: String(frontmatter.title || matchedMeta?.title || basename(cleanPath)),
      code: String(matchedMeta?.code || frontmatter.id || ''),
      typeLabel: matchedMeta?.typeLabel || '',
      path: cleanPath,
    });
    const finalTitle = humanizeDocumentBaseTitle(cleanPath, brief.title || String(frontmatter.title ?? '')) || brief.title || basename(cleanPath);
    const resolvedRelations = resolveFrontmatterRelations(frontmatter, cachedEntry.publicSnapshot.nodes || [], cachedEntry.contents);
    const rendered = renderMarkdownToHtml(body, {
      idPrefix: 'doc-sec',
      heroMeta: {
        title: finalTitle,
        summary: matchedMeta?.summary || brief.summary,
        code: String(matchedMeta?.code || frontmatter.id || ''),
        typeLabel: matchedMeta?.typeLabel || '受管制品说明',
        path: cleanPath,
        status: String(frontmatter.status || matchedMeta?.status || ''),
        frontmatter,
        resolvedRelations,
      },
    });
    return {
      ok: true,
      repoId: record.id,
      path: cleanPath,
      format: 'markdown',
      isMachineContract: false,
      title: humanizeDocumentBaseTitle(cleanPath, rendered.title || finalTitle) || finalTitle,
      summary: matchedMeta?.summary || brief.summary,
      frontmatter,
      resolvedRelations,
      headings: rendered.headings,
      html: rendered.html,
    };
  }
  if (ext === '.json' || ext === '.yaml' || ext === '.yml') {
    let parsed = null;
    try { parsed = ext === '.json' ? JSON.parse(sanitized) : parseYaml(sanitized); } catch {}
    const html = parsed !== null
      ? buildStructuredContractHtml(parsed, cleanPath, sanitized)
      : `<details class="st-page-diagnostics-fold" open><summary>查看原始结构化数据与路径明细</summary><pre class="st-code-block"><code>${escapeHtml(sanitized)}</code></pre></details>`;
    const humanJsonTitle = humanizeDocumentBaseTitle(cleanPath, String(parsed?.title || ''));
    return {
      ok: true,
      repoId: record.id,
      path: cleanPath,
      format: ext === '.json' ? 'json' : 'yaml',
      isMachineContract: true,
      rawText: sanitized,
      title: humanJsonTitle || String(parsed?.title || basename(cleanPath)),
      frontmatter: {},
      headings: [],
      html,
    };
  }
  return {
    ok: true,
    repoId: record.id,
    path: cleanPath,
    format: ext.slice(1) || 'text',
    isMachineContract: false,
    rawText: sanitized,
    title: basename(cleanPath),
    frontmatter: {},
    headings: [],
    html: `<pre class="st-code-block"><code>${escapeHtml(sanitized)}</code></pre>`,
  };
}

export async function readRepoArchifyAsset(record, cachedEntry, rawAssetPath) {
  const cleanPath = normalizeSafeRelativeAssetPath(rawAssetPath);
  if (!cleanPath) {
    throw Object.assign(new Error('非法的 Archify 资源路径请求。'), { statusCode: 400 });
  }
  const exactAllowed = Boolean(cachedEntry.allowedArchifyFiles?.has(cleanPath));
  const dirAllowed = [...(cachedEntry.allowedArchifyDirs ?? [])].some(dir => {
    const norm = String(dir ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
    return norm && norm !== '.' && cleanPath.startsWith(`${norm}/`);
  });
  if (!exactAllowed && !dirAllowed) {
    throw Object.assign(new Error('请求的图谱文件不在受管 Archify 目录白名单内。'), { statusCode: 404 });
  }
  const bytes = await readFileContained(record.realPath, cleanPath);
  return { cleanPath, bytes };
}
