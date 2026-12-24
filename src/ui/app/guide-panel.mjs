// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU001
// @feature STU002
// @feature STU003
// @feature STU005
// @feature STU006
// @feature STU008
// @feature STU010
// @feature STU012
// @feature STU018
// @feature STU019
// @feature STU020
// @feature STU021
// @feature STU022
// @design design-studio-ui-architecture
import { getLocale, t } from '../../i18n.mjs';
import { bindGuideTocScrollSpy } from '../clean-shell/state-and-tree.mjs';
import {
  buildReviewStatusFlowSvg,
  buildTriLayerLockSvg,
} from '../diagram-svg.mjs';
import { GUIDE_SECTION_TITLE_KEYS, renderGuideQuickGlossaryCard, resolveGuideReturnTitle } from './guide-status-glossary.mjs';
import {
  CLEAN_TAB_LABELS,
  appActions,
  el,
  elRich,
  state,
  wrapProseTable,
} from './state-and-dom.mjs';
function triggerGuideAction(actionId) {
  if (actionId === 'open-repo-switcher') {
    const pop = document.getElementById('st-repo-popover');
    const trig = document.getElementById('st-repo-trigger');
    pop.hidden = false;
    trig?.setAttribute('aria-expanded', 'true');
    appActions.renderRepoPopover();
    document.getElementById('st-repo-search')?.focus();
  } else if (actionId === 'go-tab-dialogue') {
    if (appActions.isCleanShellActive()) appActions.switchCleanTab('dialogue');
    else appActions.switchTab('workbench');
  } else if (actionId === 'go-tab-lifecycle') appActions.switchTab('lifecycle');
  else if (actionId === 'go-tab-graph') appActions.switchTab('graph');
  else if (actionId === 'go-tab-alignment') { state.reviewMode = 'alignment'; appActions.switchTab('review'); }
  else if (actionId === 'start-guided-review') appActions.startGuidedReview();
  else if (actionId === 'go-tab-cross-doc') {
    const upBinding = (state.alignment?.upstreamBindings?.bindings || [])[0];
    const pfDrift = (state.alignment?.portfolio?.items || []).find(i => (i.issues || []).length > 0);
    if (upBinding) {
      appActions.jumpToRepoAndItem(state.repoId, upBinding.localUid, 'review', 'reader');
    } else if (pfDrift?.allocations?.[0]?.targetRepoId) {
      appActions.jumpToRepoAndItem(pfDrift.allocations[0].targetRepoId, pfDrift.allocations[0].targetUid, 'review', 'reader');
    } else {
      state.reviewMode = 'reader';
      appActions.switchTab('review');
    }
  } else if (actionId === 'go-tab-review') { state.reviewMode = 'reader'; appActions.switchTab('review'); }
  else if (actionId === 'open-export-drawer') appActions.openExportDrawer();
  else if (actionId === 'go-tab-runtime') { state.rtView = 'tasks'; appActions.switchTab('runtime'); }
  else if (actionId === 'go-tab-fleet') { state.rtView = 'fleet'; appActions.switchTab('runtime'); }
  else if (actionId === 'go-tab-diag') { state.rtView = 'diag'; appActions.switchTab('runtime'); }
}
function makeGuideHeading(key) {
  const h = el('h2', t(key), '');
  h.setAttribute('data-guide-title-key', key);
  return h;
}
function renderGuideFallbackCard(visualSec, onTitleChange) {
  const card = el('div', null, 'st-reading-step');
  card.setAttribute('data-testid', 'guide-text-fallback-card');
  card.append(
    el('p', t('dialogue.count_stage_complete_flow_stage_persistent_doc_count_doc_review_right_rail_user_manual_collapse'), 'st-muted-xs'),
  );
  const grid = el('div', null, 'st-guide-visual-grid');
  for (const step of [
    { idx: '①', title: t('dialogue.engine_ui_0392'), desc: t('dialogue.concept_dialogue_confirm_engine_plugin_pass_dialogue_doc_requirement') },
    { idx: '②', title: t('dialogue.requirement_list_doc_count_review_artifact_graph'), desc: t('dialogue.proposal_design_view_check_requirement_list_rail_doc_count_doc_review_progress_artifact_graph') },
    { idx: '③', title: t('dialogue.develop_task_session_collab'), desc: t('dialogue.develop_task_left_spec_task_host_session_progress_isolated_draft_online_version') },
    { idx: '④', title: t('dialogue.automated_test_sample_verify'), desc: t('dialogue.test_verify_pass_toolbar_run_automated_test_sample_complete_acceptance') },
    { idx: '⑤', title: t('dialogue.verify_enable_stable_trial'), desc: t('dialogue.review_test_privacy_all_pass_trial_publish_enable_stable_export_trial') },
  ]) {
    const c = el('div', null, 'st-guide-visual-card');
    c.append(el('span', step.idx, 'st-badge st-badge-indigo'), el('strong', step.title), el('div', step.desc, 'st-muted-xs'));
    grid.append(c);
  }
  card.append(grid);
  visualSec.replaceChildren(
    makeGuideHeading(GUIDE_SECTION_TITLE_KEYS.visualFlow),
    card,
  );
  onTitleChange?.(GUIDE_SECTION_TITLE_KEYS.visualFlow);
}
let guideVisualSeq = 0;
let guideScrollSpy = null;
function normalizeManualAssetSrc(rawPath) {
  const s = String(rawPath || '').trim().replace(/^\.\//, '');
  if (!s) return '';
  if (s.startsWith('/api/studio/manual-assets/')) return s;
  return `/api/studio/manual-assets/${s.replace(/^\/+/, '')}`;
}
function openGuideShotLightbox(src, title) {
  if (typeof document === 'undefined' || !src) return;
  document.getElementById('st-guide-shot-lightbox')?.remove();
  const backdrop = el('div', null, 'st-guide-shot-lightbox');
  backdrop.id = 'st-guide-shot-lightbox';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', title || t('dialogue.action_ui_0403'));
  const frame = el('div', null, 'st-guide-shot-lightbox-inner');
  const head = el('div', null, 'st-guide-shot-lightbox-head');
  const cap = el('strong', title || t('dialogue.ui_step'));
  const closeBtn = el('button', t('dialogue.close_ui_0093'), 'st-btn st-btn-xs');
  closeBtn.type = 'button';
  closeBtn.addEventListener('click', () => backdrop.remove());
  head.append(cap, closeBtn);
  const fullImg = document.createElement('img');
  fullImg.className = 'st-guide-shot-lightbox-img';
  fullImg.src = src;
  fullImg.alt = title || t('dialogue.action_ui_0403');
  const hint = el('div', t('dialogue.change_count_escape_close'), 'st-guide-shot-lightbox-hint');
  frame.append(head, fullImg, hint);
  frame.addEventListener('click', ev => ev.stopPropagation());
  backdrop.addEventListener('click', () => backdrop.remove());
  backdrop.append(frame);
  document.body.append(backdrop);
}
function mountGuideManualVisualSection(visualSec, onTitleChange) {
  const mySeq = ++guideVisualSeq;
  renderGuideFallbackCard(visualSec, onTitleChange);
  if (typeof fetch !== 'function') return;
  void fetch('/api/studio/manual-assets/manual-manifest.json', {
    cache: 'no-store',
    headers: { 'X-Studio-Locale': getLocale() },
  })
    .then(async res => {
      if (!res || !res.ok) return null;
      return res.json().catch(() => null);
    })
    .then(manifest => {
      if (mySeq !== guideVisualSeq || visualSec.isConnected === false) return;
      const steps = Array.isArray(manifest?.steps)
        ? manifest.steps
        : (Array.isArray(manifest?.items) ? manifest.items : []);
      if (!steps.length) {
        renderGuideFallbackCard(visualSec, onTitleChange);
        return;
      }
      const hdr = makeGuideHeading(GUIDE_SECTION_TITLE_KEYS.visualStep);
      const intro = el(
        'p',
        t('dialogue.action_dark_auto_privacy_protect_sensitive_sample'),
        'st-muted-xs',
      );
      const grid = el('div', null, 'st-guide-visual-grid');
      let renderedShots = 0;
      const sanitizeManualManifestCopy = rawStr => String(rawStr || '')
        .replace(/多智能体\s*CLI\s*池/g, t('dialogue.engine_ui_0408'))
        .replace(/本机\s*CLI\s*池/g, t('dialogue.engine_ui_0408'))
        .replace(/多\s*CLI\s*池/g, t('dialogue.engine_ui_0408'))
        .replace(/\bCLI\s*池/g, t('dialogue.engine_ui_0408'))
        .replace(/通过\s*1A\s*交接[、,，]\s*1B\s*导入目录(?:或|与)\s*1C\s*空白新建/g, t('dialogue.pass_handoff_import_dir_create'))
        .replace(/\b1A\s*交接\b/g, t('dialogue.handoff_ui_0410'))
        .replace(/\b1B\s*导入目录\b/g, t('dialogue.import_dir'))
        .replace(/\b1C\s*空白新建\b/g, t('dialogue.create_ui_0412'))
        .replace(/\bDSH\b/g, 'DeepSeek Harness')
        .replace(/左下角胶囊转为健康绿态/g, t('dialogue.engine_ready_status'))
        .replace(/左下角引擎胶囊/g, t('dialogue.engine_panel'));
      const liveGuideStepById = new Map(
        (Array.isArray(state.guide?.manualSteps) ? state.guide.manualSteps : [])
          .filter(s => s && s.stepId)
          .map(s => [s.stepId, s]),
      );
      steps.forEach((rawStep, idx) => {
        const liveStep = liveGuideStepById.get(rawStep.stepId) || null;
        const step = liveStep ? { ...rawStep, ...liveStep } : rawStep;
        const imgSrc = normalizeManualAssetSrc(
          step.annotatedImagePath || step.screenshotPath || step.imagePath || step.pngPath || step.image || step.file || step.src,
        );
        if (!imgSrc) return;
        renderedShots += 1;
        const card = el('div', null, 'st-guide-visual-card');
        const head = el('div', null, 'st-focus-card-head');
        head.append(
          el('strong', sanitizeManualManifestCopy(step.title || step.stepTitle || step.name || t('dialogue.step_idx_1', { idx: idx + 1 }))),
          el('span', sanitizeManualManifestCopy(step.moduleLabel || t('dialogue.step_idx_1', { idx: idx + 1 })), 'st-badge st-badge-indigo'),
        );
        card.append(head);
        const scenarioText = sanitizeManualManifestCopy(step.intent || '').trim();
        const actionText = sanitizeManualManifestCopy(step.actionSummary || step.lookAtRegion || '').trim();
        const changeText = sanitizeManualManifestCopy(step.expectedSignal || step.expectation || '').trim();
        const addMetaLine = (label, text) => {
          if (!text) return;
          const line = el('div', null, 'st-guide-step-meta-line');
          line.append(el('strong', `${label}：`), document.createTextNode(text));
          card.append(line);
        };
        addMetaLine(t('dialogue.scenario_ui_0416'), scenarioText);
        addMetaLine(t('dialogue.action_step_ui_0417'), actionText);
        if (changeText && changeText !== scenarioText && changeText !== actionText) {
          addMetaLine(t('dialogue.complete_ui'), changeText);
        } else if (!scenarioText && !actionText && step.summary) {
          card.append(el('div', String(step.summary), 'st-muted-xs'));
        }
        const img = document.createElement('img');
        img.className = 'st-guide-shot-img';
        img.setAttribute('data-testid', 'guide-inline-annotated-shot');
        img.alt = step.title || t('dialogue.action_idx_1', { idx: idx + 1 });
        img.title = t('dialogue.text_ui_0420');
        img.loading = 'lazy';
        img.src = imgSrc;
        img.addEventListener('click', () => openGuideShotLightbox(imgSrc, step.title || t('dialogue.step_idx_1', { idx: idx + 1 })));
        img.addEventListener('error', () => {
          if (mySeq === guideVisualSeq && visualSec.isConnected !== false) {
            renderGuideFallbackCard(visualSec, onTitleChange);
          }
        });
        card.append(img);
        grid.append(card);
      });
      if (renderedShots === 0) {
        renderGuideFallbackCard(visualSec, onTitleChange);
        return;
      }
      visualSec.replaceChildren(hdr, intro, grid);
      onTitleChange?.(GUIDE_SECTION_TITLE_KEYS.visualStep);
    })
    .catch(() => {
      if (mySeq === guideVisualSeq && visualSec.isConnected !== false) {
        renderGuideFallbackCard(visualSec, onTitleChange);
      }
    });
}
export function renderGuidePanel() {
  const host = document.getElementById('st-panel-guide');
  guideScrollSpy?.destroy?.();
  guideScrollSpy = null;
  host.replaceChildren();
  const g = state.guide;
  if (!g) return;
  const LEGACY_TAB_LABELS = { workbench: t('dialogue.guided_wizard'), lifecycle: t('dialogue.full_lifecycle_collab'), review: t('dialogue.review_and_align'), graph: t('dialogue.artifact_graph_ui_0089'), runtime: t('dialogue.runtime_monitor'), guide: t('dialogue.manual_ui_0421') };
  const inClean = appActions.isCleanShellActive();
  const prevTab = inClean
    ? (state.lastNonGuideCleanTab && state.lastNonGuideCleanTab !== 'guide' ? state.lastNonGuideCleanTab : 'dialogue')
    : (state.lastNonGuideLegacyTab && state.lastNonGuideLegacyTab !== 'guide' ? state.lastNonGuideLegacyTab : 'graph');
  const prevTabTitle = resolveGuideReturnTitle(state, inClean, prevTab, CLEAN_TAB_LABELS, LEGACY_TAB_LABELS);
  const onExitGuide = () => {
    if (inClean) appActions.switchCleanTab(prevTab);
    else appActions.switchTab(prevTab);
  };
  const roConsumerGuide = appActions.isCleanReadOnlyConsumer();
  const escBar = el('div', null, 'st-guide-escape-bar');
  escBar.id = 'guideEscapeBar';
  escBar.setAttribute('data-testid', 'guide-escape-bar');
  const backBtn = el(
    'button',
    roConsumerGuide ? t('dialogue.back_workbench') : t('dialogue.back_workbench_prevtabtitle', { prev_tab_title: prevTabTitle }),
    'st-btn st-btn-primary',
  );
  backBtn.type = 'button';
  backBtn.setAttribute('data-testid', 'guide-back-to-workbench-btn');
  backBtn.addEventListener('click', onExitGuide);
  const rightWrap = el('div', null, 'st-guide-escape-bar-right');
  const hint = el('span', t('dialogue.esc_back'), 'st-muted-xs');
  rightWrap.append(hint);
  escBar.append(backBtn, rightWrap);
  host.append(escBar);
  if (roConsumerGuide) {
    const cBanner = el('div', null, 'st-guided-banner');
    const cbLeft = el('div');
    const cH1 = el('h1', t('dialogue.colleague_note'), '');
    cH1.style.margin = '0 0 4px 0';
    const cSub = el('p', t('dialogue.current_change_count_colleague_readonly_run_author_published_official_tool_low_level_rule_config'), 'st-muted-xs');
    cSub.style.margin = '0';
    cbLeft.append(cH1, cSub);
    cBanner.append(cbLeft);
    host.append(cBanner);
    const howCard = el('section', null, 'st-card st-guide-section');
    howCard.setAttribute('data-testid', 'colleague-guide-overview-card');
    const howList = el('ol', null, 'st-guide-onboarding-list');
    for (const [lead, body] of [
      [t('dialogue.start'), t('dialogue.author_publish_stable_page_auto_run_tool_page_check_file_run_result')],
      [t('dialogue.result'), t('dialogue.result_column_item_reason_export_redact_author_original_sensitive')],
      [t('dialogue.author_publish_stable'), t('dialogue.note_complete_test_blind_eval_complete_page_refresh_check_publish_status_button_none')],
    ]) {
      const li = el('li');
      li.append(el('strong', lead), document.createTextNode(body));
      howList.append(li);
    }
    howCard.append(el('h2', t('dialogue.text_ui_0433'), ''), howList);
    host.append(howCard);
    const safeCard = el('section', null, 'st-card st-guide-section');
    safeCard.append(
      el('h2', t('dialogue.readonly_security_protect_note'), ''),
      el('p', t('dialogue.workbench_auto_all_requirement_change_publish_config_left_retained_sidebar_expand_button'), 'st-muted-xs'),
    );
    host.append(safeCard);
    return;
  }
  const noRepos = state.repos.length === 0;
  const repoActionIds = new Set(['open-repo-switcher', 'go-tab-graph', 'go-tab-alignment', 'start-guided-review', 'go-tab-cross-doc', 'go-tab-review', 'open-export-drawer']);
  const guideHeader = el('div', null, 'st-card st-guide-section');
  guideHeader.id = 'st-guide-sec-onboard';
  const h1 = el('h1', g.title, '');
  h1.style.margin = '0 0 4px 0';
  const subP = el('p', g.subtitle, 'st-muted-xs');
  subP.style.margin = '0 0 10px 0';
  const obList = el('ul', null, 'st-guide-onboarding-list');
  for (const [lead, body] of [
    [t('dialogue.left_rail_create_import_project_engine_theme_component'), t('dialogue.project_create_import_local_dir_independent_engine_agent_status_privacy_redact_theme_dark')],
    [t('dialogue.topbar_independent_rail'), t('dialogue.concept_dialogue_proposal_design_rail_column_requirement_list_doc_count_doc_review_progress')],
    [t('dialogue.current_stage_canvas'), t('dialogue.dialogue_doc_requirement_list_rail_doc_count_doc_review_dir_progress_artifact_graph_task')],
    [t('dialogue.right_rail_progress_human_rework'), t('dialogue.stage_current_todo_human_rework_doc_count_doc_review_right_rail_local_rework_list')],
  ]) {
    const li = el('li');
    li.append(el('strong', lead), document.createTextNode(body));
    obList.append(li);
  }
  const replayRow = el('div', null, 'st-focus-card-head');
  replayRow.setAttribute('data-testid', 'guide-onboarding-replay-card');
  replayRow.style.marginTop = '10px';
  replayRow.append(
    el('span', t('dialogue.ui_guide_button'), 'st-muted-xs'),
    (() => {
      const rb = el('button', t('dialogue.onboarding'), 'st-btn st-btn-xs');
      rb.type = 'button';
      rb.setAttribute('data-testid', 'onboarding-replay-btn');
      rb.addEventListener('click', () => { void appActions.startReplayOnboarding(); });
      return rb;
    })(),
  );
  guideHeader.append(h1, subP, makeGuideHeading(GUIDE_SECTION_TITLE_KEYS.onboard), obList, replayRow);
  // F-09 + B-P0-1 + B-P1-6: 左侧单一真源目录 + 实时搜索框 + 右侧内容双栏手册布局
  const guideShell = el('div', null, 'st-guide-shell');
  const guideTocAside = el('aside', null, 'st-card st-guide-toc-aside');
  guideTocAside.setAttribute('data-testid', 'guide-left-toc');
  const guideSearchWrap = el('div', null, 'st-guide-search-wrap');
  const guideSearchInp = el('input', null, 'st-input');
  guideSearchInp.type = 'search';
  guideSearchInp.placeholder = t('dialogue.search_manual');
  guideSearchInp.setAttribute('data-testid', 'guide-search-input');
  const clearSearchBtn = el('button', '×', 'st-guide-search-clear');
  clearSearchBtn.type = 'button';
  clearSearchBtn.hidden = true;
  clearSearchBtn.setAttribute('aria-label', t('dialogue.clear_search'));
  clearSearchBtn.setAttribute('data-testid', 'guide-search-clear-btn');
  guideSearchWrap.append(guideSearchInp, clearSearchBtn);
  const guideHitBadge = el('span', '', 'st-badge st-badge-indigo st-guide-hit-badge');
  guideHitBadge.hidden = true;
  guideHitBadge.setAttribute('data-testid', 'guide-search-hit-badge');
  const guideTocList = el('div', null, 'st-guide-toc-list');
  const guideEmptyMatch = el('div', t('dialogue.no_manual_count'), 'st-muted-xs');
  guideEmptyMatch.hidden = true;
  guideTocAside.append(el('strong', t('dialogue.manual_dir')), guideSearchWrap, guideHitBadge, guideTocList);
  const guideMain = el('div', null, 'st-guide-main-col');
  guideMain.append(guideHeader, guideEmptyMatch);
  guideShell.append(guideTocAside, guideMain);
  host.append(guideShell);
  const sectionHost = guideMain;
  const quickGlossaryCard = renderGuideQuickGlossaryCard(el, g.quickGlossary);
  if (quickGlossaryCard) sectionHost.append(quickGlossaryCard);
  // 二、图解操作步骤快览
  const tocButtons = [];
  const tocButtonBySection = new Map();
  const visualSec = el('section', null, 'st-card st-guide-section');
  visualSec.id = 'st-guide-manual-visual-host';
  visualSec.setAttribute('data-testid', 'guide-visual-steps-section');
  mountGuideManualVisualSection(visualSec, key => { const btn = tocButtonBySection.get(visualSec); if (btn) { btn.textContent = t(key); btn.dataset.titleKey = key; } });
  sectionHost.append(visualSec);
  // 三、这款工具解决什么问题
  const whyCard = el('div', null, 'st-card st-guide-section');
  whyCard.id = 'st-guide-sec-why';
  whyCard.append(makeGuideHeading(GUIDE_SECTION_TITLE_KEYS.why));
  for (const p of g.whyItExists || []) whyCard.append(elRich('p', p));
  sectionHost.append(whyCard);
  // 四、零门槛开启方式
  if (g.conversationalStart) {
    const cs = g.conversationalStart;
    const csCard = el('div', null, 'st-card st-guide-section');
    csCard.id = 'st-guide-sec-start';
    csCard.append(makeGuideHeading(GUIDE_SECTION_TITLE_KEYS.conversationalStart), elRich('p', cs.intro));
    const tbl = el('table', null, 'st-prose-table');
    const th = el('thead');
    const htr = el('tr');
    htr.append(el('th', t('dialogue.text_ui_0453')), el('th', t('dialogue.agent_ui_0454')));
    th.append(htr);
    const tb = el('tbody');
    for (const sp of cs.samplePrompts || []) {
      const tr = el('tr');
      tr.append(elRich('td', sp.intent), elRich('td', sp.say));
      tb.append(tr);
    }
    tbl.append(th, tb);
    const ul = el('ul');
    for (const s of cs.behindTheScenes || []) ul.append(elRich('li', s));
    csCard.append(wrapProseTable(tbl), ul);
    if (Array.isArray(g.usageModes) && g.usageModes.length > 0) {
      const modeGrid = el('div', null, 'st-mode-grid');
      modeGrid.style.marginTop = '14px';
      for (const mode of g.usageModes) {
        const card = el('div', null, 'st-card st-mode-card');
        card.append(
          el('span', mode.audience, 'st-badge st-badge-indigo'),
          el('h3', mode.title, ''),
          elRich('p', t('dialogue.mode_whentouse', { when_to_use: mode.whenToUse }), 'st-muted-xs'),
          elRich('p', mode.howItWorks, ''),
        );
        card.querySelector('h3').style.margin = '4px 0';
        modeGrid.append(card);
      }
      csCard.append(modeGrid);
    }
    sectionHost.append(csCard);
  }
  // 五、按角色选择路线
  if (Array.isArray(g.roleRoutes) && g.roleRoutes.length > 0) {
    const rSec = el('div', null, 'st-card st-guide-section');
    rSec.id = 'st-guide-sec-roles';
    rSec.append(makeGuideHeading(GUIDE_SECTION_TITLE_KEYS.roles));
    for (const route of g.roleRoutes) {
      const rBox = el('div', null, 'st-reading-step');
      rBox.style.marginBottom = '12px';
      rBox.append(el('h3', route.roleTitle, ''), elRich('p', route.when, 'st-muted-xs'));
      rBox.querySelector('h3').style.margin = '0 0 4px 0';
      const stepGrid = el('div', null, 'st-guide-grid');
      stepGrid.style.margin = '10px 0 4px';
      for (const s of route.steps || []) {
        const card = el('div', null, 'st-card st-guide-step');
        const top = el('div');
        top.append(
          el('span', t('dialogue.step_s_step', { step: s.step }), 'st-badge st-badge-indigo'),
          el('h4', s.title, ''),
          elRich('p', s.detail, 'st-muted-xs'),
        );
        top.querySelector('h4').style.margin = '6px 0 4px 0';
        if (!roConsumerGuide) {
          const act = el('button', s.actionLabel, 'st-btn st-btn-primary');
          act.type = 'button';
          if (noRepos && repoActionIds.has(s.actionId)) {
            act.disabled = true;
            act.title = t('dialogue.current_managed_repo');
          }
          act.addEventListener('click', () => triggerGuideAction(s.actionId));
          card.append(top, act);
        } else {
          card.append(top);
        }
        stepGrid.append(card);
      }
      rBox.append(stepGrid);
      rSec.append(rBox);
    }
    sectionHost.append(rSec);
  }
  // 六、逐页界面全拆解
  if (Array.isArray(g.perPageAnatomy) && g.perPageAnatomy.length > 0) {
    const pCard = el('div', null, 'st-card st-guide-section');
    pCard.id = 'st-guide-sec-anatomy';
    pCard.append(makeGuideHeading(GUIDE_SECTION_TITLE_KEYS.pages));
    const pGrid = el('div', null, 'st-mode-grid');
    for (const page of g.perPageAnatomy) {
      const box = el('div', null, 'st-reading-step');
      box.style.display = 'flex';
      box.style.flexDirection = 'column';
      box.style.justifyContent = 'space-between';
      const inner = el('div');
      inner.append(el('h3', page.page, ''), elRich('p', t('dialogue.page_when', { when: page.when }), 'st-muted-xs'));
      inner.firstChild.style.margin = '0 0 4px 0';
      const ul = el('ul');
      for (const a of page.areas || []) ul.append(elRich('li', a));
      inner.append(ul);
      box.append(inner);
      if (!roConsumerGuide && page.actionId && page.actionLabel) {
        const goBtn = el('button', page.actionLabel, 'st-btn st-btn-primary');
        goBtn.type = 'button';
        goBtn.style.alignSelf = 'flex-start';
        goBtn.style.marginTop = '8px';
        if (noRepos && repoActionIds.has(page.actionId)) {
          goBtn.disabled = true;
          goBtn.title = t('dialogue.current_managed_repo');
        }
        goBtn.addEventListener('click', () => triggerGuideAction(page.actionId));
        box.append(goBtn);
      }
      pGrid.append(box);
    }
    pCard.append(pGrid);
    sectionHost.append(pCard);
  }
  // 七、状态流转图与防呆速查
  const diagCard = el('div', null, 'st-card st-guide-section');
  diagCard.id = 'st-guide-sec-diagrams';
  diagCard.append(makeGuideHeading(GUIDE_SECTION_TITLE_KEYS.diagrams));
  diagCard.append(el('h3', t('dialogue.x_1_review_auto_manual'), ''));
  const svgWrap1 = el('div', null, 'st-guide-svg-wrap');
  svgWrap1.append(buildReviewStatusFlowSvg(document));
  diagCard.append(svgWrap1);
  const tbl = el('table', null, 'st-prose-table st-guide-kv-table');
  const thead = el('thead');
  const headTr = el('tr');
  for (const h of [t('dialogue.status_ui_0462'), t('dialogue.auto_item_count'), t('dialogue.text_ui_0464')]) headTr.append(el('th', h));
  thead.append(headTr);
  const tbody = el('tbody');
  for (const r of g.statusRules || []) {
    const tr = el('tr');
    const td1 = el('td');
    td1.append(el('strong', r.badge));
    tr.append(td1, elRich('td', r.trigger), elRich('td', r.meaning));
    tbody.append(tr);
  }
  tbl.append(thead, tbody);
  diagCard.append(wrapProseTable(tbl));
  if (g.alignmentGuide) {
    diagCard.append(el('h3', t('dialogue.x_2_requirement_design_code_test_check'), ''));
    const svgWrap2 = el('div', null, 'st-guide-svg-wrap');
    svgWrap2.append(buildTriLayerLockSvg(document));
    diagCard.append(svgWrap2);
    const engDet = el('details', null, 'st-details-box');
    engDet.setAttribute('data-testid', 'guide-eng-alignment-codes-fold');
    engDet.append(el('summary', t('dialogue.expand_developer_engineering_status_alert_review_skipped')));
    const engBody = el('div', null, 'st-details-body');
    const satTbl = el('table', null, 'st-prose-table st-guide-kv-table');
    const satHead = el('thead');
    const satHr = el('tr');
    satHr.append(el('th', t('dialogue.status_ui_0467')), el('th', t('dialogue.item_count_ui_0468')));
    satHead.append(satHr);
    const satBody = el('tbody');
    for (const st of g.alignmentGuide.satisfactionStates || []) {
      const tr = el('tr');
      const td1 = el('td');
      td1.append(el('strong', st.badge), document.createTextNode(' ('), el('code', st.code), document.createTextNode(')'));
      tr.append(td1, elRich('td', st.meaning));
      satBody.append(tr);
    }
    satTbl.append(satHead, satBody);
    const driftTbl = el('table', null, 'st-prose-table st-guide-kv-table');
    const dHead = el('thead');
    const dHr = el('tr');
    dHr.append(el('th', t('dialogue.alert_engineering')), el('th', t('dialogue.text_ui_0470')), el('th', t('dialogue.recommended_change_count')));
    dHead.append(dHr);
    const dBody = el('tbody');
    for (const dr of g.alignmentGuide.driftChecks || []) {
      const tr = el('tr');
      const td1 = el('td');
      td1.append(el('strong', dr.badge), document.createTextNode(' ('), el('code', dr.code), document.createTextNode(')'));
      tr.append(td1, elRich('td', dr.meaning), elRich('td', dr.action));
      dBody.append(tr);
    }
    driftTbl.append(dHead, dBody);
    const driftWrap = wrapProseTable(driftTbl);
    driftWrap.style.marginTop = '12px';
    engBody.append(wrapProseTable(satTbl), driftWrap);
    engDet.append(engBody);
    diagCard.append(engDet);
  }
  if (Array.isArray(g.shortcutsAndGuards) && g.shortcutsAndGuards.length > 0) {
    diagCard.append(el('h3', t('dialogue.x_3_action'), ''));
    const scTbl = el('table', null, 'st-prose-table st-guide-shortcuts-table');
    const scHead = el('thead');
    const scHr = el('tr');
    scHr.append(el('th', t('dialogue.row_ui_0473')), el('th', t('dialogue.result_protect')));
    scHead.append(scHr);
    const scBody = el('tbody');
    for (const row of g.shortcutsAndGuards) {
      const tr = el('tr');
      const td1 = el('td');
      td1.append(el('code', row.key));
      tr.append(td1, elRich('td', row.desc));
      scBody.append(tr);
    }
    scTbl.append(scHead, scBody);
    diagCard.append(wrapProseTable(scTbl));
  }
  sectionHost.append(diagCard);
  // 八、高频疑问解答
  if (Array.isArray(g.faq) && g.faq.length > 0) {
    const fCard = el('div', null, 'st-card st-guide-section');
    fCard.id = 'st-guide-sec-faq';
    fCard.append(makeGuideHeading(GUIDE_SECTION_TITLE_KEYS.faq));
    for (const f of g.faq) {
      const fBox = el('div', null, 'st-reading-step');
      fBox.style.marginBottom = '8px';
      fBox.append(elRich('strong', `Q：${f.q}`), elRich('p', `A：${f.a}`, 'st-muted-xs'));
      fBox.lastChild.style.margin = '4px 0 0';
      fCard.append(fBox);
    }
    const cliDet = el('details', null, 'st-details-box');
    cliDet.append(elRich('summary', t('dialogue.script_automated_command_row_studio_workspace_json_config_reference_agent_expand')));
    const cliBody = el('div', null, 'st-details-body');
  const cliLines = [
    t('dialogue.readonly_current_repo_role_single_repo_repo_subproject_repo_recommended_start'),
    'npx skill-family-studio inspect-setup --root /absolute/project/path --json',
    t('dialogue.single_repo_anchor_security_generate_studio_workspace_json'),
    'npx skill-family-studio init-workspace --root /absolute/project/path --mode related',
    t('dialogue.start_current_repo_auto_isolated'),
    'npx skill-family-studio ensure --root /absolute/project/path --port 57630',
    t('dialogue.export_design_alignment_run_verify_local_node'),
    'npx skill-family-studio snapshot --root /absolute/project/path && npx skill-family-studio doctor --root /absolute/project/path',
  ].join('\n');
  const wsExample = JSON.stringify({
    schemaVersion: '1.0',
    role: 'portfolio',
    title: t('dialogue.text_ui_0481'),
    scanRoots: ['..', '../sub-skills'],
    groupLabels: { 'my-domain': t('dialogue.skill_family') },
    collections: [
      { id: 'domain-stories', kind: 'lifecycle-story-pack', storiesJson: 'artifacts/stories/stories.json', explanationsDir: 'artifacts/stories/explanations' },
      { id: 'business-diagrams', kind: 'archify-model-scenes', manifestJson: 'artifacts/diagrams/model-and-scenes.json' },
    ],
  }, null, 2);
  cliBody.append(
    el('pre', cliLines, 'st-code-block'),
    elRich('p', t('dialogue.multi_repo_config_studio_workspace_json_portfolio_repo_dir_write_artifact_graph_config_yaml'), 'st-muted-xs'),
    el('pre', wsExample, 'st-code-block'),
  );
    cliDet.append(cliBody);
    fCard.append(cliDet);
    sectionHost.append(fCard);
  }

  const allGuideSections = [...sectionHost.querySelectorAll('.st-guide-section')];
  const tocSections = allGuideSections.filter(sec => {
    if (String(sec.tagName || '').toLowerCase() === 'details') return false;
    const h2 = sec.querySelector?.('h2');
    return Boolean(h2 && String(h2.textContent || '').trim());
  });
  const scrollGuideSectionToTop = secEl => {
    if (!secEl) return;
    const escEl = document.getElementById('guideEscapeBar');
    const stickyHeight = escEl?.getBoundingClientRect ? Math.ceil(escEl.getBoundingClientRect().height) : 48;
    const scrollContainers = [
      document.getElementById('st-main-canvas'),
      document.getElementById('st-panel-guide'),
      document.querySelector('.clean-main-stage'),
    ].filter(c => c && c.scrollHeight > c.clientHeight + 4);
    const scrollHost = scrollContainers[0] || null;
    if (scrollHost && secEl.getBoundingClientRect && scrollHost.getBoundingClientRect) {
      const hostRect = scrollHost.getBoundingClientRect();
      const secRect = secEl.getBoundingClientRect();
      const targetTop = Math.max(0, scrollHost.scrollTop + (secRect.top - hostRect.top) - stickyHeight - 12);
      scrollHost.scrollTop = targetTop;
    } else if (typeof window !== 'undefined' && secEl.getBoundingClientRect) {
      const topbar = document.querySelector('.st-topbar, .clean-topbar');
      const topbarH = topbar?.getBoundingClientRect ? Math.ceil(topbar.getBoundingClientRect().height) : 56;
      const targetY = Math.max(0, (window.scrollY || 0) + secEl.getBoundingClientRect().top - topbarH - stickyHeight - 12);
      window.scrollTo({ top: targetY, behavior: 'auto' });
    } else {
      secEl.scrollIntoView?.({ behavior: 'auto', block: 'start' });
    }
  };
  tocSections.forEach((sec, idx) => {
    const h2El = sec.querySelector('h2');
    const lblKey = h2El?.getAttribute?.('data-guide-title-key') || '';
    const lbl = (lblKey ? t(lblKey) : (h2El?.textContent || '')).trim();
    if (!lbl) return;
    const btn = el('button', lbl, `st-guide-toc-btn${idx === 0 ? ' is-active' : ''}`);
    btn.type = 'button';
    btn.dataset.targetId = sec.id || '';
    btn.dataset.titleKey = lblKey;
    if (idx === 0) btn.setAttribute('aria-current', 'true');
    btn.addEventListener('click', () => {
      tocButtons.forEach(x => {
        x.classList.toggle('is-active', x === btn);
        if (x === btn) x.setAttribute('aria-current', 'true');
        else x.removeAttribute('aria-current');
      });
      scrollGuideSectionToTop(sec);
    });
    tocButtons.push(btn);
    tocButtonBySection.set(sec, btn);
    guideTocList.append(btn);
  });
  guideScrollSpy = bindGuideTocScrollSpy({
    doc: document,
    sections: tocSections,
    buttons: tocButtons,
    getProbeOffset: () => {
      const rect = document.getElementById('guideEscapeBar')?.getBoundingClientRect?.();
      return rect ? Math.ceil(rect.height) + 20 : 64;
    },
  });
  const highlightRecords = [];
  const autoOpenedDetails = [];
  const restoreGuideHighlights = () => {
    while (autoOpenedDetails.length) { const d = autoOpenedDetails.pop(); if (d) d.open = false; }
    for (let i = highlightRecords.length - 1; i >= 0; i -= 1) {
      const rec = highlightRecords[i];
      if (!rec?.parent) continue;
      if (rec.hadNoChildren) {
        if (typeof rec.parent.replaceChildren === 'function') rec.parent.replaceChildren();
        else if (Array.isArray(rec.parent.children)) rec.parent.children = [];
        rec.parent.textContent = rec.prevTextContent;
      } else if (typeof rec.parent.insertBefore === 'function' && rec.replacementNodes[0]?.parentNode === rec.parent) {
        rec.parent.insertBefore(rec.originalNode, rec.replacementNodes[0]);
        for (const rep of rec.replacementNodes) { if (rep.parentNode === rec.parent) rec.parent.removeChild(rep); }
      } else if (Array.isArray(rec.parent.children)) {
        const idx = rec.parent.children.indexOf(rec.replacementNodes[0]);
        if (idx >= 0) rec.parent.children.splice(idx, rec.replacementNodes.length, rec.originalNode);
      }
    }
    highlightRecords.length = 0;
  };
  const buildHighlightNodes = (rawText, qLower) => {
    const lower = rawText.toLowerCase();
    let pos = lower.indexOf(qLower);
    if (pos < 0) return null;
    const out = [];
    let cursor = 0;
    while (pos >= 0) {
      if (pos > cursor) out.push(document.createTextNode(rawText.slice(cursor, pos)));
      out.push(el('mark', rawText.slice(pos, pos + qLower.length), 'st-guide-hl'));
      cursor = pos + qLower.length;
      pos = lower.indexOf(qLower, cursor);
    }
    if (cursor < rawText.length) out.push(document.createTextNode(rawText.slice(cursor)));
    return out;
  };
  const skipHighlightTags = new Set(['svg', 'script', 'style', 'input', 'textarea', 'select', 'mark']);
  const openAncestorDetails = elNode => {
    for (let cur = elNode; cur; cur = cur.parentNode) {
      if (String(cur.tagName || '').toLowerCase() === 'details' && !cur.open) { cur.open = true; autoOpenedDetails.push(cur); }
    }
  };
  const highlightSectionMatches = (node, qLower) => {
    if (!node || skipHighlightTags.has(String(node.tagName || '').toLowerCase())) return;
    const kids = node.childNodes ? [...node.childNodes] : (Array.isArray(node.children) ? [...node.children] : []);
    if (kids.length === 0 && node.nodeType === undefined && typeof node.textContent === 'string' && node.textContent) {
      const nodes = buildHighlightNodes(node.textContent, qLower);
      if (nodes) { highlightRecords.push({ parent: node, hadNoChildren: true, prevTextContent: node.textContent }); node.textContent = ''; node.append(...nodes); openAncestorDetails(node); }
      return;
    }
    for (const ch of kids) {
      if (ch.nodeType !== 3 && ch.tagName !== '#text') { highlightSectionMatches(ch, qLower); continue; }
      const raw = typeof ch.textContent === 'string' ? ch.textContent : '';
      const repNodes = raw ? buildHighlightNodes(raw, qLower) : null;
      if (!repNodes) continue;
      if (typeof node.insertBefore === 'function' && ch.parentNode === node) {
        for (const rn of repNodes) node.insertBefore(rn, ch);
        node.removeChild(ch);
        highlightRecords.push({ parent: node, hadNoChildren: false, originalNode: ch, replacementNodes: repNodes });
        openAncestorDetails(node);
      } else if (Array.isArray(node.children)) {
        const idx = node.children.indexOf(ch);
        if (idx >= 0) { node.children.splice(idx, 1, ...repNodes); highlightRecords.push({ parent: node, hadNoChildren: false, originalNode: ch, replacementNodes: repNodes }); openAncestorDetails(node); }
      }
    }
  };
  const applyGuideSearch = () => {
    restoreGuideHighlights();
    const q = guideSearchInp.value.trim().toLowerCase();
    clearSearchBtn.hidden = !q;
    let visibleCnt = 0;
    allGuideSections.forEach(sec => {
      const hit = !q || (sec.textContent || '').toLowerCase().includes(q);
      sec.hidden = !hit;
      const tocBtn = tocButtonBySection.get(sec);
      if (tocBtn) tocBtn.hidden = !hit;
      if (hit) {
        visibleCnt += 1;
        if (q) highlightSectionMatches(sec, q);
      }
    });
    const firstVisibleTocIdx = tocSections.findIndex(sec => !sec.hidden);
    tocButtons.forEach((btn, idx) => {
      btn.classList.toggle('is-active', idx === firstVisibleTocIdx);
      if (idx === firstVisibleTocIdx) btn.setAttribute('aria-current', 'true');
      else btn.removeAttribute('aria-current');
    });
    guideHitBadge.hidden = !q;
    guideHitBadge.textContent = q ? (visibleCnt > 0 ? t('dialogue.visiblecnt', { visible_cnt: visibleCnt }) : t('dialogue.text_ui_0486')) : '';
    guideEmptyMatch.hidden = visibleCnt > 0;
    const mc = document.getElementById('st-main-canvas');
    if (mc) mc.scrollTop = 0;
    const pg = document.getElementById('st-panel-guide');
    if (pg) pg.scrollTop = 0;
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') window.scrollTo(0, 0);
    guideScrollSpy?.sync?.();
  };

  guideSearchInp.addEventListener('input', applyGuideSearch);
  guideSearchInp.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && guideSearchInp.value) {
      ev.stopPropagation();
      guideSearchInp.value = '';
      applyGuideSearch();
    }
  });
  clearSearchBtn.addEventListener('click', () => {
    guideSearchInp.value = '';
    applyGuideSearch();
    guideSearchInp.focus?.();
  });
}
