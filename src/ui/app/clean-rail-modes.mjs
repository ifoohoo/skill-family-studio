// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU001
// @feature STU002
// @feature STU003
// @feature STU005
// @feature STU006
// @feature STU008
// @feature STU010
// @feature STU012
// @feature STU018
// @feature STU019
// @feature STU020
// @feature STU021
// @feature STU022
// @design design-studio-ui-architecture
// 右侧导航栏专属分支视图（工具抽屉操作指引与同事只读视角）

import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import { createStatusDotNode } from '../tri-shell-state.mjs';
import {
  el,
  state,
} from './state-and-dom.mjs';

export function renderDrawerGuideRail(rail, activeDrawer) {
  const DRAWER_GUIDE_META = {
    'sop-reverse': () => {
      const hasSel = Array.isArray(state.wbSopSelectedPaths) && state.wbSopSelectedPaths.length > 0;
      const hasPv = Boolean(state.wbSopPreview);
      return {
        title: '文档抽取指引',
        steps: [
          [hasSel, hasSel ? `已选 ${state.wbSopSelectedPaths.length} 份本地文档` : '1. 勾选 1 份或多份文档'],
          [hasPv, hasPv ? '只读预演已生成（原文件零改动）' : '2. 点击试跑只读预演'],
          [false, '3. 核对微调后决定是否写入'],
        ],
      };
    },
    remediation: () => ({
      title: '存量体检队列指引',
      steps: [
        [false, '1. 逐项核对体检出的缺口与整改建议'],
        [false, '2. 点击「拉起协作会话处理」或跳至对应页'],
        [false, '3. 修订完成后刷新队列确认清零'],
      ],
    }),
    profiles: () => {
      const hasSel = Boolean(state.wbProfileKind || state.wbSelectedProfileId);
      const hasPv = Boolean(state.wbProfilePreview || state.wbProfileComposition);
      return {
        title: '项目类型与配置指引',
        steps: [
          [hasSel, hasSel ? '1. 已选定项目类型画像' : '1. 选择最贴近当前仓库的项目类型画像'],
          [hasPv, hasPv ? '2. 已生成配置预览，请核对范围' : '2. 预览将生成的配置并核对范围'],
          [false, '3. 确认后执行写入或返回对话'],
        ],
      };
    },
    'sheet-guard': () => ({
      title: '高风险操作暂挂指引',
      steps: [
        [false, '1. 核对暂挂确认单的变更范围与影响'],
        [false, '2. 确认无误后批准继续或退回修改'],
      ],
    }),
    handoff: () => ({
      title: '外部交接承接指引',
      steps: [
        [false, '1. 检查交接包清单与待办项'],
        [false, '2. 选择承接范围并确认导入'],
      ],
    }),
  };
  const drawerGuide = (DRAWER_GUIDE_META[activeDrawer] || (() => ({
    title: '当前操作指引',
    steps: [
      [false, '1. 在中央工具面板完成当前核对'],
      [false, '2. 完成后点击「← 返回对话」继续协作'],
    ],
  })))();
  preserveScrollAndFocus(rail, () => {
    rail.replaceChildren();
    const body = el('div', null, 'st-rail-full-body');
    const sec = el('section', null, 'st-clean-rail-section');
    const hd = el('div', null, 'st-clean-rail-section-title');
    hd.append(el('span', drawerGuide.title));
    sec.append(hd);
    const list = el('div', null, 'st-clean-rail-list');
    for (const [done, txt] of drawerGuide.steps) {
      const row = el('div', null, `st-clean-rail-node is-readonly-info ${done ? 'is-completed' : 'is-pending'}`);
      row.append(el('span', done ? '✓' : '○', 'st-clean-rail-symbol'), el('span', txt));
      list.append(row);
    }
    sec.append(list);
    body.append(sec);
    rail.append(body);
  }, { doc: document });
}

export function renderColleagueReadonlyRail(rail, lp) {
  preserveScrollAndFocus(rail, () => {
    rail.replaceChildren();
    const fullBody = el('div', null, 'st-rail-full-body');
    fullBody.setAttribute('data-testid', 'colleague-readonly-rail-status');
    const liveSec = el('section', null, 'st-clean-rail-section');
    const liveHead = el('div', null, 'st-clean-rail-section-title');
    liveHead.append(el('span', '日常运行状态'));
    liveSec.append(liveHead);
    if (lp.liveReleaseBadge?.hasLiveRelease) {
      const badgeBox = el('div', null, 'st-clean-rail-live-badge');
      badgeBox.setAttribute('data-testid', 'clean-live-release-badge');
      badgeBox.append(el('span', '线上正式版：稳定运行 ✓'));
      if (lp.liveReleaseBadge.versionLabel) {
        badgeBox.append(el('span', `当前正式版 ${lp.liveReleaseBadge.versionLabel}`, 'st-muted-xs'));
      }
      liveSec.append(badgeBox);
    } else {
      liveSec.append(el('div', '等待作者发布正式可用版本，届时可直接运行核验。', 'st-muted-xs'));
    }
    fullBody.append(liveSec);

    const microSec = el('section', null, 'st-clean-rail-section');
    const microHead = el('div', null, 'st-clean-rail-section-title');
    microHead.append(el('span', '当前视角说明'));
    microSec.append(microHead);
    const microWrap = el('div', null, 'st-clean-rail-tree');
    microWrap.setAttribute('data-testid', 'clean-micro-subpath-tree');
    const roItems = [
      { id: 'colleague_view_locked', label: '只读使用保护已开启', state: 'completed', note: '仅展示可运行的正式工具，作者配置与发布页面已自动隔离' },
      { id: 'colleague_daily_ready', label: lp.liveReleaseBadge?.hasLiveRelease ? '正式工具已就绪，可直接运行与签字' : '等待作者发布正式版后开放运行', state: lp.liveReleaseBadge?.hasLiveRelease ? 'completed' : 'pending', note: '' },
    ];
    for (const item of roItems) {
      const nodeEl = el('div', null, `st-clean-rail-node st-colleague-status-row is-${item.state}`);
      nodeEl.setAttribute('data-testid', `micro-subpath-node-${item.id}`);
      nodeEl.setAttribute('data-node-state', item.state);
      const rowHead = el('div', null, 'st-colleague-status-head');
      rowHead.append(
        createStatusDotNode(document, item.state === 'completed' ? 'emerald' : 'zinc'),
        el('span', item.label),
      );
      nodeEl.append(rowHead);
      if (item.note) nodeEl.append(el('div', item.note, 'st-muted-xs'));
      microWrap.append(nodeEl);
    }
    microSec.append(microWrap);
    fullBody.append(microSec);
    rail.append(fullBody);
  }, { doc: document });
}
