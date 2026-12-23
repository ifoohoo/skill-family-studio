// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027

import { t, resolveServerMessage } from '../../i18n.mjs';
/**
 * 入口 ①（对话 / SOP 逆推）输入表单与目录文档选择/内联预览卡片。
 */

import { createDomHelpers, resetWorkbenchScrollTop } from './shared.mjs';

export function renderSopReverseFormCard(doc, state, opts, { scannedFiles }) {
  const { mk, badge, label } = createDomHelpers(doc);
  const { repoId, apiJson, onStateChange, onToast } = opts;

  const formCard = mk('div', null, 'st-card st-wb-panel-card st-sop-workspace-card');
  const head = mk('div', null, 'st-wb-card-head st-sop-card-fixed-head');
  const headLeft = mk('div', null, 'st-sop-head-title-col');
  headLeft.append(
    mk('h3', t('requirements.doc_requirement'), 'st-wb-h3'),
    mk('span', t('requirements.dir_doc_paste_draft_requirement_user_story_acceptance_scenario_check_original_file_readonly_delivery'), 'st-muted-xs'),
  );
  const headRight = mk('div', null, 'st-graph-controls');
  const modeRow = mk('div', null, 'st-segmented-control st-wb-segmented');
  modeRow.setAttribute('role', 'group');
  modeRow.setAttribute('aria-label', t('requirements.select_requirement_source'));
  for (const [mKey, mLbl] of [['repo_file', t('requirements.read_current_dir_doc')], ['paste', t('requirements.paste_dialogue_action_draft')]]) {
    const isModeActive = state.wbSopInputMode === mKey;
    const b = mk('button', mLbl, `st-seg-btn${isModeActive ? ' is-active' : ''}`);
    b.type = 'button';
    b.dataset.wbSopMode = mKey;
    b.setAttribute('data-testid', `sop-mode-${mKey}`);
    b.setAttribute('aria-pressed', String(isModeActive));
    b.addEventListener('click', () => {
      state.wbSopInputMode = mKey;
      onStateChange();
    });
    modeRow.append(b);
  }
  headRight.append(modeRow);
  if (state.wbSopPreview) {
    const toggleFormBtn = mk('button', t('requirements.preview'), 'st-btn st-btn-xs');
    toggleFormBtn.type = 'button';
    toggleFormBtn.setAttribute('data-testid', 'sop-toggle-form-btn');
    toggleFormBtn.addEventListener('click', () => {
      state.wbSopFormCollapsed = true;
      onStateChange();
    });
    headRight.append(toggleFormBtn);
  }
  head.append(headLeft, headRight);
  formCard.append(head);

  const scrollBody = mk('div', null, 'st-sop-scroll-body');
  const grid = mk('div', null, 'st-wb-form-grid');
  if (state.wbSopInputMode === 'repo_file') {
    const fileField = mk('div', null, 'st-wb-field st-wb-field-wide');
    const fileHead = mk('div', null, 'st-focus-card-head st-sop-picker-toolbar');
    const pickerLeft = mk('div', null, 'st-sop-picker-left');
    pickerLeft.append(mk('div', t('requirements.selected_state_wbsopselectedpaths_length_scannedfiles_length_copies_name', { length: state.wbSopSelectedPaths.length, length_2: scannedFiles.length }), 'st-wb-field-label'));
    const pickerActions = mk('div', null, 'st-graph-controls st-sop-picker-actions');
    const allDocPaths = scannedFiles.map(f => f.path);
    const allDocsSelected = allDocPaths.length > 0
      && allDocPaths.every(p => state.wbSopSelectedPaths.includes(p));
    if (allDocPaths.length > 0) {
      const selectAllToggleBtn = mk('button', allDocsSelected ? t('requirements.cancel_alldocpaths_length', { length: allDocPaths.length }) : t('requirements.all_doc_alldocpaths_length', { length: allDocPaths.length }), 'st-btn st-btn-xs');
      selectAllToggleBtn.type = 'button';
      selectAllToggleBtn.setAttribute('data-testid', 'sop-select-recommended-btn');
      selectAllToggleBtn.addEventListener('click', () => {
        if (allDocsSelected) {
          state.wbSopSelectedPaths = [];
          state.wbSopInputPath = '';
          state.wbSopUserCleared = true;
        } else {
          state.wbSopSelectedPaths = [...allDocPaths];
          state.wbSopInputPath = state.wbSopSelectedPaths[0] || '';
          state.wbSopUserCleared = false;
        }
        onStateChange();
      });
      pickerActions.append(selectAllToggleBtn);
    }
    const clearSelBtn = mk('button', t('requirements.clear_selected'), 'st-btn st-btn-xs');
    clearSelBtn.type = 'button';
    clearSelBtn.disabled = state.wbSopSelectedPaths.length === 0;
    clearSelBtn.hidden = state.wbSopSelectedPaths.length === 0 || allDocsSelected;
    clearSelBtn.setAttribute('data-testid', 'sop-clear-selection-btn');
    clearSelBtn.addEventListener('click', () => {
      state.wbSopSelectedPaths = [];
      state.wbSopInputPath = '';
      state.wbSopUserCleared = true;
      onStateChange();
    });
    pickerActions.append(clearSelBtn);
    pickerLeft.append(pickerActions);

    const sopSearchInp = mk('input', null, 'st-input st-sop-search-input');
    sopSearchInp.type = 'search';
    sopSearchInp.placeholder = t('requirements.search_file_path');
    sopSearchInp.value = state.wbSopFileFilter || '';
    sopSearchInp.setAttribute('data-testid', 'sop-file-filter-input');
    sopSearchInp.setAttribute('data-preserve-focus', 'sop-file-filter-input');
    sopSearchInp.addEventListener('input', () => {
      state.wbSopFileFilter = sopSearchInp.value;
      onStateChange();
    });
    fileHead.append(pickerLeft, sopSearchInp);
    fileField.append(fileHead);

    const checklist = mk('div', null, 'st-sop-file-checklist');
    checklist.setAttribute('data-testid', 'sop-file-checklist');
    const sopFilterQ = String(state.wbSopFileFilter || '').trim().toLowerCase();
    const filteredScanned = sopFilterQ
      ? scannedFiles.filter(f => `${f.displayTitle} ${f.path} ${f.kindLabel}`.toLowerCase().includes(sopFilterQ))
      : scannedFiles;
    if (scannedFiles.length === 0) {
      checklist.append(mk('div', t('requirements.current_dir_scan_doc_paste_dialogue_action_draft_paste'), 'st-muted-xs'));
    } else if (filteredScanned.length === 0) {
      checklist.append(mk('div', t('requirements.no_current_search_file_clear_search_retry'), 'st-muted-xs'));
    } else {
      for (const f of filteredScanned.slice(0, 48)) {
        const checked = state.wbSopSelectedPaths.includes(f.path);
        const isPreviewing = state.wbSopPreviewFilePath === f.path;
        const itemRow = mk('div', null, `st-sop-file-option${checked ? ' is-checked' : ''}${isPreviewing ? ' is-previewing' : ''}`);
        const itemLbl = mk('label', null, 'st-sop-file-check-label');
        const cb = mk('input');
        cb.type = 'checkbox';
        cb.checked = checked;
        cb.value = f.path;
        cb.setAttribute('data-sop-file-path', f.path);
        cb.addEventListener('change', () => {
          const cur = new Set(state.wbSopSelectedPaths || []);
          if (cb.checked) cur.add(f.path);
          else cur.delete(f.path);
          state.wbSopSelectedPaths = [...cur];
          state.wbSopInputPath = state.wbSopSelectedPaths[0] || '';
          state.wbSopUserCleared = state.wbSopSelectedPaths.length === 0;
          onStateChange();
        });
        const kindTone = [t('requirements.note_doc'), t('requirements.spec_doc'), t('requirements.skill'), t('requirements.requirement_item'), t('requirements.user_story_ui_1732'), t('requirements.scenario_ui_2991')].includes(f.kindLabel) ? 'indigo' : 'zinc';
        const extBadge = badge(f.kindLabel || t('requirements.local_doc'), kindTone);
        const nameWrap = mk('span', null, 'st-sop-file-text');
        const nameSpan = mk('span', f.displayTitle, 'st-sop-file-name');
        nameSpan.title = t('requirements.f_displaytitle_file_f_path', { display_title: f.displayTitle, path: f.path });
        nameWrap.append(nameSpan);
        const normTitle = f.displayTitle.trim().toLowerCase();
        const normPath = f.path.trim().toLowerCase();
        const normPathBase = normPath.split('/').pop().replace(/\.[^.]+$/, '');
        if (normPath && normPath !== normTitle && normPathBase !== normTitle) {
          const pathSub = mk('span', f.path, 'st-sop-file-path');
          nameWrap.append(pathSub);
        } else if (f.ext && !normTitle.endsWith(`.${f.ext}`)) {
          nameSpan.textContent = `${f.displayTitle}.${f.ext}`;
        }
        itemLbl.append(cb, nameWrap);

        const itemRight = mk('span', null, 'st-sop-file-right');
        itemRight.append(extBadge);
        if (typeof apiJson === 'function') {
          const pvBtn = mk('button', isPreviewing ? t('requirements.collapse') : t('requirements.preview_ui_4349'), 'st-btn st-btn-xs');
          pvBtn.type = 'button';
          pvBtn.setAttribute('data-testid', 'sop-file-preview-btn');
          pvBtn.setAttribute('data-sop-preview-path', f.path);
          pvBtn.addEventListener('click', async ev => {
            ev.stopPropagation?.();
            if (state.wbSopPreviewFilePath === f.path) {
              state.wbSopPreviewFilePath = null;
              onStateChange();
              return;
            }
            state.wbSopPreviewFilePath = f.path;
            state.wbSopPreviewFileCache = state.wbSopPreviewFileCache || {};
            const cacheKey = `${repoId}::${f.path}`;
            if (!Object.hasOwn(state.wbSopPreviewFileCache, cacheKey)) {
              state.wbSopPreviewFileCache[cacheKey] = { loading: true, text: '' };
              onStateChange();
              try {
                const res = await apiJson(`/api/studio/repo/file?repo=${encodeURIComponent(repoId)}&path=${encodeURIComponent(f.path)}`);
                const raw = String(res?.content || res?.rawText || '').trim();
                const snippet = raw.split('\n').slice(0, 60).join('\n');
                state.wbSopPreviewFileCache[cacheKey] = { loading: false, text: snippet || t('requirements.file') };
              } catch (err) {
                state.wbSopPreviewFileCache[cacheKey] = { loading: false, text: resolveServerMessage(err, 'requirements.read_preview_failed') };
              }
            }
            onStateChange();
          });
          itemRight.append(pvBtn);
        }
        itemRow.append(itemLbl, itemRight);
        checklist.append(itemRow);
      }
    }
    fileField.append(checklist);

    if (state.wbSopPreviewFilePath) {
      const pvCacheKey = `${repoId}::${state.wbSopPreviewFilePath}`;
      const pvEntry = state.wbSopPreviewFileCache?.[pvCacheKey] || { loading: false, text: '' };
      const pvFileMeta = scannedFiles.find(x => x.path === state.wbSopPreviewFilePath);
      const pvPanel = mk('div', null, 'st-wb-subcard st-sop-inline-file-preview');
      pvPanel.setAttribute('data-testid', 'sop-file-inline-preview');
      const pvBar = mk('div', null, 'st-focus-card-head');
      pvBar.append(mk('strong', t('requirements.preview_pvfilemeta_displaytitle_state_wbsoppreviewfilepath', { display_title: pvFileMeta?.displayTitle || state.wbSopPreviewFilePath })));
      const pvBarBtns = mk('div', null, 'st-graph-controls');
      const alreadyChecked = state.wbSopSelectedPaths.includes(state.wbSopPreviewFilePath);
      const toggleCheckBtn = mk('button', alreadyChecked ? t('requirements.cancel_ui_4353') : t('requirements.doc_ui_4354'), 'st-btn st-btn-xs');
      toggleCheckBtn.type = 'button';
      toggleCheckBtn.addEventListener('click', () => {
        const cur = new Set(state.wbSopSelectedPaths || []);
        if (alreadyChecked) cur.delete(state.wbSopPreviewFilePath);
        else cur.add(state.wbSopPreviewFilePath);
        state.wbSopSelectedPaths = [...cur];
        state.wbSopInputPath = state.wbSopSelectedPaths[0] || '';
        state.wbSopUserCleared = state.wbSopSelectedPaths.length === 0;
        onStateChange();
      });
      const closePvBtn = mk('button', t('requirements.close_preview'), 'st-btn st-btn-xs');
      closePvBtn.type = 'button';
      closePvBtn.addEventListener('click', () => {
        state.wbSopPreviewFilePath = null;
        onStateChange();
      });
      pvBarBtns.append(toggleCheckBtn, closePvBtn);
      pvBar.append(pvBarBtns);
      pvPanel.append(
        pvBar,
        mk('pre', pvEntry.loading ? t('requirements.in_progress_read') : (pvEntry.text || t('requirements.none_preview_body')), 'st-wb-pre st-sop-file-preview-pre'),
      );
      fileField.append(pvPanel);
    }

    grid.append(fileField);
  } else {
    const textField = mk('div', null, 'st-wb-field st-wb-field-wide');
    textField.append(label(t('requirements.paste_record_action_step_draft'), 'st-wb-sop-text'));
    const ta = mk('textarea', null, 'st-textarea st-wb-textarea');
    ta.id = 'st-wb-sop-text';
    ta.rows = 9;
    ta.value = state.wbSopRawMarkdown || '';
    ta.addEventListener('input', () => { state.wbSopRawMarkdown = ta.value; });
    textField.append(ta);
    grid.append(textField);
  }
  scrollBody.append(grid);

  const advIdsFold = mk('details', null, 'st-inline-files-fold st-sop-adv-fold');
  advIdsFold.setAttribute('data-testid', 'sop-advanced-ids-fold');
  advIdsFold.append(mk('summary', t('requirements.id_rule_auto_id_none_changes_requested')));
  const advGrid = mk('div', null, 'st-wb-form-grid');
  const idField1 = mk('div', null, 'st-wb-field');
  idField1.append(label(t('requirements.story_original_id'), 'st-wb-orig-id'));
  const origInp = mk('input', null, 'st-input');
  origInp.id = 'st-wb-orig-id';
  origInp.value = state.wbSopCandidateId;
  origInp.addEventListener('input', () => { state.wbSopCandidateId = origInp.value; });
  idField1.append(origInp);

  const idField2 = mk('div', null, 'st-wb-field');
  idField2.append(label(t('requirements.requirement_id'), 'st-wb-req-id'));
  const reqInp = mk('input', null, 'st-input');
  reqInp.id = 'st-wb-req-id';
  reqInp.value = state.wbSopReqId;
  reqInp.addEventListener('input', () => { state.wbSopReqId = reqInp.value; });
  idField2.append(reqInp);
  advGrid.append(idField1, idField2);
  advIdsFold.append(advGrid);
  scrollBody.append(advIdsFold);

  if (state.wbSopError) {
    scrollBody.append(mk('div', state.wbSopError, 'st-wb-inline-error'));
  }
  formCard.append(scrollBody);

  const actions = mk('div', null, 'st-wb-hitl-bar st-sop-action-footer');
  actions.setAttribute('data-testid', 'sop-form-action-footer');
  const footerHint = mk(
    'span',
    state.wbSopInputMode === 'repo_file'
      ? (state.wbSopSelectedPaths.length > 0 ? t('requirements.selected_state_wbsopselectedpaths_length_copies_doc_trial_readonly_preview_do_not_modify_original_file', { length: state.wbSopSelectedPaths.length }) : t('requirements.x_1_copies_doc_all_doc'))
      : t('requirements.trial_readonly_preview_confirm_write_disk'),
    'st-muted-xs',
  );
  const previewDisabled = Boolean(state.wbSopLoading) || (state.wbSopInputMode === 'repo_file' && state.wbSopSelectedPaths.length === 0);
  const previewBtn = mk(
    'button',
    state.wbSopLoading ? t('requirements.in_progress_requirement') : t('requirements.trial_requirement_readonly_preview'),
    previewDisabled ? 'st-btn st-btn-disabled-neutral' : 'st-btn st-btn-install-cta',
  );
  previewBtn.type = 'button';
  previewBtn.id = 'st-wb-sop-preview-btn';
  previewBtn.disabled = previewDisabled;
  previewBtn.addEventListener('click', async () => {
    state.wbSopLoading = true;
    state.wbSopError = null;
    onStateChange();
    try {
      const payload = {
        repo: repoId,
        candidateId: state.wbSopCandidateId,
        reqId: state.wbSopReqId,
        writeToRepo: false,
      };
      if (state.wbSopInputMode === 'repo_file') {
        payload.inputPath = state.wbSopSelectedPaths[0] || state.wbSopInputPath;
        if (state.wbSopSelectedPaths.length > 1) {
          payload.inputPaths = state.wbSopSelectedPaths;
        }
      } else {
        payload.rawMarkdown = state.wbSopRawMarkdown;
      }
      const res = await apiJson('/api/studio/workbench/sop-reverse', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      state.wbSopPreview = res;
      state.wbSopPreviewItemEdits = {};
      state.wbSopPreviewExcluded = {};
      state.wbSopDiscardConfirmOpen = false;
      state.wbSopHitl = false;
      state.wbSopFormCollapsed = true;
      state.wbSopWriteStepOpen = false;
      onToast?.(t('requirements.readonly_preview_completed_original_file_no_change'), { tone: 'emerald', durationMs: 2600 });
      onStateChange();
      resetWorkbenchScrollTop(doc);
    } catch (err) {
      state.wbSopError = resolveServerMessage(err, 'requirements.requirement_failed');
      onToast?.(state.wbSopError, { tone: 'warn' });
      onStateChange();
    } finally {
      state.wbSopLoading = false;
      onStateChange();
    }
  });
  const footerRight = mk('div', null, 'st-sop-footer-right');
  footerRight.append(previewBtn);
  actions.append(footerHint, footerRight);
  formCard.append(actions);
  return formCard;
}
