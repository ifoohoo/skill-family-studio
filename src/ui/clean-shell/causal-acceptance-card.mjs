// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// CHG-V018-03 阶段⑤五行只读《闭环因果时序核收卡》渲染器

import { t } from '../../i18n.mjs';

function verdictTone(verdict) {
  if (verdict === 'PASS') return 'emerald';
  if (verdict === 'UNMANAGED_EDITS') return 'rose';
  return 'amber';
}

function verdictBadgeLabel(verdict) {
  if (verdict === 'UNKNOWN') return t('common.v018_causal_verdict_unknown');
  return verdict;
}

function hasUnknownVerdict(causalAcceptance) {
  if (!causalAcceptance || typeof causalAcceptance !== 'object') return false;
  if (String(causalAcceptance.verdict || '') === 'UNKNOWN') return true;
  const rows = Array.isArray(causalAcceptance.rows) ? causalAcceptance.rows : [];
  return rows.some(row => String(row?.verdict || '') === 'UNKNOWN');
}

function resolveSnapshotValue(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const head = typeof snapshot.head === 'string' && snapshot.head ? snapshot.head : t('common.v018_causal_no_snapshot');
  const dirty = typeof snapshot.dirtyHash === 'string' && snapshot.dirtyHash ? snapshot.dirtyHash : t('common.v018_causal_bad_dirty');
  const runs = typeof snapshot.runsHash === 'string' && snapshot.runsHash ? snapshot.runsHash : t('common.v018_causal_bad_dirty');
  return { head, dirty, runs };
}

export function renderCausalUnknownActionStrip({
  mk,
  testBtn,
  causalAcceptance,
  isReadOnlyConsumer = false,
  writable = true,
  onOpenExecutionDrawer = null,
  onOpenTab = null,
} = {}) {
  if (isReadOnlyConsumer || !mk || typeof mk !== 'function' || typeof testBtn !== 'function') return null;
  if (!hasUnknownVerdict(causalAcceptance)) return null;
  const canOpenDrawer = Boolean(writable && typeof onOpenExecutionDrawer === 'function');
  const canOpenStage4 = typeof onOpenTab === 'function';
  if (!canOpenDrawer && !canOpenStage4) return null;
  const strip = mk('div', null, 'st-wb-subcard st-graph-controls st-causal-unknown-actions');
  strip.setAttribute('data-testid', 'release-causal-unknown-actions');
  strip.append(mk('span', t('common.v018_causal_unknown_hint'), 'st-muted-xs'));
  if (canOpenDrawer) {
    strip.append(testBtn(
      t('common.v018_causal_open_lock_drawer_btn'),
      'release-causal-open-lock-drawer-btn',
      'st-btn st-btn-xs',
      () => onOpenExecutionDrawer({ actionId: 'version_lock_refresh' }),
    ));
  }
  if (canOpenStage4) {
    strip.append(testBtn(
      t('common.v018_causal_go_stage4_btn'),
      'release-causal-go-stage4-btn',
      'st-btn st-btn-xs',
      () => onOpenTab('tests'),
    ));
  }
  return strip;
}

export function renderCausalAcceptanceCard({ mk, badge, causalAcceptance } = {}) {
  if (!mk || typeof mk !== 'function') return null;
  if (!causalAcceptance || typeof causalAcceptance !== 'object') return null;
  const rows = Array.isArray(causalAcceptance.rows) ? causalAcceptance.rows : [];
  if (rows.length === 0) return null;
  const overallVerdict = String(causalAcceptance.verdict || 'UNKNOWN');
  const isUnmanaged = overallVerdict === 'UNMANAGED_EDITS';
  const isUnknownOverall = overallVerdict === 'UNKNOWN';
  const card = mk('section', null, `st-card st-wb-panel-card st-causal-acceptance-card${isUnmanaged ? ' is-unmanaged is-warn' : ''}`);
  card.setAttribute('data-testid', 'causal-acceptance-card');
  card.setAttribute('data-verdict', overallVerdict);
  card.setAttribute('data-readonly', '1');
  if (isUnmanaged) card.setAttribute('role', 'alert');

  const head = mk('div', null, 'st-focus-card-head');
  const overallLabel = verdictBadgeLabel(overallVerdict);
  head.append(
    mk('strong', t('common.v018_causal_title')),
    mk('span', t('common.v018_causal_readonly'), 'st-muted-xs'),
    badge ? badge(overallLabel, verdictTone(overallVerdict), { withDot: true }) : overallLabel,
  );
  card.append(head);

  if (isUnmanaged) {
    const alert = mk('div', t('common.v018_causal_unmanaged_alert'), 'st-notice-banner is-danger');
    alert.setAttribute('data-testid', 'causal-acceptance-alert');
    alert.setAttribute('role', 'alert');
    card.append(alert);
  } else if (isUnknownOverall) {
    const unknownHint = mk('div', t('common.v018_causal_unknown_hint'), 'st-notice-banner is-warn');
    unknownHint.setAttribute('data-testid', 'causal-acceptance-unknown-hint');
    card.append(unknownHint);
  }

  const anomalies = Array.isArray(causalAcceptance.anomalies) ? causalAcceptance.anomalies : [];
  if (anomalies.length > 0) {
    const anomalyRow = mk('div', `${t('common.v018_causal_anomalies')}：${anomalies.join(' / ')}`, 'st-muted-xs');
    anomalyRow.setAttribute('data-testid', 'causal-acceptance-anomalies');
    card.append(anomalyRow);
  }
  const range = causalAcceptance.unmanagedEdits?.snapshotRange || null;
  if (range && typeof range === 'object') {
    const parts = [
      t('common.v018_causal_range'),
      `${String(range.startedAt || '-')} ~ ${String(range.endedAt || '-')}`,
      `${t('common.v018_causal_affected_head')}: ${String(range.affectedHead || '-')}`,
    ];
    const rangeEl = mk('div', parts.join(' | '), 'st-muted-xs st-tabular');
    rangeEl.setAttribute('data-testid', 'causal-acceptance-snapshot-range');
    card.append(rangeEl);
  }

  const externalSet = new Set(
    (Array.isArray(causalAcceptance.runsProvenance?.externalImported)
      ? causalAcceptance.runsProvenance.externalImported
      : [])
      .map(item => String(item?.path || ''))
      .filter(Boolean),
  );

  const list = mk('div', null, 'st-focus-stack st-causal-rows');
  list.setAttribute('data-testid', 'causal-acceptance-rows');
  for (const row of rows) {
    const rowKey = String(row?.rowKey || '');
    const rowVerdict = String(row?.verdict || 'UNKNOWN');
    const rowUnmanaged = rowVerdict === 'UNMANAGED_EDITS';
    const rowEl = mk('div', null, `st-wb-subcard st-causal-row is-${rowVerdict.toLowerCase()}${rowUnmanaged ? ' is-warn' : ''}`);
    rowEl.setAttribute('data-testid', `causal-row-${rowKey}`);
    rowEl.setAttribute('data-row-key', rowKey);
    rowEl.setAttribute('data-verdict', rowVerdict);
    if (rowUnmanaged) rowEl.setAttribute('role', 'alert');

    const rowHead = mk('div', null, 'st-focus-card-head');
    const left = mk('div', null, 'st-graph-controls');
    left.append(mk('strong', String(row?.label || rowKey)));
    if (row?.time) left.append(mk('span', `${t('common.v018_causal_time')}: ${String(row.time)}`, 'st-muted-xs st-tabular'));
    const rowLabel = verdictBadgeLabel(rowVerdict);
    rowHead.append(
      left,
      badge ? badge(rowLabel, verdictTone(rowVerdict), { withDot: true }) : rowLabel,
    );
    rowEl.append(rowHead);

    if (row?.summary) rowEl.append(mk('div', String(row.summary), 'st-muted-xs'));
    if (rowVerdict === 'UNKNOWN') {
      const rowUnknownHint = mk('div', t('common.v018_causal_row_unknown_hint'), 'st-muted-xs');
      rowUnknownHint.setAttribute('data-testid', `causal-row-unknown-hint-${rowKey}`);
      rowEl.append(rowUnknownHint);
    }
    if (rowUnmanaged) {
      rowEl.append(mk('div', t('common.v018_causal_unmanaged_alert'), 'st-notice-banner is-danger'));
    }

    const snap = resolveSnapshotValue(row?.snapshot);
    if (snap) {
      const snapEl = mk('div', `${t('common.v018_causal_snapshot')}: ${t('common.v018_causal_snapshot_head')}=${snap.head} | ${t('common.v018_causal_snapshot_dirty')}=${snap.dirty} | ${t('common.v018_causal_snapshot_runs')}=${snap.runs}`, 'st-muted-xs st-tabular');
      snapEl.setAttribute('data-testid', `causal-row-snapshot-${rowKey}`);
      rowEl.append(snapEl);
    } else {
      rowEl.append(mk('div', `${t('common.v018_causal_snapshot')}: ${t('common.v018_causal_no_snapshot')}`, 'st-muted-xs st-tabular'));
    }

    const files = Array.isArray(row?.files) ? row.files : [];
    const fileBox = mk('div', null, 'st-muted-xs st-tabular');
    fileBox.setAttribute('data-testid', `causal-row-files-${rowKey}`);
    const filesText = files.length === 0
      ? `${t('common.v018_causal_files')}: ${t('common.v018_causal_no_files')}`
      : `${t('common.v018_causal_files')}: ${files.map(filePath => (externalSet.has(filePath) ? `${filePath} [${t('common.v018_causal_external_imported')}]` : String(filePath))).join(' | ')}`;
    fileBox.textContent = filesText;
    rowEl.append(fileBox);

    const evidence = Array.isArray(row?.evidence) ? row.evidence : [];
    const evBox = mk('div', null, 'st-muted-xs st-tabular');
    evBox.setAttribute('data-testid', `causal-row-evidence-${rowKey}`);
    const evidenceText = evidence.length === 0
      ? `${t('common.v018_causal_evidence')}: ${t('common.v018_causal_no_files')}`
      : `${t('common.v018_causal_evidence')}: ${evidence.map(ev => `${ev?.kind ? `${String(ev.kind)}:` : ''}${String(ev?.ref || '')}`).join(' | ')}`;
    evBox.textContent = evidenceText;
    rowEl.append(evBox);
    list.append(rowEl);
  }
  card.append(list);
  return card;
}
