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
// 右侧导航栏专属分支视图（工具抽屉操作指引与同事只读视角）

import { t } from '../../i18n.mjs';
import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import {
  el,
  state,
} from './state-and-dom.mjs';

export function renderDrawerGuideRail(rail, activeDrawer) {
  const DRAWER_GUIDE_META = {
    'sop-reverse': () => {
      const hasSel = Array.isArray(state.wbSopSelectedPaths) && state.wbSopSelectedPaths.length > 0;
      const hasPv = Boolean(state.wbSopPreview);
      return {
        title: t('dialogue.doc'),
        steps: [
          [hasSel, hasSel ? t('dialogue.selected_state_wbsopselectedpaths_length_local_doc', { length: state.wbSopSelectedPaths.length }) : t('dialogue.x_1_doc')],
          [hasPv, hasPv ? t('dialogue.readonly_generated_original_file_no_change') : t('dialogue.x_2_trial_readonly')],
          [false, t('dialogue.x_3_check_write')],
        ],
      };
    },
    remediation: () => ({
      title: t('dialogue.column'),
      steps: [
        [false, t('dialogue.x_1_item_check')],
        [false, t('dialogue.x_2_collab_session_change_count_skip_to')],
        [false, t('dialogue.x_3_revision_complete_refresh_column_confirm')],
      ],
    }),
    profiles: () => {
      const hasSel = Boolean(state.wbProfileKind || state.wbSelectedProfileId);
      const hasPv = Boolean(state.wbProfilePreview || state.wbProfileComposition);
      return {
        title: t('dialogue.project_config'),
        steps: [
          [hasSel, hasSel ? t('dialogue.x_1_selected_project_profile') : t('dialogue.x_1_select_current_repo_project_profile')],
          [hasPv, hasPv ? t('dialogue.x_2_generated_config_check_scope') : t('dialogue.x_2_generate_config_check_scope')],
          [false, t('dialogue.x_3_confirm_row_write_back_dialogue')],
        ],
      };
    },
    'sheet-guard': () => ({
      title: t('dialogue.action'),
      steps: [
        [false, t('dialogue.x_1_check_confirm_change_scope')],
        [false, t('dialogue.x_2_confirm_none_batch_continue_change')],
      ],
    }),
    handoff: () => ({
      title: t('dialogue.handoff'),
      steps: [
        [false, t('dialogue.x_1_check_handoff_list_todo_item')],
        [false, t('dialogue.x_2_select_scope_confirm_import')],
      ],
    }),
  };
  const drawerGuide = (DRAWER_GUIDE_META[activeDrawer] || (() => ({
    title: t('dialogue.current_action'),
    steps: [
      [false, t('dialogue.x_1_tool_panel_complete_current_check')],
      [false, t('dialogue.x_2_complete_back_dialogue_continue_collab')],
    ],
  })))();
  preserveScrollAndFocus(rail, () => {
    rail.replaceChildren();
    const body = el('div', null, 'st-rail-full-body');
    const sec = el('section', null, 'st-clean-rail-section');
    const hd = el('div', null, 'st-clean-rail-section-title');
    hd.append(el('span', drawerGuide.title));
    sec.append(hd);
    const list = el('div', null, 'st-clean-rail-list');
    for (const [done, txt] of drawerGuide.steps) {
      const row = el('div', null, `st-clean-rail-node is-readonly-info ${done ? 'is-completed' : 'is-pending'}`);
      row.append(el('span', done ? '✓' : '○', 'st-clean-rail-symbol'), el('span', txt));
      list.append(row);
    }
    sec.append(list);
    body.append(sec);
    rail.append(body);
  }, { doc: document });
}

export function renderColleagueReadonlyRail(rail) {
  if (!rail) return;
  rail.hidden = true;
  rail.replaceChildren();
}
