// @feature STU010
// @scenario S-015

/**
 * 独立无地址栏浏览器应用窗口（--app=<url>）跨平台拉起与回环地址校验。
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

function isExecutableInPath(binName, env = process.env) {
  const pathVal = String(env?.PATH || '');
  for (const seg of pathVal.split(delimiter)) {
    const clean = seg.trim();
    if (!clean) continue;
    const candidate = join(clean, binName);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

const SAFE_LOOPBACK_URL_RE = /^https?:\/\/(?:127\.0\.0\.1|localhost):\d+(?:\/[^\r\n"<>|`$&;\s'?]*)?(?:\?[A-Za-z0-9_.-]+=[A-Za-z0-9_.:/%+-]*(?:&[A-Za-z0-9_.-]+=[A-Za-z0-9_.:/%+-]*)*)?$/;

function isSafeLoopbackUrl(rawUrl) {
  const s = String(rawUrl ?? '').trim();
  if (!SAFE_LOOPBACK_URL_RE.test(s)) return false;
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host !== '127.0.0.1' && host !== 'localhost') return false;
    const portNum = Number(parsed.port);
    return Number.isInteger(portNum) && portNum > 0 && portNum <= 65535;
  } catch {
    return false;
  }
}

/**
 * 在各平台优先以独立无地址栏 --app=<url> 模式拉起 Studio 窗口（或 dryRun 返回选中后端）。
 */
export async function launchStandaloneAppWindow({ url, platform = process.platform, env = process.env, dryRun = false } = {}) {
  if (!isSafeLoopbackUrl(url)) {
    throw Object.assign(new Error(`仅允许打开本地回环 Studio 地址（收到：${String(url ?? '')}）。`), { statusCode: 400 });
  }

  let backend = 'system-open';
  let command = 'open';
  let args = [url];

  if (platform === 'darwin') {
    const macBrowsers = [
      { backend: 'chrome-app', bin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
      { backend: 'edge-app', bin: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' },
      { backend: 'brave-app', bin: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser' },
    ];
    const hit = macBrowsers.find(b => existsSync(b.bin));
    if (hit) {
      backend = hit.backend;
      command = hit.bin;
      args = [`--app=${url}`];
    } else {
      backend = 'system-open';
      command = 'open';
      args = [url];
    }
  } else if (platform === 'win32') {
    const pf = env?.ProgramFiles || 'C:\\Program Files';
    const pf86 = env?.['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localApp = env?.LOCALAPPDATA || '';
    const winBrowsers = [
      { backend: 'edge-app', bin: join(pf, 'Microsoft/Edge/Application/msedge.exe') },
      { backend: 'edge-app', bin: join(pf86, 'Microsoft/Edge/Application/msedge.exe') },
      { backend: 'chrome-app', bin: join(pf, 'Google/Chrome/Application/chrome.exe') },
      { backend: 'chrome-app', bin: join(pf86, 'Google/Chrome/Application/chrome.exe') },
      ...(localApp ? [{ backend: 'chrome-app', bin: join(localApp, 'Google/Chrome/Application/chrome.exe') }] : []),
    ];
    const hit = winBrowsers.find(b => existsSync(b.bin));
    if (hit) {
      backend = hit.backend;
      command = hit.bin;
      args = [`--app=${url}`];
    } else {
      backend = 'system-open';
      command = 'rundll32.exe';
      args = ['url.dll,FileProtocolHandler', url];
    }
  } else {
    const linuxBrowsers = [
      { backend: 'chrome-app', bin: 'google-chrome' },
      { backend: 'chromium-app', bin: 'chromium' },
      { backend: 'chromium-app', bin: 'chromium-browser' },
      { backend: 'edge-app', bin: 'microsoft-edge' },
      { backend: 'brave-app', bin: 'brave-browser' },
    ];
    let hit = null;
    for (const item of linuxBrowsers) {
      const resolved = isExecutableInPath(item.bin, env);
      if (resolved) {
        hit = { backend: item.backend, bin: resolved };
        break;
      }
    }
    if (hit) {
      backend = hit.backend;
      command = hit.bin;
      args = [`--app=${url}`];
    } else {
      backend = 'system-open';
      command = 'xdg-open';
      args = [url];
    }
  }

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      platform,
      url,
      backend,
      command,
      args,
    };
  }

  const child = spawn(command, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();

  return {
    ok: true,
    dryRun: false,
    platform,
    url,
    backend,
    launched: true,
  };
}
