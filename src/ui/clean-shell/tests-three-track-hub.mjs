// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-027
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 阶段 ④ 三轨验证总控：自动化阻断项与原生多模态双轨核收，冻结实拍指纹并结构化回写

function mapTrack1Badge(t1, isHydrating, isFullSuiteValidPass) {
  if (isHydrating) return { label: '同步中…', tone: 'zinc' };
  const status = t1?.status || (isFullSuiteValidPass ? 'passed' : 'pending');
  switch (status) {
    case 'passed': return { label: '已通过', tone: 'emerald' };
    case 'failed': return { label: '未通过', tone: 'rose' };
    case 'visual_stale': return { label: '版面巡检已过期', tone: 'amber' };
    case 'visual_pending': return { label: '待补版面巡检', tone: 'amber' };
    case 'tests_dirty': return { label: '代码已变更，待重跑', tone: 'amber' };
    default: return { label: '待运行', tone: 'zinc' };
  }
}

function mapTrack2Badge(t2, wuStatus, isHydrating) {
  if (isHydrating) return { label: '同步中…', tone: 'zinc' };
  if (wuStatus?.enabled) {
    if (wuStatus.errorCode === 'CONFIG_ERROR' || wuStatus.blocked) return { label: '自动走查待处理', tone: 'rose' };
    if (wuStatus.evidenceStale) return { label: '代码已更新，待复核', tone: 'amber' };
  }
  switch (t2?.status) {
    case 'passed': return { label: '已通过', tone: 'emerald' };
    case 'needs_fix': return { label: '发现待修', tone: 'rose' };
    case 'stale': return { label: '代码或截图已更新，待复核', tone: 'amber' };
    case 'no_frames': return { label: '缺实拍截图', tone: 'zinc' };
    default: return { label: '待走查', tone: 'zinc' };
  }
}

function mapTrack3Badge(t3, isHydrating) {
  if (isHydrating) return { label: '同步中…', tone: 'zinc' };
  switch (t3?.status) {
    case 'passed': return { label: '已通过', tone: 'emerald' };
    case 'needs_fix': return { label: '需整改', tone: 'rose' };
    case 'stale': return { label: '代码或截图已更新，待复核', tone: 'amber' };
    case 'no_frames': return { label: '缺实拍截图', tone: 'zinc' };
    default: return { label: '待复核', tone: 'zinc' };
  }
}

function formatReviewSummaryText(record, stale, emptyText) {
  if (!record) return emptyText;
  const verdictText = record.verdict === 'passed' ? '通过' : '需整改';
  const counts = `P0 ${record.p0Count} / P1 ${record.p1Count} / P2 ${record.p2Count}`;
  const staleTag = stale ? '（源码或截图已变更，需重新复核）' : '';
  const host = record.hostId && record.nativeMultimodal ? ` | 多模态宿主：${record.hostId}` : '';
  const note = record.summary ? ` | 摘要：${record.summary}` : '';
  return `最近核收：${verdictText}（${counts}）${staleTag}${host}${note}`;
}

function formatAssignmentText(assignment) {
  if (!assignment || assignment.status !== 'dispatched') return '';
  return `已派发 ${assignment.assignmentId.slice(0, 8)}，冻结 ${assignment.frameManifest?.length || 0} 帧，等待多模态宿主结构化回写。`;
}

function reviewVerdictText(record) {
  return record?.verdict === 'passed' ? '已通过' : '需整改（不通过）';
}

function buildReviewDiscussionPrompt(trackKey, label, record) {
  const findings = Array.isArray(record.findings) ? record.findings.slice() : [];
  const rank = { P0: 0, P1: 1, P2: 2 };
  findings.sort((a, b) => (rank[a?.severity] ?? 9) - (rank[b?.severity] ?? 9));
  const lines = [
    '我刚在 Studio 的验证总控台读完了这份不通过报告，想和你讨论修复方案。请先不要修改代码或制品，等我确认方案后再进入下一轮开发。',
    '',
    `@报告 ${label}｜${trackKey}｜assignmentId ${record.assignmentId || '未知'}｜${reviewVerdictText(record)}`,
    `计数：P0 ${record.p0Count} / P1 ${record.p1Count} / P2 ${record.p2Count}`,
    `审阅技能：${record.skillId || '未记录'}（SKILL.md SHA‑256 ${record.skillSha256 || '未记录'}）`,
    `报告摘要：${record.summary || '无'}`,
    '',
    `开放发现（${findings.length} 项）：`,
    ...(findings.length ? findings.map(f => `- [${f.severity || 'P2'}] ${f.stateId || '未知状态'}：${f.summary || ''}`) : ['- 无']),
    '',
    '请先以讨论方式给出：1）这些发现的根因归类与是否同一根因；2）建议先修哪些、暂缓哪些、为什么；3）需要更新哪些需求/设计/测试制品；4）每项修复如何验证，以及是否需要重新视觉签收和双轨复核。不要直接改代码或制品，先给我一份可讨论、可裁决的修复方案。',
  ];
  return lines.join('\n');
}

function renderReviewReport({ trackKey, label, record, tsState, mk, badge, testBtn, writable, curRepoId, onOpenAnchorSession }) {
  const details = mk('details', null, 'st-three-track-report');
  details.setAttribute('data-testid', `three-track-report-${trackKey}`);
  details.setAttribute('data-preserve-key', `three-track-report-${trackKey}`);
  tsState.threeTrackReportOpen = tsState.threeTrackReportOpen || {};
  if (tsState.threeTrackReportOpen[trackKey]) details.open = true;
  details.addEventListener('toggle', () => { tsState.threeTrackReportOpen[trackKey] = Boolean(details.open); });
  const findings = Array.isArray(record.findings) ? record.findings.slice() : [];
  const rank = { P0: 0, P1: 1, P2: 2 };
  findings.sort((a, b) => (rank[a?.severity] ?? 9) - (rank[b?.severity] ?? 9));
  details.append(mk('summary', `查看${label}报告：${reviewVerdictText(record)}，P0 ${record.p0Count} / P1 ${record.p1Count} / P2 ${record.p2Count}`, 'st-three-track-report-summary'));
  const body = mk('div', null, 'st-three-track-report-body');
  body.append(mk('div', `多模态宿主：${record.hostId || '未知'}｜审阅技能：${record.skillId || '未记录'}｜SKILL.md ${String(record.skillSha256 || '').slice(0, 12)}…｜记录时间：${record.recordedAt || '未知'}`, 'st-muted-xs'));
  if (record.summary) body.append(mk('p', record.summary, 'st-three-track-report-abstract'));
  if (findings.length === 0) {
    body.append(mk('div', '本报告无开放发现。', 'st-muted-xs'));
  } else {
    const list = mk('ul', null, 'st-three-track-finding-list');
    for (const finding of findings) {
      const row = mk('li', null, 'st-three-track-finding');
      row.append(badge(finding.severity || 'P2', finding.severity === 'P0' ? 'rose' : (finding.severity === 'P1' ? 'amber' : 'zinc')));
      const text = mk('div', null, 'st-three-track-finding-text');
      text.append(mk('strong', finding.stateId || '未知状态', 'st-three-track-finding-state'));
      text.append(mk('span', finding.summary || '', 'st-three-track-finding-summary'));
      row.append(text);
      list.append(row);
    }
    body.append(list);
  }
  const canDiscuss = Boolean(writable && typeof onOpenAnchorSession === 'function' && record.verdict !== 'passed');
  if (canDiscuss) {
    const btn = testBtn('和 AI 讨论修复方案', `three-track-${trackKey === 'track2' ? 't2' : 't3'}-discuss-btn`, 'st-btn st-btn-xs', () => {
      void onOpenAnchorSession({
        repoId: curRepoId,
        anchor: { kind: 'verify', uid: `three-track:${trackKey}:${record.assignmentId}:discussion`, title: `${label}报告修复讨论` },
        dispatchTier: 'think',
        role: 'clarify',
        hostId: 'kimi-code',
        forceNew: true,
        autoSend: true,
        title: `修复方案讨论：${label}`,
        prompt: buildReviewDiscussionPrompt(trackKey, label, record),
      });
    });
    btn.setAttribute('data-testid', `three-track-${trackKey === 'track2' ? 't2' : 't3'}-discuss-btn`);
    body.append(mk('div', '点击将在新会话中引用这份报告，先和你讨论修复方案，不会直接改代码。', 'st-muted-xs'));
    const act = mk('div', null, 'st-three-track-actions');
    act.append(btn);
    body.append(act);
  }
  details.append(body);
  return details;
}


export function renderThreeTrackVerificationConsole({
  mk,
  badge,
  testBtn,
  tsState,
  curRepoId,
  writable,
  testFiles,
  isHydrating,
  isFullSuiteValidPass,
  threeTrackSummary,
  actionButtonEls,
  wuStatus,
  wuPanelEl,
  apiPost,
  onToast,
  onRefreshRepo,
  onOpenAnchorSession,
  fetchTestsStatus,
  remountTestsIfActive,
}) {
  const tt = threeTrackSummary || {};
  const t1 = tt.track1 || {};
  const t2 = tt.track2 || {};
  const t3 = tt.track3 || {};
  const t1Badge = mapTrack1Badge(t1, isHydrating, isFullSuiteValidPass);
  const t2Badge = mapTrack2Badge(t2, wuStatus, isHydrating);
  const t3Badge = mapTrack3Badge(t3, isHydrating);

  const section = mk('section', null, 'st-card st-wb-panel-card st-three-track-hub');
  section.setAttribute('data-testid', 'tests-action-toolbar');
  const hub = mk('div', null, 'st-three-track-hub');
  hub.setAttribute('data-testid', 'tests-three-track-hub');

  const head = mk('div', null, 'st-three-track-head');
  const headLeft = mk('div', null, 'st-focus-title-row');
  headLeft.append(
    mk('strong', '验证总控台（三轨视图）'),
    mk('span', '真实交互、体验走查与视觉复核分轨核收，全部绑定当前源码和实拍帧', 'st-muted-xs'),
  );
  const headRight = mk('div', null, 'st-three-track-badges');
  headRight.append(
    badge(`脚本巡检：${t1Badge.label}`, t1Badge.tone, { withDot: true }),
    badge(`体验走查：${t2Badge.label}`, t2Badge.tone),
    badge(`视觉复核：${t3Badge.label}`, t3Badge.tone),
  );
  head.append(headLeft, headRight);
  hub.append(head);

  tsState.threeTrackDispatchBusy ??= {};
  const launchMultimodalReview = async trackKey => {
    if (!writable || tsState.threeTrackDispatchBusy[trackKey] || typeof apiPost !== 'function' || typeof onOpenAnchorSession !== 'function') return;
    tsState.threeTrackDispatchBusy[trackKey] = true;
    remountTestsIfActive();
    try {
      const out = await apiPost('/api/studio/tests/three-track-dispatch', { repo: curRepoId, track: trackKey });
      const isWalkthrough = trackKey === 'track2';
      const assignmentHostId = typeof out.assignment?.hostId === 'string' && out.assignment.hostId.trim()
        ? out.assignment.hostId.trim()
        : 'kimi-code';
      await onOpenAnchorSession({
        anchor: {
          kind: 'verify',
          uid: `three-track:${trackKey}:${out.assignment.assignmentId}`,
          title: isWalkthrough ? '新手视角体验走查' : '界面视觉与无障碍评审',
        },
        dispatchTier: 'think',
        role: 'review',
        hostId: assignmentHostId,
        forceNew: true,
        autoSend: true,
        title: isWalkthrough ? '新手视角体验走查复核' : '界面视觉与无障碍独立复核',
        prompt: out.prompt,
      });
      onToast?.('已冻结最新实拍帧并派发原生多模态复核', { tone: 'emerald' });
      fetchTestsStatus?.(true);
      await onRefreshRepo?.();
    } catch (err) {
      onToast?.(err?.message || '派发多模态复核失败', { tone: 'warn' });
    } finally {
      tsState.threeTrackDispatchBusy[trackKey] = false;
      remountTestsIfActive();
    }
  };

  const grid = mk('div', null, 'st-three-track-grid');
  const col1 = mk('div', null, 'st-three-track-col');
  col1.setAttribute('data-testid', 'three-track-col-1');
  const c1Head = mk('div', null, 'st-three-track-col-head');
  const c1Badges = mk('div', null, 'st-three-track-badges');
  c1Badges.append(badge('发布前必须通过', 'indigo'), badge(t1Badge.label, t1Badge.tone, { withDot: true }));
  c1Head.append(mk('div', '1. 自动化脚本与真实交互巡检', 'st-three-track-col-title'), c1Badges);
  const c1VisualText = isHydrating
    ? '正在核对本机测试台账与版面巡检收据…'
    : (t1.visualPresent
      ? `脚本 ${testFiles.length} 个 | 实拍 ${t1.frameCount || 0} 帧（覆盖 ${t1.coveredStates || 0} 个界面状态 / 发现 ${t1.findingCount || 0} 项${t1.digestConsistent === false ? ' / 源码已变更待重跑' : ''}）`
      : `脚本 ${testFiles.length} 个 | 尚未生成全尺寸实拍巡检收据`);
  const c1Actions = mk('div', null, 'st-three-track-actions');
  for (const btnEl of actionButtonEls || []) c1Actions.append(btnEl);
  col1.append(
    c1Head,
    mk('p', '运行全量功能测试、真实点击 E2E、多视口深浅色截帧、原生录屏与执行轨迹，并以无障碍规则和业务几何探针执行阻断项。', 'st-three-track-desc'),
    mk('div', c1VisualText, 'st-three-track-meta'),
    c1Actions,
  );

  const col2 = mk('div', null, 'st-three-track-col');
  col2.setAttribute('data-testid', 'three-track-col-2');
  const c2Head = mk('div', null, 'st-three-track-col-head');
  const c2Badges = mk('div', null, 'st-three-track-badges');
  c2Badges.append(badge('界面自检必须通过', 'indigo'), badge(t2Badge.label, t2Badge.tone, { withDot: true }));
  c2Head.append(mk('div', '2. 零先验新手体验走查', 'st-three-track-col-title'), c2Badges);
  const t2FrameCount = Array.isArray(t2.frameManifest) ? t2.frameManifest.length : 0;
  const t2CanDispatch = Boolean(writable && t1.visualPassed && t2FrameCount > 0 && typeof apiPost === 'function' && typeof onOpenAnchorSession === 'function');
  const c2MetaText = isHydrating
    ? '正在读取最近体验走查记录…'
    : formatReviewSummaryText(t2.record, Boolean(t2.stale), '尚未完成零先验多模态核收；只允许独立宿主基于冻结实拍帧回写结构化结论。');
  const c2Actions = mk('div', null, 'st-three-track-actions');
  if (wuPanelEl && wuStatus?.enabled) {
    const wuMustAutoExpand = Boolean(wuStatus.blocked || wuStatus.errorCode === 'CONFIG_ERROR' || wuStatus.evidenceStale || wuStatus.stageDecision === 'SKIPPED_NOT_EVALUATED');
    const expanded = Boolean(wuMustAutoExpand || tsState.threeTrackWuExpanded);
    c2Actions.append(testBtn(expanded ? '收起自动走查明细 ▴' : '查看自动走查明细 ▾', 'three-track-toggle-wu-btn', 'st-btn st-btn-xs', () => {
      tsState.threeTrackWuExpanded = !expanded;
      remountTestsIfActive();
    }));
  }
  const launchT2Btn = testBtn(
    tsState.threeTrackDispatchBusy.track2 ? '正在派发…' : '派发零先验走查 ›',
    'three-track-launch-blindwalk-btn',
    'st-btn st-btn-xs',
    () => { void launchMultimodalReview('track2'); },
    !t2CanDispatch || Boolean(tsState.threeTrackDispatchBusy.track2),
  );
  launchT2Btn.setAttribute('data-dispatch', 'think');
  launchT2Btn.title = t2CanDispatch ? '冻结最新帧并在独立 kimi-code 会话中自动发起零先验走查' : '请先完成有效实拍巡检，并确认当前处于可写制作者视图';
  c2Actions.append(launchT2Btn);
  col2.append(
    c2Head,
    mk('p', '独立多模态宿主不得读取源码或文档，只能依据最新实拍帧模拟首次使用者，核查入口、跳转、术语与状态反馈。', 'st-three-track-desc'),
    mk('div', c2MetaText, 'st-three-track-meta'),
    ...(formatAssignmentText(t2.latestAssignment) ? [mk('div', formatAssignmentText(t2.latestAssignment), 'st-three-track-meta')] : []),
    c2Actions,
  );

  const col3 = mk('div', null, 'st-three-track-col');
  col3.setAttribute('data-testid', 'three-track-col-3');
  const c3Head = mk('div', null, 'st-three-track-col-head');
  const c3Badges = mk('div', null, 'st-three-track-badges');
  c3Badges.append(badge('界面自检必须通过', 'indigo'), badge(t3Badge.label, t3Badge.tone, { withDot: true }));
  c3Head.append(mk('div', '3. 界面视觉与无障碍评审', 'st-three-track-col-title'), c3Badges);
  const totalFrames = Number(t3.track1FrameCount || 0);
  const t3CanDispatch = Boolean(writable && t1.visualPassed && totalFrames > 0 && typeof apiPost === 'function' && typeof onOpenAnchorSession === 'function');
  const c3FrameLine = isHydrating
    ? '正在统计可用高清实拍截图…'
    : (totalFrames > 0 ? `冻结候选实拍 ${totalFrames} 帧；派发时将记录逐帧路径与 SHA‑256。` : '当前暂无可用实拍截图；请先运行自动化巡检。');
  const c3ReviewLine = isHydrating ? '' : formatReviewSummaryText(t3.record, Boolean(t3.stale), '尚未完成视觉与无障碍多模态核收。');
  const c3Actions = mk('div', null, 'st-three-track-actions');
  const launchT3Btn = testBtn(
    tsState.threeTrackDispatchBusy.track3 ? '正在派发…' : '派发视觉复核 ›',
    'three-track-launch-uiux-btn',
    'st-btn st-btn-xs',
    () => { void launchMultimodalReview('track3'); },
    !t3CanDispatch || Boolean(tsState.threeTrackDispatchBusy.track3),
  );
  launchT3Btn.setAttribute('data-dispatch', 'think');
  launchT3Btn.title = t3CanDispatch ? '冻结最新帧并在独立 kimi-code 会话中自动发起视觉复核' : '请先完成有效实拍巡检，并确认当前处于可写制作者视图';
  c3Actions.append(launchT3Btn);
  col3.append(
    c3Head,
    mk('p', '原生多模态宿主逐帧核查排版、裁切、重叠、深浅色对比度、焦点可见性与跨屏一致性，开放发现必须逐项结构化回写。', 'st-three-track-desc'),
    mk('div', c3FrameLine, 'st-three-track-meta'),
    ...(c3ReviewLine ? [mk('div', c3ReviewLine, 'st-three-track-meta')] : []),
    ...(formatAssignmentText(t3.latestAssignment) ? [mk('div', formatAssignmentText(t3.latestAssignment), 'st-three-track-meta')] : []),
    c3Actions,
  );

  grid.append(col1, col2, col3);
  hub.append(grid);

  const reportRows = [];
  if (t2.record) reportRows.push(renderReviewReport({ trackKey: 'track2', label: '新手视角体验走查', record: t2.record, tsState, mk, badge, testBtn, writable, curRepoId, onOpenAnchorSession }));
  if (t3.record) reportRows.push(renderReviewReport({ trackKey: 'track3', label: '界面视觉与无障碍评审', record: t3.record, tsState, mk, badge, testBtn, writable, curRepoId, onOpenAnchorSession }));
  if (reportRows.length > 0) {
    const reports = mk('div', null, 'st-three-track-reports');
    reports.setAttribute('data-testid', 'three-track-reports');
    for (const row of reportRows) reports.append(row);
    hub.append(reports);
  }

  if (wuPanelEl && wuStatus?.enabled && (tsState.threeTrackWuExpanded || wuStatus.blocked || wuStatus.evidenceStale)) {
    const wuInline = mk('div', null, 'st-three-track-wu-inline');
    wuInline.setAttribute('data-testid', 'three-track-wu-inline');
    wuInline.append(wuPanelEl);
    hub.append(wuInline);
  }
  const footerNote = mk('div', 'UI 改版自举必须完成第 1 轨真实交互、无障碍、录屏与实拍阻断项，并完成第 2、3 轨原生多模态核收；任何源码或截图变化都会使旧结论过期，开放 P0 / P1 未清零不得通过。', 'st-tests-role-guide');
  footerNote.setAttribute('data-testid', 'tests-action-role-guide');
  hub.append(footerNote);
  section.append(hub);
  return section;
}
