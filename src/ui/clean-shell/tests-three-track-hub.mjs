// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-027
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 阶段 ④ 验证总控台（三轨视图）：原位升级顶部执行台，零黑话、零重复主按钮、零受审仓写入，严守只读与消费态隔离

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
    if (wuStatus.stageDecision === 'ALLOW' || wuStatus.stageDecision === 'PASS_WITH_WAIVER') {
      if (!t2?.record || t2.status === 'passed') return { label: '已通过', tone: 'emerald' };
    }
  }
  switch (t2?.status) {
    case 'passed': return { label: '已通过', tone: 'emerald' };
    case 'needs_fix': return { label: '发现待修', tone: 'rose' };
    case 'stale': return { label: '代码已更新，待复核', tone: 'amber' };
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
  const note = record.summary ? ` | 摘要：${record.summary}` : '';
  return `最近登记：${verdictText}（${counts}）${staleTag}${note}`;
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

  // 顶部总控头
  const head = mk('div', null, 'st-three-track-head');
  const headLeft = mk('div', null, 'st-focus-title-row');
  headLeft.append(
    mk('strong', '验证总控台（三轨视图）'),
    mk('span', '功能版面巡检、新手体验走查与界面视觉复核分轨核收，各司其职', 'st-muted-xs'),
  );
  const headRight = mk('div', null, 'st-three-track-badges');
  headRight.append(
    badge(`脚本巡检：${t1Badge.label}`, t1Badge.tone, { withDot: true }),
    badge(`体验走查：${t2Badge.label}`, t2Badge.tone),
    badge(`视觉复核：${t3Badge.label}`, t3Badge.tone),
  );
  head.append(headLeft, headRight);
  hub.append(head);

  tsState.threeTrackFormOpen ??= null;
  tsState.threeTrackDrafts ??= {};
  const getDraft = trackKey => {
    tsState.threeTrackDrafts[trackKey] ??= {
      verdict: 'passed',
      p0Count: 0,
      p1Count: 0,
      p2Count: 0,
      summary: '',
      busy: false,
    };
    return tsState.threeTrackDrafts[trackKey];
  };

  const renderInlineRecordForm = (trackKey, formLabel) => {
    if (tsState.threeTrackFormOpen !== trackKey) return null;
    const draft = getDraft(trackKey);
    const form = mk('div', null, 'st-three-track-record-form');
    form.setAttribute('data-testid', `three-track-record-form-${trackKey}`);

    const row1 = mk('div', null, 'st-three-track-record-row');
    row1.append(mk('span', `${formLabel}：`));
    const sel = mk('select', null, 'st-select');
    sel.setAttribute('data-testid', `three-track-verdict-${trackKey}`);
    const optPass = mk('option', '通过');
    optPass.value = 'passed';
    const optFix = mk('option', '需整改');
    optFix.value = 'needs_fix';
    sel.append(optPass, optFix);
    sel.value = draft.verdict;
    sel.disabled = !writable || draft.busy;
    sel.addEventListener('change', () => { draft.verdict = sel.value; });
    row1.append(sel);

    const makeNumInput = (labelTxt, fieldKey) => {
      const wrap = mk('label', null, 'st-three-track-record-row');
      const inp = mk('input', null, 'st-three-track-count-input');
      inp.type = 'number';
      inp.min = '0';
      inp.max = '999';
      inp.value = String(draft[fieldKey] ?? 0);
      inp.disabled = !writable || draft.busy;
      inp.setAttribute('data-testid', `three-track-${fieldKey}-${trackKey}`);
      inp.addEventListener('input', () => {
        const v = Number.parseInt(inp.value, 10);
        draft[fieldKey] = Number.isFinite(v) && v >= 0 ? v : 0;
      });
      wrap.append(mk('span', labelTxt), inp);
      return wrap;
    };
    row1.append(makeNumInput('P0', 'p0Count'), makeNumInput('P1', 'p1Count'), makeNumInput('P2', 'p2Count'));

    const sumInput = mk('input', null, 'st-input');
    sumInput.type = 'text';
    sumInput.placeholder = '记录核查结论或待整改要点（选填，限 240 字）';
    sumInput.value = draft.summary || '';
    sumInput.disabled = !writable || draft.busy;
    sumInput.setAttribute('data-testid', `three-track-summary-${trackKey}`);
    sumInput.addEventListener('input', () => { draft.summary = sumInput.value; });

    const btnRow = mk('div', null, 'st-three-track-actions');
    const submitBtn = testBtn(
      draft.busy ? '登记中…' : '确认登记',
      `three-track-submit-${trackKey}`,
      'st-btn st-btn-xs st-btn-emerald',
      async () => {
        if (!writable || draft.busy || typeof apiPost !== 'function') return;
        draft.busy = true;
        remountTestsIfActive();
        try {
          const out = await apiPost('/api/studio/tests/three-track-review', {
            repo: curRepoId,
            track: trackKey,
            verdict: draft.verdict,
            p0Count: draft.p0Count,
            p1Count: draft.p1Count,
            p2Count: draft.p2Count,
            summary: draft.summary,
          });
          if (out?.threeTrackSummary && tsState.statusByRepo?.[curRepoId]) {
            tsState.statusByRepo[curRepoId].threeTrackSummary = out.threeTrackSummary;
          }
          tsState.threeTrackFormOpen = null;
          onToast?.('已登记本次复核结论（绑定当前源码与实拍截图指纹）', { tone: 'emerald' });
          fetchTestsStatus?.(true);
          await onRefreshRepo?.();
        } catch (err) {
          onToast?.(err?.message || '登记复核结论失败', { tone: 'warn' });
        } finally {
          draft.busy = false;
          remountTestsIfActive();
        }
      },
      !writable || draft.busy,
    );
    const cancelBtn = testBtn('取消', `three-track-cancel-${trackKey}`, 'st-btn st-btn-xs', () => {
      tsState.threeTrackFormOpen = null;
      remountTestsIfActive();
    }, draft.busy);
    btnRow.append(submitBtn, cancelBtn);

    form.append(row1, sumInput, btnRow);
    return form;
  };

  // 三列自适应卡片网格（container auto-fit minmax 280px）
  const grid = mk('div', null, 'st-three-track-grid');

  // 第 1 轨：自动化脚本与版面巡检（唯一承载本页全部运行按钮）
  const col1 = mk('div', null, 'st-three-track-col');
  col1.setAttribute('data-testid', 'three-track-col-1');
  const c1Head = mk('div', null, 'st-three-track-col-head');
  c1Head.append(
    mk('div', '1. 自动化脚本与版面巡检', 'st-three-track-col-title'),
    (() => {
      const bs = mk('div', null, 'st-three-track-badges');
      bs.append(badge('发布必过', 'indigo'), badge(t1Badge.label, t1Badge.tone, { withDot: true }));
      return bs;
    })(),
  );
  const c1VisualText = isHydrating
    ? '正在核对本机测试台账与版面巡检收据…'
    : (t1.visualPresent
      ? `脚本 ${testFiles.length} 个 | 版面巡检 ${t1.frameCount || 0} 帧（已覆盖 ${t1.coveredStates || 0} 个界面状态 / 发现 ${t1.findingCount || 0} 项${t1.digestConsistent === false ? ' / 源码已变更待重跑' : ''}）`
      : `脚本 ${testFiles.length} 个 | 尚未生成全尺寸版面巡检实拍收据`);
  const c1Actions = mk('div', null, 'st-three-track-actions');
  for (const btnEl of actionButtonEls || []) c1Actions.append(btnEl);
  col1.append(
    c1Head,
    mk('p', '自动运行全量功能测试与多尺寸静态排版扫描（错位、溢出、死按钮），代码改动后必跑，未通过将阻断发布。', 'st-three-track-desc'),
    mk('div', c1VisualText, 'st-three-track-meta'),
    c1Actions,
  );

  // 第 2 轨：新手视角体验走查
  const col2 = mk('div', null, 'st-three-track-col');
  col2.setAttribute('data-testid', 'three-track-col-2');
  const c2Head = mk('div', null, 'st-three-track-col-head');
  c2Head.append(
    mk('div', '2. 新手视角体验走查', 'st-three-track-col-title'),
    (() => {
      const bs = mk('div', null, 'st-three-track-badges');
      bs.append(badge('体验诊断（不阻断发布）', 'zinc'), badge(t2Badge.label, t2Badge.tone, { withDot: true }));
      return bs;
    })(),
  );
  const c2MetaText = isHydrating
    ? '正在读取最近体验走查记录…'
    : formatReviewSummaryText(
      t2.record,
      Boolean(t2.stale),
      wuStatus?.enabled ? '已接入自动体验走查，也可按需开展对话式逐步走查。' : '尚未登记体验走查结论；建议在界面改版后以首次使用者视角抽查核心路径。',
    );

  const wuMustAutoExpand = Boolean(
    wuStatus?.enabled && (
      wuStatus.blocked === true
      || wuStatus.errorCode === 'CONFIG_ERROR'
      || wuStatus.evidenceStale === true
      || wuStatus.stageDecision === 'SKIPPED_NOT_EVALUATED'
    ),
  );
  const wuDetailsExpanded = Boolean(wuPanelEl && (wuMustAutoExpand || tsState.threeTrackWuExpanded));

  const c2Actions = mk('div', null, 'st-three-track-actions');
  if (wuPanelEl && wuStatus?.enabled) {
    c2Actions.append(testBtn(
      wuDetailsExpanded ? '收起自动走查明细 ▴' : '查看自动走查明细 ▾',
      'three-track-toggle-wu-btn',
      'st-btn st-btn-xs',
      () => {
        tsState.threeTrackWuExpanded = !wuDetailsExpanded;
        remountTestsIfActive();
      },
    ));
  }
  const launchT2Btn = testBtn(
    '新建走查对话（跳至阶段 ①） ›',
    'three-track-launch-blindwalk-btn',
    'st-btn st-btn-xs',
    () => {
      if (!writable) return;
      onOpenAnchorSession?.({
        anchor: { kind: 'verify', uid: 'three-track:walkthrough', title: '新手视角体验走查' },
        dispatchTier: 'think',
        role: 'review',
        title: '新手视角体验走查复核',
        autoSend: false,
        prompt: [
          '请按隔离体验走查规程组织一轮「新手视角体验走查」（本轮属建议级体验诊断，不阻断发布）：',
          '1. 严格保持信息隔离：安排独立的无源码阅读视角，仅基于单帧界面实拍截图完成「先猜测预期 -> 再核对结果 -> 指定下一跳操作」，严禁在同一上下文内既读源码又扮演新手；',
          '2. 重点核查核心用户路径是否存在入口撞车、跳转断崖、晦涩术语与状态割裂；',
          '3. 输出按 P0 / P1 / P2 分级的改进清单后，回到阶段 ④ 点击「登记走查结论」落盘记录。',
        ].join('\n'),
      });
    },
    !writable || typeof onOpenAnchorSession !== 'function',
  );
  launchT2Btn.setAttribute('data-dispatch', 'think');
  launchT2Btn.title = writable
    ? '将跳转至阶段 ① 新建独立复核对话，并预填新手视角体验走查规程（不自动发送）'
    : '当前处于只读浏览模式，无法发起复核对话';

  const recordT2Btn = testBtn(
    tsState.threeTrackFormOpen === 'track2' ? '收起登记表单' : '登记走查结论',
    'three-track-record-t2-btn',
    'st-btn st-btn-xs',
    () => {
      if (!writable) return;
      tsState.threeTrackFormOpen = tsState.threeTrackFormOpen === 'track2' ? null : 'track2';
      remountTestsIfActive();
    },
    !writable,
  );
  if (!writable) recordT2Btn.title = '当前处于只读浏览模式，无法登记走查结论';
  c2Actions.append(launchT2Btn, recordT2Btn);

  col2.append(
    c2Head,
    mk('p', '模拟首次接触系统的真实用户在不看源码与文档的前提下逐步操作界面，专门检出入口撞车、跳转迷路与难懂术语。', 'st-three-track-desc'),
    mk('div', c2MetaText, 'st-three-track-meta'),
    c2Actions,
  );
  const t2Form = renderInlineRecordForm('track2', '登记体验走查结论');
  if (t2Form) col2.append(t2Form);

  // 第 3 轨：界面视觉与无障碍评审
  const col3 = mk('div', null, 'st-three-track-col');
  col3.setAttribute('data-testid', 'three-track-col-3');
  const c3Head = mk('div', null, 'st-three-track-col-head');
  c3Head.append(
    mk('div', '3. 界面视觉与无障碍评审', 'st-three-track-col-title'),
    (() => {
      const bs = mk('div', null, 'st-three-track-badges');
      bs.append(badge('独立复核（不阻断发布）', 'zinc'), badge(t3Badge.label, t3Badge.tone, { withDot: true }));
      return bs;
    })(),
  );
  const totalFrames = Number(t3.availableFrameCount || 0);
  const noFrames = !isHydrating && totalFrames === 0;
  const c3FrameLine = isHydrating
    ? '正在统计可用高清实拍截图…'
    : (totalFrames > 0
      ? `可用实拍截图 ${totalFrames} 帧（版面巡检 ${t3.track1FrameCount || 0} 帧 / 体验走查 ${t3.track2FrameCount || 0} 帧）`
      : '当前暂无可用实拍截图；请先运行自动化版面巡检产出多尺寸深浅色截图。');
  const c3ReviewLine = isHydrating
    ? ''
    : formatReviewSummaryText(t3.record, Boolean(t3.stale), '尚未登记视觉与无障碍复核结论。');

  const c3Actions = mk('div', null, 'st-three-track-actions');
  const launchT3Btn = testBtn(
    '视觉复核对话（跳至阶段 ①） ›',
    'three-track-launch-uiux-btn',
    'st-btn st-btn-xs',
    () => {
      if (!writable || noFrames) return;
      onOpenAnchorSession?.({
        anchor: { kind: 'verify', uid: 'three-track:visual-review', title: '界面视觉与无障碍评审' },
        dispatchTier: 'think',
        role: 'review',
        title: '界面视觉与无障碍独立复核',
        autoSend: false,
        prompt: [
          `请基于最新产出的 ${totalFrames} 帧多尺寸深浅色实拍截图开展独立界面视觉与无障碍复核（只读分析，不直接改码）：`,
          '1. 逐屏核查排版层级、字号与留白呼吸感、深浅色对比度、长文截断、焦点可见性（WCAG 2.2 AA）及跨屏组件一致性；',
          '2. 明确列出具体页面、视口与主题下的 P0 / P1 / P2 视觉与无障碍改进建议；',
          '3. 复核结束后回到阶段 ④ 点击「登记视觉复核结论」绑定当前源码与截图指纹落盘。',
        ].join('\n'),
      });
    },
    !writable || noFrames || typeof onOpenAnchorSession !== 'function',
  );
  launchT3Btn.setAttribute('data-dispatch', 'think');
  launchT3Btn.title = !writable
    ? '当前处于只读浏览模式，无法发起视觉复核对话'
    : (noFrames
      ? '请先运行自动化版面巡检产出多尺寸实拍截图后再发起视觉复核'
      : '将跳转至阶段 ① 新建独立视觉复核对话（不自动发送）');

  const recordT3Btn = testBtn(
    tsState.threeTrackFormOpen === 'track3' ? '收起登记表单' : '登记视觉结论',
    'three-track-record-t3-btn',
    'st-btn st-btn-xs',
    () => {
      if (!writable || noFrames) return;
      tsState.threeTrackFormOpen = tsState.threeTrackFormOpen === 'track3' ? null : 'track3';
      remountTestsIfActive();
    },
    !writable || noFrames,
  );
  recordT3Btn.title = !writable
    ? '当前处于只读浏览模式，无法登记视觉复核结论'
    : (noFrames ? '当前暂无可用实拍截图，无法登记视觉复核结论' : '登记本轮独立视觉与无障碍评审结论');
  c3Actions.append(launchT3Btn, recordT3Btn);

  col3.append(
    c3Head,
    mk('p', '基于最新多尺寸界面实拍截图，独立核查排版层次、深浅色对比度、焦点可见性与多屏呼吸感，弥补自动化几何扫描的审美盲区。', 'st-three-track-desc'),
    mk('div', c3FrameLine, 'st-three-track-meta'),
    ...(c3ReviewLine ? [mk('div', c3ReviewLine, 'st-three-track-meta')] : []),
    c3Actions,
  );
  const t3Form = renderInlineRecordForm('track3', '登记视觉复核结论');
  if (t3Form) col3.append(t3Form);

  grid.append(col1, col2, col3);
  hub.append(grid);

  if (wuPanelEl && wuDetailsExpanded) {
    const wuInline = mk('div', null, 'st-three-track-wu-inline');
    wuInline.setAttribute('data-testid', 'three-track-wu-inline');
    wuInline.append(wuPanelEl);
    hub.append(wuInline);
  }

  const footerNote = mk(
    'div',
    '口径说明：第 1 项为发布必过硬门禁；第 2、3 项为独立体验与视觉复核（不阻断发布），不替代功能测试，代码或实拍截图变更后自动降级为待复核。',
    'st-tests-role-guide',
  );
  footerNote.setAttribute('data-testid', 'tests-action-role-guide');
  hub.append(footerNote);

  section.append(hub);
  return section;
}
