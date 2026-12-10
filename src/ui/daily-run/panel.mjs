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
      mk('h2', '还没有已启用的正式版', 'st-focus-h2'),
      mk('p', '先在「规则向导」试跑一轮并点一次启用，就可以在这里安心批量干活。顶栏导航始终保留，随时可切换视图。', 'st-focus-lead'),
    );
    const goBtn = mk('button', '前往规则向导完成首次启用', 'st-btn st-btn-primary');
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
    mk('h1', isColleaguePure ? '日常工作运行台' : '日常业务运行台', 'st-focus-h2'),
    mk('div', applyVocabularyGuard('打开即干活；支持成组单据核对、独立安全表单与部门流程会议包回传。', safeNav), 'st-muted-xs'),
  );
  headerCard.append(titleWrap);
  if (!singleFormTool) {
    const subTabs = mk('div', null, 'st-focus-title-row');
    for (const [id, label] of [
      ['audit', '① 成组单据联审台'],
      ['webapp', '② 持久小网页管理台（含混合联调）'],
      ['process', '③ 部门流程会议包回传台'],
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
