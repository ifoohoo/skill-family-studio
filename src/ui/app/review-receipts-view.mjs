// @requirement REQ-STUDIO-024
// @feature STU025
// @scenario S-030
// @design design-studio-ui-architecture

function formatPlainReviewer(reviewer) {
  const raw = String(reviewer || '').trim();
  if (!raw) return '';
  if (
    /@unit-uuid/i.test(raw)
    || /unit-uuid[-_a-z0-9]*/i.test(raw)
    || /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.test(raw)
    || /^(research|subagent|reviewer)@/i.test(raw)
  ) {
    return '独立只读审阅器';
  }
  return raw;
}

function formatPlainDecision(decision) {
  const code = String(decision || '').trim().toUpperCase();
  if (!code) return '';
  if (code === 'PASS_WITH_RESIDUAL_MINOR' || code === 'CONDITIONAL_PASS') return '有条件通过（含轻微待完善项）';
  if (code === 'PASS' || code === 'APPROVED' || code === 'ACCEPTED') return '审阅通过';
  if (code === 'FAIL' || code === 'FAILED' || code === 'REJECT' || code === 'REJECTED' || code === 'BLOCK' || code === 'BLOCKED') return '未通过';
  return String(decision).trim();
}

function resolveIndReviewMeta(indRev) {
  if (!indRev) return null;
  if (!indRev.isPassing) {
    return { shortLabel: 'AI未通过', fullLabel: 'AI 独立审阅未通过', tone: 'rose' };
  }
  const indStatus = String(indRev.independenceStatus || '').trim().toLowerCase();
  if (indStatus === 'same_family_self_review' || indRev.independent === false) {
    return { shortLabel: '非独立自审', fullLabel: '同族自审收据（不计入独立门禁）', tone: 'amber' };
  }
  const decisionCode = String(indRev.decision || indRev.verdict || '').trim().toUpperCase();
  if (decisionCode === 'CONDITIONAL_PASS' || decisionCode === 'PASS_WITH_RESIDUAL_MINOR') {
    return { shortLabel: '有条件通过', fullLabel: '有条件通过（严格门禁需 PASS）', tone: 'amber' };
  }
  if (indRev.hashStatus === 'matched') {
    return { shortLabel: 'AI已核', fullLabel: 'AI 独立审阅已核（哈希对齐）', tone: 'emerald' };
  }
  return { shortLabel: 'AI漂移', fullLabel: 'AI 收据哈希已漂移', tone: 'amber' };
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
    `AI 独立审阅收据：${indRev.fileName || indRev.reviewFile || 'review.json'}`,
    `审阅结论：${formatPlainDecision(indRev.decision) || '-'}`,
    `文件哈希状态：${indRev.hashStatus === 'matched' ? 'SHA-256 一致' : (indRev.hashStatus === 'drifted' ? '摘要已变更待复核' : '未通过')}`,
    plainReviewer ? `审阅主体：${plainReviewer}` : '',
    '说明：AI 独立审阅不能替代人工签收',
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
  lbl.textContent = 'AI 独立审阅收据：';
  lbl.className = 'st-muted-xs';
  const badgeNode = createBadge(doc, meta.fullLabel, meta.tone, { withDot: true });
  const plainVerdict = formatPlainDecision(indRev.decision);
  const detail = doc.createElement('span');
  detail.className = 'st-muted-xs st-tabular';
  detail.textContent = [
    indRev.fileName || indRev.reviewFile || 'review.json',
    plainVerdict ? `结论：${plainVerdict}` : '',
  ].filter(Boolean).join(' | ');
  left.append(lbl, badgeNode, detail);

  const right = doc.createElement('span');
  right.className = 'st-muted-xs';
  right.textContent = '仅作独立核验参考，仍需人类确认通过后才算定稿';

  strip.append(left, right);
  const warningsList = Array.isArray(indRev.warnings) ? indRev.warnings : [];
  if (indRev.decision || indRev.reviewer || indRev.summary || warningsList.length > 0) {
    const det = doc.createElement('details');
    det.className = 'st-ind-review-details';
    const sum = doc.createElement('summary');
    sum.textContent = warningsList.length > 0
      ? `展开审阅意见与轻微提醒 (${warningsList.length} 项)`
      : '展开收据详情（原始裁决与审阅记录）';
    const body = doc.createElement('div');
    body.className = 'st-ind-review-details-body st-muted-xs';
    const plainReviewer = formatPlainReviewer(indRev.reviewer);
    body.textContent = [
      indRev.summary ? `摘要：${indRev.summary}` : '',
      warningsList.length > 0 ? `轻微提醒：${warningsList.join('；')}` : '',
      indRev.decision ? `原始裁决码：${indRev.decision}` : '',
      plainReviewer ? `审阅主体：${plainReviewer}` : '',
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
  const totalHuman = Number(humanProgress?.total || 0);

  let aiTone = 'zinc';
  let aiBadgeText = 'AI 独立审阅已核';
  if (failedTargets > 0 || (latestRec && !latestRec.isPassing)) {
    aiTone = 'rose';
    aiBadgeText = failedTargets > 0 ? `AI 审阅未通过 (${failedTargets} 项)` : `AI 审阅未通过 (${totalReceipts} 份)`;
  } else if (drifted > 0) {
    aiTone = 'amber';
    aiBadgeText = `AI 收据存在漂移 (${drifted} 项)`;
  } else if (passing > 0) {
    aiTone = 'emerald';
    aiBadgeText = compact ? `AI 独立审阅已核 (${matched} 项对齐)` : `AI 独立审阅已通过 (${passing} 份收据 | ${matched} 项哈希对齐)`;
  }

  const box = doc.createElement('div');
  box.className = compact ? 'st-card st-ind-review-compact' : 'st-provenance-card st-ind-review-summary';
  box.setAttribute('data-testid', compact ? 'sidebar-independent-review-banner' : 'alignment-independent-review-banner');

  const top = doc.createElement('div');
  top.className = 'st-graph-controls';
  const titleEl = doc.createElement('strong');
  titleEl.textContent = compact ? '独立审阅收据与人工确认区分' : '独立 AI 审阅收据与人工逐篇签收核验';
  const aiBadge = createBadge(doc, aiBadgeText, aiTone, { withDot: true });
  const humanBadge = createBadge(
    doc,
    totalHuman > 0
      ? (decided >= totalHuman ? `已人工确认 (${decided}/${totalHuman})（本轮）` : `已人工确认 (${decided}/${totalHuman})（本轮）`)
      : '待人工确认（本轮）',
    totalHuman > 0 && decided >= totalHuman ? 'emerald' : 'indigo',
    { withDot: true },
  );
  top.append(titleEl, aiBadge, humanBadge);

  const metaLine = doc.createElement('div');
  metaLine.className = 'st-muted-xs st-tabular';
  const receiptNames = receipts.map(r => r.fileName || r.reviewFile).filter(Boolean).join('、');
  const plainLatestVerdict = latestRec?.decision ? formatPlainDecision(latestRec.decision) : '';
  const decisionNote = plainLatestVerdict ? ` | 结论：${plainLatestVerdict}` : '';
  const coveredCount = matched + drifted + failedTargets;
  const unmatchedCount = totalHuman > 0 && coveredCount > 0 ? Math.max(0, totalHuman - coveredCount) : 0;
  const alignNote = ` | 哈希对齐 ${matched} 项${drifted > 0 ? `，漂移 ${drifted} 项` : ''}${unmatchedCount > 0 ? `，另有 ${unmatchedCount} 篇尚无对应收据` : ''}`;
  metaLine.textContent = `收据文件：${receiptNames || 'artifacts/reviews/*.review.json'}${decisionNote}${alignNote}。注：AI 审阅收据不替代人工确认。`;

  if (compact) {
    const fold = doc.createElement('details');
    fold.className = 'st-ind-review-details';
    fold.setAttribute('data-testid', 'sidebar-review-receipts-fold');
    const foldSum = doc.createElement('summary');
    foldSum.textContent = `查看 ${totalReceipts} 份独立审阅收据明细（哈希对齐 ${matched}${drifted > 0 ? ` / 漂移 ${drifted}` : ''}）`;
    const foldBody = doc.createElement('div');
    foldBody.className = 'st-ind-review-details-body';
    foldBody.append(metaLine);
    if (latestRec?.decision) {
      const plainLatestReviewer = formatPlainReviewer(latestRec.reviewer);
      const rawLine = doc.createElement('div');
      rawLine.className = 'st-muted-xs';
      rawLine.textContent = [
        `原始裁决：${latestRec.decision}`,
        plainLatestReviewer ? `审阅主体：${plainLatestReviewer}` : '',
        latestRec.fileName ? `最新收据：${latestRec.fileName}` : '',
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
    sum.textContent = '查看原始审阅结论码';
    const body = doc.createElement('div');
    body.className = 'st-ind-review-details-body st-muted-xs';
    const plainLatestReviewer = formatPlainReviewer(latestRec.reviewer);
    body.textContent = [
      `原始裁决：${latestRec.decision}`,
      plainLatestReviewer ? `审阅主体：${plainLatestReviewer}` : '',
    ].filter(Boolean).join(' | ');
    det.append(sum, body);
    box.append(det);
  }
  return box;
}
