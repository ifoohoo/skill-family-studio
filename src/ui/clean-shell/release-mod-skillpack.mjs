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
    mk('strong', '导出离线试用分享包与同步到本机客户端'),
    badge(
      promoteBlockedAny
        ? '仅本地预检试用（未过准出不可同步本机客户端）'
        : '自动剔除私有凭据与未验收草稿',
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
    mk('strong', '运行期是否依赖大模型（必填）'),
    badge(selectedRuntimeLlm === 'required' ? '需本机 CLI 承载' : '零模型依赖', selectedRuntimeLlm === 'required' ? 'amber' : 'emerald'),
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
      onToast?.(err?.message || '同步运行期模型依赖声明失败', { tone: 'warn' });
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
  noneLbl.append(noneRadio, mk('span', '纯脚本确定性工具（零模型依赖）'));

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
  reqLbl.append(reqRadio, mk('span', '需模型推理工具（由本机受支持 CLI 承载）'));

  llmOptionsRow.append(noneLbl, reqLbl);
  llmDeclBox.append(llmOptionsRow);
  if (!writable) {
    llmDeclBox.append(mk(
      'div',
      '提示：当前处于只读浏览模式（--readonly），已锁定导出试用分享包、同步本机客户端、切换配置与正式启用操作。',
      'st-muted-xs',
    ));
  } else if (promoteBlockedAny) {
    llmDeclBox.append(mk(
      'div',
      '提示：当前发布门禁尚未通过；切换运行期模型依赖会同步刷新上方准出核验要求，未过门禁前已锁定正式启用与本机客户端同步。',
      'st-muted-xs',
    ));
  }

  if (selectedRuntimeLlm === 'required' && !hasAvailableLocalCli) {
    const cliGuide = mk('div', null, 'st-notice-banner is-warn');
    cliGuide.setAttribute('data-testid', 'release-runtime-llm-cli-guidance');
    cliGuide.append(
      mk('span', '当前本机尚未检测到可用的受支持智能体 CLI；运行或分发需模型推理的工具时，请安装并登录 Claude Code（claude）、Codex（codex）、Kimi Code（kimi）或 DeepSeek Harness（dsh）之一。'),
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
  packIdInp.placeholder = '例如 studio-skillpack';
  packIdInp.value = spState.packId || '';
  packIdInp.disabled = !writable;
  packIdInp.addEventListener('input', () => { spState.packId = packIdInp.value; });
  packIdField.append(mk('span', '分享包名称', 'st-clean-field-lbl'), packIdInp);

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
  verField.append(mk('span', '版本号', 'st-clean-field-lbl'), verInp);

  const lockLabel = mk('label', null, 'st-wb-check-label');
  const lockChk = mk('input');
  lockChk.type = 'checkbox';
  lockChk.checked = Boolean(relState.lockRules);
  lockChk.disabled = !writable;
  lockChk.addEventListener('change', () => { relState.lockRules = lockChk.checked; });
  lockLabel.append(lockChk, mk('span', '锁定规则（同事仅可运行）'));

  const exportPackBtn = testBtn(relState.skillpackBusy ? '打包中…' : '导出试用分享包', 'clean-skillpack-export-btn', 'st-btn', async () => {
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
      onToast?.(`已生成干净 .skillpack (${res?.bytes ?? 0} 字节 | SHA-256 ${String(res?.packDigestSha256 || '').slice(0, 12)})`, { tone: 'emerald' });
    } catch (err) {
      onToast?.(err?.message || '导出 .skillpack 失败', { tone: 'warn' });
    } finally {
      relState.skillpackBusy = false;
      remountReleaseIfActive();
    }
  }, relState.skillpackBusy || !writable);
  if (!writable) {
    exportPackBtn.title = '当前处于只读浏览模式，无法导出或写入文件';
  }
  pRow.append(
    packIdField,
    verField,
    lockLabel,
    exportPackBtn,
    testBtn(relState.syncBusy ? '同步中…' : '同步至本机客户端', 'clean-skillpack-sync-btn', 'st-btn', async () => {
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
        onToast?.('已同步当前技能包至本机可用智能体客户端目录', { tone: 'emerald' });
      } catch (err) {
        onToast?.(err?.message || '同步本机客户端失败', { tone: 'warn' });
      } finally {
        relState.syncBusy = false;
        remountReleaseIfActive();
      }
    }, promoteBlockedAny || relState.syncBusy || !writable),
  );
  const syncBtnEl = pRow.querySelector?.('[data-testid="clean-skillpack-sync-btn"]');
  if (syncBtnEl && promoteBlockedAny) {
    syncBtnEl.title = '需先补齐上方发布准出核验后，才允许同步至本机已安装智能体目录';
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
      title: r.packId || '干净分享包',
      id: r.packDigestSha256 ? `SHA-256: ${r.packDigestSha256}` : '',
      extra: `${r.bytes || 0} 字节`,
    });
    resBox.append(
      mk('div', `已导出干净分享包 v${verNorm}（约 ${kbApprox} KB）`, 'st-tabular st-muted-xs'),
    );
    if (r.packDigestSha256) {
      const digestFold = mk('details', null, 'st-inline-files-fold');
      digestFold.append(
        mk('summary', '查看校验摘要明细'),
        mk('div', `包标识：${r.packId || 'skillpack'} | SHA-256：${r.packDigestSha256}`, 'st-muted-xs st-tabular'),
      );
      resBox.append(digestFold);
    }
    if (r.zipBase64) {
      const dl = mk('a', '下载 .skillpack 归档', 'st-btn st-btn-xs');
      dl.href = `data:application/zip;base64,${r.zipBase64}`;
      dl.download = `${r.packId || 'skillpack'}-${r.version || '1.0.0'}.skillpack.zip`;
      resBox.append(dl);
    }
    packCard.append(resBox);
  }
  if (spState.syncResult) {
    packCard.append(mk('div', `本机同步回执：${spState.syncResult.summary || JSON.stringify(spState.syncResult.syncedHosts || '已完成')}`, 'st-muted-xs'));
  }

  return packCard;
}
