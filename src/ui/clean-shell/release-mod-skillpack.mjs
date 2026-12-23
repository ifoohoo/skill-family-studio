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
// 离线试用分享包导出、运行期大模型依赖声明与本机智能体客户端同步卡片

import { t, resolveServerMessage } from '../../i18n.mjs';
import { formatEntityHoverTooltip } from '../../human-semantic-summary.mjs';
import { applyOptimisticRuntimeLlmToLifecycleProgress } from './release-runtime-llm-helpers.mjs';
import { getReleaseSkillpackState } from './state-tree-core.mjs';

export function renderReleaseSkillpackCard({
  mk,
  badge,
  testBtn,
  state,
  relState,
  repo,
  curRepoId,
  defaultSliceId,
  selectedRuntimeLlm,
  promoteBlockedAny,
  writable,
  apiPost,
  onToast,
  opts,
  remountReleaseIfActive,
}) {
  const packCard = mk('section', null, 'st-card st-wb-panel-card');
  packCard.setAttribute('data-testid', 'clean-skillpack-card');
  const pHead = mk('div', null, 'st-focus-card-head');
  pHead.append(
    mk('strong', t('release.export_offline_trial_skillpack_sync_local_client')),
    badge(
      promoteBlockedAny
        ? t('release.local_preflight_trial_release_gate_sync_local_client')
        : t('release.auto_exclude_private_credential_acceptance_draft'),
      promoteBlockedAny ? 'zinc' : 'emerald',
    ),
  );
  packCard.append(pHead);

  const envDataForRel = opts.envState || state?.env || state?.envState || null;
  const envPreForRel = envDataForRel?.preEntryReadiness || null;
  const hasAvailableLocalCli = envPreForRel
    ? Boolean(envPreForRel.hasAvailableCli)
    : Boolean(Array.isArray(envDataForRel?.availableHosts) && envDataForRel.availableHosts.some(h => h && h.available));

  const llmDeclBox = mk('div', null, 'st-wb-subcard st-focus-stack');
  llmDeclBox.setAttribute('data-testid', 'release-runtime-llm-selector');
  const llmDeclHead = mk('div', null, 'st-focus-card-head');
  llmDeclHead.append(
    mk('strong', t('release.runtime_dependency_model_required')),
    badge(selectedRuntimeLlm === 'required' ? t('release.need_local_engine') : t('release.model_dependency'), selectedRuntimeLlm === 'required' ? 'amber' : 'emerald'),
  );
  llmDeclBox.append(llmDeclHead);
  const llmOptionsRow = mk('div', null, 'st-graph-controls');
  const radioName = `release-runtime-llm-${curRepoId}`;

  const persistRuntimeLlmChoice = async nextVal => {
    const reqSeq = (relState.runtimeLlmSeq || 0) + 1;
    relState.runtimeLlmSeq = reqSeq;
    const prevLlm = relState.runtimeLlm;
    const prevRepoLlm = relState.runtimeLlmByRepo[curRepoId];
    const prevStateLp = state?.lifecycleProgress || null;
    const prevSnapLp = state?.snap?.lifecycleProgress || null;
    const prevOptsLp = opts.lifecycleProgress || null;
    relState.runtimeLlm = nextVal;
    relState.runtimeLlmByRepo[curRepoId] = nextVal;
    const rawBlindEvalPassed = relState.rawBlindEvalByRepo?.[curRepoId];
    const applyOptimistic = targetLp => applyOptimisticRuntimeLlmToLifecycleProgress(targetLp, nextVal, {
      rawBlindEvalPassed,
    });
    if (state?.lifecycleProgress) {
      state.lifecycleProgress = applyOptimistic(state.lifecycleProgress);
    }
    if (state?.snap?.lifecycleProgress) {
      state.snap.lifecycleProgress = applyOptimistic(state.snap.lifecycleProgress);
    }
    if (opts.lifecycleProgress) {
      opts.lifecycleProgress = applyOptimistic(opts.lifecycleProgress);
    }
    if (typeof apiPost !== 'function' || !writable) {
      remountReleaseIfActive();
      return;
    }
    remountReleaseIfActive();
    try {
      const res = await apiPost('/api/studio/releases/runtime-llm', {
        repo: curRepoId,
        sliceId: defaultSliceId,
        runtimeLlm: nextVal,
      });
      if (reqSeq !== (relState.runtimeLlmSeq || 0)) return;
      if (res?.lifecycleProgress) {
        state.lifecycleProgress = res.lifecycleProgress;
        if (state.snap) state.snap.lifecycleProgress = res.lifecycleProgress;
        opts.lifecycleProgress = res.lifecycleProgress;
      }
      remountReleaseIfActive();
      await opts.onRefreshEnvAndRail?.();
    } catch (err) {
      if (reqSeq === (relState.runtimeLlmSeq || 0)) {
        relState.runtimeLlm = prevLlm;
        relState.runtimeLlmByRepo[curRepoId] = prevRepoLlm;
        if (state) state.lifecycleProgress = prevStateLp;
        if (state?.snap) state.snap.lifecycleProgress = prevSnapLp;
        opts.lifecycleProgress = prevOptsLp;
        remountReleaseIfActive();
      }
      onToast?.(resolveServerMessage(err, 'release.sync_runtime_model_dependency_claim_failed'), { tone: 'warn' });
    }
  };

  const noneLbl = mk('label', null, 'st-wb-check-label');
  const noneRadio = mk('input');
  noneRadio.type = 'radio';
  noneRadio.name = radioName;
  noneRadio.value = 'none';
  noneRadio.checked = selectedRuntimeLlm === 'none';
  noneRadio.disabled = !writable;
  noneRadio.setAttribute('data-testid', 'release-runtime-llm-none');
  noneRadio.addEventListener('change', () => {
    if (noneRadio.checked) {
      void persistRuntimeLlmChoice('none');
    }
  });
  noneLbl.append(noneRadio, mk('span', t('release.script_only_deterministic_tool_model_dependency')));

  const reqLbl = mk('label', null, 'st-wb-check-label');
  const reqRadio = mk('input');
  reqRadio.type = 'radio';
  reqRadio.name = radioName;
  reqRadio.value = 'required';
  reqRadio.checked = selectedRuntimeLlm === 'required';
  reqRadio.disabled = !writable;
  reqRadio.setAttribute('data-testid', 'release-runtime-llm-required');
  reqRadio.addEventListener('change', () => {
    if (reqRadio.checked) {
      void persistRuntimeLlmChoice('required');
    }
  });
  reqLbl.append(reqRadio, mk('span', t('release.model_inference_tool_local_support_engine')));

  llmOptionsRow.append(noneLbl, reqLbl);
  llmDeclBox.append(llmOptionsRow);
  if (!writable) {
    llmDeclBox.append(mk(
      'div',
      t('release.hint_current_places_readonly_mode_readonly_locked_export_trial_skillpack_sync_local_client_switch_config'),
      'st-muted-xs',
    ));
  } else if (promoteBlockedAny) {
    llmDeclBox.append(mk(
      'div',
      t('release.hint_current_release_gate_not_yet_passed_switch_runtime_model_dependency_sync_refresh_release_gate_verify'),
      'st-muted-xs',
    ));
  }

  if (selectedRuntimeLlm === 'required' && !hasAvailableLocalCli) {
    const cliGuide = mk('div', null, 'st-notice-banner is-warn');
    cliGuide.setAttribute('data-testid', 'release-runtime-llm-cli-guidance');
    cliGuide.append(
      mk('span', t('release.current_local_not_yet_support_engine_run_model_inference_tool_install_login_claude_code_claude')),
    );
    llmDeclBox.append(cliGuide);
  }
  packCard.append(llmDeclBox);

  const relSlug = (
    String(repo?.name || curRepoId || 'studio-skillpack')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'studio-skillpack'
  ).slice(0, 40);
  const defaultRepoVersion = String(repo?.version || state?.snap?.version || '1.0.0').replace(/^v/i, '') || '1.0.0';
  const spState = getReleaseSkillpackState(relState, curRepoId, {
    defaultPackId: relSlug,
    defaultVersion: defaultRepoVersion,
  });

  const pRow = mk('div', null, 'st-graph-controls st-clean-skillpack-row');
  const packIdField = mk('label', null, 'st-clean-inline-field');
  packIdField.style.flex = '1 1 260px';
  packIdField.style.minWidth = '240px';
  const packIdInp = mk('input', null, 'st-input');
  packIdInp.style.width = '100%';
  packIdInp.placeholder = t('release.studio_skillpack');
  packIdInp.value = spState.packId || '';
  packIdInp.disabled = !writable;
  packIdInp.addEventListener('input', () => { spState.packId = packIdInp.value; });
  packIdField.append(mk('span', t('release.pack_name'), 'st-clean-field-lbl'), packIdInp);

  const verField = mk('label', null, 'st-clean-inline-field');
  const verInp = mk('input', null, 'st-input');
  verInp.style.maxWidth = '110px';
  verInp.placeholder = defaultRepoVersion;
  verInp.value = spState.packVersion || defaultRepoVersion;
  verInp.disabled = !writable;
  verInp.addEventListener('input', () => {
    spState.packVersionUserEdited = true;
    spState.packVersion = verInp.value;
  });
  verField.append(mk('span', t('release.version'), 'st-clean-field-lbl'), verInp);

  const lockLabel = mk('label', null, 'st-wb-check-label');
  const lockChk = mk('input');
  lockChk.type = 'checkbox';
  lockChk.checked = Boolean(relState.lockRules);
  lockChk.disabled = !writable;
  lockChk.addEventListener('change', () => { relState.lockRules = lockChk.checked; });
  lockLabel.append(lockChk, mk('span', t('release.lock_rule_colleague_run')));

  const exportPackBtn = testBtn(relState.skillpackBusy ? t('release.pack') : t('release.export_trial_skillpack'), 'clean-skillpack-export-btn', 'st-btn', async () => {
    if (typeof apiPost !== 'function') return;
    relState.skillpackBusy = true;
    remountReleaseIfActive();
    try {
      const res = await apiPost('/api/studio/skillpack/export', {
        repo: curRepoId,
        packId: spState.packId || relSlug || 'studio-skillpack',
        version: spState.packVersion || defaultRepoVersion || '1.0.0',
        runtimeLlm: selectedRuntimeLlm,
        lockedRules: relState.lockRules,
      });
      spState.skillpackResult = res;
      onToast?.(t('release.generated_skillpack_res_bytes_0_byte_pack_digest_string_res_packdigestsha256_slice_0_12', { bytes: res?.bytes ?? 0, res: String(res?.packDigestSha256 || '').slice(0, 12) }), { tone: 'emerald' });
    } catch (err) {
      onToast?.(resolveServerMessage(err, 'release.export_skillpack_failed'), { tone: 'warn' });
    } finally {
      relState.skillpackBusy = false;
      remountReleaseIfActive();
    }
  }, relState.skillpackBusy || !writable);
  if (!writable) {
    exportPackBtn.title = t('release.current_places_readonly_mode_none_export_write_file');
  }
  pRow.append(
    packIdField,
    verField,
    lockLabel,
    exportPackBtn,
    testBtn(relState.syncBusy ? t('release.syncing') : t('release.sync_local_client'), 'clean-skillpack-sync-btn', 'st-btn', async () => {
      if (typeof apiPost !== 'function' || promoteBlockedAny) return;
      relState.syncBusy = true;
      remountReleaseIfActive();
      try {
        const res = await apiPost('/api/studio/skillpack/sync-hosts', {
          repo: curRepoId,
          slug: spState.packId || undefined,
          runtimeLlm: selectedRuntimeLlm,
        });
        spState.syncResult = res;
        onToast?.(t('release.synced_current_skill_local_agent_client_dir'), { tone: 'emerald' });
      } catch (err) {
        onToast?.(resolveServerMessage(err, 'release.sync_local_client_failed'), { tone: 'warn' });
      } finally {
        relState.syncBusy = false;
        remountReleaseIfActive();
      }
    }, promoteBlockedAny || relState.syncBusy || !writable),
  );
  const syncBtnEl = pRow.querySelector?.('[data-testid="clean-skillpack-sync-btn"]');
  if (syncBtnEl && promoteBlockedAny) {
    syncBtnEl.title = t('release.supplement_release_release_gate_verify_sync_local_install_agent_dir');
  }
  packCard.append(pRow);

  if (spState.skillpackResult?.ok) {
    const r = spState.skillpackResult;
    const verNorm = String(r.version || '1.0.0').replace(/^v/i, '');
    const kbApprox = Math.max(1, Math.round((Number(r.bytes) || 0) / 1024));
    const resBox = mk('div', null, 'st-wb-subcard');
    resBox.dataset.packId = r.packId || '';
    if (r.packDigestSha256) resBox.dataset.packDigest = r.packDigestSha256;
    resBox.title = formatEntityHoverTooltip({
      title: r.packId || t('release.skillpack'),
      id: r.packDigestSha256 ? t('release.skillpack_digest_hover_id', { digest: r.packDigestSha256 }) : '',
      extra: t('release.r_bytes_0_byte', { bytes: r.bytes || 0 }),
    });
    resBox.append(
      mk('div', t('release.exported_skillpack_v_vernorm_kbapprox_kb', { ver_norm: verNorm, kb_approx: kbApprox }), 'st-tabular st-muted-xs'),
    );
    if (r.packDigestSha256) {
      const digestFold = mk('details', null, 'st-inline-files-fold');
      digestFold.append(
        mk('summary', t('release.view_digest_check_details')),
        mk('div', t('release.pack_id_r_packid_skillpack_pack_digest_r_packdigestsha256', { pack_id: r.packId || 'skillpack', pack_digest_sha256: r.packDigestSha256 }), 'st-muted-xs st-tabular'),
      );
      resBox.append(digestFold);
    }
    if (r.zipBase64) {
      const dl = mk('a', t('release.download_skillpack_archive'), 'st-btn st-btn-xs');
      dl.href = `data:application/zip;base64,${r.zipBase64}`;
      dl.download = `${r.packId || 'skillpack'}-${r.version || '1.0.0'}.skillpack.zip`;
      resBox.append(dl);
    }
    packCard.append(resBox);
  }
  if (spState.syncResult) {
    packCard.append(mk('div', t('release.skillpack_sync_receipt', { summary: spState.syncResult.summary || JSON.stringify(spState.syncResult.syncedHosts || t('release.skillpack_sync_completed')) }), 'st-muted-xs'));
  }

  return packCard;
}
