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
// 受控发布准出批准门禁卡片与 Tier 3 发布署名预检明细及本地模拟发版演练折叠区

import { describeBlindEvalMissingReason } from './release-runtime-llm-helpers.mjs';
import { ensureCleanShellState } from './state-and-tree.mjs';
import { formatWebUsabilityDecisionBadge } from './web-usability-panel.mjs';

export function renderReleaseGateCard({
  mk,
  badge,
  testBtn,
  state,
  gate,
  verifyStageButtonLabel,
  writable,
  onOpenTab,
  handlePromoteLive,
}) {
  const {
    promoteBlockedAny,
    promoteBlockedByTest,
    gateMissingReasons,
    gateTruth1Ok,
    gateTruth2Ok,
    gateTruth3Ok,
    gateHasUnreviewedDocs,
    gateDeterministicExempt,
    isReallyDirtyAfterPass,
    needsFirstRunNotice,
  } = gate;

  const l3Card = mk('section', null, 'st-card st-wb-panel-card');
  l3Card.setAttribute('data-testid', 'clean-l3-preflight-card');
  const l3Head = mk('div', null, 'st-focus-card-head');
  l3Head.append(
    mk('strong', '正式版发布前检查与批准'),
    badge(
      promoteBlockedAny
        ? `准出检查：待补齐（缺 ${Math.max(1, gateMissingReasons.length)} 项）`
        : '准出检查：已达标',
      promoteBlockedAny ? 'amber' : 'emerald',
      { withDot: true },
    ),
  );
  l3Card.append(l3Head);

  if (promoteBlockedAny) {
    const gateWarn = mk('div', null, 'st-notice-banner is-warn st-gate-blocker-box');
    gateWarn.setAttribute('data-testid', promoteBlockedByTest ? 'release-dirty-test-blocker' : 'release-three-truth-blocker');
    const missCnt = Math.max(1, gateMissingReasons.length);
    const warnTitle = missCnt === 1 && promoteBlockedByTest && gateTruth1Ok
      ? (isReallyDirtyAfterPass
        ? '检测到代码在最近一次实测通过后发生变更，已禁止批准正式发布：'
        : (needsFirstRunNotice
          ? '尚未在本机工作台完成首次实测校验，已禁止批准正式发布：'
          : '最近一次实测存在失败项，已禁止批准正式发布：'))
      : `还有以下 ${missCnt} 项发布前必检项待补齐，完成后即可解锁正式版本启用与客户端同步：`;
    gateWarn.append(mk('div', warnTitle));
    if (gateMissingReasons.length > 0) {
      const missList = mk('ul', null, 'st-gate-missing-list');
      for (const reason of gateMissingReasons) {
        missList.append(mk('li', reason));
      }
      gateWarn.append(missList);
    }
    if (typeof onOpenTab === 'function') {
      const blockerCtaRow = mk('div', null, 'st-graph-controls');
      blockerCtaRow.style.marginTop = '8px';
      if (!gateTruth1Ok) {
        blockerCtaRow.append(testBtn(
          !writable
            ? '前往阶段②浏览方案文档 →'
            : '前往阶段②审阅 →',
          'page-primary-release-go-review-btn',
          'st-btn st-btn-xs',
          () => {
            ensureCleanShellState(state).requirements.subView = 'review';
            onOpenTab('requirements');
          },
        ));
      }
      if (!gateTruth2Ok || (!gateTruth3Ok && !gateDeterministicExempt)) {
        blockerCtaRow.append(testBtn(
          verifyStageButtonLabel,
          'page-primary-release-go-tests-btn',
          'st-btn st-btn-xs',
          () => onOpenTab('tests'),
        ));
      }
      if (Number(gate?.gatePendingConfirm || 0) > 0) {
        blockerCtaRow.append(testBtn(
          '前往阶段①处理待确认修订 →',
          'page-primary-release-go-pending-confirm-btn',
          'st-btn st-btn-xs',
          () => onOpenTab('dialogue'),
        ));
      }
      gateWarn.append(blockerCtaRow);
    }
    l3Card.append(gateWarn);
  }

  const l3Btns = mk('div', null, 'st-graph-controls');
  const isPromoteDisabled = Boolean(promoteBlockedAny || !writable);
  const promoteLabel = promoteBlockedAny ? '完成上方待办后解锁发布批准' : '确认批准启用当前正式版本';
  const promoteBtn = testBtn(
    isPromoteDisabled ? null : promoteLabel,
    'clean-l3-promote-btn',
    promoteBlockedAny ? 'st-btn st-btn-promote-locked' : 'st-btn st-btn-emerald',
    () => { void handlePromoteLive(); },
    isPromoteDisabled,
  );
  if (isPromoteDisabled) {
    const lockIcon = mk('span', '🔒', 'st-btn-lock-icon');
    lockIcon.setAttribute('aria-hidden', 'true');
    promoteBtn.dataset.locked = '1';
    promoteBtn.append(lockIcon, mk('span', promoteLabel));
  }
  l3Btns.append(promoteBtn);
  l3Card.append(l3Btns);
  return l3Card;
}

export function renderReleaseDiagnosticsFold({
  doc,
  mk,
  badge,
  testBtn,
  relState,
  curRepoName,
  gate,
  selectedRuntimeLlm,
  apiPost,
  onToast,
  remountReleaseIfActive,
}) {
  const {
    gateTruth1Ok,
    gateTotalReviewCount,
    gateApprovedCount,
    gateHasUnreviewedDocs,
    gateUnreviewedCount,
    gateUnresolvedAnns,
    gateChangesReq,
    gateOpenReturns,
    gatePendingConfirm,
    gateTruth2Ok,
    testRunPhrase,
    gatePrivacyOk,
    gateTruth3Ok,
    gateDeterministicExempt,
    gatePureDocsExempt,
    wuReleaseEnabled,
    wuReleaseBlocked,
    wuReleaseStatus,
    ttGate,
    promoteBlockedAny,
    gateMissingReasons,
  } = gate;

  const relFold = mk('details', null, 'st-card st-page-diagnostics-fold');
  relFold.setAttribute('data-testid', 'release-diagnostics-fold');
  relFold.setAttribute('data-preserve-key', 'release-diagnostics-fold');
  relFold.append(mk('summary', '发布署名预检明细与本地模拟发版演练'));
  const relFoldBody = mk('div', null, 'st-wb-section-stack st-page-diagnostics-body');
  relFoldBody.append(mk('div', relState.preflight?.summary || '正在检查发布署名配置与隐私防泄漏门禁…', 'st-muted-xs'));

  const preflightChecklist = mk('div', null, 'st-wb-subcard st-focus-stack');
  preflightChecklist.setAttribute('data-testid', 'release-preflight-checklist');
  preflightChecklist.append(mk('strong', '发布准出核验明细与打包边界'));
  const checkItems = [
    {
      label: '1. 审阅签收与退回单清零',
      ok: gateTruth1Ok,
      tone: gateTruth1Ok ? 'emerald' : 'amber',
      statusText: gateTruth1Ok ? '已通过' : (gateHasUnreviewedDocs && gateUnresolvedAnns === 0 && gateChangesReq === 0 && gateOpenReturns === 0 ? '待审阅' : '未满足'),
      detail: gateTruth1Ok
        ? (gateTotalReviewCount > 0 ? `已审阅签收 ${gateApprovedCount}/${gateTotalReviewCount}，未解决批注与退回单 0 条` : '无未解决批注与退回单')
        : [
            gateHasUnreviewedDocs ? `尚有 ${gateUnreviewedCount} 篇文档待审阅` : '',
            gateUnresolvedAnns > 0 ? `未解决批注 ${gateUnresolvedAnns} 条` : '',
            gateChangesReq > 0 ? `需修改 ${gateChangesReq} 项` : '',
            gateOpenReturns > 0 ? `未处理退回单 ${gateOpenReturns} 张` : '',
            gatePendingConfirm > 0 ? `待确认修订 ${gatePendingConfirm} 项` : '',
          ].filter(Boolean).join('；'),
    },
    {
      label: '2. 全量测试通过记录',
      ok: gateTruth2Ok,
      tone: gateTruth2Ok ? 'emerald' : 'amber',
      statusText: gateTruth2Ok ? '已通过' : '未满足',
      detail: gateTruth2Ok ? '已取得与当前代码指纹一致的全量自动化测试通过记录' : `需先在 ④ 完成整套${testRunPhrase}`,
    },
    {
      label: '3. 隐私防泄漏与白名单脱敏核验',
      ok: gatePrivacyOk,
      tone: gatePrivacyOk ? 'emerald' : 'amber',
      statusText: gatePrivacyOk ? '已通过' : '未满足',
      detail: gatePrivacyOk
        ? '签名白名单已配置，自动剔除私钥、凭据与私密评测样本'
        : '请检查发布署名配置与隐私脱敏规则',
    },
    {
      label: '4. 独立盲测结果核验',
      ok: gateTruth3Ok,
      tone: gateTruth3Ok ? 'emerald' : (gateDeterministicExempt ? 'zinc' : 'amber'),
      statusText: gateTruth3Ok ? '已通过' : (gateDeterministicExempt ? '待测试覆盖' : '未满足'),
      detail: gatePureDocsExempt
        ? '纯文档项目已按规则豁免独立盲测'
        : (gateDeterministicExempt
          ? (gateTruth2Ok
            ? '脚本类项目已由确定性自动化测试覆盖（免模型盲测）'
            : '脚本类项目免模型盲测（待上方全量自动化测试通过后自动满足）')
          : (gateTruth3Ok ? '独立盲测已全部命中且指纹一致' : describeBlindEvalMissingReason(selectedRuntimeLlm))),
    },
    ...(wuReleaseEnabled
      ? [{
          label: '5. Web 体验盲测门禁',
          ok: !wuReleaseBlocked,
          tone: wuReleaseBlocked ? 'amber' : (wuReleaseStatus?.stageDecision === 'SKIPPED_NOT_EVALUATED' ? 'amber' : 'emerald'),
          statusText: wuReleaseBlocked
            ? '未满足'
            : (wuReleaseStatus?.stageDecision === 'SKIPPED_NOT_EVALUATED' ? '未评估放行' : '已放行'),
          detail: wuReleaseBlocked
            ? ((wuReleaseStatus?.reasons || ttGate?.webUsability?.reasons || []).join('；') || '需先通过 Web 体验盲测或完成合规处置')
            : (wuReleaseStatus?.stageDecision === 'SKIPPED_NOT_EVALUATED'
              ? '已通过环境受阻跳过登记放行（SKIPPED_NOT_EVALUATED，未评估放行）'
              : (wuReleaseStatus?.stageDecision === 'NOT_APPLICABLE_STAGE'
                ? '当前发布阶段未设为体验门禁卡点'
                : `Web 体验盲测结论：${formatWebUsabilityDecisionBadge(wuReleaseStatus?.stageDecision || ttGate?.webUsability?.stageDecision || 'ALLOW').label}`)),
        }]
      : []),
  ];
  for (const item of checkItems) {
    const r = mk('div', null, 'st-focus-card-head st-preflight-row');
    const rLeft = mk('div', null, 'st-focus-stack');
    rLeft.append(mk('strong', item.label, 'st-muted-xs'), mk('span', item.detail, 'st-muted-xs'));
    r.append(rLeft, badge(item.statusText || (item.ok ? '已通过' : '未满足'), item.tone || (item.ok ? 'emerald' : 'amber'), { withDot: true }));
    preflightChecklist.append(r);
  }
  const whitelistSummary = Array.isArray(relState.preflight?.includedFiles) && relState.preflight.includedFiles.length > 0
    ? `打包白名单覆盖 ${relState.preflight.includedFiles.length} 个公开文件；自动剔除 .env、eval-vault、私钥与本机运行态缓存。`
    : '打包白名单仅包含公开技能定义与源码；自动剔除 .env、eval-vault 私密题库、个人凭据与本机缓存目录。';
  preflightChecklist.append(mk('div', whitelistSummary, 'st-muted-xs'));
  relFoldBody.append(preflightChecklist);

  const dryRunRow = mk('div', null, 'clean-l3-dry-run-row');
  dryRunRow.append(testBtn(
    relState.dryRunBusy ? '演练中…' : '本地模拟发版演练',
    'clean-l3-dry-run-btn',
    relState.dryRunBusy ? 'st-btn is-loading' : 'st-btn',
    async () => {
      if (typeof apiPost !== 'function') return;
      relState.dryRunBusy = true;
      remountReleaseIfActive();
      try {
        const res = await apiPost('/api/studio/release/dry-run', { tier: relState.preflight?.tier || 'L1' });
        const { csrfToken: _dropCsrf, nextCsrfToken: _dropNextCsrf, ...cleanDryRun } = (res && typeof res === 'object') ? res : {};
        relState.dryRunResult = cleanDryRun;
        onToast?.('已完成本地模拟发版演练（零远端写入）', { tone: 'emerald' });
      } catch (err) {
        onToast?.(err?.message || '模拟发版演练受阻', { tone: 'warn' });
      } finally {
        relState.dryRunBusy = false;
        remountReleaseIfActive();
        const scrollDryRunIntoView = () => {
          try {
            const resNode = doc?.querySelector?.('[data-testid="clean-l3-dry-run-result"]');
            resNode?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
          } catch {}
        };
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => requestAnimationFrame(scrollDryRunIntoView));
        } else {
          scrollDryRunIntoView();
        }
      }
    },
    relState.dryRunBusy,
  ));
  relFoldBody.append(dryRunRow);
  if (relState.dryRunResult) {
    const dr = relState.dryRunResult;
    const drBox = mk('div', null, 'st-wb-subcard st-focus-stack');
    drBox.setAttribute('data-testid', 'clean-l3-dry-run-result');
    const drHead = mk('div', null, 'st-focus-card-head');
    const drBadgeText = dr.ok === false
      ? '演练发现阻塞告警'
      : (promoteBlockedAny
        ? '离线预检演练通过（仅校验打包与脱敏，正式发布仍受上方准出项约束）'
        : '离线预检演练通过（零远端写入）');
    const drBadgeTone = dr.ok === false ? 'amber' : (promoteBlockedAny ? 'indigo' : 'emerald');
    drHead.append(
      mk('strong', '本地模拟发版演练结论（中文摘要）'),
      badge(drBadgeText, drBadgeTone, { withDot: true }),
    );
    const summaryGrid = mk('div', null, 'st-dry-run-summary-grid');
    const unitsArr = Array.isArray(dr.units) ? dr.units : (Array.isArray(dr.releaseUnits) ? dr.releaseUnits : []);
    const unitsCount = unitsArr.length || dr.unitCount || 1;
    const unitNames = unitsArr
      .map(u => String(u?.name || u?.id || u?.pkgName || '').trim())
      .filter(Boolean)
      .slice(0, 3)
      .join('、') || curRepoName;
    const rawDigest = String(dr.configDigest || dr.planDigest || dr.digest || dr.sha256 || '').trim();
    const digestShort = rawDigest ? `${rawDigest.slice(0, 16)}…` : `${curRepoName} v${relState.packVersion || '1.0.0'} 离线清单已核对`;
    const dryRunFacts = [
      [
        '演练范围结论',
        dr.ok !== false
          ? (promoteBlockedAny
            ? `打包与脱敏配置预检通过（正式发布仍需补齐上方 ${Math.max(1, gateMissingReasons.length)} 项准出条件）`
            : '打包、脱敏与发布准出配置全部通过')
          : (dr.error || '存在需关注的阻塞项'),
      ],
      ['远端副作用', dr.remoteSideEffects === false || dr.offlineDryRunOnly !== false ? '零远端写入（未推送、未打标签、未发布）' : '请核查远端设置'],
      ['检查发布单元', `${unitsCount} 个受管发布单元（${unitNames}）`],
      ['白名单与剔除边界', '仅纳入公开技能与源码白名单；已剔除 .env、eval-vault、私钥与本机缓存'],
      ['校验摘要标识', digestShort],
    ];
    for (const [kLbl, vTxt] of dryRunFacts) {
      const kv = mk('div', null, 'st-dry-run-kv');
      kv.append(mk('span', kLbl, 'st-muted-xs'), mk('strong', String(vTxt)));
      summaryGrid.append(kv);
    }
    const rawJsonFold = mk('details', null, 'st-inline-files-fold');
    rawJsonFold.setAttribute('data-testid', 'release-dry-run-raw-json');
    rawJsonFold.append(
      mk('summary', '查看原始演练 JSON'),
      mk('pre', JSON.stringify(dr, null, 2), 'st-code-block'),
    );
    drBox.append(drHead, summaryGrid, rawJsonFold);
    relFoldBody.append(drBox);
  }
  relFold.append(relFoldBody);
  return relFold;
}
