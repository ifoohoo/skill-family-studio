// @requirement REQ-STUDIO-026
// @feature STU027
// @scenario S-032
// @design design-studio-ui-architecture
// 阶段②下游制品直接新建与单需求一键联动拆解（含双向边自动对称补齐与验证预检）

import { formatHumanStatus, humanizeDocumentBaseTitle } from '../../human-semantic-summary.mjs';
import { state } from '../app/state-and-dom.mjs';
import { createDom } from './shared-dom.mjs';
import { normalizeRequirementsPayload } from './requirements-mod-shared.mjs';
import {
  CORE_LINK_DEFS,
  EXTENDED_LINK_DEFS,
  resolveExtendedLinkGroups,
  buildDownstreamLinksPayload,
} from './requirements-mod-downstream-links.mjs';

const DECOMPOSE_TYPES = Object.freeze([
  ['user_story', '用户故事'],
  ['feature', '功能特性'],
  ['scenario', '验收场景'],
  ['decision', '架构决策'],
]);

export async function refreshLedgerAfterArtifactWrite(ctx) {
  ctx?.state?.docCache?.clear?.();
  ctx?.docCache?.clear?.();
  state?.docCache?.clear?.();
  const { rq, curRepoId, snap, apiJson, triggerLoadRequirements, onRefreshRepo } = ctx;
  delete rq.dataByRepo[curRepoId];
  if (typeof apiJson === 'function') {
    const fresh = await apiJson(`/api/studio/requirements?repo=${encodeURIComponent(curRepoId)}`).catch(() => null);
    if (fresh) rq.dataByRepo[curRepoId] = normalizeRequirementsPayload(fresh, snap);
  } else {
    triggerLoadRequirements(true);
  }
  await onRefreshRepo?.();
}

export function renderStage2DownstreamCreateCard(doc, ctx) {
  const {
    rq,
    payload,
    items,
    curRepoId,
    writable,
    apiPost,
    onToast,
    remountRequirementsIfActive,
  } = ctx;
  const { mk, badge, testBtn } = createDom(doc);
  const artMeta = payload?.artifactMeta || null;
  const creatable = (artMeta?.creatableTypes || []).filter(c => c.type !== 'requirement');
  const existingByType = artMeta?.existingArtifactsByType || {};
  const form = rq.downstreamForm || (rq.downstreamForm = {
    type: 'feature',
    customId: '',
    title: '',
    status: 'active',
    summary: '',
    content: '',
    acceptanceCriteria: '',
    parentReqId: '',
    parentReqIds: [],
    featureId: '',
    featureIds: [],
    decisionId: '',
    decisionIds: [],
    scenarioId: '',
    scenarioIds: [],
    designId: '',
    designIds: [],
    specIds: [],
    autoLinkDesign: false,
  });
  if (!Array.isArray(form.parentReqIds)) {
    form.parentReqIds = form.parentReqId ? [form.parentReqId] : [];
  }
  if (!Array.isArray(form.decisionIds)) {
    form.decisionIds = form.decisionId ? [form.decisionId] : [];
  }
  if (!Array.isArray(form.scenarioIds)) {
    form.scenarioIds = form.scenarioId ? [form.scenarioId] : [];
  }
  if (!Array.isArray(form.featureIds)) {
    form.featureIds = form.featureId ? [form.featureId] : [];
  }
  if (!Array.isArray(form.designIds)) {
    form.designIds = form.designId ? [form.designId] : [];
  }

  if (creatable.length > 0 && !creatable.some(c => c.type === form.type)) {
    form.type = creatable[0].type;
  }
  const typeMeta = creatable.find(c => c.type === form.type) || creatable[0] || null;
  const statuses = form.type === 'e2e_test'
    ? ['planned', 'active', 'done', 'deprecated']
    : (Array.isArray(typeMeta?.statuses) && typeMeta.statuses.length > 0
      ? typeMeta.statuses
      : ['active', 'planned', 'accepted', 'verified', 'done']);
  if (!statuses.includes(form.status)) {
    form.status = form.type === 'e2e_test' ? 'planned' : (statuses.includes('active') ? 'active' : statuses[0]);
  }
  const designItems = existingByType.design || [];

  const card = mk('section', null, 'st-card st-wb-panel-card st-downstream-create-card');
  card.setAttribute('data-testid', 'stage2-create-artifact-form');

  const head = mk('div', null, 'st-focus-card-head');
  head.append(
    mk('h3', '新建下游制品与建立追溯关系', 'st-wb-h3'),
    badge(writable ? '保存后自动补齐关联并刷新图谱' : '只读模式（仅生成草案预览）', writable ? 'indigo' : 'amber'),
  );
  card.append(head);

  const row1 = mk('div', null, 'grid-2');
  const typeBox = mk('label', null, 'st-field');
  typeBox.append(mk('span', '下游制品类型 *', 'st-field-label'));
  const typeSel = mk('select', null, 'st-select');
  typeSel.setAttribute('data-testid', 'downstream-type-select');
  if (creatable.length === 0 && rq.loadingByRepo?.[curRepoId]) {
    const loadingOpt = mk('option', '正在加载可建制品类型...');
    loadingOpt.value = '';
    loadingOpt.disabled = true;
    loadingOpt.selected = true;
    typeSel.append(loadingOpt);
    typeSel.disabled = true;
  } else {
    for (const c of creatable) {
      const opt = mk('option', c.displayName || c.type);
      opt.value = c.type;
      if (c.type === form.type) opt.selected = true;
      typeSel.append(opt);
    }
  }
  typeSel.addEventListener('change', () => {
    form.type = typeSel.value;
    rq.downstreamPreview = null;
    remountRequirementsIfActive();
  });
  typeBox.append(typeSel);

  const stBox = mk('label', null, 'st-field');
  stBox.append(mk('span', '初始状态 *', 'st-field-label'));
  const stSel = mk('select', null, 'st-select');
  stSel.setAttribute('data-testid', 'downstream-status-select');
  for (const sv of statuses) {
    const opt = mk('option', formatHumanStatus(sv) || sv);
    opt.value = sv;
    if (sv === form.status) opt.selected = true;
    stSel.append(opt);
  }
  stSel.addEventListener('change', () => {
    form.status = stSel.value;
    rq.downstreamPreview = null;
  });
  stBox.append(stSel);
  row1.append(typeBox, stBox);

  const row2 = mk('div', null, 'grid-2');
  const titleBox = mk('label', null, 'st-field');
  titleBox.append(mk('span', '制品业务标题 *', 'st-field-label'));
  const titleInp = mk('input', null, 'st-input');
  titleInp.value = form.title || '';
  titleInp.placeholder = '例如：支持导出结构化校验报告';
  titleInp.setAttribute('data-testid', 'downstream-title-input');
  titleInp.addEventListener('input', () => { form.title = titleInp.value; rq.downstreamPreview = null; });
  titleBox.append(titleInp);

  const idBox = mk('label', null, 'st-field');
  idBox.append(mk('span', '自定义编号（留空自动顺延）', 'st-field-label'));
  const idInp = mk('input', null, 'st-input');
  idInp.value = form.customId || '';
  idInp.placeholder = typeMeta?.nextAutoId ? `留空顺延（如 ${typeMeta.nextAutoId}）` : '留空由系统自动生成';
  idInp.setAttribute('data-testid', 'downstream-id-input');
  idInp.addEventListener('input', () => { form.customId = idInp.value; rq.downstreamPreview = null; });
  idBox.append(idInp);
  row2.append(titleBox, idBox);

  const rowLinks = mk('div', null, 'grid-2');
  const mkRefSelect = (labelTxt, testId, list, currentVal, onChange, emptyTxt = '（暂不关联）') => {
    const box = mk('label', null, 'st-field');
    box.append(mk('span', labelTxt, 'st-field-label'));
    const sel = mk('select', null, 'st-select');
    sel.setAttribute('data-testid', testId);
    const noneOpt = mk('option', emptyTxt);
    noneOpt.value = '';
    sel.append(noneOpt);
    for (const it of list) {
      const id = it.id || it.code || '';
      if (!id) continue;
      const human = humanizeDocumentBaseTitle(it.path || it.sourcePath || '', it.title || '') || it.title || id;
      const opt = mk('option', human);
      opt.value = id;
      opt.title = `${human} (${id})`;
      if (currentVal === id) opt.selected = true;
      sel.append(opt);
    }
    sel.addEventListener('change', () => onChange(sel.value));
    box.append(sel);
    return box;
  };

  const mkMultiRefPicker = (labelTxt, testId, list, selectedArr, onChange) => {
    const box = mk('div', null, 'st-field');
    const selectedSet = new Set(Array.isArray(selectedArr) ? selectedArr.filter(Boolean) : []);
    const countSpan = mk('span', selectedSet.size > 0 ? `已选 ${selectedSet.size} 项` : '未选择（可多选）', 'st-muted-xs st-tabular');
    const lblRow = mk('div', null, 'st-focus-card-head');
    lblRow.append(mk('span', labelTxt, 'st-field-label'), countSpan);
    const picker = mk('div', null, 'st-multi-ref-picker');
    picker.setAttribute('data-testid', testId);
    picker.setAttribute('role', 'group');
    picker.setAttribute('aria-label', labelTxt);
    if (!list || list.length === 0) {
      picker.append(mk('span', '当前暂无可选关联条目', 'st-muted-xs'));
    } else {
      for (const it of list) {
        const id = it.id || it.code || '';
        if (!id) continue;
        const human = humanizeDocumentBaseTitle(it.path || it.sourcePath || '', it.title || '') || it.title || id;
        const lbl = mk('label', null, 'st-checkbox-pill');
        lbl.title = `${human} (${id})`;
        const cb = mk('input');
        cb.type = 'checkbox';
        cb.value = id;
        cb.checked = selectedSet.has(id);
        cb.dataset.refId = id;
        cb.setAttribute('data-testid', `${testId}-opt-${id}`);
        cb.addEventListener('change', () => {
          if (cb.checked) selectedSet.add(id);
          else selectedSet.delete(id);
          const next = [...selectedSet];
          countSpan.textContent = next.length > 0 ? `已选 ${next.length} 项` : '未选择（可多选）';
          onChange(next);
        });
        lbl.append(cb, mk('span', `${id}：${human}`));
        picker.append(lbl);
      }
    }
    box.append(lblRow, picker);
    return box;
  };

  const emptyRelNames = [];
  const populatedRelBoxes = [];
  populatedRelBoxes.push(
    mkMultiRefPicker('关联上游需求（可多选）', 'downstream-link-req-select', items, form.parentReqIds, nextIds => {
      form.parentReqIds = nextIds;
      form.parentReqId = nextIds[0] || '';
      rq.downstreamPreview = null;
    }),
  );
  const optionalLinkDefs = [
    {
      label: '架构决策',
      items: existingByType.decision || [],
      render: () => mkMultiRefPicker('关联架构决策（可多选）', 'downstream-link-decision-select', existingByType.decision || [], form.decisionIds, nextIds => {
        form.decisionIds = nextIds;
        form.decisionId = nextIds[0] || '';
        rq.downstreamPreview = null;
      }),
    },
    {
      label: '功能特性',
      items: existingByType.feature || [],
      render: () => mkMultiRefPicker('关联功能特性（可多选）', 'downstream-link-feature-select', existingByType.feature || [], form.featureIds, nextIds => {
        form.featureIds = nextIds;
        form.featureId = nextIds[0] || '';
        rq.downstreamPreview = null;
      }),
    },
    {
      label: '验收场景',
      items: existingByType.scenario || [],
      render: () => mkMultiRefPicker('关联验收场景（可多选）', 'downstream-link-scenario-select', existingByType.scenario || [], form.scenarioIds, nextIds => {
        form.scenarioIds = nextIds;
        form.scenarioId = nextIds[0] || '';
        rq.downstreamPreview = null;
      }),
    },
    {
      label: '设计文档',
      items: designItems,
      render: () => mkMultiRefPicker('关联设计文档（可多选）', 'downstream-link-design-select', designItems, form.designIds, nextIds => {
        form.designIds = nextIds;
        form.designId = nextIds[0] || '';
        form.autoLinkDesign = nextIds.length > 0;
        rq.downstreamPreview = null;
      }),
    },
    {
      label: '实施规格',
      items: existingByType.spec || [],
      render: () => mkMultiRefPicker('关联实施规格（可多选）', 'downstream-link-spec-select', existingByType.spec || [], form.specIds, nextIds => {
        form.specIds = nextIds;
        rq.downstreamPreview = null;
      }),
    },
  ];
  for (const def of optionalLinkDefs) {
    if (def.items.length > 0) populatedRelBoxes.push(def.render());
    else emptyRelNames.push(def.label);
  }
  const relGrid = mk('div', null, populatedRelBoxes.length > 1 ? 'grid-2' : 'st-focus-stack');
  for (const b of populatedRelBoxes) relGrid.append(b);
  const emptyRelSummary = emptyRelNames.length > 0
    ? mk(
        'div',
        emptyRelNames.length >= 2
          ? `其余类型（${emptyRelNames.join('、')}）暂无现成条目，后续可随时补链。`
          : `当前仓库暂无可关联的${emptyRelNames[0]}，后续可随时补链。`,
        'st-muted-xs st-empty-rel-summary',
      )
    : null;
  if (emptyRelSummary) emptyRelSummary.setAttribute('data-testid', 'downstream-empty-relations-summary');

  const extendedGroups = resolveExtendedLinkGroups({
    formType: form.type,
    snap: ctx.snap || null,
    nodesByType: existingByType,
  });
  let moreLinksFold = null;
  if (extendedGroups.length > 0) {
    moreLinksFold = mk('details', null, 'st-page-diagnostics-fold');
    moreLinksFold.setAttribute('data-testid', 'downstream-more-links-fold');
    moreLinksFold.setAttribute('data-preserve-key', 'downstream-more-links-fold');
    moreLinksFold.append(mk('summary', `更多关联契约与上游节点（${extendedGroups.length} 类可用）`));
    for (const group of extendedGroups) {
      const field = group.formField;
      if (!Array.isArray(form[field])) {
        const inherited = [field, ...(group.aliases || [])]
          .flatMap(k => (Array.isArray(form[k]) ? form[k] : []))
          .filter(Boolean);
        form[field] = [...new Set(inherited)];
      }
      moreLinksFold.append(mkMultiRefPicker(
        group.label,
        group.testId,
        group.items,
        form[field],
        nextIds => {
          form[field] = nextIds;
          rq.downstreamPreview = null;
        },
      ));
    }
  }

  const isDecisionType = form.type === 'decision';
  const summaryBox = mk('label', null, 'st-field');
  summaryBox.append(mk('span', isDecisionType ? '决策背景摘要 / 一句话摘要（可选）' : '一句话摘要（可选）', 'st-field-label'));
  const summaryInp = mk('input', null, 'st-input');
  summaryInp.value = form.summary || '';
  summaryInp.placeholder = isDecisionType
    ? '简述问题背景或取舍原因（留空将自动生成不与结论重复的背景段落）'
    : '简要概括本制品目标与适用边界，便于检索与审阅';
  summaryInp.setAttribute('data-testid', 'downstream-summary-input');
  summaryInp.addEventListener('input', () => { form.summary = summaryInp.value; rq.downstreamPreview = null; });
  summaryBox.append(summaryInp);

  const contentBox = mk('label', null, 'st-field');
  contentBox.append(mk('span', isDecisionType ? '决策结论 / 正文描述' : '核心能力 / 正文描述与验收条件', 'st-field-label'));
  const contentTa = mk('textarea', null, 'st-textarea');
  contentTa.rows = 2;
  contentTa.value = form.content || '';
  contentTa.placeholder = isDecisionType
    ? '输入最终采用的技术方案与约束结论（将仅写入「决策结论」，不再重复写入背景）…'
    : '输入核心说明、触发步骤或决策依据（留空将基于标题生成标准模板正文）…';
  contentTa.setAttribute('data-testid', 'downstream-content-input');
  contentTa.addEventListener('input', () => { form.content = contentTa.value; });
  contentBox.append(contentTa);

  card.append(
    row1,
    row2,
    summaryBox,
    relGrid,
    ...(emptyRelSummary ? [emptyRelSummary] : []),
    ...(moreLinksFold ? [moreLinksFold] : []),
    contentBox,
  );

  if (typeMeta?.idPattern || typeMeta?.nextAutoId) {
    const ruleDet = mk('details', null, 'st-page-diagnostics-fold');
    ruleDet.setAttribute('data-preserve-key', 'downstream-id-rule-fold');
    ruleDet.append(mk('summary', '编号与保存目录预览（点击查看）'));
    const b = mk('div', null, 'st-page-diagnostics-body');
    b.append(mk('div', `目标目录：${typeMeta?.dirBase || 'artifacts'} | 下一可用编号：${typeMeta?.nextAutoId || '-'} | 正则：${typeMeta?.idPattern || '默认'}`, 'st-muted-xs st-tabular'));
    ruleDet.append(b);
    card.append(ruleDet);
  }

  const buildArtifactPayload = () => {
    const { links, autoLinkDesign } = buildDownstreamLinksPayload(form);
    return {
      type: form.type,
      customId: form.customId?.trim() || undefined,
      title: form.title?.trim(),
      status: form.status || 'active',
      summary: form.summary?.trim() || undefined,
      content: form.content?.trim() || undefined,
      autoLinkDesign,
      links,
    };
  };

  if (rq.downstreamPreview?.files?.length > 0) {
    const pvDet = mk('details', null, 'st-page-diagnostics-fold');
    pvDet.setAttribute('data-testid', 'downstream-preview-details');
    pvDet.setAttribute('data-preserve-key', 'downstream-preview-details');
    pvDet.open = true;
    pvDet.append(mk('summary', `写盘与双向关联预览：新增 ${rq.downstreamPreview.createdCount} 份，补齐反向边 ${rq.downstreamPreview.updatedLinksCount} 份（问题 ${rq.downstreamPreview.validationIssues?.length || 0} 项）`));
    const pvBody = mk('div', null, 'st-page-diagnostics-body');
    for (const f of rq.downstreamPreview.files) {
      pvBody.append(mk('div', `${f.action === 'create' ? '[新建]' : '[补齐反向边]'} ${f.id} -> ${f.path}`, 'st-muted-xs st-tabular'));
    }
    const pvIssues = Array.isArray(rq.downstreamPreview.validationIssues) ? rq.downstreamPreview.validationIssues : [];
    const severityOf = iss => String(
      typeof iss === 'object' && iss ? (iss.severity || '') : '',
    ).trim().toLowerCase();
    const isNonBlocking = iss => {
      const sev = severityOf(iss);
      return sev === 'warning' || sev === 'info';
    };
    const issueText = iss => (
      typeof iss === 'string'
        ? iss
        : (iss?.message || iss?.code || JSON.stringify(iss))
    );
    const blockingIssues = pvIssues.filter(iss => !isNonBlocking(iss));
    const warningIssues = pvIssues.filter(isNonBlocking);
    if (blockingIssues.length > 0) {
      const blockingBox = mk('div', null, 'st-page-diagnostics-body');
      blockingBox.setAttribute('data-testid', 'downstream-preview-blocking-issues');
      blockingBox.setAttribute('role', 'alert');
      for (const iss of blockingIssues) {
        const code = typeof iss === 'object' && iss?.code ? `[${iss.code}] ` : '';
        blockingBox.append(mk('div', `[图谱阻断] ${code}${issueText(iss)}`, 'st-muted-xs'));
      }
      pvBody.append(blockingBox);
    }
    if (warningIssues.length > 0) {
      const warnGroups = new Map();
      for (const iss of warningIssues) {
        const code = String((typeof iss === 'object' && iss?.code) || 'WARNING').trim() || 'WARNING';
        const group = warnGroups.get(code) || { code, count: 0, samples: [] };
        group.count += 1;
        if (group.samples.length < 3) group.samples.push(issueText(iss));
        warnGroups.set(code, group);
      }
      const warnFold = mk('details', null, 'st-page-diagnostics-fold');
      warnFold.setAttribute('data-testid', 'downstream-preview-warnings-fold');
      warnFold.append(mk('summary', `非阻断提醒共 ${warningIssues.length} 条（${warnGroups.size} 类，默认折叠）`));
      const warnBody = mk('div', null, 'st-page-diagnostics-body');
      for (const group of warnGroups.values()) {
        const sampleText = group.samples.length > 0 ? `（示例：${group.samples.join('；')}）` : '';
        warnBody.append(mk('div', `${group.code} ×${group.count}${sampleText}`, 'st-muted-xs'));
      }
      warnFold.append(warnBody);
      pvBody.append(warnFold);
    }
    pvDet.append(pvBody);
    card.append(pvDet);
  }

  if (rq.downstreamError) {
    card.append(mk('div', rq.downstreamError, 'st-notice-banner is-warn'));
  }

  const actRow = mk('div', null, 'st-wb-action-bar');
  actRow.append(
    testBtn(
      '预览编号与双向关联',
      'downstream-preview-btn',
      'st-btn',
      async () => {
        if (!form.title?.trim()) {
          rq.downstreamError = '请先填写制品业务标题。';
          remountRequirementsIfActive();
          return;
        }
        if (typeof apiPost !== 'function') return;
        rq.downstreamBusy = true;
        rq.downstreamError = null;
        remountRequirementsIfActive();
        try {
          rq.downstreamPreview = await apiPost('/api/studio/artifacts/draft-preview', {
            repo: curRepoId,
            artifacts: [buildArtifactPayload()],
          });
        } catch (err) {
          rq.downstreamError = err?.message || '关联预览失败';
        } finally {
          rq.downstreamBusy = false;
          remountRequirementsIfActive();
        }
      },
      rq.downstreamBusy,
    ),
    testBtn(
      rq.downstreamBusy ? '创建中…' : '确认创建并建立关联',
      'downstream-submit-btn',
      'st-btn st-btn-emerald',
      async () => {
        if (!form.title?.trim()) {
          rq.downstreamError = '请先填写制品业务标题。';
          remountRequirementsIfActive();
          return;
        }
        if (typeof apiPost !== 'function') return;
        rq.downstreamBusy = true;
        rq.downstreamError = null;
        remountRequirementsIfActive();
        try {
          const res = await apiPost('/api/studio/artifacts/create', {
            repo: curRepoId,
            artifact: buildArtifactPayload(),
          });
          if (res?.code === 'READONLY_HANDOFF_REQUIRED') {
            rq.downstreamPreview = res.preview || null;
            onToast?.('当前为只读模式，已生成下游制品预览', { tone: 'amber' });
          } else {
            const newItem = res?.created?.[0] || null;
            const newId = newItem?.id || '';
            const targetReviewUid = newItem?.reviewUid || newItem?.uid || '';
            form.title = '';
            form.customId = '';
            form.summary = '';
            form.content = '';
            form.parentReqId = '';
            form.parentReqIds = [];
            form.featureId = '';
            form.featureIds = [];
            form.decisionId = '';
            form.decisionIds = [];
            form.scenarioId = '';
            form.scenarioIds = [];
            form.designId = '';
            form.designIds = [];
            form.specIds = [];
            form.autoLinkDesign = false;
            for (const def of [...CORE_LINK_DEFS, ...EXTENDED_LINK_DEFS]) {
              if (Array.isArray(form[def.formField])) form[def.formField] = [];
              for (const alias of def.aliases || []) {
                if (Array.isArray(form[alias])) form[alias] = [];
              }
            }
            rq.downstreamPreview = null;
            rq.downstreamCreateOpen = false;
            await refreshLedgerAfterArtifactWrite(ctx);
            onToast?.(
              `已创建下游制品${newId ? ` ${newId}` : ''} 并自动补齐追溯关联`,
              {
                tone: 'emerald',
                ...(targetReviewUid && typeof ctx.onOpenReviewArtifact === 'function'
                  ? { actionLabel: '前往逐篇审阅 ›', onAction: () => ctx.onOpenReviewArtifact(targetReviewUid) }
                  : {}),
              },
            );
          }
        } catch (err) {
          rq.downstreamError = err?.message || '创建下游制品失败';
          onToast?.(rq.downstreamError, { tone: 'warn' });
        } finally {
          rq.downstreamBusy = false;
          remountRequirementsIfActive();
        }
      },
      !writable || rq.downstreamBusy,
    ),
    testBtn('收起', 'downstream-cancel-btn', 'st-btn', () => {
      rq.downstreamCreateOpen = false;
      remountRequirementsIfActive();
    }),
  );
  card.append(actRow);
  return card;
}

export function renderReqDecomposeInlinePanel(doc, req, reqHumanTitle, ctx) {
  const { rq, payload, curRepoId, writable, apiPost, onToast, remountRequirementsIfActive } = ctx;
  const { mk, badge, testBtn } = createDom(doc);
  const reqId = req.id || req.reqId || '';
  const creatableSet = new Set((payload?.artifactMeta?.creatableTypes || []).map(c => c.type));
  const designItems = payload?.artifactMeta?.existingArtifactsByType?.design || [];

  const draftState = rq.decomposeDraftByReqId[reqId] || (rq.decomposeDraftByReqId[reqId] = {
    includeTypes: DECOMPOSE_TYPES.map(([k]) => k).filter(k => creatableSet.size === 0 || creatableSet.has(k)),
    initialStatus: 'active',
    linkDesignId: designItems[0]?.id || '',
    preview: null,
    selected: [],
    error: null,
  });
  const busy = Boolean(rq.decomposeBusyByReqId?.[reqId]);

  const panel = mk('div', null, 'st-wb-subcard st-req-decompose-panel');
  panel.setAttribute('data-testid', 'req-decompose-panel');
  panel.dataset.reqId = reqId;
  panel.title = `${reqHumanTitle} (${reqId})`;

  const head = mk('div', null, 'st-focus-card-head');
  head.append(
    mk('strong', `拆解「${reqHumanTitle}」为下游追溯制品`),
    badge(draftState.preview ? `待创建 ${draftState.selected.filter(Boolean).length} 项` : '按需求生成并补齐双向边', draftState.preview ? 'emerald' : 'indigo'),
  );
  panel.append(head);

  const cfgRow = mk('div', null, 'st-graph-controls');
  for (const [tKey, tLabel] of DECOMPOSE_TYPES) {
    if (creatableSet.size > 0 && !creatableSet.has(tKey)) continue;
    const lbl = mk('label', null, 'st-checkbox-pill');
    const cb = mk('input');
    cb.type = 'checkbox';
    cb.checked = draftState.includeTypes.includes(tKey);
    cb.setAttribute('data-testid', `decompose-type-check-${tKey}`);
    cb.addEventListener('change', () => {
      if (cb.checked && !draftState.includeTypes.includes(tKey)) draftState.includeTypes.push(tKey);
      else if (!cb.checked) draftState.includeTypes = draftState.includeTypes.filter(x => x !== tKey);
    });
    lbl.append(cb, mk('span', tLabel));
    cfgRow.append(lbl);
  }
  panel.append(cfgRow);

  const runDecomposePreview = async mode => {
    if (typeof apiPost !== 'function' || busy || draftState.includeTypes.length === 0) return;
    rq.decomposeBusyByReqId[reqId] = true;
    draftState.error = null;
    remountRequirementsIfActive();
    try {
      const res = await apiPost('/api/studio/requirements/decompose', {
        repo: curRepoId,
        reqId,
        mode,
        includeTypes: draftState.includeTypes,
        linkDesignIds: draftState.linkDesignId ? [draftState.linkDesignId] : [],
        initialStatus: draftState.initialStatus || 'active',
        apply: false,
      });
      draftState.preview = res;
      draftState.selected = (res?.draft?.artifacts || []).map(() => true);
    } catch (err) {
      draftState.error = err?.message || '生成下游拆解草案失败';
    } finally {
      rq.decomposeBusyByReqId[reqId] = false;
      remountRequirementsIfActive();
    }
  };

  const genRow = mk('div', null, 'st-graph-controls');
  genRow.append(
    testBtn(
      busy ? '生成草案中…' : '按需求预填四联草案',
      'req-decompose-template-btn',
      'st-btn st-btn-xs',
      () => { void runDecomposePreview('template'); },
      busy || draftState.includeTypes.length === 0,
    ),
  );
  const agentBtn = testBtn(
    busy ? '智能体拆解中…' : '受控智能体一键生成下游草案',
    'req-decompose-agent-btn',
    'st-btn st-btn-xs',
    () => { void runDecomposePreview('agent'); },
    !writable || busy || draftState.includeTypes.length === 0,
  );
  agentBtn.setAttribute('data-dispatch', 'exec');
  genRow.append(agentBtn);
  panel.append(genRow);

  if (draftState.error) {
    panel.append(mk('div', draftState.error, 'st-notice-banner is-warn'));
  }

  const artifacts = draftState.preview?.draft?.artifacts || [];
  if (artifacts.length > 0) {
    const list = mk('div', null, 'st-focus-stack');
    artifacts.forEach((art, idx) => {
      const row = mk('div', null, 'st-draft-item-row');
      const cb = mk('input');
      cb.type = 'checkbox';
      cb.checked = Boolean(draftState.selected[idx]);
      cb.addEventListener('change', () => { draftState.selected[idx] = cb.checked; remountRequirementsIfActive(); });
      const labelTxt = DECOMPOSE_TYPES.find(([k]) => k === art.type)?.[1] || art.type;
      const kindSpan = mk('span', labelTxt, 'st-badge st-badge-zinc');
      const inp = mk('input', null, 'st-input st-draft-title-input');
      inp.value = art.title || '';
      inp.setAttribute('data-testid', `decompose-draft-title-${idx}`);
      inp.addEventListener('input', () => { art.title = inp.value; });
      row.append(cb, kindSpan, inp);
      list.append(row);
    });
    panel.append(list);

    const detFiles = mk('details', null, 'st-page-diagnostics-fold');
    detFiles.setAttribute('data-preserve-key', `decompose-files-${reqId}`);
    detFiles.append(mk('summary', `预览即将写入与补链的文件（新增 ${draftState.preview.createdCount || artifacts.length} 份 / 反向补链 ${draftState.preview.updatedLinksCount || 0} 份）`));
    const body = mk('div', null, 'st-page-diagnostics-body');
    for (const f of draftState.preview.files || []) {
      body.append(mk('div', `${f.action === 'create' ? '[新建]' : '[更新双向边]'} ${f.id} -> ${f.path}`, 'st-muted-xs st-tabular'));
    }
    detFiles.append(body);
    panel.append(detFiles);

    const applyAct = mk('div', null, 'st-graph-controls');
    applyAct.append(
      testBtn(
        busy ? '落盘写链中…' : '确认创建并自动补齐双向边',
        'req-decompose-apply-btn',
        'st-btn st-btn-emerald st-btn-xs',
        async () => {
          const chosen = artifacts.filter((_, i) => Boolean(draftState.selected[i]));
          if (typeof apiPost !== 'function' || !writable || busy || chosen.length === 0) return;
          rq.decomposeBusyByReqId[reqId] = true;
          draftState.error = null;
          remountRequirementsIfActive();
          try {
            const res = await apiPost('/api/studio/artifacts/apply-draft', {
              repo: curRepoId,
              draft: { artifacts: chosen },
            });
            if (res?.code === 'READONLY_HANDOFF_REQUIRED') {
              draftState.error = res.message || '只读模式下无法落盘';
            } else {
              rq.decomposeOpenReqId = null;
              delete rq.decomposeDraftByReqId[reqId];
              await refreshLedgerAfterArtifactWrite(ctx);
              onToast?.(`已为「${reqHumanTitle}」创建 ${(res.created || []).length} 份下游制品并补齐双向关联`, { tone: 'emerald' });
            }
          } catch (err) {
            draftState.error = err?.message || '应用拆解草案失败';
          } finally {
            rq.decomposeBusyByReqId[reqId] = false;
            remountRequirementsIfActive();
          }
        },
        !writable || busy,
      ),
      testBtn('收起拆解', `req-decompose-close-${reqId}`, 'st-btn st-btn-xs', () => {
        rq.decomposeOpenReqId = null;
        remountRequirementsIfActive();
      }),
    );
    panel.append(applyAct);
  }
  return panel;
}
