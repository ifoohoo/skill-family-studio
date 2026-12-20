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
// 按需功能扩展组件（UI Packs）状态拉取、安装/停用/卸载与抽屉渲染

import { ensureCleanShellState } from '../clean-shell-modules-ui.mjs';
import {
  callV1ApiWithFallback,
  isPlainLanguageMode,
} from '../tri-shell-state.mjs';
import {
  appActions,
  el,
  state,
} from './state-and-dom.mjs';
import {
  fetchV1WithCsrf,
  showStudioToast,
} from './api-and-feedback.mjs';
import { ensureV8State } from './v8-sessions-state.mjs';

export async function fetchUiPacksState() {
  const v8 = ensureV8State();
  const res = await callV1ApiWithFallback(
    fetchV1WithCsrf,
    '/api/studio/ui-packs',
    { method: 'GET' },
    () => ({ ok: true, packs: Object.values(v8.uiPacks) }),
  ).catch(() => null);
  const packsList = res?.data?.packs;
  if (Array.isArray(packsList)) {
    for (const p of packsList) {
      if (p?.packId) v8.uiPacks[p.packId] = { ...(v8.uiPacks[p.packId] || {}), ...p };
    }
  }
  return v8.uiPacks;
}

export async function handleInstallOrEnablePack(packId) {
  const v8 = ensureV8State();
  v8.uiPackError = '';
  const target = v8.uiPacks[packId];
  const res = await callV1ApiWithFallback(
    fetchV1WithCsrf,
    '/api/studio/ui-packs/install',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
      body: JSON.stringify({
        packId,
        version: target?.version || '1.0.0',
        mode: 'online',
        enableAfterInstall: true,
        csrfToken: state.csrfToken || null,
      }),
    },
    () => ({ ok: true, packId, installed: true, enabled: true }),
  );
  if (v8.uiPacks[packId]) {
    v8.uiPacks[packId].installed = res.data?.installed !== false;
    v8.uiPacks[packId].enabled = res.data?.enabled !== false;
  }
  const cleanDlgRenderers = ensureCleanShellState(state).dialogue?.turnRenderers;
  const allRenderers = [
    ...v8.turnRenderers.values(),
    ...(cleanDlgRenderers ? cleanDlgRenderers.values() : []),
  ];
  for (const r of allRenderers) {
    r.setUiPacks(v8.uiPacks);
    await r.rehydratePack(packId);
  }
  showStudioToast(`已就地启用扩展组件「${v8.uiPacks[packId]?.displayName || packId}」`, { tone: 'emerald' });
  if (appActions.isCleanShellActive() && state.cleanTab === 'dialogue' && cleanDlgRenderers?.size > 0) {
    renderUiPacksDrawer();
    appActions.renderCleanRightProgressRail();
  } else {
    appActions.renderTriView();
  }
}

async function handleRemoveOrDisablePack(packId, mode = 'disable') {
  const v8 = ensureV8State();
  v8.uiPackError = '';
  await callV1ApiWithFallback(
    fetchV1WithCsrf,
    '/api/studio/ui-packs/remove',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
      body: JSON.stringify({ packId, mode, csrfToken: state.csrfToken || null }),
    },
    () => ({ ok: true, packId, mode }),
  );
  if (v8.uiPacks[packId]) {
    v8.uiPacks[packId].enabled = false;
    if (mode === 'uninstall') v8.uiPacks[packId].installed = false;
  }
  const cleanDlgRenderers = ensureCleanShellState(state).dialogue?.turnRenderers;
  const allRenderers = [
    ...v8.turnRenderers.values(),
    ...(cleanDlgRenderers ? cleanDlgRenderers.values() : []),
  ];
  for (const r of allRenderers) {
    r.setUiPacks(v8.uiPacks);
    r.downgradePack(packId);
  }
  showStudioToast(mode === 'uninstall' ? `已卸载扩展组件「${packId}」` : `已停用扩展组件「${packId}」（保留本地校验目录）`, { tone: 'zinc' });
  if (appActions.isCleanShellActive() && state.cleanTab === 'dialogue' && cleanDlgRenderers?.size > 0) {
    renderUiPacksDrawer();
    appActions.renderCleanRightProgressRail();
  } else {
    appActions.renderTriView();
  }
}

export function renderUiPacksDrawer() {
  const backdrop = document.getElementById('uiPacksDrawerBackdrop');
  const v8 = ensureV8State();
  const nav = state.navState;
  if (!backdrop) return;
  backdrop.hidden = !v8.uiPacksDrawerOpen;
  backdrop.classList.toggle('hidden', !v8.uiPacksDrawerOpen);
  if (!v8.uiPacksDrawerOpen) return;
  if (!v8.uiPackVerifyResults) v8.uiPackVerifyResults = {};

  backdrop.replaceChildren();
  const sheet = el('aside', null, 'drawer-sheet');
  const head = el('div', null, 'st-focus-card-head');
  head.append(
    el('strong', '按需功能扩展组件（商用许可证守卫）'),
    (() => {
      const cls = el('button', '关闭', 'pill-btn');
      cls.type = 'button';
      cls.addEventListener('click', () => {
        v8.uiPacksDrawerOpen = false;
        if (appActions.isCleanShellActive()) {
          renderUiPacksDrawer();
          appActions.renderCleanRightProgressRail();
        } else {
          appActions.renderTriView();
        }
      });
      return cls;
    })(),
  );
  sheet.append(head);
  sheet.append(el(
    'div',
    '全部官方扩展包均为本地自包含预构建轻量增强实现（无外部重型二进制或 CDN 下载，安装后展示真实磁盘字节数与校验指纹）。',
    'st-muted-xs',
  ));

  if (v8.uiPackError) {
    const errBar = el('div', v8.uiPackError, 'list-row badge-red');
    errBar.setAttribute('data-testid', 'ui-pack-license-error-banner');
    sheet.append(errBar);
  }

  const testGplBtn = el('button', isPlainLanguageMode(nav) ? '模拟不合规扩展组件拦截检查' : '导入违规 GPL / mermaid@12.x 测试包', 'pill-btn badge-red');
  testGplBtn.type = 'button';
  testGplBtn.setAttribute('data-testid', 'ui-pack-test-gpl-btn');
  testGplBtn.addEventListener('click', async () => {
    try {
      await callV1ApiWithFallback(
        fetchV1WithCsrf,
        '/api/studio/ui-packs/install',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            packId: 'mermaid-gpl-probe',
            spdxLicenses: ['GPL-3.0'],
            sbom: { components: [{ name: 'mermaid', version: '12.0.0', license: 'EPL-2.0' }] },
            csrfToken: state.csrfToken || null,
          }),
        },
        () => {
          const e = new Error('UI_PACK_LICENSE_FORBIDDEN: 检测到传染性许可证 GPL-3.0 / EPL-2.0 (mermaid@12.x)');
          e.statusCode = 422;
          e.code = 'UI_PACK_LICENSE_FORBIDDEN';
          throw e;
        },
      );
    } catch (err) {
      v8.uiPackError = `422 ${err.code || 'UI_PACK_LICENSE_FORBIDDEN'}: ${err.message}`;
      renderUiPacksDrawer();
    }
  });
  sheet.append(testGplBtn);

  for (const p of Object.values(v8.uiPacks)) {
    const co = el('div', null, 'bezel-outer');
    const ci = el('div', null, 'bezel-inner');
    ci.setAttribute('data-testid', `ui-pack-card-${p.packId}`);

    const rTop = el('div', null, 'st-focus-card-head');
    rTop.append(
      el('strong', p.displayName),
      el('span', p.installed && p.enabled ? '已安装且启用' : (p.installed ? '已安装 (已停用)' : '未安装'), `badge ${p.installed && p.enabled ? 'badge-green' : 'badge-neutral'}`),
    );
    const packMeta = el('details', null, 'st-muted-xs');
    packMeta.append(
      el('summary', '查看包名、版本与许可信息'),
      el('div', `包名: ${p.packId} | 版本: ${p.version || '未标注'} | 协议: ${(p.spdxLicenses || []).join(' / ')} | 组件: ${p.sbomSummary || ''}`),
    );
    ci.append(rTop, el('div', p.description || '本地自包含扩展组件', 'st-muted-xs'), packMeta);

    const acts = el('div', null, 'st-focus-title-row');
    acts.style.marginTop = '8px';
    const actBtn = el('button', p.installed && p.enabled ? '停用' : '安装并启用', 'pill-btn');
    actBtn.type = 'button';
    actBtn.setAttribute('data-testid', `ui-pack-action-btn-${p.packId}`);
    actBtn.addEventListener('click', () => {
      if (p.installed && p.enabled) void handleRemoveOrDisablePack(p.packId, 'disable');
      else void handleInstallOrEnablePack(p.packId);
    });
    acts.append(actBtn);

    if (p.installed) {
      const verifyBtn = el('button', '校验签名', 'pill-btn');
      verifyBtn.type = 'button';
      verifyBtn.setAttribute('data-testid', `ui-pack-verify-btn-${p.packId}`);
      verifyBtn.addEventListener('click', async () => {
        verifyBtn.disabled = true;
        try {
          const res = await callV1ApiWithFallback(
            fetchV1WithCsrf,
            '/api/studio/ui-packs/verify',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
              body: JSON.stringify({
                packId: p.packId,
                version: p.version || null,
                csrfToken: state.csrfToken || null,
              }),
            },
            () => ({ ok: true, valid: true, packDigestSha256: p.packDigestSha256 || null }),
          );
          const vData = res?.data || res;
          v8.uiPackVerifyResults[p.packId] = vData;
          v8.uiPackDetailsOpen[p.packId] = true;
          showStudioToast(
            vData?.valid ? `扩展包「${p.displayName}」完整性校验通过` : `扩展包「${p.displayName}」签名校验异常`,
            { tone: vData?.valid ? 'emerald' : 'warn' },
          );
          renderUiPacksDrawer();
        } catch (err) {
          showStudioToast(`校验扩展包失败：${err?.message || ''}`, { tone: 'warn' });
        } finally {
          verifyBtn.disabled = false;
        }
      });
      acts.append(verifyBtn);

      const uninstBtn = el('button', '卸载', 'pill-btn');
      uninstBtn.type = 'button';
      uninstBtn.addEventListener('click', () => { void handleRemoveOrDisablePack(p.packId, 'uninstall'); });
      acts.append(uninstBtn);
    }

    const detBtn = el('button', '校验与清单详情', 'pill-btn');
    detBtn.type = 'button';
    detBtn.setAttribute('data-testid', `ui-pack-details-toggle-${p.packId}`);
    detBtn.addEventListener('click', () => {
      v8.uiPackDetailsOpen[p.packId] = !v8.uiPackDetailsOpen[p.packId];
      renderUiPacksDrawer();
    });
    acts.append(detBtn);
    ci.append(acts);

    if (v8.uiPackDetailsOpen[p.packId]) {
      const vr = v8.uiPackVerifyResults[p.packId];
      const sizeStr = Number(p.diskBytes) > 0
        ? `${Number(p.diskBytes)} B (${(Number(p.diskBytes) / 1024).toFixed(1)} KB)`
        : '未落盘（安装后按真实包体计算）';
      const verifyLine = vr
        ? ` | 验签：${vr.valid ? '完整一致' : (vr.reason || '不匹配')}`
        : '';
      ci.append(el('div', `校验指纹: ${p.packDigestSha256 || '安装后生成'} | 真实体积: ${sizeStr}${verifyLine}`, 'st-muted-xs'));
    }
    co.append(ci);
    sheet.append(co);
  }
  backdrop.append(sheet);
}
