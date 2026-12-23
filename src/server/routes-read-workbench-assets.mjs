// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-019
// @feature STU018
// @feature STU020
// @feature STU022
// @scenario S-025
// @scenario S-027
// 离线视觉手册静态资源只读路由与路径安全校验。

import { lstat, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { assertSafePathWithinBase } from '../runtime-store.mjs';
import {
  MANUAL_ASSET_ALLOWED_EXTS,
  MIME_TYPES,
  safeDecodeUri,
  sendJson,
} from './http-security.mjs';

export async function handleReadWorkbenchAssetRoutes(ctx, req, res, _url, pathname, reqMethod) {
  const rawReqUrlPath = String(req.url || '/').split('?')[0];
  if (
    pathname === '/api/studio/manual-assets'
    || pathname.startsWith('/api/studio/manual-assets/')
    || rawReqUrlPath === '/api/studio/manual-assets'
    || rawReqUrlPath.startsWith('/api/studio/manual-assets/')
  ) {
    await (async () => {
      if (!['GET', 'HEAD'].includes(reqMethod)) {
        sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_manual_get_head_only', i18nParams: {  }, error: '手册静态资源仅支持 GET/HEAD 请求。' });
        return;
      }
      const decodedRawManualPath = safeDecodeUri(rawReqUrlPath, '手册路径');
      if (
        /%2e%2e|%2e\.|\.%2e|%5c|\\|\0/i.test(rawReqUrlPath)
        || /%2e%2e|%2e\.|\.%2e|%5c|\\|\0/i.test(decodedRawManualPath)
        || /(?:^|\/)\.\.?(?:\/|$)/.test(decodedRawManualPath)
      ) {
        sendJson(res, 403, { ok: false, code: 'MANUAL_ASSET_PATH_FORBIDDEN', i18nKey: 'server.error.routes_read_workbench_assets_1', i18nParams: {  }, error: '安全守卫拒绝非法手册路径段。' });
        return;
      }
      const relRest = pathname.startsWith('/api/studio/manual-assets/')
        ? pathname.slice('/api/studio/manual-assets/'.length)
        : '';
      if (!relRest || relRest.includes('\\') || relRest.includes('\0') || relRest.startsWith('/')) {
        sendJson(res, 400, { ok: false, code: 'INVALID_MANUAL_ASSET_PATH', i18nKey: 'server.error.routes_read_workbench_assets_2', i18nParams: {  }, error: '缺少有效的手册资源相对路径。' });
        return;
      }
      const segs = relRest.split('/');
      if (segs.some(s => !s || s === '.' || s === '..' || s.startsWith('.'))) {
        sendJson(res, 403, { ok: false, code: 'MANUAL_ASSET_PATH_FORBIDDEN', i18nKey: 'server.error.routes_read_workbench_assets_3', i18nParams: {  }, error: '安全守卫拒绝路径穿越或隐藏文件访问。' });
        return;
      }
      const ext = extname(segs[segs.length - 1]).toLowerCase();
      if (!MANUAL_ASSET_ALLOWED_EXTS.has(ext)) {
        sendJson(res, 403, { ok: false, code: 'MANUAL_ASSET_EXT_FORBIDDEN', i18nKey: 'server.error.routes_read_workbench_assets_4', i18nParams: { p1: ext || '(无扩展名)' }, error: `仅允许访问手册静态后缀（.png/.json/.html/.md/.svg），已拒绝：${ext || '(无扩展名)'}` });
        return;
      }
      const sendUnavailableManualManifest = () => {
        const payload = JSON.stringify({
          ok: true,
          available: false,
          steps: [],
          code: 'MANUAL_MANIFEST_UNAVAILABLE',
          i18nKey: 'server.error.routes_read_workbench_assets_5', i18nParams: {  }, message: '离线视觉手册尚未生成，已降级文字指引。',
        });
        res.writeHead(200, {
          'Content-Type': MIME_TYPES['.json'] || 'application/json; charset=utf-8',
          'Cache-Control': 'no-cache',
          'X-Content-Type-Options': 'nosniff',
          'Cross-Origin-Resource-Policy': 'same-origin',
        });
        res.end(reqMethod === 'HEAD' ? undefined : payload);
      };
      const isManualManifestRequest = relRest === 'manual-manifest.json';
      const manualBaseRaw = resolve(String(
        ctx.env?.STUDIO_MANUAL_OUTPUT_DIR
        || join(ctx.effectiveHomeDir || homedir(), '.skill-family-studio', 'deliveries', 'manual'),
      ));
      const baseSt = await lstat(manualBaseRaw).catch(err => (err?.code === 'ENOENT' ? null : Promise.reject(err)));
      if (!baseSt) {
        if (isManualManifestRequest) {
          sendUnavailableManualManifest();
          return;
        }
        sendJson(res, 404, { ok: false, code: 'MANUAL_ASSET_NOT_FOUND', i18nKey: 'server.error.routes_read_workbench_assets_6', i18nParams: {  }, error: '离线视觉手册目录尚未生成，已降级文字指引。' });
        return;
      }
      if (baseSt.isSymbolicLink() || !baseSt.isDirectory()) {
        sendJson(res, 403, { ok: false, code: 'SYMLINK_FORBIDDEN', i18nKey: 'server.error.routes_read_workbench_assets_7', i18nParams: {  }, error: '手册交付根目录为符号链接或非目录，已拒绝访问。' });
        return;
      }
      let cursorPath = manualBaseRaw;
      for (let i = 0; i < segs.length; i += 1) {
        cursorPath = join(cursorPath, segs[i]);
        const segSt = await lstat(cursorPath).catch(err => (err?.code === 'ENOENT' ? null : Promise.reject(err)));
        if (!segSt) {
          if (isManualManifestRequest) {
            sendUnavailableManualManifest();
            return;
          }
          sendJson(res, 404, { ok: false, code: 'MANUAL_ASSET_NOT_FOUND', i18nKey: 'server.error.routes_read_workbench_assets_8', i18nParams: { p1: relRest }, error: `未找到手册静态资源：${relRest}` });
          return;
        }
        if (segSt.isSymbolicLink()) {
          sendJson(res, 403, { ok: false, code: 'SYMLINK_FORBIDDEN', i18nKey: 'server.error.routes_read_workbench_assets_9', i18nParams: { p1: segs[i] }, error: `手册路径严禁包含符号链接：${segs[i]}` });
          return;
        }
        if (i < segs.length - 1 && !segSt.isDirectory()) {
          sendJson(res, 404, { ok: false, code: 'MANUAL_ASSET_NOT_FOUND', i18nKey: 'server.error.routes_read_workbench_assets_10', i18nParams: { p1: relRest }, error: `手册资源路径无效：${relRest}` });
          return;
        }
        if (i === segs.length - 1 && !segSt.isFile()) {
          sendJson(res, 403, { ok: false, code: 'MANUAL_ASSET_PATH_FORBIDDEN', i18nKey: 'server.error.routes_read_workbench_assets_11', i18nParams: { p1: relRest }, error: `目标路径不是常规文件：${relRest}` });
          return;
        }
      }
      let targetAbs;
      try {
        targetAbs = await assertSafePathWithinBase(manualBaseRaw, join(manualBaseRaw, ...segs));
      } catch (err) {
        sendJson(res, 403, { ok: false, code: err?.code || 'SYMLINK_FORBIDDEN', ...(err?.message ? { i18nKey: 'server.error.dynamic_detail', i18nParams: { detail: err.message } } : { i18nKey: 'server.error.manual_path_validation_failed', i18nParams: {} }), error: err?.message || '手册路径校验失败。' });
        return;
      }
      const assetBytes = await readFile(targetAbs);
      const respHeaders = {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
      };
      if (ext === '.html') {
        respHeaders['Content-Security-Policy'] = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'";
      }
      res.writeHead(200, respHeaders);
      res.end(reqMethod === 'HEAD' ? undefined : assetBytes);
      return;
    })();
    return true;
  }

  return false;
}
