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

import { t, resolveServerMessage } from '../../i18n.mjs';
import { humanizeDocumentBaseTitle } from '../../human-semantic-summary.mjs';
import { mountSanitizedMarkdown } from '../rich-content-sanitized-mount.mjs';
import { createDom } from './shared-dom.mjs';
import { sanitizeHtmlSrcdocForPreview } from './sensitivity-guard.mjs';
import {
  SUPPORTED_CLI_POOL,
  buildInlineUiPackBar,
  formatStudioHostLabel,
  getRequiredUiPackForPreview,
  insertTokenIntoComposer,
  resolveEnvData,
  syncEnvDataOverride,
} from './state-and-tree.mjs';

export function renderPreEntryReadinessCard(doc, { state, dlg, opts, apiPost, onToast, onRerender }) {
  const { mk, badge, testBtn } = createDom(doc);
  const envData = resolveEnvData(opts, state, dlg);
  const pre = envData?.preEntryReadiness || null;
  const cliHosts = Array.isArray(pre?.cliHosts)
    ? pre.cliHosts
    : (Array.isArray(envData?.availableHosts) ? envData.availableHosts : []);
  const availableCliHosts = (Array.isArray(pre?.availableCliHosts)
    ? pre.availableCliHosts
    : cliHosts.filter(h => h && (h.available || h.ready))).filter(h => h && (h.hostId || h.id));

  const hasAvailableCli = pre ? Boolean(pre.hasAvailableCli) : availableCliHosts.length > 0;
  const pluginClosure = pre?.pluginClosure || null;
  const isZeroEngine = !hasAvailableCli;
  const isMissingOptionalExtensions = !isZeroEngine && (
    pluginClosure?.status === 'missing_required'
    || pluginClosure?.status === 'missing_recommended'
  );
  const isSingleCli = availableCliHosts.length === 1;
  const isAuthOrQuotaWarn = Boolean(pre?.degraded);
  const instState = dlg?.setupInstallState || null;
  const hasActiveInstallWorkflow = Boolean(
    instState?.running
    || (instState?.plan && Array.isArray(instState.plan.items) && instState.plan.items.length > 0),
  );
  const activeRepoIdForTurns = opts?.repoId || state?.repoId || 'default';
  const activeRepoTurns = Array.isArray(dlg?.turnsByRepo?.[activeRepoIdForTurns])
    ? dlg.turnsByRepo[activeRepoIdForTurns]
    : [];
  const hasDialogueTurns = activeRepoTurns.length > 0;
  const mustExpandReadiness = isZeroEngine || (isAuthOrQuotaWarn && !hasDialogueTurns);
  // F-01: 已有可用引擎仅缺推荐扩展时默认收折为单行低权重提示条，绝不以大黄框和实心主按钮劫持首屏、挤掉对话发送框
  const isReadinessExpanded = mustExpandReadiness
    || Boolean(dlg.readinessExpanded)
    || (hasActiveInstallWorkflow && (isZeroEngine || isMissingOptionalExtensions));
  const shouldShowReadiness = mustExpandReadiness || isAuthOrQuotaWarn || isMissingOptionalExtensions || Boolean(dlg.readinessExpanded);
  const canInstallOneClick = opts.writable !== false && !Boolean(opts.isReadOnlyConsumer) && typeof apiPost === 'function';

  const card = mk('section', null, `st-card st-wb-panel-card${isAuthOrQuotaWarn || isZeroEngine ? ' is-warn' : ''}${!isReadinessExpanded ? ' is-compact' : ''}`);
  card.setAttribute('data-testid', 'clean-preentry-readiness-card');
  card.hidden = !shouldShowReadiness;

  const head = mk('div', null, 'st-focus-card-head');
  const titleWrap = mk('div', null, 'st-graph-controls');
  titleWrap.append(mk('strong', t('dialogue.environment_plugin_ready_check')));
  if (isZeroEngine) {
    titleWrap.append(badge(t('dialogue.undetected_engine'), 'amber', { withDot: true }));
  } else if (isMissingOptionalExtensions) {
    const missPlugAll = (pluginClosure?.plugins || []).filter(p => !p.ok);
    const missCompAll = (pluginClosure?.companionClis || []).filter(c => !c.available);
    const missCount = missPlugAll.length + missCompAll.length || Number(pluginClosure?.requiredMissingCount || 0) + Number(pluginClosure?.companionMissingCount || 0) || 1;
    const hostLabel = formatStudioHostLabel(pluginClosure?.hostId || availableCliHosts[0]?.hostId);
    if (!isReadinessExpanded && !isAuthOrQuotaWarn) {
      titleWrap.append(badge(t('dialogue.hostlabel_misscount_item_recommended_plugin_install_missing', { host_label: hostLabel, miss_count: missCount }), 'zinc'));
    } else {
      titleWrap.append(
        badge(t('dialogue.hostlabel', { host_label: hostLabel }), 'emerald', { withDot: true }),
        badge(t('dialogue.misscount_item_recommended_plugin_install_missing_dialogue_test', { miss_count: missCount }), 'zinc'),
      );
    }
  } else if (isAuthOrQuotaWarn) {
    titleWrap.append(badge(t('dialogue.environment_error'), 'amber', { withDot: true }));
  } else if (isSingleCli) {
    titleWrap.append(badge(t('dialogue.ready_1_count_agent_formatstudiohostlabel_availableclihosts_0_hostid_availableclihosts_0_id', { format_studio_host_label: formatStudioHostLabel(availableCliHosts[0]?.hostId || availableCliHosts[0]?.id) }), 'emerald', { withDot: true }));
  } else {
    titleWrap.append(badge(t('dialogue.agent_ready_availableclihosts_length_count', { length: availableCliHosts.length }), 'emerald', { withDot: true }));
  }

  const headBtns = mk('div', null, 'st-graph-controls');
  if (isReadinessExpanded) {
    headBtns.append(testBtn(
      dlg.envRecheckBusy ? t('dialogue.text_ui_2015') : (isZeroEngine ? t('dialogue.engine_ui_2016') : t('dialogue.text_ui_2017')),
      'clean-recheck-agents-btn',
      `st-btn st-btn-xs${dlg.envRecheckBusy ? ' is-loading' : ''}`,
      async () => {
        if (typeof apiPost !== 'function' || dlg.envRecheckBusy) return;
        dlg.envRecheckBusy = true;
        onRerender();
        try {
          const res = await apiPost('/api/studio/agents/recheck', {});
          syncEnvDataOverride(state, dlg, opts, res);
          dlg.credProbeMessage = t('dialogue.completed_agent_plugin');
          await opts.onRefreshEnvAndRail?.();
          onToast?.(dlg.credProbeMessage, { tone: 'emerald' });
        } catch (err) {
          dlg.credProbeMessage = resolveServerMessage(err, 'dialogue.environment_failed');
          onToast?.(dlg.credProbeMessage, { tone: 'warn' });
        } finally {
          dlg.envRecheckBusy = false;
          onRerender();
        }
      },
      dlg.envRecheckBusy,
    ));
  }
  if (!mustExpandReadiness) {
    const toggleLabel = isAuthOrQuotaWarn
      ? (isReadinessExpanded ? t('dialogue.collapse_ui_2020') : t('dialogue.environment_status'))
      : (isMissingOptionalExtensions
        ? (isReadinessExpanded ? t('dialogue.collapse_ui_2020') : t('dialogue.plugin'))
        : (isReadinessExpanded ? t('dialogue.collapse_settings') : t('dialogue.expand_environment_settings')));
    headBtns.append(testBtn(
      toggleLabel,
      'clean-toggle-readiness-btn',
      'st-btn st-btn-xs',
      () => {
        dlg.readinessExpanded = !isReadinessExpanded;
        onRerender();
      },
    ));
  }
  head.append(titleWrap, headBtns);
  card.append(head);

  if (isReadinessExpanded && (isZeroEngine || isMissingOptionalExtensions)) {
    const instState = dlg.setupInstallState || {
      planLoading: false,
      plan: null,
      running: false,
      status: null,
      error: null,
      selectedCliId: 'claude-code',
    };
    dlg.setupInstallState = instState;
    const hasPendingConfirmPlan = Boolean(
      canInstallOneClick && instState.plan && !instState.running && Array.isArray(instState.plan.items) && instState.plan.items.length > 0,
    );

    const guide = mk('div', null, 'st-notice-banner is-warn st-env-cli-guide');
    guide.setAttribute('data-testid', isZeroEngine ? 'clean-zero-cli-guide' : 'clean-missing-plugins-guide');
    if (isZeroEngine) {
      guide.append(
        mk('strong', t('dialogue.undetected_engine_not_yet_install_agent_engine')),
        mk(
          'div',
          hasPendingConfirmPlan
            ? t('dialogue.check_install_dir_confirm_install_command_dir_do_not_modify_current_project_folder_doc_and_code')
            : t('dialogue.install_claude_code_codex_kimi_code_deepseek_harness_count_install_component_dir'),
          'st-muted-xs',
        ),
      );
    } else {
      const hostLabel = formatStudioHostLabel(pluginClosure?.hostId || availableCliHosts[0]?.hostId);
      const missPlug = (pluginClosure?.plugins || []).filter(p => !p.ok);
      const missComp = (pluginClosure?.companionClis || []).filter(c => !c.available);
      const formatPlugMissingReason = reason => {
        if (reason === 'disabled') return t('dialogue.install');
        if (reason === 'other_project_scope') return t('dialogue.install_project');
        if (reason === 'broken_install_path') return t('dialogue.install_dir');
        return t('dialogue.not_yet_install');
      };
      guide.append(
        mk('strong', t('dialogue.hostlabel_missplug_length_misscomp_length_item_recommended_plugin_current', { host_label: hostLabel, length: missPlug.length + missComp.length })),
        mk(
          'div',
          hasPendingConfirmPlan
            ? t('dialogue.check_install_dir_command_dir_agent_dir_do_not_modify_current_project_folder_project_file')
            : t('dialogue.requirement_alignment_auto_install_recommended_plugin_list_project_file_suffix'),
          'st-muted-xs',
        ),
      );
      if (!hasPendingConfirmPlan) {
        // 与 buildSetupInstallPlan 保持完全一致顺序：先配套命令行工具，再工作流扩展
        const missList = mk('div', null, 'st-setup-missing-list');
        for (const c of missComp) {
          const row = mk('div', t('dialogue.c_displayname_command_not_installed', { display_name: c.displayName }), 'st-muted-xs');
          row.dataset.companionBin = c.bin;
          missList.append(row);
        }
        for (const p of missPlug) {
          const reasonShort = p.missingReason ? formatPlugMissingReason(p.missingReason) : t('dialogue.not_installed');
          const row = mk('div', t('dialogue.readiness_plugin_missing_row', { name: p.displayName, reason: reasonShort === t('dialogue.not_yet_install') ? t('dialogue.not_installed') : reasonShort }), 'st-muted-xs');
          row.dataset.pluginId = p.pluginId;
          missList.append(row);
        }
        guide.append(missList);
      }
    }

    if (Array.isArray(pluginClosure?.runtimeNotes) && pluginClosure.runtimeNotes.length > 0) {
      for (const note of pluginClosure.runtimeNotes) {
        guide.append(mk('div', note, 'st-muted-xs'));
      }
    }

    // 底部默认折叠的离线/手动兜底入口（不在主画面突出“复制命令”）
    const fallbackSteps = Array.isArray(pluginClosure?.manualFallbackSteps) && pluginClosure.manualFallbackSteps.length > 0
      ? pluginClosure.manualFallbackSteps
      : SUPPORTED_CLI_POOL.map(item => `${item.short}：${item.installHint}`);
    let fbFoldEl = null;
    if (fallbackSteps.length > 0) {
      fbFoldEl = mk('details', null, 'st-setup-manual-fold');
      fbFoldEl.setAttribute('data-testid', 'setup-manual-fallback-fold');
      fbFoldEl.append(mk('summary', t('dialogue.install_failed_manual')));
      for (const s of fallbackSteps) {
        fbFoldEl.append(mk('div', s, 'st-muted-xs'));
      }
    }

    // 受控一键安装主按钮 + 明示确认条 + 实时轮询进度
    if (canInstallOneClick) {
      if (!hasPendingConfirmPlan) {
        const actRow = mk('div', null, 'st-graph-controls st-setup-act-row');
        if (isZeroEngine) {
          const cliSel = mk('select', null, 'st-select');
          cliSel.style.maxWidth = '210px';
          cliSel.setAttribute('data-testid', 'setup-cli-choice-select');
          for (const [cid, lbl] of [['claude-code', t('dialogue.claude_code_install')], ['codex', t('dialogue.codex_install')]]) {
            const o = mk('option', lbl);
            o.value = cid;
            if (instState.selectedCliId === cid) o.selected = true;
            cliSel.append(o);
          }
          cliSel.addEventListener('change', () => {
            instState.selectedCliId = cliSel.value;
            instState.plan = null;
            onRerender();
          });
          actRow.append(cliSel);
        }

        actRow.append(testBtn(
          instState.planLoading
            ? t('dialogue.in_progress_generate_install_list')
            : (instState.running ? t('dialogue.in_progress_install') : (isZeroEngine ? t('dialogue.install_component') : t('dialogue.install_recommended_plugin'))),
          'setup-oneclick-install-btn',
          isZeroEngine ? 'st-btn st-btn-xs st-btn-install-cta' : 'st-btn st-btn-xs',
          async () => {
            if (instState.planLoading || instState.running) return;
            instState.planLoading = true;
            instState.error = null;
            onRerender();
            try {
              const planRes = await apiPost('/api/studio/setup/install-plan', {
                selectedCliId: instState.selectedCliId,
              });
              if (planRes?.preEntryReadiness && envData) {
                syncEnvDataOverride(state, dlg, opts, {
                  ...envData,
                  preEntryReadiness: planRes.preEntryReadiness,
                });
              }
              if (Array.isArray(planRes?.items) && planRes.items.length > 0) {
                instState.plan = planRes;
              } else {
                instState.plan = null;
                await opts.onRefreshEnvAndRail?.();
                onToast?.(planRes?.summary || t('dialogue.component_all_ready_none_install'), { tone: 'emerald' });
              }
            } catch (err) {
              instState.error = resolveServerMessage(err, 'dialogue.generate_install_list_failed');
              onToast?.(instState.error, { tone: 'warn' });
            } finally {
              instState.planLoading = false;
              onRerender();
            }
          },
          instState.planLoading || instState.running,
        ));
        if (instState.running) {
          actRow.append(testBtn(t('dialogue.cancel_install'), 'setup-install-abort-btn', 'st-btn st-btn-xs', async () => {
            try {
              const cRes = await apiPost('/api/studio/setup/install/cancel', {});
              instState.status = cRes;
              instState.running = false;
              onRerender();
            } catch (err) {
              instState.error = resolveServerMessage(err, 'dialogue.cancel_install_failed');
              onToast?.(instState.error, { tone: 'warn' });
              onRerender();
            }
          }));
        }
        if (fbFoldEl) {
          actRow.append(fbFoldEl);
          fbFoldEl = null;
        }
        guide.append(actRow);
      }

      if (instState.error) {
        guide.append(mk('div', instState.error, 'st-guard-error'));
      }

      if (instState.plan && !instState.running && Array.isArray(instState.plan.items) && instState.plan.items.length > 0) {
        const confirmBox = mk('div', null, 'st-setup-confirm-strip');
        confirmBox.setAttribute('data-testid', 'setup-install-confirm-strip');
        confirmBox.append(mk('strong', t('dialogue.confirm_install_component')));
        for (const item of instState.plan.items) {
          const r = mk('div', t('dialogue.item_displayname_source_item_sourcelabel_dir_item_targetsummary', { display_name: item.displayName, source_label: item.sourceLabel, target_summary: item.targetSummary }), 'st-muted-xs');
          r.dataset.installItemId = item.itemId;
          confirmBox.append(r);
          if (item.postInstallNote) {
            confirmBox.append(mk('div', t('dialogue.item_postinstallnote', { post_install_note: item.postInstallNote }), 'st-muted-xs'));
          }
        }
        const cBtns = mk('div', null, 'st-graph-controls');
        cBtns.append(
          testBtn(t('dialogue.confirm_start_install'), 'setup-install-confirm-btn', 'st-btn st-btn-xs st-btn-install-cta', async () => {
            if (instState.running) return;
            instState.running = true;
            instState.error = null;
            onRerender();
            try {
              const startRes = await apiPost('/api/studio/setup/install', {
                planDigest: instState.plan.planDigest,
                itemIds: instState.plan.items.map(it => it.itemId),
                hitlConfirmed: true,
              });
              instState.status = startRes;
              instState.plan = null;
              onRerender();

              const poll = async () => {
                for (let round = 0; round < 600; round += 1) {
                  await new Promise(r => setTimeout(r, 600));
                  const st = typeof opts.apiJson === 'function'
                    ? await opts.apiJson('/api/studio/setup/install/status', { cache: 'no-store' }).catch(() => null)
                    : null;
                  if (!st) break;
                  instState.status = st;
                  if (st.state !== 'running') {
                    instState.running = false;
                    if (st.state === 'succeeded') {
                      dlg.readinessExpanded = false;
                      const rec = await apiPost('/api/studio/agents/recheck', {}).catch(() => null);
                      if (rec) syncEnvDataOverride(state, dlg, opts, rec);
                      await opts.onRefreshEnvAndRail?.();
                      onToast?.(t('dialogue.component_all_install_pass'), { tone: 'emerald' });
                    } else if (st.state === 'failed') {
                      const failedItems = (st.items || []).filter(it => it.status === 'failed');
                      const firstReason = failedItems[0]?.errorMessage || failedItems[0]?.errorCode || t('dialogue.expand_manual_check');
                      instState.error = t('dialogue.install_all_success_faileditems_length_item_failed_firstreason', { length: failedItems.length, first_reason: firstReason });
                      onToast?.(instState.error, { tone: 'warn' });
                    }
                    onRerender();
                    return;
                  }
                  onRerender();
                }
                instState.running = false;
                onRerender();
              };
              void poll();
            } catch (err) {
              instState.running = false;
              instState.error = resolveServerMessage(err, 'dialogue.start_install_failed');
              onRerender();
            }
          }),
          testBtn(t('dialogue.cancel'), 'setup-install-cancel-plan-btn', 'st-btn st-btn-xs', () => {
            instState.plan = null;
            onRerender();
          }),
        );
        confirmBox.append(cBtns);
        guide.append(confirmBox);
      }

      if (instState.status && Array.isArray(instState.status.items) && instState.status.items.length > 0) {
        const progBox = mk('div', null, 'st-setup-progress-list');
        progBox.setAttribute('data-testid', 'setup-install-progress');
        for (const it of instState.status.items) {
          const stLabel = it.status === 'succeeded'
            ? t('dialogue.completed')
            : (it.status === 'running' ? t('dialogue.install_ui_2056') : (it.status === 'failed' ? t('dialogue.readiness_install_step_failed', { reason: it.errorMessage || it.errorCode || t('dialogue.readiness_manual_guide_fallback') }) : t('dialogue.text_ui_2058')));
          progBox.append(mk('div', `${it.displayName}：${stLabel}`, 'st-muted-xs'));
        }
        guide.append(progBox);
      }
    }

    if (fbFoldEl) {
      guide.append(fbFoldEl);
    }

    card.append(guide);
  } else if (isSingleCli && isReadinessExpanded) {
    card.append(mk(
      'div',
      t('dialogue.current_1_count_agent_model_independent_review_install_count_agent_heterogeneous_independent'),
      'st-notice-banner is-warn',
    ));
  }

  if (isReadinessExpanded && availableCliHosts.length > 0 && (!isMissingOptionalExtensions || Boolean(dlg.readinessExpanded))) {
    const hostRow = mk('div', null, 'st-graph-controls');
    const hostLbl = mk('span', t('dialogue.default_row'), 'st-muted-xs');
    const sel = mk('select', null, 'st-select');
    sel.style.maxWidth = '260px';
    sel.setAttribute('data-testid', 'clean-preferred-host-select');
    const currentPreferred = envData?.preferredHostId || 'auto';

    const autoOpt = mk('option', t('dialogue.auto_select_engine'));
    autoOpt.value = 'auto';
    if (currentPreferred === 'auto') autoOpt.selected = true;
    sel.append(autoOpt);

    for (const h of availableCliHosts) {
      const hid = h.hostId || h.id;
      if (!hid) continue;
      const opt = mk('option', `${h.label || h.name || formatStudioHostLabel(hid)}${h.version ? ` (${h.version})` : ''}`);
      opt.value = hid;
      if (currentPreferred === hid) opt.selected = true;
      sel.append(opt);
    }
    sel.value = currentPreferred;
    sel.addEventListener('change', async () => {
      if (typeof apiPost !== 'function') return;
      try {
        const res = await apiPost('/api/studio/env', { patch: { preferredHostId: sel.value } });
        syncEnvDataOverride(state, dlg, opts, res);
        await opts.onRefreshEnvAndRail?.();
        onToast?.(t('dialogue.switched_default_engine_formatstudiohostlabel_sel_value', { format_studio_host_label: formatStudioHostLabel(sel.value) }), { tone: 'emerald' });
      } catch (err) {
        onToast?.(resolveServerMessage(err, 'dialogue.switch_default_engine_failed'), { tone: 'warn' });
      } finally {
        onRerender();
      }
    });
    hostRow.append(hostLbl, sel);
    card.append(hostRow);
  }

  if (isReadinessExpanded && dlg.credProbeMessage) {
    card.append(mk('div', dlg.credProbeMessage, isAuthOrQuotaWarn ? 'st-wb-inline-error' : 'st-muted-xs'));
  }

  return card;
}

export function renderInlinePreviewDrawer(doc, {
  state,
  dlg,
  curRepoId,
  activePreviewPath,
  activePreviewTitle = '',
  suppressAutoPreview = false,
  apiPost,
  onEnableUiPack,
  onToast,
  loadFilePreview,
  loadSheetPage,
  getComposerEl,
  onRerender,
}) {
  const { mk, badge, testBtn } = createDom(doc);
  const isAutoOnlyHidden = Boolean(dlg.previewAutoSelectedByRepo?.[curRepoId] && dlg.previewCollapsed && !dlg.previewManualOpen);
  const isAutoSuppressed = Boolean((suppressAutoPreview || isAutoOnlyHidden) && dlg.previewAutoSelectedByRepo?.[curRepoId] && !dlg.previewManualOpen);
  const isPreviewExpanded = Boolean(activePreviewPath ? (!dlg.previewCollapsed && !isAutoSuppressed) : dlg.previewManualOpen);
  const shouldShowPreviewDrawer = Boolean((activePreviewPath && !isAutoSuppressed) || dlg.previewManualOpen);
  const drawer = mk('section', null, `st-wb-subcard clean-inline-preview-drawer${!isPreviewExpanded ? ' is-compact' : ''}`);
  drawer.setAttribute('data-testid', 'clean-inline-preview-drawer');
  drawer.hidden = !shouldShowPreviewDrawer;

  const pKey = `${curRepoId}::${activePreviewPath}`;
  const pData = activePreviewPath ? dlg.previewByKey[pKey] : null;
  const ext = activePreviewPath && activePreviewPath.includes('.')
    ? `.${activePreviewPath.split('.').pop().toLowerCase()}`
    : '';
  const isSpreadsheet = ext === '.xlsx' || ext === '.xlsm';

  const pHead = mk('div', null, 'st-focus-card-head');
  const titleRow = mk('div', null, 'st-graph-controls');
  const previewHumanTitle = activePreviewPath
    ? (activePreviewTitle || humanizeDocumentBaseTitle(activePreviewPath, pData?.title || '') || activePreviewPath)
    : '';
  const previewTitleEl = mk('strong', activePreviewPath ? t('dialogue.previewhumantitle', { preview_human_title: previewHumanTitle }) : t('dialogue.file_left_file_expand'));
  if (activePreviewPath) previewTitleEl.title = t('dialogue.file_path_activepreviewpath', { active_preview_path: activePreviewPath });
  titleRow.append(
    previewTitleEl,
    ...(isSpreadsheet ? [badge(t('dialogue.sheet_ui_2067'), 'emerald')] : []),
  );
  const acts = mk('div', null, 'st-graph-controls');
  if (activePreviewPath) {
    acts.append(
      testBtn(t('dialogue.text_ui_2068'), 'dialogue-preview-cite-btn', 'st-btn st-btn-xs', () => {
        insertTokenIntoComposer(getComposerEl(), dlg, activePreviewPath);
      }),
      testBtn(t('dialogue.refresh'), 'dialogue-preview-refresh-btn', 'st-btn st-btn-xs', () => {
        delete dlg.previewByKey[pKey];
        if (isSpreadsheet) delete dlg.sheetPreviewByPath[pKey];
        loadFilePreview(activePreviewPath, { rerender: true });
        if (isSpreadsheet) loadSheetPage(activePreviewPath, 0, 20);
        onRerender();
      }),
    );
  }
  acts.append(testBtn(
    isPreviewExpanded ? t('dialogue.collapse_ui_2069') : t('dialogue.expand_ui_2070'),
    'dialogue-preview-close-btn',
    'st-btn st-btn-xs',
    () => {
      if (activePreviewPath) {
        dlg.previewCollapsed = !dlg.previewCollapsed;
      } else {
        dlg.previewManualOpen = !dlg.previewManualOpen;
      }
      onRerender();
    },
  ));
  if (activePreviewPath || isPreviewExpanded) {
    acts.append(testBtn(
      t('dialogue.close'),
      'dialogue-preview-dismiss-btn',
      'st-btn st-btn-xs',
      () => {
        delete dlg.selectedPathByRepo[curRepoId];
        dlg.selectedFile = null;
        dlg.previewDismissedByRepo[curRepoId] = true;
        dlg.previewAutoSelectedByRepo[curRepoId] = false;
        dlg.previewCollapsed = true;
        dlg.previewManualOpen = false;
        onRerender();
      },
    ));
  }
  pHead.append(titleRow, acts);
  drawer.append(pHead);

  if (!isPreviewExpanded) {
    return drawer;
  }

  const previewBody = mk('div', null, 'clean-preview-scroll');
  previewBody.setAttribute('data-testid', 'dialogue-preview-pane');
  previewBody.setAttribute('data-preserve-scroll', 'dialogue-preview-scroll');
  let rawText = '';

  if (!activePreviewPath) {
    previewBody.append(mk('p', t('dialogue.left_dir_file_dialogue_expand_readonly_progress'), 'st-muted-xs'));
  } else if (isSpreadsheet) {
    const sState = dlg.sheetPreviewByPath[pKey];
    if (!sState && typeof apiPost === 'function') {
      loadSheetPage(activePreviewPath, 0, 20);
    }
    if (!sState || sState.loading) {
      previewBody.append(mk('div', t('dialogue.in_progress_read_sheet_activepreviewpath', { active_preview_path: activePreviewPath }), 'st-muted-xs'));
    } else if (sState.error) {
      previewBody.append(mk('div', sState.error, 'st-wb-inline-error'));
    } else if (sState.data) {
      const pg = sState.data;
      const totalRows = Number(pg.totalRows) || 0;
      const totalCols = Number(pg.totalCols) || (pg.columns?.length || 0);
      const offsetRow = Number(pg.offsetRow ?? sState.offsetRow) || 0;
      const pageSize = Number(pg.pageSize ?? sState.pageSize) || 20;
      const rows = Array.isArray(pg.rows) ? pg.rows : [];
      const cols = Array.isArray(pg.columns) ? pg.columns : [];
      const startRow = rows.length > 0 ? offsetRow + 1 : 0;
      const endRow = offsetRow + rows.length;

      const metaBar = mk('div', null, 'st-focus-card-head');
      metaBar.append(
        mk('span', t('dialogue.readiness_sheet_meta', { sheet: pg.sheetName || 'Sheet1', rows: totalRows, cols: totalCols, start: startRow, end: endRow }), 'st-muted-xs st-tabular'),
        (() => {
          const navBtns = mk('div', null, 'st-graph-controls');
          const atFirst = offsetRow <= 0 || sState.loading;
          const atEnd = offsetRow + pageSize >= totalRows || sState.loading;
          navBtns.append(
            testBtn(t('dialogue.text_ui_2074'), 'clean-sheet-prev-btn', 'st-btn st-btn-xs', () => {
              loadSheetPage(activePreviewPath, Math.max(0, offsetRow - pageSize), pageSize);
            }, atFirst),
            testBtn(t('dialogue.text_ui_2075'), 'clean-sheet-next-btn', 'st-btn st-btn-xs', () => {
              loadSheetPage(activePreviewPath, offsetRow + pageSize, pageSize);
            }, atEnd),
            testBtn(t('dialogue.skip_to_row'), 'clean-sheet-last-page-btn', 'st-btn st-btn-xs', () => {
              const lastOffset = Math.max(0, totalRows - pageSize);
              loadSheetPage(activePreviewPath, lastOffset, pageSize);
            }, totalRows <= 0 || atEnd),
          );
          return navBtns;
        })(),
      );
      previewBody.append(metaBar);

      const tblWrap = mk('div', null, 'st-table-wrap');
      const tbl = mk('table', null, 'st-table');
      tbl.setAttribute('data-testid', 'clean-sheet-grid-table');
      const thead = mk('thead');
      const htr = mk('tr');
      htr.append(mk('th', t('dialogue.row')));
      const colCount = cols.length > 0
        ? cols.length
        : (rows[0]?.cells?.length || 0);
      for (let ci = 0; ci < colCount; ci += 1) {
        const cMeta = cols[ci];
        const baseColName = cMeta
          ? (cMeta.headerName || cMeta.colLetter || t('dialogue.readiness_column_default_name', { index: ci + 1 }))
          : t('dialogue.readiness_column_default_name', { index: ci + 1 });
        const hLabel = cMeta?.sensitive
          ? t('dialogue.readiness_column_sensitive_header', { name: baseColName })
          : baseColName;
        htr.append(mk('th', hLabel));
      }
      thead.append(htr);
      const tbody = mk('tbody');
      if (rows.length === 0) {
        const tr = mk('tr');
        const td = mk('td', t('dialogue.current_none_row'), 'st-muted-xs');
        td.colSpan = Math.max(1, colCount + 1);
        tr.append(td);
        tbody.append(tr);
      } else {
        for (const r of rows) {
          const tr = mk('tr');
          tr.append(mk('td', String(r.rowIndex ?? r.rowNum ?? ''), 'st-tabular'));
          const cells = Array.isArray(r.cells) ? r.cells : [];
          for (let ci = 0; ci < colCount; ci += 1) {
            tr.append(mk('td', cells[ci] !== undefined && cells[ci] !== null ? String(cells[ci]) : ''));
          }
          tbody.append(tr);
        }
      }
      tbl.append(thead, tbody);
      tblWrap.append(tbl);
      previewBody.append(tblWrap);
    }
  } else if (dlg.previewLoadingKey === pKey || !pData) {
    previewBody.append(mk('p', t('dialogue.in_progress_read_activepreviewpath', { active_preview_path: activePreviewPath }), 'st-muted-xs'));
  } else if (!pData.ok) {
    previewBody.append(mk('div', resolveServerMessage(pData, 'dialogue.none_read_file'), 'st-muted-xs'));
  } else {
    rawText = String(pData.content ?? pData.markdown ?? '');
    if (pData.binary) {
      previewBody.append(
        mk('div', t('dialogue.file_activepreviewpath_pdata_sizebytes_0_byte', { active_preview_path: activePreviewPath, size_bytes: pData.sizeBytes ?? 0 }), 'st-muted-xs'),
        mk('div', t('dialogue.security_privacy_sheet_privacy_scan_surrogate_sheet_read'), 'st-muted-xs'),
      );
    } else if (ext === '.html' || ext === '.htm' || pData.kind === 'html') {
      const frame = doc.createElement('iframe');
      frame.className = 'clean-preview-iframe';
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.title = activePreviewPath;
      frame.srcdoc = sanitizeHtmlSrcdocForPreview(rawText);
      previewBody.append(frame);
    } else if (ext === '.md' || ext === '.markdown' || pData.kind === 'markdown') {
      const mdHost = mk('div', null, 'st-md-prose');
      mountSanitizedMarkdown(mdHost, rawText, { doc });
      previewBody.append(mdHost);
    } else {
      previewBody.append(mk('pre', rawText || t('dialogue.file_ui_2083'), 'st-code-block'));
    }
    if (pData.truncated) {
      previewBody.append(mk('div', t('dialogue.file_ui_2084'), 'st-muted-xs'));
    }
  }

  drawer.append(previewBody);

  const reqPack = activePreviewPath ? getRequiredUiPackForPreview(activePreviewPath, rawText) : null;
  if (reqPack) {
    const packBar = buildInlineUiPackBar(doc, reqPack, state, apiPost, onEnableUiPack, onToast, onRerender);
    if (packBar) drawer.append(packBar);
  }
  return drawer;
}
