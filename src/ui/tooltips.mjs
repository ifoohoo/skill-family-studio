// @feature STU006
// @feature STU002
// @feature STU008

import { t } from '../i18n.mjs';
import { formatEntityHoverTooltip, stripLeadingMachineIdPrefix } from '../human-semantic-summary.mjs';

const GLOSSARY_KEYS = Object.freeze({
  "role:portfolio": ["tooltips.portfolio_repo", "tooltips.requirement_cross_repo_list_portfolio_allocations_json_flow_repo", "tooltips.review_and_align_requirement_alignment_overview_cross_repo_subproject_repo"],
  "role:subproject": ["tooltips.subproject_repo", "tooltips.requirement_design_source_test_lock_skill_family_repo_artifacts_upstream_bindings", "tooltips.read_upstream_source_pill_item"],
  "role:standalone": ["tooltips.standalone_repo", "tooltips.separate_requirement_story_code_test_lock_repo_none_global_config", "tooltips.default_review_single_repo_code_lock_coverage"],
  "versionLock": ["tooltips.version_alignment_status_badge", "tooltips.summary_this_repo_artifacts_traceability_version_lock_json_implements_test_lock", "tooltips.all_file_hash_version_alignment_source_design_change_not_yet_refresh"],
  "progressCapsule": ["tooltips.review_progress_non_intrusive_ledger", "tooltips.current_repo_approved_reviewing_changes_requested_deferred_item_copy_download_all_managed", "tooltips.all_annotation_conclusion_write_start_dir_skill_family_studio_reviews"],
  "graphVsArchify": ["tooltips.artifact_graph_vs_archify", "tooltips.artifact_graph_requirement_story_scenario_file_6_archify_flow_status", "tooltips.node_keep_immediate_description"],
  "layer:requirements": ["tooltips.x_1_requirement_spec", "tooltips.original_requirement_req_api_spec_define_success_standard"],
  "layer:product": ["tooltips.x_2_story", "tooltips.user_story_us_lc_feature_prd_feature_description"],
  "layer:domain": ["tooltips.x_3", "tooltips.model_record_adr_baseline_design"],
  "layer:architecture": ["tooltips.x_4_contract", "tooltips.module_api_status_contract"],
  "layer:scenarios": ["tooltips.x_5_scenario", "tooltips.item_count_acceptance_scenario"],
  "layer:verification": ["tooltips.x_6_test_verify", "tooltips.test_trace_source_automated_test_file_verify_record"],
  "subgraphOnly": ["tooltips.downstream", "tooltips.filter_current_node_none_node_check_item_count_requirement"],
  "edge:implements": ["tooltips.implements", "tooltips.source_skill_md_file_pass_trace_implementation_count_design_feature"],
  "edge:verifies": ["tooltips.verifies", "tooltips.automated_test_file_coverage_verify_count_feature_acceptance_scenario"],
  "edge:covers": ["tooltips.scenario_coverage_covers", "tooltips.feature_test_spec_coverage_row_scenario"],
  "edge:derives-from": ["tooltips.derives_from", "tooltips.item_downstream_requirement_upstream_item"],
  "sat:verified_satisfied": ["tooltips.verified_satisfied_verified_satisfied", "tooltips.status_summary_implements_verifies_version_alignment_measured_row_pass_receipt", "tooltips.lock_measured_pass_measured_run_pass_receipt_trace_lock"],
  "sat:traceability_locked": ["tooltips.trace_lock_traceability_locked", "tooltips.downstream_file_downstream_summary_traceability_version_lock_json_implements_code", "tooltips.code_test_trace_run_measured_all_pass_release_test_sft"],
  "sat:partially_allocated": ["tooltips.coverage_partially_allocated", "tooltips.requirement_downstream_remainingscope_field_column_not_yet_remaining_scope", "tooltips.item_count_column_pending_split_remaining_item"],
  "sat:allocated_in_progress": ["tooltips.in_progress_allocated_in_progress", "tooltips.downstream_skill_family_repo_downstream_summary_sync_downstream_no_version_alignment_code"],
  "sat:not_applicable": ["tooltips.change_count_not_applicable", "tooltips.item_change_count_deferred_merged_abandoned_complete"],
  "sat:unallocated": ["tooltips.unallocated", "tooltips.requirement_not_yet_allocations_register_repo_change_count"],
  "disp:allocated": ["tooltips.change_count_allocated", "tooltips.current_requirement_change_count_active_delivery_allocated_downstream_skill_family_repo"],
  "disp:deferred": ["tooltips.change_count_deferred", "tooltips.current_delivery_coverage"],
  "disp:merged": ["tooltips.change_count_merged", "tooltips.merged_item_count_requirement"],
  "disp:abandoned": ["tooltips.change_count_abandoned", "tooltips.requirement_cancel_archive_require_downstream_implementation"],
  "err:UNALLOCATED_ACTIVE_DEMAND": ["UNALLOCATED_ACTIVE_DEMAND", "tooltips.portfolio_repo_requirement_allocations_no_repo"],
  "err:UPSTREAM_DESIGN_CHANGED": ["UPSTREAM_DESIGN_CHANGED", "tooltips.upstream_revision_downstream_upstream_bindings_json_summary_not_yet_sync_update"],
  "err:DOWNSTREAM_DESIGN_EVOLVED": ["DOWNSTREAM_DESIGN_EVOLVED", "tooltips.repo_change_portfolio_allocations_json_targetdigest"],
  "err:UNRECIPROCATED_ALLOCATION": ["UNRECIPROCATED_ALLOCATION", "tooltips.repo_upstream_bindings_json_confirm"],
  "err:TARGET_MISSING": ["TARGET_MISSING", "tooltips.list_register_downstream_repo_file_path_delete"],
  "err:SOURCE_ARTIFACT_MISSING": ["SOURCE_ARTIFACT_MISSING", "tooltips.list_requirement_story_file_sourcepath_repo_disk_check_file_delete"],
  "err:UNCLAIMED_IMPLEMENTATION_ENTRY": ["UNCLAIMED_IMPLEMENTATION_ENTRY", "tooltips.single_repo_implementationsurface_entryglobs_source_skill_md_file_not_yet_version_lock_feature"],
  "lockCard:implements": ["tooltips.implements_lock_implements", "tooltips.source_skill_file_pass_feature_scenario_version_lock_item_count"],
  "lockCard:verifies": ["tooltips.verifies_lock_verifies", "tooltips.automated_test_file_pass_trace_requirement_feature_scenario_lock_item_count"],
  "lockCard:entries": ["tooltips.code_skill", "tooltips.artifact_graph_config_yaml_implementationsurface_entryglobs_file"],
  "lockCard:unclaimed": ["tooltips.lock", "tooltips.x_0_code_skill_not_yet_design_code_doc_not_yet_run_version"],
  "catGroup:primary1": ["tooltips.x_1_user_story", "tooltips.read"],
  "catGroup:primary2": ["tooltips.x_2_check_requirement_scenario", "tooltips.check_requirement_scope_verify_scenario"],
  "catGroup:primary": ["tooltips.read_tooltips", "tooltips.requirement_review_read_user_story_requirement_scenario"],
  "catGroup:supporting": ["tooltips.text", "tooltips.model_design_spec_description_test_trace_doc"],
  "catGroup:contracts": ["tooltips.contract_json_yaml", "tooltips.status_check_automated_read_file_markdown_skip_to_item_pending_review_item"],
  "docFmt:markdown": ["tooltips.markdown_reading_copy", "tooltips.description_doc_annotation_flow"],
  "docFmt:json": ["tooltips.json_yaml_contract", "tooltips.structured_contract_default_expand_structured_table_source_markdown_doc"],
  "status:pending": ["tooltips.pending_review_pending", "tooltips.conclusion_no_annotation_all_annotation_auto_status"],
  "status:reviewing": ["tooltips.reviewing", "tooltips.read_in_progress_add_1_item_count_annotation_auto_all_conclusion_auto"],
  "status:changes_requested": ["tooltips.changes_requested_changes_requested", "tooltips.require_author_annotation_acceptance_sheet_summary_pending_item"],
  "status:approved": ["tooltips.approved", "tooltips.review_confirm_require_guide_column_item_auto_skipped_approved_item"],
  "status:deferred": ["tooltips.deferred", "tooltips.round_change_count"],
  "rt:scope": ["tooltips.monitor_scope_switch", "tooltips.current_project_topbar_current_repo_source_monitor_summary_all_repo"],
  "rt:view:tasks": ["tooltips.task", "tooltips.default_stage_task_blockedby_current_row"],
  "rt:view:fleet": ["tooltips.agent_session_fleet", "tooltips.summary_agent_fleet_subsession_session_check"],
  "rt:view:stb": ["tooltips.session_trace_anticounterfeit_verify", "tooltips.row_session_trace_40_separate_audit_complete"],
  "rt:view:trial": ["tooltips.minimal_sample_trial", "tooltips.dir_sample_local_skill_run_input_file_tool_exit_auto"],
  "rt:view:diag": ["tooltips.abnormal_debug", "tooltips.debug_label_none_open_alert_task_lock_timeout"],
  "rt:taskStatus": ["tooltips.task_node_status", "tooltips.completed_in_progress_blocked_blockedby_pending_node_auto_node_summary"],
  "rt:sessionRole": ["tooltips.session_fleet", "tooltips.master_subsession_row_task_review_readonly_separate_review"],
  "rt:tokenLock": ["tooltips.token_lock_file_lock", "tooltips.foundation_protect_lock_count_row_agent_batch_file_default_30"],
  "rt:stateStore": ["tooltips.state_store_hash_fencing", "tooltips.status_summary_fencing_task_valid_none"],
  "rt:processStatus": ["tooltips.managed_subprocess_status_exited_timed_out", "tooltips.supervise_process_subprocess_watchdog_record_running_exited_exit_timed_out"],
  "col:alignItem": ["tooltips.requirement", "tooltips.requirement_item_title_summary_source_item"],
  "col:alignDisposition": ["tooltips.change_count", "tooltips.define_item_round_allocated_downstream_skill_family_repo_deferred_merged_abandoned", "tooltips.item_count_pill_badge_measured_receipt_version_alignment_trace_version_alignment"],
  "col:alignSatisfaction": ["tooltips.baseline", "tooltips.downstream_file_downstream_summary_lock_version_alignment_measured_run_receipt_lock", "tooltips.verified_satisfied_lock_measured_pass_receipt_trace_lock_version_alignment_none"],
  "foundation:alignment": ["tooltips.repo_repotier_version_alignment", "tooltips.low_level_repo_support_business_repo_business_check_package_json_lock_artifact", "tooltips.repo_batch_repo_batch_collab_version_business_repo_force_cross_repo_batch"],
  "col:alignHealth": ["tooltips.alignment_conclusion_diagnostic", "tooltips.check_portfolio_repo_subproject_repo_summary_alert_column_alert_code"],
  "col:upstreamLocal": ["tooltips.this_repo_design_item", "tooltips.subproject_repo_artifacts_upstream_bindings_json_register_local_title_summary_file"],
  "col:upstreamSource": ["tooltips.upstream_source", "tooltips.portfolio_repo_source_requirement_title_summary_pill_cross_repo_requirement"],
  "col:upstreamHealth": ["tooltips.downstream_sync_status", "tooltips.this_repo_source_sync_change_alert"],
  "col:chainVer": ["tooltips.hash_item_count", "tooltips.verify_item_count_recorddigest_prevdigest_none_status"],
  "col:procGuard": ["tooltips.watchdog_exit_timeout_kill", "tooltips.subprocess_controlled_exit_exitcode_0_maxseconds_sigterm_sigkill_timeout_kill_protect"],
  "col:runtimeTargets": ["tooltips.monitor_run_progress", "tooltips.summary_monitor_custom_add_log_source_history_complete_lock_status_hash"],
  "review:statusRules": ["tooltips.review_5_status", "tooltips.pending_review_none_annotation_reviewing_add_1_item_count_annotation_auto_all"],
  "repo:provenance": ["tooltips.project_name_description_source", "tooltips.workbench_custom_studio_workspace_json_workspace_projects_json_studio_workspace"],
  "v1:triShell": ["tooltips.view_run_wizard_global_overview", "tooltips.none_project_change_count_batch_stage_topbar_count_action", "tooltips.overview_view_card_overview_interrupt_wizard_in_progress_change_module_draft"],
  "v1:sheetGuard": ["tooltips.text_tooltips", "tooltips.import_table_readonly_dir_column_keep_0_read_open", "tooltips.connect_public_model_column_auto_generate_retained"],
  "v1:lockedEdit": ["tooltips.manually_locked", "tooltips.x_2_3_auto_lock_protect_description_coverage", "tooltips.create_lock_retained_create"],
  "v1:blindEval": ["tooltips.human_standard_blind_test", "tooltips.verify_test_row_auto_generate", "tooltips.title_start_button_keep_lock_all_none"],
  "v1:pinnedRelease": ["tooltips.batch_version_lock", "tooltips.start_batch_lock_verify_version_batch", "tooltips.wizard_update_version_batch_remaining_baseline"],
  "v1:dualTokenWebapp": ["tooltips.text_tooltips_2", "tooltips.register_separate_security_run_summary_export", "tooltips.export_none_action_export"],
  "v8:dualTrack": ["tooltips.online_stable_iteration_workbench", "tooltips.published_colleague_skill_tool_version_revision_isolate_draft_regression_verify_online", "tooltips.regression_verify_unlock_release_confirm_button"],
  "v8:uiPacks": ["tooltips.component", "tooltips.code_graph_repo_auto"],
  "v8:trueWindowRatio": ["tooltips.dialogue", "tooltips.used_model_session_35"],
});

function buildGlossaryEntry(keys) {
  const [titleKey, meaningKey, ruleKey] = keys;
  const entry = {
    get title() { return t(titleKey); },
    get meaning() { return t(meaningKey); },
  };
  if (ruleKey) {
    Object.defineProperty(entry, 'rule', { enumerable: true, get() { return t(ruleKey); } });
  }
  return Object.freeze(entry);
}

export const GLOSSARY = Object.freeze(Object.fromEntries(
  Object.entries(GLOSSARY_KEYS).map(([key, keys]) => [key, buildGlossaryEntry(keys)]),
));
const INSTANT_TOOLTIP_SELECTOR = [
  '.st-primary-title',
  '.clean-tree-file-btn',
  '.clean-tree-file-title',
  '.st-wb-slice-cell',
  '.st-wb-slice-title-clamp',
  '.sidebar-icon-btn',
  '.st-clean-tab',
  '.st-clean-rail-node',
  '[data-overflow-tooltip]',
  '[data-full-label]',
].join(', ');

const initializedDocs = new WeakSet();
let activeTrigger = null;
let describedTrigger = null;
let pendingHoverTarget = null;
let stashedTitleNodes = [];
let isPinned = false;
let hoverTimer = null;

function clearDescribedBy() {
  if (!describedTrigger) return;
  try {
    if (describedTrigger.getAttribute?.('aria-describedby') === 'st-global-tooltip') {
      if (typeof describedTrigger.removeAttribute === 'function') {
        describedTrigger.removeAttribute('aria-describedby');
      }
    }
  } catch {}
  describedTrigger = null;
}

function setDescribedBy(trigger) {
  if (describedTrigger && describedTrigger !== trigger) {
    clearDescribedBy();
  }
  if (!trigger || typeof trigger.setAttribute !== 'function') return;
  try {
    trigger.setAttribute('aria-describedby', 'st-global-tooltip');
    describedTrigger = trigger;
  } catch {}
}

function restoreStashedTitles() {
  if (!stashedTitleNodes.length) return;
  for (const node of stashedTitleNodes) {
    try {
      const stashed = node.getAttribute?.('data-stashed-title') || node.dataset?.stashedTitle || '';
      if (stashed) {
        if (typeof node.setAttribute === 'function') node.setAttribute('title', stashed);
        node.title = stashed;
      }
      if (typeof node.removeAttribute === 'function') node.removeAttribute('data-stashed-title');
      if (node.dataset) delete node.dataset.stashedTitle;
    } catch {}
  }
  stashedTitleNodes = [];
}

function stashNativeTitles(target) {
  restoreStashedTitles();
  let cur = target;
  let depth = 0;
  while (cur && depth < 4) {
    const rawTitle = cur.getAttribute?.('title') || cur.title || '';
    if (rawTitle) {
      try {
        if (typeof cur.setAttribute === 'function') cur.setAttribute('data-stashed-title', rawTitle);
        if (cur.dataset) cur.dataset.stashedTitle = rawTitle;
        if (typeof cur.removeAttribute === 'function') cur.removeAttribute('title');
        else cur.title = '';
        stashedTitleNodes.push(cur);
      } catch {}
    }
    cur = cur.parentElement || cur.parentNode || null;
    depth += 1;
  }
}

function hasClassToken(el, token) {
  if (!el || !token) return false;
  if (el.classList?.contains) return Boolean(el.classList.contains(token));
  return String(el.className || '').split(/\s+/).includes(token);
}

function isCollapsedSidebarIconBtn(el) {
  if (!el || !hasClassToken(el, 'sidebar-icon-btn')) return false;
  return Boolean(el.closest?.('.agent-sidebar.is-collapsed'));
}

function checkTextOverflows(el) {
  if (!el) return false;
  const sw = Number(el.scrollWidth) || 0;
  const cw = Number(el.clientWidth) || 0;
  const sh = Number(el.scrollHeight) || 0;
  const ch = Number(el.clientHeight) || 0;
  if (sw > cw + 1 || sh > ch + 1) return true;
  const innerTextEl = el.querySelector?.('.clean-tree-file-title, .st-primary-title, .st-wb-slice-title-clamp');
  if (innerTextEl) {
    const isw = Number(innerTextEl.scrollWidth) || 0;
    const icw = Number(innerTextEl.clientWidth) || 0;
    const ish = Number(innerTextEl.scrollHeight) || 0;
    const ich = Number(innerTextEl.clientHeight) || 0;
    if (isw > icw + 1 || ish > ich + 1) return true;
  }
  return false;
}

function isInstantTooltipEligible(target) {
  if (!target) return false;
  if (isCollapsedSidebarIconBtn(target)) return true;
  const overflowAttr = target.getAttribute?.('data-overflow-tooltip') ?? target.dataset?.overflowTooltip;
  if (overflowAttr) return true;
  return checkTextOverflows(target);
}

function resolveInstantTooltipText(target) {
  if (!target) return '';
  const candidates = [
    target.getAttribute?.('data-overflow-tooltip') ?? target.dataset?.overflowTooltip,
    target.getAttribute?.('data-full-label') ?? target.dataset?.fullLabel,
    target.getAttribute?.('aria-label'),
    target.getAttribute?.('data-stashed-title') ?? target.dataset?.stashedTitle,
    target.getAttribute?.('title') ?? target.title,
  ];
  for (const c of candidates) {
    const s = String(c ?? '').trim();
    if (s) return s;
  }
  return '';
}

function ensureTooltipBox(doc = document) {
  let box = doc?.getElementById?.('st-global-tooltip');
  if (box) return box;
  box = doc.createElement('div');
  box.id = 'st-global-tooltip';
  box.className = 'st-tooltip-popover';
  box.setAttribute?.('role', 'tooltip');
  box.hidden = true;
  box.addEventListener?.('mouseleave', ev => {
    if (isPinned) return;
    if (ev?.relatedTarget && activeTrigger?.contains?.(ev.relatedTarget)) return;
    closeGlobalTooltip(doc);
  });
  doc.body?.append?.(box);
  return box;
}

export function closeGlobalTooltip(doc = document) {
  clearTimeout(hoverTimer);
  hoverTimer = null;
  pendingHoverTarget = null;
  const box = doc?.getElementById?.('st-global-tooltip');
  if (box) {
    box.hidden = true;
    box.classList?.remove?.('is-pinned', 'is-instant');
  }
  clearDescribedBy();
  restoreStashedTitles();
  isPinned = false;
  activeTrigger = null;
}

function positionTooltip(box, trigger, doc = document) {
  const rect = trigger?.getBoundingClientRect?.() || { left: 12, top: 12, bottom: 36, right: 92, width: 80, height: 24 };
  const vw = doc?.documentElement?.clientWidth
    || (typeof window !== 'undefined' ? Number(window.innerWidth) : 0)
    || 1280;
  const vh = doc?.documentElement?.clientHeight
    || (typeof window !== 'undefined' ? Number(window.innerHeight) : 0)
    || 800;
  box.style.visibility = 'hidden';
  box.hidden = false;
  const bw = Math.min(340, Number(box.offsetWidth) || 260);
  const bh = Number(box.offsetHeight) || 48;
  const isSliceCell = Boolean(trigger?.classList?.contains?.('st-wb-slice-cell'));
  const isCleanNavTab = Boolean(trigger?.closest?.('#studioModuleTabBar, .st-clean-tab'));
  let left = Number(rect.left) || 12;
  let top = (Number(rect.bottom) || 24) + 8;

  if (isSliceCell) {
    // 切片矩阵单元格默认向上弹出，绝不向下遮挡下一行同列的交互点击目标；若首行上方空间不足则向右轻偏移
    const aboveTop = (Number(rect.top) || 0) - bh - 8;
    if (aboveTop >= 56) {
      top = aboveTop;
      if (left + bw > vw - 14) left = Math.max(12, vw - bw - 14);
    } else if ((Number(rect.right) || 0) + 10 + bw <= vw - 14) {
      left = Number(rect.right) + 10;
      top = Math.max(12, (Number(rect.top) || 12) + Math.round(((Number(rect.height) || 32) - bh) / 2));
    } else {
      left = Math.max(12, (Number(rect.left) || 12) - bw - 10);
      top = Math.max(12, (Number(rect.top) || 12) + Math.round(((Number(rect.height) || 32) - bh) / 2));
    }
  } else if (isCleanNavTab) {
    // 一级页签即时提示严禁覆盖下方主画布顶区，优先上移或靠右侧安全区避让
    const aboveTop = (Number(rect.top) || 0) - bh - 6;
    if (aboveTop >= 4) {
      top = aboveTop;
      if (left + bw > vw - 14) left = Math.max(12, vw - bw - 14);
    } else if ((Number(rect.right) || 0) + 10 + bw <= vw - 14) {
      left = Number(rect.right) + 10;
      top = Math.max(4, (Number(rect.top) || 12) - 4);
    } else {
      left = Math.max(12, (Number(rect.left) || 12) - bw - 10);
      top = Math.max(4, (Number(rect.top) || 12) - 4);
    }
  } else {
    if (left + bw > vw - 14) left = Math.max(12, vw - bw - 14);
    if (top + bh > vh - 14 && (Number(rect.top) || 0) - bh - 8 > 10) {
      top = Number(rect.top) - bh - 8;
    } else if (top + bh > vh - 14) {
      top = Math.max(10, vh - bh - 14);
    }
  }
  box.style.left = `${Math.round(left)}px`;
  box.style.top = `${Math.round(top)}px`;
  box.style.visibility = 'visible';
}

function showTooltipFor(trigger, pin = false, doc = document) {
  const key = trigger?.dataset?.infoKey || trigger?.getAttribute?.('data-info-key');
  const entry = key ? GLOSSARY[key] : null;
  if (!entry) return;
  const box = ensureTooltipBox(doc);
  box.replaceChildren();
  const head = doc.createElement('div');
  head.className = 'st-tooltip-head';
  const titleEl = doc.createElement('strong');
  titleEl.textContent = entry.title;
  head.append(titleEl);
  if (pin) {
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'st-tooltip-close';
    closeBtn.textContent = '×';
    closeBtn.setAttribute?.('aria-label', t('tooltips.close_description'));
    closeBtn.addEventListener?.('click', ev => {
      ev?.stopPropagation?.();
      closeGlobalTooltip(doc);
    });
    head.append(closeBtn);
  }
  const body = doc.createElement('p');
  body.className = 'st-tooltip-body';
  body.textContent = entry.meaning;
  box.append(head, body);
  if (entry.rule) {
    const ruleEl = doc.createElement('p');
    ruleEl.className = 'st-tooltip-rule';
    ruleEl.textContent = entry.rule;
    box.append(ruleEl);
  }
  activeTrigger = trigger;
  isPinned = pin;
  box.classList?.remove?.('is-instant');
  box.classList?.toggle?.('is-pinned', pin);
  setDescribedBy(trigger);
  positionTooltip(box, trigger, doc);
}

let suppressInstantUntil = 0;
let lastClickedCellKey = '';

function showInstantTooltipFor(trigger, doc = document) {
  if (!trigger || isPinned) return;
  if (Date.now() < suppressInstantUntil) return;
  const cellKey = trigger.getAttribute?.('data-slice-cell') || '';
  if (cellKey && cellKey === lastClickedCellKey) return;
  if (!isInstantTooltipEligible(trigger)) return;
  const text = resolveInstantTooltipText(trigger);
  if (!text) return;
  const box = ensureTooltipBox(doc);
  box.replaceChildren();
  const contentEl = doc.createElement('div');
  contentEl.className = 'st-tooltip-body st-tooltip-instant-body';
  contentEl.textContent = text;
  box.append(contentEl);
  activeTrigger = trigger;
  isPinned = false;
  box.classList?.remove?.('is-pinned');
  box.classList?.add?.('is-instant');
  setDescribedBy(trigger);
  positionTooltip(box, trigger, doc);
}

export function initTooltipManager(doc = document) {
  if (!doc || typeof doc.addEventListener !== 'function' || initializedDocs.has(doc)) return;
  initializedDocs.add(doc);
  ensureTooltipBox(doc);

  doc.addEventListener('mouseover', ev => {
    if (isPinned) return;
    const infoBtn = ev.target?.closest?.('.st-info-btn');
    if (infoBtn) {
      if (pendingHoverTarget === infoBtn || activeTrigger === infoBtn) return;
      clearTimeout(hoverTimer);
      pendingHoverTarget = infoBtn;
      hoverTimer = setTimeout(() => {
        pendingHoverTarget = null;
        showTooltipFor(infoBtn, false, doc);
      }, 70);
      return;
    }

    const cand = ev.target?.closest?.(INSTANT_TOOLTIP_SELECTOR);
    if (!cand) return;
    const cellKey = cand.getAttribute?.('data-slice-cell') || '';
    if (cellKey && cellKey !== lastClickedCellKey) lastClickedCellKey = '';
    if (Date.now() < suppressInstantUntil) return;
    if (pendingHoverTarget === cand || (activeTrigger === cand && isTooltipOpen(doc))) return;
    clearTimeout(hoverTimer);
    if (!isInstantTooltipEligible(cand)) return;
    const tipText = resolveInstantTooltipText(cand);
    if (!tipText) return;
    stashNativeTitles(cand);
    pendingHoverTarget = cand;
    const delayMs = isCollapsedSidebarIconBtn(cand) ? 120 : 300;
    hoverTimer = setTimeout(() => {
      pendingHoverTarget = null;
      showInstantTooltipFor(cand, doc);
    }, delayMs);
  });

  doc.addEventListener('mouseout', ev => {
    if (isPinned) return;
    const infoBtn = ev.target?.closest?.('.st-info-btn');
    if (infoBtn) {
      if (ev.relatedTarget && (infoBtn.contains?.(ev.relatedTarget) || doc.getElementById?.('st-global-tooltip')?.contains?.(ev.relatedTarget))) {
        return;
      }
      closeGlobalTooltip(doc);
      return;
    }

    const cand = ev.target?.closest?.(INSTANT_TOOLTIP_SELECTOR);
    if (!cand) return;
    if (ev.relatedTarget && cand.contains?.(ev.relatedTarget)) return;
    if (cand === pendingHoverTarget || cand === activeTrigger) {
      closeGlobalTooltip(doc);
    }
  });

  doc.addEventListener('focusin', ev => {
    if (isPinned) return;
    const infoBtn = ev.target?.closest?.('.st-info-btn');
    if (infoBtn) {
      clearTimeout(hoverTimer);
      showTooltipFor(infoBtn, false, doc);
      return;
    }

    const cand = ev.target?.closest?.(INSTANT_TOOLTIP_SELECTOR);
    if (!cand) return;
    let focusVisible = false;
    try {
      focusVisible = Boolean(cand.matches?.(':focus-visible'));
    } catch {}
    if (!focusVisible) return;
    clearTimeout(hoverTimer);
    pendingHoverTarget = null;
    if (!isInstantTooltipEligible(cand)) return;
    stashNativeTitles(cand);
    showInstantTooltipFor(cand, doc);
  });

  doc.addEventListener('focusout', ev => {
    if (isPinned) return;
    const leaving = ev.target?.closest?.('.st-info-btn') || ev.target?.closest?.(INSTANT_TOOLTIP_SELECTOR);
    if (!leaving) return;
    if (ev.relatedTarget && leaving.contains?.(ev.relatedTarget)) return;
    if (leaving === activeTrigger || leaving === pendingHoverTarget) {
      closeGlobalTooltip(doc);
    }
  });

  doc.addEventListener('keydown', ev => {
    if (ev?.key === 'Escape' && (isTooltipOpen(doc) || pendingHoverTarget)) {
      closeGlobalTooltip(doc);
    }
  });

  doc.addEventListener('pointerdown', ev => {
    const clickedCell = ev.target?.closest?.('[data-slice-cell]');
    if (clickedCell) {
      lastClickedCellKey = clickedCell.getAttribute?.('data-slice-cell') || '';
      suppressInstantUntil = Date.now() + 900;
      closeGlobalTooltip(doc);
      return;
    }
    const clickedNavTab = ev.target?.closest?.('.st-clean-tab, #studioModuleTabBar button, .st-stage2-inline-subtabs button');
    if (clickedNavTab) {
      suppressInstantUntil = Date.now() + 600;
      closeGlobalTooltip(doc);
      return;
    }
    const box = doc.getElementById?.('st-global-tooltip');
    if (!box || box.hidden) return;
    if (ev.target?.closest?.('.st-info-btn') || box.contains?.(ev.target)) return;
    closeGlobalTooltip(doc);
  }, true);

  doc.addEventListener('click', ev => {
    const clickedCell = ev.target?.closest?.('[data-slice-cell]');
    if (clickedCell) {
      lastClickedCellKey = clickedCell.getAttribute?.('data-slice-cell') || '';
      suppressInstantUntil = Date.now() + 900;
      closeGlobalTooltip(doc);
      return;
    }
    const clickedNavTab = ev.target?.closest?.('.st-clean-tab, #studioModuleTabBar button, .st-stage2-inline-subtabs button');
    if (clickedNavTab) {
      suppressInstantUntil = Date.now() + 600;
      closeGlobalTooltip(doc);
      return;
    }
    const btn = ev.target?.closest?.('.st-info-btn');
    const box = doc.getElementById?.('st-global-tooltip');
    if (btn) {
      ev.stopPropagation?.();
      if (isPinned && activeTrigger === btn && box && !box.hidden) {
        closeGlobalTooltip(doc);
      } else {
        showTooltipFor(btn, true, doc);
      }
      return;
    }
    if (box && !box.hidden && (!box.contains?.(ev.target) || (activeTrigger && !activeTrigger.isConnected))) {
      closeGlobalTooltip(doc);
    }
  });
}

export function infoTrigger(key, doc = document) {
  const entry = GLOSSARY[key];
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = 'st-info-btn';
  btn.dataset.infoKey = key;
  btn.textContent = 'ⓘ';
  btn.setAttribute('aria-label', entry ? t('tooltips.entry_title', { title: entry.title }) : t('tooltips.description'));
  return btn;
}

export function isTooltipOpen(doc = document) {
  const box = doc?.getElementById?.('st-global-tooltip');
  return Boolean(box && !box.hidden);
}

export function thWithInfo(doc, label, tipKey) {
  const th = doc.createElement('th');
  const wrap = doc.createElement('span');
  wrap.className = 'st-th-flex';
  const txt = doc.createElement('span');
  txt.textContent = label;
  wrap.append(txt);
  if (tipKey && GLOSSARY[tipKey]) wrap.append(infoTrigger(tipKey, doc));
  th.append(wrap);
  return th;
}

function appendSummaryWithInlineCode(sumEl, rawText, maxChars, doc) {
  const cleaned = String(rawText ?? '').replace(/\*{2,}/g, '').trim();
  if (!cleaned.includes('`')) {
    sumEl.textContent = cleaned.length > maxChars ? `${cleaned.slice(0, maxChars - 1)}…` : cleaned;
    return;
  }
  const tokens = cleaned.split(/(`[^`\n]+`)/g).filter(Boolean);
  let remaining = maxChars;
  let truncated = false;
  for (const tok of tokens) {
    if (remaining <= 0) { truncated = true; break; }
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length >= 2) {
      const inner = tok.slice(1, -1);
      const codeEl = doc.createElement('code');
      codeEl.className = 'st-inline-code';
      if (inner.length > remaining) {
        codeEl.textContent = `${inner.slice(0, Math.max(1, remaining - 1))}…`;
        sumEl.append(codeEl);
        remaining = 0;
        break;
      }
      codeEl.textContent = inner;
      sumEl.append(codeEl);
      remaining -= inner.length;
    } else {
      const plain = tok.replace(/`/g, '');
      if (plain.length > remaining) {
        sumEl.append(doc.createTextNode(`${plain.slice(0, Math.max(1, remaining - 1))}…`));
        remaining = 0;
        break;
      }
      sumEl.append(doc.createTextNode(plain));
      remaining -= plain.length;
    }
  }
  if (truncated && remaining === 0) return;
}

export function renderEntityBrief(doc, entity = {}, options = {}) {
  const {
    compact = false,
    showCode = options.showCode === true,
    showPath = options.showPath === true,
    hideSummary = false,
    maxSummaryChars = compact ? 76 : 112,
  } = options;
  const wrap = doc.createElement('div');
  wrap.className = `st-entity-brief${compact ? ' is-compact' : ''}`;

  const rawTitleInput = String(entity.displayTitle || entity.title || entity.name || entity.code || entity.uid || t('tooltips.unnamed_item')).replace(/\*{2,}/g, '').trim();
  const rawCode = String(entity.code || entity.rawCode || '').trim();
  const cleanedTitle = stripLeadingMachineIdPrefix(rawTitleInput) || rawTitleInput;
  const typeLabel = String(entity.typeLabel || '').trim();
  const badgeText = String(entity.badge || '').trim();
  const disambigSuffix = String(entity.disambigSuffix || '').trim();

  if (rawCode) wrap.dataset.entityCode = rawCode;
  if (entity.uid) wrap.dataset.uid = String(entity.uid);
  if (entity.path) wrap.dataset.entityPath = String(entity.path);
  const hoverTip = formatEntityHoverTooltip({
    title: cleanedTitle,
    id: rawCode || String(entity.uid || ''),
    path: entity.path ? String(entity.path) : '',
    extra: entity.tooltipExtra || null,
  });
  if (hoverTip) wrap.title = hoverTip;

  const head = doc.createElement('div');
  head.className = 'st-entity-head';
  const titleEl = doc.createElement('strong');
  titleEl.className = 'st-entity-title st-primary-title';
  titleEl.textContent = cleanedTitle;
  if (titleEl.dataset) titleEl.dataset.fullLabel = cleanedTitle;
  titleEl.setAttribute?.('data-full-label', cleanedTitle);
  head.append(titleEl);

  if (disambigSuffix) {
    const disSpan = doc.createElement('span');
    disSpan.className = 'st-disambig-hint';
    disSpan.dataset.disambig = '1';
    disSpan.textContent = `（${disambigSuffix}）`;
    head.append(disSpan);
  }

  if (showCode && rawCode && rawCode !== cleanedTitle) {
    const codeSpan = doc.createElement('span');
    codeSpan.className = 'st-entity-code';
    codeSpan.textContent = rawCode;
    head.append(codeSpan);
  }
  if (typeLabel) {
    const typeSpan = doc.createElement('span');
    typeSpan.className = 'st-entity-type';
    typeSpan.textContent = typeLabel;
    head.append(typeSpan);
  }
  if (badgeText) {
    const badgeSpan = doc.createElement('span');
    badgeSpan.className = 'st-badge st-badge-zinc';
    badgeSpan.textContent = badgeText;
    head.append(badgeSpan);
  }
  wrap.append(head);

  if (!hideSummary && entity.summary) {
    const sumEl = doc.createElement('div');
    sumEl.className = 'st-entity-summary';
    appendSummaryWithInlineCode(sumEl, entity.summary, maxSummaryChars, doc);
    wrap.append(sumEl);
  }

  if (showPath && entity.path) {
    const pathEl = doc.createElement('div');
    pathEl.className = 'st-entity-path';
    pathEl.textContent = String(entity.path);
    pathEl.title = String(entity.path);
    wrap.append(pathEl);
  }

  return wrap;
}
