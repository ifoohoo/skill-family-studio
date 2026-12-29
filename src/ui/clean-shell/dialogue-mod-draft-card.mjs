// @requirement REQ-STUDIO-026
// @feature STU027
// @scenario S-032
// @design design-studio-ui-architecture
// 阶段①受限计划恢复行动卡与多制品结构化草案预览/一键落盘卡

import { t, formatList, resolveServerMessage } from '../../i18n.mjs';
import { formatHumanStatus } from '../../human-semantic-summary.mjs';
import { createDom } from './shared-dom.mjs';
import { ensureCleanShellState, extractErrorCodeAndStatus } from './state-and-tree.mjs';
import { extractArtifactDraftFences } from './artifact-draft-fence.mjs';
import {
  buildFallbackDraftArtifacts,
  collectUnsupportedCreateTypes,
  formatSupportedTypeLabels,
  pickDefaultCreateType,
  resolveCreatableTypesFromContext,
} from './draft-creatable-support.mjs';

const PLAN_RESTRICTED_RE = /计划阶段.{0,12}(?:命令|工具|写|执行)?受限|由于当前计划阶段|permission_denied|只读模式下工具权限受限|无法在只读计划模式下/i;
const lastPreviewDetByTurn = new WeakMap();

const TYPE_OPTIONS = Object.freeze([
  ['requirement', t('dialogue.requirement_ui_1731')],
  ['user_story', t('dialogue.user_story')],
  ['feature', t('dialogue.feature')],
  ['scenario', t('dialogue.acceptance_scenario')],
  ['decision', t('dialogue.text_ui_1735')],
  ['design', t('dialogue.design')],
  ['cli_contract', t('dialogue.command_row_contract')],
  ['data_contract', t('dialogue.contract')],
  ['agent_skill', t('dialogue.skill_spec')],
  ['skill_test_plan', t('dialogue.test_proposal')],
  ['spec', t('dialogue.spec')],
]);

const STATUS_OPTIONS = Object.freeze(['active', 'planned', 'accepted', 'verified']);
const VALID_PATCH_MODES = new Set(['append_section', 'merge_fields', 'replace_body']);
const MATURE_STATUSES = new Set(['active', 'accepted', 'verified', 'implemented', 'released']);
const DRAFT_STATUSES = new Set(['planned', 'draft', 'proposed']);
const DRAFT_TYPE_OVERRIDDEN = new WeakSet();
const UI_RENAME_TITLE_ARTIFACTS = new WeakSet();
const UI_ALLOW_DOWNGRADE_ARTIFACTS = new WeakSet();

function serializeDraftArtifactForApi(art) {
  const out = { ...art };
  delete out.renameTitle;
  delete out.allowStatusDowngrade;
  delete out.allowDestructiveReplace;
  if (art.renameTitle === true && UI_RENAME_TITLE_ARTIFACTS.has(art)) out.renameTitle = true;
  if (art.allowStatusDowngrade === true && UI_ALLOW_DOWNGRADE_ARTIFACTS.has(art)) out.allowStatusDowngrade = true;
  if (out.status === '' || out.status == null) delete out.status;
  if (out.action === 'update' && out.renameTitle !== true) delete out.title;
  return out;
}

function resolveDraftStatusMeta(artifactMeta, type) {
  const creatableTypes = Array.isArray(artifactMeta?.creatableTypes) ? artifactMeta.creatableTypes : [];
  const cfg = creatableTypes.find(c => c && String(c.type) === String(type)) || null;
  const typeStatuses = Array.isArray(cfg?.statuses) ? cfg.statuses.map(s => String(s ?? '').trim()).filter(Boolean) : [];
  const globalStatuses = Array.isArray(artifactMeta?.allowedStatuses) ? artifactMeta.allowedStatuses.map(s => String(s ?? '').trim()).filter(Boolean) : [];
  const allowedStatuses = typeStatuses.length > 0 ? typeStatuses : (globalStatuses.length > 0 ? globalStatuses : [...STATUS_OPTIONS]);
  const rawDefault = String(cfg?.defaultStatus ?? '').trim();
  const defaultStatus = allowedStatuses.includes('draft')
    ? 'draft'
    : (rawDefault && allowedStatuses.includes(rawDefault) ? rawDefault : (allowedStatuses.includes('active') ? 'active' : allowedStatuses[0]));
  return { allowedStatuses, defaultStatus };
}

function findDraftTargetNode(nodes, targetRef) {
  const ref = String(targetRef ?? '').trim();
  if (!ref || !Array.isArray(nodes)) return null;
  return nodes.find(n => n && [n.uid, n.target, n.code, n.id, n.path].some(v => String(v ?? '') === ref)) || null;
}

function normalizeDraftArtifactStatus(art, { actionKey, artifactMeta, nodes }) {
  const targetNode = (actionKey === 'update' || actionKey === 'deprecate') ? findDraftTargetNode(nodes, art?.targetRef) : null;
  if (actionKey === 'update' && targetNode?.type && !DRAFT_TYPE_OVERRIDDEN.has(art)) art.type = String(targetNode.type);
  const { allowedStatuses, defaultStatus } = resolveDraftStatusMeta(artifactMeta, art.type);
  let curStatus = String(art.status ?? '').trim();
  let keepOriginal = false;
  if (actionKey === 'update') {
    const originalStatus = String(targetNode?.status ?? '').trim();
    if (!curStatus) {
      if (originalStatus && allowedStatuses.includes(originalStatus)) { curStatus = originalStatus; art.status = curStatus; }
      else { curStatus = ''; art.status = ''; keepOriginal = true; }
    } else if (!allowedStatuses.includes(curStatus)) {
      curStatus = originalStatus && allowedStatuses.includes(originalStatus) ? originalStatus : defaultStatus;
      art.status = curStatus;
    }
  } else if (!curStatus || !allowedStatuses.includes(curStatus)) {
    curStatus = defaultStatus; art.status = curStatus;
  }
  return { targetNode, allowedStatuses, defaultStatus, curStatus, keepOriginal, disabled: actionKey === 'deprecate' };
}

const DRAFT_ACTION_META = Object.freeze({
  create: { get label() { return t('dialogue.create'); }, tone: 'emerald', get tag() { return t('dialogue.create_ui_1741'); } },
  update: { get label() { return t('dialogue.revision_ui_1742'); }, tone: 'indigo', get tag() { return t('dialogue.revision_ui_1743'); } },
  deprecate: { get label() { return t('dialogue.text_ui_1744'); }, tone: 'amber', get tag() { return t('dialogue.text_ui_1745'); } },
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

export function extractInlineArtifactDraftFromText(text, context = {}) {
  const supportedCreatables = resolveCreatableTypesFromContext(context);
  const raw = String(text ?? '');
  if (!raw.includes('studio-artifact-draft')) return null;
  const matches = extractArtifactDraftFences(raw);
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
        const rawTitle = String(a.title || '').trim().slice(0, 300);
        const title = action === 'update' ? '' : rawTitle;
        const expectedTargetSha256 = String(a.expectedTargetSha256 || '').trim();
        let changeSummary = String(a.changeSummary || '').trim();
        if (action === 'update' && !changeSummary && rawTitle) changeSummary = rawTitle.slice(0, 1000);
        const rawPatchMode = String(a.patchMode ?? '').trim();
        const lowerPatchMode = rawPatchMode.toLowerCase();
        const patchMode = VALID_PATCH_MODES.has(lowerPatchMode) ? lowerPatchMode : rawPatchMode;
        const rawStatus = String(a.status ?? '').trim();
        const status = action === 'create'
          ? (rawStatus || 'active')
          : (action === 'update'
            ? (DRAFT_STATUSES.has(rawStatus.toLowerCase()) ? '' : rawStatus)
            : rawStatus);
        const rawType = String(a.type || '').trim().toLowerCase();
        const type = action === 'create' ? (rawType || pickDefaultCreateType(supportedCreatables, 'requirement')) : rawType;
        return {
          alias: String(a.alias || a.refKey || `$${idx}`).trim(),
          action,
          ...(targetRef ? { targetRef } : {}),
          ...(expectedTargetSha256 ? { expectedTargetSha256 } : {}),
          ...(changeSummary ? { changeSummary } : {}),
          ...(patchMode ? { patchMode } : {}),
          ...(type ? { type } : {}),
          ...(a.customId || a.id ? { customId: String(a.customId ?? a.id).trim() } : {}),
          ...(title ? { title } : {}),
          status,
          summary: String(a.summary || '').trim(),
          content: String(a.content || a.body || '').trim(),
          acceptanceCriteria: Array.isArray(a.acceptanceCriteria) ? a.acceptanceCriteria.map(x => String(x || '').trim()).filter(Boolean) : [],
          links: a.links && typeof a.links === 'object' ? a.links : {},
        };
      });
    if (artifacts.length === 0) return null;
    const hasMutate = artifacts.some(a => a.action === 'update' || a.action === 'deprecate');
    const defaultSummary = hasMutate
      ? t('dialogue.change_artifacts_length_artifact_auto_sync', { length: artifacts.length })
      : t('dialogue.create_artifacts_length_artifact_auto', { length: artifacts.length });
    return {
      summary: String(parsed.summary || parsed.note || defaultSummary).trim(),
      artifacts,
    };
  } catch {
    return null;
  }
}

export function buildFallbackDraftFromPrompt(userPrompt = '', context = {}) {
  const cleanTitle = String(userPrompt || '')
    .replace(/^(请|帮我|请帮我|我们需要|我要|想|尝试|先|试着)/, '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 80) || t('dialogue.create_iteration_requirement_proposal');
  const supportedCreatables = resolveCreatableTypesFromContext(context);
  return {
    summary: t('dialogue.cleantitle_structured_requirement_downstream_story_feature', { clean_title: cleanTitle }),
    artifacts: buildFallbackDraftArtifacts(cleanTitle, String(userPrompt || cleanTitle).trim(), supportedCreatables),
  };
}

export function isPlanRestrictionEligibleTurn(turn) {
  if (!turn) return false;
  const profile = String(turn.toolProfile || '').trim().toLowerCase();
  const tier = String(turn.dispatchTier || '').trim().toLowerCase();
  if (profile === 'readonly' || tier === 'think') return true;
  if (!profile && !tier) return true;
  return false;
}

export function isPlanRestrictionReply(turn) {
  if (!turn || turn.role !== 'assistant' || turn.isStreaming || turn._recoveryDismissed) return false;
  if (!isPlanRestrictionEligibleTurn(turn)) return false;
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
  opts,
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
      ? t('dialogue.round_readonly_action_repo_switch_controlled_row_current_concept_artifact_confirm')
      : t('dialogue.current_workbench_readonly_round_readonly_generate_artifact_copy'),
  );
  const actRow = mk('div', null, 'st-graph-controls');

  const retryBtn = testBtn(
    t('dialogue.switch_controlled_row'),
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
        t('dialogue.generate_structured_artifact'),
        'dialogue-plan-draft-fallback-btn',
        'st-btn st-btn-xs',
        () => {
          turn.artifactDraft = buildFallbackDraftFromPrompt(prevPrompt || turn.text, opts);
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

  const card = mk('section', null, 'st-stage1-draft-card');
  card.setAttribute('data-testid', 'dialogue-artifact-draft-card');

  const appliedRes = turn._draftAppliedResult;
  const appliedCreated = Array.isArray(appliedRes?.created) ? appliedRes.created : [];
  const appliedUpdated = Array.isArray(appliedRes?.updated) ? appliedRes.updated : [];
  const appliedDeprecated = Array.isArray(appliedRes?.deprecated) ? appliedRes.deprecated : [];
  const appliedTotal = appliedCreated.length + appliedUpdated.length + appliedDeprecated.length;
  const appliedHasMutate = appliedUpdated.length > 0 || appliedDeprecated.length > 0;

  const head = mk('div', null, 'st-focus-card-head');
  head.append(
    mk('strong', t('dialogue.proposal_change')),
    appliedRes
      ? badge(
          appliedHasMutate
            ? t('dialogue.apply_appliedtotal_appliedcreated_length_item_proposal_change', { applied_total: appliedTotal || appliedCreated.length })
            : t('dialogue.appliedcreated_length_item_artifact', { length: appliedCreated.length }),
          'emerald',
        )
      : badge(t('dialogue.draft_artifacts_length_item', { length: draft.artifacts.length }), 'indigo'),
  );
  card.append(head);

  if (draft.summary) {
    card.append(mk('div', draft.summary, 'st-muted-xs'));
  }

  // E4：动态派生草案卡类型下拉列表，优先复用仓库配置 creatableTypes
  const artifactMeta = opts?.snap?.artifactMeta || (state?.snap?.repoId === curRepoId ? state.snap.artifactMeta : null) || null;
  const snapNodes = Array.isArray(opts?.snap?.nodes)
    ? opts.snap.nodes
    : (Array.isArray(state?.snap?.nodes) ? state.snap.nodes : []);
  const dynamicCreatables = state?.wbCodeBackfill?.creatableTypes
    || artifactMeta?.creatableTypes
    || opts?.snap?.artifactMeta?.creatableTypes
    || [];
  const supportedCreatables = resolveCreatableTypesFromContext({
    creatableTypes: dynamicCreatables,
    artifactMeta,
    snap: opts?.snap || (state?.snap?.repoId === curRepoId ? state.snap : null),
  });
  const unsupportedCreateTypes = collectUnsupportedCreateTypes(draft.artifacts, supportedCreatables);
  const mergedTypeMap = new Map(TYPE_OPTIONS);
  for (const ct of Array.isArray(dynamicCreatables) ? dynamicCreatables : []) {
    if (ct?.type) mergedTypeMap.set(ct.type, ct.displayName || ct.type);
  }
  for (const art of draft.artifacts) {
    if (art?.type && !mergedTypeMap.has(art.type)) mergedTypeMap.set(art.type, art.type);
  }
  const effectiveTypeOptions = [...mergedTypeMap.entries()];
  if (unsupportedCreateTypes.length > 0) {
    const unsupportedWarn = mk('div', null, 'st-notice-banner is-warn st-draft-unsupported-banner');
    unsupportedWarn.setAttribute('data-testid', 'dialogue-draft-unsupported-type-banner');
    unsupportedWarn.append(
      mk('strong', t('dialogue.draft_unsupported_type_heading', { types: unsupportedCreateTypes.join(', ') })),
      mk('div', t('dialogue.draft_unsupported_type_guide', { supported: formatSupportedTypeLabels(supportedCreatables) })),
    );
    if (writable && typeof rerenderDialogue === 'function') {
      const docEditBtn = testBtn(t('dialogue.draft_unsupported_doc_edit_btn'), 'dialogue-draft-unsupported-doc-edit-btn', 'st-btn st-btn-xs', () => {
        if (dlg) {
          dlg.execProfileByRepo = dlg.execProfileByRepo || {};
          dlg.execProfileByRepo[curRepoId] = 'doc_edit';
          dlg.activeSessionMetaByRepo = dlg.activeSessionMetaByRepo || {};
          if (dlg.activeSessionMetaByRepo[curRepoId]) {
            dlg.activeSessionMetaByRepo[curRepoId] = { ...dlg.activeSessionMetaByRepo[curRepoId], toolProfile: 'doc_edit' };
          }
          if (dlg.pendingExecPrefill && dlg.pendingExecPrefill.repoId === curRepoId) {
            dlg.pendingExecPrefill = { ...dlg.pendingExecPrefill, toolProfile: 'doc_edit' };
          }
        }
        onToast?.(t('dialogue.draft_unsupported_switched_doc_edit'), { tone: 'indigo' });
        rerenderDialogue();
      });
      unsupportedWarn.append(docEditBtn);
    }
    card.append(unsupportedWarn);
  }

  const listWrap = mk('div', null, 'st-focus-stack');
  draft.artifacts.forEach((art, aIdx) => {
    const actionKey = normalizeDraftAction(art.action);
    const actionMeta = DRAFT_ACTION_META[actionKey] || DRAFT_ACTION_META.create;
    const statusState = normalizeDraftArtifactStatus(art, { actionKey, artifactMeta, nodes: snapNodes });
    if (art?.type && !mergedTypeMap.has(art.type)) {
      mergedTypeMap.set(art.type, art.type);
      effectiveTypeOptions.push([art.type, art.type]);
    }
    const rowUnsupported = actionKey === 'create' && unsupportedCreateTypes.includes(String(art.type || '').trim());
    const row = mk('div', null, 'st-draft-item-row');
    if (rowUnsupported) row.setAttribute('data-unsupported-type', '1');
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
      DRAFT_TYPE_OVERRIDDEN.add(art);
      const nextMeta = resolveDraftStatusMeta(artifactMeta, art.type);
      const cur = String(art.status ?? '').trim();
      if (actionKey !== 'update' && (!cur || !nextMeta.allowedStatuses.includes(cur))) art.status = nextMeta.defaultStatus;
      turn._draftPreview = null;
      rerenderDialogue?.();
    });

    const isMutateRow = actionKey === 'update' || actionKey === 'deprecate';
    const targetRefText = String(art.targetRef || '').trim();
    const originalTitle = String(statusState.targetNode?.title || targetRefText || '').trim();
    const displayTitle = isMutateRow
      ? (originalTitle || targetRefText)
      : (String(art.title || '').trim() || String(art.changeSummary || '').trim() || targetRefText);
    const titleInp = mk('input', null, 'st-input st-draft-title-input');
    titleInp.value = displayTitle;
    titleInp.disabled = Boolean(appliedRes || turn._draftApplying || turn._draftUndoing || actionKey === 'deprecate');
    titleInp.placeholder = art.targetRef ? t('dialogue.art_targetref', { target_ref: art.targetRef }) : t('dialogue.input_artifact_title');
    titleInp.setAttribute('data-testid', `dialogue-draft-title-${aIdx}`);
    titleInp.addEventListener('input', () => {
      if (actionKey === 'deprecate') return;
      if (actionKey === 'update') {
        const nextTitle = String(titleInp.value ?? '').trim();
        if (nextTitle && nextTitle !== originalTitle) {
          art.title = nextTitle;
          art.renameTitle = true;
          UI_RENAME_TITLE_ARTIFACTS.add(art);
        } else {
          delete art.title;
          delete art.renameTitle;
          UI_RENAME_TITLE_ARTIFACTS.delete(art);
        }
      } else {
        art.title = titleInp.value;
      }
      turn._draftPreview = null;
    });

    const stSel = mk('select', null, 'st-select st-draft-status-select');
    stSel.disabled = Boolean(appliedRes || turn._draftApplying || turn._draftUndoing || statusState.disabled);
    stSel.setAttribute('data-testid', `dialogue-draft-status-${aIdx}`);
    const curStatus = statusState.curStatus;
    if (actionKey === 'update' && statusState.keepOriginal) {
      const keepOpt = mk('option', t('dialogue.keep_original_status'));
      keepOpt.value = '';
      keepOpt.selected = curStatus === '';
      stSel.append(keepOpt);
    }
    for (const sv of statusState.allowedStatuses) {
      const opt = mk('option', formatHumanStatus(sv) || sv);
      opt.value = sv;
      if (curStatus === sv) opt.selected = true;
      stSel.append(opt);
    }
    stSel.addEventListener('change', () => {
      if (statusState.disabled) return;
      const nextStatus = String(stSel.value ?? '').trim();
      art.status = nextStatus;
      if (actionKey === 'update') {
        const origStatus = String(statusState.targetNode?.status ?? '').trim().toLowerCase();
        if (MATURE_STATUSES.has(origStatus) && DRAFT_STATUSES.has(nextStatus.toLowerCase())) {
          art.allowStatusDowngrade = true;
          UI_ALLOW_DOWNGRADE_ARTIFACTS.add(art);
        } else {
          delete art.allowStatusDowngrade;
          UI_ALLOW_DOWNGRADE_ARTIFACTS.delete(art);
        }
      }
      turn._draftPreview = null;
    });

    row.append(cb, actBadge, typeSel, titleInp, stSel);
    const entryWrap = mk('div', null, 'st-draft-item-entry');
    entryWrap.setAttribute('data-testid', 'dialogue-draft-item-entry');
    entryWrap.append(row);
    if (rowUnsupported) entryWrap.append(mk('div', t('dialogue.draft_unsupported_type_row_hint'), 'st-muted-xs'));
    if ((actionKey === 'update' || actionKey === 'deprecate') && art.targetRef && art.targetRef !== displayTitle) {
      const targetNote = art.changeSummary && art.changeSummary !== displayTitle
        ? t('dialogue.art_targetref_art_changesummary', { target_ref: art.targetRef, change_summary: art.changeSummary })
        : t('dialogue.art_targetref', { target_ref: art.targetRef });
      entryWrap.append(mk('div', targetNote, 'st-muted-xs st-tabular'));
    }
    listWrap.append(entryWrap);
  });
  card.append(listWrap);

  const selectedArtifacts = () => draft.artifacts.filter((_, i) => Boolean(turn._draftSelected[i]));

  const sessionIdForApi = dlg.activeSessionId || turn.serverSessionId || undefined;
  const turnIdForApi = turn.id || undefined;
  const actRow = mk('div', null, 'st-graph-controls');
  if (!appliedRes) {
    const chosenNow = selectedArtifacts();
    const chosenHasUnsupported = collectUnsupportedCreateTypes(chosenNow, supportedCreatables).length > 0;
    const hasMutateAction = chosenNow.some(a => a.action === 'update' || a.action === 'deprecate');
    const prevBtn = testBtn(
      turn._draftPreviewBusy ? t('dialogue.text_ui_1769') : t('dialogue.change_diff'),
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
            draft: { artifacts: chosen.map(serializeDraftArtifactForApi) },
            ...(sessionIdForApi ? { sessionId: sessionIdForApi } : {}),
            ...(turnIdForApi ? { turnId: turnIdForApi } : {}),
          });
          turn._draftPreview = previewRes;
          if (previewRes?.previewToken) {
            turn._draftPreviewToken = previewRes.previewToken;
          }
          previewLoaded = Boolean(previewRes?.files?.length > 0);
        } catch (err) {
          turn._draftError = resolveServerMessage(err, 'dialogue.failed');
        } finally {
          turn._draftPreviewBusy = false;
          rerenderDialogue();
          if (previewLoaded) {
            const prevDetEl = lastPreviewDetByTurn.get(turn);
            prevDetEl?.scrollIntoView?.({ block: 'nearest' });
          }
        }
      },
      chosenNow.length === 0 || chosenHasUnsupported || Boolean(turn._draftPreviewBusy),
    );

    const applyBtn = testBtn(
      turn._draftApplying
        ? (hasMutateAction ? t('dialogue.apply') : t('dialogue.save_ui_0349'))
        : (hasMutateAction ? t('dialogue.confirm_apply_proposal_change') : t('dialogue.confirm_save_sync_update')),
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
            draft: { artifacts: chosen.map(serializeDraftArtifactForApi) },
            ...(previewToken ? { previewToken } : {}),
            ...(sessionIdForApi ? { sessionId: sessionIdForApi } : {}),
            ...(turnIdForApi ? { turnId: turnIdForApi } : {}),
            ...(Array.isArray(turn.backfillModuleIds) && turn.backfillModuleIds.length > 0
              ? { backfillModuleIds: turn.backfillModuleIds }
              : {}),
          });
          if (res?.code === 'READONLY_HANDOFF_REQUIRED') {
            turn._draftError = resolveServerMessage(res, 'dialogue.readonly_none');
            onToast?.(turn._draftError, { tone: 'amber' });
          } else {
            turn._draftAppliedResult = res;
            if (state) {
              const rqState = ensureCleanShellState(state).requirements;
              if (rqState?.dataByRepo) delete rqState.dataByRepo[curRepoId];
              if (rqState?.loadingByRepo) delete rqState.loadingByRepo[curRepoId];
              state.wbCodeBackfill = null;
              state.wbSlicesBoard = null;
              if (state.docCache && typeof state.docCache.clear === 'function') state.docCache.clear();
            }
            const resMutated = (res.updated || []).length + (res.deprecated || []).length;
            const resTotal = (res.created || []).length + resMutated;
            onToast?.(
              resMutated > 0
                ? t('dialogue.apply_restotal_item_proposal_change_auto_sync', { res_total: resTotal })
                : t('dialogue.confirmed_write_res_created_length_artifact_auto', { res: (res.created || []).length }),
              { tone: 'emerald' },
            );
            await opts.onRefreshRepo?.();
            opts.onRequirementsChanged?.();
          }
        } catch (err) {
          turn._draftError = resolveServerMessage(err, 'dialogue.apply_proposal_change_failed');
          onToast?.(turn._draftError, { tone: 'warn' });
        } finally {
          turn._draftApplying = false;
          rerenderDialogue();
        }
      },
      !writable || chosenNow.length === 0 || chosenHasUnsupported || Boolean(turn._draftApplying),
    );
    const undoHint = mk('span', t('dialogue.save_undo'), 'st-muted-xs');
    actRow.append(prevBtn, applyBtn, undoHint);
  } else {
    const detApplied = mk('details', null, 'st-page-diagnostics-fold');
    detApplied.setAttribute('data-preserve-key', `dlg-draft-done-${turn.id}`);
    const appliedItems = [
      ...appliedCreated.map(c => ({ ...c, _tag: t('dialogue.create_ui_1741') })),
      ...appliedUpdated.map(c => ({ ...c, _tag: t('dialogue.revision_ui_1743') })),
      ...appliedDeprecated.map(c => ({ ...c, _tag: t('dialogue.text_ui_1745') })),
    ];
    detApplied.append(
      mk(
        'summary',
        appliedHasMutate
          ? t('dialogue.apply_applieditems_length_item_proposal_change_check_path', { length: appliedItems.length })
          : t('dialogue.write_appliedcreated_length_file_check_path', { length: appliedCreated.length }),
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
        turn._draftUndoing ? t('dialogue.undo') : t('dialogue.undo_apply'),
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
              turn._draftError = t('dialogue.none_undo_apply_repo_file_action_change_check');
              onToast?.(turn._draftError, { tone: 'warn' });
            } else {
              turn._draftAppliedResult = null;
              turn._draftPreview = null;
              turn._draftError = null;
              if (state) {
                delete ensureCleanShellState(state).requirements.dataByRepo[curRepoId];
                state.wbCodeBackfill = null;
              }
              onToast?.(t('dialogue.undo_proposal_apply_restore_repo_file'), { tone: 'emerald' });
              await opts.onRefreshRepo?.();
              opts.onRequirementsChanged?.();
            }
          } catch (err) {
            const { status, code } = extractErrorCodeAndStatus(err);
            if (status === 409 || code === 'ROLLBACK_SUPERSEDED') {
              turn._draftError = t('dialogue.none_undo_apply_repo_file_action_change_check');
            } else {
              turn._draftError = resolveServerMessage(err, 'dialogue.undo_apply_failed');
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
      actRow.append(testBtn(t('dialogue.go_requirement_list'), 'dialogue-draft-goto-req-btn', 'st-btn st-btn-xs', () => {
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
    if (createdCnt > 0 || (updatedCnt === 0 && deprecatedCnt === 0)) summaryParts.push(t('dialogue.createdcnt', { created_cnt: createdCnt }));
    if (updatedCnt > 0) summaryParts.push(t('dialogue.revision_updatedcnt', { updated_cnt: updatedCnt }));
    if (deprecatedCnt > 0) summaryParts.push(t('dialogue.deprecatedcnt', { deprecated_cnt: deprecatedCnt }));
    if (linksCnt > 0 || (updatedCnt === 0 && deprecatedCnt === 0)) summaryParts.push(t('dialogue.sync_update_proposal_linkscnt', { links_cnt: linksCnt }));
    prevDet.append(mk('summary', t('dialogue.summaryparts_join', { join: summaryParts.join('，') })));
    const prevBody = mk('div', null, 'st-page-diagnostics-body');
    const shownDangling = new Set();
    for (const f of prev.files) {
      const fMeta = DRAFT_ACTION_META[f?.action];
      const actTag = fMeta ? fMeta.tag : t('dialogue.update');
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
      } else if (f?.summary || f?.contentPreview || f?.bodyPreview) {
        const sumText = String(f.summary || f.contentPreview || f.bodyPreview).trim().slice(0, 260);
        const sumEl = mk('div', sumText, 'st-muted-xs st-draft-summary-preview');
        sumEl.setAttribute('data-testid', 'dialogue-draft-summary-preview');
        prevBody.append(sumEl);
      }

      if (Array.isArray(f?.danglingDownstream) && f.danglingDownstream.length > 0) {
        const names = f.danglingDownstream.map(formatDownstreamItemName).filter(Boolean);
        for (const n of names) shownDangling.add(n);
        if (names.length > 0) {
          const warnEl = mk(
            'div',
            t('dialogue.draft_card_deprecate_ref_warning', { target: fTitle || f?.id || f?.path || t('dialogue.draft_card_item_fallback'), names: formatList(names) }),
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
          t('dialogue.downstream_item_extranames_join', { join: formatList(extraNames) }),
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
