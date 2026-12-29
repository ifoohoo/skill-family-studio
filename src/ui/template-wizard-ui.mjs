// @feature STU008
// @scenario S-013

import { t, resolveServerMessage } from '../i18n.mjs';
import {
  createStatusBadgeNode,
} from './tri-shell-state.mjs';
import { openLocalDirectoryBrowseModal } from './app/topbar-repos-modals.mjs';
import {
  createGuardSwitchComponent,
  maybeEnableGuardAfterRepoCreate,
} from './clean-shell/guard-ui.mjs';

function mkEl(doc, tag, text, cls) {
  const n = doc.createElement(tag);
  if (text !== undefined && text !== null) n.textContent = String(text);
  if (cls) n.className = cls;
  return n;
}

function createWizardBrowseRequest(apiJson) {
  return async targetPath => {
    const csrfRes = await apiJson('/api/studio/driver/csrf', {
      headers: { 'X-Studio-Request': '1' },
    });
    const token = String(csrfRes?.token || csrfRes?.csrfToken || '');
    const res = await apiJson('/api/studio/repos/browse-directory', {
      method: 'POST',
      headers: {
        'X-Studio-Request': '1',
        ...(token ? { 'X-Studio-Csrf-Token': token } : {}),
      },
      body: JSON.stringify({
        ...(targetPath ? { path: targetPath } : {}),
        ...(token ? { csrfToken: token } : {}),
      }),
    });
    if (!res || res.ok === false) throw new Error(String(res?.error || 'BROWSE_DIRECTORY_FAILED'));
    return res;
  };
}

function shortDigest(hex, len = 20) {
  if (typeof hex !== 'string' || !hex) return '—';
  return hex.length > len ? `${hex.slice(0, len)}…` : hex;
}

const SKILL_FAMILY_DEFAULT_PROJECT_ID = 'my-domain-skill';
const SOFTWARE_TEMPLATE_DEFAULT_PROJECT_IDS = Object.freeze({
  'software-web-starter': 'my-web-app',
  'software-cli-starter': 'my-cli-tool',
  'software-api-starter': 'my-api-service',
  'software-python-starter': 'my-python-app',
});
const BUILTIN_DEFAULT_PROJECT_IDS = new Set([
  SKILL_FAMILY_DEFAULT_PROJECT_ID,
  ...Object.values(SOFTWARE_TEMPLATE_DEFAULT_PROJECT_IDS),
]);

function resolveDefaultWizardProjectId(templateKind, templateId) {
  if (templateKind === 'software') {
    return SOFTWARE_TEMPLATE_DEFAULT_PROJECT_IDS[templateId]
      || SOFTWARE_TEMPLATE_DEFAULT_PROJECT_IDS['software-web-starter'];
  }
  return SKILL_FAMILY_DEFAULT_PROJECT_ID;
}

function shouldReplaceDefaultProjectId(current) {
  const value = String(current ?? '').trim();
  return !value || BUILTIN_DEFAULT_PROJECT_IDS.has(value);
}

function applyEnglishIdentifierInputAttrs(inp) {
  if (!inp) return;
  inp.spellcheck = false;
  inp.autocapitalize = 'off';
  inp.autocorrect = 'off';
  if (typeof inp.setAttribute === 'function') {
    inp.setAttribute('spellcheck', 'false');
    inp.setAttribute('autocapitalize', 'off');
    inp.setAttribute('autocorrect', 'off');
  }
}

export function mountTemplateWizardPanel(host, {
  catalog,
  writable = true,
  doc = document,
  apiJson,
  onCreated = null,
  onCancel = null,
  isModal = false,
} = {}) {
  host.replaceChildren();
  const root = mkEl(doc, 'section', null, 'st-wizard-panel');
  root.dataset.testid = 'studio-template-wizard';
  if (isModal) {
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', t('wizard_env.template_create_project'));
  }

  const templates = Array.isArray(catalog?.templates) ? catalog.templates : [];
  const softwareTemplates = Array.isArray(catalog?.softwareTemplates) ? catalog.softwareTemplates : [];
  const licensingProfiles = Array.isArray(catalog?.licensingProfiles) ? catalog.licensingProfiles : [];

  const wizState = {
    templateKind: 'skill',
    templateId: templates[0]?.id || 'triage-validate-review-hitl',
    projectId: SKILL_FAMILY_DEFAULT_PROJECT_ID,
    projectName: t('wizard_env.skill_family'),
    parentDir: catalog?.defaultParentDir || '..',
    licensingKey: licensingProfiles[0]?.key || 'open-source/default',
    seedArtifactGraph: true,
    initGitRepo: true,
    registerInStudio: true,
    guardEnabled: true,
    hitlChecked: false,
    preview: null,
    previewLoading: false,
    errorMsg: '',
    submitting: false,
  };

  let previewReqSeq = 0;
  let previewDebounceTimer = null;
  const clearPreviewDebounce = () => {
    if (previewDebounceTimer) {
      clearTimeout(previewDebounceTimer);
      previewDebounceTimer = null;
    }
  };

  const headBar = mkEl(doc, 'div', null, 'st-wizard-hero');
  const headLeft = mkEl(doc, 'div');
  const titleRow = mkEl(doc, 'div', null, 'st-graph-controls');
  titleRow.append(
    mkEl(doc, 'span', t('wizard_env.template'), 'st-badge st-badge-indigo'),
    mkEl(doc, 'h3', t('wizard_env.template_create_project'), 'st-lc-detail-title'),
  );
  headLeft.append(
    titleRow,
    mkEl(
      doc,
      'p',
      t('wizard_env.skill_family_project_software_engineering_project_write_dir_digest_confirm_engineering_skeleton_spec', { foundation_version: catalog?.foundationVersion || '0.39.2' }),
      'st-muted-xs',
    ),
  );
  headBar.append(headLeft);
  if (isModal && typeof onCancel === 'function') {
    const closeBtn = mkEl(doc, 'button', t('dialogue.close_ui_0093'), 'st-btn');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => {
      clearPreviewDebounce();
      previewReqSeq += 1;
      onCancel();
    });
    headBar.append(closeBtn);
  }
  root.append(headBar);

  const mainGrid = mkEl(doc, 'div', null, 'st-wizard-grid');
  const leftCol = mkEl(doc, 'div', null, 'st-wizard-col');
  const rightCol = mkEl(doc, 'div', null, 'st-wizard-col');

  const triggerPreview = async () => {
    if (typeof apiJson !== 'function') return;
    clearPreviewDebounce();
    const reqSeq = ++previewReqSeq;
    const [licId, licVariant] = String(wizState.licensingKey || 'open-source/default').split('/');
    wizState.previewLoading = true;
    wizState.errorMsg = '';
    wizState.hitlChecked = false;
    renderRightPreview();
    try {
      const res = await apiJson('/api/studio/wizard/preview', {
        method: 'POST',
        body: JSON.stringify({
          templateKind: wizState.templateKind,
          templateId: wizState.templateId,
          projectId: wizState.projectId.trim(),
          projectName: wizState.projectName.trim(),
          parentDir: wizState.parentDir.trim() || '..',
          licensingProfile: licId || 'open-source',
          licensingVariant: licVariant || 'default',
          seedArtifactGraph: wizState.seedArtifactGraph,
          initGitRepo: wizState.initGitRepo,
        }),
      });
      if (reqSeq !== previewReqSeq) return;
      wizState.preview = res;
    } catch (err) {
      if (reqSeq !== previewReqSeq) return;
      wizState.preview = null;
      wizState.errorMsg = resolveServerMessage(err, 'wizard_env.generate_fail');
    } finally {
      if (reqSeq === previewReqSeq) {
        wizState.previewLoading = false;
        renderRightPreview();
      }
    }
  };

  const schedulePreview = () => {
    if (previewDebounceTimer) clearTimeout(previewDebounceTimer);
    previewDebounceTimer = setTimeout(() => {
      previewDebounceTimer = null;
      void triggerPreview();
    }, 250);
  };

  const renderLeftForm = () => {
    leftCol.replaceChildren();
    const isSoftware = wizState.templateKind === 'software';
    if (softwareTemplates.length > 0) {
      const kindBar = mkEl(doc, 'div', null, 'st-graph-controls');
      kindBar.dataset.testid = 'wizard-kind-switch';
      const mkKindBtn = (kindVal, labelText, testId) => {
        const b = mkEl(doc, 'button', labelText, `st-btn st-btn-xs${wizState.templateKind === kindVal ? ' is-active' : ''}`);
        b.type = 'button';
        b.dataset.testid = testId;
        b.setAttribute('aria-pressed', String(wizState.templateKind === kindVal));
        b.addEventListener('click', () => {
          if (wizState.templateKind === kindVal) return;
          wizState.templateKind = kindVal;
          if (kindVal === 'software') {
            wizState.templateId = softwareTemplates[0]?.id || 'software-web-starter';
            if (shouldReplaceDefaultProjectId(wizState.projectId)) {
              wizState.projectId = resolveDefaultWizardProjectId('software', wizState.templateId);
            }
            if (wizState.projectName === t('wizard_env.skill_family')) wizState.projectName = t('wizard_env.software_project');
          } else {
            wizState.templateId = templates[0]?.id || 'triage-validate-review-hitl';
            if (shouldReplaceDefaultProjectId(wizState.projectId)) {
              wizState.projectId = resolveDefaultWizardProjectId('skill', wizState.templateId);
            }
            if (wizState.projectName === t('wizard_env.software_project')) wizState.projectName = t('wizard_env.skill_family');
          }
          wizState.preview = null;
          wizState.hitlChecked = false;
          renderLeftForm();
          triggerPreview();
        });
        return b;
      };
      kindBar.append(
        mkKindBtn('skill', t('wizard_env.skill_family_project'), 'wizard-kind-skill-btn'),
        mkKindBtn('software', t('wizard_env.software_engineering_project_develop'), 'wizard-kind-software-btn'),
      );
      leftCol.append(kindBar);
    }

    leftCol.append(mkEl(doc, 'h4', isSoftware ? t('wizard_env.select_software_engineering_skeleton') : t('wizard_env.select_blueprint_template'), 'st-stb-subtitle'));

    const activeTemplates = isSoftware ? softwareTemplates : templates;
    const tplList = mkEl(doc, 'div', null, 'st-wizard-tpl-list');
    for (const tpl of activeTemplates) {
      const active = wizState.templateId === tpl.id;
      const card = mkEl(doc, 'button', null, `st-wizard-tpl-card${active ? ' is-selected' : ''}`);
      card.type = 'button';
      card.dataset.templateId = tpl.id;
      const top = mkEl(doc, 'div', null, 'st-repo-opt-head');
      top.append(
        mkEl(doc, 'strong', tpl.title),
        mkEl(doc, 'span', tpl.badge || t('wizard_env.template_ui_5010'), active ? 'st-badge st-badge-indigo' : 'st-badge st-badge-zinc'),
      );
      card.append(
        top,
        mkEl(doc, 'div', tpl.summary || '', 'st-muted-xs'),
        mkEl(doc, 'div', t('wizard_env.template_recommended_for', { scenario: tpl.recommendedFor || (isSoftware ? t('wizard_env.template_recommended_software') : t('wizard_env.template_recommended_skill_family')) }), 'st-wizard-rec-line'),
      );
      card.addEventListener('click', () => {
        wizState.templateId = tpl.id;
        if (shouldReplaceDefaultProjectId(wizState.projectId)) {
          wizState.projectId = resolveDefaultWizardProjectId(wizState.templateKind, tpl.id);
        }
        renderLeftForm();
        triggerPreview();
      });
      tplList.append(card);
    }
    leftCol.append(tplList);

    leftCol.append(mkEl(doc, 'h4', t('wizard_env.project'), 'st-stb-subtitle'));
    const formGrid = mkEl(doc, 'div', null, 'st-wizard-form-grid');

    const mkInputField = (label, key, placeholder, testId) => {
      const wrap = mkEl(doc, 'label', null, 'st-field');
      wrap.append(mkEl(doc, 'span', label, 'st-field-label'));
      const inp = mkEl(doc, 'input', null, 'st-input');
      inp.value = wizState[key] || '';
      inp.placeholder = placeholder;
      inp.disabled = !writable;
      if (testId) inp.dataset.testid = testId;
      if (testId === 'wizard-project-id') applyEnglishIdentifierInputAttrs(inp);
      inp.addEventListener('input', () => {
        wizState[key] = inp.value;
        wizState.preview = null;
        wizState.hitlChecked = false;
        previewReqSeq += 1;
        wizState.previewLoading = false;
        renderRightPreview();
        schedulePreview();
      });
      wrap.append(inp);
      return wrap;
    };

    const projectIdField = mkInputField(
      isSoftware ? t('wizard_env.project_dir') : t('wizard_env.text_ui_5014'),
      'projectId',
      t('wizard_env.project_id_example', { id: resolveDefaultWizardProjectId(wizState.templateKind, wizState.templateId) }),
      'wizard-project-id',
    );
    const projectIdHint = mkEl(doc, 'details', null, 'st-wizard-hint-fold');
    projectIdHint.dataset.testid = 'wizard-project-id-hint';
    projectIdHint.append(
      mkEl(
        doc,
        'summary',
        isSoftware ? t('wizard_env.dir_folder') : t('wizard_env.workspace'),
        'st-muted-xs',
      ),
      mkEl(
        doc,
        'div',
        isSoftware
          ? t('wizard_env.dir_folder_auto_write_skeleton_trace_config')
          : t('wizard_env.workspace_auto_projectid_workspace_dir_repo_owner_projectid_workspace_repo_owner_projectid'),
        'st-muted-xs st-wizard-hint-body',
      ),
    );
    projectIdField.append(projectIdHint);

    const parentDirField = mkEl(doc, 'label', null, 'st-field');
    parentDirField.append(mkEl(doc, 'span', t('wizard_env.dir_path_current'), 'st-field-label'));
    const parentDirRow = mkEl(doc, 'div', null, 'st-wizard-parent-dir-row');
    const parentDirInput = mkEl(doc, 'input', null, 'st-input');
    parentDirInput.value = wizState.parentDir || '';
    parentDirInput.placeholder = t('wizard_env.default_dir_create_folder');
    parentDirInput.disabled = !writable;
    parentDirInput.dataset.testid = 'wizard-parent-dir';
    applyEnglishIdentifierInputAttrs(parentDirInput);
    const browseHint = mkEl(doc, 'span', '', 'st-wizard-parent-dir-browse-hint');
    browseHint.dataset.testid = 'wizard-parent-dir-browse-hint';
    browseHint.setAttribute('role', 'status');
    browseHint.hidden = true;
    const showBrowseHint = message => {
      browseHint.textContent = String(message || '');
      browseHint.hidden = !message;
    };
    const applyParentDirValue = nextValue => {
      wizState.parentDir = String(nextValue ?? '');
      parentDirInput.value = wizState.parentDir;
      wizState.preview = null;
      wizState.hitlChecked = false;
      previewReqSeq += 1;
      wizState.previewLoading = false;
      renderRightPreview();
      schedulePreview();
    };
    parentDirInput.addEventListener('input', () => {
      applyParentDirValue(parentDirInput.value);
    });
    const browseBtn = mkEl(doc, 'button', t('dialogue.wizard_browse_parent_dir'), 'st-btn st-btn-xs');
    browseBtn.type = 'button';
    browseBtn.disabled = !writable;
    browseBtn.dataset.testid = 'wizard-parent-dir-browse-btn';
    browseBtn.addEventListener('click', () => {
      if (!writable) return;
      showBrowseHint('');
      const canBrowse = typeof apiJson === 'function' && doc?.body && typeof doc.body.append === 'function';
      if (!canBrowse) {
        showBrowseHint(t('dialogue.wizard_browse_dir_fallback'));
        return;
      }
      const initialPath = /^(?:\/|[A-Za-z]:[\\/])/.test(String(wizState.parentDir || '').trim())
        ? String(wizState.parentDir).trim()
        : '';
      openLocalDirectoryBrowseModal({
        initialPath,
        doc,
        requestBrowse: createWizardBrowseRequest(apiJson),
        pickButtonClass: 'st-btn st-btn-xs',
        title: t('dialogue.wizard_browse_dir_title'),
        overlayId: 'st-wizard-dir-browser',
        onBrowseError: () => showBrowseHint(t('dialogue.wizard_browse_dir_failed')),
        onPick: selectedPath => {
          showBrowseHint('');
          applyParentDirValue(selectedPath);
        },
      });
    });
    parentDirRow.append(parentDirInput, browseBtn);
    parentDirField.append(parentDirRow, browseHint);
    formGrid.append(
      projectIdField,
      mkInputField(t('wizard_env.project_name'), 'projectName', isSoftware ? t('wizard_env.background') : t('wizard_env.skill_family_ui_5023'), 'wizard-project-name'),
      parentDirField,
    );

    let licField = null;
    if (!isSoftware) {
      licField = mkEl(doc, 'label', null, 'st-field');
      licField.append(mkEl(doc, 'span', t('wizard_env.license_profile'), 'st-field-label'));
      const licSel = mkEl(doc, 'select', null, 'st-input');
      licSel.disabled = !writable;
      licSel.dataset.testid = 'wizard-licensing-select';
      for (const lp of licensingProfiles) {
        const opt = mkEl(doc, 'option', t('wizard_env.lp_label_lp_authors_join', { label: lp.label, lp: (lp.authors || []).join(' / ') }));
        opt.value = lp.key;
        if (lp.key === wizState.licensingKey) opt.selected = true;
        licSel.append(opt);
      }
      const licSelText = () => String(licSel.options?.[licSel.selectedIndex]?.textContent || '');
      const licHint = mkEl(doc, 'span', t('wizard_env.current_license_profile_licseltext', { lic_sel_text: licSelText() }), 'st-muted-xs');
      licHint.dataset.testid = 'wizard-licensing-hint';
      licSel.title = licSelText();
      licSel.addEventListener('change', () => {
        wizState.licensingKey = licSel.value;
        licSel.title = licSelText();
        licHint.textContent = t('wizard_env.current_license_profile_licsel_title', { title: licSel.title });
        triggerPreview();
      });
      licField.append(licSel, licHint);
    }
    leftCol.append(formGrid);

    const guardRow = mkEl(doc, 'div', null, 'st-wizard-guard-row');
    const guardSwitchEl = createGuardSwitchComponent({
      doc,
      repoId: '',
      writable,
      health: { guardEnabled: wizState.guardEnabled, status: 'pass' },
      deferAction: true,
      onChange: ({ enabled }) => { wizState.guardEnabled = Boolean(enabled); },
    });
    if (guardSwitchEl) guardRow.append(guardSwitchEl);
    leftCol.append(guardRow);

    const advancedDetails = mkEl(doc, 'details', null, 'st-page-diagnostics-fold');
    advancedDetails.dataset.testid = 'wizard-advanced-options-details';
    advancedDetails.append(mkEl(doc, 'summary', t('wizard_env.engineering_item_default_recommended_config'), 'st-muted-xs'));
    const advancedBody = mkEl(doc, 'div', null, 'st-wizard-advanced-body');
    if (licField) advancedBody.append(licField);

    const optStack = mkEl(doc, 'div', null, 'st-wizard-check-stack');
    const mkCheck = (key, labelText, testId) => {
      const lbl = mkEl(doc, 'label', null, 'st-wizard-check-row');
      const cb = mkEl(doc, 'input');
      cb.type = 'checkbox';
      cb.checked = Boolean(wizState[key]);
      cb.disabled = !writable;
      if (testId) cb.dataset.testid = testId;
      cb.addEventListener('change', () => {
        wizState[key] = cb.checked;
        if (key === 'seedArtifactGraph' || key === 'initGitRepo') triggerPreview();
      });
      lbl.append(cb, mkEl(doc, 'span', labelText));
      return lbl;
    };
    optStack.append(
      mkCheck(
        'seedArtifactGraph',
        isSoftware
          ? t('wizard_env.sync_initialize_project_profile_trace_graph_config_recommended_immediate_requirement_graph')
          : t('wizard_env.sync_initialize_artifact_graph_artifact_graph_row_lock_recommended_review_graph'),
        'wizard-seed-graph',
      ),
      ...(isSoftware ? [mkCheck('initGitRepo', t('wizard_env.sync_create_dir_row_local_git_init_action_verify_delivery'), 'wizard-init-git')] : []),
      mkCheck('registerInStudio', t('wizard_env.complete_auto_current_studio_workbench_project_column_switch_view'), 'wizard-auto-register'),
    );
    advancedBody.append(optStack);
    advancedDetails.append(advancedBody);
    leftCol.append(advancedDetails);

    const previewBtnRow = mkEl(doc, 'div', null, 'st-graph-controls');
    const prevBtn = mkEl(doc, 'button', t('wizard_env.write_disk'), 'st-btn');
    prevBtn.type = 'button';
    prevBtn.dataset.testid = 'wizard-preview-btn';
    prevBtn.addEventListener('click', () => triggerPreview());
    previewBtnRow.append(prevBtn);
    leftCol.append(previewBtnRow);
  };

  const renderRightPreview = () => {
    rightCol.replaceChildren();
    rightCol.append(mkEl(doc, 'h4', t('wizard_env.confirm_file_suffix'), 'st-stb-subtitle'));

    if (wizState.previewLoading) {
      rightCol.append(mkEl(doc, 'p', t('wizard_env.in_progress_file_digest'), 'st-muted-xs'));
      return;
    }

    if (wizState.errorMsg) {
      const errBox = mkEl(doc, 'div', wizState.errorMsg, 'st-guard-error');
      errBox.dataset.testid = 'wizard-error-banner';
      rightCol.append(errBox);
    }

    const pv = wizState.preview;
    if (!pv) {
      rightCol.append(
        mkEl(
          doc,
          'p',
          t('wizard_env.change_left_project_template_generate_file_list_dir_status'),
          'st-muted-xs',
        ),
      );
      return;
    }

    const summaryStrip = mkEl(doc, 'div', null, 'st-stb-kpi-grid st-wizard-kpi-primary');
    const targetOk = Boolean(pv.target?.ready);
    for (const [k, v, tone] of [
      [t('wizard_env.text_ui_5039'), targetOk ? t('wizard_env.security_pv_target_displaypath', { display_path: pv.target.displayPath }) : t('wizard_env.pv_target_state', { state: pv.target?.state }), targetOk ? 'emerald' : 'rose'],
      [t('wizard_env.file_ui_5042'), t('wizard_env.pv_counts_totalfiles_0_count_file', { total_files: pv.counts?.totalFiles ?? 0 }), 'indigo'],
    ]) {
      const item = mkEl(doc, 'div', null, `st-stb-kpi-item is-${tone}`);
      item.append(mkEl(doc, 'div', k, 'st-muted-xs'));
      if (k === t('wizard_env.path_status')) item.append(createStatusBadgeNode(doc, v, tone, { withDot: true }));
      else item.append(mkEl(doc, 'div', v, 'st-stb-kpi-val'));
      summaryStrip.append(item);
    }
    rightCol.append(summaryStrip);

    const techDetails = mkEl(doc, 'details', null, 'st-page-diagnostics-fold');
    techDetails.dataset.testid = 'wizard-tech-details';
    techDetails.append(mkEl(doc, 'summary', t('wizard_env.engineering_skeleton_verify_details'), 'st-muted-xs'));

    const techKpiGrid = mkEl(doc, 'div', null, 'st-stb-kpi-grid st-wizard-kpi-secondary');
    for (const [k, v, tone] of [
      [t('wizard_env.config_project_file'), t('wizard_env.managed_pv_counts_foundationmanaged_0_pv_counts_handwritten_0', { foundation_managed: pv.counts?.foundationManaged ?? 0, handwritten: pv.counts?.handwritten ?? 0 }), 'zinc'],
      [t('wizard_env.verify_digest'), `sha256:${shortDigest(pv.planDigest, 16)}`, 'indigo'],
    ]) {
      const item = mkEl(doc, 'div', null, `st-stb-kpi-item is-${tone}`);
      item.append(mkEl(doc, 'div', k, 'st-muted-xs'), mkEl(doc, 'div', v, 'st-stb-kpi-val'));
      techKpiGrid.append(item);
    }
    techDetails.append(techKpiGrid);

    const isSoftwarePv = pv.templateKind === 'software' || wizState.templateKind === 'software';
    const wsDir = pv.workspaceDirName
      || pv.target?.workspaceDirName
      || pv.repositoryConventions?.workspaceDirName
      || (pv.project?.projectId ? (isSoftwarePv ? pv.project.projectId : `${pv.project.projectId}${'-workspace'}`) : '');
    const privRepo = pv.repositoryConventions?.privateWorkspaceRepo || (wsDir ? `<owner>/${wsDir}` : '');
    const pubRepo = pv.repositoryConventions?.publicMirrorRepo || (pv.project?.projectId ? `<owner>/${pv.project.projectId}` : '');
    if (wsDir || privRepo || pubRepo) {
      const repoBox = mkEl(doc, 'div', null, 'st-lc-probe-box');
      repoBox.dataset.testid = 'wizard-repo-conventions';
      repoBox.append(
        mkEl(doc, 'strong', isSoftwarePv ? t('wizard_env.engineering_dir_wsdir', { ws_dir: wsDir }) : t('wizard_env.dir_repo_wsdir', { ws_dir: wsDir })),
        mkEl(
          doc,
          'div',
          isSoftwarePv
            ? t('wizard_env.preview_profile_git', { profiles: (pv.template?.profileSpecs || []).join(' + ') || t('wizard_env.profile_generic_engineering'), git_mode: pv.initGitRepo !== false ? t('wizard_env.git_init_sync') : t('wizard_env.git_init_skip') })
            : t('wizard_env.develop_repo_privrepo_repo_pubrepo', { priv_repo: privRepo, pub_repo: pubRepo }),
          'st-lc-probe-source st-tabular',
        ),
      );
      techDetails.append(repoBox);
    }

    if (pv.template?.blueprintDigestSha256) {
      const bpBar = mkEl(doc, 'div', null, 'st-lc-probe-box');
      bpBar.append(
        mkEl(doc, 'strong', t('wizard_env.blueprint_pv_template_title', { title: pv.template.title })),
        mkEl(doc, 'div', t('wizard_env.blueprint_verify_digest_sha256_shortdigest_pv_template_blueprintdigestsha256_20', { short_digest: shortDigest(pv.template.blueprintDigestSha256, 20) }), 'st-lc-probe-source st-tabular'),
      );
      techDetails.append(bpBar);
    }

    const filesArr = Array.isArray(pv.files) ? pv.files : [];
    const hiddenCount = filesArr.filter(f => String(f?.path || '').split('/').some(seg => seg.startsWith('.'))).length;
    const filesFold = mkEl(doc, 'details', null, 'st-page-diagnostics-fold');
    filesFold.open = true;
    filesFold.dataset.testid = 'wizard-files-preview-details';
    const filesSummaryText = hiddenCount > 0
      ? t('wizard_env.generate_file_list_total_with_hidden', { total: filesArr.length, hidden: hiddenCount })
      : t('wizard_env.generate_file_list_total_pv_files_length_item', { pv: filesArr.length });
    filesFold.append(mkEl(doc, 'summary', filesSummaryText, 'st-muted-xs'));
    const tblWrap = mkEl(doc, 'div', null, 'st-wizard-file-scroll');
    tblWrap.setAttribute('tabindex', '0');
    const tbl = mkEl(doc, 'table', null, 'st-stb-table');
    const thead = mkEl(doc, 'thead');
    const hr = mkEl(doc, 'tr');
    for (const h of [t('wizard_env.generate_path'), t('wizard_env.file_ui_5057'), t('wizard_env.source'), t('wizard_env.verify_ui_5059')]) {
      hr.append(mkEl(doc, 'th', h));
    }
    thead.append(hr);
    const tbody = mkEl(doc, 'tbody');
    for (const f of filesArr) {
      const tr = mkEl(doc, 'tr');
      const srcLabel = f.source === 'foundation-scaffold'
        ? t('wizard_env.engineering_skeleton')
        : (f.source === 'software-starter' ? t('wizard_env.software_skeleton') : (f.source === 'workbench-profile-apply' ? t('wizard_env.profile_config') : t('wizard_env.blueprint_graph')));
      tr.append(
        mkEl(doc, 'td', f.path, 'st-tabular'),
        mkEl(doc, 'td', f.fileClass === 'managed' ? t('wizard_env.managed_config') : t('wizard_env.file_ui_5065')),
        mkEl(doc, 'td', srcLabel),
        mkEl(doc, 'td', shortDigest(f.sha256, 14), 'st-tabular'),
      );
      tbody.append(tr);
    }
    tbl.append(thead, tbody);
    tblWrap.append(tbl);
    filesFold.append(tblWrap);
    rightCol.append(filesFold, techDetails);

    const targetDisplayPath = String(pv.target?.absolutePath || pv.target?.displayPath || '');
    const templateTitleText = [pv.template?.title, pv.template?.id].filter(Boolean).join(' / ') || wizState.templateId;
    const optionText = [
      `${t('dialogue.wizard_confirm_seed_graph')}: ${wizState.seedArtifactGraph ? t('dialogue.wizard_confirm_option_enabled') : t('dialogue.wizard_confirm_option_disabled')}`,
      `${t('dialogue.wizard_confirm_init_git')}: ${wizState.initGitRepo ? t('dialogue.wizard_confirm_option_enabled') : t('dialogue.wizard_confirm_option_disabled')}`,
      `${t('dialogue.wizard_confirm_register_studio')}: ${wizState.registerInStudio ? t('dialogue.wizard_confirm_option_enabled') : t('dialogue.wizard_confirm_option_disabled')}`,
    ].join(' / ');
    const confirmRows = [
      [t('dialogue.wizard_confirm_target_path'), targetDisplayPath, 'st-wizard-confirm-path', 'wizard-confirm-target-path'],
      [t('dialogue.wizard_confirm_project_id'), String(pv.project?.projectId || wizState.projectId || ''), '', 'wizard-confirm-project-id'],
      [t('dialogue.wizard_confirm_project_name'), String(pv.project?.projectName || wizState.projectName || ''), '', 'wizard-confirm-project-name'],
      [t('dialogue.wizard_confirm_template'), `${isSoftwarePv ? t('dialogue.wizard_confirm_software_template') : t('dialogue.wizard_confirm_skill_template')}: ${templateTitleText}`, '', 'wizard-confirm-template-kind'],
      [t('dialogue.wizard_confirm_parent_dir'), String(wizState.parentDir || ''), 'st-wizard-confirm-path', 'wizard-confirm-parent-dir'],
      [t('dialogue.wizard_confirm_license'), String(wizState.licensingKey || 'open-source/default'), '', 'wizard-confirm-license'],
      [t('dialogue.wizard_confirm_options'), optionText, '', 'wizard-confirm-options'],
      [t('dialogue.wizard_confirm_digest'), String(pv.planDigest || ''), 'st-wizard-confirm-path', 'wizard-confirm-plan-digest'],
    ];
    const confirmSummary = mkEl(doc, 'div', null, 'st-wizard-confirm-summary');
    confirmSummary.dataset.testid = 'wizard-confirm-summary';
    confirmSummary.append(
      mkEl(doc, 'strong', t('dialogue.wizard_confirm_summary_title'), 'st-wizard-confirm-title'),
      ...confirmRows.map(([label, value, extraCls, testId]) => {
        const row = mkEl(doc, 'div', null, 'st-wizard-confirm-row');
        const valueNode = mkEl(doc, 'div', value, `st-wizard-confirm-value${extraCls ? ` ${extraCls}` : ''}`);
        valueNode.dataset.testid = testId;
        row.append(mkEl(doc, 'span', label, 'st-wizard-confirm-label'), valueNode);
        return row;
      }),
    );
    rightCol.append(confirmSummary);

    const hitlBox = mkEl(doc, 'div', null, 'st-wizard-hitl-box');
    const hitlLabel = mkEl(doc, 'label', null, 'st-wizard-check-row');
    const hitlCb = mkEl(doc, 'input');
    hitlCb.type = 'checkbox';
    hitlCb.checked = wizState.hitlChecked;
    hitlCb.disabled = !writable || !targetOk || wizState.submitting;
    hitlCb.dataset.testid = 'wizard-hitl-checkbox';
    const submitBtn = mkEl(
      doc,
      'button',
      wizState.submitting ? t('wizard_env.in_progress_row_version_lock_alignment') : t('wizard_env.confirm_project_skeleton'),
      'st-btn st-btn-primary',
    );
    submitBtn.type = 'button';
    submitBtn.disabled = !writable || !targetOk || !wizState.hitlChecked || wizState.submitting;
    submitBtn.dataset.testid = 'wizard-submit-btn';

    hitlCb.addEventListener('change', () => {
      wizState.hitlChecked = hitlCb.checked;
      submitBtn.disabled = !writable || !targetOk || !wizState.hitlChecked || wizState.submitting;
    });
    hitlLabel.append(
      hitlCb,
      mkEl(
        doc,
        'span',
        t('wizard_env.human_confirm_check_path_pv_target_displaypath_digest_sha256_shortdigest_pv_plandigest', { display_path: targetDisplayPath, short_digest: String(pv.planDigest || '-') }),
      ),
    );

    submitBtn.addEventListener('click', async () => {
      if (!wizState.hitlChecked || !pv?.planDigest) return;
      const [licId, licVariant] = String(wizState.licensingKey || 'open-source/default').split('/');
      wizState.submitting = true;
      wizState.errorMsg = '';
      renderRightPreview();
      try {
        const csrf = await apiJson('/api/studio/driver/csrf', {
          headers: { 'X-Studio-Request': '1' },
        });
        const created = await apiJson('/api/studio/wizard/scaffold', {
          method: 'POST',
          body: JSON.stringify({
            templateKind: wizState.templateKind,
            templateId: wizState.templateId,
            projectId: wizState.projectId.trim(),
            projectName: wizState.projectName.trim(),
            parentDir: wizState.parentDir.trim() || '..',
            licensingProfile: licId || 'open-source',
            licensingVariant: licVariant || 'default',
            seedArtifactGraph: wizState.seedArtifactGraph,
            initGitRepo: wizState.initGitRepo,
            registerInStudio: wizState.registerInStudio,
            expectedPlanDigest: pv.planDigest,
            hitlConfirmed: true,
            csrfToken: csrf.token,
          }),
        });
        let guardRes = null;
        if (wizState.guardEnabled && created?.addedRepoId) {
          const gCsrf = await apiJson('/api/studio/driver/csrf', { headers: { 'X-Studio-Request': '1' } }).catch(() => csrf);
          const gTok = String(gCsrf?.token || gCsrf?.csrfToken || csrf?.token || '');
          guardRes = await maybeEnableGuardAfterRepoCreate({
            repoId: created.addedRepoId,
            enabled: true,
            apiPost: (url, body) => apiJson(url, {
              method: 'POST',
              headers: { 'X-Studio-Request': '1', ...(gTok ? { 'X-Studio-Csrf-Token': gTok } : {}) },
              body: JSON.stringify({ ...(body || {}), ...(gTok ? { csrfToken: gTok } : {}) }),
            }),
          });
        }
        await onCreated?.(guardRes?.health ? { ...created, guardHealth: guardRes.health } : created);
      } catch (err) {
        wizState.errorMsg = resolveServerMessage(err, 'wizard_env.project_skeleton_fail');
        wizState.submitting = false;
        renderRightPreview();
      }
    });

    const actRow = mkEl(doc, 'div', null, 'st-graph-controls');
    actRow.style.justifyContent = 'flex-end';
    if (isModal && typeof onCancel === 'function') {
      const cBtn = mkEl(doc, 'button', t('dialogue.cancel_ui_0162'), 'st-btn');
      cBtn.type = 'button';
      cBtn.addEventListener('click', () => {
        clearPreviewDebounce();
        previewReqSeq += 1;
        onCancel();
      });
      actRow.append(cBtn);
    }
    actRow.append(submitBtn);
    hitlBox.append(hitlLabel, actRow);
    rightCol.append(hitlBox);
  };

  renderLeftForm();
  renderRightPreview();
  mainGrid.append(leftCol, rightCol);
  root.append(mainGrid);
  host.append(root);

  triggerPreview();
}

export async function openTemplateWizardModal({
  writable = true,
  doc = document,
  apiJson,
  onCreated = null,
} = {}) {
  doc.getElementById('st-wizard-modal')?.remove();
  const backdrop = mkEl(doc, 'div', null, 'st-modal-backdrop');
  backdrop.id = 'st-wizard-modal';
  const modalShell = mkEl(doc, 'div', null, 'st-card st-modal st-wizard-modal');
  modalShell.append(mkEl(doc, 'p', t('wizard_env.in_progress_load_foundation_license_profile_hub_template_dir'), 'st-muted-xs'));
  backdrop.append(modalShell);
  const closeBackdrop = () => {
    doc.removeEventListener('keydown', onEscClose);
    backdrop.remove();
  };
  const onEscClose = ev => {
    if (ev.key === 'Escape') {
      ev.preventDefault?.();
      closeBackdrop();
    }
  };
  doc.addEventListener('keydown', onEscClose);
  backdrop.addEventListener('click', ev => {
    if (ev.target === backdrop) closeBackdrop();
  });
  doc.body.append(backdrop);

  try {
    const catalog = await apiJson('/api/studio/wizard/catalog');
    mountTemplateWizardPanel(modalShell, {
      catalog,
      writable,
      doc,
      apiJson,
      isModal: true,
      onCancel: closeBackdrop,
      onCreated: async created => {
        closeBackdrop();
        await onCreated?.(created);
      },
    });
  } catch (err) {
    modalShell.replaceChildren(
      mkEl(doc, 'div', t('wizard_env.template_wizard_load_failed', { message: resolveServerMessage(err, 'wizard_env.unknown_error') }), 'st-guard-error'),
    );
  }
}
