// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027

import { t, resolveServerMessage } from '../../i18n.mjs';
/**
 * 受控白名单工序执行与首轮双检右侧抽屉组件。
 */

import {
  createResilientEventSource,
  createStatusBadgeNode,
} from '../tri-shell-state.mjs';
import {
  ALLOWED_DRAWER_ACTION_IDS,
  DRAWER_ACTION_META,
  buildValidateSummarySection,
  createExecDrawerRefreshCoordinator,
  findDrawerIdePrompt,
} from './execution-drawer-helpers.mjs';
import { createDomHelpers } from './shared.mjs';

export { ALLOWED_DRAWER_ACTION_IDS, createExecDrawerRefreshCoordinator };

const defaultExecRefreshCoordinator = createExecDrawerRefreshCoordinator();
const activeRepoByCoordinator = new WeakMap();
const execDrawerHostHandlers = new WeakMap();
let execRunSeq = 0;

function detachExecDrawerHostHandlers(drawerHost) {
  const prev = drawerHost ? execDrawerHostHandlers.get(drawerHost) : null;
  if (!prev) return;
  try { drawerHost.removeEventListener?.('click', prev.click); } catch {}
  try { drawerHost.removeEventListener?.('keydown', prev.keydown); } catch {}
  if (prev.doc && prev.docKeydown) {
    try { prev.doc.removeEventListener?.('keydown', prev.docKeydown, true); } catch {}
    try { prev.doc.removeEventListener?.('keydown', prev.docKeydown); } catch {}
  }
  execDrawerHostHandlers.delete(drawerHost);
}

function bindExecDrawerCloseHandlers(drawerHost, closeDrawer, doc) {
  if (!drawerHost) return;
  detachExecDrawerHostHandlers(drawerHost);
  const click = ev => {
    if (ev?.target !== drawerHost) return;
    closeDrawer?.();
  };
  const keydown = ev => {
    if (ev?.key !== 'Escape') return;
    ev?.preventDefault?.();
    ev?.stopPropagation?.();
    closeDrawer?.();
  };
  drawerHost.addEventListener?.('click', click);
  drawerHost.addEventListener?.('keydown', keydown);
  let docKeydown = null;
  if (doc && typeof doc.addEventListener === 'function' && typeof doc.removeEventListener === 'function') {
    docKeydown = ev => {
      if (ev?.key !== 'Escape') return;
      ev?.preventDefault?.();
      ev?.stopPropagation?.();
      ev?.stopImmediatePropagation?.();
      closeDrawer?.();
    };
    doc.addEventListener('keydown', docKeydown, true);
  }
  execDrawerHostHandlers.set(drawerHost, { click, keydown, docKeydown, doc });
}

function syncCoordinatorRepo(coordinator, repoId, state) {
  const normalizedRepoId = repoId ?? null;
  const prevRepoId = activeRepoByCoordinator.has(coordinator) ? activeRepoByCoordinator.get(coordinator) : null;
  if (prevRepoId !== null && normalizedRepoId !== null && prevRepoId !== normalizedRepoId) {
    coordinator.resetForRepoSwitch();
    if (state) state.execRunId = null;
  }
  if (normalizedRepoId !== null) {
    activeRepoByCoordinator.set(coordinator, normalizedRepoId);
  }
}

function buildExecCloseMeta(coordinator, runId) {
  const inFlightPromise = runId ? coordinator.getInFlight(runId) : null;
  const alreadyRefreshed = Boolean(runId && coordinator.getState().hasRefreshed(runId));
  return {
    runId: runId || null,
    refreshCoordinator: coordinator,
    inFlightPromise,
    alreadyRefreshed,
    skipRefresh: Boolean(alreadyRefreshed || inFlightPromise),
  };
}

export function mountExecutionDrawer(drawerHost, opts = {}) {
  const {
    doc = document,
    state,
    repoId,
    writable = true,
    apiJson,
    refreshCoordinator = defaultExecRefreshCoordinator,
    onStateChange = () => {},
    onCopyText = null,
    onRefreshRepo = null,
    onClose = null,
    onToast = null,
  } = opts;
  const { mk, label } = createDomHelpers(doc);

  const normalizedRepoId = repoId ?? null;
  syncCoordinatorRepo(refreshCoordinator, normalizedRepoId, state);

  drawerHost.hidden = !state.execDrawerOpen;
  if (!state.execDrawerOpen) {
    detachExecDrawerHostHandlers(drawerHost);
    drawerHost.replaceChildren();
    return;
  }

  if (!state.execActionId) state.execActionId = 'artifact_validate';
  const requestedActionId = String(state.execActionId);
  const actionKnown = ALLOWED_DRAWER_ACTION_IDS.includes(requestedActionId);
  if (!actionKnown) state.execActionId = 'artifact_validate';
  const fallbackFromActionId = !actionKnown
    ? requestedActionId
    : (state.execActionFallbackFrom && !ALLOWED_DRAWER_ACTION_IDS.includes(String(state.execActionFallbackFrom))
        ? String(state.execActionFallbackFrom)
        : null);
  if (!Array.isArray(state.execLogs)) state.execLogs = [];

  if (drawerHost?.style) drawerHost.style.zIndex = '130';
  drawerHost.replaceChildren();
  const aside = mk('aside', null, 'st-exec-drawer-panel');
  aside.setAttribute('role', 'dialog');
  aside.setAttribute('aria-label', t('requirements.step_execute_first_round_double_check_drawer'));

  const head = mk('div', null, 'st-exec-drawer-head');
  const titleWrap = mk('div', null, 'st-graph-controls');
  titleWrap.append(
    mk('h2', t('requirements.step_execute_first_round_double_check_drawer'), 'st-wb-h3'),
    createStatusBadgeNode(
      doc,
      state.execStatus === 'running' ? t('requirements.execute') : (state.execStatus === 'succeeded' ? t('requirements.approved_ui_0734') : (state.execStatus === 'failed' ? t('requirements.failed') : t('requirements.pending_confirm'))),
      state.execStatus === 'running' ? 'indigo' : (state.execStatus === 'succeeded' ? 'emerald' : (state.execStatus === 'failed' ? 'rose' : 'zinc')),
      { withDot: true },
    ),
  );
  const closeDrawer = () => {
    if (!state.execDrawerOpen) return;
    const returnKey = state.execReturnCellKey
      || (state.execSliceCode && state.execColId ? `${state.execSliceCode}:${state.execColId}` : '');
    const closeMeta = buildExecCloseMeta(refreshCoordinator, state.execRunId || null);
    state.execDrawerOpen = false;
    detachExecDrawerHostHandlers(drawerHost);
    onStateChange();
    const restoreTriggerFocus = () => {
      if (!returnKey) return;
      const targetBtn = doc?.querySelector?.(`button.st-wb-slice-cell[data-slice-cell="${returnKey}"]`);
      targetBtn?.focus?.({ preventScroll: true });
    };
    restoreTriggerFocus();
    if (typeof onClose === 'function') {
      Promise.resolve(onClose(closeMeta)).finally(restoreTriggerFocus);
    }
  };
  const closeBtn = mk('button', t('requirements.collapse'), 'st-btn st-btn-xs');
  closeBtn.type = 'button';
  closeBtn.id = 'st-exec-drawer-close';
  closeBtn.setAttribute('data-testid', 'exec-drawer-close');
  closeBtn.addEventListener('click', closeDrawer);
  head.append(titleWrap, closeBtn);
  aside.append(head);

  const argsRegion = mk('div', null, 'st-exec-drawer-args-region');
  argsRegion.setAttribute('data-testid', 'procedure-args-region');

  const isVersionLockProcedure = state.execActionId === 'version_lock_refresh';
  const usedGlobalDoc = typeof globalThis.document !== 'undefined' && doc === globalThis.document;
  const isHostAlive = () => {
    if (!doc || !drawerHost) return false;
    if (typeof drawerHost.isConnected === 'boolean' && !drawerHost.isConnected) return false;
    if (usedGlobalDoc && typeof globalThis.document === 'undefined') return false;
    return true;
  };
  const safeStateChange = () => {
    if (!isHostAlive()) return;
    onStateChange();
  };
  const buildStructuredProcedureOptions = () => {
    if (state.execActionId !== 'version_lock_refresh') return {};
    return {
      refreshAll: Boolean(state.execRefreshAll),
      ...(state.execRemoveOrphans ? { removeOrphans: true } : {}),
    };
  };
  const buildPreviewCacheKey = () => JSON.stringify({
    repoId: normalizedRepoId || '',
    procedureId: state.execActionId,
    options: buildStructuredProcedureOptions(),
  });

  let previewSummaryEl = null;
  let syncConfirmControls = () => {};
  let activePreviewPromise = null;
  const updatePreviewSummaryDom = () => {
    if (!previewSummaryEl || !isHostAlive()) return;
    const needPreview = Boolean(isVersionLockProcedure && state.execRefreshAll);
    previewSummaryEl.hidden = !needPreview;
    if (!needPreview) return;
    if (state.execPreviewLoading) {
      previewSummaryEl.className = 'st-procedure-preview-summary st-muted-xs';
      previewSummaryEl.textContent = t('requirements.procedure_preview_loading');
    } else if (state.execPreviewError) {
      previewSummaryEl.className = 'st-wb-inline-error';
      previewSummaryEl.textContent = state.execPreviewError;
    } else if (state.execConfirmDigest) {
      previewSummaryEl.className = 'st-procedure-preview-summary st-muted-xs';
      previewSummaryEl.textContent = t('requirements.procedure_preview_ready', {
        command: state.execPreviewCommand || state.execActionId,
        digest: String(state.execConfirmDigest).slice(0, 12),
      });
    } else {
      previewSummaryEl.className = 'st-procedure-preview-summary st-muted-xs';
      previewSummaryEl.textContent = t('requirements.procedure_preview_pending');
    }
  };

  const requestProcedurePreview = () => {
    if (state.execActionId !== 'version_lock_refresh' || !state.execRefreshAll || typeof apiJson !== 'function') return Promise.resolve(null);
    const reqKey = buildPreviewCacheKey();
    if (activePreviewPromise && state.execPreviewKey === reqKey) return activePreviewPromise;
    const mySeq = (Number(state._execPreviewSeq) || 0) + 1;
    state._execPreviewSeq = mySeq;
    state.execPreviewLoading = true;
    state.execPreviewError = null;
    state.execConfirmDigest = null;
    state.execPreviewCommand = null;
    state.execPreviewKey = reqKey;
    updatePreviewSummaryDom();
    const p = (async () => {
      try {
        const res = await apiJson('/api/studio/execution/preview', {
          method: 'POST',
          body: JSON.stringify({
            repo: normalizedRepoId || repoId,
            procedureId: state.execActionId,
            options: buildStructuredProcedureOptions(),
          }),
        });
        if (state._execPreviewSeq !== mySeq) return null;
        if (res && res.confirmDigest) {
          state.execConfirmDigest = String(res.confirmDigest);
          state.execPreviewCommand = String(res.commandPreview || '');
          state.execPreviewError = null;
        } else if (!res || res.ok === false) {
          state.execConfirmDigest = null;
          state.execPreviewCommand = null;
          state.execPreviewError = resolveServerMessage(res, 'requirements.procedure_preview_failed');
        } else {
          state.execConfirmDigest = null;
          state.execPreviewCommand = null;
          state.execPreviewError = null;
        }
      } catch (err) {
        if (state._execPreviewSeq !== mySeq) return null;
        state.execConfirmDigest = null;
        state.execPreviewCommand = null;
        state.execPreviewError = resolveServerMessage(err, 'requirements.procedure_preview_failed');
      } finally {
        if (state._execPreviewSeq === mySeq) {
          state.execPreviewLoading = false;
          if (activePreviewPromise === p) activePreviewPromise = null;
          if (isHostAlive()) {
            updatePreviewSummaryDom();
            syncConfirmControls();
          }
        }
      }
      return state.execConfirmDigest;
    })();
    activePreviewPromise = p;
    return p;
  };

  const actionBox = mk('div', null, 'st-wb-field');
  actionBox.append(label(t('requirements.select_controlled_step_command'), 'st-exec-action-select'));
  const sel = mk('select', null, 'st-select');
  sel.id = 'st-exec-action-select';
  for (const act of DRAWER_ACTION_META) {
    const o = mk('option', act.label);
    o.value = act.id;
    if (act.id === state.execActionId) o.selected = true;
    sel.append(o);
  }
  sel.value = state.execActionId;
  sel.addEventListener('change', () => {
    state.execActionId = sel.value;
    state.execHitl = false;
    state.execRefreshAll = false;
    state.execRemoveOrphans = false;
    state.execConfirmDigest = null;
    state.execPreviewCommand = null;
    state.execPreviewError = null;
    state.execPreviewKey = null;
    state.execIdePrompt = findDrawerIdePrompt(sel.value);
    if (state.execStatus !== 'running') {
      state.execStatus = 'idle';
      state.execRunId = null;
      state.execLogs = [];
      state.execDeterministic = null;
      state.execIndependentReview = null;
      state.execValidationSummary = null;
    }
    onStateChange();
  });
  actionBox.append(sel);
  argsRegion.append(actionBox);
  if (fallbackFromActionId) {
    const fallbackNotice = mk('div', t('requirements.unknown_exec_action_fallback', { action_id: fallbackFromActionId }), 'st-wb-inline-error');
    fallbackNotice.setAttribute('role', 'alert');
    fallbackNotice.setAttribute('data-testid', 'exec-action-fallback-notice');
    argsRegion.append(fallbackNotice);
  }

  let orphanHintEl = null;
  if (isVersionLockProcedure) {
    const refreshAllBox = mk('div', null, 'st-wb-field st-procedure-option-card');
    const refreshAllLabel = mk('label', null, 'st-wb-check-label st-touch-target-44');
    const refreshAllChk = mk('input');
    refreshAllChk.type = 'checkbox';
    refreshAllChk.id = 'st-exec-refresh-all';
    refreshAllChk.setAttribute('data-testid', 'procedure-refresh-all');
    refreshAllChk.checked = Boolean(state.execRefreshAll);
    refreshAllChk.disabled = !writable || state.execStatus === 'running';
    refreshAllChk.addEventListener('change', () => {
      state.execRefreshAll = Boolean(refreshAllChk.checked);
      state.execHitl = false;
      state.execConfirmDigest = null;
      state.execPreviewCommand = null;
      state.execPreviewError = null;
      state.execPreviewKey = null;
      syncConfirmControls();
      if (state.execRefreshAll) {
        void requestProcedurePreview();
      } else {
        updatePreviewSummaryDom();
      }
    });
    const refreshAllTextWrap = mk('span', null, 'st-procedure-option-text');
    refreshAllTextWrap.append(
      mk('span', t('requirements.procedure_refresh_all_label')),
      mk('span', t('requirements.procedure_refresh_all_desc'), 'st-muted-xs'),
    );
    refreshAllLabel.append(refreshAllChk, refreshAllTextWrap);
    refreshAllBox.append(refreshAllLabel);
    argsRegion.append(refreshAllBox);

    const orphanBox = mk('div', null, 'st-wb-field');
    const orphanLabel = mk('label', null, 'st-wb-check-label st-touch-target-44');
    const orphanChk = mk('input');
    orphanChk.type = 'checkbox';
    orphanChk.id = 'st-exec-remove-orphans';
    orphanChk.setAttribute('data-testid', 'exec-remove-orphans-checkbox');
    orphanChk.checked = Boolean(state.execRemoveOrphans);
    orphanChk.disabled = !writable || state.execStatus === 'running';
    orphanChk.addEventListener('change', () => {
      state.execRemoveOrphans = Boolean(orphanChk.checked);
      state.execConfirmDigest = null;
      state.execPreviewCommand = null;
      state.execPreviewError = null;
      state.execPreviewKey = null;
      if (orphanChk.checked) {
        orphanHintEl?.remove?.();
        orphanHintEl = null;
      }
      if (state.execRefreshAll) {
        state.execHitl = false;
        void requestProcedurePreview();
      }
      updatePreviewSummaryDom();
      syncConfirmControls();
    });
    orphanLabel.append(orphanChk, mk('span', t('requirements.sync_clean_delete_node_isolated_version_lock_remove_orphans')));
    orphanBox.append(orphanLabel);
    argsRegion.append(orphanBox);
  }
  if (state.execActionId === 'skill_family_audit') {
    const modeBox = mk('div', null, 'st-wb-field');
    modeBox.append(label(t('requirements.audit_mode'), 'st-exec-audit-mode'));
    const modeSel = mk('select', null, 'st-select');
    modeSel.id = 'st-exec-audit-mode';
    modeSel.setAttribute('data-testid', 'exec-audit-mode-select');
    for (const [val, txt] of [['conformance', t('requirements.spec_audit_conformance')], ['release', t('requirements.publish_audit_release')]]) {
      const o = mk('option', txt);
      o.value = val;
      if ((state.execAuditMode || 'conformance') === val) o.selected = true;
      modeSel.append(o);
    }
    modeSel.addEventListener('change', () => {
      state.execAuditMode = modeSel.value;
      state.execHitl = false;
      syncConfirmControls();
      onStateChange();
    });
    modeBox.append(modeSel);
    argsRegion.append(modeBox);
  }

  const confirmRegion = mk('div', null, 'st-exec-drawer-confirm-region');
  confirmRegion.setAttribute('data-testid', 'procedure-confirm-region');
  if (isVersionLockProcedure) {
    previewSummaryEl = mk('div', null, 'st-procedure-preview-summary st-muted-xs');
    previewSummaryEl.setAttribute('data-testid', 'procedure-preview-summary');
    updatePreviewSummaryDom();
    confirmRegion.append(previewSummaryEl);
  }

  const hitlBar = mk('div', null, 'st-wb-hitl-bar');
  const chkWrap = mk('label', null, 'st-wb-check-label st-touch-target-44');
  const chk = mk('input');
  chk.type = 'checkbox';
  chk.id = 'st-exec-hitl';
  chk.setAttribute('data-testid', 'procedure-confirm-execute');
  chk.checked = Boolean(state.execHitl);
  chk.disabled = !writable || state.execStatus === 'running';

  const isRunDisabled = () => !writable || !state.execHitl || state.execStatus === 'running';

  const runBtn = mk('button', state.execStatus === 'running' ? t('requirements.execute_ui_4185') : t('requirements.confirm_execute'), 'st-btn st-btn-primary st-touch-target-44');
  runBtn.type = 'button';
  runBtn.id = 'st-exec-run-btn';
  runBtn.setAttribute('data-testid', 'procedure-run-execute-btn');
  runBtn.disabled = isRunDisabled();
  syncConfirmControls = () => {
    chk.checked = Boolean(state.execHitl);
    runBtn.disabled = isRunDisabled();
  };
  chk.addEventListener('change', () => {
    state.execHitl = Boolean(chk.checked);
    runBtn.disabled = isRunDisabled();
    if (isVersionLockProcedure && state.execRefreshAll && state.execHitl && writable && !state.execConfirmDigest && state.execPreviewKey !== buildPreviewCacheKey()) {
      void requestProcedurePreview();
    }
  });
  chkWrap.append(chk, mk('span', t('requirements.confirmed_start_controlled_step_validate_csrf_token')));
  runBtn.addEventListener('click', async () => {
    if (isRunDisabled()) return;
    if (isVersionLockProcedure && state.execRefreshAll) {
      const wantKey = buildPreviewCacheKey();
      if (activePreviewPromise && state.execPreviewKey === wantKey) {
        await activePreviewPromise;
      } else if (!state.execConfirmDigest && state.execPreviewKey !== wantKey) {
        await requestProcedurePreview();
      }
      if (state.execPreviewError || !state.execConfirmDigest) {
        state.execStatus = 'failed';
        state.execLogs.push(t('requirements.drawer_error_log', { message: state.execPreviewError || t('requirements.procedure_preview_failed') }));
        onToast?.(state.execPreviewError || t('requirements.procedure_preview_failed'), { tone: 'warn' });
        safeStateChange();
        return;
      }
    }
    const currentRunId = `exec-run-${++execRunSeq}`;
    state.execRunId = currentRunId;
    state.execStatus = 'running';
    state.execLogs = [t('requirements.drawer_log_token_requesting')];
    state.execValidationSummary = null;
    state.execDeterministic = { status: 'running', label: t('requirements.validate_running'), detail: '' };
    state.execIndependentReview = { status: 'checking', label: t('requirements.pending_check_independent_review_receipt'), detail: '' };
    safeStateChange();
    try {
      const csrf = await apiJson('/api/studio/driver/csrf', { headers: { 'X-Studio-Request': '1' } });
      const lockParams = state.execRemoveOrphans ? { removeOrphans: true } : {};
      const runBody = isVersionLockProcedure && state.execRefreshAll && state.execConfirmDigest
        ? {
            repo: repoId,
            procedureId: 'version_lock_refresh',
            actionId: 'version_lock_refresh',
            options: buildStructuredProcedureOptions(),
            params: { ...lockParams, refreshAll: true },
            humanConfirmed: true,
            hitlConfirmed: true,
            confirmDigest: state.execConfirmDigest,
            csrfToken: csrf.token,
          }
        : {
            repo: repoId,
            actionId: state.execActionId,
            csrfToken: csrf.token,
            hitlConfirmed: true,
            params: (() => {
              const p = isVersionLockProcedure ? { ...lockParams } : {};
              if (state.execActionId === 'deps_install_controlled' || state.execActionId === 'docs_site_refresh_lock') p.hitlConfirmed = true;
              if (state.execActionId === 'skill_family_audit') p.auditMode = state.execAuditMode || 'conformance';
              return p;
            })(),
          };
      const started = await apiJson('/api/studio/execution/run', {
        method: 'POST',
        body: JSON.stringify(runBody),
      });
      if (isVersionLockProcedure) {
        state.execHitl = false;
        state.execConfirmDigest = null;
        state.execPreviewKey = null;
      }
      state.execJobId = started.jobId;
      state.execIdePrompt = started.idePrompt;
      if (typeof EventSource !== 'undefined') {
        if (state._execSse) { try { state._execSse.close(); } catch {} }
        const parseSseJson = ev => {
          try { return JSON.parse(ev.data || '{}'); } catch { return {}; }
        };
        const es = createResilientEventSource(started.streamUrl, {
          terminalEvents: ['done'],
          events: {
            stdout: ev => {
              const d = parseSseJson(ev);
              if (d.text) state.execLogs.push(d.text);
              safeStateChange();
            },
            stderr: ev => {
              const d = parseSseJson(ev);
              if (d.text) state.execLogs.push(`[stderr] ${d.text}`);
              safeStateChange();
            },
            dual_check: ev => {
              const d = parseSseJson(ev);
              state.execDeterministic = d.deterministicCheck || state.execDeterministic;
              state.execIndependentReview = d.independentReview || state.execIndependentReview;
              safeStateChange();
            },
            done: async ev => {
              const d = parseSseJson(ev);
              state.execStatus = d.status || 'succeeded';
              state.execValidationSummary = d.validationSummary || null;
              state.execDeterministic = d.deterministicCheck || state.execDeterministic;
              state.execIndependentReview = d.independentReview || state.execIndependentReview;
              state._execSse = null;
              safeStateChange();
              if (state.execStatus === 'succeeded') {
                onToast?.(t('requirements.drawer_toast_done', { summary: d.summary || t('requirements.drawer_done_fallback') }), { tone: 'emerald' });
                if (state.repoId && normalizedRepoId && state.repoId !== normalizedRepoId) {
                  syncCoordinatorRepo(refreshCoordinator, state.repoId, state);
                  return;
                }
                await refreshCoordinator.triggerRefresh(currentRunId, () => onRefreshRepo?.());
              } else {
                onToast?.(d.summary || t('requirements.step_validate_failed'), { tone: 'warn' });
              }
            },
          },
          onReconnecting: ({ attempt, maxRetries }) => {
            state.execLogs.push(t('requirements.reconnect_attempt_maxretries_in_progress_step_log_n', { attempt: attempt, max_retries: maxRetries }));
            safeStateChange();
          },
          onExhausted: () => {
            if (state.execStatus === 'running') state.execStatus = 'failed';
            state._execSse = null;
            safeStateChange();
          },
        });
        state._execSse = es;
      }
    } catch (err) {
      state.execStatus = 'failed';
      state.execLogs.push(t('requirements.drawer_error_log', { message: resolveServerMessage(err, 'requirements.drawer_start_failed') }));
      onToast?.(resolveServerMessage(err, 'requirements.drawer_start_failed'), { tone: 'warn' });
      safeStateChange();
    }
  });
  hitlBar.append(chkWrap, runBtn);
  confirmRegion.append(hitlBar);

  // AI 双检状态卡片
  const dualStrip = mk('div', null, 'st-wb-dual-check');
  const dc1 = mk('div', null, 'st-wb-subcard');
  const d1 = state.execDeterministic || { status: 'pending', label: t('requirements.run'), detail: t('requirements.run_script_graph_validate') };
  dc1.append(
    mk('div', t('requirements.validate'), 'st-muted-xs'),
    createStatusBadgeNode(doc, d1.label, d1.status === 'passed' ? 'emerald' : (d1.status === 'failed' ? 'rose' : (d1.status === 'running' ? 'indigo' : 'zinc')), { withDot: true }),
    mk('div', d1.detail || '', 'st-muted-xs'),
  );
  const dc2 = mk('div', null, 'st-wb-subcard');
  const d2 = state.execIndependentReview || { status: 'pending', label: t('requirements.pending_check'), detail: t('requirements.independent_readonly_review_receipt_execute') };
  dc2.append(
    mk('div', t('requirements.independent_readonly_review_receipt_status'), 'st-muted-xs'),
    createStatusBadgeNode(doc, d2.label, d2.status === 'aligned' ? 'emerald' : (d2.status === 'needs_review' ? 'amber' : 'indigo'), { withDot: true }),
    mk('div', d2.detail || '', 'st-muted-xs'),
  );
  dualStrip.append(dc1, dc2);
  argsRegion.append(dualStrip);

  const logsText = state.execLogs.join('');
  if (
    state.execStatus === 'failed'
    && state.execActionId === 'version_lock_refresh'
    && !state.execRemoveOrphans
    && /orphan_lock/i.test(logsText)
  ) {
    const hintBox = mk(
      'div',
      t('requirements.delete_node_isolated_version_lock_orphan_lock_sync_clean_delete_node_isolated_version_lock'),
      'st-wb-inline-error',
    );
    hintBox.setAttribute('role', 'alert');
    hintBox.setAttribute('data-testid', 'exec-orphan-lock-hint');
    orphanHintEl = hintBox;
    argsRegion.append(hintBox);
  }

  const { summaryBlock, useRawLogFold } = buildValidateSummarySection(mk, state);
  if (summaryBlock) argsRegion.append(summaryBlock);

  // 实时日志终端
  const logCard = mk('div', null, 'st-wb-log-wrap');
  logCard.append(mk('div', t('requirements.execute_log'), 'st-muted-xs'));
  const pre = mk('pre', state.execLogs.length > 0 ? state.execLogs.join('') : t('requirements.pending_confirm_start_stream_output'), 'st-exec-log');
  if (useRawLogFold) {
    const rawLogFold = mk('details', null, 'st-page-diagnostics-fold');
    rawLogFold.setAttribute('data-testid', 'exec-raw-log-fold');
    rawLogFold.append(mk('summary', t('requirements.original_log')));
    rawLogFold.append(pre);
    logCard.append(rawLogFold);
  } else {
    logCard.append(pre);
  }
  argsRegion.append(logCard);

  // 底部协作续接入口（移除旧复制提示词断头路；只读模式给出清晰降级说明）
  const footer = mk('div', null, 'st-wb-action-bar');
  const fallbackPrompt = findDrawerIdePrompt(state.execActionId)
    || t('requirements.current_repo_execute_managed_validate_revision');
  if (writable) {
    const sendSessionBtn = mk('button', t('requirements.collab_session_continue_places'), 'st-btn');
    sendSessionBtn.type = 'button';
    sendSessionBtn.id = 'st-exec-open-session-btn';
    sendSessionBtn.setAttribute('data-dispatch', 'exec');
    sendSessionBtn.addEventListener('click', () => {
      const closeMeta = buildExecCloseMeta(refreshCoordinator, state.execRunId || null);
      state.execDrawerOpen = false;
      onStateChange();
      const targetWin = doc?.defaultView || (typeof window !== 'undefined' ? window : globalThis);
      if (typeof targetWin?.dispatchEvent === 'function') {
        const EvCtor = targetWin.CustomEvent || globalThis.CustomEvent;
        if (typeof EvCtor === 'function') {
          targetWin.dispatchEvent(new EvCtor('studio:open-anchor-session', {
            detail: {
              dispatchTier: 'exec',
              prompt: state.execIdePrompt || fallbackPrompt,
              title: t('requirements.exec_drawer_collab_revision'),
            },
          }));
        }
      }
      onClose?.(closeMeta);
    });
    footer.append(sendSessionBtn);
  } else {
    footer.append(mk('span', t('requirements.current_places_readonly_mode_readonly_log_remove_readonly_agent_execute_revision'), 'st-muted-xs'));
  }
  confirmRegion.append(footer);
  aside.append(argsRegion, confirmRegion);

  drawerHost.append(aside);
  bindExecDrawerCloseHandlers(drawerHost, closeDrawer, doc);
  try {
    sel.focus?.();
  } catch {}
}
