// @feature STU006
// @feature STU003
// 编队监控底部全宽「事件检查」左右分栏详情器

import { t } from '../../i18n.mjs';
import {
  cleanFleetUiLabel,
  fmtDateTimeFull,
  fmtTimeShort,
  hueFor,
  mk,
  renderSafeMarkdownToDom,
} from './shared.mjs';

export function createFleetEventInspector({
  doc,
  state,
  agentMap,
  scopedEvents,
  onEventSelected,
}) {
  const inspCard = mk(doc, 'section', null, 'st-card st-fleet-inspector-card');
  const inspHead = mk(doc, 'div', null, 'st-graph-toolbar');
  const kindCounts = {
    all: scopedEvents.length,
    message: scopedEvents.filter(e => e.kind === 'message').length,
    report: scopedEvents.filter(e => e.kind === 'report').length,
    delegation: scopedEvents.filter(e => e.kind === 'delegation').length,
  };

  let paintEvents = () => {};
  const inspLeftHead = mk(doc, 'div', null, 'st-graph-controls');
  const inspCountSpan = mk(doc, 'span', '', 'st-muted-xs');
  inspLeftHead.append(mk(doc, 'strong', t('orchestration.event_check')), inspCountSpan);
  const inspTools = mk(doc, 'div', null, 'st-graph-controls');
  for (const [ek, elLbl] of [['all', t('orchestration.all')], ['message', t('orchestration.message')], ['report', t('orchestration.text_ui_3724')], ['delegation', t('orchestration.text_ui_3725')]]) {
    const b = mk(doc, 'button', `${elLbl} ${kindCounts[ek]}`, `st-btn${(state.rtFleetEventKind || 'all') === ek ? ' is-active' : ''}`);
    b.type = 'button';
    b.dataset.evKind = ek;
    b.addEventListener('click', () => { state.rtFleetEventKind = ek; paintEvents(); });
    inspTools.append(b);
  }
  const evSearchInp = mk(doc, 'input', null, 'st-input');
  evSearchInp.type = 'search';
  evSearchInp.style.width = '180px';
  evSearchInp.placeholder = t('orchestration.search_event');
  evSearchInp.value = state.rtFleetEventQuery || '';
  inspTools.append(evSearchInp);
  inspHead.append(inspLeftHead, inspTools);

  const inspSplit = mk(doc, 'div', null, 'st-fleet-insp-split');
  const evListCol = mk(doc, 'div', null, 'st-fleet-ev-list');
  const evDetailCol = mk(doc, 'div', null, 'st-fleet-ev-detail');

  const paintEventDetail = curEv => {
    evDetailCol.replaceChildren();
    if (!curEv) {
      evDetailCol.append(mk(doc, 'p', t('orchestration.left_event_view_full'), 'st-muted-xs'));
      return;
    }
    const fromAg = agentMap.get(curEv.from);
    const toAg = agentMap.get(curEv.to);
    const dMeta = mk(doc, 'div', null, 'st-repo-opt-head');
    const dMetaLeft = mk(doc, 'div', null, 'st-graph-controls');
    dMetaLeft.append(
      mk(doc, 'span', curEv.kindLabel || curEv.kind, 'st-badge st-badge-amber'),
      mk(doc, 'span', fmtDateTimeFull(curEv.time), 'st-muted-xs st-tabular'),
      mk(doc, 'span', t('orchestration.curev_seq', { seq: curEv.seq ?? '—' }), 'st-muted-xs st-tabular'),
    );
    dMeta.append(dMetaLeft);
    evDetailCol.append(dMeta);

    if (curEv.note) {
      evDetailCol.append(mk(doc, 'div', curEv.note, 'st-fleet-ev-note'));
    }
    const route = mk(doc, 'div', null, 'st-fleet-ev-route');
    const mkParty = (ag, fallbackId) => {
      const sp = mk(doc, 'span', null, 'st-graph-controls');
      const av = mk(doc, 'span', ag?.roleShort || t('orchestration.fleet.avatar_fallback'), 'st-fleet-avatar st-fleet-avatar-sm');
      av.style.setProperty('--st-fleet-hue', hueFor(ag?.hueIndex ?? 0));
      sp.append(av, mk(doc, 'strong', cleanFleetUiLabel(ag?.name) || fallbackId));
      return sp;
    };
    route.append(mkParty(fromAg, curEv.from), mk(doc, 'span', ' → ', 'st-muted-xs'), mkParty(toAg, curEv.to));
    evDetailCol.append(route);

    const cleanDuty = cleanFleetUiLabel(curEv.duty);
    const cleanBody = cleanFleetUiLabel(curEv.body);
    const dutyDuplicatesBody = Boolean(cleanDuty && cleanBody && (cleanBody === cleanDuty || (cleanBody.startsWith(cleanDuty) && cleanBody.length <= cleanDuty.length + 12)));
    const fields = mk(doc, 'div', null, 'st-fleet-ev-fields');
    if (!dutyDuplicatesBody && cleanDuty) {
      fields.append(
        mk(doc, 'div', t('orchestration.text_ui_3729'), 'st-muted-xs'),
        mk(doc, 'div', cleanDuty, 'st-fleet-ev-val'),
      );
    }
    fields.append(
      mk(doc, 'div', t('orchestration.execute_mode'), 'st-muted-xs'),
      mk(doc, 'div', curEv.executionMode || '—', 'st-fleet-ev-val'),
    );
    evDetailCol.append(fields);

    const bodyHead = mk(doc, 'div', null, 'st-repo-opt-head');
    bodyHead.style.marginTop = '10px';
    bodyHead.append(mk(doc, 'span', curEv.kind === 'report' ? t('orchestration.body') : t('orchestration.task'), 'st-muted-xs'));
    const modeTools = mk(doc, 'div', null, 'st-graph-controls');
    const isRich = state.rtFleetRichMode !== false;
    const rawBtn = mk(doc, 'button', t('orchestration.text_ui_3733'), `st-btn${!isRich ? ' is-active' : ''}`);
    rawBtn.type = 'button';
    rawBtn.addEventListener('click', () => { state.rtFleetRichMode = false; paintEventDetail(curEv); });
    const mdBtn = mk(doc, 'button', 'Markdown', `st-btn${isRich ? ' is-active' : ''}`);
    mdBtn.type = 'button';
    mdBtn.addEventListener('click', () => { state.rtFleetRichMode = true; paintEventDetail(curEv); });
    const copyBtn = mk(doc, 'button', t('orchestration.copy'), 'st-btn');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard?.writeText(curEv.body || '');
        copyBtn.textContent = t('orchestration.copied');
        setTimeout(() => { copyBtn.textContent = t('orchestration.copy'); }, 1200);
      } catch {
        copyBtn.textContent = t('orchestration.copy_restricted');
        setTimeout(() => { copyBtn.textContent = t('orchestration.copy'); }, 1500);
      }
    });
    modeTools.append(rawBtn, mdBtn, copyBtn);
    bodyHead.append(modeTools);

    const bodyBox = mk(doc, 'div', null, 'st-fleet-ev-body');
    if (isRich) bodyBox.append(renderSafeMarkdownToDom(curEv.body || '', doc));
    else bodyBox.append(mk(doc, 'pre', curEv.body || t('orchestration.none'), 'st-code-block'));
    evDetailCol.append(bodyHead, bodyBox);
  };

  paintEvents = () => {
    const evKind = state.rtFleetEventKind || 'all';
    const evQuery = (state.rtFleetEventQuery || '').trim().toLowerCase();
    inspTools.querySelectorAll('[data-ev-kind]').forEach(btn => {
      btn.classList.toggle('is-active', btn.dataset.evKind === evKind);
    });
    const filteredEvs = scopedEvents.filter(e => {
      if (evKind !== 'all' && e.kind !== evKind) return false;
      if (evQuery && !`${e.summary} ${e.body} ${e.duty} ${agentMap.get(e.from)?.name || ''} ${agentMap.get(e.to)?.name || ''}`.toLowerCase().includes(evQuery)) return false;
      return true;
    });
    inspCountSpan.textContent = t('orchestration.filteredevs_length_scopedevents_length_items', { length: filteredEvs.length, length_2: scopedEvents.length });

    const curEv = filteredEvs.find(e => e.id === state.rtFleetSelectedEventId) || filteredEvs[0] || null;
    if (curEv) state.rtFleetSelectedEventId = curEv.id;

    const prevListTop = evListCol.scrollTop;
    evListCol.replaceChildren();
    if (!filteredEvs.length) {
      evListCol.append(mk(doc, 'p', t('orchestration.current_items_none_event'), 'st-muted-xs'));
      const clearEvBtn = mk(doc, 'button', t('orchestration.clear_items'), 'st-btn');
      clearEvBtn.type = 'button';
      clearEvBtn.addEventListener('click', () => {
        state.rtFleetEventKind = 'all';
        state.rtFleetEventQuery = '';
        evSearchInp.value = '';
        paintEvents();
      });
      evListCol.append(clearEvBtn);
    } else {
      for (const ev of filteredEvs) {
        const fromAg = agentMap.get(ev.from);
        const toAg = agentMap.get(ev.to);
        const row = mk(doc, 'button', null, `st-fleet-ev-row${curEv?.id === ev.id ? ' is-selected' : ''}`);
        row.type = 'button';
        const rTop = mk(doc, 'div', null, 'st-repo-opt-head');
        rTop.append(
          mk(doc, 'span', `${fmtTimeShort(ev.time)} | ${cleanFleetUiLabel(fromAg?.name) || ev.from} → ${cleanFleetUiLabel(toAg?.name) || ev.to}`, 'st-muted-xs'),
          mk(doc, 'span', ev.kindLabel || ev.kind, `st-badge ${ev.kind === 'report' ? 'st-badge-emerald' : (ev.kind === 'delegation' ? 'st-badge-amber' : 'st-badge-indigo')}`),
        );
        row.append(rTop, mk(doc, 'div', cleanFleetUiLabel(ev.summary || ev.duty) || '—', 'st-fleet-ev-preview'));
        row.addEventListener('click', () => {
          state.rtFleetSelectedEventId = ev.id;
          onEventSelected();
          paintEvents();
        });
        evListCol.append(row);
      }
    }
    evListCol.scrollTop = prevListTop;
    paintEventDetail(curEv);
  };

  evSearchInp.addEventListener('input', () => { state.rtFleetEventQuery = evSearchInp.value; paintEvents(); });
  paintEvents();

  inspSplit.append(evListCol, evDetailCol);
  inspCard.append(inspHead, inspSplit);
  return { inspCard, paintEvents };
}
