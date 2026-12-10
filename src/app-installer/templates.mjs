// @feature STU010
// @scenario S-015

/**
 * 跨平台桌面入口模板（SVG 图标、macOS Info.plist/Swift/Bash、Windows PS1/VBS、Linux Desktop/Bash）。
 */

import {
  MAC_BUNDLE_ID,
  assertNoControlChars,
  readStudioPackageVersion,
  shellEscapeDouble,
} from './paths.mjs';

export const APP_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none">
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

export function buildMacInfoPlist(version = readStudioPackageVersion()) {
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

export function buildPosixLaunchCoreScript({ nodeExecutable, studioCliPath }) {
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

export function buildMacFallbackScript() {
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

export function buildMacSwiftSource() {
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

export function buildWindowsPs1Script({ nodeExecutable, studioCliPath }) {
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

export function buildWindowsVbsScript(ps1Path) {
  const safePs1 = assertNoControlChars(ps1Path, 'Windows 启动脚本路径');
  const escaped = safePs1.replace(/"/g, '""');
  return `Set WshShell = CreateObject("WScript.Shell")\r\nWshShell.Run "powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ""${escaped}""", 0, False\r\n`;
}

export function buildLinuxLauncherScript({ nodeExecutable, studioCliPath }) {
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

export function buildLinuxDesktopEntry({ launcherPath, iconPath }) {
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
