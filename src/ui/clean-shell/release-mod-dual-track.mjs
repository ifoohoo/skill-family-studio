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
// 双轨演进与草稿门禁工作台：轨道切换、草稿演进、样本退回单导入与待修队列

import {
  formatEntityHoverTooltip,
  humanizeReleaseLabel,
} from '../../human-semantic-summary.mjs';

export function renderReleaseDualTrackCard({
  mk,
  badge,
  testBtn,
  state,
  relState,
  testsState,
  curRepoId,
  defaultSliceId,
  selectedTrack,
  hasActiveDraft,
  ptr,
  ptrSlices,
  writable,
  apiJson,
  apiPost,
  onToast,
  opts,
  remountReleaseIfActive,
  handleStartDraft,
  handlePromoteDraft,
}) {
  const dtCard = mk('section', null, 'st-card st-wb-panel-card');
  dtCard.setAttribute('data-testid', 'clean-dual-track-card');

  const dtHead = mk('div', null, 'st-focus-card-head');
  const dtLeft = mk('div', null, 'st-graph-controls');
  dtLeft.append(
    mk('strong', '双轨演进与草稿门禁工作台'),
    badge(hasActiveDraft ? '存在隔离演进草稿' : '线上稳定运行中', hasActiveDraft ? 'indigo' : 'emerald', { withDot: true }),
  );

  const switcher = mk('div', null, 'track-switcher');
  switcher.setAttribute('data-testid', 'clean-release-track-switcher');
  const relBtn = testBtn(
    '线上正式版',
    'clean-release-track-release-btn',
    `track-seg${selectedTrack === 'release' ? ' active' : ''}`,
    () => {
      relState.selectedTrackByRepo[curRepoId] = 'release';
      testsState.needsStatusRefresh = true;
      remountReleaseIfActive();
    },
  );
  const draftBtn = testBtn(
    '隔离修改草稿',
    'clean-release-track-draft-btn',
    `track-seg draft${selectedTrack === 'draft' ? ' active' : ''}`,
    () => {
      relState.selectedTrackByRepo[curRepoId] = 'draft';
      testsState.needsStatusRefresh = true;
      remountReleaseIfActive();
    },
  );
  switcher.append(relBtn, draftBtn);
  dtHead.append(dtLeft, switcher);
  dtCard.append(dtHead);

  const evalSummary = relState.draftEvalByRepo[curRepoId];
  const baseRelId = ptrSlices[defaultSliceId]?.verifiedReleaseId || ptr?.releaseId || ptr?.verifiedReleaseId || null;
  const humanRelVer = baseRelId
    ? humanizeReleaseLabel(baseRelId).replace(/\s*正式版$/, '')
    : 'v1.0';
  const trackSummaryText = selectedTrack === 'draft'
    ? `当前轨道：隔离修改草稿（线上基线 ${humanRelVer}）`
    : `当前轨道：线上正式版（${humanRelVer}）`;
  const trackInfoEl = mk('div', trackSummaryText, 'st-muted-xs st-tabular');
  trackInfoEl.dataset.sliceId = defaultSliceId;
  if (baseRelId) trackInfoEl.dataset.releaseId = baseRelId;
  trackInfoEl.title = formatEntityHoverTooltip({
    title: trackSummaryText,
    id: baseRelId || defaultSliceId,
  });
  dtCard.append(trackInfoEl);

  if (relState.draftError) {
    dtCard.append(mk('div', relState.draftError, 'st-wb-inline-error'));
  }
  if (evalSummary) {
    dtCard.append(mk(
      'div',
      evalSummary.evalPassed
        ? '服务端草稿门禁验证已通过，可晋升为新正式版。'
        : `草稿门禁未通过：${(evalSummary.reasons || []).join('；') || evalSummary.error || '请补齐审阅、实测与独立盲测三项准出核验'}`,
      evalSummary.evalPassed ? 'st-notice-banner is-info' : 'st-notice-banner is-warn',
    ));
  }

  const dtActions = mk('div', null, 'st-graph-controls');
  dtActions.append(
    testBtn(
      relState.draftBusy ? '处理中…' : '＋ 开启下一版迭代草稿',
      'clean-start-draft-btn',
      'st-btn st-btn-xs',
      () => { void handleStartDraft(); },
      relState.draftBusy || !writable,
    ),
    testBtn(
      '放弃当前草稿',
      'clean-discard-draft-btn',
      'st-btn st-btn-xs',
      async () => {
        if (typeof apiPost !== 'function' || relState.draftBusy || !writable) return;
        relState.draftBusy = true;
        relState.draftError = null;
        remountReleaseIfActive();
        try {
          await apiPost('/api/studio/releases/discard-draft', {
            repo: curRepoId,
            sliceId: defaultSliceId,
          });
          delete relState.draftStartedSliceByRepo[curRepoId];
          delete relState.draftEvalByRepo[curRepoId];
          relState.selectedTrackByRepo[curRepoId] = 'release';
          testsState.needsStatusRefresh = true;
          await (opts.onRefreshRelease ? opts.onRefreshRelease() : opts.onRefreshEnvAndRail?.());
          relState.draftBusy = false;
          remountReleaseIfActive();
          onToast?.('已放弃隔离草稿，回切线上稳定轨', { tone: 'emerald' });
        } catch (err) {
          relState.draftError = err?.message || '放弃草稿失败';
          onToast?.(relState.draftError, { tone: 'warn' });
        } finally {
          if (relState.draftBusy) {
            relState.draftBusy = false;
            remountReleaseIfActive();
          }
        }
      },
      relState.draftBusy || !writable,
    ),
    testBtn(
      '运行草稿验证门禁',
      'clean-evaluate-draft-btn',
      'st-btn st-btn-xs',
      async () => {
        if (typeof apiPost !== 'function' || relState.draftBusy || !writable) return;
        relState.draftBusy = true;
        relState.draftError = null;
        remountReleaseIfActive();
        try {
          const res = await apiPost('/api/studio/releases/evaluate-draft', {
            repo: curRepoId,
            sliceId: defaultSliceId,
          });
          relState.draftEvalByRepo[curRepoId] = res;
          await (opts.onRefreshRelease ? opts.onRefreshRelease() : opts.onRefreshEnvAndRail?.());
          relState.draftBusy = false;
          remountReleaseIfActive();
          onToast?.(res?.evalPassed ? '草稿服务端验证通过' : '草稿尚未满足服务端验证门禁', { tone: res?.evalPassed ? 'emerald' : 'warn' });
        } catch (err) {
          relState.draftError = err?.message || '运行草稿验证失败';
          onToast?.(relState.draftError, { tone: 'warn' });
        } finally {
          if (relState.draftBusy) {
            relState.draftBusy = false;
            remountReleaseIfActive();
          }
        }
      },
      relState.draftBusy || !writable,
    ),
    testBtn(
      '晋升草稿为正式版',
      'clean-promote-draft-btn',
      'st-btn st-btn-emerald st-btn-xs',
      () => { void handlePromoteDraft(); },
      relState.draftBusy || !writable,
    ),
    testBtn(
      '导入样本退回单',
      'clean-import-feedback-btn',
      'st-btn st-btn-xs',
      () => {
        relState.feedbackImportOpen = !relState.feedbackImportOpen;
        if (relState.feedbackImportOpen && !relState.feedbackReturnId) {
          relState.feedbackReturnId = `#RET-${new Date().toISOString().slice(0, 7).replace('-', '')}-01`;
        }
        remountReleaseIfActive();
      },
      !writable,
    ),
  );
  dtCard.append(dtActions);

  if (relState.feedbackImportOpen) {
    const fbForm = mk('div', null, 'st-wb-subcard st-req-form-card');
    fbForm.setAttribute('data-testid', 'clean-feedback-import-form');

    const retInp = mk('input', null, 'st-input');
    retInp.placeholder = '退回单编号（如 #RET-202607-01）';
    retInp.value = relState.feedbackReturnId || '';
    retInp.setAttribute('data-testid', 'clean-feedback-returnid-input');
    retInp.addEventListener('input', () => { relState.feedbackReturnId = retInp.value; });

    const smpInp = mk('input', null, 'st-input');
    smpInp.placeholder = '样本或工单编号（如 #08503）';
    smpInp.value = relState.feedbackSampleId || '';
    smpInp.setAttribute('data-testid', 'clean-feedback-sampleid-input');
    smpInp.addEventListener('input', () => { relState.feedbackSampleId = smpInp.value; });

    const catInp = mk('input', null, 'st-input');
    catInp.placeholder = '期望纠偏分类 / 处置目标';
    catInp.value = relState.feedbackTargetCat || '';
    catInp.setAttribute('data-testid', 'clean-feedback-targetcat-input');
    catInp.addEventListener('input', () => { relState.feedbackTargetCat = catInp.value; });

    const reasonInp = mk('input', null, 'st-input');
    reasonInp.placeholder = '同事退回说明或错判原因';
    reasonInp.value = relState.feedbackReason || '';
    reasonInp.setAttribute('data-testid', 'clean-feedback-reason-input');
    reasonInp.addEventListener('input', () => { relState.feedbackReason = reasonInp.value; });

    const fbGrid = mk('div', null, 'grid-2');
    fbGrid.append(retInp, smpInp, catInp, reasonInp);
    fbForm.append(fbGrid);

    const fbActs = mk('div', null, 'st-graph-controls');
    fbActs.append(
      testBtn(
        relState.feedbackBusy ? '导入中…' : '确认导入样本退回单',
        'clean-feedback-submit-btn',
        'st-btn st-btn-emerald st-btn-xs',
        async () => {
          if (typeof apiPost !== 'function' || relState.feedbackBusy || !writable) return;
          relState.feedbackBusy = true;
          remountReleaseIfActive();
          try {
            await apiPost('/api/studio/return-samples', {
              action: 'submit',
              repo: curRepoId,
              sourceSliceId: defaultSliceId,
              returnId: String(retInp.value ?? relState.feedbackReturnId ?? '').trim() || undefined,
              sampleId: String(smpInp.value ?? relState.feedbackSampleId ?? '').trim() || undefined,
              targetCat: String(catInp.value ?? relState.feedbackTargetCat ?? '').trim(),
              summary: String(reasonInp.value ?? relState.feedbackReason ?? '').trim() || '导入同事 #RET 退回待修样本',
            });
            relState.feedbackImportOpen = false;
            if (relState.returnSamplesByRepo) delete relState.returnSamplesByRepo[curRepoId];
            await opts.onRefreshRelease?.();
            await opts.onRefreshEnvAndRail?.();
            onToast?.('已导入本地返工单，右栏进度已同步标黄待修', { tone: 'amber' });
          } catch (err) {
            onToast?.(err?.message || '导入本地返工单失败', { tone: 'warn' });
          } finally {
            relState.feedbackBusy = false;
            remountReleaseIfActive();
          }
        },
        relState.feedbackBusy || !writable,
      ),
      testBtn('取消', 'clean-feedback-cancel-btn', 'st-btn st-btn-xs', () => {
        relState.feedbackImportOpen = false;
        remountReleaseIfActive();
      }),
    );
    fbForm.append(fbActs);
    dtCard.append(fbForm);
  }

  relState.returnSamplesByRepo = relState.returnSamplesByRepo || {};
  relState.returnSamplesLoadingByRepo = relState.returnSamplesLoadingByRepo || {};
  if (!Object.hasOwn(relState.returnSamplesByRepo, curRepoId) && !relState.returnSamplesLoadingByRepo[curRepoId] && typeof apiJson === 'function') {
    relState.returnSamplesLoadingByRepo[curRepoId] = true;
    void apiJson(`/api/studio/return-samples?repo=${encodeURIComponent(curRepoId)}`)
      .then(res => {
        relState.returnSamplesByRepo[curRepoId] = Array.isArray(res?.returnSamples)
          ? res.returnSamples
          : (Array.isArray(res?.samples) ? res.samples : []);
      })
      .catch(() => {
        relState.returnSamplesByRepo[curRepoId] = [];
      })
      .finally(() => {
        relState.returnSamplesLoadingByRepo[curRepoId] = false;
        if (!state?.cleanTab || state.cleanTab === 'release') {
          remountReleaseIfActive();
        }
      });
  }
  const cachedReturnSamples = Array.isArray(relState.returnSamplesByRepo[curRepoId])
    ? relState.returnSamplesByRepo[curRepoId]
    : (Array.isArray(state?.returnSamples) ? state.returnSamples : []);
  const openReturnSamples = cachedReturnSamples.filter(s => s && !s.resolved && s.status !== 'resolved' && s.status !== 'cancelled');
  const isColleagueView = Boolean(
    state?.navState?.entryRole === 'colleague'
    || state?.navState?.previewRole === 'colleague'
    || state?.navState?.consumerLockMode === 'locked_consumer',
  );
  if (!isColleagueView) {
    const retQueueCard = mk('div', null, 'st-wb-subcard st-return-samples-queue');
    retQueueCard.setAttribute('data-testid', 'clean-return-samples-queue-card');
    const rqHead = mk('div', null, 'st-focus-card-head');
    rqHead.append(
      mk('strong', `同事退回样本待修队列 (${openReturnSamples.length})`),
      badge(openReturnSamples.length > 0 ? `${openReturnSamples.length} 条待修` : '队列已清空', openReturnSamples.length > 0 ? 'amber' : 'emerald', { withDot: true }),
    );
    retQueueCard.append(rqHead);
    if (openReturnSamples.length === 0) {
      retQueueCard.append(mk('div', '暂无同事退回待修样本；收到反馈包后可点击上方「导入样本退回单」入队。', 'st-muted-xs'));
    } else {
      const rqList = mk('div', null, 'st-focus-stack');
      for (const ret of openReturnSamples) {
        const retId = String(ret.returnId || ret.receiptId || ret.id || 'RET-01');
        const smpId = String(ret.sampleId || '样本');
        const row = mk('div', null, 'list-row st-return-sample-row');
        row.setAttribute('data-return-id', retId);
        const left = mk('div', null, 'st-focus-stack');
        const tLine = mk('div', null, 'st-graph-controls');
        tLine.append(
          badge(retId, 'amber'),
          mk('strong', `${smpId}：${ret.summary || ret.colleagueNote || '同事标记为错判待修'}`, 'st-primary-title'),
        );
        left.append(tLine);
        if (ret.targetCat || ret.oldCat) {
          left.append(mk('div', `原判断：${ret.oldCat || '未注明'} → 期望处置：${ret.targetCat || '待复核'}`, 'st-muted-xs'));
        }
        const right = mk('div', null, 'st-graph-controls');
        const fixBtn = testBtn('按退回样本拉起修复', `return-sample-fix-btn-${retId}`, 'st-btn st-btn-xs', () => {
          opts.onOpenAnchorSession?.({
            anchor: { kind: 'return_sample', uid: `return_sample:${retId}`, code: retId, title: `退回样本 ${retId}` },
            dispatchTier: 'exec',
            role: 'revise',
            title: `修复退回样本：${retId}`,
            prompt: `请针对同事退回样本 ${retId}（样本号：${smpId}，原因：${ret.summary || ret.colleagueNote || '错判退回'}，期望分类：${ret.targetCat || '待核实'}）定位规则缺口、补齐盲测错例并修复。`,
            autoSend: true,
          });
        }, !writable);
        fixBtn.setAttribute('data-dispatch', 'exec');
        const copyRetBtn = testBtn('复制', `return-sample-copy-btn-${retId}`, 'st-btn st-btn-xs', async () => {
          const copyText = [
            `【本地返工单 ${retId}】`,
            `目标环节：${ret.targetCat || '待复核'}`,
            `关联文档：${smpId}`,
            `问题描述：${ret.summary || ret.colleagueNote || '待修'}`,
          ].join('\n');
          try {
            if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
              await navigator.clipboard.writeText(copyText);
            }
            onToast?.('已复制本地返工单内容，可直接粘贴交接', { tone: 'emerald' });
          } catch {
            onToast?.('已生成交接文本，请手动复制', { tone: 'amber' });
          }
        });
        const resolveBtn = testBtn('标为已解决', `return-sample-resolve-btn-${retId}`, 'st-btn st-btn-xs', async () => {
          if (typeof apiPost !== 'function' || isColleagueView) return;
          try {
            await apiPost('/api/studio/return-samples', {
              action: 'resolve',
              repo: curRepoId,
              returnId: retId,
            });
            delete relState.returnSamplesByRepo[curRepoId];
            await opts.onRefreshRelease?.();
            await opts.onRefreshEnvAndRail?.();
            onToast?.(`已将本地返工单 ${retId} 标为已解决`, { tone: 'emerald' });
            remountReleaseIfActive();
          } catch (err) {
            onToast?.(err?.message || '更新返工单状态失败', { tone: 'warn' });
          }
        }, isColleagueView);
        right.append(copyRetBtn, fixBtn, resolveBtn);
        row.append(left, right);
        rqList.append(row);
      }
      retQueueCard.append(rqList);
    }
    dtCard.append(retQueueCard);
  }

  return dtCard;
}
