// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 仓库目录树规范化、自然前缀分组、提及候选与编辑器令牌插入

import { t } from '../../i18n.mjs';
import {
  computeDisambiguatedLabels,
  describeDocumentIdentity,
  extractPathDisambiguator,
  humanizeDocumentBaseTitle,
} from '../../human-semantic-summary.mjs';

export function formatTreeBaseName(name, maxLen = 34) {
  void maxLen;
  return String(name || '');
}

export function readDialogueTreePref(dlg) {
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage?.getItem === 'function') {
      const stored = localStorage.getItem('studio.dialogueTree.pref');
      if (stored === 'open' || stored === 'collapsed' || stored === 'auto') return stored;
    }
  } catch {}
  const mem = dlg?.treeCollapsePref;
  if (mem === 'open' || mem === 'collapsed' || mem === 'auto') return mem;
  return 'auto';
}

export function writeDialogueTreePref(dlg, val) {
  if (dlg && typeof dlg === 'object') dlg.treeCollapsePref = val;
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage?.setItem === 'function') {
      localStorage.setItem('studio.dialogueTree.pref', val);
    }
  } catch {}
}

function extractNaturalTreePrefixes(rawTitle) {
  const s = String(rawTitle || '').trim();
  if (s.length < 8) return [];
  const out = new Set();
  const tryAdd = endIdx => {
    if (endIdx < 6 || endIdx > 32 || endIdx >= s.length) return;
    const rem = s.slice(endIdx).replace(/^[\s\-_：:/—|｜]+/, '').trim();
    if (rem.length >= 2) out.add(s.slice(0, endIdx));
  };
  const sepRe = /[\s\-_.：:/—|｜】\]]/g;
  let m;
  while ((m = sepRe.exec(s)) !== null) {
    tryAdd(m.index + m[0].length);
  }
  const verRe = /v\d+(?:\.\d+)*\s*/gi;
  while ((m = verRe.exec(s)) !== null) {
    tryAdd(m.index + m[0].length);
  }
  return [...out];
}

export function bucketTreeCategoryItemsBySharedPrefix(enrichedItems) {
  if (!Array.isArray(enrichedItems) || enrichedItems.length < 3) {
    return (enrichedItems || []).map(item => ({ type: 'single', item }));
  }
  const itemPrefixes = enrichedItems.map(it => extractNaturalTreePrefixes(it.humanName));
  const unassigned = new Set(enrichedItems.map((_, idx) => idx));
  const assignedByIdx = new Map();

  while (unassigned.size >= 3) {
    const counts = new Map();
    for (const idx of unassigned) {
      for (const p of itemPrefixes[idx]) {
        let bucket = counts.get(p);
        if (!bucket) {
          bucket = [];
          counts.set(p, bucket);
        }
        bucket.push(idx);
      }
    }
    const eligible = [];
    for (const [prefix, idxs] of counts.entries()) {
      if (idxs.length >= 3) eligible.push([prefix, idxs]);
    }
    if (eligible.length === 0) break;

    const nonStranding = eligible.filter(([prefix, idxs]) => {
      for (const [ancPrefix, ancIdxs] of eligible) {
        if (ancPrefix !== prefix && prefix.startsWith(ancPrefix)) {
          const diff = ancIdxs.length - idxs.length;
          if (diff > 0 && diff < 3) return false;
        }
      }
      return true;
    });
    const candidates = nonStranding.length > 0 ? nonStranding : eligible;
    candidates.sort((a, b) => {
      if (b[0].length !== a[0].length) return b[0].length - a[0].length;
      if (b[1].length !== a[1].length) return b[1].length - a[1].length;
      return a[1][0] - b[1][0];
    });

    const [bestPrefix, bestIdxs] = candidates[0];
    for (const idx of bestIdxs) {
      assignedByIdx.set(idx, bestPrefix);
      unassigned.delete(idx);
    }
  }

  const segments = [];
  const emitted = new Set();
  for (let i = 0; i < enrichedItems.length; i += 1) {
    if (emitted.has(i)) continue;
    const rawPrefix = assignedByIdx.get(i);
    if (!rawPrefix) {
      emitted.add(i);
      segments.push({ type: 'single', item: enrichedItems[i] });
      continue;
    }
    const groupItems = [];
    for (let j = i; j < enrichedItems.length; j += 1) {
      if (assignedByIdx.get(j) === rawPrefix) {
        emitted.add(j);
        groupItems.push(enrichedItems[j]);
      }
    }
    const prefixTrimmed = rawPrefix.replace(/[\s\-_：:/—|｜]+$/, '').trim() || rawPrefix.trim();
    segments.push({
      type: 'group',
      rawPrefix,
      prefixTrimmed,
      groupItems,
    });
  }
  return segments;
}

export function resolveReqTargetDisplay(raw, snap) {
  if (raw && typeof raw === 'object') {
    const code = String(raw.code || raw.uid || '').trim();
    const title = String(raw.title || '').trim() || humanizeDocumentBaseTitle(raw.path || '', code) || code;
    const typeLabel = String(raw.typeLabel || '').trim() || t('common.link_artifact');
    return { uid: raw.uid || code, code, path: raw.path || '', title, typeLabel };
  }
  const s = String(raw || '').trim();
  const tailCode = s.includes(':') ? s.split(':').slice(1).join(':') : s;
  const hit = (snap?.nodes || []).find(n => n && (n.uid === s || n.code === s || n.code === tailCode || n.id === tailCode)) || null;
  if (hit) {
    const typeMap = {
      user_story: t('common.user_story'),
      feature: t('common.product_feature'),
      spec: t('common.spec_ui_2710'),
      scenario: t('common.scenario'),
      design: t('common.architecture_design'),
      e2e_test: t('common.verify'),
    };
    return {
      uid: hit.uid || s,
      code: hit.code || tailCode,
      path: hit.path || '',
      title: humanizeDocumentBaseTitle(hit.path || '', hit.title || '') || hit.title || tailCode,
      typeLabel: hit.typeLabel || typeMap[hit.type] || t('common.link_artifact'),
    };
  }
  if (/^(?:scenario:)?S-\d+$/i.test(s)) {
    return { uid: s, code: tailCode.toUpperCase(), path: '', title: t('common.scenario_ui_2993'), typeLabel: t('common.scenario') };
  }
  if (/^(?:feature:)?(?:STU|FEAT-?)\d+$/i.test(s)) {
    return { uid: s, code: tailCode.toUpperCase(), path: '', title: t('common.product_feature_ui_2994'), typeLabel: t('common.product_feature') };
  }
  if (/^design-/i.test(tailCode)) {
    return { uid: s, code: tailCode, path: '', title: humanizeDocumentBaseTitle('', tailCode) || t('common.architecture_design_ui_2995'), typeLabel: t('common.architecture_design') };
  }
  return { uid: s, code: tailCode, path: '', title: humanizeDocumentBaseTitle('', tailCode) || tailCode, typeLabel: t('common.link_artifact') };
}

function classifyRepoFile(entry) {
  const rel = String(entry?.relPath || entry?.path || entry?.name || '').trim();
  const ext = String(entry?.ext || (rel.includes('.') ? `.${rel.split('.').pop().toLowerCase()}` : '')).toLowerCase();
  const rawCat = String(entry?.category || '').trim();
  if (rawCat === 'doc' || rawCat === 'docs') return 'docs';
  if (rawCat === 'sheet' || rawCat === 'spreadsheets') return 'spreadsheets';
  if (rawCat === 'html' || rawCat === 'htmlReports') return 'htmlReports';
  if (rawCat === 'script' || rawCat === 'code') return 'code';
  if (rawCat === 'config' || rawCat === 'configs') return 'configs';
  if (ext === '.md' || ext === '.markdown' || ext === '.txt') return 'docs';
  if (ext === '.xlsx' || ext === '.xls' || ext === '.xlsm' || ext === '.csv') return 'spreadsheets';
  if (ext === '.html' || ext === '.htm') return 'htmlReports';
  if (['.mjs', '.js', '.ts', '.py', '.java', '.go', '.sh'].includes(ext)) return 'code';
  if (['.json', '.yaml', '.yml', '.toml'].includes(ext)) return 'configs';
  return 'other';
}

function finalizeNormalizedTreeEntries(list, snap) {
  const nodeByPath = new Map();
  for (const n of snap?.nodes || []) {
    if (n?.path && !nodeByPath.has(n.path)) nodeByPath.set(n.path, n);
  }
  const enriched = list.map(entry => {
    const hitNode = nodeByPath.get(entry.relPath) || null;
    const identity = describeDocumentIdentity(entry.relPath, entry.displayTitle || hitNode?.title || '');
    return {
      ...entry,
      displayTitle: entry.displayTitle || identity.title || entry.name,
      kindLabel: entry.kindLabel || identity.kindLabel,
      moduleArea: entry.moduleArea || identity.moduleArea,
      isCodeFileName: entry.isCodeFileName ?? identity.isCodeFileName,
    };
  });
  const disambig = computeDisambiguatedLabels(enriched, {
    getTitle: e => e.displayTitle || e.name,
    getId: e => e.relPath,
    getContextHint: e => extractPathDisambiguator(e.relPath, e.name),
  });
  return enriched.map((entry, idx) => ({
    ...entry,
    isColliding: Boolean(disambig[idx]?.isColliding),
    disambigSuffix: disambig[idx]?.disambigSuffix || '',
    fullLabel: disambig[idx]?.fullLabel || entry.displayTitle || entry.name,
  }));
}

export function normalizeTreeEntries(treePayload, snap) {
  const rawList = treePayload?.files || treePayload?.entries || treePayload?.tree || treePayload?.items;
  if (Array.isArray(rawList) && rawList.length > 0) {
    const mapped = rawList.map(item => {
      if (typeof item === 'string') {
        const ext = item.includes('.') ? `.${item.split('.').pop().toLowerCase()}` : '';
        return { relPath: item, name: item.split('/').pop() || item, ext, category: classifyRepoFile({ relPath: item, ext }) };
      }
      const relPath = item.relPath || item.path || item.name || '';
      const name = item.name || relPath.split('/').pop() || relPath;
      const ext = item.ext || (relPath.includes('.') ? `.${relPath.split('.').pop().toLowerCase()}` : '');
      return {
        ...item,
        relPath,
        name,
        ext,
        category: classifyRepoFile({ ...item, relPath, ext }),
      };
    }).filter(x => x.relPath);
    return finalizeNormalizedTreeEntries(mapped, snap);
  }

  const out = [];
  const seen = new Set();
  const pushItem = (raw, cat) => {
    const relPath = typeof raw === 'string' ? raw : (raw?.relPath || raw?.path || raw?.name || '');
    if (!relPath || seen.has(relPath)) return;
    seen.add(relPath);
    const ext = relPath.includes('.') ? `.${relPath.split('.').pop().toLowerCase()}` : '';
    out.push({ relPath, name: relPath.split('/').pop() || relPath, ext, category: cat || classifyRepoFile({ relPath, ext }) });
  };
  const ov = snap?.unconfiguredOverview || {};
  for (const it of ov.docs || []) pushItem(it, 'docs');
  for (const it of ov.scripts || []) pushItem(it, 'code');
  for (const it of ov.spreadsheets || []) pushItem(it, 'spreadsheets');
  for (const it of ov.htmlReports || []) pushItem(it, 'htmlReports');
  for (const n of snap?.nodes || []) {
    if (n?.path) pushItem(n.path, classifyRepoFile({ relPath: n.path }));
  }
  return finalizeNormalizedTreeEntries(out, snap);
}

export function pickDefaultPreviewPath(entries) {
  if (!entries.length) return '';
  const readme = entries.find(e => /^readme\.md$/i.test(e.name)) || entries.find(e => /readme/i.test(e.relPath));
  if (readme) return readme.relPath;
  const firstDoc = entries.find(e => e.category === 'docs');
  if (firstDoc) return firstDoc.relPath;
  const firstHtml = entries.find(e => e.category === 'htmlReports');
  if (firstHtml) return firstHtml.relPath;
  return entries[0].relPath;
}

export function buildRepoMentionCandidates(entries, apiItems = []) {
  const out = [];
  const seen = new Set();
  for (const item of apiItems || []) {
    const relPath = item?.relPath || item?.path || item?.label || '';
    if (!relPath || seen.has(relPath)) continue;
    seen.add(relPath);
    const identity = describeDocumentIdentity(relPath, item.displayTitle || item.label || '');
    out.push({
      kind: item.kind || 'file',
      label: item.displayTitle || identity.title || item.label || relPath.split('/').pop() || relPath,
      displayTitle: item.displayTitle || identity.title || item.label || relPath,
      kindLabel: item.kindLabel || identity.kindLabel || item.badge || t('common.project_file'),
      relPath,
      badge: item.kindLabel || item.badge || identity.kindLabel || t('common.project_file'),
    });
  }
  for (const ent of entries || []) {
    if (!ent.relPath || seen.has(ent.relPath)) continue;
    seen.add(ent.relPath);
    out.push({
      kind: 'file',
      label: ent.displayTitle || ent.name || ent.relPath,
      displayTitle: ent.displayTitle || ent.name || ent.relPath,
      kindLabel: ent.kindLabel || t('common.project_file'),
      relPath: ent.relPath,
      badge: ent.kindLabel || (ent.ext ? ent.ext.slice(1).toUpperCase() : t('common.project_file')),
    });
  }
  const disambig = computeDisambiguatedLabels(out, {
    getTitle: x => x.displayTitle || x.label,
    getId: x => x.relPath,
    getContextHint: x => extractPathDisambiguator(x.relPath, x.relPath),
  });
  return out.map((item, idx) => ({
    ...item,
    isColliding: Boolean(disambig[idx]?.isColliding),
    disambigSuffix: disambig[idx]?.disambigSuffix || '',
  }));
}

export function insertTokenIntoComposer(textareaEl, dlgState, token) {
  const textToInsert = token.startsWith('@') ? `${token} ` : `@${token} `;
  if (!textareaEl) {
    dlgState.composerText = `${dlgState.composerText || ''}${textToInsert}`;
    return;
  }
  const cur = String(textareaEl.value ?? dlgState.composerText ?? '');
  const start = typeof textareaEl.selectionStart === 'number' ? textareaEl.selectionStart : cur.length;
  const end = typeof textareaEl.selectionEnd === 'number' ? textareaEl.selectionEnd : start;
  const nextVal = `${cur.slice(0, start)}${textToInsert}${cur.slice(end)}`;
  dlgState.composerText = nextVal;
  textareaEl.value = nextVal;
  const nextPos = start + textToInsert.length;
  try {
    textareaEl.focus({ preventScroll: true });
    textareaEl.setSelectionRange?.(nextPos, nextPos);
  } catch {}
}
