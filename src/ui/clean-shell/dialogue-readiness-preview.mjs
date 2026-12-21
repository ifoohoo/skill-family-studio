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
  titleWrap.append(mk('strong', '环境与工作流扩展就绪检查'));
  if (isZeroEngine) {
    titleWrap.append(badge('未检测到可用执行引擎', 'amber', { withDot: true }));
  } else if (isMissingOptionalExtensions) {
    const missPlugAll = (pluginClosure?.plugins || []).filter(p => !p.ok);
    const missCompAll = (pluginClosure?.companionClis || []).filter(c => !c.available);
    const missCount = missPlugAll.length + missCompAll.length || Number(pluginClosure?.requiredMissingCount || 0) + Number(pluginClosure?.companionMissingCount || 0) || 1;
    titleWrap.append(
      badge(`已连上 ${formatStudioHostLabel(pluginClosure?.hostId || availableCliHosts[0]?.hostId)}`, 'emerald', { withDot: true }),
      badge(`有 ${missCount} 项推荐工作流扩展可按需补装（不影响对话与测试）`, 'zinc'),
    );
  } else if (isAuthOrQuotaWarn) {
    titleWrap.append(badge('环境探查异常待核查', 'amber', { withDot: true }));
  } else if (isSingleCli) {
    titleWrap.append(badge(`已就绪 1 个智能体（${formatStudioHostLabel(availableCliHosts[0]?.hostId || availableCliHosts[0]?.id)}）`, 'indigo', { withDot: true }));
  } else {
    titleWrap.append(badge(`多智能体池就绪 (${availableCliHosts.length} 个可用)`, 'emerald', { withDot: true }));
  }

  const headBtns = mk('div', null, 'st-graph-controls');
  if (isReadinessExpanded) {
    headBtns.append(testBtn(
      dlg.envRecheckBusy ? '重检中…' : (isZeroEngine ? '↻ 重新检测执行引擎' : '↻ 重新检测'),
      'clean-recheck-agents-btn',
      `st-btn st-btn-xs${dlg.envRecheckBusy ? ' is-loading' : ''}`,
      async () => {
        if (typeof apiPost !== 'function' || dlg.envRecheckBusy) return;
        dlg.envRecheckBusy = true;
        onRerender();
        try {
          const res = await apiPost('/api/studio/agents/recheck', {});
          syncEnvDataOverride(state, dlg, opts, res);
          dlg.credProbeMessage = '已完成本机智能体与工作流扩展复检。';
          await opts.onRefreshEnvAndRail?.();
          onToast?.(dlg.credProbeMessage, { tone: 'emerald' });
        } catch (err) {
          dlg.credProbeMessage = err?.message || '重新检测环境失败';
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
      ? (isReadinessExpanded ? '收起 ▴' : '查看环境状态 ▾')
      : (isMissingOptionalExtensions
        ? (isReadinessExpanded ? '收起 ▴' : '查看可选扩展 ▾')
        : (isReadinessExpanded ? '收起设置 ▴' : '展开环境设置 ▾'));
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
        mk('strong', '未检测到可用执行引擎（尚未发现已安装的智能体引擎）'),
        mk(
          'div',
          hasPendingConfirmPlan
            ? '请核对下方官方白名单与目标安装目录；经你确认后才会联网安装到本机命令目录，全程不修改当前项目文件夹内的任何文档与代码。'
            : '请先安装 Claude Code、Codex、Kimi Code 或 DeepSeek Harness 里的任意一个。你可点击下方「一键安装缺失组件」预览官方白名单与目标目录，经你确认后联网安装到本机命令目录，全程不修改当前项目文件夹内的任何文档与代码；装好后点「重新检测」即可开始使用。',
          'st-muted-xs',
        ),
      );
    } else {
      const hostLabel = formatStudioHostLabel(pluginClosure?.hostId || availableCliHosts[0]?.hostId);
      const missPlug = (pluginClosure?.plugins || []).filter(p => !p.ok);
      const missComp = (pluginClosure?.companionClis || []).filter(c => !c.available);
      const formatPlugMissingReason = reason => {
        if (reason === 'disabled') return '已安装但被禁用';
        if (reason === 'other_project_scope') return '仅安装在其他项目作用域';
        if (reason === 'broken_install_path') return '安装目录已失效';
        return '尚未安装';
      };
      guide.append(
        mk('strong', `已连上 ${hostLabel}，尚有 ${missPlug.length + missComp.length} 项推荐工作流扩展（可选，不阻断当前使用）`),
        mk(
          'div',
          hasPendingConfirmPlan
            ? '请核对下方官方白名单与目标安装目录；仅本次联网拉取至本机命令目录或智能体插件目录，全程不修改当前项目文件夹内的任何项目文件。'
            : '用于进阶需求对齐与自动签收（可按需点「查看并安装推荐扩展」先看清单再决定，绝不改动任何项目文件）。',
          'st-muted-xs',
        ),
      );
      if (!hasPendingConfirmPlan) {
        // 与 buildSetupInstallPlan 保持完全一致顺序：先配套命令行工具，再工作流扩展
        const missList = mk('div', null, 'st-setup-missing-list');
        for (const c of missComp) {
          const row = mk('div', `${c.displayName}（命令未装）`, 'st-muted-xs');
          row.dataset.companionBin = c.bin;
          missList.append(row);
        }
        for (const p of missPlug) {
          const reasonShort = p.missingReason ? formatPlugMissingReason(p.missingReason) : '未装';
          const row = mk('div', `${p.displayName}（${reasonShort === '尚未安装' ? '未装' : reasonShort}）`, 'st-muted-xs');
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
      fbFoldEl.append(mk('summary', '离线或安装失败？查看手动方式'));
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
          for (const [cid, lbl] of [['claude-code', 'Claude Code（一键安装）'], ['codex', 'Codex（一键安装）']]) {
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
            ? '正在生成安装清单…'
            : (instState.running ? '正在安装中…' : (isZeroEngine ? '一键安装缺失组件' : '查看并安装推荐扩展')),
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
                onToast?.(planRes?.summary || '必需组件已全部就绪，无需额外安装。', { tone: 'emerald' });
              }
            } catch (err) {
              instState.error = err?.message || '生成安装清单失败';
              onToast?.(instState.error, { tone: 'warn' });
            } finally {
              instState.planLoading = false;
              onRerender();
            }
          },
          instState.planLoading || instState.running,
        ));
        if (instState.running) {
          actRow.append(testBtn('取消安装', 'setup-install-abort-btn', 'st-btn st-btn-xs', async () => {
            try {
              const cRes = await apiPost('/api/studio/setup/install/cancel', {});
              instState.status = cRes;
              instState.running = false;
              onRerender();
            } catch (err) {
              instState.error = err?.message || '取消安装请求失败，请稍后重试';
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
        confirmBox.append(mk('strong', '确认安装以下官方白名单组件（仅本次联网拉取）'));
        for (const item of instState.plan.items) {
          const r = mk('div', `• ${item.displayName}（来源：${item.sourceLabel}；目录：${item.targetSummary}）`, 'st-muted-xs');
          r.dataset.installItemId = item.itemId;
          confirmBox.append(r);
          if (item.postInstallNote) {
            confirmBox.append(mk('div', `提示：${item.postInstallNote}`, 'st-muted-xs'));
          }
        }
        const cBtns = mk('div', null, 'st-graph-controls');
        cBtns.append(
          testBtn('确认并开始安装', 'setup-install-confirm-btn', 'st-btn st-btn-xs st-btn-install-cta', async () => {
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
                      onToast?.('缺失组件已全部安装并复检通过', { tone: 'emerald' });
                    } else if (st.state === 'failed') {
                      const failedItems = (st.items || []).filter(it => it.status === 'failed');
                      const firstReason = failedItems[0]?.errorMessage || failedItems[0]?.errorCode || '请展开下方手动方式或检查网络代理';
                      instState.error = `安装未全部成功（${failedItems.length} 项失败）：${firstReason}`;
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
              instState.error = err?.message || '启动安装失败';
              onRerender();
            }
          }),
          testBtn('取消', 'setup-install-cancel-plan-btn', 'st-btn st-btn-xs', () => {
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
            ? '已完成'
            : (it.status === 'running' ? '安装中…' : (it.status === 'failed' ? `失败：${it.errorMessage || it.errorCode || '请查看手动方式'}` : '排队中'));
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
      '当前仅检测到 1 个可用智能体。同模型自审不计入独立审阅门禁，建议再安装第二个受支持智能体以支持异构独立复核。',
      'st-notice-banner is-warn',
    ));
  }

  if (isReadinessExpanded && availableCliHosts.length > 0 && (!isMissingOptionalExtensions || Boolean(dlg.readinessExpanded))) {
    const hostRow = mk('div', null, 'st-graph-controls');
    const hostLbl = mk('span', '默认主执行者：', 'st-muted-xs');
    const sel = mk('select', null, 'st-select');
    sel.style.maxWidth = '260px';
    sel.setAttribute('data-testid', 'clean-preferred-host-select');
    const currentPreferred = envData?.preferredHostId || 'auto';

    const autoOpt = mk('option', '自动选择可用执行引擎');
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
        onToast?.(`已切换默认主执行引擎为 ${formatStudioHostLabel(sel.value)}`, { tone: 'emerald' });
      } catch (err) {
        onToast?.(err?.message || '切换默认主执行引擎失败', { tone: 'warn' });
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
  const previewTitleEl = mk('strong', activePreviewPath ? `内联预览：${previewHumanTitle}` : '内联文件预览（点选左侧文件即可展开）');
  if (activePreviewPath) previewTitleEl.title = `文件路径：${activePreviewPath}`;
  titleRow.append(
    previewTitleEl,
    ...(isSpreadsheet ? [badge('流式表格分页', 'emerald')] : []),
  );
  const acts = mk('div', null, 'st-graph-controls');
  if (activePreviewPath) {
    acts.append(
      testBtn('@引用', 'dialogue-preview-cite-btn', 'st-btn st-btn-xs', () => {
        insertTokenIntoComposer(getComposerEl(), dlg, activePreviewPath);
      }),
      testBtn('刷新', 'dialogue-preview-refresh-btn', 'st-btn st-btn-xs', () => {
        delete dlg.previewByKey[pKey];
        if (isSpreadsheet) delete dlg.sheetPreviewByPath[pKey];
        loadFilePreview(activePreviewPath, { rerender: true });
        if (isSpreadsheet) loadSheetPage(activePreviewPath, 0, 20);
        onRerender();
      }),
    );
  }
  acts.append(testBtn(
    isPreviewExpanded ? '收起预览 ▴' : '展开预览 ▾',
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
      '关闭预览',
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
    previewBody.append(mk('p', '从左侧目录树点选任意文件，即可在对话区内联展开只读预览（绝不挤压右侧进度树）。', 'st-muted-xs'));
  } else if (isSpreadsheet) {
    const sState = dlg.sheetPreviewByPath[pKey];
    if (!sState && typeof apiPost === 'function') {
      loadSheetPage(activePreviewPath, 0, 20);
    }
    if (!sState || sState.loading) {
      previewBody.append(mk('div', `正在流式分页读取工作表 ${activePreviewPath}…`, 'st-muted-xs'));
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
        mk('span', `工作表：${pg.sheetName || 'Sheet1'} | 共 ${totalRows} 行 × ${totalCols} 列 | 当前第 ${startRow}–${endRow} 行`, 'st-muted-xs st-tabular'),
        (() => {
          const navBtns = mk('div', null, 'st-graph-controls');
          const atFirst = offsetRow <= 0 || sState.loading;
          const atEnd = offsetRow + pageSize >= totalRows || sState.loading;
          navBtns.append(
            testBtn('◀ 上一页', 'clean-sheet-prev-btn', 'st-btn st-btn-xs', () => {
              loadSheetPage(activePreviewPath, Math.max(0, offsetRow - pageSize), pageSize);
            }, atFirst),
            testBtn('下一页 ▶', 'clean-sheet-next-btn', 'st-btn st-btn-xs', () => {
              loadSheetPage(activePreviewPath, offsetRow + pageSize, pageSize);
            }, atEnd),
            testBtn('跳至末行', 'clean-sheet-last-page-btn', 'st-btn st-btn-xs', () => {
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
      htr.append(mk('th', '行号'));
      const colCount = cols.length > 0
        ? cols.length
        : (rows[0]?.cells?.length || 0);
      for (let ci = 0; ci < colCount; ci += 1) {
        const cMeta = cols[ci];
        const hLabel = cMeta ? `${cMeta.headerName || cMeta.colLetter || `列${ci + 1}`}${cMeta.sensitive ? '（高敏）' : ''}` : `列${ci + 1}`;
        htr.append(mk('th', hLabel));
      }
      thead.append(htr);
      const tbody = mk('tbody');
      if (rows.length === 0) {
        const tr = mk('tr');
        const td = mk('td', '当前分页暂无数据行。', 'st-muted-xs');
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
    previewBody.append(mk('p', `正在读取 ${activePreviewPath}…`, 'st-muted-xs'));
  } else if (!pData.ok) {
    previewBody.append(mk('div', pData.error || '暂时无法读取该文件内容。', 'st-muted-xs'));
  } else {
    rawText = String(pData.content ?? pData.markdown ?? '');
    if (pData.binary) {
      previewBody.append(
        mk('div', `二进制数据文件：${activePreviewPath}（体积 ${pData.sizeBytes ?? 0} 字节）`, 'st-muted-xs'),
        mk('div', '为保障工作区安全与隐私防泄密，请使用上方「表格隐私扫描与替身」按工作表勾选读取。', 'st-muted-xs'),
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
      previewBody.append(mk('pre', rawText || '(空文件)', 'st-code-block'));
    }
    if (pData.truncated) {
      previewBody.append(mk('div', '提示：文件体积较大，已截断展示前置预览片段。', 'st-muted-xs'));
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
