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

import { t, formatList } from '../../i18n.mjs';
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
      mk('h3', t('wizard_env.read_sheet_protect'), 'st-focus-h3'),
      mk('p', t('wizard_env.readonly_workbook_dir_sheet_keep_0_byte_read_open_cell'), 'st-muted-xs'),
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
        badge(sh.checked ? t('wizard_env.selected_sheet') : t('wizard_env.x_0_byte_read_open'), sh.checked ? 'indigo' : 'zinc'),
      );
      listWrap.append(row);
    });
    modal.append(listWrap);
    const actions = mk('div', null, 'st-modal-actions');
    actions.append(
      testBtn(t('wizard_env.cancel'), 'sheet-guard-cancel-btn', 'st-btn', () => {
        modalState.open = 'none';
        opts.onToast?.(t('wizard_env.cancel_read_all_sheet_keep_0_byte_open'), { tone: 'zinc' });
        opts.onStateChange?.();
      }),
      testBtn(t('wizard_env.confirm_read_selected_sheet'), 'sheet-guard-confirm-btn', 'st-btn st-btn-primary', async () => {
        const chosen = sheets.filter(s => s.checked);
        if (!chosen.length) {
          opts.onToast?.(t('wizard_env.sheet_cancel'), { tone: 'warn' });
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
            fileName: modalState.fileName || t('wizard_env.sample_workbook_xlsx'),
            selectedSheets: chosen.map(s => s.sheetName || s.name),
            usedSurrogate: false,
            scannedAt: new Date().toISOString(),
          };
          slice.draftDirty = true;
        }
        modalState.open = 'none';
        opts.onToast?.(t('wizard_env.intranet_mode_sheets_loaded', { sheets: formatList(chosen.map(s => s.sheetName || s.name)) }), { tone: 'emerald' });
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
      badge(t('wizard_env.public_model'), 'rose'),
      mk('h3', t('wizard_env.amount_sensitive_column_intercept_original_public_model'), 'st-focus-h3'),
      mk('p', t('wizard_env.generate_retained_simulate_surrogate_original'), 'st-muted-xs'),
      (() => {
        const box = mk('div', null, 'st-focus-subpanel');
        box.append(
          mk('div', t('wizard_env.a_b'), 'st-muted-xs'),
          mk('div', t('wizard_env.auto_622200_0001'), 'st-muted-xs'),
          mk('div', t('wizard_env.amount_simulate_surrogate_1_480_00_920_00_2_400_00'), 'st-muted-xs'),
        );
        return box;
      })(),
    );
    const actions = mk('div', null, 'st-modal-actions');
    actions.append(
      mk('button', t('wizard_env.company_intranet_private_model'), 'st-btn'),
      testBtn(t('wizard_env.simulate_surrogate'), 'public-surrogate-confirm-btn', 'st-btn st-btn-primary', () => {
        const chosen = (modalState.sheets || DEFAULT_MOCK_SHEETS).filter(s => s.checked);
        if (slice) {
          slice.sampleSourceMeta = {
            fileName: modalState.fileName || t('wizard_env.sample_workbook_xlsx'),
            selectedSheets: chosen.map(s => s.sheetName || s.name),
            usedSurrogate: true,
            scannedAt: new Date().toISOString(),
          };
          slice.chatMessages = [
            ...(slice.chatMessages || []),
            {
              id: `sys-${Date.now()}`,
              role: 'assistant',
              text: t('wizard_env.generated_simulate_surrogate_public_model_rule_row'),
              createdAt: new Date().toISOString(),
            },
          ];
          slice.draftDirty = true;
        }
        modalState.open = 'none';
        opts.onToast?.(t('wizard_env.enabled_simulate_surrogate_sensitive_original'), { tone: 'emerald' });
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
      mk('h3', t('wizard_env.none_switch_capability'), 'st-focus-h3'),
      mk('p', t('wizard_env.history_dialogue_manually_locked_retained_switch_delivery'), 'st-muted-xs'),
    );
    const listWrap = mk('div', null, 'st-modal-kind-list');
    for (const kind of ARTIFACT_KINDS) {
      const btn = mk('button', `${getArtifactKindLabel(kind)}${slice?.artifactKind === kind ? t('wizard_env.current') : ''}`, 'st-btn');
      btn.type = 'button';
      btn.addEventListener('click', () => {
        modalState.open = 'none';
        opts.onSwitchSliceKind?.(kind);
      });
      listWrap.append(btn);
    }
    const actions = mk('div', null, 'st-modal-actions');
    const cancelBtn = mk('button', t('wizard_env.switch_ui_4092'), 'st-btn');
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
      state._v1SheetModalState = { open: 'none', sheets: DEFAULT_MOCK_SHEETS.map(s => ({ ...s })), fileName: t('wizard_env.x_2026_sample_xlsx') };
    }
    opts = { ...opts, sheetModalState: state._v1SheetModalState };
  }
  if (!opts.onOpenSheetGuard) {
    opts.onOpenSheetGuard = file => {
      opts.sheetModalState.fileName = file?.name || t('wizard_env.x_2026_sample_xlsx');
      opts.sheetModalState.sheets = DEFAULT_MOCK_SHEETS.map(s => ({ ...s }));
      opts.sheetModalState.open = 'sheet_guard';
      onStateChange();
    };
  }

  const shell = mk('div', null, 'st-focus-shell');

  const subBar = mk('div', null, 'st-focus-subbar');
  const leftMeta = mk('div', null, 'st-focus-title-row');
  const activeName = slice?.displayName || view.envState?.activeProjectName || view.focusDistilled?.title || t('wizard_env.unnamed_skill_draft');
  leftMeta.append(
    badge(getArtifactKindLabel(slice?.artifactKind || 'skill_assistant'), 'indigo'),
    mk('span', t('wizard_env.current_module_activename', { active_name: activeName }), 'st-muted-xs'),
  );
  if (slice?.carrierDetachedFromSkillRepo) {
    leftMeta.append(badge(t('wizard_env.skill_retained_note'), 'zinc'));
  }

  const rightControls = mk('div', null, 'st-focus-title-row');
  if (navState || opts.enableV1SliceActions) {
    rightControls.append(
      testBtn(t('wizard_env.switch_ui_4097'), 'wizard-switch-kind-btn', 'st-btn st-btn-xs', () => {
        if (isLockedConsumer) return;
        opts.sheetModalState.open = 'switch_kind';
        onStateChange();
      }, isLockedConsumer || !writable),
      testBtn(t('wizard_env.discard_module_change'), 'wizard-discard-slice-draft-btn', 'st-btn st-btn-xs', () => {
        if (isLockedConsumer) return;
        if (typeof onDiscardSliceDraft === 'function') onDiscardSliceDraft(slice?.sliceId);
        else {
          onResetWizard?.();
        }
      }, isLockedConsumer || !writable),
    );
  }

  const advWrap = mk('div', null, 'st-focus-adv-wrap');
  const advBtn = mk('button', t('wizard_env.item'), 'st-btn st-btn-xs');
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
      const dispatchBtn = mk('button', t('wizard_env.agent_session'), 'st-focus-adv-item');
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
                prompt: view.focusDistilled?.idePrompt || view.focusDecisionCard?.idePrompt || t('wizard_env.current_project_row_step_boundary_item_count'),
                title: t('wizard_env.rule_wizard_collab'),
              },
            }));
          }
        }
        onStateChange();
      });
      menu.append(dispatchBtn);
    }

    const archBtn = mk('button', t('wizard_env.expand_dev_details_e'), 'st-focus-adv-item');
    archBtn.type = 'button';
    archBtn.addEventListener('click', () => {
      view.focusAdvancedMenuOpen = false;
      onSwitchToArchitect?.();
    });

    const resetBtn = mk('button', t('wizard_env.start_current_module'), 'st-focus-adv-item');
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
      mk('span', t('wizard_env.rule_note_locked_colleague_lock_rule_change_run_export_review')),
      (() => {
        const goBtn = mk('button', t('wizard_env.go_run'), 'st-btn st-btn-primary st-btn-xs');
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
      mk('span', t('wizard_env.background_change_count_interrupt_retained_checkpoint_locked_none_background')),
      (() => {
        const recBtn = mk('button', t('wizard_env.checkpoint_continue'), 'st-btn st-btn-primary st-btn-xs');
        recBtn.type = 'button';
        recBtn.setAttribute('data-testid', 'interrupted-resume-btn');
        recBtn.addEventListener('click', async () => {
          slice.runStatus = 'idle';
          await opts.onFlushSave?.();
          onToast?.(t('wizard_env.checkpoint_restore_ready_status'), { tone: 'emerald' });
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
