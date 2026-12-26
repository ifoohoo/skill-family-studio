// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 方案 D 阶段 ⑤ 交付切面渲染器（单一交付就绪检查单，兼容同事只读视角，零 .skillpack/盲测噪音，零受三真值保护发布写调用）

import { t } from '../../i18n.mjs';
import { renderCausalAcceptanceCard, renderCausalUnknownActionStrip } from './causal-acceptance-card.mjs';
import { renderStage5PendingCleanupCard } from './stage5-pending-cleanup-card.mjs';
function toneForGateStatus(status) {
  if (status === 'completed') return 'emerald';
  if (status === 'verified_indirect') return 'indigo';
  if (status === 'rework') return 'rose';
  return 'zinc';
}

function labelForGateStatus(status) {
  if (status === 'completed') return t('release.passed');
  if (status === 'verified_indirect') return t('release.remote_measured_passed_evidence');
  if (status === 'rework') return t('release.needs_fix');
  if (status === 'declared_external') return t('release.verify');
  return t('release.pending');
}

/**
 * 渲染非技能族项目（profile-exit-gates）的单一交付就绪检查单。
 * P0-A: 不自动宣称已完成发布，仅诚实汇报门禁达标态与当前工作树干净态；
 * P1-7: 同事只读视角（isReadOnlyConsumer）仅呈现只读检查单，不渲染任何操作按钮或盲测文案。
 */
export function renderProfileDeliveryChecklistCard({
  mk,
  badge,
  testBtn,
  curRepoId = '',
  curRepoName,
  profileContext,
  profileExitGates,
  deliverySummary = null,
  fallbackPendingConfirmCount = 0,
  isReadOnlyConsumer = false,
  writable = true,
  apiPost = null,
  relState = null,
  onRefresh = null,
  onOpenTab,
  onOpenExecutionDrawer,
  onOpenAnchorSession = null,
}) {
  const roConsumer = Boolean(isReadOnlyConsumer);
  const card = mk('section', null, 'st-card st-wb-panel-card');
  card.setAttribute('data-testid', 'profile-delivery-checklist-card');
  const causalCard = renderCausalAcceptanceCard({ mk, badge, causalAcceptance: deliverySummary?.causalAcceptance || null });
  if (causalCard) {
    card.append(causalCard);
    const unknownStrip = renderCausalUnknownActionStrip({
      mk,
      testBtn,
      causalAcceptance: deliverySummary?.causalAcceptance || null,
      isReadOnlyConsumer: roConsumer,
      writable,
      onOpenExecutionDrawer,
      onOpenTab,
    });
    if (unknownStrip) card.append(unknownStrip);
  }

  const openReturnCount = Number(deliverySummary?.openReturnCount || 0);
  const pendingConfirmCount = Math.max(
    Number(deliverySummary?.pendingConfirmCount || 0),
    Number(fallbackPendingConfirmCount || 0),
  );
  const allOk = Boolean(profileExitGates?.allBlockingPassed) && openReturnCount === 0 && pendingConfirmCount === 0;
  const hasIndirect = Boolean(profileExitGates?.hasIndirectEvidence);
  const specsText = (profileContext?.declaredSpecs || []).join(' + ') || t('release.profile');

  const head = mk('div', null, 'st-focus-card-head');
  head.append(
    mk('h2', t('release.delivery_readiness_checklist_curreponame', { cur_repo_name: curRepoName }), 'st-wb-h3'),
    badge(
      allOk
        ? (hasIndirect ? t('release.deliver_remote_evidence') : t('release.gate_deliver'))
        : (openReturnCount > 0
          ? t('release.openreturncount_items_open_rework', { open_return_count: openReturnCount })
          : (pendingConfirmCount > 0 ? t('release.pendingconfirmcount_items_to_confirm_revise', { pending_confirm_count: pendingConfirmCount }) : t('release.pending_supplement_blocked_gate'))),
      allOk ? 'indigo' : 'amber',
      { withDot: true },
    ),
  );
  card.append(
    head,
    mk(
      'p',
      roConsumer
        ? t('release.current_readonly_view_project_curreponame_profile_specstext_delivery_readiness_status', { cur_repo_name: curRepoName, specs_text: specsText })
        : t('release.project_profile_specstext_governance_studio_artifact_graph_manual_review_gate_ci_run_all_blocked_gate', { specs_text: specsText }),
      'st-muted-xs',
    ),
  );

  const gates = Array.isArray(profileExitGates?.gates) ? profileExitGates.gates : [];
  const list = mk('div', null, 'real-repo-case-list');
  for (const g of gates) {
    const row = mk('div', null, 'list-row');
    row.setAttribute('data-testid', `profile-deliver-gate-${g.id}`);
    const left = mk('div', null, 'st-focus-stack');
    left.append(
      mk('strong', g.blocking === false ? t('release.profile_deliver_gate_title_advice', { title: g.title }) : String(g.title), 'st-primary-title'),
      ...(g.reason ? [mk('div', g.reason, 'st-muted-xs')] : []),
    );
    const right = mk('div', null, 'st-focus-title-row st-case-row-right');
    right.append(badge(labelForGateStatus(g.status), toneForGateStatus(g.status), { withDot: true }));
    if (!roConsumer && writable && g.actionId && typeof onOpenExecutionDrawer === 'function') {
      right.append(
        testBtn(t('release.verify_ui_2262'), `profile-deliver-action-${g.id}`, 'st-btn st-btn-xs', () => {
          onOpenExecutionDrawer({ actionId: g.actionId });
        }),
      );
    }
    row.append(left, right);
    list.append(row);
  }
  if (gates.length === 0) {
    list.append(mk('div', roConsumer ? t('release.current_profile_none_registration_gate_check_items') : t('release.current_profile_not_yet_load_gate_list_refresh_project_status'), 'st-muted-xs'));
  }
  card.append(list);

  // 本地仓库交付状态概览（作者视角展示；严守 G17：主表面不裸露提交主题/SHA/文件路径，全部收于折叠 details）
  if (!roConsumer && deliverySummary && deliverySummary.ok !== false) {
    const gitBox = mk('div', null, 'st-wb-subcard st-focus-stack');
    gitBox.setAttribute('data-testid', 'profile-deliver-local-summary');
    const gitHead = mk('div', null, 'st-focus-card-head');
    const gitPills = mk('div', null, 'st-graph-controls');
    if (deliverySummary.hasGit) {
      gitPills.append(
        badge(t('release.branch_deliverysummary_branch_head', { branch: deliverySummary.branch || 'HEAD' }), 'indigo'),
        badge(
          deliverySummary.hasHeadCommit
            ? (deliverySummary.dirtyCount > 0 ? t('release.commit_change_deliverysummary_dirtycount_items', { dirty_count: deliverySummary.dirtyCount }) : t('release.workspace_clean'))
            : t('release.init_local_repo_none_first_commit'),
          deliverySummary.dirtyCount > 0 || !deliverySummary.hasHeadCommit ? 'amber' : 'emerald',
          { withDot: true },
        ),
      );
    } else {
      gitPills.append(badge(t('release.current_dir_uninitialized_local_git_repo'), 'zinc'));
    }
    const hasReworkGate = gates.some(g => g && g.status === 'rework');
    gitPills.append(
      badge(
        openReturnCount > 0 ? t('release.pending_rework_openreturncount_items', { open_return_count: openReturnCount }) : t('release.no_open_returns'),
        openReturnCount > 0 ? 'amber' : ((pendingConfirmCount > 0 || hasReworkGate) ? 'zinc' : 'emerald'),
      ),
    );
    if (pendingConfirmCount > 0) {
      gitPills.append(badge(t('release.to_confirm_revise_pendingconfirmcount_items', { pending_confirm_count: pendingConfirmCount }), 'amber'));
    }
    gitHead.append(mk('strong', t('release.local_deliver_status_overview')), gitPills);
    gitBox.append(gitHead);

    const changedFiles = Array.isArray(deliverySummary.changedFiles) ? deliverySummary.changedFiles : [];
    const recentCommits = Array.isArray(deliverySummary.recentCommits) ? deliverySummary.recentCommits : [];
    if (deliverySummary.hasGit && (changedFiles.length > 0 || recentCommits.length > 0)) {
      const details = mk('details', null, 'st-page-diagnostics-fold');
      details.setAttribute('data-testid', 'profile-deliver-git-files-details');
      details.append(
        mk(
          'summary',
          t('release.view_local_change_file_changedfiles_length_deliverysummary_changedfilestruncated_recent_commit_recentcommits_length', { length: changedFiles.length, changed_files_truncated: deliverySummary.changedFilesTruncated ? '+' : '', length_2: recentCommits.length }),
          'st-muted-xs',
        ),
      );
      if (recentCommits.length > 0) {
        const cTitle = mk('div', t('release.recent_local_commit'), 'st-muted-xs');
        details.append(cTitle);
        for (const cm of recentCommits) {
          details.append(mk('div', `${cm.sha} | ${cm.date} | ${cm.subject}`, 'st-muted-xs st-tabular'));
        }
      }
      if (changedFiles.length > 0) {
        const fTitle = mk('div', t('release.current_commit_file'), 'st-muted-xs');
        details.append(fTitle);
        for (const cf of changedFiles) {
          const statusText = cf.untracked ? `${t('common.v018_stage5_untracked_status')} (${cf.status})` : String(cf.status || '');
          const fileRow = mk('div', `[${statusText}] ${cf.path}`, 'st-muted-xs st-tabular');
          fileRow.setAttribute('data-testid', 'stage5-git-file-row');
          fileRow.setAttribute('data-path', String(cf.path || ''));
          fileRow.setAttribute('data-status', String(cf.status || ''));
          fileRow.setAttribute('data-untracked', cf.untracked ? '1' : '0');
          details.append(fileRow);
        }
      }
      gitBox.append(details);
    }
    card.append(gitBox);
  }

  if (!roConsumer && pendingConfirmCount > 0) {
    const cleanupCard = renderStage5PendingCleanupCard({
      mk,
      badge,
      testBtn,
      curRepoId,
      writable,
      apiPost,
      relState,
      onRefresh,
    });
    if (cleanupCard) card.append(cleanupCard);
  }

  if (!isReadOnlyConsumer && typeof onOpenTab === 'function') {
    const foot = mk('div', null, 'st-graph-controls');
    foot.style.marginTop = '10px';
    foot.append(
      testBtn(t('release.back_tests_verify'), 'profile-deliver-go-tests-btn', 'st-btn st-btn-xs', () => {
        onOpenTab('tests');
      }),
      testBtn(t('release.view_artifact_graph_review'), 'profile-deliver-go-graph-btn', 'st-btn st-btn-xs', () => {
        onOpenTab('graph');
      }),
    );

    if (writable && typeof onOpenAnchorSession === 'function') {
      const gateSummaryText = gates.map(g => `- ${g.title}：${labelForGateStatus(g.status)}`).join('\n');
      const genNotesBtn = testBtn(t('release.generate_deliver_note'), 'profile-deliver-gen-notes-btn', 'st-btn st-btn-xs', () => {
        onOpenAnchorSession({
          repoId: curRepoId,
          anchor: { kind: 'stage', uid: 'stage:release', title: t('release.deliver_note_curreponame', { cur_repo_name: curRepoName }) },
          dispatchTier: 'think',
          role: 'clarify',
          title: t('release.deliver_note_curreponame_ui_2281', { cur_repo_name: curRepoName }),
          prompt: [
            t('release.readonly_project_curreponame_profile_specstext_current_deliver_content_file_deliver_note_change_log_pr', { cur_repo_name: curRepoName, specs_text: specsText }),
            t('release.profile_deliver_gate_status_line', { status: gateSummaryText || t('release.profile_deliver_gate_status_none') }),
            deliverySummary?.hasGit
              ? t('release.local_branch_deliverysummary_branch_head_commit_change_deliverysummary_dirtycount_0_items_open_rework_openreturncount', { branch: deliverySummary.branch || 'HEAD', dirty_count: deliverySummary.dirtyCount ?? 0, open_return_count: openReturnCount })
              : t('release.current_dir_disabled_git_repo'),
            t('release.output_1_capability_change_digest_2_verify_gate_conclusion_3_remaining_deliver_item_do_not_modify'),
          ].join('\n\n'),
          autoSend: true,
        });
      });
      genNotesBtn.setAttribute('data-dispatch', 'think');

      const preflightAgentBtn = testBtn(t('release.deliver_local_check'), 'profile-deliver-preflight-agent-btn', 'st-btn st-btn-xs', () => {
        onOpenAnchorSession({
          repoId: curRepoId,
          anchor: { kind: 'stage', uid: 'stage:release', title: t('release.deliver_local_curreponame', { cur_repo_name: curRepoName }) },
          dispatchTier: 'exec',
          toolProfile: 'code_and_test',
          role: 'build',
          title: t('release.deliver_local_curreponame', { cur_repo_name: curRepoName }),
          prompt: [
            t('release.project_curreponame_execute_deliver_local_check', { cur_repo_name: curRepoName }),
            t('release.x_1_check_current_local_change_scope_tracked_file_tests_status'),
            t('release.x_2_doc_sync_problem'),
            t('release.x_3_advice_local_commit_message_release_step_list_confirm'),
            t('release.safe_redline_forbid_execute_git_commit_git_tag_git_push_npm_publish_branch_delete'),
          ].join('\n'),
          autoSend: false,
        });
      });
      preflightAgentBtn.setAttribute('data-dispatch', 'exec');

      foot.append(genNotesBtn, preflightAgentBtn);
    }
    card.append(foot);
  }
  return card;
}
