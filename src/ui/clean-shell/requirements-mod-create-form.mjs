// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 需求台账新建条目与提交前查重比对表单组件

import {
  formatEntityHoverTooltip,
  formatHumanStatus,
  humanizeDocumentBaseTitle,
} from '../../human-semantic-summary.mjs';
import { createDom } from './shared-dom.mjs';
import { normalizeRequirementsPayload } from './requirements-mod-shared.mjs';
import { setActiveStage2Drawer } from './requirements-mod-drawer-host.mjs';

export function renderRequirementsCreateForm(doc, {
  rq,
  payload = null,
  curRepoId,
  snap = null,
  writable,
  isUnconfRepo,
  apiJson = null,
  apiPost,
  onToast,
  onCopyText,
  onRefreshRepo,
  triggerLoadRequirements,
  remountRequirementsIfActive,
}) {
  const { mk, badge, testBtn } = createDom(doc);
  const formCard = mk('section', null, 'st-card st-wb-panel-card st-req-form-card');
  formCard.setAttribute('data-testid', 'req-create-form');
  const writeDestLabel = !writable
    ? '只读模式（生成转交 Markdown，不改文件）'
    : (isUnconfRepo
      ? '保存位置：本机工作台隔离台账（原目录保持只读）'
      : '保存位置：当前项目需求台账');
  const formHead = mk('div', null, 'st-focus-card-head');
  formHead.append(
    mk('h3', '新增需求条目（切换页签草稿自动保留）', 'st-wb-h3'),
    badge(writeDestLabel, isUnconfRepo || !writable ? 'amber' : 'emerald'),
  );
  formCard.append(formHead);

  const catRow = mk('div', null, 'st-graph-controls');
  catRow.append(mk('span', '诉求属性：', 'st-muted-xs'));
  const catSeg = mk('div', null, 'st-segmented-control');
  for (const [cKey, cLbl] of [['business', '业务场景诉求'], ['technical', '工程与技术能力'], ['hybrid', '混合诉求']]) {
    const cb = mk('button', cLbl, `st-seg-btn${rq.draftForm.category === cKey ? ' is-active' : ''}`);
    cb.type = 'button';
    cb.setAttribute('data-req-category', cKey);
    cb.addEventListener('click', () => {
      rq.draftForm.category = cKey;
      remountRequirementsIfActive();
    });
    catSeg.append(cb);
  }
  catRow.append(catSeg);
  formCard.append(catRow);

  const mkField = (labelTxt, testId, val, multiline = false, ph = '') => {
    const box = mk('label', null, 'st-field');
    box.append(mk('span', labelTxt, 'st-field-label'));
    const inp = mk(multiline ? 'textarea' : 'input', null, multiline ? 'st-textarea' : 'st-input');
    if (multiline) inp.rows = 2;
    inp.value = val || '';
    inp.placeholder = ph;
    inp.setAttribute('data-testid', testId);
    inp.setAttribute('data-preserve-focus', testId);
    box.append(inp);
    return { box, inp };
  };

  const fTitle = mkField('需求标题 *', 'req-input-title', rq.draftForm.title, false, '例如：支持工单明细按部门导出周报');
  fTitle.inp.addEventListener('input', () => { rq.draftForm.title = fTitle.inp.value; });

  const fQ = mkField('待确认项（若有未定边界）', 'req-input-questions', rq.draftForm.pendingQuestions, false, '暂无待确认项可留空');
  fQ.inp.addEventListener('input', () => { rq.draftForm.pendingQuestions = fQ.inp.value; });

  const fQuote = mkField('用户原话 *', 'req-input-quote', rq.draftForm.quote, true, '保留说话人原话，避免过早压缩失真…');
  fQuote.inp.addEventListener('input', () => { rq.draftForm.quote = fQuote.inp.value; });

  const fCtx = mkField('问题处境（何时/遇到什么阻碍）', 'req-input-context', rq.draftForm.context, true, '当前业务操作时的痛点或前置条件…');
  fCtx.inp.addEventListener('input', () => { rq.draftForm.context = fCtx.inp.value; });

  const fOut = mkField('期望结果（交付完变成什么样）', 'req-input-outcome', rq.draftForm.outcome, true, '完成后用户可见的可验收结果…');
  fOut.inp.addEventListener('input', () => { rq.draftForm.outcome = fOut.inp.value; });

  const reqMeta = payload?.requirementMeta || null;
  const allowedStatuses = Array.isArray(reqMeta?.allowedStatuses) && reqMeta.allowedStatuses.length > 0
    ? reqMeta.allowedStatuses
    : ['planned', 'active', 'accepted', 'verified', 'done', 'deprecated'];
  const effectiveStatus = rq.draftForm.status && allowedStatuses.includes(rq.draftForm.status)
    ? rq.draftForm.status
    : (reqMeta?.defaultStatus && allowedStatuses.includes(reqMeta.defaultStatus)
      ? reqMeta.defaultStatus
      : allowedStatuses[0]);
  rq.draftForm.status = effectiveStatus;

  const metaRow = mk('div', null, 'grid-2');
  const statusBox = mk('label', null, 'st-field');
  statusBox.append(mk('span', '初始生命周期状态 *', 'st-field-label'));
  const statusSel = mk('select', null, 'st-select');
  statusSel.setAttribute('data-testid', 'req-input-status');
  for (const stVal of allowedStatuses) {
    const opt = mk('option', formatHumanStatus(stVal) || stVal);
    opt.value = stVal;
    if (stVal === effectiveStatus) opt.selected = true;
    statusSel.append(opt);
  }
  statusSel.addEventListener('change', () => {
    rq.draftForm.status = statusSel.value;
  });
  statusBox.append(statusSel);

  const customIdHint = reqMeta?.nextAutoId
    ? `留空自动分配（下一可用：${reqMeta.nextAutoId}）`
    : '留空将按现有编号规则自动顺延';
  const fCustomId = mkField('需求编号（留空自动分配）', 'req-input-custom-id', rq.draftForm.customId, false, customIdHint);
  fCustomId.inp.addEventListener('input', () => { rq.draftForm.customId = fCustomId.inp.value; });
  metaRow.append(statusBox, fCustomId.box);

  const rowTopFields = mk('div', null, 'grid-2');
  rowTopFields.append(fTitle.box, fQ.box);
  const rowAreaFields = mk('div', null, 'grid-2');
  rowAreaFields.append(fQuote.box, fOut.box);
  formCard.append(metaRow, rowTopFields, rowAreaFields, fCtx.box);

  if (reqMeta?.nextAutoId || reqMeta?.idPattern) {
    const ruleDet = mk('details', null, 'st-page-diagnostics-fold');
    ruleDet.setAttribute('data-testid', 'req-id-rule-preview');
    ruleDet.setAttribute('data-preserve-key', 'req-id-rule-preview');
    ruleDet.append(mk(
      'summary',
      reqMeta?.nextAutoId
        ? `自动编号预览：${reqMeta.nextAutoId}（留空将自动按规则递增，点击查看正则）`
        : '编号规则与下一自动编号说明（留空将自动按规则递增）',
    ));
    const rBody = mk('div', null, 'st-page-diagnostics-body');
    rBody.append(
      mk('div', `下一自动可用编号：${reqMeta?.nextAutoId || '自动分配'}${reqMeta?.idPattern ? ` | 仓库编号正则：${reqMeta.idPattern}` : ''}`, 'st-muted-xs st-tabular'),
    );
    ruleDet.append(rBody);
    formCard.append(ruleDet);
  }

  const hasCheckedDedup = Boolean(rq.dedupResult);
  const actBar = mk('div', null, 'st-wb-action-bar');
  actBar.append(
    testBtn(
      rq.dedupLoading ? '查重比对中…' : '第一步：提交前查重比对（检索当前及关联项目）',
      'req-dedup-check-btn',
      'st-btn',
      async () => {
        if (typeof apiPost !== 'function') return;
        rq.dedupLoading = true;
        rq.createError = null;
        remountRequirementsIfActive();
        try {
          rq.dedupResult = await apiPost('/api/studio/requirements/dedup-check', {
            repo: curRepoId,
            title: rq.draftForm.title,
            rawQuote: rq.draftForm.quote,
            problemContext: rq.draftForm.context,
            expectedOutcome: rq.draftForm.outcome,
            quote: rq.draftForm.quote,
            context: rq.draftForm.context,
            outcome: rq.draftForm.outcome,
            category: rq.draftForm.category,
          });
        } catch (err) {
          rq.createError = err?.message || '查重比对失败';
        } finally {
          rq.dedupLoading = false;
          remountRequirementsIfActive();
        }
      },
      rq.dedupLoading,
    ),
    testBtn(
      rq.createSaving ? '落盘保存中…' : '第二步：落盘保存新需求',
      'req-create-submit-btn',
      hasCheckedDedup ? 'st-btn st-btn-emerald' : 'st-btn',
      async () => {
        if (!rq.draftForm.title.trim()) {
          rq.createError = '请先填写需求标题。';
          remountRequirementsIfActive();
          return;
        }
        if (typeof apiPost !== 'function') return;
        rq.createSaving = true;
        rq.createError = null;
        rq.createReadOnlyHandoff = null;
        remountRequirementsIfActive();
        try {
          const res = await apiPost('/api/studio/requirements/create', {
            repo: curRepoId,
            title: rq.draftForm.title.trim(),
            rawQuote: rq.draftForm.quote.trim(),
            problemContext: rq.draftForm.context.trim(),
            expectedOutcome: rq.draftForm.outcome.trim(),
            openQuestions: rq.draftForm.pendingQuestions.trim(),
            demandKind: rq.draftForm.category,
            status: rq.draftForm.status || undefined,
            customId: rq.draftForm.customId?.trim() || undefined,
            quote: rq.draftForm.quote.trim(),
            context: rq.draftForm.context.trim(),
            outcome: rq.draftForm.outcome.trim(),
            pendingQuestions: rq.draftForm.pendingQuestions.trim(),
            category: rq.draftForm.category,
          });
          if (res?.code === 'READONLY_HANDOFF_REQUIRED' || res?.readOnlyHandoff || res?.handoffMarkdown) {
            rq.createReadOnlyHandoff = res.handoffMarkdown || res.readOnlyHandoff || res.markdown || JSON.stringify(res, null, 2);
            onToast?.('当前需求台账只读，已生成标准化转交单', { tone: 'amber' });
          } else {
            const createdId = res?.created?.id || res?.id || res?.requirement?.id || null;
            const createdItem = res?.created || res?.requirement || (createdId ? {
              id: createdId,
              title: rq.draftForm.title.trim(),
              quote: rq.draftForm.quote.trim(),
              status: rq.draftForm.status || 'active',
            } : null);
            const wantContinueDownstream = Boolean(
              rq.createThenOpenDownstream
              && createdId
              && !isUnconfRepo
              && writable
              && creatableDownstreamTypes.length > 0,
            );
            rq.createFormOpen = false;
            rq.highlightedReqId = createdId;
            rq.draftForm = { title: '', quote: '', context: '', outcome: '', pendingQuestions: '', category: 'business', status: '', customId: '' };
            rq.dedupResult = null;
            if (wantContinueDownstream) {
              // 乐观合并新需求并 await 水合最新清单，确保下游抽屉打开时新 REQ-xxx 立即可见且已勾选
              const prevData = rq.dataByRepo[curRepoId];
              if (prevData && createdItem && Array.isArray(prevData.requirements)) {
                prevData.requirements = [createdItem, ...prevData.requirements.filter(it => (it.id || it.reqId) !== createdId)];
              }
              if (typeof apiJson === 'function') {
                const fresh = await apiJson(`/api/studio/requirements?repo=${encodeURIComponent(curRepoId)}`).catch(() => null);
                if (fresh) rq.dataByRepo[curRepoId] = normalizeRequirementsPayload(fresh, snap);
              } else {
                delete rq.dataByRepo[curRepoId];
                triggerLoadRequirements(true);
              }
              await onRefreshRepo?.();
              const preferredType = ['spec', 'user_story', 'feature', 'decision']
                .find(t => creatableDownstreamTypes.includes(t)) || creatableDownstreamTypes[0];
              rq.downstreamForm = {
                ...(rq.downstreamForm || {}),
                type: preferredType,
                parentReqId: createdId,
                parentReqIds: [createdId],
                title: '',
                summary: '',
                content: '',
              };
              rq.downstreamPreview = null;
              rq.downstreamError = null;
              setActiveStage2Drawer(rq, 'create', 'stage2-open-downstream-btn');
              onToast?.(`已保存新需求 ${createdId}，已为您打开下游制品抽屉并自动关联`, { tone: 'emerald' });
            } else {
              delete rq.dataByRepo[curRepoId];
              triggerLoadRequirements(true);
              await onRefreshRepo?.();
              onToast?.(`已保存新需求${createdId ? ` ${createdId}` : ''}`, { tone: 'emerald' });
            }
          }
        } catch (err) {
          if (err?.code === 'READONLY_HANDOFF_REQUIRED' || err?.payload?.handoffMarkdown) {
            rq.createReadOnlyHandoff = err.payload?.handoffMarkdown || err.payload?.markdown || err.message;
            onToast?.('当前需求台账只读，已生成标准化转交单', { tone: 'amber' });
          } else {
            rq.createError = err?.message || '保存需求失败';
          }
        } finally {
          rq.createSaving = false;
          remountRequirementsIfActive();
        }
      },
      rq.createSaving,
    ),
  );
  const creatableDownstreamTypes = Array.isArray(payload?.artifactMeta?.creatableTypes)
    ? payload.artifactMeta.creatableTypes
      .map(t => (typeof t === 'string' ? t : t?.type))
      .filter(t => t && t !== 'requirement')
    : (Array.isArray(snap?.profileContext?.enabledTypes)
      ? snap.profileContext.enabledTypes.filter(t => !['requirement', 'implementation', 'test', 'agent_skill'].includes(t))
      : []);
  if (!isUnconfRepo && writable && creatableDownstreamTypes.length > 0) {
    const contLbl = mk('label', null, 'st-wb-check-label');
    const contCb = mk('input');
    contCb.type = 'checkbox';
    contCb.checked = Boolean(rq.createThenOpenDownstream);
    contCb.setAttribute('data-testid', 'req-create-then-downstream-checkbox');
    contCb.addEventListener('change', () => { rq.createThenOpenDownstream = contCb.checked; });
    contLbl.append(contCb, mk('span', '保存后立即拆解下游制品'));
    actBar.append(contLbl);
  }
  formCard.append(actBar);

  if (rq.createError) formCard.append(mk('div', rq.createError, 'st-wb-inline-error'));

  if (rq.dedupResult) {
    const dBox = mk('div', null, 'st-wb-subcard');
    dBox.setAttribute('data-testid', 'req-dedup-results');
    const scopes = rq.dedupResult.searchedScopes || [];
    const matches = rq.dedupResult.matches || rq.dedupResult.candidates || rq.dedupResult.similar || [];
    const dHead = mk('div', null, 'st-focus-card-head');
    dHead.append(
      mk('strong', `查重检索结果 (${matches.length} 条相似参考)`),
      badge('仅供人工核对，不自动合并', 'amber'),
    );
    dBox.append(dHead);
    if (matches.length === 0) {
      dBox.append(mk('div', '未检出明显重复或高度相似需求，可直接落盘保存。', 'st-muted-xs'));
    } else {
      for (const m of matches) {
        const mRow = mk('div', null, 'real-repo-receipt-row');
        if (m.id) mRow.dataset.reqId = String(m.id);
        const mHumanTitle = humanizeDocumentBaseTitle('', m.title || '') || m.title || m.id || '已有需求';
        mRow.title = formatEntityHoverTooltip({ title: mHumanTitle, id: m.id || '' });
        const pctStr = typeof m.similarityScore === 'number' ? ` | 相似度 ${Math.round(m.similarityScore * 100)}%` : '';
        const cmp = m.comparison || {};
        const diffText = cmp.differencePrompt
          || m.diffSummary
          || [cmp.triggerAndRoleHint, m.role, m.trigger, m.outcome].filter(Boolean).join(' | ')
          || cmp.existingSummary
          || m.summary
          || '';
        mRow.append(
          mk('strong', `${mHumanTitle}${pctStr}`, 'st-primary-title'),
          ...(cmp.triggerAndRoleHint ? [mk('div', cmp.triggerAndRoleHint, 'st-muted-xs')] : []),
          mk('div', `角色/触发/结果差异：${diffText}`, 'st-muted-xs'),
        );
        dBox.append(mRow);
      }
    }
    if (scopes.length > 0) {
      const sFold = mk('details', null, 'clean-thought-fold');
      sFold.setAttribute('data-preserve-key', 'req-dedup-scopes');
      sFold.append(mk('summary', `已检索范围明细（共扫描 ${scopes.length} 处需求目录，点击展开）`));
      const sRow = mk('div', null, 'real-repo-chip-row');
      for (const sc of scopes) {
        const scopeLbl = typeof sc === 'string'
          ? sc
          : `${sc?.repoName || sc?.repoId || '工作区'}: ${sc?.scope || ''} (${sc?.itemCount ?? 0} 条)`;
        sRow.append(badge(scopeLbl, 'zinc'));
      }
      sFold.append(sRow);
      dBox.append(sFold);
    }
    formCard.append(dBox);
  }

  if (rq.createReadOnlyHandoff) {
    const roBox = mk('div', null, 'st-wb-subcard');
    roBox.setAttribute('data-testid', 'req-readonly-handoff-box');
    roBox.append(
      mk('strong', '目标需求台账为只读约束，请复制下方标准化转交单提交给上游仓：'),
      (() => {
        const ta = mk('textarea', null, 'st-textarea');
        ta.readOnly = true;
        ta.rows = 6;
        ta.value = rq.createReadOnlyHandoff;
        return ta;
      })(),
      testBtn('一键复制转交单 Markdown', 'req-copy-handoff-btn', 'st-btn st-btn-xs', ev => {
        onCopyText?.(rq.createReadOnlyHandoff, ev?.currentTarget || ev?.target || null);
      }),
    );
    formCard.append(roBox);
  }

  return formCard;
}
