// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// Stage 5 受控 Git 交付（分支/选择性提交/安全推送 + 钩子报错回流修复）与 release-skill 公开发布编排折叠面板。

import { createDom } from './shared-dom.mjs';
import { extractErrorCodeAndStatus } from './state-and-tree.mjs';

const RELEASE_STEPS = [
  { id: 'status', label: '检查接入状态 (status)', hitl: false },
  { id: 'setup', label: '首次接入提案 (setup)', hitl: true },
  { id: 'prepare', label: '准备发布计划 (prepare)', hitl: true },
  { id: 'approve', label: '批准发布计划 (approve)', hitl: true },
  { id: 'publish', label: '执行远端发布 (publish)', hitl: true },
  { id: 'reconcile', label: '部分成功对账恢复 (reconcile)', hitl: true },
  { id: 'verify', label: '发布后隔离终验 (verify)', hitl: true },
  { id: 'finish', label: '收尾与宿主更新 (finish)', hitl: true },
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
  const reviewLockTip = `本轮尚有 ${reviewPendingCnt || '待审'} 项方案未完成审阅签收，请先前往阶段②审阅并完成签收后再提交或推送`;
  const wfBlocked = Boolean(releaseBlocked || reviewBlocked);
  const wfLockTip = reviewBlocked
    ? reviewLockTip
    : `发布前置门禁尚未全部达标：${releaseBlockedReasons?.[0] || '请补齐上方发布准出检查项'}`;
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
      onToast?.('刷新 Git 状态失败', { tone: 'warn' });
    }
    remountReleaseIfActive?.();
  };

  const fold = mk('details', null, 'st-card st-page-diagnostics-fold');
  fold.setAttribute('data-testid', 'release-git-and-workflow-fold');
  fold.setAttribute('data-preserve-key', 'release-git-and-workflow-fold');
  fold.append(mk('summary', '受控 Git 交付（分支 / 提交 / 推送）与 release-skill 公开发布编排'));
  fold.addEventListener('toggle', () => {
    if (fold.open && !gw.summary && !gw._loadingInit) {
      gw._loadingInit = true;
      void refreshGitState().finally(() => { gw._loadingInit = false; });
    }
  });

  const body = mk('div', null, 'st-page-diagnostics-body st-focus-stack');

  // ── 区块 A：受控 Git 操作 ──
  const gitCard = mk('div', null, 'st-wb-subcard st-focus-stack');
  gitCard.setAttribute('data-testid', 'release-controlled-git-card');
  const gitHead = mk('div', null, 'st-focus-card-head');
  const headPills = mk('div', null, 'st-graph-controls');
  if (gw.summary?.hasGit) {
    headPills.append(
      badge(`分支：${gw.summary.branch || 'HEAD'}`, 'indigo'),
      badge(gw.summary.dirtyCount > 0 ? `未提交 ${gw.summary.dirtyCount} 项` : '工作区干净', gw.summary.dirtyCount > 0 ? 'amber' : 'emerald'),
    );
  }
  headPills.append(testBtn('刷新 Git 状态', 'release-git-refresh-btn', 'st-btn st-btn-xs', () => void refreshGitState(), gw.busy));
  gitHead.append(mk('strong', '受控本地 Git 交付（强约束白名单，严禁强推）'), headPills);
  gitCard.append(gitHead);

  if (gw.summary && !gw.summary.hasGit) {
    gitCard.append(mk('div', '当前仓库尚未初始化 Git 版本库，暂不可执行分支/提交/推送操作。', 'st-muted-xs'));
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
      const o = mk('option', `${bName}${isCur ? '（当前）' : ''}`);
      o.value = bName;
      if (isCur) o.selected = true;
      brSel.append(o);
    }
    const checkoutBtn = testBtn('切换分支', 'release-git-checkout-btn', 'st-btn st-btn-xs', async () => {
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
        onToast?.(`已切换至分支 ${brSel.value}`, { tone: 'emerald' });
        await refreshGitState();
      } catch (err) {
        onToast?.(err?.message || '切换分支失败', { tone: 'warn' });
      } finally {
        gw.busy = false;
        remountReleaseIfActive?.();
      }
    }, gw.busy || brList.length === 0);

    const newBrInp = mk('input', null, 'st-input');
    newBrInp.type = 'text';
    newBrInp.setAttribute('data-testid', 'release-git-new-branch-input');
    newBrInp.placeholder = '新分支名（如 feat/xxx）';
    newBrInp.value = gw.newBranchName || '';
    newBrInp.addEventListener('input', () => { gw.newBranchName = newBrInp.value; });
    const createBrBtn = testBtn('新建并切换', 'release-git-create-branch-btn', 'st-btn st-btn-xs', async () => {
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
        onToast?.(`已新建并切换至分支 ${name}`, { tone: 'emerald' });
        await refreshGitState();
      } catch (err) {
        onToast?.(err?.message || '新建分支失败', { tone: 'warn' });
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
      for (const cf of changedFiles.slice(0, 40)) {
        const fRow = mk('div', null, 'st-graph-controls');
        const lbl = mk('label', null, 'st-wb-check-label');
        const cb = mk('input');
        cb.type = 'checkbox';
        cb.checked = Boolean(gw.selectedFiles[cf.path]);
        cb.addEventListener('change', () => {
          gw.selectedFiles[cf.path] = cb.checked;
        });
        lbl.append(cb, mk('span', `[${cf.status}] ${cf.path}`, 'st-muted-xs st-tabular'));
        const prevBtn = testBtn('看 Diff', `release-git-diff-${cf.path}`, 'st-btn st-btn-xs', async () => {
          try {
            const diffQs = repoQs
              ? `${repoQs}&path=${encodeURIComponent(cf.path)}`
              : `?path=${encodeURIComponent(cf.path)}`;
            const dRes = await apiJson(`/api/studio/delivery/git-diff-preview${diffQs}`);
            gw.diffPreviewByPath[cf.path] = dRes?.diffText || '（无文本差异或已截断）';
            remountReleaseIfActive?.();
          } catch {
            onToast?.('加载文件差异预览失败', { tone: 'warn' });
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
    msgInp.placeholder = '输入本次 Git 提交说明（例：feat(studio): 完成全生命周期自举闭环）';
    msgInp.value = gw.commitMessage || '';
    msgInp.addEventListener('input', () => { gw.commitMessage = msgInp.value; });

    const cHitlLbl = mk('label', null, 'st-wb-check-label');
    const cHitlChk = mk('input');
    cHitlChk.type = 'checkbox';
    cHitlChk.setAttribute('data-testid', 'release-git-commit-hitl');
    cHitlChk.checked = Boolean(gw.commitHitl);
    cHitlChk.addEventListener('change', () => { gw.commitHitl = cHitlChk.checked; remountReleaseIfActive?.(); });
    cHitlLbl.append(cHitlChk, mk('span', '我已核对上方选中文件与 Diff，确认执行本地受控 git commit（已启用敏感内容拦截）'));

    const commitBtn = testBtn('提交选中改动', 'release-git-commit-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
      const filesToCommit = Object.entries(gw.selectedFiles).filter(([, v]) => v).map(([k]) => k);
      if (filesToCommit.length === 0) {
        onToast?.('请先勾选至少一个待提交文件', { tone: 'warn' });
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
        onToast?.(`本地提交成功（${res.commitSha || 'HEAD'}）`, { tone: 'emerald' });
        await refreshGitState();
      } catch (err) {
        const { code } = extractErrorCodeAndStatus(err);
        gw.lastCommitError = {
          code,
          message: err?.message || '提交失败',
          hookOutput: err?.payload?.hookOutput || err?.message || '',
        };
        onToast?.(gw.lastCommitError.message, { tone: 'warn' });
      } finally {
        gw.busy = false;
        remountReleaseIfActive?.();
      }
    }, gw.busy || reviewBlocked || !gw.commitHitl || !String(gw.commitMessage || '').trim());
    if (reviewBlocked) commitBtn.title = reviewLockTip;

    const commitRow = mk('div', null, 'st-graph-controls');
    commitRow.append(cHitlLbl, commitBtn);
    gitCard.append(msgInp, commitRow);

    if (gw.lastCommitError) {
      const errBox = mk('div', null, 'st-notice-banner is-warn st-focus-stack');
      errBox.setAttribute('data-testid', 'release-git-commit-error-banner');
      errBox.append(mk('div', gw.lastCommitError.message));
      if (gw.lastCommitError.code === 'GIT_COMMIT_HOOK_OR_FAILED' && typeof onOpenAnchorSession === 'function') {
        const fixHookBtn = testBtn('带钩子报错派智能体修复', 'release-git-hook-fix-btn', 'st-btn st-btn-xs', () => {
          onOpenAnchorSession({
            repoId: curRepoId,
            anchor: { kind: 'stage', uid: 'stage:release', title: `提交钩子修复：${curRepoName}` },
            dispatchTier: 'exec',
            toolProfile: 'code_and_test',
            role: 'build',
            title: `修复提交钩子报错：${curRepoName}`,
            prompt: `本次受控 git commit 触发了仓库前置校验钩子失败（已自动回滚暂存区），请根据下方钩子报错修复根因并跑通聚焦验证（严禁直接代为执行 git commit）：\n\n\`\`\`\n${String(gw.lastCommitError.hookOutput || '').slice(0, 1800)}\n\`\`\``,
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
    pHitlChk.addEventListener('change', () => { gw.pushHitl = pHitlChk.checked; remountReleaseIfActive?.(); });
    pHitlLbl.append(pHitlChk, mk('span', '确认推送当前分支至远端 origin（系统禁用 --force 强推）'));
    const pushBtn = testBtn('安全推送到远端', 'release-git-push-btn', 'st-btn st-btn-xs', async () => {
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
        onToast?.(`已成功推送分支 ${res.branch} 至 ${res.remote}`, { tone: 'emerald' });
        await refreshGitState();
      } catch (err) {
        onToast?.(err?.message || '推送远端失败', { tone: 'warn' });
      } finally {
        gw.busy = false;
        remountReleaseIfActive?.();
      }
    }, gw.busy || reviewBlocked || !gw.pushHitl);
    if (reviewBlocked) pushBtn.title = reviewLockTip;
    pushRow.append(pHitlLbl, pushBtn);
    gitCard.append(pushRow);
  }
  body.append(gitCard);

  // ── 区块 B：release-skill 公开发布状态机编排 ──
  const wfCard = mk('div', null, 'st-wb-subcard st-focus-stack');
  wfCard.setAttribute('data-testid', 'release-skill-workflow-card');
  wfCard.append(mk('strong', 'release-skill 公开发布与对账编排（fail-closed）'));
  const wfControls = mk('div', null, 'st-graph-controls');
  const wfSel = mk('select', null, 'st-select');
  wfSel.setAttribute('data-testid', 'release-workflow-kind-select');
  for (const [v, l] of [
    ['default', '全量发布 (default)'],
    ['docs', '仅文档变更 (docs)'],
    ['config', '仅配置变更 (config)'],
    ['marketplace', '仅市场索引 (marketplace)'],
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
  planInp.placeholder = 'approve 必填：冻结计划 planDigest';
  planInp.value = gw.planDigest || '';
  planInp.addEventListener('input', () => { gw.planDigest = planInp.value; });

  const verInp = mk('input', null, 'st-input');
  verInp.type = 'text';
  verInp.setAttribute('data-testid', 'release-workflow-confirm-version-input');
  verInp.placeholder = 'publish 必填：目标版本号 confirmVersion';
  verInp.value = gw.confirmVersion || '';
  verInp.addEventListener('input', () => { gw.confirmVersion = verInp.value; });

  const otpInp = mk('input', null, 'st-input');
  otpInp.type = 'password';
  otpInp.setAttribute('autocomplete', 'one-time-code');
  otpInp.setAttribute('data-testid', 'release-workflow-otp-input');
  otpInp.placeholder = '可选：npm 2FA 一次性动态码（仅 publish 内存透传）';
  otpInp.value = gw.otpCode || '';
  otpInp.addEventListener('input', () => { gw.otpCode = otpInp.value; });
  wfControls.append(wfSel, planInp, verInp, otpInp);
  wfCard.append(wfControls);

  const wHitlLbl = mk('label', null, 'st-wb-check-label');
  const wHitlChk = mk('input');
  wHitlChk.type = 'checkbox';
  wHitlChk.setAttribute('data-testid', 'release-workflow-hitl');
  wHitlChk.checked = Boolean(gw.workflowHitl);
  wHitlChk.addEventListener('change', () => { gw.workflowHitl = wHitlChk.checked; remountReleaseIfActive?.(); });
  wHitlLbl.append(wHitlChk, mk('span', '我已核实版本与前置门禁，授权执行下方 release-skill 写步骤'));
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
          ? '远端发布处于 PARTIAL 部分成功态，已安全中断，请点击「执行对账恢复 (reconcile)」'
          : (res.ok ? `release-skill ${stepId} 执行完成` : `release-skill ${stepId} 未通过（退出码 ${res.exitCode}）`),
        { tone: res.ok && !(res.partial || res.isPartial) ? 'emerald' : 'warn' },
      );
    } catch (err) {
      gw.lastWorkflowRes = { ok: false, step: stepId, stderr: err?.message || '调用失败' };
      onToast?.(err?.message || `release-skill ${stepId} 执行失败`, { tone: 'warn' });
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
    stepBar.append(btn);
  }
  wfCard.append(stepBar);

  if (gw.lastWorkflowRes) {
    if (gw.lastWorkflowRes.partial || gw.lastWorkflowRes.isPartial) {
      const partBanner = mk('div', null, 'st-notice-banner is-warn st-graph-controls');
      partBanner.setAttribute('data-testid', 'release-workflow-partial-banner');
      partBanner.append(
        mk('span', '检测到远端发布处于 PARTIAL 部分成功状态（fail-closed），禁止盲目重试 publish，请立即执行对账恢复：'),
        testBtn('立即执行对账恢复 (reconcile)', 'release-workflow-reconcile-cta', 'st-btn st-btn-emerald st-btn-xs', () => void runWfStep('reconcile'), gw.busy),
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
