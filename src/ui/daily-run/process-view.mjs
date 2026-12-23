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
// 部门流程与会议包回传台子视图

import { t } from '../../i18n.mjs';
import { callV1ApiWithFallback } from '../tri-shell-state.mjs';
import { createDom, getDefaultFetch } from './state.mjs';

export function renderProcessSubView(doc, state, navState, extra, opts) {
  const { mk, badge, testBtn } = createDom(doc);
  const fetchFn = getDefaultFetch(opts.fetchFn);
  const unresolvedCount = extra.processGaps.filter(g => !g.resolved).length;

  const wrap = mk('div', null, 'st-daily-section');
  const topCard = mk('div', null, 'st-card st-daily-bar-card');
  const row = mk('div', null, 'st-focus-card-head');
  const info = mk('div');
  info.append(
    mk('strong', t('release.department_process_meeting_package_hub_ui_3556')),
    mk('div', t('release.source_policy_file_keep_unchanged_missing_explicit_basis_step_mark_to_confirm_never_without_permission_fabricate_link'), 'st-muted-xs'),
  );
  const btns = mk('div', null, 'st-focus-title-row');
  btns.append(
    testBtn(t('release.export_offline_review_meeting_package'), 'process-export-meeting-package-btn', 'st-btn st-btn-xs', async () => {
      await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/process/export-meeting',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({ csrfToken: opts.csrfToken || null }),
        },
        () => ({ ok: true }),
      );
      opts.onToast?.(t('release.exported_single_file_offline_review_meeting_package_version_2_2_0_screen_cast_discuss_confirm'), { tone: 'emerald' });
    }),
    testBtn(t('release.import_meeting_final_draft'), 'process-import-meeting-package-btn', 'st-btn st-btn-emerald st-btn-xs', () => {
      extra.activeModal = 'meeting_import';
      opts.onStateChange?.();
    }),
    testBtn(t('release.export_clean_skillpack'), 'export-skillpack-btn', 'st-btn st-btn-xs', () => {
      extra.activeModal = 'export_skillpack';
      opts.onStateChange?.();
    }),
    testBtn(t('release.import_skillpack_upgrade'), 'import-skillpack-btn', 'st-btn st-btn-xs', () => {
      extra.activeModal = 'import_skillpack';
      opts.onStateChange?.();
    }),
  );
  row.append(info, btns);
  topCard.append(row);
  wrap.append(topCard);

  const grid = mk('div', null, 'st-focus-chat-grid');
  const gapsCard = mk('div', null, 'st-card st-focus-card');
  const gapsHead = mk('div', null, 'st-focus-card-head');
  gapsHead.append(
    mk('strong', t('release.to_confirm_list')),
    badge(unresolvedCount > 0 ? t('release.unresolvedcount_to_confirm', { unresolved_count: unresolvedCount }) : t('release.all_confirmed'), unresolvedCount > 0 ? 'amber' : 'emerald'),
  );
  gapsCard.append(gapsHead);
  for (const g of extra.processGaps) {
    const item = mk('div', null, 'st-focus-subpanel');
    const itemHead = mk('div', null, 'st-focus-card-head');
    itemHead.append(
      mk('strong', `${g.codeLabel}：${g.title}`),
      badge(g.resolved ? t('release.meeting_final_draft_confirmed') : t('release.to_confirm'), g.resolved ? 'emerald' : 'amber'),
    );
    item.append(itemHead, mk('div', t('release.source_basis_g_source', { source: g.source }), 'st-muted-xs'));
    gapsCard.append(item);
  }

  const artCard = mk('div', null, 'st-card st-focus-card');
  const revLabel = unresolvedCount === 0 ? t('release.round_2_revision_draft_meeting_final_draft_lossless_sync') : t('release.round_1_draft');
  artCard.append(mk('strong', t('release.four_piece_suite_sync_artifact_status')));
  for (const title of [t('release.business_flow_diagram'), t('release.process_card'), t('release.key_activity_table'), t('release.meeting_decision_breakpoint_trace_report')]) {
    artCard.append(mk('div', `${title} | ${revLabel}`, 'st-focus-subpanel'));
  }

  grid.append(gapsCard, artCard);
  wrap.append(grid);
  return wrap;
}
