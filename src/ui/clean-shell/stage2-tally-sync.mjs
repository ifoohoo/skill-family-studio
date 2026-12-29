// @requirement REQ-STUDIO-048
// @spec SPEC-STUDIO-20261229-1
// 阶段②逐篇审阅页签与顶部总览计数条同源实时同步 helper（读取 computeActiveReviewGateState 单一事实源）。

import { t } from '../../i18n.mjs';

export function formatStage2ReviewSubTabLabel(gate = {}) {
  const activeTotal = Number(gate?.activeTotal || 0);
  const humanDecided = Number(gate?.humanDecided ?? 0);
  const humanPending = Number(gate?.humanPending ?? Math.max(0, activeTotal - humanDecided));
  const missingIndependent = Number(gate?.missingIndependentReceiptCount || 0);
  if (missingIndependent > 0) {
    return humanPending > 0
      ? t('common.per_doc_doc_review_human_pending_missing_independent', {
          review_decided: humanDecided,
          review_total: activeTotal,
          review_pending: humanPending,
          missing_independent_receipt_count: missingIndependent,
        })
      : t('common.per_doc_doc_review_human_missing_independent', {
          review_decided: humanDecided,
          review_total: activeTotal,
          missing_independent_receipt_count: missingIndependent,
        });
  }
  if (activeTotal > 0) {
    return t('common.per_doc_doc_review_number_reviewdecided_0_number_reviewtotal', {
      review_decided: humanDecided,
      review_total: activeTotal,
    });
  }
  return t('common.per_doc_doc_review');
}

export function syncStage2ReviewTallyStripInDom(doc, gate = {}) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return 0;
  const counts = {
    active: Number(gate?.activeTotal || 0),
    baseline_reference: Number(gate?.baselineTotal || 0) + Number(gate?.referenceTotal || 0),
    human_pending: Number(gate?.humanPending ?? 0),
    missing_receipt: Number(gate?.missingIndependentReceiptCount || 0),
  };
  const labels = {
    active: t('shell.review_tally_active', { count: counts.active }),
    baseline_reference: t('shell.review_tally_baseline_reference', { count: counts.baseline_reference }),
    human_pending: t('shell.review_tally_human_pending', { count: counts.human_pending }),
    missing_receipt: t('shell.review_tally_missing_receipt', { count: counts.missing_receipt }),
  };
  const strips = doc.querySelectorAll('[data-testid="review-tally-strip"]') || [];
  let updated = 0;
  for (const strip of strips) {
    if (!strip) continue;
    if (strip.dataset) {
      strip.dataset.tallyActive = String(counts.active);
      strip.dataset.tallyBaselineReference = String(counts.baseline_reference);
      strip.dataset.tallyHumanPending = String(counts.human_pending);
      strip.dataset.tallyMissingReceipt = String(counts.missing_receipt);
    }
    const pills = strip.querySelectorAll?.('[data-tally-kind]') || [];
    for (const pill of pills) {
      const kind = pill?.dataset?.tallyKind || pill?.getAttribute?.('data-tally-kind') || '';
      if (kind && Object.hasOwn(labels, kind)) {
        pill.textContent = labels[kind];
      }
    }
    updated += 1;
  }
  const tabBtn = doc.getElementById?.('stage2TabReviewBtn');
  if (tabBtn) {
    tabBtn.textContent = formatStage2ReviewSubTabLabel(gate);
  }
  return updated;
}
