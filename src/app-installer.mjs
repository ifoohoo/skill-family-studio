// @feature STU010
// @scenario S-015

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, parse, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertSafePathWithinBase,
  resolveDefaultStudioPaths,
  writeAtomicWithFsync,
} from './runtime-store.mjs';

export { assertSafePathWithinBase, resolveDefaultStudioPaths };

const STUDIO_CLI_PATH = fileURLToPath(new URL('../bin/skill-family-studio.mjs', import.meta.url));
const STUDIO_PKG_JSON_PATH = fileURLToPath(new URL('../package.json', import.meta.url));
const MARKER_FILENAME = '.studio-installed-marker.json';
const MAC_BUNDLE_ID = 'com.skillfamily.studio';
const MAC_APP_NAME = 'Skill Family Studio.app';
const WIN_START_CMD_NAME = 'Skill Family Studio.cmd';
const LINUX_DESKTOP_NAME = 'skill-family-studio.desktop';

export function readStudioPackageVersion() {
  try {
    const pkg = JSON.parse(readFileSync(STUDIO_PKG_JSON_PATH, 'utf8'));
    if (typeof pkg?.version === 'string' && /^\d+\.\d+\.\d+/.test(pkg.version.trim())) {
      return pkg.version.trim();
    }
  } catch {}
  return '0.8.0';
}

export function isEphemeralNpxPath(candidatePath) {
  const normalized = String(candidatePath || '').replace(/\\/g, '/');
  return /(?:^|\/)_npx\/|(?:^|\/)npx-cache\/|(?:^|\/)npm-cache\/_npx\//i.test(normalized);
}

export function resolvePersistentStudioCliPath({
  cliPath = STUDIO_CLI_PATH,
  env = process.env,
  homeDir = homedir(),
} = {}) {
  let resolvedInput = resolve(String(cliPath || STUDIO_CLI_PATH));
  try {
    resolvedInput = realpathSync(resolvedInput);
  } catch {}
  if (!isEphemeralNpxPath(resolvedInput)) {
    return {
      cliPath: resolvedInput,
      ephemeralCliDetected: false,
      ephemeralCliWarning: null,
    };
  }
  const safeHome = resolve(String(homeDir || homedir()));
  const candidates = [];
  if (process.platform === 'win32') {
    const appData = env?.APPDATA || join(safeHome, 'AppData', 'Roaming');
    candidates.push(
      join(appData, 'npm', 'node_modules', 'skill-family-studio', 'bin', 'skill-family-studio.mjs'),
      join(dirname(process.execPath), 'node_modules', 'skill-family-studio', 'bin', 'skill-family-studio.mjs'),
    );
    for (const seg of String(env?.PATH || '').split(delimiter)) {
      const clean = seg.trim();
      if (!clean) continue;
      candidates.push(join(clean, 'node_modules', 'skill-family-studio', 'bin', 'skill-family-studio.mjs'));
    }
  } else {
    for (const seg of String(env?.PATH || '').split(delimiter)) {
      const clean = seg.trim();
      if (!clean) continue;
      candidates.push(join(clean, 'skill-family-studio'));
    }
    candidates.push(
      join(safeHome, '.local/bin/skill-family-studio'),
      join(safeHome, '.npm-global/bin/skill-family-studio'),
    );
  }
  for (const cand of candidates) {
    try {
      if (!existsSync(cand)) continue;
      const real = realpathSync(cand);
      if (!isEphemeralNpxPath(real)) {
        return {
          cliPath: real,
          ephemeralCliDetected: false,
          ephemeralCliWarning: null,
        };
      }
    } catch {}
  }
  return {
    cliPath: resolvedInput,
    ephemeralCliDetected: true,
    ephemeralCliWarning:
      '当前是通过 npx 临时缓存执行安装，桌面入口暂指向临时缓存路径；建议先运行 npm install -g skill-family-studio 再重跑 install-app 以获得持久化桌面入口。',
  };
}

const APP_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none">
  <defs>
    <linearGradient id="bg" x1="12" y1="8" x2="116" y2="120" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#312E81"/>
      <stop offset="100%" stop-color="#0F172A"/>
    </linearGradient>
    <linearGradient id="accent" x1="28" y1="28" x2="100" y2="100" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#60A5FA"/>
      <stop offset="100%" stop-color="#34D399"/>
    </linearGradient>
  </defs>
  <rect x="8" y="8" width="112" height="112" rx="26" fill="url(#bg)"/>
  <rect x="28" y="34" width="32" height="22" rx="6" fill="url(#accent)"/>
  <rect x="68" y="34" width="32" height="22" rx="6" fill="#A5B4FC"/>
  <rect x="48" y="72" width="36" height="22" rx="6" fill="#34D399"/>
  <path d="M44 56v8h20v8M84 56v8H68v8" stroke="#E2E8F0" stroke-width="4" stroke-linecap="round"/>
</svg>
`;

async function assertNotSymlinkTarget(absPath) {
  try {
    const st = await lstat(absPath);
    if (st.isSymbolicLink()) {
      throw Object.assign(new Error(`目标路径为符号链接，已拒绝访问：${absPath}`), { statusCode: 400 });
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
}

async function ensureDirNoSymlink(baseDir, targetDir) {
  const safeTarget = await assertSafePathWithinBase(baseDir, targetDir);
  await mkdir(safeTarget, { recursive: true });
  return safeTarget;
}

function parseNode22Version(rawText) {
  const clean = String(rawText ?? '').trim();
  const m = /^v?(22\.\d+\.\d+)(?:[-+].*)?$/.exec(clean);
  return m ? `v${m[1]}` : null;
}

function listVersionDirsDesc(parentDir, prefix = 'v22') {
  try {
    if (!existsSync(parentDir)) return [];
    return readdirSync(parentDir, { withFileTypes: true })
      .filter(d => d.isDirectory() && d.name.startsWith(prefix))
      .map(d => d.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  } catch {
    return [];
  }
}

function probeNodeVersion(nodePath) {
  try {
    if (!nodePath || !existsSync(nodePath)) return null;
    if (nodePath === process.execPath && process.versions?.node) {
      return parseNode22Version(process.versions.node);
    }
    const res = spawnSync(nodePath, ['-v'], {
      encoding: 'utf8',
      timeout: 2500,
      windowsHide: true,
    });
    if (res.status !== 0) return null;
    return parseNode22Version(res.stdout || res.stderr);
  } catch {
    return null;
  }
}

/**
 * 探测可用的 Node.js 22.x 可执行文件路径，解决桌面 GUI 启动器 PATH 精简导致找不到 Node 的问题。
 */
export function discoverNode22Executable({ execPath = process.execPath, env = process.env, homeDir = homedir() } = {}) {
  const resolvedHome = resolve(String(homeDir || homedir()));
  const rawCandidates = [];

  if (typeof execPath === 'string' && execPath.trim()) {
    rawCandidates.push(resolve(execPath.trim()));
  }

  const fnmBase = join(resolvedHome, '.local/share/fnm/node-versions');
  for (const verDir of listVersionDirsDesc(fnmBase, 'v22')) {
    rawCandidates.push(join(fnmBase, verDir, 'installation/bin/node'));
  }

  const nvmBase = join(resolvedHome, '.nvm/versions/node');
  for (const verDir of listVersionDirsDesc(nvmBase, 'v22')) {
    rawCandidates.push(join(nvmBase, verDir, 'bin/node'));
  }

  rawCandidates.push(join(resolvedHome, '.volta/bin/node'));

  if (typeof env?.PATH === 'string' && env.PATH.trim()) {
    const binName = process.platform === 'win32' ? 'node.exe' : 'node';
    for (const seg of env.PATH.split(delimiter)) {
      const clean = seg.trim();
      if (clean) rawCandidates.push(join(clean, binName));
    }
  }

  rawCandidates.push('/opt/homebrew/bin/node', '/usr/local/bin/node');

  const seen = new Set();
  const candidates = [];
  for (const cand of rawCandidates) {
    if (!cand || seen.has(cand)) continue;
    seen.add(cand);
    if (existsSync(cand)) candidates.push(cand);
  }

  for (const cand of candidates) {
    const ver = probeNodeVersion(cand);
    if (ver) {
      return {
        found: true,
        executablePath: cand,
        version: ver,
        candidates,
      };
    }
  }

  return {
    found: false,
    executablePath: null,
    version: null,
    candidates,
  };
}

function resolveAppPathsForPlatform({ platform, homeDir, targetDir }) {
  const paths = resolveDefaultStudioPaths({ homeDir });
  const baseHome = paths.homeDir;
  if (platform === 'darwin') {
    const entryDir = targetDir ? resolve(targetDir) : join(baseHome, 'Applications');
    const appEntryPath = join(entryDir, MAC_APP_NAME);
    return {
      ...paths,
      entryDir,
      appEntryPath,
      launcherPath: join(appEntryPath, 'Contents/MacOS/SkillFamilyStudio'),
      markerPath: join(entryDir, MARKER_FILENAME),
      auxiliaryDir: null,
    };
  }
  if (platform === 'win32') {
    const entryDir = targetDir ? resolve(targetDir) : join(baseHome, 'AppData/Roaming/Microsoft/Windows/Start Menu/Programs');
    const localAppDir = join(baseHome, 'AppData/Local/SkillFamilyStudio');
    return {
      ...paths,
      entryDir,
      appEntryPath: join(entryDir, WIN_START_CMD_NAME),
      launcherPath: join(localAppDir, 'launch-studio.vbs'),
      ps1Path: join(localAppDir, 'launch-studio.ps1'),
      markerPath: join(entryDir, MARKER_FILENAME),
      auxiliaryDir: localAppDir,
    };
  }
  const entryDir = targetDir ? resolve(targetDir) : join(baseHome, '.local/share/applications');
  const localShareDir = join(baseHome, '.local/share/skill-family-studio');
  return {
    ...paths,
    entryDir,
    appEntryPath: join(entryDir, LINUX_DESKTOP_NAME),
    launcherPath: join(localShareDir, 'launch-studio.sh'),
    iconPath: join(localShareDir, 'skill-family-studio.svg'),
    markerPath: join(entryDir, MARKER_FILENAME),
    auxiliaryDir: localShareDir,
  };
}

async function detectDarwinBackend(launcherPath) {
  try {
    const buf = await readFile(launcherPath);
    if (buf.length >= 4 && !buf.subarray(0, 2).equals(Buffer.from('#!'))) {
      return 'macos-wkwebview-native';
    }
    return 'macos-app-window-script';
  } catch {
    return (process.platform === 'darwin' && existsSync('/usr/bin/swiftc'))
      ? 'macos-wkwebview-native'
      : 'macos-app-window-script';
  }
}

/**
 * 只读检查桌面应用入口与用户默认工作区安装状态。
 */
export async function inspectAppInstallStatus({ platform = process.platform, homeDir = homedir(), targetDir = null } = {}) {
  const layout = resolveAppPathsForPlatform({ platform, homeDir, targetDir });
  const nodeInfo = discoverNode22Executable({ homeDir: layout.homeDir });

  let installed = false;
  let windowBackend = 'unknown';

  if (platform === 'darwin') {
    const plistExists = existsSync(join(layout.appEntryPath, 'Contents/Info.plist'));
    const execExists = existsSync(layout.launcherPath);
    installed = plistExists && execExists;
    windowBackend = await detectDarwinBackend(layout.launcherPath);
  } else if (platform === 'win32') {
    installed = existsSync(layout.appEntryPath) && existsSync(layout.launcherPath) && existsSync(layout.ps1Path);
    windowBackend = 'windows-vbs-app-window';
  } else {
    installed = existsSync(layout.appEntryPath) && existsSync(layout.launcherPath);
    windowBackend = 'linux-xdg-app-window';
  }

  return {
    ok: true,
    platform,
    installed,
    appEntryPath: layout.appEntryPath,
    windowBackend,
    nodeExecutable: nodeInfo.executablePath,
    defaultProjectsRoot: layout.defaultProjectsRoot,
    preferencesPath: layout.prefsFile,
  };
}

function buildMacInfoPlist(version = readStudioPackageVersion()) {
  const safeVersion = String(version || '0.8.0').replace(/[^0-9A-Za-z._-]/g, '');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleDisplayName</key>
  <string>Skill Family Studio</string>
  <key>CFBundleExecutable</key>
  <string>SkillFamilyStudio</string>
  <key>CFBundleIdentifier</key>
  <string>${MAC_BUNDLE_ID}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>Skill Family Studio</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${safeVersion}</string>
  <key>CFBundleVersion</key>
  <string>${safeVersion}</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
`;
}

function shellEscapeDouble(val) {
  return String(val).replace(/(["\\$`])/g, '\\$1');
}

function buildPosixLaunchCoreScript({ nodeExecutable, studioCliPath }) {
  const safeNode = assertNoControlChars(nodeExecutable, 'POSIX Node 路径');
  const safeCli = assertNoControlChars(studioCliPath, 'POSIX CLI 路径');
  return `#!/usr/bin/env bash
set -euo pipefail

NODE_BIN="${shellEscapeDouble(safeNode)}"
STUDIO_CLI="${shellEscapeDouble(safeCli)}"

find_node22() {
  if [ -n "$NODE_BIN" ] && [ -x "$NODE_BIN" ]; then
    if "$NODE_BIN" -v 2>/dev/null | grep -qE '^v22\\.'; then
      echo "$NODE_BIN"
      return 0
    fi
  fi
  for cand in \\
    "$HOME/.local/share/fnm/node-versions"/v22*/installation/bin/node \\
    "$HOME/.nvm/versions/node"/v22*/bin/node \\
    "$HOME/.volta/bin/node" \\
    "/opt/homebrew/bin/node" \\
    "/usr/local/bin/node" \\
    "$(command -v node 2>/dev/null || true)"; do
    if [ -n "$cand" ] && [ -x "$cand" ] && "$cand" -v 2>/dev/null | grep -qE '^v22\\.'; then
      echo "$cand"
      return 0
    fi
  done
  return 1
}

RESOLVED_NODE="$(find_node22 || true)"
if [ -z "$RESOLVED_NODE" ]; then
  echo "未找到 Node.js 22.x 运行时，请先安装 Node 22 后重试。" >&2
  exit 1
fi

RESOLVED_CLI="$STUDIO_CLI"
if [ ! -f "$RESOLVED_CLI" ]; then
  RESOLVED_CLI="$(command -v skill-family-studio 2>/dev/null || true)"
fi
if [ -z "$RESOLVED_CLI" ] || [ ! -e "$RESOLVED_CLI" ]; then
  echo "未找到 Skill Family Studio 可执行入口，请运行 npm install -g skill-family-studio 后重跑 install-app。" >&2
  exit 1
fi

JSON_OUT="$("$RESOLVED_NODE" "$RESOLVED_CLI" ensure --app-launch --json)"
URL="$("$RESOLVED_NODE" -e 'const d = JSON.parse(require("fs").readFileSync(0, "utf8")); if (!d || !d.url) process.exit(2); process.stdout.write(String(d.url));' <<< "$JSON_OUT")"
printf '%s' "$URL"
`;
}

function buildMacFallbackScript() {
  return `#!/usr/bin/env bash
set -euo pipefail
SELF_DIR="$(cd "$(dirname "$0")" && pwd)"
URL="$("$SELF_DIR/../Resources/launch-core.sh")"
for BROWSER in \\
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \\
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" \\
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"; do
  if [ -x "$BROWSER" ]; then
    nohup "$BROWSER" --app="$URL" >/dev/null 2>&1 &
    exit 0
  fi
done
open "$URL"
`;
}

function buildMacSwiftSource() {
  return `import Cocoa
import WebKit

final class StudioAppDelegate: NSObject, NSApplicationDelegate, WKUIDelegate {
    var window: NSWindow!
    var webView: WKWebView!

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupMainMenu()

        let launchCorePath = Bundle.main.bundlePath + "/Contents/Resources/launch-core.sh"
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/bin/bash")
        task.arguments = [launchCorePath]

        let outPipe = Pipe()
        let errPipe = Pipe()
        task.standardOutput = outPipe
        task.standardError = errPipe

        do {
            try task.run()
            task.waitUntilExit()
        } catch {
            showErrorAndQuit("无法启动本地控制台内核：\\(error.localizedDescription)")
            return
        }

        let outData = outPipe.fileHandleForReading.readDataToEndOfFile()
        let errData = errPipe.fileHandleForReading.readDataToEndOfFile()
        let urlString = String(data: outData, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let errString = String(data: errData, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""

        guard task.terminationStatus == 0, let targetUrl = URL(string: urlString), !urlString.isEmpty else {
            showErrorAndQuit(errString.isEmpty ? "未能获取有效的控制台地址，请确认已安装 Node.js 22。" : errString)
            return
        }

        let config = WKWebViewConfiguration()
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")
        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 1440, height: 920), configuration: config)
        webView.uiDelegate = self
        webView.autoresizingMask = [.width, .height]

        let styleMask: NSWindow.StyleMask = [.titled, .closable, .miniaturizable, .resizable]
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1440, height: 920),
            styleMask: styleMask,
            backing: .buffered,
            defer: false
        )
        window.title = "Skill Family Studio"
        window.center()
        window.contentView = webView
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        webView.load(URLRequest(url: targetUrl))
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return true
    }

    @objc func reloadStudio(_ sender: Any?) {
        webView?.reload(sender)
    }

    @objc func openEnvDrawer(_ sender: Any?) {
        webView?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('studio:open-env-drawer'))", completionHandler: nil)
    }

    @objc func toggleUiMode(_ sender: Any?) {
        webView?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('studio:toggle-ui-mode'))", completionHandler: nil)
    }

    private func setupMainMenu() {
        let mainMenu = NSMenu()

        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)
        let appMenu = NSMenu()
        appMenu.addItem(NSMenuItem(title: "环境与引擎设置", action: #selector(openEnvDrawer(_:)), keyEquivalent: ","))
        appMenu.addItem(NSMenuItem(title: "切换专注/全景模式", action: #selector(toggleUiMode(_:)), keyEquivalent: "e"))
        appMenu.addItem(NSMenuItem(title: "刷新工作台", action: #selector(reloadStudio(_:)), keyEquivalent: "r"))
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(NSMenuItem(title: "退出 Skill Family Studio", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"))
        appMenuItem.submenu = appMenu

        let editMenuItem = NSMenuItem()
        mainMenu.addItem(editMenuItem)
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(NSMenuItem(title: "撤销", action: Selector(("undo:")), keyEquivalent: "z"))
        editMenu.addItem(NSMenuItem(title: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x"))
        editMenu.addItem(NSMenuItem(title: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c"))
        editMenu.addItem(NSMenuItem(title: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v"))
        editMenu.addItem(NSMenuItem(title: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a"))
        editMenuItem.submenu = editMenu

        NSApp.mainMenu = mainMenu
    }

    private func showErrorAndQuit(_ message: String) {
        let alert = NSAlert()
        alert.messageText = "Skill Family Studio 启动失败"
        alert.informativeText = message
        alert.alertStyle = .warning
        alert.addButton(withTitle: "退出")
        alert.runModal()
        NSApp.terminate(nil)
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = StudioAppDelegate()
app.delegate = delegate
app.run()
`;
}

function buildWindowsPs1Script({ nodeExecutable, studioCliPath }) {
  const safeNode = assertNoControlChars(nodeExecutable, 'Windows Node 路径');
  const safeCli = assertNoControlChars(studioCliPath, 'Windows CLI 路径');
  const psNode = safeNode.replace(/'/g, "''");
  const psCli = safeCli.replace(/'/g, "''");
  return `$ErrorActionPreference = 'Stop'
try {
  $nodeExe = '${psNode}'
  if (-not (Test-Path $nodeExe)) {
    $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($cmd) { $nodeExe = $cmd.Source }
  }
  if (-not (Test-Path $nodeExe)) {
    throw 'Node.js 22.x executable not found.'
  }
  $nodeVer = (& $nodeExe -v 2>$null | Out-String).Trim()
  if ($nodeVer -notmatch '^v22\\.') {
    throw "需要 Node.js 22.x（当前检测到 $nodeVer）。"
  }
  $cliPath = '${psCli}'
  $useDirectCmd = $false
  if (-not (Test-Path $cliPath) -or ($cliPath -notmatch '\\.(mjs|cjs|js)$')) {
    $mjsCandidates = @(
      (Join-Path $env:APPDATA 'npm\\node_modules\\skill-family-studio\\bin\\skill-family-studio.mjs'),
      (Join-Path (Split-Path $nodeExe -Parent) 'node_modules\\skill-family-studio\\bin\\skill-family-studio.mjs')
    )
    $foundMjs = $mjsCandidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
    if ($foundMjs) {
      $cliPath = $foundMjs
    } else {
      $cliCmd = Get-Command skill-family-studio.cmd -ErrorAction SilentlyContinue
      if ($cliCmd) {
        $cliPath = $cliCmd.Source
        $useDirectCmd = $true
      }
    }
  }
  if (-not (Test-Path $cliPath)) {
    throw 'Skill Family Studio CLI not found. Please run npm install -g skill-family-studio.'
  }
  if ($useDirectCmd) {
    $jsonOut = & $cliPath ensure --app-launch --json | Out-String
  } else {
    $jsonOut = & $nodeExe $cliPath ensure --app-launch --json | Out-String
  }
  $parsed = $jsonOut | ConvertFrom-Json
  $url = $parsed.url
  if (-not $url) {
    throw 'Failed to resolve Skill Family Studio URL.'
  }
  $browserCandidates = @(
    "$env:ProgramFiles\\Microsoft\\Edge\\Application\\msedge.exe",
    "\${env:ProgramFiles(x86)}\\Microsoft\\Edge\\Application\\msedge.exe",
    "$env:ProgramFiles\\Google\\Chrome\\Application\\chrome.exe",
    "\${env:ProgramFiles(x86)}\\Google\\Chrome\\Application\\chrome.exe",
    "$env:LOCALAPPDATA\\Google\\Chrome\\Application\\chrome.exe"
  )
  foreach ($browser in $browserCandidates) {
    if ($browser -and (Test-Path $browser)) {
      Start-Process -FilePath $browser -ArgumentList "--app=$url"
      exit 0
    }
  }
  Start-Process $url
} catch {
  try {
    Add-Type -AssemblyName PresentationFramework -ErrorAction SilentlyContinue
    [System.Windows.MessageBox]::Show("Skill Family Studio 启动失败：$($_.Exception.Message)", "Skill Family Studio") | Out-Null
  } catch {}
  Write-Error $_
  exit 1
}
`;
}

function buildWindowsVbsScript(ps1Path) {
  const safePs1 = assertNoControlChars(ps1Path, 'Windows 启动脚本路径');
  const escaped = safePs1.replace(/"/g, '""');
  return `Set WshShell = CreateObject("WScript.Shell")\r\nWshShell.Run "powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ""${escaped}""", 0, False\r\n`;
}

function buildLinuxLauncherScript({ nodeExecutable, studioCliPath }) {
  const safeNode = assertNoControlChars(nodeExecutable, 'Linux Node 路径');
  const safeCli = assertNoControlChars(studioCliPath, 'Linux CLI 路径');
  return `#!/usr/bin/env bash
set -euo pipefail

NODE_BIN="${shellEscapeDouble(safeNode)}"
STUDIO_CLI="${shellEscapeDouble(safeCli)}"

notify_error() {
  local msg="$1"
  echo "$msg" >&2
  if command -v zenity >/dev/null 2>&1; then
    zenity --error --title="Skill Family Studio" --text="$msg" >/dev/null 2>&1 || true
  elif command -v notify-send >/dev/null 2>&1; then
    notify-send "Skill Family Studio 启动失败" "$msg" >/dev/null 2>&1 || true
  fi
}

find_node22() {
  if [ -n "$NODE_BIN" ] && [ -x "$NODE_BIN" ]; then
    if "$NODE_BIN" -v 2>/dev/null | grep -qE '^v22\\.'; then
      echo "$NODE_BIN"
      return 0
    fi
  fi
  for cand in \\
    "$HOME/.local/share/fnm/node-versions"/v22*/installation/bin/node \\
    "$HOME/.nvm/versions/node"/v22*/bin/node \\
    "$HOME/.volta/bin/node" \\
    "/usr/local/bin/node" \\
    "/usr/bin/node" \\
    "$(command -v node 2>/dev/null || true)"; do
    if [ -n "$cand" ] && [ -x "$cand" ] && "$cand" -v 2>/dev/null | grep -qE '^v22\\.'; then
      echo "$cand"
      return 0
    fi
  done
  return 1
}

RESOLVED_NODE="$(find_node22 || true)"
if [ -z "$RESOLVED_NODE" ]; then
  notify_error "未找到 Node.js 22.x 可执行文件，请先安装 Node 22 后重试。"
  exit 1
fi

RESOLVED_CLI="$STUDIO_CLI"
if [ ! -f "$RESOLVED_CLI" ]; then
  RESOLVED_CLI="$(command -v skill-family-studio 2>/dev/null || true)"
fi
if [ -z "$RESOLVED_CLI" ] || [ ! -e "$RESOLVED_CLI" ]; then
  notify_error "未找到 Skill Family Studio 可执行入口，请运行 npm install -g skill-family-studio 后重跑 install-app。"
  exit 1
fi

JSON_OUT="$("$RESOLVED_NODE" "$RESOLVED_CLI" ensure --app-launch --json)"
URL="$("$RESOLVED_NODE" -e 'const d = JSON.parse(require("fs").readFileSync(0, "utf8")); if (!d || !d.url) process.exit(2); process.stdout.write(String(d.url));' <<< "$JSON_OUT")"

for BROWSER in google-chrome chromium chromium-browser microsoft-edge brave-browser; do
  if command -v "$BROWSER" >/dev/null 2>&1; then
    nohup "$BROWSER" --app="$URL" >/dev/null 2>&1 &
    exit 0
  fi
done
xdg-open "$URL" >/dev/null 2>&1 &
`;
}

function assertNoControlChars(raw, label) {
  const s = String(raw ?? '');
  if (/[\x00-\x1f\x7f]/.test(s)) {
    throw Object.assign(new Error(`${label} 包含非法换行或控制字符，已拒绝生成入口。`), { statusCode: 400 });
  }
  return s;
}

function buildLinuxDesktopEntry({ launcherPath, iconPath }) {
  const safeLauncher = assertNoControlChars(launcherPath, 'Linux 启动脚本路径');
  const safeIcon = assertNoControlChars(iconPath, 'Linux 图标路径');
  return `[Desktop Entry]
Type=Application
Version=1.0
Name=Skill Family Studio
GenericName=Skill Authoring Workbench
Comment=零门槛本地离线技能创作与制品审阅控制台
Exec="${safeLauncher}"
Icon=${safeIcon}
Terminal=false
Categories=Development;IDE;
StartupNotify=true
`;
}

function checkQuarantineFreeDarwin(appPath) {
  if (process.platform !== 'darwin') return true;
  try {
    const res = spawnSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', appPath], {
      encoding: 'utf8',
      timeout: 3000,
    });
    return res.status !== 0;
  } catch {
    return true;
  }
}

async function ensureUserDefaultsInitialized(paths) {
  await ensureDirNoSymlink(paths.homeDir, paths.prefsDir);
  await ensureDirNoSymlink(paths.homeDir, paths.defaultProjectsRoot);
  await assertSafePathWithinBase(paths.homeDir, paths.prefsFile);

  if (!existsSync(paths.prefsFile)) {
    const initialPrefs = {
      schemaVersion: 1,
      defaultWorkspaceRoot: paths.defaultProjectsRoot,
      lastWorkspaceRoot: null,
      preferredHostId: 'auto',
      preferredCredentialId: null,
      uiMode: 'auto',
      readonly: false,
    };
    await writeAtomicWithFsync(paths.prefsFile, `${JSON.stringify(initialPrefs, null, 2)}\n`, {
      baseDir: paths.homeDir,
    });
  } else {
    // 校验已存在的 preferences.json 非符号链接且可读取
    await assertNotSymlinkTarget(paths.prefsFile);
    await readFile(paths.prefsFile, 'utf8');
  }
}

/**
 * 跨平台一键生成桌面应用入口，同时自动创建默认工作区与偏好文件。
 */
export async function installDesktopApp({
  platform = process.platform,
  homeDir = homedir(),
  targetDir = null,
  desktopShortcut = false,
  compileMacNativeShell = true,
  studioCliPath = STUDIO_CLI_PATH,
  env = process.env,
} = {}) {
  const layout = resolveAppPathsForPlatform({ platform, homeDir, targetDir });
  await ensureUserDefaultsInitialized(layout);

  const nodeInfo = discoverNode22Executable({ homeDir: layout.homeDir, env });
  const nodeExecutable = nodeInfo.executablePath || process.execPath;
  const appVersion = readStudioPackageVersion();
  const cliResolution = resolvePersistentStudioCliPath({
    cliPath: studioCliPath,
    env,
    homeDir: layout.homeDir,
  });
  const effectiveStudioCliPath = cliResolution.cliPath;

  const managedPaths = [];
  let windowBackend = 'unknown';
  let quarantineFree = true;

  if (platform === 'darwin') {
    await assertNotSymlinkTarget(layout.entryDir);
    await mkdir(layout.entryDir, { recursive: true });
    await assertSafePathWithinBase(layout.entryDir, layout.appEntryPath);

    const contentsDir = join(layout.appEntryPath, 'Contents');
    const macOsDir = join(contentsDir, 'MacOS');
    const resourcesDir = join(contentsDir, 'Resources');
    await ensureDirNoSymlink(layout.entryDir, macOsDir);
    await ensureDirNoSymlink(layout.entryDir, resourcesDir);

    const plistPath = join(contentsDir, 'Info.plist');
    const iconPath = join(resourcesDir, 'AppIcon.svg');
    const coreScriptPath = join(resourcesDir, 'launch-core.sh');

    await writeFile(plistPath, buildMacInfoPlist(appVersion), 'utf8');
    await writeFile(iconPath, APP_ICON_SVG, 'utf8');
    await writeFile(
      coreScriptPath,
      buildPosixLaunchCoreScript({ nodeExecutable, studioCliPath: effectiveStudioCliPath }),
      'utf8',
    );
    await chmod(coreScriptPath, 0o755);

    let compiledNative = false;
    if (process.platform === 'darwin' && compileMacNativeShell !== false && existsSync('/usr/bin/swiftc')) {
      const tmpCompileDir = await mkdtemp(join(await realpath(tmpdir()), 'sfs-swift-'));
      try {
        const swiftFile = join(tmpCompileDir, 'SkillFamilyStudio.swift');
        await writeFile(swiftFile, buildMacSwiftSource(), 'utf8');
        const compileRes = spawnSync(
          '/usr/bin/swiftc',
          ['-O', '-framework', 'Cocoa', '-framework', 'WebKit', swiftFile, '-o', layout.launcherPath],
          { encoding: 'utf8', timeout: 45000 },
        );
        if (compileRes.status === 0 && existsSync(layout.launcherPath)) {
          await chmod(layout.launcherPath, 0o755);
          if (existsSync('/usr/bin/codesign')) {
            spawnSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', layout.appEntryPath], {
              encoding: 'utf8',
              timeout: 15000,
            });
          }
          compiledNative = true;
          windowBackend = 'macos-wkwebview-native';
        }
      } finally {
        await rm(tmpCompileDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    if (!compiledNative) {
      await writeFile(layout.launcherPath, buildMacFallbackScript(), 'utf8');
      await chmod(layout.launcherPath, 0o755);
      windowBackend = 'macos-app-window-script';
    }

    managedPaths.push(layout.appEntryPath);

    if (desktopShortcut) {
      const desktopDir = join(layout.homeDir, 'Desktop');
      await ensureDirNoSymlink(layout.homeDir, desktopDir);
      const desktopCmdPath = join(desktopDir, 'Skill Family Studio.command');
      await assertSafePathWithinBase(layout.homeDir, desktopCmdPath);
      const safeAppEntry = assertNoControlChars(layout.appEntryPath, 'macOS 应用入口路径');
      await writeFile(desktopCmdPath, `#!/usr/bin/env bash\nopen "${shellEscapeDouble(safeAppEntry)}"\n`, 'utf8');
      await chmod(desktopCmdPath, 0o755);
      managedPaths.push(desktopCmdPath);
    }

    quarantineFree = checkQuarantineFreeDarwin(layout.appEntryPath);
  } else if (platform === 'win32') {
    await assertNotSymlinkTarget(layout.entryDir);
    await mkdir(layout.entryDir, { recursive: true });
    await ensureDirNoSymlink(layout.homeDir, layout.auxiliaryDir);
    await assertSafePathWithinBase(layout.entryDir, layout.appEntryPath);

    await writeFile(
      layout.ps1Path,
      buildWindowsPs1Script({ nodeExecutable, studioCliPath: effectiveStudioCliPath }),
      'utf8',
    );
    await writeFile(layout.vbsPath ? layout.vbsPath : layout.launcherPath, buildWindowsVbsScript(layout.ps1Path), 'utf8');
    const safeWinLauncher = assertNoControlChars(layout.launcherPath, 'Windows 启动器路径');
    const cmdContent = `@echo off\r\nwscript.exe //nologo "${safeWinLauncher}"\r\n`;
    await writeFile(layout.appEntryPath, cmdContent, 'utf8');
    windowBackend = 'windows-vbs-app-window';

    managedPaths.push(layout.appEntryPath, layout.launcherPath, layout.ps1Path);

    if (desktopShortcut) {
      const desktopDir = join(layout.homeDir, 'Desktop');
      await ensureDirNoSymlink(layout.homeDir, desktopDir);
      const desktopCmd = join(desktopDir, WIN_START_CMD_NAME);
      await assertSafePathWithinBase(layout.homeDir, desktopCmd);
      await writeFile(desktopCmd, cmdContent, 'utf8');
      managedPaths.push(desktopCmd);
    }
  } else {
    await assertNotSymlinkTarget(layout.entryDir);
    await mkdir(layout.entryDir, { recursive: true });
    await ensureDirNoSymlink(layout.homeDir, layout.auxiliaryDir);
    await assertSafePathWithinBase(layout.entryDir, layout.appEntryPath);

    await writeFile(layout.iconPath, APP_ICON_SVG, 'utf8');
    await writeFile(
      layout.launcherPath,
      buildLinuxLauncherScript({ nodeExecutable, studioCliPath: effectiveStudioCliPath }),
      'utf8',
    );
    await chmod(layout.launcherPath, 0o755);

    const desktopContent = buildLinuxDesktopEntry({
      launcherPath: layout.launcherPath,
      iconPath: layout.iconPath,
    });
    await writeFile(layout.appEntryPath, desktopContent, 'utf8');
    await chmod(layout.appEntryPath, 0o755);
    windowBackend = 'linux-xdg-app-window';

    managedPaths.push(layout.appEntryPath, layout.launcherPath, layout.iconPath);

    if (desktopShortcut) {
      const desktopDir = join(layout.homeDir, 'Desktop');
      await ensureDirNoSymlink(layout.homeDir, desktopDir);
      const desktopCopy = join(desktopDir, LINUX_DESKTOP_NAME);
      await assertSafePathWithinBase(layout.homeDir, desktopCopy);
      await writeFile(desktopCopy, desktopContent, 'utf8');
      await chmod(desktopCopy, 0o755);
      managedPaths.push(desktopCopy);
    }
  }

  const markerDoc = {
    schemaVersion: 1,
    bundleId: MAC_BUNDLE_ID,
    appVersion,
    platform,
    appEntryPath: layout.appEntryPath,
    launcherPath: layout.launcherPath,
    studioCliPath: effectiveStudioCliPath,
    managedPaths,
    installedAt: new Date().toISOString(),
  };
  await assertNotSymlinkTarget(layout.markerPath);
  await writeFile(layout.markerPath, `${JSON.stringify(markerDoc, null, 2)}\n`, 'utf8');

  return {
    ok: true,
    platform,
    installed: true,
    appVersion,
    appEntryPath: layout.appEntryPath,
    launcherPath: layout.launcherPath,
    studioCliPath: effectiveStudioCliPath,
    ephemeralCliDetected: cliResolution.ephemeralCliDetected,
    ephemeralCliWarning: cliResolution.ephemeralCliWarning,
    windowBackend,
    nodeExecutable,
    defaultProjectsRoot: layout.defaultProjectsRoot,
    preferencesPath: layout.prefsFile,
    quarantineFree,
  };
}

function isProtectedProjectsOrAncestor(candidatePath, projectsRoot, homeDir, prefsDir) {
  const c = resolve(candidatePath);
  const p = resolve(projectsRoot);
  const h = resolve(homeDir);
  const pref = resolve(prefsDir);
  const cSlash = c.endsWith(sep) ? c : `${c}${sep}`;
  const pSlash = p.endsWith(sep) ? p : `${p}${sep}`;
  if (c === parse(c).root || c === h || c === pref || c.startsWith(`${pref}${sep}`)) return true;
  // 拒绝 projectsRoot 本身、其内部子路径以及其任意祖先目录（如 ~/SkillStudio、~、/）
  if (c === p || c.startsWith(pSlash) || p.startsWith(cSlash)) return true;
  return false;
}

function getFixedManagedAllowlist(layout, platform) {
  const list = [layout.appEntryPath];
  if (platform === 'darwin') {
    list.push(join(layout.homeDir, 'Desktop', 'Skill Family Studio.command'));
  } else if (platform === 'win32') {
    list.push(
      layout.launcherPath,
      layout.ps1Path,
      join(layout.homeDir, 'Desktop', WIN_START_CMD_NAME),
    );
  } else {
    list.push(
      layout.launcherPath,
      layout.iconPath,
      join(layout.homeDir, 'Desktop', LINUX_DESKTOP_NAME),
    );
  }
  return new Set(list.filter(Boolean).map(p => resolve(p)));
}

async function isAuthorizedManagedEntry(layout) {
  if (existsSync(layout.markerPath)) {
    try {
      await assertNotSymlinkTarget(layout.markerPath);
      const marker = JSON.parse(await readFile(layout.markerPath, 'utf8'));
      if (marker?.bundleId === MAC_BUNDLE_ID) return marker;
    } catch {}
  }
  if (layout.appEntryPath.endsWith('.app')) {
    const plistPath = join(layout.appEntryPath, 'Contents/Info.plist');
    if (existsSync(plistPath)) {
      const text = await readFile(plistPath, 'utf8').catch(() => '');
      if (text.includes(MAC_BUNDLE_ID)) return { bundleId: MAC_BUNDLE_ID };
    }
  } else if (layout.appEntryPath.endsWith('.desktop') && existsSync(layout.appEntryPath)) {
    const text = await readFile(layout.appEntryPath, 'utf8').catch(() => '');
    if (text.includes('Name=Skill Family Studio')) {
      return { bundleId: MAC_BUNDLE_ID };
    }
  } else if (layout.appEntryPath.endsWith('.cmd') && existsSync(layout.appEntryPath)) {
    const text = await readFile(layout.appEntryPath, 'utf8').catch(() => '');
    if (text.includes('SkillFamilyStudio')) {
      return { bundleId: MAC_BUNDLE_ID };
    }
  }
  return null;
}

/**
 * 安全卸载 Studio 桌面入口，严禁删除 ~/SkillStudio/Projects 及其祖先或子路径。
 */
export async function uninstallDesktopApp({ platform = process.platform, homeDir = homedir(), targetDir = null } = {}) {
  const layout = resolveAppPathsForPlatform({ platform, homeDir, targetDir });
  const marker = await isAuthorizedManagedEntry(layout);
  const removedPaths = [];

  if (!marker) {
    return {
      ok: true,
      platform,
      removedPaths,
      preservedProjectsRoot: layout.defaultProjectsRoot,
    };
  }

  const fixedAllowlist = getFixedManagedAllowlist(layout, platform);

  for (const cand of fixedAllowlist) {
    if (isProtectedProjectsOrAncestor(cand, layout.defaultProjectsRoot, layout.homeDir, layout.prefsDir)) continue;
    try {
      const st = await lstat(cand);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        await rm(cand, { recursive: true, force: true });
      } else {
        await unlink(cand);
      }
      removedPaths.push(cand);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
  }

  if (
    layout.auxiliaryDir
    && existsSync(layout.auxiliaryDir)
    && !isProtectedProjectsOrAncestor(layout.auxiliaryDir, layout.defaultProjectsRoot, layout.homeDir, layout.prefsDir)
  ) {
    const auxSt = await lstat(layout.auxiliaryDir).catch(() => null);
    if (auxSt && !auxSt.isSymbolicLink()) {
      await rm(layout.auxiliaryDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  if (existsSync(layout.markerPath)) {
    const mSt = await lstat(layout.markerPath).catch(() => null);
    if (mSt && !mSt.isSymbolicLink()) {
      await unlink(layout.markerPath).catch(() => {});
    }
  }

  return {
    ok: true,
    platform,
    removedPaths,
    preservedProjectsRoot: layout.defaultProjectsRoot,
    preservedHostWorkflowPlugins: true,
    preservedNote: '已保留默认托管项目目录与各智能体宿主中已安装的工作流扩展。',
  };
}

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
