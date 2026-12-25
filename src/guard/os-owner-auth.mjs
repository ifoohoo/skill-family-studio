// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// 操作系统本人验真：macOS LocalAuthentication（Touch ID / 密码）、Windows CredUI；超时/取消/无图形会话一律失败关闭。

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

export const OWNER_AUTH_MAX_TIMEOUT_MS = 60000;
export const OWNER_AUTH_DEFAULT_TIMEOUT_MS = 60000;
export const OWNER_AUTH_REASON_DEFAULT = '请验证本机操作者身份，以确认关闭 Skill Family Studio 工作流防绕过保护。';

export const OWNER_AUTH_FAILURE_REASONS = Object.freeze({
  TIMEOUT: 'timeout',
  CANCELED: 'canceled',
  NO_GUI_SESSION: 'no_gui_session',
  VERIFICATION_FAILED: 'verification_failed',
  CAPABILITY_UNAVAILABLE: 'capability_unavailable',
  UNSUPPORTED_PLATFORM: 'unsupported_platform',
  ERROR: 'error',
});

let injectedTestVerifier = null;

export function setOwnerAuthVerifierForTests(verifier) {
  injectedTestVerifier = typeof verifier === 'function' ? verifier : null;
}

export function clearOwnerAuthVerifierForTests() {
  injectedTestVerifier = null;
}

export function normalizeOwnerAuthTimeoutMs(timeoutMs) {
  const num = Number(timeoutMs);
  if (!Number.isFinite(num) || num <= 0) return OWNER_AUTH_DEFAULT_TIMEOUT_MS;
  return Math.max(50, Math.min(OWNER_AUTH_MAX_TIMEOUT_MS, Math.round(num)));
}

const MACOS_LOCAL_AUTH_SWIFT = `
import Foundation
import LocalAuthentication

let reason = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "Confirm Studio guard disable"
let context = LAContext()
context.touchIDAuthenticationAllowableReuseDuration = 0
var error: NSError?
if !context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) {
  exit(2)
}
var finished = false
var success = false
context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, err in
  success = ok
  if !ok, let e = err as NSError? {
    if e.code == LAError.userCancel.rawValue || e.code == LAError.systemCancel.rawValue || e.code == LAError.appCancel.rawValue {
      exit(4)
    }
  }
  finished = true
  exit(ok ? 0 : 3)
}
let deadline = Date().addingTimeInterval(55)
while !finished && Date() < deadline {
  RunLoop.current.run(until: Date().addingTimeInterval(0.05))
}
exit(5)
`;

const WINDOWS_CREDUI_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class StudioCredUI {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDUI_INFO {
    public int cbSize;
    public IntPtr hwndParent;
    public string pszMessageText;
    public string pszCaptionText;
    public IntPtr hbmBanner;
  }

  [DllImport("credui.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern int CredUIPromptForWindowsCredentials(
    ref CREDUI_INFO pUiInfo,
    int dwAuthError,
    ref uint pulAuthPackage,
    IntPtr pvInAuthBuffer,
    uint ulInAuthBufferSize,
    out IntPtr ppvOutAuthBuffer,
    out uint pulOutAuthBufferSize,
    ref bool pfSave,
    int dwFlags);

  [DllImport("credui.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool CredUnPackAuthenticationBuffer(
    int dwFlags,
    IntPtr pAuthBuffer,
    uint cbAuthBuffer,
    StringBuilder pszUserName,
    ref int pcchMaxUserName,
    StringBuilder pszDomainName,
    ref int pcchMaxDomainName,
    StringBuilder pszPassword,
    ref int pcchMaxPassword);
}
"@

$info = New-Object StudioCredUI+CREDUI_INFO
$info.cbSize = [System.Runtime.InteropServices.Marshal]::SizeOf($info)
$info.pszCaptionText = $env:STUDIO_OWNER_AUTH_CAPTION
$info.pszMessageText = $env:STUDIO_OWNER_AUTH_REASON
$authPackage = [uint32]0
$outBuffer = [IntPtr]::Zero
$outSize = [uint32]0
$save = $false
$flags = 0x1 -bor 0x200 # CREDUIWIN_GENERIC | CREDUIWIN_ENUMERATE_CURRENT_USER
$res = [StudioCredUI]::CredUIPromptForWindowsCredentials([ref]$info, 0, [ref]$authPackage, [IntPtr]::Zero, 0, [ref]$outBuffer, [ref]$outSize, [ref]$save, $flags)
if ($res -eq 0) {
  $user = New-Object System.Text.StringBuilder 512
  $domain = New-Object System.Text.StringBuilder 512
  $pass = New-Object System.Text.StringBuilder 512
  $uLen = 512; $dLen = 512; $pLen = 512
  $ok = [StudioCredUI]::CredUnPackAuthenticationBuffer(0, $outBuffer, $outSize, $user, [ref]$uLen, $domain, [ref]$dLen, $pass, [ref]$pLen)
  if ($ok) { exit 0 } else { exit 3 }
} elseif ($res -eq 1223) {
  exit 4
} else {
  exit 2
}
`;

function spawnWithTimeout(command, args, { env = {}, timeoutMs, platform = process.platform } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    let child = null;
    let timer = null;
    const done = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };
    try {
      child = spawn(command, args, {
        env: { ...process.env, ...env },
        stdio: ['ignore', 'ignore', 'ignore'],
        detached: platform !== 'win32',
        windowsHide: true,
      });
    } catch (err) {
      done({ code: null, signal: null, spawnError: err });
      return;
    }
    const killTree = () => {
      if (!child || !child.pid) return;
      try {
        if (platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        try { child.kill('SIGKILL'); } catch {}
      }
    };
    timer = setTimeout(() => {
      killTree();
      done({ code: null, signal: 'TIMEOUT', spawnError: null, timedOut: true });
    }, timeoutMs);
    timer.unref?.();
    child.once('error', (err) => done({ code: null, signal: null, spawnError: err }));
    child.once('close', (code, signal) => done({ code, signal, spawnError: null }));
  });
}

async function invokeInjectedVerifier(verifier, { platform, timeoutMs, reason, signal }) {
  const started = Date.now();
  let timeoutHandle = null;
  let result;
  try {
    result = await Promise.race([
      Promise.resolve()
        .then(() => verifier({ platform, timeoutMs, reason, signal }))
        .catch((err) => ({ ok: false, status: 'error', reason: err?.code || err?.message || 'verifier_error' })),
      new Promise((resolve) => {
        timeoutHandle = setTimeout(() => resolve({ __timeout: true }), timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
  if (result && result.__timeout) {
    return {
      ok: false,
      verified: false,
      status: 'timeout',
      reason: OWNER_AUTH_FAILURE_REASONS.TIMEOUT,
      platform,
      durationMs: Date.now() - started,
    };
  }
  if (result === true || result?.ok === true || result?.verified === true) {
    return {
      ok: true,
      verified: true,
      status: 'verified',
      reason: 'verified',
      platform,
      durationMs: Date.now() - started,
    };
  }
  const resultReason = typeof result?.reason === 'string' && result.reason
    ? result.reason
    : (result?.canceled === true ? OWNER_AUTH_FAILURE_REASONS.CANCELED : OWNER_AUTH_FAILURE_REASONS.VERIFICATION_FAILED);
  const status = result?.status && typeof result.status === 'string' ? result.status : resultReason;
  return {
    ok: false,
    verified: false,
    status,
    reason: resultReason,
    platform,
    durationMs: Date.now() - started,
  };
}

/**
 * 异步操作系统本人验真（最长 60 秒）。任何超时、取消、无图形会话、错误或能力不可用都判失败关闭。
 * 支持显式注入 verifier（测试或宿主注入），不存在任何跳过开关。
 */
export async function verifyOsOwnerAuth({
  platform = process.platform,
  timeoutMs = OWNER_AUTH_DEFAULT_TIMEOUT_MS,
  reason = OWNER_AUTH_REASON_DEFAULT,
  verifier = null,
} = {}) {
  const boundedTimeoutMs = normalizeOwnerAuthTimeoutMs(timeoutMs);
  const started = Date.now();
  const effectiveVerifier = typeof verifier === 'function' ? verifier : injectedTestVerifier;
  if (typeof effectiveVerifier === 'function') {
    return await invokeInjectedVerifier(effectiveVerifier, {
      platform,
      timeoutMs: boundedTimeoutMs,
      reason,
      signal: null,
    });
  }

  if (platform === 'darwin') {
    const swiftBin = existsSync('/usr/bin/swift') ? '/usr/bin/swift' : 'swift';
    const proc = await spawnWithTimeout(swiftBin, ['-e', MACOS_LOCAL_AUTH_SWIFT, String(reason || OWNER_AUTH_REASON_DEFAULT)], {
      timeoutMs: boundedTimeoutMs,
      platform,
    });
    const durationMs = Date.now() - started;
    if (proc.timedOut) {
      return { ok: false, verified: false, status: 'timeout', reason: OWNER_AUTH_FAILURE_REASONS.TIMEOUT, platform, durationMs };
    }
    if (proc.spawnError) {
      return { ok: false, verified: false, status: 'capability_unavailable', reason: OWNER_AUTH_FAILURE_REASONS.CAPABILITY_UNAVAILABLE, platform, durationMs };
    }
    if (proc.code === 0) {
      return { ok: true, verified: true, status: 'verified', reason: 'verified', platform, durationMs };
    }
    if (proc.code === 4) {
      return { ok: false, verified: false, status: 'canceled', reason: OWNER_AUTH_FAILURE_REASONS.CANCELED, platform, durationMs };
    }
    if (proc.code === 2) {
      return { ok: false, verified: false, status: 'no_gui_session', reason: OWNER_AUTH_FAILURE_REASONS.NO_GUI_SESSION, platform, durationMs };
    }
    return { ok: false, verified: false, status: 'verification_failed', reason: OWNER_AUTH_FAILURE_REASONS.VERIFICATION_FAILED, platform, durationMs };
  }

  if (platform === 'win32') {
    const proc = await spawnWithTimeout('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_CREDUI_SCRIPT], {
      env: {
        STUDIO_OWNER_AUTH_REASON: String(reason || OWNER_AUTH_REASON_DEFAULT),
        STUDIO_OWNER_AUTH_CAPTION: 'Skill Family Studio 本人验真',
      },
      timeoutMs: boundedTimeoutMs,
      platform,
    });
    const durationMs = Date.now() - started;
    if (proc.timedOut) {
      return { ok: false, verified: false, status: 'timeout', reason: OWNER_AUTH_FAILURE_REASONS.TIMEOUT, platform, durationMs };
    }
    if (proc.spawnError) {
      return { ok: false, verified: false, status: 'capability_unavailable', reason: OWNER_AUTH_FAILURE_REASONS.CAPABILITY_UNAVAILABLE, platform, durationMs };
    }
    if (proc.code === 0) {
      return { ok: true, verified: true, status: 'verified', reason: 'verified', platform, durationMs };
    }
    if (proc.code === 4) {
      return { ok: false, verified: false, status: 'canceled', reason: OWNER_AUTH_FAILURE_REASONS.CANCELED, platform, durationMs };
    }
    if (proc.code === 2) {
      return { ok: false, verified: false, status: 'no_gui_session', reason: OWNER_AUTH_FAILURE_REASONS.NO_GUI_SESSION, platform, durationMs };
    }
    return { ok: false, verified: false, status: 'verification_failed', reason: OWNER_AUTH_FAILURE_REASONS.VERIFICATION_FAILED, platform, durationMs };
  }

  return {
    ok: false,
    verified: false,
    status: 'unsupported_platform',
    reason: OWNER_AUTH_FAILURE_REASONS.UNSUPPORTED_PLATFORM,
    platform,
    durationMs: Date.now() - started,
  };
}

export const verifyOsOwner = verifyOsOwnerAuth;

export const requestOwnerAuth = verifyOsOwnerAuth;
