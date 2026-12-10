// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027

/**
 * 入口 ①（对话 / SOP 逆推）只读预演卡片、行内微调与二步隔离草稿写入确认栏。
 */

import { createStatusBadgeNode, createStatusDotNode } from '../tri-shell-state.mjs';
import {
  createDomHelpers,
  detectSopPreviewStepCount,
  parseStructuredPreviewCards,
  resetWorkbenchScrollTop,
  sanitizePreviewLineForHumans,
  sanitizeRolePhraseForHumans,
} from './shared.mjs';

export function renderSopReversePreviewCard(doc, state, opts, { scannedFiles, selectedDocDisplayTitle }) {
  const { mk, badge } = createDomHelpers(doc);
  const { repoId, writable, apiJson, onStateChange, onRefreshRepo, onToast } = opts;

  const pv = state.wbSopPreview;
  const selectedDocsMeta = state.wbSopSelectedPaths
    .map(p => scannedFiles.find(x => x.path === p))
    .filter(Boolean);
  const pvDisplayTitle = selectedDocsMeta.length > 1
    ? `${selectedDocsMeta[0].displayTitle} 等 ${selectedDocsMeta.length} 份文档聚合提取`
    : (selectedDocDisplayTitle || pv.title || '候选需求草稿');
  const detectedStepCount = detectSopPreviewStepCount(pv);
  const cleanedStories = (pv.userStories || []).map(us => ({
    ...us,
    cleanTitle: sanitizePreviewLineForHumans(
      String(us.title || '业务故事').replace(/^(?:US-CAND-[A-Za-z0-9_-]+\s*[|：:]\s*)/i, ''),
      { stepCount: detectedStepCount },
    ) || '业务故事',
    cleanRole: sanitizeRolePhraseForHumans(us.role),
    cleanAction: sanitizePreviewLineForHumans(us.action || '待确认业务动作', { stepCount: detectedStepCount }),
    cleanValue: sanitizePreviewLineForHumans(us.value || '待确认业务价值', { stepCount: detectedStepCount }),
  }));
  const previewModel = pv.previewModel && typeof pv.previewModel === 'object' ? pv.previewModel : null;
  const storiesToRender = Array.isArray(previewModel?.userStories) && previewModel.userStories.length > 0
    ? previewModel.userStories.map(us => ({
        cleanTitle: us.title || '业务故事',
        cleanRole: us.role || '待补充角色',
        cleanAction: us.action || '待确认业务动作',
        cleanValue: us.value || '待确认业务价值',
        acceptanceCriteria: us.acceptanceCriteria || [],
      }))
    : cleanedStories;
  if (!state.wbSopPreviewItemEdits || typeof state.wbSopPreviewItemEdits !== 'object') {
    state.wbSopPreviewItemEdits = {};
  }
  if (!state.wbSopPreviewExcluded || typeof state.wbSopPreviewExcluded !== 'object') {
    state.wbSopPreviewExcluded = {};
  }
  let pendingConfirmCount = 0;
  for (const [usIdx, us] of storiesToRender.entries()) {
    for (const [fieldKey, defaultVal] of [
      [`us:${usIdx}:role`, `角色：${us.cleanRole || ''}`],
      [`us:${usIdx}:action`, `行动：${us.cleanAction || ''}`],
      [`us:${usIdx}:value`, `价值：${us.cleanValue || ''}`],
    ]) {
      if (state.wbSopPreviewExcluded[fieldKey]) continue;
      const effVal = Object.hasOwn(state.wbSopPreviewItemEdits, fieldKey)
        ? state.wbSopPreviewItemEdits[fieldKey]
        : defaultVal;
      if (/待确认|待补充/.test(String(effVal || ''))) pendingConfirmCount += 1;
    }
  }
  const cleanOpenQuestions = (pv.openQuestions || [])
    .map(q => sanitizePreviewLineForHumans(q, { stepCount: detectedStepCount }))
    .filter(Boolean);
  const hasAnyUserDisposition = Object.keys(state.wbSopPreviewItemEdits).length > 0
    || Object.values(state.wbSopPreviewExcluded).some(Boolean);
  const isIncompleteDraft = Boolean(
    !pv.validation?.ok
    || pendingConfirmCount > 0
    || (cleanOpenQuestions.length > 0 && !hasAnyUserDisposition)
    || detectedStepCount === 0,
  );
  const pvCard = mk('div', null, 'st-card st-wb-panel-card st-sop-preview-card st-sop-workspace-card');
  pvCard.setAttribute('data-testid', 'sop-preview-result-card');
  const pvHead = mk('div', null, 'st-wb-card-head st-sop-card-fixed-head');
  const statusLabel = !pv.validation?.ok
    ? '待补全'
    : (pendingConfirmCount > 0
      ? `含 ${pendingConfirmCount} 项待确认（已标黄）`
      : (isIncompleteDraft ? '初步提取完成（含待确认项）' : '全部条目已核对'));
  const statusTone = isIncompleteDraft ? 'amber' : 'emerald';
  const pvHeadLeft = mk('div', null, 'st-sop-head-title-col');
  pvHeadLeft.append(
    mk('h3', `预演结果：${pvDisplayTitle}`, 'st-wb-h3'),
    mk(
      'span',
      '当前仅内存预演（原文件夹零改动）：可直接微调或剔除条目，确认后将写入隔离草稿区，不改动原始文档。',
      'st-muted-xs',
    ),
  );
  const pvHeadRight = mk('div', null, 'st-graph-controls');
  const pvScrollBody = mk('div', null, 'st-sop-scroll-body');
  let jumpPendingBtn = null;
  if (pendingConfirmCount > 0) {
    jumpPendingBtn = mk('button', `定位待确认项 (${pendingConfirmCount}) ↓`, 'st-btn st-btn-xs st-btn-amber');
    jumpPendingBtn.type = 'button';
    jumpPendingBtn.setAttribute('data-testid', 'sop-jump-pending-btn');
    jumpPendingBtn.addEventListener('click', () => {
      const targetRow = pvCard.querySelector?.('.st-sop-review-row.is-pending-confirm');
      if (targetRow) {
        // A-P1-03: 仅滚动内层预演列表容器，绝不上卷外层 #st-main-canvas 顶走顶部安全退出横幅
        if (typeof pvScrollBody.getBoundingClientRect === 'function' && typeof targetRow.getBoundingClientRect === 'function') {
          const bodyRect = pvScrollBody.getBoundingClientRect();
          const rowRect = targetRow.getBoundingClientRect();
          const nextTop = pvScrollBody.scrollTop + (rowRect.top - bodyRect.top) - Math.max(16, (bodyRect.height - rowRect.height) / 2);
          pvScrollBody.scrollTop = Math.max(0, nextTop);
        }
        targetRow.querySelector?.('textarea, input')?.focus?.({ preventScroll: true });
      }
    });
    pvHeadRight.append(jumpPendingBtn);
  }
  const statusBadgeEl = createStatusBadgeNode(doc, statusLabel, statusTone, { withDot: true });
  statusBadgeEl.setAttribute('data-testid', 'sop-preview-status-badge');
  pvHeadRight.append(statusBadgeEl);
  pvHead.append(pvHeadLeft, pvHeadRight);
  pvCard.append(pvHead);

  const sanitizeOpts = { stepCount: detectedStepCount };
  const cols = mk('div', null, 'st-sop-preview-flow');
  let pendingHintSpan = null;
  let openQuestionsBoxEl = null;
  let enterWriteBtnRef = null;
  const syncLivePendingSummary = () => {
    const rem = pvCard.querySelectorAll ? pvCard.querySelectorAll('.st-sop-review-row.is-pending-confirm').length : 0;
    if (jumpPendingBtn) {
      jumpPendingBtn.hidden = rem === 0;
      if (rem > 0) jumpPendingBtn.textContent = `定位待确认项 (${rem}) ↓`;
    }
    if (statusBadgeEl) {
      const nextTone = rem > 0 ? 'amber' : 'emerald';
      const nextText = rem > 0 ? `含 ${rem} 项待确认（已标黄）` : '全部条目已核对';
      statusBadgeEl.className = `st-badge st-badge-${nextTone}`;
      const nextLblSpan = doc.createElement('span');
      nextLblSpan.textContent = nextText;
      statusBadgeEl.replaceChildren(createStatusDotNode(doc, nextTone), nextLblSpan);
    }
    if (openQuestionsBoxEl) {
      openQuestionsBoxEl.hidden = rem === 0;
    }
    if (enterWriteBtnRef && writable) {
      enterWriteBtnRef.className = rem === 0 ? 'st-btn st-btn-install-cta' : 'st-btn st-btn-amber';
    }
    if (pendingHintSpan) {
      pendingHintSpan.textContent = rem > 0
        ? `含 ${rem} 项标黄待确认，核对后可写入隔离草稿`
        : '全部条目已核对，可写入隔离草稿（不改动原文件夹）';
    }
  };

  const renderEditableBulletRow = (itemKey, defaultText) => {
    const excluded = Boolean(state.wbSopPreviewExcluded[itemKey]);
    const currentText = Object.hasOwn(state.wbSopPreviewItemEdits, itemKey)
      ? state.wbSopPreviewItemEdits[itemKey]
      : defaultText;
    const needsConfirm = !excluded && /待确认|待补充/.test(String(currentText || ''));
    const li = mk('li', null, `st-sop-review-row${excluded ? ' is-excluded' : ''}${needsConfirm ? ' is-pending-confirm' : ''}`);
    const keepCb = mk('input');
    keepCb.type = 'checkbox';
    keepCb.checked = !excluded;
    keepCb.setAttribute('aria-label', '保留该候选条目');
    keepCb.setAttribute('data-testid', 'sop-preview-item-toggle');
    keepCb.addEventListener('change', () => {
      state.wbSopPreviewExcluded[itemKey] = !keepCb.checked;
      onStateChange();
    });
    const textInp = mk('textarea', currentText, 'st-textarea st-sop-inline-edit-input');
    textInp.rows = String(currentText || '').length > 42 ? 2 : 1;
    textInp.value = currentText;
    textInp.disabled = excluded;
    textInp.setAttribute('data-testid', 'sop-preview-item-input');
    const pBadge = badge('待确认（请补充）', 'amber');
    pBadge.title = '在左侧文本框填入具体角色或业务价值后即可消黄确认';
    pBadge.hidden = !needsConfirm;
    textInp.addEventListener('input', () => {
      state.wbSopPreviewItemEdits[itemKey] = textInp.value;
      const stillPending = !excluded && /待确认|待补充/.test(String(textInp.value || ''));
      li.classList?.toggle?.('is-pending-confirm', stillPending);
      pBadge.hidden = !stillPending;
      syncLivePendingSummary();
    });
    li.append(keepCb, textInp, pBadge);
    return li;
  };

  if (selectedDocsMeta.length > 1) {
    const sourceBar = mk('div', null, 'st-sop-source-summary');
    sourceBar.append(
      mk('span', `已按 ${selectedDocsMeta.length} 份来源文档分组提取：`, 'st-muted-xs'),
      ...selectedDocsMeta.map(d => badge(d.displayTitle, 'zinc')),
    );
    pvScrollBody.append(sourceBar);
  }

  const c1 = mk('div', null, 'st-wb-subcard');
  c1.append(mk('h4', '1. 业务需求候选（按来源分组）', 'st-wb-h4'));
  const reqSections = Array.isArray(previewModel?.reqSections) && previewModel.reqSections.length > 0
    ? previewModel.reqSections
    : parseStructuredPreviewCards(
        pv.requirementMarkdown,
        [{ title: pvDisplayTitle, items: ['已从源文档提取业务需求草稿'] }],
        sanitizeOpts,
      ).filter(sec => sec.items.length > 0 && !/\.md$/i.test(sec.title));
  for (const [secIdx, sec] of reqSections.slice(0, 8).entries()) {
    if (!Array.isArray(sec.items) || sec.items.length === 0) continue;
    const box = mk('div', null, 'st-wb-story-item');
    const secHead = mk('div', null, 'st-focus-card-head');
    secHead.append(mk('strong', sec.title));
    if (sec.sourcePath && sec.sourcePath.replace(/\.[^.]+$/, '') !== sec.title) {
      secHead.append(badge(`文件：${sec.sourcePath}`, 'zinc'));
    }
    box.append(secHead);
    const ul = mk('ul', null, 'st-sop-review-list');
    for (const [itemIdx, item] of sec.items.slice(0, 8).entries()) {
      ul.append(renderEditableBulletRow(`req:${secIdx}:${itemIdx}`, item));
    }
    box.append(ul);
    c1.append(box);
  }

  const c2 = mk('div', null, 'st-wb-subcard');
  c2.append(mk('h4', '2. 涉及角色与业务诉求', 'st-wb-h4'));
  for (const [usIdx, us] of storiesToRender.entries()) {
    const uBox = mk('div', null, 'st-wb-story-item');
    uBox.append(mk('strong', us.cleanTitle));
    const kvList = mk('ul', null, 'st-sop-review-list');
    kvList.append(
      renderEditableBulletRow(`us:${usIdx}:role`, `角色：${us.cleanRole}`),
      renderEditableBulletRow(`us:${usIdx}:action`, `行动：${us.cleanAction}`),
      renderEditableBulletRow(`us:${usIdx}:value`, `价值：${us.cleanValue}`),
    );
    for (const [acIdx, ac] of (us.acceptanceCriteria || []).entries()) {
      const cleanAc = sanitizePreviewLineForHumans(ac, sanitizeOpts);
      if (cleanAc) kvList.append(renderEditableBulletRow(`us:${usIdx}:ac:${acIdx}`, `规则：${cleanAc}`));
    }
    uBox.append(kvList);
    c2.append(uBox);
  }
  if ((pv.openQuestions || []).length > 0) {
    const oq = mk('div', null, 'st-wb-open-q');
    oq.hidden = pendingConfirmCount === 0;
    oq.append(mk('strong', '待确认问题'));
    for (const q of pv.openQuestions) {
      const cleanQ = sanitizePreviewLineForHumans(q, sanitizeOpts);
      if (cleanQ) oq.append(mk('div', `• ${cleanQ}`, 'st-muted-xs'));
    }
    openQuestionsBoxEl = oq;
    c2.append(oq);
  }

  const c3 = mk('div', null, 'st-wb-subcard');
  c3.append(mk('h4', '3. 验收核对场景（前提 / 动作 / 预期）', 'st-wb-h4'));
  const scenSections = Array.isArray(previewModel?.scenSections) && previewModel.scenSections.length > 0
    ? previewModel.scenSections
    : parseStructuredPreviewCards(
        pv.scenariosMarkdown,
        [{ title: '基础业务验收场景', items: ['请结合业务边界补充前提条件与预期结果'] }],
        sanitizeOpts,
      ).filter(sec => sec.items.length > 0);
  for (const [secIdx, sec] of scenSections.slice(0, 8).entries()) {
    if (!Array.isArray(sec.items) || sec.items.length === 0) continue;
    const box = mk('div', null, 'st-wb-story-item');
    box.append(mk('strong', sec.title));
    const ul = mk('ul', null, 'st-sop-review-list');
    for (const [itemIdx, item] of sec.items.slice(0, 8).entries()) {
      ul.append(renderEditableBulletRow(`scen:${secIdx}:${itemIdx}`, item));
    }
    box.append(ul);
    c3.append(box);
  }

  cols.append(c1, c2, c3);
  pvScrollBody.append(cols);

  // 底层工程原始文本折叠在诊断区，不打扰业务用户阅读
  const rawFold = mk('details', null, 'st-inline-files-fold st-sop-raw-fold');
  rawFold.setAttribute('data-testid', 'sop-raw-diagnostics-fold');
  rawFold.append(mk('summary', '展开技术诊断（原始扫描草稿与溯源摘要，可选）'));
  const rawBody = mk('div', null, 'st-wb-section-stack');
  if (pv.engine) {
    rawBody.append(mk('div', `解析方式：${pv.engine}`, 'st-muted-xs'));
  }
  const diagReq = pv.rawDiagnostics?.requirementMarkdown || pv.requirementMarkdown;
  const diagScen = pv.rawDiagnostics?.scenariosMarkdown || pv.scenariosMarkdown;
  if (diagReq) {
    rawBody.append(mk('div', '原始需求草稿全文：', 'st-muted-xs'), mk('pre', diagReq, 'st-wb-pre'));
  }
  if (diagScen) {
    rawBody.append(mk('div', '原始验收场景全文：', 'st-muted-xs'), mk('pre', diagScen, 'st-wb-pre'));
  }
  rawFold.append(rawBody);
  pvScrollBody.append(rawFold);
  pvCard.append(pvScrollBody);

  // P0-2: 吸底固定单行操作条（左次右主，保留底部留白，1440x900 首屏免滚直达）
  if (!state.wbSopWriteStepOpen) {
    const readonlyBar = mk('div', null, 'st-wb-hitl-bar st-sop-action-footer');
    readonlyBar.setAttribute('data-testid', 'sop-readonly-action-bar');
    const leftGroup = mk('div', null, 'st-sop-footer-left');
    const rightGroup = mk('div', null, 'st-sop-footer-right');

    const changeDocBtn = mk('button', '重新选择文档', 'st-btn');
    changeDocBtn.type = 'button';
    changeDocBtn.setAttribute('data-testid', 'sop-change-doc-btn');
    changeDocBtn.addEventListener('click', () => {
      state.wbSopFormCollapsed = false;
      state.wbSopWriteStepOpen = false;
      state.wbSopDiscardConfirmOpen = false;
      onStateChange();
      resetWorkbenchScrollTop(doc);
    });

    const performDiscard = () => {
      state.wbSopPreview = null;
      state.wbSopFormCollapsed = false;
      state.wbSopWriteStepOpen = false;
      state.wbSopDiscardConfirmOpen = false;
      state.wbSopHitl = false;
      state.wbSopSelectedPaths = [];
      state.wbSopInputPath = '';
      state.wbSopUserCleared = true;
      state.wbSopPreviewItemEdits = {};
      state.wbSopPreviewExcluded = {};
      onToast?.('已放弃本次预演，未写入任何本地文件，原始文件夹零改动。', { tone: 'emerald' });
      onStateChange();
      resetWorkbenchScrollTop(doc);
    };

    const discardBtn = mk(
      'button',
      state.wbSopDiscardConfirmOpen ? '再次点击确认放弃修改' : '放弃本次预演',
      state.wbSopDiscardConfirmOpen ? 'st-btn st-btn-amber' : 'st-btn',
    );
    discardBtn.type = 'button';
    discardBtn.setAttribute('data-testid', 'sop-discard-preview-btn');
    discardBtn.addEventListener('click', () => {
      const hasUnsavedNow = Object.keys(state.wbSopPreviewItemEdits || {}).length > 0
        || Object.values(state.wbSopPreviewExcluded || {}).some(Boolean);
      if (hasUnsavedNow && !state.wbSopDiscardConfirmOpen) {
        state.wbSopDiscardConfirmOpen = true;
        onToast?.('您已在预演中微调条目；再次点击「放弃本次预演」即可清空并返回。', { tone: 'amber' });
        onStateChange();
        return;
      }
      performDiscard();
    });
    leftGroup.append(discardBtn, changeDocBtn);

    const enterWriteBtn = mk(
      'button',
      '确认写入隔离草稿 →',
      !writable ? 'st-btn' : (isIncompleteDraft ? 'st-btn st-btn-amber' : 'st-btn st-btn-install-cta'),
    );
    enterWriteBtnRef = enterWriteBtn;
    if (pendingConfirmCount > 0) {
      pendingHintSpan = mk('span', `含 ${pendingConfirmCount} 项标黄待确认，核对后可写入隔离草稿`, 'st-muted-xs');
      rightGroup.append(pendingHintSpan);
    } else if (isIncompleteDraft) {
      pendingHintSpan = mk('span', '核对后可写入隔离草稿（不改动原文件夹）', 'st-muted-xs');
      rightGroup.append(pendingHintSpan);
    }
    enterWriteBtn.type = 'button';
    enterWriteBtn.setAttribute('data-testid', 'sop-enter-write-step-btn');
    enterWriteBtn.disabled = !writable;
    enterWriteBtn.addEventListener('click', () => {
      state.wbSopWriteStepOpen = true;
      state.wbSopDiscardConfirmOpen = false;
      state.wbSopHitl = false;
      onStateChange();
    });
    if ((pv.writtenPaths || []).length > 0) {
      rightGroup.append(badge(`已写入 ${(pv.writtenPaths || []).length} 份候选草稿`, 'emerald'));
    }
    rightGroup.append(enterWriteBtn);
    readonlyBar.append(leftGroup, rightGroup);
    pvCard.append(readonlyBar);
  } else {
    const writeBox = mk('div', null, 'st-wb-hitl-bar st-sop-write-confirm-step st-sop-action-footer');
    writeBox.setAttribute('data-testid', 'sop-write-confirm-step');
    writeBox.append(
      mk('strong', '第二步：确认将核对后的候选需求草稿写入项目草稿目录'),
      mk('div', '说明：原始文档保持只读不修改；确认后将保留你的行内微调与勾选剔除结果，仅在项目草稿子目录（artifacts/user-stories/）中新建候选文件。', 'st-muted-xs'),
    );
    const chkWrap = mk('label', null, 'st-wb-check-label');
    const chk = mk('input');
    chk.type = 'checkbox';
    chk.id = 'st-wb-sop-hitl';
    chk.checked = Boolean(state.wbSopHitl);
    chk.disabled = !writable;
    chk.addEventListener('change', () => {
      state.wbSopHitl = chk.checked;
      onStateChange();
    });
    chkWrap.append(chk, mk('span', '我已核对预演内容，确认在项目草稿目录中新建候选需求文件（原文档只读不动）'));

    const stepBtns = mk('div', null, 'st-wb-action-bar');
    const cancelWriteBtn = mk('button', '取消，返回只读预演', 'st-btn');
    cancelWriteBtn.type = 'button';
    cancelWriteBtn.setAttribute('data-testid', 'sop-cancel-write-step-btn');
    cancelWriteBtn.addEventListener('click', () => {
      state.wbSopWriteStepOpen = false;
      state.wbSopHitl = false;
      onStateChange();
    });
    const writeBtn = mk('button', state.wbSopWriting ? '正在写入候选草稿…' : '确认写入候选草稿', 'st-btn st-btn-emerald');
    writeBtn.type = 'button';
    writeBtn.id = 'st-wb-sop-write-btn';
    writeBtn.disabled = !writable || !state.wbSopHitl || Boolean(state.wbSopWriting);
    writeBtn.addEventListener('click', async () => {
      state.wbSopWriting = true;
      onStateChange();
      try {
        const csrf = await apiJson('/api/studio/driver/csrf', { headers: { 'X-Studio-Request': '1' } });
        const excludedKeys = Object.keys(state.wbSopPreviewExcluded || {}).filter(k => Boolean(state.wbSopPreviewExcluded[k]));
        const payload = {
          repo: repoId,
          candidateId: state.wbSopCandidateId,
          reqId: state.wbSopReqId,
          writeToRepo: true,
          csrfToken: csrf.token,
          hitlConfirmed: true,
          candidateEdits: state.wbSopPreviewItemEdits || {},
          excludedKeys,
        };
        if (state.wbSopInputMode === 'repo_file') {
          payload.inputPath = state.wbSopSelectedPaths[0] || state.wbSopInputPath;
          if (state.wbSopSelectedPaths.length > 1) {
            payload.inputPaths = state.wbSopSelectedPaths;
          }
        } else {
          payload.rawMarkdown = state.wbSopRawMarkdown;
        }
        const written = await apiJson('/api/studio/workbench/sop-reverse', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        state.wbSopPreview = written;
        state.wbSopWriteStepOpen = false;
        onToast?.(`已写入 ${(written.writtenPaths || []).length} 份候选需求草稿（原文件未修改）`, { tone: 'emerald' });
        await onRefreshRepo?.();
      } catch (err) {
        onToast?.(err?.message || '写入失败', { tone: 'warn' });
      } finally {
        state.wbSopWriting = false;
        onStateChange();
      }
    });
    stepBtns.append(cancelWriteBtn, writeBtn);
    writeBox.append(chkWrap, stepBtns);
    if ((pv.writtenPaths || []).length > 0) {
      writeBox.append(badge(`已写入 ${(pv.writtenPaths || []).length} 份候选草稿`, 'emerald'));
    }
    pvCard.append(writeBox);
  }
  return pvCard;
}
