// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 方案 D 阶段 ⑤ 交付切面渲染器（单一交付就绪检查单，兼容同事只读视角，零 .skillpack/盲测噪音，零受三真值保护发布写调用）

function toneForGateStatus(status) {
  if (status === 'completed') return 'emerald';
  if (status === 'verified_indirect') return 'indigo';
  if (status === 'rework') return 'rose';
  return 'zinc';
}

function labelForGateStatus(status) {
  if (status === 'completed') return '已通过';
  if (status === 'verified_indirect') return '远端实测通过（间接证据）';
  if (status === 'rework') return '需修复';
  if (status === 'declared_external') return '待外部核验';
  return '待完成';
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
  isReadOnlyConsumer = false,
  writable = true,
  onOpenTab,
  onOpenExecutionDrawer,
  onOpenAnchorSession = null,
}) {
  const roConsumer = Boolean(isReadOnlyConsumer);
  const card = mk('section', null, 'st-card st-wb-panel-card');
  card.setAttribute('data-testid', 'profile-delivery-checklist-card');

  const openReturnCount = Number(deliverySummary?.openReturnCount || 0);
  const allOk = Boolean(profileExitGates?.allBlockingPassed) && openReturnCount === 0;
  const hasIndirect = Boolean(profileExitGates?.hasIndirectEvidence);
  const specsText = (profileContext?.declaredSpecs || []).join(' + ') || '领域画像';

  const head = mk('div', null, 'st-focus-card-head');
  head.append(
    mk('h2', `交付就绪检查单（${curRepoName}）`, 'st-wb-h3'),
    badge(
      allOk
        ? (hasIndirect ? '可交付（含远端间接证据）' : '门禁已全过，可交付')
        : (openReturnCount > 0 ? `存在 ${openReturnCount} 项未处理返工` : '存在待补齐阻断门禁'),
      allOk ? 'indigo' : 'amber',
      { withDot: true },
    ),
  );
  card.append(
    head,
    mk(
      'p',
      roConsumer
        ? `当前为只读查阅视角。以下展示项目「${curRepoName}」按领域画像（${specsText}）派生的实时质量与交付就绪状态。`
        : `本项目采用领域画像（${specsText}）治理，Studio 负责制品图谱、人工审阅与门禁核收，不接管外部部署或 CI 运行时。全部阻断门禁达标后，可按本项目既定流程执行交付。`,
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
      mk('strong', `${g.blocking === false ? '[建议] ' : ''}${g.title}`, 'st-primary-title'),
      ...(g.reason ? [mk('div', g.reason, 'st-muted-xs')] : []),
    );
    const right = mk('div', null, 'st-focus-title-row st-case-row-right');
    right.append(badge(labelForGateStatus(g.status), toneForGateStatus(g.status), { withDot: true }));
    if (!roConsumer && writable && g.actionId && typeof onOpenExecutionDrawer === 'function') {
      right.append(
        testBtn('核验', `profile-deliver-action-${g.id}`, 'st-btn st-btn-xs', () => {
          onOpenExecutionDrawer({ actionId: g.actionId });
        }),
      );
    }
    row.append(left, right);
    list.append(row);
  }
  if (gates.length === 0) {
    list.append(mk('div', roConsumer ? '当前画像暂无已登记的门禁检查项。' : '当前画像尚未加载门禁清单，请刷新项目状态。', 'st-muted-xs'));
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
        badge(`分支：${deliverySummary.branch || 'HEAD'}`, 'indigo'),
        badge(
          deliverySummary.hasHeadCommit
            ? (deliverySummary.dirtyCount > 0 ? `未提交改动 ${deliverySummary.dirtyCount} 项` : '工作区干净')
            : '已初始化本地仓库（尚无首次提交）',
          deliverySummary.dirtyCount > 0 || !deliverySummary.hasHeadCommit ? 'amber' : 'emerald',
          { withDot: true },
        ),
      );
    } else {
      gitPills.append(badge('当前目录未初始化本地 Git 仓库', 'zinc'));
    }
    gitPills.append(
      badge(
        openReturnCount > 0 ? `未处理返工 ${openReturnCount} 项` : '无未处理返工',
        openReturnCount > 0 ? 'amber' : 'emerald',
      ),
    );
    gitHead.append(mk('strong', '本地交付状态概览'), gitPills);
    gitBox.append(gitHead);

    const changedFiles = Array.isArray(deliverySummary.changedFiles) ? deliverySummary.changedFiles : [];
    const recentCommits = Array.isArray(deliverySummary.recentCommits) ? deliverySummary.recentCommits : [];
    if (deliverySummary.hasGit && (changedFiles.length > 0 || recentCommits.length > 0)) {
      const details = mk('details', null, 'st-page-diagnostics-fold');
      details.setAttribute('data-testid', 'profile-deliver-git-files-details');
      details.append(
        mk(
          'summary',
          `查看本地改动文件（${changedFiles.length}${deliverySummary.changedFilesTruncated ? '+' : ''}）与近期提交（${recentCommits.length}）`,
          'st-muted-xs',
        ),
      );
      if (recentCommits.length > 0) {
        const cTitle = mk('div', '近期本地提交', 'st-muted-xs');
        details.append(cTitle);
        for (const cm of recentCommits) {
          details.append(mk('div', `${cm.sha} | ${cm.date} | ${cm.subject}`, 'st-muted-xs st-tabular'));
        }
      }
      if (changedFiles.length > 0) {
        const fTitle = mk('div', '当前未提交文件', 'st-muted-xs');
        details.append(fTitle);
        for (const cf of changedFiles) {
          details.append(mk('div', `[${cf.status}] ${cf.path}`, 'st-muted-xs st-tabular'));
        }
      }
      gitBox.append(details);
    }
    card.append(gitBox);
  }

  if (!isReadOnlyConsumer && typeof onOpenTab === 'function') {
    const foot = mk('div', null, 'st-graph-controls');
    foot.style.marginTop = '10px';
    foot.append(
      testBtn('返回 ④ 测试与验证 ›', 'profile-deliver-go-tests-btn', 'st-btn st-btn-xs', () => {
        onOpenTab('tests');
      }),
      testBtn('查看 ② 制品图谱与审阅', 'profile-deliver-go-graph-btn', 'st-btn st-btn-xs', () => {
        onOpenTab('graph');
      }),
    );

    if (writable && typeof onOpenAnchorSession === 'function') {
      const gateSummaryText = gates.map(g => `- ${g.title}：${labelForGateStatus(g.status)}`).join('\n');
      const genNotesBtn = testBtn('生成交付说明草案', 'profile-deliver-gen-notes-btn', 'st-btn st-btn-xs', () => {
        onOpenAnchorSession({
          repoId: curRepoId,
          anchor: { kind: 'stage', uid: 'stage:release', title: `交付说明：${curRepoName}` },
          dispatchTier: 'think',
          role: 'clarify',
          title: `交付说明草案：${curRepoName}`,
          prompt: [
            `请以只读方式梳理项目「${curRepoName}」（画像：${specsText}）的本轮交付内容，起草一份自然中文的交付说明 / 变更日志 / PR 描述草案。`,
            `当前门禁核收状态：\n${gateSummaryText || '暂无门禁条目'}`,
            deliverySummary?.hasGit
              ? `本地分支：${deliverySummary.branch || 'HEAD'}，未提交改动：${deliverySummary.dirtyCount ?? 0} 项，未处理返工：${openReturnCount} 项。`
              : '当前目录未启用 Git 仓库。',
            '请分点输出：1) 核心能力与变更摘要；2) 验证与门禁核收结论；3) 剩余风险与交付注意事项（不修改任何仓库文件）。',
          ].join('\n\n'),
          autoSend: true,
        });
      });
      genNotesBtn.setAttribute('data-dispatch', 'think');

      const preflightAgentBtn = testBtn('交付前本地收口检查', 'profile-deliver-preflight-agent-btn', 'st-btn st-btn-xs', () => {
        onOpenAnchorSession({
          repoId: curRepoId,
          anchor: { kind: 'stage', uid: 'stage:release', title: `交付前本地收口：${curRepoName}` },
          dispatchTier: 'exec',
          toolProfile: 'code_and_test',
          role: 'build',
          title: `交付前本地收口：${curRepoName}`,
          prompt: [
            `请对项目「${curRepoName}」执行交付前本地收口检查：`,
            '1. 核查当前本地改动范围、未跟踪文件与关键构建/测试状态；',
            '2. 如有遗漏的文档同步或轻微收口问题请提出或按需修正；',
            '3. 起草建议的本地提交说明与发布步骤清单供我确认。',
            '【安全红线】严禁执行 git commit、git tag、git push、npm publish、分支删除或任何远端发布操作；如为 Python 技术栈严禁在本机直接运行 pytest。',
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
