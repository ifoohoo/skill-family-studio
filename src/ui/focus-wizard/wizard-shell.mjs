// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-011
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU012
// @feature STU014
// @feature STU022
// @scenario S-015
// @scenario S-017
// @scenario S-019
// @scenario S-027
// 规则向导总装外壳（mountFocusWizardView）与选表防泄密/公网涉密/形态切换弹窗。

import { ARTIFACT_KINDS, getArtifactKindLabel } from '../tri-shell-state.mjs';
import { DEFAULT_MOCK_SHEETS, createDom, resolveSliceViewModel } from './shared.mjs';
import { renderChatStep, renderStepsStep } from './steps-chat-and-flow.mjs';
import { renderDecisionStep } from './step-decision.mjs';
import { renderVerifyAndActivateStep } from './step-verify-activate.mjs';

function renderSheetGuardModals(doc, slice, state, opts) {
  const { mk, badge, testBtn } = createDom(doc);
  const nodes = [];
  const modalState = opts.sheetModalState;
  if (!modalState || modalState.open === 'none') return nodes;

  const mkSheetModalBackdrop = testId => {
    const bd = mk('div', null, 'st-modal-backdrop');
    if (testId) bd.setAttribute('data-testid', testId);
    bd.addEventListener('click', ev => {
      if (ev.target === bd) {
        modalState.open = 'none';
        opts.onStateChange?.();
      }
    });
    return bd;
  };

  if (modalState.open === 'sheet_guard') {
    const sheets = Array.isArray(modalState.sheets) ? modalState.sheets : DEFAULT_MOCK_SHEETS;
    const backdrop = mkSheetModalBackdrop('sheet-guard-modal');
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.append(
      mk('h3', '先选定要读取的工作表（防泄密保护）', 'st-focus-h3'),
      mk('p', '系统只读工作簿目录。未勾选的工作表将保持 0 字节读取，绝不打开单元格内容。', 'st-muted-xs'),
    );
    const listWrap = mk('div', null, 'st-sheet-list');
    sheets.forEach((sh, idx) => {
      const row = mk('label', null, 'st-sheet-row');
      const left = mk('span', null, 'st-focus-title-row');
      const cb = mk('input');
      cb.type = 'checkbox';
      cb.checked = Boolean(sh.checked);
      cb.setAttribute('data-testid', `sheet-guard-checkbox-${idx}`);
      cb.addEventListener('change', () => {
        sh.checked = Boolean(cb.checked);
        opts.onStateChange?.();
      });
      left.append(cb, mk('strong', sh.sheetName || sh.name));
      row.append(
        left,
        badge(sh.checked ? '仅读已选工作表' : '0 字节读取（完全不打开）', sh.checked ? 'indigo' : 'zinc'),
      );
      listWrap.append(row);
    });
    modal.append(listWrap);
    const actions = mk('div', null, 'st-modal-actions');
    actions.append(
      testBtn('取消（一字不读）', 'sheet-guard-cancel-btn', 'st-btn', () => {
        modalState.open = 'none';
        opts.onToast?.('已取消读取，全部工作表保持 0 字节未打开', { tone: 'zinc' });
        opts.onStateChange?.();
      }),
      testBtn('确认读取已选工作表', 'sheet-guard-confirm-btn', 'st-btn st-btn-primary', async () => {
        const chosen = sheets.filter(s => s.checked);
        if (!chosen.length) {
          opts.onToast?.('请至少勾选一张工作表，或点击取消', { tone: 'warn' });
          return;
        }
        const securityTier = opts.navState?.securityTier || state?.securityTier || 'public';
        const hasSensitive = chosen.some(s => s.sensitive);
        if (securityTier === 'public' && hasSensitive) {
          modalState.open = 'public_sensitive';
          opts.onStateChange?.();
          return;
        }
        if (slice) {
          slice.sampleSourceMeta = {
            fileName: modalState.fileName || '样本工作簿.xlsx',
            selectedSheets: chosen.map(s => s.sheetName || s.name),
            usedSurrogate: false,
            scannedAt: new Date().toISOString(),
          };
          slice.draftDirty = true;
        }
        modalState.open = 'none';
        opts.onToast?.(`内网安全模式：已读取 ${chosen.map(s => s.sheetName || s.name).join('、')}，未选表 0 字节读取`, { tone: 'emerald' });
        opts.onStateChange?.();
      }),
    );
    modal.append(actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  } else if (modalState.open === 'public_sensitive') {
    const backdrop = mkSheetModalBackdrop('public-sensitive-alert-modal');
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.append(
      badge('公网模型涉密提醒', 'rose'),
      mk('h3', '检测到金额/账号/底价等敏感列，已拦截原件发往外部公网模型', 'st-focus-h3'),
      mk('p', '系统已按原表结构生成保留计算勾稽关系的仿真替身数字表，真实原件仅留在您的本机保险箱：', 'st-muted-xs'),
      (() => {
        const box = mk('div', null, 'st-focus-subpanel');
        box.append(
          mk('div', '报销人：替换虚构代号 → 员工A / 员工B', 'st-muted-xs'),
          mk('div', '收款卡号：自动掩码 → 622200******0001', 'st-muted-xs'),
          mk('div', '金额勾稽：仿真替身数字 1,480.00 + 920.00 = 2,400.00（主表合计 = 明细之和）', 'st-muted-xs'),
        );
        return box;
      })(),
    );
    const actions = mk('div', null, 'st-modal-actions');
    actions.append(
      mk('button', '改用公司内网私密模型', 'st-btn'),
      testBtn('用仿真替身数字表试做', 'public-surrogate-confirm-btn', 'st-btn st-btn-primary', () => {
        const chosen = (modalState.sheets || DEFAULT_MOCK_SHEETS).filter(s => s.checked);
        if (slice) {
          slice.sampleSourceMeta = {
            fileName: modalState.fileName || '样本工作簿.xlsx',
            selectedSheets: chosen.map(s => s.sheetName || s.name),
            usedSurrogate: true,
            scannedAt: new Date().toISOString(),
          };
          slice.chatMessages = [
            ...(slice.chatMessages || []),
            {
              id: `sys-${Date.now()}`,
              role: 'assistant',
              text: '已生成仿真替身数字供外部公网模型推演规则，真实底价与银行卡号留在本机保险箱。',
              createdAt: new Date().toISOString(),
            },
          ];
          slice.draftDirty = true;
        }
        modalState.open = 'none';
        opts.onToast?.('已启用仿真替身数字表试做，敏感原件零出境', { tone: 'emerald' });
        opts.onStateChange?.();
      }),
    );
    actions.children[0].type = 'button';
    actions.children[0].addEventListener('click', () => {
      modalState.open = 'none';
      opts.onSwitchSecurityTier?.('intranet');
      opts.onStateChange?.();
    });
    modal.append(actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  } else if (modalState.open === 'switch_kind') {
    const backdrop = mkSheetModalBackdrop(null);
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.append(
      mk('h3', '无损切换能力形态', 'st-focus-h3'),
      mk('p', '您的历史对话材料与「已人工锁定措辞」红线将 100% 保留，仅切换最贴合目标的交付载体：', 'st-muted-xs'),
    );
    const listWrap = mk('div', null, 'st-modal-kind-list');
    for (const kind of ARTIFACT_KINDS) {
      const btn = mk('button', `${getArtifactKindLabel(kind)}${slice?.artifactKind === kind ? '（当前）' : ''}`, 'st-btn');
      btn.type = 'button';
      btn.addEventListener('click', () => {
        modalState.open = 'none';
        opts.onSwitchSliceKind?.(kind);
      });
      listWrap.append(btn);
    }
    const actions = mk('div', null, 'st-modal-actions');
    const cancelBtn = mk('button', '暂不切换', 'st-btn');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => { modalState.open = 'none'; opts.onStateChange?.(); });
    actions.append(cancelBtn);
    modal.append(listWrap, actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  }
  return nodes;
}

export function mountFocusWizardView(host, opts = {}) {
  if (!host) return;
  const {
    doc = document,
    state = {},
    navState = null,
    writable = true,
    onStateChange = () => {},
    onCopyText = null,
    onSwitchToArchitect = null,
    onResetWizard = null,
    onDiscardSliceDraft = null,
    onToast = null,
  } = opts;
  const { mk, badge, testBtn } = createDom(doc);
  host.replaceChildren();

  const isLockedConsumer = navState?.consumerLockMode === 'locked_consumer';
  const { slice, view } = resolveSliceViewModel(state, navState);

  if (!opts.sheetModalState) {
    if (!state._v1SheetModalState) {
      state._v1SheetModalState = { open: 'none', sheets: DEFAULT_MOCK_SHEETS.map(s => ({ ...s })), fileName: '2026差旅样本.xlsx' };
    }
    opts = { ...opts, sheetModalState: state._v1SheetModalState };
  }
  if (!opts.onOpenSheetGuard) {
    opts.onOpenSheetGuard = file => {
      opts.sheetModalState.fileName = file?.name || '2026差旅样本.xlsx';
      opts.sheetModalState.sheets = DEFAULT_MOCK_SHEETS.map(s => ({ ...s }));
      opts.sheetModalState.open = 'sheet_guard';
      onStateChange();
    };
  }

  const shell = mk('div', null, 'st-focus-shell');

  const subBar = mk('div', null, 'st-focus-subbar');
  const leftMeta = mk('div', null, 'st-focus-title-row');
  const activeName = slice?.displayName || view.envState?.activeProjectName || view.focusDistilled?.title || '未命名技能草稿';
  leftMeta.append(
    badge(getArtifactKindLabel(slice?.artifactKind || 'skill_assistant'), 'indigo'),
    mk('span', `当前模块：${activeName}`, 'st-muted-xs'),
  );
  if (slice?.carrierDetachedFromSkillRepo) {
    leftMeta.append(badge('已脱离技能载体，仅保留备忘说明', 'zinc'));
  }

  const rightControls = mk('div', null, 'st-focus-title-row');
  if (navState || opts.enableV1SliceActions) {
    rightControls.append(
      testBtn('切换形态', 'wizard-switch-kind-btn', 'st-btn st-btn-xs', () => {
        if (isLockedConsumer) return;
        opts.sheetModalState.open = 'switch_kind';
        onStateChange();
      }, isLockedConsumer || !writable),
      testBtn('仅放弃本模块修改', 'wizard-discard-slice-draft-btn', 'st-btn st-btn-xs', () => {
        if (isLockedConsumer) return;
        if (typeof onDiscardSliceDraft === 'function') onDiscardSliceDraft(slice?.sliceId);
        else {
          onResetWizard?.();
        }
      }, isLockedConsumer || !writable),
    );
  }

  const advWrap = mk('div', null, 'st-focus-adv-wrap');
  const advBtn = mk('button', '⋯ 高级选项', 'st-btn st-btn-xs');
  advBtn.type = 'button';
  advBtn.id = 'st-focus-adv-menu-btn';
  advBtn.setAttribute('aria-expanded', String(Boolean(view.focusAdvancedMenuOpen)));
  advBtn.addEventListener('click', () => {
    view.focusAdvancedMenuOpen = !view.focusAdvancedMenuOpen;
    onStateChange();
  });
  advWrap.append(advBtn);

  if (view.focusAdvancedMenuOpen) {
    const menu = mk('div', null, 'st-focus-adv-menu');
    menu.id = 'st-focus-adv-menu';

    if (writable && !isLockedConsumer) {
      const dispatchBtn = mk('button', '发起实时智能体会话', 'st-focus-adv-item');
      dispatchBtn.type = 'button';
      dispatchBtn.setAttribute('data-dispatch', 'think');
      dispatchBtn.setAttribute('data-testid', 'focus-adv-dispatch-session-btn');
      dispatchBtn.addEventListener('click', () => {
        view.focusAdvancedMenuOpen = false;
        const targetWin = doc?.defaultView || (typeof window !== 'undefined' ? window : globalThis);
        if (typeof targetWin?.dispatchEvent === 'function') {
          const EvCtor = targetWin.CustomEvent || globalThis.CustomEvent;
          if (typeof EvCtor === 'function') {
            targetWin.dispatchEvent(new EvCtor('studio:open-anchor-session', {
              detail: {
                dispatchTier: 'think',
                prompt: view.focusDistilled?.idePrompt || view.focusDecisionCard?.idePrompt || '请帮我梳理当前项目的执行步骤与边界条件。',
                title: '规则向导协同探讨',
              },
            }));
          }
        }
        onStateChange();
      });
      menu.append(dispatchBtn);
    }

    const archBtn = mk('button', '展开开发者详情 (⌘E)', 'st-focus-adv-item');
    archBtn.type = 'button';
    archBtn.addEventListener('click', () => {
      view.focusAdvancedMenuOpen = false;
      onSwitchToArchitect?.();
    });

    const resetBtn = mk('button', '重新开始当前模块', 'st-focus-adv-item');
    resetBtn.type = 'button';
    resetBtn.disabled = Boolean(isLockedConsumer);
    resetBtn.addEventListener('click', () => {
      view.focusAdvancedMenuOpen = false;
      onResetWizard?.();
    });

    menu.append(archBtn, resetBtn);
    advWrap.append(menu);
  }
  rightControls.append(advWrap);

  subBar.append(leftMeta, rightControls);
  shell.append(subBar);

  if (isLockedConsumer) {
    const lockNotice = mk('div', null, 'st-notice-banner is-warn');
    lockNotice.append(
      mk('span', '规则说明（已锁定）：同事分享的锁定规则不可修改，您可以直接去「日常运行」干活或导出错题复核本反馈。'),
      (() => {
        const goBtn = mk('button', '前往日常运行', 'st-btn st-btn-primary st-btn-xs');
        goBtn.type = 'button';
        goBtn.addEventListener('click', () => opts.onSwitchTriView?.('run'));
        return goBtn;
      })(),
    );
    shell.append(lockNotice);
  }

  if (slice?.runStatus === 'interrupted') {
    const intNotice = mk('div', null, 'st-notice-banner is-danger');
    intNotice.setAttribute('data-testid', 'interrupted-recovery-card');
    intNotice.append(
      mk('span', '上次后台处理意外中断，已为您保留最近检查点与已锁定红线（无残留后台进程）。'),
      (() => {
        const recBtn = mk('button', '从最近检查点继续', 'st-btn st-btn-primary st-btn-xs');
        recBtn.type = 'button';
        recBtn.setAttribute('data-testid', 'interrupted-resume-btn');
        recBtn.addEventListener('click', async () => {
          slice.runStatus = 'idle';
          await opts.onFlushSave?.();
          onToast?.('已从最近检查点恢复就绪状态', { tone: 'emerald' });
          onStateChange();
        });
        return recBtn;
      })(),
    );
    shell.append(intNotice);
  }

  if (view.focusError) {
    shell.append(mk('div', view.focusError, 'st-focus-inline-error'));
  }

  const enrichedOpts = { ...opts, writable, isLockedConsumer, onStateChange, onCopyText, onToast };
  const step = view.focusStep || 'chat';
  if (step === 'steps') {
    shell.append(renderStepsStep(doc, view, slice, enrichedOpts));
  } else if (step === 'decision') {
    shell.append(renderDecisionStep(doc, view, slice, enrichedOpts));
  } else if (step === 'verify' || step === 'activate') {
    shell.append(renderVerifyAndActivateStep(doc, view, slice, enrichedOpts));
  } else {
    shell.append(renderChatStep(doc, view, slice, enrichedOpts));
  }

  for (const modalNode of renderSheetGuardModals(doc, slice, state, enrichedOpts)) {
    shell.append(modalNode);
  }

  host.append(shell);
}
