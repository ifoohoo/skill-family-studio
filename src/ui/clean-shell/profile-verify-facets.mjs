// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 方案 D 阶段 ④ 核收切面渲染器（Profile Pack 门禁清单 + 远端测试收据内联导入卡，零服务端导入，严禁使用 U+00B7）

import { renderRemoteFailedCasesDetails } from './tests-mod-bugfix.mjs';

function toneForGateStatus(status) {
  if (status === 'completed') return 'emerald';
  if (status === 'verified_indirect') return 'indigo';
  if (status === 'rework') return 'rose';
  return 'zinc';
}

function labelForGateStatus(status) {
  if (status === 'completed') return '已通过';
  if (status === 'verified_indirect') return '远端实测通过（提交一致，间接证据）';
  if (status === 'rework') return '需修复';
  if (status === 'declared_external') return '待外部核验';
  return '待完成';
}

function appendPocRoleGuideCard({ mk, card, profileContext, isReadOnlyConsumer }) {
  if (profileContext?.hasSkillFamilyPack !== false || isReadOnlyConsumer) return;
  const fold = mk('details', null, 'st-page-diagnostics-fold');
  fold.setAttribute('data-testid', 'profile-poc-role-guide-fold');
  fold.append(mk('summary', '非技能族工程 POC 实证与协作分工参考（只读说明）'));
  const body = mk('div', null, 'st-page-diagnostics-body');
  body.append(
    mk('div', '① 方案冻结前如需单变量验证，建议在仓外临时沙箱或远端工作站开展隔离 POC，勿绕过阶段②审阅门禁直接改主仓源码。', 'st-muted-xs'),
    mk('div', '② 协作分工：人类把关需求范围、逐篇方案签收、视觉终审与交付放行；执行宿主按已冻结规格实现并运行测试；异构独立宿主执行零上下文冷读复核。', 'st-muted-xs'),
  );
  fold.append(body);
  card.append(fold);
}

export function renderProfileExitGatesCard({
  mk,
  badge,
  testBtn,
  profileContext,
  profileExitGates,
  onOpenExecutionDrawer,
  onOpenTab,
  isReadOnlyConsumer = false,
}) {
  const card = mk('section', null, 'st-card st-wb-panel-card');
  card.setAttribute('data-testid', 'profile-exit-gates-card');
  const head = mk('div', null, 'st-focus-card-head');
  const specsLabel = (profileContext?.declaredSpecs || []).join(' + ') || '当前领域画像';
  const allOk = Boolean(profileExitGates?.allBlockingPassed);
  head.append(
    mk('strong', `领域画像核收门禁清单（${specsLabel}）`),
    badge(
      allOk
        ? (profileExitGates?.hasIndirectEvidence ? '阻断门禁已达标（含远端间接证据）' : '全部阻断门禁已达标')
        : '存在待补齐门禁',
      allOk ? 'emerald' : 'amber',
      { withDot: true },
    ),
  );
  card.append(head);

  const gates = Array.isArray(profileExitGates?.gates) ? profileExitGates.gates : [];
  if (gates.length === 0) {
    card.append(mk('div', '当前画像未声明额外阻断门禁，或正在同步配置状态。', 'st-muted-xs'));
    appendPocRoleGuideCard({ mk, card, profileContext, isReadOnlyConsumer });
    return card;
  }

  const list = mk('div', null, 'real-repo-case-list');
  for (const g of gates) {
    const row = mk('div', null, 'list-row');
    row.setAttribute('data-testid', `profile-gate-row-${g.id}`);
    const left = mk('div', null, 'st-focus-stack');
    const titleRow = mk('div', null, 'st-focus-title-row');
    titleRow.append(
      mk('strong', `${g.blocking === false ? '[建议] ' : ''}${g.title}`, 'st-primary-title'),
      badge(g.source === 'studio-core' ? '通用核' : '画像声明', g.source === 'studio-core' ? 'indigo' : 'zinc'),
      ...(g.stackApplicable === false ? [badge('非本仓技术栈执行器', 'zinc')] : []),
    );
    left.append(titleRow);
    const subParts = [];
    if (g.reason) subParts.push(g.reason);
    if (g.applicableNote) subParts.push(g.applicableNote);
    if (subParts.length > 0) {
      left.append(mk('div', subParts.join(' | '), 'st-muted-xs'));
    }

    const right = mk('div', null, 'st-focus-title-row st-case-row-right');
    right.append(badge(labelForGateStatus(g.status), toneForGateStatus(g.status), { withDot: true }));
    if (g.actionId && typeof onOpenExecutionDrawer === 'function') {
      right.append(
        testBtn('打开校验抽屉', `profile-gate-action-${g.id}`, 'st-btn st-btn-xs', () => {
          onOpenExecutionDrawer({ actionId: g.actionId });
        }),
      );
    } else if (g.id === 'studio-core-review' && g.status !== 'completed' && typeof onOpenTab === 'function') {
      right.append(
        testBtn('前往逐篇审阅', 'profile-gate-goto-review-btn', 'st-btn st-btn-xs', () => {
          onOpenTab('requirements');
        }),
      );
    }
    row.append(left, right);
    list.append(row);
  }
  card.append(list);
  appendPocRoleGuideCard({ mk, card, profileContext, isReadOnlyConsumer });
  return card;
}

export function renderProfileConfigInvalidCard({ mk, badge, testBtn, profileContext, onOpenExecutionDrawer }) {
  const card = mk('section', null, 'st-card st-wb-panel-card');
  card.setAttribute('data-testid', 'profile-config-invalid-card');
  const head = mk('div', null, 'st-focus-card-head');
  head.append(
    mk('strong', '项目画像配置存在校验错误'),
    badge('需先修复配置', 'rose', { withDot: true }),
  );
  card.append(head);
  const errs = Array.isArray(profileContext?.configErrors) ? profileContext.configErrors : [];
  if (errs.length === 0) {
    card.append(mk('div', 'artifact-graph.config.yaml 中的 profilePacks 校验未通过，请修复后重试。', 'st-muted-xs'));
  } else {
    for (const e of errs.slice(0, 6)) {
      card.append(mk('div', `[${e.code}] ${e.path}: ${e.message}`, 'st-muted-xs'));
    }
  }
  if (typeof onOpenExecutionDrawer === 'function') {
    const acts = mk('div', null, 'st-graph-controls');
    acts.append(
      testBtn('运行图谱配置校验', 'profile-invalid-run-validate-btn', 'st-btn st-btn-xs', () => {
        onOpenExecutionDrawer({ actionId: 'artifact_validate' });
      }),
    );
    card.append(acts);
  }
  return card;
}

export function renderRemoteReceiptImportCard({
  mk,
  badge,
  testBtn,
  tsState,
  statusPayload,
  curRepoId,
  curRepoName = '',
  writable,
  reviewGateBlocked = false,
  reviewGateCount = 0,
  canDispatch = false,
  apiPost,
  onToast,
  onRefreshRepo,
  onOpenAnchorSession = null,
  fetchTestsStatus,
  remountTestsIfActive,
}) {
  const remoteSummary = statusPayload?.remoteReceipt || null;
  const card = mk('section', null, 'st-card st-wb-panel-card');
  card.setAttribute('data-testid', 'tests-remote-receipt-card');

  const head = mk('div', null, 'st-focus-card-head');
  const headLeft = mk('div', null, 'st-graph-controls');
  const isRemotePassed = remoteSummary && remoteSummary.status === 'passed' && Number(remoteSummary.failed || 0) === 0;
  const isRemoteFailed = remoteSummary && (remoteSummary.status === 'failed' || Number(remoteSummary.failed || 0) > 0);
  const isStagedIndirectPass = Boolean(reviewGateBlocked && remoteSummary?.verifiedIndirect);
  const remoteBadgeLabel = isStagedIndirectPass
    ? '已暂存远端通过收据（待阶段 ② 方案审阅签收后正式生效）'
    : (remoteSummary?.verifiedIndirect
      ? '远端实测通过（提交一致，间接证据）'
      : (isRemoteFailed
        ? '远端实测存在失败项'
        : (isRemotePassed
          ? (remoteSummary.coverageScope === 'partial'
            ? '已导入远端局部通过收据（仅供参考，待全量核验）'
            : '已导入远端通过摘要（待对齐干净提交）')
          : '待导入远端收据')));
  const remoteBadgeTone = isStagedIndirectPass
    ? 'amber'
    : (remoteSummary?.verifiedIndirect
      ? 'indigo'
      : (isRemoteFailed ? 'rose' : (remoteSummary ? 'amber' : 'zinc')));
  headLeft.append(
    mk('strong', '远端环境测试与收据核验（本机不直接运行非 Node 脚本）'),
    badge(remoteBadgeLabel, remoteBadgeTone, { withDot: true }),
  );
  const importLocked = !writable;
  const importLockTip = '当前处于只读浏览模式，无法导入远端测试收据';
  const toggleBtn = testBtn(
    tsState.remoteImportOpen ? '收起导入面板' : '导入远端测试收据',
    'tests-toggle-remote-import-btn',
    'st-btn st-btn-xs',
    () => {
      tsState.remoteImportOpen = !tsState.remoteImportOpen;
      tsState.remoteImportError = null;
      remountTestsIfActive();
    },
    importLocked,
  );
  toggleBtn.title = !importLocked
    ? '展开或收起远端测试收据导入面板'
    : importLockTip;
  head.append(headLeft, toggleBtn);
  card.append(head);

  const recommendedCmd = statusPayload?.remoteRecommendedCommand
    || 'pytest -o junit_family=xunit1 --junitxml=remote-junit.xml';
  const cmdRow = mk('div', null, 'st-focus-card-head');
  const cmdText = mk('span', `远端推荐命令：${recommendedCmd}`, 'st-muted-xs st-tabular');
  cmdText.setAttribute('data-testid', 'tests-remote-recommended-cmd');
  const copyBtn = testBtn('复制远端命令', 'tests-copy-remote-cmd-btn', 'st-btn st-btn-xs', () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(recommendedCmd);
      }
      onToast?.('已复制远端测试执行命令（含 junit_family=xunit1）', { tone: 'emerald' });
    } catch {
      onToast?.('请手动复制上方远端命令', { tone: 'zinc' });
    }
  });
  cmdRow.append(cmdText, copyBtn);
  card.append(cmdRow);

  if (remoteSummary) {
    const matchedCnt = Number(remoteSummary.matchedPythonCount ?? 0);
    const totalPyCnt = Number(remoteSummary.discoveredPythonCount ?? 0);
    const shaStateTxt = remoteSummary.commitMatchesHead ? '与本机提交一致' : '与本机提交不一致';
    const treeStateTxt = remoteSummary.trackedTreeClean ? '工作树干净' : '存在未提交改动';
    const metaParts = [
      `来源主机：${remoteSummary.originHost || '未填'}`,
      `提交核对：${shaStateTxt}`,
      `本机态：${treeStateTxt}`,
      `用例：通过 ${remoteSummary.passed ?? 0} / 失败 ${remoteSummary.failed ?? 0} / 跳过 ${remoteSummary.skipped ?? 0}`,
      ...(totalPyCnt > 0 ? [`脚本覆盖：${matchedCnt}/${totalPyCnt}`] : []),
    ];
    card.append(mk('div', metaParts.join(' | '), 'st-muted-xs st-tabular'));
    if (remoteSummary.staleReason) {
      const reasonTone = (isRemoteFailed || !remoteSummary.commitMatchesHead || remoteSummary.coverageScope === 'none')
        ? 'is-danger'
        : 'is-info';
      card.append(mk('div', `核验说明：${remoteSummary.staleReason}`, `st-notice-banner ${reasonTone}`));
    }
    const matchedFiles = Array.isArray(remoteSummary.matchedFiles) ? remoteSummary.matchedFiles : [];
    const missingFiles = Array.isArray(remoteSummary.missingFiles) ? remoteSummary.missingFiles : [];
    const hasCoverageDetails = totalPyCnt > 0 && (matchedFiles.length > 0 || missingFiles.length > 0) && !remoteSummary.coversAllPythonFiles;
    const hasShaDiag = Boolean(remoteSummary.commitSha || remoteSummary.localHeadSha);
    if (hasCoverageDetails || hasShaDiag) {
      const covDet = mk('details', null, 'st-page-diagnostics-fold');
      covDet.setAttribute('data-testid', 'remote-receipt-coverage-details');
      covDet.setAttribute('data-preserve-key', 'remote-receipt-coverage-details');
      const detTitle = totalPyCnt > 0
        ? `查看远端收据核验与覆盖明细（已命中 ${matchedCnt}/${totalPyCnt} 个 Python 脚本）`
        : '查看远端收据提交核验明细';
      covDet.append(mk('summary', detTitle));
      const covBody = mk('div', null, 'st-page-diagnostics-body');
      if (hasShaDiag) {
        const repShort = remoteSummary.commitSha ? String(remoteSummary.commitSha).slice(0, 12) : '未填';
        const headShort = remoteSummary.localHeadSha ? String(remoteSummary.localHeadSha).slice(0, 12) : '无';
        covBody.append(mk('div', `远端自报提交：${repShort} | 本机当前提交：${headShort}（${shaStateTxt}）`, 'st-muted-xs st-tabular'));
      }
      if (matchedFiles.length > 0) {
        covBody.append(mk('div', `已覆盖脚本（${matchedCnt} 个）：${matchedFiles.join('，')}${matchedCnt > matchedFiles.length ? ' 等' : ''}`, 'st-muted-xs st-tabular'));
      }
      if (missingFiles.length > 0) {
        covBody.append(mk('div', `待补全脚本（${totalPyCnt - matchedCnt} 个）：${missingFiles.join('，')}${totalPyCnt - matchedCnt > missingFiles.length ? ' 等' : ''}`, 'st-muted-xs st-tabular'));
      }
      covDet.append(covBody);
      card.append(covDet);
    }
    const failedDetailsEl = renderRemoteFailedCasesDetails({
      mk,
      badge,
      testBtn,
      remoteSummary,
      curRepoId,
      curRepoName: curRepoName || curRepoId,
      canDispatch: Boolean(writable && canDispatch),
      onOpenAnchorSession,
    });
    if (failedDetailsEl) card.append(failedDetailsEl);
  }

  if (tsState.remoteImportOpen && !importLocked) {
    const formBox = mk('div', null, 'st-wb-subcard st-focus-stack');
    formBox.setAttribute('data-testid', 'tests-remote-import-form');

    const localGit = statusPayload?.remoteGitState || null;
    if (localGit?.isGitRepo) {
      const hintTxt = localGit.trackedTreeClean
        ? '本机已跟踪工作树干净；请如实填写远端工作站实际执行的 Commit SHA（将由服务端与本机提交独立核对）。'
        : '本机工作树存在未提交改动；请如实填写远端执行时的 Commit SHA（局部 TDD 仅供参考，正式交付需提交并保持干净工作树）。';
      formBox.append(mk('div', hintTxt, 'st-muted-xs'));
    }

    const rowMeta = mk('div', null, 'grid-2');
    const hostLbl = mk('label', null, 'st-field');
    hostLbl.append(mk('span', '远端执行主机（可选）', 'st-field-label'));
    const hostInp = mk('input', null, 'st-input');
    hostInp.value = tsState.remoteImportHost || '';
    hostInp.placeholder = '例如：remote-ci-host';
    hostInp.setAttribute('data-testid', 'remote-import-host-input');
    hostInp.addEventListener('input', () => { tsState.remoteImportHost = hostInp.value; });
    hostLbl.append(hostInp);

    const shaLbl = mk('label', null, 'st-field');
    shaLbl.append(mk('span', '远端执行时的 Git Commit SHA（导入者自报）', 'st-field-label'));
    const shaInp = mk('input', null, 'st-input');
    shaInp.value = tsState.remoteImportCommitSha || '';
    shaInp.placeholder = '输入 40 位或短 SHA 以与本机 HEAD 比对';
    shaInp.setAttribute('data-testid', 'remote-import-sha-input');
    shaInp.addEventListener('input', () => { tsState.remoteImportCommitSha = shaInp.value; });
    shaLbl.append(shaInp);
    rowMeta.append(hostLbl, shaLbl);

    const fmtLbl = mk('label', null, 'st-field');
    fmtLbl.append(mk('span', '收据格式', 'st-field-label'));
    const fmtSel = mk('select', null, 'st-select');
    fmtSel.setAttribute('data-testid', 'remote-import-format-select');
    for (const [val, txt] of [
      ['junit_xml', 'JUnit XML（pytest -o junit_family=xunit1 --junitxml）'],
      ['sft_json', 'SFT 收据 JSON（sft-runs.json 格式）'],
    ]) {
      const opt = mk('option', txt);
      opt.value = val;
      if ((tsState.remoteImportFormat || 'junit_xml') === val) opt.selected = true;
      fmtSel.append(opt);
    }
    fmtSel.addEventListener('change', () => { tsState.remoteImportFormat = fmtSel.value; });
    fmtLbl.append(fmtSel);

    const rawLbl = mk('label', null, 'st-field');
    rawLbl.append(mk('span', '粘贴远端收据内容（纯文本解析，不写入 Git 仓）', 'st-field-label'));
    const fileLbl = mk('label', null, 'st-field');
    fileLbl.append(mk('span', '选择本地收据文件（JUnit XML / JSON，≤ 2MB）', 'st-field-label'));
    const fileInp = mk('input', null, 'st-input');
    fileInp.type = 'file';
    fileInp.accept = '.xml,.json,application/xml,text/xml,application/json';
    fileInp.setAttribute('type', 'file');
    fileInp.setAttribute('accept', '.xml,.json,application/xml,text/xml,application/json');
    fileInp.setAttribute('data-testid', 'remote-import-file-input');
    fileInp.addEventListener('change', async () => {
      const picked = fileInp.files?.[0] || fileInp.files?.item?.(0) || null;
      if (!picked) return;
      if (Number(picked.size || 0) > 2 * 1024 * 1024) {
        tsState.remoteImportError = '所选文件超过 2MB 上限，请压缩或拆分后再导入。';
        remountTestsIfActive();
        return;
      }
      let content = '';
      try {
        if (typeof picked.text === 'function') content = await picked.text();
        else if (typeof FileReader !== 'undefined') {
          content = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result ?? ''));
            reader.onerror = () => reject(reader.error || new Error('read failed'));
            reader.readAsText(picked);
          });
        }
      } catch {
        tsState.remoteImportError = '读取所选文件失败，请确认文件可读后重试。';
        remountTestsIfActive();
        return;
      }
      const nextText = String(content ?? '');
      const lowerName = String(picked.name || '').toLowerCase();
      const trimmedHead = nextText.trimStart();
      tsState.remoteImportPayload = nextText;
      tsState.remoteImportError = null;
      if (lowerName.endsWith('.json') || trimmedHead.startsWith('{')) {
        tsState.remoteImportFormat = 'sft_json';
      } else if (lowerName.endsWith('.xml') || trimmedHead.startsWith('<')) {
        tsState.remoteImportFormat = 'junit_xml';
      }
      remountTestsIfActive();
    });
    fileLbl.append(fileInp);
    const rawTa = mk('textarea', null, 'st-textarea');
    rawTa.rows = 4;
    rawTa.value = tsState.remoteImportPayload || '';
    rawTa.placeholder = '粘贴或导入记录后自动识别格式…';
    rawTa.setAttribute('data-testid', 'remote-import-payload-input');
    rawTa.addEventListener('input', () => { tsState.remoteImportPayload = rawTa.value; });
    rawLbl.append(rawTa);

    if (tsState.remoteImportError) {
      formBox.append(mk('div', tsState.remoteImportError, 'st-notice-banner is-warn'));
    }

    const submitRow = mk('div', null, 'st-graph-controls');
    submitRow.append(
      testBtn(
        tsState.remoteImportBusy ? '核验导入中…' : '核验并保存远端收据',
        'remote-import-submit-btn',
        'st-btn st-btn-emerald',
        async () => {
          if (!String(tsState.remoteImportPayload || '').trim()) {
            tsState.remoteImportError = '请先粘贴远端测试收据内容。';
            remountTestsIfActive();
            return;
          }
          if (typeof apiPost !== 'function') return;
          tsState.remoteImportBusy = true;
          tsState.remoteImportError = null;
          remountTestsIfActive();
          try {
            await apiPost('/api/studio/tests/import-receipt', {
              repo: curRepoId,
              format: tsState.remoteImportFormat || 'junit_xml',
              originHost: tsState.remoteImportHost || '',
              commitSha: tsState.remoteImportCommitSha || '',
              command: recommendedCmd,
              content: tsState.remoteImportPayload,
            });
            tsState.remoteImportOpen = false;
            tsState.remoteImportPayload = '';
            onToast?.('已保存远端测试收据（独立隔离存储，不影响本机签名链）', { tone: 'emerald' });
            fetchTestsStatus?.(true);
            await onRefreshRepo?.();
          } catch (err) {
            tsState.remoteImportError = err?.message || '远端收据导入失败';
          } finally {
            tsState.remoteImportBusy = false;
            remountTestsIfActive();
          }
        },
        importLocked || Boolean(tsState.remoteImportBusy),
      ),
    );

    formBox.append(rowMeta, fmtLbl, fileLbl, rawLbl, submitRow);
    card.append(formBox);
  }
  return card;
}

export function renderRemoteOnlyExecToolbar({
  mk,
  testBtn,
  testFilesCount,
  isRunning = false,
  writable = true,
  reviewGateBlocked = false,
  reviewGateCount = 0,
  onJumpToRemoteImport,
}) {
  const execBar = mk('div', null, 'st-card st-tests-exec-toolbar is-remote-only');
  execBar.setAttribute('data-testid', 'tests-action-toolbar');
  execBar.setAttribute('data-execution-mode', 'remote-only');
  const execBarLeft = mk('div', null, 'st-focus-title-row');
  execBarLeft.append(
    mk('strong', '远端测试模式（当前仓库未检测到本机可执行脚本）'),
    mk('span', `已扫描 ${testFilesCount} 个远端执行栈脚本（本机已禁用直接拉起，请导入远端收据）`, 'st-muted-xs'),
  );
  const execBarBtns = mk('div', null, 'st-graph-controls');
  const remoteReason = '当前仓库仅发现需在远端或隔离环境运行的测试脚本，本机已禁用直接拉起';
  for (const [lbl, tid] of [
    ['最小样例试跑', 'tests-run-sample-trial-btn'],
    ['运行冒烟集', 'tests-run-smoke-btn'],
    ['运行全量测试', 'tests-run-full-btn'],
  ]) {
    const disBtn = testBtn(lbl, tid, 'st-btn st-btn-xs', () => {}, true);
    disBtn.title = remoteReason;
    execBarBtns.append(disBtn);
  }
  const jumpLocked = isRunning || !writable;
  const importJumpBtn = testBtn(
    '前往导入远端测试收据',
    'tests-jump-remote-import-btn',
    'st-btn st-btn-xs st-btn-install-cta',
    () => onJumpToRemoteImport?.(),
    jumpLocked,
  );
  importJumpBtn.title = !jumpLocked
    ? (reviewGateBlocked
      ? '展开并定位到下方远端测试收据导入面板（导入后待阶段 ② 方案审阅签收后正式生效）'
      : '展开并定位到下方远端测试收据导入面板')
    : '当前处于只读浏览模式，无法导入远端测试收据';
  execBarBtns.append(importJumpBtn);
  execBar.append(execBarLeft, execBarBtns);

  const roleGuide = mk(
    'div',
    '执行边界说明：当前仅扫描到 Python 等非本机 Node 执行脚本，本机「冒烟 / 全量 / 最小样例 / 单脚本试跑」均已禁用；请在远端环境运行测试后，在下方「远端环境测试与收据核验」导入收据。',
    'st-tests-role-guide',
  );
  roleGuide.setAttribute('data-testid', 'tests-action-role-guide');
  return { execBar, roleGuide };
}
