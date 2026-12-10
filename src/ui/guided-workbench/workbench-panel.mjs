// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027

/**
 * 单窗闭环引导向导主面板装配器，统一调度四大业务入口子视图。
 */

import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import { renderProfilesQaView, renderRemediationView } from './profiles-and-remediation.mjs';
import { ENTRY_TABS, createDomHelpers } from './shared.mjs';
import { renderSlicesBoardView } from './slices-board.mjs';
import { renderSopReverseView } from './sop-reverse.mjs';

export function mountGuidedWorkbenchPanel(host, opts = {}) {
  const {
    doc = document,
    state,
    onStateChange = () => {},
    onRefreshWorkbench = null,
    onOpenExecutionDrawer = null,
  } = opts;
  const { mk, badge } = createDomHelpers(doc);
  preserveScrollAndFocus(host, () => {
    host.replaceChildren();

    if (!state.wbEntry) state.wbEntry = 'sop-reverse';

    const shell = mk('div', null, 'st-wb-shell');

    // Hero Header
    const hero = mk('div', null, 'st-card st-wb-hero');
    const hLeft = mk('div');
    const hTitleRow = mk('div', null, 'st-graph-controls');
    hTitleRow.append(
      badge('单窗闭环向导', 'indigo'),
      mk('h2', '零经验引导向导（单窗闭环）', 'st-wb-hero-title'),
    );
    hLeft.append(
      hTitleRow,
      mk('p', '无需记忆文件路径或命令参数：从对话/SOP 草稿逆推、初始化项目追溯配置或存量体检队列任选入口，在同窗口完成执行与双检。', 'st-muted-xs'),
    );
    const hRight = mk('div', null, 'st-graph-controls');
    if (typeof onRefreshWorkbench === 'function') {
      const refBtn = mk('button', '刷新向导数据', 'st-btn');
      refBtn.type = 'button';
      refBtn.addEventListener('click', () => onRefreshWorkbench());
      hRight.append(refBtn);
    }
    if (typeof onOpenExecutionDrawer === 'function') {
      const drwBtn = mk('button', '打开工序执行抽屉', 'st-btn st-btn-primary');
      drwBtn.type = 'button';
      drwBtn.id = 'st-wb-open-drawer-btn';
      drwBtn.addEventListener('click', () => onOpenExecutionDrawer({ actionId: state.execActionId || 'artifact_validate' }));
      hRight.append(drwBtn);
    }
    hero.append(hLeft, hRight);
    shell.append(hero);

    // Entry Nav Strip
    const nav = mk('div', null, 'st-wb-entry-nav');
    for (const tab of ENTRY_TABS) {
      const active = state.wbEntry === tab.id;
      const btn = mk('button', null, `st-wb-entry-btn${active ? ' is-active' : ''}`);
      btn.type = 'button';
      btn.dataset.wbEntry = tab.id;
      btn.append(
        mk('div', tab.label, 'st-wb-entry-title'),
        mk('div', tab.desc, 'st-muted-xs'),
      );
      btn.addEventListener('click', () => {
        state.wbEntry = tab.id;
        onStateChange();
      });
      nav.append(btn);
    }
    shell.append(nav);

    if (state.wbEntry === 'profiles') {
      shell.append(renderProfilesQaView(doc, state, opts));
    } else if (state.wbEntry === 'remediation') {
      shell.append(renderRemediationView(doc, state, opts));
    } else if (state.wbEntry === 'slices') {
      shell.append(renderSlicesBoardView(doc, state, opts));
    } else {
      shell.append(renderSopReverseView(doc, state, opts));
    }

    host.append(shell);
  }, { doc });
}
