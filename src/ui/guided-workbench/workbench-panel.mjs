// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027

import { t } from '../../i18n.mjs';
/**
 * 单窗操作向导主面板装配器，统一调度四大业务入口子视图。
 */

import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import { renderProfilesQaView, renderRemediationView } from './profiles-and-remediation.mjs';
import { ENTRY_TABS, createDomHelpers } from './shared.mjs';
import { renderSlicesBoardView } from './slices-board.mjs';
import { renderSopReverseView } from './sop-reverse.mjs';

export function mountGuidedWorkbenchPanel(host, opts = {}) {
  const {
    doc = document,
    state,
    onStateChange = () => {},
    onRefreshWorkbench = null,
    onOpenExecutionDrawer = null,
  } = opts;
  const { mk, badge } = createDomHelpers(doc);
  preserveScrollAndFocus(host, () => {
    host.replaceChildren();

    if (!state.wbEntry) state.wbEntry = 'sop-reverse';

    const shell = mk('div', null, 'st-wb-shell');

    // Hero Header
    const hero = mk('div', null, 'st-card st-wb-hero');
    const hLeft = mk('div');
    const hTitleRow = mk('div', null, 'st-graph-controls');
    hTitleRow.append(
      badge(t('requirements.action_wizard'), 'indigo'),
      mk('h2', t('requirements.guided_wizard_action'), 'st-wb-hero-title'),
    );
    hLeft.append(
      hTitleRow,
      mk('p', t('requirements.none_file_path_command_dialogue_sop_draft_reverse_initialize_project_trace_config_column_entry'), 'st-muted-xs'),
    );
    const hRight = mk('div', null, 'st-graph-controls');
    if (typeof onRefreshWorkbench === 'function') {
      const refBtn = mk('button', t('requirements.refresh_wizard'), 'st-btn');
      refBtn.type = 'button';
      refBtn.addEventListener('click', () => onRefreshWorkbench());
      hRight.append(refBtn);
    }
    if (typeof onOpenExecutionDrawer === 'function') {
      const drwBtn = mk('button', t('requirements.open_step_exec_drawer'), 'st-btn st-btn-primary');
      drwBtn.type = 'button';
      drwBtn.id = 'st-wb-open-drawer-btn';
      drwBtn.addEventListener('click', () => onOpenExecutionDrawer({ actionId: state.execActionId || 'artifact_validate' }));
      hRight.append(drwBtn);
    }
    hero.append(hLeft, hRight);
    shell.append(hero);

    // Entry Nav Strip
    const nav = mk('div', null, 'st-wb-entry-nav');
    for (const tab of ENTRY_TABS) {
      const active = state.wbEntry === tab.id;
      const btn = mk('button', null, `st-wb-entry-btn${active ? ' is-active' : ''}`);
      btn.type = 'button';
      btn.dataset.wbEntry = tab.id;
      btn.append(
        mk('div', tab.label, 'st-wb-entry-title'),
        mk('div', tab.desc, 'st-muted-xs'),
      );
      btn.addEventListener('click', () => {
        state.wbEntry = tab.id;
        onStateChange();
      });
      nav.append(btn);
    }
    shell.append(nav);

    if (state.wbEntry === 'profiles') {
      shell.append(renderProfilesQaView(doc, state, opts));
    } else if (state.wbEntry === 'remediation') {
      shell.append(renderRemediationView(doc, state, opts));
    } else if (state.wbEntry === 'slices') {
      shell.append(renderSlicesBoardView(doc, state, opts));
    } else {
      shell.append(renderSopReverseView(doc, state, opts));
    }

    host.append(shell);
  }, { doc });
}
