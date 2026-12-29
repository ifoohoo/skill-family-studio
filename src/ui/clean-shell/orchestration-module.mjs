// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-027
// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// @design design-studio-ui-architecture

import { t } from '../../i18n.mjs';
import { compareDeterministicListItems, evaluateSpecSubtaskConflict, isCompletedStatus } from '../../human-semantic-summary/completion-status.mjs';
import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import { renderRealOrchestrationSubTab } from '../overview-ui.mjs';
import { partitionOrchestrationSessions } from '../overview/orchestration-session-scope.mjs';
import { formatSignedOffArtifactPrefillBlock } from './orchestration-prefill-context.mjs';
import { normalizeRequirementsPayload } from './requirements-mod-shared.mjs';
import {
  applyReadOnlyLockToButton,
  areModuleExitAssertionsAllPassed,
  computeActiveReviewGateState,
  createDom,
  hasValidSelectedRepo,
  renderCanonicalPageSummaryStrip,
  renderEmptyNoRepoPlaceholder,
  renderReviewGateBlockerBanner,
} from './shared-dom.mjs';
import { ensureCleanShellState } from './state-and-tree.mjs';
import { appendStage3RefreshVersionLockButton } from './orchestration-lock-btn.mjs'; import { buildStage3PendingDiffWorkbench } from './stage3-diff-workbench.mjs';

function buildDeriveTasksPrompt(curRepoName, selectedReqs = []) {
  if (!Array.isArray(selectedReqs) || selectedReqs.length === 0) {
    return t('orchestration.current_project_curreponame_requirement_list_execute_develop_verify_task_column_file_acceptance_criteria', { cur_repo_name: curRepoName });
  }
  const lines = selectedReqs.map(it => {
    const id = String(it.id || '').trim();
    const title = String(it.title || '').trim();
    const status = String(it.status || 'planned').trim();
    const summary = String(it.expectedOutcome || it.summary || '').trim().slice(0, 140);
    return `- [${id}]（${status}）${title}${summary ? `：${summary}` : ''}`;
  });
  return [
    t('orchestration.current_project_curreponame_selected_requirement_execute_develop_verify_task_column_file_pre_dependency_acceptance_criteria', { cur_repo_name: curRepoName }),
    ...lines,
  ].join('\n');
}

function renderRequirementTaskPickerCard(doc, {
  mk,
  testBtn,
  cleanState,
  orchState,
  curRepoId,
  curRepoName,
  writable,
  onOpenTab,
  onToast,
  onOpenAnchorSession,
  remountOrchestrationIfActive,
}) {
  const rq = cleanState.requirements;
  const payload = rq.dataByRepo?.[curRepoId] || null;
  const allItems = Array.isArray(payload?.requirements)
    ? payload.requirements
    : (Array.isArray(payload?.items) ? payload.items : []);
  const activeItems = allItems.filter(it => String(it?.disposition || '') !== 'dropped');
  const displayItems = activeItems.length > 0 ? activeItems : allItems;
  const loading = Boolean(rq.loadingByRepo?.[curRepoId]);

  if (!orchState.deriveSelectedIdsByRepo || typeof orchState.deriveSelectedIdsByRepo !== 'object') {
    orchState.deriveSelectedIdsByRepo = {};
  }
  if (!Array.isArray(orchState.deriveSelectedIdsByRepo[curRepoId]) && displayItems.length > 0) {
    const actionable = displayItems.filter(it => (
      !isCompletedStatus(it?.status)
      && it?.satisfaction !== 'verified_satisfied'
      && it?.computedSatisfaction !== 'verified_satisfied'
    ));
    const pool = actionable.length > 0
      ? actionable
      : displayItems.filter(it => ['active', 'planned', 'draft'].includes(String(it?.status || '')));
    const picked = (pool.length > 0 ? pool : displayItems).slice(-5);
    orchState.deriveSelectedIdsByRepo[curRepoId] = picked.map(it => it.id);
  }
  const selectedIdSet = new Set(Array.isArray(orchState.deriveSelectedIdsByRepo[curRepoId]) ? orchState.deriveSelectedIdsByRepo[curRepoId] : []);
  const selectedReqs = displayItems.filter(it => selectedIdSet.has(it.id));

  const card = mk('div', null, 'st-card st-wb-section-stack');
  card.setAttribute('data-testid', 'orch-derive-from-req-panel');

  const hdr = mk('div', null, 'st-graph-controls');
  hdr.append(mk('strong', t('orchestration.requirement_develop_task_curreponame', { cur_repo_name: curRepoName })));
  hdr.append(testBtn(t('orchestration.collapse'), 'orch-derive-close-btn', 'st-btn st-btn-xs', () => {
    orchState.derivePickerOpen = false;
    remountOrchestrationIfActive();
  }));
  card.append(hdr);

  if (loading) {
    card.append(mk('div', t('orchestration.in_progress_read_current_repo_requirement_list'), 'st-muted-xs'));
    return card;
  }

  if (displayItems.length === 0) {
    card.append(mk('div', t('orchestration.current_repo_curreponame_none_optional_requirement_item_go_dialogue_generate_task_create_requirement', { cur_repo_name: curRepoName }), 'st-muted-xs'));
    const fallbackRow = mk('div', null, 'st-graph-controls');
    fallbackRow.append(
      testBtn(t('orchestration.default_dialogue'), 'orch-derive-fallback-dialogue-btn', 'st-btn st-btn-xs st-btn-emerald', () => {
        cleanState.dialogue.composerText = buildDeriveTasksPrompt(curRepoName, []);
        orchState.derivePickerOpen = false;
        onOpenTab?.('dialogue');
        onToast?.(t('orchestration.dialogue_input_task_send_generate_develop_task'), { tone: 'indigo' });
      }),
      testBtn(t('orchestration.go_requirement_list_create_requirement'), 'orch-derive-goto-reqs-btn', 'st-btn st-btn-xs', () => {
        cleanState.requirements.subView = 'ledger';
        cleanState.requirements.createFormOpen = true;
        orchState.derivePickerOpen = false;
        onOpenTab?.('requirements');
      }),
    );
    card.append(fallbackRow);
    return card;
  }

  const bulkRow = mk('div', null, 'st-graph-controls');
  bulkRow.append(
    mk('span', t('orchestration.selected_selectedreqs_length_displayitems_length_items_requirement', { length: selectedReqs.length, length_2: displayItems.length }), 'st-muted-xs st-tabular'),
    testBtn(t('orchestration.text_ui_2226'), 'orch-derive-select-all-btn', 'st-btn st-btn-xs', () => {
      orchState.deriveSelectedIdsByRepo[curRepoId] = displayItems.map(it => it.id);
      remountOrchestrationIfActive();
    }),
    testBtn(t('orchestration.clear'), 'orch-derive-clear-all-btn', 'st-btn st-btn-xs', () => {
      orchState.deriveSelectedIdsByRepo[curRepoId] = [];
      remountOrchestrationIfActive();
    }),
  );
  card.append(bulkRow);

  const listWrap = mk('div', null, 'st-wb-section-stack');
  for (const item of displayItems) {
    const row = mk('label', null, 'st-graph-controls');
    row.setAttribute('data-testid', `orch-derive-req-item-${item.id}`);
    const cb = doc.createElement('input');
    cb.type = 'checkbox';
    cb.checked = selectedIdSet.has(item.id);
    cb.setAttribute('data-testid', `orch-derive-req-check-${item.id}`);
    cb.addEventListener('change', () => {
      const next = new Set(Array.isArray(orchState.deriveSelectedIdsByRepo[curRepoId]) ? orchState.deriveSelectedIdsByRepo[curRepoId] : []);
      if (cb.checked) next.add(item.id);
      else next.delete(item.id);
      orchState.deriveSelectedIdsByRepo[curRepoId] = [...next];
      remountOrchestrationIfActive();
    });
    row.append(
      cb,
      mk('span', item.id, 'st-tabular'),
      mk('span', String(item.title || ''), 'st-strong-sm'),
      mk('span', `${item.status || 'planned'} / ${item.disposition || 'pending'}`, 'st-muted-xs'),
    );
    listWrap.append(row);
  }
  card.append(listWrap);

  const actRow = mk('div', null, 'st-graph-controls');
  const submitDialogueBtn = testBtn(t('orchestration.requirement_dialogue_task'), 'orch-derive-submit-dialogue-btn', 'st-btn st-btn-xs st-btn-emerald', () => {
    const picked = selectedReqs.length > 0 ? selectedReqs : [displayItems[0]];
    cleanState.dialogue.composerText = buildDeriveTasksPrompt(curRepoName, picked);
    orchState.derivePickerOpen = false;
    onOpenTab?.('dialogue');
    onToast?.(t('orchestration.picked_length_items_requirement_dialogue_input_send_develop_task', { length: picked.length }), { tone: 'indigo' });
  });
  actRow.append(submitDialogueBtn);

  if (writable && typeof onOpenAnchorSession === 'function') {
    const implBtn = testBtn(t('orchestration.start_implementation_session'), 'orch-launch-impl-session-btn', 'st-btn st-btn-xs', () => {
      const picked = selectedReqs.length > 0 ? selectedReqs : [displayItems[0]];
      const lead = picked[0];
      orchState.derivePickerOpen = false;
      void onOpenAnchorSession({
        anchor: lead
          ? {
              kind: 'requirement',
              uid: lead.uid || `requirement:${lead.id}`,
              code: lead.id,
              path: lead.sourcePath || '',
              title: lead.title || lead.id,
            }
          : { kind: 'stage', uid: 'stage:orchestration', title: t('orchestration.develop_task') },
        dispatchTier: 'exec',
        toolProfile: 'code_and_test',
        role: 'build',
        title: lead ? t('orchestration.implementation_requirement_lead_title_lead_id', { title: lead.title || lead.id }) : t('orchestration.develop_implementation_curreponame', { cur_repo_name: curRepoName }),
        repoId: curRepoId,
        prompt: t('orchestration.buildderivetasksprompt_curreponame_picked_n_requirement_code_tests_done_run_verify_txn_confirm_review_diff', { build_derive_tasks_prompt: buildDeriveTasksPrompt(curRepoName, picked) }),
        autoSend: false,
      });
    });
    implBtn.setAttribute('data-dispatch', 'exec');
    actRow.append(implBtn);
  }

  if (selectedReqs.length === 1 && typeof onOpenAnchorSession === 'function') {
    const onlyReq = selectedReqs[0];
    actRow.append(testBtn(t('orchestration.onlyreq_id_items_session', { id: onlyReq.id }), 'orch-derive-anchor-session-btn', 'st-btn st-btn-xs', () => {
      orchState.derivePickerOpen = false;
      void onOpenAnchorSession({
        anchor: {
          kind: 'requirement',
          uid: onlyReq.uid || `requirement:${onlyReq.id}`,
          code: onlyReq.id,
          path: onlyReq.sourcePath || '',
          title: onlyReq.title || onlyReq.id,
        },
        dispatchTier: 'think',
        role: 'clarify',
        title: t('orchestration.task_onlyreq_id_onlyreq_title', { id: onlyReq.id, title: onlyReq.title || '' }).trim(),
        repoId: curRepoId,
        prompt: buildDeriveTasksPrompt(curRepoName, [onlyReq]),
        autoSend: false,
      });
    }));
  }

  actRow.append(testBtn(writable ? t('orchestration.go_downstream_artifact') : t('orchestration.go_view_requirement_list'), 'orch-derive-goto-downstream-btn', 'st-btn st-btn-xs', () => {
    const picked = selectedReqs[0] || displayItems[0];
    cleanState.requirements.subView = 'ledger';
    if (picked?.id) {
      cleanState.requirements.highlightedReqId = picked.id;
      cleanState.requirements.expandedDetailId = picked.id;
      cleanState.requirements.decomposeOpenReqId = picked.id;
    }
    orchState.derivePickerOpen = false;
    onOpenTab?.('requirements');
  }));
  card.append(actRow);

  return card;
}

function resolveDevLaunchTarget(snap, cleanState, curRepoId) {
  const nodes = Array.isArray(snap?.nodes) ? snap.nodes : [];
  const excludedSpecStatuses = new Set(['draft', 'planned', 'deprecated', 'abandoned', 'rework']);
  const specNodes = nodes.filter(n => n && n.type === 'spec' && !n.isMachineContract
    && !excludedSpecStatuses.has(String(n.status || '').toLowerCase()));
  const approvedStatuses = new Set(['approved']);
  const specNode = specNodes.find(n => approvedStatuses.has(String(n.status || '').toLowerCase()) || isCompletedStatus(n.status)) || specNodes[0] || null;
  if (specNode) {
    const code = String(specNode.code || specNode.id || '').trim();
    const rawUid = String(specNode.uid || '').trim();
    const uid = rawUid.startsWith('spec:') ? rawUid : `spec:${code || rawUid}`;
    return {
      kind: 'spec',
      uid,
      code,
      path: String(specNode.path || ''),
      title: String(specNode.title || code || uid),
    };
  }
  const payload = cleanState?.requirements?.dataByRepo?.[curRepoId] || null;
  const items = Array.isArray(payload?.requirements) ? payload.requirements : [];
  const activeReq = items.find(it => it && !['abandoned', 'merged'].includes(String(it.disposition || '').toLowerCase())
    && !isCompletedStatus(it.status)) || items.find(it => it && String(it.disposition || 'retained') === 'retained') || items[0] || null;
  if (activeReq) {
    const code = String(activeReq.id || activeReq.reqId || '').trim();
    const uid = String(activeReq.uid || `requirement:${code}`);
    return { kind: 'requirement', uid, code, path: String(activeReq.path || activeReq.sourcePath || ''), title: String(activeReq.title || code || uid) };
  }
  const reqNode = nodes.find(n => n && n.type === 'requirement' && !['deprecated', 'abandoned'].includes(String(n.status || '').toLowerCase()) && !isCompletedStatus(n.status)) || null;
  if (reqNode) {
    const code = String(reqNode.code || reqNode.id || '').trim();
    const uid = String(reqNode.uid || `requirement:${code}`);
    return { kind: 'requirement', uid, code, path: String(reqNode.path || ''), title: String(reqNode.title || code || uid) };
  }
  return null;
}

function isCompletedCachedSession(sess) {
  if (!sess || typeof sess !== 'object') return false;
  const st = String(sess.status || sess.runStatus || '').toLowerCase();
  if (['running', 'queued', 'pending', 'pending_confirm', 'waiting_confirm', 'failed', 'error'].includes(st)) return false;
  const turns = Array.isArray(sess.turns) ? sess.turns : [];
  if (turns.some(t => t && (t.isStreaming || t.status === 'running' || t.stopReason === 'running'))) return false;
  if (st === 'completed' || st === 'done' || st === 'succeeded') return true;
  if (sess.hasCompletedAssistantTurn === true) return true;
  if (turns.some(t => t && t.role === 'assistant' && !t.isStreaming)) return true;
  return Array.isArray(sess.messages) && sess.messages.some(m => m && m.role === 'assistant' && !m.isStreaming);
}

function resolveSpecSwitcherTargets({ snap, orchData, state, curRepoId }) {
  const approvedStatuses = new Set(['approved']);
  const excludedStatuses = new Set(['draft', 'planned', 'deprecated', 'abandoned', 'rework']);
  const byUid = new Map();
  const taskStatusesBySpec = new Map();
  const addSpec = (raw) => {
    if (!raw) return;
    const code = String(raw.code || raw.specId || raw.id || '').trim();
    const uidRaw = String(raw.uid || '').trim();
    const uid = uidRaw.startsWith('spec:') ? uidRaw : `spec:${code || uidRaw}`;
    if (!uid || uid === 'spec:') return;
    const status = String(raw.status || raw.specStatus || '').trim().toLowerCase();
    if (excludedStatuses.has(status)) return;
    const title = String(raw.title || raw.specTitle || code || uid).trim();
    const relPath = String(raw.path || raw.specPath || '').replace(/\\/g, '/');
    const prev = byUid.get(uid);
    if (!prev) {
      byUid.set(uid, {
        kind: 'spec',
        uid,
        code,
        path: relPath,
        title,
        status,
        version: String(raw.version || raw.specVersion || ''),
        updatedAt: raw.updatedAt || raw.recordedAt || '',
        taskIds: [],
        explicitApproved: approvedStatuses.has(status) || isCompletedStatus(status),
      });
    } else {
      if (!prev.title && title) prev.title = title;
      if (!prev.path && relPath) prev.path = relPath;
      if (approvedStatuses.has(status) || isCompletedStatus(status)) prev.explicitApproved = true;
      if (!prev.code && code) prev.code = code;
    }
  };
  const nodes = Array.isArray(snap?.nodes) ? snap.nodes : [];
  for (const n of nodes) {
    if (!n || n.type !== 'spec' || n.isMachineContract) continue;
    addSpec({ uid: n.uid, code: n.code || n.id, title: n.title, status: n.status, path: n.path });
  }
  const milestones = Array.isArray(orchData?.milestones) ? orchData.milestones : [];
  const tasks = Array.isArray(orchData?.tasks) ? orchData.tasks : [];
  for (const ms of milestones) {
    if (!ms || !ms.specUid) continue;
    addSpec({ uid: ms.specUid, code: ms.specId, title: ms.specTitle || ms.title, status: ms.specStatus, path: ms.specPath });
  }
  for (const task of tasks) {
    if (!task || !task.specUid) continue;
    addSpec({ uid: task.specUid, code: task.specId, title: task.specTitle || task.title, status: task.specStatus, path: task.specPath });
    const rec = byUid.get(task.specUid);
    if (rec && task.taskId && !rec.taskIds.includes(task.taskId)) rec.taskIds.push(task.taskId);
    if (task.specUid) {
      if (!taskStatusesBySpec.has(task.specUid)) taskStatusesBySpec.set(task.specUid, []);
      taskStatusesBySpec.get(task.specUid).push(task.status);
    }
  }
  const reviewItems = Array.isArray(snap?.reviewItems) ? snap.reviewItems : [];
  const decisions = state?.decisions && typeof state.decisions === 'object' ? state.decisions : {};
  const annotations = Array.isArray(state?.annotations) ? state.annotations : [];
  const prefix = curRepoId ? `repo:${curRepoId}:` : '';
  const out = [];
  for (const spec of byUid.values()) {
    const baseName = spec.path ? spec.path.split('/').pop() : '';
    const item = reviewItems.find(it => {
      if (!it || it.isMachineContract || it.reviewScope === 'reference' || it.isTestSpec) return false;
      const p = String(it.path || it.relPath || '').replace(/\\/g, '/');
      const t = String(it.target || it.uid || '').trim();
      return (spec.path && p === spec.path) || (baseName && p.endsWith(`/${baseName}`))
        || t === spec.uid || t === spec.code || (spec.code && String(it.id || '') === spec.code);
    });
    let approved = false;
    if (item) {
      const rawTarget = String(item.target || item.uid || '').trim();
      const dec = decisions[prefix && rawTarget && !rawTarget.startsWith('repo:') ? `${prefix}${rawTarget}` : rawTarget]
        || decisions[rawTarget]
        || decisions[spec.uid]
        || (prefix ? decisions[`${prefix}${spec.uid}`] : null)
        || null;
      approved = String(dec?.status || '').trim().toLowerCase() === 'approved';
    } else {
      const directDec = decisions[spec.uid] || (prefix ? decisions[`${prefix}${spec.uid}`] : null) || null;
      approved = String(directDec?.status || '').trim().toLowerCase() === 'approved' || spec.explicitApproved === true;
    }
    if (approved && annotations.some(a => a && !a.resolved && String(a.target || '') === String(item?.target || spec.uid))) {
      approved = false;
    }
    const statusConflict = evaluateSpecSubtaskConflict(spec.status, taskStatusesBySpec.get(spec.uid) || []).hasConflict;
    out.push({
      kind: 'spec',
      uid: spec.uid,
      code: spec.code || spec.uid.replace(/^spec:/, ''),
      path: spec.path,
      title: spec.title,
      status: spec.status,
      version: spec.version,
      updatedAt: spec.updatedAt,
      statusConflict,
      blocked: !approved,
      taskIds: spec.taskIds,
    });
  }
  out.sort((a, b) => compareDeterministicListItems(a, b, {
    getId: item => item.uid,
    getStatus: item => item.status,
    isConflict: item => item.statusConflict,
  }));
  return out;
}

function launchTargetSession({ target, curRepoId, snap, state, cleanState, onOpenAnchorSession, onToast, writable, remount }) {
  if (!writable || typeof onOpenAnchorSession !== 'function') {
    if (!writable) onToast?.(t('requirements.current_places_readonly_mode_readonly_session'), { tone: 'warn' });
    return;
  }
  const activeGate = computeActiveReviewGateState(state, snap || state?.snap || null, curRepoId);
  if (target.blocked || activeGate.blocked) {
    onToast?.(t('orchestration.spec_launch_blocked'), { tone: 'warn' });
    return;
  }
  const basePrompt = (target.kind === 'spec'
    ? t('orchestration.launch_dev_spec_prompt', { title: target.title, code: target.code })
    : t('orchestration.launch_dev_requirement_prompt', { title: target.title, code: target.code })) + (target.path ? t('orchestration.dev_session_prompt_path', { path: target.path }) : '');
  const readonlyArtifactsBlock = formatSignedOffArtifactPrefillBlock({ target, snap: snap || state?.snap || null, state, curRepoId });
  const prompt = readonlyArtifactsBlock ? `${basePrompt}\n${readonlyArtifactsBlock}` : basePrompt;
  const anchor = {
    kind: target.kind === 'requirement' ? 'requirement' : 'artifact',
    uid: target.uid,
    code: target.code,
    path: target.path,
    title: target.title,
  };
  const launchSpec = {
    anchor,
    anchorUid: target.uid,
    dispatchTier: 'exec',
    toolProfile: 'code_and_test',
    role: 'build',
    title: target.kind === 'spec'
      ? t('requirements.develop_execute_itemhumantitle', { item_human_title: target.title })
      : t('requirements.develop_execute_reqhumantitle', { req_human_title: target.title }),
    repoId: curRepoId,
    prompt,
    autoSend: false,
  };
  const cachedSessions = Array.isArray(state?.studioSessionsByRepo?.[curRepoId]) ? state.studioSessionsByRepo[curRepoId] : [];
  const completedHistory = cachedSessions.filter(s => s && String(s.anchor?.uid || '') === target.uid && isCompletedCachedSession(s));
  if (completedHistory.length > 0) {
    cleanState.dialogue.anchorWaveChoice = {
      repoId: curRepoId,
      anchorUid: target.uid,
      anchor,
      sessions: completedHistory,
      selectedSessionId: completedHistory[0]?.sessionId || null,
      spec: launchSpec,
    };
    remount?.();
    return;
  }
  void onOpenAnchorSession(launchSpec);
}

function renderDevLaunchEntryCard(doc, { mk, testBtn, badge, target, specTargets = [], selectedSpecUid = null, curRepoId, snap, writable, onOpenAnchorSession, onToast, state, cleanState, remount, orchState }) {
  if (!target) return null;
  const card = mk('section', null, 'st-card st-wb-panel-card st-dev-launch-entry-card');
  card.setAttribute('data-testid', 'orch-dev-launch-entry-card');
  const targetTypeLabel = target.kind === 'spec' ? t('common.spec_ui_2710') : t('requirements.requirement');
  const head = mk('div', null, 'st-focus-card-head');
  head.append(
    mk('strong', t('orchestration.launch_dev_session_title'), 'st-primary-title'),
    mk('span', targetTypeLabel, 'st-badge st-badge-indigo'),
  );
  card.append(head);
  card.append(mk('div', target.title, 'st-strong-sm'));
  if (Array.isArray(specTargets) && specTargets.length > 0) {
    const switcher = mk('div', null, 'st-wb-subcard st-focus-stack');
    switcher.setAttribute('data-testid', 'orch-spec-switcher');
    switcher.append(mk('div', t('orchestration.spec_switcher_title'), 'sidebar-section-lbl'));
    for (const spec of specTargets) {
      const specKey = spec.code || String(spec.uid || '').replace(/^spec:/, '') || 'spec';
      const row = mk('div', null, 'st-focus-title-row st-orch-spec-row');
      row.setAttribute('data-testid', `orch-spec-option-${specKey}`);
      row.setAttribute('data-spec-uid', spec.uid);
      row.setAttribute('data-spec-blocked', spec.blocked ? '1' : '0');
      row.setAttribute('data-status-conflict', spec.statusConflict ? '1' : '0');
      const isSelected = selectedSpecUid ? selectedSpecUid === spec.uid : (spec.uid === target.uid);
      row.append(mk('strong', spec.title || spec.code || spec.uid, 'st-strong-sm'), badge(spec.blocked ? t('orchestration.spec_review_blocked') : t('orchestration.spec_approved'), spec.blocked ? 'amber' : 'emerald', { withDot: true }));
      if (spec.statusConflict) row.append(badge(t('orchestration.status_conflict'), 'rose', { withDot: true }));
      if (spec.blocked) {
        row.append(mk('span', t('orchestration.spec_launch_blocked'), 'st-muted-xs'), testBtn(t('orchestration.spec_select'), `orch-spec-select-${specKey}`, 'st-btn st-btn-xs', () => {}, true));
      } else {
        row.append(testBtn(isSelected ? t('orchestration.spec_selected') : t('orchestration.spec_select'), `orch-spec-select-${specKey}`, `st-btn st-btn-xs${isSelected ? ' is-active' : ''}`, () => {
          if (orchState) { (orchState.selectedSpecUidByRepo ||= {})[curRepoId] = spec.uid; }
          remount?.();
        }));
        const specLaunchBtn = testBtn(t('orchestration.spec_launch_session'), `orch-spec-launch-${specKey}`, 'st-btn st-btn-xs', () => launchTargetSession({ target: spec, curRepoId, snap, state, cleanState, onOpenAnchorSession, onToast, writable, remount }), !writable);
        if (!writable) applyReadOnlyLockToButton(specLaunchBtn, t('orchestration.readonly_locked_action_tip'));
        row.append(specLaunchBtn);
      }
      switcher.append(row);
    }
    card.append(switcher);
  }
  const pathLine = target.path ? t('orchestration.dev_session_prompt_path', { path: target.path }) : '';
  card.append(mk('div', t('orchestration.launch_dev_session_hint', { target_type: targetTypeLabel, target_title: target.title }), 'st-muted-xs'));
  if (target.blocked) {
    card.append(mk('div', t('orchestration.spec_launch_blocked'), 'st-notice-banner is-warn'));
    return card;
  }
  const btn = testBtn(t('orchestration.launch_dev_session'), 'orch-launch-dev-session-btn', 'st-btn st-btn-primary st-btn-sm', () => {
    if (!writable || typeof onOpenAnchorSession !== 'function') {
      if (!writable) onToast?.(t('requirements.current_places_readonly_mode_readonly_session'), { tone: 'warn' });
      return;
    }
    launchTargetSession({ target, curRepoId, snap, state, cleanState, onOpenAnchorSession, onToast, writable, remount });
  }, !writable);
  btn.setAttribute('data-dispatch', 'exec');
  if (!writable) {
    applyReadOnlyLockToButton(btn, t('orchestration.readonly_locked_action_tip'));
    const roHint = mk('div', t('orchestration.readonly_locked_dev_hint'), 'st-muted-xs');
    roHint.setAttribute('data-testid', 'orch-dev-launch-readonly-hint');
    card.append(btn, roHint);
  } else card.append(btn);
  return card;
}

function renderAnchorWaveChoicePanel(doc, { mk, testBtn, choice, curRepoId, cleanState, onOpenAnchorSession, remount }) {
  if (!choice || (choice.repoId && choice.repoId !== curRepoId)) return null;
  const panel = mk('div', null, 'st-notice-banner is-info st-focus-stack st-anchor-wave-choice-panel');
  panel.setAttribute('data-testid', 'anchor-wave-choice-panel');
  panel.append(
    mk('strong', t('orchestration.anchor_wave_choice_title'), 'st-primary-title'),
    mk('div', t('orchestration.anchor_wave_choice_hint'), 'st-muted-xs'),
  );
  const row = mk('div', null, 'st-graph-controls');
  const clearAndRun = nextSpec => {
    if (cleanState?.dialogue) cleanState.dialogue.anchorWaveChoice = null;
    remount?.();
    void onOpenAnchorSession?.(nextSpec);
  };
  const existingSid = choice.selectedSessionId || choice.sessions?.[0]?.sessionId || null;
  const baseSpec = {
    ...(choice.spec || {}),
    repoId: curRepoId,
    anchor: choice.anchor || choice.spec?.anchor || { kind: 'artifact', uid: choice.anchorUid },
    anchorUid: choice.anchorUid,
    dispatchTier: 'exec',
    toolProfile: 'code_and_test',
    autoSend: false,
  };
  row.append(
    testBtn(t('orchestration.continue_existing_session'), 'anchor-wave-continue-btn', 'st-btn st-btn-xs st-btn-emerald', () => {
      clearAndRun({ ...baseSpec, forceNew: false, skipAnchorChoice: true, resumeSessionId: existingSid });
    }),
    testBtn(t('orchestration.new_wave_dev_session'), 'anchor-wave-new-wave-btn', 'st-btn st-btn-xs', () => {
      clearAndRun({ ...baseSpec, forceNew: true, skipAnchorChoice: true, resumeSessionId: null });
    }),
    testBtn(t('orchestration.cancel_wave_choice'), 'anchor-wave-cancel-btn', 'st-btn st-btn-xs', () => {
      if (cleanState?.dialogue) cleanState.dialogue.anchorWaveChoice = null;
      remount?.();
    }),
  );
  panel.append(row);
  return panel;
}

export function mountCleanOrchestrationModule(host, opts = {}) {
  const {
    doc = document,
    state,
    snap = state?.snap || null,
    repo,
    repoId,
    writable = true,
    apiJson,
    onToast,
    onOpenTab,
    onOpenAnchorSession,
    onStateChange,
    onBindRealSession,
    mountExistingRuntimePanel,
  } = opts;
  const { mk, testBtn } = createDom(doc);
  if (!hasValidSelectedRepo(state, { repoId, repo, snap })) {
    preserveScrollAndFocus(host, () => {
      opts.onBeforeReplace?.();
      host.replaceChildren();
      host.append(renderEmptyNoRepoPlaceholder(doc, {
        pageId: 'orchestration',
        writable,
        isReadOnlyConsumer: Boolean(opts.isReadOnlyConsumer),
      }));
    }, { doc });
    opts.onAfterModuleRender?.();
    return;
  }
  const cleanState = ensureCleanShellState(state);
  const orchState = cleanState.orchestration;
  const curRepoId = repoId || state?.repoId || 'default';
  const resolvedRepo = repo || (Array.isArray(state?.repos) ? state.repos.find(r => r.id === curRepoId) : null) || null;
  const curRepoName = resolvedRepo?.name || snap?.repoName || curRepoId;
  const remountOrchestrationIfActive = () => {
    if ((!state?.cleanTab || state.cleanTab === 'orchestration') && (!state?.repoId || state.repoId === curRepoId)) {
      mountCleanOrchestrationModule(host, opts);
    }
  };
  const triggerLoadRepoRequirements = (force = false) => {
    const rq = cleanState.requirements;
    if (!force && (Object.hasOwn(rq.dataByRepo, curRepoId) || rq.loadingByRepo[curRepoId])) return;
    if (typeof apiJson !== 'function') return;
    rq.loadingByRepo[curRepoId] = true;
    void apiJson(`/api/studio/requirements?repo=${encodeURIComponent(curRepoId)}`)
      .then(res => {
        rq.dataByRepo[curRepoId] = normalizeRequirementsPayload(res, snap);
      })
      .catch(() => {
        rq.dataByRepo[curRepoId] = normalizeRequirementsPayload(null, snap);
      })
      .finally(() => {
        rq.loadingByRepo[curRepoId] = false;
        remountOrchestrationIfActive();
      });
  };

  preserveScrollAndFocus(host, () => {
    opts.onBeforeReplace?.();
    host.replaceChildren();
    const wrap = mk('div', null, 'st-wb-section-stack st-clean-page-stack');
    wrap.setAttribute('data-testid', 'clean-panel-orchestration');

    const orchData = state.realOrchestration || {};
    const tasksCount = Array.isArray(orchData.tasks) ? orchData.tasks.length : 0;
    const allOrchSessions = Array.isArray(orchData.sessions) ? orchData.sessions : [];
    const unboundIds = Array.isArray(orchData.unboundSessionIds)
      ? orchData.unboundSessionIds
      : (Array.isArray(orchData.unboundSessions) ? orchData.unboundSessions : []);
    const pendingConfirmItems = Array.isArray(cleanState.dialogue?.txnsByRepo?.[curRepoId]?.pendingConfirmItems)
      ? cleanState.dialogue.txnsByRepo[curRepoId].pendingConfirmItems
      : (Array.isArray(orchData.pendingConfirmItems) ? orchData.pendingConfirmItems : []);
    const { counts: sessCounts } = partitionOrchestrationSessions(allOrchSessions, {
      unboundIdsSet: new Set(unboundIds),
      pendingConfirmItems,
    });
    const sessionsCount = sessCounts.boundCount;
    const unboundCount = sessCounts.unboundCount;
    const otherOrArchivedSessionsCount = sessCounts.otherOrArchivedCount;
    const orchSessBreakdown = otherOrArchivedSessionsCount > 0
      ? t('orchestration.current_repo_unboundcount_items_repo_archived_otherorarchivedsessionscount_items_total_scan_allorchsessions_length_items_session', { unbound_count: unboundCount, other_or_archived_sessions_count: otherOrArchivedSessionsCount, length: allOrchSessions.length })
      : (unboundCount > 0 ? t('orchestration.current_repo_session_unboundcount_items', { unbound_count: unboundCount }) : '');

    // Tier 1: 统一内联副标题与标签栏操作
    const reviewGate = computeActiveReviewGateState(state, snap, curRepoId);
    wrap.append(renderCanonicalPageSummaryStrip(doc, {
      pageId: 'orchestration',
      statusTone: reviewGate.blocked ? 'amber' : (orchState.subView === 'runtime' ? 'indigo' : (tasksCount > 0 ? 'emerald' : 'zinc')),
      exitAssertionsPassed: orchState.subView !== 'runtime' && areModuleExitAssertionsAllPassed(state, snap, opts, 'orchestration', false),
      conclusionText: reviewGate.blocked
        ? t('orchestration.review_gate_blocked_summary_strip', { count: reviewGate.blockingCount || reviewGate.unresolvedAnnotations || reviewGate.activeTotal || 1 })
        : (orchState.subView === 'runtime'
          ? t('orchestration.current_in_progress_view_cross_repo_execute_raw_session_log_run_lock_debug_status_task_topology')
          : t('orchestration.taskscount_items_develop_spec_task_sessionscount_items_link_task_session_orchsessbreakdown_task_session', { tasks_count: tasksCount, sessions_count: sessionsCount, orch_sess_breakdown: orchSessBreakdown })),
      primaryAction: null,
    }));

    // Tier 2: 主工作区
    const primaryCanvas = mk('div', null, 'st-wb-section-stack st-page-primary-canvas');
    if (reviewGate.blocked) {
      const gateBanner = renderReviewGateBlockerBanner(doc, reviewGate, {
        onGoReview: () => {
          cleanState.requirements.subView = 'review';
          onOpenTab?.('requirements');
        },
      });
      if (gateBanner) {
        gateBanner.setAttribute('data-orch-review-gate-blocker', '1');
        const gateDistinction = mk('div', null, 'st-orch-gate-distinction');
        gateDistinction.setAttribute('data-testid', 'orch-review-gate-history-distinction');
        gateDistinction.append(
          mk('strong', t('orchestration.review_gate_blocked_current_round')),
          mk('span', t('orchestration.review_gate_blocked_history_hint', { count: reviewGate.blockingCount || reviewGate.unresolvedAnnotations || 0 })),
        );
        gateBanner.append(gateDistinction);
        primaryCanvas.append(gateBanner);
      }
    }

    const subNav = mk('div', null, 'st-card st-clean-subnav');
    const pills = mk('div', null, 'st-segmented-control');
    pills.append(
      testBtn(t('orchestration.task_session_topology'), 'orch-subview-topology', `st-seg-btn${orchState.subView === 'topology' ? ' is-active' : ''}`, () => {
        orchState.subView = 'topology';
        remountOrchestrationIfActive();
      }),
      testBtn(t('orchestration.run_log_lock_debug'), 'orch-subview-runtime', `st-seg-btn${orchState.subView === 'runtime' ? ' is-active' : ''}`, () => {
        orchState.subView = 'runtime';
        remountOrchestrationIfActive();
      }),
    );
    subNav.append(pills);
    appendStage3RefreshVersionLockButton(subNav, { testBtn, state, snap, writable, isReadOnlyConsumer: Boolean(opts.isReadOnlyConsumer), onOpenExecutionDrawer: opts.onOpenExecutionDrawer });
    primaryCanvas.append(subNav);
    const stage3Badge = (text, tone = 'zinc', bOpts) => mk('span', text, `st-badge st-badge-${tone}${bOpts?.withDot ? ' has-dot' : ''}`);
    const stage3DiffWb = buildStage3PendingDiffWorkbench(doc, { mk, badge: stage3Badge, state, cleanState, curRepoId, pendingConfirmItems, writable, isReadOnlyConsumer: Boolean(opts.isReadOnlyConsumer), apiJson, apiPost: opts.apiPost, onToast, opts, rerender: remountOrchestrationIfActive });
    if (stage3DiffWb) { primaryCanvas.querySelectorAll?.('.st-btn-primary')?.forEach?.(b => b.classList?.remove?.('st-btn-primary')); primaryCanvas.append(stage3DiffWb); }

    if (!reviewGate.blocked && orchState.subView !== 'runtime') {
      const specTargets = resolveSpecSwitcherTargets({ snap, orchData, state, curRepoId });
      const selectedSpecUid = (orchState.selectedSpecUidByRepo && orchState.selectedSpecUidByRepo[curRepoId])
        || (specTargets.find(sp => !sp.blocked)?.uid || specTargets[0]?.uid || null);
      const selectedSpec = specTargets.find(sp => sp.uid === selectedSpecUid) || null;
      const devTarget = selectedSpec
        ? { ...selectedSpec, kind: 'spec' }
        : resolveDevLaunchTarget(snap, cleanState, curRepoId);
      const badge = (text, tone = 'zinc') => mk('span', text, `st-badge st-badge-${tone}`);
      const devEntryCard = renderDevLaunchEntryCard(doc, {
        mk, testBtn, badge, target: devTarget, specTargets, selectedSpecUid, curRepoId, snap, writable, onOpenAnchorSession, onToast,
        state, cleanState, remount: remountOrchestrationIfActive, orchState,
      });
      if (devEntryCard) { if (stage3DiffWb) devEntryCard.querySelectorAll?.('.st-btn-primary')?.forEach?.(b => b.classList?.remove?.('st-btn-primary')); primaryCanvas.append(devEntryCard); }
      const waveChoicePanel = renderAnchorWaveChoicePanel(doc, {
        mk, testBtn, choice: cleanState.dialogue?.anchorWaveChoice, curRepoId, cleanState,
        onOpenAnchorSession, remount: remountOrchestrationIfActive,
      });
      if (waveChoicePanel) primaryCanvas.append(waveChoicePanel);
    }

    if (orchState.subView === 'runtime') {
      const rtSlot = mk('div', null, 'clean-orch-runtime-slot');
      primaryCanvas.append(rtSlot);
      wrap.append(primaryCanvas);

      const rtFold = mk('details', null, 'st-card st-page-diagnostics-fold');
      rtFold.setAttribute('data-testid', 'orch-diagnostics-fold');
      rtFold.setAttribute('data-preserve-key', 'orch-diagnostics-fold');
      rtFold.append(mk('summary', t('orchestration.task_session_details_taskscount_task_sessionscount_session_unboundcount', { tasks_count: tasksCount, sessions_count: sessionsCount, unbound_count: unboundCount })));
      const rtFoldBody = mk('div', null, 'st-page-diagnostics-body');
      rtFoldBody.append(mk('div', t('orchestration.task_taskscount_link_session_sessionscount_session_unboundcount', { tasks_count: tasksCount, sessions_count: sessionsCount, unbound_count: unboundCount }), 'st-muted-xs st-tabular'));
      rtFold.append(rtFoldBody);
      wrap.append(rtFold);

      host.append(wrap);
      if (typeof mountExistingRuntimePanel === 'function') {
        mountExistingRuntimePanel(rtSlot);
      }
      return;
    }

    if (orchState.derivePickerOpen && !reviewGate.blocked) {
      primaryCanvas.append(renderRequirementTaskPickerCard(doc, {
        mk,
        testBtn,
        cleanState,
        orchState,
        curRepoId,
        curRepoName,
        writable,
        onOpenTab,
        onToast,
        onOpenAnchorSession,
        remountOrchestrationIfActive,
      }));
    }

    primaryCanvas.append(renderRealOrchestrationSubTab(
      doc,
      state,
      state.navState,
      state.realOrchestration,
      {
        writable,
        reviewGateBlocked: Boolean(reviewGate.blocked),
        pendingConfirmItems,
        onCreateTasksFromRequirements: () => {
          if (reviewGate.blocked) {
            onToast?.(t('orchestration.pre_review_gate_blocked_round_reviewgate_blockingcount_reviewgate_unresolvedannotations_items_done_review_go_phase', { blocking_count: reviewGate.blockingCount || reviewGate.unresolvedAnnotations }), { tone: 'warn' });
            return;
          }
          orchState.derivePickerOpen = !orchState.derivePickerOpen;
          if (orchState.derivePickerOpen) {
            triggerLoadRepoRequirements(false);
          }
          remountOrchestrationIfActive();
        },
        repo: resolvedRepo,
        onBindRealSession,
        onNavigateTab: onOpenTab,
      },
      () => {
        onStateChange?.();
        remountOrchestrationIfActive();
      },
    ));
    wrap.append(primaryCanvas);

    // Tier 3: 默认折叠运行摘要详情
    const orchFold = mk('details', null, 'st-card st-page-diagnostics-fold');
    orchFold.setAttribute('data-testid', 'orch-diagnostics-fold'); orchFold.setAttribute('data-preserve-key', 'orch-diagnostics-fold');
    orchFold.append(mk('summary', t('orchestration.collab_session_binding_details_taskscount_task_sessionscount_session', { tasks_count: tasksCount, sessions_count: sessionsCount })));
    const orchFoldBody = mk('div', null, 'st-page-diagnostics-body');
    orchFoldBody.append(mk('div', t('orchestration.scan_task_taskscount_bound_session_sessionscount_unboundcount', { tasks_count: tasksCount, sessions_count: sessionsCount, unbound_count: unboundCount }), 'st-muted-xs st-tabular'));
    orchFold.append(orchFoldBody); wrap.append(orchFold); host.append(wrap);
  }, { doc });
  opts.onAfterModuleRender?.();
}

/**
 * 模块 6：试用与发布（无真实发布时绝不渲染假业务单据；常驻 .skillpack 打包导出同步与发布准出检查）
 */
