// @requirement REQ-STUDIO-026
// @feature STU027
// @scenario S-032
// @design design-studio-ui-architecture
// 阶段①受限计划恢复行动卡与多制品结构化草案预览/一键落盘卡

import { formatHumanStatus } from '../../human-semantic-summary.mjs';
import { createDom } from './shared-dom.mjs';
import { ensureCleanShellState } from './state-and-tree.mjs';

const DRAFT_FENCE_RE = /```studio-artifact-draft[ \t]*\r?\n([\s\S]*?)```/gi;
const PLAN_RESTRICTED_RE = /计划阶段.{0,12}(?:命令|工具|写|执行)?受限|由于当前计划阶段|permission_denied|只读模式下工具权限受限|无法在只读计划模式下/i;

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
      .filter(a => a && typeof a === 'object' && String(a.title || '').trim())
      .slice(0, 20)
      .map((a, idx) => ({
        alias: String(a.alias || a.refKey || `$${idx}`).trim(),
        type: String(a.type || 'requirement').trim().toLowerCase(),
        ...(a.customId || a.id ? { customId: String(a.customId ?? a.id).trim() } : {}),
        title: String(a.title).trim().slice(0, 300),
        status: String(a.status || 'active').trim() || 'active',
        summary: String(a.summary || '').trim(),
        content: String(a.content || a.body || '').trim(),
        acceptanceCriteria: Array.isArray(a.acceptanceCriteria) ? a.acceptanceCriteria.map(x => String(x || '').trim()).filter(Boolean) : [],
        links: a.links && typeof a.links === 'object' ? a.links : {},
      }));
    if (artifacts.length === 0) return null;
    return {
      summary: String(parsed.summary || parsed.note || `拟新建 ${artifacts.length} 份制品并自动建立关联`).trim(),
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

  const head = mk('div', null, 'st-focus-card-head');
  head.append(
    mk('strong', '可应用的多制品结构化草案'),
    turn._draftAppliedResult
      ? badge(`已创建 ${(turn._draftAppliedResult.created || []).length} 项制品`, 'emerald')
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
    const row = mk('div', null, 'st-draft-item-row');
    const cb = mk('input');
    cb.type = 'checkbox';
    cb.checked = Boolean(turn._draftSelected[aIdx]);
    cb.disabled = Boolean(turn._draftAppliedResult || turn._draftApplying);
    cb.setAttribute('data-testid', `dialogue-draft-check-${aIdx}`);
    cb.addEventListener('change', () => {
      turn._draftSelected[aIdx] = cb.checked;
      rerenderDialogue();
    });

    const typeSel = mk('select', null, 'st-select st-draft-type-select');
    typeSel.disabled = Boolean(turn._draftAppliedResult || turn._draftApplying);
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

    const titleInp = mk('input', null, 'st-input st-draft-title-input');
    titleInp.value = art.title || '';
    titleInp.disabled = Boolean(turn._draftAppliedResult || turn._draftApplying);
    titleInp.placeholder = '输入制品标题…';
    titleInp.setAttribute('data-testid', `dialogue-draft-title-${aIdx}`);
    titleInp.addEventListener('input', () => {
      art.title = titleInp.value;
      turn._draftPreview = null;
    });

    const stSel = mk('select', null, 'st-select st-draft-status-select');
    stSel.disabled = Boolean(turn._draftAppliedResult || turn._draftApplying);
    stSel.setAttribute('data-testid', `dialogue-draft-status-${aIdx}`);
    for (const sv of STATUS_OPTIONS) {
      const opt = mk('option', formatHumanStatus(sv) || sv);
      opt.value = sv;
      if ((art.status || 'active') === sv) opt.selected = true;
      stSel.append(opt);
    }
    stSel.addEventListener('change', () => {
      art.status = stSel.value;
      turn._draftPreview = null;
    });

    row.append(cb, typeSel, titleInp, stSel);
    listWrap.append(row);
  });
  card.append(listWrap);

  const selectedArtifacts = () => draft.artifacts.filter((_, i) => Boolean(turn._draftSelected[i]));

  if (turn._draftPreview?.files?.length > 0) {
    const prevDet = mk('details', null, 'st-page-diagnostics-fold');
    prevDet.setAttribute('data-testid', 'dialogue-draft-preview-details');
    prevDet.setAttribute('data-preserve-key', `dlg-draft-prev-${turn.id}`);
    prevDet.open = true;
    prevDet.append(mk('summary', `预检结果：新增 ${turn._draftPreview.createdCount} 份，补齐反向关联 ${turn._draftPreview.updatedLinksCount} 份`));
    const prevBody = mk('div', null, 'st-page-diagnostics-body');
    for (const f of turn._draftPreview.files) {
      prevBody.append(mk('div', `${f.action === 'create' ? '[新建]' : '[更新连线]'} ${f.id} -> ${f.path}`, 'st-muted-xs st-tabular'));
    }
    prevDet.append(prevBody);
    card.append(prevDet);
  }

  if (turn._draftError) {
    card.append(mk('div', turn._draftError, 'st-notice-banner is-warn'));
  }

  const actRow = mk('div', null, 'st-graph-controls');
  if (!turn._draftAppliedResult) {
    const prevBtn = testBtn(
      turn._draftPreviewBusy ? '预检中…' : '预检编号与关联边',
      'dialogue-preview-draft-btn',
      'st-btn st-btn-xs',
      async () => {
        const chosen = selectedArtifacts();
        if (typeof apiPost !== 'function' || chosen.length === 0 || turn._draftPreviewBusy) return;
        turn._draftPreviewBusy = true;
        turn._draftError = null;
        rerenderDialogue();
        try {
          turn._draftPreview = await apiPost('/api/studio/artifacts/draft-preview', {
            repo: curRepoId,
            draft: { artifacts: chosen },
          });
        } catch (err) {
          turn._draftError = err?.message || '草案预检失败';
        } finally {
          turn._draftPreviewBusy = false;
          rerenderDialogue();
        }
      },
      selectedArtifacts().length === 0 || Boolean(turn._draftPreviewBusy),
    );

    const applyBtn = testBtn(
      turn._draftApplying ? '写入中…' : '确认创建至仓库',
      'dialogue-apply-draft-btn',
      'st-btn st-btn-emerald st-btn-xs',
      async () => {
        const chosen = selectedArtifacts();
        if (typeof apiPost !== 'function' || chosen.length === 0 || !writable || turn._draftApplying) return;
        turn._draftApplying = true;
        turn._draftError = null;
        rerenderDialogue();
        try {
          const res = await apiPost('/api/studio/artifacts/apply-draft', {
            repo: curRepoId,
            draft: { artifacts: chosen },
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
            onToast?.(`已确认写入 ${(res.created || []).length} 份制品并自动补齐双向关联`, { tone: 'emerald' });
            await opts.onRefreshRepo?.();
            opts.onRequirementsChanged?.();
          }
        } catch (err) {
          turn._draftError = err?.message || '创建制品失败';
          onToast?.(turn._draftError, { tone: 'warn' });
        } finally {
          turn._draftApplying = false;
          rerenderDialogue();
        }
      },
      !writable || selectedArtifacts().length === 0 || Boolean(turn._draftApplying),
    );
    actRow.append(prevBtn, applyBtn);
  } else {
    const detApplied = mk('details', null, 'st-page-diagnostics-fold');
    detApplied.setAttribute('data-preserve-key', `dlg-draft-done-${turn.id}`);
    detApplied.append(mk('summary', `已写入 ${(turn._draftAppliedResult.created || []).length} 份文件（点击核对编号与路径）`));
    const b = mk('div', null, 'st-page-diagnostics-body');
    for (const c of turn._draftAppliedResult.created || []) {
      b.append(mk('div', `${c.id}：${c.path}`, 'st-muted-xs st-tabular'));
    }
    detApplied.append(b);
    card.append(detApplied);

    if (typeof opts.onOpenTab === 'function') {
      actRow.append(testBtn('前往 ② 需求清单查看 ›', 'dialogue-draft-goto-req-btn', 'st-btn st-btn-xs', () => {
        opts.onOpenTab('requirements');
      }));
    }
  }
  card.append(actRow);
  return card;
}
