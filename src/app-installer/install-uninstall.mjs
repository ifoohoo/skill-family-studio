// @feature STU010
// @scenario S-015

/**
 * 跨平台桌面应用入口安装与受控安全卸载。
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, parse, resolve, sep } from 'node:path';
import { assertSafePathWithinBase, writeAtomicWithFsync } from '../runtime-store.mjs';
import {
  LINUX_DESKTOP_NAME,
  MAC_BUNDLE_ID,
  STUDIO_CLI_PATH,
  WIN_START_CMD_NAME,
  assertNoControlChars,
  assertNotSymlinkTarget,
  discoverNode22Executable,
  ensureDirNoSymlink,
  readStudioPackageVersion,
  resolveAppPathsForPlatform,
  resolvePersistentStudioCliPath,
  shellEscapeDouble,
} from './paths.mjs';
import {
  APP_ICON_SVG,
  buildLinuxDesktopEntry,
  buildLinuxLauncherScript,
  buildMacFallbackScript,
  buildMacInfoPlist,
  buildMacSwiftSource,
  buildPosixLaunchCoreScript,
  buildWindowsPs1Script,
  buildWindowsVbsScript,
} from './templates.mjs';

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
  // 拒绝 projectsRoot 本身、其内部子路径以及其任意祖先目录（如用户主目录下的 SkillStudio、主目录、根目录）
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
 * 安全卸载 Studio 桌面入口，严禁删除用户主目录下的 SkillStudio/Projects 及其祖先或子路径。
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
