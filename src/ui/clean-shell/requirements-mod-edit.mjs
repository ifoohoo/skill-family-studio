// @requirement REQ-STUDIO-026
// @feature STU027
// @scenario S-032
// @design design-studio-ui-architecture
// 阶段②受控需求原位编辑表单（支持摘要重算保留 <=/>=）与已有下游制品通用编辑正门

import { formatHumanStatus, humanizeDocumentBaseTitle } from '../../human-semantic-summary.mjs';
import { createDom } from './shared-dom.mjs';
import { refreshLedgerAfterArtifactWrite } from './requirements-mod-downstream.mjs';

const DISP_OPTIONS = Object.freeze([
  ['retained', '保留'],
  ['deferred', '暂缓执行'],
  ['merged', '已合并去重'],
  ['abandoned', '已放弃'],
]);

function makeField(mk, labelText, control) {
  const box = mk('label', null, 'st-field');
  box.append(mk('span', labelText, 'st-field-label'), control);
  return box;
}

/**
 * 渲染需求台账详情行内的“编辑需求与摘要”表单，写入 /api/studio/requirements/update 并刷新台账。
 */
export function renderRequirementInlineEditForm(doc, req, ctx) {
  const { rq, payload, curRepoId, writable, apiPost, onToast, remountRequirementsIfActive } = ctx;
  const { mk, badge, testBtn } = createDom(doc);
  const reqId = req.id || req.reqId || '';

  rq.reqEditFormById = rq.reqEditFormById || {};
  const allowedStatuses = Array.isArray(payload?.artifactMeta?.allowedStatuses) && payload.artifactMeta.allowedStatuses.length > 0
    ? payload.artifactMeta.allowedStatuses
    : ['planned', 'active', 'draft', 'verified', 'accepted', 'done'];

  const initialTitle = String(req.title || '');
  const initialStatus = String(req.status || allowedStatuses[0] || 'planned');
  const initialDisposition = String(req.disposition || 'retained');
  const initialRawQuote = String(req.rawQuote || req.quote || '');
  const initialProblemContext = String(req.problemContext || '');
  const initialExpectedOutcome = String(req.expectedOutcome || '');
  const initialOpenQuestionsText = Array.isArray(req.openQuestions) ? req.openQuestions.join('\n') : '';

  const form = rq.reqEditFormById[reqId] || (rq.reqEditFormById[reqId] = {
    title: initialTitle,
    summary: String(req.summary || ''),
    status: initialStatus,
    disposition: initialDisposition,
    rawQuote: initialRawQuote,
    problemContext: initialProblemContext,
    expectedOutcome: initialExpectedOutcome,
    openQuestionsText: initialOpenQuestionsText,
    busy: false,
    error: null,
  });

  const panel = mk('div', null, 'st-wb-subcard st-wb-section-stack');
  panel.setAttribute('data-testid', 'req-inline-edit-panel');

  const hdr = mk('div', null, 'st-focus-card-head');
  hdr.append(
    mk('strong', `编辑需求内容与摘要 - ${reqId}`),
    badge(writable ? '受控写盘并同步刷新版本锁' : '只读预览模式', writable ? 'indigo' : 'amber'),
  );
  panel.append(hdr);

  const rowTop = mk('div', null, 'grid-2');
  const titleInp = mk('input', null, 'st-input');
  titleInp.type = 'text';
  titleInp.value = form.title;
  titleInp.setAttribute('data-testid', 'req-edit-title-input');
  titleInp.addEventListener('input', () => { form.title = titleInp.value; });

  const statusSel = mk('select', null, 'st-select');
  statusSel.setAttribute('data-testid', 'req-edit-status-select');
  const stChoices = allowedStatuses.includes(form.status) ? allowedStatuses : [form.status, ...allowedStatuses];
  for (const sv of stChoices) {
    const opt = mk('option', formatHumanStatus(sv) || sv);
    opt.value = sv;
    if (sv === form.status) opt.selected = true;
    statusSel.append(opt);
  }
  statusSel.addEventListener('change', () => { form.status = statusSel.value; });
  rowTop.append(makeField(mk, '需求标题 *', titleInp), makeField(mk, '生命周期状态', statusSel));
  panel.append(rowTop);

  const rowMeta = mk('div', null, 'grid-2');
  const sumInp = mk('input', null, 'st-input');
  sumInp.type = 'text';
  sumInp.value = form.summary;
  sumInp.placeholder = '保留 <= / >= 等数学符号；留空或点击右侧按钮可按期望结果自动重算';
  sumInp.setAttribute('data-testid', 'req-edit-summary-input');
  sumInp.addEventListener('input', () => { form.summary = sumInp.value; });

  const dispSel = mk('select', null, 'st-select');
  dispSel.setAttribute('data-testid', 'req-edit-disposition-select');
  for (const [dv, dl] of DISP_OPTIONS) {
    const opt = mk('option', dl);
    opt.value = dv;
    if (dv === form.disposition) opt.selected = true;
    dispSel.append(opt);
  }
  dispSel.addEventListener('change', () => { form.disposition = dispSel.value; });
  rowMeta.append(makeField(mk, '一句话摘要（保留比较运算符）', sumInp), makeField(mk, '处置安排', dispSel));
  panel.append(rowMeta);

  const quoteTa = mk('textarea', null, 'st-textarea');
  quoteTa.rows = 2;
  quoteTa.value = form.rawQuote;
  quoteTa.setAttribute('data-testid', 'req-edit-rawquote-input');
  quoteTa.addEventListener('input', () => { form.rawQuote = quoteTa.value; });

  const ctxTa = mk('textarea', null, 'st-textarea');
  ctxTa.rows = 2;
  ctxTa.value = form.problemContext;
  ctxTa.setAttribute('data-testid', 'req-edit-context-input');
  ctxTa.addEventListener('input', () => { form.problemContext = ctxTa.value; });

  const outTa = mk('textarea', null, 'st-textarea');
  outTa.rows = 3;
  outTa.value = form.expectedOutcome;
  outTa.setAttribute('data-testid', 'req-edit-outcome-input');
  outTa.addEventListener('input', () => { form.expectedOutcome = outTa.value; });

  const qTa = mk('textarea', null, 'st-textarea');
  qTa.rows = 2;
  qTa.value = form.openQuestionsText;
  qTa.placeholder = '每行一条开放问题（无则留空）';
  qTa.setAttribute('data-testid', 'req-edit-questions-input');
  qTa.addEventListener('input', () => { form.openQuestionsText = qTa.value; });

  panel.append(
    makeField(mk, '原始诉求（用户原话）', quoteTa),
    makeField(mk, '核心问题与处境', ctxTa),
    makeField(mk, '期望目标与验收口径', outTa),
    makeField(mk, '待确认与开放问题', qTa),
  );

  if (form.error) {
    panel.append(mk('div', form.error, 'st-notice-banner is-warn'));
  }

  const submitReqUpdate = async (rebuildSummary = false) => {
    if (form.busy || typeof apiPost !== 'function') return;
    form.busy = true;
    form.error = null;
    remountRequirementsIfActive();
    try {
      const bodyPayload = {
        repo: curRepoId,
        reqId,
        title: form.title,
        summary: rebuildSummary ? undefined : form.summary,
        rebuildSummary,
        status: form.status,
        disposition: form.disposition,
      };
      if (form.rawQuote !== initialRawQuote) bodyPayload.rawQuote = form.rawQuote;
      if (form.problemContext !== initialProblemContext) bodyPayload.problemContext = form.problemContext;
      if (form.expectedOutcome !== initialExpectedOutcome) bodyPayload.expectedOutcome = form.expectedOutcome;
      if (form.openQuestionsText !== initialOpenQuestionsText) {
        bodyPayload.openQuestions = String(form.openQuestionsText || '')
          .split('\n')
          .map(s => s.trim())
          .filter(Boolean);
      }
      const res = await apiPost('/api/studio/requirements/update', bodyPayload);
      if (res?.ok === false) {
        form.error = res.message || res.error || '当前仅生成预览，未写入仓库。';
        onToast?.(form.error, { tone: 'warn' });
      } else {
        if (res?.updated?.summary !== undefined) form.summary = res.updated.summary;
        delete rq.reqEditFormById[reqId];
        rq.editOpenReqId = null;
        await refreshLedgerAfterArtifactWrite(ctx);
        onToast?.(`已保存需求 ${reqId} 的正文与摘要修订`, { tone: 'emerald' });
      }
    } catch (err) {
      form.error = err?.message || '需求保存失败';
      onToast?.(form.error, { tone: 'warn' });
    } finally {
      form.busy = false;
      remountRequirementsIfActive();
    }
  };

  const actRow = mk('div', null, 'st-graph-controls');
  actRow.append(
    testBtn(form.busy ? '正在保存...' : '保存需求修订并刷新版本锁', 'req-edit-save-btn', 'st-btn st-btn-emerald st-btn-xs', () => {
      void submitReqUpdate(false);
    }, form.busy || !writable),
    testBtn('按期望结果重算摘要并保存', 'req-edit-recompute-summary-btn', 'st-btn st-btn-xs', () => {
      void submitReqUpdate(true);
    }, form.busy || !writable),
    testBtn('取消', 'req-edit-cancel-btn', 'st-btn st-btn-xs', () => {
      rq.editOpenReqId = null;
      delete rq.reqEditFormById[reqId];
      remountRequirementsIfActive();
    }),
  );
  panel.append(actRow);
  return panel;
}

/**
 * 渲染阶段②已有制品通用编辑器：支持编辑 US / Feature / Scenario / Decision / Design / 契约 / Skill 正文、状态与关联边。
 */
export function renderDownstreamArtifactEditorCard(doc, ctx) {
  const { rq, payload, curRepoId, writable, apiJson, apiPost, onToast, remountRequirementsIfActive } = ctx;
  const { mk, badge, testBtn } = createDom(doc);
  const existingByType = payload?.artifactMeta?.existingArtifactsByType || {};

  const SKIP_EDIT_TYPES = new Set(['implementation', 'test', 'code']);
  const orderedTypeList = (payload?.artifactMeta?.creatableTypes || [])
    .map(c => c.type)
    .filter(t => !SKIP_EDIT_TYPES.has(t));
  const allTypes = [
    ...orderedTypeList,
    ...Object.keys(existingByType).filter(t => !SKIP_EDIT_TYPES.has(t) && !orderedTypeList.includes(t)),
  ];

  const isEditableMdItem = item => Boolean(item && (item.id || item.uid) && String(item.path || '').endsWith('.md'));
  const dedupeEditableList = (t, rawList) => {
    const filtered = (rawList || []).filter(isEditableMdItem);
    if (t !== 'e2e_test') return filtered;
    const seenPaths = new Set();
    return filtered.filter(it => {
      if (seenPaths.has(it.path)) return false;
      seenPaths.add(it.path);
      return true;
    });
  };
  const allNodes = [];
  for (const t of allTypes) {
    for (const item of dedupeEditableList(t, existingByType[t])) {
      allNodes.push(item);
    }
  }

  const card = mk('section', null, 'st-card st-wb-panel-card st-wb-section-stack');
  card.setAttribute('data-testid', 'stage2-edit-artifact-form');

  const hdr = mk('div', null, 'st-focus-card-head');
  hdr.append(
    mk('h3', '编辑已有下游与受管制品（正文 / 状态 / 关联边）', 'st-wb-h3'),
    badge(writable ? '受控写盘 + 内存图谱校验 + 自动刷新版本锁' : '只读浏览模式', writable ? 'indigo' : 'amber'),
  );
  card.append(hdr);

  if (allNodes.length === 0) {
    const emptyMsg = rq.loadingByRepo?.[curRepoId]
      ? '正在加载已登记的受管 Markdown 制品列表...'
      : '当前仓库尚无已登记的受管 Markdown 制品，请先新增需求或点击「＋ 新建下游制品」创建。';
    card.append(mk('div', emptyMsg, 'st-muted-xs'));
    card.append(testBtn('收起', 'artifact-edit-close-btn', 'st-btn st-btn-xs', () => {
      rq.artifactEditOpen = false;
      remountRequirementsIfActive();
    }));
    return card;
  }

  if (!rq.editingArtifactTarget) {
    const first = allNodes[0];
    rq.editingArtifactTarget = first.uid || first.id;
  }
  const selectedTarget = String(rq.editingArtifactTarget || '');

  const pickerRow = mk('div', null, 'st-graph-controls');
  const targetSel = mk('select', null, 'st-select');
  targetSel.setAttribute('data-testid', 'artifact-edit-target-select');
  for (const t of allTypes) {
    const list = dedupeEditableList(t, existingByType[t]);
    if (list.length === 0) continue;
    const og = doc.createElement('optgroup');
    const cMeta = (payload?.artifactMeta?.creatableTypes || []).find(c => c.type === t);
    og.label = cMeta?.displayName || t;
    for (const it of list) {
      const val = it.uid || it.id;
      const displayId = t === 'e2e_test' && String(it.id || '').includes(':') ? String(it.id).split(':')[0] : it.id;
      const opt = mk('option', `${displayId} - ${humanizeDocumentBaseTitle(it.path || '', it.title || '') || it.title || displayId}`);
      opt.value = val;
      if (val === selectedTarget || it.id === selectedTarget || it.path === selectedTarget) {
        opt.selected = true;
      }
      og.append(opt);
    }
    targetSel.append(og);
  }
  targetSel.addEventListener('change', () => {
    rq.editingArtifactTarget = targetSel.value;
    rq.loadedArtifactEdit = null;
    rq.artifactEditError = null;
    remountRequirementsIfActive();
  });
  pickerRow.append(targetSel);

  const loaded = rq.loadedArtifactEdit;
  const matchesLoaded = loaded && (
    loaded.targetKey === selectedTarget
    || loaded.uid === selectedTarget
    || loaded.id === selectedTarget
    || loaded.path === selectedTarget
  );

  const selectedNode = allNodes.find(n => (
    (n.uid && n.uid === selectedTarget) || (n.id && n.id === selectedTarget) || (n.path && n.path === selectedTarget)
  )) || null;
  if (!matchesLoaded && !rq.loadingArtifactEdit && typeof apiJson === 'function') {
    rq.loadingArtifactEdit = true;
    rq.artifactEditError = null;
    const readQs = new URLSearchParams({
      repo: curRepoId,
      target: selectedTarget,
      includeMeta: '0',
      ...(selectedNode?.path ? { path: selectedNode.path } : {}),
    });
    void apiJson(`/api/studio/artifacts/read?${readQs.toString()}`)
      .then(res => {
        if (res && res.ok !== false) {
          rq.loadedArtifactEdit = {
            targetKey: selectedTarget,
            ...res,
            form: {
              title: String(res.title || ''),
              status: String(res.status || 'active'),
              summary: String(res.summary || ''),
              body: String(res.body || ''),
              relations: Object.fromEntries(
                Object.entries(res.relations || {}).map(([k, arr]) => [k, Array.isArray(arr) ? arr.join(', ') : String(arr || '')]),
              ),
              busy: false,
            },
          };
        } else {
          rq.artifactEditError = res?.error || '读取制品失败';
        }
      })
      .catch(err => {
        rq.artifactEditError = err?.message || '读取制品失败';
      })
      .finally(() => {
        rq.loadingArtifactEdit = false;
        remountRequirementsIfActive();
      });
  }

  pickerRow.append(testBtn('收起', 'artifact-edit-close-btn', 'st-btn st-btn-xs', () => {
    rq.artifactEditOpen = false;
    remountRequirementsIfActive();
  }));
  card.append(pickerRow);

  if (rq.loadingArtifactEdit) {
    card.append(mk('div', `正在加载制品 ${selectedTarget}...`, 'st-muted-xs'));
    return card;
  }
  if (rq.artifactEditError) {
    card.append(mk('div', rq.artifactEditError, 'st-notice-banner is-warn'));
    return card;
  }
  if (!matchesLoaded) {
    card.append(mk('div', '请选择需要编辑的制品条目。', 'st-muted-xs'));
    return card;
  }

  const form = rq.loadedArtifactEdit.form;
  card.append(mk('div', `文件路径：${loaded.path} | 编号：${loaded.id} (${loaded.typeLabel || loaded.type})`, 'st-muted-xs st-tabular'));

  const rowTop = mk('div', null, 'grid-2');
  const titleInp = mk('input', null, 'st-input');
  titleInp.type = 'text';
  titleInp.value = form.title;
  titleInp.setAttribute('data-testid', 'artifact-edit-title-input');
  titleInp.addEventListener('input', () => { form.title = titleInp.value; });

  const statusSel = mk('select', null, 'st-select');
  statusSel.setAttribute('data-testid', 'artifact-edit-status-select');
  const stChoices = Array.isArray(loaded.allowedStatuses) && loaded.allowedStatuses.length > 0
    ? loaded.allowedStatuses
    : ['active', 'planned', 'draft', 'verified', 'accepted'];
  const effectiveStChoices = stChoices.includes(form.status) ? stChoices : [form.status, ...stChoices];
  for (const sv of effectiveStChoices) {
    const opt = mk('option', formatHumanStatus(sv) || sv);
    opt.value = sv;
    if (sv === form.status) opt.selected = true;
    statusSel.append(opt);
  }
  statusSel.addEventListener('change', () => { form.status = statusSel.value; });
  rowTop.append(makeField(mk, '制品标题 *', titleInp), makeField(mk, '生命周期状态', statusSel));
  card.append(rowTop);

  const sumInp = mk('input', null, 'st-input');
  sumInp.type = 'text';
  sumInp.value = form.summary;
  sumInp.placeholder = '可选：更新一句话摘要';
  sumInp.setAttribute('data-testid', 'artifact-edit-summary-input');
  sumInp.addEventListener('input', () => { form.summary = sumInp.value; });
  card.append(makeField(mk, '一句话摘要（可选）', sumInp));

  const REL_FIELD_LABELS = {
    related_requirements: '关联需求',
    related_features: '关联功能特性',
    related_decisions: '关联架构决策',
    related_specs: '关联实施规格',
    related_scenarios: '关联验收场景',
    related_designs: '关联设计文档',
    related_stories: '关联用户故事',
    related_user_stories: '关联用户故事',
    related_domain_models: '关联领域模型',
    related_contracts: '关联契约文档',
  };
  const relFields = Array.isArray(loaded.relationFields) ? loaded.relationFields : [];
  if (relFields.length > 0) {
    const relGrid = mk('div', null, 'grid-2');
    for (const rf of relFields) {
      const inp = mk('input', null, 'st-input');
      inp.type = 'text';
      inp.value = form.relations[rf] || '';
      inp.placeholder = '多个编号以逗号分隔';
      inp.setAttribute('data-testid', `artifact-edit-rel-${rf}`);
      inp.addEventListener('input', () => { form.relations[rf] = inp.value; });
      relGrid.append(makeField(mk, REL_FIELD_LABELS[rf] || `关联条目`, inp));
    }
    card.append(relGrid);
  }

  const bodyTa = mk('textarea', null, 'st-textarea');
  bodyTa.rows = 8;
  bodyTa.value = form.body;
  bodyTa.setAttribute('data-testid', 'artifact-edit-body-input');
  bodyTa.addEventListener('input', () => { form.body = bodyTa.value; });
  card.append(makeField(mk, '制品正文（Markdown）', bodyTa));

  if (rq.artifactEditSaveMsg) {
    card.append(mk('div', rq.artifactEditSaveMsg, 'st-notice-banner'));
  }

  const saveRow = mk('div', null, 'st-graph-controls');
  saveRow.append(
    testBtn(form.busy ? '正在保存...' : '保存制品修订（写盘并刷新追溯锁）', 'artifact-edit-save-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
      if (form.busy || typeof apiPost !== 'function') return;
      form.busy = true;
      rq.artifactEditSaveMsg = null;
      remountRequirementsIfActive();
      try {
        const res = await apiPost('/api/studio/artifacts/update', {
          repo: curRepoId,
          target: loaded.uid || loaded.id,
          path: loaded.path,
          title: form.title,
          status: form.status,
          summary: form.summary,
          relations: form.relations,
          body: form.body,
        });
        if (res?.ok === false) {
          rq.artifactEditSaveMsg = res.message || res.error || '只读模式下未修改文件';
          onToast?.(rq.artifactEditSaveMsg, { tone: 'warn' });
        } else {
          rq.loadedArtifactEdit = null;
          const revInfo = res?.updatedLinksCount > 0 ? `，已同步双向更新 ${res.updatedLinksCount} 份关联制品` : '';
          const warnInfo = res?.validation?.errorCount > 0 || res?.validation?.warningCount > 0
            ? `（图谱检查：${res.validation.errorCount} 错误 / ${res.validation.warningCount} 警告${revInfo}）`
            : `（图谱校验通过并已刷新版本锁${revInfo}）`;
          rq.artifactEditSaveMsg = `已保存 ${res?.updated?.id || loaded.id}${warnInfo}`;
          await refreshLedgerAfterArtifactWrite(ctx);
          onToast?.(rq.artifactEditSaveMsg, { tone: res?.validation?.errorCount > 0 ? 'warn' : 'emerald' });
        }
      } catch (err) {
        rq.artifactEditSaveMsg = err?.message || '保存失败';
        onToast?.(rq.artifactEditSaveMsg, { tone: 'warn' });
      } finally {
        form.busy = false;
        remountRequirementsIfActive();
      }
    }, form.busy || !writable),
  );
  card.append(saveRow);
  return card;
}
