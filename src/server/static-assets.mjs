// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-023
// @spec SPEC-STUDIO-MODULARIZATION-20261210
// @feature STU001
// @feature STU012
// @scenario S-017

import { lstat, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { assertSafePathWithinBase } from '../runtime-store.mjs';
import { resolveUiPacksBaseDir } from '../ui-packs-manager.mjs';
import {
  MIME_TYPES,
  PKG_SRC_DIR,
  UI_DIR,
  UI_PACK_STATIC_EXTS,
  VENDOR_ASSET_MAP,
  sendJson,
} from './http-security.mjs';

export async function handleStaticAssetRequest(ctx, req, res, pathname) {
  if (!['GET', 'HEAD'].includes(req.method ?? 'GET')) {
    sendJson(res, 405, { ok: false, error: '不支持的 HTTP 方法。' });
    return;
  }

  const staticMap = {
    '/': { file: join(UI_DIR, 'index.html'), type: MIME_TYPES['.html'] },
    '/index.html': { file: join(UI_DIR, 'index.html'), type: MIME_TYPES['.html'] },
    '/assets/studio.css': { file: join(UI_DIR, 'studio.css'), type: MIME_TYPES['.css'] },
    '/assets/app.mjs': { file: join(UI_DIR, 'app.mjs'), type: MIME_TYPES['.mjs'] },
    '/assets/tri-shell-state.mjs': { file: join(UI_DIR, 'tri-shell-state.mjs'), type: MIME_TYPES['.mjs'] },
    '/assets/daily-run-ui.mjs': { file: join(UI_DIR, 'daily-run-ui.mjs'), type: MIME_TYPES['.mjs'] },
    '/assets/overview-ui.mjs': { file: join(UI_DIR, 'overview-ui.mjs'), type: MIME_TYPES['.mjs'] },
    '/assets/tooltips.mjs': { file: join(UI_DIR, 'tooltips.mjs'), type: MIME_TYPES['.mjs'] },
    '/assets/diagram-svg.mjs': { file: join(UI_DIR, 'diagram-svg.mjs'), type: MIME_TYPES['.mjs'] },
    '/assets/fleet-ui.mjs': { file: join(UI_DIR, 'fleet-ui.mjs'), type: MIME_TYPES['.mjs'] },
    '/assets/stb-ui.mjs': { file: join(UI_DIR, 'stb-ui.mjs'), type: MIME_TYPES['.mjs'] },
    '/assets/lifecycle-ui.mjs': { file: join(UI_DIR, 'lifecycle-ui.mjs'), type: MIME_TYPES['.mjs'] },
    '/assets/rollout-matrix-ui.mjs': { file: join(UI_DIR, 'rollout-matrix-ui.mjs'), type: MIME_TYPES['.mjs'] },
    '/assets/blueprint-canvas.mjs': { file: join(UI_DIR, 'blueprint-canvas.mjs'), type: MIME_TYPES['.mjs'] },
    '/assets/template-wizard-ui.mjs': { file: join(UI_DIR, 'template-wizard-ui.mjs'), type: MIME_TYPES['.mjs'] },
    '/assets/guided-workbench-ui.mjs': { file: join(UI_DIR, 'guided-workbench-ui.mjs'), type: MIME_TYPES['.mjs'] },
    '/assets/focus-wizard-ui.mjs': { file: join(UI_DIR, 'focus-wizard-ui.mjs'), type: MIME_TYPES['.mjs'] },
    '/assets/rich-content-sanitized-mount.mjs': { file: join(UI_DIR, 'rich-content-sanitized-mount.mjs'), type: MIME_TYPES['.mjs'] },
    '/assets/dom-preserve.mjs': { file: join(UI_DIR, 'dom-preserve.mjs'), type: MIME_TYPES['.mjs'] },
    '/assets/clean-shell-modules-ui.mjs': { file: join(UI_DIR, 'clean-shell-modules-ui.mjs'), type: MIME_TYPES['.mjs'] },
    '/ui/tri-shell-state.mjs': { file: join(UI_DIR, 'tri-shell-state.mjs'), type: MIME_TYPES['.mjs'] },
    '/ui/daily-run-ui.mjs': { file: join(UI_DIR, 'daily-run-ui.mjs'), type: MIME_TYPES['.mjs'] },
    '/ui/overview-ui.mjs': { file: join(UI_DIR, 'overview-ui.mjs'), type: MIME_TYPES['.mjs'] },
    '/ui/focus-wizard-ui.mjs': { file: join(UI_DIR, 'focus-wizard-ui.mjs'), type: MIME_TYPES['.mjs'] },
    '/ui/rich-content-sanitized-mount.mjs': { file: join(UI_DIR, 'rich-content-sanitized-mount.mjs'), type: MIME_TYPES['.mjs'] },
    '/ui/dom-preserve.mjs': { file: join(UI_DIR, 'dom-preserve.mjs'), type: MIME_TYPES['.mjs'] },
    '/ui/clean-shell-modules-ui.mjs': { file: join(UI_DIR, 'clean-shell-modules-ui.mjs'), type: MIME_TYPES['.mjs'] },
    '/graph-layout.mjs': { file: join(PKG_SRC_DIR, 'graph-layout.mjs'), type: MIME_TYPES['.mjs'] },
    '/assets/graph-layout.mjs': { file: join(PKG_SRC_DIR, 'graph-layout.mjs'), type: MIME_TYPES['.mjs'] },
    '/human-semantic-summary.mjs': { file: join(PKG_SRC_DIR, 'human-semantic-summary.mjs'), type: MIME_TYPES['.mjs'] },
    '/assets/human-semantic-summary.mjs': { file: join(PKG_SRC_DIR, 'human-semantic-summary.mjs'), type: MIME_TYPES['.mjs'] },
  };
  if (pathname === '/favicon.ico') {
    res.writeHead(204, { 'Cache-Control': 'public, max-age=86400' });
    res.end();
    return;
  }
  const snapEntry = ctx?.uiBundleSnapshot?.entries?.get(pathname) || null;
  if (snapEntry) {
    const isVendor = pathname.startsWith('/assets/vendor/');
    res.writeHead(200, {
      'Content-Type': snapEntry.type,
      'Cache-Control': isVendor ? 'public, max-age=3600' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      ...(isVendor ? { 'Cross-Origin-Resource-Policy': 'same-origin' } : {}),
    });
    res.end(req.method === 'HEAD' ? undefined : snapEntry.bytes);
    return;
  }
  if (VENDOR_ASSET_MAP.has(pathname)) {
    const vendor = VENDOR_ASSET_MAP.get(pathname);
    if (!vendor.ok) {
      sendJson(res, 500, { ok: false, code: 'VENDOR_ASSET_NOT_RESOLVED', error: vendor.error });
      return;
    }
    const bytes = await readFile(vendor.file);
    res.writeHead(200, {
      'Content-Type': vendor.type,
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    res.end(req.method === 'HEAD' ? undefined : bytes);
    return;
  }
  if (pathname.startsWith('/runtime/ui-packs/')) {
    const relRest = pathname.slice('/runtime/ui-packs/'.length);
    const parts = relRest.split('/').filter(Boolean);
    if (parts.length < 3 || relRest.includes('\\') || relRest.includes('\0')) {
      sendJson(res, 400, { ok: false, code: 'UI_PACK_PATH_VIOLATION', error: '非法的扩展包资源路径。' });
      return;
    }
    const [packId, version, ...assetParts] = parts;
    const safeSeg = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
    if (!safeSeg.test(packId) || !safeSeg.test(version) || assetParts.some(s => s === '.' || s === '..')) {
      sendJson(res, 400, { ok: false, code: 'UI_PACK_PATH_VIOLATION', error: '非法的扩展包标识或相对路径段。' });
      return;
    }
    const { baseBoundary: uiPacksBoundary, uiPacksDir } = resolveUiPacksBaseDir({
      homeDir: ctx.effectiveHomeDir,
      runtimeBaseDir: ctx.runtimeBaseDir,
    });
    await assertSafePathWithinBase(uiPacksBoundary, uiPacksDir);
    const targetAbs = await assertSafePathWithinBase(uiPacksDir, join(uiPacksDir, packId, version, ...assetParts));
    const ext = extname(targetAbs).toLowerCase();
    if (!UI_PACK_STATIC_EXTS.has(ext)) {
      sendJson(res, 403, { ok: false, code: 'UI_PACK_PATH_VIOLATION', error: `不支持供给的扩展包资源后缀：${ext}` });
      return;
    }
    let st;
    try {
      st = await lstat(targetAbs);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        sendJson(res, 404, { ok: false, error: `未找到扩展包静态资源：${pathname}` });
        return;
      }
      throw err;
    }
    if (st.isSymbolicLink() || !st.isFile()) {
      sendJson(res, 403, { ok: false, code: 'SYMLINK_FORBIDDEN_IN_PACK', error: '扩展包目录严禁包含符号链接。' });
      return;
    }
    const bytes = await readFile(targetAbs);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    res.end(req.method === 'HEAD' ? undefined : bytes);
    return;
  }
  let hit = staticMap[pathname];
  if (!hit) {
    const uiModuleMatch = /^\/(?:assets|ui)\/((?:[A-Za-z0-9][A-Za-z0-9._-]*\/)?[A-Za-z0-9][A-Za-z0-9._-]*\.mjs)$/.exec(pathname);
    if (uiModuleMatch) {
      const candFile = join(UI_DIR, uiModuleMatch[1]);
      try {
        await assertSafePathWithinBase(UI_DIR, candFile);
        const st = await lstat(candFile);
        if (!st.isSymbolicLink() && st.isFile()) {
          hit = { file: candFile, type: MIME_TYPES['.mjs'] };
        }
      } catch {}
    }
  }
  if (!hit) {
    const humanSemanticMatch = /^(?:\/assets)?\/human-semantic-summary\/([A-Za-z0-9][A-Za-z0-9._-]*\.mjs)$/.exec(pathname);
    if (humanSemanticMatch) {
      const hssBaseDir = join(PKG_SRC_DIR, 'human-semantic-summary');
      const candFile = join(hssBaseDir, humanSemanticMatch[1]);
      try {
        await assertSafePathWithinBase(hssBaseDir, candFile);
        const st = await lstat(candFile);
        if (!st.isSymbolicLink() && st.isFile()) {
          hit = { file: candFile, type: MIME_TYPES['.mjs'] };
        }
      } catch {}
    }
  }
  if (!hit) {
    sendJson(res, 404, { ok: false, error: `未找到请求路径：${pathname}` });
    return;
  }
  let bytes;
  try {
    bytes = await readFile(hit.file);
  } catch (readErr) {
    if (readErr?.code === 'ENOENT') {
      sendJson(res, 404, { ok: false, error: `静态资源尚未就绪：${pathname}` });
      return;
    }
    throw readErr;
  }
  res.writeHead(200, {
    'Content-Type': hit.type,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(req.method === 'HEAD' ? undefined : bytes);
}
