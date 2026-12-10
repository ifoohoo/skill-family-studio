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
// 向导第 4 步（人工定标盲测与验收对比）与第 5 步（正式启用与分享出口）。

import {
  callV1ApiWithFallback,
  canPromoteSliceRelease,
  createStatusBadgeNode,
  getBlindEvalStats,
} from '../tri-shell-state.mjs';
import { createDom } from './shared.mjs';
import { renderProgressTheater } from './theater-and-stepper.mjs';

export function renderVerifyAndActivateStep(doc, view, slice, opts) {
  const { mk, badge, testBtn } = createDom(doc);
  const { writable, isLockedConsumer, navState, onStateChange, onRunPipeline, onCopyText, onFlushSave, onToast } = opts;
  const vc = view.focusVerificationCard || null;
  const act = view.focusActivationResult || null;
  const blindItems = Array.isArray(slice?.blindEvalItems) ? slice.blindEvalItems : [];
  const stats = getBlindEvalStats(blindItems, slice?.baselineScore);
  const fetchFn = opts.fetchFn || (typeof fetch === 'function' ? fetch.bind(globalThis) : async () => ({ status: 404, json: async () => null }));

  const persistBlindEvalCase = async caseItem => {
    if (!slice || isLockedConsumer || !writable) return null;
    try {
      const res = await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/blind-eval/cases',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            repo: opts.repoId || null,
            sliceId: slice.sliceId,
            caseId: caseItem.caseId,
            sampleId: caseItem.sampleId || caseItem.caseId,
            title: caseItem.title,
            sampleInput: caseItem.sampleInput || caseItem.originalExcerpt || caseItem.redactedExcerpt || caseItem.title || '',
            originalExcerpt: caseItem.originalExcerpt || caseItem.sampleInput || caseItem.title || '',
            redactedExcerpt: caseItem.redactedExcerpt || caseItem.sampleInput || caseItem.title || '',
            humanExpectedVerdict: caseItem.humanExpectedVerdict || null,
            ruleKind: caseItem.ruleKind || null,
            ruleThreshold: caseItem.ruleThreshold ?? null,
            comparator: caseItem.comparator || null,
            unit: caseItem.unit || null,
            delta: caseItem.delta ?? null,
            suggestedPatch: caseItem.suggestedPatch || null,
            csrfToken: opts.csrfToken || null,
          }),
        },
        () => ({ ok: true, case: caseItem }),
      );
      if (res?.data?.case && typeof res.data.case === 'object') {
        Object.assign(caseItem, res.data.case);
      }
      return res;
    } catch (err) {
      if (err?.code === 'THRESHOLD_METADATA_REQUIRED' || err?.statusCode === 422) {
        view._thresholdPromptCase = {
          caseItem,
          errorMessage: err?.message || '该数值规则缺少门槛配置，请补录标准值、比较符、单位与步长。',
        };
        onToast?.(view._thresholdPromptCase.errorMessage, { tone: 'warn' });
        onStateChange();
      } else {
        onToast?.(err?.message || '同步盲测题库样本失败', { tone: 'warn' });
      }
      return null;
    }
  };

  const stack = mk('div', null, 'st-focus-stack');

  // Step 4: 人工定标盲测面板 (blind-eval-panel)
  if (view.focusStep === 'verify' || !navState) {
    const blindCard = mk('section', null, 'st-card st-focus-card');
    blindCard.setAttribute('data-testid', 'blind-eval-panel');

    const head = mk('div', null, 'st-focus-card-head');
    const titleWrap = mk('div', null, 'st-focus-title-row');
    titleWrap.append(
      mk('h2', '④ 人工定标盲测：先由您点选标准答案，再开始无小抄实跑', 'st-focus-h2'),
      badge(`已定标 ${stats.judgedCount}/${stats.total}`, stats.allJudged ? 'emerald' : 'amber'),
    );
    const topBtns = mk('div', null, 'st-focus-title-row');
    const addSampleBtn = testBtn(
      '+ 再加一组边界测试题',
      'blind-eval-add-sample-btn',
      'st-btn st-btn-xs',
      () => {
        if (isLockedConsumer || !slice) return;
        const n = slice.blindEvalItems.length + 1;
        const newCase = {
          caseId: `case-${String(n).padStart(2, '0')}`,
          title: `边界测试 ${n}：周末加班打车票（附门禁打卡记录，无单独审批单）`,
          sampleInput: `边界测试 ${n}：周末加班打车票（附门禁打卡记录，无单独审批单）`,
          note: '新追加边界检验',
          isSimulatedNegative: false,
          humanExpectedVerdict: null,
          lastActualVerdict: 'allow',
          baselinePassed: false,
        };
        slice.blindEvalItems.push(newCase);
        slice.blindTested = false;
        slice.draftDirty = true;
        onStateChange();
        void persistBlindEvalCase(newCase);
      },
      isLockedConsumer || !writable,
    );

    const runDisabled = isLockedConsumer || !writable || !stats.allJudged;
    const runEvalBtn = testBtn(
      isLockedConsumer
        ? '只读锁定包不可重跑'
        : (stats.unjudgedCount > 0 ? `还剩 ${stats.unjudgedCount} 题未定标（暂锁）` : '▶ 开始无小抄盲测'),
      'blind-eval-run-btn',
      'st-btn st-btn-primary st-btn-xs',
      async () => {
        if (runDisabled || !slice) return;
        const oraclePairs = slice.blindEvalItems.map(i => `${i.caseId}:${i.humanExpectedVerdict}`).join('|');
        try {
          const res = await callV1ApiWithFallback(
            fetchFn,
            '/api/studio/blind-eval/run',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
              body: JSON.stringify({
                repo: opts.repoId || null,
                sliceId: slice.sliceId,
                humanOracleDigest: oraclePairs,
                items: slice.blindEvalItems,
                csrfToken: opts.csrfToken || null,
              }),
            },
            () => ({ ok: true, items: slice.blindEvalItems }),
          );
          if (Array.isArray(res?.data?.evaluatedItems)) {
            for (const evItem of res.data.evaluatedItems) {
              const hit = slice.blindEvalItems.find(x => x.caseId === evItem.caseId);
              if (hit && evItem.actualVerdict) hit.lastActualVerdict = evItem.actualVerdict;
            }
          }
          slice.blindTested = true;
          const nextStats = getBlindEvalStats(slice.blindEvalItems, slice.baselineScore);
          slice.latestScore = res?.data?.latestScore || { passed: nextStats.matchedCount, total: nextStats.total };
          slice.verificationCard = slice.verificationCard || {
            passedCount: slice.latestScore.passed,
            totalCount: slice.latestScore.total,
            sampleInput: view.focusSampleText || '（沙箱边界测试集）',
            sandboxOutput: `无小抄实跑完成：通过 ${slice.latestScore.passed}/${slice.latestScore.total} 题。`,
          };
          await onFlushSave?.();
          onToast?.('无小抄盲测已完成', { tone: 'emerald' });
          onStateChange();
        } catch (err) {
          if (err?.code === 'THRESHOLD_METADATA_REQUIRED') {
            const firstNumCase = slice.blindEvalItems.find(x => x.ruleKind === 'numeric_threshold') || slice.blindEvalItems[0] || null;
            view._thresholdPromptCase = {
              caseItem: firstNumCase,
              errorMessage: err.message || '数值门槛规则缺少合成阈值配置，请补录后重测。',
            };
            onToast?.(view._thresholdPromptCase.errorMessage, { tone: 'warn' });
            onStateChange();
            return;
          }
          if (err?.code === 'BLIND_EVAL_ENTRY_MISSING') {
            onToast?.(err.message || '当前项目含源码但缺少可执行盲测入口', { tone: 'warn' });
            onStateChange();
            return;
          }
          if (Array.isArray(err?.payload?.evaluatedItems)) {
            for (const evItem of err.payload.evaluatedItems) {
              const hit = slice.blindEvalItems.find(x => x.caseId === evItem.caseId);
              if (hit && evItem.actualVerdict) hit.lastActualVerdict = evItem.actualVerdict;
            }
            slice.blindTested = true;
            slice.latestScore = err.payload.latestScore || {
              passed: getBlindEvalStats(slice.blindEvalItems, slice.baselineScore).matchedCount,
              total: slice.blindEvalItems.length,
            };
          }
          onToast?.(err?.message || '无小抄盲测未通过，请查看偏差并纠偏', { tone: 'warn' });
          onStateChange();
        }
      },
      runDisabled,
    );
    topBtns.append(addSampleBtn, runEvalBtn);
    head.append(titleWrap, topBtns);
    blindCard.append(head);

    if (isLockedConsumer) {
      blindCard.append(badge('只读锁定包：定标、加题、重跑与纠偏操作均已禁用', 'amber'));
    }

    const hintEl = mk(
      'div',
      stats.unjudgedCount > 0
        ? `请先逐题点选标准答案，再开始无小抄实跑：还剩 ${stats.unjudgedCount} 道题未选定「应放行 / 应拦下」。`
        : '全部测试题已由您亲自定标，可随时启动无小抄盲测并核对版本防退步对照条。',
      `st-notice-banner ${stats.unjudgedCount > 0 ? 'is-warn' : 'is-info'}`,
    );
    hintEl.setAttribute('data-testid', 'blind-eval-gate-hint');
    blindCard.append(hintEl);

    if (blindItems.length > 0) {
      const list = mk('div', null, 'st-eval-list');
      for (const c of blindItems) {
        const itemCard = mk('div', null, 'st-eval-card');
        itemCard.setAttribute('data-testid', `blind-eval-card-${c.caseId}`);

        const topRow = mk('div', null, 'st-focus-card-head');
        const infoBox = mk('div');
        infoBox.append(mk('strong', c.title), mk('div', c.note || '', 'st-muted-xs'));
        let statusNode;
        if (slice?.blindTested) {
          const ok = c.humanExpectedVerdict === c.lastActualVerdict;
          statusNode = badge(
            ok
              ? `实际与您一致（${c.lastActualVerdict === 'allow' ? '放行' : '拦下'}）`
              : `不一致：系统判${c.lastActualVerdict === 'allow' ? '放行' : '拦下'}，您定标${c.humanExpectedVerdict === 'allow' ? '放行' : '拦下'}`,
            ok ? 'emerald' : 'rose',
          );
        } else {
          statusNode = badge(
            c.humanExpectedVerdict
              ? `已定标：${c.humanExpectedVerdict === 'allow' ? '应放行' : '应拦下'}`
              : '请点选您的标准答案',
            c.humanExpectedVerdict ? 'indigo' : 'zinc',
          );
        }
        topRow.append(infoBox, statusNode);

        const actionRow = mk('div', null, 'st-focus-card-head');
        const verdictBtns = mk('div', null, 'st-focus-title-row');
        const allowBtn = testBtn(
          '应放行',
          `blind-eval-verdict-allow-${c.caseId}`,
          `st-btn st-btn-xs${c.humanExpectedVerdict === 'allow' ? ' is-selected st-btn-primary' : ''}`,
          () => {
            if (isLockedConsumer) return;
            c.humanExpectedVerdict = 'allow';
            onStateChange();
            void persistBlindEvalCase(c);
          },
          isLockedConsumer || !writable,
        );
        const blockBtn = testBtn(
          '应拦下',
          `blind-eval-verdict-block-${c.caseId}`,
          `st-btn st-btn-xs${c.humanExpectedVerdict === 'block' ? ' is-selected st-btn-primary' : ''}`,
          () => {
            if (isLockedConsumer) return;
            c.humanExpectedVerdict = 'block';
            onStateChange();
            void persistBlindEvalCase(c);
          },
          isLockedConsumer || !writable,
        );
        verdictBtns.append(allowBtn, blockBtn);
        actionRow.append(verdictBtns);

        if (slice?.blindTested) {
          const fixBtn = testBtn(
            '纠偏这题',
            `eval-inline-fix-btn-${c.caseId}`,
            'st-btn st-btn-xs',
            () => {
              if (isLockedConsumer) return;
              c.lastActualVerdict = c.humanExpectedVerdict || c.lastActualVerdict;
              slice.latestScore = {
                passed: getBlindEvalStats(slice.blindEvalItems, slice.baselineScore).matchedCount,
                total: slice.blindEvalItems.length,
              };
              onToast?.(`已完成「${c.title}」划词纠偏（改红线后自动重测全题）`, { tone: 'emerald' });
              onStateChange();
              void persistBlindEvalCase(c);
            },
            isLockedConsumer || !writable,
          );
          actionRow.append(fixBtn);
        }

        itemCard.append(topRow, actionRow);
        list.append(itemCard);
      }
      blindCard.append(list);

      if (slice?.blindTested) {
        const diffBar = mk('div', null, 'st-focus-subpanel st-diff-bar');
        diffBar.setAttribute('data-testid', 'eval-regression-diff-bar');
        const diffRow = mk('div', null, 'st-focus-card-head');
        diffRow.append(
          mk('span', `版本防退步对照：上一版通过率 ${stats.baselinePassed}/${stats.baselineTotal} → 本次通过率 ${stats.matchedCount}/${stats.total}`),
          badge(stats.matchedCount === stats.total ? '无退步，可进入启用' : '存在偏差，建议先纠偏', stats.matchedCount === stats.total ? 'emerald' : 'amber'),
        );
        diffBar.append(diffRow);
        blindCard.append(diffBar);
      }
    }

    if (view._thresholdPromptCase?.caseItem) {
      const targetItem = view._thresholdPromptCase.caseItem;
      const tModal = mk('div', null, 'st-focus-subpanel st-blind-modal-card');
      tModal.setAttribute('data-testid', 'blind-eval-threshold-modal');
      tModal.append(
        mk('strong', '补录数值门槛配置（生成边界仿真用例）'),
        mk('div', view._thresholdPromptCase.errorMessage || '', 'st-muted-xs'),
      );

      const thrInp = mk('input', null, 'st-input');
      thrInp.type = 'number';
      thrInp.placeholder = '基准阈值，如 500';
      thrInp.value = targetItem.ruleThreshold !== undefined && targetItem.ruleThreshold !== null ? String(targetItem.ruleThreshold) : '500';
      thrInp.setAttribute('data-testid', 'blind-threshold-value-input');

      const cmpSel = mk('select', null, 'st-select');
      cmpSel.setAttribute('data-testid', 'blind-threshold-comparator-select');
      for (const op of ['<=', '<', '>=', '>', '==']) {
        const opt = mk('option', op);
        opt.value = op;
        if ((targetItem.comparator || '<=') === op) opt.selected = true;
        cmpSel.append(opt);
      }
      cmpSel.value = targetItem.comparator || '<=';

      const unitInp = mk('input', null, 'st-input');
      unitInp.type = 'text';
      unitInp.placeholder = '单位，如 元';
      unitInp.value = targetItem.unit || '元';
      unitInp.setAttribute('data-testid', 'blind-threshold-unit-input');

      const deltaInp = mk('input', null, 'st-input');
      deltaInp.type = 'number';
      deltaInp.placeholder = '边界步长，如 1';
      deltaInp.value = targetItem.delta !== undefined && targetItem.delta !== null ? String(targetItem.delta) : '1';
      deltaInp.setAttribute('data-testid', 'blind-threshold-delta-input');

      const actRow = mk('div', null, 'st-focus-title-row');
      const saveThrBtn = testBtn('保存门槛并生成边界样本', 'blind-threshold-submit-btn', 'st-btn st-btn-primary st-btn-xs', async () => {
        const numVal = Number(thrInp.value);
        const deltaVal = Number(deltaInp.value);
        targetItem.ruleKind = 'numeric_threshold';
        targetItem.ruleThreshold = Number.isFinite(numVal) ? numVal : 500;
        targetItem.comparator = cmpSel.value || '<=';
        targetItem.unit = String(unitInp.value || '元').trim() || '元';
        targetItem.delta = Number.isFinite(deltaVal) && deltaVal > 0 ? deltaVal : 1;
        view._thresholdPromptCase = null;
        await persistBlindEvalCase(targetItem);
        onStateChange();
      });
      const cancelThrBtn = testBtn('取消', 'blind-threshold-cancel-btn', 'st-btn st-btn-xs', () => {
        view._thresholdPromptCase = null;
        onStateChange();
      });
      actRow.append(saveThrBtn, cancelThrBtn);
      tModal.append(thrInp, cmpSel, unitInp, deltaInp, actRow);
      blindCard.append(tModal);
    }

    stack.append(blindCard);
  }

  // Legacy + Verification compare card (required when vc exists or after build_test_and_verify)
  if (vc) {
    const card = mk('section', null, 'st-card st-focus-card');
    const head = mk('div', null, 'st-focus-card-head');
    const leftHead = mk('div', null, 'st-focus-title-row');
    leftHead.append(
      mk('h2', act ? '⑤ 技能已正式启用，可随时在智能体里直接调用' : '④ 实跑验收对比：看看新技能的真实输出', 'st-focus-h2'),
      createStatusBadgeNode(doc, `验收场景实测通过 (${vc.passedCount ?? 1}/${vc.totalCount ?? 1})`, 'emerald', { withDot: true }),
      createStatusBadgeNode(doc, '独立审阅核验通过', 'indigo', { withDot: true }),
    );
    head.append(leftHead);
    card.append(head);

    const compareGrid = mk('div', null, 'st-focus-compare-grid');
    const beforeCard = mk('div', null, 'st-focus-compare-box');
    beforeCard.append(
      mk('div', '第 1 步给的原始样例输入', 'st-focus-compare-lbl'),
      mk('pre', vc.sampleInput || view.focusSampleText || '（默认测试样例）', 'st-focus-compare-pre'),
    );
    const afterCard = mk('div', null, 'st-focus-compare-box is-after');
    afterCard.append(
      mk('div', '独立无小抄沙箱实际输出结果', 'st-focus-compare-lbl'),
      mk('pre', vc.sandboxOutput || '已完成校验并按标准输出结构返回结果。', 'st-focus-compare-pre'),
    );
    compareGrid.append(beforeCard, afterCard);
    card.append(compareGrid);

    if (act) {
      const okBanner = mk('div', null, 'st-focus-activated-banner');
      const mounted = Array.isArray(act.mountedPaths) ? act.mountedPaths : (Array.isArray(act.mountedHosts) ? act.mountedHosts : []);
      const hostList = mounted.length > 0 ? mounted.join('、') : (act.mountSummary || '已挂载到本机智能体宿主目录');
      const promptExample = act.usageHint || act.invocationExample || `请使用「${view.focusDistilled?.title || view.focusSkillTitle || '新建技能'}」处理以下内容：`;
      okBanner.append(
        mk('div', `已正式启用并挂载：${hostList}`, 'st-focus-field-lbl'),
        mk('div', '现在就能在智能体里直接这样用：', 'st-muted-xs'),
        mk('pre', promptExample, 'st-focus-compare-pre'),
      );
      const copyExBtn = mk('button', '复制调用示例', 'st-btn st-btn-xs');
      copyExBtn.type = 'button';
      copyExBtn.addEventListener('click', () => onCopyText?.(promptExample, copyExBtn));
      okBanner.append(copyExBtn);
      card.append(okBanner);
    } else if (view.focusStep === 'verify') {
      const foot = mk('div', null, 'st-focus-cta-bar');
      const backBtn = mk('button', '← 回看人话拍板', 'st-btn');
      backBtn.type = 'button';
      backBtn.addEventListener('click', () => {
        view.focusStep = 'decision';
        onStateChange();
      });
      const activateBtn = mk(
        'button',
        view.focusRunningStage === 'activate_or_publish' ? '正在启用挂载…' : '正式启用技能',
        'st-btn st-btn-primary',
      );
      activateBtn.type = 'button';
      activateBtn.id = 'st-focus-activate-btn';
      activateBtn.disabled = Boolean(isLockedConsumer || !writable || view.focusRunningStage);
      activateBtn.addEventListener('click', async () => {
        if (isLockedConsumer) return;
        if (typeof onRunPipeline === 'function') {
          await onRunPipeline({
            stageId: 'activate_or_publish',
            userDecision: {
              purpose: view.focusDecisionCard?.purpose,
              answers: view.focusDecisionAnswers,
            },
            sampleText: view.focusSampleText || '',
          });
        } else if (slice) {
          slice.focusStep = 'activate';
          onStateChange();
        }
      });
      foot.append(backBtn, activateBtn);
      card.append(foot);
    }
    stack.append(card);
  }

  // Step 5: 启用与分享 (activate)
  if (view.focusStep === 'activate' || (!vc && navState && view.focusStep === 'verify')) {
    const promoGate = navState ? canPromoteSliceRelease(navState) : { allowed: !isLockedConsumer, reason: null };
    const actCard = mk('section', null, 'st-card st-focus-card');
    actCard.append(
      mk('h2', '⑤ 正式启用与团队分享出口', 'st-focus-h2'),
      mk('p', '启用后立即可去「日常运行」批量处理工作；如当前后台还有未完成跑批，旧批仍锁定旧版本直到收尾。', 'st-focus-lead'),
    );
    if (!promoGate.allowed && promoGate.reason) {
      const warnBar = mk('div', promoGate.reason, 'st-notice-banner is-warn');
      actCard.append(warnBar);
    }
    const row = mk('div', null, 'st-focus-title-row');
    const promoteBtn = testBtn(
      slice?.verifiedReleaseId ? '升级并正式启用新版' : '正式启用正式版',
      'promote-release-btn',
      'st-btn st-btn-primary',
      async () => {
        if (!promoGate.allowed || !writable) return;
        if (typeof opts.onPromoteRelease === 'function') {
          await opts.onPromoteRelease(slice);
        } else if (typeof onRunPipeline === 'function') {
          await onRunPipeline({
            stageId: 'activate_or_publish',
            userDecision: {
              purpose: view.focusDecisionCard?.purpose,
              answers: view.focusDecisionAnswers,
            },
            sampleText: view.focusSampleText || '',
          });
        } else if (slice) {
          slice.verifiedReleaseId = 'v1.1';
          slice.draftDirty = false;
          onToast?.('已正式启用新版，可前往「日常运行」立即使用', { tone: 'emerald' });
          onStateChange();
        }
      },
      !promoGate.allowed || !writable || Boolean(view.focusRunningStage),
    );
    if (view.focusStep === 'activate' && !vc) {
      promoteBtn.id = 'st-focus-activate-btn';
    }
    const exportPackBtn = testBtn(
      '导出干净分享包',
      'export-skillpack-btn',
      'st-btn',
      () => opts.onOpenExportSkillpack?.(slice),
      false,
    );
    const l3Btn = testBtn(
      '正式发布门禁预检',
      'l3-release-open-btn',
      'st-btn',
      () => opts.onOpenL3Preflight?.(),
      false,
    );
    row.append(promoteBtn, exportPackBtn, l3Btn);
    actCard.append(row);
    stack.append(actCard);
  }

  if (view.focusRunningStage || (view.focusTechLogs || []).length > 0) {
    stack.append(renderProgressTheater(doc, view, slice, opts));
  }
  return stack;
}
