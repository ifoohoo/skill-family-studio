// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// Stage 5 受控 Git 交付（分支/选择性提交/安全推送 + 钩子报错回流修复）与 release-skill 公开发布编排折叠面板。

import { t, resolveServerMessage } from '../../i18n.mjs';
import { createDom } from './shared-dom.mjs';
import { createRepoMap, extractErrorCodeAndStatus, getOrCreateRepoSlot } from './state-and-tree.mjs';
import {
  createReleaseGitSummaryLoader,
  hasReleaseUnitSelection,
  readSelectedReleaseUnits,
  renderReleaseGitSummaryError,
  renderReleaseUnitSelector,
  syncReleaseUnitsFromStatus,
} from './release-git-and-workflow-panel-helpers.mjs';

const AUX_RELEASE_STEPS = [
  { id: 'setup', get label() { return t('release.first_mount_setup'); }, hitl: true },
  { id: 'reconcile', get label() { return t('release.success_reconcile_restore_reconcile'); }, hitl: true },
  { id: 'finish', get label() { return t('release.host_update_finish'); }, hitl: true },
];

export function countReleaseAdvancedCustomizations(gw = {}) {
  let n = 0;
  if (gw.workflowKind && gw.workflowKind !== 'default') n += 1;
  if (String(gw.otpCode || '').trim() !== '') n += 1;
  return n;
}

export function resolvePreconditionStatus(preconditions) {
  const s = String(preconditions?.status || '').trim().toLowerCase();
  if (s === 'ready' || s === 'blocked' || s === 'unknown') return s;
  return 'unknown';
}
export function renderReleaseGitAndWorkflowPanel(doc, {
  curRepoId,
  curRepoName,
  relState,
  writable,
  isReadOnlyConsumer,
  reviewGate = null,
  releaseBlocked = false,
  releaseBlockedReasons = [],
  apiJson,
  apiPost,
  onToast,
  onOpenAnchorSession,
  remountReleaseIfActive,
}) {
  if (isReadOnlyConsumer || !writable || typeof apiJson !== 'function' || typeof apiPost !== 'function') {
    return null;
  }
  const { mk, badge, testBtn } = createDom(doc);
  const reviewBlocked = Boolean(reviewGate?.blocked);
  const reviewPendingCnt = Number(reviewGate?.blockingCount || reviewGate?.unresolvedAnnotations || 0);
  const reviewLockTip = t('release.git_review_lock_tip', { count: reviewPendingCnt || t('release.git_review_pending_count') });
  const wfBlocked = Boolean(releaseBlocked || reviewBlocked);
  const wfLockTip = reviewBlocked
    ? reviewLockTip
    : t('release.git_release_blocked_tip', { reason: releaseBlockedReasons?.[0] || t('release.git_release_blocked_default') });
  const GATED_RELEASE_STEPS = new Set(['prepare', 'approve', 'publish', 'finish']);
  if (!relState.gitWorkflowByRepo || typeof relState.gitWorkflowByRepo !== 'object') {
    relState.gitWorkflowByRepo = createRepoMap();
  }
  const gw = getOrCreateRepoSlot(relState.gitWorkflowByRepo, curRepoId, () => ({
    summary: null,
    summaryPromise: null,
    summaryError: null,
    summaryLoading: false,
    summaryAbortController: null,
    branches: null,
    releaseUnits: [],
    selectedUnits: {},
    unitSelectionReady: false,
    selectedFiles: {},
    diffPreviewByPath: {},
    commitMessage: '',
    newBranchName: '',
    commitHitl: false,
    pushHitl: false,
    workflowKind: 'default',
    planDigest: '',
    frozenPlanVersion: '',
    confirmVersion: '',
    otpCode: '',
    workflowHitl: false,
    preparing: false,
    approvedReceipt: null,
    releaseState: null,
    preconditions: null,
    preconditionsChecking: false,
    preconditionsError: null,
    lastCommitError: null,
    lastWorkflowRes: null,
    busy: false,
  }));

  const repoQs = curRepoId && curRepoId !== 'default' ? `?repo=${encodeURIComponent(curRepoId)}` : '';

  const { refreshGitState, ensureGitSummaryLoaded } = createReleaseGitSummaryLoader({
    apiJson,
    gw,
    curRepoId,
    relState,
    repoQs,
    onToast,
    remountReleaseIfActive,
  });
  ensureGitSummaryLoaded();

  const fold = mk('details', null, 'st-card st-page-diagnostics-fold');
  fold.setAttribute('data-testid', 'release-git-and-workflow-fold');
  fold.setAttribute('data-preserve-key', 'release-git-and-workflow-fold');
  fold.append(mk('summary', t('release.controlled_git_deliver_branch_commit_push_release_skill_public_release_workflow')));
  fold.addEventListener('toggle', () => {
    if (fold.open) ensureGitSummaryLoaded();
  });

  const body = mk('div', null, 'st-page-diagnostics-body st-focus-stack');

  // ── 区块 A：受控 Git 操作 ──
  const gitCard = mk('div', null, 'st-wb-subcard st-focus-stack');
  gitCard.setAttribute('data-testid', 'release-controlled-git-card');
  const gitHead = mk('div', null, 'st-focus-card-head');
  const headPills = mk('div', null, 'st-graph-controls');
  if (gw.summary?.hasGit) {
    headPills.append(
      badge(t('release.branch_gw_summary_branch_head', { branch: gw.summary.branch || 'HEAD' }), 'indigo'),
      badge(gw.summary.dirtyCount > 0 ? t('release.commit_gw_summary_dirtycount_items', { dirty_count: gw.summary.dirtyCount }) : t('release.workspace_clean'), gw.summary.dirtyCount > 0 ? 'amber' : 'emerald'),
    );
  }
  headPills.append(testBtn(t('release.refresh_git_status'), 'release-git-refresh-btn', 'st-btn st-btn-xs', () => void refreshGitState({ forceRefresh: true })));
  gitHead.append(mk('strong', t('release.controlled_local_git_deliver_strict_whitelist_forbid_force_push')), headPills);
  gitCard.append(gitHead);
  const gitSummaryErrorBanner = renderReleaseGitSummaryError({
    mk, testBtn, gw, onRetry: () => void refreshGitState({ forceRefresh: true }),
  });
  if (gitSummaryErrorBanner) gitCard.append(gitSummaryErrorBanner);

  if (gw.summary && !gw.summary.hasGit) {
    gitCard.append(mk('div', t('release.current_repo_not_yet_init_git_version_execute_branch_commit_push_action'), 'st-muted-xs'));
  } else {
    // 分支切换/新建
    const brRow = mk('div', null, 'st-graph-controls');
    const brSel = mk('select', null, 'st-select');
    brSel.setAttribute('data-testid', 'release-git-branch-select');
    const brList = Array.isArray(gw.branches?.branches) ? gw.branches.branches : [];
    const curBrName = gw.branches?.currentBranch || gw.summary?.branch || '';
    for (const b of brList) {
      const bName = typeof b === 'string' ? b : b?.name;
      if (!bName) continue;
      const isCur = bName === curBrName || Boolean(b?.current);
      const o = mk('option', isCur ? t('release.git_branch_option_current', { branch: bName }) : String(bName));
      o.value = bName;
      if (isCur) o.selected = true;
      brSel.append(o);
    }
    const checkoutBtn = testBtn(t('release.switch_branch'), 'release-git-checkout-btn', 'st-btn st-btn-xs', async () => {
      if (!brSel.value || gw.busy) return;
      gw.busy = true;
      remountReleaseIfActive?.();
      try {
        await apiPost('/api/studio/delivery/git-checkout', {
          repo: curRepoId,
          branch: brSel.value,
          create: false,
          hitlConfirmed: true,
        });
        onToast?.(t('release.switched_branch_brsel_value', { value: brSel.value }), { tone: 'emerald' });
        await refreshGitState();
      } catch (err) {
        onToast?.(resolveServerMessage(err, 'release.switch_branch_failed'), { tone: 'warn' });
      } finally {
        gw.busy = false;
        remountReleaseIfActive?.();
      }
    }, gw.busy || brList.length === 0);

    const newBrInp = mk('input', null, 'st-input');
    newBrInp.type = 'text';
    newBrInp.setAttribute('data-testid', 'release-git-new-branch-input');
    newBrInp.placeholder = t('release.branch_feat_xxx');
    newBrInp.value = gw.newBranchName || '';
    newBrInp.addEventListener('input', () => { gw.newBranchName = newBrInp.value; });
    const createBrBtn = testBtn(t('release.create_switch'), 'release-git-create-branch-btn', 'st-btn st-btn-xs', async () => {
      const name = String(gw.newBranchName || '').trim();
      if (!name || gw.busy) return;
      gw.busy = true;
      remountReleaseIfActive?.();
      try {
        await apiPost('/api/studio/delivery/git-checkout', {
          repo: curRepoId,
          branch: name,
          create: true,
          hitlConfirmed: true,
        });
        gw.newBranchName = '';
        onToast?.(t('release.create_switch_branch_name', { name: name }), { tone: 'emerald' });
        await refreshGitState();
      } catch (err) {
        onToast?.(resolveServerMessage(err, 'release.create_branch_failed'), { tone: 'warn' });
      } finally {
        gw.busy = false;
        remountReleaseIfActive?.();
      }
    }, gw.busy);
    brRow.append(brSel, checkoutBtn, newBrInp, createBrBtn);
    gitCard.append(brRow);

    // 未提交文件勾选列表 + 预览
    const changedFiles = Array.isArray(gw.summary?.changedFiles) ? gw.summary.changedFiles : [];
    if (changedFiles.length > 0) {
      const fileList = mk('div', null, 'st-focus-stack');
      for (const cf of changedFiles) {
        const fRow = mk('div', null, 'st-graph-controls');
        const lbl = mk('label', null, 'st-wb-check-label');
        const cb = mk('input');
        cb.type = 'checkbox';
        cb.checked = Boolean(gw.selectedFiles[cf.path]);
        cb.addEventListener('change', () => {
          gw.selectedFiles[cf.path] = cb.checked;
        });
        const statusText = cf.untracked ? `${t('common.v018_stage5_untracked_status')} (${cf.status})` : String(cf.status || '');
        const fileSpan = mk('span', `[${statusText}] ${cf.path}`, 'st-muted-xs st-tabular');
        fileSpan.setAttribute('data-testid', 'stage5-git-file-row');
        fileSpan.setAttribute('data-path', String(cf.path || ''));
        fileSpan.setAttribute('data-status', String(cf.status || ''));
        fileSpan.setAttribute('data-untracked', cf.untracked ? '1' : '0');
        lbl.append(cb, fileSpan);
        const prevBtn = testBtn(t('release.git_view_diff'), `release-git-diff-${cf.path}`, 'st-btn st-btn-xs', async () => {
          try {
            const diffQs = repoQs
              ? `${repoQs}&path=${encodeURIComponent(cf.path)}`
              : `?path=${encodeURIComponent(cf.path)}`;
            const dRes = await apiJson(`/api/studio/delivery/git-diff-preview${diffQs}`);
            gw.diffPreviewByPath[cf.path] = dRes?.diffText || t('release.none_text_diff');
            remountReleaseIfActive?.();
          } catch {
            onToast?.(t('release.load_file_diff_preview_failed'), { tone: 'warn' });
          }
        });
        fRow.append(lbl, prevBtn);
        fileList.append(fRow);
        if (gw.diffPreviewByPath[cf.path]) {
          fileList.append(mk('pre', gw.diffPreviewByPath[cf.path], 'st-exec-log'));
        }
      }
      gitCard.append(fileList);
    }

    // 提交表单
    const msgInp = mk('input', null, 'st-input');
    msgInp.type = 'text';
    msgInp.setAttribute('data-testid', 'release-git-commit-message');
    msgInp.placeholder = t('release.input_this_git_commit_message_feat_studio_done_process');
    msgInp.value = gw.commitMessage || '';
    msgInp.addEventListener('input', () => { gw.commitMessage = msgInp.value; });

    const cHitlLbl = mk('label', null, 'st-wb-check-label');
    const cHitlChk = mk('input');
    cHitlChk.type = 'checkbox';
    cHitlChk.setAttribute('data-testid', 'release-git-commit-hitl');
    cHitlChk.checked = Boolean(gw.commitHitl);
    cHitlLbl.append(cHitlChk, mk('span', t('release.check_file_diff_confirm_execute_local_controlled_git_commit_enabled_sensitive_content_intercept')));

    const commitBtn = testBtn(t('release.commit_change'), 'release-git-commit-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
      const filesToCommit = Object.entries(gw.selectedFiles).filter(([, v]) => v).map(([k]) => k);
      if (filesToCommit.length === 0) {
        onToast?.(t('release.items_commit_file'), { tone: 'warn' });
        return;
      }
      gw.busy = true; gw.lastCommitError = null; gw.lastCommitReceipt = null;
      const submittedMsg = String(gw.commitMessage || '').trim();
      remountReleaseIfActive?.();
      try {
        const res = await apiPost('/api/studio/delivery/commit', { repo: curRepoId, files: filesToCommit, message: submittedMsg, expectedStatusDigest: gw.summary?.statusDigest || '', hitlConfirmed: true });
        gw.commitMessage = ''; gw.commitHitl = false;
        const shortSha = res.commitSha || (typeof res.commitShaFull === 'string' ? res.commitShaFull.slice(0, 8) : '') || 'HEAD';
        const fullSha = res.commitShaFull || res.commitSha || shortSha;
        gw.lastCommitReceipt = { commitSha: shortSha, commitShaFull: fullSha, message: submittedMsg, filesCount: filesToCommit.length };
        onToast?.(t('release.local_commit_success_res_commitsha_head', { commit_sha: shortSha }), { tone: 'emerald' });
        await refreshGitState();
      } catch (err) {
        const { code } = extractErrorCodeAndStatus(err);
        gw.lastCommitError = { code, message: resolveServerMessage(err, 'release.commit_failed'), hookOutput: err?.payload?.hookOutput || err?.message || '', hits: Array.isArray(err?.payload?.hits) ? err.payload.hits : [], totalHits: Number(err?.payload?.totalHits) || 0 };
        onToast?.(gw.lastCommitError.message, { tone: 'warn' });
      } finally {
        gw.busy = false;
        remountReleaseIfActive?.();
      }
    }, gw.busy || reviewBlocked || !gw.commitHitl || !String(gw.commitMessage || '').trim());
    cHitlChk.addEventListener('change', () => {
      gw.commitHitl = cHitlChk.checked;
      commitBtn.disabled = gw.busy || reviewBlocked || !gw.commitHitl || !String(gw.commitMessage || '').trim();
    });
    if (reviewBlocked) commitBtn.title = reviewLockTip;
    const commitRow = mk('div', null, 'st-graph-controls');
    commitRow.append(cHitlLbl, commitBtn);
    gitCard.append(msgInp, commitRow);
    if (gw.lastCommitReceipt) {
      const rcptBox = mk('div', null, 'st-notice-banner is-emerald st-focus-stack');
      rcptBox.setAttribute('data-testid', 'release-git-commit-receipt');
      rcptBox.setAttribute('data-commit-sha', gw.lastCommitReceipt.commitShaFull);
      rcptBox.append(mk('div', t('release.local_commit_success_res_commitsha_head', { commit_sha: gw.lastCommitReceipt.commitSha })));
      const detailLine = [gw.lastCommitReceipt.commitShaFull !== gw.lastCommitReceipt.commitSha ? gw.lastCommitReceipt.commitShaFull : '', gw.lastCommitReceipt.message || ''].filter(Boolean).join(' | ');
      if (detailLine) rcptBox.append(mk('div', detailLine, 'st-muted-xs st-tabular'));
      gitCard.append(rcptBox);
    }

    if (gw.lastCommitError) {
      const errBox = mk('div', null, 'st-notice-banner is-warn st-focus-stack');
      errBox.setAttribute('data-testid', 'release-git-commit-error-banner');
      errBox.append(mk('div', gw.lastCommitError.message));
      if (Array.isArray(gw.lastCommitError.hits) && gw.lastCommitError.hits.length > 0) {
        const hitsBox = mk('div', null, 'st-focus-stack');
        hitsBox.setAttribute('data-testid', 'release-git-commit-error-hits');
        for (const h of gw.lastCommitError.hits) {
          const lineTag = Number.isInteger(h?.line) ? `:${h.line}` : '';
          const ruleTag = `[${h?.tier || 'T2'}/${h?.rule || 'sensitive'}]`;
          hitsBox.append(mk('div', `${h?.file || ''}${lineTag} ${ruleTag}${h?.maskedSnippet ? ` | ${h.maskedSnippet}` : ''}`, 'st-muted-xs st-tabular'));
        }
        errBox.append(hitsBox);
      }
      if (gw.lastCommitError.code === 'GIT_COMMIT_HOOK_OR_FAILED' && typeof onOpenAnchorSession === 'function') {
        const fixHookBtn = testBtn(t('release.hook_agent_fix'), 'release-git-hook-fix-btn', 'st-btn st-btn-xs', () => {
          onOpenAnchorSession({
            repoId: curRepoId,
            anchor: { kind: 'stage', uid: 'stage:release', title: t('release.commit_hook_fix_curreponame', { cur_repo_name: curRepoName }) },
            dispatchTier: 'exec',
            toolProfile: 'code_and_test',
            role: 'build',
            title: t('release.fix_commit_hook_curreponame', { cur_repo_name: curRepoName }),
            prompt: t('release.git_hook_fix_prompt', { hook_output: String(gw.lastCommitError.hookOutput || '').slice(0, 1800) }),
            autoSend: false,
          });
        });
        fixHookBtn.setAttribute('data-dispatch', 'exec');
        errBox.append(fixHookBtn);
      }
      gitCard.append(errBox);
    }

    // 推送远端
    const pushRow = mk('div', null, 'st-graph-controls');
    const pHitlLbl = mk('label', null, 'st-wb-check-label');
    const pHitlChk = mk('input');
    pHitlChk.type = 'checkbox';
    pHitlChk.setAttribute('data-testid', 'release-git-push-hitl');
    pHitlChk.checked = Boolean(gw.pushHitl);
    pHitlLbl.append(pHitlChk, mk('span', t('release.confirm_push_current_branch_remote_origin_disable_force_force_push')));
    const pushBtn = testBtn(t('release.safe_push_remote'), 'release-git-push-btn', 'st-btn st-btn-xs', async () => {
      gw.busy = true;
      remountReleaseIfActive?.();
      try {
        const res = await apiPost('/api/studio/delivery/push', {
          repo: curRepoId,
          remote: 'origin',
          branch: gw.summary?.branch || undefined,
          hitlConfirmed: true,
        });
        gw.pushHitl = false;
        onToast?.(t('release.success_push_branch_res_branch_res_remote', { branch: res.branch, remote: res.remote }), { tone: 'emerald' });
        await refreshGitState();
      } catch (err) {
        onToast?.(resolveServerMessage(err, 'release.push_remote_failed'), { tone: 'warn' });
      } finally {
        gw.busy = false;
        remountReleaseIfActive?.();
      }
    }, gw.busy || reviewBlocked || !gw.pushHitl);
    pHitlChk.addEventListener('change', () => {
      gw.pushHitl = pHitlChk.checked;
      pushBtn.disabled = gw.busy || reviewBlocked || !gw.pushHitl;
    });
    if (reviewBlocked) pushBtn.title = reviewLockTip;
    pushRow.append(pHitlLbl, pushBtn);
    gitCard.append(pushRow);
  }
  body.append(gitCard);

  // ── 区块 B：release-skill 公开发布四步主流程（CHG-V020-05） ──
  const wfCard = mk('div', null, 'st-wb-subcard st-focus-stack');
  wfCard.setAttribute('data-testid', 'release-skill-workflow-card');
  const wfHead = mk('div', null, 'st-focus-card-head');
  wfHead.append(mk('strong', t('release.release_skill_public_release_reconcile_workflow_fail_closed')));
  if (gw.releaseState === 'VERIFIED') {
    const stBadge = badge(t('release.workflow_state_verified'), 'emerald', { withDot: true });
    stBadge.setAttribute('data-testid', 'release-workflow-state-badge');
    stBadge.setAttribute('data-release-state', 'VERIFIED');
    wfHead.append(stBadge);
  } else if (gw.releaseState === 'PUBLISHED') {
    const stBadge = badge(t('release.workflow_state_published_pending_verify'), 'amber', { withDot: true });
    stBadge.setAttribute('data-testid', 'release-workflow-state-badge');
    stBadge.setAttribute('data-release-state', 'PUBLISHED');
    wfHead.append(stBadge);
  } else if (gw.releaseState === 'PARTIAL') {
    const stBadge = badge(t('release.workflow_state_partial'), 'rose', { withDot: true });
    stBadge.setAttribute('data-testid', 'release-workflow-state-badge');
    stBadge.setAttribute('data-release-state', 'PARTIAL');
    wfHead.append(stBadge);
  }
  wfCard.append(wfHead);

  const recheckPreconditions = async () => {
    if (gw.preconditionsChecking || gw.busy) return;
    gw.preconditionsChecking = true;
    gw.preconditionsError = null;
    remountReleaseIfActive?.();
    try {
      const res = await apiPost('/api/studio/release/workflow', {
        repo: curRepoId,
        step: 'status',
        workflow: gw.workflowKind || 'default',
        hitlConfirmed: false,
      });
      if (res?.preconditions) gw.preconditions = res.preconditions;
      else gw.preconditions = { status: 'unknown' };
      if (syncReleaseUnitsFromStatus(gw, res?.releaseUnits)) gw.unitSelectionReady = true;
      if (!gw.preparing) {
        const nextDigest = String(res?.frozenPlanDigest || res?.planDigest || '').trim();
        const nextVersion = String(res?.frozenPlanVersion || '').trim();
        if (nextDigest && nextDigest !== gw.planDigest) {
          gw.planDigest = nextDigest;
          gw.workflowHitl = false;
          gw.approvedReceipt = null;
        }
        if (nextVersion) gw.frozenPlanVersion = nextVersion;
      }
      gw.preconditionsError = null;
    } catch (err) {
      gw.preconditions = { status: 'unknown' };
      gw.preconditionsError = resolveServerMessage(err, 'release.preconditions_recheck_failed');
      onToast?.(gw.preconditionsError, { tone: 'warn' });
    } finally {
      gw.preconditionsChecking = false;
      remountReleaseIfActive?.();
    }
  };

  // 前置步骤状态区（已完成 / 未完成 / 未知，未知或未完成一律 fail-closed 禁用发布）
  const preStatus = resolvePreconditionStatus(gw.preconditions);
  const preBlockedOrUnknown = preStatus !== 'ready';
  const preBox = mk('div', null, `st-wb-subcard st-focus-stack st-release-preconditions is-${preStatus}`);
  preBox.setAttribute('data-testid', 'release-preconditions-panel');
  preBox.setAttribute('data-precondition-status', preStatus);
  const preHead = mk('div', null, 'st-focus-card-head');
  const preLabel = preStatus === 'ready'
    ? t('release.preconditions_status_ready')
    : (preStatus === 'blocked' ? t('release.preconditions_status_blocked') : t('release.preconditions_status_unknown'));
  const preTone = preStatus === 'ready' ? 'emerald' : (preStatus === 'blocked' ? 'rose' : 'amber');
  const preBadge = badge(preLabel, preTone, { withDot: true });
  preBadge.setAttribute('data-testid', 'release-preconditions-badge');
  const recheckBtn = testBtn(
    gw.preconditionsChecking ? t('release.preconditions_rechecking') : t('release.preconditions_recheck_btn'),
    'release-preconditions-recheck-btn',
    'st-btn st-btn-xs st-touch-target-44',
    () => void recheckPreconditions(),
    gw.preconditionsChecking || gw.busy,
  );
  preHead.append(
    (() => {
      const left = mk('div', null, 'st-graph-controls');
      left.append(mk('strong', t('release.preconditions_title')), preBadge);
      return left;
    })(),
    recheckBtn,
  );
  preBox.append(preHead);
  if (gw.preconditions?.independentNpmPackages?.detail) {
    preBox.append(mk('div', gw.preconditions.independentNpmPackages.detail, 'st-muted-xs'));
  }
  if (gw.preconditions?.remotePendingCommits?.detail) {
    preBox.append(mk('div', gw.preconditions.remotePendingCommits.detail, 'st-muted-xs'));
  }
  if (gw.preconditionsError) {
    preBox.append(mk('div', gw.preconditionsError, 'st-wb-inline-error'));
  } else if (preBlockedOrUnknown) {
    preBox.append(mk('div', t('release.preconditions_fail_closed_hint'), 'st-muted-xs'));
  }
  wfCard.append(preBox);
  if (!gw.preconditions && !gw.preconditionsChecking && !gw.preconditionsError && !gw.busy) {
    const kickStatus = () => {
      if (!gw.preconditions && !gw.preconditionsChecking && !gw.preconditionsError) void recheckPreconditions();
    };
    if (typeof queueMicrotask === 'function') queueMicrotask(kickStatus);
    else setTimeout(kickStatus, 0);
  }
  const unitSelector = renderReleaseUnitSelector({
    mk, gw, onSelectionChange: () => syncWorkflowStepButtons(),
  });
  if (unitSelector) wfCard.append(unitSelector);

  // 步骤 1：只读冻结计划摘要区（绝不使用 64 位手抄输入框；重跑 prepare 立即置灰清空）
  const step1Box = mk('div', null, `st-wb-subcard st-focus-stack st-release-plan-summary${gw.preparing ? ' is-dimmed' : ''}`);
  step1Box.setAttribute('data-testid', 'release-workflow-plan-summary');
  const step1Head = mk('div', null, 'st-focus-card-head');
  step1Head.append(mk('strong', t('release.workflow_step1_title')));
  const prepareBtn = testBtn(
    gw.preparing ? t('release.workflow_preparing') : t('release.prepare_release_prepare'),
    'release-workflow-step-prepare',
    'st-btn st-btn-xs st-touch-target-44',
    () => void runWfStep('prepare'),
    gw.busy || gw.preparing || wfBlocked,
  );
  if (wfBlocked) prepareBtn.title = wfLockTip;
  step1Head.append(prepareBtn);
  step1Box.append(step1Head);

  const digestRow = mk('div', null, 'st-release-readonly-row');
  digestRow.append(mk('span', t('release.workflow_plan_digest_label'), 'st-muted-xs'));
  const digestVal = mk(
    'code',
    gw.preparing ? t('release.workflow_preparing') : (gw.planDigest || t('release.workflow_plan_not_prepared')),
    'st-release-digest-value st-tabular',
  );
  digestVal.setAttribute('data-testid', 'release-workflow-plan-digest-readonly');
  const copyDigestBtn = testBtn(
    t('release.workflow_copy_digest_btn'),
    'release-workflow-copy-digest-btn',
    'st-btn st-btn-xs st-touch-target-44',
    async () => {
      if (!gw.planDigest || gw.preparing) return;
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(gw.planDigest);
        }
        onToast?.(t('release.workflow_copy_digest_done'), { tone: 'emerald' });
      } catch {
        onToast?.(t('release.workflow_copy_digest_failed'), { tone: 'warn' });
      }
    },
    gw.preparing || !gw.planDigest,
  );
  digestRow.append(digestVal, copyDigestBtn);

  const versionRow = mk('div', null, 'st-release-readonly-row');
  versionRow.append(mk('span', t('release.workflow_frozen_version_label'), 'st-muted-xs'));
  const frozenVerVal = mk(
    'code',
    gw.preparing ? t('release.workflow_preparing') : (gw.frozenPlanVersion || t('release.workflow_plan_not_prepared')),
    'st-tabular',
  );
  frozenVerVal.setAttribute('data-testid', 'release-workflow-frozen-version-readonly');
  versionRow.append(frozenVerVal);
  step1Box.append(digestRow, versionRow);
  wfCard.append(step1Box);

  // 共享每步人工确认开关（每步完成或 planDigest 变化自动复位 false）
  const wHitlLbl = mk('label', null, 'st-wb-check-label st-touch-target-44');
  const wHitlChk = mk('input');
  wHitlChk.type = 'checkbox';
  wHitlChk.setAttribute('data-testid', 'release-workflow-hitl');
  wHitlChk.checked = Boolean(gw.workflowHitl);
  wHitlLbl.append(wHitlChk, mk('span', t('release.version_pre_gate_execute_release_skill_step')));
  wfCard.append(wHitlLbl);

  // 步骤 2：批准发布计划（绑定当前 planDigest + workflowHitl，批准后显示只读回执）
  const step2Row = mk('div', null, 'st-graph-controls');
  const approveBtn = testBtn(
    t('release.approve_release_approve'),
    'release-workflow-step-approve',
    'st-btn st-btn-xs st-touch-target-44',
    () => void runWfStep('approve'),
    true,
  );
  if (wfBlocked) approveBtn.title = wfLockTip;
  step2Row.append(approveBtn);
  wfCard.append(step2Row);

  if (gw.approvedReceipt && gw.approvedReceipt.planDigest === gw.planDigest && gw.planDigest) {
    const receiptEl = mk(
      'div',
      t('release.workflow_approve_receipt', {
        digest: String(gw.approvedReceipt.planDigest).slice(0, 12),
        version: gw.approvedReceipt.frozenPlanVersion || '-',
      }),
      'st-notice-banner is-info',
    );
    receiptEl.setAttribute('data-testid', 'release-workflow-approve-receipt');
    wfCard.append(receiptEl);
  }

  // 步骤 3：执行发布（保留默认空白、绝不预填的短版本号人工核对输入 + 前置 fail-closed）
  const step3Row = mk('div', null, 'st-graph-controls');
  const verInp = mk('input', null, 'st-input');
  verInp.type = 'text';
  verInp.setAttribute('data-testid', 'release-workflow-confirm-version-input');
  verInp.placeholder = t('release.publish_required_version_confirmversion');
  verInp.value = gw.confirmVersion || '';
  verInp.disabled = Boolean(gw.preparing);
  const publishBtn = testBtn(
    t('release.execute_remote_release_publish'),
    'release-workflow-step-publish',
    'st-btn st-btn-xs st-touch-target-44',
    () => void runWfStep('publish'),
    true,
  );
  if (wfBlocked) publishBtn.title = wfLockTip;
  step3Row.append(verInp, publishBtn);
  wfCard.append(step3Row);

  // 步骤 4：发布后核验（明确区分 PUBLISHED 待核验与 VERIFIED 已核验终态）
  const step4Row = mk('div', null, 'st-graph-controls');
  const verifyBtn = testBtn(
    t('release.release_isolated_verify'),
    'release-workflow-step-verify',
    'st-btn st-btn-xs st-touch-target-44',
    () => void runWfStep('verify'),
    true,
  );
  step4Row.append(verifyBtn);
  wfCard.append(step4Row);

  // 折叠低频高级选项（仅含既有控件：workflowKind、otpCode、setup/reconcile/finish；自然文档流展开无同轴滚动）
  const customCount = countReleaseAdvancedCustomizations(gw);
  const advFold = mk('details', null, 'st-release-advanced-options');
  advFold.setAttribute('data-testid', 'release-advanced-options');
  advFold.setAttribute('data-preserve-key', 'release-advanced-options');
  const advSummary = mk(
    'summary',
    customCount > 0
      ? t('release.workflow_advanced_summary_customized', { count: customCount })
      : t('release.workflow_advanced_summary'),
    'st-touch-target-44',
  );
  advSummary.setAttribute('data-testid', 'release-advanced-options-summary');
  const advBody = mk('div', null, 'st-release-advanced-body st-focus-stack');

  const advControls = mk('div', null, 'st-graph-controls');
  const wfSel = mk('select', null, 'st-select');
  wfSel.setAttribute('data-testid', 'release-workflow-kind-select');
  for (const [v, l] of [
    ['default', t('release.full_release_default')],
    ['docs', t('release.doc_change_docs')],
    ['config', t('release.config_change_config')],
    ['marketplace', t('release.marketplace')],
  ]) {
    const o = mk('option', l);
    o.value = v;
    if (gw.workflowKind === v) o.selected = true;
    wfSel.append(o);
  }
  const syncAdvSummary = () => {
    const n = countReleaseAdvancedCustomizations(gw);
    advSummary.textContent = n > 0
      ? t('release.workflow_advanced_summary_customized', { count: n })
      : t('release.workflow_advanced_summary');
  };
  wfSel.addEventListener('change', () => {
    gw.workflowKind = wfSel.value;
    syncAdvSummary();
  });

  const otpInp = mk('input', null, 'st-input');
  otpInp.type = 'password';
  otpInp.setAttribute('autocomplete', 'one-time-code');
  otpInp.setAttribute('data-testid', 'release-workflow-otp-input');
  otpInp.placeholder = t('release.optional_npm_2fa_publish');
  otpInp.value = gw.otpCode || '';
  otpInp.addEventListener('input', () => {
    gw.otpCode = otpInp.value;
    syncAdvSummary();
  });
  advControls.append(wfSel, otpInp);

  const auxStepButtons = [];
  const auxBar = mk('div', null, 'st-graph-controls');
  for (const st of AUX_RELEASE_STEPS) {
    const isStepGateLocked = GATED_RELEASE_STEPS.has(st.id)
      ? wfBlocked
      : (st.id === 'reconcile' ? reviewBlocked : false);
    const btn = testBtn(
      st.label,
      `release-workflow-step-${st.id}`,
      'st-btn st-btn-xs st-touch-target-44',
      () => void runWfStep(st.id),
      true,
    );
    if (isStepGateLocked) btn.title = st.id === 'reconcile' ? reviewLockTip : wfLockTip;
    auxStepButtons.push({ btn, st, locked: isStepGateLocked });
    auxBar.append(btn);
  }
  advBody.append(advControls, auxBar);
  advFold.append(advSummary, advBody);
  wfCard.append(advFold);

  const syncWorkflowStepButtons = () => {
    const hasDigest = Boolean(String(gw.planDigest || '').trim());
    const hasConfirmVer = Boolean(String(gw.confirmVersion || '').trim());
    const hitl = Boolean(gw.workflowHitl);
    const busyOrPrep = Boolean(gw.busy || gw.preparing);
    const unitsOk = hasReleaseUnitSelection(gw);
    prepareBtn.disabled = busyOrPrep || wfBlocked || !unitsOk;
    approveBtn.disabled = busyOrPrep || wfBlocked || !hasDigest || !hitl;
    publishBtn.disabled = busyOrPrep || wfBlocked || !hasDigest || !hitl || !hasConfirmVer || preBlockedOrUnknown || !unitsOk;
    verifyBtn.disabled = busyOrPrep || !hitl;
    for (const entry of auxStepButtons) {
      entry.btn.disabled = busyOrPrep || entry.locked || (entry.st.hitl && !hitl);
    }
  };
  wHitlChk.addEventListener('change', () => {
    gw.workflowHitl = Boolean(wHitlChk.checked);
    syncWorkflowStepButtons();
  });
  verInp.addEventListener('input', () => {
    gw.confirmVersion = verInp.value;
    syncWorkflowStepButtons();
  });
  syncWorkflowStepButtons();

  async function runWfStep(stepId) {
    if (gw.busy || gw.preparing) return;
    if ((stepId === 'prepare' || stepId === 'publish') && !hasReleaseUnitSelection(gw)) {
      onToast?.(t('shell.release_unit_select_at_least_one'), { tone: 'warn' });
      return;
    }
    gw.busy = true;
    if (stepId === 'prepare') {
      // 重跑 prepare 立即置灰并清空旧摘要、旧目标版本与人工输入，防止误复制旧摘要
      gw.preparing = true;
      gw.planDigest = '';
      gw.frozenPlanVersion = '';
      gw.confirmVersion = '';
      gw.approvedReceipt = null;
      gw.workflowHitl = false;
    }
    remountReleaseIfActive?.();
    try {
      const multiUnits = Array.isArray(gw.releaseUnits) && gw.releaseUnits.length > 1;
      const selectedUnits = readSelectedReleaseUnits(gw);
      const res = await apiPost('/api/studio/release/workflow', {
        repo: curRepoId,
        step: stepId,
        workflow: gw.workflowKind || 'default',
        ...(multiUnits && (stepId === 'prepare' || stepId === 'publish') ? { units: selectedUnits } : {}),
        ...(stepId === 'approve' && String(gw.planDigest || '').trim() ? { planDigest: String(gw.planDigest).trim() } : {}),
        ...(stepId === 'publish' && String(gw.confirmVersion || '').trim() ? { confirmVersion: String(gw.confirmVersion).trim() } : {}),
        ...(stepId === 'publish' && String(gw.otpCode || '').trim() ? { otpCode: String(gw.otpCode).trim() } : {}),
        hitlConfirmed: stepId === 'status' ? false : true,
      });
      gw.otpCode = '';
      gw.lastWorkflowRes = res;
      // 每步结束强制复位 workflowHitl，防止跨步骤复用人工确认
      gw.workflowHitl = false;
      if (stepId === 'prepare' && res?.ok) {
        gw.planDigest = String(res.planDigest || res.frozenPlanDigest || '').trim();
        gw.frozenPlanVersion = String(res.frozenPlanVersion || '').trim();
        if (res.preconditions) gw.preconditions = res.preconditions;
      } else if (stepId === 'approve' && res?.ok) {
        gw.approvedReceipt = {
          planDigest: gw.planDigest,
          frozenPlanVersion: gw.frozenPlanVersion,
          at: new Date().toISOString(),
        };
      } else if (stepId === 'publish' && res?.ok && !(res.partial || res.isPartial)) {
        gw.releaseState = res.releaseState === 'VERIFIED' ? 'PUBLISHED' : (res.releaseState || 'PUBLISHED');
      } else if (stepId === 'verify' && res?.ok && !(res.partial || res.isPartial)) {
        gw.releaseState = res.releaseState || 'VERIFIED';
      } else if (res?.partial || res?.isPartial) {
        gw.releaseState = 'PARTIAL';
      }
      onToast?.(
        res.partial || res.isPartial
          ? t('release.remote_release_places_partial_success_safe_interrupt_execute_reconcile_restore_reconcile')
          : (res.ok ? t('release.release_skill_stepid_execute_done', { step_id: stepId }) : t('release.release_skill_stepid_failed_exit_code_res_exitcode', { step_id: stepId, exit_code: res.exitCode })),
        { tone: res.ok && !(res.partial || res.isPartial) ? 'emerald' : 'warn' },
      );
    } catch (err) {
      gw.workflowHitl = false;
      gw.lastWorkflowRes = { ok: false, step: stepId, stderr: resolveServerMessage(err, 'release.failed') };
      onToast?.(resolveServerMessage(err, '') || t('release.release_skill_stepid_execute_failed', { step_id: stepId }), { tone: 'warn' });
    } finally {
      gw.busy = false;
      gw.preparing = false;
      remountReleaseIfActive?.();
    }
  }

  if (gw.lastWorkflowRes) {
    if (gw.lastWorkflowRes.partial || gw.lastWorkflowRes.isPartial) {
      const partBanner = mk('div', null, 'st-notice-banner is-warn st-graph-controls');
      partBanner.setAttribute('data-testid', 'release-workflow-partial-banner');
      partBanner.append(
        mk('span', t('release.remote_release_places_partial_success_status_fail_closed_forbid_retry_publish_immediate_execute_reconcile')),
        testBtn(t('release.immediate_execute_reconcile_restore_reconcile'), 'release-workflow-reconcile-cta', 'st-btn st-btn-emerald st-btn-xs st-touch-target-44', () => void runWfStep('reconcile'), gw.busy),
      );
      wfCard.append(partBanner);
    }
    const outText = [gw.lastWorkflowRes.output, gw.lastWorkflowRes.stdout, gw.lastWorkflowRes.stderr].filter(Boolean).join('\n').trim();
    if (outText) {
      wfCard.append(mk('pre', outText.slice(0, 4000), 'st-exec-log'));
    }
  }
  body.append(wfCard);

  fold.append(body);
  return fold;
}
