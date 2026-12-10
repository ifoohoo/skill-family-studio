// @requirement REQ-STUDIO-024
// @feature STU025
// @scenario S-030
// @design design-studio-ui-architecture

function resolveIndReviewMeta(indRev) {
  if (!indRev) return null;
  if (!indRev.isPassing) {
    return { shortLabel: 'AI未通过', fullLabel: 'AI 独立审阅未通过', tone: 'rose' };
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
  const parts = [
    `AI 独立审阅收据：${indRev.fileName || indRev.reviewFile || 'review.json'}`,
    `裁决结论：${indRev.decision || '-'}`,
    `文件哈希状态：${indRev.hashStatus === 'matched' ? 'SHA-256 一致' : (indRev.hashStatus === 'drifted' ? '摘要已变更待复核' : '未通过')}`,
    indRev.reviewer ? `审阅主体：${indRev.reviewer}` : '',
    '说明：AI 独立审阅不能替代人类人工签收',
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
  const detail = doc.createElement('span');
  detail.className = 'st-muted-xs st-tabular';
  detail.textContent = [
    indRev.fileName || indRev.reviewFile || 'review.json',
    indRev.decision ? `裁决 ${indRev.decision}` : '',
    indRev.reviewer ? `审阅者 ${indRev.reviewer}` : '',
  ].filter(Boolean).join(' | ');
  left.append(lbl, badgeNode, detail);

  const right = doc.createElement('span');
  right.className = 'st-muted-xs';
  right.textContent = '仅体现独立审阅核验，人类确认仍以审阅通过为准';

  strip.append(left, right);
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
  titleEl.textContent = compact ? '独立审阅收据与人工确认区分' : '独立 AI 审阅收据（*.review.json）与人类签收双轨核验';
  const aiBadge = createBadge(doc, aiBadgeText, aiTone, { withDot: true });
  const humanBadge = createBadge(
    doc,
    totalHuman > 0
      ? (decided >= totalHuman ? `人类签收已完成 (${decided}/${totalHuman})` : `待人类确认 (${decided}/${totalHuman})`)
      : '待人类确认',
    totalHuman > 0 && decided >= totalHuman ? 'emerald' : 'indigo',
    { withDot: true },
  );
  top.append(titleEl, aiBadge, humanBadge);

  const metaLine = doc.createElement('div');
  metaLine.className = 'st-muted-xs st-tabular';
  const receiptNames = receipts.map(r => r.fileName || r.reviewFile).filter(Boolean).join('、');
  const decisionNote = latestRec?.decision ? ` | 裁决：${latestRec.decision}` : '';
  const alignNote = ` | 哈希对齐 ${matched} 项${drifted > 0 ? `，漂移 ${drifted} 项` : ''}`;
  metaLine.textContent = `收据文件：${receiptNames || 'artifacts/reviews/*.review.json'}${decisionNote}${alignNote}。注：AI 独立审阅收据不替代人类人工确认。`;

  box.append(top, metaLine);
  return box;
}
