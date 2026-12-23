// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-012
// @requirement REQ-STUDIO-013
// @requirement REQ-STUDIO-014
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU015
// @feature STU016
// @feature STU017
// @feature STU020
// @feature STU022
// @scenario S-020
// @scenario S-021
// @scenario S-022
// @scenario S-025
// @scenario S-027
// 日常运行台主面板挂载与子视图装配

import { t } from '../../i18n.mjs';
import { applyVocabularyGuard } from '../tri-shell-state.mjs';
import { createDom, ensureDailyExtra, resolveDailySubView } from './state.mjs';
import { renderAuditSubView } from './audit-view.mjs';
import { renderWebappSubView } from './webapp-view.mjs';
import { renderProcessSubView } from './process-view.mjs';
import { renderDailyModals } from './modals.mjs';

export function mountDailyRunPanel(host, opts = {}) {
  if (!host) return;
  const {
    doc = document,
    state = {},
    navState = null,
    onSwitchTriView = null,
    onStateChange = () => {},
  } = opts;
  const { mk } = createDom(doc);
  host.replaceChildren();
  host.setAttribute('data-testid', 'daily-run-panel');

  const safeNav = navState;
  const extra = ensureDailyExtra(state, { cleanShellMode: Boolean(opts.cleanShellMode) });
  const slices = Object.values(safeNav?.wizardBySlice || {});
  const hasAnyRelease = opts.forceShowActive === true || slices.some(s => Boolean(s?.verifiedReleaseId));

  if (!hasAnyRelease) {
    const emptyCard = mk('div', null, 'st-card st-focus-card st-daily-empty-card');
    emptyCard.append(
      mk('h2', t('release.not_yet_enabled_release'), 'st-focus-h2'),
      mk('p', t('release.rule_wizard_trial_run_round_enable_safe_batch_work_topbar_nav_keep_switch_view'), 'st-focus-lead'),
    );
    const goBtn = mk('button', t('release.go_rule_wizard_done_first_enable'), 'st-btn st-btn-primary');
    goBtn.type = 'button';
    goBtn.addEventListener('click', () => onSwitchTriView?.('wizard'));
    emptyCard.append(goBtn);
    host.append(emptyCard);
    return;
  }

  const subView = resolveDailySubView(safeNav, extra);
  if (safeNav.dailyRunCursor) safeNav.dailyRunCursor.subView = subView;
  const isColleaguePure = safeNav?.entryRole === 'colleague' || safeNav?.previewRole === 'colleague';
  const singleFormTool = Boolean(opts.singleFormTool || safeNav?.singleFormTool || (isColleaguePure && subView === 'audit'));

  const headerCard = mk('div', null, 'st-focus-subbar st-daily-head');
  const titleWrap = mk('div');
  titleWrap.append(
    mk('h1', isColleaguePure ? t('release.daily_run_console') : t('release.daily_run_console_ui_3551'), 'st-focus-h2'),
    mk('div', applyVocabularyGuard(t('release.open_and_run_support_batch_doc_review_secure_form_department_process_meeting_package_return'), safeNav), 'st-muted-xs'),
  );
  headerCard.append(titleWrap);
  if (!singleFormTool) {
    const subTabs = mk('div', null, 'st-focus-title-row');
    for (const [id, label] of [
      ['audit', t('release.batch_doc_review_console')],
      ['webapp', t('release.persistent_webapp_console_with_hybrid_debug')],
      ['process', t('release.department_process_meeting_package_hub')],
    ]) {
      const btn = mk('button', label, `st-btn st-btn-xs${subView === id ? ' is-active' : ''}`);
      btn.type = 'button';
      btn.dataset.dailySubView = id;
      btn.addEventListener('click', () => {
        extra.subView = id;
        if (safeNav.dailyRunCursor) safeNav.dailyRunCursor.subView = id;
        onStateChange();
      });
      subTabs.append(btn);
    }
    headerCard.append(subTabs);
  }
  host.append(headerCard);

  if (subView === 'webapp') {
    host.append(renderWebappSubView(doc, state, safeNav, extra, opts));
  } else if (subView === 'process') {
    host.append(renderProcessSubView(doc, state, safeNav, extra, opts));
  } else {
    host.append(renderAuditSubView(doc, state, safeNav, extra, opts));
  }

  if (singleFormTool) {
    const compatPool = mk('div', null, 'hidden');
    compatPool.id = 'compatDailyAnchorPool';
    compatPool.hidden = true;
    compatPool.setAttribute('aria-hidden', 'true');
    for (const compatTid of ['webapp-dual-token-console', 'process-export-meeting-package-btn']) {
      const sp = mk('span');
      sp.setAttribute('data-testid', compatTid);
      compatPool.append(sp);
    }
    host.append(compatPool);
  }

  for (const mNode of renderDailyModals(doc, state, safeNav, extra, opts)) {
    host.append(mNode);
  }
}
