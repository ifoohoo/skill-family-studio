// @requirement REQ-STUDIO-017
// @feature STU020
// @scenario S-025
// Antigravity Sidecar 配置写入、最近 handoff 指针持久化与本地回环代理服务

import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertSafePathWithinBase,
  resolveDefaultStudioPaths,
  writeAtomicWithFsync,
} from '../runtime-store.mjs';
import {
  isSafeDirNoSymlink,
  isSafeRegularFileNoSymlink,
} from './shared.mjs';

/**
 * 幂等检测并写入 Antigravity Sidecar 配置文件（<homeDir>/.gemini/config/sidecars/skill-family-studio-pane/sidecar.json）。
 */
export async function ensureAntigravitySidecarConfig({
  homeDir = homedir(),
  sourceHost = 'antigravity',
  openMode = 'sidebar',
  cliPath = null,
} = {}) {
  const resolvedHome = resolve(String(homeDir || homedir()));
  const geminiConfigDir = join(resolvedHome, '.gemini', 'config');
  const shouldWrite = openMode === 'sidebar' && (sourceHost === 'antigravity' || existsSync(geminiConfigDir));
  const sidecarDir = join(geminiConfigDir, 'sidecars', 'skill-family-studio-pane');
  const sidecarFile = join(sidecarDir, 'sidecar.json');

  if (!shouldWrite) {
    return {
      written: false,
      reason: openMode !== 'sidebar' ? 'open_mode_not_sidebar' : 'gemini_config_dir_absent',
      sidecarConfigPath: sidecarFile,
    };
  }

  const resolvedCli = cliPath
    ? resolve(String(cliPath))
    : fileURLToPath(new URL('../../bin/skill-family-studio.mjs', import.meta.url));

  await assertSafePathWithinBase(resolvedHome, sidecarDir);
  await mkdir(sidecarDir, { recursive: true });
  await assertSafePathWithinBase(resolvedHome, sidecarFile);

  const payload = {
    command: 'node',
    args: [resolvedCli, 'serve-sidecar-proxy', '--home-dir', resolvedHome],
    restart_policy: 'always',
    display_name: 'Skill Family Studio',
    description: '伴随语义任务清单、子会话真窗口水位监控与接力工作台遥控器',
    has_web_ui: true,
    agent_permissions: {
      allows_user_interactions: true,
    },
    ui_config: {
      display_name: 'Skill Family Studio',
      views: [
        {
          path: '/?embed=1',
          entrypoint: 'SIDECAR_UI_ENTRYPOINT_AUX_PANE',
          title: 'Studio 工作台',
        },
      ],
    },
  };

  await writeAtomicWithFsync(sidecarFile, `${JSON.stringify(payload, null, 2)}\n`, {
    baseDir: resolvedHome,
    mode: 0o644,
  });

  return {
    written: true,
    sidecarConfigPath: sidecarFile,
    payload,
  };
}

/**
 * 持久化最近一次 handoff 与活动 Studio 端口索引，供 serve-sidecar-proxy 本地回环转发。
 */
export async function writeLatestHandoffPointer({
  homeDir = homedir(),
  handoffId,
  rootDigest,
  port,
} = {}) {
  const paths = resolveDefaultStudioPaths({ homeDir });
  await assertSafePathWithinBase(paths.homeDir, paths.prefsDir);
  await mkdir(paths.prefsDir, { recursive: true });
  const pointerPath = join(paths.prefsDir, 'latest-handoff.json');
  const doc = {
    schemaVersion: 1,
    handoffId,
    rootDigest,
    port,
    updatedAt: new Date().toISOString(),
  };
  await writeAtomicWithFsync(pointerPath, `${JSON.stringify(doc, null, 2)}\n`, {
    baseDir: paths.homeDir,
    mode: 0o644,
  });
  return pointerPath;
}

function probeHealth(port, timeoutMs = 1000) {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return Promise.resolve(false);
  return new Promise(resolveProbe => {
    const req = httpRequest(
      { host: '127.0.0.1', port, path: '/api/health', method: 'GET', timeout: timeoutMs },
      res => {
        res.resume();
        resolveProbe(res.statusCode === 200);
      },
    );
    req.on('error', () => resolveProbe(false));
    req.on('timeout', () => { req.destroy(); resolveProbe(false); });
    req.end();
  });
}

async function resolveActiveStudioTarget({ homeDir = homedir(), targetPort = null } = {}) {
  if (Number.isInteger(targetPort) && targetPort > 0) {
    return { port: targetPort, handoffId: null };
  }
  const paths = resolveDefaultStudioPaths({ homeDir });
  const pointerPath = join(paths.prefsDir, 'latest-handoff.json');
  try {
    if (await isSafeRegularFileNoSymlink(pointerPath)) {
      const ptr = JSON.parse(await readFile(pointerPath, 'utf8'));
      if (Number.isInteger(ptr?.port) && (await probeHealth(ptr.port))) {
        return { port: ptr.port, handoffId: ptr.handoffId || null };
      }
    }
  } catch {}

  try {
    if (await isSafeDirNoSymlink(paths.daemonsIndexDir)) {
      const ents = await readdir(paths.daemonsIndexDir, { withFileTypes: true });
      for (const ent of ents) {
        if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
        const p = join(paths.daemonsIndexDir, ent.name);
        if (!(await isSafeRegularFileNoSymlink(p))) continue;
        const doc = JSON.parse(await readFile(p, 'utf8'));
        if (Number.isInteger(doc?.port) && (await probeHealth(doc.port))) {
          return { port: doc.port, handoffId: null };
        }
      }
    }
  } catch {}

  if (await probeHealth(57630)) {
    return { port: 57630, handoffId: null };
  }
  return { port: null, handoffId: null };
}

/**
 * 启动 Sidecar 轻量本地回环代理（serve-sidecar-proxy）：仅监听 127.0.0.1 并透明转发至活动 Studio 端口。
 */
export async function startSidecarProxyServer({
  port = 0,
  targetPort = null,
  homeDir = homedir(),
} = {}) {
  const initialTarget = await resolveActiveStudioTarget({ homeDir, targetPort });

  const server = createServer(async (req, res) => {
    req.pause();
    const boundAddr = server.address();
    const actualProxyPort = typeof boundAddr === 'object' && boundAddr ? boundAddr.port : port;
    const methodUpper = String(req.method || 'GET').toUpperCase();
    const isReadMethod = methodUpper === 'GET' || methodUpper === 'HEAD' || methodUpper === 'OPTIONS';

    const rawOrigin = req.headers.origin;
    let hasValidInboundOrigin = false;
    if (rawOrigin !== undefined) {
      const trimmedOrigin = typeof rawOrigin === 'string' ? rawOrigin.trim() : '';
      let originAllowed = false;
      if (trimmedOrigin && trimmedOrigin.toLowerCase() !== 'null') {
        try {
          const parsedOrigin = new URL(trimmedOrigin);
          const originHost = parsedOrigin.hostname.toLowerCase();
          const originPort = parsedOrigin.port
            ? Number(parsedOrigin.port)
            : (parsedOrigin.protocol === 'https:' ? 443 : 80);
          originAllowed = parsedOrigin.protocol === 'http:'
            && parsedOrigin.origin === trimmedOrigin
            && (originHost === '127.0.0.1' || originHost === 'localhost')
            && Number(actualProxyPort) > 0
            && originPort === Number(actualProxyPort);
        } catch {
          originAllowed = false;
        }
      }
      if (!originAllowed) {
        req.resume();
        res.writeHead(403, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(JSON.stringify({
          ok: false,
          code: 'FORBIDDEN_ORIGIN',
          error: 'Sidecar 代理已拒绝非同端口本地回环 Origin 请求。',
        }));
        return;
      }
      hasValidInboundOrigin = true;
    }

    const rawSecFetchSite = req.headers['sec-fetch-site'];
    if (rawSecFetchSite !== undefined) {
      const sfs = typeof rawSecFetchSite === 'string' ? rawSecFetchSite.trim().toLowerCase() : '';
      const allowedSfs = isReadMethod ? (sfs === 'same-origin' || sfs === 'none') : (sfs === 'same-origin');
      if (!allowedSfs) {
        req.resume();
        res.writeHead(403, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(JSON.stringify({
          ok: false,
          code: 'FORBIDDEN_SEC_FETCH_SITE',
          error: 'Sidecar 代理已拒绝跨站 Sec-Fetch-Site 请求。',
        }));
        return;
      }
    }

    const resolved = await resolveActiveStudioTarget({ homeDir, targetPort });
    if (!resolved.port) {
      req.resume();
      res.writeHead(503, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end('<!doctype html><meta charset="utf-8"><title>Skill Family Studio Sidecar</title><p>当前未检测到运行中的 Skill Family Studio 控制台，请执行 /skill-family-studio 接力命令拉起服务。</p>');
      return;
    }

    let forwardPath = req.url || '/?embed=1';
    try {
      const u = new URL(forwardPath, 'http://127.0.0.1');
      if (u.pathname === '/' && !u.searchParams.has('embed')) {
        u.searchParams.set('embed', '1');
      }
      if (u.pathname === '/' && resolved.handoffId && !u.searchParams.has('handoff')) {
        u.searchParams.set('handoff', resolved.handoffId);
      }
      forwardPath = `${u.pathname}${u.search}`;
    } catch {}

    const forwardHeaders = {
      ...req.headers,
      host: `127.0.0.1:${resolved.port}`,
    };
    if (hasValidInboundOrigin) {
      forwardHeaders.origin = `http://127.0.0.1:${resolved.port}`;
    }
    if (typeof req.headers.referer === 'string' && req.headers.referer.trim()) {
      try {
        const refUrl = new URL(req.headers.referer.trim());
        const refHost = refUrl.hostname.toLowerCase();
        const refPort = refUrl.port
          ? Number(refUrl.port)
          : (refUrl.protocol === 'https:' ? 443 : 80);
        if (
          refUrl.protocol === 'http:'
          && (refHost === '127.0.0.1' || refHost === 'localhost')
          && Number(actualProxyPort) > 0
          && refPort === Number(actualProxyPort)
        ) {
          forwardHeaders.referer = `http://127.0.0.1:${resolved.port}${refUrl.pathname}${refUrl.search}${refUrl.hash}`;
        }
      } catch {}
    }

    const upstreamReq = httpRequest(
      {
        host: '127.0.0.1',
        port: resolved.port,
        method: req.method || 'GET',
        path: forwardPath,
        headers: forwardHeaders,
      },
      upstreamRes => {
        res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      },
    );

    upstreamReq.on('error', err => {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err?.message || 'sidecar_proxy_upstream_error' }));
      } else {
        res.destroy();
      }
    });

    req.pipe(upstreamReq);
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  const boundPort = typeof addr === 'object' && addr ? addr.port : port;
  return {
    port: boundPort,
    targetPort: initialTarget.port,
    url: `http://127.0.0.1:${boundPort}/?embed=1`,
    close: () => new Promise(resolveClose => server.close(() => resolveClose())),
  };
}
