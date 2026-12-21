// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU001
// @feature STU002
// @feature STU003
// @feature STU005
// @feature STU006
// @feature STU008
// @feature STU010
// @feature STU012
// @feature STU018
// @feature STU019
// @feature STU020
// @feature STU021
// @feature STU022
// @design design-studio-ui-architecture
// 文档阅读器右侧签收区（人工签收、本地返工清单、委托改稿、批注列表与草稿同步）

import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import { isFrontendReviewDecisionStale } from '../clean-shell/shared-dom.mjs';
import { GLOSSARY } from '../tooltips.mjs';
import { createStatusDotNode } from '../tri-shell-state.mjs';
import {
  appActions,
  el,
  getTargetAnnotations,
  state,
} from './state-and-dom.mjs';
import {
  apiJsonWithSilentCsrf,
  showStudioToast,
} from './api-and-feedback.mjs';
import {
  dispatchReturnSampleToAgent,
  normalizeCleanReturnId,
} from './clean-rail-rework.mjs';
import {
  getDraftKey,
  mutateAnnotation,
  submitDecision,
} from './review-reader-core.mjs';

export function buildReaderDock({
  item,
  itemHumanTitle,
  itemAnchor,
  rawTarget,
  eff,
  curDec,
  anns,
  anchorId,
  isColleagueViewer,
  hostContext = 'review',
  getBodyDiv,
}) {
  const dockCol = el('div', null, 'st-reader-dock');

  const draftKey = getDraftKey(item.uid);
  const savedDraft = state.drafts.get(draftKey) || null;
  let pendingAnchorId = anchorId ?? savedDraft?.anchor ?? null;
  let pendingAnchorLabel = '';
  const anchorPillBtn = el('button', '', 'st-anchor-pill');
  anchorPillBtn.type = 'button';
  anchorPillBtn.hidden = true;
  const resolveHeadingLabelByAnchor = idStr => {
    const bodyDivRef = getBodyDiv();
    if (!idStr || !bodyDivRef) return '';
    try {
      const hEl = bodyDivRef.querySelector(`#${CSS.escape(idStr)}`)
        || [...bodyDivRef.querySelectorAll('.st-prose-heading')].find(h => String(h.id || '').endsWith(`-${idStr}`));
      if (!hEl) return '';
      const clone = hEl.cloneNode(true);
      clone.querySelectorAll?.('.st-heading-anchor')?.forEach?.(b => b.remove());
      return String(clone.textContent || '').replace(/\s+/g, ' ').trim();
    } catch {
      return '';
    }
  };
  const syncAnchorPill = () => {
    if (pendingAnchorId && state.writable) {
      const labelTxt = pendingAnchorLabel || resolveHeadingLabelByAnchor(pendingAnchorId) || '当前选定章节';
      anchorPillBtn.textContent = `批注定位章节：${labelTxt} ×`;
      anchorPillBtn.hidden = false;
    } else {
      anchorPillBtn.hidden = true;
    }
  };
  syncAnchorPill();

  const guardErrEl = el('div', '', 'st-guard-error');
  guardErrEl.hidden = true;
  const showDockError = msg => {
    guardErrEl.textContent = msg;
    guardErrEl.hidden = !msg;
  };

  const quickStatusRow = el('div', null, 'st-graph-toolbar');
  const statusGroup = el('div', null, 'st-graph-controls');
  const curNote = curDec?.note || '';
  const isNoteStale = Boolean(
    curNote
    && (
      isFrontendReviewDecisionStale(curDec, item)
      || (curDec?.status === 'approved' && eff !== 'approved')
      || (curDec?.lastCommittedTxnId && eff !== 'approved')
    )
  );
  const noteBaseline = isNoteStale ? '' : curNote;
  const staleNoteHintEl = isNoteStale
    ? el('div', `上一版备注（内容已变更，请重新核对）：${curNote}`, 'st-muted-xs')
    : null;
  if (staleNoteHintEl) staleNoteHintEl.setAttribute('data-testid', 'review-stale-note-hint');
  const noteInput = el('input', null, 'st-input');
  noteInput.style.maxWidth = '320px';
  noteInput.placeholder = '审阅结论备注（可选）';
  noteInput.value = isNoteStale ? '' : (savedDraft?.note !== undefined ? savedDraft.note : curNote);
  noteInput.disabled = !state.writable;

  const annBox = el('div', null, 'st-ann-box');
  annBox.append(el('div', `审阅批注（共 ${anns.length} 条）`, 'st-muted-xs'));
  const annInput = el('textarea', null, 'st-textarea');
  annInput.rows = 2;
  annInput.style.marginTop = '6px';
  annInput.placeholder = state.writable ? '输入本篇修改意见或疑问，点击下方按钮保存批注…' : '当前为只读模式，不可新增批注（可点击上方「记录本地返工单」）';
  annInput.value = savedDraft?.ann || '';
  annInput.disabled = !state.writable;

  const syncDraftStore = () => {
    if (!draftKey) return;
    const annVal = annInput.value;
    const noteVal = noteInput.value;
    const noteModified = noteVal !== noteBaseline;
    if (annVal.trim() || pendingAnchorId || noteModified) {
      state.drafts.set(draftKey, {
        ann: annVal,
        note: noteModified ? noteVal : undefined,
        anchor: pendingAnchorId,
      });
    } else {
      state.drafts.delete(draftKey);
    }
    const curBtn = document.querySelector(`#st-panel-review .st-review-item-btn[data-uid="${CSS.escape(item.uid)}"]`);
    if (curBtn) {
      let badge = curBtn.querySelector('.st-draft-tag');
      const hasD = Boolean(annVal.trim() || (noteModified && noteVal.trim()));
      if (hasD && !badge) {
        badge = el('span', '草稿', 'st-draft-tag');
        curBtn.querySelector('.st-repo-opt-head')?.append(badge);
      } else if (!hasD && badge) {
        badge.remove();
      }
    }
  };

  anchorPillBtn.addEventListener('click', () => {
    pendingAnchorId = null;
    state.selectedAnchor = null;
    syncAnchorPill();
    syncDraftStore();
  });
  annInput.addEventListener('input', syncDraftStore);
  noteInput.addEventListener('input', syncDraftStore);

  const flushPendingDraftIfNeeded = async () => {
    const draft = annInput.value.trim();
    if (!draft) return false;
    const saved = await mutateAnnotation(
      { action: 'create', target: rawTarget, body: draft, ...(pendingAnchorId ? { anchor: pendingAnchorId } : {}) },
      { silentRender: true },
    );
    if (saved) {
      annInput.value = '';
      pendingAnchorId = null;
      state.selectedAnchor = null;
      syncAnchorPill();
      syncDraftStore();
      showStudioToast('已自动保存未提交的批注草稿并更新状态', { tone: 'emerald' });
    }
    return saved;
  };

  const handleStatusCommit = async (stKey, andAdvance = false) => {
    if (!state.writable) {
      showStudioToast('当前处于只读模式（--readonly），无法写入审阅结论。', { tone: 'warn' });
      return;
    }
    showDockError('');
    if (stKey === 'changes_requested') {
      const hasUnresolved = getTargetAnnotations(rawTarget).some(a => !a.resolved);
      if (!hasUnresolved && !noteInput.value.trim() && !annInput.value.trim()) {
        showDockError('请先写至少一条批注或在上方填写修改原因，再标为「需修改」');
        annInput.focus();
        return;
      }
    }
    await flushPendingDraftIfNeeded();
    const undoContext = {
      repoId: state.repoId,
      prevUid: item.uid,
      prevRawTarget: rawTarget,
      prevStatus: curDec.status || 'pending',
      prevNote: curDec.note || '',
      code: item.code || item.uid,
    };
    if (stKey === 'pending') {
      noteInput.value = '';
      state.drafts.delete(draftKey);
      await submitDecision(rawTarget, 'pending', '', false, undoContext);
      return;
    }
    await submitDecision(rawTarget, stKey, noteInput.value, andAdvance, undoContext);
  };

  const manualSignoffGroup = el('div', null, 'st-reader-dock-group');
  manualSignoffGroup.setAttribute('data-testid', 'reader-manual-signoff-group');
  const activeRepoKeyForDock = state.repoId || 'default';
  const openReturnsForDock = (
    Array.isArray(ensureCleanShellState(state).release?.returnSamplesByRepo?.[activeRepoKeyForDock])
      ? ensureCleanShellState(state).release.returnSamplesByRepo[activeRepoKeyForDock]
      : []
  ).filter(r => r && !r.resolved && r.status !== 'resolved' && r.status !== 'cancelled');
  const dockDocAnchor = el('div', null, 'st-reader-dock-doc-anchor');
  dockDocAnchor.setAttribute('data-testid', 'reader-dock-current-doc');
  dockDocAnchor.append(
    el('span', '当前文档：', 'st-muted-xs'),
    el('strong', itemHumanTitle, 'st-reader-dock-doc-title'),
  );
  manualSignoffGroup.append(dockDocAnchor);
  const signoffHeadRow = el('div', null, 'st-focus-card-head');
  const signoffLbl = el('div', '人工审阅结论与本地返工单', 'st-reader-dock-group-title');
  signoffLbl.title = GLOSSARY['review:statusRules']?.short || '';
  const reworkCountPill = el(
    'button',
    `本地返工清单 (${openReturnsForDock.length})`,
    `st-btn st-btn-xs ${openReturnsForDock.length > 0 ? 'st-btn-amber' : 'st-btn-ghost st-rework-empty-pill'}`,
  );
  if (openReturnsForDock.length === 0) {
    reworkCountPill.style.borderStyle = 'dashed';
    reworkCountPill.style.opacity = '0.78';
  }
  reworkCountPill.type = 'button';
  reworkCountPill.setAttribute('data-testid', 'reader-local-rework-count');
  reworkCountPill.title = '查看当前项目的本地人工返工退回单，支持复制交接或标为已处理';
  const reworkInlinePanel = el('div', null, 'st-reader-rework-inline-list');
  reworkInlinePanel.hidden = state.writable ? true : openReturnsForDock.length === 0;
  if (openReturnsForDock.length === 0) {
    reworkInlinePanel.append(el('div', '当前项目暂无未处理的本地返工单。', 'st-muted-xs'));
  } else {
    for (const ret of openReturnsForDock) {
      const rId = String(ret.returnId || ret.id || 'RET');
      const rStage = String(ret.targetCat || '待核定环节').trim();
      const rDoc = String(ret.sampleId || '').trim();
      const rDesc = String(ret.summary || ret.colleagueNote || '待上游修订').trim();
      const rItem = el('div', null, 'st-rework-inline-row');
      rItem.setAttribute('data-testid', 'reader-rework-inline-item');
      const metaRow = el('div', null, 'st-rework-inline-meta');
      metaRow.append(el('span', rStage, 'st-badge st-badge-amber'));
      if (rDoc && rDoc !== rStage) {
        metaRow.append(el('span', `文档：${rDoc}`, 'st-muted-xs'));
      }
      const bodyEl = el('div', rDesc, 'st-muted-xs');
      const actRow = el('div', null, 'st-rework-inline-actions');
      const rCopy = el('button', '复制', 'st-btn st-btn-xs');
      rCopy.type = 'button';
      rCopy.setAttribute('data-testid', 'reader-rework-copy-btn');
      rCopy.title = '复制该本地返工单（含目标环节、关联文档与问题描述）供人工交接';
      rCopy.addEventListener('click', async () => {
        const copyPayload = [
          '【本地返工单】',
          `目标环节：${rStage}`,
          ...(rDoc && rDoc !== rStage ? [`关联文档：${rDoc}`] : []),
          `问题描述：${rDesc}`,
        ].join('\n');
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(copyPayload);
          }
          showStudioToast('已复制本地返工单内容，可直接粘贴交接', { tone: 'emerald' });
        } catch {
          showStudioToast('已生成交接文本，请手动复制', { tone: 'amber' });
        }
      });
      const rResolve = el('button', '已处理', 'st-btn st-btn-xs');
      rResolve.type = 'button';
      rResolve.setAttribute('data-testid', 'reader-rework-resolve-btn');
      rResolve.disabled = appActions.isCleanReadOnlyConsumer();
      rResolve.addEventListener('click', async () => {
        try {
          const res = await apiJsonWithSilentCsrf('/api/studio/return-samples', {
            action: 'resolve',
            repo: state.repoId || undefined,
            returnId: rId,
          });
          if (Array.isArray(res?.returnSamples)) {
            ensureCleanShellState(state).release.returnSamplesByRepo[activeRepoKeyForDock] = res.returnSamples;
          }
          await appActions.silentRefreshRepoAndState({ refresh: true });
          showStudioToast('已标记该本地返工单为已处理', { tone: 'emerald' });
        } catch (err) {
          showStudioToast(err?.message || '更新返工状态失败', { tone: 'warn' });
        }
      });
      if (!appActions.isCleanReadOnlyConsumer() && state.writable && typeof appActions.openAnchorCollaborationSession === 'function') {
        const cleanRetId = normalizeCleanReturnId(rId);
        const rFix = el('button', '派智能体处理', 'st-btn st-btn-xs');
        rFix.type = 'button';
        rFix.setAttribute('data-testid', `reader-rework-fix-btn-${cleanRetId}`);
        rFix.setAttribute('data-dispatch', 'exec');
        rFix.addEventListener('click', () => {
          dispatchReturnSampleToAgent(ret, { repoId: state.repoId });
        });
        actRow.append(rFix);
      }
      actRow.append(rCopy, rResolve);
      rItem.append(metaRow, bodyEl, actRow);
      reworkInlinePanel.append(rItem);
    }
  }
  reworkCountPill.addEventListener('click', () => {
    reworkInlinePanel.hidden = !reworkInlinePanel.hidden;
  });
  signoffHeadRow.append(signoffLbl, reworkCountPill);
  manualSignoffGroup.append(signoffHeadRow, reworkInlinePanel);
  const signoffLegacySr = el('span', '审阅签收', 'st-sr-only');
  manualSignoffGroup.append(signoffLegacySr);
  const isEmbeddedInGraph = hostContext === 'graph';
  const statusSignoffBtns = [];
  if (state.writable) {
    for (const [stKey, tone, label, btnTitle] of [
      ['approved', 'emerald', '标为已通过', isEmbeddedInGraph ? '标记当前选中节点为已通过；如需按序逐篇签收，请点顶部「按推荐顺序审阅」' : '仅标记当前篇为已通过并停留在当前文档（如需签收并跳往下一待审文档，请点正文顶部「通过并审下一项 →」）'],
      ['reviewing', 'indigo', '标为审阅中', '作为阅读书签暂时搁置或标为正在梳理意见（写批注也会自动转入审阅中）'],
      ['changes_requested', 'amber', '需修改', '退回作者根据批注整改（需填写批注或说明）'],
      ['deferred', 'purple', '暂缓', '本轮不阻断，留待后续波次处理'],
      ['pending', 'zinc', '重置待审', '清除终态结论与备注，重置回待审状态'],
    ]) {
      const extraCls = stKey === 'approved' ? ' st-btn-approve-doc' : '';
      const b = el('button', null, `st-btn${extraCls}${eff === stKey ? ' is-active' : ''}`);
      b.type = 'button';
      b.title = btnTitle;
      b.disabled = !state.writable;
      b.append(createStatusDotNode(document, tone), el('span', label));
      b.addEventListener('click', () => handleStatusCommit(stKey, false));
      statusGroup.append(b);
      statusSignoffBtns.push(b);
    }
    noteInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') handleStatusCommit(curDec.status || eff, false);
    });
    const signoffHint = el(
      'div',
      isEmbeddedInGraph
        ? '上方按钮仅标记当前节点；点检视栏顶部「通过并审下一项 →」可签收并跳往下一待审文档。'
        : '上方按钮仅标记当前篇；顶部「通过并审下一项 →」会签收并自动跳往下一待审文档。',
      'st-muted-xs',
    );
    signoffHint.setAttribute('data-testid', 'reader-signoff-scope-hint');
    manualSignoffGroup.append(
      statusGroup,
      signoffHint,
      ...(staleNoteHintEl ? [staleNoteHintEl] : []),
      noteInput,
    );
  } else {
    const roLockNotice = el('div', '当前为只读浏览模式，已锁定签收与批注写入。', 'st-notice-banner is-info');
    roLockNotice.setAttribute('data-testid', 'reader-readonly-lock-notice');
    manualSignoffGroup.append(roLockNotice, ...(staleNoteHintEl ? [staleNoteHintEl] : []));
  }

  const suppressDuplicateGraphReworkBtn = isEmbeddedInGraph && appActions.isCleanShellActive();
  if (!isColleagueViewer && !suppressDuplicateGraphReworkBtn) {
    const returnUpstreamBtn = el('button', '记录本地返工单', 'st-btn st-btn-xs st-btn-amber st-reader-return-upstream-btn');
    returnUpstreamBtn.type = 'button';
    returnUpstreamBtn.disabled = false;
    returnUpstreamBtn.setAttribute('data-testid', 'reader-return-upstream-btn');
    returnUpstreamBtn.title = '记录问题至工作台本地返工清单供人工交接（只读模式下也可记录，绝不改动目标项目文件）';
    returnUpstreamBtn.addEventListener('click', () => {
      const prefillReason = [noteInput.value.trim(), annInput.value.trim()].filter(Boolean).join('；');
      appActions.openCrossRoleReworkDialog({
        defaultStage: 'clarify',
        defaultTargetLabel: itemHumanTitle,
        defaultReason: prefillReason,
      });
    });
    manualSignoffGroup.append(returnUpstreamBtn);
  }
  quickStatusRow.append(manualSignoffGroup);

  if (!isColleagueViewer && state.writable) {
    // P0-4 + B-P1-2: 折叠收纳次级「委托智能体自动改稿」（只读模式下隐藏，避免误导）
    const agentReviseGroup = el('details', null, 'st-reader-dock-group is-agent-group st-inline-files-fold');
    agentReviseGroup.setAttribute('data-testid', 'reader-agent-revise-group');
    agentReviseGroup.append(
      el('summary', '委托智能体自动改稿（可选）', 'st-reader-dock-group-title'),
      el('div', '填写下方批注或上方备注后，可交由本机智能体自动修改并展示变更对比。', 'st-muted-xs'),
    );
    const saveAndReviseBtn = el('button', '保存意见并由智能体修订', 'st-btn st-btn-xs');
    saveAndReviseBtn.type = 'button';
    saveAndReviseBtn.disabled = !state.writable;
    saveAndReviseBtn.setAttribute('data-dispatch', 'exec');
    saveAndReviseBtn.setAttribute('data-testid', 'reader-save-and-revise-btn');
    saveAndReviseBtn.title = '先将「需修改」审阅意见落盘到 reviews.json，再异步派发受控修订会话';
    saveAndReviseBtn.addEventListener('click', async () => {
      if (!state.writable) {
        showStudioToast('当前处于只读模式（--readonly），无法保存意见或派发修订。', { tone: 'warn' });
        return;
      }
      showDockError('');
      const hasUnresolved = getTargetAnnotations(rawTarget).some(a => !a.resolved);
      const pendingNote = noteInput.value.trim();
      const pendingAnn = annInput.value.trim();
      if (!hasUnresolved && !pendingNote && !pendingAnn) {
        showDockError('请先填写修改意见或批注，再点击「保存意见并由智能体修订」');
        annInput.focus();
        return;
      }
      await handleStatusCommit('changes_requested', false);
      const opinionSummary = [
        pendingNote ? `结论备注：${pendingNote}` : '',
        pendingAnn ? `新增批注：${pendingAnn}` : '',
        ...getTargetAnnotations(rawTarget).filter(a => !a.resolved).map(a => `待解决批注：${a.body}`),
      ].filter(Boolean).join('\n');
      const revisePath = String(item.path || rawTarget || '').trim();
      const isSourceScriptPath = /\.(?:mjs|cjs|js|jsx|ts|tsx|py|sh|bash|zsh|java|go|rb|rs|c|cc|cpp|h|hpp|cs|php|swift|kt|kts)$/i.test(revisePath);
      const reviseToolProfile = revisePath && !isSourceScriptPath ? 'doc_edit' : undefined;
      void appActions.openAnchorCollaborationSession({
        anchor: itemAnchor,
        dispatchTier: 'exec',
        ...(reviseToolProfile ? { toolProfile: reviseToolProfile } : {}),
        role: 'revise',
        title: `审阅修订：${itemHumanTitle}`,
        prompt: `请按已保存的审阅修改意见修订「${itemHumanTitle}」（${item.path || rawTarget}）：\n${opinionSummary || '请查阅该制品的最新审阅意见并完成修订。'}`,
        reviewTargets: [rawTarget],
        autoSend: true,
      });
    });
    agentReviseGroup.append(saveAndReviseBtn);
    if (!item.isMachineContract && typeof item.path === 'string' && item.path.endsWith('.md') && typeof appActions.openAnchorCollaborationSession === 'function') {
      const polishBtn = el('button', '润色中文表达', 'st-btn st-btn-xs');
      polishBtn.type = 'button';
      polishBtn.setAttribute('data-testid', 'reader-humanize-rewrite-btn');
      polishBtn.setAttribute('data-dispatch', 'exec');
      polishBtn.title = '调用中文表达润色流程，仅优化行文自然度与可读性，保留全部技术事实、术语、路径与编号';
      polishBtn.addEventListener('click', () => {
        const relPath = item.path || '';
        void appActions.openAnchorCollaborationSession({
          anchor: itemAnchor,
          dispatchTier: 'exec',
          toolProfile: 'doc_edit',
          role: 'build',
          title: `表达润色：${itemHumanTitle}`,
          prompt: `请按 shuorenhua / humanize-rewrite 口径对「${itemHumanTitle}」（文件：${relPath}）进行中文表达润色，去除翻译腔与 AI 腔，使行文自然清晰。\n硬边界约束：必须完整保留全部业务事实、技术术语、编号、代码片段、命令与路径，不删改合同字段，完成后展示 Diff 供确认。`,
          autoSend: false,
        });
      });
      agentReviseGroup.append(polishBtn);
    }
    quickStatusRow.append(agentReviseGroup);
  }

  const addAnnBtn = el('button', '＋ 添加批注（自动转入审阅中）', appActions.isCleanShellActive() ? 'st-btn' : 'st-btn st-btn-primary');
  addAnnBtn.type = 'button';
  addAnnBtn.style.marginTop = '4px';
  addAnnBtn.disabled = !state.writable;
  addAnnBtn.addEventListener('click', async () => {
    if (addAnnBtn.disabled) return;
    showDockError('');
    const val = annInput.value.trim();
    if (!val) {
      showDockError('请先填写批注内容后再提交。');
      annInput.focus();
      return;
    }
    const prevLabel = addAnnBtn.textContent;
    addAnnBtn.disabled = true;
    addAnnBtn.textContent = '提交中…';
    try {
      const ok = await mutateAnnotation({
        action: 'create',
        target: rawTarget,
        body: val,
        ...(pendingAnchorId ? { anchor: pendingAnchorId } : {}),
      }, { silentRender: true });
      if (ok) {
        if (appActions.shouldShowFirstRunOnboarding() && !state.onboardingAutoCollapsed) {
          state.onboardingAutoCollapsed = true;
          appActions.syncFirstRunOnboardingBar();
        }
        annInput.value = '';
        pendingAnchorId = null;
        state.selectedAnchor = null;
        syncAnchorPill();
        syncDraftStore();
        appActions.updateTopbarSummary();
        if (appActions.isCleanShellActive()) appActions.renderCleanRightProgressRail();
        appActions.renderActiveTab();
      }
    } finally {
      if (addAnnBtn.isConnected) {
        addAnnBtn.textContent = prevLabel;
        addAnnBtn.disabled = !state.writable;
      }
    }
  });

  if (anns.length > 0) {
    const annListEl = el('div', null, 'st-ann-list');
    annListEl.setAttribute('data-testid', 'review-annotations-list');
    const orderedAnns = [...anns].reverse();
    for (const a of orderedAnns) {
      const row = el('div', null, `st-ann-item${a.resolved ? ' is-resolved' : ''}`);
      const head = el('div', null, 'st-repo-opt-head');
      const headLeft = el('div', null, 'st-graph-controls');
      headLeft.append(
        createStatusDotNode(document, a.resolved ? 'emerald' : 'indigo'),
        el('span', a.resolved ? '已解决' : '待解决', 'st-muted-xs'),
      );
      if (a.anchor) {
        const ancBtn = el('button', '定位章节', 'st-ann-anchor-btn');
        ancBtn.type = 'button';
        ancBtn.dataset.savedAnchorId = String(a.anchor);
        ancBtn.addEventListener('click', () => {
          const bodyDivRef = getBodyDiv();
          if (!bodyDivRef) return;
          const targetHeading = bodyDivRef.querySelector(`#${CSS.escape(a.anchor)}`)
            || [...bodyDivRef.querySelectorAll('.st-prose-heading')].find(h => String(h.id || '').endsWith(`-${a.anchor}`));
          if (targetHeading) {
            bodyDivRef.querySelectorAll('.is-anchor-hit').forEach(x => x.classList.remove('is-anchor-hit'));
            targetHeading.classList.add('is-anchor-hit');
            targetHeading.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        });
        headLeft.append(ancBtn);
      } else {
        headLeft.append(el('span', '全文批注', 'st-muted-xs'));
      }
      head.append(
        headLeft,
        state.writable
          ? (() => {
              const g = el('div', null, 'st-graph-controls');
              const tBtn = el('button', a.resolved ? '重新打开' : '标为已解决', 'st-btn');
              tBtn.type = 'button';
              tBtn.disabled = !state.writable;
              tBtn.addEventListener('click', () => mutateAnnotation({ action: 'toggle', id: a.id }));
              const dBtn = el('button', '删除', 'st-btn');
              dBtn.type = 'button';
              dBtn.disabled = !state.writable;
              dBtn.addEventListener('click', () => mutateAnnotation({ action: 'delete', id: a.id }));
              g.append(tBtn, dBtn);
              return g;
            })()
          : el('span', '只读视图', 'st-muted-xs'),
      );
      row.append(head, el('div', a.body, ''));
      annListEl.append(row);
    }
    annBox.append(annListEl);
  }
  if (state.writable) {
    annBox.append(anchorPillBtn, annInput, guardErrEl, addAnnBtn);
    dockCol.append(quickStatusRow, annBox);
  } else if (anns.length > 0) {
    dockCol.append(quickStatusRow, annBox);
  } else {
    dockCol.append(quickStatusRow);
  }

  return {
    dockCol,
    statusSignoffBtns,
    handleStatusCommit,
    refreshAnchorsAfterDocLoad: () => {
      if (pendingAnchorId) {
        pendingAnchorLabel = resolveHeadingLabelByAnchor(pendingAnchorId);
        syncAnchorPill();
      }
      dockCol.querySelectorAll('.st-ann-anchor-btn[data-saved-anchor-id]').forEach(btn => {
        const resolved = resolveHeadingLabelByAnchor(btn.dataset.savedAnchorId);
        btn.textContent = resolved ? `定位：${resolved}` : '定位关联章节';
      });
    },
    selectHeadingAnchor: hitAnchorId => {
      if (!state.writable) return;
      pendingAnchorId = hitAnchorId;
      pendingAnchorLabel = resolveHeadingLabelByAnchor(hitAnchorId);
      syncAnchorPill();
      syncDraftStore();
      annInput.focus();
    },
  };
}
