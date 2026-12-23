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
// 对话左侧真实项目文件树与 @引用浮层组件

import { t } from '../../i18n.mjs';
import { describeDocumentIdentity } from '../../human-semantic-summary.mjs';
import { createDom } from './shared-dom.mjs';
import {
  bucketTreeCategoryItemsBySharedPrefix,
  buildRepoMentionCandidates,
  formatTreeBaseName,
  insertTokenIntoComposer,
} from './state-and-tree.mjs';

export function renderMentionsListInPlace(doc, { dlg, refs, getTreeEntries }) {
  const mentionsPopoverRef = refs.mentionsPopover;
  if (!mentionsPopoverRef) return;
  const { mk } = createDom(doc);
  mentionsPopoverRef.hidden = !dlg.mentionsOpen;
  mentionsPopoverRef.classList?.toggle('hidden', !dlg.mentionsOpen);
  if (!dlg.mentionsOpen) return;
  mentionsPopoverRef.replaceChildren();
  const qMatch = /@([^\s@]*)$/.exec(String(dlg.composerText || ''));
  const q = (qMatch ? qMatch[1] : '').trim().toLowerCase();
  const allMentions = buildRepoMentionCandidates(getTreeEntries(), dlg.mentionsItems);
  const filtered = allMentions.filter(
    m => !q || (m.displayTitle || m.label || '').toLowerCase().includes(q) || m.relPath.toLowerCase().includes(q),
  ).slice(0, 12);
  if (filtered.length === 0) {
    mentionsPopoverRef.append(mk('div', t('dialogue.current_dir_file'), 'st-muted-xs'));
    return;
  }
  for (const m of filtered) {
    const mTitle = m.displayTitle || m.label || m.relPath;
    const btn = mk('button', null, 'st-focus-adv-item');
    btn.type = 'button';
    btn.dataset.relPath = m.relPath;
    btn.title = t('dialogue.mtitle_n_path_m_relpath', { m_title: mTitle, rel_path: m.relPath });
    btn.append(mk('strong', mTitle, 'st-primary-title'));
    if (m.isColliding && m.disambigSuffix) {
      const disHint = mk('span', `（${m.disambigSuffix}）`, 'st-disambig-hint');
      disHint.dataset.disambig = '1';
      btn.append(disHint);
    }
    if (m.kindLabel || m.badge) {
      btn.append(mk('span', ` ${m.kindLabel || m.badge}`, 'st-muted-xs'));
    }
    btn.addEventListener('click', () => {
      const cur = String(refs.composerTa?.value ?? dlg.composerText ?? '');
      const replaced = qMatch
        ? `${cur.slice(0, cur.length - qMatch[0].length)}@${m.relPath} `
        : `${cur}@${m.relPath} `;
      dlg.composerText = replaced;
      if (refs.composerTa) refs.composerTa.value = replaced;
      dlg.mentionsOpen = false;
      renderMentionsListInPlace(doc, { dlg, refs, getTreeEntries });
      try { refs.composerTa?.focus?.({ preventScroll: true }); } catch {}
    });
    mentionsPopoverRef.append(btn);
  }
}

export function buildDialogueTreePane(doc, {
  dlg,
  curRepoId,
  isUnconfigured,
  initialCollapsed,
  shell,
  getTreeEntries,
  refs,
  rerenderDialogue,
}) {
  const { mk, testBtn } = createDom(doc);
  let treeCollapsedNow = Boolean(initialCollapsed);

  const treePane = mk('aside', null, `st-card st-clean-tree-pane${treeCollapsedNow ? ' is-collapsed' : ''}`);
  treePane.id = 'dialogue-file-tree';
  treePane.setAttribute('data-testid', 'dialogue-file-tree');
  treePane.hidden = treeCollapsedNow;
  treePane.setAttribute('aria-hidden', treeCollapsedNow ? 'true' : 'false');

  const applyTreeCollapsedState = collapsed => {
    treeCollapsedNow = Boolean(collapsed);
    treePane.hidden = treeCollapsedNow;
    treePane.setAttribute('aria-hidden', treeCollapsedNow ? 'true' : 'false');
    if (treePane.classList?.toggle) {
      treePane.classList.toggle('is-collapsed', treeCollapsedNow);
    } else {
      treePane.className = `st-card st-clean-tree-pane${treeCollapsedNow ? ' is-collapsed' : ''}`;
    }
    if (shell.classList?.toggle) {
      shell.classList.toggle('is-tree-collapsed', treeCollapsedNow);
    } else {
      shell.className = `st-clean-dialogue-grid clean-dialogue-split is-preview-collapsed st-page-primary-canvas${treeCollapsedNow ? ' is-tree-collapsed' : ''}`;
    }
    shell.style.gridTemplateColumns = treeCollapsedNow ? 'minmax(0, 1fr)' : 'minmax(225px, 265px) minmax(0, 1fr)';
    if (refs.toggleTreeBtn) {
      refs.toggleTreeBtn.setAttribute('aria-expanded', treeCollapsedNow ? 'false' : 'true');
      if (refs.toggleTreeBtn.classList?.toggle) {
        refs.toggleTreeBtn.classList.toggle('is-active', !treeCollapsedNow);
      }
    }
  };

  const treeEntries = getTreeEntries();
  const treeHead = mk('div', null, 'st-focus-card-head');
  const treeTitleEl = mk('strong', t('dialogue.project_file_treeentries_length', { length: treeEntries.length }));
  treeHead.append(
    treeTitleEl,
    testBtn(t('dialogue.refresh'), 'dialogue-tree-refresh-btn', 'st-btn st-btn-xs', () => {
      delete dlg.treeByRepo[curRepoId];
      rerenderDialogue();
    }),
  );
  const treeSearch = mk('input', null, 'st-input');
  treeSearch.type = 'search';
  treeSearch.placeholder = t('dialogue.filter_project_file');
  treeSearch.value = dlg.treeFilter || '';
  treeSearch.setAttribute('data-testid', 'dialogue-tree-filter');
  treeSearch.setAttribute('data-preserve-focus', 'dialogue-tree-filter');

  const treeListHost = mk('div', null, 'clean-tree-scroll');
  treeListHost.setAttribute('role', 'group');
  treeListHost.setAttribute('aria-label', t('dialogue.project_file_ui_1987'));
  treeListHost.setAttribute('data-preserve-scroll', 'dialogue-tree-scroll');

  const paintTreeList = () => {
    const currentEntries = getTreeEntries();
    const currentPreviewPath = dlg.selectedPathByRepo[curRepoId] || '';
    treeTitleEl.textContent = t('dialogue.project_file_currententries_length', { length: currentEntries.length });
    if (refs.toggleTreeBtn) refs.toggleTreeBtn.textContent = t('dialogue.project_file_currententries_length', { length: currentEntries.length });
    treeListHost.replaceChildren();
    if (dlg.treeLoadingByRepo[curRepoId] && currentEntries.length === 0) {
      treeListHost.append(mk('div', t('dialogue.in_progress_read_dir'), 'st-muted-xs'));
      return;
    }
    const q = String(dlg.treeFilter || '').trim().toLowerCase();
    const filtered = currentEntries.filter(
      e => !q
        || e.relPath.toLowerCase().includes(q)
        || e.name.toLowerCase().includes(q)
        || String(e.displayTitle || '').toLowerCase().includes(q)
        || String(e.kindLabel || '').toLowerCase().includes(q),
    );
    if (filtered.length === 0) {
      treeListHost.append(mk('div', currentEntries.length === 0 ? t('dialogue.dir_none_file_in_progress_scan') : t('dialogue.no_filter_file'), 'st-muted-xs'));
      return;
    }

    const rovingEntries = [];
    const syncRovingTabIndices = activeBtn => {
      const vis = rovingEntries.filter(r => r.isVisible());
      const chosen = (activeBtn && vis.some(r => r.btn === activeBtn))
        ? activeBtn
        : (vis.find(r => r.isSelected)?.btn || vis[0]?.btn || null);
      for (const r of rovingEntries) {
        r.btn.tabIndex = r.btn === chosen ? 0 : -1;
      }
    };
    const bindRovingKeys = (btn, extraKeyHandler = null) => {
      btn.addEventListener('keydown', ev => {
        const k = ev?.key;
        if (!k) return;
        if (typeof extraKeyHandler === 'function' && extraKeyHandler(ev, k)) return;
        if (k !== 'ArrowDown' && k !== 'ArrowUp' && k !== 'Home' && k !== 'End') return;
        const vis = rovingEntries.filter(r => r.isVisible()).map(r => r.btn);
        if (!vis.length) return;
        const idx = vis.indexOf(btn);
        let nextIdx = idx;
        if (k === 'ArrowDown') nextIdx = idx < 0 ? 0 : Math.min(vis.length - 1, idx + 1);
        else if (k === 'ArrowUp') nextIdx = idx <= 0 ? 0 : idx - 1;
        else if (k === 'Home') nextIdx = 0;
        else if (k === 'End') nextIdx = vis.length - 1;
        const nextBtn = vis[nextIdx];
        if (nextBtn) {
          ev.preventDefault?.();
          syncRovingTabIndices(nextBtn);
          nextBtn.focus?.();
        }
      });
    };

    const repoPrefixOpenMap = (dlg.treePrefixGroupOpenByRepo[curRepoId] ??= {});

    const buildTreeRowEl = (item, { strippedPrefix = '', parentDetails = null, parentGroupBody = null } = {}) => {
      const f = item.entry;
      const rel = item.rel;
      const humanName = item.humanName;
      const kindLabel = item.kindLabel;
      const isStripped = Boolean(strippedPrefix && humanName.startsWith(strippedPrefix));
      const strippedTitle = isStripped
        ? (humanName.slice(strippedPrefix.length).replace(/^[\s\-_：:/—|｜]+/, '').trim() || humanName)
        : humanName;
      const shortDisplayTitle = formatTreeBaseName(strippedTitle, 34);
      const fullHumanTitle = f.isColliding && f.disambigSuffix
        ? `${humanName}（${f.disambigSuffix}）`
        : humanName;

      const isSel = currentPreviewPath === f.relPath && !dlg.previewCollapsed;
      const row = mk('div', null, `clean-tree-row${isSel ? ' is-selected' : ''}`);
      row.dataset.relPath = rel;
      row.setAttribute('data-rel-path', rel);

      const fileBtn = mk('button', null, 'clean-tree-file-btn');
      fileBtn.type = 'button';
      fileBtn.dataset.relPath = rel;
      fileBtn.setAttribute('data-rel-path', rel);
      fileBtn.setAttribute('aria-label', fullHumanTitle);
      fileBtn.dataset.fullLabel = fullHumanTitle;
      fileBtn.setAttribute('data-full-label', fullHumanTitle);
      if (isStripped) {
        fileBtn.dataset.overflowTooltip = fullHumanTitle;
        fileBtn.setAttribute('data-overflow-tooltip', fullHumanTitle);
      }
      fileBtn.title = t('dialogue.fullhumantitle_n_path_rel', { full_human_title: fullHumanTitle, rel: rel });

      const fileMain = mk('span', null, 'clean-tree-file-main');
      const titleSpan = mk('span', shortDisplayTitle, 'clean-tree-file-title st-primary-title');
      titleSpan.dataset.fullLabel = fullHumanTitle;
      titleSpan.setAttribute('data-full-label', fullHumanTitle);
      fileMain.append(titleSpan);

      if (f.isColliding && f.disambigSuffix) {
        const cleanSub = String(f.disambigSuffix).replace(/^#/, '').trim();
        const disHint = mk('span', `（${cleanSub || f.disambigSuffix}）`, 'clean-tree-file-sub st-disambig-hint');
        disHint.dataset.disambig = '1';
        fileMain.append(disHint);
      }
      fileBtn.append(fileMain);

      const kindEl = mk('span', kindLabel || '', 'clean-tree-kind-tag');
      if (!kindLabel) kindEl.hidden = true;
      fileBtn.append(kindEl);

      fileBtn.addEventListener('click', () => {
        const willOpen = !(dlg.selectedPathByRepo[curRepoId] === f.relPath && !dlg.previewCollapsed && !dlg.previewAutoSelectedByRepo[curRepoId]);
        if (!willOpen) {
          dlg.previewCollapsed = true;
        } else {
          dlg.selectedPathByRepo[curRepoId] = f.relPath;
          dlg.selectedFile = f.relPath;
          dlg.previewDismissedByRepo[curRepoId] = false;
          dlg.previewAutoSelectedByRepo[curRepoId] = false;
          dlg.previewCollapsed = false;
        }
        rerenderDialogue();
        if (willOpen && typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            const drawerEl = doc.querySelector?.('[data-testid="clean-inline-preview-drawer"]');
            const mainCanvas = doc.getElementById?.('st-main-canvas');
            if (drawerEl && mainCanvas) {
              const dRect = drawerEl.getBoundingClientRect();
              const cRect = mainCanvas.getBoundingClientRect();
              if (dRect.top < cRect.top + 8) {
                mainCanvas.scrollTop = Math.max(0, mainCanvas.scrollTop + (dRect.top - cRect.top) - 12);
              }
            }
          });
        }
      });

      rovingEntries.push({
        btn: fileBtn,
        isSelected: isSel,
        isVisible: () => (!parentDetails || parentDetails.open !== false) && (!parentGroupBody || !parentGroupBody.hidden),
      });
      bindRovingKeys(fileBtn);

      const citeBtn = mk('button', '@', 'st-btn st-btn-xs clean-tree-cite-btn');
      citeBtn.type = 'button';
      citeBtn.setAttribute('aria-label', t('dialogue.f_relpath_dialogue_input', { rel_path: f.relPath }));
      citeBtn.dataset.overflowTooltip = t('dialogue.f_relpath', { rel_path: f.relPath });
      citeBtn.setAttribute('data-overflow-tooltip', t('dialogue.f_relpath', { rel_path: f.relPath }));
      citeBtn.title = t('dialogue.f_relpath_dialogue_input', { rel_path: f.relPath });
      citeBtn.addEventListener('click', ev => {
        ev.stopPropagation();
        insertTokenIntoComposer(refs.composerTa, dlg, f.relPath);
      });

      row.append(fileBtn, citeBtn);
      return row;
    };

    const resolveEntryGroup = entry => {
      const rel = String(entry.relPath || entry.path || entry.name || '').replace(/\\/g, '/').replace(/^\.\//, '');
      if (entry.graphLayer) {
        return {
          key: String(entry.graphLayer),
          label: String(entry.graphLayerLabel || entry.graphLayer),
        };
      }
      const segs = rel.split('/').filter(Boolean);
      const topDir = segs.length > 1 ? segs[0] : '.';
      if (isUnconfigured) {
        return topDir === '.'
          ? { key: 'dir:.', label: t('dialogue.dir_file') }
          : { key: `dir:${topDir}`, label: `${topDir}/` };
      }
      if (topDir === 'artifacts') {
        const sub = String(segs[1] || '').toLowerCase();
        const subLabels = {
          requirements: ['artifacts:requirement', t('dialogue.artifact_requirement')],
          stories: ['artifacts:story', t('dialogue.artifact_user_story')],
          prd: ['artifacts:feature', t('dialogue.artifact_feature')],
          features: ['artifacts:feature', t('dialogue.artifact_feature')],
          design: ['artifacts:design', t('dialogue.artifact_design')],
          specs: ['artifacts:spec', t('dialogue.artifact_spec')],
          scenarios: ['artifacts:scenario', t('dialogue.artifact_scenario')],
          e2e: ['artifacts:test', t('dialogue.artifact_verify_test')],
          tests: ['artifacts:test', t('dialogue.artifact_verify_test')],
          reviews: ['artifacts:review', t('dialogue.artifact_review_record')],
        };
        if (subLabels[sub]) return { key: subLabels[sub][0], label: subLabels[sub][1] };
        return { key: 'artifacts:general', label: t('dialogue.artifact_graph_baseline') };
      }
      if (['packages', 'skills', 'scripts', 'src', 'bin', 'test', 'tests'].includes(topDir)) {
        return { key: 'code_and_skills', label: t('dialogue.source_skill_implementation') };
      }
      return { key: 'business_docs', label: t('dialogue.description_file') };
    };

    const groupedMap = new Map();
    for (const f of filtered) {
      const g = resolveEntryGroup(f);
      if (!groupedMap.has(g.key)) groupedMap.set(g.key, { key: g.key, label: g.label, items: [] });
      groupedMap.get(g.key).items.push(f);
    }

    const groupOrderScore = key => {
      if (key.startsWith('artifacts:requirement')) return 10;
      if (key.startsWith('artifacts:story')) return 15;
      if (key.startsWith('artifacts:feature')) return 20;
      if (key.startsWith('artifacts:design')) return 25;
      if (key.startsWith('artifacts:spec')) return 30;
      if (key.startsWith('artifacts:scenario')) return 35;
      if (key.startsWith('artifacts:test')) return 40;
      if (key.startsWith('artifacts:review')) return 45;
      if (key.startsWith('artifacts:')) return 50;
      if (key === 'code_and_skills') return 70;
      if (key === 'business_docs') return 80;
      if (key === 'dir:.') return 10;
      return 60;
    };
    const sortedGroups = [...groupedMap.values()].sort(
      (a, b) => groupOrderScore(a.key) - groupOrderScore(b.key) || a.key.localeCompare(b.key),
    );

    const selectedGroupIdx = (currentPreviewPath && !dlg.previewCollapsed && !dlg.previewAutoSelectedByRepo[curRepoId])
      ? sortedGroups.findIndex(g => g.items.some(f => f.relPath === currentPreviewPath))
      : -1;
    const singleDefaultOpenIdx = selectedGroupIdx >= 0 ? selectedGroupIdx : 0;

    sortedGroups.forEach((grp, grpIdx) => {
      const rawItems = grp.items;
      const catKey = grp.key;
      const catLabel = grp.label;
      const det = mk('details', null, 'clean-tree-group');
      det.open = Boolean(q) ? grpIdx === 0 : (grpIdx === singleDefaultOpenIdx);
      det.setAttribute('data-preserve-key', `tree-layer:${catKey}`);
      det.setAttribute('data-graph-layer', catKey);
      det.append(mk('summary', `${catLabel} (${rawItems.length})`));
      const ul = mk('div', null, 'clean-tree-items');

      const enrichedItems = rawItems.map(f => {
        const rel = String(f.relPath || f.path || f.name || '');
        const slashIdx = rel.lastIndexOf('/');
        const fileBase = slashIdx >= 0 ? rel.slice(slashIdx + 1) : (f.name || rel);
        const fallbackIdent = (!f.displayTitle || !f.kindLabel) ? describeDocumentIdentity(rel, '') : null;
        const rawKind = f.kindLabel || fallbackIdent?.kindLabel || '';
        const normalizedKind = isUnconfigured ? '' : rawKind;
        return {
          entry: f,
          rel,
          humanName: f.displayTitle || fallbackIdent?.title || fileBase,
          kindLabel: normalizedKind,
        };
      });

      const segments = bucketTreeCategoryItemsBySharedPrefix(enrichedItems);
      const orderedSegments = [
        ...segments.filter(s => s.type === 'single'),
        ...segments.filter(s => s.type !== 'single'),
      ];
      for (const seg of orderedSegments) {
        if (seg.type === 'single') {
          ul.append(buildTreeRowEl(seg.item, { parentDetails: det }));
          continue;
        }
        const groupKey = `${catKey}::${seg.rawPrefix}`;
        const hasSelectedChild = Boolean(
          currentPreviewPath
          && !dlg.previewCollapsed
          && !dlg.previewAutoSelectedByRepo[curRepoId]
          && seg.groupItems.some(gi => gi.entry.relPath === currentPreviewPath),
        );
        const defaultExpanded = Boolean(q) || currentEntries.length <= 80 || hasSelectedChild;
        let groupExpanded = Object.hasOwn(repoPrefixOpenMap, groupKey) && !q
          ? Boolean(repoPrefixOpenMap[groupKey])
          : defaultExpanded;

        const groupWrap = mk('div', null, 'clean-tree-prefix-group');
        const groupBtn = mk('button', null, 'clean-tree-prefix-group-btn');
        groupBtn.type = 'button';
        groupBtn.setAttribute('aria-expanded', groupExpanded ? 'true' : 'false');
        groupBtn.dataset.prefixGroup = seg.prefixTrimmed;
        groupBtn.dataset.fullLabel = t('dialogue.seg_prefixtrimmed_total_seg_groupitems_length_file_suffix', { prefix_trimmed: seg.prefixTrimmed, length: seg.groupItems.length });
        groupBtn.setAttribute('data-full-label', t('dialogue.seg_prefixtrimmed_total_seg_groupitems_length_file_suffix', { prefix_trimmed: seg.prefixTrimmed, length: seg.groupItems.length }));
        const groupCaret = mk('span', groupExpanded ? '▾' : '▸', 'clean-tree-prefix-caret');
        groupCaret.setAttribute('aria-hidden', 'true');
        const groupLabel = mk('span', `${seg.prefixTrimmed} (${seg.groupItems.length})`, 'clean-tree-prefix-label');
        groupBtn.append(groupCaret, groupLabel);

        const groupBody = mk('div', null, 'clean-tree-prefix-group-items');
        groupBody.setAttribute('role', 'group');
        groupBody.hidden = !groupExpanded;

        const setGroupExpanded = nextOpen => {
          groupExpanded = Boolean(nextOpen);
          repoPrefixOpenMap[groupKey] = groupExpanded;
          groupBtn.setAttribute('aria-expanded', groupExpanded ? 'true' : 'false');
          groupCaret.textContent = groupExpanded ? '▾' : '▸';
          groupBody.hidden = !groupExpanded;
          syncRovingTabIndices(groupBtn);
        };

        groupBtn.addEventListener('click', () => {
          setGroupExpanded(!groupExpanded);
        });

        rovingEntries.push({
          btn: groupBtn,
          isSelected: false,
          isVisible: () => !det || det.open !== false,
        });
        bindRovingKeys(groupBtn, (ev, k) => {
          if (k === 'ArrowRight' && !groupExpanded) {
            ev.preventDefault?.();
            setGroupExpanded(true);
            return true;
          }
          if (k === 'ArrowLeft' && groupExpanded) {
            ev.preventDefault?.();
            setGroupExpanded(false);
            return true;
          }
          return false;
        });

        for (const gi of seg.groupItems) {
          groupBody.append(buildTreeRowEl(gi, {
            strippedPrefix: seg.rawPrefix,
            parentDetails: det,
            parentGroupBody: groupBody,
          }));
        }

        groupWrap.append(groupBtn, groupBody);
        ul.append(groupWrap);
      }

      det.append(ul);
      treeListHost.append(det);
    });
    syncRovingTabIndices(null);
  };

  treeSearch.addEventListener('input', () => {
    dlg.treeFilter = treeSearch.value;
    paintTreeList();
  });
  paintTreeList();
  treePane.append(treeHead, treeSearch, treeListHost);

  return {
    treePane,
    paintTreeList,
    applyTreeCollapsedState,
    getTreeCollapsedNow: () => treeCollapsedNow,
  };
}
