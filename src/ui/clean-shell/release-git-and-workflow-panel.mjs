// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// Stage 5 受控 Git 交付（分支/选择性提交/安全推送 + 钩子报错回流修复）与 release-skill 公开发布编排折叠面板。

import { t, resolveServerMessage } from '../../i18n.mjs';
import { createDom } from './shared-dom.mjs';
import { extractErrorCodeAndStatus } from './state-and-tree.mjs';

const RELEASE_STEPS = [
  { id: 'status', get label() { return t('release.check_mount_status'); }, hitl: false },
  { id: 'setup', get label() { return t('release.first_mount_setup'); }, hitl: true },
  { id: 'prepare', get label() { return t('release.prepare_release_prepare'); }, hitl: true },
  { id: 'approve', get label() { return t('release.approve_release_approve'); }, hitl: true },
  { id: 'publish', get label() { return t('release.execute_remote_release_publish'); }, hitl: true },
  { id: 'reconcile', get label() { return t('release.success_reconcile_restore_reconcile'); }, hitl: true },
  { id: 'verify', get label() { return t('release.release_isolated_verify'); }, hitl: true },
  { id: 'finish', get label() { return t('release.host_update_finish'); }, hitl: true },
];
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
  relState.gitWorkflowByRepo = relState.gitWorkflowByRepo || {};
  const gw = relState.gitWorkflowByRepo[curRepoId] || (relState.gitWorkflowByRepo[curRepoId] = {
    summary: null,
    branches: null,
    selectedFiles: {},
    diffPreviewByPath: {},
    commitMessage: '',
    newBranchName: '',
    commitHitl: false,
    pushHitl: false,
    workflowKind: 'default',
    planDigest: '',
    confirmVersion: '',
    otpCode: '',
    workflowHitl: false,
    lastCommitError: null,
    lastWorkflowRes: null,
    busy: false,
  });

  const repoQs = curRepoId && curRepoId !== 'default' ? `?repo=${encodeURIComponent(curRepoId)}` : '';

  const refreshGitState = async () => {
    try {
      const sum = await apiJson(`/api/studio/delivery/summary${repoQs}`);
      if (sum && !sum.hasGit) {
        gw.summary = sum;
        gw.branches = { ok: true, hasGit: false, current: null, branches: [], localBranches: [] };
        gw.selectedFiles = {};
        remountReleaseIfActive?.();
        return;
      }
      gw.summary = sum;
      relState.deliverySummaryByRepo = relState.deliverySummaryByRepo || {};
      relState.deliverySummaryByRepo[curRepoId] = sum;
      if (sum?.hasGit) {
        gw.branches = await apiJson(`/api/studio/delivery/git-branches${repoQs}`);
      } else {
        gw.branches = { ok: true, hasGit: false, current: null, branches: [], localBranches: [] };
      }
      const files = Array.isArray(sum?.changedFiles) ? sum.changedFiles : [];
      const nextSel = {};
      for (const f of files) {
        if (f?.path) nextSel[f.path] = Object.hasOwn(gw.selectedFiles, f.path) ? gw.selectedFiles[f.path] : true;
      }
      gw.selectedFiles = nextSel;
    } catch {
      onToast?.(t('release.refresh_git_status_failed'), { tone: 'warn' });
    }
    remountReleaseIfActive?.();
  };

  const ensureGitSummaryLoaded = () => {
    if (gw.summary != null || gw._loadingInit) return;
    gw._loadingInit = true;
    void refreshGitState().finally(() => { gw._loadingInit = false; });
  };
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
  headPills.append(testBtn(t('release.refresh_git_status'), 'release-git-refresh-btn', 'st-btn st-btn-xs', () => void refreshGitState(), gw.busy));
  gitHead.append(mk('strong', t('release.controlled_local_git_deliver_strict_whitelist_forbid_force_push')), headPills);
  gitCard.append(gitHead);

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
      gw.busy = true;
      gw.lastCommitError = null;
      remountReleaseIfActive?.();
      try {
        const res = await apiPost('/api/studio/delivery/commit', {
          repo: curRepoId,
          files: filesToCommit,
          message: String(gw.commitMessage || '').trim(),
          expectedStatusDigest: gw.summary?.statusDigest || '',
          hitlConfirmed: true,
        });
        gw.commitMessage = '';
        gw.commitHitl = false;
        onToast?.(t('release.local_commit_success_res_commitsha_head', { commit_sha: res.commitSha || 'HEAD' }), { tone: 'emerald' });
        await refreshGitState();
      } catch (err) {
        const { code } = extractErrorCodeAndStatus(err);
        gw.lastCommitError = {
          code,
          message: resolveServerMessage(err, 'release.commit_failed'),
          hookOutput: err?.payload?.hookOutput || err?.message || '',
        };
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

    if (gw.lastCommitError) {
      const errBox = mk('div', null, 'st-notice-banner is-warn st-focus-stack');
      errBox.setAttribute('data-testid', 'release-git-commit-error-banner');
      errBox.append(mk('div', gw.lastCommitError.message));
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

  // ── 区块 B：release-skill 公开发布状态机编排 ──
  const wfCard = mk('div', null, 'st-wb-subcard st-focus-stack');
  wfCard.setAttribute('data-testid', 'release-skill-workflow-card');
  wfCard.append(mk('strong', t('release.release_skill_public_release_reconcile_workflow_fail_closed')));
  const wfControls = mk('div', null, 'st-graph-controls');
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
  wfSel.addEventListener('change', () => { gw.workflowKind = wfSel.value; });

  const planInp = mk('input', null, 'st-input');
  planInp.type = 'text';
  planInp.setAttribute('data-testid', 'release-workflow-plan-digest-input');
  planInp.placeholder = t('release.approve_required_freeze_plandigest');
  planInp.value = gw.planDigest || '';
  planInp.addEventListener('input', () => { gw.planDigest = planInp.value; });

  const verInp = mk('input', null, 'st-input');
  verInp.type = 'text';
  verInp.setAttribute('data-testid', 'release-workflow-confirm-version-input');
  verInp.placeholder = t('release.publish_required_version_confirmversion');
  verInp.value = gw.confirmVersion || '';
  verInp.addEventListener('input', () => { gw.confirmVersion = verInp.value; });

  const otpInp = mk('input', null, 'st-input');
  otpInp.type = 'password';
  otpInp.setAttribute('autocomplete', 'one-time-code');
  otpInp.setAttribute('data-testid', 'release-workflow-otp-input');
  otpInp.placeholder = t('release.optional_npm_2fa_publish');
  otpInp.value = gw.otpCode || '';
  otpInp.addEventListener('input', () => { gw.otpCode = otpInp.value; });
  wfControls.append(wfSel, planInp, verInp, otpInp);
  wfCard.append(wfControls);

  const wfStepButtons = [];
  const syncWorkflowStepButtons = () => {
    for (const entry of wfStepButtons) {
      entry.btn.disabled = gw.busy || entry.locked || (entry.st.hitl && !gw.workflowHitl);
    }
  };
  const wHitlLbl = mk('label', null, 'st-wb-check-label');
  const wHitlChk = mk('input');
  wHitlChk.type = 'checkbox';
  wHitlChk.setAttribute('data-testid', 'release-workflow-hitl');
  wHitlChk.checked = Boolean(gw.workflowHitl);
  wHitlChk.addEventListener('change', () => { gw.workflowHitl = wHitlChk.checked; syncWorkflowStepButtons(); });
  wHitlLbl.append(wHitlChk, mk('span', t('release.version_pre_gate_execute_release_skill_step')));
  wfCard.append(wHitlLbl);

  const runWfStep = async stepId => {
    gw.busy = true;
    remountReleaseIfActive?.();
    try {
      const res = await apiPost('/api/studio/release/workflow', {
        repo: curRepoId,
        step: stepId,
        workflow: gw.workflowKind || 'default',
        ...(stepId === 'approve' && String(gw.planDigest || '').trim() ? { planDigest: String(gw.planDigest).trim() } : {}),
        ...(stepId === 'publish' && String(gw.confirmVersion || '').trim() ? { confirmVersion: String(gw.confirmVersion).trim() } : {}),
        ...(stepId === 'publish' && String(gw.otpCode || '').trim() ? { otpCode: String(gw.otpCode).trim() } : {}),
        hitlConfirmed: stepId === 'status' ? false : true,
      });
      gw.otpCode = '';
      gw.lastWorkflowRes = res;
      onToast?.(
        res.partial || res.isPartial
          ? t('release.remote_release_places_partial_success_safe_interrupt_execute_reconcile_restore_reconcile')
          : (res.ok ? t('release.release_skill_stepid_execute_done', { step_id: stepId }) : t('release.release_skill_stepid_failed_exit_code_res_exitcode', { step_id: stepId, exit_code: res.exitCode })),
        { tone: res.ok && !(res.partial || res.isPartial) ? 'emerald' : 'warn' },
      );
    } catch (err) {
      gw.lastWorkflowRes = { ok: false, step: stepId, stderr: resolveServerMessage(err, 'release.failed') };
      onToast?.(resolveServerMessage(err, '') || t('release.release_skill_stepid_execute_failed', { step_id: stepId }), { tone: 'warn' });
    } finally {
      gw.busy = false;
      remountReleaseIfActive?.();
    }
  };

  const stepBar = mk('div', null, 'st-graph-controls');
  for (const st of RELEASE_STEPS) {
    const isStepGateLocked = GATED_RELEASE_STEPS.has(st.id)
      ? wfBlocked
      : (st.id === 'reconcile' ? reviewBlocked : false);
    const btn = testBtn(
      st.label,
      `release-workflow-step-${st.id}`,
      'st-btn st-btn-xs',
      () => void runWfStep(st.id),
      gw.busy || isStepGateLocked || (st.hitl && !gw.workflowHitl),
    );
    if (isStepGateLocked) {
      btn.title = st.id === 'reconcile' ? reviewLockTip : wfLockTip;
    }
    wfStepButtons.push({ btn, st, locked: isStepGateLocked });
    stepBar.append(btn);
  }
  wfCard.append(stepBar);

  if (gw.lastWorkflowRes) {
    if (gw.lastWorkflowRes.partial || gw.lastWorkflowRes.isPartial) {
      const partBanner = mk('div', null, 'st-notice-banner is-warn st-graph-controls');
      partBanner.setAttribute('data-testid', 'release-workflow-partial-banner');
      partBanner.append(
        mk('span', t('release.remote_release_places_partial_success_status_fail_closed_forbid_retry_publish_immediate_execute_reconcile')),
        testBtn(t('release.immediate_execute_reconcile_restore_reconcile'), 'release-workflow-reconcile-cta', 'st-btn st-btn-emerald st-btn-xs', () => void runWfStep('reconcile'), gw.busy),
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
