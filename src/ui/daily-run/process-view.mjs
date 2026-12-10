// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-012
// @requirement REQ-STUDIO-013
// @requirement REQ-STUDIO-014
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU015
// @feature STU016
// @feature STU017
// @feature STU020
// @feature STU022
// @scenario S-020
// @scenario S-021
// @scenario S-022
// @scenario S-025
// @scenario S-027
// 部门流程与会议包回传台子视图

import { callV1ApiWithFallback } from '../tri-shell-state.mjs';
import { createDom, getDefaultFetch } from './state.mjs';

export function renderProcessSubView(doc, state, navState, extra, opts) {
  const { mk, badge, testBtn } = createDom(doc);
  const fetchFn = getDefaultFetch(opts.fetchFn);
  const unresolvedCount = extra.processGaps.filter(g => !g.resolved).length;

  const wrap = mk('div', null, 'st-daily-section');
  const topCard = mk('div', null, 'st-card st-daily-bar-card');
  const row = mk('div', null, 'st-focus-card-head');
  const info = mk('div');
  info.append(
    mk('strong', '部门流程与会议包回传台'),
    mk('div', '原始制度文件保持一字未改；缺失明确依据的环节标记为待拍板确认项，绝不擅自脑补连线。', 'st-muted-xs'),
  );
  const btns = mk('div', null, 'st-focus-title-row');
  btns.append(
    testBtn('导出离线评审会议包', 'process-export-meeting-package-btn', 'st-btn st-btn-xs', async () => {
      await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/process/export-meeting',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({ csrfToken: opts.csrfToken || null }),
        },
        () => ({ ok: true }),
      );
      opts.onToast?.('已导出单文件离线评审会议包（版本 2.2.0），可直接投屏讨论拍板', { tone: 'emerald' });
    }),
    testBtn('导入会议终审定稿版', 'process-import-meeting-package-btn', 'st-btn st-btn-emerald st-btn-xs', () => {
      extra.activeModal = 'meeting_import';
      opts.onStateChange?.();
    }),
    testBtn('导出干净分享包', 'export-skillpack-btn', 'st-btn st-btn-xs', () => {
      extra.activeModal = 'export_skillpack';
      opts.onStateChange?.();
    }),
    testBtn('导入分享包升级', 'import-skillpack-btn', 'st-btn st-btn-xs', () => {
      extra.activeModal = 'import_skillpack';
      opts.onStateChange?.();
    }),
  );
  row.append(info, btns);
  topCard.append(row);
  wrap.append(topCard);

  const grid = mk('div', null, 'st-focus-chat-grid');
  const gapsCard = mk('div', null, 'st-card st-focus-card');
  const gapsHead = mk('div', null, 'st-focus-card-head');
  gapsHead.append(
    mk('strong', '待拍板确认项清单'),
    badge(unresolvedCount > 0 ? `${unresolvedCount} 处待拍板` : '全部已拍板闭合', unresolvedCount > 0 ? 'amber' : 'emerald'),
  );
  gapsCard.append(gapsHead);
  for (const g of extra.processGaps) {
    const item = mk('div', null, 'st-focus-subpanel');
    const itemHead = mk('div', null, 'st-focus-card-head');
    itemHead.append(
      mk('strong', `${g.codeLabel}：${g.title}`),
      badge(g.resolved ? '会议终审定稿版已拍板' : '待拍板确认项', g.resolved ? 'emerald' : 'amber'),
    );
    item.append(itemHead, mk('div', `原文依据：${g.source}`, 'st-muted-xs'));
    gapsCard.append(item);
  }

  const artCard = mk('div', null, 'st-card st-focus-card');
  const revLabel = unresolvedCount === 0 ? '第 2 轮修订稿（已按会议终审定稿版无损同步）' : '第 1 轮初稿';
  artCard.append(mk('strong', '四件套同步产物状态'));
  for (const title of ['业务流程图', '流程说明卡片', '关键活动一览表', '会议决定与断点追溯报告']) {
    artCard.append(mk('div', `${title} | ${revLabel}`, 'st-focus-subpanel'));
  }

  grid.append(gapsCard, artCard);
  wrap.append(grid);
  return wrap;
}
