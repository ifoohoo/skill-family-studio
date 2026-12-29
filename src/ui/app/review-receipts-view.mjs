// @requirement REQ-STUDIO-024
// @feature STU025
// @scenario S-030
// @design design-studio-ui-architecture

import { t, formatList } from '../../i18n.mjs';
function formatPlainReviewer(reviewer) {
  const raw = String(reviewer || '').trim();
  if (!raw) return '';
  if (
    /@unit-uuid/i.test(raw)
    || /unit-uuid[-_a-z0-9]*/i.test(raw)
    || /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.test(raw)
    || /^(research|subagent|reviewer)@/i.test(raw)
  ) {
    return t('requirements.independent_readonly_review');
  }
  return raw;
}

function formatPlainDecision(decision) {
  const code = String(decision || '').trim().toUpperCase();
  if (!code) return '';
  if (code === 'PASS_WITH_RESIDUAL_MINOR' || code === 'CONDITIONAL_PASS') return t('requirements.items_pass_items');
  if (code === 'PASS' || code === 'APPROVED' || code === 'ACCEPTED') return t('requirements.review_pass');
  if (code === 'FAIL' || code === 'FAILED' || code === 'REJECT' || code === 'REJECTED' || code === 'BLOCK' || code === 'BLOCKED') return t('requirements.failed');
  return String(decision).trim();
}

function isStrictlyIndependentReceipt(rec) {
  if (!rec || typeof rec !== 'object') return false;
  if (String(rec.independenceStatus || '').trim().toLowerCase() === 'same_family_self_review') return false;
  return rec.independent === true;
}

function resolveIndReviewMeta(indRev) {
  if (!indRev) return null;
  const indStatus = String(indRev.independenceStatus || '').trim().toLowerCase();
  const explicitlyNonIndependent = indStatus === 'same_family_self_review' || indRev.independent === false;
  const decisionCode = String(indRev.decision || indRev.verdict || '').trim().toUpperCase();
  const verdictPassing = decisionCode === 'PASS' || decisionCode === 'APPROVED' || decisionCode === 'ACCEPTED'
    || (indRev.verdictPassing === true && decisionCode === '');
  if (explicitlyNonIndependent) {
    const receiptPassed = verdictPassing || indRev.isPassing === true
      || decisionCode === 'CONDITIONAL_PASS' || decisionCode === 'PASS_WITH_RESIDUAL_MINOR';
    if (!receiptPassed) {
      return { shortLabel: t('requirements.ai_failed'), fullLabel: t('requirements.ai_independent_review_failed'), tone: 'rose' };
    }
    const nonIndependentLabel = t('requirements.receipt_independent');
    if (verdictPassing) {
      return { shortLabel: nonIndependentLabel, fullLabel: nonIndependentLabel, tone: 'amber' };
    }
    return { shortLabel: t('requirements.independent'), fullLabel: nonIndependentLabel, tone: 'amber' };
  }
  if (!indRev.isPassing) {
    return { shortLabel: t('requirements.ai_failed'), fullLabel: t('requirements.ai_independent_review_failed'), tone: 'rose' };
  }
  if (decisionCode === 'CONDITIONAL_PASS' || decisionCode === 'PASS_WITH_RESIDUAL_MINOR') {
    return { shortLabel: t('requirements.items_pass'), fullLabel: t('requirements.items_pass_cells_pass'), tone: 'amber' };
  }
  if (indRev.hashStatus === 'matched') {
    return { shortLabel: t('requirements.ai'), fullLabel: t('requirements.ai_independent_review_hash_alignment'), tone: 'emerald' };
  }
  return { shortLabel: t('requirements.ai_drift'), fullLabel: t('requirements.ai_receipt_hash_drift'), tone: 'amber' };
}

export function createIndependentReviewPill(doc, indRev, { createBadge }) {
  const meta = resolveIndReviewMeta(indRev);
  if (!meta) return null;
  const pill = createBadge(doc, meta.shortLabel, meta.tone, { withDot: true });
  pill.classList.add('st-ind-review-pill');
  pill.dataset.reviewFile = indRev.reviewFile || '';
  pill.dataset.reviewDecision = indRev.decision || '';
  pill.dataset.hashStatus = indRev.hashStatus || '';
  const plainReviewer = formatPlainReviewer(indRev.reviewer);
  const parts = [
    (isStrictlyIndependentReceipt(indRev)
      ? t('requirements.ai_independent_review_receipt_indrev_filename_indrev_reviewfile_review_json', { file_name: indRev.fileName || indRev.reviewFile || 'review.json' })
      : t('requirements.ai_assisted_self_review_record_file', { file_name: indRev.fileName || indRev.reviewFile || 'review.json' })),
    t('requirements.review_conclusion_formatplaindecision_indrev_decision', { format_plain_decision: formatPlainDecision(indRev.decision) || '-' }),
    (indRev.hashStatus === 'matched'
      ? t('requirements.receipt_hash_matched')
      : (indRev.hashStatus === 'drifted' ? t('requirements.receipt_hash_drifted') : t('requirements.receipt_hash_unpassed'))),
    plainReviewer ? t('requirements.review_plainreviewer', { plain_reviewer: plainReviewer }) : '',
    t('requirements.note_ai_independent_review_cannot_human_signoff'),
  ].filter(Boolean);
  pill.title = parts.join(' | ');
  return pill;
}

export function renderDocumentIndependentReviewStrip(doc, indRev, { createBadge }) {
  const meta = resolveIndReviewMeta(indRev);
  if (!meta) return null;
  const strip = doc.createElement('div');
  strip.className = 'st-contract-pair-bar st-ind-review-strip';
  strip.setAttribute('data-testid', 'reader-independent-review-strip');

  const left = doc.createElement('div');
  left.className = 'st-graph-controls';
  const lbl = doc.createElement('strong');
  lbl.textContent = isStrictlyIndependentReceipt(indRev)
    ? t('requirements.ai_independent_review_receipt')
    : t('requirements.ai_assisted_self_review_record');
  lbl.className = 'st-muted-xs';
  const badgeNode = createBadge(doc, meta.fullLabel, meta.tone, { withDot: true });
  const plainVerdict = formatPlainDecision(indRev.decision);
  const rawFileName = indRev.fileName || indRev.reviewFile || 'review.json';
  const detail = doc.createElement('span');
  detail.className = 'st-muted-xs st-tabular';
  detail.title = rawFileName;
  detail.textContent = [
    t('requirements.receipt_record_display_label'),
    plainVerdict ? t('requirements.conclusion_plainverdict', { plain_verdict: plainVerdict }) : '',
  ].filter(Boolean).join(' | ');
  left.append(lbl, badgeNode, detail);

  const right = doc.createElement('span');
  right.className = 'st-muted-xs';
  right.textContent = t('requirements.independent_verify_reference_confirm_pass');

  strip.append(left, right);
  const warningsList = Array.isArray(indRev.warnings) ? indRev.warnings : [];
  if (indRev.decision || indRev.reviewer || indRev.summary || warningsList.length > 0) {
    const det = doc.createElement('details');
    det.className = 'st-ind-review-details';
    const sum = doc.createElement('summary');
    sum.textContent = warningsList.length > 0
      ? t('requirements.expand_review_warning_warningslist_length_items', { length: warningsList.length })
      : t('requirements.expand_receipt_details_original_review_record');
    const body = doc.createElement('div');
    body.className = 'st-ind-review-details-body st-muted-xs';
    const plainReviewer = formatPlainReviewer(indRev.reviewer);
    body.textContent = [
      rawFileName ? t('requirements.receipt_file_in_details', { file_name: rawFileName }) : '',
      indRev.summary ? t('requirements.summary_indrev_summary', { summary: indRev.summary }) : '',
      warningsList.length > 0 ? t('requirements.warning_warningslist_join', { join: warningsList.join('；') }) : '',
      indRev.decision ? t('requirements.original_indrev_decision', { decision: indRev.decision }) : '',
      plainReviewer ? t('requirements.review_plainreviewer', { plain_reviewer: plainReviewer }) : '',
    ].filter(Boolean).join(' | ');
    det.append(sum, body);
    strip.append(det);
  }
  return strip;
}

export function renderIndependentReviewSummaryBanner(
  doc,
  summary,
  humanProgress = null,
  { createBadge, compact = false } = {},
) {
  if (!summary || Number(summary.totalReceipts || 0) === 0) return null;
  const passing = Number(summary.passingReceipts || 0);
  const failedTargets = Number(summary.failedTargets || 0);
  const matched = Number(summary.matchedTargets || 0);
  const drifted = Number(summary.driftedTargets || 0);
  const totalReceipts = Number(summary.totalReceipts || 0);
  const receipts = Array.isArray(summary.receipts) ? summary.receipts : [];
  const latestRec = receipts[receipts.length - 1] || null;
  const decided = Number(humanProgress?.decided || 0);
  const humanDecided = Number(humanProgress?.humanDecided ?? decided);
  const humanPending = Number(humanProgress?.humanPending || 0);
  const missingIndependent = Number(humanProgress?.missingIndependentReceiptCount || 0);
  const totalHuman = Number(humanProgress?.total || 0);
  const isNonIndependentReceipt = rec => Boolean(rec && (
    rec.nonIndependent === true
    || rec.independenceStatus === 'same_family_self_review'
    || (rec.verdictPassing === true && rec.isPassing === false)
  ));
  const nonIndependentReceiptCount = receipts.filter(isNonIndependentReceipt).length;
  const latestIsNonIndependentPass = isNonIndependentReceipt(latestRec);
  const hasStrictlyIndependentReceipt = receipts.some(isStrictlyIndependentReceipt);

  let aiTone = 'zinc';
  let aiBadgeText = t('requirements.ai_independent_review');
  if (failedTargets > 0 || (latestRec && !latestRec.isPassing && !latestIsNonIndependentPass)) {
    aiTone = 'rose';
    aiBadgeText = failedTargets > 0 ? t('requirements.ai_review_failed_failedtargets_items', { failed_targets: failedTargets }) : t('requirements.ai_review_failed_totalreceipts_copies', { total_receipts: totalReceipts });
  } else if (drifted > 0) {
    aiTone = 'amber';
    aiBadgeText = t('requirements.ai_receipt_drift_drifted_items', { drifted: drifted });
  } else if (passing > 0) {
    aiTone = 'emerald';
    aiBadgeText = compact ? t('requirements.ai_independent_review_matched_items_alignment', { matched: matched }) : t('requirements.ai_independent_review_approved_passing_copies_receipt_matched_items_hash_alignment', { passing: passing, matched: matched });
  } else if (nonIndependentReceiptCount > 0) {
    aiTone = 'amber';
    aiBadgeText = t('requirements.ai_self_review_receipts_count', { count: nonIndependentReceiptCount });
  }

  let humanBadgeText = totalHuman > 0
    ? (decided >= totalHuman ? t('requirements.human_confirm_decided_totalhuman_round', { decided: decided, total_human: totalHuman }) : t('requirements.human_confirm_decided_totalhuman_round', { decided: decided, total_human: totalHuman }))
    : t('requirements.human_confirm_round');
  let humanTone = totalHuman > 0 && decided >= totalHuman ? 'emerald' : 'indigo';
  if (totalHuman > 0 && missingIndependent > 0) {
    if (humanPending > 0) {
      humanBadgeText = t('requirements.human_confirmed_pending_missing_independent', {
        decided: humanDecided,
        total: totalHuman,
        pending: humanPending,
        missing_indep: missingIndependent,
      });
      humanTone = 'amber';
    } else if (humanDecided >= totalHuman) {
      humanBadgeText = t('requirements.human_confirmed_missing_independent', {
        decided: humanDecided,
        total: totalHuman,
        missing_indep: missingIndependent,
      });
      humanTone = 'amber';
    }
  }

  const box = doc.createElement('div');
  box.className = compact ? 'st-card st-ind-review-compact' : 'st-provenance-card st-ind-review-summary';
  box.setAttribute('data-testid', compact ? 'sidebar-independent-review-banner' : 'alignment-independent-review-banner');

  const top = doc.createElement('div');
  top.className = 'st-graph-controls';
  const titleEl = doc.createElement('strong');
  titleEl.textContent = hasStrictlyIndependentReceipt
    ? (compact ? t('requirements.independent_review_receipt_human_confirm') : t('requirements.independent_ai_review_receipt_human_item_by_item_signoff_verify'))
    : t('requirements.ai_assisted_self_review_record');
  const aiBadge = createBadge(doc, aiBadgeText, aiTone, { withDot: true });
  const humanBadge = createBadge(doc, humanBadgeText, humanTone, { withDot: true });
  top.append(titleEl, aiBadge, humanBadge);

  const metaLine = doc.createElement('div');
  metaLine.className = 'st-muted-xs st-tabular';
  const receiptNames = formatList(receipts.map(r => r.fileName || r.reviewFile).filter(Boolean));
  const plainLatestVerdict = latestRec?.decision ? formatPlainDecision(latestRec.decision) : '';
  const decisionNote = plainLatestVerdict ? t('requirements.receipt_meta_decision', { verdict: plainLatestVerdict }) : '';
  const coveredCount = matched + drifted + failedTargets;
  const unmatchedCount = totalHuman > 0 && coveredCount > 0 ? Math.max(0, totalHuman - coveredCount) : 0;
  const alignNote = drifted > 0
    ? (unmatchedCount > 0
      ? t('requirements.receipt_meta_align_drifted_unmatched', { matched: matched, drifted: drifted, unmatched: unmatchedCount })
      : t('requirements.receipt_meta_align_drifted', { matched: matched, drifted: drifted }))
    : (unmatchedCount > 0
      ? t('requirements.receipt_meta_align_unmatched', { matched: matched, unmatched: unmatchedCount })
      : t('requirements.receipt_meta_align', { matched: matched }));
  const metaParts = [
    t('requirements.receipt_meta_base', { names: receiptNames || 'artifacts/reviews/*.review.json' }),
    ...(decisionNote ? [decisionNote] : []),
    alignNote,
  ];
  metaLine.textContent = metaParts.join(' | ') + '。' + t('requirements.receipt_meta_footnote');

  if (compact) {
    const fold = doc.createElement('details');
    fold.className = 'st-ind-review-details';
    fold.setAttribute('data-testid', 'sidebar-review-receipts-fold');
    const foldSum = doc.createElement('summary');
    foldSum.textContent = drifted > 0
      ? t('requirements.receipt_fold_summary_drifted', { total: totalReceipts, matched: matched, drifted: drifted })
      : t('requirements.receipt_fold_summary', { total: totalReceipts, matched: matched });
    const foldBody = doc.createElement('div');
    foldBody.className = 'st-ind-review-details-body';
    foldBody.append(metaLine);
    if (latestRec?.decision) {
      const plainLatestReviewer = formatPlainReviewer(latestRec.reviewer);
      const rawLine = doc.createElement('div');
      rawLine.className = 'st-muted-xs';
      rawLine.textContent = [
        t('requirements.original_latestrec_decision', { decision: latestRec.decision }),
        plainLatestReviewer ? t('requirements.review_plainlatestreviewer', { plain_latest_reviewer: plainLatestReviewer }) : '',
        latestRec.fileName ? t('requirements.latest_receipt_latestrec_filename', { file_name: latestRec.fileName }) : '',
      ].filter(Boolean).join(' | ');
      foldBody.append(rawLine);
    }
    fold.append(foldSum, foldBody);
    box.append(top, fold);
    return box;
  }

  box.append(top, metaLine);
  if (latestRec?.decision) {
    const det = doc.createElement('details');
    det.className = 'st-ind-review-details';
    const sum = doc.createElement('summary');
    sum.textContent = t('requirements.original_review_conclusion');
    const body = doc.createElement('div');
    body.className = 'st-ind-review-details-body st-muted-xs';
    const plainLatestReviewer = formatPlainReviewer(latestRec.reviewer);
    body.textContent = [
      t('requirements.original_latestrec_decision', { decision: latestRec.decision }),
      plainLatestReviewer ? t('requirements.review_plainlatestreviewer', { plain_latest_reviewer: plainLatestReviewer }) : '',
    ].filter(Boolean).join(' | ');
    det.append(sum, body);
    box.append(det);
  }
  return box;
}
