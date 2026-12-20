// @requirement REQ-STUDIO-026
// @feature STU027
// @scenario S-032
// @design design-studio-ui-architecture
// 阶段①受限计划恢复行动卡与多制品结构化草案预览/一键落盘卡

import { formatHumanStatus } from '../../human-semantic-summary.mjs';
import { createDom } from './shared-dom.mjs';
import { ensureCleanShellState, extractErrorCodeAndStatus } from './state-and-tree.mjs';

const DRAFT_FENCE_RE = /```studio-artifact-draft[ \t]*\r?\n([\s\S]*?)```/gi;
const PLAN_RESTRICTED_RE = /计划阶段.{0,12}(?:命令|工具|写|执行)?受限|由于当前计划阶段|permission_denied|只读模式下工具权限受限|无法在只读计划模式下/i;
const lastPreviewDetByTurn = new WeakMap();

const TYPE_OPTIONS = Object.freeze([
  ['requirement', '业务需求'],
  ['user_story', '用户故事'],
  ['feature', '产品特性'],
  ['scenario', '验收场景'],
  ['decision', '架构决策'],
  ['design', '架构设计'],
  ['cli_contract', 'CLI 契约'],
  ['data_contract', '数据契约'],
  ['agent_skill', '技能规格'],
  ['skill_test_plan', '测试方案'],
  ['spec', '增量规格'],
]);

const STATUS_OPTIONS = Object.freeze(['active', 'planned', 'accepted', 'verified', 'draft']);

const DRAFT_ACTION_META = Object.freeze({
  create: { label: '新建', tone: 'emerald', tag: '[新建]' },
  update: { label: '修订', tone: 'indigo', tag: '[修订]' },
  deprecate: { label: '废止', tone: 'amber', tag: '[废止]' },
});

function normalizeDraftAction(rawAction) {
  const act = String(rawAction || 'create').trim().toLowerCase();
  if (act === 'update' || act === 'deprecate' || act === 'create') return act;
  return 'create';
}

function formatDiffLineEntry(entry) {
  if (typeof entry === 'string') {
    const line = entry;
    const prefix = line.startsWith('+') ? 'add' : (line.startsWith('-') ? 'del' : 'ctx');
    return { text: line, kind: prefix };
  }
  if (!entry || typeof entry !== 'object') return null;
  const opRaw = String(entry.op ?? entry.type ?? entry.kind ?? '').trim().toLowerCase();
  const body = String(entry.text ?? entry.line ?? entry.content ?? '');
  if (opRaw === '+' || opRaw === 'add' || opRaw === 'added' || opRaw === 'insert') {
    return { text: body.startsWith('+') ? body : `+ ${body}`, kind: 'add' };
  }
  if (opRaw === '-' || opRaw === 'remove' || opRaw === 'removed' || opRaw === 'del' || opRaw === 'delete') {
    return { text: body.startsWith('-') ? body : `- ${body}`, kind: 'del' };
  }
  return { text: body, kind: body.startsWith('+') ? 'add' : (body.startsWith('-') ? 'del' : 'ctx') };
}

function formatDownstreamItemName(item) {
  if (typeof item === 'string') return item.trim();
  if (!item || typeof item !== 'object') return '';
  return String(item.title || item.name || item.label || item.id || item.uid || item.path || '').trim();
}

export function extractInlineArtifactDraftFromText(text) {
  const raw = String(text ?? '');
  if (!raw.includes('studio-artifact-draft')) return null;
  const matches = [];
  DRAFT_FENCE_RE.lastIndex = 0;
  let m;
  while ((m = DRAFT_FENCE_RE.exec(raw)) !== null) {
    matches.push(m[1]);
  }
  if (matches.length === 0) return null;
  try {
    const parsed = JSON.parse(String(matches[matches.length - 1] ?? '').trim());
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.artifacts)) return null;
    const artifacts = parsed.artifacts
      .filter(a => {
        if (!a || typeof a !== 'object') return false;
        const act = normalizeDraftAction(a.action);
        const tRef = String(a.targetRef ?? a.target ?? a.targetId ?? a.targetUid ?? '').trim();
        if (act === 'update' || act === 'deprecate') return Boolean(tRef);
        return Boolean(String(a.title || '').trim());
      })
      .slice(0, 20)
      .map((a, idx) => {
        const action = normalizeDraftAction(a.action);
        const targetRef = String(a.targetRef ?? a.target ?? a.targetId ?? a.targetUid ?? '').trim();
        const title = String(a.title || '').trim().slice(0, 300);
        const expectedTargetSha256 = String(a.expectedTargetSha256 || '').trim();
        const changeSummary = String(a.changeSummary || '').trim();
        const patchMode = String(a.patchMode || '').trim();
        return {
          alias: String(a.alias || a.refKey || `$${idx}`).trim(),
          action,
          ...(targetRef ? { targetRef } : {}),
          ...(expectedTargetSha256 ? { expectedTargetSha256 } : {}),
          ...(changeSummary ? { changeSummary } : {}),
          ...(patchMode ? { patchMode } : {}),
          type: String(a.type || 'requirement').trim().toLowerCase(),
          ...(a.customId || a.id ? { customId: String(a.customId ?? a.id).trim() } : {}),
          title,
          status: String(a.status || 'active').trim() || 'active',
          summary: String(a.summary || '').trim(),
          content: String(a.content || a.body || '').trim(),
          acceptanceCriteria: Array.isArray(a.acceptanceCriteria) ? a.acceptanceCriteria.map(x => String(x || '').trim()).filter(Boolean) : [],
          links: a.links && typeof a.links === 'object' ? a.links : {},
        };
      });
    if (artifacts.length === 0) return null;
    const hasMutate = artifacts.some(a => a.action === 'update' || a.action === 'deprecate');
    const defaultSummary = hasMutate
      ? `拟变更 ${artifacts.length} 份制品并自动同步关联`
      : `拟新建 ${artifacts.length} 份制品并自动建立关联`;
    return {
      summary: String(parsed.summary || parsed.note || defaultSummary).trim(),
      artifacts,
    };
  } catch {
    return null;
  }
}

export function buildFallbackDraftFromPrompt(userPrompt = '') {
  const cleanTitle = String(userPrompt || '')
    .replace(/^(请|帮我|请帮我|我们需要|我要|想|尝试|先|试着)/, '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 80) || '新建迭代需求与联动方案';
  return {
    summary: `围绕「${cleanTitle}」构建结构化需求与下游故事特性雏形`,
    artifacts: [
      {
        alias: '$0',
        type: 'requirement',
        title: cleanTitle,
        status: 'active',
        summary: String(userPrompt || cleanTitle).trim().slice(0, 400),
        content: String(userPrompt || cleanTitle).trim(),
        acceptanceCriteria: [`围绕「${cleanTitle}」完成边界核验与端到端实测通过`],
        links: {},
      },
      {
        alias: '$1',
        type: 'feature',
        title: `${cleanTitle}核心能力实现`,
        status: 'active',
        summary: `承接核心业务诉求并实现稳定校验能力`,
        content: `1. 承接需求实现主要能力闭环。\n2. 补齐边界异常处理并支持自动验证。`,
        links: { requirements: ['$0'] },
      },
      {
        alias: '$2',
        type: 'scenario',
        title: `${cleanTitle}主流程与异常边界验收`,
        status: 'active',
        content: `触发「${cleanTitle}」主操作并核验预期产出及边界拦截效果。`,
        acceptanceCriteria: ['主流程正常完成且产物校验通过', '缺参或受限条件触发清晰错误阻断'],
        links: { requirements: ['$0'], features: ['$1'] },
      },
    ],
  };
}

export function isPlanRestrictionReply(turn) {
  if (!turn || turn.role !== 'assistant' || turn.isStreaming || turn._recoveryDismissed) return false;
  if (turn.stopReason === 'permission_denied') return true;
  if (turn.artifactDraft && Array.isArray(turn.artifactDraft.artifacts) && turn.artifactDraft.artifacts.length > 0) return false;
  return PLAN_RESTRICTED_RE.test(String(turn.text || ''));
}

function findPrecedingUserPrompt(turns, curIdx, curTurn) {
  if (curTurn?.userPrompt) return String(curTurn.userPrompt);
  for (let i = curIdx - 1; i >= 0; i -= 1) {
    if (turns[i]?.role === 'user' && String(turns[i]?.text || '').trim()) {
      return String(turns[i].text).trim();
    }
  }
  return '';
}

export function renderPlanRestrictedRecoveryCard(doc, {
  turn,
  turns,
  idx,
  dlg,
  writable,
  triggerRetryExec,
  rerenderDialogue,
}) {
  const { mk, testBtn } = createDom(doc);
  const card = mk('div', null, 'st-notice-banner is-warn st-stage1-recovery-card');
  card.setAttribute('data-testid', 'dialogue-plan-restricted-recovery');
  const prevPrompt = findPrecedingUserPrompt(turns, idx, turn);

  const msgSpan = mk(
    'span',
    writable
      ? '该轮次停留在只读计划模式而未能直接操作仓库；您可以一键切换受控执行重试，或直接将当前构想转成多制品草案后拍板落盘。'
      : '当前工作台为只读模式，该轮次触发只读边界；可先生成多制品草案复制转交。',
  );
  const actRow = mk('div', null, 'st-graph-controls');

  const retryBtn = testBtn(
    '切换受控执行重试',
    'dialogue-plan-retry-exec-btn',
    'st-btn st-btn-amber st-btn-xs',
    () => {
      if (!writable || dlg.streamingActive || !prevPrompt) return;
      turn._recoveryDismissed = true;
      void triggerRetryExec?.(prevPrompt);
    },
    !writable || Boolean(dlg.streamingActive) || !prevPrompt,
  );
  retryBtn.setAttribute('data-dispatch', 'exec');

  const draftFallbackBtn = !turn.suppressFallbackDraft
    ? testBtn(
        '生成结构化多制品草案',
        'dialogue-plan-draft-fallback-btn',
        'st-btn st-btn-xs',
        () => {
          turn.artifactDraft = buildFallbackDraftFromPrompt(prevPrompt || turn.text);
          turn._draftSelected = turn.artifactDraft.artifacts.map(() => true);
          turn._recoveryDismissed = true;
          rerenderDialogue();
        },
      )
    : null;

  actRow.append(retryBtn, ...(draftFallbackBtn ? [draftFallbackBtn] : []));
  card.append(msgSpan, actRow);
  return card;
}

export function renderDialogueArtifactDraftCard(doc, {
  state = null,
  turn,
  dlg,
  curRepoId,
  writable,
  apiPost,
  onToast,
  opts,
  rerenderDialogue,
}) {
  const { mk, badge, testBtn } = createDom(doc);
  const draft = turn.artifactDraft;
  if (!draft || !Array.isArray(draft.artifacts) || draft.artifacts.length === 0) return null;
  if (!Array.isArray(turn._draftSelected) || turn._draftSelected.length !== draft.artifacts.length) {
    turn._draftSelected = draft.artifacts.map(() => true);
  }

  const card = mk('section', null, 'st-card st-wb-subcard st-stage1-draft-card');
  card.setAttribute('data-testid', 'dialogue-artifact-draft-card');

  const appliedRes = turn._draftAppliedResult;
  const appliedCreated = Array.isArray(appliedRes?.created) ? appliedRes.created : [];
  const appliedUpdated = Array.isArray(appliedRes?.updated) ? appliedRes.updated : [];
  const appliedDeprecated = Array.isArray(appliedRes?.deprecated) ? appliedRes.deprecated : [];
  const appliedTotal = appliedCreated.length + appliedUpdated.length + appliedDeprecated.length;
  const appliedHasMutate = appliedUpdated.length > 0 || appliedDeprecated.length > 0;

  const head = mk('div', null, 'st-focus-card-head');
  head.append(
    mk('strong', '方案变更预览'),
    appliedRes
      ? badge(
          appliedHasMutate
            ? `已应用 ${appliedTotal || appliedCreated.length} 项方案变更`
            : `已创建 ${appliedCreated.length} 项制品`,
          'emerald',
        )
      : badge(`包含 ${draft.artifacts.length} 项草案`, 'indigo'),
  );
  card.append(head);

  if (draft.summary) {
    card.append(mk('div', draft.summary, 'st-muted-xs'));
  }

  // E4：动态派生草案卡类型下拉列表，优先复用仓库配置 creatableTypes
  const dynamicCreatables = state?.wbCodeBackfill?.creatableTypes
    || opts?.snap?.artifactMeta?.creatableTypes
    || [];
  const mergedTypeMap = new Map(TYPE_OPTIONS);
  for (const ct of Array.isArray(dynamicCreatables) ? dynamicCreatables : []) {
    if (ct?.type) mergedTypeMap.set(ct.type, ct.displayName || ct.type);
  }
  for (const art of draft.artifacts) {
    if (art?.type && !mergedTypeMap.has(art.type)) mergedTypeMap.set(art.type, art.type);
  }
  const effectiveTypeOptions = [...mergedTypeMap.entries()];

  const listWrap = mk('div', null, 'st-focus-stack');
  draft.artifacts.forEach((art, aIdx) => {
    const actionKey = normalizeDraftAction(art.action);
    const actionMeta = DRAFT_ACTION_META[actionKey] || DRAFT_ACTION_META.create;
    const row = mk('div', null, 'st-draft-item-row');
    const cb = mk('input');
    cb.type = 'checkbox';
    cb.checked = Boolean(turn._draftSelected[aIdx]);
    cb.disabled = Boolean(appliedRes || turn._draftApplying || turn._draftUndoing);
    cb.setAttribute('data-testid', `dialogue-draft-check-${aIdx}`);
    cb.addEventListener('change', () => {
      turn._draftSelected[aIdx] = cb.checked;
      turn._draftPreview = null;
      rerenderDialogue();
    });

    const actBadge = badge(actionMeta.label, actionMeta.tone);
    actBadge.setAttribute('data-testid', `dialogue-draft-action-${aIdx}`);

    const typeSel = mk('select', null, 'st-select st-draft-type-select');
    typeSel.disabled = Boolean(appliedRes || turn._draftApplying || turn._draftUndoing);
    typeSel.setAttribute('data-testid', `dialogue-draft-type-${aIdx}`);
    for (const [tVal, tLbl] of effectiveTypeOptions) {
      const opt = mk('option', tLbl);
      opt.value = tVal;
      if (art.type === tVal) opt.selected = true;
      typeSel.append(opt);
    }
    typeSel.addEventListener('change', () => {
      art.type = typeSel.value;
      turn._draftPreview = null;
    });

    const displayTitle = String(art.title || '').trim()
      || String(art.changeSummary || '').trim()
      || String(art.targetRef || '').trim();
    const titleInp = mk('input', null, 'st-input st-draft-title-input');
    titleInp.value = displayTitle;
    titleInp.disabled = Boolean(appliedRes || turn._draftApplying || turn._draftUndoing);
    titleInp.placeholder = art.targetRef ? `目标：${art.targetRef}` : '输入制品标题…';
    titleInp.setAttribute('data-testid', `dialogue-draft-title-${aIdx}`);
    titleInp.addEventListener('input', () => {
      art.title = titleInp.value;
      turn._draftPreview = null;
    });

    const stSel = mk('select', null, 'st-select st-draft-status-select');
    stSel.disabled = Boolean(appliedRes || turn._draftApplying || turn._draftUndoing);
    stSel.setAttribute('data-testid', `dialogue-draft-status-${aIdx}`);
    const curStatus = String(art.status || 'active').trim() || 'active';
    const effectiveStatuses = STATUS_OPTIONS.includes(curStatus)
      ? STATUS_OPTIONS
      : [...STATUS_OPTIONS, curStatus];
    for (const sv of effectiveStatuses) {
      const opt = mk('option', formatHumanStatus(sv) || sv);
      opt.value = sv;
      if (curStatus === sv) opt.selected = true;
      stSel.append(opt);
    }
    stSel.addEventListener('change', () => {
      art.status = stSel.value;
      turn._draftPreview = null;
    });

    row.append(cb, actBadge, typeSel, titleInp, stSel);
    listWrap.append(row);
    if ((actionKey === 'update' || actionKey === 'deprecate') && art.targetRef && art.targetRef !== displayTitle) {
      const targetNote = art.changeSummary && art.changeSummary !== displayTitle
        ? `目标：${art.targetRef}（${art.changeSummary}）`
        : `目标：${art.targetRef}`;
      listWrap.append(mk('div', targetNote, 'st-muted-xs st-tabular'));
    }
  });
  card.append(listWrap);

  const selectedArtifacts = () => draft.artifacts.filter((_, i) => Boolean(turn._draftSelected[i]));

  const sessionIdForApi = dlg.activeSessionId || turn.serverSessionId || undefined;
  const turnIdForApi = turn.id || undefined;
  const actRow = mk('div', null, 'st-graph-controls');
  if (!appliedRes) {
    const chosenNow = selectedArtifacts();
    const hasMutateAction = chosenNow.some(a => a.action === 'update' || a.action === 'deprecate');
    const prevBtn = testBtn(
      turn._draftPreviewBusy ? '预检中…' : '预览变更影响与对比',
      'dialogue-preview-draft-btn',
      'st-btn st-btn-xs',
      async () => {
        const chosen = selectedArtifacts();
        if (typeof apiPost !== 'function' || chosen.length === 0 || turn._draftPreviewBusy) return;
        turn._draftPreviewBusy = true;
        turn._draftError = null;
        rerenderDialogue();
        let previewLoaded = false;
        try {
          const previewRes = await apiPost('/api/studio/artifacts/draft-preview', {
            repo: curRepoId,
            draft: { artifacts: chosen },
            ...(sessionIdForApi ? { sessionId: sessionIdForApi } : {}),
            ...(turnIdForApi ? { turnId: turnIdForApi } : {}),
          });
          turn._draftPreview = previewRes;
          if (previewRes?.previewToken) {
            turn._draftPreviewToken = previewRes.previewToken;
          }
          previewLoaded = Boolean(previewRes?.files?.length > 0);
        } catch (err) {
          turn._draftError = err?.message || '草案预检失败';
        } finally {
          turn._draftPreviewBusy = false;
          rerenderDialogue();
          if (previewLoaded) {
            const prevDetEl = lastPreviewDetByTurn.get(turn);
            prevDetEl?.scrollIntoView?.({ block: 'nearest' });
          }
        }
      },
      chosenNow.length === 0 || Boolean(turn._draftPreviewBusy),
    );

    const applyBtn = testBtn(
      turn._draftApplying
        ? (hasMutateAction ? '应用中…' : '保存中…')
        : (hasMutateAction ? '确认应用方案变更' : '确认保存并同步更新'),
      'dialogue-apply-draft-btn',
      'st-btn st-btn-emerald st-btn-xs',
      async () => {
        const chosen = selectedArtifacts();
        if (typeof apiPost !== 'function' || chosen.length === 0 || !writable || turn._draftApplying) return;
        turn._draftApplying = true;
        turn._draftError = null;
        rerenderDialogue();
        try {
          const previewToken = turn._draftPreview?.previewToken || undefined;
          const res = await apiPost('/api/studio/artifacts/apply-draft', {
            repo: curRepoId,
            draft: { artifacts: chosen },
            ...(previewToken ? { previewToken } : {}),
            ...(sessionIdForApi ? { sessionId: sessionIdForApi } : {}),
            ...(turnIdForApi ? { turnId: turnIdForApi } : {}),
            ...(Array.isArray(turn.backfillModuleIds) && turn.backfillModuleIds.length > 0
              ? { backfillModuleIds: turn.backfillModuleIds }
              : {}),
          });
          if (res?.code === 'READONLY_HANDOFF_REQUIRED') {
            turn._draftError = res.message || '只读模式下无法落盘';
            onToast?.(turn._draftError, { tone: 'amber' });
          } else {
            turn._draftAppliedResult = res;
            if (state) {
              delete ensureCleanShellState(state).requirements.dataByRepo[curRepoId];
              state.wbCodeBackfill = null;
            }
            const resMutated = (res.updated || []).length + (res.deprecated || []).length;
            const resTotal = (res.created || []).length + resMutated;
            onToast?.(
              resMutated > 0
                ? `已应用 ${resTotal} 项方案变更并自动同步关联`
                : `已确认写入 ${(res.created || []).length} 份制品并自动补齐双向关联`,
              { tone: 'emerald' },
            );
            await opts.onRefreshRepo?.();
            opts.onRequirementsChanged?.();
          }
        } catch (err) {
          turn._draftError = err?.message || '应用方案变更失败';
          onToast?.(turn._draftError, { tone: 'warn' });
        } finally {
          turn._draftApplying = false;
          rerenderDialogue();
        }
      },
      !writable || chosenNow.length === 0 || Boolean(turn._draftApplying),
    );
    const undoHint = mk('span', '（保存后支持一键撤销）', 'st-muted-xs');
    actRow.append(prevBtn, applyBtn, undoHint);
  } else {
    const detApplied = mk('details', null, 'st-page-diagnostics-fold');
    detApplied.setAttribute('data-preserve-key', `dlg-draft-done-${turn.id}`);
    const appliedItems = [
      ...appliedCreated.map(c => ({ ...c, _tag: '[新建]' })),
      ...appliedUpdated.map(c => ({ ...c, _tag: '[修订]' })),
      ...appliedDeprecated.map(c => ({ ...c, _tag: '[废止]' })),
    ];
    detApplied.append(
      mk(
        'summary',
        appliedHasMutate
          ? `已应用 ${appliedItems.length} 项方案变更（点击核对编号与路径）`
          : `已写入 ${appliedCreated.length} 份文件（点击核对编号与路径）`,
      ),
    );
    const b = mk('div', null, 'st-page-diagnostics-body');
    for (const c of appliedItems) {
      b.append(mk('div', `${appliedHasMutate ? `${c._tag} ` : ''}${c.id}：${c.path}`, 'st-muted-xs st-tabular'));
    }
    detApplied.append(b);
    card.append(detApplied);

    if (appliedRes.txnId && writable) {
      const undoBtn = testBtn(
        turn._draftUndoing ? '撤销中…' : '撤销本次应用',
        'dialogue-draft-undo-btn',
        'st-btn st-btn-amber st-btn-xs',
        async () => {
          if (typeof apiPost !== 'function' || turn._draftUndoing) return;
          turn._draftUndoing = true;
          turn._draftError = null;
          rerenderDialogue();
          try {
            const undoRes = await apiPost('/api/studio/txn/discard', {
              repo: curRepoId,
              txnId: appliedRes.txnId,
            });
            if (undoRes?.code === 'ROLLBACK_SUPERSEDED') {
              turn._draftError = '无法撤销本次应用：仓库文件在之后已被其他操作修改（内容已漂移），请核对最新内容后再调整';
              onToast?.(turn._draftError, { tone: 'warn' });
            } else {
              turn._draftAppliedResult = null;
              turn._draftPreview = null;
              turn._draftError = null;
              if (state) {
                delete ensureCleanShellState(state).requirements.dataByRepo[curRepoId];
                state.wbCodeBackfill = null;
              }
              onToast?.('已撤销本次方案应用并恢复仓库文件', { tone: 'emerald' });
              await opts.onRefreshRepo?.();
              opts.onRequirementsChanged?.();
            }
          } catch (err) {
            const { status, code } = extractErrorCodeAndStatus(err);
            if (status === 409 || code === 'ROLLBACK_SUPERSEDED') {
              turn._draftError = '无法撤销本次应用：仓库文件在之后已被其他操作修改（内容已漂移），请核对最新内容后再调整';
            } else {
              turn._draftError = err?.message || '撤销本次应用失败';
            }
            onToast?.(turn._draftError, { tone: 'warn' });
          } finally {
            turn._draftUndoing = false;
            rerenderDialogue();
          }
        },
        Boolean(turn._draftUndoing),
      );
      actRow.append(undoBtn);
    }

    if (typeof opts.onOpenTab === 'function') {
      actRow.append(testBtn('前往 ② 需求清单查看 ›', 'dialogue-draft-goto-req-btn', 'st-btn st-btn-xs', () => {
        opts.onOpenTab('requirements');
      }));
    }
  }
  card.append(actRow);

  if (turn._draftError) {
    card.append(mk('div', turn._draftError, 'st-notice-banner is-warn'));
  }

  if (turn._draftPreview?.files?.length > 0) {
    const prev = turn._draftPreview;
    const prevDet = mk('details', null, 'st-page-diagnostics-fold');
    prevDet.setAttribute('data-testid', 'dialogue-draft-preview-details');
    prevDet.setAttribute('data-preserve-key', `dlg-draft-prev-${turn.id}`);
    prevDet.open = true;
    const createdCnt = Number.isFinite(Number(prev.createdCount))
      ? Number(prev.createdCount)
      : prev.files.filter(f => f?.action === 'create').length;
    const updatedCnt = Number.isFinite(Number(prev.updatedCount))
      ? Number(prev.updatedCount)
      : prev.files.filter(f => f?.action === 'update').length;
    const deprecatedCnt = Number.isFinite(Number(prev.deprecatedCount))
      ? Number(prev.deprecatedCount)
      : prev.files.filter(f => f?.action === 'deprecate').length;
    const linksCnt = Number.isFinite(Number(prev.updatedLinksCount)) ? Number(prev.updatedLinksCount) : 0;
    const summaryParts = [];
    if (createdCnt > 0 || (updatedCnt === 0 && deprecatedCnt === 0)) summaryParts.push(`新增 ${createdCnt} 份`);
    if (updatedCnt > 0) summaryParts.push(`修订 ${updatedCnt} 份`);
    if (deprecatedCnt > 0) summaryParts.push(`废止 ${deprecatedCnt} 份`);
    if (linksCnt > 0 || (updatedCnt === 0 && deprecatedCnt === 0)) summaryParts.push(`同步更新关联方案 ${linksCnt} 份`);
    prevDet.append(mk('summary', `预检结果：${summaryParts.join('，')}`));
    const prevBody = mk('div', null, 'st-page-diagnostics-body');
    const shownDangling = new Set();
    for (const f of prev.files) {
      const fMeta = DRAFT_ACTION_META[f?.action];
      const actTag = fMeta ? fMeta.tag : '[更新连线]';
      const fTitle = String(f?.title || '').trim();
      const fLabel = fTitle && fTitle !== f?.id ? `${f.id || ''}（${fTitle}）` : (f?.id || fTitle || '');
      prevBody.append(mk('div', `${actTag} ${fLabel} -> ${f.path || ''}`, 'st-muted-xs st-tabular'));

      if (Array.isArray(f?.diffLines) && f.diffLines.length > 0) {
        const diffBox = mk('div', null, 'st-draft-diff-lines');
        diffBox.setAttribute('data-testid', 'dialogue-draft-diff-lines');
        for (const rawLine of f.diffLines) {
          const parsedLine = formatDiffLineEntry(rawLine);
          if (!parsedLine) continue;
          const lineEl = mk('div', parsedLine.text, `st-muted-xs st-tabular st-draft-diff-line is-${parsedLine.kind}`);
          diffBox.append(lineEl);
        }
        prevBody.append(diffBox);
      }

      if (Array.isArray(f?.danglingDownstream) && f.danglingDownstream.length > 0) {
        const names = f.danglingDownstream.map(formatDownstreamItemName).filter(Boolean);
        for (const n of names) shownDangling.add(n);
        if (names.length > 0) {
          const warnEl = mk(
            'div',
            `废止影响警告：以下下游条目仍引用「${fTitle || f?.id || f?.path || '该条目'}」：${names.join('、')}`,
            'st-notice-banner is-warn',
          );
          warnEl.setAttribute('data-testid', 'dialogue-draft-dangling-warning');
          prevBody.append(warnEl);
        }
      }
    }
    if (Array.isArray(prev.danglingDownstream) && prev.danglingDownstream.length > 0) {
      const extraNames = prev.danglingDownstream
        .map(formatDownstreamItemName)
        .filter(n => n && !shownDangling.has(n));
      if (extraNames.length > 0) {
        const topWarnEl = mk(
          'div',
          `废止影响警告：以下下游条目仍引用拟废止内容：${extraNames.join('、')}`,
          'st-notice-banner is-warn',
        );
        topWarnEl.setAttribute('data-testid', 'dialogue-draft-dangling-warning');
        prevBody.append(topWarnEl);
      }
    }
    prevDet.append(prevBody);
    lastPreviewDetByTurn.set(turn, prevDet);
    card.append(prevDet);
  }

  return card;
}
