// @feature STU002
// @feature STU005

import { t } from '../i18n.mjs';
const SVG_NS = 'http://www.w3.org/2000/svg';

function svgNode(doc, tag, attrs = {}, text = null) {
  const n = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    n.setAttribute(k, String(v));
  }
  if (text !== null && text !== undefined) n.textContent = String(text);
  return n;
}

function addArrowMarker(doc, defs, id, color) {
  const marker = svgNode(doc, 'marker', {
    id,
    viewBox: '0 0 10 10',
    refX: '8.5',
    refY: '5',
    markerWidth: '6.5',
    markerHeight: '6.5',
    orient: 'auto-start-reverse',
  });
  marker.append(svgNode(doc, 'path', { d: 'M 0 1.2 L 10 5 L 0 8.8 z', fill: color }));
  defs.append(marker);
}

export function buildReviewStatusFlowSvg(doc = document) {
  const svg = svgNode(doc, 'svg', {
    viewBox: '0 0 920 285',
    class: 'st-guide-svg',
    role: 'img',
    'aria-label': t('graph.review_auto_manual_signoff'),
  });
  const defs = svgNode(doc, 'defs');
  addArrowMarker(doc, defs, 'st-flow-arrow-indigo', 'var(--st-indigo-fg)');
  addArrowMarker(doc, defs, 'st-flow-arrow-emerald', 'var(--st-emerald-fg)');
  addArrowMarker(doc, defs, 'st-flow-arrow-amber', 'var(--st-amber-fg)');
  addArrowMarker(doc, defs, 'st-flow-arrow-purple', 'var(--st-purple-fg)');
  addArrowMarker(doc, defs, 'st-flow-arrow-zinc', 'var(--st-zinc-fg)');
  svg.append(defs);

  const drawBox = ({ x, y, w, h, title, sub, fill, stroke, fg }) => {
    const g = svgNode(doc, 'g');
    g.append(
      svgNode(doc, 'rect', { x, y, width: w, height: h, rx: 12, fill, stroke, 'stroke-width': 2 }),
      svgNode(doc, 'text', { x: x + w / 2, y: y + 29, 'text-anchor': 'middle', fill: fg, 'font-size': 15, 'font-weight': 700 }, title),
      svgNode(doc, 'text', { x: x + w / 2, y: y + 51, 'text-anchor': 'middle', fill: 'var(--st-fg-sec)', 'font-size': 11.5 }, sub),
    );
    svg.append(g);
  };

  drawBox({
    x: 34, y: 102, w: 190, h: 72,
    title: t('graph.pending_review_pending'), sub: t('graph.column_none_annotation'),
    fill: 'var(--st-zinc-bg)', stroke: 'var(--st-zinc-bd)', fg: 'var(--st-zinc-fg)',
  });
  drawBox({
    x: 342, y: 102, w: 206, h: 72,
    title: t('graph.reviewing'), sub: t('graph.annotation_auto'),
    fill: 'var(--st-indigo-bg)', stroke: 'var(--st-indigo-bd)', fg: 'var(--st-indigo-fg)',
  });
  drawBox({
    x: 682, y: 36, w: 208, h: 66,
    title: t('graph.approved'), sub: t('graph.confirm_cells_signoff_skipped_pending_review'),
    fill: 'var(--st-emerald-bg)', stroke: 'var(--st-emerald-bd)', fg: 'var(--st-emerald-fg)',
  });
  drawBox({
    x: 682, y: 116, w: 208, h: 66,
    title: t('graph.changes_requested_changes'), sub: t('graph.return_author_annotation_rework_remediation'),
    fill: 'var(--st-amber-bg)', stroke: 'var(--st-amber-bd)', fg: 'var(--st-amber-fg)',
  });
  drawBox({
    x: 682, y: 196, w: 208, h: 66,
    title: t('graph.deferred'), sub: t('graph.places'),
    fill: 'var(--st-purple-bg)', stroke: 'var(--st-purple-bd)', fg: 'var(--st-purple-fg)',
  });

  // pending <-> reviewing 自动感知双向弧线
  svg.append(
    svgNode(doc, 'path', {
      d: 'M 224 122 C 266 82, 300 82, 342 122',
      fill: 'none', stroke: 'var(--st-indigo-fg)', 'stroke-width': 2.2, 'marker-end': 'url(#st-flow-arrow-indigo)',
    }),
    svgNode(doc, 'text', { x: 283, y: 84, 'text-anchor': 'middle', fill: 'var(--st-indigo-fg)', 'font-size': 11.5, 'font-weight': 600 }, t('graph.x_1_items_annotation')),
    svgNode(doc, 'path', {
      d: 'M 342 156 C 300 196, 266 196, 224 156',
      fill: 'none', stroke: 'var(--st-zinc-fg)', 'stroke-width': 2, 'stroke-dasharray': '5 3', 'marker-end': 'url(#st-flow-arrow-zinc)',
    }),
    svgNode(doc, 'text', { x: 283, y: 204, 'text-anchor': 'middle', fill: 'var(--st-fg-muted)', 'font-size': 11.5 }, t('graph.annotation')),
  );

  // reviewing / pending -> 三个终态
  svg.append(
    svgNode(doc, 'path', {
      d: 'M 548 120 C 600 120, 622 68, 682 68',
      fill: 'none', stroke: 'var(--st-emerald-fg)', 'stroke-width': 2.2, 'marker-end': 'url(#st-flow-arrow-emerald)',
    }),
    svgNode(doc, 'text', { x: 612, y: 72, 'text-anchor': 'middle', fill: 'var(--st-emerald-fg)', 'font-size': 11.5, 'font-weight': 600 }, t('graph.approved_ui_3703')),
    svgNode(doc, 'path', {
      d: 'M 548 140 L 682 148',
      fill: 'none', stroke: 'var(--st-amber-fg)', 'stroke-width': 2.2, 'marker-end': 'url(#st-flow-arrow-amber)',
    }),
    svgNode(doc, 'text', { x: 614, y: 136, 'text-anchor': 'middle', fill: 'var(--st-amber-fg)', 'font-size': 11.5, 'font-weight': 600 }, t('graph.changes_requested')),
    svgNode(doc, 'path', {
      d: 'M 548 160 C 600 174, 622 230, 682 230',
      fill: 'none', stroke: 'var(--st-purple-fg)', 'stroke-width': 2.2, 'marker-end': 'url(#st-flow-arrow-purple)',
    }),
    svgNode(doc, 'text', { x: 612, y: 222, 'text-anchor': 'middle', fill: 'var(--st-purple-fg)', 'font-size': 11.5, 'font-weight': 600 }, t('graph.deferred_ui_3705')),
    svgNode(doc, 'path', {
      d: 'M 129 102 C 129 28, 595 28, 682 50',
      fill: 'none', stroke: 'var(--st-emerald-fg)', 'stroke-width': 1.5, 'stroke-dasharray': '4 3', 'marker-end': 'url(#st-flow-arrow-emerald)',
    }),
    svgNode(doc, 'text', { x: 400, y: 20, 'text-anchor': 'middle', fill: 'var(--st-fg-muted)', 'font-size': 11 }, t('graph.signoff_pass_none_annotation')),
  );

  return svg;
}

export function buildTriLayerLockSvg(doc = document) {
  const svg = svgNode(doc, 'svg', {
    viewBox: '0 0 920 270',
    class: 'st-guide-svg',
    role: 'img',
    'aria-label': t('graph.design_code_test_lock'),
  });
  const defs = svgNode(doc, 'defs');
  addArrowMarker(doc, defs, 'st-tri-indigo', 'var(--st-indigo-fg)');
  addArrowMarker(doc, defs, 'st-tri-emerald', 'var(--st-emerald-fg)');
  addArrowMarker(doc, defs, 'st-tri-amber', 'var(--st-amber-fg)');
  svg.append(defs);

  const drawTier = ({ x, y, w, h, tag, title, file, sub, fill, stroke, fg }) => {
    const g = svgNode(doc, 'g');
    g.append(
      svgNode(doc, 'rect', { x, y, width: w, height: h, rx: 12, fill, stroke, 'stroke-width': 2 }),
      svgNode(doc, 'text', { x: x + 16, y: y + 24, fill: fg, 'font-size': 11.5, 'font-weight': 700 }, tag),
      svgNode(doc, 'text', { x: x + 16, y: y + 48, fill: 'var(--st-fg)', 'font-size': 15.5, 'font-weight': 700 }, title),
      svgNode(doc, 'text', { x: x + 16, y: y + 72, fill: fg, 'font-size': 12, 'font-family': 'ui-monospace, Menlo, monospace' }, file),
      svgNode(doc, 'text', { x: x + 16, y: y + 96, fill: 'var(--st-fg-sec)', 'font-size': 11.5 }, sub),
    );
    svg.append(g);
  };

  drawTier({
    x: 24, y: 34, w: 248, h: 120,
    tag: t('graph.x_1_global_places'),
    title: t('graph.portfolio_repo'),
    file: 'portfolio-allocations.json',
    sub: t('graph.register_sourcedigest'),
    fill: 'var(--st-amber-bg)', stroke: 'var(--st-amber-bd)', fg: 'var(--st-amber-fg)',
  });
  drawTier({
    x: 336, y: 34, w: 248, h: 120,
    tag: t('graph.x_2_project_design'),
    title: t('graph.repo_design'),
    file: 'upstream-bindings.json',
    sub: t('graph.upstream_summary_req_stu_s'),
    fill: 'var(--st-indigo-bg)', stroke: 'var(--st-indigo-bd)', fg: 'var(--st-indigo-fg)',
  });
  drawTier({
    x: 648, y: 34, w: 248, h: 120,
    tag: t('graph.x_3_source_verify'),
    title: t('graph.source_test'),
    file: 'traceability-version-lock.json',
    sub: t('graph.implements_verifies_lock'),
    fill: 'var(--st-emerald-bg)', stroke: 'var(--st-emerald-bd)', fg: 'var(--st-emerald-fg)',
  });

  // Layer 1 <-> Layer 2 双向校验箭头
  svg.append(
    svgNode(doc, 'path', {
      d: 'M 272 72 L 336 72',
      fill: 'none', stroke: 'var(--st-amber-fg)', 'stroke-width': 2.2, 'marker-end': 'url(#st-tri-amber)',
    }),
    svgNode(doc, 'text', { x: 304, y: 61, 'text-anchor': 'middle', fill: 'var(--st-amber-fg)', 'font-size': 11, 'font-weight': 600 }, t('graph.check')),
    svgNode(doc, 'path', {
      d: 'M 336 116 L 272 116',
      fill: 'none', stroke: 'var(--st-indigo-fg)', 'stroke-width': 2.2, 'marker-end': 'url(#st-tri-indigo)',
    }),
    svgNode(doc, 'text', { x: 304, y: 134, 'text-anchor': 'middle', fill: 'var(--st-indigo-fg)', 'font-size': 11, 'font-weight': 600 }, t('graph.text_ui_3717')),
  );

  // Layer 2 <-> Layer 3 双向校验箭头
  svg.append(
    svgNode(doc, 'path', {
      d: 'M 584 72 L 648 72',
      fill: 'none', stroke: 'var(--st-indigo-fg)', 'stroke-width': 2.2, 'marker-end': 'url(#st-tri-indigo)',
    }),
    svgNode(doc, 'text', { x: 616, y: 61, 'text-anchor': 'middle', fill: 'var(--st-indigo-fg)', 'font-size': 11, 'font-weight': 600 }, t('graph.entry')),
    svgNode(doc, 'path', {
      d: 'M 648 116 L 584 116',
      fill: 'none', stroke: 'var(--st-emerald-fg)', 'stroke-width': 2.2, 'marker-end': 'url(#st-tri-emerald)',
    }),
    svgNode(doc, 'text', { x: 616, y: 134, 'text-anchor': 'middle', fill: 'var(--st-emerald-fg)', 'font-size': 11, 'font-weight': 600 }, t('graph.version_alignment')),
  );

  // 底部严格判定汇总条
  svg.append(
    svgNode(doc, 'rect', {
      x: 24, y: 184, width: 872, height: 64, rx: 10,
      fill: 'var(--st-subtle)', stroke: 'var(--st-border-strong)', 'stroke-width': 1.4,
    }),
    svgNode(doc, 'text', { x: 460, y: 209, 'text-anchor': 'middle', fill: 'var(--st-fg)', 'font-size': 12.5, 'font-weight': 700 },
      t('graph.lock_summary_traceability_lock_measured_run_pass_receipt_readonly_verified_satisfied')),
    svgNode(doc, 'text', { x: 460, y: 232, 'text-anchor': 'middle', fill: 'var(--st-fg-muted)', 'font-size': 11.5 },
      t('graph.upstream_design_changed_downstream_design_evolved_feature_unclaimed_implementation_entry')),
  );

  return svg;
}
