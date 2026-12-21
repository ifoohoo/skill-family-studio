// @requirement REQ-STUDIO-019
// @feature STU004
// @feature STU006
// @feature STU022
// @scenario S-027
// 仓库专题文稿、生命周期故事包与 Archify 图表集合加载器

import { readdir } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { readFileContained, resolveContained } from 'skill-family-harness-node';
import { cleanInlinePlain, extractArtifactBrief, renderMarkdownToHtml, sanitizePublicText } from '../markdown-render.mjs';
import { normalizeSafeRelativeAssetPath, parseMarkdownFrontmatterSafe, readJsonSafeContained } from './shared.mjs';
import { loadStudioWorkspaceConfig, resolveEffectiveCollections } from './workspace-config.mjs';

export async function loadArchifyCollection(repoReal, manifestRel, extraItems, archifyDiagrams, allowedArchifyFiles, allowedArchifyDirs) {
  const ms = await readJsonSafeContained(repoReal, manifestRel);
  if (!ms) return;
  for (const doc of ms.documents ?? []) {
    if (doc.markdown && typeof doc.markdown === 'string') {
      try {
        const mdRaw = sanitizePublicText(await readFileContained(repoReal, doc.markdown, { encoding: 'utf8' }));
        const { frontmatter, body } = parseMarkdownFrontmatterSafe(mdRaw);
        const code = String(doc.pageId || basename(doc.markdown, '.md')).toUpperCase();
        const brief = extractArtifactBrief({
          rawText: body,
          frontmatter,
          fallbackTitle: doc.title,
          code,
          typeLabel: '业务专题文稿',
          path: doc.markdown,
        });
        const rendered = renderMarkdownToHtml(body, {
          idPrefix: `art-${doc.pageId || 'doc'}`,
          heroMeta: {
            title: sanitizePublicText(doc.title || brief.title),
            summary: doc.summary ? cleanInlinePlain(doc.summary) : brief.summary,
            code,
            typeLabel: '业务专题文稿',
            path: doc.markdown,
            status: String(frontmatter.status || 'active'),
            frontmatter,
          },
        });
        extraItems.push({
          uid: `business_article:${doc.pageId || basename(doc.markdown, '.md')}`,
          target: `business_article:${doc.pageId || basename(doc.markdown, '.md')}`,
          type: 'business_article',
          typeLabel: '业务专题文稿',
          category: 'business_articles',
          layer: 'domain',
          layerOrder: 2,
          layerLabel: '领域与决策',
          code,
          title: sanitizePublicText(doc.title || rendered.title || brief.title || basename(doc.markdown)),
          summary: cleanInlinePlain(doc.summary || brief.summary),
          path: doc.markdown,
          status: String(frontmatter.status || 'active'),
          isDesignNode: true,
          inDegree: 0,
          outDegree: (doc.figures ?? []).length,
          inlineDoc: { title: doc.title || rendered.title, summary: cleanInlinePlain(doc.summary || brief.summary), frontmatter, headings: rendered.headings, html: rendered.html },
        });
      } catch {}
    }
    for (const fig of doc.figures ?? []) {
      if (!fig?.html) continue;
      const cleanHtml = normalizeSafeRelativeAssetPath(fig.html);
      if (!cleanHtml) continue;
      allowedArchifyFiles.add(cleanHtml);
      const figDir = dirname(cleanHtml);
      if (figDir && figDir !== '.') allowedArchifyDirs.add(figDir);
      const safeResources = [];
      for (const r of Array.isArray(fig.resources) ? fig.resources : []) {
        const cleanRes = normalizeSafeRelativeAssetPath(r);
        if (cleanRes) {
          allowedArchifyFiles.add(cleanRes);
          safeResources.push(cleanRes);
        }
      }
      archifyDiagrams.push({
        id: fig.id,
        title: sanitizePublicText(fig.title || fig.id),
        summary: cleanInlinePlain(fig.summary || fig.subtitle || doc.summary || `${sanitizePublicText(fig.title || fig.id)}交互式架构说明图`),
        docPageId: doc.pageId ? String(doc.pageId) : null,
        docTitle: sanitizePublicText(doc.title || ''),
        htmlPath: cleanHtml,
        resources: safeResources,
        bindings: Array.isArray(fig.bindings)
          ? fig.bindings
              .filter(b => b?.nodeId && b?.pageId)
              .map(b => ({
                nodeId: String(b.nodeId),
                pageId: String(b.pageId),
                anchor: b.anchor ? String(b.anchor) : null,
              }))
          : [],
      });
    }
  }
}

export async function loadLifecycleStoryPack(repoReal, col) {
  const items = [];
  const storiesRel = col.storiesJson || null;
  const storiesRaw = storiesRel ? await readJsonSafeContained(repoReal, storiesRel) : null;
  const groups = storiesRaw?.groups ?? {};

  const gapMap = new Map();
  if (col.comparisonMarkdown) {
    try {
      const compMd = sanitizePublicText(await readFileContained(repoReal, col.comparisonMarkdown, { encoding: 'utf8' }));
      const gapRegex = /^###\s+(US-\d{3,})\s*\u00b7\s*(.+)$/gm;
      const matches = [...compMd.matchAll(gapRegex)];
      const tableMatch = /^##\s+全部.*旧故事/m.exec(compMd);
      const tableStart = tableMatch ? tableMatch.index : -1;
      for (let idx = 0; idx < matches.length; idx += 1) {
        const m = matches[idx];
        const start = m.index + m[0].length;
        const end = idx + 1 < matches.length ? matches[idx + 1].index : (tableStart > start ? tableStart : compMd.length);
        gapMap.set(m[1].trim(), compMd.slice(start, end).trim());
      }
    } catch {}
  }

  if (col.explanationsDir) {
    try {
      const expDir = await resolveContained(repoReal, col.explanationsDir);
      const expFiles = (await readdir(expDir)).filter(n => /^\d+\.md$/i.test(n)).sort();
      for (const fileName of expFiles) {
        const num = fileName.replace(/\.md$/i, '');
        const relFile = `${col.explanationsDir.replace(/\/$/, '')}/${fileName}`;
        const md = sanitizePublicText(await readFileContained(repoReal, relFile, { encoding: 'utf8' }));
        const lcId = (/故事编号\s+(LC-\d+)/i.exec(md)?.[1] || `LC-${num}`).toUpperCase();
        const brief = extractArtifactBrief({ rawText: md, fallbackTitle: lcId, code: lcId, typeLabel: '生命周期讲解', path: relFile });
        const cleanTitle = (brief.title || lcId).replace(/^\d+\s*[\u00b7\-—:：|]\s*/, '').trim();
        const rendered = renderMarkdownToHtml(md, {
          idPrefix: `lc-${num}`,
          stripNavLine: true,
          heroMeta: {
            title: cleanTitle,
            summary: brief.summary,
            code: lcId,
            typeLabel: '生命周期讲解',
            path: relFile,
            status: 'active',
          },
        });
        items.push({
          uid: `lifecycle:${lcId}`,
          target: `lifecycle:${lcId}`,
          type: 'lifecycle',
          typeLabel: '生命周期讲解',
          category: 'lc_explanations',
          layer: 'product',
          layerOrder: 1,
          layerLabel: '产品与故事',
          code: lcId,
          title: cleanTitle,
          summary: brief.summary,
          path: relFile,
          status: 'active',
          isDesignNode: true,
          inDegree: 0,
          outDegree: 0,
          inlineDoc: { title: `${lcId} — ${cleanTitle}`, summary: brief.summary, headings: rendered.headings, html: rendered.html },
        });
      }
    } catch {}
  }

  for (const st of storiesRaw?.stories ?? []) {
    const fields = st.fields ?? {};
    const gapBody = gapMap.get(st.id) || '';
    const mdLines = [
      `## ${st.id} — ${st.title}`,
      '',
      `- **所属能力分组**：${groups[st.group] ?? st.group ?? '默认分组'}`,
      ...Object.entries(fields).map(([k, v]) => `- **${k}**：${v}`),
    ];
    if (gapBody) {
      mdLines.push('', '## 新旧承接对照说明', '', gapBody);
    }
    const rawStoryLead = cleanInlinePlain(fields['价值'] || fields['目标'] || fields['以便'] || Object.values(fields)[0] || '');
    const storySummary = rawStoryLead.length > 105 ? `${rawStoryLead.slice(0, 99).replace(/[，、；：,\s]+$/, '')}…` : (rawStoryLead || `${groups[st.group] ?? '核心流程'}相关用户故事`);
    const rendered = renderMarkdownToHtml(sanitizePublicText(mdLines.join('\n')), {
      idPrefix: `us-${st.id.toLowerCase()}`,
      heroMeta: {
        title: sanitizePublicText(st.title),
        summary: storySummary,
        code: st.id,
        typeLabel: gapBody ? '差异对照故事' : '原始需求故事',
        path: `${storiesRel}#${st.id}`,
        status: gapBody ? 'accepted' : 'active',
        frontmatter: { 能力分组: groups[st.group] ?? st.group ?? '默认分组' },
      },
    });
    items.push({
      uid: `lifecycle_story:${st.id}`,
      target: `lifecycle_story:${st.id}`,
      type: 'lifecycle_story',
      typeLabel: gapBody ? '差异对照故事' : '原始需求故事',
      category: gapBody ? 'gap_resolutions' : 'us_stories',
      layer: 'product',
      layerOrder: 1,
      layerLabel: '产品与故事',
      code: st.id,
      title: sanitizePublicText(st.title),
      summary: storySummary,
      path: `${storiesRel}#${st.id}`,
      status: gapBody ? 'accepted' : 'active',
      isDesignNode: true,
      inDegree: 0,
      outDegree: 0,
      inlineDoc: { title: `${st.id} — ${st.title}`, summary: storySummary, headings: rendered.headings, html: rendered.html },
    });
  }
  return items;
}

export async function loadRepoCollections(repoReal) {
  const studioCfg = await loadStudioWorkspaceConfig(repoReal);
  const collections = await resolveEffectiveCollections(repoReal, studioCfg);
  const extraItems = [];
  const archifyDiagrams = [];
  const allowedArchifyFiles = new Set();
  const allowedArchifyDirs = new Set();

  for (const col of collections) {
    try {
      if (col.kind === 'archify-model-scenes' && col.manifestJson) {
        await loadArchifyCollection(repoReal, col.manifestJson, extraItems, archifyDiagrams, allowedArchifyFiles, allowedArchifyDirs);
      } else if (col.kind === 'lifecycle-story-pack') {
        extraItems.push(...await loadLifecycleStoryPack(repoReal, col));
      }
    } catch {}
  }
  const lifecycleDocPaths = new Set();
  for (const col of studioCfg.collections ?? []) {
    if (col?.kind !== 'lifecycle-collaboration-model') continue;
    for (const k of ['modelJson', 'registryJson', 'architectureDoc', 'roadmapSpec']) {
      const clean = normalizeSafeRelativeAssetPath(col[k]);
      if (clean) lifecycleDocPaths.add(clean);
    }
  }

  // 若无声明式 Archify 清单，通用兜底发现 artifacts/diagrams/**/*.html
  if (archifyDiagrams.length === 0) {
    try {
      const diagRoot = await resolveContained(repoReal, 'artifacts/diagrams');
      const entries = await readdir(diagRoot, { withFileTypes: true });
      for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (e.isFile() && e.name.endsWith('.html')) {
          const relHtml = `artifacts/diagrams/${e.name}`;
          allowedArchifyFiles.add(relHtml);
          allowedArchifyDirs.add('artifacts/diagrams');
          archifyDiagrams.push({
            id: basename(e.name, '.html'),
            title: basename(e.name, '.html'),
            docPageId: null,
            docTitle: '',
            htmlPath: relHtml,
            resources: [],
            bindings: [],
          });
        }
      }
    } catch {}
  }

  return { studioCfg, extraItems, archifyDiagrams, allowedArchifyFiles, allowedArchifyDirs, lifecycleDocPaths };
}
