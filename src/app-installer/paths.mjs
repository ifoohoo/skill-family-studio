// @feature STU010
// @scenario S-015

/**
 * 桌面应用入口路径解析、Node 22 运行时探测、安装状态检查与通用路径安全守卫。
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { lstat, mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertSafePathWithinBase,
  resolveDefaultStudioPaths,
} from '../runtime-store.mjs';

export const STUDIO_CLI_PATH = fileURLToPath(new URL('../../bin/skill-family-studio.mjs', import.meta.url));
export const STUDIO_PKG_JSON_PATH = fileURLToPath(new URL('../../package.json', import.meta.url));
export const MARKER_FILENAME = '.studio-installed-marker.json';
export const MAC_BUNDLE_ID = 'com.skillfamily.studio';
export const MAC_APP_NAME = 'Skill Family Studio.app';
export const WIN_START_CMD_NAME = 'Skill Family Studio.cmd';
export const LINUX_DESKTOP_NAME = 'skill-family-studio.desktop';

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

export async function assertNotSymlinkTarget(absPath) {
  try {
    const st = await lstat(absPath);
    if (st.isSymbolicLink()) {
      throw Object.assign(new Error(`目标路径为符号链接，已拒绝访问：${absPath}`), { statusCode: 400 });
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
}

export async function ensureDirNoSymlink(baseDir, targetDir) {
  const safeTarget = await assertSafePathWithinBase(baseDir, targetDir);
  await mkdir(safeTarget, { recursive: true });
  return safeTarget;
}

export function shellEscapeDouble(val) {
  return String(val).replace(/(["\\$`])/g, '\\$1');
}

export function assertNoControlChars(raw, label) {
  const s = String(raw ?? '');
  if (/[\x00-\x1f\x7f]/.test(s)) {
    throw Object.assign(new Error(`${label} 包含非法换行或控制字符，已拒绝生成入口。`), { statusCode: 400 });
  }
  return s;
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

export function resolveAppPathsForPlatform({ platform, homeDir, targetDir }) {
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
