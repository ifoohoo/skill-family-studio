// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-040
// @spec SPEC-STUDIO-20261225
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-022
// @feature STU001
// @feature STU002
// @feature STU003
// @feature STU005
// @feature STU006
// @feature STU008
// @feature STU010
// @feature STU011
// @feature STU012
// @feature STU013
// @feature STU014
// @feature STU015
// @feature STU016
// @feature STU017
// @feature STU018
// @feature STU019
// @feature STU020
// @feature STU021
// @feature STU022
// @feature STU024
// @scenario S-015
// @scenario S-016
// @scenario S-017
// @scenario S-019
// @scenario S-020
// @scenario S-021
// @scenario S-022
// @scenario S-023
// @scenario S-024
// @scenario S-025
// @scenario S-026
// @scenario S-027
// @scenario S-029

/**
 * Studio HTTP 请求安全门禁、写事务守卫与路由总分发器。
 */

import { randomUUID } from 'node:crypto';
import {
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sanitizePublicText } from '../markdown-render.mjs';
import { cleanString } from '../review-state.mjs';
import { resolveRuntimeTargetPath } from '../runtime-bridge.mjs';
import { ensureStudioRuntimeDirs, readUiState } from '../runtime-store.mjs';
import { consumeDriverCsrfToken, issueDriverCsrfToken } from '../stb-bridge.mjs';
import {
  isSafeFetchSite,
  isSafeLoopbackHost,
  isSafeLoopbackOrigin,
  readJsonBody,
  safeDecodeUri,
  sendJson,
} from './http-security.mjs';
import { attachResponseLocale, resolveRequestLocale } from './i18n-response.mjs';
import { handleReadCoreRoutes } from './routes-read-core.mjs';
import { handleReadWorkbenchRoutes } from './routes-read-workbench.mjs';
import {
  handlePostReviewsAndInboxRoutes,
  handleReadReviewsAndModelsRoutes,
} from './routes-reviews-and-inbox.mjs';
import {
  handlePostDeliveryAndReleaseRoutes,
  handleReadDeliveryGitRoutes,
} from './routes-delivery-and-release.mjs';
import { handlePostInboxMutationRoutes } from './routes-inbox-mutations.mjs';
import { handlePostReadonlyAllowedRoutes } from './routes-post-readonly-allowed.mjs';
import { handlePostSetupTxnPipelineRoutes } from './routes-post-setup-txn-pipeline.mjs';
import { handlePostSessionsUiStateRoutes } from './routes-post-sessions-ui-state.mjs';
import { handlePostSheetsEvalDailyRoutes } from './routes-post-sheets-eval-daily.mjs';
import { handlePostWebappSkillpackRoutes } from './routes-post-webapp-skillpack.mjs';
import { handlePostReleasesRoutes } from './routes-post-releases.mjs';
import { handlePostWorkbenchMiscRoutes } from './routes-post-workbench-misc.mjs';
import { handlePostErgonomicsRoutes } from './routes-post-ergonomics.mjs';
import { handlePostRepoPickerRoutes } from './routes-post-repo-picker.mjs';
import { handleRescueRoute } from './routes-rescue.mjs';
import { handleReadRunsControlRoutes, handlePostRunsControlRoutes } from './routes-runs-control.mjs';
import { applyAssetSecurityHeaders, handleReadRunsReportRoutes } from './routes-runs-report.mjs';
import { handleReadGuardRoutes, handlePostGuardRoutes } from './routes-guard.mjs';
import { handleStaticAssetRequest } from './static-assets.mjs';
import { requireStrictHost } from './routes-v018-shared.mjs';

export function createStudioRequestHandler(ctx, { scrubTextWithSecrets }) {
  const sanitizeDiagnosticText = text => {
    let out = sanitizePublicText(scrubTextWithSecrets(String(text ?? '')));
    const tmpRoot = tmpdir();
    if (tmpRoot) out = out.split(tmpRoot).join('<TMP>');
    if (ctx?.activeRootReal) out = out.split(String(ctx.activeRootReal)).join('<WORKSPACE>');
    return out;
  };
  return async (req, res) => {
    let shouldIssueNextCsrfOnError = false;
    let diagMethod = '';
    let diagPathname = '';
    let cacheMutationSeen = false;
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      attachResponseLocale(res, resolveRequestLocale(req, url));
      if (url.pathname === '/api/runs-report-asset') applyAssetSecurityHeaders(res);
      if (!requireStrictHost(ctx, req, res)) return;

      const pathname = safeDecodeUri(url.pathname, '请求路径');
      const reqMethod = (req.method ?? 'GET').toUpperCase();
      diagMethod = reqMethod;
      diagPathname = sanitizeDiagnosticText(pathname);
      const isMutationMethod = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(reqMethod);
      if (isMutationMethod) cacheMutationSeen = true;
      const isApiPath = pathname.startsWith('/api/');

      if (isApiPath && !isSafeFetchSite(req, { isMutation: isMutationMethod || pathname === '/api/studio/driver/csrf' })) {
        sendJson(res, 403, {
          ok: false,
          code: 'FORBIDDEN_FETCH_SITE',
          i18nKey: 'server.error.server_dispatch_2', i18nParams: {  }, error: '已拒绝非同源的跨站/同站 Fetch 请求（Sec-Fetch-Site 仅允许 same-origin）。',
        });
        return;
      }

      if (await handleRescueRoute(ctx, req, res, url, pathname, reqMethod)) return;
      if (await handleReadRunsReportRoutes(ctx, req, res, url, pathname, reqMethod)) return;
      if (await handleReadRunsControlRoutes(ctx, req, res, url, pathname, reqMethod)) return;
      if (await handleReadGuardRoutes(ctx, req, res, url, pathname, reqMethod)) return;
      if (await handleReadCoreRoutes(ctx, req, res, url, pathname, reqMethod)) return;
      if (await handleReadWorkbenchRoutes(ctx, req, res, url, pathname, reqMethod)) return;
      if (await handleReadReviewsAndModelsRoutes(ctx, req, res, url, pathname, reqMethod)) return;
      if (await handleReadDeliveryGitRoutes(ctx, req, res, url, pathname, reqMethod)) return;

      if (pathname === '/api/studio/driver/csrf') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_only', i18nParams: {  }, error: '仅支持 GET 请求。' }); return; }
        if (String(req.headers['x-studio-request'] ?? '').trim() !== '1') {
          sendJson(res, 403, { ok: false, i18nKey: 'server.error.server_dispatch_3', i18nParams: {  }, error: 'CSRF 签发接口必须携带 X-Studio-Request: 1。' });
          return;
        }
        sendJson(res, 200, { ok: true, ...issueDriverCsrfToken() });
        return;
      }

      if (isMutationMethod) {
        const expectedPort = ctx.server.address()?.port ?? (Number.isInteger(ctx.port) && ctx.port > 0 ? ctx.port : null);
        if (!isSafeLoopbackOrigin(req, expectedPort)) {
          sendJson(res, 403, { ok: false, i18nKey: 'server.error.server_dispatch_4', i18nParams: {  }, error: '已拒绝非同端口本地回环 Origin 来源的写请求。' });
          return;
        }
        if (String(req.headers['x-studio-request'] ?? '').trim() !== '1') {
          sendJson(res, 403, { ok: false, i18nKey: 'server.error.server_dispatch_5', i18nParams: {  }, error: '写接口必须携带自定义请求头 X-Studio-Request: 1。' });
          return;
        }
        const mediaType = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
        if (['POST', 'PUT', 'PATCH'].includes(reqMethod) && mediaType !== 'application/json') {
          sendJson(res, 415, { ok: false, i18nKey: 'server.error.server_dispatch_6', i18nParams: {  }, error: '写接口仅接受 Content-Type: application/json。' });
          return;
        }
        const largeUpload = pathname.startsWith('/api/studio/sheets/')
          || pathname.startsWith('/api/studio/sheet-guard/')
          || pathname.startsWith('/api/studio/ui-packs/')
          || pathname.startsWith('/api/studio/process/')
          || pathname.startsWith('/api/studio/skillpack/')
          || pathname.startsWith('/api/studio/daily/')
          || pathname.startsWith('/api/studio/webapp/');
        const body = reqMethod === 'DELETE'
          ? { id: url.searchParams.get('id') || '' }
          : await readJsonBody(req, largeUpload ? 8 * 1024 * 1024 : 262144);

        const isConsumerLocked = async () => {
          try {
            const uiRes = await readUiState({
              workspaceRoot: ctx.activeRootReal,
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
            });
            return uiRes?.state?.consumerLockMode === 'locked_consumer';
          } catch {
            return false;
          }
        };

        const issueNextCsrfFields = () => {
          shouldIssueNextCsrfOnError = false;
          const next = issueDriverCsrfToken();
          return { csrfToken: next.token, nextCsrfToken: next.token };
        };

        const rejectIfConsumerLocked = async (actionDesc = '修改规则或流水线') => {
          if (await isConsumerLocked()) {
            sendJson(res, 403, {
              ok: false,
              code: 'CONSUMER_LOCKED_READONLY',
              i18nKey: 'server.error.server_dispatch_7', i18nParams: { p1: actionDesc }, error: `当前工作区已导入部门只读锁定包（locked_consumer），禁止${actionDesc}。`,
              ...(shouldIssueNextCsrfOnError ? issueNextCsrfFields() : {}),
            });
            return true;
          }
          return false;
        };

        const extractCsrfToken = () => {
          if (typeof body?.csrfToken === 'string' && body.csrfToken.trim()) {
            return body.csrfToken.trim();
          }
          const hdr = req.headers['x-studio-csrf-token'];
          if (typeof hdr === 'string' && hdr.trim()) {
            return hdr.trim();
          }
          return '';
        };

        const requireV1Csrf = () => {
          if (!consumeDriverCsrfToken(extractCsrfToken())) {
            sendJson(res, 403, {
              ok: false,
              code: 'INVALID_CSRF_TOKEN',
              i18nKey: 'server.error.server_dispatch_8', i18nParams: {  }, error: '一次性 CSRF 令牌无效或已过期，请刷新后重试。',
            });
            return false;
          }
          shouldIssueNextCsrfOnError = true;
          return true;
        };

        const withTempWorkbookPath = async (fn) => {
          if (typeof body.xlsxPath === 'string' && body.xlsxPath.trim()) {
            let baseRootReal = ctx.activeRootReal;
            const rawRepo = cleanString(body.repo || body.repoId || '', 240);
            if (rawRepo) {
              const cat = await ctx.getCatalog(false);
              const rec = cat?.byId?.get(rawRepo) || null;
              if (!rec) {
                throw Object.assign(Object.assign(new Error(`未找到指定的技能族仓库：${rawRepo}`), { i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: rawRepo } }), { statusCode: 404 });
              }
              baseRootReal = await realpath(resolve(String(rec.realPath))).catch(() => resolve(String(rec.realPath)));
            }
            const safePath = resolveRuntimeTargetPath(baseRootReal, body.xlsxPath, {
              allowedRoots: [baseRootReal, ctx.activeRootReal, ...ctx.allowedRoots, tmpdir()],
              strict: true,
            });
            return fn(safePath);
          }
          const rawB64 = body.xlsxBase64 || body.fileBase64 || '';
          if (typeof rawB64 === 'string' && rawB64.trim()) {
            await ensureStudioRuntimeDirs(ctx.activeLayout);
            const tmpDir = await mkdtemp(join(ctx.activeLayout.stagingDir, 'sheet-upload-'));
            const tmpFile = join(tmpDir, `${randomUUID().slice(0, 8)}.xlsx`);
            try {
              await writeFile(tmpFile, Buffer.from(rawB64, 'base64'));
              return await fn(tmpFile);
            } finally {
              await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
            }
          }
          return fn(null);
        };

        const resolveExplicitRepoRecord = async () => {
          const catalog = await ctx.getCatalog(false);
          const hasExplicit = Object.hasOwn(body, 'repo') || Object.hasOwn(body, 'repoId');
          const explicitVal = cleanString(body.repo ?? body.repoId ?? '', 240);
          const targetId = hasExplicit ? explicitVal : catalog.primaryRepoId;
          const record = targetId ? catalog.byId.get(targetId) : null;
          if (!record) {
            sendJson(res, 404, {
              ok: false,
              i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: explicitVal || '' }, error: `未找到指定的技能族仓库：${explicitVal || ''}`,
              ...(shouldIssueNextCsrfOnError ? issueNextCsrfFields() : {}),
            });
            return { catalog, record: null };
          }
          return { catalog, record };
        };

        const mut = {
          body,
          isConsumerLocked,
          rejectIfConsumerLocked,
          extractCsrfToken,
          requireV1Csrf,
          issueNextCsrfFields,
          withTempWorkbookPath,
          resolveExplicitRepoRecord,
          get shouldIssueNextCsrfOnError() { return shouldIssueNextCsrfOnError; },
          set shouldIssueNextCsrfOnError(v) { shouldIssueNextCsrfOnError = v; },
        };

        if (await handlePostReadonlyAllowedRoutes(ctx, mut, req, res, url, pathname, reqMethod)) return;
        if (await handlePostErgonomicsRoutes(ctx, mut, req, res, url, pathname, reqMethod)) return;

        if (!ctx.activeWritable && pathname !== '/api/studio/return-samples') {
          sendJson(res, 403, { ok: false, i18nKey: 'server.error.server_dispatch_9', i18nParams: {  }, error: '当前控制台处于只读模式；请去掉 --readonly 参数以启用审阅落盘。' });
          return;
        }

        if (await handlePostRunsControlRoutes(ctx, mut, req, res, url, pathname, reqMethod)) return;
        if (await handlePostGuardRoutes(ctx, mut, req, res, url, pathname, reqMethod)) return;
        if (await handlePostSetupTxnPipelineRoutes(ctx, mut, req, res, url, pathname, reqMethod)) return;
        if (await handlePostSessionsUiStateRoutes(ctx, mut, req, res, url, pathname, reqMethod)) return;
        if (await handlePostSheetsEvalDailyRoutes(ctx, mut, req, res, url, pathname, reqMethod)) return;
        if (await handlePostWebappSkillpackRoutes(ctx, mut, req, res, url, pathname, reqMethod)) return;
        if (await handlePostReleasesRoutes(ctx, mut, req, res, url, pathname, reqMethod)) return;
        if (await handlePostReviewsAndInboxRoutes(ctx, mut, req, res, url, pathname, reqMethod)) return;
        if (await handlePostInboxMutationRoutes(ctx, mut, req, res, url, pathname, reqMethod)) return;
        if (await handlePostDeliveryAndReleaseRoutes(ctx, mut, req, res, url, pathname, reqMethod)) return;
        if (await handlePostRepoPickerRoutes(ctx, mut, req, res, url, pathname, reqMethod)) return;
        if (await handlePostWorkbenchMiscRoutes(ctx, mut, req, res, url, pathname, reqMethod)) return;
      }

      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { ok: false, i18nKey: 'server.error.server_dispatch_10', i18nParams: { p1: pathname }, error: `未找到 API 路由：${pathname}` });
        return;
      }

      await handleStaticAssetRequest(ctx, req, res, pathname, url);
    } catch (error) {
      const status = error?.statusCode || 500;
      const extraCsrf = shouldIssueNextCsrfOnError
        ? (() => {
            shouldIssueNextCsrfOnError = false;
            const next = issueDriverCsrfToken();
            return { csrfToken: next.token, nextCsrfToken: next.token };
          })()
        : {};
      const safeErrMsg = scrubTextWithSecrets(error?.message || '服务器内部错误');
      if (status >= 500) {
        const rawStack = String(error?.stack || '');
        const firstFrameLine = rawStack.split('\n').find((ln, idx) => idx > 0 && ln.trim()) || '';
        console.error(JSON.stringify({
          event: 'studio_request_500',
          method: diagMethod || String(req.method || 'GET').toUpperCase(),
          pathname: sanitizeDiagnosticText(diagPathname || '/'),
          errorCode: error?.code || error?.name || null,
          message: sanitizeDiagnosticText(error?.message || '服务器内部错误').replace(/\s+/g, ' ').slice(0, 300),
          stackFirstFrame: sanitizeDiagnosticText(firstFrameLine).trim().slice(0, 240),
        }));
      }
      sendJson(res, status, {
        ok: false,
        ...(error?.blocked ? { blocked: true } : {}),
        ...(error?.code ? { code: error.code } : {}),
        ...(typeof error?.activeJobId === 'string' && error.activeJobId.trim() ? { activeJobId: error.activeJobId.trim() } : {}),
        ...(error?.i18nKey ? { i18nKey: error.i18nKey, i18nParams: error.i18nParams && typeof error.i18nParams === 'object' ? error.i18nParams : {} } : {}),
        ...(error?.reviewGate ? { reviewGate: error.reviewGate } : {}),
        ...(error?.packId ? { packId: error.packId } : {}),
        ...(Array.isArray(error?.violatingLicenses) ? { violatingLicenses: error.violatingLicenses } : {}),
        ...(Array.isArray(error?.violatingPackages) ? { violatingPackages: error.violatingPackages } : {}),
        ...(Array.isArray(error?.activeSliceIds) ? { activeSliceIds: error.activeSliceIds } : {}),
        ...(error?.threeTruthGate ? { threeTruthGate: error.threeTruthGate } : {}),
        ...(Array.isArray(error?.reworkReasons) ? { reworkReasons: error.reworkReasons } : {}),
        ...(error?.currentCompositeFingerprint ? { currentCompositeFingerprint: error.currentCompositeFingerprint } : {}),
        ...(error?.hostResolvedFrom ? { hostResolvedFrom: error.hostResolvedFrom } : {}),
        ...(error?.preferredHostId ? { preferredHostId: error.preferredHostId } : {}),
        ...(error?.preferredHostUnavailable !== undefined ? { preferredHostUnavailable: Boolean(error.preferredHostUnavailable) } : {}),
        error: safeErrMsg,
        ...extraCsrf,
      });
    } finally {
      if (cacheMutationSeen) {
        try { ctx.readOnlyShortCache?.bumpGeneration?.(); } catch {}
      }
    }
  };
}
