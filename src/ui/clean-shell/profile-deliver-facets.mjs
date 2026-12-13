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
  curRepoName,
  profileContext,
  profileExitGates,
  isReadOnlyConsumer = false,
  onOpenTab,
  onOpenExecutionDrawer,
}) {
  const card = mk('section', null, 'st-card st-wb-panel-card');
  card.setAttribute('data-testid', 'profile-delivery-checklist-card');

  const allOk = Boolean(profileExitGates?.allBlockingPassed);
  const hasIndirect = Boolean(profileExitGates?.hasIndirectEvidence);
  const specsText = (profileContext?.declaredSpecs || []).join(' + ') || '领域画像';

  const head = mk('div', null, 'st-focus-card-head');
  head.append(
    mk('h2', `交付就绪检查单（${curRepoName}）`, 'st-wb-h3'),
    badge(
      allOk
        ? (hasIndirect ? '可交付（含远端间接证据）' : '门禁已全过，可交付')
        : '存在待补齐阻断门禁',
      allOk ? 'indigo' : 'amber',
      { withDot: true },
    ),
  );
  card.append(
    head,
    mk(
      'p',
      isReadOnlyConsumer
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
    if (!isReadOnlyConsumer && g.actionId && typeof onOpenExecutionDrawer === 'function') {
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
    list.append(mk('div', '当前画像尚未加载门禁清单，请刷新项目状态。', 'st-muted-xs'));
  }
  card.append(list);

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
    card.append(foot);
  }
  return card;
}
