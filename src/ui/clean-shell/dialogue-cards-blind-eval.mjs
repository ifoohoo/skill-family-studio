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
// 人工定标盲测台与数值门槛元数据补录弹窗组件

import {
  computeDisambiguatedLabels,
  formatEntityHoverTooltip,
  stripLeadingMachineIdPrefix,
} from '../../human-semantic-summary.mjs';
import { createDom } from './shared-dom.mjs';
import { extractErrorCodeAndStatus } from './state-and-tree.mjs';

export function renderBlindEvalCard(doc, { state, dlg, opts, curRepoId, writable, apiJson, apiPost, onToast, onRerender }) {
  const { mk, badge, testBtn } = createDom(doc);
  const be = dlg.blindEval;
  const activeTrack = opts.lifecycleProgress?.activeTrack || state?.lifecycleProgress?.activeTrack || 'release';
  const activeSliceId = activeTrack === 'draft'
    ? (opts.lifecycleProgress?.activeSliceId || state?.lifecycleProgress?.activeSliceId || 'primary-slice')
    : null;

  if (!Object.hasOwn(be.casesByRepo, curRepoId)) {
    if (Array.isArray(state?.evalVaultCases) && state.evalVaultCases.length > 0) {
      be.casesByRepo[curRepoId] = state.evalVaultCases;
      be.digestByRepo[curRepoId] = state.evalVaultHumanOracleDigest || null;
    } else if (!be.loadingByRepo[curRepoId] && typeof apiJson === 'function') {
      be.loadingByRepo[curRepoId] = true;
      void apiJson(`/api/studio/state?repo=${encodeURIComponent(curRepoId)}&module=tests`)
        .then(stRes => {
          be.casesByRepo[curRepoId] = Array.isArray(stRes?.evalVaultCases) ? stRes.evalVaultCases : [];
          be.digestByRepo[curRepoId] = stRes?.evalVaultHumanOracleDigest || null;
          if (state && Array.isArray(stRes?.evalVaultCases)) {
            state.evalVaultCases = stRes.evalVaultCases;
          }
        })
        .catch(() => {
          be.casesByRepo[curRepoId] = Array.isArray(state?.evalVaultCases) ? state.evalVaultCases : [];
        })
        .finally(() => {
          be.loadingByRepo[curRepoId] = false;
          if ((state?.cleanTab === 'tests' || state?.cleanTab === 'dialogue') && state?.repoId === curRepoId) onRerender();
        });
    }
  }

  const cases = Array.isArray(be.casesByRepo[curRepoId])
    ? be.casesByRepo[curRepoId]
    : (Array.isArray(state?.evalVaultCases) ? state.evalVaultCases : []);
  const lastRun = be.lastRunByRepo[curRepoId] || null;
  const calibratedCount = cases.filter(c => c.humanExpectedVerdict === 'allow' || c.humanExpectedVerdict === 'block').length;
  const lpForBlind = opts.lifecycleProgress || state?.lifecycleProgress || state?.snap?.lifecycleProgress || null;
  const ttForBlind = lpForBlind?.threeTruthGate || null;
  const isBlindEvalExempt = Boolean(
    ttForBlind?.isDeterministicScriptExempt === true
    || ttForBlind?.isPureDocsExempt === true,
  );
  const repoDisplayCtx = `${state?.snap?.repoName || ''} ${curRepoId || ''}`;
  const isRiskControlDomain = /(?:报销|风控|审批|合规|合同|限额|expense|risk|policy|audit|compliance|rule)/i.test(repoDisplayCtx);
  const verdictLabels = isRiskControlDomain
    ? { block: '应拦下', allow: '应放行', blockShort: '拦下', allowShort: '放行', blockPast: '已拦下', allowPast: '已放行' }
    : { block: '预期拒绝 / 异常', allow: '预期通过 / 正常', blockShort: '预期异常', allowShort: '预期通过', blockPast: '已判异常', allowPast: '已判通过' };

  const card = mk('section', null, 'st-card st-wb-panel-card');
  card.setAttribute('data-testid', 'clean-blind-eval-card');

  if (isBlindEvalExempt && cases.length === 0 && !be.manualExpanded) {
    const exemptHead = mk('div', null, 'st-focus-card-head');
    const exemptLeft = mk('div', null, 'st-graph-controls');
    exemptLeft.append(
      mk('strong', '独立盲测核验（当前项目免模型盲测）'),
      badge('业务规则与提示词样本定标', 'zinc'),
      badge(
        ttForBlind?.isPureDocsExempt
          ? '纯文档项目已豁免'
          : (ttForBlind?.truth2TestsOk ? '已由确定性全量测试覆盖' : '待上方全量测试通过后自动满足'),
        ttForBlind?.truth2TestsOk || ttForBlind?.isPureDocsExempt ? 'emerald' : 'zinc',
        { withDot: true },
      ),
    );
    exemptHead.append(
      exemptLeft,
      testBtn('按需展开附加盲测台', 'clean-blind-expand-exempt-btn', 'st-btn st-btn-xs', () => {
        be.manualExpanded = true;
        onRerender();
      }),
    );
    card.append(
      exemptHead,
      mk(
        'div',
        ttForBlind?.isPureDocsExempt
          ? '当前项目为纯文档交付项，已按规则豁免模型推理盲测；如需额外抽样定标，可点击右侧展开。'
          : '当前项目声明为纯脚本确定性工具（零模型依赖），常规验收由上方确定性测试脚本覆盖；如需额外抽样定标，可点击右侧展开。',
        'st-muted-xs',
      ),
    );
    return card;
  }

  const head = mk('div', null, 'st-focus-card-head');
  const hLeft = mk('div', null, 'st-graph-controls');
  hLeft.append(
    mk('strong', '人工定标盲测台'),
    badge('业务规则与提示词样本定标', 'zinc'),
    badge(`已定标 ${calibratedCount}/${cases.length}`, cases.length > 0 && calibratedCount === cases.length ? 'emerald' : 'amber', { withDot: true }),
  );
  const runBtn = testBtn(
    be.busy ? '盲测运行中…' : '▶ 运行独立盲测',
    'clean-blind-run-btn',
    'st-btn st-btn-xs',
    async () => {
      if (typeof apiPost !== 'function' || be.busy || !writable) return;
      be.busy = true;
      be.error = null;
      onRerender();
      let shouldRefresh = false;
      let runToast = null;
      try {
        const res = await apiPost('/api/studio/blind-eval/run', {
          repo: curRepoId,
          ...(activeSliceId ? { sliceId: activeSliceId } : {}),
          ...(be.digestByRepo[curRepoId] ? { humanOracleDigest: be.digestByRepo[curRepoId] } : {}),
        });
        be.lastRunByRepo[curRepoId] = res;
        shouldRefresh = true;
        runToast = {
          msg: res?.passed
            ? `盲测全部通过 (${res?.latestScore?.passed ?? 0}/${res?.latestScore?.total ?? cases.length})`
            : '盲测存在未命中项，请核查偏差',
          tone: res?.passed ? 'emerald' : 'warn',
        };
      } catch (err) {
        const { status, code } = extractErrorCodeAndStatus(err);
        if (status === 422 || code === 'THRESHOLD_METADATA_REQUIRED') {
          const missId = err?.payload?.caseIds?.[0] || null;
          const targetCase = (missId && cases.find(c => c.caseId === missId))
            || cases.find(c => c.ruleKind === 'numeric_threshold')
            || cases[0]
            || null;
          dlg.thresholdModal = {
            caseId: targetCase?.caseId || missId || null,
            caseItem: targetCase,
            sampleInput: targetCase?.sampleInput || targetCase?.redactedExcerpt || be.sampleInput || '',
            errorMessage: err?.message || '检测到数值规则缺少门槛配置，请补录标准值、比较符、单位与步长。',
            ruleThreshold: targetCase?.ruleThreshold !== undefined && targetCase?.ruleThreshold !== null ? String(targetCase.ruleThreshold) : '500',
            comparator: targetCase?.comparator || '<=',
            unit: targetCase?.unit || '元',
            delta: targetCase?.delta !== undefined && targetCase?.delta !== null ? String(targetCase.delta) : '1',
          };
          onToast?.(dlg.thresholdModal.errorMessage, { tone: 'warn' });
        } else {
          if (err?.payload?.evaluatedItems) be.lastRunByRepo[curRepoId] = err.payload;
          be.error = err?.message || '运行盲测失败';
          onToast?.(be.error, { tone: 'warn' });
        }
      } finally {
        be.busy = false;
        onRerender();
      }
      if (runToast) onToast?.(runToast.msg, { tone: runToast.tone });
      if (shouldRefresh) {
        const refreshRail = opts.onRefreshRailOnly || opts.onRefreshEnvAndRail;
        await refreshRail?.();
      }
    },
    be.busy || !writable || cases.length === 0,
  );
  runBtn.title = cases.length === 0 ? '请先在下方录入至少 1 条盲测样本后再运行' : '运行独立盲测（不向模型展示标准答案）';
  head.append(hLeft, runBtn);
  card.append(head);

  // Add case bar
  const addBar = mk('div', null, 'st-graph-controls');
  const sampleInp = mk('input', null, 'st-input');
  sampleInp.type = 'text';
  sampleInp.style.flex = '1 1 240px';
  sampleInp.placeholder = '输入盲测样本内容（支持脱敏摘录或边界场景）…';
  sampleInp.value = be.sampleInput || '';
  sampleInp.disabled = !writable || be.busy;
  sampleInp.setAttribute('data-testid', 'clean-blind-sample-input');
  sampleInp.setAttribute('data-preserve-focus', 'clean-blind-sample-input');
  sampleInp.addEventListener('input', () => { be.sampleInput = sampleInp.value; });

  const verdictSel = mk('select', null, 'st-select');
  verdictSel.setAttribute('aria-label', '盲测样本预期判定');
  verdictSel.style.maxWidth = '148px';
  verdictSel.disabled = !writable || be.busy;
  for (const [vVal, vLbl] of [['block', verdictLabels.block], ['allow', verdictLabels.allow]]) {
    const o = mk('option', vLbl);
    o.value = vVal;
    if ((be.verdict || 'block') === vVal) o.selected = true;
    verdictSel.append(o);
  }
  verdictSel.value = be.verdict || 'block';
  verdictSel.addEventListener('change', () => { be.verdict = verdictSel.value; });

  const numLbl = mk('label', null, 'st-wb-check-label');
  const numChk = mk('input');
  numChk.type = 'checkbox';
  numChk.checked = Boolean(be.isNumericRule);
  numChk.disabled = !writable || be.busy;
  numChk.addEventListener('change', () => { be.isNumericRule = numChk.checked; });
  numLbl.append(numChk, mk('span', isRiskControlDomain ? '数值门槛规则' : '含数值边界条件'));

  const addBtn = testBtn(
    '＋ 新增定标用例',
    'clean-blind-add-case-btn',
    'st-btn st-btn-xs',
    async () => {
      if (typeof apiPost !== 'function' || be.busy || !writable) return;
      const sampleText = String(sampleInp.value ?? be.sampleInput ?? '').trim();
      if (!sampleText && !be.isNumericRule) {
        be.error = '请先输入盲测样本内容。';
        onRerender();
        return;
      }
      be.busy = true;
      be.error = null;
      onRerender();
      let shouldRefresh = false;
      try {
        const res = await apiPost('/api/studio/blind-eval/cases', {
          repo: curRepoId,
          ...(activeSliceId ? { sliceId: activeSliceId } : {}),
          title: be.title || sampleText.slice(0, 48) || '边界测试样本',
          sampleInput: sampleText,
          originalExcerpt: sampleText,
          redactedExcerpt: sampleText,
          humanExpectedVerdict: be.verdict || 'block',
          ...(be.isNumericRule ? { ruleKind: 'numeric_threshold' } : {}),
        });
        if (Array.isArray(res?.blindEvalItems)) {
          be.casesByRepo[curRepoId] = res.blindEvalItems;
          if (state) state.evalVaultCases = res.blindEvalItems;
        } else if (res?.record) {
          const nextList = [...cases, res.record];
          be.casesByRepo[curRepoId] = nextList;
          if (state) state.evalVaultCases = nextList;
        }
        if (res?.humanOracleDigest) be.digestByRepo[curRepoId] = res.humanOracleDigest;
        be.sampleInput = '';
        sampleInp.value = '';
        shouldRefresh = true;
      } catch (err) {
        const { status, code } = extractErrorCodeAndStatus(err);
        if (status === 422 || code === 'THRESHOLD_METADATA_REQUIRED') {
          dlg.thresholdModal = {
            caseId: null,
            caseItem: null,
            sampleInput: sampleText,
            errorMessage: err?.message || '该数值规则缺少门槛配置，请补录后保存。',
            ruleThreshold: '500',
            comparator: '<=',
            unit: '元',
            delta: '1',
          };
        } else {
          be.error = err?.message || '新增盲测用例失败';
          onToast?.(be.error, { tone: 'warn' });
        }
      } finally {
        be.busy = false;
        onRerender();
      }
      if (shouldRefresh) {
        onToast?.('已将新样本加入单源盲测题库', { tone: 'emerald' });
        const refreshRail = opts.onRefreshRailOnly || opts.onRefreshEnvAndRail;
        await refreshRail?.();
      }
    },
    be.busy || !writable,
  );
  addBar.append(sampleInp, verdictSel, numLbl, addBtn);
  card.append(addBar);

  if (be.error) {
    card.append(mk('div', be.error, 'st-wb-inline-error'));
  }

  if (cases.length === 0) {
    card.append(mk('div', '当前题库暂无盲测样本，可在上方输入真实边界场景并点击「＋ 新增定标用例」。', 'st-muted-xs'));
  } else {
    const list = mk('div', null, 'st-eval-list');
    const blindDisambig = computeDisambiguatedLabels(cases, {
      getTitle: c => stripLeadingMachineIdPrefix(c.title || c.sampleInput || c.redactedExcerpt || '') || '待定标业务样本',
      getId: c => c.caseId || c.id || '',
      getContextHint: (_, idx) => `样本 ${idx + 1}`,
    });
    cases.forEach((c, cIdx) => {
      const cid = c.caseId || c.id || '';
      const dBlind = blindDisambig[cIdx];
      const sampleTitle = dBlind?.title || stripLeadingMachineIdPrefix(c.title || c.sampleInput || c.redactedExcerpt || '') || '待定标业务样本';
      const row = mk('div', null, 'list-row');
      row.dataset.caseId = cid;
      row.title = formatEntityHoverTooltip({
        title: sampleTitle,
        id: cid,
        extra: cid ? `样本标识：${cid}` : '',
      });
      const left = mk('div', null, 'st-focus-title-row');
      left.append(mk('span', sampleTitle, 'st-primary-title'));
      if (dBlind?.isColliding && dBlind.disambigSuffix) {
        const disHint = mk('span', `（${dBlind.disambigSuffix}）`, 'st-disambig-hint');
        disHint.dataset.disambig = '1';
        left.append(disHint);
      }
      const right = mk('div', null, 'st-graph-controls');
      const evHit = Array.isArray(lastRun?.evaluatedItems)
        ? lastRun.evaluatedItems.find(x => x.caseId === cid)
        : null;
      if (evHit) {
        const ok = evHit.actualVerdict === c.humanExpectedVerdict;
        const vZh = evHit.actualVerdict === 'block' ? verdictLabels.blockPast : (evHit.actualVerdict === 'allow' ? verdictLabels.allowPast : evHit.actualVerdict);
        right.append(badge(ok ? `通过（${vZh}）` : `实判：${vZh}`, ok ? 'emerald' : 'rose', { withDot: true }));
      } else {
        right.append(badge(
          c.humanExpectedVerdict ? `定标: ${c.humanExpectedVerdict === 'allow' ? verdictLabels.allowShort : verdictLabels.blockShort}` : '未定标',
          c.humanExpectedVerdict ? 'indigo' : 'amber',
          { withDot: true },
        ));
      }
      const verdictSeg = mk('div', null, 'st-segmented-control');
      for (const [vKey, vLabel] of [['allow', verdictLabels.allowShort], ['block', verdictLabels.blockShort]]) {
        const vb = testBtn(
          vLabel,
          `clean-blind-verdict-${vKey}-${cid}`,
          `st-seg-btn${c.humanExpectedVerdict === vKey ? ' is-active' : ''}`,
          async () => {
            if (typeof apiPost !== 'function' || !writable || be.busy) return;
            be.busy = true;
            onRerender();
            let shouldRefresh = false;
            try {
              const res = await apiPost('/api/studio/blind-eval/cases', {
                repo: curRepoId,
                ...(activeSliceId ? { sliceId: activeSliceId } : {}),
                caseId: cid,
                humanExpectedVerdict: vKey,
              });
              if (Array.isArray(res?.blindEvalItems)) {
                be.casesByRepo[curRepoId] = res.blindEvalItems;
                if (state) state.evalVaultCases = res.blindEvalItems;
              } else {
                c.humanExpectedVerdict = vKey;
              }
              if (res?.humanOracleDigest) be.digestByRepo[curRepoId] = res.humanOracleDigest;
              shouldRefresh = true;
            } catch (err) {
              onToast?.(err?.message || '更新定标结论失败', { tone: 'warn' });
            } finally {
              be.busy = false;
              onRerender();
            }
            if (shouldRefresh) {
              const refreshRail = opts.onRefreshRailOnly || opts.onRefreshEnvAndRail;
              await refreshRail?.();
            }
          },
          !writable || be.busy,
        );
        verdictSeg.append(vb);
      }
      right.append(verdictSeg);
      row.append(left, right);
      list.append(row);
    });
    card.append(list);
  }

  if (lastRun?.latestScore) {
    card.append(mk(
      'div',
      `最近盲测结果：通过 ${lastRun.latestScore.passed ?? 0} / ${lastRun.latestScore.total ?? cases.length}`,
      'st-muted-xs st-tabular',
    ));
  }

  // In-place 422 THRESHOLD_METADATA_REQUIRED modal
  if (dlg.thresholdModal) {
    const tm = dlg.thresholdModal;
    const tModal = mk('div', null, 'st-wb-subcard st-blind-modal-card');
    tModal.setAttribute('data-testid', 'clean-threshold-prompt-modal');
    tModal.append(
      mk('strong', '补录数值门槛元数据（生成边界仿真用例）'),
      mk('div', tm.errorMessage || '', 'st-notice-banner is-warn'),
    );

    const thrInp = mk('input', null, 'st-input');
    thrInp.type = 'number';
    thrInp.placeholder = '基准阈值，如 500';
    thrInp.value = String(tm.ruleThreshold ?? '500');
    thrInp.setAttribute('data-testid', 'clean-threshold-value-input');
    thrInp.addEventListener('input', () => { tm.ruleThreshold = thrInp.value; });

    const cmpSel = mk('select', null, 'st-select');
    cmpSel.setAttribute('data-testid', 'clean-threshold-comparator-select');
    for (const op of ['<=', '<', '>=', '>', '==']) {
      const opt = mk('option', op);
      opt.value = op;
      if ((tm.comparator || '<=') === op) opt.selected = true;
      cmpSel.append(opt);
    }
    cmpSel.value = tm.comparator || '<=';
    cmpSel.addEventListener('change', () => { tm.comparator = cmpSel.value; });

    const unitInp = mk('input', null, 'st-input');
    unitInp.type = 'text';
    unitInp.placeholder = '单位，如 元';
    unitInp.value = String(tm.unit || '元');
    unitInp.setAttribute('data-testid', 'clean-threshold-unit-input');
    unitInp.addEventListener('input', () => { tm.unit = unitInp.value; });

    const deltaInp = mk('input', null, 'st-input');
    deltaInp.type = 'number';
    deltaInp.placeholder = '边界步长，如 1';
    deltaInp.value = String(tm.delta ?? '1');
    deltaInp.setAttribute('data-testid', 'clean-threshold-delta-input');
    deltaInp.addEventListener('input', () => { tm.delta = deltaInp.value; });

    const mGrid = mk('div', null, 'grid-2');
    mGrid.append(thrInp, cmpSel, unitInp, deltaInp);
    tModal.append(mGrid);

    const mActs = mk('div', null, 'st-graph-controls');
    mActs.append(
      testBtn('保存门槛配置', 'clean-threshold-submit-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
        if (typeof apiPost !== 'function') return;
        const numVal = Number(thrInp.value ?? tm.ruleThreshold);
        const deltaVal = Number(deltaInp.value ?? tm.delta);
        try {
          const res = await apiPost('/api/studio/blind-eval/cases', {
            repo: curRepoId,
            ...(activeSliceId ? { sliceId: activeSliceId } : {}),
            ...(tm.caseId ? { caseId: tm.caseId } : {}),
            ...(tm.sampleInput ? { sampleInput: tm.sampleInput, originalExcerpt: tm.sampleInput, redactedExcerpt: tm.sampleInput } : {}),
            humanExpectedVerdict: tm.caseItem?.humanExpectedVerdict || be.verdict || 'block',
            ruleKind: 'numeric_threshold',
            ruleThreshold: Number.isFinite(numVal) ? numVal : 500,
            comparator: cmpSel.value || tm.comparator || '<=',
            unit: String(unitInp.value || tm.unit || '元').trim() || '元',
            delta: Number.isFinite(deltaVal) && deltaVal > 0 ? deltaVal : 1,
          });
          if (Array.isArray(res?.blindEvalItems)) {
            be.casesByRepo[curRepoId] = res.blindEvalItems;
            if (state) state.evalVaultCases = res.blindEvalItems;
          }
          if (res?.humanOracleDigest) be.digestByRepo[curRepoId] = res.humanOracleDigest;
          dlg.thresholdModal = null;
          onRerender();
          onToast?.('数值门槛元数据已补录，可重新运行盲测', { tone: 'emerald' });
          const refreshRail = opts.onRefreshRailOnly || opts.onRefreshEnvAndRail;
          await refreshRail?.();
        } catch (err) {
          onToast?.(err?.message || '保存数值门槛失败', { tone: 'warn' });
          onRerender();
        }
      }),
      testBtn('取消', 'clean-threshold-cancel-btn', 'st-btn st-btn-xs', () => {
        dlg.thresholdModal = null;
        onRerender();
      }),
    );
    tModal.append(mActs);
    card.append(tModal);
  }

  return card;
}
